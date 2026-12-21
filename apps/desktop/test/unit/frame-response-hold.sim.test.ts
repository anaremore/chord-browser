/**
 * Seeded interleavings of a frame's held Document responses (control/frame-response-hold.ts, #642): actions begin, send
 * input (again), and end, overlapping and back to back, and hear input or an end again once ended; frames' responses
 * come (2xx, 4xx, a 304, a 300, redirects with and without a Location, a network error's, the top's, a duplicate pause
 * of one held), their request ids shared across sessions; sessions detach; the user takes the tab (`releaseAll`), a
 * drop fails what's held (`dropAll`), a lease is revoked (`revoke`, with a drain of 0, less, or more ms: its drain and
 * its steps still under way failing every frame's document response), a page starts closing (one session's, or its
 * `closing` throws), the debugger goes (`clear`); and the debugger's answers are late, never come, refuse, or throw, or
 * call back in at once (a detach, a drop, a revoke, a clear, a page closing, a new action and its input) while the
 * module lets go of the rest. A reference model of the window (the latest of each live action's begin + cap, or its
 * latest input + tail) runs beside it, on the module's own clock (`performance.now()`).
 *
 * Checked after every step: each response is settled once at most, with what was heard of it (its status, headers,
 * network error), and never once forgotten (its session detached, the
 * debugger gone); a frame's document response is held exactly when the model says the window is open, and passed
 * exactly when it's shut or it's a redirect; nothing is continued while the window is open but by `releaseAll`, nor
 * on a closing page; nothing failed but by `dropAll`, a revoke or its drain, or a closing page; what's held is what the
 * model says is. Once every action has ended and it's all settled: nothing held, no timer left, every response passed,
 * settled once, or forgotten.
 */
import { describe, it, vi } from 'vitest';
import { FrameResponses, type HeldAction, type PausedResponse } from '../../src/main/control/frame-response-hold';
import { forSeeds, invariant, type Sim } from './sim-kit';

const TAIL = 1500;
const CAP = 10_000;
const SESSIONS = ['S1', 'S2', 'S3'];
/** Few request ids, so each is seen on more than one session (and again on one, once settled). */
const REQUESTS = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'];
const LOCATION = [{ name: 'Location', value: 'https://example.test/next' }];
type Kind = { status?: number; headers?: readonly { name: string; value: string }[]; error?: string };
const KINDS: Record<string, Kind> = {
  '200': { status: 200 },
  '204': { status: 204 },
  '404': { status: 404 },
  '500': { status: 500 },
  '304': { status: 304, headers: LOCATION },
  '300': { status: 300, headers: LOCATION },
  '302 no Location': { status: 302, headers: [{ name: 'Content-Type', value: 'text/html' }] },
  '302 empty Location': { status: 302, headers: [{ name: 'location', value: '' }] },
  '301 no headers': { status: 301 },
  '302 redirect': { status: 302, headers: LOCATION },
  '307 redirect': { status: 307, headers: LOCATION },
  'network error': { error: 'Failed' },
  'network error (refused)': { error: 'ConnectionRefused' },
};
/** A revoke's drain: none, a nonsense one, or one as long as the tail or not. */
const DRAINS = [0, -50, TAIL, 400, 3000];

interface ModelAction {
  handle: HeldAction;
  begunAt: number;
  inputAt: number | null;
  ended: boolean;
  /** Not let go of by releaseAll, dropAll, revoke or clear. */
  live: boolean;
}

const pausedOf = (requestId: string, sessionId: string, kind: Kind) => ({
  requestId,
  sessionId,
  ...(kind.status !== undefined ? { responseStatusCode: kind.status } : {}),
  ...(kind.headers ? { responseHeaders: kind.headers } : {}),
  ...(kind.error !== undefined ? { responseErrorReason: kind.error } : {}),
});

type State = 'held' | 'passed' | 'continued' | 'failed' | 'forgotten';

