import { compass } from './geometry.js';
import type { Audience, IncidentEvent, Purpose } from './incident.js';
import type { IncidentState } from './incident-reducer.js';

export const PURPOSE_LABEL: Record<Purpose, string> = {
  danger: 'Danger',
  nogo: 'No-go',
  staging: 'Staging point',
  access: 'Access route',
  person: 'Person',
  search: 'Search sector',
  other: 'Marker',
};

export const STATUS_LABEL: Record<string, string> = {
  standby: 'On the ground',
  taking_off: 'Taking off',
  in_flight: 'In flight',
  landing: 'Returning to dock',
};

const ALERT_TEXT: Record<string, string> = {
  LOW_BATTERY: 'battery is low, its view will end soon',
  CRITICAL_BATTERY: 'battery is critical, it is landing now',
  RETURNING: 'is returning to its dock, its view is about to end',
  TAKEOFF: 'took off',
  LANDED: 'landed',
};

export function alertText(code: string, fallback = ''): string {
  return ALERT_TEXT[code] ?? fallback;
}

export function personName(s: IncidentState, id: string): string {
  return s.participants[id]?.name ?? 'Someone';
}

export function audienceText(s: IncidentState, a: Audience): string {
  if (a.kind === 'all') return 'everyone';
  if (a.kind === 'team') return a.team;
  return a.ids.map((id) => personName(s, id)).join(', ');
}

export type EventGroup = 'incident' | 'people' | 'drones' | 'map' | 'reports' | 'messages' | 'requests' | 'system';

export function eventGroup(e: IncidentEvent): EventGroup {
  const t = e.type;
  if (t === 'sim.event') return e.data.kind === 'flight_status' ? 'drones' : 'system';
  if (t.startsWith('incident') || t === 'owner.changed') return 'incident';
  if (t.startsWith('participant')) return 'people';
  if (t.startsWith('drone')) return 'drones';
  if (t.startsWith('annotation')) return 'map';
  if (t.startsWith('report')) return 'reports';
  if (t.startsWith('message')) return 'messages';
  return 'requests';
}

/** Noise that a timeline hides unless asked: positions, samples and receipts. */
export function isRoutine(e: IncidentEvent): boolean {
  return e.type === 'drone.sample' || e.type === 'participant.location' || e.type === 'message.receipt' || e.type === 'report.photo';
}

/** What a message, report or request was about, in words. */
const about = (l: { label: string } | undefined) => (l ? ` [about: ${l.label}]` : '');

/** Says so when something waited for a connection, because the order of events may depend on it (§6.8). */
const waited = (e: IncidentEvent) => {
  if (e.madeAt === undefined) return '';
  const s = Math.round((e.serverTs - e.madeAt) / 1000);
  return ` (done ${s < 90 ? `${s} s` : `${Math.round(s / 60)} min`} before it arrived)`;
};

/** One plain sentence per event, for the catch-up timeline and the review. `s` is the state after the event. */
export function describe(e: IncidentEvent, s: IncidentState): string {
  return sentence(e, s) + waited(e);
}

