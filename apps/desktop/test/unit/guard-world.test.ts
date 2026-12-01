import { describe, expect, it, vi } from 'vitest';
import { AGENT_GUARD_SCRIPT, AGENT_GUARD_WORLD, armedBorn, GUARD_SETUP_MS, guardOps, type GuardSend } from '../../src/main/control/guard-world';

/** An event as the page's DOM has it: its phase while it's dispatched, and what was done to it. */
class FakeEvent {
  isTrusted = false;
  eventPhase = 0;
  defaultPrevented = false;
  stopped = false;
  path: object[] = [];
  constructor(readonly type: string) {}
  preventDefault() {
    this.defaultPrevented = true;
  }
  stopImmediatePropagation() {
    this.stopped = true;
  }
  composedPath() {
    return this.path;
  }
}

type Listener = (event: FakeEvent) => void;

/** A window: its listeners in the order they were added, as a page's capture listeners on it run. */
class FakeTarget {
  listeners = new Map<string, Listener[]>();
  addEventListener(type: string, listener: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  removeEventListener(type: string, listener: Listener) {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((l) => l !== listener),
    );
  }
  dispatchEvent(event: FakeEvent) {
    event.eventPhase = 2;
    for (const l of [...(this.listeners.get(event.type) ?? [])]) {
      if (event.stopped) break;
      l(event);
    }
    event.eventPhase = 0;
    return !event.defaultPrevented;
  }
}

type Api = {
  live(): boolean;
  arm(role: string, until?: string, mark?: string): boolean;
  disarm(waitMs: number): Promise<Record<string, unknown> | null>;
  unblock(): { moved: boolean };
  walk(op: string, role?: string, until?: string, mark?: string): unknown[];
  armedNow(): boolean;
};
const SYM = Symbol.for('chord.agentGuard');

/** A document's window with the guard installed in it (`parent`: the window above, of the same origin). */
function guarded(parent?: FakeWindow): FakeWindow {
  const win = new FakeTarget() as FakeWindow;
  win.document = Object.assign(Object.create(win) as object, { activeElement: null as object | null });
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.frames = [];
  Object.defineProperty(win, 'parent', { get: () => parent ?? win, configurable: true });
  install(win);
  if (parent) parent.frames.push(win);
  return win;
}
/** A document's window whose parent is of another origin (reading anything of it throws), with the guard installed. */
function guardedAcross(): FakeWindow {
  const win = new FakeTarget() as FakeWindow;
  win.document = Object.assign(Object.create(win) as object, { activeElement: null as object | null });
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.frames = [];
  const across = new Proxy({}, { get: () => { throw new Error('SecurityError'); } });
  Object.defineProperty(win, 'parent', { get: () => across, configurable: true });
  install(win);
  return win;
}
type FakeWindow = FakeTarget & { document: { activeElement: object | null }; setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout; frames: unknown[]; [SYM]?: Api };
const install = (win: FakeWindow) => new Function('globalThis', 'EventTarget', 'Event', `return ${AGENT_GUARD_SCRIPT}`)(win, FakeTarget, FakeEvent) as boolean;
const api = (win: FakeWindow) => (win as unknown as Record<symbol, Api>)[SYM]!;

/** A trusted event through the window: whether the page would get it (and its default). */
const send = (win: FakeWindow, type: string, path: object[] = []) => {
  const event = new FakeEvent(type);
  event.isTrusted = true;
  event.path = path;
  win.dispatchEvent(event);
  return { reached: !event.stopped, prevented: event.defaultPrevented, event };
};

const MARK = `chord-guard-${'b2'.repeat(16)}`;

