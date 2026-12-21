/**
 * The assistant acting in a tab of yours (S18 M2e-2a; the decision record's *The watch (your tab), a lease*). An outside
 * agent's tab has a debugger and a send hold for its whole life (agents/pickers.ts); a tab of yours gets them only
 * while the assistant acts there: from right before an action's input until a moment after the last one (TAIL_MS), or
 * until something it sent is answered. Then everything is let go of, and the tab is as it always was.
 *
 * - **One owner** (a chat's gate id): another chat acting in the tab meanwhile is refused (E8), and its own next action
 *   joins the lease (Neon's B3 on #147), checked again inside the debugger queue. A chat ending lets go of its own
 *   lease only (`endUserLease(contents, owner)`); your hands end anyone's (Claude's B1, round 2).
 * - **Never held across its steps:** the lease takes the debugger queue (debugger-queue.ts) only to turn things on and
 *   off, so the action's own checks (deep.ts), page_diagnostics and screenshots run as ever (Neon's B3 on the plan).
 *   Every command it sends is bounded (COMMAND_MS) and fails closed, so a page that stops answering (`window.print`)
 *   can't hold the queue.
 * - **Held from the first request:** the send hold is listening before Fetch is on (as agents/pickers.ts), and a
 *   lease whose debugger went, or that was ended, while it was being set up is never handed out (Neon's B1 and B2,
 *   round 2).
 * - **Lost, closed:** the debugger let go (DevTools, a detach) or the page's renderer gone: the lease is lost, what was
 *   held fails, and the action hears it (`userLeaseLost`: page.lost(), deep.held()); never rejoined (Neon's B1). A
 *   lease ended while an action is under way counts as lost for that action too.
 * - **What its click sets off** (M2e-2b, A6) is caught for AFTER_MS after the last action, the activation's life and a
 *   margin: file pickers intercepted, passkeys refused before any prompt (`WebAuthn.enable` with no authenticator: the
 *   M2e-2 spike), the site's service worker bypassed (its other tabs keep theirs: C3, always
 *   restored, whatever ends the lease), dialogs and unload noted, and (elsewhere, asking `userTabCatching`) popups,
 *   downloads and the clipboard. What the page *sends* is the assistant's only during an action and TAIL_MS after.
 * - **Let go of in order:** from the moment it ends, what the tab sends is yours (it goes), what was held for the
 *   assistant fails, and only then is the hold's listener taken off, once Fetch is off (Neon's B4).
 */
import { randomBytes } from 'node:crypto';
import { CLOSE_HOLD_WORLD, closeBinding, closeHold, closeUntil, PRINT_HOLD_WORLD, printAsks, printBinding, printHold, printUntil } from '../agents/agent-scripts';
import { app as electronApp, webContents as electronContents, type WebContents } from 'electron';

/** Whether Chord runs unpackaged (a test seam's gate): false whenever it can't be told. */
function unpackaged(): boolean {
  try {
    return electronApp?.isPackaged === false;
  } catch {
    return false;
  }
}
import { withDebugger } from '../debugger-queue';
import { isReleaseAlert } from '../dialog-release';
import { navigationUnderWay, reachConflict, reachMembers, reachReady, reachSiteKnown, reachSiteOf, reachSites, reachUnknown, type ReachConflict } from './reach';
import { frameSessionsOf, onTrip, tabTripped, tripTab } from './frame-sends';
import { answerSend, failHeld, failHeldFrom, holdSends, holding, sendHoldDeps, sendsGoingFrom, unholdSends, type SendHoldDeps } from './sends';
import { FRAME_PATTERNS, FrameResponses, onAgentActed, TAIL_MS, type HeldAction } from './frame-response-hold';
import { holdUnloads, releaseUnloads } from './unload-wait';
import { WorkerHold } from './workers';

/** How long after its last action what its click set off is caught: Chromium's 5 s activation, and a margin (Neon's S3). */
const AFTER_MS = 6000;
/** How long a lease waits on a card about what's held before it ends anyway (what's held then fails). */
const CARD_WAIT_MS = 45_000;
/** Each command's limit: a page that stops answering never holds the debugger queue. */
const COMMAND_MS = 3000;
/**
 * The page's own session: requests only, never responses (a tab of yours keeps its pages' own headers; agents' tabs get
 * AGENT_POLICY). Its frames in other processes pause their document's response too (#642: FRAME_PATTERNS), held through
 * an action's tail (frame-response-hold.ts); the top's never (its session outlives a process swap: T4).
 */
const PATTERNS = [{ urlPattern: '*', requestStage: 'Request' }];
/** Auto-attach to frames in other processes (and theirs), held at their start until their requests are held too. */
/**
 * Auto-attach to frames in other processes (and theirs), held at their start until their requests are held too; and to
 * dedicated workers, which are paused at their start by the same setting and run at once (what they send is paused in
 * their page's own Fetch session, so it's held as the page's is: Electron 45.5, the final check of #150). Claude's B1,
 * round 2 of #150; agents/pickers.ts attaches them the same way.
 */
const AUTO_ATTACH = {
  autoAttach: true,
  waitForDebuggerOnStart: true,
  flatten: true,
  filter: [
    { type: 'iframe', exclude: false },
    { type: 'worker', exclude: false },
  ],
};

/** Network's buffers while the lease has it on (only for the service-worker bypass): small, no bodies kept. */
const NETWORK_BUFFERS = { maxTotalBufferSize: 64 * 1024, maxResourceBufferSize: 16 * 1024, maxPostDataSize: 0 };

/** What the lease caught, for the chat (a muted row each). */
export type UserTabNote = 'file' | 'dialog' | 'popup' | 'clipboard' | 'unload' | 'external' | 'print' | 'related' | 'reach' | 'reachOpen' | 'reachSelf' | 'workerStopped' | 'workerLate' | 'frameGone' | 'frameLeft' | 'close' | 'memberClose' | 'memberFrame' | 'memberLoading' | 'asked';

/** A download the assistant's click started: its name (made safe) and where it comes from (its redirects' end). */
export interface UserTabDownload {
  filename: string;
  url: string;
}

export interface UserTabDeps extends Omit<SendHoldDeps, 'whose'> {
  /** Something the assistant's action set off was caught (said in the chat). */
  /** `from`: the address of the frame it came from (a dialog's), when that isn't the tab's page. */
  /** `from`: the address of the page that did it, when it's another than the tab's own; `fromPage`, that page (#607). */
  note(what: UserTabNote, detail: string, from?: string, fromPage?: WebContents): void;
  /** A download its click started: the chat's card (*Save invoice.pdf from shop.example?*). */
  askDownload(download: UserTabDownload, signal: AbortSignal): Promise<boolean>;
  /** The site an address is on (registrable domain, as the site card's), for what leaves it (M2e-2c). */
  siteOfPage(url: string): string | null;
  /**
   * The clipboard (Electron's), to put back what the page copied in the window: a snapshot of everything on it (text,
   * HTML, RTF, an image), whether it's still as a snapshot was, and putting one back (false: it held what can't be put
   * back, files; it's left as it is then).
   */
  clipboard?: { snapshot(): Promise<unknown>; same(snapshot: unknown): Promise<boolean>; restore(snapshot: unknown): Promise<boolean> };
}

/**
 * Whether a lease could be had: on (or joined), another chat's (E8), or not (the debugger can't be had, Fetch failed);
 * or `reach`: the tab can reach another window of a site it has (#607), which nothing would hold; or `workers`: a
 * background worker of its sites couldn't be held (#608).
 */
type UserLeaseBegin = 'on' | 'busy' | 'no' | 'reach' | 'workers' | 'joined';

/**
 * One action's hold on the lease: `end` once it's done (its tail starts after the last one). It belongs to the lease it
 * began on: once that lease is gone, or ended once already, it does nothing (Neon's B3, round 3 of #147).
 */
export interface UserAction {
  begun: UserLeaseBegin;
  end(): void;
  /** `reach`: the window it can reach (#607). */
  reach?: ReachConflict;
}

const NOT_ON = (begun: Exclude<UserLeaseBegin, 'on'>): UserAction => ({ begun, end: () => undefined });

interface Lease {
  /** Whose: the chat's gate id. */
  owner: string;
  deps: UserTabDeps;
  /** Until when what the page sends is the assistant's (held): its last action's end and TAIL_MS (wall and monotonic). */
  sendsUntil: number;
  sendsUntilMono: number;
  /** The clipboard as the lease began (a snapshot, being taken), and what the page copied onto it since, if it did. */
  clipboard: Promise<unknown>;
  pageCopy: unknown;
  /** The page's copy being taken now (putBackClipboard waits for it). */
  copying?: Promise<void>;
  /** A copy is being taken: each report meanwhile puts the taking off a moment, up to COPY_SETTLE_MAX_MS (#560 rounds 1 and 2). */
  copyPending?: boolean;
  /** Another copy report came while one was being taken (#560 round 2, SF1). */
  copyAgain?: boolean;
  /** Takings started, and the latest one whose copy is kept: an older one that ends later never replaces it (#653). */
  copyTakings?: number;
  copyTaken?: number;
  /**
   * #560 round 2, NB1: the page's copy report can't be trusted during this lease (its top document rewrote itself
   * before or during it). Kept on the lease: a navigation the page makes meanwhile never clears it for this lease.
   */
  unheard?: boolean;
  /** A change the page's top frame didn't make was said (once a lease). */
  changeSaid?: boolean;
  /**
   * #560 round 4 (Fable's S): its start was taken while another lease whose page touched the clipboard was on, or a
   * put-back was under way: what it began from may be another tab's page's copy, not yours. A rewritten page's lease then never puts that back as yours; it says changed.
   */
  startedAmid?: boolean;
  /**
   * #374: your own input ended the lease (your key, your click): what's on the clipboard from then on is yours, never
   * taken for the page's copy nor put back over (Neon's B2a).
   */
  userEnded?: boolean;
  /** #374: the put-back under way, if one is: the next waits for it, so it's one at a time, said once (Neon's B2b). */
  putting?: Promise<void>;
  /** Its downloads' cards, to take down when it ends. */
  cancel: AbortController;
  /** Download cards up now: the lease waits for them (up to CARD_WAIT_MS) before it ends by time. */
  asking: number;
  /**
   * Where navigate or back is going (M2e-2c): its site, and whether over https. The tab's own page going on to another
   * site, or to plain http from https, asks, through the action and its tail (a meta refresh or a timer right after the
   * load: Neon's SF3 and SF5 on #151). Each action starts with none.
   */
  going: { site: string | null; https: boolean } | null;
  /** Chord attached the debugger for this lease (else someone else's attachment, used as it is: never detached). */
  mine: boolean;
  actions: number;
  ended: boolean;
  /**
   * S20 (#578): revoked (revokeUserLease), draining: what the page sends fails until `drainUntil`, then is yours; the
   * catch goes on until the lease ends.
   */
  revoked?: { drainUntil: number };
  timer: ReturnType<typeof setTimeout> | null;
  /** Frames in other processes, auto-attached while the lease is on: their sessions, to turn Fetch off in. */
  sessions: Set<string>;
  /**
   * #642: its frames' document responses held through each action's tail; its actions' parts in it not ended, each with
   * whether Chord has acted in the page for it yet.
   */
  responses: FrameResponses;
  held: Map<HeldAction, boolean>;
  /** #608: its sites' service and shared workers, held apart from its frames (never in `sessions`). */
  workers: WorkerHold;
  /** #608: the shared workers' blocks off once the tail is over. */
  tailTimer: ReturnType<typeof setTimeout> | null;
  /** #359: those of its frames still paused, waiting for the debugger (announced so, and not yet run). */
  paused: Set<string>;
  /** Frames attaching now: their requests held before the action's input goes (Claude's S3 on #147). */
  pending: Set<Promise<void>>;
  /** A frame that was there as the lease began couldn't be held: the lease isn't handed out (fail closed). */
  frameFailed: boolean;
  /** #338: the print scripts added in each session (the page's: undefined), by identifier, to take out at the end. */
  printScripts: Map<string | undefined, string[]>;
  /** #338: each session's latest deadline script (replaced as the hold is renewed). */
  printUntilScripts: Map<string | undefined, string>;
  /** #338: until when prints are held in the tab's frames (renewed as actions go on; 0 once the lease is over). */
  printHoldUntil: number;
  /** #338: a print the page tried was said for this action (once an action: Fable's SF1). */
  printSaid: boolean;
  /** #624: the close hold's latest deadline script in the page's session (replaced as it moves). */
  closeUntilScript: string | null;
  /** #624: the page tried to close itself while held: said once a lease; the page is left open (Fable's review). */
  closeAsked: boolean;
  /** #624: when its close was last held (an unload kept then is that close, never "unsaved changes"). */
  closeHeldAt: number;
  /** #633: its tab's unload waits on what it sent (unload-wait.ts), until the lease's listeners are off. */
  unloads: boolean;
  /**
   * #338: the lease's own session on the page, for the binding the page's frames say a held print through (Runtime on
   * there, never in the page's own session, which the click (deep.ts) and page_diagnostics turn on and off). Its target.
   */
  printSession: string | null;
  selfTarget: string | null;
  /** #338: the tab's print token (printTokenOf). */
  printToken: string;
  /** #624: the tab's close token (closeTokenOf): its own, never the print hold's (Fable's review). */
  closeToken: string;
  /** #635, S2: this lease's own key among a page's close deadlines (its tab's, and its group's windows'). */
  closeKey: string;
  /** #635 (N6): the group's windows whose held close was said this lease (once each). */
  membersClosing: WeakSet<WebContents>;
  /**
   * #346: a frame in another process taken on by this lease after it began (one a lease it superseded had: auto-attach
   * never announces it again), held as one announced is.
   */
  adopt: (frame: string, waiting: boolean) => void;
  onMessage: (event: unknown, method: string, params: unknown, sessionId?: string) => void;
  onDetach: () => void;
  onGone: () => void;
  /** #608, N1: the page closing itself: what's held fails, best effort (what it sends as it goes can leave first: #624). */
  onClose: () => void;
  /** #608, S7: a frame went somewhere: its sites' workers taken. */
  onNavigate: () => void;
  /** #627 r3: the tab stopped loading (the browser's word): a navigation that never committed is over. */
  onStopped: () => void;
}

