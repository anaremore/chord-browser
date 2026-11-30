// A week of flaky E2E tests on main, at a glance (#457): every test that failed on a try and passed on its retry, from
// the warning annotations flaky-summary.mjs leaves on each job (`Flaky (<job>): <file>:<line>`), added up by test.
// For the weekly look at CI (Renovate's Monday check, the flaky issues): which tests, how often, on which platforms.
//
//   node scripts/ci/flaky-week.mjs [--days 7] [--branch main] [--rate 4] [--wait 15] [--json] [--rest]
//
// Each run's head commit is read once (a commit's runs share their checks). Needs gh, signed in. It only reads.
//
// It reads through GraphQL by default (#538): commits a few at a time, each one's check suites, check runs and their
// annotations in one query, every list paged to its end. GraphQL has a rate limit of its own, so a week's look leaves
// the REST budget every thread shares alone (the REST way was about 1,700 calls a week). `--rest` reads the REST way,
// and so does a look whose GraphQL fails or runs out; the report says which.
//
// A week is a couple of thousand API calls on a token every thread shares (#515), so it's careful with them:
// - it checks the rate limit first, says how many calls it expects, and stops before starting if fewer are left;
// - it reads at most `--rate` check runs' annotations a second;
// - a call that fails is skipped and counted, never the end of the run: the table is printed from the rest, and says
//   how many couldn't be read;
// - a rate-limit answer waits for the limit's reset if that's within `--wait` minutes, else stops and prints what it has.
// `--json` prints each hit (`{ run, at, job, where, title }`) with what couldn't be read, for filing an issue from a row.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/**
 * One flaky annotation as flaky-summary.mjs writes it: its job (`windows-latest-2of3`) and where the test is
 * (`assistant-acting.spec.ts:708`), with the test's title from the message (cut at its error). Null for any other.
 */
export function parseFlaky(annotation) {
  const match = /^Flaky(?: \(([^)]*)\))?: (.+)$/.exec(annotation?.title ?? '');
  if (!match) return null;
  const message = String(annotation.message ?? '');
  return { job: match[1] ?? '', where: match[2].trim(), title: message.split(' — ')[0].trim() };
}

/** A job's platform from flaky-summary's artifact suffix: `windows-latest-2of3` → `windows-latest`, `ubuntu-24.04-x11-1of4` → `ubuntu-24.04-x11`. */
export const platformOf = (job) => job.replace(/-(?:\d+of\d+|perfof\d+)$/, '');

/** `assistant-acting.spec.ts:346` → its file and line (a line of 0 when there's none). */
const splitWhere = (where) => {
  const match = /^(.*):(\d+)$/.exec(where);
  return match ? { file: match[1], line: Number(match[2]) } : { file: where, line: 0 };
};

/**
 * The week's flaky tests, most often first: one row per test (#515). Hits are one test when they share a file and
 * title (its line moved during the week) or a file and line (its title changed), so each row lists its lines in
 * `where` (`a.spec.ts:69, 112`) and takes its latest title. For each: how many times it flaked, on which platforms, in
 * which runs, and when last. `hits`: `{ run, at, job, where, title }` each.
 */
export function aggregate(hits) {
  // Union-find over the hits, joined through their file+title and file+line keys.
  const parent = hits.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const firstBy = new Map();
  hits.forEach((hit, i) => {
    const { file, line } = splitWhere(hit.where);
    for (const key of [hit.title ? JSON.stringify(['title', file, hit.title]) : null, line ? JSON.stringify(['line', file, line]) : null]) {
      if (key === null) continue;
      const j = firstBy.get(key);
      if (j === undefined) firstBy.set(key, i);
      else parent[find(i)] = find(j);
    }
  });
  const by = new Map();
  hits.forEach((hit, i) => {
    const { file, line } = splitWhere(hit.where);
    const root = find(i);
    const row = by.get(root) ?? { file, lines: new Set(), title: hit.title, count: 0, platforms: new Set(), runs: new Set(), last: '' };
    row.count += 1;
    if (line) row.lines.add(line);
    row.platforms.add(platformOf(hit.job));
    row.runs.add(hit.run);
    if (hit.at > row.last) {
      row.last = hit.at;
      row.title = hit.title || row.title;
    }
    by.set(root, row);
  });
  return [...by.values()]
    .map(({ file, lines, ...row }) => {
      const sorted = [...lines].sort((a, b) => a - b);
      return { ...row, where: sorted.length ? `${file}:${sorted.join(', ')}` : file, platforms: [...row.platforms].sort(), runs: [...row.runs].sort((a, b) => a - b) };
    })
    .sort((a, b) => b.count - a.count || (a.where < b.where ? -1 : 1));
}

