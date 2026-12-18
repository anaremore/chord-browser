// Modified by Chord contributors, 2026-10-22: getIcon(), public getState()/activateClick(), the openActionPopup hook, the browser-action-updated event, and a Uint8Array response body. 2026-10-25: icons drawn as pixels (setIcon's imageData), and the extension's own icon when a set one can't be read. See CHORD-CHANGES.md in this package.
import { nativeImage } from 'electron'
import { ExtensionContext } from '../context'
import { PopupView } from '../popup'
import { ExtensionEvent } from '../router'
import {
  getExtensionManifest,
  getIconImage,
  getIconPath,
  resolveExtensionPath,
  matchSize,
  ResizeType,
} from './common'
import debug from 'debug'
import { closestSize, pixelsFrom, pngFromPixels } from './pixels'

const d = debug('electron-chrome-extensions:browserAction')

interface ExtensionAction {
  color?: string
  text?: string
  title?: string
  icon?: chrome.browserAction.TabIconDetails
  popup?: string
  /** Last modified date for icon. */
  iconModified?: number
}

type ExtensionActionKey = keyof ExtensionAction

interface ActivateDetails {
  extensionId: string
  tabId: number
  anchorRect: { x: number; y: number; width: number; height: number }
}

const getBrowserActionDefaults = (extension: Electron.Extension): ExtensionAction | undefined => {
  const manifest = getExtensionManifest(extension)
  const browserAction =
    manifest.manifest_version === 3
      ? manifest.action
      : manifest.manifest_version === 2
        ? manifest.browser_action
        : undefined
  if (typeof browserAction === 'object') {
    const manifestAction: chrome.runtime.ManifestAction = browserAction
    const action: ExtensionAction = {}

    action.title = manifestAction.default_title || manifest.name

    const iconPath = getIconPath(extension)
    if (iconPath) action.icon = { path: iconPath }

    if (manifestAction.default_popup) {
      action.popup = manifestAction.default_popup
    }

    return action
  }
}

interface ExtensionActionStore extends Partial<ExtensionAction> {
  tabs: Map<number, ExtensionAction>
}

const parseTabId = (tabId: unknown): number | undefined => {
  if (tabId === undefined || tabId === null) return undefined
  if (typeof tabId !== 'number' || !Number.isInteger(tabId) || tabId < 0) {
    throw new Error('Invalid tabId')
  }
  return tabId
}

export class BrowserActionAPI {
  private actionMap = new Map</* extensionId */ string, ExtensionActionStore>()
  private popup?: PopupView

  private queuedUpdate: boolean = false

  constructor(private ctx: ExtensionContext) {
    const handle = this.ctx.router.apiHandler()
    const none = { permission: 'none' } as const
    this.ctx.router.apiEvents()('browserAction.onClicked', { ...none, tabs: true })

    const getter =
      (propName: ExtensionActionKey) =>
      ({ extension }: ExtensionEvent, details: chrome.browserAction.TabDetails = {}) => {
        const tabId = parseTabId(details.tabId)
        const action = this.getAction(extension.id)

        let result

        if (tabId !== undefined) {
          const tabAction = action.tabs.get(tabId)
          if (tabAction) {
            result = tabAction[propName]
          } else {
            result = action[propName]
          }
        } else {
          result = action[propName]
        }

        return result
      }

    const setDetails = (
      { extension }: ExtensionEvent,
      details: any,
      propName: ExtensionActionKey,
    ) => {
      const tabId = parseTabId(details?.tabId)
      let value = details[propName]

      // Chord: its own page only, refused as it's set (an empty one means none).
      if (propName === 'popup' && value) {
        const own = `chrome-extension://${extension.id}/`
        let href: string | undefined
        try {
          href = new URL(value, own).href
        } catch {
          // Not an address.
        }
        if (!href?.startsWith(own)) throw new Error('Popup URL must be within the extension.')
      }

      if (typeof value === 'undefined' || value === null) {
        const defaults = getBrowserActionDefaults(extension)
        value = defaults ? defaults[propName] : value
      }

      const valueObj = { [propName]: value }
      const action = this.getAction(extension.id)

      if (tabId !== undefined) {
        let tabAction = action.tabs.get(tabId)
        if (!tabAction) {
          tabAction = {}
          action.tabs.set(tabId, tabAction)
        }
        Object.assign(tabAction, valueObj)
      } else {
        Object.assign(action, valueObj)
      }

      this.onUpdate()
    }

    const setter =
      (propName: ExtensionActionKey) =>
      (event: ExtensionEvent, details: chrome.browserAction.TabDetails) =>
        setDetails(event, details, propName)

    const handleProp = (prop: string, key: ExtensionActionKey) => {
      handle(`browserAction.get${prop}`, getter(key), none)
      handle(`browserAction.set${prop}`, setter(key), none)
    }

    handleProp('BadgeBackgroundColor', 'color')
    handleProp('BadgeText', 'text')
    handleProp('Title', 'title')
    handleProp('Popup', 'popup')

    handle('browserAction.getUserSettings', (): chrome.action.UserSettings => {
      // TODO: allow extension pinning
      return { isOnToolbar: true }
    }, none)

    // setIcon is unique in that it can pass in a variety of properties. Here we normalize them
    // to use 'icon'.
    handle(
      'browserAction.setIcon',
      (event, { tabId, ...details }: chrome.browserAction.TabIconDetails) => {
        // TODO: icon paths need to be resolved relative to the sender url. In
        // the case of service workers, we need an API to get the script url.
        setDetails(event, { tabId, icon: details }, 'icon')
        setDetails(event, { tabId, iconModified: Date.now() }, 'iconModified')
      },
      none,
    )

    handle('browserAction.openPopup', this.openPopup, none)

    this.ctx.store.on('active-tab-changed', () => {
      this.onUpdate()
    })

    // Clear out tab details when removed
    this.ctx.store.on('tab-removed', (tabId: number) => {
      for (const [, actionDetails] of this.actionMap) {
        actionDetails.tabs.delete(tabId)
      }
      this.onUpdate()
    })

    this.setupSession(this.ctx.session)
  }

