// Chord (#922): the session’s frame preloads load in every frame of a tab; content scripts’ worlds get the APIs where they did before.
// Whether a frame's page is an agent's tab's is main's answer, asked once per frame (#923 r1).
import { describe, expect, it } from 'vitest'
import { AGENT_TAB_ASK, agentTabPage, contentScriptsHere } from '../src/frame-gate'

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

/** Main's answer, as ipcRenderer.sendSync gives it; and the channels asked. */
const main = (answer: unknown) => {
  const asked: string[] = []
  return {
    asked,
    ask: (channel: string) => {
      asked.push(channel)
      if (answer instanceof Error) throw answer
      return answer
    },
  }
}

describe('content scripts’ worlds get the APIs', () => {
  it.each<[string, { top: unknown }, unknown, boolean, string[]]>([
    ['in a tab’s top frame, without asking', top(), false, true, []],
    ['not in a frame of a page', frame(), false, false, ['chord:agent-tab']],
    ['in every frame of an agent’s tab', frame(), true, true, ['chord:agent-tab']],
    ['…and its top', top(), true, true, []],
    ['where its top can’t be read: as main says', crossOrigin(), false, false, ['chord:agent-tab']],
    ['…an agent’s tab’s', crossOrigin(), true, true, ['chord:agent-tab']],
    ['not when main’s answer isn’t a yes', frame(), 'true', false, ['chord:agent-tab']],
    ['not when main can’t be asked', frame(), new Error('IPC gone'), false, ['chord:agent-tab']],
  ])('%s', (_what, win, answer, acts, asked) => {
    const m = main(answer)
    expect([contentScriptsHere(win, m.ask, {}), m.asked]).toEqual([acts, asked])
  })

  it('the channel is one constant', () => {
    expect(AGENT_TAB_ASK).toBe('chord:agent-tab')
    expect(agentTabPage(main(true).ask, {})).toBe(true)
  })
})

describe('main is asked once per document, by whichever preload asks first', () => {
  it.each([true, false])('answered %s: kept for the others, which never ask', (answer) => {
    const world = {}
    const m = main(answer)
    expect([agentTabPage(m.ask, world), contentScriptsHere(frame(), m.ask, world), agentTabPage(m.ask, world)]).toEqual([answer, answer, answer])
    expect(m.asked).toEqual(['chord:agent-tab'])
  })

  it('not answered (can’t be asked): nothing kept, the next one asks again', () => {
    const world = {}
    expect(agentTabPage(main(new Error('IPC gone')).ask, world)).toBe(false)
    const m = main(true)
    expect([agentTabPage(m.ask, world), m.asked]).toEqual([true, ['chord:agent-tab']])
  })

  it('kept where it can’t be changed', () => {
    const world = {}
    agentTabPage(main(false).ask, world)
    expect(() => Object.assign(world, { [Symbol.for('chord.agentTabPage')]: true })).toThrow()
    expect(agentTabPage(main(true).ask, world)).toBe(false)
  })
})
