/**
 * The speech model's original encoder file (encoder.int8.onnx, as it's published) into the two Chord loads: encoder.onnx, the graph, and
 * encoder.data, its weights one after the other (S21). The same as convert.py, byte for byte, with no Python and no ONNX. The split itself is
 * Chord's own (apps/desktop/src/main/dictation/split.ts).
 *
 *   node scripts/speech-model/split.mjs <folder with the original files> <folder for Chord's>
 *
 * The original is checked against its pinned hash before anything is read from it, and all five against theirs before they're put in place:
 * until then they're in a folder of their own beside it.
 */
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { split } from '../../apps/desktop/src/main/dictation/split.ts';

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

/** The published encoder: csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8 on Hugging Face, at ed5d7456. The other three are Chord's as they are. */
const PUBLISHED = { name: 'encoder.int8.onnx', size: 652282294, sha: '1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479' };
const SPLIT = ['encoder.onnx', 'encoder.data'];

/** Which of `files` in `folder` aren't what's pinned. The size first, so nothing else is read whole. */
async function wrong(folder, files) {
  const names = [];
  for (const { name, size, sha } of files) {
    const path = join(folder, name);
    if (!existsSync(path) || statSync(path).size !== size || (await sha256(path)) !== sha) names.push(name);
  }
  return names;
}

/** From the folder with the published files to Chord's. Null, or why not; then nothing is in `to` that wasn't before. */
export async function make(from, to, { published = PUBLISHED, ours = pins() } = {}) {
  if (ours.length !== 5) return 'The list of files can’t be read.';
  // It's replaced, so it has to be ours, or nothing: never a folder someone named by mistake.
  const names = ours.map(({ name }) => name);
  if (existsSync(to) && !(statSync(to).isDirectory() && readdirSync(to).every((name) => names.includes(name)))) return `${to} isn’t empty, and isn’t only the speech model. Name another folder.`;
  const copied = ours.filter(({ name }) => !SPLIT.includes(name));
  const bad = await wrong(from, [published, ...copied]);
  if (bad.length) return `Not the published files: ${bad.join(', ')}.`;
  mkdirSync(dirname(resolve(to)), { recursive: true });
  const making = mkdtempSync(`${resolve(to)}-making-`);
  try {
    await split(join(from, published.name), join(making, 'encoder.onnx'), join(making, 'encoder.data'));
    for (const { name } of copied) copyFileSync(join(from, name), join(making, name));
    const off = await wrong(making, ours);
    if (off.length) return `They didn’t come out right: ${off.join(', ')}.`;
    rmSync(to, { recursive: true, force: true });
    renameSync(making, to);
    return null;
  } finally {
    rmSync(making, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [from, to] = process.argv.slice(2);
  if (!from || !to) throw new Error('node split.mjs <folder with the published files> <folder for Chord’s>');
  const started = performance.now();
  const problem = await make(from, to);
  console.log(problem ?? `All five files are right, in ${Math.round(performance.now() - started)} ms. They're in ${to}`);
  process.exitCode = problem ? 1 : 0;
}
