/**
 * When a session's extensions have their content scripts (#714). Chromium reads them from disk after `loadExtension` has
 * answered, and a page that loads before that goes without them until it's loaded again. Chrome holds pages meanwhile;
 * Electron doesn't, and says nothing when they're in. Measured at a relaunch, before this: scripts an extension registered
 * itself (as uBlock Origin Lite does) were missing from the restored page 22 times in 25, its manifest's 14 in 102.
 *
 * So it's asked: a tiny extension of Chord's own is loaded after the others, with one script, and an empty page out of sight
 * is loaded until that script has run in it. Chromium reads the scripts in the order their extensions were loaded (measured,
 * also with 120 MB in the one before; `extensions-restored.spec.ts` keeps it so), so the others' are in by then. The session's
 * pages wait for it, with their proxy and their ad-blocking rules (page-gate.ts), at most LIMIT_MS.
 *
 * Nobody else's: the page counts as a file's address, where Chromium puts no other extension's script (none has file access
 * here); it has no script of its own, and sends and opens nothing. The extension has no page, permission, icon or worker,
 * answers no message, and is taken out again at once. Only an extension with the `management` permission could see that it
 * was there, as with Chord's ad blocking.
 */
import { WebContentsView, type Session } from 'electron';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pageOf } from '../view-page';

/** Past this, the pages load as they would have: a slow disk, or a script of many megabytes. */
const LIMIT_MS = 1000;
/** Between two tries, for Chromium to have handed the page's process what it read. */
const AGAIN_MS = 5;
/** What the script says, in the empty page's console. */
const SAID = 'chord: content scripts are in';
const ADDRESS = 'file:///chord-content-scripts/page';
const PAGE = `data:text/html,${encodeURIComponent(`<!doctype html><meta charset="utf-8"><meta http-equiv="content-security-policy" content="default-src 'none'">`)}`;

const FILES: Record<string, string> = {
  'manifest.json': JSON.stringify({
    manifest_version: 3,
    name: 'Chord content scripts',
    description: 'Tells Chord when the extensions’ content scripts are ready.',
    version: '1.0.0',
    content_scripts: [{ matches: ['file:///chord-content-scripts/*'], js: ['ready.js'], run_at: 'document_start' }],
    // No other extension's messages, nor any website's.
    externally_connectable: { ids: [] },
  }),
  'ready.js': `console.log(${JSON.stringify(SAID)});`,
};

/** Whether an extension can have scripts in pages: its manifest's own, or ones it registers. */
export function putsScriptsInPages(manifest: unknown): boolean {
  const { content_scripts: own, permissions } = (manifest ?? {}) as { content_scripts?: unknown; permissions?: unknown };
  return (Array.isArray(own) && own.length > 0) || (Array.isArray(permissions) && permissions.some((p) => p === 'scripting' || p === 'userScripts'));
}

export class ScriptsReady {
  /** `cancel` ends one's asking early; `done`: its own extension and page are gone. */
  private readonly waits = new Map<Session, { over: Promise<void>; done: Promise<unknown>; cancel: () => void }>();
  /** Empty pages open now: closed if Chord quits first, never left to Electron's teardown. */
  private readonly views = new Set<WebContentsView>();
  private stopped = false;
  private written: Promise<void> | null = null;

  /** `folder`: the tiny extension's own, the same for every session. */
  constructor(private readonly folder: string) {}

  /** What a session's pages wait for, or null once it's over, or for one that never had to. */
  pending(session: Session): Promise<void> | null {
    return this.waits.get(session)?.over ?? null;
  }

  /**
   * Its extensions have just been loaded: its pages wait for their scripts from now. Never rejects. Loaded again while it's
   * still being asked: asked again, for the newer, and what waited for the first waits for that (one session, one asking).
   */
  hold(session: Session): Promise<void> {
    const before = this.waits.get(session);
    before?.cancel();
    const began = performance.now();
    let ended = false;
    let cancelled = false;
    const wanted = () => !ended && !cancelled && !this.stopped;
    const failed = (error: unknown) => {
      console.warn('Whether the extensions’ content scripts are ready couldn’t be asked:', error);
      return null;
    };
    const done = (before?.done ?? Promise.resolve()).then(() => this.tries(session, wanted)).catch(failed);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), LIMIT_MS)));
    const over: Promise<void> = Promise.race([done, limit]).then((ready) => {
      ended = true;
      clearTimeout(timer);
      const now = this.waits.get(session);
      if (now && now.over !== over) return now.over;
      this.waits.delete(session);
      // A page of it may be without an extension's scripts until it's loaded again.
      if (ready === false && !this.stopped) console.warn(`The extensions’ content scripts weren’t ready after ${Math.round(performance.now() - began)} ms: the pages load without waiting longer`);
      return undefined;
    });
    this.waits.set(session, { over, done, cancel: () => (cancelled = true) });
    return over;
  }

  stop(): void {
    this.stopped = true;
    for (const view of this.views) pageOf(view)?.close();
    this.views.clear();
  }

  private async write(): Promise<void> {
    await mkdir(this.folder, { recursive: true });
    for (const [name, text] of Object.entries(FILES)) {
      const path = join(this.folder, name);
      if ((await readFile(path, 'utf8').catch(() => null)) !== text) await writeFile(path, text);
    }
  }

  /** True once the script has run in an empty page; false if it's no longer wanted. */
  private async tries(session: Session, wanted: () => boolean): Promise<boolean> {
    await (this.written ??= this.write());
    if (!wanted()) return false;
    const { id } = await session.extensions.loadExtension(this.folder, { allowFileAccess: true });
    let view: WebContentsView | null = null;
    try {
      if (!wanted()) return false;
      view = new WebContentsView({ webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, javascript: false } });
      this.views.add(view);
      const contents = view.webContents;
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
      contents.on('will-navigate', (event) => event.preventDefault());
      let said = false;
      contents.on('console-message', ({ message }) => void (said ||= message === SAID));
      while (wanted() && !contents.isDestroyed()) {
        await contents.loadURL(PAGE, { baseURLForDataURL: ADDRESS });
        await new Promise((resolve) => setTimeout(resolve, AGAIN_MS));
        if (said) return true;
      }
      return false;
    } finally {
      if (view) {
        this.views.delete(view);
        pageOf(view)?.close();
      }
      if (session.extensions.getExtension(id)) session.extensions.removeExtension(id);
    }
  }
}
