/**
 * One dictation, from your press until the words are in the box (S21; plan.md: *Every way it ends*). There's one in the whole app.
 * It decides when the microphone opens and closes, holds the audio, has it written down, and says what the box shows. What it
 * works with is given to it (`DictationDeps`): the capture view, the engine or a server, and the shells.
 *
 * What holds in every order (dictation-session.sim.test.ts):
 * - The box shows it before the microphone is asked for, and the capture is closed at every end: for good, once, and before
 *   anything else is done about it.
 * - Closing and wiping come first, and nothing outside can stop them: a box, a writer or a capture that throws changes no end. A sign
 *   that can't be shown ends it: the microphone is never open with nothing to show for it.
 * - The audio is wiped at every end but one: after the writing failed it's kept for *Try again*, for two minutes at most (while a speech model
 *   is being fetched, till that's here and two minutes more, an hour or so at most). So are words that
 *   were left out, for *Put it in*, without the audio.
 * - The words go once, to the box it started in. Nothing that comes late, for another dictation or after its end, counts.
 * - What you said is thrown away only if you say so (✕, Esc), or Chord quits or dictation is turned off. A box that goes meanwhile is *Done*: the
 *   microphone closes at once, and the words go in its chat's unsent text (#861).
 */
import { DICTATION_MAX_SECONDS, DICTATION_RATE, dictationBuilt, ended, type DictationProblem, type DictationSign, type LateWords } from '@chord/core';
import { tidySpoken } from '@chord/core/spoken';
import { HeldAudio } from './audio';
import { EngineError, type EnginePiece, type Written } from './engine';
import { STEP, stepCame, stepEnd, stepSound } from './steps';

/** The box it was started in. */
export interface DictationPlace {
  window: string;
  chat: string;
}

/** The microphone, open. */
export interface Capture {
  /** Stop, and send what's on its way: then `finished`. */
  finish(): void;
  /** Closed, at once and for good. */
  close(): void;
}

/** What the capture says. Nothing of it counts once it's closed. */
export interface Heard {
  /** What it's called, before it's open. Empty when it can't be told. */
  named(name: string): void;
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
  /**
   * `pieces`: up to ten seconds each, written when they're over. `steps`: 1.12 s each (steps.ts), and its words go in the box as you
   * talk. `all`: all of it as one, at the end.
   */
  readonly takes: 'pieces' | 'steps' | 'all';
  /** It has loaded. */
  readonly ready: boolean;
  warm(session: number): void;
  /** Always settles, in its own time limits: the session waits for it as long as it takes. */
  write(piece: EnginePiece): Promise<Written>;
  /** The last piece has been given. */
  finish(session: number): void;
  cancel(session: number): void;
}

export interface DictationDeps {
  /** Whether this window may start one now: a real press, focused, not private, dictation on. */
  may(place: DictationPlace): boolean;
  /** Opens the microphone. What it says may come at once. Throws if there's no way to. */
  capture(heard: Heard): Capture;
  /** The one for the model that's used now. Asked again for each try: the last one's may be gone, with its model. */
  writer(): Writer;
  /** What's said is tidied as it ends: *Tidy up what I say*, as it is when you start. */
  tidies(): boolean;
  /** A computer that's too slow for words as you talk is told of. */
  saysSlow(): boolean;
  show(place: DictationPlace, sign: DictationSign): void;
  /** Words for the box: `all` of them at the cursor, `more` after the last ones as you talk, or the `whole` of those, tidied, as it ends. `period`: one belongs at their end, if nothing comes after them there. */
  put(place: DictationPlace, text: string, how: 'all' | 'more' | 'whole', period: boolean, n?: number): void;
  /** You cancelled: what came of it as you talked is taken out again. */
  takeBack(place: DictationPlace): void;
  /** The box had gone before it was all written down: the rest of the words, for the end of its chat's unsent text. */
  keep(place: DictationPlace, words: LateWords): void;
  /** The same, and not all of it could be written down. There's no box to say it in. */
  lost(place: DictationPlace, why: 'engine' | 'memory'): void;
  /** The last one that was written down without its box is over. */
  rested(): void;
  /** A speech model is being fetched: sound that's kept for *Try again* waits for it. */
  coming(): boolean;
}

/** What became of a press: one started; another window is dictating; or it may not now, which needs no word. */
export type Started = 'started' | 'busy' | 'no';

/** How long after the microphone opens the window may be without the keyboard: macOS's question has just given it back. */
export const FOCUS_MS = 1000;

/** The longest it asks for the microphone, the system's own question included. A driver that never answers would hold every window's dictation. */
export const ASK_MS = 120_000;

