/**
 * #607: whether a tab being acted in shares a site, or a renderer process, with any page it can reach.
 *
 * Pages opened from one another (a tab's popup, a window it opened, a window *its* page opened in turn) stay in one
 * browsing context group: a page can script any of them of its own site through `opener`, a `window.open` handle or
 * `open('', name)`, and a request it starts there goes out from that page, never through the acted tab's hold. Which pages
 * those are is #605's record (tabs.ts' `openedBy`, through closed ones and whatever a page does to `window.opener`), its
 * whole group (`relatedGroup`: siblings too), handed in by tabs.ts as it loads (setReachGroup).
 *
 * A member conflicts with the acted tab when any of its frames is of the same site as any frame of the acted tab
 * (`frames[0].fetch` reaches a frame; the acted tab's own frame may be what opened the member: a pay button's frame and
 * its popup), or shares a renderer process with one of them (`document.domain` under `Origin-Agent-Cluster: ?0`, and
 * anything told apart only by that: fail closed). Opus's B2 on #607.
 */
import type { WebContents } from 'electron';
import type * as PasswordSites from '@chord/core/password-sites';

/**
 * The Public Suffix List, loaded only once a lease is asked for (beginUserAction awaits reachReady), never at launch, as
 * tabs.ts loads it for icons. Not loaded (it failed): no site is known, and any company counts (fail closed).
 */
let sitesModule: typeof PasswordSites | null = null;
let sitesLoading: Promise<void> | null = null;
export function reachReady(): Promise<void> {
  return (sitesLoading ??= import('@chord/core/password-sites').then(
    (m) => void (sitesModule = m),
    () => undefined,
  ));
}

/**
 * The pages a page can reach (tabs.ts' relatedGroup), itself left out. Unset till tabs.ts hands it in: no group is known
 * then, and every page counts as reaching one (fail closed, #610 r1, Opus's N4).
 */
let groupOf: ((contents: WebContents) => WebContents[]) | null = null;
export function setReachGroup(group: (contents: WebContents) => WebContents[]): void {
  groupOf = group;
}

/** The live pages this one can reach (or could, through a page since closed), itself left out; null if none can be known. */
export function reachMembers(contents: WebContents): WebContents[] | null {
  if (!groupOf) return null;
  return groupOf(contents).filter((c) => c !== contents && !c.isDestroyed());
}

/** A web address's site (its registrable domain, private suffixes counted), or null for anything but http and https. */
export function reachSiteOf(url: string): string | null {
  return sitesModule && /^https?:/i.test(url) ? sitesModule.loginSite(url) : null;
}

/** Whether a site can be known for this address: an http or https one with no site list (it didn't load) can't. */
export function reachSiteKnown(url: string): boolean {
  return Boolean(sitesModule) || !/^https?:/i.test(url);
}

/** A frame as read: its site (by its own origin: an about:blank frame has its parent's), process and address. */
interface FrameRead {
  site: string | null;
  processId: number;
  url: string;
  main: boolean;
}

/**
 * Every frame of the contents, read at once, or null if any of it can't be read (fail closed, #610 r1, Opus's N3: a
 * frame gone while it's read throws).
 */
function readFrames(contents: WebContents): FrameRead[] | null {
  try {
    if (contents.isDestroyed()) return null;
    const main = contents.mainFrame;
    return main.framesInSubtree.map((f) => ({ site: f.origin && f.origin !== 'null' ? reachSiteOf(f.origin) : null, processId: f.processId, url: f.url, main: f === main }));
  } catch {
    return null;
  }
}

/**
 * Each page's navigations under way (#610 r1, Fable's B4): their addresses, per frame, from their start (and each
 * redirect) till the page stops loading. A page's site is its frames' and these: a member's navigation into the acted
 * tab's site that started before the lease commits during it, never asked again (tabs.ts keeps this:
 * guardRelatedNavigations).
 */
const pending = new WeakMap<WebContents, Map<number, string>>();
export function reachPending(contents: WebContents, frame: number, url: string): void {
  let mine = pending.get(contents);
  if (!mine) pending.set(contents, (mine = new Map()));
  mine.set(frame, url);
}

/** A navigation under way whose document's site can't be known (#610 r2, Fable's S1): it counts as any (fail closed). */
const UNKNOWN = 'chord-reach:unknown';

/**
 * The address a navigation's document will have its origin by (#610 r2, Fable's S1): a `blob:` its inner address (its
 * creator's); any `about:` address (`about:blank`, `about:srcdoc`, `about:blank/` and the like: #610 r3, Opus's (a)) the
 * origin of the frame that started it, or, if that can't be read (none given: it may have gone first), unknown, which
 * counts as any site. Anything else as it is (`data:` is opaque: no site).
 */
