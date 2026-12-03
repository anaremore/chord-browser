/**
 * What a page last set off by itself, so that *Leave* (leave-guard.ts) can do it again: a link, a script's move, a reload,
 * the Navigation API's own Back, a form with all that was in it. Run in a world of Chord's in the page's top frame, from the
 * page's first use on: the page shares its document with it, and none of its functions or variables. It only listens; the
 * page hears and sees nothing of it.
 *
 * The browser's `navigate` event comes just before `beforeunload`. It isn't heard for the page's own `history.back()`, nor
 * for a frame that goes by itself.
 */

/** How long after the page set it off Chromium may ask about it: its `beforeunload` runs in between. */
const ASKED_WITHIN_MS = 2000;

/** Listen. Once a document: a second time changes nothing. */
export const LEAVE_WATCH = `globalThis.chordLeave ??= (() => {
  const own = (proto, name) => Object.getOwnPropertyDescriptor(proto, name).get;
  const enctypeOf = own(HTMLFormElement.prototype, 'enctype');
  let last = null;
  navigation.addEventListener('navigate', (e) => {
    last = null;
    // Stays on this page, or only downloads: no unload comes of it.
    if (e.hashChange || e.downloadRequest !== null || e.destination.sameDocument) return;
    let enctype = '';
    if (e.formData) {
      const by = e.sourceElement;
      const form = by instanceof HTMLFormElement ? by : by?.form;
      enctype = by?.getAttribute?.('formenctype') || (form instanceof HTMLFormElement ? enctypeOf.call(form) : '');
    }
    last = { at: Date.now(), type: e.navigationType, url: e.destination.url, key: e.destination.key, form: e.formData, enctype };
  });
  const post = ({ url, form, enctype }) => {
    const made = document.createElement('form');
    made.method = 'post';
    made.action = url;
    made.enctype = enctype;
    made.hidden = true;
    for (const [name, value] of form) {
      // A textarea keeps the line breaks an input would drop.
      const field = document.createElement(typeof value === 'string' ? 'textarea' : 'input');
      field.name = name;
      if (typeof value === 'string') field.value = value;
      else {
        field.type = 'file';
        const files = new DataTransfer();
        // None chosen is an empty one with no name.
        if (value.name || value.size) files.items.add(value);
        field.files = files.files;
      }
      made.append(field);
    }
    document.documentElement.append(made);
    HTMLFormElement.prototype.submit.call(made);
    made.remove();
  };
  let taken = null;
  return {
    take(at) {
      taken = last && Math.abs(at - last.at) < ${ASKED_WITHIN_MS} ? last : null;
      return taken !== null;
    },
    again() {
      if (!taken) return;
      if (taken.form) return post(taken);
      if (taken.type === 'traverse') return void navigation.traverseTo(taken.key);
      if (taken.type === 'reload') return location.reload();
      if (taken.type === 'replace') return location.replace(taken.url);
      location.href = taken.url;
    },
  };
})(); 1`;

/** True: the page set off what Chromium asked about \`at\` that moment, and \`LEAVE_AGAIN\` does it again. */
export const leaveTake = (at: number): string => `globalThis.chordLeave?.take(${at}) ?? false`;

export const LEAVE_AGAIN = `globalThis.chordLeave?.again(); 1`;
