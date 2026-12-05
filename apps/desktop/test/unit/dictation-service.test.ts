/** Dictation joined to Chord's windows (S21, main/dictation/service.ts): the real session, with the microphone, the engine's page, Electron and the windows faked. */
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DICTATION_KINDS, DICTATION_MODEL_IDS, DICTATION_RELEASED, type DictationKind } from '@chord/core';
import type { SpeechModel } from '@chord/core/speech-models';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dictation, type Heard } from '../../src/main/dictation/session';
import { SMALL_MODEL } from './small-speech-model';
import { quitInOrder, QUIT_LIMIT_MS } from '../../src/main/quit';

const made = vi.hoisted(() => ({ packaged: false, opened: [] as string[], power: null as unknown, microphones: [] as { heard: unknown; options: unknown; closed: number; finished: number }[], engines: [] as { options: unknown; said: (message: unknown) => void; ended: () => void; sent: { session: number; piece: number }[]; told: number; forgot: number }[] }));
vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events');
  made.power = new Emitter();
  return { app: { get isPackaged() { return made.packaged; }, getPreferredSystemLanguages: () => ['en-US'] }, powerMonitor: made.power, shell: { openExternal: (address: string) => void made.opened.push(address) }, session: { fromPartition: () => ({ setSpellCheckerEnabled: () => undefined }) }, net: {} };
});
vi.mock('../../src/main/dictation/microphone', () => ({
  openMicrophone: (options: unknown, heard: unknown) => {
    const microphone = { heard, options, closed: 0, finished: 0 };
    made.microphones.push(microphone);
    return { finish: () => void microphone.finished++, close: () => void microphone.closed++ };
  },
}));
vi.mock('../../src/main/dictation/page', () => ({
  startEnginePage: (options: unknown, said: (message: unknown) => void, ended: () => void) => {
    const engine = { options, said, ended, sent: [] as { session: number; piece: number }[], told: 0, forgot: 0 };
    made.engines.push(engine);
    return { send: (piece: { session: number; piece: number }) => void engine.sent.push(piece), forget: () => void engine.forgot++, end: () => void engine.told++ };
  },
}));
vi.mock('../../src/main/dictation/memory', () => ({ lowMemory: () => false, memoryNow: () => ({}) }));
vi.mock('../../src/main/ipc', () => ({ send: (contents: { sent: unknown[] }, channel: string, payload: unknown) => void contents.sent.push([channel, payload]) }));

const { SpeechModels } = await import('../../src/main/dictation/models');
const { modelFolder, modelInUse, modelsHere, modelWanted } = await import('../../src/main/dictation/model');
const { DictationService } = await import('../../src/main/dictation/service');
const { Presses } = await import('../../src/main/dictation/press');

/** The two models, with a list of three words. */
const LIST = '▁hello 0\n▁there 1\n<blk> 2';
const pinned = (kind: DictationKind): SpeechModel => ({ ...SMALL_MODEL, id: DICTATION_MODEL_IDS[kind], name: kind, live: kind === 'live', files: [{ name: 'tokens.txt', size: LIST.length, sha256: createHash('sha256').update(LIST).digest('hex'), parts: [] }] });
const MODELS = { live: pinned('live'), after: pinned('after') };

let models: string;
let model: string;
beforeEach(() => {
  vi.useFakeTimers();
  models = mkdtempSync(join(tmpdir(), 'chord-model-'));
  model = modelFolder(models, 'after');
  for (const kind of DICTATION_KINDS) {
    mkdirSync(modelFolder(models, kind));
    for (const { name } of SMALL_MODEL.files) writeFileSync(join(modelFolder(models, kind), name), name === 'tokens.txt' ? LIST : '');
  }
  made.packaged = false;
  made.opened.length = made.microphones.length = made.engines.length = 0;
  (made.power as EventEmitter).removeAllListeners();
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(models, { recursive: true, force: true });
});

