/**
 * #620: a frame of a tab in its own process going away, while what it sends is held (the assistant's lease, or an outside
 * agent's tab). Its devtools session detaching continues what it had paused, and a `keepalive` request outlives its
 * frame, so what's held from it fails first, as the parent says it goes (`Page.frameDetached`, ahead of the detach), or
 * as the frame itself starts to navigate (`Page.frameStartedNavigating` on its own session: a move into the page's own
 * process detaches its session with no frameDetached; #627 r1, both reviewers' B, measured). A `swap` detach names the
 * frame id the new session already has, so it's not one (#627 r1, Fable's S5).
 *
 * Kept per tab, so frames a lease adopted from an earlier one (leftovers, a superseded lease's) are known too.
 *
 * Going (#627 r2, both reviewers' B, measured; r3: one model, a navigation's epoch): while a cross-document navigation
 * of the page's top, or of a frame, is under way, every session under it is *pending*, frames attached meanwhile under
 * it too (they're the old document's: r3's B). Its commit makes every session of the old document *gone*, until it
 * detaches. A navigation that ends with no commit (a 204, a download, a cancel) ends pending only when the tab has
 * stopped loading by the browser's own word (`did-stop-loading`, with nothing loading), never by a document's
 * `frameStoppedLoading` (the renderer's: the old document finishing its load says nothing of the navigation: r3's S).
 * What a going session sends fails at once (sends.ts), never carded and then sent as it detaches.
 *
 * A commit whose loader no start named counts as an earlier one's (#627 r6, Fable's N3): the frame stays on its way,
 * one fewer counted. A model choice only: no real message sequence gets a send out this way (reasoned).
 *
 * Fails closed, stated (#627 r4, Fable's N): a tab that never stops loading (a stream that never ends) keeps a frame
 * whose navigation never committed going until it detaches or the tab stops; and a tab taken on while it's loading
 * (`loadingAtBegin`) has every frame going until it stops.
 *
 * Not held (measured, #627 r1): what a frame sends at its last moment, after nothing could fail it: a keepalive request
 * just before it asks its page to remove it, a beacon from its `pagehide` as it goes. Its pause comes after its session
 * has detached, or never. The same class as a page closing itself (#624).
 *
 * A frame whose own navigation moves it to another process (#642, measured): its session detaches 1–2 ms after that
 * navigation's response goes on, up to seconds before the commit, so what its old document sends in between is paused
 * by no one. In a tab of yours, that response is held through the action (frame-response-hold.ts): from its start to
 * TAIL_MS after its last input, and once it's done, to TAIL_MS after its end, as what the page sends is (user-watch.ts),
 * so the gap opens only once what the page sends is yours. Stated limits:
 * - an agent's tab: its hold is lifelong, so a response held for the tail would be held for good; the tripwire below
 *   covers it;
 * - the page's top navigating to another process: its frames' sessions detach about 7 ms before the commit (T4);
 * - a step still waiting on a load more than TAIL_MS after its last input: a frame's response is let go of then (held,
 *   the load it waits on could wait on it); and a commit with no response of its own to hold (`about:blank`, `srcdoc`,
 *   `data:`, or a response a service worker gave).
 *
 * The tripwire (GHSA-282j-2387-ch62): when a frame leaves in a way Chord can't follow while what the tab sends is the
 * assistant's (an action or its tail), or in an agent's tab at any time, acting there stops: what's held fails, the chat
 * or the agent hears it in plain words, and the tab, and its site in any tab, is refused until a load you ask for starts
 * a new page there (`yourLoadStarts`), or the tab closes. This limits the problem; it doesn't remove it.
 */
import type { WebContents } from 'electron';

/** What a session is in a navigation's epoch: its frame (or one above it) on its way (`pending`), or the old document's (`gone`). */
type Going = 'pending' | 'gone';

