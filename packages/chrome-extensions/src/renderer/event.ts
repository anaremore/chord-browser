// Modified by Chord contributors, 2026-12-03: callbacks kept by extension, and an event's extension checked. See CHORD-CHANGES.md in this package.
import { ipcRenderer } from 'electron'

const formatIpcName = (name: string) => `crx-${name}`

type Callback = (...args: any[]) => void

/**
 * Chord: each event's callbacks, by extension. Two extensions' content scripts in one page share this preload and the
 * event's channel, and each hears only its own: main says whose each event is, first.
 */
const listenerMap = new Map</* event */ string, Map</* extensionId */ string, Map</* key */ number, Callback>>>()
let lastKey = 0

const onEvent = (name: string) => (_event: Electron.IpcRendererEvent, extensionId: string, ...args: any[]) => {
  for (const callback of [...(listenerMap.get(name)?.get(extensionId)?.values() ?? [])]) {
    if (process.env.NODE_ENV === 'development') {
      console.log(name, '(result)', ...args)
    }
    callback(...args)
  }
}

/**
 * Chord: the answer is what it's removed by. A function that comes over Electron's bridge is a new one each time, so none could be found again by itself:
 * each page or worker keeps its own callbacks' keys.
 */
export const addExtensionListener = (extensionId: string, name: string, callback: Callback) => {
  let extensions = listenerMap.get(name)
  if (!extensions) {
    extensions = new Map()
    listenerMap.set(name, extensions)
    ipcRenderer.on(formatIpcName(name), onEvent(name))
  }

  const callbacks = extensions.get(extensionId) ?? new Map<number, Callback>()
  extensions.set(extensionId, callbacks)
  const key = ++lastKey
  callbacks.set(key, callback)

  // TODO: should these IPCs be batched in a microtask?
  if (callbacks.size === 1) ipcRenderer.send('crx-add-listener', extensionId, name)
  return key
}

export const removeExtensionListener = (extensionId: string, name: string, key: number) => {
  const callbacks = listenerMap.get(name)?.get(extensionId)
  if (!callbacks?.delete(key)) return
  if (callbacks.size === 0) ipcRenderer.send('crx-remove-listener', extensionId, name)
}

/** Chord (#732): main hears once more what's listened for here, and passes over what it knows. */
export const tellExtensionListeners = (extensionId: string) => {
  for (const [name, extensions] of listenerMap) if (extensions.get(extensionId)?.size) ipcRenderer.send('crx-add-listener', extensionId, name)
}