function setup() {
  const world = { chats: { w1: 'c1', w2: 'c2' } as Record<string, string | null>, focused: true, shellFocused: true, private: false, destroyed: false, kind: 'after' as DictationKind, chosen: [] as DictationKind[], kept: [] as unknown[], on: true, changes: 0, here: [] as [DictationKind, boolean][], removed: [] as DictationKind[], choices: 0 };
  const presses = new Presses();
  const windows = Object.fromEntries(
    ['w1', 'w2'].map((id) => {
      const webContents = Object.assign(new EventEmitter(), { sent: [] as [string, { is?: string; text?: string }][], isDestroyed: () => world.destroyed, isFocused: () => world.shellFocused });
      presses.watch(webContents as never);
      return [id, { id, shell: { webContents }, window: { isFocused: () => world.focused }, get isPrivate() { return world.private; } }];
    }),
  );
  const deps = { proxies: 'the proxies' as never, presses, window: (id: string) => windows[id] as never, chat: (id: string) => world.chats[id] ?? null, models, model: () => modelInUse(world.kind, modelsHere(models)), wants: () => modelWanted(world.kind, modelsHere(models)), tidies: () => false, engine: '/engine', microphone: '/microphone', worker: '/worker.js', choose: (kind: DictationKind) => void world.chosen.push((world.kind = kind)), keep: (...all: unknown[]) => void world.kept.push(all), lost: (...all: unknown[]) => void world.kept.push(all), on: () => world.on, changed: () => void world.changes++, here: (kind: DictationKind, first: boolean) => void world.here.push([kind, first]), removed: (kind: DictationKind) => void world.removed.push(kind), choices: () => void world.choices++, test: { origin: 'http://127.0.0.1:1', models: MODELS } };
  const service = DictationService.make(deps)!;
  const press = (id = 'w1') => windows[id]!.shell.webContents.emit('before-mouse-event', {}, { type: 'mouseDown' });
  const signs = (id = 'w1') => windows[id]!.shell.webContents.sent.filter(([channel]) => channel === 'dictation:sign').map(([, sign]) => sign.is);
  const words = (id = 'w1') => windows[id]!.shell.webContents.sent.filter(([channel]) => channel === 'dictation:words').map(([, { text }]) => text);
  const start = (id = 'w1') => {
    press(id);
    return service.act(id, 'start');
  };
  const microphone = () => made.microphones.at(-1)!;
  const heard = () => microphone().heard as Heard;
  const talk = () => {
    expect(start()).toBe('started');
    heard().started();
    heard().samples(new Int16Array(1600).fill(3000));
  };
  /** The engine is ready, and writes the piece down. */
  const write = async (tokens = Uint16Array.of(0, 1), speech = true) => {
    const engine = made.engines.at(-1)!;
    engine.said({ says: 'ready' });
    for (const { session, piece } of engine.sent) engine.said({ says: 'tokens', session, piece, tokens, speech });
    await vi.advanceTimersByTimeAsync(0);
  };
  return { service, world, windows, press, start, talk, write, heard, microphone, signs, words };
}

it('a start, the words and the pages each is done in', async () => {
  const t = setup();
  t.talk();
  expect(t.microphone().options).toEqual({ app: '/microphone', proxies: 'the proxies' });
  expect(made.engines.map(({ options }) => options)).toEqual([{ app: '/engine', model: { pinned: MODELS.after, folder: model }, threads: expect.any(Number) as number, proxies: 'the proxies' }]);
  t.service.act('w1', 'done');
  expect(t.microphone().finished).toBe(1);
  t.heard().finished();
  await t.write();
  expect([t.signs(), t.words(), t.words('w2')]).toEqual([['asking', 'listening', 'listening', 'working', 'off'], ['hello there'], []]);
});

describe('it may not start', () => {
  it.each<[string, (t: ReturnType<typeof setup>) => void]>([
    ['with no box', (t) => void (t.world.chats['w1'] = null)],
    ['in a window behind', (t) => void (t.world.focused = false)],
    ['with the keyboard in the page', (t) => void (t.world.shellFocused = false)],
    ['in a private window', (t) => void (t.world.private = true)],
    ['with dictation off', (t) => void (t.world.on = false)],
    ['in a window that’s gone', (t) => void (t.world.destroyed = true)],
  ])('%s', (_what, change) => {
    const t = setup();
    change(t);
    expect([t.start(), made.microphones.length]).toEqual(['no', 0]);
  });

  it('with no press, with one in another window, or with the same press again', () => {
    const t = setup();
    expect(t.service.act('w1', 'start')).toBe('no');
    t.press('w2');
    expect(t.service.act('w1', 'start')).toBe('no');
    expect(t.start()).toBe('started');
    t.service.act('w1', 'cancel');
    expect(t.service.act('w1', 'start')).toBe('no');
    expect(made.microphones).toHaveLength(1);
  });

  it('in a packaged build there’s one if dictation is released, and none at all if not', () => {
    made.packaged = true;
    expect(DictationService.make({ models: '/nowhere' } as never) !== null).toBe(DICTATION_RELEASED);
  });
});

describe('what ends it', () => {
  it.each<[string, (t: ReturnType<typeof setup>) => void, 'off' | 'working']>([
    ['Esc', (t) => void t.service.act('w1', 'cancel'), 'off'],
    ['another chat', (t) => ((t.world.chats['w1'] = 'c9'), t.service.shown('w1')), 'off'],
    ['the panel closed', (t) => ((t.world.chats['w1'] = null), t.service.shown('w1')), 'off'],
    ['its window gone', (t) => t.service.gone('w1'), 'off'],
    ['Ctrl+.', (t) => t.service.stopAll(), 'working'],
    ['quitting', (t) => t.service.quit(), 'off'],
    ['letting go', (t) => void t.service.act('w1', 'letGo'), 'working'],
    ['the window left', (t) => t.service.blur('w1'), 'working'],
    ['the computer locked', () => void (made.power as EventEmitter).emit('lock-screen'), 'working'],
    ['the computer asleep', () => void (made.power as EventEmitter).emit('suspend'), 'working'],
  ])('%s: %s', (_what, end, is) => {
    const t = setup();
    t.talk();
    end(t);
    expect(t.signs().at(-1)).toBe(is);
    expect(t.microphone().closed + t.microphone().finished).toBeGreaterThan(0);
  });

  it('nothing of another window’s, or of the same chat', () => {
    const t = setup();
    t.talk();
    t.service.shown('w1');
    t.service.shown('w2');
    t.service.gone('w2');
    t.service.blur('w2');
    t.service.act('w2', 'done');
    t.service.act('w2', 'cancel');
    expect([t.signs().at(-1), t.microphone().closed]).toEqual(['listening', 0]);
    expect(t.start('w2')).toBe('busy');
  });
});

