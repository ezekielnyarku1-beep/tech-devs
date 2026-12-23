import express from 'express';
import { limitWrites, sendDbError, text } from './http.js';
import { TOKENS_EXPIRED_MS } from './video.js';

// Mount after requireUser. `video` is undefined when LiveKit isn't configured.
export function createModerationRouter(events, video) {
  const router = express.Router();
  const limit = limitWrites();

  const isId = (value) => /^\d{1,15}$/.test(value);
  const notFound = (res) => res.status(404).json({ error: 'Not found.' });

  // Cuts the live connections of someone the database has just removed. Returns false if video failed.
  async function disconnect(serverId, userId, streams) {
    events.removeMember(serverId, userId);
    if (!video) return true;
    const removedAt = Date.now();
    const sweep = async () => {
      const results = await Promise.allSettled(
        streams.map((stream) =>
          stream.hosted ? video.close(stream.stream_id) : video.removeViewer(stream.stream_id, userId, removedAt),
        ),
      );
      const failures = results.filter(({ status }) => status === 'rejected');
      for (const { reason } of failures) console.error('LiveKit error:', reason);
      return !failures.length;
    };
    // A token they already held still works until it expires, so look again after that.
    if (streams.length) setTimeout(sweep, TOKENS_EXPIRED_MS).unref();
    return sweep();
  }

  const sendRemoved = (res, videoOk) =>
    res.json(
      videoOk ? {} : { warning: 'They’re removed, but the live video service didn’t respond. They may still see a stream for a few minutes.' },
    );

  router.get('/servers/:id/members', async (req, res) => {
    const [server, members, bans] = await Promise.all([
      req.supabase.from('servers').select('owner_id').eq('id', req.params.id).maybeSingle(),
      req.supabase
        .from('members')
        .select('user_id, is_moderator, profile:profiles!members_user_id_fkey(name)')
        .eq('server_id', req.params.id),
      // Row level security returns none unless the reader is a moderator.
      req.supabase.from('bans').select('user_id, profile:profiles!bans_user_id_fkey(name)').eq('server_id', req.params.id),
    ]);
    const error = server.error ?? members.error ?? bans.error;
    if (error) return sendDbError(res, error);
    if (!server.data) return notFound(res);
    const order = ['owner', 'moderator', 'member'];
    res.json({
      members: members.data
        .map((row) => ({
          id: row.user_id,
          name: row.profile.name,
          role: row.user_id === server.data.owner_id ? 'owner' : row.is_moderator ? 'moderator' : 'member',
        }))
        .sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role) || a.name.localeCompare(b.name)),
      banned: bans.data.map((row) => ({ id: row.user_id, name: row.profile.name })),
    });
  });

  router.post('/servers/:id/members/:userId/moderator', limit, async (req, res) => {
    const { data, error } = await req.supabase.rpc('set_moderator', {
      target_server: req.params.id,
      target_user: req.params.userId,
      moderator: req.body?.moderator === true,
    });
    if (error) return sendDbError(res, error);
    if (!data) return notFound(res);
    events.accessChanged({ userId: req.params.userId });
    res.json({});
  });

  router.post('/servers/:id/members/:userId/remove', limit, async (req, res) => {
    const { id, userId } = req.params;
    const { data, error } = await req.supabase.rpc('remove_member', {
      target_server: id,
      target_user: userId,
      ban: req.body?.ban === true,
    });
    if (error) return sendDbError(res, error);
    sendRemoved(res, await disconnect(id, userId, data));
  });

  router.post('/servers/:id/bans/:userId/lift', limit, async (req, res) => {
    const { data, error } = await req.supabase
      .from('bans')
      .delete()
      .eq('server_id', req.params.id)
      .eq('user_id', req.params.userId)
      .select('user_id');
    if (error) return sendDbError(res, error);
    if (!data.length) return notFound(res);
    res.json({});
  });

  router.post('/messages/:id/delete', limit, async (req, res) => {
    if (!isId(req.params.id)) return notFound(res);
    const { data, error } = await req.supabase.from('messages').delete().eq('id', req.params.id).select('id, channel_id');
    if (error) return sendDbError(res, error);
    if (!data.length) return res.status(404).json({ error: 'That message is already gone, or you can’t delete it.' });
    events.deleted(data[0].channel_id, data[0].id);
    res.json({});
  });

  const report = (fn, param, valid) => async (req, res) => {
    if (!valid(req.params.id)) return notFound(res);
    const reason = text(req.body?.reason);
    if (!reason || reason.length > 500) {
      return res.status(400).json({ fields: { reason: 'Say what’s wrong in 1 to 500 characters.' } });
    }
    const { data, error } = await req.supabase.rpc(fn, { [param]: req.params.id, report_reason: reason });
    if (error) return sendDbError(res, error);
    if (!data) return notFound(res);
    res.status(201).json({});
  };
  router.post('/messages/:id/report', limit, report('report_message', 'target_message', isId));
  router.post('/streams/:id/report', limit, report('report_stream', 'target_stream', () => true));

  // Open reports, oldest first. Row level security returns none unless the reader is a moderator.
  router.get('/servers/:id/reports', async (req, res) => {
    const { data, error } = await req.supabase
      .from('reports')
      .select('id, reason, content, subject_id, subject_name, message_id, stream_id, created_at, reporter:profiles!reports_reporter_id_fkey(name), stream:streams!reports_stream_id_fkey(ended_at)')
      .eq('server_id', req.params.id)
      .is('resolved_at', null)
      .order('id')
      .limit(100);
    if (error) return sendDbError(res, error);
    res.json({
      reports: data.map((row) => ({
        id: row.id,
        reason: row.reason,
        content: row.content,
        subjectId: row.subject_id,
        subject: row.subject_name,
        reporter: row.reporter?.name ?? 'Former member',
        createdAt: row.created_at,
        messageId: row.message_id,
        streamId: row.stream && !row.stream.ended_at ? row.stream_id : null,
      })),
    });
  });

  router.post('/servers/:id/reports/:reportId/resolve', limit, async (req, res) => {
    if (!isId(req.params.reportId)) return notFound(res);
    const { data, error } = await req.supabase
      .from('reports')
      .update({ resolved_at: new Date().toISOString() })
      .eq('id', req.params.reportId)
      .eq('server_id', req.params.id)
      .select('id');
    if (error) return sendDbError(res, error);
    if (!data.length) return notFound(res);
    res.json({});
  });

  return router;
}
