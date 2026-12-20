/**
 * Runs inside the page before the product starts. It only looks; it changes nothing the person sees,
 * except for two things a test may ask for: a phone clock that is wrong, and video packets that are lost.
 */
export interface ProbeOptions {
  /** The phone's clock is wrong by this much. */
  clockSkewMs?: number;
  /** Lets the test cut the video of this one person (media goes past the WebSocket and the HTTP stack). */
  videoCuttable?: boolean;
}

export interface VideoWatch {
  /** Real time, ms. */
  now: number;
  width: number;
  /** When the picture last became a different picture. */
  lastChange: number;
  /** When this <video> was first seen with a picture. */
  since: number;
  /** Times the picture changed, newest last. */
  changes: number[];
  /** Latest pictures, 16x9 grey, about two a second. */
  frames: { t: number; px: number[] }[];
}

declare global {
  interface Window {
    __qa: {
      now(): number;
      stall(withinMs: number): number;
      /** When this page really took in its last live messages: local time, and the server time inside. */
      got: { t: number; ts: number }[];
      video(): VideoWatch | null;
      media: boolean;
    };
    __lir?: { read(): unknown };
  }
}

export function probe(o: ProbeOptions): void {
  const RealDate = Date;
  const now = RealDate.now.bind(RealDate);
  if (o.clockSkewMs) {
    const skew = o.clockSkewMs;
    class SkewedDate extends RealDate {
      constructor(...a: unknown[]) {
        if (a.length === 0) super(now() + skew);
        else super(...(a as [number]));
      }
      static override now(): number {
        return now() + skew;
      }
    }
    (globalThis as { Date: unknown }).Date = SkewedDate;
  }

  // How long the page could not do anything (busy machine). Labels cannot be newer than that.
  const gaps: { t: number; ms: number }[] = [];
  let last = now();
  setInterval(() => {
    const t = now();
    if (t - last > 150) gaps.push({ t, ms: t - last - 50 });
    if (gaps.length > 50) gaps.shift();
    last = t;
  }, 50);

  // The moment the page itself reads a live message. Between our interceptor and the page a busy machine can
  // lose half a second, and the delay a label depends on ends here.
  const got: { t: number; ts: number }[] = [];
  const data = Object.getOwnPropertyDescriptor(MessageEvent.prototype, 'data');
  if (data?.get) {
    const read = data.get;
    Object.defineProperty(MessageEvent.prototype, 'data', {
      ...data,
      get(this: MessageEvent) {
        const v: unknown = read.call(this);
        if (typeof v === 'string' && v.startsWith('42/incident,["l')) {
          const ts = Number(/"serverTs":(\d+)/.exec(v)?.[1] ?? 0);
          if (ts && !got.some((x) => x.ts === ts)) got.push({ t: now(), ts });
          if (got.length > 60) got.shift();
        }
        return v;
      },
    });
  }

  // Our own judgement of "is the picture moving", ten times a second.
  const c = document.createElement('canvas');
  c.width = 16;
  c.height = 9;
  const g = c.getContext('2d', { willReadFrequently: true });
  let el: HTMLVideoElement | null = null;
  let drone = '';
  let ref: number[] | null = null;
  let watch: VideoWatch | null = null;
  setInterval(() => {
    const v = document.querySelector<HTMLVideoElement>('[data-testid=drone-video-player]');
    const d = v?.closest<HTMLElement>('[data-testid=drone-video]')?.dataset['drone'] ?? '';
    if (v !== el || d !== drone) {
      el = v;
      drone = d;
      ref = null;
      watch = null;
    }
    if (!v || !g || !v.videoWidth || v.readyState < 2) return;
    try {
      g.drawImage(v, 0, 0, 16, 9);
      const p = g.getImageData(0, 0, 16, 9).data;
      const px: number[] = [];
      for (let i = 0; i < p.length; i += 4) px.push(Math.round(0.3 * p[i]! + 0.59 * p[i + 1]! + 0.11 * p[i + 2]!));
      const t = now();
      watch ??= { now: t, width: 0, lastChange: t, since: t, changes: [], frames: [] };
      watch.now = t;
      watch.width = v.videoWidth;
      // A still picture that is encoded again and again flickers by 1 or 2 grey levels; the slowest
      // half second in the clips differs by more than 7.
      const diff = ref ? px.reduce((s, x, i) => s + Math.abs(x - ref![i]!), 0) / px.length : 99;
      if (diff > 3) {
        ref = px;
        watch.lastChange = t;
        watch.changes.push(t);
        if (watch.changes.length > 60) watch.changes.shift();
      }
      if (t - (watch.frames.at(-1)?.t ?? 0) > 450) {
        watch.frames.push({ t, px });
        if (watch.frames.length > 8) watch.frames.shift();
      }
    } catch {
      // The picture cannot be read right now.
    }
  }, 100);

  window.__qa = {
    now,
    got,
    stall: (within) => gaps.filter((x) => now() - x.t < within).reduce((s, x) => s + x.ms, 0),
    video: () => watch,
    media: true,
  };

  if (o.videoCuttable && 'createEncodedStreams' in RTCRtpReceiver.prototype) {
    const Real = RTCPeerConnection;
    const Wrapped = function (cfg?: RTCConfiguration) {
      const pc = new Real({ ...cfg, encodedInsertableStreams: true } as RTCConfiguration);
      pc.addEventListener('track', (e) => {
        const s = (e.receiver as unknown as { createEncodedStreams(): { readable: ReadableStream; writable: WritableStream } }).createEncodedStreams();
        void s.readable
          .pipeThrough(new TransformStream({ transform: (f, out) => (window.__qa.media ? out.enqueue(f) : undefined) }))
          .pipeTo(s.writable)
          .catch(() => undefined);
      });
      return pc;
    } as unknown as typeof RTCPeerConnection;
    Wrapped.prototype = Real.prototype;
    Wrapped.generateCertificate = Real.generateCertificate.bind(Real);
    window.RTCPeerConnection = Wrapped;
  }
}
