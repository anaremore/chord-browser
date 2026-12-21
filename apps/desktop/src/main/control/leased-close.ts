/**
 * #939: a page whose sends the assistant's lease holds (control/user-watch.ts' userTabHeld), or an agent's tab whose
 * hold is on (#959: agents/pickers.ts' agentTabHeld), is closed by main, never by a plain close: a plain close runs the
 * page's unload as its renderer goes, with what that sends past the hold.
 *
 * The rule: such a page is never destroyed with a document in it that could still send unheld. Every close of one comes
 * here (tabs.ts' destroy, and the rest through it):
 *
 * 1. **Going.** Its lease is pinned (nothing ends it until the page is gone), every pause from its sessions fails as it
 *    comes (sends.ts' sendsGoing), loads stop, and every renderer process it has, or comes to have, is recorded.
 * 2. **Ended.** Its answers all in, none new meanwhile (sendsSettled); then its processes are killed, so no script of it
 *    runs again; they're waited out; a quiet moment with Fetch still on fails what was on its way; then it's closed.
 *
 * A process something that isn't going uses is never killed (a tab you haven't handed over is never taken down with it;
 * the Limits in docs). Each pid is checked before it's killed: a real one, not Chord's own, still the same one of
 * Chord's renderers.
 */
import { randomBytes } from 'node:crypto';
import { app, webContents as allContents, webFrameMain, type WebContents } from 'electron';
import { sendsGoing, sendsGone, sendsQuiet, sendsServe, sendsServed, sendsSettled } from './sends';
import { QUIT_LIMIT_MS } from '../quit';
import { reachSiteOf } from './reach';
import { userTabClosing, userTabClosingPlainly, userTabHeld, type UserTabClosing } from './user-watch';
import { agentTabClosing, agentTabHeld } from '../agents/pickers';

/** #959: a page held now, a tab of yours the assistant acts in or an agent's tab, whose close is main's. */
function heldNow(contents: WebContents): boolean {
  return userTabHeld(contents) || agentTabHeld(contents);
}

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

/** One of a going page's renderer processes: the OS's id, when Chord's metrics say it began (a reused id is another), and its frames' sites. */
interface Process {
  pid: number;
  created: number | undefined;
  sites: Set<string>;
}

/** A page going: its close under way, the tab whose hold holds it, its renderer processes (by Chromium's id), and whether main's own navigation is under way in it. */
interface Going {
  done: Promise<void>;
  host: WebContents;
  session: Electron.Session | null;
  processes: Map<number, Process>;
  navigating: number;
  /** Main's steps under way: none once one failed or they're over (its beforeunload is passed over only meanwhile). */
  stepping: boolean;
  /** Resolved once main's steps are over: let go of gently, or killed and gone (#965). */
  stepped: Promise<void>;
  steppedNow: () => void;
  /** Killed so far, by a foreign detach or its own end. */
  killed: number;
  /** The sites of the shared workers running now, as last read. */
  sharedWorkers: Set<string>;
  /** Its close's own last step: its window may go now. */
  closingNow: boolean;
}
const goingPages = new Map<WebContents, Going>();
/**
 * Tabs closing plainly (not held themselves) that wait for the windows of their group closing through them: going too
 * (nothing opens, asks or downloads from them), though their processes are theirs till their own close.
 */
const waitingHosts = new WeakSet<WebContents>();
/** Each host's plain close under way, from its wait to its end: asked again meanwhile, the same one. */
const hostCloses = new WeakMap<WebContents, Promise<void>>();

/** Hosts in their own plain close, after the wait: a safeguard, should anything ask to unload before it ends (let go). */
const plainCloses = new WeakSet<WebContents>();

/**
 * Whether a tab is in its own plain close after waiting for the windows of its group (#939). That close() asks no
 * beforeunload; a safeguard all the same: any unload asked between it and the tab's end is let go (leave-guard.ts'
 * keeps), its close having been decided before it waited (its leave card, if any, answered then).
 */
export function pageClosingPlainly(contents: object): boolean {
  return plainCloses.has(contents as WebContents);
}

/** Whether main is closing this page now (#939). */
export function pageGoing(contents: object): boolean {
  return goingPages.has(contents as WebContents) || waitingHosts.has(contents as WebContents);
}

/** Whether main's own navigation of a going page is under way (its beforeunload asks no one then; never the page's own close). */
export function pageGoingByMain(contents: object): boolean {
  const going = goingPages.get(contents as WebContents);
  return Boolean(going && going.stepping && going.navigating > 0);
}

