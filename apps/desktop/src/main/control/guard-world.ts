/**
 * The typing guard, per document (#354: docs/decisions/S18-m2g-timed-pages/typing-guard.md). In an outside agent's tab
 * the guard isn't the page preload's (`preload/agent-guard.ts`), which a frame's first document can lose (Chromium
 * reuses its initial Window), a script-made blank frame never gets, and `document.open()` erases. It's a script the
 * tab's debugger runs in a world of Chord's (AGENT_GUARD_WORLD) before every document's own scripts, in the page and in
 * every frame of another process (agents/pickers.ts' hold). Each action checks it's live, puts back one that isn't (if
 * the page doesn't listen first), arms it in every document, and reads and disarms it, all through the action's
 * debugger session (control/deep.ts): `guardOps`.
 *
 * Every same-origin document of the page is a target for the mark: the one where Chord's focus check fires it (the top,
 * or a frame's: #352) takes input only for that element, as the preload's guard does; every other one, unmarked, stops
 * every trusted key and insertion, and counts it as moved. Another process's frames block.
 */
/** The world the guard runs in: Chord's own, never the page's nor another of Chord's (#346's print hold). */
export const AGENT_GUARD_WORLD = 'chord-agent-guard';

/** The guard's state's key in its world: a Symbol, which no named element (`<div id=…>`) can shadow (Argon's SF2). */
const SYM = "Symbol.for('chord.agentGuard')";

/**
 * The guard, installed in a document (once: one already there and live is kept). Everything it calls is taken at
 * install, from its own world's prototypes, which a page's script never reaches.
 *
 * - **Live**: it fires an event of its own at its window; its `keydown` listener knows that object (event wrappers are
 *   per world: no page can make one) and marks it heard. Erased (`document.open()`) or stopped first by a listener the
 *   page put there before it: unheard (Argon's SF2).
 * - **The focus taken inside an input it let through** (Argon's B3): the event it let pass (`beforeinput`, `keypress`)
 *   is kept; a `blur` or `focusout` while it's still being dispatched, the focus off the marked element, cancels it.
 * - **Born while one above is armed** (Argon's SF1): it climbs its same-origin parents as it installs, and starts
 *   blocking. What a block or an unmarked target stops is counted on the outermost same-origin guard above too: a frame
 *   removed meanwhile can't take it with it.
 */
