// Modified by Chord contributors, 2026-12-03: callbacks kept by extension, and an event's extension checked. See CHORD-CHANGES.md in this package.
import { ipcRenderer } from 'electron'

const formatIpcName = (name: string) => `crx-${name}`

type Callback = (...args: any[]) => void

/**
 * Chord: each event's callbacks, by extension. Two extensions' content scripts in one page share this preload and the
 * event's channel, and each hears only its own: main says whose each event is, first.
 */
const listenerMap = new Map</* event */ string, Map</* extensionId */ string, Set<Callback>>>()

const onEvent = (name: string) => (_event: Electron.IpcRendererEvent, extensionId: string, ...args: any[]) => {
  for (const callback of [...(listenerMap.get(name)?.get(extensionId) ?? [])]) {
    if (process.env.NODE_ENV === 'development') {
      console.log(name, '(result)', ...args)
    }
    callback(...args)
  }
}

export const addExtensionListener = (extensionId: string, name: string, callback: Callback) => {
  let extensions = listenerMap.get(name)
  if (!extensions) {
    extensions = new Map()
    listenerMap.set(name, extensions)
    ipcRenderer.on(formatIpcName(name), onEvent(name))
  }

  const callbacks = extensions.get(extensionId) ?? new Set()
  extensions.set(extensionId, callbacks)
  if (callbacks.has(callback)) return
  callbacks.add(callback)

  // TODO: should these IPCs be batched in a microtask?
  if (callbacks.size === 1) ipcRenderer.send('crx-add-listener', extensionId, name)
}

export const removeExtensionListener = (extensionId: string, name: string, callback: Callback) => {
  const callbacks = listenerMap.get(name)?.get(extensionId)
  if (!callbacks?.delete(callback)) return
  if (callbacks.size === 0) ipcRenderer.send('crx-remove-listener', extensionId, name)
}
