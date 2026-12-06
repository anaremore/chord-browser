// Chord (#922): the session’s frame preloads load in every frame of a tab; content scripts’ worlds get the APIs where they did before.
import { describe, expect, it } from 'vitest'
import { contentScriptsHere } from '../src/frame-gate'

const top = (): { top: unknown } => {
  const w: { top: unknown } = { top: null }
  w.top = w
  return w
}
const frame = (): { top: unknown } => ({ top: top() })
const crossOrigin = (): { top: unknown } =>
  Object.defineProperty({}, 'top', {
    get() {
      throw new Error('Blocked a frame')
    },
  }) as { top: unknown }

describe('content scripts’ worlds get the APIs', () => {
  it.each<[string, { top: unknown }, unknown, boolean]>([
    ['in a tab’s top frame', top(), [], true],
    ['not in a frame of a page', frame(), [], false],
    ['not where its top can’t be read', crossOrigin(), [], false],
    ['in every frame of an agent’s tab', frame(), ['--x', '--chord-agent-tab'], true],
    ['…and its top', top(), ['--chord-agent-tab'], true],
    ['with no argv: by its frame alone', frame(), undefined, false],
    ['with an argv that isn’t a list', top(), '--chord-agent-tab', true],
    ['…in a frame, then: not an agent’s tab', frame(), '--chord-agent-tab', false],
  ])('%s', (_what, win, argv, acts) => {
    expect(contentScriptsHere(win, argv)).toBe(acts)
  })
})
