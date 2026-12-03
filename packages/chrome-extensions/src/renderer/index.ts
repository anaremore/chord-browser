// Modified by Chord contributors, 2026-12-03: what an extension's script can call is its own extension's alone, and gone from its world once the APIs are made; only the APIs it was granted; chrome.runtime.lastError. 2026-10-22: the chord.enableStaticRulesets listener in extension service workers. See CHORD-CHANGES.md in this package.
import { ipcRenderer, contextBridge, webFrame } from 'electron'
import { addExtensionListener, removeExtensionListener } from './event'

type EventWithDispatch<T> = T & {
  dispatch: (...args: any[]) => void
}

interface ExtensionMessageOptions {
  noop?: boolean
  defaultResponse?: any
}

type ConnectNativeCallback = (connectionId: string, send: (message: any) => void) => void

/**
 * Chord: what the APIs of one extension call, for that extension only: no function here takes an ID. Main has its own say
 * on whose a message is (src/browser/sender.ts); this keeps it out of an extension's hands too.
 */
const bridgeFor = (extensionId: string) => {
  const invoke = async (fnName: string, args: any[]) => {
    if (process.env.NODE_ENV === 'development') {
      console.log(fnName, args)
    }

    let result
    try {
      result = await ipcRenderer.invoke('crx-msg', extensionId, fnName, ...args)
    } catch (error) {
      // As the extension would have it from Chrome: the message alone.
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(message.replace(/^Error invoking remote method 'crx-msg': (?:\w*Error: )?/, ''))
    }

    if (process.env.NODE_ENV === 'development') {
      console.log(fnName, '(result)', result)
    }
    return result
  }

  return {
    invoke,

    addListener: (name: string, callback: any) => addExtensionListener(extensionId, name, callback),
    removeListener: (name: string, callback: any) => removeExtensionListener(extensionId, name, callback),
    /** SPIKE: main says the extension was loaded again: bring this page's APIs back, and say how it went. */
    onLiveAgain: (bringBack: () => Promise<string>) => {
      ipcRenderer.on('crx-live-again', () => {
        bringBack().then(
          (how) => ipcRenderer.send('crx-live-again', how),
          (error) => ipcRenderer.send('crx-live-again', `failed: ${error?.message ?? error}`),
        )
      })
    },

    connectNative: (
      application: string,
      receive: (message: any) => void,
      disconnect: (error?: string) => void,
      callback: ConnectNativeCallback,
    ) => {
      const connectionId: string = process.contextIsolated
        ? (contextBridge as any).executeInMainWorld({ func: () => crypto.randomUUID() })
        : crypto.randomUUID()
      const channel = `crx-native-msg-${connectionId}`
      const onMessage = (_event: Electron.IpcRendererEvent, message: any) => {
        receive(message)
      }
      const onDisconnect = (_event: unknown, error?: string) => {
        ipcRenderer.off(channel, onMessage)
        ipcRenderer.off(`${channel}-disconnect`, onDisconnect)
        disconnect(error)
      }
      ipcRenderer.on(channel, onMessage)
      ipcRenderer.on(`${channel}-disconnect`, onDisconnect)
      invoke('runtime.connectNative', [connectionId, application]).catch((error) => onDisconnect(null, error.message))
      const send = (message: any) => {
        ipcRenderer.send(channel, message)
      }
      callback(connectionId, send)
    },

    disconnectNative: (connectionId: string) => {
      invoke('runtime.disconnectNative', [connectionId]).catch(() => undefined)
    },
  }
}

type Bridge = ReturnType<typeof bridgeFor>

/** Chord: what a content script's world has, until the library's own script there takes it, once. */
const CLAIM = '__chromeExtensionBridge'

