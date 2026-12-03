/**
 * Counts on tabs (ARCHITECTURE.md §9, DESIGN.md §7.2): the number a page
 * gives itself with the web's Badging API (`navigator.setAppBadge`), the one
 * an installed web app shows on its icon. Telegram, WhatsApp and Slack set it
 * for unread messages. Chord shows each page's on its tab, and puts the total
 * on its own icon. A site's count can be hidden (an inbox's unread mail), or
 * every count with Settings → General.
 */
import { hostOf, routeHost } from './links';
import type { ChordId, LiveTab, NodeId, State, TabCountsSettings } from './model';
import { nodeOf } from './nodes';

/** What a tab shows: a number, a dot (the page set a badge with no number), or nothing. */
export type TabCount = number | 'dot' | null;

/** What a tab's row shows: its count, or that its page waits for your answer (#240), which matters more. */
export type RowMark = TabCount | 'asks';

/** A tab's mark on its row. `shown`: the tab is the one you're looking at, its question in front of you. */
export const rowMark = (live: Pick<LiveTab, 'badge' | 'asking'> | null | undefined, shown = false): RowMark => (live?.asking && !shown ? 'asks' : (live?.badge ?? null));

/** How many hosts counts can be hidden for. */
const MAX_COUNT_OFF_SITES = 500;

/** The biggest number shown; more reads "99+", as on an app's icon. */
const COUNT_SHOWN_MAX = 99;

/**
 * A page's badge, as Chord's page preload reports it: a whole number (0
 * clears it, as the Badging API says), 'dot' for `setAppBadge()` with no
 * number, or null for `clearAppBadge()`. Anything else (a page can't send
 * this directly, but a compromised renderer could) is undefined: ignored.
 */
export function pageBadge(raw: unknown): TabCount | undefined {
  if (raw === null || raw === 0) return null;
  if (raw === 'dot') return 'dot';
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) return undefined;
  return raw;
}

/** The host a count is hidden by: the page's own (`mail.google.com`, so Google Chat's still shows), without `www.`. */
export function countSite(input: string): string | null {
  const host = hostOf(input) ?? routeHost(input);
  if (!host || !/^[a-z0-9.-]+$/.test(host)) return null;
  return host.replace(/^www\./, '');
}

/** Whether a page's count shows: counts are on, and its host (or one it's under) isn't hidden. */
export function countShows(url: string, settings: TabCountsSettings): boolean {
  if (!settings.enabled) return false;
  const host = countSite(url);
  return !host || !settings.offSites.some((site) => host === site || host.endsWith(`.${site}`));
}

/** A list of hosts as saved: each one normalized, no repeats, at most MAX_COUNT_OFF_SITES. */
export function cleanCountSites(sites: readonly unknown[]): string[] {
  const out = new Set<string>();
  for (const site of sites) {
    const clean = typeof site === 'string' && site.length <= 300 ? countSite(site) : null;
    if (clean) out.add(clean);
    if (out.size >= MAX_COUNT_OFF_SITES) break;
  }
  return [...out];
}

/** Several tabs' counts as one (a closed folder, a split, the app's icon): their sum, or a dot if they only have dots. */
export function sumCounts(counts: Iterable<TabCount | undefined>): TabCount {
  let sum = 0;
  let dot = false;
  for (const count of counts) {
    if (count === 'dot') dot = true;
    else if (typeof count === 'number') sum += count;
  }
  return sum > 0 ? sum : dot ? 'dot' : null;
}

/** Several rows' marks as one (a closed folder, a split): a page asking first, else their counts. */
export function sumMarks(marks: readonly RowMark[]): RowMark {
  return marks.includes('asks') ? 'asks' : sumCounts(marks as readonly TabCount[]);
}

/** The count's text on a tab ("3", "99+"), empty for a dot. */
export function countText(count: RowMark): string {
  if (count === null || count === 'dot' || count === 'asks') return '';
  return count > COUNT_SHOWN_MAX ? `${COUNT_SHOWN_MAX}+` : String(count);
}

/** What a screen reader hears after the tab's name: "3 unread", "unread". */
export function unreadWords(count: RowMark): string {
  if (count === null) return '';
  if (count === 'asks') return 'waiting for your answer';
  return count === 'dot' ? 'unread' : `${count > COUNT_SHOWN_MAX ? `more than ${COUNT_SHOWN_MAX}` : count} unread`;
}

/**
 * The app icon's count: every site's, added up. A site open in several tabs
 * (Telegram twice) counts once, its highest, or two tabs of one inbox would
 * double its unread messages.
 */
export function appCount(state: Pick<State, 'live' | 'nodes'>): TabCount {
  const bySite = new Map<string, TabCount>();
  for (const [id, live] of Object.entries(state.live)) {
    if (live.badge === null) continue;
    const node = nodeOf(state, id);
    const site = (node?.kind === 'tab' && countSite(node.url)) || id;
    const was = bySite.get(site) ?? null;
    bySite.set(site, was === null || was === 'dot' ? live.badge : live.badge === 'dot' ? was : Math.max(was, live.badge));
  }
  return sumCounts(bySite.values());
}

/** The marks of the tabs inside a folder or a split, any depth down, as one: what it shows closed. */
export function countWithin(state: State, ancestorId: NodeId): RowMark {
  const counts: RowMark[] = [];
  for (const [id, live] of Object.entries(state.live)) {
    const mark = rowMark(live);
    if (mark === null) continue;
    for (let node = nodeOf(state, id); node?.parentId; node = nodeOf(state, node.parentId)) {
      if (node.parentId === ancestorId) {
        counts.push(mark);
        break;
      }
    }
  }
  return sumMarks(counts);
}

/** The chords with a tab showing a count, or waiting for your answer: the switcher marks them with a dot. */
export function chordsWithCounts(state: State): Set<ChordId> {
  const chords = new Set<ChordId>();
  for (const [id, live] of Object.entries(state.live)) {
    const node = nodeOf(state, id);
    if (rowMark(live) !== null && node) chords.add(node.chordId);
  }
  return chords;
}
