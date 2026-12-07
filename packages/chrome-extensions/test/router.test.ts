// Chord: the router (src/browser/router.ts): who a message is from, what each handler and event needs, and listeners that
// are a document's own. The real router and its IPC, with Electron's frames, workers and sessions stood in for.
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Fn = (...args: unknown[]) => unknown
const ipc = vi.hoisted(() => ({ handle: {} as Record<string, (...args: unknown[]) => unknown>, on: {} as Record<string, (...args: unknown[]) => unknown> }))
vi.mock('electron', () => ({
  app: { on() {}, getPath: () => '/nowhere' },
  ipcMain: { handle: (c: string, f: Fn) => void (ipc.handle[c] = f), on: (c: string, f: Fn) => void (ipc.on[c] = f) },
  session: {},
  BaseWindow: { getAllWindows: () => [] },
  BrowserWindow: { getAllWindows: () => [] },
  Menu: class {},
  MenuItem: class {},
  Notification: class {},
  nativeImage: {},
  webContents: {},
  webFrameMain: {},
}))

const { ExtensionRouter } = await import('../src/browser/router')
const { PermissionsAPI } = await import('../src/browser/api/permissions')
const { StorageAPI } = await import('../src/browser/api/storage')

const A = 'a'.repeat(32)
const B = 'b'.repeat(32)
const C = 'c'.repeat(32)
const D = 'd'.repeat(32)
const extensions: Record<string, { id: string; manifest: object }> = {
  [A]: { id: A, manifest: { manifest_version: 3, permissions: ['storage', 'tabs'] } },
  [B]: { id: B, manifest: { manifest_version: 3, permissions: ['storage', 'cookies'] } },
  [C]: { id: C, manifest: { manifest_version: 3 } },
  [D]: { id: D, manifest: { manifest_version: 3, background: { service_worker: 'background.js' } } },
}

let session: EventEmitter & Record<string, unknown>
let router: InstanceType<typeof ExtensionRouter>
let workerSent: unknown[][]
const loaded = () => session['extensions'] as EventEmitter

/** A page: its frame, and what was sent to it. */
const page = (url: string, origin = new URL(url).origin) => {
  const sent: unknown[][] = []
  const frame = { url, origin, detached: false, gone: false, isDestroyed: () => frame.gone, send: (...args: unknown[]) => void sent.push(args) }
  const contents = Object.assign(new EventEmitter(), { id: Math.random(), session, gone: false, isDestroyed: () => contents.gone, getURL: () => url })
  const event = { type: 'frame', sender: contents, senderFrame: frame as typeof frame | null }
  return { frame, contents, event, sent }
}
const extensionPage = (id: string) => page(`chrome-extension://${id}/page.html`, `chrome-extension://${id}`)
const worker = (scope: string) => ({ type: 'service-worker', session, serviceWorker: { scope } })
const call = (event: unknown, claimed: unknown, name: string, ...args: unknown[]) => ipc.handle['crx-msg']!(event, claimed, name, ...args) as Promise<unknown>
const listen = (event: unknown, claimed: unknown, name: string) => ipc.on['crx-add-listener']!(event, claimed, name)
const unlisten = (event: unknown, claimed: unknown, name: string) => ipc.on['crx-remove-listener']!(event, claimed, name)

beforeEach(() => {
  workerSent = []
  const list = Object.assign(new EventEmitter(), { getExtension: (id: string) => extensions[id] ?? null, getAllExtensions: () => Object.values(extensions) })
  session = Object.assign(new EventEmitter(), {
    extensions: list,
    serviceWorkers: Object.assign(new EventEmitter(), { startWorkerForScope: async (scope: string) => ({ send: (...args: unknown[]) => void workerSent.push([scope, ...args]) }) }),
  })
  router = new ExtensionRouter(session as never)
  const ctx = { session, router, store: {} }
  const permissions = new PermissionsAPI(ctx as never)
  router.permissions = permissions
  new StorageAPI({ ...ctx, permissions } as never)
  const handle = router.apiHandler()
  handle('who', ({ extension }) => extension.id, { permission: 'none' })
  handle('cookies.who', ({ extension }) => extension.id, { permission: 'cookies' })
  router.apiEvents()(['plain', 'second'], { permission: 'none' })
  router.apiEvents()('cookies.onChanged', { permission: 'cookies' })
})
afterEach(() => vi.restoreAllMocks())