// Function body to run in the main world.
// IMPORTANT: This must be self-contained, no closure variable will be included!
function mainWorldScript(isContentScript: boolean, given?: Bridge, claim?: string) {
  // Chord: given, or in a content script's world claimed: first of all, so it's used up before the extension's own script
  // runs, whatever comes of the rest. With no ID of its own, the world gets nothing.
  const bridge: Bridge | undefined =
    given ?? (globalThis as any)[claim!]?.claim((globalThis as any).chrome?.runtime?.id)
  if (!bridge) return
  const electron: Bridge = bridge

  const chrome = globalThis.chrome || {}
  const browser = (globalThis as any).browser as typeof chrome | undefined
  // NOTE: This uses a synchronous IPC to get the extension manifest.
  // To avoid this, JS bindings for RendererExtensionRegistry would be
  // required.
  // OFFSCREEN_DOCUMENT contexts do not have this function defined.
  let manifest: chrome.runtime.Manifest =
    (chrome.runtime?.id && chrome.runtime.getManifest?.()) || ({} as any)

  /**
   * Chord: whether its manifest has a permission. An API it wasn't granted isn't there, as in Chrome.
   * Optional ones aren't looked at, as Chord gives none yet (ExtensionHost's `requestPermissions`). Once it asks for them, an
   * API has to come with the answer, and after a relaunch: main's `permissions.has()` knows what was given, and this doesn't.
   */
  const granted = (permission: string) =>
    ((manifest.permissions as string[] | undefined) ?? []).includes(permission)

  /** Chord: calls back with `chrome.runtime.lastError` set, as Chrome does for a call that failed. */
  const failWith = (message: string, callback: () => void) => {
    const runtime = chrome.runtime as any
    try {
      Object.defineProperty(runtime, 'lastError', { value: { message }, configurable: true, enumerable: true })
    } catch {
      // Nothing to set it on: called back all the same.
    }
    try {
      callback()
    } finally {
      try {
        delete runtime.lastError
      } catch {
        // It wasn't set here.
      }
    }
  }

  const invokeExtension =
    (fnName: string, opts: ExtensionMessageOptions = {}) =>
    (...args: any[]) => {
      const callback = typeof args[args.length - 1] === 'function' ? args.pop() : undefined
      if (opts.noop) {
        console.warn(`${fnName} is not yet implemented.`)
        if (callback) callback(opts.defaultResponse)
        return Promise.resolve(opts.defaultResponse)
      }
      const result = electron.invoke(fnName, args)
      if (!callback) return result
      return result.then(
        (value: any) => void callback(value),
        (error: any) => failWith(String(error?.message ?? error), callback),
      )
    }

  // Chord: an ImageData (or one like it) and its pixels, which cross to main as they are.
  const isImageData = (value: unknown): value is ImageData =>
    Boolean(value) &&
    typeof value === 'object' &&
    typeof (value as ImageData).width === 'number' &&
    typeof (value as ImageData).height === 'number' &&
    ArrayBuffer.isView((value as ImageData).data)
  /** As base64 text, which crosses every bridge and IPC as it is. */
  const pixelsOf = ({ width, height, data }: ImageData) => {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    let text = ''
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return { width, height, rgba: btoa(text) }
  }
  const setIconMessage = invokeExtension('browserAction.setIcon')

  class ExtensionEvent<T extends Function> implements chrome.events.Event<T> {
    constructor(private name: string) {}

    addListener(callback: T) {
      electron.addListener(this.name, callback)
    }
    removeListener(callback: T) {
      electron.removeListener(this.name, callback)
    }

    getRules(callback: (rules: chrome.events.Rule[]) => void): void
    getRules(ruleIdentifiers: string[], callback: (rules: chrome.events.Rule[]) => void): void
    getRules(ruleIdentifiers: any, callback?: any) {
      throw new Error('Method not implemented.')
    }
    hasListener(callback: T): boolean {
      throw new Error('Method not implemented.')
    }
    removeRules(ruleIdentifiers?: string[] | undefined, callback?: (() => void) | undefined): void
    removeRules(callback?: (() => void) | undefined): void
    removeRules(ruleIdentifiers?: any, callback?: any) {
      throw new Error('Method not implemented.')
    }
    addRules(
      rules: chrome.events.Rule[],
      callback?: ((rules: chrome.events.Rule[]) => void) | undefined,
    ): void {
      throw new Error('Method not implemented.')
    }
    hasListeners(): boolean {
      throw new Error('Method not implemented.')
    }
  }

  // chrome.types.ChromeSetting<any>
  class ChromeSetting {
    set() {}
    get() {}
    clear() {}
    onChange = {
      addListener: () => {},
    }
  }

  class Event<T extends Function> implements Partial<chrome.events.Event<T>> {
    private listeners: T[] = []

    _emit(...args: any[]) {
      this.listeners.forEach((listener) => {
        listener(...args)
      })
    }

    addListener(callback: T): void {
      this.listeners.push(callback)
    }
    removeListener(callback: T): void {
      const index = this.listeners.indexOf(callback)
      if (index > -1) {
        this.listeners.splice(index, 1)
      }
    }
  }

  class NativePort implements chrome.runtime.Port {
    private connectionId: string = ''
    private connected = false
    private pending: any[] = []

    name: string = ''

    _init = (connectionId: string, send: (message: any) => void) => {
      this.connected = true
      this.connectionId = connectionId
      this._send = send

      this.pending.forEach((msg) => this.postMessage(msg))
      this.pending = []

      Object.defineProperty(this, '_init', { value: undefined })
    }

    _send(message: any) {
      this.pending.push(message)
    }

    _receive(message: any) {
      ;(this.onMessage as any)._emit(message)
    }

    _disconnect(error?: string) {
      // Chord: why it ended, as Chrome says it.
      if (error && this.connected) failWith(error, () => this.disconnect())
      else this.disconnect()
    }

    postMessage(message: any) {
      this._send(message)
    }
    disconnect() {
      if (this.connected) {
        electron.disconnectNative(this.connectionId)
        ;(this.onDisconnect as any)._emit()
        this.connected = false
      }
    }
    onMessage: chrome.runtime.PortMessageEvent = new Event() as any
    onDisconnect: chrome.runtime.PortDisconnectEvent = new Event() as any
  }

  type DeepPartial<T> = {
    [P in keyof T]?: DeepPartial<T[P]>
  }

  type APIFactoryMap = {
    [apiName in keyof typeof chrome]: {
      shouldInject?: () => boolean
      factory: (
        base: DeepPartial<(typeof chrome)[apiName]>,
      ) => DeepPartial<(typeof chrome)[apiName]>
    }
  }

  const patchApiObject = <T extends object>(target: T | undefined, patch: object) => {
    const api = (target || {}) as T
    Object.defineProperties(api, Object.getOwnPropertyDescriptors(patch))
    return api
  }

  const browserActionFactory = (base: DeepPartial<typeof globalThis.chrome.browserAction>) => {
    const api = {
      ...base,

      setTitle: invokeExtension('browserAction.setTitle'),
      getTitle: invokeExtension('browserAction.getTitle'),

      // Chord: imageData goes to main as its pixels, which main makes a PNG of. A Manifest V3 extension
      // draws its icon in its service worker, which has no canvas to make a data URL with; and it's
      // turned into pixels here, in the extension's own world, as an ImageData can't cross to the preload.
      setIcon: (details: chrome.action.TabIconDetails, ...rest: any[]) => {
        const image = details?.imageData as unknown
        const sent = !image
          ? details
          : {
              ...details,
              imageData: isImageData(image)
                ? pixelsOf(image)
                : Object.fromEntries(
                    Object.entries(image as Record<string, unknown>).map(([size, one]) => [size, isImageData(one) ? pixelsOf(one) : undefined]),
                  ),
            }
        return setIconMessage(sent, ...rest)
      },

      setPopup: invokeExtension('browserAction.setPopup'),
      getPopup: invokeExtension('browserAction.getPopup'),

      setBadgeText: invokeExtension('browserAction.setBadgeText'),
      getBadgeText: invokeExtension('browserAction.getBadgeText'),

      setBadgeBackgroundColor: invokeExtension('browserAction.setBadgeBackgroundColor'),
      getBadgeBackgroundColor: invokeExtension('browserAction.getBadgeBackgroundColor'),

      getUserSettings: invokeExtension('browserAction.getUserSettings'),

      enable: invokeExtension('browserAction.enable', { noop: true }),
      disable: invokeExtension('browserAction.disable', { noop: true }),

      openPopup: invokeExtension('browserAction.openPopup'),

      onClicked: new ExtensionEvent('browserAction.onClicked'),
    }

    return api
  }

  /**
   * Factories for each additional chrome.* API.
   */
  const apiDefinitions: Partial<APIFactoryMap> = {
    action: {
      shouldInject: () => manifest.manifest_version === 3 && !!manifest.action && !isContentScript,
      factory: browserActionFactory,
    },

    browserAction: {
      shouldInject: () =>
        manifest.manifest_version === 2 && !!manifest.browser_action && !isContentScript,
      factory: browserActionFactory,
    },

    commands: {
      shouldInject: () => !isContentScript,
      factory: (base) => {
        return {
          ...base,
          getAll: invokeExtension('commands.getAll'),
          onCommand: new ExtensionEvent('commands.onCommand'),
        }
      },
    },

    contextMenus: {
      shouldInject: () => !isContentScript && granted('contextMenus'),
      factory: (base) => {
        let menuCounter = 0
        const menuCallbacks: {
          [key: string]: chrome.contextMenus.CreateProperties['onclick']
        } = {}
        const menuCreate = invokeExtension('contextMenus.create')

        let hasInternalListener = false
        const addInternalListener = () => {
          api.onClicked.addListener((info, tab) => {
            const callback = menuCallbacks[info.menuItemId]
            if (callback && tab) callback(info, tab)
          })
          hasInternalListener = true
        }

        const api = {
          ...base,
          create: function (
            createProperties: chrome.contextMenus.CreateProperties,
            callback?: Function,
          ) {
            if (typeof createProperties.id === 'undefined') {
              createProperties.id = `${++menuCounter}`
            }
            if (createProperties.onclick) {
              if (!hasInternalListener) addInternalListener()
              menuCallbacks[createProperties.id] = createProperties.onclick
              delete createProperties.onclick
            }
            menuCreate(createProperties, callback)
            return createProperties.id
          },
          update: invokeExtension('contextMenus.update', { noop: true }),
          remove: invokeExtension('contextMenus.remove'),
          removeAll: invokeExtension('contextMenus.removeAll'),
          onClicked: new ExtensionEvent<
            (info: chrome.contextMenus.OnClickData, tab: chrome.tabs.Tab) => void
          >('contextMenus.onClicked'),
        }

        return api
      },
    },

    cookies: {
      shouldInject: () => !isContentScript && granted('cookies'),
      factory: (base) => {
        return {
          ...base,
          get: invokeExtension('cookies.get'),
          getAll: invokeExtension('cookies.getAll'),
          set: invokeExtension('cookies.set'),
          remove: invokeExtension('cookies.remove'),
          getAllCookieStores: invokeExtension('cookies.getAllCookieStores'),
          onChanged: new ExtensionEvent('cookies.onChanged'),
        }
      },
    },

    // TODO: implement
    downloads: {
      shouldInject: () => !isContentScript,
      factory: (base) => {
        return {
          ...base,
          acceptDanger: invokeExtension('downloads.acceptDanger', { noop: true }),
          cancel: invokeExtension('downloads.cancel', { noop: true }),
          download: invokeExtension('downloads.download', { noop: true }),
          erase: invokeExtension('downloads.erase', { noop: true }),
          getFileIcon: invokeExtension('downloads.getFileIcon', { noop: true }),
          open: invokeExtension('downloads.open', { noop: true }),
          pause: invokeExtension('downloads.pause', { noop: true }),
          removeFile: invokeExtension('downloads.removeFile', { noop: true }),
          resume: invokeExtension('downloads.resume', { noop: true }),
          search: invokeExtension('downloads.search', { noop: true }),
          setUiOptions: invokeExtension('downloads.setUiOptions', { noop: true }),
          show: invokeExtension('downloads.show', { noop: true }),
          showDefaultFolder: invokeExtension('downloads.showDefaultFolder', { noop: true }),
          onChanged: new ExtensionEvent('downloads.onChanged'),
          onCreated: new ExtensionEvent('downloads.onCreated'),
          onDeterminingFilename: new ExtensionEvent('downloads.onDeterminingFilename'),
          onErased: new ExtensionEvent('downloads.onErased'),
        }
      },
    },

    extension: {
      factory: (base) => {
        return {
          ...base,
          isAllowedFileSchemeAccess: invokeExtension('extension.isAllowedFileSchemeAccess', {
            noop: true,
            defaultResponse: false,
          }),
          isAllowedIncognitoAccess: invokeExtension('extension.isAllowedIncognitoAccess', {
            noop: true,
            defaultResponse: false,
          }),
          // TODO: Implement incognito mode check
          inIncognitoContext: false,
          // TODO: Add native implementation
          getViews: () => [],
        }
      },
    },

    i18n: {
      shouldInject: () => manifest.manifest_version === 3,
      factory: (base) => {
        // Electron configuration prevented this API from being available.
        // https://github.com/electron/electron/pull/45031
        if (base.getMessage) {
          return base
        }

        return {
          ...base,
          getUILanguage: () => 'en-US',
          getAcceptLanguages: (callback: any) => {
            const results = ['en-US']
            if (callback) {
              queueMicrotask(() => callback(results))
            }
            return Promise.resolve(results)
          },
          getMessage: (messageName: string) => messageName,
        }
      },
    },

    notifications: {
      shouldInject: () => !isContentScript && granted('notifications'),
      factory: (base) => {
        return {
          ...base,
          clear: invokeExtension('notifications.clear'),
          create: invokeExtension('notifications.create'),
          getAll: invokeExtension('notifications.getAll'),
          getPermissionLevel: invokeExtension('notifications.getPermissionLevel'),
          update: invokeExtension('notifications.update'),
          onClicked: new ExtensionEvent('notifications.onClicked'),
          onButtonClicked: new ExtensionEvent('notifications.onButtonClicked'),
          onClosed: new ExtensionEvent('notifications.onClosed'),
        }
      },
    },

    permissions: {
      shouldInject: () => !isContentScript,
      factory: (base) => {
        return {
          ...base,
          contains: invokeExtension('permissions.contains'),
          getAll: invokeExtension('permissions.getAll'),
          remove: invokeExtension('permissions.remove'),
          request: invokeExtension('permissions.request'),
          onAdded: new ExtensionEvent('permissions.onAdded'),
          onRemoved: new ExtensionEvent('permissions.onRemoved'),
        }
      },
    },

    privacy: {
      shouldInject: () => !isContentScript,
      factory: (base) => {
        return {
          ...base,
          network: {
            networkPredictionEnabled: new ChromeSetting(),
            webRTCIPHandlingPolicy: new ChromeSetting(),
          },
          services: {
            autofillAddressEnabled: new ChromeSetting(),
            autofillCreditCardEnabled: new ChromeSetting(),
            passwordSavingEnabled: new ChromeSetting(),
          },
          websites: {
            hyperlinkAuditingEnabled: new ChromeSetting(),
          },
        }
      },
    },

    runtime: {
      // Chord: a content script's is Chromium's own.
      shouldInject: () => !isContentScript,
      factory: (base) => {
        const native = {
          connectNative: (application: string) => {
            const port = new NativePort()
            const receive = port._receive.bind(port)
            const disconnect = port._disconnect.bind(port)
            const callback: ConnectNativeCallback = (connectionId, send) => {
              port._init(connectionId, send)
            }
            electron.connectNative(application, receive, disconnect, callback)
            return port
          },
          sendNativeMessage: invokeExtension('runtime.sendNativeMessage'),
        }
        return patchApiObject(base, {
          onInstalled: new ExtensionEvent('runtime.onInstalled'),
          openOptionsPage: invokeExtension('runtime.openOptionsPage'),
          ...(granted('nativeMessaging') ? native : {}),
        })
      },
    },

    storage: {
      factory: (base) => {
        const local = base && base.local

        // chrome.storage.session implementation backed by the main process.
        // Electron does not natively support chrome.storage.session.
        const session = {
          onChanged: new ExtensionEvent('storage.session.onChanged'),
          get: invokeExtension('storage.session.get'),
          set: invokeExtension('storage.session.set'),
          remove: invokeExtension('storage.session.remove'),
          clear: invokeExtension('storage.session.clear'),
          getKeys: invokeExtension('storage.session.getKeys'),
          getBytesInUse: invokeExtension('storage.session.getBytesInUse'),
          setAccessLevel: invokeExtension('storage.session.setAccessLevel'),
          QUOTA_BYTES: 10485760,
        }

        // Make storage.onChanged subscribe to storage.session.onChanged too.
        const onChanged = (base && base.onChanged) as
          | EventWithDispatch<chrome.storage.StorageChangedEvent>
          | undefined
        if (onChanged) {
          type StorageChangeRecord = Record<string, chrome.storage.StorageChange>
          type StorageCallback = (
            changes: StorageChangeRecord,
            areaName: 'local' | 'sync' | 'managed' | 'session',
          ) => void

          let sessionListener: StorageCallback | undefined

          const originalAddListener = onChanged.addListener.bind(onChanged)
          onChanged.addListener = (callback: StorageCallback) => {
            // Connect to additional onChanged listeners.
            const hasListeners = onChanged.hasListeners()
            if (!hasListeners) {
              sessionListener = (changes: StorageChangeRecord) =>
                onChanged.dispatch(changes, 'session')
              session.onChanged.addListener(sessionListener)
            }

            originalAddListener(callback)
          }

          const originalRemoveListener = onChanged.removeListener.bind(onChanged)
          onChanged.removeListener = (callback: StorageCallback) => {
            originalRemoveListener(callback)

            // Disconnect from additional onChanged listeners.
            const hasListeners = onChanged.hasListeners()
            if (!hasListeners && sessionListener) {
              session.onChanged.removeListener(sessionListener)
              sessionListener = undefined
            }
          }
        }

        return {
          ...base,
          session,
          // TODO: provide a backend for browsers to opt-in to
          managed: local,
          sync: local,
        }
      },
    },

    tabs: {
      shouldInject: () => !isContentScript,
      factory: (base) => {
        const api = {
          ...base,
          create: invokeExtension('tabs.create'),
          executeScript: async function (
            arg1: unknown,
            arg2: unknown,
            arg3: unknown,
          ): Promise<any> {
            // Electron's implementation of chrome.tabs.executeScript is in
            // C++, but it doesn't support implicit execution in the active
            // tab. To handle this, we need to get the active tab ID and
            // pass it into the C++ implementation ourselves.
            if (typeof arg1 === 'object') {
              const [activeTab] = await api.query({
                active: true,
                windowId: chrome.windows.WINDOW_ID_CURRENT,
              })
              return api.executeScript(activeTab.id, arg1, arg2)
            } else {
              return (base.executeScript as typeof chrome.tabs.executeScript)(
                arg1 as number,
                arg2 as chrome.tabs.InjectDetails,
                arg3 as () => {},
              )
            }
          },
          get: invokeExtension('tabs.get'),
          getCurrent: invokeExtension('tabs.getCurrent'),
          getAllInWindow: invokeExtension('tabs.getAllInWindow'),
          insertCSS: invokeExtension('tabs.insertCSS'),
          query: invokeExtension('tabs.query'),
          reload: invokeExtension('tabs.reload'),
          update: invokeExtension('tabs.update'),
          remove: invokeExtension('tabs.remove'),
          goBack: invokeExtension('tabs.goBack'),
          goForward: invokeExtension('tabs.goForward'),
          onCreated: new ExtensionEvent('tabs.onCreated'),
          onRemoved: new ExtensionEvent('tabs.onRemoved'),
          onUpdated: new ExtensionEvent('tabs.onUpdated'),
          onActivated: new ExtensionEvent('tabs.onActivated'),
          onReplaced: new ExtensionEvent('tabs.onReplaced'),
        }
        return api
      },
    },

    topSites: {
      shouldInject: () => !isContentScript,
      factory: () => {
        return {
          get: invokeExtension('topSites.get', { noop: true, defaultResponse: [] }),
        }
      },
    },

    webNavigation: {
      shouldInject: () => !isContentScript && granted('webNavigation'),
      factory: (base) => {
        return {
          ...base,
          getFrame: invokeExtension('webNavigation.getFrame'),
          getAllFrames: invokeExtension('webNavigation.getAllFrames'),
          onBeforeNavigate: new ExtensionEvent('webNavigation.onBeforeNavigate'),
          onCommitted: new ExtensionEvent('webNavigation.onCommitted'),
          onCompleted: new ExtensionEvent('webNavigation.onCompleted'),
          onCreatedNavigationTarget: new ExtensionEvent(
            'webNavigation.onCreatedNavigationTarget',
          ),
          onDOMContentLoaded: new ExtensionEvent('webNavigation.onDOMContentLoaded'),
          onErrorOccurred: new ExtensionEvent('webNavigation.onErrorOccurred'),
          onHistoryStateUpdated: new ExtensionEvent('webNavigation.onHistoryStateUpdated'),
          onReferenceFragmentUpdated: new ExtensionEvent(
            'webNavigation.onReferenceFragmentUpdated',
          ),
          onTabReplaced: new ExtensionEvent('webNavigation.onTabReplaced'),
        }
      },
    },

    webRequest: {
      shouldInject: () => !isContentScript,
      factory: (base) => {
        return {
          ...base,
          onHeadersReceived: new ExtensionEvent('webRequest.onHeadersReceived'),
        }
      },
    },

    windows: {
      shouldInject: () => !isContentScript,
      factory: (base) => {
        return {
          ...base,
          WINDOW_ID_NONE: -1,
          WINDOW_ID_CURRENT: -2,
          get: invokeExtension('windows.get'),
          getCurrent: invokeExtension('windows.getCurrent'),
          getLastFocused: invokeExtension('windows.getLastFocused'),
          getAll: invokeExtension('windows.getAll'),
          create: invokeExtension('windows.create'),
          update: invokeExtension('windows.update'),
          remove: invokeExtension('windows.remove'),
          onCreated: new ExtensionEvent('windows.onCreated'),
          onRemoved: new ExtensionEvent('windows.onRemoved'),
          onFocusChanged: new ExtensionEvent('windows.onFocusChanged'),
          onBoundsChanged: new ExtensionEvent('windows.onBoundsChanged'),
        }
      },
    },
  }

  /* ---------- SPIKE: loaded again ---------- */

  const isPage = !isContentScript && typeof document !== 'undefined'
  /** What this page listens for on Chromium's own events, to be listened for again. */
  const heard: { path: string[]; args: any[] }[] = []
  const nativeEvents = [['runtime', 'onMessage'], ['runtime', 'onConnect'], ['storage', 'onChanged']]
  const at = (root: any, path: string[]) => path.reduce((o, key) => o?.[key], root)
  if (isPage) {
    for (const path of nativeEvents) {
      const event = at(chrome, path)
      if (!event?.addListener) continue
      const add = event.addListener.bind(event)
      const remove = event.removeListener.bind(event)
      event.addListener = (...args: any[]) => {
        heard.push({ path, args })
        add(...args)
      }
      event.removeListener = (callback: any) => {
        const i = heard.findIndex((h) => h.path === path && h.args[0] === callback)
        if (i >= 0) heard.splice(i, 1)
        remove(callback)
      }
    }
  }

  /** `old`'s members replaced by `live`'s, each called on its own object, and the objects in it the same way. */
  const graft = (old: any, live: any, depth: number) => {
    const names = new Set<string>()
    for (let o = live; o && o !== Object.prototype && o !== frameObject?.prototype; o = Object.getPrototypeOf(o)) {
      for (const name of Object.getOwnPropertyNames(o)) if (name !== 'constructor') names.add(name)
    }
    for (const name of names) {
      let value: any
      try {
        value = live[name]
      } catch {
        continue
      }
      try {
        if (typeof value === 'function') {
          Object.defineProperty(old, name, { value: (...args: any[]) => Reflect.apply(live[name], live, args), configurable: true, enumerable: true, writable: true })
        } else if (value && typeof value === 'object' && !Array.isArray(value) && depth > 0) {
          let mine: any
          try {
            mine = old[name]
          } catch {
            // Gone with the old one.
          }
          if (!mine || typeof mine !== 'object') mine = {}
          graft(mine, value, depth - 1)
          Object.defineProperty(old, name, { value: mine, configurable: true, enumerable: true, writable: true })
        } else {
          Object.defineProperty(old, name, { value, configurable: true, enumerable: true, writable: true })
        }
      } catch {
        // One that can't be replaced stays as it was (a few of the old one's own, which throw as they're read).
      }
    }
  }
  let frameObject: any
  const isOurs = new Set(['action', 'browserAction', 'commands', 'contextMenus', 'cookies', 'notifications', 'permissions', 'webNavigation', 'windows'])
  let liveFrame: HTMLIFrameElement | undefined

  const bringBack = async () => {
    const started = performance.now()
    // Only once this page has heard that the old one went: a frame made before goes with it.
    const current = liveFrame ? (liveFrame.contentWindow as any)?.chrome : chrome
    const gone = () => {
      try {
        return !current?.runtime?.id
      } catch {
        return true
      }
    }
    while (!gone() && performance.now() - started < 3000) await new Promise((resolve) => setTimeout(resolve, 5))
    const frame = document.createElement('iframe')
    frame.setAttribute('style', 'display:none!important')
    frame.setAttribute('aria-hidden', 'true')
    frame.src = `${location.origin}/_generated_background_page.html`
    await new Promise<void>((resolve, reject) => {
      frame.onload = () => resolve()
      setTimeout(() => reject(new Error('the frame did not load')), 2000)
      document.documentElement.append(frame)
    })
    const live = (frame.contentWindow as any)?.chrome
    if (!live?.runtime?.id) throw new Error('the frame has no living chrome')
    frameObject = (frame.contentWindow as any).Object
    liveFrame?.remove()
    liveFrame = frame
    manifest = live.runtime.getManifest()
    for (const name of Object.getOwnPropertyNames(live)) {
      let base: any
      try {
        base = live[name]
      } catch {
        continue
      }
      if (!base || typeof base !== 'object') continue
      const definition = (apiDefinitions as any)[name]
      if (definition?.shouldInject && !definition.shouldInject()) continue
      const now = definition ? definition.factory(base) : base
      let old = (chrome as any)[name]
      if (!old || typeof old !== 'object') old = {}
      graft(old, now, 3)
      Object.defineProperty(chrome, name, { value: old, configurable: true, enumerable: true, writable: true })
    }
    // An API that came with the yes, all of it Chord's own.
    for (const [name, definition] of Object.entries(apiDefinitions) as [string, any][]) {
      if (!isOurs.has(name) || (chrome as any)[name] || (definition.shouldInject && !definition.shouldInject())) continue
      Object.defineProperty(chrome, name, { value: definition.factory(undefined), configurable: true, enumerable: true, writable: true })
    }
    for (const { path, args } of heard) at(chrome, path)?.addListener(...args)
    return `back in ${Math.round(performance.now() - started)} ms`
  }
  if (isPage) electron.onLiveAgain(bringBack)

  // Initialize APIs
  Object.keys(apiDefinitions).forEach((key: any) => {
    const apiName: keyof typeof chrome = key
    const baseApi = chrome[apiName] as any
    const definition = apiDefinitions[apiName]!

    // Allow APIs to opt-out of being available in this context.
    if (definition.shouldInject && !definition.shouldInject()) return

    const injectedApi = definition.factory(baseApi)

    // Factories can patch native-backed APIs in place to preserve identity.
    if (baseApi && injectedApi === baseApi) return

    Object.defineProperty(chrome, apiName, {
      value: injectedApi,
      enumerable: true,
      configurable: true,
    })
  })

  // Mirror `chrome` object to `browser` object
  if (browser && browser !== chrome) {
    Object.defineProperty(globalThis, 'browser', {
      value: chrome,
      enumerable: true,
      configurable: true,
    })
  }

  // Chord: turn on static declarativeNetRequest rulesets when the app asks,
  // at install or update. Chrome does this itself; Electron skips that step.
  const workerScope = (globalThis as any).ServiceWorkerGlobalScope
  if (!isContentScript && typeof workerScope === 'function' && globalThis instanceof workerScope) {
    electron.addListener('chord.enableStaticRulesets', (ids: unknown) => {
      const dnr = (chrome as any).declarativeNetRequest
      if (!dnr?.updateEnabledRulesets || !Array.isArray(ids) || ids.length === 0) return
      Promise.resolve(dnr.updateEnabledRulesets({ enableRulesetIds: ids })).catch((error: unknown) => {
        console.error('Enabling static rulesets failed', error)
      })
    })
  }

  // Do not freeze `chrome`: Electron may need to materialize native APIs
  // onto the same object again when an extension context is reloaded.

  void 0 // no return
}

