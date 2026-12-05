/**
 * Every window of Chord's own is made here (quit.test.ts holds it), and every other one is told of here: one that's made as
 * Chord ends goes at once (#826). It would be all that's left of Chord: saving nothing, and keeping the process.
 *
 * Electron tells of a `BrowserWindow` (an extension's, a website's popup) as it's made, and of no other kind.
 */
import { BaseWindow, type BaseWindowConstructorOptions } from 'electron';

let ending = () => false;
/** Whose word it is that Chord ends (main/quit.ts). */
export const endsWith = (begun: () => boolean): void => void (ending = begun);

export function ownWindow(options: BaseWindowConstructorOptions): BaseWindow {
  const window = new BaseWindow(options);
  windowMade(window);
  return window;
}

/** (A turn later: whoever makes it is still at work on it.) */
export function windowMade(window: BaseWindow): void {
  if (ending()) setImmediate(() => void (window.isDestroyed() || window.destroy()));
}
