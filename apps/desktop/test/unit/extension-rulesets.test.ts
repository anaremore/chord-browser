/**
 * Turning on an extension's rulesets from a page of its own (#686): the real ExtensionHost and ExtensionPages, with
 * Electron's view standing in. The page's script runs here as written, on a stand-in `chrome`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The pages opened: what each loaded, whether it's closed, and how its script's `chrome` answers. */
const pages = vi.hoisted(() => ({ opened: [] as { url: string; closed: boolean; did: string[] }[], attach: (() => undefined) as () => void, hold: null as null | { step: string; until: Promise<void> }, chrome: {} as unknown, load: (async () => undefined) as () => Promise<void> }));
vi.mock('electron', () => ({
  app: { isPackaged: true },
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
          sendCommand: async (method: string) => {
            page.did.push(method);
            if (pages.hold?.step === method || (pages.hold?.step === 'attach' && method === 'Network.enable')) await pages.hold.until;
          },
        },
        loadURL: (url: string) => {
          page.did.push(url);
          if (pages.hold?.step === (url === 'about:blank' ? url : 'the page')) return pages.hold.until;
          return url === 'about:blank' ? Promise.resolve() : ((page.url = url), Promise.race([pages.load(), destroyed]));
        },
        executeJavaScript: (code: string) => Promise.race([(0, eval)(`(function (chrome) { const globalThis = { chrome }; return ${code}; })`)(pages.chrome) as Promise<unknown>, destroyed]),
      };
    }
  },
}));
const proxy = vi.hoisted(() => ({ waiting: null as Promise<void> | null }));
vi.mock('../../src/main/proxy', () => ({ proxies: { takenOrHeld: () => proxy.waiting } }));
vi.mock('@chord/chrome-extensions', () => ({ ElectronChromeExtensions: class { on() {} } }));
const { ExtensionHost, PRESET_MS } = await import('../../src/main/extensions/host');

