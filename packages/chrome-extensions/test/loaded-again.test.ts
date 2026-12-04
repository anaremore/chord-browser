// Chord (#732): an extension taken out and loaded again in one go, as it's given more: what it set is kept through that one load, and its open
// pages are brought back. The whole library, with Electron's frames, workers and sessions stood in for. What a page does: extensions.spec.ts.
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Fn = (...args: unknown[]) => unknown
const shown = vi.hoisted(() => [] as { closed: boolean }[])
const electron = vi.hoisted(() => ({ handle: {} as Record<string, (...args: unknown[]) => unknown>, on: {} as Record<string, (...args: unknown[]) => unknown>, pages: [] as unknown[] }))
vi.mock('electron', () => ({
  app: { on() {}, getPath: () => '/nowhere', isReady: () => true },
  ipcMain: { handle: (c: string, f: Fn) => void (electron.handle[c] = f), on: (c: string, f: Fn) => void (electron.on[c] = f) },
  session: { defaultSession: {} },
  BaseWindow: { getAllWindows: () => [] },
  BrowserWindow: { getAllWindows: () => [] },
  Menu: class {},
  MenuItem: class {
    constructor(readonly options: { label?: string; click?: () => void }) {}
  },
  Notification: class {
    closed = false
    close = () => void (this.closed = true)
    on() {}
    once() {}
    show = () => void shown.push(this)
  },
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
  const extension = { id, manifest, path: import.meta.dirname, url: `chrome-extension://${id}/` }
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
  // Of those, one counts its documents for as long as it's open.
  return { contents, frame, sent, asked, event, listeners: () => ipc.listenerCount('crx-brought-back') + Math.max(0, contents.listenerCount('did-navigate') - 1), answers: (back: unknown, ask = asked().at(-1)) => void ipc.emit('crx-brought-back', {}, ask, back) }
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
  await call(its.event, A, 'browserAction.setTitle', { title: 'Its own' })
  await call(its.event, A, 'browserAction.setPopup', { popup: 'its.html' })
  await call(its.event, A, 'contextMenus.create', { id: 'm', title: 'Kept', contexts: ['all'] })
  await call(its.event, A, 'storage.session.set', { kept: 1 })
  await call(its.event, A, 'storage.session.setAccessLevel', { accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' })
  listen(its.event, A, 'permissions.onAdded')
  listen(worker(A), A, 'permissions.onAdded')
  return its
}
async function has(its: ReturnType<typeof page>) {
  const { text: badge, title, popup } = library.getActionState().actions.find((a) => a.id === A) ?? ({} as Record<string, undefined>)
  its.sent.length = workerSent.length = 0
  library.permissionsChanged(A, 'onAdded', { permissions: ['tabs'], origins: [] })
  await vi.advanceTimersByTimeAsync(0)
  const menus = (library as unknown as { api: { contextMenus: { menus: Map<string, Map<string, unknown>> } } }).api.contextMenus.menus
  return { badge, button: [title, popup?.split('/').at(-1)], menu: [...(menus.get(A)?.keys() ?? [])], session: loaded.has(A) ? await call(its.event, A, 'storage.session.get', null) : undefined, page: heard(its.sent), worker: heard(workerSent) }
}

describe('what it set', () => {
  it('is kept through a load that takes it out and puts it back. Its worker is another one, and listens for itself', async () => {
    const its = await set()
    const all = { badge: '7', button: ['Its own', 'its.html'], menu: ['m'], session: { kept: 1 }, page: 1, worker: 1 }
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
    expect(await has(its)).toEqual({ badge: undefined, button: ['Help', undefined], menu: [], session: {}, page: 0, worker: 0 })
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
    expect(await has(its)).toEqual({ badge: undefined, button: ['Help', undefined], menu: [], session: {}, page: 0, worker: 0 })
  })

  it.each<[string, boolean]>([
    ['it went by itself before the end, and Electron has it still: that goes, as at any other reload of its own (Opus’s N3 on #867)', false],
    ['…and is in again by then: it’s kept', true],
  ])('%s', async (_what, back) => {
    const its = await set()
    await library.loadAgain(A, async () => {
      takeOut(A)
      put(A)
      extensions().emit('extension-unloaded', {}, loaded.get(A))
      if (back) put(A)
    })
    if (!back) put(A)
    const { badge, menu, page } = await has(its)
    expect([badge, menu, page]).toEqual(back ? ['7', ['m'], 1] : [undefined, [], 0])
  })

  it('its content scripts are cut off, and what waited for a listener of the old one is dropped (#564)', async () => {
    const its = await set()
    await vi.advanceTimersByTimeAsync(1)
    const script = page(A)
    Object.assign(script.frame, { url: 'https://a.example/', origin: 'https://a.example' })
    listen(script.event, A, 'storage.session.onChanged')
    const changes = () => script.sent.filter(([channel]) => channel === 'crx-storage.session.onChanged').length
    await call(its.event, A, 'storage.session.set', { one: 1 })
    await vi.advanceTimersByTimeAsync(1)
    expect(changes()).toBe(1)
    let sent: unknown
    void library.dispatchRuntimeInstalled(A, { reason: 'install' } as never).then((is) => (sent = is))
    await library.loadAgain(A, async () => {
      takeOut(A)
      put(A)
    })
    await call(its.event, A, 'storage.session.set', { two: 2 })
    await vi.advanceTimersByTimeAsync(1)
    expect([changes(), sent]).toEqual([1, false])
  })

  it('a page main had forgotten, as its extension was loaded as ever before, says again what it listens for, and hears it once (Opus’s B2 on #867)', async () => {
    const its = await set()
    for (const tells of [1, 2]) {
      takeOut(A)
      put(A)
      expect((await has(its)).page).toBe(0)
      for (let i = 0; i < tells; i++) listen(its.event, A, 'permissions.onAdded')
      expect((await has(its)).page).toBe(1)
    }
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

describe('what it set with a permission it no longer has (Neon’s B1 on #867)', () => {
  type Inside = {
    ctx: {
      router: { rules(): Record<'handlers' | 'events', Record<string, { permission: string }>>; sendEvent(...args: unknown[]): void }
      permissions: { clicked: { has(id: string, tab: number, site: URL): boolean } }
      store: object
    }
    api: { runtime: { hosts: { open: Set<unknown> } } }
  }
  const inside = () => library as unknown as Inside
  const SITE = 'https://a.example/'
  const tab = () => Object.assign(new EventEmitter(), { id: 7, session, isDestroyed: () => false, getURL: () => SITE })
  type Tab = ReturnType<typeof tab>
  const items = (on: Tab) => library.getContextMenuItems(on as never, { mediaType: 'none', pageURL: SITE } as never) as unknown as { options: { label: string; click: () => void } }[]
  const clicked = () => inside().ctx.permissions.clicked.has(A, 7, new URL(SITE))
  const eventsOf = (permission: string) => Object.entries(inside().ctx.router.rules().events).flatMap(([name, rule]) => (rule.permission === permission ? [name] : []))
  const showing = (on: Tab) => Object.assign(inside().ctx.store, { getActiveTabOfCurrentWindow: () => on, tabDetailsCache: new Map([[7, { id: 7 }]]), getTabById: () => on })
  const loadAs = (...permissions: string[]) =>
    library.loadAgain(A, async () => {
      takeOut(A)
      put(A, { ...MANIFEST, permissions })
    })

  /** Each permission that anything in the library asks for: what's set with it, and what there is of that: with it, without it, and given again. */
  const rows: Record<string, { set(its: ReturnType<typeof page>, on: Tab): unknown; left(on: Tab): unknown; is: [unknown, unknown, unknown] }> = {
    contextMenus: {
      set: (its) => call(its.event, A, 'contextMenus.create', { id: 'm', title: 'Kept', contexts: ['all'] }),
      left: (on) => [items(on).map((i) => i.options.label), library.getActionMenuItems(A).length],
      is: [[['Kept'], 1], [[], 0], [[], 0]],
    },
    notifications: {
      set: (its) => call(its.event, A, 'notifications.create', 'n', { type: 'basic', title: 'N', message: 'n', iconUrl: 'data:image/png;base64,' }),
      left: () => shown.filter((n) => !n.closed).length,
      is: [1, 0, 0],
    },
    nativeMessaging: {
      set: (its) => void call(its.event, A, 'runtime.connectNative', '11111111-1111-1111-1111-111111111111', 'app.example').catch(() => undefined),
      left: () => inside().api.runtime.hosts.open.size,
      is: [1, 0, 0],
    },
    // Its own data, as `storage.local` is: out of its reach without the permission, and there again with it.
    storage: {
      set: (its) => call(its.event, A, 'storage.session.set', { kept: 1 }),
      left: () => call(page(A).event, A, 'storage.session.get', null).catch((error: Error) => error.message),
      is: [{ kept: 1 }, 'storage.session.get requires an extension with storage permissions', { kept: 1 }],
    },
    activeTab: {
      set: (_its, on) => library.activateAction(A, on as never, { x: 0, y: 0, width: 1, height: 1 }),
      left: clicked,
      is: [true, false, false],
    },
    // Nothing's kept for these but who listens, and that's asked as each is sent.
    cookies: { set: () => undefined, left: () => null, is: [null, null, null] },
    webNavigation: { set: () => undefined, left: () => null, is: [null, null, null] },
  }

  it('every permission is in the table', () => {
    const { handlers, events } = inside().ctx.router.rules()
    const asked = [...Object.values(handlers), ...Object.values(events)].map((rule) => rule.permission).filter((permission) => permission !== 'none')
    expect(Object.keys(rows).sort()).toEqual([...new Set([...asked, 'activeTab'])].sort())
  })

  it.each(Object.entries(rows))('%s', async (permission, { set: sets, left, is }) => {
    shown.length = 0
    takeOut(A)
    put(A, { ...MANIFEST, permissions: [permission] })
    const its = page(A)
    const on = tab()
    showing(on)
    for (const name of eventsOf(permission)) listen(its.event, A, name)
    /** What's there, and which of its events its page is told as each is sent. */
    const there = async () => {
      const what = await left(on)
      its.sent.length = 0
      for (const name of eventsOf(permission)) inside().ctx.router.sendEvent(A, name, {})
      return [what, its.sent.map(([channel]) => channel)]
    }
    const channels = eventsOf(permission).map((name) => `crx-${name}`)
    await sets(its, on)
    expect(await there()).toEqual([is[0], channels])
    await loadAs()
    expect(await there()).toEqual([is[1], []])
    await loadAs(permission)
    expect(await there()).toEqual([is[2], channels])
  })

  it('a notification whose icon is still being read as `notifications` goes isn’t shown', async () => {
    shown.length = 0
    takeOut(A)
    put(A, { ...MANIFEST, permissions: ['notifications'] })
    const create = () => call(page(A).event, A, 'notifications.create', 'n', { type: 'basic', title: 'N', message: 'n', iconUrl: 'loaded-again.test.ts' })
    await create()
    const second = expect(create()).rejects.toThrow('requires an extension with notifications permissions')
    await loadAs()
    await second
    expect(shown.length).toBe(1)
  })

  it('a menu that’s open as `contextMenus` goes: a click on its item says nothing, and gives no `activeTab`', async () => {
    takeOut(A)
    put(A, { ...MANIFEST, permissions: ['contextMenus', 'activeTab'] })
    const its = page(A)
    const on = tab()
    showing(on)
    listen(its.event, A, 'contextMenus.onClicked')
    await call(its.event, A, 'contextMenus.create', { id: 'm', title: 'Kept', contexts: ['all'] })
    const [item] = items(on)
    const click = () => {
      its.sent.length = 0
      item!.options.click()
      return [its.sent.length, clicked()]
    }
    expect(click()).toEqual([1, true])
    await loadAs('activeTab')
    expect(click()).toEqual([0, false])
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

  it('nor is one that was loaded again between, or opened after it was taken out: those have living APIs of their own (Opus’s S1 on #867)', async () => {
    const its = page(A)
    // What it did before counts for nothing.
    for (const before of [0, 1]) {
      for (let i = 0; i < before; i++) its.contents.emit('did-navigate')
      let late: ReturnType<typeof page>
      const { bringBack } = await library.loadAgain(A, async () => {
        takeOut(A)
        put(A)
        late = page(A)
      })
      its.contents.emit('did-navigate')
      expect([await bringBack(), its.asked(), late!.asked()]).toEqual([[], [], []])
      const left = (await again()).bringBack()
      for (const one of [its, late!]) one.answers(true)
      expect([await left, its.asked().length]).toEqual([[], 1])
      its.sent.length = 0
      electron.pages.pop()
    }
  })
})
