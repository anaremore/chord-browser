// Chord (#920): what an extension's world asks before Electron's scripting runs in a tab. A page that's no tab to extensions (an
// agent's) is a no; any other ID is Electron's to answer, as before.
import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'

const pages = vi.hoisted(() => new Map<number, { isDestroyed(): boolean; agent: boolean }>())
vi.mock('electron', () => ({
  app: { on() {}, getPath: () => '/nowhere', isReady: () => true },
  ipcMain: { handle() {}, on() {} },
  session: { defaultSession: {} },
  BaseWindow: { getAllWindows: () => [] },
  BrowserWindow: { getAllWindows: () => [] },
  Menu: class {},
  MenuItem: class {},
  Notification: class {},
  nativeImage: {},
  // As Electron's: a number made an integer on the way in, anything else refused (#921 r2, N1).
  webContents: {
    fromId: (id: unknown) => {
      if (typeof id !== 'number') throw new TypeError('Error processing argument at index 0, conversion failure')
      return pages.get(Math.trunc(id))
    },
  },
  webFrameMain: {},
}))
const { ElectronChromeExtensions } = await import('../src/browser')

// One library to a session: a session of its own for each.
const session = () => Object.assign(new EventEmitter(), {
  extensions: Object.assign(new EventEmitter(), { getAllExtensions: () => [], getExtension: () => null }),
  cookies: new EventEmitter(),
  serviceWorkers: new EventEmitter(),
  registerPreloadScript() {},
})

it.each<[string, unknown, boolean]>([
  ['your tab', 1, true],
  ['an agent’s tab', 2, false],
  ['an agent’s tab that has gone', 3, true],
  ['no page at all', 99, true],
  ['not a number', '2', true],
  ['a fraction of an agent’s ID: Electron’s own check refuses it', 2.5, true],
  ['NaN', Number.NaN, true],
])('%s', (_what, tabId, scriptable) => {
  pages.set(1, { isDestroyed: () => false, agent: false })
  pages.set(2, { isDestroyed: () => false, agent: true })
  pages.set(3, { isDestroyed: () => true, agent: true })
  const library = new ElectronChromeExtensions({ license: 'GPL-3.0', session: session() as never, preloadPath: import.meta.filename, hiddenTab: (c) => (c as unknown as { agent: boolean }).agent })
  const tabs = (library as unknown as { api: { tabs: { scriptable(event: unknown, tabId: unknown): boolean } } }).api.tabs
  expect(tabs.scriptable({}, tabId)).toBe(scriptable)
})

it('with no say from the app, every ID is Electron’s', () => {
  pages.set(2, { isDestroyed: () => false, agent: true })
  const library = new ElectronChromeExtensions({ license: 'GPL-3.0', session: session() as never, preloadPath: import.meta.filename })
  expect((library as unknown as { api: { tabs: { scriptable(event: unknown, tabId: unknown): boolean } } }).api.tabs.scriptable({}, 2)).toBe(true)
})
