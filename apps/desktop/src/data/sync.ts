/**
 * Sync on chord-data's thread (docs/decisions/S15-your-data.md §7, §13): it
 * owns the sync tables (`@chord/data/sync`) and starts the worker thread that
 * does the folder work (sync-worker.ts) only while sync is on. It:
 *
 * - merges what the worker read, a slice of a few milliseconds at a time,
 *   each with its cursor, and answers each batch so the next comes after;
 * - pushes what changed to main as one `sync.apply` after each look at the
 *   folder (main only routes, and applies it as a store change);
 * - hands the worker what you changed about 3 seconds after the last change,
 *   and on quit, to append as one frame; compacts at most daily;
 * - says where sync stands, for Settings.
 *
 * The root key lives here in memory only: main reads it from safeStorage
 * after launch and hands it over, or you type the passphrase.
 */
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { applyIsEmpty, CLOCK_AHEAD_MS, emptyApply, localDeviceFields, newDeviceId, ownProxiesOf, SYNC_OFF, type DataRecord, type FolderInspection, type SyncApply, type SyncDevice, type SyncProblem, type SyncStatus } from '@chord/core';
import type { DataPush, SyncInfo, SyncReply, SyncRequest, WriteSeq } from '@chord/data';
import { errorPasses, type ChordDatabase } from '@chord/data/db';
import type { FromWorker, ToWorker } from './sync-worker-core';

/** Changes are written this long after the last one (S15 §6), so a burst of them is one frame. */
const WRITE_MS = 3000;
/**
 * Records merged per transaction, and changed things read back for main per
 * push: 2 to 4 ms each, with searches answered between them. A search can wait
 * behind one of these and a write of what main applied, so each is kept to a
 * few milliseconds (100 took up to 8).
 */
const SLICE = 25;
/**
 * Characters of things read and written per merged slice: a slice of tiny
 * changes to a thing of 2 MB is one rewrite of it, not a hundred, and a slice
 * stops once it has rewritten about this much.
 */
const SLICE_CHARS = 512 * 1024;
const PLAN_SLICE = 50;
/** Characters of this computer's things added to the copy per transaction while joining: icons and Effects are big. */
const ADD_CHARS = 128 * 1024;

/** Records in slices of at most `count`, and about `chars` of their values (a record past it goes alone). */
function* bySize(records: readonly DataRecord[], count: number, chars: number): Generator<DataRecord[]> {
  let slice: DataRecord[] = [];
  let size = 0;
  for (const record of records) {
    const cost = 100 + Object.values(record.set).reduce<number>((n, v) => n + (typeof v === 'string' ? v.length : v && typeof v === 'object' ? JSON.stringify(v).length : 8), 0);
    if (slice.length > 0 && (slice.length >= count || size + cost > chars)) {
      yield slice;
      slice = [];
      size = 0;
    }
    slice.push(record);
    size += cost;
  }
  if (slice.length > 0) yield slice;
}
/**
 * SQLite's checkpoints, which copy the write-ahead log into the database and
 * took 10–70 ms on this thread, run on the worker's thread instead while sync
 * merges and main writes what it applied, until this long after; and that
 * often meanwhile.
 */
const BUSY_MS = 5000;
const CHECKPOINT_MS = 500;
/** Compaction at most daily, once a computer's own segments pass twice a snapshot's size, or 500 frames (S15 §6). */
const COMPACT_MS = 86_400_000;
const COMPACT_FRAMES = 500;
/** Another computer's log went back to an older version: this one's snapshot (with all it read of it) goes again at most this often. */
const REPUBLISH_MS = 60_000;
/** An old generation's file goes this long after this computer moved past it. */
const RETIRE_MS = 30 * 86_400_000;
/** A write that failed is tried again after this long, doubling each time up to WRITE_RETRY_MAX. */
const WRITE_RETRY_MS = 30_000;
const WRITE_RETRY_MAX = 15 * 60_000;
/** New ids a day, at most: past that, another computer keeps writing as this one, and this one stops writing, saying so. */
const MAX_NEW_IDS = 3;
const DAY_MS = 86_400_000;
/** Passes a join waits for while there's more of the folder to look through. */
const JOIN_PASSES = 20;
/** Reading that failed (a merge, a pass's end) is tried again after this long, doubling up to READ_RETRY_MAX. */
const READ_RETRY_MS = 10_000;
const READ_RETRY_MAX = 10 * 60_000;
/** How long turning off waits for what's waiting to be written: past that it goes on, and the changes stay in the outbox. */
const OFF_WRITE_MS = 10_000;
/** As OFF_WRITE_MS, when turning off as Chord quits (a Turn off still in its Undo): quitting has one limit for everything (main/quit.ts). */
const QUIT_WRITE_MS = 1000;
/**
 * The folder operation under way in the worker (each begun and ended out loud,
 * `busy` and `idle`) has a deadline of its own: this long without progress on
 * it (its answer, a snapshot page asked for or sent, a step read or answered)
 * means a file call that never returned, a stalled network drive or cloud
 * folder. Nothing else moves it: not a watch firing, not another request. The
 * worker is let go, and another starts after STALL_RETRY_MS, doubling up to
 * STALL_RETRY_MAX; the doubling starts over only after HEALTHY_MS with no
 * timeout.
 */
const WORKER_MS = 60_000;
const STALL_RETRY_MS = 30_000;
const STALL_RETRY_MAX = 15 * 60_000;
const HEALTHY_MS = 10 * 60_000;
/**
 * Workers let go whose stuck call hasn't returned: each holds one of the
 * process's four file threads. At this many, no other is started, so two stay
 * free for the rest of Chord, until one returns.
 */
const MAX_STUCK = 2;
/** After a write that brings chords or folders (or makes room), what waited is looked for once this long after the last such write. */
const RECONCILE_SOON_MS = 2000;
/** And every so often while idle, skipping what it pushed as it still is. */
const IDLE_RECONCILE_MS = 10 * 60_000;

/** What starts sync's worker thread: a real one, or a stand-in in tests. */
export type WorkerLike = Pick<Worker, 'postMessage' | 'on' | 'unref' | 'terminate'>;

/** A worker's failure as Settings' steps say it: one about writing this computer's log is the folder's. */
const stepProblem = (problem: Extract<FromWorker, { t: 'failed' }>['problem']): NonNullable<SyncReply['problem']> =>
  problem === 'copied' || problem === 'gone' || problem === 'full' ? 'io' : problem;

type Ask = { kinds: ReadonlySet<FromWorker['t']>; for: ToWorker['t']; resolve(message: FromWorker): void };

export class SyncController {
  private worker: WorkerLike | null = null;
  private key: Uint8Array | null = null;
  private info: SyncInfo = { name: '', os: '', app: '' };
  /** #592: this computer's chords with a proxy of their own, as main last said (null: not yet), stamped on its device record. */
  private proxies: string[] | null = null;
  private readonly asks: Ask[] = [];
  private writeTimer: ReturnType<typeof setTimeout> | undefined;
  private writing: Promise<void> | null = null;
  /** What changed since main last heard, by thing, with its fields. */
  private changes = new Map<string, Set<string>>();
  /** When each computer last wrote to the folder, and the newest stamp read from each. */
  private readonly seen = new Map<string, number>();
  private readonly newest = new Map<string, number>();
  /** When each computer says it made its newest segment read (its own clock): what tells its clock is ahead. */
  private readonly wrote = new Map<string, number>();
  /** The folder holds more junk than sync remembers: computers not known yet aren't looked for. */
  private cluttered = false;
  /** Things a change made here couldn't win (a stamp at the very last there can be): named in Settings. */
  private readonly stuck = new Map<string, string>();
  /** Computers this one reads whose folders hold more junk than a pass looks through: named in Settings. */
  private readonly blocked = new Set<string>();
  /** Reading's own problem (a merge or a pass's end failed): it's tried again, later and later, and Settings says so. */
  private readProblem: 'unreadable' | null = null;
  private readRetryMs = 0;
  private readRetry: ReturnType<typeof setTimeout> | undefined;
  /** The worker went without being stopped (it crashed): it's started again with the next try. */
  private died = false;
  /** The folder operation under way in the worker, and its deadline (`unanswered`). */
  private op: { what: string; deadline: ReturnType<typeof setTimeout> } | null = null;
  /** Workers let go while a file call held them: each is stopped once that call returns (`returned`). */
  private readonly stuckWorkers = new Set<WorkerLike>();
  /** The folder stopped answering: the worker was let go, another starts later and later, and Settings says so until one answers. */
  private stalled = false;
  private stallMs = 0;
  private lastStall = 0;
  private stallRetry: ReturnType<typeof setTimeout> | undefined;
  private problem: SyncProblem | null = null;
  /** Writing's own problem (it couldn't write, or keeps finding another computer writing as this one): a look that finds the folder doesn't clear it. */
  private writeProblem: 'unwritable' | 'copies' | null = null;
  private retryMs = 0;
  /** Whether the last pass had more of the folder to look through. */
  private unfinished = false;
  private changedBy: string | null = null;
  private capped = 0;
  /** Frames of other computers' logs passed over (too big to read), this session. */
  private refused = 0;
  /** The last pass found more computers than sync reads. */
  private tooMany = false;
  /** Removed computers whose folders went: not looked at again. */
  private readonly pruned = new Set<string>();
  private passDone: (() => void) | null = null;
  /** The generation this computer is moving to by changing the passphrase, until it has: a look that finds it isn't a reason to pause. */
  private moving: number | null = null;
  /** Snapshots being written: their pages, read as the worker asks for each. */
  private readonly streams = new Map<number, Iterator<DataRecord[]>>();
  private nextStream = 1;
  /** Merges one batch at a time, in order. */
  private merging: Promise<void> = Promise.resolve();
  /** Whether `local` was checked against the rows this run (at the first reconcile; then with each idle one). */
  private driftChecked = false;
  /** Off with the merged copy kept: writes are waited for (what was refused, what a reconcile put back), to see if it can go. */
  private keptChasing = false;
  /** Setting up now (this run): a `settingUp` in chord.db that isn't is one a crash left. */
  private settingUp = false;
  /** A reconcile running, and whether another was asked for meanwhile (`true`: only idle ones; `false`: a full one). */
  private reconciling = false;
  private reconcileAgain: boolean | null = null;
  private reconcileTimer: ReturnType<typeof setTimeout> | undefined;
  private idleTimer: ReturnType<typeof setInterval> | undefined;
  /** This session, what a reconcile last pushed of each thing (its merged version and what chord.db had): an idle look skips it while both stay. */
  private readonly pushedAs = new Map<string, string>();
  /** Since when the worker has done its work without a timeout (null after one): the wait before another starts over only after HEALTHY_MS of it. */
  private healthySince: number | null = null;
  /** Whether a Chord window is in front: the worker watches the folder on Windows only then. */
  private front = true;
  /** The writes taken this run, counted (`tookWrite`): what a push read after (main puts off what has a change of yours taken since). */
  private readonly writes: WriteSeq = { run: randomUUID(), n: 0 };
  /** Checkpoints are small while sync is busy (BUSY_MS). */
  private busy: { db: ChordDatabase; timer: ReturnType<typeof setTimeout>; every: ReturnType<typeof setInterval> } | null = null;

