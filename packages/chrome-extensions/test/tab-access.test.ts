// Chord (#743): a tab's address, title and icon are for an extension with `tabs`, or access to that site. The whole library,
// with a made-up Electron under it: every answer, and every event, as each kind of extension gets it.
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const live = vi.hoisted(() => ({ contents: new Map<number, unknown>(), windows: [] as unknown[] }))
vi.mock('electron', () => ({
  app: { on() {}, getPath: () => '/nowhere', isReady: () => true },
  ipcMain: { handle() {}, on() {} },
  session: { defaultSession: {} },
  BaseWindow: { getAllWindows: () => live.windows },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  Menu: class {
    append() {}
  },
  MenuItem: class {
    constructor(options: object) {
      Object.assign(this, options)
    }
  },
  Notification: class {},
  nativeImage: { createFromPath: () => ({ isEmpty: () => false, resize: () => ({}) }) },
  webContents: { fromId: (id: number) => live.contents.get(id) },
  webFrameMain: { fromId: () => undefined },
}))
const { ElectronChromeExtensions } = await import('../src/browser')
const { ClickedTabs } = await import('../src/browser/api/tab-access')

const NONE = 'a'.repeat(32)
const SITE = 'b'.repeat(32)
const TABS = 'c'.repeat(32)
const CLICKED = 'd'.repeat(32)
const ALL = 'e'.repeat(32)
const MANIFESTS: Record<string, object> = {
  [NONE]: { permissions: ['contextMenus'] },
  // Its content scripts run everywhere, which isn't access to the tab, as in Chrome.
  [SITE]: { permissions: ['contextMenus'], host_permissions: ['https://*.have.test/*'], content_scripts: [{ matches: ['https://*/*'], js: ['a.js'] }] },
  [TABS]: { permissions: ['contextMenus', 'tabs'] },
  [CLICKED]: { permissions: ['contextMenus', 'activeTab'] },
  [ALL]: { permissions: ['contextMenus'], host_permissions: ['<all_urls>'] },
}
const extensions = Object.entries(MANIFESTS).map(([id, manifest]) => ({ id, name: `x-${id[0]}`, path: '/nowhere', url: `chrome-extension://${id}/`, manifest: { manifest_version: 3, name: id[0], action: {}, ...manifest } }))

/** A tab, or a window with some, as an extension gets it. */
interface Got {
  id?: number
  url?: string
  title?: string
  favIconUrl?: string
  tabs?: Got[]
}
type Rules = Record<string, { permission: string; tabs?: true }>
/** What's used here of the library's inside. */
interface Inside {
  ctx: {
    session: { extensions: EventEmitter }
    router: {
      rules(): { handlers: Rules; events: Rules }
      addListener(event: object, from: object, id: string, name: string): void
      onExtensionMessage(event: object, from: object, id: string, name: string, ...args: unknown[]): Promise<unknown>
    }
  }
}
interface Item {
  click(): void
}

/**
 * A tab that behaves as Electron 45.6's: `getURL()` is the page that's there, never one still to come; the icon's event comes only when the page's list of icons isn't the last one sent, and
 * that's never reset; a load that fails shows the failed address with no `did-navigate`; a crashed page has no frame to ask; a restored tab has the
 * saved address and title before anything of it loads.
 */
interface FakeTab extends EventEmitter {
  id: number
  /** A page that came: asked for, there, loaded. */
  went(url: string, title: string, icons?: string[]): void
  /** One asked for that hasn't come. */
  going(): void
  /** Back from the last launch, on its way. */
  restored(url: string, title: string): void
  /** One asked for that failed. */
  failed(url: string): void
  /** One asked for, and stopped. */
  stopped(): void
  crashed(): void
}

