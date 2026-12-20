import { useEffect, useRef, useState, type FormEvent } from 'react';
import { DRONE_TEAM, FRESHNESS_THRESHOLDS, PURPOSE_LABEL, type AnnotationKind, type ContextLink, type LatLng, type Purpose, type RequestKind } from '@cockpit/protocol';
import { client, type LocationMode } from '../core/client';
import { useIncident } from '../core/store';
import { ago, copyText, uid } from '../core/util';
import { Dialog } from './bits';

export function InviteDialog({ url, onClose }: { url: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    void import('qrcode').then((qr) => canvas.current && qr.toCanvas(canvas.current, url, { width: 200, margin: 2 }));
  }, [url]);
  const local = /\/\/(localhost|127\.)/.test(url);
  return (
    <Dialog title="Bring someone in" onClose={onClose} testid="invite-dialog">
      <p>Send this link any way you like. Whoever opens it types their name and is in. It stops working when the incident ends.</p>
      <label className="field">
        Invite link
        <input readOnly value={url} onFocus={(e) => e.target.select()} data-testid="invite-link" />
      </label>
      <div className="actions">
        <button type="button" className="btn btn-main" onClick={() => void copyText(url).then(setCopied)} data-testid="invite-copy">{copied ? 'Copied' : 'Copy link'}</button>
        {'share' in navigator && <button type="button" className="btn" onClick={() => void navigator.share({ title: 'Join the incident', url }).catch(() => undefined)}>Share…</button>}
      </div>
      <canvas ref={canvas} className="qr" role="img" aria-label="QR code with the invite link" />
      {local && <p className="hint">This address only works on this computer. To invite a phone, open this page with your computer's network address first.</p>}
    </Dialog>
  );
}

// ---- marking a place ---------------------------------------------------------------------

export interface MarkPlan {
  purpose: Purpose;
  kind: AnnotationKind;
  label: string;
  assignedTeam?: string;
}

const USUAL_SHAPE: Record<Purpose, AnnotationKind> = { danger: 'point', nogo: 'area', staging: 'point', access: 'line', person: 'point', search: 'sector', other: 'point' };
const EXAMPLE: Record<Purpose, string> = {
  danger: 'Venting gas cylinder',
  nogo: 'North of the access road',
  staging: 'Ambulances',
  access: 'Way in from the gate',
  person: 'Person on the roof',
  search: 'Sector A',
  other: 'Tank 3',
};

export function MarkDialog({ at, onClose, onPlan }: { at?: LatLng; onClose: () => void; onPlan: (p: MarkPlan) => void }) {
  const [purpose, setPurpose] = useState<Purpose>('danger');
  const [kind, setKind] = useState<AnnotationKind>('point');
  const [label, setLabel] = useState('');
  const [team, setTeam] = useState('');
  const people = useIncident((s) => s.state.participants);
  const teams = [...new Set(Object.values(people).map((p) => p.team).filter((t): t is string => !!t))].sort();
  const choose = (p: Purpose) => {
    setPurpose(p);
    setKind(at && USUAL_SHAPE[p] === 'point' ? 'point' : USUAL_SHAPE[p]);
  };
  const shapes: Array<[AnnotationKind, string]> = purpose === 'search' ? [['sector', 'Area']] : [['point', 'Spot'], ['line', 'Line'], ['area', 'Area']];
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onPlan({ purpose, kind, label: label.trim() || PURPOSE_LABEL[purpose], ...(team ? { assignedTeam: team } : {}) });
  };
  return (
    <Dialog title="Mark a place" onClose={onClose} testid="mark-dialog">
      <form onSubmit={submit}>
        <fieldset className="choices">
          <legend>What is it?</legend>
          {(Object.keys(PURPOSE_LABEL) as Purpose[]).map((p) => (
            <label key={p} className={`choice choice-${p}`}>
              <input type="radio" name="purpose" checked={purpose === p} onChange={() => choose(p)} value={p} /> {PURPOSE_LABEL[p]}
            </label>
          ))}
        </fieldset>
        {shapes.length > 1 && (
          <fieldset className="choices choices-row">
            <legend>Shape</legend>
            {shapes.map(([k, name]) => (
              <label key={k} className="choice">
                <input type="radio" name="shape" checked={kind === k} onChange={() => setKind(k)} value={k} /> {name}
              </label>
            ))}
          </fieldset>
        )}
        <label className="field">
          Name it so nobody can mistake it
          <input value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} placeholder={`For example: ${EXAMPLE[purpose]}`} data-testid="mark-label" />
        </label>
        {purpose === 'search' && (
          <label className="field">
            Which team searches it?
            <input value={team} list="mark-teams" maxLength={40} onChange={(e) => setTeam(e.target.value)} data-testid="mark-team" />
            <datalist id="mark-teams">{teams.map((t) => <option key={t} value={t} />)}</datalist>
          </label>
        )}
        <button type="submit" className="btn btn-main btn-wide" data-testid="mark-next">{at && kind === 'point' ? 'Mark it here' : kind === 'point' ? 'Choose the spot on the map' : 'Draw it on the map'}</button>
      </form>
    </Dialog>
  );
}

