// Chord (#1017): `chrome.storage.sync` as a view of `local` (src/renderer/sync-view.ts), in worlds of their own over a
// stand-in for Chromium's two stores: calls carried out in order, answered later, and each change told to every world.
// In the real ones: extension-senders.spec.ts.
import { runInNewContext } from 'node:vm'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcRenderer: {}, contextBridge: {}, webFrame: {} }))
const { viewSyncOnLocal } = await import('../src/renderer/sync-view')

// What a script passes and gets is anything.
// oxlint-disable-next-line typescript/no-explicit-any
type Any = any
type Data = Record<string, unknown>
type Fn = (...args: Any[]) => Any
const MARK = '__chord_sync__'

/** As JSON is: what's undefined goes. */
const copy = (value: Any): Any => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)))

/** Chromium's side: both stores, one line of work, and everyone who's told. */
class Stores {
  data: Record<'local' | 'sync', Data> = { local: {}, sync: {} }
  worlds: { tell(area: string, changes: Data): void }[] = []
  fails: Record<string, string> = {}
  /** The store whose answers come after the other's. */
  slow?: 'local' | 'sync'
  private line: Promise<unknown> = Promise.resolve()
  do<T>(what: () => T): Promise<T> {
    const done = this.line.then(what)
    this.line = done.catch(() => undefined)
    return done
  }
  change(area: 'local' | 'sync', next: Data): void {
    const before = this.data[area]
    this.data[area] = next
    const changes: Data = {}
    for (const key of new Set([...Object.keys(before), ...Object.keys(next)])) {
      if (JSON.stringify(before[key]) === JSON.stringify(next[key])) continue
      changes[key] = { ...(key in before ? { oldValue: before[key] } : {}), ...(key in next ? { newValue: next[key] } : {}) }
    }
    if (Object.keys(changes).length) for (const world of this.worlds) world.tell(area, changes)
  }
  settled = () => this.do(() => undefined)
}

const event = () => {
  const heardBy = new Set<Fn>()
  return Object.create({
    addListener(callback: Fn) {
      if (typeof callback !== 'function') throw new TypeError('Error in invocation of addListener')
      heardBy.add(callback)
    },
    removeListener: (callback: Fn) => void heardBy.delete(callback),
    hasListener: (callback: Fn) => heardBy.has(callback),
    hasListeners: () => heardBy.size > 0,
    dispatch: (...args: unknown[]) => [...heardBy].forEach((callback) => callback(...args)),
  }) as Record<string, Fn>
}

