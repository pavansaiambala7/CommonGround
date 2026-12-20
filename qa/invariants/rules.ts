/**
 * Rules that must hold on every live incident page at every moment, in every scenario.
 * Each rule says which requirement it protects. None of them knows what a scenario is about.
 */
import { freshnessRank } from '../../protocol/src/freshness.ts';
import { SETTLE_MS } from '../lib/config.ts';
import type { Finding } from '../lib/ledger.ts';
import type { FreshnessState } from '../lib/types.ts';
import { fmt, secs, short } from '../lib/util.ts';
import { clipOf } from '../fixtures/world.ts';
import type { Person } from '../fixtures/participants.ts';
import type { Scene } from '../fixtures/scene.ts';
import { acceptable, droneSourceGone, hasField, lateOf, list, marginOf, motion, rawDrone, rawPerson, rawTelemetry, rawVideo, turnsOf } from '../oracles/freshness.ts';
import { droneError, METRES, personError, wrongOrder, type Placed } from '../oracles/geo.ts';
import { checkReading } from '../oracles/telemetry.ts';
import { isBlank, whichClip } from '../oracles/video.ts';
import { screenAgainstDiary } from '../oracles/consistency.ts';
import type { PageSample } from './sample.ts';

export interface View {
  scene: Scene;
  p: Person;
  s: PageSample;
  /** Server time of the sample. */
  t: number;
  margin: number;
  /** The line has been good for long enough that this screen must be up to date. */
  settled: boolean;
  /** The look before this one. For values whose truth reaches us over a socket and may come a moment later. */
  prev: { s: PageSample; t: number } | undefined;
}

export type Out = (f: Omit<Finding, 'who' | 'key'> & { key: string }) => void;
export interface Rule {
  name: string;
  protects: string;
  says: string;
  run(v: View, out: Out): void;
}

/**
 * Is the stream of this drone broken at `t` by us? Some faults take it away while they last (`until` is when
 * it may come back); the others only change it, which starts it again when they begin and when they end.
 * A start takes up to 10 s.
 */
function streamCut(scene: Scene, drone: string, t: number): { until: number } | undefined {
  for (const f of [...scene.diary.faults].reverse()) {
    if (!f.kind.startsWith('video-') || (f.deviceId && f.deviceId !== drone) || f.from > t) continue;
    if (['video-freeze', 'video-flicker', 'video-stopped'].includes(f.kind)) {
      if (t < (f.to ?? Infinity) + 10_000) return { until: f.kind === 'video-flicker' ? -Infinity : (f.to ?? Infinity) };
    } else if (t < f.from + 10_000 || (f.to !== undefined && t >= f.to && t < f.to + 10_000)) return { until: -Infinity };
  }
  return undefined;
}
const SOCKET_FAULTS = ['socket-delay', 'socket-drop', 'socket-kick', 'socket-refuse', 'sim-offline'];

function freshness(v: View, out: Out, what: string, requirement: string, shown: FreshnessState | string | null | undefined, ok: Set<FreshnessState>, detail = ''): void {
  if (!shown || ok.has(shown as FreshnessState)) return;
  const tooGood = freshnessRank(shown as FreshnessState) < Math.min(...[...ok].map(freshnessRank));
  out({
    requirement,
    rule: 'freshness',
    key: `fresh|${what}|${tooGood ? 'too good' : 'too bad'}`,
    sentence: tooGood ? `${what} looks more current than it is: it is labelled “${shown}”.` : `${what} is labelled “${shown}” although it is ${list(ok)}.`,
    expected: list(ok),
    observed: detail ? `${shown} (${detail})` : String(shown),
  });
}

