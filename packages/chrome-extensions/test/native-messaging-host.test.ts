// Chord: a native host is its extension's, and the page's or service worker's that opened it (NativeMessagingHosts). The
// process and the file system are stood in for.
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { encodeNativeMessage, NativeMessageReader } from '../src/browser/api/lib/native-messaging-frames'

const A = 'a'.repeat(32)
const B = 'b'.repeat(32)
const ONE = '11111111-1111-4111-8111-111111111111'
const TWO = '22222222-2222-4222-8222-222222222222'

type Proc = EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; stdin: EventEmitter & { write(b: Buffer): void; end: ReturnType<typeof vi.fn>; writableLength: number }; exitCode: number | null; signalCode: string | null; kill: ReturnType<typeof vi.fn>; got: unknown[]; args: unknown[] }
const app = vi.hoisted(() => ({ quit: new Set<() => void>() }))
const world = vi.hoisted(() => ({ broken: false, spawned: [] as unknown[], reading: null as Promise<void> | null, looking: null as Promise<void> | null, config: null as unknown, frames: {} as Record<number, unknown> }))
const procs = () => world.spawned as Proc[]
vi.mock('electron', () => ({ app: { getPath: () => '/data', on: (_n: string, f: () => void) => void app.quit.add(f), off: (_n: string, f: () => void) => void app.quit.delete(f) }, webFrameMain: { fromId: (_p: number, routingId: number) => world.frames[routingId] } }))
vi.mock('node:child_process', () => ({
  spawn: (path: string, args: string[]) => {
    // One that can't be started: no number, no input or output, and it says so a moment later.
    if (world.broken) {
      const proc = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, kill: vi.fn(), pid: undefined })
      setImmediate(() => proc.emit('error', new Error('spawn EMFILE')))
      return proc
    }
    const reader = new NativeMessageReader()
    const proc = Object.assign(new EventEmitter(), {
      pid: 100 + world.spawned.length,
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      stdin: Object.assign(new EventEmitter(), { writableLength: 0, end: vi.fn(), write: (b: Buffer) => void proc.got.push(...reader.push(b)) }),
      exitCode: null as number | null,
      signalCode: null as string | null,
      kill: vi.fn(),
      got: [] as unknown[],
      args: [path, ...args],
    })
    world.spawned.push(proc)
    return proc
  },
}))
vi.mock('../src/browser/api/lib/winreg', () => ({ readRegistryKey: async () => 'C:/apps/host.json' }))
vi.mock('node:fs', () => ({
  promises: {
    readFile: async () => {
      await world.reading
      if (!world.config) throw Object.assign(new Error('none'), { code: 'ENOENT' })
      return JSON.stringify(world.config)
    },
    stat: async () => {
      await world.looking
      return { isFile: () => true }
    },
  },
}))
const { NativeMessagingHosts } = await import('../src/browser/api/lib/native-messaging-host')

let session: { extensions: EventEmitter; serviceWorkers: EventEmitter }
let hosts: InstanceType<typeof NativeMessagingHosts>
/** It exits, its output over. */
const leave = (proc: Proc, code = 0) => {
  proc.exitCode = code
  proc.emit('exit', code)
  proc.emit('close', code)
}
const settle = () => new Promise((r) => setTimeout(r, 5))

const pageOf = (id: string) => {
  const sent: unknown[][] = []
  const frame = { origin: `chrome-extension://${id}`, detached: false, gone: false, frameTreeNodeId: 7, isDestroyed: () => frame.gone, ipc: new EventEmitter(), send: (...a: unknown[]) => void sent.push(a) }
  const sender = new EventEmitter()
  return { event: { type: 'frame', extension: { id }, sender, frame } as never, frame, sender, sent }
}
const workerOf = (id: string, versionId = 3) => {
  const sent: unknown[][] = []
  const end = vi.fn()
  const sender = { versionId, scope: `chrome-extension://${id}/`, gone: false, isDestroyed: () => sender.gone, ipc: new EventEmitter(), startTask: vi.fn(() => ({ end })), send: (...a: unknown[]) => void sent.push(a) }
  return { event: { type: 'service-worker', extension: { id }, sender } as never, sender, sent, end }
}

