/**
 * #921 r5: a page an extension's document opened never shows an extension's own document at the top (opened-by.ts). Its
 * navigation and redirects are refused, `chrome.tabs.update` (mayShow) too, and one that commits anyway is made blank.
 */
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { fenceIfOpenedByExtension, hasOpaqueFrame, isExtensionAddress, mayOpenExtensionTop, mayShow, openedByExtension } from '../../src/main/extensions/opened-by';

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
