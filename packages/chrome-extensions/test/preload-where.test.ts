// Chord (#921 r4, r5): which documents preload.ts gives an extension's APIs, by the document's own origin. Its page, and
// a blob: or filesystem: document it made; never a website's, a sandboxed page's (opaque), or a blank one of its.
import { afterEach, expect, it, vi } from 'vitest'

const into = vi.hoisted(() => ({ extension: [] as string[], contentScripts: 0, webFrame: {} as object, agentTab: false }))
vi.mock('electron', () => ({
  contextBridge: { executeInMainWorld: () => undefined },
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
  vi.resetModules()
})

it.each<[string, string, string, string[]]>([
  ['its page', 'chrome-extension:', EXT, [ID]],
  ['a blob: document it made', 'blob:', EXT, [ID]],
  ['a filesystem: document it made', 'filesystem:', EXT, [ID]],
  ['a sandboxed page of its (an opaque origin)', 'chrome-extension:', 'null', []],
  ['a blank document of its', 'about:', EXT, []],
  ['a website', 'https:', 'https://example.com', []],
  ['a website’s blob: document', 'blob:', 'https://example.com', []],
  ['a page whose origin isn’t an extension’s ID', 'chrome-extension:', 'chrome-extension://not-an-id', []],
])('%s', async (_what, protocol, origin, given) => {
  globals['location'] = { protocol }
  globals['origin'] = origin
  await import('../src/preload')
  expect([into.extension, loads.length]).toEqual([given, given.length])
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
  globals['location'] = { protocol: 'chrome-extension:' }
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
