/** What `permissions.request` is called with (#732, S24's checklist, C1, C8a, D1): what a yes would give, what a card says of it, or the error. */
import { describe, expect, it } from 'vitest';
import { accessLines, askedFor, canGive, givenTogether, NOT_GIVEN, NOT_LISTED, ownManifest, TOO_MUCH, withGiven, type Ask, type Given } from '../src/extension-access';

const OWN = {
  manifest_version: 3,
  permissions: ['storage', 'downloads'],
  optional_permissions: ['tabs', 'webNavigation', 'cookies', 'alarms', 'debugger', 'bookmarks', 'somethingNew', 'declarativeNetRequest', 'system.storage'],
  host_permissions: ['https://have.example/*'],
  optional_host_permissions: ['https://*/*', 'http://a.example/*', 'file:///*'],
  content_scripts: [{ matches: ['https://script.example/*'], js: ['c.js'] }],
};
const gives = (sites: string[], permissions: string[] = []): Given => ({ sites, permissions });
const lines = (asked: Ask | { error: string }) => ('error' in asked ? asked.error : accessLines(asked.more, asked.had).map((l) => l.text));
const fresh = (asked: Ask | { error: string }) => ('error' in asked ? asked.error : asked.fresh);

describe('askedFor', () => {
  it.each<[string, unknown, Given, string[]]>([
    ['a site, as Chrome’s own example has it: its path counts for nothing', { origins: ['https://a.example/'] }, gives(['https://a.example/*']), ['Read and change a.example']],
    ['as Chromium writes it', { origins: ['https://BÜCHER.example/x/*', 'https://a.example/*'] }, gives(['https://a.example/*', 'https://xn--bcher-kva.example/*']), ['Read and change a.example and xn--bcher-kva.example']],
    ['over both, where one is open only and one secure', { origins: ['*://a.example/*'] }, gives(['*://a.example/*']), ['Read and change a.example']],
    ['every secure site', { origins: ['https://*/*'] }, gives(['https://*/*']), ['Read and change everything on every site']],
    ['…with one of them: that gives nothing more, and isn’t named', { origins: ['https://a.example/*', 'https://*/*', 'https://*.b.example/*'] }, gives(['https://*/*']), ['Read and change everything on every site']],
    ['two that are the same site: one of them stays', { origins: ['https://a.example/x', 'https://a.example/y/*'] }, gives(['https://a.example/*']), ['Read and change a.example']],
    ['the same site in each way it’s reached', { origins: ['*://a.example/*', 'https://a.example/*', 'http://a.example/*'] }, gives(['*://a.example/*']), ['Read and change a.example']],
    ['one way each', { origins: ['https://a.example/*', 'http://a.example/*'] }, gives(['http://a.example/*', 'https://a.example/*']), ['Read and change a.example']],
    ['a permission twice, with one it has', { permissions: ['tabs', 'storage', 'tabs'] }, gives([], ['tabs']), ['See every page you open']],
    ['what it has, though it does nothing, isn’t asked for', { permissions: ['downloads', 'cookies'] }, gives([], ['cookies']), ['Use your sign-ins']],
    ['what has no line', { permissions: ['alarms'] }, gives([], ['alarms']), []],
    ['a site its script is in already gives nothing more to say', { origins: ['https://script.example/*'] }, gives(['https://script.example/*']), []],
    ['a site it has, and one it hasn’t', { origins: ['https://have.example/mail/*', 'https://b.example/*'] }, gives(['https://b.example/*']), ['Read and change b.example']],
    ['all it has', { permissions: ['storage'], origins: ['https://have.example/*'] }, NOT_GIVEN, []],
    ['nothing', {}, NOT_GIVEN, []],
    ['nothing, as it can come through', { permissions: null, origins: undefined }, NOT_GIVEN, []],
    ['every secure site, and an open one by name: both are said (Fable on #877)', { origins: ['https://*/*', 'http://a.example/*'] }, gives(['http://a.example/*', 'https://*/*']), ['Read and change everything on every site', 'Read and change a.example']],
  ])('%s', (_what, request, gives, says) => {
    const asked = askedFor(OWN, request);
    expect([fresh(asked), lines(asked)]).toEqual([gives, says]);
  });

  it.each<[string, unknown]>([
    ['a site it doesn’t list', { origins: ['http://b.example/*'] }],
    ['…among others', { origins: ['https://a.example/*', 'http://b.example/*'] }],
    ['every site', { origins: ['<all_urls>'] }],
    ['what reads as another site', { origins: ['https://good.example@evil.example/*'] }],
    ['a pattern that can’t be read', { origins: ['https://a.example'] }],
    ['a permission it doesn’t list', { permissions: ['history'] }],
    ['…with one that Chord can’t give', { permissions: ['bookmarks', 'history'] }],
    ['what Chromium never takes as optional, though it’s listed', { permissions: ['declarativeNetRequest'] }],
    ['…nor this, which does nothing either', { permissions: ['debugger'] }],
    ['a site among the permissions', { permissions: ['https://a.example/*'] }],
    ['no lists', { permissions: 'tabs' }],
    ['what isn’t a text', { origins: [{ toString: 'x' }] }],
    ['a list in a list', { origins: [['https://a.example/*']] }],
    // With neither list, it would be an ask for nothing, which is a yes (Fable on #877).
    ['a text', 'tabs'],
    ['a list', ['tabs']],
    ['an empty list', []],
    ['a number', 1],
    ['true', true],
    ['null', null],
    ['nothing at all', undefined],
  ])('%s: Chrome’s error', (_what, request) => {
    expect(askedFor(OWN, request)).toEqual({ error: NOT_LISTED });
  });

  it.each<[string, unknown, string]>([
    ['one that does nothing in Chord, with others', { permissions: ['tabs', 'bookmarks'] }, 'bookmarks'],
    ['one Chord doesn’t know', { permissions: ['somethingNew'], origins: ['https://a.example/*'] }, 'somethingNew'],
    ['this computer’s files', { origins: ['https://a.example/*', 'file:///*'], permissions: ['bookmarks'] }, 'bookmarks, file:///*'],
  ])('%s: none of it, and the error says which', (_what, request, which) => {
    expect(askedFor(OWN, request)).toEqual({ error: `Chord can't give an extension this: ${which}` });
  });

  it('so much at once is refused, and none of it is read (S3 on #877)', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `https://s${i}.example/*`);
    expect((askedFor(OWN, { origins: many(999), permissions: ['tabs'] }) as Ask).fresh.sites).toHaveLength(999);
    expect(askedFor(OWN, { origins: many(999), permissions: ['tabs', 'cookies'] })).toEqual({ error: TOO_MUCH });
    const unread = new Proxy(many(1_001), { get: (list, key) => (key === 'length' ? list.length : expect.unreachable(`read: ${String(key)}`)) });
    expect(askedFor(OWN, { origins: unread })).toEqual({ error: TOO_MUCH });
    const path = (length: number) => ({ origins: [`https://a.example/${'x'.repeat(length - 18)}`] });
    expect([fresh(askedFor(OWN, path(100_000))), askedFor(OWN, path(100_001))]).toEqual([gives(['https://a.example/*']), { error: TOO_MUCH }]);
  });

  it('only what’s new beside what it was given, and what that makes of it', () => {
    const file = withGiven(OWN, gives(['https://a.example/*'], ['tabs']));
    expect(fresh(askedFor(file, { origins: ['https://a.example/*'], permissions: ['tabs'] }))).toEqual(NOT_GIVEN);
    // The same line as `tabs`.
    expect(lines(askedFor(file, { permissions: ['webNavigation'] }))).toEqual([]);
    const http = { ...OWN, host_permissions: ['http://*/*'] };
    expect((askedFor(http, { origins: ['https://*/*'] }) as Ask).more.sites).toEqual(['https://*/*']);
    // A list that was read is a copy: what the page does to its own changes nothing.
    const request = { origins: ['https://b.example/*'] };
    const asked = askedFor(OWN, request);
    request.origins.push('https://*/*');
    expect(fresh(asked)).toEqual(gives(['https://b.example/*']));
  });

  it('any ask at all: what it would give can be given, and then it has it all', () => {
    let state = 7;
    const next = (n: number) => (state = (state * 48271) % 2147483647) % n;
    const some = <T>(from: readonly T[]) => from.filter(() => next(3) === 0);
    const SITES = ['https://a.example/x', 'https://*.a.example/*', '*://a.example/*', 'http://a.example/*', 'https://*:8443/*', 'https://*/*', 'http://b.example/*', 'https://have.example/*'];
    const NAMES = ['tabs', 'webNavigation', 'cookies', 'alarms', 'storage', 'bookmarks', 'history'];
    let could = 0;
    for (let i = 0; i < 5_000; i++) {
      const given = gives(some(['https://*.a.example/*', 'http://a.example/*']), some(['tabs', 'alarms']));
      const file = withGiven(OWN, given);
      const request = { origins: some(SITES), permissions: some(NAMES) };
      const asked = askedFor(file, request);
      if ('error' in asked) continue;
      could++;
      expect(canGive(ownManifest(file), asked.fresh)).toBe(true);
      expect(fresh(askedFor(withGiven(OWN, givenTogether(given, asked.fresh)), request))).toEqual(NOT_GIVEN);
    }
    expect(could).toBeGreaterThan(500);
  });
});