/** A pull request's number from its merge commit's subject (`Merge pull request #12 from …`) or a squash's (`… (#12)`). */
export const prOf = (subject) => {
  const n = /^Merge pull request #(\d+)/.exec(subject)?.[1] ?? /\(#(\d+)\)\s*$/.exec(subject)?.[1];
  return n ? Number(n) : null;
};

/**
 * Each row with `changedSince` (#540): the newest commit to its test's file on the branch after the row's last hit,
 * `{ sha, pr }` (a short sha; its PR, or null), or null when nothing changed it since. `newest(file, since)` answers
 * `{ sha, subject }`, null, or undefined when it can't tell (then `changedSince` is left out of that row).
 */
export function withChangedSince(rows, newest) {
  return rows.map((row) => {
    const file = row.where.split(':')[0];
    const commit = newest(file, row.last);
    if (commit === undefined) return row;
    return { ...row, changedSince: commit ? { sha: commit.sha, pr: prOf(commit.subject) } : null };
  });
}

/**
 * Markdown: a table of the week's flaky tests, or a line saying there were none. `unread`: check runs (and commits)
 * whose annotations couldn't be read; `stopped`: why the look ended early. Either is said under the heading: the table
 * is what was read.
 */
export function report(rows, { days, branch, runs, unread = { commits: 0, checkRuns: 0 }, stopped = null, via = null }) {
  const heading = `### Flaky E2E tests on ${branch}, the last ${days} days (${runs} runs${via ? `, read through ${via}` : ''})`;
  const gaps = [];
  if (stopped) gaps.push(`**Stopped early:** ${stopped}. The table is what was read before it.`);
  if (unread.checkRuns || unread.commits) {
    const parts = [unread.checkRuns && `${unread.checkRuns} check run${unread.checkRuns === 1 ? '' : 's'}`, unread.commits && `${unread.commits} commit${unread.commits === 1 ? '' : 's'}' check runs`].filter(Boolean);
    gaps.push(`**Not read:** ${parts.join(' and ')} (a call failed). The table leaves them out.`);
  }
  const top = [heading, '', ...gaps.flatMap((g) => [g, ''])];
  if (rows.length === 0) return [...top, 'None: every test passed on its first try, or failed both.', ''].join('\n');
  const cell = (s) => String(s).replaceAll('|', '\\|');
  // The newest commit to its file since its last hit (#540): a fix may have landed already. "?" when it couldn't be told.
  const changed = (c) => (c === undefined ? '?' : c === null ? '—' : `${c.sha}${c.pr ? ` (#${c.pr})` : ''}`);
  return [
    ...top,
    '| Times | Where | Test | Platforms | Last | Changed since |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows.map((r) => `| ${r.count} | \`${cell(r.where)}\` | ${cell(r.title.length > 90 ? `${r.title.slice(0, 89)}…` : r.title)} | ${r.platforms.join(', ')} | ${r.last.slice(0, 10)} | ${changed(r.changedSince)} |`),
    '',
  ].join('\n');
}

/** A call the API refused for its rate limit: the look stops (or waits) rather than retrying. `reset`: epoch seconds. */
export class RateLimited extends Error {
  constructor(message, reset = null) {
    super(message);
    this.reset = reset;
  }
}

/** Whether gh's error says the rate limit was hit (a 403 or 429 for it, or its message). */
export const isRateLimit = (stderr) => /rate limit|HTTP 429|secondary rate|abuse detection/i.test(stderr) || (/HTTP 403/.test(stderr) && /limit/i.test(stderr));

/**
 * The look itself, its calls given (for tests): each unique commit's check runs with annotations, then each one's
 * annotations, `pause()` between those. A call that fails is counted in `unread` and skipped; a RateLimited one ends
 * the look (`stopped`), keeping every hit read so far. `budget(n)`: called with the calls the annotations need, before
 * they're made; it may throw RateLimited to stop there.
 */
export function collect({ runs, checkRunsOf, annotationsOf, pause = () => {}, budget = () => {} }) {
  const hits = [];
  const unread = { commits: 0, checkRuns: 0 };
  let stopped = null;
  const seen = new Set();
  const work = [];
  try {
    for (const run of runs) {
      if (seen.has(run.headSha)) continue;
      seen.add(run.headSha);
      try {
        for (const id of checkRunsOf(run.headSha)) work.push({ id, run });
      } catch (error) {
        if (error instanceof RateLimited) throw error;
        unread.commits += 1;
      }
    }
    budget(work.length);
    for (const { id, run } of work) {
      pause();
      let annotations;
      try {
        annotations = annotationsOf(id);
      } catch (error) {
        if (error instanceof RateLimited) throw error;
        unread.checkRuns += 1;
        continue;
      }
      for (const annotation of annotations) {
        const flaky = parseFlaky(annotation);
        if (flaky) hits.push({ ...flaky, run: run.databaseId, at: run.createdAt });
      }
    }
  } catch (error) {
    if (!(error instanceof RateLimited)) throw error;
    stopped = error.message;
  }
  return { hits, unread, stopped };
}

/** Commits per GraphQL query, and each list's page: kept small, as a query's cost grows with their product. */
export const GQL = { commits: 8, suites: 5, runs: 40, annotations: 5 };

/**
 * The look through GraphQL (#538), its pages given (for tests): `fetch(request)` answers one page, as
 * `{ kind: 'commits', oids }` → `{ [oid]: { id, suites } | null }`, or `{ kind: 'suites' | 'runs' | 'annotations', id,
 * after }` → a connection, `{ nodes, hasNextPage, endCursor }`. A suite is `{ id, runs }`, a run `{ id, databaseId,
 * annotations }`, an annotation `{ title, message }`; each list paged to its end. A page that fails is counted
 * (`unread`: a batch's commits, or a run's check run) and skipped; a RateLimited one ends the look, keeping what it read.
 * The same hits as `collect` (the REST way) for the same check runs.
 */
export function collectGraphql({ runs, fetch, pause = () => {} }) {
  const hits = [];
  const unread = { commits: 0, checkRuns: 0 };
  let stopped = null;
  const first = new Map();
  for (const run of runs) if (!first.has(run.headSha)) first.set(run.headSha, run);
  const oids = [...first.keys()];
  /** Every node of a connection, its later pages fetched from `request`. */
  const all = (connection, request) => {
    const nodes = [...connection.nodes];
    for (let page = connection; page.hasNextPage; ) {
      pause();
      page = fetch({ ...request, after: page.endCursor });
      nodes.push(...page.nodes);
    }
    return nodes;
  };
  try {
    for (let i = 0; i < oids.length; i += GQL.commits) {
      const batch = oids.slice(i, i + GQL.commits);
      pause();
      let commits;
      try {
        commits = fetch({ kind: 'commits', oids: batch });
      } catch (error) {
        if (error instanceof RateLimited) throw error;
        unread.commits += batch.length;
        continue;
      }
      for (const oid of batch) {
        const commit = commits[oid];
        if (!commit) continue;
        const run = first.get(oid);
        let suites;
        try {
          suites = all(commit.suites, { kind: 'suites', id: commit.id });
        } catch (error) {
          if (error instanceof RateLimited) throw error;
          unread.commits += 1;
          continue;
        }
        for (const suite of suites) {
          let checkRuns;
          try {
            checkRuns = all(suite.runs, { kind: 'runs', id: suite.id });
          } catch (error) {
            if (error instanceof RateLimited) throw error;
            unread.commits += 1;
            continue;
          }
          for (const checkRun of checkRuns) {
            let annotations;
            try {
              annotations = all(checkRun.annotations, { kind: 'annotations', id: checkRun.id });
            } catch (error) {
              if (error instanceof RateLimited) throw error;
              unread.checkRuns += 1;
              continue;
            }
            for (const annotation of annotations) {
              const flaky = parseFlaky(annotation);
              if (flaky) hits.push({ ...flaky, run: run.databaseId, at: run.createdAt });
            }
          }
        }
      }
    }
  } catch (error) {
    if (!(error instanceof RateLimited)) throw error;
    stopped = error.message;
  }
  return { hits, unread, stopped };
}

/** A connection's page fields, and each kind's selection. */
const PAGE = 'pageInfo { hasNextPage endCursor }';
const ANNOTATIONS = (after) => `annotations(first: ${GQL.annotations}${after ? `, after: ${JSON.stringify(after)}` : ''}) { ${PAGE} nodes { title message } }`;
const RUNS = (after) => `checkRuns(first: ${GQL.runs}${after ? `, after: ${JSON.stringify(after)}` : ''}) { ${PAGE} nodes { id databaseId ${ANNOTATIONS()} } }`;
const SUITES = (after) => `checkSuites(first: ${GQL.suites}${after ? `, after: ${JSON.stringify(after)}` : ''}) { ${PAGE} nodes { id ${RUNS()} } }`;
const RATE = 'rateLimit { cost remaining resetAt }';

/** The GraphQL query for a page request (`collectGraphql`'s), in `owner/name`. Commit ids are checked as hex first. */
export function queryOf(request, repo) {
  const id = (s) => JSON.stringify(String(s));
  if (request.kind === 'commits') {
    const [owner, name] = repo.split('/');
    const objects = request.oids.map((oid, i) => {
      if (!/^[0-9a-f]{40}$/.test(oid)) throw new Error(`not a commit id: ${oid}`);
      return `c${i}: object(oid: "${oid}") { ... on Commit { id ${SUITES()} } }`;
    });
    return `query { repository(owner: ${id(owner)}, name: ${id(name)}) { ${objects.join(' ')} } ${RATE} }`;
  }
  const on = { suites: ['Commit', SUITES], runs: ['CheckSuite', RUNS], annotations: ['CheckRun', ANNOTATIONS] }[request.kind];
  return `query { node(id: ${id(request.id)}) { ... on ${on[0]} { ${on[1](request.after)} } } ${RATE} }`;
}

/** A GraphQL connection as `collectGraphql` takes it. */
const connectionOf = (c, node) => ({ nodes: (c?.nodes ?? []).map(node), hasNextPage: Boolean(c?.pageInfo?.hasNextPage), endCursor: c?.pageInfo?.endCursor ?? null });
const runOf = (r) => ({ id: r.id, databaseId: r.databaseId, annotations: connectionOf(r.annotations, (a) => a) });
const suiteOf = (s) => ({ id: s.id, runs: connectionOf(s.checkRuns, runOf) });

/** GraphQL's answer to `queryOf(request)`, as `collectGraphql` takes it. */
export function answerOf(request, data) {
  if (request.kind === 'commits') {
    const out = {};
    request.oids.forEach((oid, i) => {
      const commit = data?.repository?.[`c${i}`];
      out[oid] = commit ? { id: commit.id, suites: connectionOf(commit.checkSuites, suiteOf) } : null;
    });
    return out;
  }
  const node = data?.node ?? {};
  if (request.kind === 'suites') return connectionOf(node.checkSuites, suiteOf);
  if (request.kind === 'runs') return connectionOf(node.checkRuns, runOf);
  return connectionOf(node.annotations, (a) => a);
}

/** Sleeps `ms` here (the script is synchronous). */
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, ms));

