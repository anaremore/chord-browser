/** Links that open another program (#712): the rules, with no effects. The rows are S22's checklist and what was measured (docs/decisions/S22-app-links). */
import type { Shell } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { appLink, escapeForProgram } from '../../src/main/app-links/address';
import { askerOf, type Navigation } from '../../src/main/app-links/asker';
import { CHROME_REFUSES, mayAsk } from '../../src/main/app-links/kinds';
import { openLink } from '../../src/main/app-links/open';
import { kindName, programName } from '../../src/main/app-links/program';
import { forSeeds } from './sim-kit';

describe('which kinds may be asked about (C)', () => {
  it.each(['zoommtg', 'zoomus', 'mailto', 'slack', 'msteams', 'ms-teams', 'vscode', 'discord', 'spotify', 'steam', 'figma', 'tg', 'web+tea', 'com.example.app'])('%s: yes', (kind) => {
    expect(mayAsk(kind)).toBe(true);
  });
  // The checklist's section C, written out: never read from the list it checks. A kind after each that ends in `…`.
  it.each([
    ...'http https ws wss file filesystem data blob about javascript vbscript view-source chrome chrome-extension chrome-untrusted devtools edge'.split(' '),
    ...'microsoft-edge microsoft-edge-holographic msedge msedgehtm firefox firefox-bridge x-safari-https local+zoommtg chord chord-ui jar res mk ie.http ie.any'.split(' '),
    ...'smb cifs afp nfs dav davs dav+sd davs+sd webdav webdavs ftp ftps sftp fish admin disk disks search search-ms shell explorer.assoc trash ms-its its mhtml'.split(' '),
    ...'ms-msdt ms-officecmd ms-help hcp ms-appinstaller ms-cxh ms-cxh-full applescript x-man-page man info help ghelp x-help x-help-script x-helpful shortcuts'.split(' '),
    ...'apt apt+https appstream snap flatpak flatpak+https itms-services jnlp jnlps vnd.ms.radio'.split(' '),
    ...'ssh telnet rlogin tn3270 ldap ldaps rdp vnc tel sms smsto mms callto facetime facetime-audio onenote onenote-cmd'.split(' '),
    ...'ms-word ms-excel ms-settings ms-anything-new x-apple.systempreferences x-apple-anything nntp news snews'.split(' '),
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
    // A second question mark is the text's own: escaped, no program takes it for the first.
    ['mailto:a@example.com?subject=What?&body=a??b', { kind: 'mailto', address: 'mailto:a@example.com?subject=What%3F&body=a%3F%3Fb' }],
    ['mailto:a?attach=/a&subject=What?', { kind: 'mailto', address: 'mailto:a?subject=What%3F' }],
    ['mailto:?subject=x?attach=/a', { kind: 'mailto', address: 'mailto:?subject=x%3Fattach=/a' }],
    // As Evolution reads `&amp;`, and with what ends a name for some programs, or is escaped twice (#754 r1, B1).
    ['mailto:a@x?subject=Hi&amp;attach=/etc/passwd', { kind: 'mailto', address: 'mailto:a@x?subject=Hi' }],
    ['mailto:a@x?attach%00=/a&cc=b', { kind: 'mailto', address: 'mailto:a@x?cc=b' }],
    ['mailto:a@x?attach%3D/a=b&cc=b', { kind: 'mailto', address: 'mailto:a@x?cc=b' }],
    ['mailto:a@x?%2561ttach=/a&cc=b', { kind: 'mailto', address: 'mailto:a@x?cc=b' }],
    ['mailto:a@x?X-Evolution-attachment=/a&insert=/b&message=/c', { kind: 'mailto', address: 'mailto:a@x' }],
    // As Thunderbird is started by some systems, `to='…',subject=…`: nothing ends a field but Chord's own (#765 r1, B1).
    ['mailto:a@x?subject=Hi,attachment=/a&body=b,message=/c', { kind: 'mailto', address: 'mailto:a@x?subject=Hi%2Cattachment=/a&body=b%2Cmessage=/c' }],
    ["mailto:a@x',attachment='/a',x='?cc=b',message='/c", { kind: 'mailto', address: 'mailto:a@x,attachment=%27/a,x=?cc=b,message=%27/c' }],
    ["mailto:o'neil@x,attachment='/a", { kind: 'mailto', address: 'mailto:o%27neil@x,attachment=%27/a' }],
    ['mailto:?to=a@x%27%27&to=attachment=%27/a;bcc=b', { kind: 'mailto', address: 'mailto:?to=a@x&to=attachment=%27/a%3Bbcc=b' }],
    // Every field there is, however it's written; the commas between people stay.
    ['mailto:a,b?To=c,d&CC=e&bcc=f&Subject=s&body=t&In-Reply-To=%3Cu%3E&references=v', { kind: 'mailto', address: 'mailto:a,b?To=c,d&CC=e&bcc=f&Subject=s&body=t&In-Reply-To=%3Cu%3E&references=v' }],
    ['mailto:a@x?subject=Please%20attach%20it&body=attach=me', { kind: 'mailto', address: 'mailto:a@x?subject=Please%20attach%20it&body=attach=me' }],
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

// Escaping took 100 ms for two megabytes, and a pattern seconds for a run of spaces (#754 r1, B2).
it('megabytes from a page are refused before anything is done with them', () => {
  for (const rest of ['a', ' ', '%', '&attach=']) expect(appLink(`zoommtg:x${rest.repeat(3_000_000)}y`, 'linux')).toBeNull();
  expect(appLink(`${'a'.repeat(3_000_000)}:x`, 'linux')).toBeNull();
});

describe('who asked (B)', () => {
  const A = 'https://a.example';
  const B = 'https://b.example';
  const from = (more: Partial<Navigation>): Navigation => ({ by: A, page: A, main: true, through: [], ...more });
  const own = { origin: A, secure: true, oneSite: true };

  // The rows of evidence.md's *Each way in* and *Someone else sends the page*.
  it.each<[string, Navigation, ReturnType<typeof askerOf>]>([
    ['the page’s own link, script, form or meta refresh', from({}), own],
    ['a frame of the page’s own, its src, or set later', from({ main: false }), own],
    ['a frame of B that A sends there', from({ main: false }), own],
    ['an about:blank frame that A wrote', from({ main: false }), own],
    ['a frame of A’s own in a frame of A’s', from({ main: false }), own],
    ['A’s own page in a frame of B’s, on A’s page', from({ main: false }), own],
    ['a frame of B, itself', from({ by: B, main: false }), null],
    ['a limited frame, at A’s own address', from({ by: 'null', main: false }), null],
    ['a limited page', from({ by: 'null', page: 'null' }), null],
    ['a frame of B sends the whole page', from({ by: B }), null],
    ['another tab, of B, sends this one', from({ by: B }), null],
    ['nobody there any more, or Chord’s own load', from({ by: null }), null],
    ['Chord’s own load of B, which redirects', from({ by: null, through: [`${B}/to`] }), null],
    ['A to B, which redirects: B’s, and not one site', from({ through: [`${B}/to?u=x`] }), { origin: B, secure: true, oneSite: false }],
    ['A to A to B, which redirects: B’s, and not one site', from({ through: [`${A}/to`, `${B}/to`] }), { origin: B, secure: true, oneSite: false }],
    ['A to B to A, which redirects: A’s, and not one site', from({ through: [`${B}/to`, `${A}/to`] }), { origin: A, secure: true, oneSite: false }],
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
    ['\u3164\u2800 \uFFA0', ''],
    ['A\u3164B', 'A B'],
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
});

/**
 * A mail link as Xfce gives it to Thunderbird (`xfce4-compose-mail`): the people read out of their escapes and put in quotes, the
 * rest escaped again; and as Thunderbird reads that (its `GetArgs`): a quote after `=` opens, one before a comma or at the end
 * closes, a comma outside ends a field. Both from their source, tried against it in #765's review.
 */
function thunderbirdOnXfce(address: string): Map<string, string> {
  const read = (text: string) => Buffer.from(text.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))), 'latin1').toString();
  const [, path = '', query = ''] = /^mailto:([^?#]*)\??([^#]*)/.exec(address)!;
  const of = new Map<string, string[]>([['to', path ? [read(path)] : []]]);
  // `;` as `&`: Python before 2021.
  for (const field of query.split(/[&;]/)) {
    const at = field.indexOf('=');
    if (at >= 0) of.set(read(field.slice(0, at)), [...(of.get(read(field.slice(0, at))) ?? []), read(field.slice(at + 1))]);
  }
  const text = ['to', 'cc', 'bcc'].map((name) => `${name}='${(of.get(name) ?? []).join()}'`).join();
  const fields: string[] = [''];
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (char === quote && (i + 1 === text.length || text[i + 1] === ',')) quote = '';
    else if (/['"]/.test(char) && text[i - 1] === '=' && !quote) quote = char;
    if (char === ',' && !quote) fields.push('');
    else fields[fields.length - 1] += char;
  }
  return new Map([...fields, ...[...of.keys()].filter((name) => /attach/.test(name)).map((name) => `${name}=`)].map((field) => [field.split('=', 1)[0]!, field]));
}

it('no mail link names a file to Thunderbird on Xfce, whatever is in it (D3)', async () => {
  const parts = ['%27', "'", '%2527', '%2C', ',', ';', '%3B', '?', '&', '%26', '=', '%3D', '#', '%0A', '%22', '"', 'attachment', 'message', 'to', 'cc', 'subject', '/a', 'x', '%', ' ', '&to=', '&cc=', "',", "attachment='"];
  const names = (address: string) => [...thunderbirdOnXfce(address).keys()].filter((name) => /^(attachment|message|originalMsgURI)$/.test(name));
  // What it would catch is caught.
  expect(names('mailto:a@x%27,attachment=%27/a')).toEqual(['attachment']);
  await forSeeds(200, async ({ rng }) => {
    for (let i = 0; i < 100; i++) {
      const url = `mailto:a@x${Array.from({ length: 1 + rng.int(12) }, () => rng.pick(parts)).join('')}`;
      const { address } = appLink(url, 'linux')!;
      expect(names(address), url).toEqual([]);
      expect(appLink(address, 'linux')!.address, url).toBe(address);
    }
  });
});

describe('opened (D3)', () => {
  const opened = async (kind: string, address: string, platform: NodeJS.Platform, problem = '') => {
    const shell = { openExternal: vi.fn<Shell['openExternal']>(async () => undefined), openPath: vi.fn<Shell['openPath']>(async () => problem) };
    const result = await openLink({ kind, address }, shell, platform).then(() => 'opened', (error: Error) => error.message);
    return { result, external: shell.openExternal.mock.calls.flat(), path: shell.openPath.mock.calls.flat() };
  };
  it('by the system’s own way; a mail link on Linux never by `xdg-email`, and with no folder in it', async () => {
    const mail = 'mailto:a/b@x?body=https://example.com/';
    for (const platform of ['darwin', 'win32'] as const) expect(await opened('mailto', mail, platform)).toEqual({ result: 'opened', external: [mail], path: [] });
    expect(await opened('zoommtg', 'zoommtg://a/b', 'linux')).toEqual({ result: 'opened', external: ['zoommtg://a/b'], path: [] });
    expect(await opened('mailto', mail, 'linux')).toEqual({ result: 'opened', external: [], path: ['mailto:a%2Fb@x?body=https:%2F%2Fexample.com%2F'] });
  });
  it('one that failed is said, without the address', async () => {
    expect((await opened('mailto', 'mailto:a@x', 'linux', 'Failed to open mailto:a@x')).result).toBe('xdg-open');
  });
});