  private setupSession(session: Electron.Session) {
    const sessionExtensions = session.extensions || session
    sessionExtensions.on('extension-loaded', (event, extension) => {
      // Chord (#732): loaded again in one go, its button is as it set it.
      if (this.ctx.router.isLoadingAgain(extension.id) && this.actionMap.has(extension.id)) return
      this.processExtension(extension)
    })

    this.ctx.router.onGone((extensionId) => this.removeActions(extensionId))
  }

  /**
   * Chord: the action's current icon for a tab (or its default) at a size, as
   * the app's buttons show it. Undefined when there's none.
   */
  getIcon(
    extensionId: string,
    tabId: string | number | null | undefined,
    imageSize: number,
    resizeType: ResizeType = ResizeType.Up,
  ): Electron.NativeImage | undefined {
    const sessionExtensions = this.ctx.session.extensions || this.ctx.session
    const extension = sessionExtensions.getExtension(extensionId)

    let iconDetails: chrome.browserAction.TabIconDetails | undefined

    const action = this.actionMap.get(extensionId)
    if (action) {
      const numericTabId = typeof tabId === 'number' ? tabId : typeof tabId === 'string' && /^\d+$/.test(tabId) ? Number(tabId) : undefined
      iconDetails = (numericTabId !== undefined && action.tabs.get(numericTabId)?.icon) || action.icon
    }

    let iconImage

    if (extension && iconDetails) {
      if (typeof iconDetails.path === 'string') {
        const iconAbsPath = resolveExtensionPath(extension, iconDetails.path)
        if (iconAbsPath) iconImage = nativeImage.createFromPath(iconAbsPath)
      } else if (typeof iconDetails.path === 'object') {
        const imagePath = matchSize(iconDetails.path, imageSize, resizeType)
        const iconAbsPath = imagePath && resolveExtensionPath(extension, imagePath)
        if (iconAbsPath) iconImage = nativeImage.createFromPath(iconAbsPath)
      } else if (iconDetails.imageData) {
        // Chord: pixels (from the renderer, see its setIcon), one image or a set by size; a data URL, as before.
        const data: unknown = iconDetails.imageData
        const one = typeof data === 'string' || pixelsFrom(data) ? data : closestSize(data as Record<string, unknown>, imageSize)
        const pixels = pixelsFrom(one)
        if (pixels) iconImage = nativeImage.createFromBuffer(pngFromPixels(pixels))
        else if (typeof one === 'string') iconImage = nativeImage.createFromDataURL(one)
      }

      if (iconImage?.isEmpty()) {
        d('icon image is empty', iconDetails)
        iconImage = undefined
      }
    }

    // Chord: an icon the extension set that can't be read leaves its own, never none.
    if (!iconImage && extension) {
      const own = getIconImage(extension)
      if (own && !own.isEmpty()) iconImage = own
    }

    return iconImage
  }

  private getAction(extensionId: string) {
    let action = this.actionMap.get(extensionId)
    if (!action) {
      action = { tabs: new Map() }
      this.actionMap.set(extensionId, action)
      this.onUpdate()
    }

    return action
  }

  // TODO: Make private for v4 major release.
  removeActions(extensionId: string) {
    if (this.actionMap.has(extensionId)) {
      this.actionMap.delete(extensionId)
    }

    this.onUpdate()
  }

