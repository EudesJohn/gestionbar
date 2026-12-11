import { describe, expect, it } from 'vitest';
import { emptyData } from '../src/lib/seed';
import { reportAggregates, reportRange, scopedReportData, sumReportRows } from '../src/lib/reports';
import { buildReportSections } from '../src/lib/report-export';
import { productReport, productTotals } from '../src/lib/product-reports';
import type { Data, Sheet } from '../src/types';

const profiles = [{ id: 'm1', name: 'Gérant Un', role: 'manager' as const }, { id: 'm2', name: 'Gérant Deux', role: 'manager' as const }];
const take = (id: string, amount: number, extra: Partial<Sheet> = {}): Sheet => ({ id, date: '2026-11-10', employeeId: 'e1', managerId: 'm1', mode: 'amount', merchandiseValue: amount, lines: [], cash: 0, momo: 0, expense: 0, expenseNote: '', deposit: 0, credit: 0, client: '', note: '', shortage: 0, status: 'validated', createdAt: `2026-11-10T12:00:00Z`, collectionStatus: 'recorded', ...extra });
function fixture(): Data {
  const d = emptyData();
  d.employees = [{ id: 'e1', name: 'Alice', phone: '', sponsor: '', hiredOn: '2026-01-01', salary: 30000, status: 'active', color: '#ddd', restDay: 0 }];
  d.products = [{ id: 'p', name: 'Lot de trois', family: 'other', category: 'Autre', price: 1000, priceQuantity: 3, cost: 200, stock: 10, threshold: 0, pack: 1 }];
  d.sheets = [take('a', 1000, { cash: 2000, momo: 500, expense: 100, expenseNote: 'Transport', credit: 200, clientCredits: [{ client: 'Koffi', contact: '97000000', amount: 200 }], shortage: 200, collectionSheetId: 'a' }), take('b', 2000, { collectionSheetId: 'a' }), take('c', 600, { managerId: 'm2', date: '2026-11-11', collectionStatus: 'pending' })];
  d.managerLedger = [
    { id: 'start', date: '2026-11-01', managerId: 'm1', kind: 'entrust', merchandiseDelta: 10000, cashDelta: 0, momoDelta: 0, employeeDebt: 0, note: 'Solde antérieur' },
    { id: 'entrust', date: '2026-11-10', managerId: 'm1', kind: 'entrust', merchandiseDelta: 3000, cashDelta: 0, momoDelta: 0, employeeDebt: 0, note: 'Remise' },
    { id: 'cancel', date: '2026-11-11', managerId: 'm1', kind: 'reversal', reversalOf: 'entrust', merchandiseDelta: -3000, cashDelta: 0, momoDelta: 0, employeeDebt: 0, note: 'Remise annulée' },
    { id: 'deposit', date: '2026-11-10', managerId: 'm1', kind: 'deposit', merchandiseDelta: 0, cashDelta: -500, momoDelta: 0, employeeDebt: 0, note: 'Dépôt' },
    { id: 'cancel-deposit', date: '2026-11-11', managerId: 'm1', kind: 'reversal', reversalOf: 'deposit', merchandiseDelta: 0, cashDelta: 500, momoDelta: 0, employeeDebt: 0, note: 'Dépôt annulé' },
  ];
  d.closures = [{ id: 'closure', date: '2026-11-10', closedAt: '2026-11-10T23:00:00Z', note: '', productTotals: [{ productId: 'p', name: 'Nom conservé', sold: 9, casesSold: 0, price: 1000, priceQuantity: 3, cost: 200, amount: 3000, costAmount: 1800 }] }];
  return d;
}
describe('complete daily, weekly and monthly reports', () => {
  it('selects calendar periods including whole past months and caps current periods at today', () => {
    expect(reportRange('2024-02-14', 'month', '2026-12-08')).toEqual({ from: '2024-02-01', to: '2024-02-29' });
    expect(reportRange('2026-12-08', 'week', '2026-12-08')).toEqual({ from: '2026-12-07', to: '2026-12-08' });
    expect(reportRange('2026-11-11', 'week', '2026-12-08')).toEqual({ from: '2026-11-09', to: '2026-11-15' });
    expect(reportRange('2026-12-08', 'day', '2026-12-08')).toEqual({ from: '2026-12-08', to: '2026-12-08' });
  });
  it('counts all repeated takes, records the common collection once and nets reversed ledger movements', () => {
    const d = fixture(), aggregates = reportAggregates(d, d.sheets, profiles, '2026-11-10', '2026-11-11');
    const total = sumReportRows(aggregates.managers);
    expect(total).toMatchObject({ entries: 3, merchandise: 3600, cash: 2000, momo: 500, returned: 2500, expenses: 100, credits: 200, shortage: 200, pending: 1, entrusted: 0, deposits: 0 });
    expect(sumReportRows(aggregates.days)).toMatchObject(total);
    const sections = buildReportSections(d, d.sheets, profiles, { from: '2026-11-10', to: '2026-11-11' });
    expect(sections.find(s => s.title === 'Journal de toutes les prises et fiches')?.rows).toHaveLength(3);
    const points = sections.find(s => s.title === 'Détail des points et encaissements')!;
    expect(points.rows).toHaveLength(2); expect(points.rows[0].slice(3, 11)).toEqual([2, 3000, 2000, 500, 2500, 100, 200, 200]);
    expect(sections.find(s => s.title === 'Détail de tous les clients à crédit')?.total?.at(-1)).toBe(200);
    expect(sections.find(s => s.title.startsWith('Soldes gérants'))?.rows[0]).toEqual(['Gérant Un', 10000, 0, 0, 0, 0, 10000, 0, 0, 0, 0, 10000]);
  });
  it('applies person filters to every financial section and excludes establishment-wide quantities from individual reports', () => {
    const d = fixture(), scoped = scopedReportData(d, 'm1', 'e1');
    expect(scoped.sheets.map(s => s.id)).toEqual(['a', 'b']); expect(scoped.closures[0].productTotals).toBeUndefined();
    expect(scoped.managerLedger).toHaveLength(0);
    const manager = scopedReportData(d, 'm2'); expect(manager.sheets.map(s => s.id)).toEqual(['c']); expect(manager.managerLedger).toHaveLength(0);
    const sections = buildReportSections(manager, manager.sheets, profiles, { from: '2026-11-10', to: '2026-11-11' });
    expect(sections.find(s => s.title === 'Totaux par gérant')?.rows).toHaveLength(1); expect(sections.find(s => s.title === 'Totaux par gérant')?.rows[0][0]).toBe('Gérant Deux');
  });
  it('exports daily saved quantities at their historic lot tariff and explicitly identifies incomplete dates', () => {
    const d = fixture(); d.products[0].price = 5000;
    const r = productReport(d, '2026-11-10', '2026-11-11', 'all', 'declared');
    expect(r.detailRows[0]).toMatchObject({ name: 'Nom conservé', units: 9, price: 1000, priceQuantity: 3, sales: 3000, cost: 1800, gain: 1200 });
    expect(productTotals(r.rows)).toMatchObject({ units: 9, sales: 3000, cost: 1800, gain: 1200 }); expect(r.missingDates).toEqual(['2026-11-11']);
    expect(productReport(d, '2026-11-11', '2026-11-11', 'all', 'declared').detailRows).toHaveLength(0);
  });
});
