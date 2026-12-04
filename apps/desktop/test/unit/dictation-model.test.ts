/** Which speech model dictation uses (S21, main/dictation/model.ts): what you chose, what suits the computer, what's here. */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DICTATION_MODEL_IDS, dictationDefault, type DictationKind } from '@chord/core';
import { SPEECH_MODEL_PART } from '@chord/core/speech-model';
import { speechModelFor, SPEECH_MODELS } from '@chord/core/speech-models';
import { describe, expect, it, vi } from 'vitest';

const system = vi.hoisted(() => ({ languages: ['en-US'] }));
vi.mock('electron', () => ({ app: { runningUnderARM64Translation: false, getPreferredSystemLanguages: () => system.languages } }));
const { asComputer, firstLanguage, modelFolder, modelInUse, modelsHere, modelWanted, suited } = await import('../../src/main/dictation/model');

const BOTH: DictationKind[] = ['live', 'after'];

it.each<[DictationKind | null, DictationKind[], DictationKind, DictationKind | null, DictationKind]>([
  [null, BOTH, 'live', 'live', 'live'],
  [null, BOTH, 'after', 'after', 'after'],
  // You've chosen none, so nobody asks for another.
  [null, ['after'], 'live', 'after', 'after'],
  [null, ['live'], 'after', 'live', 'live'],
  [null, [], 'live', null, 'live'],
  ['after', BOTH, 'live', 'after', 'after'],
  ['live', BOTH, 'after', 'live', 'live'],
  // Chosen, and not here: the other is used till it is.
  ['live', ['after'], 'after', 'after', 'live'],
  ['live', ['after'], 'live', 'after', 'live'],
  ['after', ['live'], 'live', 'live', 'after'],
  ['after', [], 'live', null, 'after'],
])('chosen %s, here %j, %s suits: %s is used, %s wanted', (chosen, here, suits, used, wants) => expect([modelInUse(chosen, { here, suits }), modelWanted(chosen, { here, suits })]).toEqual([used, wants]));

describe('the system’s first language', () => {
  it.each<[string[], string | null]>([
    [['de-CH', 'en'], 'de'],
    [['EN'], 'en'],
    [['pt_BR.UTF-8'], 'pt'],
    [['zh-Hans-CN'], 'zh'],
    [['gsw-CH'], 'gsw'],
    [['C'], null],
    [['POSIX'], null],
    [['C.UTF-8'], null],
    [[''], null],
    [[], null],
  ])('%j: %s', (languages, first) => expect(firstLanguage(languages)).toBe(first));

  const strong = { cores: 8, memoryGB: 16, mac: null, measured: true };
  const weak = { ...strong, cores: 2 };
  it.each<[string | null, DictationKind, DictationKind, string | null]>([
    ['en', 'live', 'after', null],
    [null, 'live', 'after', null],
    // However fast the computer is: the other writes English alone.
    ['de', 'after', 'after', null],
    ['uk', 'after', 'after', null],
    // Neither writes it, and that's said.
    ['ja', 'live', 'after', 'ja'],
    ['nb', 'live', 'after', 'nb'],
  ])('%s: %s suits, on a slow computer %s; not written: %s', (language, fast, slow, unwritten) => expect([suited(language, strong), suited(language, weak)]).toEqual([fast, slow].map((suits) => ({ suits, unwritten }))));

  it('it’s asked of the system', () => {
    system.languages = ['fi-FI', 'en-US'];
    expect(modelsHere('none')).toEqual({ here: [], suits: 'after', unwritten: null });
    system.languages = ['ja-JP'];
    expect(modelsHere('none').unwritten).toBe('ja');
    system.languages = ['en-US'];
  });
});

it.each<[number, number, 'apple' | 'intel' | null, DictationKind]>([
  [4, 8, null, 'live'],
  // What a computer sold with 8 GB says it has.
  [8, 7.7, null, 'live'],
  [2, 16, null, 'after'],
  [3, 32, null, 'after'],
  [8, 7.4, null, 'after'],
  [8, 8, 'apple', 'after'],
  [8, 16, 'apple', 'live'],
  [12, 64, 'intel', 'after'],
])('%d processors, %d GB, a Mac: %s. %s', (cores, memoryGB, mac, kind) => {
  expect(dictationDefault({ cores, memoryGB, mac, measured: true })).toBe(kind);
  expect(dictationDefault({ cores, memoryGB, mac, measured: false })).toBe('after');
});

