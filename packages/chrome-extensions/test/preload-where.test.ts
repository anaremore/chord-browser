// Chord (#921 r4, r5): which documents preload.ts gives an extension's APIs, by the document's own origin. Its page, and
// a blob: or filesystem: document it made; never a website's, a sandboxed page's (opaque), or a blank one of its.
import { runInNewContext } from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'

const into = vi.hoisted(() => ({ extension: [] as string[], contentScripts: 0, syncViews: 0, webFrame: {} as object, agentTab: false, frameAllowed: true, mainWorld: [] as (() => void)[] }))
vi.mock('electron', () => ({
  contextBridge: { executeInMainWorld: ({ func }: { func: () => void }) => void into.mainWorld.push(func) },
  // Main's answer to whether the frame's page is an agent's tab's (frame-gate.ts), or whether an extension subframe may run (#947).
  ipcRenderer: { sendSync: (channel: string) => (channel === 'crx-frame-allowed' ? into.frameAllowed : channel === 'chord:agent-tab' && into.agentTab) },
  // No isolated worlds to look at unless a row gives some: the content scripts' branch does nothing then.
  get webFrame() {
    return into.webFrame
  },
}))
vi.mock('../src/renderer', () => ({
  injectIntoExtension: (id: string) => void into.extension.push(id),
  injectIntoContentScripts: () => void into.contentScripts++,
  injectSyncViewIntoContentScripts: () => void into.syncViews++,
}))

/** The document's capture listeners for `load`, as the preload adds them. */
const loads = vi.hoisted(() => [] as ((event: object) => void)[])
const ID = 'a'.repeat(32)
const EXT = `chrome-extension://${ID}`
const globals = globalThis as unknown as Record<string, unknown>

/** The document's listeners for other events (main's word on its frames), by type. */
const heard = vi.hoisted(() => ({} as Record<string, ((event: object) => void)[]>))
globalThis.document = {
  addEventListener: (type: string, listener: (event: object) => void, capture: boolean) => {
    if (type === 'load') return void (capture && loads.push(listener))
    ;(heard[type] ??= []).push(listener)
  },
} as never
/** The window's capture listeners for its own `load`, what it dispatched again, its frames, and the mutation observers made. */
const page = vi.hoisted(() => ({ loads: [] as ((event: object) => void)[], dispatched: 0, frames: [] as { w: object }[], observers: [] as (() => void)[], attributes: [] as string[] }))
/** A window whose frames' windows are `frames()`, by index, as a page's are. */
const windowOf = (frames: () => { w: object }[], own: object) =>
  new Proxy(own, {
    get: (target, key) => (key === 'length' ? frames().length : typeof key === 'string' && /^\d+$/.test(key) ? frames()[Number(key)]?.w : Reflect.get(target, key)),
  })
globals['window'] = windowOf(() => page.frames, {
  addEventListener: (type: string, listener: (event: object) => void, capture: boolean) => void (type === 'load' && capture && page.loads.push(listener)),
  dispatchEvent: (event: Event) => void (event.type === 'load' && page.dispatched++),
})
globals['MutationObserver'] = class {
  constructor(private readonly seen: () => void) {}
  observe(_target: object, options: { attributeFilter?: string[] }) {
    page.observers.push(this.seen)
    page.attributes = options.attributeFilter ?? []
  }
  disconnect() {
    page.observers = page.observers.filter((o) => o !== this.seen)
  }
}
afterEach(() => {
  loads.length = 0
  page.loads = []
  page.dispatched = 0
  page.frames = []
  page.observers = []
  for (const type of Object.keys(heard)) delete heard[type]
  // Main's answer, kept for the document's other preloads (frame-gate.ts): each row is a document of its own.
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('chord.agentTabPage')]
  delete globals['location']
  delete globals['origin']
  delete globals['top']
  into.extension = []
  into.contentScripts = 0
  into.syncViews = 0
  into.webFrame = {}
  into.agentTab = false
  into.frameAllowed = true
  into.mainWorld = []
  vi.resetModules()
})

