/**
 * Acting on a page, the page's side (S18 M2c; core's control-act.ts has the rules, tools.ts the tool). A script in the
 * isolated world (4400), as the snapshot's, finds a ref's element in its owner's latest snapshot (control/snapshot.ts)
 * and checks it again before anything is sent: still connected, still shown, still the role and name the snapshot gave
 * it (SNAPSHOT_LIB, the same rules). Then, by what's asked:
 *
 * - `describe`: what it is (disabled, takes text, a select), and the role and name the snapshot gave it.
 * - `focus`: focused, for a key pressed in it; `focused`: whether it has the focus now (through open shadow roots).
 *   Text and keys go wherever the focus is, so main asks this right before each, and a page that moved the focus (a
 *   mousedown handler sending it to a password field) gets nothing. Every answer carries the field as it is now, which
 *   main checks with core's sensitiveField, as the snapshot did.
 * - `hit`: just before the button goes down, the point is still the element's: the press is sent only then. It waits
 *   for the page to see the pointer's move first (Blink sends a move with the next frame, and its mouseover and
 *   mouseenter handlers, which can put something over the point, run then), at most HIT_WAIT_MS. A hit on a frame (an
 *   iframe, an embed, a fenced frame) is never the element's, unless it's the next frame on a ref's own chain (a ref
 *   inside a same-origin frame, #347): the hit test goes down through each of those, and any other frame covers it.
 *
 * The guard while text and keys go in is the page preload's (preload/agent-guard.ts), so it's the window's first
 * listener; what a page hides in closed shadow roots is checked through the debugger (control/deep.ts).
 * - `point`: scrolled to the middle of the view (at once), and hit-tested at its middle, then at the middles of its
 *   quarters: the point to send the click to, in the page's CSS pixels, or what covers it (its role and name).
 * - `select`: a text field's contents selected (all of it), so the text `insertText` puts in replaces it.
 * - `choose`: a select's option by its label, set as the fill sets one (the native setter, then input and change).
 * - `settle`: resolves once the page has been quiet ACT_SETTLE_QUIET_MS, at most ACT_SETTLE_MS.
 *
 * Each action outlines its element in the agents' blue for a moment (the Web Animations API: nothing is added to the
 * page), shown and gone at once with reduced motion. Main never waits on a hung page: each call has its own limit.
 */
import { ACT_SETTLE_MS, ACT_SETTLE_QUIET_MS, SNAPSHOT_SCAN, type SnapshotField } from '@chord/core';
import type { WebContents } from 'electron';
import { pageCall } from '../page-call';
import { ASSISTANT_WORLD } from './extract';
import { FRAME_CHAIN_FN } from './frame-chain';
import { SNAPSHOT_LIB, SNAPSHOT_FIND } from './snapshot';

/** How long a step in the page may take: a busy page answers within it. */
const ACT_PAGE_MS = 3000;

export type ActOp =
  | { op: 'point'; highlight: boolean }
  | { op: 'hit'; x: number; y: number; onlyMove?: boolean }
  | { op: 'select' }
  | { op: 'setValue'; value: string }
  | { op: 'values'; mode: 'remember' | 'compare'; text?: string; newFields?: boolean }
  | { op: 'focus' }
  | { op: 'focused'; guard?: string }
  | { op: 'choose'; option: string }
  | { op: 'describe'; option?: string; refind?: boolean };

/** What the page said. `point`'s x and y are the element's middle in the view, in CSS pixels; `editable`, whether it takes text. */
/** A form's field, as risk needs it (never its value): its description for sensitiveField, and whether it takes text. */
/** `goes`: a submit would send it (filled, chosen, checked, not disabled): a state, never its value (the owner's test of 982ce10). */
type ActFormField = SnapshotField & { text: boolean; goes: boolean };

/** What the step is, from the page (S18 M2d): main builds core's RiskElement from it (control-risk.ts). */
interface ActRisk {
  tag: string;
  type: string;
  href: string;
  /** The link's whole address (its origin too), or empty. */
  hrefUrl: string;
  /** What it shows, when that isn't its name (an aria-label over other words): both count, and the card shows both. */
  text: string;
  /** Its visible text is its name (#414, Neon's B1): never for an element that shows nothing (an icon, a picture of words). */
  showsName?: boolean;
  multiline: boolean;
  submits: boolean;
  /** A link (or one it's inside) whose address couldn't be read: asks, as unknown. */
  hrefUnknown: boolean;
  /**
   * Its form as it would be sent: the submitter's own `formaction` and `formmethod` first; `url`, the whole address;
   * `search`, inside (or itself) `role=search`; its visible search fields and its hidden ones counted; `overflow`, more
   * fields than are listed (or an address that can't be read).
   */
  form: { method: string; search: boolean; searchFields: number; hidden: number; overflow: boolean; action: string; url: string; fields: ActFormField[] } | null;
}

export type ActAnswer =
  | { ok: true; role: string; name: string; items?: string; row?: string; path?: string; x?: number; y?: number; editable?: boolean; select?: boolean; disabled?: boolean; choice?: string; field?: SnapshotField; focused?: boolean; scrollX?: number; scrollY?: number; risk?: ActRisk; changed?: boolean; has?: boolean; others?: number; refound?: boolean; inFrame?: boolean; off?: { x: number; y: number } }
  | { ok: false; there?: boolean; why: 'stale' | 'frame-loaded' | 'changed' | 'ambiguous' | 'row' | 'row-empty' | 'transformed' | 'covered' | 'no-move' | 'file' | 'bad-value' | 'no-values' | 'no-choice' | 'two-choices' | 'not-select' | 'no-answer' | 'replaced'; cover?: { role: string; name: string } };