export function reachAddress(url: string, initiator?: { readonly origin: string } | null): string {
  if (/^blob:/i.test(url)) return url.slice(5);
  if (!/^about:/i.test(url)) return url;
  try {
    const origin = initiator?.origin;
    return origin && origin !== 'null' ? origin : origin === 'null' ? 'about:blank' : UNKNOWN;
  } catch {
    return UNKNOWN;
  }
}

/** Whether an address (reachAddress') is one whose site can't be known: the gates refuse it (fail closed, #610 r3). */
export function reachUnknown(url: string): boolean {
  return url === UNKNOWN;
}

/** Whether a page has a navigation under way whose site can't be known (fail closed). */
const unknownPending = (contents: WebContents): boolean => [...(pending.get(contents)?.values() ?? [])].includes(UNKNOWN);
export function reachSettled(contents: WebContents): void {
  pending.delete(contents);
  starts.set(contents, 0);
}

/**
 * How many navigations have started in a page, in any frame, and not come: each has one start and at most one commit. One
 * that never commits (replaced by another, a download, its frame removed) stays until the page stops loading.
 */
const starts = new WeakMap<WebContents, number>();
export function navigationStarted(contents: WebContents): void {
  starts.set(contents, (starts.get(contents) ?? 0) + 1);
}
export function navigationCame(contents: WebContents): void {
  starts.set(contents, Math.max(0, (starts.get(contents) ?? 0) - 1));
}
/** Whether a navigation may be under way somewhere in a page. Not one that only fetches its pictures; a page never heard of, while it loads. */
export function navigationUnderWay(contents: WebContents): boolean {
  return Boolean(contents.isLoading?.()) && (starts.get(contents) ?? 1) > 0;
}

/** The sites of the contents' frames and of its navigations under way, or null if they can't be read (fail closed). */
export function reachSites(contents: WebContents): Set<string> | null {
  const frames = readFrames(contents);
  if (!frames || unknownPending(contents)) return null;
  const sites = new Set<string>();
  for (const f of frames) if (f.site) sites.add(f.site);
  for (const url of pending.get(contents)?.values() ?? []) {
    const site = reachSiteOf(url);
    if (site) sites.add(site);
  }
  return sites;
}

/** The page's address, or none if it can't be read. */
function urlOf(contents: WebContents): string {
  try {
    return contents.getURL();
  } catch {
    return '';
  }
}

/** A member the acted tab conflicts with: the member (none if no group can be known), the address of its frame that matched, and that frame's site. */
export interface ReachConflict {
  member: WebContents | null;
  /** The member's frame that matched: its address, and whether it's a frame inside the member's page. */
  url: string;
  inFrame: boolean;
  site: string | null;
  /** Whether it matched by site; else by a shared renderer process only, or it couldn't be told (fail closed). */
  bySite: boolean;
}

/**
 * The first member of the tab's group that shares a site, or a renderer process, with any of the tab's frames, or with
 * where the step is `going` (#610 r1, Fable's B2: the assistant's own back or navigate). Navigations under way count, on
 * both sides (Fable's B4).
 */
export function reachConflict(contents: WebContents, going?: string): ReachConflict | null {
  const members = reachMembers(contents);
  if (!members) return { member: null, url: '', inFrame: false, site: null, bySite: false };
  if (!members.length) return null;
  const mine = readFrames(contents);
  const sites = reachSites(contents);
  // The tab's own frames can't be read, or no site can be known (the list didn't load): any company counts (fail closed).
  if (!mine || !sites || !sitesModule) return { member: members[0]!, url: urlOf(members[0]!), inFrame: false, site: null, bySite: false };
  const goingSite = going ? reachSiteOf(going) : null;
  if (goingSite) sites.add(goingSite);
  const processes = new Set(mine.map((f) => f.processId));
  for (const member of members) {
    const theirs = readFrames(member);
    if (!theirs) return { member, url: urlOf(member), inFrame: false, site: null, bySite: false };
    for (const f of theirs) {
      if (f.site && sites.has(f.site)) return { member, url: f.url || urlOf(member), inFrame: !f.main, site: f.site, bySite: true };
      if (processes.has(f.processId)) return { member, url: f.url || urlOf(member), inFrame: !f.main, site: f.site, bySite: false };
    }
    for (const url of pending.get(member)?.values() ?? []) {
      if (url === UNKNOWN) return { member, url: urlOf(member), inFrame: false, site: null, bySite: false };
      const site = reachSiteOf(url);
      if (site && sites.has(site)) return { member, url, inFrame: false, site, bySite: true };
    }
  }
  return null;
}
