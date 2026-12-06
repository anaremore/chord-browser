// Chord (#921 r4, r5): which documents preload.ts gives an extension's APIs, by the document's own origin. Its page, and
// a blob: or filesystem: document it made; never a website's, a sandboxed page's (opaque), or a blank one of its.
import { afterEach, expect, it, vi } from 'vitest'

const into = vi.hoisted(() => ({ extension: [] as string[], contentScripts: 0 }))
vi.mock('electron', () => ({
  contextBridge: { executeInMainWorld: () => undefined },
  // No isolated worlds to look at: the content scripts' branch does nothing here.
  webFrame: {},
}))
vi.mock('../src/renderer', () => ({
  injectIntoExtension: (id: string) => void into.extension.push(id),
  injectIntoContentScripts: () => void into.contentScripts++,
}))

const ID = 'a'.repeat(32)
const EXT = `chrome-extension://${ID}`
const globals = globalThis as unknown as Record<string, unknown>

afterEach(() => {
  delete globals['location']
  delete globals['origin']
  into.extension = []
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
  expect(into.extension).toEqual(given)
})
