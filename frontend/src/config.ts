export type MapTiles = 'google' | 'osm';
export type MapTerrain = 'world' | 'flat';

declare global {
  interface Window {
    __config?: { apiUrl?: string; whepUrl?: string; orgId?: string; mapTiles?: string; mapTerrain?: string; ionToken?: string; bugFlags?: string };
  }
}

const w = typeof window !== 'undefined' ? window.__config ?? {} : {};

function asMapTerrain(v: string | undefined): MapTerrain {
  return v === 'flat' ? 'flat' : 'world';
}

function asMapTiles(v: string | undefined): MapTiles {
  return v === 'osm' ? 'osm' : 'google';
}

/** A phone that opened http://192.168.1.20:4010 must call that machine too, not its own "localhost". */
function reachable(url: string): string {
  if (typeof location === 'undefined' || /^(localhost|127\.0\.0\.1|)$/.test(location.hostname)) return url;
  return url.replace(/\/\/(localhost|127\.0\.0\.1)(?=[:/]|$)/, `//${location.hostname}`);
}

export const config = {
  apiUrl: reachable(w.apiUrl ?? import.meta.env.VITE_API_URL ?? 'http://localhost:4000'),
  whepUrl: reachable(w.whepUrl ?? import.meta.env.VITE_WHEP_URL ?? 'http://localhost:8889'),
  orgId: w.orgId ?? import.meta.env.VITE_ORG_ID ?? 'flytbase',
  mapTiles: asMapTiles(w.mapTiles ?? import.meta.env.VITE_MAP_TILES),
  /** `world` = Cesium World Terrain (falls back to flat if it cannot load), `flat` = ellipsoid. */
  mapTerrain: asMapTerrain(w.mapTerrain ?? import.meta.env.VITE_MAP_TERRAIN),
  /** Optional Cesium ion token; empty uses the token bundled with CesiumJS. */
  /** Injected bugs for the testing demo; always empty in normal use. */
  bugFlags: String(w.bugFlags ?? import.meta.env.VITE_BUG_FLAGS ?? ''),
  ionToken: w.ionToken ?? import.meta.env.VITE_CESIUM_ION_TOKEN ?? '',
};
