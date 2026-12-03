/**
 * Sync end to end on one computer, without a folder: main's SyncService and
 * chord-data's SyncController wired together over a real chord.db, a
 * stand-in worker saying what it read, and the store's reducer applying what
 * main is pushed (its writes marked as sync's, as persistence marks them).
 * Reconciling is a diff of what chord.db has against the merged copy (S15
 * §13): what arrives before what it depends on (a tab before its chord or its
 * folder, a folder moved into a loop, a Favorite past the row's room) lands
 * once that comes; a write chord-data refused lands at the next launch; and
 * what this computer always keeps otherwise is pushed again only to apply as
 * nothing.
 */
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apply, localSettingFields, neverSiteKey, DEFAULT_SETTINGS, MAX_FAVORITES, restoreState, seedState, settingFields, passwordChordField, nodeOf, nodeList, type Command, type DataRecord, type Repaired, type SegmentCursor, type State } from '@chord/core';
import { ChordDatabase } from '@chord/data/db';
import { opKey, opOrigin, opsForState, opsFromPatches, originOf, repairWrites, type DataPush, type WriteOp, type WriteSeq } from '@chord/data';
import { SyncController, type WorkerLike } from '../../src/data/sync';
import type { FromWorker, ToWorker } from '../../src/data/sync-worker-core';

vi.mock('electron', () => ({
  dialog: {},
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptStringAsync: async (text: string) => Buffer.from(text),
    decryptStringAsync: async () => ({ result: Buffer.alloc(32, 7).toString('base64'), shouldReEncrypt: false }),
  },
}));
const { SyncService } = await import('../../src/main/sync');

class FakeWorker extends EventEmitter {
  readonly posted: ToWorker[] = [];
  private readonly waiting: { match: (m: ToWorker) => boolean; done: () => void }[] = [];
  postMessage(message: ToWorker): void {
    this.posted.push(message);
    for (const w of [...this.waiting]) {
      if (!w.match(message)) continue;
      this.waiting.splice(this.waiting.indexOf(w), 1);
      w.done();
    }
  }
  /** When the controller has posted a message like that (or already had): by what it posts, never by how long it took (#265). */
  posts(match: (m: ToWorker) => boolean): Promise<void> {
    if (this.posted.some(match)) return Promise.resolve();
    return new Promise((done) => this.waiting.push({ match, done }));
  }
  unref(): this {
    return this;
  }
  terminate(): Promise<number> {
    return Promise.resolve(0);
  }
  say(message: FromWorker): void {
    this.emit('message', message);
  }
}

