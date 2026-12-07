import { build } from 'vite';
process.env.VITE_SUPABASE_URL = 'https://offline-test.supabase.co';
process.env.VITE_SUPABASE_ANON_KEY = 'sb_publishable_test_only';
await build({ mode: 'offline-test', build: { outDir: '.local/offline-dist' } });
process.exit(0);