  constructor(
    private readonly db: () => ChordDatabase | null,
    private readonly push: (message: DataPush) => void,
    private readonly makeWorker: () => WorkerLike = () => new Worker(join(import.meta.dirname, 'sync.js'), { name: 'Sync' }),
  ) {}

  /**
   * One more link in reading's chain (merges, a pass's end, pushes): whatever
   * it throws is caught, said in Settings, and reading tried again later, so
   * one failure never stops the links after it.
   */
  private chain(work: () => Promise<void>): void {
    this.merging = this.merging.then(work).catch((error: unknown) => {
      console.error('Sync couldn’t take in what it read:', error);
      this.readFailed();
    });
  }

  /** A step of sync's on chord-data's thread, timed by name (`SyncTimings.steps`): perf.spec.ts reads the slowest. */
  private step<T>(db: ChordDatabase, what: string, work: () => T): T {
    const started = performance.now();
    try {
      return work();
    } finally {
      db.sync.stepped(what, performance.now() - started);
    }
  }

  /**
   * Whatever comes from the worker or a timer runs through this: an error (a
   * database that's full or locked, say) never reaches chord-data's
   * last-resort handler, which would end the process. It's said in Settings,
   * and reading is tried again later.
   */
  private guard(work: () => void): void {
    try {
      work();
    } catch (error) {
      console.error('Sync couldn’t take in what the folder said:', error);
      try {
        this.readFailed();
      } catch (again) {
        console.error('Sync couldn’t say so:', again);
      }
    }
  }

  /** Reading failed: tried again later and later, and said in Settings. */
  private readFailed(): void {
    this.readProblem = 'unreadable';
    this.readRetryMs = Math.min(READ_RETRY_MAX, Math.max(READ_RETRY_MS, this.readRetryMs * 2));
    clearTimeout(this.readRetry);
    this.readRetry = setTimeout(() => {
      try {
        if (this.died && !this.worker) {
          this.died = false;
          this.startWorker();
        } else this.read();
      } catch (error) {
        console.error('Sync couldn’t start reading again:', error);
        this.readFailed();
        return;
      }
      void this.reconcile().catch(() => this.readFailed());
    }, this.readRetryMs);
    this.readRetry.unref?.();
    this.pushStatus();
  }

  private readOk(): void {
    if (this.readProblem === null) return;
    this.readProblem = null;
    this.readRetryMs = 0;
    clearTimeout(this.readRetry);
  }

  /**
   * Reconciling (S15 §13): what chord.db durably has against the merged copy
   * (`unappliedPages`), a page at a time, and whatever differs pushed to main
   * again, sliced like any push. After a launch, after main couldn't apply a
   * push, soon after a write that brought chords or folders or made room
   * (`reconcileSoon`), and every IDLE_RECONCILE_MS while idle. What this
   * computer always keeps otherwise is pushed again each time, and applies as
   * nothing; only the idle look skips a thing it pushed as it still is (the
   * merged version and what chord.db has, both unchanged), so it stays cheap.
   * One at a time: asked for while one runs, it runs again after.
   */
  async reconcile(opts: { idle?: boolean } = {}): Promise<void> {
    if (this.reconciling) {
      this.reconcileAgain = opts.idle === true && this.reconcileAgain !== false;
      return;
    }
    const db = this.db();
    // Off with the merged copy kept (turned off while writes were refused): only what chord.db lacks of it, put back.
    const kept = db?.sync.meta.kept === true && !db.sync.meta.on;
    if (!db || (!kept && (!db.sync.meta.on || db.sync.meta.joining))) return;
    this.reconciling = true;
    let found = 0;
    try {
      // First, at the first reconcile of a run and with each idle one: `local` checked against the rows, and mended (S15 §13).
      if (!kept && (opts.idle || !this.driftChecked)) {
        this.driftChecked = true;
        let mended = 0;
        const repairs = db.sync.driftRepairs();
        for (let step = this.step(db, 'drift', () => db.atomically(() => repairs.next())); !step.done; step = this.step(db, 'drift', () => db.atomically(() => repairs.next()))) {
          mended += step.value;
          await new Promise((resolve) => setImmediate(resolve));
        }
        if (mended > 0) {
          console.error(`Sync: ${mended} thing${mended === 1 ? '' : 's'} here differed from what sync kept of them; mended`);
          this.scheduleWrite(WRITE_MS);
        }
      }
      // The *Never read* list itself, for Chords that have only that (#736).
      if (!kept && this.step(db, 'nevers', () => db.atomically(() => db.sync.nameNeverSites()))) this.scheduleWrite(WRITE_MS);
      if (!opts.idle && !kept) this.pushedAs.clear();
      // Joined with *Use the synced setup*: any of this computer's chords that hasn't made way yet, asked for again,
      // after what's found unapplied below (the chord they make way into among it, its apply lost with theirs); none
      // left, and that's done. No synced chord left to make way into (all deleted since): they stay, and join the copy.
      const way = !kept && db.sync.meta.makingWay ? this.step(db, 'makingWay', () => db.sync.chordsMakingWay()) : null;
      if (way && way.to === null) {
        const { chordIds } = way;
        const adopted = this.step(db, 'adopt', () =>
          db.atomically(() => {
            const n = db.sync.adoptChords(chordIds);
            db.sync.setMeta({ makingWay: null });
            return n;
          }),
        );
        if (adopted > 0) this.scheduleWrite(WRITE_MS);
      } else if (!kept && db.sync.meta.makingWay && !way) db.sync.setMeta({ makingWay: null });
      let fresh = 0;
      const pages = db.sync.unappliedPages();
      for (let page = this.step(db, 'unapplied', () => pages.next()); !page.done; page = this.step(db, 'unapplied', () => pages.next())) {
        const differs = page.value;
        found += differs.size;
        const signatures = this.step(db, 'signed', () => db.sync.signatures(differs.keys()));
        for (const [key, names] of differs) {
          const signature = signatures.get(key);
          const same = signature !== undefined && this.pushedAs.get(key) === signature;
          if (opts.idle && same) continue;
          if (!same) fresh++;
          if (signature !== undefined) this.pushedAs.set(key, signature);
          this.changes.set(key, new Set([...(this.changes.get(key) ?? []), ...names]));
        }
        await new Promise((resolve) => setImmediate(resolve));
      }
      // Kept: chord.db has all of it now, so the copy goes, as turning off would have cleared it. Otherwise writes are
      // watched for while something new was pushed; what applies as nothing (kept otherwise here) waits for a launch.
      if (kept && found === 0 && db.sync.meta.kept && !db.sync.meta.on) this.step(db, 'forget', () => this.forgetKept(db));
      else if (kept) this.keptChasing = fresh > 0;
      if (this.changes.size > 0) this.chain(() => this.pushChanges());
      // Main takes pushes in order: these make way once what was pushed before is applied. The chord they make way
      // into not there even so (put off), they're asked for again at the next reconcile, soon after it's written.
      if (way?.to) {
        const { chordIds, to } = way;
        this.chain(async () => this.push({ push: 'sync.makeWay', chordIds, to }));
      }
    } finally {
      this.reconciling = false;
      const again = this.reconcileAgain;
      this.reconcileAgain = null;
      if (again !== null) void this.reconcile({ idle: again }).catch(() => this.readFailed());
    }
  }

  /** What waited for chords, folders or room, looked for once RECONCILE_SOON_MS after the last write that brought some: never once per part of a push. */
  private reconcileSoon(): void {
    clearTimeout(this.reconcileTimer);
    this.reconcileTimer = setTimeout(() => this.guard(() => void this.reconcile().catch(() => this.readFailed())), RECONCILE_SOON_MS);
    this.reconcileTimer.unref?.();
  }

  /* ---------- the worker ---------- */

  private ensureWorker(): WorkerLike {
    if (this.worker) return this.worker;
    const worker = this.makeWorker();
    // Only the worker of now is heard: what one stopped or let go said (an answer, a step) is never taken for this one's.
    // One let go says only when the call that held it returned.
    worker.on('message', (message: FromWorker) => {
      if (this.worker === worker) this.guard(() => this.heard(worker, message));
      else if (message.t === 'idle' && this.stuckWorkers.has(worker)) this.guard(() => this.returned(worker));
    });
    // Gone without being stopped (it crashed): whatever waited for it is answered, so nothing waits for ever; Settings
    // says so, and it's started again later.
    const died = (error?: unknown) =>
      this.guard(() => {
        if (this.stuckWorkers.has(worker)) return this.returned(worker);
        if (this.worker !== worker) return;
        console.error('Sync worker failed:', error ?? 'it exited');
        this.worker = null;
        this.died = true;
        this.endOp();
        for (const ask of this.asks.splice(0)) ask.resolve({ t: 'failed', problem: 'io', for: ask.for });
        this.readFailed();
      });
    worker.on('error', died);
    worker.on('exit', () => died());
    // It never keeps chord-data's process alive on its own.
    worker.unref();
    this.worker = worker;
    return worker;
  }

