/**
 * When memory is too low for the speech engine (S21; plan.md: *The engine page*).
 *
 * Measured in a container with no swap (2026-12-03), with the real model: loading was killed with 0.7, 1.0 and 1.3 GB available
 * before it, every time, and went well with 1.6 GB and more. So after a crash with less than that, the next try would end the same
 * way, and warming it is no use. What's swapped out counts as free on Windows and Linux, which say how much there is. macOS makes swap
 * as it needs it: it loaded on an 8 GB Mac with 5 GB swapped out, so there only a Mac with next to nothing left is low.
 */
const TO_LOAD_MB = 1600;
const MAC_TO_LOAD_MB = 500;
/** Once loaded it needs no more, so it's let go of early only for a computer in real trouble. Not measured. */
const LOADED_MB = 300;

export interface Memory {
  platform: NodeJS.Platform;
  /** What programs can have without anything being swapped out, in bytes (`process.availableMemory`). */
  available: number;
  /** Swap that's free, in bytes; 0 where the system doesn't say. */
  swap: number;
}

export function lowMemory({ platform, available, swap }: Memory, loaded: boolean): boolean {
  const needed = loaded ? LOADED_MB : platform === 'darwin' ? MAC_TO_LOAD_MB : TO_LOAD_MB;
  return (available + swap) / 1_000_000 < needed;
}

/** This computer's, now. */
export const memoryNow = (): Memory => ({ platform: process.platform, available: process.availableMemory(), swap: (process.getSystemMemoryInfo?.().swapFree ?? 0) * 1024 });
