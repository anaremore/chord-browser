// Modified by Chord contributors, 2026-10-22: the preloadPath option, and getActionState(), getActionIcon(), activateAction() and getActionMenuItems() for the app. See CHORD-CHANGES.md in this package.
import { session as electronSession, webContents } from 'electron'
import { EventEmitter } from 'node:events'
import path from 'node:path'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'

import { BrowserActionAPI } from './api/browser-action'
import { TabsAPI } from './api/tabs'
import { WindowsAPI } from './api/windows'
import { WebNavigationAPI } from './api/web-navigation'
import { ExtensionStore } from './store'
import { ContextMenusAPI } from './api/context-menus'
import { RuntimeAPI } from './api/runtime'
import { CookiesAPI } from './api/cookies'
import { NotificationsAPI } from './api/notifications'
import { ChromeExtensionImpl } from './impl'
import { CommandsAPI } from './api/commands'
import { ExtensionContext } from './context'
import { ExtensionRouter } from './router'
import { checkLicense, License } from './license'
import { readLoadedExtensionManifest } from './manifest'
import { PermissionsAPI } from './api/permissions'
import { StorageAPI } from './api/storage'

function checkVersion() {
  const electronVersion = process.versions.electron
  if (electronVersion && parseInt(electronVersion.split('.')[0], 10) < 35) {
    console.warn('electron-chrome-extensions requires electron@>=35.0.0')
  }
}

function resolvePreloadPath(modulePath?: string) {
  // Attempt to resolve preload path from module exports
  try {
    return createRequire(__dirname).resolve('electron-chrome-extensions/preload')
  } catch (error) {
    if (process.env.NODE_ENV !== 'production') {
      console.error(error)
    }
  }

  const preloadFilename = 'chrome-extension-api.preload.js'

  // Deprecated: use modulePath if provided
  if (modulePath) {
    process.emitWarning(
      'electron-chrome-extensions: "modulePath" is deprecated and will be removed in future versions.',
      { type: 'DeprecationWarning' },
    )
    return path.join(modulePath, 'dist', preloadFilename)
  }

  // Fallback to preload relative to entrypoint directory
  return path.join(__dirname, preloadFilename)
}

export interface ChromeExtensionOptions extends ChromeExtensionImpl {
  /**
   * License used to distribute electron-chrome-extensions.
   *
   * See LICENSE.md for more details.
   */
  license: License

  /**
   * Session to add Chrome extension support in.
   * Defaults to `session.defaultSession`.
   */
  session?: Electron.Session

  /**
   * Path to electron-chrome-extensions module files. Might be needed if
   * JavaScript bundlers like Webpack are used in your build process.
   *
   * @deprecated See "Packaging the preload script" in the readme.
   */
  modulePath?: string

  /** Chord: where the bundled preload is (the app builds it). */
  preloadPath?: string
}

/** Chord (#732): how long one page may take to have its APIs back. Its own wait is a little shorter. */
const BRING_BACK_MS = 6_000

const sessionMap = new WeakMap<Electron.Session, ElectronChromeExtensions>()

/**
 * Provides an implementation of various Chrome extension APIs to a session.
 */
export class ElectronChromeExtensions extends EventEmitter {
  /** Retrieve an instance of this class associated with the given session. */
  static fromSession(session: Electron.Session) {
    return sessionMap.get(session)
  }

  private ctx: ExtensionContext

  private api: {
    browserAction: BrowserActionAPI
    contextMenus: ContextMenusAPI
    commands: CommandsAPI
    cookies: CookiesAPI
    notifications: NotificationsAPI
    permissions: PermissionsAPI
    runtime: RuntimeAPI
    storage: StorageAPI
    tabs: TabsAPI
    webNavigation: WebNavigationAPI
    windows: WindowsAPI
  }

  constructor(opts: ChromeExtensionOptions) {
    super()

    const { license, session = electronSession.defaultSession, ...impl } = opts || {}

    checkVersion()
    checkLicense(license)

    if (sessionMap.has(session)) {
      throw new Error(`Extensions instance already exists for the given session`)
    }

    sessionMap.set(session, this)

    const router = new ExtensionRouter(session)
    const store = new ExtensionStore(impl)

    const ctx = {
      emit: this.emit.bind(this),
      router,
      session,
      store,
    }
    // Chord: before the other APIs, which ask it.
    const permissions = new PermissionsAPI(ctx)
    router.permissions = permissions
    this.ctx = { ...ctx, permissions }

    this.api = {
      browserAction: new BrowserActionAPI(this.ctx),
      contextMenus: new ContextMenusAPI(this.ctx),
      commands: new CommandsAPI(this.ctx),
      cookies: new CookiesAPI(this.ctx),
      notifications: new NotificationsAPI(this.ctx),
      permissions,
      runtime: new RuntimeAPI(this.ctx),
      storage: new StorageAPI(this.ctx),
      tabs: new TabsAPI(this.ctx),
      webNavigation: new WebNavigationAPI(this.ctx),
      windows: new WindowsAPI(this.ctx),
    }

    this.listenForExtensions()
    this.prependPreload(opts.modulePath, opts.preloadPath)
  }

