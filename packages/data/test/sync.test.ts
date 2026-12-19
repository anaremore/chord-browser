/**
 * Sync's tables in chord-data (S15 §7, §9 step 3): migration 19; the stamping
 * hook in write(), which does nothing while sync is off, stamps only what you
 * changed, and never what came from another computer; what a computer writes
 * when it turns sync on; and merging another computer's records: checked,
 * capped, field by field, into what main applies.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StatementSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apply, isNeverReadable, localSettingFields, restoreState, CLOCK_DRIFT_MS, compareStamps, isStamp, MAX_COUNTER, MAX_STAMP_MS, seedState, SYNC_LIMITS, thingKey, nodeOf, nodeList, nodesFrom, type Command, type Context, type DataRecord, type Stamp, type State, type SidebarNode } from '@chord/core';
import { ChordDatabase } from '../src/db';
import { MIGRATIONS } from '../src/migrations';
import { coalesceOps, opsForState, opsFromPatches, repairWrites, type WriteOp } from '../src';

let dir: string;
let db: ChordDatabase;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'chord-sync-'));
  db = new ChordDatabase(join(dir, 'chord.db'), 'linux');
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

let n = 0;
const ctx: Context = { now: 5000, newId: () => `id-${++n}` };
const THEME = { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' as const };
const OTHER = '00000000000000bb';

/** Apply commands to state and the database, the way main and chord-data do; `sync` marks them as another computer's. */
function drive(state: State, commands: Command[], sync = false): State {
  for (const command of commands) {
    const result = apply(state, command, ctx);
    db.write(opsFromPatches(result.patches, result.state, state).map((op): WriteOp => (sync ? { ...op, origin: 'sync' } : op)));
    state = result.state;
  }
  return state;
}

/** A first launch saved, then sync turned on as setting up does: this computer's things into the copy. */
function setUp(): State {
  const state = seedState({ now: 1000, newId: ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
  db.write(opsForState(state));
  db.sync.setMeta({ on: true, folder: '/sync', generation: 1, name: 'Desk' });
  db.atomically(() => db.sync.addLocal('all'));
  return state;
}

const outbox = () => db.sync.outbox().records;
const chordId = (s: State) => Object.keys(s.chords)[0]!;

describe('migrations 19 to 21', () => {
  it('add sync’s tables, empty, and what its reader remembers of junk', () => {
    expect(db.version).toBe(MIGRATIONS.length);
    expect(MIGRATIONS.length).toBe(30);
    expect(db.sync.outboxSize()).toBe(0);
    expect(db.sync.meta.on).toBe(false);
    expect(db.sync.junk()).toEqual([]);
    db.sync.saveJunk([['1/00000000000000aa/000002.chordlog', '12:34']]);
    expect(db.sync.junk()).toEqual([['1/00000000000000aa/000002.chordlog', '12:34']]);
  });
});

describe('the stamping hook', () => {
  it('a pinned sandboxed popup’s tab sends nothing while it has its mark, however it changes; once it answers clean, it’s sent whole, never deleted (#609 r1, SF-2)', () => {
    let state = setUp();
    const windowId = Object.keys(state.windows)[0]!;
    // Pinned, marked: its changes (a title, a move, its mute) send nothing, not even a deletion.
    state = drive(state, [{ t: 'tab.open', windowId, url: 'https://pop.test/', id: 'pop', sandbox: { state: 'pending' } }]);
    state = drive(state, [{ t: 'tab.sandbox', nodeId: 'pop', sandbox: { state: 'marked', opaque: true } }, { t: 'tab.pin', nodeId: 'pop' }]);
    state = drive(state, [{ t: 'tab.updated', nodeId: 'pop', title: 'Changed' }, { t: 'tab.mute', nodeId: 'pop', muted: true }]);
    expect(outbox().filter((r) => r.id === 'pop')).toEqual([]);
    // Pending, pinned, then clean: sent whole, as a new tab, and live.
    state = drive(state, [{ t: 'tab.open', windowId, url: 'https://clean.test/', id: 'clean', sandbox: { state: 'pending' } }, { t: 'tab.pin', nodeId: 'clean' }]);
    expect(outbox().filter((r) => r.id === 'clean')).toEqual([]);
    drive(state, [{ t: 'tab.sandbox', nodeId: 'clean', sandbox: null }]);
    const sent = outbox().filter((r) => r.id === 'clean');
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.some((r) => r.set['deleted'] === true)).toBe(false);
    expect(sent.at(-1)!.set).toMatchObject({ deleted: false, pinnedUrl: 'https://clean.test/' });
  });

  it('does nothing while sync is off', () => {
    const state = seedState({ now: 1000, newId: ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
    db.write(opsForState(state));
    drive(state, [{ t: 'chord.update', chordId: chordId(state), name: 'Renamed' }]);
    expect(outbox()).toEqual([]);
    expect(db.sync.snapshot()).toEqual([]);
  });

  it('turning on writes nothing to the outbox: the first segment is a snapshot of the copy', () => {
    setUp();
    expect(outbox()).toEqual([]);
    expect(db.sync.snapshot().some((r) => r.type === 'chord')).toBe(true);
  });

  it('stamps only the field you changed, with this computer’s clock', () => {
    const state = setUp();
    drive(state, [{ t: 'chord.update', chordId: chordId(state), name: 'Work' }]);
    const [record] = outbox();
    expect(record).toMatchObject({ type: 'chord', id: chordId(state), set: { name: 'Work' } });
    expect(Object.keys(record!.set)).toEqual(['name']);
    expect(record!.at![2]).toBe(db.device());
  });

  it('a Favorite’s chord syncs as one field: a chord’s own, then in every chord (null)', () => {
    let state = setUp();
    const tab = nodeList(state).find((n) => n.kind === 'tab')!.id;
    state = drive(state, [{ t: 'favorite.add', favoriteId: 'fav', nodeId: tab }]);
    expect(outbox().find((r) => r.type === 'favorite')!.set['chord']).toBe(chordId(state));
    const before = outbox().length;
    drive(state, [{ t: 'favorite.scope', favoriteId: 'fav', chordId: null }]);
    const changed = outbox().slice(before);
    expect(changed).toHaveLength(1);
    expect(changed[0]!.set).toEqual({ chord: null });
  });

  it('what came from another computer is saved, and never stamped', () => {
    const state = setUp();
    drive(state, [{ t: 'chord.update', chordId: chordId(state), name: 'From elsewhere' }], true);
    expect(outbox()).toEqual([]);
  });

  it('a tab you pin syncs; one you unpin is a tombstone; pinned again, it’s back (deleted: false) with what changed since, never what didn’t', () => {
    let state = setUp();
    const tab = nodeList(state).find((n) => n.kind === 'tab')!.id;
    state = drive(state, [{ t: 'tab.pin', nodeId: tab }]);
    expect(outbox().at(-1)).toMatchObject({ type: 'tab', id: tab, set: { pinnedUrl: 'https://home.test/' } });
    expect(outbox().at(-1)!.set).not.toHaveProperty('url');
    state = drive(state, [{ t: 'tab.unpin', nodeId: tab }]);
    expect(outbox().at(-1)).toMatchObject({ type: 'tab', id: tab, set: { deleted: true } });
    drive(state, [{ t: 'tab.pin', nodeId: tab }]);
    // Its title and home are as they were: another computer's change to them meanwhile stands.
    expect(outbox().at(-1)!.set).toMatchObject({ deleted: false });
    expect(outbox().at(-1)!.set).not.toHaveProperty('title');
    expect(outbox().at(-1)!.set).not.toHaveProperty('pinnedUrl');
  });

  it('a Today tab, a window, history and zoom are never stamped', () => {
    const state = setUp();
    const tab = nodeList(state).find((n) => n.kind === 'tab')!.id;
    drive(state, [
      { t: 'tab.updated', nodeId: tab, title: 'New title' },
      { t: 'zoom.set', host: 'docs.test', factor: 1.25 },
      { t: 'permission.set', origin: 'https://meet.test', permissions: ['camera'], decision: 'allow' },
    ]);
    expect(outbox()).toEqual([]);
  });

  it('settings: only what you changed, and never the proxy or the interface size', () => {
    const state = setUp();
    drive(state, [{ t: 'settings.set', settings: { searchEngine: 'duckduckgo', uiScale: 1.25, proxy: { mode: 'none' } as never } }]);
    expect(outbox().map((r) => r.set)).toEqual([{ searchEngine: 'duckduckgo' }]);
  });

  it('themes are things of their own: one added, then a tombstone when it goes', () => {
    let state = setUp();
    const theme = { id: 'late', name: 'Late Night', stops: [{ l: 0.5, c: 0.2, h: 280 }], grain: 0.3 };
    state = drive(state, [{ t: 'theme.save', theme }]);
    expect(outbox().at(-1)).toMatchObject({ type: 'theme', id: 'late', set: { name: 'Late Night' } });
    drive(state, [{ t: 'theme.delete', id: 'late' }]);
    expect(outbox().at(-1)).toMatchObject({ type: 'theme', id: 'late', set: { deleted: true } });
  });

  it('a chord deleted here: a tombstone for it and for what was pinned in it', () => {
    let state = setUp();
    const tab = nodeList(state).find((n) => n.kind === 'tab')!.id;
    state = drive(state, [{ t: 'tab.pin', nodeId: tab }, { t: 'chord.create', windowId: Object.keys(state.windows)[0]!, name: 'Two', icon: 'T', theme: THEME }]);
    const first = chordId(state);
    drive(state, [{ t: 'chord.delete', chordId: first }]);
    const tombstones = outbox().filter((r) => r.set['deleted'] === true).map((r) => `${r.type}:${r.id}`);
    expect(tombstones).toEqual(expect.arrayContaining([`chord:${first}`, `tab:${tab}`]));
  });
});

describe('merging another computer’s records', () => {
  const at = (ms: number, device = OTHER): Stamp => [Date.now() + ms, 0, device];

  it('merges field by field into what main applies, and moves the clock up to what it read', () => {
    const state = setUp();
    const id = chordId(state);
    const ahead = at(60_000);
    const result = db.atomically(() => db.sync.merge([{ type: 'chord', id, at: ahead, set: { name: 'Synced name' } }], Date.now()));
    expect([...result.changes.get(thingKey('chord', id))!]).toEqual(['name']);
    const out = db.sync.planFor(result.changes);
    expect(out.chords.map((c) => c.name)).toEqual(['Synced name']);
    // A change made here now wins over it, though the other computer's clock is a minute ahead.
    drive(state, [{ t: 'chord.update', chordId: id, name: 'Mine' }]);
    const mine = outbox().at(-1)!;
    expect(mine.at![0]).toBeGreaterThanOrEqual(ahead[0]);
  });

  it('never keeps what sync doesn’t carry: history, assistant chats and their messages, zoom, permissions', () => {
    setUp();
    const records: DataRecord[] = [
      { type: 'page', id: 'https://a.test/', set: { title: 'A', visits: [1] } },
      { type: 'thread', id: 'th', set: { chord: 'x', title: 'T', provider: 'codex', created: 1 } },
      { type: 'message', id: 'm', set: { thread: 'th', created: 1, body: { role: 'user', text: 'hi', attachments: [] } } },
      { type: 'permission', id: 'https://meet.test', at: at(1), set: { camera: 'allow' } },
      { type: 'zoom', id: 'docs.test', at: at(1), set: { factor: 2 } },
    ];
    const result = db.atomically(() => db.sync.merge(records, Date.now()));
    expect(result.dropped).toBe(records.length);
    expect(result.changes.size).toBe(0);
  });

  it('keeps a newer Chord’s things as they came, to write back, and never applies them', () => {
    setUp();
    const stamp = at(1);
    const result = db.atomically(() => db.sync.merge([{ type: 'widget', id: 'w1', at: stamp, set: { size: 3 } }], Date.now()));
    expect(db.sync.snapshot()).toContainEqual({ type: 'widget', id: 'w1', at: stamp, set: { size: 3 } });
    expect(db.sync.planFor(result.changes)).toMatchObject({ chords: [], nodes: [], favorites: [] });
  });

  it('caps what arrives: past a type’s limit, new things are left out', () => {
    setUp();
    const many: DataRecord[] = Array.from({ length: SYNC_LIMITS.byType['theme']! + 5 }, (_, i) => ({ type: 'theme', id: `t${i}`, at: at(1), set: { name: `T${i}`, stops: THEME.stops, grain: 0.2 } }));
    const result = db.atomically(() => db.sync.merge(many, Date.now()));
    expect(result.capped).toBe(5);
  });

  it('a thing that’s here grows only so far, however many records add fields to it', () => {
    setUp();
    const fields = (prefix: string) => Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`${prefix}${i}`, i]));
    const first = db.atomically(() => db.sync.merge([{ type: 'widget', id: 'w1', at: at(1), set: fields('a') }], Date.now()));
    expect(first.capped).toBe(0);
    const second = db.atomically(() => db.sync.merge([{ type: 'widget', id: 'w1', at: at(2), set: fields('b') }], Date.now()));
    expect(second.capped).toBe(1);
  });

  it('notices this computer was removed, by another computer', () => {
    setUp();
    db.sync.stampDevice({ name: 'Desk', os: 'linux', app: '0.5.0', removed: false });
    const removedAt = Date.now() + 10_000;
    const result = db.atomically(() => db.sync.merge([{ type: 'device', id: db.device(), at: [removedAt, 0, OTHER], set: { removed: true } }], Date.now()));
    expect(result.removed).toBe(removedAt);
  });

  it('a change made here beats a value whose stamp is far ahead, and the clock stays near the time', () => {
    let state = setUp();
    const id = chordId(state);
    const far: Stamp = [Date.now() + 300 * 86_400_000, MAX_COUNTER, OTHER];
    db.atomically(() => db.sync.merge([{ type: 'chord', id, at: far, set: { name: 'From a wrong clock' } }], Date.now()));
    // Shown here (sync applied it), then changed: yours replaced it.
    state = drive(state, [{ t: 'sync.apply', chords: [{ ...state.chords[id]!, name: 'From a wrong clock' }] }], true);
    drive(state, [{ t: 'chord.update', chordId: id, name: 'Mine' }]);
    const mine = outbox().at(-1)!;
    expect(compareStamps(mine.at!, far)).toBeGreaterThan(0);
    expect(isStamp(mine.at)).toBe(true);
    expect(db.sync.snapshot().filter((r) => r.type === 'chord' && r.id === id && 'name' in r.set).at(-1)!.set['name']).toBe('Mine');
    // The clock moved no further than a minute past the wall clock: the next change elsewhere is stamped by the time.
    drive(state, [{ t: 'settings.set', settings: { searchEngine: 'duckduckgo' } }]);
    expect(outbox().at(-1)!.at![0]).toBeLessThanOrEqual(Date.now() + CLOCK_DRIFT_MS);
  });

  it('a change that can’t win (a stamp at the very last there can be, from a computer with a larger id) isn’t written, and main is sent the merged value back', () => {
    let state = setUp();
    const id = chordId(state);
    const top: Stamp = [MAX_STAMP_MS, MAX_COUNTER, 'ffffffffffffffff'];
    db.atomically(() => db.sync.merge([{ type: 'chord', id, at: top, set: { name: 'Zed' } }], Date.now()));
    const before = outbox().length;
    state = drive(state, [{ t: 'chord.update', chordId: id, name: 'Alpha' }]);
    // Nothing goes out that every other computer would drop in favour of Zed.
    expect(outbox().slice(before).filter((r) => 'name' in r.set)).toEqual([]);
    // What lost is named, and what the copy has (Zed) is what main is sent: this computer shows what every other does.
    const lost = db.sync.takeLost();
    expect([...lost.keys()]).toEqual([thingKey('chord', id)]);
    expect(db.sync.describe(thingKey('chord', id))).toBe('“Zed”');
    expect(db.sync.planFor(lost).chords.map((c) => c.name)).toEqual(['Zed']);
    state = drive(state, [{ t: 'sync.apply', chords: db.sync.planFor(lost).chords }], true);
    expect(state.chords[id]!.name).toBe('Zed');
    expect(db.sync.takeLost().size).toBe(0);
  });

  it('a change from another computer stamped far ahead counts as come now: no last change in the future', () => {
    setUp();
    const result = db.atomically(() => db.sync.merge([{ type: 'chord', id: 'far', at: [Date.now() + 300 * 86_400_000, 0, OTHER], set: { name: 'Far' } }], Date.now()));
    expect(result.newest.get(OTHER)!).toBeLessThanOrEqual(Date.now());
  });

  it('what a thing counts for includes its stamps and what a snapshot adds for them: never less than the snapshot holds', () => {
    setUp();
    // 200 fields of one character, each with a stamp of its own: a snapshot of one record per field.
    const fields = Array.from({ length: 200 }, (_, i): DataRecord => ({ type: 'widget', id: 'many-stamps', at: at(i + 1), set: { [`f${i}`]: 'x' } }));
    db.atomically(() => db.sync.merge(fields, Date.now()));
    const snapshot = db.sync.snapshot().filter((r) => r.id === 'many-stamps');
    expect(snapshot).toHaveLength(200);
    expect(db.sync.size()).toBeGreaterThanOrEqual(snapshot.reduce((n, r) => n + JSON.stringify(r).length, 0));
  });

  it('many small changes to one big thing: one slice reads and writes it once', () => {
    setUp();
    db.atomically(() => db.sync.merge([{ type: 'widget', id: 'big', at: at(1), set: { blob: 'x'.repeat(1024 * 1024) } }], Date.now()));
    const small = Array.from({ length: 100 }, (_, i): DataRecord => ({ type: 'widget', id: 'big', at: at(i + 2), set: { tick: i } }));
    const result = db.atomically(() => db.sync.merge(small, Date.now(), 512 * 1024));
    expect(result.consumed).toBe(100);
    // How long the slice takes: sync.perf.test.ts.
    expect(db.sync.snapshot().find((r) => r.id === 'big' && 'tick' in r.set)!.set['tick']).toBe(99);
  });

  it('a slice stops once it has read and written its budget of things, and says how many records it took', () => {
    setUp();
    const big = Array.from({ length: 5 }, (_, i): DataRecord => ({ type: 'widget', id: `big${i}`, at: at(1), set: { blob: 'x'.repeat(300 * 1024) } }));
    const result = db.atomically(() => db.sync.merge(big, Date.now(), 512 * 1024));
    expect(result.consumed).toBe(2);
    expect(db.atomically(() => db.sync.merge(big.slice(result.consumed), Date.now(), 512 * 1024)).consumed).toBe(2);
  });

  it('every thing grows only so far, and the copy as a whole: changes to things it has count, not only new things', () => {
    setUp();
    const blob = (n: number) => 'x'.repeat(n);
    const small = Array.from({ length: 40 }, (_, i): DataRecord => ({ type: 'widget', id: `w${i}`, at: at(1), set: { blob: blob(10) } }));
    expect(db.atomically(() => db.sync.merge(small, Date.now())).capped).toBe(0);
    // Each grows to nearly what one thing may be: together, past what the copy keeps.
    const grown = small.map((r): DataRecord => ({ ...r, at: at(2), set: { blob: blob(SYNC_LIMITS.thingChars - 100) } }));
    let capped = 0;
    for (let i = 0; i < grown.length; i += 5) capped += db.atomically(() => db.sync.merge(grown.slice(i, i + 5), Date.now())).capped;
    expect(capped).toBeGreaterThan(0);
    const total = db.sync.snapshot().reduce((n, r) => n + JSON.stringify(r.set).length, 0);
    expect(total).toBeLessThanOrEqual(SYNC_LIMITS.chars);
    // And one thing grows no further than one thing may, field by field.
    const wide = db.atomically(() => db.sync.merge([{ type: 'widget', id: 'w0', at: at(3), set: { more: blob(SYNC_LIMITS.thingChars - 100) } }], Date.now()));
    expect(wide.capped).toBe(1);
    // Tens of megabytes merged: seconds when the whole suite runs at once.
  }, 30_000);

  it('an icon whose bytes aren’t what its id says is left out', () => {
    setUp();
    const data = Buffer.from('a picture').toString('base64');
    const id = `sha256-${createHash('sha256').update(Buffer.from('a picture')).digest('hex')}`;
    const result = db.atomically(() =>
      db.sync.merge(
        [
          { type: 'icon', id: `sha256-${'0'.repeat(64)}`, set: { mime: 'image/png', data } },
          { type: 'icon', id, set: { mime: 'image/png', data } },
        ],
        Date.now(),
      ),
    );
    expect(result.dropped).toBe(1);
    expect(db.sync.snapshot().filter((r) => r.type === 'icon').map((r) => r.id)).toEqual([id]);
  });

  it.each([
    ['changed here after another computer deleted it: it stays, for everyone', -1000, false],
    ['deleted elsewhere after it was last changed here: it goes', 1000, true],
  ])('joining again with Keep both, a thing %s', (_what, offset, goes) => {
    const state = setUp();
    const id = chordId(state);
    const row = db.sync.localThings().find((r) => r.type === 'chord' && r.id === id)!.at![0];
    // Sync off, then on again: the folder has a tombstone from another computer.
    db.sync.clear();
    db.sync.setMeta({ on: true, folder: '/sync', generation: 1, name: 'Desk', joining: true });
    db.atomically(() => db.sync.merge([{ type: 'chord', id, at: [row + offset, 0, OTHER], set: { deleted: true } }], Date.now()));
    const changes = db.atomically(() => db.sync.addLocal('all'));
    const plan = db.sync.planFor(db.sync.everything());
    expect(plan.gone.chords.includes(id)).toBe(goes);
    expect(db.sync.snapshot().some((r) => r.type === 'chord' && r.id === id && r.set['deleted'] === false && r.at![2] === db.device())).toBe(!goes);
    void changes;
  });

  it('a snapshot goes a page at a time, icons first; changes stamped while it’s written stay in the outbox to follow it', () => {
    let state = setUp();
    const id = chordId(state);
    const pages = [...db.sync.snapshotPages(20)];
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.flat()).toEqual(db.sync.snapshot());
    state = drive(state, [{ t: 'chord.update', chordId: id, name: 'Before' }]);
    const mark = db.sync.outboxMark();
    drive(state, [{ t: 'chord.update', chordId: id, name: 'While it was written' }]);
    db.atomically(() => db.sync.snapshotted({ generation: 1, device: db.device(), segment: 1, size: 1, frames: 1 }, Date.now(), mark));
    expect(outbox().map((r) => r.set['name'])).toEqual(['While it was written']);
  });

  it('a value it applies comes back as a sync write: nothing goes into this computer’s log', () => {
    let state = setUp();
    const id = chordId(state);
    const result = db.atomically(() => db.sync.merge([{ type: 'chord', id, at: at(1), set: { name: 'Elsewhere' } }], Date.now()));
    const out = db.sync.planFor(result.changes);
    state = drive(state, [{ t: 'sync.apply', chords: out.chords }], true);
    expect(state.chords[id]!.name).toBe('Elsewhere');
    expect(outbox()).toEqual([]);
    // And a later change here is stamped as yours.
    drive(state, [{ t: 'chord.update', chordId: id, name: 'Mine again' }]);
    expect(outbox().map((r) => r.set)).toEqual([{ name: 'Mine again' }]);
  });
});

