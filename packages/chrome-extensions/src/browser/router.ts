// Modified by Chord contributors, 2026-12-05: crx-scriptable, a frame's synchronous ask (#921). 2026-10-22: queueAndSendEvent() waits for the target extension's listener. 2026-12-03: who a message is from comes from its sender, every handler and event says what it needs, and listeners are a document's own. See CHORD-CHANGES.md in this package.
import { app, ipcMain, Session } from 'electron'
import debug from 'debug'
import { EventEmitter } from 'node:events'

import { senderOf, type Sender, type SenderEvent } from './sender'

// Shorten base64 encoded icons
const shortenValues = (k: string, v: any) =>
  typeof v === 'string' && v.length > 128 ? v.substr(0, 128) + '...' : v

debug.formatters.r = (value: any) => {
  return value ? JSON.stringify(value, shortenValues, '  ') : value
}

export type IpcEvent = Electron.IpcMainEvent | Electron.IpcMainServiceWorkerEvent
export type IpcInvokeEvent = Electron.IpcMainInvokeEvent | Electron.IpcMainServiceWorkerInvokeEvent
type IpcAnyEvent = IpcEvent | IpcInvokeEvent

const getSessionFromEvent = (event: IpcAnyEvent): Electron.Session => {
  if (event.type === 'service-worker') {
    return event.session
  } else {
    return event.sender.session
  }
}

const d = debug('electron-chrome-extensions:router')

interface RoutingDelegateObserver {
  session: Electron.Session
  onExtensionMessage(
    event: IpcInvokeEvent,
    from: Sender,
    claimedId: unknown,
    handlerName: string,
    ...args: any[]
  ): Promise<unknown>
  addListener(event: IpcAnyEvent, from: Sender, claimedId: unknown, eventName: string): void
  removeListener(event: IpcAnyEvent, from: Sender, claimedId: unknown, eventName: string): void
}

let gRoutingDelegate: RoutingDelegate

/**
 * Handles event routing IPCs and delivers them to the observer with the
 * associated session.
 *
 * Chord: each first asks who sent it (`senderOf`), before anything else of the sender's is read and before any `await`.
 * Anyone who isn't an extension, or a website's frame, gets nothing.
 */
class RoutingDelegate {
  static get() {
    return gRoutingDelegate || (gRoutingDelegate = new RoutingDelegate())
  }

  private sessionMap: WeakMap<Session, RoutingDelegateObserver> = new WeakMap()
  private workers: WeakSet<any> = new WeakSet()

  private constructor() {
    ipcMain.handle('crx-msg', this.onRouterMessage)
    ipcMain.on('crx-add-listener', this.onAddListener)
    ipcMain.on('crx-remove-listener', this.onRemoveListener)
    ipcMain.on('crx-scriptable', this.onScriptable)
  }

  addObserver(observer: RoutingDelegateObserver) {
    this.sessionMap.set(observer.session, observer)

    const maybeListenForWorkerEvents = ({
      runningStatus,
      versionId,
    }: Electron.Event<Electron.ServiceWorkersRunningStatusChangedEventParams>) => {
      if (runningStatus !== 'starting') return

      const serviceWorker = (observer.session as any).serviceWorkers.getWorkerFromVersionID(
        versionId,
      )
      if (
        serviceWorker?.scope?.startsWith('chrome-extension://') &&
        !this.workers.has(serviceWorker)
      ) {
        d(`listening to service worker [versionId:${versionId}, scope:${serviceWorker.scope}]`)
        this.workers.add(serviceWorker)
        serviceWorker.ipc.handle('crx-msg', this.onRouterMessage)
        serviceWorker.ipc.on('crx-add-listener', this.onAddListener)
        serviceWorker.ipc.on('crx-remove-listener', this.onRemoveListener)
      }
    }
    observer.session.serviceWorkers.on('running-status-changed', maybeListenForWorkerEvents)
  }

  private onRouterMessage = async (
    event: IpcInvokeEvent,
    claimedId: unknown,
    handlerName: string,
    ...args: any[]
  ) => {
    const from = senderOf(event as SenderEvent)
    const observer = from && this.sessionMap.get(getSessionFromEvent(event))
    if (!observer) throw new Error('Not an extension')
    d(`received '${handlerName}'`, args)
    return observer.onExtensionMessage(event, from, claimedId, handlerName, ...args)
  }

