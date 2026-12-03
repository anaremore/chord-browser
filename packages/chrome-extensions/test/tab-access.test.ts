// Chord (#743): a tab's address, title and icon are for an extension with `tabs`, or access to that site. The whole library,
// with a made-up Electron under it: every answer, and every event, as each kind of extension gets it.
import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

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
  pendingUrl?: string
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

interface FakeTab extends EventEmitter {
  id: number
  /** A load that committed. */
  went(url: string, title: string): void
  /** One asked for that hasn't. */
  going(url: string): void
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
  const tab = (url: string, title: string): FakeTab => {
    const at = { url: '', title: '', pending: null as string | null }
    const t: FakeTab & Record<string, unknown> = Object.assign(new EventEmitter(), {
      id: nextId++,
      session,
      mainFrame: {
        get url() {
          return at.url
        },
        framesInSubtree: [],
      },
      getURL: () => at.pending ?? at.url,
      getTitle: () => at.title,
      getType: () => 'window',
      isLoading: () => at.pending !== null,
      isLoadingMainFrame: () => at.pending !== null,
      isDestroyed: () => false,
      isCurrentlyAudible: () => false,
      audioMuted: false,
      setAudioMuted() {},
      loadURL: async () => undefined,
      reload() {},
      navigationHistory: { goBack() {}, goForward() {} },
      insertCSS: vi.fn(),
      went(to: string, named: string) {
        Object.assign(at, { url: to, title: named, pending: null })
        t.emit('did-navigate', {}, to, 200, '')
        t.emit('page-title-updated', {}, named)
        t.emit('page-favicon-updated', {}, [`${new URL(to).origin}/icon.png`])
      },
      going(to: string) {
        at.pending = to
        t.emit('did-start-loading', {})
      },
    })
    live.contents.set(t.id, t)
    Object.assign(at, { url, title })
    if (/^http/.test(url)) t['favicon'] = `${new URL(url).origin}/icon.png`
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
  const made = tab('https://made.test/secret', 'secret made')
  const { router } = (library as unknown as Inside).ctx
  /** Every event each extension has heard. */
  const heard: Record<string, { name: string; args: unknown[] }[]> = {}
  for (const { id } of extensions) {
    heard[id] = []
    const frame = { origin: `chrome-extension://${id}`, url: `chrome-extension://${id}/p.html`, detached: false, isDestroyed: () => false, send: (channel: string, _to: string, ...args: unknown[]) => heard[id]!.push({ name: channel.replace(/^crx-/, ''), args }) }
    const host = Object.assign(new EventEmitter(), { id: 1000, isDestroyed: () => false, session })
    for (const name of Object.keys(router.rules().events)) router.addListener({ type: 'frame', sender: host, senderFrame: frame }, { context: 'extension', extensionId: id }, id, name)
  }
  const call = async <T = Got>(id: string, name: string, ...args: unknown[]) =>
    (await router.onExtensionMessage({ type: 'frame', sender: { id: 1000, session }, senderFrame: { origin: `chrome-extension://${id}` } }, { context: 'extension', extensionId: id }, id, name, ...args)) as T
  return { library, window, tab, made, heard, call, router, add: (t: FakeTab) => library.addTab(t as never, window as never) }
}

let x: ReturnType<typeof setup>
let secret: FakeTab
let have: FakeTab
beforeEach(() => {
  x = setup()
  secret = x.tab('https://other.test/secret?token=1', 'secret title')
  have = x.tab('https://www.have.test/page', 'Have')
  x.add(secret)
  x.add(have)
})
const about = (tab: Got | undefined) => [tab?.url, tab?.title, tab?.favIconUrl, tab?.pendingUrl]
const SECRET = ['https://other.test/secret?token=1', 'secret title', 'https://other.test/icon.png', undefined]
const HAVE = ['https://www.have.test/page', 'Have', 'https://www.have.test/icon.png', undefined]
const NOTHING = [undefined, undefined, undefined, undefined]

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
    expect(await x.call(id, 'tabs.query', {})).toHaveLength(2)
  })

  it('its own page: whole, for it alone', async () => {
    const own = x.tab(`chrome-extension://${NONE}/options.html#secret`, 'secret options')
    x.add(own)
    expect(about(await x.call(NONE, 'tabs.get', own.id)).slice(0, 2)).toEqual([`chrome-extension://${NONE}/options.html#secret`, 'secret options'])
    for (const id of [SITE, ALL, CLICKED]) expect(about(await x.call(id, 'tabs.get', own.id)), id).toEqual(NOTHING)
  })

  it.each(['file:///home/me/secret.txt', 'about:blank', 'view-source:https://www.have.test/secret', `chrome-extension://${'f'.repeat(32)}/secret.html`, 'data:text/html,secret'])('%s is only for tabs', async (url) => {
    const t = x.tab(url, 'secret')
    x.add(t)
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

  it('a load that hasn’t arrived, by its own address', async () => {
    secret.going('https://www.have.test/next')
    expect(await x.call(SITE, 'tabs.query', { url: 'https://www.have.test/next' })).toHaveLength(1)
    have.going('https://other.test/secret-next')
    expect(await x.call(SITE, 'tabs.query', { url: 'https://other.test/*' })).toHaveLength(0)
  })
})

