// Open server-sent event streams. Held in this process, so run a single API instance.
export function createEvents() {
  const listeners = new Set(); // { res, userId, serverId, channelId }
  let removals = 0;

  const write = (match, text) => {
    for (const listener of listeners) if (match(listener)) listener.res.write(text);
  };

  return {
    // Changes whenever someone is removed, so an access check that was under way can be repeated.
    get removals() {
      return removals;
    },

    open(res, who) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
      res.write(': connected\n\n');
      const listener = { res, ...who };
      listeners.add(listener);
      const heartbeat = setInterval(() => res.write(': ping\n\n'), 25_000);
      res.on('close', () => {
        clearInterval(heartbeat);
        listeners.delete(listener);
      });
    },

    message(channelId, message) {
      write((to) => to.channelId === channelId, `data: ${JSON.stringify(message)}\n\n`);
    },

    deleted(channelId, messageId) {
      write((to) => to.channelId === channelId, `event: deleted\ndata: ${messageId}\n\n`);
    },

    // Tells browsers to reload what they can see: one person everywhere, or everyone in a server.
    accessChanged({ userId, serverId }) {
      write((to) => (userId ? to.userId === userId : to.serverId === serverId), 'event: access\ndata: {}\n\n');
    },

    removeMember(serverId, userId) {
      removals++;
      this.accessChanged({ userId });
      for (const to of listeners) if (to.serverId === serverId && to.userId === userId) to.res.end();
    },
  };
}
