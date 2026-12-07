import { PGlite } from '@electric-sql/pglite';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const admin = randomUUID(), manager = randomUUID(), other = randomUUID(), pending = randomUUID();
const sessions = new Map<string, string>();
let db: PGlite;

async function user(id: string, claims: Record<string, unknown> = {}) {
  await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)", [id, JSON.stringify({ sub: id, aal: 'aal1', session_id: sessions.get(id), ...claims })]);
}
async function command(type: string, payload: object) {
  return db.query('select public.apply_command($1,$2::jsonb)', [randomUUID(), JSON.stringify({ type, payload })]);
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
  const migrations = new URL('../supabase/migrations/', import.meta.url);
  for (const name of (await readdir(migrations)).filter(name => name.endsWith('.sql')).sort()) {
    await db.exec(await readFile(new URL(name, migrations), 'utf8'));
  }
  for (const [id, role] of [[admin, 'admin'], [manager, 'manager'], [other, 'manager'], [pending, 'pending']]) {
    await db.query('insert into auth.users(id,email) values($1,$2)', [id, `${role}-${id}@test.invalid`]);
    await db.query('update public.profiles set role=$2 where id=$1', [id, role]);
    const sid = randomUUID(); sessions.set(id, sid);
    await db.query('insert into auth.sessions(id,user_id) values($1,$2)', [sid, id]);
  }
}, 60000);
beforeEach(async () => { await db.exec('reset role; set role authenticated'); await user(manager); });
afterAll(async () => { await db?.close(); });

