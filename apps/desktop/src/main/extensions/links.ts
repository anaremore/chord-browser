/**
 * What a page may reach in an extension:
 * - In an extension's own window (its action's popup, or `windows.create({ type: 'popup' })`), Chord opens links itself, so
 *   `openableFrom` asks what that window's page may open as a tab.
 * - In frames (`fresh-frames.ts`, #947), `isFrameReachable` asks whether an initiator origin (a website, another extension,
 *   or the extension itself) may navigate a subframe to an extension's address, by its manifest's `web_accessible_resources`.
 */
import type { Session, WebContents } from 'electron';

/** The manifest's list of pages others may open: by extension or site in Manifest V3, for everyone in Manifest V2. */
type WebAccessible = readonly (
  | string
  | { resources?: readonly string[]; matches?: readonly string[]; extension_ids?: readonly string[]; use_dynamic_url?: boolean }
)[];

/** Whether a path is one of a pattern's, `*` for any run: each part found in order after the one before, so a long path takes no longer than it is. */
function matches(pattern: string, pathname: string): boolean {
  const parts = `/${pattern.replace(/^\//, '')}`.split('*');
  const first = parts.shift()!;
  if (parts.length === 0) return pathname === first;
  const last = parts.pop()!;
  if (!pathname.startsWith(first) || pathname.length < first.length + last.length || !pathname.endsWith(last)) return false;
  const end = pathname.length - last.length;
  let at = first.length;
  for (const part of parts) {
    const found = pathname.indexOf(part, at);
    if (found < 0 || found + part.length > end) return false;
    at = found + part.length;
  }
  return true;
}

const EXTENSION = /^chrome-extension:\/\/([a-p]{32})$/;
const OWN_PAGE = /^chrome-extension:\/\/([a-p]{32})(?=[/?#]|$)(\/[^?#]*)?/i;
const SITE_PATTERN = /^(\*|https?):\/\/(\[[^\]/]*\]|[^:/]*)(?::(\*|\d+))?(?:\/.*)?$/i;
const DEFAULT_PORTS: Record<string, string> = { http: '80', https: '443' };
const isIpAddress = (host: string): boolean => /^\d+(\.\d+){3}$/.test(host) || host.startsWith('[');
const plainPath = (path: string): boolean => /^(?:\/[^/\\]+)+$|^\/$/.test(path) && !/(?:^|\/)\.{1,2}(?:\/|$)|%(?:2e|2f|5c)/i.test(path);

/** Whether a Chrome match pattern in `web_accessible_resources` covers a website's origin (`http:` or `https:`). */
function matchesSite(pattern: string, url: URL): boolean {
  if (pattern === '<all_urls>') return true;
  const match = SITE_PATTERN.exec(pattern);
  if (!match) return false;
  const scheme = url.protocol.slice(0, -1);
  const [, wantScheme, wantHost, wantPort] = match;
  if (wantScheme !== '*' && wantScheme!.toLowerCase() !== scheme) return false;
  if (wantPort !== undefined && wantPort !== '*' && wantPort !== (url.port || DEFAULT_PORTS[scheme])) return false;
  const host = url.hostname;
  const want = wantHost!.toLowerCase();
  if (host === '' || want === '') return false;
  if (want === '*') return true;
  if (!want.startsWith('*.')) return want === host;
  const site = want.slice(2);
  return site !== '' && (host === site || (!isIpAddress(host) && host.endsWith(`.${site}`)));
}

/** Whether a page in an extension is one another extension may open, by its manifest. Websites' own share (`matches`) isn't looked at. */
export function isWebAccessible(list: unknown, pathname: string, openerId: string): boolean {
  // Written so as to be another path once it's read: never.
  if (!Array.isArray(list) || /%(2e|2f|5c)/i.test(pathname)) return false;
  const listed = (patterns: readonly unknown[]) => patterns.some((pattern) => typeof pattern === 'string' && matches(pattern, pathname));
  return (list as WebAccessible).some((entry) => {
    if (typeof entry === 'string') return listed([entry]);
    if (!entry || entry.use_dynamic_url || !Array.isArray(entry.resources) || !Array.isArray(entry.extension_ids)) return false;
    return (entry.extension_ids.includes('*') || entry.extension_ids.includes(openerId)) && listed(entry.resources);
  });
}

/**
 * Whether `initiatorOrigin` (a website, another extension, or the extension itself) may reach `address` in a frame (#947),
 * by the extension's `web_accessible_resources` in `session`.
 */
export function isFrameReachable(session: Pick<Session, 'extensions'>, address: string, initiatorOrigin: string | undefined): boolean {
  if (!initiatorOrigin) return false;
  const page = OWN_PAGE.exec(address);
  if (!page) return false;
  const targetId = page[1]!.toLowerCase();
  const pathname = page[2] ?? '/';
  const by = initiatorOrigin.toLowerCase();
  if (by === `chrome-extension://${targetId}`) return true;
  if (!plainPath(pathname)) return false;
  const openerId = EXTENSION.exec(by)?.[1];
  let site: URL | null = null;
  if (!openerId && (by.startsWith('http://') || by.startsWith('https://'))) {
    try {
      site = new URL(by);
    } catch {
      return false;
    }
  }
  if (!openerId && !site) return false;
  let list: unknown;
  try {
    list = (session.extensions.getExtension(targetId)?.manifest as { web_accessible_resources?: unknown } | undefined)?.web_accessible_resources;
  } catch {
    return false;
  }
  if (!Array.isArray(list)) return false;
  const listed = (patterns: readonly unknown[]) => patterns.some((pattern) => typeof pattern === 'string' && matches(pattern, pathname));
  return (list as WebAccessible).some((entry) => {
    if (typeof entry === 'string') return listed([entry]);
    if (!entry || entry.use_dynamic_url || !Array.isArray(entry.resources) || !listed(entry.resources)) return false;
    if (openerId) return Array.isArray(entry.extension_ids) && (entry.extension_ids.includes('*') || entry.extension_ids.includes(openerId));
    return site !== null && Array.isArray(entry.matches) && entry.matches.some((pattern) => typeof pattern === 'string' && matchesSite(pattern, site));
  });
}

/**
 * The address, as it's to be opened, or null for one this page may not open: websites; pages of its own extension's; and
 * another's that its manifest lists for this one. Whose page it is comes from its main frame's origin, as the browser process
 * has it, never from what asks: a website in that window is no extension, and opens websites alone.
 */
export function openableFrom(contents: WebContents, address: string): string | null {
  let url: URL;
  let origin: string;
  try {
    url = new URL(address);
    origin = contents.mainFrame.origin;
  } catch {
    return null;
  }
  if (url.protocol === 'http:' || url.protocol === 'https:') return url.href;
  const openerId = EXTENSION.exec(origin)?.[1];
  const targetId = EXTENSION.exec(`${url.protocol}//${url.host}`)?.[1];
  if (!openerId || !targetId) return null;
  if (targetId === openerId) return url.href;
  const manifest = contents.session.extensions.getExtension(targetId)?.manifest as { web_accessible_resources?: unknown } | undefined;
  return isWebAccessible(manifest?.web_accessible_resources, url.pathname, openerId) ? url.href : null;
}
