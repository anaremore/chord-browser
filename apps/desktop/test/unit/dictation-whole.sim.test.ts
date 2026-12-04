/**
 * A dictation from the press to the box (S21), with the real service, session and engine queue, in random orders (sim-kit.ts). The engine's
 * pages are faked: slow to load, slow at each step, silent, crashing, slow to go or never going. So are the microphone and the windows.
 *
 * What must hold whatever the order: never two pages or two microphones; a microphone only while it says it listens; it's over, or has said that
 * it failed, within a limit; every word is there, once and in order, when nothing was said; and nothing is left running, or remembered, after. All
 * of that holds for a box that goes while you talk, too: its chat's text has the words.
 */
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DICTATION_KINDS, DICTATION_MODEL_IDS, lateEdit, spokenAt, withEdit, type DictationKind } from '@chord/core';
import type { SpeechModel } from '@chord/core/speech-models';
import { afterAll, beforeAll, it, vi } from 'vitest';
import type { EnginePiece } from '../../src/main/dictation/engine';
import type { Heard } from '../../src/main/dictation/session';
import { STEP, stepCame } from '../../src/main/dictation/steps';
import { forSeeds, invariant, type Sim } from './sim-kit';
import { SMALL_MODEL } from './small-speech-model';

interface Page {
  live: boolean;
  alive: boolean;
  told: boolean;
  busy: boolean;
  /** What it remembers: the last step it wrote. */
  ear: { session: number; piece: number } | null;
  sent: EnginePiece[];
}
const made = vi.hoisted(() => ({ power: null as unknown, microphones: [] as { heard: unknown; open: boolean }[], start: null as unknown, low: false }));
vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events');
  made.power = new Emitter();
  return { app: { isPackaged: false }, powerMonitor: made.power, session: { fromPartition: () => ({ setSpellCheckerEnabled: () => undefined }) }, shell: {} };
});
vi.mock('../../src/main/dictation/microphone', () => ({
  openMicrophone: (_options: unknown, heard: unknown) => {
    const microphone = { heard, open: true };
    made.microphones.push(microphone);
    return { finish: () => undefined, close: () => void (microphone.open = false) };
  },
}));
vi.mock('../../src/main/dictation/page', () => ({ startEnginePage: (...all: unknown[]) => (made.start as (...all: unknown[]) => unknown)(...all) }));
vi.mock('../../src/main/dictation/memory', () => ({ lowMemory: () => made.low, memoryNow: () => ({}) }));
vi.mock('../../src/main/ipc', () => ({ send: (contents: { sent: unknown[] }, channel: string, payload: unknown) => void contents.sent.push([channel, payload]) }));

const { modelFolder, modelInUse } = await import('../../src/main/dictation/model');
const { DictationService } = await import('../../src/main/dictation/service');
const { Presses } = await import('../../src/main/dictation/press');

const LIST = `${Array.from({ length: 300 }, (_, i) => `▁w${i} ${i}`).join('\n')}\n<blk> 300`;
const pinned = (kind: DictationKind): SpeechModel => ({ ...SMALL_MODEL, id: DICTATION_MODEL_IDS[kind], live: kind === 'live', files: [{ name: 'tokens.txt', size: LIST.length, sha256: createHash('sha256').update(LIST).digest('hex'), parts: [] }] });

let models: string;
beforeAll(() => {
  models = mkdtempSync(join(tmpdir(), 'chord-whole-'));
  for (const kind of DICTATION_KINDS) {
    mkdirSync(modelFolder(models, kind));
    writeFileSync(join(modelFolder(models, kind), 'tokens.txt'), LIST);
  }
});
afterAll(() => rmSync(models, { recursive: true, force: true }));

/** Longer than any dictation here can take, with every limit met and every try used. */
const OVER_MS = 2 * 3600_000;