  /**
   * Chord (#921 r1): `tabs.scriptable`, asked by a frame that waits for it (renderer/index.ts' `scriptableNow`). Its answer
   * is true or false, and false for anything refused or failed.
   */
  private onScriptable = (event: Electron.IpcMainEvent, claimedId: unknown, tabId: unknown) => {
    const from = senderOf(event as SenderEvent)
    const observer = from && this.sessionMap.get(getSessionFromEvent(event))
    if (!observer) {
      event.returnValue = false
      return
    }
    observer.onExtensionMessage(event as unknown as IpcInvokeEvent, from, claimedId, 'tabs.scriptable', tabId).then(
      (ok) => void (event.returnValue = ok === true),
      () => void (event.returnValue = false),
    )
  }

  // Chord: these have no answer, so one that's refused is ignored: thrown here, it would be an error in main.
  private onAddListener = (event: IpcAnyEvent, claimedId: unknown, eventName: string) => {
    const from = senderOf(event as SenderEvent)
    if (from) this.sessionMap.get(getSessionFromEvent(event))?.addListener(event, from, claimedId, eventName)
  }

  private onRemoveListener = (event: IpcAnyEvent, claimedId: unknown, eventName: string) => {
    const from = senderOf(event as SenderEvent)
    if (from) this.sessionMap.get(getSessionFromEvent(event))?.removeListener(event, from, claimedId, eventName)
  }
}

export type ExtensionSender = Electron.WebContents | Electron.ServiceWorkerMain

type ExtendedExtension = Omit<Electron.Extension, 'manifest'> & {
  manifest: chrome.runtime.Manifest
}

export type ExtensionEvent =
  | { type: 'frame'; sender: Electron.WebContents; frame: Electron.WebFrameMain; extension: ExtendedExtension }
  | { type: 'service-worker'; sender: Electron.ServiceWorkerMain; extension: ExtendedExtension }

export type HandlerCallback = (event: ExtensionEvent, ...args: any[]) => any

export type ManifestPermission = NonNullable<chrome.permissions.Permissions['permissions']>[number]

/**
 * Chord: what a handler, or an event, needs of an extension. Each says it, and one that doesn't can't be made: `none` is an
 * answer, never a default.
 */
export interface Rule {
  /** The permission its manifest needs, or one it was given since. */
  permission: ManifestPermission | 'none'
  /**
   * Whether the extension's content scripts may too. Asked each time. Without it, only its own pages and service worker.
   * Which extension a content script is of is its word alone, so this is for what an extension has opened to them.
   */
  content?: (extensionId: string) => boolean
  /**
   * Its answer, or what it sends, has tabs in it, each as the extension may see it (`permissions.tabFor`). Said for the test
   * that runs each as an extension with no permissions (`test/tab-access.test.ts`).
   */
  tabs?: true
}

interface Handler {
  callback: HandlerCallback
  rule: Rule
}

/** e.g. 'tabs.query' */
type EventName = string

type HandlerMap = Map<EventName, Handler>

/** A listener: an extension's, in one document (its frame, with the origin it had) or in its service worker. */
type FrameEventListener = {
  type: 'frame'
  extensionId: string
  context: Sender['context']
  host: Electron.WebContents
  frame: Electron.WebFrameMain
  origin: string
}
type SWEventListener = { type: 'service-worker'; extensionId: string; context: 'extension' }
type EventListener = FrameEventListener | SWEventListener

const getHostId = (host: FrameEventListener['host']) => host.id
const getHostUrl = (host: FrameEventListener['host']) => host.getURL?.()

const eventListenerEquals = (a: EventListener) => (b: EventListener) => {
  if (a === b) return true
  if (a.extensionId !== b.extensionId) return false
  if (a.type !== b.type) return false
  if (a.type === 'frame' && b.type === 'frame') {
    return a.host === b.host && a.frame === b.frame && a.origin === b.origin
  }
  return true
}

/** Whether a listener's document is still there. A service worker is started to hear its events. */
const isThere = (listener: EventListener) => {
  if (listener.type === 'service-worker') return true
  try {
    const { host, frame, origin } = listener
    return !host.isDestroyed() && !frame.isDestroyed() && !frame.detached && frame.origin === origin
  } catch {
    return false
  }
}

