import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { medianWeights, parseDurations, weightsFrom, withWeights } from '../ci/e2e-shard-weights.mjs';
import { filesFor, plan, readMap, specFiles } from '../ci/e2e-shards.mjs';

const E2E = join(import.meta.dirname, '..', '..', 'apps', 'desktop', 'test', 'e2e');

describe('plan', () => {
  const map = { separate: ['perf.spec.ts'], weights: { 'a.spec.ts': 100, 'b.spec.ts': 60, 'c.spec.ts': 50, 'd.spec.ts': 40, 'perf.spec.ts': 500 } };

  it('gives the longest files first to the shard with the least time so far', () => {
    const shards = plan(['a.spec.ts', 'b.spec.ts', 'c.spec.ts', 'd.spec.ts'], 2, map);
    expect(shards).toEqual([
      { files: ['a.spec.ts', 'd.spec.ts'], seconds: 140 },
      { files: ['b.spec.ts', 'c.spec.ts'], seconds: 110 },
    ]);
  });

  it('deals files the map doesn’t know round-robin, and leaves out the ones it sets apart', () => {
    const shards = plan(['a.spec.ts', 'new-1.spec.ts', 'new-2.spec.ts', 'new-3.spec.ts', 'perf.spec.ts'], 2, map);
    expect(shards.map((shard) => shard.files)).toEqual([
      ['a.spec.ts', 'new-1.spec.ts', 'new-3.spec.ts'],
      ['new-2.spec.ts'],
    ]);
  });

  it('refuses a shard count that isn’t a whole number from 1', () => {
    expect(() => plan([], 0, map)).toThrow();
    expect(() => plan([], 1.5, map)).toThrow();
  });
});

describe('a platform’s own weights (#436)', () => {
  const linux = { 'a.spec.ts': 100, 'b.spec.ts': 10 };
  const mac = { 'a.spec.ts': 10, 'b.spec.ts': 100 };
  const written = (map: object) => {
    const dir = mkdtempSync(join(tmpdir(), 'chord-shards-'));
    const file = join(dir, 'map.json');
    writeFileSync(file, JSON.stringify(map));
    return { file, done: () => rmSync(dir, { recursive: true, force: true }) };
  };

  it('readMap gives a platform its own weights when the map has them, and every other platform Linux’s', () => {
    const { file, done } = written({ separate: ['perf.spec.ts'], weights: linux, platforms: { 'macOS arm64': { run: 1, weights: mac } } });
    try {
      expect(readMap(file, 'macOS arm64')).toEqual({ separate: ['perf.spec.ts'], weights: mac });
      expect(readMap(file, 'Windows x64')).toEqual({ separate: ['perf.spec.ts'], weights: linux });
      expect(readMap(file, '')).toEqual({ separate: ['perf.spec.ts'], weights: linux });
    } finally {
      done();
    }
  });

  it('withWeights puts Linux x64 X11’s run at the top and another runner’s under platforms, keeping the rest', () => {
    const old = { separate: ['perf.spec.ts'], run: 1, weights: linux, platforms: { 'macOS x64': { run: 2, weights: mac } } };
    expect(withWeights(old, 'Linux x64 · X11', 9, mac)).toEqual({ ...old, run: 9, weights: mac });
    expect(withWeights(old, 'macOS arm64', 9, mac)).toEqual({ ...old, platforms: { 'macOS x64': { run: 2, weights: mac }, 'macOS arm64': { run: 9, weights: mac } } });
  });

  it('every platform’s shards in the real map run every file but perf.spec.ts exactly once', () => {
    const files = specFiles(E2E);
    for (const platform of ['Linux x64 · X11', 'macOS arm64', 'Windows x64']) {
      const map = readMap(undefined, platform);
      const all = [1, 2].map((i) => filesFor(`${i}/2`, E2E, map)).flat();
      expect(all.sort(), platform).toEqual(files.filter((file) => file !== 'perf.spec.ts'));
    }
  });
});

