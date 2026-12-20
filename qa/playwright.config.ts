import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: ['scenarios/**/*.spec.ts', 'soak/**/*.spec.ts', 'selftest/**/*.spec.ts'],
  outputDir: process.env.QA_WORK ?? '.cache/work',
  // Faults and drones are shared by the whole stack: one scenario at a time, and never a silent second try.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 150_000,
  reporter: [['./reporter/reporter.ts']],
  use: {
    browserName: 'chromium',
    channel: 'chrome',
    headless: true,
    launchOptions: {
      // Asking the graphics card for a video encoder takes seconds in Chrome on Windows. We only watch video.
      args: ['--disable-accelerated-video-encode'],
    },
    trace: { mode: 'retain-on-failure', screenshots: false, snapshots: true, sources: false },
  },
});