const leases = new WeakMap<WebContents, Lease>();
/** Pages that have had a lease, till it's over (anyUserLease prunes them): a cheap "none at all" for every navigation. */
const leased = new Set<WebContents>();
/** #635: leases handed out to an action (a window of their group is held then). */
const handedOutLeases = new WeakSet<object>();
/** Every lease handed out and not yet over, across tabs (#560 round 4): a lease's start taken amid another's is known. */
const onLeases = new Set<Lease>();
/** Put-backs under way, across tabs (#560 round 4). */
let puttingNow = 0;
/**
 * Frame sessions an earlier lease left attached (its auto-attach couldn't be turned off on someone else's debugger, or
 * it's ending as the next lease begins: #359), each with whether it's still paused waiting for the debugger.
 */
const leftovers = new WeakMap<WebContents, Map<string, boolean>>();
/** Tabs whose lease was lost (the debugger let go, the renderer gone): an action there checks this before any input. */
const lost = new WeakSet<WebContents>();
/** #939: pages main is closing (control/leased-close.ts): a tab's own, and (#965) a window of a held tab's group. */
const closing = new WeakSet<WebContents>();
/**
 * #939: tabs whose lease is pinned (their own page, or a window of their group, being closed by main: one pin each), and
 * what would have ended the lease meanwhile: run once the last is gone. While pinned, nothing turns the lease off (its
 * Fetch and its debugger stay till the close is over).
 */
const pins = new WeakMap<WebContents, { count: number; ends: (() => void)[]; released: Promise<void>; release: () => void }>();

function pin(contents: WebContents): () => void {
  let at = pins.get(contents);
  if (!at) {
    let release = () => undefined as void;
    const released = new Promise<void>((done) => (release = done));
    at = { count: 0, ends: [], released, release };
    pins.set(contents, at);
  }
  const mine = at;
  mine.count++;
  let once = false;
  return () => {
    if (once) return;
    once = true;
    if (--mine.count > 0) return;
    pins.delete(contents);
    for (const end of mine.ends) end();
    mine.release();
  };
}
/** For tests only: the tab pinned, as a window of its group closing pins it; the unpin. */
export function userTabPinForTests(contents: WebContents): () => void {
  return pin(contents);
}
/** Begins under way (queued, or setting up), per tab: an end meanwhile cancels its owner's (or, from your hands, all). */
const starting = new WeakMap<WebContents, Set<{ owner: string; cancelled: boolean }>>();

const inSendsTail = (lease: Lease): boolean => Date.now() < lease.sendsUntil && performance.now() < lease.sendsUntilMono;

/** Whether the assistant is acting in this tab of yours now (the vault keeps its menu shut meanwhile). */
export function userTabActing(contents: object): boolean {
  const lease = leases.get(contents as WebContents);
  return Boolean(lease && !lease.ended && (lease.actions > 0 || inSendsTail(lease)));
}

/**
 * Whether any page's lease is on now (#605 r2): a navigation guard asks this first, and looks no further when none is.
 * Pages whose lease is over, or that are gone, leave the set as it's asked.
 */
export function anyUserLease(): boolean {
  let any = false;
  for (const contents of leased) {
    if (contents.isDestroyed() || !userTabCatching(contents)) leased.delete(contents);
    else any = true;
  }
  return any;
}

/**
 * #939: whether what this tab's page sends now is held for the assistant (an action, its tail, or a revoke's drain), so
 * its close is main's to run (control/leased-close.ts). The catch's AFTER_MS alone isn't: what the page sends is yours then.
 */
export function userTabHeld(contents: object): boolean {
  return Boolean(heldNow(contents as WebContents) ?? heldMemberOf(contents as WebContents));
}

/** The tab's own lease, if what it sends is held now. */
function heldNow(contents: WebContents): Lease | null {
  const lease = leases.get(contents);
  if (!lease || lease.ended || !handedOutLeases.has(lease)) return null;
  const now = Date.now();
  return lease.actions > 0 || now < lease.sendsUntil || (lease.revoked !== undefined && now < lease.revoked.drainUntil) ? lease : null;
}

/** #939: a window of a group whose acted tab's sends are held now, held with them: that tab, its lease, and the window's sessions. */
function heldMemberOf(page: WebContents): { tab: WebContents; lease: Lease; member: NonNullable<ReturnType<WorkerHold['member']>> } | null {
  for (const tab of leased) {
    if (tab === page || tab.isDestroyed()) continue;
    const lease = heldNow(tab);
    const member = lease?.workers.member(page);
    if (lease && member) return { tab, lease, member };
  }
  return null;
}

/**
 * #939: a page is going, its close run by main: the lease that holds what it sends pinned until `unpin` (nothing ends it
 * meanwhile: an end is kept and runs then); no frame of it waiting for the debugger is run; and which debugger sessions
 * are the page's own, for the send hold. The page is a tab's own (its lease's), or a window of an acted tab's group (that
 * tab's lease, on that tab's debugger). Null when no lease holds it.
 */
export interface UserTabClosing {
  /** The tab whose debugger and send hold hold the page: the page itself, or the acted tab of its group. */
  host: WebContents;
  /** The page's own session on that debugger: none for the tab's own page. */
  top: string | undefined;
  /** Whether a debugger session is the page's own (never a background worker's, another window of the group's, or the acted tab's). */
  pageSession: (sessionId: string | undefined) => boolean;
  /** Every session of the page now, for a window of a group (its frames', its workers'); none for a tab's own page. */
  sessions?: () => Set<string>;
  /** The page's frame sessions in other processes now, each with its parent's (the page's own: undefined). */
  frames: () => [string, string | undefined][];
  /**
   * #959: whether what that frame sends is held, its Fetch put on if it isn't yet (an agent's tab armed again finds its
   * frames running); none where every frame's is on before the page can be going (a lease, handed out only then).
   */
  held?: (sessionId: string) => Promise<boolean>;
  /** A command on the host's debugger, sent at once (never behind the debugger queue), within COMMAND_MS; no session: the page's top. */
  send: (method: string, params?: object, sessionId?: string) => Promise<unknown>;
  unpin: () => void;
}
export function userTabClosing(contents: WebContents): UserTabClosing | null {
  const lease = leases.get(contents);
  // Its own lease, if that's what holds it now (or no other does): a page with an idle lease of its own that's a window
  // of another tab's group being acted in is held by that one.
  const member = heldNow(contents) ? null : heldMemberOf(contents);
  if (lease && !lease.ended && !member) {
    closing.add(contents);
    const unpin = pin(contents);
    // A step under way stops (its page is going).
    if (lease.actions > 0) lost.add(contents);
    return {
      host: contents,
      top: undefined,
      pageSession: (sessionId) => !sessionId || !lease.workers.by(sessionId),
      frames: () => frameSessionsOf(contents).sessions().filter(([session]) => !lease.workers.by(session)),
      send: (method, params = {}, sessionId) => command(contents.debugger, method, params, sessionId),
      unpin: () => {
        closing.delete(contents);
        unpin();
      },
    };
  }
  if (!member) return null;
  const { tab, lease: theirs, member: window } = member;
  const unpin = pin(tab);
  // Acted in no more while main closes it, as a tab's own page isn't (#965). Its own idle lease, if any, goes as a
  // closing page's does too (no unsaved note, its paused frames not run, its frames kept on detach): all benign.
  closing.add(contents);
  theirs.workers.memberClosing(contents, true);
  // Its sessions as they come, kept: once its window's own close drops them from the group, they're still its.
  const known = new Set<string>();
  const sessions = () => {
    for (const id of window.sessions()) known.add(id);
    return new Set(known);
  };
  sessions();
  return {
    host: tab,
    top: window.session,
    pageSession: (sessionId) => sessionId !== undefined && (known.has(sessionId) || sessions().has(sessionId)),
    sessions,
    // Its frames' own sessions: worker sessions are its too, but never sent away.
    frames: () => window.frames.sessions(),
    send: (method, params = {}, sessionId) => command(tab.debugger, method, params, sessionId ?? window.session),
    unpin: () => {
      closing.delete(contents);
      theirs.workers.memberClosing(contents, false);
      unpin();
    },
  };
}

/**
 * #939: a tab closing plainly (its own lease over) once the windows of its group closing through it are gone: acted in
 * no more from now (a begin waiting on its pin is refused as it's unpinned). The undo: only if Electron didn't destroy
 * it within the close's wait for its end (no card is involved).
 */
export function userTabClosingPlainly(contents: WebContents): () => void {
  closing.add(contents);
  return () => void closing.delete(contents);
}

/** #939: an end that came while the tab's lease is pinned: kept for the close's end. True if it was kept. */
function keptForClose(contents: WebContents, end: () => void): boolean {
  const at = pins.get(contents);
  if (!at) return false;
  at.ends.push(end);
  return true;
}

/** Whether what this tab's page does now was set off by the assistant: an action, or its AFTER_MS after (A6). */
export function userTabCatching(contents: object): boolean {
  const lease = leases.get(contents as WebContents);
  return Boolean(lease && !lease.ended);
}

/**
 * #338: a tab's print token (agent-scripts.ts' printAsks, printHold): random, the tab's for its life, so a document a
 * lease touched asks with the same name in any later lease, and a page can't know it (Opus's S2, Neon's SF2).
 */
const printTokens = new WeakMap<WebContents, string>();
function printTokenOf(contents: WebContents): string {
  let token = printTokens.get(contents);
  if (!token) printTokens.set(contents, (token = randomBytes(16).toString('hex')));
  return token;
}
/** #624: a tab's close-hold token, random and its own for its life, as the print token is (Fable's review: never shared). */
const closeTokens = new WeakMap<WebContents, string>();
function closeTokenOf(contents: WebContents): string {
  let token = closeTokens.get(contents);
  if (!token) closeTokens.set(contents, (token = randomBytes(16).toString('hex')));
  return token;
}
/** #338: how long a hold lasts unless renewed: a lease lost with no word (its debugger taken) holds prints no longer. */
const PRINT_HOLD_MS = 10 * 60_000;

/** #338: a print the page tried, held: said in the chat in fixed words (none from the page), once an action. */
function notePrint(lease: Lease): void {
  if (lease.printSaid) return;
  lease.printSaid = true;
  lease.deps.note('print', '');
}

/**
 * #635 (S3, S4, N6): a window of the group tried to close itself while held: said once per window a lease, naming that
 * window only as the private rule allows (its address as `from`: a site you keep private names nothing).
 */
function noteMemberClose(lease: Lease, page: WebContents): void {
  if (lease.membersClosing.has(page)) return;
  lease.membersClosing.add(page);
  lease.deps.note('memberClose', '', addressOf(page), page);
}

/**
 * A window of the group's address, for its note, as noteUserTab's `fromPage` (#664 r1, Sonnet's S): a private or off
 * chord's window, or one whose address can't be read, named by nothing.
 */
