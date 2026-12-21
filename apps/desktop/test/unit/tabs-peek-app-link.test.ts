/**
 * A link to another program from a page in Peek (#904, Neon's verify S1): asked about as a tab's is. Kept from
 * tabs-popup-adopt.test.ts, which #927 removed. And a link you clicked in Peek's own top (#619), followed from that page
 * as its own click would be, never loaded as a typed address (#636).
 */
import { EventEmitter } from 'node:events';
import { nodesFrom, type Command, type NodeId, type SidebarNode, type State, type TabNode } from '@chord/core';
import type { HandlerDetails, Session, WebContentsView, WindowOpenHandlerResponse } from 'electron';
import { describe, expect, it, vi, type Mock } from 'vitest';
import { FakeContents, FakeView } from './fake-view';

vi.mock('electron', async () => ({
  WebContentsView: (await import('./fake-view')).FakeView,
  webContents: { fromFrame: () => undefined, getAllWebContents: () => [] },
  BaseWindow: class extends EventEmitter {},
  nativeTheme: { on: vi.fn(), off: vi.fn(), shouldUseDarkColors: false },
  screen: {},
  systemPreferences: {},
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}));
vi.mock('../../src/main/window', async () => {
  const { FakeView: View } = await import('./fake-view');
  return { createUiView: () => new View() };
});
vi.mock('../../src/main/agents/pickers', async (actual) => ({ ...(await actual<Record<string, unknown>>()), holdFilePickers: vi.fn(() => null) }));
vi.mock('../../src/main/app-icon', () => ({ windowIcon: () => undefined }));
/** #636: whether the page's top said it's clean and its preload heard your click on that link (#619), as each test says. */
const clicked = vi.hoisted(() => ({ link: false }));
vi.mock('../../src/main/menu-open', async (actual) => ({ ...(await actual<Record<string, unknown>>()), topIsClean: () => clicked.link }));
vi.mock('../../src/main/link-intent', async (actual) => ({ ...(await actual<Record<string, unknown>>()), takeLinkClick: () => clicked.link }));
vi.mock('../../src/main/popup-cap', async (actual) => ({ ...(await actual<Record<string, unknown>>()), mayOpenPopup: () => true }));
vi.mock('../../src/main/platform', () => ({ platform: 'linux', applyMaterial: vi.fn(), onUiScale: () => () => undefined, systemInfo: () => ({}), titleBarOverlay: () => ({}), trafficLightPosition: () => ({ x: 0, y: 0 }), windowChromeOptions: () => ({}) }));
const { TabManager } = await import('../../src/main/tabs');
const NODE = 'n1' as NodeId;

/**
 * `chord`: the opener's chord. `shows`: the chords the window can show (tab.open's rule for a chord asked for).
 * `agent`: the opener's chord is an agent's.
 */
