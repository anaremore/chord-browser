// A CI job GitHub never gave a runner, tried again (#674).
//
// macOS arm64 runners are short at times ("Due to capacity constraints, jobs targeting macOS arm64 runners may
// experience longer queue times"): a job can wait an hour and more, then GitHub cancels it, "The job was not acquired
// by Runner of type hosted even after multiple attempts". It never ran, so it says nothing about the code; but its run
// fails (the E2E summary job with it), main goes red and the wave stops. In 40 CI runs to 2026-12-01, 11 macOS jobs
// went that way. When a CI run completes with one, its failed jobs are run again, up to MAX_ATTEMPTS attempts in all.
// A job cancelled for another reason (a newer run of its group, cancelled by hand) is left alone.
//
//   node scripts/ci/runner-retry.mjs <owner/repo> <run id> <run attempt> [--dry-run]
//
// Pure parts are unit-tested in scripts/test/runner-retry.test.ts.

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Attempts in all, the first included: two tries again at most. */
export const MAX_ATTEMPTS = 3;

/** GitHub's word for a job no runner took. */
const NOT_ACQUIRED = /not acquired by Runner/i;

/**
 * The jobs GitHub never gave a runner: cancelled, no step run, and GitHub's own annotation saying why.
 * `annotationsOf(id)` is the job's check-run annotations' messages.
 */
export function neverRan(jobs, annotationsOf) {
  return jobs.filter((job) => job.conclusion === 'cancelled' && (job.steps ?? []).length === 0 && annotationsOf(job.id).some((m) => NOT_ACQUIRED.test(m)));
}

/** Whether to run the failed jobs again: some never got a runner, and attempts are left. */
export function decide(jobs, annotationsOf, attempt) {
  const stranded = neverRan(jobs, annotationsOf);
  if (stranded.length === 0) return { rerun: false, why: 'no job went without a runner', stranded };
  if (attempt >= MAX_ATTEMPTS) return { rerun: false, why: `attempt ${attempt} of ${MAX_ATTEMPTS}: no more tries`, stranded };
  return { rerun: true, why: `${stranded.length} job(s) never got a runner; attempt ${attempt} of ${MAX_ATTEMPTS}`, stranded };
}

const gh = (args) => JSON.parse(execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }));

export function main([repo, runId, attemptArg, flag] = [], log = console.log) {
  const attempt = Number(attemptArg);
  if (!repo || !runId || !Number.isInteger(attempt)) throw new Error('usage: runner-retry.mjs <owner/repo> <run id> <run attempt> [--dry-run]');
  // This attempt's jobs only: an earlier attempt's never-ran job, already tried again, isn't this one's.
  const jobs = gh(['api', '--paginate', '--slurp', `repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`]).flatMap((page) => page.jobs ?? []);
  const notes = new Map();
  const annotationsOf = (id) => {
    if (!notes.has(id)) notes.set(id, gh(['api', `repos/${repo}/check-runs/${id}/annotations`]).map((a) => String(a.message ?? '')));
    return notes.get(id);
  };
  // Annotations read only for a job that could be one: cancelled with no step.
  const candidates = jobs.filter((job) => job.conclusion === 'cancelled' && (job.steps ?? []).length === 0);
  const decision = decide(candidates, annotationsOf, attempt);
  for (const job of decision.stranded) log(`Never got a runner: ${job.name} (${(job.labels ?? []).join(', ')})`);
  log(decision.why);
  if (decision.rerun && flag !== '--dry-run') {
    execFileSync('gh', ['api', '-X', 'POST', `repos/${repo}/actions/runs/${runId}/rerun-failed-jobs`]);
    log(`Failed jobs of run ${runId} run again.`);
  }
  return decision;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main(process.argv.slice(2));
