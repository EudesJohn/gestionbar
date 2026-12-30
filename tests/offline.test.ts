import { describe, expect, it } from 'vitest';
import { applyCommand, managerBalance } from '../src/lib/domain';
import { applyLocalCommand, projectPending, referenceForDebt, resolveCommand } from '../src/lib/offline';
import { emptyData } from '../src/lib/seed';
import { today } from '../src/lib/format';
import type { Command, Profile, QueuedCommand, Sheet } from '../src/types';

const admin: Profile = { id: 'admin', name: 'Admin', role: 'admin' };
const manager: Profile = { id: 'manager', name: 'Gérant', role: 'manager' };
const queued = (command: Command, id = crypto.randomUUID()): QueuedCommand => ({ id, command, createdAt: new Date().toISOString() });
function fixture() {
  const data = emptyData(); data.securityVersion = 1;
  data.products.push({ id: 'product', name: 'Casier', category: 'Locale', stock: 100, threshold: 2, cost: 4000, price: 6000, pack: 1, stockUnit: 'case' });
  data.employees.push({ id: 'employee', name: 'Rose Test', salary: 30000, hiredOn: today(), phone: '', sponsor: '', color: '#ddd', restDay: (new Date(`${today()}T12:00:00Z`).getUTCDay() + 1) % 7, status: 'active' });
  return data;
}
function sheet(): Sheet {
  return { id: crypto.randomUUID(), employeeId: 'employee', managerId: manager.id, mode: 'amount', merchandiseValue: 60000, importedValue: null, date: today(), lines: [], cash: 50000, momo: 5000, expense: 0, expenseNote: '', deposit: 0, credit: 0, client: '', clientCredits: [{ client: 'Client Test', contact: '', amount: 2000 }], note: '', shortage: 0, status: 'validated', createdAt: '' };
}
describe('offline business operations and ordered synchronization', () => {
  it('rejects oversized employee and product names before they enter the outbox', () => {
    const source = fixture();
    const employee = { ...source.employees[0], id: crypto.randomUUID(), name: 'É'.repeat(151) };
    expect(() => applyLocalCommand(source, queued({ type: 'employee.create', payload: employee }), admin)).toThrow('150 caractères');
    const boundary = applyLocalCommand(source, queued({ type: 'employee.create', payload: { ...employee, name: 'É'.repeat(150) } }), admin);
    expect(boundary.employees.at(-1)?.name).toHaveLength(150);
    const product = { ...source.products[0], id: crypto.randomUUID(), name: 'P'.repeat(151) };
    expect(() => applyLocalCommand(source, queued({ type: 'product.create', payload: product }), admin)).toThrow('150 caractères');
    source.featureVersion = 4;
    expect(() => applyLocalCommand(source, queued({ type: 'product.update', payload: { ...source.products[0], name: product.name, family: 'other' } }), admin)).toThrow('150 caractères');
    expect(source.employees).toHaveLength(1);
    expect(source.products[0].name).toBe('Casier');
  });
  it('chains stock, custody, sale, repayment, deposit, payroll and closure locally without mutating the server snapshot', () => {
    const source = fixture();
    const items: QueuedCommand[] = [
      queued({ type: 'stock.supply', payload: { productId: 'product', quantity: 5, date: today(), note: 'Livraison test' } }),
      queued({ type: 'manager.entrust', payload: { id: crypto.randomUUID(), managerId: manager.id, date: today(), note: 'Remise test', lines: [{ productId: 'product', quantity: 10 }] } }),
      queued({ type: 'sheet.create', payload: sheet() }),
    ];
    let local = projectPending(source, items, admin).data;
    const debt = local.debts.find(d => d.kind === 'credit')!;
    items.push({ ...queued({ type: 'debt.settle', payload: { id: debt.id, amount: 1000, method: 'cash', date: today(), note: 'Reçu client' } }), debtReference: referenceForDebt(local, debt) });
    items.push(queued({ type: 'manager.deposit', payload: { id: crypto.randomUUID(), managerId: manager.id, date: today(), note: 'Dépôt test', method: 'cash', amount: 20000 } }));
    items.push(queued({ type: 'payroll.pay', payload: { employeeId: 'employee', month: today().slice(0, 7), bonus: 0 } }));
    items.push(queued({ type: 'day.close', payload: { date: today(), note: 'Fin de journée test' } }));
    const result = projectPending(source, items, admin); local = result.data;
    expect(result.blocked).toBeUndefined();
    expect(local.products[0].stock).toBe(95);
    expect(local.sheets).toHaveLength(1);
    expect(local.debts.filter(d => d.kind !== 'credit').every(d => d.balance === 0)).toBe(true);
    expect(local.debts.find(d => d.kind === 'credit')?.balance).toBe(1000);
    expect(managerBalance(local, manager.id)).toMatchObject({ merchandise: 0, cash: 31000, momo: 5000 });
    expect(local.payrolls[0].net).toBe(27000);
    expect(local.closures).toHaveLength(1);
    expect(source.products[0].stock).toBe(100); expect(source.sheets).toHaveLength(0);
    expect(projectPending(source, items, admin)).toEqual(result);
  });
  it('resolves a repayment onto the server-generated debt ID and keeps the exact request on retry', () => {
    const source = fixture();
    const custody = queued({ type: 'manager.entrust', payload: { id: crypto.randomUUID(), managerId: manager.id, date: today(), note: 'Remise test', lines: [{ productId: 'product', quantity: 10 }] } });
    const sale = queued({ type: 'sheet.create', payload: sheet() });
    const local = projectPending(source, [custody, sale], admin).data;
    const debt = local.debts.find(d => d.kind === 'credit')!;
    const payment = { ...queued({ type: 'debt.settle', payload: { id: debt.id, amount: 1000, method: 'cash', date: today(), note: '' } }), debtReference: referenceForDebt(local, debt) };
    let remote = applyCommand(source, custody.command, admin);
    remote = applyCommand(remote, sale.command, admin);
    // PostgreSQL includes a trailing separator for customers with no contact.
    const remoteDebt = remote.debts.find(d => d.kind === 'credit')!; remoteDebt.note += ' · ';
    const resolved = resolveCommand(payment, remote);
    expect(resolved.payload).toMatchObject({ id: remoteDebt.id });
    expect(remoteDebt.id).not.toBe(debt.id);
    expect(applyLocalCommand(remote, payment, admin).debts.find(d => d.id === remoteDebt.id)?.balance).toBe(1000);
    expect(resolveCommand({ ...payment, serverCommand: resolved }, emptyData())).toEqual(resolved);
  });
  it('met une opération refusée de côté sans paralyser les actions indépendantes', () => {
    const source = fixture();
    source.debts.push({ id: 'debt-500', employeeId: 'employee', date: today(), kind: 'shortage', amount: 500, balance: 500, note: 'Manquant' });
    const comptage = queued({ type: 'inventory.record', payload: { id: crypto.randomUUID(), date: today(), kind: 'control', note: 'Comptage refusé', lines: [{ productId: 'product', actual: 1 }] } });
    comptage.error = 'Ce comptage est daté avant le précédent inventaire.';
    const liberation = queued({ type: 'employee.depart', payload: { id: 'employee', date: today(), reason: 'Départ décidé' } });
    const result = projectPending(source, [comptage, liberation], admin);
    expect(result.blockedItems.map(b => b.id)).toEqual([comptage.id]);
    // La libération indépendante passe, la dette de 500 reste, le stock n'est pas touché par le comptage refusé.
    expect(result.data.employees[0].status).toBe('departed');
    expect(result.data.debts.find(d => d.id === 'debt-500')?.balance).toBe(500);
    expect(result.data.products[0].stock).toBe(100);
    // Même chose côté gérant : sa demande de libération n'est pas paralysée.
    const demande = projectPending(source, [comptage, queued({ type: 'employee.depart', payload: { id: 'employee', date: today(), reason: 'Départ décidé' } })], manager);
    expect(demande.data.employees[0].releaseStatus).toBe('pending');
    const tooMuch = queued({ type: 'manager.entrust', payload: { id: crypto.randomUUID(), managerId: manager.id, date: today(), note: 'Remise', lines: [{ productId: 'product', quantity: 101 }] } });
    expect(projectPending(source, [tooMuch], admin).blocked?.error).toContain('Stock insuffisant');
  });
});

describe('suppression définitive (administration)', () => {
  it('anonymise la serveuse, conserve dette et historique, refuse le gérant', () => {
    const source = fixture();
    source.employees[0].phone = '0100000000'; source.employees[0].sponsor = 'Parrain';
    source.debts.push({ id: 'd500', employeeId: 'employee', date: today(), kind: 'shortage', amount: 500, balance: 500, note: 'Manquant' });
    const cmd = queued({ type: 'employee.delete', payload: { id: 'employee', reason: 'Départ définitif' } });
    expect(() => applyLocalCommand(source, cmd, manager)).toThrow('rôle');
    const after = applyLocalCommand(source, cmd, admin);
    expect(after.employees[0].name).toBe('Serveuse supprimée');
    expect(after.employees[0].phone).toBe('');
    expect(after.employees[0].status).toBe('departed');
    expect(after.debts.find(d => d.id === 'd500')?.balance).toBe(500);
    expect(() => applyLocalCommand(after, cmd, admin)).toThrow('déjà supprimée');
  });
});