  /** A folder operation, and its answer (or its failure). The worker does them one at a time, so answers come in order. */
  private ask(message: ToWorker, kinds: FromWorker['t'][]): Promise<FromWorker> {
    return new Promise((resolve) => {
      this.asks.push({ kinds: new Set(kinds), for: message.t, resolve });
      this.ensureWorker().postMessage(message);
    });
  }

  /** The worker began a folder operation: its deadline starts. */
  private begin(what: string): void {
    this.endOp();
    const deadline = setTimeout(() => this.guard(() => this.unanswered()), WORKER_MS);
    deadline.unref?.();
    this.op = { what, deadline };
  }

  /** Progress on the operation under way (a page, a step, an answer to one): its deadline starts again. Nothing else moves it. */
  private progress(): void {
    if (this.op) this.begin(this.op.what);
  }

  /** The operation under way waits on chord-data (a step being merged): no deadline until it's answered (`progress`). */
  private pause(): void {
    if (this.op) clearTimeout(this.op.deadline);
  }

  /**
   * The operation under way ended. Once one that reached the folder (not one
   * that ended without touching it, a watch not wanted behind on Windows), was
   * asked for or a pass, ends with nothing more waiting, the folder answers again.
   */
  private endOp(reached = true): void {
    if (!this.op) return;
    clearTimeout(this.op.deadline);
    const what = this.op.what;
    this.op = null;
    if (!reached) return;
    this.healthySince ??= Date.now();
    if (this.stalled && this.worker && this.asks.length === 0 && what !== 'tidy') {
      this.stalled = false;
      this.pushStatus();
    }
  }

  /**
   * The operation under way made no progress for WORKER_MS: a file call that
   * never returned holds the worker's one-at-a-time chain. The worker is let
   * go: told to do nothing more in the folder once that call returns, and kept
   * until then (`returned`), since it holds one of the process's file threads
   * meanwhile. What waited for it is answered as failed (writing keeps the
   * outbox and tries again), a join waiting for a pass hears it ended, and
   * Settings says the folder isn't answering. Another worker starts later and
   * later; none while MAX_STUCK calls are stuck.
   */
  private unanswered(): void {
    const worker = this.worker;
    const op = this.op;
    if (!worker || !op) return;
    console.error(`Sync: the folder hasn’t answered (${op.what}) for a minute; its worker is let go`);
    this.op = null;
    this.quiet();
    this.worker = null;
    this.streams.clear();
    worker.postMessage({ t: 'abandon' } satisfies ToWorker);
    this.stuckWorkers.add(worker);
    for (const ask of this.asks.splice(0)) ask.resolve({ t: 'failed', problem: 'io', for: ask.for });
    const done = this.passDone;
    this.passDone = null;
    done?.();
    this.stalled = true;
    const now = Date.now();
    // The wait starts over only after HEALTHY_MS of work done since a worker last started well: never the waiting itself.
    if (this.healthySince !== null && now - this.healthySince > HEALTHY_MS) this.stallMs = 0;
    this.healthySince = null;
    this.lastStall = now;
    this.stallMs = Math.min(STALL_RETRY_MAX, Math.max(STALL_RETRY_MS, this.stallMs * 2));
    this.restartLater(this.stallMs);
    this.pushStatus();
  }

  /** Another worker, after `ms`: unless MAX_STUCK calls are stuck, when none is risked until one returns. */
  private restartLater(ms: number): void {
    clearTimeout(this.stallRetry);
    this.stallRetry = undefined;
    if (this.stuckWorkers.size >= MAX_STUCK) return;
    this.stallRetry = setTimeout(
      () =>
        this.guard(() => {
          this.stallRetry = undefined;
          this.startWorker();
        }),
      ms,
    );
    this.stallRetry.unref?.();
  }

  /** A worker let go whose stuck call returned (or that ended): stopped, its file thread free; one held back for it starts now. */
  private returned(worker: WorkerLike): void {
    this.stuckWorkers.delete(worker);
    void worker.terminate();
    if (this.stalled && !this.worker && this.stallRetry === undefined) this.restartLater(0);
  }

  private heard(from: WorkerLike, message: FromWorker): void {
    switch (message.t) {
      case 'busy':
        this.begin(message.op);
        return;
      case 'idle':
        this.endOp(message.reached !== false);
        return;
      case 'pull':
        this.progress();
        break;
      case 'records':
        // The worker waits on chord-data's merge now, not the folder: its deadline waits too, until the step is answered.
        this.pause();
        break;
      default:
        break;
    }
    this.hear(from, message);
  }

  private hear(from: WorkerLike, message: FromWorker): void {
    const ask = this.asks[0];
    if (ask && (ask.kinds.has(message.t) || (message.t === 'failed' && message.for === ask.for))) {
      this.asks.shift();
      ask.resolve(message);
      return;
    }
    switch (message.t) {
      case 'pull':
        this.page(message.stream);
        return;
      case 'pruned':
        this.pruned.add(message.device);
        return;
      case 'records':
        this.chain(() => this.merge(from, message));
        return;
      case 'appending': {
        // Kept until the write is answered (its length and hash, never its bytes): a worker that starts after this one, or after
        // a relaunch, settles it.
        const { expect, at, length, hash } = message.appending;
        this.db()?.sync.setMeta({ appending: { expect, at, length, hash } });
        return;
      }
      case 'settled':
        // A write of its own that landed though it went unanswered: its segment as it is now, kept before the next one's marker.
        this.db()?.sync.setMeta({ own: message.own, appending: null });
        return;
      case 'own-changed': {
        // This computer's segment isn't as it left it (another copy of the profile wrote to it): a new id, before it writes.
        const db = this.db();
        if (db?.sync.meta.on && !db.sync.meta.rebind) db.sync.setMeta({ rebind: true });
        this.scheduleWrite(0);
        return;
      }
      case 'newer':
        this.problem = 'newer';
        return;
      case 'pass-done':
        this.chain(() => this.passed(message));
        return;
      case 'changed':
        this.read();
        return;
      case 'failed':
        if (message.for === 'read') console.error('Sync: the folder couldn’t be read');
        return;
      default:
        return;
    }
  }

  /** A snapshot's next page, for the worker; `lost` once there's no such snapshot (it stopped), so nothing partial is put in place. */
  private page(stream: number): void {
    const pages = this.streams.get(stream);
    let next: IteratorResult<DataRecord[]> | null = null;
    const started = performance.now();
    try {
      next = pages ? pages.next() : null;
      if (pages) this.db()?.sync.timed('page', performance.now() - started);
    } catch (error) {
      console.error('Sync couldn’t read its snapshot:', error);
    }
    if (!next || next.done) this.streams.delete(stream);
    this.worker?.postMessage({ t: 'chunk', stream, records: next && !next.done ? next.value : [], done: !next || Boolean(next.done), ...(next ? {} : { lost: true }) } satisfies ToWorker);
    this.progress();
  }

  /**
   * A snapshot of the copy for the worker to write: its pages as it asks for
   * them, this computer's `device` record for its first frame, and the outbox
   * it covers (`mark`): changes stamped while it's written stay to follow it.
   */
  private snapshotOf(db: ChordDatabase, device: DataRecord[] = db.sync.deviceRecords()): { snapshot: { stream: number; device: DataRecord[] }; mark: number; reads: Record<string, string> } {
    const stream = this.nextStream++;
    // What it has read so far is in it: what's merged by now, it holds (its pages are read after).
    const reads = this.step(db, 'reads', () => db.sync.readPositions(db.sync.meta.generation));
    this.streams.set(stream, db.sync.snapshotPages());
    return { snapshot: { stream, device }, mark: db.sync.outboxMark(), reads };
  }

  /** A snapshot of the copy as this computer's newest segment (compaction, or its first): true once it's there; `copied` when another computer writes under this id. */
  private async snapshotNow(db: ChordDatabase): Promise<true | 'copied' | 'missing' | false> {
    const { snapshot, mark, reads } = this.snapshotOf(db);
    const reply = await this.ask({ t: 'snapshot', snapshot }, ['snapshotted']);
    this.streams.delete(snapshot.stream);
    if (reply.t !== 'snapshotted') return reply.t === 'failed' && (reply.problem === 'copied' || reply.problem === 'missing') ? reply.problem : false;
    db.atomically(() => db.sync.snapshotted(reply.own, Date.now(), mark, reads));
    return true;
  }

  private stopWorker(): void {
    clearTimeout(this.writeTimer);
    clearInterval(this.idleTimer);
    this.idleTimer = undefined;
    clearTimeout(this.reconcileTimer);
    clearTimeout(this.stallRetry);
    this.stallRetry = undefined;
    if (this.op) clearTimeout(this.op.deadline);
    this.op = null;
    this.died = false;
    this.stalled = false;
    this.stallMs = 0;
    this.streams.clear();
    // Checkpoints go back to chord-data's own connection.
    this.quiet();
    const worker = this.worker;
    this.worker = null;
    if (!worker) return;
    worker.postMessage({ t: 'stop' } satisfies ToWorker);
    void worker.terminate();
    for (const ask of this.asks.splice(0)) ask.resolve({ t: 'failed', problem: 'io', for: ask.for });
  }

  /** Reading and writing begin (again) with what chord-data remembers: the folder, the generation, this computer's segment, the cursors. */
  private startWorker(): void {
    const db = this.db();
    const meta = db?.sync.meta;
    if (!db || !meta?.on || meta.paused || !meta.folder || !this.key) return;
    this.ensureWorker().postMessage({
      t: 'start',
      folder: meta.folder,
      generation: meta.generation,
      device: db.device(),
      key: this.key,
      own: meta.own,
      cursors: db.sync.cursors(meta.generation),
      app: this.info.app,
      junk: db.sync.junk(),
      appending: meta.appending,
      pendingFile: this.pendingFile(db),
      front: this.front,
    } satisfies ToWorker);
    if (db.sync.outboxSize() > 0) this.scheduleWrite(0);
    if (this.idleTimer === undefined) {
      this.idleTimer = setInterval(
        () =>
          this.guard(() => {
            if (this.changes.size === 0) void this.reconcile({ idle: true }).catch(() => this.readFailed());
          }),
        IDLE_RECONCILE_MS,
      );
      this.idleTimer.unref?.();
    }
  }

