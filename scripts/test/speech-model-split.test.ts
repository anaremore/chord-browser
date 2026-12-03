/** The speech model's encoder, split into its graph and its weights (S21, scripts/speech-model/split.mjs). With a model of a few hundred bytes; the real one's two files match convert.py's by hash, by hand. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { split } from '../speech-model/split.mjs';

let folder: string;
beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), 'chord-split-'))));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const varint = (n: number): number[] => (n < 128 ? [n] : [(n % 128) | 128, ...varint(Math.floor(n / 128))]);
const field = (number: number, value: Uint8Array | number[]) => Buffer.from([...varint(number * 8 + 2), ...varint(value.length), ...value]);
const text = (number: number, value: string) => field(number, Buffer.from(value));
const weight = (name: string, bytes: Buffer, more: number[] = []) => field(5, Buffer.concat([Buffer.from([8, 4]), text(8, name), field(9, bytes), Buffer.from(more)]));
const outside = (name: string, offset: number, length: number) =>
  field(5, Buffer.concat([Buffer.from([8, 4]), text(8, name), ...Object.entries({ location: 'encoder.data', offset, length }).map(([k, v]) => field(13, Buffer.concat([text(1, k), text(2, String(v))]))), Buffer.from([112, 1])]));
const run = (model: Buffer) => {
  writeFileSync(join(folder, 'model'), model);
  split(join(folder, 'model'), join(folder, 'graph'), join(folder, 'data'));
  return [readFileSync(join(folder, 'graph')), readFileSync(join(folder, 'data'))];
};

it('big weights go out one after the other, as they are; small ones and everything else stay', () => {
  const [a, b, small] = [Buffer.alloc(3000, 1), Buffer.alloc(1024, 2), Buffer.alloc(1023, 3)];
  const node = text(1, 'a node');
  const end = text(14, 'after');
  // The second says where its bytes are already: in the graph.
  const model = Buffer.concat([Buffer.from([8, 8]), field(7, Buffer.concat([node, weight('a', a), weight('small', small), weight('b', b, [112, 0])])), end]);
  const [graph, data] = run(model);
  expect(data!.equals(Buffer.concat([a, b]))).toBe(true);
  expect(graph!.equals(Buffer.concat([Buffer.from([8, 8]), field(7, Buffer.concat([node, outside('a', 0, 3000), weight('small', small), outside('b', 3000, 1024)])), end]))).toBe(true);
});

it('a file that’s cut short, or isn’t one, is refused', () => {
  const model = field(7, weight('a', Buffer.alloc(3000, 1)));
  expect(() => run(model.subarray(0, 2000))).toThrow('Not a model file.');
  expect(() => run(Buffer.from('<!doctype html><title>Sign in</title>'))).toThrow('Not a model file.');
});
