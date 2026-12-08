/**
 * The page adapter (S18 M1a): what the control layer's tools do to a page,
 * without holding its WebContents. Each tool reads through it, so M2 can add
 * element refs here (from the isolated-world script or the debugger's
 * accessibility tree) without the tools changing.
 *
 * `id` is the document's page id: an opaque id, new with each main-frame
 * navigation (another document, or a same-document one such as pushState).
 * It goes in every read's result as `page_id`. A page starts being followed
 * the first time a tool reads it, so pages no agent reads cost nothing.
 */
import { BaseWindow, webContents as allContents, webFrameMain, type WebContents } from 'electron';
import { readDiagnostics, type DiagnosticsRead } from './diagnostics';
import { readPage, screenshot, type PageRead } from './extract';
import { pictureWithoutNever } from './pictured';
import { fillFormPage, readFormPage, undoFillPage, type FillHighlight, type FillOutcome, type FormPage } from './forms';
import { fetchPdf } from './pdf';
import { ACT_LOAD_MS, type FillWrite, type SnapshotRead } from '@chord/core';
import { actOnPage, settle, type ActAnswer, type ActOp } from './act';
import { dropSessionGuard, openDeep, type DeepSession } from './deep';
import { pickersLost, pickersUnsecured, retryPickers } from '../agents/pickers';
import { takeDroppedAfter, watchSends, type Allowed, type SendWatch } from './sends';
import { userLeaseLost, userStoppedFromMember } from './user-watch';
import { frameSessionsOf, tabTripped } from './frame-sends';
import { pageCall } from '../page-call';
import { windowShown } from '../window-shown';
import { sendAgentInput, type AgentInputEvent } from './input';
import { agentActed } from './frame-response-hold';
import { pageShows, readBoxPage, snapshotPage, waitInPage, type BoxAnswer, type OthersRead, type WaitAnswer, type WaitFor } from './snapshot';

export interface ControlPage {
  /** The page id now (see above). */
  readonly id: string;
  /** Where its documents are now (another document only, not a pushState), for committedSince. */
  readonly mark: DocumentMark;
  /** Whether it went to another document since `mark`, committed (one on its way is waited for, at most `ms`). */
  committedSince(mark: DocumentMark, ms: number): Promise<boolean>;
  /** #143: `fn` when the page commits another document or goes (its tab closed, crashed); the returned function stops it. */
  onLeave(fn: () => void): () => void;
  /** Where the page is now, which can be ahead of its tab's saved address. */
  url(): string;
  /** The page went (its tab closed, slept or crashed). */
  gone(): boolean;
  read(): Promise<PageRead | null>;
  /** What the tab shows; `'never-frame'` if part of it is a *Never read* site's frame (`never`, as it is at each look: #734). */
  screenshot(never: () => readonly string[]): Promise<{ data: string; mimeType: string; width: number; height: number } | 'never-frame' | null>;
  diagnostics(): Promise<DiagnosticsRead>;
  readForm(token: string): Promise<FormPage | null>;
  /** The page's accessibility outline (S18 M2b), its acted-on elements kept in the page as `owner`'s latest, under `token`. */
  /** `pinned`: the agent's own (it reads it), kept until its next; false for a diff's (M2g-1). */
  /** `frameRefs`: refs inside same-origin frames (#210): an agent's own tab only. */
  /** `others`: the frames of another origin of the site read too (#275), with the Never sites as they are now. */
  snapshot(owner: string, token: string, pinned?: boolean, boxes?: boolean, frameRefs?: boolean, others?: OthersRead): Promise<SnapshotRead | null>;
  /** One part's shown text by its container ref (#207: snapshot.ts' boxTextScript); null if the page didn't answer. */
  readBox(owner: string, token: string, box: number): Promise<BoxAnswer | null>;
  /** wait_for in the page, at most `ms` (snapshot.ts' waitScript); null if the page didn't answer. */
  waitFor(want: WaitFor, ms: number): Promise<WaitAnswer | null>;
  /** Whether the page shows anything yet, waiting for it at most `waitMs` (snapshot.ts' pageShows). */
  shows(waitMs: number): Promise<boolean>;
  fillForm(args: { token: string; writes: FillWrite[]; undo: string; highlight: FillHighlight }): Promise<FillOutcome>;
  undoFill(undo: string): Promise<{ restored: number; kept: number } | null>;
  /** A PDF's bytes through the page's own session; `readable` checks each address it ends up at. */
  fetchPdf(url: string, readable: (finalUrl: string) => boolean): Promise<Uint8Array>;

