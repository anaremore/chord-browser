/**
 * Dictation in the assistant's message box (S21; docs/decisions/S21-dictation/plan.md): what main, the engine and the
 * shell all know about it.
 */

/**
 * Whether dictation ships in release builds. Off until slices 1 to 4 are in. While it's off, a packaged build has no dictation
 * session at all (`Dictation.make`, main/dictation/session.ts), so nothing can open the microphone, start the engine or download.
 */
export const DICTATION_RELEASED = false as boolean;

/** Whether this build has dictation (DICTATION_RELEASED, or any build that isn't packaged). */
export const dictationBuilt = (build: { packaged: boolean }, released = DICTATION_RELEASED): boolean => !build.packaged || released;

/** Samples a second: one channel, 16 bits each. What the engine wants, and all a voice needs. */
export const DICTATION_RATE = 16_000;

/** The longest one dictation can be, in seconds. Main's own limit, whatever the views do. */
export const DICTATION_MAX_SECONDS = 120;

/**
 * The longest piece the engine is given, in seconds. The wait after the last word is for the last piece alone, and on a
 * slow computer 20 s ones waited about twice as long (webassembly.md).
 */
export const DICTATION_PIECE_SECONDS = 10;

/**
 * The engine's threads, for the logical cores the system reports: three at most, and one fewer than there are, so one stays
 * free for Chord. There's always one to work with. More than four were slower on eight cores (webassembly.md).
 */
export const dictationThreads = (cores: number): number => Math.min(3, Math.max(1, Math.floor(cores) - 1 || 1));
