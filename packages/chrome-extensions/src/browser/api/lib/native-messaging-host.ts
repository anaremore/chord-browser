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
      // Chord: the one asked for, by its own name too; and its app's whole path, but on Windows, where it can be from here.
      if (isValidConfig(config) && config.name === application) {
        if (process.platform === 'win32') config.path = path.resolve(path.dirname(filePath), config.path)
        else if (!path.isAbsolute(config.path)) continue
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

/** The most that waits for a host that doesn't read (Chrome's own largest message to one). */
const MAX_WAITING_BYTES = 64 * 1024 * 1024
/** After a host has exited, how long what it wrote is waited for: a process it started can hold its output open. */
const LAST_OUTPUT_MS = 500
/** A host whose input is closed, how long before it's made to stop. */
const GRACE_MS = 2000

/**
 * Chord: the page or service worker a host was opened by. Messages come from it alone and go to it alone, and the host ends
 * once it's gone.
 */
interface Owner {
  listen(channel: string, callback: (message: unknown) => void): () => void
  /** False once it's gone: nothing was sent. */
  send(channel: string, ...args: unknown[]): boolean
  /** Kept running while a host is open: an idle service worker is stopped, and an app's messages would end with it. */
  keep(): () => void
  isThere(): boolean
  /** Its tab, for a page; its version, for a service worker. */
  contents?: Electron.WebContents
  versionId?: number
  frameTreeNodeId?: number
}

/** Runs it, for one whose page or worker can have gone: false if it threw. */
const attempt = (act: () => void) => {
  try {
    act()
    return true
  } catch (error) {
    d('its page or worker is gone: %s', error)
    return false
  }
}

const ownerOf = (event: ExtensionEvent): Owner => {
  const listenOn = (ipc: { on(c: string, f: any): unknown; off(c: string, f: any): unknown }, channel: string, callback: (message: unknown) => void) => {
    const heard = (_event: unknown, message: unknown) => callback(message)
    ipc.on(channel, heard)
    return () => void attempt(() => void ipc.off(channel, heard))
  }

  if (event.type === 'service-worker') {
    const worker = event.sender
    const isThere = () => attempt(() => void worker.scope) && !worker.isDestroyed()
    return {
      versionId: worker.versionId,
      isThere,
      listen: (channel, callback) => listenOn(worker.ipc, channel, callback),
      send: (channel, ...args) => isThere() && attempt(() => worker.send(channel, ...args)),
      keep() {
        let task: { end(): void } | undefined
        attempt(() => void (task = worker.startTask()))
        return () => void attempt(() => task?.end())
      },
    }
  }

  const { sender: contents, frame } = event
  const { origin, frameTreeNodeId } = frame
  const isThere = () => {
    try {
      return !frame.isDestroyed() && !frame.detached && frame.origin === origin
    } catch {
      return false
    }
  }
  return {
    contents,
    frameTreeNodeId,
    isThere,
    listen: (channel, callback) => listenOn(frame.ipc, channel, callback),
    send: (channel, ...args) => isThere() && attempt(() => frame.send(channel, ...args)),
    keep: () => () => undefined,
  }
}

/** Every host's process that's there. Those left as Chord quits are told to stop: a timer would never fire by then. */
const running = new Set<ReturnType<typeof spawn>>()
const track = (host: ReturnType<typeof spawn>) => {
  if (running.size === 0) app.on('quit', stopAll)
  running.add(host)
  const gone = () => {
    running.delete(host)
    if (running.size === 0) app.off('quit', stopAll)
  }
  host.once('exit', gone)
  // One that never started has no exit.
  host.once('error', () => host.pid === undefined && gone())
}
const stopAll = () => {
  for (const host of running) host.kill()
}

/** One native host's process, from its launch to its end. `ended` is called once, whatever ends it. */
export class NativeMessagingHost {
  private process?: ReturnType<typeof spawn>
  /** What's waiting for it to start. */
  private pending: Buffer[] = []
  private pendingBytes = 0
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

  /**
   * Stops it, and any launch still under way: nothing starts after. Its input is closed, which is how a host hears that it's
   * over, after what was last said to it; one still there after that is made to stop. As Chrome does.
   */
  end(error?: string) {
    if (this.over) return
    this.over = true
    this.pending = []
    const host = this.process
    this.process = undefined
    if (host && host.exitCode === null && host.signalCode === null) {
      host.stdin?.end()
      const made = setTimeout(() => host.kill('SIGKILL'), GRACE_MS)
      host.once('exit', () => clearTimeout(made))
    }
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
    // First: one that can't be started says so here, and may have no input or output at all.
    host.on('error', (error) => {
      d('error: %s', error)
      this.end(NATIVE_ERRORS.failed)
    })
    track(host)

    host.stdout?.on('data', this.receive)
    host.stderr?.on('data', (data) => {
      d('stderr: %s', data.toString())
    })
    // Written to as it goes: never an error of Chord's.
    host.stdin?.on('error', (error) => d('stdin: %s', error))
    // Over once its output is: an answer it wrote as it exited can come after the exit.
    host.on('close', () => this.end(NATIVE_ERRORS.exited))
    host.on('exit', (code) => {
      d('exited %d', code)
      setTimeout(() => this.end(NATIVE_ERRORS.exited), LAST_OUTPUT_MS)
    })

    for (const frame of this.pending.splice(0)) this.write(frame)
    this.pendingBytes = 0
  }

  send(message: unknown) {
    if (this.over) return
    let frame: Buffer
    try {
      // Chord: the length is in bytes, not characters.
      frame = encodeNativeMessage(message)
    } catch (error) {
      d('send: not a message: %s', error)
      return this.end(NATIVE_ERRORS.badMessage)
    }
    this.write(frame)
  }

  private write(frame: Buffer) {
    if (this.over) return
    const waiting = this.process ? (this.process.stdin?.writableLength ?? 0) : this.pendingBytes
    if (waiting + frame.length > MAX_WAITING_BYTES) return this.end(NATIVE_ERRORS.badMessage)
    if (this.process) {
      this.process.stdin?.write(frame)
    } else {
      this.pending.push(frame)
      this.pendingBytes += frame.length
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

interface Open {
  extensionId: string
  /** None for a host of one message. */
  connectionId?: string
  owner: Owner
  host: NativeMessagingHost
}

/**
 * Chord: a session's native hosts. Each is its extension's, and the page's or service worker's that opened it: it ends when
 * that goes, when its extension unloads, or when it's closed. One listener watches for all of them.
 */
export class NativeMessagingHosts {
  private open = new Set<Open>()
  private watched = new WeakSet<Electron.WebContents>()

  constructor(session: Electron.Session) {
    const sessionExtensions = session.extensions || session
    sessionExtensions.on('extension-unloaded', (_event, { id }) => this.endWhere((o) => o.extensionId === id))
    session.serviceWorkers.on('running-status-changed', ({ versionId, runningStatus }) => {
      if (runningStatus === 'stopped') this.endWhere((o) => o.owner.versionId === versionId)
    })
  }

  private endWhere(which: (open: Open) => boolean) {
    for (const open of [...this.open].filter(which)) open.host.end()
  }

  has(extensionId: string) {
    return [...this.open].some((o) => o.extensionId === extensionId)
  }

  /** A page's tab, watched once for all its hosts: a new document in a host's frame or in one it's inside, or the tab's end. */
  private watch(contents: Electron.WebContents) {
    if (this.watched.has(contents)) return
    this.watched.add(contents)
    const all = () => this.endWhere((o) => o.owner.contents === contents)
    contents.on('did-frame-navigate', (_e, _url, _code, _text, isMainFrame, processId, routingId) => {
      let navigated: number | undefined
      attempt(() => void (navigated = webFrameMain.fromId(processId, routingId)?.frameTreeNodeId))
      this.endWhere(({ owner }) => owner.contents === contents && (isMainFrame || !owner.isThere() || owner.frameTreeNodeId === navigated))
    })
    contents.on('render-process-gone', all)
    contents.once('destroyed', all)
  }

  private start(
    event: ExtensionEvent,
    application: unknown,
    connectionId: string | undefined,
    received: (message: unknown, open: Open) => void,
    ended: (error: string | undefined, owner: Owner) => void,
  ): Open {
    const owner = ownerOf(event)
    const done = owner.keep()
    const open: Open = {
      extensionId: event.extension.id,
      connectionId,
      owner,
      host: new NativeMessagingHost(
        event.extension.id,
        application,
        (message) => received(message, open),
        (error) => {
          this.open.delete(open)
          done()
          ended(error, owner)
        },
      ),
    }
    this.open.add(open)
    if (owner.contents) this.watch(owner.contents)
    return open
  }

  private find(extensionId: string, connectionId: unknown) {
    return [...this.open].find((o) => o.extensionId === extensionId && o.connectionId !== undefined && o.connectionId === connectionId)
  }

  /** All of it at once, with no `await`: the page's first message can be right behind. */
  connect(event: ExtensionEvent, connectionId: unknown, application: unknown) {
    if (typeof connectionId !== 'string' || !CONNECTION_ID.test(connectionId) || this.find(event.extension.id, connectionId)) {
      throw new Error('Invalid connection')
    }
    const channel = `crx-native-msg-${connectionId}`
    let off = () => undefined as void
    const { owner, host } = this.start(
      event,
      application,
      connectionId,
      // Its page found gone as it's told something: so is the host.
      (message, open) => {
        if (!open.owner.send(channel, message)) open.host.end()
      },
      (error, to) => {
        off()
        to.send(`${channel}-disconnect`, error)
      },
    )
    off = owner.listen(channel, (message) => host.send(message))
  }

  /** One of the extension's own: another's, or one that's gone, is none. */
  disconnect(extensionId: string, connectionId: unknown) {
    this.find(extensionId, connectionId)?.host.end()
  }

  /** One message to a host of its own, and its first answer. */
  sendOnce(event: ExtensionEvent, application: unknown, message: unknown): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const { host } = this.start(
        event,
        application,
        undefined,
        (answer, open) => {
          resolve(answer)
          open.host.end()
        },
        // Nothing, if it was answered.
        (error) => reject(new Error(error ?? NATIVE_ERRORS.exited)),
      )
      host.send(message)
    })
  }
}
