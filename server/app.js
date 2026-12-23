import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { createChatRouter } from './chat.js';
import { createEvents } from './events.js';
import { requireUser } from './http.js';
import { createModerationRouter } from './moderation.js';
import { createStreamsRouter } from './streams.js';
import { createClient } from './supabase.js';

function readCredentials(body) {
  return {
    name: typeof body?.name === 'string' ? body.name.trim() : '',
    email: typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '',
    password: typeof body?.password === 'string' ? body.password : '',
  };
}

function validateSignUp({ name, email, password }) {
  const errors = {};
  if (!name || name.length > 80) errors.name = 'Enter a name of 1 to 80 characters.';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.email = 'Enter an email address like name@example.com.';
  }
  // Supabase Auth rejects passwords over 72 bytes.
  if (password.length < 8 || Buffer.byteLength(password) > 72) {
    errors.password = 'Use 8 to 72 characters.';
  }
  return errors;
}

const publicUser = (user) => ({ name: user.user_metadata?.name || user.email, email: user.email });

function sendAuthError(res, error) {
  switch (error.code) {
    case 'invalid_credentials':
    case 'validation_failed':
      return res.status(401).json({ error: 'Email or password is incorrect.' });
    case 'email_not_confirmed':
      return res
        .status(403)
        .json({ error: 'Confirm your email first. Open the link we sent you, then sign in.' });
    case 'user_already_exists':
    case 'email_exists':
      return res
        .status(409)
        .json({ fields: { email: 'This email already has an account. Sign in instead.' } });
    case 'email_address_invalid':
      return res.status(400).json({ fields: { email: 'This email address can’t be used.' } });
    case 'weak_password':
      return res.status(400).json({ fields: { password: 'Choose a stronger password.' } });
  }
  if (error.status === 429) {
    return res.status(429).json({ error: 'Too many attempts. Wait a while, then try again.' });
  }
  console.error('Supabase Auth error:', error.status, error.code, error.message);
  return res.status(502).json({ error: 'The sign-in service hit a problem. Try again.' });
}

export function createApp({ supabaseUrl, supabaseKey, video, production = false }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10kb' }));
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  const clientFor = (req, res) =>
    createClient(req, res, { url: supabaseUrl, key: supabaseKey, secure: production });
  const authFor = (req, res) => clientFor(req, res).auth;

  const limit = () =>
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 20,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: 'Too many attempts. Wait 15 minutes, then try again.' },
    });

  app.post('/api/sign-up', limit(), async (req, res) => {
    const { name, email, password } = readCredentials(req.body);
    const fields = validateSignUp({ name, email, password });
    if (Object.keys(fields).length) return res.status(400).json({ fields });

    // Supabase only redirects to URLs on the project's allow list, so Origin is safe to use here.
    const origin = req.get('origin');
    const { data, error } = await authFor(req, res).signUp({
      email,
      password,
      options: { data: { name }, emailRedirectTo: origin && `${origin}/api/auth/confirm` },
    });
    if (error) return sendAuthError(res, error);
    if (!data.session) return res.status(202).json({ confirmEmail: email });
    res.status(201).json({ user: publicUser(data.user) });
  });

  // The link in the confirmation email ends up here.
  app.get('/api/auth/confirm', async (req, res) => {
    const { code } = req.query;
    if (typeof code !== 'string') return res.redirect('/#link-expired');
    const { error } = await authFor(req, res).exchangeCodeForSession(code);
    // The exchange fails when the link opens in another browser; the email is confirmed regardless.
    res.redirect(error ? '/#confirmed' : '/');
  });

  app.post('/api/sign-in', limit(), async (req, res) => {
    const { email, password } = readCredentials(req.body);
    const { data, error } = await authFor(req, res).signInWithPassword({ email, password });
    if (error) return sendAuthError(res, error);
    res.json({ user: publicUser(data.user) });
  });

  app.post('/api/sign-out', async (req, res) => {
    const { error } = await authFor(req, res).signOut({ scope: 'local' });
    if (error && error.name !== 'AuthSessionMissingError') return sendAuthError(res, error);
    res.status(204).end();
  });

  app.get('/api/me', async (req, res) => {
    const { data, error } = await authFor(req, res).getUser();
    if (error?.name === 'AuthRetryableFetchError') return sendAuthError(res, error);
    res.json({ user: data.user ? publicUser(data.user) : null });
  });

  app.use(['/api/servers', '/api/channels', '/api/messages', '/api/streams'], requireUser(clientFor));
  const events = createEvents();
  app.use('/api', createChatRouter(events, video));
  app.use('/api', createModerationRouter(events, video));
  app.use('/api', createStreamsRouter(video));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

  if (production) app.use(express.static('dist'));

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) console.error(err);
    res.status(status).json({
      error: status === 500 ? 'The server hit a problem. Try again.' : 'The request was not valid.',
    });
  });

  return app;
}
