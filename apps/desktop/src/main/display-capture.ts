/**
 * Display capture only through Chord's picker. Electron asks for `display-capture` both for `getDisplayMedia`, whose
 * request then comes to Chord's picker (screen-share.ts), and for a `getUserMedia` call with a desktop source
 * (`chromeMediaSource: 'desktop'`), which never does. The two can't be told apart when the permission is asked (the
 * same details), and `getDisplayMedia` needs the grant before its request reaches the picker. But Electron calls the
 * display-media handler synchronously inside the grant, for `getDisplayMedia` only. So a grant is checked as it's
 * given: one the picker didn't hear of is a desktop source, and the renderer processes of the frames that asked are
 * stopped at once, before its capture opens (its device opens after the grant, asynchronously), so it never gets a
 * track: the page's, and a frame's of another site (a process of its own, which the page's crash leaves running).
 *
 * Only the asker's: the frames of the tab of the origin that asked. A frame of another site sits in the process that
 * site's own tabs use, so stopping every frame's process would let any page stop another site's tabs by framing it.
 */
import type { WebContents } from 'electron';

let pickerCalls = 0;

/** Chord's display-media handler was called (screen-share.ts, first thing). */
export function pickerAsked(): void {
  pickerCalls++;
}

/** Who asked, as Electron's permission request says: no frame, only its address and origin. */
export interface Asker {
  isMainFrame?: boolean;
  requestingUrl?: string;
  securityOrigin?: string;
}

/** Grants `display-capture` for the picker's request; a grant the picker doesn't hear of stops the asker's renderers. */
export function grantThroughPicker(contents: WebContents | null, callback: (granted: boolean) => void, asker: Asker = {}): void {
  const before = pickerCalls;
  callback(true);
  if (pickerCalls !== before) return;
  if (contents && !contents.isDestroyed()) stopAsker(contents, asker);
}

/** An origin as Chromium and the request write it, with or without the trailing slash. */
const originOf = (s: unknown): string => (typeof s === 'string' ? s.replace(/\/$/, '') : '');

type Frame = { origin: string; url: string; osProcessId: number };

/**
 * The frames that asked: the tab's frames of the asking origin. An opaque one (a sandboxed frame: "null") by its address
 * instead, among the opaque ones: defence in depth, as Chromium refuses a desktop source to an opaque origin before it
 * asks. None found: every frame of the tab, as the last resort (never leaving an asker
 * running), which can stop another site's tabs that share a process with one of its frames. The asking origin's own
 * frames can share a process with that site's other tabs too: the same site, so the asker's own pages.
 */
export function askingFrames(frames: readonly Frame[], asker: Asker): readonly Frame[] {
  const origin = originOf(asker.securityOrigin);
  const opaque = !origin || origin === 'null';
  const matched = opaque
    ? frames.filter((f) => originOf(f.origin) === 'null' && asker.requestingUrl !== undefined && f.url === asker.requestingUrl)
    : frames.filter((f) => originOf(f.origin) === origin);
  return matched.length > 0 ? matched : frames;
}

/**
 * The asking frames' renderer processes killed at once (immediate on every platform: TerminateProcess on Windows),
 * then the page's crash, so the tab is said crashed and reloaded as any. Never Chord's own process.
 */
function stopAsker(contents: WebContents, asker: Asker): void {
  const pids = new Set<number>();
  try {
    const frames: Frame[] = [];
    for (const frame of contents.mainFrame.framesInSubtree) {
      try {
        frames.push({ origin: frame.origin, url: frame.url, osProcessId: frame.osProcessId });
      } catch {
        // A frame gone meanwhile: its process with it.
      }
    }
    for (const frame of askingFrames(frames, asker)) pids.add(frame.osProcessId);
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
