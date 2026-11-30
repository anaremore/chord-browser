/**
 * #608: while the assistant acts in a tab of yours, the site's own background workers are held too. The acted page's
 * script can have a context of its site that isn't the tab send for it: a shared worker (`port.postMessage`), or the
 * service worker (`postMessage`, or its fetch events). Those requests never pass through the tab's Fetch, so the lease
 * (user-watch.ts) holds the contexts themselves, on the tab's own debugger, for the lease's life:
 *
 * - **Which:** every `service_worker` and `shared_worker` target of the tab's browser context whose site is one of the
 *   tab's (reach.ts' sites: its frames', and where they're going). A `blob:` worker by its creator's site; one whose site
 *   can't be read counts as the tab's (fail closed). Chord's own (`chord:`) never.
 * - **A service worker:** attached, and Fetch on there: what it sends is paused in the tab's own hold (sends.ts, the same
 *   debugger), held and asked about as the tab's is during an action and its tail, yours after. Never stopped (a stop
 *   re-sends another tab's request under way, and cuts a `waitUntil` job). A stopped one of the tab's sites is started
 *   first (`ServiceWorker.startWorker`), so it's held from its first real request: an instance started so lets its very
 *   first request through, which a throwaway one (the prime, to an `.invalid` address) takes.
 * - **A shared worker:** Fetch holds nothing there (Electron 45.5's probes), so it's blocked, only during an action and
 *   its tail (`Network.setBlockedURLs`): a send fails, and the chat says so. Between actions it sends as ever.
 * - **One started during the lease** is found by discovery and taken as one there at the begin, never stopped (that
 *   would kill its install). What it sent before Chord saw it wasn't asked about, and the chat says so.
 * - **The tab's group** (#607's `relatedGroup`: windows it can reach; those of its own site refuse the action there):
 *   each member, whatever its site, is attached and held as the tab is (Fetch on, and its frames in other processes and
 *   its dedicated workers attached as they come), so a message the acted page posts it (`kid.postMessage`) that a
 *   listener there sends on is held too; and its sites' workers are taken as the tab's are (S6).
 * - **Two leases** (two tabs of one site): each holds its own session on the worker. Chromium pauses a request in each
 *   session in turn, and any one block blocks, so each lease's own action and tail decide, never the other's.
 * - **Ends** in order: the blocks cleared, Fetch off, then detached (what's held failed first, by the lease).
 *
 * Not held (#608's limits): another tab of the site woken by `BroadcastChannel`, a `storage` event or a polled cookie;
 * a page that waits out the tail; the first sends of a worker made during the action; WebSocket, WebRTC, WebTransport.
 */
import type { WebContents } from 'electron';
import { reachAddress, reachSiteOf } from './reach';

/** What the chat hears from here. */
export type WorkerNote = 'workerStopped' | 'workerLate';

/** One command, bounded (user-watch.ts' COMMAND_MS), rejecting on failure or time. */
export type WorkerSend = (method: string, params?: object, sessionId?: string) => Promise<unknown>;

export interface WorkerHoldDeps {
  send: WorkerSend;
  /** The sites the tab and its group have now (their frames' and where they're going), or null if they can't be read (every site, then). */
  sites(): Set<string> | null;
  /** The pages of the tab's group (#607), held as the tab is (S6). */
  members(): WebContents[];
  /** The page a page target is (Electron's webContents.fromDevToolsTargetId), if it's one. */
  pageOf(targetId: string): WebContents | undefined;
  /** Whether what the page sends is the assistant's now: an action, or its tail. */
  acting(): boolean;
  /** Whether the lease is over (nothing more turned on). */
  ended(): boolean;
  note(what: WorkerNote): void;
}

const TYPES = new Set(['service_worker', 'shared_worker']);
const FILTER = [...TYPES].map((type) => ({ type }));
/** Requests only, as the tab's own hold (user-watch.ts' PATTERNS). */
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
 * empty too, within a few ms in Electron 45.5).
 */
