import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { InviteInfo, Role } from '@cockpit/protocol';
import { ApiError, api, type StoredSession } from '../core/session';
import { elapsed, readJson, uid, writeJson } from '../core/util';

const COMMON_TEAMS = ['Fire', 'Police', 'Medical', 'Site staff', 'Utility'];

/** One screen, one required field. A fire chief with gloves on should be in within seconds (FR-1.3). */
export function JoinPage({ inviteToken, onJoined }: { inviteToken: string; onJoined: (s: StoredSession) => void }) {
  const [info, setInfo] = useState<InviteInfo | 'unknown' | 'ended' | null>(null);
  const [offline, setOffline] = useState(false);
  const before = useRef(readJson<{ name?: string; team?: string }>('lir.who', {}));
  const [name, setName] = useState(before.current.name ?? '');
  const [team, setTeam] = useState(before.current.team ?? '');
  const [role, setRole] = useState<Role>(() => (matchMedia('(pointer: coarse)').matches || innerWidth < 900 ? 'field' : 'remote'));
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState('');
  // One id for this form: a double tap or a retry after a lost answer still joins once.
  const joinId = useRef(uid());

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const load = () =>
      api.invite(inviteToken).then(
        (i) => {
          setInfo(i);
          setOffline(false);
        },
        (e: ApiError) => {
          if (e.status === 404) return setInfo('unknown');
          if (e.status === 410) return setInfo('ended');
          setOffline(true);
          timer = setTimeout(() => void load(), 2000);
        },
      );
    void load();
    return () => clearTimeout(timer);
  }, [inviteToken]);

  const join = async (e: FormEvent) => {
    e.preventDefault();
    if (joining) return;
    setJoining(true);
    setError('');
    const who = { name: name.trim(), team: team.trim() || undefined };
    try {
      const grant = await api.join({ inviteToken, joinId: joinId.current, ...who, role });
      writeJson('lir.who', who);
      onJoined({ ...grant, ...who });
    } catch (err) {
      const e2 = err as ApiError;
      if (e2.message === 'ended') setInfo('ended');
      else setError(e2.status === 0 ? 'No connection. Check your signal and press Join again.' : `Could not join: ${e2.message}`);
      setJoining(false);
    }
  };

  if (info === 'unknown') return <main className="lir-note"><h1>This link does not work</h1><p>Check that you have the whole link, or ask for a new one.</p></main>;
  if (info === 'ended') return <main className="lir-note" data-testid="ended-screen"><h1>This incident has ended</h1><p>Live access has stopped for everyone.</p></main>;

  const teams = [...new Set([...(info?.teams ?? []).filter((t) => t !== 'Drone team'), ...COMMON_TEAMS])].slice(0, 8);
  return (
    <main className="join" data-testid="join-page">
      <p className="join-kicker"><span className="live-dot" aria-hidden="true" /> You are invited to a live incident</p>
      <h1>{info ? info.name : 'Opening…'}</h1>
      <p className="sub" role="status">
        {info ? `Running for ${elapsed(Date.now() - info.startedAt)} · ${info.people} ${info.people === 1 ? 'person' : 'people'} in it now` : offline ? 'No connection yet. Trying again…' : 'Checking the link…'}
      </p>
      <form onSubmit={(e) => void join(e)}>
        <label className="field">
          Your name
          <input required autoFocus autoComplete="name" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} data-testid="join-name" />
        </label>
        <label className="field">
          Your team (optional)
          <input maxLength={40} value={team} onChange={(e) => setTeam(e.target.value)} data-testid="join-team" />
        </label>
        <div className="chips" aria-label="Common teams">
          {teams.map((t) => <button key={t} type="button" className={`chip${team === t ? ' is-on' : ''}`} onClick={() => setTeam(t)}>{t}</button>)}
        </div>
        <fieldset className="choices choices-row">
          <legend>Where are you?</legend>
          <label className="choice"><input type="radio" name="role" checked={role === 'field'} onChange={() => setRole('field')} data-testid="join-field" /> On scene</label>
          <label className="choice"><input type="radio" name="role" checked={role === 'remote'} onChange={() => setRole('remote')} data-testid="join-remote" /> Somewhere else</label>
        </fieldset>
        <button type="submit" className="btn btn-main btn-wide btn-big" disabled={joining || !info || !name.trim()} data-testid="join-submit">{joining ? 'Joining…' : 'Join'}</button>
        {error && <p className="bad" role="alert">{error}</p>}
      </form>
      <p className="sub">{role === 'field' ? 'Your phone will ask to share your position, so others know where you are. ' : ''}Only people in this incident see what you share, and live access stops when it ends.</p>
    </main>
  );
}
