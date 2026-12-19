/**
 * Regression tests for stacked branch 3 (Medium bugs):
 * - Screenshots: evicting `last` on delete, clear, and forgetAll
 * - AutoPip: skipping crashed tabs before touching `contents.mainFrame`
 * - MiniWindows.closeIn: using `pageOf` so destroyed macOS views don't throw
 * - DevTools: `close` and `toggle` cancelling a queued reopen in `waiting`
 */
import type { NodeId, State } from '@chord/core';
import type { Session, WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: () => '/nowhere' },
  clipboard: { writeImage: vi.fn() },
  nativeImage: { createFromBuffer: () => ({ isEmpty: () => false }) },
  BaseWindow: class {},
  WebContentsView: class {},
  nativeTheme: { on: vi.fn(), off: vi.fn(), shouldUseDarkColors: false },
}));

const { AutoPip } = await import('../../src/main/auto-pip');
const { MiniWindows } = await import('../../src/main/mini-window');
const { DevTools } = await import('../../src/main/devtools');
const { Screenshots } = await import('../../src/main/screenshots/service');

describe('AutoPip crashed-tab guard', () => {
  it('skips crashed tabs without accessing contents.mainFrame', async () => {
    const mainFrameGetter = vi.fn(() => {
      throw new Error('Object has been destroyed or crashed');
    });
    const crashed = {
      isDestroyed: () => false,
      isCrashed: () => true,
      get mainFrame() {
        return mainFrameGetter();
      },
    } as unknown as WebContents;
    const pip = new AutoPip({
      state: () => ({ nodes: {}, live: {} }) as unknown as State,
      dispatch: vi.fn(),
      loaded: () => ['n1' as NodeId, 'n2' as NodeId],
      contents: () => crashed,
      enabled: () => true,
      shown: () => true,
    } as never);
    const internals = pip as unknown as { anotherInPip(except: NodeId): Promise<boolean> };
    expect(await internals.anotherInPip('n1' as NodeId)).toBe(false);
    expect(mainFrameGetter).not.toHaveBeenCalled();
  });
});

describe('MiniWindows.closeIn destroyed view safety', () => {
  it('does not throw when a mini window’s view has no live webContents (macOS)', () => {
    const minis = new MiniWindows({ tabs: { floatingAddress: () => undefined } } as never);
    const internals = minis as unknown as { open: Map<string, { nodeId: NodeId; target: null; promoted: boolean; page: { webContents: undefined }; window: { isDestroyed(): boolean }; fadeAndClose(): void }> };
    internals.open.set('m1', {
      nodeId: 'n1' as NodeId,
      target: null,
      promoted: false,
      page: { webContents: undefined },
      window: { isDestroyed: () => true },
      fadeAndClose: vi.fn(),
    });
    expect(minis.closeIn({} as Session)).toEqual([]);
  });
});

describe('DevTools waiting cancellation', () => {
  it('clears a queued reopen in waiting on close() and toggle()', () => {
    const dt = new DevTools({
      settings: () => ({ side: 'right', window: false }),
      page: () => undefined,
      sessionFor: () => ({}) as Session,
      wire: vi.fn(),
      changed: vi.fn(),
    } as never);
    const internals = dt as unknown as { waiting: Map<NodeId, object> };
    internals.waiting.set('n1' as NodeId, {});
    dt.close('n1' as NodeId);
    expect(internals.waiting.has('n1' as NodeId)).toBe(false);

    internals.waiting.set('n2' as NodeId, {});
    dt.toggle('n2' as NodeId);
    expect(internals.waiting.has('n2' as NodeId)).toBe(false);
  });
});

describe('Screenshots.last eviction', () => {
  it('evicts cached last screenshot on delete, clear, and forgetAll', async () => {
    const disk = { list: vi.fn(async () => []), remove: vi.fn(async () => undefined), clear: vi.fn(async () => undefined), png: vi.fn(async () => null) };
    const svc = new Screenshots({
      disk: disk as never,
      keep: () => true,
      assistantReady: () => false,
      askAssistant: vi.fn(),
      saveFile: vi.fn(),
    } as never);
    const internals = svc as unknown as { last: Map<string, { entry: { id: string } }> };
    const win = { id: 'w1', isPrivate: false, toast: vi.fn() } as never;

    internals.last.set('w1', { entry: { id: 's1' } });
    await svc.act(win, 's1', 'delete');
    expect(internals.last.has('w1')).toBe(false);

    internals.last.set('w1', { entry: { id: 's2' } });
    await svc.clear(win);
    expect(internals.last.has('w1')).toBe(false);

    internals.last.set('w1', { entry: { id: 's3' } });
    await svc.forgetAll();
    expect(internals.last.size).toBe(0);
  });
});
