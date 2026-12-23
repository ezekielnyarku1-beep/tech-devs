import { useEffect, useState } from 'react';
import {
  LiveKitRoom,
  RoomAudioRenderer,
  StartAudio,
  TrackToggle,
  VideoTrack,
  useConnectionState,
  useRemoteParticipants,
  useTracks,
} from '@livekit/components-react';
import { ConnectionState, Track } from 'livekit-client';
import { api } from './api.js';
import ReportButton from './ReportButton.jsx';

// The live video, for its host or a viewer. Render with key={stream.id}.
export default function Stage({ stream, access, source, canModerate, onClose }) {
  const [disconnected, setDisconnected] = useState(false);
  const [error, setError] = useState('');
  const { isHost } = stream;

  async function close() {
    // Leaving the room ends the video even if this request fails.
    if (isHost) await api(`/streams/${stream.id}/end`, {}).catch(() => {});
    onClose();
  }

  async function endForEveryone() {
    if (!window.confirm(`End ${stream.host}’s stream for everyone?`)) return;
    try {
      await api(`/streams/${stream.id}/end`, {});
      onClose();
    } catch (failure) {
      setError(failure.error);
    }
  }

  const deviceError = () =>
    setError('Your camera, microphone or screen wasn’t shared. Allow it in your browser, then use the buttons below.');

  return (
    <LiveKitRoom
      className="stage"
      serverUrl={access.url}
      token={access.token}
      audio={isHost}
      video={isHost && source === 'camera'}
      screen={isHost && source === 'screen'}
      onDisconnected={() => setDisconnected(true)}
      onMediaDeviceFailure={deviceError}
      onError={(failure) =>
        failure.name === 'NotAllowedError' ? deviceError() : setError('Can’t connect to the live video. Close it, then try again.')
      }
    >
      <header>
        <h2>{stream.title}</h2>
        <p>{isHost ? 'You’re hosting' : `Hosted by ${stream.host}`}</p>
      </header>
      <Picture isHost={isHost} disconnected={disconnected} />
      {error && <p className="alert" role="alert">{error}</p>}
      <div className="controls">
        {isHost ? (
          !disconnected && (
            <>
              <TrackToggle className="quiet" source={Track.Source.Microphone} showIcon={false} onDeviceError={deviceError}>Microphone</TrackToggle>
              <TrackToggle className="quiet" source={Track.Source.Camera} showIcon={false} onDeviceError={deviceError}>Camera</TrackToggle>
              <TrackToggle className="quiet" source={Track.Source.ScreenShare} showIcon={false} captureOptions={{ audio: true }} onDeviceError={deviceError}>Screen</TrackToggle>
            </>
          )
        ) : (
          <>
            <RoomAudioRenderer />
            <StartAudio label="Turn on sound" />
            <ReportButton path={`/streams/${stream.id}/report`} what="stream" />
            {canModerate && <button className="quiet" onClick={endForEveryone}>End for everyone</button>}
          </>
        )}
        <button onClick={close}>{isHost ? 'End stream' : 'Stop watching'}</button>
      </div>
    </LiveKitRoom>
  );
}

function Picture({ isHost, disconnected }) {
  const connection = useConnectionState();
  // Viewer identities contain a colon; the host's is a bare user id.
  const hostHere = useRemoteParticipants().some(({ identity }) => !identity.includes(':'));
  const [hostSeen, setHostSeen] = useState(false);
  const tracks = useTracks([Track.Source.ScreenShare, Track.Source.Camera]).filter(({ publication }) => !publication.isMuted);
  const screen = tracks.find(({ source }) => source === Track.Source.ScreenShare);
  const camera = tracks.find(({ source }) => source === Track.Source.Camera);

  useEffect(() => {
    if (hostHere) setHostSeen(true);
  }, [hostHere]);

  let status = '';
  if (disconnected || (!isHost && hostSeen && !hostHere && connection === ConnectionState.Connected)) status = 'The stream has ended.';
  else if (connection === ConnectionState.Reconnecting) status = 'Connection lost. Reconnecting…';
  else if (connection !== ConnectionState.Connected) status = 'Connecting…';
  else if (!isHost && !hostHere) status = 'Waiting for the host…';
  else if (!screen && !camera) status = 'No video right now.';

  return (
    <div className="picture">
      {status ? (
        <p role="status">{status}</p>
      ) : (
        <>
          <VideoTrack trackRef={screen ?? camera} />
          {screen && camera && <VideoTrack className="inset" trackRef={camera} />}
        </>
      )}
    </div>
  );
}
