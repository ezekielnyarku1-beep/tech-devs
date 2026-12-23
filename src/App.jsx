import { useEffect, useState } from 'react';
import { api } from './api.js';
import AuthForm from './AuthForm.jsx';
import Chat from './Chat.jsx';
import Table from './Table.jsx';

// The server redirects to these hashes after a confirmation link is opened.
const NOTICES = {
  '#confirmed': 'Your email is confirmed. Sign in to continue.',
  '#link-expired': 'That link has expired or was already used. Try signing in, or create your account again to get a new link.',
};

// Kept in storage so an invite survives signing up and confirming the email.
function readInvite() {
  const code = window.location.hash.match(/^#invite\/([\w-]+)$/)?.[1];
  if (code) localStorage.setItem('invite', code);
  return localStorage.getItem('invite');
}

export default function App() {
  const [user, setUser] = useState(undefined);
  const [hash, setHash] = useState(window.location.hash);
  const [invite, setInvite] = useState(readInvite);
  const [error, setError] = useState('');

  useEffect(() => {
    const onHashChange = () => {
      setHash(window.location.hash);
      setInvite(readInvite());
    };
    window.addEventListener('hashchange', onHashChange);
    api('/me').then(
      (data) => setUser(data.user),
      (failure) => {
        setError(failure.error);
        setUser(null);
      },
    );
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const mode = hash === '#sign-up' ? 'sign-up' : 'sign-in';

  async function signOut() {
    setError('');
    try {
      await api('/sign-out', {});
      window.location.hash = '#sign-in';
      setUser(null);
    } catch (failure) {
      setError(failure.error);
    }
  }

  function clearInvite() {
    localStorage.removeItem('invite');
    setInvite(null);
    if (window.location.hash.startsWith('#invite/')) window.location.hash = '';
  }

  if (user) {
    return <Chat user={user} hash={hash} invite={invite} onInviteDone={clearInvite} error={error} onSignOut={signOut} />;
  }

  return (
    <div className="page">
      <div className="scene">
        <Table />
      </div>
      <main>
        {user === undefined ? (
          <p role="status">Loading…</p>
        ) : (
          <AuthForm
            key={mode}
            mode={mode}
            initialError={error}
            notice={NOTICES[hash] ?? (invite ? 'You have an invite. Sign in or create an account to join.' : undefined)}
            onSignedIn={(signedIn) => {
              setError('');
              setUser(signedIn);
            }}
          />
        )}
      </main>
    </div>
  );
}
