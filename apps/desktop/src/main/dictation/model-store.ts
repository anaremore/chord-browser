/**
 * The speech model on this computer (S21 slice 4; docs/decisions/S21-dictation/threat-checklist.md, D1 to D19): fetched when you say so,
 * checked, made ready, there at once or not at all, and removed. One for the whole app; every window shows the same.
 *
 * On disk, in `speech-models/`: `<id>` is a model that's whole and right, and nothing is ever written in it. `<id>.part` is one on its way: the
 * published files, and what's made of them in `made`, which becomes `<id>` by one rename. So Chord killed at any moment leaves a
 * model, or something to go on from, and nothing between.
 *
 * - **It goes on only when you say so,** after a quit too: what a launch does is one look at what's there.
 * - **A broken connection** is tried again three times while Chord is open. Then it's stopped, and waits for you.
 * - **An older Chord leaves what it doesn't know,** so going back to one never costs a download. A newer one that brings another model knows
 *   the older ones' ids (`RETIRED`), and takes them away once its own is there. *Remove* takes away every model here, whoever made it.
 */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, statSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { speechDownload, type SpeechModel } from '@chord/core/speech-models';
import { fetchFile, type Ask, type Fetched } from './fetch-file';
import type { ModelAnswer, ModelJob } from './model-job';

/** Models an earlier Chord used: theirs to take away, once this one's is there. */
export const RETIRED: readonly string[] = [];

/** Left free on the disk, whatever the model takes. */
const SPARE = 200_000_000;
/** How long it waits before each new try. */
export const AGAIN_MS = [2000, 10_000, 30_000];

/** As much as this in one go, and the tries before don't count. */
export const GETS_ON = 5_000_000;

/** Why it stopped: the connection; it isn't to be had from there; what came is wrong; no room; you (Chord quit, or dictation is off). */
export type StoppedWhy = 'broke' | 'no' | 'wrong' | 'full' | 'you';

export type ModelState =
  | { is: 'none' }
  | { is: 'fetching'; have: number; total: number }
  /** All of it is here: checked, and made into what Chord loads. */
  | { is: 'making' }
  | { is: 'stopped'; why: StoppedWhy; have: number; total: number }
  /** There isn't this much free. */
  | { is: 'room'; needs: number }
  | { is: 'ready' }
  /** It was there, and was changed or damaged: it's gone now. */
  | { is: 'damaged' };

export interface ModelStoreDeps {
  /** `speech-models`, in the profile folder. */
  root: string;
  model: SpeechModel;
  /** A file's address. */
  address(model: SpeechModel, file: string): string;
  allowed(url: string): boolean;
  /** The proxy is in place for what's asked next; rejects, or never comes, while a set one can't be. */
  ready(): Promise<void>;
  ask: Ask;
  /** Runs one job in a worker of its own, ended by the signal. */
  work(job: ModelJob, signal: AbortSignal): Promise<ModelAnswer>;
  /** Free bytes where this folder is. */
  free(folder: string): Promise<number>;
  /** Few processors: the worker gives way. */
  gentle: boolean;
  /** Earlier Chords' models (`RETIRED`). */
  retired?: readonly string[];
  /** Ends the engine, and resolves once its process has gone, with whether it did. */
  endEngine(): Promise<boolean>;
  changed(): void;
}

/** A model's id, from its files' hashes. */
export const speechModelId = (files: readonly { name: string; sha256: string }[]): string => createHash('sha256').update(files.map(({ name, sha256 }) => `${name} ${sha256}`).join('\n')).digest('hex').slice(0, 16);

const OURS = /^[0-9a-f]{16}(\.part)?$/;

/** Renamed: Windows may hold a file it has just been given a moment longer (a virus scanner looks at it). */
async function moved(from: string, to: string): Promise<void> {
  for (let tries = 0; ; tries++) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (tries >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await new Promise((done) => setTimeout(done, 250));
    }
  }
}

export class ModelStore {
  private now: ModelState | null = null;
  private job: AbortController | null = null;
  /** What's under way, to wait for: a fetch, or a removal. */
  private busy: Promise<void> = Promise.resolve();
  private removing = false;

  constructor(private readonly deps: ModelStoreDeps) {}

  /** The finished model's folder. */
  get folder(): string {
    return join(this.deps.root, this.deps.model.id);
  }
  private get part(): string {
    return `${this.folder}.part`;
  }
  private get total(): number {
    return speechDownload(this.deps.model);
  }

  get state(): ModelState {
    return (this.now ??= this.look());
  }