  /* Acting (S18 M2c): for outside agents' own tabs, through the gate. */

  /** One step of an action on an element of `owner`'s latest snapshot (control/act.ts). */
  act(owner: string, token: string, key: number, op: ActOp): Promise<ActAnswer>;
  /** The pointer moved to a point of the view in CSS pixels (scaled by the page's zoom here). */
  pointer(x: number, y: number): void;
  /** The button pressed and let go there (after pointer, and a last hit test). */
  press(x: number, y: number): void;
  /**
   * A press about to be sent, watched for by the page preload's guard (its first listener): the presses seen so far,
   * or null with no guard; then whether one more was seen (its handlers ran), at most `waitMs`.
   */
  watchPress(): Promise<number | null>;
  pressSeen(mark: number, waitMs: number): Promise<boolean>;
  /** Keys, as the agent's (control/input.ts refuses anything off its list). */
  keys(events: readonly AgentInputEvent[]): void;
  /**
   * The page preload's guard (preload/agent-guard.ts) up, before text or keys: whatever has the focus now is all
   * input may reach. False if there's no guard to arm (then nothing is sent).
   */
  /**
   * Up, armed with `mark` (an event name only main knows: act.ts's focus check fires it at the element). `dead`: the
   * guard is there but its listeners aren't (the page ran document.open(): #354), so nothing may go in.
   */
  guard(until: 'keyup' | 'beforeinput', mark: string): Promise<boolean | 'dead'>;
  /**
   * Whether the page preload's guard is live (#403): `dead` once the page ran document.open() (its listeners gone),
   * `none` with no guard there, `timeout` when the page didn't answer. Asked before typing's click or a key in a tab
   * of yours, which has no guard per document.
   */
  guardLive(): Promise<'live' | 'dead' | 'none' | 'timeout'>;
  /**
   * An agent's tab (#354): only the preload's frame blocks, the second layer under the guard per document. Up (true),
   * or down (false), answering whether one of them stopped anything meanwhile.
   */
  frameBlocks(up: boolean): boolean;
  /**
   * The guard down, once the input's last event came (at most 250 ms): what it (or a frame's) stopped. `gone`: no
   * guard was ever up in that document (another document: the page went); `expired`: it was, and ran out or was
   * dropped (the user took the tab); `timeout`: the page didn't answer.
   */
  unguard(waitMs?: number): Promise<{ moved: boolean; lost: boolean; keydownPassed: boolean; passed: number; cancelled?: number; erased?: boolean } | 'gone' | 'expired' | 'timeout'>;
  /**
   * Whether `count` keydowns sent have reached the page and its handlers have run (the guard's count), at most `waitMs`:
   * a key's check comes after its keydown is handled, never before (the review of #117, round 5).
   */
  keySeen(count: number, waitMs: number): Promise<boolean>;
  /** A frame of the page couldn't be held (agents/pickers.ts): no acting here, said at once. */
  unsecured(): boolean;
  /** An agent's tab whose hold isn't on now (agents/pickers.ts): nothing goes there until it is. */
  lost(): boolean;
  /** GHSA-282j: a frame moved on unfollowed while acting: nothing is acted on until the page is loaded anew. */
  tripped?(): boolean;
  /** GHSA-282j: a step begins in the tab (a top navigation's grace counts once a step: frame-sends.ts). */
  stepBegins?(): void;
  /** Its page crashed (#115 PR 2): why its hold is lost, said as that. */
  crashed?(): boolean;
  /** #635: its step stopped by your input in a window of its group (said in those words). */
  stoppedByYou?(): boolean;
  /** One try to put a lost hold back on (an action's); whether it's on. */
  retryHold(): Promise<boolean>;
  /** Watches what one action sends (control/sends.ts): held, or let go for a step already allowed; null if it can't. */
  watchSends(allowed: Allowed | null): SendWatch | null;
  /** What the page sent after the last action, dropped (taken: the count goes back to 0). */
  droppedAfter(): number;
  /** The debugger's checks for one action (control/deep.ts); null if it can't be had. */
  deep(owner: string, token: string, key: number): Promise<DeepSession | null>;
  /** Text put in where the focus is, as one insertion (never as keys). */
  insertText(text: string): Promise<void>;
  /**
   * Runs `act` (the input), then waits for what it set off: a navigation's load (at most ACT_LOAD_MS), or the page
   * quiet for a moment. Says whether the page went somewhere else (its page id changed).
   */
  /**
   * `acted`: told when the action itself is done, before the page settles (phases.ts). `inFrame`: the element is in a
   * frame, so a navigation of a frame of the top's origin it starts is waited for too (that frame's load alone).
   */
  afterActing(act: () => void | Promise<void>, acted?: () => void, inFrame?: boolean): Promise<{ navigated: boolean; loading: boolean }>;
  /**
   * Goes to an address once the tab's session is ready, and waits for that load (at most ACT_LOAD_MS from its start).
   * Null when it never started: overtaken while it waited (your load, a newer one), closed, or abandoned by then (round
   * 1 of #333; GatedLoad).
   */
  navigate(url: string, how?: GatedLoad): Promise<{ loading: boolean } | null>;
  /**
   * The entry just before this one in the tab's history, or null. Not goBack's: Chromium's goBack skips entries a page
   * added without a gesture (a pushState), so it can land further back than the entry checked.
   */
  backEntry(): { index: number; url: string } | null;
  /**
   * Goes to exactly that entry once the tab's session is ready, if it's still the one just before this page then (null
   * if not, or overtaken, or `abandoned`), and waits for that load.
   */
  back(entry: { index: number; url: string }, how?: GatedLoad): Promise<{ loading: boolean } | null>;
  title(): string;
}

