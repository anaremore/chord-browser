/**
 * `prompt()` in a tab's pages and their frames (preload/page-prompt.ts, #240): Electron's throws; the page's asks
 * Chromium's in a world of Chord's own, for the same frame. Electron's and Chromium's are stood in for.
 */
import { describe, expect, it } from 'vitest';
import { ELECTRON_REFUSES, PROMPT_WORLD, chromiumsPrompt, mendPrompt } from '../../src/preload/page-prompt';

type Prompt = (...args: unknown[]) => unknown;

/** The page's world: at the top Electron's prompt is there before mendPrompt runs; in a frame it's assigned after. */
function page(electrons: unknown, where: 'top' | 'frame' = 'top', chromiumsOwn: unknown = function prompt() {}) {
  const asked: [string, string][] = [];
  const globals = globalThis as unknown as { prompt?: unknown; top?: unknown };
  const before = Object.getOwnPropertyDescriptor(globalThis, 'prompt');
  globals.top = where === 'top' ? globalThis : {};
  globals.prompt = where === 'top' ? electrons : chromiumsOwn;
  mendPrompt(ELECTRON_REFUSES, (message, text, way) => {
    expect(way).toBe('');
    asked.push([message, text]);
    return `answer to ${message}`;
  });
  const beforeElectrons = globals.prompt;
  if (where === 'frame') globals.prompt = electrons;
  const mended = globals.prompt as Prompt;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'prompt');
  // The page's own, set by its script after.
  const theirs = () => 'theirs';
  globals.prompt = theirs;
  const theirsStays = globals.prompt === theirs;
  delete globals.top;
  if (before) Object.defineProperty(globalThis, 'prompt', before);
  else delete globals.prompt;
  return { mended, asked, beforeElectrons, descriptor, theirsStays };
}
const refuses = (calls: unknown[][] = []) =>
  function prompt(...args: unknown[]) {
    calls.push(args);
    throw new Error(ELECTRON_REFUSES);
  };

describe('the page’s prompt()', () => {
  it('Electron’s refuses: asked of Chromium’s instead, from then on without asking Electron’s again', () => {
    const calls: unknown[][] = [];
    const { mended, asked } = page(refuses(calls));
    expect(mended('Name?', 'x')).toBe('answer to Name?');
    expect(mended('Again?')).toBe('answer to Again?');
    expect(asked).toEqual([
      ['Name?', 'x'],
      ['Again?', ''],
    ]);
    expect(calls).toHaveLength(1);
  });

  it.each([
    ['nothing', [], ['', '']],
    ['undefined', [undefined, undefined], ['', '']],
    ['null', [null, null], ['null', 'null']],
    ['a number and an object', [3, { toString: () => 'it' }], ['3', 'it']],
  ])('its words, as Chromium reads them: %s', (_what, args, words) => {
    const { mended, asked } = page(refuses());
    mended(...args);
    expect(asked).toEqual([words]);
  });

  it('a Symbol throws a TypeError, and nothing is asked', () => {
    const { mended, asked } = page(refuses());
    expect(() => mended(Symbol('s'))).toThrow(TypeError);
    expect(asked).toEqual([]);
  });

  it('called on anything but the page’s window: Illegal invocation, as Chromium’s, and nothing is asked; with none, or the window, asked', () => {
    const { mended, asked } = page(refuses());
    expect(() => Reflect.apply(mended, {}, [])).toThrow(new TypeError('Illegal invocation'));
    expect(asked).toEqual([]);
    expect([Reflect.apply(mended, undefined, ['a']), Reflect.apply(mended, null, ['b'])]).toEqual(['answer to a', 'answer to b']);
  });

  it('another error of Electron’s goes to the page, and Chromium’s isn’t asked', () => {
    const { mended, asked } = page(() => {
      throw new Error('something else');
    });
    expect(() => mended('Name?')).toThrow('something else');
    expect(asked).toEqual([]);
  });

  it('an Electron that stops refusing: its own answers, and nothing of Chord’s is asked', () => {
    const { mended, asked } = page((message: unknown) => `Electron’s answer to ${String(message)}`);
    expect(mended('Name?')).toBe('Electron’s answer to Name?');
    expect(asked).toEqual([]);
  });

  it('reads as built-in: a Proxy of what was there, with its name and length', () => {
    const { mended } = page(refuses());
    expect([typeof mended, mended.name, mended.length]).toEqual(['function', 'prompt', 0]);
  });

  it('in a frame: what was there until Electron’s is assigned, which is mended as it comes; then a data property, as at the top', () => {
    const chromiumsOwn = function prompt() {};
    const { mended, asked, beforeElectrons, descriptor } = page(refuses(), 'frame', chromiumsOwn);
    expect(beforeElectrons).toBe(chromiumsOwn);
    expect(mended('Name?', 'x')).toBe('answer to Name?');
    expect(asked).toEqual([['Name?', 'x']]);
    expect(descriptor).toEqual({ value: mended, writable: true, enumerable: true, configurable: true });
  });

  it.each(['top', 'frame'] as const)('a page’s own prompt, set after: its own (%s)', (where) => {
    expect(page(refuses(), where).theirsStays).toBe(true);
  });

  it('none there (a page with no prompt): nothing is put there', () => {
    const { mended } = page(undefined);
    expect(mended).toBeUndefined();
  });
});

