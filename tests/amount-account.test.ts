import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { emptyData } from '../src/lib/seed';
import { applyCommand, managerBalance, payrollPreview } from '../src/lib/domain';
import { today, shiftDate } from '../src/lib/format';
import type { Data, Profile, Sheet } from '../src/types';

const admin: Profile = { id: randomUUID(), name: 'Admin Test', role: 'admin' };
const manager: Profile = { id: randomUUID(), name: 'Gérant Test', role: 'manager' };
function fixture() {
  const data = emptyData();
  data.products.push({ id: 'case', name: 'Casier test', category: 'Locale', stockUnit: 'case', pack: 1, price: 6000, cost: 4000, stock: 100, threshold: 2 });
  data.employees.push({ id: 'employee', name: 'Rose Test', salary: 30000, phone: '', sponsor: '', hiredOn: shiftDate(today(), -60), color: '#dddddd', status: 'active', restDay: (new Date(`${today()}T12:00:00Z`).getUTCDay() + 1) % 7 });
  return data;
}
function amountSheet(overrides: Partial<Sheet> = {}): Sheet {
  return { id: randomUUID(), mode: 'amount', managerId: manager.id, date: today(), employeeId: 'employee', merchandiseValue: 100000, importedValue: 20000, lines: [], cash: 80000, momo: 15000, expense: 0, expenseNote: '', deposit: 0, credit: 0, client: '', clientCredits: [], note: '', shortage: 0, status: 'validated', createdAt: '', ...overrides };
}
function entrust(data: Data, quantity = 20) {
  return applyCommand(data, { type: 'manager.entrust', payload: { id: randomUUID(), date: today(), managerId: manager.id, lines: [{ productId: 'case', quantity }], note: 'Remise contrôlée' } }, admin);
}
describe('amount-only daily entry and custody invariants', () => {
  it('values 10 cases at 6,000 as 60,000, without multiplying by bottles', () => {
    const data = entrust(fixture(), 10);
    expect(data.products[0].stock).toBe(90);
    expect(managerBalance(data, manager.id)).toEqual({ merchandise: 60000, cash: 0, momo: 0, total: 60000 });
  });
  it('records a 5,000 debt on the employee and only transfers the actual 95,000 into the manager cash/Momo', () => {
    let data = entrust(fixture());
    data = applyCommand(data, { type: 'sheet.create', payload: amountSheet() }, manager);
    expect(data.products[0].stock).toBe(80); // No second stock issue at daily entry.
    expect(data.sheets[0].lines).toEqual([]);
    expect(data.sheets[0].shortage).toBe(5000);
    expect(data.debts[0]).toMatchObject({ employeeId: 'employee', balance: 5000 });
    expect(managerBalance(data, manager.id)).toEqual({ merchandise: 20000, cash: 80000, momo: 15000, total: 115000 });
    expect(payrollPreview(data, data.employees[0], today().slice(0, 7)).net).toBe(25000);
    data = applyCommand(data, { type: 'manager.deposit', payload: { id: randomUUID(), managerId: manager.id, date: today(), amount: 80000, method: 'cash', note: 'Dépôt au promoteur' } }, manager);
    expect(managerBalance(data, manager.id)).toEqual({ merchandise: 20000, cash: 0, momo: 15000, total: 35000 });
    expect(data.debts[0].balance).toBe(5000);
  });
  it('tracks each credit customer and repayment without creating new sales or stock movements', () => {
    let data = entrust(fixture());
    const s = amountSheet({ momo: 10000, clientCredits: [{ client: 'Client A', contact: '000000', amount: 3000 }, { client: 'Client B', contact: '', amount: 2000 }] });
    data = applyCommand(data, { type: 'sheet.create', payload: s }, manager);
    expect(data.debts).toHaveLength(3);
    expect(data.sheets[0].credit).toBe(5000);
    const credit = data.debts.find(d => d.kind === 'credit')!;
    const movements = data.movements.length;
    data = applyCommand(data, { type: 'debt.settle', payload: { id: credit.id, amount: 1000, date: today(), method: 'momo', note: 'Client revenu payer' } }, manager);
    expect(managerBalance(data, manager.id).momo).toBe(11000);
    expect(data.sheets).toHaveLength(1); expect(data.movements).toHaveLength(movements);
    expect(data.debts.find(d => d.id === credit.id)?.balance).toBe(2000);
  });
  it('retains an inventory gap without erasing evidence or charging a random employee', () => {
    let data = entrust(fixture(), 10);
    data = applyCommand(data, { type: 'manager.inventory', payload: { id: randomUUID(), managerId: manager.id, date: today(), actual: 58000, note: 'Écart à vérifier' } }, manager);
    expect(data.managerInventories[0]).toMatchObject({ expected: 60000, actual: 58000, gap: -2000 });
    expect(managerBalance(data, manager.id).merchandise).toBe(60000);
    expect(data.debts).toHaveLength(0);
  });
  it('reverses deposits and sheets once, preserving original entries and central stock', () => {
    let data = entrust(fixture()); const sheet = amountSheet();
    data = applyCommand(data, { type: 'sheet.create', payload: sheet }, manager);
    const depositId = randomUUID();
    data = applyCommand(data, { type: 'manager.deposit', payload: { id: depositId, managerId: manager.id, date: today(), amount: 80000, method: 'cash', note: 'Dépôt test' } }, manager);
    expect(() => applyCommand(data, { type: 'sheet.reverse', payload: { id: sheet.id, reason: 'Correction de saisie' } }, manager)).toThrow('déposés');
    data = applyCommand(data, { type: 'manager.reverse', payload: { id: depositId, reason: 'Dépôt saisi par erreur' } }, admin);
    expect(managerBalance(data, manager.id).cash).toBe(80000);
    expect(() => applyCommand(data, { type: 'manager.reverse', payload: { id: depositId, reason: 'Deuxième correction' } }, admin)).toThrow('déjà annulée');
    data = applyCommand(data, { type: 'sheet.reverse', payload: { id: sheet.id, reason: 'Correction de saisie' } }, manager);
    expect(managerBalance(data, manager.id)).toEqual({ merchandise: 120000, cash: 0, momo: 0, total: 120000 });
    expect(data.products[0].stock).toBe(80); expect(data.debts[0].balance).toBe(0);
    expect(data.managerLedger.filter(e => e.kind === 'reversal')).toHaveLength(2);
  });
  it('rejects incomplete credits, deposits inside sheets and another manager’s corrections', () => {
    let data = entrust(fixture());
    expect(() => applyCommand(data, { type: 'sheet.create', payload: amountSheet({ clientCredits: [{ client: 'Client', contact: '', amount: 0 }] }) }, manager)).toThrow('montant dû');
    expect(() => applyCommand(data, { type: 'sheet.create', payload: amountSheet({ deposit: 1000 }) }, manager)).toThrow('dépôts');
    const sheet = amountSheet(); data = applyCommand(data, { type: 'sheet.create', payload: sheet }, manager);
    const other: Profile = { ...manager, id: 'other-manager' };
    expect(() => applyCommand(data, { type: 'sheet.reverse', payload: { id: sheet.id, reason: 'Correction étrangère' } }, other)).toThrow('autre compte');
    expect(() => applyCommand(data, { type: 'debt.settle', payload: { id: data.debts[0].id, amount: 100, method: 'cash', date: today(), note: '' } }, other)).toThrow('autre compte');
  });
  it('allows funded deposits and value counts after the point while keeping the original sales and remises locked', () => {
    let data = entrust(fixture());
    data=applyCommand(data,{type:'sheet.create',payload:amountSheet()},manager);
    data.closures.push({ id: 'closed', date: today(), closedAt: new Date().toISOString(), note: 'Contrôle terminé' });
    const sheets=structuredClone(data.sheets);
    data=applyCommand(data, { type: 'manager.deposit', payload: { id: randomUUID(), managerId: manager.id, date: today(), amount: 1000, method: 'cash', note: 'Après clôture' } }, manager);
    expect(managerBalance(data,manager.id).cash).toBe(79000);
    data=applyCommand(data, { type: 'manager.inventory', payload: { id: randomUUID(), managerId: manager.id, date: today(), actual: 20000, note: 'Après clôture' } }, manager);
    expect(data.managerInventories[0].gap).toBe(0);expect(data.sheets).toEqual(sheets);
    expect(()=>entrust(data,1)).toThrow('clôturée');
    expect(() => applyCommand(data, { type: 'manager.reverse', payload: { id: data.managerLedger[0].id, reason: 'Correction après clôture' } }, admin)).toThrow('clôturée');
  });
});

