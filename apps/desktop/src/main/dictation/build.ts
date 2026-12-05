/**
 * Builds the microphone view's two scripts (S21, microphone.ts) and the speech engine page's files (page.ts has the list): its two scripts, ONNX Runtime's WebAssembly build as it
 * was published, the speech detector, and the check's tiny model. Used by the build (electron.vite.config.ts emits them in
 * out/main/dictation-engine, so they're in the app's archive) and by the E2E tests, which put their own worker in.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { rolldown } from 'rolldown';

/** One script of the page, with everything in it but ONNX Runtime's two files, which threads load by name. */
export async function bundleEngineScript(input: string, minify = true): Promise<string> {
  const bundle = await rolldown({
    input,
    platform: 'browser',
    // The build of onnxruntime-web that leaves its own two files out, and on the CPU alone.
    resolve: { conditionNames: ['onnxruntime-web-use-extern-wasm', 'import', 'browser', 'default'] },
    logLevel: 'warn',
  });
  try {
    const { output } = await bundle.generate({ format: 'esm', minify, codeSplitting: false });
    return output[0].code;
  } finally {
    await bundle.close();
  }
}

/** The microphone view's two scripts, by name. `root` is its source (src/renderer/dictation-microphone). */
export async function microphoneFiles(root: string, minify = true): Promise<Map<string, string>> {
  return new Map([
    ['capture.js', await bundleEngineScript(join(root, 'capture.ts'), minify)],
    ['worklet.js', await bundleEngineScript(join(root, 'worklet.ts'), minify)],
  ]);
}

/** Every file of the page, by name. `root` is the page's source (src/renderer/dictation-engine). */
export async function engineFiles(root: string, minify = true): Promise<Map<string, string | Uint8Array>> {
  const ort = dirname(createRequire(join(root, 'worker.ts')).resolve('onnxruntime-web/ort-wasm-simd-threaded.wasm'));
  return new Map<string, string | Uint8Array>([
    ['start.js', await bundleEngineScript(join(root, 'start.ts'), minify)],
    ['engine.js', await bundleEngineScript(join(root, 'worker.ts'), minify)],
    ...['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm'].map((name) => [name, readFileSync(join(ort, name))] as const),
    ...['check.onnx', 'speech.onnx'].map((name) => [name, readFileSync(join(root, name))] as const),
  ]);
}