describe('a chord another computer deleted, with more than a push holds', () => {
  it('its tombstone and every one of its tabs’ go in one push, so its Undo brings every tab back', () => {
    let state = seedState({ now: 1000, newId: ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
    const big = 'big-chord';
    const tabs = Array.from({ length: 150 }, (_, i) => `pinned-${i}`);
    state = {
      ...state,
      chords: { ...state.chords, [big]: { id: big, profileId: 'default', name: 'Big', icon: 'B', theme: THEME, rank: 'a5', createdAt: 1 } },
      nodes: nodesFrom([
        ...nodeList(state),
        ...tabs.map((id, i): SidebarNode => ({ kind: 'tab', id, chordId: big, section: 'pinned', parentId: null, rank: `a${String(i).padStart(3, '0')}V`, url: `https://t${i}.test/`, title: `T${i}`, pinnedUrl: `https://t${i}.test/`, customTitle: null, favicon: null, lastActiveAt: 1, createdAt: 1 })),
      ]),
    } as State;
    db.write(opsForState(state));
    db.sync.setMeta({ on: true, folder: '/sync', generation: 1, name: 'Desk' });
    db.atomically(() => db.sync.addLocal('all'));
    // Another computer deletes the chord: its tombstone, and its 150 tabs', with 60 other changes in the same pass.
    const at: Stamp = [Date.now() + 1000, 0, OTHER];
    const records: DataRecord[] = [
      ...Array.from({ length: 60 }, (_, i): DataRecord => ({ type: 'theme', id: `t${i}`, at, set: { name: `T${i}`, stops: THEME.stops, grain: 0.2 } })),
      { type: 'chord', id: big, at, set: { deleted: true } },
      ...tabs.map((id): DataRecord => ({ type: 'tab', id, at, set: { deleted: true } })),
    ];
    const merged = db.atomically(() => db.sync.merge(records, Date.now()));
    const slices = db.sync.pushSlices(merged.changes, 100);
    expect(slices.length).toBeGreaterThan(1);
    const withChord = slices.find((slice) => slice.has(thingKey('chord', big)))!;
    expect(tabs.every((id) => withChord.has(thingKey('tab', id)))).toBe(true);
    // Applied push by push, as main does: the chord takes its tabs, and its one Undo brings every one back.
    for (const slice of slices) state = drive(state, [{ t: 'sync.apply', ...db.sync.planFor(slice) }], true);
    expect(state.chords[big]).toBeUndefined();
    expect(tabs.some((id) => nodeOf(state, id))).toBe(false);
    const windowId = Object.keys(state.windows)[0]!;
    state = drive(state, [{ t: 'sync.unreplace', windowId, chordIds: [big] }]);
    expect(tabs.every((id) => nodeOf(state, id)?.chordId === big)).toBe(true);
  });
});

describe('turning sync off with changes not yet in the folder', () => {
  it('keeps them, and turned on again, the first snapshot holds them', () => {
    const state = setUp();
    const id = chordId(state);
    drive(state, [{ t: 'chord.update', chordId: id, name: 'Unsent' }]);
    expect(db.sync.outboxSize()).toBe(1);
    db.sync.clear();
    expect(db.sync.outboxSize()).toBe(1);
    // On again: the copy from this computer's things, and what waited.
    db.sync.setMeta({ on: true, folder: '/sync', generation: 1, name: 'Desk' });
    db.atomically(() => {
      db.sync.addLocal('all');
      db.sync.readmitOutbox();
    });
    expect(db.sync.snapshot().some((r) => r.type === 'chord' && r.id === id && r.set['name'] === 'Unsent' && r.at![2] === db.device())).toBe(true);
  });
});

describe('what this computer hasn’t applied', () => {
  it('merged but never applied (a quit or a crash during a pass): it differs from what this computer has, and is found again', () => {
    let state = setUp();
    const id = chordId(state);
    db.atomically(() => db.sync.merge([{ type: 'chord', id, at: [Date.now() + 1000, 0, OTHER], set: { name: 'Renamed elsewhere' } }], Date.now()));
    const unapplied = () => new Map([...db.sync.unappliedPages()].flatMap((page) => [...page]));
    expect([...(unapplied().get(thingKey('chord', id)) ?? [])]).toEqual(['name']);
    // Applied, and written back: nothing left.
    state = drive(state, [{ t: 'sync.apply', ...db.sync.planFor(unapplied()) }], true);
    expect(state.chords[id]!.name).toBe('Renamed elsewhere');
    expect(unapplied().size).toBe(0);
  });

  it('mid-apply: what main applied and wrote is done; the rest is found again', () => {
    let state = setUp();
    const home = chordId(state);
    const at: Stamp = [Date.now() + 1000, 0, OTHER];
    db.atomically(() =>
      db.sync.merge(
        [
          { type: 'chord', id: home, at, set: { name: 'First part' } },
          { type: 'chord', id: 'new-one', at, set: { name: 'Second part', icon: 'S', theme: THEME, rank: 'az', profile: 'default', created: 1 } },
        ],
        Date.now(),
      ),
    );
    const all = new Map([...db.sync.unappliedPages()].flatMap((page) => [...page]));
    expect(all.size).toBe(2);
    // Main applied the first part, then quit.
    state = drive(state, [{ t: 'sync.apply', ...db.sync.planFor(new Map([[thingKey('chord', home), all.get(thingKey('chord', home))!]])) }], true);
    const left = new Map([...db.sync.unappliedPages()].flatMap((page) => [...page]));
    expect([...left.keys()]).toEqual([thingKey('chord', 'new-one')]);
    void state;
  });

  it('what this computer never keeps or never takes isn’t a difference: a tab’s title off its home, a chord’s sign-ins', () => {
    let state = setUp();
    const id = chordId(state);
    db.atomically(() => db.sync.merge([{ type: 'chord', id, at: [Date.now() + 1000, 0, OTHER], set: { profile: 'their-own' } }], Date.now()));
    state = drive(state, [{ t: 'sync.apply', ...db.sync.planFor(new Map([[thingKey('chord', id), new Set(['profile'])]])) }], true);
    expect(new Map([...db.sync.unappliedPages()].flatMap((page) => [...page])).size).toBe(0);
    void state;
  });
});

describe('a chord deleted here', () => {
  it('its tombstone goes out before its tabs’ and folders’, so a computer that reads part of it takes the chord with everything', () => {
    let state = setUp();
    const tab = nodeList(state).find((n) => n.kind === 'tab')!.id;
    state = drive(state, [{ t: 'tab.pin', nodeId: tab }, { t: 'chord.create', windowId: Object.keys(state.windows)[0]!, name: 'Two', icon: 'T', theme: THEME }]);
    const first = chordId(state);
    const before = outbox().length;
    drive(state, [{ t: 'chord.delete', chordId: first }]);
    const tombstones = outbox().slice(before).filter((r) => r.set['deleted'] === true);
    expect(tombstones[0]).toMatchObject({ type: 'chord', id: first });
    expect(tombstones.map((r) => r.id)).toContain(tab);
  });
});

describe('pruning a removed computer’s folder', () => {
  it('only while everything read from it is in a snapshot of this computer’s that landed: a late frame waits for the next', () => {
    setUp();
    const gone = '00000000000000dd';
    const cursor = (offset: number) => ({ head: 'h', offset, frame: 2, snapshot: true });
    db.sync.saveCursor(1, gone, 1, cursor(100));
    db.sync.snapshotted({ generation: 1, device: db.device(), segment: 2, size: 10, frames: 1 }, Date.now(), Number.MAX_SAFE_INTEGER, db.sync.readPositions(1));
    expect(db.sync.readCovered(gone)).toBe(true);
    // A frame of it delivered late, read after that snapshot: in this computer's copy, but in none of its segments.
    db.sync.saveCursor(1, gone, 1, cursor(150));
    expect(db.sync.readCovered(gone)).toBe(false);
    db.sync.snapshotted({ generation: 1, device: db.device(), segment: 3, size: 10, frames: 1 }, Date.now(), Number.MAX_SAFE_INTEGER, db.sync.readPositions(1));
    expect(db.sync.readCovered(gone)).toBe(true);
  });
});

describe('stamping by origin: yours is stamped, sync’s and tidying’s never are', () => {
  /** Another computer's thing, merged here and not yet in chord.db (main applied it, and its write hasn't happened). */
  const theirs = (type: string, id: string, set: Record<string, unknown>) => db.atomically(() => db.sync.merge([{ type, id, at: [Date.now() + 1000, 0, OTHER], set }], Date.now()));
  const tombstoned = (id: string) => outbox().some((r) => r.id === id && r.set['deleted'] === true);
  const live = (type: string, id: string) => {
    const records = db.sync.snapshot().filter((r) => r.type === type && r.id === id);
    return records.length > 0 && !records.some((r) => r.set['deleted'] === true);
  };
  const unapplied = () => new Map([...db.sync.unappliedPages()].flatMap((page) => [...page]));
  const chordSet = { name: 'Theirs', icon: 'T', theme: THEME, rank: 'az', profile: 'default', created: 1 };

  it('a theme another computer has and this one never had: saving your own list never deletes it (you didn’t take it out)', () => {
    const state = setUp();
    theirs('theme', 'their-theme', { name: 'Theirs', stops: THEME.stops, grain: 0.2 });
    drive(state, [{ t: 'theme.save', theme: { id: 'mine', name: 'Mine', stops: THEME.stops, grain: 0.2 } }]);
    expect(tombstoned('their-theme')).toBe(false);
    expect(live('theme', 'their-theme')).toBe(true);
  });

  it('a theme applied here and taken out of your list before its apply was written: the list says you took it out, so it’s stamped gone', () => {
    setUp();
    theirs('theme', 'their-theme', { name: 'Theirs', stops: THEME.stops, grain: 0.2 });
    // One write, yours: the list without it, saying it was taken out.
    db.write([{ k: 'setting', id: 'themes', value: [], removed: ['their-theme'] } as WriteOp]);
    expect(tombstoned('their-theme')).toBe(true);
  });

  it.each([
    ['a Favorite', 'favorite', 'favorite', 'their-fav', { url: 'https://theirs.test/', title: 'Theirs', rank: 'a0', created: 1 }],
    ['a route', 'route', 'linkRoute', 'theirs.test', { chord: 'their-chord', created: 1 }],
    ['a site’s Effects', 'effects', 'effect', 'theirs.test', { wet: true, css: 'h1 { color: red }', cssOn: true, hidden: [], presets: [], assistant: [] }],
    ['a chord', 'chord', 'chord', 'their-chord', chordSet],
    ['a folder', 'folder', 'node', 'their-folder', { title: 'Theirs', collapsed: false, created: 1 }],
  ])('%s you deleted before its apply was written (the write that lands is the deletion): stamped gone, and it stays gone', (_what, type, k, id, set) => {
    setUp();
    theirs(type, id, set);
    db.write([{ k, id, value: null } as WriteOp]);
    expect(tombstoned(id)).toBe(true);
    expect(live(type, id)).toBe(false);
    expect(unapplied().has(thingKey(type, id))).toBe(false);
  });

  // #496 r1 (the planner's decision): restore prunes deleted chords' ids from the per-chord lists, and main writes that
  // back at launch as tidying: saved here, never stamped as yours, so sync never carries the pruned list over another
  // computer's "off" (last write wins, #495).
  it('restore’s prune of the per-chord lists, written back as tidying: saved, and nothing in the outbox', () => {
    const state = setUp();
    const here = chordId(state);
    drive(state, [{ t: 'settings.set', settings: { passwords: { ...state.settings.passwords, offChords: [here, 'gone-chord'] } } }]);
    const before = outbox().length;
    const saved = db.load()!;
    const repaired = { nodes: [], settings: [] };
    const restored = restoreState(saved, { now: 2000, newId: ctx.newId, theme: THEME, homeUrl: 'https://home.test/' }, repaired);
    db.write(opsFromPatches(repairWrites(repaired), restored).map((op): WriteOp => ({ ...op, origin: 'tidy' })));
    expect((db.load()!.settings['passwords'] as { offChords: string[] }).offChords).toEqual([here]);
    expect(outbox().length).toBe(before);
  });

  // #496 r2 (Fable's SF2): a tidy write of a settings group never takes it from you: its fields keep the time you set
  // them, so a later join doesn't let the copy's values win over yours (passwords.enabled, the assistant's sites).
  it('a tidy write of a settings group you changed: its fields keep your time', () => {
    const state = setUp();
    drive(state, [{ t: 'settings.set', settings: { passwords: { ...state.settings.passwords, enabled: false, offChords: ['gone-chord'] } } }]);
    const stampOf = (name: string) => db.sync.localThings().find((r) => r.type === 'settings' && name in r.set)!.at![0];
    const yours = stampOf('passwords.enabled');
    expect(yours).toBeGreaterThan(0);
    db.write([{ k: 'setting', id: 'passwords', value: { ...state.settings.passwords, enabled: false, offChords: [] }, origin: 'tidy' } as WriteOp]);
    expect(stampOf('passwords.enabled')).toBe(yours);
  });

  it.each(['sync', 'tidy'] as const)('the same deletion from %s: never stamped, and the copy, which still has it, puts it back', (origin) => {
    setUp();
    theirs('chord', 'their-chord', chordSet);
    db.write([{ k: 'chord', id: 'their-chord', value: null, origin } as WriteOp]);
    expect(tombstoned('their-chord')).toBe(false);
    expect(live('chord', 'their-chord')).toBe(true);
    expect(unapplied().has(thingKey('chord', 'their-chord'))).toBe(true);
    // And a reconcile is due, soon.
    expect(db.sync.takeDue()).toBe(true);
  });

  it('what you had and took away is stamped gone: a theme out of your list, a Favorite removed', () => {
    let state = setUp();
    state = drive(state, [{ t: 'theme.save', theme: { id: 'mine', name: 'Mine', stops: THEME.stops, grain: 0.2 } }]);
    state = drive(state, [{ t: 'theme.delete', id: 'mine' }]);
    expect(tombstoned('mine')).toBe(true);
    const tab = nodeList(state).find((n) => n.kind === 'tab')!.id;
    state = drive(state, [{ t: 'favorite.add', favoriteId: 'fav-mine', nodeId: tab }]);
    state = drive(state, [{ t: 'favorite.remove', favoriteId: 'fav-mine' }]);
    expect(tombstoned('fav-mine')).toBe(true);
    void state;
  });
});

describe('rejoining with Use the synced setup', () => {
  /** This computer's setup, saved; then sync joined again, the copy read (another computer's), nothing applied yet. */
  function rejoin(records: DataRecord[]): State {
    const state = seedState({ now: 1000, newId: ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
    db.write(opsForState(state));
    db.sync.setMeta({ on: true, joining: true, folder: '/sync', generation: 1, name: 'Desk' });
    db.atomically(() => db.sync.merge(records, Date.now()));
    return state;
  }

  it('a chord the copy has without its place (a rename read before the record that made it) is kept, never taken for one of this computer’s, and applied with defaults', () => {
    const state = rejoin([{ type: 'chord', id: 'renamed-x', at: [Date.now() + 1000, 0, OTHER], set: { name: 'Renamed elsewhere' } }]);
    expect(db.sync.syncedChords()).toContain('renamed-x');
    const apply = db.sync.planFor(new Map([[thingKey('chord', 'renamed-x'), new Set(['name'])]]));
    expect(apply.chords.find((c) => c.id === 'renamed-x')).toMatchObject({ name: 'Renamed elsewhere' });
    void state;
  });

  it('a theme the copy has only renames of (the record that made it gone from the folder with a log put back): applied with a default look, never left unapplied (S15 §13, the ninth review)', () => {
    rejoin([{ type: 'theme', id: 'renamed-t', at: [Date.now() + 1000, 0, OTHER], set: { name: 'Renamed elsewhere' } }]);
    const apply = db.sync.planFor(new Map([[thingKey('theme', 'renamed-t'), new Set(['name'])]]));
    expect(apply.themes).toEqual([{ id: 'renamed-t', name: 'Renamed elsewhere', stops: [{ l: 0.72, c: 0.12, h: 300 }], grain: 0.2 }]);
  });

  it('a pinned tab the copy has only a change of (its making gone from the folder), which this computer has: applied, the rest from what it has (S15 §13, the ninth review)', () => {
    let state = seedState({ now: 1000, newId: ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
    const chord = chordId(state);
    const tab = nodeList(state).find((n) => n.kind === 'tab')!.id;
    state = apply(state, { t: 'tab.pin', nodeId: tab }, ctx).state;
    db.write(opsForState(state));
    db.sync.setMeta({ on: true, joining: true, folder: '/sync', generation: 1, name: 'Desk' });
    db.atomically(() => db.sync.merge([{ type: 'chord', id: chord, at: [Date.now(), 0, OTHER], set: { name: 'Synced', icon: 'S', theme: THEME, rank: 'a1', profile: 'default', created: 1 } }], Date.now()));
    db.atomically(() => db.sync.merge([{ type: 'tab', id: tab, at: [Date.now() + 1000, 0, OTHER], set: { muted: true } }], Date.now()));
    db.atomically(() => db.sync.addLocal('synced-setup'));
    const plan = db.sync.planFor(new Map([[thingKey('tab', tab), new Set(['muted'])]]));
    expect(plan.nodes.find((n) => n.id === tab)).toMatchObject({ kind: 'tab', chordId: chord, section: 'pinned', muted: true, pinnedUrl: 'https://home.test/' });
  });

  it('a tab you pinned while sync was off, in a chord the synced setup keeps, joins it; this computer’s own chords still make way', () => {
    let state = seedState({ now: 1000, newId: ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
    const kept = chordId(state);
    const tab = nodeList(state).find((n) => n.kind === 'tab')!.id;
    state = apply(state, { t: 'tab.pin', nodeId: tab }, ctx).state;
    db.write(opsForState(state));
    db.sync.setMeta({ on: true, joining: true, folder: '/sync', generation: 1, name: 'Desk' });
    // The synced setup has this chord (sync was on before), and doesn't have the tab.
    db.atomically(() => db.sync.merge([{ type: 'chord', id: kept, at: [Date.now() - 5000, 0, OTHER], set: { name: 'Synced', icon: 'S', theme: THEME, rank: 'a0', profile: 'default', created: 1 } }], Date.now()));
    db.atomically(() => db.sync.addLocal('synced-setup'));
    expect(db.sync.snapshot().some((r) => r.type === 'tab' && r.id === tab)).toBe(true);
    // Its own chord, which the synced setup has, keeps the synced version.
    expect(db.sync.snapshot().find((r) => r.type === 'chord' && r.id === kept && 'name' in r.set)?.set['name']).toBe('Synced');
  });
});

describe('the kept copy, sync off while what it applied isn’t all saved', () => {
  function keptWith(name: string): { state: State; id: string } {
    const state = setUp();
    const id = chordId(state);
    // Another computer's rename, merged and pushed; its write refused, so chord.db still has the old name. Then sync goes off, keeping the copy.
    db.atomically(() => db.sync.merge([{ type: 'chord', id, at: [Date.now() + 1000, 0, OTHER], set: { name } }], Date.now()));
    db.atomically(() => db.sync.keepOff());
    return { state, id };
  }
  const unapplied = () => new Map([...db.sync.unappliedPages()].flatMap((page) => [...page]));

  it('what sync applied, written at last, is noted: nothing left to put back', () => {
    const { state, id } = keptWith('Theirs');
    expect(unapplied().has(thingKey('chord', id))).toBe(true);
    drive(state, [{ t: 'chord.update', chordId: id, name: 'Theirs' }], true);
    expect(unapplied().has(thingKey('chord', id))).toBe(false);
  });

  it('your rename since goes into the copy as it is: the kept copy never puts the other computer’s name back over it', () => {
    const { state, id } = keptWith('Theirs');
    drive(state, [{ t: 'chord.update', chordId: id, name: 'Mine, since' }]);
    expect(unapplied().has(thingKey('chord', id))).toBe(false);
  });

  it('your deletion since stays a deletion: the kept copy never brings the thing back', () => {
    let state = setUp();
    state = drive(state, [{ t: 'chord.create', windowId: Object.keys(state.windows)[0]!, name: 'Two', icon: 'T', theme: THEME }]);
    const second = Object.keys(state.chords).find((id) => state.chords[id]!.name === 'Two')!;
    db.atomically(() => db.sync.merge([{ type: 'chord', id: second, at: [Date.now() + 1000, 0, OTHER], set: { name: 'Two, renamed' } }], Date.now()));
    db.atomically(() => db.sync.keepOff());
    drive(state, [{ t: 'chord.delete', chordId: second }]);
    expect(unapplied().has(thingKey('chord', second))).toBe(false);
  });
});

describe('one id, one thing', () => {
  it('a node record under another kind of node’s id (a folder over a pinned tab) is refused and counted; the tab’s edits and deletion stay the tab’s', () => {
    let state = setUp();
    const tab = nodeList(state).find((n) => n.kind === 'tab')!.id;
    state = drive(state, [{ t: 'tab.pin', nodeId: tab }]);
    const result = db.atomically(() => db.sync.merge([{ type: 'folder', id: tab, at: [Date.now() + 1000, 0, OTHER], set: { title: 'Decoy', collapsed: false, created: 1 } }], Date.now()));
    expect(result.dropped).toBe(1);
    expect(db.sync.snapshot().some((r) => r.type === 'folder' && r.id === tab)).toBe(false);
    state = drive(state, [{ t: 'tab.mute', nodeId: tab, muted: true }]);
    expect(outbox().some((r) => r.type === 'tab' && r.id === tab && r.set['muted'] === true)).toBe(true);
    state = drive(state, [{ t: 'tab.unpin', nodeId: tab }]);
    expect(outbox().some((r) => r.type === 'tab' && r.id === tab && r.set['deleted'] === true)).toBe(true);
    expect(outbox().filter((r) => r.id === tab).every((r) => r.type === 'tab')).toBe(true);
    void state;
  });
});

describe('local checked against the rows', () => {
  const mendAll = () => {
    let mended = 0;
    for (const n of db.sync.driftRepairs()) mended += n;
    return mended;
  };

  it('after ordinary writes of every kind, nothing to mend: what stamping keeps is exactly what the rows project to', () => {
    let state = setUp();
    const windowId = Object.keys(state.windows)[0]!;
    const tab = nodeList(state).find((n) => n.kind === 'tab')!.id;
    state = drive(state, [
      { t: 'tab.pin', nodeId: tab },
      { t: 'chord.create', windowId, name: 'Two', icon: 'T', theme: THEME },
      { t: 'folder.create', folderId: 'f-1', chordId: chordId(state), title: 'Reading' },
      { t: 'favorite.add', favoriteId: 'fav-1', nodeId: tab },
      { t: 'theme.save', theme: { id: 'mine', name: 'Mine', stops: THEME.stops, grain: 0.2 } },
      { t: 'settings.set', settings: { searchEngine: 'duckduckgo' } },
      { t: 'linkRoute.set', host: 'mail.test', chordId: chordId(state) },
    ]);
    // A site's Effects, as the Effects service writes them.
    db.write([{ k: 'effect', id: 'mail.test', value: { host: 'mail.test', wet: true, css: 'h1 { color: red }', cssOn: true, hidden: [{ selector: '.ad', label: 'Ad', on: true, at: 1 }], presets: ['reading-width'], assistant: [], createdAt: 1, updatedAt: 2, compiled: '', sanitizer: 1 } } as WriteOp]);
    expect(db.atomically(() => mendAll())).toBe(0);
    void state;
  });

  /** chord-data's own statements, for a test that plays an older version of what's kept. */
  const raw = (text: string) => (db as unknown as { sql(text: string): StatementSync }).sql(text);

  it('a join’s window: only the ids written in it are read back, and stamped as the joins ends, as the hook would have', () => {
    let state = setUp();
    const id = chordId(state);
    const tab = nodeList(state).find((n) => n.kind === 'tab')!.id;
    db.sync.setMeta({ joining: true });
    state = drive(state, [
      { t: 'chord.update', chordId: id, name: 'Renamed meanwhile' },
      { t: 'favorite.add', favoriteId: 'fav-window', nodeId: tab },
    ]);
    expect(outbox()).toEqual([]);
    expect(db.sync.unstamped).toBe(true);
    const local = vi.spyOn(db.sync, 'localThings');
    expect(db.atomically(() => db.sync.stampJoinWindow('all', Date.now()))).toBeGreaterThanOrEqual(2);
    db.sync.setMeta({ joining: false });
    expect(local).not.toHaveBeenCalled();
    expect(db.sync.unstamped).toBe(false);
    expect(outbox().find((r) => r.id === id)?.set).toMatchObject({ name: 'Renamed meanwhile' });
    expect(outbox().some((r) => r.type === 'favorite' && r.id === 'fav-window')).toBe(true);
    // Nothing left over for the drift check.
    expect(db.atomically(() => mendAll())).toBe(0);
    void state;
  });

  it('a change made before a join began (sync off), its write put off into the join by a full disk: never one of the window’s (S15 §13, the ninth review)', () => {
    const state = setUp();
    const id = chordId(state);
    const began = Date.now();
    db.sync.setMeta({ joining: true, compactedAt: began });
    db.write([{ k: 'chord', id, value: { ...state.chords[id]!, name: 'Made while off' }, at: began - 5000 }], began + 1000);
    expect(db.sync.unstamped).toBe(false);
    db.write([{ k: 'chord', id, value: { ...state.chords[id]!, name: 'Made in the window' }, at: began + 500 }], began + 1000);
    expect(db.sync.unstamped).toBe(true);
  });

  it('a Today tab closed in a join’s window, unpinned earlier in it: the unpinning’s deletion stays as of then, never retimed by a write out of sync before and after (S15 §13, the ninth review)', () => {
    let state = setUp();
    const tab = nodeList(state).find((n) => n.kind === 'tab')!.id;
    state = drive(state, [{ t: 'tab.pin', nodeId: tab }]);
    const began = Date.now();
    db.sync.setMeta({ joining: true, compactedAt: began });
    const unpinned = state;
    state = apply(state, { t: 'tab.unpin', nodeId: tab }, ctx).state;
    db.write(opsFromPatches(apply(unpinned, { t: 'tab.unpin', nodeId: tab }, ctx).patches, state, unpinned).map((op) => ({ ...op, at: began + 1000 })), began + 1000);
    const closed = apply(state, { t: 'tab.close', windowId: Object.keys(state.windows)[0]!, nodeId: tab }, ctx);
    expect(nodeOf(closed.state, tab)).toBeUndefined();
    db.write(opsFromPatches(closed.patches, closed.state, state).map((op) => ({ ...op, at: began + 9000 })), began + 9000);
    const at = (raw('SELECT at FROM sync_noted WHERE k = ? AND id = ?').get('node', tab) as { at: number } | undefined)?.at;
    expect(at).toBe(began + 1000);
  });

  it('a real edit that slipped past the hook: stamped at its row’s time, not now, and sent', () => {
    const state = setUp();
    const id = chordId(state);
    const later = Date.now() + 60_000;
    db.sync.setMeta({ on: false });
    db.write([{ k: 'chord', id, value: { ...state.chords[id]!, name: 'Renamed unstamped' } }], later);
    db.sync.setMeta({ on: true });
    expect(db.atomically(() => mendAll())).toBe(1);
    const sent = outbox().find((r) => r.id === id);
    expect(sent?.set).toMatchObject({ name: 'Renamed unstamped' });
    expect(sent?.at?.[0]).toBe(later);
    expect(db.atomically(() => mendAll())).toBe(0);
  });

  it('a difference older than its field’s stamp (another computer’s, newer) only refreshes local: no stamp, nothing sent', () => {
    const state = setUp();
    const id = chordId(state);
    db.atomically(() => db.sync.merge([{ type: 'chord', id, at: [Date.now() + 60_000, 0, OTHER], set: { name: 'Theirs, later' } }], Date.now()));
    raw(`UPDATE sync_record SET local = json_set(local, '$.name', 'Stale') WHERE type = 'chord' AND id = ?`).run(id);
    expect(db.atomically(() => mendAll())).toBe(1);
    expect(outbox()).toEqual([]);
    expect(db.sync.snapshot().find((r) => r.type === 'chord' && r.id === id && 'name' in r.set)?.set['name']).toBe('Theirs, later');
    expect(db.atomically(() => mendAll())).toBe(0);
    void state;
  });

  it('a difference in a row sync wrote is how it’s projected: local refreshed, nothing stamped', () => {
    const state = setUp();
    const id = chordId(state);
    db.sync.setMeta({ on: false });
    db.write([{ k: 'chord', id, value: { ...state.chords[id]!, name: 'Applied, unstamped' }, origin: 'sync' }], Date.now() + 60_000);
    db.sync.setMeta({ on: true });
    expect(db.atomically(() => mendAll())).toBe(1);
    expect(outbox()).toEqual([]);
  });

  it('your edit the hook missed, at the very ms of this computer’s own stamp: stamped just above it, so the copy never puts the old value back', () => {
    const state = setUp();
    const id = chordId(state);
    const at = Date.now() + 60_000;
    // This computer's own rename, stamped at `at`; then, unstamped, another of yours in the same ms.
    db.write([{ k: 'chord', id, value: { ...state.chords[id]!, name: 'First' } }], at);
    db.sync.setMeta({ on: false });
    db.write([{ k: 'chord', id, value: { ...state.chords[id]!, name: 'Second' } }], at);
    db.sync.setMeta({ on: true });
    expect(db.atomically(() => mendAll())).toBe(1);
    expect(outbox().at(-1)?.set).toMatchObject({ name: 'Second' });
    expect(new Map([...db.sync.unappliedPages()].flatMap((page) => [...page])).has(thingKey('chord', id))).toBe(false);
  });

  it('a pinned tab you wrote that the copy doesn’t have, in a chord it has: added, at its row’s time; a chord it doesn’t have, never', () => {
    let state = setUp();
    const tab = nodeList(state).find((n) => n.kind === 'tab')!.id;
    db.sync.setMeta({ on: false });
    state = drive(state, [{ t: 'tab.pin', nodeId: tab }, { t: 'chord.create', windowId: Object.keys(state.windows)[0]!, name: 'Off', icon: 'O', theme: THEME }]);
    db.sync.setMeta({ on: true });
    db.atomically(() => mendAll());
    expect(db.sync.snapshot().some((r) => r.type === 'tab' && r.id === tab)).toBe(true);
    const off = Object.keys(state.chords).find((id) => state.chords[id]!.name === 'Off')!;
    expect(db.sync.snapshot().some((r) => r.type === 'chord' && r.id === off)).toBe(false);
  });

  it('upgrading to a version that projects rows otherwise (an icon past the cap): local refreshed, nothing stamped, and after that, nothing to mend', () => {
    const state = setUp();
    const big = `data:image/png;base64,${Buffer.alloc(SYNC_LIMITS.iconChars, 3).toString('base64')}`;
    const tab = { kind: 'tab', id: 'pinned-big', chordId: chordId(state), section: 'pinned', parentId: null, rank: 'a9', url: 'https://big.test/', title: 'Big', pinnedUrl: 'https://big.test/', customTitle: null, favicon: big, lastActiveAt: 1, createdAt: 1 };
    db.write([{ k: 'node', id: tab.id, value: tab } as WriteOp]);
    const before = outbox().length;
    // As the version before the cap kept it: the icon named, under the projection before this one.
    raw(`UPDATE sync_record SET local = json_set(local, '$.icon', 'sha256-before-the-cap') WHERE type = 'tab' AND id = ?`).run(tab.id);
    db.sync.setMeta({ projection: 0 });
    expect(db.atomically(() => mendAll())).toBe(1);
    expect(outbox().length).toBe(before);
    expect(db.sync.meta.projection).toBeGreaterThan(0);
    expect(db.atomically(() => mendAll())).toBe(0);
    expect(outbox().length).toBe(before);
  });

  it('pages by bytes: Effects at their largest (60 KB of CSS) are read a few at a time', () => {
    setUp();
    const steps = () => [...db.sync.driftRepairs()].length;
    const empty = db.atomically(() => steps());
    const css = (i: number) => `/* ${i} */ ${'h1 { color: red } '.repeat(3500)}`;
    for (let i = 0; i < 24; i++) db.write([{ k: 'effect', id: `site${i}.test`, value: { host: `site${i}.test`, wet: true, css: css(i), cssOn: true, hidden: [], presets: [], assistant: [], createdAt: 1, updatedAt: 2, compiled: '', sanitizer: 1 } } as WriteOp]);
    expect(db.atomically(() => steps())).toBeGreaterThanOrEqual(empty + 2);
  });
});

describe('icons and reconcile pages stay small', () => {
  it('an icon past what sync carries (128 KB) is refused at merge', () => {
    setUp();
    const big = Buffer.alloc(SYNC_LIMITS.iconChars, 1).toString('base64');
    const id = `sha256-${createHash('sha256').update(Buffer.from(big, 'base64')).digest('hex')}`;
    expect(db.atomically(() => db.sync.merge([{ type: 'icon', id, set: { mime: 'image/png', data: big } }], Date.now())).dropped).toBe(1);
  });

  it('a reconcile reads no icons, and pages of about a quarter of a megabyte at most', () => {
    setUp();
    const css = (i: number) => `/* ${i} */ ${'h1 { color: red } '.repeat(9000)}`;
    db.atomically(() => db.sync.merge(Array.from({ length: 8 }, (_, i): DataRecord => ({ type: 'effects', id: `site${i}.test`, at: [Date.now() + 1000, 0, OTHER], set: { wet: true, css: css(i), cssOn: true, hidden: [], presets: [], assistant: [] } })), Date.now()));
    const pages = [...db.sync.unappliedPages()].filter((page) => page.size > 0);
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) expect(page.size).toBeLessThanOrEqual(4);
  });
});

describe('what the sync simulation found (S15 §13, the ninth review)', () => {
  const ahead = (ms = 1000): Stamp => [Date.now() + ms, 0, OTHER];
  const records = (id: string) => outbox().filter((r) => r.id === id);

  it('an edit of something another computer deleted, its deletion not applied here yet, leaves the deletion', () => {
    const state = setUp();
    const id = chordId(state);
    db.atomically(() => db.sync.merge([{ type: 'chord', id, at: ahead(), set: { deleted: true } }], Date.now()));
    drive(state, [{ t: 'chord.update', chordId: id, name: 'Edited' }]);
    expect(records(id).some((r) => r.set['name'] === 'Edited')).toBe(true);
    expect(records(id).some((r) => 'deleted' in r.set)).toBe(false);
  });

  it('brought back here (a route set again after it went) says it’s here, even while the copy still has it', () => {
    let state = setUp();
    state = drive(state, [{ t: 'linkRoute.set', host: 'mail.test', chordId: chordId(state) }]);
    state = drive(state, [{ t: 'linkRoute.delete', host: 'mail.test' }]);
    // Another computer set it again meanwhile, earlier than what follows: the copy has it live.
    db.atomically(() => db.sync.merge([{ type: 'route', id: 'mail.test', at: [Date.now() - 1, 0, OTHER], set: { deleted: false, chord: chordId(state), created: 1 } }], Date.now()));
    drive(state, [{ t: 'linkRoute.set', host: 'mail.test', chordId: chordId(state) }]);
    expect(records('mail.test').at(-1)!.set['deleted']).toBe(false);
  });

  it('made here and gone again in one write, before the copy had it: gone as of then (another computer may have made it too)', () => {
    setUp();
    db.write([{ k: 'linkRoute', id: 'made.test', value: null, took: true, back: true, at: Date.now() } as WriteOp]);
    expect(records('made.test').map((r) => r.set)).toEqual([{ deleted: true }]);
  });

  it('a deletion of something gone in the copy already is stamped again, as of now', () => {
    const state = setUp();
    const id = chordId(state);
    db.atomically(() => db.sync.merge([{ type: 'chord', id, at: [Date.now() - 10, 0, OTHER], set: { deleted: true } }], Date.now()));
    db.write([{ k: 'chord', id, value: null, at: Date.now() } as WriteOp]);
    expect(records(id).some((r) => r.set['deleted'] === true)).toBe(true);
  });

  it('a row keeps when what sync keeps of it was made: a write that changes nothing of that (a tab’s last visit) leaves its time', () => {
    let state = setUp();
    const tab = nodeList(state).find((n) => n.kind === 'tab')!.id;
    state = drive(state, [{ t: 'tab.pin', nodeId: tab }]);
    const made = Date.now() - 60_000;
    db.write([{ k: 'node', id: tab, value: nodeOf(state, tab)!, at: made } as WriteOp]);
    db.write([{ k: 'node', id: tab, value: { ...nodeOf(state, tab)!, lastActiveAt: Date.now() }, synced: false, at: Date.now() } as WriteOp]);
    db.sync.setMeta({ joining: true });
    const joined = [...db.sync.localPages()].flat().find((r) => r.type === 'tab' && r.id === tab)!;
    expect(joined.at?.[0]).toBe(made);
  });

  it('what you changed while a join waited is stamped as a change from before it: an edit of what the synced setup deleted leaves it deleted', () => {
    const state = seedState({ now: 1000, newId: ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
    db.write(opsForState(state));
    const id = chordId(state);
    db.sync.setMeta({ on: true, joining: true, folder: '/sync', generation: 1, name: 'Desk' });
    db.atomically(() =>
      db.sync.merge(
        [
          { type: 'chord', id, at: ahead(), set: { name: 'Synced', icon: 'S', theme: THEME, rank: 'a0', profile: 'default', created: 1 } },
          { type: 'chord', id, at: ahead(2000), set: { deleted: true } },
        ],
        Date.now(),
      ),
    );
    drive(state, [{ t: 'chord.update', chordId: id, name: 'Renamed while joining' }]);
    expect(db.sync.unstamped).toBe(true);
    db.atomically(() => db.sync.stampJoinWindow('all', Date.now()));
    expect(records(id).some((r) => r.set['name'] === 'Renamed while joining')).toBe(true);
    expect(records(id).some((r) => r.set['deleted'] === false)).toBe(false);
  });

  it('a setting changed while a join with the synced setup waited is stamped as it ends, over an older synced one', () => {
    const state = seedState({ now: 1000, newId: ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
    db.write(opsForState(state));
    db.sync.setMeta({ on: true, joining: true, folder: '/sync', generation: 1, name: 'Desk' });
    db.atomically(() => db.sync.merge([{ type: 'settings', id: 'settings', at: [Date.now() - 5000, 0, OTHER], set: { searchEngine: 'duckduckgo' } }], Date.now()));
    drive(state, [{ t: 'settings.set', settings: { searchEngine: 'bing' } }]);
    db.atomically(() => db.sync.addLocal('synced-setup'));
    db.atomically(() => db.sync.stampJoinWindow('synced-setup', Date.now()));
    expect(outbox().some((r) => r.type === 'settings' && r.set['searchEngine'] === 'bing')).toBe(true);
  });

  it('in the copy, never written here since it came (its apply lost to a crash): the drift check takes the row for no change of yours', () => {
    const state = seedState({ now: 1000, newId: ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
    db.write(opsForState(state));
    const id = chordId(state);
    db.sync.setMeta({ on: true, folder: '/sync', generation: 1, name: 'Desk', projection: 1 });
    db.atomically(() => db.sync.merge([{ type: 'chord', id, at: [1, 0, OTHER], set: { name: 'Synced', icon: 'S', theme: THEME, rank: 'a0', profile: 'default', created: 1 } }], Date.now()));
    for (const step of db.sync.driftRepairs()) void step;
    expect(records(id)).toEqual([]);
  });

  it('a setting changed while a join waited, to what the copy has already (an older value; a newer one may not be read yet): stamped all the same', () => {
    const state = seedState({ now: 1000, newId: ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
    db.write(opsForState(state));
    db.sync.setMeta({ on: true, joining: true, folder: '/sync', generation: 1, name: 'Desk' });
    db.atomically(() => db.sync.merge([{ type: 'settings', id: 'settings', at: [Date.now() - 5000, 0, OTHER], set: { searchEngine: 'bing' } }], Date.now()));
    drive(state, [{ t: 'settings.set', settings: { searchEngine: 'bing' } }]);
    db.atomically(() => db.sync.addLocal('all'));
    db.atomically(() => db.sync.stampJoinWindow('all', Date.now()));
    expect(outbox().some((r) => r.type === 'settings' && r.set['searchEngine'] === 'bing' && r.at![2] !== OTHER)).toBe(true);
  });

  it('a change a full disk put off, made before another computer’s deletion read meanwhile: the deletion stays, and main is sent it', () => {
    const state = setUp();
    const made = Date.now() - 10_000;
    db.atomically(() => db.sync.merge([{ type: 'route', id: 'late.test', at: [Date.now() - 5000, 0, OTHER], set: { chord: chordId(state), created: 1, deleted: true } }], Date.now()));
    db.write([{ k: 'linkRoute', id: 'late.test', value: { host: 'late.test', chordId: chordId(state), createdAt: made }, at: made, back: true } as WriteOp]);
    expect(records('late.test')).toEqual([]);
    expect([...db.sync.takeLost().keys()]).toEqual([thingKey('route', 'late.test')]);
  });

  it('a route here to a chord that isn’t (deleted here): the drift check leaves what this computer has of it, so an edit of it later is an edit, never a bringing back', () => {
    let state = setUp();
    const windowId = Object.keys(state.windows)[0]!;
    state = drive(state, [{ t: 'chord.create', windowId, name: 'Two', icon: 'T', theme: THEME }]);
    const second = Object.keys(state.chords).find((id) => id !== chordId(state))!;
    state = drive(state, [
      { t: 'linkRoute.set', host: 'mail.test', chordId: second },
      { t: 'chord.delete', chordId: second },
    ]);
    expect(state.linkRoutes['mail.test']).toBeDefined();
    for (const step of db.sync.driftRepairs()) void step;
    const before = outbox().length;
    drive(state, [{ t: 'linkRoute.set', host: 'mail.test', chordId: chordId(state) }]);
    expect(outbox().slice(before).filter((r) => r.id === 'mail.test').map((r) => r.set)).toEqual([{ chord: chordId(state) }]);
  });

  it('joining with the synced setup, a chord it has too (the same id): what this computer has of it is noted, so a rename after is a rename, never a new chord that brings back a deletion not read yet', () => {
    const state = seedState({ now: 1000, newId: ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
    db.write(opsForState(state));
    const id = chordId(state);
    db.sync.setMeta({ on: true, joining: true, folder: '/sync', generation: 1, name: 'Desk' });
    db.atomically(() => db.sync.merge([{ type: 'chord', id, at: [Date.now() - 5000, 0, OTHER], set: { name: state.chords[id]!.name, icon: state.chords[id]!.icon, theme: THEME, rank: state.chords[id]!.rank, profile: 'default', created: 1000 } }], Date.now()));
    db.atomically(() => db.sync.addLocal('synced-setup'));
    db.atomically(() => db.sync.stampJoinWindow('synced-setup', Date.now()));
    db.sync.setMeta({ joining: false });
    drive(state, [{ t: 'chord.update', chordId: id, name: 'Renamed' }]);
    expect(records(id).map((r) => r.set)).toEqual([{ name: 'Renamed' }]);
  });

  it('joining with the synced setup, which has no chord (its other logs not come yet): nothing to make way for, so this computer’s chords join it', () => {
    const state = seedState({ now: 1000, newId: ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
    db.write(opsForState(state));
    db.sync.setMeta({ on: true, joining: true, folder: '/sync', generation: 1, name: 'Desk' });
    db.atomically(() => db.sync.addLocal('synced-setup', undefined, false));
    expect(db.sync.syncedChords()).toEqual([chordId(state)]);
  });

  it('joined with the synced setup, this computer’s chord’s making way lost in a crash, and every synced chord deleted since: it stays, and joins the copy with its pinned tabs (S15 §13, the ninth review)', () => {
    const state = seedState({ now: 1000, newId: ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
    const mine = chordId(state);
    const tab = nodeList(state).find((n) => n.kind === 'tab')!.id;
    db.write(opsForState(state));
    drive(state, [{ t: 'tab.pin', nodeId: tab }]);
    const synced = { name: 'Synced', icon: 'S', theme: THEME, rank: 'a1', profile: 'default', created: 1 };
    db.sync.setMeta({ on: true, joining: true, folder: '/sync', generation: 1, name: 'Desk' });
    db.atomically(() => db.sync.merge([{ type: 'chord', id: 'synced', at: [Date.now() - 5000, 0, OTHER], set: synced }], Date.now()));
    db.atomically(() => db.sync.addLocal('synced-setup'));
    db.atomically(() => db.sync.stampJoinWindow('synced-setup', Date.now()));
    db.sync.setMeta({ joining: false, makingWay: { to: 'synced' } });
    // Its chord and pinned tab made way, out of the copy; then another computer deletes the synced chord.
    expect(db.sync.syncedChords()).toEqual(['synced']);
    db.atomically(() => db.sync.merge([{ type: 'chord', id: 'synced', at: [Date.now(), 0, OTHER], set: { deleted: true } }], Date.now()));
    const way = db.sync.chordsMakingWay();
    expect(way).toEqual({ chordIds: [mine], to: null });
    const before = db.sync.outboxSize();
    expect(db.atomically(() => db.sync.adoptChords(way!.chordIds))).toBe(2);
    expect(db.sync.syncedChords()).toEqual([mine]);
    // Sent, each as of its row, here.
    expect(records(mine).map((r) => r.set['deleted'])).toEqual([false]);
    expect(records(tab).map((r) => r.set['deleted'])).toEqual([false]);
    expect(db.sync.outboxSize()).toBe(before + 2);
  });

  it('gone in a join’s window, here before it, though the copy hasn’t read it yet (a join refused partway, carried on): gone as of then', () => {
    let state = seedState({ now: 1000, newId: ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
    db.write(opsForState(state));
    db.sync.setMeta({ on: true, joining: true, folder: '/sync', generation: 1, name: 'Desk' });
    const tab = nodeList(state).find((n) => n.kind === 'tab')!.id;
    state = drive(state, [{ t: 'tab.pin', nodeId: tab }]);
    db.sync.setMeta({ on: false });
    db.sync.setMeta({ on: true, joining: true });
    // Pinned before the window (noted then), unpinned in it; the copy has never read it.
    (db as unknown as { sql(text: string): StatementSync }).sql('DELETE FROM sync_noted').run();
    drive(state, [{ t: 'tab.unpin', nodeId: tab }]);
    db.atomically(() => db.sync.stampJoinWindow('all', Date.now()));
    expect(records(tab).map((r) => r.set)).toEqual([{ deleted: true }]);
  });

  it('a change put off (a full disk) and a later one of the same thing, written together: each stamped as of when it was made', () => {
    const state = setUp();
    const id = chordId(state);
    // Written two minutes on, the first made a minute on, the later a moment before the write.
    const now = Date.now() + 120_000;
    const first = now - 60_000;
    const later = now - 1000;
    const chord = state.chords[id]!;
    db.write([{ k: 'chord', id, value: { ...chord, name: 'Later', icon: 'L' }, at: later, before: [{ value: { ...chord, icon: 'L' }, at: first }] } as WriteOp], now);
    const sent = records(id).map((r) => [r.set, r.at![0]]);
    expect(sent).toEqual([
      [{ icon: 'L' }, first],
      [{ name: 'Later' }, later],
    ]);
  });

  it('a route made and removed while a join waited, the copy never having read it: gone as of then (another computer may have made it)', () => {
    const state = seedState({ now: 1000, newId: ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
    db.write(opsForState(state));
    db.sync.setMeta({ on: true, joining: true, folder: '/sync', generation: 1, name: 'Desk' });
    drive(drive(state, [{ t: 'linkRoute.set', host: 'made.test', chordId: chordId(state) }]), [{ t: 'linkRoute.delete', host: 'made.test' }]);
    db.atomically(() => db.sync.stampJoinWindow('all', Date.now()));
    expect(records('made.test').map((r) => r.set)).toEqual([{ deleted: true }]);
  });

  it('an edit of a thing here this computer never wrote while sync was on (a route waiting for its chord when it joined): a change from the copy’s, never a bringing back', () => {
    let state = setUp();
    state = drive(state, [{ t: 'linkRoute.set', host: 'wait.test', chordId: chordId(state) }]);
    // The copy has it gone (another computer removed it), and this computer's `local` never had it.
    db.atomically(() => db.sync.merge([{ type: 'route', id: 'wait.test', at: [Date.now() + 1000, 0, OTHER], set: { deleted: true } }], Date.now()));
    (db as unknown as { sql(text: string): StatementSync }).sql(`UPDATE sync_record SET local = NULL WHERE type = 'route' AND id = 'wait.test'`).run();
    const before = outbox().length;
    const windowId = Object.keys(state.windows)[0]!;
    state = drive(state, [{ t: 'chord.create', windowId, name: 'Two', icon: 'T', theme: THEME }]);
    const second = Object.keys(state.chords).find((id) => id !== chordId(state))!;
    drive(state, [{ t: 'linkRoute.set', host: 'wait.test', chordId: second }]);
    expect(outbox().slice(before).filter((r) => r.id === 'wait.test').map((r) => r.set)).toEqual([{ chord: second }]);
  });

  it('a change a full disk put off is stamped above what it replaced, never above another computer’s value stamped after it was made, though the same (a folder brought back after you deleted it)', () => {
    const state = setUp();
    const id = chordId(state);
    // Made a minute on, written two minutes on; another computer brought it back between (the same value this computer showed: here).
    const now = Date.now() + 120_000;
    const made = now - 60_000;
    db.atomically(() => db.sync.merge([{ type: 'chord', id, at: [now - 30_000, 0, OTHER], set: { deleted: false } }], now - 30_000));
    db.write([{ k: 'chord', id, value: null, at: made } as WriteOp], now);
    expect(records(id)).toEqual([]);
    expect([...db.sync.takeLost().keys()]).toEqual([thingKey('chord', id)]);
  });

  it('another computer’s chord applied, then taken away by you, in one write: applied first, so its Undo brings back only what differs', () => {
    const state = setUp();
    const theirs = { ...state.chords[chordId(state)]!, id: 'theirs', name: 'Theirs', rank: 'a5' };
    db.atomically(() => db.sync.merge([{ type: 'chord', id: 'theirs', at: [Date.now() - 1000, 0, OTHER], set: { name: 'Theirs', icon: theirs.icon, theme: THEME, rank: 'a5', profile: 'default', created: 1 } }], Date.now()));
    db.write([{ k: 'chord', id: 'theirs', value: theirs, origin: 'sync' } as WriteOp, { k: 'chord', id: 'theirs', value: null, at: Date.now() } as WriteOp]);
    db.write([{ k: 'chord', id: 'theirs', value: theirs, at: Date.now(), back: true } as WriteOp]);
    expect(records('theirs').map((r) => r.set)).toEqual([{ deleted: true }, { deleted: false }]);
  });

  it('a chord made and deleted, written together, a while apart: made as of then, then gone, never gone first and made after', () => {
    let state = setUp();
    const windowId = Object.keys(state.windows)[0]!;
    const made = Date.now() - 60_000;
    const after = apply(state, { t: 'chord.create', windowId, name: 'Brief', icon: 'B', theme: THEME }, ctx).state;
    const id = Object.keys(after.chords).find((c) => !state.chords[c])!;
    db.write([{ k: 'chord', id, value: null, at: Date.now() - 1000, before: [{ value: after.chords[id]!, at: made, back: true }] } as WriteOp]);
    expect(records(id).map((r) => r.set['deleted'])).toEqual([false, true]);
    state = after;
    void state;
  });
});

describe('what the sync simulation found past 20,000 seeds (S15 §13, the ninth review)', () => {
  const records = (id: string) => outbox().filter((r) => r.id === id);
  const chordRecordOf = (state: State, id: string): DataRecord => {
    const c = state.chords[id]!;
    return { type: 'chord', id, at: [Date.now() - 1000, 0, OTHER], set: { name: c.name, icon: c.icon, theme: c.theme, rank: c.rank, profile: c.profileId, created: c.createdAt } };
  };
  const raw = (text: string) => (db as unknown as { sql(text: string): StatementSync }).sql(text);

  it('a route you delete that the copy hasn’t read yet (it waited for its chord as this computer joined): gone as of then, so an older one read later doesn’t bring it back', () => {
    setUp();
    const at = Date.now();
    db.write([{ k: 'linkRoute', id: 'waiting.test', value: null, took: true, at } as WriteOp]);
    expect(records('waiting.test').map((r) => r.set)).toEqual([{ deleted: true }]);
    db.atomically(() => db.sync.merge([{ type: 'route', id: 'waiting.test', at: [at - 60_000, 0, OTHER], set: { chord: 'x', created: 1 } }], Date.now()));
    expect([...db.sync.unappliedPages()].some((page) => page.has(thingKey('route', 'waiting.test')))).toBe(false);
  });

  it('a join’s window: a route set and deleted again before its write landed is stamped gone, and a folder deleted then brought back by Undo is stamped here again, as of then', () => {
    let state = setUp();
    const id = chordId(state);
    state = drive(state, [{ t: 'folder.create', folderId: 'f-window', chordId: id, title: 'F' }]);
    const began = Date.now();
    db.sync.setMeta({ joining: true, compactedAt: began });
    // Made and gone again, one write (coalesced); then gone and back, in the window.
    db.write([{ k: 'linkRoute', id: 'gone.test', value: null, took: true, back: true, at: began + 100 } as WriteOp]);
    const gone = apply(state, { t: 'folder.delete', nodeId: 'f-window' }, ctx);
    db.write(opsFromPatches(gone.patches, gone.state, state).map((op) => ({ ...op, at: began + 200 })));
    const back = apply(gone.state, { t: 'folder.restore', nodeId: 'f-window' }, ctx);
    db.write(opsFromPatches(back.patches, back.state, gone.state).map((op) => ({ ...op, at: began + 300, back: true }) as WriteOp));
    expect(raw('SELECT COUNT(*) AS n FROM sync_noted WHERE k = ?').get('back')).toMatchObject({ n: 1 });
    db.atomically(() => db.sync.stampJoinWindow('all', began + 400));
    expect(records('gone.test').map((r) => r.set)).toEqual([{ deleted: true }]);
    expect(records('f-window').at(-1)).toMatchObject({ at: [began + 300, 0, expect.any(String)], set: { deleted: false } });
  });

  it('a pinned folder deleted in a join’s window that the copy hasn’t read yet: a tombstone as the join ends, so a late snapshot doesn’t bring it back, Keep both or the synced setup', () => {
    for (const mode of ['all', 'synced-setup'] as const) {
      let state = seedState({ now: 1000, newId: ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
      const chord = chordId(state);
      const folder = `f-${mode}`;
      state = apply(state, { t: 'folder.create', folderId: folder, chordId: chord, title: 'F' }, ctx).state;
      db.write(opsForState(state));
      const began = Date.now();
      db.atomically(() => db.sync.clear());
      db.sync.setMeta({ on: true, joining: true, folder: '/sync', generation: 1, name: 'Desk', compactedAt: began });
      // The synced setup has this chord (read), not the folder (its record not read yet).
      db.atomically(() => db.sync.merge([chordRecordOf(state, chord)], began));
      const gone = apply(state, { t: 'folder.delete', nodeId: folder }, ctx);
      db.write(opsFromPatches(gone.patches, gone.state, state).map((op) => ({ ...op, at: began + 100 })));
      db.atomically(() => db.sync.stampJoinWindow(mode, began + 200));
      expect(records(folder).at(-1)).toMatchObject({ type: 'folder', set: { deleted: true } });
      db.sync.setMeta({ joining: false });
    }
  });

  it('two changes of one thing a moment apart, written together: each stamped as of its own time, so a rename elsewhere between them wins over the first', () => {
    const first = { k: 'chord', id: 'c', value: null, at: 1000 } as WriteOp;
    const later = { k: 'chord', id: 'c', value: null, at: 1200 } as WriteOp;
    expect(coalesceOps(first, later).before).toEqual([{ value: null, at: 1000 }]);
  });
});

// #736: each site on the assistant's Never read list is a record of its own. Across computers and older Chords, from a seed, in
// never-sites.sim.test.ts; here, each rule by itself.
describe('the Never read list', () => {
  const sites = (s: State) => s.settings.assistant.neverSites;
  const set = (neverSites: string[]): Command => ({ t: 'settings.set', settings: { assistant: { neverSites } } });
  const sent = (from = 0) => outbox().slice(from).map((r) => (r.type === 'never-read' ? [r.id, r.set['deleted']] : [r.id, Object.keys(r.set)]));
  const never = (id: string, deleted: boolean, stamp: Stamp): DataRecord => ({ type: 'never-read', id, at: stamp, set: { entry: id, deleted } });
  /** A list as an older Chord writes it: alone. */
  const older = (list: string[], stamp: Stamp): DataRecord => ({ type: 'settings', id: 'settings', at: stamp, set: { 'assistant.neverSites': list } });
  /** Read and applied, as main does. */
  const read = (s: State, records: DataRecord[]): State => {
    const { changes } = db.atomically(() => db.sync.merge(records, Date.now()));
    const plan = db.sync.planFor(changes);
    return plan.settings ? drive(s, [{ t: 'sync.apply', settings: plan.settings }], true) : s;
  };
  const copyOf = (id: string) => db.sync.snapshot().filter((r) => r.type === 'never-read' && r.id === id);

  it('each site put on is a record, and one taken off is said to be, before the list that shows it', () => {
    let state = setUp();
    const before = outbox().length;
    state = drive(state, [set(['bank.example', 'my bank'])]);
    expect(sent(before)).toEqual([
      ['bank.example', false],
      ['my bank', false],
      ['settings', ['assistant.neverSites', 'assistant.neverSitesMark']],
    ]);
    const then = outbox().length;
    state = drive(state, [set(['my bank'])]);
    expect(sent(then)).toEqual([
      ['bank.example', true],
      ['settings', ['assistant.neverSites', 'assistant.neverSitesMark']],
    ]);
    // Nothing of the list is null, which an older Chord stumbles over, nor has any other field for a site.
    expect(outbox().filter((r) => r.type === 'settings').flatMap((r) => Object.values(r.set))).not.toContain(null);
    expect(sites(state)).toEqual(['my bank']);
  });

  it('another assistant setting says nothing of the sites', () => {
    const state = drive(setUp(), [set(['bank.example'])]);
    const before = outbox().length;
    drive(state, [{ t: 'settings.set', settings: { assistant: { readsNothing: true } } }]);
    expect(sent(before)).toEqual([['settings', ['assistant.readsNothing']]]);
  });

  it('500 sites, each taken off again: every one still travels', () => {
    let state = setUp();
    const all = Array.from({ length: 500 }, (_, i) => `site-${i}.example`);
    state = drive(state, [set(all), set([]), set(['one-more.example'])]);
    expect(copyOf('one-more.example')).toHaveLength(1);
    expect(copyOf('site-499.example').at(-1)!.set['deleted']).toBe(true);
    expect(Object.keys(db.sync.snapshot().find((r) => r.type === 'settings')!.set).length).toBeLessThan(80);
    expect(sites(state)).toEqual(['one-more.example']);
  });

  // An older Chord puts a site on: it gets the record that Chord would have written, with its list's own stamp.
  it('an older Chord’s list: each site gets a record, the same whoever reads it', () => {
    const clock = Date.now();
    const state = read(setUp(), [older(['mail.example'], [clock + 5, 3, OTHER])]);
    expect(sites(state)).toEqual(['mail.example']);
    expect(copyOf('mail.example')).toEqual([never('mail.example', false, [clock + 5, 3, OTHER])]);
    expect(outbox()).toContainEqual(never('mail.example', false, [clock + 5, 3, OTHER]));
    const before = outbox().length;
    read(state, [older(['mail.example'], [clock + 5, 3, OTHER]), never('mail.example', false, [clock + 5, 3, OTHER])]);
    expect(outbox().length).toBe(before);
  });

  it('a list that lost to a newer one still says what its Chord put on', () => {
    const clock = Date.now();
    const state = drive(setUp(), [set(['bank.example'])]);
    expect(sites(read(state, [older(['mail.example'], [clock - 60_000, 0, OTHER])]))).toEqual(['bank.example', 'mail.example']);
  });

  /** When an older Chord's list that names a site came, against its taking off: later, earlier, at the same moment, from a clock that's ahead. */
  it.each<[string, (off: Stamp) => Stamp, string[]]>([
    ['later: it’s back', (off) => [off[0] + 1, 0, OTHER], ['bank.example']],
    ['earlier: it stays off', (off) => [off[0] - 1, 0, OTHER], []],
    ['at the same moment, by a computer whose id comes first: it’s back', (off) => [off[0], off[1], '0000000000000001'], ['bank.example']],
    ['at the same moment, by one whose id comes after: it’s back', (off) => [off[0], off[1], 'ffffffffffffffff'], ['bank.example']],
    ['from a clock that’s a day ahead: it’s back', (off) => [off[0] + 86_400_000, 0, OTHER], ['bank.example']],
  ])('a site taken off here, then named by an older Chord’s list %s', (_what, when, expected) => {
    let state = drive(setUp(), [set(['bank.example']), set([])]);
    const taken = copyOf('bank.example').at(-1)!.at!;
    state = read(state, [older(['bank.example'], when(taken))]);
    expect(sites(state)).toEqual(expected);
    // Both ways, what the person does next here stands: also over a stamp that's ahead.
    state = drive(state, [set(expected.length > 0 ? [] : ['bank.example'])]);
    expect(sites(state)).toEqual(expected.length > 0 ? [] : ['bank.example']);
    expect(copyOf('bank.example').at(-1)!.set['deleted']).toBe(expected.length > 0);
    expect(db.sync.unappliedPages().next().value).toEqual(new Map());
  });

  it('taken off by a clock that’s ahead, then named by an older Chord’s list: back while that time hasn’t come, and off after it', () => {
    const ahead = Date.now() + 3 * 3_600_000;
    const off = never('bank.example', true, [ahead, 0, '00000000000000cc']);
    expect(sites(read(setUp(), [off, older(['bank.example'], [Date.now(), 0, OTHER])]))).toEqual(['bank.example']);
    // The same record, whichever computer reads it: just above the taking off, as the older one's.
    expect(copyOf('bank.example').at(-1)).toMatchObject({ at: [ahead, 1, OTHER], set: { deleted: false } });
    db.atomically(() => db.sync.merge([never('mail.example', true, [Date.now() - 1000, 0, OTHER]), older(['mail.example'], [Date.now() - 2000, 0, OTHER])], Date.now()));
    expect(copyOf('mail.example').at(-1)!.set['deleted']).toBe(true);
  });

  it('the same, with the older Chord’s list read before the taking off', () => {
    const clock = Date.now() + 1000;
    const state = read(setUp(), [older(['bank.example'], [clock + 10, 0, OTHER])]);
    expect(sites(read(state, [never('bank.example', true, [clock, 0, '00000000000000cc'])]))).toEqual(['bank.example']);
    expect(sites(read(state, [never('bank.example', true, [clock + 20, 0, '00000000000000cc'])]))).toEqual([]);
  });

  it('a site that’s on, named by an older Chord after it was taken off elsewhere, and read before that: it stays on', () => {
    const clock = Date.now() + 1000;
    let state = read(setUp(), [never('bank.example', false, [clock, 0, '00000000000000cc'])]);
    state = read(state, [older(['bank.example'], [clock + 20, 0, OTHER])]);
    expect(sites(read(state, [never('bank.example', true, [clock + 10, 0, '00000000000000cc'])]))).toEqual(['bank.example']);
  });

  it('the first launch after an update: a site this computer’s own older list named again is on, before anyone else says so', () => {
    const state = setUp();
    const clock = Date.now() + 1000;
    db.atomically(() => db.sync.merge([never('bank.example', true, [clock, 0, OTHER])], Date.now()));
    // As the older Chord left its copy and its row: the list alone, later than the taking off it never used.
    drive(state, [set(['bank.example'])], true);
    const raw = (db.sync as unknown as { sql(text: string): { run(...values: string[]): void } }).sql(
      `UPDATE sync_record SET fields = json_remove(json_set(fields, '$."assistant.neverSites"', json(?)), '$."assistant.neverSitesMark"'), stamps = json_remove(json_set(stamps, '$."assistant.neverSites"', json(?)), '$."assistant.neverSitesMark"') WHERE type = 'settings'`,
    );
    raw.run(JSON.stringify(['bank.example']), JSON.stringify([clock + 10, 0, db.device()]));
    db.sync.setMeta({ projection: 2 });
    const repairs = db.sync.driftRepairs();
    while (!db.atomically(() => repairs.next()).done);
    expect(copyOf('bank.example').at(-1)).toMatchObject({ set: { deleted: false }, at: [clock + 10, 0, db.device()] });
    expect(db.sync.unappliedPages().next().value).toEqual(new Map());
  });

  it('an updated Chord’s list that still has a site taken off since doesn’t bring it back', () => {
    const state = drive(setUp(), [set(['bank.example']), set([])]);
    const list = ['bank.example', 'mail.example'];
    const clock = Date.now() + 1000;
    const theirs: DataRecord = { type: 'settings', id: 'settings', at: [clock, 1, OTHER], set: localSettingFields('assistant', { neverSites: list }, 'linux')! };
    expect(sites(read(state, [never('mail.example', false, [clock, 0, OTHER]), theirs]))).toEqual(['mail.example']);
  });

  it('put on here, having been taken off elsewhere by a clock that’s ahead, and never here: it’s on', () => {
    const ahead = Date.now() + 86_400_000;
    let state = read(setUp(), [never('bank.example', true, [ahead, 0, OTHER])]);
    state = drive(state, [set(['bank.example'])]);
    expect(sites(state)).toEqual(['bank.example']);
    expect(copyOf('bank.example').at(-1)!.set['deleted']).toBe(false);
  });

  // Read, and not applied here yet: it doesn't show on the list, and what you do is still yours.
  it('put on here while another computer’s putting it on is read and not applied: yours is later than a taking off between the two', () => {
    const clock = Date.now();
    let state = setUp();
    db.atomically(() => db.sync.merge([never('bank.example', false, [clock - 5000, 0, OTHER])], Date.now()));
    state = drive(state, [set(['bank.example'])]);
    expect(copyOf('bank.example').at(-1)!.at![2]).toBe(db.device());
    expect(sites(read(state, [never('bank.example', true, [clock - 2000, 0, '00000000000000cc'])]))).toEqual(['bank.example']);
  });

  it('put on again while a join waits, having been taken off by a clock that’s ahead: it’s on', () => {
    const state = seedState({ now: 1000, newId: ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
    db.write(opsForState(state));
    db.sync.setMeta({ on: true, joining: true, folder: '/sync', generation: 1, name: 'Desk', compactedAt: Date.now() - 60_000 });
    db.atomically(() => db.sync.merge([never('bank.example', true, [Date.now() + 3_600_000, 0, OTHER])], Date.now()));
    const after = drive(state, [set(['bank.example'])]);
    db.atomically(() => db.sync.addLocal('synced-setup'));
    db.atomically(() => db.sync.stampJoinWindow('synced-setup', Date.now()));
    expect(copyOf('bank.example').at(-1)!.set['deleted']).toBe(false);
    expect(db.sync.unappliedPages().next().value).toEqual(new Map());
    expect(sites(after)).toEqual(['bank.example']);
  });

  it('put on a moment before it’s written, with a taking off stamped between the two: it’s on', () => {
    const state = setUp();
    const now = Date.now();
    db.atomically(() => db.sync.merge([never('bank.example', true, [now - 500, 0, OTHER])], now));
    const result = apply(state, set(['bank.example']), ctx);
    db.write(opsFromPatches(result.patches, result.state, state).map((op): WriteOp => ({ ...op, at: now - 1000 })));
    expect(copyOf('bank.example').at(-1)!.set['deleted']).toBe(false);
  });

  it('only written otherwise, then taken off by a computer that has read neither: what was typed goes too', () => {
    const clock = Date.now();
    const state = drive(setUp(), [set(['https://me:secret@bank.example/', 'bank.example']), set(['bank.example'])]);
    read(state, [never('bank.example', true, [clock + 60_000, 0, OTHER])]);
    expect(JSON.stringify(copyOf('bank.example'))).not.toContain('secret');
    const again = drive(setUp(), [set(['mail.example', 'https://me:secret@mail.example/']), set(['https://me:secret@mail.example/'])]);
    expect(copyOf('mail.example')).toHaveLength(1);
    expect(sites(again)).toEqual(['https://me:secret@mail.example/']);
  });

  it('a site taken off goes with what was typed for it: only its host stays', () => {
    const typed = 'https://me:secret@bank.example/account?id=7';
    let state = drive(setUp(), [set([typed])]);
    expect(copyOf('bank.example').at(-1)!.set).toEqual({ entry: typed, deleted: false });
    state = drive(state, [set([])]);
    expect(copyOf('bank.example')).toEqual([{ type: 'never-read', id: 'bank.example', at: expect.anything(), set: { entry: null, deleted: true } }]);
    const row = (db.sync as unknown as { sql(text: string): { get(): Record<string, unknown> } }).sql(`SELECT * FROM sync_record WHERE type = 'never-read'`).get();
    expect(JSON.stringify(row)).not.toContain('secret');
    // Put on again as it was before, and otherwise: it says how, each time.
    state = drive(state, [set([typed])]);
    expect(copyOf('bank.example').at(-1)!.set).toEqual({ entry: typed, deleted: false });
    state = drive(drive(state, [set([])]), [set(['bank.example'])]);
    expect(copyOf('bank.example').at(-1)!.set).toEqual({ entry: 'bank.example', deleted: false });
    expect(sites(state)).toEqual(['bank.example']);
  });

  it('a record whose id a newer Chord made otherwise: its site is on, and taking that off takes it too', () => {
    const clock = Date.now() + 1000;
    const state = read(setUp(), [{ type: 'never-read', id: 'bank.example account', at: [clock, 0, OTHER], set: { entry: 'https://www.bank.example/account', deleted: false } }]);
    expect(sites(state)).toEqual(['https://www.bank.example/account']);
    const after = drive(state, [set([])]);
    expect(copyOf('bank.example account').at(-1)!.set['deleted']).toBe(true);
    expect(db.sync.unappliedPages().next().value).toEqual(new Map());
    expect(sites(after)).toEqual([]);
  });

  // An older Chord has only the list: whatever made it lack a site, an updated one says it again, once.
  it.each<[string, (state: State, clock: number) => State]>([
    ['an older Chord’s newer list, which lacks one', (s, clock) => read(s, [older(['mail.example'], [clock + 5, 0, OTHER])])],
    ['an older Chord’s empty one, of the same moment', (s) => {
      const [ms, n] = db.sync.snapshot().findLast((r) => 'assistant.neverSites' in r.set)!.at!;
      return read(s, [older([], [ms, n, 'ffffffffffffffff'])]);
    }],
    ['a site whose record came without a list', (s, clock) => read(s, [never('mail.example', false, [clock + 5, 0, OTHER])])],
    ['an older one’s list from a clock that’s ahead', (s, clock) => read(s, [older([], [clock + 3 * 3_600_000, 0, OTHER])])],
  ])('the list names every site again after %s, and then it’s quiet', (_what, meanwhile) => {
    const state = meanwhile(drive(setUp(), [set(['bank.example'])]), Date.now());
    const list = () => {
      const all = db.sync.snapshot().filter((r) => r.type === 'settings' && 'assistant.neverSites' in r.set);
      return all.sort((a, b) => compareStamps(a.at!, b.at!)).at(-1)!;
    };
    expect(list().set['assistant.neverSites']).not.toEqual(sites(state));
    expect(db.atomically(() => db.sync.nameNeverSites())).toBe(true);
    expect([...(list().set['assistant.neverSites'] as string[])].sort()).toEqual([...sites(state)].sort());
    expect(outbox().at(-1)!.set).toMatchObject({ 'assistant.neverSites': list().set['assistant.neverSites'], 'assistant.neverSitesMark': expect.any(String) });
    const sent = outbox().length;
    expect(db.atomically(() => db.sync.nameNeverSites())).toBe(false);
    expect(outbox().length).toBe(sent);
    // Nothing for this computer to apply: its own list has them.
    expect(db.sync.unappliedPages().next().value).toEqual(new Map());
  });

  // Two that have read different things each write the list their own way. Whoever writes it says every record behind it first, so
  // whoever reads it knows as much, and they agree, though a third one's file never reaches one of them (Fable on #763).
  it('every site’s record goes before the list, whoever wrote it', () => {
    const stamped = Date.now() - 5000;
    read(drive(setUp(), [set(['bank.example'])]), [never('mail.example', false, [stamped, 0, OTHER]), never('gone.example', true, [stamped, 1, OTHER]), older(['bank.example', 'gone.example'], [stamped - 1, 0, '00000000000000cc'])]);
    const before = outbox().length;
    expect(db.atomically(() => db.sync.nameNeverSites())).toBe(true);
    const said = outbox().slice(before);
    expect(said.slice(0, -1)).toEqual(db.sync.snapshot().filter((r) => r.type === 'never-read'));
    expect(said.slice(0, -1).map((r) => [r.id, r.set['deleted']])).toEqual([['bank.example', false], ['gone.example', true], ['mail.example', false]]);
    expect(said[2]).toEqual(never('mail.example', false, [stamped, 0, OTHER]));
    expect(said.at(-1)!.type).toBe('settings');
  });

  it('sync off with its copy kept: a site taken off there goes with what was typed for it', () => {
    let state = drive(setUp(), [set(['https://me:secret@bank.example/'])]);
    db.sync.setMeta({ on: false, kept: true });
    state = drive(state, [set([])]);
    expect(sites(state)).toEqual([]);
    const row = (db.sync as unknown as { sql(text: string): { get(): Record<string, unknown> } }).sql(`SELECT fields, local, was FROM sync_record WHERE type = 'never-read'`).get();
    expect(JSON.stringify(row)).not.toContain('secret');
  });

  it('300 sites here and 300 elsewhere: all 600 after a relaunch, and one can be taken off and put on', () => {
    const list = (who: string) => Array.from({ length: 300 }, (_, i) => `${who}-${i}.example`);
    let state = drive(setUp(), [set(list('here'))]);
    const clock = Date.now() + 1000;
    state = read(state, [...list('there').map((id) => never(id, false, [clock, 0, OTHER])), { type: 'settings', id: 'settings', at: [clock, 1, OTHER], set: localSettingFields('assistant', { neverSites: list('there') }, 'linux')! }]);
    expect(sites(state)).toHaveLength(600);
    state = restoreState(db.load(), { now: 5000, newId: ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
    const unprotected = () => [...list('here'), ...list('there')].filter((s) => !isNeverReadable(`https://${s}/account`, sites(state)));
    expect(unprotected()).toEqual([]);
    state = drive(state, [{ t: 'assistant.neverSite', site: 'there-299.example', on: false }]);
    expect(unprotected()).toEqual(['there-299.example']);
    expect(copyOf('there-299.example').at(-1)!.set['deleted']).toBe(true);
    state = drive(state, [{ t: 'assistant.neverSite', site: 'there-299.example', on: true }]);
    expect(unprotected()).toEqual([]);
    expect(copyOf('there-299.example').at(-1)!.set['deleted']).toBe(false);
  });

  it('an idle look’s signature of the settings follows the sites’ records, which its list is compared with', () => {
    read(setUp(), [never('bank.example', false, [Date.now(), 0, OTHER])]);
    const signature = () => db.sync.signatures([thingKey('settings', 'settings')]).get(thingKey('settings', 'settings'));
    const before = signature();
    db.atomically(() => db.sync.merge([never('mail.example', false, [Date.now(), 0, OTHER])], Date.now()));
    expect(signature()).not.toBe(before);
    expect(signature()).toBe(signature());
  });

  it('put on and taken off before either was written: as it is now', () => {
    const state = setUp();
    const write = (before: State, command: Command) => {
      const result = apply(before, command, ctx);
      return { state: result.state, op: opsFromPatches(result.patches, result.state, before).find((op) => op.k === 'setting')! };
    };
    const first = write(state, set(['bank.example', 'mail.example']));
    const second = write(first.state, set(['mail.example']));
    // Put on and taken off again: taken off, as of then, like anything made and gone before its write.
    expect(coalesceOps(first.op, second.op)).toMatchObject({ added: ['mail.example'], removed: ['bank.example'] });
    const third = write(second.state, set(['mail.example', 'bank.example']));
    expect(coalesceOps(second.op, third.op)).toMatchObject({ added: ['bank.example'] });
    expect(coalesceOps(second.op, third.op)).not.toHaveProperty('removed');
  });

  it('joining with a list of its own: the synced setup’s sites and this computer’s, both', () => {
    const state = seedState({ now: 1000, newId: ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
    db.write(opsForState(apply(state, set(['here.example', 'www.both.example']), ctx).state));
    db.sync.setMeta({ on: true, joining: true, folder: '/sync', generation: 1, name: 'Desk' });
    db.atomically(() => db.sync.merge([never('there.example', false, [2000, 0, OTHER]), older(['there.example', 'both.example'], [2000, 1, OTHER])], Date.now()));
    const changes = db.atomically(() => db.sync.addLocal('synced-setup'));
    expect([...(db.sync.planFor(changes).settings?.assistant?.neverSites ?? [])].sort()).toEqual(['both.example', 'here.example', 'there.example']);
  });

  it('changed while a join waits: what was put on and taken off in it is stamped as that', () => {
    let state = drive(setUp(), [set(['bank.example', 'mail.example'])]);
    db.sync.setMeta({ joining: true, compactedAt: Date.now() - 1000 });
    state = drive(state, [set(['mail.example', 'work.example'])]);
    expect(copyOf('work.example')).toEqual([]);
    db.atomically(() => db.sync.stampJoinWindow('all', Date.now()));
    expect(copyOf('work.example').at(-1)!.set['deleted']).toBe(false);
    expect(copyOf('bank.example').at(-1)!.set['deleted']).toBe(true);
    expect(copyOf('mail.example').at(-1)!.set['deleted']).toBe(false);
    expect(sites(state)).toEqual(['mail.example', 'work.example']);
  });

  it('removing an ephemeral agent chord or its pinned node never tags a sync tombstone (took is false)', () => {
    const base = seedState({ now: 1000, newId: ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
    const withAgent: State = {
      ...base,
      chords: {
        ...base.chords,
        'agent-c1': {
          ...Object.values(base.chords)[0]!,
          id: 'agent-c1',
          name: 'Agent',
          agent: { name: 'Agent' },
        },
      },
      nodes: nodesFrom([
        ...nodeList(base),
        {
          id: 'agent-n1',
          kind: 'tab',
          chordId: 'agent-c1',
          parentId: null,
          section: 'pinned',
          rank: 'a0',
          url: 'https://example.com/',
          pinnedUrl: null,
          title: 'Agent tab',
          customTitle: null,
          favicon: null,
          muted: false,
          createdAt: 1000,
          lastActiveAt: 1000,
        },
      ]),
    };
    const ops = opsFromPatches([{ path: ['chords', 'agent-c1'] }, { path: ['nodes', 'pinned', 'agent-n1'] }], base, withAgent);
    expect(ops.find((op) => op.k === 'chord' && op.id === 'agent-c1')).toMatchObject({ k: 'chord', id: 'agent-c1', value: null, took: false });
    expect(ops.find((op) => op.k === 'node' && op.id === 'agent-n1')).toMatchObject({ k: 'node', id: 'agent-n1', value: null, took: false });
  });
});
