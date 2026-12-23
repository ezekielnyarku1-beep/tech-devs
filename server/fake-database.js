import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import express from 'express';

const migrations = new URL('../supabase/migrations/', import.meta.url);

// Real Postgres running the real migrations, so row level security is tested for real.
// Only the REST layer in front of it is a stand-in: it knows just the queries the API's routers make.
export async function createFakeDatabase() {
  const db = await PGlite.create();
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    grant usage on schema auth to anon, authenticated;
    create table auth.users (id uuid primary key, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    -- Supabase grants these by default; the migration has to take them back.
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
  `);
  for (const file of (await readdir(migrations)).sort()) {
    await db.exec(await readFile(new URL(file, migrations), 'utf8'));
  }

  // Runs one statement the way Supabase does: as `authenticated`, or `anon` without a user.
  const as = (userId, sql, params) =>
    db.transaction(async (tx) => {
      await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [userId ?? '']);
      await tx.exec(`set local role ${userId ? 'authenticated' : 'anon'}`);
      return (await tx.query(sql, params)).rows;
    });

  const addUser = ({ id, data }) =>
    db.query('insert into auth.users values ($1, $2)', [id, JSON.stringify(data ?? {})]);

  function rest(userFor) {
    const router = express.Router();
    const route = (method, path, handler) =>
      router[method](path, async (req, res) => {
        const run = (sql, params) => as(userFor(req)?.id, sql, params);
        try {
          res.json(await handler(run, req));
        } catch (error) {
          res.status(error.code === '42501' ? 403 : 400).json({ code: error.code, message: error.message });
        }
      });
    const filter = (value, operator) => value?.replace(`${operator}.`, '') ?? null;
    const author = `(select json_build_object('name', p.name) from profiles p where p.id = author_id) as author`;

    route('post', '/rpc/:fn', async (run, { params: { fn }, body }) => {
      const args = Object.keys(body).map((name, i) => `${name} => $${i + 1}`);
      const rows = await run(`select * from ${fn}(${args})`, Object.values(body));
      // Functions that return one value come back bare; those that return a table come back as rows.
      return rows.length === 1 && fn in rows[0] ? rows[0][fn] : rows;
    });
    route('get', '/servers', (run, { query }) =>
      run(`select id, name, owner_id, invite_code,
             (select coalesce(json_agg(json_build_object('id', c.id, 'name', c.name) order by c.created_at), '[]')
              from channels c where c.server_id = s.id) as channels,
             (select coalesce(json_agg(json_build_object('is_moderator', m.is_moderator)), '[]')
              from members m where m.server_id = s.id and m.user_id = $2) as members
           from servers s where $1::uuid is null or id = $1 order by created_at`,
        [filter(query.id, 'eq'), filter(query['members.user_id'], 'eq')]));
    route('get', '/channels', (run, { query }) =>
      run('select id, server_id from channels where id = $1', [filter(query.id, 'eq')]));
    route('post', '/channels', async (run, { body }) =>
      (await run('insert into channels (server_id, name) values ($1, $2) returning id', [body.server_id, body.name]))[0]);
    route('get', '/messages', (run, { query }) =>
      run(`select id, channel_id, body, created_at, author_id, ${author} from messages
           where channel_id = $1 and ($2::bigint is null or id < $2) order by id desc limit $3`,
        [filter(query.channel_id, 'eq'), filter(query.id, 'lt'), query.limit]));
    route('post', '/messages', async (run, { body }) =>
      (await run(`insert into messages (channel_id, body) values ($1, $2)
                  returning id, channel_id, body, created_at, author_id, ${author}`, [body.channel_id, body.body]))[0]);
    const host = `(select json_build_object('name', p.name) from profiles p where p.id = host_id) as host`;
    const single = (req, rows) => (req.get('accept')?.includes('pgrst.object') ? rows[0] : rows);
    route('get', '/streams', async (run, req) =>
      single(req, await run(`select id, title, host_id, started_at, ${host} from streams
           where ended_at is null and ($1::uuid is null or server_id = $1) and ($2::uuid is null or id = $2)
           order by started_at`,
        [filter(req.query.server_id, 'eq'), filter(req.query.id, 'eq')])));
    route('post', '/streams', async (run, { body }) =>
      (await run(`insert into streams (server_id, title) values ($1, $2) returning id, title, ${host}`,
        [body.server_id, body.title]))[0]);
    route('patch', '/streams', (run, { query, body }) =>
      run(`update streams set ended_at = $1
           where ended_at is null and ($2::uuid is null or host_id = $2) and ($3::uuid is null or id = $3) returning id`,
        [body.ended_at, filter(query.host_id, 'eq'), filter(query.id, 'eq')]));
    const profile = (column) => `(select json_build_object('name', p.name) from profiles p where p.id = ${column})`;
    route('delete', '/messages', (run, { query }) =>
      run('delete from messages where id = $1 returning id, channel_id', [filter(query.id, 'eq')]));
    route('get', '/members', (run, { query }) =>
      run(`select user_id, is_moderator, ${profile('user_id')} as profile from members where server_id = $1`,
        [filter(query.server_id, 'eq')]));
    route('get', '/bans', (run, { query }) =>
      run(`select user_id, ${profile('user_id')} as profile from bans where server_id = $1`, [filter(query.server_id, 'eq')]));
    route('delete', '/bans', (run, { query }) =>
      run('delete from bans where server_id = $1 and user_id = $2 returning user_id',
        [filter(query.server_id, 'eq'), filter(query.user_id, 'eq')]));
    route('get', '/reports', (run, { query }) =>
      run(`select r.*, ${profile('reporter_id')} as reporter,
             (select json_build_object('ended_at', s.ended_at) from streams s where s.id = stream_id) as stream
           from reports r where server_id = $1 and resolved_at is null order by id`, [filter(query.server_id, 'eq')]));
    route('patch', '/reports', (run, { query, body }) =>
      run('update reports set resolved_at = $1 where id = $2 and server_id = $3 returning id',
        [body.resolved_at, filter(query.id, 'eq'), filter(query.server_id, 'eq')]));
    return router;
  }

  return { addUser, as, rest, close: () => db.close() };
}