function setup({ chord = 'c1', shows = ['c1', 'c2'], muted = false, agentTab = false, proxyReady = (): Promise<void> | null => null, moving = vi.fn() } = {}) {
  const agent = { on: agentTab };
  const onAgentRefused = vi.fn();
  const session = { name: 'shared', protocol: { isProtocolHandled: () => false } } as unknown as Session;
  const onProgramLink = vi.fn();
  const mayProgramLink = vi.fn(() => true);
  const opener: SidebarNode = { kind: 'tab', id: NODE, url: 'https://shop.example/', section: 'today', chordId: chord } as SidebarNode;
  const chordNamed = (id: string) => ({ id, profileId: 'default', name: id, icon: '✦', theme: {}, rank: id, createdAt: 0 });
  const state = { nodes: nodesFrom([opener]), live: {}, windows: { w1: { id: 'w1', activeChordId: 'c1' } }, chords: Object.fromEntries(shows.map((id) => [id, chordNamed(id)])), settings: { tabCounts: {} } } as unknown as State;
  const commands: Command[] = [];
  const refused: string[] = [];
  /** The tabs made since (each its node, as the store keeps it). */
  const made: TabNode[] = [];
  const rebuild = () => ((state as { nodes: State['nodes'] }).nodes = nodesFrom([opener, ...made]));
  const manager = new TabManager({
    state: () => state,
    dispatch: (c: Command) => {
      commands.push(c);
      // As the store does: tab.open makes the node (in a chord the window can show), and its view.ensure runs at once.
      if (c.t === 'tab.open' && c.id && (c.chordId === undefined || shows.includes(c.chordId))) {
        made.push({ kind: 'tab', id: c.id, url: c.url, section: 'today', chordId: c.chordId ?? 'c1', muted, ...(c.sandbox ? { sandbox: c.sandbox } : {}) } as TabNode);
        rebuild();
        manager.ensure(c.id);
      }
      // tab.sandbox, as core's reducer has it: a clean answer clears only a pending one; a mark is for good.
      if (c.t === 'tab.sandbox') {
        const node = made.find((n) => n.id === c.nodeId);
        if (!node?.sandbox) return;
        if (c.sandbox === null) {
          if (node.sandbox.state === 'pending') delete node.sandbox;
        } else if (!(node.sandbox.state === 'marked' && c.sandbox.state === 'pending')) node.sandbox = c.sandbox;
        rebuild();
      }
      if (c.t === 'tab.live') (state.live as Record<string, unknown>)[c.nodeId] = { ...(state.live as Record<string, object>)[c.nodeId], ...c.live };
    },
    sessionFor: () => session,
    proxyReady,
    moving,
    createInternalView: () => new FakeView() as unknown as WebContentsView,
    windowFor: () => 'w1',
    agentTab: () => agent.on,
    onAgentRefused,
    onProgramLink,
    mayProgramLink,
    onContentsCreated: vi.fn(),
    onVisit: vi.fn(),
    onTitle: vi.fn(),
    onPopupCreated: vi.fn(),
    onPeek: vi.fn(),
    onPopupRefused: (_w: string, url: string) => void refused.push(url),
  } as never);
  const view = manager.ensure(NODE) as unknown as FakeView;
  Object.assign(view.page, { session });
  const handler = view.page.setWindowOpenHandler.mock.calls[0]![0] as (d: HandlerDetails) => WindowOpenHandlerResponse;
  /** Asks for a popup with `details`; if it's allowed, Electron's guest for it (in `other` sign-ins, or with an opener). */
  const open = (details: Partial<HandlerDetails>, { otherSignIns = false, opener: hasOpener = false } = {}) => {
    const response = handler({ url: 'https://news.example/a', disposition: 'foreground-tab', features: '', frameName: '', referrer: { url: '', policy: 'default' }, postBody: undefined, ...details } as HandlerDetails);
    const guest = new FakeContents();
    Object.assign(guest, { session: otherSignIns ? ({ name: 'other' } as unknown as Session) : session, opener: hasOpener ? {} : null, executeJavaScriptInIsolatedWorld: vi.fn() });
    const returned = response.action === 'allow' && response.createWindow ? response.createWindow({ webContents: guest } as never) : null;
    const opened = commands.filter((c) => c.t === 'tab.open') as Extract<Command, { t: 'tab.open' }>[];
    return { response, guest, returned, opened };
  };
  /** The tab closed: its node gone, as the store's tab.close leaves it. */
  const close = (id: NodeId) => {
    made.splice(made.findIndex((n) => n.id === id), 1);
    rebuild();
    manager.destroy(id);
  };
  return { manager, open, commands, refused, agent, made, rebuild, close, state, onProgramLink, mayProgramLink, onAgentRefused, page: view.page };
}

describe('a link to another program from Peek (#904)', () => {
  it('from a page in Peek (#904, Neon’s verify S1): asked about as a tab’s, with a size or not; a mini window’s is AppLinks’ to refuse', () => {
    const t = setup();
    const floating = t.manager.createFloating('peeked' as NodeId, { session: t.page.session as Session, url: 'https://news.example/a', private: false }) as unknown as FakeView;
    Object.assign(floating.page, { session: t.page.session });
    const handler = floating.page.setWindowOpenHandler.mock.calls[0]![0] as (d: object) => unknown;
    const sizes = [{ disposition: 'foreground-tab', features: '' }, { disposition: 'new-window', features: 'width=200,height=200' }];
    for (const size of sizes) expect(handler({ url: 'zoommtg:x', frameName: '', referrer: { url: '', policy: 'default' }, ...size })).toMatchObject({ action: 'allow' });
    expect(t.mayProgramLink.mock.calls).toEqual([[floating.page, 'zoommtg:x'], [floating.page, 'zoommtg:x']]);
    t.mayProgramLink.mockReturnValue(false);
    for (const size of sizes) expect(handler({ url: 'zoommtg:x', frameName: '', referrer: { url: '', policy: 'default' }, ...size })).toEqual({ action: 'deny' });
    expect(t.onProgramLink).not.toHaveBeenCalled();
  });
});