export class ExtensionRouter {
  private internalEmitter: EventEmitter

  private handlers: HandlerMap = new Map()
  /** Chord: what each event needs of an extension to hear it. */
  private events: Map<EventName, Rule> = new Map()
  private listeners: Map<EventName, EventListener[]> = new Map()
  /** Pages whose end is watched for their listeners. */
  private observedHosts: WeakSet<Electron.WebContents> = new WeakSet()

  /** Chord: what each extension was given. Nothing, until it's there. */
  permissions?: { has(extensionId: string, permission: ManifestPermission): boolean }

  /** Chord (#732): extensions taken out and loaded again in one go, as they're given more or have it taken back. */
  private loadingAgain = new Set<string>()
  /** Of those, the ones that are out now. One that went by itself is still among Electron's for a while. */
  private outNow = new Set<string>()
  private goneCallbacks: ((extensionId: string) => void)[] = []

  /** Chord: told as an extension is gone, for what it had set to go with it. Not as it's only being loaded again. */
  onGone(callback: (extensionId: string) => void) {
    this.goneCallbacks.push(callback)
  }

  isLoadingAgain(extensionId: string) {
    return this.loadingAgain.has(extensionId)
  }

  /**
   * Chord (#732): `load` takes an extension out and loads it again. What it set (its menus, its button, `storage.session`, what its open pages listen
   * for) is kept through that, for this one load: if the extension isn't there at the end, all of it goes.
   */
  async keepThrough<T>(extensionId: string, load: () => Promise<T>): Promise<T> {
    if (this.loadingAgain.has(extensionId)) throw new Error(`${extensionId} is being loaded again already`)
    this.loadingAgain.add(extensionId)
    try {
      return await load()
    } finally {
      this.loadingAgain.delete(extensionId)
      const sessionExtensions = this.session.extensions || this.session
      if (this.outNow.delete(extensionId) || !sessionExtensions.getExtension(extensionId)) this.gone(extensionId)
    }
  }

  private gone(extensionId: string) {
    this.filterListeners((listener) => listener.extensionId !== extensionId)
    for (const callback of this.goneCallbacks) callback(extensionId)
  }

  /**
   * Collection of all extension hosts in the session.
   *
   * Currently the router has no ability to wake up non-persistent background
   * scripts to deliver events. For now we just hold a reference to them to
   * prevent them from being terminated.
   */
  private extensionHosts: Set<Electron.WebContents> = new Set()

  private extensionWorkers: Set<any> = new Set()

  constructor(
    public session: Electron.Session,
    private delegate: RoutingDelegate = RoutingDelegate.get(),
  ) {
    this.internalEmitter = new EventEmitter()

    this.delegate.addObserver(this)

    const sessionExtensions = session.extensions || session
    sessionExtensions.on('extension-unloaded', (event, extension) => {
      // Chord (#732): its open pages stay, and go on listening. Its worker's and its content scripts' listeners are over.
      if (this.loadingAgain.has(extension.id)) this.outNow.add(extension.id)
      if (this.loadingAgain.has(extension.id))
        this.filterListeners(
          (listener) =>
            listener.extensionId !== extension.id ||
            (listener.type === 'frame' && listener.context === 'extension'),
        )
      else this.gone(extension.id)
      // Chord (#564): its events still waiting for a listener go with it, never to a later load of the same ID.
      this.dropWaiting(extension.id)
    })

    sessionExtensions.on('extension-loaded', (_event, extension) => void this.outNow.delete(extension.id))

    app.on('web-contents-created', (event, webContents) => {
      if (webContents.session === this.session && webContents.getType() === 'backgroundPage') {
        d(`storing reference to background host [url:'${webContents.getURL()}']`)
        this.extensionHosts.add(webContents)
      }
    })

    session.serviceWorkers.on(
      'running-status-changed' as any,
      ({ runningStatus, versionId }: any) => {
        if (runningStatus !== 'starting') return

        const serviceWorker = (session as any).serviceWorkers.getWorkerFromVersionID(versionId)
        if (!serviceWorker) return

        const { scope } = serviceWorker
        if (!scope.startsWith('chrome-extension:')) return

        if (this.extensionHosts.has(serviceWorker)) {
          d('%s running status changed to %s', scope, runningStatus)
        } else {
          d(`storing reference to background service worker [url:'${scope}']`)
          this.extensionWorkers.add(serviceWorker)
        }
      },
    )
  }

