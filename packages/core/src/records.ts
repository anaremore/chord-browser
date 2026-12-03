/**
 * Your data's records (docs/decisions/S15-your-data.md §1, docs/data-format.md):
 * the one format export and sync share. A record names one thing (`type`,
 * `id`), the fields it sets, and their stamp (`at`, stamps.ts). History, the assistant
 * chats and icons are facts that never change once made, so theirs have none.
 *
 * Each type has a pair of codecs: model → record, and record → model, which
 * checks what it reads the way restore checks saved data. Only what S15 lists
 * goes in: never back/forward state, live state, a private window's chord,
 * the time a tab was last shown, an assistant chat's provider session, or anything
 * that's a path on this computer.
 */
import { neverSiteKey } from './control-tools';
import { generateKeyBetween } from 'fractional-indexing';
import { ASSISTANT_PROVIDERS, isAssistantScope, replyBlocks, type AssistantAttachment, type AssistantCitation, type AssistantImage, type AssistantMessage, type AssistantMessageBody, type AssistantThread } from './assistant';
import { routeKey } from './links';
import {
  DEFAULT_PROFILE,
  DEFAULT_SETTINGS,
  isPrivateProfile,
  MAX_ZOOM,
  MIN_ZOOM,
  type Chord,
  type ChordThemeSpec,
  type CustomTheme,
  type Favorite,
  type FolderNode,
  type LinkRoute,
  type PermissionDecision,
  type Section,
  type Settings,
  type SidebarNode,
  type SitePermission,
  type SitePermissions,
  type SplitNode,
  type TabNode,
  isId,
} from './model';
import { ARCHIVE_URL } from './idle';
import { cleanProxy, type ProxySettings } from './proxy';
import { validTheme } from './restore';
import type { Platform } from './shortcuts';
import { isStamp, rowStamp, compareStamps, type Stamp } from './stamps';

// Core compiles without DOM types; URL is a global in Node and every browser.
declare const URL: new (url: string) => { protocol: string; username: string; password: string; href: string };

export type RecordType =
  | 'chord'
  | 'folder'
  | 'tab'
  | 'split'
  | 'favorite'
  | 'theme'
  | 'settings'
  | 'route'
  | 'effects'
  | 'icon'
  | 'zoom'
  | 'permission'
  | 'page'
  | 'thread'
  | 'message'
  | 'image'
  /** Sync's: a computer's name, system and Chord (S15 §6). Never in an export. */
  | 'device';

export const RECORD_TYPES: readonly RecordType[] = ['chord', 'folder', 'tab', 'split', 'favorite', 'theme', 'settings', 'route', 'effects', 'icon', 'zoom', 'permission', 'page', 'thread', 'message', 'image', 'device'];

/** One line of a file: one thing, the fields this line sets, and (setup only) their stamp. Fields it doesn't list keep their values. */
export interface DataRecord {
  /** A string: a newer Chord's types are kept and passed over, never refused. */
  type: string;
  id: string;
  at?: Stamp;
  set: Record<string, unknown>;
}

/** Where a sidebar node is: one field, so a merge can't leave a tab half-moved. */
interface RecordPos {
  chord: string;
  section: Section;
  parent: string | null;
  rank: string;
}

/** The longest id any record has (a page's is its address). */
const MAX_ID = 32_768;

/** Whether a parsed line is shaped like a record: a type, an id, fields, and a stamp if it has one. What the type means isn't checked. */
export function isDataRecord(raw: unknown): raw is DataRecord {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const r = raw as Record<string, unknown>;
  if (typeof r['type'] !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(r['type'])) return false;
  if (typeof r['id'] !== 'string' || r['id'].length === 0 || r['id'].length > MAX_ID) return false;
  if (!r['set'] || typeof r['set'] !== 'object' || Array.isArray(r['set'])) return false;
  return r['at'] === undefined || isStamp(r['at']);
}

/* ---------- Checks for what's read ---------- */

const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max ? v : null);
const time = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null);
/**
 * A place in an order the sidebar can put things before and after
 * (fractional-indexing's key): one that isn't would throw the next time
 * something's placed beside it (a chord made after it), so a file or another
 * computer can't put one here.
 */
const isRank = (v: unknown): v is string => {
  if (typeof v !== 'string' || v.length === 0 || v.length > 200) return false;
  try {
    generateKeyBetween(v, null);
    return true;
  } catch {
    try {
      generateKeyBetween(null, v);
      return true;
    } catch {
      return false;
    }
  }
};

/** A place after every rank Chord makes (`generateKeyBetween` gets to `y…` only after millions): what a chord without one sorts as. */
export const LAST_RANK = `y${'0'.repeat(25)}`;
const isWebUrl = (v: unknown): v is string => typeof v === 'string' && v.length <= MAX_ID && /^https?:\/\/[^\s/]/i.test(v);
const record = (type: RecordType, id: string, set: Record<string, unknown>, at?: Stamp): DataRecord => (at ? { type, id, at, set } : { type, id, set });

/** A chord's colors, as one field. */
function chordThemeOf(theme: ChordThemeSpec): Record<string, unknown> {
  return { stops: theme.stops.map(({ l, c, h }) => ({ l, c, h })), grain: theme.grain, appearance: theme.appearance, ...(theme.themeId ? { themeId: theme.themeId } : {}) };
}