function addressOf(page: WebContents): string | undefined {
  try {
    return page.isDestroyed() ? undefined : page.getURL();
  } catch {
    return undefined;
  }
}

/** #624: the page tried to close itself while held: said once a lease; the page is left open (Fable's review). */
function noteClose(lease: Lease): void {
  lease.closeHeldAt = Date.now();
  if (lease.closeAsked) return;
  lease.closeAsked = true;
  lease.deps.note('close', '');
}

/**
 * #624: the close hold's deadline in the page's documents (now and new ones), replacing the last. `renew`: never once
 * the lease has ended (its own end sets 0, last). Bounded, failing quietly: the last deadline stays.
 */
async function moveClose(debug: Electron.Debugger, lease: Lease, until: number, renew = false): Promise<void> {
  if (renew && lease.ended) return;
  const added = await command(debug, 'Page.addScriptToEvaluateOnNewDocument', { source: closeUntil(lease.closeToken, lease.closeKey, until), worldName: CLOSE_HOLD_WORLD, runImmediately: true }).catch(() => null);
  const id = scriptId(added);
  if (!id) return;
  if (renew && lease.ended) return void (await command(debug, 'Page.removeScriptToEvaluateOnNewDocument', { identifier: id }).catch(() => undefined));
  const was = lease.closeUntilScript;
  lease.closeUntilScript = id;
  lease.printScripts.set(undefined, [...(lease.printScripts.get(undefined) ?? []), id]);
  if (was) {
    await command(debug, 'Page.removeScriptToEvaluateOnNewDocument', { identifier: was }).catch(() => undefined);
    lease.printScripts.set(undefined, (lease.printScripts.get(undefined) ?? []).filter((x) => x !== was));
  }
}

/** #338: an added script's identifier, from CDP's answer. */
const scriptId = (added: unknown): string | null => {
  const identifier = (added as { identifier?: unknown } | undefined)?.identifier;
  return typeof identifier === 'string' ? identifier : null;
};

/**
 * #338: the hold's deadline moved, in each frame of the tab (its documents now, and new ones): a script in the hold's
 * world that runs at once, replacing the session's last. Each command bounded; a failure leaves the last deadline.
 * `renew`: an action's renewal, never sent once the lease has ended, and one answered after it taken out at once, the
 * lease's own left as they are (Neon's SF1, round 2 of #346). The end's own (0) is sent after, so it's the last to run.
 */
async function moveHold(debug: Electron.Debugger, lease: Lease, until: number, sessions: (string | undefined)[], renew = false, onTimeout?: (sessionId: string | undefined) => void): Promise<void> {
  if (renew && lease.ended) return;
  lease.printHoldUntil = until;
  // #379: a command there that ran out its COMMAND_MS told to the caller (turnOff's hung sessions: Neon's SF1).
  const failed = (sessionId: string | undefined) => (error: unknown) => {
    if (timedOut(error)) onTimeout?.(sessionId);
    return null;
  };
  await Promise.all(
    sessions.map(async (sessionId) => {
      const added = await command(debug, 'Page.addScriptToEvaluateOnNewDocument', { source: printUntil(lease.printToken, until), worldName: PRINT_HOLD_WORLD, runImmediately: true }, sessionId).catch(failed(sessionId));
      const id = scriptId(added);
      if (!id) return;
      if (renew && lease.ended) return void (await command(debug, 'Page.removeScriptToEvaluateOnNewDocument', { identifier: id }, sessionId).catch(() => undefined));
      const was = lease.printUntilScripts.get(sessionId);
      lease.printUntilScripts.set(sessionId, id);
      lease.printScripts.set(sessionId, [...(lease.printScripts.get(sessionId) ?? []), id]);
      if (was) {
        await command(debug, 'Page.removeScriptToEvaluateOnNewDocument', { identifier: was }, sessionId).catch(failed(sessionId));
        lease.printScripts.set(sessionId, (lease.printScripts.get(sessionId) ?? []).filter((x) => x !== was));
      }
    }),
  );
}

/** #338: a lease's print scripts taken out of every session (someone else's attachment, or the lease superseded). */
async function removePrintScripts(debug: Electron.Debugger, lease: Lease): Promise<void> {
  for (const [sessionId, ids] of lease.printScripts) {
    for (const identifier of ids) await command(debug, 'Page.removeScriptToEvaluateOnNewDocument', { identifier }, sessionId).catch(() => undefined);
  }
  lease.printScripts.clear();
  lease.printUntilScripts.clear();
  await dropPrintSession(debug, lease);
}

/** #338: the lease's own session on the page let go (its binding with it). */
async function dropPrintSession(debug: Electron.Debugger, lease: Lease, onTimeout?: () => void): Promise<void> {
  const sessionId = lease.printSession;
  if (!sessionId) return;
  lease.printSession = null;
  await command(debug, 'Target.detachFromTarget', { sessionId }).catch((error: unknown) => {
    // #379: told to the caller (Neon's SF1).
    if (timedOut(error)) onTimeout?.();
  });
}

/** Something caught outside the lease (a popup, the clipboard: tabs.ts, permissions.ts), said in the chat. */
export function noteUserTab(contents: object, what: UserTabNote, detail: string, fromPage?: WebContents): void {
  const lease = leases.get(contents as WebContents);
  if (!lease || lease.ended) return;
  let from: string | undefined;
  try {
    from = fromPage && !fromPage.isDestroyed() ? fromPage.getURL() : undefined;
  } catch {
    from = undefined;
  }
  // A page whose address can't be read: `fromPage` with no `from` (the note names nothing of it: #610 r1, Fable's S2).
  lease.deps.note(what, detail, from, fromPage);
}

/** A download the page started in the window: asked in the chat first (null when no lease: it isn't the assistant's). */
export function askUserTabDownload(contents: object, download: UserTabDownload): Promise<boolean> | null {
  const lease = leases.get(contents as WebContents);
  if (!lease || lease.ended) return null;
  // Revoked (#578 round 1, S3): no one's to ask, so it's refused, as the catch refuses the rest.
  if (lease.revoked) return Promise.resolve(false);
  // The lease stays on while you're asked (its card would die with it): up to CARD_WAIT_MS (Neon's S1 on #150).
  lease.asking++;
  return lease.deps
    .askDownload(download, lease.cancel.signal)
    .catch(() => false)
    .finally(() => void lease.asking--);
}

/** Whose lease is on in this tab now (a chat's gate id), or null. */
export function userLeaseOwner(contents: object): string | null {
  const lease = leases.get(contents as WebContents);
  return lease && !lease.ended ? lease.owner : null;
}

/** Whether the tab's lease was lost since it began (Neon's B1 on #147): nothing more is pressed or typed there. */
export function userLeaseLost(contents: object): boolean {
  return lost.has(contents as WebContents);
}

/**
 * #652: a page that has just joined some tab's group (tabs.ts' recordOpener): every live lease whose group has it now
 * holds it at once, as its begin holds the group's (control/workers.ts' join); one that can't refuses its next action.
 */
export function userTabGroupJoined(page: WebContents): void {
  for (const acted of leased) {
    const lease = leases.get(acted);
    if (!lease || lease.ended || acted === page) continue;
    if ((reachMembers(acted) ?? []).includes(page)) lease.workers.join(page);
  }
}

/** #635: acted tabs whose step under way your input in a window of their group stopped (its lease kept). */
const stoppedByYou = new WeakSet<WebContents>();

/** Whether the step under way here was stopped by your input in a window of its group (its refusal says that). */
export function userStoppedFromMember(contents: object): boolean {
  return stoppedByYou.has(contents as WebContents);
}

/**
 * #635 and #652's one rule (the planner's call on #652's review): your key or click in a window of a leased tab's group.
 * That window's own action goes through: its close is no longer held (its deadline to 0 at once; the in-script check of
 * your activation covers the race). A step under way in the acted tab stops (lost for it), and the chat says so. The
 * hold stays: the lease is never released, what the tab and its group send stays held through the tail, and the lease
 * ends on its own timer (a member page chooses what your click does there, so it's never a lever that turns the hold
 * off: #652 review B2). In the tail only, nothing stops and nothing is said. Returns the acted tabs whose step stopped.
 */
export function userTabMemberInput(page: WebContents): WebContents[] {
  const stopped: WebContents[] = [];
  for (const acted of leased) {
    const lease = leases.get(acted);
    if (acted === page || !lease || lease.ended || !handedOutLeases.has(lease) || !lease.workers.holdsMember(page)) continue;
    void lease.workers.closeRelease(page);
    if (lease.actions > 0) {
      lost.add(acted);
      stoppedByYou.add(acted);
      stopped.push(acted);
    }
  }
  return stopped;
}

/** A lease beginning, for anything that must close itself for it (the vault's menu: Neon's B7 on #147). */
const beginning = new Set<(contents: WebContents) => void>();
export function onUserLease(listener: (contents: WebContents) => void): () => void {
  beginning.add(listener);
  return () => void beginning.delete(listener);
}

/** A lease ended, however (its tail, your hands, Stop, lost): its owner forgets the tab (Claude's B1, round 2). */
const ending = new Set<(contents: WebContents, owner: string) => void>();
export function onUserLeaseEnd(listener: (contents: WebContents, owner: string) => void): () => void {
  ending.add(listener);
  return () => void ending.delete(listener);
}

/** #370: a command that ran out its COMMAND_MS (command()'s own rejection), as against an error answer. */
class CommandTimedOut extends Error {}
const timedOut = (error: unknown): boolean => error instanceof CommandTimedOut;

/** A command within COMMAND_MS, or a rejection (fail closed). */
function command(debug: Electron.Debugger, method: string, params: object = {}, sessionId?: string): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new CommandTimedOut(`${method} took too long`)), COMMAND_MS);
    timer.unref?.();
  });
  return Promise.race([debug.sendCommand(method, params, sessionId), limit]).finally(() => clearTimeout(timer));
}

/**
 * The lease on, for one action of `owner`'s (or joined, if it's that owner's). `busy`: another chat's (E8). `no`: the
 * tab's debugger can't be had (someone's DevTools), Fetch can't be turned on, a frame can't be held, the debugger went
 * meanwhile, or the lease was ended meanwhile: nothing is pressed or typed then.
 */
export async function beginUserAction(contents: WebContents, owner: string, deps: UserTabDeps, going?: string): Promise<UserAction> {
  // #939: a page main is closing is acted in no more; a tab pinned by a window of its group closing waits until it's
  // gone (its last lease's Fetch and debugger are let go of then), bounded by that close.
  if (closing.has(contents)) return NOT_ON('no');
  // Known as under way from here, its wait included: an end meanwhile (your input, its chat's end) cancels it.
  const me = { owner, cancelled: false };
  let mine = starting.get(contents);
  if (!mine) starting.set(contents, (mine = new Set()));
  mine.add(me);
  try {
    // Every pin, however many come one after another (a window of its group, then another).
    for (let pinned = pins.get(contents); pinned; pinned = pins.get(contents)) await pinned.released;
    if (contents.isDestroyed() || closing.has(contents) || me.cancelled) return NOT_ON('no');
    return await begin(contents, owner, deps, me, going);
  } finally {
    mine.delete(me);
  }
}

