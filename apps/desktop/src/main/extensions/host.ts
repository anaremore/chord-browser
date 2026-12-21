/**
 * The extension layer for one profile (ARCHITECTURE.md §12). This is the seam:
 * the rest of Chord talks to an ExtensionHost, never to the library behind it.
 * Today that's the vendored GPL-3.0 electron-chrome-extensions fork
 * (packages/chrome-extensions, decision D1); a different implementation only
 * has to replace this file.
 */
import { ElectronChromeExtensions } from '@chord/chrome-extensions';
import { app, webContents, type BaseWindow, type ContextMenuParams, type MenuItem, type Session, type WebContents, type WebFrameMain } from 'electron';
import { whenBlockerSettled } from '../ad-blocking/extension';
import { ExtensionPages } from '../extension-page';
import { proxies } from '../proxy';
import { endIfStuck, waited, whileRunning } from './stuck';

/** What a tab looks like to `chrome.tabs`, beyond what the library reads from the page itself. */
interface TabFacts {
  pinned: boolean;
  /** Position among the chord's tabs. */
  index: number;
}

/** What Chord does when an extension asks for tabs and windows. */
export interface HostCallbacks {
  createTab(details: { url?: string; active: boolean; windowId?: number }): Promise<[WebContents, BaseWindow]>;
  /** Show this tab (chrome.tabs.update({active}) and the like). */
  selectTab(contents: WebContents, window: BaseWindow): void;
  /** Close this tab: only ever for an extension's request, never for a page Chord itself is closing. */
  closeTab(contents: WebContents): void;
  /** chrome.tabs.update({ url }), reload, goBack and goForward: through the tab's session gate (#326). */
  navigateTab(contents: WebContents, url: string): void;
  reloadTab(contents: WebContents, bypassCache: boolean): void;
  goTab(contents: WebContents, way: 'back' | 'forward'): void;
  tabFacts(contents: WebContents): TabFacts | undefined;
  /** An agent's tab (#647): no tab to extensions, and no script of theirs runs in it by its ID (#920). */
  agentTab(contents: WebContents): boolean;
  createWindow(details: { url?: string | string[]; type?: string; width?: number; height?: number; focused?: boolean }): Promise<BaseWindow>;
  closeWindow(window: BaseWindow): void;
  openPopup(details: { extensionId: string; tab: WebContents; window: BaseWindow; url: string }): void;
  /** Action buttons changed: title, badge, icon or popup. */
  actionsChanged(): void;
  /** The extension went out, or came in, and it wasn't Chord's doing: it loaded itself again (`chrome.runtime.reload()`). */
  outside(extensionId: string, what: 'loaded' | 'unloaded'): void;
  /**
   * Loaded again in its turn (with its record's given access, the page-script hold, and UI sync) when its process was ended for being
   * stuck as it started (#958) and its worker wasn't registered yet in the new process.
   */
  loadAgainAfterStuck(extensionId: string, loadedSince: () => boolean): Promise<boolean>;
  /**
   * `permissions.request` (#732): true once it has all of it. `page` is the top page of the frame that asked (with that frame), or null for its worker.
   * It throws what the extension is to hear.
   */
  askPermissions(extensionId: string, page: { contents: WebContents; frame: WebFrameMain } | null, called: unknown): Promise<boolean>;
  /** You clicked its button, or an item of its on a menu. */
  clicked(extensionId: string): void;
}

/** An extension's toolbar action, for one tab. */
export interface ActionState {
  extensionId: string;
  title: string;
  badgeText: string;
  /** CSS color, or null for the default. */
  badgeColor: string | null;
  hasPopup: boolean;
  /** Changes whenever the icon does, so icons are re-read only then. */
  iconVersion: number;
}

interface LibraryAction {
  id: string;
  title?: string;
  text?: string;
  color?: string | number[];
  popup?: string;
  iconModified?: number;
  tabs: Record<string, { title?: string; text?: string; color?: string | number[]; popup?: string; iconModified?: number }>;
}

const badgeColor = (color: string | number[] | undefined): string | null => {
  if (typeof color === 'string') return color;
  if (Array.isArray(color) && color.length >= 3) return `rgb(${color.slice(0, 3).join(' ')}${color[3] !== undefined ? ` / ${(color[3] / 255).toFixed(3)}` : ''})`;
  return null;
};

/** How long to wait for a worker to start listening before giving up on telling it something (an install's whole wait). */
export const WORKER_WAIT_MS = 15_000;

/** `promise`, or undefined once `ms` pass first. */
export function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return Promise.race([promise, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms).unref?.())]);
}

