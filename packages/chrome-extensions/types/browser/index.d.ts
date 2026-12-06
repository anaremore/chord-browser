import { EventEmitter } from 'node:events';
import { ChromeExtensionImpl } from './impl';
import { License } from './license';
export interface ChromeExtensionOptions extends ChromeExtensionImpl {
    /**
     * License used to distribute electron-chrome-extensions.
     *
     * See LICENSE.md for more details.
     */
    license: License;
    /**
     * Session to add Chrome extension support in.
     * Defaults to `session.defaultSession`.
     */
    session?: Electron.Session;
    /**
     * Path to electron-chrome-extensions module files. Might be needed if
     * JavaScript bundlers like Webpack are used in your build process.
     *
     * @deprecated See "Packaging the preload script" in the readme.
     */
    modulePath?: string;
    /** Chord: where the bundled preload is (the app builds it). */
    preloadPath?: string;
}
/**
 * Provides an implementation of various Chrome extension APIs to a session.
 */
export declare class ElectronChromeExtensions extends EventEmitter {
    /** Retrieve an instance of this class associated with the given session. */
    static fromSession(session: Electron.Session): ElectronChromeExtensions | undefined;
    private ctx;
    private api;
    constructor(opts: ChromeExtensionOptions);
    private listenForExtensions;
    private prependPreload;
    private checkWebContentsArgument;
    /** Add webContents to be tracked as a tab. */
    addTab(tab: Electron.WebContents, window: Electron.BaseWindow): void;
    /** Chord: whether the extension has a native host open. */
    hasNativeHost(extensionId: string): boolean;
    /** Remove webContents from being tracked as a tab. */
    removeTab(tab: Electron.WebContents): void;
    /** Notify extension system that the active tab has changed. */
    selectTab(tab: Electron.WebContents): void;
    /**
     * Add webContents to be tracked as an extension host which will receive
     * extension events when a chrome-extension:// resource is loaded.
     *
     * This is usually reserved for extension background pages and popups, but
     * can also be used in other special cases.
     *
     * @deprecated Extension hosts are now tracked lazily when they send
     * extension IPCs to the main process.
     */
    addExtensionHost(host: Electron.WebContents): void;
    /**
     * Get collection of menu items managed by the `chrome.contextMenus` API.
     * @see https://developer.chrome.com/extensions/contextMenus
     */
    getContextMenuItems(webContents: Electron.WebContents, params: Electron.ContextMenuParams): Electron.MenuItem[];
    /**
     * Gets map of special pages to extension override URLs.
     *
     * @see https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/chrome_url_overrides
     */
    getURLOverrides(): Record<string, string>;
    /**
     * Dispatches the 'runtime.onInstalled' event to the given extension.
     * @param extensionId - The ID of the extension to dispatch the event to.
     * @param details - The details of the installation.
     */
    dispatchRuntimeInstalled(extensionId: string, details: chrome.runtime.InstalledDetails): Promise<boolean>;
    /**
     * Chord (#732): `load` takes an extension out and loads it again, as it's given more or has it taken back. What it set is kept through that. The
     * answer brings its open pages back, once its worker is there to answer them: those that can't be are left as they are, and are what it says.
     */
    loadAgain<T>(extensionId: string, load: () => Promise<T>): Promise<{
        loaded: T;
        bringBack: () => Promise<Electron.WebContents[]>;
    }>;
    /** Chord (#732): its own pages that are open, at the top of a tab, a popup or a window, each as the document it is now. */
    private openPages;
    private readonly documents;
    /** Chord (#732): which document is at the top there, counted from when it was first asked: Electron's frame stays the same one as its page is loaded again. */
    private documentOf;
    private asks;
    /** Chord (#732): true once a page has its APIs back, or is another document by now. */
    private bringBack;
    /** Chord (#732): tells an extension's pages and worker what it was given, or had taken back. */
    permissionsChanged(extensionId: string, how: 'onAdded' | 'onRemoved', permissions: {
        permissions: string[];
        origins: string[];
    }): void;
    /**
     * Chord: every extension action's state (title, badge, popup, per-tab
     * overrides) and the active tab, as the library's own toolbar reads it.
     * 'browser-action-updated' fires when any of it changes.
     */
    getActionState(): {
        activeTabId: number | undefined;
        actions: {
            color?: string;
            text?: string;
            title?: string;
            popup?: string;
            iconModified?: number;
            id: string;
            tabs: {
                [key: string]: any;
            };
        }[];
    };
    /** Chord: an action's icon for a tab at a size in pixels. */
    getActionIcon(extensionId: string, tabId: number | undefined, size: number): Electron.NativeImage | undefined;
    /**
     * Chord: click an action on a tab: opens its popup (through
     * `openActionPopup`) or sends `action.onClicked`.
     */
    activateAction(extensionId: string, tab: Electron.WebContents, anchorRect: {
        x: number;
        y: number;
        width: number;
        height: number;
    }): void;
    /** Chord: the extension's own items for its action button's context menu. */
    getActionMenuItems(extensionId: string): Electron.MenuItem[];
    /**
     * Add extensions to be visible as an extension action button.
     *
     * @deprecated Not needed in Electron >=12.
     */
    addExtension(extension: Electron.Extension): void;
    /**
     * Remove extensions from the list of visible extension action buttons.
     *
     * @deprecated Not needed in Electron >=12.
     */
    removeExtension(extension: Electron.Extension): void;
}
