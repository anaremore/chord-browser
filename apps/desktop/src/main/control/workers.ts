/**
 * #608: while the assistant acts in a tab of yours, the site's own background workers are held too. The acted page's
 * script can have a context of its site that isn't the tab send for it: a shared worker (`port.postMessage`), or the
 * service worker (`postMessage`, or its fetch events). Those requests never pass through the tab's Fetch, so the lease
 * (user-watch.ts) holds the contexts themselves, on the tab's own debugger, for the lease's life:
 *
 * - **Which:** every `service_worker` and `shared_worker` target of the tab's browser context whose script is a web
 *   address (http or https: an extension's worker is never the page's, #618 r1) of one of the tab's sites or its group's
 *   (reach.ts' sites: their frames', and where they're going). A `blob:` worker by its creator's site; a web one whose
 *   site can't be read counts as the tab's (fail closed). A context that can't be read fails the action closed.
 * - **A service worker:** attached, and Fetch on there: what it sends is paused in the tab's own hold (sends.ts, the same
 *   debugger), held and asked about as the tab's is during an action and its tail, yours after; the card says it's the
 *   worker. A running one is never stopped (a stop re-sends another tab's request under way, and cuts a `waitUntil` job).
 *   A stopped one of the tab's own sites is started (`ServiceWorker.startWorker`), attached with Fetch on, and stopped
 *   again: its session outlives the stop, so when the page wakes it, it's held from its first request. (A started
 *   instance lets its own first request through; a throwaway "prime" request meant to take that leak is blocked by the
 *   worker's own CSP, or as mixed content on https: #618 r1, Fable's B2.) At most MAX_STARTS at a begin; more fails
 *   the action closed.
 * - **A shared worker:** Fetch holds nothing there (Electron 45.5's probes), so it's blocked, only during an action and
 *   its tail (`Network.setBlockedURLs`): a send fails, and the chat says so. Between actions it sends as ever. Each
 *   session's block commands go one at a time, in order, each sending the state wanted when it runs; one that fails
 *   leaves the state unknown, so the next action's sends `['*']` again (#618 r1, B1).
 * - **One started during the lease** is found by discovery and taken as one there at the begin, never stopped (that
 *   would kill its install). What it sent before Chord saw it wasn't asked about, and the chat says so.
 * - **A frame gone to another site** (S7): that site's workers are taken, a stopped one started, as at the begin.
 * - **The tab's group** (#607's `relatedGroup`: windows it can reach; those of its own site refuse the action there):
 *   each member, whatever its site, is attached and held as the tab is (Fetch on, and its frames in other processes and
 *   its dedicated workers attached as they come), so a message the acted page posts it (`kid.postMessage`) that a
 *   listener there sends on is held too, and said as that window's; its sites' workers are taken as the tab's are (S6).
 *   A member going (its close, or Chord's) fails what's held from it, best effort: a closing page can send as it goes
 *   before that lands (#624). Its frames in other processes are followed as the tab's are (frame-sends.ts), in a record
 *   of the member's own: what's held from one that goes away or moves on fails first, and it's said. A member
 *   with a navigation under way as it's taken on has every frame going until none is (fail closed). One that never
 *   commits (replaced by another, a download, its frame removed, or an error page) counts till the window stops loading.
 * - **Two leases** (two tabs of one site): each holds its own session on the worker. Chromium pauses a request in each
 *   session in turn, and any one block blocks, so each lease's own action and tail decide, never the other's. What the
 *   leases on one tab's debugger share (discovery, ServiceWorker) is counted, so one lease's end never turns the next's
 *   off.
 * - **Ends** in order: the blocks cleared, Fetch off, then detached (what's held failed first, by the lease); a session
 *   that doesn't answer gets the rest at once (#370).
 *
 * Not held (#608's limits): another tab of the site woken by `BroadcastChannel`, a `storage` event or a polled cookie;
 * a page that waits out the tail; the first sends of a worker made during the action; an extension's worker; what a
 * page, or a window of its group, sends as it closes itself during the action (Electron destroys it before Chord can hold
 * it: #624); WebSocket, WebRTC, WebTransport.
 */
import type { WebContents } from 'electron';
import { FrameSessions } from './frame-sends';
import { FRAME_PATTERNS } from './frame-response-hold';
import { navigationUnderWay, reachAddress, reachSiteOf } from './reach';
import { CLOSE_HOLD_WORLD, closeBinding, closeHold, closeUntil } from '../agents/agent-scripts';

/** What the chat hears from here. */
type WorkerNote = 'workerStopped' | 'workerLate';

/** One command, bounded (user-watch.ts' COMMAND_MS), rejecting on failure or time. */
type WorkerSend = (method: string, params?: object, sessionId?: string) => Promise<unknown>;

export interface WorkerHoldDeps {
  /** The tab: what every lease on its debugger shares is counted by it. */
  key: object;
  send: WorkerSend;
  /** Whether a command failed only because its answer didn't come in time (user-watch.ts' COMMAND_MS). */
  late(error: unknown): boolean;
  /** The sites the tab and its group have now (their frames' and where they're going), or null if they can't be read. */
  sites(): Set<string> | null;
  /** The tab's own sites (its frames'), whose stopped service workers are started; null if they can't be read. */
  ownSites(): Set<string> | null;
  /** The pages of the tab's group (#607), held as the tab is (S6). */
  members(): WebContents[];
  /** The page a page target is (Electron's webContents.fromDevToolsTargetId), if it's one. */
  pageOf(targetId: string): WebContents | undefined;
  /** Whether what the page sends is the assistant's now: an action, or its tail. */
  acting(): boolean;
  /** Whether the lease is over (nothing more turned on). */
  ended(): boolean;
  note(what: WorkerNote): void;
  /** What's held from these sessions fails now (a member going, or a frame of one: its detach would send it). `said`: in the chat. */
  failFrom(sessions: ReadonlySet<string>, said: boolean): void;
  /**
   * #635: each member's own close held as the tab's is (#624's script, in its own world, by its own token: never the
   * tab's), this lease's entry among its deadlines (`closeKey`: S2), as far as `closeFar()` while the lease acts.
   */
  closeTokenOf(page: WebContents): string;
  closeKey: string;
  closeFar(): number;
  /** #665 r1 (S6): the lease's close deadline now: far while an action runs, the tail's end during it, 0 when idle. */
  closeNow(): number;
  /** A member's own close held (its binding): said, naming that window (S3, S4). */
  closeHeld(page: WebContents): void;
  /** #633: a member fully held (true) or let go of (false): its unload waits on what it sent while it's held. */
  unloads?(page: WebContents, held: boolean): void;
}

