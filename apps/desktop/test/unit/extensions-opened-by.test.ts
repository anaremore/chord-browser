/**
 * #921 r5: a page an extension's document opened never shows an extension's own document at the top (opened-by.ts). Its
 * navigation and redirects are refused, `chrome.tabs.update` (mayShow) too, and one that commits anyway is made blank.
 */
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { extensionOpenFrom, fenceIfOpenedByExtension, framesReaching, hasOpaqueFrame, isExtensionAddress, mayOpenExtensionTop, mayShow, openedByExtension } from '../../src/main/extensions/opened-by';

const EXT = `chrome-extension://${'a'.repeat(32)}`;

it.each<[string, boolean]>([
  [`${EXT}/page.html`, true],
  [`blob:${EXT}/0f8c`, true],
  [`filesystem:${EXT}/temporary/a.html`, true],
  [`CHROME-EXTENSION://${'a'.repeat(32)}/page.html`, true],
  ['https://example.com/', false],
  ['blob:https://example.com/0f8c', false],
  ['filesystem:https://example.com/temporary/a.html', false],
  ['about:blank', false],
  [`https://example.com/?u=${EXT}/page.html`, false],
  ['', false],
])('%s: an extension’s own document’s address, %s', (url, is) => {
  expect(isExtensionAddress(url)).toBe(is);
});

it.each<[string, () => object, boolean]>([
  ['an extension’s page', () => ({ opener: { origin: EXT } }), true],
  ['a website', () => ({ opener: { origin: 'https://example.com' } }), false],
  ['an opaque origin (a sandboxed page of its)', () => ({ opener: { origin: 'null' } }), false],
  ['none', () => ({ opener: null }), false],
  [
    'one that can’t be told (r6, Fable’s N3: held)',
    () => ({
      get opener() {
        throw new Error('Object has been destroyed');
      },
    }),
    true,
  ],
  [
    'a frame whose origin can’t be read (held)',
    () => ({
      opener: {
        get origin() {
          throw new Error('Render frame was disposed before WebFrameMain could be accessed');
        },
      },
    }),
    true,
  ],
])('opened by %s: %s', (_what, contents, is) => {
  expect(openedByExtension(contents() as never)).toBe(is);
});

/** A page as Electron makes it: its events, and what it was told to load. */
function page(openerOrigin: string | null) {
  const loads: string[] = [];
  const entries = ['https://example.com/', `${EXT}/page.html`, 'https://example.com/b']
  let active = 1
  const contents = Object.assign(new EventEmitter(), {
    opener: openerOrigin === null ? null : { origin: openerOrigin },
    isDestroyed: () => false,
    loadURL: vi.fn(async (url: string) => void loads.push(url)),
    navigationHistory: {
      length: () => entries.length,
      getActiveIndex: () => active,
      getEntryAtIndex: (i: number) => ({ url: entries[i]! }),
      removeEntryAtIndex: (i: number) => {
        entries.splice(i, 1)
        if (i < active) active--
        return true
      },
    },
  });
  fenceIfOpenedByExtension(contents as never);
  /** Whether a navigation of it was refused. */
  const refused = (event: 'will-frame-navigate' | 'will-redirect', url: string, isMainFrame = true) => {
    const preventDefault = vi.fn();
    contents.emit(event, { url, isMainFrame, preventDefault });
    return preventDefault.mock.calls.length > 0;
  };
  /** The blank one commits: at the extension's entry's place, as a load over it does. */
  const blankCommits = () => {
    entries.splice(active, 1, 'about:blank')
    contents.emit('did-navigate', {}, 'about:blank')
  }
  return { contents, loads, refused, entries, blankCommits };
}