let lastPageId = 0;
const followed = new WeakMap<WebContents, { id: string; document: number; starts: number }>();

/** The page id of a WebContents, following its navigations from the first time it's asked. */
export function pageIdOf(contents: WebContents): string {
  let entry = followed.get(contents);
  if (!entry) {
    const made = { id: `p${++lastPageId}`, document: 0, starts: 0 };
    entry = made;
    followed.set(contents, made);
    const next = () => (made.id = `p${++lastPageId}`);
    // did-navigate is the main frame's alone (another document); did-navigate-in-page fires for frames too.
    contents.on('did-navigate', () => {
      made.document++;
      next();
    });
    // Another document on its way (it may not have arrived yet).
    contents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) made.starts++;
    });
    contents.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
      if (isMainFrame) next();
    });
  }
  return entry.id;
}

/** Where the page's documents are: how many it committed, and how many it started to go to (since Chord followed it). */
type DocumentMark = { document: number; starts: number };

function documentMark(contents: WebContents): DocumentMark {
  pageIdOf(contents);
  const { document, starts } = followed.get(contents)!;
  return { document, starts };
}

/**
 * Whether the page went to another document since `mark`, committed (a navigation that never commits, a 204, a
 * download, one stopped, doesn't count: Neon's and Claude's review 7 of #110). One started since and not committed
 * yet is waited for, at most `ms`.
 */
function committedSince(contents: WebContents, mark: DocumentMark, ms: number): Promise<boolean> {
  if (contents.isDestroyed()) return Promise.resolve(true);
  const now = documentMark(contents);
  if (now.document !== mark.document) return Promise.resolve(true);
  if (now.starts === mark.starts) return Promise.resolve(false);
  return new Promise((done) => {
    const check = () => {
      if (contents.isDestroyed() || documentMark(contents).document !== mark.document) finish(true);
    };
    const stopped = () => setTimeout(() => finish(!contents.isDestroyed() && documentMark(contents).document !== mark.document), 0);
    const timer = setTimeout(() => finish(false), ms);
    function finish(went: boolean) {
      clearTimeout(timer);
      if (!contents.isDestroyed()) {
        contents.off('did-navigate', check);
        contents.off('did-stop-loading', stopped);
      }
      done(went);
    }
    contents.on('did-navigate', check);
    contents.on('did-stop-loading', stopped);
  });
}

/** Pages whose guard is up now: what a frame's preload is told as it starts (agentGuardUp). */
const guardsUp = new WeakSet<object>();

/** Whether an action's guard is up in the page now (a frame made meanwhile asks, and starts with its own up). */
export function agentGuardUp(contents: object): boolean {
  return guardsUp.has(contents);
}

/**
 * Takes the guard down at once, every frame's too: the user took the tab (their key or click pauses the agent there),
 * and their keys are never stopped. The action itself stops at its next check (the pause).
 */
export function dropAgentGuard(contents: WebContents): void {
  if (contents.isDestroyed()) return;
  // An agent's tab's guard per document, through the action's open session (#354), whatever the preload's says.
  dropSessionGuard(contents);
  if (!guardsUp.has(contents)) return;
  guardsUp.delete(contents);
  toFrames(contents, false);
  void inPreload(contents, `globalThis[Symbol.for('__chordAgentGuard')] && globalThis[Symbol.for('__chordAgentGuard')].drop()`);
}

