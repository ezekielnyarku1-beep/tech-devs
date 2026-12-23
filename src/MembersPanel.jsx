import { useEffect, useState } from 'react';
import { api } from './api.js';

const RANK = { owner: 3, moderator: 2, member: 1 };

// Who is in a server. Moderators also get removals, bans and reports.
export default function MembersPanel({ server, userId, onClose }) {
  const [data, setData] = useState(null);
  const [reports, setReports] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const base = `/servers/${server.id}`;

  async function load() {
    const [people, open] = await Promise.all([
      api(`${base}/members`),
      server.canModerate ? api(`${base}/reports`) : { reports: [] },
    ]);
    setData(people);
    setReports(open.reports);
  }

  useEffect(() => {
    load().catch((problem) => setError(problem.error));
  }, []);

  async function act(path, body = {}, question) {
    if (question && !window.confirm(question)) return;
    setBusy(true);
    setError('');
    try {
      const { warning } = await api(path, body);
      await load();
      if (warning) setError(warning);
    } catch (problem) {
      setError(problem.error);
    }
    setBusy(false);
  }

  const myRank = RANK[data?.members.find(({ id }) => id === userId)?.role] ?? 0;
  const canRemove = (member) => myRank >= 2 && myRank > RANK[member.role];
  const ban = (id, name) => act(`${base}/members/${id}/remove`, { ban: true }, `Ban ${name}? They can’t come back until the ban is lifted.`);
  // A reported person who already left can still be banned.
  const canBan = (id) => {
    const member = data?.members.find((other) => other.id === id);
    return id && !data?.banned.some((other) => other.id === id) && (!member || canRemove(member));
  };

  return (
    <div className="people">
      <h1>{server.name}</h1>
      {error && <p className="alert" role="alert">{error}</p>}
      {!data && !error && <p role="status">Loading…</p>}
      {server.canModerate && data && (
        <section aria-label="Reports">
          <h2>Reports</h2>
          {!reports.length && <p>No open reports.</p>}
          <ul>
            {reports.map((report) => (
              <li key={report.id}>
                <p><strong>{report.subject}</strong>: {report.content}</p>
                <p className="note">{report.reporter} reported this: {report.reason}</p>
                <div className="actions">
                  {report.messageId && (
                    <button className="quiet" disabled={busy} onClick={() => act(`/messages/${report.messageId}/delete`, {}, 'Delete this message?')}>Delete message</button>
                  )}
                  {report.streamId && (
                    <button className="quiet" disabled={busy} onClick={() => act(`/streams/${report.streamId}/end`, {}, 'End this stream?')}>End stream</button>
                  )}
                  {canBan(report.subjectId) && (
                    <button className="quiet" disabled={busy} onClick={() => ban(report.subjectId, report.subject)}>Ban {report.subject}</button>
                  )}
                  <button disabled={busy} onClick={() => act(`${base}/reports/${report.id}/resolve`)}>Mark as done</button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {data && (
        <section aria-label="Members">
          <h2>Members</h2>
          <ul>
            {data.members.map((member) => (
              <li key={member.id}>
                <p><strong>{member.name}</strong>{member.role !== 'member' && ` (${member.role})`}</p>
                {canRemove(member) && (
                  <div className="actions">
                    {myRank === 3 && (
                      <button className="quiet" disabled={busy} onClick={() => act(`${base}/members/${member.id}/moderator`, { moderator: member.role === 'member' })}>
                        {member.role === 'member' ? 'Make moderator' : 'Remove as moderator'}
                      </button>
                    )}
                    <button className="quiet" disabled={busy} onClick={() => act(`${base}/members/${member.id}/remove`, {}, `Kick ${member.name}? They can come back with an invite link.`)}>Kick</button>
                    <button className="quiet" disabled={busy} onClick={() => ban(member.id, member.name)}>Ban</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {data?.banned.length > 0 && (
        <section aria-label="Banned">
          <h2>Banned</h2>
          <ul>
            {data.banned.map((person) => (
              <li key={person.id}>
                <p><strong>{person.name}</strong></p>
                <div className="actions">
                  <button className="quiet" disabled={busy} onClick={() => act(`${base}/bans/${person.id}/lift`)}>Lift ban</button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <button onClick={onClose}>Close</button>
    </div>
  );
}
