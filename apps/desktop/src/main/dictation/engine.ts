/**
 * Main's side of the speech engine on this computer (S21, plan.md: *The engine page*). It starts the engine, gives
 * it one piece of audio at a time, and takes the words. What runs on the other side is its own business: this knows it
 * only as something that takes messages, answers them, and can end (`EngineRun`).
 *
 * - It can say four things (`EngineSays`), and answers each piece once, with its session and number. Anything else it says
 *   means it's broken, or someone else's: it's ended, as after a crash.
 * - It never sends text: only the numbers of words' bits, which `words` turns into words (words.ts).
 * - Loading, each piece and everything after the last word have a time limit. Past it, the engine is ended.
 * - An engine that crashed has the same piece once more in a new one. Never one that was too slow or couldn't start: the next
 *   would be too. Never when memory is low: the next would end the same way.
 * - It ends by itself a minute after its last piece, and at once when memory is low. Never while you talk: the next piece is coming.
 * - One at a time: none is started before the last one's process has gone, since each takes over a gigabyte.
 */
import { DICTATION_RATE } from '@chord/core';
import type { Writer } from './session';

/** What main says to an engine. The samples are a copy: main keeps its own. */
export interface EnginePiece {
  session: number;
  piece: number;
  samples: Int16Array;
  /** The sound just before it, for an engine that writes as you talk and hasn't heard it (steps.ts). */
  before?: Int16Array;
}

/** What an engine says: that its model is loaded, that it couldn't start, a piece's tokens and whether there's speech in it at all, or that it couldn't do that piece. */
export type EngineSays = { says: 'ready' } | { says: 'cant' } | { says: 'tokens'; session: number; piece: number; tokens: Uint16Array; speech: boolean } | { says: 'failed'; session: number; piece: number };

/** An engine that's been started. */
export interface EngineRun {
  send(piece: EnginePiece): void;
  /** A dictation is over: what the engine remembers of it goes. */
  forget(): void;
  /** Ends it. `ended` is called once its process has gone, however it ended. */
  end(): void;
}

export interface EngineDeps {
  /** Starts one. Everything it says goes to `said`, unchecked; `ended` is called once, when it's gone. Throws if it can't. */
  start(said: (message: unknown) => void, ended: () => void): EngineRun;
  /** Too low to load it, or, once it's `loaded`, to keep it (memory.ts). */
  lowMemory(loaded: boolean): boolean;
  /** It can't load, and memory isn't why: the model may be damaged. */
  cant(): void;
  /** Token numbers as words; null when one isn't in the model's list. */
  words(tokens: Uint16Array): string | null;
}

/** A piece's words. Without `speech` in it they may be nobody's: the engine writes some for noise. */
export interface Written {
  text: string;
  speech: boolean;
  /** How long the engine took for it, from when it was given it. Of a step that had those before it to hear too: for each of them. */
  took: number;
}

/** Why a piece has no words. */
export type EngineProblem = 'crashed' | 'slow' | 'cant' | 'memory' | 'cancelled' | 'ended';

export class EngineError extends Error {
  constructor(readonly problem: EngineProblem) {
    super(`The speech engine: ${problem}`);
  }
}

/** Loading took one or two seconds, and up to 28 in a busy container, reading 650 MB from a slow disk (webassembly.md). */
export const LOAD_MS = 60_000;
/** A 10-second piece took one to two seconds, and up to 13 on a swamped computer (webassembly.md). */
export const PIECE_MS = 30_000;
/** The longest it may say nothing once you've stopped talking. One that still answers is let finish, however slow. */
export const AFTER_MS = 60_000;
export const IDLE_MS = 60_000;
/** How long `stop` waits for an engine to be gone. */
const END_MS = 5_000;

/** The most tokens a piece can be. The fastest of the test clips had 24 characters a second, and a token is one at least. */
export const mostTokens = (samples: number): number => Math.ceil((samples / DICTATION_RATE) * 25) + 10;

interface Job extends EnginePiece {
  tries: number;
  /** The engine said it can't start: why is asked once it has gone. */
  cant: boolean;
  cancelled: boolean;
  done(written: Written): void;
  fail(error: EngineError): void;
}

