// Modified by Chord contributors, 2026-10-22: byte-length framing and reassembly of split or joined messages (native-messaging-frames.ts). 2026-12-03: a host is its page's or service worker's, hears only from it, and is stopped with it. See CHORD-CHANGES.md in this package.
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { app, webFrameMain } from 'electron'
import debug from 'debug'
import type { ExtensionEvent } from '../../router'
import { readRegistryKey } from './winreg'
import { encodeNativeMessage, NativeMessageReader } from './native-messaging-frames'

const d = debug('electron-chrome-extensions:nativeMessaging')

interface NativeConfig {
  name: string
  description: string
  path: string
  type: 'stdio'
  allowed_origins: string[]
}

function isValidConfig(config: any): config is NativeConfig {
  return (
    typeof config === 'object' &&
    config !== null &&
    typeof config.name === 'string' &&
    typeof config.description === 'string' &&
    typeof config.path === 'string' &&
    config.type === 'stdio' &&
    Array.isArray(config.allowed_origins)
  )
}

async function getConfigSearchPaths(application: string) {
  const appJson = `${application}.json`
  let searchPaths: string[]
  switch (process.platform) {
    case 'darwin':
      searchPaths = [
        path.join('/Library/Google/Chrome/NativeMessagingHosts', appJson),
        // Also look under Chrome's directory since some apps only install their
        // config there
        path.join(
          os.homedir(),
          'Library',
          'Application Support',
          'Google/Chrome/NativeMessagingHosts',
          appJson,
        ),
        path.join(app.getPath('userData'), 'NativeMessagingHosts', appJson),
      ]
      break
    case 'linux':
      searchPaths = [
        path.join('/etc/opt/chrome/native-messaging-hosts/', appJson),
        path.join(os.homedir(), '.config/google-chrome/NativeMessagingHosts/', appJson),
        path.join(app.getPath('userData'), 'NativeMessagingHosts', appJson),
      ]
      break
    case 'win32': {
      searchPaths = (
        await Promise.allSettled([
          readRegistryKey('HKLM', `Software\\Google\\Chrome\\NativeMessagingHosts\\${application}`),
          readRegistryKey('HKCU', `Software\\Google\\Chrome\\NativeMessagingHosts\\${application}`),
        ])
      )
        .map((result) => (result.status === 'fulfilled' ? result.value : undefined))
        .filter(Boolean) as string[]
      break
    }
    default:
      throw new Error('Unsupported platform')
  }
  return searchPaths
}

async function readNativeMessagingHostConfig(
  application: string,
): Promise<NativeConfig | undefined> {
  const searchPaths = await getConfigSearchPaths(application)
  d('searching', searchPaths)
  for (const filePath of searchPaths) {
    try {
      const data = await fs.readFile(filePath)
      const config = JSON.parse(data.toString())
      if (isValidConfig(config)) {
        d('read config in %s', filePath, config)
        return config
      } else {
        d('%s contained invalid config', filePath, config)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        d('unable to read %s', filePath)
      } else {
        d('unknown error', error)
      }
      continue
    }
  }
}

/** As Chrome names them, and nothing that could be a path. */
const HOST_NAME = /^[a-z0-9_]+(\.[a-z0-9_]+)*$/
const CONNECTION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

const NATIVE_ERRORS = {
  notFound: 'Specified native messaging host not found.',
  forbidden: 'Access to the specified native messaging host is forbidden.',
  failed: 'Failed to start native messaging host.',
  exited: 'Native host has exited.',
  badMessage: 'Error when communicating with the native messaging host.',
}

/**
 * Chord: the page or service worker a host was opened by. Messages come from it alone and go to it alone, and it's told of
 * as gone once its document or worker is.
 */
interface Owner {
  listen(channel: string, callback: (message: unknown) => void): () => void
  send(channel: string, ...args: unknown[]): void
  /** Kept running while a host is open: an idle service worker is stopped, and an app's messages would end with it. */
  keep(): () => void
  onGone(callback: () => void): () => void
}

const attempt = (act: () => void) => {
  try {
    act()
  } catch (error) {
    d('its page or worker is gone: %s', error)
  }
}