export const WORKER_LIST_MS = 250;
/** How long a started service worker's target is looked for. */
const START_MS = 1500;
const START_POLL_MS = 50;
/** The prime: a request nothing answers, which a started instance's leak takes (#608 r3). */
const PRIME = "fetch('http://chord-prime.invalid/').catch(() => 0); 0";

interface TargetInfo {
  targetId: string;
  type: string;
  url: string;
  browserContextId?: string;
}

interface Held {
  targetId: string;
  type: 'service_worker' | 'shared_worker';
  /** A shared worker's block is on now. */
  blocked: boolean;
  /** Each request's method, by id, till it's done (a shared worker's: to tell what a block stopped). */
  methods: Map<string, string>;
}

interface Version {
  registrationId: string;
  scriptURL: string;
  runningStatus: string;
  status: string;
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms).unref?.());
const isTarget = (t: unknown): t is TargetInfo => typeof (t as TargetInfo | null)?.targetId === 'string' && typeof (t as TargetInfo).type === 'string';

/** The lease's hold on its tab's sites' background workers. */
export class WorkerHold {
  /** By session id: the workers held. */
  private readonly held = new Map<string, Held>();
  /** Targets being attached now, or held. */
  private readonly targets = new Set<string>();
  /** S6: the group's pages' sessions, and their frames' (each: whether it's a member's page, whose auto-attach goes off). */
  private readonly members = new Map<string, boolean>();
  /** The tab's browser context, once known (null: it couldn't be read, and every context's workers count). */
  private context: string | null = null;
  private discovering = false;
  /** Discovery's cascade for targets already there, during the begin: they're the begin's, not late. */
  private beginning = true;
  private serviceWorkers = false;
  private readonly registrations = new Map<string, string>();
  private readonly versions = new Map<string, Version>();
  private listed: (() => void) | null = null;
  private hasRegistrations = false;
  private hasVersions = false;
  /** A context of the tab's sites that couldn't be held: the next action there is refused (fail closed). */
  failed = false;
  private readonly pending = new Set<Promise<unknown>>();

  constructor(private readonly deps: WorkerHoldDeps) {}

  /** The sessions it holds (the lease keeps them apart from its frames'). */
  has(sessionId: string | undefined): boolean {
    return sessionId !== undefined && this.held.has(sessionId);
  }

  /** Turned on early in the lease's set-up, so the service workers' list is in by the begin. */
  start(): void {
    this.track(
      this.deps.send('ServiceWorker.enable').then(
        () => void (this.serviceWorkers = true),
        () => undefined,
      ),
    );
  }

