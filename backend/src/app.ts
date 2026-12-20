import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import { INCIDENT_NAMESPACE } from '@cockpit/protocol';
import type { Command, CommandAck } from '@cockpit/protocol';
import { controlRouter } from './control/router.js';
import { FaultController } from './control/faults.js';
import { SimClient } from './control/sim-client.js';
import { VideoController } from './control/video.js';
import { IncidentManager } from './incident/manager.js';
import { incidentRouter } from './incident/router.js';
import { RetainedStore } from './socket/retained.js';
import { attachSocket } from './socket/server.js';

export interface AppOptions {
  simSharedSecret: string;
  simUrl: string;
  /** When set, the cockpit's own socket needs it (a cookie set by the proxy, see deploy/Caddyfile). Unset on a laptop. */
  operatorKey?: string;
  corsOrigin: string[];
  orgId: string;
  videoApiUrl: string;
  videoRtspInternal: string;
  videoWhepPublicUrl: string;
  videoSampleFiles: string[];
  /** WHEP address as the backend sees it. Defaults to the public one. */
  videoWhepInternalUrl?: string;
  /** Where incident records are kept. Defaults to a throwaway folder (tests). */
  dataDir?: string;
}

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

/** Invite, session and review links are keys. They must not end up in a log file. */
const hideTokens = (s: string) => s.replace(/[A-Za-z0-9_-]{32,}/g, (t) => `${t.slice(0, 4)}…`);

export function createApp(opts: AppOptions) {
  const app = express();
  const httpServer = createServer(app);
  const retained = new RetainedStore();
  const sim = new SimClient(opts.simUrl);
  const startedAt = Date.now();
  let simConnected = false;
  let faults: FaultController | undefined;
  let incidents: IncidentManager | undefined;

  const hub = attachSocket(httpServer, {
    simSharedSecret: opts.simSharedSecret,
    ...(opts.operatorKey ? { operatorKey: opts.operatorKey } : {}),
    corsOrigin: opts.corsOrigin,
    retained,
    onCommand: async (cmd: Command): Promise<CommandAck> => {
      try {
        return await sim.command(cmd);
      } catch (e) {
        return { ok: false, error: (e as Error).message };
      }
    },
    onSimStatus: (connected) => {
      simConnected = connected;
      incidents?.simStatus(connected);
    },
    faults: () => faults,
    observe: (msg, ts) => incidents?.observe(msg, ts),
    relay: (msg, ts) => incidents?.relay(msg, ts),
  });

  incidents = new IncidentManager({
    dataDir: opts.dataDir ?? mkdtempSync(join(tmpdir(), 'incidents-')),
    throughFaults: hub.throughFaults,
  });
  incidents.attach(hub.io.of(INCIDENT_NAMESPACE));

  const video = new VideoController({
    apiUrl: opts.videoApiUrl,
    rtspInternal: opts.videoRtspInternal,
    whepPublicUrl: opts.videoWhepPublicUrl,
    sampleFiles: opts.videoSampleFiles,
    orgId: opts.orgId,
    publish: hub.publish,
  });

  faults = new FaultController({
    kickClients: hub.kickClients,
    kickSimulator: hub.kickSimulator,
    video,
    droneIds: async () => (await sim.devices()).filter((d) => d.type === 'drone').map((d) => d.id),
    onChange: (kind, detail) => incidents?.fault(kind, detail),
  });

  app.use(cors({ origin: opts.corsOrigin.includes('*') ? '*' : opts.corsOrigin }));
  app.use(express.json());
  app.use((req, _res, next) => {
    if (req.method !== 'GET') console.log(`[backend] ${req.method} ${hideTokens(req.path)} from ${req.ip} ua=${(req.get('user-agent') ?? '').slice(0, 40)} ref=${hideTokens(req.get('referer') ?? '-')}`);
    next();
  });

  app.get('/api/health', async (_req, res) => {
    res.json({
      status: 'ok',
      simulator: simConnected ? 'connected' : 'disconnected',
      video: (await video.isUp()) ? 'up' : 'down',
      uptime: Math.round((Date.now() - startedAt) / 1000),
    });
  });

  app.get('/api/devices', async (_req, res) => {
    try {
      const devices = await sim.devices();
      res.json({ devices, orgId: opts.orgId });
    } catch (e) {
      res.status(502).json({ error: (e as Error).message });
    }
  });

  app.use('/api/control', controlRouter(sim, video, faults));
  app.use('/api', incidentRouter(incidents, opts.videoWhepInternalUrl ?? opts.videoWhepPublicUrl));

  app.get('/dashboard', (_req, res) => res.sendFile(join(publicDir, 'dashboard.html')));
  app.use('/dashboard', express.static(publicDir));
  app.get('/', (_req, res) => res.redirect('/dashboard'));

  return { app, httpServer, io: hub.io, publish: hub.publish, sim, video, retained, faults, incidents };
}
