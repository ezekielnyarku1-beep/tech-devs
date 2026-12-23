import express from 'express';
import { limitWrites, sendDbError, text } from './http.js';
import { viewerIdentity } from './video.js';

// How long a new stream stays listed before the host's camera or screen is connected.
const STARTING_MS = 60_000;

// Mount after requireUser. `video` is undefined when LiveKit isn't configured.
export function createStreamsRouter(video) {
  const router = express.Router();
  const limit = limitWrites();

  const sendVideoError = (res, error) => {
    console.error('LiveKit error:', error);
    return res.status(502).json({ error: 'The live video service hit a problem. Try again.' });
  };

  const requireVideo = (req, res, next) =>
    video ? next() : res.status(503).json({ error: 'Live video isn’t set up on this site yet.' });

  // Ends the given stream, or else all of the user's own, and disconnects the viewers. Row level
  // security limits a given stream to its host and the server's moderators. Returns { ended } or { error }.
  async function endStreams(req, id) {
    let query = req.supabase
      .from('streams')
      .update({ ended_at: new Date().toISOString() })
      .is('ended_at', null);
    query = id ? query.eq('id', id) : query.eq('host_id', req.userId);
    const { data, error } = await query.select('id');
    if (error) return { error };
    // The stream is already unlisted. If LiveKit fails here, viewers still drop off when the host leaves.
    await Promise.all(
      data.map((stream) => video.close(stream.id).catch((failure) => console.error('LiveKit error:', failure))),
    );
    return { ended: data.length };
  }

  router.get('/servers/:id/streams', async (req, res) => {
    if (!video) return res.json({ streams: [] });
    const { data, error } = await req.supabase
      .from('streams')
      .select('id, title, host_id, started_at, host:profiles!streams_host_id_fkey(name)')
      .eq('server_id', req.params.id)
      .is('ended_at', null)
      .order('started_at');
    if (error) return sendDbError(res, error);
    if (!data.length) return res.json({ streams: [] });
    let onAir;
    try {
      onAir = await video.onAir(data.map(({ id }) => id));
    } catch (failure) {
      return sendVideoError(res, failure);
    }
    res.json({
      streams: data
        .filter((row) => onAir.has(row.id) || Date.now() - Date.parse(row.started_at) < STARTING_MS)
        .map((row) => ({
          id: row.id,
          title: row.title,
          host: row.host?.name ?? 'Former member',
          isHost: row.host_id === req.userId,
        })),
    });
  });

  router.post('/servers/:id/streams', requireVideo, limit, async (req, res) => {
    const title = text(req.body?.title);
    if (!title || title.length > 100) {
      return res.status(400).json({ fields: { title: 'Enter a title of 1 to 100 characters.' } });
    }
    // One live stream per person: going live again replaces the last one.
    const previous = await endStreams(req);
    if (previous.error) return sendDbError(res, previous.error);
    const { data, error } = await req.supabase
      .from('streams')
      .insert({ server_id: req.params.id, title })
      .select('id, title, host:profiles!streams_host_id_fkey(name)')
      .single();
    if (error?.code === '23505') return res.status(409).json({ error: 'You’re already going live. Try again.' });
    if (error) return sendDbError(res, error);
    const host = data.host.name;
    res.status(201).json({
      stream: { id: data.id, title: data.title, host, isHost: true },
      access: await video.access({ streamId: data.id, identity: req.userId, name: host, hosting: true }),
    });
  });

  router.post('/streams/:id/watch', requireVideo, limit, async (req, res) => {
    const { data, error } = await req.supabase
      .from('streams')
      .select('id')
      .eq('id', req.params.id)
      .is('ended_at', null)
      .maybeSingle();
    if (error) return sendDbError(res, error);
    if (!data) return res.status(404).json({ error: 'This stream has ended.' });
    // Unique per tab: LiveKit disconnects an identity that joins twice.
    const identity = viewerIdentity(req.userId);
    res.json({ access: await video.access({ streamId: data.id, identity, hosting: false }) });
  });

  router.post('/streams/:id/end', requireVideo, limit, async (req, res) => {
    const { ended, error } = await endStreams(req, req.params.id);
    if (error) return sendDbError(res, error);
    if (!ended) return res.status(404).json({ error: 'This stream has ended.' });
    res.json({ ended: true });
  });

  return router;
}