  private listenForExtensions() {
    const sessionExtensions = this.ctx.session.extensions || this.ctx.session
    sessionExtensions.addListener('extension-loaded', (_event, extension) => {
      readLoadedExtensionManifest(this.ctx, extension)
    })
  }

  private async prependPreload(modulePath?: string, knownPreloadPath?: string) {
    const { session } = this.ctx

    const preloadPath = knownPreloadPath ?? resolvePreloadPath(modulePath)

    if ('registerPreloadScript' in session) {
      session.registerPreloadScript({
        id: 'crx-mv2-preload',
        type: 'frame',
        filePath: preloadPath,
      })
      session.registerPreloadScript({
        id: 'crx-mv3-preload',
        type: 'service-worker',
        filePath: preloadPath,
      })
    } else {
      // @ts-expect-error Deprecated electron@<35
      session.setPreloads([...session.getPreloads(), preloadPath])
    }

    if (!existsSync(preloadPath)) {
      console.error(
        new Error(
          `electron-chrome-extensions: Preload file not found at "${preloadPath}". ` +
            'See "Packaging the preload script" in the readme.',
        ),
      )
    }
  }

  private checkWebContentsArgument(wc: Electron.WebContents) {
    if (this.ctx.session !== wc.session) {
      throw new TypeError(
        'Invalid WebContents argument. Its session must match the session provided to ElectronChromeExtensions constructor options.',
      )
    }
  }

  /** Add webContents to be tracked as a tab. */
  addTab(tab: Electron.WebContents, window: Electron.BaseWindow) {
    this.checkWebContentsArgument(tab)
    this.ctx.store.addTab(tab, window)
  }

  /** Chord: whether the extension has a native host open. */
  hasNativeHost(extensionId: string) {
    return this.api.runtime.hasNativeHost(extensionId)
  }

  /** Remove webContents from being tracked as a tab. */
  removeTab(tab: Electron.WebContents) {
    this.checkWebContentsArgument(tab)
    this.ctx.store.removeTab(tab)
  }

  /** Notify extension system that the active tab has changed. */
  selectTab(tab: Electron.WebContents) {
    this.checkWebContentsArgument(tab)
    if (this.ctx.store.tabs.has(tab)) {
      this.api.tabs.onActivated(tab.id)
    }
  }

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
  addExtensionHost(host: Electron.WebContents) {
    console.warn('ElectronChromeExtensions.addExtensionHost() is deprecated')
  }

  /**
   * Get collection of menu items managed by the `chrome.contextMenus` API.
   * @see https://developer.chrome.com/extensions/contextMenus
   */
  getContextMenuItems(webContents: Electron.WebContents, params: Electron.ContextMenuParams) {
    this.checkWebContentsArgument(webContents)
    return this.api.contextMenus.buildMenuItemsForParams(webContents, params)
  }

  /**
   * Gets map of special pages to extension override URLs.
   *
   * @see https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/chrome_url_overrides
   */
  getURLOverrides(): Record<string, string> {
    return this.ctx.store.urlOverrides
  }

  /**
   * Dispatches the 'runtime.onInstalled' event to the given extension.
   * @param extensionId - The ID of the extension to dispatch the event to.
   * @param details - The details of the installation.
   */
  async dispatchRuntimeInstalled(extensionId: string, details: chrome.runtime.InstalledDetails) {
    return await this.api.runtime.dispatchInstalled(extensionId, details)
  }

  /**
   * Chord (#732): `load` takes an extension out and loads it again, as it's given more or has it taken back. What it set is kept through that. The
   * answer brings its open pages back, once its worker is there to answer them: those that can't be are left as they are, and are what it says.
   */
  async loadAgain<T>(extensionId: string, load: () => Promise<T>): Promise<{ loaded: T; bringBack: () => Promise<Electron.WebContents[]> }> {
    const pages = this.openPages(extensionId)
    const loaded = await this.ctx.router.keepThrough(extensionId, load)
    return {
      loaded,
      bringBack: async () => {
        const back = await Promise.all(pages.map((page) => this.bringBack(page)))
        return pages.flatMap(({ contents }, i) => (back[i] ? [] : [contents]))
      },
    }
  }

