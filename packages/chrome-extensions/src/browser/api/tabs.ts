// Modified by Chord contributors, 2026-12-05: tabs.scriptable (#920). 2026-12-03: a new tab isn't taken for the one shown. 2026-11-26: update, reload, goBack and goForward go through the app's
// navigateTab, reloadTab and goTab when it has them. See CHORD-CHANGES.md in this package.
import { webContents } from 'electron'
import { ExtensionContext } from '../context'
import { ExtensionEvent } from '../router'
import {
  getAllWindows,
  matchesPattern,
  matchesTitlePattern,
  TabContents,
  validateExtensionUrl,
} from './common'
import { WindowsAPI } from './windows'
import { siteAddress } from './site-access'
import { changeFor, TabIcons } from './tab-access'
import debug from 'debug'

const d = debug('electron-chrome-extensions:tabs')

export class TabsAPI {
  static TAB_ID_NONE = -1
  static WINDOW_ID_NONE = -1
  static WINDOW_ID_CURRENT = -2

  private icons = new TabIcons()

  constructor(private ctx: ExtensionContext) {
    const handle = this.ctx.router.apiHandler()
    this.ctx.router.apiEvents()(['tabs.onCreated', 'tabs.onUpdated'], { permission: 'none', tabs: true })
    this.ctx.router.apiEvents()(['tabs.onRemoved', 'tabs.onActivated'], { permission: 'none' })
    handle('tabs.get', this.get.bind(this), { permission: 'none', tabs: true })
    handle('tabs.getAllInWindow', this.getAllInWindow.bind(this), { permission: 'none', tabs: true })
    handle('tabs.getCurrent', this.getCurrent.bind(this), { permission: 'none', tabs: true })
    handle('tabs.create', this.create.bind(this), { permission: 'none', tabs: true })
    handle('tabs.insertCSS', this.insertCSS.bind(this), { permission: 'none' })
    handle('tabs.query', this.query.bind(this), { permission: 'none', tabs: true })
    handle('tabs.reload', this.reload.bind(this), { permission: 'none' })
    handle('tabs.update', this.update.bind(this), { permission: 'none', tabs: true })
    handle('tabs.remove', this.remove.bind(this), { permission: 'none' })
    handle('tabs.goForward', this.goForward.bind(this), { permission: 'none' })
    handle('tabs.goBack', this.goBack.bind(this), { permission: 'none' })
    // Chord (#920): asked by the extension's own world before Electron's scripting runs, which finds any page by its ID.
    handle('tabs.scriptable', this.scriptable.bind(this), { permission: 'none' })

    this.ctx.store.on('tab-added', this.observeTab.bind(this))
  }

  private observeTab(tab: TabContents) {
    const tabId = tab.id

    const updateEvents = [
      'page-title-updated', // title
      'did-start-loading', // status
      'did-stop-loading', // status
      'media-started-playing', // audible
      'media-paused', // audible
      'did-start-navigation', // url
      'did-redirect-navigation', // url
      'did-navigate', // url
      'did-navigate-in-page', // url

      // Listen for 'tab-updated' to handle all other cases which don't have
      // an official Electron API such as discarded tabs. App developers can
      // emit this event to trigger chrome.tabs.onUpdated if a property has
      // changed.
      'tab-updated',
    ]

    const updateHandler = () => {
      this.onUpdated(tabId)
    }

    updateEvents.forEach((eventName) => {
      tab.on(eventName as any, updateHandler)
    })

    const faviconHandler = (event: Electron.Event, favicons: string[]) => {
      this.icons.set(tab, favicons[0])
      this.onUpdated(tabId)
    }
    tab.on('page-favicon-updated', faviconHandler)

    tab.once('destroyed', () => {
      updateEvents.forEach((eventName) => {
        tab.off(eventName as any, updateHandler)
      })
      tab.off('page-favicon-updated', faviconHandler)

      this.ctx.store.removeTab(tab)
      this.onRemoved(tabId)
    })

    // Chord (#745): a new tab isn't the one shown until the app says so (`selectTab`).
    this.onCreated(tabId)

    d(`Observing tab[${tabId}][${tab.getType()}] ${tab.getURL()}`)
  }