/** #635: a window of the group, held (its session, its close hold's token and last deadline script). */
interface MemberEntry {
  session: string;
  /** Its frames in other processes, in this lease's sessions (never the record it has as a tab acted in itself). */
  frames: FrameSessions;
  onClose: () => void;
  /** It stopped loading: no navigation is under way in it. */
  onStopped: () => void;
  /** A page or frame of it came: a window taken on with one under way may have none now. */
  onCame: () => void;
  /** Said in this action: a frame's send stopped because the window wasn't there yet. */
  loadingSaid: boolean;
  token: string;
  until: string | null;
  /** Its deadline at 0 (let go: your input there, or the lease's end). */
  zero: boolean;
  /** Its moves, one after another. */
  chain: Promise<void>;
  /** #652 (S2): fully held (Fetch, auto-attach and its close hold on), not only being taken on. */
  ready: boolean;
  /** Its target (taken out of `targets` as it's let go of). */
  targetId?: string;
}

/** #652 (B1): reads of the group at a begin or an action, at most, before it's taken as one that won't settle. */
const MEMBER_ROUNDS = 4;
/** #652 (S2): a window just made may not be listed yet: looked for this many times, this far apart. */
const FIND_TRIES = 3;
const FIND_WAIT_MS = 100;
/** How long a refusal of `Page` is waited for: Chromium says it at once. */
const FOLLOW_MS = 250;

/** #664 r1 (B): how often a running action renews its members' close deadlines (AFTER_MS / 2: never let lapse). */
const CLOSE_RENEW_MS = 3000;

const TYPES = new Set(['service_worker', 'shared_worker']);
const FILTER = [...TYPES].map((type) => ({ type }));
/** Requests only, as the tab's own top (user-watch.ts' PATTERNS): a window's own page and its workers. Its frames: FRAME_PATTERNS. */
const PATTERNS = [{ urlPattern: '*', requestStage: 'Request' }];
/** A member's frames in other processes and its dedicated workers, paused at their start till they're held (as the tab's). */
const MEMBER_AUTO_ATTACH = {
  autoAttach: true,
  waitForDebuggerOnStart: true,
  flatten: true,
  filter: [
    { type: 'iframe', exclude: false },
    { type: 'worker', exclude: false },
  ],
};
/** Network on a shared worker only to block it and hear what was blocked: small buffers, no bodies. */
const NETWORK_BUFFERS = { maxTotalBufferSize: 64 * 1024, maxResourceBufferSize: 16 * 1024, maxPostDataSize: 0 };
/** Methods that send nothing (a blocked one isn't said). */
const READS = new Set(['GET', 'HEAD', 'OPTIONS']);
/**
 * How long the begin waits for the service workers' lists (ServiceWorker.enable answers first, then sends them: both,
 * empty too, within a few ms in Electron 45.5). Not in by then: the action is refused (fail closed).
 */
const WORKER_LIST_MS = 250;
/** How long a started service worker's target is looked for, and its stop waited on. */
const START_MS = 1500;
const POLL_MS = 25;
/** At most this many stopped service workers are started for one begin; more refuses the action (fail closed). */
const MAX_STARTS = 4;
/** How long an action waits for the workers being taken before it's refused (each command is bounded already). */
const SETTLE_MS = 10_000;

interface TargetInfo {
  targetId: string;
  type: string;
  url: string;
  browserContextId?: string;
}

interface Held {
  targetId: string;
  type: 'service_worker' | 'shared_worker';
  /** A shared worker's block: wanted, and as last confirmed (null: unknown, a command that failed or ran out). */
  want: boolean;
  confirmed: boolean | null;
  /** Its block commands, one after another. */
  queue: Promise<void>;
  /** Each request's method, by id, till it's done (a shared worker's: to tell what a block stopped). */
  methods: Map<string, string>;
}

interface Version {
  versionId: string;
  registrationId: string;
  scriptURL: string;
  runningStatus: string;
  status: string;
  targetId?: string;
}

/**
 * What the leases on one tab's debugger share (#618 r1, Fable's S2): discovery and ServiceWorker, counted; and
 * ServiceWorker's lists, which Chromium sends only as the domain turns on (a second enable while it's on gets none:
 * #618 r2), kept for a lease that begins while another's has it on.
 */
interface Shared {
  discover: number;
  serviceWorkers: number;
  registrations: Map<string, string>;
  versions: Map<string, Version>;
  /** Each version's target, as its updates said it (a stopped one's isn't said, but a session kept on it still holds it). */
  versionTargets: Map<string, string>;
  hasRegistrations: boolean;
  hasVersions: boolean;
}
const shared = new WeakMap<object, Shared>();
const counts = (key: object): Shared => {
  let c = shared.get(key);
  if (!c) shared.set(key, (c = { discover: 0, serviceWorkers: 0, registrations: new Map(), versions: new Map(), versionTargets: new Map(), hasRegistrations: false, hasVersions: false }));
  return c;
};

/** ServiceWorker's off for the tab: its lists with it (the next enable sends them afresh). */
function forgetLists(c: Shared): void {
  c.registrations.clear();
  c.versions.clear();
  c.versionTargets.clear();
  c.hasRegistrations = c.hasVersions = false;
}

/** A member's listeners off: let go of, or gone. */
function unlisten(page: WebContents, { onClose, onStopped, onCame }: MemberEntry): void {
  const events = page as unknown as Partial<NodeJS.EventEmitter>;
  events.off?.('close', onClose);
  events.off?.('did-stop-loading', onStopped);
  events.off?.('did-frame-navigate', onCame);
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms).unref?.());
const isTarget = (t: unknown): t is TargetInfo => typeof (t as TargetInfo | null)?.targetId === 'string' && typeof (t as TargetInfo).type === 'string';
/** A worker's script as a web address (a blob: by the address inside it), or null for anything else (an extension's). */
const webAddress = (url: string): string | null => {
  const address = reachAddress(url);
  return /^https?:/i.test(address) ? address : null;
};

