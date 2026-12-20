import { api } from './session';

const RETRY_MS = 1000;
const NO_FRAMES_MS = 3000;
const SAMPLE_MS = 400;
const W = 48;
const H = 27;
/** Mean brightness change per pixel (0–255) below which two pictures count as the same one. */
export const SAME_PICTURE = 0.35;
/** After a reconnect the first picture is new to us but may be as old as the last one. Only movement proves it is live. */
export const PROOF_AFTER_RECONNECT = 2;

export interface VideoStatus {
  link: 'connecting' | 'up' | 'down';
  /** When the picture last changed (local clock). A connection that is up proves nothing about this. */
  pictureAt: number | null;
}

/** Small greyscale copy of what is on screen right now. */
export function thumbnail(video: HTMLVideoElement, ctx: CanvasRenderingContext2D): Uint8Array | null {
  if (video.readyState < 2 || video.videoWidth === 0) return null;
  ctx.drawImage(video, 0, 0, W, H);
  const { data } = ctx.getImageData(0, 0, W, H);
  const out = new Uint8Array(W * H);
  for (let i = 0; i < out.length; i++) out[i] = (data[i * 4] * 77 + data[i * 4 + 1] * 150 + data[i * 4 + 2] * 29) >> 8;
  return out;
}

export function difference(a: Uint8Array, b: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

function iceReady(pc: RTCPeerConnection): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 2000);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState !== 'complete') return;
      clearTimeout(timer);
      resolve();
    });
  });
}

/** One drone's picture in one <video>. Keeps retrying until stop(); reports link and picture separately. */
export class DroneVideo {
  private pc: RTCPeerConnection | null = null;
  private stopped = false;
  private abort = new AbortController();
  private retry: ReturnType<typeof setTimeout> | undefined;
  private timer: ReturnType<typeof setInterval>;
  private status: VideoStatus = { link: 'connecting', pictureAt: null };
  private last: Uint8Array | null = null;
  private proofNeeded = 0;
  private frameTime = -1;
  private frameAt = Date.now();
  private ctx: CanvasRenderingContext2D;

  constructor(
    private session: string,
    private deviceId: string,
    private el: HTMLVideoElement,
    private onStatus: (s: VideoStatus) => void,
  ) {
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    this.ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    this.timer = setInterval(() => this.look(), SAMPLE_MS);
    void this.connect();
  }

  private set(p: Partial<VideoStatus>): void {
    this.status = { ...this.status, ...p };
    this.onStatus(this.status);
  }

  private look(): void {
    const now = Date.now();
    if (this.el.currentTime !== this.frameTime) {
      this.frameTime = this.el.currentTime;
      this.frameAt = now;
    }
    const t = this.status.link === 'up' ? thumbnail(this.el, this.ctx) : null;
    if (t) {
      const first = !this.last;
      if (first || difference(t, this.last!) > SAME_PICTURE) {
        this.last = t;
        if (!first && this.proofNeeded > 0) this.proofNeeded--;
        if (this.proofNeeded === 0) this.set({ pictureAt: now });
      }
      // Frames stopped arriving although the connection says it is fine: dial again.
      if (now - this.frameAt > NO_FRAMES_MS) this.drop();
    }
  }

  private drop(): void {
    if (this.stopped || this.retry) return;
    // srcObject stays, so the last picture remains visible behind the "frozen" notice.
    this.pc?.close();
    this.pc = null;
    if (this.status.pictureAt !== null) {
      this.last = null;
      this.proofNeeded = PROOF_AFTER_RECONNECT;
    }
    this.set({ link: 'down' });
    this.retry = setTimeout(() => {
      this.retry = undefined;
      void this.connect();
    }, RETRY_MS);
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    const pc = new RTCPeerConnection({ iceServers: [] });
    this.pc = pc;
    pc.addTransceiver('video', { direction: 'recvonly' });
    pc.ontrack = (e) => {
      if (this.stopped || this.pc !== pc) return;
      this.el.srcObject = e.streams[0] ?? new MediaStream([e.track]);
      void this.el.play().catch(() => undefined);
    };
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      if (pc.connectionState === 'connected') {
        this.frameAt = Date.now();
        this.set({ link: 'up' });
      } else if (['failed', 'disconnected', 'closed'].includes(pc.connectionState)) this.drop();
    };
    try {
      await pc.setLocalDescription(await pc.createOffer());
      await iceReady(pc);
      const answer = await api.videoAnswer(this.session, this.deviceId, pc.localDescription!.sdp, this.abort.signal);
      if (this.stopped || this.pc !== pc) return pc.close();
      await pc.setRemoteDescription({ type: 'answer', sdp: answer });
    } catch {
      if (this.pc === pc) this.drop();
    }
  }

  stop(): void {
    this.stopped = true;
    this.abort.abort();
    clearTimeout(this.retry);
    clearInterval(this.timer);
    this.pc?.close();
    this.pc = null;
    this.el.srcObject = null;
  }
}