/** How long `hit` waits for the page to see the pointer's move (it's sent with the page's next frame). */
const HIT_WAIT_MS = 250;
/**
 * Looking for a ref's node again (the owner's bug #2): at most this many elements, and this long, as the snapshot is
 * bounded (core's SNAPSHOT_SCAN and SNAPSHOT_SCAN_MS): past either, it isn't found.
 */
const REFIND_SCAN = SNAPSHOT_SCAN;
const REFIND_MS = 50;

function actScript(owner: string, token: string, key: number, op: ActOp): string {
  const args = { owner, token, key, hitWait: HIT_WAIT_MS, refindScan: REFIND_SCAN, refindMs: REFIND_MS, ...op };
  return String.raw`(async (args) => {
  ${SNAPSHOT_LIB}
  ${SNAPSHOT_FIND}
  ${FRAME_CHAIN_FN}
  const read = snapshotFind(args.owner, args.token);
  if (!read) return { ok: false, why: 'stale' };
  // Its refs' items, place and shape, if the snapshot's own task hasn't taken them yet (snapshot.ts).
  if (read.finish) read.finish();
  const entry = read.keep[args.key];
  let el = entry && entry.ref.deref();
  // A ref inside a same-origin frame (#210): its frames first, each still the one the snapshot found, holding the
  // document it held (B5, SF3: frame-chain.ts), and the element in the last of them: its own document from here on.
  // A replaced element is looked for again there (below), so the chain is checked without it then.
  const inFrame = Boolean(entry && entry.frames);
  let doc = document;
  if (inFrame) {
    const chained = frameChain(entry.frames.chain, el && domConnected(el) ? el : undefined, document, { nameOf, itemsOf, rowOf, pathOf: refPath, placeOf: framePlace });
    if (!chained.ok) return chained;
    doc = chained.doc;
  } else if (el && domConnected(el) && domDoc(el) !== document) {
    // A top element moved (adopted) into a frame's document (#210's B5): another element now.
    return { ok: false, why: 'changed' };
  }
  // A node the page replaced (a table that redraws, the owner's bug #2): looked for again, once, in this document, by
  // its role, name, place and shape (snapshot.ts' refPath and refShape), shown. Exactly one: the ref is it from now on,
  // and every check below is on it. None, or more than one (two named alike in one place: bug #5), or past the budget:
  // changed, as before. A node that's still here but says something else is never looked for again.
  let refound = false;
  if (entry && (!el || !domConnected(el))) {
    // Only where the action asks (the review of #117): its first look, the look after a card, and the pointer's move.
    // Never once the element is checked and pointed at (the hit test, the step again, the focus, the text, a choice):
    // there a node replaced since is said so (replaced, when it could be found again), and the action starts over from
    // its pointer's move, which looks again (tools.ts; the owner's retest of #117).
    if (entry.path === undefined) return { ok: false, why: 'changed' };
    // In an unnamed row that says nothing (#268's review, S5): nothing tells it from another such row's control (ids by
    // position would swap them, a lone row replaced by another, a twin drawn first), so never looked for: refused, and
    // the agent's next snapshot shows it the row as it is now (round 2 of #273: no exemption by name).
    if (rowSaysNothing(entry.row)) return { ok: false, why: 'row-empty' };
    // Twins in the snapshot (#211): which one can't be told once the page replaced it; never looked for to act on.
    if (!(args.refind || args.op === 'point')) return { ok: false, why: entry.twins ? 'ambiguous' : 'replaced' };
    const started = performance.now();
    let looked = 0;
    let over = false;
    const found = [];
    // Alike in every way but the row (round 2 of #273, Carbon): its row says something else now (a ticker that
    // replaces its nodes), said so, with its way out.
    let rowOnly = 0;
    // Depth first, as the snapshot walks: never into what it skips, what's hidden from assistive tech or not shown, at
    // most 4 shadow roots deep; the cheap checks (its tag, place and shape) before its name; the clock from the start.
    const visit = (parent, shadows) => {
      for (let c = parent.firstElementChild; c; c = c.nextElementSibling) {
        if (over || found.length > (entry.twins ? 0 : 1)) return;
        looked++;
        if (looked > args.refindScan || (looked % 16 === 0 && performance.now() - started > args.refindMs)) { over = true; return; }
        if (SKIP.has(domLocal(c)) || String(DOM_GET_ATTRIBUTE.call(c, 'aria-hidden')).toLowerCase() === 'true' || !visible(c)) continue;
        if (refPath(c) === entry.path && refShape(c) === entry.shape) {
          const r = entry.role === 'generic' ? (!roleNow(c) && pointerGeneric(c) ? 'generic' : null) : roleNow(c);
          if (r === entry.role && nameOf(c, r) === entry.name && itemsOf(c) === entry.items && (isField(c) ? visibleField(c, typeOf(c)) : shown(c))) {
            if (entry.row === undefined || rowOf(c) === entry.row) found.push(c);
            else rowOnly++;
          }
        }
        if (domShadow(c) && shadows < 4) visit(domShadow(c), shadows + 1);
        visit(c, shadows);
      }
    };
    // In the element's own document: a frame's, for a ref in one (#347, Argon's B5), never the top's.
    visit(doc.body || doc.documentElement, 0);
    // Twins in the snapshot (#211): never acted on. Any of them still here: which one can't be told; none: changed.
    if (entry.twins) return { ok: false, why: found.length ? 'ambiguous' : rowOnly ? 'row' : 'changed' };
    // Found nowhere but in a row that says something else now: that, with its way out (never just changed).
    // More than one alike now (#211): never a guess, and said so.
    if (!over && found.length > 1) return { ok: false, why: 'ambiguous' };
    if (!over && !found.length && rowOnly) return { ok: false, why: 'row' };
    if (over || found.length !== 1) return { ok: false, why: 'changed' };
    el = found[0];
    refound = true;
  }
  if (!el || !domConnected(el)) return { ok: false, why: 'changed' };
  // The same element as the snapshot described: its role and name now, and on screen. A clickable element by its look
  // (the snapshot's generic: no role, a pointer cursor its parent doesn't give it) is checked by that rule, without the
  // snapshot's other one (nothing keyed around it: this check doesn't walk from the top); the owner's retest of #117,
  // every generic ref was refused, its role compared with none.
  const role = entry.role === 'generic' && !roleNow(el) && pointerGeneric(el) ? 'generic' : roleNow(el);
  // An editor frame (#352, Argon's B6): its ref is its document's body or root, named as its frame (snapshot.ts), whose
  // name the chain check compared already.
  // (SNAPSHOT_LIB's editorDoc: a document whose body or root is editable, or in designMode.)
  const editorRef = inFrame && editorDoc(doc) && (el === doc.body || el === doc.documentElement);
  if (role !== entry.role || (!editorRef && nameOf(el, role) !== entry.name)) return { ok: false, why: 'changed' };
  // And in the same items (the owner, 2026-11-24): a node the page patched in place to be another table's Sit out, or
  // moved to another row, is another element, for every step and every ref (one found again or not).
  if (entry.items !== undefined && itemsOf(el) !== entry.items) return { ok: false, why: 'changed' };
  // And in the same unnamed row, by its contents as shown (#268): ids by position, a row replaced by another, a row's
  // text patched in place (the same nodes) are another row's control, for every step.
  if (entry.row !== undefined && rowOf(el) !== entry.row) return { ok: false, why: 'row' };
  if (!(isField(el) ? visibleField(el, typeOf(el)) : shown(el))) return { ok: false, why: 'changed' };
  // One that opens a file picker now (the page made it one since): never acted on.
  if (opensFiles(el)) return { ok: false, why: 'file' };
  // Found again, and as the snapshot described it: the ref is this element from now on.
  if (refound) entry.ref = new WeakRef(el);
  const disabled = DOM_MATCHES.call(el, ':disabled') || String(DOM_GET_ATTRIBUTE.call(el, 'aria-disabled')).toLowerCase() === 'true';
  const editable = domEditable(el) || (domLocal(el) === 'textarea' && !el.readOnly) || (domLocal(el) === 'input' && !el.readOnly && TEXT_TYPES.has(String(el.type || '').toLowerCase()));
  const select = domLocal(el) === 'select';
  // A field as it is now, for main's sensitiveField: a page can turn a field into a password field after the snapshot.
  // Its items and place too (Neon's round 1 of M2g-1, B-2): part of the step a card asks about and a late Allow covers.
  // An editor frame's field: labelled by its frame's name and its own label, as the snapshot labels it (#320's SF2, S1).
  const fieldNow = () => {
    const own = fieldOf(el);
    return editorRef ? { ...own, label: [entry.name, own.label].filter(Boolean).join(' ') } : own;
  };
  const said = { role: entry.role, name: entry.name, items: itemsOf(el), row: rowOf(el), path: refPath(el), ...(refound ? { refound: true } : {}), ...(isField(el) || TYPED.has(role) ? { field: fieldNow() } : {}), ...(inFrame ? { inFrame: true } : {}) };
  // What has the focus now, through open shadow roots: text and keys go to it, so it must be this element.
  const deepActive = (d) => {
    let f = d.activeElement;
    while (f && domShadow(f) && domShadow(f).activeElement) f = domShadow(f).activeElement;
    return f;
  };
  // In a frame (#352, frames.md's SF2): the top's focus on the chain's first frame, each frame's on the next, and the
  // last's on the element. Never hasFocus(), which a parked tab answers false (Argon's SF3).
  const deepFocus = () => {
    if (!inFrame) return deepActive(document);
    let d = document;
    for (const f of entry.frames.chain) {
      const frame = f.frame.deref();
      if (!frame || deepActive(d) !== frame) return null;
      d = frame.contentDocument;
      if (!d) return null;
    }
    return deepActive(d);
  };
  // An element's own window (a frame's: Argon's B4; frames.md's N1), the top's when its document has none.
  function winOf(n) { return (n && domDoc(n) && domDoc(n).defaultView) || window; }
  // A choice by the page's own label, whole (clipped only to show it): matched before anything is asked, so only the
  // page's words are ever shown. Never a disabled one (itself or its group) nor a hidden one; two with the label, none.
  const norm = (text) => String(text).replace(/\s+/g, ' ').trim();
  const optionIndex = (want) => {
    const label = norm(want);
    const found = [];
    [...el.options].forEach((o, i) => {
      if (DOM_MATCHES.call(o, ':disabled') || domHidden(o) || (domParentEl(o) && domLocal(domParentEl(o)) === 'optgroup' && domHidden(domParentEl(o)))) return;
      if (norm(o.label || o.text) === label) found.push(i);
    });
    return found.length === 1 ? found[0] : found.length ? -2 : -1;
  };
  const noChoice = (index) => ({ ok: false, why: index === -2 ? 'two-choices' : 'no-choice' });
  // What the step is (S18 M2d), for core's classifyStep: the element, its link's address, its form and the form's fields
  // (each described as the snapshot describes a field: never a value). Only the page's structure: its words for a
  // button are the snapshot's name, already checked above.
  const riskOf = () => {
    // Addresses as the element's own document reads them (a frame's base: Argon's B4), never the top's.
    const base = (domDoc(el) && domDoc(el).baseURI) || location.href;
    // What a click on it acts on (#112 review 1): a label's control (a label for a submit button submits), else a
    // submit button or link it's inside (a span in a link goes where the link does), else itself.
    // (closestDeep and actTarget: snapshot.ts' SNAPSHOT_LIB, shared with the ref's shape.)
    const target = actTarget(el);
    const tag = domLocal(target);
    // The type the browser goes by (a button's invalid or missing type is submit), not the attribute as written.
    const type = tag === 'input' || tag === 'button' ? String(target.type || '').toLowerCase() : '';
    // Its form owner; a control in a shadow root has none, so the form around its host (it may submit it by script).
    // A control's form, when it really is one (#472 round 2: a clickable form's control named form isn't its form).
    const own = target.form;
    const formOf = (own && domLocal(own) === 'form' ? own : null) || closestDeep(target, 'form');
    // A submit button submits only in a form (a button outside one, the default type or not, is a page's own button).
    const submits = Boolean(formOf) && ((tag === 'button' && type === 'submit') || (tag === 'input' && (type === 'submit' || type === 'image')));
    // An address's words; null when it can't be read (too long, not decodable): unknown, so it asks.
    const addressOf = (url) => {
      try {
        const u = new URL(url, base);
        if (u.href.length > 2048) return null;
        return clip(decodeURIComponent(u.pathname + ' ' + u.search), 2048);
      } catch {
        return null;
      }
    };
    // What it shows, when its name says otherwise (an aria-label over other words).
    // A button's words (an input button's are its value); never a field's value, which is what's typed in it.
    const buttonValue = domLocal(target) === 'input' && ['submit', 'button', 'reset'].includes(String(target.type).toLowerCase()) ? target.value : '';
    const shownText = clip(String(domInnerText(target) || buttonValue || domInnerText(el) || ''), NAME_MAX);
    const text = shownText && shownText.toLowerCase() !== String(entry.name).toLowerCase() ? shownText : '';
    // It shows its name (a card may name it by that, #360): an icon's or a picture's empty text never does (#414, B1).
    const showsName = shownText.trim() !== '' && !text;
    // A link, or a link it's inside.
    const link = closestDeep(el, 'a[href], area[href]');
    const linkWords = link ? addressOf(DOM_GET_ATTRIBUTE.call(link, 'href')) : '';
    const multiline = domLocal(target) === 'textarea' || (domEditable(el) && domLocal(el) !== 'input');
    let form = null;
    // A form's own properties, never what a field named action, method or elements puts in their place (clobbering):
    // its own window's (a frame's form: Argon's B4).
    const formGet = (f, prop) => Object.getOwnPropertyDescriptor(winOf(f).HTMLFormElement.prototype, prop).get.call(f);
    if (formOf) {
      const SKIPPED = new Set(['submit', 'button', 'reset', 'image', 'file']);
      const TEXTY = new Set(['text', 'email', 'search', 'url', 'tel', 'number', 'password', '']);
      const fields = [];
      let hidden = 0, searchFields = 0, overflow = false;
      for (const f of formGet(formOf, 'elements')) {
        if (!isField(f)) continue;
        const t = typeOf(f);
        if (SKIPPED.has(t)) continue;
        // Hidden fields go with it unseen: counted (a one-field GET form with one is no search), never listed.
        if (t === 'hidden') { hidden++; continue; }
        if (fields.length >= 50) { overflow = true; break; }
        const seen = visibleField(f, t);
        if (seen && t === 'search') searchFields++;
        // Whether a submit sends it: a box or a radio checked, a select, a field with something in it; never a disabled one.
        // Only that it would, never what (its value stays in the page).
        const goes = !f.disabled && (t === 'checkbox' || t === 'radio' ? Boolean(f.checked) : domLocal(f) === 'select' ? f.selectedIndex >= 0 : domEditable(f) ? Boolean((domText(f) || '').trim()) : String(f.value ?? '') !== '');
        fields.push({ ...fieldOf(f), text: seen && (domLocal(f) === 'textarea' || (domLocal(f) === 'input' && TEXTY.has(t))), goes });
      }
      // As it would be sent: a submit button's own formaction and formmethod win over its form's (a GET to a delete
      // address is no search).
      const own = submits && DOM_HAS_ATTRIBUTE.call(target, 'formaction') ? target.formAction : '';
      const method = submits && DOM_HAS_ATTRIBUTE.call(target, 'formmethod') && target.formMethod ? target.formMethod : formGet(formOf, 'method') || 'get';
      const url = own || formGet(formOf, 'action') || base;
      const action = addressOf(url);
      form = {
        method: String(method).toLowerCase(),
        search: Boolean(winOf(formOf).Element.prototype.closest.call(formOf, '[role=search]')),
        searchFields,
        hidden,
        // A form described only in part, or whose address can't be read, is never a search.
        overflow: overflow || action === null,
        action: action || '',
        url: clip(String(url), 2048),
        fields,
      };
    }
    // The link's whole address too (its origin: Neon's review 2 of #112), for the step's shape and what an allowed step lets go.
    const hrefUrl = link ? clip(String(link.href || ''), 2048) : '';
    // A link's own (not a label's control or a button inside one): the target is the element itself.
    return { tag: link && target === el ? 'a' : tag, type, href: linkWords || '', hrefUrl, hrefUnknown: Boolean(link) && linkWords === null, text, showsName, multiline, submits, form };
  };
  if (args.op === 'describe') {
    if (args.option === undefined) return { ok: true, ...said, disabled, editable, select, risk: riskOf() };
    if (!select) return { ok: false, why: 'not-select' };
    const index = optionIndex(args.option);
    if (index < 0) return noChoice(index);
    return { ok: true, ...said, disabled, editable, select, choice: clip(el.options[index].label || el.options[index].text, NAME_MAX) };
  }
  if (args.op === 'focus') { domFocus(el, { preventScroll: true }); return { ok: true, ...said, focused: deepFocus() === el }; }
  if (args.op === 'focused') {
    const focused = deepFocus() === el;
    // The guard's mark (agent-guard.ts): this element, and only while it has the focus, is the one input may reach.
    if (focused && typeof args.guard === 'string' && /^chord-guard-[0-9a-f]{32}$/.test(args.guard)) domDispatch(el, new (winOf(el).CustomEvent)(args.guard, { bubbles: true, composed: true }));
    return { ok: true, ...said, focused };
  }
  // setValue (#112, the owner's hand test): a field that isn't text (a time, a date, a color, a range) set to a value,
  // as the fill sets one (the native setter, then input and change); one the browser won't take (out of range, not its
  // format) is refused, and nothing is changed.
  if (args.op === 'setValue') {
    if (domLocal(el) !== 'input') return { ok: false, why: 'changed' };
    const setter = Object.getOwnPropertyDescriptor(winOf(el).HTMLInputElement.prototype, 'value').set;
    const before = el.value;
    setter.call(el, String(args.value));
    if (el.value !== String(args.value)) {
      setter.call(el, before);
      return { ok: false, why: 'bad-value' };
    }
    domDispatch(el, new (winOf(el).Event)('input', { bubbles: true, composed: true }));
    domDispatch(el, new (winOf(el).Event)('change', { bubbles: true }));
    return { ok: true, ...said };
  }
  // values (#112): every field's value in the page, remembered before text goes in, then compared: whether this field
  // changed (or now holds the text), and how many others did. The values never leave the page; only the counts do.
  if (args.op === 'values') {
    const SKIP_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image', 'file']);
    // Every field the text could have gone to: in the document, in its open shadow roots and its same-origin frames
    // (each walked as deepFocus walks the focus), and every editing host, plaintext-only ones too (#112 review 2).
    const fields = [];
    const walk = (root, depth) => {
      if (depth > 8) return;
      // An editor document (its body or root editable, designMode): its editing is one field, its body, as the snapshot
      // has it (#352, B6); its own fields and frames are still walked (#394, Opus's S1: a mirror field in it).
      const editorHere = domType(root) === 9 && editorDoc(root);
      if (editorHere) {
        const one = root.body || root.documentElement;
        if (one) fields.push(one);
      }
      for (const f of domQueryAll(root, '*')) {
        if (domShadow(f)) walk(domShadow(f), depth + 1);
        if (domLocal(f) === 'iframe' || domLocal(f) === 'frame') {
          let inner = null;
          try { inner = f.contentDocument; } catch { inner = null; }
          if (inner) walk(inner, depth + 1);
        }
        if (domLocal(f) === 'input') { if (!SKIP_TYPES.has(String(f.type).toLowerCase())) fields.push(f); }
        else if (domLocal(f) === 'textarea' || domLocal(f) === 'select') fields.push(f);
        else if (!editorHere && domEditable(f) && !(domParentEl(f) && domEditable(domParentEl(f)))) fields.push(f);
      }
    };
    walk(document, 0);
    const valueOf = (f) => (domLocal(f) === 'input' || domLocal(f) === 'textarea' || domLocal(f) === 'select' ? String(f.value) : String(domText(f)));
    // Only a field text insertion (insertText) can land in counts (#416): a writable text field or editable element. A
    // checkbox's or a select's value ("on"), a read-only preview, a disabled copy: the page set them, nothing was
    // inserted there. :read-write is the browser's own answer (#417, Opus's B1: a disabled fieldset or button that's
    // editable still takes text; Neon's SF2: a field in a disabled fieldset doesn't).
    const takesKeys = (f) => { try { return DOM_MATCHES.call(f, ':read-write'); } catch { return true; } };
    if (args.mode === 'remember') {
      // What could take text then counts too: a field the page turns read-only, disabled or a checkbox after the text
      // went in is still where it went (#417, S1).
      globalThis[Symbol.for('__chordKeysThen')] = new Set(fields.filter(takesKeys));
      globalThis[Symbol.for('__chordValues')] = new Map(fields.map((f) => [f, valueOf(f)]));
      if (!globalThis[Symbol.for('__chordValues')].has(el)) globalThis[Symbol.for('__chordValues')].set(el, valueOf(el));
      return { ok: true, ...said };
    }
    const kept = globalThis[Symbol.for('__chordValues')];
    const keysThen = globalThis[Symbol.for('__chordKeysThen')] || new Set();
    globalThis[Symbol.for('__chordValues')] = null;
    globalThis[Symbol.for('__chordKeysThen')] = null;
    if (!kept) return { ok: false, why: 'no-values' };
    let others = 0;
    // A field made since it was remembered counts too, but only if the text is in it (#354, Argon's B3: one the page
    // made as the text went in). A form that grows as you type (a box checked, a select's first option) isn't the text
    // gone elsewhere (#368, Opus's B1).
    const typed = args.newFields !== false && typeof args.text === 'string' && args.text !== '' ? args.text : null;
    // A value that can't be read is null, so it counts as changed (fail closed; defensive, unreachable from a page:
    // #423, Neon's nit).
    const readValue = (f) => { try { return valueOf(f); } catch { return null; } };
    for (const f of fields) {
      if (f === el || !(takesKeys(f) || keysThen.has(f))) continue;
      const now = readValue(f);
      if (kept.has(f) ? kept.get(f) !== now : typed !== null && (now === null || now.includes(typed))) others++;
    }
    // A field that could take text then and is gone from the walk now (removed; switched to hidden or a button, or to
    // file when it had a value, which the switch clears; its contenteditable or its frame's designMode off) still counts
    // if its value changed: it still reads one (#420, Opus's SF1 on #417).
    const walked = new Set(fields);
    for (const f of keysThen) if (f !== el && !walked.has(f) && readValue(f) !== kept.get(f)) others++;
    const now = valueOf(el);
    return { ok: true, ...said, changed: kept.get(el) !== now, has: typeof args.text === 'string' && args.text !== '' && now.includes(args.text), others };
  }
  if (args.op === 'select') {
    domFocus(el, { preventScroll: true });
    if (isField(el)) el.select();
    else { const range = domDoc(el).createRange(); range.selectNodeContents(el); const sel = winOf(el).getSelection(); sel.removeAllRanges(); sel.addRange(range); }
    return { ok: true, ...said };
  }
  if (args.op === 'choose') {
    if (!select) return { ok: false, why: 'not-select' };
    const index = optionIndex(args.option);
    if (index < 0) return noChoice(index);
    if (el.selectedIndex !== index) {
      Object.getOwnPropertyDescriptor(winOf(el).HTMLSelectElement.prototype, 'selectedIndex').set.call(el, index);
      domDispatch(el, new (winOf(el).Event)('input', { bubbles: true, composed: true }));
      domDispatch(el, new (winOf(el).Event)('change', { bubbles: true }));
    }
    return { ok: true, ...said, choice: clip(el.options[index].label || el.options[index].text, NAME_MAX) };
  }
  const within = (hit) => {
    for (let n = hit; n; n = domParent(n) || n.host) if (n === el) return true;
    return false;
  };
  // What's at a point of a document, through its open shadow roots.
  const deepestIn = (d, x, y) => {
    let hit = d.elementFromPoint(x, y);
    while (hit && domShadow(hit)) { const inner = domShadow(hit).elementFromPoint(x, y); if (!inner || inner === hit) break; hit = inner; }
    return hit;
  };
  // A hit on a frame (another document, maybe another site's) is never the element's, even inside it.
  const FRAMES = new Set(['iframe', 'frame', 'embed', 'object', 'fencedframe']);
  const ours = (hit) => hit && within(hit) && !FRAMES.has(domLocal(hit));
  // What covers it, by its nearest named ancestor with a role.
  const coverOf = (cover) => {
    for (let n = cover; n && domType(n) === 1; n = domParentEl(n) || domRoot(n).host) {
      if (FRAMES.has(domLocal(n))) return { role: 'frame', name: clip(DOM_GET_ATTRIBUTE.call(n, 'title') || '', NAME_MAX) };
      const r2 = roleNow(n);
      if (r2) return { role: r2, name: nameOf(n, r2) };
    }
    return { role: cover ? domLocal(cover) : 'element', name: '' };
  };
  // The frames it's in, outermost first (none at the top).
  const chainFrames = inFrame ? entry.frames.chain.map((f) => f.frame.deref()) : [];
  // Bent (#347, B7; Argon's SF2): a transform or a zoom on the element, a frame on its chain, or any of their ancestors
  // (through shadow hosts) moves where it's drawn from where the frames' boxes say: where the pointer lands can't be
  // told, so it isn't placed. Neither is inherited, so each is asked of every ancestor. What moves nothing isn't bent
  // (#351, Opus's S2: translateY(0) after a slide-in, translateZ(0), scale: 1), nor a plain 2D translation on an
  // ancestor (a panel slid in): every box's rect, the frames' too, already has it. Not one on the element or a frame
  // itself, which stays refused; the move's ±2 px check in the element's own window still fails closed.
  const moves = (n, cs) => {
    const W = winOf(n);
    let m = null;
    if (cs.transform && cs.transform !== 'none') {
      try { m = new W.DOMMatrixReadOnly(cs.transform); } catch { return 'other'; }
    }
    const nums = (v) => String(v).trim().split(/\s+/).map((x) => parseFloat(x));
    const scaled = cs.scale && cs.scale !== 'none' && nums(cs.scale).some((x) => x !== 1);
    const turned = cs.rotate && cs.rotate !== 'none' && nums(cs.rotate).slice(-1)[0] !== 0;
    if (scaled || turned) return 'other';
    const t = cs.translate && cs.translate !== 'none' ? nums(cs.translate) : [0];
    const tz = t.length > 2 ? t[2] : 0;
    if (t.some((x) => Number.isNaN(x)) || tz !== 0) return 'other';
    if (m && !(m.is2D && m.a === 1 && m.b === 0 && m.c === 0 && m.d === 1)) return 'other';
    return (m && (m.e !== 0 || m.f !== 0)) || t.some((x) => x !== 0) ? 'shift' : 'none';
  };
  const bentFrom = (n0) => {
    for (let n = n0; n && domType(n) === 1; n = domParentEl(n) || (domParent(n) && domParent(n).host) || null) {
      if (typeof n.currentCSSZoom === 'number' && n.currentCSSZoom !== 1) return true;
      const cs = winOf(n).getComputedStyle(n);
      const how = moves(n, cs);
      if (how === 'other' || (how === 'shift' && n === n0)) return true;
      if (cs.perspective !== 'none' || (cs.offsetPath && cs.offsetPath !== 'none') || (cs.zoom && cs.zoom !== '1' && cs.zoom !== 'normal')) return true;
    }
    return false;
  };
  const bent = () => inFrame && (bentFrom(el) || chainFrames.some((f) => !f || bentFrom(f)));
  // Each frame on the chain, as it is now: where its content box starts in its parent's viewport (border and padding
  // in), and how much of its own viewport shows (its classic scrollbars out, and its content box: Argon's SF2).
  const boxes = () =>
    chainFrames.map((f) => {
      const r = DOM_RECT.call(f);
      const cs = winOf(f).getComputedStyle(f);
      const pl = parseFloat(cs.paddingLeft) || 0, pt = parseFloat(cs.paddingTop) || 0, pr = parseFloat(cs.paddingRight) || 0, pb = parseFloat(cs.paddingBottom) || 0;
      const inner = f.contentDocument, iw = inner && inner.defaultView, de = inner && inner.documentElement;
      // A frame gone or gone elsewhere meanwhile (#351, Neon's SF1): no box (the chain's check, after, says why).
      if (!iw) return { ox: 0, oy: 0, w: 0, h: 0 };
      const vw = de && de.clientWidth ? Math.min(iw.innerWidth, de.clientWidth) : iw.innerWidth;
      const vh = de && de.clientHeight ? Math.min(iw.innerHeight, de.clientHeight) : iw.innerHeight;
      return { ox: r.left + f.clientLeft + pl, oy: r.top + f.clientTop + pt, w: Math.min(vw, Math.max(0, f.clientWidth - pl - pr)), h: Math.min(vh, Math.max(0, f.clientHeight - pt - pb)) };
    });
  // A rect in the element's own viewport, as much of it as shows, in the top's viewport: clipped to each frame's
  // viewport as it's translated out (B7), then to the top's.
  const outOf = (rect, bs) => {
    let { left, top, right, bottom } = rect;
    for (let i = bs.length - 1; i >= 0; i--) {
      const b = bs[i];
      left = Math.max(left, 0) + b.ox; top = Math.max(top, 0) + b.oy; right = Math.min(right, b.w) + b.ox; bottom = Math.min(bottom, b.h) + b.oy;
    }
    return { left: Math.max(left, 0), top: Math.max(top, 0), right: Math.min(right, innerWidth), bottom: Math.min(bottom, innerHeight) };
  };
  // A top point in the element's own viewport.
  const localOf = (x, y, bs) => {
    for (const b of bs) { x -= b.ox; y -= b.oy; }
    return { x, y };
  };
  // The point's hit test, top-down (B7): each frame on the chain at its level, then the element in its own document.
  const hitAt = (x, y, bs) => {
    let px = x, py = y, d = document;
    for (let i = 0; i < chainFrames.length; i++) {
      const h = deepestIn(d, px, py);
      if (h !== chainFrames[i]) return { cover: h };
      px -= bs[i].ox; py -= bs[i].oy;
      d = chainFrames[i].contentDocument;
    }
    const h = deepestIn(d, px, py);
    return ours(h) ? { ok: true } : { cover: h };
  };
  // Where the pointer was last seen in each window, before an action's move (kept by a listener that stays once an
  // agent acts there); and the window whose moves this action watches: the element's own (Argon's B2: a frame's moves
  // never reach the top's window, and its clientX and clientY are its own).
  const win = winOf(el);
  const pointers = globalThis[Symbol.for('__chordPointers')] || (globalThis[Symbol.for('__chordPointers')] = new WeakMap());
  // hit: just before the button goes down, the point is still the element's (nothing moved over it since point). The
  // pointer's move first: the page sees it with its next frame, after main sent it, and its mouseover and mouseenter
  // handlers run before the move's own listeners, so once the move is seen here (and its dispatch over: a task later),
  // whatever they put over the point is there to be hit. It fails closed: a move never seen (a tab that draws no
  // frames, a page listener that swallows moves) gets no press, as the button going down would send the move then, and
  // its handlers would run after this test. A pointer that was at the point already (a second click there) gets no
  // move: "there" says so, and main moves it off and back (to the off point says: inside the frame), which the page
  // must see too ("onlyMove": just the move seen, no test). The moves are watched from point on (the watch stays until
  // a test passes), so one that arrives before this script runs is seen too.
  if (args.op === 'hit') {
    if (bent()) return { ok: false, why: 'transformed' };
    const at = localOf(args.x, args.y, boxes());
    const near = (e) => Math.abs(e.clientX - at.x) <= 2 && Math.abs(e.clientY - at.y) <= 2;
    const moved = globalThis[Symbol.for('__chordMoved')];
    let arrived = Boolean(moved && moved.win === win && moved.seen && near(moved.seen));
    if (!arrived) {
      arrived = await new Promise((done) => {
        const timer = setTimeout(() => finish(false), args.hitWait);
        function seen(e) { if (e.isTrusted && near(e)) finish(true); }
        function finish(saw) { clearTimeout(timer); win.removeEventListener('mousemove', seen, true); done(saw); }
        win.addEventListener('mousemove', seen, true);
      });
    }
    await new Promise((done) => setTimeout(done, 0));
    // Replaced while the move was awaited (a page that re-renders): said so, and the action starts over (tools.ts).
    // Twins (#211): which one can't be told, never looked for again.
    if (!domConnected(el)) return { ok: false, why: entry.twins ? 'ambiguous' : entry.path !== undefined ? 'replaced' : 'changed' };
    // Its frames, as they are after the wait (#351: Neon's SF1, Opus's N1): one removed or gone elsewhere meanwhile is
    // stale, before anything else is asked of it.
    if (inFrame) {
      const again = frameChain(entry.frames.chain, el, document, { nameOf, itemsOf, rowOf, pathOf: refPath, placeOf: framePlace });
      if (!again.ok) return again;
    }
    if (!arrived) {
      const was = moved && moved.win === win && moved.before;
      return { ok: false, why: 'no-move', ...(was && near(was) ? { there: true } : {}) };
    }
    if (args.onlyMove) return { ok: true, ...said };
    // As things are now, the move's handlers run (Argon's B2): never bent since, and the point the element's through
    // the live chain.
    if (bent()) return { ok: false, why: 'transformed' };
    const now = hitAt(args.x, args.y, boxes());
    if (!now.ok) return { ok: false, why: 'covered', cover: coverOf(now.cover) };
    if (moved) { moved.win.removeEventListener('mousemove', moved.listen, true); globalThis[Symbol.for('__chordMoved')] = null; }
    // Where the top page is scrolled to: the debugger's hit test takes the top document's coordinates (Argon's B3).
    return { ok: true, ...said, scrollX, scrollY };
  }
  // point: to the middle of the view, then the hit test at its middle and its quarters' middles.
  domScrollTo(el, { block: 'center', inline: 'center', behavior: 'instant' });
  if (bent()) return { ok: false, why: 'transformed' };
  const bs = boxes();
  const box = outOf(DOM_RECT.call(el), bs);
  if (box.right - box.left < 1 || box.bottom - box.top < 1) return { ok: false, why: 'changed' };
  const w = box.right - box.left, h = box.bottom - box.top;
  const { left, top } = box;
  const points = [[left + w / 2, top + h / 2], [left + w / 4, top + h / 4], [left + (3 * w) / 4, top + h / 4], [left + w / 4, top + (3 * h) / 4], [left + (3 * w) / 4, top + (3 * h) / 4]];
  // Where the pointer goes off and back to for a second click at the point (Argon's B2): 3 px, inside the frame's
  // visible box (a move outside it is the parent's, never the frame's); at the top, inside the view.
  const inside = outOf({ left: 0, top: 0, right: Infinity, bottom: Infinity }, bs);
  const offOf = (x, y) => {
    for (const [ox, oy] of [[x + 3, y], [x - 3, y], [x, y + 3], [x, y - 3]]) if (ox > inside.left && ox < inside.right && oy > inside.top && oy < inside.bottom) return { x: ox, y: oy };
    return { x: Math.min(Math.max(x + 3, inside.left + 1), inside.right - 1), y };
  };
  let cover = null;
  for (const [x, y] of points) {
    const at = hitAt(x, y, bs);
    if (at.ok) {
      // From here, the pointer's move is watched for, in the element's own window: main sends it next, and hit waits
      // for the page to see it.
      const was = globalThis[Symbol.for('__chordMoved')];
      if (was) was.win.removeEventListener('mousemove', was.listen, true);
      // Where the pointer was last seen there, before this action's move.
      let pointer = pointers.get(win);
      if (!pointer) {
        pointer = { at: null };
        pointers.set(win, pointer);
        const kept = pointer;
        win.addEventListener('mousemove', (e) => { if (e.isTrusted) kept.at = { clientX: e.clientX, clientY: e.clientY }; }, true);
      }
      const watch = { win, seen: null, before: pointer.at, listen: (e) => { if (e.isTrusted) watch.seen = { clientX: e.clientX, clientY: e.clientY }; } };
      win.addEventListener('mousemove', watch.listen, true);
      globalThis[Symbol.for('__chordMoved')] = watch;
      setTimeout(() => { if (globalThis[Symbol.for('__chordMoved')] === watch) { win.removeEventListener('mousemove', watch.listen, true); globalThis[Symbol.for('__chordMoved')] = null; } }, 5000);
      if (args.highlight) {
        const quiet = matchMedia('(prefers-reduced-motion: reduce)').matches;
        const ring = '0 0 0 3px oklch(0.55 0.12 250 / 0.9), 0 0 0 7px oklch(0.55 0.12 250 / 0.18)';
        domAnimate(el, quiet ? [{ boxShadow: ring }, { boxShadow: ring }] : [{ boxShadow: ring, offset: 0 }, { boxShadow: ring, offset: 0.7 }, { boxShadow: 'none', offset: 1 }], { duration: 1200 });
      }
      return { ok: true, ...said, x, y, off: offOf(x, y), disabled, editable, select };
    }
    if (!cover && at.cover) cover = at.cover;
  }
  return { ok: false, why: 'covered', cover: coverOf(cover) };
})(${JSON.stringify(args)})`;
}