  private createTabDetails(tab: TabContents) {
    const tabId = tab.id
    const activeTab = this.ctx.store.getActiveTabFromWebContents(tab)
    let win = this.ctx.store.tabToWindow.get(tab)
    if (win?.isDestroyed()) win = undefined
    const [width = 0, height = 0] = win ? win.getSize() : []

    const isActive = activeTab?.id === tabId
    const details: chrome.tabs.Tab = {
      active: isActive,
      audible: tab.isCurrentlyAudible(),
      autoDiscardable: true,
      discarded: false,
      favIconUrl: this.icons.of(tab, tab.getURL()) || undefined,
      frozen: false,
      height,
      // TODO: handle highlighted
      highlighted: isActive,
      id: tabId,
      incognito: false,
      index: -1, // TODO
      groupId: -1, // TODO(mv3): implement?
      lastAccessed: 0, // TODO
      mutedInfo: { muted: tab.audioMuted },
      pinned: false,
      selected: true,
      status: tab.isLoading() ? 'loading' : 'complete',
      title: tab.getTitle(),
      url: tab.getURL(),
      width,
      windowId: win ? win.id : -1,
    }

    if (typeof this.ctx.store.impl.assignTabDetails === 'function') {
      this.ctx.store.impl.assignTabDetails(details, tab)
    }

    this.ctx.store.tabDetailsCache.set(tab.id, details)
    return details
  }

  /** Chord: every extension's, whole. What goes to one goes through `seenBy`. */
  private getTabDetails(tab: TabContents) {
    if (this.ctx.store.tabDetailsCache.has(tab.id)) {
      return this.ctx.store.tabDetailsCache.get(tab.id)
    }
    const details = this.createTabDetails(tab)
    return details
  }

  private seenBy(event: ExtensionEvent, tab: TabContents) {
    return this.ctx.permissions.tabFor(event.extension.id, this.getTabDetails(tab)!)
  }

  /**
   * Chord (#920, #921 r3): true only for a page there is now that's not hidden from extensions. Anything else (an agent's
   * page, no page at all, not a whole number) is a no, which the extension's world answers as Electron does for a tab
   * that doesn't exist.
   */
  private scriptable(_event: ExtensionEvent, tabId: unknown): boolean {
    if (!Number.isInteger(tabId)) return false
    const contents = webContents.fromId(tabId as number)
    return Boolean(contents && !contents.isDestroyed() && !this.ctx.store.impl.hiddenTab?.(contents))
  }

  private get(event: ExtensionEvent, tabId: number) {
    const tab = this.ctx.store.getTabById(tabId)
    if (!tab) return { id: TabsAPI.TAB_ID_NONE }
    return this.seenBy(event, tab)
  }

  private getAllInWindow(event: ExtensionEvent, windowId: number = TabsAPI.WINDOW_ID_CURRENT) {
    if (windowId === TabsAPI.WINDOW_ID_CURRENT) {
      windowId = this.ctx.store.getCurrentWindow(event)?.id ?? TabsAPI.WINDOW_ID_NONE
    }

    const tabs = Array.from(this.ctx.store.tabs).filter((tab) => {
      if (tab.isDestroyed()) return false

      const browserWindow = this.ctx.store.tabToWindow.get(tab)
      if (!browserWindow || browserWindow.isDestroyed()) return

      return browserWindow.id === windowId
    })

    return tabs.map((tab) => this.seenBy(event, tab))
  }

  private getCurrent(event: ExtensionEvent) {
    if (event.type !== 'frame') return undefined

    const tab = this.ctx.store.tabs.has(event.sender) ? event.sender : undefined
    return tab ? this.seenBy(event, tab) : undefined
  }

  private async create(event: ExtensionEvent, details: chrome.tabs.CreateProperties = {}) {
    const url = details.url ? validateExtensionUrl(details.url, event.extension) : undefined
    const tab = await this.ctx.store.createTab({ ...details, url }, event)
    const tabDetails = this.seenBy(event, tab)
    if (details.active) {
      queueMicrotask(() => this.onActivated(tab.id))
    }
    return tabDetails
  }

  private insertCSS(event: ExtensionEvent, tabId: number, details: { code?: string }) {
    const tab = this.ctx.store.getTabById(tabId)
    if (!tab) return

    // Chord: only a site it can reach, as Chrome.
    if (!this.ctx.permissions.canReach(event.extension.id, siteAddress(tab.getURL()))) {
      throw new Error('Cannot access contents of the page. Extension manifest must request permission to access the respective host.')
    }

    // TODO: move to webFrame in renderer?
    if (details.code) {
      tab.insertCSS(details.code)
    }
  }

