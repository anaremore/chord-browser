/**
 * The extension layer for one profile (ARCHITECTURE.md §12). This is the seam:
 * the rest of Chord talks to an ExtensionHost, never to the library behind it.
 * Today that's the vendored GPL-3.0 electron-chrome-extensions fork
 * (packages/chrome-extensions, decision D1); a different implementation only
 * has to replace this file.
 */
import { ElectronChromeExtensions } from '@chord/chrome-extensions';
import type { BaseWindow, ContextMenuParams, MenuItem, Session, WebContents } from 'electron';
import { ExtensionPages } from '../extension-page';
import { proxies } from '../proxy';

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
  createWindow(details: { url?: string | string[]; type?: string; width?: number; height?: number; focused?: boolean }): Promise<BaseWindow>;
  closeWindow(window: BaseWindow): void;
  openPopup(details: { extensionId: string; tab: WebContents; window: BaseWindow; url: string }): void;
  /** Action buttons changed: title, badge, icon or popup. */
  actionsChanged(): void;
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
export function backoff(attempt: number, deadline: number): Promise<void> {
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
export async function startWorker(start: () => Promise<unknown>, deadline = Date.now() + WORKER_WAIT_MS, gone: () => boolean = () => false): Promise<boolean> {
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
export async function deliver(send: () => Promise<boolean>, deadline = Date.now() + WORKER_WAIT_MS, gone: () => boolean = () => false): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    // `gone`: the load it was for is over (#564): never sent to a later load of the same ID.
    if (deadline - Date.now() <= 0 || gone()) return false;
    if (await send()) return true;
    await backoff(attempt, deadline);
  }
}

/**
 * Turns on an extension's rulesets, run in an empty page of its own: all at once; if that's refused, each by itself, so one
 * Chromium won't take (too many rules, say) never keeps the others off. Answers those refused, and why. `ifNone`: only if it
 * has none on; with some on, it has chosen for itself, and nothing changes.
 */
const turnOnRulesets = (ids: readonly string[], ifNone: boolean) => `
  const dnr = globalThis.chrome?.declarativeNetRequest;
  const ids = ${JSON.stringify(ids)};
  const refused = {};
  if (!dnr) return refused;
  if (${JSON.stringify(ifNone)} && (await dnr.getEnabledRulesets()).length > 0) return refused;
  try {
    await dnr.updateEnabledRulesets({ enableRulesetIds: ids });
  } catch {
    for (const id of ids) await dnr.updateEnabledRulesets({ enableRulesetIds: [id] }).catch((error) => void (refused[id] = error.message));
  }
  return refused;`;

export interface RulesetsAsk {
  deadline?: number;
  /** Only if the extension has none on. */
  ifNone?: boolean;
  /** Told which went on, as they do: each is asked for once. */
  on(ids: string[]): void;
}

export class ExtensionHost {
  private readonly lib: ElectronChromeExtensions;
  private readonly pages: ExtensionPages;

  constructor(
    readonly profileId: string,
    readonly session: Session,
    preloadPath: string,
    callbacks: HostCallbacks,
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
      createWindow: (details) => callbacks.createWindow(details),
      removeWindow: (window) => {
        if (!window.isDestroyed()) callbacks.closeWindow(window);
      },
      // Optional permissions (`permissions.request`) are refused until Chord can ask you first.
      requestPermissions: async () => false,
      openActionPopup: ({ extensionId, tab, window, url }) => callbacks.openPopup({ extensionId, tab, window, url }),
    });
    this.lib.on('browser-action-updated', () => callbacks.actionsChanged());
  }

  /**
   * Load an unpacked extension folder, once its session's proxy has taken or the session is held (#468): a session made
   * on demand (reconcile, an install) loads its extensions at once, and its worker's first request must never go out
   * before the proxy is in place. Nothing being set: at once, as before.
   */
  async load(path: string): Promise<Electron.Extension> {
    const waiting = this.ready();
    if (waiting) await waiting;
    const ext = await this.session.extensions.loadExtension(path, { allowFileAccess: false });
    // Its worker started now, however it was loaded (the store's, unpacked, at launch): one that doesn't come up by
    // itself would leave the extension without its listeners, its action's icon and its install step (#528, #413).
    const id = ext.id;
    this.loads.set(id, (this.loads.get(id) ?? 0) + 1);
    if ((ext.manifest as { background?: { service_worker?: string } } | undefined)?.background?.service_worker) {
      this.workers.set(id, startWorker(() => this.startWorkerOf(id), undefined, () => !this.session.extensions.getExtension(id)));
    }
    return ext;
  }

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

  /** What a load waits for: the session's proxy taken, or the session held (#468); null when nothing's being set. */
  ready(): Promise<void> | null {
    return proxies.takenOrHeld(this.session);
  }

  unload(id: string): void {
    this.workers.delete(id);
    this.loads.set(id, (this.loads.get(id) ?? 0) + 1);
    if (this.session.extensions.getExtension(id)) this.session.extensions.removeExtension(id);
  }

  get(id: string): Electron.Extension | null {
    return this.session.extensions.getExtension(id);
  }

  all(): Electron.Extension[] {
    return this.session.extensions.getAllExtensions();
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
   * Turn on declarativeNetRequest rulesets the manifest enables, as Chrome does at install. From a page of the extension's
   * (extension-page.ts), so it needs no service worker, and Chromium's answer is heard (#686): true once they're all on. One
   * refused is tried again until the deadline, by itself. Chromium keeps them on from then, through updates, Undo and launches.
   */
  async enableStaticRulesets(id: string, rulesetIds: readonly string[], { deadline, ifNone = false, on }: RulesetsAsk): Promise<boolean> {
    let left = [...rulesetIds];
    if (left.length === 0) return true;
    const over = this.loadOver(id);
    let said = '';
    const turnOn = async () => {
      let why: string;
      try {
        const refused = await this.pages.blank<Record<string, string>>(id, turnOnRulesets(left, ifNone));
        // Removed, or loaded again, as it answered: the next load's own asks for them.
        if (over()) return false;
        const went = left.filter((r) => !(r in refused));
        left = left.filter((r) => r in refused);
        if (went.length > 0) on(went);
        why = left.map((r) => `${r}: ${refused[r]}`).join('; ');
      } catch (error) {
        why = error instanceof Error ? error.message : String(error);
      }
      // Said once, however often it's tried.
      if (why && why !== said && !over()) console.warn(`Extension ${id}: its rulesets aren’t all on: ${(said = why)}`);
      return left.length === 0;
    };
    return await deliver(turnOn, deadline, over);
  }

  /** Quitting: no page of an extension's is left open for Electron's teardown. */
  closePages(): void {
    this.pages.close();
  }
}
