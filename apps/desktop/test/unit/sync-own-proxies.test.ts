/**
 * #592: a chord's own proxy never syncs (it's this computer's network), but which chords have one does, by id, on each
 * computer's own device record (`ownProxies`). Another computer then says, in Settings → Privacy → Proxy, of a chord
 * with none there: *Work has its own proxy on Desk, not on this one.* (*on another computer* when that one has no name).
 * chord-data's controller over a real
 * chord.db; what main tells it, and what it says of the others.
 */
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deviceOf, ownProxiesOf, ownProxyChords, seedState, type DataRecord, type State } from '@chord/core';
import { ChordDatabase } from '@chord/data/db';
import { opsForState } from '@chord/data';
import { SyncController, type WorkerLike } from '../../src/data/sync';

class QuietWorker extends EventEmitter {
  postMessage(): void {}
  unref(): this {
    return this;
  }
  terminate(): Promise<number> {
    return Promise.resolve(0);
  }
}
const THEME = { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' as const };
const LAPTOP = '00000000000000ee';
const OLD = '00000000000000dd';
let n = 0;
const ctx = { now: 5000, newId: () => `id-${++n}` };

let dir: string;
let db: ChordDatabase;
let controller: SyncController;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'chord-own-proxies-'));
  db = new ChordDatabase(join(dir, 'chord.db'), 'linux');
  const state = seedState({ now: 1000, newId: ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
  db.write(opsForState(state));
  db.sync.setMeta({ on: true, folder: dir, generation: 1, name: 'Desk', own: { generation: 1, device: db.device(), segment: 1, size: 100, frames: 1 } });
  db.atomically(() => db.sync.addLocal('all'));
  db.sync.stampDevice({ name: 'Desk', os: 'Linux', app: '0.17.0', removed: false });
  controller = new SyncController(() => db, () => undefined, () => new QuietWorker() as unknown as WorkerLike);
});
afterEach(() => {
  controller.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Another computer's device record, as its log says. */
const device = (id: string, set: DataRecord['set'], at = Date.now()) => db.atomically(() => db.sync.merge([{ type: 'device', id, at: [at, 0, id], set }], Date.now()));
const mine = () => db.sync.devices().find((d) => d.id === db.device())!;

describe('which chords have their own proxy, on each computer’s device record (#592)', () => {
  it('this computer’s: stamped as main says it, again only when it changes; a chord’s own proxy turned off leaves the list', async () => {
    const before = db.sync.outboxSize();
    await controller.handle({ type: 'sync.ownProxies', chords: ['work', 'bank'] });
    expect(mine().ownProxies).toEqual(['bank', 'work']);
    const stamped = db.sync.outboxSize();
    expect(stamped).toBeGreaterThan(before);
    // The same again (another chord change): nothing new to send.
    await controller.handle({ type: 'sync.ownProxies', chords: ['work', 'bank'] });
    expect(db.sync.outboxSize()).toBe(stamped);
    // Work's own proxy turned off.
    await controller.handle({ type: 'sync.ownProxies', chords: ['bank'] });
    expect(mine().ownProxies).toEqual(['bank']);
    await controller.handle({ type: 'sync.ownProxies', chords: [] });
    expect(mine().ownProxies).toEqual([]);
  });

  it('with sync off: kept, not stamped (setting up or joining stamps it)', async () => {
    db.sync.setMeta({ on: false });
    await controller.handle({ type: 'sync.ownProxies', chords: ['work'] });
    expect(mine().ownProxies).toEqual([]);
  });

  it('the others’: a synced chord on another computer’s list is said, with that computer’s name; never a removed computer’s, this one’s own, an older Chord’s (no list), or an id sync doesn’t have here (#604 r1, S3)', async () => {
    const [chord] = db.sync.syncedChords();
    expect(chord).toBeDefined();
    device(LAPTOP, { name: 'Laptop', os: 'macOS', app: '0.17.0', removed: false, ownProxies: [chord, '0-not-here'] });
    device(OLD, { name: 'Old', os: 'Windows', app: '0.15.1', removed: false });
    await controller.handle({ type: 'sync.ownProxies', chords: [chord!] });
    expect(controller.status().proxiedElsewhere).toEqual([{ chordId: chord, on: ['Laptop'] }]);
    // Another computer with it too: both named.
    device('00000000000000cc', { name: 'Attic', os: 'Linux', app: '0.17.0', removed: false, ownProxies: [chord] });
    expect(controller.status().proxiedElsewhere).toEqual([{ chordId: chord, on: ['Attic', 'Laptop'] }]);
    // The laptop and the attic removed from sync: what they said is no longer about now.
    device(LAPTOP, { removed: true }, Date.now() + 1000);
    device('00000000000000cc', { removed: true }, Date.now() + 1000);
    expect(controller.status().proxiedElsewhere).toEqual([]);
    // An older Chord's record has no list: none.
    expect(db.sync.devices().find((d) => d.id === OLD)!.ownProxies).toEqual([]);
  });

  it('a computer with no name: the chord is still said, with no name (Settings says "another computer": #604 r2, N2)', async () => {
    const [chord] = db.sync.syncedChords();
    device(LAPTOP, { name: '  ', os: 'macOS', app: '0.17.0', removed: false, ownProxies: [chord] });
    expect(controller.status().proxiedElsewhere).toEqual([{ chordId: chord, on: [] }]);
  });

  it('no other computer in sync with a list: sync’s chords aren’t read for the status (#604 r2, N3)', async () => {
    device(OLD, { name: 'Old', os: 'Windows', app: '0.15.1', removed: false });
    const synced = vi.spyOn(db.sync, 'syncedChords');
    expect(controller.status().proxiedElsewhere).toEqual([]);
    expect(synced).not.toHaveBeenCalled();
    const [chord] = db.sync.syncedChords();
    synced.mockClear();
    device(LAPTOP, { name: 'Laptop', os: 'macOS', app: '0.17.0', removed: false, ownProxies: [chord] });
    expect(controller.status().proxiedElsewhere).toEqual([{ chordId: chord, on: ['Laptop'] }]);
    expect(synced).toHaveBeenCalled();
  });

  it('this computer with no device record yet (a new id, before setting up or joining makes one): told, it makes none (#604 r1, N5)', async () => {
    db.adoptDevice('00000000000000aa');
    const before = db.sync.outboxSize();
    await controller.handle({ type: 'sync.ownProxies', chords: ['work'] });
    expect(db.sync.devices().some((d) => d.id === '00000000000000aa')).toBe(false);
    expect(db.sync.outboxSize()).toBe(before);
  });
});

describe('the list as sync reads it', () => {
  it('ids only, each once, in order, capped; anything else, none', () => {
    const rows: [unknown, string[]][] = [
      [undefined, []],
      ['work', []],
      [{ work: true }, []],
      [['work', 'bank', 'work'], ['bank', 'work']],
      [['work', 7, null, 'not an id!', 'x'.repeat(65)], ['work']],
      [Array.from({ length: 600 }, (_, i) => `c${String(i).padStart(3, '0')}`), Array.from({ length: 500 }, (_, i) => `c${String(i).padStart(3, '0')}`)],
      // Far past the cap (twice): junk, never filtered (#604 r1, N6).
      [Array.from({ length: 1001 }, () => 'work'), []],
    ];
    for (const [v, want] of rows) expect(ownProxiesOf(v), JSON.stringify(v)?.slice(0, 40)).toEqual(want);
    expect(deviceOf({ type: 'device', id: LAPTOP, fields: { name: { v: 'Laptop', at: [1, 0, LAPTOP] } } })!.ownProxies).toEqual([]);
  });

  it('the chords main tells it: those with a proxy of their own, never a private window’s or an agent’s', () => {
    let state: State = seedState({ now: 1000, newId: ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
    const proxy = { mode: 'server' as const, server: { scheme: 'http' as const, host: '127.0.0.1', port: 8080, bypass: [] }, pac: null };
    const first = Object.keys(state.chords)[0]!;
    state = { ...state, chords: { ...state.chords, [first]: { ...state.chords[first]!, proxy }, priv: { ...state.chords[first]!, id: 'priv', private: true, proxy }, agent: { ...state.chords[first]!, id: 'agent', agent: { name: 'Codex' }, proxy }, plain: { ...state.chords[first]!, id: 'plain', proxy: undefined } } };
    expect(ownProxyChords(state)).toEqual([first]);
  });
});
