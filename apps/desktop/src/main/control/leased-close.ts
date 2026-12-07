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
import { randomBytes } from 'node:crypto';
import { app, webContents as allContents, webFrameMain, type WebContents } from 'electron';
import { sendsGoing, sendsGone, sendsQuiet, sendsServe, sendsServed, sendsSettled } from './sends';
import { QUIT_LIMIT_MS } from '../quit';
import { userTabClosing, userTabHeld, type UserTabClosing } from './user-watch';

/** How long a going page's close takes at most, from its start, before its processes are killed anyway. */
export const CLOSE_MS = 2500;
/** At quit, the part's own cap: under quit's limit for all the parts, so its kill comes before the parts stop being waited for. */
export const QUIT_CLOSE_MS = QUIT_LIMIT_MS - 300;
/** No new pause for this long: what an old document sent as it went has reached main. */
const QUIET_MS = 50;
/** How long killed processes are waited out, and how often checked. */
const GONE_MS = 1000;
const GONE_TICK_MS = 10;
/** How long the closed page's own end is waited for before its lease is let go of anyway. */
const DESTROYED_MS = 1000;
/** How often a step's commit is looked for. */
const STEP_TICK_MS = 5;

/** For tests only: how each close ended (graceful: every frame and the top let go of by main's own pages), newest last. */
const outcomes: { graceful: boolean; killed: number }[] = [];
export function leasedClosesForTests(): { graceful: boolean; killed: number }[] {
  return outcomes.slice();
}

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

/** A frame's commit and the like, as the steps wait on them: true once `done`, false at `until` or once it `failed`. */
async function until(done: () => boolean, deadline: number, failed: () => boolean): Promise<boolean> {
  while (!done()) {
    if (failed() || performance.now() >= deadline) return false;
    await new Promise((resume) => setTimeout(resume, STEP_TICK_MS));
  }
  return !failed();
}

/** A frame's own address and origin, from the browser's record of it (never the page's word), or null. */
async function frameOf(closing: UserTabClosing, session: string): Promise<{ url: string; origin: string } | null> {
  const tree = (await closing.send('Page.getFrameTree', {}, session).catch(() => null)) as { frameTree?: { frame?: { url?: unknown; securityOrigin?: unknown } } } | null;
  const frame = tree?.frameTree?.frame;
  return typeof frame?.url === 'string' && typeof frame.securityOrigin === 'string' ? { url: frame.url, origin: frame.securityOrigin } : null;
}

/** A navigation main sends: false if it was refused or failed (CDP's errorText), or the command didn't answer. */
async function navigated(closing: UserTabClosing, url: string, session?: string): Promise<boolean> {
  const answer = (await closing.send('Page.navigate', { url }, session).catch(() => null)) as { errorText?: unknown } | null;
  return answer !== null && !answer.errorText;
}

/** A web origin, or null for an opaque one (a sandboxed frame's, a data: one's). */
const webOrigin = (origin: string): string | null => (/^https?:\/\/[^/]+$/i.test(origin) ? origin : null);

/**
 * Where main sends a frame: an empty page of its own (its origin and path, and an address no one can guess), answered
 * by main. A frame of no web origin (sandboxed, opaque): its nearest ancestor's with one. Null when none can be had.
 */
async function emptyPageFor(contents: WebContents, closing: UserTabClosing, session: string, parentOf: Map<string, string | undefined>): Promise<string | null> {
  const token = `chord-gone=${randomBytes(12).toString('hex')}`;
  const own = await frameOf(closing, session);
  if (!own) return null;
  const origin = webOrigin(own.origin);
  if (origin && /^https?:/i.test(own.url)) return `${origin}${new URL(own.url).pathname}?${token}`;
  for (let up = parentOf.get(session); ; up = parentOf.get(up)) {
    if (up === undefined) {
      let top: string | null;
      try {
        top = webOrigin(contents.mainFrame.origin);
      } catch {
        top = null;
      }
      return top ? `${top}/?${token}` : null;
    }
    const theirs = await frameOf(closing, up);
    const at = theirs ? webOrigin(theirs.origin) : null;
    if (at) return `${at}/?${token}`;
  }
}

/**
 * The graceful part: each of the page's frames in other processes, deepest first, sent to main's own empty page on its
 * own session (same site, same process: its old document unloads under the page's hold); a quiet moment after each
 * level; then the top to about:blank, and quiet. True only if every frame committed main's own page, the top
 * committed, and nothing went that main didn't send away (`failed`).
 */
async function letGoOfFrames(contents: WebContents, closing: UserTabClosing, deadline: number, failed: () => boolean, sent: Set<string>, commits: Map<string | undefined, string>): Promise<boolean> {
  const frames = closing.frames();
  const parentOf = new Map(frames);
  const depth = (session: string) => {
    let d = 0;
    for (let up = parentOf.get(session); up !== undefined; up = parentOf.get(up)) d++;
    return d;
  };
  for (let level = Math.max(-1, ...frames.map(([s]) => depth(s))); level >= 0; level--) {
    const these = frames.filter(([s]) => depth(s) === level).map(([s]) => s);
    const to = new Map<string, string>();
    for (const session of these) {
      const url = await emptyPageFor(contents, closing, session, parentOf);
      if (!url || failed()) return false;
      to.set(session, url);
    }
    for (const [session, url] of to) {
      sendsServe(closing.host, session, url);
      sent.add(session);
    }
    if (!(await Promise.all([...to].map(([session, url]) => navigated(closing, url, session)))).every(Boolean)) return false;
    // Each committed main's own page (it answered it), at its own address.
    if (!(await until(() => [...to].every(([session, url]) => commits.get(session) === url && sendsServed(closing.host, session)), deadline, failed))) return false;
    // What their old documents sent as they went reaches main a moment after.
    if (!(await sendsQuiet(closing.host, QUIET_MS, deadline)) || failed()) return false;
  }
  if (!(await navigated(closing, 'about:blank'))) return false;
  if (!(await until(() => commits.get(undefined) === 'about:blank', deadline, failed))) return false;
  return (await sendsQuiet(closing.host, QUIET_MS, deadline)) && !failed();
}