function setup() {
  live.contents.clear()
  const session = Object.assign(new EventEmitter(), {
    extensions: Object.assign(new EventEmitter(), { getAllExtensions: () => extensions, getExtension: (id: string) => extensions.find((e) => e.id === id) ?? null }),
    cookies: new EventEmitter(),
    serviceWorkers: new EventEmitter(),
    registerPreloadScript() {},
    isPersistent: () => true,
  })
  const window = Object.assign(new EventEmitter(), { id: 1, isDestroyed: () => false, isFocused: () => true, isMaximized: () => false, isMinimized: () => false, isFullScreen: () => false, isAlwaysOnTop: () => false, getSize: () => [800, 600], getPosition: () => [0, 0] })
  live.windows = [window]
  let nextId = 10
  const tab = (): FakeTab => {
    const at = { url: '', title: '', loading: false, crashed: false, icons: '[]' }
    const t: FakeTab & Record<string, unknown> = Object.assign(new EventEmitter(), {
      id: nextId++,
      session,
      getURL: () => at.url,
      getTitle: () => at.title,
      getType: () => 'window',
      isLoading: () => at.loading,
      isLoadingMainFrame: () => at.loading,
      isCrashed: () => at.crashed,
      isDestroyed: () => false,
      isCurrentlyAudible: () => false,
      audioMuted: false,
      setAudioMuted() {},
      loadURL: async () => undefined,
      reload() {},
      navigationHistory: { goBack() {}, goForward() {} },
      insertCSS: vi.fn(),
      went(to: string, named: string, icons = /^http/.test(to) ? [`${new URL(to).origin}/icon.png`] : []) {
        if (!at.loading) t.going()
        Object.assign(at, { url: to, title: named, crashed: false })
        t.emit('did-navigate', {}, to, 200, '')
        t.emit('page-title-updated', {}, named)
        if (at.icons !== JSON.stringify(icons)) {
          at.icons = JSON.stringify(icons)
          t.emit('page-favicon-updated', {}, icons)
        }
        at.loading = false
        t.emit('did-stop-loading', {})
      },
      going() {
        at.loading = true
        t.emit('did-start-loading', {})
      },
      restored(to: string, named: string) {
        Object.assign(at, { url: to, title: named })
        t.going()
      },
      failed(to: string) {
        t.going()
        Object.assign(at, { url: to, title: to })
        t.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', to, true, 1, 1)
        at.loading = false
        t.emit('did-stop-loading', {})
      },
      stopped() {
        at.loading = false
        t.emit('did-stop-loading', {})
      },
      crashed() {
        at.crashed = true
        t.emit('render-process-gone', {}, { reason: 'crashed' })
      },
    })
    Object.defineProperty(t, 'mainFrame', {
      get: () => {
        if (at.crashed) throw new Error('Render frame was disposed before WebFrameMain could be accessed')
        return { url: at.url, framesInSubtree: [] }
      },
    })
    live.contents.set(t.id, t)
    return t
  }
  const library = new ElectronChromeExtensions({
    license: 'GPL-3.0',
    session: session as never,
    preloadPath: import.meta.filename,
    createTab: async () => [made, window] as never,
    createWindow: async () => window as never,
    openActionPopup: () => undefined,
  })
  const made = tab()
  made.went('https://made.test/secret', 'secret made')
  const { router } = (library as unknown as Inside).ctx
  /** Every event each extension has heard. */
  const heard: Record<string, { name: string; args: unknown[] }[]> = {}
  for (const { id } of extensions) {
    heard[id] = []
    const frame = { origin: `chrome-extension://${id}`, url: `chrome-extension://${id}/p.html`, detached: false, isDestroyed: () => false, send: (channel: string, _to: string, ...args: unknown[]) => heard[id]!.push({ name: channel.replace(/^crx-/, ''), args }) }
    const host = Object.assign(new EventEmitter(), { id: 1000, isDestroyed: () => false, session })
    for (const name of Object.keys(router.rules().events)) router.addListener({ type: 'frame', sender: host, senderFrame: frame }, { context: 'extension', extensionId: id }, id, name)
  }
  const call = <T = Got>(id: string, name: string, ...args: unknown[]) => callFrom<T>({ id: 1000, session }, id, name, ...args)
  const callFrom = async <T = Got>(sender: object, id: string, name: string, ...args: unknown[]) =>
    (await router.onExtensionMessage({ type: 'frame', sender, senderFrame: { origin: `chrome-extension://${id}` } }, { context: 'extension', extensionId: id }, id, name, ...args)) as T
  const add = (t: FakeTab) => library.addTab(t as never, window as never)
  /** A tab extensions know, with its page. */
  const open = (url: string, title: string, icons?: string[]) => {
    const t = tab()
    add(t)
    t.went(url, title, icons)
    return t
  }
  return { library, window, tab, open, made, heard, call, callFrom, router, add }
}