  private filterListeners(predicate: (listener: EventListener) => boolean) {
    for (const [eventName, listeners] of this.listeners) {
      const filteredListeners = listeners.filter(predicate)
      const delta = listeners.length - filteredListeners.length

      if (filteredListeners.length > 0) {
        this.listeners.set(eventName, filteredListeners)
      } else {
        this.listeners.delete(eventName)
      }

      if (delta > 0) {
        d(`removed ${delta} listener(s) for '${eventName}'`)
      }
    }
  }

  private observeListenerHost(host: FrameEventListener['host']) {
    if (this.observedHosts.has(host)) return
    this.observedHosts.add(host)
    const hostId = getHostId(host)
    d(`observing listener [id:${hostId}, url:'${getHostUrl(host)}']`)
    host.once('destroyed', () => {
      d(`extension host destroyed [id:${hostId}]`)
      this.filterListeners((listener) => listener.type !== 'frame' || listener.host !== host)
    })
  }

  /**
   * Chord: the extension a message is for: its sender's own. A content script's is the one it says, as nothing else tells,
   * which is why so little is open to them (`Rule.content`). Null for none loaded, or a page that says another's.
   */
  private extensionFor(from: Sender, claimedId: unknown): ExtendedExtension | null {
    if (from.context === 'extension' && claimedId !== from.extensionId) return null
    if (typeof claimedId !== 'string') return null
    const sessionExtensions = this.session.extensions || this.session
    return (sessionExtensions.getExtension(claimedId) as ExtendedExtension | null) ?? null
  }

  /** Chord: whether an extension, in this context, has what a rule asks. */
  private allows(rule: Rule, extensionId: string, context: Sender['context']) {
    if (context === 'content' && !rule.content?.(extensionId)) return false
    return rule.permission === 'none' || Boolean(this.permissions?.has(extensionId, rule.permission))
  }

  private listenerOf(event: IpcAnyEvent, from: Sender, extensionId: string): EventListener | null {
    if (event.type === 'service-worker') return { type: 'service-worker', extensionId, context: 'extension' }
    const frame = event.senderFrame
    if (!frame) return null
    return { type: 'frame', extensionId, context: from.context, host: event.sender, frame, origin: frame.origin }
  }

  /**
   * Chord: one it has no right to is kept all the same if it may have it later, and asked again at each send: a content
   * script can listen for changes before its extension opens them to it. One nothing sends is ignored.
   */
  addListener(event: IpcAnyEvent, from: Sender, claimedId: unknown, eventName: string) {
    const extension = this.extensionFor(from, claimedId)
    const rule = this.events.get(eventName)
    if (!extension || !rule || (from.context === 'content' && !rule.content)) return
    const extensionId = extension.id
    const listener = this.listenerOf(event, from, extensionId)
    if (!listener) return

    const { listeners } = this
    if (!listeners.has(eventName)) {
      listeners.set(eventName, [])
    }

    const eventListeners = listeners.get(eventName)!
    const existingEventListener = eventListeners.find(eventListenerEquals(listener))

    if (existingEventListener) {
      d(`ignoring existing '${eventName}' event listener for ${extensionId}`)
    } else {
      d(`adding '${eventName}' event listener for ${extensionId}`)
      eventListeners.push(listener)
      if (listener.type === 'frame') {
        this.observeListenerHost(listener.host)
      }
      this.internalEmitter.emit('new-listener', extensionId, eventName)
    }
  }

  removeListener(event: IpcAnyEvent, from: Sender, claimedId: unknown, eventName: string) {
    const extension = this.extensionFor(from, claimedId)
    const eventListeners = this.listeners.get(eventName)
    const listener = extension && this.listenerOf(event, from, extension.id)
    if (!listener || !eventListeners) return

    const index = eventListeners.findIndex(eventListenerEquals(listener))

    if (index >= 0) {
      d(`removing '${eventName}' event listener for ${extension.id}`)
      eventListeners.splice(index, 1)
    }

    if (eventListeners.length === 0) {
      this.listeners.delete(eventName)
    }
  }

