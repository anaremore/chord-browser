// Chord (#941): a frame's blank page on its way to an extension's own document (Chord's main) is no navigation of its, as
// extensions hear them; its own document's is.
import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'

const frames = vi.hoisted(() => new Map<string, object>())
vi.mock('electron', () => ({ webFrameMain: { fromId: (processId: number, routingId: number) => frames.get(`${processId}:${routingId}`) } }))
const { WebNavigationAPI } = await import('../src/browser/api/web-navigation')

const FRESH_FRAME = 'about:blank?chord-fresh-frame'

/** A tab with one frame (tree node 7), which Chord's main holds or not, and what extensions heard of it. */
function tab(held: () => boolean) {
  const heard: string[] = []
  const store = new EventEmitter()
  const router = { apiHandler: () => () => undefined, apiEvents: () => () => undefined, broadcastEvent: (name: string, details: { url: string }) => void heard.push(`${name.replace(/^webNavigation\./, '')} ${details.url}`) }
  new WebNavigationAPI({ router, store } as never)
  const top = { parent: null } as Record<string, unknown>
  top.top = top
  const frame = { url: '', frameTreeNodeId: 7, processId: 1, parent: top, top }
  frames.set('1:2', frame)
  const t = Object.assign(new EventEmitter(), { id: 3, getURL: () => 'chrome-extension://x/p.html' })
  const holds = ((globalThis as Record<symbol, unknown>)[Symbol.for('chord.freshFrameHolds')] ??= new WeakMap()) as WeakMap<object, (id: number) => boolean>
  holds.set(t, (id) => id === 7 && held())
  store.emit('tab-added', t)
  const goes = (url: string, more: object = {}) => {
    frame.url = url
    t.emit('did-start-navigation', { url, isSameDocument: false, frame, ...more })
    t.emit('did-frame-navigate', {}, url, 200, 'OK', false, 1, 2)
    t.emit('did-frame-finish-load', {}, false, 1, 2)
  }
  return { heard, goes, t, frame }
}

it('a held frame’s blank page, and the start stopped as it starts, aren’t heard; the document after it is', () => {
  let held = true
  const { heard, goes, t, frame } = tab(() => held)
  // The start Chord's main stops as it starts (it holds the frame): unheard.
  t.emit('did-start-navigation', { url: 'chrome-extension://x/f.html', isSameDocument: false, frame, [Symbol.for('chord.stoppedStart')]: true })
  goes(`${FRESH_FRAME}#0f8c`)
  held = false
  goes('chrome-extension://x/f.html')
  expect(heard).toEqual(['onBeforeNavigate chrome-extension://x/f.html', 'onCommitted chrome-extension://x/f.html', 'onCompleted chrome-extension://x/p.html'])
})

it('a blank page of that address in a frame main doesn’t hold (a site’s own): heard', () => {
  const { heard, goes } = tab(() => false)
  goes(FRESH_FRAME)
  expect(heard).toEqual([`onBeforeNavigate ${FRESH_FRAME}`, `onCommitted ${FRESH_FRAME}`, 'onCompleted chrome-extension://x/p.html'])
})