/** Tells every frame of the page but the top one whether the guard is up. */
function toFrames(contents: WebContents, up: boolean): void {
  if (up) guardsUp.add(contents);
  else guardsUp.delete(contents);
  if (contents.isDestroyed()) return;
  const main = contents.mainFrame;
  for (const frame of main?.framesInSubtree ?? []) {
    if (frame === main) continue;
    try {
      frame.send('chord:agentGuard', up);
    } catch {
      // A frame that went meanwhile.
    }
  }
}

/**
 * The tab's session gate, which a tool's own load and history move go through (#326): tabs.ts' queueLoad. `load` runs
 * once the session's proxy is set and its rules are on, over any load already waiting; it returns false when it didn't
 * load after all (the tab's loading comes off). `overtaken` is called instead if another load replaces it first. Safe
 * Browsing hears of a load that waits.
 */
export interface LoadGate {
  /** Returns a drop: the load, if it still waits, is no longer the tab's (its loading off, never run). */
  queueLoad(contents: WebContents, load: () => boolean | void, overtaken?: () => void): (() => void) | void;
}

/** How a tool's load through the gate is let go of, and heard of (Fable's look at #333). */
interface GatedLoad {
  /** Looked at while it waits, and as the gate lets it go: true, and it never starts (Stop, a pause, your hand, refused). */
  abandoned?: () => boolean;
  /** Aborted: it never starts, and the tab's gate drops it now (the step refused it). */
  signal?: AbortSignal;
  /** Its load has started (the session ready): from here it's the tab's, waited for as it goes. */
  onStart?: () => void;
}

/**
 * A tool's load through the gate: `start` (null: not now, it didn't load) runs once the session is ready, unless the
 * caller `abandoned` it by then; then that load is waited for, as `loaded` does, its stop listened for from its start
 * only (never an earlier load's: Neon's B2, round 1 of #333). Null at once when it didn't start.
 */
function gatedLoad(contents: WebContents, gate: LoadGate, start: () => (() => unknown) | null, how: GatedLoad = {}): Promise<{ loading: boolean } | null> {
  const { abandoned, signal, onStart } = how;
  return new Promise((done) => {
    // A page already gone, refused already, or not wanted now: nothing to wait for, nothing queued (Neon's NB1, round 2
    // of #333; round 3).
    if (contents.isDestroyed() || signal?.aborted || abandoned?.()) return done(null);
    let decided = false;
    let drop: (() => void) | void = undefined;
    /** It's decided: nothing more is listened for. */
    const off = (): boolean => {
      if (decided) return false;
      decided = true;
      clearInterval(watch);
      contents.off('destroyed', gone);
      signal?.removeEventListener('abort', given);
      return true;
    };
    /** It won't start: null now, nothing after. */
    const gone = () => off() && done(null);
    /** It won't start, and the tab's gate lets go of it now: the tab no longer loading for it (Fable's FN3). */
    const given = () => {
      if (!off()) return;
      drop?.();
      done(null);
    };
    // Closed while it waits: at once, whatever the gate does (NB1).
    contents.once('destroyed', gone);
    // The step refused (its deadline, a card's no, the hold lost: Fable's FB1, FSF2): dropped at once.
    signal?.addEventListener('abort', given, { once: true });
    // Stop, a pause, your hand, or the tab no longer one the agent may act in, while it waits: the step ends then, not
    // when the session is ready, so its hold is let go and its bar cleared (Neon's NSF1, round 2 of #333).
    const watch = setInterval(() => {
      if (abandoned?.()) given();
    }, ABANDON_CHECK_MS);
    watch.unref?.();
    drop = gate.queueLoad(
      contents,
      () => {
        if (!off()) return false;
        const go = contents.isDestroyed() || abandoned?.() ? null : start();
        if (!go) {
          done(null);
          return false;
        }
        onStart?.();
        void loaded(contents, go).then(done);
        return true;
      },
      gone,
    );
    // Decided while it was being queued (a gate that ran it at once): nothing to drop.
    if (decided) drop = undefined;
  });
}

/** How often a tool's load waiting for its session looks whether it's still wanted. */
const ABANDON_CHECK_MS = 100;

