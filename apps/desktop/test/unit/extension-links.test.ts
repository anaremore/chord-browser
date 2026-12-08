/** What a page in an extension's own window may have opened as a tab (src/main/extensions/links.ts). */
import type { WebContents } from 'electron';
import { describe, expect, it } from 'vitest';
import { isFrameReachable, isWebAccessible, openableFrom } from '../../src/main/extensions/links';

const A = 'a'.repeat(32);
const B = 'b'.repeat(32);
const C = 'c'.repeat(32);
const manifests: Record<string, object> = {
  [A]: {},
  [B]: { manifest_version: 3, web_accessible_resources: [{ resources: ['public.html', '/shared/*'], extension_ids: [A] }, { resources: ['site.html'], matches: ['<all_urls>'] }, { resources: ['dynamic.html'], extension_ids: ['*'], use_dynamic_url: true }] },
  [C]: { manifest_version: 2, web_accessible_resources: ['old.html', 'img/*.png'] },
};
const opened = (origin: string, url: string) =>
  openableFrom({ mainFrame: { origin }, session: { extensions: { getExtension: (id: string) => (manifests[id] ? { manifest: manifests[id] } : null) } } } as unknown as WebContents, url);
const own = `chrome-extension://${A}`;

describe('what may be opened', () => {
  it.each<[string, string, string, string | null]>([
    ['a website, from an extension’s page', own, 'https://a.test/x', 'https://a.test/x'],
    ['a website, from a website', 'https://w.test', 'http://a.test/', 'http://a.test/'],
    ['its own page', own, `${own}/private.html?x#y`, `${own}/private.html?x#y`],
    ['another’s private page', own, `chrome-extension://${B}/private.html`, null],
    ['another’s page it lists for this one', own, `chrome-extension://${B}/public.html?x`, `chrome-extension://${B}/public.html?x`],
    ['and by a pattern', own, `chrome-extension://${B}/shared/deep/x.html`, `chrome-extension://${B}/shared/deep/x.html`],
    ['one it lists for someone else', `chrome-extension://${C}`, `chrome-extension://${B}/public.html`, null],
    ['one it lists for websites only', own, `chrome-extension://${B}/site.html`, null],
    ['one with an address of its own making', own, `chrome-extension://${B}/dynamic.html`, null],
    ['in Manifest V2, one it lists', own, `chrome-extension://${C}/old.html`, `chrome-extension://${C}/old.html`],
    ['in Manifest V2, one it doesn’t', own, `chrome-extension://${C}/new.html`, null],
    ['one that isn’t there', own, `chrome-extension://${'d'.repeat(32)}/public.html`, null],
    ['an extension’s page, from a website in its window', 'https://w.test', `${own}/private.html`, null],
    ['and a listed one', 'https://w.test', `chrome-extension://${B}/site.html`, null],
    ['and one listed for everyone', 'https://w.test', `chrome-extension://${C}/old.html`, null],
    ['one whose name only starts as a listed one’s', own, `chrome-extension://${B}/public.htmlx`, null],
    ['an extension’s page, from its sandboxed page', 'null', `${own}/private.html`, null],
    ['its own name with another’s page', own, `chrome-extension://${A}@${B}/private.html`, null],
    ['a listed place, left again', own, `chrome-extension://${B}/shared/../private.html`, null],
    ['the same, written otherwise', own, `chrome-extension://${B}/shared/%2e%2e/private.html`, null],
    ['and otherwise again', own, `chrome-extension://${B}/shared/..%2Fprivate.html`, null],
    ['a file', own, 'file:///etc/hosts', null],
    ['Chord’s own page', own, 'chord://settings/', null],
    ['a script', own, 'javascript:alert(1)', null],
    ['not an address', own, 'private.html', null],
  ])('%s', (_, origin, url, answer) => {
    expect(opened(origin, url)).toBe(answer);
  });

  it('a page that’s gone opens nothing', () => {
    expect(openableFrom({ get mainFrame(): never { throw new Error('gone'); } } as unknown as WebContents, 'https://a.test/')).toBeNull();
  });

  it.each<[string, string, boolean]>([
    ['*', '/any/page.html', true],
    ['a*', '/a', true],
    ['a*a', '/a', false],
    ['a*a', '/aa', true],
    ['*.html', '/x/y.html', true],
    ['*.html', '/x/y.htm', false],
    ['a/*/b/*/c.html', '/a/1/b/2/c.html', true],
    ['a/*/b/*/c.html', '/a/1/2/c.html', false],
    ['a*bc*cd', '/abcd', false],
    ['a*bc*cd', '/abccd', true],
    ['a**b', '/a/b', true],
    ['*x*', '/axb', true],
    ['*x*', '/ab', false],
  ])('%s and %s: %s', (pattern, pathname, listed) => {
    expect(isWebAccessible([pattern], pathname, A)).toBe(listed);
  });

  it('a pattern of many stars and a very long path: read through once', () => {
    // As a regex, this is tried in every way there is and never ends.
    expect(isWebAccessible([`${'a*'.repeat(30)}b`], `/${'a'.repeat(200_000)}`, A)).toBe(false);
    expect(isWebAccessible([`${'a*'.repeat(30)}b`], `/${'a'.repeat(200_000)}b`, A)).toBe(true);
  });

  it('a list that isn’t one lists nothing', () => {
    for (const list of [undefined, null, 'public.html', {}, [null, 5, {}, { resources: 'public.html', extension_ids: ['*'] }, { resources: [5], extension_ids: ['*'] }]]) expect(isWebAccessible(list, '/public.html', A), JSON.stringify(list)).toBe(false);
    // A dot is a dot.
    expect(isWebAccessible(['a.html'], '/axhtml', A)).toBe(false);
  });
});

