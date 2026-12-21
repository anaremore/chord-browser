/**
 * File pickers in an outside agent's tab, held for the tab's whole life (Neon's review of #110): agents never choose
 * files, and a page can open a picker for as long as the user activation an agent's click gave it lasts (about 5 s),
 * from a detached input, an input in a closed shadow root, or a frame of its own. So the tab's debugger stays attached
 * from the moment its page is made, with Chromium's file chooser interception on (`Page.setInterceptFileChooserDialog`)
 * in its page and in every frame of it in another process (`Target.setAutoAttach`, iframes only, each held before it
 * runs: `waitForDebuggerOnStart`, then `Runtime.runIfWaitingForDebugger` once its interception is on, or failed): a
 * picker is never shown, and the agent hears of it with its next result, as of a dialog.
 *
 * The hold counts as on only once the interception answered, on the attachment it was asked on (a generation: a
 * detach meanwhile makes an answer from before it count for nothing). Until then, and whenever the debugger lets go
 * (someone detached it, the renderer crashed and came back), the tab's hold is lost (`pickersLost`) and acting there
 * does nothing (control/deep.ts refuses, before every input). It's armed again with a growing wait, at most
 * REARM_TRIES times in a row; after that only an action (once each: retryPickers) or the page's next load tries again.
 *
 * Only an agent's tab: a tab of yours never gets it, and a tab you keep gets a new page (core's keepAgentTab), which
 * this never attaches to. Chord's other debugger clients (page_diagnostics, screenshots, acting's control/deep.ts)
 * find it attached and use it as it is, never detaching it.
 */
import type { WebContents } from 'electron';
import type { UserTabClosing } from '../control/user-watch';
import { frameSessionsOf as framesOfTab, onTrip, tripTab } from '../control/frame-sends';
import { failHeld, failHeldFrom, holdSends, sendsAreOn, sendsOn } from '../control/sends';
import { PAGE_LACKS, WORKER_READS_ONLY } from './agent-scripts';
import { AGENT_GUARD_SCRIPT, AGENT_GUARD_WORLD, armedBorn } from '../control/guard-world';
import { withDebugger } from '../debugger-queue';

type Message = { method: string; params: unknown; sessionId?: string };

/** Agent tabs whose hold isn't on (not yet, or the debugger let go): nothing is pressed or typed there. */
const lost = new WeakSet<object>();
/** Each held tab's way to try once more now (an action's), resolving with whether the hold is on. */
const retries = new WeakMap<object, () => Promise<boolean>>();

export function pickersLost(contents: object): boolean {
  return lost.has(contents);
}

/** #959: agent tabs main is closing (control/leased-close.ts): acted in no more, armed no more, until it's over. */
const closingTabs = new WeakSet<object>();
/** #959: what started as main closed the tab, held and ready to run (its session): run only if the tab outlives its close. */
const readyWhenOver = new WeakMap<object, Set<string>>();

/**
 * #959: an agent's tab whose sends are held now (its page's Fetch on): its close is main's (control/leased-close.ts), as
 * a held tab of yours. Whether it can be acted in (`lost`: a frame being armed, a crash's reload) doesn't matter: what its
 * page sends as it goes is held all the same.
 */
export function agentTabHeld(contents: WebContents): boolean {
  return retries.has(contents) && sendsAreOn(contents);
}

/**
 * #959: an agent's tab, closed by main as a held tab of yours is (control/leased-close.ts): on its own debugger and
 * send hold, its frames those the hold attached. Null if its sends aren't held (it closes as any page then, as a lease
 * that's over does). From now until `unpin`: nothing is acted on there (`pickersLost`, so every tool refuses and a step
 * under way stops), it's never armed again, a frame or worker that starts stays paused, and a frame that leaves is
 * main's own doing, not a trip.
 */
