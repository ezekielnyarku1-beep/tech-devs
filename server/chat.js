import express from 'express';
import { limitWrites, sendDbError, text } from './http.js';

const PAGE = 50;
const MESSAGE = 'id, channel_id, body, created_at, author:profiles(name)';

const publicMessage = (row) => ({
  id: row.id,
  body: row.body,
  createdAt: row.created_at,
  author: row.author?.name ?? 'Former member',
});

// Mount after requireUser.
export function createChatRouter() {
  const router = express.Router();
  const limit = limitWrites();

  // Open event streams by channel id. Held in this process, so run a single API instance.
  const streams = new Map();

  router.get('/servers', async (req, res) => {
    const { data, error } = await req.supabase
      .from('servers')
      .select('id, name, owner_id, invite_code, channels(id, name)')
      .order('created_at')
      .order('created_at', { referencedTable: 'channels' });
    if (error) return sendDbError(res, error);
    res.json({
      servers: data.map((server) => ({
        id: server.id,
        name: server.name,
        inviteCode: server.invite_code,
        isOwner: server.owner_id === req.userId,
        channels: server.channels,
      })),
    });
  });

  router.post('/servers', limit, async (req, res) => {
    const name = text(req.body?.name);
    if (!name || name.length > 60) {
      return res.status(400).json({ fields: { name: 'Enter a name of 1 to 60 characters.' } });
    }
    const { data, error } = await req.supabase.rpc('create_server', { server_name: name });
    if (error) return sendDbError(res, error);
    res.status(201).json({ channelId: data });
  });

  router.post('/servers/join', limit, async (req, res) => {
    const { data, error } = await req.supabase.rpc('join_server', { code: text(req.body?.code) });
    if (error) return sendDbError(res, error);
    if (!data) return res.status(404).json({ error: 'That invite link doesn’t work. Ask for a new one.' });
    res.json({ channelId: data });
  });

  router.post('/servers/:id/channels', limit, async (req, res) => {
    const name = text(req.body?.name).toLowerCase().replace(/\s+/g, '-');
    if (!name || name.length > 40) {
      return res.status(400).json({ fields: { name: 'Enter a name of 1 to 40 characters.' } });
    }
    const { data, error } = await req.supabase
      .from('channels')
      .insert({ server_id: req.params.id, name })
      .select('id')
      .single();
    if (error) return sendDbError(res, error);
    res.status(201).json({ channelId: data.id });
  });

  // Newest page first in the query, oldest first in the response.
  router.get('/channels/:id/messages', async (req, res) => {
    let query = req.supabase.from('messages').select(MESSAGE).eq('channel_id', req.params.id);
    if (req.query.before !== undefined) {
      const before = Number(req.query.before);
      if (!Number.isSafeInteger(before)) return res.status(400).json({ error: 'The request was not valid.' });
      query = query.lt('id', before);
    }
    const { data, error } = await query.order('id', { ascending: false }).limit(PAGE + 1);
    if (error) return sendDbError(res, error);
    res.json({
      messages: data.slice(0, PAGE).reverse().map(publicMessage),
      hasOlder: data.length > PAGE,
    });
  });

  router.post('/channels/:id/messages', limit, async (req, res) => {
    const body = text(req.body?.body);
    if (!body || body.length > 2000) {
      return res.status(400).json({ error: 'Write a message of 1 to 2000 characters.' });
    }
    const { data, error } = await req.supabase
      .from('messages')
      .insert({ channel_id: req.params.id, body })
      .select(MESSAGE)
      .single();
    if (error) return sendDbError(res, error);
    const message = publicMessage(data);
    for (const stream of streams.get(data.channel_id) ?? []) {
      stream.write(`data: ${JSON.stringify(message)}\n\n`);
    }
    res.status(201).json({ message });
  });

  // Server-sent events: each new message in the channel.
  router.get('/channels/:id/events', async (req, res) => {
    const { data: channel, error } = await req.supabase
      .from('channels')
      .select('id')
      .eq('id', req.params.id)
      .maybeSingle();
    if (error) return sendDbError(res, error);
    if (!channel) return res.status(404).json({ error: 'Not found.' });
    if (res.destroyed) return;

    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
    res.write(': connected\n\n');
    const listeners = streams.get(channel.id) ?? new Set();
    streams.set(channel.id, listeners.add(res));
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 25_000);
    res.on('close', () => {
      clearInterval(heartbeat);
      listeners.delete(res);
      if (!listeners.size && streams.get(channel.id) === listeners) streams.delete(channel.id);
    });
  });

  return router;
}