describe('a call', () => {
  it('is its sender’s own extension’s, from a page or a worker', async () => {
    expect(await call(extensionPage(A).event, A, 'who')).toBe(A)
    expect(await call(worker(`chrome-extension://${A}/`), A, 'who')).toBe(A)
  })

  it('never another’s, whatever it says', async () => {
    for (const event of [extensionPage(A).event, worker(`chrome-extension://${A}/`)]) {
      for (const claimed of [B, undefined, null, '', 'x', { toString: () => A }, [A]]) {
        await expect(call(event, claimed, 'who'), String(claimed)).rejects.toThrow(/unknown extension/)
      }
    }
    // In another extension's page, or a website: the frame's own.
    const inB = extensionPage(A)
    Object.assign(inB.contents, { getURL: () => `chrome-extension://${B}/` })
    await expect(call(inB.event, B, 'who')).rejects.toThrow(/unknown extension/)
    expect(await call(inB.event, A, 'who')).toBe(A)
  })

  it('needs the permission of its own extension, never the one it names', async () => {
    await expect(call(extensionPage(A).event, A, 'cookies.who')).rejects.toThrow(/requires an extension with cookies/)
    await expect(call(extensionPage(A).event, B, 'cookies.who')).rejects.toThrow(/unknown extension/)
    expect(await call(extensionPage(B).event, B, 'cookies.who')).toBe(B)
  })

  it('from anyone else is refused: a website, its worker, a sandboxed page, a frame that’s gone, Chord’s own', async () => {
    const gone = extensionPage(A)
    gone.event.senderFrame = null
    const rows: [string, unknown][] = [
      ['a website', page('https://a.test/').event],
      ['a website with an opaque origin', page('https://a.test/', 'null').event],
      ['a website’s worker', worker('https://a.test/')],
      ['a sandboxed extension page', page(`chrome-extension://${A}/sandbox.html`, 'null').event],
      ['a page that has gone', gone.event],
      ['Chord’s own page', page('chord://settings/', 'chord://settings').event],
    ]
    for (const [what, event] of rows) for (const name of ['who', 'cookies.who', 'storage.session.get', 'storage.session.setAccessLevel']) await expect(call(event, A, name), `${what}: ${name}`).rejects.toThrow()
  })

  it('whose sender is read first: nothing else of one that’s gone is touched', async () => {
    const event = { type: 'frame', senderFrame: null, get sender(): never { throw new Error('Object has been destroyed') } }
    await expect(call(event, A, 'who')).rejects.toThrow('Not an extension')
    expect(() => listen(event, A, 'plain')).not.toThrow()
    expect(() => unlisten(event, A, 'plain')).not.toThrow()
  })

  it('in a session with no extensions is refused', async () => {
    const other = extensionPage(A)
    Object.assign(other.contents, { session: {} })
    await expect(call(other.event, A, 'who')).rejects.toThrow('Not an extension')
  })
})