describe('filesFor, on the real spec files and map', () => {
  const files = specFiles(E2E);
  const map = readMap();

  it.each([3, 6])('%i shards run every file but perf.spec.ts exactly once', (count) => {
    const all = Array.from({ length: count }, (_, i) => filesFor(`${i + 1}/${count}`, E2E, map)).flat();
    expect(all.sort()).toEqual(files.filter((file) => file !== 'perf.spec.ts'));
  });

  it('runs perf.spec.ts alone for `perf`', () => {
    expect(filesFor('perf', E2E, map)).toEqual(['perf.spec.ts']);
  });

  it('refuses anything else, so a typo never runs nothing and passes', () => {
    for (const value of ['', '0/6', '7/6', '1-6', 'all']) expect(() => filesFor(value, E2E, map)).toThrow();
  });

  it('knows almost every file: a map that knows few balances nothing (refresh it: scripts/ci/e2e-shard-weights.mjs)', () => {
    const unknown = files.filter((file) => map.weights[file] === undefined);
    expect(unknown.length).toBeLessThanOrEqual(Math.max(3, Math.ceil(files.length / 10)));
  });
});

describe('medianWeights (#449)', () => {
  /** One job's log: a test of `file` that took `s` seconds. */
  const job = (...tests: [string, number][]) => tests.map(([file, s], i) => `2026-11-29T06:00:00.0000000Z   ✓   ${i + 1} test/e2e/${file}:1:1 › a test (${s}s)`).join('\n');

  it('weighs each file by its median across runs, each run’s jobs (and retries) added up first', () => {
    const weights = medianWeights([
      // A run with a.spec.ts's retry (two jobs' worth): 100 + 100.
      [job(['a.spec.ts', 100]), job(['a.spec.ts', 100], ['b.spec.ts', 30])],
      [job(['a.spec.ts', 60], ['b.spec.ts', 40])],
      [job(['a.spec.ts', 70], ['b.spec.ts', 50])],
    ]);
    // a: 200, 60, 70 → 70 (the retry's run never decides it); b: 30, 40, 50 → 40.
    expect(weights).toEqual({ 'a.spec.ts': 70, 'b.spec.ts': 40 });
  });

  it('a file in only some runs is weighed by those; two runs give the middle of the two', () => {
    expect(medianWeights([[job(['a.spec.ts', 10], ['new.spec.ts', 5])], [job(['a.spec.ts', 20])]])).toEqual({ 'a.spec.ts': 15, 'new.spec.ts': 5 });
  });

  it('one run gives that run’s own weights, as before', () => {
    const logs = [job(['a.spec.ts', 12.34]), job(['b.spec.ts', 1])];
    expect(medianWeights([logs])).toEqual(weightsFrom(logs));
  });
});

describe('parseDurations', () => {
  it('adds up each file’s tests from the list reporter, retries too, in s, ms and m', () => {
    const log = [
      '2026-11-24T06:44:24.7253224Z   ✓    1 test/e2e/a11y.spec.ts:98:5 › light › the browser window (22.4s)',
      '2026-11-24T06:44:35.4100826Z   ✓    2 test/e2e/a11y.spec.ts:210:5 › light › the command bar (850ms)',
      '2026-11-24T06:45:00.0000000Z   ✘    3 test\\e2e\\proxies.spec.ts:383:1 › SOCKS5 sends sites’ names (1.5m)',
      '2026-11-24T06:46:00.0000000Z   ✓    4 test\\e2e\\proxies.spec.ts:383:1 › SOCKS5 sends sites’ names (retry #1) (10s)',
      '2026-11-24T05:08:49.1696284Z   -  72 test/e2e/updates.spec.ts:92:1 › a signed update downloads in the background',
      '2026-11-24T06:54:28.6025160Z   101 passed (10.5m)',
    ].join('\n');
    expect(parseDurations(log)).toEqual({ 'a11y.spec.ts': 23.25, 'proxies.spec.ts': 100 });
  });

  it('sums several shards’ logs, to a tenth of a second', () => {
    const one = '  ✓  1 test/e2e/a.spec.ts:1:1 › x (1.04s)';
    const two = '  ✓  1 test/e2e/a.spec.ts:2:1 › y (2.02s)\n  ✓  2 test/e2e/b.spec.ts:1:1 › z (3s)';
    expect(weightsFrom([one, two])).toEqual({ 'a.spec.ts': 3.1, 'b.spec.ts': 3 });
  });
});
