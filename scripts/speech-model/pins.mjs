/**
 * Writes a speech model's list of files, packages/core/src/speech-model.ts (Parakeet's) or speech-model-live.ts (the one that writes
 * while you talk): each with its size and SHA-256, and the SHA-256 of each 16 MB of it (S21). By hand, when a model changes:
 *
 *     node scripts/speech-model/pins.mjs <folder with the model's files> [live]
 *
 * The folder: decoder.int8.onnx, joiner.int8.onnx, tokens.txt and encoder.int8.onnx from where the model's `source` says
 * (packages/core/src/speech-models.ts), then encoder.onnx and encoder.data from split.mjs.
 */
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const PART = 16 * 1024 * 1024;
const NAMES = ['encoder.onnx', 'encoder.data', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt'];
const folder = resolve(process.argv[2] ?? '.');
const live = process.argv[3] === 'live';

const list = readFileSync(join(folder, 'tokens.txt'), 'utf8').trim().split('\n');
// The engine page only sends their numbers, so nothing that can't be seen may be in the list (plan.md: *The engine page*).
const unseen = list.map((line) => line.slice(0, line.lastIndexOf(' '))).filter((bit) => !/^<.+>$/.test(bit) && /[\p{C}\p{Default_Ignorable_Code_Point}\u2800\s]/u.test(bit));
if (unseen.length > 0) throw new Error(`Characters that can't be seen, in ${unseen.length} tokens: ${JSON.stringify(unseen.slice(0, 5))}`);
const tokens = list.length;
const files = [];
for (const name of NAMES) {
  const whole = createHash('sha256');
  const parts = [];
  let size = 0;
  for await (const chunk of createReadStream(join(folder, name), { highWaterMark: PART })) {
    whole.update(chunk);
    size += chunk.length;
    parts.push(createHash('sha256').update(chunk).digest('hex'));
  }
  files.push({ name, size, sha256: whole.digest('hex'), parts });
}
const text = files
  .map((f) => `  {\n    name: '${f.name}',\n    size: ${f.size},\n    sha256: '${f.sha256}',\n    parts: [\n${f.parts.map((p) => `      '${p}',\n`).join('')}    ],\n  },\n`)
  .join('');
const first = `/**
 * Parakeet TDT 0.6b v3 by NVIDIA (CC BY 4.0), int8, converted (S21): what Chord loads of it. Written by
 * scripts/speech-model/pins.mjs; never by hand. A module of its own, so only what loads a model carries its list.
 */

export interface SpeechModelFile {
  readonly name: string;
  readonly size: number;
  readonly sha256: string;
  /** The SHA-256 of each \`SPEECH_MODEL_PART\` bytes, in order; the last is of what's left. */
  readonly parts: readonly string[];
}

export const SPEECH_MODEL_PART = 16 * 1024 * 1024;

export const SPEECH_MODEL: readonly SpeechModelFile[] = [
${text}];

/** A model's list of words' bits: main's own, never the engine page's. */
export const SPEECH_TOKENS = 'tokens.txt';

/** The last token in it: nothing said. */
export const SPEECH_BLANK = ${tokens - 1};
`;
const second = `/**
 * Nemotron Speech Streaming 0.6b by NVIDIA (NVIDIA Open Model License), int8, converted, in steps of 1.12 s (S21, #724): what Chord
 * loads of it. Written by scripts/speech-model/pins.mjs; never by hand.
 */
import type { SpeechModelFile } from './speech-model';

export const LIVE_MODEL: readonly SpeechModelFile[] = [
${text}];

/** The last token in its list: nothing said. */
export const LIVE_BLANK = ${tokens - 1};
`;
writeFileSync(resolve(import.meta.dirname, '../../packages/core/src', live ? 'speech-model-live.ts' : 'speech-model.ts'), live ? second : first);
console.log(`Its folder's name (DICTATION_MODEL_IDS): ${createHash('sha256').update(files.map((f) => `${f.name} ${f.sha256}`).join('\n')).digest('hex').slice(0, 16)}`);
console.log(files.map((f) => `${f.name}: ${f.size} bytes, ${f.parts.length} parts`).join('\n'));
