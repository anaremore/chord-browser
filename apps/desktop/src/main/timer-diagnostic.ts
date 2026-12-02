/**
 * Which Node timer fired with no callback (#514): a test-only diagnostic for `TypeError: timer._onTimeout is not a
 * function`, thrown from Node's timer list in main (seen once, media.spec.ts on Windows).
 *
 * On only with `CHORD_E2E_TIMER_DIAG=1` (media.spec.ts sets it; any repro can). It wraps `setTimeout` and
 * `setInterval` (the globals and `node:timers`' own, so a dependency's are seen too) to keep, for the last
 * TRACKED_MAX timers made, where each was made: a weak reference, and its creation stack. When main catches that
 * error, `brokenTimers()` lists the tracked ones whose `_onTimeout` isn't a function, with Node's own fields on them
 * (`_idleTimeout`, `_idleStart`, `_repeat`, `_destroyed`): the timer list's suspect, and the code that made it.
 *
 * Off, it does nothing at all. On, each timer made costs a stack trace: a test's price, never a user's.
 */
import { createRequire, syncBuiltinESMExports } from 'node:module';
import type * as Timers from 'node:timers';

/** How many of the latest timers are kept. */
const TRACKED_MAX = 5000;
/** How many broken ones are listed. */
const LISTED_MAX = 10;

interface Tracked {
  readonly ref: WeakRef<object>;
  readonly stack: string;
  readonly kind: 'setTimeout' | 'setInterval';
  readonly at: number;
}

/** Node's own fields on a Timeout, as its timer list reads them. */
interface NodeTimeout {
  _onTimeout?: unknown;
  _idleTimeout?: unknown;
  _idleStart?: unknown;
  _repeat?: unknown;
  _destroyed?: unknown;
}

let ring: Tracked[] = [];
let next = 0;
let restore: (() => void) | null = null;

/** Whether the diagnostic is wanted: only with the test-only flag. */
export const timerDiagnosticWanted = (env: NodeJS.ProcessEnv = process.env): boolean => env['CHORD_E2E_TIMER_DIAG'] === '1';

/** Whether an uncaught error is the one this diagnoses. */
export const isTimerCallbackError = (error: unknown): boolean => error instanceof TypeError && /_onTimeout is not a function/.test(error.message);

/** Starts tracking timers made from now on. Idempotent; `stopTimerDiagnostic` puts the originals back (tests). */
export function startTimerDiagnostic(): void {
  if (restore) return;
  const timers = createRequire(import.meta.url)('node:timers') as typeof Timers;
  const originals = { globalTimeout: globalThis.setTimeout, globalInterval: globalThis.setInterval, timeout: timers.setTimeout, interval: timers.setInterval };
  const track = (kind: Tracked['kind'], made: unknown): void => {
    if (typeof made !== 'object' || made === null) return;
    const entry: Tracked = { ref: new WeakRef(made), stack: (new Error().stack ?? '').split('\n').slice(3, 11).join('\n'), kind, at: Date.now() };
    if (ring.length < TRACKED_MAX) ring.push(entry);
    else ring[next] = entry;
    next = (next + 1) % TRACKED_MAX;
  };
  const wrap = <F extends (...args: never[]) => unknown>(kind: Tracked['kind'], original: F): F =>
    Object.assign(function (this: unknown, ...args: Parameters<F>) {
      const made = original.apply(this, args);
      track(kind, made);
      return made;
    }, original) as unknown as F;
  globalThis.setTimeout = wrap('setTimeout', originals.globalTimeout);
  globalThis.setInterval = wrap('setInterval', originals.globalInterval);
  timers.setTimeout = wrap('setTimeout', originals.timeout);
  timers.setInterval = wrap('setInterval', originals.interval);
  syncBuiltinESMExports();
  restore = () => {
    globalThis.setTimeout = originals.globalTimeout;
    globalThis.setInterval = originals.globalInterval;
    timers.setTimeout = originals.timeout;
    timers.setInterval = originals.interval;
    syncBuiltinESMExports();
  };
}

/** Stops tracking, and forgets what was tracked (tests). */
export function stopTimerDiagnostic(): void {
  restore?.();
  restore = null;
  ring = [];
  next = 0;
}

/**
 * The tracked timers whose `_onTimeout` isn't a function, newest first: what the timer list may have fired. Each with
 * Node's fields and where it was made. A line saying none were found when none were (the timer wasn't tracked: made
 * before the diagnostic started, or more than TRACKED_MAX timers ago).
 */
export function brokenTimers(): string {
  const broken = ring
    .map((t) => ({ t, timer: t.ref.deref() as NodeTimeout | undefined }))
    .filter((x): x is { t: Tracked; timer: NodeTimeout } => !!x.timer && typeof x.timer._onTimeout !== 'function')
    .sort((a, b) => b.t.at - a.t.at)
    .slice(0, LISTED_MAX);
  if (!broken.length) return `none of the last ${ring.length} timers tracked has a non-function _onTimeout`;
  return broken
    .map(({ t, timer }) => {
      const fields = { _onTimeout: timer._onTimeout === null ? null : typeof timer._onTimeout, _idleTimeout: timer._idleTimeout, _idleStart: timer._idleStart, _repeat: typeof timer._repeat === 'number' ? timer._repeat : timer._repeat === null ? null : typeof timer._repeat, _destroyed: timer._destroyed };
      return `${t.kind} made ${new Date(t.at).toISOString()} ${JSON.stringify(fields)}\n${t.stack}`;
    })
    .join('\n');
}