  private query(event: ExtensionEvent, info: chrome.tabs.QueryInfo = {}) {
    const isSet = (value: any) => typeof value !== 'undefined'
    const currentWindowId = this.ctx.store.getCurrentWindow(event)?.id
    const lastFocusedWindowId = this.ctx.store.getLastFocusedWindow()?.id

    const filteredTabs = Array.from(this.ctx.store.tabs)
      // Chord: as it may see them, so an address or a title it asks for finds only those.
      .map((tab) => this.seenBy(event, tab))
      .filter((tab) => {
        if (!tab) return false
        if (isSet(info.active) && info.active !== tab.active) return false
        if (isSet(info.pinned) && info.pinned !== tab.pinned) return false
        if (isSet(info.audible) && info.audible !== tab.audible) return false
        if (isSet(info.muted) && info.muted !== tab.mutedInfo?.muted) return false
        if (isSet(info.highlighted) && info.highlighted !== tab.highlighted) return false
        if (isSet(info.discarded) && info.discarded !== tab.discarded) return false
        if (isSet(info.autoDiscardable) && info.autoDiscardable !== tab.autoDiscardable)
          return false
        if (isSet(info.currentWindow) && info.currentWindow !== (currentWindowId !== undefined && tab.windowId === currentWindowId))
          return false
        if (isSet(info.lastFocusedWindow) && info.lastFocusedWindow !== (lastFocusedWindowId !== undefined && tab.windowId === lastFocusedWindowId))
          return false
        if (isSet(info.frozen) && info.frozen !== tab.frozen) return false
        if (isSet(info.groupId) && info.groupId !== tab.groupId) return false
        if (isSet(info.status) && info.status !== tab.status) return false
        if (typeof info.title === 'string') {
          if (typeof tab.title !== 'string' || !matchesTitlePattern(info.title, tab.title)) return false
        }
        if (isSet(info.url)) {
          const patterns = Array.isArray(info.url) ? info.url : [info.url!]
          if (typeof tab.url !== 'string' || !patterns.some((pattern) => matchesPattern(pattern, tab.url!))) return false
        }
        if (isSet(info.windowId)) {
          if (info.windowId === TabsAPI.WINDOW_ID_CURRENT) {
            if (currentWindowId === undefined || currentWindowId !== tab.windowId) return false
          } else if (info.windowId !== tab.windowId) {
            return false
          }
        }
        if (isSet(info.index) && info.index !== tab.index) return false
        return true
      })
    return filteredTabs
  }

  private reload(event: ExtensionEvent, arg1?: unknown, arg2?: unknown) {
    const tabId: number | undefined = typeof arg1 === 'number' ? arg1 : undefined
    const reloadProperties: chrome.tabs.ReloadProperties | null =
      typeof arg1 === 'object' ? arg1 : typeof arg2 === 'object' ? arg2 : {}

    const tab = tabId
      ? this.ctx.store.getTabById(tabId)
      : this.ctx.store.getActiveTabOfCurrentWindow(event)
    if (!tab) return

    const impl = this.ctx.store.impl
    if (impl.reloadTab) {
      impl.reloadTab(tab, Boolean(reloadProperties?.bypassCache))
    } else if (reloadProperties?.bypassCache) {
      tab.reloadIgnoringCache()
    } else {
      tab.reload()
    }
  }

  private async update(event: ExtensionEvent, arg1?: unknown, arg2?: unknown) {
    let tabId = typeof arg1 === 'number' ? arg1 : undefined
    const updateProperties: chrome.tabs.UpdateProperties =
      (typeof arg1 === 'object' ? (arg1 as any) : (arg2 as any)) || {}

    const tab = tabId
      ? this.ctx.store.getTabById(tabId)
      : this.ctx.store.getActiveTabOfCurrentWindow(event)
    if (!tab) return

    tabId = tab.id

    const props = updateProperties

    const url = props.url ? validateExtensionUrl(props.url, event.extension) : undefined
    if (url) {
      const impl = this.ctx.store.impl
      if (impl.navigateTab) impl.navigateTab(tab, url)
      else await tab.loadURL(url)
    }

    if (typeof props.muted === 'boolean') tab.setAudioMuted(props.muted)

    if (props.active) {
      this.ctx.store.showTab(tab)
      this.onActivated(tabId)
    }

    this.onUpdated(tabId)

    this.createTabDetails(tab)
    return this.seenBy(event, tab)
  }

  private remove(event: ExtensionEvent, id: number | number[]) {
    const ids = Array.isArray(id) ? id : [id]

    ids.forEach((tabId) => {
      const tab = this.ctx.store.getTabById(tabId)
      // Chord: one that isn't there is no news to anyone.
      if (!tab) return
      this.ctx.store.removeTab(tab)
      this.onRemoved(tabId)
    })
  }

