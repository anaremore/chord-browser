/**
 * The passwords agent's scan (S17 §4): a document's form controls turned into the field
 * records the classifier reads, grouped as Chromium groups them (by owning `<form>`, with
 * every field outside one in one more form). It only reads: no attribute, class, element,
 * style or listener is added to the page.
 *
 * **Open shadow roots** (phase 3B): the scan walks the document and every open root in it, roots
 * inside roots too, in tree order (a host, then its root, then its light children: a slotted input
 * is the host's child, scanned once). A field in a root with no `<form>` of its own belongs to the
 * form its host is in, as a design system's text fields do (`md-outlined-text-field` in a page's
 * `<form>`). Closed roots can't be reached by any page script, the agent's included (S17 §4).
 *
 * Bounded like the assistant's read (core's ASSISTANT_FORM_SCAN, ASSISTANT_FORM_SCAN_MS):
 * at most 2,000 controls and 250 ms. Values are read only when `values` is set, and
 * they never leave the page's renderer.
 */
import { ASSISTANT_FORM_SCAN, ASSISTANT_FORM_SCAN_MS, PASSWORDS_MAX_FORMS, readsAsSubmit, submitWords, type FormWords, type PasswordField, type PasswordFormRecord } from '@chord/core';

/** The most credential forms the agent reports in one `forms` message (the schema's limit, which keeps it under the message limit). */
export const MAX_REPORTED_FORMS = PASSWORDS_MAX_FORMS;

/** One form as scanned: its record for the classifier, and each field's element at the same index. */
export interface ScannedForm {
  readonly form: HTMLFormElement | null;
  readonly record: PasswordFormRecord;
  readonly elements: readonly HTMLElement[];
}

export interface ScanOptions {
  /** Read each field's value (saving). Off for filling and the corpus. */
  readonly values?: boolean;
  /** Fields you typed in, and fields Chord filled, since the page loaded. */
  readonly typed?: WeakSet<Element>;
  readonly filled?: WeakSet<Element>;
  /** Keys for elements, kept across scans of one document so a form's fields keep theirs. */
  readonly keys?: WeakMap<Element, number>;
  readonly nextKey?: { value: number };
  /** Only these controls, in this order (one form's own fields, for saving): no other field's value is read. */
  readonly only?: readonly Element[];
  /** For tests: a clock. */
  readonly now?: () => number;
  /**
   * Walk into open shadow roots (default). The agent turns it off on a page whose first scan found no root and whose
   * events never came from inside one: there the document's own `querySelectorAll` is all a scan needs (phase 3B).
   */
  readonly deep?: boolean;
  /** Told how many open roots the walk went into (none when `deep` is off), and whether it was cut short. */
  readonly roots?: { count: number; stopped?: boolean };
}

/** Controls that are never credentials, and never read. */
export const SKIP_TYPES: ReadonlySet<string> = new Set(['hidden', 'submit', 'button', 'reset', 'image', 'file', 'checkbox', 'radio', 'range', 'color']);

/*
 * A <form>'s own properties can be clobbered by the controls in it: <input name="getAttribute">
 * makes form.getAttribute that input. Everything read from a form goes through the prototypes.
 */
const elementProto = Element.prototype;
const nodeProto = Node.prototype;
const getter = (proto: object, name: string) => Object.getOwnPropertyDescriptor(proto, name)!.get!;
const parentGetter = getter(nodeProto, 'parentElement');
const previousGetter = getter(elementProto, 'previousElementSibling');
const tagGetter = getter(elementProto, 'tagName');
const textGetter = getter(nodeProto, 'textContent');
const attrOf = (el: Element, name: string): string | null => elementProto.getAttribute.call(el, name);
const documentProto = Document.prototype;
/**
 * Realm-free checks (phase 3C): a same-origin frame's nodes are its own realm's, so the top's `instanceof` fails on them,
 * and a frame's script can patch its own prototypes. The top realm's getters work on any same-origin node: they're what
 * the agent reads through.
 */
