/** What you gave an extension while using it (#732, S24's D and F): in its manifest and out again, what can be given, and what an update keeps. */
import { describe, expect, it } from 'vitest';
import { agreedNow, agreedTo, canGive, givenIn, givenTogether, givenWithout, heldLines, heldUpdate, isNews, isNotGiven, moreThan, NONE, NOT_GIVEN, ownManifest, requiredAccess, asWritten, keepsAny, savedAgreement, stillGiven, toldOf, withGiven, type Given } from '../src/extension-access';

const OWN = {
  manifest_version: 3,
  name: 'Page Helper',
  permissions: ['storage'],
  optional_permissions: ['tabs', 'alarms', 'cookies', 'downloads', 'declarativeNetRequest', 'unlimitedStorage', 'somethingNew', { system: ['storage'] }],
  host_permissions: ['https://have.example/*'],
  optional_host_permissions: ['https://*/*', 'http://a.example/*'],
};
const gives = (sites: string[], permissions: string[] = []): Given => ({ sites, permissions });
const SITE = gives(['https://a.example/*']);
const BOTH = gives(['https://a.example/*'], ['alarms', 'tabs']);

describe('in the manifest', () => {
  it('what you gave it is required, and its own is known from the file', () => {
    const file = withGiven(OWN, BOTH);
    expect(file).toEqual({ ...OWN, permissions: ['storage', 'alarms', 'tabs'], host_permissions: ['https://have.example/*', 'https://a.example/*'], chord_given: { host_permissions: ['https://a.example/*'], permissions: ['alarms', 'tabs'] } });
    expect([ownManifest(file), givenIn(file)]).toEqual([OWN, BOTH]);
  });
  it('nothing given: as it was, and what it lists already isn’t added, nor taken out after', () => {
    for (const given of [NOT_GIVEN, gives(['https://have.example/*'], ['storage'])]) expect(withGiven(OWN, given)).toEqual(OWN);
    expect(ownManifest(OWN)).toEqual(OWN);
    const some = withGiven(OWN, gives(['https://have.example/*', 'https://a.example/*'], ['storage']));
    expect([some['chord_given'], ownManifest(some)]).toEqual([{ host_permissions: ['https://a.example/*'] }, OWN]);
  });
  it('it has no such lists, or other things in them', () => {
    const bare = { manifest_version: 3, permissions: [{ system: ['storage'] }], optional_host_permissions: ['https://*/*'] };
    const file = withGiven(bare, SITE);
    expect(file).toMatchObject({ permissions: bare.permissions, host_permissions: ['https://a.example/*'] });
    // A list it didn't have isn't left there empty, nor one it had taken out (#855 r1, N2).
    expect(ownManifest(file)).toEqual(bare);
    expect(withGiven(ownManifest(file), NOT_GIVEN)).toEqual(bare);
    const empty = { ...bare, host_permissions: [] };
    expect(ownManifest(withGiven(empty, SITE))).toEqual(empty);
  });
  it.each([null, 3, 'x', [], {}, { permissions: 'storage' }, { permissions: { a: 1 } }, { host_permissions: [3, null, {}] },
    // Lists it says it added whole, which aren't empty without what it added: kept (#855 r2).
    { unlisted: ['host_permissions', 'permissions'] }, { unlisted: 'host_permissions' }, { host_permissions: ['https://c.example/*'], unlisted: ['host_permissions', 'permissions'] }])('a package that brought the key itself, %j: never more than the file says', (key) => {
    const own = ownManifest({ ...OWN, chord_given: key });
    expect([own, isNotGiven(givenIn({ chord_given: key })) || Array.isArray((key as { host_permissions?: unknown }).host_permissions)]).toEqual([OWN, true]);
  });
  it('…and one that says what it requires was given: less, in what’s read and in what’s written', () => {
    const forged = { ...OWN, permissions: ['storage', 'cookies'], host_permissions: ['<all_urls>'], chord_given: { permissions: ['cookies'], host_permissions: ['<all_urls>'] } };
    expect(requiredAccess(ownManifest(forged))).toEqual(NONE);
    expect(withGiven(ownManifest(forged), NOT_GIVEN)).toEqual({ ...OWN, host_permissions: [] });
  });
});

