/**
 * Which kinds of link (`zoommtg:`, `mailto:`) may open another program (#712; docs/decisions/S22-app-links, section C of the
 * checklist). One list for every system: a file share that does nothing on one works on another. What isn't here is asked
 * about, with the program's name. First release: meetings, mail and ordinary programs; what needs more than a name to judge is
 * refused, as everything was before.
 */

/** Refused, with why. A name ending in `*` is every kind that starts so. */
const REFUSED: readonly (readonly [why: string, kinds: string])[] = [
  ['the browser’s own, another browser, or a page in disguise', 'http https ws wss file filesystem data blob about javascript vbscript view-source chrome* devtools edge microsoft-edge* msedge* firefox* x-safari-* local+* chord* jar res mk ie.*'],
  ['files, and other computers’ files: a share also sends your Windows sign-in', 'smb cifs afp nfs dav davs dav+sd davs+sd webdav webdavs ftp ftps sftp fish admin disk disks search search-ms shell explorer.* trash ms-its its mhtml'],
  ['system tools with a history of running things', 'ms-msdt ms-officecmd ms-help hcp ms-appinstaller ms-cxh* applescript x-man-page man info help ghelp x-help* shortcuts apt apt+* appstream snap flatpak* itms-services jnlp jnlps vnd.ms.radio'],
  ['a program’s name says nothing of what they reach: another computer, a phone number, a file from elsewhere', 'ssh telnet rlogin tn3270 ldap ldaps rdp vnc tel sms smsto mms callto facetime* onenote*'],
  ['not in use, and an old program’s problem', 'nntp news snews'],
  ['whatever the system adds over time, Office’s among them', 'ms-* x-apple*'],
];
/** Let through where what's like them is refused. */
const EXCEPT: ReadonlyMap<string, string> = new Map([['ms-teams', 'a meeting’s, as Zoom’s']]);

/** Chrome's own list (`kDeniedSchemes`, chrome/browser/external_protocol/external_protocol_handler.cc), copied at Chromium 156.0.8078.114: ours has all of it. With each Electron update, read it again, and all of `GetBlockState` there: it can refuse in other ways too (`local+…`, off by default in 156). */
export const CHROME_REFUSES = ['afp', 'applescript', 'data', 'disk', 'disks', 'file', 'hcp', 'ie.http', 'javascript', 'mk', 'ms-help', 'nntp', 'res', 'shell', 'vbscript', 'view-source', 'vnd.ms.radio'] as const;

const exact = new Set<string>();
const starts: string[] = [];
for (const [, kinds] of REFUSED) for (const kind of kinds.split(' ')) if (kind.endsWith('*')) starts.push(kind.slice(0, -1)); else exact.add(kind); // prettier-ignore

/** Whether a link of this kind (its scheme, in lower case, no colon) may be asked about at all. */
export function mayAsk(kind: string): boolean {
  // One letter is a drive on Windows.
  if (!/^[a-z][a-z0-9+.-]+$/.test(kind)) return false;
  return EXCEPT.has(kind) || !(exact.has(kind) || starts.some((start) => kind.startsWith(start)));
}

// Core compiles without DOM types; URL is a global in Node and every browser.
declare const URL: new (url: string) => { protocol: string; hostname: string; origin: string };

/** This computer, which may be on plain `http:`: nobody on the network can be it. */
export const isThisComputer = (hostname: string): boolean => hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '127.0.0.1' || hostname === '[::1]';

/**
 * Whether a site's *Always* is whole (#899, S22's always.md): an origin on `https:` or this computer, with nothing but the origin;
 * a kind that may be asked about at all; a program and its path; a finite time. The command, restoring and the load keep no other.
 */
export function isWholeAlways(origin: string, kind: string, always: { program?: unknown; path?: unknown; at?: unknown } | null | undefined): boolean {
  if (!mayAsk(kind) || !always) return false;
  let url: { protocol: string; hostname: string; origin: string };
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.origin !== origin || !(url.protocol === 'https:' || (url.protocol === 'http:' && isThisComputer(url.hostname)))) return false;
  const { program, path, at } = always;
  return typeof program === 'string' && program !== '' && typeof path === 'string' && path !== '' && typeof at === 'number' && Number.isFinite(at);
}