/** Into an extension's own page or service worker. The bridge is handed over, never put in its world. */
export const injectIntoExtension = (extensionId: string) => {
  const bridge = bridgeFor(extensionId)
  // An offscreen document's, or a Manifest V2 background page's: one world for both.
  if (!process.contextIsolated) {
    mainWorldScript(false, bridge)
    return
  }
  try {
    ;(contextBridge as any).executeInMainWorld({ func: mainWorldScript, args: [false, bridge] })
  } catch (error) {
    console.error(`Adding the extension APIs failed (${extensionId})`)
    console.error(error)
  }
}

/**
 * Into a content script's world, as it's made, before the extension's own script runs there. Nothing can be handed to a
 * world but by a name in it, which stays, so what's there works once: for this script, which says the world's own ID.
 */
export const injectIntoContentScripts = (worldId: number) => {
  let claimed = false
  const claim = (extensionId: unknown) => {
    if (claimed) return undefined
    claimed = true
    if (typeof extensionId !== 'string' || !/^[a-p]{32}$/.test(extensionId)) return undefined
    return bridgeFor(extensionId)
  }
  try {
    contextBridge.exposeInIsolatedWorld(worldId, CLAIM, { claim })
    webFrame.executeJavaScriptInIsolatedWorld(worldId, [
      { code: `(${mainWorldScript})(true, undefined, ${JSON.stringify(CLAIM)});` },
    ])
  } catch (error) {
    console.error(`Adding the extension APIs failed (a content script's world, ${location.href})`)
    console.error(error)
  }
}
