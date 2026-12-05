/**
 * Proxies (ARCHITECTURE.md §9, *Proxies*): every session gets the proxy it
 * should before its first request. Electron sets proxies per session, so a
 * chord with a proxy of its own keeps its own sign-ins; every other session
 * (shared sign-ins, private windows, Chord's own requests) takes the proxy for
 * every chord.
 *
 * - **Made with it.** `app`'s session-created fires inside
 *   session.fromPartition, before anything can use the session; it gets its
 *   proxy there. Profiles' sessions are made through `make`, which says whose.
 * - **Nothing loads first.** setProxy resolves before Chromium's network
 *   service uses the new config (#462: a session made just now sent its first
 *   request direct). So each try sets a check proxy that answers nothing
 *   (CHECK_PROXY), waits until the network service answers it, sets the config
 *   wanted, waits until the answer is anything else, and only then closes the
 *   old connections; until then `ready` is pending, and TabManager and Chord's
 *   own requests wait for it. A network service that never answers fails
 *   closed, as a failed setProxy does. Idle and pooled connections close; a
 *   response still streaming or a WebSocket would stay on the route it opened
 *   on, so once a changed route has taken, the session's pages close and come
 *   back from their history (`rerouted`, through the gate: off-screen tabs
 *   sleep, Peeks and mini windows become tabs) and its extensions' workers start
 *   again (#467, #525). A session's first route, as it's made, is no change.
 * - **No work without one.** A session that should use the system's proxy,
 *   as Electron's do already, is never touched: no setProxy, nothing pending.
 * - **WebRTC** sends nothing past a proxy: its pages get `disable_non_proxied_udp`.
 * - **A proxy that can't be set never lets a page through (#325).** The page gate
 *   lets a page load once `ready` resolves or rejects, so a failed setProxy does
 *   neither: the wait resolves only once the config wanted now has taken. It's
 *   not counted as applied, it's tried again (1, 2, 4, 8, 16 s, then every 30 s),
 *   a new config replaces it, and `failing()` says whose and why (Settings).
 *   WebRTC is strict from the moment a proxy is wanted, and back to default
 *   only once a direct config has taken.
 * - **Nothing at all goes out meanwhile (#331).** The gate holds the loads
 *   Chord starts; a page already open (its fetch, a navigation it makes, a
 *   WebSocket, a service worker) would still go out the old way. So while the
 *   proxy is failing, the session cancels every http(s) and ws(s) request
 *   (requests.ts' dispatcher), and its open connections are closed. Offline
 *   network emulation stops none of those in Electron 45 (measured, #331).
 *   Launch waits for each proxy to take or fail, never on one failing.
 *
 * Nothing per request: Chromium applies the proxy in its network service.
 */
import { DEFAULT_PROXY_CONFIG, proxied, proxyConfig, type ProfileId, type ProxySettings } from '@chord/core';
import type { Session, WebContents } from 'electron';
import { requestDispatcher } from './requests';

/** Whose proxy a session takes: a profile's (its chord's own, if it has one), or null for Chord's own sessions. */
export type ProxyOwner = ProfileId | null;

export interface ProxiesDeps {
  /** The proxy an owner's sessions use now. */
  proxyFor(owner: ProxyOwner): ProxySettings;
  /** Every page and view there is, for WebRTC's policy. */
  contents(): Iterable<WebContents>;
  /** What `failing()` says changed (#325): a proxy began failing, or took. */
  changed?(): void;
  /** Whether an owner's sessions are any live chord's (or Chord's own, null): a failing proxy no one uses isn't retried. */
  inUse?(owner: ProxyOwner): boolean;
  /**
   * The session's proxy just began failing (#331): its open pages are held, their documents closed. The block stops
   * what they'd start next, but a page open before it (in a session with extensions) sends around it (measured).
   */
  failed?(ses: Session): void;
  /**
   * The session's route just changed (a config in use replaced by another that took): what its pages opened before
   * (a response still streaming, a WebSocket) stays on the old route, as closeAllConnections closes only idle and
   * pooled connections (#467, measured). Its pages close and come back from their history (off-screen tabs sleep, Peeks
   * and mini windows become tabs: `Browser.reroutePages`), so they open them anew on the new route.
   */
  rerouted?(ses: Session): void;
}