let x: ReturnType<typeof setup>
let secret: FakeTab
let have: FakeTab
beforeEach(() => {
  x = setup()
  secret = x.open('https://other.test/secret?token=1', 'secret title')
  have = x.open('https://www.have.test/page', 'Have')
  // The app says which is in front, as Chord does: a tab isn't for having been added (#745).
  x.library.selectTab(have as never)
  for (const id of Object.keys(x.heard)) x.heard[id]!.length = 0
})
const about = (tab: Got | undefined) => [tab?.url, tab?.title, tab?.favIconUrl]
const SECRET = ['https://other.test/secret?token=1', 'secret title', 'https://other.test/icon.png']
const HAVE = ['https://www.have.test/page', 'Have', 'https://www.have.test/icon.png']
const NOTHING = [undefined, undefined, undefined]

describe('what each extension sees of a tab', () => {
  it.each([
    ['nothing asked for', NONE, NOTHING, NOTHING],
    ['one site, and content scripts everywhere', SITE, NOTHING, HAVE],
    ['tabs', TABS, SECRET, HAVE],
    ['every site', ALL, SECRET, HAVE],
    ['activeTab, not clicked', CLICKED, NOTHING, NOTHING],
  ])('%s', async (_name, id, other, site) => {
    expect(about(await x.call(id, 'tabs.get', secret.id))).toEqual(other)
    expect(about(await x.call(id, 'tabs.get', have.id))).toEqual(site)
    // The rest is every extension's.
    expect(await x.call(id, 'tabs.get', secret.id)).toMatchObject({ id: secret.id, windowId: 1, status: 'complete', active: false })
    expect(await x.call(id, 'tabs.get', have.id)).toMatchObject({ id: have.id, windowId: 1, status: 'complete', active: true })
    expect(await x.call(id, 'tabs.query', {})).toHaveLength(2)
  })

  it('its own page: whole, for it alone', async () => {
    const own = x.open(`chrome-extension://${NONE}/options.html#secret`, 'secret options')
    expect(about(await x.call(NONE, 'tabs.get', own.id)).slice(0, 2)).toEqual([`chrome-extension://${NONE}/options.html#secret`, 'secret options'])
    for (const id of [SITE, ALL, CLICKED]) expect(about(await x.call(id, 'tabs.get', own.id)), id).toEqual(NOTHING)
  })

  it.each(['file:///home/me/secret.txt', 'about:blank', 'view-source:https://www.have.test/secret', `chrome-extension://${'f'.repeat(32)}/secret.html`, 'data:text/html,secret'])('%s is only for tabs', async (url) => {
    const t = x.open(url, 'secret')
    for (const id of [NONE, SITE, ALL]) expect(about(await x.call(id, 'tabs.get', t.id)), id).toEqual(NOTHING)
    expect((await x.call(TABS, 'tabs.get', t.id)).url).toBe(url)
  })
})

describe('query by address or title finds only tabs it may see', () => {
  it.each([
    [NONE, { url: 'https://other.test/*' }, 0],
    [NONE, { url: '<all_urls>' }, 0],
    [NONE, { title: 'secret*' }, 0],
    [NONE, { url: ['https://other.test/*', 'https://www.have.test/*'] }, 0],
    [SITE, { url: '<all_urls>' }, 1],
    [SITE, { title: '*' }, 1],
    [TABS, { url: 'https://other.test/*' }, 1],
    [TABS, { title: 'secret*' }, 1],
    [ALL, { url: '<all_urls>' }, 2],
    [NONE, { active: true }, 1],
  ])('%s %j: %i', async (id, info, count) => {
    expect(await x.call(id, 'tabs.query', info)).toHaveLength(count)
  })
})

