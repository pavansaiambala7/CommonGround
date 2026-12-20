import { io, type Socket } from 'socket.io-client';
import {
  INCIDENT_EVENTS as EV,
  INCIDENT_NAMESPACE,
  type IncidentAck,
  type IncidentCommand,
  type IncidentEvent,
  type InitPayload,
  type LiveLocation,
  type LiveSample,
  type LocationUpdate,
} from '@cockpit/protocol';
import { config } from '../../config';
import { useIncident } from './store';

/** The server says something at least every 2 s. Quiet for this long means the link is gone, whatever TCP thinks. */
const QUIET_MS = 5000;
/** …and after this long it is quicker to dial again than to wait. */
const REDIAL_MS = 9000;
const ACK_TIMEOUT_MS = 6000;
const REJECTED_RETRY_MS = 1500;
const SLOW_RTT_MS = 1200;

export interface ConnectionHooks {
  onEvent: (e: IncidentEvent) => void;
  onReady: (missed: IncidentEvent[]) => void;
}

/** One participant's link to one incident. Owns reconnecting; everything it learns goes into the store. */
export class IncidentConnection {
  private socket: Socket;
  private heard = 0;
  private timers: ReturnType<typeof setInterval>[] = [];
  private bestRtt = Number.POSITIVE_INFINITY;
  private rtts: number[] = [];
  private closed = false;

  constructor(
    token: string,
    rejoin: boolean,
    private hooks: ConnectionHooks,
  ) {
    const st = useIncident;
    let wantRejoin = rejoin;
    this.socket = io(`${config.apiUrl}${INCIDENT_NAMESPACE}`, {
      auth: (cb) => cb({ token, lastSeq: st.getState().state.lastSeq, rejoin: wantRejoin }),
      // WebSocket first: on a slow phone link the polling handshake costs several round trips.
      transports: ['websocket', 'polling'],
      tryAllTransports: true,
      reconnectionDelay: 500,
      reconnectionDelayMax: 3000,
      timeout: 8000,
      forceNew: true,
    });
    const s = this.socket;

    s.onAny(() => {
      this.heard = Date.now();
      if (!st.getState().hearing) st.setState({ hearing: true });
    });

    s.on(EV.INIT, (p: InitPayload) => {
      wantRejoin = false;
      if (st.getState().clockOffset === 0) st.setState({ clockOffset: p.serverNow - Date.now() });
      const { missed } = st.getState().applyInit(p);
      st.setState({ link: 'connected', hearing: true });
      void this.syncClock(3);
      this.hooks.onReady(missed);
    });
    s.on(EV.EVENT, (e: IncidentEvent) => {
      if (st.getState().applyEvent(e)) this.hooks.onEvent(e);
    });
    s.on(EV.LIVE, (b: LiveSample[]) => st.getState().applyLive(b));
    s.on(EV.LOCATION, (l: LiveLocation) => st.getState().applyLocation(l));
    s.on(EV.SIM, ({ online }: { online: boolean }) => st.setState({ simOnline: online }));
    s.on(EV.ENDED, ({ endedAt }: { endedAt: number }) => {
      st.setState({ link: 'ended', endedAt });
      this.close();
    });

    s.on('connect_error', (err) => {
      if (err.message === 'ended' || err.message === 'left') {
        st.setState({ link: err.message });
        return this.close();
      }
      this.lost();
      // The server turned us away; socket.io does not retry that by itself.
      if (!s.active) setTimeout(() => this.redial(), REJECTED_RETRY_MS);
    });
    s.on('disconnect', (reason) => {
      if (this.closed) return;
      this.lost();
      if (reason === 'io server disconnect') setTimeout(() => this.redial(), 300);
    });

    this.timers.push(
      setInterval(() => this.watch(), 500),
      setInterval(() => st.getState().tick(), 250),
      setInterval(() => void this.syncClock(1), 5000),
    );
    window.addEventListener('offline', this.networkGone);
    window.addEventListener('online', this.networkBack);
  }

  private lost = () => {
    const s = useIncident.getState();
    if (s.link === 'connected') useIncident.setState({ link: 'reconnecting', hearing: false });
    s.tick();
  };

  /** The device says it has no network. The socket may still survive a short gap, so only stop trusting what is shown:
   *  the next thing the server says puts that right by itself. */
  private networkGone = () => {
    useIncident.setState({ hearing: false });
    useIncident.getState().tick();
  };

  /** Always dial again: the old socket may look open and be dead. Whatever was missed is replayed. */
  private networkBack = () => {
    if (this.closed) return;
    if (this.socket.connected) this.socket.disconnect();
    this.socket.connect();
  };

  private redial = () => {
    if (!this.closed && !this.socket.connected) this.socket.connect();
  };

  private watch(): void {
    if (!this.socket.connected) return;
    const quiet = Date.now() - this.heard;
    if (quiet > QUIET_MS && useIncident.getState().hearing) useIncident.setState({ hearing: false });
    if (quiet > REDIAL_MS) {
      this.heard = Date.now();
      this.lost();
      this.socket.disconnect();
      this.socket.connect();
    }
  }

  /** Best of several round trips gives the clock offset; the typical one tells us how good the link is. */
  private async syncClock(rounds: number): Promise<void> {
    for (let i = 0; i < rounds; i++) {
      const t0 = Date.now();
      try {
        const server = (await this.socket.timeout(8000).emitWithAck(EV.TIME, t0)) as number;
        const rtt = Date.now() - t0;
        this.rtts = [...this.rtts, rtt].slice(-5);
        const typical = [...this.rtts].sort((a, b) => a - b)[Math.floor(this.rtts.length / 2)];
        // The best round trip ages, so a phone whose clock was corrected later is not stuck with an old offset.
        this.bestRtt *= 1.05;
        if (rtt <= this.bestRtt * 1.2) {
          this.bestRtt = Math.min(rtt, this.bestRtt);
          useIncident.setState({ clockOffset: Math.round(server + rtt / 2 - Date.now()) });
        }
        useIncident.setState({ slow: typical > SLOW_RTT_MS });
      } catch {
        return;
      }
    }
  }

  get ready(): boolean {
    return this.socket.connected && useIncident.getState().link === 'connected';
  }

  async send(c: IncidentCommand): Promise<IncidentAck> {
    return (await this.socket.timeout(ACK_TIMEOUT_MS).emitWithAck(EV.CMD, c)) as IncidentAck;
  }

  locate(u: LocationUpdate): void {
    if (this.ready) this.socket.emit(EV.LOCATION, u);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.timers.forEach(clearInterval);
    window.removeEventListener('offline', this.networkGone);
    window.removeEventListener('online', this.networkBack);
    this.socket.disconnect();
  }
}