/** The lease's hold on its tab's sites' background workers, and its group's windows. */
export class WorkerHold {
  /** By session id: the workers held. */
  private readonly held = new Map<string, Held>();
  /** Targets being attached now, or held. */
  private readonly targets = new Set<string>();
  /** S6: the group's sessions (its pages', their frames' and workers'), each with its page's session. */
  private readonly members = new Map<string, string>();
  /** S6: each member page, its session, and its close listener. */
  private readonly memberPages = new Map<WebContents, MemberEntry>();
  /** #939: windows of the group main is closing (control/leased-close.ts): a frame of one waiting for the debugger isn't run. */
  private readonly goingMembers = new Set<WebContents>();
  /** The tab's browser context, once known. */
  private context: string | null = null;
  private discovering = false;
  private discoverCounted = false;
  private serviceWorkersCounted = false;
  /** Discovery's cascade for targets already there, during the begin: they're the begin's, not late. */
  private beginning = true;
  private serviceWorkers = false;
  /** ServiceWorker's lists (the tab's, shared by its leases). */
  private get registrations(): Map<string, string> {
    return counts(this.deps.key).registrations;
  }
  private get versions(): Map<string, Version> {
    return counts(this.deps.key).versions;
  }
  private get hasRegistrations(): boolean {
    return counts(this.deps.key).hasRegistrations;
  }
  private get hasVersions(): boolean {
    return counts(this.deps.key).hasVersions;
  }
  /** Each version's target, the tab's (shared: a lease that began after it ran still knows it: #618 r3). */
  private get versionTargets(): Map<string, string> {
    return counts(this.deps.key).versionTargets;
  }
  /** Versions seen stopped since a stop this hold asked for (a wake right after, by anyone's request, is held anyway). */
  private readonly stoppedSeen = new Set<string>();
  private listed: (() => void) | null = null;
  /** A context of the tab's sites that couldn't be held: the next action there is refused (fail closed). */
  failed = false;
  private readonly pending = new Set<Promise<unknown>>();

  constructor(private readonly deps: WorkerHoldDeps) {}

  /** A session's sender, for a card's words: a worker's, a window's of the group, or none of this hold's. */
  by(sessionId: string | undefined): 'worker' | 'window' | undefined {
    if (sessionId === undefined) return undefined;
    if (this.held.has(sessionId)) return 'worker';
    return this.members.has(sessionId) ? 'window' : undefined;
  }

  /** The window of the group a session is of (its page's, or its frame's), with its record of frames; none for another's. */
  memberOf(sessionId: string | undefined): { page: WebContents; frames: FrameSessions } | undefined {
    const root = sessionId === undefined ? undefined : this.members.get(sessionId);
    if (root === undefined) return undefined;
    for (const [page, { session, frames }] of this.memberPages) if (session === root) return { page, frames };
    return undefined;
  }

  /**
   * #939: a window of the group fully held now: its own session, and every session of it (its frames', its workers').
   * None for one that isn't (not of the group, or not held yet).
   */
  member(page: WebContents): { session: string; frames: FrameSessions; sessions: () => Set<string> } | undefined {
    const entry = this.memberPages.get(page);
    if (!entry?.ready) return undefined;
    const root = entry.session;
    return { session: root, frames: entry.frames, sessions: () => new Set([...this.members].filter(([, r]) => r === root).map(([id]) => id)) };
  }

  /** #939: main is closing this window of the group (true), or is done (false). */
  memberClosing(page: WebContents, going: boolean): void {
    if (going) this.goingMembers.add(page);
    else this.goingMembers.delete(page);
  }

  /** Whether to say now that a frame of this window was stopped because the window was loading: once an action. */
  sayLoading(page: WebContents): boolean {
    const entry = this.memberPages.get(page);
    if (!entry || entry.loadingSaid) return false;
    return (entry.loadingSaid = true);
  }

  /**
   * A session's moves said, and the frames under it attached as they come. In one go, and in this order: Chromium turns
   * Page on as it's asked, but answers once the page does, which a page that's loading does late. So only a refusal
   * fails, and that's said at once: a late answer isn't waited for, and the frames inside are held meanwhile.
   */
  private async followed(session: string, sent: () => void): Promise<void> {
    let refused: unknown;
    let waited = true;
    const page = this.deps.send('Page.enable', {}, session).catch((error: unknown) => {
      if (this.deps.late(error)) return;
      refused = error;
      // Said to whoever waits; with nobody left to, the next action is refused.
      if (!waited && !this.deps.ended() && this.members.has(session)) this.childFailed = true;
    });
    sent();
    try {
      await this.deps.send('Target.setAutoAttach', MEMBER_AUTO_ATTACH, session);
      await Promise.race([page, sleep(FOLLOW_MS)]);
    } finally {
      waited = false;
    }
    if (refused) throw refused;
  }

  /** Turned on early in the lease's set-up, so the service workers' lists are in by the begin. */
  start(): void {
    counts(this.deps.key).serviceWorkers++;
    this.serviceWorkersCounted = true;
    this.track(
      this.deps.send('ServiceWorker.enable').then(
        () => void (this.serviceWorkers = true),
        () => undefined,
      ),
    );
  }

  /**
   * At the lease's begin, once its page and frames are held: its group's windows held, every worker of its sites taken,
   * a stopped service worker of its own sites started and taken, and discovery on. False if one couldn't be held (the
   * action is refused).
   */
  async begin(): Promise<boolean> {
    try {
      await this.settled();
      const self = (await this.deps.send('Target.getTargetInfo')) as { targetInfo?: { browserContextId?: unknown } } | undefined;
      const context = self?.targetInfo?.browserContextId;
      // Its context unknown: which workers are its can't be told (fail closed, #618 r1, Opus's N4).
      if (typeof context !== 'string') throw new Error('no context');
      this.context = context;
      await this.holdMembers();
      // #664 r1 (B): this begin is an action's: its members' deadlines renewed while it runs.
      this.closeRenewing();
      const there = await this.workersThere();
      await Promise.all(there.filter((t) => this.ours(t)).map((t) => this.take(t, 'begin')));
      await this.startStopped();
      if (this.deps.ended()) return true;
      this.discovering = true;
      counts(this.deps.key).discover++;
      this.discoverCounted = true;
      await this.deps.send('Target.setDiscoverTargets', { discover: true, filter: FILTER });
      this.beginning = false;
      await this.settled();
      if (this.deps.acting()) await this.block(true);
    } catch {
      this.failed = true;
    }
    return !this.failed;
  }

  /**
   * A frame of the tab went to another site (#608, S7): that site's workers taken too, a stopped one started, as at the
   * begin. One the page wakes before this runs isn't held (a stated limit).
   */
  refresh(): void {
    if (this.beginning || this.deps.ended()) return;
    this.track(
      (async () => {
        try {
          const there = await this.workersThere();
          await Promise.all(there.filter((t) => !this.targets.has(t.targetId) && this.ours(t)).map((t) => this.take(t, 'begin')));
          await this.startStopped();
          if (this.deps.acting()) await this.block(true);
        } catch {
          if (!this.deps.ended()) this.failed = true;
        }
      })(),
    );
  }

