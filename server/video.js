import { AccessToken, RoomServiceClient, TrackSource } from 'livekit-server-sdk';

const { CAMERA, MICROPHONE, SCREEN_SHARE, SCREEN_SHARE_AUDIO } = TrackSource;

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
      const token = new AccessToken(apiKey, apiSecret, { identity, name, ttl: '5m' });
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
    async close(streamId) {
      try {
        await rooms.deleteRoom(streamId);
      } catch (error) {
        if (error.status !== 404) throw error;
      }
    },
  };
}