/**
 * The wait before try `attempt + 1`: 250 ms, doubling, at most 2 s (round 2 of #541, SF-A: so a worker startable late in
 * the wait is still reached), never past `deadline` (round 1, N5), and never keeping the process up. Both loops below.
 */
function backoff(attempt: number, deadline: number): Promise<void> {
  const ms = Math.max(0, Math.min(250 * 2 ** attempt, 2000, deadline - Date.now()));
  return new Promise<void>((resolve) => setTimeout(resolve, ms).unref?.());
}

/**
 * An extension's worker started (`start`, its scope's `startWorkerForScope`), tried again with backoff until it starts,
 * `deadline` passes, or the extension is gone (`gone`: removed meanwhile, round 1 of #541, N3). Right after
 * `loadExtension` its registration may not be there yet, and the start fails (#528: on macOS the first 1 to 7 tries
 * failed until the scope's registration completed, and a worker that didn't come up by itself stayed down). True once
 * started.
 */
async function startWorker(start: () => Promise<unknown>, deadline = Date.now() + WORKER_WAIT_MS, gone: () => boolean = () => false): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0 || gone()) return false;
    const started = await within(
      start().then(
        () => true,
        () => false,
      ),
      remaining,
    );
    if (started) return true;
    if (started === undefined) return false;
    await backoff(attempt, deadline);
  }
}

/**
 * Send something to an extension's worker until it's delivered: an answer of false is tried again, at most 2 s apart,
 * until `deadline`. A send still waiting (the library's router waits for a listener, `queueAndSendEvent`, and may wait
 * for ever: a worker that never listens) is waited for as long as it takes. The caller bounds its own wait, and a late
 * delivery still counts (round 1 of #541, SF2). True once delivered.
 */
async function deliver(send: () => Promise<boolean>, deadline = Date.now() + WORKER_WAIT_MS, gone: () => boolean = () => false): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    // `gone`: the load it was for is over (#564): never sent to a later load of the same ID.
    if (deadline - Date.now() <= 0 || gone()) return false;
    if (await send()) return true;
    await backoff(attempt, deadline);
  }
}

/** Every frame that's there, of every page. */
const frames = (): WebFrameMain[] =>
  webContents.getAllWebContents().flatMap((c) => {
    try {
      return c.mainFrame.framesInSubtree.filter((f) => !f.detached && !f.isDestroyed());
    } catch {
      // A page that's going.
      return [];
    }
  });

/** How long one got going has for its first page, for its worker, and to be loaded again: a healthy one took 8 s on a busy computer. */
const FIRST_PAGE_MS = 15_000;
/**
 * How long its process has to be heard to end, once told, by the clock: it was 5 ms in the container, and a starved computer can take
 * seconds. By the clock and not by Chord's running time, as it's been told already: a starved computer must not make it give up early.
 */
const GONE_MS = 60_000;
const WORKER_MS = 15_000;
const LOAD_AGAIN_MS = 30_000;
/**
 * How long the next load in a session waits for the last one's worker to start (#958): two extensions' workers starting at once, each
 * drawing its icon, as another load goes on, can leave one's process waiting for itself for good (stuck.ts).
 */
export const NEXT_LOAD_MS = 1_000;
/** How long an extension's open pages wait for its worker and its scripts in pages, as it's loaded again. */
const AGAIN_READY_MS = 3_000;

/** How often one ruleset is tried in one page: a changed file is refused once, for its old checksum, then taken. */
const INDEX_TRIES = 3;
/** How long a new version waits for its rulesets to be set before it loads: the extension is off meanwhile. */
const PRESET_MS = 5_000;
/** Development only (#686's E2E): the stand-in kept in this long, to kill Chord while it is. */
const PRESET_HOLD_MS = !app.isPackaged ? Number(process.env['CHORD_E2E_RULES_HOLD_MS']) || 0 : 0;

/** Which of an extension's rulesets to set, and how. */
export interface RulesetsAsk {
  /** The ones its manifest enables (or, trying again, the ones refused before). */
  enable: readonly string[];
  /**
   * `exactly`: these on, and any other off, as Chrome does for a new version. `ifNone`: these on if it has none on (an
   * extension from before #686, whose own choice can't be told from Chord's leaving them off). `add`: these on, nothing else.
   */
  how: 'exactly' | 'ifNone' | 'add';
  /** `exactly`: the rest of the rulesets it has, to turn off. Named, not asked for: just after a load Chromium can say none is on. */
  others?: readonly string[];
  /** `exactly`, for an update: the rulesets on in the version before. */
  before?: readonly string[];
  /** Until when those refused are tried again; without it, one try. */
  deadline?: number;
  /** Given up on: its page is closed, and nothing more is asked. */
  signal?: AbortSignal;
  /** Told after each answer which are still refused: from the first answer on, its rulesets have been set. */
  set(refused: string[]): void;
}

