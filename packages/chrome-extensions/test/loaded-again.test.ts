// Chord (#732): an extension taken out and loaded again in one go, as it's given more: what it set is kept through that one load, and its open
// pages are brought back. The whole library, with Electron's frames, workers and sessions stood in for. What a page does: extensions.spec.ts.
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Fn = (...args: unknown[]) => unknown
const electron = vi.hoisted(() => ({ handle: {} as Record<string, (...args: unknown[]) => unknown>, on: {} as Record<string, (...args: unknown[]) => unknown>, pages: [] as unknown[] }))
vi.mock('electron', () => ({
  app: { on() {}, getPath: () => '/nowhere', isReady: () => true },
  ipcMain: { handle: (c: string, f: Fn) => void (electron.handle[c] = f), on: (c: string, f: Fn) => void (electron.on[c] = f) },
  session: { defaultSession: {} },
  BaseWindow: { getAllWindows: () => [] },
  BrowserWindow: { getAllWindows: () => [] },
  Menu: class {},
  MenuItem: class {
    constructor(readonly options: { label?: string }) {}
  },
  Notification: class {},
  nativeImage: {},
  webContents: { getAllWebContents: () => electron.pages },
  webFrameMain: {},
}))
const { ElectronChromeExtensions } = await import('../src/browser')

const [A, B] = ['a'.repeat(32), 'b'.repeat(32)] as [string, string]
const MANIFEST = { manifest_version: 3, name: 'Page Helper', permissions: ['storage', 'contextMenus'], optional_permissions: ['tabs'], action: { default_title: 'Help' } }
let loaded: Map<string, { id: string; manifest: object }>
let session: EventEmitter & Record<string, unknown>
let library: InstanceType<typeof ElectronChromeExtensions>
let workerSent: unknown[][]

const extensions = () => session['extensions'] as EventEmitter
const takeOut = (id: string) => {
  const was = loaded.get(id)
  if (loaded.delete(id)) extensions().emit('extension-unloaded', {}, was)
}
const put = (id: string, manifest: object = MANIFEST) => {
  const extension = { id, manifest, path: '/x', url: `chrome-extension://${id}/` }
  loaded.set(id, extension)
  extensions().emit('extension-loaded', {}, extension)
}
/** A page of an extension's, at the top of its `webContents`, and what's sent to it. */
const page = (id: string, of: unknown = session) => {
  const ipc = new EventEmitter()
  const sent: unknown[][] = []
  const frame = { url: `chrome-extension://${id}/p.html`, origin: `chrome-extension://${id}`, detached: false, isDestroyed: () => false, ipc, send: (...args: unknown[]) => void sent.push(args) }
  const contents = Object.assign(new EventEmitter(), { session: of, mainFrame: frame, gone: false, isDestroyed: () => contents.gone, getURL: () => frame.url })
  electron.pages.push(contents)
  const event = { type: 'frame', sender: contents, senderFrame: frame }
  const asked = () => sent.filter(([channel]) => channel === 'crx-loaded-again').map(([, ask]) => ask)
  return { contents, frame, sent, asked, event, listeners: () => ipc.listenerCount('crx-brought-back') + contents.listenerCount('did-navigate'), answers: (back: unknown, ask = asked().at(-1)) => void ipc.emit('crx-brought-back', {}, ask, back) }
}
const worker = (id: string) => ({ type: 'service-worker', session, serviceWorker: { scope: `chrome-extension://${id}/` } })
const call = (event: unknown, id: string, name: string, ...args: unknown[]) => electron.handle['crx-msg']!(event, id, name, ...args) as Promise<unknown>
const listen = (event: unknown, id: string, name: string) => electron.on['crx-add-listener']!(event, id, name)
const heard = (sent: unknown[][]) => sent.filter(([channel]) => channel === 'crx-permissions.onAdded').length

beforeEach(() => {
  vi.useFakeTimers()
  electron.pages.length = 0
  loaded = new Map()
  workerSent = []
  session = Object.assign(new EventEmitter(), {
    extensions: Object.assign(new EventEmitter(), { getExtension: (id: string) => loaded.get(id) ?? null, getAllExtensions: () => [...loaded.values()] }),
    cookies: new EventEmitter(),
    serviceWorkers: Object.assign(new EventEmitter(), { startWorkerForScope: async () => ({ send: (...args: unknown[]) => void workerSent.push(args) }) }),
    registerPreloadScript() {},
  })
  library = new ElectronChromeExtensions({ license: 'GPL-3.0', session: session as never, preloadPath: import.meta.filename })
  put(A)
})
afterEach(() => vi.useRealTimers())

