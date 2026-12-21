/**
 * Dictation in Chord's windows (S21; plan.md): the message box's one way in (`act`), and what ends a dictation from outside the box.
 * The session decides (session.ts); this gives it the microphone, the engine, the windows and the presses.
 *
 * Loaded at the first press, and not before: a launch pays for none of it (index.ts keeps the presses, press.ts).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { DICTATION_KINDS, DICTATION_SETTINGS, dictationThreads, type DictationAction, type DictationKind, type DictationSign, type LateWords, type SpeechModelAction, type SpeechModelStates } from '@chord/core';
import { SPEECH_TOKENS } from '@chord/core/speech-model';
import { NEMOTRON, PARAKEET, type SpeechModel } from '@chord/core/speech-models';
import { app, powerMonitor, shell, type WebContents } from 'electron';
import { send } from '../ipc';
import type { Proxies } from '../proxy';
import { QUIT_LIMIT_MS } from '../quit';
import type { AppWindow } from '../window';
import { DictationEngine, type EngineRun } from './engine';
import { lowMemory, memoryNow, TO_LOAD } from './memory';
import { openMicrophone } from './microphone';
import { modelFolder } from './model';
import { SpeechModels, speechSource } from './models';
import { startEnginePage } from './page';
import { mayStart, type Presses } from './press';
import { Dictation, type DictationPlace, type Started } from './session';
import { readTokens, toWords } from './words';

export interface DictationServiceDeps {
  proxies: Proxies;
  presses: Presses;
  window(id: string): AppWindow | undefined;
  /** The chat a window's message box writes to; null when there's no box to dictate in. */
  chat(windowId: string): string | null;
  /** The models' folder, and the one that's used now; null when there's none. */
  models: string;
  model(): DictationKind | null;
  /** The one you want. Till it's here, the other may be used. */
  wants(): DictationKind;
  /** *Tidy up what I say*. */
  tidies(): boolean;
  /** Words that were written down once their box had gone: they go at the end of this chat's unsent text. */
  keep(chat: string, words: LateWords): void;
  /** The same, and not all of it could be. */
  lost(windowId: string, why: 'engine' | 'memory'): void;
  /** You chose this way to write. */
  choose(kind: DictationKind): void;
  /** One you asked for has come: it's your choice, and you're told. `first`: the other isn't here. */
  here(kind: DictationKind, first: boolean): void;
  /** You took this one away: if the other is here, that's your choice now. */
  removed(kind: DictationKind): void;
  /** Something about the models changed, or whether you're dictating. */
  changed(): void;
  /** Settings → Assistant → Dictation, where they're chosen. */
  choices(): void;
  /** The assistant and dictation are on. */
  on(): boolean;
  /** The models' worker, in the app. */
  worker: string;
  /** A test's own server and models (development builds only). */
  test?: { origin: string; models: Readonly<Record<DictationKind, SpeechModel>> };
  /** The folders with the pages' own files, in the app. */
  engine: string;
  microphone: string;
}

/** One that starts once `gone` has settled: the last one's process, with its gigabyte. Told to end before that, it never starts. */
function startAfter(gone: Promise<unknown>, start: (ended: () => void) => EngineRun, ended: () => void): EngineRun {
  let run: EngineRun | null = null;
  let over = false;
  void gone.then(() => {
    if (over) ended();
    else run = start(ended);
  });
  return {
    send: (piece) => run!.send(piece),
    forget: () => run?.forget(),
    end: () => {
      over = true;
      run?.end();
    },
  };
}

/** How long a model's removal waits for its engine's process to be gone. */
const LEAVES_MS = 5000;

/** The engine for the model that's used now. One at a time: another model's starts once the last one's process has gone. */
class Engines {
  private now: { kind: DictationKind; engine: DictationEngine } | null = null;
  /** Each model's last engine, while its process is still going. */
  private readonly leaving = new Map<DictationKind, Promise<void>>();