/** The rulesets that are on, in a page: none only once Chromium has said so for 2 s, since just after a load it says so at first. */
const ENABLED = `const enabled = async () => {
    for (let looks = 0; ; looks++) {
      const on = await chrome.declarativeNetRequest.getEnabledRulesets();
      if (on.length > 0 || looks === 10) return on;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  };`;

/**
 * Sets an extension's rulesets, run in an empty page of its own: together; if that's refused, each by itself, so one
 * Chromium won't take (too many rules, say) never keeps the others off. Answers those refused, and why.
 * `before`: those on in the version before. Chromium holds each one's old checksum, and refuses the new file once (Internal
 * error) before it takes it, so they're turned on first here: one the extension turns on again as it starts isn't refused.
 */
const setRulesets = (ids: readonly string[], how: RulesetsAsk['how'], others: readonly string[], before: readonly string[]) => `
  const dnr = globalThis.chrome?.declarativeNetRequest;
  const ids = ${JSON.stringify(ids)};
  if (!dnr) return Object.fromEntries(ids.map((id) => [id, 'it has no declarativeNetRequest']));
  const turnOn = async (id) => {
    let why = '';
    for (let tries = 0; tries < ${INDEX_TRIES}; tries++) {
      why = await dnr.updateEnabledRulesets({ enableRulesetIds: [id] }).then(() => '', (error) => error.message || 'refused');
      if (!why) break;
    }
    return why;
  };
  for (const id of ${JSON.stringify(before)}) await turnOn(id);
  ${ENABLED}
  if (${JSON.stringify(how)} === 'ifNone' && (await enabled()).length > 0) return {};
  const off = ${JSON.stringify(others)};
  if (ids.length + off.length === 0) return {};
  const refused = {};
  try {
    await dnr.updateEnabledRulesets({ enableRulesetIds: ids, disableRulesetIds: off });
  } catch {
    if (off.length > 0) await dnr.updateEnabledRulesets({ disableRulesetIds: off }).catch(() => undefined);
    for (const id of ids) {
      const why = await turnOn(id);
      if (why) refused[id] = why;
    }
  }
  return refused;`;

export class ExtensionHost {
  private readonly lib: ElectronChromeExtensions;
  private readonly pages: ExtensionPages;

  constructor(
    readonly profileId: string,
    readonly session: Session,
    preloadPath: string,
    private readonly callbacks: HostCallbacks,
  ) {
    this.pages = new ExtensionPages(session);
    this.lib = new ElectronChromeExtensions({
      // D1: Chord's builds are distributed under GPL-3.0 with this library inside.
      license: 'GPL-3.0',
      session,
      preloadPath,
      createTab: (details) => callbacks.createTab({ url: details.url, active: details.active !== false, windowId: details.windowId }),
      selectTab: (contents, window) => callbacks.selectTab(contents, window),
      navigateTab: (contents, url) => callbacks.navigateTab(contents, url),
      reloadTab: (contents, bypassCache) => callbacks.reloadTab(contents, bypassCache),
      goTab: (contents, way) => callbacks.goTab(contents, way),
      removeTab: (contents) => {
        // The library also calls this when a page is destroyed; only a live tab is the extension asking.
        if (!contents.isDestroyed()) callbacks.closeTab(contents);
      },
      assignTabDetails: (details, contents) => {
        const facts = callbacks.tabFacts(contents);
        if (!facts) return;
        details.pinned = facts.pinned;
        details.index = facts.index;
      },
      hiddenTab: (contents) => callbacks.agentTab(contents),
      createWindow: (details) => callbacks.createWindow(details),
      removeWindow: (window) => {
        if (!window.isDestroyed()) callbacks.closeWindow(window);
      },
      // Optional permissions (`permissions.request`): Chord asks you first (asking.ts).
      requestPermissions: (extension, permissions, asker) => callbacks.askPermissions(extension.id, asker.type === 'frame' ? { contents: asker.sender, frame: asker.frame } : null, permissions),
      openActionPopup: ({ extensionId, tab, window, url }) => callbacks.openPopup({ extensionId, tab, window, url }),
    });
    this.lib.on('browser-action-updated', () => callbacks.actionsChanged());
    this.lib.on('extension-clicked', (id: string) => callbacks.clicked(id));
    // Acted on a turn later, never inside these: an extension taken out in the middle of Chromium saying so ends the whole browser.
    session.extensions.on('extension-loaded', (_event, ext) => {
      // Each load is another: what was asked of the one before isn't this one's (asking.ts).
      this.marks.set(ext.id, {});
      // In over one that's running: its own reload took longer than Chord waits, and Chord has loaded it meanwhile. Its files were read before that, and it
      // doesn't wait for the route. Chord's own load says so too, and then takes it back (electronLoads).
      if ((!this.outByItself.delete(ext.id) || this.wentNow.has(ext.id)) && this.mine.has(ext.id)) this.again.add(ext.id);
      this.cameMeanwhile.push(ext);
      setImmediate(() => this.whoseCame());
    });
    session.extensions.on('extension-unloaded', (_event, ext) => {
      this.marks.delete(ext.id);
      // Its own only: Chord's ad blocking is an extension in this session too, and it's loaded elsewhere.
      if (this.unloading === ext.id || !this.mine.has(ext.id)) return;
      this.outByItself.add(ext.id);
      this.wentNow.add(ext.id);
      setImmediate(() => this.wentNow.delete(ext.id));
      this.went(ext.id);
      setImmediate(() => callbacks.outside(ext.id, 'unloaded'));
    });
  }

