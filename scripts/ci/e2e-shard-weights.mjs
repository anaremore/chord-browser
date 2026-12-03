// Refreshes E2E's shard weights (scripts/ci/e2e-shards.json) from CI runs: how long each spec file took on
// Linux x64 X11, every shard of a run and the perf job added up, retries included (they take time too); with
// several runs, each file's median across them, so one run's slow file or retry doesn't decide its weight (#449).
//
//   node scripts/ci/e2e-shard-weights.mjs <run-id> [<run-id>…]      (gh run list --workflow ci.yml --branch main)
//   node scripts/ci/e2e-shard-weights.mjs <run-id> [<run-id>…] --runner "macOS arm64"   (that platform's own, #436)
//
// Take runs that passed, ideally several recent ones on main, then commit the new map. Needs gh, signed in.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { MAP_FILE } from './e2e-shards.mjs';

/** The jobs whose logs count by default: Linux x64 X11's, the platform the fast tier runs. */
const RUNNER = 'Linux x64 · X11';

/**
 * The map with a run's weights: Linux x64 X11's at the top (every platform without its own), another runner's under
 * `platforms` (#436: macOS arm64's shards are balanced by its own times). The rest of the map is kept.
 */
export function withWeights(old, runner, run, weights) {
  if (runner === RUNNER) return { ...old, run, weights };
  return { ...old, platforms: { ...(old.platforms ?? {}), [runner]: { run, weights } } };
}

/**
 * Seconds per spec file from Playwright's `list` reporter: lines like
 * `  ✓  12 test/e2e/tabs.spec.ts:40:1 › closing a tab (3.4s)`, after the timestamp Actions puts first.
 */
export function parseDurations(log) {
  const seconds = {};
  const line = /(?:^|\s)(?:\S+\s+)?\d+\s+(?:\[[^\]]*\]\s+›\s+)?test[\\/]e2e[\\/]([\w.-]+\.spec\.ts):\d+:\d+ › .*\((\d+(?:\.\d+)?)(ms|s|m)\)\s*$/;
  for (const text of log.split(/\r?\n/)) {
    const match = line.exec(text);
    if (!match) continue;
    const [, file, value, unit] = match;
    const s = Number(value) * (unit === 'ms' ? 0.001 : unit === 'm' ? 60 : 1);
    seconds[file] = (seconds[file] ?? 0) + s;
  }
  return seconds;
}

/** Adds up several logs' durations, rounded to a tenth of a second and sorted by file. */
export function weightsFrom(logs) {
  const total = {};
  for (const log of logs) for (const [file, s] of Object.entries(parseDurations(log))) total[file] = (total[file] ?? 0) + s;
  return Object.fromEntries(
    Object.keys(total)
      .sort()
      .map((file) => [file, Math.round(total[file] * 10) / 10]),
  );
}

/**
 * Each file's weight across several runs (#449): its seconds in each run it ran in (that run's jobs added up, as
 * weightsFrom does), then the median of those, rounded to a tenth of a second. `runs`: each run's logs.
 */
export function medianWeights(runs) {
  const per = {};
  for (const logs of runs) for (const [file, s] of Object.entries(weightsFrom(logs))) (per[file] ??= []).push(s);
  return Object.fromEntries(
    Object.keys(per)
      .sort()
      .map((file) => {
        const xs = per[file].sort((a, b) => a - b);
        const mid = xs.length >> 1;
        const median = xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
        return [file, Math.round(median * 10) / 10];
      }),
  );
}

function gh(args) {
  const result = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`gh ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const at = process.argv.indexOf('--runner');
  const runner = at > 0 ? process.argv[at + 1] : RUNNER;
  const runs = process.argv.slice(2).filter((arg, i, all) => arg !== '--runner' && all[i - 1] !== '--runner');
  if (runs.length === 0 || !runs.every((run) => /^\d+$/.test(run)) || !runner) {
    console.error('Usage: node scripts/ci/e2e-shard-weights.mjs <run-id> [<run-id>…] [--runner "macOS arm64"]');
    process.exit(2);
  }
  const perRun = runs.map((run) => {
    const jobs = gh(['api', '--paginate', `repos/{owner}/{repo}/actions/runs/${run}/jobs?per_page=100`, '--jq', `.jobs[] | select(.name | contains("${runner}")) | select(.name | startswith("E2E")) | "\\(.id)\\t\\(.name)"`])
      .split('\n')
      .filter(Boolean)
      .map((row) => row.split('\t'));
    if (jobs.length === 0) {
      console.error(`Run ${run} has no ${runner} E2E jobs.`);
      process.exit(1);
    }
    return jobs.map(([id, name]) => {
      console.log(`Reading ${run}: ${name}`);
      // The logs are colored; gh refuses to print those without the flag. They're only read here, never shown.
      return gh(['api', '--allow-escape-sequences', `repos/{owner}/{repo}/actions/jobs/${id}/logs`]);
    });
  });
  const weights = medianWeights(perRun);
  const old = JSON.parse(readFileSync(MAP_FILE, 'utf8'));
  const map = withWeights(old, runner, runs.length === 1 ? Number(runs[0]) : runs.map(Number), weights);
  writeFileSync(MAP_FILE, `${JSON.stringify(map, null, 2)}\n`);
  const total = Object.values(weights).reduce((a, b) => a + b, 0);
  console.log(`${runner}: ${Object.keys(weights).length} spec files, ${Math.round(total / 60)} min in all, the median of runs ${runs.join(', ')}: ${MAP_FILE}`);
}