describe('the guard in its own world (#354: control/guard-world.ts)', () => {
  it('is live once installed; erased (document.open()), it says so, and installed again it is live again', () => {
    const win = guarded();
    expect(api(win).live()).toBe(true);
    win.listeners.clear();
    expect(api(win).live()).toBe(false);
    expect(install(win)).toBe(true);
    expect(api(win).live()).toBe(true);
  });

  it('a window given another document (a srcdoc or blob: frame’s reused Window): not live, and installed again it is (#368 round 2: B2’s document layer)', () => {
    const win = guarded();
    expect(api(win).live()).toBe(true);
    win.document = Object.assign(Object.create(win) as object, { activeElement: null as object | null });
    expect(api(win).live()).toBe(false);
    expect(install(win)).toBe(true);
    expect(api(win).live()).toBe(true);
  });

  it('a page listener there first that stops its event: not live (Argon’s SF2: by the event itself, no page can fake it)', () => {
    const win = new FakeTarget() as FakeWindow;
    win.document = Object.assign(Object.create(win) as object, { activeElement: null as object | null });
    win.setTimeout = setTimeout;
    win.clearTimeout = clearTimeout;
    win.frames = [];
    win.addEventListener('keydown', (e) => e.stopImmediatePropagation());
    install(win);
    expect(api(win).live()).toBe(false);
  });

  it('installs under named elements that shadow its names (a div with its id, a form called addEventListener)', () => {
    const win = new FakeTarget() as FakeWindow & Record<string, unknown>;
    win.document = Object.assign(Object.create(win) as object, { activeElement: null as object | null });
    win.setTimeout = setTimeout;
    win.clearTimeout = clearTimeout;
    win.frames = [];
    win['__chordAgentGuard'] = { tagName: 'DIV' };
    (win as unknown as Record<string, unknown>)['addEventListener'] = { tagName: 'FORM' };
    expect(install(win)).toBe(true);
    expect(api(win).live()).toBe(true);
    expect(api(win).arm('block')).toBe(true);
    expect(send(win, 'keydown').reached).toBe(false);
  });

  it('a block stops every trusted key and insertion (never keyup), and says it did', () => {
    const win = guarded();
    expect(api(win).arm('block')).toBe(true);
    expect(send(win, 'keydown')).toMatchObject({ reached: false, prevented: true });
    expect(send(win, 'beforeinput')).toMatchObject({ reached: false, prevented: true });
    expect(send(win, 'keyup').reached).toBe(true);
    expect(api(win).unblock()).toEqual({ moved: true, erased: false });
  });

  it('the target takes input only for its marked element, while it has the focus', async () => {
    const win = guarded();
    const field = {};
    win.document.activeElement = field;
    expect(api(win).arm('target', 'beforeinput', MARK)).toBe(true);
    expect(send(win, 'keydown').reached).toBe(false);
    send(win, MARK, [field]);
    expect(send(win, 'keydown').reached).toBe(true);
    expect(send(win, 'beforeinput').reached).toBe(true);
    expect(await api(win).disarm(0)).toMatchObject({ moved: true, lost: false, passed: 2 });
  });

  it('the focus taken inside an insertion it let through: cancelled, said moved; passed stays, so it’s never tried again (Argon’s B3; #368, Neon’s nit)', async () => {
    const win = guarded();
    const field = {};
    const password = {};
    win.document.activeElement = field;
    api(win).arm('target', 'beforeinput', MARK);
    send(win, MARK, [field]);
    // The field's own handler (after the guard's) moves the focus to a password field: its blur comes inside the insertion.
    win.addEventListener('beforeinput', () => {
      win.document.activeElement = password;
      send(win, 'blur');
    });
    const insertion = send(win, 'beforeinput');
    expect(insertion.prevented).toBe(true);
    expect(await api(win).disarm(0)).toMatchObject({ moved: true, passed: 1 });
  });

  it('a blur after the insertion is over is the page’s own business: nothing cancelled', async () => {
    const win = guarded();
    const field = {};
    win.document.activeElement = field;
    api(win).arm('target', 'beforeinput', MARK);
    send(win, MARK, [field]);
    const insertion = send(win, 'beforeinput');
    win.document.activeElement = {};
    send(win, 'blur');
    expect(insertion.event.defaultPrevented).toBe(false);
    expect(await api(win).disarm(0)).toMatchObject({ moved: false, passed: 1 });
  });

  it('a frame made while the top is armed blocks from its start; what it stops counts at the top even once it’s gone (Argon’s SF1)', async () => {
    const top = guarded();
    const field = {};
    top.document.activeElement = field;
    api(top).arm('target', 'beforeinput', MARK);
    send(top, MARK, [field]);
    const late = guarded(top);
    expect(api(late).armedNow()).toBe(true);
    expect(send(late, 'beforeinput').reached).toBe(false);
    // The frame removed before the disarm: the top still says moved.
    top.frames.length = 0;
    expect(await api(top).disarm(0)).toMatchObject({ moved: true });
  });

  it('one walk from the top reaches every same-origin frame, and counts another site’s as a window it couldn’t enter (#524 round 3)', () => {
    const top = guarded();
    const child = guarded(top);
    guarded(child);
    // Another site's frame: anything read of it throws, as a cross-origin window does.
    top.frames.push(new Proxy({}, { get: () => { throw new Error('SecurityError'); } }));
    const missed = { missed: true };
    expect(api(top).walk('live')).toEqual([true, true, true, missed]);
    expect(api(top).walk('arm', 'target', 'keyup', MARK)).toEqual([true, true, true, missed]);
    expect(api(child).armedNow()).toBe(true);
    expect(send(child, 'keydown').reached).toBe(false);
    expect(api(top).walk('unblock')).toEqual([true, { moved: true, erased: false }, { moved: false, erased: false }, missed]);
    // The guards it reaches: never the window it couldn't enter.
    expect(api(top).walk('api')).toHaveLength(3);
  });

  it('deeper than 8: counted as a window it couldn’t enter (#524 round 3)', () => {
    const top = guarded();
    let w = top;
    for (let i = 0; i < 9; i++) w = guarded(w);
    const out = api(top).walk('live');
    expect(out.filter((x) => x === true)).toHaveLength(9);
    expect(out.filter((x) => typeof x === 'object')).toEqual([{ missed: true }]);
  });

  it('erased while armed (document.open() mid-action): its disarm says moved', async () => {
    const win = guarded();
    api(win).arm('block');
    win.listeners.clear();
    // A block erased: said erased (#368 round 2: what it stopped can't be told; text's values check decides).
    expect(api(win).unblock()).toEqual({ moved: false, erased: true });
    const t = guarded();
    const field = {};
    t.document.activeElement = field;
    api(t).arm('target', 'keyup', MARK);
    send(t, MARK, [field]);
    t.listeners.clear();
    expect(await api(t).disarm(0)).toMatchObject({ moved: true });
  });
});