export const AGENT_GUARD_SCRIPT = String.raw`(() => {
  const g = globalThis;
  const SYM = ${SYM};
  const old = g[SYM];
  if (old && typeof old.live === 'function' && old.live()) return true;
  const ET = EventTarget.prototype;
  const EV = Event.prototype;
  const add = ET.addEventListener, remove = ET.removeEventListener, dispatch = ET.dispatchEvent;
  const prevent = EV.preventDefault, stopNow = EV.stopImmediatePropagation, pathOf = EV.composedPath;
  const Ev = Event;
  const later = g.setTimeout.bind(g), cancel = g.clearTimeout.bind(g);
  // The window's document as it is now (Blink can give a reused Window a new document: a srcdoc or blob: frame's
  // first, #368 Neon's B2), through the getter taken here, never a name the page could shadow.
  const docGet = (Object.getOwnPropertyDescriptor(g, 'document') || {}).get;
  const docOf = () => (docGet ? docGet.call(g) : g.document);
  const installedDoc = docOf();
  // A window's frames, by its own length and index, never its frames property (an iframe named so: Neon's nit).
  const lenGet = (Object.getOwnPropertyDescriptor(g, 'length') || {}).get || null;
  const frameCount = (w) => (lenGet ? lenGet.call(w) : w.frames.length);
  const frameAt = (w, i) => (lenGet ? w[i] : w.frames[i]);
  const parentGet = (Object.getOwnPropertyDescriptor(g, 'parent') || {}).get;
  const parentOf = (w) => (parentGet ? parentGet.call(w) : w.parent);
  const GUARDED = ['keydown', 'keypress', 'keyup', 'beforeinput', 'compositionstart', 'compositionupdate', 'compositionend'];
  const MARK = /^chord-guard-[0-9a-f]{32}$/;
  // Never left up for good: main takes it down when the input's in, at the latest after this (the preload's too).
  const ARMED_MS = 30000;
  let armed = null;
  let everArmed = false;
  let presses = 0;
  const onPress = [];
  let probe = null;
  let heard = false;
  // At watchPress, each document's presses by its guard (the top's, for pressSeenAll): a press anywhere after counts.
  let pressBase = null;
  // Through the prototype's getter (#472): a focused form's control named shadowRoot is never its root. (A page's world
  // always has Element; the unit tests' stand-ins don't, and read their own.)
  const SHADOW_OF = typeof Element === 'function' ? Object.getOwnPropertyDescriptor(Element.prototype, 'shadowRoot').get : function () { return this.shadowRoot; };
  const deepFocus = () => {
    const doc = docOf();
    let f = doc && doc.activeElement;
    for (let root = f && SHADOW_OF.call(f); root && root.activeElement; root = SHADOW_OF.call(f)) f = root.activeElement;
    return f;
  };
  // The outermost guard above of the same origin (the top's, for a frame of its site).
  const outermost = () => {
    let w = g, last = g;
    for (let i = 0; i < 16; i++) {
      let p;
      try { p = parentOf(w); } catch (e) { break; }
      if (!p || p === w) break;
      try { if (!p[SYM]) break; } catch (e) { break; }
      last = p;
      w = p;
    }
    return last;
  };
  const noteAbove = () => {
    const top = outermost();
    if (top === g) return;
    try { top[SYM].noteMoved(); } catch (e) { /* gone */ }
  };
  const stop = (e) => {
    if (e === probe) { heard = true; stopNow.call(e); return; }
    const guard = armed;
    if (!guard || !e.isTrusted) return;
    if (guard.role === 'block') {
      if (e.type === 'keyup') return;
      guard.moved = true;
      noteAbove();
      prevent.call(e);
      stopNow.call(e);
      return;
    }
    if (e.type === guard.until) {
      guard.done = true;
      if (guard.finished) guard.finished();
    }
    const passes = e.type === 'keyup' ? !guard.lastKeydownStopped : guard.expected !== null && deepFocus() === guard.expected;
    if (e.type === 'keydown') {
      guard.lastKeydownStopped = !passes;
      guard.keydowns++;
      if (passes) guard.keydownPassed = true;
      const waiting = guard.onKeydown.splice(0);
      if (waiting.length) later(() => waiting.forEach((w) => w()), 0);
    }
    if (passes) {
      if (e.type !== 'keyup') guard.passed++;
      if (e.type === 'beforeinput' || e.type === 'keypress') guard.current = e;
      return;
    }
    guard.moved = true;
    // Counted above too (#394, Neon's SF1): every same-origin document is a target now, and a thief frame removed
    // before the disarm can't take its stop with it.
    noteAbove();
    prevent.call(e);
    stopNow.call(e);
  };
  const left = (e) => {
    const guard = armed;
    if (!guard || guard.role !== 'target') return;
    const c = guard.current;
    // The window's own blur: the focus left this document (an editor frame's body stays its activeElement: #394,
    // Neon's SF2).
    const away = (e && e.type === 'blur' && e.target === g) || deepFocus() !== guard.expected;
    if (!c || c.eventPhase === 0 || !away) return;
    guard.current = null;
    prevent.call(c);
    guard.moved = true;
    noteAbove();
    // Passed, then cancelled: nothing of it went in (#368 round 2), though it's never tried again.
    guard.cancelled++;
  };
  const pressed = (e) => {
    if (e === probe || !e.isTrusted) return;
    presses++;
    const waiting = onPress.splice(0);
    if (waiting.length) later(() => waiting.forEach((w) => w()), 0);
  };
  const marked = (e) => {
    const guard = armed;
    if (!guard || guard.role !== 'target' || e.type !== guard.mark) return;
    stopNow.call(e);
    const path = pathOf ? pathOf.call(e) : [];
    guard.expected = path[0] || null;
  };
  for (const t of GUARDED) add.call(g, t, stop, true);
  add.call(g, 'blur', left, true);
  add.call(g, 'focusout', left, true);
  add.call(g, 'mouseup', pressed, true);
  const down = (guard) => {
    cancel(guard.timer);
    if (guard.mark) remove.call(g, guard.mark, marked, true);
    if (armed === guard) armed = null;
  };
  const wait = (ok, waitMs, queue) =>
    new Promise((resolve) => {
      if (ok()) return later(() => resolve(true), 0);
      const timer = later(() => resolve(false), Math.max(0, Math.min(waitMs, 1000)));
      const check = () => {
        if (ok()) { cancel(timer); resolve(true); } else queue.push(check);
      };
      queue.push(check);
    });
  const api = {
    live() {
      // Another document in this window since it was installed: not this one's guard (Neon's B2).
      const doc = docOf();
      if (doc !== installedDoc) return false;
      heard = false;
      probe = new Ev('keydown');
      // At the document: through this window's capture listeners, as the document's own events go.
      try { dispatch.call(doc || g, probe); } catch (e) { /* none */ }
      probe = null;
      return heard;
    },
    armedNow() { return Boolean(armed); },
    // The one document Chord's focus check marked (#352: the target may be a frame's).
    markedNow() { return Boolean(armed && armed.role === 'target' && armed.expected !== null); },
    // Every guard this one reaches (itself and its same-origin frames, as walk does).
    reach() { return api.walk('api').filter(Boolean); },
    // Presses so far, in every document reached: what pressSeenAll waits past (the click lands in the target's).
    pressMarkAll() {
      const base = new Map();
      let sum = 0;
      for (const s of api.reach()) {
        const n = s.pressMark();
        base.set(s, n);
        sum += n;
      }
      pressBase = base;
      return sum;
    },
    pressSeenAll(waitMs) {
      const base = pressBase || new Map();
      return new Promise((resolve) => {
        let done = false;
        const finish = (v) => { if (!done) { done = true; resolve(v); } };
        later(() => finish(false), Math.max(0, Math.min(waitMs, 1000)));
        for (const s of api.reach()) s.pressSeen(base.has(s) ? base.get(s) : 0, waitMs).then((ok) => { if (ok) finish(true); });
      });
    },
    // The marked document's keydowns (none marked: none seen).
    seenMarked(count, waitMs) {
      const m = api.reach().find((s) => s.markedNow());
      return m ? m.seen(count, waitMs) : Promise.resolve(false);
    },
    // The marked one (this one, if none is) waits for its input's last event first; every other document stays up
    // meanwhile, and comes down only then (#394: Opus's and Neon's B1: a focus moved during that wait found them down),
    // read afresh (a frame made during the wait was born blocking): its answer, moved if any other stopped anything.
    disarmAll(waitMs) {
      const main = api.reach().find((s) => s.markedNow()) || api;
      return main.disarm(waitMs).then((r) => {
        const list = api.reach();
        let moved = false;
        let erased = false;
        for (const s of list) {
          if (s === main) continue;
          const u = s.unblock();
          if (u.moved) moved = true;
          if (u.erased) erased = true;
        }
        return r && typeof r === 'object' && 'moved' in r ? Object.assign({}, r, { moved: r.moved || moved, reached: list.length }, erased ? { erased: true } : {}) : r;
      });
    },
    noteMoved() { if (armed) armed.moved = true; },
    arm(role, until, mark) {
      if (role === 'target' && !MARK.test(String(mark))) return false;
      if (armed) down(armed);
      const guard = { role: role === 'target' ? 'target' : 'block', expected: null, mark: role === 'target' ? String(mark) : '', until: until === 'keyup' ? 'keyup' : 'beforeinput', moved: false, done: false, finished: null, timer: 0, keydowns: 0, keydownPassed: false, passed: 0, cancelled: 0, lastKeydownStopped: false, onKeydown: [], current: null };
      if (guard.mark) add.call(g, guard.mark, marked, true);
      guard.timer = later(() => down(guard), ARMED_MS);
      armed = guard;
      everArmed = true;
      return api.live();
    },
    seen(count, waitMs) {
      const guard = armed;
      if (!guard || guard.role !== 'target') return Promise.resolve(false);
      return wait(() => guard.keydowns >= count, waitMs, guard.onKeydown);
    },
    pressMark() { return presses; },
    pressSeen(mark, waitMs) { return wait(() => presses > mark, waitMs, onPress); },
    drop() { if (armed) down(armed); },
    disarm(waitMs) {
      const guard = armed;
      if (!guard) return Promise.resolve(everArmed ? { expired: true } : null);
      // Erased since it was armed (document.open() mid-action): what it saw can't be told, so it counts as moved.
      const alive = api.live();
      if (guard.role === 'block') {
        down(guard);
        return Promise.resolve({ moved: guard.moved || !alive });
      }
      return new Promise((resolve) => {
        const finish = () => later(() => {
          down(guard);
          resolve({ moved: guard.moved || !alive, lost: !guard.done, keydownPassed: guard.keydownPassed, passed: guard.passed, cancelled: guard.cancelled });
        }, 0);
        if (guard.done || waitMs <= 0) return finish();
        guard.finished = finish;
        later(finish, Math.max(0, Math.min(waitMs, 1000)));
      });
    },
    // This document and every one of its frames of the same origin, in this process, as far as they can be reached:
    // each guard's answer to op (null: a document with no guard). The documents themselves are told apart by their
    // order only.
    walk(op, role, until, mark) {
      const out = [];
      // A window it couldn't enter (deeper than 8, another origin, or one document.domain keeps out) is counted as such,
      // never left out, so the count can't be made up by a frame added meanwhile (#524 round 3, both reviewers' S).
      const miss = () => { if (op !== 'api') out.push({ missed: true }); };
      const visit = (w, depth) => {
        if (depth > 8) return miss();
        let s;
        try { s = w[SYM]; } catch (e) { return miss(); }
        out.push(!s ? null : op === 'api' ? s : op === 'live' ? s.live() : op === 'arm' ? s.arm(w === g ? role : 'block', until, mark) : op === 'armAll' ? s.arm(role, until, mark) : op === 'unblock' ? (w === g && role !== 'all' ? true : s.unblock()) : op === 'drop' ? s.drop() : null);
        let n = 0;
        try { n = frameCount(w); } catch (e) { return miss(); }
        for (let i = 0; i < n; i++) {
          let f;
          try { f = frameAt(w, i); } catch (e) { continue; }
          visit(f, depth + 1);
        }
      };
      visit(g, 0);
      return out;
    },
    // A block's answer at once: whether it stopped anything (or was erased meanwhile).
    unblock() {
      const guard = armed;
      if (!guard) return { moved: false, erased: false };
      const alive = api.live();
      down(guard);
      // Stopped something (moved), or erased since it was armed (document.open(): what it would have stopped can't be
      // told; #368 round 2, Opus's S3: a blank frame an ad writes as the text goes in).
      return { moved: guard.moved, erased: !alive };
    },
  };
  Object.defineProperty(g, SYM, { value: api, configurable: true, enumerable: false, writable: false });
  // Born while one above is armed: blocking from the start, before any of this document's scripts.
  try {
    const top = outermost();
    if (top !== g && top[SYM].armedNow()) api.arm('block');
  } catch (e) { /* none above */ }
  return true;
})()`;

