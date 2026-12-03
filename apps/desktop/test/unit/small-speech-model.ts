/** A speech model of a few thousand bytes (S21 slice 4), made up: what's published, what Chord makes of it, and its entry. Never a real one's file. */
import { createHash } from 'node:crypto';
import type { SpeechModel } from '@chord/core/speech-models';

/** A model's id, from its files' hashes. */
export const speechModelId = (files: readonly { name: string; sha256: string }[]): string => createHash('sha256').update(files.map(({ name, sha256 }) => `${name} ${sha256}`).join('\n')).digest('hex').slice(0, 16);

const varint = (n: number): number[] => (n < 128 ? [n] : [(n % 128) | 128, ...varint(Math.floor(n / 128))]);
const field = (number: number, value: Uint8Array | number[]) => Buffer.from([...varint(number * 8 + 2), ...varint(value.length), ...value]);
const text = (number: number, value: string) => field(number, Buffer.from(value));
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

const weights = Buffer.from(Array.from({ length: 40_000 }, (_, i) => (i * 7) % 256));
const at = Object.entries({ location: 'encoder.data', offset: 0, length: weights.length }).map(([k, v]) => field(13, Buffer.concat([text(1, k), text(2, String(v))])));
const published: Record<string, Buffer> = {
  'encoder.int8.onnx': field(7, field(5, Buffer.concat([text(8, 'w'), field(9, weights)]))),
  'decoder.int8.onnx': Buffer.alloc(3000, 1),
  'joiner.int8.onnx': Buffer.alloc(2000, 2),
  'tokens.txt': Buffer.from('▁hello 0\n▁there 1\n<blk> 2\n'),
};
const { 'encoder.int8.onnx': _encoder, ...others } = published;
const files: Record<string, Buffer> = { 'encoder.onnx': field(7, field(5, Buffer.concat([text(8, 'w'), ...at, Buffer.from([112, 1])]))), 'encoder.data': weights, ...others };
const pins = (list: Record<string, Buffer>) => Object.entries(list).map(([name, bytes]) => ({ name, size: bytes.length, sha256: sha256(bytes), parts: [sha256(bytes)] }));

export const SMALL = { published, files };
export const SMALL_MODEL: SpeechModel = {
  id: speechModelId(pins(files)),
  name: 'A small one',
  live: false,
  credit: 'Nobody’s.',
  languages: 'None',
  source: { site: 'Hugging Face', repository: 'someone/a-small-one', commit: 'c0c0', files: pins(published).map(({ name, size, sha256: hash }) => ({ name, size, sha256: hash })) },
  split: { from: 'encoder.int8.onnx', graph: 'encoder.onnx', data: 'encoder.data' },
  files: pins(files),
  blank: 2,
};
