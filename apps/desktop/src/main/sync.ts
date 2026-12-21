/**
 * Sync, main's side (docs/decisions/S15-your-data.md §3, §6–§8, §13), which
 * only routes (performance rules 1 and 4): chord-data's thread owns sync's
 * tables and its worker thread the folder. Main:
 *
 * - keeps the root key with safeStorage's async API (the Keychain, DPAPI, the
 *   secret service), reads it once after launch and hands it to chord-data.
 *   Linux with no secret store (`basic_text`) keeps none: sync asks for the
 *   passphrase after each launch, in Settings and in a quiet toast;
 * - shows the system's folder picker, and keeps the folder (a renderer names
 *   it by an id, never a path);
 * - applies what other computers changed (`sync.apply`, a part at a time,
 *   Effects through their service and its sanitizer), putting off anything
 *   with a change of yours still waiting to be written, and asking for it
 *   again once it's written;
 * - puts a quiet toast in a window when a chord another computer deleted was
 *   on screen there or had tabs only this computer has (they move to another
 *   chord), with Undo, and a toast once for a problem that needs you;
 * - holds *Turn off* and *Remove* for their toast's Undo (6 s), so Undo has
 *   nothing to write.
 */
import { noLongerShared, sharesEnded } from './agents/shares';
import { randomBytes } from 'node:crypto';
import { basename } from 'node:path';
import {
  emptyApply,
  ownProxyChords,
  sortedChords,
  syncParts,
  uuidv7,
  nodeOf,
  nodeList,
  type FolderInspection,
  type SiteEffects,
  type State,
  type SyncApply,
  type SyncStatus,
  type WindowId,
  type Command,
} from '@chord/core';
import type { DataPush, SyncInfo, SyncReply, SyncRequest, WriteSeq } from '@chord/data';
import { ImportedSettings, type SyncFolderResult, type SyncStepResult, type SyncView, type Toast } from '@chord/ipc';
import { dialog, safeStorage, type BaseWindow, type OpenDialogOptions } from 'electron';

/** Turning off and removing wait for their Undo this long: a toast's time (ARCHITECTURE.md §6.3). */
const UNDO_MS = 6000;
/** Chord coming to the front looks at the folder, at most this often. */
const FOCUS_MS = 30_000;
/** Between two parts of what another computer changed: two frames at 60 Hz, so main and the renderers each take one part at a time with room to spare. */
const PART_GAP_MS = 33;
/** After an apply that failed, chord-data is asked for what isn't applied again after this long, doubling up to RECONCILE_MAX. */
const RECONCILE_MS = 5000;
/**
 * Turning off waits this long at a time while chord-data refuses writes of
 * what sync applied (a full disk), and OFF_WAIT_MAX in all; then it turns off
 * keeping the merged copy, which puts back what's missing once it can.
 */
const OFF_WAIT_MS = 15_000;
const OFF_WAIT_MAX = 2 * 60_000;
const RECONCILE_MAX = 5 * 60_000;

export interface SyncServiceOptions {
  /** #548 r2: every tab shared with an agent now, and with whom: the made-way toast says which shares ended. */
  agentShares?(): ReadonlyMap<string, string>;
  data: {
    sync(request: SyncRequest): Promise<SyncReply>;
    flush(): Promise<void>;
    /** How many things chord-data refused are waiting to be written again: what's on screen isn't all in chord.db yet. */
    unsaved(): number;
    /** Whether a change of yours to this entity (`node:<id>`) is waiting to be written, being written, or was written `since`. */
    waiting(key: string, since?: WriteSeq): boolean;
    onPush(listener: (push: DataPush) => void): void;
  };
  state(): State;
  dispatch(command: Command): void;
  effects: { syncSites(sites: SiteEffects[], gone: string[]): Promise<void> };
  toast(windowId: WindowId, toast: Toast): void;
  /** The window a toast goes to: the last normal one. */
  lastWindow(): WindowId | null;
  /** Settings hears where sync stands. */
  notify(view: SyncView): void;
  info(): SyncInfo;
  platform: NodeJS.Platform;
  /** Where the folder picker starts. */
  folder(): string;
  /** Tests only (never when packaged): safeStorage taken as having no keyring behind it, as Linux's `basic_text`, on any system. */
  noKeyring?: boolean;
}

interface Pending {
  token: string;
  what: 'off' | 'remove';
  device?: string;
  until: number;
  timer: ReturnType<typeof setTimeout>;
  /** When turning off began waiting for refused writes (OFF_WAIT_MAX). */
  since?: number;
}

