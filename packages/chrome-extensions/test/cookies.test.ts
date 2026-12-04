// Chord: chrome.cookies needs the cookies permission and access to the cookie's site, calls and events alike, as in Chrome
// (src/browser/api/cookies.ts). The library's own permissions, with Electron's cookie store stood in for.
import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CookiesAPI } from '../src/browser/api/cookies'
import { PermissionsAPI } from '../src/browser/api/permissions'

type Jar = { name: string; value: string; domain: string; secure: boolean; path: string }
const jar: Jar[] = [
  { name: 'sid', value: 'a-secret', domain: 'a.test', secure: true, path: '/' },
  { name: 'wide', value: 'a-wide', domain: '.a.test', secure: true, path: '/' },
  { name: 'mail', value: 'a-mail', domain: 'mail.a.test', secure: true, path: '/' },
  { name: 'plain', value: 'b-plain', domain: 'b.test', secure: false, path: '/' },
]

const extension = (id: string, manifest: object) => ({ id, manifest: { manifest_version: 3, ...manifest } })
const extensions = {
  nothing: extension('nothing', {}),
  noSites: extension('noSites', { permissions: ['cookies'] }),
  noCookies: extension('noCookies', { host_permissions: ['<all_urls>'] }),
  a: extension('a', { permissions: ['cookies'], host_permissions: ['https://*.a.test/*'] }),
  mail: extension('mail', { permissions: ['cookies'], host_permissions: ['https://mail.a.test/*'] }),
  scripts: extension('scripts', { permissions: ['cookies'], content_scripts: [{ matches: ['<all_urls>'] }] }),
  optional: extension('optional', { permissions: ['cookies'], optional_host_permissions: ['https://*.a.test/*'] }),
  all: extension('all', { permissions: ['cookies'], host_permissions: ['<all_urls>'] }),
  listed: extension('listed', { permissions: ['cookies', 'https://*.a.test/*', '<all_urls>'], optional_permissions: ['https://a.test/*'] }),
  old: extension('old', { manifest_version: 2, permissions: ['cookies', 'https://*.a.test/*'] }),
}
type Id = keyof typeof extensions

let handlers: Record<string, { run: (event: unknown, ...args: unknown[]) => Promise<unknown>; permission?: string }>
let store: EventEmitter & { get: ReturnType<typeof vi.fn>; set: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> }
let events: Record<string, string>
let sent: [string | undefined, string, { cookie: { name: string } }][]
let permissions: PermissionsAPI

beforeEach(() => {
  handlers = {}
  events = {}
  sent = []
  store = Object.assign(new EventEmitter(), {
    // As Electron: an address's own cookies, or with none, everyone's.
    get: vi.fn(async (filter: { url?: string; name?: string }) => {
      const host = filter.url ? new URL(filter.url).hostname : null
      return jar.filter((c) => (filter.name === undefined || c.name === filter.name) && (host === null || (c.domain.startsWith('.') ? `.${host}`.endsWith(c.domain) : c.domain === host)))
    }),
    set: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
  })
  const loaded = Object.assign(new EventEmitter(), { getAllExtensions: () => Object.values(extensions) })
  const ctx = {
    session: { cookies: store, extensions: loaded },
    store: { tabs: new Set(), requestPermissions: async () => true },
    router: {
      apiHandler: () => (name: string, run: never, rule: { permission: string }) => void (handlers[name] = { run, ...rule }),
      apiEvents: () => (names: string, rule: { permission: string }) => void (events[names] = rule.permission),
      sendEvent: (...args: never) => void sent.push(args),
    },
  }
  permissions = new PermissionsAPI(ctx as never)
  new CookiesAPI({ ...ctx, permissions } as never)
})

/** A call as the router makes it: the permission first. */
const call = async (id: Id, name: string, ...args: unknown[]): Promise<unknown> => {
  const { run, permission } = handlers[`cookies.${name}`]!
  if (permission !== 'none' && !permissions.has(id, permission as never)) throw new Error(`${name} requires ${permission}`)
  return await run({ extension: extensions[id] }, ...args)
}
const names = (cookies: unknown) => (cookies as Jar[]).map((c) => c.name).sort()

