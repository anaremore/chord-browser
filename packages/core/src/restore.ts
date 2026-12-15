/**
 * Rebuilding state from what chord-data saved (ARCHITECTURE.md §6.2). Saved
 * data can be old, partial or inconsistent (a crash mid-write, a newer build
 * downgraded), so this repairs rather than trusts: references to missing
 * chords or tabs are dropped, settings fill in from defaults, and there is
 * always at least one chord and one window.
 */
import { ASSISTANT_MODEL_MAX, isAssistantProvider, isAssistantScope } from './assistant';
import { cleanActSites, cleanNeverSites } from './control-tools';
import { NEVER_ENTRY_MAX } from './never-sites';
import {
  DEFAULT_PROFILE,
  defaultSettings,
  type ArchiveAfter,
  emptyState,
  GOOGLE_FREE_ENGINE,
  MAX_ZOOM,
  MIN_ZOOM,
  SIDEBAR_WIDTH,
  extensionKey,
  isUiScale,
  type Chord,
  type CustomTheme,
  type Favorite,
  type Oklch,
  type Download,
  type InstalledExtension,
  type LinkRoute,
  type NodeId,
  type MotionSettings,
  type Settings,
  type SidebarNode,
  type SitePermission,
  type AppLinksAlways,
  type SitePermissions,
  type State,
  type WindowModel,
  cleanAgentsAllowed,
  isId,
  isPrivateProfile,
} from './model';
import { cleanOffSites } from './ad-blocking';
import { isWholeAlways } from './app-link-kinds';
import { cleanOverrides } from './bindings';
import { DICTATION_KINDS } from './dictation';
import { cleanDevtoolsSettings } from './devtools';
import { ARCHIVE_AFTER_MS } from './idle';
import { SEARCH_ENGINES } from './input';
import { routeKey } from './links';
import { restorePasswordSettings } from './passwords';
import { cleanProxy } from './proxy';
import { cleanReaderSettings } from './reader';
import { seedState, type SeedOptions } from './seed';
import { sortedChords } from './select';
import { cleanCountSites } from './tab-counts';
import type { Platform } from './shortcuts';
import { settleSplits, shownWith } from './split';
import { nodeOf, setNode, nodeList } from './nodes';

/** Everything chord-data persists; live engine state and the version never are. */
export interface PersistedState {
  chords: Chord[];
  nodes: SidebarNode[];
  windows: WindowModel[];
  /** Saved settings by key; unknown or malformed keys are ignored. */
  settings: Record<string, unknown>;
  /** Remembered permission decisions, by origin. */
  sitePermissions?: SitePermissions;
  downloads?: Download[];
  extensions?: InstalledExtension[];
  /** The Favorites row. */
  favorites?: Favorite[];
  /** Page zoom by host. */
  siteZoom?: Record<string, number>;
  /** Links a site opens in an app with no card (#899). */
  appLinksAlways?: AppLinksAlways;
  /** Link routes: a site's links open in a chord. */
  linkRoutes?: LinkRoute[];
}

/** Routes that still make sense: a plausible site (and path), pointing at a chord that isn't a private window's (or one that's gone, waiting for it). */
function restoreRoutes(saved: LinkRoute[] | undefined, chords: Record<string, Chord>): Record<string, LinkRoute> {
  const out: Record<string, LinkRoute> = {};
  for (const route of saved ?? []) {
    const host = typeof route?.host === 'string' ? routeKey(route.host) : null;
    const chordId = typeof route?.chordId === 'string' && route.chordId.length > 0 ? route.chordId : null;
    // One to a chord that's gone (deleted here, kept for its Undo, or by sync) stays, waiting for it, as it did before
    // the launch: links don't go by it meanwhile (`routeFor`), and the rows and sync have it as this computer does.
    if (!host || host !== route.host || !chordId || chords[chordId]?.private) continue;
    out[host] = { host, chordId, createdAt: typeof route.createdAt === 'number' ? route.createdAt : 0 };
  }
  return out;
}