  private goForward(event: ExtensionEvent, arg1?: unknown) {
    const tabId = typeof arg1 === 'number' ? arg1 : undefined
    const tab = tabId
      ? this.ctx.store.getTabById(tabId)
      : this.ctx.store.getActiveTabOfCurrentWindow(event)
    if (!tab) return
    if (this.ctx.store.impl.goTab) this.ctx.store.impl.goTab(tab, 'forward')
    else tab.navigationHistory.goForward()
  }

  private goBack(event: ExtensionEvent, arg1?: unknown) {
    const tabId = typeof arg1 === 'number' ? arg1 : undefined
    const tab = tabId
      ? this.ctx.store.getTabById(tabId)
      : this.ctx.store.getActiveTabOfCurrentWindow(event)
    if (!tab) return
    if (this.ctx.store.impl.goTab) this.ctx.store.impl.goTab(tab, 'back')
    else tab.navigationHistory.goBack()
  }

  onCreated(tabId: number) {
    const tab = this.ctx.store.getTabById(tabId)
    if (!tab) return
    const tabDetails = this.getTabDetails(tab)!
    this.ctx.router.sendToEach('tabs.onCreated', (id) => [this.ctx.permissions.tabFor(id, tabDetails)])
  }

  onUpdated(tabId: number) {
    const tab = this.ctx.store.getTabById(tabId)
    if (!tab) return

    let prevDetails
    if (this.ctx.store.tabDetailsCache.has(tab.id)) {
      prevDetails = this.ctx.store.tabDetailsCache.get(tab.id)
    }
    if (!prevDetails) return

    const details = this.createTabDetails(tab)

    const compareProps: (keyof chrome.tabs.Tab)[] = [
      'audible',
      'autoDiscardable',
      'discarded',
      'favIconUrl',
      'frozen',
      'groupId',
      'pinned',
      'status',
      'title',
      'url',
    ]

    const changed = compareProps.filter((prop) => details[prop] !== prevDetails[prop])
    if (details.mutedInfo?.muted !== prevDetails.mutedInfo?.muted) changed.push('mutedInfo')
    if (changed.length === 0) return

    // Chord: each hears what it may see, and one with nothing left to hear isn't told. A new address is always said with
    // `status`, as Chrome does: extensions wait for the two together.
    this.ctx.router.sendToEach('tabs.onUpdated', (id) => {
      const seen = this.ctx.permissions.tabFor(id, details)
      const moved = seen.url !== undefined && changed.includes('url')
      const changeInfo = changeFor(moved ? ['status', ...changed] : changed, seen)
      return changeInfo && [tab.id, changeInfo, seen]
    })
  }

  onRemoved(tabId: number) {
    const details = this.ctx.store.tabDetailsCache.has(tabId)
      ? this.ctx.store.tabDetailsCache.get(tabId)
      : null
    this.ctx.store.tabDetailsCache.delete(tabId)

    const windowId = details ? details.windowId : WindowsAPI.WINDOW_ID_NONE
    const win =
      typeof windowId !== 'undefined' && windowId > -1
        ? getAllWindows().find((win) => win.id === windowId)
        : null

    this.ctx.router.broadcastEvent('tabs.onRemoved', tabId, {
      windowId,
      isWindowClosing: win ? win.isDestroyed() : false,
    })
  }

  onActivated(tabId: number) {
    const tab = this.ctx.store.getTabById(tabId)
    if (!tab) return

    const activeTab = this.ctx.store.getActiveTabFromWebContents(tab)
    const activeChanged = activeTab?.id !== tabId
    if (!activeChanged) return

    const win = this.ctx.store.tabToWindow.get(tab)

    this.ctx.store.setActiveTab(tab)

    // invalidate cache for this window since 'active' has changed
    this.ctx.store.tabDetailsCache.forEach((tabInfo, cacheTabId) => {
      const cachedTab = this.ctx.store.getTabById(cacheTabId)
      const cacheWindowId = (cachedTab && this.ctx.store.tabToWindow.get(cachedTab)?.id) ?? tabInfo.windowId
      if (cacheWindowId !== win?.id) return
      tabInfo.active = tabId === cacheTabId
      tabInfo.highlighted = tabInfo.active
    })

    this.ctx.router.broadcastEvent('tabs.onActivated', {
      tabId,
      windowId: win?.id,
    })
  }
}
