import { defineConfig } from '@playwright/test';

/**
 * Demo screen recordings for the Chord YouTube video (test/video), not part of
 * the E2E suite. Run inside the Linux container via `node scripts/dev/record-demos.mjs`.
 */
export default defineConfig({
  testDir: 'test/video',
  outputDir: 'test-results',
  globalSetup: './test/run-temp.ts',
  timeout: 3 * 60_000,
  workers: 1,
  reporter: 'list',
});