beforeEach(() => {
  world.spawned = []
  world.reading = null
  world.looking = null
  world.broken = false
  world.frames = {}
  world.config = { name: 'app.test', description: '', path: '/app', type: 'stdio', allowed_origins: [`chrome-extension://${A}/`] }
  session = { extensions: new EventEmitter(), serviceWorkers: new EventEmitter() }
  hosts = new NativeMessagingHosts(session as never)
})

afterEach(() => vi.restoreAllMocks())

describe('a connection', () => {
  it('messages both ways, the first ones sent before it’s up', async () => {
    const { event, frame, sent } = pageOf(A)
    hosts.connect(event, ONE, 'app.test')
    frame.ipc.emit(`crx-native-msg-${ONE}`, {}, { hello: 1 })
    await settle()
    frame.ipc.emit(`crx-native-msg-${ONE}`, {}, 2)
    // On Windows from its own file's folder (`C:/apps`, the registry's above), so with that drive.
    expect(procs()[0]!.args).toEqual([process.platform === 'win32' ? 'C:\\app' : '/app', `chrome-extension://${A}/`])
    expect(procs()[0]!.got).toEqual([{ hello: 1 }, 2])
    procs()[0]!.stdout.emit('data', encodeNativeMessage('answer'))
    expect(sent).toEqual([[`crx-native-msg-${ONE}`, 'answer']])
    leave(procs()[0]!)
    expect(sent.at(-1)).toEqual([`crx-native-msg-${ONE}-disconnect`, 'Native host has exited.'])
    expect(frame.ipc.eventNames()).toEqual([])
  })

  it('its extension has one, from when it’s asked for until it’s over, and no other does', async () => {
    const { event } = pageOf(A)
    expect(hosts.has(A)).toBe(false)
    hosts.connect(event, ONE, 'app.test')
    expect([hosts.has(A), hosts.has(B)]).toEqual([true, false])
    await settle()
    expect(hosts.has(A)).toBe(true)
    leave(procs()[0]!)
    expect(hosts.has(A)).toBe(false)
  })

  it('is refused for one its app doesn’t allow, one that isn’t there, or a name that’s a path', async () => {
    const b = pageOf(B)
    hosts.connect(b.event, ONE, 'app.test')
    await settle()
    expect(b.sent).toEqual([[`crx-native-msg-${ONE}-disconnect`, 'Access to the specified native messaging host is forbidden.']])
    for (const name of ['../evil', 'a/b', '', undefined, 5, 'a..b', 'A.test']) {
      const a = pageOf(A)
      hosts.connect(a.event, ONE, name)
      await settle()
      expect(a.sent, String(name)).toEqual([[`crx-native-msg-${ONE}-disconnect`, 'Specified native messaging host not found.']])
    }
    world.config = null
    const a = pageOf(A)
    hosts.connect(a.event, ONE, 'app.test')
    await settle()
    expect(a.sent).toHaveLength(1)
    expect(procs()).toEqual([])
  })

  it('its ID is made up, and once: never a second on it, and another extension’s is its own', async () => {
    const a = pageOf(A)
    for (const id of ['x', '', undefined, null, {}, `${ONE}-disconnect`]) expect(() => hosts.connect(a.event, id, 'app.test'), String(id)).toThrow('Invalid connection')
    hosts.connect(a.event, ONE, 'app.test')
    expect(() => hosts.connect(pageOf(A).event, ONE, 'app.test')).toThrow('Invalid connection')
    await settle()
    hosts.disconnect(B, ONE)
    hosts.disconnect(A, TWO)
    expect(procs()[0]!.stdin.end).not.toHaveBeenCalled()
    hosts.disconnect(A, ONE)
    expect(procs()[0]!.stdin.end).toHaveBeenCalledOnce()
    // Free again.
    hosts.connect(a.event, ONE, 'app.test')
  })

  it.each<[string, (p: ReturnType<typeof pageOf>) => void]>([
    ['its page goes somewhere else', (p) => void p.sender.emit('did-frame-navigate', {}, 'https://a.test/', 200, '', true, 1, 1)],
    ['its frame does', (p) => void ((world.frames[9] = { frameTreeNodeId: 7 }), p.sender.emit('did-frame-navigate', {}, '', 200, '', false, 1, 9))],
    ['its tab closes', (p) => void p.sender.emit('destroyed')],
    ['its process goes', (p) => void p.sender.emit('render-process-gone')],
    ['its extension unloads', () => void session.extensions.emit('extension-unloaded', {}, { id: A })],
  ])('ends as %s, and nothing is sent to what’s there then', async (_, go) => {
    const a = pageOf(A)
    hosts.connect(a.event, ONE, 'app.test')
    await settle()
    Object.assign(a.frame, { origin: 'https://a.test' })
    go(a)
    expect(procs()[0]!.stdin.end).toHaveBeenCalledOnce()
    procs()[0]!.stdout.emit('data', encodeNativeMessage('late'))
    leave(procs()[0]!)
    expect(a.sent).toEqual([])
    expect(a.frame.ipc.eventNames()).toEqual([])
  })

  it('ends as its frame has another of the extension’s own pages, and as no other tab’s does', async () => {
    const [a, other] = [pageOf(A), pageOf(A)]
    hosts.connect(a.event, ONE, 'app.test')
    hosts.connect(other.event, TWO, 'app.test')
    await settle()
    world.frames[9] = { frameTreeNodeId: 7 }
    other.sender.emit('did-frame-navigate', {}, '', 200, '', true, 1, 9)
    expect(procs().map((p) => p.stdin.end.mock.calls.length)).toEqual([0, 1])
    a.sender.emit('did-frame-navigate', {}, '', 200, '', false, 1, 9)
    expect(procs().map((p) => p.stdin.end.mock.calls.length)).toEqual([1, 1])
  })

  it('goes on as another frame of its tab goes somewhere else', async () => {
    const a = pageOf(A)
    hosts.connect(a.event, ONE, 'app.test')
    await settle()
    world.frames[9] = { frameTreeNodeId: 8 }
    a.sender.emit('did-frame-navigate', {}, '', 200, '', false, 1, 9)
    expect(procs()[0]!.stdin.end).not.toHaveBeenCalled()
  })

  it.each(['reading', 'looking'] as const)('ended as it’s still starting (%s for it), it never starts', async (at) => {
    let read: () => void = () => undefined
    world[at] = new Promise((r) => (read = r))
    const a = pageOf(A)
    hosts.connect(a.event, ONE, 'app.test')
    await settle()
    session.extensions.emit('extension-unloaded', {}, { id: A })
    read()
    await settle()
    expect(procs()).toEqual([])
  })

  it('a worker is kept running while it’s open, and it ends as that stops', async () => {
    const a = workerOf(A)
    hosts.connect(a.event, ONE, 'app.test')
    await settle()
    expect(a.sender.startTask).toHaveBeenCalledOnce()
    expect(a.end).not.toHaveBeenCalled()
    session.serviceWorkers.emit('running-status-changed', { versionId: 4, runningStatus: 'stopped' })
    session.serviceWorkers.emit('running-status-changed', { versionId: 3, runningStatus: 'running' })
    expect(procs()[0]!.stdin.end).not.toHaveBeenCalled()
    a.sender.gone = true
    session.serviceWorkers.emit('running-status-changed', { versionId: 3, runningStatus: 'stopped' })
    expect(procs()[0]!.stdin.end).toHaveBeenCalledOnce()
    expect(a.end).toHaveBeenCalledOnce()
    expect(a.sent).toEqual([])
  })

  it('a broken message ends it, and a pipe that breaks is no error of Chord’s', async () => {
    const a = pageOf(A)
    hosts.connect(a.event, ONE, 'app.test')
    await settle()
    expect(() => procs()[0]!.stdin.emit('error', new Error('EPIPE'))).not.toThrow()
    expect(() => a.frame.ipc.emit(`crx-native-msg-${ONE}`, {}, 1n)).not.toThrow()
    expect(a.sent).toEqual([[`crx-native-msg-${ONE}-disconnect`, 'Error when communicating with the native messaging host.']])
  })
})