describe('a page still to come', () => {
  it('isn’t the tab’s yet: the one that’s there, by its own address, and nothing of the next', async () => {
    have.going()
    secret.going()
    expect(about(await x.call(SITE, 'tabs.get', have.id))).toEqual(HAVE)
    expect(about(await x.call(SITE, 'tabs.get', secret.id))).toEqual(NOTHING)
    expect((await x.call(TABS, 'tabs.get', have.id))).toMatchObject({ status: 'loading' })
    have.stopped()
    expect(about(await x.call(TABS, 'tabs.get', have.id))).toEqual(HAVE)
  })
  it('a new tab has no address before its first page', async () => {
    const t = x.tab()
    x.add(t)
    t.going()
    expect((await x.call(TABS, 'tabs.get', t.id)).url).toBe('')
    expect(about(await x.call(SITE, 'tabs.get', t.id))).toEqual(NOTHING)
  })
  it('a restored tab has its saved address and title, for those that may see it', async () => {
    const t = x.tab()
    x.add(t)
    t.restored('https://www.have.test/saved', 'Saved')
    expect(about(await x.call(SITE, 'tabs.get', t.id)).slice(0, 2)).toEqual(['https://www.have.test/saved', 'Saved'])
    expect(await x.call(SITE, 'tabs.query', { url: 'https://www.have.test/saved' })).toHaveLength(1)
    expect(about(await x.call(NONE, 'tabs.get', t.id))).toEqual(NOTHING)
  })
})

describe('the icon is of the site it came from', () => {
  const icon = async (id: string, tab: FakeTab) => (await x.call(id, 'tabs.get', tab.id)).favIconUrl
  it('kept on the next page with the same one, and on a reload, for which Electron says nothing', async () => {
    secret.went('https://other.test/secret-2', 'secret 2')
    expect(await icon(TABS, secret)).toBe('https://other.test/icon.png')
    secret.went('https://other.test/secret-2', 'secret 2')
    expect(await icon(TABS, secret)).toBe('https://other.test/icon.png')
    expect(x.heard[TABS]!.filter((e) => e.name === 'tabs.onUpdated' && 'favIconUrl' in (e.args[1] as object))).toEqual([])
  })
  it('not on another site that has none, nor one that failed to load; there again when it’s back', async () => {
    const shared = ['https://cdn.test/secret.png']
    const t = x.open('https://other.test/secret', 'secret', shared)
    expect(await icon(TABS, t)).toBe('https://cdn.test/secret.png')
    t.failed('https://www.have.test/gone')
    expect(about(await x.call(SITE, 'tabs.get', t.id))).toEqual(['https://www.have.test/gone', 'https://www.have.test/gone', undefined])
    // The same list on another site: Electron says nothing, so whose it is isn't known there.
    t.went('https://www.have.test/in', 'In', shared)
    expect(await icon(SITE, t)).toBeUndefined()
    t.went('https://other.test/secret', 'secret', shared)
    expect(await icon(TABS, t)).toBe('https://cdn.test/secret.png')
  })
})

describe('a page that crashed has no frame to ask', () => {
  const at = { x: 0, y: 0, width: 1, height: 1 }
  it('seen by its address as before, and nothing throws', async () => {
    have.crashed()
    expect((await x.call(SITE, 'tabs.get', have.id)).url).toBe('https://www.have.test/page')
    expect(await x.call(SITE, 'tabs.update', have.id, { muted: true })).toMatchObject({ url: 'https://www.have.test/page', title: 'Have' })
    expect(() => x.library.activateAction(CLICKED, have as never, at)).not.toThrow()
    expect((await x.call(CLICKED, 'tabs.get', have.id)).url).toBe('https://www.have.test/page')
    const t = x.tab()
    t.went('https://other.test/secret', 'secret')
    t.crashed()
    expect(() => x.add(t)).not.toThrow()
    expect(about(await x.call(SITE, 'tabs.get', t.id))).toEqual(NOTHING)
  })
  it('sent somewhere else: still its own page, until the next comes', async () => {
    secret.crashed()
    secret.going()
    expect(about(await x.call(SITE, 'tabs.get', secret.id))).toEqual(NOTHING)
    expect((await x.call(TABS, 'tabs.get', secret.id)).url).toBe(SECRET[0])
  })
})

