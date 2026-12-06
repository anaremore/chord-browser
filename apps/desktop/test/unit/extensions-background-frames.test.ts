/** #923: a Manifest V2 background page never shows an extension's own document in a frame; its sandbox pages still load. */
import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { fenceBackgroundPage, isSandboxPage } from '../../src/main/extensions/background-frames';

const ID = 'a'.repeat(32);
const OTHER = 'b'.repeat(32);
const EXT = `chrome-extension://${ID}`;
const session = (pages?: unknown) =>
  ({ extensions: { getExtension: (id: string) => (id === ID ? { manifest: pages === undefined ? {} : { sandbox: { pages } } } : null) } }) as never;

it.each<[string, unknown, boolean]>([
  [`${EXT}/sandboxed.html`, ['sandboxed.html'], true],
  [`${EXT}/sandboxed.html?x#y`, ['/sandboxed.html'], true],
  [`${EXT}/s/a%20b.html`, ['s/*.html'], true],
  // Its path as Chromium matches it, escaped: a pattern with a space is never this page, which Chromium doesn't sandbox.
  [`${EXT}/x%20y.html`, ['x y.html'], false],
  [`${EXT}/%zz.html`, ['sandboxed.html'], false],
  [`${EXT}/%zz.html`, ['*'], true],
  [`${EXT}/page.html`, ['sandboxed.html'], false],
  [`${EXT}/sandboxed.html.evil`, ['sandboxed.html'], false],
  [`${EXT}/sandboxed.html`, undefined, false],
  [`${EXT}/sandboxed.html`, 'sandboxed.html', false],
  [`chrome-extension://${OTHER}/sandboxed.html`, ['sandboxed.html'], false],
  [`blob:${EXT}/0f8c`, ['*'], false],
  ['https://example.com/sandboxed.html', ['sandboxed.html'], false],
  // Only a plain path: Chromium may serve any other unsandboxed (#923 r3, B1).
  [`${EXT}//a.html`, ['*.html'], false],
  [`${EXT}//a.html`, ['*'], false],
  [`${EXT}///a.sbx.html`, ['*.sbx.html'], false],
  [`${EXT}/s//a.html`, ['s/*'], false],
  [`${EXT}/./a.html`, ['*'], false],
  [`${EXT}/s/../a.html`, ['*'], false],
  [`${EXT}/s/..`, ['*'], false],
  [`${EXT}/s/.`, ['*'], false],
  [`${EXT}/s\\a.html`, ['*'], false],
  [`${EXT}/s%2Fa.html`, ['*'], false],
  [`${EXT}/s%5ca.html`, ['*'], false],
  [`${EXT}/%2e%2e/a.html`, ['*'], false],
  [`${EXT}/a..b.html`, ['*'], true],
  [`${EXT}/.hidden.html`, ['*'], true],
  [`${EXT}/`, ['*'], true],
  [`${EXT}`, ['*'], true],
  // A dot in the pattern is a dot (S2).
  [`${EXT}/sandboxedXhtml`, ['sandboxed.html'], false],
  // Letter case as written (N1: Chromium's may be looser; this fails closed).
  [`${EXT}/Sandboxed.html`, ['sandboxed.html'], false],
  [`chrome-extension://${ID.toUpperCase()}/sandboxed.html`, ['sandboxed.html'], true],
  // The ID whole: not read as the root's path (r4, N5).
  [`${EXT}./sandboxed.html`, ['sandboxed.html'], false],
  [`${EXT}./`, ['*'], false],
  [`${EXT}x/sandboxed.html`, ['sandboxed.html'], false],
  [`${EXT}b/sandboxed.html`, ['sandboxed.html'], false],
  // Its root, with a query or a hash (r5 Fable, N3).
  [`${EXT}?x`, ['*'], true],
  [`${EXT}#x`, ['*'], true],
  [`${EXT}?x`, ['sandboxed.html'], false],
  [`${EXT}#sandboxed.html`, ['sandboxed.html'], false],
])('%s with sandbox pages %j: a sandbox page, %s', (url, pages, is) => {
  expect(isSandboxPage(url, session(pages))).toBe(is);
});

it('a session that can’t say which extension it is: not a sandbox page (S2)', () => {
  const throwing = { extensions: { getExtension: () => { throw new Error('gone'); } } } as never;
  expect(isSandboxPage(`${EXT}/sandboxed.html`, throwing)).toBe(false);
});

/** A page as Electron makes it, of a type; whether each navigation of a frame in it was refused. */
function page(type: string, pages: unknown = ['sandboxed.html']) {
  const contents = Object.assign(new EventEmitter(), { getType: () => type, session: session(pages) });
  fenceBackgroundPage(contents as never);
  return (event: 'will-frame-navigate' | 'will-redirect', url: unknown, isMainFrame = false) => {
    const preventDefault = vi.fn();
    contents.emit(event, { url, isMainFrame, preventDefault });
    return preventDefault.mock.calls.length > 0;
  };
}

it.each(['will-frame-navigate', 'will-redirect'] as const)('a background page, %s: a frame of an extension’s own document refused; its sandbox page, a website and its own top, not', (event) => {
  const refused = page('backgroundPage');
  expect(
    [`${EXT}/page.html`, `blob:${EXT}/0f8c`, `filesystem:${EXT}/t/a.html`, `chrome-extension://${OTHER}/page.html`, `${EXT}/sandboxed.html`, 'https://example.com/', 'about:blank'].map((url) => refused(event, url)),
  ).toEqual([true, true, true, true, false, false, false]);
  expect(refused(event, `${EXT}/_generated_background_page.html`, true)).toBe(false);
});

it.each(['will-frame-navigate', 'will-redirect'] as const)('a background page, %s: a page named with a space, or a malformed escape, refused; one that can’t be told, refused; nothing thrown', (event) => {
  const refused = page('backgroundPage', ['x y.html']);
  const unreadable = {
    toString() {
      throw new Error('unreadable');
    },
  };
  expect([`${EXT}/x%20y.html`, `${EXT}/%zz.html`, unreadable].map((url) => refused(event, url))).toEqual([true, true, true]);
});

it.each(['window', 'browserView', 'webview', 'remote'])('a %s page: as ever', (type) => {
  expect(page(type)('will-frame-navigate', `${EXT}/page.html`)).toBe(false);
});

it('one whose type can’t be read: as ever (nothing to hold)', () => {
  const contents = Object.assign(new EventEmitter(), {
    getType: () => {
      throw new Error('Object has been destroyed');
    },
  });
  fenceBackgroundPage(contents as never);
  expect(contents.listenerCount('will-frame-navigate')).toBe(0);
});