/** The adapter for a page Chord holds; its own loads go through `gate` (the tab manager's, #326). */
export function controlPage(contents: WebContents, gate: LoadGate): ControlPage {
  /** A frame's guard stopped a key or an insertion while the guard was up. */
  let frameStopped = false;
  const onFrameStopped = () => void (frameStopped = true);
  return {
    get id() {
      return contents.isDestroyed() ? '' : pageIdOf(contents);
    },
    get mark() {
      return contents.isDestroyed() ? { document: -1, starts: -1 } : documentMark(contents);
    },
    committedSince: (mark, ms) => committedSince(contents, mark, ms),
    onLeave: (fn) => {
      contents.on('did-navigate', fn);
      contents.on('destroyed', fn);
      return () => {
        contents.off('did-navigate', fn);
        contents.off('destroyed', fn);
      };
    },
    url: () => (contents.isDestroyed() ? '' : contents.getURL()),
    gone: () => contents.isDestroyed(),
    read: () => readPage(contents),
    screenshot: (never) => pictureWithoutNever(contents, never, () => screenshot(contents)),
    diagnostics: () => readDiagnostics(contents),
    readForm: (token) => readFormPage(contents, token),
    snapshot: (owner, token, pinned, boxes, frameRefs, others) => snapshotPage(contents, owner, token, pinned, boxes, {}, frameRefs, others),
    readBox: (owner, token, box) => readBoxPage(contents, owner, token, box),
    waitFor: (want, ms) => waitInPage(contents, want, ms),
    shows: (waitMs) => pageShows(contents, waitMs),
    // #642: a step that acts by script (a fill, an undo, act's mutating ops: never read-only describe/focused/values) starts its tail as it's done.
    fillForm: (args) => afterActed(contents, fillFormPage(contents, args)),
    undoFill: (undo) => afterActed(contents, undoFillPage(contents, undo)),
    fetchPdf: (url, readable) => fetchPdf(contents, url, readable),
    act: (owner, token, key, op) => (op.op === 'describe' || op.op === 'focused' || op.op === 'values' ? actOnPage(contents, owner, token, key, op) : afterActed(contents, actOnPage(contents, owner, token, key, op))),
    pointer: (x, y) => sendAgentInput(contents, [{ type: 'mouseMove', ...viewPoint(contents, x, y) }]),
    watchPress: async () => {
      const mark = await inPreload(contents, `globalThis[Symbol.for('__chordAgentGuard')] && globalThis[Symbol.for('__chordAgentGuard')].pressMark ? globalThis[Symbol.for('__chordAgentGuard')].pressMark() : null`);
      return typeof mark === 'number' ? mark : null;
    },
    pressSeen: async (mark, waitMs) =>
      (await inPreload(contents, `globalThis[Symbol.for('__chordAgentGuard')] && globalThis[Symbol.for('__chordAgentGuard')].pressSeen ? globalThis[Symbol.for('__chordAgentGuard')].pressSeen(${Number(mark)}, ${Number(waitMs)}) : false`)) === true,
    press: (x, y) => {
      const at = viewPoint(contents, x, y);
      sendAgentInput(contents, [
        { type: 'mouseDown', ...at, button: 'left', clickCount: 1 },
        { type: 'mouseUp', ...at, button: 'left', clickCount: 1 },
      ]);
    },
    keys: (events) => sendAgentInput(contents, events),
    guard: async (until, mark) => {
      // The frames' guards first (agent-guard.ts's installFrameGuard): whatever they stop meanwhile is heard here.
      frameStopped = false;
      contents.ipc?.on('page:agentGuardStopped', onFrameStopped);
      toFrames(contents, true);
      const armed = await inPreload(contents, `globalThis[Symbol.for('__chordAgentGuard')] ? globalThis[Symbol.for('__chordAgentGuard')].arm(${JSON.stringify(until)}, ${JSON.stringify(mark)}) : false`);
      return armed === true ? true : armed === 'dead' ? 'dead' : false;
    },
    guardLive: async () => {
      const live = await inPreload(contents, `globalThis[Symbol.for('__chordAgentGuard')] && globalThis[Symbol.for('__chordAgentGuard')].live ? globalThis[Symbol.for('__chordAgentGuard')].live() : null`);
      return live === PRELOAD_TIMEOUT ? 'timeout' : live === true ? 'live' : live === false ? 'dead' : 'none';
    },
    frameBlocks: (up) => {
      if (up) {
        frameStopped = false;
        contents.ipc?.on('page:agentGuardStopped', onFrameStopped);
        toFrames(contents, true);
        return false;
      }
      toFrames(contents, false);
      contents.ipc?.off('page:agentGuardStopped', onFrameStopped);
      return frameStopped;
    },
    unguard: async (waitMs = 250) => {
      const answer = await inPreload(contents, `globalThis[Symbol.for('__chordAgentGuard')] ? globalThis[Symbol.for('__chordAgentGuard')].disarm(${Number(waitMs)}) : null`);
      toFrames(contents, false);
      contents.ipc?.off('page:agentGuardStopped', onFrameStopped);
      if (answer === PRELOAD_TIMEOUT) return 'timeout';
      if (!answer || typeof answer !== 'object') return 'gone';
      if ((answer as { expired?: unknown }).expired === true) return 'expired';
      const { moved, lost, keydownPassed, passed, cancelled } = answer as { moved?: unknown; lost?: unknown; keydownPassed?: unknown; passed?: unknown; cancelled?: unknown };
      // A frame that stopped something: as if something reached the page (never taken for nothing having gone).
      return { moved: moved === true || frameStopped, lost: lost === true, keydownPassed: keydownPassed === true, passed: (typeof passed === 'number' ? passed : 0) + (frameStopped ? 1 : 0), ...(typeof cancelled === 'number' && cancelled > 0 ? { cancelled } : {}) };
    },
    keySeen: async (count, waitMs) =>
      (await inPreload(contents, `globalThis[Symbol.for('__chordAgentGuard')] && globalThis[Symbol.for('__chordAgentGuard')].seen ? globalThis[Symbol.for('__chordAgentGuard')].seen(${Number(count)}, ${Number(waitMs)}) : false`)) === true,
    deep: (owner, token, key) => openDeep(contents, owner, token, key),
    unsecured: () => pickersUnsecured(contents),
    // An agent's tab whose hold is down, or a tab of yours whose lease was lost (S18 M2e-2a): nothing goes there.
    lost: () => pickersLost(contents) || userLeaseLost(contents) || tabTripped(contents),
    crashed: () => !contents.isDestroyed() && contents.isCrashed(),
    stoppedByYou: () => userStoppedFromMember(contents),
    // GHSA-282j: a tripped tab comes back only with a new page, never by trying again.
    tripped: () => tabTripped(contents),
    stepBegins: () => frameSessionsOf(contents).stepBegins(),
    retryHold: async () => (await retryPickers(contents)) && !tabTripped(contents),
    watchSends: (allowed) => watchSends(contents, allowed),
    droppedAfter: () => takeDroppedAfter(contents),
    // Within a moment, as every step: a hung page doesn't hold the action (the guard comes down after it anyway).
    insertText: async (text) => {
      if (!contents.isDestroyed()) await afterActed(contents, pageCall(contents.insertText(text), undefined, 3000));
    },
    afterActing: (act, acted, inFrame) => afterActing(contents, act, acted, inFrame),
    navigate: async (url, how) => {
      const yours = await focusedPage();
      try {
        return await gatedLoad(
          contents,
          gate,
          () => () => {
            agentActed(contents);
            return contents.loadURL(url).catch(() => undefined);
          },
          how,
        );
      } finally {
        await giveBackFocus(contents, yours);
      }
    },
    backEntry: () => {
      if (contents.isDestroyed()) return null;
      const index = contents.navigationHistory.getActiveIndex() - 1;
      const url = index >= 0 ? contents.navigationHistory.getEntryAtIndex(index)?.url : undefined;
      return url ? { index, url } : null;
    },
    back: async (entry, how) => {
      // The entry just before this page, as checked: the page still one past it, and the entry still that address
      // (Neon's SF1, round 1 of #333). Asked now and again once the session is ready.
      const still = () => !contents.isDestroyed() && contents.navigationHistory.getActiveIndex() === entry.index + 1 && contents.navigationHistory.getEntryAtIndex(entry.index)?.url === entry.url;
      if (!still()) return null;
      const yours = await focusedPage();
      try {
        return await gatedLoad(
          contents,
          gate,
          () =>
            still()
              ? () => {
                  agentActed(contents);
                  return contents.navigationHistory.goToIndex(entry.index);
                }
              : null,
          how,
        );
      } finally {
        await giveBackFocus(contents, yours);
      }
    },
    title: () => (contents.isDestroyed() ? '' : contents.getTitle()),
  };
}

