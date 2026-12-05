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
  put('_locales/pt_BR', `\uFEFF${JSON.stringify({ name: { message: 'Recortes' }, here: { message: 'Só aqui' } })}`);
  put('_locales/de', '{ not json');
  put('../elsewhere', JSON.stringify({ here: { message: 'Not its own' } }));
});
afterAll(() => rmSync(join(dir, '..'), { recursive: true, force: true }));

it.each<[string, Record<string, unknown>, string]>([
  ['plain', { name: 'Note Clipper' }, 'Note Clipper'],
  ['none', {}, ''],
  ['one that isn’t a text', { name: 3 }, ''],
  ['in English, though its default is another', { name: '__MSG_name__', default_locale: 'pt_BR' }, 'Note Clipper'],
  ['with the key’s letters written otherwise', { name: '__MSG_NAME__', default_locale: 'en' }, 'Note Clipper'],
  ['its default, for what there isn’t in English', { name: '__MSG_here__', default_locale: 'pt_BR' }, 'Só aqui'],
  ['more than the one', { name: '__MSG_name__: __MSG_only__', default_locale: 'en' }, 'Note Clipper: Only here'],
  ['with places in it', { name: '__MSG_of__', default_locale: 'en' }, 'Clipper for you, '],
  ['none by that key', { name: '__MSG_nothing__', default_locale: 'en' }, '__MSG_nothing__'],
  ['a name with a dash is none to Chromium', { name: '__MSG_na-me__', default_locale: 'en' }, '__MSG_na-me__'],
  ['one that isn’t a text there', { name: '__MSG_odd__', default_locale: 'en' }, '__MSG_odd__'],
  ['messages that can’t be read', { name: '__MSG_here__', default_locale: 'de' }, '__MSG_here__'],
  ['a default that isn’t a language: never a path', { name: '__MSG_here__', default_locale: '../../elsewhere' }, '__MSG_here__'],
])('%s', (_what, manifest, name) => {
  expect(packageName(dir, manifest)).toBe(name);
});