it.each<[string, string, string, string[], boolean]>([
  ['its page', `${EXT}/p.html`, EXT, [ID], false],
  ['a blob: document it made', `blob:${EXT}/0f8c`, EXT, [ID], false],
  ['a filesystem: document it made', `filesystem:${EXT}/temporary/f.html`, EXT, [ID], false],
  ['a sandboxed page of its (an opaque origin)', `${EXT}/p.html`, 'null', [], true],
  ['a blob: document a sandboxed page of its made', `blob:${EXT}/0f8c`, 'null', [], true],
  ['a blank document of its', 'about:blank', EXT, [], false],
  ['a website', 'https://example.com/', 'https://example.com', [], false],
  ['a website’s blob: document', 'blob:https://example.com/0f8c', 'https://example.com', [], false],
  ['a sandboxed website', 'https://example.com/', 'null', [], false],
  ['a page whose origin isn’t an extension’s ID', 'chrome-extension://not-an-id/p.html', 'chrome-extension://not-an-id', [], false],
])('%s', async (_what, href, origin, given, emptied) => {
  globals['location'] = { protocol: new URL(href).protocol, href }
  globals['origin'] = origin
  await import('../src/preload')
  expect([into.extension, loads.length, into.mainWorld.length]).toEqual([given, given.length, emptied ? 1 : 0])
})

// #941: in a document of an extension's address with an opaque origin, `chrome` is an empty object in the page's world.
it('an opaque document of an extension’s: its `chrome` is empty, and stays so', async () => {
  globals['location'] = { protocol: 'chrome-extension:', href: `${EXT}/p.html` }
  globals['origin'] = 'null'
  await import('../src/preload')
  const run = (chrome: object) => {
    const page = { chrome } as Record<string, unknown>
    runInNewContext(`(${into.mainWorld[0]!.toString()})()`, page)
    return page
  }
  const tabs = { query: () => undefined }
  const page = run({ tabs, scripting: {}, runtime: {} })
  expect(runInNewContext('Object.keys(chrome).length', page)).toBe(0)
  runInNewContext("chrome = { tabs: 1 }; chrome.tabs = 2; try { Object.defineProperty(globalThis, 'chrome', { value: { tabs: 3 } }) } catch {}", page)
  expect(runInNewContext('[Object.isFrozen(chrome), typeof chrome.tabs]', page)).toEqual([true, 'undefined'])
  // `chrome` kept as Electron's (it can't be replaced): every API on it goes, `runtime` included (#946).
  const kept = { tabs, scripting: {}, userScripts: {}, runtime: {}, storage: {} }
  const page2 = { } as Record<string, unknown>
  Object.defineProperty(page2, 'chrome', { value: kept, writable: false, configurable: false })
  runInNewContext(`(${into.mainWorld[0]!.toString()})()`, page2)
  expect([kept.tabs, kept.scripting, kept.userScripts, kept.runtime, kept.storage, Object.keys(kept)]).toEqual([undefined, undefined, undefined, undefined, undefined, []])
})

// #941: a frame of its document shows a blank page of its own first (Chord's main, fresh-frames.ts); that load alone is
// stopped before the page's own listeners hear it.
it.each<[string, string, unknown, boolean]>([
  ['its frame’s blank page, on its way to the extension’s document', 'iframe', 'about:blank?chord-fresh-frame', true],
  ['a <frame>’s', 'frame', 'about:blank?chord-fresh-frame', true],
  ['its frame’s blank page at its own address (a fragment of its own)', 'iframe', 'about:blank?chord-fresh-frame#0f8c', true],
  ['a blank page of another address of the page’s own', 'iframe', 'about:blank?chord-fresh-frames', false],
  ['its frame’s own document', 'iframe', `${EXT}/p.html`, false],
  ['a blank frame of the page’s own', 'iframe', 'about:blank', false],
  ['a frame of another origin (its address can’t be read)', 'iframe', new Error('cross-origin'), false],
  ['an image', 'img', 'about:blank?chord-fresh-frame', false],
])('a load in its page: %s, stopped %s', async (_what, localName, href, stopped) => {
  globals['location'] = { protocol: 'chrome-extension:', href: `${EXT}/p.html` }
  globals['origin'] = EXT
  await import('../src/preload')
  let stops = 0
  const contentWindow = { get location() {
    if (href instanceof Error) throw href
    return { href }
  } }
  loads[0]!({ target: { localName, contentWindow }, stopImmediatePropagation: () => void stops++ })
  expect(stops).toBe(stopped ? 1 : 0)
})