  /** Chord's own loads under way in this session, and what came in meanwhile: whose each was is known as they end. */
  private loadsUnderWay = 0;
  private cameMeanwhile: Electron.Extension[] = [];
  /** The one Chord is taking out now. */
  private unloading: string | null = null;
  /** Extensions this host has loaded. The session can have others. */
  private readonly mine = new Set<string>();
  /** A mark of each load of an extension, while it's in: Electron's object for it is a new one at every ask. */
  private readonly marks = new Map<string, object>();
  /**
   * Those that went out by themselves and aren't in again. Electron's `getExtension` still answers for one, and goes on doing so
   * if it never comes back (its folder can't be read), though nothing of it runs.
   */
  private readonly outByItself = new Set<string>();
  /** Those that went out by themselves in this very turn of the event loop. */
  private readonly wentNow = new Set<string>();
  /** Those that have to be loaded again once they're in: they went before the session's route changed, or came in over Chord's load. Until Chord loads them. */
  private readonly again = new Set<string>();
  /** The folder Chord asked for, by the path Electron made of it (a link followed, say). */
  private readonly asked = new Map<string, string>();

  /** Electron's load, as Chord's own. */
  private async electronLoads(path: string): Promise<Electron.Extension> {
    this.loadsUnderWay++;
    try {
      const ext = await this.session.extensions.loadExtension(path, { allowFileAccess: false });
      this.asked.set(ext.path, path);
      this.mine.add(ext.id);
      this.again.delete(ext.id);
      const own = this.cameMeanwhile.findIndex((e) => e.id === ext.id && e.path === ext.path);
      if (own >= 0) this.cameMeanwhile.splice(own, 1);
      return ext;
    } finally {
      this.loadsUnderWay--;
      if (this.cameMeanwhile.length) setImmediate(() => this.whoseCame());
    }
  }

  /** With no load of Chord's under way, whatever came in and is still here came by itself. */
  private whoseCame(): void {
    if (this.loadsUnderWay > 0) return;
    for (const ext of this.cameMeanwhile.splice(0)) {
      if (!this.mine.has(ext.id) || this.get(ext.id)?.path !== ext.path) continue;
      this.came(ext);
      this.callbacks.outside(ext.id, 'loaded');
    }
  }

  private electronUnloads(id: string): void {
    this.unloading = id;
    try {
      this.session.extensions.removeExtension(id);
    } finally {
      this.unloading = null;
    }
  }

  /** The session's route changed as this one may be loading itself again. */
  againOnceBack(id: string): void {
    if (this.outByItself.has(id)) this.again.add(id);
  }

  /** A load of Chord's failed. What came in by itself meanwhile read its files before that, and can have more than it's been given; so can what's still on its way. */
  failed(id: string): void {
    if (this.get(id)) this.unload(id);
    else this.againOnceBack(id);
  }

  isAgain(id: string): boolean {
    return this.again.has(id);
  }

  /** The folder it's loaded from, as Chord asked for it; null if it isn't loaded, or that isn't known. */
  loadedFrom(id: string): string | null {
    const ext = this.get(id);
    return ext ? (this.asked.get(ext.path) ?? null) : null;
  }

  /** A load is over, and its worker with it. */
  private went(id: string): void {
    this.workers.delete(id);
    this.loads.set(id, (this.loads.get(id) ?? 0) + 1);
  }