interface Run {
  engine: EngineRun;
  ready: boolean;
  /** The last piece it answered: one that's next to it has no more to hear than itself. */
  last: { session: number; piece: number } | null;
  /** When it was given the piece in hand, and how many pieces' sound it has to hear for it. */
  since: number;
  hears: number;
  gone: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  whenGone: (() => void)[];
}

/** An engine's message, if it's one it can say. */
export function engineSays(message: unknown): EngineSays | null {
  if (!message || typeof message !== 'object') return null;
  const m = message as Record<string, unknown>;
  if (m['says'] === 'ready' || m['says'] === 'cant') return { says: m['says'] };
  const { session, piece, tokens, speech } = m;
  if (!Number.isSafeInteger(session) || !Number.isSafeInteger(piece)) return null;
  if (m['says'] === 'failed') return { says: 'failed', session: session as number, piece: piece as number };
  if (m['says'] !== 'tokens' || !(tokens instanceof Uint16Array) || typeof speech !== 'boolean') return null;
  return { says: 'tokens', session: session as number, piece: piece as number, tokens, speech };
}

export class DictationEngine implements Writer {
  private run: Run | null = null;
  private job: Job | null = null;
  private readonly waiting: Job[] = [];
  private idle: ReturnType<typeof setTimeout> | null = null;
  /** Told to end, and not gone yet: nothing new starts meanwhile. */
  private readonly leaving = new Set<Run>();
  /** The piece in hand waits for those, for as long as loading may take. */
  private stuck: ReturnType<typeof setTimeout> | null = null;
  /** Sessions with no more to come, and when they're over. */
  private readonly over = new Map<number, ReturnType<typeof setTimeout>>();
  /** `warm` was asked while the last engine was still going: once it has, the next loads, if someone's still talking. */
  private wanted = false;
  /** Sessions you're still talking in. */
  private readonly talking = new Set<number>();

  /** `takes`: what it's given while you talk (session.ts, `Writer`). */
  constructor(
    private readonly deps: EngineDeps,
    readonly takes: 'pieces' | 'steps' = 'pieces',
  ) {}

  /** One has loaded: what it's given is written down now. */
  get ready(): boolean {
    return this.run?.ready ?? false;
  }

  /** Whether an engine is running (or being started). */
  get running(): boolean {
    return this.run !== null;
  }

  /** You've started to talk: it loads now, so it's done by the first piece, and stays until `finish` or `cancel`. One that can't start is found out by that piece. */
  warm(session: number): void {
    this.talking.add(session);
    this.clearIdle();
    if (this.run || this.deps.lowMemory(false)) return;
    if (this.leaving.size > 0) this.wanted = true;
    else this.start();
  }

  /** A piece's words. Pieces are done in the order they're given, one at a time. Rejects with an EngineError. */
  write(piece: EnginePiece): Promise<Written> {
    return new Promise((done, fail) => {
      const settled = <T>(tell: (value: T) => void) => (value: T) => {
        tell(value);
        this.tidy(piece.session);
      };
      this.waiting.push({ ...piece, tries: 0, cant: false, cancelled: false, done: settled(done), fail: settled(fail) });
      this.next();
    });
  }

  /** You've stopped talking, and the session's last piece has been given: what's left of it has a minute, whatever goes wrong. */
  finish(session: number): void {
    this.talked(session);
    if (!this.has(session)) return this.run ? this.forget(this.run) : undefined;
    if (!this.over.has(session)) this.limitAfter(session);
  }

  private limitAfter(session: number, ms = AFTER_MS): void {
    clearTimeout(this.over.get(session));
    this.over.set(
      session,
      setTimeout(() => {
        // One that has the steps before its own to hear too may take the time it has for those.
        const { job, run } = this;
        const left = job?.session === session && run?.ready && run.hears > 1 ? run.since + PIECE_MS * run.hears - performance.now() : 0;
        if (left > 0) return this.limitAfter(session, left);
        for (const job of this.waiting.splice(0)) {
          if (job.session === session) job.fail(new EngineError('slow'));
          else this.waiting.push(job);
        }
        if (this.job?.session === session && !this.job.cancelled) this.failed('slow');
      }, ms),
    );
  }

  private talked(session: number): void {
    this.talking.delete(session);
    if (!this.job) this.rest();
  }

