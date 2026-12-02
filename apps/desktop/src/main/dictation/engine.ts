/**
 * Main's side of the speech engine on this computer (S21, plan.md: *The dictation process*). It starts the engine, gives
 * it one piece of audio at a time, and takes the words. What runs on the other side is its own business: this knows it
 * only as something that takes messages, answers them, and can end (`EngineRun`).
 *
 * - Every piece has its session and number, and an answer with another's is ignored: a late one never lands.
 * - It can say three things (`EngineSays`). One that says anything else is broken, or someone else's: it's ended, as after a crash.
 * - Loading and each piece have a time limit. Past it, the engine is ended.
 * - An engine that ends, or is ended for being slow, has the same piece once more in a new one. Never when memory is low:
 *   the next would end the same way.
 * - It ends by itself a minute after its last piece, and at once when memory is low.
 * - One at a time: the next is started once the last is gone, since each takes about a gigabyte.
 */

/** What main says to an engine. The samples are a copy: main keeps its own. */
export interface EnginePiece {
  session: number;
  piece: number;
  samples: Int16Array;
}

/** What an engine says: that its model is loaded, a piece's words, or that it couldn't do that piece. */
export type EngineSays = { says: 'ready' } | { says: 'words'; session: number; piece: number; text: string } | { says: 'failed'; session: number; piece: number };

/** An engine that's been started. */
export interface EngineRun {
  send(piece: EnginePiece): void;
  /** Ends it. `ended` is called once it has, however it ended. */
  end(): void;
}

export interface EngineDeps {
  /** Starts one. Everything it says goes to `said`, unchecked; `ended` is called once, when it's gone. Throws if it can't. */
  start(said: (message: unknown) => void, ended: () => void): EngineRun;
  lowMemory(): boolean;
}

/** Why a piece has no words. */
export type EngineProblem = 'crashed' | 'slow' | 'memory' | 'cancelled' | 'ended';

export class EngineError extends Error {
  constructor(readonly problem: EngineProblem) {
    super(`The speech engine: ${problem}`);
  }
}

/** Loading took one or two seconds, and up to 28 in a busy container, reading 650 MB from a slow disk (webassembly.md). */
export const LOAD_MS = 60_000;
/** A 10-second piece took one to two seconds, and up to 13 on a swamped computer (webassembly.md). */
export const PIECE_MS = 30_000;
export const IDLE_MS = 60_000;
/** How long an engine that was told to end is waited for. */
const END_MS = 5_000;
/** The most words an answer can be: far more than anyone says in a piece. */
const MAX_TEXT = 4_000;

interface Job extends EnginePiece {
  tries: number;
  cancelled: boolean;
  done(text: string): void;
  fail(error: EngineError): void;
}

interface Run {
  engine: EngineRun;
  ready: boolean;
  gone: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  whenGone: (() => void)[];
}

/** What words never have in them: control characters, and marks that turn the writing's direction. */
const NOT_WORDS = /[\p{Cc}\p{Bidi_Control}]/gu;

/** An engine's message, if it's one it can say. Its words are made plain. */
export function engineSays(message: unknown): EngineSays | null {
  if (!message || typeof message !== 'object') return null;
  const m = message as Record<string, unknown>;
  if (m['says'] === 'ready') return { says: 'ready' };
  const { session, piece } = m;
  if (!Number.isSafeInteger(session) || !Number.isSafeInteger(piece)) return null;
  if (m['says'] === 'failed') return { says: 'failed', session: session as number, piece: piece as number };
  if (m['says'] !== 'words' || typeof m['text'] !== 'string' || m['text'].length > MAX_TEXT) return null;
  return { says: 'words', session: session as number, piece: piece as number, text: m['text'].replace(NOT_WORDS, '') };
}

export class DictationEngine {
  private run: Run | null = null;
  private job: Job | null = null;
  private readonly waiting: Job[] = [];
  private idle: ReturnType<typeof setTimeout> | null = null;
  /** Told to end, and not gone yet. */
  private readonly leaving = new Map<Run, ReturnType<typeof setTimeout>>();

  constructor(private readonly deps: EngineDeps) {}

  /** Whether an engine is running (or being started). */
  get running(): boolean {
    return this.run !== null;
  }

  /** Starts loading now, so it's done while you talk. One that can't start is found out by the first piece. */
  warm(): void {
    if (!this.run && this.leaving.size === 0 && !this.deps.lowMemory()) this.start();
    if (!this.job) this.rest();
  }

  /** A piece's words. Pieces are done in the order they're given, one at a time. Rejects with an EngineError. */
  write(piece: EnginePiece): Promise<string> {
    return new Promise((done, fail) => {
      this.waiting.push({ ...piece, tries: 0, cancelled: false, done, fail });
      this.next();
    });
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
  }

  /** Ends it, whatever it's doing. Resolves once it's gone (its files may be removed then), or after five seconds. */
  stop(): Promise<boolean> {
    for (const job of [...(this.job && !this.job.cancelled ? [this.job] : []), ...this.waiting.splice(0)]) job.fail(new EngineError('ended'));
    this.job = null;
    if (this.run) this.letGo(this.run);
    const gone = [...this.leaving.keys()].map(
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
    if (job.cancelled) {
      this.job = null;
      return this.next();
    }
    // The last engine first (its end comes back here).
    if (!this.run && this.leaving.size > 0) return;
    if (!this.run && !this.start()) return this.failed('crashed');
    const run = this.run!;
    if (!run.ready) return;
    this.limit(run, PIECE_MS);
    try {
      run.engine.send({ session: job.session, piece: job.piece, samples: job.samples });
    } catch {
      this.failed('crashed');
    }
  }

  private start(): boolean {
    const run: Run = { engine: null as unknown as EngineRun, ready: false, gone: false, timer: null, whenGone: [] };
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
    if (!m) return this.failed('crashed');
    if (m.says === 'ready') {
      if (run.ready) return;
      run.ready = true;
      this.limit(run, null);
      if (this.job) this.give();
      return;
    }
    const job = this.job;
    // Another piece's, or one that was never given to this engine.
    if (!job || !run.ready || m.session !== job.session || m.piece !== job.piece) return;
    if (m.says === 'failed') return this.failed('crashed');
    this.limit(run, null);
    this.job = null;
    if (!job.cancelled) job.done(m.text);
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

  /** The engine ended, was too slow, or couldn't do the piece: the piece once more in a new one, or it has failed. */
  private failed(problem: 'crashed' | 'slow'): void {
    if (this.run) this.letGo(this.run);
    const job = this.job;
    if (!job) return;
    job.tries++;
    const low = this.deps.lowMemory();
    // (A cancelled one isn't given: `give`.)
    if (job.tries < 2 && !low) return this.give();
    this.job = null;
    if (!job.cancelled) job.fail(new EngineError(low ? 'memory' : problem));
    this.next();
  }

  /** It's told to end, and nothing it says counts any more. */
  private letGo(run: Run): void {
    if (this.run === run) this.run = null;
    if (run.timer) clearTimeout(run.timer);
    run.timer = null;
    this.clearIdle();
    if (run.gone) return;
    this.leaving.set(run, setTimeout(() => this.left(run), END_MS));
    try {
      run.engine.end();
    } catch {
      /* gone already */
    }
  }

  /** One that was told to end is gone, or has had its time: the piece that waited for it goes on. */
  private left(run: Run): void {
    const late = this.leaving.get(run);
    if (!late) return;
    clearTimeout(late);
    this.leaving.delete(run);
    if (this.job && !this.run) this.give();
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
    if (!this.run) return;
    if (this.deps.lowMemory()) return this.letGo(this.run);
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
