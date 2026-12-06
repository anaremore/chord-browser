// Chord (#941): a frame's blank page on its way to an extension's own document (Chord's main) is no navigation of its, as
// extensions hear them; its own document's is.
import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'

const frames = vi.hoisted(() => new Map<string, object>())
vi.mock('electron', () => ({ webFrameMain: { fromId: (processId: number, routingId: number) => frames.get(`${processId}:${routingId}`) } }))
const { WebNavigationAPI } = await import('../src/browser/api/web-navigation')

const FRESH_FRAME = 'about:blank?chord-fresh-frame'

it('the blank page, and the start stopped as it starts, aren’t heard; the document after it is', () => {
  const heard: string[] = []
  const store = new EventEmitter()
  const router = { apiHandler: () => () => undefined, apiEvents: () => () => undefined, broadcastEvent: (name: string, details: { url: string }) => void heard.push(`${name} ${details.url}`) }
  new WebNavigationAPI({ router, store } as never)
  const top = { parent: null } as Record<string, unknown>
  top.top = top
  const frame = { url: FRESH_FRAME, frameTreeNodeId: 7, processId: 1, parent: top, top }
  frames.set('1:2', frame)
  const tab = Object.assign(new EventEmitter(), { id: 3, getURL: () => 'chrome-extension://x/p.html' })
  store.emit('tab-added', tab)
  // The start Chord's main stops as it starts (it holds the frame): unheard.
  tab.emit('did-start-navigation', { url: 'chrome-extension://x/f.html', isSameDocument: false, frame, [Symbol.for('chord.stoppedStart')]: true })
  for (const url of [FRESH_FRAME, 'chrome-extension://x/f.html']) {
    frame.url = url
    tab.emit('did-start-navigation', { url, isSameDocument: false, frame })
    tab.emit('did-frame-navigate', {}, url, 200, 'OK', false, 1, 2)
    tab.emit('did-frame-finish-load', {}, false, 1, 2)
  }
  expect(heard.map((h) => h.replace(/^webNavigation\./, ''))).toEqual([
    'onBeforeNavigate chrome-extension://x/f.html',
    'onCommitted chrome-extension://x/f.html',
    'onCompleted chrome-extension://x/p.html',
  ])
})
