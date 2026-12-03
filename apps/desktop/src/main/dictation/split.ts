/**
 * A speech model's published encoder file into the two Chord loads (S21 slice 4): the graph, and its weights one after the other. Byte for
 * byte what scripts/speech-model/convert.py makes, with no ONNX: a walk over the file's own structure (protobuf), which copies each weight as it
 * is. Only ever of a file whose hash is the pinned one (model-files.ts), and it refuses what it doesn't know all the same.
 *
 * Nothing but Node's own here: scripts/speech-model/split.mjs is this, by hand.
 */
import { open, type FileHandle } from 'node:fs/promises';

/** Weights smaller than this stay in the graph (convert.py's `size_threshold`). */
const SMALL = 1024;
/** Read and written at once. */
const CHUNK = 4 * 1024 * 1024;
/** A message has no more parts than this: the model's have a few thousand. */
const PARTS = 100_000;
/** A message that isn't a weight is held whole: none of the model's is near this, and nothing that lies about its length gets there. */
const MOST = 64 * 1024 * 1024;

const varint = (n: number): Buffer => {
  const bytes: number[] = [];
  for (; n > 127; n = Math.floor(n / 128)) bytes.push((n % 128) | 128);
  return Buffer.from([...bytes, n]);
};
const field = (number: number, bytes: Buffer): Buffer => Buffer.concat([varint(number * 8 + 2), varint(bytes.length), bytes]);
const text = (number: number, value: string): Buffer => field(number, Buffer.from(value));

interface Field {
  number: number;
  start: number;
  value: number;
  end: number;
}

/** `rest`: called after each chunk with how many bytes it had, so the one who asked can give way to the rest of the computer. */
export async function split(original: string, graphFile: string, dataFile: string, rest: (bytes: number) => Promise<void> | void = () => undefined): Promise<void> {
  const source = await open(original, 'r');
  const data = await open(dataFile, 'w').catch(async (error: unknown) => {
    await source.close();
    throw error;
  });
  let graph: FileHandle | null = null;
  try {
    const { size } = await source.stat();
    const read = async (at: number, length: number): Promise<Buffer> => {
      if (length > MOST) throw new Error('Not a model file.');
      const bytes = Buffer.allocUnsafe(length);
      for (let got = 0; got < length; ) {
        const { bytesRead } = await source.read(bytes, got, length - got, at + got);
        if (bytesRead === 0) throw new Error('The file is cut short.');
        got += bytesRead;
      }
      return bytes;
    };
    const put = async (file: FileHandle, bytes: Buffer) => {
      for (let done = 0; done < bytes.length; ) done += (await file.write(bytes, done, bytes.length - done)).bytesWritten;
    };
    /** The fields of a message at `from`..`to`: the number of each, and where it is. */
    const fields = async (from: number, to: number): Promise<Field[]> => {
      const list: Field[] = [];
      for (let at = from; at < to; ) {
        const head = await read(at, Math.min(20, to - at));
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
        if (value + length > to || list.length === PARTS) throw new Error('Not a model file.');
        list.push({ number: Math.floor(key / 8), start: at, value, end: value + length });
        at = value + length;
      }
      return list;
    };
    const copy = async (parts: readonly Field[]) => Buffer.concat(await Promise.all(parts.map((f) => read(f.start, f.end - f.start))));
    let offset = 0;
    // A weight: what it says of itself, then where its bytes are now (13), and that they're outside the graph (14, which some say already).
    const tensor = async (from: number, to: number): Promise<Buffer> => {
      const parts = await fields(from, to);
      const raw = parts.find((f) => f.number === 9);
      if (!raw || raw.end - raw.value < SMALL) return read(from, to - from);
      const length = raw.end - raw.value;
      for (let at = raw.value; at < raw.end; at += CHUNK) {
        const bytes = Math.min(CHUNK, raw.end - at);
        await put(data, await read(at, bytes));
        await rest(bytes);
      }
      const entries = Object.entries({ location: 'encoder.data', offset: String(offset), length: String(length) }).map(([key, value]) => field(13, Buffer.concat([text(1, key), text(2, value)])));
      offset += length;
      return Buffer.concat([await copy(parts.filter((f) => f !== raw && f.number !== 14)), ...entries, varint(14 * 8), varint(1)]);
    };
    const model: Buffer[] = [];
    for (const part of await fields(0, size)) {
      if (part.number !== 7) {
        model.push(await copy([part]));
        continue;
      }
      const inside: Buffer[] = [];
      for (const f of await fields(part.value, part.end)) inside.push(f.number === 5 ? field(5, await tensor(f.value, f.end)) : await copy([f]));
      model.push(field(7, Buffer.concat(inside)));
    }
    graph = await open(graphFile, 'w');
    for (const bytes of model) await put(graph, bytes);
    await graph.sync();
    await data.sync();
  } finally {
    await Promise.all([source.close(), data.close(), graph?.close()]);
  }
}
