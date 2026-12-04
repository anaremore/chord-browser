/** The speech model's encoder, split into its graph and its weights (S21, scripts/speech-model/split.mjs). With a model of a few hundred bytes; the real one's two files match convert.py's by hash, by hand. */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { split } from '../../apps/desktop/src/main/dictation/split';
import { make } from '../speech-model/split.mjs';

let folder: string;
beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), 'chord-split-'))));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const varint = (n: number): number[] => (n < 128 ? [n] : [(n % 128) | 128, ...varint(Math.floor(n / 128))]);
const field = (number: number, value: Uint8Array | number[]) => Buffer.from([...varint(number * 8 + 2), ...varint(value.length), ...value]);
const text = (number: number, value: string) => field(number, Buffer.from(value));
const weight = (name: string, bytes: Buffer, more: number[] = []) => field(5, Buffer.concat([Buffer.from([8, 4]), text(8, name), field(9, bytes), Buffer.from(more)]));
const outside = (name: string, offset: number, length: number) =>
  field(5, Buffer.concat([Buffer.from([8, 4]), text(8, name), ...Object.entries({ location: 'encoder.data', offset, length }).map(([k, v]) => field(13, Buffer.concat([text(1, k), text(2, String(v))]))), Buffer.from([112, 1])]));
const run = async (model: Buffer) => {
  writeFileSync(join(folder, 'model'), model);
  await split(join(folder, 'model'), join(folder, 'graph'), join(folder, 'data'));
  return [readFileSync(join(folder, 'graph')), readFileSync(join(folder, 'data'))];
};

it('big weights go out one after the other, as they are; small ones and everything else stay', async () => {
  const [a, b, small] = [Buffer.alloc(3000, 1), Buffer.alloc(1024, 2), Buffer.alloc(1023, 3)];
  const node = text(1, 'a node');
  const end = text(14, 'after');
  // The second says where its bytes are already: in the graph.
  const model = Buffer.concat([Buffer.from([8, 8]), field(7, Buffer.concat([node, weight('a', a), weight('small', small), weight('b', b, [112, 0])])), end]);
  const [graph, data] = await run(model);
  expect(data!.equals(Buffer.concat([a, b]))).toBe(true);
  expect(graph!.equals(Buffer.concat([Buffer.from([8, 8]), field(7, Buffer.concat([node, outside('a', 0, 3000), weight('small', small), outside('b', 3000, 1024)])), end]))).toBe(true);
});

it('a file that’s cut short, or isn’t one, is refused', async () => {
  const model = field(7, weight('a', Buffer.alloc(3000, 1)));
  await expect(run(model.subarray(0, 2000))).rejects.toThrow('Not a model file.');
  await expect(run(Buffer.from('<!doctype html><title>Sign in</title>'))).rejects.toThrow('Not a model file.');
  // A length that says far more than there is, or than anything in a model has: nothing is made ready for it.
  await expect(run(Buffer.from([0x3a, 0xff, 0xff, 0xff, 0xff, 0xff, 0x0f, 1, 2]))).rejects.toThrow('Not a model file.');
});

it('a file of nothing but tiny parts is refused before they’re all held', { timeout: 30_000 }, async () => {
  await expect(run(Buffer.alloc(220_000, Buffer.from([8, 1])))).rejects.toThrow('Not a model file.');
});

it('only the published file is read, and only what’s right is put in place', async () => {
  const pin = (name: string, bytes: Buffer) => ({ name, size: bytes.length, sha: createHash('sha256').update(bytes).digest('hex') });
  const model = field(7, weight('a', Buffer.alloc(3000, 1)));
  const [graph, data] = await run(model);
  const rest = ['decoder', 'joiner', 'tokens'];
  const files = { published: pin('published', model), ours: [pin('encoder.onnx', graph!), pin('encoder.data', data!), ...rest.map((name) => pin(name, Buffer.from(name)))] };
  const [from, to] = [join(folder, 'from'), join(folder, 'to')];
  const put = (published: Buffer) => {
    mkdirSync(from, { recursive: true });
    writeFileSync(join(from, 'published'), published);
    for (const name of rest) writeFileSync(join(from, name), name);
  };
  const left = () => readdirSync(folder).filter((name) => name.startsWith('to')).sort();
  // One byte of it changed, then one of the others gone: nothing is made.
  const changed = Buffer.from(model);
  changed[100]! ^= 1;
  put(changed);
  expect(await make(from, to, files)).toBe('Not the published files: published.');
  put(model);
  rmSync(join(from, 'joiner'));
  expect(await make(from, to, files)).toBe('Not the published files: joiner.');
  expect(left()).toEqual([]);
  // It comes out otherwise than what's pinned: what was there stays.
  put(model);
  mkdirSync(to);
  writeFileSync(join(to, 'tokens'), 'the last one');
  const [, ...others] = files.ours;
  expect(await make(from, to, { ...files, ours: [pin('encoder.onnx', Buffer.from('x')), ...others] })).toBe('They didn’t come out right: encoder.onnx.');
  expect([left(), readFileSync(join(to, 'tokens'), 'utf8')]).toEqual([['to'], 'the last one']);
  // A folder of yours, named by mistake, or a file: refused before anything is read, and untouched.
  const mine = join(folder, 'Documents');
  mkdirSync(join(mine, 'letters'), { recursive: true });
  writeFileSync(join(mine, 'tokens'), 'mine');
  for (const wrong of [mine, join(mine, 'tokens')]) expect(await make(from, wrong, files)).toContain('Name another folder.');
  expect([readdirSync(mine).sort(), readFileSync(join(mine, 'tokens'), 'utf8')]).toEqual([['letters', 'tokens'], 'mine']);
  expect(await make(from, to, files)).toBeNull();
  expect([left(), readdirSync(to).sort()]).toEqual([['to'], ['decoder', 'encoder.data', 'encoder.onnx', 'joiner', 'tokens']]);
  expect(existsSync(join(from, 'published'))).toBe(true);
  expect(await make(from, to, { ...files, ours: [] })).toBe('The list of files can’t be read.');
});