  private getHandler(handlerName: string) {
    const handler = this.handlers.get(handlerName)
    if (!handler) {
      throw new Error(`${handlerName} is not a registered handler`)
    }

    return handler
  }

  async onExtensionMessage(
    event: IpcInvokeEvent,
    from: Sender,
    claimedId: unknown,
    handlerName: string,
    ...args: any[]
  ) {
    const extension = this.extensionFor(from, claimedId)
    if (!extension) {
      throw new Error(`${handlerName} was sent from an unknown extension context`)
    }

    const { rule, callback } = this.getHandler(handlerName)
    if (from.context === 'content' && !rule.content?.(extension.id)) {
      throw new Error(
        rule.content
          ? 'Access to storage is not allowed from this context.'
          : `${handlerName} isn't available to content scripts`,
      )
    }
    if (!this.allows(rule, extension.id, from.context)) {
      throw new Error(`${handlerName} requires an extension with ${rule.permission} permissions`)
    }

    const frame = event.type === 'frame' ? event.senderFrame : null
    if (event.type === 'frame' && !frame) throw new Error(`${handlerName}: its page is gone`)
    const extEvent: ExtensionEvent =
      event.type === 'frame'
        ? { type: event.type, sender: event.sender, frame: frame!, extension }
        : { type: event.type, sender: event.serviceWorker, extension }

    const result = await callback(extEvent, ...args)

    d(`${handlerName} result: %r`, result)

    return result
  }

  /** Returns a callback to register API handlers for the given context. Chord: each with what it needs. */
  apiHandler() {
    return (name: string, callback: HandlerCallback, rule: Rule) => {
      if (!rule?.permission) throw new Error(`${name} doesn't say which permission it needs`)
      this.handlers.set(name, { callback, rule })
    }
  }

  /** Chord: as `apiHandler`, for events: one that isn't declared is never sent. */
  apiEvents() {
    return (names: string | readonly string[], rule: Rule) => {
      for (const name of typeof names === 'string' ? [names] : names) {
        if (!rule?.permission) throw new Error(`${name} doesn't say which permission it needs`)
        this.events.set(name, rule)
      }
    }
  }

  /** Chord: every handler and event, with what it needs (for the test that each says it). */
  rules(): { handlers: Record<string, Rule>; events: Record<string, Rule> } {
    return {
      handlers: Object.fromEntries([...this.handlers].map(([name, { rule }]) => [name, rule])),
      events: Object.fromEntries(this.events),
    }
  }

  async waitForListener(
    targetExtensionId: string | undefined,
    targetEventName: string | undefined,
    signal?: AbortSignal,
  ) {
    return new Promise<void>((resolve) => {
      const done = () => {
        this.internalEmitter.removeListener('new-listener', handler)
        signal?.removeEventListener('abort', done)
        resolve()
      }
      const handler = (extensionId: string, eventName: string) => {
        const passExtensionId = targetExtensionId === undefined || extensionId === targetExtensionId
        const passEventName = targetEventName === undefined || eventName === targetEventName
        if (passExtensionId && passEventName) done()
      }
      if (signal?.aborted) return resolve()
      this.internalEmitter.addListener('new-listener', handler)
      signal?.addEventListener('abort', done, { once: true })
    })
  }

  /** Chord (#564): each extension's events waiting for its listener, so they can be dropped when it unloads. */
  private waiting: Map<string, Set<AbortController>> = new Map()

  private dropWaiting(extensionId: string) {
    const waits = this.waiting.get(extensionId)
    if (!waits) return
    this.waiting.delete(extensionId)
    for (const wait of waits) wait.abort()
  }

  /**
   * Whether the extension loaded now has a service worker (by its manifest); one that's out has none, and one whose manifest can't
   * be read counts as having one.
   */
  private hasWorker(extensionId: string): boolean {
    try {
      const extension = (this.session.extensions || this.session).getExtension(extensionId)
      if (!extension) return false
      const manifest = extension.manifest as { background?: { service_worker?: unknown } } | undefined
      return !manifest || typeof manifest.background?.service_worker === 'string'
    } catch {
      return true
    }
  }

