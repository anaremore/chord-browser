/**
 * What the assistant's click opens from a tab of yours (S18 M2e-2b, A6; Neon's B1 and S4 on #150): nothing. A new tab
 * would load (a download, a redirect to an address that deletes or signs out) with no lease of its own, so a window,
 * a new tab in front or behind, a pinned tab's Peek: each is refused and said in the chat. Your own click opens as ever.
 */
import { EventEmitter } from 'node:events';
import { nodesFrom, type Command, type NodeId, type SidebarNode, type State } from '@chord/core';
import type { HandlerDetails, Session, WebContentsView, WindowOpenHandlerResponse } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { FakeView } from './fake-view';

/** A frame's page, as Electron's `webContents.fromFrame` finds it (#598's B3). */
const pagesOfFrames = vi.hoisted(() => new Map<object, unknown>());
/** Every page Electron knows of (#605 r1, Fable's S3: who opened whom). */
const allPages = vi.hoisted(() => new Set<unknown>());
vi.mock('electron', async () => ({
  WebContentsView: (await import('./fake-view')).FakeView,
  webContents: { fromFrame: (frame: object) => pagesOfFrames.get(frame), getAllWebContents: vi.fn(() => [...allPages]) },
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
vi.mock('../../src/main/app-icon', () => ({ windowIcon: () => undefined }));
vi.mock('../../src/main/platform', () => ({ platform: 'linux', applyMaterial: vi.fn(), onUiScale: () => () => undefined, systemInfo: () => ({}), titleBarOverlay: () => ({}), trafficLightPosition: () => ({ x: 0, y: 0 }), windowChromeOptions: () => ({}) }));
const assisted = vi.hoisted(() => ({ on: false, notes: [] as string[], only: null as Set<object> | null, reach: { navigation: new Set<string>(), member: new Set<string>(), asked: [] as string[] }, going: [] as unknown[] }));
vi.mock('../../src/main/control/user-watch', () => ({
  userTabCatching: (contents: object) => assisted.on && (!assisted.only || assisted.only.has(contents)),
  anyUserLease: () => assisted.on,
  noteUserTab: (_c: unknown, what: string, detail: string) => void assisted.notes.push(`${what}: ${detail}`),
  // #607: no window of a group being acted in here, unless a row says which addresses its gates refuse.
  userTabReachOpen: () => false,
  // #608 (#618 r1, B2): a page Chord closes, told to the leases of its group first.
  userTabMemberGoing: (contents: unknown) => void assisted.going.push(contents),
  userTabReachMember: (_c: unknown, url: string, as?: string) => (assisted.reach.asked.push(`member ${url}${as && as !== url ? ` as ${as}` : ''}`), assisted.reach.member.has(url)),
  userTabReachNavigation: (_c: unknown, url: string, as?: string) => (assisted.reach.asked.push(`navigation ${url}${as && as !== url ? ` as ${as}` : ''}`), assisted.reach.navigation.has(url)),
}));

const agentInput = vi.hoisted(() => ({ on: false }));
vi.mock('../../src/main/control/input', () => ({ isAgentInput: () => agentInput.on }));
const { TabManager } = await import('../../src/main/tabs');
const NODE = 'n1' as NodeId;

function setup(pinned = false) {
  const state = { nodes: nodesFrom([{ kind: 'tab', id: NODE, url: 'https://shop.example/', section: pinned ? 'pinned' : 'today', chordId: 'c1' } as SidebarNode]), live: {}, windows: {}, chords: { c1: { id: 'c1' } }, settings: { tabCounts: {} } } as unknown as State;
  const commands: Command[] = [];
  const peeks: string[] = [];
  const manager = new TabManager({
    state: () => state,
    dispatch: (c: Command) => void commands.push(c),
    sessionFor: () => ({}) as Session,
    proxyReady: () => null,
    createInternalView: () => new FakeView() as unknown as WebContentsView,
    windowFor: () => 'w1',
    onContentsCreated: vi.fn(),
    onVisit: vi.fn(),
    onTitle: vi.fn(),
    onPopupCreated: vi.fn(),
    onPeek: (_n: NodeId, url: string) => void peeks.push(url),
  } as never);
  const view = manager.ensure(NODE) as unknown as FakeView;
  const handler = view.page.setWindowOpenHandler.mock.calls[0]![0] as (d: HandlerDetails) => WindowOpenHandlerResponse;
  const open = (details: Partial<HandlerDetails>) => handler({ url: 'https://files.example/file.zip', disposition: 'foreground-tab', features: '', frameName: '', referrer: { url: '', policy: 'default' }, postBody: undefined, ...details } as HandlerDetails);
  /** A click in the page (yours, or one Chord sends), then the page going to a link's address. */
  const clickThenNavigate = (url: string) => {
    view.page.emit('input-event', {}, { type: 'mouseUp', x: 5, y: 5 });
    const event = { isMainFrame: true, isSameDocument: false, url, preventDefault: vi.fn() };
    view.page.emit('will-navigate', event);
    return event;
  };
  /** Another page (`from`, or none) navigating this tab's frame: `main` or a frame in it. */
  const navigatedBy = (from: FakeView['page'] | 'itself' | null, main = true) => {
    const frame = {};
    if (from) pagesOfFrames.set(frame, from === 'itself' ? view.page : from);
    const event = { isMainFrame: main, url: 'https://shop.example/logout', initiator: from ? frame : null, preventDefault: vi.fn() };
    view.page.emit('will-frame-navigate', event);
    return event;
  };
  return { open, commands, peeks, clickThenNavigate, navigatedBy, page: view.page, manager };
}

describe('What the assistant’s click opens from a tab of yours (S18 M2e-2b)', () => {
  it('nothing: a new tab (in front or behind), a window, another scheme; each said in the chat. Your own click opens as ever', () => {
    // [what, details, while the assistant's click is setting things off]
    const rows: [string, Partial<HandlerDetails>, boolean][] = [
      ['a link with target=_blank to a .zip', { disposition: 'foreground-tab' }, true],
      ['window.open(url) with no features', { disposition: 'foreground-tab' }, true],
      ['a background tab (⌘/Ctrl-click)', { disposition: 'background-tab' }, true],
      ['a window with features', { disposition: 'new-window', features: 'width=300' }, true],
      ['an address that signs out', { url: 'https://shop.example/logout', disposition: 'background-tab' }, true],
      ['another scheme', { url: 'mailto:ada@example.com' }, true],
      // #374: a long address, whole: the note judges it by its site before it's cut (Neon's SF1).
      ['a long address', { url: `https://${'a'.repeat(150)}.private.test/`, disposition: 'foreground-tab' }, true],
    ];
    for (const [what, details, on] of rows) {
      assisted.on = on;
      assisted.notes.length = 0;
      const t = setup();
      expect(t.open(details), what).toEqual({ action: 'deny' });
      expect(t.commands.filter((c) => c.t === 'tab.open'), what).toEqual([]);
      expect(assisted.notes, what).toEqual([`popup: ${details.url ?? 'https://files.example/file.zip'}`]);
    }
    assisted.on = false;
    const yours = setup();
    // Allowed: the popup Chromium makes becomes the tab (#598, tabs-popup-adopt.test).
    expect(yours.open({ disposition: 'foreground-tab' })).toMatchObject({ action: 'allow', outlivesOpener: true });
  });

  it('a pinned tab’s link to another site: Peek for your click, nothing for the assistant’s', () => {
    assisted.on = true;
    const t = setup(true);
    expect(t.open({ url: 'https://news.example/a', disposition: 'foreground-tab' })).toEqual({ action: 'deny' });
    expect(t.peeks).toEqual([]);
    assisted.on = false;
  });

  it('a pinned tab’s cross-site link: your click opens Peek; a click Chord sends for the assistant leaves it to the page (Claude’s S4, round 2 of #150)', () => {
    agentInput.on = false;
    const yours = setup(true);
    expect(yours.clickThenNavigate('https://news.example/a').preventDefault).toHaveBeenCalled();
    expect(yours.peeks).toEqual(['https://news.example/a']);
    agentInput.on = true;
    const its = setup(true);
    expect(its.clickThenNavigate('https://news.example/a').preventDefault).not.toHaveBeenCalled();
    expect(its.peeks).toEqual([]);
    agentInput.on = false;
  });

  it('another tab’s page navigating this one (its opener, or one it named, #598’s B3): refused while the assistant’s click sets things off there, and said; otherwise as ever', () => {
    const other = new FakeView().page;
    // [what, who navigates, main frame, the assistant's click under way, refused]
    const rows: [string, FakeView['page'] | 'itself' | null, boolean, boolean, boolean][] = [
      ['another tab, the assistant acting there', other, true, true, true],
      ['another tab, you', other, true, false, false],
      ['the page itself', 'itself', true, true, false],
      ['no page known (typed, a bookmark)', null, true, true, false],
      // Its frames too (#607's review): a related page's frame is a way in as much as its top.
      ['a frame in it', other, false, true, true],
    ];
    for (const [what, from, main, on, refused] of rows) {
      assisted.on = on;
      assisted.notes.length = 0;
      const t = setup();
      const event = t.navigatedBy(from, main);
      expect(event.preventDefault.mock.calls.length > 0, what).toBe(refused);
      expect(assisted.notes, what).toEqual(refused ? ['popup: https://shop.example/logout'] : []);
    }
    assisted.on = false;
  });

  it('a page related to one the assistant acts in (its opener, or a page it opened), navigated by anyone: refused, and said (#605 r1, Fable’s S3)', () => {
    /** A page whose `opener` is `of`'s top frame, as Electron gives it. */
    const openedBy = (of: object) => {
      const page = new FakeView().page as unknown as { opener: object | null };
      const frame = {};
      pagesOfFrames.set(frame, of);
      page.opener = frame;
      return page;
    };
    // [what, the pages the assistant acts in, refused]
    const rows: [string, (t: ReturnType<typeof setup>) => { catching: object[] }, boolean][] = [
      ['this tab was opened by the page the assistant acts in', (t) => {
        const actingIn = new FakeView().page;
        allPages.add(actingIn);
        const frame = {};
        pagesOfFrames.set(frame, actingIn);
        (t.page as unknown as { opener: object }).opener = frame;
        return { catching: [actingIn] };
      }, true],
      ['this tab opened the page the assistant acts in', (t) => {
        const popup = openedBy(t.page);
        allPages.add(popup);
        return { catching: [popup] };
      }, true],
      ['an unrelated page the assistant acts in', () => {
        const other = new FakeView().page;
        allPages.add(other);
        return { catching: [other] };
      }, false],
    ];
    for (const [what, arrange, refused] of rows) {
      assisted.on = true;
      assisted.notes.length = 0;
      allPages.clear();
      const t = setup();
      allPages.add(t.page);
      assisted.only = new Set(arrange(t).catching);
      // Nobody known started it (a form of the opener's submitted, `opener.eval`): no initiator.
      const event = t.navigatedBy(null);
      expect(event.preventDefault.mock.calls.length > 0, what).toBe(refused);
      expect(assisted.notes.length, what).toBe(refused ? 1 : 0);
    }
    assisted.on = false;
    assisted.only = null;
    allPages.clear();
  });

  it('#607: a frame’s navigation, and each redirect, asked of the group’s gates while a lease is on: refused when either says so (#610 r2)', () => {
    const t = setup();
    assisted.on = true;
    try {
      for (const [gate, url] of [['navigation', 'https://code.example/in'], ['member', 'https://game.example/in']] as const) {
        assisted.reach[gate].add(url);
        const nav = { isMainFrame: false, url, initiator: null, preventDefault: vi.fn() };
        t.page.emit('will-frame-navigate', nav);
        expect(nav.preventDefault, `will-frame-navigate, ${gate}`).toHaveBeenCalled();
        const redirect = { preventDefault: vi.fn() };
        t.page.emit('will-redirect', redirect, url);
        expect(redirect.preventDefault, `will-redirect, ${gate}`).toHaveBeenCalled();
        assisted.reach[gate].clear();
      }
      // Neither: a redirect goes, and both gates were asked of it.
      assisted.reach.asked.length = 0;
      const redirect = { preventDefault: vi.fn() };
      t.page.emit('will-redirect', redirect, 'https://elsewhere.example/');
      expect(redirect.preventDefault).not.toHaveBeenCalled();
      expect(assisted.reach.asked).toEqual(['navigation https://elsewhere.example/', 'member https://elsewhere.example/']);
      // An about: address is asked by the origin its document will have: its initiator's, or, for a frame with none,
      // its parent's (#610 r3, (e)).
      assisted.reach.asked.length = 0;
      t.page.emit('will-frame-navigate', { isMainFrame: true, url: 'about:blank', initiator: { origin: 'https://game.example' }, preventDefault: vi.fn() });
      t.page.emit('will-frame-navigate', { isMainFrame: false, url: 'about:srcdoc', initiator: null, frame: { parent: { origin: 'https://code.example' } }, preventDefault: vi.fn() });
      // A blob: by the address inside it.
      t.page.emit('will-frame-navigate', { isMainFrame: false, url: 'blob:https://game.example/5d1c', initiator: null, frame: { parent: { origin: 'https://code.example' } }, preventDefault: vi.fn() });
      expect(assisted.reach.asked).toEqual([
        'navigation about:blank as https://game.example',
        'member about:blank as https://game.example',
        'navigation about:srcdoc as https://code.example',
        'member about:srcdoc as https://code.example',
        'navigation blob:https://game.example/5d1c as https://game.example/5d1c',
        'member blob:https://game.example/5d1c as https://game.example/5d1c',
      ]);
      // No lease on anywhere: not asked.
      assisted.on = false;
      assisted.reach.asked.length = 0;
      t.page.emit('will-redirect', { preventDefault: vi.fn() }, 'https://code.example/in');
      expect(assisted.reach.asked).toEqual([]);
    } finally {
      assisted.on = false;
      assisted.reach.asked.length = 0;
    }
  });

  it('#608: a tab’s page Chord closes is told to the leases of its group first (what they hold from it fails before it goes: #618 r1, B2)', () => {
    const t = setup();
    assisted.going.length = 0;
    t.manager.destroy(NODE);
    expect(assisted.going).toEqual([t.page]);
  });

  it('no lease on anywhere: a navigation looks no further, never through every page (#605 r2’s nit)', async () => {
    const { webContents } = await import('electron');
    const all = (webContents as unknown as { getAllWebContents: ReturnType<typeof vi.fn> }).getAllWebContents;
    assisted.on = false;
    const t = setup();
    all.mockClear();
    const event = t.navigatedBy(null);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(all).not.toHaveBeenCalled();
  });

  it('your one click, key or touch in a page lets one of its own navigations through, not every try for a second (#605 r3, Limit 2 and the touch)', () => {
    for (const type of ['mouseDown', 'keyDown', 'touchStart']) {
      assisted.on = true;
      assisted.notes.length = 0;
      allPages.clear();
      const t = setup();
      allPages.add(t.page);
      // A page the assistant acts in, which opened this one.
      const actingIn = new FakeView().page;
      allPages.add(actingIn);
      const frame = {};
      pagesOfFrames.set(frame, actingIn);
      (t.page as unknown as { opener: object }).opener = frame;
      assisted.only = new Set([actingIn]);
      // Your input in this page, then its own navigations (a page polling its submit).
      t.page.emit('input-event', {}, { type });
      const first = t.navigatedBy('itself');
      const second = t.navigatedBy('itself');
      expect(first.preventDefault, type).not.toHaveBeenCalled();
      expect(second.preventDefault, type).toHaveBeenCalled();
    }
    assisted.on = false;
    assisted.only = null;
    allPages.clear();
  });
});
