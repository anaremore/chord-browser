/**
 * main/google-sign-in-agent.ts: which addresses get the agent that names Chord, and when a page's agent changes. What
 * Chromium sends with it is measured in the Linux container (test/e2e/google-sign-in-agent.spec.ts); whether Google lets
 * the account in is a hand check (docs/decisions/S2-google-signin.md): automated browsers are refused by design.
 */
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isGoogleSignIn, watchGoogleSignInAgent, type SignInPage } from '../../src/main/google-sign-in-agent';
import { dropsUnasked, onlyOwnLoads, unaskedLoad } from '../../src/main/own-loads';

const PLAIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';
const NAMED =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chord/0.19.0 Chrome/156.0.8078.75 Electron/45.6.1 Safari/537.36';
const SIGN_IN = 'https://accounts.google.com/v3/signin/identifier?flowName=GlifWebSignIn';
const TEST_ORIGIN = 'http://signin.example:8443';

describe('isGoogleSignIn', () => {
  it.each([
    ['https://accounts.google.com/', true],
    [SIGN_IN, true],
    ['https://accounts.google.com/ServiceLogin?service=mail', true],
    ['https://ACCOUNTS.GOOGLE.COM/signin', true],
    ['https://accounts.google.com:443/signin', true],
    // Not the sign-in pages: Google's others keep the plain agent.
    ['https://www.google.com/', false],
    ['https://myaccount.google.com/', false],
    ['https://accounts.google.co.uk/', false],
    // Look-alikes and other schemes.
    ['http://accounts.google.com/', false],
    ['https://accounts.google.com:8443/', false],
    ['https://accounts.google.com.example.net/', false],
    ['https://example.net/accounts.google.com', false],
    ['https://example.net/?next=https://accounts.google.com/', false],
    ['https://accounts.google.com@example.net/', false],
    ['chord://newtab/', false],
    ['about:blank', false],
    ['not a url', false],
    // The E2E's stand-in counts only when it's given.
    [`${TEST_ORIGIN}/acs`, false],
  ])('%s → %s', (url, expected) => {
    expect(isGoogleSignIn(url)).toBe(expected);
  });

  it('a stand-in origin counts as itself, nothing more', () => {
    expect(isGoogleSignIn(`${TEST_ORIGIN}/acs`, TEST_ORIGIN)).toBe(true);
    expect(isGoogleSignIn('http://signin.example:8444/acs', TEST_ORIGIN)).toBe(false);
    expect(isGoogleSignIn('https://signin.example:8443/acs', TEST_ORIGIN)).toBe(false);
    expect(isGoogleSignIn('https://accounts.google.com/', TEST_ORIGIN)).toBe(true);
    expect(isGoogleSignIn('http://app.example/', '')).toBe(false);
  });
});

/**
 * A page as Electron has it: its agent, its session's, its history, and the loads it was asked for. A call starts its
 * navigation at once, as Electron's do; `setUserAgent` while it loads, other than in a start, reloads it, as Chromium does.
 */
class Page extends EventEmitter {
  destroyed = false;
  loading = false;
  inStart = false;
  agent = PLAIN;
  url = 'https://app.example/';
  entries = [{ url: 'https://app.example/' }];
  at = 0;
  session = { getUserAgent: () => PLAIN, protocol: { isProtocolHandled: () => false } };
  /** Every navigation that started, and what with: whose (a call's or the page's) and the agent its first request had. */
  starts: { url: string; by: 'call' | 'page' | 'reload'; agent: string }[] = [];
  setUserAgent = vi.fn((agent: string) => {
    if (this.loading && !this.inStart) this.begin(this.url, 'reload', undefined);
    this.agent = agent;
  });
  navigationHistory = {
    getActiveIndex: () => this.at,
    getAllEntries: () => this.entries,
    length: () => this.entries.length,
    getEntryAtIndex: (i: number) => this.entries[i]!,
    goBack: (): void => this.begin(this.entries[this.at - 1]!.url, 'call', undefined),
    goForward: (): void => this.begin(this.entries[this.at + 1]!.url, 'call', undefined),
    goToIndex: (i: number): void => {
      if (Number.isInteger(i) && i >= 0 && i < this.entries.length) this.begin(this.entries[i]!.url, 'call', undefined);
    },
    goToOffset: (by: number): void => {
      const i = this.at + by;
      if (Number.isInteger(i) && i >= 0 && i < this.entries.length) this.begin(this.entries[i]!.url, 'call', undefined);
    },
    restore: (opts: { entries: { url: string }[]; index?: number }): Promise<void> => {
      this.entries = [...opts.entries];
      this.at = opts.index ?? opts.entries.length - 1;
      this.begin(this.entries[this.at]!.url, 'call', undefined);
      return Promise.resolve();
    },
  };
  isDestroyed = () => this.destroyed;
  isLoading = () => this.loading;
  getURL = () => this.url;
  getUserAgent = () => this.agent;
  loadURL = (url: string): Promise<void> => {
    this.begin(url, 'call', undefined);
    return Promise.resolve();
  };
  /** A navigation starts: its first request is built with the agent now, then `did-start-navigation`. */
  begin(url: string, by: 'call' | 'page' | 'reload', initiator: string | undefined) {
    this.starts.push({ url, by, agent: this.agent });
    this.loading = true;
    this.inStart = true;
    this.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false, initiator });
    this.inStart = false;
  }
  /** A link, a form or a script on the page. */
  follow(url: string) {
    this.begin(url, 'page', this.url);
  }
  /** The navigation commits at `url` (a redirect's end, maybe) and stops loading. */
  commit(url: string) {
    this.url = url;
    this.entries = [...this.entries.slice(0, this.at + 1), { url }];
    this.at = this.entries.length - 1;
    this.stop();
  }
  /** It stops without a page coming: a download, a 204, a failure, a load refused. */
  stop() {
    this.loading = false;
    this.emit('did-stop-loading');
  }
}