  /** Look at the folder now (Chord came to the front, or the folder changed). */
  read(): void {
    if (!this.worker || !this.key || this.db()?.sync.meta.paused) return;
    this.worker.postMessage({ t: 'read' } satisfies ToWorker);
  }

  /* ---------- reading ---------- */

  /**
   * A step the worker read, merged a slice at a time; the cursor is saved in
   * the same transaction as the last slice. The worker moves its cursor on only
   * when this says the step is in (`ack` ok): a step that failed is read again
   * later, and Settings says so.
   */
  private async merge(from: WorkerLike, message: Extract<FromWorker, { t: 'records' }>): Promise<void> {
    const db = this.db();
    let ok = false;
    try {
      if (!db) return;
      if (message.records.length > 0) this.busyFor(db);
      this.refused += message.refused;
      const { generation } = db.sync.meta;
      const now = Date.now();
      for (let at = 0; at === 0 || at < message.records.length; ) {
        // Removed meanwhile (an earlier slice said so): nothing more is merged.
        if (!db.sync.meta.on) break;
        const slice = message.records.slice(at, at + SLICE);
        const started = performance.now();
        const result = db.atomically(() => {
          const merged = db.sync.merge(slice, now, SLICE_CHARS);
          if (at + Math.max(1, merged.consumed) >= message.records.length) db.sync.saveCursor(generation, message.device, message.segment, message.cursor);
          return merged;
        });
        at += Math.max(1, result.consumed);
        const last = at >= message.records.length;
        db.sync.timed('merge', performance.now() - started);
        for (const [key, names] of result.changes) {
          const had = this.changes.get(key) ?? new Set<string>();
          for (const name of names) had.add(name);
          this.changes.set(key, had);
        }
        this.capped += result.capped;
        for (const [device, ms] of result.newest) this.newest.set(device, Math.max(ms, this.newest.get(device) ?? 0));
        if (result.removed !== null && !db.sync.meta.joining) this.removedHere(result.removed);
        // A copy of this profile turned off as this computer: this one takes a new id, and goes on (S15 §6's copied id).
        else if (result.removedByCopy && !db.sync.meta.joining) {
          db.sync.setMeta({ rebind: true });
          this.scheduleWrite(0);
        }
        // A slice is a few milliseconds: the command bar's searches, and anything else waiting, go between them.
        if (!last) await new Promise((resolve) => setImmediate(resolve));
      }
      ok = true;
    } catch (error) {
      console.error('Sync couldn’t merge what it read:', error);
      this.readFailed();
    } finally {
      // Answered to the worker that read it, only if it's still the one: never to one started since, whose own step it could be taken for.
      if (this.worker === from) {
        from.postMessage({ t: 'ack', id: message.id, ok } satisfies ToWorker);
        // Answered: the operation's deadline counts from here, not from when the step came.
        this.progress();
      }
    }
  }

  /** A pass's end: whatever goes wrong here, a join waiting for it hears it ended. */
  private async passed(message: Extract<FromWorker, { t: 'pass-done' }>): Promise<void> {
    const done = this.passDone;
    this.passDone = null;
    try {
      await this.takePass(message);
    } finally {
      done?.();
    }
  }

  private async takePass(message: Extract<FromWorker, { t: 'pass-done' }>): Promise<void> {
    const db = this.db();
    if (!db) return;
    for (const [device, at] of Object.entries(message.seen)) this.seen.set(device, at);
    this.tooMany = message.tooMany;
    this.cluttered = message.cluttered;
    this.unfinished = message.unfinished;
    this.blocked.clear();
    for (const device of message.blocked) this.blocked.add(device);
    if (message.failed) this.readFailed();
    else this.readOk();
    if (message.junk) this.step(db, 'junk', () => db.sync.saveJunk(message.junk!));
    for (const [device, at] of Object.entries(message.wrote)) this.wrote.set(device, Math.max(at, this.wrote.get(device) ?? 0));
    // Another computer's log went back to an older version after this one read it (a sync app restoring a file): what
    // was past there may be gone from the folder, and this one has it. Its next write is a snapshot, so it's there again.
    if (message.rewound && message.rewound.length > 0 && !db.sync.meta.joining) {
      db.sync.setMeta({ republish: true });
      this.scheduleWrite(WRITE_MS);
    }
    const look = message.look;
    const was = this.problem;
    // A newer generation that's this computer's own (it's moving there, or a look from before it moved): no reason to pause.
    if (look.state === 'ok' || (look.state === 'changed' && (look.generation === this.moving || look.generation <= db.sync.meta.generation))) {
      if (this.problem !== 'newer') this.problem = null;
    } else if (look.state === 'changed') {
      this.problem = 'changed';
      // Named only when that computer said so in this generation's log, sealed, before it moved: never from the new
      // generation's file, which anyone who can write to the folder could put there. Otherwise no one is named.
      this.changedBy = db.sync.devices().find((d) => d.rekeyed === look.generation)?.name ?? null;
    } else this.problem = look.state;
    if (this.problem === 'conflict' || this.problem === 'changed' || this.problem === 'newer') this.stopWorker();
    if (!db.sync.meta.joining) {
      await this.pushChanges();
      this.step(db, 'prune', () => this.prune(db));
    }
    this.retire();
    // The folder is back (the sync app runs again): what waited in the outbox goes now.
    // A snapshot owed (a new id, a first segment, another's log gone back) too, though nothing waits in the outbox
    // (round 1 of #539, S3).
    const owed = db.sync.meta.rebind || !db.sync.meta.own || db.sync.meta.republish;
    if (was === 'missing' && this.problem === null && (db.sync.outboxSize() > 0 || owed)) this.scheduleWrite(0);
    this.pushStatus();
  }

  /**
   * What changed since main last heard, as `sync.apply` pushes: parents
   * before what they hold (chords, folders by depth, splits, tabs, the rest,
   * what went last), a slice at a time, each read back in a few milliseconds
   * with searches answered between them.
   */
  private async pushChanges(): Promise<void> {
    const db = this.db();
    if (!db || this.changes.size === 0) return;
    // A chord that went goes in one push with every node of it that went, so it takes them, kept for its Undo.
    const changes = this.changes;
    const slices = this.step(db, 'order', () => db.sync.pushSlices(changes, PLAN_SLICE));
    this.changes = new Map();
    for (const [at, slice] of slices.entries()) {
      const started = performance.now();
      // After how many writes it's read: main puts off what has a change of yours taken since (what's read is older).
      const read = { ...this.writes };
      const apply = db.sync.planFor(slice);
      db.sync.timed('plan', performance.now() - started);
      if (!applyIsEmpty(apply)) this.push({ push: 'sync.apply', apply, read });
      if (at < slices.length - 1) await new Promise((resolve) => setImmediate(resolve));
    }
    // Main writes what it applied back to chord-data meanwhile: checkpoints stay small a while longer.
    this.busyFor(db);
  }

  /**
   * While sync merges and main writes what it applied (until BUSY_MS after),
   * the worker thread runs chord.db's checkpoints, passive ones on a
   * connection of its own, every CHECKPOINT_MS, and chord-data's thread none.
   */
  private busyFor(db: ChordDatabase, start = false): void {
    // Setting up, before the folder's written: a worker for the checkpoints alone (the setup's own ask uses it after).
    const worker = this.worker ?? (start ? this.ensureWorker() : null);
    if (!worker) return;
    if (this.busy?.db !== db) {
      this.quiet();
      db.checkpointElsewhere(true);
      const every = setInterval(() => this.worker?.postMessage({ t: 'checkpoint', database: db.file } satisfies ToWorker), CHECKPOINT_MS);
      every.unref();
      this.busy = { db, timer: setTimeout(() => undefined, 0), every };
    }
    clearTimeout(this.busy!.timer);
    const timer = setTimeout(
      () =>
        this.guard(() => {
          if (this.busy?.timer === timer) this.quiet();
        }),
      BUSY_MS,
    );
    timer.unref();
    this.busy!.timer = timer;
  }

  /** Not busy any more: chord-data's own connection checkpoints again, after one last checkpoint from the worker. */
  private quiet(): void {
    const busy = this.busy;
    if (!busy) return;
    this.busy = null;
    clearTimeout(busy.timer);
    clearInterval(busy.every);
    this.worker?.postMessage({ t: 'checkpoint', database: busy.db.file } satisfies ToWorker);
    if (this.db() === busy.db) busy.db.checkpointElsewhere(false);
  }

  /**
   * Another computer removed this one: sync stops here, and this computer's
   * data stays (S15 §6). The merged copy is kept, as turning off with writes
   * refused keeps it: main puts back what chord.db lacks of it (read before
   * the removal; `settleKept`), then it goes. A full disk refusing even this:
   * sync goes on, and finds the removal again at its next look.
   */
  private removedHere(at: number): void {
    const db = this.db();
    if (!db) return;
    const folder = db.sync.meta.folder;
    try {
      db.atomically(() => {
        db.sync.keepOff();
        db.sync.setMeta({ folder, removedAt: at });
      });
    } catch (error) {
      if (!errorPasses(error)) throw error;
      console.error('Sync couldn’t stop after this computer was removed (its disk is full):', error);
      return;
    }
    this.stopWorker();
    this.key = null;
    this.changes.clear();
    this.keptChasing = true;
    this.pushStatus();
  }

  /** Off with the merged copy kept, and chord.db lacks nothing of it that applies here: the copy goes (a removal still said). */
  private forgetKept(db: ChordDatabase): void {
    const { folder, removedAt } = db.sync.meta;
    db.atomically(() => {
      db.sync.clear();
      if (removedAt) db.sync.setMeta({ folder, removedAt });
    });
    this.keptChasing = false;
    this.pushedAs.clear();
    console.error('Sync: what it kept after turning off is all saved here now; its copy is gone');
  }