  /**
   * At the lease's begin, once its page and frames are held: every worker of the tab's sites taken, a stopped service
   * worker of them started and taken, and discovery on. False if one couldn't be held (the action is refused).
   */
  async begin(): Promise<boolean> {
    try {
      await this.settled();
      // Its context unknown (the read failed): every context's workers of its sites count (fail closed).
      const self = (await this.deps.send('Target.getTargetInfo').catch(() => undefined)) as { targetInfo?: { browserContextId?: unknown } } | undefined;
      const context = self?.targetInfo?.browserContextId;
      this.context = typeof context === 'string' ? context : null;
      await this.holdMembers();
      const listed = (await this.deps.send('Target.getTargets', { filter: FILTER })) as { targetInfos?: unknown[] } | undefined;
      const there = (listed?.targetInfos ?? []).filter(isTarget);
      await Promise.all(there.filter((t) => this.ours(t)).map((t) => this.take(t, 'begin')));
      await this.startStopped(there);
      if (this.deps.ended()) return true;
      this.discovering = true;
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
   * A frame of the tab went to another site (#608, S7): that site's workers taken too, as they're found now (one
   * stopped is woken by the page unheld: a stated limit, as a worker made during the action).
   */
  refresh(): void {
    if (this.beginning || this.deps.ended()) return;
    this.track(
      (async () => {
        const listed = (await this.deps.send('Target.getTargets', { filter: FILTER }).catch(() => undefined)) as { targetInfos?: unknown[] } | undefined;
        await Promise.all((listed?.targetInfos ?? []).filter(isTarget).filter((t) => !this.targets.has(t.targetId) && this.ours(t)).map((t) => this.take(t, 'begin')));
      })(),
    );
  }

  /** Each action's begin (a joined one too): the shared workers' blocks on, before any input. False: refuse it. */
  async actionOn(): Promise<boolean> {
    await this.settled();
    if (!this.failed) await this.block(true);
    return !this.failed;
  }

  /** The action's tail is over: the shared workers send as ever. */
  actionOff(): void {
    void this.block(false);
  }

  /**
   * A message on the tab's debugger: true if it's about a worker this holds (or one it attaches), so the lease's own
   * frame handling never sees it.
   */
  onMessage(method: string, params: unknown, sessionId?: string): boolean {
    const p = params as {
      sessionId?: string;
      targetInfo?: unknown;
      requestId?: string;
      request?: { method?: string };
      blockedReason?: string;
      registrations?: { registrationId: string; scopeURL: string; isDeleted?: boolean }[];
      versions?: Version[];
    };
    if (method === 'ServiceWorker.workerRegistrationUpdated') {
      for (const r of p.registrations ?? []) {
        if (r.isDeleted) this.registrations.delete(r.registrationId);
        else this.registrations.set(r.registrationId, r.scopeURL);
      }
      this.hasRegistrations = true;
      if (this.hasVersions) this.listed?.();
      return true;
    }
    if (method === 'ServiceWorker.workerVersionUpdated') {
      for (const v of p.versions ?? []) this.versions.set(`${v.registrationId}|${v.scriptURL}`, v);
      this.hasVersions = true;
      if (this.hasRegistrations) this.listed?.();
      return true;
    }
    // A member's frame or dedicated worker, announced by its auto-attach (S6): held as it starts.
    if (method === 'Target.attachedToTarget' && sessionId !== undefined && this.members.has(sessionId) && p.sessionId) {
      this.track(this.holdMemberChild(p.sessionId, isTarget(p.targetInfo) ? p.targetInfo.type : '', Boolean((params as { waitingForDebugger?: boolean }).waitingForDebugger)));
      return true;
    }
    // A worker or a member's page attached (this one's own attach): never a frame of the tab's.
    if (method === 'Target.attachedToTarget') return isTarget(p.targetInfo) && (TYPES.has(p.targetInfo.type) || this.targets.has(p.targetInfo.targetId));
    if (method === 'Target.detachedFromTarget' && p.sessionId && this.members.delete(p.sessionId)) return true;
    if (sessionId !== undefined && this.members.has(sessionId)) return true;
    if (method === 'Target.detachedFromTarget') {
      const gone = p.sessionId ? this.held.get(p.sessionId) : undefined;
      if (!gone) return false;
      // A worker gone (stopped, closed): forgotten quietly.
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
      if (method === 'Network.loadingFailed' && p.blockedReason === 'inspector' && held.blocked && how && !READS.has(how)) this.deps.note('workerStopped');
    }
    return true;
  }

  /** Everything let go of, in order: the blocks cleared, Fetch off, detached (what was held failed first: the lease's). */
  async end(): Promise<void> {
    this.discovering = false;
    const sessions = [...this.held.entries()];
    const members = [...this.members.entries()];
    this.held.clear();
    this.members.clear();
    this.targets.clear();
    // The page's own session's: never waited for (a hung page costs the lease's end nothing more: #370).
    void this.deps.send('Target.setDiscoverTargets', { discover: false }).catch(() => undefined);
    if (this.serviceWorkers) void this.deps.send('ServiceWorker.disable').catch(() => undefined);
    await Promise.all([
      ...sessions.map(async ([sessionId, held]) => {
        if (held.type === 'shared_worker') {
          await this.deps.send('Network.setBlockedURLs', { urls: [] }, sessionId).catch(() => undefined);
          await this.deps.send('Network.disable', {}, sessionId).catch(() => undefined);
        } else await this.deps.send('Fetch.disable', {}, sessionId).catch(() => undefined);
        await this.deps.send('Target.detachFromTarget', { sessionId }).catch(() => undefined);
      }),
      // S6: each member's Fetch off (its frames' too), its auto-attach off, then its page let go of (its frames with it).
      ...members.map(async ([sessionId]) => this.deps.send('Fetch.disable', {}, sessionId).catch(() => undefined)),
    ]);
    await Promise.all(
      members
        .filter(([, page]) => page)
        .map(async ([sessionId]) => {
          await this.deps.send('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }, sessionId).catch(() => undefined);
          await this.deps.send('Target.detachFromTarget', { sessionId }).catch(() => undefined);
        }),
    );
  }

  /**
   * S6: each page of the tab's group attached and held as the tab is: Fetch on, and its frames and dedicated workers
   * attached as they come. One that can't be found or held: no action (fail closed).
   */
  private async holdMembers(): Promise<void> {
    const members = this.deps.members();
    if (!members.length) return;
    const listed = (await this.deps.send('Target.getTargets', { filter: [{ type: 'page' }] })) as { targetInfos?: unknown[] } | undefined;
    const pages = (listed?.targetInfos ?? []).filter(isTarget);
    await Promise.all(
      members.map(async (member) => {
        const target = pages.find((t) => this.deps.pageOf(t.targetId) === member);
        if (!target) throw new Error('a member that can’t be found');
        this.targets.add(target.targetId);
        const attached = (await this.deps.send('Target.attachToTarget', { targetId: target.targetId, flatten: true })) as { sessionId?: unknown } | undefined;
        if (typeof attached?.sessionId !== 'string') throw new Error('a member that can’t be held');
        this.members.set(attached.sessionId, true);
        await this.deps.send('Fetch.enable', { patterns: PATTERNS }, attached.sessionId);
        await this.deps.send('Target.setAutoAttach', MEMBER_AUTO_ATTACH, attached.sessionId);
      }),
    );
  }

  /**
   * S6: a member's frame in another process (its requests held, its own frames attached) or dedicated worker (held by
   * its page's Fetch), let run once it's held; one that can't be held stays paused at its start (as the tab's).
   */
  private async holdMemberChild(sessionId: string, type: string, waiting: boolean): Promise<void> {
    this.members.set(sessionId, false);
    try {
      if (type !== 'worker') {
        await this.deps.send('Fetch.enable', { patterns: PATTERNS }, sessionId);
        await this.deps.send('Target.setAutoAttach', MEMBER_AUTO_ATTACH, sessionId);
      }
    } catch {
      if (!this.deps.ended() && this.members.has(sessionId)) this.failed = true;
      return;
    }
    if (waiting) await this.deps.send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => undefined);
  }

  /** Whether a worker is the tab's sites', in its context, and never Chord's own. */
  private ours(t: TargetInfo): boolean {
    if (!TYPES.has(t.type) || /^(chord|devtools|chrome):/i.test(t.url)) return false;
    if (this.context && t.browserContextId && t.browserContextId !== this.context) return false;
    const sites = this.deps.sites();
    if (!sites) return true;
    // A blob: by its creator's site; one whose site can't be read: the tab's (fail closed).
    const site = reachSiteOf(reachAddress(t.url));
    return site === null || sites.has(site);
  }

  /** One worker attached and held (a service worker) or ready to block (a shared one). */
  private async take(t: TargetInfo, how: 'begin' | 'late' | 'started'): Promise<void> {
    if (this.targets.has(t.targetId) || this.deps.ended()) return;
    this.targets.add(t.targetId);
    try {
      const attached = (await this.deps.send('Target.attachToTarget', { targetId: t.targetId, flatten: true })) as { sessionId?: unknown } | undefined;
      const sessionId = attached?.sessionId;
      if (typeof sessionId !== 'string') throw new Error('not attached');
      const held: Held = { targetId: t.targetId, type: t.type as Held['type'], blocked: false, methods: new Map() };
      this.held.set(sessionId, held);
      if (held.type === 'service_worker') {
        await this.deps.send('Fetch.enable', { patterns: PATTERNS }, sessionId);
        // Its leak taken by a request nothing answers (never awaited: it may never answer).
        if (how === 'started') void this.deps.send('Runtime.evaluate', { expression: PRIME }, sessionId).catch(() => undefined);
      } else {
        await this.deps.send('Network.enable', NETWORK_BUFFERS, sessionId);
        if (this.deps.acting() && !this.deps.ended()) {
          await this.deps.send('Network.setBlockedURLs', { urls: ['*'] }, sessionId);
          held.blocked = true;
        }
      }
      if (how === 'late') this.deps.note('workerLate');
    } catch {
      // Gone meanwhile (stopped, closed): nothing to hold. Otherwise it can't be held: fail closed.
      this.targets.delete(t.targetId);
      if (!this.deps.ended()) this.failed = true;
    }
  }

  /**
   * A stopped service worker of the tab's sites, started and taken before the action: held from its first real request
   * (a page's message would otherwise wake it unheld).
   */
  private async startStopped(there: TargetInfo[]): Promise<void> {
    if (!this.serviceWorkers) {
      // ServiceWorker couldn't be turned on: a stopped one can't be known (fail closed).
      this.failed = true;
      return;
    }
    if (!this.hasRegistrations || !this.hasVersions) await Promise.race([new Promise<void>((done) => (this.listed = done)), sleep(WORKER_LIST_MS)]);
    this.listed = null;
    const running = new Set(there.filter((t) => t.type === 'service_worker').map((t) => t.url));
    const scopes = new Set<string>();
    for (const v of this.versions.values()) {
      if (v.status !== 'activated' || v.runningStatus === 'running' || running.has(v.scriptURL)) continue;
      const scope = this.registrations.get(v.registrationId);
      if (scope && this.ours({ targetId: '', type: 'service_worker', url: v.scriptURL })) scopes.add(scope);
    }
    for (const scopeURL of scopes) {
      if (this.deps.ended()) return;
      await this.deps.send('ServiceWorker.startWorker', { scopeURL });
      const target = await this.findStarted(scopeURL);
      if (!target) throw new Error('not started');
      await this.take(target, 'started');
    }
  }

  /** The target of a service worker just started, by its scope's registration's script. */
  private async findStarted(scopeURL: string): Promise<TargetInfo | null> {
    const scripts = new Set([...this.versions.values()].filter((v) => this.registrations.get(v.registrationId) === scopeURL).map((v) => v.scriptURL));
    for (let waited = 0; waited < START_MS && !this.deps.ended(); waited += START_POLL_MS) {
      const listed = (await this.deps.send('Target.getTargets', { filter: [{ type: 'service_worker' }] })) as { targetInfos?: unknown[] } | undefined;
      const found = (listed?.targetInfos ?? []).filter(isTarget).find((t) => scripts.has(t.url) && (!this.context || !t.browserContextId || t.browserContextId === this.context));
      if (found) return found;
      await sleep(START_POLL_MS);
    }
    return null;
  }

  /** The shared workers' blocks on or off (each command bounded; one that can't be turned on fails closed). */
  private async block(on: boolean): Promise<void> {
    await Promise.all(
      [...this.held.entries()]
        .filter(([, held]) => held.type === 'shared_worker' && held.blocked !== on)
        .map(async ([sessionId, held]) => {
          try {
            await this.deps.send('Network.setBlockedURLs', { urls: on ? ['*'] : [] }, sessionId);
            held.blocked = on;
          } catch {
            // Gone meanwhile: forgotten as it detaches. Still there and not blocked: fail closed.
            if (on && this.held.has(sessionId)) this.failed = true;
          }
        }),
    );
  }

  private track(work: Promise<void>): void {
    this.pending.add(work);
    void work.finally(() => this.pending.delete(work));
  }

  /** Workers being taken now, waited for (an action's input goes only once they're held). */
  private async settled(): Promise<void> {
    while (this.pending.size) await Promise.all([...this.pending]);
  }
}
