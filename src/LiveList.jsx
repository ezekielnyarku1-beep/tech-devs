import { useEffect, useState } from 'react';
import { api } from './api.js';

const REFRESH_MS = 10_000;

// Who is live in a server. Render with key={server.id}.
export default function LiveList({ server, activeId, onWatch, onGoLive }) {
  const [streams, setStreams] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    let stopped = false;
    const refresh = () =>
      api(`/servers/${server.id}/streams`).then(
        (data) => !stopped && setStreams(data.streams),
        () => {}, // Keep the last list; the next refresh tries again.
      );
    refresh();
    const timer = setInterval(() => document.hidden || refresh(), REFRESH_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [server.id, activeId]);

  async function watch(stream) {
    setError('');
    try {
      const { access } = await api(`/streams/${stream.id}/watch`, {});
      onWatch({ stream, access });
    } catch (failure) {
      setError(failure.error);
    }
  }

  return (
    <section className="live" aria-label="Live now">
      {streams
        .filter(({ id, isHost }) => id !== activeId && !isHost)
        .map((stream) => (
          <button key={stream.id} onClick={() => watch(stream)}>
            <strong>Live</strong> {stream.host}: {stream.title}
          </button>
        ))}
      {error && <p className="alert" role="alert">{error}</p>}
      <button onClick={onGoLive}>Go live</button>
    </section>
  );
}
