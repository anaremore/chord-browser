/**
 * An extension's own document in a frame of its own document always starts in a window of its own, so the session's frame
 * preloads run for it. A frame of the same origin that has shown nothing yet would otherwise keep its blank first window
 * (and whatever its parent did to it) for the document that comes next. So such a navigation, when the extension's own
 * document asks for it, is held: the frame first shows a blank page of its own (replacing its entry), then goes on to the
 * same address (replacing that one too), or to where its extension sent it meanwhile. One anything else asks for is refused.
 * Once its blank page has started, nothing is stopped: what comes next takes that page's place, in a window of its own.
 * Its parent hears one load, its own document's, as for any other frame, and its parent's load waits for it (the extensions'
 * preload, packages/chrome-extensions/src/preload.ts, which hears from here which frames are held and which stay).
 */
import { randomUUID } from 'node:crypto';
import { webFrameMain, type Session, type WebContents, type WebFrameMain } from 'electron';
import { isSandboxPage } from './background-frames';
import { isFrameReachable } from './links';
import { isExtensionAddress } from './opened-by';
import { notePageAction } from './page-log';
const T = (what: () => string): void => notePageAction('fresh', '-', what);
const O = (f: { origin?: string } | null | undefined): string => { try { return f ? String(f.origin) : 'null'; } catch { return '?'; } };
const I = (f: { frameTreeNodeId?: number } | null | undefined): number => { try { return Number(f?.frameTreeNodeId); } catch { return -1; } };
const U = (f: { url?: string } | null | undefined): string => { try { return String(f?.url); } catch { return '?'; } };

/**
 * The blank page such a frame shows first, with a fragment of its own for each frame held (`#` and a random ID): nothing
 * that can't read the frame's address can make a page at it. Its parent hears no load of it: the extensions' preload stops
 * that one load, before the page's own listeners (packages/chrome-extensions/src/preload.ts has the same address).
 */
export const FRESH_FRAME = 'about:blank?chord-fresh-frame';
const isFresh = (url: string): boolean => url === FRESH_FRAME || url.startsWith(`${FRESH_FRAME}#`);

/**
 * Set on a did-start-navigation's details that main stops (holds or refuses) as it starts, for the extensions' webNavigation
 * to report no start of it (packages/chrome-extensions/src/browser/api/web-navigation.ts has the same key). Its listeners
 * hear the same details, after this module's.
 */
export const STOPPED_START = Symbol.for('chord.stoppedStart');

/**
 * What a frame's element hears from here, for its parent's preload (packages/chrome-extensions/src/preload.ts has the same
 * names): it's held (its next load is its blank page's), or it stays where it is (its parent's load needn't wait for it).
 */
export const HELD_EVENT = 'chord-frame-held';
export const STAYS_EVENT = 'chord-frame-stays';
export const FRAME_ALLOWED_ASK = 'crx-frame-allowed';
const tell = (name: string): string => `frameElement?.dispatchEvent(new Event(${JSON.stringify(name)}, { bubbles: true, composed: true }))`;

/** How long the page must have stopped loading before main takes it that nothing more is coming in a frame. */
const STOPPED_FOR_MS = 100;

/** Past this many frames followed, the ones gone are let go of. */
const PRUNE_PAST = 64;