/** A world with Chromium's own `chrome.storage`, before the view or with it. */
function world(stores: Stores, viewed = true) {
  const runtime: { lastError?: { message: string } } = {}
  const area = (name: 'local' | 'sync') => {
    const takes: Record<string, number> = { getKeys: 0, clear: 0 }
    const call = (method: string, work: (...args: Any[]) => unknown) =>
      function (this: unknown, ...given: Any[]) {
        const args = [...given]
        if (this !== made) throw new TypeError('Illegal invocation')
        const callback = typeof args.at(-1) === 'function' ? (args.pop() as Fn) : undefined
        if (args.length > (takes[method] ?? 1) || typeof args[0] === 'number' || (method === 'set' && typeof args[0] !== 'object') || (method === 'remove' && args[0] === undefined)) throw new TypeError(`Error in invocation of storage.${method}`)
        // As it goes to the browser and back: copied now, and its answer copied as it comes.
        const sent = args.map(copy)
        const answered = stores.do(() => {
          const why = stores.fails[`${name}.${method}`]
          if (why) throw new Error(why)
          return copy(work(...sent))
        })
        const late = () => new Promise((then) => setTimeout(then, stores.slow === name ? 5 : 0))
        const done = stores.slow ? answered.then(async (value) => (await late(), value), async (error) => (await late(), Promise.reject(error))) : answered
        // One no one else has handled, as the script's is.
        if (!callback) return done.then((value) => value)
        done.then(
          (value) => (value === undefined ? callback() : callback(value)),
          (error: Error) => {
            runtime.lastError = { message: error.message }
            callback()
            delete runtime.lastError
          },
        )
        return undefined
      }
    const list = (keys: Any): string[] => (typeof keys === 'string' ? [keys] : keys)
    const now = () => stores.data[name]
    const made: Record<string, Any> = {
      QUOTA_BYTES: name === 'local' ? 10485760 : 102400,
      ...(name === 'sync' ? { QUOTA_BYTES_PER_ITEM: 8192, MAX_ITEMS: 512, MAX_WRITE_OPERATIONS_PER_MINUTE: 120 } : {}),
      onChanged: event(),
      get: call('get', (keys?: Any) => {
        if (keys === null || keys === undefined) return { ...now() }
        const defaults = typeof keys === 'object' && !Array.isArray(keys) ? keys : {}
        const names = Object.keys(defaults).length ? Object.keys(defaults) : Array.isArray(keys) || typeof keys === 'string' ? list(keys) : []
        return { ...defaults, ...Object.fromEntries(names.filter((key) => Object.hasOwn(now(), key)).map((key) => [key, now()[key]])) }
      }),
      getKeys: call('getKeys', () => Object.keys(now())),
      set: call('set', (items: Data) => stores.change(name, { ...now(), ...items })),
      remove: call('remove', (keys: Any) => stores.change(name, Object.fromEntries(Object.entries(now()).filter(([key]) => !list(keys).includes(key))))),
      clear: call('clear', () => stores.change(name, {})),
      getBytesInUse: call('getBytesInUse', (keys?: Any) => JSON.stringify(keys ? list(keys).map((key) => now()[key]) : now()).length),
      setAccessLevel: call('setAccessLevel', (options: unknown) => void levels.push([name, options])),
    }
    return made
  }
  const levels: unknown[] = []
  const storage: Record<string, Any> = { local: area('local'), sync: area('sync'), onChanged: event() }
  const natives = { ...storage }
  const chrome = Object.defineProperty({ runtime } as Record<string, Any>, 'storage', { configurable: true, enumerable: true, value: storage })
  stores.worlds.push({
    tell: (name, changes) => {
      storage['onChanged'].dispatch(structuredClone(changes), name)
      natives[name].onChanged.dispatch(structuredClone(changes))
    },
  })
  const errors: unknown[][] = []
  if (viewed) runInNewContext(`(${viewSyncOnLocal})()`, { chrome, console: { error: (...args: unknown[]) => errors.push(args) } })
  return { chrome, browser: { storage }, levels, natives, errors }
}

/** What a world hears, by each of the three events. */
function listen({ chrome }: ReturnType<typeof world>) {
  const heard: string[] = []
  const say = (by: string) => (changes: Data, area?: string) => void heard.push(`${by}${area ? ` ${area}` : ''}: ${JSON.stringify(changes)}`)
  chrome['storage'].onChanged.addListener(say('any'))
  chrome['storage'].local.onChanged.addListener(say('local'))
  chrome['storage'].sync.onChanged.addListener(say('sync'))
  return () => heard.splice(0).sort()
}
/** As a change of one area is heard, once by each event there is for it. */
const once = (area: 'local' | 'sync', changes: Data) => [`any ${area}: ${JSON.stringify(changes)}`, `${area}: ${JSON.stringify(changes)}`].sort()
/** A value of another world is a value of this one. */
const plain = (value: unknown) => (value === undefined ? undefined : (JSON.parse(JSON.stringify(value)) as unknown))
/** A call's answer by a callback: what it's given, and the error then. */
const byCallback = (w: ReturnType<typeof world>, area: string, method: string, ...args: unknown[]) =>
  new Promise((done) => w.chrome['storage'][area][method](...args, (value: unknown) => done([plain(value), w.chrome['runtime'].lastError?.message])))

let stores: Stores
beforeEach(() => void (stores = new Stores()))