describe('what can be given', () => {
  it.each<[string, Given, boolean]>([
    ['a site among the optional ones', SITE, true],
    ['over both, where one gives it only open and the other only secure', gives(['*://a.example/*']), true],
    ['…and where it’s only secure', gives(['*://b.example/*']), false],
    ['with what’s under it', gives(['https://*.b.example/*']), true],
    ['every secure site', gives(['https://*/*']), true],
    ['every site', gives(['*://*/*']), false],
    ['one that isn’t as Chord writes it', gives(['https://a.example/path']), false],
    ['one that can’t be read', gives(['https://good.example@evil.example/*']), false],
    ['this computer’s files', gives(['file:///*']), false],
    ['a permission, one with no line, and one written as an object', gives([], ['tabs', 'alarms', 'system.storage']), true],
    ['one it doesn’t list (D1)', gives([], ['history']), false],
    ['one that does nothing in Chord, with others (C8a)', gives([], ['tabs', 'downloads']), false],
    ['what Chromium never takes as optional, though it’s listed', gives([], ['declarativeNetRequest']), false],
    ['…nor this', gives([], ['unlimitedStorage']), false],
    ['one Chord doesn’t know', gives([], ['somethingNew']), false],
    ['a site named as a permission', gives([], ['https://*/*']), false],
    ['half of it', gives(['https://a.example/*'], ['nativeMessaging']), false],
  ])('%s', (_what, asked, can) => {
    expect(canGive(OWN, asked)).toBe(can);
  });
  it('nothing to a V2 one, nor to one with no optional lists', () => {
    expect([canGive({ ...OWN, manifest_version: 2 }, SITE), canGive({ manifest_version: 3 }, SITE), canGive({ manifest_version: 3, optional_host_permissions: 'https://*/*' }, SITE)]).toEqual([false, false, false]);
  });
  it('more, and less again', () => {
    const all = givenTogether(BOTH, gives(['https://a.example/*', 'https://*.b.example/*', 'https://c.b.example/*'], ['cookies']));
    expect(all).toEqual(gives(['https://*.b.example/*', 'https://a.example/*', 'https://c.b.example/*'], ['alarms', 'cookies', 'tabs']));
    // What's a part of what goes, goes too; what's wider stays.
    expect(givenWithout(all, gives(['https://*.b.example/*'], ['tabs']))).toEqual(gives(['https://a.example/*'], ['alarms', 'cookies']));
    expect(givenWithout(all, gives(['https://c.b.example/*']))).toEqual(gives(['https://*.b.example/*', 'https://a.example/*'], ['alarms', 'cookies', 'tabs']));
    expect([isNotGiven(givenWithout(BOTH, BOTH)), isNotGiven(SITE), isNotGiven(gives([], ['tabs']))]).toEqual([true, false, false]);
  });
});

