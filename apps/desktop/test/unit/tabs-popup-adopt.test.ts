/**
 * #598: a popup that becomes a tab is the page Chromium made for it (so a sandboxed frame's flags stay on it), never a
 * fresh page loading its address. One that can't be a tab here is closed, never replaced by a fresh page.
 */
import { EventEmitter } from 'node:events';
import { nodesFrom, type Command, type NodeId, type SidebarNode, type State } from '@chord/core';
import type { HandlerDetails, Session, WebContentsView, WindowOpenHandlerResponse } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { FakeContents, FakeView } from './fake-view';

vi.mock('electron', async () => ({
  WebContentsView: (await import('./fake-view')).FakeView,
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
const { TabManager } = await import('../../src/main/tabs');
const NODE = 'n1' as NodeId;
const OPENER: SidebarNode = { kind: 'tab', id: NODE, url: 'https://shop.example/', section: 'today', chordId: 'c1' } as SidebarNode;

/** `chords`: each chord's sign-ins (a session per name). `window`: the window's chord, or no window at all. */
function setup({ window = 'c1' as string | null, makesTab = true } = {}) {
  const sessions = new Map<string, Session>();
  const sessionOf = (name: string) => sessions.get(name) ?? (sessions.set(name, { name } as unknown as Session), sessions.get(name)!);
  const signIns: Record<string, string> = { c1: 'shared', c2: 'shared', c3: 'own' };
  const state = {
    nodes: nodesFrom([OPENER]),
    live: {},
    windows: window ? { w1: { id: 'w1', activeChordId: window } } : {},
    chords: { c1: { id: 'c1' }, c2: { id: 'c2' }, c3: { id: 'c3' } },
    settings: { tabCounts: {} },
  } as unknown as State;
  const commands: Command[] = [];
  const manager = new TabManager({
    state: () => state,
    dispatch: (c: Command) => {
      commands.push(c);
      // As the store does: tab.open makes the node, and its view.ensure runs at once.
      if (c.t === 'tab.open' && makesTab && window) {
        (state as { nodes: State['nodes'] }).nodes = nodesFrom([OPENER, { kind: 'tab', id: c.id!, url: c.url, section: 'today', chordId: window } as SidebarNode]);
        manager.ensure(c.id!);
      }
    },
    sessionFor: (node: { chordId: string }) => sessionOf(signIns[node.chordId]!),
    proxyReady: () => null,
    createInternalView: () => new FakeView() as unknown as WebContentsView,
    windowFor: () => 'w1',
    onContentsCreated: vi.fn(),
    onVisit: vi.fn(),
    onTitle: vi.fn(),
    onPopupCreated: vi.fn(),
    onPeek: vi.fn(),
  } as never);
  const view = manager.ensure(NODE) as unknown as FakeView;
  const handler = view.page.setWindowOpenHandler.mock.calls[0]![0] as (d: HandlerDetails) => WindowOpenHandlerResponse;
  /** Asks for a popup with `details`, and if it's allowed, Electron's guest for it in `signIn`'s session. */
  const open = (details: Partial<HandlerDetails>, signIn = 'shared') => {
    const response = handler({ url: 'https://news.example/a', disposition: 'foreground-tab', features: '', frameName: '', referrer: { url: '', policy: 'default' }, postBody: undefined, ...details } as HandlerDetails);
    const guest = new FakeContents();
    (guest as unknown as { session: Session }).session = sessionOf(signIn);
    const returned = response.action === 'allow' && response.createWindow ? response.createWindow({ webContents: guest } as never) : null;
    return { response, guest, returned };
  };
  return { manager, open, commands };
}

const settle = () => new Promise<void>((done) => setImmediate(done));

describe('A popup that becomes a tab is the page Chromium made (#598)', () => {
  it('a link or window.open that wants a tab, in front or behind: the popup is allowed, outlives its opener, and becomes the new tab’s page', () => {
    for (const disposition of ['foreground-tab', 'background-tab', 'default', 'other'] as const) {
      const t = setup();
      const { response, guest, returned } = t.open({ disposition });
      expect(response, disposition).toMatchObject({ action: 'allow', outlivesOpener: true });
      expect(returned, disposition).toBe(guest);
      const opened = t.commands.filter((c) => c.t === 'tab.open');
      expect(opened, disposition).toEqual([{ t: 'tab.open', windowId: 'w1', url: 'https://news.example/a', background: disposition === 'background-tab', id: expect.any(String) }]);
      // Its view is the guest, nothing loaded over it.
      const view = t.manager.ensure((opened[0] as { id: NodeId }).id) as unknown as FakeView;
      expect(view.page, disposition).toBe(guest);
      expect(guest.loadURL, disposition).not.toHaveBeenCalled();
      expect(guest.close, disposition).not.toHaveBeenCalled();
    }
  });

  it('another chord with the same sign-ins: still adopted', () => {
    const t = setup({ window: 'c2' });
    const { guest } = t.open({});
    expect(t.commands.filter((c) => c.t === 'tab.open')).toHaveLength(1);
    expect(guest.close).not.toHaveBeenCalled();
  });

  it('one that can’t be a tab here is closed, and no fresh tab opens in its place: the window’s chord has other sign-ins; no window; no tab made', async () => {
    const rows: [string, Parameters<typeof setup>[0]][] = [
      ['the window’s chord has its own sign-ins', { window: 'c3' }],
      ['the window is gone', { window: null }],
      ['tab.open made no tab', { makesTab: false }],
    ];
    for (const [what, options] of rows) {
      const t = setup(options);
      const { guest, returned } = t.open({});
      // Handed back as Electron wants, then closed.
      expect(returned, what).toBe(guest);
      await settle();
      expect(guest.close, what).toHaveBeenCalled();
      // No tab of a fresh page loading its address.
      const made = t.commands.filter((c) => c.t === 'tab.open').map((c) => t.manager.ensure((c as { id: NodeId }).id));
      expect(made.filter(Boolean), what).toEqual([]);
    }
  });

  it('a popup with features stays a window; another scheme opens nothing', () => {
    const t = setup();
    expect(t.open({ disposition: 'new-window', features: 'width=300' }).response).toMatchObject({ action: 'allow', overrideBrowserWindowOptions: expect.any(Object) });
    expect(t.open({ url: 'mailto:ada@example.com' }).response).toEqual({ action: 'deny' });
    expect(t.commands.filter((c) => c.t === 'tab.open')).toEqual([]);
  });
});