// #922: content scripts' worlds get the APIs in a tab's top frame, and in every frame of an agent's tab; in a web page's
// frame below the top, only `storage.sync` (#1017; frame-gate.ts), now that the session's frame preloads load in every frame.
it.each<[string, 'top' | 'frame', boolean, number, number]>([
  ['a tab’s top frame', 'top', false, 1, 0],
  ['a frame below it', 'frame', false, 0, 1],
  ['an agent’s tab’s frame below its top', 'frame', true, 1, 0],
])('a content script’s world in %s', async (_what, where, agentTab, worlds, syncViews) => {
  globals['location'] = { protocol: 'https:' }
  globals['origin'] = 'https://example.com'
  globals['top'] = where === 'top' ? globalThis : {}
  let made: (worldId: number) => void = () => undefined
  // The page's own world, Electron's, and past the last of the extensions': none is a content script's.
  const others = [0, 999, (1 << 20) - 1, 1 << 29]
  into.webFrame = { getIsolatedWorlds: () => [...others, 1 << 20], on: (event: string, then: typeof made) => void (event === 'isolated-world-created' && (made = then)) }
  into.agentTab = agentTab
  await import('../src/preload')
  const all = () => [into.extension, into.contentScripts, into.syncViews]
  expect(all()).toEqual([[], worlds, syncViews])
  // One made later, by another extension or a script run then.
  for (const id of [...others, (1 << 29) - 1]) made(id)
  expect(all()).toEqual([[], worlds * 2, syncViews * 2])
})

/** A frame of the page: its element (its address, what's set on it), and its window (its document as the page can read it). */
type Doc = { URL: string; readyState: string }
function frameEl(src: string, doc: Doc | 'cross-origin', more: { srcdoc?: boolean; sandbox?: string[]; localName?: string } = {}) {
  const elHeard: (() => void)[] = []
  const winHeard: ((event: { isTrusted: boolean }) => void)[] = []
  const localName = more.localName ?? 'iframe'
  const state = { doc, frames: [] as ReturnType<typeof frameEl>[] }
  const w = windowOf(() => state.frames, {
    get document() {
      if (state.doc === 'cross-origin') throw new Error('cross-origin')
      return state.doc
    },
    get frameElement() {
      return el
    },
    addEventListener: (type: string, fn: (event: { isTrusted: boolean }) => void) => void (type === 'load' && winHeard.push(fn)),
  })
  const el = {
    localName,
    // An object's address is its `data` (it has no `src`).
    src: localName === 'object' ? '' : src,
    data: src,
    isConnected: true,
    sandbox: more.sandbox ? { length: more.sandbox.length, contains: (t: string) => more.sandbox!.includes(t) } : { length: 0, contains: () => false },
    hasAttribute: (n: string) => n === 'srcdoc' && !!more.srcdoc,
    ...(localName === 'embed' ? {} : { contentWindow: w }),
    getRootNode: () => globalThis.document,
    addEventListener: (type: string, fn: () => void) => void (type === 'load' && elHeard.push(fn)),
  }
  return {
    el,
    w,
    state,
    /** Its own document has loaded (with frames of its own in it): its element's load. */
    load(url: string, frames: ReturnType<typeof frameEl>[] = []) {
      state.doc = { URL: url, readyState: 'complete' }
      state.frames = frames
      for (const fn of elHeard) fn()
    },
    /** Its document's load, dispatched again there (its own frames held it). */
    loadAgain() {
      for (const fn of winHeard.splice(0)) fn({ isTrusted: false })
    },
  }
}
const BLANK = { URL: 'about:blank', readyState: 'complete' }
/** Main's word on a frame, as its element hears it. */
const tell = (type: string, el: object) => {
  for (const fn of heard[type] ?? []) fn({ composedPath: () => [el] })
}
const settle = () => new Promise<void>((done) => queueMicrotask(done))