  get ready(): boolean {
    return this.state.is === 'ready';
  }

  private set(state: ModelState): void {
    this.now = state;
    this.deps.changed();
  }

  /** What's on disk, by names and sizes alone: what's in a finished one is checked as it's loaded (the engine's worker). */
  private look(): ModelState {
    const { files } = this.deps.model;
    if (files.every(({ name }) => existsSync(join(this.folder, name)))) return { is: 'ready' };
    const have = this.have();
    return have > 0 ? { is: 'stopped', why: 'you', have, total: this.total } : { is: 'none' };
  }

  private sizeOf(name: string): number {
    try {
      return statSync(join(this.part, name)).size;
    } catch {
      return 0;
    }
  }

  private have(): number {
    return this.deps.model.source.files.reduce((sum, { name, size }) => sum + Math.min(size, this.sizeOf(name)), 0);
  }

  /** You said so: it starts, or goes on from where it was. One at a time. */
  start(): void {
    const { is } = this.state;
    if (this.job || this.removing || is === 'ready' || is === 'fetching' || is === 'making') return;
    const job = (this.job = new AbortController());
    this.set({ is: 'fetching', have: this.have(), total: this.total });
    this.busy = this.run(job.signal)
      .catch((error: unknown) => {
        if (job.signal.aborted) return this.stopped('you');
        // The step that failed, and nothing of where it's from.
        console.error('[chord] the speech model couldn’t be made ready:', (error as NodeJS.ErrnoException).code ?? (error as Error).message);
        return this.stopped('broke');
      })
      .then((state) => {
        if (this.job !== job) return;
        this.job = null;
        this.set(state);
      });
  }

  private stopped(why: StoppedWhy): ModelState {
    return { is: 'stopped', why, have: this.have(), total: this.total };
  }

  private async run(signal: AbortSignal): Promise<ModelState> {
    const { model, work, gentle } = this.deps;
    const { source, split, files } = model;
    await mkdir(this.part, { recursive: true });
    const made = join(this.part, 'made');
    // What's made is there beside what it's made of, for a moment.
    const extra = split ? files.filter(({ name }) => name === split.graph || name === split.data).reduce((sum, { size }) => sum + size, 0) : 0;
    const room = async (): Promise<ModelState | null> => {
      const needs = this.total - this.have() + extra + SPARE;
      return (await this.deps.free(this.part)) < needs ? { is: 'room', needs } : null;
    };
    const short = await room();
    if (short) return short;
    const expected = (folder: string, list: readonly { name: string; size: number; sha256: string }[]) => list.map(({ name, size, sha256 }) => ({ path: join(folder, name), size, sha256 }));
    const wrong = async (folder: string, list: readonly { name: string; size: number; sha256: string }[]) => {
      const answer = await work({ op: 'check', files: expected(folder, list), gentle }, signal);
      if ('failed' in answer) throw new Error(answer.failed);
      return answer.wrong.map((path) => list.find(({ name }) => path === join(folder, name))!.name);
    };
    for (let round = 0; ; round++) {
      for (const file of source.files) {
        const how = await this.fetch(file, signal);
        if (how === 'stopped') return this.stopped('you');
        if (how !== 'done') return this.stopped(how);
      }
      this.set({ is: 'making' });
      const bad = await wrong(this.part, source.files);
      if (signal.aborted) return this.stopped('you');
      if (bad.length === 0) break;
      // Never used, and fetched once more: a byte lost on the way. Wrong again, it's what they have there.
      for (const name of bad) await rm(join(this.part, name), { force: true });
      if (round > 0) return this.stopped('wrong');
      this.set({ is: 'fetching', have: this.have(), total: this.total });
    }
    const still = await room();
    if (still) return still;
    await rm(made, { recursive: true, force: true });
    await mkdir(made);
    if (split) {
      const answer = await work({ op: 'split', from: join(this.part, split.from), graph: join(made, split.graph), data: join(made, split.data), gentle }, signal);
      if (signal.aborted) return this.stopped('you');
      if ('failed' in answer) {
        await rm(made, { recursive: true, force: true });
        return answer.failed === 'ENOSPC' || answer.failed === 'EDQUOT' ? { is: 'room', needs: extra + SPARE } : this.stopped('wrong');
      }
      const off = await wrong(made, files.filter(({ name }) => name === split.graph || name === split.data));
      if (signal.aborted) return this.stopped('you');
      if (off.length > 0) {
        await rm(made, { recursive: true, force: true });
        return this.stopped('wrong');
      }
    }
    for (const { name } of files) if (name !== split?.graph && name !== split?.data) await moved(join(this.part, name), join(made, name));
    // A folder there that isn't a whole model (a file taken out by hand) makes way.
    await rm(this.folder, { recursive: true, force: true });
    await moved(made, this.folder);
    await rm(this.part, { recursive: true, force: true }).catch(() => undefined);
    for (const id of this.deps.retired ?? RETIRED) for (const name of [id, `${id}.part`]) await this.away(name);
    return { is: 'ready' };
  }

