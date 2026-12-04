/**
 * Both real speech models and a recording, for the E2E rows that need them (S21; .github/workflows/dictation-models.yml, or by hand):
 *
 *   node scripts/speech-model/share.mjs <folder>      then CHORD_E2E_SHARE=<folder>
 *
 * `speech-model` is Parakeet, `speech-model-live` the one that writes as you talk, `speech.wav` someone's sentence at 16 kHz. Each published file comes
 * from the place in Chord's own list (packages/core/src/speech-models.ts) and is held to its hash. About 1.3 GB, twice that while it works.
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { testTempBase } from '../test-temp.mjs';
import { split } from '../../apps/desktop/src/main/dictation/split.ts';

const root = resolve(import.meta.dirname, '../..');
const to = resolve(process.argv[2] ?? 'share');
const { rolldown } = await import(pathToFileURL(createRequire(join(root, 'apps/desktop/package.json')).resolve('rolldown')).href);
const list = join(testTempBase(), `speech-models-${process.pid}.mjs`);
const bundle = await rolldown({ input: join(root, 'packages/core/src/speech-models.ts'), platform: 'node', logLevel: 'warn' });
await bundle.write({ file: list, format: 'esm' });
await bundle.close();
const { NEMOTRON, PARAKEET } = await import(pathToFileURL(list).href);
rmSync(list);

async function sha256(path) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path, { highWaterMark: 1 << 22 })) hash.update(bytes);
  return hash.digest('hex');
}
async function get(url, path) {
  const reply = await fetch(url);
  if (!reply.ok || !reply.body) throw new Error(`${url}: ${reply.status}`);
  await pipeline(Readable.fromWeb(reply.body), createWriteStream(path));
}
const at = (model, file) => `https://huggingface.co/${model.source.repository}/resolve/${model.source.commit}/${file}`;

for (const [model, name] of [[PARAKEET, 'speech-model'], [NEMOTRON, 'speech-model-live']]) {
  const folder = join(to, name);
  // Also what was here already, or came out of a cache.
  const check = async () => {
    for (const { name: file, sha256: right } of model.files) if ((await sha256(join(folder, file))) !== right) throw new Error(`${model.name}: ${file} isn’t the right one. Delete ${folder}.`);
  };
  if (existsSync(join(folder, 'tokens.txt'))) {
    await check();
    continue;
  }
  const published = join(to, `${name}-published`);
  mkdirSync(published, { recursive: true });
  mkdirSync(folder, { recursive: true });
  for (const { name: file, sha256: right } of model.source.files) {
    await get(at(model, file), join(published, file));
    if ((await sha256(join(published, file))) !== right) throw new Error(`${model.name}: ${file} isn’t the pinned one.`);
  }
  await split(join(published, model.split.from), join(folder, model.split.graph), join(folder, model.split.data));
  for (const { name: file } of model.source.files) if (file !== model.split.from) cpSync(join(published, file), join(folder, file));
  await check();
  rmSync(published, { recursive: true });
  console.log(`${name}: ${model.name}`);
}

if (!existsSync(join(to, 'speech.wav'))) {
  // The recording that's beside Parakeet's files there, at 16 kHz.
  await get(at(PARAKEET, 'test_wavs/en.wav'), join(to, 'en.wav'));
  const file = readFileSync(join(to, 'en.wav'));
  const rate = file.readUInt32LE(24);
  const sound = file.subarray(file.indexOf('data') + 8);
  const samples = Math.floor(((sound.length >> 1) * 16_000) / rate);
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16_000, 24);
  wav.writeUInt32LE(32_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) wav.writeInt16LE(sound.readInt16LE(Math.floor((i * rate) / 16_000) * 2), 44 + i * 2);
  writeFileSync(join(to, 'speech.wav'), wav);
  rmSync(join(to, 'en.wav'));
}
