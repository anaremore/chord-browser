/**
 * When a session's extensions have their content scripts (#714). Chromium reads them from disk after `loadExtension` has
 * answered, and a page that loads before that goes without them until it's loaded again. Chrome holds pages meanwhile;
 * Electron doesn't, and says nothing when they're in. Measured at a relaunch, before this: scripts an extension registered
 * itself (as uBlock Origin Lite does) were missing from the restored page 22 times in 25.
 *
 * So Chord waits its turn behind them. Chromium does its extensions' file work one thing at a time, in order (Electron 45.6's
 * `GetExtensionFileTaskRunner`, for every session), and hears of each on its main thread in that order too. After an
 * extension is loaded there are two turns: the list of scripts it registered is read; then, asked for as that comes back, all
 * its scripts are. Loading a folder that isn't there takes one turn and does nothing else: after one, the list has been read;
 * after two, the scripts, and every page process has been sent them. (One isn't enough: `extensions-restored.spec.ts`.)
 *
 * Not waited for: scripts an extension registers as its worker starts, again or for the first time.
 *
 * The session's pages wait for it, with their proxy and their ad-blocking rules (page-gate.ts), at most LIMIT_MS.
 */
import type { Session } from 'electron';
import { join } from 'node:path';

/**
 * Past this, the pages load as they would have: a very slow disk. Measured with two extensions of 20 MB each: about 180 ms, and
 * up to 1.8 s with a third of one CPU (where 1 s ran out 9 times in 12, and the registered scripts were missing each time).
 */
export const LIMIT_MS = 3000;
/** Under a file, so never a folder: what's "loaded" to wait a turn. */
const NOWHERE = join(process.execPath, 'nothing');

/** Whether an extension can have scripts in pages: its manifest's own, or ones it registers. */
export function putsScriptsInPages(manifest: unknown): boolean {
  const { content_scripts: own, permissions } = (manifest ?? {}) as { content_scripts?: unknown; permissions?: unknown };
  return (Array.isArray(own) && own.length > 0) || (Array.isArray(permissions) && permissions.some((p) => p === 'scripting' || p === 'userScripts'));
}

/** One turn of Chromium's extension file work: what was asked for before this is done, and its answer heard. */
const turn = (session: Session): Promise<unknown> => session.extensions.loadExtension(NOWHERE).catch(() => undefined);

export class ScriptsReady {
  private readonly waits = new Map<Session, Promise<void>>();

  constructor(private readonly limitMs = LIMIT_MS) {}

  /** What a session's pages wait for, or null once it's over, or for one that never had to. */
  pending(session: Session): Promise<void> | null {
    return this.waits.get(session) ?? null;
  }

  /**
   * Its pages wait from now, until its extensions are loaded (`loaded`) and have their scripts. Never rejects. Loaded again
   * meanwhile: what waited for the first waits for the newer.
   */
  hold(session: Session, loaded: Promise<unknown> = Promise.resolve()): Promise<void> {
    const began = performance.now();
    const ready = loaded
      .then(() => turn(session))
      .then(() => turn(session))
      .then(
        () => true,
        // Not knowing never keeps a page from loading.
        (error: unknown) => void console.warn('Whether the extensions’ content scripts are ready couldn’t be told:', error),
      );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), this.limitMs);
      timer.unref();
    });
    const wait: Promise<void> = Promise.race([ready, limit]).then((how) => {
      clearTimeout(timer);
      const now = this.waits.get(session);
      if (now && now !== wait) return now;
      this.waits.delete(session);
      // A page of it may be without an extension's scripts until it's loaded again.
      if (how === false) console.warn(`The extensions’ content scripts weren’t ready after ${Math.round(performance.now() - began)} ms: the pages load without waiting longer`);
      return undefined;
    });
    this.waits.set(session, wait);
    return wait;
  }
}