/**
 * A view that sends nothing for this long has stopped, whatever it says: samples come ten times a second. It goes on sending zeros for a
 * microphone that has stopped, so that is the view's to see, and say (capture.ts).
 */
export const STALL_MS = 5000;

/**
 * The longest the last samples are waited for, once you're done. They come 150 ms after it (worklet.ts' TAIL), and a busy computer is late
 * with them: they're the end of what you said. All that comes by then counts. The view hears that you're done as late as main hears the view, so
 * something said after it may be in it: one word too many is in the box to be seen, and one too few is lost.
 */
export const LAST_MS = 2000;

/** Once one of those two is up there's this much more: a Chord that was busy all that time has what came meanwhile still to look at. */
export const LATE_MS = 250;
/** How long the audio is kept for *Try again*, and a failure is shown. */
export const KEPT_MS = 120_000;
/** However slowly a speech model is coming, it's kept no longer than this (and two minutes more if that has just come). */
export const MOST_KEPT_MS = 3600_000;
/**
 * Quieter than this, from 0 to 1, there's no sound at all: a muted or dead microphone, 80 dB under the loudest there can be. Only that
 * isn't given to the engine. Anything else is: a level that's too high would lose what someone said, and not say so. The engine then
 * writes a word or two for some noise with nobody talking, which is what `Written.speech` is for.
 */
export const QUIET = 0.0001;

/**
 * Words that came for a step count if there was speech in it or in the steps before it, together ten seconds: what a piece is judged by.
 * (A word may come a step after it was said.)
 */
const HEARD_STEPS = 9;

/** A step that takes longer than it lasts, so many times running, or one that takes so many times as long: this computer doesn't keep up. */
const SLOW_STEPS = 3;
const STEP_MS = (STEP / DICTATION_RATE) * 1000;
/** Or its words are this far behind, in seconds, whatever the reason: it's still loading, never answers, or is gone. */
export const LAG_SECONDS = 10;
/** They've caught up once they're no further behind than this. */
export const CAUGHT_UP_SECONDS = 2.5;

/** A dictation's words as they go in the box: the one place they all pass, piece by piece or as you talked. The engine leaves out the space before a price: `less than$600` (seen). */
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
  speech: boolean;
  /** Its words went in the box as you talked. */
  put?: boolean;
  /** It couldn't be, in this try. */
  failed?: boolean;
}

interface Session {
  readonly place: DictationPlace;
  writer: Writer;
  readonly tidies: boolean;
  readonly audio: HeldAudio;
  /** What the writer knows it by: another for each try, so an old one's answers are nobody's. */
  id: number;
  is: 'asking' | 'listening' | 'working' | 'failed';
  capture: Capture | null;
  /** What the microphone is called. */
  microphone: string;
  /** The capture is closed, or is as soon as it's made: nothing it says counts. */
  closed: boolean;
  pieces: Piece[];
  /** Each time words went to the box as you talk, by its number: what's in there after it, and the steps they're from; and how many of those times the box has saved (`saved`). */
  puts: { n: number; said: number; steps: number }[];
  saved: number;
  /** What's in the box already, as you talk, and how many pieces have been seen to. */
  said: string;
  seen: number;
  /** Steps that took longer than they last, running; whether the box says so; and that you've chosen what to do about it. */
  behind: number;
  slow: boolean;
  chosen: boolean;
  /** You left its window while it listened. */
  leftWindow: boolean;
  /** Its words are far behind, for whatever reason: said only till they've caught up. */
  late: boolean;
  /** All of it is written down once more, by another model: in place of what's in the box, once it's all there. */
  anew: boolean;
  /** The steps whose words the box has from before that, or from before it went. */
  had: number;
  /** Since when its sound is kept for *Try again*: since it first failed. */
  kept: number | null;
  /** The audio before this is in pieces. */
  cut: number;
  problem: DictationProblem | null;
  /** Words written for sound with no speech in it: not in the box, and offered. */
  left: string;
  /** Its box has gone, and so much of `said` was in there by then. Null while it's there. */
  away: number | null;
  /** What failed then has been tried once more, with nobody there to press Try again. */
  retried: boolean;
  /** The window has the keyboard. */
  focused: boolean;
  /** It opened in a window without it, and is over unless that comes back. */
  alone: ReturnType<typeof setTimeout> | null;
  /** Nothing has come from the microphone since: STALL_MS after the last of it, and LATE_MS. */
  stall: ReturnType<typeof setTimeout> | null;
  timer: ReturnType<typeof setTimeout> | null;
  /** When it began to listen (performance.now(), which a change of the system clock doesn't move): its two minutes are the clock's, not the sound's, which a busy computer may get late or not at all. */
  began: number;
}

