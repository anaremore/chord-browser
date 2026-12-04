import { describe, expect, it } from 'vitest';
import { accessLines, accessOf, cleaned, isALot, isNothing, moreThan, parsePattern, requiredAccess, savedAccess, writePattern, type ExtensionAccess } from '../src/extension-access';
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
    for (let i = 0; i < 20_000; i++) {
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
  it('one that isn’t as Chord writes it is never passed over', () => {
    for (const site of ['*://*.．/*', 'file:///*']) expect(() => moreThan(may(), { ...may(), sites: [site] }), site).toThrow('Not a site');
  });
  it('an address with numbers has nothing under it', () => {
    expect(moreThan(sites('http://*.0.0.1/*'), sites('http://127.0.0.1/*')).sites).toEqual(['http://127.0.0.1/*']);
  });
});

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
    ['every secure one, and others by name', sites('https://*/*', 'http://a.example/*'), ['! Read and change everything on every site (Including what you type there)']],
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
