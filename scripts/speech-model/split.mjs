/**
 * The speech model's original encoder file (encoder.int8.onnx, as it's published) into the two Chord loads: encoder.onnx, the graph, and
 * encoder.data, its weights one after the other (S21). The same as convert.py, byte for byte, with no Python and no ONNX: a walk over the
 * file's own structure (protobuf), which copies each weight as it is.
 *
 *   node scripts/speech-model/split.mjs <folder with the original files> <folder for Chord's>
 *
 * It copies the other three files too, checks all five against the pinned hashes, and leaves nothing behind when one is wrong.
 */
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, createReadStream, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Weights smaller than this stay in the graph (convert.py's `size_threshold`). */
const SMALL = 1024;

const varint = (n) => {
  const bytes = [];
  for (; n > 127; n = Math.floor(n / 128)) bytes.push((n % 128) | 128);
  return Buffer.from([...bytes, n]);
};
const field = (number, bytes) => Buffer.concat([varint(number * 8 + 2), varint(bytes.length), bytes]);
const text = (number, value) => field(number, Buffer.from(value));

/** The fields of a message at `from`..`to` in the file: number, where its value is, and the whole of it. */
function* fields(read, from, to) {
  for (let at = from; at < to; ) {
    const head = read(at, Math.min(20, to - at));
    let i = 0;
    const next = () => {
      let value = 0;
      for (let scale = 1; ; scale *= 128) {
        const byte = head[i++];
        if (byte === undefined) throw new Error('Not a model file.');
        value += (byte & 127) * scale;
        if (byte < 128) return value;
      }
    };
    const key = next();
    const kind = key % 8;
    let length = 0;
    if (kind === 0) next();
    else if (kind === 2) length = next();
    else if (kind === 5) length = 4;
    else if (kind === 1) length = 8;
    else throw new Error('Not a model file.');
    const value = at + i;
    if (value + length > to) throw new Error('Not a model file.');
    yield { number: Math.floor(key / 8), start: at, value, end: value + length };
    at = value + length;
  }
}

export function split(original, graphFile, dataFile) {
  const source = openSync(original, 'r');
  const data = openSync(dataFile, 'w');
  try {
    const read = (at, length) => {
      const bytes = Buffer.allocUnsafe(length);
      for (let got = 0; got < length; ) {
        const n = readSync(source, bytes, got, length - got, at + got);
        if (n === 0) throw new Error('The file is cut short.');
        got += n;
      }
      return bytes;
    };
    const size = fstatSync(source).size;
    let offset = 0;
    // A weight: what it says of itself, then where its bytes are now (13), and that they're outside the graph (14, which some say already).
    const tensor = (from, to) => {
      const parts = [...fields(read, from, to)];
      const raw = parts.find((f) => f.number === 9);
      if (!raw || raw.end - raw.value < SMALL) return read(from, to - from);
      const length = raw.end - raw.value;
      for (let at = raw.value; at < raw.end; at += 1 << 24) writeSync(data, read(at, Math.min(1 << 24, raw.end - at)));
      const entries = [['location', 'encoder.data'], ['offset', String(offset)], ['length', String(length)]].map(([key, value]) => field(13, Buffer.concat([text(1, key), text(2, value)])));
      offset += length;
      return Buffer.concat([...parts.filter((f) => f !== raw && f.number !== 14).map((f) => read(f.start, f.end - f.start)), ...entries, varint(14 * 8), varint(1)]);
    };
    const model = [];
    for (const part of fields(read, 0, size)) {
      if (part.number !== 7) model.push(read(part.start, part.end - part.start));
      else model.push(field(7, Buffer.concat([...fields(read, part.value, part.end)].map((f) => (f.number === 5 ? field(5, tensor(f.value, f.end)) : read(f.start, f.end - f.start))))));
    }
    const graph = openSync(graphFile, 'w');
    for (const bytes of model) writeSync(graph, bytes);
    closeSync(graph);
  } finally {
    closeSync(source);
    closeSync(data);
  }
}

async function sha256(path) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path, { highWaterMark: 1 << 22 })) hash.update(bytes);
  return hash.digest('hex');
}

/** The pinned files, from Chord's own list, or from a copy of it beside this script. */
function pins() {
  const list = [join(import.meta.dirname, '../../packages/core/src/speech-model.ts'), join(import.meta.dirname, 'speech-model.ts')].find(existsSync);
  return [...readFileSync(list, 'utf8').matchAll(/name: '([^']+)',\s+size: (\d+),\s+sha256: '([0-9a-f]{64})'/g)].map(([, name, size, sha]) => ({ name, size: Number(size), sha }));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [from, to] = process.argv.slice(2);
  if (!from || !to) throw new Error('node split.mjs <folder with the original files> <folder for Chord’s>');
  const started = performance.now();
  mkdirSync(to, { recursive: true });
  split(join(from, 'encoder.int8.onnx'), join(to, 'encoder.onnx'), join(to, 'encoder.data'));
  for (const name of ['decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt']) copyFileSync(join(from, name), join(to, name));
  const done = Math.round(performance.now() - started);
  const files = pins();
  if (files.length !== 5) throw new Error('The list of files can’t be read.');
  const wrong = [];
  for (const { name, sha } of files) if ((await sha256(join(to, name))) !== sha) wrong.push(name);
  if (wrong.length) {
    for (const { name } of files) rmSync(join(to, name), { force: true });
    console.error(`Not the files Chord uses: ${wrong.join(', ')}. Nothing was kept.`);
    process.exit(1);
  }
  console.log(`All five files match. Split in ${done} ms; with the check ${Math.round(performance.now() - started)} ms. They're in ${to}`);
}
