#!/usr/bin/env node
// The permissions an extension can name in this Electron, as Chromium and Electron list them, for core's words
// (packages/core/src/extension-permission-names.json). Electron's package doesn't have the lists, so they're read from the sources at
// its version's tags. Run it when Electron changes: a unit test fails until then, and until each new name has its words.
//
//   node scripts/dev/extension-permission-names.mjs
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const desktop = createRequire(join(root, 'apps/desktop/package.json'));
const { version } = JSON.parse(readFileSync(desktop.resolve('electron/package.json'), 'utf8'));

async function text(url, decode = (s) => s) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} from ${url}`);
  return decode(await response.text());
}
const electron = `https://raw.githubusercontent.com/electron/electron/v${version}`;
const chromium = /'chromium_version':\s*'([\d.]+)'/.exec(await text(`${electron}/DEPS`))?.[1];
if (!chromium) throw new Error('No Chromium version in Electron’s DEPS');

/** Chromium's JSON, with its comments and last commas. */
const features = (source) => JSON.parse(source.replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1'));
const lists = await Promise.all([
  text(`${electron}/shell/common/extensions/api/_permission_features.json`),
  text(`https://chromium.googlesource.com/chromium/src/+/refs/tags/${chromium}/extensions/common/api/_permission_features.json?format=TEXT`, (s) => Buffer.from(s, 'base64').toString('utf8')),
]);
/** Those an extension can have, not only an app or a component of Chromium's own. */
const forExtensions = (entry) => [entry].flat().some((f) => f.extension_types === 'all' || f.extension_types?.includes('extension'));
const names = [...new Set(lists.map(features).flatMap((list) => Object.keys(list).filter((name) => forExtensions(list[name]))))].sort();
const file = join(root, 'packages/core/src/extension-permission-names.json');
writeFileSync(file, `${JSON.stringify({ electron: version, chromium, names }, null, 2)}\n`);
console.log(`${names.length} names, from Electron ${version} and Chromium ${chromium}`);
