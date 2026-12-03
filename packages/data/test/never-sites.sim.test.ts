/**
 * The assistant's *Never read* list across computers with a new Chord and an older one (#736), from a seed. The updated ones are
 * real: a chord.db, the stamping hook, the merge, the apply, the reducer. An older one is a model of what 0.17.1 does, checked
 * against its own code: it has the list as one field, the newest wins, it keeps records it doesn't know and sends them on, and
 * writes the list alone. They read each other's logs late, a part at a time and in any order, with clocks that are off; they
 * relaunch, lose an apply, write a snapshot, join late with a list of their own (older ones too, and with the list changed while
 * the join waits), bring in a file, write a change a while after it was made, and older ones are updated.
 *
 * Beside them, what each computer had heard of: a site may be off the list only if, for every time someone put it on, somebody
 * who had heard of that took it off, or somebody on an updated one took it off later (the later change wins, as with every
 * synced setting). That's *a site is never read again without anyone asking for it*. Everything else a list can
 * do wrong (a site that stays though it was taken off) is the safe way, and only bounded: the updated computers all agree, and a
 * change made with every computer read up is what they all have. Once everyone has read everything, they stop writing, and an
 * older one has every site an updated one has: it has only the list to go by. They also stop while some files reach only some of
 * them, however long that lasts.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  apply,
  compareStamps,
  mergeParts,
  mergeRecord,
  NEVER_LIST,
  NEVER_MARK,
  neverKeys,
  neverSiteKey,
  nextStamp,
  planMerge,
  restoreState,
  seedState,
  seenStamp,
  settingsRecords,
  stampAbove,
  thingKey,
  thingRecords,
  type Command,
  type DataRecord,
  type Stamp,
  type State,
  type SyncThing,
} from '@chord/core';
import { ChordDatabase } from '../src/db';
import { opsForState, opsFromPatches, type WriteOp } from '../src';

const THEME = { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' as const };
/** Sites as people write them: one host more ways than one, what isn't a host, an address with a name in it, a long one. */
const SITES: readonly (readonly string[])[] = [
  ['bank.example', 'https://www.Bank.example/', 'BANK.EXAMPLE.'],
  ['mail.example', 'http://mail.example:8080/inbox'],
  ['*.work.example'],
  ['a.example, b.example'],
  ['my bank'],
  ["o'bank.example"],
  ['http://[::1]/'],
  ['https://me:x@one.example/'],
  ['https://me:y@two.example/'],
  [`${'long-'.repeat(12)}.${'name-'.repeat(8)}.example`],
];

