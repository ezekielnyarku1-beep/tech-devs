import { createApp } from './app.js';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
if (!supabaseUrl || !supabaseKey) {
  throw new Error(
    'Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY in .env.local.',
  );
}

const production = process.env.NODE_ENV === 'production';
const port = Number(process.env.PORT) || 3001;

createApp({ supabaseUrl, supabaseKey, production }).listen(
  port,
  production ? undefined : '127.0.0.1',
  (err) => {
    if (err) throw err;
    console.log(`API listening on http://localhost:${port}`);
  },
);