async function begin(contents: WebContents, owner: string, deps: UserTabDeps, me: { owner: string; cancelled: boolean }, going: string | undefined): Promise<UserAction> {
  // GHSA-282j: a tab tripped (a frame moved on unfollowed while acting): nothing until its page is loaded anew.
  if (tabTripped(contents)) return NOT_ON('no');
  // #607: a tab that can reach another window sharing a site with it acts nowhere: what its script would send through
  // that window goes out there, with no card. Asked at every action (a joined one too, the list loaded by its lease's
  // begin); the gates (userTabReachOpen, the reach gate) keep it so for the lease's whole life: no window joins, nothing
  // goes into the other's site. Where the step is going (back, navigate) counts as the tab's own (#610 r1, Fable's B2:
  // a history or typed load is no navigation a gate sees).
  const reached = (): UserAction | null => {
    const reach = reachConflict(contents, going);
    return reach ? { begun: 'reach', end: () => undefined, reach } : null;
  };
  const join = async (lease: Lease): Promise<UserAction> => {
    if (lease.owner !== owner) return NOT_ON('busy');
    // Revoked, draining (#578 round 1, B1): never joined, so the drain's end stands and nothing more is pressed.
    if (lease.revoked) return NOT_ON('no');
    // A lease whose debugger or hold is gone isn't joined: it's lost (Neon's B1).
    if (!contents.debugger.isAttached()) {
      lose(contents, lease);
      return NOT_ON('no');
    }
    // #608: a worker of its sites that couldn't be held: no action here (fail closed).
    if (lease.workers.failed) return NOT_ON('workers');
    lease.actions++;
    // #642: its frames' document responses held from here until its input's tail is over.
    const held = lease.responses.beginAction();
    lease.held.set(held, false);
    // #635's one rule: a step your input in a window of the group stopped was that step's only: this one goes on.
    lost.delete(contents);
    stoppedByYou.delete(contents);
    if (lease.tailTimer) clearTimeout(lease.tailTimer);
    lease.tailTimer = null;
    lease.going = null;
    // #338: each action hears its own print (Fable's SF1); a long run of actions keeps prints held.
    lease.printSaid = false;
    if (lease.printHoldUntil - Date.now() < PRINT_HOLD_MS / 2) void moveHold(contents.debugger, lease, Date.now() + PRINT_HOLD_MS, [undefined, ...lease.sessions], true);
    // #624: the close held again for this action (its tail had moved the deadline in).
    void moveClose(contents.debugger, lease, Date.now() + PRINT_HOLD_MS, true);
    if (lease.timer) clearTimeout(lease.timer);
    lease.timer = null;
    // Each action tells what must close for it (the vault's menu), not only the lease's first (Neon's S2 on #150).
    for (const listener of beginning) listener(contents);
    const end = actionEnd(contents, lease, held);
    // #608, N3: its shared workers blocked again, before any input.
    if (await lease.workers.actionOn()) return { begun: 'on', end };
    end();
    // #652 (S2, the planner's call 3): a window that joined couldn't be held: this action only, in its own words.
    return NOT_ON(lease.workers.joinRefused ? 'joined' : 'workers');
  };
  const was = leases.get(contents);
  if (was && !was.ended) return reached() ?? join(was);
  // The sites' list first (never loaded at launch), this begin already known as under way: an end meanwhile ends it.
  await reachReady();
  if (contents.isDestroyed() || me.cancelled) return NOT_ON('no');
  const refused = reached();
  if (refused) return refused;
  const action = await withDebugger(contents, () => setUp(contents, owner, deps, me, join));
  // Asked again once the lease is on (#610 r1, Opus's B2): a window that joined the group while it was set up came
  // before any gate held (userTabReachOpen, the navigation gates see a lease only from here). Refused, and let go of.
  const late = action.begun === 'on' ? reached() : null;
  if (!late) return action;
  endUserLease(contents, owner);
  return late;
}