// ---- sharing what you see ----------------------------------------------------------------

export function ReportDialog({ at, link, onClose }: { at?: LatLng; link?: ContextLink; onClose: () => void }) {
  const [note, setNote] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  // This device's own fix, not the copy that came back from the server: that one stops at the edge of a dead spot.
  const [here] = useState(() => client.here());
  const old = here !== null && here.ageMs > FRESHNESS_THRESHOLDS.location.staleAgeMs;
  const position = at ?? link?.position ?? here?.position;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    await client.report(note.trim(), photo, position, link);
    onClose();
  };
  return (
    <Dialog title="Share what you see" onClose={onClose} testid="report-dialog">
      <form onSubmit={(e) => void submit(e)}>
        <label className="field">
          What do you see?
          <textarea autoFocus rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} data-testid="report-note" />
        </label>
        <label className="btn btn-wide file">
          {photo ? `Photo added: ${photo.name}` : 'Add a photo'}
          <input type="file" accept="image/*" capture="environment" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} data-testid="report-photo" />
        </label>
        {link && <p className="sub">About: {link.label}</p>}
        <p className="sub">{at || link?.position ? 'It will be pinned to the place you chose.' : here ? (old ? `It will be pinned to where you were ${ago(here.ageMs)} ago. If you have moved, close this and tap the right spot on the map.` : 'It will be pinned to where you are.') : 'You are not sharing a position, so it will not be on the map. Tap the map first to pin it.'}</p>
        <button type="submit" className="btn btn-main btn-wide" disabled={!note.trim() || busy} data-testid="report-send">Share with everyone</button>
      </form>
    </Dialog>
  );
}

// ---- asking the drone team ---------------------------------------------------------------

export function AskDronesDialog({ link, hint, onClose }: { link: ContextLink; hint: string | null; onClose: () => void }) {
  const [kind, setKind] = useState<RequestKind>(link.kind === 'person' ? 'stay' : link.kind === 'report' || link.kind === 'annotation' ? 'show' : 'look');
  const [note, setNote] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void client.do({ type: 'request.create', requestId: uid(), kind, note: note.trim(), link });
    useIncident.getState().toast('info', 'Your request is on its way to the drone team');
    onClose();
  };
  return (
    <Dialog title="Ask the drone team" onClose={onClose} testid="ask-dialog">
      <form onSubmit={submit}>
        <p>About <strong>{link.label}</strong>. They will see exactly where on the map.</p>
        {hint && <p className="hint">{hint}</p>}
        <fieldset className="choices choices-row">
          <legend>What do you need?</legend>
          {([['look', 'Look here'], ['stay', 'Stay on this'], ['show', 'Show me this']] as const).map(([k, name]) => (
            <label key={k} className="choice">
              <input type="radio" name="ask" checked={kind === k} onChange={() => setKind(k)} value={k} /> {name}
            </label>
          ))}
        </fieldset>
        <label className="field">
          Anything to add? (optional)
          <input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="What is behind building C?" data-testid="ask-note" />
        </label>
        <button type="submit" className="btn btn-main btn-wide" data-testid="ask-send">Ask</button>
      </form>
    </Dialog>
  );
}

// ---- where the incident is ---------------------------------------------------------------

