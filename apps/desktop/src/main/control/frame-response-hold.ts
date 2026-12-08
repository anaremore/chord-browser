/**
 * #642: a frame's cross-process `Document` response held while what a tab sends is the assistant's (an action, and its
 * input's tail). Chromium (156+) detaches an out-of-process frame's devtools session 1–2 ms after the response of the
 * navigation that moves it to another process is continued (`RenderFrameDevToolsAgentHost::ReadyToCommitNavigation`):
 * up to 2.8 s before the commit when the old document keeps its main thread busy. What that document sends meanwhile
 * (a burst of POSTs, a form, its `pagehide` beacon, a keepalive fetch, an unload send) is paused by no one. Freezing the
 * frame instead (`Page.setWebLifecycleState`) is refused on a frame's target (measured). Holding the response holds the
 * detach: nothing goes out unpaused while the response waits (the #642 spike: every escaped send stopped).
 *
 * The window, per action (`beginAction`): from its begin, until its input's tail is over (`inputSent` + TAIL_MS; each
 * input moves it on). While a step runs, `FrameResponses` never waits on `end` alone (a step waits for the load it
 * started before it ends: holding past `inputSent` + TAIL_MS for a long wait would stall that load); when the last open
 * action ends and `user-watch.ts` starts `sendsUntil`, the caller marks `inputSent` there too so the frame hold matches
 * `sendsUntil`. An action that ends with no input while another stays open needs no tail of its own. One that never
 * sends input or ends is let go of at CAP_MS from its begin, so no frame is ever wedged. Actions overlap: the window is
 * the latest of theirs.
 *
 * Not held: the page's own top (its session isn't a frame's: the caller's), and a redirect: a 301, 302, 303, 307 or 308
 * with a Location that isn't empty, as Chromium follows one (`HttpResponseHeaders::IsRedirect`; no commit is readied on
 * its hop, and its next request is paused at the request stage as any). Any other 3xx (a 304 for a cached document, a
 * 300, a 302 with no Location, or one whose headers weren't heard) commits as a document, and is held as one. So is a
 * navigation that failed on the network (`responseErrorReason`: DNS, a refused connection, TLS): let go, its error page
 * (`chrome-error://chromewebdata/`) commits in another process, and detaches the frame's session as a document does.
 *
 * Failed, held or new, never continued: a frame's response on a page closing (#939; `closing` asks per session), and
 * every frame's document response through a revoked lease's drain (`revoke`): for its `drainMs`, and while any action
 * under way at the revoke hasn't ended (a step's load still settling; each to its cap at most). Its old document's
 * sends are being failed then, and a commit would detach its session under them.
 *
 * Each held response is settled once at most: continued as the window ends or `releaseAll` runs, failed by `dropAll`,
 * `revoke` or a closing page, or forgotten with no word as its session detaches (`sessionDetached`) or the debugger
 * goes (`clear`). Letting go settles them one at a time, each as the module stands then: a debugger call that calls
 * back in (a detach, a drop, a page closing) decides the rest. What the debugger answers (late, or a refusal from a
 * frame gone meanwhile) is never awaited.
 */

/** How long a frame's response stays held after the action's latest input (the assistant's sends tail). */
export const TAIL_MS = 1500;
/** An action that neither sends input nor ends lets its frames go this long after its begin. */
export const CAP_MS = 10_000;

/**
 * What a frame's session in another process pauses on a tab of yours (the assistant's lease: user-watch.ts, and a
 * window of its group's frames: workers.ts): every request at its start, and its own document's response, held here.
 * Never on a page's own top session (its target outlives a process swap: the #642 spike's T4): its requests only.
 */
export const FRAME_PATTERNS = [
  { urlPattern: '*', requestStage: 'Request' },
  { resourceType: 'Document', requestStage: 'Response' },
];

/** Who hears that Chord acted in a page for the assistant (user-watch.ts: its lease's actions' `inputSent`). */
const acted = new Set<(contents: object) => void>();