  /* ---------- writing ---------- */

  /** A write taken (writes.ts): its place in this run's, for its answer. */
  tookWrite(): WriteSeq {
    this.writes.n++;
    return { ...this.writes };
  }

  /** A batch written in parts (writes.ts): checkpoints run on the worker's connection meanwhile, as while sync merges. */
  writingInParts(): void {
    const db = this.db();
    if (db) this.busyFor(db);
  }

  /** chord-data wrote a batch: what it stamped is written to the folder about 3 seconds after the last change. */
  afterWrite(): void {
    const db = this.db();
    if (db?.sync.stamping && db.sync.pending > 0) this.scheduleWrite(WRITE_MS);
    // Off with the merged copy kept: once what it put back (or what was refused) is written, the copy can go.
    if (this.keptChasing && db?.sync.meta.kept && !db.sync.meta.on) this.reconcileSoon();
    // It brought a chord, a folder or a split (or moved one), or made room: what waited for one is looked for, soon.
    if (db?.sync.takeDue()) this.reconcileSoon();
    // A change that couldn't win: main is sent the merged value back, and Settings names what.
    const lost = db?.sync.takeLost();
    if (db && lost && lost.size > 0) {
      for (const [key, names] of lost) {
        this.changes.set(key, new Set([...(this.changes.get(key) ?? []), ...names]));
        this.stuck.set(key, db.sync.describe(key));
      }
      this.chain(() => this.pushChanges());
      this.pushStatus();
    }
  }

  /** chord-data refused a write (a full disk): what sync applied in it isn't in chord.db, so a reconcile finds it different again. */
  writeRefused(): void {
    this.guard(() => {
      if (this.db()?.sync.meta.on) this.reconcileSoon();
    });
  }

  private scheduleWrite(ms: number): void {
    clearTimeout(this.writeTimer);
    this.writeTimer = setTimeout(() => void this.write(), ms);
  }

  /** The outbox, appended to this computer's log as a frame, then cleared up to what was written. */
  private write(): Promise<void> {
    this.writing ??= this.writeNow()
      .catch((error: unknown) => {
        // Whatever it threw, the changes stay in the outbox, and it's tried again.
        console.error('Sync couldn’t write:', error);
        this.writeFailed();
      })
      .finally(() => {
        this.writing = null;
      });
    return this.writing;
  }

  /**
   * What's waiting, appended to this computer's log. Whatever goes wrong, the
   * changes stay in the outbox until they're in the folder: the folder gone,
   * they go once a look finds it; a write that fails, it's tried again later,
   * less and less often, and Settings says so; another computer under this
   * id, or this computer's log gone, this one takes a new id first.
   */
  private async writeNow(): Promise<void> {
    for (;;) {
      const db = this.db();
      const meta = db?.sync.meta;
      if (!db || !meta?.on || meta.joining || meta.paused || !this.key || !this.worker || (this.problem && this.problem !== 'missing') || this.writeProblem === 'copies') return;
      // A copied profile, or a log with no segment yet: a snapshot first, under a new id if this may be a copy.
      if (meta.rebind || !meta.own) {
        const made = meta.rebind ? await this.newId() : await this.snapshotNow(db);
        if (made === 'missing') return this.folderMissing();
        if (made === 'copied') {
          const id = await this.newId();
          if (id === 'missing') return this.folderMissing();
          if (!id) return this.writeFailed();
        } else if (!made) return this.writeFailed();
        continue;
      }
      // Another computer's log went back (`republish`): a snapshot, with all of it, at most every REPUBLISH_MS.
      if (meta.republish) {
        const wait = meta.compactedAt + REPUBLISH_MS - Date.now();
        if (wait > 0) {
          this.scheduleWrite(wait);
          if (db.sync.outboxSize() === 0) return;
        } else {
          const made = await this.snapshotNow(db);
          if (made === 'missing') return this.folderMissing();
          if (made === 'copied') {
            const id = await this.newId();
            if (id === 'missing') return this.folderMissing();
            if (!id) return this.writeFailed();
          } else if (!made) return this.writeFailed();
          db.sync.setMeta({ republish: false });
          continue;
        }
      }
      const { upto, records } = db.sync.outbox();
      if (records.length === 0) return this.writeOk();
      const started = performance.now();
      const reply = await this.ask({ t: 'write', upto, records, device: db.sync.deviceRecords() }, ['written']);
      if (reply.t === 'written') {
        db.sync.timed('frame', performance.now() - started);
        db.sync.timed('frameBytes', reply.bytes);
        db.atomically(() => db.sync.written(reply.upto, reply.own, reply.frames, reply.bytes));
        if (this.problem === 'missing') this.problem = null;
        this.writeOk();
        if (!(await this.compact())) return;
        this.pushStatus();
        continue;
      }
      const problem = reply.t === 'failed' ? reply.problem : 'io';
      if (problem === 'copied' || problem === 'full' || problem === 'gone') {
        // Another computer writes under this one's id (a copied profile), its log has gone (another copy may have
        // compacted it away: S15 §6's copied id), or its segments reached the top: a new id, and its snapshot there.
        // Nothing in the old folder is deleted; until the new snapshot is there, nothing changes here.
        const id = await this.newId(problem === 'full');
        if (id === 'missing') return this.folderMissing();
        if (id) continue;
        return this.writeFailed();
      }
      if (problem === 'missing') {
        // The folder isn't there (the sync app isn't running): the changes wait, and go once a look finds it.
        this.problem = 'missing';
        this.pushStatus();
        return;
      }
      return this.writeFailed();
    }
  }

  /** The folder isn't there (the sync app isn't running): what's owed waits, and goes once a look finds it. */
  private folderMissing(): void {
    this.problem = 'missing';
    this.pushStatus();
  }

  /** Written: writing's problem, if it had one, is over. */
  private writeOk(): void {
    if (this.writeProblem !== 'unwritable') return;
    this.writeProblem = null;
    this.retryMs = 0;
    this.pushStatus();
  }

  /** It couldn't write: it tries again later, less and less often, and Settings says so. The changes stay waiting. */
  private writeFailed(): void {
    if (this.writeProblem !== 'copies') this.writeProblem = 'unwritable';
    this.retryMs = Math.min(WRITE_RETRY_MAX, Math.max(WRITE_RETRY_MS, this.retryMs * 2));
    if (this.writeProblem === 'unwritable') this.scheduleWrite(this.retryMs);
    this.pushStatus();
  }

  /**
   * A new id for this computer: its first snapshot is written under it, and
   * only once that's in the folder does the id become this computer's (and
   * `retireOld`, segments at the top, marks the old one removed). Until then
   * nothing here changes, and a failure leaves things as they were. Past
   * MAX_NEW_IDS a day, another computer keeps writing as this one: it stops
   * writing, and says so.
   */
  private async newId(retireOld = false): Promise<boolean | 'missing'> {
    const db = this.db();
    if (!db) return false;
    const now = Date.now();
    const today = db.sync.meta.newIds.filter((at) => now - at < DAY_MS);
    if (today.length >= MAX_NEW_IDS) {
      this.writeProblem = 'copies';
      this.pushStatus();
      return false;
    }
    const fresh = newDeviceId();
    const device: DataRecord[] = [{ type: 'device', id: fresh, at: [now, 0, fresh], set: { ...localDeviceFields(this.info), removed: false } }];
    const { snapshot, mark, reads } = this.snapshotOf(db, device);
    const reply = await this.ask({ t: 'snapshot', snapshot, as: fresh }, ['snapshotted']);
    this.streams.delete(snapshot.stream);
    // The folder gone: it waits, as a write does (round 1 of #539, S3).
    if (reply.t !== 'snapshotted') return reply.t === 'failed' && reply.problem === 'missing' ? 'missing' : false;
    const old = db.device();
    db.atomically(() => {
      db.adoptDevice(fresh);
      db.sync.setMeta({ newIds: [...today, now], rebind: false });
      db.sync.snapshotted(reply.own, now, mark, reads);
      if (retireOld) db.sync.stampDevice({ removed: true }, old);
      db.sync.stampDevice({ ...this.info, removed: false, ...this.ownProxies() });
    });
    this.scheduleWrite(WRITE_MS);
    return true;
  }

  /** At most daily, once this computer's segments outgrow a snapshot: one snapshot replaces them. */
  private async compact(force = false): Promise<boolean> {
    const db = this.db();
    if (!db) return false;
    const meta = db.sync.meta;
    const due = Date.now() - meta.compactedAt >= COMPACT_MS && (meta.bytesSince > 2 * db.sync.snapshotChars() || meta.framesSince > COMPACT_FRAMES);
    if (!force && !due) return true;
    const made = await this.snapshotNow(db);
    // Another computer writes under this id (one of its segments grew past what this one wrote): a new id, deleting nothing.
    // The folder gone (round 1 of #539, S3): writing waits for a look to find it, as a write does.
    if (made === 'missing') {
      this.folderMissing();
      return false;
    }
    if (made === 'copied') {
      const id = await this.newId();
      if (id !== 'missing') return id;
      this.folderMissing();
      return false;
    }
    return true;
  }

  /**
   * Removed computers' folders, once this one has compacted since (S15 §6),
   * judged after a pass (with everything it read merged): the worker removes
   * one only if everything real in it has been read here and nothing in it was
   * made after its removal (it joined again, and that isn't read yet).
   */
  private prune(db: ChordDatabase): void {
    const meta = db.sync.meta;
    const self = db.device();
    for (const device of db.sync.devices()) {
      if (device.removed === null || device.id === self || this.pruned.has(device.id) || device.removed >= meta.compactedAt) continue;
      // Only while everything read from it is in a snapshot of this computer's that landed: read more since (a late
      // delivery), and it waits for the next one, or computers that hadn't read that would never get it.
      if (!db.sync.readCovered(device.id)) continue;
      this.worker?.postMessage({ t: 'prune', device: device.id, removedAt: device.removed } satisfies ToWorker);
    }
  }

