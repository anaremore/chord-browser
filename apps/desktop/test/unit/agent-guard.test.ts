import { describe, expect, it } from 'vitest';
import { AGENT_GUARD_KEY, installAgentGuard, installFrameGuard } from '../../src/preload/agent-guard';

/** A window with the guard installed: its listeners, its focus, and events sent through it. */
function guardWindow() {
  type Listener = (event: never) => void;
  const listeners = new Map<string, Listener[]>();
  const win = {
    document: { activeElement: null as object | null },
    addEventListener(type: string, listener: Listener) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    removeEventListener(type: string, listener: Listener) {
      listeners.set(
        type,
        (listeners.get(type) ?? []).filter((l) => l !== listener),
      );
    },
    setTimeout: (callback: () => void, ms: number) => setTimeout(callback, ms) as unknown as number,
    clearTimeout: (id: number) => clearTimeout(id),
    [AGENT_GUARD_KEY]: undefined as unknown,
  };
  installAgentGuard(win as never);
  const guard = win[AGENT_GUARD_KEY] as {
    arm(until: string, mark: string): boolean;
    disarm(waitMs: number): Promise<{ moved: boolean; lost: boolean; keydownPassed?: boolean } | { expired: true } | null>;
    seen(count: number, waitMs: number): Promise<boolean>;
  };
  /** An event through the window's capture listeners; whether the page would see it. */
  const send = (type: string, target?: object, isTrusted = true) => {
    let stopped = false;
    const event = { type, isTrusted, preventDefault: () => undefined, stopImmediatePropagation: () => void (stopped = true), composedPath: () => (target ? [target] : []) };
    for (const l of listeners.get(type) ?? []) l(event as never);
    return !stopped;
  };
  return { win, guard, send, listeners };
}

const MARK = `chord-guard-${'a1'.repeat(16)}`;