async function run(sim: Sim): Promise<void> {
  const { rng } = sim;
  const now = (): number => performance.now();
  const actions: ModelAction[] = [];
  /** By `session/request#generation`: a request id heard again once settled is another response. */
  const states = new Map<string, State>();
  const generation = new Map<string, number>();
  const calls = new Map<string, number>();
  /** What each response was heard as, to check what's handed back. */
  const heard = new Map<string, Kind>();
  const closing = new Set<string>();
  /** Sessions whose `closing` throws: closing, as the module must take it. */
  const throwing = new Set<string>();
  const isClosing = (s: string): boolean => closing.has(s) || throwing.has(s);
  let drainUntil = -Infinity;
  /** Steps under way as a lease was revoked: every frame's document response fails until each ends (or its cap). */
  const settling = new Set<ModelAction>();
  /** Which of the module's own ends is running (nested ones too): what may continue or fail now. */
  let releasing = 0;
  let dropping = 0;
  /** The response `onResponse` is hearing now: one failed at once was never held. */
  let hearing = '';
  /** A debugger answer calling back in: once at a time. */
  let reentered = false;
  /** What the fakes saw go wrong: thrown from them, the module's catch would swallow it. */
  const wrong: string[] = [];
  const must = (ok: boolean, what: string): void => void (ok || wrong.push(what));

  const until = (): number => {
    let at = -Infinity;
    for (const a of actions) {
      if (!a.live) continue;
      const ends = a.inputAt !== null ? a.inputAt + TAIL : a.ended ? -Infinity : a.begunAt + CAP;
      at = Math.max(at, ends);
    }
    return at;
  };
  const draining = (): boolean => now() < drainUntil || [...settling].some((a) => !a.ended && now() < a.begunAt + CAP);
  const current = (k: string): string => `${k}#${generation.get(k) ?? 0}`;
  const heldNow = (): string[] => [...states].filter(([, s]) => s === 'held').map(([k]) => k);
  const forget = (match: (k: string) => boolean): void => {
    for (const k of heldNow()) if (match(k)) states.set(k, 'forgotten');
  };
  const letGoActions = (): void => {
    for (const a of actions) a.live = false;
  };

  // What the module's entry points do to the model, each around its call (an answer may call them, nested).
  const detach = (s: string): void => {
    forget((k) => k.startsWith(`${s}/`));
    hold.sessionDetached(s);
  };
  const releaseAll = (): void => {
    releasing++;
    letGoActions();
    drainUntil = -Infinity;
    settling.clear();
    hold.releaseAll();
    releasing--;
  };
  const dropAll = (): void => {
    dropping++;
    letGoActions();
    hold.dropAll();
    dropping--;
  };
  const revoke = (): void => {
    dropping++;
    const drainMs = rng.pick(DRAINS);
    sim.log(`    drain ${drainMs}`);
    for (const a of actions) if (a.live && !a.ended && now() < a.begunAt + CAP) settling.add(a);
    letGoActions();
    if (drainMs > 0) drainUntil = Math.max(drainUntil, now() + drainMs);
    hold.revoke(drainMs);
    dropping--;
  };
  const clear = (): void => {
    forget(() => true);
    letGoActions();
    drainUntil = -Infinity;
    settling.clear();
    hold.clear();
  };
  const close = (): void => void (rng.chance(0.2) ? throwing : closing).add(rng.pick(SESSIONS));
  const begin = (): ModelAction => {
    const a: ModelAction = { handle: hold.beginAction(), begunAt: now(), inputAt: null, ended: false, live: true };
    actions.push(a);
    return a;
  };
  const input = (a: ModelAction): void => {
    a.handle.inputSent();
    if (a.live) a.inputAt = now();
  };

  /** The debugger's answer: late, never, refused, or thrown at once; now and then calling back in first. */
  const answer = (what: 'continue' | 'fail') => (p: PausedResponse): void | Promise<unknown> => {
    const k = current(`${p.sessionId}/${p.requestId}`);
    calls.set(k, (calls.get(k) ?? 0) + 1);
    must(calls.get(k) === 1, `${k} settled once at most (${what})`);
    must(states.get(k) === 'held' || (what === 'fail' && k === hearing && !states.has(k)), `${k} settled while ${states.get(k)}, not held`);
    const kind = heard.get(k);
    must(
      kind !== undefined && p.responseStatusCode === kind.status && p.responseHeaders === kind.headers && p.responseErrorReason === kind.error,
      `${k} handed back as heard`,
    );
    if (what === 'continue') {
      must(releasing > 0 || now() >= until(), `${k} continued inside the window (${now()} < ${until()}) with no releaseAll`);
      must(!isClosing(p.sessionId), `${k} continued on a closing page`);
    } else must(dropping > 0 || isClosing(p.sessionId) || draining(), `${k} failed with no drop, revoke or closing page`);
    sim.log(`  ${what} ${k}`);
    states.set(k, what === 'continue' ? 'continued' : 'failed');
    if (!reentered && rng.chance(0.15)) {
      reentered = true;
      const [name, op] = rng.pick([
        ['detach', () => detach(rng.pick(SESSIONS))],
        ['dropAll', dropAll],
        ['revoke', revoke],
        ['clear', clear],
        ['releaseAll', releaseAll],
        ['closing', close],
        ['act', () => input(begin())],
      ] as const);
      sim.log(`    ↳ ${name}`);
      op();
      reentered = false;
    }
    const roll = rng.int(10);
    if (roll === 0) throw new Error('No session with given id');
    if (roll === 1) return new Promise(() => undefined);
    return new Promise((done, refuse) => {
      const late = rng.latency();
      setTimeout(() => (roll === 2 ? refuse(new Error('Invalid InterceptionId')) : done(undefined)), late);
    });
  };
  const hold = new FrameResponses({
    continueResponse: answer('continue'),
    failResponse: answer('fail'),
    closing: (sessionId) => {
      if (throwing.has(sessionId)) throw new Error('its page is gone');
      return closing.has(sessionId);
    },
    tailMs: TAIL,
    capMs: CAP,
  });

  const check = (): void => {
    invariant(wrong.length === 0, wrong.join('; '));
    invariant(hold.heldCount() === heldNow().length, `held: ${hold.heldCount()} by the module, ${heldNow().length} by the model`);
    if (heldNow().length > 0) invariant(now() < until(), 'nothing held once the window is shut');
    invariant(hold.actionCount() <= actions.filter((a) => a.live).length, `${hold.actionCount()} actions kept, more than are live`);
  };

  const respond = (): void => {
    const held = heldNow();
    if (held.length > 0 && rng.chance(0.1)) {
      const [sessionId, rest] = rng.pick(held).split('/') as [string, string];
      const requestId = rest.split('#')[0]!;
      const k = current(`${sessionId}/${requestId}`);
      const failing = isClosing(sessionId) || draining();
      const said = hold.onResponse(pausedOf(requestId, sessionId, heard.get(k)!));
      sim.log(`again ${k} → ${said}`);
      invariant(said === (failing ? 'failed' : 'held'), `a duplicate pause is held (or failed when closing or draining), not ${said}`);
      if (said === 'failed') invariant(states.get(k) === 'failed', 'its failure was its one settle');
      return;
    }
    if (rng.chance(0.08)) {
      const said = hold.onResponse({ requestId: rng.pick(REQUESTS), responseStatusCode: 200 });
      invariant(said === 'pass', `the top passes, not ${said}`);
      return;
    }
    if (rng.chance(0.05)) {
      const said = hold.onResponse({ requestId: rng.pick(REQUESTS), sessionId: rng.pick(SESSIONS) });
      invariant(said === 'pass', `a request stage pause passes, not ${said}`);
      return;
    }
    const kind = rng.pick(Object.keys(KINDS));
    const sessionId = rng.pick(SESSIONS);
    const requestId = rng.pick(REQUESTS);
    const base = `${sessionId}/${requestId}`;
    // One held already is a duplicate pause (above): a request id heard again here is another response.
    if (states.get(current(base)) === 'held') return;
    if (states.has(current(base))) generation.set(base, (generation.get(base) ?? 0) + 1);
    const k = current(base);
    // Before it's heard: a failure's answer may call back in (a clear ends the drain).
    const redirect = kind.endsWith('redirect');
    const expected = isClosing(sessionId) || draining() ? 'failed' : redirect ? 'pass' : now() < until() ? 'held' : 'pass';
    hearing = k;
    heard.set(k, KINDS[kind]!);
    const said = hold.onResponse(pausedOf(requestId, sessionId, KINDS[kind]!));
    hearing = '';
    sim.log(`${kind} ${k} → ${said}`);
    invariant(said === expected, `${kind} ${k}: expected ${expected}, said ${said}`);
    if (said === 'pass') states.set(k, 'passed');
    else if (said === 'held') states.set(k, 'held');
    else invariant(states.get(k) === 'failed', `${k} failed through failResponse`);
  };

  const ops: [string, number, () => void][] = [
    ['begin', 3, () => void begin()],
    ['input', 4, () => {
      const a = rng.pick(actions.filter((x) => !x.ended));
      if (a) input(a);
    }],
    ['end', 3, () => {
      const a = rng.pick(actions.filter((x) => !x.ended));
      if (!a) return;
      a.ended = true;
      a.handle.end();
    }],
    ['late input or end', 1, () => {
      // An ended action's input or end again changes nothing.
      const a = rng.pick(actions.filter((x) => x.ended));
      if (!a) return;
      if (rng.chance(0.5)) a.handle.inputSent();
      else a.handle.end();
    }],
    ['respond', 8, respond],
    ['detach', 1, () => detach(rng.pick(SESSIONS))],
    ['releaseAll', 0.4, releaseAll],
    ['dropAll', 0.3, dropAll],
    ['revoke', 0.3, revoke],
    ['clear', 0.3, clear],
    ['closing', 0.2, close],
  ];
  const weight = ops.reduce((sum, [, w]) => sum + w, 0);
  const pickOp = (): [string, () => void] => {
    let r = rng.next() * weight;
    for (const [name, w, op] of ops) if ((r -= w) < 0) return [name, op];
    return [ops[0]![0], ops[0]![2]];
  };

  const steps = 30 + rng.int(50);
  for (let step = 0; step < steps; step++) {
    const [name, op] = pickOp();
    sim.log(`@${Math.round(now())} ${name}`);
    op();
    check();
    const ms = rng.chance(0.15) ? rng.int(CAP + 1000) : rng.int(TAIL + 200);
    // The model's held ones the window's end will continue: the module's answer (`answer`) marks each as it goes.
    await sim.advance(ms);
    check();
  }

  // Every action ends (a step's end always comes), and it all runs out.
  for (const a of actions) {
    if (a.ended) continue;
    a.ended = true;
    a.handle.end();
  }
  check();
  await sim.settle();
  // The last tails run out too (with nothing held, no timer waits for them).
  await sim.advance(TAIL);
  check();
  invariant(hold.heldCount() === 0, `nothing held at the end (${hold.heldCount()})`);
  invariant(hold.actionCount() === 0, `no action kept at the end (${hold.actionCount()})`);
  invariant(vi.getTimerCount() === 0, `no timer left (${vi.getTimerCount()})`);
  for (const [k, s] of states) {
    invariant(s !== 'held', `${k} settled or forgotten at the end`);
    invariant((calls.get(k) ?? 0) === (s === 'continued' || s === 'failed' ? 1 : 0), `${k} (${s}) settled ${calls.get(k) ?? 0} times`);
  }
}

describe('a frame’s held Document responses, interleaved (#642)', () => {
  it('holds its invariants whatever the order', async () => {
    await forSeeds(400, run);
  });
});
