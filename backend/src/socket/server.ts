import type { Server as HttpServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { Server } from 'socket.io';
import { CLIENT_EVENTS, INCIDENT_NAMESPACE, SIM_EVENTS } from '@cockpit/protocol';
import type { Command, CommandAck, PublishMessage } from '@cockpit/protocol';
import type { RetainedStore } from './retained.js';
import type { FaultController } from '../control/faults.js';

export interface SocketDeps {
  simSharedSecret: string;
  operatorKey?: string;
  corsOrigin: string[];
  retained: RetainedStore;
  onCommand: (cmd: Command) => Promise<CommandAck>;
  onSimStatus: (connected: boolean) => void;
  /** Set after construction so the controller can kick sockets through the hub. */
  faults?: () => FaultController | undefined;
  /** Every message as it really arrived, before injected faults. */
  observe?: (msg: PublishMessage, serverTs: number) => void;
  /** Every message that is actually sent out, after injected faults. */
  relay?: (msg: PublishMessage, serverTs: number) => void;
}

export interface SocketHub {
  io: Server;
  publish: (msg: PublishMessage) => void;
  /** Runs `emit` the way telemetry is sent: maybe late, maybe never. */
  throughFaults: (topic: string, emit: () => void) => void;
  kickClients: () => void;
  kickSimulator: () => void;
}

export function attachSocket(httpServer: HttpServer, deps: SocketDeps): SocketHub {
  const origin = deps.corsOrigin.includes('*') ? '*' : deps.corsOrigin;
  const io = new Server(httpServer, {
    cors: { origin },
    // Notice a dead phone in seconds, and shrink the first big payload on a slow link.
    pingInterval: 8000,
    pingTimeout: 6000,
    perMessageDeflate: { threshold: 2048 },
  });

  const faults = () => deps.faults?.();

  const throughFaults = (topic: string, emit: () => void, kept?: () => void) => {
    const f = faults();
    if (f?.shouldDrop(topic)) return;
    kept?.();
    const delay = f?.delayFor() ?? 0;
    if (delay > 0) setTimeout(emit, delay);
    else emit();
  };

  const publish = (msg: PublishMessage) => {
    // The moment it reached us is the sample's age for everyone downstream, so stamp it before any delay.
    const serverTs = Date.now();
    deps.observe?.(msg, serverTs);
    throughFaults(
      msg.topic,
      () => {
        io.of('/').to(msg.topic).emit(msg.topic, msg.payload);
        deps.relay?.(msg, serverTs);
      },
      () => {
        if (!msg.topic.endsWith('/alerts')) deps.retained.set(msg.topic, msg.payload);
      },
    );
  };

  const browserNamespaces = [io.of('/'), io.of(INCIDENT_NAMESPACE)];
  for (const nsp of browserNamespaces) {
    nsp.use((_socket, next) => {
      if (faults()?.socketRefused()) return next(new Error('unavailable'));
      next();
    });
  }

  // This socket can fly drones. On a laptop it is open, as in the starter kit. On a public address only the operator may use it.
  const { operatorKey } = deps;
  if (operatorKey) {
    const want = Buffer.from(operatorKey);
    io.of('/').use((socket, next) => {
      const got = Buffer.from(/(?:^|;\s*)op=([^;]*)/.exec(socket.handshake.headers.cookie ?? '')?.[1] ?? '');
      next(got.length === want.length && timingSafeEqual(got, want) ? undefined : new Error('unauthorized'));
    });
  }

  io.of('/').on('connection', (socket) => {
    socket.on(CLIENT_EVENTS.SUBSCRIBE, ({ topic }: { topic: string }) => {
      if (typeof topic !== 'string') return;
      socket.join(topic);
      const last = deps.retained.get(topic);
      if (last !== undefined) socket.emit(topic, last);
    });

    socket.on(CLIENT_EVENTS.UNSUBSCRIBE, ({ topic }: { topic: string }) => {
      if (typeof topic === 'string') socket.leave(topic);
    });

    socket.on(CLIENT_EVENTS.COMMAND, async (cmd: Command, ack?: (a: CommandAck) => void) => {
      const reply = (a: CommandAck) => ack?.(a);
      if (!cmd || typeof cmd.deviceId !== 'string' || typeof cmd.type !== 'string') {
        return reply({ ok: false, error: 'invalid command' });
      }
      reply(await deps.onCommand(cmd));
    });
  });

  const sim = io.of('/sim');
  sim.use((socket, next) => {
    if (socket.handshake.auth?.secret !== deps.simSharedSecret) return next(new Error('unauthorized'));
    if (faults()?.simRefused()) return next(new Error('unavailable'));
    next();
  });
  sim.on('connection', (socket) => {
    deps.onSimStatus(true);
    socket.on(SIM_EVENTS.PUBLISH, (msg: PublishMessage) => {
      if (msg && typeof msg.topic === 'string') publish(msg);
    });
    socket.on('disconnect', () => deps.onSimStatus(sim.sockets.size > 0));
  });

  return {
    io,
    publish,
    throughFaults,
    kickClients: () => browserNamespaces.forEach((n) => n.disconnectSockets(true)),
    kickSimulator: () => sim.disconnectSockets(true),
  };
}
