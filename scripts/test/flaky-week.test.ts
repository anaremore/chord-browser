import { describe, expect, it } from 'vitest';
import { aggregate, answerOf, collect, collectGraphql, GQL, isRateLimit, parseFlaky, platformOf, prOf, queryOf, RateLimited, report, withChangedSince } from '../ci/flaky-week.mjs';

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
    expect(text).toContain('| 3 | `a.spec.ts:5` | a | macos-26, windows-latest | 2026-11-29 | ? |');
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

describe('#538: GraphQL by default, REST as the fallback, the same hits either way', () => {
  // One fixture: two commits; the first with more check runs than a page holds (GQL.runs), one of them with more
  // annotations than a page (GQL.annotations); the second with two suites.
  const flakyAnnotation = (where: string, job = 'windows-latest-1of3') => ({ title: `Flaky (${job}): ${where}`, message: `${where} title — Error: x` });
  const other = (i: number) => ({ title: `perf.spec.ts took ${i}m`, message: 'x' });
  type Run = { databaseId: number; annotations: { title: string; message: string }[] };
  const fixture: Record<string, { suites: { runs: Run[] }[] }> = {
    aaaa: {
      suites: [
        {
          runs: Array.from({ length: GQL.runs + 3 }, (_, i) => ({
            databaseId: 100 + i,
            annotations:
              i === 0
                ? [other(1), other(2), other(3), other(4), other(5), flakyAnnotation('a.spec.ts:5'), flakyAnnotation('b.spec.ts:9')]
                : i === GQL.runs + 2
                  ? [flakyAnnotation('c.spec.ts:1', 'macos-26-1of2')]
                  : [],
          })),
        },
      ],
    },
    bbbb: { suites: [{ runs: [{ databaseId: 300, annotations: [flakyAnnotation('a.spec.ts:5', 'ubuntu-24.04-x11-1of4')] }] }, { runs: [{ databaseId: 301, annotations: [other(9)] }] }] },
  };
  const sha = (k: string) => k.repeat(10);
  const runs = [
    { databaseId: 1, headSha: sha('aaaa'), createdAt: '2026-11-28T10:00:00Z' },
    { databaseId: 2, headSha: sha('aaaa'), createdAt: '2026-11-28T11:00:00Z' },
    { databaseId: 3, headSha: sha('bbbb'), createdAt: '2026-11-29T10:00:00Z' },
  ];
  const commitOf = (oid: string) => fixture[oid.slice(0, 4)]!;
  type Request = { kind: string; oids?: string[]; id?: string; after?: string | null };

  /** A paged fake of GraphQL's answers, by node ids that name their place in the fixture; it lists what it was asked. */
  const graphql = () => {
    const asked: string[] = [];
    const page = <T>(all: readonly T[], size: number, after: string | null | undefined) => {
      const from = after ? Number(after) : 0;
      return { from, nodes: all.slice(from, from + size), hasNextPage: from + size < all.length, endCursor: String(from + size) };
    };
    const strip = <T>({ from: _from, ...rest }: { from: number } & T) => rest;
    const run = (oid: string, s: number, r: number) => {
      const it = commitOf(oid).suites[s]!.runs[r]!;
      return { id: `${oid}/${s}/${r}`, databaseId: it.databaseId, annotations: strip(page(it.annotations, GQL.annotations, null)) };
    };
    const runsPage = (oid: string, s: number, after: string | null | undefined) => {
      const p = page(commitOf(oid).suites[s]!.runs, GQL.runs, after);
      return { ...strip(p), nodes: p.nodes.map((_, i) => run(oid, s, p.from + i)) };
    };
    const suitesPage = (oid: string, after: string | null | undefined) => {
      const p = page(commitOf(oid).suites, GQL.suites, after);
      return { ...strip(p), nodes: p.nodes.map((_, i) => ({ id: `${oid}/${p.from + i}`, runs: runsPage(oid, p.from + i, null) })) };
    };
    const fetch = (request: Request): unknown => {
      asked.push(request.kind);
      if (request.kind === 'commits') return Object.fromEntries(request.oids!.map((oid) => [oid, { id: oid, suites: suitesPage(oid, null) }]));
      const [oid, s, r] = request.id!.split('/') as [string, string?, string?];
      if (request.kind === 'suites') return suitesPage(oid, request.after);
      if (request.kind === 'runs') return runsPage(oid, Number(s), request.after);
      return strip(page(commitOf(oid).suites[Number(s)]!.runs[Number(r)]!.annotations, GQL.annotations, request.after));
    };
    return { fetch, asked };
  };
  /** The REST way's calls over the same fixture: check runs with annotations, then each one's, whole. */
  const rest = {
    checkRunsOf: (oid: string) => commitOf(oid).suites.flatMap((s) => s.runs.filter((r) => r.annotations.length > 0).map((r) => String(r.databaseId))),
    annotationsOf: (id: string) => Object.values(fixture).flatMap((c) => c.suites.flatMap((s) => s.runs)).find((r) => String(r.databaseId) === id)!.annotations,
  };
  const throwing = (error: Error) => {
    throw error;
  };

  it('reads every page (check runs past the first page, annotations past theirs) and finds what the REST way finds', () => {
    const { fetch, asked } = graphql();
    const viaGraphql = collectGraphql({ runs, fetch });
    const viaRest = collect({ runs, ...rest });
    expect(viaGraphql.hits).toHaveLength(4);
    expect(viaGraphql.hits).toEqual(viaRest.hits);
    expect(viaGraphql.unread).toEqual({ commits: 0, checkRuns: 0 });
    // Both commits in one batch, then the next page of the first commit's check runs, and of its first run's annotations.
    expect(asked).toEqual(['commits', 'runs', 'annotations']);
    const same = { days: 7, branch: 'main', runs: 3 };
    expect(report(aggregate(viaGraphql.hits), same)).toBe(report(aggregate(viaRest.hits), same));
  });

  it('a page that fails is counted and skipped; a rate limit stops it with what it read', () => {
    const { fetch } = graphql();
    const failing = collectGraphql({ runs, fetch: (r: Request) => (r.kind === 'annotations' ? throwing(new Error('HTTP 502')) : fetch(r)) });
    expect(failing.unread).toEqual({ commits: 0, checkRuns: 1 });
    expect(failing.hits.map((h) => h.where)).toEqual(['c.spec.ts:1', 'a.spec.ts:5']);
    // One commit a query: the limit reached at the second commit's query keeps every hit of the first.
    const batch = GQL.commits;
    GQL.commits = 1;
    try {
      let queries = 0;
      const limited = collectGraphql({ runs, fetch: (r: Request) => (r.kind === 'commits' && ++queries === 2 ? throwing(new RateLimited('the GraphQL rate limit was reached')) : fetch(r)) });
      expect(limited.stopped).toBe('the GraphQL rate limit was reached');
      expect(limited.hits.map((h) => h.where)).toEqual(['a.spec.ts:5', 'b.spec.ts:9', 'c.spec.ts:1']);
    } finally {
      GQL.commits = batch;
    }
  });

  it('its queries: commits by id only (checked as hex), each list paged from its cursor, the rate limit asked each time', () => {
    const q = queryOf({ kind: 'commits', oids: ['a'.repeat(40)] }, 'anaremore/chord-browser');
    expect(q).toContain(`c0: object(oid: "${'a'.repeat(40)}")`);
    expect(q).toContain(`checkSuites(first: ${GQL.suites})`);
    expect(q).toContain(`checkRuns(first: ${GQL.runs})`);
    expect(q).toContain(`annotations(first: ${GQL.annotations})`);
    expect(q).toContain('rateLimit { cost remaining resetAt }');
    expect(() => queryOf({ kind: 'commits', oids: ['") { evil }'] }, 'a/b')).toThrow(/not a commit id/);
    expect(queryOf({ kind: 'runs', id: 'CS_1', after: 'Y3Vy' }, 'a/b')).toContain(`... on CheckSuite { checkRuns(first: ${GQL.runs}, after: "Y3Vy")`);
    expect(queryOf({ kind: 'annotations', id: 'CR_1', after: 'Y3Vy' }, 'a/b')).toContain(`... on CheckRun { annotations(first: ${GQL.annotations}, after: "Y3Vy")`);
  });

  it('reads GraphQL’s answer into pages', () => {
    const data = {
      repository: {
        c0: {
          id: 'C_1',
          checkSuites: {
            pageInfo: { hasNextPage: false, endCursor: 'x' },
            nodes: [{ id: 'CS_1', checkRuns: { pageInfo: { hasNextPage: true, endCursor: 'r1' }, nodes: [{ id: 'CR_1', databaseId: 7, annotations: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ title: 'Flaky: a.spec.ts:1', message: 'a' }] } }] } }],
          },
        },
        c1: null,
      },
    };
    const commits = answerOf({ kind: 'commits', oids: ['a'.repeat(40), 'b'.repeat(40)] }, data) as Record<string, { suites: { nodes: { runs: { hasNextPage: boolean; endCursor: string; nodes: { databaseId: number }[] } }[] } } | null>;
    expect(commits['b'.repeat(40)]).toBeNull();
    const first = commits['a'.repeat(40)]!.suites.nodes[0]!.runs;
    expect([first.hasNextPage, first.endCursor, first.nodes[0]!.databaseId]).toEqual([true, 'r1', 7]);
  });

  it('the report says which way it read', () => {
    expect(report([], { days: 7, branch: 'main', runs: 3, via: 'GraphQL' })).toContain('(3 runs, read through GraphQL)');
    expect(report([], { days: 7, branch: 'main', runs: 3, via: 'REST (asked for (--rest))' })).toContain('read through REST (asked for (--rest))');
  });
});

