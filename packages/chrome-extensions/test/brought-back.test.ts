// Chord (#732): what an extension's open page has as it's brought back, however often it's given something and has it taken back. The library's own
// script for a page, over a stand-in for Chromium's `chrome` and for Electron's bridge. In the real ones: extensions.spec.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Fn = (...args: unknown[]) => unknown
const main = vi.hoisted(() => ({ on: new Map<string, ((...args: unknown[]) => unknown)[]>(), sent: [] as unknown[][], called: [] as unknown[] }))
// As Electron's bridge: a function that goes over it is another one at the other side, each time it goes.
const across = (value: unknown): unknown => (typeof value === 'function' ? (...args: unknown[]) => across((value as Fn)(...args.map(across))) : value)
const bridged = (value: object) => Object.fromEntries(Object.entries(value).map(([name, one]) => [name, across(one)]))
vi.mock('electron', () => ({
  ipcRenderer: {
    invoke: async (_channel: string, _id: string, name: string) => void main.called.push(name),
    send: (...args: unknown[]) => void main.sent.push(args),
    on: (channel: string, run: Fn) => void main.on.set(channel, [...(main.on.get(channel) ?? []), run]),
    off() {},
  },
  contextBridge: { executeInMainWorld: ({ func, args = [] }: { func: Fn; args?: unknown[] }) => func(...args.map((arg) => (typeof arg === 'object' && arg ? bridged(arg) : arg))) },
  webFrame: {},
}))
const { injectIntoExtension } = await import('../src/renderer')

/** One of Chromium's events, with its methods on its class, as there. */
class Native {
  readonly heardBy = new Set<Fn>()
  addListener(callback: Fn) {
    this.heardBy.add(callback)
  }
  removeListener(callback: Fn) {
    this.heardBy.delete(callback)
  }
  hasListener(callback: Fn) {
    return this.heardBy.has(callback)
  }
  hasListeners() {
    return this.heardBy.size > 0
  }
  dispatch(...args: unknown[]) {
    for (const callback of this.heardBy) callback(...args)
  }
}
type Event = Pick<Native, 'addListener' | 'removeListener'>
type Page = Record<string, Record<string, Event & Fn>> & { mine?: unknown }

let id: string
let n = 0
/** Chromium's own `chrome`, in a frame that's made when the extension has these. */
let living: { runtime: { id?: string }; alarms?: { onAlarm: Native }; storage?: { onChanged: Native } }
const chromium = (permissions: string[]) => {
  const manifest = { manifest_version: 3, permissions, optional_permissions: ['alarms'] }
  living = {
    runtime: { id, getManifest: () => manifest, onMessage: new Native(), onConnect: new Native() },
    i18n: { getMessage() {} },
    ...(permissions.includes('storage') ? { storage: { local: {}, onChanged: new Native() } } : {}),
    ...(permissions.includes('alarms') ? { alarms: { onAlarm: new Native(), create() {} } } : {}),
  } as never
  return living
}
const page = () => (globalThis as unknown as { chrome: Page }).chrome
/** It's loaded again with these, and this page is brought back. */
const has = async (...permissions: string[]) => {
  delete living.runtime.id
  chromium(permissions)
  main.sent.length = 0
  for (const run of main.on.get('crx-loaded-again')!) run({}, 1)
  await vi.waitFor(() => expect(main.sent.filter(([channel]) => channel === 'crx-brought-back')).toEqual([['crx-brought-back', 1, true]]))
}
/** Main sends one of the library's events to this page. */
const mainSends = (name: string, ...args: unknown[]) => {
  for (const run of main.on.get(`crx-${name}`) ?? []) run({}, id, ...args)
}
const toMain = (channel: string, name: string) => main.sent.filter(([c, , event]) => c === channel && event === name).length

beforeEach(() => {
  id = String.fromCharCode(97 + n++).repeat(32)
  main.on.delete('crx-loaded-again')
  const frame = () => ({ style: { setProperty() {} }, setAttribute() {}, remove() {}, contentWindow: undefined as unknown, onload: undefined as Fn | undefined })
  vi.stubGlobal('location', { origin: `chrome-extension://${id}`, href: `chrome-extension://${id}/p.html` })
  vi.stubGlobal('document', {
    createElement: frame,
    documentElement: {
      append: (made: ReturnType<typeof frame>) => {
        made.contentWindow = { chrome: living }
        queueMicrotask(() => made.onload!())
      },
    },
  })
  const window = {}
  vi.stubGlobal('window', Object.assign(window, { top: window }))
  Object.defineProperty(process, 'contextIsolated', { value: true, configurable: true })
})
afterEach(() => {
  vi.unstubAllGlobals()
  delete (process as { contextIsolated?: boolean }).contextIsolated
})
const opened = (...permissions: string[]) => {
  vi.stubGlobal('chrome', chromium(permissions))
  injectIntoExtension(id)
}

