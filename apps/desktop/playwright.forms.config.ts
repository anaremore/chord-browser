import { defineConfig } from '@playwright/test';

/**
 * The password detector's corpus suite (test/forms; S17 §13 layer 2): Playwright's own
 * Chromium, headless, no Electron and no window. `pnpm --filter @chord/desktop test:forms`.
 *
 * Two projects, run as two CI jobs: `corpus` (DuckDuckGo's corpus, Chord's fixtures, the agent)
 * and `ttw` (Bitwarden's test-the-web, whose build runs a third party's packages, so its job
 * shares no cache a release restores). Locally both run; `--project ttw` picks one.
 */
export default defineConfig({
  testDir: 'test/forms',
  outputDir: 'test-results/forms-output',
  // Chromium's throwaway profiles go in the run's temp folder, under the test temp base (#364), as every suite's do.
  globalSetup: './test/run-temp.ts',
  timeout: 60_000,
  // Two at a time (#660): each test makes its own page, no port or file is shared, and the corpus job went from ~9 to
  // ~15 minutes on one worker.
  workers: 2,
  reporter: process.env['CI'] ? [['list'], ['github']] : 'list',
  use: { browserName: 'chromium', headless: true },
  projects: [
    // A file's tests spread over the workers too: agent.spec.ts alone is most of the job.
    { name: 'corpus', testIgnore: /ttw\.spec\.ts$/, fullyParallel: true },
    { name: 'ttw', testMatch: /ttw\.spec\.ts$/ },
  ],
});
