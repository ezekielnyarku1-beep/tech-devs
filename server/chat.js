import express from 'express';
import { limitWrites, sendDbError, text } from './http.js';

const PAGE = 50;
const MESSAGE = 'id, channel_id, body, created_at, author_id, author:profiles!messages_author_id_fkey(name)';

const publicMessage = (row) => ({
  id: row.id,
  body: row.body,
  createdAt: row.created_at,
  authorId: row.author_id,
  author: row.author?.name ?? 'Former member',
});

// Mount after requireUser. `video` is undefined when LiveKit isn't configured.
export function createChatRouter(events, video) {
  const router = express.Router();
  const limit = limitWrites();

  router.get('/servers', async (req, res) => {
    const { data, error } = await req.supabase
      .from('servers')
      .select('id, name, owner_id, invite_code, channels(id, name), members(is_moderator)')
      .eq('members.user_id', req.userId)
      .order('created_at')
      .order('created_at', { referencedTable: 'channels' });
    if (error) return sendDbError(res, error);
    res.json({
      userId: req.userId,
      servers: data.map((server) => ({
        id: server.id,
        name: server.name,
        inviteCode: server.invite_code,
        isOwner: server.owner_id === req.userId,
        canModerate: server.owner_id === req.userId || server.members.some((member) => member.is_moderator),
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

  router.post('/servers/:id/leave', limit, async (req, res) => {
    const { data: endedStreams, error } = await req.supabase.rpc('leave_server', { target: req.params.id });
    if (error) return sendDbError(res, error);
    if (!endedStreams) return res.status(404).json({ error: 'Not found.' });
    events.removeMember(req.params.id, req.userId);
    // The streams are already unlisted, so a LiveKit failure doesn't undo leaving.
    await Promise.all(
      endedStreams.map((id) => video?.close(id).catch((failure) => console.error('LiveKit error:', failure))),
    );
    res.json({ left: true });
  });

  router.post('/servers/:id/reset-invite', limit, async (req, res) => {
    const { data: inviteCode, error } = await req.supabase.rpc('reset_invite', { target: req.params.id });
    if (error) return sendDbError(res, error);
    if (!inviteCode) return res.status(403).json({ error: 'You don’t have permission to do that.' });
    events.accessChanged({ serverId: req.params.id });
    res.json({ inviteCode });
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
    events.message(data.channel_id, message);
    res.status(201).json({ message });
  });

  // Server-sent events: new and deleted messages in the channel, and changes to what the reader can access.
  router.get('/channels/:id/events', async (req, res) => {
    let access;
    let removals;
    do {
      removals = events.removals;
      access = await req.supabase.from('channels').select('id, server_id').eq('id', req.params.id).maybeSingle();
    } while (removals !== events.removals);
    if (access.error) return sendDbError(res, access.error);
    if (!access.data) return res.status(404).json({ error: 'Not found.' });
    if (res.destroyed) return;
    events.open(res, { userId: req.userId, serverId: access.data.server_id, channelId: access.data.id });
  });

  return router;
}
