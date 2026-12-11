import { PGlite } from '@electric-sql/pglite';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const manager = 'a2063920-42bb-4054-ac2f-49a88d9d0d16';
const sheetIds = ['1273e8b2-45ec-48d9-86d8-60f66d5fb8a1', '3791e2ed-03bd-43ca-a052-b271388c255f'];
const requestIds = [randomUUID(), randomUUID()];
const employees = [randomUUID(), randomUUID()];
const session = randomUUID(), product = randomUUID();
let db: PGlite;
let resetSql: string;
const date = '2026-12-11';
const payload = (index: number) => ({ id: sheetIds[index], date, employeeId: employees[index], status: 'worked', cash: index ? 205000 : 105000, momo: index ? 85000 : 15000, shortage: index ? 491 : 1000, clientCredits: [] });
const command = (type: string, input: object, id = randomUUID()) => db.query('select public.apply_command($1,$2::jsonb) result', [id, JSON.stringify({ type, payload: input })]);
const count = async (table: string) => Number((await db.query<{ n: number }>(`select count(*)::integer n from public.${table}`)).rows[0].n);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key,email text,encrypted_password text,raw_user_meta_data jsonb not null default '{}');
    create table auth.sessions(id uuid primary key,user_id uuid not null,created_at timestamptz not null default now(),not_after timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
    grant usage on schema auth,public to anon,authenticated;
    grant execute on function auth.uid(),auth.jwt() to anon,authenticated;`);
  const directory = new URL('../supabase/migrations/', import.meta.url);
  for (const file of (await readdir(directory)).filter(file => file.endsWith('.sql')).sort()) {
    await db.exec(await readFile(new URL(file, directory), 'utf8'));
  }
  resetSql = await readFile(new URL('../REINITIALISER_POINTS_11_DECEMBRE_2026.sql', import.meta.url), 'utf8');
  await db.query("insert into auth.users(id,email,raw_user_meta_data) values($1,'synthetic-admin@test.invalid','{\"name\":\"admin\"}')", [manager]);
  await db.query("update public.profiles set role='admin' where id=$1", [manager]);
  await db.query('insert into auth.sessions(id,user_id) values($1,$2)', [session, manager]);
  await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)", [manager, JSON.stringify({ sub: manager, aal: 'aal1', session_id: session })]);
  // This fixed-date maintenance file only applies to the two receipts of 11/12.
  await db.exec("create or replace function public.local_day() returns date language sql stable as $$ select date '2026-12-11' $$");
  await db.exec("update public.bar_settings set attendance_starts_on='2026-12-11',daily_receipt_starts_on='2026-12-11'");
  for (const [index, id] of employees.entries()) {
    await command('employee.create', { id, name: index ? 'Serveuse deux' : 'Serveuse une', hiredOn: '2026-01-01', salary: 30000, restDay: 0, phone: '', sponsor: '', color: '#dddddd' });
    await db.query("update public.employees set approved_at='2026-12-11T00:00:00+01:00' where id=$1", [id]);
  }
  await command('product.create', { id: product, name: 'Stock conserve', family: 'other', category: 'Autre', pack: 1, price: 1000, cost: 500, stock: 1000, threshold: 0 });
  await command('manager.entrust', { id: randomUUID(), managerId: manager, date: '2026-12-09', lines: [{ productId: product, quantity: 1000 }], note: 'Stock reel conserve' });
  await command('sheet.create', { id: randomUUID(), date: '2026-12-09', employeeId: employees[0], mode: 'amount', merchandiseValue: 1000, cash: 1000, momo: 0, expense: 0, expenseNote: '', deposit: 0, credit: 0, client: '', note: '', managerId: manager, clientCredits: [] });
  for (const index of [0, 1]) await command('day.employee', payload(index), requestIds[index]);
}, 60000);
beforeEach(async () => { await db.exec('begin'); });
afterEach(async () => { await db.exec('rollback'); });
afterAll(async () => { await db?.close(); });

describe.sequential('targeted reset of the two December 11 receipts', () => {
  it('removes linked daily records, archives them, preserves history and prevents replay of old commands', async () => {
    const stockBefore = (await db.query('select id,stock from public.products order by id')).rows;
    const ledgerBefore = await count('manager_ledger');
    const receiptsBefore = await count('command_receipts');
    await db.exec(resetSql);
    expect(await count('daily_sheets')).toBe(1);
    expect(await count('attendance_records')).toBe(0);
    expect(await count('debts')).toBe(0);
    expect(await count('manager_ledger')).toBe(ledgerBefore - 2);
    expect(await count('command_receipts')).toBe(receiptsBefore);
    expect((await db.query('select id,stock from public.products order by id')).rows).toEqual(stockBefore);
    const archive = (await db.query<{ old_value: { daily_sheets: unknown[]; debts: unknown[]; attendance_records: unknown[] } }>("select old_value from public.audit_log where action='admin.reset_daily_receipts' and old_value->'daily_sheets' is not null")).rows[0].old_value;
    expect(archive.daily_sheets).toHaveLength(2);
    expect(archive.debts).toHaveLength(2);
    expect(archive.attendance_records).toHaveLength(2);
    await command('day.employee', payload(0), requestIds[0]);
    expect(await count('daily_sheets')).toBe(1);
    await command('day.employee', { ...payload(0), id: randomUUID() });
    expect(await count('daily_sheets')).toBe(2);
    expect((await db.query<{ n: number }>("select count(*)::integer n from pg_trigger where not tgisinternal and tgenabled='D'")).rows[0].n).toBe(0);
  });

  it('refuses a repayment without removing any daily entries', async () => {
    const debt = (await db.query<{ id: string }>('select id from public.debts where sheet_id=$1', [sheetIds[0]])).rows[0].id;
    await command('debt.settle', { id: debt, date, amount: 100, method: 'cash', note: 'Remboursement deja effectue' });
    await db.exec('savepoint reset_attempt');
    await expect(db.exec(resetSql)).rejects.toThrow('remboursement');
    await db.exec('rollback to savepoint reset_attempt');
    expect(await count('daily_sheets')).toBe(3);
    expect(await count('attendance_records')).toBe(2);
  });

  it('refuses an additional receipt instead of deleting a new transaction', async () => {
    await db.query("insert into public.daily_sheets(date,employee_id,cash,momo,shortage,created_by,entry_mode,merchandise_value,manager_id) values($1,$2,0,0,0,$3,'amount',1,$3)", [date, employees[0], manager]);
    await db.exec('savepoint reset_attempt');
    await expect(db.exec(resetSql)).rejects.toThrow('saisies attendues');
    await db.exec('rollback to savepoint reset_attempt');
    expect(await count('daily_sheets')).toBe(4);
  });

  it('refuses reset after finalization', async () => {
    await command('day.finalize', { id: randomUUID(), date, managerId: manager, other: 411491, note: '' });
    await db.exec('savepoint reset_attempt');
    await expect(db.exec(resetSql)).rejects.toThrow('deja valide');
    await db.exec('rollback to savepoint reset_attempt');
    expect(await count('daily_sheets')).toBe(3);
    expect(await count('manager_daily_points')).toBe(1);
  });
});
