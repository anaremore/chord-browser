/** When memory is too low for the speech engine (S21, main/dictation/memory.ts). */
import { describe, expect, it } from 'vitest';
import { lowMemory, memoryNow, toLoad } from '../../src/main/dictation/memory';

const MB = 1_000_000;
describe('low memory', () => {
  it.each([
    // What was measured with no swap: killed at 1311 MB, fine at 1625 MB.
    ['linux', 1311, 0, false, true],
    ['linux', 1625, 0, false, false],
    ['linux', 900, 800, false, false],
    // Windows' number has the memory in it already.
    ['win32', 900, 1400, false, true],
    ['win32', 900, 8000, false, false],
    ['win32', 1599, 0, false, true],
    ['win32', 1600, 0, false, false],
    // An 8 GB Mac with 5 GB swapped out loaded it, with 1711 MB available.
    ['darwin', 1711, 0, false, false],
    ['darwin', 500, 0, false, false],
    ['darwin', 499, 0, false, true],
    // Loaded already: only for a computer in trouble.
    ['linux', 400, 0, true, false],
    ['linux', 250, 0, true, true],
    ['darwin', 250, 0, true, true],
  ] as const)('%s, %i MB available and %i MB of swap, loaded: %s: %s', (platform, available, swap, loaded, low) => {
    expect(lowMemory({ platform, available: available * MB, swap: swap * MB }, loaded)).toBe(low);
  });

  it('what it says it needs is where it’s low', () => expect(['linux', 'win32', 'darwin'].map((platform) => toLoad({ platform: platform as NodeJS.Platform }))).toEqual([1600 * MB, 1600 * MB, 500 * MB]));

  it('Electron’s swap is in KB, and Node has none', () => {
    const node = process as unknown as { getSystemMemoryInfo?: () => { swapFree: number } };
    expect(memoryNow().swap).toBe(0);
    node.getSystemMemoryInfo = () => ({ swapFree: 3 });
    try {
      expect(memoryNow().swap).toBe(3072);
    } finally {
      delete node.getSystemMemoryInfo;
    }
  });

  it('reads this computer’s', () => {
    expect(memoryNow()).toMatchObject({ platform: process.platform, available: expect.any(Number) as number, swap: expect.any(Number) as number });
  });
});
