import { randomUUID } from 'node:crypto';
import express from 'express';

// In-memory stand-in for the Supabase endpoints the app uses, so tests never touch the real project.
// Pass `database` (see fake-database.js) to serve the chat tables too.
export function createFakeSupabase({ requireConfirmation = true, database } = {}) {
  const users = new Map();
  const tokens = new Map();
  const codes = new Map();
  const signUps = [];
  const app = express();
  app.use(express.json());

  const fail = (res, status, code) => res.status(status).json({ code: status, error_code: code, msg: code });
  const view = (user) => ({
    id: user.id,
    aud: 'authenticated',
    email: user.email,
    user_metadata: user.data,
  });
  const session = (user) => {
    const token = randomUUID();
    tokens.set(token, user);
    return {
      access_token: token,
      refresh_token: randomUUID(),
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: view(user),
    };
  };
  const bearer = (req) => req.get('authorization')?.replace('Bearer ', '');

  app.post('/auth/v1/signup', async (req, res) => {
    const { email, password, data } = req.body;
    signUps.push({ email, redirectTo: req.query.redirect_to });
    if (users.has(email)) return fail(res, 422, 'user_already_exists');
    const user = { id: randomUUID(), email, password, data, confirmed: !requireConfirmation };
    users.set(email, user);
    await database?.addUser(user);
    res.json(requireConfirmation ? view(user) : session(user));
  });

  app.post('/auth/v1/token', (req, res) => {
    if (req.query.grant_type === 'pkce') {
      const user = codes.get(req.body.auth_code);
      return user && req.body.code_verifier ? res.json(session(user)) : fail(res, 400, 'bad_code_verifier');
    }
    const user = users.get(req.body.email);
    if (!user || user.password !== req.body.password) return fail(res, 400, 'invalid_credentials');
    if (!user.confirmed) return fail(res, 400, 'email_not_confirmed');
    res.json(session(user));
  });

  app.get('/auth/v1/user', (req, res) => {
    const user = tokens.get(bearer(req));
    return user ? res.json(view(user)) : fail(res, 403, 'bad_jwt');
  });

  app.post('/auth/v1/logout', (req, res) => {
    tokens.delete(bearer(req));
    res.status(204).end();
  });

  if (database) app.use('/rest/v1', database.rest((req) => tokens.get(bearer(req))));

  // What opening the emailed link does: confirm the user and issue a one-time code.
  const confirm = (email) => {
    const user = users.get(email);
    user.confirmed = true;
    const code = randomUUID();
    codes.set(code, user);
    return code;
  };

  return { app, confirm, signUps };
}
