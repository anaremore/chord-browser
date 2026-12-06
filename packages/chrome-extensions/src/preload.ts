// Modified by Chord contributors, 2026-10-22: no debug logging into web pages' consoles, and no printIsolatedWorlds debug global. 2026-12-03: only an extension's own pages and service worker, and content scripts' worlds, get the APIs. 2026-12-05: its blob: and filesystem: documents too, and content scripts' worlds only in the frames they were before (#922). See CHORD-CHANGES.md in this package.
import { contextBridge, ipcRenderer, webFrame } from 'electron'
import { contentScriptsHere } from './frame-gate'
import { injectIntoContentScripts, injectIntoExtension } from './renderer'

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
  injectIntoExtension(extensionIdOf(globalThis.origin)!)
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