/** What it sets: its button's badge, a menu item, `storage.session` opened to its content scripts, and what its page and its worker listen for. */
async function set() {
  const its = page(A)
  await call(its.event, A, 'browserAction.setBadgeText', { text: '7' })
  await call(its.event, A, 'contextMenus.create', { id: 'm', title: 'Kept', contexts: ['all'] })
  await call(its.event, A, 'storage.session.set', { kept: 1 })
  await call(its.event, A, 'storage.session.setAccessLevel', { accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' })
  listen(its.event, A, 'permissions.onAdded')
  listen(worker(A), A, 'permissions.onAdded')
  return its
}
async function has(its: ReturnType<typeof page>) {
  const badge = library.getActionState().actions.find((a) => a.id === A)?.text
  its.sent.length = workerSent.length = 0
  library.permissionsChanged(A, 'onAdded', { permissions: ['tabs'], origins: [] })
  await vi.advanceTimersByTimeAsync(0)
  const menus = (library as unknown as { api: { contextMenus: { menus: Map<string, Map<string, unknown>> } } }).api.contextMenus.menus
  return { badge, menu: [...(menus.get(A)?.keys() ?? [])], session: loaded.has(A) ? await call(its.event, A, 'storage.session.get', null) : undefined, page: heard(its.sent), worker: heard(workerSent) }
}

describe('what it set', () => {
  it('is kept through a load that takes it out and puts it back. Its worker is another one, and listens for itself', async () => {
    const its = await set()
    const all = { badge: '7', menu: ['m'], session: { kept: 1 }, page: 1, worker: 1 }
    expect(await has(its)).toEqual(all)
    const { loaded: answer } = await library.loadAgain(A, async () => {
      takeOut(A)
      await vi.advanceTimersByTimeAsync(5)
      put(A, { ...MANIFEST, permissions: [...MANIFEST.permissions, 'tabs'] })
      return 'yes'
    })
    expect([answer, await has(its)]).toEqual(['yes', { ...all, worker: 0 }])
    // For that load alone: taken out later, it all goes.
    takeOut(A)
    put(A)
    expect(await has(its)).toEqual({ badge: undefined, menu: [], session: {}, page: 0, worker: 0 })
  })

  it.each<[string, () => void | Promise<void>]>([
    ['it isn’t put back', () => undefined],
    ['the load fails', () => Promise.reject(new Error('It won’t load.'))],
  ])('goes if it isn’t there at the end: %s', async (_what, ends) => {
    const its = await set()
    await library.loadAgain(A, async () => {
      takeOut(A)
      await ends()
    }).catch(() => undefined)
    put(A)
    expect(await has(its)).toEqual({ badge: undefined, menu: [], session: {}, page: 0, worker: 0 })
  })

  it('another’s goes as ever while one is loaded again, and one isn’t loaded again twice at once', async () => {
    const its = await set()
    put(B)
    const other = page(B)
    await call(other.event, B, 'contextMenus.create', { id: 'b', title: 'B', contexts: ['all'] })
    await library.loadAgain(A, async () => {
      takeOut(A)
      takeOut(B)
      await expect(library.loadAgain(A, async () => undefined)).rejects.toThrow('again already')
      put(A)
      put(B)
    })
    const menus = (library as unknown as { api: { contextMenus: { menus: Map<string, unknown> } } }).api.contextMenus.menus
    expect([[...menus.keys()], (await has(its)).page]).toEqual([[A], 1])
  })
})

describe('its open pages', () => {
  const again = () =>
    library.loadAgain(A, async () => {
      takeOut(A)
      put(A)
    })

  it('are asked once its load is over, and those that can’t be brought back are what’s said', async () => {
    const [back, cant, quiet] = [page(A), page(A), page(A)]
    // Another extension's, and the same one's in another session.
    const others = [page(B), page(A, {})]
    const { bringBack } = await again()
    expect(back.asked()).toEqual([])
    const left = bringBack()
    back.answers(true)
    cant.answers(false)
    await vi.advanceTimersByTimeAsync(5_900)
    let said: unknown
    void left.then((pages) => (said = pages))
    await vi.advanceTimersByTimeAsync(0)
    expect(said).toBeUndefined()
    await vi.advanceTimersByTimeAsync(200)
    expect(said).toEqual([cant.contents, quiet.contents])
    expect([others.map((o) => o.asked()), [back, cant, quiet].map((p) => p.listeners())]).toEqual([[[], []], [0, 0, 0]])
  })

  it('an answer counts for what was asked: not an earlier one’s, nor one that isn’t a yes', async () => {
    const its = page(A)
    const first = (await again()).bringBack()
    const [one] = its.asked()
    its.answers(true)
    expect(await first).toEqual([])
    const second = (await again()).bringBack()
    its.answers(true, one)
    its.answers('true')
    expect([await second, its.asked().length]).toEqual([[its.contents], 2])
  })

  it.each<[string, (its: ReturnType<typeof page>) => void]>([
    ['it goes to another page', ({ contents }) => void contents.emit('did-navigate')],
    ['it closes', ({ contents }) => ((contents.gone = true), void contents.emit('destroyed'))],
  ])('%s as it’s waited for: nothing’s left of it to bring back', async (_what, happens) => {
    const its = page(A)
    const left = (await again()).bringBack()
    happens(its)
    expect(await left).toEqual([])
  })

  it('one that went between is never asked', async () => {
    const its = page(A)
    const { bringBack } = await again()
    its.frame.origin = 'https://a.example'
    expect([await bringBack(), its.asked()]).toEqual([[], []])
  })
})