let db: PGlite; let day: string;
const a = randomUUID(), m = randomUUID(), m2 = randomUUID(), e = randomUUID(), p = randomUUID();
const sessions = new Map<string, string>();
async function user(id: string, aal = 'aal2') {
  await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)", [id, JSON.stringify({ sub: id, aal, session_id: sessions.get(id) })]);
}
async function command(type: string, payload: object, id = randomUUID()) { return db.query('select public.apply_command($1,$2::jsonb)', [id, JSON.stringify({ type, payload })]); }
async function snapshot() { return (await db.query<{ snapshot: { data: Data } }>('select public.get_snapshot() as snapshot')).rows[0].snapshot.data; }
beforeAll(async () => {
  db = new PGlite();
  await db.exec(`create role anon;create role authenticated;create schema auth;
    create table auth.users(id uuid primary key,email text,encrypted_password text,raw_user_meta_data jsonb not null default '{}');
    create table auth.sessions(id uuid primary key,user_id uuid not null,created_at timestamptz not null default now(),not_after timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
    grant usage on schema auth,public to anon,authenticated;grant execute on function auth.uid(),auth.jwt() to anon,authenticated;`);
  for (const filename of ['202611160001_comptoir.sql','202611160002_phase1_rules.sql','202611160003_remove_entry_role.sql','202611160004_security_hardening.sql','202611160005_admin_credentials.sql','202611170006_amounts_and_manager_account.sql','202611170007_disable_mfa_temporarily.sql']) {
    await db.exec(await readFile(new URL('../supabase/migrations/' + filename, import.meta.url), 'utf8'));
  }
  await db.query("insert into auth.users(id,email) values($1,'admin@test.example'),($2,'manager@test.example')", [a, m]);
  await db.query("update public.profiles set role='admin' where id=$1", [a]);
  await db.query("update public.profiles set role='manager' where id=$1", [m]);
  await db.query("insert into auth.users(id,email) values($1,'second-manager@test.example')", [m2]);
  await db.query("update public.profiles set role='manager' where id=$1", [m2]);
  for (const id of [a, m, m2]) { const sid = randomUUID(); sessions.set(id, sid); await db.query('insert into auth.sessions(id,user_id) values($1,$2)', [sid,id]); }
  day = (await db.query<{ day: string }>("select to_char(public.local_day(),'YYYY-MM-DD') as day")).rows[0].day;
  await db.exec('set role authenticated'); await user(a);
  await command('employee.create', { id: e, name: 'Rose Test', phone: '', sponsor: '', hiredOn: day, salary: 30000, color: '#dddddd', restDay: 0 });
  await command('product.create', { id: p, name: 'Casier 6000', category: 'Locale', pack: 1, price: 6000, cost: 4000, stock: 100, threshold: 2, stockUnit: 'case' });
}, 60000);
afterAll(async () => { await db?.close(); });
describe.sequential('PostgreSQL custody ledger and amount entry', () => {
  it('allows a password session without AAL2 while keeping the active role and session checks', async () => {
    await user(a, 'aal1');
    const status = (await db.query<{ status: { mfaRequired: boolean; role: string } }>('select public.get_security_status() as status')).rows[0].status;
    expect(status).toMatchObject({ mfaRequired: false, role: 'admin' });
    const data = await snapshot(); expect(data.securityVersion).toBe(1);
    await user(a);
  });
  it('adds 60,000 for 10 cases and retries an entrusted command without a duplicate', async () => {
    await user(a); const id = randomUUID();
    const payload = { id: randomUUID(), managerId: m, date: day, lines: [{ productId: p, quantity: 10 }], note: 'Dix casiers' };
    await command('manager.entrust', payload, id); await command('manager.entrust', payload, id);
    const data = await snapshot();
    expect(data.calculationVersion).toBe(3); expect(data.products[0].stock).toBe(90);
    expect(managerBalance(data,m).merchandise).toBe(60000); expect(data.managerLedger).toHaveLength(1);
  });
  it('keeps purchase prices and financial audit out of the manager response', async () => {
    await user(m); const data = await snapshot();
    expect(data.products[0].cost).toBe(0); expect(data.audit).toEqual([]);
    await expect(db.query('select * from public.products')).rejects.toThrow();
    await expect(command('product.create', {})).rejects.toThrow('administrateur');
    await expect(command('manager.entrust', {})).rejects.toThrow('administrateur');
  });
  it('calculates the 100,000 / 80,000 / 15,000 example and one 5,000 employee debt', async () => {
    await user(a); await command('manager.entrust', { id: randomUUID(), managerId: m, date: day, lines: [{ productId: p, quantity: 10 }], note: 'Complément de marchandise' });
    await user(m); const request = randomUUID();
    const payload = { id: randomUUID(), mode: 'amount', date: day, employeeId: e, managerId: a, merchandiseValue: 100000, importedValue: 30000, lines: [], cash: 80000, momo: 15000, expense: 0, expenseNote: '', deposit: 0, credit: 9999, clientCredits: [], note: '' };
    await command('sheet.create', payload, request); await command('sheet.create', payload, request);
    const data = await snapshot();
    expect(data.sheets).toHaveLength(1); expect(data.sheets[0]).toMatchObject({ managerId: m, mode: 'amount', merchandiseValue: 100000, shortage: 5000, credit: 0, lines: [] });
    expect(data.debts[0]).toMatchObject({ employeeId: e, amount: 5000, balance: 5000 });
    expect(data.products[0].stock).toBe(80);
    expect(managerBalance(data,m)).toEqual({ merchandise: 20000, cash: 80000, momo: 15000, total: 115000 });
    await expect(command('sheet.create', { ...payload, id: randomUUID() })).rejects.toThrow();
  });
  it('separates deposits and repayments from sales and refuses over-deposit', async () => {
    await user(m); const before = await snapshot();
    const request = randomUUID(); const payload = { id: randomUUID(), managerId: a, date: day, method: 'cash', amount: 80000, note: 'Reçu de dépôt' };
    await command('manager.deposit', payload, request); await command('manager.deposit', payload, request);
    let data = await snapshot(); expect(managerBalance(data,m).cash).toBe(0);
    await expect(command('manager.deposit', { ...payload, id: randomUUID(), amount: 1 })).rejects.toThrow('dépasse');
    const debt = data.debts[0]; const settlementId = randomUUID();
    await command('debt.settle', { id: debt.id, date: day, amount: 2000, method: 'momo', note: 'Remboursement partiel' }, settlementId);
    await command('debt.settle', { id: debt.id, date: day, amount: 2000, method: 'momo', note: 'Remboursement partiel' }, settlementId);
    data = await snapshot(); expect(managerBalance(data,m).momo).toBe(17000); expect(data.debts[0].balance).toBe(3000);
    expect(data.sheets).toHaveLength(before.sheets.length); expect(data.products[0].stock).toBe(80);
  });
  it('compares an inventory in value without rewriting the immutable account', async () => {
    await user(m); await command('manager.inventory', { id: randomUUID(), managerId: a, date: day, actual: 18000, note: 'Comptage à vérifier' });
    const data = await snapshot(); expect(data.managerInventories[0]).toMatchObject({ managerId: m, expected: 20000, actual: 18000, gap: -2000 });
    expect(managerBalance(data,m).merchandise).toBe(20000);
    await expect(db.query('delete from public.manager_ledger')).rejects.toThrow();
  });
  it('reverses entrusted stock and a Momo deposit exactly once', async () => {
    await user(a); const before = await snapshot(); const entrustId = randomUUID();
    await command('manager.entrust', { id: entrustId, managerId: m, date: day, lines: [{ productId: p, quantity: 2 }], note: 'Remise à corriger' });
    const reverseId = randomUUID(); const reversal = { id: entrustId, reason: 'Erreur de remise confirmée' };
    await command('manager.reverse', reversal, reverseId); await command('manager.reverse', reversal, reverseId);
    expect(managerBalance(await snapshot(), m)).toEqual(managerBalance(before, m));
    expect((await snapshot()).products[0].stock).toBe(before.products[0].stock);
    await expect(command('manager.reverse', reversal)).rejects.toThrow('déjà annulée');
    await user(m); const depositId = randomUUID();
    await command('manager.deposit', { id: depositId, managerId: m, date: day, amount: 500, method: 'momo', note: 'Dépôt à corriger' });
    await expect(command('manager.reverse', { id: depositId, reason: 'Erreur de dépôt' })).rejects.toThrow('administrateur');
    await user(a); await command('manager.reverse', { id: depositId, reason: 'Erreur de dépôt confirmée' });
    expect(managerBalance(await snapshot(), m)).toEqual(managerBalance(before, m));
  });
  it('keeps client contacts, reverses an amount sheet and credits repayment to the right account', async () => {
    await user(a); const employeeId = randomUUID();
    await command('employee.create', { id: employeeId, name: 'Client Test', phone: '', sponsor: '', hiredOn: day, salary: 30000, color: '#dddddd', restDay: 0 });
    const payload = { id: randomUUID(), mode: 'amount', date: day, employeeId, managerId: m, merchandiseValue: 10000, importedValue: null, cash: 6000, momo: 1000, expense: 0, expenseNote: '', deposit: 0, clientCredits: [{ client: 'Client A', contact: '000000', amount: 2000 }], note: '' };
    await user(m); const before = await snapshot(); await command('sheet.create', payload);
    const created = await snapshot();
    expect(created.sheets.find(s => s.id === payload.id)?.clientCredits).toEqual(payload.clientCredits);
    const credit = created.debts.find(d => d.sheetId === payload.id && d.kind === 'credit')!;
    await user(m2);
    expect((await snapshot()).managerLedger).toHaveLength(0);
    await expect(command('sheet.reverse', { id: payload.id, reason: 'Correction autre compte' })).rejects.toThrow('autre compte');
    await expect(command('debt.settle', { id: credit.id, date: day, amount: 500, method: 'cash', note: '' })).rejects.toThrow('autre compte');
    await user(m); const correctionId = randomUUID(); const correction = { id: payload.id, reason: 'Montant à ressaisir' };
    await command('sheet.reverse', correction, correctionId); await command('sheet.reverse', correction, correctionId);
    const reversed = await snapshot(); expect(managerBalance(reversed, m)).toEqual(managerBalance(before, m));
    expect(reversed.debts.filter(d => d.sheetId === payload.id).every(d => d.balance === 0)).toBe(true);
    expect(reversed.products[0].stock).toBe(before.products[0].stock);
    const second = { ...payload, id: randomUUID() }; await command('sheet.create', second);
    const clientDebt = (await snapshot()).debts.find(d => d.sheetId === second.id && d.kind === 'credit')!;
    const request = randomUUID(); const repayment = { id: clientDebt.id, date: day, amount: 500, method: 'cash', note: 'Client A règle partiellement' };
    await command('debt.settle', repayment, request); await command('debt.settle', repayment, request);
    const after = await snapshot(); expect(after.debts.find(d => d.id === clientDebt.id)?.balance).toBe(1500);
    expect(managerBalance(after, m).cash).toBe(managerBalance(before, m).cash + 6500);
    await expect(command('sheet.reverse', { id: second.id, reason: 'Après remboursement' })).rejects.toThrow('règlement');
  });
  it('closes the day with an amount-only sheet and protects it afterward', async () => {
    await user(m); await command('day.close', { date: day, note: '' });
    const data = await snapshot(); expect(data.closures).toHaveLength(1);
    await expect(command('sheet.reverse', { id: data.sheets[0].id, reason: 'Erreur après clôture' })).rejects.toThrow('clôturée');
  });
});
