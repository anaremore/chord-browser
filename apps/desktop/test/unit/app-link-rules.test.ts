/** Links that open another program (#712): the rules, with no effects. The rows are S22's checklist and what was measured (docs/decisions/S22-app-links). */
import { describe, expect, it } from 'vitest';
import { appLink, escapeForProgram } from '../../src/main/app-links/address';
import { askerOf, type Navigation } from '../../src/main/app-links/asker';
import { CHROME_REFUSES, mayAsk } from '../../src/main/app-links/kinds';
import { kindName, programName, rememberable } from '../../src/main/app-links/program';

describe('which kinds may be asked about (C)', () => {
  it.each(['zoommtg', 'zoomus', 'mailto', 'slack', 'msteams', 'ms-teams', 'vscode', 'discord', 'spotify', 'steam', 'figma', 'tg', 'web+tea', 'com.example.app'])('%s: yes', (kind) => {
    expect(mayAsk(kind)).toBe(true);
  });
  it.each([
    ...['http', 'https', 'ws', 'file', 'blob', 'javascript', 'chrome', 'chrome-extension', 'chrome-untrusted', 'chord', 'chord-ui', 'microsoft-edge', 'microsoft-edge-holographic', 'ie.http', 'ie.anything'],
    ...['smb', 'sftp', 'webdavs', 'admin', 'search-ms', 'shell'],
    ...['ms-msdt', 'ms-officecmd', 'ms-appinstaller', 'ms-cxh-full', 'man', 'ghelp', 'x-help-script', 'shortcuts', 'jnlp'],
    ...['ssh', 'rdp', 'tel', 'facetime', 'facetime-audio', 'onenote', 'onenote-cmd', 'ms-word', 'ms-excel'],
    ...['ms-settings', 'ms-anything-new', 'x-apple.systempreferences', 'x-apple-anything'],
    // A drive on Windows, and what's no kind.
    ...['c', '', '1a', 'a b', 'SLACK', 'é'],
  ])('%s: no', (kind) => {
    expect(mayAsk(kind)).toBe(false);
  });
  it('what Chrome refuses, all of it', () => {
    expect(CHROME_REFUSES.filter(mayAsk)).toEqual([]);
  });
});

