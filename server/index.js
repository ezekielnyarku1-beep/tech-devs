import { createApp } from './app.js';
import { createVideo } from './video.js';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
if (!supabaseUrl || !supabaseKey) {
  throw new Error(
    'Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY in .env.local.',
  );
}

// Optional: without these, everything works except live video.
const { LIVEKIT_URL: url, LIVEKIT_API_KEY: apiKey, LIVEKIT_API_SECRET: apiSecret } = process.env;
const video = url && apiKey && apiSecret ? createVideo({ url, apiKey, apiSecret }) : undefined;
if (!video) console.log('Live video is off. Set LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET in .env.local.');

const production = process.env.NODE_ENV === 'production';
const port = Number(process.env.PORT) || 3001;

createApp({ supabaseUrl, supabaseKey, video, production }).listen(
  port,
  production ? undefined : '127.0.0.1',
  (err) => {
    if (err) throw err;
    console.log(`API listening on http://localhost:${port}`);
  },
);