/** Listens for `agentActed`; the returned function stops it. */
export function onAgentActed(listener: (contents: object) => void): () => void {
  acted.add(listener);
  return () => void acted.delete(listener);
}

/**
 * Chord just sent the page a step's input (control/input.ts' `sendAgentInput`) or acted on it another way (control/
 * page.ts: text inserted, a script's change, a load it started): its tail starts now.
 */
export function agentActed(contents: object): void {
  for (const listener of acted) listener(contents);
}

/** The statuses Chromium follows as a redirect, given a Location. */
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * A frame's response paused by `Fetch.requestPaused` (its response stage), as held: what was heard of it, so it can be
 * let go of as Chromium takes it. A network error's (`responseErrorReason`) is settled by `Fetch.continueRequest`;
 * any other by `Fetch.continueResponse` (with its status, to give headers).
 */
export interface PausedResponse {
  requestId: string;
  sessionId: string;
  responseStatusCode?: number;
  responseHeaders?: readonly { name: string; value: string }[];
  responseErrorReason?: string;
}

/** What `onResponse` reads of a `Fetch.requestPaused`. */
export interface PausedEvent {
  requestId: string;
  sessionId?: string;
  responseStatusCode?: number;
  responseHeaders?: readonly { name: string; value: string }[];
  responseErrorReason?: string;
}

export interface FrameResponseDeps {
  /**
   * Lets it go on its session: `Fetch.continueRequest` for a network error's (`responseErrorReason`), else
   * `Fetch.continueResponse`. A refusal (its frame gone) is caught here.
   */
  continueResponse(paused: PausedResponse): void | Promise<unknown>;
  /**
   * `Fetch.failRequest` on its session, with `errorReason: 'Aborted'`, never `'BlockedByClient'` or another: an
   * aborted navigation commits no error page, where any other failure commits one (in another process: the frame's
   * session would detach as a document's commit detaches it). A refusal is caught here.
   */
  failResponse(paused: PausedResponse): void | Promise<unknown>;
  /** That session's page is closing (#939): what a frame's response brings fails. */
  closing?: (sessionId: string) => boolean;
  /** The clock, in ms (monotonic: main's `performance.now()`). */
  now?: () => number;
  tailMs?: number;
  capMs?: number;
}

/** One action's part in the window: its input sent (again), and its end. Each is a no-op once it's ended or let go of. */
export interface HeldAction {
  inputSent(): void;
  end(): void;
}

/** What `onResponse` did: the caller continues a `pass`; a `held` or `failed` one is this module's. */
export type ResponseHold = 'pass' | 'held' | 'failed';

interface Action {
  begunAt: number;
  inputAt: number | null;
  ended: boolean;
  /** The window it's part of: `releaseAll`, `dropAll`, `revoke` and `clear` start another, and it's let go of. */
  epoch: number;
}

