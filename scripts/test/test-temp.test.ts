/**
 * #364: where tests (and the QA scripts) make their throwaway folders. CHORD_TEST_TEMP if it's set; on CI the system
 * temp folder, as before; elsewhere the worktree's own `.tmp/tests`, never C:'s temp folder from a shell without
 * CHORD_TEST_TEMP (an agent's, a subagent's). And every vitest and Playwright config goes through the setup that uses
 * it, and no dev script makes its folder in the system temp itself.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { testTempBase } from '../test-temp.mjs';

const repo = resolve(import.meta.dirname, '../..');

describe('the test temp base (#364)', () => {
  it.each([
    ['CHORD_TEST_TEMP set: it, on CI or not', { CHORD_TEST_TEMP: 'Z:\\Temp\\chord-tests', CI: 'true' }, 'Z:\\Temp\\chord-tests'],
    ['CI without it: the system temp folder, as before', { CI: 'true' }, tmpdir()],
    ['neither: the worktree’s own .tmp/tests', {}, join(repo, '.tmp', 'tests')],
  ])('%s', (_, env, base) => {
    expect(testTempBase(env, repo)).toBe(base);
  });

  it('.tmp/ is ignored by git', () => {
    expect(readFileSync(join(repo, '.gitignore'), 'utf8').split('\n')).toContain('.tmp/');
  });
});

describe('everything goes through it (#364)', () => {
  const read = (file: string) => readFileSync(join(repo, file), 'utf8');

  it('every vitest config runs vitest.setup.ts, and every Playwright config run-temp.ts', () => {
    const vitest = readdirSync(repo).filter((f) => /^vitest\..*config\.ts$/.test(f));
    expect(vitest.length).toBeGreaterThan(0);
    for (const file of vitest) expect(read(file), file).toContain("'./vitest.setup.ts'");
    const playwright = readdirSync(join(repo, 'apps/desktop')).filter((f) => /^playwright\..*config\.ts$/.test(f));
    expect(playwright.length).toBeGreaterThan(0);
    for (const file of playwright) expect(read(`apps/desktop/${file}`), file).toMatch(/run-temp\.ts/);
  });

  it('both setups and the dev scripts take their base from testTempBase, never os.tmpdir() themselves', () => {
    for (const file of ['vitest.setup.ts', 'apps/desktop/test/run-temp.ts']) expect(read(file), file).toContain('testTempBase(');
    const dev = readdirSync(join(repo, 'scripts/dev')).filter((f) => f.endsWith('.mjs'));
    for (const file of dev) expect(read(`scripts/dev/${file}`), `scripts/dev/${file}`).not.toMatch(/\btmpdir\(\)/);
  });
});