describe('the agent guard (preload/agent-guard.ts)', () => {
  it('takes input only for the element Chord’s focus check marked, and only while it has the focus', async () => {
    const { win, guard, send } = guardWindow();
    const field = {};
    const password = {};
    win.document.activeElement = field;
    expect(guard.arm('keyup', MARK)).toBe(true);
    // Before the check said which element: nothing.
    expect(send('keydown')).toBe(false);
    // Marked (the check fires the mark at it; no page sees it): its keys go.
    expect(send(MARK, field)).toBe(false);
    expect(send('keydown')).toBe(true);
    // The focus elsewhere: stopped.
    win.document.activeElement = password;
    expect(send('keypress')).toBe(false);
    // keyup is never stopped (a key may move the focus on purpose).
    expect(send('keyup')).toBe(true);
    expect(await guard.disarm(0)).toMatchObject({ moved: true, lost: false });
  });

  it('never takes what had the focus when it went up: the page moved it there and back around the check (the review of #117)', async () => {
    const { win, guard, send } = guardWindow();
    const field = {};
    const password = {};
    // The page put the focus on its password field right before the guard went up, and back on the element for the check.
    win.document.activeElement = password;
    guard.arm('beforeinput', MARK);
    win.document.activeElement = field;
    send(MARK, field);
    // And to the password field again before the text: stopped (the old guard took the password field as the element).
    win.document.activeElement = password;
    expect(send('beforeinput')).toBe(false);
    expect(await guard.disarm(0)).toMatchObject({ moved: true, lost: false });
  });

  it('nothing marked and no focus anywhere: still nothing passes (Neon, round 4 of #117)', async () => {
    const { win, guard, send } = guardWindow();
    win.document.activeElement = null;
    guard.arm('keyup', MARK);
    expect(send('keydown')).toBe(false);
    expect(await guard.disarm(0)).toMatchObject({ moved: true, lost: true });
  });

  it('says when a keydown has been handled, and whether one went through (the review of #117, round 5)', async () => {
    const { win, guard, send } = guardWindow();
    const field = {};
    win.document.activeElement = field;
    guard.arm('keyup', MARK);
    send(MARK, field);
    // Not yet: waits for it.
    const seen = guard.seen(1, 500);
    send('keydown');
    await expect(seen).resolves.toBe(true);
    // The page took the focus on it: the rest is stopped, and the keydown is said to have gone through.
    win.document.activeElement = {};
    expect(send('keypress')).toBe(false);
    send('keyup');
    expect(await guard.disarm(0)).toEqual({ moved: true, lost: false, keydownPassed: true, passed: 1, cancelled: 0 });
    // None comes: false, after the wait.
    guard.arm('keyup', MARK);
    await expect(guard.seen(1, 20)).resolves.toBe(false);
  });

  it('a keydown it stopped: seen, not through, and its keyup stopped too (never an orphan keyup for the page); seen() after the keydown came (round 5 of #117)', async () => {
    const { win, guard, send } = guardWindow();
    const field = {};
    win.document.activeElement = field;
    guard.arm('keyup', MARK);
    send(MARK, field);
    // The focus elsewhere before the keydown: stopped, and its keyup too.
    win.document.activeElement = {};
    expect(send('keydown')).toBe(false);
    await expect(guard.seen(1, 500)).resolves.toBe(true);
    expect(send('keyup')).toBe(false);
    expect(await guard.disarm(0)).toMatchObject({ moved: true, keydownPassed: false, passed: 0 });
    // A keydown that went through keeps its keyup, wherever the focus went.
    guard.arm('keyup', MARK);
    win.document.activeElement = field;
    send(MARK, field);
    expect(send('keydown')).toBe(true);
    win.document.activeElement = {};
    expect(send('keyup')).toBe(true);
    // seen() asked after the keydown already came: at once.
    await expect(guard.seen(1, 0)).resolves.toBe(true);
    await guard.disarm(0);
  });

  it('counts the presses it sees from before the page’s scripts, and says when one more came (round 5 of #117)', async () => {
    const { guard, send } = guardWindow();
    const g = guard as unknown as { pressMark(): number; pressSeen(mark: number, waitMs: number): Promise<boolean> };
    const mark = g.pressMark();
    const seen = g.pressSeen(mark, 500);
    send('mouseup');
    await expect(seen).resolves.toBe(true);
    // None more: false after the wait; an untrusted one never counts.
    send('mouseup', undefined, false);
    await expect(g.pressSeen(g.pressMark(), 20)).resolves.toBe(false);
  });

  it('a mark that isn’t Chord’s shape arms nothing, and the mark’s listener goes when the guard comes down', async () => {
    const { win, guard, send, listeners } = guardWindow();
    expect(guard.arm('keyup', 'keydown')).toBe(false);
    win.document.activeElement = {};
    guard.arm('keyup', MARK);
    expect(listeners.get(MARK)).toHaveLength(1);
    send(MARK, win.document.activeElement);
    send('keydown');
    send('keyup');
    expect(await guard.disarm(0)).toMatchObject({ moved: false, lost: false });
    expect(listeners.get(MARK)).toHaveLength(0);
    // Down: the page's keys go, untouched.
    expect(send('keydown')).toBe(true);
  });

  it('erased (the page ran document.open()): arming says dead, and nothing is armed (#354, Argon’s N1)', () => {
    type Listener = (event: never) => void;
    const listeners = new Map<string, Listener[]>();
    const win = {
      document: { activeElement: null as object | null },
      addEventListener(type: string, listener: Listener) {
        listeners.set(type, [...(listeners.get(type) ?? []), listener]);
      },
      removeEventListener() {},
      setTimeout: (callback: () => void, ms: number) => setTimeout(callback, ms) as unknown as number,
      clearTimeout: (id: number) => clearTimeout(id),
      Event: class {
        constructor(readonly type: string) {}
        stopImmediatePropagation() {}
      },
      dispatchEvent(event: { type: string }) {
        for (const l of listeners.get(event.type) ?? []) l(event as never);
        return true;
      },
      [AGENT_GUARD_KEY]: undefined as unknown,
    };
    installAgentGuard(win as never);
    const guard = win[AGENT_GUARD_KEY] as { arm(until: string, mark: string): boolean | 'dead'; live(): boolean };
    // Fresh: its listeners hear its own check (#403's live(), asked before typing's click: #430, SF).
    expect(guard.live()).toBe(true);
    expect(guard.arm('keyup', MARK)).toBe(true);
    listeners.clear();
    expect(guard.live()).toBe(false);
    expect(guard.arm('keyup', MARK)).toBe('dead');
  });

  it('the focus taken inside an insertion it let through (the field’s own beforeinput handler): cancelled, moved; passed stays, never tried again (#354, Argon’s B3; #368)', async () => {
    const { win, guard, listeners } = guardWindow();
    const field = {};
    win.document.activeElement = field;
    guard.arm('beforeinput', MARK);
    for (const l of listeners.get(MARK) ?? []) l({ type: MARK, isTrusted: false, preventDefault() {}, stopImmediatePropagation() {}, composedPath: () => [field] } as never);
    let prevented = false;
    const insertion = { type: 'beforeinput', isTrusted: true, eventPhase: 2, preventDefault: () => void (prevented = true), stopImmediatePropagation() {} };
    for (const l of listeners.get('beforeinput') ?? []) l(insertion as never);
    // Inside its dispatch, the page's handler moves the focus: its blur comes.
    win.document.activeElement = {};
    for (const l of listeners.get('blur') ?? []) l({ type: 'blur', isTrusted: true, preventDefault() {}, stopImmediatePropagation() {} } as never);
    expect(prevented).toBe(true);
    expect(await guard.disarm(0)).toMatchObject({ moved: true, passed: 1 });
  });
});

