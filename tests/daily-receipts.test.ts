import { describe, expect, it } from 'vitest';
import { applyCommand, debtTotal, managerBalance, managerFamilyBalance, payrollPreview } from '../src/lib/domain';
import { calculatePeriod, newPayPeriod } from '../src/lib/business';
import { dailyReceiptProgress } from '../src/lib/daily-receipts';
import { buildReportSections } from '../src/lib/report-export';
import { emptyData } from '../src/lib/seed';
import { today } from '../src/lib/format';
import type { DailyEmployeeInput, Data, Profile } from '../src/types';
import { projectPending } from '../src/lib/offline';

const manager: Profile = { id: 'manager', name: 'Gérant', role: 'manager' };
const admin: Profile = { id: 'admin', name: 'Admin', role: 'admin' };
const date = today();
const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
function fixture() {
  const data = emptyData();
  Object.assign(data, { featureVersion: 4, dailyControlVersion: 1, attendanceStartsOn: date, dailyReceiptVersion: 1, dailyReceiptStartsOn: date, attendance: [], dailyManagerPoints: [] });
  data.employees = ['one', 'two', 'three'].map(id => ({ id, name: `Serveuse ${id}`, hiredOn: '2026-01-01', salary: 45000, phone: '', sponsor: '', color: '#dddddd', status: 'active', restDay: (dow + 1) % 7 }));
  data.managerLedger.push({ id: 'initial', managerId: manager.id, date, kind: 'entrust', merchandiseDelta: 2_000_000, sobebraDelta: 1_200_000, otherDelta: 800_000, cashDelta: 0, momoDelta: 0, employeeDebt: 0, note: 'Remise initiale' });
  return data;
}
function record(data: Data, employeeId: string, changes: Partial<DailyEmployeeInput> = {}, actor = manager) {
  return applyCommand(data, { type: 'day.employee', payload: { id: `point-${employeeId}`, date, employeeId, status: 'worked', cash: 0, momo: 0, shortage: 0, clientCredits: [], ...changes } }, actor);
}
const finalize = (data: Data, other = 300000, actor = manager) => applyCommand(data, { type: 'day.finalize', payload: { id: 'final', date, managerId: manager.id, other, note: '' } }, actor);

