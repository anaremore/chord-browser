import { ExtensionContext } from '../context'
import { ExtensionEvent } from '../router'
import { registerStorageAreaHandlers } from './lib/storage-area'
import { SessionStorageArea } from './lib/storage-area/session'

/**
 * Main-process implementation of chrome.storage.session and chrome.storage.local.
 *
 * Both storage areas are backed by the main process so that:
 * - Data is shared between all extension contexts (background, content scripts, popup)
 * - onChanged events are reliably broadcast to all contexts including MV3 service workers
 *
 * chrome.storage.session: in-memory, cleared when the extension is unloaded or the browser quits
 * chrome.storage.local: persisted to disk as JSON, survives browser restarts
 */
export class StorageAPI {
  private sessionAreas = new Map<string, SessionStorageArea>()
  /** Chord: extensions that have opened storage.session to their content scripts, until they unload. Closed until then. */
  private openToContent = new Set<string>()

  constructor(private ctx: ExtensionContext) {
    registerStorageAreaHandlers('session', this.ctx.router, this.getSessionArea, {
      isOpen: (extensionId) => this.openToContent.has(extensionId),
      set: ({ extension }, options) => {
        const level = (options as { accessLevel?: unknown } | null | undefined)?.accessLevel
        if (level === 'TRUSTED_AND_UNTRUSTED_CONTEXTS') this.openToContent.add(extension.id)
        else if (level === 'TRUSTED_CONTEXTS') this.openToContent.delete(extension.id)
        else throw new Error('Invalid access level')
      },
    })

    const sessionExtensions = ctx.session.extensions || ctx.session
    sessionExtensions.on('extension-unloaded', (_event, extension) => {
      this.openToContent.delete(extension.id)
      const sessionArea = this.sessionAreas.get(extension.id)
      if (sessionArea) {
        // Chord: what it changed last isn't said to its next load.
        sessionArea.removeAllListeners()
        sessionArea.resetCache()
        this.sessionAreas.delete(extension.id)
      }
    })
  }

  private getSessionArea = ({ extension }: ExtensionEvent) => {
    let area = this.sessionAreas.get(extension.id)
    if (!area) {
      area = new SessionStorageArea()
      this.sessionAreas.set(extension.id, area)
    }
    return area
  }
}