const ownerOf = (event: ExtensionEvent, session: Electron.Session): Owner => {
  if (event.type === 'service-worker') {
    const worker = event.sender
    const { versionId } = worker
    return {
      listen(channel, callback) {
        const heard = (_event: unknown, message: unknown) => callback(message)
        worker.ipc.on(channel, heard)
        return () => attempt(() => void worker.ipc.off(channel, heard))
      },
      send: (channel, ...args) => attempt(() => !worker.isDestroyed() && worker.send(channel, ...args)),
      keep() {
        let task: { end(): void } | undefined
        attempt(() => (task = worker.startTask()))
        return () => attempt(() => task?.end())
      },
      onGone(callback) {
        const changed = (details: { versionId: number; runningStatus: string }) => {
          if (details.versionId === versionId && details.runningStatus === 'stopped') callback()
        }
        session.serviceWorkers.on('running-status-changed', changed as never)
        return () => void session.serviceWorkers.off('running-status-changed', changed as never)
      },
    }
  }

  const { sender: contents, frame } = event
  const { origin, frameTreeNodeId } = frame
  return {
    listen(channel, callback) {
      const heard = (_event: unknown, message: unknown) => callback(message)
      frame.ipc.on(channel, heard)
      return () => attempt(() => void frame.ipc.off(channel, heard))
    },
    send: (channel, ...args) =>
      attempt(() => {
        if (!frame.isDestroyed() && !frame.detached && frame.origin === origin) frame.send(channel, ...args)
      }),
    keep: () => () => undefined,
    onGone(callback) {
      // A new document in its frame, or in one it's inside.
      const navigated = (_e: unknown, _url: string, _code: number, _text: string, isMainFrame: boolean, processId: number, routingId: number) => {
        let same = isMainFrame
        try {
          same ||= frame.isDestroyed() || frame.detached
          same ||= webFrameMain.fromId(processId, routingId)?.frameTreeNodeId === frameTreeNodeId
        } catch {
          same = true
        }
        if (same) callback()
      }
      contents.on('did-frame-navigate', navigated)
      contents.once('destroyed', callback)
      contents.once('render-process-gone', callback)
      return () =>
        attempt(() => {
          contents.off('did-frame-navigate', navigated)
          contents.off('destroyed', callback)
          contents.off('render-process-gone', callback)
        })
    },
  }
}

/** One native host's process, from its launch to its end. `ended` is called once, whatever ends it. */
export class NativeMessagingHost {
  private process?: ReturnType<typeof spawn>
  private pending: unknown[] = []
  private over = false
  private reader = new NativeMessageReader()

  constructor(
    private extensionId: string,
    application: unknown,
    private received: (message: unknown) => void,
    private ended: (error?: string) => void,
  ) {
    this.launch(application).catch((error) => {
      d('launch failed: %s', error)
      this.end(NATIVE_ERRORS.failed)
    })
  }

  /** Stops it, and any launch still under way: nothing starts after. */
  end(error?: string) {
    if (this.over) return
    this.over = true
    this.pending = []
    this.process?.kill()
    this.process = undefined
    this.ended(error)
  }

  private async launch(application: unknown) {
    // Never over before whoever made it has it.
    await null
    if (this.over) return
    const config =
      typeof application === 'string' && HOST_NAME.test(application)
        ? await readNativeMessagingHostConfig(application)
        : undefined
    if (!config) return this.end(NATIVE_ERRORS.notFound)

    const extensionUrl = `chrome-extension://${this.extensionId}/`
    if (!config.allowed_origins?.includes(extensionUrl)) return this.end(NATIVE_ERRORS.forbidden)

    const isFile = await fs.stat(config.path).then(
      (stat) => stat.isFile(),
      () => false,
    )
    if (this.over) return
    if (!isFile) return this.end(NATIVE_ERRORS.notFound)

    d('launch: spawning %s for %s', config.path, this.extensionId)
    const host = spawn(config.path, [extensionUrl], { shell: false })
    this.process = host

    host.stdout!.on('data', this.receive)
    host.stderr!.on('data', (data) => {
      d('stderr: %s', data.toString())
    })
    // Written to as it goes: never an error of Chord's.
    host.stdin!.on('error', (error) => d('stdin: %s', error))
    host.on('error', (error) => {
      d('error: %s', error)
      this.end(NATIVE_ERRORS.failed)
    })
    host.on('exit', (code) => {
      d('exited %d', code)
      this.end(NATIVE_ERRORS.exited)
    })

    for (const message of this.pending.splice(0)) this.send(message)
  }

