import { useEffect, useRef, useState } from 'react';
import { audienceText, personName, type Audience, type ContextLink, type IncidentState, type MessageState, type ReportState } from '@cockpit/protocol';
import { client } from '../core/client';
import { api } from '../core/session';
import { useIncident, type Queued } from '../core/store';
import { soundAlarm } from '../core/alarm';
import { ago, shortTime, uid } from '../core/util';
import { Icon, useNow } from './bits';

/** Says exactly what is known about delivery, and no more. */
function receiptText(m: MessageState): string {
  const n = m.recipients.length;
  if (n === 0) return 'Sent · nobody else is here yet';
  const count = (k: 'delivered' | 'read' | 'ack') => m.recipients.filter((id) => m.receipts[id]?.[k]).length;
  if (m.urgent) return `Sent · acknowledged by ${count('ack')} of ${n}`;
  if (count('read')) return `Sent · read by ${count('read')} of ${n}`;
  return `Sent · received by ${count('delivered')} of ${n}`;
}

export function Receipts({ m, state }: { m: MessageState; state: IncidentState }) {
  const ids = [...new Set([...m.recipients, ...Object.keys(m.receipts)])];
  return (
    <ul className="receipts" data-testid="receipts">
      {ids.map((id) => {
        const r = m.receipts[id];
        return (
          <li key={id} className={r ? '' : 'bad'}>
            <strong>{personName(state, id)}</strong>{' '}
            {!r ? 'has not received it' : [r.delivered && `received ${shortTime(r.delivered)}`, r.read && `read ${shortTime(r.read)}`, r.ack && `acknowledged ${shortTime(r.ack)}`].filter(Boolean).join(' · ')}
          </li>
        );
      })}
    </ul>
  );
}

/** A message from a dead spot can arrive long after it was written. Read as new, it misleads. */
function Late({ at, madeAt }: { at: number; madeAt?: number }) {
  return madeAt === undefined ? null : <span className="late" data-testid="written-earlier">⚠ Written at {shortTime(madeAt)}, {ago(at - madeAt)} before it arrived</span>;
}

export function ContextChip({ link, onShow }: { link: ContextLink; onShow?: (l: ContextLink) => void }) {
  return (
    <button type="button" className="chip" disabled={!onShow || (!link.position && !link.id)} onClick={() => onShow?.(link)}>
      <Icon name="pin" size={14} /> {link.label}
    </button>
  );
}

