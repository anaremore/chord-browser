// Chord: which extension a message came from, from the browser's own knowledge of the sender (src/browser/sender.ts). The
// frame rows are as measured on Electron 45.6.0 for each kind of sender.
import { describe, expect, it } from 'vitest'
import { senderOf, type Sender, type SenderEvent } from '../src/browser/sender'

const A = 'abcdefghijklmnopabcdefghijklmnop'
const frame = (origin: string, more: object = {}): SenderEvent => ({ type: 'frame', senderFrame: { origin, url: `${origin}/`, detached: false, ...more } })
const worker = (scope: string): SenderEvent => ({ type: 'service-worker', serviceWorker: { scope } })

const extension: Sender = { context: 'extension', extensionId: A }
const content: Sender = { context: 'content' }

describe('who a message came from', () => {
  it.each<[string, SenderEvent, Sender | null]>([
    ['its page: a tab, a popup, its options', frame(`chrome-extension://${A}`, { url: `chrome-extension://${A}/popup.html` }), extension],
    ['its frame in a website, or in another extension’s page', frame(`chrome-extension://${A}`, { top: { url: 'https://a.test/' } }), extension],
    ['an empty frame of its page', frame(`chrome-extension://${A}`, { url: 'about:blank' }), extension],
    ['its service worker', worker(`chrome-extension://${A}/`), extension],
    ['its service worker, for part of it', worker(`chrome-extension://${A}/sub/`), extension],
    ['its sandboxed page: its address, an opaque origin', frame('null', { url: `chrome-extension://${A}/sandbox.html` }), null],
    ['a website, or a content script there', frame('https://a.test'), content],
    ['a website in its page', frame('https://a.test', { top: { url: `chrome-extension://${A}/` } }), content],
    ['a website whose name has it', frame(`https://${A}`), content],
    ['a website whose address has it', frame('https://a.test', { url: `https://a.test/chrome-extension://${A}` }), content],
    ['a website sandboxed by its own policy', frame('null', { url: 'https://a.test/' }), content],
    ['a file', frame('file://', { url: 'file:///home/a.html' }), content],
    ['Chord’s own page', frame('chord://settings', { url: 'chord://settings/' }), null],
    ['Chord’s own origin with a website’s address', frame('chord://shell', { url: 'https://a.test/' }), null],
    ['a data: address', frame('null', { url: 'data:text/html,x' }), null],
    ['an empty frame of nobody’s', frame('null', { url: 'about:blank' }), null],
    ['an extension’s address with a website’s origin', frame('https://a.test', { url: `chrome-extension://${A}/` }), null],
    ['a frame that has navigated', { type: 'frame', senderFrame: null }, null],
    ['a frame being replaced', frame(`chrome-extension://${A}`, { detached: true }), null],
    ['an origin with more after it', frame(`chrome-extension://${A}.evil.test`), null],
    ['an origin with a path', frame(`chrome-extension://${A}/`), null],
    ['an origin with a line after it', frame(`chrome-extension://${A}\n`), null],
    ['not an extension’s ID', frame('chrome-extension://abc'), null],
    ['an ID with letters past p', frame(`chrome-extension://${'z'.repeat(32)}`), null],
    ['a website’s service worker', worker('https://a.test/'), null],
    ['a worker whose scope only starts as one', worker(`chrome-extension://${A}x/`), null],
    ['no origin', frame(''), null],
  ])('%s', (_, event, id) => {
    expect(senderOf(event)).toEqual(id)
  })

  it('a frame or worker that’s gone, which Electron throws for', () => {
    const gone = (key: string) => Object.defineProperty({}, key, { get: () => { throw new Error('Render frame was disposed') } })
    expect(senderOf({ type: 'frame', senderFrame: gone('origin') as never })).toBeNull()
    expect(senderOf({ type: 'frame', senderFrame: gone('detached') as never })).toBeNull()
    expect(senderOf({ type: 'service-worker', serviceWorker: gone('scope') as never })).toBeNull()
  })

  it('anything else', () => {
    expect(senderOf({ type: 'other' } as never)).toBeNull()
    expect(senderOf({} as never)).toBeNull()
  })
})
