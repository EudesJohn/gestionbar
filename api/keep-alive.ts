import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createClient } from '@supabase/supabase-js';

// Vercel invokes this endpoint daily, including when nobody has the app open.
export default async function handler(req: IncomingMessage, res: ServerResponse) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const reply = (status: number, body: object) => { res.statusCode = status; res.end(JSON.stringify(body)); };
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return reply(405, { error: 'Méthode non autorisée.' }); }

  const secret = process.env.CRON_SECRET;
  if (!secret) return reply(401, { error: 'Accès non autorisé.' });
  const expected = Buffer.from(`Bearer ${secret}`);
  const supplied = Buffer.from(req.headers.authorization ?? '');
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return reply(401, { error: 'Accès non autorisé.' });

  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return reply(503, { error: 'Le contrôle de la base n’est pas configuré.' });

  try {
    const client = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
    // Read only the singleton ID: no business data or audit entries are changed.
    const { data, error } = await client.from('bar_settings').select('id').eq('id', 1).limit(1).abortSignal(AbortSignal.timeout(5000));
    if (error || data?.[0]?.id !== 1) return reply(503, { error: 'La base de données est indisponible.' });
    return reply(200, { ok: true });
  } catch {
    return reply(503, { error: 'La base de données est indisponible.' });
  }
}