  private async fetch({ name, size }: { name: string; size: number }, signal: AbortSignal): Promise<Fetched> {
    const { deps } = this;
    for (let tries = 0; ; tries++) {
      const have = this.sizeOf(name);
      if (have === size) return 'done';
      const before = this.have() - Math.min(have, size);
      const ready = await Promise.race([deps.ready().then(() => true, () => false), new Promise<false>((done) => signal.addEventListener('abort', () => done(false), { once: true }))]);
      if (signal.aborted) return 'stopped';
      let shown = -1;
      const how = !ready
        ? 'broke'
        : await fetchFile({
            url: deps.address(deps.model, name),
            path: join(this.part, name),
            size,
            // More than there can be isn't what's left of this one: all of it again.
            have: have > size ? 0 : have,
            ask: deps.ask,
            allowed: deps.allowed,
            signal,
            got: (there) => {
              // Once for each megabyte: every window hears of it.
              const at = Math.floor((before + there) / 1_000_000);
              if (at === shown || signal.aborted) return;
              shown = at;
              this.set({ is: 'fetching', have: before + there, total: this.total });
            },
          });
      // It gets on: another three. (Not for a byte or two.)
      if (this.sizeOf(name) - have >= GETS_ON) tries = 0;
      if (how !== 'broke' || tries >= AGAIN_MS.length) return how;
      await new Promise<void>((done) => {
        const timer = setTimeout(done, AGAIN_MS[tries]);
        signal.addEventListener('abort', () => (clearTimeout(timer), done()), { once: true });
      });
      if (signal.aborted) return 'stopped';
    }
  }

  /** It stops, and what there is of it stays: Chord quits, or dictation or the assistant is turned off. */
  stop(): Promise<void> {
    this.job?.abort();
    return this.busy;
  }

  /** You stopped it, or don't want what's left of it: nothing of it stays. */
  async cancel(): Promise<void> {
    if (this.ready) return;
    await this.stop();
    await this.takeAway(`${this.deps.model.id}.part`);
  }

  /** Every model here goes, once the engine has let go of it. False if it can't be had: the engine is still there. */
  async remove(): Promise<boolean> {
    if (this.removing) return false;
    this.removing = true;
    try {
      await this.stop();
      if (!(await this.deps.endEngine())) return false;
      const names = existsSync(this.deps.root) ? readdirSync(this.deps.root) : [];
      await this.takeAway(...names);
      return true;
    } finally {
      this.removing = false;
    }
  }

  private async takeAway(...names: string[]): Promise<void> {
    for (const name of names) await this.away(name);
    this.set(this.look());
  }

  /** Only a folder Chord makes by that name, never a link, and nothing else that's there. */
  private async away(name: string): Promise<void> {
    if (!OURS.test(name)) return;
    const path = join(this.deps.root, name);
    try {
      if (!lstatSync(path).isDirectory()) return;
    } catch {
      return;
    }
    // Windows may hold a file a moment after who had it is gone.
    await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }

  /** The engine couldn't load it. Is it the model? Then it goes, and the state says so; anything else leaves it as it is. Whether it was. */
  async suspect(): Promise<boolean> {
    if (!this.ready || this.job || this.removing) return false;
    const job = (this.job = new AbortController());
    let damaged = false;
    this.busy = (async () => {
      const answer = await this.deps.work({ op: 'check', files: this.deps.model.files.map(({ name, size, sha256 }) => ({ path: join(this.folder, name), size, sha256 })), gentle: this.deps.gentle }, job.signal);
      // Only a file that was read and isn't right: never one that couldn't be read now.
      if (job.signal.aborted || 'failed' in answer || answer.wrong.length === 0) return;
      damaged = await this.deps.endEngine();
      if (damaged) await this.away(this.deps.model.id);
    })().catch(() => undefined);
    await this.busy;
    if (this.job === job) this.job = null;
    if (damaged) this.set({ is: 'damaged' });
    return damaged;
  }
}
