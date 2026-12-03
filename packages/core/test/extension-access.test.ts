import { describe, expect, it } from 'vitest';
import { accessLines, accessOf, cleaned, isALot, isNothing, moreThan, parsePattern, requiredAccess, savedAccess, writePattern, type ExtensionAccess } from '../src/extension-access';
import { NAMES } from '../src/extension-permissions';
import listed from '../src/extension-permission-names.json';
import { PATTERNS } from '../../../apps/desktop/test/fixtures/extension-patterns';

const sites = (...patterns: string[]) => accessOf({ patterns, permissions: [] });
const may = (...permissions: string[]) => accessOf({ patterns: [], permissions });
const says = (access: ExtensionAccess, had?: ExtensionAccess) => accessLines(access, had).map((l) => `${l.lot ? '! ' : ''}${l.text}${l.detail ? ` (${l.detail})` : ''}${l.rest.length ? ` +${l.rest.length}` : ''}`);

describe('patterns (C1)', () => {
  it.each(PATTERNS)('%j reads as %j', (text, reads) => {
    const pattern = parsePattern(text);
    expect(pattern === null || pattern === 'file' ? pattern : writePattern(pattern)).toBe(reads);
    // What's written reads as itself.
    if (pattern !== null && pattern !== 'file') expect(parsePattern(writePattern(pattern))).toEqual(pattern);
  });
});

describe('what a manifest asks for', () => {
  it('host permissions, content scripts’ sites and V2’s, as one list; its DevTools page (C6, C6a)', () => {
    const manifest = {
      permissions: ['tabs', 'storage', 'http://old.example/*'],
      host_permissions: ['https://notes.example/*', 'https://notes.example/a/*'],
      content_scripts: [{ matches: ['*://*.mail.example/*'], js: ['a.js'] }, { matches: 'not a list' }, null],
      devtools_page: 'd.html',
    };
    expect(requiredAccess(manifest)).toEqual({ sites: ['*://*.mail.example/*', 'http://old.example/*', 'https://notes.example/*'], unread: [], permissions: ['tabs'], devtools: true });
  });
  it.each([[{}], [{ permissions: 'tabs', host_permissions: { a: 1 }, content_scripts: 3, devtools_page: 1 }], [{ permissions: [1, null] }]])('%j: nothing', (manifest) => {
    expect(isNothing(requiredAccess(manifest))).toBe(true);
  });
  it('one that can’t be read is never dropped, and this computer’s files give nothing (C1a, C1b)', () => {
    expect(requiredAccess({ host_permissions: ['https://good.example@evil.example/*', 'file:///*'], permissions: ['somethingNew'] })).toEqual({ sites: [], unread: ['https://good.example@evil.example/*'], permissions: ['somethingNew'], devtools: false });
  });
  it('what works by itself or not at all isn’t asked about (C8)', () => {
    expect(isNothing(requiredAccess({ permissions: ['storage', 'alarms', 'scripting', 'activeTab', 'debugger', 'downloads', 'bookmarks', 'proxy', 'clipboardRead', 'clipboardWrite'] }))).toBe(true);
  });
  it('names that are every object’s aren’t known ones', () => {
    const access = requiredAccess({ permissions: ['constructor', '__proto__', 'toString'] });
    expect(says(access)).toEqual(['! Use something Chord doesn’t know: “__proto__”', '! Use something Chord doesn’t know: “constructor”', '! Use something Chord doesn’t know: “toString”']);
  });
});

