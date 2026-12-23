import { useState } from 'react';
import { api } from './api.js';
import Field from './Field.jsx';

export default function GoLiveForm({ server, onLive, onCancel }) {
  const [failure, setFailure] = useState({});
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    const { title, source } = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setFailure({});
    try {
      onLive({ ...(await api(`/servers/${server.id}/streams`, { title })), source });
    } catch (problem) {
      setFailure(problem);
      setBusy(false);
    }
  }

  return (
    <form className="panel" onSubmit={submit}>
      <h1>Go live</h1>
      <p>Everyone in {server.name} can watch. Your microphone will be on.</p>
      {failure.error && <p className="alert" role="alert">{failure.error}</p>}
      <Field label="Title" name="title" autoComplete="off" autoFocus maxLength={100} error={failure.fields?.title} />
      <fieldset>
        <legend>Start with</legend>
        <label><input type="radio" name="source" value="camera" defaultChecked /> Camera</label>
        <label><input type="radio" name="source" value="screen" /> Screen</label>
      </fieldset>
      <button disabled={busy}>{busy ? 'Starting…' : 'Go live'}</button>
      <button type="button" className="quiet" onClick={onCancel}>Cancel</button>
    </form>
  );
}
