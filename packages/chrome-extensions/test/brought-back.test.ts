// Chord (#732): what an extension's open page has as it's brought back, however often it's given something and has it taken back. The library's own
// script for a page, over a stand-in for Chromium's `chrome` and for Electron's bridge. In the real ones: extensions.spec.ts.
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Fn = (...args: unknown[]) => unknown
const main = vi.hoisted(() => ({ on: new Map<string, ((...args: unknown[]) => unknown)[]>(), sent: [] as unknown[][], fails: false }))
// As Electron's bridge: a function that goes over it is another one at the other side, each time it goes.
const across = (value: unknown): unknown => (typeof value === 'function' ? (...args: unknown[]) => across((value as Fn)(...args.map(across))) : value)
const bridged = (value: object) => Object.fromEntries(Object.entries(value).map(([name, one]) => [name, across(one)]))
vi.mock('electron', () => ({
  ipcRenderer: {
    invoke: async () => {
      if (main.fails) throw new Error('No such tab')
    },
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
  readonly heardWith: unknown[][] = []
  addListener(callback: Fn, ...rest: unknown[]) {
    this.heardBy.add(callback)
    this.heardWith.push(rest)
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
type Event = Pick<Native, 'addListener' | 'removeListener' | 'hasListener'>
type Page = Record<string, Record<string, Event & Fn>> & { mine?: unknown }

let id: string
let n = 0
/** Chromium's own `chrome`, in a frame that's made when the extension has these. */
let living: { runtime: { id?: string; lastError?: unknown; onMessage: Native; onConnect: Native }; alarms?: { onAlarm: Native }; storage?: { onChanged: Native; local: { readonly onChanged: Native } }; webRequest?: { onBeforeRequest: Native } }
let lists: object
/** What the frame's own `scripting` and `tabs` ran. */
let ran: unknown[][] = []
/** Every frame the page made: what was set on it, and whether it's still there. */
let frames: { style: { set: unknown[][] }; src?: string; there: boolean; remove(): void; contentWindow?: unknown; onload?: Fn }[]
/** A storage area, whose event is made as it’s first read. Nothing of it can be read once its extension went. */
const gone = new WeakSet<object>()
const goes = (was: typeof living) => {
  delete was.runtime.id
  gone.add(was)
}
const area = (its: () => typeof living) => {
  const onChanged = new Native()
  return Object.defineProperty({} as { readonly onChanged: Native }, 'onChanged', {
    enumerable: true,
    configurable: true,
    get() {
      if (gone.has(its())) throw new Error('Extension context invalidated.')
      return onChanged
    },
  })
}
/** `asElectronMade`: the page's own, as Electron makes it, before the library; otherwise a frame's, as the library leaves it. */
const chromium = (permissions: string[], asElectronMade = false) => {
  const manifest = { manifest_version: 3, permissions, optional_permissions: ['alarms'], ...lists }
  const made = {
    runtime: { id, getManifest: () => manifest, onMessage: new Native(), onConnect: new Native() },
    i18n: { getMessage() {} },
    ...(permissions.includes('storage') ? { storage: { local: area(() => made as never), onChanged: new Native() } } : {}),
    ...(permissions.includes('webRequest') ? { webRequest: { onBeforeRequest: new Native() } } : {}),
    ...(permissions.includes('alarms') ? { alarms: { onAlarm: new Native(), create() {} } } : {}),
  }
  // In a frame, as the library leaves them (#921, #923): its own getters, nothing where it isn't given.
  const kept = {
    scripting: permissions.includes('scripting') ? { executeScript: (...args: unknown[]) => void ran.push(['scripting', ...args]) } : undefined,
    tabs: { executeScript: (...args: unknown[]) => void ran.push(['tabs', ...args]), getZoom: (...args: unknown[]) => void ran.push(['getZoom', ...args]) },
  }
  for (const [name, value] of Object.entries(kept)) Object.defineProperty(made, name, asElectronMade ? { value, enumerable: true, configurable: true, writable: true } : { get: () => value, enumerable: true, configurable: false })
  living = made as never
  return living
}
const page = () => (globalThis as unknown as { chrome: Page }).chrome
/** It's loaded again with these, and this page is brought back. */
const has = async (...permissions: string[]) => {
  goes(living)
  chromium(permissions)
  main.sent.length = 0
  expect(await asked()).toBe(true)
}
/** Main says that it was loaded again, and this is what the page says to it. */
const asked = async () => {
  for (const run of main.on.get('crx-loaded-again')!) run({}, 1)
  return vi.waitFor(() => {
    const said = main.sent.filter(([channel]) => channel === 'crx-brought-back')
    expect(said).toEqual([['crx-brought-back', 1, expect.any(Boolean)]])
    return said[0]![2]
  })
}
/** Main sends one of the library's events to this page. */
const mainSends = (name: string, ...args: unknown[]) => {
  for (const run of main.on.get(`crx-${name}`) ?? []) run({}, id, ...args)
}
const toMain = (channel: string, name: string) => main.sent.filter(([c, , event]) => c === channel && event === name).length

beforeEach(() => {
  id = String.fromCharCode(97 + n++).repeat(32)
  main.on.delete('crx-loaded-again')
  lists = {}
  frames = []
  ran = []
  const frame = () => {
    const set: unknown[][] = []
    const made = { style: { set, setProperty: (...args: unknown[]) => void set.push(args) }, setAttribute() {}, there: false, remove: () => void (made.there = false) } as (typeof frames)[number]
    frames.push(made)
    return made
  }
  vi.stubGlobal('location', { origin: `chrome-extension://${id}`, href: `chrome-extension://${id}/p.html` })
  vi.stubGlobal('document', {
    createElement: frame,
    documentElement: {
      append: (made: ReturnType<typeof frame>) => {
        made.there = true
        // A blank page of its own first, as Chord's main has it (fresh-frames.ts): its load isn't the one waited for.
        made.contentWindow = { location: { href: 'about:blank' } }
        queueMicrotask(() => made.onload!())
        setTimeout(() => {
          made.contentWindow = { chrome: living, location: { href: made.src } }
          made.onload!()
        }, 0)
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
  vi.stubGlobal('chrome', chromium(permissions, true))
  inject()
}
const inject = () => {
  // The library keeps the global `chrome` for good (#921): here, it's left so the next test can have its own.
  const define = Object.defineProperty
  Object.defineProperty = ((o: object, key: PropertyKey, d: PropertyDescriptor) =>
    define(o, key, o === globalThis && (key === 'chrome' || key === 'browser') ? { ...d, configurable: true } : d)) as typeof Object.defineProperty
  try {
    injectIntoExtension(id)
  } finally {
    Object.defineProperty = define
  }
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

  it('`runtime.lastError` is its frame’s, and the library’s own while a callback of its runs', async () => {
    opened('storage')
    const lastError = () => page()['runtime']!['lastError'] as unknown
    for (let i = 0; i < 2; i++) {
      await has('storage')
      expect(lastError()).toBeUndefined()
      living.runtime.lastError = { message: 'Chromium’s' }
      expect(lastError()).toEqual({ message: 'Chromium’s' })
      delete living.runtime.lastError
      main.fails = true
      const said = await new Promise((resolve) => (page()['tabs']!['get'] as unknown as Fn)(1, () => resolve(lastError())))
      main.fails = false
      expect([said, lastError()]).toEqual([{ message: 'No such tab' }, undefined])
      living.runtime.lastError = { message: 'Chromium’s again' }
      expect(lastError()).toEqual({ message: 'Chromium’s again' })
    }
  })

  it('a menu item without an ID of its own gets one that isn’t there yet (Opus’s N1 on #867)', async () => {
    opened('contextMenus')
    const made = () => (page()['contextMenus']!['create'] as unknown as Fn)({ title: 'One' })
    const ids = [made()]
    for (let i = 0; i < 2; i++) {
      await has('contextMenus')
      ids.push(made(), made())
    }
    expect(new Set(ids).size).toBe(5)
  })
})

describe('who is brought back', () => {
  const optional = { optional_permissions: undefined, optional_host_permissions: undefined }
  it.each<[string, boolean, () => void]>([
    ['a page at the top, of a V3 one that lists something optional', true, () => undefined],
    ['…or a site', true, () => (lists = { ...optional, optional_host_permissions: ['https://a.example/*'] })],
    ['not a page in a frame', false, () => vi.stubGlobal('window', { top: {} })],
    ['not one that lists nothing optional', false, () => (lists = optional)],
    ['…or an empty list', false, () => (lists = { ...optional, optional_permissions: [] })],
    ['not a V2 one', false, () => (lists = { manifest_version: 2 })],
  ])('%s', (_what, is, change) => {
    change()
    chromium(['storage'], true)
    vi.stubGlobal('chrome', living)
    const { addListener } = living.runtime.onMessage
    inject()
    expect([main.on.has('crx-loaded-again'), living.runtime.onMessage.addListener !== addListener]).toEqual([is, is])
  })
})

describe('its frame', () => {
  it('can’t be seen, has the page’s address in its own, and there’s one at a time', async () => {
    opened('storage')
    for (let i = 1; i <= 3; i++) {
      await has('storage')
      expect(frames.map((frame) => frame.there)).toEqual([...Array<boolean>(i - 1).fill(false), true])
    }
    for (const frame of frames)
      expect([frame.src, frame.style.set]).toEqual([`chrome-extension://${id}/_generated_background_page.html#${encodeURIComponent(`chrome-extension://${id}/p.html`)}`, [['display', 'none', 'important']]])
  })

  it('isn’t made before the page has heard that its extension went, the second time either', async () => {
    opened('storage')
    for (let i = 0; i < 2; i++) {
      const was = living
      chromium(['storage'])
      main.sent.length = 0
      const back = asked()
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(frames.length).toBe(i)
      goes(was)
      expect([await back, frames.length]).toEqual([true, i + 1])
    }
  })

  it('without living APIs the page can’t be brought back: that frame goes, and the page stays as it was', async () => {
    opened('storage')
    await has('storage')
    goes(living)
    chromium(['storage', 'alarms'])
    delete living.runtime.id
    main.sent.length = 0
    expect([await asked(), frames.map((frame) => frame.there), page()['alarms']]).toEqual([false, [true, false], undefined])
    // The next time it can.
    await has('storage', 'alarms')
    expect([frames.map((frame) => frame.there), page()['alarms'] !== undefined]).toEqual([[false, false, true], true])
  })
})

describe('who a message is from', () => {
  const its = (url: string) => ({ id, url, frameId: 7, documentId: 'd' })
  const FRAME = () => `chrome-extension://${id}/_generated_background_page.html`
  const PAGE = () => `chrome-extension://${id}/options.html?a=1#b`
  /** Each with what's heard for it: only the frame’s own address says another page. */
  const senders = (): [object, object][] => [
    [its(`${FRAME()}#${encodeURIComponent(PAGE())}`), { ...its(PAGE()), frameId: 0 }],
    ...[FRAME(), PAGE(), 'https://a.example/', `https://a.example/_generated_background_page.html#${encodeURIComponent(PAGE())}`, `chrome-extension://${'po'.repeat(16)}/_generated_background_page.html#${encodeURIComponent(PAGE())}`, `${PAGE()}#${FRAME()}#x`].map((url): [object, object] => [its(url), its(url)]),
    [{ id }, { id }],
  ]
  it.each<[string, () => void]>([
    ['a page', () => opened('storage')],
    [
      'its worker',
      () => {
        vi.stubGlobal('document', undefined)
        vi.stubGlobal('window', undefined)
        opened('storage')
      },
    ],
  ])('%s hears the page’s address, frame 0, for a frame of a page that was brought back, and nobody else’s is changed', (_what, opens) => {
    opens()
    const { runtime } = living
    const [messages, ports]: unknown[][] = [[], []]
    const onMessage = (...args: unknown[]) => messages!.push(args)
    const onConnect = (port: unknown) => ports!.push((port as { sender: unknown }).sender)
    page()['runtime']!['onMessage']!.addListener(onMessage)
    page()['runtime']!['onConnect']!.addListener(onConnect)
    const answer = () => undefined
    for (const [sender] of senders()) {
      runtime.onMessage.dispatch('m', sender, answer)
      runtime.onConnect.dispatch({ sender })
    }
    expect(messages).toEqual(senders().map(([, as]) => ['m', as, answer]))
    expect(ports).toEqual(senders().map(([, as]) => as))
    // It's found again by the page's own callback.
    expect(page()['runtime']!['onMessage']!.hasListener(onMessage)).toBe(true)
    page()['runtime']!['onMessage']!.removeListener(onMessage)
    page()['runtime']!['onConnect']!.removeListener(onConnect)
    expect([runtime.onMessage.heardBy.size, runtime.onConnect.heardBy.size]).toEqual([0, 0])
  })
})

describe('what the page listens for', () => {
  it('one of Chromium’s: once, however often it’s brought back, with what it was filtered by, and not once it’s told not to (Opus’s B1 on #867)', async () => {
    const heard: unknown[] = []
    const callback = (what: unknown) => heard.push(what)
    opened('storage', 'webRequest')
    const { storage, webRequest } = page() as unknown as { storage: Record<'local' | 'sync' | 'managed', { onChanged: Event }>; webRequest: { onBeforeRequest: { addListener: Fn } } }
    const filter = [{ urls: ['https://a.example/*'] }, ['blocking']]
    webRequest.onBeforeRequest.addListener(callback, ...filter)
    expect(living.webRequest!.onBeforeRequest.heardWith).toEqual([filter])
    storage.local.onChanged.addListener(callback)
    for (let i = 1; i <= 3; i++) {
      await has('storage', 'webRequest')
      living.webRequest!.onBeforeRequest.dispatch(`request ${i}`)
      living.storage!.local.onChanged.dispatch(`change ${i}`)
      expect(heard.splice(0)).toEqual([`request ${i}`, `change ${i}`])
      expect([living.webRequest!.onBeforeRequest.heardWith, living.storage!.local.onChanged.heardWith]).toEqual([[filter], [[]]])
    }
    // `managed` and `sync` are `local`: one event, by whichever name.
    storage.managed.onChanged.removeListener(callback)
    expect(storage.local.onChanged.hasListener(callback)).toBe(false)
    for (let i = 0; i < 3; i++) {
      living.storage!.local.onChanged.dispatch('change')
      expect([heard, living.storage!.local.onChanged.heardBy.size]).toEqual([[], 0])
      await has('storage', 'webRequest')
    }
  })

  it('what’s heard of the library’s is said to main again: it has forgotten it, if the extension went as ever before this (Opus’s B2 on #867)', async () => {
    opened('storage')
    const added = page()['permissions']!['onAdded']!
    const callback = () => undefined
    await has('storage')
    expect(toMain('crx-add-listener', 'permissions.onAdded')).toBe(0)
    added.addListener(callback)
    page()['tabs']!['onCreated']!.addListener(callback)
    for (let i = 0; i < 2; i++) {
      await has('storage')
      // Before it says that it's back.
      expect([toMain('crx-add-listener', 'permissions.onAdded'), toMain('crx-add-listener', 'tabs.onCreated'), main.sent.at(-1)![0]]).toEqual([1, 1, 'crx-brought-back'])
    }
    added.removeListener(callback)
    await has('storage')
    expect([toMain('crx-add-listener', 'permissions.onAdded'), toMain('crx-add-listener', 'tabs.onCreated')]).toEqual([0, 1])
  })

  it('a callback that’s taken away again isn’t kept (Opus’s N2 on #867)', async () => {
    setFlagsFromString('--expose-gc')
    const gc = runInNewContext('gc') as () => void
    opened('storage')
    const message = page()['runtime']!['onMessage']!
    const made = (() => {
      const callback = () => undefined
      message.addListener(callback)
      message.removeListener(callback)
      return new WeakRef(callback)
    })()
    await vi.waitFor(() => {
      gc()
      expect(made.deref() === undefined).toBe(true)
    })
  })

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

  it('`storage.onChanged` where the library made `storage` already (a frame of a page brought back, its session says so): left as it is, never listening for the session a second time (#867 r2, N3)', () => {
    for (const madeAlready of [false, true]) {
      const made = chromium(['storage'], true)
      if (madeAlready) Object.assign(made.storage!, { session: { [Symbol.for('chord.madeByLibrary')]: true } })
      vi.stubGlobal('chrome', made)
      inject()
      main.sent.length = 0
      page()['storage']!['onChanged']!.addListener(() => undefined)
      expect([madeAlready, toMain('crx-add-listener', 'storage.session.onChanged')]).toEqual([madeAlready, madeAlready ? 0 : 1])
      id = String.fromCharCode(97 + n++).repeat(32)
      vi.stubGlobal('location', { origin: `chrome-extension://${id}`, href: `chrome-extension://${id}/p.html` })
    }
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

describe('`scripting`, `tabs` and `userScripts`: only ever the library’s own, whatever it’s given or has taken back (#867 r1, B1)', () => {
  /** Main says no tab may be scripted, as for an agent's tab: nothing of the frame's runs. */
  const tries = async () => {
    main.fails = true
    try {
      const chrome = page()
      await Promise.allSettled([
        (chrome['scripting']?.['executeScript'] as Fn | undefined)?.({ target: { tabId: 7 }, func: () => 1 }),
        (chrome['tabs']!['executeScript'] as Fn)(7, { code: '1' }),
      ])
    } finally {
      main.fails = false
    }
  }

  it('opened without `scripting`: nothing, which nothing of the page’s replaces; given it, the library’s, asking main first; taken back, nothing, with no error', async () => {
    opened('storage')
    const tabs = page()['tabs']
    const plant = () => {
      try {
        ;(page() as Record<string, unknown>)['scripting'] = { executeScript: () => 'planted' }
      } catch {
        // Refused, as to a value that can't be written.
      }
      try {
        Object.defineProperty(page(), 'scripting', { value: { executeScript: () => 'planted' } })
      } catch {
        // Can't be redefined.
      }
    }
    plant()
    expect([page()['scripting'], 'scripting' in page()]).toEqual([undefined, true])
    for (let i = 0; i < 2; i++) {
      await has('storage', 'scripting')
      expect(typeof page()['scripting']?.['executeScript']).toBe('function')
      plant()
      await tries()
      // Refused as a tab that doesn't exist: the frame's own is asked only of one that can't be there.
      expect(JSON.stringify(ran), 'never with the tab main refused').not.toMatch(/\b7\b/)
      expect(ran.length, 'refused as missing, both').toBe(2)
      ran = []
      expect(page()['tabs'], 'the very same `tabs`').toBe(tabs)
      await has('storage')
      expect(page()['scripting']).toBeUndefined()
      plant()
      expect(page()['scripting']).toBeUndefined()
      await tries()
      expect(JSON.stringify(ran)).not.toMatch(/\b7\b/)
      ran = []
    }
  })
})
