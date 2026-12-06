// Modified by Chord contributors, 2026-10-22: no debug logging into web pages' consoles, and no printIsolatedWorlds debug global. 2026-12-03: only an extension's own pages and service worker, and content scripts' worlds, get the APIs. 2026-12-05: its blob: and filesystem: documents too, and content scripts' worlds only in the frames they were before (#922). 2026-12-06: a frame's blank page on its way to the extension's document is a load its page doesn't hear (#941). See CHORD-CHANGES.md in this package.
import { contextBridge, ipcRenderer, webFrame } from 'electron'
import { contentScriptsHere } from './frame-gate'
import { injectIntoContentScripts, injectIntoExtension } from './renderer'

/**
 * Chord: a frame of this document sent to another of the extension's documents shows a blank page of its own first (Chord's
 * main, extensions/fresh-frames.ts, has the same address). Its load is stopped here, in this world, before any of the page's
 * listeners hear it: this one is added before the page's first script runs. The page hears its frame's own document's load.
 */
const FRESH_FRAME = 'about:blank?chord-fresh-frame'
function hideFreshFrameLoads() {
  // On the document: a load never reaches the window on its way to a frame's element.
  document.addEventListener(
    'load',
    (event) => {
      const frame = event.target as HTMLIFrameElement | null
      if (!frame || (frame.localName !== 'iframe' && frame.localName !== 'frame')) return
      let at: string | undefined
      try {
        at = frame.contentWindow?.location.href
      } catch {
        return // Another origin's: not one of these.
      }
      if (at === FRESH_FRAME) event.stopImmediatePropagation()
    },
    true,
  )
}

/** In the page's own world: `chrome` an empty object, kept so; or, if Electron's can't be replaced, without the calls that reach a tab. */
function noApisHere() {
  const empty = Object.freeze({})
  try {
    Object.defineProperty(globalThis, 'chrome', { get: () => empty, set: () => undefined, enumerable: true, configurable: false })
    return
  } catch {
    // Electron's own can't be replaced: what of it reaches a tab goes.
  }
  const native = (globalThis as any).chrome
  for (const name of ['scripting', 'tabs', 'userScripts']) {
    try {
      Object.defineProperty(native, name, { get: () => undefined, enumerable: false, configurable: false })
    } catch {
      // As it is.
    }
  }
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
  // By the document's own origin: its page, and one at a blob: or filesystem: address it made, which Electron gives the
  // extension's APIs too (#921 r4). A sandboxed page's origin is opaque, and it gets nothing here: it goes on to the
  // content scripts' branch below, which gives only isolated worlds anything (#921 r5). A blank document of its (about:)
  // has its origin and none of its APIs, from Electron or from here; and its own document never takes a frame's blank first
  // window, so this runs for that too (Chord's extensions/fresh-frames.ts).
  hideFreshFrameLoads()
  injectIntoExtension(extensionIdOf(globalThis.origin)!)
} else if (/^(?:blob:|filesystem:)?chrome-extension:\/\/[a-p]{32}\//.test(location.href)) {
  // Chord (#941): a document at one of an extension's addresses whose origin is opaque (a frame sandboxed by its attribute,
  // a window such a frame opened, or a sandbox page of its manifest) has no extension APIs, as in Chrome: whatever Electron
  // put there, its `chrome` is an empty object that stays so.
  ;(contextBridge as any).executeInMainWorld({ func: noApisHere })
} else if (webFrame && 'getIsolatedWorlds' in webFrame && contentScriptsHere(globalThis as any, (channel) => ipcRenderer.sendSync(channel))) {
  // Scan for extensions isolated worlds and inject into them
  // Requires Electron 41+ (TBD)
  const injectIntoExtensionIsolatedWorld = (worldId: number) => {
    const EXTENSION_WORLD_START = 1 << 20
    const EXTENSION_WORLD_END = 1 << 29
    if (worldId < EXTENSION_WORLD_START || worldId >= EXTENSION_WORLD_END) {
      return
    }
    injectIntoContentScripts(worldId)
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