function setup(testOrigin?: string) {
  const page = new Page();
  watchGoogleSignInAgent(page as unknown as SignInPage, NAMED, testOrigin);
  return page;
}

/** Never a reload, never a load of its own: every start is the page's or a call's. */
const noLoadsOfItsOwn = (page: Page) => expect(page.starts.filter((s) => s.by === 'reload')).toEqual([]);

beforeEach(() => void vi.useFakeTimers({ toFake: ['setImmediate'] }));
afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
});

describe('watchGoogleSignInAgent', () => {
  it("Chord's own load of a sign-in page has the agent from its first request, and leaving one has the plain one", () => {
    const page = setup();
    void page.loadURL(SIGN_IN);
    expect(page.starts).toEqual([{ url: SIGN_IN, by: 'call', agent: NAMED }]);
    page.commit(SIGN_IN);
    expect(page.agent).toBe(NAMED);
    void page.loadURL('https://mail.example/');
    expect(page.starts.at(-1)).toEqual({ url: 'https://mail.example/', by: 'call', agent: PLAIN });
    noLoadsOfItsOwn(page);
  });

  it('Back and Forward between a page and the sign-in page: each has its own agent, and Back goes back', () => {
    const page = setup();
    void page.loadURL(SIGN_IN);
    page.commit(SIGN_IN);
    page.navigationHistory.goBack();
    expect(page.starts.at(-1)).toEqual({ url: 'https://app.example/', by: 'call', agent: PLAIN });
    page.url = 'https://app.example/';
    page.at = 0;
    page.stop();
    page.navigationHistory.goForward();
    expect(page.starts.at(-1)).toEqual({ url: SIGN_IN, by: 'call', agent: NAMED });
    expect(page.starts.map((s) => s.url)).toEqual([SIGN_IN, 'https://app.example/', SIGN_IN]);
    noLoadsOfItsOwn(page);
  });

  it("Back over entries that want different agents isn't set ahead: Chromium may pass some, so its start sets it", () => {
    const page = new Page();
    page.entries = [{ url: 'https://app.example/' }, { url: SIGN_IN }, { url: 'https://app.example/next' }, { url: 'https://app.example/last' }];
    page.at = 3;
    page.url = 'https://app.example/last';
    // Chromium passes app.example/next, which went on without your gesture, and lands on the sign-in page.
    page.navigationHistory.goBack = () => page.begin(SIGN_IN, 'call', undefined);
    watchGoogleSignInAgent(page as unknown as SignInPage, NAMED);
    page.navigationHistory.goBack();
    expect(page.starts).toEqual([{ url: SIGN_IN, by: 'call', agent: PLAIN }]);
    expect(page.agent).toBe(NAMED);
    noLoadsOfItsOwn(page);
  });

  it('restoring a tab onto a sign-in entry sets the agent ahead of its first request, and out-of-range history indices change nothing', () => {
    const page = setup();
    void page.navigationHistory.restore({ entries: [{ url: 'https://app.example/' }, { url: SIGN_IN }], index: 1 });
    expect(page.starts).toEqual([{ url: SIGN_IN, by: 'call', agent: NAMED }]);
    page.commit(SIGN_IN);
    page.navigationHistory.goToIndex(-1);
    page.navigationHistory.goToIndex(99);
    page.navigationHistory.goToOffset(-99);
    expect(page.agent).toBe(NAMED);
    noLoadsOfItsOwn(page);
  });

  it("a page's link or form into the sign-in page goes as it was sent, once; the page that comes has the agent", () => {
    const page = setup();
    page.follow('https://accounts.google.com/samlrp/acs');
    vi.runAllTimers();
    // Its first request was built before the start: Chromium's, measured. Not sent again with another.
    expect(page.starts).toEqual([{ url: 'https://accounts.google.com/samlrp/acs', by: 'page', agent: PLAIN }]);
    expect(page.agent).toBe(NAMED);
    page.commit('https://accounts.google.com/samlrp/acs');
    expect(page.agent).toBe(NAMED);
    expect(page.setUserAgent).toHaveBeenCalledTimes(1);
  });

  it('a redirect is never touched: the agent is put right once the page stops, wherever it ended', () => {
    const page = setup();
    // app.example → accounts.google.com → app.example/cb?code=…: a reload here would ask for the code again.
    page.follow('https://app.example/start');
    page.commit('https://app.example/cb?code=one-time');
    expect(page.agent).toBe(PLAIN);
    // app.example → 302 → accounts.google.com.
    page.follow('https://mail.example/');
    page.commit(SIGN_IN);
    expect(page.agent).toBe(NAMED);
    // accounts.google.com → 302 → app.example.
    page.follow('https://accounts.google.com/o/oauth2/approve');
    page.commit('https://app.example/cb?code=two');
    expect(page.agent).toBe(PLAIN);
    expect(page.starts.map((s) => s.url)).toEqual(['https://app.example/start', 'https://mail.example/', 'https://accounts.google.com/o/oauth2/approve']);
    noLoadsOfItsOwn(page);
  });

  it('a 204, a download or a failure out of the sign-in page keeps the agent on the sign-in page that stays', () => {
    const page = setup();
    void page.loadURL(SIGN_IN);
    page.commit(SIGN_IN);
    page.follow('https://app.example/download.bin');
    expect(page.agent).toBe(PLAIN);
    page.stop();
    expect(page.agent).toBe(NAMED);
    noLoadsOfItsOwn(page);
  });

  it("a call made while the page loads isn't set ahead (that would reload it): its start sets it", () => {
    const page = setup();
    page.follow('https://app.example/slow');
    void page.loadURL(SIGN_IN);
    expect(page.starts.at(-1)).toEqual({ url: SIGN_IN, by: 'call', agent: PLAIN });
    expect(page.agent).toBe(NAMED);
    noLoadsOfItsOwn(page);
  });

  it('a call that starts nothing leaves the page with its own agent', () => {
    const page = new Page();
    page.loadURL = vi.fn(() => Promise.resolve());
    watchGoogleSignInAgent(page as unknown as SignInPage, NAMED);
    void page.loadURL(SIGN_IN);
    expect(page.agent).toBe(PLAIN);
  });

  it("frames and same-document moves don't count; pages elsewhere are left alone", () => {
    const page = setup();
    page.emit('did-start-navigation', { url: SIGN_IN, isMainFrame: false, isSameDocument: false });
    page.emit('did-start-navigation', { url: `${SIGN_IN}#x`, isMainFrame: true, isSameDocument: true });
    void page.loadURL('https://www.google.com/search?q=chord');
    page.commit('https://www.google.com/search?q=chord');
    expect(page.setUserAgent).not.toHaveBeenCalled();
  });

  it("the E2E's stand-in origin counts only when it's given", () => {
    const plain = setup();
    void plain.loadURL(`${TEST_ORIGIN}/acs`);
    expect(plain.starts.at(-1)!.agent).toBe(PLAIN);
    const given = setup(TEST_ORIGIN);
    void given.loadURL(`${TEST_ORIGIN}/acs`);
    expect(given.starts.at(-1)!.agent).toBe(NAMED);
  });
});