  constructor(
    private readonly deps: DictationServiceDeps,
    /** This model may be damaged. */
    private readonly suspect: (kind: DictationKind) => void,
  ) {}

  /** The one that's made, if any. */
  get kind(): DictationKind | null {
    return this.now?.kind ?? null;
  }

  get(kind: DictationKind): DictationEngine {
    if (this.now?.kind === kind) return this.now.engine;
    void this.stop();
    const { deps } = this;
    const pinned = (deps.test?.models ?? { live: NEMOTRON, after: PARAKEET })[kind];
    const folder = modelFolder(deps.models, kind);
    let tokens: readonly string[] | null = null;
    const engine = new DictationEngine(
      {
        start: (said, ended) => {
          const start = (tell: () => void) => startEnginePage({ app: deps.engine, model: { pinned, folder }, threads: dictationThreads(availableParallelism()), proxies: deps.proxies }, said, tell);
          return this.leaving.size > 0 ? startAfter(Promise.all(this.leaving.values()), start, ended) : start(ended);
        },
        lowMemory: (loaded) => lowMemory(memoryNow(), loaded),
        cant: () => this.suspect(kind),
        words: (said) => {
          if (!tokens) {
            let list: Buffer;
            try {
              list = readFileSync(join(folder, SPEECH_TOKENS));
            } catch {
              this.suspect(kind);
              return null;
            }
            // The engine's worker checks what it loads, and this is main's own: with another list it would write other words.
            if (createHash('sha256').update(list).digest('hex') !== pinned.files.find(({ name }) => name === SPEECH_TOKENS)!.sha256) {
              this.suspect(kind);
              return null;
            }
            tokens = readTokens(list.toString('utf8'));
          }
          return toWords(said, tokens);
        },
      },
      pinned.live ? 'steps' : 'pieces',
    );
    this.now = { kind, engine };
    return engine;
  }

  /** This model's engine, for its files to be taken away: whether its process is gone. (The other model's has none of them open.) */
  async end(kind: DictationKind): Promise<boolean> {
    if (this.now?.kind === kind) void this.stop();
    const leaving = this.leaving.get(kind);
    if (!leaving) return true;
    let late: ReturnType<typeof setTimeout> | undefined;
    const gone = await Promise.race([leaving.then(() => true), new Promise<false>((done) => (late = setTimeout(() => done(false), LEAVES_MS)))]);
    clearTimeout(late);
    return gone;
  }

  stop(): Promise<unknown> {
    const { now } = this;
    this.now = null;
    if (!now) return Promise.resolve();
    const { engine, kind } = now;
    const stopped = engine.stop();
    // However long that takes: the next one's gigabyte waits for it, and its own limit says that it's too slow.
    const own = Promise.all([this.leaving.get(kind), stopped.then((all) => (all ? undefined : engine.gone()))]).then(() => {
      if (this.leaving.get(kind) === own) this.leaving.delete(kind);
    });
    this.leaving.set(kind, own);
    return stopped;
  }
}

export class DictationService {
  /** Something of a dictation is shown: it's going on, or has failed and can be tried again. */
  private open = false;
  /** The card has said that the model you want was damaged, and is gone. Till it's here again, the other is used. */
  private toldDamaged = false;

  private constructor(
    private readonly session: Dictation,
    private readonly engines: Engines,
    private readonly models: SpeechModels,
    private readonly deps: DictationServiceDeps,
  ) {
    powerMonitor.on('lock-screen', () => session.lock());
    powerMonitor.on('suspend', () => session.sleep());
  }