  /** The generation this computer moved past by changing the passphrase: its file, and this computer's folder in it, go after 30 days. */
  private retire(): void {
    const db = this.db();
    const retired = db?.sync.meta.retired;
    if (!db || !retired || Date.now() - retired.at < RETIRE_MS) return;
    this.worker?.postMessage({ t: 'remove', path: `sync-${retired.generation}.json` } satisfies ToWorker);
    this.worker?.postMessage({ t: 'remove', path: `${retired.generation}/${db.device()}` } satisfies ToWorker);
    db.sync.setMeta({ retired: null });
  }

  /* ---------- where it stands ---------- */

  status(): SyncStatus {
    const db = this.db();
    if (!db) return SYNC_OFF;
    const meta = db.sync.meta;
    // Off: changes made while it was on that never reached the folder still wait, and Settings says so. Setting up, off till it's done.
    if (!meta.on || meta.settingUp) return meta.removedAt ? { ...SYNC_OFF, state: 'problem', problem: 'removed', removedAt: meta.removedAt, folder: meta.folder, pending: db.sync.outboxSize() } : { ...SYNC_OFF, pending: db.sync.outboxSize() };
    const self = db.device();
    const devices = db.sync.devices();
    const now = Date.now();
    const computers = devices
      .filter((d) => d.removed === null)
      .map((d) => ({ id: d.id, name: d.id === self ? meta.name || d.name : d.name, os: d.os, app: d.app, self: d.id === self, lastSync: d.id === self ? null : (this.seen.get(d.id) ?? null) }))
      .sort((a, b) => Number(b.self) - Number(a.self) || a.name.localeCompare(b.name));
    let lastChange: SyncStatus['lastChange'] = null;
    for (const [device, at] of this.newest) {
      if (device === self || (lastChange && lastChange.at >= at)) continue;
      lastChange = { name: devices.find((d) => d.id === device)?.name ?? 'Another computer', at };
    }
    // A clock ahead, from what each computer says of itself (when it made its newest segment), never from stamps a change was bumped to.
    const ahead = [...this.wrote].filter(([device, at]) => device !== self && at > now + CLOCK_AHEAD_MS).map(([device, at]) => ({ name: devices.find((d) => d.id === device)?.name ?? 'Another computer', ms: at - now }));
    const problem = this.problem ?? (this.stalled ? 'stalled' : null) ?? this.writeProblem ?? this.readProblem;
    const state: SyncStatus['state'] = meta.joining ? 'choosing' : meta.paused ? 'paused' : !this.key ? 'locked' : problem ? 'problem' : 'on';
    return {
      state,
      problem: state === 'problem' ? problem : null,
      folder: meta.folder,
      computers,
      lastChange,
      pending: db.sync.outboxSize(),
      ahead,
      changedBy: this.problem === 'changed' ? this.changedBy : null,
      removedAt: null,
      capped: this.capped,
      refused: this.refused,
      tooMany: this.tooMany,
      cluttered: this.cluttered,
      stuck: [...this.stuck.values()],
      blocked: [...this.blocked].map((device) => devices.find((d) => d.id === device)?.name ?? 'Another computer'),
      choosing: meta.joining ? { here: db.sync.chordsHere(), synced: db.sync.syncedChords().length } : null,
      // Only when another computer in sync has a list at all (#604 r2, N3): no read of sync's chords for every status.
      proxiedElsewhere: devices.some((d) => d.removed === null && d.id !== self && d.ownProxies.length > 0) ? proxiedElsewhere(devices, self, db.sync.syncedChords()) : [],
    };
  }

  /** This computer's own-proxy chords for its device record, once main has said them (#592). */
  private ownProxies(): { ownProxies?: string[] } {
    return this.proxies ? { ownProxies: this.proxies } : {};
  }

  private pushStatus(): void {
    try {
      const db = this.db();
      this.push({ push: 'sync.status', status: db ? this.step(db, 'status', () => this.status()) : this.status() });
    } catch (error) {
      console.error('Sync couldn’t say where it stands:', error);
    }
  }

  /* ---------- requests from main ---------- */

  async handle(request: SyncRequest): Promise<SyncReply> {
    const db = this.db();
    if (!db) throw new Error('chord-data: sync before open');
    switch (request.type) {
      case 'sync.status':
        // A setup a stop left partway (a crash): cleared, so sync is off as it was.
        if (db.sync.meta.settingUp && !this.settingUp) db.atomically(() => db.sync.clear());
        return { status: this.step(db, 'status', () => this.status()), keyBlob: db.sync.keyBlob(), kept: db.sync.meta.kept && !db.sync.meta.on };
      case 'sync.inspect':
        return { inspection: await this.inspect(request.folder) };
      case 'sync.setup':
        return this.refusable(db, () => this.setup(db, request.folder, request.passphrase, request.info));
      case 'sync.join':
        return this.refusable(db, () => this.join(db, request.folder, request.passphrase, request.info));
      case 'sync.choose':
        return this.refusable(db, () => this.choose(db, request.mode));
      case 'sync.start':
        this.key = request.key;
        this.info = request.info;
        this.startWorker();
        // A snapshot owed from before (another computer's log went back): written soon.
        if (db.sync.meta.republish) this.scheduleWrite(WRITE_MS);
        return { status: this.status() };
      case 'sync.reconcile':
        // After a launch (or chord-data starting again), and after main couldn't apply something: what's merged but not applied, again.
        if (request.wait) {
          await this.reconcile({ idle: request.idle === true });
          // What it found, pushed to main before the answer: main's queue has it all once this answers.
          await this.merging;
        } else void this.reconcile({ idle: request.idle === true }).catch(() => this.readFailed());
        return {};
      case 'sync.forget':
        if (!db.sync.meta.kept || db.sync.meta.on) return { status: this.status() };
        return this.refusable(db, async () => {
          this.forgetKept(db);
          return { status: this.status() };
        });
      case 'sync.unlock':
        this.info = request.info;
        // Its key couldn't be read here: this profile may be a copy of another computer's, so it takes a new id before it writes.
        if (request.rebind && db.sync.meta.on) db.sync.setMeta({ rebind: true });
        return this.unlock(db, request.passphrase);
      case 'sync.passphrase':
        return this.rekey(db, request.passphrase);
      case 'sync.off':
        return this.off(db, request.keep === true, request.quitting === true);
      case 'sync.remove':
        return this.refusable(db, async () => {
          db.atomically(() => db.sync.stampDevice({ removed: true }, request.device));
          this.scheduleWrite(0);
          return { status: this.status() };
        });
      case 'sync.ownProxies': {
        const chords = ownProxiesOf(request.chords);
        this.proxies = chords;
        // Syncing (not setting up or joining, whose end stamps it): stamped when it differs from the record's. Never a
        // record of its own made by this (one with no name: #604 r1, N5): setting up and joining make that.
        const meta = db.sync.meta;
        if (meta.on && !meta.settingUp && !meta.joining) {
          const mine = db.sync.devices().find((d) => d.id === db.device());
          if (mine && mine.ownProxies.join() !== chords.join()) {
            db.atomically(() => db.sync.stampDevice({ ownProxies: chords }));
            this.scheduleWrite(WRITE_MS);
          }
        }
        return { status: this.status() };
      }
      case 'sync.rename': {
        const name = request.name.trim().slice(0, 100);
        if (name) {
          this.info.name = name;
          db.atomically(() => {
            db.sync.setMeta({ name });
            db.sync.stampDevice({ name });
          });
          this.scheduleWrite(WRITE_MS);
        }
        return { status: this.status() };
      }
      case 'sync.pause':
        db.sync.setMeta({ paused: request.paused });
        if (request.paused) this.stopWorker();
        else this.startWorker();
        return { status: this.status() };
      case 'sync.check':
        this.read();
        return {};
      case 'sync.front':
        this.front = request.front;
        this.worker?.postMessage({ t: 'front', front: request.front } satisfies ToWorker);
        return {};
      case 'sync.flush':
        clearTimeout(this.writeTimer);
        await this.write();
        return {};
      case 'sync.repush':
        for (const [key, names] of db.sync.thingsFor(request.keys)) this.changes.set(key, names);
        // After any merge under way, in order with it.
        this.chain(() => this.pushChanges());
        return {};
      case 'sync.timings':
        return { timings: db.sync.timings };
      case 'sync.relocate':
        return this.relocate(db, request.folder);
      case 'sync.startOver':
        this.info = request.info;
        return this.startOver(db, request.passphrase);
      case 'sync.key':
        return this.key ? { key: new Uint8Array(this.key) } : { problem: 'missing' };
      case 'sync.keyBlob':
        db.sync.setKeyBlob(request.blob);
        return {};
    }
  }

  /**
   * A step whose writes this computer's disk refused (full, say): said as
   * `full`, so Settings says so, rather than thrown and lost. What it wrote
   * before stays (each part is whole, and goes in again unchanged), so trying
   * again once there's room carries on.
   */
  private async refusable(db: ChordDatabase, work: () => Promise<SyncReply>): Promise<SyncReply> {
    try {
      return await work();
    } catch (error) {
      if (!errorPasses(error)) throw error;
      console.error('Sync couldn’t write to this computer’s disk:', error);
      if (!db.sync.meta.on) this.stopWorker();
      return { problem: 'full', status: this.status() };
    }
  }

  private async inspect(folder: string): Promise<FolderInspection> {
    const reply = await this.ask({ t: 'inspect', folder }, ['inspected']);
    if (!this.db()?.sync.meta.on) this.stopWorker();
    return reply.t === 'inspected' ? reply.inspection : { state: 'damaged' };
  }