export class FrameSessions {
  /** Each out-of-process frame's session, by its frame id (its target id). */
  private readonly byFrame = new Map<string, string>();
  /** Each frame session's parent session (the page's own: undefined). */
  private readonly parentOf = new Map<string, string | undefined>();
  /** Sessions on their way out, or the old document's. */
  private readonly goingNow = new Map<string, Going>();
  /**
   * Sessions whose own frame has a cross-document navigation under way, each with the latest one's loader (#627 r4,
   * Fable's B: an earlier navigation's commit never ends a later one's epoch).
   */
  private readonly ownPending = new Map<string, unknown>();
  /** #627 r5: how many of a session's own navigations have started and not committed (an earlier one still on its way). */
  private readonly ownStarts = new Map<string, number>();
  /** #627 r5: the top's epoch is one taken on while the tab loaded (`loadingAtBegin`): only the tab's stop ends it. */
  private loadingEpoch = false;
  /** GHSA-282j: the top's commits so far, for a `top` trip's grace (`detached`). */
  topCommits = 0;
  /** GHSA-282j: the top's commit count a grace last began at in this step, and when (`onTrip`). */
  private graceAt: { commits: number; at: number } | null = null;

  /** GHSA-282j: an agent's or the assistant's step begins: the count of graces starts again. */
  stepBegins(): void {
    this.graceAt = null;
  }

  /**
   * A top navigation's grace begins (its frames' detach, at the top's commit count `commits`). True if another top
   * navigation's began before it in this step, within TOP_CHAIN_MS: `onTrip` trips at once then. The frames of one
   * navigation share its count, so they never count against each other.
   */
  graceBegins(commits: number): boolean {
    const chained = this.graceAt !== null && this.graceAt.commits < commits && Date.now() - this.graceAt.at <= TOP_CHAIN_MS;
    if (!this.graceAt || this.graceAt.commits < commits) this.graceAt = { commits, at: Date.now() };
    return chained;
  }
  /** The page's top frame id (its target id), and its cross-document navigation under way (its latest loader), if any. */
  private top: string | null = null;
  private topPending = false;
  private topLatest: unknown = undefined;

  /** The page's top frame id (the page's own target id). */
  setTop(frameId: string): void {
    this.top = frameId;
  }

  /** Whether it's the page's own top frame. */
  isTop(frameId: unknown): boolean {
    return this.top !== null && frameId === this.top;
  }

  /** Whether a frame session is going: what it sends now fails at once. */
  isGoing(session: string | undefined): boolean {
    return session !== undefined && this.goingNow.has(session);
  }

  /**
   * #627 r4 (Fable's S): a frame's own navigation request (its Document, in its own session, its own frame id) is the
   * navigation, never a send of the document going: asked as ever (a form's POST gets its card). #627 r5 (Fable's B,
   * measured; Opus's S1): only while that navigation alone is what makes it go: pending by its own start, one start
   * not yet committed, nothing above it on its way (no top's or parent frame's navigation), not the old document's, and
   * not an epoch taken on while the tab loaded. Anything else that held the request could detach the session under it,
   * and the detach would send it: dropped as any going send.
   */
  ownNavigation(session: string | undefined, frameId: unknown): boolean {
    if (session === undefined || typeof frameId !== 'string' || this.byFrame.get(frameId) !== session) return false;
    // (`loadingEpoch` is implied by `above()` today: a taken-on epoch keeps the top on its way until the tab stops.)
    return this.goingNow.get(session) === 'pending' && this.ownPending.has(session) && this.ownStarts.get(session) === 1 && !this.above(session) && !this.loadingEpoch;
  }

  /**
   * #627 r4 (Fable's N, M3): the record taken on as the tab is already loading (a lease beginning mid-navigation): the
   * top's navigation may be under way unseen, so every frame is going until the tab stops (fail closed). Returns them: what
   * they hold already fails, as for any that's going.
   */
  loadingAtBegin(): Set<string> {
    // The epoch ends only at the tab's stop (Fable's N, r5): no commit reads the top's loader meanwhile.
    this.topPending = true;
    this.loadingEpoch = true;
    for (const s of this.parentOf.keys()) this.mark(s, 'pending');
    return new Set(this.parentOf.keys());
  }

  /** Whether its epoch is one taken on while the page was on its way. */
  get takenLoading(): boolean {
    return this.loadingEpoch;
  }

