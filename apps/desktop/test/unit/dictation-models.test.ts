/** Chord's two speech models (S21 slice 4, main/dictation/models.ts): what you asked for, one at a time, and what can't be done now. With made-up models and files that are served at once. */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DICTATION_MODEL_IDS, type DictationKind } from '@chord/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Ask } from '../../src/main/dictation/fetch-file';
import { runModelJob, type ModelJob } from '../../src/main/dictation/model-job';
import { SMALL, SMALL_MODEL } from './small-speech-model';

vi.mock('electron', () => ({ net: {}, session: {} }));
const { SpeechModels, workIn } = await import('../../src/main/dictation/models');

/** Real files: a busy disk takes its time. */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const soon = (is: () => void) => vi.waitFor(is, { timeout: 30_000 });

let root: string;
beforeEach(() => void (root = mkdtempSync(join(tmpdir(), 'chord-models-'))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

function setup() {
  const world = { writes: null as DictationKind | null, held: false, asked: [] as string[], here: [] as DictationKind[], first: [] as boolean[], removed: [] as DictationKind[], ended: [] as DictationKind[], changes: 0 };
  let go: (() => void) | null = null;
  const ask: Ask = async (url, _from, signal) => {
    world.asked.push(url);
    const body = (async function* () {
      if (world.held) await new Promise<void>((done, fail) => ((go = done), signal.addEventListener('abort', () => fail(new Error('stopped')))));
      yield SMALL.published[url.split(' ')[1]!]!;
    })();
    return { status: 200, header: () => null, body, drop: () => undefined };
  };
  const models = new SpeechModels({
    root,
    worker: '',
    writes: (kind) => world.writes === kind,
    endEngine: async (kind) => (world.ended.push(kind), true),
    here: (kind, first) => {
      // By then it's on the disk, under its own name: it's one of those that are here.
      expect(existsSync(join(root, DICTATION_MODEL_IDS[kind]))).toBe(true);
      world.here.push(kind);
      world.first.push(first);
    },
    removed: (kind) => void world.removed.push(kind),
    changed: () => void world.changes++,
    model: (kind) => ({ ...SMALL_MODEL, id: DICTATION_MODEL_IDS[kind], name: kind }),
    work: (job: ModelJob) => runModelJob(job),
    source: { address: (model, file) => `${model.name} ${file}`, allowed: () => true, ready: async () => undefined, ask },
  });
  const is = () => [models.states.live.is, models.states.after.is];
  return { world, models, is, go: () => go?.() };
}

it('the one you asked for is fetched, and used once it’s here; not the other', async () => {
  const t = setup();
  await t.models.act('after', 'download');
  await soon(() => expect(t.is()).toEqual(['none', 'ready']));
  expect([t.world.here, t.world.asked.every((url) => url.startsWith('after ')), t.world.changes > 2]).toEqual([['after'], true, true]);
  // And there as Chord starts again, with nothing asked or said.
  const again = setup();
  expect([again.is(), again.world.here, again.world.asked]).toEqual([['none', 'ready'], [], []]);
  // Something else about it changes: it was used already, and you may have chosen the other since.
  await t.models.act('after', 'remove');
  t.world.here.length = 0;
  await t.models.act('live', 'download');
  await soon(() => expect(t.is()).toEqual(['ready', 'none']));
  expect(t.world.here).toEqual(['live']);
});

it('the first one there is, or one with the other here already: by the disk as it is then', async () => {
  const t = setup();
  const gets = async (kind: DictationKind) => {
    await t.models.act(kind, 'download');
    await soon(() => expect(t.models.states[kind].is).toBe('ready'));
  };
  await gets('after');
  await gets('live');
  await t.models.act('after', 'remove');
  await gets('after');
  await t.models.act('after', 'remove');
  await t.models.act('live', 'remove');
  await gets('live');
  expect([t.world.here, t.world.first]).toEqual([['after', 'live', 'after', 'live'], [true, false, false, true]]);
});

it('one at a time: the other waits until that one is over, whoever asked', async () => {
  const t = setup();
  t.world.held = true;
  await t.models.act('live', 'download');
  await t.models.act('after', 'download');
  await t.models.act('live', 'download');
  expect(t.is()).toEqual(['fetching', 'none']);
  await soon(() => expect(t.world.asked).toHaveLength(1));
  await t.models.act('live', 'cancel');
  expect([t.is(), existsSync(join(root, `${DICTATION_MODEL_IDS.live}.part`))]).toEqual([['none', 'none'], false]);
  t.world.held = false;
  await t.models.act('after', 'download');
  await soon(() => expect(t.is()).toEqual(['none', 'ready']));
  expect(t.world.here).toEqual(['after']);
});

it('cancelled in the moment it’s done: it’s there, and isn’t your choice', async () => {
  const t = setup();
  t.world.held = true;
  await t.models.act('live', 'download');
  await soon(() => expect(t.world.asked).toHaveLength(1));
  const cancelled = t.models.act('live', 'cancel');
  // As if its last rename had come first.
  mkdirSync(join(root, DICTATION_MODEL_IDS.live));
  for (const [name, bytes] of Object.entries(SMALL.files)) writeFileSync(join(root, DICTATION_MODEL_IDS.live, name), bytes);
  await cancelled;
  expect([t.is()[0], t.world.here]).toEqual(['ready', []]);
  // And *Cancel* for one that's here takes nothing, whoever sends it.
  await t.models.act('live', 'cancel');
  expect(t.is()[0]).toBe('ready');
});

it('the one that writes a dictation down isn’t removed meanwhile; the other is, by itself', async () => {
  const t = setup();
  for (const kind of ['live', 'after'] as const) {
    await t.models.act(kind, 'download');
    await soon(() => expect(t.models.states[kind].is).toBe('ready'));
  }
  t.world.writes = 'live';
  await t.models.act('live', 'remove');
  expect([t.is(), t.world.ended]).toEqual([['ready', 'ready'], []]);
  await t.models.act('after', 'remove');
  expect([t.is(), t.world.ended, t.world.removed]).toEqual([['ready', 'none'], ['after'], ['after']]);
  t.world.writes = null;
  await t.models.act('live', 'remove');
  expect([t.is(), t.world.removed]).toEqual([['none', 'none'], ['after', 'live']]);
  // There's nothing to take away: it isn't said that you did.
  await t.models.act('live', 'remove');
  expect(t.world.removed).toHaveLength(2);
});

it('Chord quits: it stops with what there is, and none starts; it stays open after all: one can', async () => {
  const t = setup();
  t.world.held = true;
  await t.models.act('live', 'download');
  await soon(() => expect(t.world.asked).toHaveLength(1));
  await t.models.quit();
  expect(t.models.states.live).toMatchObject({ is: 'stopped', why: 'you' });
  await t.models.act('live', 'download');
  expect(t.is()[0]).toBe('stopped');
  t.models.stay();
  t.world.held = false;
  await t.models.act('live', 'download');
  await soon(() => expect(t.is()[0]).toBe('ready'));
});

it('removed while it’s fetched: it isn’t your choice, whatever comes of it', async () => {
  const t = setup();
  t.world.held = true;
  await t.models.act('live', 'download');
  await soon(() => expect(t.world.asked).toHaveLength(1));
  await t.models.act('live', 'remove');
  // Put there by hand.
  mkdirSync(join(root, DICTATION_MODEL_IDS.live));
  for (const [name, bytes] of Object.entries(SMALL.files)) writeFileSync(join(root, DICTATION_MODEL_IDS.live, name), bytes);
  t.models.lookAgain();
  await t.models.act('live', 'remove');
  expect([t.is()[0], t.world.here]).toEqual(['none', []]);
});

it('what’s left of a removed one goes as dictation is first used', async () => {
  const left = join(root, `${DICTATION_MODEL_IDS.live}-0123abcd.gone`);
  mkdirSync(left);
  writeFileSync(join(left, 'encoder.data'), 'much');
  setup();
  await soon(() => expect(existsSync(left)).toBe(false));
});

it('a model’s folder is deleted by hand while Chord is open, or put there: it looks again, and what’s wrong is still said', async () => {
  const t = setup();
  await t.models.act('live', 'download');
  await soon(() => expect(t.is()[0]).toBe('ready'));
  rmSync(join(root, DICTATION_MODEL_IDS.live), { recursive: true });
  t.models.lookAgain();
  expect(t.is()).toEqual(['none', 'none']);
  await t.models.act('live', 'download');
  await soon(() => expect(t.is()[0]).toBe('ready'));
  writeFileSync(join(root, DICTATION_MODEL_IDS.live, 'tokens.txt'), 'another list');
  await t.models.suspect('live');
  t.models.lookAgain();
  expect(t.is()[0]).toBe('damaged');
  t.world.held = true;
  await t.models.act('live', 'download');
  t.models.lookAgain();
  expect(t.is()[0]).toBe('fetching');
  await t.models.stop();
});

it('a damaged one goes, and only that one', async () => {
  const t = setup();
  for (const kind of ['live', 'after'] as const) {
    await t.models.act(kind, 'download');
    await soon(() => expect(t.models.states[kind].is).toBe('ready'));
  }
  expect(await t.models.suspect('live')).toBe(false);
  writeFileSync(join(root, DICTATION_MODEL_IDS.live, 'tokens.txt'), 'another list');
  expect([await t.models.suspect('live'), t.is()]).toEqual([true, ['damaged', 'ready']]);
});

it.each<[string, string, unknown]>([
  ['says how far it is, and answers', "p.postMessage({ did: 3 }); p.postMessage({ did: 4 }); p.postMessage({ wrong: ['a'] });", { wrong: ['a'] }],
  ['throws', "throw new Error('no room');", { failed: 'no room' }],
  ['ends with nothing said', 'process.exit(0);', { failed: 'it ended' }],
])('a worker that %s', async (what, body, answer) => {
  const file = join(root, 'worker.mjs');
  writeFileSync(file, `import { parentPort as p } from 'node:worker_threads'; ${body}`);
  const did = vi.fn();
  expect(await workIn(file, { op: 'check', files: [], gentle: false }, new AbortController().signal, did)).toEqual(answer);
  expect(did.mock.calls.flat()).toEqual(what.startsWith('says') ? [3, 4] : []);
});

it('a worker told to end is gone before that’s said', async () => {
  const file = join(root, 'worker.mjs');
  writeFileSync(file, "setInterval(() => undefined, 1000);");
  for (const before of [true, false]) {
    const stop = new AbortController();
    if (before) stop.abort();
    const done = workIn(file, { op: 'check', files: [], gentle: false }, stop.signal, () => undefined);
    if (!before) setTimeout(() => stop.abort(), 50);
    expect(await done).toEqual({ failed: 'it ended' });
  }
});