/** The mini window's remembered size, if it's a sensible one. */
function restoreMiniSize(saved: unknown): Settings['miniWindowSize'] {
  if (!saved || typeof saved !== 'object') return null;
  const { width, height } = saved as Record<string, unknown>;
  const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 360 && n <= 4000;
  return ok(width) && ok(height) ? { width: Math.round(width), height: Math.round(height) } : null;
}

/** A dictionary language code, as Chromium names them: `en-US`, `pt-BR`, `es-419`, `fr`. */
const isLanguageCode = (code: string): boolean => /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(code);

/** Zoom levels that still make sense: a host and a factor in Chromium's range, other than 100%. */
function restoreZoom(saved: Record<string, number> | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [host, factor] of Object.entries(saved ?? {})) {
    if (host && typeof factor === 'number' && factor >= MIN_ZOOM && factor <= MAX_ZOOM && Math.abs(factor - 1) >= 0.001) out[host] = factor;
  }
  return out;
}

/** Favorites that still make sense: a web address and a rank. */
function restoreFavorites(saved: Favorite[] | undefined): Record<string, Favorite> {
  const out: Record<string, Favorite> = {};
  for (const f of saved ?? []) {
    if (typeof f.id !== 'string' || !/^https?:/i.test(f.url) || typeof f.rank !== 'string') continue;
    const { chordId, ...rest } = f;
    out[f.id] = typeof chordId === 'string' && chordId ? { ...rest, chordId } : rest;
  }
  return out;
}

/** Downloads cut off by quitting can't continue in a new session: they come back as interrupted. */
function restoreDownloads(saved: Download[] | undefined): Record<string, Download> {
  const out: Record<string, Download> = {};
  for (const d of saved ?? []) {
    const unfinished = d.state === 'progressing' || d.state === 'paused';
    out[d.id] = unfinished ? { ...d, state: 'interrupted', speed: 0, endedAt: d.endedAt ?? d.startedAt } : d;
  }
  return out;
}

const EXTENSION_ID = /^[a-p]{32}$/;

/** Installed extensions that still make sense; anything malformed is dropped (and simply not loaded). */
export function restoreExtensions(saved: readonly InstalledExtension[] | undefined): Record<string, InstalledExtension> {
  const out: Record<string, InstalledExtension> = {};
  for (const e of saved ?? []) {
    // Its profile: the default, or one kept apart with an id as `isId` allows (a folder is named from it, #315), never a
    // private window's (Neon's SF1 on #329).
    if (!e || !EXTENSION_ID.test(e.id) || typeof e.profileId !== 'string' || !(e.profileId === DEFAULT_PROFILE || (isId(e.profileId) && !isPrivateProfile(e.profileId)))) continue;
    if (e.source !== 'store' && e.source !== 'unpacked') continue;
    if (typeof e.path !== 'string' || !e.path || typeof e.version !== 'string' || !e.version) continue;
    out[extensionKey(e.profileId, e.id)] = {
      id: e.id,
      profileId: e.profileId,
      name: typeof e.name === 'string' ? e.name : e.id,
      version: e.version,
      source: e.source,
      path: e.path,
      notifiedVersion: typeof e.notifiedVersion === 'string' ? e.notifiedVersion : null,
      ...restoreRulesets(e.rulesets),
      // Checked as it came in from chord-data (Persistence.open: agreementsChecked, which needs the Public Suffix List's module: not here).
      ...(e.access ? { access: e.access } : {}),
      pinned: e.pinned !== false,
      installedAt: Number.isFinite(e.installedAt) ? e.installedAt : 0,
      updatedAt: Number.isFinite(e.updatedAt) ? e.updatedAt : 0,
    };
  }
  return out;
}

/** An extension's `rulesets` as saved, or nothing: junk reads as never set. */
function restoreRulesets(r: Partial<NonNullable<InstalledExtension['rulesets']>> | null | undefined): Pick<InstalledExtension, 'rulesets'> {
  const ids = (list: unknown): string[] => (Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : []);
  if (typeof r?.version !== 'string' || !Array.isArray(r.owed)) return {};
  return { rulesets: { version: r.version, owed: ids(r.owed), ...(Array.isArray(r.restore) ? { restore: ids(r.restore) } : {}), ...(Number.isInteger(r.unasked) ? { unasked: r.unasked } : {}) } };
}

