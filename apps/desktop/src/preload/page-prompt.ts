/**
 * `prompt()` in a tab's top page (#240). Electron puts one there that throws *prompt() is not supported.* (its
 * window_setup.cc), before any script and with no setting for it; a frame inside the page keeps Chromium's. So the first
 * time Electron's throws, this borrows Chromium's from an empty frame of the page's own, taken away at once, and calls it
 * on the page's window: Chromium asks for the page, as in every other browser, and Chord shows it (main/page-dialogs.ts).
 * Any page can do the same itself. Nothing here is Chord's: no function of Chord's world, no message to main.
 *
 * It runs in the page's world before the page's first script, and keeps its own hold of what it uses, so a page that
 * changes those changes nothing here. A page that sets `prompt` itself has its own.
 *
 * What a page can see of it: `String(prompt)` is `function () { [native code] }`, without the name Chromium's has (a
 * Proxy's is, as page.ts' others are). Its name, length, property and errors are Chromium's. At its first call, a page
 * watching its own document sees one empty frame come and go.
 *
 * Electron's refusal is told by its words. If Electron changes them, or stops putting it there, page-dialogs.spec.ts'
 * *Electron still replaces prompt()* fails: then this is changed, or goes.
 */
export const ELECTRON_REFUSES = 'prompt() is not supported.';

/** Put into the page's world whole (contextBridge.executeInMainWorld): it can use nothing outside itself. */
export function mendPrompt(refusal: string): void {
  type Fn = (...args: unknown[]) => unknown;
  const page = globalThis as unknown as {
    prompt?: unknown;
    document: object;
    Document: { prototype: object };
    Node: { prototype: { appendChild: Fn } };
    Element: { prototype: { remove: Fn } };
    HTMLIFrameElement: { prototype: object };
  };
  const electrons = page.prompt;
  if (typeof electrons !== 'function') return;
  const { apply, getOwnPropertyDescriptor, defineProperty } = Reflect;
  const getter = (proto: object, name: string) => getOwnPropertyDescriptor(proto, name)?.get as Fn;
  const create = (page.Document.prototype as { createElementNS: Fn }).createElementNS;
  const root = getter(page.Document.prototype, 'documentElement');
  const windowOf = getter(page.HTMLIFrameElement.prototype, 'contentWindow');
  const append = page.Node.prototype.appendChild;
  const remove = page.Element.prototype.remove;
  const PageError = Error;
  let chromiums: Fn | undefined;
  const borrow = (): Fn | undefined => {
    const document = page.document;
    const frame = apply(create, document, ['http://www.w3.org/1999/xhtml', 'iframe']) as object;
    apply(append, (apply(root, document, []) as object | null) ?? document, [frame]);
    try {
      return (apply(windowOf, frame, []) as { prompt?: Fn } | null)?.prompt;
    } catch {
      // A page with no site of its own (served sandboxed): its frame's another, and can't be looked into.
      return undefined;
    } finally {
      apply(remove, frame, []);
    }
  };
  const mended = new Proxy(electrons as Fn, {
    apply(target, self, args: unknown[]) {
      if (!chromiums) {
        try {
          return apply(target, self, args);
        } catch (error) {
          if (!(error instanceof PageError) || error.message !== refusal) throw error;
        }
        chromiums = borrow();
        // None to be had (the page is on its way out, or was served sandboxed): as if you'd cancelled.
        if (typeof chromiums !== 'function') return null;
      }
      // Called with no receiver, it's the page's window's, as Chromium's own is.
      return apply(chromiums, self ?? page, args);
    },
  });
  defineProperty(page, 'prompt', { value: mended, writable: true, enumerable: true, configurable: true });
}