export class Dictation {
  private session: Session | null = null;
  /** Those whose box has gone, written down to their end: the microphone is closed, nothing shows them, and another can start. */
  private readonly away = new Set<Session>();
  private ids = 0;
  private sent = 0;
  private quitting = false;

  private constructor(private readonly deps: DictationDeps) {}

  /**
   * The gate (DICTATION_RELEASED), and the only way to have one: in a packaged build with dictation off there's none at all, so nothing
   * can open the microphone, start the engine or download.
   */
  static make(deps: DictationDeps, build: { packaged: boolean }): Dictation | null {
    return dictationBuilt(build) ? new Dictation(deps) : null;
  }

  /** Whether it's asking, listening or writing down now, in any window. */
  get busy(): boolean {
    return this.session !== null && this.session.is !== 'failed';
  }

  /** Whether the engine is at work for one, shown or not. */
  get writes(): boolean {
    return this.busy || this.away.size > 0;
  }

  /** You pressed the microphone, or its shortcut. */
  start(place: DictationPlace): Started {
    if (this.quitting || !this.deps.may(place)) return 'no';
    const now = this.session;
    if (now && now.is !== 'failed') return now.place.window === place.window ? 'no' : 'busy';
    const writer = this.deps.writer();
    if (now) this.drop(now);
    // Someone told that the last one is over may have started another.
    if (this.session) return 'no';
    // A copy: the words go where it was started, whatever the caller does with its own.
    const session: Session = { place: { ...place }, writer, tidies: this.deps.tidies(), audio: new HeldAudio(), id: ++this.ids, is: 'asking', capture: null, microphone: '', closed: false, pieces: [], puts: [], saved: 0, said: '', seen: 0, behind: 0, slow: false, chosen: !this.deps.saysSlow(), leftWindow: false, late: false, anew: false, kept: null, had: 0, cut: 0, problem: null, left: '', away: null, retried: false, focused: true, alone: null, stall: null, timer: null, began: 0 };
    session.timer = setTimeout(() => this.fail(session, 'missing', false), ASK_MS);
    this.session = session;
    // The sign first: the microphone never opens with nothing to show for it.
    if (!this.show(session, { is: 'asking' })) return 'no';
    this.open(session);
    return 'started';
  }

  /** ✓, Enter, the second tap. While the system still asks for the microphone there's nothing to write down: it's over. */
  done(window: string): void {
    const session = this.of(window);
    if (session?.is === 'asking') this.drop(session);
    else if (session) this.finish(session);
  }

  /** You let go of the shortcut. While the system asks that's only to answer it, with the same hand: it goes on as after a tap. */
  letGo(window: string): void {
    const session = this.of(window);
    if (session) this.finish(session);
  }

  /** The window lost the keyboard: done. While it's asking that's the system's own question, which takes it; `started` sees to the rest. */
  blur(window: string): void {
    const session = this.of(window);
    if (!session) return;
    session.focused = false;
    session.leftWindow ||= session.is === 'listening' && !session.alone;
    this.finish(session);
  }

  /** The window has the keyboard again. */
  focus(window: string): void {
    const session = this.of(window);
    if (!session) return;
    session.focused = true;
    if (!session.alone) return;
    clearTimeout(session.alone);
    session.alone = null;
    if (session.writer.takes === 'steps') this.flow(session);
  }

  /** The computer locks: the microphone closes now, and what was heard is written down. */
  lock(): void {
    const session = this.session;
    if (session?.is === 'asking') this.drop(session);
    else if (session) this.lost(session);
  }

  /**
   * It sleeps: the same, and audio kept for *Try again* goes now, since its two minutes may not run while it sleeps. Stated limit: a
   * piece that fails after this and before it sleeps keeps its audio until it wakes.
   */
  sleep(): void {
    this.lock();
    // Failed before, or just now: a piece that had failed while you talked is said as the computer sleeps.
    if (this.session?.is === 'failed') this.drop(this.session);
  }

  /** *Write when I stop instead*: that it's too slow isn't said any more. (What you do next shows it.) */
  chose(window: string): void {
    const session = this.of(window);
    if (!session) return;
    session.slow = session.late = false;
    session.chosen = true;
    if (session.is === 'working') this.show(session, { is: 'working' });
  }

  /** Esc and ✕, or the failure's line closed, typed over or sent past: over, and nothing is kept. */
  cancel(window: string): void {
    const session = this.of(window);
    if (!session) return;
    this.drop(session);
  }