export class SyncService {
  private status: SyncStatus | null = null;
  private keyKept = false;
  /** Kept with no keyring behind it (`basic_text`), because you asked to remember it anyway. */
  private keyWeak = false;
  private anyway = false;
  /** Until the key kept here has been read after launch, sync isn't asking for the passphrase, and doesn't say it is. */
  private opening = true;
  /** The key kept here couldn't be read: this profile may be a copy of another computer's, so unlocking takes a new id. */
  private unbound = false;
  private chosen: { id: string; path: string } | null = null;
  private pending: Pending | null = null;
  private readonly toasted = new Set<string>();
  private lastFocus = 0;
  /** Whether a Chord window is in front, as chord-data last heard it. */
  private front = true;
  /** Pushes are applied one at a time, in order. */
  private applying: Promise<void> = Promise.resolve();
  private reconcileMs = 0;
  private reconcileTimer: ReturnType<typeof setTimeout> | undefined;
  /** Putting back what was kept after turning off (`settleKept`), and when it's tried again. */
  private settling: Promise<void> | null = null;
  private settleMs = 0;
  private settleTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly options: SyncServiceOptions) {
    options.data.onPush((push) => {
      if (push.push === 'sync.status') this.setStatus(push.status);
      else if (push.push === 'sync.makeWay')
        // Chords that were to make way for the synced setup and didn't (the change that took them was lost): now, in
        // order. Not one with a change of yours waiting to be written (an Undo that brought it back).
        this.applying = this.applying
          .then(() =>
            this.makeWay(
              push.chordIds.filter((id) => !this.options.data.waiting(`chord:${id}`)),
              push.to,
              false,
            ),
          )
          .catch((error: unknown) => {
            // As for a change below: the chain goes on, and what didn't make way is asked for again.
            console.error('Sync couldn’t make way for the synced setup:', error);
            this.reconcileLater();
          });
      else
        this.applying = this.applying
          .then(() => this.apply(push.apply, false, push.read))
          .then(() => {
            this.reconcileMs = 0;
          })
          .catch((error: unknown) => {
            // Nothing's lost: what isn't applied stays different from what chord-data merged, and it's asked for again.
            console.error('Sync couldn’t apply a change:', error);
            this.reconcileLater();
          });
    });
  }

  /* ---------- the key ---------- */

  /** Whether this computer can keep the key: safeStorage with a real store behind it, not Linux's `basic_text`. */
  private async keyring(): Promise<boolean> {
    if (this.options.noKeyring) return false;
    try {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) return false;
      return this.options.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text';
    } catch {
      return false;
    }
  }

  /**
   * The root key, kept by safeStorage (never the passphrase). With no secret
   * store, nothing is kept, unless you asked to remember it anyway (S15
   * question 6): then safeStorage's `basic_text`, which any program you run
   * could read, and Settings says so.
   */
  private async keep(key: Uint8Array | undefined): Promise<void> {
    if (!key) return;
    let blob: string | null = null;
    const strong = await this.keyring();
    if (strong || this.anyway) {
      try {
        blob = (await safeStorage.encryptStringAsync(Buffer.from(key).toString('base64'))).toString('base64');
      } catch (error) {
        console.error('Sync couldn’t keep its key:', error);
      }
    }
    this.keyKept = blob !== null;
    this.keyWeak = blob !== null && !strong;
    await this.options.data.sync({ type: 'sync.keyBlob', blob });
  }

  /** *Remember the key on this computer anyway* (Linux without a keyring), or forget it again. */
  async rememberAnyway(on: boolean): Promise<SyncView> {
    if (await this.keyring()) return this.view();
    this.anyway = on;
    if (on) {
      const answer = await this.options.data.sync({ type: 'sync.key' });
      await this.keep(answer.key);
      answer.key?.fill(0);
    } else {
      await this.options.data.sync({ type: 'sync.keyBlob', blob: null });
      this.keyKept = false;
      this.keyWeak = false;
    }
    this.options.notify(this.view());
    return this.view();
  }

  /** chord-data pushes again what it merged but this computer hasn't applied: later and later after each failure. */
  private reconcileLater(): void {
    this.reconcileMs = Math.min(RECONCILE_MAX, Math.max(RECONCILE_MS, this.reconcileMs * 2));
    clearTimeout(this.reconcileTimer);
    this.reconcileTimer = setTimeout(() => void this.options.data.sync({ type: 'sync.reconcile' }).catch(() => this.reconcileLater()), this.reconcileMs);
  }

  /**
   * After launch (after the first page): where sync stands, and the key handed
   * to chord-data if this computer kept one. Without one, sync waits for the
   * passphrase, and says so once. Until then it says nothing of a passphrase:
   * with a key kept, it needs none.
   */
  async afterLaunch(): Promise<void> {
    this.opening = true;
    try {
      await this.openKept();
    } finally {
      this.opening = false;
      // Still locked (no key kept, or one that couldn't be read): now Settings asks, and the toast says so.
      if (this.status) this.setStatus(this.status);
    }
  }

  private async openKept(): Promise<void> {
    const answer = await this.options.data.sync({ type: 'sync.status' }).catch(() => ({}) as SyncReply);
    if (answer.status) this.setStatus(answer.status);
    // What was merged but never applied (a quit or a crash during a pass or an apply): pushed now, key or not.
    // Off with the merged copy kept (turned off while writes were refused): what chord.db lacks of it, put back, and then it goes.
    if (answer.kept) void this.settleKept();
    else if (answer.status && answer.status.state !== 'off') void this.options.data.sync({ type: 'sync.reconcile' }).catch(() => this.reconcileLater());
    if (answer.status?.state !== 'locked' || !answer.keyBlob) return;
    try {
      const opened = await safeStorage.decryptStringAsync(Buffer.from(answer.keyBlob, 'base64'));
      const key = new Uint8Array(Buffer.from(opened.result, 'base64'));
      if (key.length !== 32) throw new Error('not a key');
      this.keyKept = true;
      // Kept with no keyring: you asked for it, and it goes on being kept so.
      this.keyWeak = this.anyway = !(await this.keyring());
      const started = await this.options.data.sync({ type: 'sync.start', key, info: this.options.info() });
      key.fill(0);
      if (started.status) this.setStatus(started.status);
      if (opened.shouldReEncrypt) await this.keep(new Uint8Array(Buffer.from(opened.result, 'base64')));
    } catch (error) {
      // DPAPI, the Keychain and a secret service keep a key for this computer only: one that can't be read here is
      // likely a profile copied from another computer, which must not go on writing as it.
      console.error('Sync couldn’t read its key:', error);
      this.keyKept = false;
      this.unbound = true;
    }
  }

  /**
   * Off with the merged copy kept (turned off, or removed, while writes of what
   * sync applied were refused; S15 §13): what chord.db lacks of it applied, as
   * far as it applies here, and saved; then the copy goes, whatever still
   * differs (what never applies here: a tab waiting for a chord that never
   * comes). Still refused (the disk full): kept, and tried again later and
   * later, and at the next launch. Nothing kept: nothing happens.
   */
  settleKept(): Promise<void> {
    this.settling ??= (async () => {
      clearTimeout(this.settleTimer);
      try {
        // The reconcile's pushes are in the queue once it answers: all applied, then saved.
        await this.options.data.sync({ type: 'sync.reconcile', wait: true });
        await this.applying;
        await this.options.data.flush();
        if (this.options.data.unsaved() > 0) {
          this.settleMs = Math.min(RECONCILE_MAX, Math.max(RECONCILE_MS, this.settleMs * 2));
          this.settleTimer = setTimeout(() => void this.settleKept(), this.settleMs);
          return;
        }
        this.settleMs = 0;
        const answer = await this.options.data.sync({ type: 'sync.forget' });
        if (answer.status) this.setStatus(answer.status);
      } catch (error) {
        console.error('Sync couldn’t put back what it kept:', error);
      } finally {
        this.settling = null;
      }
    })();
    return this.settling;
  }

  /** chord-data started again after a crash: it read nothing, and holds no key. */
  async restarted(): Promise<void> {
    // What it was told of this computer's own proxies went with it.
    this.proxiesSaid = null;
    this.ownProxies();
    await this.afterLaunch();
  }

  /* ---------- where it stands ---------- */

  view(): SyncView {
    const status = this.status ?? { state: 'off', problem: null, folder: null, computers: [], lastChange: null, pending: 0, ahead: [], changedBy: null, removedAt: null, capped: 0, refused: 0, tooMany: false, cluttered: false, stuck: [], blocked: [], choosing: null, proxiedElsewhere: [] };
    return {
      ...status,
      folderName: status.folder ? basename(status.folder) : null,
      keyKept: this.keyKept,
      keyWeak: this.keyWeak,
      opening: this.opening && status.state === 'locked',
      pendingUndo: this.pending ? { what: this.pending.what, token: this.pending.token, until: this.pending.until, ...(this.pending.device ? { device: this.pending.device } : {}) } : null,
    };
  }

  async refresh(): Promise<SyncView> {
    const answer = await this.options.data.sync({ type: 'sync.status' }).catch(() => ({}) as SyncReply);
    if (answer.status) this.setStatus(answer.status);
    return this.view();
  }

  private setStatus(status: SyncStatus): void {
    const removed = status.problem === 'removed' && this.status?.problem !== 'removed';
    this.status = status;
    this.options.notify(this.view());
    // Removed by another computer: what it read before, and kept, applied and saved here, and then its copy goes.
    if (removed) void this.settleKept();
    // A problem that needs you gets a toast, once (S15 §8). Locked only once the key kept here, if any, has been tried.
    const kind = status.state === 'locked' ? (this.opening ? null : 'locked') : status.state === 'problem' ? status.problem : null;
    if (!kind || this.toasted.has(kind)) return;
    this.toasted.add(kind);
    const windowId = this.options.lastWindow();
    if (!windowId) return;
    const message = PROBLEM_TOASTS[kind];
    if (message) this.options.toast(windowId, { id: `sync:${kind}`, message, action: { label: 'Sync settings', command: { t: 'sync.open' } } });
  }

  /* ---------- Settings' steps ---------- */

  /** The system's folder picker; the folder is then this session's, named by an id. */
  async chooseFolder(parent: BaseWindow | null): Promise<SyncFolderResult> {
    if (this.status && this.status.state !== 'off' && this.status.problem !== 'removed') return { ok: false, problem: 'busy' };
    const options: OpenDialogOptions = { title: 'Choose a folder to sync through', defaultPath: this.options.folder(), properties: ['openDirectory', 'createDirectory'] };
    const chosen = parent && !parent.isDestroyed() ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    const path = chosen.filePaths[0];
    if (chosen.canceled || !path) return { ok: false, problem: 'cancelled' };
    this.chosen = { id: uuidv7(), path };
    const answer = await this.options.data.sync({ type: 'sync.inspect', folder: path });
    const inspection: FolderInspection = answer.inspection ?? { state: 'damaged' };
    return { ok: true, folderId: this.chosen.id, name: basename(path), inspection };
  }

  private folderOf(folderId: string): string | null {
    return this.chosen?.id === folderId ? this.chosen.path : null;
  }

  private stepResult(answer: SyncReply): SyncStepResult {
    if (answer.status) this.setStatus(answer.status);
    return answer.problem ? { ok: false, problem: answer.problem } : { ok: true, view: this.view() };
  }

  /** The first computer: a passphrase for the folder, and this computer's setup in it. */
  async setup(folderId: string, passphrase: string): Promise<SyncStepResult> {
    const folder = this.folderOf(folderId);
    if (!folder) return { ok: false, problem: 'missing' };
    // What was kept after turning off, put back first (the setup is this computer as it is), and what waits to be saved, saved.
    await this.settleKept();
    await this.options.data.flush();
    const answer = await this.options.data.sync({ type: 'sync.setup', folder, passphrase, info: this.options.info() });
    await this.keep(answer.key);
    answer.key?.fill(0);
    return this.stepResult(answer);
  }

  /**
   * Another computer joins: the passphrase opens the folder, and its logs are
   * read. A clearly fresh Chord takes the synced setup without asking;
   * otherwise Settings asks (`choosing`).
   */
  async join(folderId: string, passphrase: string): Promise<SyncStepResult> {
    const folder = this.folderOf(folderId);
    if (!folder) return { ok: false, problem: 'missing' };
    // What was kept after turning off, put back first: joining goes by this computer as it is.
    await this.settleKept();
    await this.options.data.flush();
    const answer = await this.options.data.sync({ type: 'sync.join', folder, passphrase, info: this.options.info() });
    if (answer.problem) return this.stepResult(answer);
    await this.keep(answer.key);
    answer.key?.fill(0);
    if (answer.fresh) return this.choose('synced', true);
    return this.stepResult(answer);
  }

  /** Joining, decided: the synced setup replaces this computer's chords (with Undo), or both stay side by side. */
  async choose(mode: 'synced' | 'both', fresh = false): Promise<SyncStepResult> {
    await this.options.data.flush();
    const answer = await this.options.data.sync({ type: 'sync.choose', mode });
    if (answer.problem) return this.stepResult(answer);
    const apply = answer.apply;
    if (answer.replace && apply) {
      // The synced chords first, so there's one to make way for; then every chord of this computer's that isn't the
      // synced setup's makes way, kept for Undo (one another computer deleted too, so the Undo covers everything);
      // then the rest of the synced setup.
      await this.apply({ ...emptyApply(), chords: apply.chords }, true);
      const keep = new Set(answer.replace.keep);
      this.makeWay(
        sortedChords(this.options.state())
          .filter((c) => !keep.has(c.id))
          .map((c) => c.id),
        answer.replace.to,
        fresh,
      );
      await this.apply({ ...apply, chords: [] }, true);
    } else if (apply) await this.apply(apply, true);
    return this.stepResult(answer);
  }

  /**
   * This computer's chords make way for the synced setup (*Use the synced
   * setup*): its Today tabs go to `to`, and the chords, with what's pinned in
   * them, are kept for Undo (a fresh Chord's first-run chord just goes). It's
   * tidying, never stamped. chord-data asks again after a launch for any whose
   * change was lost before it was written (S15 §13, `makingWay`).
   */
  private makeWay(ids: readonly string[], to: string, fresh: boolean): void {
    const state = this.options.state();
    const mine = ids.flatMap((id) => {
      const chord = state.chords[id];
      return chord && !chord.private && id !== to ? [chord] : [];
    });
    if (mine.length === 0 || !state.chords[to]) return;
    const sharedBefore = this.options.agentShares?.() ?? new Map();
    this.options.dispatch({ t: 'sync.replace', chordIds: mine.map((c) => c.id), to });
    const windowId = this.options.lastWindow();
    if (!windowId || fresh) return;
    const n = mine.length;
    // Its tabs went to other sign-ins: one shared with an agent isn't any more, said so (#548 r2).
    const ended = noLongerShared(sharesEnded(sharedBefore, this.options.agentShares?.() ?? new Map()));
    const made = n === 1 ? `“${mine[0]!.name}” made way for the synced setup` : `This computer’s ${n} chords made way for the synced setup`;
    this.options.toast(windowId, {
      id: 'sync:replaced',
      message: ended ? `${made}; its tabs are ${ended}` : made,
      action: { label: 'Undo', command: { t: 'sync.unreplace', windowId, chordIds: mine.map((c) => c.id) } },
    });
  }

  /** The passphrase, once: after launch with no key kept, or after it changed on another computer. */
  async unlock(passphrase: string): Promise<SyncStepResult> {
    const answer = await this.options.data.sync({ type: 'sync.unlock', passphrase, info: this.options.info(), ...(this.unbound ? { rebind: true } : {}) });
    if (answer.key) this.unbound = false;
    await this.keep(answer.key);
    answer.key?.fill(0);
    return this.stepResult(answer);
  }

  /**
   * A lost passphrase (S15 §6, *Start over*): a new one, and this computer's
   * setup in the folder under it. The synced copy under the old one can't be
   * opened; what's on each computer stays, and the others pause until they
   * have the new one.
   */
  async startOver(passphrase: string): Promise<SyncStepResult> {
    const answer = await this.options.data.sync({ type: 'sync.startOver', passphrase, info: this.options.info() });
    await this.keep(answer.key);
    answer.key?.fill(0);
    return this.stepResult(answer);
  }

  /** The folder moved (*Chord can't find the sync folder*): the system's folder picker, and the folder it's in now, if it's this sync's. */
  async relocate(parent: BaseWindow | null): Promise<SyncStepResult> {
    const options: OpenDialogOptions = { title: 'Choose the sync folder', defaultPath: this.status?.folder ?? this.options.folder(), properties: ['openDirectory'] };
    const chosen = parent && !parent.isDestroyed() ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    const path = chosen.filePaths[0];
    if (chosen.canceled || !path) return { ok: true, view: this.view() };
    return this.stepResult(await this.options.data.sync({ type: 'sync.relocate', folder: path }));
  }

  /** A new passphrase: the next generation; the other computers pause until they have it. */
  async changePassphrase(passphrase: string): Promise<SyncStepResult> {
    const answer = await this.options.data.sync({ type: 'sync.passphrase', passphrase });
    await this.keep(answer.key);
    answer.key?.fill(0);
    return this.stepResult(answer);
  }

  /** What was last told chord-data of this computer's own-proxy chords (#592): told again only when it changes. */
  private proxiesSaid: string | null = null;

  /**
   * #592: this computer's chords with a proxy of their own (ids only), for its device record, so the other computers can
   * say so of a chord that has none there. From the store, at launch and whenever chords change.
   */
  ownProxies(): void {
    const chords = ownProxyChords(this.options.state());
    const said = chords.join();
    if (said === this.proxiesSaid) return;
    this.proxiesSaid = said;
    void this.options.data
      .sync({ type: 'sync.ownProxies', chords })
      .then((answer) => {
        if (answer.status) this.setStatus(answer.status);
      })
      .catch(() => {
        // Told again with the next change, or after chord-data starts again.
        if (this.proxiesSaid === said) this.proxiesSaid = null;
      });
  }

  async rename(name: string): Promise<SyncView> {
    const answer = await this.options.data.sync({ type: 'sync.rename', name });
    if (answer.status) this.setStatus(answer.status);
    return this.view();
  }

  async pause(paused: boolean): Promise<SyncView> {
    const answer = await this.options.data.sync({ type: 'sync.pause', paused });
    if (answer.status) this.setStatus(answer.status);
    return this.view();
  }

  /** *Turn off* or *Remove*: it happens when its Undo runs out, so Undo has nothing to write (S15 §8). */
  hold(what: 'off' | 'remove', device?: string): SyncView {
    this.cancelPending();
    const token = randomBytes(12).toString('hex');
    const timer = setTimeout(() => void this.carryOut(token), UNDO_MS);
    this.pending = { token, what, until: Date.now() + UNDO_MS, timer, ...(device ? { device } : {}) };
    const windowId = this.options.lastWindow();
    const name = device ? (this.status?.computers.find((c) => c.id === device)?.name ?? 'That computer') : '';
    if (windowId) {
      this.options.toast(windowId, { id: 'sync:pending', message: what === 'off' ? 'Sync turns off on this computer' : `${name} will be removed from sync`, action: { label: 'Undo', command: { t: 'sync.undo', token } } });
    }
    this.options.notify(this.view());
    return this.view();
  }

  undo(token: string): SyncView {
    if (this.pending?.token === token) this.cancelPending();
    this.options.notify(this.view());
    return this.view();
  }

  private cancelPending(): void {
    if (!this.pending) return;
    clearTimeout(this.pending.timer);
    this.pending = null;
  }

  private async carryOut(token: string): Promise<void> {
    const pending = this.pending;
    if (pending?.token !== token) return;
    let unsaved = 0;
    if (pending.what === 'off') {
      // Turning off clears the synced copy: not while what sync applied here isn't all in chord.db (writes refused, waiting
      // to go again), or it would be gone at the next launch. It waits for them, a while at a time, up to OFF_WAIT_MAX;
      // then it turns off keeping the copy, which puts back what chord.db lacks once it can (S15 §13).
      await this.options.data.flush().catch(() => undefined);
      unsaved = this.options.data.unsaved();
      if (this.pending?.token !== token) return;
      const since = pending.since ?? Date.now();
      if (unsaved > 0 && Date.now() - since < OFF_WAIT_MAX) {
        this.pending = { ...pending, since, until: Date.now() + OFF_WAIT_MS, timer: setTimeout(() => void this.carryOut(token), OFF_WAIT_MS) };
        this.options.notify(this.view());
        return;
      }
    }
    this.pending = null;
    const answer = await this.step(pending, unsaved);
    if (!answer || answer.problem === 'full') {
      // Refused (the disk full even for that) or failed: sync is as it was, and says so; Settings can try again.
      const windowId = this.options.lastWindow();
      const why = answer ? ': this computer’s disk is full. Make some room, then try again.' : '. Try again from Settings.';
      if (windowId) this.options.toast(windowId, { id: 'sync:pending', message: pending.what === 'off' ? `Sync couldn’t turn off${why}` : `Couldn’t remove that computer from sync${why}` });
    } else if (pending.what === 'off') {
      this.keyKept = this.keyWeak = this.anyway = false;
      this.toasted.clear();
      const windowId = unsaved > 0 ? this.options.lastWindow() : null;
      if (windowId) {
        this.options.toast(windowId, {
          id: 'sync:unsaved',
          message: `Sync is off. ${unsaved === 1 ? 'A change' : `${unsaved} changes`} it brought ${unsaved === 1 ? 'isn’t' : 'aren’t'} saved on this computer yet (its disk is full): Chord keeps ${unsaved === 1 ? 'it' : 'them'}, and saves ${unsaved === 1 ? 'it' : 'them'} once it can.`,
        });
      }
      // Kept: once what it brought is saved, the copy goes.
      if (unsaved > 0) void this.settleKept();
    }
    if (answer?.status) this.setStatus(answer.status);
    else this.options.notify(this.view());
  }

  /** Turning off or removing, asked of chord-data: null if it failed (never thrown at a timer); a full disk says `full`. */
  private async step(pending: Pending, unsaved: number, quitting = false): Promise<SyncReply | null> {
    try {
      return pending.what === 'off'
        ? await this.options.data.sync({ type: 'sync.off', ...(unsaved > 0 ? { keep: true } : {}), ...(quitting ? { quitting } : {}) })
        : await this.options.data.sync({ type: 'sync.remove', device: pending.device ?? '' });
    } catch (error) {
      console.error(`Sync couldn’t ${pending.what === 'off' ? 'turn off' : 'remove a computer'}:`, error);
      return null;
    }
  }

  /** No Chord window is in front any more (one lost focus, and none took it). */
  blurred(): void {
    this.inFront(false);
  }

  /** chord-data hears when Chord comes to the front or goes behind, once each way: the folder's watch follows on Windows. */
  private inFront(front: boolean): void {
    if (this.front === front) return;
    this.front = front;
    if (this.status && this.status.state !== 'off') void this.options.data.sync({ type: 'sync.front', front }).catch(() => undefined);
  }

  /** Chord came to the front: look at the folder (at most every 30 s). */
  focused(): void {
    this.inFront(true);
    if (this.status?.state !== 'on' || Date.now() - this.lastFocus < FOCUS_MS) return;
    this.lastFocus = Date.now();
    void this.options.data.sync({ type: 'sync.check' }).catch(() => undefined);
  }

  /**
   * Quitting: what's waiting goes to the folder now (within quitting's one
   * limit, quit.ts). Quitting is no Undo: a Turn off or Remove held for one (or
   * waiting for writes the disk refused) happens now, turning off keeping the
   * merged copy if what sync applied isn't all saved.
   */
  async quit(): Promise<void> {
    const pending = this.pending;
    this.cancelPending();
    if (pending) {
      const answer = await this.step(pending, pending.what === 'off' ? this.options.data.unsaved() : 0, true);
      if (answer?.status) this.status = answer.status;
    }
    if (this.status?.state === 'on') await this.options.data.sync({ type: 'sync.flush' }).catch(() => undefined);
  }

  /* ---------- applying ---------- */

  /**
   * What another computer changed, applied a part at a time, each its own
   * store change, marked as sync's (persistence saves it without a stamp).
   * A thing with a change of yours still waiting to be written is put off: its
   * write gets its stamp first, then chord-data sends what's merged again.
   */
  /**
   * What of a push applies now: a thing with a change of yours waiting to be
   * written is put off (`later`, by what holds it: itself, or the change of
   * yours it goes with, a pane's split or a tombstone's chord), unless joining
   * (nothing of yours is waiting then that the join doesn't take in).
   */
  private putOff(apply: SyncApply, joining: boolean, later: Map<string, string>, read?: WriteSeq): SyncApply {
    const isWaiting = (key: string) => this.options.data.waiting(key, read);
    // A split goes with its panes: one of them put off puts off the lot, or the store would settle the split without it.
    const groups = new Map<string, string[]>();
    for (const node of apply.nodes) {
      const group = node.kind === 'split' ? node.id : node.kind === 'tab' && node.parentId && apply.nodes.some((n) => n.id === node.parentId && n.kind === 'split') ? node.parentId : null;
      if (group) groups.set(group, [...(groups.get(group) ?? []), node.id]);
    }
    const heldBy = new Map<string, string>();
    for (const [, ids] of groups) {
      const holder = ids.find((id) => isWaiting(`node:${id}`));
      if (holder) for (const id of ids) heldBy.set(`node:${id}`, `node:${holder}`);
    }
    const holderOf = (key: string) => heldBy.get(key) ?? (isWaiting(key) ? key : null);
    const hold = <T>(list: T[], key: (item: T) => string) =>
      list.filter((item) => {
        const holder = joining ? null : holderOf(key(item));
        if (!holder) return true;
        later.set(key(item), holder);
        return false;
      });
    // A chord that went, put off: its nodes' tombstones wait with it, so it takes them with it (kept for Undo) when it goes.
    const state = this.options.state();
    const heldChords = new Set(apply.gone.chords.filter((id) => !joining && holderOf(`chord:${id}`)));
    const chordOf = (n: { id: string }) => nodeOf(state, n.id)?.chordId ?? '';
    const filtered: SyncApply = {
      ...apply,
      chords: hold(apply.chords, (c) => `chord:${c.id}`),
      nodes: hold(apply.nodes, (n) => `node:${n.id}`),
      favorites: hold(apply.favorites, (f) => `favorite:${f.id}`),
      themes: apply.themes.length > 0 && !joining && holderOf('setting:themes') ? (later.set('setting:themes', 'setting:themes'), []) : apply.themes,
      routes: hold(apply.routes, (r) => `linkRoute:${r.host}`),
      gone: {
        ...apply.gone,
        chords: hold(apply.gone.chords, (id) => `chord:${id}`),
        nodes: hold(apply.gone.nodes, (n) => `node:${n.id}`).filter((n) => !heldChords.has(chordOf(n)) || (later.set(`node:${n.id}`, `chord:${chordOf(n)}`), false)),
        favorites: hold(apply.gone.favorites, (id) => `favorite:${id}`),
        routes: hold(apply.gone.routes, (host) => `linkRoute:${host}`),
        effects: hold(apply.gone.effects, (host) => `effect:${host}`),
      },
      effects: hold(apply.effects, (s) => `effect:${s.host}`),
    };
    const settingHolder = apply.settings && !joining ? Object.keys(apply.settings).find((key) => holderOf(`setting:${key}`)) : undefined;
    if (apply.settings && settingHolder !== undefined) {
      filtered.settings = null;
      for (const key of Object.keys(apply.settings)) later.set(`setting:${key}`, `setting:${settingHolder}`);
    }
    return filtered;
  }

  private async apply(apply: SyncApply, joining = false, read?: WriteSeq): Promise<void> {
    const later = new Map<string, string>();
    const filtered = this.putOff(apply, joining, later, read);
    // Settings pass the schema Settings' own changes pass (as an import's), then settings.set's checks.
    if (filtered.settings) {
      const checked = ImportedSettings.safeParse(filtered.settings);
      filtered.settings = checked.success ? checked.data : null;
    }
    // What each window shows, and what's only this computer's in each chord that may go (its Today tabs, and any open
    // tab), to say where it went.
    const before = this.options.state();
    const shown = Object.values(before.windows).map((w) => ({ windowId: w.id, chordId: w.activeChordId }));
    const going = filtered.gone.chords
      .filter((id) => before.chords[id])
      .map((id) => ({ id, name: before.chords[id]!.name, local: nodeList(before).filter((n) => n.chordId === id && n.kind === 'tab' && (n.section === 'today' || before.live[n.id])).map((n) => n.id) }));
    // Input and painting go first between parts, two frames apart, the first too (not in the task that brought the push). Nothing here is urgent.
    for (const part of syncParts(filtered)) {
      await new Promise((resolve) => setTimeout(resolve, PART_GAP_MS));
      // A change of yours made meanwhile, waiting to be written, puts off what this part has of it too, as it would have.
      const { effects: _effects, ...now } = this.putOff({ ...part, effects: [] }, joining, later, read);
      this.options.dispatch({ t: 'sync.apply', ...now });
    }
    if (filtered.effects.length > 0 || filtered.gone.effects.length > 0) await this.options.effects.syncSites(filtered.effects, filtered.gone.effects);
    const after = this.options.state();
    // Pinned tabs and folders another computer took away (their chord stays): a quiet toast, with Undo.
    const undoBefore = new Set(before.syncUndo.map((e) => e.id));
    const removed = after.syncUndo.filter((e) => e.nodesOnly && !undoBefore.has(e.id) && e.nodes.length > 0);
    const removedCount = removed.reduce((n, e) => n + e.nodes.length, 0);
    const toastTo = this.options.lastWindow();
    if (removedCount > 0 && toastTo) {
      const only = removedCount === 1 ? removed[0]!.nodes[0]! : null;
      const name = only ? (only.kind === 'tab' ? only.customTitle || only.title : only.kind === 'folder' ? only.title : '') : '';
      this.options.toast(toastTo, {
        id: `sync:removed:${removed[0]!.id}`,
        message: name ? `“${name}” was removed on another computer` : `${removedCount} pinned tabs and folders were removed on another computer`,
        action: { label: 'Undo', command: { t: 'sync.unreplace', windowId: toastTo, chordIds: [...new Set(removed.map((e) => e.chord.id))] } },
      });
    }
    // A chord another computer deleted: a quiet toast where it was on screen, or wherever its tabs went, with Undo.
    for (const gone of going) {
      if (after.chords[gone.id]) continue;
      const moved = gone.local.filter((id) => nodeOf(after, id));
      const to = moved[0] ? after.chords[nodeOf(after, moved[0])!.chordId]?.name : undefined;
      const windowId = shown.find((s) => s.chordId === gone.id && after.windows[s.windowId])?.windowId ?? (moved.length > 0 ? this.options.lastWindow() : null);
      if (!windowId) continue;
      const tabs = moved.length === 1 ? 'Its tab' : `Its ${moved.length} tabs`;
      this.options.toast(windowId, {
        id: `sync:gone:${gone.id}`,
        message: to ? `“${gone.name}” was deleted on another computer. ${tabs} moved to “${to}”.` : `“${gone.name}” was deleted on another computer`,
        action: { label: 'Undo', command: { t: 'sync.unreplace', windowId, chordIds: [gone.id] } },
      });
    }
    if (later.size > 0) {
      await this.options.data.flush();
      // Asked for again once your change is written, its own or the one it goes with: one still waiting (refused, a full
      // disk) waits for a later look, later and later, never straight back here, which would only put it off again, and again.
      const written = [...later].filter(([, holder]) => !this.options.data.waiting(holder)).map(([key]) => key);
      if (written.length > 0) await this.options.data.sync({ type: 'sync.repush', keys: written }).catch(() => undefined);
      if (written.length < later.size) this.reconcileLater();
    }
  }
}

const PROBLEM_TOASTS: Record<string, string> = {
  locked: 'Sync is paused. Enter your passphrase to keep syncing.',
  changed: 'Sync has a new passphrase. Enter it to keep syncing.',
  missing: 'Chord can’t find the sync folder. Is your sync app running?',
  unwritable: 'Chord couldn’t write to the sync folder. Your changes wait here, and it tries again.',
  copies: 'Another computer keeps writing to the sync folder as this one. Sync stopped writing here.',
  unreadable: 'Chord couldn’t take in changes from the sync folder. It tries again in a few minutes.',
  stalled: 'The sync folder isn’t answering. Chord tries again in a few minutes.',
  newer: 'Another computer has a newer Chord. Update this one to keep syncing.',
  removed: 'This computer was removed from sync.',
  conflict: 'Sync was set up on two computers at once. Set it up on one, then join from the others.',
};