describe('chrome.cookies', () => {
  it('every call needs the cookies permission', async () => {
    expect(Object.keys(handlers).filter((h) => h.startsWith('cookies.')).sort()).toEqual(['cookies.get', 'cookies.getAll', 'cookies.getAllCookieStores', 'cookies.remove', 'cookies.set'])
    for (const id of ['nothing', 'noCookies'] as const) {
      for (const [name, args] of [['get', { url: 'https://a.test/', name: 'sid' }], ['getAll', {}], ['set', { url: 'https://a.test/', name: 'x', value: 'y' }], ['remove', { url: 'https://a.test/', name: 'sid' }], ['getAllCookieStores', undefined]] as const) {
        await expect(call(id, name, args), `${id}: ${name}`).rejects.toThrow(/requires cookies/)
      }
    }
    expect(store.get).not.toHaveBeenCalled()
    expect(store.set).not.toHaveBeenCalled()
    expect(store.remove).not.toHaveBeenCalled()
  })

  it.each<[Id, string, boolean]>([
    ['noSites', 'https://a.test/', false],
    ['a', 'https://a.test/', true],
    ['a', 'https://mail.a.test/', true],
    ['a', 'http://a.test/', false],
    ['a', 'https://b.test/', false],
    ['mail', 'https://mail.a.test/', true],
    ['mail', 'https://a.test/', false],
    ['scripts', 'https://a.test/', false],
    ['optional', 'https://a.test/', false],
    // Manifest V3: a site among its permissions is nothing.
    ['listed', 'https://a.test/', false],
    ['all', 'http://b.test/', true],
    ['old', 'https://a.test/', true],
    ['old', 'http://b.test/', false],
  ])('%s at %s: %s', async (id, url, may) => {
    for (const [name, args] of [['get', { url, name: 'sid' }], ['set', { url, name: 'x', value: 'y' }], ['remove', { url, name: 'sid' }]] as const) {
      const done = call(id, name, args)
      if (may) await expect(done, name).resolves.not.toThrow()
      else await expect(done, name).rejects.toThrow(`No host permissions for cookies at url: "${url}".`)
    }
    if (!may) for (const asked of [store.get, store.set, store.remove]) expect(asked).not.toHaveBeenCalled()
  })

  it('all the cookies, with no address: only of sites it can reach', async () => {
    expect(names(await call('noSites', 'getAll', {}))).toEqual([])
    expect(names(await call('noSites', 'getAll'))).toEqual([])
    expect(names(await call('scripts', 'getAll', {}))).toEqual([])
    expect(names(await call('a', 'getAll', {}))).toEqual(['mail', 'sid', 'wide'])
    // A cookie for all of a.test isn't mail.a.test's alone, asked for by its address or not.
    expect(names(await call('mail', 'getAll', {}))).toEqual(['mail'])
    expect(names(await call('mail', 'getAll', { url: 'https://mail.a.test/' }))).toEqual(['mail'])
    // One it can't reach is none, not a refusal.
    expect(names(await call('a', 'getAll', { url: 'http://b.test/' }))).toEqual([])
    expect(names(await call('noSites', 'getAll', { url: 'https://a.test/' }))).toEqual([])
    expect(names(await call('all', 'getAll', {}))).toEqual(['mail', 'plain', 'sid', 'wide'])
  })

  it.each([undefined, null, '', 5, ['https://a.test/'], { href: 'https://a.test/' }, 'a.test'])('an address that isn’t one (%j) is refused, never taken as every site', async (url) => {
    for (const name of ['get', 'set', 'remove']) await expect(call('all', name, { url, name: 'sid', value: 'x' }), name).rejects.toThrow(/No host permissions/)
    if (url !== undefined && url !== null) await expect(call('a', 'getAll', { url })).rejects.toThrow(/Invalid url/)
    await expect(call('all', 'get')).rejects.toThrow(/No host permissions/)
    expect(store.get.mock.calls.filter(([filter]) => !filter.url)).toEqual([])
  })

  it('what Electron is asked for is the address as it was read, never as it was written', async () => {
    await call('a', 'get', { url: 'https:\\\\A.test\\x', name: 'sid' })
    expect(store.get).toHaveBeenLastCalledWith({ url: 'https://a.test/x', name: 'sid' })
    await call('a', 'set', { url: 'HTTPS://a.test', name: 'x', value: 'y', url2: 'ignored' })
    expect(store.set).toHaveBeenLastCalledWith(expect.objectContaining({ url: 'https://a.test/', name: 'x', value: 'y' }))
    expect(store.set.mock.lastCall![0]).not.toHaveProperty('url2')
    await expect(call('a', 'get', { url: 'https://b.test?.a.test/', name: 'plain' })).rejects.toThrow(/No host permissions/)
  })

  it('another store, or a partition, is refused', async () => {
    const url = 'https://a.test/'
    for (const name of ['get', 'getAll', 'set', 'remove']) {
      await expect(call('a', name, { url, name: 'sid', value: 'x', storeId: '1' }), name).rejects.toThrow('Invalid cookie store id: "1".')
      await expect(call('a', name, { url, name: 'sid', value: 'x', partitionKey: { topLevelSite: url } }), name).rejects.toThrow('Partitioned')
    }
    await expect(call('a', 'getAll', { storeId: '1' })).rejects.toThrow('Invalid cookie store id')
    await expect(call('a', 'getAll', { partitionKey: { topLevelSite: '' } })).rejects.toThrow('Partitioned')
    // With no site in it, it names no partition.
    expect(names(await call('a', 'getAll', { url, partitionKey: {} }))).toEqual(['sid', 'wide'])
    expect(names(await call('a', 'getAll', { url, storeId: '0', partitionKey: null }))).toEqual(['sid', 'wide'])
  })

  it('a change is heard only by those that may see the cookie', () => {
    // The permission is the router's to ask.
    expect(events).toMatchObject({ 'cookies.onChanged': 'cookies' })
    const heard = (cookie: Jar) => {
      sent = []
      store.emit('changed', {}, cookie, 'explicit', false)
      expect(sent.every(([, event, info]) => event === 'cookies.onChanged' && info.cookie.name === cookie.name)).toBe(true)
      return sent.map(([id]) => id).sort()
    }
    expect(heard(jar[0]!)).toEqual(['a', 'all', 'noCookies', 'old'])
    expect(heard(jar[1]!)).toEqual(['a', 'all', 'noCookies', 'old'])
    expect(heard(jar[2]!)).toEqual(['a', 'all', 'mail', 'noCookies', 'old'])
    expect(heard(jar[3]!)).toEqual(['all', 'noCookies'])
  })

  it('an optional site, once it’s given: reached from then on', async () => {
    const { run } = handlers['permissions.request']!
    expect(await run({ extension: extensions.optional }, { origins: ['https://*.a.test/*'] })).toBe(true)
    expect(names(await call('optional', 'getAll', {}))).toEqual(['mail', 'sid', 'wide'])
    await expect(call('optional', 'get', { url: 'http://b.test/', name: 'plain' })).rejects.toThrow(/No host permissions/)
  })
})