describe('one message', () => {
  it('is answered once, and its host stopped', async () => {
    const a = workerOf(A)
    const answer = hosts.sendOnce(a.event, 'app.test', { q: 1 })
    await settle()
    expect(procs()[0]!.got).toEqual([{ q: 1 }])
    procs()[0]!.stdout.emit('data', Buffer.concat([encodeNativeMessage('first'), encodeNativeMessage('second')]))
    expect(await answer).toBe('first')
    expect(procs()[0]!.stdin.end).toHaveBeenCalledOnce()
    expect(a.end).toHaveBeenCalledOnce()
  })

  it.each<[string, () => void, string]>([
    ['its app exits first', () => leave(procs()[0]!, 1), 'Native host has exited.'],
    ['its app won’t start', () => void procs()[0]!.emit('error', new Error('EACCES')), 'Failed to start native messaging host.'],
    ['its extension unloads', () => void session.extensions.emit('extension-unloaded', {}, { id: A }), 'Native host has exited.'],
  ])('fails, never waits for good, when %s', async (_, go, why) => {
    const answer = hosts.sendOnce(workerOf(A).event, 'app.test', 1)
    const failed = expect(answer).rejects.toThrow(why)
    await settle()
    go()
    await failed
  })

  it('is refused for one its app doesn’t allow', async () => {
    await expect(hosts.sendOnce(workerOf(B).event, 'app.test', 1)).rejects.toThrow('forbidden')
    expect(procs()).toEqual([])
  })
})