describe('whose a change is', () => {
  it('each world hears each write once, as the area’s it was written through', async () => {
    const [page, frame] = [world(stores), world(stores)]
    const heard = [page, frame].map(listen)
    const says = async (expected: string[]) => {
      await stores.settled()
      expect(heard.map((h) => h())).toEqual([expected, expected])
    }
    await frame.chrome['storage'].sync.set({ a: 1 })
    await says(once('sync', { a: { newValue: 1 } }))
    // The next, by another: its mark is new too.
    await page.chrome['storage'].sync.set({ a: 2 })
    await says(once('sync', { a: { oldValue: 1, newValue: 2 } }))
    await page.chrome['storage'].local.set({ a: 3, b: 1 })
    await says(once('local', { a: { oldValue: 2, newValue: 3 }, b: { newValue: 1 } }))
    // Nothing changed: nothing said, not even an empty change.
    await page.chrome['storage'].sync.set({ a: 3 })
    await page.chrome['storage'].sync.set({})
    await page.chrome['storage'].sync.remove('none')
    await says([])
    await page.chrome['storage'].sync.remove('a')
    await says(once('sync', { a: { oldValue: 3 } }))
    await page.chrome['storage'].sync.clear()
    await says(once('sync', { b: { oldValue: 1 } }))
  })

  it('local.clear(), and removing every key there is, are `local`’s after `sync` wrote', async () => {
    const [page, frame] = [world(stores), world(stores)]
    const heard = listen(frame)
    for (const empty of [() => page.chrome['storage'].local.clear(), async () => page.chrome['storage'].local.remove(await page.chrome['storage'].local.getKeys())]) {
      await page.chrome['storage'].sync.set({ a: 1 })
      heard()
      await empty()
      await stores.settled()
      expect(heard()).toEqual(once('local', { a: { oldValue: 1 } }))
      expect([plain(await page.chrome['storage'].local.get()), plain(await page.chrome['storage'].local.getKeys())]).toEqual([{}, []])
      // And the next is `sync`'s again.
      await page.chrome['storage'].sync.set({ b: 1 })
      expect(heard()).toEqual(once('sync', { b: { newValue: 1 } }))
      await page.chrome['storage'].sync.remove('b')
      heard()
    }
  })

  it('a removal through `sync` is `sync`’s where `local` is too full for more, once `sync` has written', async () => {
    const page = world(stores)
    const heard = listen(page)
    const lengths: number[] = []
    stores.worlds.push({ tell: () => void lengths.push(JSON.stringify(stores.data.local).length) })
    for (let i = 0; i < 30; i++) {
      await page.chrome['storage'].sync.set({ a: 1 })
      heard()
      lengths.length = 0
      await page.chrome['storage'].sync.set({ a: 1 })
      await page.chrome['storage'].sync.remove('a')
      // The removal's mark took the write's place, no longer than it was; then both go.
      expect(lengths).toEqual([lengths[0], lengths[0], 2])
      expect(heard()).toEqual(once('sync', { a: { oldValue: 1 } }))
    }
  })

  it('a value of the extension’s own under the key, whatever it is, doesn’t stop what’s heard', async () => {
    const page = world(stores)
    const heard = listen(page)
    await page.chrome['storage'].local.set({ [MARK]: 5, a: 1 })
    heard()
    await page.chrome['storage'].local.clear()
    expect(heard()).toEqual(once('local', { a: { oldValue: 1 } }))
  })

  it('a listener is heard once, asked about, and taken off, on each event', async () => {
    const { chrome } = world(stores)
    for (const on of [chrome['storage'].onChanged, chrome['storage'].local.onChanged, chrome['storage'].sync.onChanged]) {
      const callback = vi.fn()
      expect([on.hasListener(callback), on.hasListeners()]).toEqual([false, false])
      on.addListener(callback)
      on.addListener(callback)
      expect([on.hasListener(callback), on.hasListeners()]).toEqual([true, true])
      await chrome['storage'].sync.set({ a: Math.random() })
      await chrome['storage'].local.set({ b: Math.random() })
      expect(callback).toHaveBeenCalledTimes(on === chrome['storage'].onChanged ? 2 : 1)
      on.removeListener(callback)
      expect([on.hasListener(callback), on.hasListeners()]).toEqual([false, false])
      await chrome['storage'].sync.set({ a: Math.random() })
      expect(callback).toHaveBeenCalledTimes(on === chrome['storage'].onChanged ? 2 : 1)
      expect(() => on.addListener('not one')).toThrow('Error in invocation of addListener')
      expect(on.hasListeners()).toBe(false)
    }
  })
})