/** A debugger command, in the page (no session) or a frame of another process (its session); null: no answer. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type GuardSend = (method: string, params?: object, sessionId?: string) => Promise<any | null>;

/** `erased`: a block erased meanwhile, which stopped nothing it could say (moved is what one stopped). */
type GuardDown = { moved: boolean; lost: boolean; keydownPassed: boolean; passed: number; cancelled?: number; erased?: boolean } | 'gone' | 'expired' | 'timeout';

/** What an action asks of the guard, through its debugger session: as ControlPage's guard calls, for an agent's tab. */
export interface GuardOps {
  /** Every document's guard live (one put back where the page doesn't listen first): 'cant' if it can't be. */
  ready(): Promise<'ok' | 'cant' | 'no-check'>;
  /**
   * Armed: the page's documents as targets for the mark (the marked one takes input for its element), another
   * process's frames blocking. False: not armed (nothing goes in);
   * 'no-check': the page's frames couldn't be read at all (#368 round 2, Opus's N7).
   */
  guard(until: 'keyup' | 'beforeinput', mark: string): Promise<boolean | 'no-check'>;
  unguard(waitMs?: number): Promise<GuardDown>;
  keySeen(count: number, waitMs: number): Promise<boolean>;
  watchPress(): Promise<number | null>;
  pressSeen(mark: number, waitMs: number): Promise<boolean>;
  /** Down at once, every document's (your key or click took the tab). */
  drop(): void;
}