describe('a load that hasn’t arrived: each address is judged by itself', () => {
  it('from a site it has to one it hasn’t, and back', async () => {
    have.going('https://other.test/secret-next')
    expect(about(await x.call(SITE, 'tabs.get', have.id))).toEqual(HAVE)
    expect(about(await x.call(TABS, 'tabs.get', have.id))).toEqual([...HAVE.slice(0, 3), 'https://other.test/secret-next'])
    secret.going('https://www.have.test/next')
    // The page's title and icon are still the other site's.
    expect(about(await x.call(SITE, 'tabs.get', secret.id))).toEqual([undefined, undefined, undefined, 'https://www.have.test/next'])
  })

  it('the last page’s icon isn’t the next one’s', async () => {
    secret.emit('page-favicon-updated', {}, ['https://other.test/secret.png'])
    secret.emit('did-navigate', {}, '', 200, '')
    expect((await x.call(TABS, 'tabs.get', secret.id)).favIconUrl).toBeUndefined()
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
    secret.going('https://other.test/secret-2')
    secret.went('https://other.test/secret-2', 'secret 2')
    expect(updates(NONE)).toEqual([{ status: 'loading' }, { status: 'complete' }])
    expect(updates(SITE)).toEqual(updates(NONE))
    expect(Object.assign({}, ...updates(TABS))).toEqual({ status: 'complete', url: 'https://other.test/secret-2', title: 'secret 2', favIconUrl: 'https://other.test/icon.png' })
  })
  it('from one it can’t see to one it can: the new address, and nothing of the old', () => {
    secret.went('https://www.have.test/in', 'In')
    expect(Object.assign({}, ...updates(SITE))).toEqual({ url: 'https://www.have.test/in', title: 'In', favIconUrl: 'https://www.have.test/icon.png' })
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
    secret.going('https://third.test/secret')
    expect(await x.call(CLICKED, 'tabs.get', secret.id)).not.toHaveProperty('pendingUrl')
    secret.went('https://third.test/secret', 'secret 3')
    expect(about(await x.call(CLICKED, 'tabs.get', secret.id))).toEqual(NOTHING)
    secret.went('https://other.test/secret-2', 'secret 2')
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

it('insertCSS goes by the page that’s there, not one still to come', async () => {
  secret.going('https://www.have.test/next')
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
  // `getCurrent` is the tab the extension's own page is in, which this caller isn't.
  expect(Object.keys(all).filter((name) => TELLS.test(all[name]!)).sort()).toEqual(withTabs(rules.handlers).filter((name) => name !== 'tabs.getCurrent'))
  expect(Object.keys(none).filter((name) => TELLS.test(none[name]!))).toEqual([])

  x.add(x.tab('https://third.test/secret', 'secret 3'))
  secret.going('https://other.test/secret-2')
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