function chordThemeFrom(raw: unknown): ChordThemeSpec | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = raw as Record<string, unknown>;
  // Stops and grain are checked as a custom theme's are.
  const colors = validTheme({ id: 'chord', name: '', stops: t['stops'], grain: t['grain'] });
  const appearance = t['appearance'];
  if (!colors || (appearance !== 'light' && appearance !== 'dark' && appearance !== 'auto')) return null;
  const themeId = text(t['themeId'], 100);
  return { stops: colors.stops, grain: colors.grain, appearance, ...(themeId ? { themeId } : {}) };
}

/**
 * A proxy as a file holds it: one Chord can use (core's cleanProxy), and never
 * a password, not even one in a configuration file's address. Null for one
 * that can't be used.
 */
function exportedProxy(value: unknown): ProxySettings | null {
  const proxy = cleanProxy(value);
  if (!proxy?.pac || proxy.pac.startsWith('data:')) return proxy;
  const url = new URL(proxy.pac);
  if (!url.username && !url.password) return proxy;
  url.username = '';
  url.password = '';
  return { ...proxy, pac: url.href } as ProxySettings;
}

/** Where a tab read from a file may be: a web page, or Chord's archive page. The reducer checks an import's tabs with it again. */
export const isTabUrl = (v: unknown): v is string => isWebUrl(v) || (typeof v === 'string' && v.startsWith(ARCHIVE_URL));

/* ---------- Setup ---------- */

/**
 * A chord, with whether it keeps its own sign-ins (`profile`) and its own
 * proxy (`proxy`, null for the proxy for every chord). A private window's
 * chord is never a record. The proxy is exported, never synced: it's about
 * the network this computer is on (S15 §1, §11).
 */
export function chordRecord(chord: Chord, at: Stamp): DataRecord | null {
  if (chord.private) return null;
  return record(
    'chord',
    chord.id,
    { name: chord.name, icon: chord.icon, theme: chordThemeOf(chord.theme), rank: chord.rank, profile: chord.profileId, created: chord.createdAt, proxy: chord.proxy ? exportedProxy(chord.proxy) : null },
    at,
  );
}

export function chordFromRecord(r: DataRecord): Chord | null {
  const s = r.set;
  const name = text(s['name'], 200);
  const icon = text(s['icon'], 64);
  const theme = chordThemeFrom(s['theme']);
  // Its own sign-ins, or everyone's; never a private window's, which only a private window has.
  const profile = s['profile'] === DEFAULT_PROFILE || (isId(s['profile']) && !isPrivateProfile(s['profile'])) ? (s['profile'] as string) : null;
  if (r.type !== 'chord' || !isId(r.id) || name === null || icon === null || !theme || !isRank(s['rank']) || !profile) return null;
  // As restore does: a proxy of its own only with sign-ins of its own, and only one that can be used.
  const proxy = profile !== DEFAULT_PROFILE && s['proxy'] ? cleanProxy(s['proxy']) : null;
  return { id: r.id, profileId: profile, name, icon, theme, rank: s['rank'], createdAt: time(s['created']) ?? 0, ...(proxy ? { proxy } : {}) };
}

const posOf = (node: SidebarNode): RecordPos => ({ chord: node.chordId, section: node.section, parent: node.parentId, rank: node.rank });

function posFrom(raw: unknown): RecordPos | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  if (!isId(p['chord']) || (p['section'] !== 'pinned' && p['section'] !== 'today') || !isRank(p['rank'])) return null;
  if (p['parent'] !== null && !isId(p['parent'])) return null;
  return { chord: p['chord'], section: p['section'], parent: p['parent'] as string | null, rank: p['rank'] };
}

/**
 * A folder, tab or split. A tab's icon is an `icon` record's id (`iconId`),
 * or null. Never its back/forward history, when it was last shown, or
 * anything live: a tab comes back at its address, unloaded.
 */
export function nodeRecord(node: SidebarNode, at: Stamp, icon: string | null = null): DataRecord {
  const pos = posOf(node);
  switch (node.kind) {
    case 'folder':
      return record('folder', node.id, { pos, title: node.title, collapsed: node.collapsed, created: node.createdAt }, at);
    case 'split':
      return record('split', node.id, { pos, direction: node.direction, sizes: [...node.sizes], created: node.createdAt }, at);
    case 'tab':
      return record(
        'tab',
        node.id,
        { pos, url: node.url, pinnedUrl: node.pinnedUrl, title: node.title, customTitle: node.customTitle, icon, muted: Boolean(node.muted), created: node.createdAt },
        at,
      );
  }
}

/**
 * A folder, tab or split read back, with a tab's icon id for the caller to
 * find among the icon records (they come later in a file). It arrives
 * unloaded: `now` is when it was last shown.
 */