describe('a page an extension’s document opened', () => {
  it.each(['will-frame-navigate', 'will-redirect'] as const)('%s at the top to an extension’s document, its blob: and filesystem: ones too: refused', (event) => {
    const { refused } = page(EXT);
    expect([`${EXT}/page.html`, `blob:${EXT}/0f8c`, `filesystem:${EXT}/t/a.html`].map((url) => refused(event, url))).toEqual([true, true, true]);
  });

  it('to a website, and in a frame of it, as ever', () => {
    const { refused } = page(EXT);
    expect([refused('will-frame-navigate', 'https://example.com/'), refused('will-frame-navigate', `${EXT}/frame.html`, false), refused('will-redirect', 'https://example.com/')]).toEqual([false, false, false]);
  });

  it('one that commits anyway (history, any other way): made blank; one in a frame, or a website, isn’t', () => {
    const { contents, loads } = page(EXT);
    contents.emit('did-frame-navigate', {}, 'https://example.com/', 200, 'OK', true);
    contents.emit('did-frame-navigate', {}, `${EXT}/frame.html`, 200, 'OK', false);
    expect(loads).toEqual([]);
    contents.emit('did-frame-navigate', {}, `${EXT}/page.html`, 200, 'OK', true);
    expect(loads).toEqual(['about:blank']);
  });

  it('once the blank one is there, no entry of an extension’s is left in its history: Back never lands there (r6, Opus’s N2)', () => {
    const { contents, entries, blankCommits } = page(EXT);
    entries.push(`blob:${EXT}/0f8c`);
    contents.emit('did-frame-navigate', {}, `${EXT}/page.html`, 200, 'OK', true);
    // Its own did-navigate, as it commits: nothing yet.
    contents.emit('did-navigate', {}, `${EXT}/page.html`);
    expect(entries).toHaveLength(4);
    blankCommits();
    expect(entries).toEqual(['https://example.com/', 'about:blank', 'https://example.com/b']);
  });

  it('chrome.tabs.update to an extension’s document: not loaded (mayShow); a website is', () => {
    const { contents } = page(EXT);
    expect([mayShow(contents, `${EXT}/page.html`), mayShow(contents, `blob:${EXT}/0f8c`), mayShow(contents, 'https://example.com/')]).toEqual([false, false, true]);
  });
});

it.each<[string, string | null]>([
  ['a website', 'https://example.com'],
  ['no page', null],
])('a page %s opened: anything, as ever', (_what, origin) => {
  const { contents, refused, loads } = page(origin);
  contents.emit('did-frame-navigate', {}, `${EXT}/page.html`, 200, 'OK', true);
  expect([refused('will-frame-navigate', `${EXT}/page.html`), refused('will-redirect', `${EXT}/page.html`), loads, mayShow(contents, `${EXT}/page.html`)]).toEqual([false, false, [], true]);
});

describe('sandboxed frames opening windows (#946)', () => {
  it.each<[string, () => object | undefined, boolean]>([
    ['no page', () => undefined, false],
    ['only unsandboxed frames', () => ({ mainFrame: { framesInSubtree: [{ origin: EXT }, { origin: 'https://example.com' }] } }), false],
    ['an opaque frame in its subtree', () => ({ mainFrame: { framesInSubtree: [{ origin: EXT }, { origin: 'null' }] } }), true],
    ['a frame whose origin throws (fail closed)', () => ({ mainFrame: { framesInSubtree: [{ get origin(): string { throw new Error('gone'); } }] } }), true],
    ['a main frame that throws (fail closed)', () => ({ get mainFrame(): never { throw new Error('gone'); } }), true],
  ])('hasOpaqueFrame(%s): %s', (_what, contents, expected) => {
    expect(hasOpaqueFrame(contents() as never)).toBe(expected);
  });

  it.each<[string, () => object, string, boolean]>([
    ['an opaque opener, to an extension page', () => ({ opener: { origin: 'null' } }), `${EXT}/page.html`, true],
    ['no opener (noopener), to an extension page', () => ({ opener: null }), `${EXT}/page.html`, true],
    ['an opaque opener, to a blob: document', () => ({ opener: { origin: 'null' } }), `blob:${EXT}/0f8c`, false],
    ['an opaque opener, to a filesystem: document', () => ({ opener: { origin: 'null' } }), `filesystem:${EXT}/t/a.html`, false],
    ['an unsandboxed extension opener', () => ({ opener: { origin: EXT } }), `${EXT}/page.html`, false],
    ['a website opener', () => ({ opener: { origin: 'https://example.com' } }), `${EXT}/page.html`, false],
    ['an opener whose origin throws', () => ({ opener: { get origin(): string { throw new Error('gone'); } } }), `${EXT}/page.html`, false],
  ])('mayOpenExtensionTop(%s): %s', (_what, contents, url, expected) => {
    expect(mayOpenExtensionTop(contents() as never, url)).toBe(expected);
  });
});