/**
 * #444: an agent's tab whose guard is armed now, by its page: the script each new document runs as it starts (blocking
 * from its start), so a frame of another process attached meanwhile gets it too (agents/pickers.ts adds it as the
 * frame's session starts, and says where), and it's all taken off when the guard comes down.
 */
export const armedBorn = new WeakMap<object, { source: string; added(sessionId: string, identifier: string): void }>();

type Frame = { id: string; loaderId?: string; url?: string; securityOrigin?: string };
type Tree = { frame: Frame; childFrames?: Tree[] };
/**
 * A root's documents, its frames of other sessions' roots (cut out of it), and how many of those sit right under one of
 * its own: the windows a walk from its top meets and can't enter (#524 round 3).
 */
type Root = { sessionId?: string; top: Frame; local: Frame[]; elsewhere: ReadonlySet<string>; across: number };

/** The event types a page's own window listener for, put there before the guard, would see first (Argon's B1, B3). */
const LISTENED = new Set(['keydown', 'keypress', 'keyup', 'beforeinput', 'compositionstart', 'compositionupdate', 'compositionend', 'blur', 'focusout']);

const OF = `globalThis[${SYM}]`;

/** A root's own documents (another session's roots cut out, with what's under them), and how many it cut right under its own. */
function flatten(tree: Tree, elsewhere: ReadonlySet<string>): { local: Frame[]; across: number } {
  const local: Frame[] = [];
  let across = 0;
  const walk = (t: Tree, isRoot: boolean) => {
    if (!isRoot && elsewhere.has(t.frame.id)) return void across++;
    local.push(t.frame);
    for (const c of t.childFrames ?? []) walk(c, false);
  };
  walk(tree, true);
  return { local, across };
}

/**
 * Whether one walk from a root's top reached every one of its documents and nothing else: its answers (the windows it
 * couldn't enter apart) one a document, and those it couldn't enter only the frames of other sessions right under its
 * own (#524 round 3). Its answers, or null.
 */
function wholeWalk(walked: unknown, root: Root): unknown[] | null {
  if (!Array.isArray(walked)) return null;
  const missed = walked.filter((x) => Boolean(x) && typeof x === 'object' && (x as { missed?: unknown }).missed === true).length;
  const answers = walked.filter((x) => !(Boolean(x) && typeof x === 'object' && (x as { missed?: unknown }).missed === true));
  return missed === root.across && answers.length === root.local.length ? answers : null;
}

