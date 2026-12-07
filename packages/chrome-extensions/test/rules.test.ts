// Chord: what every handler and event of the library needs of an extension, all in one table: one that's added, or whose
// need changes, is here or this fails. And that each thing the extension side calls, and each event main sends, is in it.
import { EventEmitter } from 'node:events'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, it, vi } from 'vitest'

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
  webContents: {},
  webFrameMain: {},
}))
const { ElectronChromeExtensions } = await import('../src/browser')

const session = Object.assign(new EventEmitter(), {
  extensions: Object.assign(new EventEmitter(), { getAllExtensions: () => [], getExtension: () => null }),
  cookies: new EventEmitter(),
  serviceWorkers: new EventEmitter(),
  registerPreloadScript() {},
})
const library = new ElectronChromeExtensions({ license: 'GPL-3.0', session: session as never, preloadPath: import.meta.filename })
const { handlers, events } = (library as unknown as { ctx: { router: { rules(): Record<'handlers' | 'events', Record<string, { permission: string; content?: unknown; tabs?: true }>> } } }).ctx.router.rules()
const said = (rules: typeof handlers) => Object.fromEntries(Object.entries(rules).map(([name, { permission, content, tabs }]) => [name, `${permission}${content ? ', content scripts' : ''}${tabs ? ', tabs as it may see them' : ''}`]))
const all = (names: string[], rule: string) => Object.fromEntries(names.map((name) => [name, rule]))

it('every handler', () => {
  expect(said(handlers)).toEqual({
    ...all(['BadgeBackgroundColor', 'BadgeText', 'Title', 'Popup'].flatMap((p) => [`browserAction.get${p}`, `browserAction.set${p}`]), 'none'),
    ...all(['browserAction.getUserSettings', 'browserAction.setIcon', 'browserAction.openPopup', 'commands.getAll', 'runtime.openOptionsPage'], 'none'),
    ...all(['contextMenus.create', 'contextMenus.remove', 'contextMenus.removeAll'], 'contextMenus'),
    ...all(['cookies.get', 'cookies.getAll', 'cookies.set', 'cookies.remove', 'cookies.getAllCookieStores'], 'cookies'),
    ...all(['notifications.clear', 'notifications.create', 'notifications.getAll', 'notifications.getPermissionLevel', 'notifications.update'], 'notifications'),
    ...all(['permissions.contains', 'permissions.getAll', 'permissions.remove', 'permissions.request'], 'none'),
    ...all(['runtime.connectNative', 'runtime.disconnectNative', 'runtime.sendNativeMessage'], 'nativeMessaging'),
    ...all(['clear', 'get', 'getBytesInUse', 'getKeys', 'remove', 'set'].map((n) => `storage.session.${n}`), 'storage, content scripts'),
    'storage.session.setAccessLevel': 'storage',
    ...all(['create', 'get', 'getAllInWindow', 'getCurrent', 'query', 'update'].map((n) => `tabs.${n}`), 'none, tabs as it may see them'),
    ...all(['goBack', 'goForward', 'insertCSS', 'reload', 'remove', 'scriptable'].map((n) => `tabs.${n}`), 'none'),
    ...all(['webNavigation.getFrame', 'webNavigation.getAllFrames'], 'webNavigation'),
    ...all(['create', 'get', 'getAll', 'getCurrent', 'getLastFocused'].map((n) => `windows.${n}`), 'none, tabs as it may see them'),
    ...all(['remove', 'update'].map((n) => `windows.${n}`), 'none'),
  })
})

it('every event', () => {
  expect(said(events)).toEqual({
    ...all(['runtime.onInstalled'], 'none'),
    'browserAction.onClicked': 'none, tabs as it may see them',
    'contextMenus.onClicked': 'contextMenus, tabs as it may see them',
    'cookies.onChanged': 'cookies',
    ...all(['notifications.onClicked', 'notifications.onClosed'], 'notifications'),
    ...all(['permissions.onAdded', 'permissions.onRemoved'], 'none'),
    'storage.session.onChanged': 'storage, content scripts',
    ...all(['tabs.onCreated', 'tabs.onUpdated'], 'none, tabs as it may see them'),
    ...all(['tabs.onActivated', 'tabs.onRemoved'], 'none'),
    ...all(['onBeforeNavigate', 'onCommitted', 'onCompleted', 'onCreatedNavigationTarget', 'onDOMContentLoaded', 'onHistoryStateUpdated'].map((n) => `webNavigation.${n}`), 'webNavigation'),
    ...all(['windows.onBoundsChanged', 'windows.onCreated', 'windows.onFocusChanged', 'windows.onRemoved'], 'none'),
  })
})

const src = resolve(import.meta.dirname, '../src')
const sources = (dir: string) => (readdirSync(join(src, dir), { recursive: true }) as string[]).filter((f) => f.endsWith('.ts')).map((f) => readFileSync(join(src, dir, f), 'utf8')).join('\n')

it('each event main sends by name is one of them', () => {
  const sent = [...sources('browser').matchAll(/(?:sendEvent|sendToEach|broadcastEvent|queueAndSendEvent|sendNavigationEvent)\(\s*(?:[\w.]+,\s*)?'([\w.]+)'/g)].map((m) => (m[1]!.includes('.') ? m[1]! : `webNavigation.${m[1]}`))
  expect(sent.length).toBeGreaterThan(15)
  for (const name of sent) expect(Object.keys(events), name).toContain(name)
})

it('each call the extension side makes has a handler', () => {
  const called = [...sources('renderer').matchAll(/(?:invokeExtension|invoke)\(\s*'([\w.]+)'(?!\s*,\s*\{)/g)].map((m) => m[1]!)
  expect(called.length).toBeGreaterThan(50)
  for (const name of called) expect(Object.keys(handlers), name).toContain(name)
})

it('the channels main listens on are these alone', () => {
  const channels = [...sources('browser').matchAll(/(?:ipcMain|\bipc)\.(?:handle|on)\(\s*([^,]+),/g)].map((m) => m[1]!.trim())
  expect([...new Set(channels)].sort()).toEqual(["'crx-add-listener'", "'crx-brought-back'", "'crx-msg'", "'crx-remove-listener'", "'crx-scriptable'", 'channel'])
})
