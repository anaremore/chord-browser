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
    expect([contentScriptsHere(win, m.ask), m.asked]).toEqual([acts, asked])
  })

  it('the channel is one constant', () => {
    expect(AGENT_TAB_ASK).toBe('chord:agent-tab')
    expect(agentTabPage(main(true).ask)).toBe(true)
  })
})
