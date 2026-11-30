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
import type { WebContents, WebFrameMain } from 'electron';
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

/** The pages a page can reach (tabs.ts' relatedGroup), itself left out; none until tabs.ts hands it in. */
let groupOf: (contents: WebContents) => WebContents[] = () => [];
export function setReachGroup(group: (contents: WebContents) => WebContents[]): void {
  groupOf = group;
}

/** The live pages this one can reach (or could, through a page since closed), itself left out. */
export function reachMembers(contents: WebContents): WebContents[] {
  return groupOf(contents).filter((c) => c !== contents && !c.isDestroyed());
}

/** A web address's site (its registrable domain, private suffixes counted), or null for anything but http and https. */
export function reachSiteOf(url: string): string | null {
  return sitesModule && /^https?:/i.test(url) ? sitesModule.loginSite(url) : null;
}

/** Every frame of the contents, or null if they can't be read (fail closed). */
function framesOf(contents: WebContents): WebFrameMain[] | null {
  try {
    return contents.isDestroyed() ? null : contents.mainFrame.framesInSubtree;
  } catch {
    return null;
  }
}

const siteOfFrame = (f: WebFrameMain): string | null => (f.origin && f.origin !== 'null' ? reachSiteOf(f.origin) : null);

/** The sites of the contents' frames, by each frame's own origin (an about:blank frame has its parent's). */
export function reachSites(contents: WebContents): Set<string> {
  const sites = new Set<string>();
  for (const f of framesOf(contents) ?? []) {
    const site = siteOfFrame(f);
    if (site) sites.add(site);
  }
  return sites;
}

/** A member the acted tab conflicts with: the member, the address of its frame that matched, and that frame's site. */
export interface ReachConflict {
  member: WebContents;
  /** The member's frame that matched: its address, and whether it's a frame inside the member's page. */
  url: string;
  inFrame: boolean;
  site: string | null;
}

/** The first member of the tab's group that shares a site, or a renderer process, with any of the tab's frames. */
export function reachConflict(contents: WebContents): ReachConflict | null {
  const members = reachMembers(contents);
  if (!members.length) return null;
  const mine = framesOf(contents);
  // The tab's own frames can't be read, or no site can be known (the list didn't load): any company counts (fail closed).
  if (!mine || !sitesModule) return { member: members[0]!, url: members[0]!.getURL(), inFrame: false, site: null };
  const sites = reachSites(contents);
  const processes = new Set(mine.map((f) => f.processId));
  for (const member of members) {
    const theirs = framesOf(member);
    if (!theirs) return { member, url: member.getURL(), inFrame: false, site: null };
    for (const f of theirs) {
      const site = siteOfFrame(f);
      if ((site && sites.has(site)) || processes.has(f.processId)) return { member, url: f.url || member.getURL(), inFrame: f !== member.mainFrame, site };
    }
  }
  return null;
}
