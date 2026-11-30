/**
 * Display capture only through Chord's picker. Electron asks for `display-capture` both for `getDisplayMedia`, whose
 * request then comes to Chord's picker (screen-share.ts), and for a `getUserMedia` call with a desktop source
 * (`chromeMediaSource: 'desktop'`), which never does. The two can't be told apart when the permission is asked (the
 * same details), and `getDisplayMedia` needs the grant before its request reaches the picker. But Electron calls the
 * display-media handler synchronously inside the grant, for `getDisplayMedia` only. So a grant is checked as it's
 * given: one the picker didn't hear of is a desktop source, and that page's renderer is stopped at once, before its
 * capture opens (its device opens after the grant, asynchronously), so it never gets a track.
 */
import type { WebContents } from 'electron';

let pickerCalls = 0;

/** Chord's display-media handler was called (screen-share.ts, first thing). */
export function pickerAsked(): void {
  pickerCalls++;
}

/** Grants `display-capture` for the picker's request; a grant the picker doesn't hear of stops the page's renderer. */
export function grantThroughPicker(contents: WebContents | null, callback: (granted: boolean) => void): void {
  const before = pickerCalls;
  callback(true);
  if (pickerCalls !== before) return;
  if (contents && !contents.isDestroyed()) contents.forcefullyCrashRenderer();
}
