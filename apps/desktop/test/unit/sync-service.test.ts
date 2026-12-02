/**
 * Main's side of sync (src/main/sync.ts) with the store's reducer behind it:
 * a chord another computer deleted never takes what only this computer has
 * (its Today tabs and open tabs move, a toast says where, and its Undo puts it
 * all back), and joining with *Use the synced setup* makes way before it
 * applies anything that would delete, so its one Undo covers everything.
 */
import { describe, expect, it, vi } from 'vitest';
import { apply, emptyApply, seedState, SYNC_OFF, nodeList, nodeOf, nodesFrom, type Chord, type Command, type State, type SyncApply, type TabNode } from '@chord/core';
import type { DataPush, SyncReply, SyncRequest } from '@chord/data';
import type { SyncView, Toast } from '@chord/ipc';

/** Whether the key kept opens here: by default it was kept on another computer, and this one's keyring can't read it. */
const keyring = vi.hoisted(() => ({ readable: false }));
vi.mock('electron', () => ({
  dialog: {},
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptStringAsync: async (text: string) => Buffer.from(text),
    decryptStringAsync: async () => {
      if (!keyring.readable) throw new Error('not this computer’s');
      return { result: Buffer.alloc(32, 7).toString('base64'), shouldReEncrypt: false };
    },
  },
}));
const { SyncService } = await import('../../src/main/sync');

