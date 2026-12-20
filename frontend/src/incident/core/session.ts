import type { CreateIncidentRequest, CreateIncidentResponse, InviteInfo, JoinRequest, ReviewResponse, SessionGrant } from '@cockpit/protocol';
import { config } from '../../config';
import { bug } from '../../bugs';
import { readJson, writeJson } from './util';

export interface StoredSession extends SessionGrant {
  name: string;
  team?: string;
}

const key = (inviteToken: string) => `lir.session.${inviteToken}`;

/** Kept on the device, so a reload or a closed tab comes back as the same person (FR-1.4). */
export const sessions = {
  get: (invite: string): StoredSession | null => (bug('B11') ? null : readJson<StoredSession | null>(key(invite), null)),
  set: (invite: string, s: StoredSession) => writeJson(key(invite), s),
  clear: (invite: string) => writeJson(key(invite), undefined),
};

export interface MyIncident {
  incidentId: string;
  name: string;
  inviteToken: string;
  reviewToken: string;
  startedAt: number;
}

/** Incidents started from this cockpit. The links live here, not behind an open API. */
export const myIncidents = {
  list: (): MyIncident[] => readJson<MyIncident[]>('lir.mine', []),
  add: (i: MyIncident) => writeJson('lir.mine', [i, ...myIncidents.list().filter((x) => x.incidentId !== i.incidentId)].slice(0, 20)),
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${config.apiUrl}/api${path}`, init);
  } catch {
    throw new ApiError(0, 'no connection');
  }
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new ApiError(res.status, body.error ?? `request failed (${res.status})`);
  return body;
}

const post = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export const api = {
  create: (b: CreateIncidentRequest) => call<CreateIncidentResponse>('/incidents', post(b)),
  invite: (token: string) => call<InviteInfo>(`/incidents/invite/${encodeURIComponent(token)}`),
  join: (b: JoinRequest) => call<SessionGrant>('/incidents/join', post(b)),
  review: (token: string) => call<ReviewResponse>(`/review/${encodeURIComponent(token)}`),
  otherDrones: (session: string) => call<Array<{ id: string; name: string }>>('/incident/other-drones', { headers: { authorization: `Bearer ${session}` } }),
  endAsOperator: (reviewToken: string) => call('/incidents/end', post({ reviewToken })),
  devices: () => call<{ devices: Array<{ id: string; name: string; type: string }> }>('/devices'),
  recordUrl: (token: string) => `${config.apiUrl}/api/review/${encodeURIComponent(token)}/record.jsonl`,

  uploadPhoto: (session: string, reportId: string, image: Blob) =>
    call(`/incident/photos/${reportId}`, { method: 'PUT', headers: { authorization: `Bearer ${session}`, 'content-type': image.type }, body: image }),

  async photo(access: { session?: string; review?: string }, photoId: string): Promise<Blob> {
    const path = access.review ? `/review/${encodeURIComponent(access.review)}/photos/${photoId}` : `/incident/photos/${photoId}`;
    const res = await fetch(`${config.apiUrl}/api${path}`, access.session ? { headers: { authorization: `Bearer ${access.session}` } } : {});
    if (!res.ok) throw new ApiError(res.status, 'photo unavailable');
    return res.blob();
  },

  async videoAnswer(session: string, deviceId: string, offer: string, signal: AbortSignal): Promise<string> {
    const res = await fetch(`${config.apiUrl}/api/incident/video/${encodeURIComponent(deviceId)}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${session}`, 'content-type': 'application/sdp' },
      body: offer,
      signal,
    });
    if (!res.ok) throw new ApiError(res.status, 'video unavailable');
    return res.text();
  },
};
