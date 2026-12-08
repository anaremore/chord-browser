/**
 * #633: what a page of the assistant's lease sends as it goes is held, however it closes (its opener's close() from another
 * process, or a frame's top.close(), run no beforeunload). Fetch's pause of such a send reaches main a moment after it's
 * made, so the page's close waits for it, before the page and its debugger are gone.
 *
 * So while a lease holds a page (the tab acted in, or a window of its group), each of its frames is told (`chord:unloadHeld`,
 * preload/unload-wait.ts). Such a frame, once its page has run its own listeners for the last event it gets as it goes
 * (unload where the page's policy lets it run; else, as on Electron 46's websites, a visible page's visibilitychange),
 * asks main once (`page:unloading`, synchronously) and waits on the answer. Main answers once Fetch has paused nothing
 * more for that page's lease for QUIET_MS, and after CAP_MS at most. Then what the page sent is held, and fails as its close comes (the lease's
 * and the group's own close paths). Outside a lease no frame is told, and none asks: nothing waits.
 *
 * Limits: the wait is bounded, so in some cases what a page sends as it closes may still reach the network; and a page
 * with no unload that's already hidden as it closes gets no event after its pagehide, so it doesn't wait (the stated
 * limits in docs/decisions/S18-agent-mcp.md).
 */
import { webFrameMain, type WebContents } from 'electron';

/** How long Fetch must have paused nothing for the page's lease before its unload goes on. */
export const QUIET_MS = 20;
/** How long a page's unload waits at most. */
export const CAP_MS = 200;
/** How often the quiet is checked while a page waits. */
const TICK_MS = 5;

/** The channel main tells a frame on whether its page is held, and the one a frame asks on (preload/unload-wait.ts' too). */
const UNLOAD_HELD = 'chord:unloadHeld';
export const UNLOADING = 'page:unloading';

/** A lease's debugger, followed for Fetch's pauses (any of its sessions: its frames' and its group's). */
interface Owner {
  lastPause: number;
  users: number;
  onMessage: (event: unknown, method: string) => void;
}
const owners = new Map<WebContents, Owner>();

/** A page held: by which leases (their tabs), and its own listeners. */
interface Held {
  by: Map<WebContents, number>;
  onAsk: (event: Electron.IpcMainEvent) => void;
  onNavigate: (event: unknown, url: string, code: number, status: string, isMain: boolean, processId: number, routingId: number) => void;
}
const held = new Map<WebContents, Held>();

function tell(page: WebContents, up: boolean): void {
  if (page.isDestroyed()) return;
  let frames: Electron.WebFrameMain[];
  try {
    frames = page.mainFrame?.framesInSubtree ?? [];
  } catch {
    return;
  }
  for (const frame of frames) {
    try {
      frame.send(UNLOAD_HELD, up);
    } catch {
      // A frame going meanwhile.
    }
  }
}

function follow(owner: WebContents): void {
  const known = owners.get(owner);
  if (known) return void known.users++;
  const entry: Owner = {
    lastPause: 0,
    users: 1,
    onMessage: (_event, method) => {
      if (method === 'Fetch.requestPaused') entry.lastPause = Date.now();
    },
  };
  owners.set(owner, entry);
  if (!owner.isDestroyed()) owner.debugger?.on('message', entry.onMessage);
}

function unfollow(owner: WebContents): void {
  const entry = owners.get(owner);
  if (!entry || --entry.users > 0) return;
  owners.delete(owner);
  if (!owner.isDestroyed()) owner.debugger?.off('message', entry.onMessage);
}

/** When the last pause was among the leases that hold this page (0: none, or none held it). */
function lastPause(page: WebContents): number {
  const entry = held.get(page);
  if (!entry) return 0;
  let last = 0;
  for (const owner of entry.by.keys()) last = Math.max(last, owners.get(owner)?.lastPause ?? 0);
  return last;
}

/** Answered once Fetch has been quiet for QUIET_MS (from the ask on), or at CAP_MS; at once for a page no lease holds. */
function answer(page: WebContents, event: Electron.IpcMainEvent): void {
  const start = Date.now();
  const check = () => {
    const now = Date.now();
    const still = held.has(page) && !page.isDestroyed();
    if (!still || now - start >= CAP_MS || now - Math.max(start, lastPause(page)) >= QUIET_MS) {
      event.returnValue = true;
      return;
    }
    setTimeout(check, TICK_MS);
  };
  if (!held.has(page)) {
    event.returnValue = true;
    return;
  }
  setTimeout(check, TICK_MS);
}

/** A lease (its tab, `owner`) holds `page` (that tab, or a window of its group): its frames wait as it unloads. */
export function holdUnloads(page: WebContents, owner: WebContents): void {
  if (page.isDestroyed()) return;
  const entry = held.get(page);
  if (entry) {
    if (!entry.by.has(owner)) follow(owner);
    entry.by.set(owner, (entry.by.get(owner) ?? 0) + 1);
    return;
  }
  follow(owner);
  const made: Held = {
    by: new Map([[owner, 1]]),
    onAsk: (event) => answer(page, event),
    // A document that came after it was told (a frame's, or the page's own next one): told too.
    onNavigate: (_event, _url, _code, _status, _isMain, processId, routingId) => {
      try {
        webFrameMain.fromId(processId, routingId)?.send(UNLOAD_HELD, true);
      } catch {
        // Gone meanwhile.
      }
    },
  };
  held.set(page, made);
  // A stand-in page (units) may have neither: nothing then waits.
  page.ipc?.on(UNLOADING, made.onAsk);
  page.on?.('did-frame-navigate', made.onNavigate);
  tell(page, true);
}

/** That lease lets go of `page`: once none holds it, its frames are told so, and none waits. */
export function releaseUnloads(page: WebContents, owner: WebContents): void {
  const entry = held.get(page);
  const count = entry?.by.get(owner);
  if (!entry || !count) return;
  if (count > 1) return void entry.by.set(owner, count - 1);
  entry.by.delete(owner);
  unfollow(owner);
  if (entry.by.size) return;
  held.delete(page);
  if (page.isDestroyed()) return;
  page.ipc?.off(UNLOADING, entry.onAsk);
  page.off?.('did-frame-navigate', entry.onNavigate);
  tell(page, false);
}

/** For tests: the pages held now. */
export const unloadsHeldForTests = (): number => held.size;
