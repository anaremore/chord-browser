/**
 * #606, route 6: the page menu's "Open link in new tab" (and its background and image kin) on a link a sandboxed frame
 * or a sandboxed page shows. A fresh tab at the address would drop the limits its site set on it, so such a link is
 * opened from where it is, as that frame's own popup (`window.open`), which Chord adopts as a tab keeping them (#605).
 * A fresh tab only for a top frame whose page said, at its document's start, that it isn't sandboxed.
 */
import type { WebContents, WebFrameMain } from 'electron';

/** #68's probe's answer for a page that isn't sandboxed (tabs.ts has the same). */
const CLEAN = "Failed to set the 'domain' property on 'Document': '' is an empty domain.";
/** The world the menu's open runs in, in a top frame: never the page's own (its `window.open` may be replaced there). */
const MENU_WORLD = 4451;
/** How long a menu's open has to reach main's window-open handler, and the script to settle. */
const INTENT_MS = 3000;

/** The last report of each page's top document (#606, SF3): its address, and whether it said it's not sandboxed. */
const reports = new WeakMap<WebContents, { url: string; clean: boolean }>();

/** Hears the page preload's `page:sandbox` reports for this page's top frame (every page: a tab's, Peek's, a popup's). */
export function hearSandboxReports(contents: WebContents): void {
  contents.ipc.on('page:sandbox', (event, raw: unknown) => {
    if (event.senderFrame !== contents.mainFrame || typeof raw !== 'object' || raw === null) return;
    const r = raw as { domain?: unknown; opaque?: unknown; web?: unknown; url?: unknown };
    reports.set(contents, { url: typeof r.url === 'string' ? r.url : '', clean: r.domain === CLEAN && r.web === true && r.opaque === false });
  });
}

const bare = (url: string) => url.split('#')[0] ?? url;

/** Whether this page's top document, at `pageURL`, said it isn't sandboxed. No report, or another document's: no. */
export function topIsClean(contents: WebContents, pageURL: string): boolean {
  const report = reports.get(contents);
  return Boolean(report?.clean && report.url && bare(report.url) === bare(pageURL));
}

interface Intent {
  url: string;
  background: boolean;
  expires: number;
  spent: boolean;
}
/** The menu's open on its way (#606, SF4): one per page, spent by the first popup to its address. */
const intents = new WeakMap<WebContents, Intent>();

const sameUrl = (a: string, b: string) => {
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    return a === b;
  }
};

/**
 * The menu's open, if this popup is it: spent at once (one-shot). It's yours (a right-click and a choice), it keeps the
 * background asked for, and never goes to Peek.
 */
export function takeMenuIntent(contents: WebContents, url: string): { background: boolean } | undefined {
  const intent = intents.get(contents);
  if (!intent || intent.spent || Date.now() > intent.expires || !sameUrl(intent.url, url)) return undefined;
  intent.spent = true;
  intents.delete(contents);
  return { background: intent.background };
}

export type MenuRefusal = 'limited' | 'changed';

/**
 * Opens `url` from `frame` of `contents`, as its own popup (#606, route 6). Nothing opens, and `refused` says why, when
 * the frame is gone or on another document since the menu opened (B3), or its open never came (a frame whose scripts
 * don't run, a page that replaced `window.open`: SF5).
 */
export async function openFromFrame(
  contents: WebContents,
  frame: WebFrameMain | null | undefined,
  frameURL: string,
  url: string,
  background: boolean,
  refused: (why: MenuRefusal) => void,
): Promise<void> {
  if (contents.isDestroyed() || !frame || frame.isDestroyed() || frame.detached || frame.url !== frameURL) return refused('changed');
  const intent: Intent = { url, background, expires: Date.now() + INTENT_MS, spent: false };
  intents.set(contents, intent);
  const code = `void window.open(${JSON.stringify(url)}, '_blank', 'noopener')`;
  // A top frame: in a world of Chord's (SF7), with your gesture. A frame: in its own (Electron has no other for it).
  const run = frame.parent === null && frame === contents.mainFrame ? contents.executeJavaScriptInIsolatedWorld(MENU_WORLD, [{ code }], true) : frame.executeJavaScript(code, true);
  await Promise.race([run.catch(() => undefined), new Promise((done) => setTimeout(done, INTENT_MS))]);
  if (intents.get(contents) === intent) intents.delete(contents);
  if (!intent.spent) refused('limited');
}