  /** It's loaded: its worker started now, however it was loaded. */
  private came(ext: Electron.Extension): void {
    const id = ext.id;
    this.loads.set(id, (this.loads.get(id) ?? 0) + 1);
    if ((ext.manifest as { background?: { service_worker?: string } } | undefined)?.background?.service_worker) {
      const load = this.loads.get(id);
      // Nor once its process was ended for being stuck (freeIfStuck): that starts it itself, after a page of it is there.
      const start = startWorker(() => this.startWorkerOf(id), undefined, () => !this.get(id) || this.ended.get(id) === load);
      this.workers.set(id, start);
      // #958: a worker can be stuck as it starts, with nothing of it asked for yet (its popup is what looked, #836): its icon and
      // badge stay as they were, and nothing of it answers until Chord quits. Looked at as it starts too, once its start is late.
      if (this.quitting) return;
      let started = false;
      void start.then((ran) => void (started = ran));
      const loadedSince = this.loadOver(id);
      void this.freeIfStuck(id, () => started, () => this.loadAgainAfterStuck(id, loadedSince));
    }
  }

  /**
   * Loaded again after its process was ended for being stuck as it started (`came`): its worker was still being registered, and
   * couldn't be started in the page's process. Through `callbacks.loadAgainAfterStuck` (`Extensions`'s own turn queue, `putGiven`,
   * script hold, `unloadable` and UI sync).
   */
  private async loadAgainAfterStuck(id: string, loadedSince: () => boolean): Promise<boolean> {
    if (this.quitting || loadedSince() || !this.get(id)) return false;
    return await this.callbacks.loadAgainAfterStuck(id, loadedSince);
  }

  /**
   * Run one `loadExtension` step in this session's serialized load turn (#958): after the previous turn's worker start (at most
   * `NEXT_LOAD_MS`), the session's proxy gate, and Chord's ad-blocking gate.
   */
  private async inLoadTurn<T>(step: () => Promise<{ value: T; worker?: Promise<boolean> }>): Promise<T>;
  private async inLoadTurn<T extends { worker?: Promise<boolean> } | null>(step: () => Promise<T>): Promise<T>;
  private async inLoadTurn(step: () => Promise<{ worker?: Promise<boolean> } | null>): Promise<unknown> {
    const before = this.lastLoad;
    let next!: () => void;
    const turn = new Promise<void>((resolve) => (next = resolve));
    this.lastLoad = turn;
    let worker: Promise<boolean> | undefined;
    try {
      await before;
      const waiting = this.ready();
      if (waiting) await waiting;
      const blocker = whenBlockerSettled(this.session);
      if (blocker) await blocker;
      const out = await step();
      worker = out?.worker;
      return out && 'value' in out ? out.value : out;
    } finally {
      // The next one's turn: at once if this one has no worker, or failed; else once its start is over (it's gone, say), or late.
      if (worker) void within(worker, NEXT_LOAD_MS).finally(next);
      else next();
    }
  }

  /**
   * Load an unpacked extension folder, once its session's proxy has taken or the session is held (#468): a session made
   * on demand (reconcile, an install) loads its extensions at once, and its worker's first request must never go out
   * before the proxy is in place. Nothing being set: at once, as before.
   *
   * `id`: the extension that's to be in the folder. Any other there by now is taken out again, and the load fails.
   */
  async load(path: string, id?: string): Promise<Electron.Extension> {
    return await this.inLoadTurn(async () => {
      const ext = await this.electronLoads(path);
      if (id !== undefined && ext.id !== id) {
        this.unload(ext.id);
        this.mine.delete(ext.id);
        throw new Error('The extension in its folder has another ID.');
      }
      // Its worker started now, however it was loaded (the store's, unpacked, at launch): one that doesn't come up by
      // itself would leave the extension without its listeners, its action's icon and its install step (#528, #413).
      this.came(ext);
      return { value: ext, worker: this.workers.get(ext.id) };
    });
  }

  /** The last of Chord's loads in this session, over once the next may go (load). */
  private lastLoad: Promise<void> = Promise.resolve();

  /** Each extension's loads and unloads, counted: a send for one load is never retried into the next (#564). */
  private readonly loads = new Map<string, number>();

  /** Whether the extension's load as of now is over (unloaded, or loaded again since). */
  loadOver(id: string): () => boolean {
    const now = this.loads.get(id) ?? 0;
    return () => (this.loads.get(id) ?? 0) !== now;
  }

  /** Each loaded extension's worker start: true once it started (its last load's). */
  private readonly workers = new Map<string, Promise<boolean>>();

  /** Async, so a start that throws at once is a rejection the loop sees, never an unhandled one (round 1 of #541, N4). */
  private async startWorkerOf(id: string): Promise<unknown> {
    return await this.session.serviceWorkers.startWorkerForScope(`chrome-extension://${id}/`);
  }

