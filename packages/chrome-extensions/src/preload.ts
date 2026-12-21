// Modified by Chord contributors, 2026-10-22: no debug logging into web pages' consoles, and no printIsolatedWorlds debug global. 2026-12-03: only an extension's own pages and service worker, and content scripts' worlds, get the APIs. 2026-12-05: its blob: and filesystem: documents too, and content scripts' worlds only in the frames they were before (#922). 2026-12-06: a frame's blank page on its way to the extension's document is a load its page doesn't hear, and the document's load waits for such frames (#941). 2026-12-21: a frame's content scripts get `storage.sync` as a view of `local` (#1017). See CHORD-CHANGES.md in this package.
import { contextBridge, ipcRenderer, webFrame } from 'electron'
import { contentScriptsHere } from './frame-gate'
import { injectIntoContentScripts, injectIntoExtension, injectSyncViewIntoContentScripts } from './renderer'

/**
 * Chord: a frame of this document sent to another of the extension's documents shows a blank page of its own first (Chord's
 * main, extensions/fresh-frames.ts, has the same address and event names). Its load is stopped here, in this world, before
 * any of the page's listeners hear it: this one is added before the page's first script runs. The page hears its frame's
 * own document's load.
 */
const FRESH_FRAME = 'about:blank?chord-fresh-frame'
/** Main, from the frame, as it holds it (its next load is its blank page's), or when it stays where it is. */
const HELD_EVENT = 'chord-frame-held'
const STAYS_EVENT = 'chord-frame-stays'
const FRAME_NAMES = ['iframe', 'frame', 'object', 'embed']
/** Frames main said stay where they are: this document's load doesn't wait for them. */
const stayed = new WeakSet<Element>()
/** Frames main said it holds: in an open shadow root too, where the document's windows don't list them. */
const heldFrames = new Set<Element>()
/** The frame's element an event from it came from: itself, in an open shadow root too. */
const frameOf = (event: Event): Element | undefined => {
  const el = event.composedPath()[0] as Element | undefined
  return el && FRAME_NAMES.includes(el.localName) ? el : undefined
}
function hideFreshFrameLoads() {
  // Embeds main holds: an embed's window can't be read from here, so its next load is its blank page's.
  const held = new WeakSet<Element>()
  const roots = new WeakSet<object>()
  const hide = (event: Event) => {
    const frame = event.target as HTMLIFrameElement | null
    if (!frame || !FRAME_NAMES.includes(frame.localName)) return
    if (!('contentWindow' in frame)) {
      if (held.delete(frame)) event.stopImmediatePropagation()
      return
    }
    let at: string | undefined
    try {
      at = frame.contentWindow?.location.href
    } catch {
      return // Another origin's: not one of these.
    }
    if (at === FRESH_FRAME || at?.startsWith(`${FRESH_FRAME}#`)) event.stopImmediatePropagation()
  }
  // On the document: a load never reaches the window on its way to a frame's element.
  document.addEventListener('load', hide, true)
  // A held one in a shadow root: its load is heard there, so it's stopped there too.
  document.addEventListener(
    HELD_EVENT,
    (event) => {
      const el = frameOf(event)
      if (!el) return
      held.add(el)
      heldFrames.add(el)
      // Held after all (an earlier navigation of it was refused): waited for again.
      stayed.delete(el)
      for (const f of heldFrames) if (!f.isConnected) heldFrames.delete(f)
      const root = el.getRootNode()
      if (root === document || roots.has(root)) return
      roots.add(root)
      root.addEventListener('load', hide, true)
    },
    true,
  )
  document.addEventListener(
    STAYS_EVENT,
    (event) => {
      const el = frameOf(event)
      if (el) (held.delete(el), stayed.add(el))
    },
    true,
  )
}

/** How long a document's load waits at most for its frames on their way. */
const LOAD_WAITS_MS = 10_000

/**
 * Chord: this document's load waits for its frames on their way to the extension's own documents (held by Chord's main,
 * as above), as it would without that: its load, as it comes, is stopped before the page's listeners hear it, and
 * dispatched again once those frames' documents have loaded, theirs dispatched again too if their own frames held them (or
 * they're gone, or main said they stay, or LOAD_WAITS_MS on). Added before the page's first script. The load dispatched
 * again is the window's own (its target the window; the browser's is the document).
 */