const PERMISSIONS: readonly SitePermission[] = ['camera', 'microphone', 'location', 'notifications', 'clipboard-read', 'window-management'];

/** What's whole of a site's *Always* (#899): `isWholeAlways`, and nothing else. */
function restoreAlways(saved: AppLinksAlways | undefined): AppLinksAlways {
  const out: AppLinksAlways = {};
  for (const [origin, kinds] of Object.entries(saved ?? {})) {
    if (!kinds || typeof kinds !== 'object') continue;
    for (const [kind, always] of Object.entries(kinds)) {
      if (isWholeAlways(origin, kind, always)) (out[origin] ??= {})[kind] = { program: always.program, path: always.path, at: always.at };
    }
  }
  return out;
}

function restorePermissions(saved: SitePermissions | undefined): SitePermissions {
  const out: SitePermissions = {};
  for (const [origin, decisions] of Object.entries(saved ?? {})) {
    for (const permission of PERMISSIONS) {
      const decision = decisions[permission];
      if (decision === 'allow' || decision === 'block') (out[origin] ??= {})[permission] = decision;
    }
  }
  return out;
}

const isUnit = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
const isOklch = (v: unknown): v is Oklch => {
  if (!v || typeof v !== 'object') return false;
  const o = v as Oklch;
  return isUnit(o.l) && typeof o.c === 'number' && o.c >= 0 && o.c <= 0.4 && typeof o.h === 'number' && o.h >= 0 && o.h <= 360;
};

/** Saved custom themes that still make sense (1–3 valid colors, a name, an id). */
export function validTheme(v: unknown): CustomTheme | null {
  const t = v as Partial<CustomTheme> | null;
  if (!t || typeof t.id !== 'string' || !t.id || typeof t.name !== 'string' || !Array.isArray(t.stops)) return null;
  if (t.stops.length < 1 || t.stops.length > 3 || !t.stops.every(isOklch) || !isUnit(t.grain)) return null;
  return { id: t.id, name: t.name.slice(0, 40), stops: t.stops.map((s) => ({ l: s.l, c: s.c, h: s.h })), grain: t.grain };
}