describe('what’s kept', () => {
  it('is one for every world, MARK never shown', async () => {
    const [page, frame] = [world(stores), world(stores)]
    await page.chrome['storage'].sync.set({ theme: 'dark' })
    await page.chrome['storage'].local.set({ cache: 1 })
    for (const { chrome } of [page, frame]) {
      expect(plain(await chrome['storage'].sync.get('theme'))).toEqual({ theme: 'dark' })
      for (const area of ['sync', 'local']) {
        expect(plain(await chrome['storage'][area].get())).toEqual({ theme: 'dark', cache: 1 })
        expect(plain(await chrome['storage'][area].get(null))).toEqual({ theme: 'dark', cache: 1 })
        expect(plain((await chrome['storage'][area].getKeys()).sort())).toEqual(['cache', 'theme'])
      }
    }
    expect(MARK in stores.data.local).toBe(true)
  })

  it('what a frame wrote to Electron’s own `sync` before shows under `local`’s, and goes as it’s removed', async () => {
    stores.data = { local: { both: 'local' }, sync: { both: 'frame', old: 'frame' } }
    const page = world(stores)
    const { sync, local } = page.chrome['storage']
    expect(plain(await sync.get())).toEqual({ both: 'local', old: 'frame' })
    expect(plain(await sync.get(['old', 'none']))).toEqual({ old: 'frame' })
    expect(plain(await sync.get({ old: 0, both: 0, none: 'default' }))).toEqual({ old: 'frame', both: 'local', none: 'default' })
    expect(plain((await sync.getKeys()).sort())).toEqual(['both', 'old'])
    expect(plain(await local.get())).toEqual({ both: 'local' })
    const heard = listen(page)
    await sync.remove(['old', 'both'])
    // Once, though both stores had it. One only a frame had goes with no word (a stated limit).
    expect(heard()).toEqual(once('sync', { both: { oldValue: 'local' } }))
    expect([plain(await sync.get()), stores.data.sync]).toEqual([{}, {}])
    stores.data.sync = { old: 'frame' }
    await sync.clear()
    expect([plain(await sync.get()), stores.data.sync]).toEqual([{}, {}])
  })

  it('put in a world twice, it’s there once', async () => {
    const page = world(stores)
    const { sync } = page.chrome['storage']
    runInNewContext(`(${viewSyncOnLocal})()`, { chrome: page.chrome, console })
    expect(page.chrome['storage'].sync).toBe(sync)
    await sync.set({ a: 1 })
    const heard = listen(page)
    await sync.remove('a')
    expect(heard()).toEqual(once('sync', { a: { oldValue: 1 } }))
  })

  it('a script that uses only `browser.storage` has the view too', async () => {
    const [page, frame] = [world(stores), world(stores)]
    await page.chrome['storage'].sync.set({ theme: 'dark' })
    expect([plain(await frame.browser.storage['sync'].get()), plain(await frame.browser.storage['local'].get())]).toEqual([{ theme: 'dark' }, { theme: 'dark' }])
  })

  it('what a blank frame writes to Electron’s own `sync` is heard as `sync`’s', async () => {
    const [page, blank] = [world(stores), world(stores, false)]
    const heard = listen(page)
    await blank.chrome['storage'].sync.set({ a: 1 })
    expect(heard()).toEqual(once('sync', { a: { newValue: 1 } }))
    expect(plain(await page.chrome['storage'].sync.get('a'))).toEqual({ a: 1 })
  })

  it('calls made without waiting are carried out in order', async () => {
    const { chrome } = world(stores)
    const { sync } = chrome['storage']
    void sync.set({ a: 1, b: 1 })
    void sync.remove('a')
    void sync.set({ a: 2 })
    const between = sync.get()
    void sync.clear()
    void sync.set({ c: 3 })
    expect([plain(await between), plain(await sync.get())]).toEqual([{ a: 2, b: 1 }, { c: 3 }])
  })
})

