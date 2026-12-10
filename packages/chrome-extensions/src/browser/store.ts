import { BrowserWindow, webContents } from 'electron'
import { EventEmitter } from 'node:events'
import { ContextMenuType } from './api/common'
import { ChromeExtensionImpl } from './impl'
import { ExtensionEvent } from './router'

export class ExtensionStore extends EventEmitter {
  /** Tabs observed by the extensions system. */
  tabs = new Set<Electron.WebContents>()

  /** Windows observed by the extensions system. */
  windows = new Set<Electron.BaseWindow>()

  lastFocusedWindowId?: number

  /**
   * Map of tabs to their parent window.
   *
   * It's not possible to access the parent of a BrowserView so we must manage
   * this ourselves.
   */
  tabToWindow = new WeakMap<Electron.WebContents, Electron.BaseWindow>()

  /** Map of windows to their active tab. */
  private windowToActiveTab = new WeakMap<Electron.BaseWindow, Electron.WebContents>()

  tabDetailsCache = new Map<number, Partial<chrome.tabs.Tab>>()
  windowDetailsCache = new Map<number, Partial<chrome.windows.Window>>()

  urlOverrides: Record<string, string> = {}

  constructor(public impl: ChromeExtensionImpl) {
    super()
  }

  getWindowById(windowId: number) {
    return Array.from(this.windows).find(
      (window) => !window.isDestroyed() && window.id === windowId,
    )
  }

  getLastFocusedWindow() {
    return this.lastFocusedWindowId ? this.getWindowById(this.lastFocusedWindowId) : null
  }

  getCurrentWindow(event?: ExtensionEvent) {
    if (event?.type === 'frame') {
      const sender = event.sender
      const tabWindow = this.tabToWindow.get(sender)
      if (tabWindow && this.windows.has(tabWindow) && !tabWindow.isDestroyed()) {
        return tabWindow
      }
      const browserWindow = BrowserWindow.fromWebContents(sender)
      if (browserWindow && this.windows.has(browserWindow) && !browserWindow.isDestroyed()) {
        return browserWindow
      }
      const hasSender = (view: Electron.View | undefined): boolean => {
        if (!view) return false
        if ((view as Electron.WebContentsView).webContents === sender) return true
        return Array.isArray(view.children) && view.children.some(hasSender)
      }
      for (const win of this.windows) {
        if (!win.isDestroyed() && hasSender(win.contentView)) return win
      }
    }
    return this.getLastFocusedWindow()
  }

  addWindow(window: Electron.BaseWindow) {
    // Chord (#858): one that has closed has said so already, and nothing would take it out again.
    if (this.windows.has(window) || window.isDestroyed()) return

    this.windows.add(window)

    if (typeof this.lastFocusedWindowId !== 'number') {
      this.lastFocusedWindowId = window.id
    }

    this.emit('window-added', window)
  }

  async createWindow(event: ExtensionEvent, details: chrome.windows.CreateData) {
    if (typeof this.impl.createWindow !== 'function') {
      throw new Error('createWindow is not implemented')
    }

    const win = await this.impl.createWindow(details)
    if (win.isDestroyed()) throw new Error('The window has closed')

    this.addWindow(win)

    return win
  }

  /** Chord (#849): asks the app to close it, which its page may stop. It's forgotten once it has closed (`forgetWindow`). */
  async removeWindow(window: Electron.BaseWindow) {
    if (!this.windows.has(window)) return

    if (typeof this.impl.removeWindow === 'function') {
      await this.impl.removeWindow(window)
    } else {
      window.destroy()
    }
  }

  /** Chord (#849, #858): it has closed. `windowId`: its own, which it can't say any more. */
  forgetWindow(window: Electron.BaseWindow, windowId: number) {
    this.windows.delete(window)
    if (this.lastFocusedWindowId === windowId) this.lastFocusedWindowId = undefined
  }

  getTabById(tabId: number) {
    return Array.from(this.tabs).find((tab) => !tab.isDestroyed() && tab.id === tabId)
  }