function loadWaitsForFrames(extensionOrigin: string) {
  const blank = (d: Document) => /^about:blank(?:[?#]|$)/.test(d.URL)
  const documentOf = (w: Window): Document | undefined => {
    try {
      return w.document
    } catch {
      return undefined // Another origin's: not one of these.
    }
  }
  /** Whether `el` is sent to one of the extension's documents, and can be sent on (main runs its blank page's step there). */
  const addressed = (el: Element): boolean => {
    const f = el as HTMLIFrameElement
    if (f.hasAttribute('srcdoc') || (f.sandbox?.length && !f.sandbox.contains('allow-scripts'))) return false
    const address = el.localName === 'object' ? (el as HTMLObjectElement).data : f.src
    return /^(?:blob:|filesystem:)?(chrome-extension:\/\/[a-p]{32})(?=[/?#]|$)/i.exec(address ?? '')?.[1]?.toLowerCase() === extensionOrigin
  }
  type Frame = { el: Element; w: Window }
  /**
   * `win`'s frames still blank on their way to one of the extension's documents: by its windows (embeds' too), and, in this
   * document, those main said it holds (in an open shadow root too).
   */
  const onTheirWay = (win: Window): Frame[] => {
    const all: Frame[] = []
    let n = 0
    try {
      n = win.length
    } catch {
      return all
    }
    for (let i = 0; i < n; i++) {
      try {
        const w = win[i] as Window
        const el = w.frameElement
        if (el) all.push({ el, w })
      } catch {
        // Another origin's.
      }
    }
    if (win === window)
      for (const el of heldFrames) {
        const w = (el as HTMLIFrameElement).contentWindow
        if (w && el.isConnected && !all.some((f) => f.el === el)) all.push({ el, w })
      }
    return all.filter(({ el, w }) => {
      const d = documentOf(w)
      return !!d && blank(d) && !stayed.has(el) && addressed(el)
    })
  }
  window.addEventListener(
    'load',
    (event) => {
      if (!event.isTrusted) return
      const waiting = onTheirWay(window)
      if (!waiting.length) return
      event.stopImmediatePropagation()
      const done = new WeakSet<Element>()
      let over = false
      const again = () => {
        if (over) return
        over = true
        gone.disconnect()
        clearTimeout(cap)
        window.dispatchEvent(new Event('load'))
      }
      const check = () => {
        if (over || !waiting.every((f) => done.has(f.el) || stayed.has(f.el) || !f.el.isConnected || !addressed(f.el))) return
        // Any sent on since (by its load's listeners, say): waited for too.
        const more = onTheirWay(window).filter((f) => !waiting.some((g) => g.el === f.el))
        if (!more.length) return again()
        for (const f of more) follow(f)
      }
      const follow = (f: Frame) => {
        waiting.push(f)
        // Its own document's load (the blank page's never reaches its element: stopped above). If that document's load
        // waits for frames of its own, it's done once that's dispatched again there.
        f.el.addEventListener('load', () => {
          const d = documentOf(f.w)
          if (!d || !blank(d)) {
            if (d && onTheirWay(f.w).length) f.w.addEventListener('load', (e) => void (!e.isTrusted && (done.add(f.el), check())))
            else done.add(f.el)
          }
          check()
        })
      }
      for (const f of waiting.splice(0)) follow(f)
      const gone = new MutationObserver(check)
      gone.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'data'] })
      document.addEventListener(STAYS_EVENT, () => queueMicrotask(check), true)
      const cap = setTimeout(again, LOAD_WAITS_MS)
    },
    true,
  )
}

/** In the page's own world: `chrome` an empty object, kept so; or, if Electron's can't be replaced, with every property of it undefined. */
function noApisHere() {
  const empty = Object.freeze({})
  try {
    Object.defineProperty(globalThis, 'chrome', { get: () => empty, set: () => undefined, enumerable: true, configurable: false })
    return
  } catch {
    // Electron's own can't be replaced: every API on it goes.
  }
  const native = (globalThis as any).chrome
  if (!native || typeof native !== 'object') return
  for (const name of new Set([...Object.getOwnPropertyNames(native), 'runtime', 'scripting', 'tabs', 'userScripts'])) {
    try {
      Object.defineProperty(native, name, { get: () => undefined, enumerable: false, configurable: false })
    } catch {
      try {
        Object.defineProperty(native, name, { value: undefined, writable: false })
      } catch {
        // As it is.
      }
    }
  }
}

/**
 * Self-contained main-world killer for a non-web-accessible extension subframe that committed while a blank page was leaving
 * (#947): strips `chrome`, stops HTML parsing before any `<script>` runs, and replaces the document with `about:blank`.
 */
function stopDisallowedFrame() {
  const empty = Object.freeze({})
  try {
    Object.defineProperty(globalThis, 'chrome', { get: () => empty, set: () => undefined, enumerable: true, configurable: false })
  } catch {
    const native = (globalThis as any).chrome
    if (native && typeof native === 'object') {
      for (const name of new Set([...Object.getOwnPropertyNames(native), 'runtime', 'scripting', 'tabs', 'userScripts'])) {
        try {
          Object.defineProperty(native, name, { get: () => undefined, enumerable: false, configurable: false })
        } catch {
          try {
            Object.defineProperty(native, name, { value: undefined, writable: false })
          } catch {
            // As it is.
          }
        }
      }
    }
  }
  try {
    globalThis.stop?.()
  } catch {
    // As it is.
  }
  const blank = () => {
    try {
      globalThis.location?.replace('about:blank')
    } catch {
      // As it is.
    }
  }
  blank()
  globalThis.setTimeout?.(blank, 0)
}

/** An extension's ID, from an origin that is its own. A sandboxed page of its has an opaque one. */
const extensionIdOf = (origin: unknown) =>
  typeof origin === 'string' ? /^chrome-extension:\/\/([a-p]{32})$/.exec(origin)?.[1] : undefined

if (process.type === 'service-worker') {
  // Every service worker in the session comes through here, websites' too.
  const origin: unknown = (contextBridge as any).executeInMainWorld({ func: () => globalThis.location.origin })
  const extensionId = extensionIdOf(origin)
  if (extensionId) injectIntoExtension(extensionId)
} else if (/^(chrome-extension|blob|filesystem):$/.test(location.protocol) && extensionIdOf(globalThis.origin)) {
  // Chord (#947): a non-web-accessible document started by a site while a blank page was leaving couldn't be stopped in
  // `will-frame-navigate`; main marks it disallowed so at document start it gets no APIs, stops parsing and goes blank.
  const disallowedSubframe = Boolean(globalThis.top && (globalThis.top as unknown) !== globalThis && ipcRenderer.sendSync('crx-frame-allowed') === false)
  if (disallowedSubframe) {
    ;(contextBridge as any).executeInMainWorld({ func: stopDisallowedFrame })
  } else {
    // By the document's own origin: its page, and one at a blob: or filesystem: address it made, which Electron gives the
    // extension's APIs too (#921 r4). A sandboxed page's origin is opaque, and it gets nothing here: it goes on to the
    // content scripts' branch below, which gives only isolated worlds anything (#921 r5). A blank document of its (about:)
    // has its origin and none of its APIs, from Electron or from here; and its own document never takes a frame's blank first
    // window, so this runs for that too (Chord's extensions/fresh-frames.ts).
    hideFreshFrameLoads()
    loadWaitsForFrames(String(globalThis.origin).toLowerCase())
    injectIntoExtension(extensionIdOf(globalThis.origin)!)
  }
} else if (/^(?:blob:|filesystem:)?chrome-extension:\/\/[a-p]{32}\//.test(location.href)) {
  // Chord (#941, #947): a document at one of an extension's addresses whose origin is opaque (a frame sandboxed by its attribute,
  // or a sandbox page of its manifest) has no extension APIs, as in Chrome: whatever Electron put there, its `chrome` is an
  // empty object that stays so; if main marked this subframe disallowed while leaving, stop parsing and replace with blank.
  const disallowedSubframe = Boolean(globalThis.top && (globalThis.top as unknown) !== globalThis && ipcRenderer.sendSync('crx-frame-allowed') === false)
  ;(contextBridge as any).executeInMainWorld({ func: disallowedSubframe ? stopDisallowedFrame : noApisHere })
} else if (webFrame && 'getIsolatedWorlds' in webFrame) {
  // Chord (#922): the APIs in a tab's top frame, and in an agent's tab's frames. In a frame of yours, `storage.sync` alone (#1017).
  const inject = contentScriptsHere(globalThis as any, (channel) => ipcRenderer.sendSync(channel)) ? injectIntoContentScripts : injectSyncViewIntoContentScripts
  // Scan for extensions isolated worlds and inject into them
  // Requires Electron 41+ (TBD)
  const injectIntoExtensionIsolatedWorld = (worldId: number) => {
    const EXTENSION_WORLD_START = 1 << 20
    const EXTENSION_WORLD_END = 1 << 29
    if (worldId < EXTENSION_WORLD_START || worldId >= EXTENSION_WORLD_END) {
      return
    }
    inject(worldId)
  }

  // @ts-ignore - APIs may not be available yet
  for (const worldId of webFrame.getIsolatedWorlds()) {
    injectIntoExtensionIsolatedWorld(worldId)
  }

  // Inject into new isolated worlds as they are created (before the script is executed)
  // @ts-ignore - APIs may not be available yet
  webFrame.on('isolated-world-created', (worldId) => {
    injectIntoExtensionIsolatedWorld(worldId)
  })
}