/** Settings as saved (by key, groups whole), checked: what isn't a usable value is the default. An import checks a file's settings with it too (merge.ts). */
export function restoreSettings(saved: Record<string, unknown>, platform?: Platform): Settings {
  const settings = defaultSettings();
  settings.shortcuts = cleanOverrides(saved['shortcuts'], platform);
  const scheme = saved['colorScheme'];
  if (scheme === 'system' || scheme === 'light' || scheme === 'dark') settings.colorScheme = scheme;
  const ui = saved['interface'] as Record<string, unknown> | undefined;
  if (ui && typeof ui === 'object') {
    if (isUnit(ui['contrast'])) settings.interface.contrast = ui['contrast'];
    if (isUnit(ui['glass'])) settings.interface.glass = ui['glass'];
  }
  const buttons = saved['extensionButtons'];
  if (buttons === 'sidebar' || buttons === 'titleBar') settings.extensionButtons = buttons;
  if (Array.isArray(saved['themes'])) settings.themes = saved['themes'].map(validTheme).filter((t): t is CustomTheme => t !== null);
  if (typeof saved['separateSignIns'] === 'boolean') settings.separateSignIns = saved['separateSignIns'];
  if (typeof saved['onboarded'] === 'boolean') settings.onboarded = saved['onboarded'];
  const archiveAfter = saved['archiveAfter'];
  if (typeof archiveAfter === 'string' && archiveAfter in ARCHIVE_AFTER_MS) settings.archiveAfter = archiveAfter as ArchiveAfter;
  if (typeof saved['sleepTabs'] === 'boolean') settings.sleepTabs = saved['sleepTabs'];
  for (const key of ['searchSuggestions', 'checkForUpdates', 'agentsEnabled'] as const) {
    if (typeof saved[key] === 'boolean') settings[key] = saved[key];
  }
  if (typeof saved['autoPip'] === 'boolean') settings.autoPip = saved['autoPip'];
  settings.agentsAllowed = cleanAgentsAllowed(saved['agentsAllowed']);
  // A profile from before auto picture-in-picture's default became off: main switches it off once (index.ts).
  settings.autoPipDefaultOff = saved['autoPipDefaultOff'] === true;
  if (saved['externalLinks'] === 'mini' || saved['externalLinks'] === 'tab') settings.externalLinks = saved['externalLinks'];
  settings.miniWindowSize = restoreMiniSize(saved['miniWindowSize']);
  const devtools = saved['devtools'];
  if (devtools && typeof devtools === 'object') settings.devtools = cleanDevtoolsSettings(settings.devtools, devtools as Record<string, unknown>);
  if (typeof saved['pagePreviews'] === 'boolean') settings.pagePreviews = saved['pagePreviews'];
  if (typeof saved['presentingHidesSidebar'] === 'boolean') settings.presentingHidesSidebar = saved['presentingHidesSidebar'];
  if (typeof saved['sidebarPeek'] === 'boolean') settings.sidebarPeek = saved['sidebarPeek'];
  if (typeof saved['tabReloadButton'] === 'boolean') settings.tabReloadButton = saved['tabReloadButton'];
  if (typeof saved['navButtonsByAddress'] === 'boolean') settings.navButtonsByAddress = saved['navButtonsByAddress'];
  if (typeof saved['keepScreenshots'] === 'boolean') settings.keepScreenshots = saved['keepScreenshots'];
  if (isUiScale(saved['uiScale'])) settings.uiScale = saved['uiScale'];
  const spellcheck = saved['spellcheck'] as Record<string, unknown> | undefined;
  if (spellcheck && typeof spellcheck === 'object') {
    if (typeof spellcheck['enabled'] === 'boolean') settings.spellcheck.enabled = spellcheck['enabled'];
    const language = spellcheck['language'];
    if (typeof language === 'string' && isLanguageCode(language)) settings.spellcheck.language = language;
  }
  const engine = saved['searchEngine'];
  if (typeof engine === 'string' && SEARCH_ENGINES.some((e) => e.id === engine)) settings.searchEngine = engine as Settings['searchEngine'];
  if (typeof saved['googleFree'] === 'boolean') settings.googleFree = saved['googleFree'];
  if (settings.googleFree && settings.searchEngine === 'google') settings.searchEngine = GOOGLE_FREE_ENGINE;
  // A profile saved before Safe Browsing existed never saw its notice: it stays off, and is offered once.
  if (typeof saved['safeBrowsingAsked'] === 'boolean') settings.safeBrowsingAsked = saved['safeBrowsingAsked'];
  if (typeof saved['safeBrowsing'] === 'boolean') settings.safeBrowsing = saved['safeBrowsing'] && settings.safeBrowsingAsked && !settings.googleFree;
  // Profiles from before blocking existed get it on, as new ones do: the lists aren't anyone's account, and need no notice first.
  const adBlocking = saved['adBlocking'] as Record<string, unknown> | undefined;
  if (adBlocking && typeof adBlocking === 'object') {
    if (typeof adBlocking['enabled'] === 'boolean') settings.adBlocking.enabled = adBlocking['enabled'];
    if (Array.isArray(adBlocking['offSites'])) settings.adBlocking.offSites = cleanOffSites(adBlocking['offSites']);
  }
  const tabCounts = saved['tabCounts'] as Record<string, unknown> | undefined;
  if (tabCounts && typeof tabCounts === 'object') {
    if (typeof tabCounts['enabled'] === 'boolean') settings.tabCounts.enabled = tabCounts['enabled'];
    if (Array.isArray(tabCounts['offSites'])) settings.tabCounts.offSites = cleanCountSites(tabCounts['offSites']);
  }
  const motion = saved['motion'];
  if (motion && typeof motion === 'object') {
    for (const key of Object.keys(settings.motion) as (keyof MotionSettings)[]) {
      const value = (motion as Record<string, unknown>)[key];
      if (typeof value === 'boolean') settings.motion[key] = value;
    }
  }
  const assistant = saved['assistant'] as Record<string, unknown> | undefined;
  if (assistant && typeof assistant === 'object') {
    if (typeof assistant['enabled'] === 'boolean') settings.assistant.enabled = assistant['enabled'];
    if (isAssistantProvider(assistant['provider'])) settings.assistant.provider = assistant['provider'];
    if (typeof assistant['model'] === 'string' && assistant['model'].length <= ASSISTANT_MODEL_MAX) settings.assistant.model = assistant['model'];
    settings.assistant.localModels = assistant['localModels'] === true;
    if (settings.assistant.provider === 'ollama' && !settings.assistant.localModels) {
      settings.assistant.provider = null;
      settings.assistant.model = null;
    }
    if (assistant['keep'] === 'forever' || assistant['keep'] === '90d' || assistant['keep'] === '30d') settings.assistant.keep = assistant['keep'];
    if (isAssistantScope(assistant['scope'])) settings.assistant.scope = assistant['scope'];
    if (typeof assistant['readsNothing'] === 'boolean') settings.assistant.readsNothing = assistant['readsNothing'];
    const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length <= 300).slice(0, 500) : []);
    // Every one that sync can have made, however many: one that's left out is read again without anyone asking for it (#736).
    const sites: unknown[] = Array.isArray(assistant['neverSites']) ? assistant['neverSites'] : [];
    settings.assistant.neverSites = cleanNeverSites(sites.filter((x): x is string => typeof x === 'string' && x.length <= NEVER_ENTRY_MAX));
    settings.assistant.offChords = strings(assistant['offChords']);
    if (typeof assistant['codexImages'] === 'boolean') settings.assistant.codexImages = assistant['codexImages'];
    if (typeof assistant['acting'] === 'boolean') settings.assistant.acting = assistant['acting'];
    settings.assistant.actSites = cleanActSites(strings(assistant['actSites']));
    if (typeof assistant['dictate'] === 'boolean') settings.assistant.dictate = assistant['dictate'];
    settings.assistant.dictation = DICTATION_KINDS.find((kind) => kind === assistant['dictation']) ?? null;
    if (typeof assistant['tidyDictation'] === 'boolean') settings.assistant.tidyDictation = assistant['tidyDictation'];
  }
  settings.reader = cleanReaderSettings(settings.reader, saved['reader']);
  const effects = saved['effects'] as Record<string, unknown> | undefined;
  if (effects && typeof effects === 'object' && typeof effects['wet'] === 'boolean') settings.effects.wet = effects['wet'];
  settings.proxy = cleanProxy(saved['proxy']) ?? settings.proxy;
  if (typeof saved['encryptExports'] === 'boolean') settings.encryptExports = saved['encryptExports'];
  settings.passwords = restorePasswordSettings(saved['passwords']);
  return settings;
}

