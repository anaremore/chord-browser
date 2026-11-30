/**
 * Display capture only through Chord's picker. Electron asks for `display-capture` both for `getDisplayMedia`, whose
 * request then comes to Chord's picker (screen-share.ts), and for a `getUserMedia` call with a desktop source
 * (`chromeMediaSource: 'desktop'`), which never does. The two can't be told apart when the permission is asked (the
 * same details), and `getDisplayMedia` needs the grant before its request reaches the picker. But Electron calls the
 * display-media handler synchronously inside the grant, for `getDisplayMedia` only. So a grant is checked as it's
 * given: one the picker didn't hear of is a desktop source, and every renderer process of that tab is stopped at once,
 * before its capture opens (its device opens after the grant, asynchronously), so it never gets a track: the page's,
 * and each of its frames' (a frame of another site has a process of its own, which the page's crash leaves running).
 */
import type { WebContents } from 'electron';

let pickerCalls = 0;

/** Chord's display-media handler was called (screen-share.ts, first thing). */
export function pickerAsked(): void {
  pickerCalls++;
}

/** Grants `display-capture` for the picker's request; a grant the picker doesn't hear of stops the tab's renderers. */
export function grantThroughPicker(contents: WebContents | null, callback: (granted: boolean) => void): void {
  const before = pickerCalls;
  callback(true);
  if (pickerCalls !== before) return;
  if (contents && !contents.isDestroyed()) stopTab(contents);
}

/**
 * Every renderer process of the tab's frames killed at once (immediate on every platform: TerminateProcess on
 * Windows), then the page's crash, so the tab is said crashed and reloaded as any. Never Chord's own process.
 */
function stopTab(contents: WebContents): void {
  const pids = new Set<number>();
  try {
    for (const frame of contents.mainFrame.framesInSubtree) {
      try {
        pids.add(frame.osProcessId);
      } catch {
        // A frame gone meanwhile: its process with it.
      }
    }
  } catch {
    // No frames to read: the page's crash below still stops it.
  }
  for (const pid of pids) {
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue;
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Gone already.
    }
  }
  if (!contents.isDestroyed()) contents.forcefullyCrashRenderer();
}