/** Chromium's side: which ids it refuses, and what's on. */
function chromium(refuses: Record<string, string> = {}) {
  const on = new Set<string>();
  const calls: string[][] = [];
  pages.chrome = {
    declarativeNetRequest: {
      getEnabledRulesets: async () => [...on],
      updateEnabledRulesets: async ({ enableRulesetIds = [], disableRulesetIds = [] }: { enableRulesetIds?: string[]; disableRulesetIds?: string[] }) => {
        calls.push([...enableRulesetIds, ...disableRulesetIds.map((id) => `-${id}`)]);
        const bad = enableRulesetIds.find((id) => refuses[id]);
        if (bad) throw new Error(refuses[bad]);
        for (const id of enableRulesetIds) on.add(id);
        for (const id of disableRulesetIds) on.delete(id);
      },
    },
  };
  return { on, calls, refuses };
}
/** The extension's own empty page, with its worker left out first. */
const PAGE = { url: 'chrome-extension://ext/_generated_background_page.html', closed: true, did: ['about:blank', 'Network.enable', 'Network.setBypassServiceWorker', 'chrome-extension://ext/_generated_background_page.html'] };
/** Those still refused, as the host said after each answer. */
const told: string[][] = [];
const set = (refused: string[]) => void told.push(refused);
const SECONDS = (n: number) => Date.now() + n * 1_000;
const host = () => new ExtensionHost('default', { extensions: { on: () => undefined } } as never, 'unused', {} as never);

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
  it('exactly the manifest’s: those on, any other off, in one call, from an empty page of its own with its worker left out, which is closed after', async () => {
    const c = chromium();
    c.on.add('chosen').add('a');
    expect(await host().setRulesets('ext', { enable: ['a', 'b'], how: 'exactly', others: ['chosen', 'never-on'], set })).toBe(true);
    expect(c.calls).toEqual([['a', 'b', '-chosen', '-never-on']]);
    expect([...c.on].sort()).toEqual(['a', 'b']);
    expect(told).toEqual([[]]);
    expect(pages.opened).toEqual([PAGE]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('those on in the version before are taken first, each until Chromium has its new file; then exactly the manifest’s', async () => {
    const c = chromium({ chosen: 'Internal error.' });
    // Chromium's own way with a changed file: refused once, then taken.
    const { declarativeNetRequest: dnr } = pages.chrome as { declarativeNetRequest: { updateEnabledRulesets(o: { enableRulesetIds?: string[] }): Promise<void> } };
    const update = dnr.updateEnabledRulesets;
    dnr.updateEnabledRulesets = async (o) => update(o).finally(() => void delete c.refuses['chosen']);
    expect(await host().setRulesets('ext', { enable: ['a'], how: 'exactly', others: ['chosen'], before: ['chosen'], set })).toBe(true);
    expect(c.calls).toEqual([['chosen'], ['chosen'], ['a', '-chosen']]);
    expect([...c.on]).toEqual(['a']);
  });

  it('one refused: the others still go on; it’s asked for again by itself until the deadline, and why is said once', async () => {
    const c = chromium({ b: 'Too many rules' });
    c.on.add('chosen');
    const done = host().setRulesets('ext', { enable: ['a', 'b', 'c'], how: 'exactly', others: ['chosen', 'its-own'], deadline: SECONDS(5), set });
    await vi.advanceTimersByTimeAsync(100);
    // What the extension does from the first answer on is its own.
    c.on.add('its-own');
    c.on.delete('a');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await done).toBe(false);
    expect([...c.on].sort()).toEqual(['c', 'its-own']);
    expect(told.every((refused) => refused.join() === 'b')).toBe(true);
    expect(told.length).toBeGreaterThan(1);
    expect(pages.opened.every((p) => p.closed)).toBe(true);
    expect(warn.mock.calls).toEqual([['Extension ext: its rulesets aren’t all on: b: Too many rules']]);
  });

  it('with no deadline, one try', async () => {
    chromium({ a: 'Too many rules' });
    expect(await host().setRulesets('ext', { enable: ['a'], how: 'add', set })).toBe(false);
    expect(told).toEqual([['a']]);
    expect(pages.opened.length).toBe(1);
  });

  it('refused for a moment (its rules not indexed yet): tried again, and on', async () => {
    const c = chromium({ a: 'Internal error' });
    const done = host().setRulesets('ext', { enable: ['a'], how: 'add', deadline: SECONDS(5), set });
    await vi.advanceTimersByTimeAsync(100);
    delete c.refuses['a'];
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await done).toBe(true);
    expect([...c.on]).toEqual(['a']);
    expect(told).toEqual([['a'], []]);
  });

  it('its page has no declarativeNetRequest: all refused, never counted as on', async () => {
    pages.chrome = {};
    expect(await host().setRulesets('ext', { enable: ['a', 'b'], how: 'exactly', set })).toBe(false);
    expect(told).toEqual([['a', 'b']]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('its page can’t load: false at its deadline, never thrown', async () => {
    chromium();
    pages.load = async () => Promise.reject(new Error('ERR_BLOCKED_BY_CLIENT'));
    const done = host().setRulesets('ext', { enable: ['a'], how: 'exactly', deadline: SECONDS(1), set });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await done).toBe(false);
  });

  it('its worker can’t be left out: its page is never loaded, and that’s said', async () => {
    chromium();
    pages.attach = () => {
      throw new Error('Debugger is already attached');
    };
    const done = host().setRulesets('ext', { enable: ['a'], how: 'exactly', deadline: SECONDS(1), set });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await done).toBe(false);
    expect(pages.opened.every((p) => p.url === '' && p.closed)).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('its page never answers: closed at its own limit', async () => {
    chromium();
    pages.load = () => new Promise(() => undefined);
    const done = host().setRulesets('ext', { enable: ['a'], how: 'exactly', deadline: SECONDS(1), set });
    await vi.advanceTimersByTimeAsync(21_000);
    expect(await done).toBe(false);
    expect(pages.opened).toEqual([PAGE]);
  });

  it('only if it has none on: with one on already, nothing changes; and just after a load, when Chromium can say none at first, it’s asked until it’s sure', async () => {
    const c = chromium();
    c.on.add('its-own');
    const { declarativeNetRequest: dnr } = pages.chrome as { declarativeNetRequest: { getEnabledRulesets(): Promise<string[]> } };
    const really = dnr.getEnabledRulesets;
    let looks = 0;
    dnr.getEnabledRulesets = async () => (++looks < 4 ? [] : really());
    const first = host().setRulesets('ext', { enable: ['a'], how: 'ifNone', set });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await first).toBe(true);
    expect(c.calls).toEqual([]);
    expect(told).toEqual([[]]);
    looks = 0;
    const asked = host().enabledRulesets('ext');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await asked).toEqual(['its-own']);
    c.on.clear();
    const second = host().setRulesets('ext', { enable: ['a'], how: 'ifNone', set });
    await vi.advanceTimersByTimeAsync(2_500);
    expect(await second).toBe(true);
    expect([...c.on]).toEqual(['a']);
  });

  it('what’s on: none is an answer, and not being able to ask is another', async () => {
    chromium();
    const none = host().enabledRulesets('ext');
    await vi.advanceTimersByTimeAsync(2_500);
    expect(await none).toEqual([]);
    pages.load = async () => Promise.reject(new Error('ERR_FAILED'));
    expect(await host().enabledRulesets('ext')).toBeNull();
    pages.load = async () => undefined;
    pages.chrome = {};
    expect(await host().enabledRulesets('ext')).toBeNull();
  });

  it('a stand-in: loaded for the call and taken out again, even if it fails; one of another ID is never asked', async () => {
    const c = chromium({ b: 'Too many rules' });
    const loaded = new Map<string, { id: string; path: string }>();
    const did: string[] = [];
    let as = 'ext';
    const session = {
      extensions: {
        on: () => undefined,
        loadExtension: async (path: string) => {
          const ext = { id: as, path };
          loaded.set(as, ext);
          did.push(`load ${path}`);
          return ext;
        },
        getExtension: (id: string) => loaded.get(id) ?? null,
        removeExtension: (id: string) => (loaded.delete(id), did.push(`out ${id}`)),
      },
    };
    const h = new ExtensionHost('default', session as never, 'unused', {} as never);
    expect(await h.presetRulesets('ext', '/stand-in', { enable: ['a', 'b'], others: [] })).toEqual(['b']);
    expect([...c.on]).toEqual(['a']);
    expect(did).toEqual(['load /stand-in', 'out ext']);
    pages.load = async () => Promise.reject(new Error('ERR_FAILED'));
    expect(await h.presetRulesets('ext', '/stand-in', { enable: ['a'], others: [] })).toBeNull();
    expect(loaded.size).toBe(0);
    // Its session's proxy not in place yet: not loaded until it is (#468).
    let taken: () => void = () => undefined;
    proxy.waiting = new Promise((resolve) => (taken = resolve));
    pages.load = async () => undefined;
    did.length = 0;
    const waiting = h.presetRulesets('ext', '/stand-in', { enable: ['a'], others: [] });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(did).toEqual([]);
    taken();
    expect(await waiting).toEqual([]);
    proxy.waiting = null;
    // Never answering: given up on in time, and out.
    pages.load = () => new Promise(() => undefined);
    const stuck = h.presetRulesets('ext', '/stand-in', { enable: ['a'], others: [] });
    await vi.advanceTimersByTimeAsync(PRESET_MS);
    expect(await stuck).toBeNull();
    expect(loaded.size).toBe(0);
    expect(pages.opened.every((p) => p.closed)).toBe(true);
    pages.load = async () => undefined;
    as = 'another';
    const opened = pages.opened.length;
    expect(await h.presetRulesets('ext', '/stand-in', { enable: ['a'], others: [] })).toBeNull();
    expect(pages.opened.length).toBe(opened);
    expect(loaded.size).toBe(0);
  });

  it('#690 r2, B1: given up on at any step: its page is closed, and nothing is asked in it once the real version is in', async () => {
    for (const step of ['about:blank', 'attach', 'Network.setBypassServiceWorker', 'the page'] as const) {
      const c = chromium();
      const loaded = new Map<string, { id: string; path: string }>();
      const session = {
        extensions: {
          on: () => undefined,
          loadExtension: async (path: string) => (loaded.set('ext', { id: 'ext', path }), loaded.get('ext')),
          getExtension: (id: string) => loaded.get(id) ?? null,
          getAllExtensions: () => [...loaded.values()],
          removeExtension: (id: string) => loaded.delete(id),
        },
      };
      const h = new ExtensionHost('default', session as never, 'unused', {} as never);
      let goOn: () => void = () => undefined;
      pages.hold = { step, until: new Promise((resolve) => (goOn = resolve)) };
      const opened = pages.opened.length;
      const preset = h.presetRulesets('ext', '/stand-in', { enable: ['a'], others: ['chosen'] });
      await vi.advanceTimersByTimeAsync(1_000);
      // While it's in, it's nobody's extension (N3).
      expect([h.get('ext'), h.all()]).toEqual([null, []]);
      await vi.advanceTimersByTimeAsync(PRESET_MS);
      expect(await preset, step).toBeNull();
      const [page] = pages.opened.slice(opened);
      expect(page!.closed, step).toBe(true);
      // The real one loads, and its worker puts back what was chosen; then the slow step answers.
      await h.load('/real');
      c.on.add('chosen');
      expect(h.get('ext')).toMatchObject({ path: '/real' });
      goOn();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(c.calls, step).toEqual([]);
      expect([...c.on], step).toEqual(['chosen']);
      expect(pages.opened.length, step).toBe(opened + 1);
      pages.hold = null;
    }
  });

  it('quitting: the page open now is closed, and none is opened after', async () => {
    chromium();
    pages.load = () => new Promise(() => undefined);
    const h = host();
    const done = h.setRulesets('ext', { enable: ['a'], how: 'exactly', deadline: SECONDS(5), set });
    await vi.advanceTimersByTimeAsync(0);
    expect(pages.opened).toEqual([{ ...PAGE, closed: false }]);
    h.closePages();
    expect(pages.opened[0]!.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await done).toBe(false);
    expect(pages.opened.length).toBe(1);
  });
});
