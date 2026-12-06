// Chord (#920, #921 r3): what an extension's world asks before Electron's scripting runs in a tab. A yes only for a page
// there is now that's not hidden from extensions; anything else is a no, answered as Electron does for a missing tab.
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
  ['an agent’s tab that has gone', 3, false],
  ['your tab that has gone (r4, N4)', 4, false],
  ['no page at all (B1: none to find now, so none later)', 99, false],
  ['not a number', '2', false],
  ['a fraction of an agent’s ID', 2.5, false],
  ['NaN', Number.NaN, false],
])('%s', (_what, tabId, scriptable) => {
  pages.set(1, { isDestroyed: () => false, agent: false })
  pages.set(2, { isDestroyed: () => false, agent: true })
  pages.set(3, { isDestroyed: () => true, agent: true })
  pages.set(4, { isDestroyed: () => true, agent: false })
  const library = new ElectronChromeExtensions({ license: 'GPL-3.0', session: session() as never, preloadPath: import.meta.filename, hiddenTab: (c) => (c as unknown as { agent: boolean }).agent })
  const tabs = (library as unknown as { api: { tabs: { scriptable(event: unknown, tabId: unknown): boolean } } }).api.tabs
  expect(tabs.scriptable({}, tabId)).toBe(scriptable)
})

it('with no say from the app, every page there is', () => {
  pages.set(2, { isDestroyed: () => false, agent: true })
  const library = new ElectronChromeExtensions({ license: 'GPL-3.0', session: session() as never, preloadPath: import.meta.filename })
  const tabs = (library as unknown as { api: { tabs: { scriptable(event: unknown, tabId: unknown): boolean } } }).api.tabs
  expect([tabs.scriptable({}, 2), tabs.scriptable({}, 99)]).toEqual([true, false])
})
