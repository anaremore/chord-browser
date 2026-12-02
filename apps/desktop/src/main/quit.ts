/**
 * Quitting, in order: every part of Chord ends (each begun at once, together), then chord-data is closed, then the app
 * quits. One limit covers all the parts (#684), so a part that never answers can't keep chord-data's close, and the
 * quit, from ever coming. What each part must never do once quitting has begun (an agent acting, a reply starting), it
 * stops as its `end` is called, before it waits for anything: the limit only says how long the waiting may go on.
 *
 * An update's restart quits this way too (electron-updater starts its installer, then calls app.quit()). Windows ending
 * the session doesn't: Electron has no `before-quit` then.
 */

/**
 * How long the parts may take together. The longest of them gives up by itself after 2 s (ad blocking's change under
 * way), then has a little to do; sync's last write to its folder takes 1 s at most. So: their 2 s, and room to end.
 * chord-data's own close has its 2 s after this (persistence.ts).
 */
export const QUIT_LIMIT_MS = 2500;

export interface QuitPlan {
  /** Each part by name, and how it ends: called at once, waited for together. */
  parts: Record<string, () => Promise<unknown> | void | undefined>;
  /** chord-data's close: what's queued written, then its process ended. Always reached. */
  close: () => Promise<unknown>;
  quit: () => void;
  limitMs?: number;
}

/** Ends every part, waiting at most the limit for all of them, then closes chord-data and quits. Never rejects. */
export async function quitInOrder({ parts, close, quit, limitMs = QUIT_LIMIT_MS }: QuitPlan): Promise<void> {
  const waiting = new Set(Object.keys(parts));
  const ends = Object.entries(parts).map(async ([name, end]) => {
    // A part that throws or fails is over, and the others are still waited for. One that fails after the limit is heard here too.
    try {
      await end();
    } catch (error) {
      console.error(`[chord] quitting: ${name} didn’t end cleanly:`, error);
    }
    waiting.delete(name);
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([Promise.all(ends), new Promise((resolve) => (timer = setTimeout(resolve, limitMs)))]);
  clearTimeout(timer);
  if (waiting.size > 0) console.warn(`[chord] quitting without waiting longer for: ${[...waiting].join(', ')}`);
  await close().catch((error: unknown) => console.error('[chord] quitting: chord-data didn’t close cleanly:', error));
  quit();
}