  /** Whether a session is going for nothing seen: a navigation was under way as it was taken on, and none has started since. */
  onlyLoading(session: string | undefined): boolean {
    return session !== undefined && this.loadingEpoch && this.topLatest === undefined && this.goingNow.get(session) === 'pending' && !this.ownAbove(session);
  }

  /**
   * A frame in another process attached: `parent` is the session it was announced in. One made under a session that's
   * going is too (its parent's), and one under the page while the top's navigation is under way is the old document's
   * (#627 r3, Opus's B).
   */
  attached(session: string, frameId: string | undefined, parent: string | undefined): void {
    if (frameId) this.byFrame.set(frameId, session);
    this.parentOf.set(session, parent);
    const from = parent === undefined ? (this.topPending ? 'pending' : undefined) : this.goingNow.get(parent);
    if (from) this.goingNow.set(session, from);
  }

  /**
   * A session detached: forgotten. Whether it **trips** (GHSA-282j): its frame was on its way (a navigation started, not
   * committed), whether or not it sent before. The caller stops the action and keeps the tab from being acted in
   * (`tripTab`). `own`: its own navigation, or a frame's above it. `top`: only the page's top is on its way (every link
   * the action follows), or an epoch taken on while the tab loaded: the caller gives it TOP_GRACE_MS to commit (`onTrip`).
   */
  detached(session: string): 'own' | 'top' | false {
    const trips: 'own' | 'top' | false = this.goingNow.get(session) === 'pending' ? (this.ownAbove(session) ? 'own' : 'top') : false;
    for (const [frameId, s] of this.byFrame) if (s === session) this.byFrame.delete(frameId);
    this.parentOf.delete(session);
    this.goingNow.delete(session);
    this.ownPending.delete(session);
    this.ownStarts.delete(session);
    return trips;
  }

  /** #939: every frame session now, with its parent's (the page's own: undefined). */
  sessions(): [string, string | undefined][] {
    return [...this.parentOf];
  }

  /** The debugger let go: every session went with it. */
  clear(): void {
    this.byFrame.clear();
    this.parentOf.clear();
    this.goingNow.clear();
    this.ownPending.clear();
    this.ownStarts.clear();
    this.topPending = false;
    this.topLatest = undefined;
    this.loadingEpoch = false;
  }

  /** The sessions whose held requests fail for this message (each marked going), or null. */
  going(method: string, params: unknown, sessionId: string | undefined): Set<string> | null {
    const p = params as { frameId?: unknown; reason?: unknown; navigationType?: unknown; loaderId?: unknown };
    const crossDocument = p.navigationType !== 'sameDocument' && p.navigationType !== 'historySameDocument';
    // The page's own top starting another document (a reload, leaving): every frame goes with it (#627 r2, Fable's B).
    if (method === 'Page.frameStartedNavigating' && !sessionId && this.top !== null && p.frameId === this.top) {
      if (!crossDocument) return null;
      this.topPending = true;
      this.topLatest = p.loaderId;
      const all = new Set(this.parentOf.keys());
      for (const s of all) this.mark(s, 'pending');
      return all.size ? all : null;
    }
    const session = this.byFrame.get(String(p.frameId));
    if (!session) return null;
    // Removed (or its parent gone): what the parent says. A swap's frame id is the new session's: not this one.
    if (method === 'Page.frameDetached' && p.reason !== 'swap') {
      const sessions = this.withChildren(session);
      for (const s of sessions) this.goingNow.set(s, 'gone');
      return sessions;
    }
    // Starting to navigate itself, said on its own session: it may move into another process (its session then goes).
    if (method === 'Page.frameStartedNavigating' && sessionId === session && crossDocument) {
      this.ownPending.set(session, p.loaderId);
      this.ownStarts.set(session, (this.ownStarts.get(session) ?? 0) + 1);
      const sessions = this.withChildren(session);
      for (const s of sessions) this.mark(s, 'pending');
      return sessions;
    }
    return null;
  }