describe('#540: what changed a test’s file since its last hit', () => {
  const rows = aggregate([
    { run: 1, at: '2026-11-27T10:00:00Z', job: 'windows-latest-1of3', where: 'a.spec.ts:5', title: 'a' },
    { run: 2, at: '2026-11-29T10:00:00Z', job: 'macos-26-1of2', where: 'a.spec.ts:5', title: 'a' },
    { run: 3, at: '2026-11-28T10:00:00Z', job: 'macos-26-1of2', where: 'b.spec.ts:9', title: 'b' },
    { run: 4, at: '2026-11-28T11:00:00Z', job: 'macos-26-1of2', where: 'c.spec.ts:1', title: 'c' },
  ]);

  it('reads a merge’s PR and a squash’s from the subject, and none otherwise', () => {
    expect(prOf('Merge pull request #508 from anaremore/fix/503-pinned-drop')).toBe(508);
    expect(prOf('fix(tabs): a title kept (#537)')).toBe(537);
    expect(prOf('chore(site): downloads point to v0.15.1')).toBeNull();
  });

  it('each row asks for its file since its own last hit; the newest commit, none, or unknown', () => {
    const asked: [string, string][] = [];
    const out = withChangedSince(rows, (file, since) => {
      asked.push([file, since]);
      return file === 'a.spec.ts' ? { sha: 'abc1234', subject: 'Merge pull request #508 from x/y' } : file === 'b.spec.ts' ? null : undefined;
    });
    // Its file, and the latest of its hits (not the first).
    expect(asked).toContainEqual(['a.spec.ts', '2026-11-29T10:00:00Z']);
    expect(out.find((r) => r.where.startsWith('a.spec'))?.changedSince).toEqual({ sha: 'abc1234', pr: 508 });
    expect(out.find((r) => r.where.startsWith('b.spec'))?.changedSince).toBeNull();
    expect('changedSince' in out.find((r) => r.where.startsWith('c.spec'))!).toBe(false);
    // In the table: the commit and its PR, a dash for nothing since, a question mark when it couldn't tell.
    const text = report(out, { days: 7, branch: 'main', runs: 4 });
    expect(text).toContain('| Times | Where | Test | Platforms | Last | Changed since |');
    expect(text).toContain('| 2 | `a.spec.ts:5` | a | macos-26, windows-latest | 2026-11-29 | abc1234 (#508) |');
    expect(text).toContain('| 1 | `b.spec.ts:9` | b | macos-26 | 2026-11-28 | — |');
    expect(text).toContain('| 1 | `c.spec.ts:1` | c | macos-26 | 2026-11-28 | ? |');
  });
});