  /**
   * Whether an extension's worker was started by its load's loop: one that ran and didn't hear `onInstalled` doesn't
   * listen for it. It says the loop's start took, not that the worker still runs.
   */
  async workerRan(id: string): Promise<boolean> {
    return (await this.workers.get(id)) ?? false;
  }

  /** The extensions being looked at now: whether each was stuck, and who waits for a page of it. */
  private readonly looking = new Map<string, { was: Promise<boolean>; came: (() => boolean)[]; load: number | undefined }>();
  /** Those whose process was ended, and in which load: once each until Chord quits, so it can't go round in circles. */
  private readonly ended = new Map<string, number | undefined>();

  /**
   * A page of the extension's was asked for, `came` once it's there: if it doesn't come because the extension is stuck, its
   * process is ended (stuck.ts). True then: the page can be asked for again. It goes on if whoever asked has gone, so the next
   * press finds it working, and a press meanwhile waits for the same look.
   */
  freeIfStuck(id: string, came: () => boolean, loadAgain: () => Promise<boolean>): Promise<boolean> {
    const now = this.looking.get(id);
    const load = this.loads.get(id);
    // One at a load that's over says nothing of this one.
    if (now && (now.load === load || this.ended.has(id))) {
      now.came.push(came);
      return now.was;
    }
    // Only one with a service worker can be stuck so. In an older extension Chromium puts its background scripts in the empty page
    // this looks with, and they'd run twice.
    if (this.ended.has(id) || !this.workers.has(id)) return Promise.resolve(false);
    const asked = [came];
    const look = {
      load,
      came: asked,
      was: this.free(id, () => asked.some((c) => c()), loadAgain)
        .catch((error: unknown) => {
          console.warn(`Extension ${id}: whether it's stuck couldn't be told:`, error);
          return false;
        })
        .finally(() => {
          if (this.looking.get(id) === look) this.looking.delete(id);
        }),
    };
    this.looking.set(id, look);
    return look.was;
  }

  /** Whether its process was ended for being stuck. */
  wasEnded(id: string): boolean {
    return this.ended.has(id);
  }

  /**
   * Whether ending this process could cost anyone anything, or the extension is well: a page of its is open anywhere (a message it
   * shows, printing or a breakpoint would hold the others), its worker runs, it has a native host, or the process has something
   * else in it. `processId` is null before it's known which.
   */
  private inUse(id: string, own: string, processId: number | null): boolean {
    const workers = Object.values(this.session.serviceWorkers.getAllRunning());
    return (
      this.lib.hasNativeHost(id) ||
      workers.some((w) => w.scope === own || w.renderProcessId === processId) ||
      frames().some((f) => f.url.startsWith(own) || (f.processId === processId && f.url !== '' && f.url !== 'about:blank'))
    );
  }

  private async free(id: string, came: () => boolean, loadAgain: () => Promise<boolean>): Promise<boolean> {
    const loadOver = this.loadOver(id);
    // Quitting too: its pages are closed then, and none is opened.
    const over = () => this.pages.isClosed || loadOver();
    const done = () => came() || over();
    const own = `chrome-extension://${id}/`;
    const was = await endIfStuck(
      {
        wait: (ms) => whileRunning(ms, done),
        worked: (pid) => app.getAppMetrics().find((m) => m.pid === pid)?.cpu.cumulativeCPUUsage ?? null,
        inUse: (processId) => this.inUse(id, own, processId),
        empty: () => {
          const { contents, answered, close } = this.pages.empty(id);
          return {
            answered,
            close,
            pid: () => contents.getOSProcessId(),
            processId: () => contents.getProcessId(),
            end: async () => {
              // Said first: the load's own tries to start its worker end with it.
              this.ended.set(id, this.loads.get(id));
              // It counts as its one time whenever its end is heard, or if it never is: it's never told to end twice.
              const gone = new Promise<boolean>((resolve) => contents.once('render-process-gone', () => resolve(true)));
              contents.forcefullyCrashRenderer();
              return Boolean(await within(gone, GONE_MS));
            },
          };
        },
      },
      done,
    );
    if (!was) return false;
    console.warn(`Extension ${id} was stuck: its process was ended, and has a new one`);
    if (over()) return false;
    // Its worker went with it. It starts again once a page of the extension's is there: a process started by the worker could be
    // stuck the same way. One that was still being registered isn't there to start, and says so; that takes loading the extension
    // again, into the process the page keeps. One that's only slow is waited for, and never loaded again for it.
    const page = this.pages.empty(id, { withoutWorker: true });
    try {
      const here = await waited(page.answered.then(() => true, () => false), FIRST_PAGE_MS, over);
      if (over()) return false;
      // No process of its own to start it in: its page is asked for, and says how it is.
      if (!here) return true;
      const start = this.startWorkerOf(id).then(() => true, () => false);
      const started = await waited(start, WORKER_MS, over);
      if (over()) return false;
      let now = loadOver;
      // What waits for its worker (its install step) never waits longer than a load's own start would.
      if (started !== false) this.workers.set(id, within(start, WORKER_WAIT_MS).then((ran) => ran ?? false));
      // Not loaded again (its turn didn't come in 30 s, or it's gone, or it wouldn't): there's nothing to ask a page of.
      else if (!(await waited(loadAgain(), LOAD_AGAIN_MS, () => this.pages.isClosed))) return false;
      else {
        now = this.loadOver(id);
        await waited(Promise.resolve(this.workers.get(id)), 3_000, () => this.pages.isClosed || now());
      }
      // Taken out meanwhile (an update, a removal): its page is that load's to ask for.
      if (now() || !this.get(id)) return false;
    } finally {
      page.close();
    }
    return !this.pages.isClosed;
  }

