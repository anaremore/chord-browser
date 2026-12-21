// Chord: new file, not from upstream (#1017). See CHORD-CHANGES.md in this package.
/**
 * `storage.sync` as a view of `local`, wherever an extension's script runs: its pages, its worker, and its content scripts in
 * a page and in the page's frames (but a blank frame, which has no preload: Electron's own `sync` there).
 *
 * What's kept is `local`'s, as before the view. A change says which area it was by: every write through `sync` puts MARK in
 * `local` in the same call, its value new each time, so a change that comes with MARK is `sync`'s, and any other `local`'s.
 * MARK is shown only to a script that asks `local` for it by name. What Electron's own `sync` holds, written by content scripts in frames before the view, is read
 * under it (`local`'s wins), and goes as it's removed through `sync`.
 *
 * Each call makes all of its calls to Chromium at once, before it returns: they're carried out in order, so what the script
 * asks next, without waiting, comes after all of them. But a read that Electron's own `sync` refuses is asked of `local`
 * again then, so its answer can be of two moments.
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
  const names = (keys: any) => keys?.filter((key: string) => key !== MARK)
  /** What a call was given, and its callback if it has one. */
  const asked = (args: any[]): [any[], any] => (typeof args.at(-1) === 'function' ? [args.slice(0, -1), args.at(-1)] : [args, undefined])
  /** Always as long, so one takes another's place where there's no room for more. `gone`: put there for a removal to take. */
  const mark = (kind: 'kept' | 'gone' = 'kept') => ({ [MARK]: kind + Math.random().toFixed(16) })
  /** A call with no one waiting: what it can't do isn't the script's to hear. */
  const quietly = (call: any) => void call?.catch?.(() => {})
  /** The same arguments, callbacks and all, for such a call: refused where the script's would be. */
  const unheard = (args: any[]) => args.map((arg) => (typeof arg === 'function' ? () => void chrome.runtime.lastError : arg))

  const view = (storage: any) => {
    const { local, sync: own } = storage ?? {}
    // Once in a world: a view of the view would drop its removals.
    const VIEWED = Symbol.for('chord.syncView')
    if (!local?.get || !own?.get || own === local || own[VIEWED]) return
    /** Chromium's own methods, whatever is put in their place: `local`'s, and Electron's `sync`'s. */
    const [L, N] = [local, own].map((area) => Object.fromEntries(['get', 'getKeys', 'set', 'remove', 'clear', 'getBytesInUse', 'setAccessLevel'].map((name) => [name, area[name]?.bind(area)]))) as Record<string, any>[]

    /**
     * Both stores, answered together: Electron's asked with `args`, `local` with `bare`. Where Electron's can't answer,
     * `local` does for it. `local`'s refusal is the script's, heard in `local`'s own answer: `lastError` is there only then.
     */
    const both = (name: string, args: any[], bare: any[], callback: any, end: (under: any, over: any) => any) => {
      if (!callback) {
        const [under, over] = [N![name](...args), L![name](...bare)]
        return under && Promise.all([under.catch(() => L![name](...args)), over]).then(([u, o]) => end(u, o))
      }
      let [under, over, refused] = [] as any[]
      const done = () => under && over && callback(end(under, over))
      const its = (take: (value: any) => void) => (value: any) => {
        if (!chrome.runtime.lastError) return void (take(value), done())
        if (!refused) callback()
        refused = true
      }
      const takes = (value: any) => void (under = value)
      N![name](...args, (value: any) => (chrome.runtime.lastError ? L![name](...args, its(takes)) : its(takes)(value)))
      L![name](...bare, its((value) => void (over = value)))
    }

    // `local`, without MARK. Everything else about it stays Chromium's.
    const clean = (name: string, how: (value: any) => any) => (args: any[]) => {
      const [given, callback] = asked(args)
      return callback ? L![name](...given, (...answer: any[]) => callback(...answer.map(how))) : L![name](...given)?.then(how)
    }
    const [getAll, getKeys] = [clean('get', unmarked), clean('getKeys', names)]
    define(local, 'get', (...args: any[]) => (isAll(asked(args)[0][0]) ? getAll(args) : L!['get'](...args)))
    if (L!['getKeys']) define(local, 'getKeys', (...args: any[]) => getKeys(args))

    /** Whose a change is, and what it is without MARK; undefined if there's nothing to say. */
    const split = (changes: any, area: string): [any, string] | undefined => {
      // Electron's own `sync`: what a blank frame writes. What goes there is said by `local`'s, if it had it too.
      if (area === 'sync') changes = Object.fromEntries(Object.entries<any>(changes).filter(([, change]) => change.newValue !== undefined))
      const its = area === 'local' && changes[MARK]
      // `local.clear()` takes MARK too, with no word before it.
      if (its) [changes, area] = [unmarked(changes), its.newValue === undefined && !String(its.oldValue).startsWith('gone') ? 'local' : 'sync']
      return Object.keys(changes).length ? [changes, area] : undefined
    }
    /** `event`'s methods, for listeners that hear by `hear`: put on `on`. */
    const heard = (event: any, on: any, hear: (callback: any, changes: any, area: string) => void) => {
      const [add, remove, has] = ['addListener', 'removeListener', 'hasListener'].map((name) => event[name].bind(event))
      const hearers = new Map<any, any>()
      define(on, 'addListener', (callback: any, ...rest: any[]) => {
        if (typeof callback !== 'function') return add(callback, ...rest)
        const hearer = hearers.get(callback) ?? ((changes: any, area: string) => hear(callback, changes, area))
        add(hearer, ...rest)
        hearers.set(callback, hearer)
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
        const [given, callback] = asked(args)
        const [keys] = given
        // Defaults come back in Electron's answer, copied as Chromium does, and say which keys were asked for.
        return isObject(keys)
          ? both('get', given, [Object.keys(keys)], callback, (under, over) => Object.fromEntries(Object.entries(under).map(([key, value]) => [key, Object.hasOwn(over, key) ? over[key] : value])))
          : both('get', given, given, callback, (under, over) => unmarked({ ...under, ...over }))
      },
      getKeys: (...args: any[]) => {
        const [given, callback] = asked(args)
        return both('getKeys', given, given, callback, (under, over) => names([...new Set([...over, ...under])]))
      },
      set: (items: any, ...rest: any[]) => L!['set'](isObject(items) ? { ...items, ...mark() } : items, ...rest),
      // Electron's is asked first: what isn't a call is refused there, with nothing done. Then MARK is put there, to go
      // with what's removed.
      remove: (...args: any[]) => {
        quietly(N!['remove'](...unheard(args)))
        quietly(L!['set'](mark('gone')))
        return L!['remove']([MARK].concat(args[0]), ...args.slice(1))
      },
      clear: (...args: any[]) => {
        quietly(N!['clear'](...unheard(args)))
        quietly(L!['set'](mark('gone')))
        return L!['clear'](...args)
      },
      getBytesInUse: L!['getBytesInUse'],
      setAccessLevel: L!['setAccessLevel'],
      // What's kept is `local`'s, so how much may be is too.
      QUOTA_BYTES: local.QUOTA_BYTES,
    }
    // An item's size, and how often: Chrome's, for scripts that cut or space out what they write. Not MAX_ITEMS: `local`'s
    // items are among those a script would count.
    for (const name in own) if (/^[A-Z_]+$/.test(name) && name !== 'QUOTA_BYTES' && name !== 'MAX_ITEMS') sync[name] = own[name]
    Object.defineProperty(sync, VIEWED, { value: true })
    define(storage, 'sync', sync)
  }

  // Now, not as it's first looked at: `browser.storage` is the same object, and nothing says when that's looked at.
  try {
    view(chrome?.storage)
  } catch (error) {
    console.error('Adding chrome.storage.sync failed', error)
  }
}
