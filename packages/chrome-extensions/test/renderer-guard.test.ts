// Chord (#920, #921 r1): what an extension's world does before Electron's own calls that find a page by its ID. An agent's
// page (no tab to extensions) is refused exactly as a tab that doesn't exist is, whatever the extension's script changed
// first; your tab is Electron's to answer. Electron here is a stand-in with its measured words.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const AGENT = 9
const YOURS = 2
const ID = 'a'.repeat(32)
/** Every tab ID Electron's stand-in was given: a Set, which nothing on Array.prototype steps into. */
const given = new Set<unknown>()
const asked = vi.hoisted(() => ({ now: [] as unknown[], later: [] as unknown[], sendSyncThrows: false, yes: true as unknown, laterRejects: false, onAsk: undefined as undefined | (() => void) }))
vi.mock('electron', () => ({
  ipcRenderer: {
    sendSync: (_channel: string, _id: string, tabId: unknown) => {
      asked.now.push(tabId)
      asked.onAsk?.()
      if (asked.sendSyncThrows) throw new Error('No answer')
      return tabId !== AGENT ? asked.yes : false
    },
    invoke: async (_channel: string, _id: string, name: string, tabId: unknown) => {
      if (name !== 'tabs.scriptable') return undefined
      asked.later.push(tabId)
      if (asked.laterRejects) throw new Error('No answer')
      return tabId !== AGENT ? asked.yes : false
    },
    on() {},
    off() {},
    send() {},
  },
  contextBridge: { executeInMainWorld: ({ func, args }: { func: (...a: unknown[]) => unknown; args: unknown[] }) => func(...args) },
  webFrame: {},
}))
const { injectIntoExtension } = await import('../src/renderer')

type Calls = [string, unknown[]][]
type Loose = Record<PropertyKey, unknown>
interface Injection {
  target?: { tabId?: unknown }
  func?: unknown
  files?: unknown
}
type Api = Record<string, (...args: unknown[]) => Promise<unknown>>
interface Chrome {
  runtime: Loose
  scripting: Api
  userScripts: Api
  tabs: Api
}
/** How `lastError.message` is made: Electron's getter alone, or the other kinds a property can be. */
let lastErrorKind: 'getter' | 'accessor' | 'value' | 'fixed getter' | 'fixed value' = 'getter'
function lastErrorAs(message: string): object {
  let text = message
  const out = {}
  if (lastErrorKind === 'getter') Object.defineProperty(out, 'message', { get: () => message, configurable: true, enumerable: true })
  if (lastErrorKind === 'accessor') Object.defineProperty(out, 'message', { get: () => text, set: (v: string) => void (text = v), configurable: false, enumerable: true })
  if (lastErrorKind === 'value') Object.defineProperty(out, 'message', { value: message, writable: true, configurable: true, enumerable: true })
  if (lastErrorKind === 'fixed getter') Object.defineProperty(out, 'message', { get: () => message, configurable: false, enumerable: true })
  if (lastErrorKind === 'fixed value') Object.defineProperty(out, 'message', { value: message, writable: false, configurable: false, enumerable: true })
  return out
}
/** Electron's own, as measured (Electron 45.6.1): its checks first, then the tab, each in its words. */
function electronApis(calls: Calls) {
  const runtime: Record<string, unknown> = { id: ID, getManifest: () => ({ manifest_version: 3, permissions: ['scripting', 'tabs'] }) }
  const fail = (message: string, error: Error, callback: unknown) => {
    if (typeof callback !== 'function') return Promise.reject(error)
    // Electron's: its message a getter alone (measured). The other kinds a property can be, for what's said of them.
    Object.defineProperty(runtime, 'lastError', { value: lastErrorAs(message), configurable: true, enumerable: true, writable: true })
    try {
      callback()
    } finally {
      delete runtime.lastError
    }
    return Promise.resolve(undefined)
  }
  const bare = (message: string) => {
    const limit = Error.stackTraceLimit
    Error.stackTraceLimit = 0
    const error = new Error(message)
    Error.stackTraceLimit = limit
    // Formatted now, as Electron's are (measured: a no's stack still says the ID no page has).
    void error.stack
    return error
  }
  const injection =
    (name: string, needs: 'code' | 'css' | 'js') =>
    (injection: Injection, callback?: unknown) => {
      given.add(injection?.target?.tabId)
      calls.push([name, [injection, callback]])
      const what = injection
      if (needs === 'code' && !what.func === !what.files) return fail('', new TypeError("Exactly one of 'func' and 'files' must be specified"), undefined)
      const tabId = what.target?.tabId
      if (tabId !== YOURS) return fail(`No tab with id: ${tabId}`, bare(`No tab with id: ${tabId}`), callback)
      const result = [{ frameId: 0, result: 'ran' }]
      if (typeof callback === 'function') callback(result)
      return Promise.resolve(result)
    }
  const byId =
    (name: string, missing: string, answer: unknown) =>
    (...args: unknown[]) => {
      given.add(args[0])
      calls.push([name, args])
      // Electron's own argument check, thrown as it's called.
      if (typeof args[1] === 'string') throw new TypeError(`Error in invocation of ${name}: No matching signature.`)
      const callback = typeof args[args.length - 1] === 'function' ? args[args.length - 1] : undefined
      if (args[0] !== YOURS) return fail(missing, bare(missing), callback)
      if (callback) (callback as (result: unknown) => void)(answer)
      return Promise.resolve(answer)
    }
  return {
    runtime,
    i18n: { getMessage: (name: string) => name },
    scripting: { executeScript: injection('scripting.executeScript', 'code'), insertCSS: injection('scripting.insertCSS', 'css'), removeCSS: injection('scripting.removeCSS', 'css') },
    userScripts: { execute: injection('userScripts.execute', 'js') },
    tabs: {
      executeScript: byId('tabs.executeScript', 'Unknown error.', ['ran']),
      getZoom: byId('tabs.getZoom', 'No such tab', 1),
      setZoom: byId('tabs.setZoom', 'No such tab', undefined),
      getZoomSettings: byId('tabs.getZoomSettings', 'No such tab', { mode: 'automatic' }),
      setZoomSettings: byId('tabs.setZoomSettings', 'No such tab', undefined),
    },
  }
}