describe('an update', () => {
  it.each<[string, Record<string, unknown>, Given]>([
    ['lists it as before: kept', {}, BOTH],
    ['lists fewer: what’s left', { optional_permissions: ['tabs'], optional_host_permissions: [] }, gives([], ['tabs'])],
    ['requires some of it: that’s its own now', { permissions: ['storage', 'tabs'], host_permissions: ['https://*.a.example/*'] }, gives([], ['alarms'])],
    // A content script's site isn't a host permission: what you gave stays given until one lists it (#855 r2, B2).
    ['has a script in the site: kept', { content_scripts: [{ matches: ['https://a.example/*'], js: ['c.js'] }] }, BOTH],
    ['…or a V3 site among its permissions, which isn’t one either: kept', { permissions: ['storage', 'https://a.example/*'] }, BOTH],
    ['is an older kind: none', { manifest_version: 2 }, NOT_GIVEN],
  ])('%s', (_what, change, kept) => {
    expect(stillGiven({ ...OWN, ...change }, BOTH)).toEqual(kept);
  });

  it('one whose scripts run in a site you gave it requires that site: taking it back is a no, as for its host permissions (#855 r1, B1)', () => {
    const script = { ...OWN, content_scripts: [{ matches: ['https://a.example/app/*'], js: ['c.js'] }] };
    expect([keepsAny(script, SITE, SITE), keepsAny(OWN, SITE, SITE), keepsAny(script, NOT_GIVEN, gives(['https://b.example/*']))]).toEqual([true, false, false]);
    expect(keepsAny({ ...OWN, host_permissions: ['https://*.a.example/*'] }, SITE, SITE)).toBe(true);
    // Its folder can't be read: only what stays given.
    expect([keepsAny(null, SITE, SITE), keepsAny(null, gives(['https://*/*']), SITE)]).toEqual([false, true]);
  });

  it.each<[string, Record<string, unknown>, Given, Given, boolean]>([
    // What it has by itself and what stays given, together (#855 r3, Fable's N2).
    ['its http: and a wider https: you gave', { ...OWN, host_permissions: ['http://b.example/*'] }, gives(['*://b.example/*', 'https://*/*']), gives(['*://b.example/*']), true],
    ['its http: alone', { ...OWN, host_permissions: ['http://b.example/*'] }, gives(['*://b.example/*']), gives(['*://b.example/*']), false],
    ['a permission it lists', OWN, NOT_GIVEN, gives([], ['storage']), true],
    ['a permission still given', OWN, gives([], ['tabs']), gives([], ['alarms']), false],
    // A V3 site among its permissions gives nothing in Chromium: taken back, it hasn't got it (#855 r3, Opus's N2).
    ['a V3 stray pattern among its permissions', { ...OWN, permissions: ['storage', 'https://a.example/*'] }, SITE, SITE, false],
    ['…which a V2 one has', { ...OWN, manifest_version: 2, permissions: ['storage', 'https://a.example/*'] }, SITE, SITE, true],
  ])('taken back, it keeps some of it: %s', (_what, own, given, less, keeps) => {
    expect(keepsAny(own, given, less)).toBe(keeps);
  });

  it('what’s taken back, as Chord writes it, or nothing for one that isn’t a site (#855 r3, Fable’s S1)', () => {
    expect(asWritten(gives(['https://a.example/', 'https://A.example/*', 'https://a.example/x/*', '<all_urls>'], ['tabs', 'alarms']))).toEqual(
      gives(['*://*/*', 'https://a.example/*'], ['alarms', 'tabs']),
    );
    for (const site of ['a.example', 'https://a.example', 'ftp://a.example/*', 'file:///*']) expect(asWritten(gives([site]))).toBeNull();
  });

  const asks = (...host_permissions: string[]) => requiredAccess({ host_permissions, permissions: ['tabs'] });
  const access = { ...agreedTo(requiredAccess(OWN)), given: BOTH };
  it('that requires what you gave it: nothing new. With one more, that’s what’s new (F2)', () => {
    expect(heldUpdate(access, '2', asks('https://have.example/*', 'https://a.example/*'), null, 5)).toBeNull();
    const more = { ...access, held: heldUpdate(access, '2', asks('https://a.example/*', 'https://b.example/*'), null, 5)! };
    expect(heldLines(more, requiredAccess(OWN)).fresh.map((l) => l.text)).toEqual(['Read and change b.example']);
    expect([isNews(more), toldOf(more).told]).toEqual([true, { ...NONE, sites: ['https://b.example/*'] }]);
    // Told of something, then given it: that isn't kept as told.
    expect(agreedNow({ ...more, told: { ...NONE, sites: ['https://a.example/*'] } }, more.agreed)).toEqual(access);
  });
  it('what’s only covered by a wide one you gave it is new: it can be taken back, and what came in under it couldn’t (Opus’s S1)', () => {
    const wide = { ...agreedTo(requiredAccess(OWN)), given: gives(['*://*/*'], ['tabs']) };
    const next = requiredAccess({ host_permissions: ['https://have.example/*', 'https://bank.example/*'], permissions: ['webNavigation', 'declarativeNetRequestFeedback'], devtools_page: 'd.html' });
    const held = { ...wide, held: heldUpdate(wide, '2', next, null, 5)! };
    expect(heldLines(held, requiredAccess(OWN)).fresh.map((l) => l.text)).toEqual(['Read and change every site you open DevTools on', 'See the address of everything your pages load', 'See every page you open', 'Read and change bank.example']);
    expect([isNews(held), isNews(toldOf(held))]).toEqual([true, false]);
    // A yes to that card is to all of it, and the very things you gave it need none.
    expect(heldUpdate(wide, '2', next, next, 5)).toBeNull();
    expect(heldUpdate(wide, '2', requiredAccess({ host_permissions: ['*://*/*'], permissions: ['tabs'] }), null, 5)).toBeNull();
    expect(heldUpdate(wide, '2', requiredAccess({ host_permissions: ['https://*/*'] }), null, 5)).not.toBeNull();
  });
  it('what you gave it stays as nothing waits any more, and is as it’s said to be once one is in', () => {
    expect([agreedNow(access, NONE), agreedNow(access, NONE, NOT_GIVEN), agreedNow(access, NONE, SITE)]).toEqual([{ ...agreedTo(NONE), given: BOTH }, agreedTo(NONE), { ...agreedTo(NONE), given: SITE }]);
  });
  it('saved and read again: what can’t be read of it wasn’t given', () => {
    expect(savedAgreement(JSON.parse(JSON.stringify(access)))).toEqual(access);
    expect(savedAgreement({ ...access, given: { sites: ['https://a.example/path', '*://*.．/*', 'https://a.example/*'], permissions: 'tabs' } }).given).toEqual(SITE);
    expect(savedAgreement({ ...access, given: { sites: [3, { a: 1 }, null], permissions: ['tabs', 3, null, {}] } }).given).toEqual(gives([], ['tabs']));
    for (const odd of [null, 3, 'x', [], {}, NOT_GIVEN]) expect(savedAgreement({ ...access, given: odd }), JSON.stringify(odd)).not.toHaveProperty('given');
  });
});

