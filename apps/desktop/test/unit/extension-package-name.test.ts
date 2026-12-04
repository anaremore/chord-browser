/** An extension's name before it's loaded (main/extensions/package-name.ts; S24's H6): as Chromium has it once it is. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { packageName } from '../../src/main/extensions/package-name';

let dir: string;
beforeAll(() => {
  const base = mkdtempSync(join(tmpdir(), 'chord-name-'));
  dir = join(base, 'extension');
  const put = (folder: string, text: string) => (mkdirSync(join(dir, folder), { recursive: true }), writeFileSync(join(dir, folder, 'messages.json'), text));
  put('_locales/en', JSON.stringify({ Name: { message: 'Note Clipper' }, only: { message: 'Only here' }, of: { message: 'Clipper for $WHO$, $none$', placeholders: { who: { content: 'you' } } }, odd: { message: 3 } }));
  put('_locales/pt_BR', `\uFEFF${JSON.stringify({ name: { message: 'Recortes' } })}`);
  put('_locales/pt', JSON.stringify({ name: { message: 'Recortes de Portugal' } }));
  put('_locales/de', '{ not json');
  put('../elsewhere', JSON.stringify({ name: { message: 'Not its own' } }));
});
afterAll(() => rmSync(join(dir, '..'), { recursive: true, force: true }));

it.each<[string, Record<string, unknown>, string, string]>([
  ['plain', { name: 'Note Clipper' }, 'en-US', 'Note Clipper'],
  ['none', {}, 'en-US', ''],
  ['one that isn’t a text', { name: 3 }, 'en-US', ''],
  ['its language’s region', { name: '__MSG_name__', default_locale: 'en' }, 'pt-BR', 'Recortes'],
  ['its language', { name: '__MSG_name__', default_locale: 'en' }, 'pt-PT', 'Recortes de Portugal'],
  ['its default, with the key’s letters written otherwise', { name: '__MSG_NAME__', default_locale: 'en' }, 'fr', 'Note Clipper'],
  ['its default, for what its language hasn’t', { name: '__MSG_only__', default_locale: 'en' }, 'pt-BR', 'Only here'],
  ['its default, in other letters than its folder', { name: '__MSG_name__', default_locale: 'PT-br' }, 'fr', 'Recortes'],
  ['a name with a dash is none to Chromium', { name: '__MSG_na-me__', default_locale: 'en' }, 'en', '__MSG_na-me__'],
  ['messages that can’t be read', { name: '__MSG_name__', default_locale: 'en' }, 'de', 'Note Clipper'],
  ['more than the one', { name: '__MSG_name__: __MSG_only__', default_locale: 'en' }, 'en', 'Note Clipper: Only here'],
  ['with places in it', { name: '__MSG_of__', default_locale: 'en' }, 'en', 'Clipper for you, '],
  ['none by that key', { name: '__MSG_nothing__', default_locale: 'en' }, 'en', '__MSG_nothing__'],
  ['one that isn’t a text there', { name: '__MSG_odd__', default_locale: 'en' }, 'en', '__MSG_odd__'],
  ['a default that isn’t a language: never a path', { name: '__MSG_name__', default_locale: '../../elsewhere' }, 'fr', '__MSG_name__'],
])('%s', (_what, manifest, language, name) => {
  expect(packageName(dir, manifest, language)).toBe(name);
});
