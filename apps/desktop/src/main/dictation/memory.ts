/**
 * When memory is too low for the speech engine (S21; plan.md: *The engine page*).
 *
 * Measured in a container with no swap (2026-12-03), with the real model: loading was killed with 0.7, 1.0 and 1.3 GB available
 * before it, every time, and went well with 1.6 GB and more. So after a crash with less than that, the next try would end the same
 * way, and warming it is no use. Free swap counts too. macOS makes swap as it needs it, and what's
 * available there has inactive pages in it that may be programs' own: it loaded on an 8 GB Mac with 5 GB swapped out and 1.7 GB available. So
 * there only a Mac with next to nothing left is low. (Not measured.)
 */
const TO_LOAD_MB = 1600;
const MAC_TO_LOAD_MB = 500;
/** Once loaded it needs no more, so it's let go of early only for a computer in real trouble. Not measured. */
const LOADED_MB = 300;

export interface Memory {
  platform: NodeJS.Platform;
  /** What programs can have without anything being swapped out, in bytes (`process.availableMemory`). */
  available: number;
  /** Swap that's free, in bytes; 0 where the system doesn't say. On Windows it's what programs can still be given in all, memory and page file (Chromium's `ullAvailPageFile`). */
  swap: number;
}

/** What one takes as it loads, in bytes: what's said when there's too little. (A Mac makes room as it goes, so it's only low with far less.) */
export const TO_LOAD = TO_LOAD_MB * 1_000_000;

export function lowMemory({ platform, available, swap }: Memory, loaded: boolean): boolean {
  const needed = loaded ? LOADED_MB : platform === 'darwin' ? MAC_TO_LOAD_MB : TO_LOAD_MB;
  const free = platform === 'win32' ? swap || available : available + swap;
  return free / 1_000_000 < needed;
}

/** This computer's, now. Electron says swap in KB. */
export const memoryNow = (): Memory => ({ platform: process.platform, available: process.availableMemory(), swap: (process.getSystemMemoryInfo?.().swapFree ?? 0) * 1024 });
