import { PGlite } from '@electric-sql/pglite';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Data } from '../src/types';

let db: PGlite;
const admin = randomUUID(), manager = randomUUID();
const sessions = new Map([admin, manager].map(id => [id, randomUUID()]));
let date: string;
async function user(id = admin) {
  await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",
    [id, JSON.stringify({ sub: id, aal: 'aal1', session_id: sessions.get(id) })]);
}
async function command(type: string, payload: object, id = randomUUID()) {
  await db.query('select public.apply_command($1,$2::jsonb)', [id, JSON.stringify({ type, payload })]);
  return id;
}
async function snapshot() {
  return (await db.query<{ result: { data: Data } }>('select public.get_snapshot() result')).rows[0].result.data;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`create role anon;create role authenticated;create schema auth;
    create table auth.users(id uuid primary key,email text,encrypted_password text,raw_user_meta_data jsonb not null default '{}');
    create table auth.sessions(id uuid primary key,user_id uuid not null,created_at timestamptz not null default now(),not_after timestamptz);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
    grant usage on schema public,auth to anon,authenticated;grant execute on function auth.uid(),auth.jwt() to anon,authenticated;`);
  const directory = new URL('../supabase/migrations/', import.meta.url);
  const files = (await readdir(directory)).filter(f => f.endsWith('.sql')).sort();
  // Base arrêtée avant 025/026, comme chez le client avant la mise à jour.
  for (const file of files.filter(f => f < '202612290025')) {
    await db.exec(await readFile(new URL(file, directory), 'utf8'));
  }
  for (const id of [admin, manager]) {
    await db.query('insert into auth.users(id,email) values($1,$2)', [id, `${id}@test.invalid`]);
    await db.query('update public.profiles set role=$2 where id=$1', [id, id === admin ? 'admin' : 'manager']);
    await db.query('insert into auth.sessions(id,user_id) values($1,$2)', [sessions.get(id), id]);
  }
  date = (await db.query<{ date: string }>('select public.local_day()::text date')).rows[0].date;
  await db.exec('set role authenticated');
  await user();
}, 60000);
afterAll(async () => { await db?.close(); });

describe('opération en attente créée avant les migrations 025/026', () => {
  it('se rejoue proprement après 025/026/027 (point LUCY 8 000 FCFA)', async () => {
    const pid = randomUUID(), eid = randomUUID();
    await command('product.create', { id: pid, name: 'Castel test', family: 'sobebra', category: 'Locale', pack: 24, cost: 600, price: 800, casePrice: 19200, stock: 240, threshold: 0 });
    await command('employee.create', { id: eid, name: 'LUCY', phone: '', sponsor: '', hiredOn: '2026-01-01', salary: 30000, restDay: (new Date(`${date}T12:00:00Z`).getUTCDay() + 1) % 7, color: '#dddddd' });
    await command('manager.entrust', { id: randomUUID(), date, managerId: manager, note: 'Stock confié réel', lines: [{ productId: pid, quantity: 100 }] });
    const otherId = randomUUID();
    await command('product.create', { id: otherId, name: 'Autre test', family: 'other', category: 'Locale', pack: 1, cost: 500, price: 1000, stock: 50, threshold: 0 });
    await command('manager.entrust', { id: randomUUID(), date, managerId: manager, note: 'Autres confiés', lines: [{ productId: otherId, quantity: 10 }] });

    // Commandes préparées hors connexion, avant la mise à jour : pas encore envoyées.
    const receiptId = randomUUID(), finalizeId = randomUUID();
    const receipt = { id: randomUUID(), date, employeeId: eid, status: 'worked', cash: 5000, momo: 2000, shortage: 500,
      clientCredits: [{ client: 'Client test', contact: '0197000000', amount: 500 }] };
    const finalize = { id: randomUUID(), date, managerId: manager, other: 2000, note: '' };

    // Mise à jour 025 puis 026 pendant que l'opération attend.
    await db.exec('reset role');
    const directory = new URL('../supabase/migrations/', import.meta.url);
    for (const file of ['202612290025_stock_losses.sql', '202612290026_inventory_cycle.sql', '202612290027_friendly_errors.sql']) {
      await db.exec(await readFile(new URL(file, directory), 'utf8'));
    }
    await db.exec('set role authenticated');
    await user(manager);

    // Rejeu après migration : doit passer sans erreur technique.
    await command('day.employee', receipt, receiptId);
    await command('day.finalize', finalize, finalizeId);
    // Rejeu idempotent du même envoi (réponse perdue) : aucun doublon.
    await command('day.employee', receipt, receiptId);
    await command('day.finalize', finalize, finalizeId);

    const data = await snapshot();
    expect(data.lossVersion).toBe(1);
    expect(data.inventoryCycleVersion).toBe(1);
    expect(data.sheets.filter(s => s.id === receipt.id)).toHaveLength(1);
    expect(data.sheets.find(s => s.id === receipt.id)).toMatchObject({ cash: 5000, momo: 2000, shortage: 500, credit: 500, merchandiseValue: 8000 });
    expect(data.dailyManagerPoints).toMatchObject([{ total: 8000, sobebra: 6000, other: 2000, cash: 5000, momo: 2000, shortage: 500, credit: 500 }]);
    expect(data.debts.filter(d => d.sheetId === receipt.id)).toHaveLength(2);
  }, 60000);
});