describe('as Chord quits', () => {
  it('those still there are told to stop, one already over among them; none that has gone', async () => {
    const before = app.quit.size
    const a = pageOf(A)
    const ids = [ONE, TWO, ONE.replace(/^1/, '3')]
    for (const id of ids) hosts.connect(a.event, id, 'app.test')
    await settle()
    const [open, over, gone] = procs()
    hosts.disconnect(A, TWO)
    leave(gone!)
    for (const quit of app.quit) quit()
    expect([open, over, gone].map((p) => p!.kill.mock.calls)).toEqual([[[]], [[]], []])
    leave(open!)
    leave(over!)
    // With none left, nothing waits for it.
    expect(app.quit.size).toBeLessThanOrEqual(before)
  })
})

it('one that can’t be started says so, with no input or output of its own', async () => {
  world.broken = true
  const a = pageOf(A)
  hosts.connect(a.event, ONE, 'app.test')
  a.frame.ipc.emit(`crx-native-msg-${ONE}`, {}, 1)
  await settle()
  await settle()
  expect(a.sent).toEqual([[`crx-native-msg-${ONE}-disconnect`, 'Failed to start native messaging host.']])
  await expect(hosts.sendOnce(workerOf(A).event, 'app.test', 1)).rejects.toThrow('Failed to start')
})

describe('its manifest', () => {
  const start = async (more: object) => {
    world.config = { ...(world.config as object), ...more }
    const a = pageOf(A)
    hosts.connect(a.event, ONE, 'app.test')
    await settle()
    return a.sent.map(([, why]) => why)
  }
  const on = (platform: string) => vi.spyOn(process, 'platform', 'get').mockReturnValue(platform as never)

  it('is of the name asked for', async () => {
    expect(await start({ name: 'app.other' })).toEqual(['Specified native messaging host not found.'])
    expect(procs()).toEqual([])
  })

  it('has its app’s whole path, but on Windows, where it can be from its own folder', async () => {
    const platform = on('linux')
    expect(await start({ path: 'app' })).toEqual(['Specified native messaging host not found.'])
    expect(procs()).toEqual([])
    platform.mockRestore()
    const windows = on('win32')
    expect(await start({ path: 'app.exe' })).toEqual([])
    expect(String(procs()[0]!.args[0])).toMatch(/[\\/]apps[\\/]app\.exe$/)
    windows.mockRestore()
  })
})