/**
 * The closes of the pages closing through this one (windows of its group, held on its debugger), other than its own.
 * One this page closes through itself, at any remove (#965: a pair, or a ring): only its steps, as waiting for its
 * whole close would have each wait for the next for good; steps never wait on a close.
 */
function hostedCloses(host: WebContents): [Going, Promise<void>][] {
  const through = new Set<WebContents>();
  for (let up = goingPages.get(host)?.host; up && up !== host && !through.has(up); up = goingPages.get(up)?.host) through.add(up);
  return [...goingPages].filter(([other, theirs]) => other !== host && theirs.host === host).map(([other, theirs]) => [theirs, through.has(other) ? theirs.stepped : theirs.done]);
}

/**
 * #966: whether a page closing through this one isn't among `seen` yet. Its caller reads it in the same tick as its
 * own close, `while (hostedNew(…)) await waitHosted(…)`, so one that starts going through it before that close is
 * waited for too; one after it is ended by onDetach's kill as it goes (fails closed).
 */
function hostedNew(host: WebContents, seen: Set<Going>): boolean {
  return hostedCloses(host).some(([close]) => !seen.has(close));
}

/**
 * #966: the closes through this one not among `seen` yet, waited for. Each close once, by close (not by page: a page
 * closed again after a close that failed is a new one), so it ends.
 */
async function waitHosted(host: WebContents, seen: Set<Going>): Promise<void> {
  const next = hostedCloses(host).filter(([close]) => !seen.has(close));
  for (const [close] of next) seen.add(close);
  await Promise.allSettled(next.map(([, close]) => close));
}

/** Whether pages are closing through this one now (#939): its own close waits for them, held or not. */
export function pageHostsGoing(contents: object): boolean {
  return [...goingPages.values()].some((going) => going.host === contents);
}

/**
 * Whether a page's close is main's to run (#939): one whose sends the assistant holds, an agent's tab whose hold is on
 * (#959), or one that windows of its group are closing through (its own lease over or not). Any other's is closed at
 * once.
 */
export function closesThroughMain(contents: WebContents): boolean {
  return !contents.isDestroyed() && (heldNow(contents) || pageHostsGoing(contents));
}

/** Whether a going page's close is at its own last step: its window may go (#939). */
export function pageGoingClosed(contents: object): boolean {
  return goingPages.get(contents as WebContents)?.closingNow ?? false;
}

/** Chord's processes now: the OS's id → its type and when it began. */
function metricsNow(): Map<number, { type: string; created: number }> {
  return new Map(app.getAppMetrics().map((m) => [m.pid, { type: m.type, created: m.creationTime }]));
}

/** A frame's site, from its origin (an opaque one has none). */
function siteOfOrigin(origin: string): string | null {
  return /^https?:\/\/[^/]+$/i.test(origin) ? reachSiteOf(`${origin}/`) : null;
}

/** Its frames' processes now, into `into`. A frame going meanwhile is passed over. */
function recordFrames(contents: WebContents, into: Map<number, Process>, metrics = metricsNow()): void {
  let frames: Electron.WebFrameMain[];
  try {
    frames = contents.mainFrame?.framesInSubtree ?? [];
  } catch {
    return;
  }
  for (const frame of frames) {
    try {
      recordProcess(into, frame.processId, frame.osProcessId, frame.origin, metrics);
    } catch {
      // Gone meanwhile.
    }
  }
}

function recordProcess(into: Map<number, Process>, id: number, pid: number, origin: string, metrics: Map<number, { type: string; created: number }>): void {
  const was = into.get(id);
  const process = was && was.pid === pid ? was : { pid, created: metrics.get(pid)?.created, sites: new Set<string>() };
  // Not among Chord's processes when first seen (just begun): when it began, read now, while the frame still says it's in it.
  process.created ??= metrics.get(pid)?.created;
  const site = siteOfOrigin(origin);
  if (site) process.sites.add(site);
  into.set(id, process);
}

/**
 * Chromium ids of the renderer processes something not going uses: every other page's frames, a service worker of
 * another session, or of the going page's own session in a process that isn't the going page's own (one of its own
 * there is its, and restarts when it's needed); and the sites any other page has frames of.
 */