const nodeTypeGetter = getter(nodeProto, 'nodeType');
const hostGetter = getter(ShadowRoot.prototype, 'host');
export const isElementNode = (n: unknown): n is Element => typeof n === 'object' && n !== null && (() => { try { return Number(nodeTypeGetter.call(n)) === 1; } catch { return false; } })();
const isDocumentNode = (n: unknown): n is Document => typeof n === 'object' && n !== null && (() => { try { return Number(nodeTypeGetter.call(n)) === 9; } catch { return false; } })();
/** A shadow root, of any realm: a document fragment with a host. */
export const isShadowRootNode = (n: unknown): n is ShadowRoot => {
  if (typeof n !== 'object' || n === null) return false;
  try {
    return Number(nodeTypeGetter.call(n)) === 11 && !!hostGetter.call(n);
  } catch {
    return false;
  }
};
export const isTag = (n: unknown, tag: string): n is Element => isElementNode(n) && String(getter(elementProto, 'tagName').call(n)) === tag;
const inputValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!;
const textAreaValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!;
const selectValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!;
const inputType = getter(HTMLInputElement.prototype, 'type');
const inputForm = getter(HTMLInputElement.prototype, 'form');
const textAreaForm = getter(HTMLTextAreaElement.prototype, 'form');
const selectForm = getter(HTMLSelectElement.prototype, 'form');
const descriptorFor = (el: Element) => {
  const tag = String(getter(elementProto, 'tagName').call(el));
  return tag === 'INPUT' ? inputValue : tag === 'TEXTAREA' ? textAreaValue : tag === 'SELECT' ? selectValue : null;
};
/** A control's value, through the top realm's getter (a frame's script can't patch it). */
export const valueOfControl = (el: Element): string => String(descriptorFor(el)?.get?.call(el) ?? '');
/** Sets a control's value with the top realm's native setter, as typing does. */
export const setControlValue = (el: Element, value: string): void => void descriptorFor(el)?.set?.call(el, value);
const bodyGetter = getter(documentProto, 'body');
const titleGetter = getter(documentProto, 'title');
const activeGetter = getter(documentProto, 'activeElement');
/** A document's own properties, which named forms, images and embeds can clobber (`<form name="title">`): read through the prototype. */
const documentBody = (doc: Document): HTMLElement | null => bodyGetter.call(doc) as HTMLElement | null;
const documentTitle = (doc: Document): string => String(titleGetter.call(doc) ?? '');
/**
 * The element with focus, through open shadow roots: the document's active element is the host of the root that holds
 * it, and each root's is the next one in. A chain of hosts, not a walk.
 */
export const activeElementOf = (doc: Document): Element | null => {
  let el = activeGetter.call(doc) as Element | null;
  for (let depth = 0; el && depth < 32; depth++) {
    const inner = shadowOf(el)?.activeElement;
    if (!inner) break;
    el = inner;
  }
  return el;
};
const contains = (outer: Node, inner: Node): boolean => nodeProto.contains.call(outer, inner);
/**
 * `querySelectorAll` in `el`, its own open root, and the open roots inside them, at most `max` of those `keep` takes.
 * It returns as soon as it has `max`; what `keep` leaves out (hidden inputs) doesn't count toward `max` (review round 4
 * of #61, nit 3).
 */
const allInComposed = (el: Element | ShadowRoot, selector: string, max = 64, keep: (el: Element) => boolean = () => true, depth = 0): Element[] => {
  const out: Element[] = [];
  for (const found of isShadowRootNode(el) ? shadowQuery(el, selector) : elementProto.querySelectorAll.call(el, selector)) if (keep(found)) out.push(found);
  // Roots inside roots, 64 deep at most (review round 2 of #61): a page can't overflow the stack with them.
  if (out.length >= max || depth >= 64) return out;
  const own = isShadowRootNode(el) ? null : shadowOf(el);
  if (own) out.push(...allInComposed(own, selector, max - out.length, keep, depth + 1));
  const all = isShadowRootNode(el) ? shadowQuery(el, '*') : elementProto.querySelectorAll.call(el, '*');
  for (const n of all) {
    if (out.length >= max) break;
    const inner = shadowOf(n);
    if (inner) out.push(...allInComposed(inner, selector, max - out.length, keep, depth + 1));
  }
  return out;
};
const CONTROLS = 'input, select, textarea';
/**
 * Fields a person types in, among `found`: never a hidden one (a csrf token), a checkbox or a button (review round 3 of
 * #61). Filtered here rather than by a `:not()` selector, which cost every root's query more than the few matches do.
 */
