/**
 * The extension layer for one profile (ARCHITECTURE.md §12). This is the seam:
 * the rest of Chord talks to an ExtensionHost, never to the library behind it.
 * Today that's the vendored GPL-3.0 electron-chrome-extensions fork
 * (packages/chrome-extensions, decision D1); a different implementation only
 * has to replace this file.
 */
import { ElectronChromeExtensions } from '@chord/chrome-extensions';
import type { BaseWindow, ContextMenuParams, MenuItem, Session, WebContents } from 'electron';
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

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * An extension's worker started (`start`, its scope's `startWorkerForScope`), tried again with backoff until it starts or
 * `deadline`: right after `loadExtension` its registration may not be there yet, and the start fails (#528: on macOS
 * every first try failed, and a worker that didn't come up by itself stayed down). True once started.
 */
export async function startWorker(start: () => Promise<unknown>, deadline = Date.now() + WORKER_WAIT_MS): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    const started = await within(
      start().then(
        () => true,
        () => false,
      ),
      remaining,
    );
    if (started) return true;
    if (started === undefined) return false;
    await sleep(Math.min(250 * 2 ** attempt, 2000));
  }
}

/**
 * Send something to an extension's worker until it's delivered. A worker that
 * is still starting can't be sent to, so failures retry with backoff, asking it
 * to start (`start`) between tries: a worker that doesn't start by itself is
 * never just waited for (#528). One that never listens gives up at the
 * deadline. True once delivered.
 */
export async function deliver(send: () => Promise<boolean>, start?: () => Promise<unknown>, deadline = Date.now() + WORKER_WAIT_MS): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    const delivered = await within(send(), remaining);
    if (delivered === true) return true;
    if (delivered === undefined) return false;
    await sleep(Math.min(250 * 2 ** attempt, 2000));
    if (start) await within(start().catch(() => undefined), Math.max(0, Math.min(2000, deadline - Date.now())));
  }
}

const probed = new WeakSet<object>();

export class ExtensionHost {
  private readonly lib: ElectronChromeExtensions;

  constructor(
    readonly profileId: string,
    readonly session: Session,
    preloadPath: string,
    callbacks: HostCallbacks,
  ) {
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
    if ((ext.manifest as { background?: { service_worker?: string } } | undefined)?.background?.service_worker) this.workers.set(ext.id, startWorker(() => this.startWorkerOf(ext.id)));
    return ext;
  }

  /** Each loaded extension's worker start: true once it started (its last load's). */
  private readonly workers = new Map<string, Promise<boolean>>();

  private startWorkerOf(id: string): Promise<unknown> {
    // PROBE #528 (not for merge): each start's outcome, and the session's service-worker events for the scope.
    const t0 = Date.now();
    const scope = `chrome-extension://${id}/`;
    if (!probed.has(this.session)) {
      probed.add(this.session);
      const sw = this.session.serviceWorkers as unknown as NodeJS.EventEmitter & { getAllRunning(): Record<number, { scope: string }> };
      sw.on('registration-completed', (_e: unknown, d: { scope: string }) => console.error(`[probe528] registration-completed ${d.scope} at ${Date.now() % 100000}`));
      sw.on('running-status-changed', (d: { versionId: number; runningStatus: string }) => console.error(`[probe528] running-status ${d.versionId} ${d.runningStatus} at ${Date.now() % 100000}`));
    }
    return this.session.serviceWorkers.startWorkerForScope(scope).then(
      (v) => (console.error(`[probe528] start ok ${scope} in ${Date.now() - t0} ms at ${Date.now() % 100000}`), v),
      (e: unknown) => {
        const running = Object.values((this.session.serviceWorkers as unknown as { getAllRunning(): Record<number, { scope: string }> }).getAllRunning()).map((w) => w.scope);
        console.error(`[probe528] start failed ${scope} in ${Date.now() - t0} ms at ${Date.now() % 100000}: ${String(e)}; running: ${JSON.stringify(running)}`);
        throw e;
      },
    );
  }

  /** Whether an extension's worker has started since its load: one that ran and didn't hear `onInstalled` doesn't listen for it. */
  async workerRan(id: string): Promise<boolean> {
    return (await this.workers.get(id)) ?? false;
  }

  /** What a load waits for: the session's proxy taken, or the session held (#468); null when nothing's being set. */
  ready(): Promise<void> | null {
    return proxies.takenOrHeld(this.session);
  }

  unload(id: string): void {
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
    return await deliver(() => this.lib.dispatchRuntimeInstalled(id, details as chrome.runtime.InstalledDetails), () => this.startWorkerOf(id), deadline);
  }

  /** Turn on the declarativeNetRequest rulesets the manifest enables, as Chrome does at install. */
  async enableStaticRulesets(id: string, rulesetIds: string[], deadline?: number): Promise<boolean> {
    if (rulesetIds.length === 0) return true;
    return await deliver(() => this.lib.enableStaticRulesets(id, rulesetIds), () => this.startWorkerOf(id), deadline);
  }
}
