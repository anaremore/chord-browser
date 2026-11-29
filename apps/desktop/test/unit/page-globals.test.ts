/**
 * #499 (Fable's S1): Chord's own state in a page's world is never a plain global name. A page's named elements
 * (`<div id=x>`, `<form name=x>`, `<iframe name=x>`) show through as `globalThis.x` in Chord's worlds too, so a page
 * could stand in for one read before it's set (#472, #499). Every `__chord…` name in the apps' and packages' sources is
 * a `Symbol.for('__chord…')` key, which no element's id or name can be; the few that aren't are in ALLOWED, with why.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '../../../..');
const SOURCES = ['apps', 'packages'].flatMap((top) => readdirSync(join(ROOT, top)).map((name) => join(ROOT, top, name, 'src')));
const FILE = /\.(ts|tsx|mts|mjs|js)$/;

/** The names that aren't Symbol.for keys, by file and their text, and why. Each must still be there. */
const ALLOWED: [file: string, text: string, why: string][] = [
  ['apps/desktop/src/main/screen-share.ts', '`__chordSharing${KEY}`', 'a name with a random key a page can’t write as an id (its own issue: the key is per launch)'],
  ['apps/desktop/src/main/screen-share.ts', '`__chordStopSharing${KEY}`', 'the same'],
];

function filesUnder(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const path = join(dir, name);
    if (name === 'node_modules' || name === 'out' || name === 'dist') return [];
    return statSync(path).isDirectory() ? filesUnder(path) : FILE.test(name) ? [path] : [];
  });
}

/** Each `__chord…` name that isn't a `Symbol.for` key: `file:line: …text`. */
function plainNames(file: string, source: string): string[] {
  const found: string[] = [];
  source.split('\n').forEach((line, i) => {
    if (ALLOWED.some(([f, text]) => f === file && line.includes(text))) return;
    for (const m of line.matchAll(/__chord[A-Za-z]\w*/g)) {
      const before = line.slice(0, m.index);
      // A key, or a page's element named after one (`<div id=__chord…>`, in a comment saying what's guarded against).
      if (before.endsWith("Symbol.for('") || /id="?$/.test(before)) continue;
      found.push(`${file}:${i + 1}: …${line.slice(Math.max(0, m.index - 30), m.index + m[0].length).trim()}`);
    }
  });
  return found;
}

describe('Chord’s own state in a page’s world is a Symbol.for key, never a plain name a page can stand in for (#499)', () => {
  it('no plain __chord… name in the apps’ or packages’ sources', () => {
    const files = SOURCES.flatMap(filesUnder);
    expect(files.length, 'the sources were found').toBeGreaterThan(100);
    const found = files.flatMap((path) => {
      const file = relative(ROOT, path).split('\\').join('/');
      return plainNames(file, readFileSync(path, 'utf8'));
    });
    expect(found).toEqual([]);
  });

  it('each allowed line is still there, once', () => {
    expect(ALLOWED.map(([file, text]) => readFileSync(join(ROOT, file), 'utf8').split(text).length - 1)).toEqual(ALLOWED.map(() => 1));
  });

  it('it finds a plain name, in code or a comment, and passes a key', () => {
    const source = ["if (globalThis.__chordPaused) {}", "const flag = '__chordPasswordsAgent';", ' * kept as `__chordShot`', "globalThis[Symbol.for('__chordPaused')] = [];", "// a page's <div id=__chordSizer>"].join('\n');
    expect(plainNames('x.ts', source).map((s) => s.split(':')[1])).toEqual(['1', '2', '3']);
  });
});