interface Tracked {
  owner: ProxyOwner;
  /** The config setProxy last took, as JSON: Electron's own (the system's) until Chord sets one. */
  applied: string;
  /** The config wanted now, as JSON: being set while it isn't `applied`. */
  wanted: string;
  /** WebRTC's policy now: strict (`disable_non_proxied_udp`) or not. */
  proxied: boolean;
  /** Whether the config wanted is behind a proxy: WebRTC turns strict at once, and loosens once a direct one took. */
  wantedProxied: boolean;
  /** The wanted config has answered (taken, or failed) since it was wanted: launch waits for no more than that. */
  answered: boolean;
  /** While the proxy is failing: the session's every http(s) and ws(s) request cancelled (removed once it takes). */
  block: (() => void) | null;
  /**
   * Until the config wanted now has taken (setProxy answered, old connections closed): what the session's next
   * request waits for. One promise per change, resolved only by success, never settled by a failure (#325).
   */
  pending: Promise<void> | null;
  resolve: (() => void) | null;
  /** The try under way, if any: a newer config's try waits for it to answer first. */
  attempt: Promise<unknown> | null;
  /** Why the wanted config didn't take, while it hasn't; and the next try. */
  failure: string | null;
  retry: ReturnType<typeof setTimeout> | null;
  tries: number;
  /** Failing for an owner no live chord uses: not retried until a chord does again (make, sync). */
  parked: boolean;
  /**
   * The config the session's requests last went by: `rerouted` when it changes (#467). Null until its first one is in
   * place (being set as it's made, or before the settings were read): that one is no change of route, as nothing of
   * the session's has loaded yet.
   */
  route: string | null;
  /**
   * A config other than `route` took since it was last settled (A, then B taking, then A again before B's try was
   * settled: round 1 of #525, N1): the session's pages may have opened something on it, so the next settle reroutes.
   */
  moved: boolean;
}

const SYSTEM = JSON.stringify(DEFAULT_PROXY_CONFIG);

/** `applied` once setProxy has changed what's in place but closing the old connections hasn't answered: not known. */
const UNKNOWN = 'unknown';

/**
 * The check proxy (#464, Opus's sentinel): a proxy that answers nothing, port 9 on this computer, a port Chromium won't
 * connect to. Each try sets it first and waits until the network service answers it, then sets the config wanted and
 * waits until the answer is anything else. So whatever the config (a server, a PAC file's, direct, the system's), its
 * answer needn't be known ahead, bypass rules needn't be read, and a request between the two fails at the check proxy:
 * none goes direct. An address, never a name, so a request landing on it looks nothing up on this computer; and
 * `<-loopback>`, so this computer's own addresses (which Chromium otherwise sends around any proxy) go to it too
 * (#464 r2, Fable's SF1 and N1).
 */
export const CHECK_PROXY = { mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:9', proxyBypassRules: '<-loopback>' } as const;
/** What resolveProxy answers for `PROBE` while CHECK_PROXY is in use, as Chromium writes it. */
const CHECK_ANSWER = 'proxy 127.0.0.1:9';
/** The address asked about: an address too (TEST-NET-1), so a PAC file's `dnsResolve` looks nothing up for it. */
const PROBE = 'https://192.0.2.1/';
/** The waits between asks before a config counts as not taken (#462): 5, 10, 20… ms, then 200 ms, about 1.5 s in all. */
const TAKEN_WAITS_MS = [0, 5, 10, 20, 40, 80, 160, 200, 200, 200, 200, 200, 200];
/** One ask at most this long: a PAC file on a slow host fails the try (said, held, tried again), never holds launch. */
const ASK_MS = 10_000;

/** The first proxy resolveProxy answers for PROBE, lower case; a timeout (ASK_MS) rejects. */
function ask(ses: Session): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('The network service didn’t answer which proxy it uses')), ASK_MS);
  });
  return Promise.race([ses.resolveProxy(PROBE), timeout])
    .then((answer) => answer.split(';')[0]!.trim().toLowerCase())
    .finally(() => clearTimeout(timer));
}

/**
 * Asked until `done` says the answer is the one wanted, within TAKEN_WAITS_MS; rejects if it never is (the try fails
 * closed), and stops asking once `current` says a newer config is wanted (#464, Opus's N2).
 */
