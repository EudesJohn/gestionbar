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
  it('preserves historical custody and requires a real reserve count before a new transfer',async()=>{
    await fixture(21);await user();
    const date=(await db!.query<{date:string}>('select public.local_day()::text date')).rows[0].date;
    await command('manager.entrust',{id:randomUUID(),managerId:manager,date,note:'Ancienne remise répétable',lines:[{productId:product,quantity:216}]});
    const before=await snapshot();
    await db!.exec(sql);
    const migrated=await snapshot();
    expect(migrated.reserveVersion).toBe(1);
    expect(migrated.products.find(p=>p.id===product)).toMatchObject({stock:240,reserveStock:null});
    expect(migrated.managerLedger.map(entry=>entry.merchandiseDelta)).toEqual(before.managerLedger.map(entry=>entry.merchandiseDelta));
    await expect(command('manager.entrust',{id:randomUUID(),managerId:manager,date,note:'Nouvelle remise bloquée',lines:[{productId:product,quantity:24}]})).rejects.toThrow('Comptez d’abord');
    await command('stock.reserve',{productId:product,date,actual:24,note:'Une caisse encore en réserve'});
    await command('manager.entrust',{id:randomUUID(),managerId:manager,date,note:'Dernier casier disponible',lines:[{productId:product,quantity:24}]});
    expect((await snapshot()).products.find(p=>p.id===product)).toMatchObject({stock:240,reserveStock:0});
    await db!.exec(sql);
    expect((await snapshot()).products.find(p=>p.id===product)?.reserveStock).toBe(0);
  },60000);
  it.each([5, 7, 10, 12, 13, 14, 15, 16, 17, 18, 19])('updates a base at migration %i and safely accepts a second execution', async through => {
    await fixture(through);
    const result = await db!.exec(sql);
    const controls = result.at(-1)!.rows[0] as Record<string, unknown>;
    expect(controls.resultat).toBe('Livraison SQL 006 a 024 terminee');
    for (const [key, value] of Object.entries(controls)) if (key.endsWith('_ok')) expect(value, key).toBe(true);
    await user();
    let data = await snapshot();
    expect(data.featureVersion).toBe(4);
    expect(data.dailyProductReportVersion).toBe(1);
    expect(data.pricingVersion).toBe(1);
    expect(data.connectedManagerVersion).toBe(1);
    expect(data.dailyCollectionVersion).toBe(1);
    expect(data.dailyControlVersion).toBe(1);
    expect(data.dailyReceiptVersion).toBe(1);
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

  it('records direct receipts with explicit shortage and client debt, requires every employee, and debits each family once', async () => {
    await fixture(18); await db!.exec(sql); await user();
    const date = (await db!.query<{ date: string }>('select public.local_day()::text as date')).rows[0].date;
    const restDay = (new Date(`${date}T12:00:00Z`).getUTCDay() + 1) % 7;
    await db!.query('update public.employees set rest_day=$1 where id=$2', [restDay, employee]);
    const absent = randomUUID(), otherProduct = randomUUID();
    await command('employee.create', { id: absent, name: 'Serveuse absente', hiredOn: date, salary: 45000, phone: '', sponsor: '', color: '#dddddd', restDay });
    await command('manager.entrust', { id: randomUUID(), managerId: manager, date, note: 'Stock confié pour le point', lines: [{ productId: product, quantity: 100 }] });
    await command('product.create', { id: otherProduct, name: 'Autre produit du comptoir', family: 'other', category: 'Autre', pack: 1, stock: 100, price: 500, cost: 200, threshold: 0 });
    await command('manager.entrust', { id: randomUUID(), managerId: manager, date, note: 'Autres marchandises confiées', lines: [{ productId: otherProduct, quantity: 20 }] });
    await user(manager); await db!.exec('set role authenticated');
    const requestId = randomUUID(), sheet = randomUUID();
    const request = { type: 'day.employee', payload: { id: sheet, date, employeeId: employee, status: 'worked', cash: 10000, momo: 2000, shortage: 1000, clientCredits: [{ client: 'Client Koffi', contact: '97000000', amount: 3000 }] } };
    await db!.query('select public.apply_command($1,$2::jsonb)', [requestId, JSON.stringify(request)]);
    const before = await snapshot();
    expect(before.sheets.find(s => s.id === sheet)).toMatchObject({ entrySource: 'daily_receipt', merchandiseValue: 16000, shortage: 1000, cash: 10000, credit: 3000 });
    expect(before.managerLedger.filter(l => l.kind === 'sales')).toHaveLength(0);
    await expect(command('day.finalize', { id: randomUUID(), managerId: manager, date, other: 0 })).rejects.toThrow('chaque serveuse');
    await command('day.employee', { id: randomUUID(), date, employeeId: absent, status: 'absent', cash: 0, momo: 0, shortage: 0, clientCredits: [] });
    await expect(command('day.employee', request.payload)).rejects.toThrow('déjà enregistré');
    const finalizeId = randomUUID(), finalize = { type: 'day.finalize', payload: { id: randomUUID(), date, managerId: manager, other: 3000, note: '' } };
    await db!.query('select public.apply_command($1,$2::jsonb)', [finalizeId, JSON.stringify(finalize)]);
    const after = await snapshot();
    expect(after.dailyManagerPoints).toMatchObject([{ total: 16000, sobebra: 13000, other: 3000, cash: 10000, momo: 2000, shortage: 1000, credit: 3000 }]);
    expect(after.managerLedger.filter(l => l.kind === 'sales')).toMatchObject([{ merchandiseDelta: -16000, sobebraDelta: -13000, otherDelta: -3000 }]);
    expect(after.debts.filter(d => d.sheetId === sheet)).toHaveLength(2);
    expect(after.closures).toHaveLength(1);
    await db!.query('select public.apply_command($1,$2::jsonb)', [requestId, JSON.stringify(request)]);
    await db!.query('select public.apply_command($1,$2::jsonb)', [finalizeId, JSON.stringify(finalize)]);
    expect(await snapshot()).toEqual(after);
    await expect(command('employee.depart.approve', { id: employee })).rejects.toThrow('administrateur');
    await command('employee.depart', { id: employee, date, reason: 'Faute grave pendant le service' });
    const pendingRelease = (await snapshot()).employees.find(e => e.id === employee);
    expect(pendingRelease).toMatchObject({ status: 'active', releaseStatus: 'pending', releaseReason: 'Faute grave pendant le service', departedOn: null });
    await user();
    await expect(command('employee.depart', { id: employee, date, reason: 'Nouvelle demande en attente' })).rejects.toThrow('déjà en attente');
    await command('employee.depart.approve', { id: employee });
    const released = (await snapshot()).employees.find(e => e.id === employee);
    expect(released).toMatchObject({ status: 'departed', releaseStatus: 'approved', departedOn: date, departureReason: 'Faute grave pendant le service', releaseDecidedBy: admin });
    expect((await snapshot()).employees.filter(e => e.status === 'active').some(e => e.id === employee)).toBe(false);
    await db!.exec('reset role'); await user();
    await command('manager.entrust', { id: randomUUID(), managerId: manager, date, note: 'Recharge après le point', lines: [{ productId: product, quantity: 10 }] });
    const recharged = await snapshot();
    expect(recharged.dailyManagerPoints).toEqual(after.dailyManagerPoints);
    expect(recharged.managerLedger.filter(l=>l.kind==='entrust').at(-1)).toMatchObject({ merchandiseDelta: 8000, sobebraDelta: 8000, otherDelta: 0 });
  }, 60000);

  it('holds manager hires for admin approval and applies a fixed 1,000 absence on payroll at 45,000', async () => {
    await fixture(18); await db!.exec(sql); await user(manager);
    const hire = randomUUID(), period = randomUUID();
    await command('employee.create', { id: hire, name: 'Embauche proposée', hiredOn: '2026-01-01', salary: 45000, phone: '', sponsor: '', color: '#dddddd', restDay: 0 });
    await expect(command('employee.approve', { id: hire, hiredOn: '2026-01-01', salary: 45000 })).rejects.toThrow('administrateur');
    await user();
    expect((await snapshot()).employees.find(e=>e.id===hire)).toMatchObject({ approvalStatus: 'pending', salary: 0 });
    await expect(command('payroll.open', { id: period, employeeId: hire, month: '2026-03' })).rejects.toThrow();
    await command('employee.approve', { id: hire, hiredOn: '2026-01-01', salary: 45000 });
    await db!.query("update public.bar_settings set attendance_starts_on='2026-03-01',daily_receipt_starts_on='2026-03-01' where id=1");
    await db!.query("update public.employees set approved_at='2026-03-01T00:00:00Z' where id=$1", [hire]);
    await command('day.employee', { id: randomUUID(), date: '2026-03-03', employeeId: hire, status: 'absent', cash: 0, momo: 0, shortage: 0, clientCredits: [] });
    for (let day = 1; day <= 31; day++) if (day !== 3) await command('attendance.record', { id: randomUUID(), date: `2026-03-${String(day).padStart(2, '0')}`, employeeId: hire, status: day % 7 === 1 ? 'rest' : 'worked' });
    await command('payroll.open', { id: period, employeeId: hire, month: '2026-03' });
    await command('payroll.close', { id: period, bonus: 0 });
    const data = await snapshot();
    expect(data.payPeriods?.find(p=>p.id===period)).toMatchObject({ base: 44000, dailyAbsenceDays: 1, dailyAbsenceAmount: 1000, net: 44000 });
    expect(data.payslips?.find(s=>s.periodId===period)?.snapshot.attendance).toContainEqual(expect.objectContaining({ status: 'absent', date: '2026-03-03' }));
  }, 60000);

  it('excludes client debts from new payroll reservations without changing their trace or balance', async () => {
    await fixture(18); await db!.exec(sql); await user();
    const clientDebt = randomUUID(), shortage = randomUUID(), period = randomUUID();
    await command('debt.create', { id: clientDebt, employeeId: employee, date: '2026-01-10', kind: 'credit', amount: 5000, note: 'Client Koffi 97000000' });
    await command('debt.create', { id: shortage, employeeId: employee, date: '2026-01-10', kind: 'shortage', amount: 2000, note: 'Manquant déclaré' });
    await command('payroll.open', { id: period, employeeId: employee, month: '2026-01' });
    await command('payroll.close', { id: period, bonus: 0 });
    const data = await snapshot();
    expect(data.payPeriods?.find(p => p.id === period)).toMatchObject({ net: 28000, deductions: 2000, reservations: [{ debtId: shortage, amount: 2000 }] });
    expect(data.debts.find(d => d.id === clientDebt)).toMatchObject({ balance: 5000, employeeId: employee });
  }, 60000);

  it('blocks non-rest attendance and has no closing hour', async () => {
    await fixture(18); await db!.exec(sql); await user();
    const date = (await db!.query<{ date: string }>('select public.local_day()::text as date')).rows[0].date;
    const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
    const otherDay = (dow + 1) % 7;
    await db!.query('update public.employees set rest_day=$1, approved_at=now() where id=$2', [otherDay, employee]);
    await db!.query("update public.bar_settings set attendance_starts_on=$1,daily_receipt_starts_on=$1 where id=1", [date]);
    await expect(command('attendance.record', { id: randomUUID(), date, employeeId: employee, status: 'rest' })).rejects.toThrow('jour de repos habituel');
    await db!.query('update public.employees set rest_day=$1 where id=$2', [dow, employee]);
    await expect(command('attendance.record', { id: randomUUID(), date, employeeId: employee, status: 'worked' })).rejects.toThrow('Jour de repos bloquant');
    await expect(command('attendance.record', { id: randomUUID(), date, employeeId: employee, status: 'absent' })).rejects.toThrow('Jour de repos bloquant');
    await command('attendance.record', { id: randomUUID(), date, employeeId: employee, status: 'rest' });
    expect((await snapshot()).attendance?.find(a => a.employeeId === employee && a.date === date)?.status).toBe('rest');
    const previous = new Date(`${date}T12:00:00Z`);
    do { previous.setUTCDate(previous.getUTCDate() - 1); } while (previous.getUTCDay() !== 0);
    const restDate = previous.toISOString().slice(0, 10);
    await db!.query('update public.employees set rest_day=0 where id=$1', [employee]);
    await command('manager.entrust', { id: randomUUID(), managerId: manager, date: restDate, note: 'Stock pour test repos', lines: [{ productId: product, quantity: 10 }] });
    await expect(command('sheet.create', { id: randomUUID(), mode: 'amount', date: restDate, employeeId: employee, managerId: manager, merchandiseValue: 8000, cash: 8000, momo: 0, expense: 0, expenseNote: '', deposit: 0, credit: 0, client: '', clientCredits: [], note: '' })).rejects.toThrow('Jour de repos bloquant');
    const snapshotData = await snapshot();
    expect(snapshotData.settings).not.toHaveProperty('closingTime');
    const closingColumn = await db!.query<{ count: number }>("select count(*)::int count from information_schema.columns where table_schema='public' and table_name='bar_settings' and column_name='closing_time'");
    expect(closingColumn.rows[0].count).toBe(0);
  }, 60000);

  it('keeps a player active when a manager requests a release and allows the admin to reject it', async () => {
    await fixture(23); await db!.exec(sql); await user();
    const date = (await db!.query<{ date: string }>('select public.local_day()::text as date')).rows[0].date;
    await db!.exec('set role authenticated'); await user(manager);
    await command('employee.depart', { id: employee, date, reason: 'Mauvaise conduite pendant le service' });
    await expect(command('employee.depart.reject', { id: employee, reason: 'À vérifier' })).rejects.toThrow('administrateur');
    const managerView = (await snapshot()).employees.find(e => e.id === employee);
    expect(managerView).toMatchObject({ status: 'active', releaseStatus: 'pending', releaseReason: 'Mauvaise conduite pendant le service' });
    expect(managerView?.releaseRequestedBy).toBeNull();
    expect(managerView?.releaseDecidedBy).toBeNull();
    await expect(command('employee.depart.approve', { id: employee })).rejects.toThrow('administrateur');
    await user();
    await expect(command('employee.depart.reject', { id: employee, reason: 'x' })).rejects.toThrow('3 à 500');
    await command('employee.depart.reject', { id: employee, reason: 'Version à vérifier avec le gérant' });
    const rejected = (await snapshot()).employees.find(e => e.id === employee);
    expect(rejected).toMatchObject({ status: 'active', releaseStatus: 'rejected', releaseRejectionReason: 'Version à vérifier avec le gérant', releaseDecidedBy: admin });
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