/**
 * A tab as the debugger sees it: documents (stand-in windows) by frame id, each with a context in the guard's world,
 * and the page's own capture listeners on each window, for guardOps' calls.
 */
type Docs = { id: string; win: FakeWindow; pageListens?: string[]; origin?: string }[];
/** The harness's switches (#524 round 1): a frame made right after the page's frames are read, scripts with no id, the top's loader. */
type TabHooks = { onTree?: () => void; noScriptId?: boolean; loader?: string; noTree?: boolean };
function tab(frames: Docs, deadSessions: string[] = [], liveSessions: Record<string, Docs> = {}, key: object = {}, hooks: TabHooks = {}) {
  const sent: string[] = [];
  /** Each call, with disarmAll marked (for the order of the guard coming down and its scripts going: #524's S1). */
  const calls: string[] = [];
  const removed: string[] = [];
  // What Chord left to run in each new document of the page's process (#444), by its id: in the guard's world.
  const onNew = new Map<string, { source: string; worldName?: string }>();
  let scripts = 0;
  const send = async (method: string, params?: Record<string, unknown>, sessionId?: string): Promise<unknown> => {
    sent.push(method);
    calls.push(String(params?.['expression'] ?? '').includes('disarmAll') ? 'disarmAll' : method);
    if (sessionId && method === 'Page.removeScriptToEvaluateOnNewDocument') removed.push(`${sessionId}:${params!['identifier'] as string}`);
    // A frame of another process with a session that answers: its own documents, as the page's are answered.
    if (sessionId && liveSessions[sessionId]) return answer(liveSessions[sessionId]!, method, params);
    // A frame of another process whose session answers its tree and nothing else (a guard that can't be armed there).
    if (sessionId) return method === 'Page.getFrameTree' ? { frameTree: { frame: { id: `root-${sessionId}`, loaderId: 'L' } } } : null;
    return answer(frames, method, params);
  };
  const answer = async (frames: Docs, method: string, params?: Record<string, unknown>): Promise<unknown> => {
    if (method === 'Page.addScriptToEvaluateOnNewDocument') {
      if (hooks.noScriptId) return null;
      const identifier = `s${++scripts}`;
      onNew.set(identifier, { source: params!['source'] as string, worldName: params!['worldName'] as string | undefined });
      return { identifier };
    }
    if (method === 'Page.removeScriptToEvaluateOnNewDocument') {
      removed.push(params!['identifier'] as string);
      onNew.delete(params!['identifier'] as string);
      return {};
    }
    if (method === 'Page.getFrameTree') {
      const [top, ...rest] = frames;
      if (hooks.noTree) return null;
      // Every document of one origin unless it says otherwise (#524 round 2: an origin not given counts as another).
      const tree = {
        frameTree: {
          // '' : no origin given, the top's too (#524 round 3: round 2's check of the top).
          frame: { id: top!.id, loaderId: hooks.loader ?? 'L', ...(top!.origin === '' ? {} : { securityOrigin: top!.origin ?? 'https://a.test' }) },
          // '' : no origin given.
          childFrames: rest.map((f) => ({ frame: { id: f.id, loaderId: 'L', ...(f.origin === '' ? {} : { securityOrigin: f.origin ?? 'https://a.test' }) } })),
        },
      };
      // Made right after the frames were read, before anything else (once).
      const made = hooks.onTree;
      hooks.onTree = undefined;
      made?.();
      return tree;
    }
    if (method === 'Page.createIsolatedWorld') return { executionContextId: frames.findIndex((f) => f.id === params!['frameId']) + 1 };
    if (method === 'Runtime.evaluate') {
      const win = frames[(params!['contextId'] as number) - 1]!.win;
      const value = await (new Function('globalThis', 'EventTarget', 'Event', `return ${params!['expression'] as string}`)(win, FakeTarget, FakeEvent) as Promise<unknown>);
      return { result: { value } };
    }
    // The page's own window, by its frame: what it listens for, capturing.
    if (method === 'DOM.getDocument') return { root: { backendNodeId: 0 } };
    if (method === 'DOM.getFrameOwner') return { backendNodeId: frames.findIndex((f) => f.id === params!['frameId']) };
    if (method === 'DOM.describeNode') return { node: { contentDocument: { backendNodeId: params!['backendNodeId'] } } };
    if (method === 'DOM.resolveNode') return { object: { objectId: `doc${params!['backendNodeId']}` } };
    if (method === 'Runtime.callFunctionOn') return { result: { objectId: `win${String(params!['objectId']).slice(3)}` } };
    if (method === 'DOMDebugger.getEventListeners') {
      const f = frames[Number(String(params!['objectId']).slice(3))]!;
      return { listeners: (f.pageListens ?? []).map((type) => ({ type, useCapture: true })) };
    }
    return null;
  };
  /** A new document of the page's process starting: what Chord left for new documents in the guard's world runs in it. */
  const born = (win: FakeWindow) => {
    for (const { source, worldName } of onNew.values()) if (worldName === AGENT_GUARD_WORLD) new Function('globalThis', 'EventTarget', 'Event', `return ${source}`)(win, FakeTarget, FakeEvent);
  };
  return { ops: guardOps(send as unknown as GuardSend, () => [...deadSessions, ...Object.keys(liveSessions)], 'test', key), sent, calls, born, onNew: () => [...onNew.values()], removed, hooks };
}

