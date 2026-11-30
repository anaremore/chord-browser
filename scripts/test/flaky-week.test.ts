import { describe, expect, it } from 'vitest';
import { aggregate, collect, isRateLimit, parseFlaky, platformOf, RateLimited, report } from '../ci/flaky-week.mjs';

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

describe('#515: line moves, partial results, rate limits, --json', () => {
  it('adds a test up across line moves (one file and title) and title changes (one file and line), listing its lines', () => {
    const rows = aggregate([
      { run: 1, at: '2026-11-24T10:00:00Z', job: 'windows-latest-1of3', where: 'assistant-acting.spec.ts:295', title: 'a long task' },
      { run: 2, at: '2026-11-26T10:00:00Z', job: 'windows-latest-1of3', where: 'assistant-acting.spec.ts:346', title: 'a long task' },
      { run: 3, at: '2026-11-28T10:00:00Z', job: 'macos-26-1of2', where: 'assistant-acting.spec.ts:406', title: 'a long task' },
      { run: 4, at: '2026-11-29T10:00:00Z', job: 'macos-26-1of2', where: 'assistant-acting.spec.ts:406', title: 'a long task, renamed' },
      { run: 5, at: '2026-11-29T11:00:00Z', job: 'macos-26-1of2', where: 'chords.spec.ts:69', title: 'a swipe' },
      { run: 6, at: '2026-11-29T12:00:00Z', job: 'macos-26-1of2', where: 'chords.spec.ts:404', title: 'another test' },
    ]);
    expect(rows.map((r) => [r.count, r.where, r.title])).toEqual([
      [4, 'assistant-acting.spec.ts:295, 346, 406', 'a long task, renamed'],
      [1, 'chords.spec.ts:404', 'another test'],
      [1, 'chords.spec.ts:69', 'a swipe'],
    ]);
  });

  const runs = [
    { databaseId: 1, headSha: 'a', createdAt: '2026-11-28T10:00:00Z' },
    { databaseId: 2, headSha: 'a', createdAt: '2026-11-28T11:00:00Z' },
    { databaseId: 3, headSha: 'b', createdAt: '2026-11-29T10:00:00Z' },
  ];
  const flaky = (where: string) => ({ title: `Flaky (windows-latest-1of3): ${where}`, message: 'a test' });

  it('keeps what it read when one check run’s annotations fail: the others add up, and the report names the gap', () => {
    const pauses: number[] = [];
    const result = collect({
      runs,
      checkRunsOf: (sha) => (sha === 'a' ? ['11', '12'] : ['21']),
      annotationsOf: (id) => {
        if (id === '12') throw new Error('gh: HTTP 502');
        return [flaky('a.spec.ts:5')];
      },
      pause: () => void pauses.push(1),
    });
    expect(result.hits).toHaveLength(2);
    expect(result.unread).toEqual({ commits: 0, checkRuns: 1 });
    expect(result.stopped).toBeNull();
    expect(pauses).toHaveLength(3);
    const text = report(aggregate(result.hits), { days: 7, branch: 'main', runs: 3, unread: result.unread, stopped: result.stopped });
    expect(text).toContain('**Not read:** 1 check run (a call failed). The table leaves them out.');
    expect(text).toContain('| 2 | `a.spec.ts:5` | a test |');
  });

  it('a commit whose check runs can’t be listed is counted too, and its runs are read once each commit', () => {
    const asked: string[] = [];
    const result = collect({
      runs,
      checkRunsOf: (sha) => {
        asked.push(sha);
        if (sha === 'b') throw new Error('gh: HTTP 500');
        return ['11'];
      },
      annotationsOf: () => [flaky('a.spec.ts:5')],
    });
    expect(asked).toEqual(['a', 'b']);
    expect(result.unread).toEqual({ commits: 1, checkRuns: 0 });
    expect(result.hits).toHaveLength(1);
  });

  it('a rate limit stops the look and keeps every hit read so far; the report says why', () => {
    let calls = 0;
    const result = collect({
      runs,
      checkRunsOf: () => ['11', '12', '13'],
      annotationsOf: () => {
        if (++calls === 3) throw new RateLimited('the API rate limit was reached (it resets at 12:00 UTC)');
        return [flaky('a.spec.ts:5')];
      },
    });
    expect(result.hits).toHaveLength(2);
    expect(result.stopped).toBe('the API rate limit was reached (it resets at 12:00 UTC)');
    const text = report(aggregate(result.hits), { days: 7, branch: 'main', runs: 3, unread: result.unread, stopped: result.stopped });
    expect(text).toContain('**Stopped early:** the API rate limit was reached (it resets at 12:00 UTC). The table is what was read before it.');
  });

  it('the budget is asked with the calls the annotations need, before any is made, and can stop it there', () => {
    const made: string[] = [];
    const result = collect({
      runs,
      checkRunsOf: (sha) => (sha === 'a' ? ['11', '12'] : ['21']),
      annotationsOf: (id) => (made.push(id), []),
      budget: (needed) => {
        throw new RateLimited(`${needed} calls are needed for the annotations, and 1 are left`);
      },
    });
    expect(made).toEqual([]);
    expect(result.stopped).toBe('3 calls are needed for the annotations, and 1 are left');
  });

  it('any other error is still thrown (a bug, not a gap)', () => {
    expect(() => collect({ runs, checkRunsOf: () => ['1'], annotationsOf: () => [{ title: 'Flaky: a.spec.ts:1', message: 'x' }], pause: () => { throw new TypeError('bug'); } })).toThrow(TypeError);
  });

  it.each([
    ['gh: API rate limit exceeded for user ID 1. (HTTP 403)', true],
    ['gh: You have exceeded a secondary rate limit (HTTP 403)', true],
    ['HTTP 429: Too Many Requests', true],
    ['HTTP 403: Resource not accessible by integration', false],
    ['HTTP 502: Bad Gateway', false],
  ])('%s is a rate limit: %s', (stderr, limited) => expect(isRateLimit(stderr)).toBe(limited));
});
