/**
 * #595: a computer offline a long time rejoins (the sync simulation's computers, test/sim: a real chord.db each, main's
 * and chord-data's own code, one shared folder through a sync app). Computer c goes offline and, there, renames a folder
 * and the chord, and makes a pinned tab and a folder of its own. Three days later a renames the folder, b renames the
 * chord, and a pins a tab. Then c is back. Its older renames don't win over the newer ones; what it made arrives
 * everywhere; what a made reaches c; and every invariant (no lost edits, no reverts, one merged copy) holds.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', async () => (await import('../sim/electron')).electron);
const { runOfflineRejoin } = await import('../sim/sim');

describe('a computer offline a long time rejoins with older edits (#595)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'Date'] });
    vi.setSystemTime(new Date('2026-10-26T12:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  for (const seed of [1, 2, 3]) {
    it(`the newer edits win, what each made arrives everywhere, nothing is lost (seed ${seed})`, async () => {
      const result = await runOfflineRejoin(seed);
      if (result.violations.length > 0) console.log(result.trace.slice(-150).join('\n'));
      expect(result.violations).toEqual([]);
      // The premise: offline, nothing went either way.
      expect(result.apart).toBe(true);
      for (const name of ['a', 'b', 'c']) {
        const seen = result.seen[name]!;
        expect(seen.folder, `${name}: the folder`).toBe('Reading (a, later)');
        expect(seen.chord, `${name}: the chord`).toBe('Home (b, later)');
        expect(seen.theirs, `${name}: a's tab`).toHaveLength(1);
        expect(seen.mine, `${name}: c's tab and folder`).toHaveLength(2);
      }
    }, 300_000);
  }
});
