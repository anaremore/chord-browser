// Chord: an extension's menu items, popup and tabs are its own, and it opens only what it may: context menu IDs by extension,
// an action's popup within the extension, tabs to websites and its own pages, styles only on sites it can reach, and no news
// of a tab that isn't there.
import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Item = { label?: string; click?: () => void; submenu?: { items: Item[] } }
vi.mock('electron', () => ({
  app: { getPath: () => '/nowhere' },
  BaseWindow: { getAllWindows: () => [] },
  BrowserWindow: { getAllWindows: () => [] },
  Menu: class {
    items: unknown[] = []
    append(item: unknown) {
      this.items.push(item)
    }
  },
  MenuItem: class {
    constructor(opts: object) {
      Object.assign(this, opts)
    }
  },
  nativeImage: { createFromPath: () => ({ resize: () => null }) },
}))
const { ContextMenusAPI } = await import('../src/browser/api/context-menus')
const { BrowserActionAPI } = await import('../src/browser/api/browser-action')
const { TabsAPI } = await import('../src/browser/api/tabs')
const { WindowsAPI } = await import('../src/browser/api/windows')
const { PermissionsAPI } = await import('../src/browser/api/permissions')

const A = 'a'.repeat(32)
const B = 'b'.repeat(32)
const extension = (id: string, more: object = {}) => ({ id, name: id[0]!.toUpperCase(), url: `chrome-extension://${id}/`, path: '/x', manifest: { manifest_version: 3, action: { default_popup: 'own.html' }, ...more } })
const extensions: Record<string, ReturnType<typeof extension>> = { [A]: extension(A, { permissions: ['contextMenus'], host_permissions: ['https://a.test/*'] }), [B]: extension(B, { permissions: ['contextMenus'], content_scripts: [{ matches: ['<all_urls>'] }] }) }

let handlers: Record<string, (...args: never[]) => unknown>
let sent: unknown[][]
let ctx: never
let store: EventEmitter & Record<string, unknown>
let tab: EventEmitter & Record<string, unknown>
const call = (id: string, name: string, ...args: unknown[]) => (handlers[name] as (...a: unknown[]) => unknown)({ type: 'frame', extension: extensions[id] }, ...args)

beforeEach(() => {
  handlers = {}
  sent = []
  const session = { extensions: Object.assign(new EventEmitter(), { getExtension: (id: string) => extensions[id] ?? null, getAllExtensions: () => Object.values(extensions) }) }
  tab = Object.assign(new EventEmitter(), { id: 7, session, isDestroyed: () => false, getURL: () => 'https://a.test/page', insertCSS: vi.fn() })
  store = Object.assign(new EventEmitter(), {
    impl: { openActionPopup: vi.fn() },
    tabs: new Set([tab]),
    tabToWindow: new Map([[tab, {}]]),
    tabDetailsCache: new Map([[7, { id: 7 }]]),
    windowDetailsCache: new Map(),
    getTabById: (id: number) => (id === 7 ? tab : undefined),
    getActiveTabOfCurrentWindow: () => tab,
    removeTab: vi.fn(),
    createTab: vi.fn(async () => tab),
    createWindow: vi.fn(async () => ({})),
  })
  const base = {
    session,
    store,
    emit: () => true,
    router: {
      apiHandler: () => (name: string, run: never) => void (handlers[name] = run),
      onGone: () => undefined,
      apiEvents: () => () => undefined,
      sendEvent: (...args: unknown[]) => void sent.push(args),
      broadcastEvent: (...args: unknown[]) => void sent.push(args),
    },
  }
  ctx = { ...base, permissions: new PermissionsAPI(base as never) } as never
})

describe('context menus', () => {
  it('two extensions’ items with one ID are each its own: its title, its click, its children', () => {
    const menus = new ContextMenusAPI(ctx)
    for (const id of [A, B]) {
      call(id, 'contextMenus.create', { id: 'same', title: `${extensions[id]!.name} parent`, contexts: ['page'] })
      call(id, 'contextMenus.create', { id: 'child', parentId: 'same', title: `${extensions[id]!.name} child`, contexts: ['page'] })
    }
    const items = menus.buildMenuItemsForParams(tab as never, { mediaType: 'none', pageURL: 'https://a.test/', selectionText: '', linkURL: '', srcURL: '', frameURL: '' } as never) as unknown as Item[]
    expect(items.map((i) => [i.label, i.submenu!.items.map((c) => c.label)])).toEqual([
      ['A parent', ['A child']],
      ['B parent', ['B child']],
    ])
    items[0]!.submenu!.items[0]!.click!()
    items[1]!.submenu!.items[0]!.click!()
    expect(sent.map(([id, name, data]) => [id, name, (data as { menuItemId: string }).menuItemId])).toEqual([
      [A, 'contextMenus.onClicked', 'child'],
      [B, 'contextMenus.onClicked', 'child'],
    ])
  })
})

it('items of an extension without `contextMenus` are in no menu, however they came to be there', () => {
  const menus = new ContextMenusAPI(ctx)
  const { manifest } = extensions[A]!
  try {
    extensions[A]!.manifest = { ...manifest, permissions: [] } as never
    ;(ctx as { session: { extensions: EventEmitter } }).session.extensions.emit('extension-loaded', {}, extensions[A])
    call(A, 'contextMenus.create', { id: 'm', title: 'M', contexts: ['all'] })
    call(B, 'contextMenus.create', { id: 'm', title: 'B', contexts: ['all'] })
    const inMenus = (id: string) => (store['buildMenuItems'] as (id: string, type: string) => unknown[])(id, 'action').length
    expect([menus.buildMenuItemsForParams(tab as never, { mediaType: 'none' } as never).length, inMenus(A), inMenus(B)]).toEqual([1, 0, 1])
  } finally {
    extensions[A]!.manifest = manifest
  }
})