async function answered(ses: Session, current: () => boolean, done: (answer: string) => boolean, what: string): Promise<void> {
  let last = '';
  for (const wait of TAKEN_WAITS_MS) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    if (!current()) throw new Error('a newer config is wanted');
    last = await ask(ses);
    if (done(last)) return;
  }
  throw new Error(`${what} didn't take in the network service (it said ${last || 'nothing'})`);
}

/**
 * A session that reaches nothing: its proxy is one that isn't there, this computer's own addresses included. Resolves once
 * the network service answers with it (setting it isn't the same as its being in use, #462); rejects if it never does.
 */
export async function seal(ses: Session): Promise<void> {
  await ses.setProxy(CHECK_PROXY);
  await answered(ses, () => true, (answer) => answer === CHECK_ANSWER, 'The proxy that isn’t there');
}

/** After a failed setProxy, the waits before each next try: then the last, for as long as it's wanted. */
const RETRY_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];

/** What a session can send while its proxy is failing: nothing on the web (Chord's own pages and extensions' aren't). */
const BLOCKED = ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'];

export class Proxies {
  private deps: ProxiesDeps | null = null;
  private readonly sessions = new Map<Session, Tracked>();
  /** The owner of the session `make` is making, for `created`. */
  private making: ProxyOwner = null;

  /** While `exempt` is making a session: not one of ours. */
  private exempting = false;

  /**
   * A session that's never given a proxy from the settings, and whose pages' WebRTC is never loosened: one that must reach
   * nothing, and has `seal` for that (the speech engine's, S21). Forgetting one afterwards isn't enough: a try that has
   * begun goes on.
   */
  exempt(create: () => Session): Session {
    this.exempting = true;
    try {
      return create();
    } finally {
      this.exempting = false;
    }
  }

  /** The saved settings are read: every session made so far gets its proxy, and each one from now on as it's made. */
  start(deps: ProxiesDeps): void {
    this.deps = deps;
    this.sync();
  }

  /** Electron made a session (`app`'s session-created): its proxy is set now, before anything can use it. */
  created(ses: Session): void {
    if (this.exempting || this.sessions.has(ses)) return;
    this.sessions.set(ses, {
      owner: this.making,
      applied: SYSTEM,
      wanted: SYSTEM,
      proxied: false,
      wantedProxied: false,
      answered: true,
      block: null,
      pending: null,
      resolve: null,
      attempt: null,
      failure: null,
      retry: null,
      tries: 0,
      parked: false,
      route: null,
      moved: false,
    });
    this.apply(ses);
    // Nothing to set (the system's, in place): that's its route from the start.
    const made = this.sessions.get(ses)!;
    if (this.deps && !made.attempt && made.applied === made.wanted) made.route = made.applied;
  }

  /** A profile's session (or, with null, one of Chord's own): `create` calls session.fromPartition. */
  make(owner: ProxyOwner, create: () => Session): Session {
    this.making = owner;
    try {
      const ses = create();
      const tracked = this.sessions.get(ses);
      if (!tracked) this.created(ses);
      else if (tracked.parked) this.apply(ses);
      else if (tracked.owner !== owner) {
        // fromPartition handed back a session made before, for someone else.
        tracked.owner = owner;
        this.apply(ses);
      }
      return ses;
    } finally {
      this.making = null;
    }
  }

  /** What a request in this session waits for first; null (almost always) when its proxy is in place. */
  ready(ses: Session): Promise<void> | null {
    return this.sessions.get(ses)?.pending ?? null;
  }

  /** Every session's proxy is in place; null when none is pending. */
  settled(): Promise<void> | null {
    const pending = [...this.sessions.values()].flatMap((t) => (t.pending ? [t.pending] : []));
    return pending.length > 0 ? Promise.all(pending).then(() => undefined) : null;
  }

  private readonly waiters = new Set<() => void>();

  /**
   * Every session's proxy has taken or failed (#331): what launch waits for. A failing one never takes until fixed,
   * and the window (with Settings, where it's said) must open meanwhile; its pages stay held, nothing goes out.
   */
  settledOrFailing(): Promise<void> | null {
    const waiting = () => [...this.sessions.values()].some((t) => t.pending && !t.answered);
    if (!waiting()) return null;
    return new Promise<void>((resolve) => {
      const check = () => {
        if (waiting()) return;
        this.waiters.delete(check);
        resolve();
      };
      this.waiters.add(check);
    });
  }