  private has(session: number): boolean {
    return [...this.waiting, ...(this.job && !this.job.cancelled ? [this.job] : [])].some((job) => job.session === session);
  }

  /** A piece has settled. The session's last: its time limit goes. */
  private tidy(session: number): void {
    if (this.has(session)) return;
    clearTimeout(this.over.get(session));
    this.over.delete(session);
  }

  /**
   * A session is over: its pieces fail now. One already with the engine is left to finish, and its words are ignored; the
   * next piece waits for it, which is sooner than loading again.
   */
  cancel(session: number): void {
    for (const job of this.waiting.splice(0)) {
      if (job.session === session) job.fail(new EngineError('cancelled'));
      else this.waiting.push(job);
    }
    if (this.job?.session === session && !this.job.cancelled) {
      this.job.cancelled = true;
      this.job.fail(new EngineError('cancelled'));
    }
    this.talked(session);
    if (this.run && !this.job) this.forget(this.run);
  }

  private forget(run: Run): void {
    run.last = null;
    try {
      run.engine.forget();
    } catch {
      /* gone */
    }
  }

  /** Once every engine's process that was told to end has gone, however long that takes. */
  async gone(): Promise<void> {
    await Promise.all([...this.leaving].map((run) => new Promise<void>((done) => run.whenGone.push(done))));
  }

  /** Ends it, whatever it's doing. Resolves once it's gone (its files may be removed then), or after five seconds. */
  stop(): Promise<boolean> {
    const left = [...(this.job && !this.job.cancelled ? [this.job] : []), ...this.waiting.splice(0)];
    this.job = null;
    this.talking.clear();
    this.clearStuck();
    for (const job of left) job.fail(new EngineError('ended'));
    if (this.run) this.letGo(this.run);
    const gone = [...this.leaving].map(
      (run) =>
        new Promise<boolean>((resolve) => {
          const late = setTimeout(() => resolve(false), END_MS);
          run.whenGone.push(() => {
            clearTimeout(late);
            resolve(true);
          });
        }),
    );
    return Promise.all(gone).then((all) => all.every(Boolean));
  }

  /** The next piece, if the engine is free. */
  private next(): void {
    if (this.job) return;
    this.job = this.waiting.shift() ?? null;
    if (!this.job) return this.rest();
    this.give();
  }

  /** The piece in hand goes to the engine, started if there's none, once it's loaded. */
  private give(): void {
    const job = this.job!;
    // The last piece's wait for an engine to go, if it had one: left running, it would end the next engine for nothing.
    this.clearStuck();
    if (job.cancelled) {
      this.job = null;
      return this.next();
    }
    // The last engine first (its end comes back here).
    if (!this.run && this.leaving.size > 0) {
      this.stuck = setTimeout(() => this.failed('slow'), LOAD_MS);
      return;
    }
    // Too little memory says that too.
    if (job.cant) {
      const low = this.deps.lowMemory(false);
      this.gaveUp(low ? 'memory' : 'cant');
      if (!low) this.deps.cant();
      return;
    }
    // Once more only if there's room, which is asked now: the one that failed has gone, with its gigabyte.
    if (!this.run && job.tries > 0 && this.deps.lowMemory(false)) return this.gaveUp('memory');
    if (!this.run && !this.start()) return this.failed('crashed');
    const run = this.run!;
    if (!run.ready) return;
    // One that hasn't heard the piece before this hears what came before it first, as long as several pieces.
    const heard = run.last?.session === job.session && run.last.piece === job.piece - 1;
    run.hears = heard ? 1 : 1 + Math.ceil((job.before?.length ?? 0) / job.samples.length);
    this.limit(run, PIECE_MS * run.hears);
    run.since = performance.now();
    try {
      run.engine.send({ session: job.session, piece: job.piece, samples: job.samples, ...(job.before && { before: job.before }) });
    } catch {
      this.failed('crashed');
    }
  }

  private start(): boolean {
    const run: Run = { engine: null as unknown as EngineRun, ready: false, last: null, since: 0, hears: 1, gone: false, timer: null, whenGone: [] };
    try {
      run.engine = this.deps.start(
        (message) => this.said(run, message),
        () => this.ended(run),
      );
    } catch {
      return false;
    }
    // It may have ended already, inside `start`.
    if (run.gone) return false;
    this.run = run;
    this.limit(run, LOAD_MS);
    return true;
  }