  /** Each action's begin (a joined one too): the shared workers' blocks on, before any input. False: refuse it. */
  async actionOn(): Promise<boolean> {
    await this.settled();
    this.joinRefused = false;
    for (const entry of this.memberPages.values()) entry.loadingSaid = false;
    // #652 (the backstop, S5's order): the group read again, any window not held yet held now, before the far move.
    try {
      await this.holdMembers();
    } catch {
      if (!this.deps.ended()) this.joinFailed = true;
    }
    // Every window of the group held now (the backstop held the one that failed, or it's gone): nothing to refuse
    // (#665 r1, Sonnet's S).
    if (this.joinFailed && !this.unheld()) this.joinFailed = false;
    if (this.joinFailed || this.childFailed) {
      this.joinFailed = false;
      this.childFailed = false;
      this.joinRefused = true;
      return false;
    }
    // #635 (N3, S5): each member's close held far again before the input, awaited (its session isn't ordered with the
    // click's); one that can't be: this action refused (#664 r1, Opus's S), not every later one. Renewed while it runs.
    if (this.failed) return false;
    if (!(await this.closeMove(this.deps.closeFar()))) return false;
    this.closeRenewing();
    await this.block(true);
    return !this.failed;
  }

  /**
   * The action's tail is over: the shared workers send as ever. Each session's queue keeps it in order with the next
   * action's block, so nothing waits on it (#618 r2: tracking it too failed no row).
   */
  actionOff(): void {
    void this.block(false);
  }

  /** S6: a member of the group is going (its close, or Chord's: tabs.ts): what's held from it fails, best effort (#624). */
  memberGoing(page: WebContents): void {
    const member = this.memberPages.get(page);
    if (!member) return;
    const sessions = new Set([...this.members].filter(([, root]) => root === member.session).map(([id]) => id));
    this.deps.failFrom(sessions, false);
  }

  /**
   * A member's frames, followed as the tab's are (user-watch.ts' onMessage): what's held from one that goes away or moves
   * on fails before its session detaches. The record takes the page's own messages as the top's, with no session.
   */
  private follow(method: string, params: unknown, sessionId: string): void {
    const member = this.memberOf(sessionId);
    if (!member) return;
    const { frames } = member;
    const from = this.members.get(sessionId) === sessionId ? undefined : sessionId;
    const p = params as { sessionId?: string; targetInfo?: unknown };
    if (method === 'Target.attachedToTarget' && p.sessionId && isTarget(p.targetInfo) && p.targetInfo.type !== 'worker') frames.attached(p.sessionId, p.targetInfo.targetId, from);
    if (method === 'Target.detachedFromTarget' && p.sessionId) frames.detached(p.sessionId);
    const going = method === 'Page.frameDetached' || method === 'Page.frameStartedNavigating' ? frames.going(method, params, from) : method === 'Page.frameNavigated' ? frames.committed(params, from) : null;
    if (going?.size) this.deps.failFrom(going, true);
  }

  /**
   * A message on the tab's debugger: true if it's about a worker this holds (or one it attaches), or a member's, so
   * the lease's own frame handling never sees it.
   */
  onMessage(method: string, params: unknown, sessionId?: string): boolean {
    const p = params as {
      sessionId?: string;
      targetInfo?: unknown;
      requestId?: string;
      request?: { method?: string };
      blockedReason?: string;
      waitingForDebugger?: boolean;
      registrations?: { registrationId: string; scopeURL: string; isDeleted?: boolean }[];
      versions?: Version[];
    };
    if (method === 'ServiceWorker.workerRegistrationUpdated') {
      for (const r of p.registrations ?? []) {
        if (r.isDeleted) this.registrations.delete(r.registrationId);
        else this.registrations.set(r.registrationId, r.scopeURL);
      }
      counts(this.deps.key).hasRegistrations = true;
      if (this.hasVersions) this.listed?.();
      return true;
    }
    if (method === 'ServiceWorker.workerVersionUpdated') {
      // By its own id (#618 r1, Fable's S3): two versions of one script are two.
      for (const v of p.versions ?? []) {
        this.versions.set(v.versionId, v);
        if (v.targetId) this.versionTargets.set(v.versionId, v.targetId);
        if (v.runningStatus === 'stopped') this.stoppedSeen.add(v.versionId);
      }
      counts(this.deps.key).hasVersions = true;
      if (this.hasRegistrations) this.listed?.();
      return true;
    }
    if (sessionId !== undefined) this.follow(method, params, sessionId);
    // A member's frame or dedicated worker, announced by its auto-attach (S6): held as it starts.
    if (method === 'Target.attachedToTarget' && sessionId !== undefined && this.members.has(sessionId) && p.sessionId) {
      this.track(this.holdMemberChild(p.sessionId, this.members.get(sessionId)!, isTarget(p.targetInfo) ? p.targetInfo.type : '', Boolean(p.waitingForDebugger)));
      return true;
    }
    // A worker or a member's page attached (this one's own attach): never a frame of the tab's.
    if (method === 'Target.attachedToTarget') return isTarget(p.targetInfo) && (TYPES.has(p.targetInfo.type) || this.targets.has(p.targetInfo.targetId));
    if (method === 'Target.detachedFromTarget' && p.sessionId && this.members.has(p.sessionId)) {
      // A window's own session gone (it closed, or another client let go of it): that window forgotten (#665 r1, S2).
      for (const [page, entry] of this.memberPages) if (entry.session === p.sessionId) this.dropMember(page, false);
      this.members.delete(p.sessionId);
      return true;
    }
    // #635, S3: a member's own close held, said through its own binding on its own session (its top frame's: the hold
    // runs there only), by its own token; then swallowed with the rest of its messages.
    if (method === 'Runtime.bindingCalled' && sessionId !== undefined && this.members.has(sessionId)) {
      const name = (params as { name?: unknown }).name;
      for (const [page, entry] of this.memberPages) if (entry.session === sessionId && entry.token && name === closeBinding(entry.token)) this.deps.closeHeld(page);
      return true;
    }
    if (sessionId !== undefined && this.members.has(sessionId)) return true;
    if (method === 'Target.detachedFromTarget') {
      const gone = p.sessionId ? this.held.get(p.sessionId) : undefined;
      if (!gone) return false;
      // A worker gone (closed): forgotten quietly.
      this.held.delete(p.sessionId!);
      this.targets.delete(gone.targetId);
      return true;
    }
    if (method === 'Target.targetCreated') {
      if (!this.discovering || !isTarget(p.targetInfo) || !TYPES.has(p.targetInfo.type) || this.targets.has(p.targetInfo.targetId)) return true;
      if (this.ours(p.targetInfo)) this.track(this.take(p.targetInfo, this.beginning ? 'begin' : 'late'));
      return true;
    }
    if (method === 'Target.targetDestroyed' || method === 'Target.targetInfoChanged' || method === 'Target.targetCrashed') return this.discovering;
    const held = sessionId ? this.held.get(sessionId) : undefined;
    if (!held) return false;
    if (method === 'Network.requestWillBeSent' && p.requestId) held.methods.set(p.requestId, String(p.request?.method ?? 'GET').toUpperCase());
    if ((method === 'Network.loadingFinished' || method === 'Network.loadingFailed') && p.requestId) {
      const how = held.methods.get(p.requestId);
      held.methods.delete(p.requestId);
      // Only its own block's (another lease's block is that lease's to say), and only what sends.
      if (method === 'Network.loadingFailed' && p.blockedReason === 'inspector' && held.want && how && !READS.has(how)) this.deps.note('workerStopped');
    }
    return true;
  }