const SETTLE_SCRIPT = String.raw`new Promise((done) => {
  let timer = setTimeout(finish, ${ACT_SETTLE_QUIET_MS});
  const cap = setTimeout(finish, ${ACT_SETTLE_MS});
  const watch = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(finish, ${ACT_SETTLE_QUIET_MS}); });
  // The top's document, and each readable frame's of its own origin, three deep (#347, Argon's SF1): an action in a
  // frame changes the frame.
  const observe = (d, depth) => {
    watch.observe(d, { subtree: true, childList: true, attributes: true, characterData: true });
    if (depth >= 3) return;
    for (const f of d.querySelectorAll('iframe, frame')) {
      let inner = null;
      try { inner = f.contentWindow && f.contentWindow.origin === window.origin && window.origin !== 'null' ? f.contentDocument : null; } catch { inner = null; }
      if (inner) observe(inner, depth + 1);
    }
  };
  observe(document, 0);
  function finish() { watch.disconnect(); clearTimeout(timer); clearTimeout(cap); done(true); }
})`;

/** Ask the page to do one step for an action on `key` of `owner`'s latest snapshot `token`. */
export async function actOnPage(contents: WebContents, owner: string, token: string, key: number, op: ActOp): Promise<ActAnswer> {
  if (contents.isDestroyed()) return { ok: false, why: 'changed' };
  const answer = (await pageCall(contents.executeJavaScriptInIsolatedWorld(ASSISTANT_WORLD, [{ code: actScript(owner, token, key, op) }]), null, ACT_PAGE_MS)) as ActAnswer | null;
  if (!answer || typeof answer !== 'object' || typeof answer.ok !== 'boolean') return { ok: false, why: 'no-answer' };
  return answer;
}

/** Resolves once the page has been quiet a moment (or at once if it went). */
export async function settle(contents: WebContents): Promise<void> {
  if (contents.isDestroyed()) return;
  await pageCall(contents.executeJavaScriptInIsolatedWorld(ASSISTANT_WORLD, [{ code: SETTLE_SCRIPT }]), null, ACT_SETTLE_MS + 500);
}
