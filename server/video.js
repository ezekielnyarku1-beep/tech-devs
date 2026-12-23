import { randomUUID } from 'node:crypto';
import { AccessToken, RoomServiceClient, TrackSource } from 'livekit-server-sdk';

const { CAMERA, MICROPHONE, SCREEN_SHARE, SCREEN_SHARE_AUDIO } = TrackSource;

// Tokens last a minute. LiveKit allows some clock drift, so wait longer before relying on expiry.
export const TOKENS_EXPIRED_MS = 150_000;

// Viewer identities hold the user id and when the token was issued. A host's is the bare user id.
export const viewerIdentity = (userId) => `${userId}:${Date.now()}:${randomUUID()}`;

// The room or person may already be gone.
const ignoreMissing = (request) =>
  request.catch((error) => {
    if (error.status !== 404) throw error;
  });

// Live video through LiveKit. Each stream has its own room, named after the stream id.
export function createVideo({
  url,
  apiKey,
  apiSecret,
  rooms = new RoomServiceClient(url.replace(/^ws/, 'http'), apiKey, apiSecret, { requestTimeout: 5 }),
}) {
  return {
    // What a browser needs to join. The token only has to last until it connects.
    async access({ streamId, identity, name, hosting }) {
      const token = new AccessToken(apiKey, apiSecret, { identity, name, ttl: '1m' });
      token.addGrant({
        room: streamId,
        roomJoin: true,
        canPublish: hosting,
        canPublishSources: hosting ? [CAMERA, MICROPHONE, SCREEN_SHARE, SCREEN_SHARE_AUDIO] : undefined,
        canPublishData: false,
        canSubscribe: !hosting,
      });
      return { url, token: await token.toJwt() };
    },

    // The given streams whose host is sending video or sound. Only hosts can publish.
    async onAir(streamIds) {
      const found = await rooms.listRooms(streamIds);
      return new Set(found.filter((room) => room.numPublishers > 0).map((room) => room.name));
    },

    // Disconnects everyone.
    close: (streamId) => ignoreMissing(rooms.deleteRoom(streamId)),

    // Disconnects someone watching on a token issued by the given time.
    async removeViewer(streamId, userId, issuedBy) {
      const people = (await ignoreMissing(rooms.listParticipants(streamId))) ?? [];
      const theirs = people.filter(({ identity }) => {
        const [id, issuedAt] = identity.split(':');
        return id === userId && Number(issuedAt) <= issuedBy;
      });
      await Promise.all(theirs.map(({ identity }) => ignoreMissing(rooms.removeParticipant(streamId, identity))));
    },
  };
}
