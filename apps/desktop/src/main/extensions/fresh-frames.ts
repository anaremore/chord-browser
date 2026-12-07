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
import { isExtensionAddress } from './opened-by';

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
  /** A document of an extension the user has, and no sandbox page of its manifest (Chromium gives those no extension APIs). */
  const looksAfter = (url: string): boolean => {
    const origin = isExtensionAddress(url) ? extensionOrigin(url) : undefined;
    try {
      return origin !== undefined && installed(contents.session, origin.slice('chrome-extension://'.length)) && !isSandboxPage(url, contents.session);
    } catch {
      return origin !== undefined; // Can't be told: looked after (held or refused).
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
  // it was stopped).
  const owed = new Map<number, { to: string; origin: string; blank: string; ran?: boolean }>();
  // Frames sent on from their blank page, until another document commits: where to, and the hold it was (its blank page
  // reloaded meanwhile is sent on again).
  const sent = new Map<number, { to: string; origin: string; blank: string }>();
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
      if (gone) for (const kept of [shown, owed, sent, started, since, leaving, replaced, told, latest, moved, starts, began, followed, came, dropped, stale]) kept.delete(known);
    }
  };
  /** Its parent's load needn't wait for `frame`: it stays where it is. */
  const stays = (frame: WebFrameMain): void => {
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
      if (now && !leaving.has(id) && originOf(frame) === now.origin) owed.set(id, { ...now, blank: _url });
      else if (now) return;
    }
    const out = sent.get(id);
    const onwardCame = out?.to === _url;
    const then = since.get(id);
    const last = latest.get(id);
    const movedSince = moved.has(id);
    for (const kept of [began, sent, started, since, leaving, replaced, told, latest]) kept.delete(id);
    const origin = originOf(frame);
    // Its blank page again, after it was sent on (reloaded, say): held again, so it's sent on again once it has loaded.
    if (out?.blank === _url && origin === out.origin) owed.set(id, { to: then ?? out.to, origin: out.origin, blank: out.blank });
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
    if (((held || out) && !itsBlank) || came.has(id)) came.set(id, { frame, ready: true });
    if (held && !itsBlank) {
      owed.delete(id);
      if (held.to !== _url && last !== _url && !isFresh(_url) && origin === held.origin) goOn(held.to);
      // Another origin's document, whose navigation began before it was held (none has started in it since): its extension's navigation came later, and
      // goes on, as it would have without the hold. Sent again from its parent, the extension's own document, as that can send it anywhere.
      // (Where it was sent is never where it came: any start that sets that also counts as one since the hold.)
      else if (origin !== held.origin && !movedSince && held.to !== _url && !isFresh(_url)) sendAgain(frame, id, held);
    }
    // A blank page of a hold that's over (another document came first): nothing sends it on, so it stays there.
    if (!itsBlank && isFresh(_url)) stays(frame);
    // Where main sent it on came, and its extension has sent it elsewhere since: on there, from its own document.
    if (onwardCame && then !== undefined && last !== _url && origin !== undefined && origin === extensionOrigin(_url)) goOn(then);
    if (!origin?.startsWith('chrome-extension://')) return;
    shown.add(id);
    follow(id, frame);
  });
  const failed = (_event: unknown, _code: number, _description: string, url: string, isMainFrame: boolean, processId: number, routingId: number) => {
    if (isMainFrame) return;
    const frame = frameOf(processId, routingId);
    if (!frame) return;
    const id = frame.frameTreeNodeId;
    began.delete(id);
    // (Electron reports no failure of a navigation that's stopped, replaced by another, a download or a 204: the page
    // stopping loading says those, below.)
    // What took its started blank page's place failed: it stays.
    if (leaving.has(id) && replaced.has(id) && !isFresh(url)) {
      owed.delete(id);
      replaced.delete(id);
      return stays(frame);
    }
    // Where it was sent on from its blank page failed: it stays, unless its extension has sent it elsewhere since (that's
    // on its way).
    if (sent.get(id)?.to !== url) return;
    const goesOn = since.has(id);
    sent.delete(id);
    started.delete(id);
    since.delete(id);
    if (!goesOn) stays(frame);
  };
  contents.on('did-fail-load', failed);
  contents.on('did-fail-provisional-load', failed);
  // Once the blank page has loaded: on to the address, unless it was sent elsewhere meanwhile.
  contents.on('did-frame-finish-load', (_event, isMainFrame, processId, routingId) => {
    if (isMainFrame || !owed.size) return;
    const frame = frameOf(processId, routingId);
    const held = frame && owed.get(frame.frameTreeNodeId);
    if (!frame || !held) return;
    // A load that isn't its blank page's: one before it, finishing late, or a blank page of the same address that isn't
    // its extension's (another origin sent it there). It's still owed.
    try {
      if (frame.url !== held.blank || originOf(frame) !== held.origin) return;
    } catch {
      return;
    }
    owed.delete(frame.frameTreeNodeId);
    sent.set(frame.frameTreeNodeId, held);
    // Somewhere its parent's load doesn't wait for (not one of the extension's documents): it needn't wait now.
    void frame.executeJavaScript(onward(held.to, held.blank) + (looksAfter(held.to) ? '' : `; ${tell(STAYS_EVENT)}`)).catch(() => undefined);
  });
  // The page stopped loading, and still has a moment later (it also stops between one navigation of a frame and the
  // next that takes its place: measured in the container). A frame where nothing has started since, whose blank page
  // started and where nothing came (stopped, or a download in its place), or whose navigation on from there started and
  // didn't come (a download, say): it stays, and isn't held. Where its extension sent it after it was sent on is
  // forgotten: that didn't come either.
  const quiet = (): void => {
    const then = new Map(starts);
    const ran = new Set([...owed].filter(([, held]) => held.ran).map(([id]) => id));
    setTimeout(() => {
      if (isLoading()) return;
      // Held, its script run, and nothing started in it (its blank page stopped before it started): it stays, not held.
      for (const id of ran) {
        const held = owed.get(id);
        if (starts.get(id) !== then.get(id) || !held?.ran) continue;
        owed.delete(id);
        dropped.set(id, held);
        const frame = followed.get(id);
        if (frame) stays(frame);
      }
      for (const id of new Set([...leaving, ...started, ...since.keys()])) {
        if (starts.get(id) !== then.get(id)) continue;
        since.delete(id);
        if (!leaving.has(id) && !started.has(id)) continue;
        const held = owed.get(id);
        if (held) dropped.set(id, held);
        for (const kept of [owed, sent, started, leaving, replaced]) kept.delete(id);
        const frame = followed.get(id);
        if (frame) stays(frame);
      }
      for (const [id, entry] of came) {
        if (!entry.ready || starts.get(id) !== then.get(id)) continue;
        came.delete(id);
        stays(entry.frame);
      }
    }, STOPPED_FOR_MS);
  };
  contents.on('did-stop-loading', quiet);
  // Sent elsewhere by its extension as it's held: that's where it goes on to, whichever of its blank page and that
  // navigation wins. One sent there after it's shown a document goes there as any other.
  contents.on('did-start-navigation', (details: FrameNavigation) => {
    if (details.isMainFrame || details.isSameDocument) return;
    try {
      const id = details.frame?.frameTreeNodeId;
      if (id !== undefined && followed.has(id)) starts.set(id, (starts.get(id) ?? 0) + 1);
      if (id !== undefined && isFresh(details.url)) {
        // A hold given up as the page stopped loading, whose blank page starts after all: held again.
        const late = dropped.get(id);
        if (late?.blank === details.url && details.frame) heldAgain(id, details.frame, late, true);
        if (owed.get(id)?.blank === details.url) leaving.add(id);
        return;
      }
      if (id !== undefined && leaving.has(id)) replaced.add(id);
    } catch {
      // Gone meanwhile.
    }
    if (isFresh(details.url)) return;
    // One will-frame-navigate stops, below: no start of a navigation to the extension's.
    const stopped = looksAfter(details.url) && (!details.frame || background || (keeps(details.frame, details.url) && !isLeaving(details.frame)));
    if (stopped) (details as unknown as Record<symbol, boolean>)[STOPPED_START] = true;
    // The latest navigation in it, of those not stopped (not main's own step there, from the frame's own document).
    try {
      const id = details.frame?.frameTreeNodeId;
      if (!stopped && id !== undefined && followed.has(id) && !sameFrame(details.initiator, id)) latest.set(id, details.url);
      // Any, from its own document too; a redirect isn't one (it may be of a navigation that began before the hold).
      if (!stopped && id !== undefined && followed.has(id)) moved.add(id);
    } catch {
      // Gone meanwhile.
    }
    if (!details.frame) return;
    try {
      const id = details.frame.frameTreeNodeId;
      if (!fromItsExtension(details, details.frame)) return;
      // On its way, its blank page shown or not yet: where it goes on to. Also for a hold given up, if it's held again.
      const held = owed.get(id) ?? dropped.get(id);
      if (held) held.to = details.url;
      // (Asked for that same address again, it goes nowhere else once there: that's the latest, below.)
      const out = sent.get(id);
      if (out?.to === details.url) started.add(id);
      else if (out) since.set(id, details.url);
      if (shown.has(id)) return;
      began.set(id, details.url);
      follow(id, details.frame);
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
    details.preventDefault();
    try {
      if (owed.has(frame.frameTreeNodeId) || sent.has(frame.frameTreeNodeId)) return;
    } catch {
      return;
    }
    stays(frame);
  };
  const hold = (frame: WebFrameMain, to: string, details: FrameNavigation): void => {
    details.preventDefault();
    let id: number;
    try {
      id = frame.frameTreeNodeId;
    } catch {
      return; // Gone as it's asked: refused.
    }
    const origin = originOf(frame);
    if (origin === undefined) return; // Gone as it's asked: refused.
    // What's started in it from now on: one that began before, coming, is sent on from (sendAgain). Asked again while held, too.
    latest.delete(id);
    moved.delete(id);
    // Held already (its script on its way): where it goes on to, by the same blank page.
    const already = owed.get(id);
    if (already) return void (already.to = to);
    const blank = `${FRESH_FRAME}#${randomUUID()}`;
    owed.set(id, { to, origin, blank });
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
    if (details.isMainFrame || details.isSameDocument || !looksAfter(details.url)) return;
    // Its frame can't be told: refused.
    if (!details.frame) return details.preventDefault();
    const keep = keeps(details.frame, details.url);
    if (!keep || isLeaving(details.frame)) return;
    // Its own document, or anything else, asks for it: held, or refused.
    if (background || keep === 'unknown' || !fromItsExtension(details, details.frame)) return refuse(details.frame, details);
    hold(details.frame, details.url, details);
  });
  // One that comes there by a redirect: held as well, and sent again to the address its extension first sent it to, so the
  // redirect, and Chromium's own checks of it (an address the extension doesn't make reachable stays refused), come again
  // from a frame that has shown a document.
  contents.on('will-redirect', (details: FrameNavigation) => {
    if (details.isMainFrame) return;
    // Not stopped: the latest navigation in it.
    const goes = (): void => {
      try {
        if (details.frame && followed.has(details.frame.frameTreeNodeId)) latest.set(details.frame.frameTreeNodeId, details.url);
      } catch {
        // Gone meanwhile.
      }
    };
    if (!looksAfter(details.url)) return goes();
    if (!details.frame) return details.preventDefault();
    const keep = keeps(details.frame, details.url);
    if (!keep || isLeaving(details.frame)) return goes();
    let first: string | undefined;
    try {
      first = background ? undefined : began.get(details.frame.frameTreeNodeId);
    } catch {
      first = undefined;
    }
    // Where it began isn't known, or something else sent it: refused, and left blank.
    if (first === undefined || keep === 'unknown') return refuse(details.frame, details);
    hold(details.frame, first, details);
  });
}