function inUseElsewhere(going: Going): { ids: Set<number>; sites: Set<string> } {
  const ids = new Set<number>();
  const sites = new Set<string>();
  const sessions = new Set<Electron.Session>();
  for (const other of allContents.getAllWebContents()) {
    if (other.isDestroyed()) continue;
    try {
      sessions.add(other.session);
    } catch {
      // No session to read.
    }
    if (goingPages.has(other)) continue;
    const theirs = new Map<number, Process>();
    recordFrames(other, theirs, new Map());
    // Its session unknown, or theirs: counted as the same (sparing, as an unknown browser context is below).
    let same = true;
    try {
      same = going.session === null || other.session === going.session;
    } catch {
      // No session to read.
    }
    for (const [id, process] of theirs) {
      ids.add(id);
      // A shared worker is of its partition: only a page of the same session could be using one of its.
      if (same) for (const site of process.sites) sites.add(site);
    }
  }
  for (const session of sessions) {
    try {
      for (const worker of Object.values(session.serviceWorkers.getAllRunning())) {
        if (session === going.session && going.processes.has(worker.renderProcessId)) continue;
        ids.add(worker.renderProcessId);
      }
    } catch {
      // No workers to read.
    }
  }
  return { ids, sites };
}

/**
 * Its processes killed, each that nothing not going uses (pids checked: a real one, not Chord's own, one of Chord's
 * renderers now, begun when it was recorded); the pids killed. One that's shared is left: the Limits in docs.
 */
function kill(going: Going): number[] {
  const elsewhere = inUseElsewhere(going);
  const metrics = metricsNow();
  const killed: number[] = [];
  const done = new Set<number>();
  for (const [id, { pid, created, sites }] of going.processes) {
    if (elsewhere.ids.has(id) || done.has(pid)) continue;
    // A shared worker of one of its sites, with another page of that site about: it may be theirs.
    if ([...sites].some((site) => going.sharedWorkers.has(site) && elsewhere.sites.has(site))) continue;
    const now = metrics.get(pid);
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid || now?.type !== 'Tab' || created === undefined || now.created !== created) continue;
    done.add(pid);
    try {
      process.kill(pid, 'SIGKILL');
      killed.push(pid);
    } catch {
      // Gone already.
    }
  }
  going.killed += killed.length;
  return killed;
}

/** The shared workers running now, by site, read through the host's debugger (best effort: none if it can't be read). */
async function readSharedWorkers(closing: UserTabClosing, going: Going): Promise<void> {
  // Its own browser context, read from its own target (unknown: every shared worker counts).
  const own = (await closing.send('Target.getTargetInfo', {}).catch(() => null)) as { targetInfo?: { browserContextId?: unknown } } | null;
  const context = typeof own?.targetInfo?.browserContextId === 'string' ? own.targetInfo.browserContextId : null;
  const listed = (await closing.send('Target.getTargets', { filter: [{ type: 'shared_worker' }] }).catch(() => null)) as { targetInfos?: { url?: unknown; browserContextId?: unknown }[] } | null;
  const sites = new Set<string>();
  for (const t of listed?.targetInfos ?? []) {
    if (context !== null && t.browserContextId !== undefined && t.browserContextId !== context) continue;
    const site = typeof t.url === 'string' ? reachSiteOf(t.url) : null;
    if (site) sites.add(site);
  }
  going.sharedWorkers = sites;
}

