/**
 * #463 (round 1, S5): the page scripts never read a DOM property or call a DOM method a page can shadow (DOM
 * clobbering) straight off a page node: each goes through dom-safe.ts' DOM_LIB, by the prototype. This scans their
 * sources, so the class stays closed. A line that must read one directly is in ALLOWED with why (here, never in the
 * scripts themselves, which ship to the page: #472 round 2).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const CONTROL = join(__dirname, '../../src/main/control');
const SCRIPTS = ['snapshot.ts', 'act.ts', 'forms.ts', 'extract.ts', 'deep.ts', 'frame-chain.ts', 'guard-world.ts'];

/** Properties a form's named control can shadow, read (never assigned) straight off a node. */
const PROPS = /\.(childNodes|nodeType|parentNode|parentElement|firstChild|nextSibling|previousElementSibling|isContentEditable|shadowRoot|innerText|textContent|attributes|localName|hidden|ownerDocument|isConnected)\b(?!\s*=[^=])/g;
/** Methods it can shadow, called or read (a `typeof x.m` or `x.m &&` guard) straight off a node. */
const CALLS = /\.(getAttribute|hasAttribute|closest|matches|getBoundingClientRect|querySelector|querySelectorAll|getRootNode|contains|checkVisibility|focus|dispatchEvent|scrollIntoView|animate)\b(?!\s*=[^=])/g;

/** The lines that read one directly, by their file and their text, and why that's safe. Each must still be there. */
const ALLOWED: [file: string, text: string, why: string][] = [
  ['act.ts', 'Element.prototype.closest.call(formOf', 'the form window’s own prototype, never off the form'],
  ['act.ts', "matchMedia('(prefers-reduced-motion: reduce)').matches", 'a media query, not a node'],
  ['forms.ts', "matchMedia('(prefers-reduced-motion: reduce)').matches", 'a media query, not a node'],
  ['act.ts', "for (const f of d.querySelectorAll('iframe, frame'))", 'SETTLE_SCRIPT has no DOM_LIB: a document’s own frames'],
  ['snapshot.ts', 'const has = () => { const b = document.body;', 'SHOWS_SCRIPT has no DOM_LIB: the document’s own body'],
  ['guard-world.ts', 'dispatch = ET.dispatchEvent', 'EventTarget’s prototype, never off a node'],
  ['guard-world.ts', 'function () { return this.shadowRoot; }', 'only where there’s no Element: the unit tests’ stand-ins'],
];

function directReads(file: string, source: string): string[] {
  const found: string[] = [];
  source.split('\n').forEach((line, i) => {
    if (ALLOWED.some(([f, text]) => f === file && line.includes(text))) return;
    for (const m of [...line.matchAll(PROPS), ...line.matchAll(CALLS)]) found.push(`${file}:${i + 1}: …${line.slice(Math.max(0, m.index - 30), m.index + m[0].length).trim()}`);
  });
  return found;
}

describe('the page scripts read the DOM through prototypes a page can’t shadow (#463)', () => {
  it('no direct read of a shadowable property or method in the page scripts', () => {
    expect(SCRIPTS.flatMap((file) => directReads(file, readFileSync(join(CONTROL, file), 'utf8')))).toEqual([]);
  });

  it('each allowed line is still there, once (a stale entry would let a new one through)', () => {
    const counts = ALLOWED.map(([file, text]) => `${file}: ${readFileSync(join(CONTROL, file), 'utf8').split(text).length - 1}`);
    expect(counts).toEqual(ALLOWED.map(([file]) => `${file}: 1`));
  });

  it('the scan finds what it looks for (it isn’t vacuous)', () => {
    const source = ['const a = el.parentElement;', "if (form.getAttribute('x')) {}", 'n = up(n) || (n.getRootNode && root(n).host);', 'el.focus({ preventScroll: true });', 'b.textContent = "set";'].join('\n');
    expect(directReads('x.ts', source).map((s) => s.split(':')[1])).toEqual(['1', '2', '3', '4']);
  });
});

/**
 * #472: a script that calls DOM_LIB's helpers has DOM_LIB (round 1's undo script called `domConnected` without it, so
 * Undo threw and put nothing back). Which consts bring DOM_LIB is read from what they are, never trusted by name (round
 * 2, Opus): DOM_LIB, a template that includes one that does, or an array joined from one that does. Each template that
 * calls a helper includes one (every name in that `${…}`, so both sides of a choice); a fragment (included in others,
 * never sent alone) is checked where it's included instead.
 */