const isTypeable = (el: Element) => !SKIP_TYPES.has(controlType(el));
const allIn = (el: Element | Document, selector: string): Element[] => [...(isDocumentNode(el) ? documentProto.querySelectorAll.call(el, selector) : elementProto.querySelectorAll.call(el, selector))];
/** `querySelectorAll` in a shadow root, through the prototype. */
const shadowQuery = (root: ShadowRoot, selector: string): NodeListOf<Element> => DocumentFragment.prototype.querySelectorAll.call(root, selector);
const parentOf = (el: Element): Element | null => parentGetter.call(el) as Element | null;
const shadowRootGetter = getter(elementProto, 'shadowRoot');
/** An element's open shadow root, read through the prototype (`<input name="shadowRoot">` clobbers a form's own). */
const shadowOf = (el: Element): ShadowRoot | null => shadowRootGetter.call(el) as ShadowRoot | null;
const createWalker = documentProto.createTreeWalker;
/** A node's root, read through the prototype: a form with a field named `getRootNode` clobbers its own (review of 3B). */
export const rootOf = (n: Node): Node => nodeProto.getRootNode.call(n);
/** The element's parent, or, at the top of an open shadow root, its host: up through roots, as the page draws it. */
export const composedParentOf = (el: Element): Element | null => {
  const parent = parentOf(el);
  if (parent) return parent;
  const root = rootOf(el);
  return isShadowRootNode(root) ? (hostGetter.call(root) as Element) : null;
};
/** `closest`, on through the hosts of the shadow roots `el` is in. */
function composedClosest(el: Element, selector: string): Element | null {
  for (let node: Element | null = el, depth = 0; node && depth < 32; depth++) {
    const found = elementProto.closest.call(node, selector);
    if (found) return found;
    const root = rootOf(node);
    node = isShadowRootNode(root) ? (hostGetter.call(root) as Element) : null;
  }
  return null;
}
/** The `<form>` a control belongs to: its own, or, in a shadow root with none, the one its host (or its host's) is in. */
function formOfControl(el: Element): HTMLFormElement | null {
  const tag = String(getter(elementProto, 'tagName').call(el));
  const own: unknown = (tag === 'INPUT' ? inputForm : tag === 'TEXTAREA' ? textAreaForm : tag === 'SELECT' ? selectForm : null)?.call(el) ?? null;
  if (isTag(own, 'FORM')) return own as HTMLFormElement;
  if (!isShadowRootNode(rootOf(el))) return null;
  const form = composedClosest(el, 'form');
  return isTag(form, 'FORM') ? (form as HTMLFormElement) : null;
}
/**
 * The `<iframe>`s and `<frame>`s of a document, in it and its open roots (at most `MAX_ROOTS`), in tree order, at most
 * `max` (phase 3C). A TreeWalker, as the scan's walk: a page with no frame pays one pass, no query per element.
 */
export function framesIn(doc: Document, max: number): Element[] {
  const out: Element[] = [];
  let roots = 0;
  const walk = (root: Document | ShadowRoot) => {
    const walker = createWalker.call(doc, root, NodeFilter.SHOW_ELEMENT);
    for (let n = walker.nextNode(); n && out.length < max; n = walker.nextNode()) {
      const el = n as Element;
      const tag = tagOf(el);
      if (tag === 'IFRAME' || tag === 'FRAME') out.push(el);
      const inner = shadowOf(el);
      if (inner && roots < MAX_ROOTS) {
        roots++;
        walk(inner);
      }
    }
  };
  walk(doc);
  return out;
}
/** The most open shadow roots the scan walks into: a page of thousands of components still costs a bounded walk. */
const MAX_ROOTS = 1000;
/**
 * Every control in `doc` and its open shadow roots, in tree order, and the roots the walk went into. It stops early at
 * the scan's own limits (`maxControls`, and `deadline` by `now`), and goes into at most `MAX_ROOTS` roots (review of 3B).
 */
function deepControls(
  doc: Document,
  limits: { maxControls?: number; deadline?: number; now?: () => number } = {},
): { controls: Element[]; roots: ShadowRoot[]; stopped: boolean } {
  const controls: Element[] = [];
  const roots: ShadowRoot[] = [];
  const max = limits.maxControls ?? ASSISTANT_FORM_SCAN;
  const now = limits.now ?? (() => performance.now());
  const deadline = limits.deadline ?? Number.POSITIVE_INFINITY;
  let visited = 0;
  let stopped = false;
  const walk = (root: Document | ShadowRoot) => {
    const walker = createWalker.call(doc, root, NodeFilter.SHOW_ELEMENT);
    for (let n = walker.nextNode(); n && !stopped; n = walker.nextNode()) {
      // The clock is read every 256 elements: often enough to stop near the deadline, rarely enough to cost nothing.
      if ((++visited & 255) === 0 && now() > deadline) return void (stopped = true);
      const el = n as Element;
      const tag = tagOf(el);
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
        controls.push(el);
        if (controls.length > max) return void (stopped = true);
      }
      const inner = shadowOf(el);
      if (inner && roots.length < MAX_ROOTS) {
        roots.push(inner);
        walk(inner);
      }
    }
  };
  walk(doc);
  return { controls, roots, stopped };
}
const tagOf = (el: Element): string => String(tagGetter.call(el));
const textOf = (el: Element): string => String(textGetter.call(el) ?? '');
const childNodesGetter = getter(nodeProto, 'childNodes');
const previousSiblingGetter = getter(nodeProto, 'previousSibling');
const childrenOf = (n: Node): NodeListOf<ChildNode> => childNodesGetter.call(n) as NodeListOf<ChildNode>;
const nodeTypeOf = (n: Node): number => Number(nodeTypeGetter.call(n));
const previousOf = (n: Node): Node | null => previousSiblingGetter.call(n) as Node | null;
const NO_WORDS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'OPTION', 'BUTTON', 'SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'SVG']);
const BUTTONS = 'button, input[type=submit], input[type=button], input[type=image], [role=button], a';

