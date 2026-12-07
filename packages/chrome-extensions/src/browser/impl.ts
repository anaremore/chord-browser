// Modified by Chord contributors, 2026-10-22: the openActionPopup hook; 2026-11-26: navigateTab, reloadTab and goTab; 2026-12-05: hiddenTab; 2026-12-06: requestPermissions hears who asked.
// See CHORD-CHANGES.md in this package.
import type { ExtensionEvent } from './router'

/** App-specific implementation details for extensions. */
export interface ChromeExtensionImpl {
  createTab?(
    details: chrome.tabs.CreateProperties,
  ): Promise<[Electron.WebContents, Electron.BaseWindow]>
  /** Chord (#745): an extension asks for a tab to be shown. Only then, never as the app adds or selects one. */
  selectTab?(tab: Electron.WebContents, window: Electron.BaseWindow): void
  removeTab?(tab: Electron.WebContents, window: Electron.BaseWindow): void

  /**
   * Chord: chrome.tabs.update({ url }), reload, goBack and goForward. When implemented, the library calls these
   * instead of moving the page itself, so the app can hold the load until the tab's session is ready.
   */
  navigateTab?(tab: Electron.WebContents, url: string): void
  reloadTab?(tab: Electron.WebContents, bypassCache: boolean): void
  goTab?(tab: Electron.WebContents, way: 'back' | 'forward'): void

  /**
   * Chord (#920): a page that's no tab to extensions (an agent's). No script of theirs is run in it by its ID: the call is
   * refused as for a tab that doesn't exist.
   */
  hiddenTab?(contents: Electron.WebContents): boolean

  /**
   * Populate additional details to a tab descriptor which gets passed back to
   * background pages and content scripts.
   */
  assignTabDetails?(details: chrome.tabs.Tab, tab: Electron.WebContents): void

  createWindow?(details: chrome.windows.CreateData): Promise<Electron.BaseWindow>
  removeWindow?(window: Electron.BaseWindow): void

  /**
   * Chord: `asker` is the page or worker that asked. When implemented, it's asked before the library looks at what's
   * asked for, so it can look for your click first, as Chrome does, and say what's wrong itself.
   */
  requestPermissions?(
    extension: Electron.Extension,
    permissions: chrome.permissions.Permissions,
    asker: ExtensionEvent,
  ): Promise<boolean>

  /**
   * Chord: show an extension action's popup. When implemented, the library
   * calls this instead of opening its own popup window. `anchorRect` is what
   * the caller passed (window-relative), when it knows one.
   */
  openActionPopup?(details: {
    extensionId: string
    tab: Electron.WebContents
    window: Electron.BaseWindow
    url: string
    anchorRect: { x: number; y: number; width: number; height: number }
  }): void
}
