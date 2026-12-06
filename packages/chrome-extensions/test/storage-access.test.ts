// Chord: storage.session's changes are for who may hear them as they're made, not as they're said a moment later (registerStorageAreaHandlers).
import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { StorageAPI } from '../src/browser/api/storage'
import { registerStorageAreaHandlers } from '../src/browser/api/lib/storage-area'
import { SessionStorageArea } from '../src/browser/api/lib/storage-area/session'

function setup() {
  const handlers = new Map<string, (event: unknown, arg?: unknown) => unknown>()
  const heard: string[] = []
  const area = new SessionStorageArea()
  let open = false
  const router = {
    apiHandler: () => (name: string, handler: (event: unknown, arg?: unknown) => unknown) => void handlers.set(name, handler),
    apiEvents: () => () => undefined,
    sendEvent: (_id: string, _name: string, changes: Record<string, { newValue: unknown }>) => void heard.push(`${String(changes['k']!.newValue)} while ${open ? 'open' : 'closed'}`),
  }
  registerStorageAreaHandlers('session', router as never, () => area, { isOpen: () => open, set: (_event, options) => void (open = options === 'open') })
  const call = (name: string, arg: unknown) => handlers.get(`storage.session.${name}`)!({ extension: { id: 'a' } }, arg)
  return { heard, call, later: () => new Promise((done) => setTimeout(done, 5)) }
}

describe('storage.session.setAccessLevel', () => {
  it('a change made just before is said before it, whichever way; one after, after', async () => {
    const { heard, call, later } = setup()
    await call('set', { k: 'before' })
    call('setAccessLevel', 'open')
    await call('set', { k: 'after' })
    call('setAccessLevel', 'closed')
    await call('set', { k: 'last' })
    await later()
    expect(heard).toEqual(['before while closed', 'after while open', 'last while closed'])
  })

  it('with nothing changed, says nothing', async () => {
    const { heard, call, later } = setup()
    call('setAccessLevel', 'open')
    await later()
    expect(heard).toEqual([])
  })
})

describe('an extension unloaded', () => {
  it('what it changed just before is never said, to its next load either; that one’s own is', async () => {
    const handlers = new Map<string, (event: unknown, arg?: unknown) => unknown>()
    const heard: unknown[] = []
    const extensions = new EventEmitter()
    const router = {
      apiHandler: () => (name: string, handler: (event: unknown, arg?: unknown) => unknown) => void handlers.set(name, handler),
      apiEvents: () => () => undefined,
      sendEvent: (_id: string, _name: string, changes: unknown) => void heard.push(changes),
      // As the router says it once it's gone (#732: not as it's only loaded again).
      onGone: (callback: (id: string) => void) => void gone.push(callback),
    }
    const gone: ((id: string) => void)[] = []
    new StorageAPI({ router, session: { extensions } } as never)
    const extension = { id: 'a' }
    const set = (k: string) => handlers.get('storage.session.set')!({ extension }, { k })
    await set('old')
    for (const callback of gone) callback(extension.id)
    await set('new')
    await new Promise((done) => setTimeout(done, 5))
    expect(heard).toEqual([{ k: { newValue: 'new' } }])
  })
})