const clip = (s: string | null | undefined, n: number): string => {
  const t = String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > n ? t.slice(0, n) : t;
};

/** A node's text, never a field's value inside it (a text area's text is its value). Read through the prototypes (clobbering). */
function words(node: Node, max: number): string {
  let out = '';
  const walk = (n: Node) => {
    for (const c of childrenOf(n)) {
      if (out.length > max) return;
      const type = nodeTypeOf(c);
      if (type === Node.TEXT_NODE) out += ` ${c.nodeValue ?? ''}`;
      else if (type === Node.ELEMENT_NODE && !NO_WORDS.has(tagOf(c as Element).toUpperCase())) walk(c);
    }
  };
  walk(node);
  return clip(out, max);
}

/** Text just before a field, as Chromium's `InferLabelFromPrevious` and its neighbours do, roughly. */
function previousText(el: Element): string {
  let node: Element | null = el;
  for (let depth = 0; depth < 4 && node; depth++) {
    for (let s = previousOf(node); s; s = previousOf(s)) {
      const type = nodeTypeOf(s);
      if (type === Node.ELEMENT_NODE && /^(INPUT|SELECT|TEXTAREA)$/.test(tagOf(s as Element))) return '';
      const t = type === Node.TEXT_NODE ? clip(s.nodeValue, 100) : type === Node.ELEMENT_NODE ? words(s, 100) : '';
      if (t) return t;
    }
    node = parentOf(node);
    if (node && (tagOf(node) === 'FORM' || tagOf(node) === 'BODY')) break;
  }
  return '';
}

/** The top realm's box and visibility checks: a frame's own can be patched by its script (phase 3C). */
const boxOf = (el: Element): DOMRect => elementProto.getBoundingClientRect.call(el);
const checkVisibility = typeof elementProto.checkVisibility === 'function' ? elementProto.checkVisibility : null;
/** On screen: rendered, opaque enough, at least 4 px each way (as the assistant's read and §5's fill check). */
export function isShown(el: Element): boolean {
  if (checkVisibility && !checkVisibility.call(el, { opacityProperty: true, visibilityProperty: true }) && !fadedInComponent(el)) return false;
  const r = boxOf(el);
  return r.width >= 4 && r.height >= 4;
}

/**
 * An empty field a component fades under its resting label (Material Web's outlined field fades its content until it has
 * a value or focus), while the component is plainly on screen (review of 3B). Opacity is waived only when all hold:
 * the field is in an open shadow root that holds no other field (a text field component's, not an app shell's around
 * everything), empty, rendered and not `visibility: hidden`, 4 px or more each way (focus isn't asked: a pick in the menu
 * moves focus to the popover, and the field fades again while still the page's active element; review round 2 of #61); and its own root's host
 * (or, for a host with `display: contents`, its first composed ancestor with a box) is shown, opacity included, with the
 * field's box inside the host's. A field with a value, a component that hides itself, or one in an app shell's root
 * gets nothing. A page can still hide its own empty field inside its own
 * visible component: the fill writes only what you picked, to that page's origin.
 */
function fadedInComponent(el: Element): boolean {
  const root = nodeProto.getRootNode.call(el);
  if (!isShadowRootNode(root)) return false;
  if (valueOfControl(el) !== '') return false;
  // Counted to two of the fields a person types in, hidden ones left out of the count (review round 4 of #61, nit 3).
  if (allInComposed(root, CONTROLS, 2, isTypeable).length !== 1) return false;
  if (checkVisibility && !checkVisibility.call(el, { visibilityProperty: true })) return false;
  // (4 px or more each way: `isShown` checks the size after this, for every field.)
  const r = boxOf(el);
  let host: Element | null = hostGetter.call(root) as Element;
  for (let depth = 0; host && depth < 8 && elementProto.getClientRects.call(host).length === 0; depth++) host = composedParentOf(host);
  if (!host || (checkVisibility && !checkVisibility.call(host, { opacityProperty: true, visibilityProperty: true }))) return false;
  const h = boxOf(host);
  return r.left >= h.left - 1 && r.top >= h.top - 1 && r.right <= h.right + 1 && r.bottom <= h.bottom + 1;
}

/** Blink's `IsFocusable`, roughly: rendered, not `visibility: hidden`, not disabled or inert. */
function isFocusable(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): boolean {
  if (el.disabled || el.closest('[inert]')) return false;
  return !checkVisibility || checkVisibility.call(el, { visibilityProperty: true });
}

/** A control's type as the classifier reads it: an input's, lower case, or its tag. */
export function controlType(el: Element): string {
  const tag = String(getter(elementProto, 'tagName').call(el)).toLowerCase();
  return tag === 'input' ? String(inputType.call(el) || 'text').toLowerCase() : tag;
}

