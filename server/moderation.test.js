import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createFakeDatabase } from './fake-database.js';
import { start } from './test-helpers.js';
import { createVideo } from './video.js';

// Ada owns the server, Mo moderates it, Bo is a member.
async function setUp(t) {
  const rooms = new Map(); // stream id: identities in the room
  const missing = () => Object.assign(new Error('not found'), { status: 404 });
  const video = createVideo({
    url: 'ws://live.test',
    apiKey: 'key',
    apiSecret: 'a-secret-that-is-long-enough-for-hs256',
    rooms: {
      listRooms: async (names) => names.map((name) => ({ name, numPublishers: 1 })),
      deleteRoom: async (name) => {
        if (!rooms.delete(name)) throw missing();
      },
      listParticipants: async (name) => {
        if (!rooms.has(name)) throw missing();
        return [...rooms.get(name)].map((identity) => ({ identity }));
      },
      removeParticipant: async (name, identity) => void rooms.get(name).delete(identity),
    },
  });
  const person = await start(t, { video });
  const [ada, mo, bo] = [await person('ada'), await person('mo'), await person('bo')];
  const { channelId } = (await ada('/servers', { name: 'Club' })).body;
  const { userId: adaId, servers: [server] } = (await ada('/servers')).body;
  const join = async (who) => {
    assert.equal((await who('/servers/join', { code: server.inviteCode })).status, 200);
    return (await who('/servers')).body.userId;
  };
  const [moId, boId] = [await join(mo), await join(bo)];
  const base = `/servers/${server.id}`;
  assert.equal((await ada(`${base}/members/${moId}/moderator`, { moderator: true })).status, 200);
  const say = async (who, body) => (await who(`/channels/${channelId}/messages`, { body })).body.message;
  return { person, ada, mo, bo, adaId, moId, boId, server, base, channelId, rooms, say };
}

async function readUntilClosed(response) {
  let received = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) received += chunk;
  return received;
}

test('a ban cuts someone off everywhere and stops them coming back', async (t) => {
  const { ada, mo, bo, boId, server, base, channelId, rooms } = await setUp(t);
  const hosted = (await bo(`${base}/streams`, { title: 'Mine' })).body.stream.id;
  const watched = (await ada(`${base}/streams`, { title: 'Hers' })).body.stream.id;
  rooms.set(hosted, new Set([boId]));
  const other = `someone-else:${Date.now()}:x`;
  rooms.set(watched, new Set([other, `${boId}:${Date.now()}:x`]));
  const events = await bo.events(channelId);
  assert.equal(events.status, 200);

  assert.deepEqual(await mo(`${base}/members/${boId}/remove`, { ban: true }), { status: 200, body: {} });

  assert.match(await readUntilClosed(events), /event: access/);
  assert.equal(rooms.has(hosted), false);
  assert.deepEqual([...rooms.get(watched)], [other]);
  assert.deepEqual((await bo('/servers')).body.servers, []);
  assert.deepEqual((await bo(`/channels/${channelId}/messages`)).body.messages, []);
  assert.equal((await bo(`/channels/${channelId}/messages`, { body: 'Hi' })).status, 403);
  assert.equal((await bo.events(channelId)).status, 404);
  assert.equal((await bo(`/streams/${watched}/watch`, {})).status, 404);
  assert.equal((await bo(`${base}/streams`, { title: 'Again' })).status, 403);
  const rejoin = await bo('/servers/join', { code: server.inviteCode });
  assert.deepEqual(rejoin, { status: 403, body: { error: 'You’re banned from this server.' } });

  assert.deepEqual((await mo(`${base}/members`)).body.banned, [{ id: boId, name: 'bo' }]);
  assert.equal((await mo(`${base}/bans/${boId}/lift`, {})).status, 200);
  assert.equal((await bo('/servers/join', { code: server.inviteCode })).status, 200);
});

test('a kick removes someone, but they can use the invite again', async (t) => {
  const { mo, bo, boId, server, base } = await setUp(t);
  assert.equal((await mo(`${base}/members/${boId}/remove`, {})).status, 200);
  assert.deepEqual((await bo('/servers')).body.servers, []);
  assert.equal((await bo('/servers/join', { code: server.inviteCode })).status, 200);
});

test('members cannot use moderator actions', async (t) => {
  const { ada, bo, adaId, moId, boId, base, say } = await setUp(t);
  const message = await say(ada, 'Rules');
  const stream = (await ada(`${base}/streams`, { title: 'Hers' })).body.stream.id;
  await bo(`/messages/${message.id}/report`, { reason: 'Test' });

  assert.equal((await bo(`${base}/members/${moId}/remove`, { ban: true })).status, 403);
  assert.equal((await bo(`${base}/members/${boId}/moderator`, { moderator: true })).status, 403);
  assert.equal((await bo(`${base}/reset-invite`, {})).status, 403);
  assert.equal((await bo(`/messages/${message.id}/delete`, {})).status, 404);
  assert.equal((await bo(`/streams/${stream}/end`, {})).status, 404);
  assert.deepEqual((await bo(`${base}/reports`)).body.reports, []);
  assert.equal((await bo(`${base}/reports/1/resolve`, {})).status, 404);
  assert.equal((await ada(`${base}/reports`)).body.reports.length, 1);
  assert.deepEqual((await bo(`${base}/members`)).body, {
    members: [
      { id: adaId, name: 'ada', role: 'owner' },
      { id: moId, name: 'mo', role: 'moderator' },
      { id: boId, name: 'bo', role: 'member' },
    ],
    banned: [],
  });
});

