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
 * Going (#627 r2, both reviewers' B, measured): from its navigation's start until its session detaches, a frame's new
 * request is failed at once (sends.ts), never carded and then sent at its commit: the frame's own navigation (cross-
 * document), and the page's own (its top reloading or leaving, which takes every frame with it: Fable's B). A
 * navigation that ends with the session still there (a commit into the same process, or none: a 204) ends it.
 *
 * Not held (measured, #627 r1): what a frame sends at its last moment, after nothing could fail it: a keepalive request
 * just before it asks its page to remove it, a beacon from its `pagehide` as it goes. Its pause comes after its session
 * has detached, or never. The same class as a page closing itself (#624).
 */
import type { WebContents } from 'electron';

export class FrameSessions {
  /** Each out-of-process frame's session, by its frame id (its target id). */
  private readonly byFrame = new Map<string, string>();
  /** Each frame session's parent session (the page's own: undefined). */
  private readonly parentOf = new Map<string, string | undefined>();
  /** #627 r2: sessions whose frame is on its way out (a navigation started), each with what started it. */
  private readonly goingNow = new Map<string, 'own' | 'top'>();
  /** #627 r2: the page's top frame id (its target id), and whether its navigation under way has committed. */
  private top: string | null = null;
  private topCommitted = false;

  /** The page's top frame id (the page's own target id). */
  setTop(frameId: string): void {
    this.top = frameId;
  }

  /** Whether a frame session is going: what it sends now fails at once. */
  isGoing(session: string | undefined): boolean {
    return session !== undefined && this.goingNow.has(session);
  }

  /** A frame in another process attached: `parent` is the session it was announced in. */
  attached(session: string, frameId: string | undefined, parent: string | undefined): void {
    if (frameId) this.byFrame.set(frameId, session);
    this.parentOf.set(session, parent);
  }

  /** A session detached: forgotten. */
  detached(session: string): void {
    for (const [frameId, s] of this.byFrame) if (s === session) this.byFrame.delete(frameId);
    this.parentOf.delete(session);
    this.goingNow.delete(session);
  }

  /** The debugger let go: every session went with it. */
  clear(): void {
    this.byFrame.clear();
    this.parentOf.clear();
    this.goingNow.clear();
  }

  /** The sessions whose held requests fail for this message (each marked going), or null. */
  going(method: string, params: unknown, sessionId: string | undefined): Set<string> | null {
    const p = params as { frameId?: unknown; reason?: unknown; navigationType?: unknown };
    const crossDocument = p.navigationType !== 'sameDocument' && p.navigationType !== 'historySameDocument';
    // The page's own top starting another document (a reload, leaving): every frame goes with it (#627 r2, Fable's B).
    if (method === 'Page.frameStartedNavigating' && !sessionId && this.top !== null && p.frameId === this.top && crossDocument) {
      this.topCommitted = false;
      const all = new Set(this.parentOf.keys());
      for (const s of all) if (!this.goingNow.has(s)) this.goingNow.set(s, 'top');
      return all.size ? all : null;
    }
    const session = this.byFrame.get(String(p.frameId));
    if (!session) return null;
    let sessions: Set<string> | null = null;
    // Removed (or its parent gone): what the parent says. A swap's frame id is the new session's: not this one.
    if (method === 'Page.frameDetached' && p.reason !== 'swap') sessions = this.withChildren(session);
    // Starting to navigate itself, said on its own session: it may move into another process (its session then goes).
    if (method === 'Page.frameStartedNavigating' && sessionId === session && crossDocument) sessions = this.withChildren(session);
    if (sessions) for (const s of sessions) this.goingNow.set(s, 'own');
    return sessions;
  }

  /**
   * #627 r2: a navigation ended with its frame's session still there: a commit into the same process (its new document's
   * sends are asked as ever), or none (a 204, a cancel). The top's commit leaves its frames going until they detach.
   */
  settled(method: string, params: unknown, sessionId: string | undefined): void {
    const p = params as { frameId?: unknown; frame?: { id?: unknown } };
    const frameId = method === 'Page.frameNavigated' ? p.frame?.id : p.frameId;
    if (!sessionId && this.top !== null && frameId === this.top) {
      if (method === 'Page.frameNavigated') return void (this.topCommitted = true);
      if (method === 'Page.frameStoppedLoading' && !this.topCommitted) for (const [s, why] of this.goingNow) if (why === 'top') this.goingNow.delete(s);
      return;
    }
    const session = this.byFrame.get(String(frameId));
    if (!session || sessionId !== session || this.goingNow.get(session) !== 'own') return;
    if (method === 'Page.frameNavigated' || method === 'Page.frameStoppedLoading') this.goingNow.delete(session);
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
