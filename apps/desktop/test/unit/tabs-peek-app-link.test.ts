/**
 * A link to another program from a page in Peek (#904, Neon's verify S1): asked about as a tab's is. Kept from
 * tabs-popup-adopt.test.ts, which #927 removed.
 */
import { EventEmitter } from 'node:events';
import { nodesFrom, type Command, type NodeId, type SidebarNode, type State, type TabNode } from '@chord/core';
import type { HandlerDetails, Session, WebContentsView, WindowOpenHandlerResponse } from 'electron';
import { describe, expect, it, vi } from 'vitest';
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
vi.mock('../../src/main/platform', () => ({ platform: 'linux', applyMaterial: vi.fn(), onUiScale: () => () => undefined, systemInfo: () => ({}), titleBarOverlay: () => ({}), trafficLightPosition: () => ({ x: 0, y: 0 }), windowChromeOptions: () => ({}) }));
const { TabManager } = await import('../../src/main/tabs');
const NODE = 'n1' as NodeId;

/**
 * `chord`: the opener's chord. `shows`: the chords the window can show (tab.open's rule for a chord asked for).
 * `agent`: the opener's chord is an agent's.
 */
function setup({ chord = 'c1', shows = ['c1', 'c2'], muted = false, agentTab = false } = {}) {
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
    proxyReady: () => null,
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
