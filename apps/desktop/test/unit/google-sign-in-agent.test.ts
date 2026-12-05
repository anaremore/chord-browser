/**
 * main/google-sign-in-agent.ts: which addresses get the agent that names Chord, and when a page's agent changes. Whether
 * Google lets the account in is a hand check (docs/decisions/S2-google-signin.md): automated browsers are refused by design.
 */
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isGoogleSignIn, watchGoogleSignInAgent, type SignInPage } from '../../src/main/google-sign-in-agent';

const PLAIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';
const NAMED =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chord/0.19.0 Chrome/156.0.8078.75 Electron/45.6.1 Safari/537.36';

describe('isGoogleSignIn', () => {
  it.each([
    ['https://accounts.google.com/', true],
    ['https://accounts.google.com/v3/signin/identifier?flowName=GlifWebSignIn', true],
    ['https://accounts.google.com/ServiceLogin?service=mail', true],
    ['https://accounts.google.com/AccountChooser', true],
    ['https://ACCOUNTS.GOOGLE.COM/signin', true],
    ['https://accounts.google.com:443/signin', true],
    // Not the sign-in pages: Google's others keep the plain agent.
    ['https://www.google.com/', false],
    ['https://mail.google.com/mail/', false],
    ['https://myaccount.google.com/', false],
    ['https://accounts.youtube.com/accounts/SetSID', false],
    ['https://accounts.google.co.uk/', false],
    ['https://www.google.com/a/example.org/acs', false],
    // Look-alikes and other schemes.
    ['http://accounts.google.com/', false],
    ['https://accounts.google.com.example.net/', false],
    ['https://example.net/accounts.google.com', false],
    ['https://example.net/?next=https://accounts.google.com/', false],
    ['https://evil-accounts.google.com.example/', false],
    ['https://accounts.google.com@example.net/', false],
    ['chord://newtab/', false],
    ['about:blank', false],
    ['not a url', false],
  ])('%s → %s', (url, expected) => {
    expect(isGoogleSignIn(url)).toBe(expected);
  });
});

/** A page as Electron has it: its agent, its session's, and the loads it was asked for. */
class Page extends EventEmitter {
  destroyed = false;
  agent = PLAIN;
  session = { getUserAgent: () => PLAIN };
  loads: { url: string; userAgent?: string }[] = [];
  isDestroyed = () => this.destroyed;
  getUserAgent = () => this.agent;
  setUserAgent = vi.fn((agent: string) => void (this.agent = agent));
  loadURL = vi.fn((url: string, options?: { userAgent?: string }) => {
    this.loads.push({ url, ...options });
    if (options?.userAgent) this.agent = options.userAgent;
    return Promise.resolve();
  });
  start(url: string, { isMainFrame = true, isSameDocument = false } = {}) {
    this.emit('did-start-navigation', { url, isMainFrame, isSameDocument });
  }
  redirect(url: string, { isMainFrame = true } = {}): boolean {
    let stopped = false;
    this.emit('will-redirect', { url, isMainFrame, preventDefault: () => (stopped = true) });
    return stopped;
  }
}

function setup() {
  const page = new Page();
  watchGoogleSignInAgent(page as unknown as SignInPage, NAMED);
  return page;
}

beforeEach(() => void vi.useFakeTimers({ toFake: ['setImmediate'] }));
afterEach(() => void vi.useRealTimers());

describe('watchGoogleSignInAgent', () => {
  it('a start into the sign-in page switches the agent then, and starts it again once so its first request agrees', () => {
    const page = setup();
    page.start('https://accounts.google.com/ServiceLogin');
    expect(page.setUserAgent).toHaveBeenCalledWith(NAMED);
    expect(page.loads).toEqual([]);
    vi.runAllTimers();
    expect(page.loads).toEqual([{ url: 'https://accounts.google.com/ServiceLogin', userAgent: NAMED }]);
    // The start-again's own start: already right, nothing more.
    page.start('https://accounts.google.com/ServiceLogin');
    vi.runAllTimers();
    expect(page.loads).toHaveLength(1);
    expect(page.setUserAgent).toHaveBeenCalledTimes(1);
  });

  it('moves within the sign-in pages change nothing', () => {
    const page = setup();
    page.agent = NAMED;
    page.start('https://accounts.google.com/v3/signin/challenge/pwd');
    expect(page.redirect('https://accounts.google.com/CheckCookie')).toBe(false);
    vi.runAllTimers();
    expect(page.setUserAgent).not.toHaveBeenCalled();
    expect(page.loads).toEqual([]);
  });

  it('a start out of the sign-in pages goes back to the session agent, never started again', () => {
    const page = setup();
    page.agent = NAMED;
    page.start('https://mail.google.com/mail/');
    vi.runAllTimers();
    expect(page.setUserAgent).toHaveBeenCalledWith(PLAIN);
    expect(page.agent).toBe(PLAIN);
    expect(page.loads).toEqual([]);
  });

  it('pages elsewhere are left alone', () => {
    const page = setup();
    page.start('https://example.net/');
    expect(page.redirect('https://www.example.net/')).toBe(false);
    page.start('https://www.google.com/search?q=chord');
    vi.runAllTimers();
    expect(page.setUserAgent).not.toHaveBeenCalled();
    expect(page.loads).toEqual([]);
  });

  it('a redirect into the sign-in page is called off and started again with the agent', () => {
    const page = setup();
    page.start('https://mail.google.com/');
    expect(page.redirect('https://accounts.google.com/ServiceLogin?service=mail')).toBe(true);
    expect(page.setUserAgent).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(page.loads).toEqual([{ url: 'https://accounts.google.com/ServiceLogin?service=mail', userAgent: NAMED }]);
    page.start('https://accounts.google.com/ServiceLogin?service=mail');
    vi.runAllTimers();
    expect(page.loads).toHaveLength(1);
  });

  it('a redirect out of the sign-in pages keeps the agent until the next start', () => {
    const page = setup();
    page.agent = NAMED;
    expect(page.redirect('https://accounts.youtube.com/accounts/SetSID')).toBe(false);
    expect(page.redirect('https://mail.google.com/mail/')).toBe(false);
    vi.runAllTimers();
    expect(page.agent).toBe(NAMED);
    page.start('https://example.net/');
    expect(page.agent).toBe(PLAIN);
  });

  it("frames and same-document moves don't count", () => {
    const page = setup();
    page.start('https://accounts.google.com/', { isMainFrame: false });
    expect(page.redirect('https://accounts.google.com/', { isMainFrame: false })).toBe(false);
    page.agent = NAMED;
    page.start('https://example.net/#top', { isSameDocument: true });
    vi.runAllTimers();
    expect(page.setUserAgent).not.toHaveBeenCalled();
    expect(page.loads).toEqual([]);
  });

  it('a start-again is dropped once another start, a commit or the page closing came first', () => {
    const page = setup();
    page.start('https://accounts.google.com/');
    page.start('https://example.net/');
    page.start('https://accounts.google.com/a');
    page.emit('did-navigate');
    page.start('https://example.net/b');
    page.start('https://accounts.google.com/b');
    page.destroyed = true;
    vi.runAllTimers();
    expect(page.loads).toEqual([]);
  });
});