  /**
   * The session's proxy has taken, or has failed and the session is held (#331's block): what an extension's load
   * waits for, so its worker's first request never goes out before the proxy is in place, and a failing proxy never
   * leaves the load waiting for good (#468). Null when nothing's being set.
   */
  takenOrHeld(ses: Session): Promise<void> | null {
    const waiting = () => {
      const tracked = this.sessions.get(ses);
      return Boolean(tracked?.pending && !tracked.answered);
    };
    if (!waiting()) return null;
    return new Promise<void>((resolve) => {
      const check = () => {
        if (waiting()) return;
        this.waiters.delete(check);
        resolve();
      };
      this.waiters.add(check);
    });
  }

  /** A private window's session is gone with it. */
  forget(ses: Session): void {
    const tracked = this.sessions.get(ses);
    if (tracked?.retry) clearTimeout(tracked.retry);
    tracked?.block?.();
    this.sessions.delete(ses);
    if (tracked && tracked.failure !== null && !this.stopped) this.deps?.changed?.();
    this.wake();
  }

  private stopped = false;

  /** Quitting (Neon's N-SF2 on #331): no more tries, no more word of failures; what's in place stays as it is. */
  stop(): void {
    this.stopped = true;
    for (const tracked of this.sessions.values()) {
      if (tracked.retry) clearTimeout(tracked.retry);
      tracked.retry = null;
    }
  }

  /** Whether the session's proxy is failing now, so it sends nothing on the web (#331). */
  blocked(ses: Session): boolean {
    return this.sessions.get(ses)?.block != null;
  }

  /**
   * Whether a request main starts itself must wait (#331, Neon's SF2-r2): the proxy is failing, or still being set.
   * A download from main (downloadURL) goes around the session's requests, so it asks this first, when it's started.
   */
  holding(ses: Session): boolean {
    return this.blocked(ses) || this.ready(ses) !== null;
  }

  /** Try again now (Settings' Try again, #325): the sessions of `owner` whose proxy can't be set, or with null, every one. */
  retry(owner: ProxyOwner | null): void {
    // Quitting: nothing more is tried (Neon's nit on #331).
    if (this.stopped) return;
    for (const [ses, tracked] of this.sessions) {
      // One under way answers by itself: never a second chain beside it (Opus's SF1 on #331).
      if (tracked.failure === null || tracked.attempt || (owner !== null && tracked.owner !== owner)) continue;
      if (tracked.retry) clearTimeout(tracked.retry);
      tracked.retry = null;
      this.attempt(ses, tracked);
    }
  }

  /** Whose proxy can't be set now, and why (Settings, #325): one entry per owner. */
  failing(): { owner: ProxyOwner; reason: string }[] {
    const out = new Map<ProxyOwner, string>();
    for (const t of this.sessions.values()) if (t.failure !== null && !out.has(t.owner)) out.set(t.owner, t.failure);
    return [...out].map(([owner, reason]) => ({ owner, reason }));
  }

  /** The proxy for every chord, or a chord's own or its sign-ins, changed: each session that should now use another one gets it. */
  sync(): void {
    for (const ses of this.sessions.keys()) this.apply(ses);
  }

  /** A page or view was made: behind a proxy, its WebRTC sends nothing around it. */
  contentsCreated(contents: WebContents): void {
    if (this.sessions.get(contents.session)?.proxied) contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  }