async function setUp(contents: WebContents, owner: string, deps: UserTabDeps, me: { cancelled: boolean }, join: (lease: Lease) => Promise<UserAction>): Promise<UserAction> {
  if (contents.isDestroyed() || me.cancelled) return NOT_ON('no');
  // Asked again in the queue: another begin may have got there first (Neon's B3 on #147).
  const again = leases.get(contents);
  if (again && !again.ended) return join(again);
  const debug = contents.debugger;
  const mine = !debug.isAttached();
  try {
    if (mine) debug.attach('1.3');
  } catch {
    return NOT_ON('no');
  }
  // Chord's own attachment, new: no frame session an earlier one left can be on it (Neon's round 2 on #366).
  if (mine) leftovers.delete(contents);
  const lease: Lease = {
    owner,
    deps,
    sendsUntil: 0,
    sendsUntilMono: 0,
    // Taken alongside the set-up, never on the first action's path (invariant 9: the final check of #150).
    clipboard: takeClipboard(deps),
    // Another lease on whose page has touched the clipboard (a copy heard or being taken, or a rewritten page's), or a
    // put-back under way: what's there now may be that page's.
    startedAmid: [...onLeases].some((l) => !l.ended && (l.pageCopy !== undefined || l.copyPending === true || l.unheard === true)) || puttingNow > 0,
    pageCopy: undefined,
    cancel: new AbortController(),
    asking: 0,
    going: null,
    mine,
    actions: 1,
    ended: false,
    timer: null,
    sessions: new Set(),
    // #642: each held response answered on its own session through `answerSend` (joining `sendsSettled` when closing:
    // #939), never awaited. Failed as an abort (no error page commits: frame-response-hold.ts), and as its page goes.
    responses: new FrameResponses({
      continueResponse: (p) => answerSend(contents, p.responseErrorReason !== undefined ? 'Fetch.continueRequest' : 'Fetch.continueResponse', { requestId: p.requestId }, p.sessionId),
      failResponse: (p) => answerSend(contents, 'Fetch.failRequest', { requestId: p.requestId, errorReason: 'Aborted' }, p.sessionId),
      closing: (sessionId) => sendsGoingFrom(contents, sessionId) || closing.has(contents),
    }),
    held: new Map(),
    workers: null as unknown as WorkerHold,
    tailTimer: null,
    paused: new Set(),
    pending: new Set(),
    frameFailed: false,
    printScripts: new Map(),
    printUntilScripts: new Map(),
    printHoldUntil: Date.now() + PRINT_HOLD_MS,
    printSaid: false,
    closeUntilScript: null,
    closeAsked: false,
    closeHeldAt: 0,
    unloads: false,
    printSession: null,
    selfTarget: null,
    printToken: printTokenOf(contents),
    closeToken: closeTokenOf(contents),
    closeKey: randomBytes(8).toString('hex'),
    membersClosing: new WeakSet(),
    adopt: () => undefined,
    onMessage: () => undefined,
    onDetach: () => undefined,
    onGone: () => undefined,
    onClose: () => undefined,
    onNavigate: () => undefined,
    onStopped: () => undefined,
  };
  let handedOut = false;
  // #608: its sites' background workers, on this debugger, apart from its frames.
  lease.workers = new WorkerHold({
    key: contents,
    // A window of the group going: never said as a frame's (#627's frameGone); a frame of one is, as that window's.
    failFrom: (sessions, said) => failHeldFrom(contents, sessions, said),
    ownSites: () => reachSites(contents),
    send: (method, params, sessionId) => command(debug, method, params ?? {}, sessionId),
    late: timedOut,
    // Its own sites and its group's (S6: a member's workers are taken too).
    sites: () => {
      const sites = reachSites(contents);
      for (const member of reachMembers(contents) ?? []) {
        const theirs = reachSites(member);
        if (!sites || !theirs) return null;
        for (const site of theirs) sites.add(site);
      }
      return sites;
    },
    members: () => reachMembers(contents) ?? [],
    pageOf: (targetId) => {
      try {
        return electronContents?.fromDevToolsTargetId?.(targetId);
      } catch {
        return undefined;
      }
    },
    acting: () => !lease.ended && (lease.actions > 0 || Date.now() < lease.sendsUntil),
    ended: () => lease.ended,
    note: (what) => {
      if (!lease.ended) deps.note(what, '');
    },
    // #635: each window of the group's own close, held as the tab's is: its own token, this lease's entry.
    closeTokenOf: (page) => closeTokenOf(page),
    closeKey: lease.closeKey,
    // S1: never longer than the action's own life (AFTER_MS on), renewed as actions go on.
    closeFar: () => Date.now() + AFTER_MS,
    closeHeld: (page) => noteMemberClose(lease, page),
    unloads: (page, held) => (held ? holdUnloads(page, contents) : releaseUnloads(page, contents)),
    // A window joining now: held as the lease's own close is now (#665 r1, S6): far while an action runs, the tail's end
    // during it, none once idle (its close is its own then, and nothing would say it).
    // None once the lease is over (#665 r2, Opus's N1: a join's late deadline would outlive the end's zero).
    closeNow: () => (lease.ended ? 0 : lease.actions > 0 ? Date.now() + AFTER_MS : lease.sendsUntil > Date.now() ? lease.sendsUntil : 0),
  });
  /** What the action's click sets off, in the page or a frame: caught for the chat (each command bounded). */
  // Every catch on, or none: one that fails (or times out) fails the lease closed, as Fetch does (Neon's B3 on #150).
  // FedCM isn't one: Electron has no FedCM UI, so a page's sign-in request fails by itself (NetworkError), and with the
  // domain on it would wait instead, where dismissing it takes the app down (Electron 45.5, the build's E2E row).
  const token = printTokenOf(contents);
  /** One print script added in the session, kept; the lease ended meanwhile: taken out at once (Opus's S1b). */
  const addPrintScript = async (sessionId: string | undefined, params: object): Promise<string | null> => {
    if (lease.ended) throw new Error('the lease ended');
    const id = scriptId(await command(debug, 'Page.addScriptToEvaluateOnNewDocument', params, sessionId));
    if (!id) return null;
    if (lease.ended) {
      await command(debug, 'Page.removeScriptToEvaluateOnNewDocument', { identifier: id }, sessionId).catch(() => undefined);
      throw new Error('the lease ended');
    }
    lease.printScripts.set(sessionId, [...(lease.printScripts.get(sessionId) ?? []), id]);
    return id;
  };
  /**
   * The binding a frame's hold says a held print through, in the hold's worlds (by name, so in each new document too),
   * with Runtime on so its calls come (Runtime.bindingCalled; Runtime keeps no bodies). In a frame of another process:
   * its own session, the lease's. In the page: the lease's own session on it (printSession), never the page's own.
   */
  const sayPrints = async (sessionId: string) => {
    await command(debug, 'Runtime.enable', {}, sessionId);
    await command(debug, 'Runtime.addBinding', { name: printBinding(token), executionContextName: PRINT_HOLD_WORLD }, sessionId);
  };
  /** The lease's own session on the page, for its binding; none to be had: prints still held there, but not said. */
  const pageSession = async () => {
    const self = (await command(debug, 'Target.getTargetInfo', {}).catch(() => null)) as { targetInfo?: { targetId?: unknown } } | null;
    const targetId = self?.targetInfo?.targetId;
    // #627 r4 (Fable's N): with no top id the top's navigation can't be told, so no lease (fail closed, as pickers).
    if (typeof targetId !== 'string') throw new Error('the page’s own target can’t be read');
    lease.selfTarget = targetId;
    // #627 r2: the page's top frame (its id is the page's target's), for its own navigation taking its frames.
    frameSessionsOf(contents).setTop(targetId);
    const attached = (await command(debug, 'Target.attachToTarget', { targetId, flatten: true }).catch(() => null)) as { sessionId?: unknown } | null;
    if (typeof attached?.sessionId !== 'string') return;
    lease.printSession = attached.sessionId;
    if (lease.ended) return dropPrintSession(debug, lease);
    await sayPrints(attached.sessionId).catch(() => undefined);
    // #624: the page's close held, said through the tab's binding in the close hold's world.
    await command(debug, 'Runtime.addBinding', { name: closeBinding(lease.closeToken), executionContextName: CLOSE_HOLD_WORLD }, attached.sessionId).catch(() => undefined);
  };
  const holdPrints = async (sessionId?: string) => {
    // Ended meanwhile: nothing more turned on (Neon's SF2, round 2 of #346).
    if (lease.ended) return;
    // A frame's binding that can't be had: its prints still held, only not said, as in the page (Fable's nit 2).
    if (sessionId) await sayPrints(sessionId).catch(() => undefined);
    await addPrintScript(sessionId, { source: printHold(token), worldName: PRINT_HOLD_WORLD, runImmediately: true });
    const until = await addPrintScript(sessionId, { source: printUntil(token, lease.printHoldUntil), worldName: PRINT_HOLD_WORLD, runImmediately: true });
    if (until) lease.printUntilScripts.set(sessionId, until);
    await addPrintScript(sessionId, { source: printAsks(token), runImmediately: true });
    // #624: the page's own close, held in its top frame (a frame's close() of its top runs the top's beforeunload).
    if (sessionId === undefined) {
      await addPrintScript(undefined, { source: closeHold(lease.closeToken), worldName: CLOSE_HOLD_WORLD, runImmediately: true });
      lease.closeUntilScript = await addPrintScript(undefined, { source: closeUntil(lease.closeToken, lease.closeKey, lease.printHoldUntil), worldName: CLOSE_HOLD_WORLD, runImmediately: true });
    }
  };
  const catching = async (sessionId?: string) => {
    const pageOn = command(debug, 'Page.enable', {}, sessionId);
    await Promise.all([
      pageOn,
      command(debug, 'Page.setInterceptFileChooserDialog', { enabled: true }, sessionId),
      command(debug, 'WebAuthn.enable', { enableUI: false }, sessionId),
      // Network is on only for the bypass: it keeps no bodies (small buffers).
      // Never once the lease has ended (its bypass back off: C3; Neon's SF2 on #379).
      command(debug, 'Network.enable', NETWORK_BUFFERS, sessionId).then(() => (lease.ended ? undefined : command(debug, 'Network.setBypassServiceWorker', { bypass: true }, sessionId))),
      // #338: a print the page tries is held in this frame's own isolated world while the lease is on (its deadline), and
      // said through the tab's binding; in the documents there now and each new one. After Page.enable (as
      // agents/pickers.ts), each within COMMAND_MS, so a frozen renderer fails the lease closed (Argon's B3). The hold
      // before the page's stub, so no print asks before something answers. Identifiers kept, to take them out at the end.
      pageOn.then(() => holdPrints(sessionId)),
    ]);
  };
  /** #620: the tab's frames in other processes (frame-sends.ts: kept for the tab, across leases). */
  const frames = frameSessionsOf(contents);
  lease.onMessage = (_event, method, params, sessionId) => {
    // #642: a session gone (a frame's, a window of the group's frame's): what it held is no one's to answer.
    if (method === 'Target.detachedFromTarget') {
      const gone = (params as { sessionId?: unknown }).sessionId;
      if (typeof gone === 'string') lease.responses.sessionDetached(gone);
    }
    // #608: a worker's, never a frame's.
    if (lease.workers.onMessage(method, params, sessionId)) return;
    const p = params as { sessionId?: string; waitingForDebugger?: boolean; message?: string; type?: string; url?: string };
    if (!lease.ended && handedOut) {
      if (method === 'Page.fileChooserOpened') return deps.note('file', 'a file picker');
      // #338: a print the page tried, held in a frame (its binding, from its hold's world).
      if (method === 'Runtime.bindingCalled' && (params as { name?: unknown }).name === printBinding(token)) return notePrint(lease);
      // #624: the page tried to close itself: it stayed, what it sends still held; left open after.
      if (method === 'Runtime.bindingCalled' && (params as { name?: unknown }).name === closeBinding(lease.closeToken)) return noteClose(lease);
      // Its frame's address, so a dialog from a site the user keeps private is never said (#348, Argon's SF3).
      // Never Chord's own, which lets the page go on after a question whose frame went (dialog-release.ts).
      if (method === 'Page.javascriptDialogOpening' && isReleaseAlert(contents, p.message)) return;
      // The page's own, or a frame's of the tab: never one of a window just let go of.
      if (method === 'Page.javascriptDialogOpening' && (!sessionId || lease.sessions.has(sessionId))) return deps.note('dialog', `${p.type ?? 'alert'}: “${String(p.message ?? '').slice(0, 120)}”`, typeof p.url === 'string' ? p.url : undefined);
    }
    // #620: a frame of the tab removed, or starting to navigate (it may move into the page's process): what's held from
    // its session, and its own frames', fails now, before its session detaches (which would send it).
    if (method === 'Page.frameDetached' || method === 'Page.frameStartedNavigating') {
      const going = frames.going(method, params, sessionId);
      if (going) failHeldFrom(contents, going);
      return;
    }
    // #627 r3: a commit ends its navigation's epoch (frame-sends.ts).
    if (method === 'Page.frameNavigated') {
      // What the old document's sessions still hold fails as they become gone (Opus's N on #627 r4: a backstop).
      const gone = frames.committed(params, sessionId);
      if (gone.size) failHeldFrom(contents, gone);
      return;
    }
    if (method === 'Target.detachedFromTarget' && p.sessionId) {
      // GHSA-282j: a frame that left in a way Chord can't follow, with what it sends the assistant's. Fail closed: the
      // action stops, it's said, and the tab isn't acted in until its page is loaded anew.
      const how = frames.detached(p.sessionId);
      // #939: not as its page goes (main's close takes its frames).
      if (how && !lease.ended && handedOut && !closing.has(contents) && (lease.actions > 0 || inSendsTail(lease))) {
        onTrip(frames, how, () => {
          tripTab(contents);
          // Said even when the lease has ended meanwhile: the next ask is refused, never unexplained.
          deps.note('frameLeft', '');
          if (lease.ended) return;
          failHeld(contents);
          // Lost once Chromium is done with the detach: torn down inside its message, the app crashed (SIGBUS,
          // Electron 45.5, measured). Tripped meanwhile: nothing more is acted on there.
          setImmediate(() => lose(contents, lease));
        });
      }
      leftovers.get(contents)?.delete(p.sessionId);
      lease.paused.delete(p.sessionId);
      return void lease.sessions.delete(p.sessionId);
    }
    if (method !== 'Target.attachedToTarget' || !p.sessionId) return;
    // #338: the lease's own session on the page (printSession), not a frame.
    if ((params as { targetInfo?: { targetId?: string } }).targetInfo?.targetId === lease.selfTarget && lease.selfTarget) return;
    const frame = p.sessionId;
    // A dedicated worker: run at once, during the lease or as it lets go; never left waiting (it would stall the page's
    // feature until a reload: Claude's B1, round 2 of #150). What it sends is paused in its page's own Fetch session
    // (Electron 45.5: the final check of #150; a worker's session has no Fetch at all), so it's held as the page's is.
    if ((params as { targetInfo?: { type?: string } }).targetInfo?.type === 'worker') {
      // #939: never once the page is going (it waits for good).
      if (p.waitingForDebugger && !closing.has(contents)) void command(debug, 'Runtime.runIfWaitingForDebugger', {}, frame).catch(() => undefined);
      return;
    }
    // #620: known for the tab, whichever lease holds it (an ended one's frames are the next lease's leftovers).
    frames.attached(frame, (params as { targetInfo?: { targetId?: string } }).targetInfo?.targetId, sessionId);
    // Ended already (cancelled while it's set up): not held, but known, so its cleanup can hand it on if auto-attach
    // can't be turned off (leftovers).
    if (lease.ended) {
      lease.sessions.add(frame);
      // Still paused: whoever holds it next runs it (#359, Opus's nit 2).
      if (p.waitingForDebugger) lease.paused.add(frame);
      // Left for the next lease at once, as release() left the others: one that begins now holds it in its set-up,
      // before it answers (Neon's SF-3 on #366).
      leaveFor(contents, frame, Boolean(p.waitingForDebugger));
      return;
    }
    holdFrame(frame, Boolean(p.waitingForDebugger));
  };
  /**
   * A frame in another process: its requests held (and its own frames attached) before it runs; one that can't be held
   * stays paused at its start (a blank frame), never running unheld (fail closed: Claude's S3). One there as the lease
   * begins that can't be held: no lease (Neon's S3, round 2).
   */
  const holdFrame = (frame: string, waiting: boolean) => {
    lease.sessions.add(frame);
    if (waiting) lease.paused.add(frame);
    // This lease's now: no other takes it on from leftovers (Neon's SF-3 on #366).
    leftovers.get(contents)?.delete(frame);
    const ready = (async () => {
      try {
        await command(debug, 'Fetch.enable', { patterns: FRAME_PATTERNS }, frame);
        // Ended meanwhile: its auto-attach never turned on again after the lease let go (Neon's nit B on #366).
        if (lease.ended) return;
        await command(debug, 'Target.setAutoAttach', AUTO_ATTACH, frame);
        // Ended meanwhile: nothing more turned on there (Neon's SF2, round 2 of #346).
        if (lease.ended) return;
        // What the frame's page sets off, caught too, before it runs. Page is on as it's asked: one that runs already may
        // have been on its way before that, unseen, so every frame is going until the tab stops.
        const caught = catching(frame);
        if (!waiting && !contents.isDestroyed() && navigationUnderWay(contents)) failHeldFrom(contents, frames.loadingAtBegin());
        await caught;
      } catch {
        // A frame gone meanwhile (detached: no longer the lease's) isn't one that can't be held (Opus's note on #366).
        if (!handedOut && lease.sessions.has(frame)) lease.frameFailed = true;
        return;
      }
      // #939: never once the page is going (it waits for good).
      if (waiting && !lease.ended && !closing.has(contents)) {
        lease.paused.delete(frame);
        await command(debug, 'Runtime.runIfWaitingForDebugger', {}, frame).catch(() => undefined);
      }
    })();
    lease.pending.add(ready);
    void ready.finally(() => lease.pending.delete(ready));
  };
  lease.adopt = (frame, waiting) => {
    if (!lease.ended && !lease.sessions.has(frame)) holdFrame(frame, waiting);
  };
  // The debugger let go (DevTools took it, a detach) or the page's renderer went: lost, never failing open. While it's
  // still being set up, only ended: the set-up gives up and cleans up itself (Neon's B4, round 3 of #147).
  lease.onDetach = () => {
    // #642: what its frames held went with the debugger (Chromium resumed it): nothing to answer.
    lease.responses.clear();
    // Its frame sessions went with it: none left for a later lease, on a new attachment (Neon's SF-1 on #366).
    leftovers.delete(contents);
    // #627 r2 (both reviewers' N): and from the tab's frame record. Not while the page is going (#939: its close reads it).
    if (!closing.has(contents)) frames.clear();
    if (handedOut) lose(contents, lease);
    else lease.ended = true;
  };
  lease.onGone = lease.onDetach;
  lease.onClose = () => failHeld(contents);
  lease.onNavigate = () => lease.workers.refresh();
  debug.on('detach', lease.onDetach);
  contents.on('render-process-gone', lease.onGone);
  // #608, N1: the page closing itself: what's held fails, best effort (#624); Chord's own closes fail it first (tabs.ts' destroy).
  contents.on('close' as 'destroyed', lease.onClose);
  contents.on('did-frame-navigate', lease.onNavigate);
  // #633: the tab's unload waits on what it sent, so a close with no beforeunload (another process's) is held as it goes.
  holdUnloads(contents, contents);
  lease.unloads = true;
  // #627 r3: no navigation under way anywhere in the tab (the browser's own word, nothing loading now): one that never
  // committed is over. And so as the lease begins (the tab's record outlives leases: nothing listened in between).
  lease.onStopped = () => {
    if (!contents.isDestroyed() && !contents.isLoading?.()) frames.stopped();
  };
  contents.on('did-stop-loading', lease.onStopped);
  // A tab loading as the lease begins: its navigation may be under way unseen (#627 r4, Fable's N, M3): every frame
  // going until it stops (fail closed).
  if (!contents.isDestroyed() && contents.isLoading?.()) frames.loadingAtBegin();
  else lease.onStopped();
  // The hold listens before Fetch is on: nothing paused in between is left without an answer (Neon's B1, round 2).
  // Until it's handed out, what the page sends is its own (the action's input hasn't gone): it goes.
  holdSends(contents, true);
  // During an action and TAIL_MS after it, what the tab sends is the assistant's: held and asked about. Then, or once
  // the lease ends (your hands, Stop), yours.
  sendHoldDeps(contents, {
    ...deps,
    // A new request: the assistant's only in an action or its tail. No request (a card being settled, sends.ts): still
    // the assistant's while the lease lives, so an Allow after the tail sends what it held (Neon's B4 on #150).
    whose: (request) =>
      lease.ended || !handedOut
        ? 'user'
        : lease.revoked
          ? // Revoked: no one's to ask, so it fails, through the drain (#578), and while a step under way at the revoke
            // still settles (round 1, B2); yours after both.
            Date.now() < lease.revoked.drainUntil || lease.actions > 0
            ? 'none'
            : 'user'
          : !request || lease.actions > 0 || Date.now() < lease.sendsUntil
            ? 'agent'
            : 'user',
    // #608: the card says when the site's background worker, or a window of the group, sends: not the page.
    by: (sessionId) => lease.workers.by(sessionId),
    leaving: (url) =>
      !lease.ended &&
      lease.going !== null &&
      (lease.actions > 0 || Date.now() < lease.sendsUntil) &&
      (deps.siteOfPage(url) !== lease.going.site || (lease.going.https && /^http:/i.test(url))),
    // #620: a frame going with a send held: said.
    frameGone: (sessionId) => {
      if (lease.ended) return;
      const member = lease.workers.memberOf(sessionId);
      if (!member) return deps.note('frameGone', '');
      if (!member.frames.onlyLoading(sessionId)) deps.note('memberFrame', '', addressOf(member.page), member.page);
      else if (lease.workers.sayLoading(member.page)) deps.note('memberLoading', '', addressOf(member.page), member.page);
    },
    framesOf: (sessionId) => lease.workers.memberOf(sessionId)?.frames,
    frameResponses: lease.responses,
  });
  debug.on('message', lease.onMessage);
  // #608: the service workers' list asked for now, so it's in by the time the workers are taken.
  lease.workers.start();
  const giveUp = async (begun: 'no' | 'workers' = 'no'): Promise<UserAction> => {
    lease.ended = true;
    debugOff(contents, lease);
    // What's held fails before the detach (#322: Chromium resumes what a detaching client paused).
    failHeld(contents);
    await turnOff(contents, lease);
    unholdSends(contents);
    return NOT_ON(begun);
  };
  try {
    await command(debug, 'Fetch.enable', { patterns: PATTERNS });
    await command(debug, 'Target.setAutoAttach', AUTO_ATTACH);
    // Frames an earlier lease left attached on someone else's debugger (its auto-attach couldn't be turned off): never
    // announced again, and running with Fetch off, so held again here, or no lease (the factory's sim, seed 87).
    for (const [frame, waiting] of leftovers.get(contents) ?? []) if (!lease.sessions.has(frame)) holdFrame(frame, waiting);
    leftovers.delete(contents);
    // Frames already there: attached as setAutoAttach answers (and theirs, as they come); held before any input.
    while (lease.pending.size) await Promise.all([...lease.pending]);
    await pageSession();
    await catching();
  } catch {
    return giveUp();
  }
  // #608: its sites' workers held (and its shared workers blocked for this action), before any input; one that can't
  // be: no action here.
  // Gone or ended while it was set up: never handed out with nothing on (Neon's B1 and B2, round 2).
  // A window of a group main began closing meanwhile (#965): no action in it either. These two are early exits only,
  // sparing workers.begin; the check in the handout's own tick, below, is the one that keeps it out.
  if (lease.ended || lease.frameFailed || me.cancelled || closing.has(contents) || contents.isDestroyed() || !debug.isAttached()) return giveUp();
  if (!(await lease.workers.begin()) && !lease.ended && !me.cancelled) return giveUp('workers');
  if (lease.ended || lease.frameFailed || me.cancelled || closing.has(contents) || contents.isDestroyed() || !debug.isAttached()) return giveUp();
  // Test only (#652's B1 row): a pause between the begin's reads of the group and the handout, for a window to join
  // in. Never in a packaged build (#665 r1, N3: `app.isPackaged`).
  const pause = unpackaged() ? Number(process.env['CHORD_TEST_HANDOUT_DELAY_MS'] ?? 0) : 0;
  if (pause > 0) await new Promise((done) => setTimeout(done, Math.min(pause, 10_000)));
  // #652 (B1): a window that joined the group while this lease was set up (its hook sees only leases handed out): held
  // first; the last read and the handout in one tick.
  for (let round = 0; lease.workers.unheld(); round++) {
    if (round >= 3 || !(await lease.workers.topUp())) return giveUp('workers');
    if (lease.ended || me.cancelled || contents.isDestroyed() || !debug.isAttached()) return giveUp();
  }
  // #965: a window of a group main began closing while this was set up: never handed out; read in the handout's tick.
  if (closing.has(contents)) return giveUp();
  handedOut = true;
  handedOutLeases.add(lease);
  lost.delete(contents);
  stoppedByYou.delete(contents);
  leases.set(contents, lease);
  leased.add(contents);
  for (const l of onLeases) if (l.ended) onLeases.delete(l);
  onLeases.add(lease);
  if (copyUnheard.has(contents)) lease.unheard = true;
  // A page with unsaved changes stays put: the action hears it (its move didn't happen).
  contents.on('will-prevent-unload', onUnload);
  for (const listener of beginning) listener(contents);
  // #642: its frames' document responses held from here (its input's tail: agentActed).
  const held = lease.responses.beginAction();
  lease.held.set(held, false);
  return { begun: 'on', end: actionEnd(contents, lease, held) };
}