async function run(sim: Sim): Promise<void> {
  const { rng } = sim;
  const pages: Page[] = [];
  made.microphones.length = 0;
  made.low = false;
  (made.power as EventEmitter).removeAllListeners();
  made.start = (options: { model: { pinned: { live?: boolean } } }, said: (message: unknown) => void, ended: () => void) => {
    const load = rng.pick([300, 300, 2000, 6000, 30_000, 70_000, null]);
    const each = rng.pick([300, 300, 800, 1500, 4000, 12_000, 31_000, null]);
    const goes = rng.pick([0, 0, 0, 50, 3000, 8000, 90_000, null]);
    const crashes = rng.pick([null, null, null, null, 2000, 10_000, 40_000]);
    // What it was about to say comes although it was told to end.
    const late = rng.chance(0.1);
    const page: Page = { live: !!options.model.pinned.live, alive: true, told: false, busy: false, ear: null, sent: [] };
    sim.log(`page ${pages.length}: load ${load}, each ${each}, goes ${goes}, crashes ${crashes}`);
    pages.push(page);
    const die = () => {
      if (!page.alive) return;
      page.alive = false;
      ended();
    };
    if (load !== null) setTimeout(() => page.alive && !page.told && said({ says: 'ready' }), load);
    if (crashes !== null) setTimeout(die, crashes);
    return {
      send: (piece: EnginePiece) => {
        page.sent.push(piece);
        const next = page.ear?.session === piece.session && page.ear.piece === piece.piece - 1;
        const hears = 1 + (next || !page.live ? 0 : Math.round((piece.before?.length ?? 0) / STEP));
        page.ear = null;
        page.busy = true;
        if (each === null) return;
        setTimeout(() => {
          if (!page.alive || (page.told && !late)) return;
          page.busy = false;
          page.ear = page.live ? { session: piece.session, piece: piece.piece } : null;
          said({ says: 'tokens', session: piece.session, piece: piece.piece, tokens: Uint16Array.of(piece.piece), speech: true });
        }, hears * each);
      },
      forget: () => void (page.ear = null),
      end: () => {
        if (page.told) return;
        page.told = true;
        if (goes !== null) setTimeout(die, goes);
      },
    };
  };

  let kind: DictationKind = rng.pick(DICTATION_KINDS);
  const presses = new Presses();
  const webContents = Object.assign(new EventEmitter(), { sent: [] as [string, { is?: string; text?: string; how?: string; kept?: boolean }][], isDestroyed: () => false, isFocused: () => true });
  presses.watch(webContents as never);
  const changed = () => queueMicrotask(() => service.modelChanged());
  const service = DictationService.make({
    proxies: null as never,
    presses,
    window: () => ({ id: 'w1', shell: { webContents }, window: { isFocused: () => true }, isPrivate: false }) as never,
    chat: () => chat,
    models,
    model: () => modelInUse(kind, { here: DICTATION_KINDS, suits: kind }),
    wants: () => kind,
    tidies: () => true,
    said: () => {
      look();
      const words = box.trimStart();
      return words ? spokenAt(box, box.length - words.length, words, 1) : null;
    },
    keep: (to, words) => {
      invariant(to === 'c1' && chat === null, 'words for a chat whose box is there');
      look();
      const edit = lateEdit(box, words);
      invariant(edit !== null, `“${words.was}” isn’t in “${box}”`);
      sim.log(`kept: ${JSON.stringify(words)}`);
      box = withEdit(box, edit!);
    },
    lost: () => void (failed = lost = true),
    engine: '/e',
    microphone: '/m',
    worker: '/w.js',
    on: () => true,
    changed: () => undefined,
    here: () => undefined,
    removed: () => undefined,
    choices: () => undefined,
    test: { origin: 'http://127.0.0.1:1', models: { live: pinned('live'), after: pinned('after') } },
    choose: (next) => {
      kind = next;
      changed();
    },
  })!;

  /** Null: its panel is closed. */
  let chat: string | null = 'c1';
  let box = '';
  let sign: { is?: string; kept?: boolean } = { is: 'off' };
  let failed = false;
  let lost = false;
  const look = () => {
    for (const [channel, payload] of webContents.sent.splice(0)) {
      if (channel === 'dictation:sign') {
        if (payload.is !== sign.is) sim.log(`sign: ${JSON.stringify(payload)}`);
        sign = payload;
        failed ||= payload.is === 'failed';
      } else box = payload.how === 'more' ? box + payload.text! : payload.how === 'back' ? '' : payload.text!;
    }
    invariant(pages.filter(({ alive }) => alive).length <= 1, 'one page at a time');
    const open = made.microphones.filter((microphone) => microphone.open).length;
    invariant(open <= 1, 'one microphone at a time');
    invariant(open === 0 || ['asking', 'listening', 'working'].includes(sign.is!), `a microphone is open, and the sign is ${sign.is}`);
  };
  const time = async (ms: number) => {
    await sim.advance(ms);
    look();
  };

  for (let round = 0; round < 3; round++) {
    webContents.emit('before-mouse-event', {}, { type: 'mouseDown' });
    box = '';
    failed = lost = false;
    chat = 'c1';
    let meddled = false;
    /** Ended before you were done, with nothing of it to stay. */
    let ended = false;
    const began = pages.flatMap(({ sent }) => sent).length;
    const started = service.act('w1', 'start');
    const live = kind === 'live';
    sim.log(`start (${kind}): ${started}`);
    look();
    if (started !== 'started') {
      await time(130_000);
      continue;
    }
    const heard = made.microphones.at(-1)!.heard as Heard;
    // The system's question took the keyboard, and you don't come back: it's over in a second, with nothing written down.
    if (rng.chance(0.2)) {
      sim.log('left');
      service.blur('w1');
      ended = true;
      meddled = true;
    }
    heard.started();
    look();
    let samples = 0;
    for (let tenths = 3 + rng.int(250); tenths > 0 && sign.is === 'listening'; tenths--) {
      heard.samples(new Int16Array(1600).fill(3000));
      samples += 1600;
      await time(100);
      if (rng.chance(0.004)) {
        sim.log('the panel is closed');
        chat = null;
        service.shown('w1');
        look();
        invariant((sign.is as string) === 'off' && !made.microphones.at(-1)!.open, 'the panel is closed, and it listens');
        break;
      }
      if (!rng.chance(0.004)) continue;
      const what = rng.pick(['cancel', 'stopAll', 'model', 'after', 'low'] as const);
      sim.log(what);
      // (Stopping everything is done: every word is there.)
      meddled ||= what !== 'stopAll';
      if (what === 'cancel' || what === 'after') service.act('w1', what);
      else if (what === 'stopAll') service.stopAll();
      else if (what === 'low') made.low = !made.low;
      else {
        kind = kind === 'live' ? 'after' : 'live';
        changed();
      }
      await time(0);
      ended ||= what === 'cancel';
    }
    if (sign.is === 'listening') {
      sim.log('done');
      service.act('w1', 'done');
      heard.finished();
    }
    let tries = 0;
    let waited = 0;
    while ((sign.is !== 'off' || service.writing) && waited < OVER_MS) {
      const ms = waited < 120_000 ? 500 : 5000;
      await time(ms);
      waited += ms;
      if (sign.is !== 'failed' || !sign.kept || tries === 3 || !rng.chance(0.02)) continue;
      tries++;
      sim.log('again');
      service.act('w1', 'again');
      look();
    }
    invariant(sign.is === 'off' && !service.writing, `it’s still ${sign.is}, and written by ${service.writing}, two hours after Done`);
    const words = box.trim() ? box.trim().split(/\s+/) : [];
    // Ended with no Done: the box is as it was, and nothing comes after.
    if (ended) invariant(box === '', `ended, and the box has “${box}”`);
    if (!meddled) {
      let steps = 0;
      if (live) while (stepCame(steps, samples, true)) steps++;
      else steps = Math.max(-1, ...pages.flatMap(({ sent }) => sent).slice(began).map(({ piece }) => piece)) + 1;
      // (It said that some are missing: then those that are there.)
      invariant(words.every((word, i) => (lost ? i === 0 || Number(word.slice(1)) > Number(words[i - 1]!.slice(1)) : word === `w${i}`)), `each word once and in order: ${words.join(' ')}`);
      invariant(failed || words.length === steps, `${words.length} of ${steps} words, and it said nothing`);
    }
    await time(rng.int(6) * 1000);
    invariant(!pages.some((page) => page.alive && !page.told && !page.busy && page.ear), 'a page remembers a dictation that’s over');
  }
  // Nobody dictates: a page has nothing to stay for.
  await time(20 * 60_000);
  invariant(pages.every(({ alive, told }) => !alive || told), 'a page still runs, twenty minutes after');
  invariant(made.microphones.every(({ open }) => !open), 'a microphone is still open');
  void service.quit();
  await time(10_000);
}

it('100 seeds', () => forSeeds(100, run), 20_000);