export function nodeFromRecord(r: DataRecord, now: number): { node: SidebarNode; icon: string | null } | null {
  const s = r.set;
  const pos = posFrom(s['pos']);
  if (!isId(r.id) || !pos) return null;
  const base = { id: r.id, chordId: pos.chord, parentId: pos.parent, rank: pos.rank, createdAt: time(s['created']) ?? 0 };
  if (r.type === 'folder') {
    const title = text(s['title'], 1000);
    if (title === null || pos.section !== 'pinned') return null;
    const folder: FolderNode = { ...base, kind: 'folder', section: 'pinned', title, collapsed: s['collapsed'] === true };
    return { node: folder, icon: null };
  }
  if (r.type === 'split') {
    const sizes = Array.isArray(s['sizes']) ? s['sizes'].filter((x): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0 && x < 1) : [];
    const split: SplitNode = { ...base, kind: 'split', section: pos.section, direction: s['direction'] === 'column' ? 'column' : 'row', sizes };
    return { node: split, icon: null };
  }
  if (r.type !== 'tab') return null;
  const url = s['url'];
  const title = text(s['title'], 10_000);
  if (!isTabUrl(url) || title === null) return null;
  const pinnedUrl = pos.section === 'pinned' && isTabUrl(s['pinnedUrl']) ? s['pinnedUrl'] : null;
  const tab: TabNode = {
    ...base,
    kind: 'tab',
    section: pos.section,
    url,
    title,
    pinnedUrl,
    customTitle: text(s['customTitle'], 1000),
    favicon: null,
    lastActiveAt: now,
    ...(s['muted'] === true ? { muted: true } : {}),
  };
  return { node: tab, icon: typeof s['icon'] === 'string' && isIconId(s['icon']) ? s['icon'] : null };
}

/** `chord`: the chord it belongs to, or null for one in every chord's row (an older Chord, which doesn't know the field, shows every one in every chord). */
export function favoriteRecord(favorite: Favorite, at: Stamp, icon: string | null = null): DataRecord {
  return record('favorite', favorite.id, { url: favorite.url, title: favorite.title, icon, rank: favorite.rank, created: favorite.createdAt, chord: favorite.chordId ?? null }, at);
}

export function favoriteFromRecord(r: DataRecord): { favorite: Favorite; icon: string | null } | null {
  const s = r.set;
  const title = text(s['title'], 1000);
  if (r.type !== 'favorite' || !isId(r.id) || !isWebUrl(s['url']) || title === null || !isRank(s['rank'])) return null;
  return {
    favorite: { id: r.id, url: s['url'], title, favicon: null, rank: s['rank'], createdAt: time(s['created']) ?? 0, ...(isId(s['chord']) ? { chordId: s['chord'] } : {}) },
    icon: typeof s['icon'] === 'string' && isIconId(s['icon']) ? s['icon'] : null,
  };
}

/** A theme you made: a record of its own, so two computers that each add one keep both. */
export function themeRecord(theme: CustomTheme, at: Stamp): DataRecord {
  return record('theme', theme.id, { name: theme.name, stops: theme.stops.map(({ l, c, h }) => ({ l, c, h })), grain: theme.grain }, at);
}

export function themeFromRecord(r: DataRecord): CustomTheme | null {
  return r.type === 'theme' && isId(r.id) ? validTheme({ id: r.id, name: r.set['name'], stops: r.set['stops'], grain: r.set['grain'] }) : null;
}

export function routeRecord(route: LinkRoute, at: Stamp): DataRecord {
  return record('route', route.host, { chord: route.chordId, created: route.createdAt }, at);
}

export function routeFromRecord(r: DataRecord): LinkRoute | null {
  if (r.type !== 'route' || routeKey(r.id) !== r.id || !isId(r.set['chord'])) return null;
  return { host: r.id, chordId: r.set['chord'], createdAt: time(r.set['created']) ?? 0 };
}

/** Page zoom you chose for a site, by host. Exported, never synced: it depends on the display. */
export function zoomRecord(host: string, factor: number, at: Stamp): DataRecord {
  return record('zoom', host, { factor }, at);
}

export function zoomFromRecord(r: DataRecord): { host: string; factor: number } | null {
  const factor = r.set['factor'];
  if (r.type !== 'zoom' || !/^[a-z0-9.:[\]-]{1,300}$/.test(r.id) || typeof factor !== 'number' || !(factor >= MIN_ZOOM && factor <= MAX_ZOOM)) return null;
  return { host: r.id, factor };
}

const PERMISSIONS: readonly SitePermission[] = ['camera', 'microphone', 'location', 'notifications', 'clipboard-read'];

/** A site's remembered decisions, one field each. Exported, never synced; an import takes only `block` (S15 §5). */
export function permissionRecord(origin: string, decisions: SitePermissions[string], at: Stamp): DataRecord | null {
  const set: Record<string, PermissionDecision> = {};
  for (const permission of PERMISSIONS) {
    const decision = decisions[permission];
    if (decision === 'allow' || decision === 'block') set[permission] = decision;
  }
  return Object.keys(set).length > 0 ? record('permission', origin, set, at) : null;
}

export function permissionFromRecord(r: DataRecord): { origin: string; decisions: SitePermissions[string] } | null {
  if (r.type !== 'permission' || !/^https?:\/\/[^\s/]+$/.test(r.id)) return null;
  const decisions: SitePermissions[string] = {};
  for (const permission of PERMISSIONS) {
    const decision = r.set[permission];
    if (decision === 'allow' || decision === 'block') decisions[permission] = decision;
  }
  return Object.keys(decisions).length > 0 ? { origin: r.id, decisions } : null;
}

/* ---------- Settings ---------- */