it('the chat changed without a word of it: the words go nowhere, and are kept for Try again in the right one', async () => {
  const t = setup();
  t.talk();
  t.service.act('w1', 'done');
  t.heard().finished();
  t.world.chats['w1'] = 'c9';
  await t.write();
  expect([t.words(), t.signs().at(-1)]).toEqual([[], 'failed']);
  t.world.chats['w1'] = 'c1';
  t.service.act('w1', 'again');
  await vi.advanceTimersByTimeAsync(0);
  expect([t.words(), t.signs().at(-1)]).toEqual([['hello there'], 'off']);
});

it('the same, and then it’s told: they’re the chat’s they were said in, with nothing to try again', async () => {
  const t = setup();
  t.talk();
  t.service.act('w1', 'done');
  t.heard().finished();
  t.world.chats['w1'] = 'c9';
  await t.write();
  t.service.shown('w1');
  await vi.advanceTimersByTimeAsync(0);
  expect([t.words(), t.world.kept, t.signs().at(-1)]).toEqual([[], [['c1', { was: '', text: 'hello there' }]], 'off']);
});

it('the panel is closed while you talk: the engine stays till it’s written down, whichever model is chosen and whoever talks next', async () => {
  const t = setup();
  t.talk();
  const first = made.engines.at(-1)!;
  t.world.chats['w1'] = null;
  t.service.shown('w1');
  t.world.kind = 'live';
  t.service.modelChanged();
  await vi.advanceTimersByTimeAsync(0);
  expect([t.service.writing, first.told]).toEqual(['after', 0]);
  t.world.chats['w1'] = 'c3';
  t.talk();
  expect([made.engines.length, first.told]).toEqual([1, 0]);
  t.service.act('w1', 'cancel');
  await vi.advanceTimersByTimeAsync(0);
  expect([t.service.writing, first.told]).toEqual(['after', 0]);
  const { changes } = t.world;
  await t.write();
  expect([t.world.kept, t.service.writing, first.told, t.world.changes > changes]).toEqual([[['c1', { was: '', text: 'hello there' }]], null, 1, true]);
  first.ended();
  await vi.advanceTimersByTimeAsync(0);
});

it('words with no speech behind them: offered, and put by *Put it in*', async () => {
  for (const [tokens, left, words] of [[Uint16Array.of(0, 1), 'hello there', ['hello there']], [new Uint16Array(), '', []]] as const) {
    const t = setup();
    t.talk();
    t.service.act('w1', 'done');
    t.heard().finished();
    await t.write(tokens, false);
    expect(t.windows['w1']!.shell.webContents.sent.at(-1)).toEqual(['dictation:sign', { is: 'failed', why: 'nothing', kept: false, left }]);
    expect(t.words()).toEqual([]);
    t.service.act('w1', 'again');
    expect(t.words()).toEqual(words);
    t.service.act('w1', 'cancel');
  }
});

it('you came back as the system asked: it goes on', () => {
  const t = setup();
  t.start();
  t.service.blur('w1');
  t.heard().started();
  t.service.focus('w1');
  vi.advanceTimersByTime(1900);
  expect(t.signs().at(-1)).toBe('listening');
});

it('quitting ends the engine and lets none start; a quit that was called off does again', () => {
  const t = setup();
  t.talk();
  t.service.quit();
  expect([made.engines[0]!.told, t.start()]).toEqual([1, 'no']);
  vi.advanceTimersByTime(QUIT_LIMIT_MS + 2499);
  expect(t.start(), 'a quit may still be under way').toBe('no');
  vi.advanceTimersByTime(1);
  expect(t.start()).toBe('started');
});

describe('quitting while you dictate (#684: quit.ts)', () => {
  const quitting = (service: { quit(): Promise<unknown> }) => {
    const order: string[] = [];
    void quitInOrder({ parts: { dictation: () => service.quit() }, close: async () => void order.push('close'), quit: () => void order.push('quit') });
    return order;
  };

  it('the microphone is closed before anything is waited for; Chord quits as the engine’s process goes, and nothing is written down', async () => {
    const t = setup();
    t.talk();
    const order = quitting(t.service);
    expect([t.microphone().closed, t.signs().at(-1), made.engines[0]!.told]).toEqual([1, 'off', 1]);
    await vi.advanceTimersByTimeAsync(300);
    expect(order).toEqual([]);
    made.engines[0]!.ended();
    await vi.advanceTimersByTimeAsync(0);
    expect([order, t.words()]).toEqual([['close', 'quit'], []]);
  });

  it('an engine whose process never goes holds nothing up for longer than the limit', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const t = setup();
    t.talk();
    const order = quitting(t.service);
    await vi.advanceTimersByTimeAsync(QUIT_LIMIT_MS - 1);
    expect(order).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(order).toEqual(['close', 'quit']);
    expect(warn.mock.calls).toEqual([['[chord] quitting without waiting longer for: dictation']]);
    warn.mockRestore();
  });

  it('with no engine loaded, nothing is waited for', async () => {
    const order = quitting(setup().service);
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(['close', 'quit']);
  });
});

