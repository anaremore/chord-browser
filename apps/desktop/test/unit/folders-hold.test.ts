/** The build's check that no chunk of main's looks for files from where it is (main/folders-hold.ts). */
import { describe, expect, it } from 'vitest';
import { asksWhereItIs } from '../../src/main/folders-hold';

describe('a chunk that asks where it is', () => {
  it.each([
    ['const root = resolve(import.meta.dirname, "../renderer");'],
    ['const root = resolve(import.meta.dirname);'],
    ['const here = fileURLToPath(import.meta.url);'],
    ['new URL("../x.js", import.meta.url)'],
    ['dirname(import.meta.filename)'],
    ['join(__dirname, "x")'],
    // Beside the bundler's own.
    ['var icon = join(import.meta.dirname, "./icon.ico"); join(import.meta.dirname, "../preload/x.cjs")'],
    ['createRequire(import.meta.url)("./x")'],
  ])('is refused: %s', (code) => {
    expect(asksWhereItIs('chunks/protocol-abc.js', code)).toBe(true);
    // One of out/main's own files may.
    expect(asksWhereItIs('app.js', code)).toBe(false);
  });

  it('not for what the bundler writes itself', () => {
    expect(asksWhereItIs('chunks/keyboard-abc.js', 'var icon_default = join(import.meta.dirname, "./icon-BQHdQaj8.ico");')).toBe(false);
    expect(asksWhereItIs('chunks/rolldown-runtime-abc.js', 'var __require = (() => createRequire(import.meta.url))();')).toBe(false);
    expect(asksWhereItIs('chunks/x.js', 'import.meta.env; "dirname"')).toBe(false);
  });
});
