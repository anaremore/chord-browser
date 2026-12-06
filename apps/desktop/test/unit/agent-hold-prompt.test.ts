/**
 * An agent's tab's prompt() (preload/agent-hold.ts): held, at the top and in a frame below it, where Electron puts its own
 * (which throws) there after the preload, by assigning it (page-prompt.ts).
 */
import { afterEach, expect, it } from 'vitest';
import { holdForAgent } from '../../src/preload/agent-hold';

const globals = globalThis as unknown as Record<string, unknown>;
const KEYS = ['prompt', 'alert', 'confirm', 'top'];
afterEach(() => {
  for (const k of KEYS) delete globals[k];
});
const electrons = () => {
  throw new Error('prompt() is not supported.');
};

it.each(['top', 'frame'] as const)('held, with Electron’s put there as it is (%s)', (where) => {
  const said: string[] = [];
  globals['top'] = where === 'top' ? globalThis : {};
  globals['prompt'] = where === 'top' ? electrons : function prompt() {};
  holdForAgent((_kind, detail) => void said.push(detail));
  // In a frame, Electron's comes after.
  if (where === 'frame') globals['prompt'] = electrons;
  expect((globals['prompt'] as (m: string) => unknown)('Name?')).toBeNull();
  expect(said).toEqual(['prompt: Name?']);
  expect(Object.getOwnPropertyDescriptor(globalThis, 'prompt')).toMatchObject({ writable: true, enumerable: true, configurable: true });
});

it('a page’s own prompt, set after Electron’s in a frame: its own', () => {
  globals['top'] = {};
  globals['prompt'] = function prompt() {};
  holdForAgent(() => undefined);
  globals['prompt'] = electrons;
  const theirs = () => 'theirs';
  globals['prompt'] = theirs;
  expect(globals['prompt']).toBe(theirs);
});