/** The page's load as it comes (trusted or not): whether it was stopped. */
async function pageLoads(trusted = true) {
  globals['location'] = { protocol: 'chrome-extension:', href: `${EXT}/p.html` }
  globals['origin'] = EXT
  await import('../src/preload')
  let stopped = false
  page.loads[0]!({ isTrusted: trusted, stopImmediatePropagation: () => void (stopped = true) })
  return stopped
}

// #941: its load waits for its frames on their way to the extension's own documents, as it would without Chord's hold.
it('its load: as it comes when no frame of its is on its way', async () => {
  page.frames = [frameEl(`${EXT}/f.html`, { URL: `${EXT}/f.html`, readyState: 'complete' }), frameEl('https://site.test/', 'cross-origin')]
  expect([await pageLoads(), page.dispatched]).toEqual([false, 0])
})

it('its load: held for a frame on its way, and dispatched again once (when its own document has loaded)', async () => {
  const f = frameEl(`${EXT}/f.html`, BLANK)
  const other = frameEl(`${EXT}/g.html?x`, { URL: 'about:blank?chord-fresh-frame', readyState: 'complete' })
  page.frames = [f, other]
  expect(await pageLoads()).toBe(true)
  f.load(`${EXT}/f.html`)
  expect(page.dispatched).toBe(0)
  other.load(`${EXT}/g.html?x`)
  other.load(`${EXT}/g.html?y`)
  expect([page.dispatched, page.observers.length]).toEqual([1, 0])
})

it.each<[string, ReturnType<typeof frameEl>]>([
  ['another extension’s', frameEl(`chrome-extension://${'b'.repeat(32)}/f.html`, BLANK)],
  ['a site’s', frameEl('https://site.test/', BLANK)],
  ['a srcdoc', frameEl(`${EXT}/f.html`, BLANK, { srcdoc: true })],
  ['one that can run nothing (never sent on)', frameEl(`${EXT}/f.html`, BLANK, { sandbox: ['allow-same-origin'] })],
  ['one whose document it can’t read', frameEl(`${EXT}/f.html`, 'cross-origin')],
  ['one with its document already', frameEl(`${EXT}/f.html`, { URL: `${EXT}/f.html`, readyState: 'complete' })],
])('its load isn’t held for %s', async (_what, f) => {
  page.frames = [f]
  expect(await pageLoads()).toBe(false)
})

it('its load isn’t held for one main said stays where it is', async () => {
  const f = frameEl(`${EXT}/f.html`, BLANK)
  page.frames = [f]
  globals['location'] = { protocol: 'chrome-extension:', href: `${EXT}/p.html` }
  globals['origin'] = EXT
  await import('../src/preload')
  tell('chord-frame-stays', f.el)
  let stopped = false
  page.loads[0]!({ isTrusted: true, stopImmediatePropagation: () => void (stopped = true) })
  expect(stopped).toBe(false)
})

it('a sandboxed frame that can run scripts is waited for', async () => {
  page.frames = [frameEl(`${EXT}/f.html`, BLANK, { sandbox: ['allow-scripts', 'allow-same-origin'] })]
  expect(await pageLoads()).toBe(true)
})

it.each<[string, (f: ReturnType<typeof frameEl>) => void, string | null]>([
  ['is gone', (f) => void (f.el.isConnected = false), null],
  ['is sent somewhere else by its element (about:blank)', (f) => void (f.el.src = 'about:blank'), 'src'],
  ['an object of it is sent somewhere else (about:blank)', (f) => void (f.el.data = 'about:blank'), 'data'],
])('its load: dispatched again once the frame on its way %s', async (_what, change, attribute) => {
  const f = frameEl(`${EXT}/f.html`, BLANK, { localName: attribute === 'data' ? 'object' : 'iframe' })
  page.frames = [f]
  expect(await pageLoads()).toBe(true)
  change(f)
  // The observer hears an attribute's change only if it watches it.
  if (attribute === null || page.attributes.includes(attribute)) for (const seen of [...page.observers]) seen()
  expect(page.dispatched).toBe(1)
})

it('its load: dispatched again once main says the frame on its way stays where it is (stopped, refused)', async () => {
  const f = frameEl(`${EXT}/f.html`, BLANK)
  page.frames = [f]
  expect(await pageLoads()).toBe(true)
  tell('chord-frame-stays', f.el)
  await settle()
  expect(page.dispatched).toBe(1)
})