/**
 * How each setting travels (S15 §1, "Which settings travel"):
 * - `sync`: exported and synced.
 * - `export`: exported, so a restore brings it back, but never synced: it's
 *   about the network this computer is on (the proxy).
 * - `computer`: neither, it's about this computer (its display, how Chord
 *   was installed, the window sizes you left).
 * - `once`: neither, a one-time flag.
 * - `records`: moved out, into records of their own (themes).
 * - `family`: keyboard shortcuts, per OS family (`shortcuts.mac`, `shortcuts.other`).
 * Typed by every key of Settings, so a new setting doesn't build until it says how it travels.
 */
export type SettingTravel = 'sync' | 'export' | 'computer' | 'once' | 'records' | 'family';

export const SETTING_TRAVEL: Record<keyof Settings, SettingTravel> = {
  searchEngine: 'sync',
  searchSuggestions: 'sync',
  motion: 'sync',
  colorScheme: 'sync',
  interface: 'sync',
  uiScale: 'computer',
  themes: 'records',
  extensionButtons: 'sync',
  checkForUpdates: 'computer',
  agentsEnabled: 'computer',
  agentsAllowed: 'computer',
  separateSignIns: 'sync',
  onboarded: 'once',
  archiveAfter: 'sync',
  sleepTabs: 'sync',
  autoPip: 'sync',
  autoPipDefaultOff: 'once',
  pagePreviews: 'sync',
  presentingHidesSidebar: 'sync',
  sidebarPeek: 'sync',
  tabReloadButton: 'sync',
  navButtonsByAddress: 'sync',
  keepScreenshots: 'sync',
  shortcuts: 'family',
  spellcheck: 'sync',
  googleFree: 'sync',
  safeBrowsing: 'sync',
  safeBrowsingAsked: 'sync',
  adBlocking: 'sync',
  tabCounts: 'sync',
  assistant: 'sync',
  externalLinks: 'sync',
  miniWindowSize: 'computer',
  reader: 'sync',
  effects: 'sync',
  devtools: 'computer',
  proxy: 'export',
  encryptExports: 'sync',
  passwords: 'sync',
};

/**
 * Settings whose parts are fields of their own, with dotted names
 * (`adBlocking.offSites`): the groups a settings change merges into part by
 * part. A setting that's replaced whole (the proxy, a list) is one field.
 */
const GROUPS = ['motion', 'interface', 'spellcheck', 'adBlocking', 'tabCounts', 'assistant', 'reader', 'effects', 'passwords'] as const;
type Group = (typeof GROUPS)[number];
/**
 * Parts of a group that stay on this computer: the assistant's app and model
 * depend on which CLI is installed here; when passwords lock is a security
 * setting of each computer's (*Never* on one mustn't stop locking on the others).
 */
const NOT_EXPORTED: Partial<Record<Group, readonly string[]>> = { assistant: ['provider', 'model', 'acting', 'actSites'], passwords: ['lockAfter'] };

const isGroup = (key: string): key is Group => (GROUPS as readonly string[]).includes(key);

/**
 * The per-chord switches (#495): where passwords are on despite a password manager or off by hand, and where the
 * assistant is off. Settings keeps each as a list; they travel one field per chord (`passwords.chord.<id>`: `'on'`,
 * `'off'`, or `null` for the rule; `assistant.chordOff.<id>`: `true`, or `null`), each with its own stamp, so a switch
 * flipped on one computer never undoes another chord's flipped on another. A list field (`passwords.offChords`), as an
 * older Chord or an older file has it, is still read, but a chord's own field (a value, or null for the rule) always
 * masks the list for that chord, whatever the stamps: an older computer's whole-list write never undoes a flip made on
 * an updated one (#507 r1, the planner's call). The other way, an older computer doesn't see an updated one's flips
 * until it's updated too.
 */
const PASSWORD_CHORD = 'passwords.chord.';
const ASSISTANT_CHORD_OFF = 'assistant.chordOff.';
const CHORD_LIST_PARTS: Partial<Record<Group, readonly string[]>> = { passwords: ['onChords', 'offChords'], assistant: ['offChords'] };
const CHORD_LISTS: ReadonlySet<string> = new Set(['passwords.onChords', 'passwords.offChords', 'assistant.offChords']);
/** A per-chord switch's field, or a list field an older Chord wrote for them. */
export const isChordSwitchField = (name: string): boolean => name.startsWith(PASSWORD_CHORD) || name.startsWith(ASSISTANT_CHORD_OFF) || CHORD_LISTS.has(name);
/** The chord a per-chord switch's field is for, or null for any other field. */
export const chordOfSwitchField = (name: string): string | null =>
  name.startsWith(PASSWORD_CHORD) ? name.slice(PASSWORD_CHORD.length) || null : name.startsWith(ASSISTANT_CHORD_OFF) ? name.slice(ASSISTANT_CHORD_OFF.length) || null : null;
/** For an older Chord's list field, the per-chord field each of its chords travels in now; null for any other field. */
export const chordListField = (name: string): ((chordId: string) => string) | null =>
  name === 'passwords.onChords' || name === 'passwords.offChords' ? passwordChordField : name === 'assistant.offChords' ? assistantChordOffField : null;
/** The field a chord's passwords switch travels in, and the assistant's. */
export const passwordChordField = (chordId: string): string => `${PASSWORD_CHORD}${chordId}`;
const assistantChordOffField = (chordId: string): string => `${ASSISTANT_CHORD_OFF}${chordId}`;
const chordIds = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.length > 0 && v.length <= 100) : []);