it.each([
  ['darwin', ['x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone']],
  ['win32', ['ms-settings:privacy-microphone']],
  ['linux', []],
])('the system’s own settings on %s', (platform, opened) => {
  const is = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const t = setup();
  Object.defineProperty(process, 'platform', { value: platform });
  try {
    t.service.act('w1', 'settings');
  } finally {
    Object.defineProperty(process, 'platform', is);
  }
  expect(made.opened).toEqual(opened);
});

it('another model is chosen: a dictation is written to its end first, one that failed is tried again by the next model, whose engine starts once the last one’s has gone', async () => {
  const t = setup();
  t.talk();
  const first = made.engines.at(-1)!;
  t.world.kind = 'live';
  t.service.modelChanged();
  expect([t.signs().at(-1), first.told]).toEqual(['listening', 0]);
  t.service.act('w1', 'done');
  t.heard().finished();
  first.said({ says: 'ready' });
  // It crashes, and the next never loads.
  first.ended();
  await vi.advanceTimersByTimeAsync(61_000);
  made.engines.at(-1)!.ended();
  expect(t.signs().at(-1)).toBe('failed');
  const tried = made.engines.length;
  t.service.act('w1', 'again');
  await vi.advanceTimersByTimeAsync(0);
  const again = made.engines.at(-1)!;
  expect(made.engines.length).toBe(tried + 1);
  expect((again.options as { model: { pinned: unknown } }).model.pinned).toBe(MODELS.live);
  // While it's at it that model can't be removed.
  expect(t.service.writing).toBe('live');
  again.said({ says: 'ready' });
  const { session, piece } = again.sent.at(-1)!;
  again.said({ says: 'tokens', session, piece, tokens: Uint16Array.of(0), speech: true });
  await vi.advanceTimersByTimeAsync(0);
  expect([t.words(), t.signs().at(-1), again.told]).toEqual([['hello'], 'off', 0]);
  t.world.kind = 'after';
  t.service.modelChanged();
  expect(again.told).toBe(1);
  t.world.kind = 'live';
  // At once, while that one's process is still there.
  const before = made.engines.length;
  t.talk();
  expect(made.engines).toHaveLength(before);
  again.ended();
  await vi.advanceTimersByTimeAsync(0);
  expect((made.engines.at(-1)!.options as { model: { pinned: unknown } }).model.pinned).toBe(MODELS.live);
  // And back, told to end before it ever started: it doesn't.
  expect(made.engines.at(-1)!.forgot).toBe(0);
  t.service.act('w1', 'cancel');
  expect(made.engines.at(-1)!.forgot).toBe(1);
  await vi.advanceTimersByTimeAsync(0);
  t.world.kind = 'after';
  t.service.modelChanged();
  t.talk();
  t.service.act('w1', 'cancel');
  t.world.kind = 'live';
  await vi.advanceTimersByTimeAsync(0);
  made.engines.at(-1)!.ended();
  await vi.advanceTimersByTimeAsync(0);
  expect(made.engines).toHaveLength(before + 1);
});

it('another model is chosen, and the last one’s process won’t go: the next never starts beside it, and it’s said that it couldn’t', async () => {
  const t = setup();
  t.talk();
  const first = made.engines.at(-1)!;
  t.service.act('w1', 'cancel');
  t.world.kind = 'live';
  t.service.modelChanged();
  t.talk();
  t.heard().samples(new Int16Array(16_000).fill(3000));
  t.service.act('w1', 'done');
  t.heard().finished();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(made.engines).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(60_000);
  expect([made.engines.length, t.signs().at(-1)]).toEqual([1, 'failed']);
  first.ended();
  await vi.advanceTimersByTimeAsync(0);
});

it('the window closes in the middle: the microphone does too, it’s written down, and then another model is taken', async () => {
  const t = setup();
  t.talk();
  t.world.destroyed = true;
  t.heard().samples(new Int16Array(1600).fill(3000));
  expect(t.microphone().closed).toBe(1);
  t.world.kind = 'live';
  t.service.modelChanged();
  expect(made.engines[0]!.told).toBe(0);
  await t.write();
  expect([t.world.kept.length, made.engines[0]!.told]).toEqual([1, 1]);
  made.engines[0]!.ended();
  await vi.advanceTimersByTimeAsync(0);
});

it('the model that’s used already is chosen: nothing is over', () => {
  const t = setup();
  t.service.modelChanged();
  t.talk();
  t.service.modelChanged();
  expect([t.signs().at(-1), made.engines.at(-1)!.told]).toEqual(['listening', 0]);
  // Nor between two: its engine stays for the next.
  t.service.act('w1', 'cancel');
  t.service.modelChanged();
  expect(made.engines.at(-1)!.told).toBe(0);
});