it('its load: dispatched again after 10 s at most', async () => {
  vi.useFakeTimers()
  try {
    page.frames = [frameEl(`${EXT}/f.html`, BLANK)]
    expect(await pageLoads()).toBe(true)
    vi.advanceTimersByTime(9_999)
    expect(page.dispatched).toBe(0)
    vi.advanceTimersByTime(1)
    expect(page.dispatched).toBe(1)
  } finally {
    vi.useRealTimers()
  }
})

it('its load dispatched again (not the browser’s) goes to the page', async () => {
  page.frames = [frameEl(`${EXT}/f.html`, BLANK)]
  expect(await pageLoads(false)).toBe(false)
})

it.each(['object', 'embed'])('an %s of its own on its way is waited for', async (localName) => {
  const o = frameEl(`${EXT}/f.html`, BLANK, { localName })
  page.frames = [o]
  expect(await pageLoads()).toBe(true)
  o.load(`${EXT}/f.html`)
  expect(page.dispatched).toBe(1)
})

it('one main holds, not among the document’s windows (in a shadow root): waited for', async () => {
  const f = frameEl(`${EXT}/f.html`, BLANK)
  globals['location'] = { protocol: 'chrome-extension:', href: `${EXT}/p.html` }
  globals['origin'] = EXT
  await import('../src/preload')
  tell('chord-frame-held', f.el)
  let stopped = false
  page.loads[0]!({ isTrusted: true, stopImmediatePropagation: () => void (stopped = true) })
  expect(stopped).toBe(true)
  f.load(`${EXT}/f.html`)
  expect(page.dispatched).toBe(1)
})

it('its load waits for its frame’s own frames on their way too (its frame’s load waits for them)', async () => {
  const f = frameEl(`${EXT}/mid.html`, BLANK)
  const inner = frameEl(`${EXT}/f.html`, BLANK)
  page.frames = [f]
  expect(await pageLoads()).toBe(true)
  // Its element's load comes with its document's own (stopped there): its frame is still on its way.
  f.load(`${EXT}/mid.html`, [inner])
  expect(page.dispatched).toBe(0)
  inner.load(`${EXT}/f.html`)
  expect(page.dispatched).toBe(0)
  // Its document's load, dispatched again there.
  f.loadAgain()
  expect(page.dispatched).toBe(1)
})

it('a frame sent on as its frames load (by their load’s listeners): waited for too', async () => {
  const f = frameEl(`${EXT}/f.html`, BLANK)
  const g = frameEl(`${EXT}/g.html`, BLANK)
  page.frames = [f]
  expect(await pageLoads()).toBe(true)
  page.frames = [f, g]
  f.load(`${EXT}/f.html`)
  expect(page.dispatched).toBe(0)
  g.load(`${EXT}/g.html`)
  expect(page.dispatched).toBe(1)
})

it('an embed main holds: its next load (its blank page’s) is stopped, the one after isn’t; one that stays, none', async () => {
  globals['location'] = { protocol: 'chrome-extension:', href: `${EXT}/p.html` }
  globals['origin'] = EXT
  await import('../src/preload')
  const loadOf = (target: object) => {
    let stopped = false
    loads[0]!({ target, stopImmediatePropagation: () => void (stopped = true) })
    return stopped
  }
  const e = frameEl(`${EXT}/f.html`, BLANK, { localName: 'embed' }).el
  expect(loadOf(e)).toBe(false)
  tell('chord-frame-held', e)
  expect([loadOf(e), loadOf(e)]).toEqual([true, false])
  tell('chord-frame-held', e)
  tell('chord-frame-stays', e)
  expect(loadOf(e)).toBe(false)
})