  send(message: unknown) {
    if (this.over) return
    if (!this.process) {
      this.pending.push(message)
      return
    }
    // Chord: the length is in bytes, not characters.
    try {
      this.process.stdin!.write(encodeNativeMessage(message))
    } catch (error) {
      d('send: not a message: %s', error)
      this.end(NATIVE_ERRORS.badMessage)
    }
  }

  // Chord: stdout chunks don't line up with messages; a reader reassembles them.
  private receive = (data: Buffer) => {
    if (this.over) return
    let messages: unknown[]
    try {
      messages = this.reader.push(data)
    } catch (error) {
      d('receive: bad message, disconnecting: %s', error)
      this.end(NATIVE_ERRORS.badMessage)
      return
    }
    for (const message of messages) {
      if (this.over) return
      this.received(message)
    }
  }
}

/**
 * Chord: a session's native hosts. Each is its extension's, and the page's or service worker's that opened it: it ends when
 * that goes, when its extension unloads, or when it's closed.
 */
export class NativeMessagingHosts {
  private hosts = new Map</* extensionId */ string, Map</* connectionId */ string, NativeMessagingHost>>()
  /** Those for one message each. */
  private once = new Map</* extensionId */ string, Set<NativeMessagingHost>>()

  constructor(private session: Electron.Session) {
    const sessionExtensions = session.extensions || session
    sessionExtensions.on('extension-unloaded', (_event, { id }) => {
      for (const host of [...(this.hosts.get(id)?.values() ?? []), ...(this.once.get(id) ?? [])]) host.end()
    })
  }

  /** All of it at once, with no `await`: the page's first message can be right behind. */
  connect(event: ExtensionEvent, connectionId: unknown, application: unknown) {
    const { id } = event.extension
    if (typeof connectionId !== 'string' || !CONNECTION_ID.test(connectionId)) throw new Error('Invalid connection')
    const own = this.hosts.get(id) ?? new Map<string, NativeMessagingHost>()
    if (own.has(connectionId)) throw new Error('Invalid connection')

    const owner = ownerOf(event, this.session)
    const channel = `crx-native-msg-${connectionId}`
    const off: (() => void)[] = []
    const host = new NativeMessagingHost(
      id,
      application,
      (message) => owner.send(channel, message),
      (error) => {
        for (const undo of off) undo()
        own.delete(connectionId)
        if (own.size === 0) this.hosts.delete(id)
        owner.send(`${channel}-disconnect`, error)
      },
    )
    own.set(connectionId, host)
    this.hosts.set(id, own)
    off.push(
      owner.listen(channel, (message) => host.send(message)),
      owner.keep(),
      owner.onGone(() => host.end()),
    )
  }

  /** One of the extension's own: another's, or one that's gone, is none. */
  disconnect(extensionId: string, connectionId: unknown) {
    if (typeof connectionId === 'string') this.hosts.get(extensionId)?.get(connectionId)?.end()
  }

  /** One message to a host of its own, and its first answer. */
  sendOnce(event: ExtensionEvent, application: unknown, message: unknown): Promise<unknown> {
    const { id } = event.extension
    const owner = ownerOf(event, this.session)
    const own = this.once.get(id) ?? new Set<NativeMessagingHost>()
    this.once.set(id, own)
    return new Promise((resolve, reject) => {
      const off: (() => void)[] = []
      const host: NativeMessagingHost = new NativeMessagingHost(
        id,
        application,
        (answer) => {
          resolve(answer)
          host.end()
        },
        (error) => {
          for (const undo of off) undo()
          own.delete(host)
          if (own.size === 0) this.once.delete(id)
          // Nothing, if it was answered.
          reject(new Error(error ?? NATIVE_ERRORS.exited))
        },
      )
      own.add(host)
      off.push(
        owner.keep(),
        owner.onGone(() => host.end()),
      )
      host.send(message)
    })
  }
}