  /** Chord (#732): its own pages that are open, at the top of a tab, a popup or a window, each as the document it is now. */
  private openPages(extensionId: string) {
    return webContents.getAllWebContents().flatMap((contents) => {
      try {
        const frame = contents.mainFrame
        return contents.session === this.ctx.session && frame.origin === `chrome-extension://${extensionId}` ? [{ contents, frame, origin: frame.origin, document: this.documentOf(contents) }] : []
      } catch {
        return [] // It's going.
      }
    })
  }

  private readonly documents = new WeakMap<Electron.WebContents, number>()
  /** Chord (#732): which document is at the top there, counted from when it was first asked: Electron's frame stays the same one as its page is loaded again. */
  private documentOf(contents: Electron.WebContents): number {
    if (!this.documents.has(contents)) {
      this.documents.set(contents, 1)
      contents.on('did-navigate', () => void this.documents.set(contents, this.documents.get(contents)! + 1))
    }
    return this.documents.get(contents)!
  }

  private asks = 0
  /** Chord (#732): true once a page has its APIs back, or is another document by now. */
  private bringBack({ contents, frame, origin, document }: { contents: Electron.WebContents; frame: Electron.WebFrameMain; origin: string; document: number }): Promise<boolean> {
    const isThere = () => {
      try {
        // One that was loaded again since has living APIs of its own, and would hear everything twice.
        return !contents.isDestroyed() && this.documentOf(contents) === document && !frame.isDestroyed() && !frame.detached && frame.origin === origin
      } catch {
        return false
      }
    }
    if (!isThere()) return Promise.resolve(true)
    const ask = ++this.asks
    return new Promise((resolve) => {
      const done = (back: boolean) => {
        clearTimeout(late)
        contents.off('destroyed', gone)
        contents.off('did-navigate', gone)
        try {
          frame.ipc.off('crx-brought-back', answered)
        } catch {
          // It's gone, and what was heard there with it.
        }
        resolve(back)
      }
      const answered = (_event: unknown, to: unknown, back: unknown) => {
        if (to === ask) done(back === true)
      }
      const gone = () => done(true)
      const late = setTimeout(() => done(false), BRING_BACK_MS)
      contents.on('destroyed', gone)
      contents.on('did-navigate', gone)
      frame.ipc.on('crx-brought-back', answered)
      frame.send('crx-loaded-again', ask)
    })
  }

  /** Chord (#732): tells an extension's pages and worker what it was given, or had taken back. */
  permissionsChanged(extensionId: string, how: 'onAdded' | 'onRemoved', permissions: { permissions: string[]; origins: string[] }) {
    this.ctx.router.sendEvent(extensionId, `permissions.${how}`, permissions)
  }

  /**
   * Chord: every extension action's state (title, badge, popup, per-tab
   * overrides) and the active tab, as the library's own toolbar reads it.
   * 'browser-action-updated' fires when any of it changes.
   */
  getActionState() {
    return this.api.browserAction.getState()
  }

  /** Chord: an action's icon for a tab at a size in pixels. */
  getActionIcon(extensionId: string, tabId: number | undefined, size: number) {
    return this.api.browserAction.getIcon(extensionId, tabId, size)
  }

  /**
   * Chord: click an action on a tab: opens its popup (through
   * `openActionPopup`) or sends `action.onClicked`.
   */
  activateAction(
    extensionId: string,
    tab: Electron.WebContents,
    anchorRect: { x: number; y: number; width: number; height: number },
  ) {
    this.checkWebContentsArgument(tab)
    this.api.browserAction.activateClick({ extensionId, tabId: tab.id, anchorRect }, true)
  }

  /** Chord: the extension's own items for its action button's context menu. */
  getActionMenuItems(extensionId: string): Electron.MenuItem[] {
    const sessionExtensions = this.ctx.session.extensions || this.ctx.session
    const extension = sessionExtensions.getExtension(extensionId)
    if (!extension) return []
    const mv3 = extension.manifest?.manifest_version === 3
    return this.ctx.store.buildMenuItems(extensionId, mv3 ? 'action' : 'browser_action')
  }

  /**
   * Add extensions to be visible as an extension action button.
   *
   * @deprecated Not needed in Electron >=12.
   */
  addExtension(extension: Electron.Extension) {
    console.warn('ElectronChromeExtensions.addExtension() is deprecated')
    this.api.browserAction.processExtension(extension)
  }

  /**
   * Remove extensions from the list of visible extension action buttons.
   *
   * @deprecated Not needed in Electron >=12.
   */
  removeExtension(extension: Electron.Extension) {
    console.warn('ElectronChromeExtensions.removeExtension() is deprecated')
    this.api.browserAction.removeActions(extension.id)
  }
}
