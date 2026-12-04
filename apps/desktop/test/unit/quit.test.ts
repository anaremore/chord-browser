/**
 * Quitting in order (main/quit.ts, #684): every part ends together under one limit, then chord-data closes, then the app
 * quits. Each part that could keep Chord from quitting has a row with the real service beside its other tests:
 * the assistant (assistant-acting-service), ad blocking's compiler (ad-blocking-pending), agents (agents), dictation
 * (dictation-service).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { endsWith, ownWindow } from '../../src/main/own-window';
import { GO_LIMIT_MS, KILL_LIMIT_MS, quitInOrder, QUIT_LIMIT_MS, Quitting } from '../../src/main/quit';

vi.mock('electron', () => ({ BaseWindow: class { isDestroyed = () => false; destroy = vi.fn(); } }));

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

  it('main’s quit waits for nothing outside it: every part ends through quitInOrder', () => {
    const source = readFileSync(join(import.meta.dirname, '../../src/main/index.ts'), 'utf8');
    const start = source.indexOf('new Quitting({');
    const made = source.slice(start, source.indexOf('\n  });\n', start));
    const call = made.indexOf('return {\n        parts: {');
    expect(call).toBeGreaterThan(0);
    expect(made.slice(0, call)).not.toMatch(/await |\.then\(|Promise\./);
    // Every service with a quit of its own is one of its parts, and nothing else in main calls one.
    const quits = [...source.matchAll(/(\w+)\??\.quit\(\)/g)].map((m) => m[1]).filter((name) => name !== 'app');
    expect(quits.sort()).toEqual(['agents', 'assistant', 'exporter', 'fileImporter', 'importer', 'syncService']);
    // The message box's dictation is loaded at its first use, so it's reached through a promise.
    for (const name of [...quits, 'adBlocking', 'dictation ??=']) expect(made.slice(call)).toContain(name!);
    // And nothing but this answers `before-quit`.
    expect(source).toContain('quitting.hear(app);');
    expect(source).not.toMatch(/before-quit|will-quit|once\('quit'/);
  });
});

describe('Quitting: once it has begun, it ends (#826)', () => {
  /** A quit as Electron runs it: `before-quit`, and with that let through, the windows going (`held`: one stays till it's ended, or even then). */
  function chord({ held = false as false | 'till it ends' | 'for good', parts = {} as Record<string, () => Promise<unknown> | void>, open = true } = {}) {
    const log: string[] = [];
    const world = { held, may: true };
    const quitting: Quitting = new Quitting({
      may: () => (log.push('may'), world.may),
      closing: () => void log.push('closing'),
      plan: () => (open ? { parts, close: async () => void log.push('saved') } : null),
      quit: () => quit(),
      exit: () => {
        log.push('exit');
        if (world.held !== 'for good') quitting.gone();
      },
      kill: () => void log.push('kill'),
      reopen: (urls) => void log.push(`reopen ${urls.join(' ')}`.trim()),
    });
    const quit = () => {
      let stopped = false;
      quitting.beforeQuit({ preventDefault: () => (stopped = true) });
      if (stopped) return void log.push('not yet');
      log.push('windows close');
      if (world.held) return;
      quitting.gone();
      log.push('gone');
    };
    return { log, world, quitting, quit };
  }

  it('its parts end, it’s saved, its windows go; nothing is left to wait for', async () => {
    const c = chord({ parts: { slow: after(100) } });
    expect(c.quitting.begun).toBe(false);
    c.quit();
    expect(c.quitting.begun).toBe(true);
    await vi.advanceTimersByTimeAsync(99);
    expect(c.log).toEqual(['may', 'closing', 'not yet']);
    await vi.advanceTimersByTimeAsync(1);
    expect(c.log.slice(3)).toEqual(['saved', 'closing', 'windows close', 'gone']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('*Quit* again while it’s saving waits for the first, however often: what’s written is written once, and before it goes', async () => {
    const c = chord({ parts: { slow: after(100) } });
    for (let i = 0; i < 3; i++) c.quit();
    await vi.advanceTimersByTimeAsync(50);
    c.quit();
    await vi.advanceTimersByTimeAsync(50);
    expect(c.log).toEqual(['may', 'closing', 'not yet', 'not yet', 'not yet', 'not yet', 'saved', 'closing', 'windows close', 'gone']);
  });

  it('stopped before it began (*Stay*): nothing ends, Chord’s own windows open as ever, and the next *Quit* is a whole one', async () => {
    const c = chord();
    c.world.may = false;
    c.quit();
    await vi.advanceTimersByTimeAsync(GO_LIMIT_MS * 2);
    expect([c.log, c.quitting.begun, c.quitting.startedAgain(['https://a.example/']), vi.getTimerCount()]).toEqual([['may', 'not yet'], false, false, 0]);
    c.world.may = true;
    c.quit();
    await vi.advanceTimersByTimeAsync(0);
    expect(c.log.slice(2)).toEqual(['may', 'closing', 'not yet', 'saved', 'closing', 'windows close', 'gone']);
  });

  it('something holds a window: it ends all the same, after its limit, and only then', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const c = chord({ held: 'for good' });
    c.quit();
    await vi.advanceTimersByTimeAsync(GO_LIMIT_MS - 1);
    expect(c.log.slice(-2)).toEqual(['closing', 'windows close']);
    // *Quit* again by then: it's saved, so the windows are asked to close once more. The limit stays the first one's.
    c.quit();
    expect(c.log.slice(-2)).toEqual(['closing', 'windows close']);
    await vi.advanceTimersByTimeAsync(1);
    expect(c.log.at(-1)).toBe('exit');
    expect(error).toHaveBeenCalledTimes(1);
    // (The process goes with that, and the timer with it, unless windows come faster than they go.)
    await vi.advanceTimersByTimeAsync(KILL_LIMIT_MS - 1);
    expect(c.log.at(-1)).toBe('exit');
    await vi.advanceTimersByTimeAsync(1);
    expect(c.log.at(-1)).toBe('kill');
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ['while it’s saving', 50, false, 'gone'],
    ['once it’s saved, with a window held', 200, 'till it ends', ''],
    ['after its limit, with a window that stays even then', 100 + GO_LIMIT_MS + 1, 'for good', 'kill'],
  ] as const)('started again %s: one new Chord as this one goes, with every link, and never before', async (_what, at, held, last) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const c = chord({ held, parts: { slow: after(100) } });
    c.quit();
    await vi.advanceTimersByTimeAsync(at);
    expect(c.quitting.startedAgain([])).toBe(true);
    expect(c.quitting.startedAgain(['https://a.example/', 'https://b.example/'])).toBe(true);
    expect(c.quitting.startedAgain(['https://c.example/'])).toBe(true);
    expect(c.log.join()).not.toContain('reopen');
    await vi.advanceTimersByTimeAsync(GO_LIMIT_MS - 1);
    const reopened = 'reopen https://a.example/ https://b.example/ https://c.example/';
    expect(c.log.slice(last ? -2 : -1)).toEqual([reopened, last].filter(Boolean));
    // It goes: nothing waits to end it any more.
    expect(vi.getTimerCount()).toBe(0);
    // Told twice that it goes, it starts one.
    c.quitting.gone();
    expect(c.log.filter((line) => line.startsWith('reopen'))).toEqual([reopened]);
  });

  it('started again with no link is started again; not started, it isn’t', async () => {
    for (const again of [true, false]) {
      const c = chord();
      c.quit();
      if (again) c.quitting.startedAgain([]);
      await vi.advanceTimersByTimeAsync(0);
      expect(c.log.includes('reopen')).toBe(again);
    }
  });

  it('every window in main is made in own-window.ts, or Electron tells of it, so one made once it has begun goes', () => {
    const main = join(import.meta.dirname, '../../src/main');
    const files = readdirSync(main, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'));
    const made = (kind: string) => files.filter((file) => new RegExp(`new ${kind}\\(|extends ${kind}\\b`).test(readFileSync(join(main, file), 'utf8'))).map((file) => file.replaceAll(sep, '/'));
    expect([made('BaseWindow'), made('BrowserWindow')]).toEqual([['own-window.ts'], ['extensions/index.ts']]);
    const index = readFileSync(join(main, 'index.ts'), 'utf8');
    expect(index).toContain("app.on('browser-window-created', (_event, window) => windowMade(window));");
    expect(index).toContain('endsWith(() => quitting.begun);');
  });

  it('a window made then goes a turn later; one made before stays', async () => {
    let ends = false;
    endsWith(() => ends);
    const window = () => ownWindow({}) as unknown as { destroy: Mock };
    const before = window();
    ends = true;
    const then = window();
    expect(then.destroy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);
    expect([before.destroy.mock.calls.length, then.destroy.mock.calls.length]).toEqual([0, 1]);
    endsWith(() => false);
  });

  it('nothing open yet (it quits as it starts): it goes at once, with the same limit', () => {
    const c = chord({ open: false });
    c.quit();
    expect([c.log, c.quitting.begun, vi.getTimerCount()]).toEqual([['may', 'closing', 'windows close', 'gone'], true, 0]);
  });

  it('nor does a window hold it then', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const c = chord({ open: false, held: 'till it ends' });
    c.quit();
    await vi.advanceTimersByTimeAsync(GO_LIMIT_MS - 1);
    expect(c.log.at(-1)).toBe('windows close');
    await vi.advanceTimersByTimeAsync(1);
    expect(c.log.at(-1)).toBe('exit');
  });
});
