/**
 * #606, route 6: the page menu's "Open link in new tab" (and its background and image kin) on a link a sandboxed frame
 * or a sandboxed page shows. A fresh tab at the address would drop the limits its site set on it, so such a link is
 * opened from where it is, as that frame's own popup (`window.open`), which Chord adopts as a tab keeping them (#605).
 * A fresh tab only for a top frame whose page said, at its document's start, that it isn't sandboxed.
 */
import { randomUUID } from 'node:crypto';
import type { HandlerDetails, WebContents, WebFrameMain } from 'electron';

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
    // The top frame's own preload only (#923 r1, N1): never a frame below it, nor one that's gone.
    if (!event.senderFrame || event.senderFrame.parent || event.senderFrame !== contents.mainFrame || typeof raw !== 'object' || raw === null) return;
    const r = raw as { domain?: unknown; opaque?: unknown; web?: unknown; url?: unknown };
    reports.set(contents, { url: typeof r.url === 'string' ? r.url : '', clean: r.domain === CLEAN && r.web === true && r.opaque === false });
  });
  // The same document at another address (pushState, replaceState, a fragment): its report moves with it (#613 r1, S1),
  // only when it's the document that reported, at the address it was at (#613 r2, Fable's N2: a blob: or about:blank
  // top that never reports never takes the last document's clean report).
  let at = '';
  contents.on('did-navigate', (_event, url) => void (at = url));
  // A new top document on its way: the last one's report is let go, so it's never taken for the new one's (#626 r1,
  // Opus's N2, Fable's N1). At the start, before the new document can report; one that never comes leaves the page
  // with no report (not clean: fail closed).
  contents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) reports.delete(contents);
  });
  contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
    if (!isMainFrame) return;
    const report = reports.get(contents);
    if (report && bare(report.url) === bare(at || report.url)) reports.set(contents, { ...report, url });
    at = url;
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
  /**
   * Its window.open's features: `noopener` and a nonce of its own (#613 r1, N1; r2), exactly. Only that open is the
   * menu's, never another to the same address. A feature Chromium doesn't know is ignored, never the page's to see (as
   * a window name would be: #613 r2, Fable's N3).
   */
  features: string;
  background: boolean;
  expires: number;
  spent: boolean;
  /** Refused by main as it came (an agent's tab), said so rather than as an open that never came. */
  refusedAs?: MenuRefusal;
}
/** The menu's open on its way (#606, SF4): one per page, spent by the popup it opens. */
const intents = new WeakMap<WebContents, Intent>();

/** Two addresses the same, as URLs (or as strings, if either isn't one). */
export const sameUrl = (a: string, b: string) => {
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    return a === b;
  }
};

/**
 * Whether this popup is the menu's open, without taking it (takeMenuIntent spends it after). The menu's opens are
 * yours: never counted (#621), and never refused by #607's group rule, being `noopener` with their nonce exactly (#652
 * N2; S-e measured: no opener, so no group).
 */
export function isMenuIntent(contents: WebContents, details: Pick<HandlerDetails, 'url' | 'frameName' | 'features'>): boolean {
  return Boolean(matching(contents, details));
}

/**
 * The menu's open, if this popup is it: spent at once (one-shot). It's yours (a right-click and a choice), it keeps the
 * background asked for, and never goes to Peek.
 */
export function takeMenuIntent(contents: WebContents, details: Pick<HandlerDetails, 'url' | 'frameName' | 'features'>): { background: boolean } | undefined {
  const intent = matching(contents, details);
  if (!intent) return undefined;
  intent.spent = true;
  intents.delete(contents);
  return { background: intent.background };
}

/** The menu's open refused as it came (an agent's tab: #613 r1, S4), said as `why`. Whether it was the menu's. */
export function refuseMenuIntent(contents: WebContents, details: Pick<HandlerDetails, 'url' | 'frameName' | 'features'>, why: MenuRefusal): boolean {
  const intent = matching(contents, details);
  if (!intent) return false;
  intent.spent = true;
  intent.refusedAs = why;
  intents.delete(contents);
  return true;
}

/**
 * The menu's intent this popup is, if any: its address and its features exactly as the menu wrote them (the nonce: N1;
 * `noopener`, which a frame that replaced window.open could drop or undo to keep a handle on the tab you chose: N2,
 * and Chromium takes a feature's last value, so `noopener,noopener=0` would: #613 r2), before its time is up.
 */
function matching(contents: WebContents, { url, features }: Pick<HandlerDetails, 'url' | 'frameName' | 'features'>): Intent | undefined {
  const intent = intents.get(contents);
  if (!intent || intent.spent || Date.now() > intent.expires) return undefined;
  if (!sameUrl(intent.url, url) || features !== intent.features) return undefined;
  return intent;
}

/**
 * Why the menu's open didn't happen, each said in its own words: `limited`, the page's frame never opened it (it
 * replaced window.open); `changed`, its frame moved on since the menu opened; `agent`, an agent's tab opens nothing;
 * `address`, not a web address (a data: or blob: image).
 */
export type MenuRefusal = 'limited' | 'changed' | 'agent' | 'address';

/**
 * Opens `url` from `frame` of `contents`, as its own popup (#606, route 6). A frame whose scripts don't run can't open
 * it (Chromium runs nothing there: "Script not run"): `scriptless` makes it a tab with the strictest mark instead,
 * never a fresh page (#613 r1, the planner's call; webmail shows mail in such frames). Otherwise nothing opens, and
 * `refused` says why: not a web address, the frame gone or on another document since the menu opened (B3), main
 * refused it (an agent's tab), or its open never came (a page that replaced `window.open`: SF5).
 */
export async function openFromFrame(
  contents: WebContents,
  frame: WebFrameMain | null | undefined,
  frameURL: string,
  url: string,
  background: boolean,
  refused: (why: MenuRefusal) => void,
  scriptless: (url: string, background: boolean) => void,
): Promise<void> {
  if (!/^https?:/i.test(url)) return refused('address');
  if (contents.isDestroyed() || !frame || frame.isDestroyed() || frame.detached || frame.url !== frameURL) return refused('changed');
  const features = `noopener,chord-menu-${randomUUID()}`;
  const intent: Intent = { url, features, background, expires: Date.now() + INTENT_MS, spent: false };
  intents.set(contents, intent);
  const code = `void window.open(${JSON.stringify(url)}, '_blank', ${JSON.stringify(features)})`;
  // A top frame: in a world of Chord's (SF7), with your gesture. A frame: in its own (Electron has no other for it).
  const top = frame.parent === null && frame === contents.mainFrame;
  const run = top ? contents.executeJavaScriptInIsolatedWorld(MENU_WORLD, [{ code }], true) : frame.executeJavaScript(code, true);
  const ran = await Promise.race([run.then(() => 'ran' as const, () => 'not run' as const), new Promise<'late'>((done) => setTimeout(() => done('late'), INTENT_MS))]);
  if (intents.get(contents) === intent) intents.delete(contents);
  if (intent.refusedAs) return refused(intent.refusedAs);
  if (intent.spent) return;
  // A frame, still there on the same document, that ran nothing: its scripts don't run.
  if (!top && ran === 'not run' && !frame.isDestroyed() && !frame.detached && frame.url === frameURL) return scriptless(url, background);
  refused('limited');
}