/**
 * Each tree's `label[for]`s, mapped once: `el.labels` walks the whole document the first time
 * each field asks (the assistant's read measured it three times its whole cost; §11.6).
 */
function labeller(): (el: HTMLElement) => string {
  const byTree = new Map<Node, Map<string, HTMLLabelElement[]>>();
  return (el) => {
    const root = rootOf(el) as Document | ShadowRoot;
    let byFor = byTree.get(root);
    if (!byFor) {
      byFor = new Map();
      for (const l of (isDocumentNode(root) ? allIn(root, 'label[for]') : [...shadowQuery(root, 'label[for]')]) as HTMLLabelElement[]) {
        const id = l.htmlFor;
        const list = byFor.get(id);
        if (list) list.push(l);
        else byFor.set(id, [l]);
      }
      byTree.set(root, byFor);
    }
    // A `label[for]` labels the first element with that id, as the browser has it, and only from outside any form or
    // from the field's own: a page whose sign-in and sign-up forms reuse ids (`password` in both) mustn't give the
    // sign-in field the sign-up's "Choose a password".
    const owner = el.id ? (isDocumentNode(root) ? documentProto.getElementById.call(root, el.id) : DocumentFragment.prototype.getElementById.call(root, el.id)) : null;
    const ownForm = (el as HTMLInputElement).form ?? null;
    const labels = owner === el ? (byFor.get(el.id) ?? []).filter((l) => (l.closest('form') ?? ownForm) === ownForm) : [];
    const around = el.parentElement?.closest('label');
    if (around && !around.htmlFor) labels.push(around);
    const byLabels = clip(labels.map((l) => words(l, 100)).filter(Boolean).join(' '), 100);
    if (byLabels) return byLabels;
    const ids = String(el.getAttribute('aria-labelledby') ?? '')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 4);
    const by = clip(
      ids
        .map((id) => (isDocumentNode(root) ? documentProto.getElementById.call(root, id) : DocumentFragment.prototype.getElementById.call(root, id)))
        .filter((n): n is HTMLElement => n !== null)
        .map((n) => words(n, 100))
        .join(' '),
      100,
    );
    return by || clip(el.getAttribute('aria-label'), 100) || previousText(el) || clip(el.getAttribute('placeholder'), 100);
  };
}

const HEADINGS = 'h1, h2, h3, legend';

/** The nearest heading before `el`: among its previous siblings (or their insides), then its parents', up to 3 levels. */
function headingBefore(el: Element): Element | null {
  let node: Element | null = el;
  for (let depth = 0; depth < 3 && node && tagOf(node) !== 'BODY'; depth++, node = parentOf(node)) {
    for (let s = previousGetter.call(node) as Element | null, n = 0; s && n < 8; s = previousGetter.call(s) as Element | null, n++) {
      if (elementProto.matches.call(s, HEADINGS)) return s;
      const inside = allIn(s, HEADINGS);
      if (inside.length) return inside[inside.length - 1]!;
    }
  }
  return null;
}

const buttonText = (b: Element) => clip(tagOf(b) === 'INPUT' ? (b as HTMLInputElement).value : textOf(b), 60);
/** A button that submits its form: `<button>` without a type or of type submit, `input[type=submit|image]`. */
const isSubmit = (b: Element) => (tagOf(b) === 'BUTTON' ? ((b as HTMLButtonElement).type || 'submit') === 'submit' : tagOf(b) === 'INPUT' && /^(submit|image)$/i.test((b as HTMLInputElement).type));

/** Words on a button that isn't the form's submit: a password's show or hide toggle, help and recovery links, cancel, signing in with another site, and signing in with single sign-on or a passkey (no password: review of 3A-1). */
const NOT_SUBMIT =
  /\b(show|hide|reveal|toggle|view|forgot|forgotten|cancel|close|back|help)\b|\beye\b|\bwith (google|apple|facebook|microsoft|github|twitter|x|linkedin)\b|\b(sso|passkeys?)\b|\bsingle[ -]?sign[ -]?on\b/i;
/** The same, without *back* and *view*: for a label that starts by saying sign in (*Sign back in*, *Sign in to view your account*). */
const NOT_SUBMIT_AFTER_SIGN_IN =
  /\b(show|hide|reveal|toggle|forgot|forgotten|cancel|close|help)\b|\beye\b|\bwith (google|apple|facebook|microsoft|github|twitter|x|linkedin)\b|\b(sso|passkeys?)\b|\bsingle[ -]?sign[ -]?on\b/i;
const LEADS_WITH_SIGN_IN = /^[^a-z]*(sign|log)[ -]?(back[ -]?)?(in|on)\b/i;
/**
 * Words that read as a toggle's, help's or another way in (`NOT_SUBMIT`). *Back* and *view* count anywhere (*Click to
 * view password* is an eye), except after a leading sign-in phrase (review round 3 of #65).
 */
