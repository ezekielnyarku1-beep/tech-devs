import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createApp } from './app.js';
import { createFakeSupabase } from './fake-supabase.js';

const ada = { name: 'Ada', email: 'Ada@Example.com', password: 'correct horse' };
const adaUser = { name: 'Ada', email: 'ada@example.com' };

async function listen(t, app) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

async function start(t, options) {
  const supabase = createFakeSupabase(options);
  const supabaseUrl = await listen(t, supabase.app);
  const base = await listen(t, createApp({ supabaseUrl, supabaseKey: 'test-key' }));

  // Minimal browser: keeps cookies between requests.
  function browser() {
    const jar = new Map();
    const setCookies = [];
    async function request(path, init = {}) {
      const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
      const res = await fetch(`${base}/api${path}`, {
        redirect: 'manual',
        ...init,
        headers: { origin: base, cookie, ...init.headers },
      });
      for (const header of res.headers.getSetCookie()) {
        setCookies.push(header);
        const [, name, value] = header.match(/^([^=]+)=([^;]*)/);
        if (/Max-Age=0/i.test(header)) jar.delete(name);
        else jar.set(name, value);
      }
      return res;
    }
    return {
      setCookies,
      get: (path) => request(path),
      post: (path, body = {}) =>
        request(path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
      me: async () => (await (await request('/me')).json()).user,
    };
  }
  return { supabase, base, browser };
}

test('sign up, confirm by email, sign out, sign in', async (t) => {
  const { supabase, base, browser } = await start(t);
  const tab = browser();

  const signUp = await tab.post('/sign-up', ada);
  assert.equal(signUp.status, 202);
  assert.deepEqual(await signUp.json(), { confirmEmail: 'ada@example.com' });
  assert.equal(supabase.signUps[0].redirectTo, `${base}/api/auth/confirm`);
  assert.equal(await tab.me(), null);
  assert.equal((await tab.post('/sign-in', ada)).status, 403);

  const confirmed = await tab.get(`/auth/confirm?code=${supabase.confirm('ada@example.com')}`);
  assert.equal(confirmed.headers.get('location'), '/');
  assert.deepEqual(await tab.me(), adaUser);

  assert.equal((await tab.post('/sign-out')).status, 204);
  assert.equal(await tab.me(), null);

  assert.equal((await tab.post('/sign-in', ada)).status, 200);
  assert.deepEqual(await tab.me(), adaUser);
  assert.ok(tab.setCookies.length > 0);
  for (const header of tab.setCookies) assert.match(header, /HttpOnly.*SameSite=Lax/i);
});

test('confirmation links opened elsewhere or expired lead to sign-in', async (t) => {
  const { supabase, browser } = await start(t);
  await browser().post('/sign-up', ada);
  const other = browser();
  const code = supabase.confirm('ada@example.com');
  assert.equal((await other.get(`/auth/confirm?code=${code}`)).headers.get('location'), '/#confirmed');
  assert.equal(
    (await other.get('/auth/confirm?error_code=otp_expired')).headers.get('location'),
    '/#link-expired',
  );
  assert.equal(await other.me(), null);
});

test('signs in immediately when the project does not require confirmation', async (t) => {
  const { browser } = await start(t, { requireConfirmation: false });
  const tab = browser();
  assert.equal((await tab.post('/sign-up', ada)).status, 201);
  assert.deepEqual(await tab.me(), adaUser);
});

test('rejects bad input, duplicates and wrong credentials', async (t) => {
  const { browser } = await start(t);
  const tab = browser();
  const bad = await tab.post('/sign-up', { name: '', email: 'nope', password: 'short' });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys((await bad.json()).fields), ['name', 'email', 'password']);
  const long = await tab.post('/sign-up', { ...ada, password: 'é'.repeat(37) });
  assert.deepEqual(Object.keys((await long.json()).fields), ['password']);

  await tab.post('/sign-up', ada);
  assert.equal((await tab.post('/sign-up', ada)).status, 409);

  const wrong = await tab.post('/sign-in', { ...ada, password: 'wrong password' });
  const unknown = await tab.post('/sign-in', { ...ada, email: 'no@example.com' });
  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.deepEqual(await wrong.json(), await unknown.json());
});

test('limits repeated sign-in attempts', async (t) => {
  const { browser } = await start(t);
  const tab = browser();
  const attempts = await Promise.all(
    Array.from({ length: 21 }, () => tab.post('/sign-in', { email: 'a@b.co', password: 'nope' })),
  );
  assert.equal(attempts.filter((res) => res.status === 429).length, 1);
});