describe('given, taken back, and given again (Neon’s B2 on #867)', () => {
  it.each<[string, string, string, (...args: unknown[]) => void]>([
    ['one of Chromium’s APIs', 'alarms', 'onAlarm', (...args) => living.alarms!.onAlarm.dispatch(...args)],
    ['one of the library’s', 'notifications', 'onClicked', (...args) => mainSends('notifications.onClicked', ...args)],
  ])('%s is as in a page that’s just opened: its events are there, and what listened the last time doesn’t', async (_what, api, event, says) => {
    const heard: string[] = []
    /** One of its own each time, and the very same each time. */
    const always = (what: unknown) => void heard.push(`always ${String(what)}`)
    const listen = (as: string) => {
      page()[api]![event]!.addListener((what: unknown) => heard.push(`${as} ${String(what)}`))
      page()[api]![event]!.addListener(always)
    }
    opened('storage')
    expect(page()[api]).toBeUndefined()
    await has('storage', api)
    listen('first')
    says(1)
    await has('storage')
    expect(page()[api]).toBeUndefined()
    await has('storage', api)
    says(2)
    listen('second')
    says(3)
    // Through a load that keeps it, what listens goes on.
    await has('storage', api)
    says(4)
    expect(heard).toEqual(['first 1', 'always 1', 'second 3', 'always 3', 'second 4', 'always 4'])
  })

  it('`runtime` is there all along, and what `nativeMessaging` adds to it is there only with that (S1)', async () => {
    opened('storage')
    const { runtime } = page()
    const native = () => [runtime === page()['runtime'], 'connectNative' in runtime!, 'sendNativeMessage' in runtime!, 'openOptionsPage' in runtime!]
    expect(native()).toEqual([true, false, false, true])
    for (let i = 0; i < 2; i++) {
      await has('storage', 'nativeMessaging')
      expect(native()).toEqual([true, true, true, true])
      await has('storage')
      expect(native()).toEqual([true, false, false, true])
    }
  })

  it('what the page itself has put on `chrome` stays', async () => {
    opened('storage', 'alarms')
    const mine = { its: 1 }
    page().mine = mine
    page()['runtime']!['mine'] = mine as never
    await has('storage')
    expect([page().mine, page()['runtime']!['mine'], page()['alarms']]).toEqual([mine, mine, undefined])
  })
})

describe('what the page listens for', () => {
  it('`storage.onChanged` listens for the session’s changes once, however often it’s brought back, and not at all once nothing does (N1)', async () => {
    opened('storage')
    const heard: unknown[] = []
    const callback = (changes: unknown, area: unknown) => heard.push([changes, area])
    page()['storage']!['onChanged']!.addListener(callback)
    let dispatched = 0
    for (let i = 1; i <= 3; i++) {
      await has('storage')
      const { onChanged } = living.storage!
      const dispatch = onChanged.dispatch.bind(onChanged)
      onChanged.dispatch = (...args) => (dispatched++, dispatch(...args))
    }
    const earlier = living.storage!
    await has('storage')
    mainSends('storage.session.onChanged', { a: 1 })
    // Not to a frame that's been taken away.
    expect([heard, dispatched, earlier.onChanged.heardBy.size]).toEqual([[[{ a: 1 }, 'session']], 0, 1])
    page()['storage']!['onChanged']!.removeListener(callback)
    mainSends('storage.session.onChanged', { a: 2 })
    expect([heard.length, toMain('crx-remove-listener', 'storage.session.onChanged')]).toEqual([1, 1])
  })

  it('one of the library’s events, until it’s told not to', () => {
    opened('storage')
    main.sent.length = 0
    const heard: unknown[] = []
    const [one, two] = [(what: unknown) => heard.push(['one', what]), (what: unknown) => heard.push(['two', what])]
    const event = page()['permissions']!['onAdded'] as unknown as Native
    const listens = () => [event.hasListener(one), event.hasListener(two), event.hasListeners()]
    expect(listens()).toEqual([false, false, false])
    for (const callback of [one, one, two]) event.addListener(callback)
    expect(listens()).toEqual([true, true, true])
    mainSends('permissions.onAdded', 1)
    event.removeListener(one)
    expect(listens()).toEqual([false, true, true])
    mainSends('permissions.onAdded', 2)
    event.removeListener(two)
    expect(listens()).toEqual([false, false, false])
    mainSends('permissions.onAdded', 3)
    expect(heard).toEqual([['one', 1], ['two', 1], ['two', 2]])
    expect([toMain('crx-add-listener', 'permissions.onAdded'), toMain('crx-remove-listener', 'permissions.onAdded')]).toEqual([1, 1])
  })
})