function sentence(e: IncidentEvent, s: IncidentState): string {
  const who = e.actor.name;
  const drone = (id: string) => s.drones[id]?.name ?? id;
  const person = 'data' in e && 'participantId' in e.data ? personName(s, e.data.participantId) : '';
  switch (e.type) {
    case 'incident.started':
      return `${who} started the incident “${e.data.name}”`;
    case 'incident.ended':
      return `${who} ended the incident`;
    case 'incident.area':
      return `${who} ${(s.area?.changes ?? 1) > 1 ? 'changed' : 'set'} the incident area (${Math.round(e.data.radiusM)} m around the centre)${e.data.note ? `: ${e.data.note}` : ''}`;
    case 'participant.joined':
      return `${e.data.name}${e.data.team ? ` (${e.data.team})` : ''} joined`;
    case 'participant.rejoined':
      return `${person} came back`;
    case 'participant.updated':
      return `${person} ${e.data.team ? `is now with ${e.data.team}` : 'changed their details'}`;
    case 'participant.connected':
      return `${person} connected`;
    case 'participant.disconnected':
      return `${person} lost connection`;
    case 'participant.left':
      return `${person} left the incident`;
    case 'participant.location':
      return `${person} was at ${e.data.position.lat.toFixed(5)}, ${e.data.position.lng.toFixed(5)}`;
    case 'participant.location_off':
      return `${person} stopped sharing their position`;
    case 'participant.alert':
      if (e.data.kind === 'recovered') return `${person} is reporting again`;
      return e.data.kind === 'silent' ? `No signal from ${person}` : `${person} has not moved`;
    case 'owner.changed':
      return `${who} handed the incident over to ${personName(s, e.data.to)}`;
    case 'drone.attached':
      return `${e.data.name} was added to the incident`;
    case 'drone.detached':
      return `${e.data.name} ${e.data.reason === 'removed' ? 'is no longer available' : 'was taken out of the incident'}`;
    case 'drone.sample': {
      const d = e.data;
      const parts = [
        d.status && (STATUS_LABEL[d.status] ?? d.status).toLowerCase(),
        d.height !== undefined && `${Math.round(d.height)} m up`,
        d.yaw !== undefined && `looking ${compass(d.yaw)}`,
        d.battery !== undefined && `battery ${Math.round(d.battery)}%`,
      ];
      return `${drone(d.deviceId)}: ${parts.filter(Boolean).join(', ')}`;
    }
    case 'drone.alert':
      return `${drone(e.data.deviceId)} ${alertText(e.data.code, e.data.message)}`;
    case 'sim.event':
      if (e.data.kind === 'offline') return 'Drone link lost: no drone data is coming in';
      if (e.data.kind === 'online') return 'Drone link restored';
      if (e.data.kind === 'flight_status') return `${drone(e.data.deviceId ?? '')}: ${(STATUS_LABEL[e.data.detail] ?? e.data.detail).toLowerCase()}`;
      return `Simulator fault ${e.data.kind === 'fault' ? 'on' : 'cleared'}: ${e.data.detail}`;
    case 'annotation.created':
      return `${who} marked ${PURPOSE_LABEL[e.data.purpose].toLowerCase()}: ${e.data.label}${e.data.assignedTeam ? ` (for ${e.data.assignedTeam})` : ''}`;
    case 'annotation.updated':
      return `${who} changed ${PURPOSE_LABEL[e.data.purpose].toLowerCase()}: ${e.data.label} (version ${e.data.version})`;
    case 'annotation.removed':
      return `${who} removed ${e.data.label}`;
    case 'report.created':
      return `${who} reported: ${e.data.note}${about(e.data.link)}`;
    case 'report.photo':
      return `${who}'s photo arrived`;
    case 'message.sent':
      return `${who} to ${audienceText(s, e.data.audience)}${e.data.urgent ? ' (urgent)' : ''}: ${e.data.body}${about(e.data.context)}`;
    case 'message.receipt': {
      const verb = e.data.state === 'ack' ? 'acknowledged' : e.data.state === 'read' ? 'read' : 'received';
      return `${person} ${verb} “${s.messages[e.data.messageId]?.body ?? 'a message'}”`;
    }
    case 'request.created': {
      const what = e.data.kind === 'stay' ? 'stay on' : e.data.kind === 'show' ? 'show' : 'look at';
      return `${who} asked the drone team to ${what} ${e.data.link?.label ?? 'a place'}${e.data.note ? `: ${e.data.note}` : ''}`;
    }
    case 'request.updated':
      return `${who} ${e.data.status === 'done' ? 'finished' : e.data.status === 'acknowledged' ? 'is working on' : 'reopened'} a request to the drone team`;
  }
}