/** Killed processes waited out (gone from Chord's metrics), up to GONE_MS. */
async function goneAll(pids: number[]): Promise<void> {
  const until = performance.now() + GONE_MS;
  while (performance.now() < until) {
    const now = metricsNow();
    if (!pids.some((pid) => now.get(pid)?.type === 'Tab')) return;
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
async function waitFor(done: () => boolean, deadline: number, failed: () => boolean): Promise<boolean> {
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
  // Its own address's origin and path (a sandboxed frame with an address of its own too: its process is that site's).
  if (/^https?:/i.test(own.url)) {
    const at = new URL(own.url);
    return `${at.origin}${at.pathname}?${token}`;
  }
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

/** Main's own navigation under way, sent and until it committed (or failed): only then does the page's beforeunload ask no one. */
async function byMain(going: Going, step: () => Promise<boolean>): Promise<boolean> {
  going.navigating++;
  try {
    return await step();
  } finally {
    going.navigating--;
  }
}

/**
 * The graceful part: each of the page's frames in other processes, deepest first, sent to main's own empty page on its
 * own session (same site, same process: its old document unloads under the page's hold); a quiet moment after each
 * level; then the top to about:blank, and quiet. True only if every frame committed main's own page, the top
 * committed, and nothing went that main didn't send away (`failed`).
 */
async function letGoOfFrames(contents: WebContents, going: Going, closing: UserTabClosing, deadline: number, failed: () => boolean, sent: Set<string>, commits: Map<string | undefined, string>): Promise<boolean> {
  const frames = closing.frames();
  // What each sends held first (#959: one still being armed has its Fetch put on now). Its answer comes after the word of
  // any frame running under it, which fails the steps (closeHeld's onMessage): so none is unloaded unheld with its parent.
  if (closing.held && !(await Promise.all(frames.map(([session]) => closing.held!(session)))).every(Boolean)) return false;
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
    // Each committed main's own page (it answered it), at its own address; any other commit there fails it.
    const wrong = () => failed() || [...to].some(([session, url]) => commits.has(session) && (commits.get(session) !== url || !sendsServed(closing.host, session)));
    if (!(await byMain(going, async () => (await Promise.all([...to].map(([session, url]) => navigated(closing, url, session)))).every(Boolean) && (await waitFor(() => [...to].every(([session, url]) => commits.get(session) === url && sendsServed(closing.host, session)), deadline, wrong))))) return false;
    // What their old documents sent as they went reaches main a moment after.
    if (!(await sendsQuiet(closing.host, QUIET_MS, deadline)) || failed()) return false;
  }
  if (!(await byMain(going, async () => (await navigated(closing, 'about:blank')) && (await waitFor(() => commits.get(undefined) === 'about:blank', deadline, failed))))) return false;
  return (await sendsQuiet(closing.host, QUIET_MS, deadline)) && !failed();
}

/** After the deadline, how long the answers already sent are given before the kill (Fetch's own answers, no page's). */
const ANSWER_MS = 250;

/**
 * The page closed by main, as the rule says (above). A page no lease holds is closed as ever. Its close under way:
 * the same one. Resolves once it's gone.
 */
export function closeLeasedPage(contents: WebContents, cap = CLOSE_MS): Promise<void> {
  const already = goingPages.get(contents);
  if (already) return already.done;
  const hostClose = hostCloses.get(contents);
  if (hostClose) return hostClose;
  if (contents.isDestroyed()) return Promise.resolve();
  // A tab of yours (or a window of its group), else an agent's tab (#959); neither: as any page.
  const closing = userTabClosing(contents) ?? agentTabClosing(contents);
  if (!closing || !sendsGoing(closing.host, closing.pageSession, closing.sessions)) {
    closing?.unpin();
    // Not held itself (its own lease over): the windows of its group closing through it still go first, as their hold is its.
    const hosted = hostedCloses(contents);
    if (hosted.length === 0) {
      contents.close();
      return destroyed(contents);
    }
    waitingHosts.add(contents);
    const kept = userTabClosingPlainly(contents);
    const done = (async () => {
      try {
        // Its own close in the same tick as the last read (#966).
        const seen = new Set<Going>();
        while (hostedNew(contents, seen)) await waitHosted(contents, seen);
        waitingHosts.delete(contents);
        if (contents.isDestroyed()) return;
        // Its own close now: a plain close(), which asks no beforeunload. A safeguard all the same: any unload asked
        // between it and its end is let go (leave-guard.ts' keeps), its close having been decided before it waited.
        plainCloses.add(contents);
        contents.close();
        await destroyed(contents);
        // Not destroyed within DESTROYED_MS (Electron didn't end it; no card is involved): a tab as any other again, the
        // assistant's to act in, and a later close of it runs anew.
        if (!contents.isDestroyed()) kept();
      } finally {
        plainCloses.delete(contents);
        hostCloses.delete(contents);
      }
    })();
    hostCloses.set(contents, done);
    return done;
  }
  const partial: SetUp = { detach: [], going: null, workersRead: null };
  try {
    return closeHeld(contents, closing, cap, partial);
  } catch (error) {
    // Its set-up threw (#966): no listener of it left on; still live, so what it had is ended (as a step that throws
    // has it ended) and it's closed, before its hold and its lease are let go of; a rejection (its own), as any
    // close's.
    const going = partial.going;
    const ended = (async () => {
      for (const off of partial.detach) {
        try {
          off();
        } catch {
          // Gone with its page.
        }
      }
      if (going) {
        // Going meanwhile, so the kill counts it as no other page's, and a close asked again is this one.
        goingPages.set(contents, going);
        try {
          // Its shared workers' sites, as the kill's own path reads them first (one another page uses is spared).
          if (partial.workersRead) await Promise.race([partial.workersRead, new Promise((done) => setTimeout(done, ANSWER_MS))]);
          if (!contents.isDestroyed()) recordFrames(contents, going.processes);
          const killed = kill(going);
          if (killed.length) await goneAll(killed);
        } catch {
          // Nothing more to end.
        }
        going.stepping = false;
        going.steppedNow();
        try {
          if (!contents.isDestroyed()) {
            going.closingNow = true;
            contents.close();
          }
          await destroyed(contents);
        } catch {
          // Gone already.
        }
        goingPages.delete(contents);
      }
      try {
        sendsGone(closing.host, closing.pageSession);
      } catch {
        // Its rejection stays the set-up's own.
      }
      try {
        closing.unpin();
      } catch {
        // Its rejection stays the set-up's own.
      }
      throw error;
    })();
    if (going) going.done = ended;
    return ended;
  }
}

/** A held close's set-up as far as it got: the listeners it put on, its page's going, and its shared workers' read. */
interface SetUp {
  detach: (() => void)[];
  going: Going | null;
  workersRead: Promise<unknown> | null;
}

/** A held page's close, from its set-up on (closeLeasedPage, above); what it sets up, in `partial` too. */
function closeHeld(contents: WebContents, closing: UserTabClosing, cap: number, partial: SetUp): Promise<void> {
  const detach = partial.detach;
  const deadline = performance.now() + cap;
  const host = closing.host;
  let session: Electron.Session | null = null;
  try {
    session = contents.session;
  } catch {
    // None to read.
  }
  let steppedNow = () => undefined as void;
  const stepped = new Promise<void>((done) => (steppedNow = done));
  const going: Going = { done: Promise.resolve(), host, session, processes: new Map(), navigating: 0, stepping: true, stepped, steppedNow, killed: 0, sharedWorkers: new Set(), closingNow: false };
  partial.going = going;
  recordFrames(contents, going.processes);
  // Never failing the steps: a read that fails leaves none known, so the kill spares none.
  const workersRead = readSharedWorkers(closing, going).catch(() => undefined);
  partial.workersRead = workersRead;
  // Every process a frame of it comes to have, too (one it moves to keeps its old document going in the old one).
  const onNavigate = (_e: unknown, _url: string, _code: number, _status: string, _main: boolean, processId: number, routingId: number) => {
    try {
      const frame = webFrameMain.fromId(processId, routingId);
      if (frame) recordProcess(going.processes, frame.processId, frame.osProcessId, frame.origin, metricsNow());
    } catch {
      // Gone meanwhile.
    }
  };
  contents.on('did-frame-navigate', onNavigate);
  detach.push(() => contents.off('did-frame-navigate', onNavigate));
  try {
    contents.stop();
  } catch {
    // Going already.
  }
  // What the steps wait on: each session's commits (the page's own: undefined), and anything main didn't do.
  const commits = new Map<string | undefined, string>();
  const sent = new Set<string>();
  const startFrames = new Set(closing.frames().map(([frame]) => frame));
  let failed = false;
  let fail = () => undefined as void;
  const failure = new Promise<false>((done) => (fail = () => done(false)));
  const failNow = () => {
    failed = true;
    going.stepping = false;
    fail();
  };
  const onMessage = (_e: unknown, method: string, params: unknown, on?: string) => {
    // Only the page's own (a window of a group: on its acted tab's debugger, its top on its own session).
    if (!closing.pageSession(on)) return;
    const sessionId = on === closing.top ? undefined : on;
    const p = params as { frame?: { url?: unknown; parentId?: unknown }; sessionId?: unknown };
    if (method === 'Page.frameNavigated' && typeof p.frame?.url === 'string') {
      // A frame session's own frame (its root), or the page's top.
      if (sessionId || p.frame.parentId === undefined) commits.set(sessionId || undefined, p.frame.url);
    }
    // An agent's tab armed again finds its frames running (#959), and one found once main's steps began isn't held yet:
    // fail closed. Never a tab of yours: its lease is handed out only with every frame there held.
    const came = params as { targetInfo?: { type?: unknown }; waitingForDebugger?: unknown };
    if (closing.held && method === 'Target.attachedToTarget' && going.stepping && came.targetInfo?.type === 'iframe' && came.waitingForDebugger === false) failNow();
    // A frame of the page that left while main was sending them away, not by main's doing: fail closed.
    if (method === 'Target.detachedFromTarget' && going.stepping && typeof p.sessionId === 'string' && startFrames.has(p.sessionId) && !sent.has(p.sessionId)) failNow();
  };
  const onGone = () => failNow();
  // The debugger let go by another (its Fetch with it): nothing holds what the page sends now, so it's ended at once.
  const onDetach = () => {
    failNow();
    if (!contents.isDestroyed()) recordFrames(contents, going.processes);
    kill(going);
  };
  // Its beforeunload asks no one while main's own navigation is under way; never otherwise (its own close stays held),
  // nor once a step failed or they're over (one still answering then is no longer main's to go on with).
  const letGo = (event: Electron.Event) => {
    if (pageGoingByMain(contents)) event.preventDefault();
  };
  // Each, once on, in `detach` at once: a set-up that throws on the next leaves none on.
  host.debugger.on('message', onMessage);
  detach.push(() => host.debugger.off('message', onMessage));
  host.debugger.on('detach', onDetach);
  detach.push(() => host.debugger.off('detach', onDetach));
  contents.on('render-process-gone', onGone);
  detach.push(() => contents.off('render-process-gone', onGone));
  contents.prependListener('will-prevent-unload', letGo);
  detach.push(() => contents.off('will-prevent-unload', letGo));
  // Going only once all is set up, in the same tick (#965: a set-up that throws leaves none waiting on its steps).
  goingPages.set(contents, going);
  going.done = (async () => {
    let graceful = false;
    /** The kill's own path reached: the fallback below never runs it again. */
    let killPath = false;
    try {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<boolean>((done) => (timer = setTimeout(() => done(false), Math.max(0, deadline - performance.now()))));
      graceful = await Promise.race([letGoOfFrames(contents, going, closing, deadline, () => failed, sent, commits).catch(() => false), late, failure]);
      clearTimeout(timer);
      // Past the deadline, or done: no step of main's goes on.
      if (!graceful) failed = true;
      going.stepping = false;
      await sendsSettled(host, Math.max(deadline, performance.now() + (graceful ? QUIET_MS : ANSWER_MS)));
      if (!graceful) {
        await Promise.race([workersRead, new Promise((done) => setTimeout(done, ANSWER_MS))]);
        if (!contents.isDestroyed()) recordFrames(contents, going.processes);
        // Gone already (its own close, a crash): what it had is ended all the same.
        killPath = true;
        const killed = kill(going);
        if (killed.length) await goneAll(killed);
        // Fetch still on: what was on its way as they went fails too.
        await sendsQuiet(host, QUIET_MS, Math.max(deadline, performance.now() + QUIET_MS));
      }
    } finally {
      // A step that threw before the kill, not let go of gently: what it had is ended, as the kill's path would, before
      // any page waiting on its steps goes on.
      if (!killPath && !graceful) {
        try {
          await Promise.race([workersRead, new Promise((done) => setTimeout(done, ANSWER_MS))]);
          if (!contents.isDestroyed()) recordFrames(contents, going.processes);
          const killed = kill(going);
          if (killed.length) await goneAll(killed);
        } catch {
          // Nothing more to end.
        }
      }
      going.stepping = false;
      going.steppedNow();
      outcomes.push({ graceful, killed: going.killed });
      if (outcomes.length > 20) outcomes.shift();
      // The pages closing through this one (windows of its group) first, any that start meanwhile too: its hold is theirs.
      // One whose close starts after the last read is ended by onDetach's kill as this one goes (fails closed; the
      // #965 detach row in leased-close.test.ts).
      const seen = new Set<Going>();
      while (hostedNew(contents, seen)) await waitHosted(contents, seen);
      if (!host.isDestroyed()) {
        host.debugger.off('message', onMessage);
        host.debugger.off('detach', onDetach);
      }
      if (!contents.isDestroyed()) {
        contents.off('render-process-gone', onGone);
        contents.off('will-prevent-unload', letGo);
        contents.off('did-frame-navigate', onNavigate);
        going.closingNow = true;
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
  const pages = allContents.getAllWebContents().filter((c) => !c.isDestroyed() && (goingPages.has(c) || heldNow(c)));
  if (pages.length === 0) return;
  // Every close settled, any one that throws among them (#965): the others still get the cap's kill.
  const closes = Promise.allSettled(pages.map((c) => closeLeasedPage(c, cap)));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const capped = await Promise.race([closes.then(() => false), new Promise<boolean>((done) => (timer = setTimeout(() => done(true), cap)))]);
  clearTimeout(timer);
  if (!capped) return;
  // Every page going now, one that began after quit's part did too (a window closing through one of these, say).
  for (const [c, going] of [...goingPages]) {
    if (!c.isDestroyed()) recordFrames(c, going.processes);
    kill(going);
  }
}
