import { rateLimit } from 'express-rate-limit';

export const text = (value) => (typeof value === 'string' ? value.trim() : '');

export function sendDbError(res, error) {
  switch (error.code) {
    case '42501': // Row level security refused the write.
      return res.status(403).json({ error: 'You don’t have permission to do that.' });
    case 'CB001': // Raised by join_server.
      return res.status(403).json({ error: 'You’re banned from this server.' });
    case '23503': // The write points at something that doesn't exist.
      return res.status(404).json({ error: 'Not found.' });
    case '22P02': // The id in the URL is not a UUID.
      return res.status(404).json({ error: 'Not found.' });
    case '23505':
      return res.status(409).json({ fields: { name: 'That name is already taken here.' } });
  }
  console.error('Supabase database error:', error.code, error.message);
  return res.status(502).json({ error: 'The chat service hit a problem. Try again.' });
}

// Adds req.supabase and req.userId, or answers 401.
export const requireUser = (clientFor) => async (req, res, next) => {
  req.supabase = clientFor(req, res);
  const { data, error } = await req.supabase.auth.getUser();
  if (error?.name === 'AuthRetryableFetchError') {
    return res.status(502).json({ error: 'The sign-in service hit a problem. Try again.' });
  }
  if (!data.user) return res.status(401).json({ error: 'Your session ended. Sign in again.' });
  req.userId = data.user.id;
  next();
};

export const limitWrites = () =>
  rateLimit({
    windowMs: 60 * 1000,
    limit: 60,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.userId,
    message: { error: 'You’re going too fast. Wait a minute, then try again.' },
  });