  private apply(ses: Session): void {
    const tracked = this.sessions.get(ses);
    if (!tracked || !this.deps) return;
    const proxy = this.deps.proxyFor(tracked.owner);
    const key = JSON.stringify(proxyConfig(proxy));
    // WebRTC: strict from the moment a proxy is wanted, before it has taken; a direct one loosens it once it took (#325).
    tracked.wantedProxied = proxied(proxy);
    if (tracked.wantedProxied) this.webrtc(ses, tracked, true);
    if (key === tracked.wanted) {
      // In place: nothing to do. Being set: its try answers. Failing: try it again now (Settings synced, or asked, or
      // a chord using it again after it was parked), unless a try is under way, which answers by itself (#331).
      tracked.parked = false;
      // In place from the start (the system's, before the settings were read): its first route (#467).
      if (tracked.route === null && !tracked.attempt && tracked.applied === key) tracked.route = key;
      if (!tracked.pending || tracked.failure === null || tracked.attempt || this.stopped) return;
      if (tracked.retry) clearTimeout(tracked.retry);
      tracked.retry = null;
      this.attempt(ses, tracked);
      return;
    }
    ((globalThis as unknown as { __proxyLog?: string[] }).__proxyLog ??= []).push(`${Date.now()} proxy want ${String(tracked.owner)} ${key} (was ${tracked.wanted}, applied ${tracked.applied}, route ${tracked.route})`);
    tracked.wanted = key;
    tracked.answered = false;
    tracked.tries = 0;
    tracked.parked = false;
    // A new config: the old one's failure isn't what's said any more (Neon's N-SF6 on #331). Still held meanwhile.
    if (tracked.failure !== null) {
      tracked.failure = null;
      if (!this.stopped) this.deps?.changed?.();
    }
    if (tracked.retry) clearTimeout(tracked.retry);
    tracked.retry = null;
    if (key === tracked.applied && !tracked.attempt) {
      // Back to what's in place, before the other took: nothing to set, and what waited goes on.
      this.settle(ses, tracked, null);
      return;
    }
    // One wait per change, until the config wanted takes; a newer one replaces the one being set, under the same wait.
    tracked.pending ??= new Promise<void>((resolve) => (tracked.resolve = resolve));
    this.attempt(ses, tracked);
  }

  /**
   * One try at the config wanted now. Connections opened the old way (pooled, or still open) don't carry on:
   * closing them ends what's in flight, so whatever waits for `ready` starts only after. A try waits for the one
   * under way to answer first, so an older one's closing never cuts the newer one's requests.
   */
  private attempt(ses: Session, tracked: Tracked): void {
    const key = tracked.wanted;
    const config = JSON.parse(key) as Parameters<Session['setProxy']>[0];
    // What's in place: unknown from the moment setProxy changed it until the old connections are closed and the
    // network service uses it (`taken`), then the config (Opus's SF2, Neon's B2 on #331; #462: a session made just
    // now too, whose first request went direct). A close or a check that fails leaves it unknown: any config is set
    // again. A try queued behind another for a config no longer wanted: skipped, never set over the newer one.
    const current = () => key === tracked.wanted && this.sessions.get(ses) === tracked && !this.stopped;
    // In this order (#464, B1): closing connections right after setProxy cancelled a PAC file's download, and closing
    // before the config took left a connection made in between on the old route. The check proxy first (CHECK_PROXY),
    // then the config wanted, each until the network service answers it; then the old connections go.
    const set = (): Promise<void> =>
      key !== tracked.wanted
        ? Promise.reject(new Error('a newer config is wanted'))
        : // In place already (A, then B, then A again, its first try having taken meanwhile): nothing to set, and never
          // the check proxy again with nothing waiting on it (#464 r2, Fable's N2).
          tracked.applied === key
          ? Promise.resolve()
          : ses
            .setProxy(CHECK_PROXY)
            .then(() => {
              tracked.applied = UNKNOWN;
              return answered(ses, current, (answer) => answer === CHECK_ANSWER, 'The check proxy');
            })
            .then(() => ses.setProxy(config))
            // Any answer but the check proxy's is the config wanted: the only other one set. A direct one is DIRECT,
            // as a system with none says too; neither goes anywhere but where it's set to (#464, Opus's N4). An empty
            // one can be a PAC file that failed to load: that config is in use all the same, and its requests fail
            // closed (Electron makes a PAC mandatory), never direct (#464 r2, Opus's nit).
            .then(() => answered(ses, current, (answer) => answer !== CHECK_ANSWER, 'The proxy'))
            .then(() => ses.closeAllConnections())
            .then(() => {
              tracked.applied = key;
              if (tracked.route !== null && tracked.route !== key) tracked.moved = true;
            });
    const attempt: Promise<unknown> = (tracked.attempt ? tracked.attempt.then(set, set) : set()).then(
      () => {
        if (tracked.attempt === attempt) tracked.attempt = null;
        // Forgotten meanwhile (a private window closed): nothing to say (Neon's N2 on #331).
        if (this.sessions.get(ses) !== tracked) return;
        // A newer config was wanted meanwhile: its own try follows this one, and the wait stays for it.
        if (key !== tracked.wanted) return;
        this.settle(ses, tracked, null);
        // On a new route now: what its pages opened on the old one ends with them, as they load again (#467).
        const before = tracked.route;
        const moved = tracked.moved || (before !== null && before !== key);
        tracked.route = key;
        tracked.moved = false;
        ((globalThis as unknown as { __proxyLog?: string[] }).__proxyLog ??= []).push(`${Date.now()} proxy took ${String(tracked.owner)} ${key} before=${before} moved=${moved}`);
        if (before !== null && moved && !this.stopped) this.deps?.rerouted?.(ses);
      },
      (error: unknown) => {
        if (tracked.attempt === attempt) tracked.attempt = null;
        // Not wanted any more, forgotten, or quitting (a try stopped mid-ask: #464 r2, Opus's nit): nothing to say.
        if (key !== tracked.wanted || this.sessions.get(ses) !== tracked || this.stopped) return;
        ((globalThis as unknown as { __proxyLog?: string[] }).__proxyLog ??= []).push(`${Date.now()} proxy failed ${String(tracked.owner)} ${key}: ${String(error)}`);
        console.error('Setting a proxy failed:', error);
        this.settle(ses, tracked, error instanceof Error ? error.message : String(error));
        // One timer at a time: a try started meanwhile (Settings, a sync) never forks a second chain (Opus's SF1 on #331).
        if (tracked.retry) clearTimeout(tracked.retry);
        const wait = RETRY_MS[Math.min(tracked.tries, RETRY_MS.length - 1)]!;
        tracked.tries += 1;
        if (this.stopped) return;
        tracked.retry = setTimeout(() => {
          tracked.retry = null;
          if (this.sessions.get(ses) !== tracked || tracked.wanted !== key || tracked.attempt || this.stopped) return;
          // No live chord uses it: parked until one does (Neon's N-SF7 on #331); make() and sync() pick it up again.
          if (this.deps?.inUse && !this.deps.inUse(tracked.owner)) {
            tracked.parked = true;
            return;
          }
          this.attempt(ses, tracked);
        }, wait);
        tracked.retry.unref?.();
      },
    );
    tracked.attempt = attempt;
  }

