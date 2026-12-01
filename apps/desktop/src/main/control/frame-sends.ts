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
 * Fails closed, stated (#627 r4, Fable's N): a tab that never stops loading (a stream that never ends) keeps a frame
 * whose navigation never committed going until it detaches or the tab stops; and a tab taken on while it's loading
 * (`loadingAtBegin`) has every frame going until it stops.
 *
 * Not held (measured, #627 r1): what a frame sends at its last moment, after nothing could fail it: a keepalive request
 * just before it asks its page to remove it, a beacon from its `pagehide` as it goes. Its pause comes after its session
 * has detached, or never. The same class as a page closing itself (#624).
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
  /** The page's top frame id (its target id), and its cross-document navigation under way (its latest loader), if any. */
  private top: string | null = null;
  private topPending = false;
  private topLatest: unknown = undefined;

  /** The page's top frame id (the page's own target id). */
  setTop(frameId: string): void {
    this.top = frameId;
  }

  /** Whether a frame session is going: what it sends now fails at once. */
  isGoing(session: string | undefined): boolean {
    return session !== undefined && this.goingNow.has(session);
  }

  /**
   * #627 r4 (Fable's S): a frame's own navigation request (its Document, in its own session) is the navigation, never a
   * send of the document going: asked as ever (a form's POST gets its card). Held, it can't commit, so nothing detaches
   * the session under it.
   */
  ownNavigation(session: string | undefined, frameId: unknown): boolean {
    return session !== undefined && typeof frameId === 'string' && this.byFrame.get(frameId) === session;
  }

  /**
   * #627 r4 (Fable's N, M3): the record taken on as the tab is already loading (a lease beginning mid-navigation): the
   * top's navigation may be under way unseen, so every frame is going until the tab stops (fail closed).
   */
  loadingAtBegin(): void {
    this.topPending = true;
    this.topLatest = undefined;
    for (const s of this.parentOf.keys()) this.mark(s, 'pending');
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

  /** A session detached: forgotten. */
  detached(session: string): void {
    for (const [frameId, s] of this.byFrame) if (s === session) this.byFrame.delete(frameId);
    this.parentOf.delete(session);
    this.goingNow.delete(session);
    this.ownPending.delete(session);
  }

  /** The debugger let go: every session went with it. */
  clear(): void {
    this.byFrame.clear();
    this.parentOf.clear();
    this.goingNow.clear();
    this.ownPending.clear();
    this.topPending = false;
    this.topLatest = undefined;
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
      for (const s of this.parentOf.keys()) gone(s);
      if (this.topLatest === undefined || frame.loaderId === this.topLatest) this.topPending = false;
      return newlyGone;
    }
    const session = this.byFrame.get(String(frame?.id));
    if (!session || sessionId !== session) return newlyGone;
    for (const s of this.withChildren(session)) if (s !== session) gone(s);
    const latest = this.ownPending.get(session);
    if (latest !== undefined && frame?.loaderId !== latest) return newlyGone;
    this.ownPending.delete(session);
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
    this.ownPending.clear();
    for (const [s, why] of this.goingNow) if (why === 'pending') this.goingNow.delete(s);
  }

  /** Marked, never over a mark of the old document's. */
  private mark(session: string, why: Going): void {
    if (this.goingNow.get(session) !== 'gone') this.goingNow.set(session, why);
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