const notSubmit = (words: string) => (LEADS_WITH_SIGN_IN.test(words) ? NOT_SUBMIT_AFTER_SIGN_IN : NOT_SUBMIT).test(words);

/** The most characters, and words, a plain element may say to count as a button: a label, not a sentence. */
const PLAIN_WORDS_MAX = 40;
const PLAIN_WORD_COUNT_MAX = 4;
/** Text that's never a button however it reads: headings, labels, paragraphs. */
const NOT_PLAIN = /^(H[1-6]|LABEL|LEGEND|P|LI|TD|TH|OPTION)$/;

/** Something a person is shown they can press: a `tabindex`, an `onclick`, or the pointer cursor. */
const pressable = (el: Element) =>
  elementProto.hasAttribute.call(el, 'tabindex') || elementProto.hasAttribute.call(el, 'onclick') || getComputedStyle(el).cursor === 'pointer';

/**
 * An element with no button's role that a script signs in with (S17 §6 step 2, phase 3): a `div` or a `span`, at or
 * just above the click, that shows it can be pressed and whose own few words read as the form's submit:
 * Next or Continue, sign in on any form but a sign-up, sign up on a sign-up only (a "Sign up" link on a sign-in page
 * isn't its submit). Never a heading, label or paragraph, a question ("New here? Sign up"), a toggle, help or recovery,
 * an element holding a field, or a link (`<a>` or `role=link`) or anything in one: on the corpus, links that read "Log in" are another way to
 * sign in far more often than a form's submit (submit-baseline.json).
 */
function plainSubmit(target: Element, kind: string | null): Element | null {
  if (target.closest('a, [role=link]')) return null;
  let el: Element | null = target;
  for (let depth = 0; depth < 3 && el; depth++, el = parentOf(el)) {
    const tag = tagOf(el);
    if (tag === 'BODY' || tag === 'FORM' || tag === 'HTML' || NOT_PLAIN.test(tag)) return null;
    if (allIn(el, 'input, select, textarea, h1, h2, h3, h4, h5, h6, label, p').length) return null;
    const text = words(el, PLAIN_WORDS_MAX + 1);
    if (!text) continue;
    if (text.length > PLAIN_WORDS_MAX || text.split(' ').length > PLAIN_WORD_COUNT_MAX || text.includes('?')) return null;
    if (notSubmit(`${text} ${attrOf(el, 'aria-label') ?? ''}`) || !pressable(el)) return null;
    const says = submitWords(text);
    const fits = says === 'next' || (says === 'sign-in' && kind !== 'sign-up') || (says === 'sign-up' && kind === 'sign-up');
    return fits ? el : null;
  }
  return null;
}

/** Whether `el` is within `levels` ancestors of `field`: the fields' own neighbourhood, for a formless form. */
function near(field: Element, el: Element, levels: number): boolean {
  let node = parentOf(field);
  for (let depth = 0; depth < levels && node && tagOf(node) !== 'BODY'; depth++, node = parentOf(node)) if (contains(node, el)) return true;
  return false;
}

/**
 * The button a click on `target` submits a credential form with, or null (S17 §6, step 2). In a
 * `<form>`, only its submit buttons count; outside one, any button in the fields' scope. Never a
 * button that reads as a show-password toggle, help or recovery (by its words, `aria-pressed`, or
 * `aria-controls` naming the password field), nor one inside the password field's own wrapper.
 * `anchor` is the form's password field, or its username's for a first step; `kind`, the form's kind.
 *
 * An element with no button's role counts too when its words read as a submit (`plainSubmit`): SPAs sign in with a
 * `div`. Outside a `<form>`, it must be near the fields (within the scope's six levels).
 */
export function submitButtonFor(target: Element, anchor: Element | null, form: HTMLFormElement | null, kind: string | null = null): Element | null {
  const button = target.closest(ANY_BUTTON);
  if (!button) {
    const plain = plainSubmit(target, kind);
    if (!plain || !anchor || contains(plain, anchor)) return null;
    if (!form && !near(anchor, plain, 6)) return null;
    return plain;
  }
  const words = `${buttonText(button)} ${attrOf(button, 'aria-label') ?? ''} ${attrOf(button, 'title') ?? ''}`;
  if (notSubmit(words) || button.hasAttribute('aria-pressed')) return null;
  // In a <form>: its submit buttons, and a plain button that a script signs in with (React apps, banks):
  // one whose words say sign in, sign up, Next or Continue, or the form's only button.
  if (form && !isSubmit(button) && !readsAsSubmit(words) && allIn(form, ANY_BUTTON).length !== 1) return null;
  if (anchor) {
    if (contains(button, anchor)) return null;
    const controls = (attrOf(button, 'aria-controls') ?? '').split(/\s+/);
    if (anchor.id && controls.includes(anchor.id)) return null;
    // The password field's own wrapper (a box holding only it and its eye): a button there toggles it. A first step's
    // username and its Next often share one.
    const wrapper = controlType(anchor) === 'password' ? parentOf(anchor) : null;
    if (wrapper && tagOf(wrapper) !== 'FORM' && contains(wrapper, button) && allIn(wrapper, 'input, select, textarea').length === 1) return null;
    if (!form) {
      const scope = formlessScope(anchor);
      if (!scope || !contains(scope, button)) return null;
    }
  }
  return button;
}