describe('how it’s asked', () => {
  it('by a promise or a callback, with the keys left out or not', async () => {
    const w = world(stores)
    const { sync } = w.chrome['storage']
    expect(await byCallback(w, 'sync', 'set', { a: 1 })).toEqual([undefined, undefined])
    for (const area of ['sync', 'local']) {
      expect(await byCallback(w, area, 'get')).toEqual([{ a: 1 }, undefined])
      expect(await byCallback(w, area, 'get', null)).toEqual([{ a: 1 }, undefined])
      expect(await byCallback(w, area, 'get', { a: 0, b: 2 })).toEqual([{ a: 1, b: 2 }, undefined])
      expect(await byCallback(w, area, 'getKeys')).toEqual([['a'], undefined])
      expect(await byCallback(w, area, 'getBytesInUse', 'a')).toEqual([await w.chrome['storage'][area].getBytesInUse('a'), undefined])
      expect(await byCallback(w, area, 'setAccessLevel', { accessLevel: area })).toEqual([undefined, undefined])
    }
    // Both are `local`'s, as before the view.
    expect(w.levels).toEqual([['local', { accessLevel: 'sync' }], ['local', { accessLevel: 'local' }]])
    expect(await byCallback(w, 'sync', 'remove', 'a')).toEqual([undefined, undefined])
    expect(await byCallback(w, 'sync', 'clear')).toEqual([undefined, undefined])
    // Its size is `local`'s, as what `getBytesInUse()` counts is.
    expect([sync.QUOTA_BYTES, sync.QUOTA_BYTES_PER_ITEM, sync.MAX_ITEMS, sync.MAX_WRITE_OPERATIONS_PER_MINUTE]).toEqual([10485760, 8192, undefined, 120])
  })

  it.each(['get', 'getKeys', 'set', 'remove', 'clear', 'getBytesInUse'])('a %s that `local` refuses is refused, either way', async (method) => {
    const w = world(stores)
    stores.fails[`local.${method}`] = 'no room'
    const args = method === 'set' ? [{ a: 1 }] : method === 'remove' ? ['a'] : []
    for (const area of ['sync', 'local']) {
      await expect(w.chrome['storage'][area][method](...args)).rejects.toThrow('no room')
      expect(await byCallback(w, area, method, ...args)).toEqual([undefined, 'no room'])
      // Given nothing, not `undefined`, as Chromium does.
      expect(await new Promise((done) => w.chrome['storage'][area][method](...args, (...answer: unknown[]) => done(answer.length)))).toBe(0)
    }
  })

  it.each(['local', 'sync'] as const)('answers once, whole, when %s answers last, and `local`’s refusal with its error', async (slow) => {
    stores.data = { local: { both: 'local' }, sync: { both: 'frame', old: 'frame' } }
    const w = world(stores)
    stores.slow = slow
    const answers = async (method: string, ...args: unknown[]) => {
      const callback = vi.fn((value: unknown) => void said.push([plain(value), w.chrome['runtime'].lastError?.message]))
      const said: unknown[] = []
      w.chrome['storage'].sync[method](...args, callback)
      await new Promise((then) => setTimeout(then, 40))
      return said
    }
    expect(await answers('get')).toEqual([[{ both: 'local', old: 'frame' }, undefined]])
    expect(await answers('getKeys')).toEqual([[['both', 'old'], undefined]])
    // Electron's fails: `local` alone, with nothing said of it.
    stores.fails = { 'sync.get': 'broken', 'sync.getKeys': 'broken' }
    expect(await answers('get', { both: 0, none: 1 })).toEqual([[{ both: 'local', none: 1 }, undefined]])
    expect(await answers('getKeys')).toEqual([[['both'], undefined]])
    for (const fails of [{}, stores.fails]) {
      stores.fails = { ...fails, 'local.get': 'closed', 'local.getKeys': 'closed' }
      expect(await answers('get', 'both')).toEqual([[undefined, 'closed']])
      expect(await answers('getKeys')).toEqual([[undefined, 'closed']])
      await expect(w.chrome['storage'].sync.get()).rejects.toThrow('closed')
    }
  })

  it('defaults are copied as it’s asked: the script’s own stay as they are, and one that’s undefined isn’t asked for', async () => {
    const { sync, local } = world(stores).chrome['storage']
    await sync.set({ kept: 1, unset: 1 })
    const defaults = { list: ['a'], kept: 0, unset: undefined, toString: 'own' }
    const asking = sync.get(defaults)
    defaults.list.push('late')
    const answer = await asking
    expect(plain(answer)).toEqual({ list: ['a'], kept: 1, toString: 'own' })
    answer.list.push('b')
    expect(defaults.list).toEqual(['a', 'late'])
    expect('unset' in answer).toBe(false)
    expect(plain(await local.get(defaults))).toEqual({ list: ['a', 'late'], kept: 1, toString: 'own' })
  })

  it('Electron’s own `sync` failing keeps nothing of `local`’s from it', async () => {
    const w = world(stores)
    for (const method of ['get', 'getKeys', 'remove', 'clear']) stores.fails[`sync.${method}`] = 'broken'
    await w.chrome['storage'].sync.set({ a: 1 })
    expect(plain(await w.chrome['storage'].sync.get())).toEqual({ a: 1 })
    expect(await byCallback(w, 'sync', 'get')).toEqual([{ a: 1 }, undefined])
    expect(await byCallback(w, 'sync', 'getKeys')).toEqual([['a'], undefined])
    await w.chrome['storage'].sync.remove('a')
    await w.chrome['storage'].sync.clear()
    expect(plain(await w.chrome['storage'].sync.get())).toEqual({})
  })

  it('what isn’t a call is Chromium’s to refuse, at once, with nothing done', async () => {
    const { chrome } = world(stores)
    await chrome['storage'].sync.set({ a: 1 })
    stores.data.sync = { a: 'frame' }
    const before = structuredClone(stores.data)
    for (const [method, arg] of [['get', 5], ['set', 'a'], ['remove', 5], ['getKeys', 5], ['clear', 5]] as const) expect(() => chrome['storage'].sync[method](arg)).toThrow('Error in invocation')
    const callback = vi.fn()
    for (const args of [['a', 5], ['a', undefined, callback], ['a', callback, callback], [callback]]) expect(() => chrome['storage'].sync.remove(...args)).toThrow('Error in invocation')
    for (const args of [[null, callback], [callback, callback]]) expect(() => chrome['storage'].sync.clear(...args)).toThrow('Error in invocation')
    await stores.settled()
    expect(stores.data).toEqual(before)
    expect(callback).not.toHaveBeenCalled()
  })
})

