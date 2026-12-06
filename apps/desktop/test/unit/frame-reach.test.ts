// #922: the session's frame preloads load in every frame of a tab; a page's preload acts only where it did before.
import { describe, expect, it } from 'vitest';
import { AGENT_TAB_ARG, pageFrame } from '../../src/preload/frame-reach';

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
    ['in a tab’s top frame', top(), [], true],
    ['not in a frame of a page', frame(), [], false],
    ['not where its top can’t be read', crossOrigin(), [], false],
    ['in every frame of an agent’s tab', frame(), ['--x', AGENT_TAB_ARG], true],
    ['…and its top', top(), [AGENT_TAB_ARG], true],
    ['with no argv: by its frame alone', frame(), undefined, false],
    ['with an argv that isn’t a list', top(), AGENT_TAB_ARG, true],
    ['…in a frame, then: not an agent’s tab', frame(), AGENT_TAB_ARG, false],
  ])('%s', (_what, win, argv, acts) => {
    expect(pageFrame(win, argv)).toBe(acts);
  });
});
