/**
 * One dictation, from your press until the words are in the box (S21; plan.md: *Every way it ends*). There's one in the whole app.
 * It decides when the microphone opens and closes, holds the audio, has it written down, and says what the box shows. What it
 * works with is given to it (`DictationDeps`): the capture view, the engine or a server, and the shells.
 *
 * What holds in every order (dictation-session.sim.test.ts):
 * - The box shows it before the microphone is asked for, and the capture is closed at every end: for good, once, and before
 *   anything else is done about it.
 * - The audio is wiped at every end but one: after the writing failed it's kept for *Try again*, for two minutes at most.
 * - The words go once, to the box it started in. Nothing that comes late, for another dictation or after its end, counts.
 */
import { DICTATION_MAX_SECONDS, DICTATION_RATE, dictationBuilt } from '@chord/core';
import { HeldAudio } from './audio';
import { EngineError, type EnginePiece } from './engine';

/** The box it was started in. */
export interface DictationPlace {
  window: string;
  chat: string;
}

/**
 * Why it stopped with nothing written: the system refuses the microphone, there's none, nothing was heard, it couldn't be written
 * down, or memory was low.
 */
export type DictationProblem = 'refused' | 'missing' | 'nothing' | 'engine' | 'memory';

/** What the box shows. `level` is how loud it is now, from 0 to 1. `kept`: Try again can write the same audio down. */
export type DictationSign =
  | { is: 'off' }
  | { is: 'asking' }
  | { is: 'listening'; level: number; seconds: number }
  | { is: 'working' }
  | { is: 'failed'; why: DictationProblem; kept: boolean }
  /** Another window is dictating. This window has no dictation, and nothing of the other's changes. */
  | { is: 'busy' };

/** The microphone, open. */
export interface Capture {
  /** Stop, and send what's on its way: then `finished`. */
  finish(): void;
  /** Closed, at once and for good. */
  close(): void;
}

/** What the capture says. Nothing of it counts once it's closed. */
export interface Heard {
  /** The microphone is open. */
  started(): void;
  /** A message of samples, unchecked. */
  samples(message: unknown): void;
  /** The last samples are in, after `finish`. */
  finished(): void;
  /** It can't go on: refused, no microphone, or gone in the middle (unplugged, or the view crashed). */
  failed(why: 'refused' | 'missing' | 'gone'): void;
}

/** What writes it down: the engine on this computer (DictationEngine), your server or a service. */
export interface Writer {
  /** Whether it takes pieces while you talk. Otherwise it gets all of it as one, at the end. */
  readonly pieces: boolean;
  warm(session: number): void;
  write(piece: EnginePiece): Promise<string>;
  /** The last piece has been given. */
  finish(session: number): void;
  cancel(session: number): void;
}

export interface DictationDeps {
  /** Whether this window may start one now: a real press, focused, not private, dictation on. */
  may(place: DictationPlace): boolean;
  /** Opens the microphone. What it says may come at once. Throws if there's no way to. */
  capture(heard: Heard): Capture;
  writer(): Writer;
  show(place: DictationPlace, sign: DictationSign): void;
  /** The words, into the box at the cursor. */
  put(place: DictationPlace, text: string): void;
}

/** The longest the last samples are waited for, once you're done. In the spike they came within 13 ms. */
export const LAST_MS = 250;
/** How long the audio is kept for *Try again*, and a failure is shown. */
export const KEPT_MS = 120_000;
/**
 * Quieter than this, from 0 to 1, nothing was said: it isn't given to an engine, which writes words for a quiet room's noise.
 * About 40 dB under the loudest there can be. Not tried with a real microphone yet (slice 2b, by hand).
 */
export const QUIET = 0.01;

/** Words as they go in the box. The engine leaves out the space before a price: `less than$600` (seen). */
export const tidy = (pieces: readonly string[]): string =>
  pieces
    .map((text) => text.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/(\p{Ll})\$(?=\d)/gu, '$1 $$');

interface Piece {
  from: number;
  to: number;
  /** Null until it's been written down. */
  text: string | null;
}

interface Session {
  readonly place: DictationPlace;
  readonly writer: Writer;
  readonly audio: HeldAudio;
  /** What the writer knows it by: another for each try, so an old one's answers are nobody's. */
  id: number;
  is: 'asking' | 'listening' | 'working' | 'failed';
  capture: Capture | null;
  /** The capture is closed, or is as soon as it's made: nothing it says counts. */
  closed: boolean;
  pieces: Piece[];
  /** The audio before this is in pieces. */
  cut: number;
  problem: DictationProblem | null;
  timer: ReturnType<typeof setTimeout> | null;
}

