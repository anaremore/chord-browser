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

/** Once everything is saved, Chord's windows have this long to go, pages' own last work included; then it ends without waiting for them. */
export const GO_LIMIT_MS = 5000;
/** Ending without them takes every window down, and waits till none is there. One that comes as fast as that (an extension's) isn't waited for. */
export const KILL_LIMIT_MS = 2000;

export interface QuittingDeps {
  /** Whether it may quit now. If not, someone is being asked: nothing has ended, and Chord goes on as it was. */
  may?(): boolean;
  /** What's done as a quit begins, and again as the windows go. */
  closing(): void;
  /** How its parts end and what's written; null with nothing open yet. */
  plan(): Omit<QuitPlan, 'quit'> | null;
  quit(): void;
  /** End now, whatever is still open (`gone` is called as it does). */
  exit(): void;
  /** And if even that leaves one: the process is ended from outside. */
  kill(): void;
  /** Start Chord again once this one is gone, with these links. */
  reopen(urls: readonly string[]): void;
}

/**
 * One quit, from *Quit* to the process's end (#826). Electron asks `before-quit`, then closes every window, and takes the
 * quit back if one stays. By then chord-data is closed: a Chord that went on would look as ever and save nothing.
 *
 * So from the moment it begins, it ends:
 * - **No page keeps its window** (`begun`, for `will-prevent-unload`). Whether to ask is decided before that (`may`).
 * - **No window opens** (`begun`, for whatever opens one).
 * - **Another *Quit* waits for this one.** Let through, it would end Chord with the last changes not written.
 * - **If something still holds it,** it ends after `GO_LIMIT_MS`, whatever that is.
 * - **Chord started again meanwhile,** or given a link, isn't this one's to show: it starts once this one is gone (`startedAgain`).
 */
export class Quitting {
  private is: 'running' | 'saving' | 'saved' = 'running';
  private again: string[] | null = null;
  private limit: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly deps: QuittingDeps) {}

  /** It's ending, and nothing stops that now. */
  get begun(): boolean {
    return this.is !== 'running';
  }

  /**
   * Electron's own word of it. `quit` is the last that's heard, whichever way Chord ends: `will-quit` doesn't come if it
   * ends with a window still open (`exit`). Heard from the start, so before electron-updater's own, which installs what waits.
   */
  hear(app: { on(event: 'before-quit', heard: (event: { preventDefault(): void }) => void): unknown; once(event: 'quit', heard: () => void): unknown }): void {
    app.on('before-quit', (event) => this.beforeQuit(event));
    app.once('quit', () => this.gone());
  }

  beforeQuit(event: { preventDefault(): void }): void {
    if (this.is === 'saving') return event.preventDefault();
    if (this.is === 'running' && this.deps.may?.() === false) return event.preventDefault();
    this.deps.closing();
    if (this.is === 'saved') return;
    const plan = this.deps.plan();
    if (!plan) return this.saved();
    event.preventDefault();
    this.is = 'saving';
    void quitInOrder({
      ...plan,
      quit: () => {
        this.saved();
        this.deps.quit();
      },
    });
  }

  /** Chord was started while it ends, or a link was opened with it. False while it isn't ending: then it's the running Chord's. */
  startedAgain(urls: readonly string[]): boolean {
    if (!this.begun) return false;
    this.again = [...(this.again ?? []), ...urls];
    return true;
  }

  /** The process goes: nothing is heard after this. */
  gone(): void {
    clearTimeout(this.limit);
    const { again } = this;
    this.again = null;
    if (again) this.deps.reopen(again);
  }

  private saved(): void {
    this.is = 'saved';
    this.limit = setTimeout(() => {
      console.error('[chord] quitting: something still holds a window, so it ends without waiting for it');
      // (First: ending may be over, and `gone` called, before `exit` returns.)
      this.limit = setTimeout(() => {
        this.gone();
        this.deps.kill();
      }, KILL_LIMIT_MS);
      this.deps.exit();
    }, GO_LIMIT_MS);
  }
}