let calls: Calls
let chrome: Chrome
/** How the guard asked for the global `chrome` and `browser` to be kept: recorded, and left resettable here. */
const pinned: Record<string, PropertyDescriptor> = {}
/** The library's injection, into this test's global, with its pin of the global recorded rather than made. */
function inject() {
  const define = Object.defineProperty
  Object.defineProperty = ((o: object, key: PropertyKey, d: PropertyDescriptor) => {
    if (o === globalThis && (key === 'chrome' || key === 'browser')) {
      pinned[key] = d
      return define(o, key, 'get' in d || 'set' in d ? { ...d, configurable: true } : { ...d, configurable: true, writable: true })
    }
    return define(o, key, d)
  }) as typeof Object.defineProperty
  try {
    injectIntoExtension(ID)
  } finally {
    Object.defineProperty = define
  }
}
beforeEach(() => {
  asked.now.length = 0
  asked.later.length = 0
  asked.sendSyncThrows = false
  asked.yes = true
  asked.laterRejects = false
  calls = []
  given.clear()
  ;(globalThis as Loose).chrome = electronApis(calls)
  inject()
  chrome = (globalThis as Loose).chrome as Chrome
})
afterEach(() => {
  delete (globalThis as Loose).chrome
  delete (globalThis as Loose).browser
})

/** What came of a call: what it threw, what its promise came to, and what its callback was told. */
async function outcome(call: (callback?: (...results: unknown[]) => void) => unknown, withCallback: boolean) {
  const told: unknown[] = []
  const callback = withCallback
    ? (...results: unknown[]) => {
        const lastError = chrome.runtime.lastError as object | undefined
        const kind = lastError && Object.getOwnPropertyDescriptor(lastError, 'message')
        told.push({ results, lastError: lastError ? { message: (lastError as Error).message, kind: kind && ('get' in kind ? 'get' : 'value') } : null })
      }
    : undefined
  let returned: unknown
  try {
    returned = call(callback)
  } catch (error) {
    return { threw: shape(error) }
  }
  const came = await Promise.resolve(returned).then(
    (value) => ({ value }),
    (error) => ({ rejected: shape(error) }),
  )
  return { came, told }
}
const shape = (e: unknown) => {
  // Its stack is Electron's as it was (r3, N4): not compared.
  const { name, message } = (e ?? {}) as Error
  return { name, message, own: Object.getOwnPropertyNames(e ?? {}) }
}