describe('windows', () => {
  it.each(['windows.getCurrent', 'windows.getLastFocused'])('%s: its tabs only with populate, each as it may see it', async (name) => {
    expect((await x.call(SITE, name)).tabs).toBeUndefined()
    const { tabs } = await x.call(SITE, name, { populate: true })
    expect(tabs!.map(about)).toEqual([NOTHING, HAVE])
  })
  it('get, getAll, create and update', async () => {
    expect((await x.call(SITE, 'windows.get', 1)).tabs).toBeUndefined()
    expect((await x.call(SITE, 'windows.get', 1, { populate: true })).tabs!.map(about)).toEqual([NOTHING, HAVE])
    expect((await x.call<Got[]>(TABS, 'windows.getAll', { populate: true }))[0]!.tabs!.map(about)).toEqual([SECRET, HAVE])
    expect((await x.call<Got[]>(NONE, 'windows.getAll'))[0]!.tabs).toBeUndefined()
    expect((await x.call(SITE, 'windows.create', {})).tabs!.map(about)).toEqual([NOTHING, HAVE])
    expect((await x.call(TABS, 'windows.update', 1, {})).tabs).toBeUndefined()
  })
})

describe('changes', () => {
  const updates = (id: string) => x.heard[id]!.filter((e) => e.name === 'tabs.onUpdated').map((e) => e.args[1])
  it('a tab it can’t see: only what isn’t about the page, and nothing at all when that’s all there was', () => {
    secret.went('https://other.test/secret-2', 'secret 2')
    expect(updates(NONE)).toEqual([{ status: 'loading' }, { status: 'complete' }])
    expect(updates(SITE)).toEqual(updates(NONE))
    // `status` is with the address as the page comes, as in Chrome: what `changeInfo.status === 'loading' && changeInfo.url` waits for.
    expect(updates(TABS)).toEqual([{ status: 'loading' }, { status: 'loading', url: 'https://other.test/secret-2', title: 'secret 2' }, { status: 'complete' }])
  })
  it('pushState: the new address with its status, complete', () => {
    Object.assign(secret, { getURL: () => 'https://other.test/secret#3' })
    secret.emit('did-navigate-in-page', {}, 'https://other.test/secret#3', true)
    expect(updates(TABS)).toEqual([{ status: 'complete', url: 'https://other.test/secret#3' }])
    expect(updates(NONE)).toEqual([])
  })
  it('a reload: no address in it, and said once', () => {
    secret.went('https://other.test/secret?token=1', 'secret title')
    for (const id of [NONE, TABS]) expect(updates(id)).toEqual([{ status: 'loading' }, { status: 'complete' }])
  })
  it('from one it can’t see to one it can: the new address, and nothing of the old', () => {
    secret.went('https://www.have.test/in', 'In')
    expect(Object.assign({}, ...updates(SITE))).toEqual({ status: 'complete', url: 'https://www.have.test/in', title: 'In', favIconUrl: 'https://www.have.test/icon.png' })
    expect(JSON.stringify(x.heard[SITE])).not.toContain('secret')
  })
})