describe('direct daily receipts', () => {
  it('requires every server, preserves all money, and subtracts the family split once at finalization', () => {
    let data = record(fixture(), 'one', { cash: 750000, momo: 100000, shortage: 20000, clientCredits: [{ client: 'Client Koffi', contact: '+229 0102030405', amount: 30000 }] });
    expect(managerBalance(data, manager.id).merchandise).toBe(2_000_000);
    expect(data.sheets[0]).toMatchObject({ merchandiseValue: 900000, shortage: 20000, entrySource: 'daily_receipt' });
    expect(() => finalize(data)).toThrow('chaque serveuse');
    data = record(data, 'two', { cash: 100000 });
    data.employees.find(e => e.id === 'three')!.restDay = dow;
    data = record(data, 'three', { status: 'rest' });
    expect(dailyReceiptProgress(data, date).every(row => row.complete)).toBe(true);
    data = finalize(data);
    expect(managerFamilyBalance(data, manager.id)).toMatchObject({ merchandise: 1_000_000, sobebra: 500000, other: 500000, unallocated: 0 });
    expect(managerBalance(data, manager.id)).toMatchObject({ cash: 850000, momo: 100000 });
    expect(data.dailyManagerPoints![0]).toMatchObject({ total: 1000000, sobebra: 700000, other: 300000, cash: 850000, momo: 100000, credit: 30000, shortage: 20000 });
    expect(data.closures).toHaveLength(1);
    expect(() => finalize(data)).toThrow('clôturée');
  });

  it('keeps client debt out of payroll and counts an absence as exactly 1,000 at a salary of 45,000', () => {
    let data = record(fixture(), 'one', { cash: 1000, shortage: 500, clientCredits: [{ client: 'Client', contact: '97000000', amount: 5000 }] });
    data = record(data, 'two', { status: 'absent' });
    expect(debtTotal(data, 'one')).toBe(500);
    expect(payrollPreview(data, data.employees[0], date.slice(0, 7)).deductions).toBe(500);
    const one = calculatePeriod(data, newPayPeriod(data, data.employees[0], date.slice(0, 7), 'salary-one'));
    expect(one.reservations).toHaveLength(1);
    expect(one.reservations[0].kind).toBe('shortage');
    const two = calculatePeriod(data, newPayPeriod(data, data.employees[1], date.slice(0, 7), 'salary-two'));
    expect(two).toMatchObject({ base: 44000, dailyAbsenceDays: 1, dailyAbsenceAmount: 1000, net: 44000 });
  });

  it('blocks missing client contact, duplicate points, amounts on rest days, and negative or excessive splits', () => {
    expect(() => record(fixture(), 'one', { clientCredits: [{ client: 'Client', contact: '', amount: 1000 }] })).toThrow('numéro');
    expect(() => record(fixture(), 'one', { status: 'rest', cash: 1 })).toThrow('montants');
    const resting = fixture(); resting.employees[0].restDay = dow;
    expect(() => record(resting, 'one', { cash: 1000 })).toThrow('Jour de repos bloquant');
    expect(() => record(resting, 'one', { status: 'absent' })).toThrow('Jour de repos bloquant');
    expect(record(resting, 'one', { status: 'rest' }).attendance).toMatchObject([{ employeeId: 'one', status: 'rest' }]);
    let data = record(fixture(), 'one', { cash: 5000 });
    expect(() => record(data, 'one')).toThrow('déjà enregistré');
    data = record(record(data, 'two'), 'three');
    expect(() => finalize(data, -1)).toThrow('montant entier');
    expect(() => finalize(data, 5001)).toThrow('dépasse le total');
    expect(() => finalize(data, 0, { ...manager, id: 'other' })).toThrow('autre compte');
  });

  it('prints every server with rest/absence and unchanged family and money totals', () => {
    let data = record(fixture(), 'one', { cash: 70000, momo: 20000, shortage: 10000 });
    data.employees.find(e => e.id === 'two')!.restDay = dow;
    data = record(record(data, 'two', { status: 'rest' }), 'three', { status: 'absent' });
    data = finalize(data, 30000);
    const sections = buildReportSections(data, data.sheets, [manager, admin], { from: date, to: date });
    const attendance = sections.find(s => s.title.startsWith('Fiche journalière'))!;
    expect(attendance.rows).toHaveLength(3);
    expect(attendance.rows[1][2]).toBe('Repos');
    expect(attendance.rows[2][2]).toBe('N’a pas travaillé');
    expect(attendance.total).toEqual(['TOTAL', '', '', 70000, 20000, 10000, 0, 100000, 1000]);
    expect(sections.find(s => s.title.startsWith('Répartition quotidienne'))!.rows[0].slice(2, 5)).toEqual([70000, 30000, 100000]);
  });

  it('waits for both manager accounts, keeps debts and cash separate, then recharges without changing the closed point', () => {
    const second: Profile = { id: 'second', name: 'Deuxième gérant', role: 'manager' };
    let data = fixture();
    data.managerLedger.push({ id: 'second-stock', managerId: second.id, date, kind: 'entrust', merchandiseDelta: 100000, sobebraDelta: 50000, otherDelta: 50000, cashDelta: 0, momoDelta: 0, employeeDebt: 0, note: 'Deuxième comptoir' });
    data = record(data, 'one', { cash: 10000 });
    data = record(data, 'two', { cash: 20000 }, second);
    data.employees.find(e => e.id === 'three')!.restDay = dow;
    data = record(data, 'three', { status: 'rest' });
    expect(() => applyCommand(data, { type: 'manager.deposit', payload: { id: 'too-soon', date, managerId: manager.id, amount: 1000, method: 'cash', note: 'Dépôt anticipé' } }, manager)).toThrow('répartition');
    data = finalize(data, 5000);
    expect(data.closures).toHaveLength(0);
    expect(managerFamilyBalance(data, second.id).merchandise).toBe(100000);
    data = applyCommand(data, { type: 'day.finalize', payload: { id: 'second-point', date, managerId: second.id, other: 10000, note: '' } }, second);
    expect(data.closures).toHaveLength(1);
    expect(managerBalance(data, second.id)).toMatchObject({ merchandise: 80000, cash: 20000, momo: 0 });
    const points = structuredClone(data.dailyManagerPoints);
    data.products.push({ id: 'water', name: 'Eau', family: 'other', category: 'Autre', pack: 1, price: 500, cost: 200, stock: 100, threshold: 0, stockUnit: 'bottle' });
    data = applyCommand(data, { type: 'manager.entrust', payload: { id: 'recharge', date, managerId: second.id, note: 'Nouvelle remise après point', lines: [{ productId: 'water', quantity: 10 }] } }, admin);
    expect(data.dailyManagerPoints).toEqual(points);
    expect(managerFamilyBalance(data, second.id)).toMatchObject({ merchandise: 85000, sobebra: 40000, other: 45000 });
  });

  it('replays direct offline operations deterministically and retains the source snapshot', () => {
    const source = fixture();
    const commands = ['one', 'two', 'three'].map((employeeId, i) => ({ id: `queued-${i}`, createdAt: `${date}T23:00:00Z`, command: { type: 'day.employee' as const, payload: { id: `sheet-${i}`, date, employeeId, status: 'worked' as const, cash: 1000, momo: 0, shortage: 500, clientCredits: [] } } }));
    const first = projectPending(source, commands, manager), second = projectPending(source, commands, manager);
    expect(first.blocked).toBeUndefined();
    expect(first).toEqual(second);
    expect(first.data.debts).toHaveLength(3);
    expect(source.sheets).toHaveLength(0);
    expect(source.attendance).toHaveLength(0);
  });
});