/** A rate limit now (`core`, REST's; or `graphql`): `{ remaining, reset }` (reset in epoch seconds), or null if it can't be read. */
function rateLimit(resource = 'core') {
  const result = spawnSync('gh', ['api', 'rate_limit', '--jq', `.resources.${resource} | "\\(.remaining) \\(.reset)"`], { encoding: 'utf8' });
  if (result.status !== 0) return null;
  const [remaining, reset] = result.stdout.trim().split(' ').map(Number);
  return Number.isFinite(remaining) && Number.isFinite(reset) ? { remaining, reset } : null;
}

/**
 * A gh call: one more try after 2 s for any other failure (a network blip), never quick retries into a rate limit. On
 * a rate-limit answer it waits for the limit's reset if that's within `waitMs`, once, else throws RateLimited.
 */
function gh(args, { waitMs }) {
  let waited = false;
  for (let attempt = 1; ; attempt++) {
    const result = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    if (result.status === 0) return result.stdout;
    if (isRateLimit(result.stderr)) {
      const limit = rateLimit();
      const until = limit ? limit.reset * 1000 - Date.now() + 1000 : Infinity;
      if (waited || until > waitMs) {
        const when = limit ? ` (it resets at ${new Date(limit.reset * 1000).toISOString().slice(11, 16)} UTC)` : '';
        throw new RateLimited(`the API rate limit was reached${when}`, limit?.reset ?? null);
      }
      process.stderr.write(`flaky-week: rate limited; waiting ${Math.ceil(until / 1000)} s for the reset\n`);
      sleep(until);
      waited = true;
      continue;
    }
    if (attempt >= 2) throw new Error(`gh ${args.join(' ')} failed: ${result.stderr.trim().split('\n')[0]}`);
    sleep(2000);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const arg = (name, fallback) => {
    const at = process.argv.indexOf(name);
    return at > 0 ? process.argv[at + 1] : fallback;
  };
  const days = Number(arg('--days', '7'));
  const branch = arg('--branch', 'main');
  const rate = Number(arg('--rate', '4'));
  const waitMs = Number(arg('--wait', '15')) * 60_000;
  const json = process.argv.includes('--json');
  const restOnly = process.argv.includes('--rest');
  if (!Number.isInteger(days) || days < 1 || !(rate > 0) || !(waitMs >= 0)) {
    console.error('Usage: node scripts/ci/flaky-week.mjs [--days 7] [--branch main] [--rate 4] [--wait 15] [--json] [--rest]');
    process.exit(2);
  }
  const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 19);
  /**
   * The newest commit to a test's file on the branch since `since` (#540): through `git log` in a checkout (the file
   * found among the repo's files by its name), else one REST call (the file under apps/desktop/test/e2e/). Undefined
   * when it can't tell.
   */
  const inCheckout = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).status === 0;
  const newest = (file, after) => {
    if (inCheckout) {
      const found = spawnSync('git', ['ls-files', '--full-name', '--', `*/${file}`], { encoding: 'utf8' });
      const path = found.status === 0 ? found.stdout.split('\n').find(Boolean) : undefined;
      if (!path) return undefined;
      // First-parent: on main, the merge commit, which names its PR.
      const log = spawnSync('git', ['log', '-1', '--first-parent', '--format=%h%x09%s', `--since=${after}`, `origin/${branch}`, '--', path], { encoding: 'utf8' });
      if (log.status !== 0) return undefined;
      const [sha, ...subject] = log.stdout.trim().split('\t');
      return sha ? { sha, subject: subject.join('\t') } : null;
    }
    try {
      const out = gh(['api', `repos/{owner}/{repo}/commits?sha=${encodeURIComponent(branch)}&path=${encodeURIComponent(`apps/desktop/test/e2e/${file}`)}&since=${encodeURIComponent(after)}&per_page=1`, '--jq', '.[0] | select(.) | "\\(.sha[0:8])\\t\\(.commit.message | split("\\n")[0])"'], { waitMs }).trim();
      if (!out) return null;
      const [sha, ...subject] = out.split('\t');
      return { sha, subject: subject.join('\t') };
    } catch {
      return undefined;
    }
  };
  const print = (result, runCount, via) => {
    const rows = withChangedSince(aggregate(result.hits), newest);
    if (json) console.log(JSON.stringify({ days, branch, runs: runCount, via, ...result, rows }, null, 2));
    else console.log(report(rows, { days, branch, runs: runCount, unread: result.unread, stopped: result.stopped, via }));
  };
  const empty = (stopped) => ({ hits: [], unread: { commits: 0, checkRuns: 0 }, stopped });
  // The runs: one REST call either way.
  const limit = rateLimit();
  let runs;
  try {
    if (limit && limit.remaining < 2) throw new RateLimited(`only ${limit.remaining} API calls are left`, limit.reset);
    runs = JSON.parse(gh(['run', 'list', '--workflow', 'ci.yml', '--branch', branch, '--created', `>=${since}`, '--limit', '1000', '--json', 'databaseId,headSha,createdAt'], { waitMs }));
  } catch (error) {
    if (!(error instanceof RateLimited)) throw error;
    print(empty(error.message), 0, 'REST');
    process.exit(0);
  }
  const commits = new Set(runs.map((r) => r.headSha)).size;

  /** Through GraphQL: its result, or why it couldn't (then the REST way reads instead). */
  const throughGraphql = () => {
    const points = rateLimit('graphql');
    // A batch's query costs about a hundred points: room for the week's, with some to spare.
    const needed = Math.ceil(commits / GQL.commits) * 100;
    if (points && points.remaining < needed) return { why: `GraphQL has ${points.remaining} points left, and about ${needed} are needed` };
    process.stderr.write(`flaky-week: ${runs.length} runs, ${commits} commits, through GraphQL: about ${needed} points` + (points ? `; ${points.remaining} left\n` : '\n'));
    let repo;
    try {
      repo = gh(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], { waitMs }).trim();
    } catch (error) {
      return { why: `GraphQL failed: ${String(error.message).split('\n')[0]}` };
    }
    let last = null;
    const fetch = (request) => {
      // The last answer's own count: never a query it can't pay for.
      if (last && last.remaining < last.cost) throw new RateLimited(`the GraphQL rate limit was reached (${last.remaining} points left)`);
      const body = JSON.parse(gh(['api', 'graphql', '-f', `query=${queryOf(request, repo)}`], { waitMs }));
      last = body.data?.rateLimit ?? last;
      return answerOf(request, body.data);
    };
    try {
      const result = collectGraphql({ runs, fetch, pause: () => sleep(1000 / rate) });
      // Its limit reached: the REST way reads the week instead, whole (never half of each).
      return result.stopped ? { why: `GraphQL stopped: ${result.stopped}` } : { result };
    } catch (error) {
      return { why: `GraphQL failed: ${String(error.message).split('\n')[0]}` };
    }
  };

  /** The REST way (#532's): its own budget checks first. */
  const throughRest = () => {
    process.stderr.write(`flaky-week: ${runs.length} runs, ${commits} commits, through REST: about ${commits} calls for their check runs, then one per check run with annotations` + (limit ? `; ${limit.remaining} calls left\n` : '\n'));
    if (limit && limit.remaining - 1 < commits) return empty(`${commits} calls are needed for the commits' check runs alone, and ${limit.remaining - 1} are left`);
    return collect({
      runs,
      checkRunsOf: (sha) => gh(['api', '--paginate', `repos/{owner}/{repo}/commits/${sha}/check-runs?per_page=100`, '--jq', '.check_runs[] | select(.output.annotations_count > 0) | .id'], { waitMs }).split('\n').filter(Boolean),
      // Every page of a run's annotations (more than the first 30), as the GraphQL way reads them.
      annotationsOf: (id) => JSON.parse(gh(['api', '--paginate', '--slurp', `repos/{owner}/{repo}/check-runs/${id}/annotations?per_page=100`], { waitMs })).flat(),
      pause: () => sleep(1000 / rate),
      budget: (needed) => {
        const now = rateLimit();
        process.stderr.write(`flaky-week: ${needed} check runs to read` + (now ? `; ${now.remaining} calls left\n` : '\n'));
        if (now && now.remaining < needed) throw new RateLimited(`${needed} calls are needed for the annotations, and ${now.remaining} are left`, now.reset);
      },
    });
  };

  const graphql = restOnly ? { why: 'asked for (--rest)' } : throughGraphql();
  if (graphql.result) print(graphql.result, runs.length, 'GraphQL');
  else {
    process.stderr.write(`flaky-week: through REST: ${graphql.why}\n`);
    print(throughRest(), runs.length, `REST (${graphql.why})`);
  }
}