/** Elements a walk visits at most, as the page draws them (the element and 1,023 ancestors): a page can't make it run on. */
const SHARED_DEPTH_MAX = 1024;
/** `sharedDepth`'s answer when a walk ran past SHARED_DEPTH_MAX: how near is unknown (#441). */
export const TOO_DEEP = -2;
const assignedSlotGetter = getter(Element.prototype, 'assignedSlot');
/**
 * The element's parent as the page draws it (the flat tree): the slot it's assigned to in an open root, else its parent,
 * else, at the top of an open root, its host (#441: two forms slotted into one host are as near as their slots are).
 */
const drawnParentOf = (el: Element): Element | null => (assignedSlotGetter.call(el) as Element | null) ?? composedParentOf(el);
/**
 * How deep the nearest element holding both `a` and `b` sits, as the page draws them (`drawnParentOf`: through slots and
 * open roots' hosts): the larger, the nearer they are. -1 when none does (not in one tree); TOO_DEEP when a walk ran
 * past SHARED_DEPTH_MAX, so how near can't be said (#441). Through the prototype, as the rest of the scan (#439, both
 * reviewers' B1: a field in a component's root and its Next outside it share the page).
 */
export function sharedDepth(a: Element, b: Element): number {
  const ofB = new Set<Element>();
  let el: Element | null = b;
  for (let n = 0; el && n < SHARED_DEPTH_MAX; el = drawnParentOf(el), n++) ofB.add(el);
  if (el) return TOO_DEEP;
  let scope: Element | null = a;
  for (let n = 0; scope && !ofB.has(scope); n++) {
    if (n >= SHARED_DEPTH_MAX) return TOO_DEEP;
    scope = drawnParentOf(scope);
  }
  if (!scope) return -1;
  // Its ancestors are b's, already walked, so fewer than SHARED_DEPTH_MAX; bounded anyway (#446, Opus's nit).
  let depth = 0;
  for (let up = drawnParentOf(scope); up && depth < SHARED_DEPTH_MAX; up = drawnParentOf(up)) depth++;
  return depth;
}

/**
 * Whether a button may submit the form of `anchor` (its password field, or a first step's username) by the click rule's
 * own refusals: never one whose words read as a toggle, help or another way in, a pressed one, one holding the field or
 * naming it in `aria-controls`, or a button in the password field's own wrapper (its eye). A provider's recipe asks
 * this of its submit (S17, phase 3D).
 */
export function safeSubmit(button: Element, anchor: Element): boolean {
  const words = `${buttonText(button)} ${attrOf(button, 'aria-label') ?? ''} ${attrOf(button, 'title') ?? ''}`;
  if (notSubmit(words) || button.hasAttribute('aria-pressed') || contains(button, anchor)) return false;
  const controls = (attrOf(button, 'aria-controls') ?? '').split(/\s+/);
  if (anchor.id && controls.includes(anchor.id)) return false;
  const wrapper = controlType(anchor) === 'password' ? parentOf(anchor) : null;
  return !(wrapper && tagOf(wrapper) !== 'FORM' && contains(wrapper, button) && allIn(wrapper, 'input, select, textarea').length === 1);
}

/**
 * The form a click on `target` submits, or null (S17 §6, step 2): its `<form>`'s, or the formless fields' whose scope
 * holds the button. `anchorOf` gives each form's password field, or its username's for a first step. The agent's
 * click listener and the corpus's measure of false submit signals both use this.
 */
export function submittedBy<T extends { readonly scanned: ScannedForm; readonly classified: { readonly kind: string } | null }>(target: Element, forms: readonly T[], anchorOf: (form: T) => Element | null): T | null {
  const form = target.closest('form');
  const k = form ? forms.find((x) => x.scanned.form === form) : forms.find((x) => x.scanned.form === null);
  if (!k) return null;
  const button = submitButtonFor(target, anchorOf(k), k.scanned.form, k.classified?.kind ?? null);
  if (!button) return null;
  const owner = (button as HTMLButtonElement).form ?? button.closest('form');
  return (owner ? forms.find((x) => x.scanned.form === owner) : forms.find((x) => x.scanned.form === null)) === k ? k : null;
}

