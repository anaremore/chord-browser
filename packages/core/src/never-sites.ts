/**
 * The assistant's *Never read* list as sync carries it (#736). It's one list in Settings, and each site on it is a record of
 * its own (type `never-read`, its id `neverSiteKey`), as the themes you make are: a site put on the list on one computer is never
 * dropped by a change to the list on another, and one taken off is taken off everywhere.
 *
 * The list goes along whole too, in the settings record, as it always did: an older Chord reads and writes only that. Beside
 * it goes a mark, in the same record, so that a list from an older Chord can be told from one whose sites have records:
 *
 * 1. A site with a live record is on the list, whatever a list says.
 * 2. A site whose record is gone is off it.
 * 3. An updated Chord that reads an older one's list writes the records it would have written (chord-data's `readOlderList`),
 *    with the list's own stamp: so every updated Chord writes the same ones, whichever reads it first. A site that was taken
 *    off is back if that list is no older than its taking off, or if that one's time hasn't come yet (a clock that's ahead).
 * 4. A change to the list on an updated Chord gives each site on it a record, and each one taken off.
 * 5. When the list itself no longer names the sites that it and the records mean together, an updated Chord writes it again
 *    (chord-data's `nameNeverSites`): an older one has nothing else to go by.
 *
 * Wherever it can't be known what someone wanted, a site stays on the list: one read again would be read without anyone
 * asking for it. So an older Chord can put a site on the list, and can't take one off that an updated one has read of.
 */
import { neverSiteKey } from './control-tools';
import type { Stamp } from './stamps';

/** The whole list's field in the settings record. */
export const NEVER_LIST = 'assistant.neverSites';
/** Beside it, with the same stamp, from a Chord that keeps a record for each site (`neverMark`). An older Chord's change to the list leaves it as it was. */
export const NEVER_MARK = 'assistant.neverSitesMark';

/** The longest entry sync takes, and so the longest a list can have. Settings takes 300 characters. */
export const NEVER_ENTRY_MAX = 500;
/** The most sites sync keeps, those taken off with them, and so the most a file brings the list to. */
export const NEVER_SITES_MAX = 10_000;

/** A list's entries, whoever wrote it. */
const entriesOf = (list: unknown): string[] => (Array.isArray(list) ? list.filter((v): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= NEVER_ENTRY_MAX).map((v) => v.trim()) : []);

/** The sites a list is for, each with the first entry that's for it. */
export function neverKeys(list: unknown): Map<string, string> {
  const out = new Map<string, string>();
  for (const entry of entriesOf(list)) {
    const key = neverSiteKey(entry);
    if (!out.has(key)) out.set(key, entry);
  }
  return out;
}

/**
 * The mark for a list: it changes whenever the list does, so the two are always written together (FNV-1a, 8 hex digits). Never
 * null: an older Chord then drops whatever other changes to the assistant's settings came with it.
 */
export function neverMark(list: unknown): string {
  let hash = 0x811c9dc5;
  for (const char of JSON.stringify(entriesOf(list))) hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, '0');
}

/** A site's record as sync has it. */
export interface NeverSite {
  id: string;
  /** The entry as it was written; the site itself if that isn't for this site. */
  entry: string;
  gone: boolean;
  /** When it was put on or taken off, the later of the two. */
  at: Stamp;
}

export const neverSiteOf = (id: string, entry: unknown, gone: unknown, at: Stamp): NeverSite => ({
  id,
  entry: typeof entry === 'string' && entry.length <= NEVER_ENTRY_MAX && entry.trim() ? entry.trim() : id,
  gone: gone === true,
  at,
});

/** The live records that keep a site on the list: its own, and any other whose entry is for it. Taking the site off takes them all. */
export const neverRecordsFor = (site: string, records: Iterable<NeverSite>): string[] => [...records].filter((r) => !r.gone && (r.id === site || neverSiteKey(r.entry) === site)).map((r) => r.id);

/** The list that the whole list and the sites' records mean together (rules 1 and 2). A site with no record yet counts as the list has it. */
export function neverSitesOf(list: unknown, records: Iterable<NeverSite>): string[] {
  const off = new Set<string>();
  const on = new Map<string, string>();
  for (const r of [...records].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (r.gone) off.add(r.id);
    else if (!on.has(neverSiteKey(r.entry))) on.set(neverSiteKey(r.entry), r.entry);
  }
  const out = new Set<string>();
  const had = new Set<string>();
  for (const entry of entriesOf(list)) {
    const key = neverSiteKey(entry);
    if (off.has(key) && !on.has(key)) continue;
    had.add(key);
    out.add(entry);
  }
  for (const [key, entry] of on) if (!had.has(key)) out.add(entry);
  return [...out];
}

/** Whether two lists are for the same sites, however they're written. */
export function sameNeverSites(a: unknown, b: unknown): boolean {
  const [mine, theirs] = [neverKeys(a), neverKeys(b)];
  return mine.size === theirs.size && [...mine.keys()].every((key) => theirs.has(key));
}

/** What a change to the list put on it and took off it, by site: what's written with it, so only that is stamped. */
export function neverChange(before: unknown, after: unknown): { added: string[]; removed: string[] } {
  const [was, is] = [neverKeys(before), neverKeys(after)];
  return { added: [...is.keys()].filter((key) => !was.has(key)), removed: [...was.keys()].filter((key) => !is.has(key)) };
}
