/**
 * Dictation in the assistant's message box (S21; docs/decisions/S21-dictation/plan.md): what main, the engine and the
 * shell all know about it.
 */

/**
 * Whether dictation ships in release builds. Off until slices 1 to 4 are in. While it's off, main refuses every
 * dictation call in a packaged build: no microphone, no engine, no download, and nothing of it shows.
 */
export const DICTATION_RELEASED = false as boolean;

/** Whether this build has dictation (DICTATION_RELEASED, or any build that isn't packaged). */
export const dictationBuilt = (build: { packaged: boolean }, released = DICTATION_RELEASED): boolean => !build.packaged || released;

/** Samples a second: one channel, 16 bits each. What the engine wants, and all a voice needs. */
export const DICTATION_RATE = 16_000;

/** The longest one dictation can be, in seconds. Main's own limit, whatever the views do. */
export const DICTATION_MAX_SECONDS = 120;

/**
 * The longest piece the engine is given, in seconds. Longer ones ended the process in the engine test, and took longer
 * after you stop talking; pieces were more accurate too (evidence.md).
 */
export const DICTATION_PIECE_SECONDS = 20;