describe('what’s new (F2, F3, F6)', () => {
  it.each<[string, ExtensionAccess, ExtensionAccess, Partial<ExtensionAccess>]>([
    ['the same', sites('https://a.example/*'), sites('https://a.example/*'), {}],
    ['the same site in other words', sites('https://a.example/*'), sites('https://a.example/x/*', 'https://A.example:*/'), {}],
    ['less', sites('*://*.a.example/*'), sites('https://www.a.example/*', 'http://a.example/*', 'https://x.y.a.example:8080/*'), {}],
    ['both schemes, from two', sites('http://a.example/*', 'https://a.example/*'), sites('*://a.example/*'), {}],
    ['its subdomains', sites('https://a.example/*'), sites('https://*.a.example/*'), { sites: ['https://*.a.example/*'] }],
    ['the site above', sites('https://*.www.a.example/*'), sites('https://a.example/*'), { sites: ['https://a.example/*'] }],
    ['one that only ends the same', sites('https://*.a.example/*'), sites('https://nota.example/*'), { sites: ['https://nota.example/*'] }],
    ['over an open connection too', sites('https://a.example/*'), sites('*://a.example/*'), { sites: ['*://a.example/*'] }],
    ['any port', sites('https://a.example:443/*'), sites('https://a.example/*'), { sites: ['https://a.example/*'] }],
    ['every site', sites('https://*.com/*'), sites('https://*/*'), { sites: ['https://*/*'] }],
    ['anything, after every site', sites('<all_urls>'), accessOf({ patterns: ['https://a.example:99/*'], permissions: ['tabs', 'webNavigation', 'declarativeNetRequest'], devtools: true }), {}],
    ['the very same it couldn’t read (C1a)', sites('https://a@b/*'), sites('https://a@b/*'), {}],
    ['another it can’t read', sites('https://a@b/*'), sites('https://a@c/*'), { unread: ['https://a@c/*'] }],
    ['…though it has every site', sites('<all_urls>'), sites('https://a@c/*'), { unread: ['https://a@c/*'] }],
    ['a permission', may('tabs'), may('tabs', 'cookies'), { permissions: ['cookies'] }],
    ['one that says the same', may('tabs'), may('tabs', 'webNavigation'), {}],
    ['one that isn’t known', may(), may('somethingNew'), { permissions: ['somethingNew'] }],
    ['the DevTools page it had', accessOf({ patterns: [], permissions: [], devtools: true }), accessOf({ patterns: ['https://a.example/*'], permissions: [], devtools: true }), { sites: ['https://a.example/*'] }],
    ['a DevTools page', sites('https://a.example/*'), accessOf({ patterns: ['https://a.example/*'], permissions: [], devtools: true }), { devtools: true }],
  ])('%s', (_what, agreed, asked, more) => {
    expect(moreThan(agreed, asked)).toEqual({ sites: [], unread: [], permissions: [], devtools: false, ...more });
  });
  it('an address with numbers has nothing under it', () => {
    expect(moreThan(sites('http://*.0.0.1/*'), sites('http://127.0.0.1/*')).sites).toEqual(['http://127.0.0.1/*']);
  });
});

