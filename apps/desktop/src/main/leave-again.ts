/**
 * What a page last set off by itself, so that *Leave* (leave-guard.ts) can do it again as it was: a link, a script's move, a
 * reload, the Navigation API's own Back, a form. Run in a world of Chord's in the page's top frame, from the page's first use
 * on: it shares the page's document and events, and none of its functions or variables.
 *
 * The browser's `navigate` event comes just before `beforeunload`. It isn't heard for the page's own `history.back()`, nor
 * for a frame that goes by itself.
 *
 * **A form** is sent with what was in it as you sent it. `navigate` has its fields too, but reads them afresh, a moment
 * later, when many pages have turned the button or every field off so nothing is sent twice. So they're kept from the real
 * `formdata` event, which comes right after `submit` is over. The same event during `submit`, or later, is the page's own
 * `new FormData(form)`. With no `submit` before it (`form.submit()`), the last one counts.
 *
 * It's sent from a form of Chord's, in a closed shadow root: the page's `formdata` listeners don't hear it (they had their
 * say the first time), and no field's name hides one of the form's own functions, as a field called `submit` would. All the
 * page can see is one empty element come and go.
 *
 * **A link** is followed from one of Chord's that's nowhere in the page, with what the link says of `Referer`.
 */

/** How long after the page set it off Chromium may ask about it: its `beforeunload` runs in between. */
const ASKED_WITHIN_MS = 2000;
/** How long after a form's fields were read its navigation comes: a moment. */
const SENT_WITHIN_MS = 1000;

/** Listen. Once a document: a second time changes nothing. */
export const LEAVE_WATCH = `globalThis.chordLeave ??= (() => {
  const own = (proto, name) => Object.getOwnPropertyDescriptor(proto, name).get;
  const enctypeOf = own(HTMLFormElement.prototype, 'enctype');
  const rootOf = own(Document.prototype, 'documentElement');
  const make = (name) => Document.prototype.createElement.call(document, name);
  const put = (into, node) => Node.prototype.appendChild.call(into, node);
  const isForm = (node) => node instanceof HTMLFormElement;
  const isLink = (node) => node instanceof HTMLAnchorElement || node instanceof HTMLAreaElement;

  /** By form: its last \`submit\`, the fields sent after it, and the last read of any kind. */
  const forms = new WeakMap();
  const of = (form) => {
    if (!forms.has(form)) forms.set(form, { submit: null, sent: null, last: null });
    return forms.get(form);
  };
  addEventListener('submit', (e) => {
    if (e.isTrusted && isForm(e.target)) Object.assign(of(e.target), { submit: e, sent: null });
  }, true);
  addEventListener('formdata', (e) => {
    if (!e.isTrusted || !isForm(e.target)) return;
    const form = of(e.target);
    const by = form.submit?.submitter;
    form.last = { data: e.formData, at: Date.now(), enctype: by?.getAttribute('formenctype') || enctypeOf.call(e.target) };
    // The submission's own: the first once its \`submit\` is over (its phase is 0 then) and wasn't stopped.
    if (form.submit && form.submit.eventPhase === 0 && !form.submit.defaultPrevented) form.sent ??= form.last;
  }, true);
  const fieldsOf = (e) => {
    const form = isForm(e.sourceElement) ? e.sourceElement : e.sourceElement?.form;
    const kept = isForm(form) ? forms.get(form) : null;
    const now = Date.now();
    const sent = [kept?.sent, kept?.last].find((read) => read && now - read.at < ${SENT_WITHIN_MS});
    if (kept) kept.sent = kept.last = null;
    // Not heard (the watch came as it was being sent): as the event has them.
    return { fields: [...(sent?.data ?? e.formData)], enctype: sent?.enctype ?? (isForm(form) ? enctypeOf.call(form) : '') };
  };

  let last = null;
  navigation.addEventListener('navigate', (e) => {
    if (!e.isTrusted) return;
    last = null;
    // Stays on this page, or only downloads: no unload comes of it.
    if (e.hashChange || e.downloadRequest !== null || e.destination.sameDocument) return;
    const link = isLink(e.sourceElement) ? { rel: e.sourceElement.rel, referrerPolicy: e.sourceElement.referrerPolicy } : null;
    last = { event: e, at: Date.now(), type: e.navigationType, url: e.destination.url, key: e.destination.key, post: e.formData ? fieldsOf(e) : null, link };
  });
  // It moved within the page: what it set off before is over.
  navigation.addEventListener('currententrychange', () => (last = null));

  const post = (url, { fields, enctype }) => {
    const form = make('form');
    form.method = 'post';
    form.action = url;
    form.enctype = enctype;
    form.target = '_self';
    for (const [name, value] of fields) {
      // A textarea keeps the line breaks an input would drop.
      const field = make(typeof value === 'string' ? 'textarea' : 'input');
      field.name = name;
      if (typeof value === 'string') field.value = value;
      else {
        field.type = 'file';
        const files = new DataTransfer();
        // None chosen is an empty one with no name.
        if (value.name || value.size) files.items.add(value);
        field.files = files.files;
      }
      put(form, field);
    }
    const host = make('div');
    put(Element.prototype.attachShadow.call(host, { mode: 'closed' }), form);
    put(rootOf.call(document), host);
    HTMLFormElement.prototype.submit.call(form);
    Element.prototype.remove.call(host);
  };
  const follow = (url, { rel, referrerPolicy }) => {
    const link = make('a');
    Object.assign(link, { href: url, rel, referrerPolicy, target: '_self' });
    HTMLElement.prototype.click.call(link);
  };

  let taken = null;
  return {
    take(at) {
      // One the page stopped itself, or went on with in its own way, unloads nothing.
      taken = last && !last.event.defaultPrevented && Math.abs(at - last.at) < ${ASKED_WITHIN_MS} ? last : null;
      return taken && { url: taken.url, moves: taken.type === 'push' || taken.type === 'replace' };
    },
    again() {
      if (!taken) return;
      if (taken.post) return post(taken.url, taken.post);
      if (taken.type === 'traverse') return void navigation.traverseTo(taken.key);
      if (taken.type === 'reload') return location.reload();
      if (taken.link) return follow(taken.url, taken.link);
      if (taken.type === 'replace') return location.replace(taken.url);
      location.href = taken.url;
    },
  };
})(); 1`;

/** What the page set off that moment, if it did: where it goes, and whether that's a move to another address. \`LEAVE_AGAIN\` does it again. */
export interface LeaveTaken {
  url: string;
  moves: boolean;
}
export const leaveTake = (at: number): string => `globalThis.chordLeave?.take(${at}) ?? null`;

export const LEAVE_AGAIN = `globalThis.chordLeave?.again(); 1`;