const USES = /\bdom[A-Z]\w*\(|\bDOM_(?!LIB\b)[A-Z_]+\b/;
const FRAGMENTS = ['DOM_LIB', 'FRAME_KEY_LIB', 'SHOWN_LIB', 'FRAME_CHAIN_FN', 'TEXT_LIB', 'WRITE_LIB'];

type Template = { file: string; line: number; name: string; body: string };

function templatesOf(file: string, source: string): Template[] {
  return [...source.matchAll(/`((?:[^`\\]|\\.)*)`/gs)].map((m) => {
    const before = source.slice(0, m.index);
    return { file, line: before.split('\n').length, name: [...before.matchAll(/(?:const|function) (\w+)/g)].pop()?.[1] ?? '?', body: m[1]! };
  });
}

/** The consts that bring DOM_LIB, by their contents. */
function libsOf(sources: string[], templates: Template[]): Set<string> {
  const arrays = sources.flatMap((s) => [...s.matchAll(/const (\w+) = \[([^\]]*)\]\.join/g)].map((m) => [m[1]!, m[2]!.split(',').map((x) => x.trim())] as const));
  const libs = new Set(['DOM_LIB']);
  for (let grew = true; grew; ) {
    grew = false;
    for (const t of templates) {
      if (libs.has(t.name) || ![...libs].some((l) => t.body.includes(`\${${l}}`))) continue;
      libs.add(t.name);
      grew = true;
    }
    for (const [name, parts] of arrays) {
      if (libs.has(name) || !parts.some((p) => libs.has(p))) continue;
      libs.add(name);
      grew = true;
    }
  }
  return libs;
}

/** Where a template is missing its library: `file:line name`. */
function libless(templates: Template[], libs: Set<string>): string[] {
  const brings = (body: string) =>
    [...body.matchAll(/\$\{([^}]*)\}/g)].some((m) => {
      const names = m[1]!.match(/\b[A-Z][A-Z0-9_]+\b/g) ?? [];
      return names.length > 0 && names.every((n) => libs.has(n));
    });
  return templates
    .filter((t) => (USES.test(t.body) && !FRAGMENTS.includes(t.name)) || FRAGMENTS.some((f) => t.body.includes(`\${${f}}`)))
    .filter((t) => !brings(t.body))
    .map((t) => `${t.file}:${t.line} ${t.name}`);
}

function check(files: [string, string][]): string[] {
  const templates = files.flatMap(([file, source]) => templatesOf(file, source));
  return libless(templates, libsOf(files.map(([, s]) => s), templates));
}

describe('a script that uses DOM_LIB has it (#472)', () => {
  it('every page script that calls a helper, or includes a fragment that does, includes DOM_LIB', () => {
    expect(check([...SCRIPTS, 'dom-safe.ts'].map((file) => [file, readFileSync(join(CONTROL, file), 'utf8')]))).toEqual([]);
  });

  it('it finds a script without one: round 1’s undo script, and a joined lib that lost DOM_LIB', () => {
    const undo = 'function undoScript() {\n  return String.raw`((args) => {\n  ${WRITE_LIB}\n  if (!domConnected(el)) return;\n})`;\n}';
    expect(check([['forms.ts', undo]])).toEqual(['forms.ts:2 undoScript']);
    expect(check([['forms.ts', undo.replace('${WRITE_LIB}', '${DOM_LIB}\n  ${WRITE_LIB}')]])).toEqual([]);
    // A lib joined from parts, trusted only for what it's joined from (Opus's nit: FIND_LIB without DOM_LIB).
    const find = (parts: string) => `const FIND_LIB = [${parts}].join('\\n');\nconst look = \`(() => {\n\${frames ? OPEN_LIB : FIND_LIB}\nif (domConnected(el)) return;\n})\`;\nconst OPEN_LIB = [DOM_LIB, X].join('\\n');`;
    expect(check([['deep.ts', find('DOM_LIB, SNAPSHOT_FIND')]])).toEqual([]);
    expect(check([['deep.ts', find('SNAPSHOT_FIND')]])).toEqual(['deep.ts:2 look']);
  });
});