describe('an extension that never uses `sync`', () => {
  it('has every answer, error and event of `local` as without the view', async () => {
    const run = async (viewed: boolean) => {
      const own = new Stores()
      const w = world(own, viewed)
      const { local, onChanged } = w.chrome['storage']
      const log: unknown[] = []
      onChanged.addListener((...args: unknown[]) => log.push(['any', plain(args)]))
      local.onChanged.addListener((...args: unknown[]) => log.push(['local', plain(args)]))
      const asks: [string, ...unknown[]][] = [
        ['get'], ['set', { a: 1, b: { c: [1] } }], ['set', { a: 1 }], ['set', {}], ['get'], ['get', null], ['get', 'a'], ['get', ['a', 'z']], ['get', { a: 0, z: 9 }], ['get', []], ['getKeys'],
        ['getBytesInUse'], ['getBytesInUse', 'a'], ['remove', 'z'], ['remove', ['a']], ['setAccessLevel', { accessLevel: 'TRUSTED_CONTEXTS' }], ['clear'], ['clear'], ['get'], ['get', 5], ['get', null, 5], ['getKeys', 5], ['clear', 5], ['set', 'a'],
      ] // prettier-ignore
      for (const fails of [false, true]) {
        if (fails) for (const [method] of asks) own.fails[`local.${method}`] = 'refused'
        for (const [method, ...args] of asks) {
          for (const how of ['promise', 'callback']) {
            try {
              log.push([method, how, how === 'promise' ? plain(await local[method](...args)) : await byCallback(w, 'local', method, ...args)])
            } catch (error) {
              log.push([method, how, String(error)])
            }
          }
        }
      }
      return { log, kept: own.data, levels: w.levels, errors: w.errors }
    }
    const [without, viewed] = [await run(false), await run(true)]
    expect(without.log.length).toBeGreaterThan(80)
    expect(viewed).toEqual(without)
  })

  it('has nothing where there’s no `storage`, and `local` if the view can’t be made', () => {
    const chrome: Data = { runtime: {} }
    runInNewContext(`(${viewSyncOnLocal})()`, { chrome })
    expect('storage' in chrome).toBe(false)
    expect(() => runInNewContext(`(${viewSyncOnLocal})()`, {})).not.toThrow()
    const error = vi.fn()
    const local = { get() {} }
    runInNewContext(`(${viewSyncOnLocal})()`, { chrome: { storage: { local, get sync() { throw new Error('gone') } } }, console: { error } }) // prettier-ignore
    expect(error).toHaveBeenCalledOnce()
  })
})