const THEME = { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' as const };
const chord = (id: string, rank: string): Chord => ({ id, profileId: 'default', name: id.toUpperCase(), icon: 'W', theme: THEME, rank, createdAt: 1 });
const tab = (id: string, chordId: string, extra: Partial<TabNode> = {}): TabNode => ({
  kind: 'tab',
  id,
  chordId,
  section: 'pinned',
  parentId: null,
  rank: 'a0',
  url: `https://${id}.test/`,
  title: id,
  pinnedUrl: `https://${id}.test/`,
  customTitle: null,
  favicon: null,
  lastActiveAt: 1,
  createdAt: 1,
  ...extra,
});

/** A store with this computer's chords: its first-run one, and "x", shown, with a Today tab and a pinned one. */
function harness(reply: (request: SyncRequest) => SyncReply, waiting: (key: string) => boolean = () => false) {
  let n = 0;
  const ctx = { now: 1000, newId: () => `id-${++n}` };
  let state: State = seedState({ now: 1000, newId: ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
  const home = Object.keys(state.chords)[0]!;
  const windowId = Object.keys(state.windows)[0]!;
  state = {
    ...state,
    chords: { ...state.chords, x: chord('x', 'b0') },
    nodes: nodesFrom([...nodeList(state), tab('d', 'x', { section: 'today', pinnedUrl: null }), tab('p', 'x')]),
    windows: { ...state.windows, [windowId]: { ...state.windows[windowId]!, activeChordId: 'x', activeTab: { ...state.windows[windowId]!.activeTab, x: 'd' } } },
  };
  const commands: Command[] = [];
  const toasts: Toast[] = [];
  let flushing: () => void = () => undefined;
  // Writes chord-data refused, waiting to go again (persistence says so): `setUnsaved` sets it.
  let unsaved = 0;
  const views: SyncView[] = [];
  let push: ((message: DataPush) => void) | null = null;
  const dispatch = (command: Command) => {
    commands.push(command);
    state = apply(state, command, ctx).state;
  };
  const service = new SyncService({
    data: { sync: async (request) => reply(request), flush: async () => flushing(), unsaved: () => unsaved, waiting, onPush: (listener) => (push = listener) },
    state: () => state,
    dispatch,
    effects: { syncSites: async () => undefined },
    toast: (_windowId, toast) => toasts.push(toast),
    lastWindow: () => windowId,
    notify: (view) => views.push(view),
    info: () => ({ name: 'Desk', os: 'Linux', app: '0.5.0' }),
    platform: 'linux',
    folder: () => '/home',
  });
  return { service, home, windowId, commands, toasts, views, whenFlushed: (then: () => void) => void (flushing = then), setUnsaved: (to: number) => void (unsaved = to), dispatch, state: () => state, push: (apply: SyncApply) => push!({ push: 'sync.apply', apply }), raw: (message: DataPush) => push!(message) };
}

describe('a chord another computer deleted', () => {
  it('its Today tabs move to another chord, a toast says where, and its Undo brings everything back', async () => {
    const h = harness(() => ({}));
    h.push({ ...emptyApply(), gone: { ...emptyApply().gone, chords: ['x'] } });
    await vi.waitFor(() => expect(h.toasts).toHaveLength(1));
    expect(h.state().chords['x']).toBeUndefined();
    expect(nodeOf(h.state(), 'd')).toMatchObject({ chordId: h.home, section: 'today' });
    expect(h.toasts[0]!.message).toBe('“X” was deleted on another computer. Its tab moved to “Personal”.');
    h.dispatch((h.toasts[0]!.action as { command: Command }).command);
    expect(h.state().chords['x']).toBeDefined();
    expect(nodeOf(h.state(), 'p')).toMatchObject({ chordId: 'x', section: 'pinned' });
    expect(nodeOf(h.state(), 'd')).toMatchObject({ chordId: 'x', section: 'today' });
  });
});

describe('a chord another computer deleted, while a change of yours to it waits', () => {
  it('its tabs’ tombstones wait with it, so when it goes it takes them, kept for its Undo', async () => {
    const asked: SyncRequest[] = [];
    let waits = true;
    const h = harness((request) => (asked.push(request), {}), (key) => waits && key === 'chord:x');
    // Yours is written with the flush that follows: then what waited for it is asked for again.
    h.whenFlushed(() => (waits = false));
    h.push({ ...emptyApply(), gone: { ...emptyApply().gone, chords: ['x'], nodes: [{ id: 'p', kind: 'tab' }] } });
    await vi.waitFor(() => expect(asked.some((r) => r.type === 'sync.repush')).toBe(true));
    expect(nodeOf(h.state(), 'p')).toMatchObject({ chordId: 'x', section: 'pinned' });
    expect(asked.find((r) => r.type === 'sync.repush')).toMatchObject({ keys: expect.arrayContaining(['chord:x', 'node:p']) });
  });
});

describe('what waits for another change of yours', () => {
  it('a tab held with its chord’s deletion is asked for again only once that change is written, never straight away (S15 §13, the ninth review)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const asked: SyncRequest[] = [];
      // The change to the chord stays refused (a full disk): never written.
      const h = harness((request) => (asked.push(request), {}), (key) => key === 'chord:x');
      h.push({ ...emptyApply(), gone: { ...emptyApply().gone, chords: ['x'], nodes: [{ id: 'p', kind: 'tab' }] } });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(asked.filter((r) => r.type === 'sync.repush')).toEqual([]);
      expect(nodeOf(h.state(), 'p')).toMatchObject({ chordId: 'x', section: 'pinned' });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('turning sync off while chord-data refuses writes', () => {
  it('waits: the synced copy isn’t cleared while what sync applied here isn’t all in chord.db; once it is, sync turns off', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const asked: SyncRequest[] = [];
      const h = harness((request) => {
        asked.push(request);
        return {};
      });
      h.setUnsaved(3);
      h.service.hold('off');
      await vi.advanceTimersByTimeAsync(6_000);
      expect(asked.some((r) => r.type === 'sync.off')).toBe(false);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(asked.some((r) => r.type === 'sync.off')).toBe(false);
      // The writes are in: the next try turns it off.
      h.setUnsaved(0);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(asked.find((r) => r.type === 'sync.off')).toEqual({ type: 'sync.off' });
      expect(h.toasts.some((t) => t.id === 'sync:unsaved')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Undo while turning sync off waits for chord-data’s writes (#590)', () => {
  it('pressed while the writes are still going: sync stays on, and nothing turns it off after', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const asked: SyncRequest[] = [];
      const h = harness((request) => {
        asked.push(request);
        return {};
      });
      let release: () => void = () => undefined;
      h.whenFlushed(() => new Promise<void>((resolve) => (release = resolve)));
      h.service.hold('off');
      const undo = (h.toasts.find((t) => t.id === 'sync:pending')!.action as { command: { t: 'sync.undo'; token: string } }).command;
      // Its moment to undo passes: turning off begins, and waits for the writes.
      await vi.advanceTimersByTimeAsync(10_000);
      // Undo, before the writes are in.
      h.service.undo(undo.token);
      release();
      await vi.advanceTimersByTimeAsync(180_000);
      expect(asked.some((r) => r.type === 'sync.off')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('turning sync off while chord-data keeps refusing writes', () => {
  it('waits two minutes at most: then sync turns off keeping its merged copy, and a toast says how many changes aren’t saved yet', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const asked: SyncRequest[] = [];
      const h = harness((request) => {
        asked.push(request);
        return {};
      });
      h.setUnsaved(3);
      h.service.hold('off');
      await vi.advanceTimersByTimeAsync(6_000 + 90_000);
      expect(asked.some((r) => r.type === 'sync.off')).toBe(false);
      await vi.advanceTimersByTimeAsync(45_000);
      expect(asked.find((r) => r.type === 'sync.off')).toEqual({ type: 'sync.off', keep: true });
      expect(h.toasts.find((t) => t.id === 'sync:unsaved')?.message).toMatch(/3 changes it brought aren’t saved on this computer yet/);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('turning sync off or removing a computer, refused (S15 §13, the ninth review)', () => {
  it('a disk so full even that’s refused: sync is as it was, and a toast says why and how to go on', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const h = harness((request) => (request.type === 'sync.off' || request.type === 'sync.remove' ? { problem: 'full' } : {}));
      h.service.hold('off');
      await vi.advanceTimersByTimeAsync(6_000);
      expect(h.toasts.at(-1)).toMatchObject({ id: 'sync:pending', message: 'Sync couldn’t turn off: this computer’s disk is full. Make some room, then try again.' });
      h.service.hold('remove', 'other');
      await vi.advanceTimersByTimeAsync(6_000);
      expect(h.toasts.at(-1)?.message).toBe('Couldn’t remove that computer from sync: this computer’s disk is full. Make some room, then try again.');
    } finally {
      vi.useRealTimers();
    }
  });

  it('chord-data failing outright: said, never thrown at a timer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const h = harness((request) => {
        if (request.type === 'sync.off') throw new Error('chord-data: closed');
        return {};
      });
      h.service.hold('off');
      await vi.advanceTimersByTimeAsync(6_000);
      expect(h.toasts.at(-1)?.message).toBe('Sync couldn’t turn off. Try again from Settings.');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('quitting while Turn off or Remove waits for its Undo', () => {
  it('it happens now (quitting is no Undo), the folder given a moment only; with what sync applied not all saved, keeping the merged copy', async () => {
    const asked: SyncRequest[] = [];
    const h = harness((request) => (asked.push(request), {}));
    h.service.hold('off');
    await h.service.quit();
    expect(asked.filter((r) => r.type === 'sync.off')).toEqual([{ type: 'sync.off', quitting: true }]);
    h.setUnsaved(2);
    h.service.hold('off');
    await h.service.quit();
    expect(asked.filter((r) => r.type === 'sync.off').at(-1)).toEqual({ type: 'sync.off', keep: true, quitting: true });
    h.service.hold('remove', 'other');
    await h.service.quit();
    expect(asked.filter((r) => r.type === 'sync.remove')).toEqual([{ type: 'sync.remove', device: 'other' }]);
  });
});

describe('the merged copy kept after turning off', () => {
  it('at launch, what chord.db lacks of it applied and saved, then it goes; still refused (a full disk), kept, and tried again later', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const asked: SyncRequest[] = [];
      const h = harness((request) => {
        asked.push(request);
        return request.type === 'sync.status' ? { status: SYNC_OFF, kept: true } : {};
      });
      h.setUnsaved(1);
      await h.service.afterLaunch();
      await vi.advanceTimersByTimeAsync(0);
      expect(asked).toContainEqual({ type: 'sync.reconcile', wait: true });
      expect(asked.some((r) => r.type === 'sync.forget')).toBe(false);
      h.setUnsaved(0);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(asked.filter((r) => r.type === 'sync.forget')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('an apply that fails', () => {
  it('nothing’s confirmed or lost: chord-data is asked to reconcile, later and later', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const asked: SyncRequest[] = [];
      const h = harness((request) => {
        asked.push(request);
        return {};
      });
      // The store throws applying it (here, effects that can't be applied).
      const effects = { host: 'x.test', wet: true, css: '', cssOn: true, hidden: [], presets: [], assistant: [], updatedAt: 1 };
      (h.service as unknown as { options: { effects: { syncSites(): Promise<void> } } }).options.effects.syncSites = async () => {
        throw new Error('the sanitizer failed');
      };
      h.push({ ...emptyApply(), effects: [effects as never] });
      await vi.advanceTimersByTimeAsync(200);
      expect(asked.some((r) => r.type === 'sync.reconcile')).toBe(false);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(asked.filter((r) => r.type === 'sync.reconcile')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('after a launch', () => {
  it('with a key kept that opens here: sync carries on, and never asks for the passphrase or says it’s paused, not even while the key is read', async () => {
    keyring.readable = true;
    try {
      const h = harness((request) => {
        if (request.type === 'sync.status') return { status: { ...SYNC_OFF, state: 'locked' }, keyBlob: 'a2V5' };
        if (request.type === 'sync.start') return { status: { ...SYNC_OFF, state: 'on' } };
        return {};
      });
      expect(h.service.view()).toMatchObject({ state: 'off', opening: false });
      await h.service.afterLaunch();
      expect(h.views.filter((v) => v.state === 'locked').every((v) => v.opening)).toBe(true);
      expect(h.views.at(-1)).toMatchObject({ state: 'on', opening: false, keyKept: true });
      expect(h.toasts).toEqual([]);
    } finally {
      keyring.readable = false;
    }
  });

  it('with no key kept: once that’s known, Settings asks, and a toast says so once', async () => {
    const h = harness((request) => (request.type === 'sync.status' ? { status: { ...SYNC_OFF, state: 'locked' } } : {}));
    await h.service.afterLaunch();
    expect(h.views.at(-1)).toMatchObject({ state: 'locked', opening: false });
    expect(h.toasts.map((t) => t.id)).toEqual(['sync:locked']);
    await h.service.refresh();
    expect(h.toasts).toHaveLength(1);
  });
});

describe('a profile copied from another computer', () => {
  it('its kept key can’t be read here: unlocking asks for a new id', async () => {
    const asked: SyncRequest[] = [];
    const h = harness((request) => {
      asked.push(request);
      if (request.type === 'sync.status') return { status: { ...SYNC_OFF, state: 'locked' }, keyBlob: 'a2V5' };
      if (request.type === 'sync.unlock') return { key: new Uint8Array(32), status: { ...SYNC_OFF, state: 'on' } };
      return {};
    });
    await h.service.afterLaunch();
    await h.service.unlock('correct horse battery staple');
    expect(asked.find((r) => r.type === 'sync.unlock')).toMatchObject({ rebind: true });
    // Once unlocked, not again.
    await h.service.unlock('correct horse battery staple');
    expect(asked.filter((r) => r.type === 'sync.unlock').at(-1)).not.toHaveProperty('rebind');
  });
});

describe('joining with Use the synced setup', () => {
  it('the synced chords come first, then this computer’s make way, then what deletes: one Undo brings all of this computer’s back', async () => {
    const apply: SyncApply = { ...emptyApply(), chords: [chord('synced', 'c0')], gone: { ...emptyApply().gone, chords: ['x'] } };
    const h = harness((request) => (request.type === 'sync.choose' ? { apply, replace: { to: 'synced', keep: ['synced'] }, status: { ...SYNC_OFF, state: 'on' } } : {}));
    const result = await h.service.choose('synced');
    expect(result.ok).toBe(true);
    expect(h.commands.map((c) => c.t)).toEqual(['sync.apply', 'sync.replace', 'sync.apply']);
    expect(Object.keys(h.state().chords)).toEqual(['synced']);
    const undo = h.toasts.find((t) => t.id === 'sync:replaced')!;
    expect(undo.message).toBe('This computer’s 2 chords made way for the synced setup');
    h.dispatch((undo.action as { command: Command }).command);
    expect(h.state().chords['x']).toBeDefined();
    expect(h.state().chords[h.home]).toBeDefined();
    expect(nodeOf(h.state(), 'p')).toMatchObject({ chordId: 'x' });
    expect(nodeOf(h.state(), 'd')).toMatchObject({ chordId: 'x', section: 'today' });
  });
});

describe('making way fails (security review)', () => {
  it('chord-data can’t say what waits: the changes after it still apply, and it’s asked for again later', async () => {
    const fail = (): never => {
      throw new Error('chord-data is gone');
    };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const asked: SyncRequest[] = [];
      let broken = true;
      const h = harness((request) => (asked.push(request), {}), () => (broken ? fail() : false));
      h.raw({ push: 'sync.makeWay', chordIds: ['x'], to: h.home });
      await vi.advanceTimersByTimeAsync(0);
      broken = false;
      h.push({ ...emptyApply(), gone: { ...emptyApply().gone, chords: ['x'] } });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(h.state().chords['x']).toBeUndefined();
      expect(h.toasts.map((t) => t.message)).toEqual(['“X” was deleted on another computer. Its tab moved to “Personal”.']);
      await vi.advanceTimersByTimeAsync(4_000);
      expect(asked.filter((r) => r.type === 'sync.reconcile')).toHaveLength(1);
      expect(error).toHaveBeenCalledWith('Sync couldn’t make way for the synced setup:', expect.any(Error));
    } finally {
      error.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe('#592: this computer’s own-proxy chords, told to chord-data (#604 r1, N2)', () => {
  it('told at once, again only when the list changes, again after chord-data starts over, and again after a failed telling', async () => {
    const told: string[][] = [];
    let fail = false;
    const h = harness((request) => {
      if (request.type !== 'sync.ownProxies') return {};
      if (fail) {
        fail = false;
        throw new Error('chord-data gone');
      }
      told.push(request.chords);
      return {};
    });
    const settle = () => new Promise<void>((done) => setImmediate(done));
    h.service.ownProxies();
    await settle();
    expect(told).toEqual([[]]);
    // Nothing changed: nothing told.
    h.service.ownProxies();
    await settle();
    expect(told).toEqual([[]]);
    // A chord gets its own proxy.
    h.dispatch({ t: 'chord.proxy', chordId: h.home, proxy: { mode: 'none', server: null, pac: null }, profileId: '019a0000-0000-7000-8000-000000000604' });
    h.service.ownProxies();
    await settle();
    expect(told).toEqual([[], [h.home]]);
    // chord-data started over: told again, as it is.
    await h.service.restarted();
    await settle();
    expect(told).toEqual([[], [h.home], [h.home]]);
    // A telling that fails is told again with the next look, though nothing changed.
    fail = true;
    h.dispatch({ t: 'chord.proxy', chordId: h.home, proxy: null });
    h.service.ownProxies();
    await settle();
    expect(told).toEqual([[], [h.home], [h.home]]);
    h.service.ownProxies();
    await settle();
    expect(told).toEqual([[], [h.home], [h.home], []]);
  });
});