const THEME = { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' as const };
const SEED = { now: 1000, theme: THEME, homeUrl: 'https://home.test/' };
const INFO = { name: 'Desk', os: 'Linux', app: '0.5.0' };
const A = '000000000000000a';
const B = '000000000000000b';
let n = 0;
const ctx = { now: 5000, newId: () => `id-${++n}` };
let clock = Date.now() + 1000;
/** A stamp from another computer, later than anything this one has written, and later than the one before. */
const at = (device: string): DataRecord['at'] => [(clock = Math.max(clock + 1, Date.now() + 1000)), 0, device];

let dir: string;
let db: ChordDatabase;
let state: State;
/** chord-data refuses main's next writes (a full disk), as many as this says. */
let refuse = 0;
let writes = 0;
/** Writes main has made and persistence hasn't sent yet (`hold`), coalesced by entity as persistence does; `release` sends them. */
let held: Map<string, WriteOp> | null = null;
let release: () => void = () => undefined;
let running: { controller: SyncController; worker: FakeWorker; pushes: DataPush[] } | null = null;
/** When chord-data last took a change of yours to each entity, by its write count (persistence's writtenAt, #276). */
let writtenAt = new Map<string, WriteSeq>();

/** A write chord-data takes, as writes.ts takes one: written, counted (tookWrite), and a change of yours remembered. */
function written(controller: SyncController, ops: WriteOp[]): void {
  db.write(ops);
  const seq = controller.tookWrite();
  for (const op of ops) if (opOrigin(op) === 'user') writtenAt.set(opKey(op), seq);
}

/**
 * persistence.waitingHere: a change of yours to `key` still in persistence's queue (`held`), or taken by chord-data
 * since sync planned what it pushed (`since`). Main puts off what sync pushed of it until it's planned again.
 */
function waiting(key: string, since?: WriteSeq): boolean {
  if ([...(held?.values() ?? [])].some((op) => opOrigin(op) === 'user' && opKey(op) === key)) return true;
  const at = writtenAt.get(key);
  return since !== undefined && at !== undefined && at.run === since.run && at.n > since.n;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'chord-sync-roundtrip-'));
  db = new ChordDatabase(join(dir, 'chord.db'), 'linux');
  state = seedState({ ...SEED, newId: ctx.newId });
  db.write(opsForState(state));
  db.sync.setMeta({ on: true, folder: dir, generation: 1, name: 'Desk', own: { generation: 1, device: db.device(), segment: 1, size: 100, frames: 1 } });
  db.atomically(() => db.sync.addLocal('all'));
  refuse = 0;
  writes = 0;
  held = null;
  writtenAt = new Map();
});
afterEach(() => {
  running?.controller.close();
  running = null;
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/**
 * Chord launched: chord-data's side and main's, wired; what's merged but not applied is asked for, as after any
 * launch. \`fromDisk\`: main's state read back from chord.db, as a relaunch reads it.
 */
async function launch({ fromDisk = false } = {}): Promise<{ controller: SyncController; worker: FakeWorker; pushes: DataPush[] }> {
  running?.controller.close();
  if (fromDisk) state = restoreState(db.load(), { ...SEED, newId: ctx.newId });
  const worker = new FakeWorker();
  const pushes: DataPush[] = [];
  let listener: (push: DataPush) => void = () => undefined;
  const controller = new SyncController(
    () => db,
    (push) => {
      pushes.push(push);
      listener(push);
    },
    () => worker as unknown as WorkerLike,
  );
  const service = new SyncService({
    data: { sync: (request) => controller.handle(request), flush: async () => undefined, unsaved: () => 0, waiting, onPush: (l) => (listener = l) },
    state: () => state,
    // The store: the reducer, then what changed written by chord-data (marked as sync's when it came from sync, as
    // persistence does), or refused, as chord-data refuses a batch on a full disk.
    dispatch: (command: Command) => {
      const before = state;
      const result = apply(state, command, ctx);
      state = result.state;
      const origin = originOf(command);
      const ops = opsFromPatches(result.patches, result.state, before).map((op): WriteOp => (origin === 'user' ? op : { ...op, origin }));
      if (ops.length === 0) return;
      if (held) {
        // Persistence's queue: a change of yours to an entity takes the place of sync's waiting one; theirs after yours waits behind it.
        for (const op of ops) {
          if (opOrigin(op) === 'user') {
            held.delete(`${opKey(op)}#auto`);
            held.set(opKey(op), op);
          } else held.set(`${opKey(op)}#auto`, op);
        }
        return;
      }
      if (refuse > 0) {
        refuse--;
        controller.writeRefused();
        return;
      }
      written(controller, ops);
      writes++;
      controller.afterWrite();
    },
    effects: { syncSites: async () => undefined },
    toast: () => undefined,
    lastWindow: () => null,
    notify: () => undefined,
    info: () => INFO,
    platform: 'linux',
    folder: () => dir,
  });
  release = () => {
    const ops = [...(held?.values() ?? [])];
    held = null;
    if (ops.length === 0) return;
    written(controller, ops);
    writes++;
    controller.afterWrite();
  };
  if (db.sync.meta.on) await controller.handle({ type: 'sync.start', key: new Uint8Array(32), info: INFO });
  await service.afterLaunch();
  running = { controller, worker, pushes };
  return running;
}

const cursor = (offset: number): SegmentCursor => ({ head: 'h', offset, frame: 2, snapshot: true });
let batch = 0;
/** One pass of the stand-in worker: a step of \`device\`'s records, merged and answered, then the pass's end. */
/**
 * The worker reads `records` from `device`, then says its pass is done as soon as the controller has acked, as a real
 * worker can: however long the merge takes (#265), and with no gap before pass-done for a write to land in (#276; main's
 * put-off, `waiting`, keeps the order).
 */
async function read(worker: FakeWorker, device: string, records: DataRecord[]): Promise<void> {
  const id = ++batch;
  worker.say({ t: 'busy', op: 'pass' });
  worker.say({ t: 'records', id, device, segment: 1, records, cursor: cursor(100 + id), refused: 0 });
  await worker.posts((m) => m.t === 'ack' && m.id === id);
  worker.say({ t: 'pass-done', look: { state: 'ok' }, seen: {}, wrote: {}, tooMany: false, cluttered: false, unfinished: false, blocked: [] });
  worker.say({ t: 'idle' });
}
/** Long enough for what's pushed to be applied, and for a reconcile a write made due to run. */
const quiet = (ms = 2_800) => new Promise((resolve) => setTimeout(resolve, ms));
/** Until `done`, a `step` at a time: by what's happened, never a deadline (bounded, so a test that never gets there fails). */
async function until(done: () => boolean, step: () => Promise<unknown>, steps = 5_000): Promise<void> {
  for (let i = 0; !done(); i++) {
    if (i >= steps) throw new Error(`still waiting after ${steps} steps`);
    await step();
  }
}

const chordRecord = (id: string, name: string, extra: Record<string, unknown> = {}): DataRecord => ({
  type: 'chord',
  id,
  at: at(A),
  set: { name, icon: 'W', theme: THEME, rank: 'az', profile: 'default', created: 1, deleted: false, ...extra },
});
const folderRecord = (id: string, chord: string, parent: string | null = null, device = A): DataRecord => ({
  type: 'folder',
  id,
  at: at(device),
  set: { pos: { chord, section: 'pinned', parent, rank: 'a5' }, title: `Folder ${id}`, collapsed: false, created: 1, deleted: false },
});
const moveRecord = (type: 'folder' | 'tab', id: string, chord: string, parent: string | null, device: string): DataRecord => ({ type, id, at: at(device), set: { pos: { chord, section: 'pinned', parent, rank: 'a5V' } } });
const tabRecord = (id: string, chord: string, parent: string | null): DataRecord => ({
  type: 'tab',
  id,
  at: at(B),
  set: { pos: { chord, section: 'pinned', parent, rank: 'a6' }, pinnedUrl: 'https://mail.test/', title: 'Mail', customTitle: null, muted: false, created: 1, deleted: false },
});
const favoriteRecord = (i: number, device = A): DataRecord => ({ type: 'favorite', id: `fav-${i}`, at: at(device), set: { url: `https://fav${i}.test/`, title: `Favorite ${i}`, rank: `a${String(i).padStart(3, '0')}V`, created: 1, deleted: false } });
const applies = (pushes: DataPush[]) => pushes.filter((p) => p.push === 'sync.apply');
const home = () => Object.keys(state.chords)[0]!;

describe('what arrives before what it depends on', { timeout: 20_000 }, () => {
  it('a tab another computer pinned into a chord made on a third, read before that chord: it waits; once the chord comes, it’s in it; relaunched twice, nothing is pushed again', async () => {
    const first = await launch();
    await read(first.worker, B, [tabRecord('tab-b', 'chord-a', null)]);
    await quiet(200);
    expect(nodeOf(state, 'tab-b')).toBeUndefined();
    await read(first.worker, A, [chordRecord('chord-a', 'Work')]);
    await vi.waitFor(() => expect(nodeOf(state, 'tab-b')).toMatchObject({ chordId: 'chord-a', section: 'pinned' }), { timeout: 6_000 });
    for (let i = 0; i < 2; i++) {
      const again = await launch();
      await quiet(300);
      expect(applies(again.pushes)).toEqual([]);
    }
  });

  it('a tab read before the folder it’s in: at the top meanwhile; once the folder comes, in it', async () => {
    const first = await launch();
    await read(first.worker, B, [tabRecord('tab-b', home(), 'folder-a')]);
    await vi.waitFor(() => expect(nodeOf(state, 'tab-b')).toMatchObject({ chordId: home(), parentId: null }));
    await read(first.worker, A, [folderRecord('folder-a', home())]);
    await vi.waitFor(() => expect(nodeOf(state, 'tab-b')).toMatchObject({ parentId: 'folder-a' }), { timeout: 6_000 });
  });

  it('a tab waiting on a folder that’s in another chord, until that folder moves into its own: then it’s in it', async () => {
    const first = await launch();
    await read(first.worker, A, [chordRecord('chord-d', 'Elsewhere'), folderRecord('folder-f', 'chord-d')]);
    await vi.waitFor(() => expect(nodeOf(state, 'folder-f')).toMatchObject({ chordId: 'chord-d' }));
    await read(first.worker, B, [tabRecord('tab-b', home(), 'folder-f')]);
    await vi.waitFor(() => expect(nodeOf(state, 'tab-b')).toMatchObject({ chordId: home(), parentId: null }));
    await read(first.worker, A, [moveRecord('folder', 'folder-f', home(), null, A)]);
    await vi.waitFor(() => expect(nodeOf(state, 'tab-b')).toMatchObject({ parentId: 'folder-f' }), { timeout: 6_000 });
  });

  it('a loop: X moves B out of A, Y moves A into B, and Y’s comes first; once X’s comes, A is in B', async () => {
    const first = await launch();
    // A, with B in it.
    await read(first.worker, A, [folderRecord('fa', home()), folderRecord('fb', home(), 'fa')]);
    await vi.waitFor(() => expect(nodeOf(state, 'fb')).toMatchObject({ parentId: 'fa' }));
    // Y moves A into B: with B still in A, a loop, so A stays at the top for now.
    await read(first.worker, B, [moveRecord('folder', 'fa', home(), 'fb', B)]);
    await quiet(300);
    expect(nodeOf(state, 'fa')).toMatchObject({ parentId: null });
    // X moves B out of A (read after Y's): no loop now, and A goes into B.
    await read(first.worker, A, [moveRecord('folder', 'fb', home(), null, A)]);
    await vi.waitFor(() => expect(nodeOf(state, 'fa')).toMatchObject({ parentId: 'fb' }), { timeout: 6_000 });
    expect(nodeOf(state, 'fb')).toMatchObject({ parentId: null });
  });

  it('a tab in a chord deleted here: it waits; Undo brings the chord back, and the tab lands in it', async () => {
    const first = await launch();
    await read(first.worker, A, [chordRecord('chord-k', 'Kept')]);
    await vi.waitFor(() => expect(state.chords['chord-k']).toBeDefined());
    first.worker.posted.length = 0;
    const windowId = Object.keys(state.windows)[0]!;
    // Deleted here; meanwhile another computer pins a tab into it.
    const dispatchHere = (command: Command) => {
      const result = apply(state, command, ctx);
      state = result.state;
      written(first.controller, opsFromPatches(result.patches, result.state));
      first.controller.afterWrite();
    };
    dispatchHere({ t: 'chord.delete', chordId: 'chord-k' });
    expect(state.chords['chord-k']).toBeUndefined();
    await read(first.worker, B, [tabRecord('tab-k', 'chord-k', null)]);
    await quiet(300);
    expect(nodeOf(state, 'tab-k')).toBeUndefined();
    dispatchHere({ t: 'chord.restore', windowId, chordId: 'chord-k' });
    await vi.waitFor(() => expect(nodeOf(state, 'tab-k')).toMatchObject({ chordId: 'chord-k' }), { timeout: 6_000 });
  });

  it('a Favorite past the row’s room (48): not here; once one goes, it’s offered again and lands', async () => {
    const first = await launch();
    await read(first.worker, A, Array.from({ length: MAX_FAVORITES }, (_, i) => favoriteRecord(i)));
    await vi.waitFor(() => expect(Object.keys(state.favorites)).toHaveLength(MAX_FAVORITES), { timeout: 6_000 });
    await read(first.worker, B, [favoriteRecord(99, B)]);
    await quiet(300);
    expect(state.favorites['fav-99']).toBeUndefined();
    const result = apply(state, { t: 'favorite.remove', favoriteId: 'fav-0' }, ctx);
    state = result.state;
    written(first.controller, opsFromPatches(result.patches, result.state));
    first.controller.afterWrite();
    await vi.waitFor(() => expect(state.favorites['fav-99']).toBeDefined(), { timeout: 6_000 });
  });
});

describe('a Favorite refused as a twin', { timeout: 20_000 }, () => {
  it('another computer’s Favorite at an address one here has: not here; once that one’s address changes, it lands, and no idle look had skipped it', async () => {
    const first = await launch();
    const atUrl = (id: string, url: string, device: string): DataRecord => ({ type: 'favorite', id, at: at(device), set: { url, title: id, rank: id === 'fav-x' ? 'a1' : 'a2', created: 1, deleted: false } });
    await read(first.worker, A, [atUrl('fav-x', 'https://same.test/', A)]);
    await vi.waitFor(() => expect(state.favorites['fav-x']).toBeDefined());
    await read(first.worker, B, [atUrl('fav-y', 'https://same.test/', B)]);
    await quiet(300);
    expect(state.favorites['fav-y']).toBeUndefined();
    // An idle look meanwhile: pushed once more, and applies as nothing.
    await first.controller.reconcile({ idle: true });
    await quiet(300);
    expect(state.favorites['fav-y']).toBeUndefined();
    // The one here moves to another address (another computer's change, applied): the address is free.
    await read(first.worker, A, [{ type: 'favorite', id: 'fav-x', at: at(A), set: { url: 'https://moved.test/' } }]);
    await vi.waitFor(() => expect(state.favorites['fav-y']).toMatchObject({ url: 'https://same.test/' }), { timeout: 6_000 });
  });
});

describe('a write chord-data refused', { timeout: 20_000 }, () => {
  it('a chord renamed elsewhere, its write refused (a full disk): on screen meanwhile, not in chord.db; the next launch reads it back, finds it different, and it lands', async () => {
    const first = await launch();
    refuse = 1;
    await read(first.worker, A, [{ type: 'chord', id: home(), at: at(A), set: { name: 'Renamed elsewhere' } }]);
    await vi.waitFor(() => expect(state.chords[home()]).toMatchObject({ name: 'Renamed elsewhere' }));
    expect(db.load()!.chords.find((c) => c.id === home())!.name).not.toBe('Renamed elsewhere');
    await launch({ fromDisk: true });
    await vi.waitFor(() => expect(db.load()!.chords.find((c) => c.id === home())!.name).toBe('Renamed elsewhere'), { timeout: 6_000 });
    expect(state.chords[home()]).toMatchObject({ name: 'Renamed elsewhere' });
  });
});

describe('a deletion made before its apply is written', { timeout: 20_000 }, () => {
  it('another computer’s Favorite, applied, and removed here before the apply was written (the write that lands is the deletion): stamped gone, sent, and it doesn’t come back', async () => {
    const first = await launch();
    held = new Map();
    await read(first.worker, A, [favoriteRecord(1)]);
    await vi.waitFor(() => expect(state.favorites['fav-1']).toBeDefined());
    const result = apply(state, { t: 'favorite.remove', favoriteId: 'fav-1' }, ctx);
    state = result.state;
    for (const op of opsFromPatches(result.patches, result.state)) {
      // As persistence's queue has it: yours takes the place of sync's waiting write.
      held!.delete(`${opKey(op)}#auto`);
      held!.set(opKey(op), op);
    }
    expect([...held!.values()]).toEqual([{ k: 'favorite', id: 'fav-1', value: null }]);
    release();
    expect(db.sync.outbox().records.some((r) => r.type === 'favorite' && r.id === 'fav-1' && r.set['deleted'] === true)).toBe(true);
    const pushed = applies(first.pushes).length;
    await first.controller.reconcile();
    await quiet(500);
    expect(state.favorites['fav-1']).toBeUndefined();
    expect(applies(first.pushes).slice(pushed).some((p) => p.push === 'sync.apply' && p.apply.favorites.some((f) => f.id === 'fav-1'))).toBe(false);
  });
});

describe('turned off while chord-data refuses writes', { timeout: 20_000 }, () => {
  it('the merged copy is kept: the next launch puts back what chord.db lacks of it, and once it lacks nothing, the copy goes', async () => {
    const first = await launch();
    refuse = 1;
    await read(first.worker, A, [{ type: 'chord', id: home(), at: at(A), set: { name: 'Renamed elsewhere' } }]);
    await vi.waitFor(() => expect(state.chords[home()]).toMatchObject({ name: 'Renamed elsewhere' }));
    await first.controller.handle({ type: 'sync.off', keep: true });
    expect(db.load()!.chords.find((c) => c.id === home())!.name).not.toBe('Renamed elsewhere');
    expect(db.sync.meta).toMatchObject({ on: false, kept: true });
    expect(db.sync.snapshot().some((r) => r.type === 'chord' && r.set['name'] === 'Renamed elsewhere')).toBe(true);
    // Relaunched, with room again: main reads chord.db, without the rename. The kept copy puts it back, then goes.
    await launch({ fromDisk: true });
    await vi.waitFor(() => expect(db.load()!.chords.find((c) => c.id === home())!.name).toBe('Renamed elsewhere'), { timeout: 6_000 });
    await vi.waitFor(() => expect(db.sync.meta.kept).toBe(false), { timeout: 8_000 });
    expect(db.sync.snapshot()).toEqual([]);
    expect(db.sync.meta.on).toBe(false);
  });
});

describe('reconciling stays cheap', { timeout: 20_000 }, () => {
  // By counts, on a clock the test moves (#265): never how long a busy machine takes to apply 200 folders, nor whether
  // RECONCILE_SOON_MS's timer fired within a fixed wait.
  it('a push of 200 folders, applied a part at a time, reconciles once after it, not once a part', async () => {
    const first = await launch();
    const controller = first.controller as unknown as { reconciling: boolean };
    // The launch's own reconcile done, before the clock is the test's.
    await quiet(300);
    await until(() => !controller.reconciling, () => quiet(20));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      const step = () => vi.advanceTimersByTimeAsync(20);
      const looks = vi.spyOn(db.sync, 'unappliedPages');
      await read(
        first.worker,
        A,
        Array.from({ length: 200 }, (_, i) => folderRecord(`folder-${i}`, home())),
      );
      await until(() => nodeList(state).filter((n) => n.kind === 'folder').length === 200, step);
      expect(looks).not.toHaveBeenCalled();
      // RECONCILE_SOON_MS (2 s) after the last write that brought folders: one look, done.
      await vi.advanceTimersByTimeAsync(2_000);
      await until(() => looks.mock.calls.length > 0 && !controller.reconciling, step);
      // And never again for this push, however long after (up to the idle look, IDLE_RECONCILE_MS).
      await vi.advanceTimersByTimeAsync(9 * 60_000);
      expect(looks).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('kept otherwise for good (colors this Chord tidies): pushed again at each launch, and applied as nothing, with nothing written', async () => {
    const first = await launch();
    await read(first.worker, A, [{ type: 'chord', id: home(), at: at(A), set: { theme: { stops: [{ l: 0.5, c: 0.1, h: 30 }], grain: 0.1, appearance: 'dark', sparkle: true } } }]);
    await vi.waitFor(() => expect(state.chords[home()]!.theme).toMatchObject({ appearance: 'dark' }));
    await quiet(300);
    for (let i = 0; i < 2; i++) {
      const before = { chords: state.chords, writes };
      const again = await launch({ fromDisk: true });
      await quiet(400);
      expect(JSON.stringify(applies(again.pushes))).toContain(home());
      expect(state.chords[home()]!.theme).toEqual(before.chords[home()]!.theme);
      expect(writes).toBe(before.writes);
    }
  });
});

// #496 r2 (Fable's SF1): restore prunes deleted chords' ids from the per-chord lists and writes that back as tidying,
// but the merged copy still had the whole list, so the launch's reconcile pushed it again and it came back, every launch.
// Sync's apply prunes too (chords neither here nor in Undo), so that push applies as nothing.
describe('the per-chord lists, pruned at launch, with sync on', { timeout: 20_000 }, () => {
  const offChords = () => state.settings.passwords.offChords;
  const onDisk = () => (db.load()!.settings['passwords'] as { offChords: string[] }).offChords;
  /** A relaunch as main does it: restore from chord.db, its repairs written back as tidying, then sync starts. */
  async function relaunch() {
    const repaired: Repaired = { nodes: [], settings: [] };
    state = restoreState(db.load(), { ...SEED, newId: ctx.newId }, repaired);
    db.write(opsFromPatches(repairWrites(repaired), state).map((op): WriteOp => ({ ...op, origin: 'tidy' })));
    return launch();
  }

  it('a deleted chord’s id: pruned at launch, and the reconcile leaves it pruned, launch after launch', async () => {
    const first = await launch();
    const dispatch = (command: Command) => {
      const before = state;
      const result = apply(state, command, ctx);
      state = result.state;
      written(first.controller, opsFromPatches(result.patches, result.state, before));
      first.controller.afterWrite();
    };
    dispatch({ t: 'settings.set', settings: { passwords: { ...state.settings.passwords, offChords: [home(), 'gone-chord'] } } });
    await quiet(300);
    for (let i = 0; i < 2; i++) {
      await relaunch();
      await quiet(600);
      expect(offChords(), `launch ${i + 1}: in memory`).toEqual([home()]);
      expect(onDisk(), `launch ${i + 1}: in chord.db`).toEqual([home()]);
    }
  });

  it('a chord whose settings arrive before it: once the chord lands, its id is in the list', async () => {
    const first = await launch();
    await read(first.worker, A, [{ type: 'settings', id: 'settings', at: at(A), set: { [passwordChordField('chord-a')]: 'off' } }]);
    await quiet(300);
    // Not here yet: the list applied as nothing.
    expect(offChords()).not.toContain('chord-a');
    await read(first.worker, A, [chordRecord('chord-a', 'Work')]);
    await vi.waitFor(() => expect(state.chords['chord-a']).toBeDefined(), { timeout: 6_000 });
    await vi.waitFor(() => expect(offChords()).toContain('chord-a'), { timeout: 8_000 });
  });

  // #507 r1 (Fable's SF2): an older Chord's list (one field) naming a chord that arrives after it: kept too, never
  // dropped for good (the switch would fail open).
  it('an older Chord’s list naming a chord that arrives after it: once the chord lands, its id is in the list', async () => {
    const first = await launch();
    await read(first.worker, A, [{ type: 'settings', id: 'settings', at: at(A), set: { 'passwords.offChords': ['chord-a'] } }]);
    await quiet(300);
    expect(offChords()).not.toContain('chord-a');
    await read(first.worker, A, [chordRecord('chord-a', 'Work')]);
    await vi.waitFor(() => expect(state.chords['chord-a']).toBeDefined(), { timeout: 6_000 });
    await vi.waitFor(() => expect(offChords()).toContain('chord-a'), { timeout: 8_000 });
  });

  // The planner's check on #507: that list, once applied, isn't pushed again launch after launch (SF1's loop).
  it('an older Chord’s list naming a late chord, applied: relaunched twice, nothing pushed or written', async () => {
    const first = await launch();
    await read(first.worker, A, [{ type: 'settings', id: 'settings', at: at(A), set: { 'passwords.offChords': ['chord-a'] } }]);
    await quiet(300);
    await read(first.worker, A, [chordRecord('chord-a', 'Work')]);
    await vi.waitFor(() => expect(offChords()).toContain('chord-a'), { timeout: 8_000 });
    await quiet(600);
    for (let i = 0; i < 2; i++) {
      state = restoreState(db.load(), { ...SEED, newId: ctx.newId });
      const before = writes;
      const again = await launch();
      await quiet(600);
      expect(applies(again.pushes), `launch ${i + 1}: pushed`).toEqual([]);
      expect(writes, `launch ${i + 1}: written`).toBe(before);
      expect(offChords()).toContain('chord-a');
    }
  });
});

// #495: the per-chord switches (passwords on or off, the assistant off) merge chord by chord. A switch flipped on one
// computer never undoes another chord's flipped on another; the same chord flipped on both, the newer flip wins. The
// other computer's records are written as core writes them (settingFields), so this is two computers of one version.
describe('per-chord switches merge chord by chord', { timeout: 20_000 }, () => {
  /** A change of yours on this computer, written as main writes it. */
  const yours = (controller: SyncController, command: Command) => {
    const before = state;
    const result = apply(state, command, ctx);
    state = result.state;
    written(controller, opsFromPatches(result.patches, result.state, before));
    controller.afterWrite();
  };
  /**
   * The other computer's settings record: its passwords as it has them, at `stamp`, and the chords it turned back to the
   * rule (`cleared`): their fields as its sync writes them, null.
   */
  const theirs = (passwords: Partial<typeof DEFAULT_SETTINGS.passwords>, stamp: DataRecord['at'], cleared: string[] = []): DataRecord => ({
    type: 'settings',
    id: 'settings',
    at: stamp,
    set: { ...settingFields('passwords', { ...DEFAULT_SETTINGS.passwords, ...passwords }, 'linux')!, ...Object.fromEntries(cleared.map((id) => [passwordChordField(id), null])) },
  });

  it('two computers, two chords, each switched off on one: both stay off', async () => {
    const first = await launch();
    await read(first.worker, A, [chordRecord('chord-a', 'Work')]);
    await vi.waitFor(() => expect(state.chords['chord-a']).toBeDefined(), { timeout: 6_000 });
    // Here: Home off. There (not having seen it): Work off.
    yours(first.controller, { t: 'settings.set', settings: { passwords: { ...state.settings.passwords, offChords: [home()] } } });
    await quiet(300);
    await read(first.worker, A, [theirs({ offChords: ['chord-a'] }, at(A))]);
    await vi.waitFor(() => expect(state.settings.passwords.offChords).toContain('chord-a'), { timeout: 6_000 });
    expect([...state.settings.passwords.offChords].sort()).toEqual([home(), 'chord-a'].sort());
  });

  it('one chord switched on both: the newer flip wins, either way', async () => {
    const first = await launch();
    yours(first.controller, { t: 'settings.set', settings: { passwords: { ...state.settings.passwords, offChords: [home()] } } });
    await quiet(300);
    // Theirs older than yours: yours stays.
    await read(first.worker, A, [theirs({ offChords: [] }, [1, 0, A], [home()])]);
    await quiet(600);
    expect(state.settings.passwords.offChords).toEqual([home()]);
    // Theirs newer: theirs wins, and Home is back to the rule.
    await read(first.worker, A, [theirs({ offChords: [] }, at(A), [home()])]);
    await vi.waitFor(() => expect(state.settings.passwords.offChords).toEqual([]), { timeout: 6_000 });
  });

  it('a chord switched off here, then back to the rule: still at the rule after a relaunch (the copy’s own "off" never comes back)', async () => {
    const first = await launch();
    yours(first.controller, { t: 'settings.set', settings: { passwords: { ...state.settings.passwords, offChords: [home()] } } });
    await quiet(300);
    yours(first.controller, { t: 'settings.set', settings: { passwords: { ...state.settings.passwords, offChords: [] } } });
    await quiet(300);
    state = restoreState(db.load(), { ...SEED, newId: ctx.newId });
    await launch();
    await quiet(800);
    expect(state.settings.passwords.offChords).toEqual([]);
    expect((db.load()!.settings['passwords'] as { offChords: string[] }).offChords).toEqual([]);
  });

  // #507 r1 (Fable's SF1, SF4): what the copy keeps that this computer won't take is never pushed again launch after
  // launch: a deleted chord's switch, and another computer's tombstone for a chord this one never switched.
  it('a deleted chord’s switch, relaunched twice: nothing pushed, nothing written', async () => {
    const first = await launch();
    await read(first.worker, A, [chordRecord('chord-a', 'Work')]);
    await vi.waitFor(() => expect(state.chords['chord-a']).toBeDefined(), { timeout: 6_000 });
    yours(first.controller, { t: 'settings.set', settings: { passwords: { ...state.settings.passwords, offChords: ['chord-a'] } } });
    await quiet(300);
    yours(first.controller, { t: 'chord.delete', chordId: 'chord-a' });
    await quiet(300);
    for (let i = 0; i < 2; i++) {
      const repaired: Repaired = { nodes: [], settings: [] };
      state = restoreState(db.load(), { ...SEED, newId: ctx.newId }, repaired);
      db.write(opsFromPatches(repairWrites(repaired), state).map((op): WriteOp => ({ ...op, origin: 'tidy' })));
      const before = writes;
      const again = await launch();
      await quiet(600);
      expect(applies(again.pushes), `launch ${i + 1}: pushed`).toEqual([]);
      expect(writes, `launch ${i + 1}: written`).toBe(before);
    }
  });

  it('another computer’s "off" for a chord this one never has (deleted there before it got here), relaunched twice: nothing pushed', async () => {
    const first = await launch();
    await read(first.worker, A, [{ type: 'settings', id: 'settings', at: at(A), set: { [passwordChordField('chord-z')]: 'off' } }]);
    await quiet(600);
    expect(state.chords['chord-z']).toBeUndefined();
    for (let i = 0; i < 2; i++) {
      state = restoreState(db.load(), { ...SEED, newId: ctx.newId });
      const again = await launch();
      await quiet(600);
      expect(applies(again.pushes), `launch ${i + 1}: pushed`).toEqual([]);
    }
  });

  it('another computer’s tombstone for a chord this one never switched, relaunched twice: nothing pushed', async () => {
    const first = await launch();
    await read(first.worker, A, [chordRecord('chord-a', 'Work')]);
    await vi.waitFor(() => expect(state.chords['chord-a']).toBeDefined(), { timeout: 6_000 });
    await read(first.worker, A, [{ type: 'settings', id: 'settings', at: at(A), set: { [passwordChordField('chord-a')]: null } }]);
    await quiet(600);
    for (let i = 0; i < 2; i++) {
      state = restoreState(db.load(), { ...SEED, newId: ctx.newId });
      const again = await launch();
      await quiet(600);
      expect(applies(again.pushes), `launch ${i + 1}: pushed`).toEqual([]);
    }
  });

  it('an older Chord’s list (one field for the whole list) still applies', async () => {
    const first = await launch();
    await read(first.worker, A, [chordRecord('chord-a', 'Work')]);
    await vi.waitFor(() => expect(state.chords['chord-a']).toBeDefined(), { timeout: 6_000 });
    await read(first.worker, A, [{ type: 'settings', id: 'settings', at: at(A), set: { 'passwords.offChords': ['chord-a'] } }]);
    await vi.waitFor(() => expect(state.settings.passwords.offChords).toEqual(['chord-a']), { timeout: 6_000 });
  });
});

// #736: the assistant's Never read list merges site by site, through main's own sync: what's pushed, applied, and left alone at the
// next launches. The rules are tested in packages/data (sync.test.ts, and never-sites.sim.test.ts across computers).
describe('the Never read list merges site by site', { timeout: 20_000 }, () => {
  const sites = () => [...state.settings.assistant.neverSites].sort();
  /** The list as you change it in this computer's Settings. */
  const yours = async (controller: SyncController, neverSites: string[]) => {
    const before = state;
    const result = apply(state, { t: 'settings.set', settings: { assistant: { neverSites } } }, ctx);
    state = result.state;
    written(controller, opsFromPatches(result.patches, result.state, before));
    controller.afterWrite();
    await quiet(300);
  };
  /** Another computer's records, as its sync writes them: the sites it put on and took off, then its list. */
  const theirs = (neverSites: string[], off: string[] = []): DataRecord[] => [
    ...neverSites.map((entry): DataRecord => ({ type: 'never-read', id: neverSiteKey(entry), at: at(A), set: { entry, deleted: false } })),
    ...off.map((id): DataRecord => ({ type: 'never-read', id, at: at(A), set: { deleted: true } })),
    { type: 'settings', id: 'settings', at: at(A), set: localSettingFields('assistant', { ...DEFAULT_SETTINGS.assistant, neverSites }, 'linux')! },
  ];
  const older = (neverSites: string[]): DataRecord[] => [{ type: 'settings', id: 'settings', at: at(B), set: { 'assistant.neverSites': neverSites } }];
  const relaunchedTwice = async (expected: string[]) => {
    for (let i = 0; i < 2; i++) {
      const before = writes;
      const again = await launch({ fromDisk: true });
      await quiet(600);
      expect(sites(), `launch ${i + 1}`).toEqual(expected);
      expect(applies(again.pushes), `launch ${i + 1}: pushed`).toEqual([]);
      expect(writes, `launch ${i + 1}: written`).toBe(before);
    }
  };

  it('a site put on it on each of two computers: both stay, here and after a relaunch', async () => {
    const first = await launch();
    await yours(first.controller, ['bank.example']);
    await read(first.worker, A, theirs(['mail.example']));
    await vi.waitFor(() => expect(sites()).toEqual(['bank.example', 'mail.example']), { timeout: 6_000 });
    await relaunchedTwice(['bank.example', 'mail.example']);
  });

  it('300 here and 300 there: all 600, here and after a relaunch', async () => {
    const list = (who: string) => Array.from({ length: 300 }, (_, i) => `${who}-${i}.example`);
    const all = [...list('here'), ...list('there')].sort();
    const first = await launch();
    await yours(first.controller, list('here'));
    await read(first.worker, A, theirs(list('there')));
    await vi.waitFor(() => expect(sites()).toEqual(all), { timeout: 6_000 });
    await relaunchedTwice(all);
  });

  it('a site taken off there goes here too, however it’s written here, and the others stay', async () => {
    const first = await launch();
    await yours(first.controller, ['https://www.Bank.example/', 'mail.example']);
    await read(first.worker, A, theirs([], ['bank.example']));
    await vi.waitFor(() => expect(sites()).toEqual(['mail.example']), { timeout: 6_000 });
    await relaunchedTwice(['mail.example']);
  });

  it('a site taken off here: the copy never puts it back', async () => {
    const first = await launch();
    await yours(first.controller, ['bank.example', 'mail.example']);
    await yours(first.controller, ['mail.example']);
    await relaunchedTwice(['mail.example']);
  });

  it('an older Chord’s list adds its sites, and takes off none', async () => {
    const first = await launch();
    await yours(first.controller, ['bank.example']);
    await read(first.worker, B, older(['mail.example']));
    await vi.waitFor(() => expect(sites()).toEqual(['bank.example', 'mail.example']), { timeout: 6_000 });
    await read(first.worker, B, older([]));
    await quiet(600);
    expect(sites()).toEqual(['bank.example', 'mail.example']);
    await relaunchedTwice(['bank.example', 'mail.example']);
    // Off on an updated one: off, with that Chord's list still naming it when it's read again.
    await yours(running!.controller, ['bank.example']);
    await relaunchedTwice(['bank.example']);
  });

  it('a list that an older Chord’s newer one left without a site is written again at the next look, once', async () => {
    const first = await launch();
    await yours(first.controller, ['bank.example']);
    await read(first.worker, B, older(['mail.example']));
    await vi.waitFor(() => expect(sites()).toEqual(['bank.example', 'mail.example']), { timeout: 6_000 });
    const list = () => db.sync.outbox(10_000).records.filter((r) => r.type === 'settings' && 'assistant.neverSites' in r.set).at(-1)?.set['assistant.neverSites'];
    // All it had to send has been sent.
    running!.controller.close();
    (db.sync as unknown as { sql(text: string): { run(): void } }).sql('DELETE FROM sync_outbox').run();
    const again = await launch({ fromDisk: true });
    await vi.waitFor(() => expect([...((list() as string[] | undefined) ?? [])].sort()).toEqual(['bank.example', 'mail.example']), { timeout: 6_000 });
    // And it's sent, with nothing else to send it along with.
    await again.worker.posts((m) => m.t === 'write');
    await relaunchedTwice(['bank.example', 'mail.example']);
    const sent = db.sync.outboxSize();
    await launch({ fromDisk: true });
    await quiet(300);
    expect(db.sync.outboxSize()).toBe(sent);
  });

  it('a profile from an older Chord: what it lost while others kept it is back, and its own sites have their records', async () => {
    await launch();
    db.atomically(() => db.sync.merge(theirs(['bank.example']), Date.now()));
    db.atomically(() => db.sync.merge(older(['mail.example']), Date.now()));
    db.write([{ k: 'setting', id: 'assistant', value: { ...state.settings.assistant, neverSites: ['mail.example'] }, origin: 'sync' } as WriteOp]);
    db.sync.setMeta({ projection: 2 });
    await launch({ fromDisk: true });
    await vi.waitFor(() => expect(sites()).toEqual(['bank.example', 'mail.example']), { timeout: 6_000 });
    await relaunchedTwice(['bank.example', 'mail.example']);
  });
});
