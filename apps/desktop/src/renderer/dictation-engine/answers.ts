/** What the speech engine's worker does with main's messages: how to start, a piece of sound, or that a dictation is over. */
import type { Step } from './live';

/** What a model that writes piece by piece hears is each by itself. */
export type Piece = Omit<Step, 'before'> & Partial<Step>;

export interface Start {
  threads: number;
  check: boolean;
  /** Which model, by its id. */
  model: string;
}

export interface Writes {
  write(piece: Piece): Promise<{ tokens: Uint16Array; speech: boolean }>;
  /** The dictation is over. */
  forget(): void;
}

export function answers(start: (options: Start) => Promise<Writes>, say: (message: object) => void): (message: Start | Piece | { forget: true }) => Promise<void> {
  let engine: Writes | undefined;
  return async (message) => {
    if ('forget' in message) return engine?.forget();
    if ('threads' in message) {
      engine = await start(message).catch(() => undefined);
      return say({ says: engine ? 'ready' : 'cant' });
    }
    const { session, piece } = message;
    try {
      say({ says: 'tokens', session, piece, ...(await engine!.write(message)) });
    } catch {
      say({ says: 'failed', session, piece });
    }
  };
}

/** The model that writes as you talk, with whether there was speech in each step. */
export const liveWrites = (own: { write(step: Step): Promise<number[]>; forget(): void }, speech: (samples: Int16Array) => Promise<boolean>): Writes => ({
  write: async ({ session, piece, samples, before = new Int16Array() }) => ({ speech: await speech(samples), tokens: Uint16Array.from(await own.write({ session, piece, samples, before })) }),
  forget: own.forget,
});