export class FrameResponses {
  private readonly tailMs: number;
  private readonly capMs: number;
  private readonly now: () => number;
  /** Actions whose window may not be over yet. */
  private readonly actions = new Set<Action>();
  /** This window's actions not ended yet (each to its cap): what a revoke finds under way. */
  private readonly open = new Set<Action>();
  /** Actions under way as a lease was revoked: every frame's document response fails until each ends or hits its cap. */
  private readonly settling = new Set<Action>();
  /** Held, in arrival order. */
  private held: PausedResponse[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private epoch = 0;
  /** A revoked lease's drain ends then: every frame's document response fails until it does. */
  private drainUntil = -Infinity;

  constructor(private readonly deps: FrameResponseDeps) {
    this.tailMs = deps.tailMs ?? TAIL_MS;
    this.capMs = deps.capMs ?? CAP_MS;
    this.now = deps.now ?? (() => performance.now());
  }

  beginAction(): HeldAction {
    const now = this.now();
    this.until(now);
    const action: Action = { begunAt: now, inputAt: null, ended: false, epoch: this.epoch };
    this.actions.add(action);
    this.open.add(action);
    const live = (): boolean => !action.ended && action.epoch === this.epoch;
    return {
      inputSent: () => {
        if (!live()) return;
        const at = this.now();
        action.inputAt = at;
        // Back in, if its cap had let it go meanwhile: its input has a tail all the same.
        this.actions.add(action);
        this.schedule(at);
      },
      end: () => {
        if (action.ended) return;
        action.ended = true;
        this.open.delete(action);
        // A revoked one's end ends its part in the drain, and only that.
        this.settling.delete(action);
        if (action.epoch !== this.epoch) return;
        // With no input, its part is over now; with input, its tail goes on (until() lets go of it after).
        if (action.inputAt === null) this.actions.delete(action);
        this.schedule(this.now());
      },
    };
  }

  /** A frame's `Fetch.requestPaused` at its response stage (a status heard, or a network error). */
  onResponse(paused: PausedEvent): ResponseHold {
    const { requestId, sessionId, responseStatusCode: status, responseErrorReason: error } = paused;
    if (!sessionId || (status === undefined && error === undefined)) return 'pass';
    const now = this.now();
    const same = (h: PausedResponse): boolean => h.sessionId === sessionId && h.requestId === requestId;
    if (this.draining(now) || this.closing(sessionId)) {
      const was = this.held.find(same);
      this.held = this.held.filter((h) => !same(h));
      settle(this.deps.failResponse, was ?? response(requestId, sessionId, paused));
      this.schedule(now);
      return 'failed';
    }
    if (error === undefined && isRedirect(status!, paused.responseHeaders)) return 'pass';
    if (this.until(now) <= now) {
      if (this.held.length === 0) return 'pass';
      // Its timer late: what's held goes first, in order. One of them heard again is this module's, settled with them;
      // and what their debugger calls did (a revoke, a page closing, a new action) decides this one.
      const was = this.held.some(same);
      this.schedule(now);
      return was ? 'held' : this.onResponse(paused);
    }
    if (!this.held.some(same)) this.held.push(response(requestId, sessionId, paused));
    this.schedule(now);
    return 'held';
  }

  /** A frame's session detached: what it held is forgotten, unanswered (there's no one to answer). */
  sessionDetached(sessionId: string): void {
    this.held = this.held.filter((h) => h.sessionId !== sessionId);
    this.schedule(this.now());
  }

  /** The window ends now (your input took the tab, the lease is over, a drain too): what's held continues, in order. */
  releaseAll(): void {
    this.drainUntil = -Infinity;
    this.settling.clear();
    this.letGo(this.reset(), 'continue');
  }

  /** The window ends now and what's held fails (the page closing). */
  dropAll(): void {
    this.letGo(this.reset(), 'fail');
  }

  /** What's held on any of `from` fails now (a frame or a window of the group going: #939); the rest stays held. */
  dropSessions(from: ReadonlySet<string>): void {
    const taken = this.held.filter((h) => from.has(h.sessionId));
    if (!taken.length) return;
    this.held = this.held.filter((h) => !from.has(h.sessionId));
    for (const paused of taken) settle(this.deps.failResponse, paused);
    this.schedule(this.now());
  }

  /**
   * The lease is revoked: the window ends now, what's held fails, and so does every frame's document response for
   * `drainMs` (its drain) and while any action under way now hasn't ended (to its cap at most), held for no one. Those
   * actions' input opens no window. `releaseAll` (your own input) or `clear` ends the drain early.
   */
  revoke(drainMs: number): void {
    const now = this.now();
    if (drainMs > 0) this.drainUntil = Math.max(this.drainUntil, now + drainMs);
    for (const action of this.open) if (now < action.begunAt + this.capMs) this.settling.add(action);
    this.letGo(this.reset(), 'fail');
  }

  /** The debugger or the renderer is gone: everything forgotten, nothing said to it. */
  clear(): void {
    this.drainUntil = -Infinity;
    this.settling.clear();
    this.reset();
    this.held = [];
  }

  /** For diagnostics and tests. */
  heldCount(): number {
    return this.held.length;
  }

  /** For diagnostics and tests: actions whose part isn't over. */
  actionCount(): number {
    this.until(this.now());
    return this.actions.size;
  }

  private closing(sessionId: string): boolean {
    try {
      return this.deps.closing?.(sessionId) ?? false;
    } catch {
      return true;
    }
  }

  /** A revoked lease's drain is on: its time, or an action under way at the revoke not ended (nor capped). */
  private draining(now: number): boolean {
    for (const action of this.settling) if (action.begunAt + this.capMs <= now) this.settling.delete(action);
    return now < this.drainUntil || this.settling.size > 0;
  }

  /** When the window ends (`now` or before: it's over). Actions whose part is over are let go of. */
  private until(now: number): number {
    for (const action of this.open) if (action.begunAt + this.capMs <= now) this.open.delete(action);
    let until = -Infinity;
    for (const action of this.actions) {
      const ends = action.inputAt !== null ? action.inputAt + this.tailMs : action.ended ? -Infinity : action.begunAt + this.capMs;
      if (ends <= now) this.actions.delete(action);
      else until = Math.max(until, ends);
    }
    return until;
  }

  /** One timer, at the window's end, while anything is held; what's held continues once it's over. */
  private schedule(now: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const until = this.until(now);
    if (this.held.length === 0) return;
    if (until > now) {
      // A timer that fires early (the clocks differ by a ms) finds the window open and arms again for what's left.
      this.timer = setTimeout(() => {
        this.timer = null;
        this.schedule(this.now());
      }, until - now);
      this.timer.unref?.();
      return;
    }
    // The window is over: the actions still under way keep their part (their next input opens it again).
    this.letGo(new Set(this.held), 'window');
  }

  /**
   * Settles what's in `batch` and still held, one at a time and in arrival order, each as the module stands then: one
   * gone meanwhile (a detach, a drop, a clear, called back in from the debugger's call) is skipped. A closing page's
   * fails, as the window's end finds the window open again stops (and arms its timer).
   */
  private letGo(batch: ReadonlySet<PausedResponse>, how: 'continue' | 'fail' | 'window'): void {
    for (;;) {
      const at = this.held.findIndex((h) => batch.has(h));
      if (at < 0) return;
      if (how === 'window') {
        const now = this.now();
        if (this.until(now) > now) return this.schedule(now);
      }
      const [paused] = this.held.splice(at, 1) as [PausedResponse];
      const fail = how === 'fail' || this.closing(paused.sessionId);
      settle(fail ? this.deps.failResponse : this.deps.continueResponse, paused);
    }
  }

  /** The window ends: actions let go of, the timer stopped. What's held stays, for the caller to let go of. */
  private reset(): ReadonlySet<PausedResponse> {
    this.actions.clear();
    this.open.clear();
    this.epoch++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    return new Set(this.held);
  }
}

/** What's held of a response: what was heard of it. */
function response(requestId: string, sessionId: string, paused: PausedEvent): PausedResponse {
  const { responseStatusCode, responseHeaders, responseErrorReason } = paused;
  return {
    requestId,
    sessionId,
    ...(responseStatusCode !== undefined ? { responseStatusCode } : {}),
    ...(responseHeaders !== undefined ? { responseHeaders } : {}),
    ...(responseErrorReason !== undefined ? { responseErrorReason } : {}),
  };
}

/**
 * Chromium follows it as a redirect (`net::HttpResponseHeaders::IsRedirect`): a redirect status with a Location whose
 * value isn't empty (its parser trims the whitespace around a value). Headers not heard: not one.
 */
function isRedirect(status: number, headers: PausedEvent['responseHeaders']): boolean {
  return REDIRECTS.has(status) && (headers ?? []).some((h) => h.name.toLowerCase() === 'location' && h.value.trim().length > 0);
}

/** A debugger call made, never awaited: a refusal (its frame gone mid-flight) or a throw is no one's concern. */
function settle(call: (paused: PausedResponse) => void | Promise<unknown>, paused: PausedResponse): void {
  try {
    void Promise.resolve(call(paused)).catch(() => undefined);
  } catch {
    // Its session went before the call could be made.
  }
}
