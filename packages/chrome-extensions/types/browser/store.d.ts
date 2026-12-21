import { EventEmitter } from 'node:events';
import { ContextMenuType } from './api/common';
import { ChromeExtensionImpl } from './impl';
import { ExtensionEvent } from './router';
export declare class ExtensionStore extends EventEmitter {
    impl: ChromeExtensionImpl;
    /** Tabs observed by the extensions system. */
    tabs: Set<Electron.WebContents>;
    /** Windows observed by the extensions system. */
    windows: Set<Electron.BaseWindow>;
    lastFocusedWindowId?: number;
    /**
     * Map of tabs to their parent window.
     *
     * It's not possible to access the parent of a BrowserView so we must manage
     * this ourselves.
     */
    tabToWindow: WeakMap<Electron.WebContents, Electron.BaseWindow>;
    /** Map of windows to their active tab. */
    private windowToActiveTab;
    tabDetailsCache: Map<number, Partial<chrome.tabs.Tab>>;
    windowDetailsCache: Map<number, Partial<chrome.windows.Window>>;
    urlOverrides: Record<string, string>;
    constructor(impl: ChromeExtensionImpl);
    getWindowById(windowId: number): Electron.BaseWindow | undefined;
    getLastFocusedWindow(): Electron.BaseWindow | null | undefined;
    getCurrentWindow(event?: ExtensionEvent): Electron.BaseWindow | Electron.BrowserWindow | null | undefined;
    addWindow(window: Electron.BaseWindow): void;
    createWindow(event: ExtensionEvent, details: chrome.windows.CreateData): Promise<Electron.BaseWindow>;
    /** Chord (#849): asks the app to close it, which its page may stop. It's forgotten once it has closed (`forgetWindow`). */
    removeWindow(window: Electron.BaseWindow): Promise<void>;
    /** Chord (#849, #858): it has closed. `windowId`: its own, which it can't say any more. */
    forgetWindow(window: Electron.BaseWindow, windowId: number): void;
    getTabById(tabId: number): Electron.WebContents | undefined;
    addTab(tab: Electron.WebContents, window: Electron.BaseWindow): void;
    removeTab(tab: Electron.WebContents): void;
    createTab(details: chrome.tabs.CreateProperties, event?: ExtensionEvent): Promise<Electron.WebContents>;
    getActiveTabFromWindow(win: Electron.BaseWindow): Electron.WebContents | undefined;
    getActiveTabFromWebContents(wc: Electron.WebContents): Electron.WebContents | undefined;
    getActiveTabOfCurrentWindow(event?: ExtensionEvent): Electron.WebContents | undefined;
    /** Chord (#745): which tab its window shows, as the app says. It never has the app show one: `showTab` does. */
    setActiveTab(tab: Electron.WebContents): void;
    /** Chord (#745): an extension asks for this tab to be shown. */
    showTab(tab: Electron.WebContents): void;
    buildMenuItems(extensionId: string, menuType: ContextMenuType): Electron.MenuItem[];
    /** Chord: whether the app answers `permissions.request` itself, and looks at what's asked for first (impl.ts). */
    get asksItself(): boolean;
    requestPermissions(extension: Electron.Extension, permissions: chrome.permissions.Permissions, asker: ExtensionEvent): Promise<boolean>;
}
