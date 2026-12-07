/**
 * What an extension asks for (S24): its manifest's lists read into sites and permissions, compared, and put into words. A subpath of
 * its own (`@chord/core/extension-access`), never in core's index: it carries the Public Suffix List, which no renderer needs.
 *
 * Each pattern is read into its parts and written out again from them, and that one text is what's shown, compared and given. One that
 * can't be read is kept as it's written, and is never dropped: it counts as a lot, and as new unless the very same text was agreed to.
 */
import { GIVEN_KEY } from './extension-given-key';
import { NAMES, NEVER_OPTIONAL, type Meaning } from './extension-permissions';
import { hasOthersUnder } from './public-suffix';

declare const URL: new (url: string) => { hostname: string; protocol: string; port: string; pathname: string; search: string };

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

/** An IPv6 address, or labels of letters, digits, `-` and `_`: nothing that means more in a pattern, or that Chromium writes otherwise. */
const HOST = /^(\[[\da-f:.]+\]|[a-z\d_-]+(\.[a-z\d_-]+)*)$/;

/**
 * The host as Chromium has it, or null for what isn't one. It's what comes out that's looked at: a dot that isn't a plain one (`。`), or a wide `＊`, is made
 * one on the way. And it has to come out of itself the same, so what's written out is always read back.
 */
