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
const { hearSandboxReports, takeMenuIntent, topIsClean } = await import('../../src/main/menu-open');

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
    const code = `void window.open(${JSON.stringify(LINK)}, '_blank', 'noopener')`;
    // A top frame: a world of Chord's (SF7); a frame: its own. With your gesture either way.
    if (frame === t.top) expect(t.contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledWith(4451, [{ code }], true);
    else expect(t.inner.executeJavaScript).toHaveBeenCalledWith(code, true);
  });

  it('Open image in new tab goes the same way (SF10)', async () => {
    const t = page();
    t.choose(t.menu(t.inner, { linkURL: '', mediaType: 'image', srcURL: 'https://site.test/pic.png' }), 'Open image in new tab');
    await settle();
    expect(t.deps.openTab).not.toHaveBeenCalled();
    expect(t.inner.executeJavaScript).toHaveBeenCalledWith(`void window.open("https://site.test/pic.png", '_blank', 'noopener')`, true);
  });

  it('the open, spent by main’s handler: nothing said; never spent: said (SF5); the intent is one-shot, for its address, its background kept', async () => {
    const t = page();
    t.inner.executeJavaScript.mockImplementationOnce(async () => {
      expect(takeMenuIntent(t.contents as unknown as WebContents, 'https://elsewhere.test/')).toBeUndefined();
      expect(takeMenuIntent(t.contents as unknown as WebContents, LINK)).toEqual({ background: true });
      expect(takeMenuIntent(t.contents as unknown as WebContents, LINK)).toBeUndefined();
    });
    t.choose(t.menu(t.inner), 'Open link in background tab');
    await settle();
    expect(t.deps.refused).not.toHaveBeenCalled();
    // A frame whose scripts don't run: its open errs, never reaching main.
    t.inner.executeJavaScript.mockImplementationOnce(async () => {
      throw new Error('Script failed to execute');
    });
    t.choose(t.menu(t.inner), 'Open link in new tab');
    await settle();
    expect(t.deps.refused).toHaveBeenCalledWith('limited');
    // Afterwards, nothing left to spend.
    expect(takeMenuIntent(t.contents as unknown as WebContents, LINK)).toBeUndefined();
  });

  it('a script that never settles: said once its time is up, and its intent is gone', async () => {
    vi.useFakeTimers();
    const t = page();
    t.inner.executeJavaScript.mockImplementationOnce(() => new Promise(() => undefined));
    t.choose(t.menu(t.inner), 'Open link in new tab');
    await vi.advanceTimersByTimeAsync(3001);
    expect(t.deps.refused).toHaveBeenCalledWith('limited');
    expect(takeMenuIntent(t.contents as unknown as WebContents, LINK)).toBeUndefined();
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
});
