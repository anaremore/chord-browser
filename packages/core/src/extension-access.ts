/**
 * What an extension asks for (S24): its manifest's lists read into sites and permissions, compared, and put into words. A subpath of
 * its own (`@chord/core/extension-access`), never in core's index: it carries the Public Suffix List, which no renderer needs.
 *
 * Each pattern is read into its parts and written out again from them, and that one text is what's shown, compared and given. One that
 * can't be read is kept as it's written, and is never dropped: it counts as a lot, and as new unless the very same text was agreed to.
 */
import { parse as parseDomain } from 'tldts';
import { NAMES, type Meaning } from './extension-permissions';

declare const URL: new (url: string) => { hostname: string };

/* ---------- Patterns ---------- */

/** A match pattern's parts. Its path counts for nothing: Chromium gives the whole site. */
export interface SitePattern {
  scheme: '*' | 'http' | 'https';
  /** As Chromium writes it: lowercase, `xn--…` for other letters. Empty for any. */
  host: string;
  /** And everything under it. */
  subdomains: boolean;
  /** `*` for any. */
  port: string;
}

const EVERY_SITE: SitePattern = { scheme: '*', host: '', subdomains: true, port: '*' };

/** The host as Chromium has it, or null for what isn't one: nothing that an address would read as something else (`good.example@evil.example`). */
function canonicalHost(host: string): string | null {
  // eslint-disable-next-line no-control-regex
  if (host === '' || /[\u0000- "#%/<>?@\\^`{|}\u007f]/.test(host) || (host.includes(':') && !/^\[[\da-f:.]+\]$/i.test(host)) || host.includes('*') || host.endsWith('.')) return null;
  try {
    return new URL(`http://${host}/`).hostname || null;
  } catch {
    return null;
  }
}

/** A pattern's parts; `file` for one of this computer's files, which gives nothing in Chord; null for one that can't be read. */
export function parsePattern(text: string): SitePattern | 'file' | null {
  if (text === '<all_urls>') return EVERY_SITE;
  const parts = /^([a-z*][a-z\d+.-]*):\/\/([^/]*)(\/.*)$/s.exec(text);
  if (!parts) return null;
  const [, scheme, authority] = parts as unknown as [string, string, string];
  if (scheme === 'file') return 'file';
  if (scheme !== '*' && scheme !== 'http' && scheme !== 'https') return null;
  const split = /^(\[[^\]]*\]|[^:]*)(?::(.*))?$/.exec(authority);
  if (!split) return null;
  const [, name, port = '*'] = split as unknown as [string, string, string | undefined];
  if (port !== '*' && !(/^\d{1,5}$/.test(port) && Number(port) <= 65535)) return null;
  if (name === '*') return { scheme, host: '', subdomains: true, port };
  const subdomains = name.startsWith('*.');
  const host = canonicalHost(subdomains ? name.slice(2) : name);
  return host === null ? null : { scheme, host, subdomains, port };
}

/** The pattern, from its parts: the one text that's compared, kept and given. */
export const writePattern = (p: SitePattern): string => `${p.scheme}://${p.host === '' ? '*' : `${p.subdomains ? '*.' : ''}${p.host}`}${p.port === '*' ? '' : `:${p.port}`}/*`;

const isAddress = (host: string) => host.startsWith('[') || /^\d+(\.\d+){3}$/.test(host);

/** Whether everything `b` covers, `a` does. */
function covers(a: SitePattern, b: SitePattern): boolean {
  if (a.scheme !== '*' && a.scheme !== b.scheme) return false;
  if (a.port !== '*' && a.port !== b.port) return false;
  if (a.host === '') return true;
  if (!a.subdomains) return !b.subdomains && a.host === b.host;
  return a.host === b.host || b.host.endsWith(`.${a.host}`);
}

/** Whether these patterns together cover it: `http:` and `https:` can come from two. */
const coveredBy = (patterns: readonly SitePattern[], b: SitePattern): boolean =>
  b.scheme === '*' ? (['http', 'https'] as const).every((scheme) => patterns.some((a) => covers(a, { ...b, scheme }))) : patterns.some((a) => covers(a, b));

/* ---------- What a manifest asks for ---------- */

/** What an extension asks for, or was agreed to: only what can be shown. Saved as it is, so each list is in order and has nothing twice. */
export interface ExtensionAccess {
  /** Sites, as `writePattern` writes them: its host permissions, and its content scripts', which give the same. */
  sites: string[];
  /** Patterns Chord can't read, as they're written. */
  unread: string[];
  /** Permissions that have a line of their own, or that Chord doesn't know. */
  permissions: string[];
  /** It has a page in DevTools, which can run scripts in the page you inspect. */
  devtools: boolean;
}

const sorted = (values: Iterable<string>) => [...new Set(values)].sort();
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
const looksLikePattern = (text: string) => text === '<all_urls>' || text.includes('://');

/** What its manifest requires. The whole of it: a list that isn't one gives nothing in Chromium either. */
export function requiredAccess(manifest: Readonly<Record<string, unknown>>): ExtensionAccess {
  const permissions = strings(manifest['permissions']);
  const scripts = Array.isArray(manifest['content_scripts']) ? (manifest['content_scripts'] as unknown[]) : [];
  return accessOf({
    // V2 has its sites among the permissions. V3's would be an unknown permission to Chromium: read as a site here, so it's never less than it looks.
    patterns: [...strings(manifest['host_permissions']), ...permissions.filter(looksLikePattern), ...scripts.flatMap((s) => strings((s as { matches?: unknown } | null)?.matches))],
    permissions: permissions.filter((p) => !looksLikePattern(p)),
    devtools: typeof manifest['devtools_page'] === 'string',
  });
}

/** Lists, as they come, read. */
export function accessOf({ patterns, permissions, devtools = false }: { patterns: readonly string[]; permissions: readonly string[]; devtools?: boolean }): ExtensionAccess {
  const sites: string[] = [];
  const unread: string[] = [];
  for (const text of patterns) {
    const pattern = parsePattern(text);
    if (pattern === null) unread.push(text);
    else if (pattern !== 'file') sites.push(writePattern(pattern));
  }
  return { sites: sorted(sites), unread: sorted(unread), permissions: sorted(permissions.filter((p) => meaningOf(p) !== 'quiet' && meaningOf(p) !== 'nothing')), devtools };
}

const read = (sites: readonly string[]): SitePattern[] => sites.map(parsePattern).filter((p): p is SitePattern => p !== null && p !== 'file');
const NONE: ExtensionAccess = { sites: [], unread: [], permissions: [], devtools: false };

/** What `asked` has that `agreed` doesn't, by meaning: less, or the same in other words, is nothing new. */
export function moreThan(agreed: ExtensionAccess, asked: ExtensionAccess): ExtensionAccess {
  const had = read(agreed.sites);
  const everywhere = coveredBy(had, EVERY_SITE);
  const shown = new Set(agreed.permissions.map(meaningOf));
  return {
    sites: asked.sites.filter((site) => !read([site]).every((p) => coveredBy(had, p))),
    unread: asked.unread.filter((text) => !agreed.unread.includes(text)),
    // One whose line is there already says nothing new (`tabs`, then `webNavigation`), nor one that every site gives anyway.
    permissions: asked.permissions.filter((name) => {
      const meaning = meaningOf(name);
      if (agreed.permissions.includes(name)) return false;
      return meaning === 'unknown' || typeof meaning === 'string' || !(shown.has(meaning) || (everywhere && meaning.withEverySite));
    }),
    devtools: asked.devtools && !agreed.devtools && !everywhere,
  };
}

export const isNothing = (access: ExtensionAccess): boolean => access.sites.length + access.unread.length + access.permissions.length === 0 && !access.devtools;

/** A saved one, or null for anything that isn't: never half of it. */
export function savedAccess(value: unknown): ExtensionAccess | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  const lists = [v['sites'], v['unread'], v['permissions']];
  if (!lists.every((list) => Array.isArray(list) && list.every((x) => typeof x === 'string')) || typeof v['devtools'] !== 'boolean') return null;
  const [sites, unread, permissions] = lists as [string[], string[], string[]];
  // Each has to be as this would write it.
  if (sites.some((site) => read([site]).map(writePattern)[0] !== site)) return null;
  return { sites: sorted(sites), unread: sorted(unread), permissions: sorted(permissions), devtools: v['devtools'] };
}