/**
 * The assistant's *Never read* list (#736): each site is a field of its own (`assistant.neverSite.<site>`: the entry as it's
 * written, or `null` once it's taken off), with its own stamp, so a site put on the list on one computer is never dropped by a
 * change to the list on another, and one taken off is taken off everywhere. The whole list goes along as it always did
 * (`assistant.neverSites`), for an older Chord and whatever else reads a file. Here it counts only for a site with no field of
 * its own, so an older Chord can add to the list but not take off what an updated one put on. The other way to be wrong
 * would be a site read again without anyone asking for it.
 */
const NEVER_SITE = 'assistant.neverSite.';
const NEVER_LIST = 'assistant.neverSites';
/** The longest entry that travels. */
const NEVER_ENTRY_MAX = 500;
/** The longest site that has a field of its own: sync keeps no field with a longer name (SYNC_LIMITS.fieldName). A longer one is only in the list. */
const NEVER_KEY_MAX = 100 - NEVER_SITE.length;
const neverSiteField = (entry: string): string | null => {
  const key = neverSiteKey(entry);
  return key.length <= NEVER_KEY_MAX ? `${NEVER_SITE}${key}` : null;
};
const neverEntries = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= NEVER_ENTRY_MAX) : []);
/** A *Never read* site's field, or the whole list's. */
export const isNeverSiteField = (name: string): boolean => name === NEVER_LIST || (name.startsWith(NEVER_SITE) && name.length > NEVER_SITE.length && name.length <= NEVER_SITE.length + NEVER_KEY_MAX);
/** The field of each site in a list as a whole: what takes one off that only the list had. */
export const neverListFields = (name: string, value: unknown): string[] => (name === NEVER_LIST ? neverEntries(value).map(neverSiteField).filter((field) => field !== null) : []);

/** The *Never read* list that a settings record's fields mean, as it's written; null when they say nothing of it. */
function neverSitesOf(fields: Readonly<Record<string, unknown>>): string[] | null {
  const own = new Map<string, string | null>();
  for (const [name, value] of Object.entries(fields)) {
    if (name === NEVER_LIST || !isNeverSiteField(name)) continue;
    const key = name.slice(NEVER_SITE.length);
    // Kept, whatever it says, if it isn't taken off: an entry that isn't for this site is put down as the site.
    own.set(key, value === null || value === false ? null : typeof value === 'string' && value.length <= NEVER_ENTRY_MAX && neverSiteKey(value) === key ? value.trim() : key);
  }
  if (own.size === 0 && !(NEVER_LIST in fields)) return null;
  const out = new Map<string, string>();
  for (const entry of neverEntries(fields[NEVER_LIST])) {
    const key = neverSiteKey(entry);
    const mine = own.get(key);
    if (mine !== null && !out.has(key)) out.set(key, mine ?? entry.trim());
  }
  for (const [key, entry] of own) if (entry !== null && !out.has(key)) out.set(key, entry);
  return [...out.values()];
}

/** Whether two settings records' fields mean the same *Never read* sites, whichever way each says it. */
export function sameNeverSites(a: Readonly<Record<string, unknown>>, b: Readonly<Record<string, unknown>>): boolean {
  const keys = (fields: Readonly<Record<string, unknown>>) => new Set((neverSitesOf(fields) ?? []).map(neverSiteKey));
  const [mine, theirs] = [keys(a), keys(b)];
  return mine.size === theirs.size && [...mine].every((key) => theirs.has(key));
}

const groupParts = (group: Group): string[] => Object.keys(DEFAULT_SETTINGS[group]).filter((part) => !NOT_EXPORTED[group]?.includes(part) && !CHORD_LIST_PARTS[group]?.includes(part));
/** A Mac's shortcuts don't fit Windows or Linux, and the other way round. */
export const shortcutFamily = (platform: Platform): 'mac' | 'other' => (platform === 'darwin' ? 'mac' : 'other');

/**
 * One saved setting as a settings record's fields; null for one that doesn't
 * travel. `value` is as chord-data keeps it (JSON, unchecked): a reader of
 * the record checks it the way restore does.
 */
export function settingFields(key: string, value: unknown, platform: Platform): Record<string, unknown> | null {
  const travel = SETTING_TRAVEL[key as keyof Settings];
  if (key === 'proxy') {
    const proxy = exportedProxy(value);
    return proxy ? { proxy } : null;
  }
  if (travel === 'sync' || travel === 'export') {
    if (!isGroup(key)) return { [key]: value };
    if (!value || typeof value !== 'object') return null;
    const fields: Record<string, unknown> = {};
    for (const part of groupParts(key)) {
      const v = (value as Record<string, unknown>)[part];
      if (v !== undefined) fields[`${key}.${part}`] = v;
    }
    // The per-chord switches, one field each (#495): off wins where a chord is in both lists, as Settings reads them.
    const group = value as Record<string, unknown>;
    if (key === 'passwords') {
      for (const id of chordIds(group['onChords'])) fields[passwordChordField(id)] = 'on';
      for (const id of chordIds(group['offChords'])) fields[passwordChordField(id)] = 'off';
    } else if (key === 'assistant') {
      for (const id of chordIds(group['offChords'])) fields[assistantChordOffField(id)] = true;
      for (const entry of neverEntries(group['neverSites'])) {
        const field = neverSiteField(entry);
        if (field) fields[field] = entry.trim();
      }
    }
    return Object.keys(fields).length > 0 ? fields : null;
  }
  if (travel === 'family') return { [`shortcuts.${shortcutFamily(platform)}`]: value ?? {} };
  return null;
}

