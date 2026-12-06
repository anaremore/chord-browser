/**
 * When *Always* may be offered, and whether a site's *Always* is for the app that would open a link now (#899; S22's always.md). Pure:
 * the paths are the system's, resolved, as broker.ts has them.
 */
import { sep } from 'node:path';
import type { AppLinkAlways } from '@chord/core';
import type { Asker } from './asker';

/** On macOS, where an app may be one that *Always* opens (the checklist's A7): an Applications folder, by its own parts. */
export function inApplications(path: string, home: string, platform: NodeJS.Platform = process.platform, separator: string = sep): boolean {
  if (platform !== 'darwin') return true;
  const parts = path.split(separator);
  const under = (folder: string) => {
    const want = folder.split(separator);
    return parts.length > want.length && want.every((part, i) => parts[i] === part);
  };
  return [`${separator}Applications`, `${separator}System${separator}Applications`, `${home}${separator}Applications`].some(under);
}

/** The app that would open a link: its name on the card, and its path, resolved; null while that isn't known, or when there's none. */
export interface App {
  program: string;
  path: string | null;
}

/** Whether *Always* may be offered for a page's link to this app: a site on `https:` or this computer, one site all the way, the app's path known and (on macOS) in an Applications folder. Never for an address the person entered. */
export function mayOffer(asker: Asker | null, app: App, home: string, platform: NodeJS.Platform = process.platform, separator: string = sep): boolean {
  return Boolean(asker?.secure && asker.oneSite && app.path && inApplications(app.path, home, platform, separator));
}

/** Whether a site's *Always* is for this app now: the same name and the same resolved path, as well as all that offering it needs. */
export function fits(row: AppLinkAlways | undefined, asker: Asker | null, app: App, home: string, platform: NodeJS.Platform = process.platform, separator: string = sep): boolean {
  return Boolean(row && mayOffer(asker, app, home, platform, separator) && row.program === app.program && row.path === app.path);
}