/* ---------- Words ---------- */

export type AccessIcon = 'site' | 'sign-in' | 'app' | 'bell' | 'tab' | 'extension' | 'block' | 'drive' | 'tools' | 'unknown';

/** One line of a card, or of Settings. */
export interface AccessLine {
  icon: AccessIcon;
  text: string;
  /** Quieter, under it. */
  detail: string | null;
  /** It's a lot: first, marked, and *no* is the highlighted button. */
  lot: boolean;
  /** Past the three that are named, the rest: each with what's to be said of it. */
  rest: string[];
}

function meaningOf(name: string): Meaning {
  return Object.hasOwn(NAMES, name) ? NAMES[name]! : 'unknown';
}

/** Another's text in a line of Chord's: one line, no characters that turn or hide it, cut. */
export function cleaned(text: string, max = 45): string {
  const plain = text
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const characters = [...plain];
  return characters.length > max ? `${characters.slice(0, max - 1).join('')}…` : plain;
}

/** A site's name: as Chromium has it, so one with other letters shows as `xn--…`. A long one is cut in its middle, never at its end, which says whose it is. */
function siteName(p: SitePattern): string {
  const host = p.host.length > 48 ? `${p.host.slice(0, 15)}…${p.host.slice(-32)}` : p.host;
  return `${host}${p.port === '*' ? '' : `:${p.port}`}${p.subdomains && !isAddress(p.host) ? ' and its subdomains' : ''}`;
}

