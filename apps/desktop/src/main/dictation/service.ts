/**
 * Dictation in Chord's windows (S21; plan.md): the message box's one way in (`act`), and what ends a dictation from outside the box.
 * The session decides (session.ts); this gives it the microphone, the engine, the windows and the presses.
 *
 * Loaded at the first press, and not before: a launch pays for none of it (index.ts keeps the presses, press.ts).
 */
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { DICTATION_SETTINGS, dictationThreads, type DictationAction, type DictationKind } from '@chord/core';
import { SPEECH_TOKENS } from '@chord/core/speech-model';
import { speechModelFor } from '@chord/core/speech-models';
import { app, powerMonitor, shell } from 'electron';
import { send } from '../ipc';
import type { Proxies } from '../proxy';
import { QUIT_LIMIT_MS } from '../quit';
import type { AppWindow } from '../window';
import { DictationEngine, type EngineRun } from './engine';
import { lowMemory, memoryNow } from './memory';
import { openMicrophone } from './microphone';
import { modelFolder } from './model';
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
  /** *Tidy up what I say*. */
  tidies(): boolean;
  /** The other way to write is chosen, if its model is here; otherwise Settings is opened where it's chosen. */
  after(): void;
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

/** The engine for the model that's used now. One at a time: another model's starts once the last one's process has gone. */
class Engines {
  private now: { kind: DictationKind; engine: DictationEngine } | null = null;
  /** The last model's engine, while its process is still going. */
  private gone: Promise<unknown> | null = null;

  constructor(private readonly deps: DictationServiceDeps) {}

  /** The one that's made, if any. */
  get kind(): DictationKind | null {
    return this.now?.kind ?? null;
  }

  get(kind: DictationKind): DictationEngine {
    if (this.now?.kind === kind) return this.now.engine;
    void this.stop();
    const { deps } = this;
    const pinned = speechModelFor(kind);
    const folder = modelFolder(deps.models, kind);
    let tokens: readonly string[] | null = null;
    const engine = new DictationEngine(
      {
        start: (said, ended) => {
          const start = (tell: () => void) => startEnginePage({ app: deps.engine, model: { pinned, folder }, threads: dictationThreads(availableParallelism()), proxies: deps.proxies }, said, tell);
          return this.gone ? startAfter(this.gone, start, ended) : start(ended);
        },
        lowMemory: (loaded) => lowMemory(memoryNow(), loaded),
        words: (said) => toWords(said, (tokens ??= readTokens(readFileSync(join(folder, SPEECH_TOKENS), 'utf8')))),
      },
      pinned.live ? 'steps' : 'pieces',
    );
    this.now = { kind, engine };
    return engine;
  }

  stop(): Promise<unknown> {
    const { now } = this;
    this.now = null;
    if (now) {
      const { engine } = now;
      const stopped = engine.stop();
      // However long that takes: the next one's gigabyte waits for it, and its own limit says that it's too slow.
      const gone = Promise.all([this.gone, stopped.then((all) => (all ? undefined : engine.gone()))]).then(() => {
        if (this.gone === gone) this.gone = null;
      });
      this.gone = gone;
      return stopped;
    }
    return Promise.resolve();
  }
}

export class DictationService {
  /** *Write when I stop instead*: this dictation is written to its end first. */
  private letsFinish = false;

  private constructor(
    private readonly session: Dictation,
    private readonly engines: Engines,
    private readonly deps: DictationServiceDeps,
  ) {
    powerMonitor.on('lock-screen', () => session.lock());
    powerMonitor.on('suspend', () => session.sleep());
  }

  /** Null in a build without dictation (`Dictation.make`). */
  static make(deps: DictationServiceDeps): DictationService | null {
    const engines = new Engines(deps);
    let ended = () => {};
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
            on: deps.model() !== null,
            private: w.isPrivate,
            focused: w.window.isFocused() && contents.isFocused(),
          });
        },
        capture: (heard) => openMicrophone({ app: deps.microphone, proxies: deps.proxies }, heard),
        writer: () => engines.get(deps.model()!),
        tidies: deps.tidies,
        show: (place, sign) => {
          send(shellOf(place), 'dictation:sign', sign);
          if (sign.is === 'off' || sign.is === 'failed') ended();
        },
        put: (place, text, how, period) => {
          const contents = shellOf(place);
          if (deps.chat(place.window) !== place.chat) throw new Error('another chat is open');
          send(contents, 'dictation:words', { text, how, period });
        },
        takeBack: (place) => {
          if (deps.chat(place.window) === place.chat) send(shellOf(place), 'dictation:words', { text: '', how: 'back', period: false });
        },
      },
      { packaged: app.isPackaged },
    );
    if (!session) return null;
    const service = new DictationService(session, engines, deps);
    ended = () =>
      queueMicrotask(() => {
        if (!service.letsFinish) return;
        service.letsFinish = false;
        service.modelChanged();
      });
    return service;
  }

  act(windowId: string, action: DictationAction): Started | null {
    switch (action) {
      case 'start': {
        const chat = this.deps.chat(windowId);
        return chat === null ? 'no' : this.session.start({ window: windowId, chat });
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
        this.session.again(windowId);
        break;
      case 'after':
        // What you've said so far is written all the same.
        this.session.done(windowId);
        this.letsFinish = this.session.busy;
        this.deps.after();
        break;
      case 'settings': {
        const address = DICTATION_SETTINGS[process.platform];
        if (address) void shell.openExternal(address);
      }
    }
    return null;
  }

  /** A window's panel may show another chat now, or none: a dictation for the one before is over. */
  shown(windowId: string): void {
    this.session.moved(windowId, this.deps.chat(windowId));
  }

  blur(windowId: string): void {
    this.session.blur(windowId);
  }

  focus(windowId: string): void {
    this.session.focus(windowId);
  }

  /** Its window closed, or its shell crashed or loads again. */
  gone(windowId: string): void {
    this.session.cancel(windowId);
  }

  /** You may have chosen another model. If it's another than the one that writes, what's under way is over and the engine goes; with *Write when I stop instead* once it's over. */
  modelChanged(): void {
    if (this.engines.kind === null || this.engines.kind === this.deps.model()) return;
    if (this.letsFinish && this.session.busy) return;
    this.session.cancelAll();
    void this.engines.stop();
  }

  /** Ctrl+. / ⌘. */
  stopAll(): void {
    this.session.cancelAll();
  }

  /** Over at once: the microphone closed, the sound wiped, nothing written down, and none starts. Resolves once the engine's process is gone. */
  quit(): Promise<unknown> {
    this.session.quit();
    // A page may have kept Chord open after all.
    setTimeout(() => this.session.stay(), QUIT_MS).unref();
    return this.engines.stop();
  }
}

/** Longer than a quit takes: its parts' limit (quit.ts), then chord-data's own 2 s. */
const QUIT_MS = QUIT_LIMIT_MS + 2500;