  private getPopupUrl(extensionId: string, tabId: number) {
    const action = this.getAction(extensionId)
    const tabPopupValue = action.tabs.get(tabId)?.popup
    const actionPopupValue = action.popup

    let popupPath: string | undefined

    if (typeof tabPopupValue !== 'undefined') {
      popupPath = tabPopupValue
    } else if (typeof actionPopupValue !== 'undefined') {
      popupPath = actionPopupValue
    }

    // Chord: its own page only, as Chrome: never another extension's, nor a website.
    const own = `chrome-extension://${extensionId}/`
    try {
      const url = popupPath && new URL(popupPath, own).href
      return url && url.startsWith(own) ? url : undefined
    } catch {
      return undefined
    }
  }

  // TODO: Make private for v4 major release.
  processExtension(extension: Electron.Extension) {
    const defaultAction = getBrowserActionDefaults(extension)
    if (defaultAction) {
      const action = this.getAction(extension.id)
      Object.assign(action, defaultAction)
    }
  }

  getState() {
    // Get state without icon data.
    const actions = Array.from(this.actionMap.entries()).map(([id, details]) => {
      const { icon, tabs, ...rest } = details

      const tabsInfo: { [key: string]: any } = {}

      for (const [tabId, tabAction] of tabs) {
        const { icon, ...rest } = tabAction
        tabsInfo[String(tabId)] = rest
      }

      return {
        id,
        tabs: tabsInfo,
        ...rest,
      }
    })

    const activeTab = this.ctx.store.getActiveTabOfCurrentWindow()
    return { activeTabId: activeTab?.id, actions }
  }

  /** Chord: `yours`: you clicked it, rather than the extension opening its own popup. */
  activateClick(details: ActivateDetails, yours = false) {
    const { extensionId, tabId, anchorRect } = details

    if (this.popup) {
      const toggleExtension = !this.popup.isDestroyed() && this.popup.extensionId === extensionId
      this.popup.destroy()
      this.popup = undefined
      if (toggleExtension) {
        d('skipping activate to close popup')
        return
      }
    }

    const tab =
      tabId >= 0 ? this.ctx.store.getTabById(tabId) : this.ctx.store.getActiveTabOfCurrentWindow()
    if (!tab) {
      throw new Error(`Unable to get active tab`)
    }

    if (yours) this.ctx.permissions.clickedOn(extensionId, tab)

    const popupUrl = this.getPopupUrl(extensionId, tab.id)

    if (popupUrl) {
      const win = this.ctx.store.tabToWindow.get(tab)
      if (!win) {
        throw new Error('Unable to get BrowserWindow from active tab')
      }

      // Chord: the app shows popups in its own view when it implements this.
      if (typeof this.ctx.store.impl.openActionPopup === 'function') {
        this.ctx.store.impl.openActionPopup({ extensionId, tab, window: win, url: popupUrl, anchorRect })
        return
      }

      this.popup = new PopupView({
        extensionId,
        session: this.ctx.session,
        parent: win,
        url: popupUrl,
        anchorRect,
      })

      d(`opened popup: ${popupUrl}`)

      this.ctx.emit('browser-action-popup-created', this.popup)
    } else {
      d(`dispatching onClicked for ${extensionId}`)

      const tabDetails = this.ctx.store.tabDetailsCache.get(tab.id)
      this.ctx.router.sendEvent(extensionId, 'browserAction.onClicked', tabDetails && this.ctx.permissions.tabFor(extensionId, tabDetails))
    }
  }

  private openPopup = (event: ExtensionEvent, options?: chrome.action.OpenPopupOptions) => {
    const window =
      typeof options?.windowId === 'number'
        ? this.ctx.store.getWindowById(options.windowId)
        : this.ctx.store.getCurrentWindow()
    if (!window || window.isDestroyed()) {
      d('openPopup: window %d destroyed', window?.id)
      return
    }

    const activeTab = this.ctx.store.getActiveTabFromWindow(window)
    if (!activeTab) return

    const [width] = window.getSize()
    const anchorSize = 64

    this.activateClick({
      extensionId: event.extension.id,
      tabId: activeTab?.id,
      // TODO(mv3): get anchor position
      anchorRect: { x: width - anchorSize, y: 0, width: anchorSize, height: anchorSize },
    })
  }

  private onUpdate() {
    if (this.queuedUpdate) return
    this.queuedUpdate = true
    queueMicrotask(() => {
      this.queuedUpdate = false
      // Chord: the app renders action buttons from getState(), so it needs every change.
      this.ctx.emit('browser-action-updated')
    })
  }
}
