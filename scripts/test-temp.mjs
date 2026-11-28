// Where tests and the QA scripts make their throwaway folders (#364): one place, so none land on the system drive by
// accident. vitest.setup.ts (each unit test file's folder) and apps/desktop/test/run-temp.ts (each E2E run's) point
// TEMP/TMP/TMPDIR inside this base, so a test's own os.tmpdir() lands there too, and both sweep what a killed run left.
//
// - CHORD_TEST_TEMP, when it's set (the owner's machine: Z:\Temp\chord-tests).
// - On CI, the system temp folder, as before.
// - Otherwise the worktree's own .tmp/tests (gitignored): a shell without CHORD_TEST_TEMP (an agent's, a subagent's,
//   a fresh terminal) no longer fills C:'s temp folder.

import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/** The checkout this script is in. */
const REPO = resolve(import.meta.dirname, '..');

/** The folder test and QA temp folders go in. `env` and `repo` for tests. */
export function testTempBase(env = process.env, repo = REPO) {
  if (env['CHORD_TEST_TEMP']) return env['CHORD_TEST_TEMP'];
  if (env['CI']) return tmpdir();
  return join(repo, '.tmp', 'tests');
}