  /**
   * The config wanted took (`failure` null), or didn't. Took: what waits goes on, the block goes, and WebRTC follows
   * it. Didn't: the session sends nothing on the web until it does (#331). `changed` when the failure differs.
   */
  private settle(ses: Session, tracked: Tracked, failure: string | null): void {
    tracked.answered = true;
    if (failure === null) {
      tracked.tries = 0;
      // A failed try's next one, still waiting, isn't wanted: it would set and close again a moment later (#464, Fable).
      if (tracked.retry) clearTimeout(tracked.retry);
      tracked.retry = null;
      tracked.resolve?.();
      tracked.resolve = null;
      tracked.pending = null;
      this.webrtc(ses, tracked, tracked.wantedProxied);
      // Ad blocking and extensions apply again to the pages open throughout, with no reload (measured, #331).
      tracked.block?.();
      tracked.block = null;
    } else if (!tracked.block) {
      tracked.block = requestDispatcher(ses).add({ urls: BLOCKED, handle: () => 'cancel' });
      void ses.closeAllConnections().catch(() => {});
      if (!this.stopped) this.deps?.failed?.(ses);
    }
    this.wake();
    if (tracked.failure === failure) return;
    tracked.failure = failure;
    if (!this.stopped) this.deps?.changed?.();
  }

  /** WebRTC's policy for the session's pages: strict or default. */
  private webrtc(ses: Session, tracked: Tracked, strict: boolean): void {
    if (tracked.proxied === strict || !this.deps) return;
    tracked.proxied = strict;
    for (const contents of this.deps.contents()) {
      if (!contents.isDestroyed() && contents.session === ses) contents.setWebRTCIPHandlingPolicy(strict ? 'disable_non_proxied_udp' : 'default');
    }
  }

  private wake(): void {
    for (const check of [...this.waiters]) check();
  }
}

/** The one for the whole app: session-created is the app's event, and Chord's own requests wait on it (updates, lists, suggestions). */
export const proxies = new Proxies();
