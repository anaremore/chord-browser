/**
 * An extension that's stuck, got going again (#836). Chromium can leave an extension's process waiting for itself for good: it
 * runs the start of the worker while holding a lock, and if that start needs the process's main thread (its first drawing on a
 * canvas does) as the main thread wants the same lock, neither goes on. None of its pages come after that, so its button does
 * nothing until Chord quits. Ending the process is what helps: its next page has a new one. Loading the extension again doesn't,
 * as it goes back into the same process.
 *
 * Stuck and not slow: nothing of it is there that could be lost (`inUse`), an empty page of its own, which needs nothing from the
 * disk, gets no answer, and the process does no work meanwhile.
 */

/** A reading that can be trusted: one that isn't, or that falls, is as good as none. */
const known = (seconds: number | null): seconds is number => typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0;

/** How long a page is given to come before this looks. On a computer with twice the work it could do, the slowest took 0.2 s. */
export const COMES_MS = 2_000;
/** How long it's looked at then. */
export const LOOK_MS = 4_000;
/** The most processor time one that does nothing may have used meanwhile, in seconds: what it's measured in is coarse. */
const IDLE_S = 0.02;

export interface StuckDeps {
  /** An empty page of the extension's own, out of sight. `answered` settles once it's there or refused; `end` ends its process, and says whether it went. */
  empty(): { answered: Promise<unknown>; pid: () => number; processId: () => number; end(): Promise<boolean>; close(): void };
  /** The processor time a process has had, in seconds, or null if it isn't known. */
  worked(pid: number): number | null;
  /** Whether anything is there that would go with its process, or says the extension is well: Chromium's own number for it, or null while it isn't known. */
  inUse(processId: number | null): boolean;
  /** False if it's over meanwhile, or Chord hardly got to run (whileRunning). */
  wait(ms: number): Promise<boolean>;
}

/** True if it was stuck, and its process has ended. `over`: what was waited for came, the extension is gone, or Chord is quitting: its pages may be closed by then. */
export async function endIfStuck({ empty, worked, inUse, wait }: StuckDeps, over: () => boolean): Promise<boolean> {
  if (!(await wait(COMES_MS)) || over() || inUse(null)) return false;
  const page = empty();
  try {
    let answered = false;
    const heard = () => void (answered = true);
    page.answered.then(heard, heard);
    // A moment in, so what starting the page itself takes isn't counted.
    if (!(await wait(500)) || over()) return false;
    const pid = page.pid();
    const before = worked(pid);
    if (!(await wait(LOOK_MS - 500)) || over()) return false;
    const after = worked(pid);
    if (answered || pid !== page.pid() || !known(before) || !known(after) || after < before || after - before > IDLE_S || inUse(page.processId())) return false;
    return await page.end();
  } finally {
    page.close();
  }
}

const STEP_MS = 100;
/** A step that took this long: the computer slept, or had no time for Chord. It had none for the extension either, maybe. */
const LATE_MS = 500;
const TRIES = 5;

/**
 * Waits until Chord has had `ms` of running without a break, in steps. After a break it starts again, so what was slow has had its
 * time too. False after several breaks, as nothing can be said on a computer like that; and as soon as it's `over`.
 */
export async function whileRunning(
  ms: number,
  over: () => boolean = () => false,
  sleep: (ms: number) => Promise<unknown> = (n) => new Promise((resolve) => setTimeout(resolve, n)),
  now: () => number = Date.now,
): Promise<boolean> {
  let breaks = 0;
  for (let left = ms; left > 0; ) {
    const before = now();
    await sleep(Math.min(STEP_MS, left));
    if (over()) return false;
    if (now() - before <= LATE_MS) left -= STEP_MS;
    else if (++breaks === TRIES) return false;
    else left = ms;
  }
  return true;
}

/**
 * What `promise` comes to, or undefined once Chord has had `ms` of running without it, or as soon as it's `over`. A time that counts
 * only while Chord runs: one that slept in between has waited no longer.
 */
export function waited<T>(promise: Promise<T>, ms: number, over: () => boolean): Promise<T | undefined> {
  let settled = false;
  const end = () => void (settled = true);
  promise.then(end, end);
  return Promise.race([promise, whileRunning(ms, () => settled || over()).then(() => undefined)]);
}