export class Dictation {
  private session: Session | null = null;
  private ids = 0;
  private quitting = false;

  constructor(private readonly deps: DictationDeps) {}

  /** Whether it's asking, listening or writing down now, in any window. */
  get busy(): boolean {
    return this.session !== null && this.session.is !== 'failed';
  }

  /** You pressed the microphone, or its shortcut. Whether one started. */
  start(place: DictationPlace): boolean {
    if (this.quitting || !this.deps.may(place)) return false;
    const now = this.session;
    if (now && now.is !== 'failed') {
      if (now.place.window !== place.window) this.deps.show(place, { is: 'busy' });
      return false;
    }
    if (now) this.drop(now);
    const session: Session = { place, writer: this.deps.writer(), audio: new HeldAudio(), id: ++this.ids, is: 'asking', capture: null, closed: false, pieces: [], cut: 0, problem: null, timer: null };
    this.session = session;
    // The sign first: the microphone never opens with nothing to show for it.
    this.deps.show(place, { is: 'asking' });
    this.open(session);
    return true;
  }

  /** ✓, Enter, letting go, the second tap. While the system still asks for the microphone there's nothing to write down: it's over. */
  done(window: string): void {
    const session = this.of(window);
    if (session?.is === 'asking') this.drop(session);
    else if (session) this.finish(session);
  }

  /** The window lost focus. While it's asking that's the system's own question, which takes it: it goes on as after a tap. */
  blur(window: string): void {
    const session = this.of(window);
    if (session) this.finish(session);
  }

  /** The computer locks or sleeps: the microphone closes now, and what was heard is written down. */
  halt(): void {
    const session = this.session;
    if (session?.is === 'asking') this.drop(session);
    else if (session) this.lost(session);
  }

  /** Esc and ✕, or the failure's line closed, typed over or sent past: over, and nothing is kept. */
  cancel(window: string): void {
    const session = this.of(window);
    if (session) this.drop(session);
  }

  /** The same for whichever window has it: Ctrl+. / ⌘., the assistant or dictation turned off, another engine, address, model or key. */
  cancelAll(): void {
    if (this.session) this.drop(this.session);
  }

  /** Chord quits: over, and none starts any more. */
  quit(): void {
    this.quitting = true;
    this.cancelAll();
  }

  /** The same audio once more, after the writing failed. Only what hasn't been written down yet. */
  again(window: string): boolean {
    const session = this.of(window);
    if (session?.is !== 'failed' || session.problem === null) return false;
    this.clear(session);
    session.is = 'working';
    session.problem = null;
    this.deps.show(session.place, { is: 'working' });
    session.writer.warm(session.id);
    for (const piece of session.pieces) if (piece.text === null) this.write(session, piece);
    session.writer.finish(session.id);
    return true;
  }

  private of(window: string): Session | null {
    return this.session?.place.window === window ? this.session : null;
  }

  private open(session: Session): void {
    const counts =
      <A extends unknown[]>(what: (...args: A) => void) =>
      (...args: A) => {
        // A dictation that's over is closed too.
        if (!session.closed) what(...args);
      };
    let capture: Capture;
    try {
      capture = this.deps.capture({
        started: counts(() => this.started(session)),
        samples: counts((message) => this.samples(session, message)),
        // Before anyone asked: it won't go on.
        finished: counts(() => (session.is === 'working' ? this.drained(session) : this.broke(session, 'gone'))),
        failed: counts((why) => this.broke(session, why)),
      });
    } catch {
      return this.broke(session, 'missing');
    }
    session.capture = capture;
    // It may be over already, with what the capture said as it was made.
    if (session.closed) this.shut(session);
  }

  private started(session: Session): void {
    if (session.is !== 'asking') return;
    session.is = 'listening';
    session.timer = setTimeout(() => this.finish(session), DICTATION_MAX_SECONDS * 1000);
    this.deps.show(session.place, { is: 'listening', level: 0, seconds: 0 });
    // Not while the system asks: that may take as long as you like, and the engine takes a gigabyte.
    session.writer.warm(session.id);
  }

  private samples(session: Session, message: unknown): void {
    this.started(session);
    const kept = session.audio.append(message);
    // Not a microphone's: the view is broken, or someone else's.
    if (kept === 'bad') return this.lost(session);
    if (session.writer.pieces) this.cut(session, false);
    if (session.is === 'listening') this.deps.show(session.place, { is: 'listening', level: peak(message as Int16Array), seconds: session.audio.length / DICTATION_RATE });
    // Two minutes of it: there's no more to wait for.
    if (kept === 'full') this.lost(session);
  }

  /** The capture can't go on. */
  private broke(session: Session, why: 'refused' | 'missing' | 'gone'): void {
    if (session.is === 'asking') this.fail(session, why === 'refused' ? 'refused' : 'missing', false);
    else this.lost(session);
  }

