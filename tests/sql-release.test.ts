import { PGlite } from '@electric-sql/pglite';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Data } from '../src/types';

const migrations = new URL('../supabase/migrations/', import.meta.url);
let sql: string;
let files: string[];
let db: PGlite | undefined;
const admin = randomUUID(), manager = randomUUID(), employee = randomUUID(), product = randomUUID();
const sessions = new Map([[admin, randomUUID()], [manager, randomUUID()]]);

beforeAll(async () => {
  sql = await readFile(new URL('../supabase/livraison_complete.sql', import.meta.url), 'utf8');
  files = (await readdir(migrations)).filter(file => file.endsWith('.sql')).sort();
});
afterEach(async () => { await db?.close(); db = undefined; });

async function fixture(through: number) {
  db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key,email text,encrypted_password text,raw_user_meta_data jsonb not null default '{}');
    create table auth.sessions(id uuid primary key,user_id uuid not null,created_at timestamptz not null default now(),not_after timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
    grant usage on schema auth,public to anon,authenticated;
    grant execute on function auth.uid(),auth.jwt() to anon,authenticated;`);
  for (const file of files.slice(0, through)) {
    await db.exec(await readFile(new URL(file, migrations), 'utf8'));
    if (file.includes('0006_')) {
      await db.query("insert into public.products(id,name,category,pack,cost,price,stock,threshold,stock_unit) values($1,'Beaufort historique','Locale',24,14400,19200,10,2,'case')", [product]);
      await db.query("insert into public.stock_movements(date,product_id,quantity,type,note) values('2026-01-01',$1,10,'supply','Dix casiers historiques')", [product]);
    }
  }
  if (through < 6) {
    await db.query("insert into public.products(id,name,category,pack,cost,price,stock,threshold) values($1,'Beaufort historique','Locale',24,600,800,240,48)", [product]);
  }
  for (const [id, role] of [[admin, 'admin'], [manager, 'manager']]) {
    await db.query('insert into auth.users(id,email) values($1,$2)', [id, `${role}@test.invalid`]);
    await db.query('update public.profiles set role=$2 where id=$1', [id, role]);
    await db.query('insert into auth.sessions(id,user_id) values($1,$2)', [sessions.get(id), id]);
  }
  await db.query("insert into public.employees(id,name,hired_on,salary) values($1,'Grâce Adjovi','2026-01-01',30000)", [employee]);
}

async function user(id = admin) {
  await db!.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)", [id, JSON.stringify({ sub: id, aal: 'aal1', session_id: sessions.get(id) })]);
}
async function command(type: string, payload: object) {
  await db!.query('select public.apply_command($1,$2::jsonb)', [randomUUID(), JSON.stringify({ type, payload })]);
}
async function snapshot() {
  return (await db!.query<{ result: { data: Data } }>('select public.get_snapshot() result')).rows[0].result.data;
}

describe.sequential('complete SQL file for Supabase SQL Editor', () => {
  it.each([5, 7, 10, 12, 13, 14, 15, 16, 17, 18])('updates a base at migration %i and safely accepts a second execution', async through => {
    await fixture(through);
    const result = await db!.exec(sql);
    const controls = result.at(-1)!.rows[0] as Record<string, unknown>;
    expect(controls.resultat).toBe('Livraison SQL 006 a 018 terminee');
    for (const [key, value] of Object.entries(controls)) if (key.endsWith('_ok')) expect(value, key).toBe(true);
    await user();
    let data = await snapshot();
    expect(data.featureVersion).toBe(4);
    expect(data.dailyProductReportVersion).toBe(1);
    expect(data.pricingVersion).toBe(1);
    expect(data.connectedManagerVersion).toBe(1);
    expect(data.dailyCollectionVersion).toBe(1);
    expect(data.products.find(p => p.id === product)).toMatchObject({ stock: 240, cost: 600, price: 800, pack: 24, family: 'sobebra', stockUnit: 'bottle' });
    const fine = randomUUID(), period = randomUUID();
    await command('debt.create', { id: randomUUID(), employeeId: employee, date: '2026-01-10', kind: 'shortage', amount: 5000, note: 'Manquant historique' });
    await command('punishment.propose', { id: fine, employeeId: employee, date: '2026-01-15', month: '2026-01', kind: 'fine', amount: 2000, reason: 'Retard répété au service' });
    await command('punishment.validate', { id: fine });
    await command('payroll.open', { id: period, employeeId: employee, month: '2026-01' });
    await command('payroll.close', { id: period, bonus: 0 });
    await command('payroll.payment', { id: randomUUID(), periodId: period, amount: 23000, date: '2026-02-05', method: 'cash' });
    data = await snapshot();
    expect(data.payPeriods?.find(p => p.id === period)).toMatchObject({ net: 23000, scheduledOn: '2026-02-05' });
    expect(data.payslips).toHaveLength(2);
    await db!.exec(sql);
    expect(await snapshot()).toEqual(data);
    if (through >= 6) {
      expect((await db!.query<{ quantity: number }>('select quantity::integer from public.stock_movements where product_id=$1', [product])).rows[0].quantity).toBe(10);
    }
    await db!.exec('set role authenticated'); await user(manager);
    await expect(command('punishment.validate', { id: fine })).rejects.toThrow('administrateur');
    await expect(command('employee.salary', { id: employee, salary: 1 })).rejects.toThrow('administrateur');
  }, 60000);

  it('saves daily product totals for amount sheets without changing their finances or manager ledger', async () => {
    await fixture(13);
    await db!.exec(sql);
    await db!.exec('set role authenticated'); await user();
    const date = '2026-01-10';
    await command('manager.entrust', { id: randomUUID(), managerId: manager, date, note: 'Remise de marchandises', lines: [{ productId: product, quantity: 30 }] });
    await command('sheet.create', { id: randomUUID(), mode: 'amount', date, employeeId: employee, managerId: manager, merchandiseValue: 24000, cash: 23000, momo: 0, expense: 0, expenseNote: '', deposit: 0, credit: 0, client: '', clientCredits: [], note: '' });
    const before = await snapshot();
    const payload = { date, note: '', productTotals: [{ productId: product, sold: 29, casesSold: 0 }] };
    await expect(command('day.close', payload)).rejects.toThrow('quantités saisies');
    expect((await snapshot()).closures).toHaveLength(0);
    payload.productTotals[0].sold = 30;
    await command('day.close', payload);
    const after = await snapshot();
    expect(after.closures[0].productTotals).toMatchObject([{ productId: product, sold: 30, amount: 24000, costAmount: 18000 }]);
    expect(after.sheets).toEqual(before.sheets);
    expect(after.debts).toEqual(before.debts);
    expect(after.managerLedger).toEqual(before.managerLedger);
    expect(after.products).toEqual(before.products);
    const statistics = await db!.query<{ result: { products: { id: string; units: number; sales: number; gain: number }[] } }>('select public.sales_statistics($1,$1,null) result', [date]);
    expect(statistics.rows[0].result.products.find(row => row.id === product)).toMatchObject({ units: 30, sales: 24000, gain: 6000 });
    await user(manager);
    const managerData = await snapshot();
    expect(managerData.closures[0].productTotals).toMatchObject([{ productId: product, sold: 30, amount: 24000, cost: 0, costAmount: 0 }]);
  }, 60000);

  it('rolls back preceding stages and the stock conversion if an intermediate stage is incomplete', async () => {
    await fixture(7);
    const before = await db!.query('select * from public.products where id=$1', [product]);
    await db!.exec('create table public.punishments(id uuid primary key)');
    await expect(db!.exec(sql)).rejects.toThrow('Etat incomplet pour 202612070010_punishments.sql');
    await db!.exec('rollback');
    expect(await db!.query('select * from public.products where id=$1', [product])).toEqual(before);
    const state = await db!.query<{ receipts: string | null; statistics: string | null }>("select to_regclass('public.stock_receipts')::text receipts,to_regprocedure('public.sales_statistics(date,date,text)')::text statistics");
    expect(state.rows[0]).toEqual({ receipts: null, statistics: null });
  }, 60000);

  it('rejects a base missing prerequisites before adding business tables', async () => {
    await fixture(4);
    await expect(db!.exec(sql)).rejects.toThrow('installer les migrations 001 a 005');
    await db!.exec('rollback');
    expect((await db!.query<{ name: string | null }>("select to_regclass('public.manager_ledger')::text name")).rows[0].name).toBeNull();
  }, 60000);
});