  /**
   * Everything let go of, in order: the blocks cleared, Fetch off, detached (what was held failed first: the lease's).
   * A session that doesn't answer gets the rest of its commands at once (#370). What the tab's leases share goes off only
   * with the last of them.
   */
  async end(): Promise<void> {
    this.discovering = false;
    this.closeStop();
    const sessions = [...this.held.entries()];
    const members = [...this.members.entries()];
    const pages = [...this.memberPages];
    this.held.clear();
    this.members.clear();
    this.memberPages.clear();
    this.targets.clear();
    for (const [page, entry] of pages) this.letGo(page, entry);
    const c = counts(this.deps.key);
    // The page's own session's: never waited for (a hung page costs the lease's end nothing more: #370).
    if (this.discoverCounted && --c.discover === 0) void this.deps.send('Target.setDiscoverTargets', { discover: false }).catch(() => undefined);
    if (this.serviceWorkersCounted && --c.serviceWorkers === 0) {
      void this.deps.send('ServiceWorker.disable').catch(() => undefined);
      forgetLists(c);
    }
    this.discoverCounted = this.serviceWorkersCounted = false;
    const detach = (sessionId: string): [string, object, string?] => ['Target.detachFromTarget', { sessionId }];
    await Promise.all([
      ...sessions.map(([sessionId, held]) =>
        this.inOrder(
          sessionId,
          held.type === 'shared_worker'
            ? [['Network.setBlockedURLs', { urls: [] }, sessionId], ['Network.disable', {}, sessionId], detach(sessionId)]
            : [['Fetch.disable', {}, sessionId], detach(sessionId)],
        ),
      ),
      // S6: each member's frames' Fetch off; its page's Fetch and auto-attach off, then let go of (its frames with it).
      ...members
        .filter(([id, root]) => id !== root)
        .map(([sessionId]) => this.deps.send('Fetch.disable', {}, sessionId).catch(() => undefined)),
      ...pages.map(([, { session, token }]) =>
        this.inOrder(session, [
          // #635: its close no longer held (this lease's entry to 0) before Fetch goes off (#370's order).
          ...(token ? [['Page.addScriptToEvaluateOnNewDocument', { source: closeUntil(token, this.deps.closeKey, 0, true), worldName: CLOSE_HOLD_WORLD, runImmediately: true }, session] as [string, object, string]] : []),
          ['Fetch.disable', {}, session],
          ['Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }, session],
          detach(session),
        ]),
      ),
    ]);
  }

  /**
   * The lease is lost and its debugger gone with it (#618 r2, Opus's note): nothing to send; only its share of what the
   * tab's leases count let go of, and its state forgotten.
   */
  forget(): void {
    this.discovering = false;
    this.closeStop();
    for (const [page, entry] of this.memberPages) this.letGo(page, entry);
    this.held.clear();
    this.members.clear();
    this.memberPages.clear();
    this.targets.clear();
    const c = counts(this.deps.key);
    if (this.discoverCounted) c.discover = Math.max(0, c.discover - 1);
    if (this.serviceWorkersCounted && (c.serviceWorkers = Math.max(0, c.serviceWorkers - 1)) === 0) forgetLists(c);
    this.discoverCounted = this.serviceWorkersCounted = false;
  }

  /** One session's commands in order while it answers; once one fails or runs out, the rest at once (#370). */
  private async inOrder(_session: string, commands: [string, object, string?][]): Promise<void> {
    for (const [i, [method, params, sessionId]] of commands.entries()) {
      try {
        await this.deps.send(method, params, sessionId);
      } catch {
        for (const [m, p, s] of commands.slice(i + 1)) void this.deps.send(m, p, s).catch(() => undefined);
        return;
      }
    }
  }

  /** The service and shared workers there now, in the tab's own context. */
  private async workersThere(): Promise<TargetInfo[]> {
    const listed = (await this.deps.send('Target.getTargets', { filter: FILTER })) as { targetInfos?: unknown[] } | undefined;
    return (listed?.targetInfos ?? []).filter(isTarget).filter((t) => t.browserContextId === undefined || t.browserContextId === this.context);
  }

  /**
   * S6: each page of the tab's group attached and held as the tab is: Fetch on, and its frames and dedicated workers
   * attached as they come; what's held from it failed first when it closes itself. One that can't be found or held: no
   * action (fail closed).
   */
  private async holdMembers(): Promise<void> {
    // #652 (B1): until a read finds no member not held yet (a window joining while the begin runs is held by it).
    for (let round = 0; round < MEMBER_ROUNDS; round++) {
      const fresh = this.deps.members().filter((m) => !m.isDestroyed?.() && !this.memberPages.get(m)?.ready);
      if (!fresh.length) return;
      await Promise.all(fresh.map((member) => this.holdMember(member)));
    }
    throw new Error('the group keeps changing');
  }

  /**
   * #652: one window of the group held as the tab is: attached, Fetch and auto-attach on, its close held (#635). Once
   * per lease: one already fully held is left as it is. Its target looked for again a few times (a window just made:
   * S2). Thrown if it can't be held (the caller fails closed); undone if the lease ended meanwhile (S3).
   */
  private async holdMember(member: WebContents): Promise<void> {
    if (this.memberPages.get(member)?.ready || this.joining.has(member)) return this.joining.get(member);
    const doing = (async () => {
      let target: TargetInfo | undefined;
      for (let i = 0; i < FIND_TRIES && !target; i++) {
        if (i) await new Promise((r) => setTimeout(r, FIND_WAIT_MS));
        const listed = (await this.deps.send('Target.getTargets', { filter: [{ type: 'page' }] })) as { targetInfos?: unknown[] } | undefined;
        target = (listed?.targetInfos ?? []).filter(isTarget).find((t) => this.deps.pageOf(t.targetId) === member);
      }
      // Gone meanwhile (closed, or closing): no failure, nothing to hold (S2).
      if (member.isDestroyed?.() || this.deps.ended()) return;
      if (!target) throw new Error('a member that can’t be found');
      // Known before its attach answers (its attachedToTarget is this hold's, never a frame of the tab's).
      this.targets.add(target.targetId);
      let attached: { sessionId?: unknown } | undefined;
      try {
        attached = (await this.deps.send('Target.attachToTarget', { targetId: target.targetId, flatten: true })) as { sessionId?: unknown } | undefined;
      } catch (error) {
        this.targets.delete(target.targetId);
        throw error;
      }
      if (typeof attached?.sessionId !== 'string') {
        this.targets.delete(target.targetId);
        throw new Error('a member that can’t be held');
      }
      const session = attached.sessionId;
      this.members.set(session, session);
      // Its own close (window.close(), its opener's kid.close()): what's held from it fails then, best effort (what it
      // sends as it goes can leave first: #624); and it's forgotten, so no later move waits on it (#665 r1, S2).
      const onClose = () => {
        this.memberGoing(member);
        this.dropMember(member, false);
      };
      const frames = new FrameSessions();
      frames.setTop(target.targetId);
      const onStopped = () => {
        if (!member.isDestroyed?.() && !member.isLoading?.()) frames.stopped();
      };
      const onCame = () => {
        if (!member.isDestroyed?.() && frames.takenLoading && !navigationUnderWay(member)) frames.stopped();
      };
      this.memberPages.set(member, { session, frames, onClose, onStopped, onCame, loadingSaid: false, token: '', until: null, zero: false, chain: Promise.resolve(), ready: false, targetId: target.targetId });
      (member as unknown as Partial<NodeJS.EventEmitter>).on?.('close', onClose);
      (member as unknown as Partial<NodeJS.EventEmitter>).on?.('did-stop-loading', onStopped);
      (member as unknown as Partial<NodeJS.EventEmitter>).on?.('did-frame-navigate', onCame);
      // Each step, then: the lease over or the window gone meanwhile, let go of as the end would (#665 r1, S4).
      const gone = () => this.deps.ended() || Boolean(member.isDestroyed?.());
      try {
        await this.deps.send('Fetch.enable', { patterns: PATTERNS }, session);
        if (gone()) return this.dropMember(member, true);
        // Its frames' going is said from here on, before any of them is attached. A navigation under way has started
        // unseen: every frame is going until none is.
        await this.followed(session, () => {
          if (navigationUnderWay(member)) frames.loadingAtBegin();
        });
        if (gone()) return this.dropMember(member, true);
        await this.holdClose(member, session);
        if (gone()) return this.dropMember(member, true);
      } catch (error) {
        // Half held: undone, so a retry starts clean and no session is left with Fetch on (#665 r1, S1). What's held from
        // it fails first: letting go of it would send that.
        this.memberGoing(member);
        this.dropMember(member, true);
        if (member.isDestroyed?.() || this.deps.ended()) return;
        throw error;
      }
      // Fully held only now (S2: never "held" while its Fetch or close hold is still being turned on).
      const entry = this.memberPages.get(member);
      if (entry) {
        entry.ready = true;
        this.deps.unloads?.(member, true);
      }
    })().finally(() => this.joining.delete(member));
    this.joining.set(member, doing);
    return doing;
  }

  /**
   * #665 r1: a window of the group let go of, all of it: its entry, its close listener, its sessions (its frames' too)
   * and its target. `teardown`: its close no longer held (this lease's entry to 0), Fetch and auto-attach off, detached,
   * in that order (#370's); not for one already gone (its close, its session's detach).
   */
  private dropMember(member: WebContents, teardown: boolean): void {
    const entry = this.memberPages.get(member);
    if (!entry) return;
    this.memberPages.delete(member);
    this.letGo(member, entry);
    for (const [id, root] of [...this.members]) if (root === entry.session) this.members.delete(id);
    if (entry.targetId) this.targets.delete(entry.targetId);
    if (!teardown) return;
    const session = entry.session;
    void this.inOrder(session, [
      ...(entry.token ? [['Page.addScriptToEvaluateOnNewDocument', { source: closeUntil(entry.token, this.deps.closeKey, 0, true), worldName: CLOSE_HOLD_WORLD, runImmediately: true }, session] as [string, object, string]] : []),
      ['Fetch.disable', {}, session],
      ['Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }, session],
      ['Target.detachFromTarget', { sessionId: session }],
    ]);
  }

  /** A member's listeners off, and (#633) its unload no longer waits. */
  private letGo(page: WebContents, entry: MemberEntry): void {
    unlisten(page, entry);
    if (entry.ready) this.deps.unloads?.(page, false);
  }

  /** #652 (B1): whether the group has a window not fully held now (read at once: the handout follows in this tick). */
  unheld(): boolean {
    return this.deps.members().some((m) => !m.isDestroyed?.() && !this.memberPages.get(m)?.ready);
  }

  /** #652 (B1): the group's windows not held yet, held now; false if one can't be. */
  async topUp(): Promise<boolean> {
    try {
      await this.holdMembers();
      return true;
    } catch {
      return false;
    }
  }

  /** Members being taken on now (one at a time each). */
  private readonly joining = new Map<WebContents, Promise<void>>();
  /** #652 (S2): a window that joined and couldn't be held: the next action refused, then forgotten (never sticky). */
  private joinFailed = false;
  /** #665 r1 (N): a window's frame that couldn't be held (left paused at its start): the next action refused, once. */
  private childFailed = false;

  /**
   * #652: a window that has just joined the group (tabs.ts' recordOpener): held at once, as the begin's are. One that
   * can't be: the next action is refused, in words of its own; never every later one.
   */
  join(member: WebContents): void {
    if (this.deps.ended() || this.memberPages.get(member)?.ready) return;
    this.track(
      this.holdMember(member).catch(() => {
        // A window gone meanwhile (closed, its route's closeLater) refuses nothing (#665 r1, S3).
        if (!this.deps.ended() && !member.isDestroyed?.()) this.joinFailed = true;
      }),
    );
  }

  /** #652: whether the last action was refused because a joined window couldn't be held (said in its own words). */
  joinRefused = false;

  /**
   * #635: a member's own close held as the tab's (#624), on Chord's session to it: Runtime on, its binding in the hold's
   * world, the same script as the tab's (so #634's top-frame check, `emptied` reset and isTrusted checks with it), then
   * this lease's deadline. One that fails: thrown, so the member
   * isn't held and the action is refused (fail closed, as a member that can't be held is).
   */
  private async holdClose(member: WebContents, session: string): Promise<void> {
    const entry = this.memberPages.get(member);
    if (!entry) return;
    const token = this.deps.closeTokenOf(member);
    entry.token = token;
    await this.deps.send('Runtime.enable', {}, session);
    await this.deps.send('Runtime.addBinding', { name: closeBinding(token), executionContextName: CLOSE_HOLD_WORLD }, session);
    await this.deps.send('Page.addScriptToEvaluateOnNewDocument', { source: closeHold(token), worldName: CLOSE_HOLD_WORLD, runImmediately: true }, session);
    // Its deadline as the lease's is now: far while an action runs, the tail's end in it, none once idle (#665 r1, S6).
    const until = this.deps.closeNow();
    entry.until = await this.closeAt(session, token, until);
    entry.zero = until === 0;
  }

  /**
   * A lease's deadline in a member's documents (now and new ones), as a member's entry (#664 r1, S3: a close by your own
   * click there goes; never so in a page a lease acts in): the new script's id.
   */
  private async closeAt(session: string, token: string, until: number): Promise<string | null> {
    const added = (await this.deps.send('Page.addScriptToEvaluateOnNewDocument', { source: closeUntil(token, this.deps.closeKey, until, true), worldName: CLOSE_HOLD_WORLD, runImmediately: true }, session)) as { identifier?: unknown } | undefined;
    return typeof added?.identifier === 'string' ? added.identifier : null;
  }

  /** #664 r1 (Opus's N1): one move at a time per member, in order; none once the lease is over. */
  private moveOne(entry: MemberEntry, until: number): Promise<boolean> {
    const next = entry.chain.then(async () => {
      if (this.deps.ended() || !entry.token) return true;
      const was = entry.until;
      try {
        entry.until = await this.closeAt(entry.session, entry.token, until);
      } catch {
        return false;
      }
      entry.zero = until === 0;
      if (was) void this.deps.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: was }, entry.session).catch(() => undefined);
      return true;
    });
    entry.chain = next.then(() => undefined);
    return next;
  }