/** An origin two documents can be said to share: none given, an opaque one ("null") or an empty one never is (#524 round 3). */
const sharable = (origin: string | undefined): origin is string => typeof origin === 'string' && origin !== '' && origin !== 'null';

/**
 * The guard's calls for one action. `sessions`: the tab's frames of another process (agents/pickers.ts), each its own
 * root; the page's own frames are reached from the top's world, in one call, and by frame id where that can't.
 */
/** How long a document born while an action's guard is up blocks, at most: the guard's own ARMED_MS (its script's). */
const BORN_MS = 30_000;
/**
 * How long `guard`'s setup may take (#524 round 3, Fable's S: a busy page stretched it past 30 s). Its scripts for new
 * documents end BORN_MS after it at most, so they outlast every guard it armed; one that took longer arms nothing.
 */
export const GUARD_SETUP_MS = 10_000;

export function guardOps(send: GuardSend, sessions: () => string[], group: string, tab: object): GuardOps {
  /** Each document's context in the guard's world, by session, frame and document. */
  const contexts = new Map<string, number>();
  /** How many documents each root armed (a root gone by the disarm counts as moved). */
  let armedRoots: (string | undefined)[] = [];
  /** The page's top document as it was armed (its loader): one that went elsewhere meanwhile is gone (#524 round 1, S2). */
  let armedLoader: string | undefined;

  const treeOf = async (sessionId?: string): Promise<Tree | null> => (await send('Page.getFrameTree', undefined, sessionId))?.frameTree ?? null;
  const roots = async (): Promise<Root[] | null> => {
    const ids = [undefined, ...sessions()];
    const trees = await Promise.all(ids.map((s) => treeOf(s)));
    const main = trees[0];
    if (!main) return null;
    // A frame that's another session's root is that root's, with everything under it.
    const elsewhere = new Set(trees.slice(1).map((t) => t?.frame.id).filter((id): id is string => Boolean(id)));
    const out: Root[] = [];
    ids.forEach((sessionId, i) => {
      const tree = trees[i];
      if (!tree) return;
      const { local, across } = flatten(tree, elsewhere);
      out.push({ ...(sessionId ? { sessionId } : {}), top: tree.frame, local, elsewhere, across });
    });
    return out;
  };
  const contextOf = async (sessionId: string | undefined, frame: Frame): Promise<number | null> => {
    const key = `${sessionId ?? ''}|${frame.id}|${frame.loaderId ?? ''}`;
    const known = contexts.get(key);
    if (known !== undefined) return known;
    const made = await send('Page.createIsolatedWorld', { frameId: frame.id, worldName: AGENT_GUARD_WORLD }, sessionId);
    const id = made?.executionContextId;
    if (typeof id !== 'number') return null;
    contexts.set(key, id);
    return id;
  };
  const evaluate = async (sessionId: string | undefined, contextId: number, expression: string, awaitPromise = false): Promise<unknown> => {
    const answer = await send('Runtime.evaluate', { contextId, expression, returnByValue: true, awaitPromise }, sessionId);
    if (!answer || answer.exceptionDetails) return undefined;
    return answer.result?.value;
  };
  /** In a frame's guard world, its context found again once if the one kept is gone (another document). */
  const inFrame = async (sessionId: string | undefined, frame: Frame, expression: string, awaitPromise = false): Promise<unknown> => {
    let id = await contextOf(sessionId, frame);
    if (id === null) return undefined;
    let value = await evaluate(sessionId, id, expression, awaitPromise);
    if (value === undefined) {
      contexts.delete(`${sessionId ?? ''}|${frame.id}|${frame.loaderId ?? ''}`);
      id = await contextOf(sessionId, frame);
      if (id === null) return undefined;
      value = await evaluate(sessionId, id, expression, awaitPromise);
    }
    return value;
  };
  /**
   * Whether the page itself listens on this document's window, capturing, for what the guard watches: its window as the
   * page's own world has it (DOMDebugger lists only the listeners of the world its object came from: Argon's B1).
   * Unknown counts as yes.
   */
  const pageListens = async (root: Root, frame: Frame): Promise<boolean> => {
    const s = root.sessionId;
    let backendNodeId: number | undefined;
    if (frame.id === root.top.id) backendNodeId = (await send('DOM.getDocument', { depth: 0 }, s))?.root?.backendNodeId;
    else {
      const owner = await send('DOM.getFrameOwner', { frameId: frame.id }, s);
      const node = owner && (await send('DOM.describeNode', { backendNodeId: owner.backendNodeId, depth: 1 }, s));
      backendNodeId = node?.node?.contentDocument?.backendNodeId;
    }
    if (typeof backendNodeId !== 'number') return true;
    const resolved = await send('DOM.resolveNode', { backendNodeId, objectGroup: group }, s);
    const objectId = resolved?.object?.objectId;
    if (!objectId) return true;
    // The document's own global, by a sloppy function's unbound this: nothing the page can redefine (its defaultView can
    // be: #368, Neon's B3, a spoofed one listing no listener at all).
    const win = await send('Runtime.callFunctionOn', { objectId, functionDeclaration: 'function () { return (function () { return this; })(); }', objectGroup: group }, s);
    const winId = win?.result?.objectId;
    if (!winId) return true;
    const listed = await send('DOMDebugger.getEventListeners', { objectId: winId }, s);
    if (!listed || !Array.isArray(listed.listeners)) return true;
    return (listed.listeners as { type: string; useCapture: boolean }[]).some((l) => l.useCapture && LISTENED.has(l.type));
  };
  /** Each of a root's documents, one call each, when the one call from its top didn't reach them all. */
  const eachFrame = async (root: Root, expression: string): Promise<unknown[]> => Promise.all(root.local.map((f) => inFrame(root.sessionId, f, expression)));
  const top = async (expression: string, awaitPromise = false): Promise<unknown> => {
    const tree = await treeOf();
    return tree ? inFrame(undefined, tree.frame, expression, awaitPromise) : undefined;
  };

  /**
   * Every document of a root with a live guard: one put back where it isn't, unless the page listens there first
   * (then 'cant'). One call from its top when all are live.
   */
  const ensure = async (root: Root): Promise<'ok' | 'cant' | 'gone'> => {
    const walked = wholeWalk(await inFrame(root.sessionId, root.top, `(() => { const s = ${OF}; return s ? s.walk('live') : null; })()`), root);
    if (walked && walked.every((x) => x === true)) return 'ok';
    for (const frame of root.local) {
      const live = `(() => { const s = ${OF}; return Boolean(s && s.live()); })()`;
      const now = await inFrame(root.sessionId, frame, live);
      if (now === true) continue;
      // A frame of another process that doesn't answer at all (its session gone): skipped, not a no (Opus's S5). One
      // that answers is the page's to guard like any other (#368 round 2, Opus's B1: a frame of the page's own site
      // inside another site's frame, in the page's process, is a session of its own).
      if (now === undefined && root.sessionId !== undefined) return 'gone';
      if (await pageListens(root, frame)) return 'cant';
      await inFrame(root.sessionId, frame, AGENT_GUARD_SCRIPT);
      if ((await inFrame(root.sessionId, frame, live)) !== true) return 'cant';
    }
    return 'ok';
  };
  /**
   * Every document of a root armed as `role`: the page's all as targets for the mark (#352: the element may be in a
   * frame; only the document Chord's focus check marks takes input, and every other one, unmarked, stops it all, as a
   * block does), another process's frames blocking.
   */
  const armRoot = async (root: Root, all: Root[], role: string, until: string, mark: string): Promise<boolean> => {
    const args = `${JSON.stringify(role)}, ${JSON.stringify(until)}, ${JSON.stringify(mark)}`;
    const walked = wholeWalk(await inFrame(root.sessionId, root.top, `(() => { const s = ${OF}; return s ? s.walk('armAll', ${args}) : null; })()`), root);
    // The walk reaches the documents of the top's origin only, so its count says all were armed only when every frame is
    // of that origin (#524 round 1, S4: a page that adds a blank frame between the read and the walk would make up for
    // a frame of another origin it never reached). An origin not given, opaque or empty counts as another (rounds 2, 3).
    // And only when the frames are as they were read (round 3: none added or replaced while it walked).
    const origin = root.top.securityOrigin;
    const oneOrigin = sharable(origin) && root.local.every((f) => f.securityOrigin === origin);
    if (oneOrigin && walked && walked.every((x) => x === true) && (await unchanged(root, all))) return true;
    // Each document on its own.
    const one = () => `(() => { const s = ${OF}; return Boolean(s && s.arm(${JSON.stringify(role)}, ${JSON.stringify(until)}, ${JSON.stringify(mark)})); })()`;
    const each = await Promise.all(root.local.map((f) => inFrame(root.sessionId, f, one())));
    return each.every((x) => x === true);
  };
  /**
   * #444: what each new document of an armed root runs in the guard's world as it starts, after the guard itself (the
   * tab's scripts for new documents run in the order they were added: agents/pickers.ts adds the guard first): blocking
   * from its start, of any origin, until it's rewritten (`document.open()`, a `javascript:` URL: Limits). One of the page's own origin climbs to the guard above it and blocks anyway;
   * one of another origin can't, and without this its own guard waited for the next action's walk. Taken off when the
   * guard comes down, so no later document starts blocking.
   */
  // #524 round 1, B2: only until the end its guard could be up (the guard's own ARMED_MS from arming), read in the
  // guard's world, whose Date no page reaches: a script left behind (its removal lost, or added too late) does nothing.
  // The guard itself first (it's once a world): a frame session whose born script runs before the guard's still has one
  // (#524 round 3, Opus's N).
  const bornSource = (end: number) => `(${AGENT_GUARD_SCRIPT}, (() => { if (Date.now() >= ${end}) return; const s = ${OF}; if (s && !s.armedNow()) s.arm('block'); })())`;
  let born: { sessionId?: string; identifier: string }[] = [];
  /** Whether the guard is up: a script added after it came down (a frame of another process, late) is taken off at once. */
  let bornUp = false;
  const bornOn = async (source: string, sessionId?: string): Promise<boolean> => {
    const added = await send('Page.addScriptToEvaluateOnNewDocument', { source, worldName: AGENT_GUARD_WORLD }, sessionId);
    if (!added || typeof added.identifier !== 'string') return false;
    if (bornUp) born.push({ sessionId, identifier: added.identifier });
    else void send('Page.removeScriptToEvaluateOnNewDocument', { identifier: added.identifier }, sessionId);
    return true;
  };
  /** This guard's own entry in armedBorn: only that one is taken off (#524 round 3, Fable's N). */
  let mine: { source: string; added(sessionId: string, identifier: string): void } | null = null;
  const bornOff = async () => {
    bornUp = false;
    if (mine && armedBorn.get(tab) === mine) armedBorn.delete(tab);
    mine = null;
    const was = born;
    born = [];
    await Promise.all(was.map((b) => send('Page.removeScriptToEvaluateOnNewDocument', { identifier: b.identifier }, b.sessionId)));
  };
  /** The other sessions' roots, each by its session, top and document: one that went or came changes it. */
  const othersOf = (all: Root[]) =>
    all
      .filter((r) => r.sessionId !== undefined)
      .map((r) => `${r.sessionId}|${r.top.id}|${r.top.loaderId ?? ''}`)
      .sort()
      .join('\n');
  /**
   * Whether a root's documents are still those it was read with: every root read afresh (#524 round 4, Opus's S1: a
   * frame of another session that moved into this root's process keeps its id, and the first read's cut would leave
   * it out), the same other sessions' roots, and this root's frames, cut by the fresh read, the same documents.
   */
  const unchanged = async (root: Root, all: Root[]): Promise<boolean> => {
    const again = await roots();
    if (!again || othersOf(again) !== othersOf(all)) return false;
    const now = again.find((r) => r.sessionId === root.sessionId);
    return Boolean(
      now &&
        now.across === root.across &&
        now.local.length === root.local.length &&
        now.local.every((f, i) => f.id === root.local[i]!.id && f.loaderId === root.local[i]!.loaderId),
    );
  };
  /** Every document's guard down, at once: by one call from each root's top, and each on its own where it didn't reach. */
  const dropAll = async () => {
    await bornOff();
    const all = (await roots()) ?? [];
    for (const root of all) {
      const walked = await inFrame(root.sessionId, root.top, `(() => { const s = ${OF}; return s ? s.walk('drop') : null; })()`);
      // Past what one call reaches (deeper than 8, under another site's frame), or the frames changed as it walked
      // (#524 round 4): each on its own (#368, Neon's S7).
      if (!wholeWalk(walked, root) || !(await unchanged(root, all))) await eachFrame(root, `(() => { const s = ${OF}; return s ? s.drop() : null; })()`);
    }
  };

  return {
    ready: async () => {
      const all = await roots();
      if (!all) return 'no-check';
      // Every root that answers must be; one that doesn't is skipped (Opus's S5, and round 2's B1).
      for (const root of all) if ((await ensure(root)) === 'cant') return 'cant';
      return 'ok';
    },
    guard: async (until, mark) => {
      // New documents block from their start (#444), in every session, before the frames are read: none made between the
      // read and the arming is missed (#524 round 1, B1). The page's own session must take it, or nothing is armed.
      // Its end stamped past the longest setup (#524 round 3, Fable's S): a setup that takes longer arms nothing (below).
      const start = Date.now();
      const source = bornSource(start + GUARD_SETUP_MS + BORN_MS);
      bornUp = true;
      mine = {
        source,
        added: (s, identifier) => {
          if (bornUp) born.push({ sessionId: s, identifier });
          else void send('Page.removeScriptToEvaluateOnNewDocument', { identifier }, s);
        },
      };
      armedBorn.set(tab, mine);
      for (const s of [undefined, ...sessions()]) {
        if ((await bornOn(source, s)) || s !== undefined) continue;
        await bornOff();
        return false;
      }
      const all = await roots();
      if (!all) {
        await bornOff();
        return 'no-check';
      }
      armedRoots = [];
      armedLoader = all.find((r) => r.sessionId === undefined)?.top.loaderId;
      for (const root of all) {
        const main = root.sessionId === undefined;
        // Checked again as it's armed: a document made since the check (a blank frame a press wrote: Opus's S4) gets
        // its guard put back now, as at the check.
        const ready = await ensure(root);
        const ok = ready === 'ok' && (await armRoot(root, all, main ? 'target' : 'block', until, mark));
        if (ok) armedRoots.push(root.sessionId);
        // A root that answered and can't be guarded: never armed (round 2's B1). One that doesn't answer: skipped.
        else if (main || ready !== 'gone') {
          // Never left half armed (Neon's nit): whatever was armed comes down.
          await dropAll();
          armedRoots = [];
          return false;
        }
        // A frame of another process that doesn't answer: the page's own blocks still hold (Opus's S5; Limits).
      }
      // The page stretched the setup past its budget: a guard armed now could outlast its scripts for new documents.
      // Nothing armed (#524 round 3, Fable's S).
      if (Date.now() - start > GUARD_SETUP_MS) {
        await dropAll();
        armedRoots = [];
        return false;
      }
      return true;
    },
    unguard: async (waitMs = 250) => {
      // The page's documents through its top: the marked one waits for its input's last event, every other one up
      // meanwhile, and they come down after it (#352; #394's B1).
      const down = (await top(`(() => { const s = ${OF}; return s ? s.disarmAll(${Number(waitMs)}) : null; })()`, true)) as
        | { moved?: unknown; lost?: unknown; keydownPassed?: unknown; passed?: unknown; expired?: unknown; reached?: unknown }
        | null
        | undefined;
      // No document starts blocking from here on (#444): only once the wait is over (#524 round 1, S1), before the frames
      // are read again, so every one born blocking meanwhile comes down below.
      await bornOff();
      let movedElsewhere = false;
      let erasedElsewhere = false;
      const all = (await roots()) ?? [];
      const live = new Set(all.map((r) => r.sessionId));
      // A root armed that's gone (a frame of another process removed meanwhile): what it stopped can't be read.
      if (armedRoots.some((s) => !live.has(s))) movedElsewhere = true;
      for (const root of all) {
        const said = (answers: unknown) => {
          if (!Array.isArray(answers)) return;
          for (const a of answers) {
            if (!a || typeof a !== 'object') continue;
            if ((a as { moved?: unknown }).moved === true) movedElsewhere = true;
            if ((a as { erased?: unknown }).erased === true) erasedElsewhere = true;
          }
        };
        // The page's own: what disarmAll reached is down (#352); the rest each on its own.
        if (root.sessionId === undefined) {
          const reached = down && typeof down === 'object' && typeof down.reached === 'number' ? down.reached : 0;
          if (reached !== root.local.length) said(await eachFrame(root, `(() => { const s = ${OF}; return s ? s.unblock() : null; })()`));
          continue;
        }
        // A frame of another process: its own top too, never left up (#368 round 2: Neon's SF1, Opus's S3).
        const walked = await inFrame(root.sessionId, root.top, `(() => { const s = ${OF}; return s ? s.walk('unblock', 'all') : null; })()`);
        // What the walk did read counts, even when it didn't reach every document (#368, Neon's S6); the rest each on its own.
        said(walked);
        if (!wholeWalk(walked, root) || !(await unchanged(root, all))) said(await eachFrame(root, `(() => { const s = ${OF}; return s ? s.unblock() : null; })()`));
      }
      armedRoots = [];
      // The page went elsewhere since it was armed (#524 round 1, S2): its next page was born blocking, and answered for
      // it; what was armed is gone, as before #444.
      const loader = all.find((r) => r.sessionId === undefined)?.top.loaderId;
      const went = armedLoader !== undefined && loader !== undefined && loader !== armedLoader;
      armedLoader = undefined;
      if (down === undefined) return 'timeout';
      if (went || !down || typeof down !== 'object') return 'gone';
      if (down.expired === true) return 'expired';
      if ((down as { erased?: unknown }).erased === true) erasedElsewhere = true;
      const cancelled = (down as { cancelled?: unknown }).cancelled;
      return { moved: down.moved === true || movedElsewhere, lost: down.lost === true, keydownPassed: down.keydownPassed === true, passed: typeof down.passed === 'number' ? down.passed : 0, ...(typeof cancelled === 'number' && cancelled > 0 ? { cancelled } : {}), ...(erasedElsewhere ? { erased: true } : {}) };
    },
    // Through the document the focus check marked, wherever it is (#352).
    keySeen: async (count, waitMs) => (await top(`(() => { const s = ${OF}; return s ? s.seenMarked(${Number(count)}, ${Number(waitMs)}) : false; })()`, true)) === true,
    // A press anywhere in the page's documents (the click lands in the element's own): each counted from here.
    watchPress: async () => {
      const mark = await top(`(() => { const s = ${OF}; return s ? s.pressMarkAll() : null; })()`);
      return typeof mark === 'number' ? mark : null;
    },
    pressSeen: async (_mark, waitMs) => (await top(`(() => { const s = ${OF}; return s ? s.pressSeenAll(${Number(waitMs)}) : false; })()`, true)) === true,
    drop: () => void dropAll(),
  };
}
