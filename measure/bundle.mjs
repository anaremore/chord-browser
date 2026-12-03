import { createRequire } from 'node:module'; import { join, resolve } from 'node:path';
const root = resolve(import.meta.dirname, '..'); const { rolldown } = await import(createRequire(join(root, 'apps/desktop/package.json')).resolve('rolldown'));
const b = await rolldown({ input: join(root, 'measure/pauses.ts'), platform: 'node', logLevel: 'warn', resolve: { alias: { '@chord/core': join(root, 'packages/core/src/index.ts') } } }); await b.write({ file: process.argv[2], format: 'esm' }); await b.close();
