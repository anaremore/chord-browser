/**
 * #606, route 6: the page menu's "Open link in new tab" (and background, and image) opens a fresh tab only from a top
 * frame whose page said it isn't sandboxed, in a tab that isn't a sandboxed popup's. Otherwise from the link's frame,
 * as its own popup (a world of Chord's in a top frame), with a one-shot intent main's window-open handler spends; one
 * never spent, or a frame gone or moved on since the menu opened, opens nothing and says so.
 */
import { EventEmitter } from 'node:events';
import type { ContextMenuParams, WebContents } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ clipboard: {}, Menu: { buildFromTemplate: vi.fn() } }));
vi.mock('../../src/main/platform', () => ({ platform: 'linux' }));
vi.mock('../../src/main/proxy', () => ({ proxies: { holding: () => false } }));

const { attachContextMenu, observeContextMenusForTests } = await import('../../src/main/context-menu');
const { hearSandboxReports, isMenuIntent, refuseMenuIntent, takeMenuIntent, topIsClean } = await import('../../src/main/menu-open');

/** The window.open the menu ran, and what main's handler hears of it: its address, its name (the nonce), its features. */
/** The menu's window.open: its address, '_blank', and its features (noopener and its nonce, #613 r2). */
const OPEN = /^void window\.open\(("[^"]+"), '_blank', "(noopener,chord-menu-[0-9a-f-]{36})"\)$/;
const heard = (code: string) => {
  const m = OPEN.exec(code)!;
  return { url: JSON.parse(m[1]!) as string, frameName: '', features: m[2]! };
};

const CLEAN = "Failed to set the 'domain' property on 'Document': '' is an empty domain.";
const SANDBOXED = "Failed to set the 'domain' property on 'Document': Assignment is forbidden for sandboxed iframes.";
const PAGE = 'https://site.test/page';
const LINK = 'https://other.test/landed';

type Frame = { parent: Frame | null; url: string; detached: boolean; isDestroyed(): boolean; executeJavaScript: ReturnType<typeof vi.fn> };
const frameOf = (parent: Frame | null, url: string): Frame => ({ parent, url, detached: false, isDestroyed: () => false, executeJavaScript: vi.fn(async () => undefined) });

function page({ marked = false, report = { domain: CLEAN, opaque: false, web: true, url: PAGE } as Record<string, unknown> | null } = {}) {
  const top = frameOf(null, PAGE);
  const inner = frameOf(top, 'https://site.test/inner');
  const ipc = new EventEmitter();
  const contents = Object.assign(new EventEmitter(), {
    mainFrame: top,
    ipc,
    isDestroyed: () => false,
    navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    executeJavaScriptInIsolatedWorld: vi.fn(async () => undefined),
  });
  hearSandboxReports(contents as unknown as WebContents);
  if (report) ipc.emit('page:sandbox', { senderFrame: top }, report);
  const deps = {
    surface: 'web' as const,
    inspect: false,
    searchEngine: () => 'google' as const,
    openTab: vi.fn(),
    placement: () => undefined,
    go: vi.fn(),
    reload: vi.fn(),
    marked: () => marked,
    refused: vi.fn(),
    scriptless: vi.fn(),
    peek: { available: () => true, open: vi.fn() },
  };
  attachContextMenu(contents as unknown as WebContents, deps);
  let items: { label: string; choose(): void }[] = [];
  observeContextMenusForTests((_c, seen) => (items = seen));
  const menu = (frame: Frame | null, extra: Partial<ContextMenuParams> = {}) => {
    const params = {
      linkURL: LINK,
      srcURL: '',
      pageURL: PAGE,
      frameURL: frame && frame !== top ? frame.url : '',
      frame,
      mediaType: 'none',
      isEditable: false,
      selectionText: '',
      misspelledWord: '',
      dictionarySuggestions: [],
      editFlags: {},
      x: 0,
      y: 0,
      ...extra,
    } as unknown as ContextMenuParams;
    contents.emit('context-menu', {}, params);
    return items;
  };
  const choose = (seen: { label: string; choose(): void }[], label: string) => seen.find((i) => i.label === label)!.choose();
  return { contents, top, inner, deps, menu, choose };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => vi.useRealTimers());

describe('the page menu’s new-tab links (#606, route 6)', () => {
  it('a clean top frame of a tab that isn’t a popup’s: a fresh tab, as before, and Peek offered', () => {
    const t = page();
    const items = t.menu(t.top);
    expect(items.map((i) => i.label)).toContain('Open link in Peek');
    t.choose(items, 'Open link in new tab');
    expect(t.deps.openTab).toHaveBeenCalledWith(LINK, false);
    expect(t.contents.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
  });

  it.each([
    ['a link in a frame', { frame: 'inner' as const }],
    ['a marked tab’s page', { marked: true }],
    ['a page that said it’s sandboxed', { report: { domain: SANDBOXED, opaque: true, web: true, url: PAGE } }],
    ['a page that hasn’t said', { report: null }],
    ['another document’s report', { report: { domain: CLEAN, opaque: false, web: true, url: 'https://site.test/before' } }],
    ['a report not from the web', { report: { domain: CLEAN, opaque: false, web: false, url: PAGE } }],
  ])('%s: from its frame, never a fresh tab, and no Peek (B2)', async (_what, how) => {
    const t = page({ marked: 'marked' in how ? how.marked : false, ...('report' in how ? { report: how.report } : {}) });
    const frame = 'frame' in how ? t.inner : t.top;
    const items = t.menu(frame);
    expect(items.map((i) => i.label)).not.toContain('Open link in Peek');
    t.choose(items, 'Open link in background tab');
    await settle();
    expect(t.deps.openTab).not.toHaveBeenCalled();
    // A top frame: a world of Chord's (SF7); a frame: its own. With your gesture either way, named by a nonce (N1).
    if (frame === t.top) {
      const [world, scripts, gesture] = t.contents.executeJavaScriptInIsolatedWorld.mock.calls[0] as unknown as [number, { code: string }[], boolean];
      expect([world, gesture, heard(scripts[0]!.code).url]).toEqual([4451, true, LINK]);
    } else {
      const [code, gesture] = t.inner.executeJavaScript.mock.calls[0] as [string, boolean];
      expect([gesture, heard(code).url]).toEqual([true, LINK]);
    }
  });

  it('Open image in new tab goes the same way (SF10)', async () => {
    const t = page();
    t.choose(t.menu(t.inner, { linkURL: '', mediaType: 'image', srcURL: 'https://site.test/pic.png' }), 'Open image in new tab');
    await settle();
    expect(t.deps.openTab).not.toHaveBeenCalled();
    expect(heard(t.inner.executeJavaScript.mock.calls[0]![0] as string).url).toBe('https://site.test/pic.png');
  });

  it('an image not at a web address (data:, blob:): not opened, and said as such, not as limited (N4)', async () => {
    for (const src of ['data:image/png;base64,AAAA', 'blob:https://site.test/1']) {
      const t = page();
      t.choose(t.menu(t.inner, { linkURL: '', mediaType: 'image', srcURL: src }), 'Open image in new tab');
      await settle();
      expect(t.deps.refused).toHaveBeenCalledWith('address');
      expect(t.inner.executeJavaScript).not.toHaveBeenCalled();
    }
  });

  it('the open, spent by main’s handler: nothing said; the intent is one-shot, for its address and its features exactly, its background kept (N1, N2; #613 r2)', async () => {
    const t = page();
    // What main's handler gave for each way the page could ask (asserted outside: a throw in here would be swallowed).
    const seen: [string, unknown][] = [];
    t.inner.executeJavaScript.mockImplementationOnce(async (code: string) => {
      const d = heard(code);
      const contents = t.contents as unknown as WebContents;
      const ask = (what: string, details: typeof d) => seen.push([what, takeMenuIntent(contents, details)]);
      ask('another address', { ...d, url: 'https://elsewhere.test/' });
      ask('no features', { ...d, features: '' });
      ask('noopener alone (another open)', { ...d, features: 'noopener' });
      ask('noopener undone after', { ...d, features: `${d.features},noopener=0` });
      ask('noopener undone before', { ...d, features: d.features.replace('noopener', 'noopener=0') });
      ask('another nonce', { ...d, features: 'noopener,chord-menu-00000000-0000-0000-0000-000000000000' });
      ask('the menu’s', d);
      ask('the menu’s again', d);
    });
    t.choose(t.menu(t.inner), 'Open link in background tab');
    await settle();
    expect(seen).toEqual([
      ['another address', undefined],
      ['no features', undefined],
      ['noopener alone (another open)', undefined],
      ['noopener undone after', undefined],
      ['noopener undone before', undefined],
      ['another nonce', undefined],
      ['the menu’s', { background: true }],
      ['the menu’s again', undefined],
    ]);
    expect(t.deps.refused).not.toHaveBeenCalled();
    expect(t.deps.scriptless).not.toHaveBeenCalled();
  });

  it('never spent (a page that replaced window.open): said as limited (SF5)', async () => {
    const t = page();
    t.inner.executeJavaScript.mockImplementationOnce(async () => 'ran');
    t.choose(t.menu(t.inner), 'Open link in new tab');
    await settle();
    expect(t.deps.refused).toHaveBeenCalledWith('limited');
    expect(t.deps.scriptless).not.toHaveBeenCalled();
  });

  it('a frame whose scripts don’t run (its open never runs): a tab with the strictest mark instead, never “opens nothing” (#613 r1)', async () => {
    const t = page();
    t.inner.executeJavaScript.mockImplementationOnce(async () => {
      throw new Error('Script not run');
    });
    t.choose(t.menu(t.inner), 'Open link in background tab');
    await settle();
    expect(t.deps.scriptless).toHaveBeenCalledWith(LINK, true);
    expect(t.deps.refused).not.toHaveBeenCalled();
    // A top frame (Chord's world always runs) erring, or a frame gone meanwhile: not taken as scriptless.
    const u = page({ marked: true });
    u.contents.executeJavaScriptInIsolatedWorld.mockImplementationOnce(async () => {
      throw new Error('Script not run');
    });
    u.choose(u.menu(u.top), 'Open link in new tab');
    await settle();
    expect(u.deps.scriptless).not.toHaveBeenCalled();
    expect(u.deps.refused).toHaveBeenCalledWith('limited');
    // A frame that moved on (another document) by the time its open erred: not taken as scriptless (#613 r2).
    const v = page();
    v.inner.executeJavaScript.mockImplementationOnce(async () => {
      v.inner.url = 'https://site.test/elsewhere';
      throw new Error('Script not run');
    });
    v.choose(v.menu(v.inner), 'Open link in new tab');
    await settle();
    expect(v.deps.scriptless).not.toHaveBeenCalled();
    expect(v.deps.refused).toHaveBeenCalledWith('limited');
  });

  it('refused by main as it came (an agent’s tab): said as such, never as limited (S4)', async () => {
    const t = page();
    const seen: unknown[] = [];
    t.inner.executeJavaScript.mockImplementationOnce(async (code: string) => {
      seen.push(refuseMenuIntent(t.contents as unknown as WebContents, heard(code), 'agent'));
      seen.push(takeMenuIntent(t.contents as unknown as WebContents, heard(code)));
    });
    t.choose(t.menu(t.inner), 'Open link in new tab');
    await settle();
    expect(seen).toEqual([true, undefined]);
    expect(t.deps.refused).toHaveBeenCalledWith('agent');
    expect(refuseMenuIntent(t.contents as unknown as WebContents, { url: LINK, frameName: '', features: 'noopener' }, 'agent')).toBe(false);
  });

  it('#652 (N2): isMenuIntent tells the menu’s own open without spending it; a look-alike (other features, another address) isn’t one', async () => {
    const t = page();
    const seen: unknown[] = [];
    t.inner.executeJavaScript.mockImplementationOnce(async (code: string) => {
      const details = heard(code);
      seen.push(isMenuIntent(t.contents as unknown as WebContents, details));
      seen.push(isMenuIntent(t.contents as unknown as WebContents, { ...details, features: 'noopener' }));
      seen.push(isMenuIntent(t.contents as unknown as WebContents, { ...details, url: 'https://elsewhere.test/' }));
      // Not spent by the look: the menu's open still takes it.
      seen.push(takeMenuIntent(t.contents as unknown as WebContents, details) !== undefined);
      seen.push(isMenuIntent(t.contents as unknown as WebContents, details));
    });
    t.choose(t.menu(t.inner), 'Open link in new tab');
    await settle();
    expect(seen).toEqual([true, false, false, true, false]);
  });

  it('asked twice while the first is on its way: each its own name; the first’s popup is no longer the menu’s (Opus’s N5)', async () => {
    const t = page();
    let first: ReturnType<typeof heard> | undefined;
    let release!: () => void;
    t.inner.executeJavaScript.mockImplementationOnce((code: string) => {
      first = heard(code);
      return new Promise<void>((done) => (release = done));
    });
    t.choose(t.menu(t.inner), 'Open link in new tab');
    await settle();
    const seen: unknown[] = [];
    t.inner.executeJavaScript.mockImplementationOnce(async (code: string) => {
      const second = heard(code);
      seen.push(second.features !== first!.features);
      seen.push(takeMenuIntent(t.contents as unknown as WebContents, first!));
      seen.push(takeMenuIntent(t.contents as unknown as WebContents, second));
    });
    t.choose(t.menu(t.inner), 'Open link in background tab');
    await settle();
    release();
    await settle();
    // A fresh nonce; the first's no longer the menu's; the second's is.
    expect(seen).toEqual([true, undefined, { background: true }]);
    // The first's open never came as the menu's: said.
    expect(t.deps.refused).toHaveBeenCalledWith('limited');
    expect(t.deps.refused).toHaveBeenCalledTimes(1);
  });

  it('its time up (3 s): not the menu’s any more', async () => {
    vi.useFakeTimers();
    const t = page();
    const seen: unknown[] = [];
    t.inner.executeJavaScript.mockImplementationOnce(async (code: string) => {
      vi.setSystemTime(Date.now() + 3001);
      seen.push(takeMenuIntent(t.contents as unknown as WebContents, heard(code)));
    });
    t.choose(t.menu(t.inner), 'Open link in new tab');
    await vi.advanceTimersByTimeAsync(10);
    expect(seen).toEqual([undefined]);
    expect(t.deps.refused).toHaveBeenCalledWith('limited');
  });

  it('a script that never settles: said once its time is up, and its intent is gone', async () => {
    vi.useFakeTimers();
    const t = page();
    t.inner.executeJavaScript.mockImplementationOnce(() => new Promise(() => undefined));
    t.choose(t.menu(t.inner), 'Open link in new tab');
    await vi.advanceTimersByTimeAsync(3001);
    expect(t.deps.refused).toHaveBeenCalledWith('limited');
    const code = t.inner.executeJavaScript.mock.calls[0]![0] as string;
    expect(takeMenuIntent(t.contents as unknown as WebContents, heard(code))).toBeUndefined();
  });

  it.each([
    ['no frame', (t: ReturnType<typeof page>) => t.menu(null)],
    ['a destroyed frame', (t: ReturnType<typeof page>) => t.menu({ ...t.inner, isDestroyed: () => true })],
    ['a detached frame', (t: ReturnType<typeof page>) => t.menu({ ...t.inner, detached: true })],
    ['a frame on another document since', (t: ReturnType<typeof page>) => t.menu(t.inner, { frameURL: 'https://site.test/was' } as Partial<ContextMenuParams>)],
  ])('%s: nothing opens, and it’s said (B3)', async (_what, open) => {
    const t = page();
    t.choose(open(t), 'Open link in new tab');
    await settle();
    expect(t.deps.refused).toHaveBeenCalledWith('changed');
    expect(t.deps.openTab).not.toHaveBeenCalled();
    expect(t.inner.executeJavaScript).not.toHaveBeenCalled();
    expect(t.contents.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
  });

  it('a report counts from the top frame only, for the document it names', () => {
    const t = page({ report: null });
    t.contents.ipc.emit('page:sandbox', { senderFrame: t.inner }, { domain: CLEAN, opaque: false, web: true, url: PAGE });
    expect(topIsClean(t.contents as unknown as WebContents, PAGE)).toBe(false);
    t.contents.ipc.emit('page:sandbox', { senderFrame: t.top }, { domain: CLEAN, opaque: false, web: true, url: `${PAGE}#a` });
    expect(topIsClean(t.contents as unknown as WebContents, `${PAGE}#b`)).toBe(true);
    expect(topIsClean(t.contents as unknown as WebContents, 'https://site.test/next')).toBe(false);
  });

  it('the same document at another address (pushState): its report moves with it; a frame’s doesn’t move it (#613 r1, S1)', () => {
    const t = page();
    t.contents.emit('did-navigate-in-page', {}, 'https://site.test/route/2', true);
    expect(topIsClean(t.contents as unknown as WebContents, 'https://site.test/route/2')).toBe(true);
    expect(topIsClean(t.contents as unknown as WebContents, PAGE)).toBe(false);
    t.contents.emit('did-navigate-in-page', {}, 'https://site.test/inner#x', false);
    expect(topIsClean(t.contents as unknown as WebContents, 'https://site.test/route/2')).toBe(true);
    // A sandboxed page's report moved stays sandboxed.
    const u = page({ report: { domain: SANDBOXED, opaque: true, web: true, url: PAGE } });
    u.contents.emit('did-navigate-in-page', {}, 'https://site.test/route/2', true);
    expect(topIsClean(u.contents as unknown as WebContents, 'https://site.test/route/2')).toBe(false);
  });

  it('a new top document on its way lets the last one’s report go: never taken for the new one’s, at the same address too (#626 r1)', () => {
    const t = page();
    expect(topIsClean(t.contents as unknown as WebContents, PAGE)).toBe(true);
    // A frame's navigation, or the same document's: the report stays.
    t.contents.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
    t.contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
    expect(topIsClean(t.contents as unknown as WebContents, PAGE)).toBe(true);
    t.contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    expect(topIsClean(t.contents as unknown as WebContents, PAGE)).toBe(false);
    // The new document's own report counts.
    t.contents.ipc.emit('page:sandbox', { senderFrame: t.top }, { domain: CLEAN, opaque: false, web: true, url: PAGE });
    expect(topIsClean(t.contents as unknown as WebContents, PAGE)).toBe(true);
  });

  it('a document that never reported (blob:, about:blank) never takes the last one’s clean report by moving (#613 r2, Fable’s N2)', () => {
    const t = page();
    t.contents.emit('did-navigate', {}, PAGE);
    // A new top document, which sends no report: the clean one is still the last document's.
    t.contents.emit('did-navigate', {}, 'blob:https://site.test/1');
    t.contents.emit('did-navigate-in-page', {}, 'https://site.test/route/3', true);
    expect(topIsClean(t.contents as unknown as WebContents, 'https://site.test/route/3')).toBe(false);
  });

  it.each([
    ['sandboxed, its origin kept (allow-same-origin)', { domain: SANDBOXED, opaque: false, web: true, url: PAGE }],
    ['clean domain, opaque origin', { domain: CLEAN, opaque: true, web: true, url: PAGE }],
  ])('a report %s: not clean (each part alone, Fable’s M26f/h)', (_what, report) => {
    const t = page({ report });
    expect(topIsClean(t.contents as unknown as WebContents, PAGE)).toBe(false);
  });
});
