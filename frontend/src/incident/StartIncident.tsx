import { useEffect, useState, type FormEvent } from 'react';
import { api, myIncidents, sessions } from './core/session';
import { copyText, readJson, shortTime, writeJson } from './core/util';

/** FR-1.1 / FR-1.2, inside the operator's cockpit. */
export function StartIncident() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [owner, setOwner] = useState(() => readJson<string>('lir.operator', ''));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [invite, setInvite] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [drones, setDrones] = useState<Array<{ id: string; name: string }>>([]);
  const [leftOut, setLeftOut] = useState<Set<string>>(new Set());
  const mine = myIncidents.list();
  useEffect(() => {
    if (open) void api.devices().then((r) => setDrones(r.devices.filter((d) => d.type === 'drone')), () => undefined);
  }, [open]);
  const end = (reviewToken: string, what: string) => {
    if (!window.confirm(`End “${what}” for everyone? Live access stops at once and the record is closed for good.`)) return;
    void api.endAsOperator(reviewToken).then(() => setError(''), (err: Error) => setError(err.message));
  };

  const start = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const r = await api.create({ name: name.trim(), ownerName: owner.trim(), ...(drones.length ? { drones: drones.filter((d) => !leftOut.has(d.id)).map((d) => d.id) } : {}) });
      writeJson('lir.operator', owner.trim());
      sessions.set(r.inviteToken, { ...r.session, name: owner.trim() });
      myIncidents.add({ incidentId: r.incidentId, name: name.trim(), inviteToken: r.inviteToken, reviewToken: r.reviewToken, startedAt: Date.now() });
      setInvite(r.inviteToken);
      setName('');
    } catch (err) {
      setError(`Could not start the incident: ${(err as Error).message}`);
    }
    setBusy(false);
  };
  const close = () => {
    setOpen(false);
    setInvite(null);
    setCopied(false);
  };
  const url = invite ? `${location.origin}/i/${invite}` : '';

  return (
    <>
      <button type="button" className="btn btn-danger btn-small" onClick={() => setOpen(true)} data-testid="start-incident">Start incident</button>
      {open && (
        <div className="si-back" onClick={(e) => e.target === e.currentTarget && close()}>
          <div className="si-box" role="dialog" aria-modal="true" aria-label="Start incident">
            {invite ? (
              <>
                <strong>The incident is live</strong>
                <p>Send this link to everyone who should be in it. They only need to type their name.</p>
                <input readOnly value={url} aria-label="Invite link" onFocus={(e) => e.target.select()} data-testid="invite-link" />
                <div className="si-row">
                  <button type="button" className="btn" onClick={() => void copyText(url).then(setCopied)}>{copied ? 'Copied' : 'Copy link'}</button>
                  <a className="btn btn-primary" href={`/i/${invite}${location.search}`} data-testid="open-incident">Open incident</a>
                </div>
              </>
            ) : (
              <form onSubmit={(e) => void start(e)}>
                <strong>Start incident</strong>
                <label>What is happening?<input autoFocus required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Fire in warehouse 2" data-testid="incident-name-input" /></label>
                <label>Your name<input required maxLength={60} value={owner} onChange={(e) => setOwner(e.target.value)} data-testid="owner-name-input" /></label>
                {drones.length > 0 && (
                  <fieldset className="si-drones">
                    <legend>Drones everyone in it will see</legend>
                    {drones.map((d) => (
                      <label key={d.id}><input type="checkbox" checked={!leftOut.has(d.id)} onChange={() => setLeftOut((s) => { const n = new Set(s); if (!n.delete(d.id)) n.add(d.id); return n; })} /> {d.name}</label>
                    ))}
                  </fieldset>
                )}
                {error && <p role="alert">{error}</p>}
                <div className="si-row">
                  <button type="button" className="btn" onClick={close}>Cancel</button>
                  <button type="submit" className="btn btn-danger" disabled={busy} data-testid="start-incident-submit">{busy ? 'Starting…' : 'Start'}</button>
                </div>
                {mine.length > 0 && (
                  <div className="si-mine">
                    <span className="muted">Started from this computer</span>
                    <ul>
                      {mine.map((i) => (
                        <li key={i.incidentId}>
                          {i.name} <span className="muted">{shortTime(i.startedAt)}</span> <a href={`/i/${i.inviteToken}`}>Open</a> <a href={`/review/${i.reviewToken}`}>Record</a> <button type="button" className="si-link" onClick={() => end(i.reviewToken, i.name)}>End</button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </form>
            )}
          </div>
        </div>
      )}
    </>
  );
}
