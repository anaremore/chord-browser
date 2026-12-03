/**
 * What a page in an extension's own window may have opened as a tab: its action's popup, or the small window it made
 * (`windows.create({ type: 'popup' })`). Chord opens the address itself, so Chromium never asks whether that page may have it:
 * it's asked here, as Chromium does for a page that opens one itself.
 */
import type { WebContents } from 'electron';

/** The manifest's list of pages others may open: by extension in Manifest V3, for everyone in Manifest V2. */
export type WebAccessible = readonly (string | { resources?: readonly string[]; extension_ids?: readonly string[]; use_dynamic_url?: boolean })[];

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