/**
 * The settings in records, as chord-data keeps them (by key, groups whole),
 * for restore's checks. Only this computer's family of shortcuts is read;
 * fields that aren't settings, or don't travel, are left out.
 */
export function settingsFromFields(fields: Record<string, unknown>, platform: Platform): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  // The per-chord switches (#495): the lists an older Chord wrote, then each chord's own field over them.
  const lists = new Map<string, Set<string>>();
  const switches: [string, unknown][] = [];
  for (const [name, value] of Object.entries(fields)) {
    if (CHORD_LISTS.has(name)) lists.set(name, new Set(chordIds(value)));
    else if (name.startsWith(PASSWORD_CHORD) || name.startsWith(ASSISTANT_CHORD_OFF)) switches.push([name, value]);
  }
  if (lists.size > 0 || switches.length > 0) {
    const on = lists.get('passwords.onChords') ?? new Set<string>();
    const off = lists.get('passwords.offChords') ?? new Set<string>();
    const assistantOff = lists.get('assistant.offChords') ?? new Set<string>();
    for (const [name, value] of switches) {
      if (name.startsWith(PASSWORD_CHORD)) {
        const id = name.slice(PASSWORD_CHORD.length);
        on.delete(id);
        off.delete(id);
        if (value === 'on') on.add(id);
        else if (value === 'off') off.add(id);
      } else {
        const id = name.slice(ASSISTANT_CHORD_OFF.length);
        if (value === true) assistantOff.add(id);
        else assistantOff.delete(id);
      }
    }
    const touched = (prefix: string, ...names: string[]) => switches.some(([name]) => name.startsWith(prefix)) || names.some((n) => lists.has(n));
    if (touched(PASSWORD_CHORD, 'passwords.onChords', 'passwords.offChords')) Object.assign((out['passwords'] ??= {}) as Record<string, unknown>, { onChords: [...on], offChords: [...off] });
    if (touched(ASSISTANT_CHORD_OFF, 'assistant.offChords')) Object.assign((out['assistant'] ??= {}) as Record<string, unknown>, { offChords: [...assistantOff] });
  }
  for (const [name, value] of Object.entries(fields)) {
    const dot = name.indexOf('.');
    const key = dot < 0 ? name : name.slice(0, dot);
    const part = dot < 0 ? null : name.slice(dot + 1);
    const travel = SETTING_TRAVEL[key as keyof Settings];
    if (travel === 'family') {
      if (part === shortcutFamily(platform)) out['shortcuts'] = value;
    } else if ((travel === 'sync' || travel === 'export') && isGroup(key) && part && groupParts(key).includes(part)) {
      ((out[key] ??= {}) as Record<string, unknown>)[part] = value;
    } else if ((travel === 'sync' || travel === 'export') && !isGroup(key) && part === null) {
      out[key] = value;
    }
  }
  const never = neverSitesOf(fields);
  if (never) ((out['assistant'] ??= {}) as Record<string, unknown>)['neverSites'] = never;
  return out;
}

/** A row of chord-data's `setting` table: one setting, as JSON, and when it last changed. */
export interface SettingRow {
  key: string;
  value: unknown;
  updatedAt: number;
}

/**
 * The settings record: one field per setting that travels. Settings changed
 * at different times carry different stamps, so it's one record per stamp,
 * oldest first (S15 §1). Themes become records of their own (`themeRecords`).
 */
export function settingsRecords(rows: readonly SettingRow[], device: string, platform: Platform): DataRecord[] {
  const byStamp = new Map<number, Record<string, unknown>>();
  for (const row of rows) {
    const fields = settingFields(row.key, row.value, platform);
    if (!fields) continue;
    const at = rowStamp(row.updatedAt, device)[0];
    byStamp.set(at, { ...byStamp.get(at), ...fields });
  }
  return [...byStamp]
    .map(([ms, set]) => record('settings', 'settings', set, rowStamp(ms, device)))
    .sort((a, b) => compareStamps(a.at!, b.at!));
}

/** The themes you made, from the `themes` setting's row: each one's record has that row's stamp. */
export function themeRecords(row: SettingRow | undefined, device: string): DataRecord[] {
  if (!row || !Array.isArray(row.value)) return [];
  return row.value.map(validTheme).filter((t): t is CustomTheme => t !== null).map((t) => themeRecord(t, rowStamp(row.updatedAt, device)));
}

/* ---------- Icons ---------- */

/** An icon's id: `sha256-` and the hex of its bytes' SHA-256, so the same picture is one record however many use it. */
export const iconId = (sha256Hex: string): string => `sha256-${sha256Hex}`;
export const isIconId = (value: string): boolean => /^sha256-[0-9a-f]{64}$/.test(value);

/** The icons Chord keeps are small: anything bigger isn't one. */
const MAX_ICON_BASE64 = 1_400_000;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** An icon some record above uses: its type and its bytes, in base64. */
export function iconRecord(icon: { id: string; mime: string; data: string }): DataRecord {
  return record('icon', icon.id, { mime: icon.mime, data: icon.data });
}

