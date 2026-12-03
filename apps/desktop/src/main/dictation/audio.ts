/**
 * The audio of one dictation, held by main (S21, plan.md: *Who holds the audio*): in memory, at most two minutes, until
 * the words are in the box or the dictation is cancelled. Main has it whichever engine writes it down, so a crash or
 * *Try again* has something to go on. Never on disk, never in a log.
 */
import { DICTATION_MAX_SECONDS, DICTATION_PIECE_SECONDS, DICTATION_RATE } from '@chord/core';

const MAX_SAMPLES = DICTATION_MAX_SECONDS * DICTATION_RATE;
const PIECE_SAMPLES = DICTATION_PIECE_SECONDS * DICTATION_RATE;
/** How long a pause is looked for, and how finely: a fifth of a second, a quarter of that at a time. */
const PAUSE = DICTATION_RATE / 5;
const STEP = PAUSE / 4;

/** What became of a message of samples: kept; kept up to the limit, which it has reached; or not samples at all. */
export type Appended = 'ok' | 'full' | 'bad';

export class HeldAudio {
  private samples = new Int16Array(DICTATION_RATE * 10);
  private used = 0;

  /** Samples so far. */
  get length(): number {
    return this.used;
  }

  /**
   * One message from the capture view. It has to be whole 16-bit samples, some, and a second of them at most; anything
   * else isn't a microphone's, and the caller ends the session.
   */
  append(message: unknown): Appended {
    if (!(message instanceof Int16Array) || message.length === 0 || message.length > DICTATION_RATE) return 'bad';
    const room = MAX_SAMPLES - this.used;
    const taken = message.length > room ? message.subarray(0, room) : message;
    if (this.used + taken.length > this.samples.length) {
      const larger = new Int16Array(Math.min(MAX_SAMPLES, Math.max(this.samples.length * 2, this.used + taken.length)));
      larger.set(this.samples.subarray(0, this.used));
      // What's left behind is wiped too.
      this.samples.fill(0);
      this.samples = larger;
    }
    this.samples.set(taken, this.used);
    this.used += taken.length;
    return this.used >= MAX_SAMPLES ? 'full' : 'ok';
  }

  /** A copy of the samples from `from` up to `to`, to hand to an engine. */
  copy(from: number, to: number): Int16Array {
    return this.samples.slice(from, Math.min(to, this.used));
  }

  /**
   * Where the piece that starts at `from` ends: at the quietest moment in its second half once there's more than the
   * longest piece, or at the end of everything when `over`. Null while it may still grow.
   */
  pieceEnd(from: number, over: boolean): number | null {
    if (this.used - from <= PIECE_SAMPLES) return over && this.used > from ? this.used : null;
    let quietest = Infinity;
    let end = from + PIECE_SAMPLES;
    for (let at = from + PIECE_SAMPLES / 2; at + PAUSE <= from + PIECE_SAMPLES; at += STEP) {
      let energy = 0;
      for (let i = at; i < at + PAUSE; i += 4) energy += this.samples[i]! ** 2;
      if (energy < quietest) {
        quietest = energy;
        end = at + PAUSE / 2;
      }
    }
    return end;
  }

  /** The loudest sample from `from` up to `to`, from 0 to 1: whether anything was heard there at all. */
  peak(from = 0, to = this.used): number {
    let peak = 0;
    for (let i = from; i < Math.min(to, this.used); i++) peak = Math.max(peak, Math.abs(this.samples[i]!));
    return peak / 32768;
  }

  /** It's over: overwritten, then let go of. */
  wipe(): void {
    this.samples.fill(0);
    this.samples = new Int16Array(0);
    this.used = 0;
  }
}
