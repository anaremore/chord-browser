/**
 * #755: an extension asks for a tab to be shown (`tabs.update({ active: true })`). In the window that shows it, if one does: the
 * library names the one it was opened in, and the tab would be pulled out of the window you're using.
 */
import { nodesFrom, type Command, type SidebarNode, type State } from '@chord/core';
import type { BaseWindow, WebContents } from 'electron';
import { beforeEach, expect, it, vi } from 'vitest';
import type { HostCallbacks } from '../../src/main/extensions/host';

vi.mock('electron', () => ({ BaseWindow: class {}, BrowserWindow: class {}, Menu: {}, nativeImage: {}, WebContentsView: class {} }));
vi.mock('../../src/main/ipc', () => ({ send: () => {} }));
vi.mock('../../src/main/extensions/popup', () => ({ ExtensionPopup: class {} }));
const made = vi.hoisted(() => ({ callbacks: null as unknown }));
vi.mock('../../src/main/extensions/host', () => ({
  within: <T>(promise: Promise<T>) => promise,
  ExtensionHost: class {
    constructor(_id: string, _session: unknown, _preload: string, callbacks: unknown) {
      made.callbacks = callbacks;
    }
    load = async () => ({ id: 'a'.repeat(32), name: 'Fixture', version: '1.0', manifest: {} });
    addTab() {}
    selectTab() {}
    unload() {}
    get = () => null;
    actions = () => [];
  },
}));
const { Extensions } = await import('../../src/main/extensions/index');

const windows = ['w1', 'w2'].map((id) => ({ id, window: { name: id }, shell: { webContents: {} }, activeTabContents: null }));
const sent: Command[] = [];
/** Two windows on one chord: the first shows tab a, the second tab b. */
const state = {
  extensions: { x: { id: 'a'.repeat(32), profileId: 'default', path: '/ext', version: '1.0', notifiedVersion: '1.0' } },
  settings: {},
  chords: {},
  nodes: nodesFrom(['a', 'b', 'c'].map((id) => ({ kind: 'tab', id, chordId: 'c1', section: 'today', parentId: null, rank: id }) as unknown as SidebarNode)),
  windows: { w1: { id: 'w1', activeChordId: 'c1', activeTab: { c1: 'a' } }, w2: { id: 'w2', activeChordId: 'c1', activeTab: { c1: 'b' } } },
} as unknown as State;

beforeEach(() => {
  sent.length = 0;
  new Extensions({
    state: () => state,
    dispatch: (command: Command) => void sent.push(command),
    profileSession: () => ({}),
    windows: () => windows,
    windowById: (id: string) => windows.find((w) => w.id === id),
    nodeFor: (contents: { node: string }) => contents.node,
    liveTabs: () => [],
    changed: () => {},
  } as never).reconcile();
});
const show = (node: string, window: string) => (made.callbacks as HostCallbacks).selectTab({ node } as unknown as WebContents, windows.find((w) => w.id === window)!.window as unknown as BaseWindow);

it('shown in the other window already: it stays there', () => {
  show('b', 'w1');
  expect(sent).toEqual([]);
});

it('shown nowhere: in the window it was opened in', () => {
  show('c', 'w1');
  expect(sent).toEqual([{ t: 'tab.activate', windowId: 'w1', nodeId: 'c' }]);
});