export function AreaDialog({ center, onClose }: { center: LatLng; onClose: () => void }) {
  const area = useIncident((s) => s.state.area);
  const [radius, setRadius] = useState(String(Math.round(area?.radiusM ?? 100)));
  const [note, setNote] = useState(area?.note ?? '');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ack = await client.ask({ type: 'area.set', center, radiusM: Number(radius), note: note.trim() || undefined });
    if (ack.ok) onClose();
  };
  return (
    <Dialog title="Where the incident is" onClose={onClose} testid="area-dialog">
      <form onSubmit={(e) => void submit(e)}>
        <p>Everyone sees this circle. Change it as the incident moves or grows; each change is kept in the record.</p>
        <label className="field">
          Radius in metres
          <input type="number" min={5} max={50000} required value={radius} onChange={(e) => setRadius(e.target.value)} data-testid="area-radius" />
        </label>
        <label className="field">
          What is happening there?
          <input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="Warehouse 2 on fire" data-testid="area-note" />
        </label>
        <button type="submit" className="btn btn-main btn-wide" data-testid="area-save">{area ? 'Update for everyone' : 'Show to everyone'}</button>
      </form>
    </Dialog>
  );
}

// ---- me and this incident ----------------------------------------------------------------

const LOCATION_TEXT: Record<LocationMode, string> = {
  off: 'You are not sharing your position.',
  waiting: 'Finding your position…',
  gps: 'Everyone in this incident can see where you are.',
  mock: 'Sharing a simulated position (test mode).',
  manual: 'Sharing the spot you set by hand. It does not move with you.',
  denied: 'Your browser did not allow access to your position.',
};

export function MenuDialog({ mode, onClose, onPlaceMe }: { mode: LocationMode; onClose: () => void; onPlaceMe: () => void }) {
  const state = useIncident((s) => s.state);
  const me = useIncident((s) => s.me);
  const mine = state.participants[me];
  const owner = state.ownerId === me;
  const [team, setTeam] = useState(mine?.team ?? '');
  const others = Object.values(state.participants).filter((p) => p.id !== me && !p.leftAt);
  const end = async () => {
    if (!window.confirm('End this incident for everyone? Live access stops at once and the record is closed for good.')) return;
    const ack = await client.now({ type: 'incident.end' });
    if (ack.ok) useIncident.setState({ reviewToken: ack.reviewToken, link: 'ended', endedAt: Date.now() });
  };
  const leave = async () => {
    if (!window.confirm('Leave this incident? Everyone will see that you have left.')) return;
    const ack = await client.now({ type: 'participant.leave' });
    if (ack.ok) useIncident.setState({ link: 'left' });
  };
  return (
    <Dialog title="You and this incident" onClose={onClose} testid="menu-dialog">
      <section>
        <h3>Your position</h3>
        <p data-testid="location-mode" data-mode={mode}>{LOCATION_TEXT[mode]}</p>
        <div className="actions">
          {mode !== 'gps' && mode !== 'mock' && <button type="button" className="btn" onClick={() => client.shareLocation('gps')}>Share my position</button>}
          <button type="button" className="btn" onClick={onPlaceMe}>Set it on the map</button>
          {mode !== 'off' && mode !== 'denied' && <button type="button" className="btn btn-quiet" onClick={() => client.stopSharing()}>Stop sharing</button>}
        </div>
      </section>
      <section>
        <h3>Your team</h3>
        <form className="row" onSubmit={(e) => { e.preventDefault(); void client.ask({ type: 'participant.update', team: team.trim() }); }}>
          <input aria-label="Team" value={team} maxLength={40} onChange={(e) => setTeam(e.target.value)} placeholder={DRONE_TEAM} />
          <button type="submit" className="btn" disabled={!team.trim() || team.trim() === mine?.team}>Save</button>
        </form>
      </section>
      <section>
        <h3>{owner ? 'You run this incident' : 'Leaving'}</h3>
        {owner ? (
          <>
            <p>{others.length ? 'To hand it over, open People and choose “Hand over”. Nothing is lost: the new owner sees everything you see.' : 'When someone else joins you can hand it over to them in People.'}</p>
            <button type="button" className="btn btn-danger btn-wide" onClick={() => void end()} data-testid="end-incident">End incident for everyone</button>
          </>
        ) : (
          <button type="button" className="btn btn-danger btn-wide" onClick={() => void leave()} data-testid="leave-incident">Leave incident</button>
        )}
      </section>
    </Dialog>
  );
}