  /** The first computer (S15 §6): the folder's file, then this computer's setup as its first segment, a snapshot. */
  private async setup(db: ChordDatabase, folder: string, passphrase: string, info: SyncInfo): Promise<SyncReply> {
    if (db.sync.meta.on) return { problem: 'busy' };
    const inspection = await this.inspect(folder);
    if (inspection.state !== 'new') return { problem: inspection.state === 'join' ? 'conflict' : inspection.state };
    this.info = info;
    // This computer's things into the copy a slice at a time, searches answered between, as a join's choice adds them:
    // what you change meanwhile is noted (`joining`), and stamped as it ends. A stop partway (a crash) is cleared at the
    // next launch (`settingUp`); refused partway (a full disk), now.
    this.settingUp = true;
    try {
      db.atomically(() => {
        db.sync.clear();
        db.sync.setMeta({ on: true, joining: true, settingUp: true, folder, generation: inspection.generation, name: info.name, own: null, compactedAt: Date.now() });
      });
      const pages = db.sync.localPages();
      for (let page = this.step(db, 'local', () => pages.next()); !page.done; page = this.step(db, 'local', () => pages.next())) {
        for (const slice of bySize(page.value, PLAN_SLICE, ADD_CHARS)) {
          // Checkpoints on the worker's connection meanwhile, as while sync merges: one here can take tens of ms.
          this.busyFor(db, true);
          this.step(db, 'add', () => db.atomically(() => db.sync.addLocal('all', slice)));
          await new Promise((resolve) => setImmediate(resolve));
        }
        await new Promise((resolve) => setImmediate(resolve));
      }
      this.step(db, 'setUp', () =>
        db.atomically(() => {
          db.sync.readmitOutbox();
          db.sync.stampJoinWindow('all', Date.now());
          db.sync.stampDevice({ ...info, removed: false, ...this.ownProxies() });
          db.sync.setMeta({ joining: false, settingUp: false });
        }),
      );
    } catch (error) {
      try {
        db.atomically(() => db.sync.clear());
      } catch {
        // Cleared at the next launch (`settingUp`).
      }
      throw error;
    } finally {
      this.settingUp = false;
    }
    const { snapshot, mark } = this.snapshotOf(db);
    const reply = await this.ask({ t: 'setup', folder, generation: inspection.generation, passphrase, device: db.device(), app: info.app, snapshot }, ['set-up']);
    this.streams.delete(snapshot.stream);
    if (reply.t !== 'set-up') {
      db.atomically(() => db.sync.clear());
      this.stopWorker();
      // The folder gone as it's set up: the line for a missing folder, not a write that failed (round 1 of #539).
      return { problem: reply.t === 'failed' && (reply.problem === 'conflict' || reply.problem === 'missing') ? reply.problem : 'io' };
    }
    db.atomically(() => db.sync.snapshotted(reply.own, Date.now(), mark));
    this.key = reply.key;
    this.problem = null;
    this.startWorker();
    return { key: reply.key, status: this.status() };
  }

  /** Another computer joins (S15 §6): the passphrase opens the newest generation, and every computer's log is read and merged, nothing applied yet. */
  private async join(db: ChordDatabase, folder: string, passphrase: string, info: SyncInfo): Promise<SyncReply> {
    if (db.sync.meta.on && !db.sync.meta.joining) return { problem: 'busy' };
    const inspection = await this.inspect(folder);
    if (inspection.state !== 'join') return { problem: inspection.state === 'new' ? 'missing' : inspection.state };
    const opened = await this.ask({ t: 'unlock', folder, passphrase }, ['unlocked']);
    if (opened.t !== 'unlocked') {
      if (!db.sync.meta.on) this.stopWorker();
      return { problem: opened.t === 'failed' ? stepProblem(opened.problem) : 'io' };
    }
    this.info = info;
    this.key = opened.key;
    const failed = await this.readToJoin(db, folder, opened.generation);
    if (failed) return failed;
    return { key: opened.key, fresh: this.step(db, 'fresh', () => db.sync.fresh()), status: this.status() };
  }

  /**
   * A join's reading: the copy cleared, and every computer's log read and
   * merged, nothing applied yet. Null once read; otherwise why not (nothing's
   * joined, and Settings says it couldn't use the folder).
   */
  private async readToJoin(db: ChordDatabase, folder: string, generation: number): Promise<SyncReply | null> {
    this.stopWorker();
    db.atomically(() => {
      db.sync.clear();
      // A new id in the folder for each join (S15 §6): what this computer wrote under the one it had (before it was turned
      // off, or removed) is read as another computer's, so what only it wrote comes back; and its new log never shares a
      // name with that one, whose segments another computer may have pruned from the folder meanwhile, numbers and all.
      db.adoptDevice(newDeviceId());
      db.sync.setMeta({ on: true, joining: true, folder, generation, name: this.info.name, own: null, compactedAt: Date.now() });
    });
    this.problem = null;
    this.changes.clear();
    let read = new Promise<void>((resolve) => (this.passDone = resolve));
    this.startWorker();
    await read;
    // More of the folder to look through (a big one, or junk): the passes that go on from there, so joining gets the
    // whole setup; a folder full of junk is said in Settings instead.
    for (let pass = 1; pass < JOIN_PASSES && this.unfinished && !this.cluttered && !this.problem && !this.stalled; pass++) {
      read = new Promise<void>((resolve) => (this.passDone = resolve));
      await read;
    }
    const problem = this.problem as SyncProblem | null;
    if (problem || this.stalled) {
      this.stopWorker();
      db.atomically(() => db.sync.clear());
      this.key = null;
      return { problem: problem === 'changed' ? 'wrong' : problem === 'missing' || problem === 'newer' || problem === 'conflict' ? problem : 'io' };
    }
    return null;
  }

  /** Joining, decided: this computer's setup joins the synced one (`both`), or makes way for it (`synced`); then its first segment, a snapshot. */
  private async choose(db: ChordDatabase, mode: 'synced' | 'both'): Promise<SyncReply> {
    if (!db.sync.meta.joining) return { problem: 'busy' };
    // A choice refused partway (a full disk) keeps what it added, each part whole: chosen again the same way, it carries
    // on; the other way, the join reads the folder again first, so nothing of the first choice's stays.
    const chose = db.sync.meta.chose;
    if (chose && chose !== mode && db.sync.meta.folder) {
      const failed = await this.readToJoin(db, db.sync.meta.folder, db.sync.meta.generation);
      if (failed) return failed;
    }
    // *Use the synced setup* with no synced chord (a folder whose other logs haven't come yet, say, or whose chords this
    // computer deleted before, its changes to chords that never reached the folder read in first; the rest are read in
    // as the join ends, after this computer's rows, so a change made while it was off wins over one made before): nothing
    // to make way for, so this computer's chords join it. Decided once, as the choice is first made: carried on the same
    // way after a refusal.
    if (chose !== mode) {
      db.atomically(() => {
        db.sync.readmitOutbox('chord');
        db.sync.setMeta({ chose: mode, keepChords: mode === 'synced' && db.sync.syncedChords().length === 0 });
      });
    }
    const makeWay = !db.sync.meta.keepChords;
    // This computer's things into the copy, a slice at a time, searches answered between (still joining: nothing's stamped meanwhile).
    // Read a page at a time, by bytes (icons, Effects), and added in slices of about ADD_CHARS: none holds a search up.
    const pages = db.sync.localPages();
    for (let page = this.step(db, 'local', () => pages.next()); !page.done; page = this.step(db, 'local', () => pages.next())) {
      for (const slice of bySize(page.value, PLAN_SLICE, ADD_CHARS)) {
        this.busyFor(db, true);
        this.step(db, 'add', () => db.atomically(() => db.sync.addLocal(mode === 'synced' ? 'synced-setup' : 'all', slice, makeWay)));
        await new Promise((resolve) => setImmediate(resolve));
      }
      await new Promise((resolve) => setImmediate(resolve));
    }
    this.step(db, 'joined', () =>
      db.atomically(() => {
        db.sync.readmitOutbox();
        // What you changed here meanwhile (between the join's reading and now, nothing was stamped): those ids, read
        // back from their rows and stamped in the same transaction that ends the join, so nothing written since is missed.
        db.sync.stampJoinWindow(mode === 'synced' ? 'synced-setup' : 'all', Date.now());
        // *Use the synced setup* with no synced chord left as it ends (the last deleted here meanwhile): nothing to make
        // way for, so this computer's chords join it, as when there was none to begin with (`keepChords`).
        if (mode === 'synced' && db.sync.syncedChords().length === 0) db.sync.adoptChords(db.sync.chordsOutOfCopy());
        db.sync.stampDevice({ ...this.info, removed: false, ...this.ownProxies() });
        db.sync.setMeta({ joining: false, chose: null, keepChords: false });
      }),
    );
    this.changes.clear();
    // Everything the synced setup has, read back a slice at a time, searches answered between, as one apply.
    const apply = emptyApply();
    const all = new Map<string, Set<string>>();
    const everything = db.sync.everythingPages();
    for (let page = this.step(db, 'everything', () => everything.next()); !page.done; page = this.step(db, 'everything', () => everything.next())) {
      for (const [key, names] of page.value) all.set(key, names);
      await new Promise((resolve) => setImmediate(resolve));
    }
    const ordered = this.step(db, 'order', () => db.sync.orderForApply(all));
    for (let at = 0; at < ordered.length; at += PLAN_SLICE) {
      const started = performance.now();
      const part = db.sync.planFor(new Map(ordered.slice(at, at + PLAN_SLICE)));
      db.sync.timed('plan', performance.now() - started);
      for (const key of ['chords', 'nodes', 'favorites', 'themes', 'routes', 'effects'] as const) (apply[key] as unknown[]).push(...part[key]);
      for (const key of Object.keys(apply.gone) as (keyof SyncApply['gone'])[]) (apply.gone[key] as unknown[]).push(...part.gone[key]);
      if (part.settings) apply.settings = { ...apply.settings, ...part.settings };
      if (at + PLAN_SLICE < ordered.length) await new Promise((resolve) => setImmediate(resolve));
    }
    const synced = this.step(db, 'synced', () => db.sync.syncedChords());
    const replace = mode === 'synced' && synced[0] ? { to: synced[0], keep: synced } : null;
    // Before main makes way: should its change be lost (a crash before it's written), the next launch's reconcile asks again.
    if (replace) db.sync.setMeta({ makingWay: { to: replace.to } });
    // Its first snapshot. Not written now (the folder didn't answer, another writer under this id): writing makes it
    // soon (`writeNow`, under a new id if need be), or what joined here would reach no one until something changed.
    if ((await this.snapshotNow(db)) !== true) this.scheduleWrite(0);
    // Main writes all of it back next: checkpoints stay on the worker's connection meanwhile, never chord-data's thread.
    this.busyFor(db);
    this.pushStatus();
    return { apply, replace, status: this.status() };
  }

