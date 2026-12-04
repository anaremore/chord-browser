/**
 * Chord's two speech models on this computer (S21 slice 4; threat-checklist.md, D1 to D22): what's known of each, and what you may do with
 * it. One is fetched at a time, and only the one you asked for. Once it's here it's the one that's used, since you asked for it.
 */
import { statfs } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { DICTATION_KINDS, type DictationKind, type SpeechModelAction, type SpeechModelStates } from '@chord/core';
import { speechModelFor, type SpeechModel } from '@chord/core/speech-models';
import { session } from 'electron';
import type { Proxies } from '../proxy';
import { askIn } from './ask';
import { ofHuggingFace, type Ask } from './fetch-file';
import type { ModelAnswer, ModelJob } from './model-job';
import { tidyModels } from './model-files';
import { ModelStore } from './model-store';

export interface SpeechModelsDeps {
  /** `speech-models`, in the profile folder. */
  root: string;
  /** The worker's built file (out/main/speech-model.js). */
  worker: string;
  /** Whether this model writes down a dictation now, in any window. */
  writes(kind: DictationKind): boolean;
  /** Ends its engine, and resolves once its process has gone, with whether it did. */
  endEngine(kind: DictationKind): Promise<boolean>;
  /** One you asked for is here. `first`: the other isn't. */
  here(kind: DictationKind, first: boolean): void;
  /** You took one away. */
  removed(kind: DictationKind): void;
  changed(): void;
  model?(kind: DictationKind): SpeechModel;
  /** Runs one job with the files: a thread of its own, unless a test does it. */
  work?(job: ModelJob, signal: AbortSignal, did: (bytes: number) => void): Promise<ModelAnswer>;
  /** Where the files are, and the request. Hugging Face, through Chord's own; a test has its own server. */
  source: SpeechSource;
}

export interface SpeechSource {
  address(model: SpeechModel, file: string): string;
  allowed(url: string): boolean;
  ready(): Promise<void>;
  ask: Ask;
}

/** At one commit, so the address never means another file. */
const address = ({ source: { repository, commit } }: SpeechModel, file: string): string => `https://huggingface.co/${repository}/resolve/${commit}/${file}`;

/** Hugging Face, in a session that keeps nothing. `test`: a server of this computer's instead (development builds only). */
export function speechSource(proxies: Proxies, test?: string): SpeechSource {
  const ses = session.fromPartition('chord-speech-models', { cache: false });
  ses.setSpellCheckerEnabled(false);
  return {
    address: test ? (_model, file) => `${test}/${file}` : address,
    allowed: test ? (url) => url.startsWith(test) : ofHuggingFace,
    // Before each request: the proxy may have changed since the last.
    ready: async () => void (await proxies.ready(ses)),
    ask: askIn(ses),
  };
}

/** One job in a thread of its own, ended by the signal. */
export function workIn(path: string, job: ModelJob, signal: AbortSignal, did: (bytes: number) => void): Promise<ModelAnswer> {
  return new Promise((resolve) => {
    const worker = new Worker(path, { name: 'Speech model', workerData: job, resourceLimits: { maxOldGenerationSizeMb: 256 } });
    let answer: ModelAnswer = { failed: 'it ended' };
    const end = () => void worker.terminate();
    signal.addEventListener('abort', end, { once: true });
    if (signal.aborted) end();
    worker.on('message', (message: ModelAnswer | { did: number }) => {
      if ('did' in message) did(message.did);
      else answer = message;
    });
    worker.once('error', (error) => void (answer = { failed: error.message }));
    // Once it has gone, and its files are closed.
    worker.once('exit', () => {
      signal.removeEventListener('abort', end);
      resolve(answer);
    });
  });
}

/** Few processors: the work gives way to everything else. */
const FEW = 4;

export class SpeechModels {
  private readonly stores: Record<DictationKind, ModelStore>;
  private quitting = false;
  /** Asked for, and not here yet. */
  private readonly wanted = new Set<DictationKind>();

  constructor(private readonly deps: SpeechModelsDeps) {
    const make = (kind: DictationKind): ModelStore =>
      new ModelStore({
        root: deps.root,
        model: (deps.model ?? speechModelFor)(kind),
        ...deps.source,
        work: deps.work ?? ((job, signal, did) => workIn(deps.worker, job, signal, did)),
        free: async (folder) => {
          const { bavail, bsize } = await statfs(folder);
          return bavail * bsize;
        },
        gentle: availableParallelism() <= FEW,
        endEngine: () => deps.endEngine(kind),
        changed: () => {
          if (this.stores[kind].ready && this.wanted.delete(kind)) deps.here(kind, !DICTATION_KINDS.some((other) => other !== kind && this.stores[other].ready));
          deps.changed();
        },
      });
    this.stores = { live: make('live'), after: make('after') };
    void tidyModels(deps.root);
  }

  get states(): SpeechModelStates {
    return { live: this.stores.live.state, after: this.stores.after.state };
  }

  private get fetching(): DictationKind | undefined {
    return DICTATION_KINDS.find((kind) => ['fetching', 'making'].includes(this.stores[kind].state.is));
  }

  /** What you asked for, with a press of yours (service.ts). Nothing that can't be now is done. */
  async act(kind: DictationKind, action: SpeechModelAction): Promise<void> {
    const store = this.stores[kind];
    switch (action) {
      case 'download':
        if (this.quitting || this.fetching) return;
        this.wanted.add(kind);
        return store.start();
      case 'cancel':
        this.wanted.delete(kind);
        return store.cancel();
      case 'remove': {
        if (this.deps.writes(kind)) return;
        const was = store.ready;
        this.wanted.delete(kind);
        if ((await store.remove()) && was) this.deps.removed(kind);
      }
    }
  }

  /** What's on disk may have been changed by hand. */
  lookAgain(): void {
    for (const kind of DICTATION_KINDS) this.stores[kind].lookAgain();
  }

  /** Dictation or the assistant is turned off: it stops, and what there is stays. */
  async stop(): Promise<void> {
    await Promise.all(DICTATION_KINDS.map((kind) => this.stores[kind].stop()));
  }

  /** Chord quits: the same, and none starts any more. */
  quit(): Promise<void> {
    this.quitting = true;
    return this.stop();
  }

  /** It doesn't quit after all. */
  stay(): void {
    this.quitting = false;
  }

  /** The engine couldn't load it: if it was changed or damaged it's gone now. Whether it was. */
  suspect(kind: DictationKind): Promise<boolean> {
    return this.stores[kind].suspect();
  }
}