describe('a link you clicked in Peek’s own top (#636)', () => {
  const AT = 'https://news.example/a?p=1';
  /** What Electron says of a plain link's `Referer` (`details.referrer`): the page's own policy. */
  const PLAIN = { url: AT, policy: 'default' } as const;
  type Ref = { url: string; policy: string };
  /** Peek's page, its preload having heard your click on a link to `url`; and Electron's own ways to run a script there. */
  const peek = (t: ReturnType<typeof setup>, run: Mock | null = vi.fn(async () => undefined)) => {
    const floating = t.manager.createFloating('peeked' as NodeId, { session: t.page.session as Session, url: AT, private: false }) as unknown as FakeView;
    const page = floating.page;
    const where = { url: AT };
    const mainFrame = { executeJavaScript: vi.fn(async () => undefined) };
    const isolated = vi.fn(async () => undefined);
    Object.assign(page, { session: t.page.session, mainFrame, getURL: () => where.url, executeJavaScriptInIsolatedWorld: isolated, ...(run ? { _executeJavaScript: run } : {}) });
    page.loadURL.mockClear();
    const handler = page.setWindowOpenHandler.mock.calls[0]![0] as (d: object) => WindowOpenHandlerResponse;
    const click = (url: string, referrer: Ref = PLAIN) => {
      clicked.link = true;
      try {
        return handler({ url, disposition: 'foreground-tab', features: '', frameName: '', referrer });
      } finally {
        clicked.link = false;
      }
    };
    /** The page goes to another document of its own (a reload, a link, a redirect): `url` is its address then. */
    const navigates = (url = where.url) => {
      where.url = url;
      page.emit('did-navigate', {}, url);
    };
    return { page, mainFrame, isolated, click, navigates, where };
  };
  /** The link of Chord's each script made, in a page of its own: what it was given, and whether it was clicked. */
  const links = (run: Mock) =>
    (run.mock.calls as [number, { code: string }[], boolean][]).map(([world, scripts, gesture]) => {
      const made: Record<string, unknown>[] = [];
      const Document = { prototype: { createElement(this: unknown, tag: string) { const a: Record<string, unknown> = { tag, clicked: false }; made.push(a); return a; } } };
      const HTMLElement = { prototype: { click(this: Record<string, unknown>) { this.clicked = true; } } };
      new Function('Document', 'HTMLElement', 'document', 'location', scripts[0]!.code)(Document, HTMLElement, {}, {});
      return { world, gesture, made };
    });
  const followed = (url: string, extra: Record<string, unknown> = {}) => ({ world: 4461, gesture: true, made: [{ tag: 'a', href: url, target: '_self', clicked: true, ...extra }] });

  it('is followed from the page’s own top, with your gesture, as its own link would be, from a link of Chord’s in a world of Chord’s: never loadURL', async () => {
    const t = setup();
    const run = vi.fn(async () => undefined);
    const { page, click } = peek(t, run);
    expect(click('https://other.example/b?q="x"')).toEqual({ action: 'deny' });
    await Promise.resolve();
    expect(links(run)).toEqual([followed('https://other.example/b?q="x"')]);
    expect(page.loadURL).not.toHaveBeenCalled();
  });

  // What the link said of Referer (rel=noreferrer, referrerpolicy, the page's own policy) is kept. As Electron 45.6 says
  // them (floating-sandbox.spec.ts): the address already as the policy has it, the policy in HTML's words.
  it.each<[string, Ref, Record<string, unknown>]>([
    ['a plain link: the page’s own policy', PLAIN, {}],
    ['a plain link, the page’s policy said again', { url: AT, policy: 'strict-origin-when-cross-origin' }, { referrerPolicy: 'strict-origin-when-cross-origin' }],
    ['rel=noreferrer, or referrerpolicy=no-referrer', { url: '', policy: 'no-referrer' }, { rel: 'noreferrer' }],
    ['no address, whatever the policy (a downgrade)', { url: '', policy: 'default' }, { rel: 'noreferrer' }],
    ['the page’s meta no-referrer, the address said anyway', { url: AT, policy: 'no-referrer' }, { rel: 'noreferrer' }],
    ['referrerpolicy=origin', { url: 'https://news.example/', policy: 'origin' }, { referrerPolicy: 'origin' }],
    ['referrerpolicy=same-origin', { url: AT, policy: 'same-origin' }, { referrerPolicy: 'same-origin' }],
    ['referrerpolicy=unsafe-url', { url: AT, policy: 'unsafe-url' }, { referrerPolicy: 'unsafe-url' }],
    ['a policy Chord doesn’t know: none sent', { url: AT, policy: 'someday' }, { rel: 'noreferrer' }],
  ])('%s', async (_, referrer, extra) => {
    const t = setup();
    const run = vi.fn(async () => undefined);
    const { click } = peek(t, run);
    click('https://other.example/b', referrer);
    await Promise.resolve();
    expect(links(run)).toEqual([followed('https://other.example/b', extra)]);
  });

  it('waits at the gate as every load does, and Safe Browsing hears of it; then followed the same way', async () => {
    let ready!: () => void;
    const t = setup({ proxyReady: () => new Promise<void>((r) => (ready = r)) });
    const navigationQueued = vi.fn();
    Object.assign((t.manager as unknown as { deps: object }).deps, { navigationQueued });
    const run = vi.fn(async () => undefined);
    const { page, click } = peek(t, run);
    click('https://other.example/b');
    expect(run).not.toHaveBeenCalled();
    expect(navigationQueued).toHaveBeenCalledWith(page);
    (t.manager as unknown as { deps: { proxyReady: () => null } }).deps.proxyReady = () => null;
    ready();
    await vi.waitFor(() => expect(links(run)).toEqual([followed('https://other.example/b')]));
    expect(page.loadURL).not.toHaveBeenCalled();
  });

  // Only the document you clicked in sends it, never one that came while it waited at the gate.
  it.each<[string, (p: ReturnType<typeof peek>) => void]>([
    ['the page went to another site', (p) => p.navigates('https://bank.example/home')],
    ['the page reloaded', (p) => p.navigates()],
    ['the page went to another of its own site’s pages', (p) => p.navigates('https://news.example/c')],
    ['its top frame was replaced', (p) => Object.assign(p.page, { mainFrame: { executeJavaScript: vi.fn() } })],
    ['the page is gone', (p) => p.page.destroy()],
  ])('waiting at the gate, it’s dropped when %s', async (_, change) => {
    let ready!: () => void;
    const t = setup({ proxyReady: () => new Promise<void>((r) => (ready = r)) });
    const moving = vi.fn();
    Object.assign((t.manager as unknown as { deps: object }).deps, { moving });
    const run = vi.fn(async () => undefined);
    const p = peek(t, run);
    p.click('https://other.example/b');
    change(p);
    (t.manager as unknown as { deps: { proxyReady: () => null } }).deps.proxyReady = () => null;
    ready();
    await new Promise((r) => setTimeout(r, 0));
    expect(run).not.toHaveBeenCalled();
    expect(moving).not.toHaveBeenCalled();
    expect(p.page.loadURL).not.toHaveBeenCalled();
  });

  it('tells the leave guard, whose Leave follows it again the same way (the page’s own link, not yours)', async () => {
    const moving = vi.fn();
    const t = setup({ moving });
    const run = vi.fn(async () => undefined);
    const { page, click } = peek(t, run);
    click('https://other.example/b', { url: '', policy: 'default' });
    expect(moving).toHaveBeenCalledTimes(1);
    expect(moving.mock.calls[0]![0]).toBe(page);
    expect(moving.mock.calls[0]![2]).toBe(false);
    // Leave: the same once more, rel=noreferrer kept.
    (moving.mock.calls[0]![1] as () => void)();
    await Promise.resolve();
    expect(links(run)).toEqual([followed('https://other.example/b', { rel: 'noreferrer' }), followed('https://other.example/b', { rel: 'noreferrer' })]);
    expect(page.loadURL).not.toHaveBeenCalled();
  });

  it('records the synthetic click against fullscreen and clears moving if the page cancels the navigate event', async () => {
    const cancel = vi.fn();
    const moving = vi.fn(() => cancel);
    const gaveClick = vi.fn();
    const t = setup({ moving });
    Object.assign((t.manager as unknown as { deps: object }).deps, { gaveClick });
    const run = vi.fn(async (_world: number, scripts: { code: string }[]) => {
      const listeners: ((e: { defaultPrevented: boolean }) => void)[] = [];
      const navigation = {
        addEventListener: (_t: string, fn: (e: { defaultPrevented: boolean }) => void) => void listeners.push(fn),
        removeEventListener: () => undefined,
      };
      const Document = { prototype: { createElement: () => ({}) } };
      const HTMLElement = { prototype: { click: () => listeners.forEach((fn) => fn({ defaultPrevented: true })) } };
      return new Function('Document', 'HTMLElement', 'document', 'navigation', 'return ' + scripts[0]!.code)(Document, HTMLElement, {}, navigation);
    });
    const { page, click } = peek(t, run);
    click('https://other.example/b');
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
    expect(gaveClick).toHaveBeenCalledWith(page);
  });

  it('Leave after the page became another document follows nothing', async () => {
    const moving = vi.fn();
    const t = setup({ moving });
    const run = vi.fn(async () => undefined);
    const p = peek(t, run);
    p.click('https://other.example/b');
    p.navigates('https://bank.example/home');
    (moving.mock.calls[0]![1] as () => void)();
    await Promise.resolve();
    expect(links(run)).toEqual([followed('https://other.example/b')]);
  });

  // A link to a part of this same page unloads nothing, so the leave guard isn't told.
  it.each([
    [`${AT}#section`, false],
    [`${AT}#`, false],
    ['https://news.example/a?p=2#section', true],
    ['https://news.example/b#section', true],
    ['https://other.example/a?p=1#section', true],
  ])('a link to %s: the leave guard told, %s', async (url, told) => {
    const moving = vi.fn();
    const t = setup({ moving });
    const run = vi.fn(async () => undefined);
    const { click } = peek(t, run);
    click(url);
    expect(moving).toHaveBeenCalledTimes(told ? 1 : 0);
    await Promise.resolve();
    expect(links(run)).toEqual([followed(url)]);
  });

  it('an address that isn’t the web’s never takes a turn at the gate, nor is said to Safe Browsing (Nit 1)', () => {
    let ready!: () => void;
    const t = setup({ proxyReady: () => new Promise<void>((r) => (ready = r)) });
    const navigationQueued = vi.fn();
    Object.assign((t.manager as unknown as { deps: object }).deps, { navigationQueued });
    const run = vi.fn(async () => undefined);
    const { page } = peek(t, run);
    const overtaken = vi.fn();
    t.manager.queueLoad(page as never, () => undefined, overtaken);
    navigationQueued.mockClear();
    for (const url of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd']) t.manager.follow(page as never, url);
    expect(overtaken).not.toHaveBeenCalled();
    expect(navigationQueued).not.toHaveBeenCalled();
    ready();
  });

  it('a page that refuses or is gone just doesn’t go; an Electron without the private step uses the public one in Chord’s world, never the page’s, nor loadURL', async () => {
    const t = setup();
    const failing = peek(t, vi.fn(async () => Promise.reject(new Error('Script failed to execute'))));
    failing.click('https://other.example/b');
    await new Promise((r) => setTimeout(r, 0));
    expect(failing.page.loadURL).not.toHaveBeenCalled();
    const t2 = setup();
    const bare = peek(t2, null);
    bare.click('https://other.example/c');
    expect(bare.mainFrame.executeJavaScript).not.toHaveBeenCalled();
    expect(links(bare.isolated)).toEqual([followed('https://other.example/c')]);
    expect(bare.page.loadURL).not.toHaveBeenCalled();
  });
});
