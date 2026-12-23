import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { TokenVerifier } from 'livekit-server-sdk';
import { createFakeDatabase } from './fake-database.js';
import { start } from './test-helpers.js';
import { createVideo } from './video.js';

const apiKey = 'key';
const apiSecret = 'a-secret-that-is-long-enough-for-hs256';

// Real tokens; only LiveKit's room list is faked.
async function setUp(t) {
  const publishers = new Map();
  const closed = [];
  const rooms = {
    listRooms: async (names) =>
      names.filter((name) => publishers.has(name)).map((name) => ({ name, numPublishers: publishers.get(name) })),
    deleteRoom: async (name) => {
      closed.push(name);
      if (!publishers.delete(name)) throw Object.assign(new Error('not found'), { status: 404 });
    },
  };
  const person = await start(t, { video: createVideo({ url: 'ws://live.test', apiKey, apiSecret, rooms }) });
  const ada = await person('ada');
  await ada('/servers', { name: 'Club' });
  const [server] = (await ada('/servers')).body.servers;
  return { person, ada, server, path: `/servers/${server.id}/streams`, publishers, closed };
}

const grants = ({ token }) => new TokenVerifier(apiKey, apiSecret).verify(token);

test('leaving a server ends the stream you host there', async (t) => {
  const { person, ada, server, path, closed } = await setUp(t);
  const bo = await person('bo');
  await bo('/servers/join', { code: server.inviteCode });
  const { stream } = (await bo(path, { title: 'Hi' })).body;
  assert.equal((await bo(`/servers/${server.id}/leave`, {})).status, 200);
  assert.ok(closed.includes(stream.id));
  assert.deepEqual((await ada(path)).body.streams, []);
});

test('host goes live, a member watches, the host ends it', async (t) => {
  const { person, ada, server, path, closed } = await setUp(t);
  const bo = await person('bo');
  await bo('/servers/join', { code: server.inviteCode });

  const live = await ada(path, { title: ' Reading night ' });
  assert.equal(live.status, 201);
  const { stream, access } = live.body;
  assert.deepEqual(stream, { id: stream.id, title: 'Reading night', host: 'ada', isHost: true });
  const hostVideo = (await grants(access)).video;
  assert.equal(hostVideo.room, stream.id);
  assert.equal(hostVideo.canPublish, true);

  assert.deepEqual((await bo(path)).body.streams, [{ ...stream, isHost: false }]);
  const watch = await bo(`/streams/${stream.id}/watch`, {});
  assert.equal(watch.status, 200);
  const viewer = await grants(watch.body.access);
  assert.equal(viewer.video.room, stream.id);
  assert.equal(viewer.video.canPublish, false);
  assert.equal(viewer.video.canPublishData, false);

  assert.equal((await bo(`/streams/${stream.id}/end`, {})).status, 404);
  assert.deepEqual(closed, []);
  assert.equal((await ada(`/streams/${stream.id}/end`, {})).status, 200);
  assert.deepEqual(closed, [stream.id]);
  assert.deepEqual((await bo(path)).body.streams, []);
  assert.equal((await bo(`/streams/${stream.id}/watch`, {})).status, 404);
});

test('outsiders cannot see, watch or start streams', async (t) => {
  const { person, ada, path } = await setUp(t);
  const eve = await person('eve');
  const { stream } = (await ada(path, { title: 'Private' })).body;
  assert.deepEqual((await eve(path)).body.streams, []);
  assert.equal((await eve(`/streams/${stream.id}/watch`, {})).status, 404);
  assert.equal((await eve(path, { title: 'Mine' })).status, 403);
});

test('going live again replaces the last stream', async (t) => {
  const { ada, path, closed } = await setUp(t);
  const first = (await ada(path, { title: 'One' })).body.stream;
  const second = (await ada(path, { title: 'Two' })).body.stream;
  assert.deepEqual(closed, [first.id]);
  assert.deepEqual((await ada(path)).body.streams.map(({ id }) => id), [second.id]);
  assert.equal((await ada(path, { title: ' ' })).status, 400);
  assert.equal((await ada(path)).body.streams.length, 1);
});

test('a stream whose host vanished is not listed', async (t) => {
  const { ada, path, publishers } = await setUp(t);
  const { stream } = (await ada(path, { title: 'Night' })).body;
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 61_000 });
  publishers.set(stream.id, 1);
  assert.equal((await ada(path)).body.streams.length, 1);
  publishers.set(stream.id, 0);
  assert.deepEqual((await ada(path)).body.streams, []);
});

test('without LiveKit keys, chat works and going live explains why it cannot', async (t) => {
  const person = await start(t);
  const ada = await person('ada');
  await ada('/servers', { name: 'Club' });
  const [server] = (await ada('/servers')).body.servers;
  assert.deepEqual((await ada(`/servers/${server.id}/streams`)).body, { streams: [] });
  assert.equal((await ada(`/servers/${server.id}/streams`, { title: 'Hi' })).status, 503);
});

test('the database keeps streams to members and their hosts', async (t) => {
  const db = await createFakeDatabase();
  t.after(() => db.close());
  const [ada, bo] = [randomUUID(), randomUUID()];
  await db.addUser({ id: ada });
  await db.addUser({ id: bo });
  await db.as(ada, `select create_server('Club')`);
  const [server] = await db.as(ada, 'select * from servers');
  await db.as(bo, 'select join_server($1)', [server.invite_code]);
  await db.as(ada, `insert into streams (server_id, title) values ($1, 'Hi')`, [server.id]);
  const denied = { code: '42501' };

  assert.deepEqual(await db.as(bo, 'update streams set ended_at = now() returning id'), []);
  await assert.rejects(db.as(bo, `insert into streams (server_id, title, host_id) values ($1, 'x', $2)`, [server.id, ada]), denied);
  await assert.rejects(db.as(ada, `update streams set title = 'x'`), denied);
  await assert.rejects(db.as(null, 'select * from streams'), denied);
});
