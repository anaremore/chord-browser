// A week of flaky E2E tests on main, at a glance (#457): every test that failed on a try and passed on its retry, from
// the warning annotations flaky-summary.mjs leaves on each job (`Flaky (<job>): <file>:<line>`), added up by test.
// For the weekly look at CI (Renovate's Monday check, the flaky issues): which tests, how often, on which platforms.
//
//   node scripts/ci/flaky-week.mjs [--days 7] [--branch main] [--rate 4] [--wait 15] [--json]
//
// Each run's head commit is read once (a commit's runs share their checks). Needs gh, signed in. It only reads.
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

/**
 * Markdown: a table of the week's flaky tests, or a line saying there were none. `unread`: check runs (and commits)
 * whose annotations couldn't be read; `stopped`: why the look ended early. Either is said under the heading: the table
 * is what was read.
 */
export function report(rows, { days, branch, runs, unread = { commits: 0, checkRuns: 0 }, stopped = null }) {
  const heading = `### Flaky E2E tests on ${branch}, the last ${days} days (${runs} runs)`;
  const gaps = [];
  if (stopped) gaps.push(`**Stopped early:** ${stopped}. The table is what was read before it.`);
  if (unread.checkRuns || unread.commits) {
    const parts = [unread.checkRuns && `${unread.checkRuns} check run${unread.checkRuns === 1 ? '' : 's'}`, unread.commits && `${unread.commits} commit${unread.commits === 1 ? '' : 's'}' check runs`].filter(Boolean);
    gaps.push(`**Not read:** ${parts.join(' and ')} (a call failed). The table leaves them out.`);
  }
  const top = [heading, '', ...gaps.flatMap((g) => [g, ''])];
  if (rows.length === 0) return [...top, 'None: every test passed on its first try, or failed both.', ''].join('\n');
  const cell = (s) => String(s).replaceAll('|', '\\|');
  return [
    ...top,
    '| Times | Where | Test | Platforms | Last |',
    '| --- | --- | --- | --- | --- |',
    ...rows.map((r) => `| ${r.count} | \`${cell(r.where)}\` | ${cell(r.title.length > 90 ? `${r.title.slice(0, 89)}…` : r.title)} | ${r.platforms.join(', ')} | ${r.last.slice(0, 10)} |`),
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

/** Sleeps `ms` here (the script is synchronous). */
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, ms));

/** The core rate limit now: `{ remaining, reset }` (reset in epoch seconds), or null if it can't be read. */
function rateLimit() {
  const result = spawnSync('gh', ['api', 'rate_limit', '--jq', '.resources.core | "\\(.remaining) \\(.reset)"'], { encoding: 'utf8' });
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
  if (!Number.isInteger(days) || days < 1 || !(rate > 0) || !(waitMs >= 0)) {
    console.error('Usage: node scripts/ci/flaky-week.mjs [--days 7] [--branch main] [--rate 4] [--wait 15] [--json]');
    process.exit(2);
  }
  const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 19);
  const print = (result, runCount) => {
    if (json) console.log(JSON.stringify({ days, branch, runs: runCount, ...result }, null, 2));
    else console.log(report(aggregate(result.hits), { days, branch, runs: runCount, unread: result.unread, stopped: result.stopped }));
  };
  // Before anything: is there room for the look? At least the run list and a call per commit; the annotations are
  // counted once the check runs are known (budget, below).
  const limit = rateLimit();
  let runs;
  try {
    if (limit && limit.remaining < 2) throw new RateLimited(`only ${limit.remaining} API calls are left`, limit.reset);
    runs = JSON.parse(gh(['run', 'list', '--workflow', 'ci.yml', '--branch', branch, '--created', `>=${since}`, '--limit', '1000', '--json', 'databaseId,headSha,createdAt'], { waitMs }));
  } catch (error) {
    if (!(error instanceof RateLimited)) throw error;
    print({ hits: [], unread: { commits: 0, checkRuns: 0 }, stopped: error.message }, 0);
    process.exit(0);
  }
  const commits = new Set(runs.map((r) => r.headSha)).size;
  process.stderr.write(`flaky-week: ${runs.length} runs, ${commits} commits: about ${commits} calls for their check runs, then one per check run with annotations` + (limit ? `; ${limit.remaining} calls left\n` : '\n'));
  if (limit && limit.remaining - 1 < commits) {
    print({ hits: [], unread: { commits: 0, checkRuns: 0 }, stopped: `${commits} calls are needed for the commits' check runs alone, and ${limit.remaining - 1} are left` }, runs.length);
    process.exit(0);
  }
  const result = collect({
    runs,
    checkRunsOf: (sha) => gh(['api', '--paginate', `repos/{owner}/{repo}/commits/${sha}/check-runs?per_page=100`, '--jq', '.check_runs[] | select(.output.annotations_count > 0) | .id'], { waitMs }).split('\n').filter(Boolean),
    annotationsOf: (id) => JSON.parse(gh(['api', `repos/{owner}/{repo}/check-runs/${id}/annotations`], { waitMs })),
    pause: () => sleep(1000 / rate),
    budget: (needed) => {
      const now = rateLimit();
      process.stderr.write(`flaky-week: ${needed} check runs to read` + (now ? `; ${now.remaining} calls left\n` : '\n'));
      if (now && now.remaining < needed) throw new RateLimited(`${needed} calls are needed for the annotations, and ${now.remaining} are left`, now.reset);
    },
  });
  print(result, runs.length);
}