  /** Done: the sign changes now, and the last samples are waited for. */
  private finish(session: Session): void {
    if (session.is !== 'listening') return;
    session.is = 'working';
    this.clear(session);
    this.deps.show(session.place, { is: 'working' });
    session.timer = setTimeout(() => this.drained(session), LAST_MS);
    try {
      session.capture?.finish();
    } catch {
      this.drained(session);
    }
  }

  /** The microphone is closed now, whatever was still on its way, and what was heard is written down. */
  private lost(session: Session): void {
    if (session.closed || session.is === 'failed') return;
    const listening = session.is === 'listening';
    session.is = 'working';
    this.shut(session);
    if (listening) this.deps.show(session.place, { is: 'working' });
    this.drained(session);
  }

  /** All of the audio is here. */
  private drained(session: Session): void {
    this.clear(session);
    this.shut(session);
    this.cut(session, true);
    session.writer.finish(session.id);
    this.settle(session);
  }

  /** Pieces to write down, of what has come. The rest of it too when that's `all`. */
  private cut(session: Session, all: boolean): void {
    const { audio, pieces } = session;
    for (let to = this.next(session, all); to !== null; to = this.next(session, all)) {
      const piece: Piece = { from: session.cut, to, text: audio.peak(session.cut, to) < QUIET ? '' : null };
      session.cut = to;
      pieces.push(piece);
      // After one that failed there's no use in more now. They're written down with it on *Try again*.
      if (piece.text === null && session.problem === null) this.write(session, piece);
    }
  }

  private next({ audio, writer, cut }: Session, all: boolean): number | null {
    if (writer.pieces) return audio.pieceEnd(cut, all);
    return all && audio.length > cut ? audio.length : null;
  }

  private write(session: Session, piece: Piece): void {
    const { id } = session;
    const answered = (what: () => void) => () => {
      if (this.session !== session || session.id !== id) return;
      what();
      this.settle(session);
    };
    session.writer.write({ session: id, piece: session.pieces.indexOf(piece), samples: session.audio.copy(piece.from, piece.to) }).then(
      (text) => answered(() => (piece.text = text))(),
      (error: unknown) => answered(() => (session.problem = error instanceof EngineError && error.problem === 'memory' ? 'memory' : 'engine'))(),
    );
  }

  /** Once you're done and it's all in: the words, or why there are none. Before that, a piece that failed waits: you're still talking. */
  private settle(session: Session): void {
    if (!session.closed) return;
    if (session.problem) return this.fail(session, session.problem, true);
    if (session.pieces.some((piece) => piece.text === null)) return;
    const text = tidy(session.pieces.map((piece) => piece.text!));
    if (!text) return this.fail(session, 'nothing', false);
    try {
      this.deps.put(session.place, text);
    } finally {
      this.drop(session);
    }
  }

  private fail(session: Session, why: DictationProblem, kept: boolean): void {
    session.is = 'failed';
    this.clear(session);
    this.shut(session);
    session.writer.cancel(session.id);
    // What's still being written down is nobody's from now on.
    session.id = ++this.ids;
    session.problem = kept ? why : null;
    if (!kept) this.wipe(session);
    session.timer = setTimeout(() => this.drop(session), KEPT_MS);
    this.deps.show(session.place, { is: 'failed', why, kept });
  }

  /** Over, with nothing left of it. */
  private drop(session: Session): void {
    this.session = null;
    this.clear(session);
    this.shut(session);
    session.writer.cancel(session.id);
    this.wipe(session);
    this.deps.show(session.place, { is: 'off' });
  }

  private shut(session: Session): void {
    session.closed = true;
    const { capture } = session;
    session.capture = null;
    try {
      capture?.close();
    } catch {
      /* Its view is gone, and the microphone with it. */
    }
  }

  private wipe(session: Session): void {
    session.audio.wipe();
    session.pieces = [];
  }

  private clear(session: Session): void {
    if (session.timer) clearTimeout(session.timer);
    session.timer = null;
  }
}

/** The loudest of some samples, from 0 to 1. */
function peak(samples: Int16Array): number {
  let most = 0;
  for (const sample of samples) most = Math.max(most, Math.abs(sample));
  return most / 32768;
}

/**
 * The gate (DICTATION_RELEASED): in a packaged build with dictation off there's no session at all, so nothing can open the
 * microphone, start the engine or download. This is the only place one is made.
 */
export const makeDictation = (deps: DictationDeps, build: { packaged: boolean }, released?: boolean): Dictation | null => (dictationBuilt(build, released) ? new Dictation(deps) : null);
