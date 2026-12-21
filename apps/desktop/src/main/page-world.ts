/**
 * Chord's own scripts in a page's top frame, in a world of Chord's, through Electron's private step under
 * `executeJavaScriptInIsolatedWorld` (45.6). The public call first waits for the page to stop loading, and a page whose
 * frames wait on a question never does (page-dialogs.spec.ts, the crashed tab), nor one with an image that never comes
 * (#636). The upgrade checklist holds it (docs/releasing/patch-runbook.md).
 */
import type { Referrer, WebContents } from 'electron';

/** The world of a page's that Chord lets it go on in, after a question whose frame went (page-dialogs.ts, leave-guard.ts). */
export const DIALOG_WORLD = 4460;
/** The world a floating page's link is followed from (#636): never one a page's own script shares. */
const LINK_WORLD = 4461;

type Runs = { _executeJavaScript?: (world: number, scripts: { code: string }[], gesture: boolean) => Promise<unknown> };

/** `code` in `world` of the page's top frame, at once, loaded or not. */
export function runInWorld(contents: WebContents, world: number, code: string, gesture = false): Promise<unknown> {
  return (contents as unknown as Required<Runs>)._executeJavaScript(world, [{ code }], gesture);
}

/** Referrer policies a link can say (Electron's `Referrer.policy`, the same words as HTML's `referrerpolicy`). */
const POLICIES = new Set(['unsafe-url', 'no-referrer-when-downgrade', 'origin', 'origin-when-cross-origin', 'strict-origin-when-cross-origin', 'same-origin', 'strict-origin']);

/**
 * What the clicked link said of `Referer`, as Electron tells it (`details.referrer`): none at all
 * (`rel=noreferrer`, `referrerpolicy=no-referrer`, the page's own `no-referrer`, a downgrade) is `rel=noreferrer` on
 * Chord's link; any other policy it named is that link's own. `default` (or nothing said) leaves it to the page's
 * policy, as the link did. One Chord doesn't know sends none.
 */
function referrerOf(referrer: Referrer | undefined): { rel?: 'noreferrer'; referrerPolicy?: string } {
  if (!referrer) return {};
  if (referrer.url === '' || referrer.policy === 'no-referrer') return { rel: 'noreferrer' };
  if (referrer.policy === 'default') return {};
  return POLICIES.has(referrer.policy) ? { referrerPolicy: referrer.policy } : { rel: 'noreferrer' };
}

/**
 * A link of the page's own (#636), followed from its top frame as its own click would be: a link of Chord's, nowhere in
 * the page, clicked with your gesture in a world of Chord's (as leave-again.ts follows one), its `target` the page itself
 * and its `rel` and `referrerpolicy` what the clicked link said (`referrer`). The page is its initiator, so the site gets
 * what a click there sends (`Sec-Fetch-Site` of that page's site, the `Referer` that link allowed, and a cross-site
 * address only its `SameSite=Lax` cookies), never what a typed address does (`loadURL`'s `none`, its `Strict` ones too).
 * `http:` and `https:` only. Always in a world of Chord's, where the page's script can't replace what it calls: the public
 * isolated-world call when the private one is missing, never the page's own world. Settles once asked, never rejects: a
 * page that's gone or hangs just doesn't go, and never falls back to `loadURL`.
 */
export function followInPage(contents: WebContents, url: string, referrer?: Referrer): Promise<boolean> {
  if (contents.isDestroyed() || !/^https?:/i.test(url)) return Promise.resolve(false);
  const code = `(() => {
  const link = Document.prototype.createElement.call(document, 'a');
  Object.assign(link, ${JSON.stringify({ href: url, target: '_self', ...referrerOf(referrer) })});
  let cancelled = false;
  const nav = typeof navigation === 'object' && navigation && typeof navigation.addEventListener === 'function' ? navigation : null;
  const check = (e) => { cancelled = Boolean(e && e.defaultPrevented); };
  if (nav) nav.addEventListener('navigate', check, { once: true });
  try {
    HTMLElement.prototype.click.call(link);
  } finally {
    if (nav && typeof nav.removeEventListener === 'function') nav.removeEventListener('navigate', check);
  }
  return !cancelled;
})()`;
  const run = (contents as unknown as Runs)._executeJavaScript;
  let asked: Promise<unknown>;
  try {
    asked = typeof run === 'function' ? run.call(contents, LINK_WORLD, [{ code }], true) : contents.executeJavaScriptInIsolatedWorld(LINK_WORLD, [{ code }], true);
  } catch {
    return Promise.resolve(false);
  }
  return Promise.resolve(asked).then(
    (went) => went !== false,
    () => false,
  );
}

/** Its top's document as it is now (#636): `still()` says whether that's the one there yet. */
export function pinDocument(contents: WebContents): { still(): boolean } {
  if (contents.isDestroyed()) return { still: () => false };
  const doc = documentsOf(contents);
  const at = doc.n;
  const frame = contents.mainFrame;
  const origin = originOf(contents.getURL());
  return {
    still: () =>
      !contents.isDestroyed() &&
      doc.n === at &&
      contents.mainFrame === frame &&
      !String(contents.mainFrame?.url ?? '').startsWith('chrome-error:') &&
      originOf(contents.getURL()) === origin,
  };
}

/** Each page's count of the top documents it has had, from the first time it's asked. */
const documents = new WeakMap<WebContents, { n: number }>();
function documentsOf(contents: WebContents): { n: number } {
  let doc = documents.get(contents);
  if (!doc) {
    const counted = { n: 0 };
    doc = counted;
    documents.set(contents, counted);
    // A new document in its top: another page, its reload, one back from a crash, or an error page. Never a move within the page.
    contents.on('did-navigate', () => counted.n++);
    contents.on('did-fail-load', (_e, code, _desc, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) counted.n++;
    });
  }
  return doc;
}

const originOf = (url: string): string | null => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

/** Whether going to `url` from `from` stays in that document: its own address with only a fragment after it (`#…`). */
export function withinDocument(from: string, url: string): boolean {
  try {
    const [a, b] = [new URL(from), new URL(url)];
    return url.includes('#') && a.origin === b.origin && a.username === b.username && a.password === b.password && a.pathname === b.pathname && a.search === b.search;
  } catch {
    return false;
  }
}