  /** Null in a build without dictation (`Dictation.make`). */
  static make(deps: DictationServiceDeps): DictationService | null {
    const engines = new Engines(deps, (kind) => void models.suspect(kind));
    let shown = (_sign: DictationSign) => {};
    const shellOf = (place: DictationPlace) => {
      const contents = deps.window(place.window)?.shell.webContents;
      // The session ends a dictation whose sign can't be shown.
      if (!contents || contents.isDestroyed()) throw new Error('its window has gone');
      return contents;
    };
    const session = Dictation.make(
      {
        may: (place) => {
          const w = deps.window(place.window);
          const contents = w?.shell.webContents;
          if (!w || !contents || contents.isDestroyed()) return false;
          return mayStart({
            pressed: deps.presses.take(contents),
            on: deps.on() && deps.model() !== null,
            private: w.isPrivate,
            focused: w.window.isFocused() && contents.isFocused(),
          });
        },
        capture: (heard) => openMicrophone({ app: deps.microphone, proxies: deps.proxies }, heard),
        // One that's still written down without its box has its engine to the end, whatever you chose since.
        writer: () => {
          const kind = (session?.writes ? engines.kind : null) ?? deps.model();
          if (kind === null) throw new Error('there’s no speech model');
          return engines.get(kind);
        },
        tidies: deps.tidies,
        // You've chosen the other already, and it isn't here yet.
        saysSlow: () => deps.wants() === 'live',
        show: (place, sign) => {
          try {
            send(shellOf(place), 'dictation:sign', sign);
          } finally {
            // Also for a window that has gone: it's over there all the same.
            shown(sign);
            // Whether you're dictating decides what can be removed.
            if (sign.is !== 'listening' && sign.is !== 'working') deps.changed();
          }
        },
        put: (place, text, how, period, n = 0) => {
          const contents = shellOf(place);
          if (deps.chat(place.window) !== place.chat) throw new Error('another chat is open');
          send(contents, 'dictation:words', { text, how, period, n });
        },
        coming: () => DICTATION_KINDS.some((kind) => ['fetching', 'making'].includes(models.states[kind].is)),
        takeBack: (place) => {
          if (deps.chat(place.window) === place.chat) send(shellOf(place), 'dictation:words', { text: '', how: 'back', period: false, n: 0 });
        },
        keep: (place, words) => deps.keep(place.chat, words),
        lost: (place, why) => deps.lost(place.window, why),
        // What waited for it: another model, and *Remove*.
        rested: () => {
          deps.changed();
          queueMicrotask(() => service.modelChanged());
        },
      },
      { packaged: app.isPackaged },
    );
    if (!session) return null;
    const models: SpeechModels = new SpeechModels({
      root: deps.models,
      worker: deps.worker,
      writes: (kind) => service.writing === kind,
      endEngine: (kind) => engines.end(kind),
      here: (kind, first) => {
        deps.here(kind, first);
        session.arrived();
      },
      removed: deps.removed,
      changed: deps.changed,
      source: speechSource(deps.proxies, deps.test?.origin),
      ...(deps.test && { model: (kind: DictationKind) => deps.test!.models[kind] }),
    });
    const service: DictationService = new DictationService(session, engines, models, deps);
    shown = ({ is }) => {
      service.open = is !== 'off';
      // Another model was chosen meanwhile: now.
      if (!service.open) queueMicrotask(() => service.modelChanged());
    };
    return service;
  }

  /** The box's card is shown, for the model you want. The press that did it is used up, here and in the preload: it downloads nothing. */
  private card(windowId: string): 'model' {
    this.toldDamaged = this.wantsDamaged();
    const shell = this.deps.window(windowId)?.shell.webContents;
    if (shell) this.deps.presses.take(shell);
    return 'model';
  }

  /** There's no model to write it down with, or the one you want was damaged, and you haven't been told. */
  private needsCard(): boolean {
    this.toldDamaged &&= this.wantsDamaged();
    return (this.wantsDamaged() && !this.toldDamaged) || this.deps.model() === null;
  }

  private wantsDamaged(): boolean {
    return this.modelStates[this.deps.wants()].is === 'damaged';
  }

