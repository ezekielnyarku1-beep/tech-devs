import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import express from 'express';

const migration = new URL('../supabase/migrations/20261223000000_chat.sql', import.meta.url);

// Real Postgres running the real migration, so row level security is tested for real.
// Only the REST layer in front of it is a stand-in: it knows just the queries chat.js makes.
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
  await db.exec(await readFile(migration, 'utf8'));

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

    route('post', '/rpc/create_server', async (run, { body }) =>
      (await run('select create_server($1) as id', [body.server_name]))[0].id);
    route('post', '/rpc/join_server', async (run, { body }) =>
      (await run('select join_server($1) as id', [body.code]))[0].id);
    route('get', '/servers', (run) =>
      run(`select id, name, owner_id, invite_code,
             (select coalesce(json_agg(json_build_object('id', c.id, 'name', c.name) order by c.created_at), '[]')
              from channels c where c.server_id = s.id) as channels
           from servers s order by created_at`));
    route('get', '/channels', (run, { query }) =>
      run('select id from channels where id = $1', [filter(query.id, 'eq')]));
    route('post', '/channels', async (run, { body }) =>
      (await run('insert into channels (server_id, name) values ($1, $2) returning id', [body.server_id, body.name]))[0]);
    route('get', '/messages', (run, { query }) =>
      run(`select id, channel_id, body, created_at, ${author} from messages
           where channel_id = $1 and ($2::bigint is null or id < $2) order by id desc limit $3`,
        [filter(query.channel_id, 'eq'), filter(query.id, 'lt'), query.limit]));
    route('post', '/messages', async (run, { body }) =>
      (await run(`insert into messages (channel_id, body) values ($1, $2)
                  returning id, channel_id, body, created_at, ${author}`, [body.channel_id, body.body]))[0]);
    return router;
  }

  return { addUser, as, rest, close: () => db.close() };
}
