// Chord: new file, not from upstream (#1017). See CHORD-CHANGES.md in this package.
/**
 * `chrome.storage.sync` as a view of `local`, wherever an extension's script runs: its pages, its worker, and its content
 * scripts in a page and in the page's frames (but a blank frame, which has no preload: Electron's own `sync` there).
 *
 * What's kept is `local`'s, as before the view. A change says which area it was by: every write through `sync` puts MARK in
 * `local` in the same call, its value new each time, so a change that comes with MARK is `sync`'s, and any other `local`'s.
 * MARK is never shown. What Electron's own `sync` holds, written by content scripts in frames before the view, is read
 * under it (`local`'s wins), and goes as it's removed through `sync`.
 *
 * Each call makes all of its calls to Chromium at once, before it returns: they're carried out in order, so what the script
 * asks next, without waiting, comes after all of them.
 *
 * Self-contained: it's sent into the world as text. Before the library's own script there, and before the extension's.
 */
export function viewSyncOnLocal() {
  const MARK = '__chord_sync__'
  const chrome = (globalThis as any).chrome
  const define = (object: object, name: string, value: unknown) => Object.defineProperty(object, name, { value, configurable: true, enumerable: true, writable: true })
  const isAll = (keys: any) => keys === null || keys === undefined
  const isObject = (value: any) => typeof value === 'object' && value !== null && !Array.isArray(value)
  const unmarked = (all: any) => {
    if (!all || !(MARK in all)) return all
    const { [MARK]: _mark, ...rest } = all
    return rest
  }
  const names = (keys: string[]) => keys.filter((key) => key !== MARK)

  const view = (storage: any) => {
    const { local, sync: own } = storage ?? {}
    if (!local?.get || !own?.get || own === local) return
    /** Chromium's own methods, whatever is put in their place. */
    const methods = (area: any) => Object.fromEntries(['get', 'getKeys', 'set', 'remove', 'clear', 'getBytesInUse', 'setAccessLevel'].map((name) => [name, area[name]?.bind(area)])) as Record<string, any>
    const [L, N] = [methods(local), methods(own)]
    /** Electron's `sync`, asked with no one waiting: what it can't do isn't the script's to hear. */
    const quietly = (call: any) => void call?.catch?.(() => {})
    const mark = (gone = '') => ({ [MARK]: gone + Math.random() })

    /** Both stores asked the same, answered together, by a promise or `callback` as asked. `local`'s error is the caller's. */
    const both = (name: 'get' | 'getKeys', args: any[], callback: any, none: any, end: (under: any, over: any) => any) => {
      if (typeof callback !== 'function') return Promise.all([N[name](...args).catch(() => none), L[name](...args)]).then(([under, over]) => end(under, over))
      let left = 2
      let [under, over] = [none, undefined] as any[]
      const done = () => --left || callback(over && end(under, over))
      N[name](...args, (value: any) => void (chrome.runtime.lastError || (under = value), done()))
      return L[name](...args, (value: any) => void ((over = value), done()))
    }

    // `local`, without MARK. Its other methods stay Chromium's.
    define(local, 'get', (...args: any[]) => {
      const callback = args.find((arg) => typeof arg === 'function')
      if (!isAll(args[0]) && args[0] !== callback) return L.get(...args)
      return callback ? L.get(null, (all: any) => callback(unmarked(all))) : L.get(null).then(unmarked)
    })
    if (L.getKeys) define(local, 'getKeys', (callback?: any) => (callback ? L.getKeys((keys: any) => callback(keys && names(keys))) : L.getKeys().then(names)))

    /** Whose a change is, and what it is without MARK; undefined if there's nothing to say. */
    const split = (changes: any, area: string): [any, string] | undefined => {
      // Electron's own `sync`: what a blank frame writes. What goes there is said by `local`'s, if it had it too.
      if (area === 'sync') changes = Object.fromEntries(Object.entries<any>(changes).filter(([, change]) => change.newValue !== undefined))
      const mark = area === 'local' && changes[MARK]
      // `local.clear()` takes MARK too, with no word before it.
      if (mark) [changes, area] = [unmarked(changes), mark.newValue === undefined && !String(mark.oldValue).startsWith('gone') ? 'local' : 'sync']
      return Object.keys(changes).length ? [changes, area] : undefined
    }
    /** `event`'s methods, for listeners that hear by `hear`: put on `on`. */
    const heard = (event: any, on: any, hear: (callback: any, changes: any, area: string) => void) => {
      const [add, remove, has] = ['addListener', 'removeListener', 'hasListener'].map((name) => event[name].bind(event))
      const hearers = new Map<any, any>()
      define(on, 'addListener', (callback: any) => {
        if (typeof callback === 'function' && !hearers.has(callback)) hearers.set(callback, (changes: any, area: string) => hear(callback, changes, area))
        add(hearers.get(callback) ?? callback)
      })
      define(on, 'removeListener', (callback: any) => {
        remove(hearers.get(callback) ?? callback)
        hearers.delete(callback)
      })
      define(on, 'hasListener', (callback: any) => has(hearers.get(callback) ?? callback))
      define(on, 'hasListeners', () => hearers.size > 0)
      return on
    }
    // `sync`'s first: from the event as Chromium made it.
    const onChanged = heard(storage.onChanged, {}, (callback, changes, area) => {
      const its = split(changes, area)
      if (its?.[1] === 'sync') callback(its[0])
    })
    heard(local.onChanged, local.onChanged, (callback, changes) => {
      const its = split(changes, 'local')
      if (its?.[1] === 'local') callback(its[0])
    })
    heard(storage.onChanged, storage.onChanged, (callback, changes, area) => {
      const its = split(changes, area)
      if (its) callback(...its)
    })

    const sync: any = {
      onChanged,
      get: (...args: any[]) => {
        const callback = args.find((arg) => typeof arg === 'function')
        const keys = args[0] === callback ? null : (args[0] ?? null)
        const defaults = isObject(keys) ? keys : {}
        return both('get', [isObject(keys) ? Object.keys(keys) : keys], callback, {}, (under, over) => ({ ...defaults, ...under, ...unmarked(over) }))
      },
      getKeys: (callback?: any) => both('getKeys', [], callback, [], (under, over) => [...new Set([...names(over), ...under])]),
      set: (items: any, ...rest: any[]) => L.set(isObject(items) ? { ...items, ...mark() } : items, ...rest),
      remove: (keys: any, ...rest: any[]) => {
        quietly(N.remove(keys))
        quietly(L.set(mark('gone')))
        return L.remove([MARK].concat(keys), ...rest)
      },
      clear: (...rest: any[]) => {
        quietly(N.clear())
        quietly(L.set(mark('gone')))
        return L.clear(...rest)
      },
      getBytesInUse: L.getBytesInUse,
      setAccessLevel: L.setAccessLevel,
    }
    // Its limits, for scripts that cut what they keep by them.
    for (const name in own) if (/^[A-Z_]+$/.test(name)) sync[name] = own[name]
    define(storage, 'sync', sync)
  }

  // As it's first looked at: Chromium makes `storage` only then, and most scripts in frames never do.
  const made = chrome && Object.getOwnPropertyDescriptor(chrome, 'storage')
  if (!made) return
  const keep = (value: unknown) => define(chrome, 'storage', value)
  Object.defineProperty(chrome, 'storage', {
    configurable: true,
    enumerable: true,
    get: () => {
      const storage = made.get ? made.get.call(chrome) : made.value
      keep(storage)
      try {
        view(storage)
      } catch (error) {
        console.error('Adding chrome.storage.sync failed', error)
      }
      return storage
    },
    set: keep,
  })
}
