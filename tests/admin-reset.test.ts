import { PGlite } from '@electric-sql/pglite';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const admin = randomUUID(), secondAdmin = randomUUID(), manager = randomUUID(), employee = randomUUID(), product = randomUUID();
const sessions = new Map([[admin, randomUUID()], [secondAdmin, randomUUID()], [manager, randomUUID()]]);
let db: PGlite; let date: string;
async function user(id: string) {
  await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)", [id, JSON.stringify({ sub: id, aal: 'aal1', session_id: sessions.get(id) })]);
}
async function command(type: string, payload: object, id = randomUUID()) {
  return db.query('select public.apply_command($1,$2::jsonb) as result', [id, JSON.stringify({ type, payload })]);
}
async function snapshot() {
  return (await db.query<{ state: { data: import('../src/types').Data; profile: import('../src/types').Profile } }>('select public.get_snapshot() as state')).rows[0].state;
}
async function resetData(confirmation: string) {
  return db.query<{ result: { ok: boolean; admins: number; products: number } }>('select public.admin_reset_data($1) as result', [confirmation]);
}
async function count(table: string) {
  await db.exec('reset role');
  const n = Number((await db.query<{ n: number }>(`select count(*)::integer n from public.${table}`)).rows[0].n);
  await db.exec('set role authenticated');
  return n;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key,email text,encrypted_password text,raw_user_meta_data jsonb not null default '{}');
    create table auth.sessions(id uuid primary key,user_id uuid not null,created_at timestamptz not null default now(),not_after timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
    grant usage on schema auth,public to authenticated,anon;
    grant execute on function auth.uid(),auth.jwt() to authenticated,anon;`);
  const directory = new URL('../supabase/migrations/', import.meta.url);
  const migrations = (await readdir(directory)).filter(file => file.endsWith('.sql')).sort();
  for (const file of migrations) await db.exec(await readFile(new URL(file, directory), 'utf8'));
  await db.query("insert into auth.users(id,email) values($1,'admin@test.local'),($2,'admin2@test.local'),($3,'manager@test.local')", [admin, secondAdmin, manager]);
  await db.query("update public.profiles set role='admin' where id=any(array[$1,$2]::uuid[])", [admin, secondAdmin]);
  await db.query("update public.profiles set role='manager' where id=$1", [manager]);
  for (const id of [admin, secondAdmin, manager]) await db.query('insert into auth.sessions(id,user_id) values($1,$2)', [sessions.get(id), id]);
  date = (await db.query<{ date: string }>("select public.local_day()::text date")).rows[0].date;
  await db.exec('set role authenticated'); await user(admin);
  await command('employee.create', { id: employee, name: 'Serveuse à effacer', phone: '', sponsor: '', hiredOn: date, salary: 30000, color: '#dddddd', restDay: 0 });
  await command('product.create', { id: product, name: 'Produit conservé', family: 'other', category: 'Autre', pack: 1, cost: 300, price: 500, threshold: 10, stock: 120 });
  await command('stock.supply', { id: randomUUID(), productId: product, quantity: 24, date, note: 'Livraison de test', supplier: 'Fournisseur', reference: 'B1', purchaseAmount: 7200 });
  await command('debt.create', { id: randomUUID(), employeeId: employee, date, kind: 'shortage', amount: 5000, note: 'Dette de test' });
  const settings = (await snapshot()).data.settings;
  await command('settings.update', { ...settings, barName: 'Bar à vider' });
}, 60000);
beforeEach(async () => { await db.exec('begin'); });
afterEach(async () => { await db.exec('rollback'); });
afterAll(async () => { await db?.close(); });

describe.sequential('administrator database reset', () => {
  it('rejects managers and invalid confirmation without changing any data', async () => {
    await db.exec('savepoint rejected_manager'); await user(manager);
    await expect(resetData('SUPPRIMER')).rejects.toThrow('administrateur');
    await db.exec('rollback to savepoint rejected_manager');
    await db.exec('savepoint rejected_confirmation'); await user(admin);
    await expect(resetData('supprimer')).rejects.toThrow('Confirmation invalide');
    await db.exec('rollback to savepoint rejected_confirmation');
    expect(await count('employees')).toBe(1);
    expect(await count('products')).toBe(1);
    expect(await count('debts')).toBe(1);
    await db.exec('reset role');
    expect((await db.query<{ stock: number }>('select stock::integer stock from public.products where id=$1', [product])).rows[0].stock).toBe(144);
    await db.exec('set role authenticated');
  });

  it('keeps admin accounts and products with zero stock and clears operational data', async () => {
    await user(admin);
    const result = await resetData('SUPPRIMER');
    expect(result.rows[0].result).toEqual({ ok: true, admins: 2, products: 1 });
    for (const table of ['employees', 'daily_sheets', 'stock_movements', 'debts', 'manager_ledger', 'operation_records', 'command_receipts', 'security_sessions']) {
      expect(await count(table), table).toBe(0);
    }
    expect(await count('audit_log')).toBe(1);
    await db.exec('reset role');
    const audit = (await db.query<{ actor: string; action: string }>('select actor,action from public.audit_log')).rows[0];
    expect(audit.action).toBe('admin.reset_data');
    expect(audit.actor).toBe('admin');
    const saved = (await db.query<{ name: string; cost: number; price: number; stock: number; reserve_stock: number }>('select name,cost::integer cost,price::integer price,stock::integer stock,reserve_stock::integer reserve_stock from public.products where id=$1', [product])).rows[0];
    expect(saved).toEqual({ name: 'Produit conservé', cost: 300, price: 500, stock: 0, reserve_stock: 0 });
    const settings = (await db.query<{ bar_name: string }>('select bar_name from public.bar_settings where id=1')).rows[0];
    expect(settings.bar_name).toBe('Le Comptoir');
    expect(await count('sync_events')).toBe(1);

    await db.exec('reset role');
    const profiles = (await db.query<{ id: string; role: string }>('select id,role from public.profiles order by id')).rows;
    expect(profiles).toHaveLength(2);
    expect(profiles.every(row => row.role === 'admin')).toBe(true);
    expect(new Set(profiles.map(row => row.id))).toEqual(new Set([admin, secondAdmin]));
    const authUsers = (await db.query<{ id: string }>('select id from auth.users order by id')).rows;
    expect(new Set(authUsers.map(row => row.id))).toEqual(new Set([admin, secondAdmin]));
    await db.exec('set role authenticated'); await user(admin);

    const state = await snapshot();
    expect(state.profile).toMatchObject({ id: admin, role: 'admin' });
    expect(state.data.employees).toHaveLength(0);
    expect(state.data.debts).toHaveLength(0);
    expect(state.data.products.find(item => item.id === product)).toMatchObject({ name: 'Produit conservé', stock: 0, reserveStock: 0 });
    expect(state.data.settings.barName).toBe('Le Comptoir');
    expect(state.data.reserveVersion).toBe(1);

    // The admin session remains usable and new operations can start on the clean database.
    await command('employee.create', { id: randomUUID(), name: 'Nouvelle équipe', phone: '', sponsor: '', hiredOn: date, salary: 30000, color: '#dddddd', restDay: 0 });
    expect(await count('employees')).toBe(1);
  });
});