describe('chromiumsPrompt', () => {
  const frame = (answer: (code: string) => unknown, sync = true) => {
    const runs: [number, string][] = [];
    return {
      runs,
      executeJavaScriptInIsolatedWorld(worldId: number, scripts: { code: string }[], _gesture?: boolean, callback?: (result: unknown, error: unknown) => void) {
        runs.push([worldId, scripts[0]!.code]);
        const result = answer(scripts[0]!.code);
        if (sync) callback?.(result, undefined);
        else setTimeout(() => callback?.(result, undefined), 0);
        return Promise.resolve(result);
      },
    };
  };

  it('runs Chromium’s prompt in its own world, the words as strings, and gives its answer back', () => {
    const f = frame(() => 'typed');
    expect(chromiumsPrompt(f, 'Name?', 'x')).toBe('typed');
    expect(f.runs).toEqual([[PROMPT_WORLD, '[].reduce((w, i) => w[i], window).prompt("Name?", "x")']]);
  });

  it('a frame of the page’s own: found by its way from this frame', () => {
    const f = frame(() => 'typed');
    expect(chromiumsPrompt(f, 'Name?', 'x', '0.2')).toBe('typed');
    const code = f.runs[0]![1];
    expect(code).toBe('[0,2].reduce((w, i) => w[i], window).prompt("Name?", "x")');
    const frames = [{}, {}, { prompt: (...a: unknown[]) => a }];
    expect(new Function('window', `return ${code}`)([frames])).toEqual(['Name?', 'x']);
  });

  it.each([['a'], ['0.'], ['.0'], ['-1'], ['0,1'], ['1e3'], ['12345'], [Array(33).fill('0').join('.')], [3 as unknown as string]])('a way that isn’t one: nothing run, a cancel (%s)', (way) => {
    const f = frame(() => 'typed');
    expect(chromiumsPrompt(f, 'Name?', 'x', way)).toBeNull();
    expect(f.runs).toEqual([]);
  });

  it('words that look like code stay words', () => {
    const f = frame(() => null);
    const words = '"); alert(1); (" </script>';
    chromiumsPrompt(f, words, words);
    const code = f.runs[0]![1];
    expect(code).toBe(`[].reduce((w, i) => w[i], window).prompt(${JSON.stringify(words)}, ${JSON.stringify(words)})`);
    // The code it runs, read back: a call with exactly those two strings.
    expect(new Function('window', `return ${code}`)({ prompt: (...a: unknown[]) => a })).toEqual([words, words]);
  });

  it.each([
    ['cancelled', null, null],
    ['an empty answer', '', ''],
    ['anything that isn’t a string', 3, null],
  ])('%s', (_what, answer, expected) => {
    expect(chromiumsPrompt(frame(() => answer), 'Name?', '')).toBe(expected);
  });

  it('an answer that comes later, or a run that fails, is a cancel', () => {
    expect(chromiumsPrompt(frame(() => 'late', false), 'Name?', '')).toBeNull();
    const failing = { executeJavaScriptInIsolatedWorld: () => Promise.reject(new Error('gone')) };
    expect(chromiumsPrompt(failing, 'Name?', '')).toBeNull();
  });
});
