import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from './app.js';
import { createFakeDatabase } from './fake-database.js';
import { createFakeSupabase } from './fake-supabase.js';

export async function listen(t, app) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

export async function start(t, options) {
  const database = await createFakeDatabase();
  t.after(() => database.close());
  const supabase = createFakeSupabase({ requireConfirmation: false, database });
  const supabaseUrl = await listen(t, supabase.app);
  const base = await listen(t, createApp({ supabaseUrl, supabaseKey: 'test-key', ...options }));

  // Signs up and returns a request function that carries the session.
  return async function person(name) {
    let cookie = '';
    const call = async (path, body) => {
      const res = await fetch(`${base}/api${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { cookie, origin: base, 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    };
    const res = await fetch(`${base}/api/sign-up`, {
      method: 'POST',
      headers: { origin: base, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, email: `${name}@example.com`, password: 'correct horse' }),
    });
    assert.equal(res.status, 201);
    cookie = res.headers.getSetCookie().map((header) => header.split(';')[0]).join('; ');
    call.events = (channelId) => fetch(`${base}/api/channels/${channelId}/events`, { headers: { cookie } });
    return call;
  };
}
