/**
 * Pages of an extension that main opens out of sight, to make `chrome.*` calls as that extension and hear their answer
 * (declarativeNetRequest's rulesets, mostly: Electron has no way of its own to turn them on). Each is opened for one call
 * and closed after; never a tab. No script of Chord's is put in it but the call itself, though the extension library's own
 * preload, which its session has for every page, runs there too. An open page of the extension's could probably reach it, by
 * `chrome.extension.getViews()`: it's the extension's own origin, and there's nothing in it to find. Used by Chord's ad
 * blocking (ad-blocking/extension.ts) and for the extensions you add (extensions/host.ts).
 */
import { WebContentsView, type Session, type WebContents } from 'electron';
import { pageOf } from './view-page';

const PAGE_TIMEOUT_MS = 20_000;

function answered<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The extension’s page didn’t answer')), PAGE_TIMEOUT_MS);
    timer.unref?.();
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/**
 * Whether a call is still wanted: asked before each step, up to the call itself, and its page is closed as `signal` aborts.
 * A call already made goes on in Chromium though its page is closed (measured, #690 r2); it's dropped, if it hasn't finished,
 * as the extension is taken out.
 */
export interface Wanted {
  still: () => boolean;
  signal?: AbortSignal;
}

export interface EmptyPage {
  contents: WebContents;
  /** Settles once it's there, or refused. */
  answered: Promise<void>;
  close(): void;
}

export class ExtensionPages {
  /** Pages open now: if Chord quits before one finishes, it's closed, never left to Electron's teardown. */
  private readonly open = new Set<WebContentsView>();
  private closed = false;

  constructor(private readonly session: Session) {}

  /**
   * Run `body` (an async function's body) in an empty page of the extension's, with nothing the extension wrote in it: the
   * one Chromium itself makes for `_generated_background_page.html` (a name no extension can have a file by), with its
   * service worker, which could answer for that address, left out. For Manifest V3 only: in an older extension Chromium puts
   * its background scripts in that page.
   */
  async blank<T>(extensionId: string, body: string, wanted?: Wanted): Promise<T> {
    return await this.run<T>(extensionId, '_generated_background_page.html', body, { withoutWorker: true, ...(wanted ? { wanted } : {}) });
  }

  /** Run `body` in the page of the extension's at `path` (Chord's own extension's), which closes afterwards. */
  async run<T>(extensionId: string, path: string, body: string, { withoutWorker = false, wanted }: { withoutWorker?: boolean; wanted?: Wanted } = {}): Promise<T> {
    const go = () => {
      if (this.closed) throw new Error('Chord is quitting');
      if (wanted && (wanted.signal?.aborted || !wanted.still())) throw new Error('No longer wanted');
    };
    go();
    // The frame preloads in its frames too, as in every extension page (#922): a frame of the extension's own there gets #921's checks.
    const view = new WebContentsView({ webPreferences: { session: this.session, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: true } });
    const contents = view.webContents;
    // Held until it closes: a view nothing refers to can be collected, and its page goes with it, mid-request.
    this.open.add(view);
    const close = () => void pageOf(view)?.close();
    wanted?.signal?.addEventListener('abort', close, { once: true });
    try {
      if (withoutWorker) await answered(this.leaveOutWorker(contents, go));
      go();
      await answered(contents.loadURL(`chrome-extension://${extensionId}/${path}`));
      go();
      return (await answered(contents.executeJavaScript(`(async () => { ${body} })()`))) as T;
    } finally {
      wanted?.signal?.removeEventListener('abort', close);
      this.open.delete(view);
      if (!contents.isDestroyed()) contents.close();
    }
  }

  /**
   * The empty page itself, for whoever wants only to know whether the extension answers, or to have a process for it
   * (extensions/stuck.ts). Kept as the others are until it's closed, by its `close` or as Chord quits. For Manifest V3 only, as
   * `blank` is. It throws once Chord is quitting.
   *
   * `withoutWorker`: its service worker, which would be started to answer for that address if it answers for any, isn't. Not to
   * look at one that may be stuck: that takes a page at `about:blank` first, in a process of its own, and the process looked at
   * then is the wrong one. A worker that does answer there isn't stuck.
   */
  empty(extensionId: string, { withoutWorker = false }: { withoutWorker?: boolean } = {}): EmptyPage {
    if (this.closed) throw new Error('Chord is quitting');
    // As run's: the frame preloads in its frames (#922).
    const view = new WebContentsView({ webPreferences: { session: this.session, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: true } });
    this.open.add(view);
    const { webContents: contents } = view;
    const still = () => {
      if (this.closed || contents.isDestroyed()) throw new Error('No longer wanted');
    };
    const ask = async () => {
      if (withoutWorker) await this.leaveOutWorker(contents, still);
      still();
      await contents.loadURL(`chrome-extension://${extensionId}/_generated_background_page.html`);
    };
    return {
      contents,
      answered: ask(),
      close: () => {
        this.open.delete(view);
        if (!contents.isDestroyed()) contents.close();
      },
    };
  }

  /** Chord is quitting: no page is opened any more. */
  get isClosed(): boolean {
    return this.closed;
  }

  /** From here, no service worker answers for what the page loads. If that can't be had, the page isn't loaded (it throws). */
  private async leaveOutWorker(contents: WebContents, go: () => void): Promise<void> {
    // DevTools' commands need a page with a process.
    await contents.loadURL('about:blank');
    go();
    contents.debugger.attach('1.3');
    await contents.debugger.sendCommand('Network.enable');
    await contents.debugger.sendCommand('Network.setBypassServiceWorker', { bypass: true });
  }

  /**
   * Quitting with a call still under way (a slow machine can take seconds to load the page): its page closes now, and the
   * call fails like any other; none is opened after. Left open, Electron destroyed it mid-request as it tore down, and on
   * Windows main crashed (an access violation, in CI).
   */
  close(): void {
    this.closed = true;
    for (const view of this.open) pageOf(view)?.close();
    this.open.clear();
  }
}