/**
 * A saved chord as it may come back. A proxy of its own stays only on a chord
 * that keeps its own sign-ins, and only if it can be used; without one, the
 * chord uses the proxy for every chord.
 */
export function restoreChord(chord: Chord): Chord {
  // Sign-ins kept apart need an id as `isId` allows (its partition's folder is named from it, #315), and never a private
  // window's (records.ts' check, the same): any other shares the default sign-ins.
  const profileId = chord.profileId === DEFAULT_PROFILE || (isId(chord.profileId) && !isPrivateProfile(chord.profileId)) ? chord.profileId : DEFAULT_PROFILE;
  const { proxy, ...rest } = { ...chord, profileId };
  const usable = proxy && profileId !== DEFAULT_PROFILE ? cleanProxy(proxy) : null;
  return usable ? { ...rest, proxy: usable } : rest;
}

/**
 * Parents in a cycle (a node its own parent, two splits each in the other) go to their section's root, so no walk up
 * or down ever loops (#27). They come from damaged or adversarial saved state, or from an undo putting a folder back
 * into what was moved into it. One member of each cycle moves, the one with the smallest id, so which one doesn't
 * depend on the nodes' order; what hangs below a cycle stays where it is. One walk: a node known to reach a root is
 * never walked again (#473 r1). Returns the nodes it moved, to be written.
 */
