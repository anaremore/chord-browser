import { describe, expect, it, vi } from 'vitest';
import { accessLines, accessOf, agreedNow, agreementsChecked, agreedTo, cleaned, extensionName, heldLines, heldUpdate, isALot, isNews, isNothing, moreThan, parsePattern, requiredAccess, savedAccess, savedAgreement, scriptsMatch, together, toldOf, writePattern, type ExtensionAccess, type ExtensionAgreement, type SitePattern } from '../src/extension-access';
import { NAMES } from '../src/extension-permissions';
import { hasOthersUnder } from '../src/public-suffix';
import listed from '../src/extension-permission-names.json';
import { PATTERNS } from '../../../apps/desktop/test/fixtures/extension-patterns';

const sites = (...patterns: string[]) => accessOf({ patterns, permissions: [] });
const may = (...permissions: string[]) => accessOf({ patterns: [], permissions });
const says = (access: ExtensionAccess, had?: ExtensionAccess) => accessLines(access, had).map((l) => `${l.lot ? '! ' : ''}${l.text}${l.theirs === null ? '' : `: “${l.theirs}”`}${l.detail ? ` (${l.detail})` : ''}${l.rest.length ? ` +${l.rest.length}` : ''}`);

describe('patterns (C1)', () => {
  it.each(PATTERNS)('%j reads as %j', (text, reads) => {
    const pattern = parsePattern(text);
    expect(pattern === null || pattern === 'file' ? pattern : writePattern(pattern)).toBe(reads);
    // What's written reads as itself.
    if (pattern !== null && pattern !== 'file') expect(parsePattern(writePattern(pattern))).toEqual(pattern);
  });
  it('any at all: read back as it was written, or one it can’t read, and never nothing', () => {
    const PARTS = ['a', 'good', 'example', 'com', 'xn--', 'ü', 'ß', '.', '.', '.', '。', '．', '*', '*.', '＊', '-', '_', ':', '8', '0', '80', '[', ']', '::1', '@', '%2e', '#', '?', ',', '!', ' ', '`', '\u00ad', '\u200d', '\u202e', '\u3164'];
    let state = 7;
    const next = (n: number) => (state = (state * 48271) % 2147483647) % n;
    for (let i = 0; i < 500; i++) {
      const text = `${['https', 'http', '*'][next(3)]}://${Array.from({ length: 1 + next(6) }, () => PARTS[next(PARTS.length)]).join('')}/*`;
      const asked = sites(text);
      expect(asked.sites.length + asked.unread.length, text).toBe(1);
      expect(isNothing(moreThan(may(), asked)), text).toBe(false);
      expect(accessLines(asked), text).toHaveLength(1);
      expect(savedAccess(asked), text).toEqual(asked);
    }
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
  it.each<[unknown[], Partial<ExtensionAccess>]>([
    // Each is what Chromium makes of it, or it won't load with it (measured).
    [[{ '<all_urls>': [] }], { sites: ['*://*/*'] }],
    [[{ 'http://localhost/*': 1 }], { sites: ['http://localhost/*'] }],
    [[{ '*://*/*': ['x'] }], { sites: ['*://*/*'] }],
    [[{ '<all_urls>': ['x'] }], { sites: ['*://*/*'] }],
    [[{ system: ['storage'] }], { permissions: ['system.storage'] }],
    // The name itself too, where it's one.
    [[{ cookies: ['new'] }], { permissions: ['cookies', 'cookies.new'] }],
    [[{ system: ['cpu', 'storage', 'new'] }], { permissions: ['system.new', 'system.storage'] }],
    [[{ cookies: { a: 1 } }], { permissions: ['cookies'] }],
    [[{ tabs: 1, cookies: 1 }, 1, null, ['tabs'], {}], { permissions: ['1', '["tabs"]', 'null', '{"tabs":1,"cookies":1}', '{}'] }],
  ])('a permission that isn’t a text is read as Chromium does, or isn’t known: %j (C7)', (permissions, asks) => {
    expect(requiredAccess({ permissions })).toEqual({ sites: [], unread: [], permissions: [], devtools: false, ...asks });
  });
  it('a site that isn’t a text can’t be read', () => {
    expect(requiredAccess({ host_permissions: [{ '<all_urls>': [] }], content_scripts: [{ matches: [1] }] }).unread).toEqual(['1', '{"<all_urls>":[]}']);
  });
  it.each([[{}], [{ permissions: 'tabs', host_permissions: { a: 1 }, content_scripts: 3, devtools_page: 1 }]])('%j: nothing', (manifest) => {
    expect(isNothing(requiredAccess(manifest))).toBe(true);
  });
  it('one that can’t be read is never dropped, and this computer’s files give nothing (C1a, C1b)', () => {
    expect(requiredAccess({ host_permissions: ['https://good.example@evil.example/*', 'file:///*'], permissions: ['somethingNew'] })).toEqual({ sites: [], unread: ['https://good.example@evil.example/*'], permissions: ['somethingNew'], devtools: false });
  });
  it('what works by itself or not at all isn’t asked about (C8)', () => {
    expect(isNothing(requiredAccess({ permissions: ['storage', 'alarms', 'scripting', 'activeTab', 'debugger', 'downloads', 'bookmarks', 'proxy', 'clipboardRead', 'clipboardWrite'] }))).toBe(true);
  });
  it('a Chrome app isn’t an extension that can be read', () => {
    expect(says(requiredAccess({ app: { launch: {} } }))).toEqual(['! Use something Chord doesn’t know: “app”']);
  });
  it('with no name, or one that shows as nothing: the line alone', () => {
    for (const name of ['', '\u3164']) expect(says(accessOf({ patterns: [name], permissions: [name] }))).toEqual(['! Read and change sites Chord can’t name', '! Use something Chord doesn’t know']);
  });
  it('names that are every object’s aren’t known ones', () => {
    const access = requiredAccess({ permissions: ['constructor', '__proto__', 'toString'] });
    expect(says(access)).toEqual(['! Use something Chord doesn’t know: “__proto__”', '! Use something Chord doesn’t know: “constructor”', '! Use something Chord doesn’t know: “toString”']);
  });
});

it('nothing is none of it: one of each is something, and so is any one', () => {
  const some = { sites: ['https://a.example/*'], unread: ['https://a@b/*'], permissions: ['cookies'], devtools: true };
  const parts = Object.keys(some) as (keyof ExtensionAccess)[];
  for (let has = 0; has < 16; has++) expect(isNothing({ ...may(), ...Object.fromEntries(parts.filter((_, i) => has & (1 << i)).map((k) => [k, some[k]])) }), String(has)).toBe(has === 0);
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
    ['…that every site doesn’t give', sites('<all_urls>'), may('cookies', 'nativeMessaging', 'management'), { permissions: ['cookies', 'management', 'nativeMessaging'] }],
    ['what every site gives, with every secure one only', sites('https://*/*'), accessOf({ patterns: [], permissions: ['tabs'], devtools: true }), { permissions: ['tabs'], devtools: true }],
    ['what every site gives, with every open one only', sites('http://*/*'), accessOf({ patterns: [], permissions: ['tabs'], devtools: true }), { permissions: ['tabs'], devtools: true }],
    ['what every site gives, with every one from two', sites('http://*/*', 'https://*/*'), accessOf({ patterns: [], permissions: ['tabs'], devtools: true }), {}],
    ['one that isn’t known, as before', may('somethingNew'), may('somethingNew'), {}],
    ['one that says the same', may('tabs'), may('tabs', 'webNavigation'), {}],
    ['one whose line is another, though you’d see the pages already', may('tabs'), may('tabs', 'declarativeNetRequestFeedback'), { permissions: ['declarativeNetRequestFeedback'] }],
    ['one more that can’t be read', sites('https://a@b/*'), sites('https://a@b/*', 'https://a@c/*'), { unread: ['https://a@c/*'] }],
    ['only a DevTools page', may(), accessOf({ patterns: [], permissions: [], devtools: true }), { devtools: true }],
    ['one that isn’t known', may(), may('somethingNew'), { permissions: ['somethingNew'] }],
    ['the DevTools page it had', accessOf({ patterns: [], permissions: [], devtools: true }), accessOf({ patterns: ['https://a.example/*'], permissions: [], devtools: true }), { sites: ['https://a.example/*'] }],
    ['a DevTools page', sites('https://a.example/*'), accessOf({ patterns: ['https://a.example/*'], permissions: [], devtools: true }), { devtools: true }],
  ])('%s', (_what, agreed, asked, more) => {
    expect(moreThan(agreed, asked)).toEqual({ sites: [], unread: [], permissions: [], devtools: false, ...more });
  });
  it('any lists at all: the same as looking at each against each', () => {
    const covers = (a: SitePattern, b: SitePattern) =>
      (a.scheme === '*' || a.scheme === b.scheme) && (a.port === '*' || a.port === b.port) && (a.host === '' || (a.subdomains ? a.host === b.host || b.host.endsWith(`.${a.host}`) : !b.subdomains && a.host === b.host));
    let state = 11;
    const next = (n: number) => (state = (state * 48271) % 2147483647) % n;
    const of = <T>(from: readonly T[]) => from[next(from.length)]!;
    const some = () => Array.from({ length: 1 + next(5) }, () => `${of(['*', 'http', 'https'])}://${of(['*', 'a.example', '*.a.example', 'x.a.example', '*.x.a.example', 'nota.example', '*.example', '127.0.0.1', '*.0.0.1', '[::1]'])}${of(['', '', ':80', ':81'])}/*`);
    const read = (texts: string[]) => texts.map((text) => parsePattern(text) as SitePattern);
    const counts = { covered: 0, named: 0 };
    for (let i = 0; i < 5_000; i++) {
      const [had, asked] = [sites(...some()), sites(...some())];
      const left = asked.sites.filter((text) => {
        const [p] = read([text]);
        return !(p!.scheme === '*' ? (['http', 'https'] as const) : [p!.scheme]).every((scheme) => read(had.sites).some((a) => covers(a, { ...p!, scheme })));
      });
      expect(moreThan(had, asked).sites, `${had.sites.join(' ')} | ${asked.sites.join(' ')}`).toEqual(left);
      counts.covered += asked.sites.length - left.length;
      // Named: those that no other one has in it.
      const all = read(asked.sites);
      if (all.some((p) => p.host === '')) continue;
      const said = new Set(all.filter((p) => !all.some((other) => other !== p && covers(other, p))).map((p) => writePattern({ ...p, scheme: '*' })));
      const names = (text: string) => text.replace('Read and change ', '').replaceAll(' and its subdomains', '').split(/, | and /).length;
      expect(accessLines(asked).reduce((sum, line) => sum + line.rest.length + (line.lot ? 1 : names(line.text)), 0), asked.sites.join(' ')).toBe(said.size);
      counts.named++;
    }
    expect([counts.covered > 1_000, counts.named > 1_000]).toEqual([true, true]);
  });
  it('a host longer than any there can be can’t be read, however it’s written (S3 on #877)', () => {
    const host = (length: number) => `${'a.'.repeat(120)}${'b'.repeat(length - 240)}`;
    expect([sites(`https://${host(253)}/*`).sites.length, sites(`https://${host(254)}/*`).unread.length, sites(`https://${'ü'.repeat(250)}/*`).unread.length]).toEqual([1, 1, 1]);
    const read = vi.fn();
    const { URL: real } = globalThis as unknown as { URL: new (url: string) => object };
    vi.stubGlobal('URL', class extends real {
      constructor(url: string) {
        super(url);
        read(url.length);
      }
    });
    sites(`https://${'a'.repeat(1_000_000)}/*`);
    vi.unstubAllGlobals();
    expect(read).not.toHaveBeenCalled();
  });
  it('one that isn’t as Chord writes it is never passed over', () => {
    for (const site of ['*://*.．/*', 'file:///*']) expect(() => moreThan(may(), { ...may(), sites: [site] }), site).toThrow('Not a site');
  });
  it('an address with numbers has nothing under it', () => {
    expect(moreThan(sites('http://*.0.0.1/*'), sites('http://127.0.0.1/*')).sites).toEqual(['http://127.0.0.1/*']);
  });
});