  private said(run: Run, message: unknown): void {
    if (run !== this.run) return;
    const m = engineSays(message);
    if (m && !run.ready) {
      if (m.says === 'cant') return this.failed('cant');
      if (m.says !== 'ready') return this.failed('crashed');
      run.ready = true;
      this.limit(run, null);
      // It's there: the wait for its words begins.
      for (const session of [...this.over.keys()]) this.limitAfter(session);
      if (this.job) this.give();
      return;
    }
    const job = this.job;
    // One answer for each piece, and nothing else. (It's loaded, so the piece in hand has been given to it.)
    if (!m || m.says === 'ready' || m.says === 'cant' || !job || m.session !== job.session || m.piece !== job.piece) return this.failed('crashed');
    const text = m.says === 'tokens' && m.tokens.length <= mostTokens(job.samples.length) ? this.deps.words(m.tokens) : null;
    if (text === null || m.says !== 'tokens') return this.failed('crashed');
    this.limit(run, null);
    run.last = { session: job.session, piece: job.piece };
    this.job = null;
    if (!job.cancelled) job.done({ text, speech: m.speech, took: (performance.now() - run.since) / run.hears });
    // It's slow, and it's getting there: for those that wait behind it, too.
    for (const session of [...this.over.keys()]) this.limitAfter(session);
    if (!this.has(job.session) && !this.talking.has(job.session)) this.forget(run);
    this.next();
  }

  private ended(run: Run): void {
    if (run.gone) return;
    run.gone = true;
    if (run.timer) clearTimeout(run.timer);
    for (const tell of run.whenGone.splice(0)) tell();
    this.left(run);
    if (run !== this.run) return;
    this.run = null;
    if (this.job) this.failed('crashed');
    else this.clearIdle();
  }

  /** The engine ended, was too slow, couldn't start or couldn't do the piece. After a crash, the piece once more in a new one; or it has failed. */
  private failed(problem: 'crashed' | 'slow' | 'cant'): void {
    this.clearStuck();
    if (this.run) this.letGo(this.run);
    const job = this.job;
    if (!job) return;
    job.tries++;
    // (A cancelled one isn't given: `give`.)
    job.cant = problem === 'cant';
    if (job.cant || (problem === 'crashed' && job.tries < 2)) return this.give();
    this.gaveUp(problem);
  }

  /** The piece in hand has failed, and the next one is taken. */
  private gaveUp(problem: EngineProblem): void {
    const job = this.job!;
    this.job = null;
    if (!job.cancelled) job.fail(new EngineError(problem));
    this.next();
  }

  /** It's told to end, and nothing it says counts any more. */
  private letGo(run: Run): void {
    if (this.run === run) this.run = null;
    if (run.timer) clearTimeout(run.timer);
    run.timer = null;
    this.clearIdle();
    if (run.gone) return;
    this.leaving.add(run);
    try {
      run.engine.end();
    } catch {
      /* gone already */
    }
  }

  /** One that was told to end is gone: the piece that waited for it goes on. */
  private left(run: Run): void {
    if (!this.leaving.delete(run) || this.run) return;
    if (this.job) this.give();
    else if (this.wanted && this.talking.size > 0) this.start();
    this.wanted = false;
  }

  private clearStuck(): void {
    if (this.stuck) clearTimeout(this.stuck);
    this.stuck = null;
  }

  private limit(run: Run, ms: number | null): void {
    if (run.timer) clearTimeout(run.timer);
    run.timer = ms === null ? null : setTimeout(() => this.tooSlow(run), ms);
  }

  private tooSlow(run: Run): void {
    if (run !== this.run) return;
    // Loading for no piece yet (`warm`): ended, and the first piece starts another.
    if (!this.job) return this.letGo(run);
    this.failed('slow');
  }

  /** Nothing to do: ended in a minute, or now when memory is low. */
  private rest(): void {
    this.clearIdle();
    if (!this.run || this.talking.size > 0) return;
    if (this.deps.lowMemory(true)) return this.letGo(this.run);
    this.idle = setTimeout(() => {
      this.idle = null;
      if (this.run && !this.job) this.letGo(this.run);
    }, IDLE_MS);
    this.idle.unref?.();
  }

  private clearIdle(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
  }
}