  /**
   * #627 r3: a cross-document commit (`Page.frameNavigated`). The top's: every session there now is the old document's
   * (the new one's frames attach after it): gone until they detach. A frame's own, in its session: its frames are the
   * old document's (gone); it goes on with its new document, unless something above it is still on its way. #627 r4
   * (Fable's B): the epoch ends only on the commit of the latest navigation started (its loader); an earlier one's
   * commit still makes the old document's sessions gone, and the frame (or the top) stays on its way. Returns the
   * sessions newly gone, for what they hold to fail (Opus's N: a backstop).
   */
  committed(params: unknown, sessionId: string | undefined): Set<string> {
    const frame = (params as { frame?: { id?: unknown; loaderId?: unknown } }).frame;
    const newlyGone = new Set<string>();
    const gone = (s: string) => {
      if (this.goingNow.get(s) !== 'gone') newlyGone.add(s);
      this.goingNow.set(s, 'gone');
    };
    if (!sessionId && this.top !== null && frame?.id === this.top) {
      this.topCommits++;
      for (const s of this.parentOf.keys()) gone(s);
      if (!this.loadingEpoch && (this.topLatest === undefined || frame.loaderId === this.topLatest)) this.topPending = false;
      return newlyGone;
    }
    const session = this.byFrame.get(String(frame?.id));
    if (!session || sessionId !== session) return newlyGone;
    for (const s of this.withChildren(session)) if (s !== session) gone(s);
    const latest = this.ownPending.get(session);
    if (latest !== undefined && frame?.loaderId !== latest) {
      // An earlier one committed: one fewer under way (#627 r5).
      this.ownStarts.set(session, Math.max(0, (this.ownStarts.get(session) ?? 1) - 1));
      return newlyGone;
    }
    this.ownPending.delete(session);
    this.ownStarts.delete(session);
    if (this.goingNow.get(session) === 'pending' && !this.above(session)) this.goingNow.delete(session);
    return newlyGone;
  }

  /**
   * #627 r3: the tab has stopped loading, by the browser's own word, with nothing loading now: no navigation is under
   * way anywhere in it, so one that ended with no commit (a 204, a download, a cancel) is over. Pending ends; gone
   * stays until its session detaches.
   */
  stopped(): void {
    this.topPending = false;
    this.topLatest = undefined;
    this.loadingEpoch = false;
    this.ownPending.clear();
    this.ownStarts.clear();
    for (const [s, why] of this.goingNow) if (why === 'pending') this.goingNow.delete(s);
  }

  /** Marked, never over a mark of the old document's. */
  private mark(session: string, why: Going): void {
    if (this.goingNow.get(session) !== 'gone') this.goingNow.set(session, why);
  }

  /** GHSA-282j: whether this session's own frame, or one between it and the top, is on its way. */
  private ownAbove(session: string): boolean {
    for (let s: string | undefined = session; s !== undefined; s = this.parentOf.get(s)) if (this.ownPending.has(s)) return true;
    return false;
  }

  /** Whether something above this session (the top, or a frame between) is on its way. */
  private above(session: string): boolean {
    if (this.topPending) return true;
    for (let p = this.parentOf.get(session); p !== undefined; p = this.parentOf.get(p)) if (this.ownPending.has(p)) return true;
    return false;
  }

  private withChildren(session: string): Set<string> {
    const sessions = new Set([session]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const [child, parent] of this.parentOf) {
        if (parent !== undefined && sessions.has(parent) && !sessions.has(child)) {
          sessions.add(child);
          grew = true;
        }
      }
    }
    return sessions;
  }
}

const tabs = new WeakMap<WebContents, FrameSessions>();

/** A tab's frames in other processes (one record for its life, across leases). */
export function frameSessionsOf(contents: WebContents): FrameSessions {
  let frames = tabs.get(contents);
  if (!frames) tabs.set(contents, (frames = new FrameSessions()));
  return frames;
}

/**
 * GHSA-282j: how long the page's own top has to commit after a frame's detach before it trips (`detached`: `top`). An
 * ordinary link's took 3 to 11 ms in the container.
 */
export const TOP_GRACE_MS = 100;

/**
 * GHSA-282j: a step has one grace: a later top navigation's detach in the same step, within TOP_CHAIN_MS, trips at once.
 * Counted by the step (`FrameSessions.stepBegins`), so following a link each step never trips.
 */