  /** #664 r1 (B): while an action runs, each member's deadline renewed (a step waiting on its card outlives AFTER_MS). */
  private renew: ReturnType<typeof setInterval> | null = null;
  private closeRenewing(): void {
    if (this.renew || !this.memberPages.size) return;
    // A window your input let go stays let go while the stopped step runs on (#664 r2, Opus's S): only the next action
    // (actionOn) holds it again.
    this.renew = setInterval(() => void this.closeMove(this.deps.closeFar(), true), CLOSE_RENEW_MS);
    this.renew.unref?.();
  }

  /** The renewal stopped: the action ended (its deadline goes to the tail's end), or the lease did. */
  closeStop(): void {
    if (this.renew) clearInterval(this.renew);
    this.renew = null;
  }

  /** #635: whether this hold has `page` as a window of its group (#652: fully held). */
  holdsMember(page: WebContents): boolean {
    return Boolean(this.memberPages.get(page)?.ready);
  }

  /** #635's one rule: your input in this window: its close no longer held (this lease's entry to 0, at once). */
  async closeRelease(page: WebContents): Promise<void> {
    const entry = this.memberPages.get(page);
    // Already let go (#664 r1, Sonnet's N2).
    if (!entry?.token || entry.zero) return;
    await this.moveOne(entry, 0);
  }

