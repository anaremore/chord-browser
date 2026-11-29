// A week of flaky E2E tests on main, at a glance (#457): every test that failed on a try and passed on its retry, from
// the warning annotations flaky-summary.mjs leaves on each job (`Flaky (<job>): <file>:<line>`), added up by test.
// For the weekly look at CI (Renovate's Monday check, the flaky issues): which tests, how often, on which platforms.
//
//   node scripts/ci/flaky-week.mjs [--days 7] [--branch main]
//
// Each run's head commit is read once (a commit's runs share their checks). Needs gh, signed in. It only reads.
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

/**
 * The week's flaky tests, most often first: for each `where`, how many times it flaked, on which platforms, in which
 * runs, and when last. `hits`: `{ run, at, job, where, title }` each.
 */
export function aggregate(hits) {
  const by = new Map();
  for (const hit of hits) {
    const row = by.get(hit.where) ?? { where: hit.where, title: hit.title, count: 0, platforms: new Set(), runs: new Set(), last: '' };
    row.count += 1;
    row.platforms.add(platformOf(hit.job));
    row.runs.add(hit.run);
    if (hit.at > row.last) {
      row.last = hit.at;
      row.title = hit.title || row.title;
    }
    by.set(hit.where, row);
  }
  return [...by.values()]
    .map((row) => ({ ...row, platforms: [...row.platforms].sort(), runs: [...row.runs].sort() }))
    .sort((a, b) => b.count - a.count || (a.where < b.where ? -1 : 1));
}

/** Markdown: a table of the week's flaky tests, or a line saying there were none. */
export function report(rows, { days, branch, runs }) {
  const heading = `### Flaky E2E tests on ${branch}, the last ${days} days (${runs} runs)`;
  if (rows.length === 0) return `${heading}\n\nNone: every test passed on its first try, or failed both.\n`;
  const cell = (s) => String(s).replaceAll('|', '\\|');
  return [
    heading,
    '',
    '| Times | Where | Test | Platforms | Last |',
    '| --- | --- | --- | --- | --- |',
    ...rows.map((r) => `| ${r.count} | \`${cell(r.where)}\` | ${cell(r.title.length > 90 ? `${r.title.slice(0, 89)}…` : r.title)} | ${r.platforms.join(', ')} | ${r.last.slice(0, 10)} |`),
    '',
  ].join('\n');
}

/** A gh call, tried up to three times: a week's look is a few hundred calls, and one network blip shouldn't end it. */
function gh(args) {
  let last = '';
  for (let attempt = 1; attempt <= 3; attempt++) {
    const result = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    if (result.status === 0) return result.stdout;
    last = result.stderr;
    if (attempt < 3) spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 2000)']);
  }
  throw new Error(`gh ${args.join(' ')} failed three times: ${last}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const arg = (name, fallback) => {
    const at = process.argv.indexOf(name);
    return at > 0 ? process.argv[at + 1] : fallback;
  };
  const days = Number(arg('--days', '7'));
  const branch = arg('--branch', 'main');
  if (!Number.isInteger(days) || days < 1) {
    console.error('Usage: node scripts/ci/flaky-week.mjs [--days 7] [--branch main]');
    process.exit(2);
  }
  const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 19);
  const list = JSON.parse(gh(['run', 'list', '--workflow', 'ci.yml', '--branch', branch, '--created', `>=${since}`, '--limit', '1000', '--json', 'databaseId,headSha,createdAt']));
  const seen = new Set();
  const hits = [];
  for (const run of list) {
    if (seen.has(run.headSha)) continue;
    seen.add(run.headSha);
    const checks = gh(['api', '--paginate', `repos/{owner}/{repo}/commits/${run.headSha}/check-runs?per_page=100`, '--jq', '.check_runs[] | select(.output.annotations_count > 0) | .id']).split('\n').filter(Boolean);
    for (const id of checks) {
      for (const annotation of JSON.parse(gh(['api', `repos/{owner}/{repo}/check-runs/${id}/annotations`]))) {
        const flaky = parseFlaky(annotation);
        if (flaky) hits.push({ ...flaky, run: run.databaseId, at: run.createdAt });
      }
    }
  }
  console.log(report(aggregate(hits), { days, branch, runs: list.length }));
}
