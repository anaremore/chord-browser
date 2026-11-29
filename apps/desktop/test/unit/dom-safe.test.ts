/**
 * #463 (round 1, S5): the page scripts never read a DOM property or call a DOM method a page can shadow (DOM
 * clobbering) straight off a page node: each goes through dom-safe.ts' DOM_LIB, by the prototype. This scans their
 * sources, so the class stays closed. A line that must read one directly says why, with `dom-ok:`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const CONTROL = join(__dirname, '../../src/main/control');
const SCRIPTS = ['snapshot.ts', 'act.ts', 'forms.ts', 'extract.ts', 'deep.ts', 'frame-chain.ts'];

/** Properties a form's named control can shadow, read (never assigned) straight off a node. */
const PROPS = /\.(childNodes|nodeType|parentNode|parentElement|firstChild|nextSibling|previousElementSibling|isContentEditable|shadowRoot|innerText|textContent|attributes|localName|hidden|ownerDocument|isConnected)\b(?!\s*=[^=])/g;
/** Methods it can shadow, called or read (a `typeof x.m` or `x.m &&` guard) straight off a node. */
const CALLS = /\.(getAttribute|hasAttribute|closest|matches|getBoundingClientRect|querySelector|querySelectorAll|getRootNode|contains|checkVisibility)\b(?!\s*=[^=])/g;

describe('the page scripts read the DOM through prototypes a page can’t shadow (#463)', () => {
  it('no direct read of a shadowable property or method in snapshot, act, forms, extract, deep or frame-chain', () => {
    const found: string[] = [];
    for (const file of SCRIPTS) {
      readFileSync(join(CONTROL, file), 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (line.includes('dom-ok:')) return;
          for (const m of [...line.matchAll(PROPS), ...line.matchAll(CALLS)]) found.push(`${file}:${i + 1}: …${line.slice(Math.max(0, m.index - 30), m.index + m[0].length).trim()}`);
        });
    }
    expect(found).toEqual([]);
  });

  it('the scan finds what it looks for (it isn’t vacuous)', () => {
    const lines = ['const a = el.parentElement;', "if (form.getAttribute('x')) {}", 'n = up(n) || (n.getRootNode && root(n).host);', 'b.textContent = "set";', 'const c = n.localName; // dom-ok: a test'];
    const hits = lines.filter((l) => !l.includes('dom-ok:') && (l.match(PROPS) || l.match(CALLS)));
    expect(hits).toEqual(['const a = el.parentElement;', "if (form.getAttribute('x')) {}", 'n = up(n) || (n.getRootNode && root(n).host);']);
  });
});

/**
 * #472: a script that calls DOM_LIB's helpers has DOM_LIB (round 1's undo script called `domConnected` without it, so
 * Undo threw and put nothing back). Each template literal in the page-script files that uses a helper includes a
 * library that brings DOM_LIB, or is a fragment that's only ever included in one that does.
 */
const LIBS = /\$\{[^}]*\b(DOM_LIB|FORM_LIB|SNAPSHOT_LIB|TEXT_LIB|OPEN_LIB|FIND_LIB)\b/;
const USES = /\bdom[A-Z]\w*\(|\bDOM_(?!LIB\b)[A-Z_]+\b/;
const FRAGMENTS = ['DOM_LIB', 'FRAME_KEY_LIB', 'SHOWN_LIB', 'FRAME_CHAIN_FN'];

/** Where a template is missing its library: `file:line name`. */
function libless(file: string, source: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(/`((?:[^`\\]|\\.)*)`/gs)) {
    const body = m[1]!;
    const before = source.slice(0, m.index);
    const name = [...before.matchAll(/(?:const|function) (\w+)/g)].pop()?.[1] ?? '?';
    const fragment = FRAGMENTS.includes(name);
    const includes = FRAGMENTS.some((f) => body.includes(`\${${f}}`));
    if ((USES.test(body) && !fragment) || includes) if (!LIBS.test(body)) out.push(`${file}:${before.split('\n').length} ${name}`);
  }
  return out;
}

describe('a script that uses DOM_LIB has it (#472)', () => {
  it('every page script that calls a helper, or includes a fragment that does, includes DOM_LIB', () => {
    const found = [...SCRIPTS, 'dom-safe.ts'].flatMap((file) => libless(file, readFileSync(join(CONTROL, file), 'utf8')));
    expect(found).toEqual([]);
  });

  it('it finds a script without one (round 1’s undo script, before)', () => {
    const undo = 'function undoScript() {\n  return String.raw`((args) => {\n  ${WRITE_LIB}\n  if (!domConnected(el)) return;\n})`;\n}';
    expect(libless('forms.ts', undo)).toEqual(['forms.ts:2 undoScript']);
    expect(libless('forms.ts', undo.replace('${WRITE_LIB}', '${DOM_LIB}\n  ${WRITE_LIB}'))).toEqual([]);
  });
});
