import { ExtensionContext } from '../context'
import { ExtensionEvent } from '../router'
import { validateExtensionUrl } from './common'
import debug from 'debug'

const d = debug('electron-chrome-extensions:windows')

const getWindowState = (win: Electron.BaseWindow): chrome.windows.Window['state'] => {
  if (win.isMaximized()) return 'maximized'
  if (win.isMinimized()) return 'minimized'
  if (win.isFullScreen()) return 'fullscreen'
  return 'normal'
}

export class WindowsAPI {
  static WINDOW_ID_NONE = -1
  static WINDOW_ID_CURRENT = -2

  constructor(private ctx: ExtensionContext) {
    const handle = this.ctx.router.apiHandler()
    this.ctx.router.apiEvents()(['windows.onCreated', 'windows.onRemoved', 'windows.onFocusChanged', 'windows.onBoundsChanged'], { permission: 'none' })
    handle('windows.get', this.get.bind(this), { permission: 'none', tabs: true })
    handle('windows.getCurrent', this.getCurrent.bind(this), { permission: 'none', tabs: true })
    handle('windows.getLastFocused', this.getLastFocused.bind(this), { permission: 'none', tabs: true })
    handle('windows.getAll', this.getAll.bind(this), { permission: 'none', tabs: true })
    handle('windows.create', this.create.bind(this), { permission: 'none', tabs: true })
    handle('windows.update', this.update.bind(this), { permission: 'none' })
    handle('windows.remove', this.remove.bind(this), { permission: 'none' })

    this.ctx.store.on('window-added', this.observeWindow.bind(this))
  }

  /** Chord (#858): the store forgets a window with no tabs, and has it again with the next one. It's the same one, watched already. */
  private watched = new WeakSet<Electron.BaseWindow>()

  private observeWindow(window: Electron.BrowserWindow) {
    if (this.watched.has(window)) return
    this.watched.add(window)

    const windowId = window.id

    window.on('focus', () => {
      this.onFocusChanged(windowId)
    })

    window.on('resized', () => {
      this.onBoundsChanged(windowId)
    })

    window.once('closed', () => {
      this.ctx.store.windowDetailsCache.delete(windowId)
      this.ctx.store.forgetWindow(window, windowId)
      this.onRemoved(windowId)
    })

    this.onCreated(windowId)

    d(`Observing window[${windowId}]`)
  }

  /** Chord: a window's tabs, each as an extension may see it. */
  private tabsFor(extensionId: string, win: Electron.BaseWindow) {
    return Array.from(this.ctx.store.tabs)
      .filter((tab) => {
        const ownerWindow = this.ctx.store.tabToWindow.get(tab)
        return ownerWindow?.isDestroyed() ? false : ownerWindow?.id === win.id
      })
      .flatMap((tab) => {
        const details = this.ctx.store.tabDetailsCache.get(tab.id)
        return details ? [this.ctx.permissions.tabFor(extensionId, details)] : []
      })
  }

  private createWindowDetails(win: Electron.BaseWindow) {
    const details: Partial<chrome.windows.Window> = {
      id: win.id,
      focused: win.isFocused(),
      top: win.getPosition()[1],
      left: win.getPosition()[0],
      width: win.getSize()[0],
      height: win.getSize()[1],
      incognito: !this.ctx.session.isPersistent(),
      type: 'normal', // TODO
      state: getWindowState(win),
      alwaysOnTop: win.isAlwaysOnTop(),
      sessionId: 'default', // TODO
    }

    this.ctx.store.windowDetailsCache.set(win.id, details)
    return details
  }

  private getWindowDetails(win: Electron.BaseWindow) {
    if (this.ctx.store.windowDetailsCache.has(win.id)) {
      return this.ctx.store.windowDetailsCache.get(win.id)
    }
    const details = this.createWindowDetails(win)
    return details
  }

  /** Chord: a window as an extension asked for it: its tabs only with `populate`, as in Chrome. */
  private windowFor(event: ExtensionEvent, win: Electron.BaseWindow, options?: chrome.windows.QueryOptions) {
    const details = this.getWindowDetails(win)
    return options?.populate === true ? { ...details, tabs: this.tabsFor(event.extension.id, win) } : details
  }

