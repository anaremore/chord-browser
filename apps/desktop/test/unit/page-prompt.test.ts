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
  const globals = globalThis as unknown as { prompt?: unknown; top?: unknown; document?: unknown };
  const before = Object.getOwnPropertyDescriptor(globalThis, 'prompt');
  globals.top = where === 'top' ? globalThis : {};
  // The page's document, kept: a prompt kept after it's gone asks nothing.
  globals.document ??= {};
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

/**
 * Blank frames, as each is put in the page (#923 r4, S3): the page and its frames are stood in for, each with what
 * mendPrompt holds of a window's own (its getters, its addEventListener), and a frame's `load` is fired as Chromium does.
 */
describe('a blank frame’s prompt()', () => {
  type Listener = (event: { target: unknown }) => void;
  interface Doc {
    loads: Listener[];
  }
  /** Each time a frame's or an object's window is asked for. */
  const reads: string[] = [];
  /** What every stand-in window has of its own; the getters read the stand-in element's fields, as Chromium's only of their own kind. */
  const shared = {
    EventTarget: {
      prototype: {
        addEventListener(this: Doc, type: string, listener: Listener, capture: boolean) {
          expect([type, capture]).toEqual(['load', true]);
          this.loads.push(listener);
        },
      },
    },
    Element: { prototype: Object.defineProperty({}, 'localName', { get: function (this: { tag: string }) { return this.tag; } }) },
    HTMLIFrameElement: {
      prototype: Object.defineProperty({}, 'contentWindow', {
        get: function (this: { tag: string; win: unknown }) {
          reads.push(this.tag);
          if (this.tag !== 'iframe') throw new TypeError('Illegal invocation');
          return this.win;
        },
      }),
    },
    // Each its own, as Chromium's: one's getter on another's element finds nothing.
    HTMLObjectElement: {
      prototype: Object.defineProperty({}, 'contentWindow', {
        get: function (this: { tag: string; objectWin: unknown }) {
          reads.push(this.tag);
          if (this.tag !== 'object') throw new TypeError('Illegal invocation');
          return this.objectWin;
        },
      }),
    },
  };
  type Win = Record<string | number, unknown> & { document: Doc; location: { href: string; protocol: string; pathname: string }; prompt: unknown };
  /** A Location's fields, as Chromium's give them. */
  const where = (href: string) => {
    const url = new URL(href);
    return { href, protocol: url.protocol, pathname: url.pathname };
  };
  const win = (calls: unknown[][], href = 'about:blank'): Win => ({ ...shared, Proxy, TypeError, WeakSet, top: {}, document: { loads: [] }, location: where(href), prompt: refuses(calls) });
  /** A frame put in `parent`: its `load`, as it comes. */
  const put = (parent: { document: Doc }, child: unknown, tag = 'iframe') => {
    for (const load of parent.document.loads) load({ target: tag === 'object' ? { tag, objectWin: child } : { tag, win: child } });
  };

  /** The page, with `frames` as its window's; `body` runs with it mended, and everything is put back after. */
  function withPage(frames: unknown[], body: (top: Win, asked: unknown[][], electrons: unknown[][]) => void) {
    const g = globalThis as unknown as Record<string | number, unknown>;
    const keys = [...Object.keys(shared), 'document', 'location', 'top', 'prompt', ...frames.map((_f, i) => i), frames.length];
    const before = keys.map((key) => [key, Object.getOwnPropertyDescriptor(g, key)] as const);
    const asked: unknown[][] = [];
    const electrons: unknown[][] = [];
    try {
      Object.assign(g, shared, { document: { loads: [] }, location: { href: 'https://example.com/' }, top: g, prompt: refuses(electrons) });
      frames.forEach((frame, i) => (g[i] = frame));
      mendPrompt(ELECTRON_REFUSES, (message, text, way) => {
        asked.push([message, text, way]);
        return `answer to ${message}`;
      });
      body(g as unknown as Win, asked, electrons);
    } finally {
      for (const [key, descriptor] of before) {
        if (descriptor) Object.defineProperty(g, key, descriptor);
        else delete g[key];
      }
    }
  }
  const call = (w: Win, ...args: unknown[]) => (w.prompt as Prompt)(...args);

  it('the page’s second frame: asked for frame 1; Electron’s asked once', () => {
    const calls: unknown[][] = [];
    const other = win([]);
    const child = win(calls);
    withPage([other, child], (top, asked) => {
      put(top, child);
      expect([call(child, 'a', 'b'), call(child, 'c')]).toEqual(['answer to a', 'answer to c']);
      expect(asked).toEqual([
        ['a', 'b', '1'],
        ['c', '', '1'],
      ]);
      expect(calls).toHaveLength(1);
      // One never put in this way keeps Electron's.
      expect(() => call(other)).toThrow(ELECTRON_REFUSES);
    });
  });

  it('a blank frame in a blank frame: asked for frame 0 of frame 1', () => {
    const child = win([]);
    const grandchild = win([]);
    child[0] = grandchild;
    withPage([win([]), child], (top, asked) => {
      put(top, child);
      put(child, grandchild);
      expect(call(grandchild, 'deep')).toBe('answer to deep');
      expect(asked).toEqual([['deep', '', '1.0']]);
    });
  });

  it('an object’s: mended too', () => {
    const child = win([]);
    withPage([child], (top, asked) => {
      put(top, child, 'object');
      expect(call(child, 'o')).toBe('answer to o');
      expect(asked).toEqual([['o', '', '0']]);
    });
  });

  it('its way found after its words are read: a frame moved by them is asked where it is then', () => {
    const child = win([]);
    const other = win([]);
    withPage([child, other], (top, asked) => {
      put(top, child);
      const g = globalThis as unknown as Win;
      const moving = {
        toString() {
          g[0] = other;
          g[1] = child;
          return 'moved';
        },
      };
      expect(call(child, moving)).toBe('answer to moved');
      expect(asked).toEqual([['moved', '', '1']]);
    });
  });

  it('a frame no longer among the page’s: a cancel, and nothing asked', () => {
    const child = win([]);
    withPage([child], (top, asked) => {
      put(top, child);
      delete (globalThis as unknown as Win)[0];
      expect(call(child, 'gone')).toBeNull();
      expect(asked).toEqual([]);
    });
  });

  it('a frame whose parent is gone: a cancel, and nothing asked', () => {
    const child = win([]);
    const grandchild = win([]);
    child[0] = grandchild;
    withPage([child], (top, asked) => {
      put(top, child);
      put(child, grandchild);
      delete (globalThis as unknown as Win)[0];
      expect(call(grandchild, 'gone')).toBeNull();
      expect(asked).toEqual([]);
    });
  });

  it.each([
    ['about:blank?x', true],
    ['about:blank#x', true],
    ['about:blankx', false],
    ['about:blank/x', false],
    ['https://example.com/', false],
    ['https://blank/', false],
    ['data:blank', false],
    ['about:srcdoc', false],
  ])('a frame at %s: mended, %s', (href, is) => {
    const calls: unknown[][] = [];
    const child = win(calls, href);
    const electrons = child.prompt;
    withPage([child], (top) => {
      put(top, child);
      expect(child.prompt === electrons).toBe(!is);
    });
  });

  it.each(['img', 'script', 'embed', 'frame'])('a %s’s load: nothing looked into', (tag) => {
    const child = win([]);
    const electrons = child.prompt;
    withPage([child], (top) => {
      reads.length = 0;
      put(top, child, tag);
      expect([child.prompt === electrons, reads]).toEqual([true, []]);
    });
  });

  it('the page’s own RegExp changed: blank frames found as ever, without it (r5, N2)', () => {
    const child = win([]);
    const { test, exec } = RegExp.prototype;
    withPage([child], (top, asked) => {
      try {
        RegExp.prototype.test = () => false;
        RegExp.prototype.exec = () => null;
        put(top, child);
      } finally {
        RegExp.prototype.test = test;
        RegExp.prototype.exec = exec;
      }
      expect(call(child, 'still')).toBe('answer to still');
      expect(asked).toEqual([['still', '', '0']]);
    });
  });

  it('a frame’s load again, for the same document: not mended again', () => {
    const calls: unknown[][] = [];
    const child = win(calls);
    withPage([child], (top, asked) => {
      put(top, child);
      const mended = child.prompt;
      put(top, child);
      expect(child.prompt).toBe(mended);
      expect(top.document.loads).toHaveLength(1);
      expect(child.document.loads).toHaveLength(1);
      call(child, 'once');
      expect([calls.length, asked]).toEqual([1, [['once', '', '0']]]);
    });
  });

  it('a frame’s load for a new document: mended for that one', () => {
    const child = win([]);
    withPage([child], (top, asked) => {
      put(top, child);
      const old = child.prompt;
      child.document = { loads: [] };
      child.prompt = refuses([]);
      put(top, child);
      expect(child.prompt).not.toBe(old);
      expect(call(child, 'new')).toBe('answer to new');
      expect(asked).toEqual([['new', '', '0']]);
    });
  });

  it('kept after its frame moved on to another document, or another site’s: a cancel, and neither Electron’s nor Chromium’s asked', () => {
    const calls: unknown[][] = [];
    const child = win(calls);
    withPage([child], (top, asked) => {
      put(top, child);
      const kept = child.prompt as Prompt;
      child.document = { loads: [] };
      expect(kept('there?')).toBeNull();
      Object.defineProperty(child, 'document', {
        get: () => {
          throw new Error('Blocked a frame from accessing a cross-origin frame.');
        },
      });
      expect(kept('there?')).toBeNull();
      expect([calls, asked]).toEqual([[], []]);
    });
  });

  it('a frame below the top, with preloads of its own: its prompt mended, but its blank frames not watched for (perf, #923)', () => {
    const g = globalThis as unknown as Record<string, unknown>;
    withPage([], (top) => {
      top.document.loads.length = 0;
      g['top'] = {};
      mendPrompt(ELECTRON_REFUSES, () => 'answer');
      expect(top.document.loads).toEqual([]);
      g['top'] = g;
    });
  });

  it('the page’s own, kept after it moved on: a cancel, Electron’s not asked', () => {
    withPage([], (top, asked, electrons) => {
      const kept = top.prompt as Prompt;
      expect(kept('here')).toBe('answer to here');
      top.document = { loads: [] };
      expect(kept('there?')).toBeNull();
      expect([electrons.length, asked]).toEqual([1, [['here', '', '']]]);
    });
  });
});
