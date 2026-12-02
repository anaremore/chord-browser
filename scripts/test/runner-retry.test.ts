import { describe, expect, it } from 'vitest';
import { decide, MAX_ATTEMPTS, neverRan } from '../ci/runner-retry.mjs';

// GitHub's own words on the jobs, as its check-run annotations say them (CI runs 46716406658 and 46748977200).
const NOT_ACQUIRED = 'The job was not acquired by Runner of type hosted even after multiple attempts';
const BY_HAND = 'The run was canceled by @someone.';
const SUPERSEDED = 'Canceling since a higher priority waiting request for ci-push-refs/heads/main exists';
const CAPACITY = 'Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.';

const job = (id: number, conclusion: string, steps = 0) => ({ id, name: `job ${id}`, conclusion, steps: Array.from({ length: steps }, () => ({})), labels: ['macos-26'] });
const notes = (byId: Record<number, string[]>) => (id: number) => byId[id] ?? [];

describe('a CI job GitHub never gave a runner, tried again (#674)', () => {
  it('only a cancelled job with no step and GitHub’s “not acquired”; never one cancelled by hand, by a newer run, or one that ran', () => {
    const jobs = [job(1, 'cancelled'), job(2, 'cancelled'), job(3, 'cancelled'), job(4, 'cancelled', 5), job(5, 'failure'), job(6, 'cancelled')];
    const byId = notes({ 1: [NOT_ACQUIRED, CAPACITY], 2: [BY_HAND, CAPACITY], 3: [SUPERSEDED], 4: [NOT_ACQUIRED], 5: [NOT_ACQUIRED], 6: [CAPACITY] });
    expect(neverRan(jobs, byId).map((j) => j.id)).toEqual([1]);
  });

  it('tried again while attempts are left; at the last, not; with none stranded, not', () => {
    const jobs = [job(1, 'cancelled')];
    const byId = notes({ 1: [NOT_ACQUIRED] });
    expect(decide(jobs, byId, 1).rerun).toBe(true);
    expect(decide(jobs, byId, MAX_ATTEMPTS - 1).rerun).toBe(true);
    expect(decide(jobs, byId, MAX_ATTEMPTS)).toMatchObject({ rerun: false, why: expect.stringContaining('no more tries') });
    expect(decide([job(2, 'cancelled')], notes({ 2: [BY_HAND] }), 1)).toMatchObject({ rerun: false, stranded: [] });
  });
});
