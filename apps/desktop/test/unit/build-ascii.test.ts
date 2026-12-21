/**
 * The preloads' output in ASCII (#926; src/preload/build-ascii.ts, used by electron.vite.config.ts once a preload is
 * minified): wherever a minifier leaves a character past ASCII, its escape means the same, and nothing past ASCII is left.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext, Script } from 'node:vm';
import { expect, it } from 'vitest';
import { asciiOnly } from '../../src/preload/build-ascii';

it.each<[string, string]>([
  ['a string', "'Chord doesn’t sign agents in'"],
  ['a template', '`its frame didn’t load ${1 + 1}`'],
  ['a regular expression', "/^didn’t$/.test('didn’t')"],
  ['a regular expression with u, an emoji in it', "/^😀’$/u.test('😀’')"],
  ['a character class with u', "/^[😀]$/u.test('😀')"],
  ['a character class with v', "/^[😀-🙏]$/v.test('😀')"],
  ['an emoji in a string, as UTF-16', "'😀'.length"],
  ['an identifier', 'const café = 2; café * 3'],
  ['a comment across lines', "/* didn’t */\n7"],
])('%s means the same, in ASCII', (_where, code) => {
  const escaped = asciiOnly(code);
  expect(escaped).toMatch(/^[\t\n\r -~]*$/);
  expect(runInNewContext(escaped)).toEqual(runInNewContext(code));
});

it('states the tagged-template .raw limit: String.raw sees the six-character escape', () => {
  const escaped = asciiOnly('String.raw`don’t`');
  expect(escaped).toMatch(/^[\t\n\r -~]*$/);
  expect(runInNewContext(escaped)).toBe('don\\u2019t');
});

it('built preloads in out/preload (when present) are pure ASCII and valid scripts', () => {
  const dir = resolve(import.meta.dirname, '../../out/preload');
  if (!existsSync(dir)) return;
  const files = readdirSync(dir).filter((f) => f.endsWith('.cjs') || f.endsWith('.js') || f.endsWith('.mjs'));
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    const code = readFileSync(resolve(dir, file), 'utf8');
    expect(code, file).toMatch(/^[\t\n\r -~]*$/);
    expect(() => new Script(code, { filename: file }), file).not.toThrow();
  }
});
