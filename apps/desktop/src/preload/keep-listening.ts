/**
 * #531: the page preload's window listeners, put back when the page rewrites itself. `document.open()` takes away every
 * listener on the window and the document, the preload world's too; the document itself stays, and so does a
 * MutationObserver this world put on it, which sees the rewrite (the document's children replaced). Then a probe of an
 * event type made here, which no page knows, says whether this world's listeners still hear: if not, they're put back,
 * and `erased` says so. Put back, they're no longer the window's first: a listener the page added in the rewrite's own
 * task runs before them and can stop the event (#560 round 1), so what they report can't be trusted from then on (the
 * copy report says so once, and main takes any change of the clipboard there as the page's).
 */

/** The preload world's window, for its listeners and the probe. */
interface ListenWindow {
  addEventListener(type: string, listener: () => void, capture: boolean): void;
  dispatchEvent(event: unknown): boolean;
  Event: new (type: string) => unknown;
  MutationObserver: new (callback: () => void) => { observe(target: unknown, options: { childList: boolean }): void };
  crypto: { getRandomValues(a: Uint8Array): Uint8Array };
}

export function keepListening(win: ListenWindow, doc: unknown, add: () => void, erased?: () => void): void {
  const type = `chord-alive-${[...win.crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  let heard = false;
  const install = () => {
    win.addEventListener(type, () => void (heard = true), true);
    add();
  };
  install();
  new win.MutationObserver(() => {
    heard = false;
    win.dispatchEvent(new win.Event(type));
    if (heard) return;
    install();
    erased?.();
  }).observe(doc, { childList: true });
}
