/**
 * #939: a page whose sends the assistant's lease holds (control/user-watch.ts' userTabHeld) is closed by main, never by
 * a plain close: a plain close runs the page's unload as its renderer goes, with what that sends past the lease's hold.
 *
 * The rule: such a page is never destroyed with a document in it that could still send unheld. Every close of one comes
 * here (tabs.ts' destroy, and the rest through it):
 *
 * 1. **Going.** Its lease is pinned (nothing ends it until the page is gone), every pause from its sessions fails as it
 *    comes (sends.ts' sendsGoing), loads stop, and every renderer process it has, or comes to have, is recorded.
 * 2. **Ended.** Its answers all in, none new meanwhile (sendsSettled); then its processes are killed, so no script of it
 *    runs again; they're waited out; a quiet moment with Fetch still on fails what was on its way; then it's closed.
 *
 * Only processes every page of which is going are killed (a tab you haven't handed over is never taken down with it):
 * a process shared with one is left, and the page is closed after its answers (the Limits in docs). Each pid is checked
 * before it's killed: a real one, not Chord's own, still one of Chord's renderers.
 */
import { app, webContents as allContents, webFrameMain, type WebContents } from 'electron';
import { sendsGoing, sendsQuiet, sendsSettled } from './sends';
import { userTabClosing } from './user-watch';

/** How long a going page's close takes at most, from its start, before its processes are killed anyway. */
export const CLOSE_MS = 2500;
/** No new pause for this long: what an old document sent as it went has reached main. */
const QUIET_MS = 50;
/** How long killed processes are waited out, and how often checked. */
const GONE_MS = 1000;
const GONE_TICK_MS = 10;
/** How long the closed page's own end is waited for before its lease is let go of anyway. */
const DESTROYED_MS = 1000;

/** A page going: its close under way, and its renderer processes (Chromium's id → the OS's). */
interface Going {
  done: Promise<void>;
  processes: Map<number, number>;
}
const goingPages = new Map<WebContents, Going>();

/** Whether main is closing this page now (#939). */
export function pageGoing(contents: object): boolean {
  return goingPages.has(contents as WebContents);
}

/** Its frames' processes now, into `into` (Chromium's id → the OS's). A frame going meanwhile is passed over. */
function recordFrames(contents: WebContents, into: Map<number, number>): void {
  let frames: Electron.WebFrameMain[];
  try {
    frames = contents.mainFrame?.framesInSubtree ?? [];
  } catch {
    return;
  }
  for (const frame of frames) {
    try {
      into.set(frame.processId, frame.osProcessId);
    } catch {
      // Gone meanwhile.
    }
  }
}

/** Chromium ids of the renderer processes something not going uses: every other page's frames, the running service workers. */
function inUseElsewhere(): Set<number> {
  const ids = new Set<number>();
  for (const other of allContents.getAllWebContents()) {
    if (other.isDestroyed() || goingPages.has(other)) continue;
    const theirs = new Map<number, number>();
    recordFrames(other, theirs);
    for (const id of theirs.keys()) ids.add(id);
    try {
      for (const worker of Object.values(other.session.serviceWorkers.getAllRunning())) ids.add(worker.renderProcessId);
    } catch {
      // No session to read.
    }
  }
  return ids;
}

/** A pid that can be killed: a real one, not Chord's own, and one of Chord's renderers now. */
function killable(pid: number, renderers: Set<number>): boolean {
  return Number.isInteger(pid) && pid > 0 && pid !== process.pid && renderers.has(pid);
}

/** Chord's renderer processes now (the OS's ids). */
function renderersNow(): Set<number> {
  return new Set(
    app
      .getAppMetrics()
      .filter((m) => m.type === 'Tab')
      .map((m) => m.pid),
  );
}

/**
 * Its processes killed, those every page of which is going (pids checked); the pids killed. Empty when one is shared
 * with a page that isn't going, or none can be: then nothing is killed.
 */
function kill(going: Going): number[] {
  const shared = inUseElsewhere();
  if ([...going.processes.keys()].some((id) => shared.has(id))) return [];
  const renderers = renderersNow();
  const pids = [...new Set(going.processes.values())].filter((pid) => killable(pid, renderers));
  const killed: number[] = [];
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGKILL');
      killed.push(pid);
    } catch {
      // Gone already.
    }
  }
  return killed;
}

/** Killed processes waited out (gone from Chord's metrics), up to GONE_MS. */
async function goneAll(pids: number[]): Promise<void> {
  const until = performance.now() + GONE_MS;
  while (performance.now() < until) {
    const now = renderersNow();
    if (!pids.some((pid) => now.has(pid))) return;
    await new Promise((done) => setTimeout(done, GONE_TICK_MS));
  }
}

/** The page's own end, up to DESTROYED_MS. */
function destroyed(contents: WebContents): Promise<void> {
  if (contents.isDestroyed()) return Promise.resolve();
  return new Promise<void>((done) => {
    const timer = setTimeout(done, DESTROYED_MS);
    contents.once('destroyed', () => {
      clearTimeout(timer);
      done();
    });
  });
}

/**
 * The page closed by main, as the rule says (above). A page no lease holds is closed as ever. Its close under way:
 * the same one. Resolves once it's gone.
 */
export function closeLeasedPage(contents: WebContents): Promise<void> {
  const already = goingPages.get(contents);
  if (already) return already.done;
  if (contents.isDestroyed()) return Promise.resolve();
  const closing = userTabClosing(contents);
  if (!closing || !sendsGoing(contents, closing.pageSession)) {
    closing?.unpin();
    contents.close();
    return destroyed(contents);
  }
  const start = performance.now();
  const until = start + CLOSE_MS;
  const going: Going = { done: Promise.resolve(), processes: new Map() };
  goingPages.set(contents, going);
  recordFrames(contents, going.processes);
  // Every process a frame of it comes to have, too (one it moves to keeps its old document going in the old one).
  const onNavigate = (_e: unknown, _url: string, _code: number, _status: string, _main: boolean, processId: number, routingId: number) => {
    try {
      const frame = webFrameMain.fromId(processId, routingId);
      if (frame) going.processes.set(frame.processId, frame.osProcessId);
    } catch {
      // Gone meanwhile.
    }
  };
  contents.on('did-frame-navigate', onNavigate);
  try {
    contents.stop();
  } catch {
    // Going already.
  }
  going.done = (async () => {
    try {
      await sendsSettled(contents, until);
      recordFrames(contents, going.processes);
      const killed = contents.isDestroyed() ? [] : kill(going);
      if (killed.length) await goneAll(killed);
      // Fetch still on: what was on its way as they went fails too.
      await sendsQuiet(contents, QUIET_MS, Math.max(until, performance.now() + QUIET_MS));
    } finally {
      if (!contents.isDestroyed()) {
        contents.off('did-frame-navigate', onNavigate);
        contents.close();
      }
      await destroyed(contents);
      goingPages.delete(contents);
      closing.unpin();
    }
  })();
  return going.done;
}
