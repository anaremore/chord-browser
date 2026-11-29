import { describe, expect, it } from 'vitest';
import { aggregate, parseFlaky, platformOf, report } from '../ci/flaky-week.mjs';

describe('parseFlaky', () => {
  it('reads flaky-summary’s annotation: its job, where the test is, and its title without the error', () => {
    expect(parseFlaky({ title: 'Flaky (windows-latest-2of3): assistant-acting.spec.ts:708', message: 'a long task: earlier updates fold — Error: expect(locator).toBeVisible() failed' })).toEqual({
      job: 'windows-latest-2of3',
      where: 'assistant-acting.spec.ts:708',
      title: 'a long task: earlier updates fold',
    });
  });

  it('a job-less one too, and nothing for any other annotation', () => {
    expect(parseFlaky({ title: 'Flaky: a.spec.ts:1', message: 'a test' })).toEqual({ job: '', where: 'a.spec.ts:1', title: 'a test' });
    expect(parseFlaky({ title: 'apps/desktop/test/e2e/perf.spec.ts took 7.7m', message: 'x' })).toBeNull();
    expect(parseFlaky({ title: null, message: 'x' })).toBeNull();
  });
});

describe('platformOf', () => {
  it.each([
    ['windows-latest-2of3', 'windows-latest'],
    ['ubuntu-24.04-x11-1of4', 'ubuntu-24.04-x11'],
    ['macos-26-1of2', 'macos-26'],
    ['windows-latest-perfof1', 'windows-latest'],
    ['', ''],
  ])('%s is %s', (job, platform) => expect(platformOf(job)).toBe(platform));
});

describe('aggregate and report', () => {
  const hits = [
    { run: 1, at: '2026-11-28T10:00:00Z', job: 'windows-latest-2of3', where: 'a.spec.ts:5', title: 'a, old title' },
    { run: 2, at: '2026-11-29T10:00:00Z', job: 'windows-latest-1of3', where: 'a.spec.ts:5', title: 'a' },
    { run: 2, at: '2026-11-29T10:00:00Z', job: 'macos-26-1of2', where: 'a.spec.ts:5', title: 'a' },
    { run: 3, at: '2026-11-27T10:00:00Z', job: 'ubuntu-24.04-x11-4of4', where: 'b.spec.ts:9', title: 'b' },
  ];

  it('adds a test’s flakes up across jobs and runs: how many, which platforms and runs, its latest title and date', () => {
    expect(aggregate(hits)).toEqual([
      { where: 'a.spec.ts:5', title: 'a', count: 3, platforms: ['macos-26', 'windows-latest'], runs: [1, 2], last: '2026-11-29T10:00:00Z' },
      { where: 'b.spec.ts:9', title: 'b', count: 1, platforms: ['ubuntu-24.04-x11'], runs: [3], last: '2026-11-27T10:00:00Z' },
    ]);
  });

  it('reports a table, most often first, or says there were none', () => {
    const text = report(aggregate(hits), { days: 7, branch: 'main', runs: 12 });
    expect(text).toContain('### Flaky E2E tests on main, the last 7 days (12 runs)');
    expect(text.indexOf('`a.spec.ts:5`')).toBeLessThan(text.indexOf('`b.spec.ts:9`'));
    expect(text).toContain('| 3 | `a.spec.ts:5` | a | macos-26, windows-latest | 2026-11-29 |');
    expect(report([], { days: 7, branch: 'main', runs: 0 })).toContain('None: every test passed on its first try, or failed both.');
  });
});