export function iconFromRecord(r: DataRecord): { id: string; mime: string; data: string } | null {
  const mime = text(r.set['mime'], 100);
  const data = text(r.set['data'], MAX_ICON_BASE64);
  if (r.type !== 'icon' || !isIconId(r.id) || !mime || !/^image\/[a-z0-9.+-]+$/.test(mime) || data === null || data.length % 4 !== 0 || !BASE64.test(data)) return null;
  return { id: r.id, mime, data };
}

/* ---------- History ---------- */

/** A page you visited: its address (the id), its title, every visit (ms, oldest first) and how often you typed it. */
export interface PageFacts {
  url: string;
  title: string;
  visits: number[];
  typed: number;
}

export function pageRecord(page: PageFacts): DataRecord {
  return record('page', page.url, { title: page.title, visits: [...page.visits].sort((a, b) => a - b), typed: page.typed });
}

export function pageFromRecord(r: DataRecord): PageFacts | null {
  const title = text(r.set['title'], 10_000) ?? '';
  const visits = Array.isArray(r.set['visits']) ? r.set['visits'].filter((v): v is number => time(v) !== null && v > 0) : [];
  const typed = time(r.set['typed']) ?? 0;
  if (r.type !== 'page' || !isWebUrl(r.id) || visits.length === 0) return null;
  return { url: r.id, title, visits: visits.sort((a, b) => a - b), typed };
}

/* ---------- Assistant ---------- */

/** A chat, without its provider session: that's the CLI's own cache, and an imported chat starts a new one. */
export function threadRecord(thread: AssistantThread): DataRecord {
  return record('thread', thread.id, {
    chord: thread.chordId,
    title: thread.title,
    provider: thread.provider,
    model: thread.model,
    scope: thread.scope,
    created: thread.createdAt,
    updated: thread.updatedAt,
    lastUsed: thread.lastUsedAt,
  });
}

export function threadFromRecord(r: DataRecord): AssistantThread | null {
  const s = r.set;
  const title = text(s['title'], 1000);
  const created = time(s['created']);
  if (r.type !== 'thread' || !isId(r.id) || !isId(s['chord']) || title === null || created === null) return null;
  if (!ASSISTANT_PROVIDERS.includes(s['provider'] as AssistantThread['provider'])) return null;
  return {
    id: r.id,
    chordId: s['chord'],
    title,
    provider: s['provider'] as AssistantThread['provider'],
    model: text(s['model'], 100),
    providerSessionId: null,
    scope: isAssistantScope(s['scope']) ? s['scope'] : 'ask',
    createdAt: created,
    updatedAt: time(s['updated']) ?? created,
    lastUsedAt: time(s['lastUsed']) ?? created,
  };
}

const IMAGE_MIMES: readonly AssistantImage['mime'][] = ['image/jpeg', 'image/png', 'image/webp'];
const isImageId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{24}$/.test(v);

/** An image as a message names it: never where Codex saved its own copy, a path on this computer. */
function imageRef(image: AssistantImage): AssistantImage {
  return { id: image.id, mime: image.mime, width: image.width, height: image.height, ...(image.prompt ? { prompt: image.prompt } : {}) };
}

function imageRefFrom(raw: unknown): AssistantImage | null {
  if (!raw || typeof raw !== 'object') return null;
  const i = raw as Record<string, unknown>;
  const size = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 100_000 ? v : null);
  const width = size(i['width']);
  const height = size(i['height']);
  if (!isImageId(i['id']) || !IMAGE_MIMES.includes(i['mime'] as AssistantImage['mime']) || !width || !height) return null;
  const prompt = text(i['prompt'], 4000);
  return { id: i['id'], mime: i['mime'] as AssistantImage['mime'], width, height, ...(prompt ? { prompt } : {}) };
}

/**
 * A message's body as Chord stores it, less what's about this computer or
 * this moment: a citation's tab, a fill card's values (never saved anyway),
 * how many images a reply was still making, and Codex's own copy of one.
 */
function exportedBody(body: AssistantMessageBody): AssistantMessageBody {
  // As stored, which an older Chord may have written with less in it.
  switch (body.role) {
    case 'user':
      return { role: 'user', text: body.text, attachments: (body.attachments ?? []).map(({ ref, url, title }) => ({ ref, url, title })), ...(body.images ? { images: body.images.map(imageRef) } : {}) };
    case 'assistant': {
      const { making: _making, images, citations, ...rest } = body;
      return { ...rest, citations: (citations ?? []).map((c) => ({ ...c, tabId: null })), ...(images ? { images: images.map(imageRef) } : {}) };
    }
    case 'tool': {
      const { fill: _fill, ...rest } = body;
      return rest;
    }
    default:
      return body;
  }
}

export function messageRecord(message: AssistantMessage): DataRecord {
  return record('message', message.id, { thread: message.threadId, created: message.createdAt, body: exportedBody(message.body) });
}

const STATUSES = ['streaming', 'done', 'interrupted', 'error'] as const;
const DECISIONS = ['pending', 'once', 'thread', 'denied', 'expired'] as const;
/** A chat's handle for a tab ("t3"), as the assistant's citations and attachments name it. */
const isTabRef = (v: unknown): v is string => typeof v === 'string' && /^t\d{1,4}$/.test(v);
/** At most this many attachments, citations, images or targets in one message: far more than Chord ever writes. */
const MAX_PER_MESSAGE = 200;