  async queueAndSendEvent(
    targetExtensionId: string | undefined,
    eventName: string,
    ...args: any[]
  ) {
    const { listeners } = this
    // Chord: wait for the target extension's own listener. Another extension's listener for
    // the same event used to end the wait, and the event was then sent to no one.
    // Chord (#867): an extension with a worker hears onInstalled once its worker listens. A page of its kept through its
    // load again (#732) still listens, and hears it too, but doesn't end the wait for the new worker.
    const workerOnly = eventName === 'runtime.onInstalled' && targetExtensionId !== undefined && this.hasWorker(targetExtensionId)
    const hasTargetListener = () =>
      (listeners.get(eventName) ?? []).some(
        (listener) =>
          (targetExtensionId === undefined || listener.extensionId === targetExtensionId) &&
          (!workerOnly || listener.type === 'service-worker') &&
          isThere(listener),
      )

    if (!hasTargetListener()) {
      // Chord (#564): dropped if the extension unloads first, never kept for a later load of the same ID; then the
      // event wasn't sent (false).
      const wait = new AbortController()
      const key = targetExtensionId ?? ''
      if (targetExtensionId !== undefined) {
        const waits = this.waiting.get(key) ?? new Set()
        waits.add(wait)
        this.waiting.set(key, waits)
      }
      try {
        while (!hasTargetListener()) {
          await this.waitForListener(targetExtensionId, eventName, wait.signal)
          if (wait.signal.aborted) return false
        }
      } finally {
        const waits = this.waiting.get(key)
        waits?.delete(wait)
        if (waits && waits.size === 0) this.waiting.delete(key)
      }
    }

    return await this.sendEventAsync(targetExtensionId, eventName, ...args)
  }

  /**
   * Sends extension event to the host for the given extension ID if it
   * registered a listener for it.
   */
  sendEvent(targetExtensionId: string | undefined, eventName: string, ...args: any[]) {
    this.sendEventAsync(targetExtensionId, eventName, ...args)
  }

  /**
   * Chord: to each listener's own document, if it's still there, and only if its extension may hear it now. The extension's
   * ID goes first: two extensions' content scripts in one page hear on the same channel.
   */
  async sendEventAsync(targetExtensionId: string | undefined, eventName: string, ...args: any[]) {
    const rule = this.events.get(eventName)
    if (!rule) {
      console.error(`The extension event '${eventName}' doesn't say what it needs, so it isn't sent`)
      return false
    }

    if (this.listeners.get(eventName)?.some((listener) => !isThere(listener))) this.filterListeners(isThere)
    const eventListeners = this.listeners.get(eventName)
    const ipcName = `crx-${eventName}`

    if (!eventListeners || eventListeners.length === 0) {
      // Ignore events with no listeners
      return true
    }

    let sentCount = 0
    let allListenersSuccessful = true
    const promises: Promise<void>[] = []
    for (const listener of [...eventListeners]) {
      const { type, extensionId, context } = listener

      if (targetExtensionId && targetExtensionId !== extensionId) {
        continue
      }
      if (!this.allows(rule, extensionId, context)) continue

      if (type === 'service-worker') {
        const scope = `chrome-extension://${extensionId}/`
        const promise = this.session.serviceWorkers
          .startWorkerForScope(scope)
          .then((serviceWorker) => {
            serviceWorker.send(ipcName, extensionId, ...args)
          })
          .catch((error) => {
            d('failed to send %s to %s', eventName, extensionId)
            console.error(error)
            allListenersSuccessful = false
          })
        promises.push(promise)
      } else {
        try {
          listener.frame.send(ipcName, extensionId, ...args)
        } catch (error) {
          d('failed to send %s to %s', eventName, extensionId, error)
          allListenersSuccessful = false
        }
      }

      sentCount++
    }

    await Promise.all(promises)

    d(`sent '${eventName}' event to ${sentCount} listeners`)
    return allListenersSuccessful
  }

  /** Chord: to each extension that listens, what `argsFor` gives it; nothing for null. For what not every extension may see. */
  sendToEach(eventName: string, argsFor: (extensionId: string) => any[] | null) {
    for (const id of new Set((this.listeners.get(eventName) ?? []).map((listener) => listener.extensionId))) {
      const args = argsFor(id)
      if (args) this.sendEvent(id, eventName, ...args)
    }
  }

  /** Broadcasts extension event to all extension hosts listening for it. */
  broadcastEvent(eventName: string, ...args: any[]) {
    this.sendEvent(undefined, eventName, ...args)
  }
}
