/**
 * #633: while the assistant's lease holds this frame's page, its close waits on main a moment, after the page's own
 * pagehide, visibilitychange and unload listeners, so what they sent is held by the lease before the page goes
 * (main/control/unload-wait.ts).
 *
 * Nothing is added until main first says the page is held: outside a lease, a frame has no listener of this, and never asks.
 * Once it's said, a pagehide listener (put back if the page rewrites itself: keep-listening.ts) adds a listener for the
 * last event the page gets as it goes, which runs after the page's own listeners for it, and asks there, synchronously,
 * while it's held. Where the page's policy lets unload run (Electron 45, and file: pages on 46), that's unload. Where it
 * doesn't (Chromium 160's deprecation: no unload on websites, in the page's world or this one, #220), it's the
 * visibilitychange a visible page gets after its pagehide; a page already hidden as it closes gets none, and doesn't wait
 * (a stated limit in docs/decisions/S18-agent-mcp.md). Either way, one close asks once, and only on the browser's own
 * events: a page that dispatches its own pagehide, visibilitychange or unload (isTrusted false), even from inside its
 * pagehide listener, neither asks early nor uses up the real event's ask.
 */

/** Main's word on whether the page is held, and the ask (main/control/unload-wait.ts has the same names). */
export const UNLOAD_HELD = 'chord:unloadHeld';
export const UNLOADING = 'page:unloading';

/** This world's window, for the listeners, and its document's policy and visibility. */
export interface UnloadWindow {
  addEventListener(type: string, listener: (event: { persisted?: boolean; isTrusted?: boolean }) => void, options: boolean | { capture?: boolean; once?: boolean }): void;
  document?: { visibilityState?: string; featurePolicy?: { allowsFeature?(feature: string): boolean } };
}

/**
 * `told`: main's word on whether the page is held, each time it changes. `ask`: the synchronous ask, which returns once main
 * answers. `keep`: how the pagehide listener is put back after document.open() (it's given the function that adds it).
 */
export function installUnloadWait(win: UnloadWindow, told: (listener: (up: boolean) => void) => void, ask: () => void, keep: (add: () => void) => void): void {
  let held = false;
  let listening = false;
  const onPagehide = (event: { persisted?: boolean; isTrusted?: boolean }) => {
    // Kept for the back/forward cache: the page isn't going. Or the page's own pagehide: it isn't either.
    if (!held || event.persisted || event.isTrusted !== true) return;
    let asked = false;
    // Not `once`: a page's own event, dispatched first, would use the listener up before the browser's.
    const askOnce = (event: { isTrusted?: boolean }) => {
      if (asked || !held || event.isTrusted !== true) return;
      asked = true;
      try {
        ask();
      } catch {
        // Main gone: nothing to wait for.
      }
    };
    const doc = win.document;
    if (doc?.featurePolicy?.allowsFeature?.('unload') !== false) win.addEventListener('unload', askOnce, false);
    else if (doc.visibilityState !== 'hidden') win.addEventListener('visibilitychange', askOnce, false);
  };
  told((up) => {
    held = up;
    if (!up || listening) return;
    listening = true;
    keep(() => win.addEventListener('pagehide', onPagehide, true));
  });
}
