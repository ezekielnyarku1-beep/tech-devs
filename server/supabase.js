import { createServerClient, parseCookieHeader, serializeCookieHeader } from '@supabase/ssr';

// One client per request: it reads the session from the request cookies and writes
// refreshed or cleared sessions to the response.
export function createClient(req, res, { url, key, secure }) {
  return createServerClient(url, key, {
    cookieOptions: { httpOnly: true, sameSite: 'lax', secure, path: '/' },
    cookies: {
      getAll: () => parseCookieHeader(req.headers.cookie ?? ''),
      setAll(cookiesToSet, headers) {
        for (const { name, value, options } of cookiesToSet) {
          res.append('Set-Cookie', serializeCookieHeader(name, value, options));
        }
        res.set(headers);
      },
    },
  });
}
