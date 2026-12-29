import type { Command, Data, DailyManagerPoint, Profile } from '../types';
import { assertDailyAttendance, attendanceRequired, attendanceRoster, recordAttendance } from './attendance';
import { today } from './format';
import { consignmentDeclaredValue } from './consignments';

const ensure: (condition: unknown, message: string) => asserts condition = (condition, message) => { if (!condition) throw new Error(message); };
const amount = (value: number) => ensure(Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000, 'Indiquez un montant entier de 0 à 1 000 000 000 FCFA.');
export const receiptDay = (data: Data, date: string) => data.dailyReceiptVersion === 1 && date >= (data.dailyReceiptStartsOn || today());
export function dailyReceiptProgress(data: Data, date: string) {
  const roster = attendanceRoster(data, date);
  return roster.map(employee => {
    const attendance = data.attendance?.find(a => a.employeeId === employee.id && a.date === date);
    const sheets = data.sheets.filter(s => s.date === date && s.employeeId === employee.id && s.status === 'validated');
    const complete = !!attendance && (attendance.status !== 'worked' || sheets.some(s => s.collectionStatus !== 'pending'));
    return { employee, attendance, sheets, complete };
  });
}
export function applyDailyReceiptCommand(data: Data, command: Command, profile: Profile, uid: () => string, now: string) {
  if (command.type !== 'day.employee' && command.type !== 'day.finalize') return false;
  const c = command.payload;
  ensure(/^\d{4}-\d{2}-\d{2}$/.test(c.date) && !Number.isNaN(Date.parse(c.date)) && new Date(c.date).toISOString().slice(0, 10) === c.date && c.date <= today(), 'Date invalide ou future.');
  ensure(receiptDay(data, c.date) && attendanceRequired(data, c.date), 'La saisie directe des points n’est pas activée pour cette date.');
  ensure(!data.closures.some(d => d.date === c.date), 'Journée déjà clôturée.');
  data.dailyManagerPoints ||= [];
  if (command.type === 'day.employee') {
    const row = command.payload;
    ensure(!data.dailyManagerPoints.some(p => p.managerId === profile.id && p.date === row.date), 'Le point de ce compte gérant est déjà validé.');
    ensure(!data.sheets.some(s => s.date === row.date && s.status === 'validated' && s.collectionStatus === 'pending'), 'Terminez les anciennes prises en attente avant la saisie directe de cette journée.');
    ensure(!data.sheets.some(s => s.employeeId === row.employeeId && s.date === row.date && s.status === 'validated'), 'Le point de cette serveuse est déjà enregistré pour la journée.');
    ensure(!data.sheets.some(s => s.id === row.id), 'Cette fiche existe déjà.');
    ensure(!data.payPeriods?.some(p => p.employeeId === row.employeeId && p.status === 'closed' && p.startsOn <= row.date && p.endsOn >= row.date), 'Période de paie déjà clôturée : une correction de paie est nécessaire.');
    for (const value of [row.cash, row.momo, row.shortage]) amount(value);
    ensure(Array.isArray(row.clientCredits) && row.clientCredits.length <= 20, 'Limite de 20 clients par fiche.');
    const credits = row.clientCredits.map(client => {
      amount(client.amount);
      ensure(client.amount > 0 && client.client.trim().length >= 2 && client.client.trim().length <= 150 && client.contact.trim().length >= 3 && client.contact.trim().length <= 80, 'Indiquez le nom, le numéro et le montant de chaque dette client.');
      return { ...client, client: client.client.trim(), contact: client.contact.trim() };
    });
    const credit = credits.reduce((n, client) => n + client.amount, 0);
    const total = row.cash + row.momo + row.shortage + credit;
    amount(total);
    ensure(!credit || data.settings.creditAllowed, 'Les ventes à crédit sont désactivées.');
    ensure(row.status === 'worked' || total === 0, 'Une serveuse au repos ou absente ne peut pas avoir de montants.');
    recordAttendance(data, row.date, [{ employeeId: row.employeeId, status: row.status }], profile, uid, now, false);
    if (row.status === 'worked') {
      data.sheets.push({ id: row.id, date: row.date, employeeId: row.employeeId, mode: 'amount', entrySource: 'daily_receipt', merchandiseValue: total,
        managerId: profile.id, managerAssignment: 'connected', collectionStatus: 'recorded', collectionSheetId: row.id, lines: [], cash: row.cash, momo: row.momo,
        shortage: row.shortage, expense: 0, expenseNote: '', deposit: 0, credit, client: credits.map(c => `${c.client} · ${c.contact}`).join(' ; '), clientCredits: credits,
        note: '', shortageBasis: 'amount', status: 'validated', createdAt: now });
      if (row.shortage) data.debts.push({ id: uid(), employeeId: row.employeeId, date: row.date, kind: 'shortage', amount: row.shortage, balance: row.shortage, sheetId: row.id, note: `Manquant de la fiche du ${row.date}` });
      for (const client of credits) data.debts.push({ id: uid(), employeeId: row.employeeId, date: row.date, kind: 'credit', amount: client.amount, balance: client.amount, sheetId: row.id, note: `${client.client} · ${client.contact}` });
      data.managerLedger.push({ id: uid(), managerId: profile.id, date: row.date, kind: 'collection', merchandiseDelta: 0, cashDelta: row.cash, momoDelta: row.momo,
        employeeDebt: row.shortage + credit, note: `Point de la serveuse · ${data.employees.find(e => e.id === row.employeeId)!.name}`, sheetId: row.id });
    }
  } else {
    const row = command.payload;
    ensure(profile.role === 'admin' || row.managerId === profile.id, 'Ce point appartient à un autre compte gérant.');
    ensure(!data.dailyManagerPoints.some(p => p.managerId === row.managerId && p.date === row.date), 'Le point de ce compte gérant est déjà validé.');
    const missing = dailyReceiptProgress(data, row.date).filter(r => !r.complete);
    ensure(!missing.length, `Renseignez le point de chaque serveuse : ${missing.map(r => r.employee.name).join(', ')}.`);
    assertDailyAttendance(data, row.date);
    ensure(row.note.trim().length <= 1000, 'Observation trop longue.');
    ensure(!data.sheets.some(s => s.date === row.date && s.status === 'validated' && s.collectionStatus === 'pending'), 'Terminez les prises en attente avant de valider la journée.');
    const sheets = data.sheets.filter(s => s.date === row.date && s.managerId === row.managerId && s.status === 'validated' && s.entrySource === 'daily_receipt');
    const total = sheets.reduce((n, s) => n + (s.merchandiseValue || 0), 0);
    amount(total); amount(row.other);
    ensure(row.other <= total, 'Le montant des autres produits dépasse le total de la journée.');
    const sobebra = total - row.other;
    // L'argent des boissons consignées payées ce jour est dans le cash/Momo
    // déclaré, mais leur valeur est déjà sortie de la responsabilité du
    // gérant à la consignation (ou au retrait payé) : la validation ne la
    // déduit pas une deuxième fois. La répartition par famille déclarée
    // doit donc inclure cet argent, dans la famille du produit consigné.
    const consigned = consignmentDeclaredValue(data, row.managerId, row.date);
    const reductionSobebra = sobebra - consigned.sobebra;
    const reductionOther = row.other - consigned.other;
    ensure(reductionSobebra >= 0 && reductionOther >= 0,
      'La répartition Sobebra / autres produits doit inclure l’argent des boissons consignées payées ce jour, dans la famille de chaque produit consigné. Vérifiez le montant des autres produits.');
    const reduction = reductionSobebra + reductionOther;
    const ledger = data.managerLedger.filter(l => l.managerId === row.managerId);
    const balance = ledger.reduce((b, l) => ({ total: b.total + l.merchandiseDelta, sobebra: b.sobebra + (l.sobebraDelta || 0), other: b.other + (l.otherDelta || 0) }), { total: 0, sobebra: 0, other: 0 });
    ensure(reduction <= balance.total, 'Le total de la journée dépasse la marchandise confiée au gérant.');
    ensure(reduction === 0 || balance.total === balance.sobebra + balance.other, 'L’administrateur doit répartir le solde initial entre Sobebra et Autres produits.');
    ensure(reductionSobebra <= balance.sobebra && reductionOther <= balance.other, 'Le montant dépasse la marchandise disponible dans une famille.');
    const point: DailyManagerPoint = { id: row.id, managerId: row.managerId, date: row.date, total, sobebra, other: row.other,
      cash: sheets.reduce((n, s) => n + s.cash, 0), momo: sheets.reduce((n, s) => n + s.momo, 0), shortage: sheets.reduce((n, s) => n + s.shortage, 0), credit: sheets.reduce((n, s) => n + s.credit, 0), note: row.note.trim(), createdAt: now };
    data.dailyManagerPoints.push(point);
    if (reduction) data.managerLedger.push({ id: uid(), managerId: row.managerId, date: row.date, kind: 'sales', merchandiseDelta: -reduction, sobebraDelta: -reductionSobebra, otherDelta: -reductionOther,
      cashDelta: 0, momoDelta: 0, employeeDebt: 0, note: `Point de la journée · Sobebra ${sobebra} FCFA · Autres produits ${row.other} FCFA${consigned.total ? ` · dont boissons consignées payées ${consigned.total} FCFA déjà sorties de la responsabilité` : ''}` });
    const waiting = data.sheets.some(s => s.date === row.date && s.status === 'validated' && s.entrySource === 'daily_receipt' && !data.dailyManagerPoints!.some(p => p.date === row.date && p.managerId === s.managerId));
    if (!waiting) data.closures.push({ id: uid(), date: row.date, closedAt: now, note: row.note.trim() });
  }
  return true;
}