describe('what a frame may reach (#947)', () => {
  const D = 'd'.repeat(32);
  const frameManifests: Record<string, object> = {
    ...manifests,
    [D]: {
      manifest_version: 3,
      web_accessible_resources: [
        { resources: ['war.html', 'sub/*'], matches: ['http://127.0.0.1/*', 'https://*.a.test:8443/*'] },
        { resources: ['ext-only.html'], extension_ids: [A] },
        { resources: ['dyn.html'], matches: ['<all_urls>'], use_dynamic_url: true },
      ],
    },
  };
  const session = { extensions: { getExtension: (id: string) => (frameManifests[id] ? { manifest: frameManifests[id] } : null) } };
  const reaches = (url: string, by: string | undefined) => isFrameReachable(session as never, url, by);

  it.each<[string, string, string | undefined, boolean]>([
    ['its own private page, from its own origin', `chrome-extension://${D}/private.html?x#y`, `chrome-extension://${D}`, true],
    ['a listed page, from a matching site with an ephemeral port', `chrome-extension://${D}/war.html?q=1`, 'http://127.0.0.1:41923', true],
    ['a listed wildcard path, from a matching subdomain and port', `chrome-extension://${D}/sub/a/b.html`, 'https://x.a.test:8443', true],
    ['a listed wildcard path, from the bare domain and port', `chrome-extension://${D}/sub/a.html`, 'https://a.test:8443', true],
    ['wrong port on a pattern that names one', `chrome-extension://${D}/sub/a.html`, 'https://a.test:9443', false],
    ['wrong scheme', `chrome-extension://${D}/war.html`, 'https://127.0.0.1:41923', false],
    ['unlisted page, from a matching site', `chrome-extension://${D}/private.html`, 'http://127.0.0.1:41923', false],
    ['listed for another extension only, from a site', `chrome-extension://${D}/ext-only.html`, 'http://127.0.0.1:41923', false],
    ['listed for another extension, from that extension', `chrome-extension://${D}/ext-only.html`, `chrome-extension://${A}`, true],
    ['listed for sites only, from another extension', `chrome-extension://${D}/war.html`, `chrome-extension://${A}`, false],
    ['dynamic URL resource, from a site', `chrome-extension://${D}/dyn.html`, 'http://127.0.0.1:41923', false],
    ['Manifest V2 listed page, from a site', `chrome-extension://${C}/old.html`, 'https://any.test', true],
    ['Manifest V2 unlisted page, from a site', `chrome-extension://${C}/private.html`, 'https://any.test', false],
    ['blob: URL of the extension, from a site', `blob:chrome-extension://${D}/0f8c`, 'http://127.0.0.1:41923', false],
    ['double slash in path, from a site', `chrome-extension://${D}//war.html`, 'http://127.0.0.1:41923', false],
    ['encoded dot in path, from a site', `chrome-extension://${D}/sub/%2e%2e/private.html`, 'http://127.0.0.1:41923', false],
    ['encoded slash in path, from a site', `chrome-extension://${D}/sub%2fwar.html`, 'http://127.0.0.1:41923', false],
    ['opaque initiator', `chrome-extension://${D}/war.html`, 'null', false],
    ['no initiator', `chrome-extension://${D}/war.html`, undefined, false],
  ])('%s: %s', (_what, url, by, expected) => {
    expect(reaches(url, by)).toBe(expected);
  });
});