  addTab(tab: Electron.WebContents, window: Electron.BaseWindow) {
    if (this.tabs.has(tab)) return

    this.tabs.add(tab)
    this.tabToWindow.set(tab, window)
    this.addWindow(window)

    this.emit('tab-added', tab)
  }

  removeTab(tab: Electron.WebContents) {
    if (!this.tabs.has(tab)) return

    const tabId = tab.id
    const win = this.tabToWindow.get(tab)!

    this.tabs.delete(tab)
    this.tabToWindow.delete(tab)

    // TODO: clear active tab

    // Clear window if it has no remaining tabs
    const windowHasTabs = Array.from(this.tabs).find((tab) => this.tabToWindow.get(tab) === win)
    if (!windowHasTabs) {
      this.windows.delete(win)
    }

    if (typeof this.impl.removeTab === 'function') {
      this.impl.removeTab(tab, win)
    }

    this.emit('tab-removed', tabId)
  }

  async createTab(details: chrome.tabs.CreateProperties, event?: ExtensionEvent) {
    if (typeof this.impl.createTab !== 'function') {
      throw new Error('createTab is not implemented')
    }

    // Fallback to current window
    if (!details.windowId || details.windowId === -2) {
      details.windowId = this.getCurrentWindow(event)?.id ?? this.lastFocusedWindowId
    }

    const result = await this.impl.createTab(details)

    if (!Array.isArray(result)) {
      throw new Error('createTab must return an array of [tab, window]')
    }

    const [tab, window] = result

    if (typeof tab !== 'object' || !webContents.fromId(tab.id)) {
      throw new Error('createTab must return a WebContents')
    } else if (typeof window !== 'object') {
      throw new Error('createTab must return a BrowserWindow')
    }

    this.addTab(tab, window)

    return tab
  }

  getActiveTabFromWindow(win: Electron.BaseWindow) {
    const activeTab = win && !win.isDestroyed() && this.windowToActiveTab.get(win)
    return (activeTab && !activeTab.isDestroyed() && activeTab) || undefined
  }

  getActiveTabFromWebContents(wc: Electron.WebContents): Electron.WebContents | undefined {
    const win = this.tabToWindow.get(wc) || BrowserWindow.fromWebContents(wc)
    const activeTab = win ? this.getActiveTabFromWindow(win) : undefined
    return activeTab
  }

  getActiveTabOfCurrentWindow(event?: ExtensionEvent) {
    const win = this.getCurrentWindow(event)
    return win ? this.getActiveTabFromWindow(win) : undefined
  }

  /** Chord (#745): which tab its window shows, as the app says. It never has the app show one: `showTab` does. */
  setActiveTab(tab: Electron.WebContents) {
    const win = this.tabToWindow.get(tab)
    if (!win) {
      throw new Error('Active tab has no parent window')
    }

    const prevActiveTab = this.getActiveTabFromWebContents(tab)

    this.windowToActiveTab.set(win, tab)

    if (tab.id !== prevActiveTab?.id) {
      this.emit('active-tab-changed', tab, win)
    }
  }

  /** Chord (#745): an extension asks for this tab to be shown. */
  showTab(tab: Electron.WebContents) {
    const win = this.tabToWindow.get(tab)
    if (win && typeof this.impl.selectTab === 'function') this.impl.selectTab(tab, win)
  }

  buildMenuItems(extensionId: string, menuType: ContextMenuType): Electron.MenuItem[] {
    // This function is overwritten by ContextMenusAPI
    return []
  }

  /** Chord: whether the app answers `permissions.request` itself, and looks at what's asked for first (impl.ts). */
  get asksItself(): boolean {
    return typeof this.impl.requestPermissions === 'function'
  }

  async requestPermissions(
    extension: Electron.Extension,
    permissions: chrome.permissions.Permissions,
    asker: ExtensionEvent,
  ) {
    if (typeof this.impl.requestPermissions !== 'function') {
      // Default to allowed.
      return true
    }
    const result: unknown = await this.impl.requestPermissions(extension, permissions, asker)
    return typeof result === 'boolean' ? result : false
  }
}