describe.sequential('manager privilege escalation against all database migrations', () => {
  it.each([manager, other, admin])('rejects granting admin to target %s', async id => {
    await expect(command('profile.role', { id, role: 'admin', actorRole: 'admin' })).rejects.toThrow('administrateur');
  });

  it('uses the database role even when every user-controlled role claim says admin', async () => {
    await user(manager, { role: 'authenticated', user_metadata: { role: 'admin', is_admin: true }, app_metadata: { role: 'admin' }, actorRole: 'admin' });
    const status = await db.query<{ result: { role: string } }>('select public.get_security_status() as result');
    expect(status.rows[0].result.role).toBe('manager');
    await expect(command('profile.role', { id: other, role: 'admin' })).rejects.toThrow('administrateur');
  });

  it.each(['employee.salary', 'payroll.pay', 'settings.update', 'product.create', 'stock.supply', 'stock.inventory', 'manager.entrust', 'manager.reverse'])('rejects direct privileged RPC action %s', async action => {
    await expect(command(action, { id: randomUUID(), role: 'admin' })).rejects.toThrow('administrateur');
  });

  it('denies direct writes, deletes and truncation on the role table', async () => {
    await expect(db.query("update public.profiles set role='admin' where id=$1", [manager])).rejects.toThrow();
    await expect(db.query("insert into public.profiles(id,name,role) values($1,'Forged','admin')", [randomUUID()])).rejects.toThrow();
    await expect(db.query('delete from public.profiles where id=$1', [admin])).rejects.toThrow();
    await expect(db.query('truncate public.profiles cascade')).rejects.toThrow();
  });

  it('denies all direct application-table mutations to both public client roles', async () => {
    await db.exec('reset role');
    const tables = await db.query<{ tablename: string }>("select tablename from pg_tables where schemaname='public'");
    expect(tables.rows.length).toBeGreaterThan(15);
    for (const role of ['anon', 'authenticated']) {
      const results = await db.query<{ tablename: string; rls: boolean; mutation: boolean }>(`select c.relname as tablename,c.relrowsecurity as rls,
        (has_table_privilege($1,c.oid,'INSERT') or has_table_privilege($1,c.oid,'UPDATE') or has_table_privilege($1,c.oid,'DELETE') or has_table_privilege($1,c.oid,'TRUNCATE')) as mutation
        from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r'`, [role]);
      for (const row of results.rows) {
        expect(row.rls, `${role}: ${row.tablename} RLS`).toBe(true);
        expect(row.mutation, `${role}: ${row.tablename} mutation`).toBe(false);
      }
    }
  });

  it('does not expose a privileged helper or legacy bypass as an authenticated RPC', async () => {
    await db.exec('reset role');
    const result = await db.query<{ signature: string; callable: boolean }>(`select p.oid::regprocedure::text as signature,has_function_privilege('authenticated',p.oid,'EXECUTE') as callable
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname in ('require_secure_session','apply_command_legacy_v2','get_snapshot_legacy_v2','create_profile','capture_audit','revoke_changed_role_sessions','revoke_changed_credentials_sessions','manager_balances')`);
    expect(result.rows).toHaveLength(8);
    for (const row of result.rows) expect(row.callable, row.signature).toBe(false);
  });

  it('refuses internal helper calls even with correctly shaped arguments', async () => {
    await expect(db.query('select public.apply_command_legacy_v2($1,$2::jsonb)', [randomUUID(), JSON.stringify({ type: 'profile.role', payload: { id: manager, role: 'admin' } })])).rejects.toThrow('permission denied');
    await expect(db.query('select public.get_snapshot_legacy_v2()')).rejects.toThrow('permission denied');
    await expect(db.query('select public.require_secure_session(true)')).rejects.toThrow('permission denied');
  });

  it('denies administrative authorization functions to managers', async () => {
    expect((await db.query<{ allowed: boolean }>('select public.authorize_account_creation() as allowed')).rows[0].allowed).toBe(false);
    expect((await db.query<{ allowed: boolean }>("select public.authorize_admin_credentials_change('password') as allowed")).rows[0].allowed).toBe(false);
  });

  it('ignores admin signup metadata and keeps new users pending', async () => {
    const id = randomUUID();
    await db.exec('reset role');
    await db.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3::jsonb)', [id, `${id}@test.invalid`, JSON.stringify({ role: 'admin', is_admin: true, app_metadata: { role: 'admin' } })]);
    expect((await db.query<{ role: string }>('select role from public.profiles where id=$1', [id])).rows[0].role).toBe('pending');
    await db.exec('set role authenticated'); await user(id);
    await expect(db.query('select public.get_snapshot()')).rejects.toThrow('attribution');
  });

  it('rejects another user session ID and absent sessions', async () => {
    await user(manager, { session_id: sessions.get(admin) });
    await expect(db.query('select public.get_snapshot()')).rejects.toThrow('SESSION_EXPIRED');
    await user(manager, { session_id: randomUUID() });
    await expect(command('profile.role', { id: manager, role: 'admin' })).rejects.toThrow('SESSION_EXPIRED');
  });

  it('denies data and commands for a pending account with forged role metadata', async () => {
    await user(pending, { user_metadata: { role: 'admin' } });
    await expect(db.query('select public.get_snapshot()')).rejects.toThrow('attribution');
    await expect(command('profile.role', { id: pending, role: 'admin' })).rejects.toThrow('attribution');
  });

  it('does not return the administrator account list or audit in a manager snapshot', async () => {
    const result = await db.query<{ state: { profile: { role: string }; profiles: unknown[]; data: { audit: unknown[] } } }>('select public.get_snapshot() as state');
    expect(result.rows[0].state.profile.role).toBe('manager');
    expect(result.rows[0].state.profiles).toEqual([]);
    expect(result.rows[0].state.data.audit).toEqual([]);
  });

  it('revokes previously valid sessions when an administrator is demoted', async () => {
    const subject = randomUUID(), sid = randomUUID();
    await db.exec('reset role');
    await db.query('insert into auth.users(id,email) values($1,$2)', [subject, `${subject}@test.invalid`]);
    await db.query("update public.profiles set role='admin' where id=$1", [subject]);
    await db.query('insert into auth.sessions(id,user_id) values($1,$2)', [sid, subject]);
    sessions.set(subject, sid);
    await db.exec('set role authenticated'); await user(subject);
    await db.query('select public.get_snapshot()');
    await user(admin); await command('profile.role', { id: subject, role: 'manager' });
    await user(subject);
    await expect(db.query('select public.get_snapshot()')).rejects.toThrow('SESSION_REVOKED');
    await expect(command('profile.role', { id: other, role: 'admin' })).rejects.toThrow('SESSION_REVOKED');
  });

  it('revokes a logout session before accepting another command from its JWT', async () => {
    await user(other);
    await db.query('select public.touch_secure_session()');
    await db.query('select public.revoke_current_session()');
    await expect(command('profile.role', { id: manager, role: 'admin' })).rejects.toThrow('SESSION_REVOKED');
    await expect(db.query('select public.get_snapshot()')).rejects.toThrow('SESSION_REVOKED');
  });

  it('documents the residual risk: an administrator password session currently needs no second factor', async () => {
    await user(admin);
    const result = await db.query<{ result: { mfaRequired: boolean; role: string } }>('select public.get_security_status() as result');
    expect(result.rows[0].result).toMatchObject({ mfaRequired: false, role: 'admin' });
    // Successful administrator data access at AAL1 is a verified exposure if the password is stolen.
    await db.query('select public.get_snapshot()');
  });
});
