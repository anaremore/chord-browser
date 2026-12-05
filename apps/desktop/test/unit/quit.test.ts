/**
 * Quitting in order (main/quit.ts, #684): every part ends together under one limit, then chord-data closes, then the app
 * quits. Each part that could keep Chord from quitting has a row with the real service beside its other tests:
 * the assistant (assistant-acting-service), ad blocking's compiler (ad-blocking-pending), agents (agents), dictation
 * (dictation-service).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { quitInOrder, QUIT_LIMIT_MS } from '../../src/main/quit';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const never = () => new Promise<void>(() => undefined);
const after = (ms: number) => () => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A quit with these parts: what happened, in order, and when Chord quit. */
function quitting(parts: Record<string, () => Promise<unknown> | void | undefined>) {
  const order: string[] = [];
  const began = Date.now();
  let quitAt: number | null = null;
  const done = quitInOrder({
    parts,
    close: async () => void order.push('close'),
    quit: () => {
      order.push('quit');
      quitAt = Date.now() - began;
    },
  });
  return { order, done, quitAt: () => quitAt };
}

describe('quitInOrder', () => {
  it('nothing stuck: chord-data closes as the last part ends, and Chord quits: the limit is never waited for', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const q = quitting({ a: after(30), b: () => undefined, c: after(80) });
    await vi.advanceTimersByTimeAsync(79);
    expect(q.order).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(q.order).toEqual(['close', 'quit']);
    expect(q.quitAt()).toBe(80);
    expect(warn).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('one part never ends: the others are waited for together, and chord-data still closes, at the limit', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const q = quitting({ stuck: never, slow: after(QUIT_LIMIT_MS - 100) });
    await vi.advanceTimersByTimeAsync(QUIT_LIMIT_MS - 1);
    expect(q.order).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(q.order).toEqual(['close', 'quit']);
    // Said, by name: what wasn't waited for.
    expect(warn.mock.calls).toEqual([['[chord] quitting without waiting longer for: stuck']]);
  });

  it('a part that throws or fails cuts none of the others short, and one that fails after the limit is heard, never unhandled', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const q = quitting({
      throws: () => {
        throw new Error('at once');
      },
      fails: async () => Promise.reject(new Error('soon')),
      slow: after(500),
      late: async () => {
        await after(QUIT_LIMIT_MS + 1000)();
        throw new Error('late');
      },
    });
    await vi.advanceTimersByTimeAsync(499);
    expect(q.order).toEqual([]);
    await vi.advanceTimersByTimeAsync(QUIT_LIMIT_MS);
    expect(q.order).toEqual(['close', 'quit']);
    expect(error).toHaveBeenCalledTimes(2);
    // vitest fails the run on an unhandled rejection.
    await vi.advanceTimersByTimeAsync(2000);
    expect(error).toHaveBeenCalledTimes(3);
    expect(q.order).toEqual(['close', 'quit']);
  });

  it('chord-data’s close failing still quits', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const quit = vi.fn();
    await quitInOrder({ parts: {}, close: async () => Promise.reject(new Error('gone')), quit });
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it('main’s before-quit waits for nothing outside it: every part ends through quitInOrder', () => {
    const source = readFileSync(join(import.meta.dirname, '../../src/main/index.ts'), 'utf8');
    const start = source.indexOf("app.on('before-quit'");
    const handler = source.slice(start, source.indexOf('\n  });\n', start));
    const call = handler.indexOf('void quitInOrder({');
    expect(call).toBeGreaterThan(0);
    expect(handler.slice(0, call)).not.toMatch(/await |\.then\(|Promise\./);
    // Every service with a quit of its own is one of its parts, and nothing else in main calls one.
    const quits = [...source.matchAll(/(\w+)\??\.quit\(\)/g)].map((m) => m[1]).filter((name) => name !== 'app');
    expect(quits.sort()).toEqual(['agents', 'assistant', 'exporter', 'fileImporter', 'importer', 'syncService']);
    // The message box's dictation is loaded at its first use, so it's reached through a promise.
    for (const name of [...quits, 'adBlocking', 'dictation ??=']) expect(handler.slice(call)).toContain(name!);
  });
});