/** The extension's origin an address of its document is of, or undefined. */
const extensionOrigin = (url: string): string | undefined => /^(?:blob:|filesystem:)?(chrome-extension:\/\/[a-p]{32})(?=[/?#]|$)/i.exec(url)?.[1]?.toLowerCase();

/** Its parent's load needn't wait for it if the navigation it's about to start is stopped (by its parent's stop(), say). */
const staysIfStopped = `navigation?.addEventListener('navigateerror', () => ${tell(STAYS_EVENT)}, { once: true })`;

/** In the frame's own blank page (`blank`, its address: one no page can be made at by another origin), still there: on to `to`. */
const onward = (to: string, blank: string): string =>
  `(() => { if (location.href !== ${JSON.stringify(blank)}) return; ${staysIfStopped}; location.replace(${JSON.stringify(to)}); })()`;
/** Blank a disallowed extension document still at `url` (preload already stopped its parser before any script could alter `location.href`). */
const blankDisallowed = (url: string): string => `(() => { if (location.href === ${JSON.stringify(url)}) location.replace('about:blank'); })()`;

/**
 * The frames each page holds, by their tree node, for the extensions' webNavigation (web-navigation.ts has the same key):
 * the blank page of one of these, and only of these, isn't reported.
 */
const HOLDS = Symbol.for('chord.freshFrameHolds');
const holds = ((globalThis as Record<symbol, unknown>)[HOLDS] ??= new WeakMap<object, (id: number) => boolean>()) as WeakMap<object, (id: number) => boolean>;

/**
 * Whether `id` is an extension the user has. Electron lists those, and not the ones Chromium loads itself (its PDF viewer;
 * measured in the container), from the moment Chromium has them.
 */
export type Installed = (session: Session, id: string) => boolean;
const listed: Installed = (session, id) => session.extensions.getAllExtensions().some((e) => e.id === id);

interface FrameNavigation {
  isMainFrame: boolean;
  isSameDocument: boolean;
  url: string;
  frame: WebFrameMain | null;
  initiator?: WebFrameMain | null;
  preventDefault(): void;
}

/** A frame's address now; undefined if it can't be read. */
const urlOf = (frame: WebFrameMain): string | undefined => {
  try {
    return frame.url;
  } catch {
    return undefined;
  }
};

/** A frame's origin now, lowercase; undefined if it can't be read. */
const originOf = (frame: WebFrameMain | null | undefined): string | undefined => {
  try {
    return frame?.origin.toLowerCase();
  } catch {
    return undefined;
  }
};

/** From the moment it's made (web-contents-created). */
export function freshExtensionFrames(contents: Pick<WebContents, 'on' | 'session' | 'getType' | 'isLoading'>, installed: Installed = listed): void {
  let type: string | undefined;
  try {
    type = contents.getType();
  } catch {
    type = undefined;
  }
  // A background page never shows the extension's own pages in a frame (background-frames.ts refuses them): none is held.
  const background = type === 'backgroundPage';
  /** The origin of an extension the user has, if `url` is an address of one. */
  const installedExtension = (url: string): string | undefined => {
    const origin = isExtensionAddress(url) ? extensionOrigin(url) : undefined;
    if (origin === undefined) return undefined;
    try {
      return installed(contents.session, origin.slice('chrome-extension://'.length)) ? origin : undefined;
    } catch {
      return origin; // Can't be told: looked after (held or refused).
    }
  };
  /** A document of an extension the user has, and no sandbox page of its manifest (Chromium gives those no extension APIs). */
  const looksAfter = (url: string): boolean => {
    if (installedExtension(url) === undefined) return false;
    try {
      return !isSandboxPage(url, contents.session);
    } catch {
      return true;
    }
  };
  /** Whether the navigation of `frame` comes from a document of the extension `frame`'s window is of. */
  const fromItsExtension = (details: FrameNavigation, frame: WebFrameMain): boolean => {
    const own = originOf(frame);
    return own !== undefined && own.startsWith('chrome-extension://') && originOf(details.initiator) === own;
  };
  // Frames of an extension's origin (by their tree node, whose IDs are never reused) that have shown a document: what they
  // show next gets a window of its own. Other frames are never held, so they aren't kept here.
  const shown = new Set<number>();
  // Frames on their way through their blank page: the address they go on to, their extension's origin, and their blank
  // page's own address; and whether its hold's script has run (with nothing started by the time the page stops loading,
  // it was stopped); and whether another navigation started in it after its blank page did.
  const owed = new Map<number, { to: string; origin: string; blank: string; ran?: boolean; blankStarted?: boolean; rival?: boolean }>();
  // Frames sent on from their blank page, until another document commits: where to, and the hold it was (its blank page
  // reloaded meanwhile is sent on again); whether another navigation had started in it since it was held
  // (`rival`), and the address of one that failed before its step had run.
  const sent = new Map<number, { to: string; origin: string; blank: string; rival?: boolean; rivalFailed?: string }>();
  // Frames sent on from their blank page whose step there has been run again (#974), until another document commits: once.
  const retried = new Set<number>();
  // Of the frames sent on from their blank page, those whose step on has run (its script came back), until that's forgotten.
  const stepRan = new Set<number>();
  // Frames that have shown nothing, whose first blank document's commit has started (no one's navigation: Chromium reports a new
  // frame's first document so, and on macOS CI sometimes only after a hold has begun, #974), until a document commits.
  const firstBlank = new Set<number>();
  // Of those, the ones another navigation has started in since, until it's known whether that one goes on (and aborts it) or is held
  // or refused (and doesn't): only Chromium's will-frame-navigate, after did-start-navigation, says.
  const firstBlankRivalled = new Set<number>();
  // Holds ended by an earlier same-extension commit (initial `about:blank`, say) while their blank page was already in flight.
  const endedBlank = new Map<number, { to: string; origin: string; blank: string }>();
  // Of those, the ones whose navigation there has started: if the page stops loading and it hasn't come (a download, say),
  // it stays where it is.
  const started = new Set<number>();
  // Of those, where its extension sent it since main sent it on (from its blank page, it may get there after): it goes on
  // there. Until the page stops loading.
  const since = new Map<number, string>();
  // Held frames whose blank page has started, until a document commits: nothing that comes after is stopped (Chromium
  // can't stop a navigation that took the place of that one), and none of it keeps the frame's first window (a document
  // that has started a navigation of its own to a blank page doesn't keep its window for the next; measured in the
  // container).
  const leaving = new Set<number>();
  // Of those, the ones another navigation has started in since: that one, not the blank page, says whether it stays.
  const replaced = new Set<number>();
  // Frames told they stay, until their next document or hold: told once.
  const told = new Set<number>();
  // Frames whose hold ended in a document (its own, or another that came first), and any document after, until the page
  // stops loading with nothing started in them and main's step on from there (if any) run: told then they stay, as its
  // element hears no load of that document if it stopped loading (by its parent's stop(), or a navigation that took its
  // place, a download say, before its load).
  const came = new Map<number, { frame: WebFrameMain; ready: boolean }>();
  // Holds given up as the page stopped loading with nothing started in them, until another document commits or it's held again: if its blank page starts
  // or comes after all (late), it's held again, and sent on from there.
  // (A frame is never in both this and `owed`: holding it again takes it from here.)
  const dropped = new Map<number, { to: string; origin: string; blank: string }>();
  // The blank pages of holds given up that a new hold took the place of, in the order given up, until another document comes: if one comes after all, it
  // ends nothing.
  const stale = new Map<number, Set<string>>();
  // How many navigations have started in each frame followed (to tell whether one has since the page stopped loading).
  const starts = new Map<number, number>();
  const S = (id: number): string => `{owed ${JSON.stringify(owed.get(id) ?? null)} sent ${sent.get(id)?.to} dropped ${dropped.get(id)?.to} since ${since.get(id)} latest ${latest.get(id)} ${Object.entries({ started, stepRan, retried, leaving, replaced, moved, otherInFlight, firstBlank, firstBlankRivalled, shown, came, stale, endedBlank }).filter(([, k]) => k.has(id)).map(([n]) => n).join(' ')}}`;
  const isLoading = (): boolean => {
    try {
      return contents.isLoading();
    } catch {
      return false;
    }
  };
  // Of the frames followed, the address of the navigation that started last (after its redirects): one that comes there
  // is where it was sent last, and goes nowhere else.
  const latest = new Map<number, string>();
  /** Frames where a navigation (any but main's held one, from anyone, its own document too) has started since the hold: no longer sent again. */
  const moved = new Set<number>();
  holds.set(contents, (id) => owed.has(id) || sent.has(id));
  // Where an unshown frame of an extension's origin was sent by its extension, until that commits or fails: a redirect goes
  // on from there.
  const began = new Map<number, string>();
  // Who started a frame's navigation and every origin along its redirect chain (#947), until it commits or fails.
  const startedBy = new Map<number, string | null>();
  const lastUrl = new Map<number, string>();
  const hopOrigins = new Map<number, Set<string>>();
  // Non-web-accessible addresses started while a blank page was leaving (so will-frame-navigate couldn't stop them), and
  // frames where one just committed: stopped at document start (`crx-frame-allowed` in preload.ts) and replaced with `about:blank`.
  const disallowed = new Map<number, Set<string>>();
  const blockedCommitted = new Map<number, string>();
  const blockedBlanking = new Map<number, string>();
  // Frames whose own extension's `about:` navigation has started on a shown frame, until the microtask after it fails or commits:
  // superseding it synchronously can't be stopped in `will-frame-navigate` either.
  const onwardAbout = new Set<number>();
  // Held frames with an in-flight navigation started by another origin (a site's redirect, say): `did-frame-finish-load`
  // of a held blank page doesn't overwrite it with `held.to`.
  const otherInFlight = new Set<number>();
  // Frames with an allowed navigation currently in flight, so a retry to blank a blocked commit doesn't abort it.
  const allowedInFlight = new Map<number, string>();
  // The frames the above follow, so the ones gone can be let go of.
  const followed = new Map<number, WebFrameMain>();
  const follow = (id: number, frame: WebFrameMain): void => {
    followed.set(id, frame);
    if (followed.size <= PRUNE_PAST) return;
    for (const [known, f] of followed) {
      let gone: boolean;
      try {
        gone = f.detached;
      } catch {
        gone = true;
      }
      if (gone) for (const kept of [shown, owed, sent, retried, stepRan, firstBlank, firstBlankRivalled, endedBlank, started, since, leaving, replaced, told, latest, moved, starts, began, startedBy, lastUrl, hopOrigins, disallowed, blockedCommitted, blockedBlanking, onwardAbout, otherInFlight, allowedInFlight, followed, came, dropped, stale]) kept.delete(known);
    }
  };
  const shouldFollow = (id: number, frame: WebFrameMain, url: string): boolean =>
    followed.has(id) || installedExtension(url) !== undefined || Boolean(originOf(frame)?.startsWith('chrome-extension://'));
  const capTransient = (): void => {
    if (startedBy.size <= PRUNE_PAST * 4) return;
    const oldest = startedBy.keys().next().value;
    if (oldest !== undefined) {
      startedBy.delete(oldest);
      lastUrl.delete(oldest);
      hopOrigins.delete(oldest);
    }
  };
  const addDisallowed = (id: number, url: string, frame: WebFrameMain): void => {
    let urls = disallowed.get(id);
    if (!urls) {
      urls = new Set();
      disallowed.set(id, urls);
    }
    urls.add(url);
    follow(id, frame);
  };
  const addHop = (id: number, previousUrl: string | undefined): void => {
    if (previousUrl === undefined) return;
    let hops = hopOrigins.get(id);
    if (!hops) {
      hops = new Set();
      hopOrigins.set(id, hops);
    }
    try {
      hops.add(extensionOrigin(previousUrl) ?? new URL(previousUrl).origin.toLowerCase());
    } catch {
      hops.add('invalid');
    }
  };
  /** Whether `url` may be reached in `id` by `initiator` and every redirect hop so far (#947). */
  const reachable = (url: string, id: number | undefined, initiator: WebFrameMain | null | undefined, checkHops = false): boolean => {
    const target = installedExtension(url);
    if (target === undefined) return true;
    const live = originOf(initiator);
    const recorded = checkHops && id !== undefined && startedBy.has(id) ? (startedBy.get(id) ?? undefined) : live;
    if (recorded === undefined) return false;
    if (recorded !== target && !isFrameReachable(contents.session, url, recorded)) return false;
    if (live !== undefined && live !== recorded && live !== target && !isFrameReachable(contents.session, url, live)) return false;
    if (checkHops && id !== undefined) {
      const hops = hopOrigins.get(id);
      if (hops) {
        for (const hop of hops) {
          if (hop !== target && !isFrameReachable(contents.session, url, hop)) return false;
        }
      }
    }
    return true;
  };
  contents.on('ipc-message-sync' as never, (event: { senderFrame: WebFrameMain | null; returnValue: unknown }, channel: string) => {
    if (channel !== FRAME_ALLOWED_ASK) return;
    try {
      const frame = event.senderFrame;
      if (!frame) {
        event.returnValue = false;
        return;
      }
      const id = frame.frameTreeNodeId;
      const url = frame.url;
      const inDisallowed = disallowed.get(id)?.has(url) ?? false;
      const stillBlocked = !inDisallowed && blockedCommitted.get(id) === url && allowedInFlight.get(id) !== url;
      const allowed = !inDisallowed && !stillBlocked;
      if (!allowed) {
        shown.add(id);
        blockedCommitted.set(id, url);
        follow(id, frame);
      }
      event.returnValue = allowed;
    } catch {
      event.returnValue = false;
    }
  });
  /** Its parent's load needn't wait for `frame`: it stays where it is. */
  const stays = (frame: WebFrameMain): void => {
    T(() => `stays #${I(frame)} at ${U(frame)} ${S(I(frame))}`);
    try {
      if (told.has(frame.frameTreeNodeId)) return;
      told.add(frame.frameTreeNodeId);
    } catch {
      return;
    }
    void frame.executeJavaScript(tell(STAYS_EVENT)).catch(() => undefined);
  };
  /**
   * A hold given up, held again (its blank page starts or comes after all): a stop of the page seen before now doesn't give it up again, and it can be told it
   * stays again. As its blank page starts, its parent hears again that it's held (an embed's next load is its blank page's). Once that page has come, it
   * isn't told: its load may have been heard already, and the next one would be the document it goes on to.
   */
  const heldAgain = (id: number, frame: WebFrameMain, late: { to: string; origin: string; blank: string }, beforeItComes: boolean): void => {
    dropped.delete(id);
    owed.set(id, late);
    starts.set(id, (starts.get(id) ?? 0) + 1);
    told.delete(id);
    if (beforeItComes) void frame.executeJavaScript(tell(HELD_EVENT)).catch(() => undefined);
  };
  /**
   * From its parent, if that's its extension's document: on to `to`. A parent of another origin can't be asked: it stays where it is. Its parent's `frames`
   * are in the order main's are; if they've changed by the time it runs (as many, and that one still of another origin than the parent), it does nothing.
   * A frame inside a shadow root is among main's frames but not its parent's `frames`: the counts differ, and it isn't sent again.
   */
  const sendAgain = (frame: WebFrameMain, id: number, held: { to: string; origin: string }): void => {
    T(() => `sendAgain #${id} to ${held.to} at ${U(frame)}`);
    let parent: WebFrameMain | null;
    let at: number;
    let count: number;
    try {
      parent = frame.parent;
      const siblings = parent?.frames ?? [];
      at = siblings.findIndex((f) => f.frameTreeNodeId === id);
      count = siblings.length;
    } catch {
      return;
    }
    if (!parent || at < 0 || originOf(parent) !== held.origin) return;
    const code = `(() => { if (frames.length !== ${count}) return; const w = frames[${at}]; try { void w.location.href; return; } catch {} w.location.replace(${JSON.stringify(held.to)}); })()`;
    // Not told it stays until that has run (as goOn's).
    const entry = came.get(id);
    if (entry) entry.ready = false;
    void parent
      .executeJavaScript(code)
      .catch(() => undefined)
      .finally(() => {
        if (!entry || came.get(id) !== entry) return;
        entry.ready = true;
        if (!isLoading()) quiet();
      });
  };
  /** From its blank page, on to where it goes. Somewhere its parent's load doesn't wait for (not one of the extension's documents): it needn't wait now. */
  const sendOn = (frame: WebFrameMain, id: number, held: { to: string; blank: string }): void => {
    T(() => `sendOn #${id} to ${held.to} at ${U(frame)} ${S(id)}`);
    void frame
      .executeJavaScript(onward(held.to, held.blank) + (looksAfter(held.to) ? '' : `; ${tell(STAYS_EVENT)}`))
      // Its step has run (whether or not its navigation then started): only now can one that never started be told from one
      // that hasn't run yet.
      .then(() => {
        const out = sent.get(id);
        T(() => `sendOn ran #${id}`);
        if (out !== held) return;
        stepRan.add(id);
        // Another navigation failed before it had run: its failing said nothing then.
        if (out.rivalFailed !== undefined) sendOnAgain(frame, id, out.rivalFailed);
        // Nothing loading: the page has stopped loading already.
        else if (out.rival && !isLoading()) quiet();
      })
      .catch(() => T(() => `sendOn threw #${id}`));
  };
  /**
   * Sent on from its blank page, still there, and its step on never started: run once more (#974). A navigation another frame
   * started in it can still be on its way as the blank page loads, and the blank page's own navigation, asked for meanwhile,
   * never starts (measured on macOS CI). Told by that other one failing (`failedUrl`), or, as one that's replaced has no event,
   * by the page having stopped loading. Only once its step has run (one slow to run isn't sent twice), and not once its
   * extension has sent it elsewhere since (that's on its way). If that navigation, refused, left an error page in its blank
   * page's place (measured on macOS CI: the frame is at `failedUrl`, of no origin, as it fails), from its parent instead.
   */
  const sendOnAgain = (frame: WebFrameMain, id: number, failedUrl?: string): void => {
    T(() => `sendOnAgain? #${id} failed ${failedUrl} at ${U(frame)} origin ${O(frame)} ${S(id)}`);
    const out = sent.get(id);
    if (!out) return;
    const again = !started.has(id) && !since.has(id) && !retried.has(id);
    const at = urlOf(frame);
    if (failedUrl !== undefined && at === failedUrl && originOf(frame) === 'null') {
      // (Its blank page is gone, and an error page's commit isn't told: let go of here.)
      for (const kept of [sent, retried, stepRan, started, since]) kept.delete(id);
      return again ? sendAgain(frame, id, out) : undefined;
    }
    if (!again) return;
    if (at !== out.blank || originOf(frame) !== out.origin) return;
    if (!stepRan.has(id)) return void (out.rivalFailed = failedUrl);
    retried.add(id);
    sendOn(frame, id, out);
  };
  const frameOf = (processId: number, routingId: number): WebFrameMain | undefined => {
    try {
      return webFrameMain.fromId(processId, routingId) ?? undefined;
    } catch {
      return undefined;
    }
  };
  contents.on('did-frame-navigate', (_event, _url, _code, _status, isMainFrame, processId, routingId) => {
    if (isMainFrame) return;
    const frame = frameOf(processId, routingId);
    if (!frame) return;
    const id = frame.frameTreeNodeId;
    T(() => `did-frame-navigate #${id} ${_url} origin ${O(frame)} ${S(id)}`);
    const blockedSet = disallowed.get(id);
    const blocked = blockedSet?.has(_url) === true;
    // The blank page of a hold given up, come after a new hold took its place: the new hold goes on. If the new one's blank page hasn't started, its step
    // won't run in a document that has come (it stops on one with an entry): this one is its blank page, and goes on as its own would, sent on as it loads.
    const olds = stale.get(id);
    const wasStale = olds?.has(_url) === true;
    // One of them came: it, and those given up before it, can't come after it; those given up later still can. Another document came: none can.
    if (wasStale)
      for (const old of olds!) {
        olds!.delete(old);
        if (old === _url) break;
      }
    if (!wasStale || olds!.size === 0) stale.delete(id);
    if (wasStale) {
      const now = owed.get(id);
      if (now && !leaving.has(id) && originOf(frame) === now.origin) owed.set(id, { ...now, blank: _url, blankStarted: true });
      else if (now) return;
    }
    const out = sent.get(id);
    const ended = endedBlank.get(id);
    const onwardCame = out?.to === _url;
    const blankedFor = blockedBlanking.get(id);
    const then = since.get(id);
    const last = latest.get(id);
    const movedSince = moved.has(id);
    const rival = replaced.has(id);
    if (!lastUrl.has(id) || lastUrl.get(id) === _url) {
      for (const kept of [began, startedBy, lastUrl, hopOrigins, otherInFlight, allowedInFlight]) kept.delete(id);
    }
    for (const kept of [onwardAbout, sent, retried, stepRan, endedBlank, started, since, leaving, replaced, told, latest, blockedBlanking]) kept.delete(id);
    if (blocked) {
      blockedSet!.delete(_url);
      if (blockedSet!.size === 0) disallowed.delete(id);
      shown.add(id);
      blockedCommitted.set(id, _url);
      const ext = extensionOrigin(_url);
      if (ext) blockedBlanking.set(id, ext);
      owed.delete(id);
      follow(id, frame);
      void frame.executeJavaScript(blankDisallowed(_url)).catch(() => undefined);
      stays(frame);
      return;
    }
    blockedCommitted.delete(id);
    if (blockedSet) {
      blockedSet.delete(_url);
      if (blockedSet.size === 0) disallowed.delete(id);
    }
    const origin = originOf(frame);
    // Its blank page again, after it was sent on (reloaded, say), or arriving after an initial commit that beat it: held again, so it's sent on once loaded.
    const prior = out?.blank === _url && origin === out.origin ? out : ended?.blank === _url && origin === ended.origin ? ended : undefined;
    if (prior) owed.set(id, { to: then ?? prior.to, origin: prior.origin, blank: prior.blank, blankStarted: true });
    /** From the document that came, the extension's: on to `to`, where its extension sent it. */
    const goOn = (to: string) => {
      const entry = came.get(id);
      if (entry) entry.ready = false;
      void frame
        .executeJavaScript(`(() => { if (location.href === ${JSON.stringify(_url)}) location.replace(${JSON.stringify(to)}); })()`)
        .catch(() => undefined)
        .finally(() => {
          if (!entry || came.get(id) !== entry) return;
          entry.ready = true;
          // Nothing more loading (it went nowhere): the page has stopped loading already.
          if (!isLoading()) quiet();
        });
    };
    // A hold given up as the page stopped loading, whose blank page came after all: held again.
    const late = dropped.get(id);
    dropped.delete(id);
    // (Of another origin, it isn't its blank page: the hold ends below.)
    if (late && late.blank === _url) heldAgain(id, frame, late, false);
    // Another document than its blank page came first (its extension, or a site, sent it there; or a site's page at that
    // address): it's no longer held. One of its extension's that isn't where its extension sent it last (one it sent
    // there before): on to there.
    const held = owed.get(id);
    const itsBlank = held?.blank === _url && origin === held.origin;
    if (held && itsBlank && rival) held.rival = true;
    // Its first blank document, reported only once it's held (#974): no document that ends the hold. Its hold's step, not run yet,
    // runs there (it has no entry), and its blank page comes as ever.
    firstBlankRivalled.delete(id);
    const firstDoc = firstBlank.delete(id) && held !== undefined && !itsBlank && _url === 'about:blank' && origin === held.origin && !held.ran;
    if (firstDoc) {
      // Nothing changes: what's started in it since it was held still counts.
    } else if (((held || out) && !itsBlank) || came.has(id)) came.set(id, { frame, ready: true });
    if (held && !itsBlank && !firstDoc) {
      owed.delete(id);
      if (held.to !== _url && last !== _url && !isFresh(_url) && origin === held.origin) {
        endedBlank.set(id, { to: held.to, origin: held.origin, blank: held.blank });
        goOn(held.to);
      }
      // Another origin's document, whose navigation began before it was held (none has started in it since): its extension's navigation came later, and
      // goes on, as it would have without the hold. Sent again from its parent, the extension's own document, as that can send it anywhere.
      // (Where it was sent is never where it came: any start that sets that also counts as one since the hold.)
      else if (origin !== held.origin && !movedSince && held.to !== _url && !isFresh(_url)) sendAgain(frame, id, held);
    }
    // A blank page of a hold that's over (another document came first): nothing sends it on, so it stays there.
    if (!itsBlank && isFresh(_url)) stays(frame);
    // Where main sent it on came, and its extension has sent it elsewhere since: on there, from its own document.
    if (onwardCame && then !== undefined && last !== _url && origin !== undefined && origin === extensionOrigin(_url)) goOn(then);
    else if (blankedFor !== undefined && _url === 'about:blank' && then !== undefined && last !== _url && origin === blankedFor) goOn(then);
    if (!origin?.startsWith('chrome-extension://')) return;
    shown.add(id);
    follow(id, frame);
  });
  const failed = (_event: unknown, _code: number, _description: string, url: string, isMainFrame: boolean, processId: number, routingId: number) => {
    if (isMainFrame) return;
    const frame = frameOf(processId, routingId);
    if (!frame) return;
    const id = frame.frameTreeNodeId;
    T(() => `failed #${id} ${_code} ${url} at ${U(frame)} origin ${O(frame)} ${S(id)}`);
    const wasLast = lastUrl.get(id) === url;
    if (url === 'about:blank') firstBlank.delete(id);
    if (wasLast) {
      began.delete(id);
      startedBy.delete(id);
      lastUrl.delete(id);
      hopOrigins.delete(id);
      otherInFlight.delete(id);
      allowedInFlight.delete(id);
    }
    const blockedSet = disallowed.get(id);
    if (blockedSet && wasLast) {
      blockedSet.delete(url);
      if (blockedSet.size === 0) disallowed.delete(id);
    }
    if (onwardAbout.has(id) && url.startsWith('about:')) queueMicrotask(() => onwardAbout.delete(id));
    const blockedUrl = blockedCommitted.get(id);
    if (blockedUrl !== undefined) {
      setTimeout(() => {
        if (blockedCommitted.get(id) === blockedUrl && !allowedInFlight.has(id)) {
          void frame.executeJavaScript(blankDisallowed(blockedUrl)).catch(() => undefined);
        }
      }, 0);
    }
    // (Electron reports no failure of a navigation that's stopped, replaced by another, a download or a 204: the page
    // stopping loading says those, below.)
    // What took its started blank page's place failed: it stays.
    if (leaving.has(id) && replaced.has(id) && !isFresh(url)) {
      owed.delete(id);
      replaced.delete(id);
      return stays(frame);
    }
    // Another navigation in it failed while it's held, and its error page took the place its blank page was to come or load in: held
    // no longer, and sent on from its parent.
    const held = owed.get(id);
    if (held && urlOf(frame) === url && originOf(frame) === 'null') {
      owed.delete(id);
      return sendAgain(frame, id, held);
    }
    // Another navigation in it failed, after it was sent on from its blank page: if its step on never started, once more.
    if (sent.get(id)?.to !== url) return sendOnAgain(frame, id, url);
    // Where it was sent on from its blank page failed: it stays, unless its extension has sent it elsewhere since (that's
    // on its way).
    const goesOn = since.has(id);
    for (const kept of [sent, retried, stepRan, started, since]) kept.delete(id);
    if (!goesOn) stays(frame);
  };
  contents.on('did-fail-load', failed);
  contents.on('did-fail-provisional-load', failed);
  // Once the blank page has loaded: on to the address, unless it was sent elsewhere meanwhile.
  contents.on('did-frame-finish-load', (_event, isMainFrame, processId, routingId) => {
    if (isMainFrame || !owed.size) return;
    const frame = frameOf(processId, routingId);
    const held = frame && owed.get(frame.frameTreeNodeId);
    T(() => `did-frame-finish-load #${I(frame)} ${U(frame)} ${S(I(frame))}`);
    if (!frame || !held) return;
    // A load that isn't its blank page's: one before it, finishing late, or a blank page of the same address that isn't
    // its extension's (another origin sent it there). It's still owed.
    try {
      if (frame.url !== held.blank || originOf(frame) !== held.origin) return;
    } catch {
      return;
    }
    owed.delete(frame.frameTreeNodeId);
    const rival = held.rival === true || moved.has(frame.frameTreeNodeId);
    const out = { to: held.to, origin: held.origin, blank: held.blank, rival };
    sent.set(frame.frameTreeNodeId, out);
    // Another origin's is on its way in it: that's where it goes. Its step on isn't run, unless that one fails or goes with no
    // event (as for a step that never started: sendOnAgain).
    if (otherInFlight.delete(frame.frameTreeNodeId)) {
      out.rival = true;
      stepRan.add(frame.frameTreeNodeId);
      return stays(frame);
    }
    sendOn(frame, frame.frameTreeNodeId, out);
  });
  // The page stopped loading, and still has a moment later (it also stops between one navigation of a frame and the
  // next that takes its place: measured in the container). A frame where nothing has started since, whose blank page
  // started and where nothing came (stopped, or a download in its place), or whose navigation on from there started and
  // didn't come (a download, say): it stays, and isn't held. Where its extension sent it after it was sent on is
  // forgotten: that didn't come either.
  const quiet = (): void => {
    T(() => `quiet loading ${isLoading()}`);
    const then = new Map(starts);
    const ran = new Set([...owed].filter(([, held]) => held.ran).map(([id]) => id));
    setTimeout(() => {
      if (isLoading()) return;
      // Sent on from its blank page, its step run, and nothing started in it, where another navigation had since it was held:
      // that one's gone, with no event (replaced), and took its step with it. (With no other one, a stop is what kept it there.)
      for (const [id, out] of [...sent]) {
        const frame = followed.get(id);
        if (frame && out.rival && starts.get(id) === then.get(id)) sendOnAgain(frame, id);
      }
      // Held, its script run, and nothing started in it (its blank page stopped before it started): it stays, not held.
      for (const id of ran) {
        const held = owed.get(id);
        if (starts.get(id) !== then.get(id) || !held?.ran || held.blankStarted || leaving.has(id) || sent.has(id)) continue;
        owed.delete(id);
        dropped.set(id, held);
        const frame = followed.get(id);
        if (frame) stays(frame);
      }
      for (const id of new Set([...leaving, ...started, ...since.keys(), ...disallowed.keys(), ...onwardAbout])) {
        if (starts.get(id) !== then.get(id)) continue;
        since.delete(id);
        disallowed.delete(id);
        onwardAbout.delete(id);
        if (!leaving.has(id) && !started.has(id)) continue;
        const held = owed.get(id);
        if (held) dropped.set(id, held);
        for (const kept of [owed, sent, retried, stepRan, endedBlank, started, leaving, replaced, otherInFlight, allowedInFlight]) kept.delete(id);
        const frame = followed.get(id);
        if (frame) stays(frame);
      }
      for (const [id, entry] of came) {
        if (!entry.ready || starts.get(id) !== then.get(id)) continue;
        came.delete(id);
        stays(entry.frame);
      }
      for (const [id, blockedUrl] of blockedCommitted) {
        if (starts.get(id) !== then.get(id)) continue;
        allowedInFlight.delete(id);
        const frame = followed.get(id);
        if (frame) void frame.executeJavaScript(blankDisallowed(blockedUrl)).catch(() => undefined);
      }
    }, STOPPED_FOR_MS);
  };
  contents.on('did-stop-loading', quiet);
  // Sent elsewhere by its extension as it's held: that's where it goes on to, whichever of its blank page and that
  // navigation wins. One sent there after it's shown a document goes there as any other.
  contents.on('did-start-navigation', (details: FrameNavigation) => {
    if (details.isMainFrame || details.isSameDocument) return;
    T(() => `did-start-navigation #${I(details.frame)} ${details.url} by ${O(details.initiator)} (#${I(details.initiator)}) at ${U(details.frame)} ${S(I(details.frame))}`);
    let id: number | undefined;
    try {
      id = details.frame?.frameTreeNodeId;
      if (id !== undefined && followed.has(id)) starts.set(id, (starts.get(id) ?? 0) + 1);
      // Its first blank document's commit, started: another navigation that goes on aborts it (one held or refused doesn't).
      if (id !== undefined) {
        firstBlankRivalled.delete(id);
        if (details.url === 'about:blank' && !details.initiator && !shown.has(id) && originOf(details.frame)?.startsWith('chrome-extension://')) firstBlank.add(id);
        else if (firstBlank.delete(id) && !details.url.startsWith('about:')) firstBlankRivalled.add(id);
      }
      if (id !== undefined && isFresh(details.url)) {
        // A hold given up as the page stopped loading, whose blank page starts after all: held again.
        const late = dropped.get(id);
        if (late?.blank === details.url && details.frame && !owed.has(id)) heldAgain(id, details.frame, late, true);
        const held = owed.get(id);
        if (held?.blank === details.url) {
          held.blankStarted = true;
          leaving.add(id);
        } else if (endedBlank.get(id)?.blank === details.url) {
          leaving.add(id);
        } else if (details.frame) {
          startedBy.set(id, originOf(details.initiator) ?? null);
          lastUrl.set(id, details.url);
          hopOrigins.delete(id);
        }
        return;
      }
      if (id !== undefined && leaving.has(id)) replaced.add(id);
    } catch {
      id = undefined;
    }
    if (isFresh(details.url)) return;
    if (id !== undefined && details.frame) {
      try {
        startedBy.set(id, originOf(details.initiator) ?? null);
        lastUrl.set(id, details.url);
        hopOrigins.delete(id);
        capTransient();
        if (shouldFollow(id, details.frame, details.url)) follow(id, details.frame);
      } catch {
        // Gone meanwhile.
      }
      if (shown.has(id) && details.url.startsWith('about:') && fromItsExtension(details, details.frame)) {
        onwardAbout.add(id);
      }
    }
    const cannotStop = Boolean(details.frame && (isLeaving(details.frame) || (id !== undefined && onwardAbout.has(id))));
    const mayReach = reachable(details.url, id, details.initiator);
    let stopped = false;
    // One will-frame-navigate stops, below: no start of a navigation to the extension's.
    if (!mayReach) {
      stopped = true;
      if (id !== undefined) allowedInFlight.delete(id);
      if (!details.frame || !cannotStop) (details as unknown as Record<symbol, boolean>)[STOPPED_START] = true;
      else if (id !== undefined) addDisallowed(id, details.url, details.frame);
    } else if (looksAfter(details.url) && (!details.frame || background || (keeps(details.frame, details.url) && !isLeaving(details.frame)))) {
      stopped = true;
      if (id !== undefined) allowedInFlight.delete(id);
      (details as unknown as Record<symbol, boolean>)[STOPPED_START] = true;
    } else if (id !== undefined) {
      const urls = disallowed.get(id);
      if (urls) {
        urls.delete(details.url);
        if (urls.size === 0) disallowed.delete(id);
      }
      allowedInFlight.set(id, details.url);
    }
    // The latest navigation in it, of those not stopped or disallowed (not main's own step there, from the frame's own document;
    // nor its first blank document's: no one sent it there).
    if (!stopped && id !== undefined && followed.has(id) && !firstBlank.has(id)) {
      if (!sameFrame(details.initiator, id)) latest.set(id, details.url);
      // Any, from its own document too; a redirect isn't one (it may be of a navigation that began before the hold).
      moved.add(id);
    }
    if (!details.frame || id === undefined) return;
    try {
      if (!fromItsExtension(details, details.frame)) {
        const target = installedExtension(details.url);
        if (mayReach) since.delete(id);
        if (mayReach && target !== undefined && looksAfter(details.url)) {
          otherInFlight.delete(id);
          const held = owed.get(id) ?? dropped.get(id);
          if (held && held.origin === target) held.to = details.url;
          else if (owed.has(id)) otherInFlight.add(id);
          const out = sent.get(id);
          if (out && out.origin === target) since.set(id, details.url);
        } else if (mayReach && !details.url.startsWith('about:') && target === undefined && owed.has(id)) {
          otherInFlight.add(id);
        }
        return;
      }
      otherInFlight.delete(id);
      // On its way, its blank page shown or not yet: where it goes on to. Also for a hold given up, if it's held again.
      const held = owed.get(id) ?? dropped.get(id);
      if (held) held.to = details.url;
      // (Asked for that same address again, it goes nowhere else once there: that's the latest, below.)
      const out = sent.get(id);
      if (out?.to === details.url) started.add(id);
      else if (out) since.set(id, details.url);
      else if (blockedBlanking.has(id) && !sameFrame(details.initiator, id)) {
        if (details.url === 'about:blank') since.delete(id);
        else since.set(id, details.url);
      }
      if (shown.has(id)) return;
      began.set(id, details.url);
    } catch {
      // Gone meanwhile.
    }
  });
  /** Whether `frame`, to show `url`, would keep its first window: it has shown nothing, and that window is of the same extension. */
  const keeps = (frame: WebFrameMain, url: string): boolean | 'unknown' => {
    let id: number;
    try {
      id = frame.frameTreeNodeId;
    } catch {
      return 'unknown';
    }
    if (shown.has(id)) return false;
    const origin = originOf(frame);
    // A first window takes the origin of whoever made it: a sandboxed or another origin's one is never kept.
    return origin === undefined ? 'unknown' : origin === extensionOrigin(url);
  };
  /** Whether `initiator` is the frame `id` itself (its own document's step). */
  const sameFrame = (initiator: WebFrameMain | null | undefined, id: number): boolean => {
    try {
      return initiator?.frameTreeNodeId === id;
    } catch {
      return false;
    }
  };
  /** Whether `frame` is held and its blank page has started (main stops nothing in it then). */
  const isLeaving = (frame: WebFrameMain): boolean => {
    try {
      return leaving.has(frame.frameTreeNodeId);
    } catch {
      return false;
    }
  };
  /** Refused: if it isn't on its way already, it stays where it is. */
  const refuse = (frame: WebFrameMain, details: FrameNavigation): void => {
    T(() => `refuse #${I(frame)} ${details.url} at ${U(frame)} ${S(I(frame))}`);
    details.preventDefault();
    try {
      const id = frame.frameTreeNodeId;
      if (firstBlankRivalled.delete(id)) firstBlank.add(id);
      allowedInFlight.delete(id);
      if (owed.has(id)) return;
      for (const kept of [sent, retried, stepRan, started]) kept.delete(id);
    } catch {
      return;
    }
    const at = urlOf(frame);
    if (at?.startsWith(`${FRESH_FRAME}#`) && originOf(frame)?.startsWith('chrome-extension://')) {
      setTimeout(() => {
        if (urlOf(frame) === at && originOf(frame)?.startsWith('chrome-extension://')) {
          void frame.executeJavaScript(blankDisallowed(at)).catch(() => undefined);
        }
      }, 0);
    }
    stays(frame);
  };
  const hold = (frame: WebFrameMain, to: string, details: FrameNavigation): void => {
    T(() => `hold #${I(frame)} to ${to} at ${U(frame)} ${S(I(frame))}`);
    details.preventDefault();
    let id: number;
    try {
      id = frame.frameTreeNodeId;
    } catch {
      return; // Gone as it's asked: refused.
    }
    if (firstBlankRivalled.delete(id)) firstBlank.add(id);
    allowedInFlight.delete(id);
    const origin = originOf(frame);
    if (origin === undefined) return; // Gone as it's asked: refused.
    otherInFlight.delete(id);
    // What's started in it from now on: one that began before, coming, is sent on from (sendAgain). Asked again while held, too.
    latest.delete(id);
    moved.delete(id);
    // Held already (its script on its way): where it goes on to, by the same blank page.
    const already = owed.get(id);
    if (already) return void (already.to = to);
    const blank = `${FRESH_FRAME}#${randomUUID()}`;
    owed.set(id, { to, origin, blank });
    endedBlank.delete(id);
    told.delete(id);
    came.delete(id);
    const given = dropped.get(id);
    if (given) stale.set(id, (stale.get(id) ?? new Set()).add(given.blank));
    dropped.delete(id);
    follow(id, frame);
    // Only in its first document, still there (the Navigation API has no entries there), not one that came meanwhile.
    // (That document hears no navigateerror if this is stopped: the page stopping loading says so, above.)
    void frame
      .executeJavaScript(`(() => { if (navigation.currentEntry) return; ${tell(HELD_EVENT)}; location.replace(${JSON.stringify(blank)}); })()`)
      .then(() => {
        const held = owed.get(id);
        T(() => `hold ran #${id} ${held?.blank === blank} at ${U(frame)}`);
        if (held?.blank !== blank) return;
        held.ran = true;
        // Nothing loading (it was the page's only load, and the page stopped before this came back): the page has stopped loading already.
        if (!isLoading()) quiet();
      })
      .catch(() => {
        // Its step couldn't run (the frame is gone, or its document is going): not held, and its parent's load needn't wait for it.
        if (owed.get(id)?.blank !== blank) return;
        owed.delete(id);
        stays(frame);
      });
  };
  contents.on('will-frame-navigate', (details: FrameNavigation) => {
    if (details.isMainFrame || details.isSameDocument || installedExtension(details.url) === undefined) return;
    // Its frame can't be told: refused.
    if (!details.frame) return details.preventDefault();
    let id: number;
    try {
      id = details.frame.frameTreeNodeId;
    } catch {
      return refuse(details.frame, details);
    }
    const mayReach = reachable(details.url, id, details.initiator);
    if (isLeaving(details.frame) || onwardAbout.has(id)) {
      if (!mayReach) addDisallowed(id, details.url, details.frame);
      if (isLeaving(details.frame) || !mayReach) return;
    }
    if (!mayReach) return refuse(details.frame, details);
    if (!looksAfter(details.url)) return;
    const keep = keeps(details.frame, details.url);
    if (!keep) return;
    if (background || keep === 'unknown') return refuse(details.frame, details);
    hold(details.frame, details.url, details);
  });
  // One that comes there by a redirect: checked against web_accessible_resources (#947), and if unshown, held as well. An
  // extension's own redirect is sent again to where it began so Chromium's own checks run from a frame that has shown a
  // document; a site's redirect to a web-accessible page goes on to that page.
  contents.on('will-redirect', (details: FrameNavigation) => {
    if (details.isMainFrame || details.isSameDocument) return;
    T(() => `will-redirect #${I(details.frame)} ${details.url} by ${O(details.initiator)} at ${U(details.frame)} ${S(I(details.frame))}`);
    let id: number | undefined;
    try {
      id = details.frame?.frameTreeNodeId;
    } catch {
      id = undefined;
    }
    if (id !== undefined && details.frame) {
      addHop(id, lastUrl.get(id));
      lastUrl.set(id, details.url);
      if (shouldFollow(id, details.frame, details.url)) follow(id, details.frame);
    }
    // Not stopped: the latest navigation in it.
    const goes = (): void => {
      if (id !== undefined && followed.has(id)) latest.set(id, details.url);
    };
    if (installedExtension(details.url) === undefined) return goes();
    if (!details.frame || id === undefined) return details.preventDefault();
    const target = installedExtension(details.url)!;
    const by = startedBy.has(id) ? (startedBy.get(id) ?? undefined) : originOf(details.initiator);
    const keep = looksAfter(details.url) ? keeps(details.frame, details.url) : false;
    const cannotStop = isLeaving(details.frame) || onwardAbout.has(id);
    const replayOwn = !cannotStop && keep === true && !background && by === target && originOf(details.initiator) === target && began.has(id);
    const mayReach = replayOwn || reachable(details.url, id, details.initiator, true);
    if (cannotStop) {
      if (!mayReach) {
        allowedInFlight.delete(id);
        addDisallowed(id, details.url, details.frame);
      } else {
        const urls = disallowed.get(id);
        if (urls) {
          urls.delete(details.url);
          if (urls.size === 0) disallowed.delete(id);
        }
        allowedInFlight.set(id, details.url);
        goes();
      }
      return;
    }
    if (!mayReach) {
      if (shown.has(id) && by === target && isFresh(urlOf(details.frame) ?? '')) {
        allowedInFlight.delete(id);
        addDisallowed(id, details.url, details.frame);
        stays(details.frame);
        return;
      }
      return refuse(details.frame, details);
    }
    const urls = disallowed.get(id);
    if (urls) {
      urls.delete(details.url);
      if (urls.size === 0) disallowed.delete(id);
    }
    allowedInFlight.set(id, details.url);
    if (!looksAfter(details.url) || !keep) return goes();
    if (background || keep === 'unknown') return refuse(details.frame, details);
    if (by === target) {
      const first = began.get(id);
      if (first === undefined) return refuse(details.frame, details);
      return hold(details.frame, first, details);
    }
    hold(details.frame, details.url, details);
  });
}