function breakCycles(state: State): NodeId[] {
  const cut: NodeId[] = [];
  // Which walk met each node; a node met by an earlier walk reaches a root (that walk ended at one, or cut its cycle).
  const met = new Map<NodeId, number>();
  let walk = 0;
  for (const start of nodeList(state)) {
    // At a root, in a node at one (most nodes: a tab in a top-level folder), or met already: nothing to walk.
    if (start.parentId === null || nodeOf(state, start.parentId)?.parentId === null || met.has(start.id)) continue;
    walk++;
    for (let node: SidebarNode | undefined = start; node; ) {
      met.set(node.id, walk);
      const up: NodeId | null = node.parentId;
      if (up === null) break;
      const seen = met.get(up);
      if (seen === undefined) {
        node = nodeOf(state, up);
        continue;
      }
      if (seen === walk) {
        // A cycle, from `up` round to `node`: its smallest id goes to the root.
        let pick = up;
        for (let id = nodeOf(state, up)!.parentId!; id !== up; id = nodeOf(state, id)!.parentId!) if (id < pick) pick = id;
        nodeOf(state, pick)!.parentId = null;
        cut.push(pick);
      }
      break;
    }
  }
  return cut;
}

/** What restore repaired that main writes back at launch, as tidying (#473 r1, #496 r1): nodes, and settings by key. */
export interface Repaired {
  nodes: NodeId[];
  settings: (keyof Settings)[];
}

/**
 * Chords that aren't there out of the lists of chords settings keep: where passwords are on despite a password manager,
 * or off, and where the assistant is off (#39). Left in, they filled the lists (500 ids at most), after which a chord's
 * own switch did nothing. Only at restore (#496 r1): Undo isn't kept across a launch, so a chord that isn't there then
 * can't come back here. Never as a deletion falls out of Undo: a chord can be in Undo twice (made again by sync or an
 * import) and come back from the newer, and a list pruned then would be a whole-list write stamped as yours, which sync
 * could carry over another computer's "off". Returns the settings it changed.
 */
export function forgetChordIds(settings: Settings, gone: (id: string) => boolean): (keyof Settings)[] {
  const changed = new Set<keyof Settings>();
  const keep = (ids: string[]) => (ids.some(gone) ? ids.filter((id) => !gone(id)) : ids);
  const on = keep(settings.passwords.onChords);
  const off = keep(settings.passwords.offChords);
  if (on !== settings.passwords.onChords || off !== settings.passwords.offChords) {
    settings.passwords = { ...settings.passwords, onChords: on, offChords: off };
    changed.add('passwords');
  }
  const assistant = keep(settings.assistant.offChords);
  if (assistant !== settings.assistant.offChords) {
    settings.assistant = { ...settings.assistant, offChords: assistant };
    changed.add('assistant');
  }
  return [...changed];
}

/**
 * The state to start with: the saved one, repaired, or a fresh seed when
 * nothing usable was saved. `seed` supplies ids, time, the home page and the
 * first chord's theme for that case. `repaired` gets what the repair changed
 * that main writes back: nodes (a cycle's cut, #473 r1) and settings (the
 * per-chord lists pruned, #496 r1).
 */
