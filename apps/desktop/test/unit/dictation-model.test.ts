/** Which speech model dictation uses (S21, main/dictation/model.ts): what you chose, what suits the computer, what's here. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DICTATION_MODEL_IDS, dictationDefault, type DictationKind } from '@chord/core';
import { speechModelFor } from '@chord/core/speech-models';
import { expect, it } from 'vitest';
import { modelFolder, modelInUse, modelsHere } from '../../src/main/dictation/model';

const BOTH: DictationKind[] = ['live', 'after'];

it.each<[DictationKind | null, DictationKind[], DictationKind, DictationKind | null]>([
  [null, BOTH, 'live', 'live'],
  [null, BOTH, 'after', 'after'],
  [null, ['after'], 'live', 'after'],
  [null, ['live'], 'after', 'live'],
  [null, [], 'live', null],
  ['after', BOTH, 'live', 'after'],
  ['live', BOTH, 'after', 'live'],
  // Chosen, and not here: never the other one in its place.
  ['live', ['after'], 'after', null],
  ['after', ['live'], 'live', null],
])('chosen %s, here %j, %s suits: %s', (chosen, here, suits, used) => expect(modelInUse(chosen, { here, suits })).toBe(used));

it.each([
  [4, 8, 'live', false],
  // What a computer sold with 8 GB says it has.
  [8, 7.7, 'live', false],
  [8, 16, 'after', true],
  [2, 16, 'after', false],
  [3, 32, 'after', false],
  [8, 5.9, 'after', false],
])('%d processors and %d GB: %s (an Intel Mac: %s)', (cores, memoryGB, kind, intelMac) => expect(dictationDefault({ cores, memoryGB, intelMac })).toBe(kind));

it('a model is here once the last of its files and its words are', () => {
  const root = mkdtempSync(join(tmpdir(), 'chord-models-'));
  expect(modelsHere(join(root, 'none')).here).toEqual([]);
  for (const kind of BOTH) {
    expect(speechModelFor(kind)).toMatchObject({ id: DICTATION_MODEL_IDS[kind], live: kind === 'live' });
    mkdirSync(modelFolder(root, kind));
    writeFileSync(join(modelFolder(root, kind), 'encoder.data'), '');
  }
  writeFileSync(join(modelFolder(root, 'after'), 'tokens.txt'), '');
  expect(modelsHere(root).here).toEqual(['after']);
  rmSync(root, { recursive: true, force: true });
});