it('any lists at all: what the file requires is its own and what you gave it, no more and no less', () => {
  let state = 11;
  const next = (n: number) => (state = (state * 48271) % 2147483647) % n;
  const some = <T>(from: readonly T[]) => from.filter(() => next(2) === 0);
  const SITES = ['https://a.example/*', 'https://*.a.example/*', '*://b.example/*', 'http://b.example/*', 'https://*/*'];
  const NAMES = ['tabs', 'alarms', 'cookies', 'storage'];
  for (let i = 0; i < 5_000; i++) {
    // A list can be left out, or empty: the one Chord adds whole goes again whole (`unlisted`), and an empty one of its own stays.
    const list = <T>(from: readonly T[]) => (next(3) === 0 ? undefined : some(from));
    const own = { manifest_version: 3, permissions: list(NAMES), host_permissions: list(SITES), optional_permissions: some(NAMES), optional_host_permissions: some(SITES) };
    for (const key of ['permissions', 'host_permissions'] as const) if (own[key] === undefined) delete own[key];
    const asked = gives(some(SITES), some(NAMES));
    const given = canGive(own, asked) ? asked : NOT_GIVEN;
    const file = JSON.parse(JSON.stringify(withGiven(own, given))) as Record<string, unknown>;
    expect(ownManifest(file)).toEqual(own);
    expect(new Set((file['permissions'] as string[] | undefined) ?? [])).toEqual(new Set([...(own.permissions ?? []), ...given.permissions]));
    expect(new Set((file['host_permissions'] as string[] | undefined) ?? [])).toEqual(new Set([...(own.host_permissions ?? []), ...given.sites]));
    // Never past what it lists as optional.
    const optional = requiredAccess({ permissions: [...(own.permissions ?? []), ...own.optional_permissions], host_permissions: [...(own.host_permissions ?? []), ...own.optional_host_permissions] });
    expect(moreThan(optional, requiredAccess(file))).toEqual(NONE);
    // Written from its record again, whatever it said before: the same.
    expect(withGiven(ownManifest(withGiven(own, gives(SITES, NAMES))), given)).toEqual(withGiven(own, given));
  }
});
