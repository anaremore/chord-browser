import { afterEach, describe, expect, it } from 'vitest';
import { brokenTimers, isTimerCallbackError, startTimerDiagnostic, stopTimerDiagnostic, timerDiagnosticWanted } from '../../src/main/timer-diagnostic';

describe('the timer diagnostic (#514)', () => {
  afterEach(() => stopTimerDiagnostic());

  it('is on only with CHORD_E2E_TIMER_DIAG=1', () => {
    expect(timerDiagnosticWanted({ CHORD_E2E_TIMER_DIAG: '1' })).toBe(true);
    expect(timerDiagnosticWanted({ CHORD_E2E_TIMER_DIAG: 'true' })).toBe(false);
    expect(timerDiagnosticWanted({})).toBe(false);
  });

  it('knows the error it diagnoses', () => {
    expect(isTimerCallbackError(new TypeError('timer._onTimeout is not a function'))).toBe(true);
    expect(isTimerCallbackError(new TypeError('x is not a function'))).toBe(false);
    expect(isTimerCallbackError('timer._onTimeout is not a function')).toBe(false);
  });

  it('lists a tracked timer whose callback is gone, with Node’s fields and where it was made; not the others', async () => {
    startTimerDiagnostic();
    const madeHere = () => setTimeout(() => {}, 60_000);
    const broken = madeHere() as unknown as { _onTimeout: unknown };
    const fine = setTimeout(() => {}, 60_000);
    const viaModule = (await import('node:timers')).setInterval(() => {}, 60_000) as unknown as { _onTimeout: unknown };
    broken._onTimeout = null;
    viaModule._onTimeout = undefined;
    const text = brokenTimers();
    expect(text).toContain('setTimeout made');
    expect(text).toContain('"_onTimeout":null');
    expect(text).toContain('"_idleTimeout":60000');
    expect(text).toContain('timer-diagnostic.test.ts');
    expect(text).toContain('setInterval made');
    expect(text.match(/ made /g)).toHaveLength(2);
    clearTimeout(fine);
    clearTimeout(broken as never);
    clearInterval(viaModule as never);
  });

  it('says so when none is found, and leaves the timers as they were once stopped', () => {
    const original = globalThis.setTimeout;
    startTimerDiagnostic();
    expect(globalThis.setTimeout).not.toBe(original);
    expect(brokenTimers()).toMatch(/^none of the last \d+ timers tracked/);
    stopTimerDiagnostic();
    expect(globalThis.setTimeout).toBe(original);
  });
});
