import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import Conversation from './Conversation.jsx';
import GoLiveForm from './GoLiveForm.jsx';
import LiveList from './LiveList.jsx';
import MembersPanel from './MembersPanel.jsx';
import Modal from './Modal.jsx';
import NameForm from './NameForm.jsx';
import Table from './Table.jsx';

// The video library is large, so it loads only when someone hosts or watches.
const Stage = lazy(() => import('./Stage.jsx'));

export default function Chat({ user, hash, invite, onInviteDone, error, onSignOut }) {
  const [servers, setServers] = useState(undefined);
  const [failure, setFailure] = useState('');
  const [creating, setCreating] = useState(null); // 'server', 'channel' or 'stream'
  const [stage, setStage] = useState(null); // { stream, access, source?, serverId } while hosting or watching
  const [userId, setUserId] = useState(null);
  const [showMembers, setShowMembers] = useState(false);
  const [copied, setCopied] = useState('');
  const dialog = useRef(null);

  const load = async () => {
    const data = await api('/servers');
    setUserId(data.userId);
    setServers(data.servers);
    // Kicked or banned while hosting or watching there.
    setStage((current) => (current && !data.servers.some(({ id }) => id === current.serverId) ? null : current));
  };

  useEffect(() => {
    load().catch((problem) => setFailure(problem.error));
  }, []);

  useEffect(() => {
    if (creating) dialog.current?.showModal();
  }, [creating]);

  async function open(channelId) {
    await load();
    setCreating(null);
    window.location.hash = `#channel/${channelId}`;
  }

  async function join() {
    setFailure('');
    try {
      const { channelId } = await api('/servers/join', { code: invite });
      await open(channelId);
      onInviteDone();
    } catch (problem) {
      setFailure(problem.error);
    }
  }

  const problem = failure || error;
  const alert = problem && <p className="alert" role="alert">{problem}</p>;
  const signOut = <button className="quiet" onClick={onSignOut}>Sign out</button>;

  if (invite || !servers?.length) {
    return (
      <div className="page">
        <div className="scene">
          <Table name={user.name} />
        </div>
        <main>
          <div className="panel">
            {alert}
            {invite ? (
              <>
                <h1>You’re invited.</h1>
                <button onClick={join}>Join the server</button>
                <button className="quiet" onClick={onInviteDone}>Not now</button>
              </>
            ) : servers ? (
              <>
                <NameForm title="Start your server." label="Server name" action="Create server" path="/servers" maxLength={60} onDone={open} />
                <p>Joining a friend instead? Open the invite link they sent you.</p>
              </>
            ) : (
              !failure && <p role="status">Loading…</p>
            )}
            {signOut}
          </div>
        </main>
      </div>
    );
  }

  const channelId = hash.match(/^#channel\/(.+)$/)?.[1];
  const server = servers.find(({ channels }) => channels.some(({ id }) => id === channelId)) ?? servers[0];
  const channel = server.channels.find(({ id }) => id === channelId) ?? server.channels[0];

  async function copyInvite() {
    const link = `${window.location.origin}/#invite/${server.inviteCode}`;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(server.id);
    } catch {
      window.prompt('Copy this invite link:', link);
    }
  }

  async function resetInvite() {
    if (!window.confirm(`Reset the invite link for ${server.name}? The old link will stop working.`)) return;
    setFailure('');
    try {
      await api(`/servers/${server.id}/reset-invite`, {});
      setCopied('');
      await load();
    } catch (problem) {
      setFailure(problem.error);
    }
  }

  async function leave() {
    if (!window.confirm(`Leave ${server.name}? You’ll need an invite link to come back.`)) return;
    setFailure('');
    try {
      await api(`/servers/${server.id}/leave`, {});
      setStage((current) => (current?.serverId === server.id ? null : current));
      await load();
    } catch (problem) {
      setFailure(problem.error);
    }
  }

  const openStage = (live) => setStage({ ...live, serverId: server.id });
  const hosting = stage?.stream.isHost;

  return (
    <div className={stage ? 'chat with-stage' : 'chat'}>
      <nav className="rail" aria-label="Servers">
        {servers.map(({ id, name, channels }) => (
          <a key={id} href={`#channel/${channels[0].id}`} title={name} aria-label={name} aria-current={id === server.id || undefined}>
            {[...name][0].toUpperCase()}
          </a>
        ))}
        <button aria-label="Create a server" title="Create a server" onClick={() => setCreating('server')}>+</button>
      </nav>
      <div className="sidebar">
        <h2>{server.name}</h2>
        <button onClick={copyInvite}>{copied === server.id ? 'Link copied' : 'Copy invite link'}</button>
        {server.isOwner && <button className="quiet" onClick={resetInvite}>Reset invite link</button>}
        {!hosting && (
          <LiveList key={server.id} server={server} activeId={stage?.stream.id} onWatch={openStage} onGoLive={() => setCreating('stream')} />
        )}
        <nav aria-label="Channels">
          {server.channels.map(({ id, name }) => (
            <a key={id} href={`#channel/${id}`} aria-current={id === channel.id ? 'page' : undefined}>#{name}</a>
          ))}
        </nav>
        {server.isOwner && <button className="quiet" onClick={() => setCreating('channel')}>Add channel</button>}
        <button className="quiet" onClick={() => setShowMembers(true)}>{server.canModerate ? 'Members and reports' : 'Members'}</button>
        {!server.isOwner && <button className="quiet" onClick={leave}>Leave server</button>}
        <div className="account">
          {alert}
          <p>{user.name}</p>
          {signOut}
        </div>
      </div>
      {stage && (
        <Suspense fallback={<p className="stage" role="status">Loading video…</p>}>
          <Stage key={stage.stream.id} {...stage} canModerate={servers.find(({ id }) => id === stage.serverId)?.canModerate} onClose={() => setStage(null)} />
        </Suspense>
      )}
      <Conversation key={channel.id} channel={channel} userId={userId} canModerate={server.canModerate} onAccessChange={() => load().catch(() => {})} />
      {showMembers && (
        <Modal label="Members" onClose={() => setShowMembers(false)}>
          <MembersPanel key={`${server.id} ${server.canModerate}`} server={server} userId={userId} onClose={() => setShowMembers(false)} />
        </Modal>
      )}
      {creating && (
        <dialog ref={dialog} onClose={() => setCreating(null)} aria-label={creating === 'stream' ? 'Go live' : `Create a ${creating}`}>
          {creating === 'stream' ? (
            <GoLiveForm
              server={server}
              onLive={(live) => {
                openStage(live);
                setCreating(null);
              }}
              onCancel={() => setCreating(null)}
            />
          ) : (
            <NameForm
              {...(creating === 'server'
                ? { title: 'New server', label: 'Server name', action: 'Create server', path: '/servers', maxLength: 60 }
                : { title: 'New channel', label: 'Channel name', action: 'Create channel', path: `/servers/${server.id}/channels`, maxLength: 40 })}
              onDone={open}
              onCancel={() => setCreating(null)}
            />
          )}
        </dialog>
      )}
    </div>
  );
}