describe('the address as it’s opened (D)', () => {
  // The rows with odd characters are what the programs were given on Windows and macOS, and by Electron's own way on Linux.
  it.each<[string, string]>([
    ['chordprobe:plain?a=1&b=2', 'chordprobe:plain?a=1&b=2'],
    [`chordprobe:a b"c'd&e|f%20g%22h^i$(j)\`k\`é<z>%PATH%`, `chordprobe:a%20b%22c'd&e%7Cf%20g%22h%5Ei$(j)%60k%60%C3%A9%3Cz%3E%25PATH%25`],
    ['chordprobe:--flag', 'chordprobe:--flag'],
    ['x-y:{a}\\b\u007f\u0000\n\r\t', 'x-y:%7Ba%7D%5Cb%7F%00%0A%0D%09'],
    ['xy:100%', 'xy:100%25'],
    ['xy:%zz%2', 'xy:%25zz%252'],
    ['xy:😀', 'xy:%F0%9F%98%80'],
    // Half a character: what stands for one, as everywhere.
    ['xy:\ud83d', 'xy:%EF%BF%BD'],
  ])('%j', (from, to) => {
    expect(escapeForProgram(from)).toBe(to);
    expect(escapeForProgram(to)).toBe(to);
  });

  it('every character, escaped twice as once, and nothing left that ends an argument', () => {
    for (let code = 0; code < 0x300; code++) {
      const once = escapeForProgram(`xy:${String.fromCharCode(code)}`);
      expect(escapeForProgram(once)).toBe(once);
      expect(once).toMatch(/^xy:[!#-;=?-[\]_a-z~]*$/i);
    }
  });

  it.each<[string, { kind: string; address: string } | null]>([
    ['zoommtg://zoom.us/join?confno=1&pwd=a', { kind: 'zoommtg', address: 'zoommtg://zoom.us/join?confno=1&pwd=a' }],
    ['ZoomMTG:x', { kind: 'zoommtg', address: 'zoommtg:x' }],
    // Read as Chromium reads them, though Node's `URL` says they're no addresses (#749 r1, B1).
    ['STEAM://[x<b', { kind: 'steam', address: 'steam://[x%3Cb' }],
    [' \u0001zoom\tmtg:a\nb ', { kind: 'zoommtg', address: 'zoommtg:ab' }],
    ['sh\nell:startup', null],
    ['SHELL:startup', null],
    ['c:/windows', null],
    ['https://example.com', null],
    ['no kind', null],
    ['', null],
    ['mailto:a@example.com?subject=Hi%20there&body=x', { kind: 'mailto', address: 'mailto:a@example.com?subject=Hi%20there&body=x' }],
    ['mailto:a@example.com?attach=/etc/passwd', { kind: 'mailto', address: 'mailto:a@example.com' }],
    ['mailto:a@example.com?subject=x&ATTACH=/a&Attachment=/b&cc=c@example.com', { kind: 'mailto', address: 'mailto:a@example.com?subject=x&cc=c@example.com' }],
    ['mailto:?%61ttach=/a&%41%54tach%20=/b&to=c', { kind: 'mailto', address: 'mailto:?to=c' }],
    ['mailto:a@example.com?subject=What?&body=a??b', { kind: 'mailto', address: 'mailto:a@example.com?subject=What?&body=a??b' }],
    ['mailto:a?attach=/a&subject=What?', { kind: 'mailto', address: 'mailto:a?subject=What?' }],
    ['mailto:?subject=x?attach=/a', { kind: 'mailto', address: 'mailto:?subject=x' }],
    // A field's name that can't be read: gone with them.
    ['mailto:?%ff=/a&to=c', { kind: 'mailto', address: 'mailto:?to=c' }],
    // Another program's own field of that name is its own business.
    ['slack:open?attach=1', { kind: 'slack', address: 'slack:open?attach=1' }],
  ])('%j', (url, link) => {
    expect(appLink(url, 'linux')).toEqual(link);
  });

  it('too long is never opened, counted as it would be', () => {
    const of = (length: number) => `xy:${'a'.repeat(length - 3)}`;
    expect(appLink(of(2048), 'win32')).not.toBeNull();
    expect(appLink(of(2049), 'win32')).toBeNull();
    expect(appLink(`xy:${' '.repeat(700)}a`, 'win32')).toBeNull();
    for (const platform of ['darwin', 'linux'] as const) {
      expect(appLink(of(32_768), platform)).not.toBeNull();
      expect(appLink(of(32_769), platform)).toBeNull();
    }
  });
});

describe('who asked (B)', () => {
  const A = 'https://a.example';
  const B = 'https://b.example';
  const from = (more: Partial<Navigation>): Navigation => ({ by: A, page: A, main: true, through: [], ...more });
  const own = { origin: A, secure: true, mayRemember: true };

  // The rows of evidence.md's *Each way in* and *Someone else sends the page*.
  it.each<[string, Navigation, ReturnType<typeof askerOf>]>([
    ['the page’s own link, script, form or meta refresh', from({}), own],
    ['a frame of the page’s own, its src, or set later', from({ main: false }), own],
    ['a frame of B that A sends there', from({ main: false }), own],
    ['an about:blank frame that A wrote', from({ main: false }), own],
    ['a frame of B, itself', from({ by: B, main: false }), null],
    ['a limited frame, at A’s own address', from({ by: 'null', main: false }), null],
    ['a limited page', from({ by: 'null', page: 'null' }), null],
    ['a frame of B sends the whole page', from({ by: B }), null],
    ['another tab, of B, sends this one', from({ by: B }), null],
    ['nobody there any more, or Chord’s own load', from({ by: null }), null],
    ['Chord’s own load of B, which redirects', from({ by: null, through: [`${B}/to`] }), null],
    ['A to B, which redirects: B’s', from({ through: [`${B}/to?u=x`] }), { origin: B, secure: true, mayRemember: false }],
    ['A to A to B, which redirects: B’s', from({ through: [`${A}/to`, `${B}/to`] }), { origin: B, secure: true, mayRemember: false }],
    ['A to B to A, which redirects: A’s, never remembered', from({ through: [`${B}/to`, `${A}/to`] }), { origin: A, secure: true, mayRemember: false }],
    ['A’s own redirect', from({ through: [`${A}/join`] }), own],
    ['a frame of A’s whose address is B’s, which redirects', from({ main: false, through: [`${B}/to`] }), null],
    ['a frame of A’s through A’s own redirect', from({ main: false, through: [`${A}/to`] }), own],
    ['through something that isn’t the web', from({ through: ['data:text/html,x'] }), null],
    ['a file', from({ by: 'file://', page: 'file://' }), null],
    ['an extension’s page', from({ by: 'chrome-extension://abc', page: 'chrome-extension://abc' }), null],
    ['another port is another site', from({ by: `${A}:8443` }), null],
  ])('%s', (_, navigation, asker) => {
    expect(askerOf(navigation)).toEqual(asker);
  });

  // On plain http, anyone on the network can be the one asking (B8).
  it.each<[string, Navigation, boolean]>([
    ['http://a.example', from({ by: 'http://a.example', page: 'http://a.example' }), false],
    ['an http page through an https redirect', from({ by: 'http://a.example', page: 'http://a.example', through: [`${B}/to`] }), false],
    ['an https page through an http redirect', from({ through: ['http://a.example/to', `${A}/to`] }), false],
    ['this computer', from({ by: 'http://localhost:3000', page: 'http://localhost:3000' }), true],
    ['this computer, by a name of its own', from({ by: 'http://app.localhost', page: 'http://app.localhost' }), true],
    ['this computer, by address', from({ by: 'http://127.0.0.1:8080', page: 'http://127.0.0.1:8080' }), true],
    ['this computer, by its IPv6 address', from({ by: 'http://[::1]:8080', page: 'http://[::1]:8080' }), true],
    ['a name that only ends like it', from({ by: 'http://notlocalhost', page: 'http://notlocalhost' }), false],
  ])('%s: secure %s', (_, navigation, secure) => {
    const asker = askerOf(navigation)!;
    expect(asker.secure).toBe(secure);
    expect(asker.mayRemember).toBe(secure);
  });
});

describe('the program (A7, B6, B7)', () => {
  it.each<[string, string]>([
    ['Zoom Workplace', 'Zoom Workplace'],
    ['  Chord   Probe.app ', 'Chord Probe'],
    ['zoom.desktop', 'zoom'],
    ['Zoom\u202Egnp.exe', 'Zoom gnp.exe'],
    ['Zoom\nAllow everything', 'Zoom Allow everything'],
    ['\u200B\u2066', ''],
    ['', ''],
    ['x'.repeat(60), 'x'.repeat(60)],
    ['😀'.repeat(61), `${'😀'.repeat(59)}…`],
  ])('its name: %j', (from, to) => {
    expect(programName(from)).toBe(to);
  });
  it('a kind on the card isn’t without end', () => {
    expect(kindName('zoommtg')).toBe('zoommtg');
    expect(kindName('a'.repeat(33))).toBe(`${'a'.repeat(31)}…`);
  });
  it.each<[string, NodeJS.Platform, boolean]>([
    ['/Applications/zoom.us.app', 'darwin', true],
    ['/System/Applications/Mail.app', 'darwin', true],
    ['/Users/me/Applications/Slack.app', 'darwin', true],
    ['/Users/me/Downloads/Zoom.app', 'darwin', false],
    ['/Applications/../Users/me/Downloads/Zoom.app', 'darwin', false],
    ['/ApplicationsX/Zoom.app', 'darwin', false],
    ['/Users/other/Applications/Zoom.app', 'darwin', false],
    ['', 'darwin', false],
    ['C:\\Program Files\\Zoom\\Zoom.exe', 'win32', true],
    ['/usr/bin/zoom', 'linux', true],
    ['', 'linux', false],
  ])('*Always* for %s on %s: %s', (path, platform, may) => {
    expect(rememberable(path, platform, '/Users/me')).toBe(may);
  });
});