/** Any button a person can press to submit: a `<button>`, an input button, or an element with `role=button`. */
const ANY_BUTTON = 'button, input[type=submit], input[type=button], input[type=image], [role=button]';

/** The closest ancestor of `el` (up to 6 levels) that holds a button: a formless form's scope. */
export function formlessScope(el: Element): Element | null {
  let node = parentOf(el);
  for (let depth = 0; depth < 6 && node && tagOf(node) !== 'BODY'; depth++, node = parentOf(node)) {
    if (allIn(node, 'button, input[type=submit], input[type=button], [role=button]').length) return node;
  }
  return null;
}

const NO_WORDS_AT_ALL: FormWords = { buttons: [], submits: [], headings: [], attrs: '', title: '' };

function formWords(doc: Document, form: HTMLFormElement | null, firstPassword: Element | null): FormWords {
  // A form a page has made odd enough to throw (a getter that throws, say) is read without words, not dropped.
  try {
    // A formless form's buttons are those near its password field, else the page's.
    const scope = form ?? (firstPassword && formlessScope(firstPassword)) ?? documentBody(doc);
    const all = scope ? allIn(scope, BUTTONS).slice(0, 40) : [];
    const buttons = all.map(buttonText).filter(Boolean);
    const submits = (form ? all.filter(isSubmit) : all.filter((b) => tagOf(b) !== 'A')).map(buttonText).filter(Boolean).slice(0, 5);
    const headings = allIn(form ?? doc, HEADINGS)
      .slice(0, 10)
      .map((h) => clip(textOf(h), 80));
    // A form's own title is often just outside it: the nearest heading before it, within a few levels.
    if (form && !headings.length) {
      const before = headingBefore(form);
      if (before) headings.push(clip(textOf(before), 80));
    }
    return {
      buttons,
      submits,
      headings,
      attrs: form ? clip(['id', 'name', 'class', 'action'].map((k) => attrOf(form, k) ?? '').join(' '), 300) : '',
      title: clip(documentTitle(doc), 120),
    };
  } catch {
    return { ...NO_WORDS_AT_ALL, title: clip(documentTitle(doc), 120) };
  }
}

/** Scans `doc`'s main tree and its open shadow roots (not frames: phase 3C) into forms. */
export function scanDocument(doc: Document, options: ScanOptions = {}): ScannedForm[] {
  const now = options.now ?? (() => performance.now());
  const started = now();
  const keys = options.keys ?? new WeakMap<Element, number>();
  const nextKey = options.nextKey ?? { value: 1 };
  const labelOf = labeller();
  const safeLabel = (el: HTMLElement) => {
    try {
      return labelOf(el);
    } catch {
      return clip(el.getAttribute('placeholder'), 100);
    }
  };
  const groups = new Map<HTMLFormElement | null, { fields: PasswordField[]; elements: HTMLElement[] }>();
  let seen = 0;
  let found: Element[];
  if (options.only) found = [...options.only];
  else if (options.deep === false) found = allIn(doc, 'input, select, textarea');
  else {
    const walked = deepControls(doc, { maxControls: ASSISTANT_FORM_SCAN, deadline: started + ASSISTANT_FORM_SCAN_MS, now });
    found = walked.controls;
    if (options.roots) {
      options.roots.count = walked.roots.length;
      options.roots.stopped = walked.stopped;
    }
  }
  const controls = found as Iterable<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>;
  for (const el of controls) {
    if (++seen > ASSISTANT_FORM_SCAN || now() - started > ASSISTANT_FORM_SCAN_MS) break;
    const type = controlType(el);
    if (SKIP_TYPES.has(type)) continue;
    let key = keys.get(el);
    if (key === undefined) {
      key = nextKey.value++;
      keys.set(el, key);
    }
    const form = formOfControl(el);
    let group = groups.get(form);
    if (!group) groups.set(form, (group = { fields: [], elements: [] }));
    group.fields.push({
      key,
      type,
      id: clip(el.id, 80),
      name: clip(el.getAttribute('name'), 80),
      autocomplete: clip(el.getAttribute('autocomplete'), 80).toLowerCase(),
      label: safeLabel(el),
      placeholder: clip(el.getAttribute('placeholder'), 100),
      maxLength: 'maxLength' in el && typeof el.maxLength === 'number' ? el.maxLength : -1,
      readOnly: 'readOnly' in el && el.readOnly === true,
      focusable: isFocusable(el),
      visible: isShown(el),
      userTyped: options.typed?.has(el) ?? false,
      autofilled: options.filled?.has(el) ?? false,
      value: options.values ? valueOfControl(el) : '',
    });
    group.elements.push(el);
  }
  return [...groups].map(([form, { fields, elements }]) => {
    const firstPassword = elements.find((e) => controlType(e) === 'password') ?? null;
    return { form, record: { fields, words: formWords(doc, form, firstPassword) }, elements };
  });
}