  /** The passphrase, once (no key kept here, or it changed on another computer): a newer generation is moved to with a snapshot. */
  private async unlock(db: ChordDatabase, passphrase: string): Promise<SyncReply> {
    const meta = db.sync.meta;
    if (!meta.on || !meta.folder) return { problem: 'missing' };
    const opened = await this.ask({ t: 'unlock', folder: meta.folder, passphrase }, ['unlocked']);
    if (opened.t !== 'unlocked') return { problem: opened.t === 'failed' ? stepProblem(opened.problem) : 'io' };
    this.key = opened.key;
    this.problem = null;
    if (opened.generation > meta.generation) {
      // The passphrase changed on another computer: this one moves to the new generation, with a snapshot there, and its old folder goes.
      // No read runs meanwhile: the worker reads again only once this computer is in the new generation.
      this.stopWorker();
      const { snapshot, mark } = this.snapshotOf(db);
      const moved = await this.ask({ t: 'move', folder: meta.folder, from: meta.generation, to: opened.generation, device: db.device(), key: opened.key, app: this.info.app, snapshot }, ['moved']);
      this.streams.delete(snapshot.stream);
      if (moved.t !== 'moved') {
        this.key = null;
        return { problem: 'io' };
      }
      db.atomically(() => {
        db.sync.setMeta({ generation: opened.generation });
        db.sync.snapshotted(moved.own, Date.now(), mark);
      });
    }
    this.startWorker();
    // A profile that may be a copy of another computer's takes a new id now, writing or not: under its own id, it reads
    // the other's log as another computer's. Should that fail, its next write tries again first.
    // Through writing's own queue, so a write already under way doesn't take a second new id.
    if (db.sync.meta.rebind) await this.write();
    return { key: opened.key, status: this.status() };
  }

  /** The folder moved (*Chord can't find the sync folder*, then *Choose folder…*): this one, only if it's this sync's. */
  private async relocate(db: ChordDatabase, folder: string): Promise<SyncReply> {
    const meta = db.sync.meta;
    if (!meta.on || !this.key) return { problem: 'missing' };
    const looked = await this.ask({ t: 'look', folder, generation: meta.generation, key: this.key }, ['looked']);
    // Its generation's file opens with this computer's key, or a newer generation is there (the passphrase changed meanwhile).
    if (looked.t !== 'looked' || (looked.look.state !== 'ok' && looked.look.state !== 'changed')) return { problem: looked.t === 'looked' && looked.look.state === 'newer' ? 'newer' : 'wrong' };
    this.stopWorker();
    db.sync.setMeta({ folder });
    this.problem = null;
    this.startWorker();
    return { status: this.status() };
  }

  /**
   * A lost passphrase (S15 §6, *Start over*): the next generation in the same
   * folder, under a new passphrase, without the old key; this computer's
   * snapshot goes there. The synced copy under the old one is gone; each
   * computer's data isn't, and the others pause until they have the new one.
   */
  private async startOver(db: ChordDatabase, passphrase: string): Promise<SyncReply> {
    const meta = db.sync.meta;
    if (!meta.on || meta.joining || !meta.folder) return { problem: 'missing' };
    this.stopWorker();
    const { snapshot, mark } = this.snapshotOf(db);
    const reply = await this.ask({ t: 'restart', folder: meta.folder, from: meta.generation, passphrase, device: db.device(), app: this.info.app, snapshot }, ['restarted']);
    this.streams.delete(snapshot.stream);
    if (reply.t !== 'restarted') return { problem: 'io' };
    db.atomically(() => {
      db.sync.setMeta({ generation: reply.generation, retired: { generation: meta.generation, at: Date.now() } });
      db.sync.snapshotted(reply.own, Date.now(), mark);
    });
    this.key = reply.key;
    this.problem = null;
    this.startWorker();
    return { key: reply.key, status: this.status() };
  }

  /**
   * A new passphrase (S15 §6): the next generation's file; then this computer
   * says so in its log under the old one (sealed, so the others can name it
   * when they pause), then its snapshot under the new one. Its old folder stays
   * until the old file goes (30 days), so the others can read what it said.
   */
  private async rekey(db: ChordDatabase, passphrase: string): Promise<SyncReply> {
    const meta = db.sync.meta;
    if (!meta.on || !this.key || !this.worker) return { problem: 'missing' };
    const filed = await this.ask({ t: 'rekey-file', passphrase }, ['rekey-filed']);
    if (filed.t !== 'rekey-filed') return { problem: 'io' };
    // Until it has moved, a look that finds the new generation finds this computer's own: not a reason to pause.
    this.moving = filed.generation;
    let moved: FromWorker;
    let mark = 0;
    try {
      db.atomically(() => db.sync.stampDevice({ rekeyed: filed.generation }));
      clearTimeout(this.writeTimer);
      await this.write();
      const { snapshot, mark: taken } = this.snapshotOf(db);
      mark = taken;
      moved = await this.ask({ t: 'rekey-move', generation: filed.generation, key: filed.key, snapshot }, ['rekeyed']);
      this.streams.delete(snapshot.stream);
    } finally {
      this.moving = null;
    }
    if (moved.t !== 'rekeyed') return { problem: 'io' };
    db.atomically(() => {
      db.sync.setMeta({ generation: filed.generation, retired: { generation: meta.generation, at: Date.now() } });
      db.sync.snapshotted(moved.own, Date.now(), mark);
    });
    this.key = filed.key;
    return { key: filed.key, status: this.status() };
  }

  /**
   * Turning off removes this computer, from itself (S15 §6): its device record
   * says so, written before it stops. Its data stays. `keep`: what sync
   * applied isn't all in chord.db yet (writes refused), so the merged copy
   * stays too, until a reconcile finds chord.db lacks nothing of it. On a full
   * disk the device record can't be written: it turns off all the same, and
   * the others list this computer until one of them removes it. One so full
   * that even turning off is refused leaves sync on, as it was, and says so
   * (`full`). `quitting`: the folder is given a moment only (QUIT_WRITE_MS);
   * what doesn't reach it waits in the outbox, as ever.
   */
  private async off(db: ChordDatabase, keep = false, quitting = false): Promise<SyncReply> {
    if (db.sync.meta.on && !db.sync.meta.joining && this.key) {
      let said = true;
      try {
        db.atomically(() => db.sync.stampDevice({ removed: true }));
      } catch (error) {
        if (!errorPasses(error)) throw error;
        console.error('Sync couldn’t say it’s off on this computer (its disk is full); turning off all the same:', error);
        said = false;
      }
      if (said) {
        clearTimeout(this.writeTimer);
        // At most a few seconds: what doesn't reach the folder stays in the outbox, and goes when sync is on again.
        await Promise.race([this.write(), new Promise((resolve) => setTimeout(resolve, quitting ? QUIT_WRITE_MS : OFF_WRITE_MS).unref?.())]);
      }
    }
    this.stopWorker();
    try {
      db.atomically(() => (keep ? db.sync.keepOff() : db.sync.clear()));
    } catch (error) {
      if (!errorPasses(error)) throw error;
      console.error('Sync couldn’t turn off on this computer (its disk is full):', error);
      if (db.sync.meta.on && this.key) this.startWorker();
      return { problem: 'full', status: this.status() };
    }
    this.key = null;
    this.problem = null;
    this.changes.clear();
    this.capped = this.refused = 0;
    this.tooMany = this.cluttered = this.unfinished = false;
    this.writeProblem = null;
    this.retryMs = 0;
    this.readOk();
    this.blocked.clear();
    this.pruned.clear();
    this.stuck.clear();
    this.wrote.clear();
    this.driftChecked = false;
    // Kept: the refused writes still going again are watched for, and the copy goes once they're in.
    this.keptChasing = keep;
    this.pushedAs.clear();
    await rm(this.pendingFile(db), { force: true }).catch(() => undefined);
    return { status: this.status() };
  }

  /** chord-data's own file, beside chord.db, holding what the worker is writing to this computer's log until it's answered. */
  private pendingFile(db: ChordDatabase): string {
    return join(dirname(db.file), 'sync-pending');
  }

  /** chord-data is closing: the worker goes, with the key. */
  close(): void {
    clearTimeout(this.readRetry);
    clearTimeout(this.reconcileTimer);
    for (const worker of this.stuckWorkers) void worker.terminate();
    this.stuckWorkers.clear();
    this.stopWorker();
    this.key?.fill(0);
    this.key = null;
  }
}

/**
 * #592: which of this computer's synced chords have a proxy of their own on another computer, and on which: another
 * computer still in sync (a removed one's list says nothing of now), never this one, only chords sync has here (an
 * unknown id, or one past sync's chords, is left out: #604 r1, S3).
 */
export function proxiedElsewhere(devices: readonly SyncDevice[], self: string, synced: readonly string[]): SyncStatus['proxiedElsewhere'] {
  const ours = new Set(synced);
  const on = new Map<string, Set<string>>();
  for (const device of devices) {
    if (device.removed !== null || device.id === self) continue;
    for (const chordId of device.ownProxies) {
      if (!ours.has(chordId)) continue;
      const names = on.get(chordId) ?? new Set<string>();
      // A computer with no name is said as "another computer" (#604 r2, Fable's N2): never an empty name in the list.
      if (device.name.trim()) names.add(device.name);
      on.set(chordId, names);
    }
  }
  return [...on]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, synced.length)
    .map(([chordId, names]) => ({ chordId, on: [...names].sort() }));
}