  /** The window's box is another chat's now, or there's none (null): done, if it was for another. */
  moved(window: string, chat: string | null): void {
    const session = this.of(window);
    if (session && session.place.chat !== chat) this.leave(session);
  }

  /** The window closed, or its shell crashed or loads again: the same, but what was on its way to the box went with it. Only what it saved is in its chat's text. */
  gone(window: string): void {
    const session = this.of(window);
    if (session) this.leave(session, savedOf(session));
  }

  /** The box has saved its text with the words that went there as you talk, as far as number `n`. (One of an earlier dictation's says nothing here.) */
  has(window: string, n: number): void {
    const session = this.of(window);
    if (session) session.saved = Math.max(session.saved, session.puts.findIndex((put) => put.n === n) + 1);
  }

  /** Ctrl+. / ⌘.: the microphone closes now, and what was heard is written down in its box. A failure's line goes. */
  stop(): void {
    if (this.session?.is === 'failed') this.drop(this.session, 'stays');
    else this.lock();
  }

  /** Dictation is off, or Chord quits: over, whichever window has it, and nothing more is written down. What came as you talked stays in its box. */
  cancelAll(): void {
    for (const session of [...this.away]) this.forget(session);
    if (this.session) this.drop(this.session, 'stays');
  }

  /** Chord quits: over, and none starts any more. */
  quit(): void {
    this.quitting = true;
    this.cancelAll();
  }

  /** It doesn't quit after all. */
  stay(): void {
    this.quitting = false;
  }

  /** Once more, after it failed: what was left out goes in the box, or the same audio is written down, only what hasn't been yet. */
  again(window: string): boolean {
    const session = this.of(window);
    if (session?.is !== 'failed') return false;
    if (session.left) {
      try {
        if (session.said) this.deps.put(session.place, follow(session.said, ` ${session.left}`), 'more', false);
        else this.deps.put(session.place, session.left, 'all', false);
      } catch {
        // Not in the box, and still offered.
        return false;
      }
      this.drop(session);
      return true;
    }
    if (session.problem === null) return false;
    const waits = this.waits(window);
    if (waits) this.renew(session);
    this.clear(session);
    session.is = 'working';
    if (!this.show(session, { is: 'working' })) return false;
    session.problem = null;
    if (waits) {
      quietly(() => session.writer.warm(session.id));
      for (const piece of session.pieces) if (piece.text === null) this.write(session, piece);
      this.cut(session, true);
      quietly(() => session.writer.finish(session.id));
    }
    // All of it may be written down, and only not in the box: then there's nothing for an engine, and the last one's model may be gone.
    this.settle(session);
    return true;
  }

  /**
   * Its box has gone, and you said nothing of throwing it away: the microphone closes now, and what was heard is written down all the same. What has
   * failed is tried once more. (Words with no speech behind them go: there's nobody to ask about them.)
   */
  private leave(session: Session, saved = { said: session.said.length, steps: Infinity }): void {
    const heard = session.is === 'listening' || session.is === 'working' || (session.is === 'failed' && session.problem !== null);
    // You'd left while the system asked: nothing it heard since is yours to keep.
    if (!heard || session.alone) return this.drop(session, 'stays');
    this.session = null;
    const again = session.problem !== null;
    // The model that's used now, before this one counts as being written.
    const engine = !again || this.engineFor(session);
    this.away.add(session);
    this.clear(session);
    this.shut(session);
    session.is = 'working';
    session.away = saved.said;
    session.had = Math.min(session.had, saved.steps);
    this.over(session, session.said !== '');
    // Whoever was told may have ended everything.
    if (!this.away.has(session)) return;
    if (again) session.retried = true;
    const { anew } = session;
    if (anew) this.rest(session);
    if (engine && (again || anew)) this.retry(session);
    this.cut(session, true);
    // Nothing can write the rest down.
    if (!engine) for (const piece of session.pieces) piece.failed = piece.text === null;
    quietly(() => session.writer.finish(session.id));
    this.settle(session);
  }