/** #642: Chord acted in a leased page (control/input.ts, control/page.ts): each action under way there, its tail from now. */
onAgentActed((contents) => {
  const lease = leases.get(contents as WebContents);
  if (!lease || lease.ended) return;
  for (const held of lease.held.keys()) {
    held.inputSent();
    lease.held.set(held, true);
  }
});

/** One action's end, for the lease it began on only, once (Neon's B3, round 3 of #147). */
function actionEnd(contents: WebContents, lease: Lease, held: HeldAction): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const acted = lease.held.get(held) === true;
    lease.held.delete(held);
    // #642: its part in holding frames' responses over: at once on a lease that's gone (what ended it let them go).
    if (leases.get(contents) !== lease || lease.ended) return held.end();
    endAction(contents, lease);
    // Align with `sendsUntil` (set in `endAction` when `actions` reaches 0) as well as any action that acted itself:
    // called after `endAction` sets `sendsUntilMono` so `FrameResponses`' monotonic timer never expires while
    // `inSendsTail` is still true (never inside the GHSA-282j tripwire's window). An unacted step ending while another
    // action stays open needs no tail of its own.
    if (acted || (lease.actions === 0 && !lease.revoked)) held.inputSent();
    held.end();
  };
}

/**
 * #624: the close hold's own cancel comes here too, its word (the binding) on another channel, in either order: the
 * page's "unsaved changes" said a moment later, unless its close was held meanwhile (then it's that close, said so).
 */
const UNLOAD_SETTLE_MS = 250;
function onUnload(this: WebContents): void {
  unloadKept(this);
}
function unloadKept(contents: WebContents): void {
  const lease = leases.get(contents);
  // #939: a page main is closing is let go of, never said to have stayed.
  if (!lease || lease.ended || closing.has(contents)) return;
  const at = Date.now();
  setTimeout(() => {
    if (lease.closeHeldAt >= at - UNLOAD_SETTLE_MS) return;
    if (leases.get(contents) === lease) noteUserTab(contents, 'unload', 'the page has unsaved changes, so it stayed');
  }, UNLOAD_SETTLE_MS).unref?.();
}

/**
 * The page copied (its copy or cut event, from the page preload: execCommand('copy') on the click's activation isn't a
 * permission): what it put there is taken a moment later, once it's written, to know it again (Claude's B2, round 2 of
 * #150). Your own copy never comes here: your key ends the lease first. One taking at a time (#560 round 1, Opus): a
 * report while one is under way puts it off another moment (round 2, SF1: the last copy is the one taken), up to
 * COPY_SETTLE_MAX_MS from the first, so a page that copies in a loop takes one taking's timer at a time.
 *
 * Each copy is reported twice (preload/copy-report.ts). On most pages the second report comes within the first's moment,
 * so there's one snapshot. A page listener slower than that has two: the first may hold what was there before the page
 * wrote, until the second replaces it. It's taken all the same, since the second report may never come (the page gone).
 * The two can overlap, so an older taking that ends later is dropped (#653). One that's only followed by another is
 * kept: a page that copies in a loop would otherwise never have a copy to know it by.
 */
export function userTabCopied(contents: object): void {
  const lease = leases.get(contents as WebContents);
  if (!lease || lease.ended) return;
  if (lease.copyPending) {
    lease.copyAgain = true;
    return;
  }
  lease.copyPending = true;
  const taking = (lease.copyTakings = (lease.copyTakings ?? 0) + 1);
  const first = Date.now();
  const settle = () =>
    new Promise<void>((done) => {
      const timer = setTimeout(done, COPY_SETTLE_MS);
      timer.unref?.();
    });
  // Taken a moment after the last report (once it's written); a put-back meanwhile waits for it.
  lease.copying = (async () => {
    do {
      lease.copyAgain = false;
      await settle();
    } while (lease.copyAgain && Date.now() - first < COPY_SETTLE_MAX_MS);
  })().then(async () => {
    lease.copyPending = false;
    // Your own input ended the lease meanwhile: what's there is yours (#374, Neon's B2a).
    if (lease.userEnded) return;
    const copy = await takeClipboard(lease.deps);
    // A newer taking that couldn't be read (undefined) counts as the one kept too, so an older good one that ends after it
    // is dropped, and nothing is put back: as when the older ends first, and never anything wrong.
    if (lease.userEnded || taking < (lease.copyTaken ?? 0)) return;
    lease.copyTaken = taking;
    lease.pageCopy = copy;
  });
}

/**
 * #560 round 1, B1: the tab's top document rewrote itself (`document.open()`), so its copy report, put back after, may
 * no longer be first: the page can stop a copy event before it. Until the top frame has another document, any change
 * of the clipboard during a lease there is taken as the page's and put back (a copy of yours in another app meanwhile
 * too, said as put back).
 */
const copyUnheard = new WeakSet<object>();

export function userTabCopyUnheard(contents: object): void {
  copyUnheard.add(contents);
  const lease = leases.get(contents as WebContents);
  if (lease && !lease.ended) lease.unheard = true;
}

/** The tab's top frame has another document: its copy report is heard again, from the next lease on (round 2, NB1). */
export function userTabNewDocument(contents: object): void {
  copyUnheard.delete(contents);
}

/** How long after the page's copy event its copy is on the clipboard. */
const COPY_SETTLE_MS = 50;
/** How long reports coming one after another can put off the taking, from the first. */
const COPY_SETTLE_MAX_MS = 1000;

async function takeClipboard(deps: UserTabDeps): Promise<unknown> {
  try {
    return await deps.clipboard?.snapshot();
  } catch {
    return undefined;
  }
}

/**
 * The page's copy, put back to what was there as the lease began: as each action ends, and as the lease ends unless by
 * your own input (Neon's B6 on #150). Only if the page copied, and only while what's there is still the page's copy:
 * anything you copied since (in the chat, another app) is yours (Claude's B2, round 2 of #150). What can't be put back
 * (files) is left as it is, and said.
 */
function putBackClipboard(contents: WebContents, lease: Lease): Promise<void> {
  // One at a time (#374, Neon's B2b): a step's and the lease's end at once never both put back, or both say so.
  puttingNow++;
  const next = (lease.putting ?? Promise.resolve()).then(() => putBackOnce(contents, lease));
  lease.putting = next;
  void next.finally(() => void puttingNow--);
  // Known while it runs, even once the lease is gone (Stop, its tail): your own input then still reaches it, and what
  // you copy is yours (#374, Neon's SF-1, round 2).
  let running = puttingBack.get(contents);
  if (!running) puttingBack.set(contents, (running = new Set()));
  running.add(lease);
  void next.finally(() => {
    running.delete(lease);
    if (!running.size && puttingBack.get(contents) === running) puttingBack.delete(contents);
  });
  return next;
}

/** #374: the leases whose put-back is under way, per tab (their lease may have ended already). */
const puttingBack = new WeakMap<WebContents, Set<Lease>>();

async function putBackOnce(contents: WebContents, lease: Lease): Promise<void> {
  await lease.copying;
  const clipboard = lease.deps.clipboard;
  const start = await lease.clipboard;
  // Your own input ended the lease meanwhile: the clipboard is yours (#374, Neon's B2a), after every wait.
  if (lease.userEnded || start === undefined || !clipboard) return;
  // Claimed: a put-back after this one finds none (#374).
  const page = lease.pageCopy;
  lease.pageCopy = undefined;
  try {
    // A page whose copy report can't be trusted (#560 round 1, B1): a clipboard changed since the lease began is the
    // page's, and put back, whatever was heard (round 2, NB2: a copy let through first, then one stopped), and though
    // the page went elsewhere meanwhile (NB1: the lease keeps it).
    if (lease.unheard || copyUnheard.has(contents)) {
      if ((await clipboard.same(start)) || lease.userEnded) return;
      // Its start taken while another lease was on (#560 round 4, Fable's S): it may be another tab's page's copy, never
      // put back as yours. Said as changed, once: check before pasting.
      if (lease.startedAmid) {
        if (!lease.changeSaid) {
          lease.changeSaid = true;
          lease.deps.note('clipboard', 'changed');
        }
        return;
      }
      const restored = await clipboard.restore(start);
      // Not put back (files): said once a lease (#560 round 3), never at each put-back after.
      if (!restored) {
        if (lease.changeSaid) return;
        lease.changeSaid = true;
      }
      lease.deps.note('clipboard', restored ? 'put back' : 'not put back');
      return;
    }
    if (page === undefined) {
      // Changed with no copy the page's top frame saw (a frame's copy, or yours elsewhere): never put back, but said once,
      // to check before pasting (the final check of #150).
      if (!lease.changeSaid && !(await clipboard.same(start)) && !lease.changeSaid && !lease.userEnded) {
        lease.changeSaid = true;
        lease.deps.note('clipboard', 'changed');
      }
      return;
    }
    if (!(await clipboard.same(page)) || (await clipboard.same(start)) || lease.userEnded) return;
    const restored = await clipboard.restore(start);
    // Not put back: said so, and never again as changed after (#374, Neon's SF-2, Opus's N-A).
    if (!restored) lease.changeSaid = true;
    lease.deps.note('clipboard', restored ? 'put back' : 'not put back');
  } catch {
    // Unreadable now: left as it is.
  }
}

