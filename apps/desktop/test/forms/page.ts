/**
 * The corpus suite's script in each page (corpus.spec.ts bundles it as the agent is built,
 * src/passwords/build.ts): the agent's own scan and classifier, run in Chromium on a corpus
 * file or one of Chord's fixtures, with each field's label from the file.
 */
import { classifyPasswordForm, type PasswordFieldRole, type PasswordFormKind, type PasswordFormRecord } from '@chord/core';
import { componentForm, scanDocument, submittedWhy, type ScannedForm } from '../../src/passwords/agent/scan';

/** One field as the suite scores it. */
interface PageField {
  /** Its index among the page's `[data-manual-scoring]` fields, or -1. */
  readonly index: number;
  /** DuckDuckGo's `data-manual-scoring`, or null. */
  readonly label: string | null;
  /** Chord's fixtures' `data-chord-expect`: the role it must get (`none` for none), or null. */
  readonly expect: string | null;
  readonly field: string;
  readonly role: PasswordFieldRole | null;
}

export interface PageResult {
  readonly fields: PageField[];
  /** Labelled fields the scan didn't take. */
  readonly missing: { index: number; label: string }[];
  /** Each form's kind, where it has a credential. */
  readonly kinds: (PasswordFormKind | null)[];
  /** The scan's records, with each field's label: for tuning the classifier in Node. */
  readonly records: (PasswordFormRecord & { labels: (string | null)[] })[];
  /** Chord's fixtures' fields with an expectation the scan never took (`name#id: expected`), in open shadow roots too. */
  readonly unscanned: string[];
}

/** Every element matching `selector` in the document and its open shadow roots, roots inside roots too. */
function deepAll(selector: string, root: Document | ShadowRoot = document): Element[] {
  const out = [...root.querySelectorAll(selector)];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const inner = (n as Element).shadowRoot;
    if (inner) out.push(...deepAll(selector, inner));
  }
  return out;
}

function scan(): PageResult {
  const labelled = [...document.querySelectorAll('[data-manual-scoring]')];
  const forms = scanDocument(document);
  const seen = new Set<Element>();
  const fields: PageField[] = [];
  const kinds: (PasswordFormKind | null)[] = [];
  const records: PageResult['records'] = [];
  for (const form of forms) {
    const classified = classifyPasswordForm(form.record, 'filling');
    kinds.push(classified?.kind ?? null);
    form.elements.forEach((el, i) => {
      const rec = form.record.fields[i]!;
      seen.add(el);
      fields.push({
        index: labelled.indexOf(el),
        label: el.getAttribute('data-manual-scoring'),
        expect: el.getAttribute('data-chord-expect'),
        field: `${rec.type}#${rec.id || '-'}[${rec.name || '-'}]`,
        role: classified?.roles.get(rec.key) ?? null,
      });
    });
    records.push({ ...form.record, labels: form.elements.map((el) => el.getAttribute('data-manual-scoring')) });
  }
  const missing = labelled.flatMap((el, index) => (seen.has(el) ? [] : [{ index, label: el.getAttribute('data-manual-scoring') ?? '' }]));
  const unscanned = deepAll('[data-chord-expect]')
    .filter((el) => !seen.has(el))
    .map((el) => `${el.getAttribute('name') ?? ''}#${el.id}: ${el.getAttribute('data-chord-expect')}`);
  return { fields, missing, kinds, records, unscanned };
}

(globalThis as unknown as { chordFormsScan: typeof scan }).chordFormsScan = scan;

/** What the click listener would take as a submit signal on a page, against DuckDuckGo's `data-manual-submit` labels. */
export interface SubmitSignals {
  /** Elements a person could click: buttons, links, and short-worded elements with no field inside. */
  readonly candidates: number;
  /** Labelled submit buttons. */
  readonly labelled: number;
  /** Labelled submit buttons a click on (or inside) counts as a credential form's submit. */
  readonly found: number;
  /** Clicks counted as a submit on an element neither labelled nor around or inside a labelled one. */
  readonly falseSignals: number;
  /** The false ones, for tuning: `tag "words"`. */
  readonly examples: string[];
}

const CLICKABLE = 'button, input[type=submit], input[type=button], input[type=image], [role=button], a';
/** What the twin moves into a root of its own: each button (and each credential field). */
const BUTTONS = 'button, input[type=submit], input[type=button], input[type=image], [role=button]';

type Form = { scanned: ScannedForm; classified: ReturnType<typeof classifyPasswordForm> };
const formsOf = (): Form[] => scanDocument(document).map((scanned) => ({ scanned, classified: classifyPasswordForm(scanned.record, 'filling') }));
const anchorOf = (f: Form) => {
  const password = f.scanned.elements.find((e) => e instanceof HTMLInputElement && e.type === 'password') ?? null;
  if (password || f.classified?.kind !== 'username-only' || !f.classified.username) return password;
  const i = f.scanned.record.fields.findIndex((x) => x.key === f.classified!.username!.key);
  return f.scanned.elements[i] ?? null;
};
/**
 * The agent's click rule for a click on `el`, in onClick's order: main's answer, final where it finds a form or
 * refuses; else the component path (#66), with every password typed and every username in (the twin's "as typed").
 */