describe('a click on its button or menu item', () => {
  const at = { x: 0, y: 0, width: 1, height: 1 }
  const lastTab = (id: string) => x.heard[id]!.at(-1)!.args.at(-1) as Got
  const press = (id: string, tab: FakeTab) => x.library.activateAction(id, tab as never, at)
  const pick = async (id: string, tab: FakeTab) => {
    await x.call(id, 'contextMenus.create', { id: 'm', title: 'M' })
    const items = x.library.getContextMenuItems(tab as never, { pageURL: 'https://other.test/secret?token=1' } as never) as unknown as Item[]
    // Its own is the last made.
    items.at(-1)!.click()
  }
  it.each([['button', press], ['menu item', pick]] as const)('%s: the tab as it may see it; with activeTab, that tab', async (_name, click) => {
    for (const [id, sees] of [[NONE, NOTHING], [SITE, NOTHING], [TABS, SECRET], [CLICKED, SECRET]] as const) {
      await click(id, secret)
      expect(about(lastTab(id)), id).toEqual(sees)
    }
    // That tab alone, for that extension alone.
    expect(about(await x.call(CLICKED, 'tabs.get', have.id))).toEqual(NOTHING)
    expect(about(await x.call(NONE, 'tabs.get', secret.id))).toEqual(NOTHING)
  })
  it('activeTab: while the tab stays on that site, and not when it comes back', async () => {
    await press(CLICKED, secret)
    secret.went('https://other.test/secret-2', 'secret 2')
    expect((await x.call(CLICKED, 'tabs.get', secret.id)).url).toBe('https://other.test/secret-2')
    secret.went('https://third.test/secret', 'secret 3')
    expect(about(await x.call(CLICKED, 'tabs.get', secret.id))).toEqual(NOTHING)
    secret.went('https://other.test/secret-2', 'secret 2')
    expect(about(await x.call(CLICKED, 'tabs.get', secret.id))).toEqual(NOTHING)
  })
  it('activeTab: the change that takes the tab to another site says nothing of that one', async () => {
    await press(CLICKED, secret)
    x.heard[CLICKED]!.length = 0
    secret.went('https://third.test/secret', 'secret 3')
    expect(x.heard[CLICKED]!.length).toBeGreaterThan(0)
    expect(JSON.stringify(x.heard[CLICKED])).not.toMatch(/third|secret 3/)
  })
  it('activeTab: not after another site failed to load there; kept when a load is stopped', async () => {
    await press(CLICKED, secret)
    secret.going()
    secret.stopped()
    // A frame in the page that didn't load isn't the page.
    secret.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://third.test/frame', false, 1, 2)
    expect((await x.call(CLICKED, 'tabs.get', secret.id)).url).toBe('https://other.test/secret?token=1')
    secret.failed('https://third.test/secret')
    secret.went('https://other.test/secret?token=1', 'secret title')
    expect(about(await x.call(CLICKED, 'tabs.get', secret.id))).toEqual(NOTHING)
  })
  it('activeTab: a click while another site loads is for the page that’s there', async () => {
    secret.going()
    await press(CLICKED, secret)
    expect((await x.call(CLICKED, 'tabs.get', secret.id)).url).toBe('https://other.test/secret?token=1')
    secret.went('https://third.test/secret', 'secret 3')
    expect(about(await x.call(CLICKED, 'tabs.get', secret.id))).toEqual(NOTHING)
  })
  it('activeTab: not by opening its popup itself, and gone when the extension is taken out', async () => {
    await x.call(CLICKED, 'browserAction.openPopup')
    // The tab in front, which is the one it would be.
    expect(await x.call(CLICKED, 'tabs.get', have.id)).toMatchObject({ active: true })
    expect(about(await x.call(CLICKED, 'tabs.get', have.id))).toEqual(NOTHING)
    await press(CLICKED, secret)
    ;(x.library as unknown as Inside).ctx.session.extensions.emit('extension-unloaded', {}, { id: CLICKED })
    ;(x.library as unknown as Inside).ctx.session.extensions.emit('extension-loaded', {}, extensions.find((e) => e.id === CLICKED))
    expect(about(await x.call(CLICKED, 'tabs.get', secret.id))).toEqual(NOTHING)
  })
})

it('getCurrent: the tab its page is in, as it may see it', async () => {
  expect(await x.callFrom(secret, NONE, 'tabs.getCurrent')).toMatchObject({ id: secret.id })
  expect(about(await x.callFrom(secret, NONE, 'tabs.getCurrent'))).toEqual(NOTHING)
  expect(about(await x.callFrom(secret, TABS, 'tabs.getCurrent'))).toEqual(SECRET)
})

it('a click’s tab is forgotten as it closes', () => {
  const clicked = new ClickedTabs()
  const site = new URL('https://other.test/')
  clicked.add(CLICKED, secret as never)
  expect(clicked.has(CLICKED, secret.id, site)).toBe(true)
  secret.emit('destroyed')
  expect(clicked.has(CLICKED, secret.id, site)).toBe(false)
})

it('insertCSS goes by the page that’s there, not one still to come', async () => {
  secret.going()
  await expect(x.call(SITE, 'tabs.insertCSS', secret.id, { code: 'a{}' })).rejects.toThrow(/Cannot access/)
  expect((secret as unknown as { insertCSS: unknown }).insertCSS).not.toHaveBeenCalled()
})