/**
 * #348: the clipboard put back now, while the action is still on: its step's result, built next, then says what
 * happened to it (Argon's point: at the action's end, after the result, the copying step never heard it). The action's
 * end then finds nothing more to do.
 */
export async function userTabPutBack(contents: WebContents): Promise<void> {
  const lease = leases.get(contents);
  if (lease && !lease.ended) await putBackClipboard(contents, lease);
}

/** navigate or back is going to `url` (M2e-2c): until the action ends, the page going on to another site asks. */
export function userTabGoing(contents: WebContents, url: string): void {
  const lease = leases.get(contents);
  if (lease && !lease.ended) lease.going = { site: lease.deps.siteOfPage(url), https: /^https:/i.test(url) };
}

/** The action's done: the lease ends AFTER_MS after the last one, once nothing's held (or CARD_WAIT_MS on). */
function endAction(contents: WebContents, lease: Lease): void {
  lease.actions = Math.max(0, lease.actions - 1);
  // Revoked meanwhile: the drain's own timer ends it (#578 round 1: never a second).
  if (lease.revoked) return;
  void putBackClipboard(contents, lease);
  if (lease.actions > 0) return;
  // Where it went stays held through the tail (Neon's SF3 on #151): leaving() checks the time.
  const started = Date.now();
  lease.sendsUntil = started + TAIL_MS;
  lease.sendsUntilMono = performance.now() + TAIL_MS;
  // #624: the page's close held as long as what it sends is (its unload's sends after that are its own).
  void moveClose(contents.debugger, lease, lease.sendsUntil, true);
  // #635: the group's windows' closes too, held as long as what they send is (their renewal stopped first: #664 r1).
  lease.workers.closeStop();
  void lease.workers.closeMove(lease.sendsUntil);
  // #608, N3: the shared workers send as ever once the tail is over (not at the lease's end, up to CARD_WAIT_MS on).
  lease.tailTimer = setTimeout(() => {
    lease.tailTimer = null;
    if (!lease.ended && lease.actions === 0) lease.workers.actionOff();
  }, TAIL_MS);
  lease.tailTimer.unref?.();
  const later = () => {
    lease.timer = null;
    if (lease.ended || lease.actions > 0) return;
    if ((holding(contents) || lease.asking > 0) && Date.now() - started < CARD_WAIT_MS) {
      lease.timer = setTimeout(later, 250);
      lease.timer.unref?.();
      return;
    }
    void release(contents, lease, true);
  };
  lease.timer = setTimeout(later, AFTER_MS);
  lease.timer.unref?.();
}

/** A lease on in this contents (or its tail, or its catch). */
const leasedNow = (contents: WebContents): boolean => {
  const lease = leases.get(contents);
  return Boolean(lease && !lease.ended);
};

/**
 * #608 (#618 r1, B2): a page of a lease's group is going (Chord closes it: tabs.ts' destroy): what's held from it fails
 * first, while the debugger that holds it is still on (its detach would send it). Its own close is the lease's to hear.
 */
export function userTabMemberGoing(page: WebContents): void {
  for (const contents of leased) {
    const lease = leases.get(contents);
    if (lease && !lease.ended && contents !== page) lease.workers.memberGoing(page);
  }
}

/**
 * #607, Opus's B3: a window opened by any page of a group while one of them is being acted in is never opened: the acted
 * tab could reach it by its name. Its own popups are caught as ever (tabs.ts); this is the rest of its group's. True if
 * it's refused (said in the acted tab's chat).
 */
export function userTabReachOpen(contents: WebContents, url: string, yours = false): boolean {
  if (!anyUserLease()) return false;
  // Your own click or key in that page just now (#610 r1, Fable's B6, as #605 r2's SF2): yours opens, unless it's to a
  // site an acted tab has, or no web address (nothing to tell it by).
  const site = yours ? reachSiteOf(url) : null;
  // No group can be known (#610 r1, Opus's N4): any lease on counts as this group's.
  for (const member of reachMembers(contents) ?? [...leased]) {
    if (!leasedNow(member)) continue;
    if (site && reachSites(member)?.has(site) === false) continue;
    // In #607's words, not a popup's (#610 r1, Opus's N2): it's a window the acted tab could reach.
    noteUserTab(member, 'reachOpen', url.slice(0, 4096), contents);
    return true;
  }
  return false;
}

/**
 * #607, Opus's B4: while the assistant acts in a tab, none of its frames goes to a site a page of its group has (that
 * page's own moves, and its group's, are #605's gate: tabs.ts' guardRelatedNavigations, which asks this too). True if
 * it's refused (said in its chat).
 */
export function userTabReachNavigation(contents: WebContents, url: string, as = url): boolean {
  if (!leasedNow(contents)) return false;
  const members = reachMembers(contents);
  if (members && !members.length) return false;
  // Fail closed (#610 r1, Opus's N3, N4): no group known, no site for a web address (the list didn't load), a member's
  // frames that can't be read, or an about: address whose initiator can't be read (`as`, by the origin it will have: r3).
  const site = reachSiteOf(as);
  if (members && reachSiteKnown(as) && !reachUnknown(as) && (!site || !members.some((m) => reachSites(m)?.has(site) ?? true))) return false;
  // Its own move, said as its own (#610 r1, Fable's S1).
  noteUserTab(contents, 'reachSelf', url.slice(0, 4096));
  return true;
}

/**
 * #607, Opus's S2 on #610: while the assistant acts in a tab, no page of its group goes to a site the acted tab has,
 * whoever starts it (your click there too: #605's exemptions for yours are for its own site's moves, not this). True if
 * it's refused (said in the acted tab's chat). Fails closed: no group known, no site for a web address, the acted tab's
 * frames unreadable.
 */
export function userTabReachMember(contents: WebContents, url: string, as = url): boolean {
  if (!anyUserLease()) return false;
  // By the origin its document will have (`as`: an about: address the initiator's, #610 r3); one that can't be known,
  // as any site's.
  const known = reachSiteKnown(as) && !reachUnknown(as);
  const site = reachSiteOf(as);
  if (known && !site) return false;
  for (const acted of reachMembers(contents) ?? [...leased]) {
    if (!leasedNow(acted)) continue;
    const sites = reachSites(acted);
    if (known && sites && !sites.has(site!)) continue;
    noteUserTab(acted, 'reach', url.slice(0, 4096), contents);
    return true;
  }
  return false;
}

/**
 * S20 (#578; plan.md's *Revoking*, B1, SF-A, SF-B): the owner's right to act in the tab ended (*Stop sharing*, *Read
 * only*, Stop), never by your own input in the page (that's endUserLease without an owner, which ends a drain at once;
 * Chord's reserved keys are never your input: #557, which must merge before SHARED_ACTING_RELEASED goes on). The lease
 * **drains** instead of ending, so the tail never opens:
 * - what was held fails now, and its cards come down;
 * - what the page sends fails (`whose()` answers 'none') until TAIL_MS after the agent's last input; or, with a step
 *   under way or anything held at the revoke, until TAIL_MS after the revoke (SF-A); then it's yours;
 * - the catch (pickers, passkeys, popups, downloads, the clipboard) goes on until AFTER_MS after the agent's last input
 *   (SF-B), and the lease ends then, its clipboard put back.
 * Only the owner's lease, and its begins under way; another's is left alone.
 */
export function revokeUserLease(contents: WebContents, owner: string): void {
  for (const begin of starting.get(contents) ?? []) if (begin.owner === owner) begin.cancelled = true;
  const lease = leases.get(contents);
  if (!lease || lease.ended || lease.owner !== owner || lease.revoked) return;
  const now = Date.now();
  const underWay = lease.actions > 0 || holding(contents);
  // The agent's last input: now if a step is under way, else its last action's end (sendsUntil is that and TAIL_MS).
  const lastInput = lease.actions > 0 ? now : lease.sendsUntil - TAIL_MS;
  lease.revoked = { drainUntil: underWay ? now + TAIL_MS : Math.max(now, lease.sendsUntil) };
  // A step under way hears it as lost (deep.held() goes false), as release() does (round 1, B2).
  if (lease.actions > 0) lost.add(contents);
  // #642: a frame's held response fails, and so does every one through the drain (before failHeld, which would end
  // the window with no drain).
  lease.responses.revoke(Math.max(0, lease.revoked.drainUntil - now));
  // Its download cards come down (round 1, S3), and what was held fails.
  lease.cancel.abort();
  failHeld(contents);
  if (lease.timer) clearTimeout(lease.timer);
  lease.timer = setTimeout(
    () => {
      lease.timer = null;
      void release(contents, lease, true);
    },
    Math.max(0, lastInput + AFTER_MS - now, lease.revoked.drainUntil - now),
  );
  lease.timer.unref?.();
}

/**
 * The lease ends now. With an `owner` (that chat's acting ended: Stop, a new chat, the chord off): only that chat's
 * lease, and its begins under way; another chat's is left alone. Without (your key, click or page move: F1): whoever's
 * it is. What's held for the assistant fails (its card comes down); nothing of yours is held from here.
 */
export function endUserLease(contents: WebContents, owner?: string): void {
  for (const begin of starting.get(contents) ?? []) if (owner === undefined || begin.owner === owner) begin.cancelled = true;
  // Your own input: a put-back still under way for a lease that's gone (Stop, its tail) leaves what you copy as yours
  // (#374, Neon's SF-1, round 2).
  if (owner === undefined) for (const ending of puttingBack.get(contents) ?? []) ending.userEnded = true;
  const lease = leases.get(contents);
  if (!lease || lease.ended) return;
  if (owner !== undefined && lease.owner !== owner) return;
  // Draining (#578 round 1, S4): only your own input ends it sooner; the owner's own end waits for the drain's.
  if (owner !== undefined && lease.revoked) return;
  // The clipboard is put back unless it's your own input ending it (no owner).
  void release(contents, lease, owner !== undefined);
}

/** Lost (the debugger let go, the renderer gone): what was held fails at once, and the action hears it. */
function lose(contents: WebContents, lease: Lease): void {
  if (lease.ended) return;
  lease.ended = true;
  if (lease.timer) clearTimeout(lease.timer);
  lease.timer = null;
  lease.cancel.abort();
  lost.add(contents);
  if (leases.get(contents) === lease) leases.delete(contents);
  onLeases.delete(lease);
  failHeld(contents);
  ended(contents, lease);
  void putBackClipboard(contents, lease);
  if (!contents.isDestroyed()) contents.off('will-prevent-unload', onUnload);
  // #939: its page, or a window of its group, being closed by main: lost now, but Fetch and the debugger stay on until
  // that page is gone.
  if (keptForClose(contents, () => loseOff(contents, lease))) return;
  loseOff(contents, lease);
}

/** A lost lease let go of: Fetch off and the debugger, once nothing closing needs them. */
function loseOff(contents: WebContents, lease: Lease): void {
  // #618 r2: its debugger gone with the page: only its share of the workers' counts let go of.
  if (contents.isDestroyed()) return void (lease.workers.forget(), debugOff(contents, lease));
  // What came to be held since its end (kept for a close) fails before the debugger lets go.
  failHeld(contents);
  // The renderer gone with the debugger still on: Fetch off (Chord's attachment let go of), or the reloaded tab's
  // requests would wait on a hold no one answers (Claude's S1, round 2). The listener stays until then.
  void withDebugger(contents, async () => {
    if (superseded(contents, lease)) return supersededOff(contents, lease);
    try {
      if (!contents.isDestroyed()) contents.debugger.off('detach', lease.onDetach);
      await turnOff(contents, lease);
    } finally {
      debugOff(contents, lease);
      unholdSends(contents);
    }
  });
}

/**
 * #346: the hold's deadline over in every frame at once, as the lease ends, ahead of the debugger queue and the
 * clipboard (your own Print as you take the tab back: Opus's SF-B, round 2). Each bounded, failing quietly; turnOff's
 * ordered one follows. Its script taken out as it answers (it has run in the documents there). Not while another lease
 * is on (it set the deadline).
 */