const clickForm = (el: Element, forms: Form[]): Form | null => {
  const main = submittedWhy(el, forms, anchorOf);
  if (main.form || main.why === 'refused') return main.form;
  return componentForm(el, forms, () => true, () => true);
};

/**
 * The light page's clickable elements, their labels, and which gave a false signal: for the twin, after. On the page's
 * global, as each evaluate bundles this script afresh.
 */
interface Measured {
  readonly elements: Element[];
  readonly labels: (Element | null)[];
  readonly falseAt: ReadonlySet<number>;
}
const measuredHere = globalThis as unknown as { chordMeasured?: Measured };

function submitSignals(): SubmitSignals {
  const forms = formsOf();
  const credential = forms.filter((f) => f.classified);
  const labelled = [...document.querySelectorAll('[data-manual-submit]')];
  const found = new Set<Element>();
  let candidates = 0;
  let falseSignals = 0;
  const examples: string[] = [];
  const elements: Element[] = [];
  const labels: (Element | null)[] = [];
  const falseAt = new Set<number>();
  measuredHere.chordMeasured = { elements, labels, falseAt };
  if (!credential.length) return { candidates: 0, labelled: labelled.length, found: 0, falseSignals: 0, examples };
  for (const el of document.body.querySelectorAll('*')) {
    if (el.matches('input:not([type=submit]):not([type=button]):not([type=image]), select, textarea, script, style, option')) continue;
    const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    const clickable = el.matches(CLICKABLE) || (el.childElementCount <= 2 && text.length > 0 && text.length <= 40 && !el.querySelector('input, select, textarea'));
    if (!clickable) continue;
    candidates++;
    const label = el.closest('[data-manual-submit]') ?? el.querySelector('[data-manual-submit]');
    elements.push(el);
    labels.push(label);
    const k = clickForm(el, forms);
    if (!k || !k.classified) continue;
    if (label) found.add(label);
    else {
      falseSignals++;
      falseAt.add(elements.length - 1);
      examples.push(`${el.tagName.toLowerCase()} "${text.slice(0, 40)}"`);
    }
  }
  return { candidates, labelled: labelled.length, found: found.size, falseSignals, examples };
}

(globalThis as unknown as { chordSubmitSignals: typeof submitSignals }).chordSubmitSignals = submitSignals;

/** The twin's signals on a page. */
export interface TwinSignals {
  /** Labelled submit buttons a click on (or inside) counts as a credential form's submit, on the twin. */
  readonly found: number;
  readonly falseSignals: number;
  /** False on the twin and not on the light page: `index tag "words"` (the invariant's exceptions). */
  readonly beyondLight: string[];
}

/**
 * Moves `el` into an open root of a host put in its place. A button's words go to the host, slotted (as x-button).
 * With `styled`, a `<style>` comes first in the root, as many real components have it (round 2 of #516): its button
 * isn't the root's first element then.
 */
function wrap(el: Element, styled = false): void {
  const host = document.createElement('chord-twin');
  el.replaceWith(host);
  const root = host.attachShadow({ mode: 'open' });
  if (styled) root.append(Object.assign(document.createElement('style'), { textContent: ':host { display: inline-block; }' }));
  if (el.matches('button, [role=button]') && el.childNodes.length) {
    host.append(...el.childNodes);
    el.append(document.createElement('slot'));
  }
  root.append(el);
}

/**
 * The corpus twin (#66, M4): the page chordSubmitSignals just measured, with each credential field (`field`), or each
 * one's parent box (`box`, round 1 of #516: the formless branch's shape, a field component holding its label and
 * box), and each button moved into an open root, measured again on the same elements by the same click rule. Run
 * after chordSubmitSignals.
 */
function twinSignals(shape: 'field' | 'box' = 'field'): TwinSignals {
  const light = measuredHere.chordMeasured;
  if (!light?.elements.length) return { found: 0, falseSignals: 0, beyondLight: [] };
  const fields = formsOf().flatMap((f) => (f.classified ? f.scanned.elements : []));
  const boxes = shape === 'field' ? fields : [...new Set(fields.map((el) => (el.parentElement && !el.parentElement.matches('body, html, form') ? el.parentElement : el)))];
  // Every other button's root starts with a <style> (round 2 of #516).
  let n = 0;
  for (const el of [...boxes, ...document.body.querySelectorAll(BUTTONS)]) if (el.isConnected && el.getRootNode() === document) wrap(el, el.matches(BUTTONS) && n++ % 2 === 1);
  const forms = formsOf();
  const found = new Set<Element>();
  let falseSignals = 0;
  const beyondLight: string[] = [];
  light.elements.forEach((el, i) => {
    const k = clickForm(el, forms);
    if (!k || !k.classified) return;
    const label = light.labels[i];
    if (label) return void found.add(label);
    falseSignals++;
    // An input button is named by its value (round 2 of #516).
    const words = el instanceof HTMLInputElement ? el.value : (el.textContent ?? '');
    if (!light.falseAt.has(i)) beyondLight.push(`${i} ${el.tagName.toLowerCase()} "${words.replace(/\s+/g, ' ').trim().slice(0, 40)}"`);
  });
  return { found: found.size, falseSignals, beyondLight };
}

(globalThis as unknown as { chordTwinSignals: typeof twinSignals }).chordTwinSignals = twinSignals;
