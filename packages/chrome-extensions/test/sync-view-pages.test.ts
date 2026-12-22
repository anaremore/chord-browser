// Chord (#1017): the view of `storage.sync` (src/renderer/sync-view.ts) is there in an extension's own pages, whichever world
// their script runs in: a page's (its own world), and a Manifest V2 background page's or an offscreen document's (the
// preload's too), before the library's own script reads `storage`.
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  ipcRenderer: { invoke: async () => undefined, send() {}, on() {}, off() {} },
  contextBridge: { executeInMainWorld: ({ func, args = [] }: { func: (...a: unknown[]) => unknown; args?: unknown[] }) => func(...args) },
  webFrame: {},
}))
const { injectIntoExtension } = await import('../src/renderer')

const define = Object.defineProperty
afterEach(() => {
  Object.defineProperty = define
  vi.unstubAllGlobals()
  delete (process as { contextIsolated?: boolean }).contextIsolated
})

it.each([
  ['a page', true, 3],
  ['an offscreen document', false, 3],
  ['a Manifest V2 background page', false, 2],
])('%s', async (_what, contextIsolated, manifest_version) => {
  const event = () => ({ addListener() {}, removeListener() {}, hasListener: () => false, hasListeners: () => false })
  const written: object[] = []
  const area = () => ({ onChanged: event(), get: async () => ({}), getKeys: async () => [], set: async (items: object) => void written.push(items), remove: async () => undefined, clear: async () => undefined })
  const [local, own] = [area(), area()]
  const id = 'a'.repeat(32)
  vi.stubGlobal('location', { origin: `chrome-extension://${id}`, href: `chrome-extension://${id}/p.html` })
  const base = { local, sync: own, onChanged: event() }
  vi.stubGlobal('chrome', { runtime: { id, getManifest: () => ({ manifest_version, permissions: ['storage'] }), onMessage: event(), onConnect: event() }, i18n: {}, storage: base })
  define(process, 'contextIsolated', { value: contextIsolated, configurable: true })
  // The library keeps the global `chrome` for good (#921): here, it's left so the next row can have its own.
  Object.defineProperty = ((o: object, key: PropertyKey, d: PropertyDescriptor) => define(o, key, o === globalThis ? { ...d, configurable: true } : d)) as typeof define
  injectIntoExtension(id)
  const { storage } = (globalThis as unknown as { chrome: { storage: Record<'sync' | 'local', { set(items: object): Promise<void> }> } }).chrome
  // Put on Chromium's own `storage`, before the library made one of its own from it.
  expect(storage).not.toBe(base)
  expect([base.sync === own, storage.sync === base.sync]).toEqual([false, true])
  await storage.sync.set({ a: 1 })
  await storage.local.set({ b: 1 })
  expect(written).toEqual([{ a: 1, __chord_sync__: expect.any(String) }, { b: 1 }])
})
