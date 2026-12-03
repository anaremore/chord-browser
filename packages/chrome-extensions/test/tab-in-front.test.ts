// Chord (#745): which tab is in front is the app's to say. The library records it, and asks the app to show one only when an
// extension asks for that.
import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: {}, ipcMain: {}, webContents: {}, BaseWindow: { getAllWindows: () => [] }, BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null }, nativeImage: {} }))
const { TabsAPI } = await import('../src/browser/api/tabs')
const { ExtensionStore } = await import('../src/browser/store')

function setup() {
  const selectTab = vi.fn()
  const store = new ExtensionStore({ selectTab } as never)
  const sent: [string, ...unknown[]][] = []
  const send = (name: string, ...args: unknown[]) => void sent.push([name, ...args])
  /** What's sent to each extension, whole or as each may see it. */
  const sendToEach = (name: string, argsFor: (id: string) => unknown[] | null) => void sent.push([name, ...(argsFor('ext') ?? [])])
  const handlers: Record<string, (...args: unknown[]) => unknown> = {}
  const router = { apiHandler: () => (name: string, fn: (...args: unknown[]) => unknown) => void (handlers[name] = fn), apiEvents: () => () => undefined, broadcastEvent: send, sendToEach }
  const api = new TabsAPI({ router, store, permissions: { tabFor: (_id: string, tab: object) => tab } } as never)
  const window = Object.assign(new EventEmitter(), { id: 1, isDestroyed: () => false, getSize: () => [800, 600] })
  const add = (id: number) => {
    const tab = Object.assign(new EventEmitter(), {
      id,
      mainFrame: { url: `https://${id}.test/` },
      isDestroyed: () => false,
      getURL: () => `https://${id}.test/`,
      getTitle: () => '',
      getType: () => 'window',
      isLoading: () => false,
      isLoadingMainFrame: () => false,
      isCurrentlyAudible: () => false,
    })
    store.addTab(tab as never, window as never)
    return tab
  }
  const query = async (info: object) => ((await handlers['tabs.query']!({ extension: { id: 'ext' } }, info)) as { id: number }[]).map((tab) => tab.id)
  /** `highlighted` is the same tab, always: Chord has no selection of several. */
  const active = async () => {
    const ids = await query({ active: true })
    expect(await query({ highlighted: true })).toEqual(ids)
    return ids
  }
  return { api, store, add, active, selectTab, sent, call: (name: string, ...args: unknown[]) => handlers[name]!({ extension: { id: 'ext', url: 'chrome-extension://ext/' } }, ...args) }
}

it('a tab added behind: extensions hear of it as it is, and the app isn’t asked to show it', async () => {
  const t = setup()
  t.add(1)
  t.api.onActivated(1)
  t.sent.length = 0
  t.add(2)
  expect(t.sent.map(([name, arg]) => [name, (arg as { id: number; active: boolean }).id, (arg as { active: boolean }).active])).toEqual([['tabs.onCreated', 2, false]])
  expect(await t.active()).toEqual([1])
  expect(t.selectTab).not.toHaveBeenCalled()
})

it('the app shows another: recorded, said once, and the app isn’t asked again', async () => {
  const t = setup()
  t.add(1)
  t.add(2)
  t.sent.length = 0
  t.api.onActivated(2)
  t.api.onActivated(2)
  expect(t.sent).toEqual([['tabs.onActivated', { tabId: 2, windowId: 1 }]])
  expect(await t.active()).toEqual([2])
  expect(t.selectTab).not.toHaveBeenCalled()
})

it.each([
  ['an app that shows it at once, and says so', true],
  ['one that says so later, or not at all', false],
])('an extension asks for a tab to be shown: %s', async (_name, says) => {
  const t = setup()
  t.add(1)
  const two = t.add(2)
  t.sent.length = 0
  if (says) t.selectTab.mockImplementation((tab: { id: number }) => t.api.onActivated(tab.id))
  await t.call('tabs.update', 2, { active: true })
  expect(t.selectTab.mock.calls.map(([tab]) => tab)).toEqual([two])
  expect(t.sent.filter(([name]) => name === 'tabs.onActivated')).toEqual([['tabs.onActivated', { tabId: 2, windowId: 1 }]])
  expect(await t.active()).toEqual([2])
})

it('one it doesn’t ask to be shown isn’t', async () => {
  const t = setup()
  t.add(1)
  t.api.onActivated(1)
  t.add(2)
  await t.call('tabs.update', 2, { active: false })
  await t.call('tabs.update', 2, {})
  expect(t.selectTab).not.toHaveBeenCalled()
  expect(await t.active()).toEqual([1])
})

it('the only tab closed, one opened behind: not the one shown until it is, and then it’s said', async () => {
  const t = setup()
  const one = t.add(1)
  t.api.onActivated(1)
  one.isDestroyed = () => true
  one.emit('destroyed')
  t.sent.length = 0
  t.add(2)
  expect(t.sent.map(([name, arg]) => [name, (arg as { active: boolean }).active])).toEqual([['tabs.onCreated', false]])
  expect(await t.active()).toEqual([])
  t.api.onActivated(2)
  expect(t.sent.at(-1)).toEqual(['tabs.onActivated', { tabId: 2, windowId: 1 }])
  expect(await t.active()).toEqual([2])
})
