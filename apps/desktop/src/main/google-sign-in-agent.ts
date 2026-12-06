/**
 * Google's sign-in pages get Electron's own user agent, which names Chord and Electron; every other page keeps the plain
 * Chromium one (user-agent.ts). Decision S2, update 2026-12-05 (docs/decisions/S2-google-signin.md).
 *
 * Google's sign-in can refuse a consumer account ("This browser or app may not be secure") from a browser whose user agent
 * is plain Chrome, while one whose user agent says what it is gets in (measured on Electron 45 by freedom-browser#1326).
 * Client hints and brands are left alone, and nothing here claims to be Google Chrome.
 *
 * Per page, not per session: a session's webRequest listener would turn extensions' own off (requests.ts). A page's agent
 * is switched as a main-frame navigation starts, the one moment Chromium takes a new one without reloading the page
 * (WebContentsImpl::SetUserAgentOverride). The page's `navigator.userAgent`, its requests and every redirect hop after
 * that follow it. The starting request itself was built before, so one into a sign-in page is started again, once, with
 * the new agent; a redirect into one is called off and started the same way. Both agree from the page's first request on.
 *
 * Leaving: the next start goes back to the session's agent (that start's own first request still carries the sign-in one).
 * A redirect out keeps the sign-in agent, header and navigator alike, until the page's next start: the sign-in's own hops
 * (setting its cookies on Google's other domains, then the address it continues to) aren't called off and started again.
 */
import type { WebContents } from 'electron';

/**
 * Where Google asks for the account and shows the refusal: the identifier, password and challenge steps, and the
 * addresses Google's services send a signed-out visitor to (ServiceLogin, AccountChooser). Nothing else, on purpose.
 */
const SIGN_IN_HOSTS: ReadonlySet<string> = new Set(['accounts.google.com']);

/** Whether `url` is one of Google's sign-in pages, which get the agent that names Chord. */
export function isGoogleSignIn(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol, hostname } = new URL(url);
  return protocol === 'https:' && SIGN_IN_HOSTS.has(hostname);
}

/** What a page needs of Electron's WebContents here. */
export interface SignInPage {
  on(event: 'did-start-navigation', listener: (details: { url: string; isMainFrame: boolean; isSameDocument: boolean }) => void): unknown;
  on(event: 'will-redirect', listener: (details: { url: string; isMainFrame: boolean; preventDefault(): void }) => void): unknown;
  on(event: 'did-navigate', listener: () => void): unknown;
  isDestroyed(): boolean;
  getUserAgent(): string;
  setUserAgent(userAgent: string): void;
  loadURL(url: string, options?: { userAgent?: string }): Promise<void>;
  readonly session: { getUserAgent(): string };
}

/** Gives `page` the agent `signInAgent` (Electron's default) on Google's sign-in pages, and its session's elsewhere. */
export function watchGoogleSignInAgent(page: SignInPage, signInAgent: string): void {
  /** Starts and commits so far: a start-again is dropped once another has come. */
  let moves = 0;
  const startAgain = (url: string) => {
    const at = moves;
    setImmediate(() => {
      if (page.isDestroyed() || moves !== at) return;
      // Called off by another load: nothing to do.
      page.loadURL(url, { userAgent: signInAgent }).catch(() => undefined);
    });
  };

  page.on('did-start-navigation', ({ url, isMainFrame, isSameDocument }) => {
    if (!isMainFrame || isSameDocument) return;
    moves++;
    const wanted = isGoogleSignIn(url) ? signInAgent : page.session.getUserAgent();
    if (page.getUserAgent() === wanted) return;
    // Now, while the navigation starts: any other time, Chromium reloads the page for it.
    page.setUserAgent(wanted);
    if (wanted === signInAgent) startAgain(url);
  });
  page.on('will-redirect', (details) => {
    if (!details.isMainFrame || !isGoogleSignIn(details.url) || page.getUserAgent() === signInAgent) return;
    details.preventDefault();
    startAgain(details.url);
  });
  page.on('did-navigate', () => void moves++);
}

/** Every page Chord makes, its tabs', windows' and popups' alike. Chord's own pages never go to Google's sign-in. */
export function giveGoogleSignInAgent(app: { on(event: 'web-contents-created', listener: (event: unknown, contents: WebContents) => void): unknown }, signInAgent: string): void {
  app.on('web-contents-created', (_event, contents) => watchGoogleSignInAgent(contents, signInAgent));
}
