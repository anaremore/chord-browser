/**
 * Google's sign-in pages get Electron's own user agent, which names Chord and Electron; every other page keeps the plain
 * Chromium one (user-agent.ts). Decision S2 (docs/decisions/S2-google-signin.md, *Sign-in pages name Chord*).
 *
 * Google's sign-in can refuse a consumer account ("This browser or app may not be secure") from a browser whose user agent
 * is plain Chrome, while one whose user agent says what it is gets in (measured on Electron 45 by freedom-browser#1326).
 * Client hints and brands are left alone, and nothing here claims to be Google Chrome.
 *
 * Per page, with `webContents.setUserAgent`. Never a session's webRequest listener, which would turn extensions' own off
 * (requests.ts), and never a load of its own: what a page loads is only ever what Chord, you or the page asked for
 * (own-loads.ts), with its method, body, referrer and opener as they were. What Electron 45 does with a page's agent,
 * measured in the Linux container (test/e2e/google-sign-in-agent.spec.ts):
 * - Set before Chord's own call (loadURL, reload, Back, Forward, restore), the page's first request, every redirect hop
 *   after it, `navigator.userAgent` and the page's own requests all carry it. Only when the page isn't loading (else
 *   Chromium reloads it), and only when wherever the call can land wants the same agent (an out-of-range index or offset
 *   lands nowhere, so nothing is set ahead).
 * - Set as a navigation starts (`did-start-navigation`), Chromium takes it without reloading: the page that comes and its
 *   own requests carry it, but that navigation's first request, and its redirect hops, already have the agent before.
 *   That is a link, a form or a script on the page: Google's sign-in page itself, and each step after it, names Chord.
 * - Set at any other time while a page loads (a redirect, a commit), Chromium reloads the page it's on, bypassing the
 *   cache: the redirect is called off. So a redirect is never touched, and a navigation that ends somewhere else than it
 *   started (a redirect into or out of the sign-in pages, a download, a 204) is put right once the page stops loading.
 */
import type { WebContents } from 'electron';

/**
 * Where Google asks for the account and shows the refusal: the identifier, password and challenge steps, and the
 * addresses Google's services send a signed-out visitor to (ServiceLogin, AccountChooser). Nothing else, on purpose.
 */
const SIGN_IN_ORIGINS: readonly string[] = ['https://accounts.google.com'];

/** Whether `url` is one of Google's sign-in pages, which get the agent that names Chord; `testOrigin` is the E2E's stand-in. */
export function isGoogleSignIn(url: string, testOrigin?: string): boolean {
  if (!URL.canParse(url)) return false;
  const { origin } = new URL(url);
  return SIGN_IN_ORIGINS.includes(origin) || (Boolean(testOrigin) && origin === testOrigin);
}

/** What a page needs of Electron's WebContents here. */
export interface SignInPage {
  on(event: 'did-start-navigation', listener: (details: { url: string; isMainFrame: boolean; isSameDocument: boolean }) => void): unknown;
  on(event: 'did-stop-loading', listener: () => void): unknown;
  isDestroyed(): boolean;
  isLoading(): boolean;
  getURL(): string;
  getUserAgent(): string;
  setUserAgent(userAgent: string): void;
  readonly session: { getUserAgent(): string };
  readonly navigationHistory: { getActiveIndex(): number; getAllEntries(): { url: string }[] };
}

const atIndex = (i: number, urls: string[]): string[] => (Number.isInteger(i) && i >= 0 && i < urls.length ? [urls[i]!] : []);

/**
 * Chord's ways to load, each with where it can go from `at` in `urls`. Back and Forward can pass entries a page added
 * without your gesture (Chromium's history intervention), so they can land on any entry that way.
 */
const CALLS: Record<string, (arg: unknown, urls: string[], at: number) => string[]> = {
  loadURL: (url) => (typeof url === 'string' ? [url] : []),
  reload: (_, urls, at) => atIndex(at, urls),
  reloadIgnoringCache: (_, urls, at) => atIndex(at, urls),
  goBack: (_, urls, at) => urls.slice(0, at),
  goForward: (_, urls, at) => urls.slice(at + 1),
  goToIndex: (index, urls) => atIndex(Number(index), urls),
  goToOffset: (by, urls, at) => atIndex(at + Number(by), urls),
  restore: (arg) => {
    const r = arg as { entries?: readonly { url?: string }[]; index?: number } | null | undefined;
    if (!r || !Array.isArray(r.entries) || r.entries.length === 0) return [];
    const urls = r.entries.map((e) => (typeof e?.url === 'string' ? e.url : ''));
    return atIndex(r.index ?? urls.length - 1, urls);
  },
};

/** Gives `page` the agent `signInAgent` (Electron's default) on Google's sign-in pages, and its session's elsewhere. */
export function watchGoogleSignInAgent(page: SignInPage, signInAgent: string, testOrigin?: string): void {
  const wanted = (url: string) => (isGoogleSignIn(url, testOrigin) ? signInAgent : page.session.getUserAgent());
  const set = (url: string) => {
    const agent = wanted(url);
    if (page.getUserAgent() !== agent) page.setUserAgent(agent);
  };
  /** The page's own agent, once it isn't loading: any other time but a start, Chromium would reload it. */
  const settle = () => {
    if (!page.isDestroyed() && !page.isLoading()) set(page.getURL());
  };

  // Before Chord's own call: its first request and every hop after it carry the agent. Only ever around a call already
  // made, so a load that own-loads.ts refuses stays refused, and no load is made here.
  const history = page.navigationHistory;
  for (const owner of ([page, history] as (object | undefined)[]).filter((o): o is object => Boolean(o))) {
    for (const [name, goes] of Object.entries(CALLS)) {
      const real = (owner as Record<string, unknown>)[name];
      if (typeof real !== 'function') continue;
      const apply = (method: typeof real, self: unknown, args: unknown[]): unknown => {
        const to = page.isDestroyed() || page.isLoading() ? [] : goes(args[0], history.getAllEntries().map((e) => e.url), history.getActiveIndex());
        // Only when wherever it lands wants the same one; otherwise its start sets it.
        const ahead = to.length > 0 && new Set(to.map(wanted)).size === 1;
        if (ahead) set(to[0]!);
        try {
          return Reflect.apply(method, self, args);
        } finally {
          // A call that started nothing (a refused load, no entry to go to) leaves the page as it was.
          if (ahead) settle();
        }
      };
      Object.defineProperty(owner, name, { configurable: true, writable: true, value: new Proxy(real, { apply }) });
    }
  }

  page.on('did-start-navigation', ({ url, isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) set(url);
  });
  page.on('did-stop-loading', settle);
}

/** Every page Chord makes, its tabs', windows' and popups' alike, before anything loads it. Chord's own pages never go to Google's sign-in. */
export function giveGoogleSignInAgent(
  app: { on(event: 'web-contents-created', listener: (event: unknown, contents: WebContents) => void): unknown },
  signInAgent: string,
  testOrigin?: string,
): void {
  app.on('web-contents-created', (_event, contents) => watchGoogleSignInAgent(contents as unknown as SignInPage, signInAgent, testOrigin));
}