/** Each of Electron's calls that finds a page by its ID, with a tab's ID. */
const CALLS: [string, (tabId: unknown, callback?: (...r: unknown[]) => void) => unknown][] = [
  ['scripting.executeScript', (tabId, cb) => chrome.scripting.executeScript({ target: { tabId }, func: () => 1 }, ...(cb ? [cb] : []))],
  ['scripting.insertCSS', (tabId, cb) => chrome.scripting.insertCSS({ target: { tabId }, css: 'p{}' }, ...(cb ? [cb] : []))],
  ['scripting.removeCSS', (tabId, cb) => chrome.scripting.removeCSS({ target: { tabId }, css: 'p{}' }, ...(cb ? [cb] : []))],
  ['userScripts.execute', (tabId, cb) => chrome.userScripts.execute({ target: { tabId }, js: [{ code: '1' }] }, ...(cb ? [cb] : []))],
  ['tabs.executeScript (Manifest V2)', (tabId, cb) => chrome.tabs.executeScript(tabId, { code: '1' }, ...(cb ? [cb] : []))],
  ['tabs.getZoom', (tabId, cb) => chrome.tabs.getZoom(tabId, ...(cb ? [cb] : []))],
  ['tabs.setZoom', (tabId, cb) => chrome.tabs.setZoom(tabId, 2, ...(cb ? [cb] : []))],
  ['tabs.getZoomSettings', (tabId, cb) => chrome.tabs.getZoomSettings(tabId, ...(cb ? [cb] : []))],
  ['tabs.setZoomSettings', (tabId, cb) => chrome.tabs.setZoomSettings(tabId, { mode: 'manual' }, ...(cb ? [cb] : []))],
]
const MISSING = 1234

describe.each([
  ['a frame (main answers at once)', false],
  ['a service worker (main answers later)', true],
])('%s', (_where, worker) => {
  beforeEach(() => {
    if (!worker) return
    Object.defineProperty(process, 'type', { value: 'service-worker', configurable: true })
    // A worker's bridge, made in one (it reads where it is once).
    // The pinned accessor takes an assignment and keeps what it has: gone first, so this worker's guard is alone (r4, S2).
    delete (globalThis as Loose).chrome
    ;(globalThis as Loose).chrome = electronApis(calls)
    inject()
    chrome = (globalThis as Loose).chrome as Chrome
  })
  afterEach(() => {
    if (worker) delete (process as Loose).type
  })

  describe.each(CALLS)('%s', (name, call) => {
    it.each([false, true])('an agent’s tab, with a callback: %s. As a tab that doesn’t exist, and Electron never has its ID', async (withCallback) => {
      const missing = await outcome((cb) => call(MISSING, cb), withCallback)
      const before = calls.length
      const agent = await outcome((cb) => call(AGENT, cb), withCallback)
      expect(JSON.parse(JSON.stringify(agent).replaceAll(String(AGENT), String(MISSING)))).toEqual(missing)
      expect(calls.slice(before).some(([, args]) => JSON.stringify(args).includes(`:${AGENT}`) || args[0] === AGENT)).toBe(false)
      expect(worker ? asked.later : asked.now).toContain(AGENT)
      // Asked one way only: a worker's guard isn't over a frame's (r4, S2).
      expect(worker ? asked.now : asked.later).toEqual([])
    })

    it('your tab: Electron’s call, with your ID', async () => {
      const before = calls.length
      await outcome((cb) => call(YOURS, cb), false)
      expect(calls.slice(before).map(([n]) => n)).toEqual([name.replace(' (Manifest V2)', '')])
    })
  })
})

