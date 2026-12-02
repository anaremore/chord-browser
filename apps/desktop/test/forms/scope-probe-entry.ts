/**
 * Whether a click on a button submits a page's formless password field, after a scan: main's rule (`submitButtonWhy`)
 * first, then, where main didn't refuse, the component path (`componentSubmit`, #66), as the agent's click listener
 * asks. Bundled by scope-probe.spec.ts and run in the page.
 */
import { componentSubmit, scanDocument, submitButtonWhy } from '../../src/passwords/agent/scan';

/** The first element matching `selector` in the document or any open root in it. */
function deep(root: Document | ShadowRoot, selector: string): Element | null {
  const found = root.querySelector(selector);
  if (found) return found;
  for (const el of root.querySelectorAll('*')) {
    const inner = el.shadowRoot && deep(el.shadowRoot, selector);
    if (inner) return inner;
  }
  return null;
}

function probe(button: string): boolean | null {
  scanDocument(document);
  const field = deep(document, 'input[type=password]');
  const target = deep(document, button);
  if (!target || !field) return null;
  const main = submitButtonWhy(target, field, null, 'sign-in');
  if (main.button) return true;
  return main.why === 'refused' ? false : componentSubmit(target, field, 'sign-in', null);
}

(globalThis as unknown as { chordScopeProbe: typeof probe }).chordScopeProbe = probe;