  /** `model`: the box's card is shown (`card`). */
  act(windowId: string, action: DictationAction): Started | 'model' | null {
    switch (action) {
      case 'start': {
        const chat = this.deps.chat(windowId);
        if (chat === null) return 'no';
        return this.needsCard() ? this.card(windowId) : this.session.start({ window: windowId, chat });
      }
      case 'done':
        this.session.done(windowId);
        break;
      case 'letGo':
        this.session.letGo(windowId);
        break;
      case 'cancel':
        this.session.cancel(windowId);
        break;
      case 'again':
        // It was damaged, and is gone: the card says so, and gets it again.
        if (this.deps.model() === null && this.session.waits(windowId)) return this.card(windowId);
        this.session.again(windowId);
        break;
      case 'after':
        // What you've said so far is written all the same.
        this.session.chose(windowId);
        this.session.done(windowId);
        this.deps.choose('after');
        if (this.deps.model() !== 'after') return this.card(windowId);
        break;
      case 'settings': {
        const address = DICTATION_SETTINGS[process.platform];
        if (address) void shell.openExternal(address);
        break;
      }
      case 'choices':
        this.deps.choices();
    }
    return null;
  }

  get modelStates(): SpeechModelStates {
    return this.models.states;
  }

  /** You're dictating, in some window: the model that writes it down. */
  get writing(): DictationKind | null {
    return this.session.writes ? this.engines.kind : null;
  }

  /** How much memory loading one takes, when there isn't that much free. */
  get short(): number | null {
    return this.engines.kind === null && lowMemory(memoryNow(), false) ? TO_LOAD : null;
  }

  /** The card or Settings is opened: a model's folder may have been deleted by hand, or put there. */
  lookAgain(): void {
    this.models.lookAgain();
  }

  /** The card or Settings asked for something to be done with a model. Fetching one takes a press of yours there, and so does removing one, which costs that again (`yours`: the preload's, for one main didn't hear). Whether it counted. */
  async model(asker: WebContents, isPrivate: boolean, kind: DictationKind, action: SpeechModelAction, yours = false): Promise<boolean> {
    if (action !== 'cancel') {
      const heard = this.deps.presses.take(asker);
      if (!heard && !yours) return false;
    }
    if (action === 'download' && (isPrivate || !this.deps.on())) return false;
    await this.models.act(kind, action);
    return true;
  }

  /** The assistant or dictation is off now. */
  off(): void {
    this.session.cancelAll();
    void this.models.stop();
    void this.engines.stop();
  }

  /** A window's panel may show another chat now, or none: a dictation for the one before is done. */
  shown(windowId: string): void {
    this.session.moved(windowId, this.deps.chat(windowId));
  }

  blur(windowId: string): void {
    this.session.blur(windowId);
  }

  focus(windowId: string): void {
    this.session.focus(windowId);
  }

  /** The box has saved its text with the words that went there as you talk, as far as number `n`. */
  has(windowId: string, n: number): void {
    this.session.has(windowId, n);
  }

  /** Its window closed, or its shell crashed or loads again. */
  gone(windowId: string): void {
    this.session.gone(windowId);
  }

  /** Another model may be used from now on: you chose it, or it has just come. A dictation that's under way is written to its end first, and one that failed can be tried again. */
  modelChanged(): void {
    if (this.open || this.session.writes || this.engines.kind === null || this.engines.kind === this.deps.model()) return;
    void this.engines.stop();
  }

  /** Ctrl+. / ⌘. */
  stopAll(): void {
    this.session.stop();
  }

  /** Over at once: the microphone closed, the sound wiped, nothing written down, and none starts. Resolves once the engine's process is gone. */
  quit(): Promise<unknown> {
    this.session.quit();
    // A page may have kept Chord open after all.
    setTimeout(() => {
      this.session.stay();
      this.models.stay();
    }, QUIT_MS).unref();
    return Promise.all([this.models.quit(), this.engines.stop()]);
  }
}

/** Longer than a quit takes: its parts' limit (quit.ts), then chord-data's own 2 s. */
const QUIT_MS = QUIT_LIMIT_MS + 2500;