/** `*://*.com/*`, `*://*.co.uk/*`: every site with that ending. `github.io` too, where each name is someone else's. */
const isEnding = (p: SitePattern) => p.subdomains && p.host !== '' && !isAddress(p.host) && parseDomain(p.host, { allowPrivateDomains: true }).publicSuffix === p.host;

const ONLY_OPEN = 'only over connections that aren’t secure';
const ALSO_OPEN = 'also over connections that aren’t secure';

/** Sites by name, the widest first and then in order, with how each is reached. The manifest's own order counts for nothing. */
function named(patterns: readonly SitePattern[]): { name: string; note: string | null }[] {
  const byName = new Map<string, { p: SitePattern; schemes: Set<string> }>();
  for (const p of patterns) {
    // One that another covers says nothing of its own.
    if (patterns.some((other) => other !== p && covers(other, p) && !(covers(p, other) && patterns.indexOf(other) > patterns.indexOf(p)))) continue;
    const entry = byName.get(siteName(p)) ?? { p, schemes: new Set() };
    for (const scheme of p.scheme === '*' ? ['http', 'https'] : [p.scheme]) entry.schemes.add(scheme);
    byName.set(siteName(p), entry);
  }
  const width = (p: SitePattern) => (p.subdomains ? p.host.split('.').length : 1000);
  return [...byName]
    .sort(([a, x], [b, y]) => width(x.p) - width(y.p) || (a < b ? -1 : 1))
    .map(([name, { schemes }]) => ({ name, note: schemes.has('http') ? (schemes.has('https') ? ALSO_OPEN : ONLY_OPEN) : null }));
}

/**
 * The lines for `access`, what's a lot first. `had`: what it already has, for a card that lists only what's new. If the new part makes it every site,
 * the line says so whole, never *every other site*.
 */
export function accessLines(access: ExtensionAccess, had: ExtensionAccess = NONE): AccessLine[] {
  const lines: AccessLine[] = [];
  const add = (icon: AccessIcon, text: string, lot: boolean, detail: string | null = null, rest: string[] = []) => void lines.push({ icon, text, detail, lot, rest });
  const sites = read(access.sites);
  const together = [...sites, ...read(had.sites)];
  const every = sites.length > 0 && (['https', 'http'] as const).filter((scheme) => together.some((p) => p.host === '' && (p.scheme === '*' || p.scheme === scheme)));
  if (every && every.length > 0) add('site', 'Read and change everything on every site', true, every.includes('https') ? 'Including what you type there' : 'Only over connections that aren’t secure');
  const left = every && every.includes('https') ? [] : sites.filter((p) => p.host !== '');
  const endings = sorted(left.filter(isEnding).map((p) => `.${p.host}`));
  for (const ending of endings) add('site', `Read and change every site ending in ${cleaned(ending, 60)}`, true);
  const names = named(left.filter((p) => !isEnding(p)));
  if (access.devtools) add('tools', 'Read and change every site you open DevTools on', true);
  for (const text of access.unread) add('unknown', `Read and change sites Chord can’t name: “${cleaned(text)}”`, true);
  for (const name of access.permissions) {
    const meaning = meaningOf(name);
    if (meaning === 'unknown') add('unknown', `Use something Chord doesn’t know: “${cleaned(name)}”`, true);
    else if (typeof meaning !== 'string' && !lines.some((line) => line.text === meaning.text)) add(meaning.icon, meaning.text, meaning.lot, meaning.detail ?? null);
  }
  if (names.length > 0) {
    const shown = names.slice(0, 3);
    const notes = new Set(shown.map((n) => n.note));
    // Said once, if it's so of each that's named.
    const note = notes.size === 1 ? shown[0]!.note : null;
    const withNote = (n: { name: string; note: string | null }, said: string | null) => (n.note !== null && n.note !== said ? `${n.name} (${n.note})` : n.name);
    const text = shown.map((n) => (notes.size === 1 ? n.name : withNote(n, null)));
    add('site', `Read and change ${text.length > 1 && names.length <= 3 ? `${text.slice(0, -1).join(', ')} and ${text.at(-1)}` : text.join(', ')}`, false, note === null ? null : `${note[0]!.toUpperCase()}${note.slice(1)}`, names.slice(3).map((n) => withNote(n, null)));
  }
  // The order they were added in is kept otherwise.
  return [...lines.filter((line) => line.lot), ...lines.filter((line) => !line.lot)];
}

/** Whether anything in it is a lot, so that *no* is highlighted. */
export const isALot = (access: ExtensionAccess, had: ExtensionAccess = NONE): boolean => accessLines(access, had).some((line) => line.lot);