/** Electron's world for the page preload (contextIsolation's): where its agent guard is. */
const PRELOAD_WORLD = 999;

/** What inPreload answers when the page doesn't, in time or at all. */
const PRELOAD_TIMEOUT = Symbol('timeout');

/** A script in the page preload's world, answered within a moment (PRELOAD_TIMEOUT if not). */
function inPreload(contents: WebContents, code: string): Promise<unknown> {
  if (contents.isDestroyed()) return Promise.resolve(PRELOAD_TIMEOUT);
  return pageCall(contents.executeJavaScriptInIsolatedWorld(PRELOAD_WORLD, [{ code }]), PRELOAD_TIMEOUT, 3000);
}

/** #642: once `done` settles (either way), Chord acted in the page: its tail starts then. */
async function afterActed<T>(contents: WebContents, done: Promise<T>): Promise<T> {
  try {
    return await done;
  } finally {
    agentActed(contents);
  }
}

/** The page's CSS pixels to the view's: sendInputEvent's points are the view's, the page zoomed in them. */
function viewPoint(contents: WebContents, x: number, y: number): { x: number; y: number } {
  const zoom = contents.getZoomFactor();
  return { x: Math.round(x * zoom), y: Math.round(y * zoom) };
}

/** Starts a load and waits for it to stop (at most ACT_LOAD_MS): `loading` if it's still going then. */
function loaded(contents: WebContents, start: () => unknown): Promise<{ loading: boolean }> {
  return new Promise((done) => {
    if (contents.isDestroyed()) return done({ loading: false });
    const timer = setTimeout(() => finish(true), ACT_LOAD_MS);
    const stopped = () => finish(false);
    function finish(loading: boolean) {
      clearTimeout(timer);
      if (!contents.isDestroyed()) {
        contents.off('did-stop-loading', stopped);
        contents.off('destroyed', stopped);
      }
      done({ loading });
    }
    contents.on('did-stop-loading', stopped);
    // Closed mid-load (#116): at once, not at the time limit.
    contents.once('destroyed', stopped);
    void start();
  });
}

