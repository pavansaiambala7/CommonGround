import { API, WHEP } from './config.ts';

/**
 * Is the stream of this drone really there? Asked at the video server itself, the way any player does.
 * The session this opens is closed again at once.
 */
const OFFER = [
  'v=0',
  'o=- 1 1 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'a=group:BUNDLE 0',
  'm=video 9 UDP/TLS/RTP/SAVPF 102',
  'c=IN IP4 0.0.0.0',
  'a=rtcp:9 IN IP4 0.0.0.0',
  'a=ice-ufrag:qaqa',
  'a=ice-pwd:qaqaqaqaqaqaqaqaqaqaqaqa',
  `a=fingerprint:sha-256 ${Array.from({ length: 32 }, (_, i) => (i + 16).toString(16).toUpperCase()).join(':')}`,
  'a=setup:actpass',
  'a=mid:0',
  'a=recvonly',
  'a=rtcp-mux',
  'a=rtpmap:102 H264/90000',
  'a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f',
  '',
].join('\r\n');

export async function streamReady(deviceId: string, auth?: string): Promise<{ ready: boolean; status: number; text: string }> {
  const url = `${WHEP}/${deviceId}/whep`;
  const headers: Record<string, string> = { 'content-type': 'application/sdp' };
  if (auth) headers['authorization'] = auth;
  try {
    const r = await fetch(url, { method: 'POST', headers, body: OFFER, signal: AbortSignal.timeout(6000) });
    const text = await r.text();
    const at = r.headers.get('location');
    if (r.status === 201 && at) await fetch(new URL(at, url), { method: 'DELETE' }).catch(() => undefined);
    return { ready: r.status === 201, status: r.status, text: text.slice(0, 200) };
  } catch (e) {
    return { ready: false, status: 0, text: String(e) };
  }
}

/** Asks the product for the video of a drone, with somebody's session, the way their page does. Answers the status. */
export async function askVideo(deviceId: string, token: string): Promise<number> {
  const r = await fetch(`${API}/incident/video/${deviceId}`, { method: 'POST', headers: { 'content-type': 'application/sdp', authorization: `Bearer ${token}` }, body: OFFER });
  await r.text();
  return r.status;
}