describe('what it needs is said', () => {
  it('by every handler and event, or it isn’t made', () => {
    expect(() => (router.apiHandler() as Fn)('x', () => 1)).toThrow(/doesn't say/)
    expect(() => (router.apiHandler() as Fn)('x', () => 1, {})).toThrow(/doesn't say/)
    expect(() => (router.apiEvents() as Fn)('x')).toThrow(/doesn't say/)
  })

  it('an event nobody declared isn’t sent, nor listened for', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const a = extensionPage(A)
    listen(a.event, A, 'undeclared')
    expect(await router.sendEventAsync(undefined, 'undeclared', 1)).toBe(false)
    expect(a.sent).toEqual([])
    expect(error).toHaveBeenCalledOnce()
  })
})

describe('an event', () => {
  it('goes to its extension’s listeners, its ID first', async () => {
    const a = extensionPage(A)
    const b = extensionPage(B)
    listen(a.event, A, 'plain')
    listen(b.event, B, 'plain')
    await router.sendEventAsync(undefined, 'plain', 1)
    await router.sendEventAsync(B, 'plain', 2)
    expect(a.sent).toEqual([['crx-plain', A, 1]])
    expect(b.sent).toEqual([['crx-plain', B, 1], ['crx-plain', B, 2]])
  })

  it('is never heard in another’s name, nor another’s listener taken away', async () => {
    const a = extensionPage(A)
    const b = extensionPage(B)
    listen(a.event, B, 'plain')
    listen(b.event, B, 'plain')
    unlisten(a.event, B, 'plain')
    await router.sendEventAsync(B, 'plain', 1)
    expect(a.sent).toEqual([])
    expect(b.sent).toHaveLength(1)
    unlisten(b.event, B, 'plain')
    await router.sendEventAsync(B, 'plain', 2)
    expect(b.sent).toHaveLength(1)
  })

  it('needs its permission as it’s sent', async () => {
    const a = extensionPage(A)
    const b = extensionPage(B)
    listen(a.event, A, 'cookies.onChanged')
    listen(b.event, B, 'cookies.onChanged')
    listen(worker(`chrome-extension://${A}/`), A, 'cookies.onChanged')
    await router.sendEventAsync(undefined, 'cookies.onChanged', 'secret')
    expect(a.sent).toEqual([])
    expect(b.sent).toEqual([['crx-cookies.onChanged', B, 'secret']])
    expect(workerSent).toEqual([])
  })

  it.each<[string, (p: ReturnType<typeof page>) => void]>([
    ['its frame went to a website', (p) => void (p.frame.origin = 'https://evil.test')],
    ['its frame was replaced', (p) => void (p.frame.detached = true)],
    ['its frame is gone', (p) => void (p.frame.gone = true)],
    ['its tab is gone', (p) => void (p.contents.gone = true)],
  ])('isn’t sent once %s, and that listener is dropped', async (_, end) => {
    const a = extensionPage(A)
    listen(a.event, A, 'plain')
    end(a)
    await router.sendEventAsync(undefined, 'plain', 1)
    expect(a.sent).toEqual([])
    // Back as it was, it isn't heard again without listening again.
    Object.assign(a.frame, { origin: `chrome-extension://${A}`, detached: false, gone: false })
    a.contents.gone = false
    await router.sendEventAsync(undefined, 'plain', 2)
    expect(a.sent).toEqual([])
  })

  it('goes to the frame that listened, not to its tab’s other ones', async () => {
    const a = extensionPage(A)
    const second = { ...a.frame, send: vi.fn(), isDestroyed: () => false }
    listen({ ...a.event, senderFrame: second }, A, 'plain')
    await router.sendEventAsync(undefined, 'plain', 1)
    expect(second.send).toHaveBeenCalledOnce()
    expect(a.sent).toEqual([])
    // Both, once both listen.
    listen(a.event, A, 'plain')
    await router.sendEventAsync(undefined, 'plain', 2)
    expect(second.send).toHaveBeenCalledTimes(2)
    expect(a.sent).toEqual([['crx-plain', A, 2]])
  })

  it('watches a tab once, however much is listened for', () => {
    const a = extensionPage(A)
    for (let i = 0; i < 30; i++) {
      listen(a.event, A, 'plain')
      listen(a.event, A, 'second')
      unlisten(a.event, A, 'plain')
    }
    expect(a.contents.listenerCount('destroyed')).toBe(1)
  })

  it('a worker’s is started and sent to; one waited for isn’t answered by a page that has gone', async () => {
    listen(worker(`chrome-extension://${A}/`), A, 'plain')
    await router.sendEventAsync(A, 'plain', 1)
    expect(workerSent).toEqual([[`chrome-extension://${A}/`, 'crx-plain', A, 1]])
    const b = extensionPage(B)
    listen(b.event, B, 'plain')
    b.frame.gone = true
    let sent: boolean | undefined
    void router.queueAndSendEvent(B, 'plain', 2).then((r) => (sent = r))
    await new Promise((r) => setTimeout(r, 5))
    expect(sent).toBeUndefined()
    listen(worker(`chrome-extension://${B}/`), B, 'plain')
    await vi.waitFor(() => expect(sent).toBe(true))
    expect(workerSent.at(-1)).toEqual([`chrome-extension://${B}/`, 'crx-plain', B, 2])
  })
})

describe('runtime.onInstalled', () => {
  beforeEach(() => router.apiEvents()(['runtime.onInstalled'], { permission: 'none' }))

  it('an extension with a worker: its page listening (one kept through its load again) doesn’t end the wait; once its worker listens, both hear it (#867)', async () => {
    const kept = extensionPage(D)
    listen(kept.event, D, 'runtime.onInstalled')
    let sent: boolean | undefined
    void router.queueAndSendEvent(D, 'runtime.onInstalled', { reason: 'update' }).then((r) => (sent = r))
    await new Promise((r) => setTimeout(r, 5))
    expect([sent, kept.sent]).toEqual([undefined, []])
    listen(worker(`chrome-extension://${D}/`), D, 'runtime.onInstalled')
    await vi.waitFor(() => expect(sent).toBe(true))
    expect(workerSent.at(-1)).toEqual([`chrome-extension://${D}/`, 'crx-runtime.onInstalled', D, { reason: 'update' }])
    expect(kept.sent).toEqual([['crx-runtime.onInstalled', D, { reason: 'update' }]])
  })

  it('one that’s out has no worker to wait for: its page’s listener ends the wait (Fable’s N2 on #867 r3)', async () => {
    const kept = extensionPage(D)
    listen(kept.event, D, 'runtime.onInstalled')
    const was = extensions[D]
    delete extensions[D]
    try {
      let sent: boolean | undefined
      void router.queueAndSendEvent(D, 'runtime.onInstalled', { reason: 'update' }).then((r) => (sent = r))
      await vi.waitFor(() => expect(sent).toBe(true))
      expect(kept.sent).toEqual([['crx-runtime.onInstalled', D, { reason: 'update' }]])
    } finally {
      extensions[D] = was!
    }
  })

  it('one with no worker: its page’s listener is the one it waits for', async () => {
    const own = extensionPage(C)
    listen(own.event, C, 'runtime.onInstalled')
    expect(await router.queueAndSendEvent(C, 'runtime.onInstalled', { reason: 'install' })).toBe(true)
    expect(own.sent).toEqual([['crx-runtime.onInstalled', C, { reason: 'install' }]])
  })
})

describe('storage.session in content scripts', () => {
  const open = (id: string, accessLevel = 'TRUSTED_AND_UNTRUSTED_CONTEXTS') => call(worker(`chrome-extension://${id}/`), id, 'storage.session.setAccessLevel', { accessLevel })
  const tick = () => new Promise((r) => setTimeout(r, 5))

  it('closed until its extension opens it, and again once it unloads', async () => {
    const site = page('https://a.test/')
    await call(extensionPage(A).event, A, 'storage.session.set', { k: 1 })
    for (const name of ['get', 'set', 'remove', 'clear', 'getKeys', 'getBytesInUse']) await expect(call(site.event, A, `storage.session.${name}`, {}), name).rejects.toThrow('Access to storage is not allowed from this context.')
    await open(A)
    expect(await call(site.event, A, 'storage.session.get')).toEqual({ k: 1 })
    expect(await call(page('https://a.test/', 'null').event, A, 'storage.session.get')).toEqual({ k: 1 })
    // B didn't.
    await expect(call(site.event, B, 'storage.session.get')).rejects.toThrow('Access to storage')
    await open(A, 'TRUSTED_CONTEXTS')
    await expect(call(site.event, A, 'storage.session.get')).rejects.toThrow('Access to storage')
    await open(A)
    loaded().emit('extension-unloaded', {}, extensions[A])
    loaded().emit('extension-loaded', {}, extensions[A])
    await expect(call(site.event, A, 'storage.session.get')).rejects.toThrow('Access to storage')
    await open(A)
    expect(await call(site.event, A, 'storage.session.get')).toEqual({})
  })

  it('never a content script’s to open, nor with anything but a level', async () => {
    await open(A)
    await expect(call(page('https://a.test/').event, A, 'storage.session.setAccessLevel', { accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' })).rejects.toThrow(/content scripts/)
    for (const options of [undefined, null, {}, { accessLevel: 'ALL' }]) await expect(call(extensionPage(A).event, A, 'storage.session.setAccessLevel', options)).rejects.toThrow('Invalid access level')
  })

  it('needs the storage permission, opened or not', async () => {
    await expect(call(worker(`chrome-extension://${C}/`), C, 'storage.session.setAccessLevel', { accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' })).rejects.toThrow(/storage permissions/)
    for (const name of ['get', 'set', 'remove', 'clear']) await expect(call(extensionPage(C).event, C, `storage.session.${name}`, {}), name).rejects.toThrow(/storage permissions/)
  })

  it('one that listened before it was opened hears from then on', async () => {
    const site = page('https://a.test/')
    listen(site.event, A, 'storage.session.onChanged')
    await call(extensionPage(A).event, A, 'storage.session.set', { k: 1 })
    await tick()
    expect(site.sent).toEqual([])
    await open(A)
    await call(extensionPage(A).event, A, 'storage.session.set', { k: 2 })
    await tick()
    expect(site.sent).toEqual([['crx-storage.session.onChanged', A, { k: { oldValue: 1, newValue: 2 } }]])
  })

  it('a content script can listen for nothing else', async () => {
    const site = page('https://a.test/')
    // Nor answer for one its extension's own pages are waited for.
    let sent: boolean | undefined
    void router.queueAndSendEvent(B, 'plain', 0).then((r) => (sent = r))
    for (const name of ['plain', 'cookies.onChanged']) listen(site.event, B, name)
    await tick()
    expect(sent).toBeUndefined()
    await router.sendEventAsync(undefined, 'plain', 1)
    await router.sendEventAsync(undefined, 'cookies.onChanged', 1)
    expect(site.sent).toEqual([])
  })
})

// Chord (#921 r2, Fable's S5): a frame's synchronous ask, whether a tab's ID may be scripted. Main's answer is true only
// where its handler said true, for the sender's own extension; anything else is a no.
describe('crx-scriptable', () => {
  const ask = async (event: unknown, claimed: unknown, tabId: unknown) => {
    const e = event as { returnValue?: unknown }
    delete e.returnValue
    ipc.on['crx-scriptable']!(e, claimed, tabId)
    await new Promise((r) => setTimeout(r, 0))
    return e.returnValue
  }
  let answer: (tabId: unknown) => unknown
  beforeEach(() => {
    answer = (tabId) => tabId !== 9
    router.apiHandler()('tabs.scriptable', (_event, tabId) => answer(tabId), { permission: 'none' })
  })

  it.each<[string, (tabId: unknown) => unknown, unknown]>([
    ['its handler says true', () => true, true],
    ['its handler says no', () => false, false],
    ['its handler says something other than true', () => 'true', false],
    ['its handler throws', () => { throw new Error('gone') }, false],
  ])('%s', async (_what, handler, said) => {
    answer = handler
    expect(await ask(extensionPage(A).event, A, 2)).toBe(said)
  })

  it('a sender that says it’s another extension: no', async () => {
    expect(await ask(extensionPage(A).event, B, 2)).toBe(false)
  })

  it('a website: no', async () => {
    expect(await ask(page('https://a.test/').event, A, 2)).toBe(false)
  })

  it('a session the router doesn’t serve: no', async () => {
    const elsewhere = extensionPage(A)
    ;(elsewhere.contents as unknown as { session: unknown }).session = new EventEmitter()
    expect(await ask(elsewhere.event, A, 2)).toBe(false)
  })
})