describe('who may open an extension’s page in a window (#954)', () => {
  const session = { extensions: { getExtension: (id: string) => (id === 'a'.repeat(32) ? { manifest: { web_accessible_resources: [{ resources: ['war.html'], matches: ['https://site.example/*'] }] } } : null) } };
  const site = { origin: 'https://site.example', url: 'https://site.example/', parent: null };
  const extTop = { origin: EXT, url: `${EXT}/page.html`, parent: null };
  it.each<[string, object | null, string, string]>([
    ['a website, not web-accessible', site, `${EXT}/echo.html`, 'refuse'],
    ['a website, web-accessible', site, `${EXT}/war.html`, 'own'],
    ['another website, web-accessible to one site only', { origin: 'https://other.example', url: 'https://other.example/', parent: null }, `${EXT}/war.html`, 'refuse'],
    ['its own extension’s page', extTop, `${EXT}/echo.html`, 'own'],
    ['a sandboxed frame of the website (its address’s origin)', { origin: 'null', url: 'https://site.example/s', parent: site }, `${EXT}/war.html`, 'adopt'],
    ['a sandboxed frame of the website, not web-accessible', { origin: 'null', url: 'https://site.example/s', parent: site }, `${EXT}/echo.html`, 'refuse'],
    ['a sandboxed srcdoc frame of the extension’s page (its parent’s origin)', { origin: 'null', url: 'about:srcdoc', parent: extTop }, `${EXT}/echo.html`, 'adopt'],
    ['a sandboxed srcdoc frame of the website', { origin: 'null', url: 'about:srcdoc', parent: site }, `${EXT}/echo.html`, 'refuse'],
    ['a sandboxed blob: frame of the extension’s', { origin: 'null', url: `blob:${EXT}/0f8c`, parent: extTop }, `${EXT}/echo.html`, 'adopt'],
    ['a sandboxed data: frame (no origin to tell)', { origin: 'null', url: 'data:text/html,x', parent: extTop }, `${EXT}/echo.html`, 'refuse'],
    ['a top-level sandboxed about:blank popup (no parent)', { origin: 'null', url: 'about:blank', parent: null }, `${EXT}/war.html`, 'refuse'],
    ['no frame', null, `${EXT}/war.html`, 'refuse'],
    ['a frame whose origin throws', { get origin(): string { throw new Error('gone'); } }, `${EXT}/war.html`, 'refuse'],
  ])('%s', (_what, frame, url, how) => {
    expect(extensionOpenFrom(session as never, url, frame as never)).toBe(how);
  });

  it('framesReaching fails closed on empty or unreadable frame subtrees and resolves sandboxed frames via reachingOrigin', () => {
    expect(framesReaching({ session, mainFrame: { framesInSubtree: [] } } as never, `${EXT}/war.html`)).toBe('none');
    expect(framesReaching({ session, get mainFrame(): never { throw new Error('gone'); } } as never, `${EXT}/war.html`)).toBe('none');
    expect(framesReaching({ session, mainFrame: { framesInSubtree: [site, extTop] } } as never, `${EXT}/war.html`)).toBe('all');
    expect(framesReaching({ session, mainFrame: { framesInSubtree: [site, extTop] } } as never, `${EXT}/echo.html`)).toBe('some');
    // Sandboxed extension subframe (`origin: 'null'`, precursor = EXT): allowed!
    expect(framesReaching({ session, mainFrame: { framesInSubtree: [{ origin: 'null', url: `${EXT}/sbx-opener.html`, parent: extTop }] } } as never, `${EXT}/echo.html`)).toBe('all');
    // Sandboxed disallowed-website subframe (`origin: 'null'`, precursor = https://other.example): not allowed!
    expect(
      framesReaching(
        { session, mainFrame: { framesInSubtree: [{ origin: 'null', url: 'https://other.example/sbx.html', parent: extTop }] } } as never,
        `${EXT}/war.html`,
      ),
    ).toBe('none');
  });

  it('fenceIfOpenedByExtension guards top-frame navigations and 302 redirects into installed extensions against web_accessible_resources (Opus S2 & r3)', () => {
    const c = Object.assign(new EventEmitter(), {
      opener: null,
      session,
      isDestroyed: () => false,
    });
    fenceIfOpenedByExtension(c as never);
    const nav = (url: string, initiator?: object | null, startInitiator: object | null | undefined = initiator) => {
      c.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url, initiator: startInitiator });
      const preventDefault = vi.fn();
      c.emit('will-frame-navigate', { isMainFrame: true, isSameDocument: false, url, initiator, preventDefault });
      return preventDefault.mock.calls.length > 0;
    };
    const redirect = (hops: string[], toUrl: string, startInitiator?: object | null, redirectInitiator: object | null | undefined = startInitiator) => {
      c.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: hops[0]!, initiator: startInitiator });
      for (let i = 1; i < hops.length; i++) {
        c.emit('will-redirect', { isMainFrame: true, isSameDocument: false, url: hops[i]!, initiator: redirectInitiator, preventDefault: vi.fn() });
      }
      const preventDefault = vi.fn();
      c.emit('will-redirect', { isMainFrame: true, isSameDocument: false, url: toUrl, initiator: redirectInitiator, preventDefault });
      return preventDefault.mock.calls.length > 0;
    };
    const otherSite = { origin: 'https://other.example', url: 'https://other.example/', parent: null };
    // Missing initiator on BOTH did-start-navigation and will-frame-navigate (detached cross-site initiating frame with no opener): refused (Opus r3 B1).
    expect([nav(`${EXT}/echo.html`, null), nav(`${EXT}/war.html`, null), nav(`${EXT}/war.html`, undefined)]).toEqual([true, true, true]);
    // Initiating frame present at did-start-navigation (e.g. ExtensionPopup's sandboxed iframe) that detaches on blur before will-frame-navigate:
    // allowed iff recorded `startedBy` is allowed!
    expect(nav(`${EXT}/echo.html`, null, { origin: 'null', url: `${EXT}/sbx-opener.html`, parent: extTop })).toBe(false);
    expect(nav(`${EXT}/war.html`, null, site)).toBe(false);
    expect(nav(`${EXT}/echo.html`, null, site)).toBe(true);
    expect(nav(`${EXT}/war.html`, null, otherSite)).toBe(true);
    // Website direct top-frame navigation (including blob:/filesystem: and malformed chrome-extension:): refused for non-WAR, allowed for WAR.
    expect([nav(`${EXT}/echo.html`, site), nav(`blob:${EXT}/echo.html`, site), nav('chrome-extension://not-an-id/x', site), nav(`${EXT}/war.html`, site), nav(`${EXT}/war.html`, otherSite)]).toEqual([
      true,
      true,
      true,
      false,
      true,
    ]);
    // Extension's own top-frame navigation (including blob:): allowed.
    expect([nav(`${EXT}/echo.html`, extTop), nav(`blob:${EXT}/0f8c`, extTop)]).toEqual([false, false]);
    // Top-level 302 redirect (both renderer-initiated and browser-initiated): refused for non-WAR or disallowed hop, allowed for WAR.
    expect(redirect(['https://site.example/302'], `${EXT}/echo.html`, site)).toBe(true);
    expect(redirect(['https://site.example/302'], `${EXT}/echo.html`, undefined)).toBe(true);
    expect(redirect(['https://other.example/302'], `${EXT}/war.html`, site)).toBe(true);
    expect(redirect(['https://site.example/302'], `${EXT}/war.html`, site)).toBe(false);
    expect(redirect(['https://site.example/302'], `${EXT}/war.html`, undefined)).toBe(false);
    // Multi-hop redirects: every hop and recorded initiator must be allowed (Neon r3 S1).
    expect(redirect(['https://site.example/a', 'https://other.example/b'], `${EXT}/war.html`, site)).toBe(true);
    expect(redirect(['https://other.example/a', 'https://site.example/b'], `${EXT}/war.html`, otherSite)).toBe(true);
    // Initiating frame from disallowed site detaches before will-redirect arrives (`initiator: null`): still refused by recorded `startedBy`!
    expect(redirect(['https://site.example/302'], `${EXT}/war.html`, otherSite, null)).toBe(true);
    // Same-document navigation mid-flight does not clear recorded hops or initiator, while commit (`did-navigate`) clears them.
    c.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: 'https://other.example/302', initiator: otherSite });
    c.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true, url: 'https://site.example/#hash', initiator: site });
    const preventAfterHash = vi.fn();
    c.emit('will-redirect', { isMainFrame: true, isSameDocument: false, url: `${EXT}/war.html`, initiator: null, preventDefault: preventAfterHash });
    expect(preventAfterHash).toHaveBeenCalledTimes(1);
    c.emit('did-navigate');
    const preventOrphanRedirect = vi.fn();
    c.emit('will-redirect', { isMainFrame: true, isSameDocument: false, url: `${EXT}/war.html`, initiator: undefined, preventDefault: preventOrphanRedirect });
    expect(preventOrphanRedirect).toHaveBeenCalledTimes(1);
    // Uninstalled / built-in Chromium extension (e.g. PDF viewer): untouched.
    expect(nav(`chrome-extension://${'b'.repeat(32)}/index.html`, site)).toBe(false);
  });
});