/** These read tldts's own tree of suffixes, which isn't part of what it promises: an update of it that changes the tree has to fail here. */
describe('others’ names under a host (C2)', () => {
  it.each(['com', 'uk', 'co.uk', 'github.io', 'amazonaws.com', 'compute.amazonaws.com', 'x.compute.amazonaws.com', 'windows.net', 'kawasaki.jp', 'blogspot.com', 'localhost'].map((h) => [h]))('%s', (host) => expect(hasOthersUnder(host)).toBe(true));
  it.each(['notes.com', 'aaa.com', 'zzz.com', 'zzz.uk', 'www.amazonaws.com', 'a.b.windows.net', 'city.kawasaki.jp', 'notes.github.io', 'notes.co.uk', 'zzz.co', 'zzz.pl', 'zzz.zzz.zzz', 'a.example'].map((h) => [h]))('none under %s', (host) => expect(hasOthersUnder(host)).toBe(false));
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
    ['an address has nothing under it', sites('http://*.127.0.0.1/*'), ['Read and change 127.0.0.1 (Only over connections that aren’t secure)']],
    ['other letters (C4)', sites('https://аpple.example/*'), ['Read and change xn--pple-43d.example']],
    ['one in another’s', sites('https://*.a.example/*', 'https://www.a.example/*'), ['Read and change a.example and its subdomains']],
    ['every site on one port, and another by name', sites('https://*:8443/*', 'https://bank.example/*', 'https://a.example:8443/*'), ['! Read and change every site on port 8443', 'Read and change bank.example']],
    ['every open one on one port', sites('http://*:3000/*'), ['! Read and change every site on port 3000 (Only over connections that aren’t secure)']],
    ['every site, and on one port', sites('http://*/*', 'https://*:8443/*'), ['! Read and change everything on every site (Only over connections that aren’t secure)', '! Read and change every site on port 8443']],
    ['an ending, on two ports', sites('https://*.com:8443/*', '*://*.com:81/*'), ['! Read and change every site ending in .com, on port 81 (Also over connections that aren’t secure)', '! Read and change every site ending in .com, on port 8443']],
    ['every site, and on one port of it', sites('<all_urls>', 'https://*:8443/*'), ['! Read and change everything on every site (Including what you type there)']],
    ['every site', sites('<all_urls>'), ['! Read and change everything on every site (Including what you type there)']],
    ['every secure one, and an open one by name, which isn’t in that (Fable on #877)', sites('https://*/*', 'http://bank.example/*', 'https://a.example/*'), ['! Read and change everything on every site (Including what you type there)', 'Read and change bank.example (Only over connections that aren’t secure)']],
    ['…and a whole ending, both ways', sites('https://*/*', '*://*.com/*'), ['! Read and change everything on every site (Including what you type there)', '! Read and change every site ending in .com (Also over connections that aren’t secure)']],
    ['every one, from two, and an open one by name', sites('https://*/*', 'http://*/*', 'http://a.example/*', '*://b.example/*'), ['! Read and change everything on every site (Including what you type there)']],
    ['a path hides nothing (C2)', sites('*://*/wp-admin/*'), ['! Read and change everything on every site (Including what you type there)']],
    ['every open one', sites('http://*/*'), ['! Read and change everything on every site (Only over connections that aren’t secure)']],
    ['every open one, and a secure one by name', sites('http://*/*', 'https://bank.example/*', 'http://a.example/*'), ['! Read and change everything on every site (Only over connections that aren’t secure)', 'Read and change bank.example']],
    ['a whole ending (C2)', sites('https://*.com/*', '*://*.co.uk/*', 'http://*.github.io/*'), ['! Read and change every site ending in .com', '! Read and change every site ending in .co.uk (Also over connections that aren’t secure)', '! Read and change every site ending in .github.io (Only over connections that aren’t secure)']],
    ['one whose names each have their own (C2)', sites('https://*.kawasaki.jp/*', 'https://*.compute.amazonaws.com/*'), ['! Read and change every site ending in .kawasaki.jp', '! Read and change every site ending in .compute.amazonaws.com']],
    ['one with others’ names further down (C2)', sites('https://*.amazonaws.com/*', 'https://*.windows.net/*'), ['! Read and change every site ending in .amazonaws.com', '! Read and change every site ending in .windows.net']],
    ['…and one that’s under it, and a city’s own', sites('https://*.a.b.kawasaki.jp/*', 'https://*.city.kawasaki.jp/*'), ['Read and change city.kawasaki.jp and its subdomains and a.b.kawasaki.jp and its subdomains']],
    ['one in an ending', sites('https://*.com/*', 'https://notes.com/*'), ['! Read and change every site ending in .com']],
    ['sign-ins, with a site (C9)', accessOf({ patterns: ['https://bank.example/*'], permissions: ['cookies', 'scripting'] }), ['! Use your sign-ins (The cookies that keep you signed in to sites)', 'Read and change bank.example']],
    ['what can’t be read', sites('https://good.example@evil.example/*'), ['! Read and change sites Chord can’t name: “https://good.example@evil.example/*”']],
    ['its other extensions', may('management'), ['See your other extensions']],
    ['the drives', may('system.storage'), ['See the drives you connect, and eject them']],
    ['what its rules matched, which is every address', may('declarativeNetRequestFeedback'), ['See the address of everything your pages load']],
    ['what isn’t known (C7)', may('somethingNew'), ['! Use something Chord doesn’t know: “somethingNew”']],
    ['one line for what says the same', may('tabs', 'webNavigation'), ['See every page you open']],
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
  it('how they’re reached is said once only if it’s so of all of them, not just of the three that are named', () => {
    const open = ['a', 'b', 'c', 'd'].map((n) => `http://${n}.example/*`);
    const [all] = accessLines(sites(...open));
    expect([all!.detail, all!.rest]).toEqual(['Only over connections that aren’t secure', ['d.example']]);
    const [some] = accessLines(sites(...open.slice(0, 3), 'https://z.example/*'));
    expect([some!.text, some!.detail, some!.rest]).toEqual(['Read and change a.example (only over connections that aren’t secure), b.example (only over connections that aren’t secure), c.example (only over connections that aren’t secure)', null, ['z.example']]);
  });
  it('what’s a lot is first, and hides in no list', () => {
    const access = accessOf({ patterns: ['https://a.example/*', '*://*.com/*'], permissions: ['declarativeNetRequest', 'notifications', 'nativeMessaging', 'tabs'] });
    expect(says(access)).toEqual(['! Read and change every site ending in .com (Also over connections that aren’t secure)', '! Work with apps on this computer', 'Block pages, or parts of them, on any site', 'Show notifications', 'See every page you open', 'Read and change a.example']);
    expect(isALot(access)).toBe(true);
    expect(isALot(may('notifications'))).toBe(false);
  });
  it('the new part makes it every site: said whole (C5)', () => {
    const had = sites('https://*/*');
    for (const now of ['*://*/*', 'http://*/*']) expect(says(moreThan(had, sites(now)), had), now).toEqual(['! Read and change everything on every site (Including what you type there)']);
  });
  it('something new, with every secure site already: only the new is named', () => {
    const had = sites('https://*/*');
    expect(says(moreThan(had, sites('https://*/*', 'http://router.example/*')), had)).toEqual(['Read and change router.example (Only over connections that aren’t secure)']);
  });
  it('two long names that are shown alike are two', () => {
    const [line] = accessLines(sites(...['one', 'two', 'three', 'four'].map((n) => `https://good.example.aaaa.${n}.bbbbbbbbbbbbbbbbbbbbbbb.evil.example/*`)));
    expect(line!.rest).toHaveLength(1);
    expect(line!.text.match(/evil/g)).toHaveLength(3);
  });
  it('a pattern it can’t read keeps the end of its host, which says whose it is, and not its path (C4)', () => {
    const shown = (text: string) => accessLines(sites(text))[0]!.theirs!;
    expect(shown(`https://accounts.good.example.${'a'.repeat(29)}.evil.example./*`)).toBe('https://accounts.good.e…aaaaaaaaaaaaaaaaaaaaaa.evil.example./*');
    expect(shown(`https://good.example@evil.example/${'x/'.repeat(99)}`)).toBe('https://good.example@evil.example/…');
    expect(shown(`${'a'.repeat(99)}end`)).toMatch(/^a{23}…a{33}end$/);
    expect(shown('https://good‮.example@evil.example/*')).toBe('https://good .example@evil.example/*');
  });
  it('its own text is apart from Chord’s words, so what it says can’t pass for them (C10)', () => {
    const says = 'x”. It can’t see any site. Press Allow “';
    expect(accessLines(may(says))).toEqual([{ icon: 'unknown', text: 'Use something Chord doesn’t know', theirs: says, detail: null, lot: true, rest: [] }]);
  });
  it('an extension’s text is one line, with nothing that turns, hides in or fills it, and cut (C7, C10)', () => {
    expect(cleaned('Nothing.\n‮Press​ Allow')).toBe('Nothing. Press Allow');
    expect(cleaned('  e\u0301 ')).toBe('\u00e9');
    expect(cleaned('a\u3164\u2800\u00adb')).toBe('a b');
    expect(cleaned(`o${'\u0336'.repeat(50)}k`)).toBe('o\u0336\u0336k');
    expect(says(may(`a‮b${'c'.repeat(80)}`))[0]).toMatch(/^! Use something Chord doesn’t know: “a bc{29}…c{12}”$/);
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
  it.each([null, 3, 'x', [], {}, { sites: [], unread: [], permissions: [] }, { sites: 'x', unread: [], permissions: [], devtools: false }, { sites: [1], unread: [], permissions: [], devtools: false }, { sites: [], unread: [1], permissions: [], devtools: false }, { sites: [], unread: [], permissions: 'x', devtools: false }, { sites: ['*://*.．/*'], unread: [], permissions: [], devtools: false }, { sites: ['https://a.example/path'], unread: [], permissions: [], devtools: false }])('%j isn’t one', (value) => {
    expect(savedAccess(value)).toBeNull();
  });
});

describe('an update that asks for more (F)', () => {
  const agreed = accessOf({ patterns: ['https://a.example/*'], permissions: ['tabs'] });
  const more = accessOf({ patterns: ['https://a.example/*', 'https://b.example/*'], permissions: ['tabs'] });
  const most = accessOf({ patterns: ['<all_urls>'], permissions: ['tabs', 'cookies'] });
  const NONE = may();
  const held = (asks: ExtensionAccess) => ({ version: '2', asks, since: 5 });

  it.each<[string, ExtensionAccess, ExtensionAccess | null, boolean]>([
    ['the same', agreed, null, false],
    ['less', sites('https://a.example/*'), null, false],
    ['more', more, null, true],
    ['more, and you said yes to it', more, more, false],
    ['more than you said yes to (F13)', most, more, true],
    ['only what you said yes to, and nothing it had', sites('https://b.example/*'), more, false],
  ])('%s', (_what, asks, allowed, waits) => {
    expect(heldUpdate(agreedTo(agreed), '2', asks, allowed, 5)).toEqual(waits ? held(asks) : null);
  });
  it('the next version, held too: since the first of them', () => {
    expect(heldUpdate({ ...agreedTo(agreed), held: { ...held(more), version: '1.5', since: 3 } }, '2', most, null, 9)).toEqual({ version: '2', asks: most, since: 3 });
  });
  it('news: what no toast or card has shown, so back and forth between two lists is told twice, not at each version (F14)', () => {
    const c = accessOf({ patterns: ['https://a.example/*', 'https://c.example/*'], permissions: ['tabs'] });
    let access = agreedTo(agreed);
    const told = ['2', '3', '4', '5'].map((version, i) => {
      access = { ...access, held: heldUpdate(access, version, i % 2 ? c : more, null, 5)! };
      const news = isNews(access);
      if (news) access = toldOf(access);
      return news;
    });
    expect(told).toEqual([true, true, false, false]);
    expect(isNews(agreedTo(agreed))).toBe(false);
    expect(toldOf(agreedTo(agreed))).toEqual(agreedTo(agreed));
  });
  it('saved and read again, with what a later Chord may add passed over (D6c)', () => {
    const access: ExtensionAgreement = { ...agreedTo(agreed), held: held(more), told: most };
    expect(savedAgreement(JSON.parse(JSON.stringify(access)))).toEqual(access);
    expect(savedAgreement({ ...access, v: 2, allowed: ['x'], agreed: { ...agreed, new: 1 }, held: { ...access.held, new: 1 } })).toEqual(access);
    expect(savedAgreement({ v: 1, before: true })).toEqual({ ...agreedTo(NONE), before: true });
    // Each of a list, as main checks chord-data's rows: one without any is as it was.
    expect(agreementsChecked([{ id: 'a' }, { id: 'b', access: { v: 1, before: true } }, { id: 'c', access: 3 }])).toEqual([{ id: 'a' }, { id: 'b', access: { ...agreedTo(NONE), before: true } }, { id: 'c', access: agreedTo(NONE) }]);
  });
  it.each<[string, unknown, ExtensionAccess]>([
    ['none', null, NONE],
    ['not one', 'x', NONE],
    ['an empty one', {}, NONE],
    // Only the migration says it's from before: never a thing like it.
    ['one that only looks like it’s from before', { before: 1 }, NONE],
    ['one site that can’t be read', { agreed: { ...agreed, sites: ['*://*.．/*', 'https://b.example/path', 3, 'https://a.example/*'] } }, agreed],
    ['a list that isn’t one', { agreed: { ...agreed, permissions: 'tabs' } }, { ...agreed, permissions: [] }],
    ['a page in DevTools that isn’t a yes', { agreed: { ...agreed, devtools: 'yes' } }, agreed],
  ])('what can’t be read of it wasn’t agreed to, and the rest was: %s (D6b)', (_what, saved, rest) => {
    expect(savedAgreement(saved)).toEqual(agreedTo(rest));
  });
  it('what you were told of stays, whatever goes in or is taken back, until you’ve agreed to it (N2)', () => {
    const told = toldOf({ ...agreedTo(agreed), held: held(most) });
    expect(isNews({ ...told, held: held(more) })).toBe(false);
    // One with less went in, or the store took it back: the same ask isn't told again.
    expect(isNews({ ...agreedNow(told, sites('https://a.example/*')), held: held(most) })).toBe(false);
    // You agreed to it, a later one gave it up, and one after that asks for it again: told.
    const yes = agreedNow(told, most);
    expect(yes).toEqual(agreedTo(most));
    expect(isNews({ ...agreedNow(yes, agreed), held: held(most) })).toBe(true);
    expect(agreedNow(undefined, agreed)).toEqual(agreedTo(agreed));
  });
  it('a held one that can’t be read whole is none, and told of what can’t be read is told of nothing', () => {
    for (const odd of [3, null, { ...held(more), version: 2 }, { ...held(more), since: 'x' }, { ...held(more), asks: {} }, { ...held(more), asks: { ...more, sites: ['*://*.．/*'] } }]) expect(savedAgreement({ agreed, held: odd }), JSON.stringify(odd)).toEqual(agreedTo(agreed));
    expect(savedAgreement({ agreed, held: held(more), told: 'x' })).toEqual({ ...agreedTo(agreed), held: held(more) });
  });
  it.each<[string, ExtensionAccess, ExtensionAccess, ExtensionAccess, string[], string[]]>([
    ['the record is whole: only what’s new', agreed, agreed, more, [], ['Read and change b.example']],
    ['it’s lost, and the update asks for the same', NONE, agreed, agreed, ['See every page you open', 'Read and change a.example'], []],
    ['it’s lost, and the update asks for more', NONE, agreed, more, ['See every page you open', 'Read and change a.example'], ['Read and change b.example']],
    ['some of it is, and the update asks for everything', sites('https://a.example/*'), agreed, most, ['See every page you open'], ['Read and change everything on every site', 'Use your sign-ins']],
    ['it’s lost, it has every secure site, and only the open ones are new (N3)', NONE, sites('https://*/*'), sites('https://*/*', 'http://*/*'), ['Read and change everything on every site', 'Including what you type there'], ['Read and change everything on every site', 'Only over connections that aren’t secure']],
    ['it’s lost, it has every secure site, and the update asks for the open ones alone', NONE, sites('https://*/*'), sites('http://*/*'), [], ['Read and change everything on every site', 'Only over connections that aren’t secure']],
    ['what’s lost isn’t asked for any more', NONE, agreed, sites('https://b.example/*'), [], ['Read and change b.example']],
    ['a page in DevTools that it has', NONE, { ...NONE, devtools: true }, { ...NONE, devtools: true }, ['Read and change every site you open DevTools on'], []],
    ['one that can’t be read, that it has', NONE, sites('https://a@b/*'), sites('https://a@b/*', 'https://a@c/*'), ['https://a@b/*'], ['https://a@c/*']],
  ])('%s', (_what, was, has, asks, already, fresh) => {
    const lines = heldLines({ ...agreedTo(was), held: held(asks) }, has);
    expect([lines.already, lines.fresh].map((list) => list.flatMap((l) => [l.theirs ?? l.text, ...(/every site$/.test(l.text) && has.sites.includes('https://*/*') ? [l.detail] : [])]))).toEqual([already, fresh]);
    expect(heldLines(agreedTo(was), has)).toEqual({ already: [], fresh: [], shown: NONE });
  });
  it('together: all of both, once', () => {
    expect(together(accessOf({ patterns: ['https://a.example/*', 'https://a@b/*'], permissions: ['tabs'] }), accessOf({ patterns: ['https://b.example/*', 'https://a.example/*'], permissions: ['cookies'], devtools: true }))).toEqual({ sites: ['https://a.example/*', 'https://b.example/*'], unread: ['https://a@b/*'], permissions: ['cookies', 'tabs'], devtools: true });
  });
  it('its name, in a line of Chord’s', () => {
    expect([extensionName('Note Clipper'), extensionName('x'.repeat(46)), extensionName('\u3164\n'), extensionName('x'.repeat(45))]).toEqual(['Note Clipper', `${'x'.repeat(44)}…`, 'An extension', 'x'.repeat(45)]);
  });
});

describe('the names', () => {
  it('what each means in Chord: changed only on purpose', () => {
    const lines = Object.entries(NAMES).flatMap(([name, m]) => (typeof m === 'string' ? [] : [`${name}: ${m.lot ? '! ' : ''}${m.text}${m.detail ? ` (${m.detail})` : ''}${m.withEverySite ? ', and with every site' : ''}`]));
    const only = (meaning: string) => Object.keys(NAMES).filter((name) => NAMES[name] === meaning).sort().join(' ');
    expect(lines.sort()).toMatchInlineSnapshot(`
      [
        "cookies: ! Use your sign-ins (The cookies that keep you signed in to sites)",
        "declarativeNetRequest: Block pages, or parts of them, on any site, and with every site",
        "declarativeNetRequestFeedback: See the address of everything your pages load, and with every site",
        "management: See your other extensions",
        "nativeMessaging: ! Work with apps on this computer",
        "notifications: Show notifications",
        "system.storage: See the drives you connect, and eject them",
        "tabs: See every page you open, and with every site",
        "webNavigation: See every page you open, and with every site",
      ]
    `);
    expect(only('quiet')).toMatchInlineSnapshot(`"activeTab alarms clipboardWrite contextMenus declarativeNetRequestWithHostAccess dns idle offscreen power publicSuffix runtime scripting storage system.cpu system.display system.memory system.network unlimitedStorage webRequest webRequestAuthProvider webRequestBlocking"`);
    expect(only('nothing')).toMatchInlineSnapshot(`"accessibilityFeatures.modify accessibilityFeatures.read app.window.alpha app.window.ime audio audioCapture background bluetoothPrivate bookmarks browsingData clipboardRead contentSettings debugger declarativeContent declarativeWebRequest desktopCapture devtools downloads downloads.open downloads.shelf downloads.ui experimental experimentalAiData externally_connectable.all_urls favicon feedbackPrivate fileSystem fileSystem.write fontSettings gcm geolocation hid history identity identity.email metricsPrivate networking.onc networkingPrivate odfsConfigPrivate omnibox.directInput pageCapture pdfViewerPrivate plugin printerProvider privacy proxy readingList resourcesPrivate search sessions sidePanel tabCapture tabGroups topSites transientBackground tts ttsEngine u2fDevices usbDevices userScripts videoCapture virtualKeyboardPrivate vpnProvider webAuthenticationProxy"`);
  });
  it('each has a meaning, and nothing else has', () => {
    expect(Object.keys(NAMES).sort()).toEqual(expect.arrayContaining(listed.names));
    // Those that aren't in the list are for apps or Chromium's own parts, kept as nothing.
    expect(Object.keys(NAMES).filter((name) => !listed.names.includes(name) && NAMES[name] !== 'nothing')).toEqual([]);
  });
});

describe('scriptsMatch: a content script’s pattern, and a tab’s address', () => {
  it.each<[string, string, boolean]>([
    ['<all_urls>', 'https://charts.example/a?b', true],
    ['<all_urls>', 'chrome-extension://abc/page.html', false],
    ['*://*/*', 'http://charts.example/', true],
    ['https://*/*', 'http://charts.example/', false],
    ['https://charts.example/*', 'https://charts.example/x', true],
    ['https://charts.example/*', 'https://www.charts.example/x', false],
    ['https://*.charts.example/*', 'https://www.charts.example/x', true],
    ['https://*.charts.example/*', 'https://charts.example/x', true],
    ['https://*.charts.example/*', 'https://notcharts.example/x', false],
    ['https://charts.example:8443/*', 'https://charts.example:8443/', true],
    ['https://charts.example:8443/*', 'https://charts.example/', false],
    ['https://charts.example:443/*', 'https://charts.example/', true],
    ['https://charts.example/docs/*', 'https://charts.example/docs/a', true],
    ['https://charts.example/docs/*', 'https://charts.example/other', false],
    ['https://charts.example/*?q=*', 'https://charts.example/a?q=1', true],
    ['https://charts.example/a.html', 'https://charts.example/aXhtml', false],
    ['file:///*', 'file:///home/a.txt', false],
    ['not a pattern', 'https://charts.example/', false],
    ['https://charts.example/*', 'not an address', false],
  ])('%s, %s: %s', (pattern, url, matches) => expect(scriptsMatch(pattern, url)).toBe(matches));
});