/** How long after an action Chord waits for it to start a navigation before it waits for the page to settle instead. */
const NAVIGATION_START_MS = 150;

/**
 * Waits for one frame's load to end (by its tree node id, the same across its navigations), at most ACT_LOAD_MS:
 * `loading` if it hadn't by then. Listened for from `listen()` on, so a quick load isn't missed.
 */
function frameLoad(contents: WebContents, node: number): { done: Promise<boolean>; off: () => void } {
  let finish: (loading: boolean) => void = () => undefined;
  const done = new Promise<boolean>((resolve) => (finish = resolve));
  const ended = (_event: unknown, isMainFrame: boolean, processId: number, routingId: number) => {
    if (!isMainFrame && webFrameMain.fromId(processId, routingId)?.frameTreeNodeId === node) end(false);
  };
  const failed = (_event: unknown, _code: number, _text: string, _url: string, isMainFrame: boolean, processId: number, routingId: number) => ended(_event, isMainFrame, processId, routingId);
  // A navigation aborted (a 204, a download, the frame removed mid-load: #351 round 2, Opus) never finishes or fails: it
  // ends with the tab's loading over.
  const stopped = () => {
    if (!contents.isDestroyed() && !contents.isLoading()) end(false);
  };
  const gone = () => end(false);
  const timer = setTimeout(() => end(true), ACT_LOAD_MS);
  function off() {
    clearTimeout(timer);
    if (contents.isDestroyed()) return;
    contents.off('did-frame-finish-load', ended);
    contents.off('did-fail-load', failed);
    contents.off('did-fail-provisional-load', failed);
    contents.off('did-stop-loading', stopped);
    contents.off('destroyed', gone);
  }
  function end(loading: boolean) {
    off();
    finish(loading);
  }
  contents.on('did-frame-finish-load', ended);
  contents.on('did-fail-load', failed);
  contents.on('did-fail-provisional-load', failed);
  contents.on('did-stop-loading', stopped);
  contents.once('destroyed', gone);
  return { done, off };
}

/** Whether a frame's navigation to `url` stays at the top's origin (a frame's own page, its form's post). */
function topsOrigin(contents: WebContents, url: string): boolean {
  try {
    const top = new URL(contents.getURL()).origin;
    return top !== 'null' && new URL(url).origin === top;
  } catch {
    return false;
  }
}