export function agentTabClosing(contents: WebContents): UserTabClosing | null {
  if (!agentTabHeld(contents)) return null;
  closingTabs.add(contents);
  lost.add(contents);
  const debug = contents.debugger;
  const worker = (sessionId: string) => (sessions.get(contents)?.has(sessionId) ?? false) && !(frameSessions.get(contents)?.has(sessionId) ?? false);
  return {
    host: contents,
    top: undefined,
    pageSession: (sessionId) => !sessionId || !worker(sessionId),
    frames: () => framesOfTab(contents).sessions(),
    send: async (method, params = {}, sessionId) => {
      // A frame still being armed (found running after a detach): sent away only once what it sends is held; else its
      // step fails, and it's ended unasked.
      if (method === 'Page.navigate' && sessionId && !sendsAreOn(contents, sessionId) && !(await sendsOn(contents, sessionId))) throw new Error('its sends are not held');
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${method} took too long`)), COMMAND_MS);
        timer.unref?.();
      });
      return Promise.race([debug.sendCommand(method, params, sessionId), limit]).finally(() => clearTimeout(timer));
    },
    unpin: () => {
      closingTabs.delete(contents);
      const ready = readyWhenOver.get(contents);
      readyWhenOver.delete(contents);
      if (contents.isDestroyed()) return;
      // Still there (its close didn't end it): a tab as any other again, what started meanwhile run, its hold armed anew.
      if (debug.isAttached()) for (const sessionId of ready ?? []) debug.sendCommand('Runtime.runIfWaitingForDebugger', undefined, sessionId).catch(() => undefined);
      void retries.get(contents)?.();
    },
  };
}

/**
 * The frames of another process, and the dedicated workers, the hold attached in each tab (their sessions).
 */
const sessions = new WeakMap<object, Set<string>>();
/** Of those, the frames' (#354: each its own root for the typing guard, control/guard-world.ts). */
const frameSessions = new WeakMap<object, Set<string>>();

/** The frames of another process held in an agent's tab, by their debugger sessions (#354). */
export function frameSessionsOf(contents: object): string[] {
  return [...(frameSessions.get(contents) ?? [])];
}

/** An outside agent's tab, held here for its life: its typing guard is the debugger's, per document (#354). */
export function agentHeld(contents: object): boolean {
  return retries.has(contents);
}

/**
 * The targets the hold attaches, each held at its start: frames of another process, and dedicated workers (made to
 * read only: holdWorker). Never a service worker: it's the site's, shared with your
 * own tabs there, and holding it would hold what they send (Claude's review 3 of #112). An agent's tab bypasses service
 * workers instead (`Network.setBypassServiceWorker`), so what it sends is its own, and held as such; and it has no
 * shared workers at all (preload/agent-hold.ts), which it would share with your tabs the same way.
 */
const ATTACHED = [{ type: 'iframe' }, { type: 'worker' }];
const WORKERS = new Set(['worker']);

/**
 * Agent tabs with a frame that couldn't be held (its interception never answered): it stays held at its start, a
 * blank frame that keeps the page from finishing its load, and acting there is refused at once, with that said,
 * rather than waiting on a load that won't come (Claude's review 8 of #110). Cleared by the page's next document.
 */
const unsecured = new WeakSet<object>();

export function pickersUnsecured(contents: object): boolean {
  return unsecured.has(contents);
}

/** Agent tabs whose first page hasn't come yet (tabs.ts: a blank page, service workers bypassed, then the address). */
const firstLoad = new WeakSet<object>();

/** Whether the tab's first page is still on its way: a read or open_tab waits for it rather than reading the blank one. */
export function firstLoadPending(contents: object): boolean {
  return firstLoad.has(contents);
}

/** tabs.ts: the tab's first page is on its way (true), or came, or never will (false). */
export function setFirstLoadPending(contents: object, pending: boolean): void {
  if (pending) firstLoad.add(contents);
  else firstLoad.delete(contents);
}

/**
 * A new agent tab's service workers bypassed (Claude's review 3 of #112): what it sends is its own, never a service
 * worker's, which is the site's and shared with your tabs there. Asked once its page has a renderer (tabs.ts loads a
 * blank page for it first); the real page loads only if this answered.
 */
export async function bypassServiceWorkers(contents: WebContents): Promise<boolean> {
  if (contents.isDestroyed() || !contents.debugger.isAttached()) return false;
  const debug = contents.debugger;
  return Promise.race([
    debug
      .sendCommand('Network.enable', {})
      .then(() => debug.sendCommand('Network.setBypassServiceWorker', { bypass: true }))
      // And every document it loads from now without what could send out of the hold's sight (PAGE_LACKS).
      .then(() => debug.sendCommand('Page.enable'))
      .then(() => debug.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_LACKS, runImmediately: true }))
      // And the typing guard, in its own world (#354).
      .then(() => debug.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: AGENT_GUARD_SCRIPT, worldName: AGENT_GUARD_WORLD, runImmediately: true }))
      .then(
        () => true,
        () => false,
      ),
    new Promise<boolean>((done) => setTimeout(() => done(false), COMMAND_MS).unref?.()),
  ]);
}

/**
 * A new agent tab's hold couldn't be finished (its service workers not bypassed: tabs.ts): lost and unsecured, so
 * nothing acts there and open_tab says it couldn't be opened (round 4 of #112: never a page loaded unheld).
 */
export function holdFailed(contents: object): void {
  failed.add(contents);
  lost.add(contents);
  unsecured.add(contents);
  // An arming in flight counts for nothing: it can't put the hold back on (Claude's final pass).
  failers.get(contents)?.();
}

/** Per tab, its hold's way to make an arming in flight count for nothing (holdFailed). */
const failers = new WeakMap<object, () => void>();
/**
 * Tabs whose hold failed (holdFailed): lost and unsecured for good. Never armed again, by a retry, a load or a timer
 * (Neon's B1 on #282: a re-arm on the blank page counted its bypass as done without sending it, and the tab ran for
 * life without its service workers bypassed).
 */
const failed = new WeakSet<object>();

/** An action found the hold lost: one try now (never more than one per action), and whether it's on. */
export async function retryPickers(contents: object): Promise<boolean> {
  const retry = retries.get(contents);
  return retry ? retry() : !lost.has(contents);
}

/** The first wait before arming again; it doubles each try, at most REARM_MAX_MS. */
const REARM_MS = 250;
const REARM_MAX_MS = 5000;
/** Tries in a row (a debugger that keeps letting go stops here), then only an action or a load tries again. */
const REARM_TRIES = 8;
/** Each command's limit: a hung page never leaves the hold half on, or a frame waiting. */
const COMMAND_MS = 3000;

/**
 * Starts holding pickers in `contents`; `held` hears each one held. Resolves once its page's hold is on (its frames'
 * auto-attach, its sends held, service workers bypassed): the tab's page is loaded only then (tabs.ts), since a frame
 * whose navigation was under way when the frames' auto-attach began is held at its start without the hold hearing of
 * it (CI's arm64, #112), and a page loaded unheld would send unasked (Claude's review 3: fail closed). A hold that never
 * comes on leaves the tab unloaded: blank, and open_tab says it couldn't load.
 */
export function holdFilePickers(contents: WebContents, held: (detail: string) => void): Promise<void> {
  if (contents.isDestroyed()) return Promise.resolve();
  const debug = contents.debugger;
  // What the tab sends, held for its life (control/sends.ts): answered from its first request.
  holdSends(contents);
  /** The attachment armed now: a detach (or another arm) makes answers from before it count for nothing. */
  let generation = 0;
  let tries = 0;
  /** The page's hold is on (its frames' auto-attach, its sends, service workers bypassed): what tabs.ts waits on to load the page. */
  let framesOn: () => void = () => undefined;
  const framesReady = new Promise<void>((done) => (framesOn = done));
  let timer: ReturnType<typeof setTimeout> | null = null;
  lost.add(contents);
  /** A command's answer (true: it answered without an error), within COMMAND_MS. */
  const send = (method: string, params?: object, sessionId?: string): Promise<boolean> => {
    if (contents.isDestroyed() || !debug.isAttached()) return Promise.resolve(false);
    return Promise.race([
      debug.sendCommand(method, params, sessionId).then(
        () => true,
        () => false,
      ),
      new Promise<boolean>((done) => setTimeout(() => done(false), COMMAND_MS).unref?.()),
    ]);
  };
  /** A target held at its start goes on. One that starts as main closes the tab (#959) stays paused: it goes with its page. */
  const goOn = (sessionId: string) => {
    if (!closingTabs.has(contents)) return void send('Runtime.runIfWaitingForDebugger', undefined, sessionId);
    const ready = readyWhenOver.get(contents) ?? new Set();
    readyWhenOver.set(contents, ready.add(sessionId));
  };
  /**
   * Interception on in a target (the page, or a frame in another process), frames under it held as they start. A
   * frame goes on only once its interception answered (tried twice): one that never got it stays held, a blank frame
   * in the agent's tab rather than one that could show a picker (Neon's review 7 of #110).
   */
  const hold = async (sessionId?: string): Promise<boolean> => {
    // Its frames first: held from their start once this is on (the browser answers it, with or without a page yet, so
    // the tab's page can load right after: tabs.ts waits on it). An auto-attach that failed (or never answered) leaves
    // them unheld, so the hold isn't on.
    const attached = await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: ATTACHED }, sessionId);
    // Its requests its own, never a service worker's (which would send them out of the hold's sight). Only where there's
    // a renderer (the Network domain closes the session otherwise): a frame, or a page armed again; a new page's comes
    // from tabs.ts, which loads a blank page for it first (bypassServiceWorkers).
    const bypassed = sessionId || contents.getURL() ? (await send('Network.enable', {}, sessionId)) && (await send('Network.setBypassServiceWorker', { bypass: true }, sessionId)) : true;
    // The page's sends held before it loads too (control/sends.ts: a page that posts as it loads asks first).
    const sendingFirst = sessionId ? true : await sendsOn(contents);
    if (!sessionId && attached && bypassed && sendingFirst) framesOn();
    await send('Page.enable', undefined, sessionId);
    // Each new document without what could send out of the hold's sight (PAGE_LACKS): a frame's before it runs, a page
    // armed again; a new page's comes with its bypass (tabs.ts, bypassServiceWorkers).
    const lacking = sessionId || contents.getURL() ? await send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_LACKS, runImmediately: true }, sessionId) : true;
    // The typing guard too, in its own world, before each document's scripts (#354: control/guard-world.ts).
    const guarding =
      sessionId || contents.getURL() ? await send('Page.addScriptToEvaluateOnNewDocument', { source: AGENT_GUARD_SCRIPT, worldName: AGENT_GUARD_WORLD, runImmediately: true }, sessionId) : true;
    // A frame of another process attached while an action's guard is armed: blocking from its start too (#444).
    const armed = sessionId ? armedBorn.get(contents) : undefined;
    if (sessionId && armed && !contents.isDestroyed() && debug.isAttached()) {
      const added = (await Promise.race([
        debug.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: armed.source, worldName: AGENT_GUARD_WORLD, runImmediately: true }, sessionId).catch(() => null),
        new Promise<null>((done) => setTimeout(() => done(null), COMMAND_MS).unref?.()),
      ])) as { identifier?: unknown } | null;
      if (typeof added?.identifier === 'string') armed.added(sessionId, added.identifier);
    }
    const intercepted =
      (await send('Page.setInterceptFileChooserDialog', { enabled: true }, sessionId)) || (await send('Page.setInterceptFileChooserDialog', { enabled: true }, sessionId));
    // What it sends held from its start too (control/sends.ts): in the page, and in a frame before it runs.
    const sending = intercepted && attached && (sessionId ? await sendsOn(contents, sessionId) : sendingFirst);
    const on = intercepted && attached && bypassed && lacking && guarding && sending;
    if (sessionId && on) goOn(sessionId);
    if (sessionId && !on) unsecured.add(contents);
    return on;
  };
  /**
   * A dedicated worker: its own workers held as they start too, service workers bypassed, and made to read only
   * (WORKER_READS_ONLY), then it runs. Chromium gives it no Fetch domain of its own, and its requests never pass through
   * its page's (Claude's review 3 of #112 found it, end to end), so what it would send can't be held: it isn't sent.
   * One that couldn't be made so stays held at its start (acting there is refused until the next document).
   */
  const holdWorker = async (sessionId: string): Promise<void> => {
    const nested = await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: ATTACHED }, sessionId);
    // Never through the site's service worker either (its requests would leave the page's hold).
    const bypassed = (await send('Network.enable', {}, sessionId)) && (await send('Network.setBypassServiceWorker', { bypass: true }, sessionId));
    // And it reads, never sends (WORKER_READS_ONLY): its own requests aren't the page's hold's to see.
    // Only if the script ran through (a thrown one answers too, with its exception).
    const readsOnly = await Promise.race([
      debug.sendCommand('Runtime.evaluate', { expression: WORKER_READS_ONLY, returnByValue: true }, sessionId).then(
        (r: { result?: { value?: unknown }; exceptionDetails?: unknown }) => !r.exceptionDetails && r.result?.value === true,
        () => false,
      ),
      new Promise<boolean>((done) => setTimeout(() => done(false), COMMAND_MS).unref?.()),
    ]);
    if (nested && bypassed && readsOnly) goOn(sessionId);
    else unsecured.add(contents);
  };
  /**
   * The frames attached during an arming (those already there when it asks: a re-arm after a detach finds them
   * running, not held at their start): the tab's hold is on only once every one of theirs is (Claude's review 8).
   */
  let framesArming: Promise<boolean>[] | null = null;
  /**
   * Attaches (if need be) and arms; the hold is on only if this attachment's interception answered. One arming at a
   * time (a load and a retry together share it), in Chord's debugger queue (withDebugger): never riding another
   * client's attachment that it then lets go of (page_diagnostics' own, when the hold was down).
   */
  let arming: Promise<boolean> | null = null;
  /** #627 r5: armed once already (a later arming is after a detach). */
  let armedBefore = false;
  const arm = (): Promise<boolean> => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (contents.isDestroyed() || failed.has(contents) || closingTabs.has(contents)) return Promise.resolve(false);
    arming ??= withDebugger(contents, async () => {
      const mine = ++generation;
      lost.add(contents);
      try {
        if (!debug.isAttached()) debug.attach('1.3');
      } catch {
        later();
        return false;
      }
      framesArming = [];
      const top = (await hold()) && (await topKnown());
      // Every frame attached meanwhile (the existing ones are attached before setAutoAttach answers).
      const frames = framesArming;
      framesArming = null;
      const on = top && (await Promise.all(frames)).every(Boolean);
      if (on && mine === generation && debug.isAttached() && !failed.has(contents) && !closingTabs.has(contents)) {
        lost.delete(contents);
        tries = 0;
        // Armed again after a detach while the tab loads: a navigation may be under way unseen (#627 r5, Opus's N5), so
        // every frame is going until the tab stops, as a lease begun then. Not the first arming (the tab's first load).
        if (armedBefore && contents.isLoading?.()) framesOfTab(contents).loadingAtBegin();
        armedBefore = true;
        return true;
      }
      if (mine === generation) later();
      return false;
    }).finally(() => {
      arming = null;
      // A detach while it armed asked for a retry that this arming swallowed: one is always set when it ends lost.
      if (lost.has(contents)) later();
    });
    return arming;
  };
  /**
   * #627 r2/r3 (Opus's N): the page's top frame id (its target's), for its own navigation taking its frames: known before
   * the hold is handed out (as the lease's), within COMMAND_MS; none to be had fails the arming (tried again later).
   */
  const topKnown = async (): Promise<boolean> => {
    if (contents.isDestroyed() || !debug.isAttached()) return false;
    const info = (await Promise.race([
      debug.sendCommand('Target.getTargetInfo').catch(() => null),
      new Promise<null>((done) => setTimeout(() => done(null), COMMAND_MS).unref?.()),
    ])) as { targetInfo?: { targetId?: unknown } } | null;
    const id = info?.targetInfo?.targetId;
    if (typeof id !== 'string') return false;
    framesOfTab(contents).setTop(id);
    return true;
  };
  /** Tried again after a growing wait, at most REARM_TRIES times in a row. */
  const later = () => {
    if (timer || contents.isDestroyed() || failed.has(contents) || ++tries > REARM_TRIES) return;
    timer = setTimeout(() => void arm(), Math.min(REARM_MS * 2 ** (tries - 1), REARM_MAX_MS));
    timer.unref?.();
  };
  retries.set(contents, () => (lost.has(contents) ? arm() : Promise.resolve(true)));
  /** #620: the tab's frames in other processes, by frame id (frame-sends.ts). */
  const frames = framesOfTab(contents);
  debug.on('message', (_event, method: Message['method'], params: Message['params'], sessionId?: string) => {
    if (method === 'Page.fileChooserOpened') held('a file picker');
    // #620: a frame removed, or starting to navigate (it may move into another process): what's held from it fails
    // before its session detaches (which would send it).
    else if (method === 'Page.frameDetached' || method === 'Page.frameStartedNavigating') {
      const going = frames.going(method, params, sessionId);
      if (going) failHeldFrom(contents, going);
    }
    // #627 r2: a navigation ended with its frame still there: what it sends is asked again.
    else if (method === 'Page.frameNavigated') {
      // What the old document's sessions still hold fails as they become gone (Opus's N on #627 r4: a backstop).
      const gone = frames.committed(params, sessionId);
      if (gone.size) failHeldFrom(contents, gone);
    } else if (method === 'Target.detachedFromTarget') {
      const gone = String((params as { sessionId?: string }).sessionId);
      sessions.get(contents)?.delete(gone);
      frameSessions.get(contents)?.delete(gone);
      readyWhenOver.get(contents)?.delete(gone);
      // GHSA-282j: a frame that left in a way Chord can't follow. An agent's tab is the agent's throughout: what's held
      // fails, and nothing is acted on there until its page is loaded anew (tools-act.ts says why).
      // As main closes the tab (#959), its frames leave by main's own doing: its close fails what's held then.
      const how = frames.detached(gone);
      if (!closingTabs.has(contents))
        onTrip(frames, how, () => {
          tripTab(contents);
          failHeld(contents);
        });
    }
    else if (method === 'Target.attachedToTarget') {
      const attached = params as { sessionId?: string; targetInfo?: { type?: string; targetId?: string } };
      if (!attached.sessionId) return;
      const type = attached.targetInfo?.type ?? '';
      if (type === 'iframe') frames.attached(attached.sessionId, attached.targetInfo?.targetId, sessionId);
      if (type === 'iframe' || WORKERS.has(type)) {
        let known = sessions.get(contents);
        if (!known) sessions.set(contents, (known = new Set()));
        known.add(attached.sessionId);
      }
      if (type === 'iframe') {
        let frames = frameSessions.get(contents);
        if (!frames) frameSessions.set(contents, (frames = new Set()));
        frames.add(attached.sessionId);
        const held = hold(attached.sessionId);
        framesArming?.push(held);
      } else if (WORKERS.has(type)) void holdWorker(attached.sessionId);
      // Anything else the filter let through goes on as it was.
      else goOn(attached.sessionId);
    }
  });
  // Let go of (detached, a renderer that crashed): lost until armed again (an answer in flight counts for nothing).
  debug.on('detach', () => {
    if (contents.isDestroyed()) return;
    // Its sessions went with it (#368, Neon's S8): never asked again.
    sessions.get(contents)?.clear();
    frameSessions.get(contents)?.clear();
    readyWhenOver.delete(contents);
    // #627 r2 (both reviewers' N): the tab's frame record too.
    framesOfTab(contents).clear();
    generation++;
    lost.add(contents);
    later();
  });
  // #627 r3: no navigation under way anywhere in the tab (the browser's own word, nothing loading now): one that never
  // committed is over (frame-sends.ts).
  contents.on('did-stop-loading', () => {
    if (!contents.isDestroyed() && !contents.isLoading?.()) frames.stopped();
  });
  // Another document: its frames are its own (one that couldn't be held went with the old one). A failed hold stays so.
  contents.on('did-navigate', () => {
    if (!failed.has(contents)) unsecured.delete(contents);
  });
  contents.on('render-process-gone', () => {
    sessions.get(contents)?.clear();
    frameSessions.get(contents)?.clear();
    framesOfTab(contents).clear();
    generation++;
    lost.add(contents);
  });
  // A page that loaded with the hold lost (after a crash, or the tries ran out): tried again, from the start.
  contents.on('did-finish-load', () => {
    if (!lost.has(contents)) return;
    tries = 0;
    void arm();
  });
  failers.set(contents, () => {
    generation++;
    // No retry waiting either: a failed hold is never armed again (failed).
    if (timer) clearTimeout(timer);
    timer = null;
  });
  // The page loads once its hold is on (framesReady: its frames' auto-attach and its sends); the rest of the arming
  // (the page's own interception) goes on beside that load.
  void arm();
  return framesReady;
}