describe('with own-loads.ts on the page (an agent tab, an extension popup)', () => {
  /** As index.ts has it: the agent's watch from the page's creation, own-loads.ts later, over it. */
  function guarded() {
    const page = setup();
    const told: string[] = [];
    onlyOwnLoads(page as unknown as Electron.WebContents, { told: (what) => told.push(what) });
    return { page, told };
  }

  it("a load into the sign-in page nobody asked for stays refused: it's dropped, nothing loads in its place, and the page keeps its agent", () => {
    const { page, told } = guarded();
    page.begin(SIGN_IN, 'page', undefined);
    expect(unaskedLoad(page)).toBe(true);
    expect(dropsUnasked(page, SIGN_IN)).toBe(true);
    page.stop();
    vi.runAllTimers();
    expect(page.starts).toEqual([{ url: SIGN_IN, by: 'page', agent: PLAIN }]);
    expect(page.agent).toBe(PLAIN);
    expect(told).toEqual(['stayed']);
  });

  it("Chord's own load of the sign-in page is still Chord's, with the agent from its first request", () => {
    const { page, told } = guarded();
    void page.loadURL(SIGN_IN);
    expect(unaskedLoad(page)).toBe(false);
    expect(page.starts).toEqual([{ url: SIGN_IN, by: 'call', agent: NAMED }]);
    expect(told).toEqual([]);
  });
});