it('one main holds in a shadow root: its blank page’s load is stopped there, once a listener is on that root', async () => {
  globals['location'] = { protocol: 'chrome-extension:', href: `${EXT}/p.html` }
  globals['origin'] = EXT
  await import('../src/preload')
  const rootHeard: ((event: object) => void)[] = []
  const root = { addEventListener: (type: string, fn: (event: object) => void, capture: boolean) => void (type === 'load' && capture && rootHeard.push(fn)) }
  const f = frameEl(`${EXT}/f.html`, BLANK)
  f.el.getRootNode = () => root as never
  const at = { href: 'about:blank?chord-fresh-frame' }
  ;(f.el as Record<string, unknown>)['contentWindow'] = { location: at }
  tell('chord-frame-held', f.el)
  tell('chord-frame-held', f.el)
  expect(rootHeard).toHaveLength(1)
  let stopped = false
  rootHeard[0]!({ target: f.el, stopImmediatePropagation: () => void (stopped = true) })
  expect(stopped).toBe(true)
})

it('one main said stays, then holds after all (its extension’s navigation, after a site’s refused): waited for again', async () => {
  const f = frameEl(`${EXT}/f.html`, BLANK)
  page.frames = [f]
  globals['location'] = { protocol: 'chrome-extension:', href: `${EXT}/p.html` }
  globals['origin'] = EXT
  await import('../src/preload')
  tell('chord-frame-stays', f.el)
  tell('chord-frame-held', f.el)
  let stopped = false
  page.loads[0]!({ isTrusted: true, stopImmediatePropagation: () => void (stopped = true) })
  expect(stopped).toBe(true)
})

it('noApisHere clears non-configurable writable data properties when accessor redefinition throws (#946 r2)', async () => {
  globals['location'] = { protocol: 'chrome-extension:', href: `${EXT}/sbx.html` }
  globals['origin'] = 'null'
  await import('../src/preload')
  expect(into.mainWorld).toHaveLength(1)
  const world = runInNewContext(
    `const native = {}; Object.defineProperty(native, 'runtime', { value: { id: 'secret' }, writable: true, configurable: false, enumerable: true }); Object.defineProperty(globalThis, 'chrome', { value: native, writable: false, configurable: false }); (${into.mainWorld[0]!.toString()})(); ({ runtime: globalThis.chrome.runtime, desc: Object.getOwnPropertyDescriptor(globalThis.chrome, 'runtime') })`,
  ) as { runtime: unknown; desc: PropertyDescriptor }
  expect(world.runtime).toBeUndefined()
  expect(world.desc.writable).toBe(false)
})

it('disallowed extension subframe stops parsing, strips chrome, gives no APIs, and replaces with about:blank (#947 r2)', async () => {
  into.frameAllowed = false
  globals['top'] = {}
  globals['location'] = { protocol: 'chrome-extension:', href: `${EXT}/private.html` }
  globals['origin'] = EXT
  await import('../src/preload')
  expect(into.extension).toEqual([])
  expect(into.mainWorld).toHaveLength(1)
  const world = runInNewContext(
    `let stopped = 0, replaced = null; globalThis.stop = () => { stopped++; }; globalThis.location = { replace: (u) => { replaced = u; } }; globalThis.chrome = { runtime: { id: 'secret' } }; (${into.mainWorld[0]!.toString()})(); ({ stopped, replaced, runtime: globalThis.chrome?.runtime })`,
  ) as { stopped: number; replaced: string | null; runtime: unknown }
  expect(world).toEqual({ stopped: 1, replaced: 'about:blank', runtime: undefined })
})

it('disallowed opaque-origin extension subframe (non-WAR manifest sandbox page) also runs stopDisallowedFrame (#947 r2 Neon SF3)', async () => {
  into.frameAllowed = false
  globals['top'] = {}
  globals['location'] = { protocol: 'chrome-extension:', href: `${EXT}/sbx-private.html` }
  globals['origin'] = 'null'
  await import('../src/preload')
  expect(into.mainWorld).toHaveLength(1)
  const world = runInNewContext(
    `let stopped = 0, replaced = null; globalThis.stop = () => { stopped++; }; globalThis.location = { replace: (u) => { replaced = u; } }; globalThis.chrome = { runtime: { id: 'secret' } }; (${into.mainWorld[0]!.toString()})(); ({ stopped, replaced, runtime: globalThis.chrome?.runtime })`,
  ) as { stopped: number; replaced: string | null; runtime: unknown }
  expect(world).toEqual({ stopped: 1, replaced: 'about:blank', runtime: undefined })
})