class Rng {
  constructor(private state: number) {}
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(n: number): number {
    return Math.floor(this.next() * n);
  }
  pick<T>(list: readonly T[]): T {
    return list[this.int(list.length)]!;
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
}

/** Someone put a site on a list or took it off, at a stamp, having heard of what's in `after`. */
interface Change {
  site: string;
  by: string;
  at: Stamp;
  on: boolean;
  /** On an updated computer: its taking off counts by its time too. An older Chord's never does by itself. */
  updated: boolean;
  after: ReadonlySet<Change>;
  /** An older Chord's: when an updated computer first read a list that says it, by that one's own clock. */
  readAt?: number;
}
interface Entry {
  records: DataRecord[];
}

let clock = 0;
let dir = '';
let made = 0;
const open: ChordDatabase[] = [];

abstract class Computer {
  log: Entry[] = [];
  /** How far it has read each other one's log. */
  readonly read = new Map<string, number>();
  readonly heard = new Set<Change>();
  constructor(
    readonly name: string,
    readonly device: string,
    /** How far its clock is off. */
    readonly off: number,
  ) {}
  abstract readonly updated: boolean;
  abstract list(): string[];
  abstract change(list: string[]): void;
  abstract take(records: DataRecord[], applied: boolean): void;
  abstract snapshot(): DataRecord[];
  /** When its last change to a site was made, as it stamped it. */
  abstract stampOf(site: string): Stamp;
  wall(): number {
    return clock + this.off;
  }
  sites(): string[] {
    return [...neverKeys(this.list()).keys()].sort();
  }
  write(records: DataRecord[]): void {
    if (records.length > 0) this.log.push({ records: structuredClone(records) });
  }
}

/** Chord 0.17.1, as far as the list goes. */
class Older extends Computer {
  readonly updated = false;
  readonly things = new Map<string, SyncThing>();
  stamp: Stamp | null = null;
  private now: string[] = [];
  list(): string[] {
    return this.now;
  }
  change(list: string[]): void {
    this.stamp = nextStamp(this.stamp, this.wall(), this.device);
    const had = this.things.get(thingKey('settings', 'settings'))?.fields[NEVER_LIST];
    const at = had && compareStamps(this.stamp, had.at) <= 0 ? stampAbove(had.at, this.device) : this.stamp;
    const record: DataRecord = { type: 'settings', id: 'settings', at, set: { [NEVER_LIST]: list } };
    this.merge(record);
    this.now = list;
    this.write([record]);
  }
  private merge(r: DataRecord): boolean {
    const key = thingKey(r.type, r.id);
    const merged = mergeRecord(this.things.get(key), r);
    this.things.set(key, merged.thing);
    return merged.changed.includes(NEVER_LIST);
  }
  take(records: DataRecord[]): void {
    for (const r of records) {
      const changed = this.merge(r);
      if (r.at) this.stamp = seenStamp(this.stamp, r.at, this.wall(), this.device);
      if (changed) this.now = this.things.get(thingKey('settings', 'settings'))!.fields[NEVER_LIST]!.v as string[];
    }
  }
  stampOf(): Stamp {
    return this.things.get(thingKey('settings', 'settings'))!.fields[NEVER_LIST]!.at;
  }
  /** Joining, having read what's there, with a list of its own, changed last at `ms`: it writes the copy it has then. Whether its own list is the one in it. */
  join(list: string[], ms: number): boolean {
    const record: DataRecord = { type: 'settings', id: 'settings', at: [ms, 0, this.device], set: { [NEVER_LIST]: list } };
    if (list.length > 0) this.merge(record);
    const field = this.things.get(thingKey('settings', 'settings'))?.fields[NEVER_LIST];
    this.now = (field?.v as string[] | undefined) ?? [];
    this.write(this.snapshot());
    return list.length > 0 && field !== undefined && compareStamps(field.at, record.at!) === 0;
  }
  snapshot(): DataRecord[] {
    return [...this.things.values()].flatMap((t) => thingRecords(t));
  }
}

class Updated extends Computer {
  readonly updated = true;
  state: State;
  db: ChordDatabase;
  /** How far it had read each other one's log while it was an older one. */
  readonly readAsOlder = new Map<string, number>();
  private n = 0;
  private readonly ctx = { now: 5000, newId: () => `${this.name}-${++this.n}` };
  constructor(
    name: string,
    device: string,
    off: number,
    private readonly file: string,
  ) {
    super(name, device, off);
    this.db = new ChordDatabase(file, 'linux');
    open.push(this.db);
    this.state = seedState({ now: 1000, newId: this.ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
    this.at(() => this.db.write(opsForState(this.state)));
    this.sql((raw) => raw.prepare(`INSERT INTO meta (key, value) VALUES ('device', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(device));
  }
  /** With its database closed for a moment. */
  private sql(work: (raw: DatabaseSync) => void): void {
    this.db.close();
    const raw = new DatabaseSync(this.file);
    work(raw);
    raw.close();
    open.splice(open.indexOf(this.db), 1);
    this.db = new ChordDatabase(this.file, 'linux');
    open.push(this.db);
  }
  /** As its own clock says. */
  private at<T>(work: () => T): T {
    vi.setSystemTime(this.wall());
    return work();
  }
  list(): string[] {
    return [...this.state.settings.assistant.neverSites];
  }
  /** How long after it's made a change of yours is written (main waits a little, and a full disk puts it off), in ms. */
  late = 0;
  private drive(command: Command, sync = false): void {
    const before = this.state;
    const result = apply(before, command, this.ctx);
    this.state = result.state;
    const made = this.wall();
    const ops = opsFromPatches(result.patches, result.state, before).map((op): WriteOp => (sync ? { ...op, origin: 'sync' } : { ...op, at: made }));
    if (!sync) clock += this.late;
    if (ops.length > 0) this.at(() => this.db.write(ops));
  }
  change(list: string[]): void {
    this.drive({ t: 'settings.set', settings: { assistant: { neverSites: list } } });
    if (!this.db.sync.meta.joining) this.send();
  }
  /** A file brought in, with settings from it: planned, and applied, as an import is. */
  bringIn(list: string[]): void {
    const plan = planMerge({
      local: settingsRecords([{ key: 'assistant', value: this.state.settings.assistant, updatedAt: this.wall() }], this.device, 'linux'),
      file: [{ type: 'settings', id: 'settings', at: [1, 0, 'ffffffffffffffff'], set: { [NEVER_LIST]: list } }],
      choices: { settings: true, effects: false, openTabs: false, history: false, assistant: false },
      platform: 'linux',
      now: this.wall(),
      newId: this.ctx.newId,
    } as never);
    for (const part of mergeParts(plan)) this.drive({ t: 'data.merge', importId: `${this.name}-${++this.n}`, ...part });
    this.send();
  }
  /** What waits goes to the log. */
  send(): void {
    const { records } = this.db.sync.outbox(100_000);
    (this.db.sync as unknown as { sql(text: string): { run(): void } }).sql('DELETE FROM sync_outbox').run();
    this.write(records);
  }
  turnOn(mode: 'all' | 'synced-setup'): void {
    this.at(() => {
      const here = this.db.sync.localThings();
      this.db.atomically(() => this.db.sync.addLocal(mode, here));
      this.db.atomically(() => {
        this.db.sync.stampJoinWindow(mode, Date.now());
        this.db.sync.setMeta({ joining: false });
      });
    });
    (this.db.sync as unknown as { sql(text: string): { run(): void } }).sql('DELETE FROM sync_outbox').run();
    this.write(this.db.sync.snapshot());
    this.reconcile(this.db.sync.everythingPages());
  }
  take(records: DataRecord[], applied: boolean): void {
    const { changes } = this.at(() => this.db.atomically(() => this.db.sync.merge(records, Date.now())));
    if (applied) this.applied(changes);
    this.send();
  }
  private applied(changes: Map<string, Set<string>>): void {
    const plan = this.at(() => this.db.sync.planFor(changes));
    if (plan.settings) this.drive({ t: 'sync.apply', settings: plan.settings }, true);
  }
  private reconcile(pages: Iterable<Map<string, Set<string>>>): number {
    let found = 0;
    for (const page of [...pages]) {
      const ours = new Map([...page].filter(([key]) => key.startsWith('settings') || key.startsWith('never-read')));
      found += ours.size;
      if (ours.size > 0) this.applied(ours);
    }
    return found;
  }
  relaunch(): void {
    this.state = restoreState(this.db.load(), { now: 5000, newId: this.ctx.newId, theme: THEME, homeUrl: 'https://home.test/' });
    this.settle();
  }
  /** The launch check, then whatever the copy has that this computer hasn't. How much that was. */
  settle(): number {
    this.at(() => {
      const repairs = this.db.sync.driftRepairs();
      while (!this.db.atomically(() => repairs.next()).done);
    });
    this.at(() => this.db.atomically(() => this.db.sync.nameNeverSites()));
    const found = this.reconcile(this.db.sync.unappliedPages());
    this.send();
    return found;
  }
  stampOf(site: string): Stamp {
    return this.db.sync.snapshot().findLast((r) => r.type === 'never-read' && r.id === site && 'deleted' in r.set)?.at ?? [0, 0, this.device];
  }
  snapshot(): DataRecord[] {
    return this.db.sync.snapshot();
  }
  /** The profile of an older Chord, as this one finds it. */
  static from(old: Older, file: string): Updated {
    const c = new Updated(old.name, old.device, old.off, file);
    c.drive({ t: 'settings.set', settings: { assistant: { neverSites: old.list() } } });
    c.db.sync.setMeta({ on: true, folder: '/sync', generation: 1, name: old.name });
    c.sql((raw) => {
      raw.prepare('DELETE FROM sync_record').run();
      raw.prepare('DELETE FROM sync_outbox').run();
      // The time its list was made, and that it was the person's own: as the older one wrote its row.
      const put = raw.prepare('INSERT INTO sync_record (type, id, fields, stamps, local) VALUES (?, ?, ?, ?, ?)');
      for (const t of old.things.values()) {
        const of = (what: 'v' | 'at') => JSON.stringify(Object.fromEntries(Object.entries(t.fields).map(([name, field]) => [name, field[what]])));
        put.run(t.type, t.id, of('v'), of('at'), t.type === 'settings' ? JSON.stringify({ [NEVER_LIST]: old.list() }) : null);
      }
      if (old.stamp) raw.prepare(`INSERT INTO meta (key, value) VALUES ('sync.clock', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify(old.stamp));
    });
    c.db.sync.setMeta({ projection: 2 });
    c.log = old.log;
    for (const [device, n] of old.read) {
      c.read.set(device, n);
      c.readAsOlder.set(device, n);
    }
    for (const e of old.heard) c.heard.add(e);
    return c;
  }
}

const device = (n: number) => (n + 10).toString(16).padStart(16, '0');

function run(seed: number, steps = 60): { problems: string[]; trace: string[]; stats: Record<string, number> } {
  const rng = new Rng(seed);
  const trace: string[] = [];
  const problems: string[] = [];
  const stats: Record<string, number> = {};
  const count = (what: string) => (stats[what] = (stats[what] ?? 0) + 1);
  const changes: Change[] = [];
  /** What someone did to a site, noted as it's done. */
  const note = (c: Computer, site: string, on: boolean, at: Stamp, after: ReadonlySet<Change> = c.heard) => {
    const change: Change = { site, by: c.name, at, on, updated: c.updated, after: new Set(after) };
    changes.push(change);
    c.heard.add(change);
    return change;
  };
  /**
   * Taken off by somebody who had heard of its being put on; or later on an updated computer, which whoever put it on hadn't heard
   * of. And one thing nobody can tell: an updated one with a clock that's ahead took it off, an older one put it on again after
   * that, and no updated one read its list before that time had come. By then it's as if it had been taken off since.
   */
  const offSince = (e: Change) =>
    changes.some((r) => !r.on && r.site === e.site && (r.after.has(e) || (r.updated && compareStamps(r.at, e.at) > 0 && (!e.after.has(r) || (!e.updated && (e.readAt ?? Number.POSITIVE_INFINITY) >= r.at[0])))));
  const computers: Computer[] = [];
  const file = () => join(dir, `${seed}-${++made}.db`);
  clock = 1_800_000_000_000;
  const skew = () => (rng.chance(0.25) ? (rng.int(2) ? 1 : -1) * rng.int(3 * 3_600_000) : rng.int(2000) - 1000);
  const say = (line: string) => trace.push(line);

  /** What a computer hears of as it reads a record: the change it's of, by its stamp; from an older one's list, what that one had put on and taken off by then. */
  const hear = (c: Computer, r: DataRecord) => {
    const at = r.at;
    if (!at) return;
    if (r.type === 'never-read') {
      for (const x of changes) if (x.site === r.id && compareStamps(x.at, at) === 0) c.heard.add(x);
    } else if (NEVER_LIST in r.set && !(NEVER_MARK in r.set)) {
      const named = neverKeys(r.set[NEVER_LIST]);
      for (const x of changes) if (!x.updated && x.at[2] === at[2] && compareStamps(x.at, at) <= 0 && x.on === named.has(x.site)) {
        c.heard.add(x);
        if (c.updated) x.readAt = Math.min(x.readAt ?? Number.POSITIVE_INFINITY, c.wall());
      }
    }
  };
  const put = (c: Computer, entry: string) => {
    const site = neverSiteKey(entry);
    const list = c.list();
    if (list.includes(entry)) return false;
    const anew = !neverKeys(list).has(site);
    if (!anew) {
      c.change([...list, entry]);
      return true;
    }
    count('put on');
    c.change([...list, entry]);
    const e = note(c, site, true, c.stampOf(site));
    say(`${c.name} puts on ${entry} at ${JSON.stringify(e.at)}`);
    return true;
  };
  const takeOff = (c: Computer, entry: string) => {
    const site = neverSiteKey(entry);
    const list = c.list().filter((s) => s !== entry);
    c.change(list);
    // The last way the site is written: it's off now.
    if (neverKeys(list).has(site)) return;
    const r = note(c, site, false, c.stampOf(site));
    say(`${c.name} takes off ${entry} at ${JSON.stringify(r.at)}`);
    count('taken off');
  };
  /** Sites the copy of an updated one has a record of that its list doesn't show: taken off, or read and not applied. */
  const unseen = (c: Updated) => [...new Set(c.snapshot().flatMap((r) => (r.type === 'never-read' ? [r.id] : [])))].filter((site) => !c.sites().includes(site));
  const entryFor = (site: string) => rng.pick(SITES.find((ways) => ways.some((e) => neverSiteKey(e) === site)) ?? [site]);
  const readFrom = (c: Computer, from: Computer, most: number, applied: boolean) => {
    const at = c.read.get(from.device) ?? 0;
    const entries = from.log.slice(at, at + most);
    if (entries.length === 0) return false;
    c.read.set(from.device, at + entries.length);
    for (const e of entries) for (const r of e.records) hear(c, r);
    say(`${c.name} reads ${entries.length} of ${from.name}${applied ? '' : ', not applied'}: ${JSON.stringify(entries.flatMap((e) => e.records.filter((r) => r.type === 'never-read' || NEVER_LIST in r.set).map((r) => [r.type === 'never-read' ? r.id : 'list', r.at, r.type === 'never-read' ? r.set['deleted'] : r.set[NEVER_LIST], NEVER_MARK in r.set ? 'm' : ''])))}`);
    c.take(
      entries.flatMap((e) => structuredClone(e.records)),
      applied,
    );
    return true;
  };
  const join_ = (updated: boolean) => {
    const n = computers.length;
    const name = `${updated ? 'new' : 'old'}${n}`;
    const others = [...computers];
    if (!updated) {
      const c = new Older(name, device(n), skew());
      for (const o of others) while (readFrom(c, o, 50, true));
      // A list of its own, from before. If another is newer, 0.17.1 never says it: nobody else can know of those.
      const list = rng.chance(0.5) ? [...new Set([rng.pick(rng.pick(SITES)), rng.pick(rng.pick(SITES))])] : [];
      const at = c.wall() - rng.int(3_600_000);
      const said = c.join(list, rng.chance(0.5) ? at : 0);
      // Put on before it had heard of anything.
      if (said) for (const site of neverKeys(list).keys()) note(c, site, true, c.stampOf(), new Set());
      computers.push(c);
      say(`${name} joined, with ${JSON.stringify(list)}${said ? '' : ', which nobody reads'}`);
      count(list.length > 0 ? 'older joined with a list' : 'joined');
      return c;
    }
    const c = new Updated(name, device(n), skew(), file());
    // A list of its own, from before it joined.
    for (let i = rng.int(3); i > 0; i--) {
      const entry = rng.pick(rng.pick(SITES));
      if (c.list().includes(entry)) continue;
      if (!neverKeys(c.list()).has(neverSiteKey(entry))) note(c, neverSiteKey(entry), true, [c.wall(), 0, c.device]);
      c.change([...c.list(), entry]);
    }
    c.log = [];
    const all = rng.chance(0.5);
    computers.push(c);
    // It reads what there is first, as a join does, and waits for an answer: the list can be changed meanwhile.
    clock += 1000;
    c.db.sync.setMeta({ on: true, joining: true, folder: '/sync', generation: 1, name, compactedAt: c.wall() });
    const window: [site: string, on: boolean][] = [];
    const during = () => {
      if (!rng.chance(0.5)) return;
      clock += 1 + rng.int(60_000);
      const list = c.list();
      if (list.length > 0 && rng.chance(0.4)) {
        const entry = rng.pick(list);
        const rest = list.filter((s) => s !== entry);
        c.change(rest);
        if (!neverKeys(rest).has(neverSiteKey(entry))) window.push([neverSiteKey(entry), false]);
      } else {
        const known = unseen(c);
        const entry = known.length > 0 && rng.chance(0.6) ? entryFor(rng.pick(known)) : rng.pick(rng.pick(SITES));
        if (list.includes(entry)) return;
        c.change([...list, entry]);
        if (!neverKeys(list).has(neverSiteKey(entry))) window.push([neverSiteKey(entry), true]);
      }
      count('changed as it joined');
    };
    during();
    for (const o of others) while (readFrom(c, o, 50, false));
    during();
    c.turnOn(all ? 'all' : 'synced-setup');
    // As it's stamped: what it was last, for each.
    for (const [site, on] of new Map(window)) note(c, site, on, c.stampOf(site));
    say(`${name} joined, ${all ? 'all' : 'synced-setup'}, with ${JSON.stringify(c.list())}`);
    return c;
  };
  /**
   * Hours in which nobody changes anything, and some computers' files don't reach some others: everyone reads what does, and looks,
   * over and over. They may put each other right, and then they stop: whatever one has read, it has said.
   */
  const idle = () => {
    const before = computers.reduce((n, c) => n + c.log.reduce((m, e) => m + e.records.length, 0), 0);
    const reaches = new Map(computers.flatMap((c) => computers.filter((o) => o !== c).map((o) => [`${c.name} ${o.name}`, rng.chance(0.6)] as const)));
    let last = before;
    for (let round = 0; round < 12; round++) {
      clock += 600_000;
      for (const c of computers) {
        for (const o of computers) if (o !== c && reaches.get(`${c.name} ${o.name}`)) while (readFrom(c, o, 50, true));
        if (c instanceof Updated) c.settle();
      }
      const now = computers.reduce((n, c) => n + c.log.reduce((m, e) => m + e.records.length, 0), 0);
      if (now === last) return;
      last = now;
    }
    problems.push(`never idle: ${last - before} records in two hours in which nobody changed anything, with ${[...reaches].filter(([, r]) => !r).map(([pair]) => pair).join(', ') || 'everyone reading everyone'}`);
  };
  const quiet = () => {
    for (let round = 0; ; round++) {
      let moved = false;
      for (const c of computers) for (const o of computers) if (o !== c) while (readFrom(c, o, 50, true)) moved = true;
      // Every updated one looks at once, before it has read what the others then write.
      const written = () => computers.reduce((n, c) => n + c.log.length, 0);
      const before = written();
      for (const c of computers) if (c instanceof Updated) c.settle();
      if (!moved && written() === before) break;
      if (round > 30) {
        problems.push('never quiet: the computers keep writing to each other');
        break;
      }
    }
    const updated = computers.filter((c): c is Updated => c instanceof Updated);
    for (const c of updated) {
      const again = c.settle();
      if (again > 0) problems.push(`${c.name}: ${again} things differ from its copy and are applied again at each look`);
      const typed = c.snapshot().filter((r) => r.type === 'never-read' && r.set['entry'] && c.snapshot().some((x) => x.type === 'never-read' && x.id === r.id && x.set['deleted'] === true));
      if (typed.length > 0) problems.push(`${c.name} keeps what was typed for ${typed[0]!.id}, which is off`);
      const bare = c.db.sync.outboxSize();
      if (bare > 0) problems.push(`${c.name}: writes with nothing changed`);
    }
    for (const c of computers) if (updated[0] && !c.updated && JSON.stringify(c.sites()) !== JSON.stringify(updated[0].sites())) problems.push(`${c.name}, an older one, has ${JSON.stringify(c.sites())}, and ${updated[0].name} ${JSON.stringify(updated[0].sites())}`);
    for (const c of updated.slice(1)) if (JSON.stringify(c.sites()) !== JSON.stringify(updated[0]!.sites())) problems.push(`${updated[0]!.name} has ${JSON.stringify(updated[0]!.sites())}, ${c.name} has ${JSON.stringify(c.sites())}`);
    for (const c of updated) for (const e of changes) if (e.on && !c.sites().includes(e.site) && !offSince(e)) problems.push(`${c.name} would read ${e.site}: ${e.by} put it on, at ${JSON.stringify(e.at)}, and nobody took it off since`);
  };

  join_(true);
  for (let i = 1 + rng.int(3); i > 0; i--) join_(rng.chance(0.5));
  for (let i = 0; i < steps && problems.length === 0; i++) {
    clock += rng.chance(0.1) ? rng.int(4 * 3_600_000) : rng.chance(0.1) ? 0 : rng.int(5000);
    const c = rng.pick(computers);
    const roll = rng.next();
    if (c instanceof Updated) c.late = rng.chance(0.3) ? rng.int(5000) : 0;
    if (roll < 0.03 && c.updated) {
      // A file brought in: several at once, as one change.
      const list = c.list();
      const more = [...neverKeys([1, 2, 3].map(() => rng.pick(rng.pick(SITES))))].filter(([site]) => !neverKeys(list).has(site));
      if (more.length === 0) continue;
      (c as Updated).bringIn(more.map(([, entry]) => entry));
      for (const [site] of more) note(c, site, true, c.stampOf(site));
      say(`${c.name} brings in ${JSON.stringify(more)}`);
      count('import');
    } else if (roll < 0.08 && c instanceof Updated) {
      // Put on just as something of it was read and isn't applied yet.
      const others = computers.filter((o) => o !== c);
      if (others.length > 0) readFrom(c, rng.pick(others), 1 + rng.int(4), false);
      const known = unseen(c);
      if (known.length > 0) put(c, entryFor(rng.pick(known)));
    } else if (roll < 0.22) put(c, rng.pick(rng.pick(SITES)));
    else if (roll < 0.36) {
      if (c.list().length > 0) takeOff(c, rng.pick(c.list()));
    } else if (roll < 0.8) {
      const others = computers.filter((o) => o !== c);
      if (others.length > 0) readFrom(c, rng.pick(others), 1 + rng.int(4), rng.chance(0.8));
    } else if (roll < 0.87) {
      if (c instanceof Updated) {
        say(`${c.name} relaunches`);
        c.relaunch();
        count('relaunch');
      }
    } else if (roll < 0.9) {
      // Its log starts again with what it has: what others haven't read of it, they read as that. Not while it has a list from
      // an older Chord (it may have been updated since) that no updated one has read: if a newer one overtook that, it's gone
      // for everyone, and nobody can put it right.
      const lists = c.log.flatMap((e, i) => (e.records.some((r) => NEVER_LIST in r.set && !(NEVER_MARK in r.set)) ? [i] : []));
      // (One that read it while it was an older one itself only took the newest list, as that does.)
      if (!lists.every((i) => computers.some((x) => x instanceof Updated && x !== c && (x.read.get(c.device) ?? 0) > i && (x.readAsOlder.get(c.device) ?? 0) <= i))) continue;
      say(`${c.name} writes a snapshot`);
      c.log = [{ records: structuredClone(c.snapshot()) }];
      for (const o of computers) {
        o.read.delete(c.device);
        if (o instanceof Updated) o.readAsOlder.delete(c.device);
      }
      count('snapshot');
    } else if (roll < 0.93) {
      if (c instanceof Older) {
        say(`${c.name} is updated`);
        computers[computers.indexOf(c)] = Updated.from(c, file());
        (computers.find((x) => x.device === c.device) as Updated).relaunch();
        count('updated');
      }
    } else if (roll < 0.96) {
      if (computers.length < 5) {
        join_(rng.chance(0.6));
        count('joined');
      }
    } else if (roll < 0.975) {
      say('idle, and not everyone reads everyone');
      idle();
      count('idle');
    } else {
      say('quiet');
      quiet();
      count('quiet');
      // With everyone read up, a change on an updated one is what every updated one has.
      const one = rng.pick(computers.filter((x) => x.updated));
      if (problems.length === 0 && one) {
        clock += 1000;
        // Written at once: one written late counts as of when it was made, as any synced change, and then a clock a moment ahead
        // can win over a taking off.
        if (one instanceof Updated) one.late = 0;
        if (one.list().length > 0 && rng.chance(0.6)) {
          const entry = rng.pick(one.list());
          const site = neverSiteKey(entry);
          for (const way of one.list().filter((s) => neverSiteKey(s) === site)) takeOff(one, way);
          quiet();
          for (const x of computers) if (x.sites().includes(site)) problems.push(`${one.name} took ${site} off, with everyone read up, and ${x.name} still has it`);
        } else {
          const entry = rng.pick(rng.pick(SITES));
          const anew = put(one, entry);
          quiet();
          for (const x of computers) if (anew && !x.sites().includes(neverSiteKey(entry))) problems.push(`${one.name} put ${entry} on, with everyone read up, and ${x.name} hasn't it`);
        }
      }
    }
  }
  if (problems.length === 0) quiet();
  return { problems, trace, stats };
}

describe('the Never read list across updated and older computers, from a seed', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    dir = mkdtempSync(join(tmpdir(), 'chord-never-sim-'));
  });
  afterEach(() => {
    vi.useRealTimers();
    for (const db of open.splice(0)) db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Seeds that each found a bug, with how many steps: a change to the simulation moves what they do, so each has a test of its own in sync.test.ts. */
  const FOUND: [seed: number, steps: number, what: string][] = [
    [19, 60, 'a site an older Chord put on again wasn’t, because a third computer’s list had it'],
    [79, 140, 'a site put on lost to its taking off by a clock that was ahead'],
    [10249, 140, 'the same, right after joining'],
    [11715, 140, 'a site an older Chord put on again was lost, read before its taking off'],
    [16, 100, 'what was typed for a site stayed after it was taken off'],
    [707, 140, 'a site an older Chord put on again stayed off, as a clock hours ahead had taken it off'],
  ];
  // NEVER_SEEDS=1-5000 NEVER_STEPS=140 for a long one; NEVER_TRACE=1 for what happened in those that fail.
  const seeds = process.env['NEVER_SEEDS'] ?? '1-30';
  const [first, last] = seeds.split('-').map(Number) as [number, number | undefined];
  it(`seeds ${seeds}: no site is read again that nobody took off, and the updated ones agree`, { timeout: 3_600_000 }, () => {
    const all: Record<string, number> = {};
    const bad: string[] = [];
    const steps = Number(process.env['NEVER_STEPS'] ?? 60);
    const runs: [number, number][] = [...(process.env['NEVER_SEEDS'] ? [] : FOUND.map(([seed, n]): [number, number] => [seed, n])), ...Array.from({ length: (last ?? first) - first + 1 }, (_, i): [number, number] => [first + i, steps])];
    for (const [seed, n] of runs) {
      const { problems, trace, stats } = run(seed, n);
      for (const db of open.splice(0)) db.close();
      for (const [what, n] of Object.entries(stats)) all[what] = (all[what] ?? 0) + n;
      if (problems.length > 0) bad.push(`seed ${seed}: ${problems.slice(0, 3).join('; ')}${process.env['NEVER_TRACE'] ? `\n${trace.join('\n')}` : ''}`);
    }
    expect(bad.slice(0, 10)).toEqual([]);
    // Every kind of thing happened.
    if (runs.length > 30) expect(Object.keys(all).sort()).toEqual(['changed as it joined', 'idle', 'import', 'joined', 'older joined with a list', 'put on', 'quiet', 'relaunch', 'snapshot', 'taken off', 'updated']);
  });
});