describe('its end', () => {
  it('an answer it wrote as it exited is still heard; and with its output held open, it’s over a moment after', async () => {
    const answer = hosts.sendOnce(workerOf(A).event, 'app.test', 1)
    await settle()
    procs()[0]!.exitCode = 0
    procs()[0]!.emit('exit', 0)
    procs()[0]!.stdout.emit('data', encodeNativeMessage('last'))
    expect(await answer).toBe('last')
    const none = hosts.sendOnce(workerOf(A).event, 'app.test', 1)
    const failed = expect(none).rejects.toThrow('Native host has exited.')
    await settle()
    procs()[1]!.exitCode = 0
    procs()[1]!.emit('exit', 0)
    await failed
  })

  it('its input is closed, and it’s made to stop if it doesn’t; not if it does', async () => {
    const a = pageOf(A)
    hosts.connect(a.event, ONE, 'app.test')
    hosts.connect(a.event, TWO, 'app.test')
    await settle()
    vi.useFakeTimers()
    try {
      hosts.disconnect(A, ONE)
      hosts.disconnect(A, TWO)
      for (const proc of procs()) {
        expect(proc.stdin.end).toHaveBeenCalledOnce()
        // Not killed: it hears the end of its input after what was last said.
        expect(proc.kill).not.toHaveBeenCalled()
      }
      leave(procs()[1]!)
      vi.advanceTimersByTime(5000)
      expect(procs()[0]!.kill.mock.calls).toEqual([['SIGKILL']])
      expect(procs()[1]!.kill).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('one that has exited isn’t killed: its number can be another’s by then', async () => {
    const a = pageOf(A)
    hosts.connect(a.event, ONE, 'app.test')
    await settle()
    vi.useFakeTimers()
    try {
      leave(procs()[0]!)
      vi.advanceTimersByTime(5000)
      expect(procs()[0]!.kill).not.toHaveBeenCalled()
      expect(procs()[0]!.stdin.end).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('what was said just before it’s closed is written first', async () => {
    const a = pageOf(A)
    hosts.connect(a.event, ONE, 'app.test')
    await settle()
    const order: string[] = []
    const proc = procs()[0]!
    const write = proc.stdin.write
    proc.stdin.write = (b) => (order.push('write'), write(b))
    proc.stdin.end.mockImplementation(() => order.push('end'))
    a.frame.ipc.emit(`crx-native-msg-${ONE}`, {}, 'bye')
    hosts.disconnect(A, ONE)
    expect(order).toEqual(['write', 'end'])
    expect(proc.got).toEqual(['bye'])
  })

  it('its page found gone as it says something, with nothing having told of it', async () => {
    const a = pageOf(A)
    hosts.connect(a.event, ONE, 'app.test')
    await settle()
    a.frame.gone = true
    procs()[0]!.stdout.emit('data', encodeNativeMessage('anyone?'))
    expect(a.sent).toEqual([])
    expect(procs()[0]!.stdin.end).toHaveBeenCalledOnce()
  })

  it('what waits for one that doesn’t read has an end, before it’s up and after', async () => {
    const big = 'x'.repeat(40 * 1024 * 1024)
    const a = pageOf(A)
    hosts.connect(a.event, ONE, 'app.test')
    const say = (id: string, message: unknown) => a.frame.ipc.emit(`crx-native-msg-${id}`, {}, message)
    say(ONE, big)
    expect(a.sent).toEqual([])
    say(ONE, big)
    expect(a.sent).toEqual([[`crx-native-msg-${ONE}-disconnect`, 'Error when communicating with the native messaging host.']])
    await settle()
    expect(procs()).toEqual([])
    hosts.connect(a.event, TWO, 'app.test')
    await settle()
    procs()[0]!.stdin.writableLength = 64 * 1024 * 1024
    say(TWO, 'one more')
    expect(a.sent.at(-1)![0]).toBe(`crx-native-msg-${TWO}-disconnect`)
    expect(procs()[0]!.stdin.end).toHaveBeenCalledOnce()
  })

  it('however many there are, one listener watches for them', async () => {
    const a = pageOf(A)
    const w = workerOf(A)
    for (let i = 0; i < 15; i++) {
      const id = `11111111-1111-4111-8111-${String(i).padStart(12, '0')}`
      hosts.connect(a.event, id, 'app.test')
      hosts.connect(w.event, id.replace(/^1/, '2'), 'app.test')
    }
    expect(session.serviceWorkers.listenerCount('running-status-changed')).toBe(1)
    for (const name of ['did-frame-navigate', 'render-process-gone', 'destroyed']) expect(a.sender.listenerCount(name), name).toBe(1)
    await settle()
    a.sender.emit('destroyed')
    expect(procs().filter((p) => p.stdin.end.mock.calls.length > 0)).toHaveLength(15)
  })
})