  /**
   * `load` takes it out and loads it again in one go (#732): what it set (its menus, its button, `storage.session`, what its open pages listen for) is
   * kept through that. Once its worker is there, those pages are brought back: they go on, with working APIs.
   */
  async inOneGo<T>(id: string, load: () => Promise<T>, ready: () => Promise<unknown>): Promise<T> {
    const { loaded, bringBack } = await this.lib.loadAgain(id, load);
    if (this.get(id)) {
      await within(ready(), AGAIN_READY_MS);
      // Removed meanwhile: its pages are dead, and would be waited for until they're late.
      if (this.get(id)) await bringBack();
    }
    return loaded;
  }

  /** Its pages and its worker are told of what it was given, or had taken back. */
  permissionsChanged(id: string, how: 'onAdded' | 'onRemoved', { sites, permissions }: { sites: readonly string[]; permissions: readonly string[] }): void {
    this.lib.permissionsChanged(id, how, { origins: [...sites], permissions: [...permissions] });
  }

  /** What a load waits for: the session's proxy taken, or the session held (#468); null when nothing's being set. */
  ready(): Promise<void> | null {
    return proxies.takenOrHeld(this.session);
  }

  unload(id: string): void {
    this.went(id);
    if (this.session.extensions.getExtension(id)) this.electronUnloads(id);
  }

  /** This load of it, while it runs: another object once it's loaded again, however that came. */
  loadOf(id: string): object | null {
    return this.get(id) ? (this.marks.get(id) ?? null) : null;
  }

  get(id: string): Electron.Extension | null {
    return this.standIns.has(id) || this.outByItself.has(id) ? null : this.session.extensions.getExtension(id);
  }

  /** Track a page as a tab in a window, so extensions see it. */
  addTab(contents: WebContents, window: BaseWindow): void {
    if (contents.isDestroyed() || contents.session !== this.session) return;
    this.lib.addTab(contents, window);
  }

  /** This tab is now the one its window shows. */
  selectTab(contents: WebContents): void {
    if (contents.isDestroyed() || contents.session !== this.session) return;
    this.lib.selectTab(contents);
  }

  /** Extensions' items for a right-click on a page. */
  contextMenuItems(contents: WebContents, params: ContextMenuParams): MenuItem[] {
    if (contents.session !== this.session) return [];
    return this.lib.getContextMenuItems(contents, params);
  }

  /** Every extension's action as it applies to a tab (its per-tab title, badge and popup, or the defaults). */
  actions(tab: WebContents | null): ActionState[] {
    const { actions } = this.lib.getActionState() as { actions: LibraryAction[] };
    const tabId = tab && !tab.isDestroyed() ? String(tab.id) : null;
    return actions
      .filter((a) => this.get(a.id))
      .map((a) => {
        const t = (tabId && a.tabs[tabId]) || {};
        return {
          extensionId: a.id,
          title: t.title ?? a.title ?? this.get(a.id)?.name ?? '',
          badgeText: t.text ?? a.text ?? '',
          badgeColor: badgeColor(t.color ?? a.color),
          hasPopup: Boolean(t.popup ?? a.popup),
          iconVersion: t.iconModified ?? a.iconModified ?? 0,
        };
      });
  }

  /** The action's icon as a PNG data URL, at `size` pixels. */
  icon(extensionId: string, tab: WebContents | null, size: number): string | null {
    const image = this.lib.getActionIcon(extensionId, tab && !tab.isDestroyed() ? tab.id : undefined, size);
    return image ? image.resize({ width: size, height: size, quality: 'best' }).toDataURL() : null;
  }

