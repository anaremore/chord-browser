/**
 * #633: while the assistant's lease holds this frame's page, its unload waits on main a moment, after the page's own
 * pagehide and unload listeners, so what they sent is held by the lease before the page goes (main/control/unload-wait.ts).
 *
 * Nothing is added until main first says the page is held: outside a lease, a frame has no listener of this, and never asks.
 * Once it's said, a pagehide listener (put back if the page rewrites itself: keep-listening.ts) adds an unload listener as
 * the page goes, which runs after the unload listeners the page has by then, and asks there, synchronously, while it's held.
 */

/** Main's word on whether the page is held, and the ask (main/control/unload-wait.ts has the same names). */
export const UNLOAD_HELD = 'chord:unloadHeld';
export const UNLOADING = 'page:unloading';

/** This world's window, for the listeners. */
export interface UnloadWindow {
  addEventListener(type: string, listener: () => void, options: boolean | { capture?: boolean; once?: boolean }): void;
}

/**
 * `told`: main's word on whether the page is held, each time it changes. `ask`: the synchronous ask, which returns once main
 * answers. `keep`: how the pagehide listener is put back after document.open() (it's given the function that adds it).
 */
export function installUnloadWait(win: UnloadWindow, told: (listener: (up: boolean) => void) => void, ask: () => void, keep: (add: () => void) => void): void {
  let held = false;
  let listening = false;
  const onPagehide = () => {
    if (!held) return;
    win.addEventListener(
      'unload',
      () => {
        if (!held) return;
        try {
          ask();
        } catch {
          // Main gone: nothing to wait for.
        }
      },
      { once: true },
    );
  };
  told((up) => {
    held = up;
    if (!up || listening) return;
    listening = true;
    keep(() => win.addEventListener('pagehide', onPagehide, true));
  });
}