/**
 * #444: a frame's block, the preload's second layer in an agent's tab. A frame made while main's guard is up (asked as its
 * page starts: `upNow`) stops every trusted key and insertion from its start, whatever its origin: the cover for a
 * frame of another origin whose own guard in Chord's world isn't armed yet.
 */
describe('a frame’s block (preload/agent-guard.ts: installFrameGuard)', () => {
  function frameWindow(upNow: boolean) {
    type Listener = (event: never) => void;
    const listeners = new Map<string, Listener[]>();
    const win = {
      document: { activeElement: null as object | null },
      addEventListener: (type: string, listener: Listener) => listeners.set(type, [...(listeners.get(type) ?? []), listener]),
      removeEventListener: () => undefined,
      setTimeout: (callback: () => void, ms: number) => setTimeout(callback, ms) as unknown as number,
      clearTimeout: (id: number) => clearTimeout(id),
    };
    let arm: (up: boolean) => void = () => undefined;
    let stops = 0;
    installFrameGuard(win as never, (listener) => (arm = listener), () => stops++, upNow);
    const send = (type: string, isTrusted = true) => {
      let stopped = false;
      const event = { type, isTrusted, preventDefault: () => undefined, stopImmediatePropagation: () => void (stopped = true), composedPath: () => [] };
      for (const l of listeners.get(type) ?? []) l(event as never);
      return !stopped;
    };
    return { send, arm: (up: boolean) => arm(up), stops: () => stops };
  }

  it('made while the guard is up: every trusted key and insertion stopped from its start (never keyup, never the page’s own), and said', () => {
    const f = frameWindow(true);
    for (const type of ['keydown', 'keypress', 'beforeinput', 'compositionstart']) expect(f.send(type), type).toBe(false);
    expect(f.send('keyup')).toBe(true);
    expect(f.send('keydown', false), 'an untrusted one is the page’s own').toBe(true);
    expect(f.stops()).toBe(4);
    // Down: keys pass again.
    f.arm(false);
    expect(f.send('keydown')).toBe(true);
  });

  it('made while it’s down: keys pass until main puts it up', () => {
    const f = frameWindow(false);
    expect(f.send('keydown')).toBe(true);
    f.arm(true);
    expect(f.send('keydown')).toBe(false);
  });
});