it('every handler that needs no permission, and every event: nothing of a tab for an extension with none, and the rules say which have tabs', async () => {
  const rules = x.router.rules()
  const withTabs = (from: Rules) => Object.keys(from).filter((name) => from[name]!.tabs).sort()
  const populate = { populate: true }
  /** What each is called with, beyond `{}`: so that each that has tabs to give gives some. */
  const given: Record<string, unknown[][]> = {
    'tabs.get': [[have.id], [secret.id]],
    'tabs.query': [[{}], [{ active: true }], [{ url: '<all_urls>' }], [{ title: '*' }]],
    'tabs.create': [[{ url: 'https://made.test/', active: true }]],
    'tabs.update': [[secret.id, { muted: true, active: true }], [{ url: 'https://other.test/' }]],
    'tabs.getAllInWindow': [[1], []],
    'tabs.insertCSS': [],
    'tabs.remove': [],
    'windows.get': [[1], [1, populate]],
    'windows.update': [[1, {}]],
    'windows.remove': [],
    ...Object.fromEntries(['windows.getAll', 'windows.getCurrent', 'windows.getLastFocused'].map((name) => [name, [[], [populate]]])),
  }
  const gives = async (id: string) => {
    const answers: Record<string, string> = {}
    for (const name of Object.keys(rules.handlers).filter((n) => rules.handlers[n]!.permission === 'none')) {
      for (const args of given[name] ?? [[{}]]) answers[name] = `${answers[name] ?? ''}${JSON.stringify(await x.call(id, name, ...args))}`
    }
    return answers
  }
  const TELLS = /secret|\.test/
  const none = await gives(NONE)
  const all = await gives(TABS)
  // `getCurrent` is the tab the extension's own page is in, which this caller isn't: below.
  expect(Object.keys(all).filter((name) => TELLS.test(all[name]!)).sort()).toEqual(withTabs(rules.handlers).filter((name) => name !== 'tabs.getCurrent'))
  expect(Object.keys(none).filter((name) => TELLS.test(none[name]!))).toEqual([])

  x.open('https://third.test/secret', 'secret 3')
  secret.went('https://other.test/secret-2', 'secret 2')
  secret.emit('did-navigate-in-page', {}, 'https://other.test/secret-3', true)
  x.library.selectTab(have as never)
  x.window.emit('resized')
  x.window.emit('focus')
  for (const id of [NONE, TABS]) {
    x.library.activateAction(id, secret as never, { x: 0, y: 0, width: 1, height: 1 })
    await x.call(id, 'contextMenus.create', { id: 'm', title: 'M' })
    ;(x.library.getContextMenuItems(secret as never, { pageURL: 'about:blank' } as never) as unknown as Item[]).at(-1)!.click()
  }
  secret.emit('destroyed')
  const told = (id: string) => [...new Set(x.heard[id]!.filter((event) => TELLS.test(JSON.stringify(event))).map((event) => event.name))].sort()
  expect(told(TABS)).toEqual(withTabs(rules.events))
  expect(told(NONE)).toEqual([])
  expect(x.heard[NONE]!.length).toBeGreaterThan(5)
})

describe('permissions.contains with ports and invalid patterns', () => {
  const PORTS = 'p'.repeat(32)
  const ext = {
    id: PORTS,
    name: 'x-p',
    path: '/nowhere',
    url: `chrome-extension://${PORTS}/`,
    manifest: {
      manifest_version: 3,
      name: 'p',
      action: {},
      permissions: ['storage'],
      host_permissions: ['http://127.0.0.1/*', 'https://*.have.test:8443/*'],
    },
  }
  beforeEach(() => {
    extensions.push(ext)
    ;(x.library as unknown as Inside).ctx.session.extensions.emit('extension-loaded', {}, ext)
  })
  afterEach(() => {
    const idx = extensions.indexOf(ext)
    if (idx >= 0) extensions.splice(idx, 1)
  })

  it.each<[string, string[], boolean]>([
    [PORTS, ['http://127.0.0.1:8765/*'], true],
    [PORTS, ['http://127.0.0.1/*'], true],
    [PORTS, ['https://127.0.0.1:8765/*'], false],
    [PORTS, ['https://api.have.test:8443/*'], true],
    [PORTS, ['https://have.test:8443/*'], true],
    [PORTS, ['https://have.test/*'], false],
    [PORTS, ['https://have.test:9443/*'], false],
    [ALL, ['http://127.0.0.1:8765/*'], true],
    [ALL, ['http://[0:0::1]:8765/*'], true],
    [ALL, ['http://user@127.0.0.1/*'], false],
    [ALL, ['chord://settings/*'], false],
    [ALL, ['http://*.0.0.1/*'], false],
    [ALL, ['not-a-pattern'], false],
  ])('%s contains %j: %s', async (id, origins, expected) => {
    expect(await x.call<boolean>(id, 'permissions.contains', { origins })).toBe(expected)
  })
})

