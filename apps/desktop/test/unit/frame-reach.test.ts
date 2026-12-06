// #922: the session's frame preloads load in every frame of a tab; a page's preload acts only where it did before.
// Whether its page is an agent's tab's is main's answer, per frame (#923 r1).
import { describe, expect, it } from 'vitest';
import { agentTabPage, pageFrame } from '../../src/preload/frame-reach';

const top = (): { top: unknown } => {
  const w: { top: unknown } = { top: null };
  w.top = w;
  return w;
};
const frame = (): { top: unknown } => ({ top: top() });
const crossOrigin = (): { top: unknown } =>
  Object.defineProperty({}, 'top', {
    get() {
      throw new Error('Blocked a frame');
    },
  }) as { top: unknown };

describe('a page preload acts', () => {
  it.each<[string, { top: unknown }, unknown, boolean]>([
    ['in a tab’s top frame', top(), false, true],
    ['not in a frame of a page', frame(), false, false],
    ['not where its top can’t be read', crossOrigin(), false, false],
    ['in every frame of an agent’s tab (main’s answer)', frame(), true, true],
    ['…and its top', top(), true, true],
    ['not when main can’t be asked', frame(), new Error('IPC gone'), false],
  ])('%s', (_what, win, answer, acts) => {
    const ask = () => {
      if (answer instanceof Error) throw answer;
      return answer;
    };
    // Each row a document of its own: its own world, where main's answer is kept.
    expect(pageFrame(win, ask, {})).toBe(acts);
  });

  it('an agent’s tab’s page: main’s yes, and nothing else', () => {
    expect([true, 'true', 1, null, undefined].map((a) => agentTabPage(() => a, {}))).toEqual([true, false, false, false, false]);
  });
});
