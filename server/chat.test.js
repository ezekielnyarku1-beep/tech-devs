import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { createApp } from './app.js';
import { createFakeDatabase } from './fake-database.js';
import { createFakeSupabase } from './fake-supabase.js';

async function listen(t, app) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function start(t) {
  const database = await createFakeDatabase();
  t.after(() => database.close());
  const supabase = createFakeSupabase({ requireConfirmation: false, database });
  const supabaseUrl = await listen(t, supabase.app);
  const base = await listen(t, createApp({ supabaseUrl, supabaseKey: 'test-key' }));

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

test('create a server, invite someone, chat live', async (t) => {
  const person = await start(t);
  const ada = await person('ada');
  const bo = await person('bo');

  const { status, body: { channelId } } = await ada('/servers', { name: ' Book club ' });
  assert.equal(status, 201);
  const [server] = (await ada('/servers')).body.servers;
  assert.equal(server.name, 'Book club');
  assert.equal(server.isOwner, true);
  assert.deepEqual(server.channels, [{ id: channelId, name: 'general' }]);

  assert.equal((await bo('/servers/join', { code: 'wrong' })).status, 404);
  assert.deepEqual(await bo('/servers/join', { code: server.inviteCode }), { status: 200, body: { channelId } });
  assert.equal((await bo('/servers/join', { code: server.inviteCode })).status, 200);
  assert.equal((await bo('/servers')).body.servers[0].isOwner, false);

  const stream = await bo.events(channelId);
  assert.equal(stream.status, 200);
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  const sent = await ada(`/channels/${channelId}/messages`, { body: 'Hello' });
  assert.equal(sent.status, 201);
  let received = '';
  while (!received.includes('data: ')) received += (await reader.read()).value;
  assert.deepEqual(JSON.parse(received.split('data: ')[1]), sent.body.message);
  assert.equal(sent.body.message.author, 'ada');
  assert.deepEqual((await bo(`/channels/${channelId}/messages`)).body.messages, [sent.body.message]);
});

test('outsiders cannot see or write to a server', async (t) => {
  const person = await start(t);
  const ada = await person('ada');
  const eve = await person('eve');
  const { channelId } = (await ada('/servers', { name: 'Private' })).body;
  await ada(`/channels/${channelId}/messages`, { body: 'Secret' });

  assert.deepEqual((await eve('/servers')).body.servers, []);
  assert.deepEqual((await eve(`/channels/${channelId}/messages`)).body.messages, []);
  assert.equal((await eve(`/channels/${channelId}/messages`, { body: 'Hi' })).status, 403);
  assert.equal((await eve.events(channelId)).status, 404);
  assert.equal((await eve('/channels/not-a-uuid/events')).status, 404);
});

test('only the owner creates channels', async (t) => {
  const person = await start(t);
  const ada = await person('ada');
  const bo = await person('bo');
  await ada('/servers', { name: 'Club' });
  const [server] = (await ada('/servers')).body.servers;
  await bo('/servers/join', { code: server.inviteCode });

  const path = `/servers/${server.id}/channels`;
  assert.equal((await ada(path, { name: 'Off Topic' })).status, 201);
  assert.deepEqual((await bo('/servers')).body.servers[0].channels.map((c) => c.name), ['general', 'off-topic']);
  assert.equal((await ada(path, { name: 'off topic' })).status, 409);
  assert.equal((await ada(path, { name: ' ' })).status, 400);
  assert.equal((await bo(path, { name: 'mine' })).status, 403);
});

test('history loads in pages, and empty or long messages are refused', async (t) => {
  const person = await start(t);
  const ada = await person('ada');
  const { channelId } = (await ada('/servers', { name: 'Club' })).body;
  const path = `/channels/${channelId}/messages`;
  for (let i = 1; i <= 52; i++) assert.equal((await ada(path, { body: `m${i}` })).status, 201);

  const latest = (await ada(path)).body;
  assert.equal(latest.messages.length, 50);
  assert.equal(latest.hasOlder, true);
  assert.equal(latest.messages.at(-1).body, 'm52');
  const older = (await ada(`${path}?before=${latest.messages[0].id}`)).body;
  assert.deepEqual(older.messages.map((m) => m.body), ['m1', 'm2']);
  assert.equal(older.hasOlder, false);

  assert.equal((await ada(path, { body: '  ' })).status, 400);
  assert.equal((await ada(path, { body: 'x'.repeat(2001) })).status, 400);
});

test('chat needs a session', async (t) => {
  const base = await listen(t, createApp({ supabaseUrl: 'http://127.0.0.1:9', supabaseKey: 'test-key' }));
  assert.equal((await fetch(`${base}/api/servers`)).status, 401);
});

test('the database refuses what the API never asks for', async (t) => {
  const db = await createFakeDatabase();
  t.after(() => db.close());
  const ada = randomUUID();
  const eve = randomUUID();
  await db.addUser({ id: ada, data: { name: 'Ada' } });
  await db.addUser({ id: eve });
  const [{ id: channel }] = await db.as(ada, `select create_server('Club') as id`);
  const [server] = await db.as(ada, 'select * from servers');
  const denied = { code: '42501' };

  await assert.rejects(db.as(eve, 'insert into members (server_id, user_id) values ($1, $2)', [server.id, eve]), denied);
  await assert.rejects(db.as(ada, 'insert into messages (channel_id, body, author_id) values ($1, $2, $3)', [channel, 'x', eve]), denied);
  await assert.rejects(db.as(ada, `update servers set name = 'x'`), denied);
  await assert.rejects(db.as(null, 'select * from messages'), denied);
  await assert.rejects(db.as(null, `select create_server('x')`), denied);
  assert.deepEqual(await db.as(eve, 'select name from profiles'), [{ name: 'Member' }]);
});