  /** Click an action: its popup opens (through `openPopup`), or the extension hears `action.onClicked`. */
  activate(extensionId: string, tab: WebContents, anchor: { x: number; y: number; width: number; height: number }): void {
    this.lib.activateAction(extensionId, tab, anchor);
  }

  /** The extension's own items for its action button's menu. */
  actionMenuItems(extensionId: string): MenuItem[] {
    return this.lib.getActionMenuItems(extensionId);
  }

  /**
   * Tell an extension it was installed or updated (`runtime.onInstalled`).
   * Resolves true once delivered; false if the extension never listened in
   * time (some don't listen at all).
   */
  async notifyInstalled(id: string, details: { reason: 'install' | 'update'; previousVersion?: string }, deadline?: number): Promise<boolean> {
    return await deliver(() => this.lib.dispatchRuntimeInstalled(id, details as chrome.runtime.InstalledDetails), deadline, this.loadOver(id));
  }

  /**
   * Set an extension's declarativeNetRequest rulesets, as Chrome does at install and at each update. From a page of the
   * extension's (extension-page.ts), so it needs no service worker, and Chromium's answer is heard (#686): true once none is
   * refused. One refused is tried again by itself until the deadline. Chromium keeps them through launches and an Undo, but
   * turns off one whose file an update changed, until it's turned on again.
   */
  async setRulesets(id: string, { enable, how, others = [], before = [], deadline, signal, set }: RulesetsAsk): Promise<boolean> {
    const loadOver = this.loadOver(id);
    const over = () => loadOver() || Boolean(signal?.aborted);
    const wanted = { still: () => !over(), ...(signal ? { signal } : {}) };
    let left = [...enable];
    let next = how;
    let said = '';
    const ask = async () => {
      let why: string;
      let answered = false;
      try {
        const refused = await this.pages.blank<Record<string, string>>(id, setRulesets(left, next, next === how ? others : [], next === how ? before : []), wanted);
        // Removed, or loaded again, as it answered: the next load's own step asks.
        if (over()) return false;
        answered = true;
        left = left.filter((r) => r in refused);
        // Set from here: only what's refused is asked for again, never what the extension has changed since.
        next = 'add';
        set(left);
        why = left.map((r) => `${r}: ${refused[r]}`).join('; ');
      } catch (error) {
        why = error instanceof Error ? error.message : String(error);
      }
      // Said once, however often it's tried.
      if (why && why !== said && !over()) console.warn(`Extension ${id}: its rulesets aren’t all on: ${(said = why)}`);
      return answered && left.length === 0;
    };
    return deadline === undefined ? await ask() : await deliver(ask, deadline, over);
  }

  /** The rulesets an extension has on (none is an answer); null if it can't be asked. */
  async enabledRulesets(id: string): Promise<string[] | null> {
    const over = this.loadOver(id);
    return await this.pages.blank<string[]>(id, `${ENABLED} return await enabled();`, { still: () => !over() }).catch(() => null);
  }

  /**
   * Set a new version's rulesets exactly as its manifest says, before any of it runs: `folder` is its stand-in
   * (rules-only.ts), loaded for this and taken out again, whatever comes of it. Answers those refused, or null if that didn't
   * finish (not within PRESET_MS, say): some may be set then, and nothing more is asked once this answers.
   */
  async presetRulesets(id: string, folder: string, ask: Pick<RulesetsAsk, 'enable' | 'others' | 'before'>): Promise<string[] | null> {
    return await this.inLoadTurn(async () => {
      let refused: string[] | null = null;
      const stop = new AbortController();
      this.standIns.add(id);
      try {
        const ext = await this.electronLoads(folder);
        try {
          if (ext.id === id) await within(this.setRulesets(id, { ...ask, how: 'exactly', signal: stop.signal, set: (left) => void (refused = left) }), PRESET_MS);
          if (PRESET_HOLD_MS) await new Promise((resolve) => setTimeout(resolve, PRESET_HOLD_MS));
        } finally {
          // Its page first, then the stand-in: a call already made is dropped with it, and can't change the real one's.
          stop.abort();
          // Unless it's been removed meanwhile.
          if (this.session.extensions.getExtension(ext.id)?.path === ext.path) this.electronUnloads(ext.id);
        }
      } finally {
        this.standIns.delete(id);
      }
      return { value: refused };
    });
  }

  /** Extensions whose stand-in is in, or on its way: never shown as the extension (`get`). */
  private readonly standIns = new Set<string>();

  /** Quitting: no page of an extension's is left open for Electron's teardown. */
  closePages(): void {
    this.pages.close();
  }

  /** Whether Chord is quitting: its extensions' pages are closed, and none is opened. */
  get quitting(): boolean {
    return this.pages.isClosed;
  }
}
