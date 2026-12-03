/**
 * Dictation in Chord's windows (S21; plan.md): the message box's one way in (`act`), and what ends a dictation from outside the box.
 * The session decides (session.ts); this gives it the microphone, the engine, the windows and the presses.
 *
 * Loaded at the first press, and not before: a launch pays for none of it (index.ts keeps the presses, press.ts).
 */
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { DICTATION_SETTINGS, dictationThreads, type DictationAction } from '@chord/core';
import { SPEECH_TOKENS } from '@chord/core/speech-model';
import { app, powerMonitor, shell } from 'electron';
import { send } from '../ipc';
import type { Proxies } from '../proxy';
import { QUIT_LIMIT_MS } from '../quit';
import type { AppWindow } from '../window';
import { DictationEngine } from './engine';
import { lowMemory, memoryNow } from './memory';
import { openMicrophone } from './microphone';
import { hasModel } from './model';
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
  /** The model's folder. */
  model: string;
  /** The folders with the pages' own files, in the app. */
  engine: string;
  microphone: string;
}

export class DictationService {
  private constructor(
    private readonly session: Dictation,
    private readonly engine: DictationEngine,
    private readonly deps: DictationServiceDeps,
  ) {
    powerMonitor.on('lock-screen', () => session.lock());
    powerMonitor.on('suspend', () => session.sleep());
  }

  /** Null in a build without dictation (`Dictation.make`). */
  static make(deps: DictationServiceDeps): DictationService | null {
    let tokens: readonly string[] | null = null;
    const engine = new DictationEngine({
      start: (said, ended) => startEnginePage({ app: deps.engine, model: deps.model, threads: dictationThreads(availableParallelism()), proxies: deps.proxies }, said, ended),
      lowMemory: (loaded) => lowMemory(memoryNow(), loaded),
      words: (said) => toWords(said, (tokens ??= readTokens(readFileSync(join(deps.model, SPEECH_TOKENS), 'utf8')))),
    });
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
            on: hasModel(deps.model),
            private: w.isPrivate,
            focused: w.window.isFocused() && contents.isFocused(),
          });
        },
        capture: (heard) => openMicrophone({ app: deps.microphone, proxies: deps.proxies }, heard),
        writer: () => engine,
        show: (place, sign) => send(shellOf(place), 'dictation:sign', sign),
        put: (place, text) => {
          const contents = shellOf(place);
          if (deps.chat(place.window) !== place.chat) throw new Error('another chat is open');
          send(contents, 'dictation:words', { text });
        },
      },
      { packaged: app.isPackaged },
    );
    return session && new DictationService(session, engine, deps);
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

  /** Ctrl+. / ⌘. */
  stopAll(): void {
    this.session.cancelAll();
  }

  /** Over at once: the microphone closed, the sound wiped, nothing written down, and none starts. Resolves once the engine's process is gone. */
  quit(): Promise<unknown> {
    this.session.quit();
    // A page may have kept Chord open after all.
    setTimeout(() => this.session.stay(), QUIT_MS).unref();
    return this.engine.stop();
  }
}

/** Longer than a quit takes: its parts' limit (quit.ts), then chord-data's own 2 s. */
const QUIT_MS = QUIT_LIMIT_MS + 2500;