export function Photo({ photoId, access, alt }: { photoId: string; access: { session?: string; review?: string }; alt: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(0);
  useEffect(() => {
    let gone = false;
    let made: string | null = null;
    let retry: ReturnType<typeof setTimeout>;
    api.photo(access, photoId).then(
      (b) => {
        if (gone) return;
        made = URL.createObjectURL(b);
        setUrl(made);
      },
      () => {
        retry = setTimeout(() => !gone && failed < 20 && setFailed(failed + 1), 3000);
      },
    );
    return () => {
      gone = true;
      clearTimeout(retry);
      if (made) URL.revokeObjectURL(made);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photoId, access.session, access.review, failed]);
  return url ? <img className="photo" src={url} alt={alt} /> : <p className="photo-wait">Loading photo…</p>;
}

export function ReportCard({ r, state, access, onShow }: { r: ReportState; state: IncidentState; access: { session?: string; review?: string }; onShow?: (l: ContextLink) => void }) {
  const name = personName(state, r.by);
  return (
    <li className="msg msg-report" data-testid={`report-${r.id}`}>
      <span className="msg-head">
        <strong>{name}</strong> saw <time>{shortTime(r.at)}</time>
      </span>
      <p>{r.note}</p>
      <Late at={r.at} madeAt={r.madeAt} />
      {r.photoId ? <Photo photoId={r.photoId} access={access} alt={`Photo from ${name}: ${r.note}`} /> : r.photoExpected && <p className="photo-wait">Photo is on its way…</p>}
      <span className="chips">
        {r.position && <ContextChip link={{ kind: 'report', id: r.id, label: 'Where this was seen', position: r.position }} onShow={onShow} />}
        {r.link && <ContextChip link={r.link} onShow={onShow} />}
      </span>
    </li>
  );
}

function Message({ m, onShow }: { m: MessageState; onShow: (l: ContextLink) => void }) {
  const state = useIncident((s) => s.state);
  const me = useIncident((s) => s.me);
  const mine = m.by === me;
  return (
    <li className={`msg${mine ? ' msg-mine' : ''}${m.urgent ? ' msg-urgent' : ''}`} data-testid={`message-${m.id}`} data-mine={mine} data-delivery={mine ? 'sent' : undefined}>
      <span className="msg-head">
        <strong>{mine ? 'You' : m.byName}</strong> to {m.audience.kind === 'people' && m.audience.ids.includes(me) && m.audience.ids.length === 1 ? 'you' : audienceText(state, m.audience)}
        {m.urgent && <b className="urgent-tag">Urgent</b>} <time>{shortTime(m.at)}</time>
      </span>
      <p className="msg-body">{m.body}</p>
      <Late at={m.at} madeAt={m.madeAt} />
      {m.context && <ContextChip link={m.context} onShow={onShow} />}
      {mine && (
        <details className="msg-status">
          <summary data-testid="message-status">{receiptText(m)}</summary>
          <Receipts m={m} state={state} />
        </details>
      )}
    </li>
  );
}

function Waiting({ q, sent }: { q: Queued; sent?: boolean }) {
  const online = useIncident((s) => s.link === 'connected' && s.hearing);
  const cmd = q.cmd;
  if (cmd.type !== 'message.send' && cmd.type !== 'report.create') return null;
  const body = cmd.type === 'message.send' ? cmd.body : cmd.note;
  return (
    <li className={`msg msg-mine${sent ? '' : ' msg-waiting'}`} data-testid={`message-${cmd.type === 'message.send' ? cmd.messageId : cmd.reportId}`} data-mine="true" data-delivery={sent ? 'sent' : q.error ? 'failed' : 'waiting'}>
      <span className="msg-head"><strong>You</strong> <time>{shortTime(q.at)}</time></span>
      <p className="msg-body">{body}</p>
      <span className={q.error ? 'bad' : 'sub'} data-testid="message-status">
        {sent ? 'Sent ✓' : q.error ? `Not sent: ${q.error}` : online ? 'Sending…' : 'Waiting to send. It will go out when you are back online.'}
      </span>
      {q.error && <button type="button" className="link" onClick={() => client.discard(q.opId)}>Remove</button>}
    </li>
  );
}

export interface Draft {
  to?: { person?: string; team?: string };
  link?: ContextLink | null;
}

const QUICK = ['Understood', 'On my way', 'Need help here', 'All clear here'];
/** "Here" means nothing without a place, so these carry the sender's position. */
const hereLink = (text: string, name: string): ContextLink | undefined => {
  const here = /\bhere$/.test(text) ? client.here() : null;
  return here ? { kind: 'place', label: `Where ${name} was`, position: here.position } : undefined;
};

function Composer({ draft, onClear }: { draft: Draft; onClear: () => void }) {
  const state = useIncident((s) => s.state);
  const me = useIncident((s) => s.me);
  const [to, setTo] = useState('all');
  const [body, setBody] = useState('');
  const [urgent, setUrgent] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const others = Object.values(state.participants).filter((p) => !p.leftAt && p.id !== me);
  const teams = [...new Set(others.map((p) => p.team).filter((t): t is string => !!t))].sort();

  useEffect(() => {
    if (draft.to?.person) setTo(`p:${draft.to.person}`);
    else if (draft.to?.team) setTo(`t:${draft.to.team}`);
    if (draft.to || draft.link) input.current?.focus();
  }, [draft]);
  // Someone who left must not stay chosen without anyone noticing.
  const valid = to === 'all' || others.some((p) => to === `p:${p.id}`) || teams.some((t) => to === `t:${t}`);

  const send = (text: string, quick?: ContextLink) => {
    const t = text.trim();
    if (!t || !valid) return;
    const audience: Audience = to === 'all' ? { kind: 'all' } : to.startsWith('t:') ? { kind: 'team', team: to.slice(2) } : { kind: 'people', ids: [to.slice(2)] };
    void client.do({ type: 'message.send', messageId: uid(), audience, body: t, urgent, context: draft.link ?? quick });
    setBody('');
    setUrgent(false);
    onClear();
  };

  return (
    <form className={`composer${urgent ? ' composer-urgent' : ''}`} onSubmit={(e) => { e.preventDefault(); send(body); }} data-testid="composer">
      <div className="row">
        <label className="to">
          To{' '}
          <select value={valid ? to : ''} onChange={(e) => setTo(e.target.value)} data-testid="composer-to">
            {!valid && <option value="">Choose who</option>}
            <option value="all">Everyone</option>
            {teams.length > 0 && <optgroup label="Teams">{teams.map((t) => <option key={t} value={`t:${t}`}>{t}</option>)}</optgroup>}
            {others.length > 0 && <optgroup label="One person">{others.map((p) => <option key={p.id} value={`p:${p.id}`}>{p.name}{p.team ? ` (${p.team})` : ''}</option>)}</optgroup>}
          </select>
        </label>
        <label className="urgent-toggle">
          <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} data-testid="composer-urgent" /> Urgent
        </label>
      </div>
      {urgent && <p className="hint">Fills their whole screen until they acknowledge it. Keep it short.</p>}
      {draft.link && (
        <span className="row">
          <ContextChip link={draft.link} />
          <button type="button" className="link" onClick={onClear}>Remove</button>
        </span>
      )}
      <div className="row">
        <textarea ref={input} rows={2} maxLength={1000} value={body} placeholder="Write a message" aria-label="Message" onChange={(e) => setBody(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(body); } }} data-testid="composer-text" />
        <button type="submit" className="btn btn-main" disabled={!body.trim() || !valid} data-testid="composer-send"><Icon name="send" size={18} /> Send</button>
      </div>
      <div className="chips">{QUICK.map((q) => <button type="button" key={q} className="chip" onClick={() => send(q, hereLink(q, state.participants[me]?.name ?? 'the sender'))}>{q}</button>)}</div>
    </form>
  );
}

