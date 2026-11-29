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