export const TOP_CHAIN_MS = 5000;

/**
 * A frame's detach that trips (`FrameSessions.detached`): an `own` one at once; a `top` one only if the page's top
 * hasn't committed within TOP_GRACE_MS, or at once if an earlier top navigation's grace already passed in this step.
 * `trip` runs once if it does.
 */
export function onTrip(frames: FrameSessions, how: 'own' | 'top' | false, trip: () => void): void {
  if (how === 'own') return trip();
  if (how !== 'top') return;
  const commits = frames.topCommits;
  // Recorded as it begins, so one inside the first grace counts too.
  if (frames.graceBegins(commits)) return trip();
  setTimeout(() => {
    if (frames.topCommits === commits) trip();
  }, TOP_GRACE_MS).unref?.();
}

/** GHSA-282j: tabs where acting is stopped (`tripTab`), each with its address when it tripped (`siteTripped`). */
const tripped = new Map<WebContents, string>();

/** How long a load you asked for has to start once Chord has called it (`yourLoadStarts`), at most. */
const YOUR_START_MS = 1000;
/** Tabs where Chord is starting a load you asked for, this moment (`yourLoadStarts`). */
const yourStarts = new WeakMap<WebContents, object>();

/**
 * GHSA-282j: Chord calls a load you asked for in this tab right now (`loadURL`, `reload`, `goBack`, `goForward`, after the
 * session's gate), from your paths only: the address bar, Reload, Back and Forward from the toolbar, the keys, the page
 * menu or a mini window, a link you followed in reader view. Never Chord's other loads, or an agent's navigate. The
 * first navigation start that follows spends it, whichever it is; only a main-frame cross-document one with no initiator
 * is yours. Gone after YOUR_START_MS if nothing started.
 */
export function yourLoadStarts(contents: WebContents): void {
  if (typeof contents.once !== 'function') return;
  // Its own token: an earlier one spent late never takes this one away.
  const token = {};
  yourStarts.set(contents, token);
  const spent = () => {
    clearTimeout(timer);
    contents.off('did-start-navigation', spent);
    // After every listener of this start has read it (a tripped tab's does: `tripTab`, whichever was added first), and
    // before anything else runs: never a task in between.
    queueMicrotask(() => {
      if (yourStarts.get(contents) === token) yourStarts.delete(contents);
    });
  };
  contents.once('did-start-navigation', spent);
  const timer = setTimeout(spent, YOUR_START_MS);
  timer.unref?.();
}

/** Whether the main-frame navigation starting now, with no initiator, is one you asked for: asked as it starts (`did-start-navigation`). */
export const yourLoadStarting = (contents: WebContents): boolean => yourStarts.has(contents);

/**
 * The tab tripped: acting refused until its main frame commits a load you asked for (`yourLoadStarts`), or it closes.
 * The page's own loads never clear it.
 */
export function tripTab(contents: WebContents): void {
  if (tripped.has(contents)) return;
  tripped.set(contents, typeof contents.getURL === 'function' ? contents.getURL() : '');
  if (typeof contents.on !== 'function') return;
  let yours = false;
  const started = (details: { isMainFrame?: boolean; isSameDocument?: boolean; initiator?: unknown }) => {
    if (details?.isMainFrame && !details.isSameDocument) yours = !details.initiator && yourStarts.has(contents);
  };
  const off = () => {
    tripped.delete(contents);
    contents.off('did-start-navigation', started);
    contents.off('did-navigate', committed);
  };
  const committed = () => {
    if (yours) off();
  };
  contents.on('did-start-navigation', started);
  contents.on('did-navigate', committed);
  contents.once?.('destroyed', off);
}

/** Whether acting in this tab is refused for now (`tripTab`). */
export function tabTripped(contents: object): boolean {
  return tripped.has(contents as WebContents);
}

/** Whether a tripped tab (still open) was on `url`'s site when it tripped (`siteOf`: the caller's site rule). */
export function siteTripped(url: string, siteOf: (url: string) => string | null): boolean {
  const site = siteOf(url);
  if (!site) return false;
  for (const at of tripped.values()) if (at && siteOf(at) === site) return true;
  return false;
}
