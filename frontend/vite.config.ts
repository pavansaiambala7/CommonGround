/// <reference types="vitest" />
import { createRequire } from 'node:module';
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import cesium from 'vite-plugin-cesium';

// cesium may be hoisted to the workspace root; resolve its real location so the
// plugin can serve/copy Build/Cesium regardless of where node_modules lives.
const require = createRequire(import.meta.url);
const cesiumRoot = path.dirname(require.resolve('cesium/package.json'));
const cesiumBuildRootPath = path.join(cesiumRoot, 'Build');
const cesiumBuildPath = path.join(cesiumBuildRootPath, 'Cesium/');

// The plugin normally puts the whole of Cesium.js (about 5 MB) and its stylesheet on every page. Only the cockpit
// needs the globe, so it is bundled with the cockpit's own chunk and nothing is added to index.html.
const cesiumForCockpit = { ...cesium({ rebuildCesium: true, cesiumBuildRootPath, cesiumBuildPath }), transformIndexHtml: undefined };

export default defineConfig({
  plugins: [react(), cesiumForCockpit],
  server: { port: 5173 },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test-setup.ts'],
  },
});
