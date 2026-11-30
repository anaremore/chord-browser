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

  /** A frame in another process attached: `parent` is the session it was announced in. */
  attached(session: string, frameId: string | undefined, parent: string | undefined): void {
    if (frameId) this.byFrame.set(frameId, session);
    this.parentOf.set(session, parent);
  }

  /** A session detached: forgotten. */
  detached(session: string): void {
    for (const [frameId, s] of this.byFrame) if (s === session) this.byFrame.delete(frameId);
    this.parentOf.delete(session);
  }

  /** The debugger let go: every session went with it. */
  clear(): void {
    this.byFrame.clear();
    this.parentOf.clear();
  }

  /** The sessions whose held requests fail for this message, or null. */
  going(method: string, params: unknown, sessionId: string | undefined): Set<string> | null {
    const p = params as { frameId?: unknown; reason?: unknown };
    const session = this.byFrame.get(String(p.frameId));
    if (!session) return null;
    // Removed (or its parent gone): what the parent says. A swap's frame id is the new session's: not this one.
    if (method === 'Page.frameDetached' && p.reason !== 'swap') return this.withChildren(session);
    // Starting to navigate itself, said on its own session: it may move into another process (its session then goes).
    if (method === 'Page.frameStartedNavigating' && sessionId === session) return this.withChildren(session);
    return null;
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