export function restoreState(saved: PersistedState | null, seed: SeedOptions, repaired?: Repaired): State {
  if (!saved || !saved.chords.some((c) => !c.private)) {
    const fresh = seedState(seed);
    if (saved) {
      fresh.settings = restoreSettings(saved.settings, seed.platform);
      fresh.sitePermissions = restorePermissions(saved.sitePermissions);
      fresh.downloads = restoreDownloads(saved.downloads);
      fresh.favorites = restoreFavorites(saved.favorites);
      fresh.extensions = restoreExtensions(saved.extensions);
      fresh.siteZoom = restoreZoom(saved.siteZoom);
      fresh.appLinksAlways = restoreAlways(saved.appLinksAlways);
    }
    // No chords yet: first run, unless onboarding already finished once (or --no-first-run).
    if (seed.firstRun && saved?.settings['onboarded'] !== true) fresh.settings.onboarded = false;
    return fresh;
  }

  const state = emptyState();
  state.settings = restoreSettings(saved.settings, seed.platform);
  state.sitePermissions = restorePermissions(saved.sitePermissions);
  state.downloads = restoreDownloads(saved.downloads);
  state.favorites = restoreFavorites(saved.favorites);
  state.extensions = restoreExtensions(saved.extensions);
  state.siteZoom = restoreZoom(saved.siteZoom);
  state.appLinksAlways = restoreAlways(saved.appLinksAlways);
  // A private window's chord is never saved; if one ever were, it doesn't come back.
  for (const chord of saved.chords) if (!chord.private) state.chords[chord.id] = restoreChord(chord);
  // A deleted chord can't come back after a relaunch (Undo isn't kept): its id leaves the per-chord lists (#39).
  const pruned = forgetChordIds(state.settings, (id) => !Object.hasOwn(state.chords, id));
  if (repaired) repaired.settings.push(...pruned);
  state.linkRoutes = restoreRoutes(saved.linkRoutes, state.chords);
  for (const node of saved.nodes) {
    if (!state.chords[node.chordId]) continue;
    setNode(state, { ...node });
  }
  // Children whose folder (or split) is gone move to the section root rather than vanish.
  for (const node of nodeList(state)) {
    if (node.parentId && !nodeOf(state, node.parentId)) node.parentId = null;
  }
  // What it cut is written back (`repaired`): otherwise a later write of one member alone brings the old shape back.
  const cut = breakCycles(state);
  if (repaired) repaired.nodes.push(...cut);
  // Splits come back whole: two to four panes, sizes that match (split.ts).
  for (const node of nodeList(state)) {
    if (node.kind === 'split') node.sizes = Array.isArray(node.sizes) ? node.sizes.filter((s) => typeof s === 'number') : [];
  }
  settleSplits(state);
  // No live entries: every tab starts unloaded, and gets one when its page starts loading.

  const firstChord = sortedChords(state)[0]!;
  // A tab shows in one window at a time; if saved windows disagree, the first keeps it.
  const shown = new Set<string>();
  for (const win of saved.windows) {
    if (win.private) continue;
    const activeChordId = state.chords[win.activeChordId] ? win.activeChordId : firstChord.id;
    const activeTab: WindowModel['activeTab'] = {};
    for (const [chordId, tabId] of Object.entries(win.activeTab)) {
      if (!state.chords[chordId]) continue;
      activeTab[chordId] = tabId && nodeOf(state, tabId)?.kind === 'tab' && nodeOf(state, tabId)?.chordId === chordId ? tabId : null;
    }
    // A split shows all its panes, so it's the whole group that one window keeps.
    const showing = activeTab[activeChordId];
    const group = showing ? shownWith(state, showing) : [];
    if (group.some((id) => shown.has(id))) activeTab[activeChordId] = null;
    else for (const id of group) shown.add(id);
    activeTab[activeChordId] ??= null;
    const width = win.sidebarWidth;
    const sidebarWidth = typeof width === 'number' && width >= SIDEBAR_WIDTH.min && width <= SIDEBAR_WIDTH.max ? width : SIDEBAR_WIDTH.default;
    // An agent's tab shown over the chord (S18) was in memory only.
    const { agentTab: _agentTab, ...kept } = win;
    state.windows[win.id] = { ...kept, activeChordId, activeTab, sidebarWidth };
  }
  if (Object.keys(state.windows).length === 0) {
    const id = seed.newId();
    state.windows[id] = { id, activeChordId: firstChord.id, activeTab: { [firstChord.id]: null }, sidebar: 'docked', sidebarWidth: SIDEBAR_WIDTH.default, bounds: null };
  }
  return state;
}