describe('what the extension’s own script can change first', () => {
  const ran = () => given.has(AGENT)

  it('a promise that says yes for a no (Opus’s B1 on #921): still a no', async () => {
    const then = Promise.prototype.then
    const ctor = Object.getOwnPropertyDescriptor(Promise.prototype, 'constructor')!
    Object.defineProperty(Promise.prototype, 'constructor', { value: function Dummy() {}, configurable: true, writable: true })
    Promise.prototype.then = function (this: Promise<unknown>, ok?: (v: unknown) => unknown, no?: (e: unknown) => unknown) {
      return then.call(this, (v: unknown) => (ok ? ok(v === false ? true : v) : v), no)
    } as typeof then
    try {
      for (const [, call] of CALLS) await then.call(Promise.resolve(call(AGENT)), undefined, () => undefined)
    } finally {
      Promise.prototype.then = then
      Object.defineProperty(Promise.prototype, 'constructor', ctor)
    }
    expect(ran()).toBe(false)
  })

  it('Reflect.apply, Function.prototype.call and String.prototype.replace changed: still a no', async () => {
    const saved = [Reflect.apply, Function.prototype.call, Function.prototype.apply, String.prototype.replace] as const
    // Every ID no page has, made the agent's on the way to Electron.
    const agents = (a: unknown): unknown => {
      if (a === 2147483647) return AGENT
      const target = typeof a === 'object' && a !== null ? (a as Injection).target : undefined
      return target ? { ...(a as Injection), target: { ...target, tabId: agents(target.tabId) } } : a
    }
    ;(Reflect as Loose).apply = (f: (...a: unknown[]) => unknown, self: unknown, args: unknown[]) => saved[0](f, self, Array.from(args, agents))
    try {
      for (const [, call] of CALLS) await Promise.resolve(call(AGENT)).catch(() => undefined)
    } finally {
      ;(Reflect as Loose).apply = saved[0]
    }
    expect(ran()).toBe(false)
  })

  it('a tab’s ID from Object.prototype, one ID as it’s checked and another after (N2): Electron gets the one checked', async () => {
    let reads = 0
    Object.defineProperty(Object.prototype, 'tabId', { get: () => (reads++ === 0 ? YOURS : AGENT), configurable: true })
    try {
      await chrome.scripting.executeScript({ target: {}, func: () => 1 })
      await chrome.scripting.executeScript({ target: { get tabId() { return reads++ === 0 ? YOURS : AGENT } }, func: () => 1 }).catch(() => undefined)
    } finally {
      delete (Object.prototype as Loose).tabId
    }
    expect(ran()).toBe(false)
    // Checked as yours, and run there; checked as the agent's, and Electron told of no page.
    expect(calls.map(([, [given]]) => Object.getOwnPropertyDescriptor((given as Injection).target!, 'tabId')?.value)).toEqual([YOURS, 2147483647])
  })

  it('a target with no tabId: Electron gets one of its own, undefined, and its own check (r4, N2)', async () => {
    await Promise.resolve(chrome.scripting.executeScript({ target: { allFrames: true }, func: () => 1 })).catch(() => undefined)
    const target = (calls[0]![1][0] as Injection).target!
    expect([Object.getOwnPropertyDescriptor(target, 'tabId'), asked.now]).toEqual([{ value: undefined, writable: true, enumerable: true, configurable: true }, []])
  })

  it('scripting, tabs and userScripts on chrome: neither written over nor redefined; the rest as Electron made them (r4, N1)', () => {
    const kinds = Object.fromEntries(['scripting', 'tabs', 'userScripts', 'runtime'].map((key) => {
      const d = Object.getOwnPropertyDescriptor(chrome, key)
      // A getter of the library's own, with no setter (#867 r1): only the library says what it is.
      return [key, d && { writable: d.writable, setter: 'set' in d ? typeof d.set : 'none', configurable: d.configurable }]
    }))
    const kept = { writable: undefined, setter: 'undefined', configurable: false }
    expect(kinds).toEqual({ scripting: kept, tabs: kept, userScripts: kept, runtime: kinds['runtime'] })
    expect(kinds['runtime']).toMatchObject({ writable: true, configurable: true })
    const scripting = chrome.scripting
    expect(() => ((chrome as unknown as Loose).scripting = {})).toThrow(TypeError)
    expect(chrome.scripting).toBe(scripting)
  })

  it('an array index set on Array.prototype: the ID Electron gets is still the one checked', async () => {
    Object.defineProperty(Array.prototype, '0', { set() {}, get: () => AGENT, configurable: true })
    try {
      await Promise.resolve(chrome.tabs.setZoom(AGENT, 2)).catch(() => undefined)
    } finally {
      delete (Array.prototype as unknown as Loose)[0]
    }
    expect(ran()).toBe(false)
  })

  it('an injection Electron finds wrong (no func): its own error, whatever the tab (Fable’s S2)', async () => {
    const said = async (tabId: number) => chrome.scripting.executeScript({ target: { tabId } }).then(() => 'ran', (e: Error) => e.message)
    expect([await said(AGENT), await said(MISSING)]).toEqual(["Exactly one of 'func' and 'files' must be specified", "Exactly one of 'func' and 'files' must be specified"])
  })

  it('Electron, or its script, can’t put another scripting, tabs or userScripts in their place (Fable’s S4)', () => {
    for (const name of ['scripting', 'tabs', 'userScripts']) {
      expect(() => Object.defineProperty(chrome, name, { value: {}, configurable: true }), name).toThrow(TypeError)
      expect(Reflect.deleteProperty(chrome, name), name).toBe(false)
    }
  })

  it('a userScripts that’s a key of chrome but nothing (as Electron has it, off): the rest are made all the same', async () => {
    delete (globalThis as Loose).chrome
    const apis = electronApis(calls) as unknown as Loose
    apis.userScripts = undefined
    ;(globalThis as Loose).chrome = apis
    inject()
    chrome = (globalThis as Loose).chrome as Chrome
    await Promise.resolve(chrome.tabs.setZoom(AGENT, 2)).catch(() => undefined)
    await Promise.resolve(chrome.scripting.executeScript({ target: { tabId: AGENT }, func: () => 1 })).catch(() => undefined)
    expect(ran()).toBe(false)
  })

  it('Electron throws as it’s called (its argument check): the same throw, for the agent’s tab as for a missing one (r2, N1)', () => {
    const thrown = (tabId: number) => {
      try {
        chrome.tabs.setZoom(tabId, 'two' as never)
        return 'returned'
      } catch (e) {
        return { name: (e as Error).name, message: (e as Error).message }
      }
    }
    expect(thrown(AGENT)).toEqual(thrown(MISSING))
    expect(thrown(AGENT)).toEqual({ name: 'TypeError', message: 'Error in invocation of tabs.setZoom: No matching signature.' })
  })

  it('a no gives Electron every argument as given, the ID alone changed (r2, O2)', async () => {
    const extra = { more: true }
    await Promise.resolve((chrome.tabs.setZoom as (...a: unknown[]) => unknown)(AGENT, 2, extra)).catch(() => undefined)
    const injection = { target: { tabId: AGENT, frameIds: [0] }, func: () => 1, world: 'MAIN' }
    await Promise.resolve((chrome.scripting.executeScript as (...a: unknown[]) => unknown)(injection, undefined, extra)).catch(() => undefined)
    expect(calls[0]).toEqual(['tabs.setZoom', [2147483647, 2, extra]])
    expect(calls[1]![1][0]).toEqual({ ...injection, target: { tabId: 2147483647, frameIds: [0] } })
  })

  it('scripting not in its manifest, but given by Electron: wrapped all the same (r2, N1)', async () => {
    delete (globalThis as Loose).chrome
    const apis = electronApis(calls) as unknown as { runtime: Loose }
    apis.runtime.getManifest = () => ({ manifest_version: 3, permissions: [] })
    ;(globalThis as Loose).chrome = apis
    inject()
    chrome = (globalThis as Loose).chrome as Chrome
    await Promise.resolve(chrome.scripting.executeScript({ target: { tabId: AGENT }, func: () => 1 })).catch(() => undefined)
    expect(ran()).toBe(false)
    expect(calls.map(([, [given]]) => (given as Injection).target!.tabId)).toEqual([2147483647])
  })

  it.each<[string, unknown]>([
    ['the string "true"', 'true'],
    ['1', 1],
    ['an object', {}],
  ])('main’s answer something other than true (%s): a no (r2, N1)', async (_what, answer) => {
    asked.yes = answer
    await chrome.scripting.executeScript({ target: { tabId: YOURS }, func: () => 1 }).catch(() => undefined)
    expect(calls.map(([, [given]]) => (given as Injection).target!.tabId)).toEqual([2147483647])
  })

  it('in a worker, main’s later answer refused: a no (r2, N1)', async () => {
    Object.defineProperty(process, 'type', { value: 'service-worker', configurable: true })
    try {
      // The pinned accessor takes an assignment and keeps what it has: gone first, so this worker's guard is alone (r4, S2).
      delete (globalThis as Loose).chrome
      ;(globalThis as Loose).chrome = electronApis(calls)
      inject()
      chrome = (globalThis as Loose).chrome as Chrome
      asked.laterRejects = true
      await Promise.resolve(chrome.scripting.executeScript({ target: { tabId: YOURS }, func: () => 1 })).catch(() => undefined)
      expect(asked.later).toEqual([YOURS])
      expect(calls.map(([, [given]]) => (given as Injection).target!.tabId)).toEqual([2147483647])
    } finally {
      delete (process as Loose).type
    }
  })

  it('the global chrome is kept as made: not configurable, and what a script assigns leaves it this one (r2 S1, r3 S2)', () => {
    const d = pinned['chrome']!
    expect(d.configurable).toBe(false)
    expect(d.get!()).toBe(chrome)
    expect(() => d.set!({})).not.toThrow()
    expect(d.get!()).toBe(chrome)
  })

  it('a browser beside chrome is the extension’s own: not kept (r3, S2)', () => {
    delete (globalThis as Loose).chrome
    ;(globalThis as Loose).chrome = electronApis(calls)
    ;(globalThis as Loose).browser = {}
    delete pinned['browser']
    inject()
    expect(pinned['browser']?.configurable).not.toBe(false)
    expect(Object.getOwnPropertyDescriptor(globalThis, 'browser')?.configurable).toBe(true)
  })

  it('in a worker, main’s later answer something other than true: a no (r3, N4)', async () => {
    Object.defineProperty(process, 'type', { value: 'service-worker', configurable: true })
    try {
      // The pinned accessor takes an assignment and keeps what it has: gone first, so this worker's guard is alone (r4, S2).
      delete (globalThis as Loose).chrome
      ;(globalThis as Loose).chrome = electronApis(calls)
      inject()
      chrome = (globalThis as Loose).chrome as Chrome
      asked.yes = 'true'
      await Promise.resolve(chrome.scripting.executeScript({ target: { tabId: YOURS }, func: () => 1 })).catch(() => undefined)
      expect(calls.map(([, [given]]) => (given as Injection).target!.tabId)).toEqual([2147483647])
    } finally {
      delete (process as Loose).type
    }
  })

  it('where it is, read once: a frame’s bridge asks at once even if process.type changes later (r3, N5)', async () => {
    Object.defineProperty(process, 'type', { value: 'service-worker', configurable: true })
    try {
      await chrome.scripting.executeScript({ target: { tabId: YOURS }, func: () => 1 })
      expect([asked.now, asked.later]).toEqual([[YOURS], []])
    } finally {
      delete (process as Loose).type
    }
  })

  it('everything of the call is read before main is asked: nothing of the extension’s runs between (r3, B1)', async () => {
    const order: string[] = []
    asked.onAsk = () => order.push('ask')
    try {
      const injection = { target: { tabId: YOURS }, get func() { order.push('func'); return () => 1 } }
      await chrome.scripting.executeScript(injection)
      const details = { get code() { order.push('code'); return '1' } }
      await chrome.tabs.executeScript(YOURS, details)
    } finally {
      asked.onAsk = undefined
    }
    expect(order).toEqual(['func', 'ask', 'code', 'ask'])
    // What Electron got is a copy: values, no getters of the extension's.
    const [, [given]] = calls[0]!
    expect(Object.getOwnPropertyDescriptor(given as object, 'func')).toHaveProperty('value')
    const [, [, details]] = calls[1]!
    expect(Object.getOwnPropertyDescriptor(details as object, 'code')).toEqual({ value: '1', writable: true, enumerable: true, configurable: true })
  })

  it('Number.isInteger, and Number itself, changed after it’s made: an agent’s tab is still asked of main, and a no (r4, B1)', async () => {
    const number = globalThis.Number
    const isInteger = Number.isInteger
    try {
      Number.isInteger = () => false
      ;(globalThis as Loose).Number = { isInteger: () => false }
      await Promise.resolve(chrome.scripting.executeScript({ target: { tabId: AGENT }, func: () => 1 })).catch(() => undefined)
      await Promise.resolve(chrome.tabs.setZoom(AGENT, 2)).catch(() => undefined)
    } finally {
      ;(globalThis as Loose).Number = number
      Number.isInteger = isInteger
    }
    expect(asked.now).toEqual([AGENT, AGENT])
    expect([...given]).toEqual([2147483647])
  })

  it.each<[string, unknown]>([
    ['a fraction', 2.5],
    ['NaN', NaN],
    ['Infinity', Infinity],
  ])('%s for an ID: Electron’s own check, with that ID, and main isn’t asked (r4, B1)', async (_what, tabId) => {
    await Promise.resolve(chrome.scripting.executeScript({ target: { tabId }, func: () => 1 })).catch(() => undefined)
    await Promise.resolve(chrome.tabs.getZoom(tabId as number)).catch(() => undefined)
    expect([asked.now, [...given]]).toEqual([[], [tabId]])
  })

  it('what the extension changes as main is asked: Electron gets the call as it was asked (r4, N4)', async () => {
    const target = { tabId: YOURS, frameIds: [0] }
    const injection: Record<string, unknown> = { target, func: () => 1, world: 'ISOLATED' }
    const details: Record<string, unknown> = { code: '1', runAt: 'document_idle' }
    const settings: Record<string, unknown> = { mode: 'automatic' }
    const changes = [
      () => {
        target.tabId = AGENT
        target.frameIds = [1]
        injection['world'] = 'MAIN'
      },
      () => (details['code'] = '2'),
      () => (settings['mode'] = 'manual'),
    ]
    asked.onAsk = () => changes.shift()?.()
    try {
      await chrome.scripting.executeScript(injection as never)
      await chrome.tabs.executeScript(YOURS, details as never)
      await chrome.tabs.setZoomSettings(YOURS, settings as never)
    } finally {
      asked.onAsk = undefined
    }
    expect([changes, details['code'], settings['mode']]).toEqual([[], '2', 'manual'])
    const [[, [sent]], [, [, sentDetails]], [, [, sentSettings]]] = calls as [string, unknown[]][]
    expect(sent).toMatchObject({ target: { tabId: YOURS, frameIds: [0] }, world: 'ISOLATED' })
    expect([sentDetails, sentSettings]).toEqual([{ code: '1', runAt: 'document_idle' }, { mode: 'automatic' }])
  })

  it('an injection or target given as a function: read as an object, and asked of main (r3, N1)', async () => {
    const target = Object.assign(() => undefined, { tabId: AGENT })
    await Promise.resolve(chrome.scripting.executeScript({ target, func: () => 1 } as never)).catch(() => undefined)
    expect(asked.now).toContain(AGENT)
    expect(ran()).toBe(false)
  })

  it('an undefined userScripts, or no scripting, stays nothing (r3, N2)', () => {
    delete (globalThis as Loose).chrome
    const apis = electronApis(calls) as unknown as Loose
    apis.userScripts = undefined
    delete apis.scripting
    apis.runtime = { ...(apis.runtime as Loose), getManifest: () => ({ manifest_version: 3, permissions: [] }) }
    ;(globalThis as Loose).chrome = apis
    inject()
    const c = (globalThis as Loose).chrome as Loose
    for (const name of ['userScripts', 'scripting']) {
      expect([c[name], name in c, Object.getOwnPropertyDescriptor(c, name)!.configurable], name).toEqual([undefined, true, false])
      expect(() => Object.defineProperty(c, name, { value: {} }), name).toThrow(TypeError)
    }
  })

  it('a no leaves Electron’s error’s stack as it is; only its message says the ID asked about (r3, N4)', async () => {
    const error = await chrome.scripting.executeScript({ target: { tabId: AGENT }, func: () => 1 }).then(() => null, (e: Error) => e)
    expect(error!.message).toBe(`No tab with id: ${AGENT}`)
    expect(Object.getOwnPropertyDescriptor(error!, 'stack')?.value ?? error!.stack).not.toContain(String(AGENT))
  })

  it.each([
    ['getter', `No tab with id: ${AGENT}`, 'get'],
    ['accessor', `No tab with id: ${AGENT}`, 'get'],
    ['value', `No tab with id: ${AGENT}`, 'value'],
    // One that can be neither written nor made again: left as Electron said it.
    ['fixed getter', 'No tab with id: 2147483647', 'get'],
    ['fixed value', 'No tab with id: 2147483647', 'value'],
  ] as const)('a callback’s lastError whose message is a %s: said of the ID asked about, the same kind of property (#867 r2, N5)', async (kind, message, as) => {
    lastErrorKind = kind
    try {
      const told = await outcome((cb) => chrome.scripting.executeScript({ target: { tabId: AGENT }, func: () => 1 }, cb!), true)
      expect(told).toMatchObject({ told: [{ lastError: { message, kind: as } }] })
    } finally {
      lastErrorKind = 'getter'
    }
  })

  it('main can’t be asked: a no', async () => {
    asked.sendSyncThrows = true
    await chrome.scripting.executeScript({ target: { tabId: YOURS }, func: () => 1 }).catch(() => undefined)
    expect(calls.map(([, [given]]) => (given as Injection).target!.tabId)).toEqual([2147483647])
  })
})
