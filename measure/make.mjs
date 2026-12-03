// Puts the folder together: the bundle, the app's own built pages, and the model split as Chord does.
import { cpSync, mkdirSync } from 'node:fs'; import { createRequire } from 'node:module'; import { join, resolve } from 'node:path'; import { pathToFileURL } from 'node:url';
import { split } from '../apps/desktop/src/main/dictation/split.ts';
const root = resolve(import.meta.dirname, '..'), to = resolve(process.argv[2]), from = resolve(process.argv[3]);
const { rolldown } = await import(pathToFileURL(createRequire(join(root, 'apps/desktop/package.json')).resolve('rolldown')).href);
const bundle = await rolldown({ input: join(root, 'measure/live.ts'), platform: 'node', external: ['electron'], logLevel: 'warn', resolve: { alias: { '@chord/core/speech-models': join(root, 'packages/core/src/speech-models.ts'), '@chord/core/speech-model': join(root, 'packages/core/src/speech-model.ts'), '@chord/core': join(root, 'packages/core/src/index.ts') } } });
await bundle.write({ dir: to, format: 'esm', entryFileNames: 'main.mjs', codeSplitting: false }); await bundle.close();
for (const f of ['typing.html', 'typing-preload.cjs']) cpSync(join(root, 'measure', f), join(to, f));
cpSync(join(root, 'apps/desktop/out/main/dictation-engine'), join(to, 'out/main/dictation-engine'), { recursive: true });
mkdirSync(join(to, 'out/preload'), { recursive: true }); cpSync(join(root, 'apps/desktop/out/preload/dictation-port.cjs'), join(to, 'out/preload/dictation-port.cjs'));
mkdirSync(join(to, 'model'), { recursive: true }); const t = performance.now();
await split(join(from, 'encoder.int8.onnx'), join(to, 'model/encoder.onnx'), join(to, 'model/encoder.data')); console.log('RESULT split ms', Math.round(performance.now() - t));
for (const f of ['decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt']) cpSync(join(from, f), join(to, 'model', f));