  /**
   * #635: every member's close deadline moved (far as an action begins and while it runs, `sendsUntil` as it ends),
   * the last script replaced. False if one couldn't be moved: an action is refused then (#664 r1, Opus's S: fail
   * closed, as an install that fails is); a later move's failure leaves its last deadline (a few seconds at most: S1).
   */
  async closeMove(until: number, skipReleased = false): Promise<boolean> {
    const entries = [...this.memberPages].filter(([page, entry]) => !page.isDestroyed?.() && !(skipReleased && entry.zero)).map(([, entry]) => entry);
    const moved = await Promise.all(entries.map((entry) => this.moveOne(entry, until)));
    return moved.every(Boolean);
  }

  /**
   * S6: a member's frame in another process (its requests held, its own frames attached) or dedicated worker (held by
   * its page's Fetch), let run once it's held; one that can't be held stays paused at its start (as the tab's), and the
   * next action is refused.
   */
  private async holdMemberChild(sessionId: string, root: string, type: string, waiting: boolean): Promise<void> {
    this.members.set(sessionId, root);
    try {
      if (type !== 'worker') {
        // #642: a frame's own document response too, held through an action's tail as the tab's frames' are.
        await this.deps.send('Fetch.enable', { patterns: FRAME_PATTERNS }, sessionId);
        // Its own moves are said on its own session: on before it runs. One that runs already may be on its way, unseen.
        await this.followed(sessionId, () => {
          const member = this.memberOf(root);
          if (!waiting && member && navigationUnderWay(member.page)) this.deps.failFrom(member.frames.loadingAtBegin(), true);
        });
      }
    } catch {
      // One action refused (#665 r1, N): a window's frame, never sticky.
      if (!this.deps.ended() && this.members.has(sessionId)) this.childFailed = true;
      return;
    }
    // #939: never in a window main is closing.
    const page = this.memberOf(root)?.page;
    if (waiting && !(page && this.goingMembers.has(page))) await this.deps.send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => undefined);
  }

  /** Whether a worker is the tab's sites' (or its group's), in its context, a web one. */
  private ours(t: TargetInfo, sites = this.deps.sites()): boolean {
    if (!TYPES.has(t.type)) return false;
    // An extension's worker (#618 r1) or Chord's own: never the page's.
    const address = webAddress(t.url);
    if (!address) return false;
    if (t.browserContextId !== undefined && t.browserContextId !== this.context) return false;
    if (!sites) return true;
    // A web one whose site can't be read (no site list): the tab's (fail closed).
    const site = reachSiteOf(address);
    return site === null || sites.has(site);
  }

  /** One worker attached and held (a service worker) or ready to block (a shared one). */
  private async take(t: TargetInfo, how: 'begin' | 'late' | 'started'): Promise<string | null> {
    if (this.targets.has(t.targetId) || this.deps.ended()) return null;
    this.targets.add(t.targetId);
    try {
      const attached = (await this.deps.send('Target.attachToTarget', { targetId: t.targetId, flatten: true })) as { sessionId?: unknown } | undefined;
      const sessionId = attached?.sessionId;
      if (typeof sessionId !== 'string') throw new Error('not attached');
      const held: Held = { targetId: t.targetId, type: t.type as Held['type'], want: false, confirmed: false, queue: Promise.resolve(), methods: new Map() };
      this.held.set(sessionId, held);
      if (held.type === 'service_worker') await this.deps.send('Fetch.enable', { patterns: PATTERNS }, sessionId);
      else {
        await this.deps.send('Network.enable', NETWORK_BUFFERS, sessionId);
        if (this.deps.acting() && !this.deps.ended()) {
          await this.setBlock(sessionId, held, true);
          // Not blocked only counts if it's still wanted (the tail may have ended meanwhile: #618 r2, Opus's N4).
          if (held.want && held.confirmed !== true) throw new Error('not blocked');
        }
      }
      if (how === 'late') this.deps.note('workerLate');
      return sessionId;
    } catch {
      // It can't be held: fail closed.
      this.targets.delete(t.targetId);
      if (!this.deps.ended()) this.failed = true;
      return null;
    }
  }

  /**
   * The stopped service workers of the tab's own sites, each started, attached with Fetch on, and stopped again, so the
   * page's own wake is held from its first request. Bounded (MAX_STARTS); lists not in time, sites that can't be read,
   * or one that can't be started, held or stopped again: no action (fail closed).
   */
  private async startStopped(): Promise<void> {
    // ServiceWorker that couldn't be turned on sends no lists: refused below.
    if (!this.hasRegistrations || !this.hasVersions) await Promise.race([new Promise<void>((done) => (this.listed = done)), sleep(WORKER_LIST_MS)]);
    this.listed = null;
    if (!this.hasRegistrations || !this.hasVersions) throw new Error('no lists');
    const own = this.deps.ownSites();
    if (!own) throw new Error('sites unreadable');
    // Stopped by its own version's word (by its id: a waiting version of the same script running masks nothing: #618 r2),
    // and not one whose target this hold holds already (its kept session holds a wake: started by this lease, or
    // running at its begin; #618 r2, B: never started again).
    const stopped = [...this.versions.values()].filter(
      (v) =>
        v.status === 'activated' &&
        (v.runningStatus === 'stopped' || v.runningStatus === 'stopping') &&
        !this.targets.has(this.versionTargets.get(v.versionId) ?? '') &&
        this.registrations.has(v.registrationId) &&
        this.ours({ targetId: '', type: 'service_worker', url: v.scriptURL }, own),
    );
    if (stopped.length > MAX_STARTS) throw new Error('too many to start');
    for (const version of stopped) {
      if (this.deps.ended()) return;
      await this.deps.send('ServiceWorker.startWorker', { scopeURL: this.registrations.get(version.registrationId)! });
      const target = await this.findStarted(version);
      if (!target) throw new Error('not started');
      if (!(await this.take(target, 'started'))) throw new Error('not held');
      this.stoppedSeen.delete(version.versionId);
      await this.deps.send('ServiceWorker.stopWorker', { versionId: version.versionId });
      if (!(await this.stoppedAgain(version.versionId))) throw new Error('not stopped');
    }
  }

  /** The target of a version just started: its own, once the version's update says which (never by its script's address). */
  private async findStarted(version: Version): Promise<TargetInfo | null> {
    for (let waited = 0; waited < START_MS && !this.deps.ended(); waited += POLL_MS) {
      const targetId = this.versions.get(version.versionId)?.targetId;
      if (targetId && !this.targets.has(targetId)) {
        const found = (await this.workersThere()).find((t) => t.targetId === targetId);
        if (found) return found;
      }
      await sleep(POLL_MS);
    }
    return null;
  }

  /**
   * Whether a version started for the action has stopped since (ServiceWorker's updates say so): the instance that lets
   * its first request through is gone. A request may wake it again at once (the tab's own loads, through it): that one
   * starts under the session kept, held from its first request.
   */
  private async stoppedAgain(versionId: string): Promise<boolean> {
    for (let waited = 0; waited < START_MS && !this.deps.ended(); waited += POLL_MS) {
      if (this.stoppedSeen.has(versionId)) return true;
      await sleep(POLL_MS);
    }
    return this.deps.ended();
  }

  /**
   * One shared worker's block wanted on or off, sent after any of its commands still going: it sends the state wanted
   * when it runs, unless that's the one confirmed. One that fails or runs out leaves it unknown (sent again next time).
   */
  private setBlock(sessionId: string, held: Held, on: boolean): Promise<void> {
    held.want = on;
    const run = held.queue.then(async () => {
      if (!this.held.has(sessionId)) return;
      const want = held.want;
      if (held.confirmed === want) return;
      try {
        await this.deps.send('Network.setBlockedURLs', { urls: want ? ['*'] : [] }, sessionId);
        held.confirmed = want;
      } catch {
        held.confirmed = null;
      }
    });
    held.queue = run;
    return run;
  }

  /** The shared workers' blocks on or off; one still there that couldn't be turned on fails closed. */
  private async block(on: boolean): Promise<void> {
    const shared = [...this.held.entries()].filter(([, held]) => held.type === 'shared_worker');
    await Promise.all(shared.map(([sessionId, held]) => this.setBlock(sessionId, held, on)));
    if (on) for (const [sessionId, held] of shared) if (this.held.has(sessionId) && held.want && held.confirmed !== true) this.failed = true;
  }

  private track(work: Promise<unknown>): void {
    this.pending.add(work);
    void work.finally(() => this.pending.delete(work));
  }

  /** Workers being taken now, waited for (an action's input goes only once they're held), within SETTLE_MS. */
  private async settled(): Promise<void> {
    const until = Date.now() + SETTLE_MS;
    while (this.pending.size) {
      const left = until - Date.now();
      const done = left > 0 && (await Promise.race([Promise.all([...this.pending]).then(() => true), sleep(left).then(() => false)]));
      if (!done) {
        this.failed = true;
        return;
      }
    }
  }
}