test('moderators cannot act on the owner or each other', async (t) => {
  const { ada, mo, bo, adaId, moId, boId, base } = await setUp(t);
  await ada(`${base}/members/${boId}/moderator`, { moderator: true });
  assert.equal((await mo(`${base}/members/${adaId}/remove`, { ban: true })).status, 403);
  assert.equal((await mo(`${base}/members/${boId}/remove`, {})).status, 403);
  assert.equal((await mo(`${base}/members/${boId}/moderator`, { moderator: false })).status, 403);
  await ada(`${base}/members/${moId}/moderator`, { moderator: false });
  assert.equal((await mo('/servers')).body.servers[0].canModerate, false);
  assert.equal((await bo(`${base}/members/${moId}/remove`, {})).status, 200);
});

test('authors delete their own messages and moderators delete any', async (t) => {
  const { ada, mo, bo, moId, channelId, say } = await setUp(t);
  const events = await ada.events(channelId);
  const reader = events.body.pipeThrough(new TextDecoderStream()).getReader();
  const first = await say(bo, 'Oops');
  const second = await say(bo, 'Spam');
  const kept = await say(mo, 'Keep');
  assert.equal(kept.authorId, moId);
  assert.equal((await bo(`/messages/${first.id}/delete`, {})).status, 200);
  assert.equal((await mo(`/messages/${second.id}/delete`, {})).status, 200);
  assert.equal((await mo(`/messages/${second.id}/delete`, {})).status, 404);
  assert.equal((await mo('/messages/abc/delete', {})).status, 404);
  assert.deepEqual((await ada(`/channels/${channelId}/messages`)).body.messages, [kept]);
  let received = '';
  while (!received.includes(`event: deleted\ndata: ${second.id}\n`)) received += (await reader.read()).value;
  assert.ok(received.includes(`event: deleted\ndata: ${first.id}\n`));
});

test('reports reach moderators and survive deletion', async (t) => {
  const { person, ada, mo, bo, boId, base, say } = await setUp(t);
  const message = await say(bo, 'Nasty');
  const stream = (await bo(`${base}/streams`, { title: 'Bad stream' })).body.stream.id;
  assert.equal((await ada(`/messages/${message.id}/report`, { reason: ' ' })).status, 400);
  assert.equal((await ada(`/messages/${message.id}/report`, { reason: 'Rude' })).status, 201);
  assert.equal((await ada(`/messages/${message.id}/report`, { reason: 'Rude again' })).status, 201);
  assert.equal((await ada(`/streams/${stream}/report`, { reason: 'Unsafe' })).status, 201);
  const eve = await person('eve');
  assert.equal((await eve(`/messages/${message.id}/report`, { reason: 'x' })).status, 404);
  assert.equal((await eve(`/streams/${stream}/report`, { reason: 'x' })).status, 404);

  await bo(`/messages/${message.id}/delete`, {});
  const [first, second, ...rest] = (await mo(`${base}/reports`)).body.reports;
  assert.deepEqual(rest, []);
  assert.deepEqual(
    [first.content, first.reason, first.subject, first.subjectId, first.reporter, first.messageId],
    ['Nasty', 'Rude', 'bo', boId, 'ada', null],
  );
  assert.deepEqual([second.content, second.streamId], ['Bad stream', stream]);
  assert.equal((await mo(`/streams/${stream}/end`, {})).status, 200);
  assert.equal((await mo(`${base}/reports`)).body.reports[1].streamId, null);
  assert.equal((await mo(`${base}/reports/${first.id}/resolve`, {})).status, 200);
  assert.deepEqual((await mo(`${base}/reports`)).body.reports.map(({ id }) => id), [second.id]);
});

test('the database refuses moderation shortcuts', async (t) => {
  const db = await createFakeDatabase();
  t.after(() => db.close());
  const [ada, bo] = [randomUUID(), randomUUID()];
  await db.addUser({ id: ada });
  await db.addUser({ id: bo });
  await db.as(ada, `select create_server('Club')`);
  const [server] = await db.as(ada, 'select * from servers');
  await db.as(bo, 'select join_server($1)', [server.invite_code]);
  const denied = { code: '42501' };

  await assert.rejects(db.as(bo, 'update members set is_moderator = true'), denied);
  await assert.rejects(db.as(bo, 'insert into bans (server_id, user_id) values ($1, $2)', [server.id, ada]), denied);
  await assert.rejects(db.as(bo, `insert into reports (server_id, subject_name, content, reason) values ($1, 'a', 'b', 'c')`, [server.id]), denied);
  await assert.rejects(db.as(bo, 'select private.drop_member($1, $2)', [server.id, ada]), denied);
  await assert.rejects(db.as(null, 'select remove_member($1, $2, true)', [server.id, bo]), denied);
  await assert.rejects(db.as(null, 'select * from reports'), denied);
});