/**
 * A body read back: each role's fields checked, every list and string within
 * what Chord itself writes; links that aren't http(s) are dropped, as they
 * would be on import (S15 §5), so a file's `javascript:` never becomes a link.
 */
function bodyFrom(raw: unknown): AssistantMessageBody | null {
  if (!raw || typeof raw !== 'object') return null;
  const b = raw as Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) ? v.slice(0, MAX_PER_MESSAGE) : []).filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object');
  const images = Array.isArray(b['images']) ? list(b['images']).map(imageRefFrom).filter((i): i is AssistantImage => i !== null) : null;
  switch (b['role']) {
    case 'user': {
      const value = text(b['text'], 200_000);
      if (value === null) return null;
      const attachments = list(b['attachments'])
        .filter((a) => isTabRef(a['ref']) && isWebUrl(a['url']) && text(a['title'], 10_000) !== null)
        .map((a): AssistantAttachment => ({ ref: a['ref'] as string, url: a['url'] as string, title: a['title'] as string }));
      return { role: 'user', text: value, attachments, ...(images ? { images } : {}) };
    }
    case 'assistant': {
      const value = text(b['text'], 400_000);
      if (value === null) return null;
      const citations = list(b['citations'])
        .filter((c) => Number.isInteger(c['n']) && (c['n'] as number) > 0 && isTabRef(c['ref']) && isWebUrl(c['url']) && text(c['title'], 10_000) !== null && text(c['quote'], 2000) !== null)
        .map((c): AssistantCitation => ({
          n: c['n'] as number,
          ref: c['ref'] as string,
          url: c['url'] as string,
          title: c['title'] as string,
          quote: c['quote'] as string,
          tabId: null,
          ...(Number.isInteger(c['page']) && (c['page'] as number) > 0 ? { page: c['page'] as number } : {}),
        }));
      const status = STATUSES.includes(b['status'] as (typeof STATUSES)[number]) ? (b['status'] as (typeof STATUSES)[number]) : 'done';
      const error = text(b['error'], 4000);
      // Where its updates start, kept only when well formed (a long acting turn's layout; none: one message, as before).
      const blocks = replyBlocks(b['blocks'], value.length);
      return { role: 'assistant', text: value, citations, status, ...(error ? { error } : {}), ...(images ? { images } : {}), ...(blocks ? { blocks } : {}) };
    }
    case 'tool': {
      const tool = text(b['tool'], 100);
      const summary = text(b['summary'], 4000);
      const detail = text(b['detail'], 20_000);
      // How many times a note was said (#395), only when it's sound.
      const times = b['times'];
      const counted = typeof times === 'number' && Number.isSafeInteger(times) && times > 1 ? { times } : {};
      // A tab's row of how many more notes came (#412): its count, only when it's sound.
      const more = b['more'];
      const mores = typeof more === 'number' && Number.isSafeInteger(more) && more > 0 ? { more } : {};
      return tool !== null && summary !== null && detail !== null ? { role: 'tool', tool, summary, detail, ok: b['ok'] === true, ...counted, ...mores } : null;
    }
    case 'approval': {
      const tool = text(b['tool'], 100);
      const description = text(b['description'], 4000);
      const target = Array.isArray(b['target']) ? b['target'].slice(0, MAX_PER_MESSAGE).filter((t): t is string => typeof t === 'string' && t.length <= 2000) : [];
      const decision = DECISIONS.includes(b['decision'] as (typeof DECISIONS)[number]) ? (b['decision'] as (typeof DECISIONS)[number]) : 'expired';
      return tool !== null && description !== null ? { role: 'approval', tool, description, target, decision } : null;
    }
    case 'divider': {
      const value = text(b['text'], 1000);
      return value === null ? null : { role: 'divider', text: value };
    }
    default:
      return null;
  }
}

export function messageFromRecord(r: DataRecord): AssistantMessage | null {
  const body = bodyFrom(r.set['body']);
  const created = time(r.set['created']);
  if (r.type !== 'message' || !isId(r.id) || !isId(r.set['thread']) || !body || created === null) return null;
  return { id: r.id, threadId: r.set['thread'], createdAt: created, body };
}

/** An image in a chat, with its bytes and (one you gave the assistant) its thumbnail, in base64. */
export function imageRecord(image: AssistantImage, data: string, thumb: string | null): DataRecord {
  return record('image', image.id, { mime: image.mime, width: image.width, height: image.height, data, thumb, prompt: image.prompt ?? null });
}

/** A line is at most 32 MB (S15 §5), and an image's bytes are nearly all of its line. */
const MAX_IMAGE_BASE64 = 32_000_000;

export function imageFromRecord(r: DataRecord): { image: AssistantImage; data: string; thumb: string | null } | null {
  const image = imageRefFrom({ ...r.set, id: r.id });
  const data = text(r.set['data'], MAX_IMAGE_BASE64);
  const thumb = text(r.set['thumb'], MAX_ICON_BASE64);
  if (r.type !== 'image' || !image || !data || data.length % 4 !== 0 || !BASE64.test(data)) return null;
  return { image, data, thumb: thumb && thumb.length % 4 === 0 && BASE64.test(thumb) ? thumb : null };
}