export function MessagesPanel({ draft, onClear, onShow, visible }: { draft: Draft; onClear: () => void; onShow: (l: ContextLink) => void; visible: boolean }) {
  const state = useIncident((s) => s.state);
  const me = useIncident((s) => s.me);
  const outbox = useIncident((s) => s.outbox);
  const local = useIncident((s) => s.sentOnlyLocally);
  const end = useRef<HTMLDivElement>(null);
  const items = [
    ...Object.values(state.messages).map((m) => ({ at: m.at, key: m.id, node: <Message key={m.id} m={m} onShow={onShow} /> })),
    ...Object.values(state.reports).map((r) => ({ at: r.at, key: r.id, node: <ReportCard key={r.id} r={r} state={state} access={{ session: client.session?.token }} onShow={onShow} /> })),
  ].sort((a, b) => a.at - b.at);

  // "Read" means it was on a screen someone was looking at, not that it arrived in a hidden tab.
  const unread = Object.values(state.messages).filter((m) => m.by !== me && !m.receipts[me]?.read && !(m.urgent && m.recipients.includes(me)));
  const told = useRef(new Set<string>());
  useEffect(() => {
    if (!visible || document.hidden) return;
    const newest = Math.max(0, ...Object.values(state.reports).map((r) => r.at));
    if (newest > useIncident.getState().reportsSeenAt) useIncident.setState({ reportsSeenAt: newest });
    for (const m of unread) {
      if (told.current.has(m.id)) continue;
      told.current.add(m.id);
      void client.do({ type: 'message.receipt', messageId: m.id, state: 'read' });
    }
  });

  useEffect(() => {
    useIncident.setState({ readingMessages: visible });
    return () => useIncident.setState({ readingMessages: false });
  }, [visible]);

  const count = items.length + outbox.length;
  useEffect(() => {
    if (visible) end.current?.scrollIntoView({ block: 'end' });
  }, [count, visible]);

  const landed = new Set([...Object.keys(state.messages), ...Object.keys(state.reports)]);
  const waiting = outbox.filter((q) => (q.cmd.type === 'message.send' && !landed.has(q.cmd.messageId)) || (q.cmd.type === 'report.create' && !landed.has(q.cmd.reportId)));
  return (
    <div className="panel-body messages" data-testid="panel-messages">
      <div className="feed" tabIndex={0} role="log" aria-label="Messages and reports">
        {count === 0 && <p className="empty">Nothing has been said yet. What you send here reaches everyone you choose.</p>}
        <ul className="list">
          {items.map((i) => i.node)}
          {local.map((q) => <Waiting key={q.opId} q={q} sent />)}
          {waiting.map((q) => <Waiting key={q.opId} q={q} />)}
        </ul>
        <div ref={end} />
      </div>
      <Composer draft={draft} onClear={onClear} />
    </div>
  );
}

/** §6.4 "Hands full, eyes busy": one message, one very large button, impossible to miss. */
export function UrgentBanner() {
  const state = useIncident((s) => s.state);
  const me = useIncident((s) => s.me);
  const outbox = useIncident((s) => s.outbox);
  const acking = new Set(outbox.flatMap((q) => (q.cmd.type === 'message.receipt' && q.cmd.state === 'ack' ? [q.cmd.messageId] : [])));
  const waiting = Object.values(state.messages)
    .filter((m) => m.urgent && m.recipients.includes(me) && !m.receipts[me]?.ack && !acking.has(m.id))
    // The newest order first: an older one may no longer hold.
    .sort((a, b) => b.at - a.at);
  const m = waiting[0];
  const now = useNow(1000);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!m) return;
    soundAlarm();
    button.current?.focus();
  }, [m?.id]);
  if (!m) return null;
  const age = now - (m.madeAt ?? m.at);
  return (
    <div className="urgent" role="alertdialog" aria-modal="true" aria-labelledby="urgent-body" data-testid="urgent-banner" data-message={m.id}>
      <p className="urgent-from">Urgent from {m.byName} · {shortTime(m.at)}</p>
      <p className="urgent-body" id="urgent-body">{m.body}</p>
      {age > 60_000 && <p className="urgent-age">This order is {ago(age)} old</p>}
      {m.context && <p className="urgent-context">About: {m.context.label}</p>}
      <button ref={button} type="button" onClick={() => void client.do({ type: 'message.receipt', messageId: m.id, state: 'ack' })} data-testid="urgent-ack">I understand</button>
      {waiting.length > 1 && <p>{waiting.length - 1} older {waiting.length === 2 ? 'order' : 'orders'} after this</p>}
    </div>
  );
}