function letPrintsGo(contents: WebContents, lease: Lease): void {
  if (contents.isDestroyed() || !contents.debugger.isAttached()) return;
  const now = leases.get(contents);
  if (now && now !== lease && !now.ended) return;
  const debug = contents.debugger;
  for (const sessionId of [undefined, ...lease.sessions]) {
    void command(debug, 'Page.addScriptToEvaluateOnNewDocument', { source: printUntil(lease.printToken, 0), worldName: PRINT_HOLD_WORLD, runImmediately: true }, sessionId)
      .then((added) => {
        const identifier = scriptId(added);
        if (identifier) return command(debug, 'Page.removeScriptToEvaluateOnNewDocument', { identifier }, sessionId);
      })
      .catch(() => undefined);
  }
  // #624: the page's close let go of with them (its deadline over), ahead of the queue.
  void command(debug, 'Page.addScriptToEvaluateOnNewDocument', { source: closeUntil(lease.closeToken, lease.closeKey, 0), worldName: CLOSE_HOLD_WORLD, runImmediately: true })
    .then((added) => {
      const identifier = scriptId(added);
      if (identifier) return command(debug, 'Page.removeScriptToEvaluateOnNewDocument', { identifier });
    })
    .catch(() => undefined);
}

/**
 * A lease's frames in other processes left for the next lease (leftovers), each with whether it's still paused. At its
 * end, at once (#359, Neon's SF-R3-1): a lease that begins before this one's cleanup runs (the clipboard's await, the
 * queue) holds them in its set-up, before it answers, never with their deadline over. The cleanup takes them back if
 * it turns auto-attach off first (they're detached then).
 */
function handOn(contents: WebContents, lease: Lease): void {
  for (const frame of lease.sessions) leaveFor(contents, frame, lease.paused.has(frame));
}

/** One frame left for the next lease, still paused or not (paused stays so until one runs it). */
function leaveFor(contents: WebContents, frame: string, waiting: boolean): void {
  const left = leftovers.get(contents) ?? new Map<string, boolean>();
  left.set(frame, left.get(frame) === true || waiting);
  leftovers.set(contents, left);
}

function debugOff(contents: WebContents, lease: Lease): void {
  if (lease.unloads) releaseUnloads(contents, contents);
  lease.unloads = false;
  contents.off('render-process-gone', lease.onGone);
  contents.off('close' as 'destroyed', lease.onClose);
  contents.off('did-frame-navigate', lease.onNavigate);
  if (lease.tailTimer) clearTimeout(lease.tailTimer);
  lease.tailTimer = null;
  contents.off('did-stop-loading', lease.onStopped);
  if (contents.isDestroyed()) return;
  contents.debugger.off('message', lease.onMessage);
  contents.debugger.off('detach', lease.onDetach);
}

function ended(contents: WebContents, lease: Lease): void {
  for (const listener of ending) listener(contents, lease.owner);
}

/**
 * A lease's cleanup that runs once the next lease is already on (it was set up in the queue first): the next one is
 * left alone, and takes over Chord's attachment, to let go of when it ends (Neon's B4, round 3 of #147).
 */
function superseded(contents: WebContents, lease: Lease): boolean {
  const now = leases.get(contents);
  if (!now || now === lease || now.ended) return false;
  now.mine ||= lease.mine;
  return true;
}

/**
 * A lease superseded at its end: its print scripts out (#338: the new lease adds its own and sets the deadline; never
 * left to run in new documents after the new lease ends: Opus's S1a), then its listeners off.
 */
async function supersededOff(contents: WebContents, lease: Lease): Promise<void> {
  if (!contents.isDestroyed()) {
    // #346: its frames in other processes, handed to the lease now on first: auto-attach never announces them to it, so
    // it holds them from here (its scripts and deadline there) and lets them go at its own end (Neon's B2, round 2 =
    // Opus's SF-A). Only then are this lease's scripts taken out.
    const next = leases.get(contents);
    if (next && next !== lease && !next.ended) for (const frame of lease.sessions) next.adopt(frame, lease.paused.has(frame));
    await removePrintScripts(contents.debugger, lease);
    // #608: its workers let go of (the lease now on holds its own).
    await lease.workers.end();
  }
  debugOff(contents, lease);
}

/** Everything the lease turned on, off: Chord's own attachment detached, someone else's left as it was. */
async function turnOff(contents: WebContents, lease: Lease): Promise<void> {
  // #618 r2: gone, or its debugger let go (DevTools, a detach): nothing to send; its share of the workers' counts let go.
  if (contents.isDestroyed()) return lease.workers.forget();
  const debug = contents.debugger;
  if (!debug.isAttached()) return lease.workers.forget();
  // Someone else's attachment can let go while this runs (the lease's own listener is off by now): its frame sessions
  // go with it, so none is left for the next lease (Neon's round 2 on #366).
  let detached = false;
  const onDetach = () => (detached = true);
  debug.on('detach', onDetach);
  try {
    await turnOffAttached(contents, lease, debug, () => detached || !debug.isAttached());
  } finally {
    debug.off('detach', onDetach);
  }
}

async function turnOffAttached(contents: WebContents, lease: Lease, debug: Electron.Debugger, detached: () => boolean): Promise<void> {
  // #370: a session that let a command run out its COMMAND_MS is hung (a page that answers nothing). Only a timeout
  // counts: an error answer (a session gone) is quick anyway. Its commands from then on are sent all at once, in their
  // order, and waited for once (#379, Opus's S1): they run as it answers again, so a page that was only slow (busy, a
  // print dialog) still ends clean, and a hung one costs one COMMAND_MS, never one per command. What answers in the
  // browser process (auto-attach, the lease's own session, Fetch, WebAuthn) is always tried: it answers while the page
  // hangs (Opus's probe on #379).
  const hung = new Set<string | undefined>();
  const markHung = (sessionId: string | undefined) => void hung.add(sessionId);
  /** One command, bounded; its answer (`ok`), an error answer, or a timeout (which marks its session hung). */
  const send = (method: string, params: object, sessionId?: string): Promise<'ok' | 'error' | 'timeout'> =>
    command(debug, method, params, sessionId).then(
      () => 'ok' as const,
      (error: unknown) => {
        if (!timedOut(error)) return 'error' as const;
        markHung(sessionId);
        return 'timeout' as const;
      },
    );
  /** A session's commands in order: one after another while it answers; once it's hung, the rest at once. */
  const inOrder = async (sessionId: string | undefined, commands: [string, object][]): Promise<void> => {
    for (const [i, [method, params]] of commands.entries()) {
      if (hung.has(sessionId)) {
        await Promise.all(commands.slice(i).map(([m, p]) => send(m, p, sessionId)));
        return;
      }
      await send(method, params, sessionId);
    }
  };
  // #608: its workers let go of first, in order (what they held failed already: S9), before the debugger may go.
  await lease.workers.end();
  const everywhere = [undefined, ...lease.sessions];
  // The service worker always back first (C3), whatever ended the lease, before anything else goes; in every session
  // at once (#370).
  await Promise.all(everywhere.map((sessionId) => send('Network.setBypassServiceWorker', { bypass: false }, sessionId)));
  // #338: prints let go in every frame's documents (the hold's deadline over), whoever's attachment: a frame of
  // another site prints again with no reload (Fable's B1). Not in a session that's hung (#370): its deadline went as
  // the lease ended (letPrintsGo), and runs once it answers.
  await moveHold(debug, lease, 0, everywhere.filter((sessionId) => !hung.has(sessionId)), false, markHung);
  // #624: the page's close let go of too (its deadline over), before its scripts come out.
  if (!hung.has(undefined)) await moveClose(debug, lease, 0);
  if (lease.mine) {
    leftovers.delete(contents);
    return void debug.detach();
  }
  // Auto-attach off detaches what it attached; if it can't be turned off, those frames stay attached (and, once Fetch is
  // off there, unheld): the next lease holds them again. Always tried, whatever the page (it answers in the browser
  // process: a hung page's left on would keep every new frame and worker paused for good: both reviewers' B1 on #379);
  // only its own failure or timeout leaves the frames for the next lease. The lease's own session on the page, and its
  // binding, gone (#338; always: Opus's S2 on #379). Every session's catches at once (#370), each in its own order:
  // Fetch off first.
  const [off] = await Promise.all([
    send('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }).then((answer) => answer === 'ok'),
    dropPrintSession(debug, lease, () => markHung(undefined)),
    ...[...lease.sessions, undefined].map((sessionId) =>
      inOrder(sessionId, [
        ['Fetch.disable', {}],
        ['Network.disable', {}],
        // #338: Page.disable leaves scripts to run in new documents: taken out (Argon's SF2), and the binding off.
        // Documents they ran in keep them, asking each time, and nothing holds their print outside a lease (its
        // deadline is over).
        ...(lease.printScripts.get(sessionId) ?? []).map((identifier): [string, object] => ['Page.removeScriptToEvaluateOnNewDocument', { identifier }]),
        ...(sessionId
          ? ([
              ['Runtime.removeBinding', { name: printBinding(printTokenOf(contents)) }],
              ['Runtime.disable', {}],
            ] as [string, object][])
          : []),
        ['Page.disable', {}],
        ['WebAuthn.disable', {}],
        ['Page.setInterceptFileChooserDialog', { enabled: false }],
      ]),
    ),
  ]);
  if (off) {
    leftovers.delete(contents);
    return;
  }
  if (detached()) return void leftovers.delete(contents);
  // Still attached, and left for the next lease. One still paused runs now, its catches off (the lease is over: it's
  // yours), never left blank until a later lease (Neon's SF-2 on #366). At once, in each (one COMMAND_MS in all), and
  // always tried (#379, both reviewers' B2): one whose run didn't answer stays paused, for the next lease to run (a run
  // on a frame that's running is nothing).
  const ran = [...lease.paused];
  const answers = await Promise.all(ran.map((frame) => send('Runtime.runIfWaitingForDebugger', {}, frame)));
  const running = ran.filter((_, i) => answers[i] === 'ok');
  // Only those it ran: one announced meanwhile stays paused, for the next lease (Neon's round 2 on #366).
  for (const frame of running) lease.paused.delete(frame);
  if (detached()) return void leftovers.delete(contents);
  handOn(contents, lease);
  // Left as running, only if it ran and is still there: a frame gone meanwhile is never put back (Neon's round 2 on
  // #366).
  for (const frame of running) if (lease.sessions.has(frame)) leftovers.get(contents)?.set(frame, false);
}

/** `putBack`: the clipboard too (every end but your own input's). */
async function release(contents: WebContents, lease: Lease, putBack: boolean): Promise<void> {
  if (lease.ended) return;
  // Ended first: from here what the tab sends is yours (whose() says 'user'), and what was held for the assistant
  // fails now. The hold keeps answering until Fetch is off, so nothing of yours waits (Neon's B4 on #147).
  lease.ended = true;
  // Your own input: the clipboard is yours from here (#374, Neon's B2a).
  if (!putBack) lease.userEnded = true;
  if (lease.timer) clearTimeout(lease.timer);
  lease.timer = null;
  // An action still under way there (your hands mid-action) hears it as lost: deep.held() goes false (Claude's B1).
  if (lease.actions > 0) lost.add(contents);
  lease.cancel.abort();
  if (leases.get(contents) === lease) leases.delete(contents);
  onLeases.delete(lease);
  // #642: your own input: the tab's yours, so a frame's response held for the assistant goes on (any other end fails
  // it: failHeld).
  if (!putBack) lease.responses.releaseAll();
  failHeld(contents);
  // #939: its own page going: its close stays held (#624) until it's gone.
  const going = closing.has(contents);
  if (!going) letPrintsGo(contents, lease);
  handOn(contents, lease);
  ended(contents, lease);
  // Off before the clipboard's await (Neon's N3): an unload after the end isn't the assistant's.
  if (!contents.isDestroyed()) contents.off('will-prevent-unload', onUnload);
  if (putBack) await putBackClipboard(contents, lease);
  // #939: its page, or a window of its group, being closed by main: ended now, but Fetch and the debugger stay on until
  // that page is gone.
  const off = () => releaseOff(contents, lease, going);
  if (keptForClose(contents, () => void off())) return;
  await off();
}

/** An ended lease let go of: Fetch off and the debugger, once nothing closing needs them. */
async function releaseOff(contents: WebContents, lease: Lease, going: boolean): Promise<void> {
  if (going) letPrintsGo(contents, lease);
  // #618 r2: its debugger gone with the page: only its share of the workers' counts let go of.
  if (contents.isDestroyed()) return void (lease.workers.forget(), debugOff(contents, lease));
  // What came to be held since its end (kept for a close) fails before the debugger lets go.
  failHeld(contents);
  await withDebugger(contents, async () => {
    if (superseded(contents, lease)) return supersededOff(contents, lease);
    try {
      // Taken off only now: a detach from here on is this release's own.
      if (!contents.isDestroyed()) contents.debugger.off('detach', lease.onDetach);
      contents.off('render-process-gone', lease.onGone);
      await turnOff(contents, lease);
    } finally {
      debugOff(contents, lease);
      unholdSends(contents);
    }
  });
}