describe('the words', () => {
  it.each<[string, ExtensionAccess, string[]]>([
    ['nothing', may(), []],
    ['one site', sites('https://notes.example/*'), ['Read and change notes.example']],
    ['and what’s under it', sites('https://*.notes.example/*'), ['Read and change notes.example and its subdomains']],
    ['over both', sites('*://notes.example/*'), ['Read and change notes.example (Also over connections that aren’t secure)']],
    ['only the open one (D13)', sites('http://router.example/*'), ['Read and change router.example (Only over connections that aren’t secure)']],
    ['both, from two', sites('http://a.example/*', 'https://a.example/*'), ['Read and change a.example (Also over connections that aren’t secure)']],
    ['two', sites('https://b.example/*', 'https://a.example/*'), ['Read and change a.example and b.example']],
    ['two that aren’t alike', sites('https://b.example/*', 'http://a.example/*'), ['Read and change a.example (only over connections that aren’t secure) and b.example']],
    ['a port', sites('https://bank.example:443/*'), ['Read and change bank.example:443']],
    ['other letters (C4)', sites('https://аpple.example/*'), ['Read and change xn--pple-43d.example']],
    ['one in another’s', sites('https://*.a.example/*', 'https://www.a.example/*'), ['Read and change a.example and its subdomains']],
    ['every site', sites('<all_urls>'), ['! Read and change everything on every site (Including what you type there)']],
    ['every secure one, and others by name', sites('https://*/*', 'http://a.example/*'), ['! Read and change everything on every site (Including what you type there)']],
    ['a path hides nothing (C2)', sites('*://*/wp-admin/*'), ['! Read and change everything on every site (Including what you type there)']],
    ['every open one', sites('http://*/*'), ['! Read and change everything on every site (Only over connections that aren’t secure)']],
    ['a whole ending (C2)', sites('*://*.com/*', '*://*.co.uk/*', '*://*.github.io/*'), ['! Read and change every site ending in .co.uk', '! Read and change every site ending in .com', '! Read and change every site ending in .github.io']],
    ['sign-ins, with a site (C9)', accessOf({ patterns: ['https://bank.example/*'], permissions: ['cookies', 'scripting'] }), ['! Use your sign-ins (The cookies that keep you signed in to sites)', 'Read and change bank.example']],
    ['what can’t be read', sites('https://good.example@evil.example/*'), ['! Read and change sites Chord can’t name: “https://good.example@evil.example/*”']],
    ['what isn’t known (C7)', may('somethingNew'), ['! Use something Chord doesn’t know: “somethingNew”']],
    ['one line for what says the same', may('tabs', 'webNavigation'), ['See the addresses and titles of your tabs']],
    ['DevTools (C6a)', accessOf({ patterns: [], permissions: [], devtools: true }), ['! Read and change every site you open DevTools on']],
  ])('%s', (_what, access, lines) => {
    expect(says(access)).toEqual(lines);
  });

  it('a long list: three by name in Chord’s order, whatever the manifest’s, and the rest (C3)', () => {
    const many = Array.from({ length: 20 }, (_, i) => `https://site-${String(19 - i).padStart(2, '0')}.example/*`);
    const [line] = accessLines(sites(...many, 'https://*.wide.example/*'));
    expect(line!.text).toBe('Read and change wide.example and its subdomains, site-00.example, site-01.example');
    expect(line!.rest).toHaveLength(18);
  });
  it('what’s a lot is first, and hides in no list', () => {
    const access = accessOf({ patterns: ['https://a.example/*', '*://*.com/*'], permissions: ['declarativeNetRequest', 'notifications', 'nativeMessaging', 'tabs'] });
    expect(says(access)).toEqual(['! Read and change every site ending in .com', '! Work with apps on this computer', 'Block parts of any page', 'Show notifications', 'See the addresses and titles of your tabs', 'Read and change a.example']);
    expect(isALot(access)).toBe(true);
    expect(isALot(may('notifications'))).toBe(false);
  });
  it('the new part makes it every site: said whole (C5)', () => {
    const had = sites('https://*/*');
    for (const now of ['*://*/*', 'http://*/*']) expect(says(moreThan(had, sites(now)), had), now).toEqual(['! Read and change everything on every site (Including what you type there)']);
  });
  it('an extension’s text is one line, with nothing that turns or hides it, and cut (C7, C10)', () => {
    expect(cleaned('Nothing.\n‮Press​ Allow')).toBe('Nothing. Press Allow');
    expect([...cleaned('x'.repeat(200))]).toHaveLength(45);
    expect(says(may(`a‮b${'c'.repeat(80)}`))[0]).toMatch(/^! Use something Chord doesn’t know: “a bc{41}…”$/);
  });
  it('a long name keeps its end, which says whose it is (C4)', () => {
    const [line] = accessLines(sites(`https://${'good.example.'.repeat(8)}evil.example/*`));
    expect(line!.text).toMatch(/^Read and change good\.example\.go….*\.evil\.example$/);
  });
});

describe('saved, and read again', () => {
  it('as it was', () => {
    const access = requiredAccess({ permissions: ['tabs', 'cookies'], host_permissions: ['*://*.a.example/*', 'https://a@b/*'], devtools_page: 'd' });
    expect(savedAccess(JSON.parse(JSON.stringify(access)))).toEqual(access);
  });
  it.each([null, 3, 'x', [], {}, { sites: [], unread: [], permissions: [] }, { sites: 'x', unread: [], permissions: [], devtools: false }, { sites: [1], unread: [], permissions: [], devtools: false }, { sites: ['https://a.example/path'], unread: [], permissions: [], devtools: false }])('%j isn’t one', (value) => {
    expect(savedAccess(value)).toBeNull();
  });
});

describe('the names', () => {
  it('each has a meaning, and nothing else has', () => {
    expect(Object.keys(NAMES).sort()).toEqual(expect.arrayContaining(listed.names));
    // Those that aren't in the list are for apps or Chromium's own parts, kept as nothing.
    expect(Object.keys(NAMES).filter((name) => !listed.names.includes(name) && NAMES[name] !== 'nothing')).toEqual([]);
  });
});
