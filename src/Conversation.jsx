import { useEffect, useState } from 'react';
import { api } from './api.js';

const time = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

const append = (messages, message) =>
  messages.some(({ id }) => id === message.id) ? messages : [...messages, message];

// One channel. Render with key={channel.id} so each channel starts fresh.
export default function Conversation({ channel }) {
  const [messages, setMessages] = useState([]);
  const [hasOlder, setHasOlder] = useState(false);
  const [status, setStatus] = useState('Loading messages…');
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const path = `/channels/${channel.id}`;

  useEffect(() => {
    let source;
    let retry;
    let stopped = false;

    function connect() {
      source = new EventSource(`/api${path}/events`);
      source.onmessage = ({ data }) => setMessages((current) => append(current, JSON.parse(data)));
      // Load history only once listening, so nothing sent in between is missed.
      source.onopen = async () => {
        try {
          const page = await api(`${path}/messages`);
          if (stopped) return;
          const last = page.messages.at(-1)?.id ?? 0;
          setMessages((current) => [...page.messages, ...current.filter(({ id }) => id > last)]);
          setHasOlder(page.hasOlder);
          setStatus('');
        } catch (failure) {
          if (!stopped) setStatus(failure.error);
        }
      };
      source.onerror = () => {
        setStatus('Connection lost. Reconnecting…');
        // The browser retries dropped connections itself, but gives up on error responses.
        if (source.readyState === EventSource.CLOSED) retry = setTimeout(connect, 5000);
      };
    }

    connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      source.close();
    };
  }, [path]);

  async function loadOlder() {
    setError('');
    try {
      const page = await api(`${path}/messages?before=${messages[0].id}`);
      setMessages((current) => [...page.messages.filter(({ id }) => id < current[0].id), ...current]);
      setHasOlder(page.hasOlder);
    } catch (failure) {
      setError(failure.error);
    }
  }

  async function send(event) {
    event.preventDefault();
    if (!draft.trim() || sending) return;
    setSending(true);
    setError('');
    try {
      const { message } = await api(`${path}/messages`, { body: draft });
      setMessages((current) => append(current, message));
      setDraft('');
    } catch (failure) {
      setError(failure.error);
    }
    setSending(false);
  }

  function onKeyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.currentTarget.form.requestSubmit();
    }
  }

  return (
    <section className="conversation" aria-label={`Channel ${channel.name}`}>
      <h1>#{channel.name}</h1>
      <div className="history" tabIndex={0}>
        <div>
          {hasOlder && <button className="quiet" onClick={loadOlder}>Load older messages</button>}
          {!status && !messages.length && <p>No messages yet. Say hello.</p>}
          <ol role="log">
            {messages.map((message) => (
              <li key={message.id}>
                <strong>{message.author}</strong>{' '}
                <time dateTime={message.createdAt}>{time.format(new Date(message.createdAt))}</time>
                <p>{message.body}</p>
              </li>
            ))}
          </ol>
        </div>
      </div>
      {status && <p className="note" role="status">{status}</p>}
      {error && <p className="alert" role="alert">{error}</p>}
      <form className="composer" onSubmit={send}>
        <textarea
          aria-label={`Message #${channel.name}`}
          placeholder={`Message #${channel.name}`}
          rows={2}
          maxLength={2000}
          value={draft}
          readOnly={sending}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <button disabled={sending || !draft.trim()}>Send</button>
      </form>
    </section>
  );
}
