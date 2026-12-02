/**
 * Turning on an extension's rulesets from a page of its own (#686): the real ExtensionHost and ExtensionPages, with
 * Electron's view standing in. The page's script runs here as written, on a stand-in `chrome`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The pages opened: what each loaded, whether it's closed, and how its script's `chrome` answers. */
const pages = vi.hoisted(() => ({ opened: [] as { url: string; closed: boolean; did: string[] }[], attach: (() => undefined) as () => void, chrome: {} as unknown, load: (async () => undefined) as () => Promise<void> }));
vi.mock('electron', () => ({
  WebContentsView: class {
    readonly webContents: unknown;
    constructor() {
      const page = { url: '', closed: false, did: [] as string[] };
      pages.opened.push(page);
      let gone: (e: Error) => void = () => undefined;
      const destroyed = new Promise<never>((_, reject) => (gone = reject));
      destroyed.catch(() => undefined);
      this.webContents = {
        isDestroyed: () => page.closed,
        close: () => ((page.closed = true), gone(new Error('the page went'))),
        debugger: {
          attach: () => pages.attach(),
          sendCommand: async (method: string) => void page.did.push(method),
        },
        loadURL: (url: string) => {
          page.did.push(url);
          return url === 'about:blank' ? Promise.resolve() : ((page.url = url), Promise.race([pages.load(), destroyed]));
        },
        executeJavaScript: (code: string) => Promise.race([(0, eval)(`(function (chrome) { const globalThis = { chrome }; return ${code}; })`)(pages.chrome) as Promise<unknown>, destroyed]),
      };
    }
  },
}));
vi.mock('../../src/main/proxy', () => ({ proxies: { takenOrHeld: () => null } }));
vi.mock('@chord/chrome-extensions', () => ({ ElectronChromeExtensions: class { on() {} } }));
const { ExtensionHost } = await import('../../src/main/extensions/host');

/** Chromium's side: which ids it refuses, and what's on. */
function chromium(refuses: Record<string, string> = {}) {
  const on = new Set<string>();
  const calls: string[][] = [];
  pages.chrome = {
    declarativeNetRequest: {
      getEnabledRulesets: async () => [...on],
      updateEnabledRulesets: async ({ enableRulesetIds }: { enableRulesetIds: string[] }) => {
        calls.push(enableRulesetIds);
        const bad = enableRulesetIds.find((id) => refuses[id]);
        if (bad) throw new Error(refuses[bad]);
        for (const id of enableRulesetIds) on.add(id);
      },
    },
  };
  return { on, calls, refuses };
}
/** The extension's own empty page, with its worker left out first. */
const PAGE = { url: 'chrome-extension://ext/_generated_background_page.html', closed: true, did: ['about:blank', 'Network.enable', 'Network.setBypassServiceWorker', 'chrome-extension://ext/_generated_background_page.html'] };
/** Which went on, as the host said. */
const told: string[][] = [];
const on = (ids: string[]) => void told.push(ids);
const host = () => new ExtensionHost('default', { extensions: {} } as never, 'unused', {} as never);

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers();
  pages.opened.length = 0;
  told.length = 0;
  pages.load = async () => undefined;
  pages.attach = () => undefined;
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  warn.mockRestore();
});

describe('an extension’s rulesets (#686)', () => {
  it('all on in one call, from an empty page of its own with its worker left out, which is closed after', async () => {
    const c = chromium();
    expect(await host().enableStaticRulesets('ext', ['a', 'b'], { on })).toBe(true);
    expect(c.calls).toEqual([['a', 'b']]);
    expect([...c.on]).toEqual(['a', 'b']);
    expect(told).toEqual([['a', 'b']]);
    expect(pages.opened).toEqual([PAGE]);
    expect(warn).not.toHaveBeenCalled();
    // None asked for: no page.
    expect(await host().enableStaticRulesets('ext', [], { on })).toBe(true);
    expect(pages.opened.length).toBe(1);
  });

  it('one refused: the others still go on; it answers false at its deadline, and says why once, however often it tries', async () => {
    const c = chromium({ b: 'Too many rules' });
    const done = host().enableStaticRulesets('ext', ['a', 'b', 'c'], { deadline: Date.now() + 5_000, on });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await done).toBe(false);
    expect([...c.on]).toEqual(['a', 'c']);
    // Asked for again by itself: the others are the extension's own from here.
    expect(told).toEqual([['a', 'c']]);
    expect(c.calls.slice(4).flat().every((r) => r === 'b')).toBe(true);
    expect(pages.opened.length).toBeGreaterThan(1);
    expect(pages.opened.every((p) => p.closed)).toBe(true);
    expect(warn.mock.calls).toEqual([['Extension ext: its rulesets aren’t all on: b: Too many rules']]);
  });

  it('refused for a moment (its rules not indexed yet): tried again, and on', async () => {
    const c = chromium({ a: 'Internal error' });
    const done = host().enableStaticRulesets('ext', ['a'], { deadline: Date.now() + 5_000, on });
    await vi.advanceTimersByTimeAsync(100);
    delete c.refuses['a'];
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await done).toBe(true);
    expect([...c.on]).toEqual(['a']);
  });

  it('its page can’t load: false at its deadline, never thrown', async () => {
    chromium();
    pages.load = async () => Promise.reject(new Error('ERR_BLOCKED_BY_CLIENT'));
    const done = host().enableStaticRulesets('ext', ['a'], { deadline: Date.now() + 1_000, on });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await done).toBe(false);
  });

  it('its worker can’t be left out: its page is never loaded, and that’s said', async () => {
    chromium();
    pages.attach = () => {
      throw new Error('Debugger is already attached');
    };
    const done = host().enableStaticRulesets('ext', ['a'], { deadline: Date.now() + 1_000, on });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await done).toBe(false);
    expect(pages.opened.every((p) => p.url === '' && p.closed)).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('its page never answers: closed at its own limit', async () => {
    chromium();
    pages.load = () => new Promise(() => undefined);
    const done = host().enableStaticRulesets('ext', ['a'], { deadline: Date.now() + 1_000, on });
    await vi.advanceTimersByTimeAsync(21_000);
    expect(await done).toBe(false);
    expect(pages.opened).toEqual([PAGE]);
  });

  it('only if it has none on: with one on already, nothing changes, and it isn’t asked about again', async () => {
    const c = chromium();
    c.on.add('its-own');
    expect(await host().enableStaticRulesets('ext', ['a'], { ifNone: true, on })).toBe(true);
    expect(c.calls).toEqual([]);
    expect(told).toEqual([['a']]);
    c.on.clear();
    expect(await host().enableStaticRulesets('ext', ['a'], { ifNone: true, on })).toBe(true);
    expect([...c.on]).toEqual(['a']);
  });

  it('quitting: the page open now is closed, and none is opened after', async () => {
    chromium();
    pages.load = () => new Promise(() => undefined);
    const h = host();
    const done = h.enableStaticRulesets('ext', ['a'], { deadline: Date.now() + 5_000, on });
    await vi.advanceTimersByTimeAsync(0);
    expect(pages.opened).toEqual([{ ...PAGE, closed: false }]);
    h.closePages();
    expect(pages.opened[0]!.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await done).toBe(false);
    expect(pages.opened.length).toBe(1);
  });
});
