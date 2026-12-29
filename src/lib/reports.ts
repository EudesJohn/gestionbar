import type { Data, Profile, Sheet } from '../types';
import type { AnalyticsPeriod } from './analytics';
import { receivedValue, salesValue } from './domain';
import { shiftDate, today } from './format';
import { approvalRejected } from './approvals';

export const reportPeriodLabels = { day: 'Journalier', week: 'Hebdomadaire', month: 'Mensuel' };
export function reportRange(date: string, period: AnalyticsPeriod, currentDate = today()) {
  const from = period === 'day' ? date : period === 'week' ? shiftDate(date, -((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7)) : `${date.slice(0, 7)}-01`;
  const end = new Date(`${from}T12:00:00Z`);
  if (period === 'week') end.setUTCDate(end.getUTCDate() + 6);
  if (period === 'month') { end.setUTCMonth(end.getUTCMonth() + 1); end.setUTCDate(0); }
  const to = end.toISOString().slice(0, 10);
  return { from, to: to < currentDate ? to : currentDate };
}

export function scopedReportData(data: Data, managerId = '', employeeId = ''): Data {
  const sheets = data.sheets.filter(s => (!managerId || s.managerId === managerId) && (!employeeId || s.employeeId === employeeId));
  const sheetIds = new Set(sheets.map(s => s.id));
  const debts = data.debts.filter(d => (!employeeId || d.employeeId === employeeId) && (!managerId || (d.sheetId && sheetIds.has(d.sheetId))));
  const debtIds = new Set(debts.map(d => d.id));
  const periods = (data.payPeriods || []).filter(p => !managerId && (!employeeId || p.employeeId === employeeId));
  const periodIds = new Set(periods.map(p => p.id));
   return { ...data, sheets, debts,
     // Casses et fuites : jamais attribuées à une serveuse ; en filtre gérant,
     // seules ses pertes au comptoir restent (la réserve relève de l'admin).
     movements: data.movements.filter(m => m.type !== 'loss' || (!employeeId && (!managerId || (m.lossSource === 'counter' && m.managerId === managerId)))),
     // Boissons consignées : filtrées par comptoir et par serveuse concernée
     // (consignation ou retrait), jamais comptées comme des ventes.
     consignments: (data.consignments || []).filter(c => (!managerId || c.managerId === managerId)
       && (!employeeId || c.employeeId === employeeId || c.withdrawnByEmployeeId === employeeId)), settlements: data.settlements.filter(s => debtIds.has(s.debtId)),
     attendance: (data.attendance || []).filter(a => !employeeId || a.employeeId === employeeId),
     dailyManagerPoints: (data.dailyManagerPoints || []).filter(p => !employeeId && (!managerId || p.managerId === managerId)),
    employees: data.employees.filter(e => !employeeId || e.id === employeeId),
    // Daily product counts concern the whole establishment, without an individual allocation.
    closures: data.closures.map(c => ({ ...c, productTotals: managerId || employeeId ? undefined : c.productTotals })),
    managerLedger: data.managerLedger.filter(l => (!managerId || l.managerId === managerId) && (!employeeId || (!!l.sheetId && sheetIds.has(l.sheetId)))),
    managerInventories: data.managerInventories.filter(i => !employeeId && (!managerId || i.managerId === managerId)),
    payrolls: data.payrolls.filter(p => !managerId && (!employeeId || p.employeeId === employeeId)),
    payPeriods: periods, salaryPayments: (data.salaryPayments || []).filter(p => periodIds.has(p.periodId)),
  };
}

export const reportSumKeys = ['entries', 'merchandise', 'sales', 'cash', 'momo', 'returned', 'expenses', 'credits', 'shortage', 'entrusted', 'deposits', 'repayments', 'pending', 'losses'] as const;
export type ReportSumKey = typeof reportSumKeys[number];
export type ReportAggregate = { id: string; name: string } & Record<ReportSumKey, number>;
export const emptyReportAggregate = (id: string, name: string): ReportAggregate => ({ id, name, entries: 0, merchandise: 0, sales: 0, cash: 0, momo: 0, returned: 0, expenses: 0, credits: 0, shortage: 0, entrusted: 0, deposits: 0, repayments: 0, pending: 0, losses: 0 });
export function sumReportRows(rows: ReportAggregate[]) {
  return rows.reduce((total, row) => { for (const key of reportSumKeys) total[key] += row[key]; return total; }, emptyReportAggregate('total', 'TOTAL'));
}
export function reportAggregates(data: Data, sheets: Sheet[], profiles: Profile[] = [], from?: string, to?: string) {
  const employees = new Map<string, ReportAggregate>(), managers = new Map<string, ReportAggregate>(), days = new Map<string, ReportAggregate>();
  const names = new Map(profiles.map(p => [p.id, p.name]));
  const managerName = (id: string) => names.get(id) || (id === 'historical' ? 'Compte historique' : `Compte ${id.slice(0, 8)}`);
  for (const sheet of sheets) {
    const mid = sheet.managerId || 'historical';
    for (const [map, id, name] of [[employees, sheet.employeeId, data.employees.find(e => e.id === sheet.employeeId)?.name || 'Serveuse archivée'], [managers, mid, managerName(mid)], [days, sheet.date, sheet.date]] as const) {
      const row = map.get(id) || emptyReportAggregate(id, name);
      row.entries++; row.merchandise += receivedValue(sheet); row.sales += salesValue(sheet); row.cash += sheet.cash; row.momo += sheet.momo; row.returned += sheet.cash + sheet.momo; row.expenses += sheet.expense; row.credits += sheet.credit; row.shortage += sheet.shortage;
      if (sheet.collectionStatus === 'pending') row.pending++;
      map.set(id, row);
    }
  }
  for (const entry of data.managerLedger) {
    if ((from && entry.date < from) || (to && entry.date > to)) continue;
    const reversed = entry.kind === 'reversal' ? data.managerLedger.find(l => l.id === entry.reversalOf)?.kind : undefined;
    for (const [map, id, name] of [[managers, entry.managerId, managerName(entry.managerId)], [days, entry.date, entry.date]] as const) {
      const row = map.get(id) || emptyReportAggregate(id, name);
      if (entry.kind === 'entrust' || reversed === 'entrust') row.entrusted += entry.merchandiseDelta;
      if (entry.kind === 'deposit' || reversed === 'deposit') row.deposits -= entry.cashDelta + entry.momoDelta;
      if (entry.kind === 'repayment') row.repayments += entry.cashDelta + entry.momoDelta;
      map.set(id, row);
    }
  }
  for (const movement of data.movements) {
    if (movement.type !== 'loss' || approvalRejected(movement) || (from && movement.date < from) || (to && movement.date > to)) continue;
    const day = days.get(movement.date) || emptyReportAggregate(movement.date, movement.date);
    day.losses += movement.saleAmount || 0; days.set(movement.date, day);
    if (movement.lossSource === 'counter' && movement.managerId) {
      const row = managers.get(movement.managerId) || emptyReportAggregate(movement.managerId, managerName(movement.managerId));
      row.losses += movement.saleAmount || 0; managers.set(movement.managerId, row);
    }
  }
  return { employees: [...employees.values()].sort((a, b) => b.merchandise - a.merchandise), managers: [...managers.values()].sort((a, b) => b.merchandise - a.merchandise), days: [...days.values()].sort((a, b) => a.name.localeCompare(b.name)) };
}
