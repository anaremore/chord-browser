/**
 * The speech model on this computer (S21 slice 4; docs/decisions/S21-dictation/threat-checklist.md, D1 to D19): fetched when you say so,
 * checked, made ready, there at once or not at all, and removed. One for each model in the whole app; every window shows the same.
 *
 * On disk, in `speech-models/`: `<id>` is a model that's whole and right, and nothing is ever written in it. `<id>.part` is one on its way: the
 * published files, and what's made of them in `made`, which becomes `<id>` by one rename. So Chord killed at any moment leaves a
 * model, or something to go on from, and nothing between.
 *
 * - **It goes on only when you say so,** after a quit too: what a launch does is one look at what's there.
 * - **A broken connection** is tried again three times while Chord is open. Then it's stopped, and waits for you.
 * - **It's taken away all at once** (model-files.ts), and nothing starts meanwhile. What's said is what's there then, whether it went or not.
 * - **An older Chord leaves what it doesn't know,** so going back to one never costs a download. A newer one that brings another model knows
 *   the older ones' ids (`RETIRED`), and takes them away once its own is there. *Remove* takes away this model, and those.
 */
import { lstatSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { SpeechModelState as ModelState, SpeechStoppedWhy as StoppedWhy } from '@chord/core';
import { speechDownload, type SpeechModel } from '@chord/core/speech-models';
import { fetchFile, SILENT_MS, type Ask, type Fetched } from './fetch-file';
import { deleted, hasModel, kindOf, moved, takeAway } from './model-files';
import type { ModelAnswer, ModelJob } from './model-job';

/** Models an earlier Chord used: theirs to take away, once this one's is there. */
const RETIRED: readonly string[] = [];

/** Left free on the disk, whatever the model takes. */
const SPARE = 200_000_000;
/** How long it waits before each new try. */
export const AGAIN_MS = [2000, 10_000, 30_000];

/** As much as this in one go, and the tries before don't count. */
export const GETS_ON = 5_000_000;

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
  /** Runs one job in a worker of its own, ended by the signal. `did`: so many more bytes have been gone through. */
  work(job: ModelJob, signal: AbortSignal, did: (bytes: number) => void): Promise<ModelAnswer>;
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

/** Nothing of what's written goes through a link: one that's there, or anything else that isn't Chord's own, makes way. */
async function ours(path: string, kind: 'folder' | 'file'): Promise<void> {
  const is = kindOf(path);
  if (is !== null && is !== kind) await deleted(path);
}

export class ModelStore {
  private now: ModelState | null = null;
  private job: AbortController | null = null;
  /** What's under way, to wait for: a fetch, or a removal. */
  private busy: Promise<void> = Promise.resolve();
  private taking = false;

  constructor(private readonly deps: ModelStoreDeps) {}

  /** The finished model's folder. */
  get folder(): string {
    return join(this.deps.root, this.deps.model.id);
  }
  private get part(): string {
    return `${this.folder}.part`;
  }
  private get retired(): readonly string[] {
    return this.deps.retired ?? RETIRED;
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

  /** Looks once more, if nothing is going on and what was said last is only what was there. */
  lookAgain(): void {
    if (this.job || this.taking || !this.now || !['none', 'ready'].includes(this.now.is)) return;
    const now = this.look();
    if (now.is !== this.now.is) this.now = now;
  }

  /** What's on disk, by names and sizes alone: what's in a finished one is checked as it's loaded (the engine's worker). */
  private look(): ModelState {
    if (hasModel(this.folder)) return { is: 'ready' };
    const have = this.have();
    return have > 0 ? { is: 'stopped', why: 'you', have, total: this.total } : { is: 'none' };
  }

  /** How much of one is there. A link's isn't. */
  private sizeOf(name: string): number {
    try {
      const at = lstatSync(join(this.part, name));
      return at.isFile() ? at.size : 0;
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
    if (this.job || this.taking || is === 'ready' || is === 'fetching' || is === 'making') return;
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
        // Being taken away: what's there after that is said.
        if (!this.taking) this.set(state);
      });
  }

  private stopped(why: StoppedWhy): ModelState {
    return { is: 'stopped', why, have: this.have(), total: this.total };
  }

  private async run(signal: AbortSignal): Promise<ModelState> {
    const { model, work, gentle } = this.deps;
    const { source, split, files } = model;
    await ours(this.part, 'folder');
    await mkdir(this.part, { recursive: true });
    const made = join(this.part, 'made');
    // What's made is there beside what it's made of, for a moment.
    const result = split ? files.filter(({ name }) => name === split.graph || name === split.data) : [];
    const extra = result.reduce((sum, { size }) => sum + size, 0);
    /** What's missing of it, and what's made beside it. Once all of it is here, only that. */
    const full = (needs = this.total - this.have() + extra + SPARE): ModelState => ({ is: 'room', needs, have: this.have() });
    const room = async (): Promise<ModelState | null> => {
      const state = full();
      return state.is === 'room' && (await this.deps.free(this.part)) < state.needs ? state : null;
    };
    // Made by a start that was ended: it's made again, so it isn't in the way of that.
    await deleted(made);
    const short = await room();
    if (short) return short;
    /** Checked, split, and what came of it checked. */
    const all = [...source.files, ...source.files.filter(({ name }) => name === split?.from), ...result].reduce((sum, { size }) => sum + size, 0);
    let through = 0;
    const did = (bytes: number) => {
      through += bytes;
      const done = Math.min(1, Math.floor((100 * through) / all) / 100);
      if (!signal.aborted && this.now?.is === 'making' && this.now.done !== done) this.set({ is: 'making', done });
    };
    const expected = (folder: string, list: readonly { name: string; size: number; sha256: string }[]) => list.map(({ name, size, sha256 }) => ({ path: join(folder, name), size, sha256 }));
    const wrong = async (folder: string, list: readonly { name: string; size: number; sha256: string }[]) => {
      const answer = await work({ op: 'check', files: expected(folder, list), gentle }, signal, did);
      if ('failed' in answer) throw new Error(answer.failed);
      return answer.wrong.map((path) => list.find(({ name }) => path === join(folder, name))!.name);
    };
    for (let round = 0; ; round++) {
      for (const file of source.files) {
        const how = await this.fetched(file, signal);
        if (how === 'stopped') return this.stopped('you');
        if (how === 'full') return full();
        if (how !== 'done') return this.stopped(how);
      }
      through = 0;
      this.set({ is: 'making', done: 0 });
      const bad = await wrong(this.part, source.files);
      if (signal.aborted) return this.stopped('you');
      if (bad.length === 0) break;
      // Never used, and fetched once more: a byte lost on the way. Wrong again, it's what they have there.
      for (const name of bad) await deleted(join(this.part, name));
      if (round > 0) return this.stopped('wrong');
      this.set({ is: 'fetching', have: this.have(), total: this.total });
    }
    const still = await room();
    if (still) return still;
    await mkdir(made);
    if (split) {
      const answer = await work({ op: 'split', from: join(this.part, split.from), graph: join(made, split.graph), data: join(made, split.data), gentle }, signal, did);
      if (signal.aborted) return this.stopped('you');
      if ('failed' in answer) {
        await deleted(made);
        return answer.failed === 'ENOSPC' || answer.failed === 'EDQUOT' ? full(extra + SPARE) : this.stopped('wrong');
      }
      const off = await wrong(made, result);
      if (signal.aborted) return this.stopped('you');
      if (off.length > 0) {
        await deleted(made);
        return this.stopped('wrong');
      }
    }
    for (const { name } of files) if (name !== split?.graph && name !== split?.data) await moved(join(this.part, name), join(made, name));
    // A folder there that isn't a whole model (a file taken out by hand) makes way.
    await ours(this.folder, 'folder');
    await this.away(model.id);
    await moved(made, this.folder);
    // It's here: what can't be taken away now is the next start's (tidyModels).
    for (const name of [`${model.id}.part`, ...this.retired.flatMap((id) => [id, `${id}.part`])]) await this.away(name).catch(() => undefined);
    return { is: 'ready' };
  }

  private async fetched({ name, size }: { name: string; size: number }, signal: AbortSignal): Promise<Fetched | 'proxy'> {
    const { deps } = this;
    for (let tries = 0; ; tries++) {
      await ours(join(this.part, name), 'file');
      const have = this.sizeOf(name);
      if (have === size) return 'done';
      const before = this.have() - Math.min(have, size);
      // A set proxy that can't be: it's waited for as long as a server may say nothing.
      let late: ReturnType<typeof setTimeout> | undefined;
      const ready = await Promise.race([
        deps.ready().then(() => true, () => false),
        new Promise<false>((done) => {
          late = setTimeout(() => done(false), SILENT_MS);
          signal.addEventListener('abort', () => done(false), { once: true });
        }),
      ]);
      clearTimeout(late);
      if (signal.aborted) return 'stopped';
      let shown = -1;
      const how = !ready
        ? 'proxy'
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
      if ((how !== 'broke' && how !== 'proxy') || tries >= AGAIN_MS.length) return how;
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

  /** Takes something away once what's under way has stopped. Nothing starts meanwhile; then what's there is said, also if it wouldn't go. */
  private take(what: () => Promise<void>, after: (state: ModelState) => ModelState): Promise<void> {
    this.taking = true;
    const stopped = this.stop();
    const took = async () => {
      await stopped;
      await what().catch((error: unknown) => console.error('[chord] the speech model couldn’t be taken away:', (error as NodeJS.ErrnoException).code));
      this.taking = false;
      this.set(after(this.look()));
    };
    return (this.busy = took());
  }

  /** You stopped it, or don't want what's left of it: nothing of it stays. */
  async cancel(): Promise<void> {
    if (this.taking) return this.busy;
    if (this.ready) return;
    await this.take(() => this.away(`${this.deps.model.id}.part`), (state) => state);
  }

  /** It goes, whole or half done, once the engine has let go of it. Whether it did: the engine may still be there, or the system holds a file. */
  async remove(): Promise<boolean> {
    if (this.taking) return false;
    await this.take(
      async () => {
        if (!(await this.deps.endEngine())) return;
        for (const id of [this.deps.model.id, ...this.retired]) for (const name of [id, `${id}.part`]) await this.away(name);
      },
      (state) => (state.is === 'ready' ? { is: 'ready', stays: true } : state),
    );
    return !this.ready;
  }

  private away(name: string): Promise<void> {
    return takeAway(this.deps.root, name);
  }

  /** The engine couldn't load it. Is it the model? Then it goes, and the state says so; anything else leaves it as it is. Whether it was. */
  async suspect(): Promise<boolean> {
    if (!this.ready || this.job || this.taking) return false;
    const job = (this.job = new AbortController());
    let damaged = false;
    this.busy = (async () => {
      const answer = await this.deps.work({ op: 'check', files: this.deps.model.files.map(({ name, size, sha256 }) => ({ path: join(this.folder, name), size, sha256 })), gentle: this.deps.gentle }, job.signal, () => undefined);
      // Only a file that was read and isn't right: never one that couldn't be read now.
      if (job.signal.aborted || 'failed' in answer || answer.wrong.length === 0) return;
      if (!(await this.deps.endEngine())) return;
      await this.away(this.deps.model.id);
      // (A link isn't Chord's to take away.)
      damaged = !hasModel(this.folder);
    })().catch(() => undefined);
    await this.busy;
    if (this.job === job) this.job = null;
    if (damaged && !this.taking) this.set({ is: 'damaged' });
    return damaged;
  }
}