  /** For what's still to be written of it, if anything is. Whether there's one: its model may be gone, and no other is here. */
  private engineFor(session: Session): boolean {
    if (session.pieces.every((piece) => piece.text !== null)) return true;
    try {
      this.renew(session);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * It was being written anew, in place of what the box had, and the box is gone: that stays in the chat's text, so only the sound after it is to be
   * written, as words of their own.
   */
  private rest(session: Session): void {
    const { had } = session;
    const steps = session.writer.takes === 'steps';
    const pieces = steps ? Array.from({ length: had }, (_, i): Piece => ({ from: i === 0 ? 0 : stepEnd(i - 1), to: stepEnd(i), text: '', speech: true })) : [];
    Object.assign(session, { pieces, cut: had === 0 ? 0 : stepEnd(had - 1), seen: steps ? had : 0, said: '', away: 0, anew: false });
  }

  private retry(session: Session): void {
    const { id } = session;
    session.problem = null;
    session.id = ++this.ids;
    quietly(() => session.writer.cancel(id));
    for (const piece of session.pieces) if (piece.text === null) this.write(session, piece);
  }

  /** One that was written down without its box is over. */
  private forget(session: Session): void {
    if (!this.away.delete(session)) return;
    this.wipe(session);
    quietly(() => session.writer.cancel(session.id));
    if (this.away.size === 0) quietly(() => this.deps.rested());
  }

  /** The engine for what's still to be written down, from whoever has it: never an old one, which would be a second. */
  private renew(session: Session): void {
    const { takes } = session.writer;
    session.writer = this.deps.writer();
    if (session.writer.takes === takes) return;
    if (!session.anew) session.had = session.seen;
    // Another model cuts it otherwise, and hears it otherwise: it starts from the beginning.
    Object.assign(session, { pieces: [], cut: 0, seen: 0, behind: 0, late: false, anew: true });
  }

  /** The model you asked for is here: what was kept for it has its two minutes from now. */
  arrived(): void {
    const { session } = this;
    if (session?.is !== 'failed' || session.problem === null) return;
    if (session.timer) clearTimeout(session.timer);
    session.timer = setTimeout(() => this.expire(session), KEPT_MS);
  }

  private expire(session: Session): void {
    if (session.problem !== null && this.deps.coming() && performance.now() - session.kept! < MOST_KEPT_MS) session.timer = setTimeout(() => this.expire(session), KEPT_MS);
    else this.drop(session);
  }

  /** *Try again* there has to write something down. */
  waits(window: string): boolean {
    const session = this.of(window);
    return session?.is === 'failed' && session.pieces.some((piece) => piece.text === null);
  }

  /** What the box shows. If it can't be shown there's no box any more. Whether it goes on. */
  private show(session: Session, sign: DictationSign): boolean {
    try {
      this.deps.show(session.place, sign);
    } catch {
      if (this.session === session) this.leave(session, savedOf(session));
    }
    // It may have ended it, and started another: that one is nothing to whoever asked.
    return this.session === session;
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
        named: counts((name) => void (session.microphone = name)),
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
    this.clear(session);
    session.is = 'listening';
    session.began = performance.now();
    this.heard(session);
    session.timer = setTimeout(() => this.finish(session), DICTATION_MAX_SECONDS * 1000);
    // You left while the system asked, and haven't come back: nothing listens in a window you aren't in. Nothing is written down.
    if (!session.focused) session.alone = setTimeout(() => this.drop(session), FOCUS_MS);
    if (!this.show(session, { is: 'listening', level: 0, seconds: 0, ...waits(session) })) return;
    // Not while the system asks: that may take as long as you like, and the engine takes a gigabyte.
    quietly(() => session.writer.warm(session.id));
  }

  private samples(session: Session, message: unknown): void {
    this.started(session);
    if (session.closed) return;
    this.heard(session);
    const kept = session.audio.append(message);
    // Not a microphone's: the view is broken, or someone else's.
    if (kept === 'bad') return this.lost(session);
    if (session.writer.takes !== 'all') this.cut(session, false);
    this.lag(session);
    if (session.is === 'listening' && !this.show(session, { is: 'listening', level: peak(message as Int16Array), seconds: listened(session), ...slow(session), ...waits(session) })) return;
    // Two minutes of it: there's no more to wait for.
    if (kept === 'full') this.lost(session);
  }

  /** Something came from the microphone, or it has just opened. Once nothing has for a while, it's gone: what was heard is written down. */
  private heard(session: Session): void {
    if (session.stall) clearTimeout(session.stall);
    session.stall = setTimeout(() => {
      session.stall = setTimeout(() => this.lost(session), LATE_MS);
    }, STALL_MS);
  }

  /** The capture can't go on. */
  private broke(session: Session, why: 'refused' | 'missing' | 'gone'): void {
    if (session.is === 'asking') this.fail(session, why === 'refused' ? 'refused' : 'missing', false);
    else this.lost(session);
  }

  /** Done: the sign changes now, and the last samples are waited for. */
  private finish(session: Session): void {
    if (session.is !== 'listening') return;
    if (session.alone) return this.drop(session);
    session.is = 'working';
    this.clear(session);
    session.timer = setTimeout(() => {
      session.timer = setTimeout(() => this.drained(session), LATE_MS);
    }, LAST_MS);
    // If that throws, the time runs out.
    quietly(() => session.capture?.finish());
    // It may have said that was all as it was asked, and then there may be more to show already.
    if (this.session === session && session.is === 'working') this.show(session, { is: 'working', ...slow(session) });
  }

  /** The microphone is closed now, whatever was still on its way, and what was heard is written down. */
  private lost(session: Session): void {
    if (session.closed || session.is === 'failed') return;
    if (session.alone) return this.drop(session);
    const listening = session.is === 'listening';
    session.is = 'working';
    this.shut(session);
    if (listening && !this.show(session, { is: 'working', ...slow(session) })) return;
    this.drained(session);
  }

  /** All of the audio is here. */
  private drained(session: Session): void {
    this.clear(session);
    this.shut(session);
    this.cut(session, true);
    quietly(() => session.writer.finish(session.id));
    this.settle(session);
  }

  /** Pieces to write down, of what has come. The rest of it too when that's `all`. */
  private cut(session: Session, all: boolean): void {
    if (session.writer.takes === 'steps') return this.step(session, all);
    const { audio, pieces } = session;
    for (let to = this.next(session, all); to !== null; to = this.next(session, all)) {
      const piece: Piece = { from: session.cut, to, text: audio.peak(session.cut, to) < QUIET ? '' : null, speech: true };
      session.cut = to;
      pieces.push(piece);
      // After one that failed there's no use in more now. They're written down with it on *Try again*.
      if (piece.text === null && session.problem === null) this.write(session, piece);
    }
  }

  /** The same for an engine that writes as you talk. Silence too: it hears all of it, in order. */
  private step(session: Session, all: boolean): void {
    const { audio, pieces } = session;
    while (stepCame(pieces.length, audio.length, all)) {
      const piece: Piece = { from: session.cut, to: stepEnd(pieces.length), text: null, speech: true };
      session.cut = piece.to;
      pieces.push(piece);
      if (session.problem === null) this.write(session, piece);
    }
  }

  private next({ audio, writer, cut }: Session, all: boolean): number | null {
    if (writer.takes === 'pieces') return audio.pieceEnd(cut, all);
    return all && audio.length > cut ? audio.length : null;
  }

  private write(session: Session, piece: Piece): void {
    const { id } = session;
    piece.failed = false;
    const answered = (what: () => void) => () => {
      if ((this.session !== session && !this.away.has(session)) || session.id !== id) return;
      what();
      this.settle(session);
    };
    const { audio } = session;
    const at = session.pieces.indexOf(piece);
    const copy = (from: number, to: number) => audio.copy(from, to);
    const sound = session.writer.takes === 'steps' ? stepSound(at, audio.length, copy) : { samples: copy(piece.from, piece.to) };
    const given = { session: id, piece: at, ...sound };
    // In a promise of its own: one that throws has failed.
    new Promise<Written>((done) => done(session.writer.write(given))).then(
      ({ text, speech, took }) =>
        answered(() => {
          piece.text = text;
          piece.speech = speech;
          if (session.writer.takes !== 'steps') return;
          // (The first may have waited for what came before it, or for the engine to settle.)
          if (at > 0) this.pace(session, took);
          this.flow(session);
          if (this.session === session && this.lag(session) && session.is === 'working') this.show(session, { is: 'working', ...slow(session) });
        })(),
      (error: unknown) =>
        answered(() => {
          session.problem ??= error instanceof EngineError && error.problem === 'memory' ? 'memory' : 'engine';
          piece.failed = true;
        })(),
    );
  }

  /** Whether its words are far behind, said until they've caught up. Whether that has changed. */
  private lag(session: Session): boolean {
    if (session.writer.takes !== 'steps' || session.chosen || session.anew) return false;
    const behind = session.audio.length / DICTATION_RATE - (session.seen * STEP) / DICTATION_RATE;
    const { late } = session;
    session.late = late ? behind > CAUGHT_UP_SECONDS : behind >= LAG_SECONDS;
    return session.late !== late;
  }

  /** Whether the engine keeps up with you. Once it clearly doesn't, the box says so, and goes on. */
  private pace(session: Session, took: number): void {
    session.behind = took > STEP_MS ? session.behind + 1 : 0;
    if (session.slow || session.chosen || session.away !== null || (session.behind < SLOW_STEPS && took < SLOW_STEPS * STEP_MS)) return;
    session.slow = true;
    // (Listening, the next sound shows it.)
    if (session.is === 'working') this.show(session, { is: 'working', slow: true });
  }

  /** The words of the steps that are written down go in the box, in order, with nothing missing between them. */
  private flow(session: Session): void {
    // You left its window while the system asked: till you're back they're nowhere, not in the chat's draft either, so there's nothing to take out again.
    if (session.alone) return;
    const { pieces } = session;
    for (; session.seen < pieces.length; session.seen++) {
      const { text } = pieces[session.seen]!;
      if (text === null) return;
      if (!text || !pieces.slice(Math.max(0, session.seen - HEARD_STEPS), session.seen + 1).some((piece) => piece.speech)) continue;
      // Not into the box while what came of the other try is still there.
      if (session.anew) {
        pieces[session.seen]!.put = true;
        continue;
      }
      const words = follow(session.said, text);
      if (!words) continue;
      const { said } = session;
      // Before they're put: whoever is told of them may end it, and take them back.
      session.said += words;
      if (session.away !== null) {
        pieces[session.seen]!.put = true;
        continue;
      }
      const n = ++this.sent;
      session.puts.push({ n, said: session.said.length, steps: session.seen + 1 });
      try {
        this.deps.put(session.place, words, 'more', false, n);
      } catch {
        // Not in the box. They're written down, and Try again puts them there.
        session.said = said;
        session.puts.pop();
        session.problem ??= 'engine';
        return;
      }
      if (this.session !== session) return;
      pieces[session.seen]!.put = true;
    }
  }

  /** Once you're done and it's all in: the words, or why there are none. Before that, a piece that failed waits: you're still talking. */
  private settle(session: Session): void {
    if (!session.closed) return;
    const shown = session.away === null;
    if (shown && session.problem) return this.fail(session, session.problem, true);
    if (session.pieces.some((piece) => piece.text === null && (shown || !piece.failed))) return;
    if (!shown && session.problem && !session.retried) {
      session.retried = true;
      this.retry(session);
      quietly(() => session.writer.finish(session.id));
      return;
    }
    // Still not: the rest of it is there all the same.
    if (!shown) for (const piece of session.pieces) piece.text ??= '';
    const steps = session.writer.takes === 'steps';
    if (steps) {
      this.flow(session);
      if (shown && this.session !== session) return;
      if (shown && session.problem) return this.fail(session, session.problem, true);
    }
    const words = (speech: boolean) => {
      const texts = session.pieces.filter((piece) => (steps ? !!piece.put : piece.speech) === speech).map((piece) => piece.text!);
      const all = tidy(steps ? [texts.join('')] : texts);
      return session.tidies ? tidySpoken(all) : { text: all, period: false };
    };
    if (session.away !== null) {
      const { place, problem } = session;
      const late = later(steps ? session.said : '', session.away, words(true));
      this.forget(session);
      if (problem) quietly(() => this.deps.lost(place, problem === 'memory' ? 'memory' : 'engine'));
      if (late.text) quietly(() => this.deps.keep(place, late));
      return;
    }
    const { text, period } = words(true);
    // It may have been a whisper, so it's offered. The sound isn't needed for it, and goes.
    const left = words(false).text;
    // What's offered would come after it.
    const ends = period && !left;
    if (!text && !session.said) {
      session.left = left;
      return this.fail(session, 'nothing', false);
    }
    try {
      if (session.said === '') this.deps.put(session.place, text, 'all', ends);
      // What showed as you talked is as it came; what stays is tidied, once. (Another model that has no words for it takes nothing away.)
      else if (text && (ends || text !== session.said)) this.deps.put(session.place, text, 'whole', ends);
    } catch {
      // They're not in the box, and they're written down: Try again puts them there.
      return this.fail(session, 'engine', true);
    }
    if (!left || this.session !== session) return this.drop(session, 'done');
    session.left = left;
    this.fail(session, 'part', false);
  }

  private fail(session: Session, why: DictationProblem, kept: boolean): void {
    const { id } = session;
    session.is = 'failed';
    // That's what is said now, and however it ends, it's by a press of yours.
    session.leftWindow = false;
    this.clear(session);
    this.shut(session);
    if (!kept) this.wipe(session);
    session.problem = kept ? why : null;
    // What's still being written down is nobody's from now on.
    session.id = ++this.ids;
    session.kept ??= performance.now();
    session.timer = setTimeout(() => this.expire(session), KEPT_MS);
    quietly(() => session.writer.cancel(id));
    const from = why === 'nothing' && session.microphone !== '' ? { microphone: session.microphone } : {};
    this.show(session, { is: 'failed', why, kept, left: session.left, ...from });
  }

  /**
   * Over, with nothing left of it: what came as you talked is taken back too, and the box is as it was. Unless it `stays`, which is for who ends it
   * to say: it's done, or you stopped everything, went to another chat or quit, where words you said would be lost with no word of it (plan.md).
   */
  private drop(session: Session, words: 'back' | 'stays' | 'done' = 'back'): void {
    // It's over already, and another may have the box by now.
    if (this.session !== session) return;
    this.session = null;
    this.clear(session);
    this.shut(session);
    this.wipe(session);
    quietly(() => session.writer.cancel(session.id));
    // After a failure they're in the box already, and what's closed is its line.
    if (words === 'back' && session.said !== '' && session.is !== 'failed') quietly(() => this.deps.takeBack(session.place));
    this.over(session, words === 'stays' && session.said !== '', words === 'done' && session.leftWindow);
  }

  /** Nothing more of it is shown. `stopped`: it wasn't done, and words of it are in the box. `left`: it's done, and you left its window for that. */
  private over(session: Session, stopped: boolean, left = false): void {
    // Someone told of it may have started another there: its sign stays.
    if (this.of(session.place.window)) return;
    quietly(() => this.deps.show(session.place, { is: 'off', ...slow(session), ...(stopped && { stopped: true }), ...(left && { left: true }) }));
  }

  private shut(session: Session): void {
    session.closed = true;
    const { capture } = session;
    session.capture = null;
    quietly(() => capture?.close());
  }

  private wipe(session: Session): void {
    session.audio.wipe();
    session.pieces = [];
  }

  private clear(session: Session): void {
    if (session.timer) clearTimeout(session.timer);
    if (session.alone) clearTimeout(session.alone);
    if (session.stall) clearTimeout(session.stall);
    session.timer = session.alone = session.stall = null;
  }
}

/**
 * How long it has listened, as its two minutes go: what the clock shows, and the line that it stops soon goes by. Two minutes by the clock end
 * it, or two minutes of sound: whichever is nearer. A busy computer may get the sound late, or some of it not at all.
 */
const listened = ({ began, audio }: Session): number => Math.min(DICTATION_MAX_SECONDS, Math.max(audio.length / DICTATION_RATE, (performance.now() - began) / 1000));

const slow = (session: Session): { slow?: true } => (session.slow || session.late ? { slow: true } : {});
/** Words are to show as you talk, and can't yet. */
const waits = ({ writer }: Session): { waits?: true } => (writer.takes === 'steps' && !writer.ready ? { waits: true } : {});

/** What its chat's text has of it, if its box is gone with what was on its way there. */
const savedOf = ({ puts, saved }: Session) => puts[saved - 1] ?? { said: 0, steps: 0 };

/** Marks with no word of their own: not worth the word before them once more. */
const MARKS = /^[.,;:!?…]+(?=\s|$)/;

/** What came of `said` after its first `from` letters, which are in the chat's text as they came. `all`: the whole of it as it's finished. That's only taken where it changes nothing before them: "a hundred and" and "five dollars" aren't $5. */
function later(said: string, from: number, all: { text: string; period: boolean }): LateWords {
  const rest = said.slice(from).replace(MARKS, '');
  const was = /^\S/.test(rest) ? /\S*$/.exec(said.slice(0, from))![0] : '';
  const before = said.slice(0, from - was.length).trim();
  const tidied = all.text.startsWith(before) ? all.text.slice(before.length).replace(MARKS, '') : null;
  const text = (tidied !== null && (before === '' || /^(\s|$)/.test(tidied)) ? tidied : was + rest).trim();
  return { was, text: text && ended(text, all.period, '') };
}

/** Words that come after `said`, which is in the box and doesn't change while you talk. */
export function follow(said: string, text: string): string {
  const words = said === '' || said.endsWith(' ') ? text.trimStart() : text;
  const price = /\p{Ll}$/u.test(said) && /^\$\d/.test(words) ? ' ' : '';
  return price + words.replace(/(\p{Ll})\$(?=\d)/gu, '$1 $$');
}

/** Something outside: whatever it throws changes nothing here. */
function quietly(call: () => void): void {
  try {
    call();
  } catch {
    /* Its window, view or engine is gone. */
  }
}

/** The loudest of some samples, from 0 to 1. */
function peak(samples: Int16Array): number {
  let most = 0;
  for (const sample of samples) most = Math.max(most, Math.abs(sample));
  return most / 32768;
}