export const RULES: Rule[] = [
  {
    name: 'page-there',
    protects: 'FR-2.1',
    says: 'Somebody who is in a live incident has the incident on the screen.',
    run({ scene, p, s }, out) {
      // Once the incident has been ended it must disappear; `Scene.finish` checks that it does.
      if (scene.diary.incident?.endedAt) return;
      if (p.expectLive && s.page !== 'incident')
        out({ requirement: 'FR-2.1', rule: 'page-there', key: 'gone', sentence: `The incident disappeared from the screen of ${p.name}.`, expected: 'The live incident', observed: `${s.page} page${p.pageErrors.length ? `; page error: ${short(p.pageErrors.at(-1)!, 120)}` : ''}` });
    },
  },
  {
    name: 'status-and-clock',
    protects: 'FR-2.1',
    says: 'Name, status and running time of the incident are right.',
    run({ scene, s, t }, out) {
      const inc = scene.diary.incident;
      // Before the first data there is nothing to be right or wrong about.
      if (s.page !== 'incident' || !inc || !s.lir || !s.lir.incident.startedAt) return;
      if (s.name !== inc.name) out({ requirement: 'FR-2.1', rule: 'incident-name', key: 'name', sentence: 'The name of the incident is wrong.', expected: inc.name, observed: s.name || 'empty' });
      if (!/live/i.test(s.status)) out({ requirement: 'FR-2.1', rule: 'incident-status', key: 'status', sentence: 'The page does not say that the incident is live.', expected: 'Live', observed: s.status || 'empty' });
      const parts = s.elapsed.split(':').map(Number);
      const shown = parts.reduce((a, b) => a * 60 + b, 0);
      // One second for whole seconds, one for a clock that ticks once a second, plus our own measuring error.
      const min = (t - inc.startedAt) / 1000 - 2 - (scene.truth.clock.error + s.stall + s.lag) / 1000;
      const max = (t - inc.startedBefore) / 1000 + 1 + scene.truth.clock.error / 1000;
      if (!Number.isFinite(shown) || shown < min || shown > max) out({ requirement: 'FR-2.1', rule: 'incident-time', key: 'elapsed', sentence: 'The running time of the incident is wrong.', expected: `about ${secs(t - inc.startedAt)}`, observed: s.elapsed });
      if (Math.abs(s.lir.at - t) > 1000 + s.stall + s.lag && s.lir.link === 'connected') out({ requirement: '8.1', rule: 'same-clock', key: 'clock', sentence: 'The page works with a wrong time, so ages and labels cannot be trusted.', expected: 'Server time, within 1 s', observed: `${secs(s.lir.at - t)} off` });
    },
  },
  {
    name: 'own-connection',
    protects: '8.1, 6.6',
    says: 'The page is honest about its own connection.',
    run({ p, s, t, margin, settled }, out) {
      if (s.page !== 'incident' || !s.lir) return;
      if (!s.lir.incident.startedAt) return;
      const down = !p.wire.linkAt(t) && !p.wire.linkAt(t - margin);
      // Three signs of life (one every 2 s) that did not come.
      const silent = p.wire.silentSince !== undefined && t - p.wire.lastHeard > 6000 + margin;
      if (p.wire.link.length && (down || silent)) {
        if (s.lir.link === 'connected' || s.link === 'connected') out({ requirement: '8.1, 6.6', rule: 'own-connection', key: 'says-connected', sentence: `${p.name} has no connection, but the page says it is connected.`, expected: 'Reconnecting, with a notice that the data is old', observed: s.linkText || s.lir.link });
        else if (!s.banner) out({ requirement: '8.1, 6.6', rule: 'own-connection', key: 'no-banner', sentence: `${p.name} has no connection and there is no notice about it.`, expected: 'A notice that what they see may be old', observed: 'Nothing' });
      }
      if (settled && (s.lir.link !== 'connected' || s.banner)) out({ requirement: '8.3', rule: 'own-connection', key: 'says-down', sentence: `${p.name} has a good connection, but the page says it has none.`, expected: 'Connected', observed: s.banner ?? s.lir.link });
    },
  },
  {
    name: 'freshness-drones',
    protects: '8.1, FR-3.2',
    says: 'Every label about a drone is right: marker, card, details, every reading. Old is never called live.',
    run(v, out) {
      const { scene, p, s, t, margin } = v;
      if (!s.lir || s.page !== 'incident') return;
      const late = lateOf(s);
      const whole = (id: string): Set<FreshnessState> => {
        const gone = droneSourceGone(scene, id, t);
        if (gone && p.wire.linkAt(t) && !p.wire.silentSince) return new Set(gone === 'unavailable' ? ['unavailable'] : ['disconnected', 'unavailable']);
        return acceptable((x) => rawDrone(p, id, x, late), t, margin, turnsOf(p, id));
      };
      for (const d of s.lir.drones) {
        if (!d.attached) continue;
        const ok = whole(d.id);
        const l = p.wire.link.at(-1);
        const why = `line ${l?.v ? 'up' : 'down'} for ${l ? secs(t - l.t) : '?'}, the page says “${s.lir.link}”, clock of the page ${secs(s.lir.at - t)} off`;
        freshness(v, out, `${d.name} on the map`, '8.1, FR-2.3', d.freshness, ok, why);
        freshness(v, out, `${d.name} in the list`, '8.1, FR-3.2', s.cards.find((c) => c.id === d.id)?.label, ok);
        const mark = s.markers.find((m) => m.title === d.name);
        const word = mark && /(Live|Delayed|Stale|Disconnected|Unavailable)/i.exec(mark.text)?.[1]?.toLowerCase();
        freshness(v, out, `The marker of ${d.name}`, '8.1, FR-2.3', word, ok);
      }
      const id = s.detail?.drone;
      if (!id || !s.lir.drones.some((d) => d.id === id && d.attached)) return;
      const all = whole(id);
      freshness(v, out, `The heading of the details of ${id}`, '8.1, FR-3.2', s.detail?.fresh, all);
      for (const r of s.readings) {
        const gone = droneSourceGone(scene, id, t);
        const [a] = r.key.split('.') as [string];
        const ok = gone && p.wire.linkAt(t) && !p.wire.silentSince ? new Set<FreshnessState>([gone, 'unavailable']) : acceptable(
                // A drone that does not report this field (yet) has nothing to show for it, however fresh the rest is.
                (x) => (hasField(p, id, r.key, x) ? rawTelemetry(p, id, a, x, late) : [...rawTelemetry(p, id, a, x, late), 'unavailable']),
                t,
                margin,
                turnsOf(p, id),
              );
        // A field the drone no longer reports is old or unavailable, even when its group still arrives.
        const dropped = scene.fieldGoneSince(r.key);
        // Unless it is reported again: then it is judged like any other.
        if (dropped !== undefined && !hasField(p, id, r.key, t)) {
          if (t - dropped > 5000 + margin) freshness(v, out, `${r.key} of ${id}, which the drone no longer reports,`, '8.1, FR-3.3', r.fresh, new Set(['stale', 'unavailable', 'disconnected']));
          continue;
        }
        freshness(v, out, `${r.key} of ${id}`, '8.1, FR-3.2', r.fresh, ok);
      }
    },
  },
  {
    name: 'freshness-video',
    protects: '8.1, 6.6',
    says: 'The video label agrees with whether the picture really moves.',
    run(v, out) {
      const { scene, p, s, t, margin } = v;
      const shown = s.lir?.video;
      if (!shown || s.page !== 'incident' || !s.video) return;
      if (shown.paused) {
        if (shown.freshness === 'live' || s.video.fresh === 'live') out({ requirement: '8.1', rule: 'freshness', key: 'fresh|paused', sentence: 'A paused video is labelled live.', expected: 'Anything but live', observed: shown.freshness });
        return;
      }
      const ok = acceptable((x) => rawVideo(p, s, (l) => scene.truth.clock.fromLocal(l), x, streamCut(scene, s.video!.drone, x)), t, margin);
      freshness(v, out, `The video of ${s.video.drone}`, '8.1, 6.6', s.video.fresh, ok, motion(s));
      freshness(v, out, `The video of ${s.video.drone} (page state)`, '8.1, 6.6', shown.freshness, ok, motion(s));
      if (s.watch && s.video.fresh === 'live' && isBlank(scene.clips, s.watch)) out({ requirement: 'FR-2.3, 8.1', rule: 'video-blank', key: 'blank', sentence: 'The video is labelled live but shows an empty picture.', expected: 'The view of the drone', observed: 'One plain colour' });
    },
  },
  {
    name: 'freshness-people',
    protects: '8.1, 6.6',
    says: 'Every label about a person is right. Somebody who went silent is never shown as live.',
    run(v, out) {
      const { scene, p, s, t, margin } = v;
      if (!s.lir || s.page !== 'incident') return;
      for (const x of s.lir.people) {
        const name = x.id === p.id ? `${x.name}'s own position` : `The position of ${x.name}`;
        let ok = acceptable((u) => rawPerson(p, x.id, u, lateOf(s)), t, margin, turnsOf(p, x.id));
        // Our own knowledge of when that phone lost its line. Independent of what the server says.
        const cut = scene.diary.people.get(x.id)?.cuts.at(-1);
        if (cut && cut.to === undefined && x.id !== p.id) {
          const silent = t - cut.from;
          if (silent > 15_000 + margin) ok = new Set<FreshnessState>(['stale', 'disconnected', 'unavailable']);
          else if (silent > 7000 + margin) ok = new Set([...ok].filter((k) => k !== 'live'));
          if (ok.size === 0) ok = new Set<FreshnessState>(['delayed', 'stale', 'disconnected']);
        }
        const got = p.wire.locations.get(x.id)?.at(-1);
        const why = got ? `newest position from ${secs(t - got.serverTs)} ago, here ${secs(t - got.arrived)} ago; clock of the page ${secs(s.lir.at - t)} off` : 'no position yet';
        freshness(v, out, `${name} on the map`, '8.1, FR-2.2', x.freshness, ok, why);
        freshness(v, out, `${name} in the list`, '8.1, FR-2.2', s.people.find((c) => c.id === x.id)?.fresh, ok, why);
        const mark = s.markers.find((m) => m.title === x.name);
        const word = mark && /(Live|Delayed|Stale|Disconnected|Unavailable)/i.exec(mark.text.replace(x.name, ''))?.[1]?.toLowerCase();
        freshness(v, out, `The marker of ${x.name}`, '8.1, FR-2.2', word, ok);
      }
    },
  },
  {
    name: 'place-drones',
    protects: 'FR-2.3',
    says: 'Every drone is drawn where it really was within the time its label allows.',
    run({ scene, s: here, prev }, out) {
      // Judged on the look before: the page can hear of a step of the simulator before our own snapshot does.
      const { s, t } = prev ?? { s: here, t: 0 };
      const margin = marginOf(scene, s);
      if (prev) for (const d of s.lir?.drones ?? []) {
        if (!d.drawn || !d.attached) continue;
        const label = d.freshness === 'unavailable' ? 'stale' : d.freshness;
        if (scene.truth.hasGap(t - 6000, t)) continue;
        const off = droneError(scene.truth, d.id, d.drawn, label, t, margin);
        if (off > METRES) out({ requirement: 'FR-2.3, 8.1', rule: 'drone-place', key: `place|${d.id}`, sentence: `${d.name} is drawn ${Math.round(off)} m away from where it was, and labelled “${d.freshness}”.`, expected: `Near ${fmt(scene.truth.between(d.id, t, t).at(-1))}`, observed: fmt(d.drawn) });
      }
      // The marker on the page itself, not only what the page says about it.
      for (const d of here.lir?.drones ?? []) {
        const m = here.markers.filter((x) => x.title === d.name);
        if (d.drawn && m.length > 1) out({ requirement: 'FR-2.3', rule: 'drone-twice', key: `twice|${d.id}`, sentence: `${d.name} is on the map ${m.length} times.`, expected: 'Once', observed: String(m.length) });
      }
    },
  },
  {
    name: 'place-people',
    protects: 'FR-2.2',
    says: 'Every person is drawn where their phone really was within the time their label allows.',
    run({ scene, s, t, margin }, out) {
      for (const x of s.lir?.people ?? []) {
        if (!x.drawn) continue;
        const fact = scene.diary.people.get(x.id);
        if (!fact || fact.places.length === 0) continue;
        const label = x.freshness === 'unavailable' ? 'stale' : x.freshness;
        const off = personError(scene.diary, x.id, x.drawn, label, t, margin);
        if (off > METRES) out({ requirement: 'FR-2.2, 8.1', rule: 'person-place', key: `place|${x.id}`, sentence: `${x.name} is drawn ${Number.isFinite(off) ? `${Math.round(off)} m` : 'far'} away from where they were, and labelled “${x.freshness}”.`, expected: `Near ${fmt(fact.places.at(-1)!.at)}`, observed: fmt(x.drawn) });
      }
    },
  },
  {
    name: 'map-order',
    protects: 'FR-2.2, FR-2.3',
    says: 'What is further north or east in the world is further up or right on the screen.',
    run({ scene, s, t }, out) {
      if (!s.lir) return;
      const placed: Placed[] = [];
      for (const d of s.lir.drones) {
        const real = scene.truth.now(d.id);
        if (d.drawn && d.freshness === 'live' && real) placed.push({ name: d.name, x: d.drawn.x, y: d.drawn.y, real });
      }
      for (const x of s.lir.people) {
        const f = scene.diary.people.get(x.id);
        const place = f?.places.at(-1);
        if (x.drawn && x.freshness === 'live' && place && t - place.t > 8000) placed.push({ name: x.name, x: x.drawn.x, y: x.drawn.y, real: place.at });
      }
      // A drone flies 10 m/s in simulated time and may be 3.5 s old on the screen.
      const wrong = wrongOrder(placed, 35 * (scene.truth.latest?.speed ?? 1));
      if (wrong) out({ requirement: 'FR-2.3, FR-2.2', rule: 'map-order', key: 'order', sentence: `The map is misleading: ${wrong}.`, expected: 'The same order as in the world', observed: wrong });
      for (const d of s.lir.drones) {
        const m = s.markers.find((x) => x.title === d.name);
        if (m && d.drawn && s.stall < 100 && Math.hypot(m.x - d.drawn.x, m.y - d.drawn.y) > 40) out({ requirement: 'FR-2.3', rule: 'marker-seen', key: `seen|${d.id}`, sentence: `The marker people see for ${d.name} is not where the map has it.`, expected: `${Math.round(d.drawn.x)}, ${Math.round(d.drawn.y)} px`, observed: `${Math.round(m.x)}, ${Math.round(m.y)} px` });
      }
    },
  },
  {
    name: 'telemetry',
    protects: 'FR-3.2, FR-3.3',
    says: 'Numbers shown for a drone are numbers of that drone, as recent as their label says.',
    run({ scene, prev }, out) {
      if (!prev) return;
      const { s, t } = prev;
      const margin = marginOf(scene, s);
      if (!s.lir || s.page !== 'incident') return;
      // Our own copy of the raw topics comes over a socket. When the machine is so busy that messages are late,
      // we cannot say what is current, so only the fields of the snapshot are judged then.
      const usable = !scene.diary.faultNear(t, 8000, SOCKET_FAULTS) && scene.truth.silentFor() < 1000 && s.stall + s.lag < 300 && !scene.hiccup(t, 3000);
      const id = s.detail?.drone;
      if (id && scene.truth.exists(id)) {
        for (const r of s.readings) {
          if (r.fresh === 'unavailable' || !r.value) continue;
          const c = checkReading(scene.truth, id, r.key, r.value, r.fresh, t, margin, usable);
          if (c && !c.ok) out({ requirement: 'FR-3.2, 8.1', rule: 'telemetry', key: `value|${r.key}`, sentence: `The ${r.key.split('.').at(-1)!.replaceAll('_', ' ')} shown for ${id} is not its own current value (labelled “${r.fresh}”).`, expected: c.real, observed: r.value });
        }
      }
      for (const c of s.cards) {
        const b = /battery\s+(\d+(?:\.\d+)?)\s*%/i.exec(c.text)?.[1];
        const label = (s.lir.drones.find((d) => d.id === c.id)?.freshness ?? 'stale') as FreshnessState;
        if (!b || !scene.truth.exists(c.id)) continue;
        const worst = c.label && freshnessRank(c.label as FreshnessState) > freshnessRank(label) ? (c.label as FreshnessState) : label;
        const r = checkReading(scene.truth, c.id, 'battery.percent', `${b} %`, worst, t, margin, usable);
        if (r && !r.ok) out({ requirement: 'FR-3.2, 8.1', rule: 'telemetry', key: `card|${c.id}`, sentence: `The battery in the list is wrong for ${c.id} (labelled “${c.label}”).`, expected: r.real, observed: `${b} %` });
      }
    },
  },
  {
    name: 'video-right-drone',
    protects: 'FR-2.3, FR-3.2',
    says: 'The picture shown under the name of a drone comes from that drone.',
    run({ scene, s }, out) {
      if (!s.video || !s.watch || !s.lir?.video || s.lir.video.paused) return;
      if (s.detail && s.detail.drone !== s.video.drone) out({ requirement: 'FR-3.2', rule: 'video-drone', key: 'detail', sentence: 'The details and the video are about different drones.', expected: s.detail.drone, observed: s.video.drone });
      if (s.lir.video.droneId !== s.video.drone) out({ requirement: 'FR-3.2', rule: 'video-drone', key: 'state', sentence: 'The page itself does not agree which drone the video is from.', expected: s.lir.video.droneId, observed: s.video.drone });
      const c = whichClip(scene.clips, s.watch);
      if (c && c.clip !== clipOf(s.video.drone)) {
        const real = scene.world.fleet.find((d) => clipOf(d) === c.clip) ?? `clip ${c.clip}`;
        out({ requirement: 'FR-2.3, FR-3.2', rule: 'video-drone', key: `picture|${s.video.drone}`, sentence: `The video under the name ${s.video.drone} is really the view of ${real}.`, expected: `The view of ${s.video.drone}`, observed: `The view of ${real} (${c.votes} pictures, similarity ${c.score.toFixed(2)})` });
      }
    },
  },
  {
    name: 'people-list',
    protects: 'FR-1.4',
    says: 'Everybody who is in the incident is in the list once, under their own name, with the right presence. Nobody else is.',
    run({ scene, p, s, t, settled }, out) {
      if (!s.lir || s.page !== 'incident') return;
      const seen = new Map<string, number>();
      for (const x of s.lir.people) seen.set(x.id, (seen.get(x.id) ?? 0) + 1);
      const cards = new Map<string, number>();
      for (const c of s.people) cards.set(c.id, (cards.get(c.id) ?? 0) + 1);
      for (const [id, n] of [...seen, ...cards]) if (n > 1) out({ requirement: 'FR-1.4', rule: 'person-once', key: `twice|${id}`, sentence: `${scene.diary.name(id)} is in the list ${n} times.`, expected: 'Once', observed: `${n} times` });
      if (!settled) return;
      for (const f of scene.diary.people.values()) {
        const x = s.lir.people.find((q) => q.id === f.id);
        const lastMove = Math.max(f.joinedAt, ...f.leftAt, ...f.rejoinedAt, ...f.cuts.flatMap((c) => [c.from, c.to ?? 0]));
        if (t - lastMove < SETTLE_MS + 1000) continue;
        if (!x) {
          out({ requirement: 'FR-1.4', rule: 'person-missing', key: `missing|${f.id}`, sentence: `${p.name} does not see that ${f.name} is in the incident.`, expected: `${f.name} in the list`, observed: 'Not there' });
          continue;
        }
        if (x.name !== f.name || (f.team && x.team !== f.team)) out({ requirement: 'FR-1.4', rule: 'person-right', key: `name|${f.id}`, sentence: `${f.name} is shown as somebody else.`, expected: `${f.name}, ${f.team ?? 'no team'}`, observed: `${x.name}, ${x.team ?? 'no team'}` });
        const who = scene.persons.find((q) => q.id === f.id);
        const cut = f.cuts.at(-1);
        const want = f.status === 'left' ? 'left' : !who ? undefined : cut && cut.to === undefined ? (cut.kind === 'cut' ? 'disconnected' : undefined) : who.expectLive && who.wire.goodFor(t) > SETTLE_MS ? 'connected' : undefined;
        if (want && x.presence !== want) out({ requirement: 'FR-1.4', rule: 'presence', key: `presence|${f.id}|${want}`, sentence: `${p.name} sees ${f.name} as “${x.presence}”, but ${f.name} is ${want}.`, expected: want, observed: x.presence });
        const card = s.people.find((c) => c.id === f.id);
        if (card && card.presence !== x.presence) out({ requirement: 'FR-1.4', rule: 'presence', key: `card|${f.id}`, sentence: `The card of ${f.name} does not agree with the map.`, expected: x.presence, observed: card.presence });
      }
      for (const x of s.lir.people) if (!scene.diary.people.has(x.id) && !scene.joining) out({ requirement: 'FR-1.4, 8.4', rule: 'person-unknown', key: `unknown|${x.id}`, sentence: 'There is somebody in the list who never joined.', expected: 'Only people who joined', observed: x.name });
      // "3 here · 1 disconnected · 1 left": the first number may or may not include who is disconnected, both read well.
      const n = (k: string): number => s.lir!.people.filter((x) => x.presence === k).length;
      const part = (word: string): number | undefined => (s.tally ? (m => (m ? Number(m[1]) : undefined))(new RegExp(`(\\d+)\\s+${word}`).exec(s.tally)) : undefined);
      const here = part('here');
      const ok = (here === undefined || here === n('connected') || here === n('connected') + n('disconnected')) && (part('disconnected') ?? 0) === n('disconnected') && (part('left') ?? 0) === n('left');
      if (s.tally && !ok) out({ requirement: '6.1', rule: 'head-count', key: 'tally', sentence: 'The head count does not match the list.', expected: `${n('connected')} connected, ${n('disconnected')} disconnected, ${n('left')} left`, observed: s.tally });
    },
  },
  {
    name: 'same-as-done',
    protects: 'FR-4.1 to FR-4.4, FR-2.4',
    says: 'What was confirmed is on every entitled screen, once, as it was done. Private stays private. Nothing appears that nobody did.',
    run({ scene, p, s, settled }, out) {
      if (!s.lir || s.page !== 'incident') return;
      screenAgainstDiary(scene, p, s.lir, (f) => {
        // While a screen is catching up only "too much" counts, never "not yet".
        if (settled || /twice|private|unknown/.test(f.key)) out(f);
      });
      const ids = new Map<string, number>();
      for (const m of s.messages) ids.set(m.id, (ids.get(m.id) ?? 0) + 1);
      for (const [id, n] of ids) if (n > 1) out({ requirement: 'FR-4.2', rule: 'message-once', key: `dom|${id}`, sentence: 'One message is in the list twice.', expected: 'Once', observed: short(s.messages.find((m) => m.id === id)!.text, 80) });
    },
  },
  {
    name: 'urgent-on-top',
    protects: '6.4, FR-4.2',
    says: 'An urgent order somebody has not answered is on top of everything, readable, and can be answered.',
    run({ scene, p, s, t, settled }, out) {
      if (s.page !== 'incident') return;
      const mine = scene.diary.said.filter((m) => m.urgent && m.recipients.includes(p.id) && !m.acks.some((a) => a.by === p.id));
      const due = mine.filter((m) => m.outcome === 'sure' && t - (m.confirmed ?? t) > SETTLE_MS);
      const u = s.urgent;
      if (!u) {
        if (settled && due.length) out({ requirement: '6.4', rule: 'urgent-shown', key: `missing|${due.at(-1)!.text}`, sentence: `${p.name} gets no alarm for an urgent order.`, expected: `“${due.at(-1)!.text}” over the whole screen until it is answered`, observed: 'No alarm' });
        return;
      }
      const which = scene.diary.said.find((m) => u.text.includes(m.text));
      if (which && !mine.includes(which)) {
        const acked = which.acks.find((a) => a.by === p.id);
        if (!acked || t - acked.at > SETTLE_MS) out({ requirement: '6.4', rule: 'urgent-wrong', key: `wrong|${which.text}`, sentence: acked ? `${p.name} is asked again to answer an order they have already answered.` : `${p.name} gets an urgent order that was not for them.`, expected: 'No alarm', observed: which.text });
      }
      if (!which) out({ requirement: '6.4', rule: 'urgent-text', key: 'text', sentence: 'The alarm does not show the text of the order.', expected: due.at(-1)?.text ?? 'The order', observed: short(u.text, 100) });
      if (!u.onTop || !u.inView) out({ requirement: '6.4', rule: 'urgent-top', key: 'top', sentence: 'The urgent order is covered or partly off the screen.', expected: 'On top, fully visible', observed: u.onTop ? 'Partly off the screen' : 'Something lies over it' });
      if (!u.canPress) out({ requirement: '6.4', rule: 'urgent-press', key: 'press', sentence: 'The button to answer the urgent order cannot be pressed.', expected: 'A free button', observed: 'It is covered or switched off' });
      // WCAG 2.2 AA: 3:1 for text of 24 px and more. Below 18 px an order is not readable at arm's length on a phone.
      if (u.textPx < 18 || u.contrast < (u.textPx >= 24 ? 3 : 4.5)) out({ requirement: '6.4, 8.2', rule: 'urgent-read', key: 'read', sentence: 'The urgent order is hard to read.', expected: 'At least 18 px, contrast 4.5 (3 from 24 px)', observed: `${u.textPx} px, contrast ${u.contrast.toFixed(1)}` });
    },
  },
  {
    name: 'honest-sending',
    protects: '6.4, FR-4.2',
    says: 'A message is not called sent while the line is down.',
    run({ scene, p, s, t, margin }, out) {
      for (const m of s.messages) {
        if (!m.mine || m.delivery !== 'sent') continue;
        const deed = scene.diary.said.find((x) => x.by === p.id && m.text.includes(x.text));
        const down = p.wire.linkAt(t) === false && p.wire.linkAt(t - margin) === false;
        if (deed && deed.outcome === 'pending' && down && !p.wire.heardText(deed.text)) out({ requirement: '6.4, 8.3', rule: 'honest-sending', key: `sent|${deed.text}`, sentence: `${p.name} is told that a message was sent while there is no connection.`, expected: 'Waiting', observed: `“${deed.text}”: sent` });
      }
    },
  },
  {
    name: 'no-sideways-scroll',
    protects: '8.2',
    says: 'The page never scrolls sideways.',
    run({ s }, out) {
      if (s.overflow > 1) out({ requirement: '8.2', rule: 'sideways', key: 'overflow', sentence: 'The page is wider than the screen.', expected: 'No sideways scrolling', observed: `${s.overflow} px too wide` });
    },
  },
];