/** The input, then a navigation it set off (to its load) or the page settling. */
async function afterActing(contents: WebContents, act: () => void | Promise<void>, acted?: () => void, inFrame = false): Promise<{ navigated: boolean; loading: boolean }> {
  if (contents.isDestroyed()) return { navigated: false, loading: false };
  const before = pageIdOf(contents);
  // Where your focus is: an agent's tab never keeps it after its action (a page it took somewhere can take it).
  const yours = await focusedPage();
  let started = false;
  /**
   * An action in a frame (#347, Argon's SF1: a frame's form posting to its own address) waits for that frame's load
   * before its diff: the first frame navigation it starts at the top's origin, that frame's load alone. Never for an
   * action at the top (Opus's S1 on #351: a top button that adds another site's slow widget answers when the top is
   * done), nor another site's frame. Navigated stays the main frame's (its page id).
   */
  let frame: ReturnType<typeof frameLoad> | null = null;
  const onStart = (details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) => {
    if (details.isSameDocument) return;
    if (details.isMainFrame) started = true;
    else if (inFrame && !frame && details.frame && topsOrigin(contents, details.url)) frame = frameLoad(contents, details.frame.frameTreeNodeId);
  };
  contents.on('did-start-navigation', onStart);
  try {
    await act();
    acted?.();
    // The page's quiet is waited for from now, alongside the wait for a navigation to start (M2g-1, measured: one after
    // the other, 251 ms of a click's 279 on a table that redraws every 100 ms).
    const quiet = settle(contents);
    await new Promise((r) => setTimeout(r, NAVIGATION_START_MS));
    let loading = false;
    const framed = frame as ReturnType<typeof frameLoad> | null;
    if (started && !contents.isDestroyed() && contents.isLoading()) loading = (await loaded(contents, () => undefined)).loading;
    else if (framed) {
      loading = await framed.done;
      await quiet;
    } else await quiet;
    return { navigated: contents.isDestroyed() || pageIdOf(contents) !== before, loading };
  } finally {
    (frame as ReturnType<typeof frameLoad> | null)?.off();
    if (!contents.isDestroyed()) contents.off('did-start-navigation', onStart);
    await giveBackFocus(contents, yours);
  }
}

/** Which page has the focus, in which window (Electron's): none where there's no Electron (the unit tests). */
type Focus = { page: WebContents | null; window: object | null };

async function focusedPage(): Promise<Focus> {
  try {
    return { page: allContents?.getFocusedWebContents?.() ?? null, window: BaseWindow?.getFocusedWindow?.() ?? null };
  } catch {
    return { page: null, window: null };
  }
}

/**
 * The page to give the focus back to after an agent's action, or null: only to the page that had it, only if the
 * agent's page has it now or no page does, and only while the same Chord window is in front as before (focusing a
 * page brings its window forward, on macOS too: Claude's reviews 7 and 8 of #110). When it isn't in front, coming
 * back to it gives the focus to the page you see (window.ts' settleKeys), never the agent's.
 */
export function focusToGiveBack<P>(before: { page: P | null; window: object | null }, now: { page: P | null; window: object | null }, agent: P, shown: { stillShown: boolean; page: P | null } = { stillShown: true, page: null }): P | null {
  if (!before.page || before.page === agent || !before.window || now.window !== before.window) return null;
  if (now.page !== null && now.page !== agent) return null;
  // The page that had it, only while the window still shows it (#115, B2: you switched tabs meanwhile). Else the page it
  // shows, never left on the agent's hidden tab, nor on nothing.
  return shown.stillShown ? before.page : shown.page;
}

/**
 * Your focus, after an agent's action (Neon's review of #110, seen in agents.spec): input Chord sends a parked tab can
 * leave no page with the focus, and a navigation it sets off gives the agent's new page the focus. Either way it goes
 * back to the page that had it, never left with the agent's tab, or with nothing, while you use another. A page of
 * yours you went to meanwhile keeps it.
 */
async function giveBackFocus(contents: WebContents, yours: Focus): Promise<void> {
  const now = await focusedPage();
  const back = focusToGiveBack(yours, now, contents, shownFor(yours.page, windowShown(yours.window)));
  if (back && !back.isDestroyed()) back.focus();
}

/**
 * Whether the page that had the focus is still shown in its window, and the page that window shows, read together after
 * the action. A page closed meanwhile is never still shown (#322's B1: you closed it; the focus goes to the page you
 * see, never left on the agent's hidden tab).
 */
export function shownFor<P extends { isDestroyed(): boolean }>(page: P | null, shown: { seen(page: P): boolean; page(): P | null } | null): { stillShown: boolean; page: P | null } {
  if (page?.isDestroyed()) return { stillShown: false, page: shown?.page() ?? null };
  const stillShown = !shown || !page || shown.seen(page);
  return { stillShown, page: shown?.page() ?? null };
}
