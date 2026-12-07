import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import handler from '../api/keep-alive';

vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn() }));
const abortSignal = vi.fn();
const limit = vi.fn(() => ({ abortSignal }));
const eq = vi.fn(() => ({ limit }));
const select = vi.fn(() => ({ eq }));
const from = vi.fn(() => ({ select }));

async function request(authorization: string | undefined = 'Bearer cron-test-secret', method = 'GET') {
  const headers: Record<string, string> = {};
  let status = 200; let output = '';
  const res = { setHeader: (k: string, v: string) => { headers[k] = v; }, get statusCode() { return status; }, set statusCode(s: number) { status = s; }, end: (value: string) => { output = value; } } as unknown as ServerResponse;
  const req = { method, headers: { authorization } } as IncomingMessage;
  await handler(req, res);
  return { status, body: JSON.parse(output), headers };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('CRON_SECRET', 'cron-test-secret');
  vi.stubEnv('SUPABASE_URL', '');
  vi.stubEnv('VITE_SUPABASE_URL', 'https://test.supabase.co');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'private-test-key');
  vi.mocked(createClient).mockReturnValue({ from } as unknown as ReturnType<typeof createClient>);
  abortSignal.mockResolvedValue({ data: [{ id: 1 }], error: null });
});
afterEach(() => vi.unstubAllEnvs());

describe('daily database keep-alive', () => {
  it('rejects missing, incorrect and forged cron credentials before accessing the database', async () => {
    for (const authorization of ['', 'Bearer wrong-secret', 'Bearer CRON-TEST-SECRET', 'Bearer cron-test-secret-extra']) {
      expect((await request(authorization)).status).toBe(401);
    }
    expect(createClient).not.toHaveBeenCalled();
  });

  it('fails closed when the cron secret is missing', async () => {
    vi.stubEnv('CRON_SECRET', '');
    expect((await request('Bearer undefined')).status).toBe(401);
    expect(createClient).not.toHaveBeenCalled();
  });

  it('only accepts GET requests', async () => {
    const result = await request('Bearer cron-test-secret', 'POST');
    expect(result.status).toBe(405);
    expect(result.headers.Allow).toBe('GET');
    expect(createClient).not.toHaveBeenCalled();
  });

  it('queries the real database with a timeout and returns no business data or secrets', async () => {
    const result = await request();
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ ok: true });
    expect(result.headers['Cache-Control']).toBe('no-store');
    expect(createClient).toHaveBeenCalledWith('https://test.supabase.co', 'private-test-key', expect.objectContaining({ auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }));
    expect(from).toHaveBeenCalledWith('bar_settings');
    expect(select).toHaveBeenCalledWith('id');
    expect(eq).toHaveBeenCalledWith('id', 1);
    expect(limit).toHaveBeenCalledWith(1);
    expect(abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
  });

  it('supports the server Supabase URL without frontend configuration', async () => {
    vi.stubEnv('SUPABASE_URL', 'https://server.supabase.co');
    vi.stubEnv('VITE_SUPABASE_URL', '');
    expect((await request()).status).toBe(200);
    expect(createClient).toHaveBeenCalledWith('https://server.supabase.co', 'private-test-key', expect.anything());
  });

  it('reports missing database configuration without attempting a connection', async () => {
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    expect((await request()).status).toBe(503);
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'private-test-key');
    vi.stubEnv('VITE_SUPABASE_URL', '');
    expect((await request()).status).toBe(503);
    expect(createClient).not.toHaveBeenCalled();
  });

  it('reports database errors and missing settings as failures without exposing details', async () => {
    for (const result of [
      { data: null, error: { message: 'private connection details' } },
      { data: [], error: null },
      { data: null, error: null },
    ]) {
      abortSignal.mockResolvedValueOnce(result);
      const response = await request();
      expect(response.status).toBe(503);
      expect(response.body).toEqual({ error: 'La base de données est indisponible.' });
    }
  });

  it('handles timeouts and network exceptions without exposing details', async () => {
    abortSignal.mockRejectedValueOnce(new Error('private connection details'));
    const result = await request();
    expect(result.status).toBe(503);
    expect(result.body).toEqual({ error: 'La base de données est indisponible.' });
  });
});