describe('an action’s popup', () => {
  const opened = () => {
    const api = new BrowserActionAPI(ctx)
    for (const e of Object.values(extensions)) api.processExtension(e as never)
    const open = (store['impl'] as { openActionPopup: ReturnType<typeof vi.fn> }).openActionPopup
    return (id: string) => {
      open.mockClear()
      api.activateClick({ extensionId: id, tabId: 7, anchorRect: { x: 0, y: 0, width: 1, height: 1 } })
      return (open.mock.lastCall?.[0] as { url: string } | undefined)?.url
    }
  }

  it.each([`chrome-extension://${B}/secret.html`, 'https://a.test/', 'file:///etc/hosts', 'javascript:1', `//${B}/x`, `chrome-extension://${A}.evil/x`, 'data:text/html,x'])('%s is refused, and the old one stays', (popup) => {
    const click = opened()
    expect(() => call(A, 'browserAction.setPopup', { popup })).toThrow('Popup URL must be within the extension.')
    expect(() => call(A, 'browserAction.setPopup', { popup, tabId: 7 })).toThrow()
    expect(click(A)).toBe(`chrome-extension://${A}/own.html`)
  })

  it('its own is taken, by its path or its whole address, and none means none', () => {
    const click = opened()
    for (const popup of ['other.html', '/other.html', `chrome-extension://${A}/other.html`]) {
      call(A, 'browserAction.setPopup', { popup })
      expect(click(A)).toBe(`chrome-extension://${A}/other.html`)
    }
    call(A, 'browserAction.setPopup', { popup: '' })
    expect(click(A)).toBeUndefined()
    expect(sent.at(-1)!.slice(0, 2)).toEqual([A, 'browserAction.onClicked'])
  })

  it('one in its manifest that isn’t its own isn’t opened', () => {
    const own = extensions[B]!.manifest
    extensions[B]!.manifest = { manifest_version: 3, action: { default_popup: 'https://a.test/' } } as never
    expect(opened()(B)).toBeUndefined()
    extensions[B]!.manifest = own
  })

  it('rejects non-integer tabIds such as __proto__ without polluting Object.prototype', () => {
    const api = new BrowserActionAPI(ctx)
    for (const bad of ['__proto__', 'constructor', 'prototype', -1, 1.5, NaN]) {
      expect(() => call(A, 'browserAction.setTitle', { tabId: bad, title: 'pwned' })).toThrow('Invalid tabId')
      expect(() => call(A, 'browserAction.getTitle', { tabId: bad })).toThrow('Invalid tabId')
    }
    expect(({} as Record<string, unknown>)['title']).toBeUndefined()
    call(A, 'browserAction.setTitle', { tabId: 7, title: 'tab seven' })
    expect(call(A, 'browserAction.getTitle', { tabId: 7 })).toBe('tab seven')
    store.emit('tab-removed', 7)
    expect(api.getState().actions.find((a) => a.id === A)?.tabs).toEqual({})
  })
})

describe('tabs and windows', () => {
  const addresses = ['file:///etc/hosts', 'javascript:alert(1)', 'chrome://settings', 'chord://settings/', 'devtools://x', `chrome-extension://${B}/x.html`, 'view-source:file:///etc/hosts', 'view-source:chrome://settings', 'view-source:view-source:https://a.test/', 'FILE:///etc/hosts']
  it.each(addresses)('%s isn’t opened', async (url) => {
    new TabsAPI(ctx)
    new WindowsAPI(ctx)
    await expect(call(A, 'tabs.create', { url })).rejects.toThrow('Invalid URL')
    await expect(call(A, 'tabs.update', 7, { url })).rejects.toThrow('Invalid URL')
    await expect(call(A, 'windows.create', { url: ['https://a.test/', url] })).rejects.toThrow('Invalid URL')
    expect(store['createTab']).not.toHaveBeenCalled()
    expect(store['createWindow']).not.toHaveBeenCalled()
  })

  it.each(['https://a.test/', 'view-source:https://a.test/x', 'view-source:http://a.test/', `chrome-extension://${A}/page.html`, 'page.html', 'about:blank'])('%s is', async (url) => {
    new TabsAPI(ctx)
    await call(A, 'tabs.create', { url, active: false })
    expect(store['createTab']).toHaveBeenCalledOnce()
  })

  it('styles go only to a site it can reach: not for where its content scripts run', () => {
    new TabsAPI(ctx)
    call(A, 'tabs.insertCSS', 7, { code: 'p{}' })
    expect(tab['insertCSS']).toHaveBeenCalledOnce()
    expect(() => call(B, 'tabs.insertCSS', 7, { code: 'p{}' })).toThrow(/Cannot access contents/)
    tab['getURL'] = () => 'https://b.test/'
    expect(() => call(A, 'tabs.insertCSS', 7, { code: 'p{}' })).toThrow(/Cannot access contents/)
    expect(tab['insertCSS']).toHaveBeenCalledOnce()
  })

  it('removing a tab that isn’t there tells nobody', () => {
    new TabsAPI(ctx)
    call(A, 'tabs.remove', [99, 98])
    expect(sent).toEqual([])
    call(A, 'tabs.remove', 7)
    expect(sent).toEqual([['tabs.onRemoved', 7, expect.anything()]])
  })
})
