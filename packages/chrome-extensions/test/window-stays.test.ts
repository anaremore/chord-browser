// Chord (#849): `windows.remove` asks a window to close, and its page may keep it. It's gone once it has closed.
import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: {}, ipcMain: {}, webContents: {}, BaseWindow: { getAllWindows: () => [] }, BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null }, nativeImage: {} }))
const { WindowsAPI } = await import('../src/browser/api/windows')
const { ExtensionStore } = await import('../src/browser/store')

class Win extends EventEmitter {
  destroyed = false
  constructor(readonly id: number) {
    super()
  }
  isDestroyed = () => this.destroyed
  isFocused = () => true
  isMaximized = () => false
  isMinimized = () => false
  isFullScreen = () => false
  isAlwaysOnTop = () => false
  getPosition = () => [0, 0]
  getSize = () => [400, 300]
  closes() {
    this.destroyed = true
    this.emit('closed')
  }
}

async function setup(app: { removeWindow?: (window: Win) => void } = {}) {
  const made = new Win(7)
  const store = new ExtensionStore({ createWindow: async () => made, ...app } as never)
  const sent: unknown[][] = []
  const handlers: Record<string, (...args: unknown[]) => unknown> = {}
  const router = { apiHandler: () => (name: string, fn: (...args: unknown[]) => unknown) => void (handlers[name] = fn), apiEvents: () => () => undefined, broadcastEvent: (...args: unknown[]) => void sent.push(args) }
  new WindowsAPI({ router, store, session: { isPersistent: () => true }, permissions: {} } as never)
  const call = (name: string, ...args: unknown[]) => handlers[name]!({ extension: { id: 'ext', url: 'chrome-extension://ext/' } }, ...args)
  await call('windows.create', {})
  sent.length = 0
  const all = () => (call('windows.getAll') as { id: number }[]).map(({ id }) => id)
  return { made, store, call, sent, all }
}

it('its page keeps it (Stay): the extension still finds it, hears nothing, and can ask again', async () => {
  const removeWindow = vi.fn()
  const t = await setup({ removeWindow })
  await t.call('windows.remove', 7)
  expect([removeWindow.mock.calls, t.sent, t.all()]).toEqual([[[t.made]], [], [7]])
  expect(t.call('windows.get', 7)).toMatchObject({ id: 7 })
  await t.call('windows.remove', 7)
  expect(removeWindow).toHaveBeenCalledTimes(2)
})

it.each([
  ['at once', true],
  ['later, once you choose Leave', false],
])('it closes %s: said once, and it’s gone', async (_name, atOnce) => {
  const removeWindow = vi.fn((window: Win) => void (atOnce && window.closes()))
  const t = await setup({ removeWindow })
  await t.call('windows.remove', 7)
  if (!atOnce) t.made.closes()
  expect([t.sent, t.all(), t.call('windows.get', 7)]).toEqual([[['windows.onRemoved', 7]], [], { id: -1 }])
  // The app isn't asked to close what has closed.
  expect(removeWindow).toHaveBeenCalledTimes(1)
})

it('closed by you: said once, and the app isn’t asked to close it', async () => {
  const removeWindow = vi.fn()
  const t = await setup({ removeWindow })
  t.made.closes()
  expect([t.sent, t.all(), removeWindow.mock.calls]).toEqual([[['windows.onRemoved', 7]], [], []])
})

it('it closes before the extension has it: not added, never said, and the extension hears why', async () => {
  const t = await setup({})
  const gone = new Win(8)
  t.store.impl.createWindow = async () => {
    gone.closes()
    return gone as never
  }
  await expect(t.call('windows.create', {})).rejects.toThrow('The window has closed')
  expect([t.sent, t.all()]).toEqual([[], [7]])
})

it('one that’s gone and still in the store isn’t listed', async () => {
  const t = await setup({})
  t.made.destroyed = true
  expect([t.all(), t.call('windows.get', 7)]).toEqual([[], { id: -1 }])
})

it('a tab comes as its window has closed: the window isn’t added', async () => {
  const t = await setup({})
  const gone = new Win(8)
  gone.closes()
  t.store.addTab({ id: 1 } as never, gone as never)
  expect([[...t.store.windows], t.sent]).toEqual([[t.made], []])
})

it('its last tab goes, and another comes: watched once, so it’s said to have come once, and gone once', async () => {
  const t = await setup({})
  const browser = new Win(9)
  const tab = (id: number) => ({ id }) as never
  for (const id of [1, 2, 3]) {
    t.store.addTab(tab(id), browser as never)
    const added = [...t.store.tabs].at(-1)!
    expect(t.all()).toEqual([7, 9])
    if (id < 3) t.store.removeTab(added)
  }
  browser.emit('focus')
  browser.closes()
  expect(t.sent.map(([name, what]) => [name, (what as { id?: number }).id ?? what])).toEqual([['windows.onCreated', 9], ['windows.onFocusChanged', 9], ['windows.onRemoved', 9]])
  expect(t.all()).toEqual([7])
})

it('the last focused one closes: none is, until another gets the focus', async () => {
  const t = await setup({})
  expect(t.call('windows.getLastFocused')).toMatchObject({ id: 7 })
  t.made.closes()
  expect([t.store.lastFocusedWindowId, t.call('windows.getLastFocused')]).toEqual([undefined, null])
  const [next, other] = [new Win(9), new Win(10)]
  for (const window of [next, other]) t.store.addWindow(window as never)
  expect(t.call('windows.getLastFocused')).toMatchObject({ id: 9 })
  // Another that closes changes nothing.
  other.closes()
  expect(t.call('windows.getLastFocused')).toMatchObject({ id: 9 })
})