describe('multi-window currentWindow, lastFocusedWindow and windows.update', () => {
  it('resolves currentWindow for tabs and attached popup views separately from lastFocusedWindow, and focuses windows on update', async () => {
    let focused2 = true
    let minimized1 = true
    const focus1 = vi.fn(() => {
      focused2 = false
    })
    const show1 = vi.fn()
    const restore1 = vi.fn(() => {
      minimized1 = false
    })
    const popupSender = { id: 2000, isDestroyed: () => false }
    Object.assign(x.window, {
      contentView: { children: [{ webContents: popupSender }] },
      isFocused: () => !focused2,
      isMinimized: () => minimized1,
      focus: focus1,
      show: show1,
      restore: restore1,
    })
    const window2 = Object.assign(new EventEmitter(), {
      id: 2,
      isDestroyed: () => false,
      isFocused: () => focused2,
      isMaximized: () => false,
      isMinimized: () => false,
      isFullScreen: () => false,
      isAlwaysOnTop: () => false,
      getSize: () => [900, 700],
      getPosition: () => [20, 20],
      blur: vi.fn(() => {
        focused2 = false
      }),
    })
    live.windows.push(window2)
    const inTwo = x.tab()
    x.library.addTab(inTwo as never, window2 as never)
    inTwo.went('https://sub.have.test/chart?symbol=1#top', 'Chart')
    x.library.selectTab(inTwo as never)
    window2.emit('focus')

    // Service worker / unparented sender: currentWindow falls back to lastFocusedWindow (window 2).
    expect((await x.call<Got[]>(TABS, 'tabs.query', { active: true, currentWindow: true })).map((t) => t.id)).toEqual([inTwo.id])
    expect((await x.call<Got[]>(TABS, 'tabs.query', { active: true, lastFocusedWindow: true })).map((t) => t.id)).toEqual([inTwo.id])

    // Calling from window 1's tab or window 1's attached popup view: currentWindow is window 1, while lastFocusedWindow stays window 2.
    for (const sender of [have, popupSender]) {
      expect((await x.callFrom<Got[]>(sender, TABS, 'tabs.query', { active: true, currentWindow: true })).map((t) => t.id)).toEqual([have.id])
      expect((await x.callFrom<Got[]>(sender, TABS, 'tabs.query', { active: true, currentWindow: false })).map((t) => t.id)).toEqual([inTwo.id])
      expect((await x.callFrom<Got[]>(sender, TABS, 'tabs.query', { windowId: -2, active: true })).map((t) => t.id)).toEqual([have.id])
      expect((await x.callFrom<Got[]>(sender, TABS, 'tabs.query', { active: true, lastFocusedWindow: true })).map((t) => t.id)).toEqual([inTwo.id])
      expect(await x.callFrom<{ id: number }>(sender, TABS, 'windows.getCurrent')).toMatchObject({ id: 1 })
      expect(await x.callFrom<{ id: number }>(sender, TABS, 'windows.getLastFocused')).toMatchObject({ id: 2 })
    }

    // Spec-compliant URL match pattern in tabs.query respects seenBy permissions first.
    expect((await x.call<Got[]>(SITE, 'tabs.query', { url: 'https://*.have.test/chart*' })).map((t) => t.id)).toEqual([inTwo.id])
    expect((await x.call<Got[]>(SITE, 'tabs.query', { url: 'https://*.have.test/*' })).map((t) => t.id)).toEqual([have.id, inTwo.id])
    expect(await x.call<Got[]>(NONE, 'tabs.query', { url: 'https://*.have.test/*' })).toEqual([])

    // windows.update({ focused: true }) restores a minimized window, focuses it, updates lastFocusedWindow, and omits tabs.
    const updated = await x.call<{ id: number; focused: boolean; state: string; tabs?: unknown }>(NONE, 'windows.update', 1, { focused: true })
    expect(restore1).toHaveBeenCalledTimes(1)
    expect(show1).toHaveBeenCalledTimes(1)
    expect(focus1).toHaveBeenCalledTimes(1)
    expect(updated).toMatchObject({ id: 1, focused: true, state: 'normal' })
    expect(updated.tabs).toBeUndefined()
    expect((await x.call<Got[]>(NONE, 'tabs.query', { active: true, lastFocusedWindow: true })).map((t) => t.id)).toEqual([have.id])
  })
})
