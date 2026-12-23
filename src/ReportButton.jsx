import { useState } from 'react';
import { api } from './api.js';
import Field from './Field.jsx';
import Modal from './Modal.jsx';

// Reports a message or stream to the server's moderators.
export default function ReportButton({ path, what }) {
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState({});

  async function submit(event) {
    event.preventDefault();
    const reason = new FormData(event.currentTarget).get('reason');
    setBusy(true);
    setFailure({});
    try {
      await api(path, { reason });
      setSent(true);
      setOpen(false);
    } catch (problem) {
      setFailure(problem);
    }
    setBusy(false);
  }

  return (
    <>
      <button className="quiet" disabled={sent} onClick={() => setOpen(true)}>{sent ? 'Reported' : 'Report'}</button>
      {open && (
        <Modal label={`Report this ${what}`} onClose={() => setOpen(false)}>
          <form className="panel" onSubmit={submit}>
            <h1>Report this {what}</h1>
            <p>The server’s moderators will see your name and reason.</p>
            {failure.error && <p className="alert" role="alert">{failure.error}</p>}
            <Field label="What’s wrong?" name="reason" autoComplete="off" autoFocus maxLength={500} error={failure.fields?.reason} />
            <button disabled={busy}>Send report</button>
            <button type="button" className="quiet" onClick={() => setOpen(false)}>Cancel</button>
          </form>
        </Modal>
      )}
    </>
  );
}