/**
 * The page closed by main, as the rule says (above). A page no lease holds is closed as ever. Its close under way:
 * the same one. Resolves once it's gone.
 */
export function closeLeasedPage(contents: WebContents, cap = CLOSE_MS): Promise<void> {
  const already = goingPages.get(contents);
  if (already) return already.done;
  if (contents.isDestroyed()) return Promise.resolve();
  const closing = userTabClosing(contents);
  if (!closing || !sendsGoing(closing.host, closing.pageSession, closing.sessions)) {
    closing?.unpin();
    contents.close();
    return destroyed(contents);
  }
  const start = performance.now();
  const until = start + cap;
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
  // What the steps wait on: each session's commits (the page's own: undefined), and anything main didn't do.
  const commits = new Map<string | undefined, string>();
  const sent = new Set<string>();
  const startFrames = new Set(closing.frames().map(([session]) => session));
  let failed = false;
  let stepping = true;
  const host = closing.host;
  const onMessage = (_e: unknown, method: string, params: unknown, on?: string) => {
    // Only the page's own (a window of a group: on its acted tab's debugger, its top on its own session).
    if (!closing.pageSession(on)) return;
    const sessionId = on === closing.top ? undefined : on;
    const p = params as { frame?: { url?: unknown; parentId?: unknown }; sessionId?: unknown };
    if (method === 'Page.frameNavigated' && typeof p.frame?.url === 'string') {
      // A frame session's own frame (its root), or the page's top.
      if (sessionId || p.frame.parentId === undefined) commits.set(sessionId || undefined, p.frame.url);
    }
    // A frame of the page that left while main was sending them away, not by main's doing: fail closed.
    if (method === 'Target.detachedFromTarget' && stepping && typeof p.sessionId === 'string' && startFrames.has(p.sessionId) && !sent.has(p.sessionId)) failed = true;
  };
  const onGone = () => void (failed = true);
  host.debugger.on('message', onMessage);
  contents.on('render-process-gone', onGone);
  // Its beforeunload asks no one: it goes (the leave guard passes over a going page too).
  const letGo = (event: Electron.Event) => event.preventDefault();
  contents.prependListener('will-prevent-unload', letGo);
  going.done = (async () => {
    let graceful = false;
    let killed: number[] = [];
    try {
      graceful = await letGoOfFrames(contents, closing, until, () => failed, sent, commits).catch(() => false);
      stepping = false;
      await sendsSettled(host, graceful ? Math.max(until, performance.now() + QUIET_MS) : until);
      if (!graceful) {
        recordFrames(contents, going.processes);
        killed = contents.isDestroyed() ? [] : kill(going);
        if (killed.length) await goneAll(killed);
        // Fetch still on: what was on its way as they went fails too.
        await sendsQuiet(host, QUIET_MS, Math.max(until, performance.now() + QUIET_MS));
      }
    } finally {
      outcomes.push({ graceful, killed: killed.length });
      if (outcomes.length > 20) outcomes.shift();
      if (!host.isDestroyed()) host.debugger.off('message', onMessage);
      if (!contents.isDestroyed()) {
        contents.off('render-process-gone', onGone);
        contents.off('will-prevent-unload', letGo);
      }
      if (!contents.isDestroyed()) {
        contents.off('did-frame-navigate', onNavigate);
        contents.close();
      }
      await destroyed(contents);
      goingPages.delete(contents);
      sendsGone(host, closing.pageSession);
      closing.unpin();
    }
  })();
  return going.done;
}

/**
 * Quit's part (quit.ts, listed first): every page held now is closed as above, each within `cap`. Called before any
 * other part's end, so each lease is pinned before the assistant's own quit could end it. At the cap, any still going
 * have their processes ended there and then, as quit stops waiting for its parts.
 */
export async function closeLeasedPagesAtQuit(cap = QUIT_CLOSE_MS): Promise<void> {
  const pages = allContents.getAllWebContents().filter((c) => !c.isDestroyed() && (goingPages.has(c) || userTabHeld(c)));
  if (pages.length === 0) return;
  const closes = Promise.all(pages.map((c) => closeLeasedPage(c, cap)));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const capped = await Promise.race([closes.then(() => false), new Promise<boolean>((done) => (timer = setTimeout(() => done(true), cap)))]);
  clearTimeout(timer);
  if (!capped) return;
  for (const c of pages) {
    const going = goingPages.get(c);
    if (going && !c.isDestroyed()) {
      recordFrames(c, going.processes);
      kill(going);
    }
  }
}