it('another model is taken with no word of a change: the last one’s engine goes all the same', async () => {
  const t = setup();
  t.talk();
  const first = made.engines.at(-1)!;
  t.service.act('w1', 'cancel');
  t.world.kind = 'live';
  t.talk();
  expect([first.told, made.engines.length]).toEqual([1, 1]);
  first.ended();
  await vi.advanceTimersByTimeAsync(0);
  expect(made.engines).toHaveLength(2);
});

describe('words as you talk, in the window', () => {
  const live = async () => {
    const t = setup();
    t.world.kind = 'live';
    t.talk();
    t.heard().samples(new Int16Array(16_000).fill(3000));
    const engine = made.engines.at(-1)!;
    engine.said({ says: 'ready' });
    const step = engine.sent.at(-1) as unknown as { session: number; piece: number; samples: Int16Array; before: Int16Array };
    engine.said({ says: 'tokens', session: step.session, piece: step.piece, tokens: Uint16Array.of(0), speech: true });
    await vi.advanceTimersByTimeAsync(0);
    const all = (id = 'w1') => t.windows[id]!.shell.webContents.sent.filter(([channel]) => channel === 'dictation:words').map(([, words]) => words);
    return { ...t, engine, step, all };
  };

  it('its engine is given steps, and the words go as more', async () => {
    const t = await live();
    expect([t.step.piece, t.step.samples.length, t.step.before.length]).toEqual([0, 19_400, 0]);
    expect(t.all()).toEqual([{ text: 'hello', how: 'more', period: false, n: 1 }]);
  });

  it('cancelled, they’re taken back there; in another chat by then, they aren’t', async () => {
    const t = await live();
    t.service.act('w1', 'cancel');
    expect([t.all(), t.all('w2')]).toEqual([[{ text: 'hello', how: 'more', period: false, n: 1 }, { text: '', how: 'back', period: false, n: 0 }], []]);
    const other = await live();
    other.world.chats['w1'] = 'another';
    other.service.act('w1', 'cancel');
    expect(other.all()).toEqual([{ text: 'hello', how: 'more', period: false, n: 1 }]);
  });

  it.each([[1, 'there'], [0, 'hello there']])('its window goes, and its box had saved as far as number %s: the rest is kept, once', async (n, rest) => {
    const t = await live();
    t.service.has('w1', n);
    t.service.gone('w1');
    for (let said = 1; said < t.engine.sent.length; said++) {
      const { session, piece } = t.engine.sent[said]!;
      t.engine.said({ says: 'tokens', session, piece, tokens: Uint16Array.of(...(said === 1 ? [1] : [])), speech: true });
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(t.world.kept).toEqual([['c1', { was: '', text: rest }]]);
  });

  it('*Write when I stop instead*: this one is written to its end, and then the other model is taken', async () => {
    const t = await live();
    t.service.act('w1', 'after');
    expect([t.world.chosen, t.microphone().finished]).toEqual([['after'], 1]);
    // As the choice does (index.ts).
    t.service.modelChanged();
    expect([t.engine.told, t.signs().at(-1)]).toEqual([0, 'working']);
    t.heard().finished();
    for (let said = 1; said < t.engine.sent.length || t.signs().at(-1) === 'working'; said++) {
      const { session, piece } = t.engine.sent[said]!;
      t.engine.said({ says: 'tokens', session, piece, tokens: Uint16Array.of(...(said === 1 ? [1] : [])), speech: true });
      await vi.advanceTimersByTimeAsync(0);
    }
    expect([t.all().map(({ text }) => text).join(''), t.signs().at(-1), t.engine.told]).toEqual(['hello there', 'off', 1]);
    // It isn’t said any more that it’s too slow.
    const slow = await live();
    const chose = vi.spyOn(Dictation.prototype, 'chose');
    slow.service.act('w1', 'after');
    expect(chose.mock.calls).toEqual([['w1']]);
    chose.mockRestore();
    slow.service.act('w1', 'cancel');
    made.engines.forEach((engine) => engine.ended());
    // It fails instead: the sound, or the words that are offered, stay for Try again, which the other model then does.
    const bad = await live();
    bad.service.act('w1', 'after');
    bad.service.modelChanged();
    bad.heard().finished();
    bad.engine.said({ says: 'failed', session: bad.engine.sent.at(-1)!.session, piece: bad.engine.sent.at(-1)!.piece });
    for (let i = 0; i < 8 && bad.signs().at(-1) !== 'failed'; i++) {
      made.engines.forEach((engine) => engine.ended());
      await vi.advanceTimersByTimeAsync(61_000);
    }
    expect(bad.signs().at(-1)).toBe('failed');
    await vi.advanceTimersByTimeAsync(1000);
    expect(bad.signs().at(-1)).toBe('failed');
    made.engines.forEach((engine) => engine.ended());
    const engines = made.engines.length;
    bad.service.act('w1', 'again');
    await vi.advanceTimersByTimeAsync(0);
    expect([bad.signs().at(-1), made.engines.length, (made.engines.at(-1)!.options as { model: { pinned: unknown } }).model.pinned]).toEqual(['working', engines + 1, MODELS.after]);
    bad.service.act('w1', 'cancel');
    await vi.advanceTimersByTimeAsync(0);
    // With none under way it’s at once.
    const idle = setup();
    expect(idle.service.act('w1', 'after')).toBeNull();
    expect(idle.world.chosen).toEqual(['after']);
  });

  it('*Write when I stop instead*, and that one isn’t here: it’s chosen, the card is shown, and till it’s here words show as you talk, with no word of being slow', async () => {
    const t = await live();
    const take = vi.spyOn(Presses.prototype, 'take');
    rmSync(join(model, 'encoder.data'));
    t.press();
    expect([t.service.act('w1', 'after'), t.world.chosen, t.signs().at(-1)]).toEqual(['model', ['after'], 'working']);
    // Its press is used up.
    expect([take.mock.results.map(({ value }) => value as boolean), t.service.act('w1', 'start')]).toEqual([[true], 'no']);
    take.mockRestore();
    t.service.act('w1', 'cancel');
    /** One more, each step of which takes four seconds. */
    const slow = async () => {
      made.engines.forEach((engine) => engine.ended());
      t.talk();
      for (let i = 0; i < 4; i++) t.heard().samples(new Int16Array(16_000).fill(3000));
      const engine = made.engines.at(-1)!;
      engine.said({ says: 'ready' });
      for (let i = 0; i < engine.sent.length; i++) {
        await vi.advanceTimersByTimeAsync(4000);
        const { session, piece } = engine.sent[i]!;
        engine.said({ says: 'tokens', session, piece, tokens: Uint16Array.of(0), speech: true });
        await vi.advanceTimersByTimeAsync(0);
      }
      const said = t.windows['w1']!.shell.webContents.sent.some(([, sign]) => 'slow' in sign);
      t.service.act('w1', 'cancel');
      return [(engine.options as { model: { pinned: unknown } }).model.pinned, said];
    };
    expect(await slow()).toEqual([MODELS.live, false]);
    // (It is said to whoever hasn't chosen.)
    t.world.kind = 'live';
    expect(await slow()).toEqual([MODELS.live, true]);
  });
});

describe('the speech models', () => {
  it.each(['tokens.txt', 'encoder.data'])('with no %s there’s none: the card is shown, and nothing opens', (name) => {
    const t = setup();
    for (const kind of DICTATION_KINDS) rmSync(join(modelFolder(models, kind), name));
    expect([t.start(), made.microphones.length, t.signs()]).toEqual(['model', 0, []]);
    t.world.chats['w1'] = null;
    expect(t.start()).toBe('no');
    t.service.act('w1', 'choices');
    expect(t.world.choices).toBe(1);
  });

  it('the one you want was damaged: the card says so once, and after that the other is used', async () => {
    const t = setup();
    const states = vi.spyOn(SpeechModels.prototype, 'states', 'get').mockReturnValue({ live: { is: 'ready' }, after: { is: 'damaged' } });
    rmSync(join(model, 'encoder.data'));
    expect([t.start(), made.microphones.length]).toEqual(['model', 0]);
    expect([t.start(), made.microphones.length]).toEqual(['started', 1]);
    t.service.act('w1', 'cancel');
    expect(t.start()).toBe('started');
    t.service.act('w1', 'cancel');
    // It was got again, and is damaged once more.
    states.mockReturnValue({ live: { is: 'ready' }, after: { is: 'ready' } });
    expect(t.start()).toBe('started');
    t.service.act('w1', 'cancel');
    states.mockReturnValue({ live: { is: 'ready' }, after: { is: 'damaged' } });
    expect(t.start()).toBe('model');
    states.mockRestore();
  });

  it('the other way is chosen while you dictate, and its model was damaged: its card says so once too', async () => {
    const t = setup();
    t.world.kind = 'live';
    const states = vi.spyOn(SpeechModels.prototype, 'states', 'get').mockReturnValue({ live: { is: 'ready' }, after: { is: 'damaged' } });
    rmSync(join(model, 'encoder.data'));
    t.talk();
    expect(t.service.act('w1', 'after')).toBe('model');
    t.service.act('w1', 'cancel');
    expect([t.world.kind, t.start()]).toEqual(['after', 'started']);
    states.mockRestore();
  });

  it('another list of words is never read: the model is looked at, and goes', async () => {
    const t = setup();
    const suspect = vi.spyOn(SpeechModels.prototype, 'suspect').mockResolvedValue(true);
    writeFileSync(join(model, 'tokens.txt'), LIST.replace('hello', 'other'));
    t.talk();
    t.service.act('w1', 'done');
    t.heard().finished();
    await t.write();
    expect([t.words(), suspect.mock.calls]).toEqual([[], [['after']]]);
    // Gone: Try again has nothing to write it down with, and the box's card is shown, with the sound still kept.
    for (let i = 0; i < 8 && t.signs().at(-1) !== 'failed'; i++) {
      made.engines.forEach((engine) => engine.ended());
      await t.write();
      await vi.advanceTimersByTimeAsync(61_000);
    }
    expect(t.signs().at(-1)).toBe('failed');
    for (const kind of DICTATION_KINDS) rmSync(modelFolder(models, kind), { recursive: true });
    const engines = made.engines.length;
    expect([t.service.act('w1', 'again'), made.engines.length, t.signs().at(-1)]).toEqual(['model', engines, 'failed']);
    suspect.mockRestore();
    // It's here again, and so is its engine: the one there is, which quitting ends.
    mkdirSync(model);
    for (const { name } of SMALL_MODEL.files) writeFileSync(join(model, name), name === 'tokens.txt' ? LIST : '');
    made.engines.forEach((engine) => engine.ended());
    await vi.advanceTimersByTimeAsync(0);
    expect(t.service.act('w1', 'again')).toBe(null);
    await vi.advanceTimersByTimeAsync(0);
    expect([made.engines.length, t.service.writing]).toEqual([engines + 1, 'after']);
    void t.service.quit();
    expect(made.engines.at(-1)!.told).toBe(1);
  });

  it('its model has gone, and the other is here: Try again writes all of it with that one', async () => {
    const t = setup();
    vi.spyOn(SpeechModels.prototype, 'suspect').mockResolvedValue(true);
    t.talk();
    t.service.act('w1', 'done');
    t.heard().finished();
    for (let i = 0; i < 8 && t.signs().at(-1) !== 'failed'; i++) {
      made.engines.at(-1)!.said({ says: 'cant' });
      made.engines.forEach((engine) => engine.ended());
      await vi.advanceTimersByTimeAsync(61_000);
    }
    expect(t.signs().at(-1)).toBe('failed');
    rmSync(model, { recursive: true });
    expect(t.service.act('w1', 'again')).toBe(null);
    await vi.advanceTimersByTimeAsync(0);
    expect([t.signs().at(-1), t.service.writing, t.world.chosen]).toEqual(['working', 'live', []]);
    vi.restoreAllMocks();
  });

  it('a model is being fetched: sound that’s kept waits for it, and has its two minutes once it’s here', async () => {
    const t = setup();
    vi.spyOn(SpeechModels.prototype, 'suspect').mockResolvedValue(true);
    t.talk();
    t.service.act('w1', 'done');
    t.heard().finished();
    for (let i = 0; i < 8 && t.signs().at(-1) !== 'failed'; i++) {
      made.engines.at(-1)!.said({ says: 'cant' });
      made.engines.forEach((engine) => engine.ended());
      await vi.advanceTimersByTimeAsync(61_000);
    }
    expect(t.signs().at(-1)).toBe('failed');
    const states = vi.spyOn(SpeechModels.prototype, 'states', 'get').mockReturnValue({ live: { is: 'none' }, after: { is: 'fetching', have: 1, total: 2 } });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(t.signs().at(-1)).toBe('failed');
    states.mockRestore();
    (t.service as unknown as { models: { deps: { here(kind: DictationKind, first: boolean): void } } }).models.deps.here('after', true);
    expect(t.world.here).toEqual([['after', true]]);
    await vi.advanceTimersByTimeAsync(119_000);
    expect(t.signs().at(-1)).toBe('failed');
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.signs().at(-1)).toBe('off');
    vi.restoreAllMocks();
  });

  it('Try again with no model any more: what’s written down already, or offered, goes in the box all the same', async () => {
    for (const how of ['offered', 'the box couldn’t take it'] as const) {
      const t = setup();
      t.talk();
      t.service.act('w1', 'done');
      t.heard().finished();
      if (how === 'offered') await t.write(Uint16Array.of(0), false);
      else {
        t.world.chats['w1'] = 'c9';
        await t.write();
        t.world.chats['w1'] = 'c1';
      }
      expect(t.signs().at(-1), how).toBe('failed');
      // *Remove*, which ends its engine.
      void (t.service as unknown as { engines: { end(kind: DictationKind): Promise<boolean> } }).engines.end('after');
      made.engines.at(-1)!.ended();
      rmSync(model, { recursive: true });
      const engines = made.engines.length;
      expect(t.service.act('w1', 'again'), how).toBe(null);
      await vi.advanceTimersByTimeAsync(0);
      expect(t.words().at(-1), how).toMatch(/^hello/);
      // None starts for it: nobody would end that one.
      expect(made.engines.length, how).toBe(engines);
      mkdirSync(model);
      for (const { name } of SMALL_MODEL.files) writeFileSync(join(model, name), name === 'tokens.txt' ? LIST : '');
    }
  });

  it('fetching takes a press of yours in that window, with dictation on, and never in a private one; so does removing, and stopping doesn’t', async () => {
    const t = setup();
    const act = vi.spyOn(SpeechModels.prototype, 'act').mockResolvedValue();
    const shell = t.windows['w1']!.shell.webContents as never;
    await t.service.model(shell, false, 'live', 'download');
    t.press('w2');
    await t.service.model(shell, false, 'live', 'download');
    t.press();
    await t.service.model(shell, true, 'live', 'download');
    t.press();
    t.world.on = false;
    await t.service.model(shell, false, 'live', 'download');
    t.world.on = true;
    expect(act).not.toHaveBeenCalled();
    t.press();
    await t.service.model(shell, false, 'live', 'download');
    // The same press again.
    await t.service.model(shell, false, 'live', 'download');
    await t.service.model(shell, true, 'live', 'cancel');
    await t.service.model(shell, false, 'after', 'remove');
    t.press();
    await t.service.model(shell, false, 'after', 'remove');
    await t.service.model(shell, false, 'after', 'remove');
    expect(act.mock.calls).toEqual([['live', 'download'], ['live', 'cancel'], ['after', 'remove']]);
    act.mockRestore();
  });

  it('the press that opens the card is used up, and downloads nothing; one Chromium says is yours counts, and whether it did is said', async () => {
    const t = setup();
    for (const kind of DICTATION_KINDS) rmSync(modelFolder(models, kind), { recursive: true });
    const act = vi.spyOn(SpeechModels.prototype, 'act').mockResolvedValue();
    const shell = t.windows['w1']!.shell.webContents as never;
    expect(t.start()).toBe('model');
    expect(await t.service.model(shell, false, 'live', 'download')).toBe(false);
    expect(await t.service.model(shell, false, 'live', 'download', true)).toBe(true);
    expect(await t.service.model(shell, true, 'live', 'download', true)).toBe(false);
    t.world.on = false;
    expect(await t.service.model(shell, false, 'live', 'download', true)).toBe(false);
    expect(await t.service.model(shell, false, 'live', 'cancel')).toBe(true);
    expect(act.mock.calls).toEqual([['live', 'download'], ['live', 'cancel']]);
    act.mockRestore();
  });

  it('turned off: the dictation is over, the engine goes, and a download stops; what there is stays', () => {
    const t = setup();
    const stop = vi.spyOn(SpeechModels.prototype, 'stop');
    t.talk();
    t.service.off();
    expect([t.signs().at(-1), made.engines.at(-1)!.told, stop.mock.calls.length]).toEqual(['off', 1, 1]);
    stop.mockRestore();
  });

  it('every box and Settings hear when you start and stop: the model that’s used can’t be removed meanwhile', () => {
    const t = setup();
    expect(t.service.writing).toBeNull();
    t.talk();
    const { changes } = t.world;
    expect([t.service.writing, changes > 0]).toEqual(['after', true]);
    t.service.act('w1', 'cancel');
    expect([t.service.writing, t.world.changes > changes]).toEqual([null, true]);
  });

  it('while one writes a dictation down, the other can be removed, and that one can’t', async () => {
    const t = setup();
    t.talk();
    await t.service.model({} as never, false, 'live', 'remove', true);
    await t.service.model({} as never, false, 'after', 'remove', true);
    expect([t.service.modelStates.live.is, t.service.modelStates.after.is, made.engines.at(-1)!.told]).toEqual(['none', 'ready', 0]);
  });

  it('one is removed: its own engine goes first, and the other’s stays', async () => {
    const t = setup();
    t.talk();
    t.service.act('w1', 'cancel');
    const engine = made.engines.at(-1)!;
    vi.useRealTimers();
    await t.service.model({} as never, false, 'live', 'remove', true);
    expect([engine.told, t.service.modelStates.live.is, t.service.modelStates.after.is]).toEqual([0, 'none', 'ready']);
    const removed = t.service.model({} as never, false, 'after', 'remove', true);
    await vi.waitFor(() => expect(engine.told).toBe(1));
    expect(t.service.modelStates.after.is).toBe('ready');
    engine.ended();
    await removed;
    expect(t.service.modelStates.after.is).toBe('none');
  });

  it('its engine’s process won’t go: nothing is removed, and the next engine still waits for that one', async () => {
    const t = setup();
    t.talk();
    t.service.act('w1', 'cancel');
    await vi.advanceTimersByTimeAsync(0);
    const first = made.engines.at(-1)!;
    const removed = t.service.model({} as never, false, 'after', 'remove', true);
    await vi.advanceTimersByTimeAsync(5000);
    await removed;
    expect([first.told, t.service.modelStates.after.is]).toEqual([1, 'ready']);
    // Asked again while it’s still there, and the other model, whose files it hasn’t.
    const again = t.service.model({} as never, false, 'after', 'remove', true);
    await vi.advanceTimersByTimeAsync(5000);
    await again;
    expect(t.service.modelStates.after.is).toBe('ready');
    t.world.kind = 'live';
    t.talk();
    expect(made.engines).toHaveLength(1);
    first.ended();
    await vi.advanceTimersByTimeAsync(0);
    expect(made.engines).toHaveLength(2);
  });

  it('Chord quits: a download is waited for too', async () => {
    const t = setup();
    let stopped = () => {};
    vi.spyOn(SpeechModels.prototype, 'stop').mockReturnValueOnce(new Promise<void>((done) => (stopped = done)));
    let over = false;
    void t.service.quit().then(() => (over = true));
    await vi.advanceTimersByTimeAsync(100);
    expect(over).toBe(false);
    stopped();
    await vi.advanceTimersByTimeAsync(0);
    expect(over).toBe(true);
    vi.restoreAllMocks();
  });
});
