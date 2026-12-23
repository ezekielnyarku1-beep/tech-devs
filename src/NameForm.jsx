import { useState } from 'react';
import { api } from './api.js';
import Field from './Field.jsx';

// Names a new server or channel, then reports the channel to open.
export default function NameForm({ title, label, action, path, maxLength, onDone, onCancel }) {
  const [failure, setFailure] = useState({});
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    const name = new FormData(event.currentTarget).get('name');
    setBusy(true);
    setFailure({});
    try {
      const { channelId } = await api(path, { name });
      await onDone(channelId);
    } catch (problem) {
      setFailure(problem);
      setBusy(false);
    }
  }

  return (
    <form className="panel" onSubmit={submit}>
      <h1>{title}</h1>
      {failure.error && <p className="alert" role="alert">{failure.error}</p>}
      <Field label={label} name="name" autoComplete="off" autoFocus maxLength={maxLength} error={failure.fields?.name} />
      <button disabled={busy}>{action}</button>
      {onCancel && <button type="button" className="quiet" onClick={onCancel}>Cancel</button>}
    </form>
  );
}