it.each([
  ['darwin', 'arm64', false, 'apple', true],
  ['darwin', 'x64', false, 'intel', true],
  // Rosetta: an Intel build on Apple’s processor.
  ['darwin', 'x64', true, 'intel', false],
  ['win32', 'arm64', false, null, true],
  ['win32', 'x64', false, null, true],
  ['win32', 'x64', true, null, false],
  ['linux', 'x64', false, null, true],
  ['linux', 'arm64', false, null, false],
])('%s on %s, translated: %s. A Mac’s processor: %s, measured: %s, and a GB is 1,024 MB', (platform, arch, translated, mac, measured) =>
  expect(asComputer({ platform, arch, translated, cores: 6, bytes: 8 * 1024 ** 3 })).toEqual({ cores: 6, memoryGB: 8, mac, measured }));

it('a model is here once all of its files are, whichever came last', () => {
  const root = mkdtempSync(join(tmpdir(), 'chord-models-'));
  expect(modelsHere(join(root, 'none')).here).toEqual([]);
  for (const kind of BOTH) {
    const { id, live, files } = speechModelFor(kind);
    expect([id, live]).toEqual([DICTATION_MODEL_IDS[kind], kind === 'live']);
    mkdirSync(modelFolder(root, kind));
    for (const { name } of files) {
      expect(modelsHere(root).here).not.toContain(kind);
      writeFileSync(join(modelFolder(root, kind), name), '');
    }
    for (const { name } of files) {
      rmSync(join(modelFolder(root, kind), name));
      expect(modelsHere(root).here, `with no ${name}`).not.toContain(kind);
      writeFileSync(join(modelFolder(root, kind), name), '');
    }
    expect(modelsHere(root).here).toContain(kind);
  }
  rmSync(root, { recursive: true, force: true });
});

describe('the pinned models', () => {
  it('each is what it was looked at as: its place, its size, what its list of words ends with', () => {
    expect(SPEECH_MODELS.map(({ id, live, blank, source, files }) => ({ id, live, blank, from: `${source.repository} at ${source.commit}`, published: source.files.map(({ name, size, sha256 }) => `${name} ${size} ${sha256.slice(0, 12)}`), loads: files.map(({ name, size }) => `${name} ${size}`) }))).toEqual([
      {
        id: 'e53d16cfa83d77ce',
        live: true,
        blank: 1024,
        from: 'csukuangfj2/sherpa-onnx-nemotron-speech-streaming-en-0.6b-1120ms-int8-2026-04-25 at b0b6bae3da99ea3d81b315ba018e951501850c2c',
        published: ['encoder.int8.onnx 652916852 7d2246da3c07', 'decoder.int8.onnx 7257753 0be9702c2f42', 'joiner.int8.onnx 1735862 a35eac38a22e', 'tokens.txt 8952 dc0b4584ab2e'],
        loads: ['encoder.onnx 42773089', 'encoder.data 610180864', 'decoder.int8.onnx 7257753', 'joiner.int8.onnx 1735862', 'tokens.txt 8952'],
      },
      {
        id: '90cc98ac34c262c0',
        live: false,
        blank: 8192,
        from: 'csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8 at ed5d745623472f97cfc2e6c2916ee248798fc5a8',
        published: ['encoder.int8.onnx 652282294 1afbe69c1ffd', 'decoder.int8.onnx 11845274 0222a8614729', 'joiner.int8.onnx 6355277 cbd02f3696e9', 'tokens.txt 93939 d58544679ea4'],
        loads: ['encoder.onnx 42497610', 'encoder.data 609820416', 'decoder.int8.onnx 11845274', 'joiner.int8.onnx 6355277', 'tokens.txt 93939'],
      },
    ]);
  });

  it.each(SPEECH_MODELS.map((model) => [model.name, model] as const))('%s: the folder’s name is its files’ hashes, and each has its parts', (_name, { id, files, source, split }) => {
    expect(id).toBe(createHash('sha256').update(files.map(({ name, sha256 }) => `${name} ${sha256}`).join('\n')).digest('hex').slice(0, 16));
    for (const { name, size, sha256, parts } of files) {
      expect([name, parts.length, new Set(parts).size, [sha256, ...parts].every((hash) => /^[0-9a-f]{64}$/.test(hash))]).toEqual([name, Math.ceil(size / SPEECH_MODEL_PART), parts.length, true]);
      // One that's a single part has one hash.
      if (parts.length === 1) expect(parts[0]).toBe(sha256);
    }
    // What's published and not split is what's loaded.
    const same = source.files.filter(({ name }) => name !== split!.from);
    expect(same).toEqual(files.filter(({ name }) => name !== split!.graph && name !== split!.data).map(({ name, size, sha256 }) => ({ name, size, sha256 })));
  });
});