function canonicalHost(host: string): string | null {
  // Longer than any name there can be: looked at before a name of any length is read.
  if (host.length > 253) return null;
  // What an address would read as something else (`good.example@evil.example`), or undo (`%2e`).
  // eslint-disable-next-line no-control-regex
  if (/[\u0000- "#%/<>?@\\^`{|}\u007f]/.test(host) || (host.includes(':') && !host.startsWith('['))) return null;
  const read = (h: string) => {
    try {
      return new URL(`http://${h}/`).hostname;
    } catch {
      return '';
    }
  };
  const name = read(host);
  return name.length <= 253 && HOST.test(name) && read(name) === name ? name : null;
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
  // As a number is written: `0443` is another port to Chromium.
  if (port !== '*' && !(/^(0|[1-9]\d{0,4})$/.test(port) && Number(port) <= 65535)) return null;
  if (name === '*') return { scheme, host: '', subdomains: true, port };
  const subdomains = name.startsWith('*.');
  const host = canonicalHost(subdomains ? name.slice(2) : name);
  return host === null ? null : { scheme, host, subdomains, port };
}

/** The pattern, from its parts: the one text that's compared, kept and given. */
export const writePattern = (p: SitePattern): string => `${p.scheme}://${p.host === '' ? '*' : `${p.subdomains ? '*.' : ''}${p.host}`}${p.port === '*' ? '' : `:${p.port}`}/*`;

/**
 * Whether a content script's pattern (`matches` in its manifest) is for this address: its scheme (`*` is http and https), its host (`*.` and what's under it),
 * its port, and its path, `*` for anything, as Chromium matches them, against the address's path and query. One that can't be read is for nothing.
 */
export function scriptsMatch(pattern: string, url: string): boolean {
  const p = parsePattern(pattern);
  if (p === null || p === 'file') return false;
  let at: InstanceType<typeof URL>;
  try {
    at = new URL(url);
  } catch {
    return false;
  }
  const scheme = at.protocol.slice(0, -1);
  if (scheme !== 'http' && scheme !== 'https') return false;
  if (p.scheme !== '*' && p.scheme !== scheme) return false;
  const host = at.hostname;
  if (p.host !== '' && host !== p.host && !(p.subdomains && host.endsWith(`.${p.host}`))) return false;
  const port = at.port || (scheme === 'https' ? '443' : '80');
  if (p.port !== '*' && p.port !== port) return false;
  const path = pattern === '<all_urls>' ? '/*' : /^[^:]+:\/\/[^/]*(\/.*)$/s.exec(pattern)![1]!;
  const glob = new RegExp(`^${path.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 's');
  return glob.test(`${at.pathname}${at.search}`);
}

/** One with numbers, which can have `*.` before it. An IPv6 one can't. */
const isAddress = (host: string) => /^\d+(\.\d+){3}$/.test(host);

/**
 * Patterns, by their hosts and ports. Whether they cover another costs the same however many they are: an extension's own lists can have thousands (S3 on #877).
 * One covers another if its host is the same, or has it under it, with its port or any, and is reached in all its ways.
 */
class Sites {
  /** How each is reached. */
  private readonly schemes = new Map<string, Set<SitePattern['scheme']>>();

  constructor(patterns: Iterable<SitePattern>) {
    for (const p of patterns) {
      const at = Sites.at(p.host === '' ? '' : `${p.subdomains ? '*.' : ''}${p.host}`, p.port);
      const schemes = this.schemes.get(at);
      if (schemes) schemes.add(p.scheme);
      else this.schemes.set(at, new Set([p.scheme]));
    }
  }

  /** Whether these together cover it: `http:` and `https:` can come from two. */
  cover(p: SitePattern): boolean {
    const by = new Set(this.around(p).flatMap((schemes) => [...schemes]));
    return by.has('*') || (p.scheme === '*' ? by.has('http') && by.has('https') : by.has(p.scheme));
  }

  /** Whether one of them, beside itself, covers it. */
  hasWider(p: SitePattern): boolean {
    const [itself, ...wider] = this.around(p);
    return wider.some((schemes) => schemes.has('*') || schemes.has(p.scheme)) || (p.scheme !== '*' && itself!.has('*'));
  }

  private static readonly at = (host: string, port: string) => `${host} ${port}`;

  /** How they're reached, for each place that has it in it: its own first. */
  private around({ host, subdomains, port }: SitePattern): ReadonlySet<SitePattern['scheme']>[] {
    const hosts: string[] = [];
    if (host !== '') {
      if (!subdomains) hosts.push(host);
      for (let at = 0; at >= 0; at = host.indexOf('.', at + 1)) hosts.push(`*.${host.slice(at === 0 ? 0 : at + 1)}`);
    }
    hosts.push('');
    return (port === '*' ? ['*'] : [port, '*']).flatMap((p) => hosts.map((h) => this.schemes.get(Sites.at(h, p)) ?? NO_SCHEMES));
  }
}
const NO_SCHEMES: ReadonlySet<SitePattern['scheme']> = new Set();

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
/** A list's own, each as a text: one that isn't a text is as it's written, which nothing reads or knows. */
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.map((v) => (typeof v === 'string' ? v : JSON.stringify(v))) : []);
/** Its texts alone. */
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
/** Permissions: one can be an object too, with one key and its children. `{"system": ["storage"]}` is `system.storage`, and `{"<all_urls>": []}` every site (measured). */
const permissionNames = (value: unknown): string[] =>
  (Array.isArray(value) ? (value as unknown[]) : []).flatMap((v) => {
    const keys = typeof v === 'object' && v !== null && !Array.isArray(v) ? Object.keys(v) : [];
    if (keys.length !== 1) return texts([v]);
    const children = texts((v as Record<string, unknown>)[keys[0]!]);
    const named = children.map((child) => `${keys[0]}.${child}`);
    // A site has none. The name itself is given too, if there's one (`downloads`): `system` only holds others.
    return looksLikePattern(keys[0]!) ? [keys[0]!] : named.length === 0 || Object.hasOwn(NAMES, keys[0]!) ? [keys[0]!, ...named] : named;
  });
const looksLikePattern = (text: string) => text === '<all_urls>' || text.includes('://');

/** What its manifest requires. The whole of it: with a list that isn't one, it won't load (measured). */
export function requiredAccess(manifest: Readonly<Record<string, unknown>>): ExtensionAccess {
  // With an `app` key it's a Chrome app, whose permissions mean other things: not one that can be read.
  const permissions = [...permissionNames(manifest['permissions']), ...('app' in manifest ? ['app'] : [])];
  const scripts = Array.isArray(manifest['content_scripts']) ? (manifest['content_scripts'] as unknown[]) : [];
  return accessOf({
    // V2 has its sites among the permissions. V3's would be an unknown permission to Chromium: read as a site here, so it's never less than it looks.
    patterns: [...texts(manifest['host_permissions']), ...permissions.filter(looksLikePattern), ...scripts.flatMap((s) => texts((s as { matches?: unknown } | null)?.matches))],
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

/** Sites as `accessOf` or `savedAccess` gave them, which are all read: one that isn't is never passed over. */
const read = (sites: readonly string[]): SitePattern[] =>
  sites.map((site) => {
    const p = parsePattern(site);
    if (p === null || p === 'file') throw new Error(`Not a site as Chord writes it: ${site}`);
    return p;
  });
export const NONE: ExtensionAccess = { sites: [], unread: [], permissions: [], devtools: false };

/** What `asked` has that `agreed` doesn't, by meaning: less, or the same in other words, is nothing new. */
export function moreThan(agreed: ExtensionAccess, asked: ExtensionAccess): ExtensionAccess {
  const had = new Sites(read(agreed.sites));
  const everywhere = had.cover(EVERY_SITE);
  const shown = new Set(agreed.permissions.map(meaningOf));
  return {
    sites: asked.sites.filter((site) => !had.cover(read([site])[0]!)),
    unread: asked.unread.filter((text) => !agreed.unread.includes(text)),
    // One whose line is there already says nothing new (`tabs`, then `webNavigation`), nor one that every site gives anyway.
    permissions: asked.permissions.filter((name) => {
      const meaning = meaningOf(name);
      if (agreed.permissions.includes(name)) return false;
      return typeof meaning === 'string' || !(shown.has(meaning) || (everywhere && meaning.withEverySite));
    }),
    devtools: asked.devtools && !agreed.devtools && !everywhere,
  };
}

export const isNothing = (access: ExtensionAccess): boolean => access.sites.length + access.unread.length + access.permissions.length === 0 && !access.devtools;

/** A saved one, or null for anything that isn't one whole, as this would write it: never half of it. */
export function savedAccess(value: unknown): ExtensionAccess | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  const lists = [v['sites'], v['unread'], v['permissions']];
  if (!lists.every((list) => Array.isArray(list) && list.every((x) => typeof x === 'string')) || typeof v['devtools'] !== 'boolean') return null;
  const [sites, unread, permissions] = lists as [string[], string[], string[]];
  if (accessOf({ patterns: sites, permissions: [] }).sites.join() !== sorted(sites).join()) return null;
  return { sites: sorted(sites), unread: sorted(unread), permissions: sorted(permissions), devtools: v['devtools'] };
}

/** All of both. */
export const together = (a: ExtensionAccess, b: ExtensionAccess): ExtensionAccess => ({
  sites: sorted([...a.sites, ...b.sites]),
  unread: sorted([...a.unread, ...b.unread]),
  permissions: sorted([...a.permissions, ...b.permissions]),
  devtools: a.devtools || b.devtools,
});

/* ---------- What you gave it while using it ---------- */

/** What you said yes to while using it (#732), of what its manifest lists as optional: sites, as `writePattern` writes them, and permissions by name, those with no line too. */
export interface Given {
  sites: string[];
  permissions: string[];
}
export const NOT_GIVEN: Given = { sites: [], permissions: [] };

type Manifest = Readonly<Record<string, unknown>>;

/**
 * What Chord put in a manifest is in the file too, under `GIVEN_KEY`, as the lists it's in. So what's the extension's own is known from the file, whatever the
 * record says. A package can't bring that key (the unpacker takes it out), and in a folder from before that it's only ever read as less.
 */
/** In GIVEN_KEY: the lists Chord put in whole, which the extension's own manifest doesn't have. */
const UNLISTED = 'unlisted';
const LISTS = [
  ['host_permissions', 'sites'],
  ['permissions', 'permissions'],
] as const;

/** What a manifest says Chord put in it. */
export function givenIn(file: Manifest): Given {
  const added = (typeof file[GIVEN_KEY] === 'object' ? file[GIVEN_KEY] : null) as Record<string, unknown> | null;
  return { sites: strings(added?.['host_permissions']), permissions: strings(added?.['permissions']) };
}

/** The extension's own manifest, from the one in its folder. */
export function ownManifest(file: Manifest): Record<string, unknown> {
  const own: Record<string, unknown> = { ...file };
  delete own[GIVEN_KEY];
  const given = givenIn(file);
  // The lists it didn't have at all: with none of it given any more, they aren't left there empty (#855 r1, N2).
  const unlisted = strings((typeof file[GIVEN_KEY] === 'object' && file[GIVEN_KEY] !== null ? (file[GIVEN_KEY] as Record<string, unknown>) : {})[UNLISTED]);
  for (const [list, of] of LISTS) {
    if (!Array.isArray(own[list])) continue;
    const left = given[of].length > 0 ? (own[list] as unknown[]).filter((v) => typeof v !== 'string' || !given[of].includes(v)) : (own[list] as unknown[]);
    if (left.length === 0 && unlisted.includes(list)) delete own[list];
    else own[list] = left;
  }
  return own;
}

/** The manifest that has what you gave it, from its own: what it lists already isn't added. */
export function withGiven(own: Manifest, given: Given): Record<string, unknown> {
  const added = LISTS.flatMap(([list, of]) => {
    const has = Array.isArray(own[list]) ? (own[list] as unknown[]) : [];
    const more = given[of].filter((text) => !has.includes(text));
    return more.length > 0 ? [{ list, has, more }] : [];
  });
  if (added.length === 0) return { ...own };
  const unlisted = added.filter(({ list }) => !Array.isArray(own[list])).map(({ list }) => list);
  return {
    ...own,
    ...Object.fromEntries(added.map(({ list, has, more }) => [list, [...has, ...more]])),
    [GIVEN_KEY]: { ...Object.fromEntries(added.map(({ list, more }) => [list, more])), ...(unlisted.length > 0 ? { [UNLISTED]: unlisted } : {}) },
  };
}

const sitesOf = (value: unknown): SitePattern[] =>
  texts(value).flatMap((text) => {
    const p = parsePattern(text);
    return p === null || p === 'file' ? [] : [p];
  });
const isWritten = (site: string) => {
  const p = parsePattern(site);
  return p !== null && p !== 'file' && writePattern(p) === site;
};

/** What Chord can give it, one by one: its own manifest (V3) lists it as optional, and it does something in Chord. */
function givable(own: Manifest): { site(site: string): boolean; name(name: string): boolean } {
  const v3 = own['manifest_version'] === 3;
  const names = new Set(permissionNames(own['optional_permissions']));
  const sites = new Sites(sitesOf(own['optional_host_permissions']));
  // One Chord doesn't know can't be said on a card asked for while in use: nobody could tell what they give.
  const means = (name: string) => !['nothing', 'unknown'].includes(meaningOf(name) as string);
  return {
    site: (site) => v3 && isWritten(site) && sites.cover(parsePattern(site) as SitePattern),
    name: (name) => v3 && names.has(name) && means(name) && !NEVER_OPTIONAL.has(name),
  };
}

/** Whether it can give it all of these. Never half of them. */
export function canGive(own: Manifest, asked: Given): boolean {
  const can = givable(own);
  return own['manifest_version'] === 3 && asked.permissions.every(can.name) && asked.sites.every(can.site);
}

/**
 * Every site it can't be kept out of: its host permissions, and its content scripts' sites, where its scripts read and change the pages with your
 * cookies (#732's measurement). A script's site isn't a host permission, though: no cookies API there, nor `insertCSS`, a tab's address or
 * `permissions.contains` (Chromium's, and canReach in permissions.ts).
 */
const requiredSites = (own: Manifest): SitePattern[] =>
  // A V3 one's stray pattern among its permissions is an unknown permission to Chromium: shown, but it gives nothing (#855 r3, Opus's N2).
  read(requiredAccess(own['manifest_version'] === 3 ? { ...own, permissions: strings(own['permissions']).filter((p) => !looksLikePattern(p)) } : own).sites);

/**
 * What of it an update keeps, and what it has already as you give it: what the new version still lists as optional, and doesn't have by its own host
 * permissions or permissions. A site its scripts run in is kept: that isn't a host permission (#855 r2, B2). So a given site stays given until a version
 * lists it among its host permissions, whatever its scripts do meanwhile, and goes with a version that doesn't list it as optional, as anything given does.
 * What it requires now is agreed to with the rest of it.
 */
export function stillGiven(own: Manifest, given: Given): Given {
  const can = givable(own);
  const hosts = new Sites(sitesOf(own['host_permissions']));
  const names = new Set(permissionNames(own['permissions']));
  return {
    sites: given.sites.filter((site) => can.site(site) && !hosts.cover(parsePattern(site) as SitePattern)),
    permissions: given.permissions.filter((name) => can.name(name) && !names.has(name)),
  };
}

export const givenTogether = (a: Given, b: Given): Given => ({ sites: sorted([...a.sites, ...b.sites]), permissions: sorted([...a.permissions, ...b.permissions]) });
/** Without these, and without what's only a part of one of them. */
export const givenWithout = (given: Given, less: Given): Given => {
  const gone = new Sites(sitesOf(less.sites));
  return { sites: given.sites.filter((site) => !gone.cover(parsePattern(site) as SitePattern)), permissions: given.permissions.filter((name) => !less.permissions.includes(name)) };
};
/**
 * These as Chord writes them, or null with one that isn't a site, which is refused as `canGive` refuses it: `chrome.permissions.remove` passes them as the
 * extension writes them (`https://a.example/`, `https://A.example/*`), and the same site can't be taken back for one answer and kept for another (#855 r3).
 */
export function asWritten(what: Given): Given | null {
  const sites: string[] = [];
  for (const site of what.sites) {
    const p = parsePattern(site);
    if (p === null || p === 'file') return null;
    sites.push(writePattern(p));
  }
  return { sites: sorted(sites), permissions: sorted(what.permissions) };
}

/**
 * Whether, these taken back, it still has any of them: by itself (its host permissions, its permissions, and its scripts' sites, where they read and change
 * the pages all the same: #855 r1, B1) and by what stays given (a wider site does what's under it: a site isn't taken back in part), the two together, as
 * `http:` from one and `https:` from the other is all of it (#855 r3). `own` is null when its folder can't be read, so nothing of it loads either.
 */
export function keepsAny(own: Manifest | null, given: Given, less: Given): boolean {
  const left = givenWithout(given, less);
  const sites = new Sites([...(own ? requiredSites(own) : []), ...sitesOf(left.sites)]);
  const names = [...(own ? permissionNames(own['permissions']) : []), ...left.permissions];
  return less.sites.some((site) => isWritten(site) && sites.cover(parsePattern(site) as SitePattern)) || less.permissions.some((name) => names.includes(name));
}
export const isNotGiven = (given: Given): boolean => given.sites.length + given.permissions.length === 0;

/* ---------- What it asks for while it's used ---------- */

/** Chrome's own words, which extensions look for. */
export const NOT_LISTED = 'Only permissions specified in the manifest may be requested.';

/** At most this much in one ask: more than anybody reads, and few enough that reading it holds nothing up. */
const MOST = { things: 1_000, characters: 100_000 };
export const TOO_MUCH = "Chord can't give an extension that much at once";

/** What `permissions.request` was called with: copies of its lists, each in order and with nothing twice. Nothing of it is looked at before its size is. */
export function readRequest(called: unknown): { permissions: string[]; origins: string[] } | { error: string } {
  // A text, a number or a list has neither list, and would be an ask for nothing: a yes.
  if (typeof called !== 'object' || called === null || Array.isArray(called)) return { error: NOT_LISTED };
  const { permissions, origins } = called as { permissions?: unknown; origins?: unknown };
  const lists = [permissions ?? [], origins ?? []];
  if (!lists.every(Array.isArray)) return { error: NOT_LISTED };
  if (lists[0]!.length + lists[1]!.length > MOST.things) return { error: TOO_MUCH };
  const all = lists.flat(1) as unknown[];
  if (!all.every((v) => typeof v === 'string')) return { error: NOT_LISTED };
  if (all.reduce((sum, text) => sum + text.length, 0) > MOST.characters) return { error: TOO_MUCH };
  return { permissions: sorted(lists[0] as string[]), origins: sorted(lists[1] as string[]) };
}

/** An ask Chord could say yes to. */
export interface Ask {
  /** What it hasn't got of it, which is what a yes gives. Nothing: it has it all. */
  fresh: Given;
  /** What's to be said of that on a card, beside `had`. Nothing, as for `alarms`: what has no line at an install or an update has none here. */
  more: ExtensionAccess;
  had: ExtensionAccess;
}

/**
 * What `permissions.request` was called with, read from the manifest that's loaded (with what it was given): an ask, or the error it's answered with. All of it
 * or nothing: with one that isn't optional, or that does nothing in Chord, none of it is asked about.
 */
export function askedFor(file: Manifest, called: unknown): Ask | { error: string } {
  const request = readRequest(called);
  if ('error' in request) return request;
  const own = ownManifest(file);
  const patterns = request.origins.map(parsePattern);
  if (patterns.includes(null)) return { error: NOT_LISTED };
  const required = { sites: new Sites(sitesOf(file['host_permissions'])), names: new Set(permissionNames(file['permissions'])) };
  const new_ = (patterns.filter((p) => p !== 'file') as SitePattern[]).filter((p) => !required.sites.cover(p));
  const asked = new Sites(new_);
  const fresh: Given = {
    // One that another of them covers gives nothing more, and isn't named on a card either.
    sites: sorted(new_.filter((p) => !asked.hasWider(p)).map(writePattern)),
    permissions: request.permissions.filter((name) => !required.names.has(name)),
  };
  const listed = new Set(permissionNames(own['optional_permissions']));
  const can = givable(own);
  if (fresh.permissions.some((name) => !listed.has(name) || NEVER_OPTIONAL.has(name)) || !fresh.sites.every(can.site)) return { error: NOT_LISTED };
  const cant = [...fresh.permissions.filter((name) => !can.name(name)), ...request.origins.filter((_site, i) => patterns[i] === 'file')];
  if (cant.length > 0) return { error: `Chord can't give an extension this: ${cant.join(', ')}` };
  const had = requiredAccess(file);
  return { fresh, more: moreThan(had, accessOf({ patterns: fresh.sites, permissions: fresh.permissions })), had };
}

/* ---------- What you agreed to, and an update that waits ---------- */

/** An update that asks for more than you agreed to: it isn't installed until you say so (#591). */
export interface HeldUpdate {
  version: string;
  /** All it requires. What's new in it is found when it's shown. */
  asks: ExtensionAccess;
  /** Since when none has gone in. */
  since: number;
}

/**
 * An extension's `access`, as it's saved. **Only add keys to it, and never change what one means:** a Chord that doesn't know a key passes over it, so one
 * from before can read what a later one wrote, and the other way round.
 *
 * With none at all, nothing was agreed to: a key that's forgotten somewhere, or a row an older Chord made, never counts as a yes.
 */
export interface ExtensionAgreement {
  v: 1;
  agreed: ExtensionAccess;
  /** It's from before Chord asked (the migration says so, and nothing else): what it has the first time Chord starts with this is agreed to. */
  before?: true;
  held?: HeldUpdate;
  /** What a toast or the card has told you of, and you haven't agreed to: none of it is told again, by whichever version asks. */
  told?: ExtensionAccess;
  /** What you gave it while using it, apart from what it requires. */
  given?: Given;
}

/**
 * What of `asks` you haven't agreed to: what's new by meaning, but for the very things you gave it while using it. Not what a wide one of those covers: what
 * you gave can be taken back, and what came in under it as required couldn't.
 */
function newIn({ agreed, given = NOT_GIVEN }: ExtensionAgreement, asks: ExtensionAccess, and: ExtensionAccess = NONE): ExtensionAccess {
  const more = moreThan(together(agreed, and), asks);
  return { ...more, sites: more.sites.filter((site) => !given.sites.includes(site)), permissions: more.permissions.filter((name) => !given.permissions.includes(name)) };
}

export const agreedTo = (agreed: ExtensionAccess): ExtensionAgreement => ({ v: 1, agreed });

/** Agreed to `agreed` from here, with nothing held. What you were told of and haven't agreed to isn't told again. `given`: what it keeps of what you gave it. */
export function agreedNow(was: ExtensionAgreement | undefined, agreed: ExtensionAccess, given = was?.given): ExtensionAgreement {
  const now: ExtensionAgreement = { ...agreedTo(agreed), ...(given && !isNotGiven(given) ? { given } : {}) };
  const told = was?.told ? newIn(now, was.told) : NONE;
  return { ...now, ...(isNothing(told) ? {} : { told }) };
}

/** What of a saved list can be read: the rest wasn't agreed to, and isn't known to have been told. */
function readable(value: unknown): ExtensionAccess {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const list = (key: string) => sorted(Array.isArray(v[key]) ? v[key].filter((x): x is string => typeof x === 'string') : []);
  return { sites: list('sites').filter((site) => savedAccess({ ...NONE, sites: [site] }) !== null), unread: list('unread'), permissions: list('permissions'), devtools: v['devtools'] === true };
}

/**
 * A saved one. What can't be read of it isn't agreed to: the extension runs on as it is, and its next update is held, with a card that lists what that
 * leaves. A held one that can't be read whole is none, since less would be shown than it asks for; the next check finds it again.
 */
export function savedAgreement(value: unknown): ExtensionAgreement {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const held = (typeof v['held'] === 'object' && v['held'] !== null ? v['held'] : {}) as Record<string, unknown>;
  const asks = savedAccess(held['asks']);
  const { version, since } = held;
  const told = readable(v['told']);
  const gave = (typeof v['given'] === 'object' && v['given'] !== null ? v['given'] : {}) as Record<string, unknown>;
  const given: Given = { sites: sorted(strings(gave['sites']).filter(isWritten)), permissions: sorted(strings(gave['permissions'])) };
  return {
    ...agreedTo(readable(v['agreed'])),
    ...(v['before'] === true ? { before: true } : {}),
    ...(asks && typeof version === 'string' && typeof since === 'number' ? { held: { version, asks, since } } : {}),
    ...(isNothing(told) ? {} : { told }),
    ...(isNotGiven(given) ? {} : { given }),
  };
}

/**
 * Each extension's agreement as saved, checked (savedAgreement). Main does this as chord-data's rows come in: the check needs the
 * Public Suffix List, which main has loaded anyway, and chord-data would hold for nothing.
 */
export function agreementsChecked<E extends { access?: unknown }>(extensions: readonly E[]): E[] {
  return extensions.map((e) => (e.access === undefined ? e : { ...e, access: savedAgreement(e.access) }));
}

/** The update to hold, if this one asks for more than you agreed to; null to install it. `allowed`: what a card showed, and you said yes to. */
export function heldUpdate(access: ExtensionAgreement, version: string, asks: ExtensionAccess, allowed: ExtensionAccess | null, now: number): HeldUpdate | null {
  if (isNothing(newIn(access, asks, allowed ?? NONE))) return null;
  return { version, asks, since: access.held?.since ?? now };
}

/** The update that waits for you. One that's held, and that you've since given all it asks for while using the extension, doesn't: the next check puts it in. */
export const waiting = (access: ExtensionAgreement | undefined): HeldUpdate | undefined => (access?.held && !isNothing(newIn(access, access.held.asks)) ? access.held : undefined);

/** Whether a held update asks for something you haven't been told of. */
export const isNews = (access: ExtensionAgreement): boolean => access.held !== undefined && !isNothing(newIn(access, access.held.asks, access.told));

/** The same, once you've been told: by a toast that was shown, or the card. */
export const toldOf = (access: ExtensionAgreement): ExtensionAgreement => (access.held ? { ...access, told: together(access.told ?? NONE, newIn(access, access.held.asks)) } : access);

/* ---------- Words ---------- */

export type AccessIcon = 'site' | 'sign-in' | 'app' | 'bell' | 'tab' | 'extension' | 'block' | 'drive' | 'tools' | 'unknown';

/** One line of a card, or of Settings. */
export interface AccessLine {
  icon: AccessIcon;
  text: string;
  /** The extension's own text, which the line is about: after a colon, set apart from Chord's words, so nothing in it passes for them. */
  theirs: string | null;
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

/** Another's text to show: one line, with nothing that turns it, hides in it or is blank, and no accents piled up. */
export function cleaned(text: string): string {
  return text
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}⠀]/gu, ' ')
    .replace(/(\p{M}{2})\p{M}+/gu, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** An extension's own name, in a line or a title of Chord's: cleaned, and cut at its end. */
export function extensionName(name: string, none = 'An extension'): string {
  const characters = [...cleaned(name)];
  return characters.length > 45 ? `${characters.slice(0, 44).join('')}…` : characters.join('') || none;
}

/** At most this long, cut in its middle: `end` of it is kept. */
function shortened(text: string, max: number, end: number): string {
  const characters = [...text];
  return characters.length <= max ? text : `${characters.slice(0, max - end - 1).join('')}…${characters.slice(-end).join('')}`;
}

/** A pattern that can't be read: whole up to its path, since the end of its host says whose it is (C4), and its path is of no account. */
function unreadPattern(text: string): string {
  const [, site, path] = /^([^/]*:\/\/[^/]*)(.*)$/su.exec(cleaned(text)) ?? ['', cleaned(text), ''];
  return `${shortened(site!, 60, 36)}${[...path!].length > 8 ? '/…' : path}`;
}

/** A site's name: as Chromium has it, so one with other letters shows as `xn--…`. A long one is cut in its middle, never at its end, which says whose it is. */
const siteName = (p: SitePattern): string => `${shortened(p.host, 48, 32)}${p.port === '*' ? '' : `:${p.port}`}${p.subdomains && !isAddress(p.host) ? ' and its subdomains' : ''}`;

/** `*://*.com/*`, `*://*.co.uk/*`: every site with that ending. `github.io` too, where each name is someone else's, and `amazonaws.com`, where names further down are. */
const isEnding = (p: SitePattern) => p.subdomains && p.host !== '' && !isAddress(p.host) && hasOthersUnder(p.host);

const ONLY_OPEN = 'only over connections that aren’t secure';
const ALSO_OPEN = 'also over connections that aren’t secure';

const reached = (schemes: ReadonlySet<string>): string | null => (schemes.has('http') ? (schemes.has('https') ? ALSO_OPEN : ONLY_OPEN) : null);
const asSentence = (note: string | null) => note && `${note[0]!.toUpperCase()}${note.slice(1)}`;

/** Sites, each once, the widest first and then in order, with how each is reached. The manifest's own order counts for nothing. */
function named(patterns: readonly SitePattern[]): { p: SitePattern; name: string; note: string | null }[] {
  // By the whole of it: two long ones can be shown alike, and are two.
  const each = new Map<string, { p: SitePattern; schemes: Set<string> }>();
  const all = new Sites(patterns);
  for (const p of patterns) {
    // One that another covers says nothing of its own.
    if (all.hasWider(p)) continue;
    const key = writePattern({ ...p, scheme: '*' });
    const entry = each.get(key) ?? { p, schemes: new Set() };
    for (const scheme of p.scheme === '*' ? ['http', 'https'] : [p.scheme]) entry.schemes.add(scheme);
    each.set(key, entry);
  }
  const width = (p: SitePattern) => (p.subdomains ? p.host.split('.').length : 1000);
  return [...each]
    .sort(([a, x], [b, y]) => width(x.p) - width(y.p) || (a < b ? -1 : 1))
    .map(([, { p, schemes }]) => ({ p, name: siteName(p), note: reached(schemes) }));
}

/**
 * The lines for `access`, what's a lot first. `had`: what it already has, for a card that lists only what's new. If the new part has every site in it, the
 * line says what that makes it, whole, never *every other site*.
 */
export function accessLines(access: ExtensionAccess, had: ExtensionAccess = NONE): AccessLine[] {
  const lines: AccessLine[] = [];
  const add = (line: Pick<AccessLine, 'icon' | 'text' | 'lot'> & Partial<AccessLine>) => void lines.push({ theirs: null, detail: null, rest: [], ...line });
  const sites = read(access.sites);
  const everywhere = (patterns: readonly SitePattern[]) => new Set(patterns.filter((p) => p.host === '' && p.port === '*').flatMap((p) => (p.scheme === '*' ? ['http', 'https'] : [p.scheme])));
  const every = everywhere(sites).size > 0 ? everywhere([...sites, ...read(had.sites)]) : new Set<string>();
  if (every.size > 0) add({ icon: 'site', text: 'Read and change everything on every site', lot: true, detail: every.has('https') ? 'Including what you type there' : asSentence(ONLY_OPEN) });
  // Every secure site, and the open ones of one by name: that's more than every secure site.
  const left = named(sites.filter((p) => !(p.scheme === '*' ? ['http', 'https'] : [p.scheme]).every((scheme) => every.has(scheme)))).filter((n) => n.p.host !== '' || n.p.port !== '*');
  const isWide = (p: SitePattern) => p.host === '' || isEnding(p);
  for (const { p, note } of left.filter((n) => isWide(n.p))) {
    const port = p.port === '*' ? '' : ` on port ${p.port}`;
    add({ icon: 'site', text: p.host === '' ? `Read and change every site${port}` : `Read and change every site ending in .${p.host}${port && `,${port}`}`, lot: true, detail: asSentence(note) });
  }
  const names = left.filter((n) => !isWide(n.p));
  if (access.devtools) add({ icon: 'tools', text: 'Read and change every site you open DevTools on', lot: true });
  for (const text of access.unread) add({ icon: 'unknown', text: 'Read and change sites Chord can’t name', lot: true, theirs: unreadPattern(text) || null });
  for (const name of access.permissions) {
    const meaning = meaningOf(name);
    if (meaning === 'unknown') add({ icon: 'unknown', text: 'Use something Chord doesn’t know', lot: true, theirs: shortened(cleaned(name), 45, 12) || null });
    else if (typeof meaning !== 'string' && !lines.some((line) => line.text === meaning.text)) add({ icon: meaning.icon, text: meaning.text, lot: meaning.lot, detail: meaning.detail ?? null });
  }
  if (names.length > 0) {
    const shown = names.slice(0, 3);
    // How they're reached: said once, if it's so of them all.
    const alike = new Set(names.map((n) => n.note)).size === 1;
    const withNote = (n: { name: string; note: string | null }) => (alike || n.note === null ? n.name : `${n.name} (${n.note})`);
    const text = shown.map(withNote);
    add({
      icon: 'site',
      text: `Read and change ${text.length > 1 && names.length <= 3 ? `${text.slice(0, -1).join(', ')} and ${text.at(-1)}` : text.join(', ')}`,
      lot: false,
      detail: alike ? asSentence(names[0]!.note) : null,
      rest: names.slice(3).map(withNote),
    });
  }
  // The order they were added in is kept otherwise.
  return [...lines.filter((line) => line.lot), ...lines.filter((line) => !line.lot)];
}

/**
 * What a held update's card lists. `has`: what the installed version requires, which is what was agreed to, unless the record of that is lost, or an older
 * Chord put the version in without asking. What it has and nobody agreed to is then `already`, apart from what would be new. `shown`: what those lines are of,
 * so what a yes to them is for. Not what you gave it while using it: that can be taken back while the update is on its way.
 */
export function heldLines(access: ExtensionAgreement, has: ExtensionAccess): { already: AccessLine[]; fresh: AccessLine[]; shown: ExtensionAccess } {
  const { held } = access;
  if (!held) return { already: [], fresh: [], shown: NONE };
  const { agreed } = access;
  const more = newIn(access, held.asks);
  const fresh = newIn(access, held.asks, has);
  const already: ExtensionAccess = {
    sites: more.sites.filter((x) => !fresh.sites.includes(x)),
    unread: more.unread.filter((x) => !fresh.unread.includes(x)),
    permissions: more.permissions.filter((x) => !fresh.permissions.includes(x)),
    devtools: more.devtools && !fresh.devtools,
  };
  // What's new is said by itself beside what it has already, not once more as the whole it makes with that.
  return { already: accessLines(already, agreed), fresh: accessLines(fresh, agreed), shown: more };
}

/** Whether anything in it is a lot, so that *no* is highlighted. */
export const isALot = (access: ExtensionAccess, had: ExtensionAccess = NONE): boolean => accessLines(access, had).some((line) => line.lot);