describe('the guard’s calls through the debugger (#354: guardOps)', () => {

  it('a frame made between the frames’ read and the arming: blocks from its start (#524 round 1, B1)', async () => {
    const top = guarded();
    const docs: Docs = [{ id: 'top', win: top }];
    let late: FakeWindow | null = null;
    const t = tab(docs, [], {}, {}, {
      onTree: () => {
        // A frame of another origin, made now: it runs whatever Chord had left for new documents by then.
        late = guardedAcross();
        t.born(late);
      },
    });
    expect(await t.ops.guard('keyup', MARK)).toBe(true);
    expect(api(late!).armedNow()).toBe(true);
    expect(send(late!, 'keydown').reached).toBe(false);
  });

  it('the page’s frames unreadable: no check, and every script for new documents it added taken off (#524 round 2)', async () => {
    const top = guarded();
    const t = tab([{ id: 'top', win: top }], [], { s2: [{ id: 'f2', win: guardedAcross() }] }, {}, { noTree: true });
    expect(await t.ops.guard('keyup', MARK)).toBe('no-check');
    await new Promise((r) => setTimeout(r, 0));
    expect(t.onNew()).toEqual([]);
    // The page's (s1) and the frame session's (s2, in s2).
    expect(t.removed).toEqual(expect.arrayContaining(['s1', 's2:s2']));
    expect(api(top).armedNow()).toBe(false);
  });

  it('the page’s session taking no script for new documents: nothing armed (#524 round 1, B2)', async () => {
    const top = guarded();
    const t = tab([{ id: 'top', win: top }], [], {}, {}, { noScriptId: true });
    expect(await t.ops.guard('keyup', MARK)).toBe(false);
    expect(api(top).armedNow()).toBe(false);
  });

  it('a script for new documents left behind does nothing once its guard could no longer be up (#524 round 1, B2)', async () => {
    vi.useFakeTimers();
    try {
      const top = guarded();
      const t = tab([{ id: 'top', win: top }]);
      expect(await t.ops.guard('keyup', MARK)).toBe(true);
      // Its removal lost: still there, past the 30 s an armed guard lasts and the setup's budget before it (round 3).
      vi.setSystemTime(Date.now() + GUARD_SETUP_MS + 31_000);
      const late = guardedAcross();
      t.born(late);
      expect(api(late).armedNow()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a frame of another process whose script is added after the guard came down: taken off at once (#524 round 1, B2)', async () => {
    const top = guarded();
    const key = {};
    const t = tab([{ id: 'top', win: top }], [], {}, key);
    expect(await t.ops.guard('keyup', MARK)).toBe(true);
    const armed = armedBorn.get(key)!;
    await t.ops.unguard(0);
    armed.added('late-session', 'l1');
    await Promise.resolve();
    expect(t.removed).toContain('late-session:l1');
  });

  it('its scripts for new documents go once the guard’s wait is over, never before (#524 round 1, S1)', async () => {
    const top = guarded();
    const t = tab([{ id: 'top', win: top }]);
    expect(await t.ops.guard('keyup', MARK)).toBe(true);
    await t.ops.unguard(0);
    expect(t.calls.indexOf('Page.removeScriptToEvaluateOnNewDocument')).toBeGreaterThan(t.calls.indexOf('disarmAll'));
  });

  it('the page gone elsewhere since it was armed (its top’s loader changed): gone, as before #444 (#524 round 1, S2)', async () => {
    const top = guarded();
    const t = tab([{ id: 'top', win: top }]);
    expect(await t.ops.guard('keyup', MARK)).toBe(true);
    t.hooks.loader = 'L2';
    expect(await t.ops.unguard(0)).toBe('gone');
  });

  it('a blank frame added between the read and the walk never makes up for a frame of another origin (#524 round 1, S4)', async () => {
    const top = guarded();
    const other = guardedAcross();
    const docs: Docs = [
      { id: 'top', win: top, origin: 'https://a.test' },
      { id: 'other', win: other, origin: 'https://b.test' },
    ];
    // Another origin's frame: the walk from the top never reaches it.
    top.frames.push(new Proxy({}, { get: () => { throw new Error('SecurityError'); } }));
    const t = tab(docs, [], {}, {}, { onTree: () => void guarded(top) });
    expect(await t.ops.guard('keyup', MARK)).toBe(true);
    expect(api(other).armedNow()).toBe(true);
  });

  it('a frame whose origin isn’t given counts as another origin’s (#524 round 2: fail closed)', async () => {
    const top = guarded();
    const other = guardedAcross();
    const docs: Docs = [
      { id: 'top', win: top },
      { id: 'other', win: other, origin: '' },
    ];
    top.frames.push(new Proxy({}, { get: () => { throw new Error('SecurityError'); } }));
    const t = tab(docs, [], {}, {}, { onTree: () => void guarded(top) });
    expect(await t.ops.guard('keyup', MARK)).toBe(true);
    expect(api(other).armedNow()).toBe(true);
  });

  // #524 round 3 (both reviewers' S): a frame the walk can't enter, made up for by a blank frame added while it walks.
  const unenterable = () => new Proxy({}, { get: () => { throw new Error('SecurityError'); } });
  it.each([
    ['deeper than 8, of the top’s own origin', 'https://a.test', 'https://a.test', 'deep'],
    ['two opaque origins (both "null")', 'null', 'null', 'proxy'],
    ['a frame document.domain keeps the walk out of (its origin the top’s)', 'https://a.test', 'https://a.test', 'proxy'],
    ['a top with no origin (round 2’s check)', '', '', 'proxy'],
  ] as const)('%s: never made up for by a frame added meanwhile; it’s armed on its own', async (_what, topOrigin, origin, how) => {
    const top = guarded();
    let hidden: FakeWindow;
    if (how === 'deep') {
      // Nine frames deep under the top: the walk reaches eight below it.
      let w = top;
      const chain: FakeWindow[] = [];
      for (let i = 0; i < 9; i++) chain.push((w = guarded(w)));
      hidden = chain.at(-1)!;
    } else {
      hidden = guardedAcross();
      top.frames.push(unenterable());
    }
    const docs: Docs = [{ id: 'top', win: top, origin: topOrigin }];
    if (how === 'deep') {
      let w = top;
      for (let i = 0; i < 9; i++) {
        w = w.frames[0] as FakeWindow;
        docs.push({ id: `d${i}`, win: w, origin });
      }
    } else docs.push({ id: 'hidden', win: hidden, origin });
    const t = tab(docs, [], {}, {}, { onTree: () => void guarded(top) });
    expect(await t.ops.guard('keyup', MARK)).toBe(true);
    expect(api(hidden).armedNow()).toBe(true);
    expect(send(hidden, 'keydown').reached).toBe(false);
  });

  // #524 round 4 (Opus's S1, his probe): a frame of another session (its own process) right under the top moves into the
  // page's process as the walk starts (the page sets its src to its own origin): same frame id, its session gone. It
  // answers in place of a frame the walk can't enter, so only the frames read afresh after the walk tell.
  it.each([
    ['control: nothing changes', false, 'domain'],
    ['the other session’s frame moves into the page’s process while it walks (a frame document.domain keeps out)', true, 'domain'],
    ['the same, with the frame the walk can’t enter nine deep (no header needed)', true, 'deep'],
  ] as const)('%s: the frame the walk can’t enter is armed', async (_what, attack, how) => {
    const top = guarded();
    let hidden: FakeWindow;
    const docs: Docs = [{ id: 'top', win: top }];
    if (how === 'deep') {
      let w = top;
      for (let i = 0; i < 9; i++) {
        w = guarded(w);
        docs.push({ id: `d${i}`, win: w });
      }
      hidden = w;
    } else {
      hidden = guardedAcross();
      top.frames.push(unenterable());
      docs.push({ id: 'hidden', win: hidden });
    }
    // A frame of another site, in its own session (s2), right under the top.
    top.frames.push(unenterable());
    const oop = guardedAcross();
    docs.push({ id: 'oop', win: oop, origin: 'https://b.test' });
    const live: Record<string, Docs> = { s2: [{ id: 'oop', win: oop, origin: 'https://b.test' }] };
    const t = tab(docs, [], live, {}, {
      onTree: attack
        ? () => {
            // Same frame id, now in the page's process (born blocking): its session is gone, once every root was read.
            top.frames.pop();
            t.born(guarded(top));
            queueMicrotask(() => void delete live['s2']);
          }
        : undefined,
    });
    expect(await t.ops.guard('keyup', MARK)).toBe(true);
    expect(api(hidden).armedNow()).toBe(true);
    expect(send(hidden, 'keydown').reached).toBe(false);
  });

  // #524 round 4 (Opus's N2): an opaque or missing origin refuses the one-call path by itself, everything else whole.
  it.each([
    ['"null"', 'null'],
    ['none given', ''],
  ])('a top whose origin is %s, with a frame the walk enters: each document on its own', async (_what, origin) => {
    const evaluates = async (o: string | undefined) => {
      const top = guarded();
      const child = guarded(top);
      const t = tab([
        { id: 'top', win: top, ...(o === undefined ? {} : { origin: o }) },
        { id: 'child', win: child, ...(o === undefined ? {} : { origin: o }) },
      ]);
      expect(await t.ops.guard('keyup', MARK)).toBe(true);
      expect(api(child).armedNow()).toBe(true);
      return t.sent.filter((m) => m === 'Runtime.evaluate').length;
    };
    expect(await evaluates(origin)).toBe((await evaluates(undefined)) + 2);
  });

  it('a document born 35 s after the guard’s setup began still blocks; one born past the setup budget and 30 s doesn’t (#524 round 4, Opus’s N3)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const top = guarded();
      const t = tab([{ id: 'top', win: top }]);
      const start = Date.now();
      expect(await t.ops.guard('keyup', MARK)).toBe(true);
      vi.setSystemTime(start + 35_000);
      const late = guardedAcross();
      t.born(late);
      expect(api(late).armedNow()).toBe(true);
      vi.setSystemTime(start + GUARD_SETUP_MS + 30_000 + 1);
      const later = guardedAcross();
      t.born(later);
      expect(api(later).armedNow()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('the page’s documents changed while it walked (its top another document, the same count): never the fast path; each armed on its own (#524 round 3)', async () => {
    const evaluates = async (change: boolean) => {
      const top = guarded();
      const docs: Docs = [
        { id: 'top', win: top },
        { id: 'a', win: guarded(top) },
      ];
      // Read once for the setup; the read after the walk finds the top another document (another loader).
      const t = tab(docs, [], {}, {}, change ? { onTree: () => void (t.hooks.loader = 'L2') } : {});
      expect(await t.ops.guard('keyup', MARK)).toBe(true);
      return t.sent.filter((m) => m === 'Runtime.evaluate').length;
    };
    const fast = await evaluates(false);
    // Each document on its own after the walk: one call more for each.
    expect(await evaluates(true)).toBe(fast + 2);
  });

  it('a setup the page stretches past its budget: nothing armed, every script for new documents off (#524 round 3, Fable’s S)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const top = guarded();
      const t = tab([{ id: 'top', win: top }], [], {}, {}, { onTree: () => vi.setSystemTime(Date.now() + GUARD_SETUP_MS + 1) });
      expect(await t.ops.guard('keyup', MARK)).toBe(false);
      expect(api(top).armedNow()).toBe(false);
      expect(t.onNew()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a guard’s end takes off only its own entry for new frame sessions, never a later guard’s (#524 round 3, Fable’s N)', async () => {
    const key = {};
    const first = tab([{ id: 'top', win: guarded() }], [], {}, key);
    const second = tab([{ id: 'top', win: guarded() }], [], {}, key);
    expect(await first.ops.guard('keyup', MARK)).toBe(true);
    expect(await second.ops.guard('keyup', MARK)).toBe(true);
    const now = armedBorn.get(key);
    await first.ops.unguard(0);
    expect(armedBorn.get(key)).toBe(now);
    await second.ops.unguard(0);
    expect(armedBorn.get(key)).toBeUndefined();
  });

  it('the script for new documents installs the guard itself first: a frame with none yet blocks from its start (#524 round 3, Opus’s N)', async () => {
    const top = guarded();
    const t = tab([{ id: 'top', win: top }]);
    expect(await t.ops.guard('keyup', MARK)).toBe(true);
    // A bare document: no guard installed before the born script runs.
    const bare = new FakeTarget() as FakeWindow;
    bare.document = Object.assign(Object.create(bare) as object, { activeElement: null as object | null });
    bare.setTimeout = setTimeout;
    bare.clearTimeout = clearTimeout;
    bare.frames = [];
    const across = new Proxy({}, { get: () => { throw new Error('SecurityError'); } });
    Object.defineProperty(bare, 'parent', { get: () => across, configurable: true });
    t.born(bare);
    expect(api(bare).armedNow()).toBe(true);
    expect(send(bare, 'keydown').reached).toBe(false);
    await t.ops.unguard(0);
  });

  it('drop() and a guard() that fails take its scripts for new documents off; a frame made after the guard came down takes keys', async () => {
    const top = guarded();
    const t = tab([{ id: 'top', win: top }]);
    expect(await t.ops.guard('keyup', MARK)).toBe(true);
    t.ops.drop();
    await new Promise((r) => setTimeout(r, 0));
    expect(t.onNew()).toEqual([]);
    // A guard that can't be armed (the page listens first on an erased document): nothing left either.
    const erased = guarded();
    const u = tab([{ id: 'top', win: erased, pageListens: ['keydown'] }]);
    delete (erased as unknown as Record<symbol, unknown>)[SYM];
    expect(await u.ops.guard('keyup', MARK)).toBe(false);
    expect(u.onNew()).toEqual([]);
    // After the action: a new frame is the page's own business.
    expect(await t.ops.guard('keyup', MARK)).toBe(true);
    await t.ops.unguard(0);
    const after = guardedAcross();
    t.born(after);
    expect(api(after).armedNow()).toBe(false);
    expect(send(after, 'keydown').reached).toBe(true);
  });
  it('a frame of another process attached while it’s armed: told what to run as it starts, and that taken off with the rest (#444)', async () => {
    const top = guarded();
    const key = {};
    const t = tab([{ id: 'top', win: top }], [], {}, key);
    expect(armedBorn.get(key)).toBeUndefined();
    expect(await t.ops.guard('keyup', MARK)).toBe(true);
    // What agents/pickers.ts adds to a new frame session as it starts, and where it says it did.
    const armed = armedBorn.get(key)!;
    expect(armed.source).toContain("arm('block')");
    armed.added('frame-session', 'f1');
    await t.ops.unguard(0);
    expect(armedBorn.get(key)).toBeUndefined();
    expect(t.removed).toContain('frame-session:f1');
  });

  it('a document of another origin born in the page’s process while it’s armed blocks from its start, and comes down with the rest (#444)', async () => {
    const top = guarded();
    const field = {};
    top.document.activeElement = field;
    const docs: Docs = [{ id: 'top', win: top }];
    const t = tab(docs);
    expect(await t.ops.ready()).toBe('ok');
    expect(await t.ops.guard('keyup', MARK)).toBe(true);
    send(top, MARK, [field]);
    // A frame of another origin made now: it can't climb to the top's guard (reading its parent throws); its own is
    // installed as it starts, then whatever Chord left for new documents.
    const late = guardedAcross();
    t.born(late);
    top.frames.push(new Proxy({}, { get: () => { throw new Error('SecurityError'); } }));
    docs.push({ id: 'late', win: late });
    expect(api(late).armedNow()).toBe(true);
    expect(send(late, 'keydown').reached).toBe(false);
    // Down with the rest: what it stopped is said, and it no longer blocks.
    expect(await t.ops.unguard(0)).toMatchObject({ moved: true });
    expect(api(late).armedNow()).toBe(false);
    // Nothing left for the next documents once the action is over.
    expect(t.onNew()).toEqual([]);
  });

  it('every document live: ready in one call from the top, without Runtime.enable', async () => {
    const top = guarded();
    const child = guarded(top);
    const { ops, sent } = tab([{ id: 'T', win: top }, { id: 'C', win: child }]);
    expect(await ops.ready()).toBe('ok');
    expect(sent.filter((m) => m === 'Runtime.evaluate')).toHaveLength(1);
    expect(sent).not.toContain('Runtime.enable');
  });

  it('a document erased (document.open()) with no listener of the page’s there: its guard is put back, and it’s ready', async () => {
    const top = guarded();
    const child = guarded(top);
    child.listeners.clear();
    const { ops } = tab([{ id: 'T', win: top }, { id: 'C', win: child }]);
    expect(await ops.ready()).toBe('ok');
    expect(api(child).live()).toBe(true);
  });

  it('erased, with the page listening on that window first (keydown, or blur): not ready, nothing put back (Argon’s B1)', async () => {
    for (const listens of ['keydown', 'blur']) {
      const top = guarded();
      const child = guarded(top);
      child.listeners.clear();
      const { ops } = tab([{ id: 'T', win: top }, { id: 'C', win: child, pageListens: [listens] }]);
      expect(await ops.ready(), listens).toBe('cant');
      expect(api(child).live(), listens).toBe(false);
    }
  });

  it('armed: the top for its marked element, every frame blocking; down, what a frame stopped is moved', async () => {
    const top = guarded();
    const child = guarded(top);
    const field = {};
    top.document.activeElement = field;
    const { ops } = tab([{ id: 'T', win: top }, { id: 'C', win: child }]);
    expect(await ops.guard('keyup', MARK)).toBe(true);
    send(top, MARK, [field]);
    expect(send(top, 'keydown').reached).toBe(true);
    expect(send(child, 'keydown').reached).toBe(false);
    expect(await ops.unguard(0)).toMatchObject({ moved: true });
  });

  it('a document erased between the check and the arming (a blank frame a press wrote): put back as it’s armed; with the page listening there first, not armed, nothing left up (#368, Opus’s S4)', async () => {
    const top = guarded();
    const child = guarded(top);
    const { ops } = tab([{ id: 'T', win: top }, { id: 'C', win: child }]);
    expect(await ops.ready()).toBe('ok');
    child.listeners.clear();
    expect(await ops.guard('beforeinput', MARK)).toBe(true);
    expect(api(child).armedNow()).toBe(true);
    await ops.unguard(0);
    const top2 = guarded();
    const child2 = guarded(top2);
    const t2 = tab([{ id: 'T', win: top2 }, { id: 'C', win: child2, pageListens: ['keydown'] }]);
    expect(await t2.ops.ready()).toBe('ok');
    child2.listeners.clear();
    expect(await t2.ops.guard('beforeinput', MARK)).toBe(false);
    await expect.poll(() => api(top2).armedNow()).toBe(false);
  });

  it('a frame of another process whose guard can’t be armed: the page’s own still are, and the action goes on (#368, Opus’s S5)', async () => {
    const top = guarded();
    const { ops } = tab([{ id: 'T', win: top }], ['S1']);
    expect(await ops.ready()).toBe('ok');
    expect(await ops.guard('keyup', MARK)).toBe(true);
    expect(api(top).armedNow()).toBe(true);
  });

  it('a frame one walk doesn’t reach: armed, read and dropped on its own; what the walk did read is kept (#368, Neon’s S6, S7)', async () => {
    const top = guarded();
    const child = guarded(top);
    // Made under the top, but not among its frames (past what one walk reaches).
    const far = guarded();
    const { ops } = tab([{ id: 'T', win: top }, { id: 'C', win: child }, { id: 'F', win: far }]);
    expect(await ops.guard('keyup', MARK)).toBe(true);
    expect(api(far).armedNow()).toBe(true);
    // The reached frame's document rewritten mid-action (document.open(), which no stop says above): what the walk read
    // of it (erased) survives the fallback for the one not reached.
    child.listeners.clear();
    expect(await ops.unguard(0)).toMatchObject({ erased: true });
    expect(await ops.guard('keyup', MARK)).toBe(true);
    await ops.drop();
    await expect.poll(() => api(far).armedNow()).toBe(false);
  });

  it('the top can’t be armed after its frames were: none of them is left up (#368, Neon’s nit)', async () => {
    const top = guarded();
    const child = guarded(top);
    const { ops } = tab([{ id: 'T', win: top }, { id: 'C', win: child }]);
    expect(await ops.guard('keyup', 'not-a-mark')).toBe(false);
    await expect.poll(() => api(child).armedNow()).toBe(false);
  });

  it('a frame of the page’s site inside another site’s frame (a session of its own) erased with the page listening there: refused; a session that never answers is still skipped (#368 round 2, Opus’s B1)', async () => {
    const top = guarded();
    const inner = guarded();
    inner.listeners.clear();
    const t = tab([{ id: 'T', win: top }], ['S-dead'], { 'S-live': [{ id: 'A2', win: inner, pageListens: ['keydown'] }] });
    expect(await t.ops.ready()).toBe('cant');
    expect(await t.ops.guard('keyup', MARK)).toBe(false);
    await expect.poll(() => api(top).armedNow()).toBe(false);
  });

  it('a frame of another process armed: unblocked and read at the disarm, never left up (#368 round 2: Neon’s SF1, Opus’s S3)', async () => {
    const top = guarded();
    const other = guarded();
    const t = tab([{ id: 'T', win: top }], [], { S1: [{ id: 'O', win: other }] });
    expect(await t.ops.guard('keyup', MARK)).toBe(true);
    expect(api(other).armedNow()).toBe(true);
    expect(send(other, 'keydown').reached).toBe(false);
    expect(await t.ops.unguard(0)).toMatchObject({ moved: true });
    expect(api(other).armedNow()).toBe(false);
  });

  it('a block only erased meanwhile (a blank frame an ad writes as the text goes in): said erased, never moved (#368 round 2, Opus’s S3)', async () => {
    const top = guarded();
    const child = guarded(top);
    const { ops } = tab([{ id: 'T', win: top }, { id: 'C', win: child }]);
    expect(await ops.guard('beforeinput', MARK)).toBe(true);
    child.listeners.clear();
    expect(await ops.unguard(0)).toMatchObject({ moved: false, erased: true });
  });

  it('a frame’s stop counts at the top even when every document is a target and the frame is removed before the disarm (#394, Neon’s SF1)', async () => {
    const top = guarded();
    const child = guarded(top);
    const docs = [{ id: 'T', win: top }, { id: 'C', win: child }];
    const { ops } = tab(docs);
    expect(await ops.guard('keyup', MARK)).toBe(true);
    // The top's field marked; the frame (a target too, unmarked) stops a key, then the page removes it (from the tree too).
    const field = {};
    top.document.activeElement = field;
    send(top, MARK, [field]);
    expect(send(child, 'keydown').reached).toBe(false);
    top.frames.length = 0;
    docs.splice(1, 1);
    expect(await ops.unguard(0)).toMatchObject({ moved: true });
  });

  it('keys seen through the document the focus check marked, a frame’s (#394’s nit: seenMarked)', async () => {
    const top = guarded();
    const child = guarded(top);
    const { ops } = tab([{ id: 'T', win: top }, { id: 'C', win: child }]);
    expect(await ops.guard('keyup', MARK)).toBe(true);
    const field = {};
    child.document.activeElement = field;
    send(child, MARK, [field]);
    expect(send(child, 'keydown').reached).toBe(true);
    expect(await ops.keySeen(1, 50)).toBe(true);
    expect(await ops.keySeen(2, 50)).toBe(false);
  });

  it('dropped (your key or click): every document down at once', async () => {
    const top = guarded();
    const child = guarded(top);
    const { ops } = tab([{ id: 'T', win: top }, { id: 'C', win: child }]);
    await ops.guard('keyup', MARK);
    ops.drop();
    await expect.poll(() => api(child).armedNow()).toBe(false);
    expect(api(top).armedNow()).toBe(false);
  });
});
