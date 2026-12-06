// Chord (#921 r4, r5): which documents preload.ts gives an extension's APIs, by the document's own origin. Its page, and
// a blob: or filesystem: document it made; never a website's, a sandboxed page's (opaque), or a blank one of its.
import { runInNewContext } from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'

const into = vi.hoisted(() => ({ extension: [] as string[], contentScripts: 0, webFrame: {} as object, agentTab: false, mainWorld: [] as (() => void)[] }))
vi.mock('electron', () => ({
  contextBridge: { executeInMainWorld: ({ func }: { func: () => void }) => void into.mainWorld.push(func) },
  // Main's answer to whether the frame's page is an agent's tab's (frame-gate.ts).
  ipcRenderer: { sendSync: (channel: string) => channel === 'chord:agent-tab' && into.agentTab },
  // No isolated worlds to look at unless a row gives some: the content scripts' branch does nothing then.
  get webFrame() {
    return into.webFrame
  },
}))
vi.mock('../src/renderer', () => ({
  injectIntoExtension: (id: string) => void into.extension.push(id),
  injectIntoContentScripts: () => void into.contentScripts++,
}))

/** The document's capture listeners for `load`, as the preload adds them. */
const loads = vi.hoisted(() => [] as ((event: object) => void)[])
const ID = 'a'.repeat(32)
const EXT = `chrome-extension://${ID}`
const globals = globalThis as unknown as Record<string, unknown>

globalThis.document = {
  addEventListener: (type: string, listener: (event: object) => void, capture: boolean) => void (type === 'load' && capture && loads.push(listener)),
  querySelectorAll: (selector: string) => inSelector(page.frames, selector),
} as never
/** The ones of `frames` a selector of element names picks. */
const inSelector = (frames: object[], selector: string) => frames.filter((f) => selector.split(/,\s*/).includes((f as { localName: string }).localName))
/** The window's capture listeners for its own `load`, what it dispatched again, its frames, and the mutation observers made. */
const page = vi.hoisted(() => ({ loads: [] as ((event: object) => void)[], dispatched: 0, frames: [] as object[], observers: [] as (() => void)[] }))
globals['window'] = {
  addEventListener: (type: string, listener: (event: object) => void, capture: boolean) => void (type === 'load' && capture && page.loads.push(listener)),
  dispatchEvent: (event: Event) => void (event.type === 'load' && page.dispatched++),
}
globals['MutationObserver'] = class {
  constructor(private readonly seen: () => void) {}
  observe() {
    page.observers.push(this.seen)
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
  // Main's answer, kept for the document's other preloads (frame-gate.ts): each row is a document of its own.
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('chord.agentTabPage')]
  delete globals['location']
  delete globals['origin']
  delete globals['top']
  into.extension = []
  into.contentScripts = 0
  into.webFrame = {}
  into.agentTab = false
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
  // `chrome` kept as Electron's (it can't be replaced): what of it reaches a tab goes.
  const kept = { tabs, scripting: {}, userScripts: {}, runtime: {} }
  const page2 = { } as Record<string, unknown>
  Object.defineProperty(page2, 'chrome', { value: kept, writable: false, configurable: false })
  runInNewContext(`(${into.mainWorld[0]!.toString()})()`, page2)
  expect([kept.tabs, kept.scripting, kept.userScripts, typeof kept.runtime]).toEqual([undefined, undefined, undefined, 'object'])
})

// #941: a frame of its document shows a blank page of its own first (Chord's main, fresh-frames.ts); that load alone is
// stopped before the page's own listeners hear it.
it.each<[string, string, unknown, boolean]>([
  ['its frame’s blank page, on its way to the extension’s document', 'iframe', 'about:blank?chord-fresh-frame', true],
  ['a <frame>’s', 'frame', 'about:blank?chord-fresh-frame', true],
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
// frame below the top, none (frame-gate.ts), now that the session's frame preloads load in every frame.
it.each<[string, 'top' | 'frame', boolean, number]>([
  ['a tab’s top frame', 'top', false, 1],
  ['a frame below it', 'frame', false, 0],
  ['an agent’s tab’s frame below its top', 'frame', true, 1],
])('a content script’s world in %s', async (_what, where, agentTab, worlds) => {
  globals['location'] = { protocol: 'https:' }
  globals['origin'] = 'https://example.com'
  globals['top'] = where === 'top' ? globalThis : {}
  into.webFrame = { getIsolatedWorlds: () => [1 << 20], on: () => undefined }
  into.agentTab = agentTab
  await import('../src/preload')
  expect([into.extension, into.contentScripts]).toEqual([[], worlds])
})

/** A frame element of the page: its address, its document (as the page can read it), what's set on it. */
type Doc = { URL: string; readyState: string; querySelectorAll?: (selector: string) => object[] }
function frameEl(src: string, doc: Doc | null | 'cross-origin', more: { srcdoc?: boolean; sandbox?: string[]; localName?: string } = {}) {
  const heard: (() => void)[] = []
  const windowHeard: (() => void)[] = []
  const el = {
    localName: more.localName ?? 'iframe',
    // An object's address is its `data` (it has no `src`).
    src: more.localName === 'object' ? '' : src,
    data: src,
    /** Its document's window's load listeners, and that load (its preload's, dispatched again). */
    contentWindow: { addEventListener: (type: string, fn: () => void) => void (type === 'load' && windowHeard.push(fn)), load: () => windowHeard.splice(0).forEach((fn) => fn()) },
    isConnected: true,
    doc,
    sandbox: more.sandbox ? { length: more.sandbox.length, contains: (t: string) => more.sandbox!.includes(t) } : { length: 0, contains: () => false },
    hasAttribute: (n: string) => n === 'srcdoc' && !!more.srcdoc,
    get contentDocument() {
      if (el.doc === 'cross-origin') throw new Error('cross-origin')
      return el.doc
    },
    addEventListener: (type: string, fn: () => void) => void (type === 'load' && heard.push(fn)),
    /** Its own document has loaded. */
    load(url: string, frames: object[] = []) {
      el.doc = { URL: url, readyState: 'complete', querySelectorAll: (selector: string) => inSelector(frames, selector) }
      for (const fn of heard) fn()
    },
  }
  return el
}
const BLANK = { URL: 'about:blank', readyState: 'complete' }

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

it('a sandboxed frame that can run scripts is waited for', async () => {
  page.frames = [frameEl(`${EXT}/f.html`, BLANK, { sandbox: ['allow-scripts', 'allow-same-origin'] })]
  expect(await pageLoads()).toBe(true)
})

it('its load: dispatched again once the frame on its way is gone', async () => {
  const f = frameEl(`${EXT}/f.html`, BLANK)
  page.frames = [f]
  expect(await pageLoads()).toBe(true)
  f.isConnected = false
  for (const seen of [...page.observers]) seen()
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


it('an object of its own on its way is waited for; an embed, whose document can’t be read, isn’t', async () => {
  const o = frameEl(`${EXT}/f.html`, BLANK, { localName: 'object' })
  page.frames = [o, frameEl(`${EXT}/g.html`, BLANK, { localName: 'embed' })]
  expect(await pageLoads()).toBe(true)
  o.load(`${EXT}/f.html`)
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
  // Its document's load, dispatched again there.
  f.contentWindow.load()
  expect(page.dispatched).toBe(1)
})