  private getWindowFromId(id: number, event?: ExtensionEvent) {
    if (id === WindowsAPI.WINDOW_ID_CURRENT) {
      return this.ctx.store.getCurrentWindow(event)
    } else {
      return this.ctx.store.getWindowById(id)
    }
  }

  private get(event: ExtensionEvent, windowId: number, options?: chrome.windows.QueryOptions) {
    const win = this.getWindowFromId(windowId, event)
    if (!win) return { id: WindowsAPI.WINDOW_ID_NONE }
    return this.windowFor(event, win, options)
  }

  private getCurrent(event: ExtensionEvent, options?: chrome.windows.QueryOptions) {
    const win = this.ctx.store.getCurrentWindow(event)
    return win ? this.windowFor(event, win, options) : null
  }

  private getLastFocused(event: ExtensionEvent, options?: chrome.windows.QueryOptions) {
    const win = this.ctx.store.getLastFocusedWindow()
    return win ? this.windowFor(event, win, options) : null
  }

  private getAll(event: ExtensionEvent, options?: chrome.windows.QueryOptions) {
    return Array.from(this.ctx.store.windows)
      .filter((win) => !win.isDestroyed())
      .map((win) => this.windowFor(event, win, options))
  }

  private async create(event: ExtensionEvent, details: chrome.windows.CreateData) {
    if (details.url) {
      const urls = Array.isArray(details.url) ? details.url : [details.url]
      const resolved = urls.map((u) => validateExtensionUrl(u, event.extension))
      details = { ...details, url: Array.isArray(details.url) ? resolved : resolved[0] }
    }
    const win = await this.ctx.store.createWindow(event, details)
    return this.windowFor(event, win, { populate: true })
  }

  private async update(
    event: ExtensionEvent,
    windowId: number,
    updateProperties: chrome.windows.UpdateInfo = {},
  ) {
    const win = this.getWindowFromId(windowId, event)
    if (!win || win.isDestroyed()) return

    const props = updateProperties

    if (props.state) {
      switch (props.state) {
        case 'maximized':
          if (win.isFullScreen()) win.setFullScreen?.(false)
          win.maximize?.()
          break
        case 'minimized':
          if (win.isFullScreen()) win.setFullScreen?.(false)
          win.minimize?.()
          break
        case 'fullscreen':
          if (win.isMinimized()) win.restore?.()
          win.setFullScreen?.(true)
          break
        case 'normal': {
          if (win.isFullScreen()) win.setFullScreen?.(false)
          if (win.isMinimized() || win.isMaximized()) {
            win.restore?.()
          }
          break
        }
      }
    }

    if (typeof props.drawAttention === 'boolean') {
      win.flashFrame?.(props.drawAttention)
    }

    if (typeof props.focused === 'boolean') {
      if (props.focused) {
        if (props.state !== 'minimized') {
          if (win.isMinimized()) win.restore?.()
          win.show?.()
          win.focus?.()
          if (win.isFocused()) this.onFocusChanged(win.id)
        }
      } else {
        win.blur?.()
      }
    }

    return this.createWindowDetails(win)
  }

  private async remove(event: ExtensionEvent, windowId: number = WindowsAPI.WINDOW_ID_CURRENT) {
    const win = this.getWindowFromId(windowId, event)
    if (!win) return
    // Chord (#849): `onRemoved` is said as it closes, if it does.
    await this.ctx.store.removeWindow(win)
  }

  onCreated(windowId: number) {
    const window = this.ctx.store.getWindowById(windowId)
    if (!window) return
    const windowDetails = this.getWindowDetails(window)
    this.ctx.router.broadcastEvent('windows.onCreated', windowDetails)
  }

  onRemoved(windowId: number) {
    this.ctx.router.broadcastEvent('windows.onRemoved', windowId)
  }

  onFocusChanged(windowId: number) {
    if (this.ctx.store.lastFocusedWindowId === windowId) return

    this.ctx.store.lastFocusedWindowId = windowId
    this.ctx.router.broadcastEvent('windows.onFocusChanged', windowId)
  }

  onBoundsChanged(windowId: number) {
    const window = this.ctx.store.getWindowById(windowId)
    if (!window) return
    const windowDetails = this.createWindowDetails(window)
    this.ctx.router.broadcastEvent('windows.onBoundsChanged', windowDetails)
  }
}
