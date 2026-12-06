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

globalThis.document = { addEventListener: (type: string, listener: (event: object) => void, capture: boolean) => void (type === 'load' && capture && loads.push(listener)) } as never
afterEach(() => {
  loads.length = 0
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
