/**
 * The IPC contract (ARCHITECTURE.md §8). Every channel is declared once here,
 * with the renderer roles allowed to use it and zod schemas for its payloads.
 * Main validates every request against this table; web content gets no IPC.
 */
import {
  ARCHIVE_AFTER_MS,
  EFFECT_PRESET_IDS,
  EFFECTS_LIMITS,
  MAX_PROXY_BYPASS,
  NEVER_ENTRY_MAX,
  PROXY_SCHEMES,
  READER_FONTS,
  READER_SIZES,
  READER_THEMES,
  READER_WIDTHS,
  SEARCH_ENGINES,
  SHORTCUTS,
  UI_SCALES,
  PASSPHRASE_MAX,
  PASSWORD_LIMITS,
  passphraseProblem,
  ASSISTANT_FORM_AREA_MAX,
  ASSISTANT_FORM_MAX_FIELDS,
  ASSISTANT_DRAFT_MAX,
  ASSISTANT_MODEL_MAX,
  ASSISTANT_PROVIDERS,
  ASSISTANT_SCOPES,
  DICTATION_ACTIONS,
  DICTATION_KINDS,
  SPEECH_MODEL_ACTIONS,
  type DictationAction,
  type DictationKind,
  type SpeechModelAction,
  type SpeechModelsView,
  type DictationSign,
  type ActionId as CoreActionId,
  type ArchiveAfter,
  type ArchivedTab,
  type Choice,
  type Chord,
  type CustomTheme,
  type InterfaceSettings,
  type LinkRoute,
  type Command,
  type DownloadAction,
  type AssistantContextUsage,
  type AssistantTabName,
  type EffectPresetId,
  type ExportCounts,
  type AssistantHit,
  type AssistantMessage,
  type AssistantProvider,
  type AssistantScope,
  type ImportBrowser,
  type ImportChoices,
  type ImportOverview,
  type ImportTarget,
  type ImportedCounts,
  type MergeCapped,
  type MergeCounts,
  type FolderInspection,
  type SyncStatus,
  type ReaderArticle,
  type SettingChange,
  type ScreenshotEntry,
  type ReaderSettings,
  type SearchEngineId,
  type Settings,
  type SettingsPatch as CoreSettingsPatch,
  type PermissionDecision,
  type SitePermission,
  type SitePermissions,
  type ChordThemeSpec,
  type ProxySettings as CoreProxySettings,
  type State,
  type LateWords,
} from '@chord/core';
import type { LoginSummary, PasswordImportChoices, PasswordImportResult, PasswordImportSummary, PasswordImportUndone } from '@chord/core';
import type { AccessLine } from '@chord/core/extension-access';
import { z } from 'zod';

export * from './passwords';

/**
 * `internal` is the Settings window; `archive` is the archive page (it alone sees archived tabs); `preview` draws hover
 * previews; `mini` is a mini window's bar; `reader` is a tab's reader view (it sees that tab's article and nothing else);
 * `devtools` is the bar of a tab's developer tools in a window of their own (it sees that tab's site, and docks them);
 * `dialog` is the card over a page that asks something (it sees that page's question, and answers it).
 */
export type Role = 'shell' | 'overlay' | 'popover' | 'internal' | 'archive' | 'preview' | 'mini' | 'reader' | 'devtools' | 'dialog';

const Platform = z.enum(['darwin', 'win32', 'linux']);
type Platform = z.infer<typeof Platform>;

export const SystemInfo = z.object({
  platform: Platform,
  appearance: z.enum(['light', 'dark']),
  /** OS accent color as `#rrggbb`, when the OS exposes one. */
  accentColor: z.string().nullable(),
  prefersReducedMotion: z.boolean(),
  prefersReducedTransparency: z.boolean(),
  forcedColors: z.boolean(),
  /** Whether an OS material (vibrancy, Mica) shows through the window. */
  material: z.enum(['translucent', 'solid']),
  windowChrome: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('traffic-lights'), reservedWidth: z.number() }),
    z.object({ kind: z.literal('overlay'), height: z.number(), reservedWidth: z.number(), side: z.enum(['left', 'right']) }),
  ]),
});
export type SystemInfo = z.infer<typeof SystemInfo>;

const NavAction = z.enum(['back', 'forward', 'reload', 'stop']);
type NavAction = z.infer<typeof NavAction>;

/** Any action in the shortcut registry, by id. */
const ActionId = z.custom<CoreActionId>((value) => typeof value === 'string' && SHORTCUTS.some((s) => s.id === value));

const id = z.string().min(1).max(64);
const url = z.string().min(1).max(32_768);

const Oklch = z.strictObject({ l: z.number().min(0).max(1), c: z.number().min(0).max(0.4), h: z.number().min(0).max(360) });
const ChordTheme = z.strictObject({
  stops: z.array(Oklch).min(1).max(3),
  grain: z.number().min(0).max(1),
  appearance: z.enum(['light', 'dark', 'auto']),
  themeId: z.string().max(64).nullable().optional(),
});

/**
 * A proxy (Settings → Privacy → Proxy), for every chord or a chord's own.
 * Its shape only: core's cleanProxy checks the host, port, addresses and file
 * the way Chromium reads them, and drops a proxy it can't use.
 */
const proxyServer = z.strictObject({
  scheme: z.enum(PROXY_SCHEMES),
  host: z.string().min(1).max(260),
  port: z.number().int().min(1).max(65_535),
  bypass: z.array(z.string().min(1).max(260)).max(MAX_PROXY_BYPASS),
});
const proxyPac = z.string().min(1).max(8192);
const ProxySettingsSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('system'), server: proxyServer.nullable(), pac: proxyPac.nullable() }),
  z.strictObject({ mode: z.literal('none'), server: proxyServer.nullable(), pac: proxyPac.nullable() }),
  z.strictObject({ mode: z.literal('server'), server: proxyServer, pac: proxyPac.nullable() }),
  z.strictObject({ mode: z.literal('pac'), server: proxyServer.nullable(), pac: proxyPac }),
]);
// Compile-time check: the schema is core's type.
const _proxyMatch = (p: z.infer<typeof ProxySettingsSchema>): CoreProxySettings => p;
void _proxyMatch;

/** A theme in the library (Settings → Appearance). */
const CustomThemeSchema = z.strictObject({
  id: z.string().min(1).max(64),
  name: z.string().max(40),
  stops: z.array(Oklch).min(1).max(3),
  grain: z.number().min(0).max(1),
});
/** An emoji, a symbol, or a letter: one or two grapheme clusters at most. */
/** What an assistant chat may read without asking (core's ASSISTANT_SCOPES). */
const assistantScope = z.enum(ASSISTANT_SCOPES);
const chordIcon = z.string().min(1).max(16);
const chordName = z.string().max(64);

/** Commands a renderer may send. Engine-only commands (tab.updated, tab.live) are not accepted from renderers. */
export const RendererCommand = z.discriminatedUnion('t', [
  z.object({ t: z.literal('tab.open'), windowId: id, url, background: z.boolean().optional(), pinned: z.boolean().optional(), route: z.boolean().optional() }),
  // Link routes (from Crest): "Always open linear.app in Work?" answers with linkRoute.set.
  // A route's site: a host, and maybe a path (`github.com/acme`).
  z.object({ t: z.literal('linkRoute.set'), host: z.string().min(1).max(1000), chordId: id }),
  z.object({ t: z.literal('linkRoute.delete'), host: z.string().min(1).max(1000) }),
  z.object({ t: z.literal('tab.activate'), windowId: id, nodeId: id, touch: z.boolean().optional() }),
  z.object({ t: z.literal('tab.close'), windowId: id, nodeId: id }),
  z.object({ t: z.literal('tab.reopenClosed'), windowId: id }),
  z.object({ t: z.literal('tab.navigate'), nodeId: id, url }),
  z.object({ t: z.literal('tab.cycle'), windowId: id, direction: z.union([z.literal(1), z.literal(-1)]) }),
  z.object({
    t: z.literal('node.move'),
    nodeId: id,
    section: z.enum(['pinned', 'today']),
    index: z.number().int().min(0).max(10_000),
    parentId: id.nullable().optional(),
  }),
  // Undo for a move to another chord: back to the exact spot it left.
  z.object({
    t: z.literal('node.moveToChord'),
    nodeId: id,
    chordId: id,
    place: z.object({ section: z.enum(['pinned', 'today']), parentId: id.nullable(), rank: z.string().min(1).max(256) }).optional(),
  }),
  z.object({ t: z.literal('folder.rename'), nodeId: id, title: z.string().max(200) }),
  z.object({ t: z.literal('folder.toggle'), nodeId: id, collapsed: z.boolean() }),
  z.object({ t: z.literal('folder.restore'), nodeId: id }),
  // Dragging a tab onto the Favorites row; the shell picks the id (a UUID).
  z.object({ t: z.literal('favorite.add'), favoriteId: z.uuid(), nodeId: id, index: z.number().int().min(0).max(1000).optional() }),
  z.object({ t: z.literal('favorite.move'), favoriteId: id, index: z.number().int().min(0).max(1000), chordId: id.optional() }),
  z.object({ t: z.literal('favorite.open'), windowId: id, favoriteId: id }),
  // Undo for Clear.
  z.object({ t: z.literal('closed.restore'), windowId: id, nodeIds: z.array(id).max(500), activate: id.nullable().optional() }),
  z.object({ t: z.literal('window.sidebarWidth'), windowId: id, width: z.number().min(0).max(10_000) }),
  z.object({ t: z.literal('tab.pin'), nodeId: id }),
  z.object({ t: z.literal('tab.unpin'), nodeId: id }),
  // The speaker on a tab's row, its menu, and the Now playing card.
  z.object({ t: z.literal('tab.mute'), nodeId: id, muted: z.boolean() }),
  z.object({ t: z.literal('download.clear'), windowId: id }),
  z.object({ t: z.literal('window.sidebar'), windowId: id, sidebar: z.enum(['docked', 'collapsed']) }),
  z.object({ t: z.literal('chord.create'), windowId: id, name: chordName, icon: chordIcon, theme: ChordTheme }),
  z.object({ t: z.literal('chord.activate'), windowId: id, chordId: id }),
  z.object({ t: z.literal('chord.cycle'), windowId: id, direction: z.union([z.literal(1), z.literal(-1)]) }),
  z.object({ t: z.literal('chord.goto'), windowId: id, index: z.number().int().min(0).max(8) }),
  z.object({ t: z.literal('chord.update'), chordId: id, name: chordName.optional(), icon: chordIcon.optional() }),
  z.object({ t: z.literal('chord.restore'), windowId: id, chordId: id }),
  z.object({ t: z.literal('extension.pin'), profileId: id, id: z.string().regex(/^[a-p]{32}$/), pinned: z.boolean() }),
  z.object({ t: z.literal('extension.restore'), profileId: id, id: z.string().regex(/^[a-p]{32}$/) }),
  // First run (DESIGN.md §8.1) themes the chord being made, and finishes; the shell can't change other settings.
  z.object({ t: z.literal('chord.theme'), chordId: id, theme: ChordTheme.partial() }),
  z.object({ t: z.literal('settings.set'), settings: z.strictObject({ onboarded: z.literal(true) }) }),
  // Undo for "Keep sign-ins separate": back to shared sign-ins, or to the chord's own (Chord's IDs are UUIDs).
  z.object({ t: z.literal('chord.profile'), chordId: id, profileId: z.union([z.literal('default'), z.uuid()]) }),
  // Undo for a chord's own proxy: the proxy it had, and the sign-ins it had with it.
  z.object({ t: z.literal('chord.proxy'), chordId: id, proxy: ProxySettingsSchema.nullable(), profileId: z.union([z.literal('default'), z.uuid()]).optional() }),
  // Split view (DESIGN.md §8.4): drop a tab on the page, drag a divider, drag a pane out, Undo for separating, ⌘⌥[ / ⌘⌥].
  z.object({
    t: z.literal('split.add'),
    windowId: id,
    withId: id,
    nodeId: id.optional(),
    url: url.optional(),
    index: z.number().int().min(0).max(4).optional(),
    direction: z.enum(['row', 'column']).optional(),
  }),
  z.object({ t: z.literal('split.resize'), splitId: id, sizes: z.array(z.number().positive().max(1)).min(2).max(4) }),
  z.object({ t: z.literal('split.remove'), nodeId: id }),
  z.object({
    t: z.literal('split.join'),
    windowId: id,
    splitId: id,
    nodeIds: z.array(id).min(2).max(4),
    direction: z.enum(['row', 'column']),
    sizes: z.array(z.number().positive().max(1)).min(2).max(4).optional(),
    focus: id.optional(),
  }),
  z.object({ t: z.literal('split.focus'), windowId: id, direction: z.union([z.literal(1), z.literal(-1)]) }),
  // Undo for a page's "Block ads on this site".
  z.object({ t: z.literal('adBlocking.site'), site: z.string().min(1).max(300), off: z.boolean(), chordId: id.optional() }),
  z.object({ t: z.literal('tabCounts.site'), site: z.string().min(1).max(300), off: z.boolean() }),
  // An import's toast: Undo. (Main also takes its history back; import.add is main's alone.)
  z.object({ t: z.literal('import.undo'), importId: id }),
  // A toast's Undo for a change to a site's Effects (main takes it over: Effects live outside the store).
  z.object({ t: z.literal('effects.undo'), token: z.string().regex(/^[0-9a-f]{16,32}$/) }),
  // A toast's Undo for a form the assistant filled (main takes it over: what was there before stays in the page).
  z.object({ t: z.literal('assistant.undoFill'), token: z.string().regex(/^[0-9a-f]{16,32}$/) }),
  // Outside agents (S18; main takes them over): the bar's Stop and continue, and the toasts when an agent's done.
  z.object({ t: z.literal('agents.stopAll') }),
  z.object({ t: z.literal('agents.continue'), chordId: id }),
  z.object({ t: z.literal('agents.keep'), windowId: id, chordId: id }),
  z.object({ t: z.literal('agents.closeAll'), chordId: id }),
  z.object({ t: z.literal('agents.unshare'), nodeId: id }),
  z.object({ t: z.literal('agents.undoClose'), token: z.string().regex(/^[0-9a-f]{16,32}$/) }),
  // Presenting mode's indicator turns it off. Only yours: shares start and end it in main.
  z.object({ t: z.literal('presenting.set'), on: z.boolean(), by: z.literal('you') }),
  // Sync (S15 §8): Undo for turning it off or removing a computer, before either happens (main takes it over);
  // Undo for joining with the synced setup, whose chords made way; and a problem's toast, opening Settings.
  z.object({ t: z.literal('sync.undo'), token: z.string().regex(/^[0-9a-f]{16,32}$/) }),
  z.object({ t: z.literal('sync.unreplace'), windowId: id, chordIds: z.array(id).max(1000) }),
  z.object({ t: z.literal('sync.open') }),
  // chord.delete isn't here: main deletes, then offers Undo in a toast. So is split.separate.
]);
export type RendererCommand = z.infer<typeof RendererCommand>;
// Compile-time check: every renderer command is a real core command.
const _commandsMatch = (c: RendererCommand): Command => c;
void _commandsMatch;

const engineIds = SEARCH_ENGINES.map((e) => e.id) as [SearchEngineId, ...SearchEngineId[]];

const archiveAfterIds = Object.keys(ARCHIVE_AFTER_MS) as [ArchiveAfter, ...ArchiveAfter[]];

const SettingsPatch = z.strictObject({
  searchEngine: z.enum(engineIds).optional(),
  archiveAfter: z.enum(archiveAfterIds).optional(),
  sleepTabs: z.boolean().optional(),
  autoPip: z.boolean().optional(),
  pagePreviews: z.boolean().optional(),
  presentingHidesSidebar: z.boolean().optional(),
  sidebarPeek: z.boolean().optional(),
  tabReloadButton: z.boolean().optional(),
  navButtonsByAddress: z.boolean().optional(),
  keepScreenshots: z.boolean().optional(),
  uiScale: z.literal(UI_SCALES).optional(),
  colorScheme: z.enum(['system', 'light', 'dark']).optional(),
  extensionButtons: z.enum(['sidebar', 'titleBar']).optional(),
  searchSuggestions: z.boolean().optional(),
  checkForUpdates: z.boolean().optional(),
  // Settings → Agents' switch (S18 M1d). Who's allowed goes through settings:agents, never this.
  agentsEnabled: z.boolean().optional(),
  googleFree: z.boolean().optional(),
  // Settings → Privacy's switch, with the notice beside it (main ignores it in Google-free mode).
  safeBrowsing: z.boolean().optional(),
  // Settings → Privacy → Block ads and trackers, and the sites it's off for (core normalizes them).
  tabCounts: z
    .strictObject({
      enabled: z.boolean(),
      offSites: z.array(z.string().max(300)).max(500),
    })
    .partial()
    .optional(),
  adBlocking: z
    .strictObject({ enabled: z.boolean(), offSites: z.array(z.string().max(300)).max(1000) })
    .partial()
    .optional(),
  separateSignIns: z.boolean().optional(),
  externalLinks: z.enum(['mini', 'tab']).optional(),
  spellcheck: z
    .strictObject({ enabled: z.boolean(), language: z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/).nullable() })
    .partial()
    .optional(),
  // Per action: its new keys, or null for the registry's. Main checks every combination again.
  shortcuts: z.record(z.string().max(64), z.array(z.string().max(48)).max(8).nullable()).optional(),
  interface: z.strictObject({ contrast: z.number().min(0).max(1), glass: z.number().min(0).max(1) }).partial().optional(),
  motion: z
    .strictObject({
      followSystem: z.boolean(),
      commandBar: z.boolean(),
      chordSlide: z.boolean(),
      tabMoves: z.boolean(),
      sidebar: z.boolean(),
      colorBlend: z.boolean(),
    })
    .partial()
    .optional(),
  // Settings → Effects: dry or wet everywhere.
  effects: z.strictObject({ wet: z.boolean() }).partial().optional(),
  // Settings → Privacy → Proxy: the proxy for every chord, whole.
  proxy: ProxySettingsSchema.optional(),
  // Settings → Your data → Export: whether the card starts with Encrypt with a passphrase on.
  encryptExports: z.boolean().optional(),
  // Settings → Passwords: the switch, Lock after, and each chord's own: on despite a password manager's extension, or off by hand.
  passwords: z
    .strictObject({
      enabled: z.boolean(),
      lockAfter: z.union([z.literal(5), z.literal(15), z.literal(30), z.literal(60), z.literal(240), z.literal('never')]),
      onChords: z.array(z.string().min(1).max(100)).max(500),
      offChords: z.array(z.string().min(1).max(100)).max(500),
    })
    .partial()
    .optional(),
  assistant: z
    .strictObject({
      enabled: z.boolean(),
      provider: z.enum(ASSISTANT_PROVIDERS).nullable(),
      model: z.string().max(ASSISTANT_MODEL_MAX).nullable(),
      localModels: z.boolean(),
      keep: z.enum(['forever', '90d', '30d']),
      scope: assistantScope,
      readsNothing: z.boolean(),
      offChords: z.array(z.string().max(64)).max(500),
      codexImages: z.boolean(),
      acting: z.boolean(),
      actSites: z.array(z.string().max(253)).max(100),
      dictate: z.boolean(),
      dictation: z.enum(DICTATION_KINDS).nullable(),
      tidyDictation: z.boolean(),
    })
    .partial()
    .optional(),
});
type SettingsPatch = z.infer<typeof SettingsPatch>;
const _settingsMatch = (p: SettingsPatch): CoreSettingsPatch => p;
void _settingsMatch;

const ChordThemePatch = ChordTheme.partial();
type ChordThemePatch = z.infer<typeof ChordThemePatch>;

/** An installed extension, as Settings → Extensions lists it. */
export interface ExtensionInfo {
  id: string;
  profileId: string;
  name: string;
  version: string;
  source: 'store' | 'unpacked';
  description: string;
  /** PNG data URL, or null when it has no icon. */
  icon: string | null;
  hasOptions: boolean;
  /** Loaded and running in this session. */
  loaded: boolean;
  /** An update that waits for you (#591): since when, and whether it asks for more, or also about what it has (ExtensionUpdateCard's `already`). */
  held: { since: number; already: boolean } | null;
}

/**
 * The update check's last answer (Settings → About). `unavailable` in
 * development builds, which aren't released; `managed` in a Flatpak, which
 * Flathub updates; `idle` before the first check.
 */
export type UpdateStatus =
  | { state: 'unavailable' }
  | { state: 'managed' }
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'current'; checkedAt: number }
  | { state: 'available'; checkedAt: number; version: string; url: string }
  /** Installing itself (Windows installer, AppImage): downloading in the background, then waiting for a restart. */
  | { state: 'downloading'; checkedAt: number; version: string; url: string; percent: number }
  | { state: 'ready'; checkedAt: number; version: string; url: string }
  | { state: 'failed'; checkedAt: number };

/**
 * Whether Chord is the default browser. `system`: only the OS's settings can
 * tell or change it (a Flatpak can't); `unavailable`: a development build,
 * which the OS doesn't know about.
 */
export const DefaultBrowserStatus = z.enum(['default', 'not-default', 'system', 'unavailable']);
export type DefaultBrowserStatus = z.infer<typeof DefaultBrowserStatus>;

/** What the Settings window shows: settings, the chord in the last-used window (for Appearance), every chord, and extensions. */
export interface SettingsSnapshot {
  settings: Settings;
  chord: Pick<Chord, 'id' | 'name' | 'icon' | 'theme'> | null;
  /** Every chord in switcher order, for Settings → General → Sign-ins, Privacy → Proxy and Passwords' chords (with their colors). */
  chords: Pick<Chord, 'id' | 'name' | 'icon' | 'profileId' | 'proxy' | 'theme'>[];
  extensions: ExtensionInfo[];
  /** What you allowed or blocked, by site (Settings → Site permissions). */
  sitePermissions: SitePermissions;
  /** Links a site opens in an app with no card, by site (#899): never a private window's. */
  appLinksAlways: { origin: string; kind: string; program: string }[];
  /** Spelling dictionaries Chord can use (Windows and Linux); empty on macOS, where the system's own checks spelling. */
  spellcheckLanguages: string[];
  /** Settings → General → Link routes, by site. */
  linkRoutes: LinkRoute[];
  /** Settings → Effects: every site with Effects, newest change first. */
  effects: EffectsSite[];
  /** Whether this build lets the assistant click and type (S18 M2e): Settings → Assistant's *Acting on pages* shows. */
  assistantActing: boolean;
  /** This build has dictation: Settings → Assistant's *Dictation* shows. */
  dictation: boolean;
}

/** The speech models, for the message box's card and Settings. */
export interface SpeechModelsApi {
  view(): Promise<SpeechModelsView | null>;
  /** Whether it counted: fetching one takes a press of yours. */
  act(kind: DictationKind, action: SpeechModelAction): Promise<boolean>;
  onChanged(listener: (view: SpeechModelsView) => void): () => void;
}

/** A site with Effects, as Settings → Effects lists it. */
export interface EffectsSite {
  host: string;
  /** Its own switch. */
  wet: boolean;
  /** "Your CSS · 2 hidden · Dark". */
  summary: string;
  updatedAt: number;
}

/** Settings → Effects: a site dry or wet, or its Effects removed (Settings asks a second time first). */
export const EffectsSiteChange = z.discriminatedUnion('do', [
  z.strictObject({ do: z.literal('wet'), host: z.string().min(1).max(300), wet: z.boolean() }),
  z.strictObject({ do: z.literal('remove'), host: z.string().min(1).max(300) }),
]);
export type EffectsSiteChange = z.infer<typeof EffectsSiteChange>;

/** Something the sanitizer left out ("url()", "@import"), the line it was on, and why: it would load a file, or Chord doesn't know it. */
interface EffectsRemoval {
  what: string;
  line: number;
  kind: 'fetch' | 'unknown';
}

/** One site's Effects as the card shows them (DESIGN.md §7.15), pushed as `effects:state` while it's open. */
export interface EffectsView {
  host: string;
  /** The site's own switch. */
  wet: boolean;
  /** Settings' switch for every site: dry there makes every site dry, whatever its own switch says. */
  everywhere: boolean;
  /** Your CSS, as you wrote it, and its own switch. */
  css: string;
  cssOn: boolean;
  /** What the sanitizer left out of your CSS, and the line each was on. */
  removed: EffectsRemoval[];
  /** Each element you hid, with its own switch; `usable` is false when the sanitizer can't use its selector, so it hides nothing. */
  hidden: { selector: string; label: string; on: boolean; usable: boolean }[];
  presets: EffectPresetId[];
  /** Each of the assistant's patches: its stylesheet (as the assistant or you wrote it), its own switch, and what was left out of it while it's on. */
  assistant: { id: string; ask: string; summary: string; css: string; on: boolean; removed: EffectsRemoval[] }[];
  /**
   * Asking the assistant: offered only where the assistant may read the page (set up, on in this
   * chord, not a Never site, not a private window); how a request is going.
   */
  ask: {
    available: boolean;
    /** "Claude Code" or "Codex". */
    provider: string | null;
    busy: boolean;
    startedAt: number | null;
    /** Why the last request gave nothing, in a sentence. */
    error: string | null;
    /** What Chord left out of the last patch the assistant wrote. */
    note: string | null;
  };
  /** A private window's: what's changed here lasts only as long as the window. */
  private: boolean;
}

/** What the card asks main to do. Main checks it against the card's own site again. */
export const EffectsAction = z.discriminatedUnion('do', [
  z.object({ do: z.literal('css'), css: z.string().max(EFFECTS_LIMITS.css) }),
  z.object({ do: z.literal('cssOn'), on: z.boolean() }),
  z.object({ do: z.literal('wet'), wet: z.boolean() }),
  z.object({ do: z.literal('everywhere'), wet: z.boolean() }),
  z.object({ do: z.literal('preset'), id: z.enum(EFFECT_PRESET_IDS), on: z.boolean() }),
  /** A hidden element by its selector: on or off, edited (a narrower selector, another name), or removed. */
  z.object({ do: z.literal('hiddenOn'), selector: z.string().min(1).max(EFFECTS_LIMITS.selector), on: z.boolean() }),
  z.object({
    do: z.literal('editHidden'),
    selector: z.string().min(1).max(EFFECTS_LIMITS.selector),
    next: z.object({ selector: z.string().trim().min(1).max(EFFECTS_LIMITS.selector), label: z.string().max(EFFECTS_LIMITS.label) }),
  }),
  z.object({ do: z.literal('unhide'), selector: z.string().min(1).max(EFFECTS_LIMITS.selector) }),
  /** One of the assistant's patches by its id: on or off, edited (its name and CSS), or removed. */
  z.object({ do: z.literal('assistantOn'), id: z.string().min(1).max(64), on: z.boolean() }),
  z.object({ do: z.literal('editAssistant'), id: z.string().min(1).max(64), summary: z.string().max(EFFECTS_LIMITS.summary), css: z.string().max(EFFECTS_LIMITS.assistantCss) }),
  z.object({ do: z.literal('removeAssistant'), id: z.string().min(1).max(64) }),
  z.object({ do: z.literal('clear') }),
  /** Hide an element: the card steps aside for the picker. */
  z.object({ do: z.literal('pick') }),
  z.object({ do: z.literal('ask'), text: z.string().trim().min(1).max(EFFECTS_LIMITS.ask) }),
  z.object({ do: z.literal('stop') }),
  z.object({ do: z.literal('close') }),
]);
export type EffectsAction = z.infer<typeof EffectsAction>;

/** What a mini window's bar shows (DESIGN.md §7.9): the page, and the chord "Open in" puts it in. */
export interface MiniState {
  url: string;
  host: string;
  title: string;
  /** Loaded over https: the bar shows a lock. */
  secure: boolean;
  loading: boolean;
  /** The chord "Open in" moves the page to; null when there's none it can go to. */
  target: { id: string; name: string; icon: string } | null;
}

/** What the bar of a tab's developer tools in a window of their own shows (DESIGN.md §7.16): the tab's site, and the side they'd dock on. */
export interface DevtoolsBar {
  host: string;
  title: string;
  side: 'right' | 'bottom';
}

/**
 * Developer tools' controls (DESIGN.md §7.16): close a tab's, pop them out
 * into a window, dock them back, put docked ones on the other side, and the
 * edge being dragged (`done` once it's let go, which saves the size). From
 * the shell, `nodeId` is a tab its window shows; the bar acts on its own tab.
 */
export const DevtoolsAction = z.discriminatedUnion('do', [
  z.strictObject({ do: z.literal('close'), nodeId: id.optional() }),
  z.strictObject({ do: z.literal('window'), nodeId: id.optional() }),
  z.strictObject({ do: z.literal('dock'), nodeId: id.optional() }),
  z.strictObject({ do: z.literal('side'), side: z.enum(['right', 'bottom']) }),
  z.strictObject({ do: z.literal('resize'), size: z.number().min(0).max(10_000), done: z.boolean() }),
]);
export type DevtoolsAction = z.infer<typeof DevtoolsAction>;

/** What Peek's chrome shows (DESIGN.md §7.9, §8.5). */
export interface PeekState {
  url: string;
  host: string;
  title: string;
  /** The card, in window coordinates; the page sits in it below the header. Where it was left in this window, or `home`. */
  card: Rect;
  /** Where the card goes at its default size, centered over the focused pane: a double-click on the header puts it back. */
  home: Rect;
  /** The window's page area: the card stays wholly inside it as it's moved or resized (`clampPeekCard`). */
  area: Rect;
  /** Where the card grows from: the click that opened it. */
  origin: { x: number; y: number } | null;
  /**
   * Open as tab is growing the page into the frame: the card stops where it is (#80: ⌘↵ / Ctrl+Enter in Peek's page
   * goes to main, so the overlay hears it here).
   */
  growing?: boolean;
}

/** One extension's toolbar button, for the window's current tab. */
export interface ExtensionAction {
  id: string;
  profileId: string;
  /** Shown in the shelf (or title bar); the rest are in the extensions list. */
  pinned: boolean;
  title: string;
  badgeText: string;
  /** CSS color, or null for the default. */
  badgeColor: string | null;
  /** PNG data URL at 2× the button's icon size, or null. */
  icon: string | null;
}

/** The extension buttons a window shows (ARCHITECTURE.md §12). */
export interface ExtensionsBarState {
  /** Every extension with a button, pinned or not, in a stable order. */
  actions: ExtensionAction[];
  /** How many extensions the window's profile has, with a button or without (the shelf shows when there are any). */
  installed: number;
  /** The tab shows a Chrome Web Store page for an extension that isn't installed: offer "Add to Chord". */
  offer: { id: string } | null;
  /** Being installed right now, from "Add to Chord". */
  installing: string | null;
}

/** How an install went. */
export type InstallResult = { ok: true; name: string } | { ok: false; error: string; canceled?: true };

const extensionId = z.string().regex(/^[a-p]{32}$/);

/** A permission prompt in the popover. */
export interface PermissionPrompt {
  id: number;
  host: string;
  permissions: SitePermission[];
}

/** Adding an extension (#591): what it asks for, in the words of core's extension-access.ts, before anything of it runs. */
export interface ExtensionAddCard {
  id: number;
  name: string;
  icon: string | null;
  /** The chord it's added to, if that one alone has these sign-ins. */
  chord: string | null;
  lines: AccessLine[];
  /** Something in it is a lot: then *Cancel* is the highlighted button. */
  lot: boolean;
}

/** An extension's update that asks for more than you agreed to (#591): what's new in it, in the words of core's extension-access.ts. */
export interface ExtensionUpdateCard {
  id: number;
  name: string;
  icon: string | null;
  /** What it has and Chord doesn't know you agreed to (the record of it is lost, say): then the card asks about that too, in words of its own. */
  already: AccessLine[];
  lines: AccessLine[];
}

/** An extension you're using asks for more (#732): what, in its words of access. Its buttons do nothing until it's been on screen a moment. */
export interface ExtensionAskCard {
  id: number;
  name: string;
  icon: string | null;
  lines: AccessLine[];
  /** *Not now* is the highlighted button: it asks for a lot. */
  lot: boolean;
}

/** A link that opens another program (#712): the card that asks, or says there's none. Its address stays in main. */
export interface AppLinkPrompt {
  id: number;
  /** The program's own name, or null: nothing on this computer opens it. */
  program: string | null;
  /** The kind of link (`zoommtg`). */
  kind: string;
  /** The site that asks, with `http://` when it isn't secure; null for an address you entered. */
  site: string | null;
  /** The program's icon, as a data: address, once there is one. */
  icon: string | null;
  /**
   * The *Always* box's words (*Always open Zoom from zoom.us*), or `waiting` while the app's path may still allow it (the card keeps
   * its room, so the buttons don't move: #899, S3), or null for none.
   */
  always: string | null;
}

/**
 * A site (or a proxy) asking for a username and password in the browser's own
 * box: HTTP Basic, Digest or NTLM (ARCHITECTURE.md §9).
 */
export interface AuthPrompt {
  id: number;
  /** The scheme, host and port that asked, as Chromium's own box shows it: `http://router.local:8080`. */
  origin: string;
  /** What the site calls the area (its realm), the site's own words; empty when it gave none. */
  realm: string;
  /** A proxy between you and the web is asking, not the site. */
  proxy: boolean;
  /** The site isn't on HTTPS: what you type crosses the network unencrypted. */
  insecure: boolean;
  /** The last answer didn't work. */
  retry: boolean;
  /**
   * Sign-ins saved from this box for this origin and realm (S17 §10): their usernames only, best first. The box is
   * filled with the first; the passwords stay in main, which answers with the one you pick when you press Sign in.
   */
  accounts: string[];
  /** The vault is locked: the box offers *Unlock passwords*, which fills it. */
  locked: boolean;
  /** *Remember*: null when it isn't offered (a proxy, a private window, passwords off here); else whether it starts ticked. */
  remember: boolean | null;
  /** Whether the box opens filled with the first account; false for a frame of another site's page: the chooser, a click. */
  fill: boolean;
  /**
   * A frame of another page asked: that page's host (*Asked by router.test, inside evil.example.*), or null for a
   * page with no origin of its own, a `file:` one say (*…inside another page.*).
   */
  embedded: { host: string | null } | null;
}

/** Choosing which passkey signs you in, when the authenticator holds several for the site. */
export interface PasskeyPrompt {
  id: number;
  /** The site asking (its relying party ID, a domain). */
  site: string;
  /** The site's own names for each account. */
  accounts: { credentialId: string; name: string; displayName: string }[];
}

export interface FindState {
  text: string;
  matches: number;
  /** 1-based; 0 when nothing matches. */
  active: number;
  /** Changes each time ⌘F is pressed: the bar refocuses and selects its text. */
  focus: number;
}

/** What a page may capture (getDisplayMedia), for Chord's picker: one of Chord's tabs, a screen or a window. */
export interface ShareSource {
  /** `tab:<node id>` for a tab; the OS's id for a screen or window. */
  id: string;
  /** A tab's title, or the screen's or window's name. */
  name: string;
  kind: 'tab' | 'screen' | 'window';
  /** A screen's or window's picture, a small JPEG data URL; empty until it's taken (names come first), and for tabs. */
  thumbnail: string;
  /** A tab's site, and its icon (a data: URL, or null for the monogram). */
  host?: string;
  favicon?: string | null;
  /** The tab that's asking. */
  self?: boolean;
}

/** The picker's answer that hands screens and windows over to the system's own picker (`SharePrompt.systemPicker`). */
export const SYSTEM_SHARE_SOURCE = 'system';

/** A page asking to share your screen, a window or a tab: the picker card in the popover. */
export interface SharePrompt {
  id: number;
  host: string;
  /** Tabs, the asking one first, then screens and windows by name. */
  sources: ShareSource[];
  /** Screens' and windows' pictures are still on their way. */
  loading: boolean;
  /** The page asked for sound: a tab's comes with it if you like; a screen's is the computer's (`systemAudio`). */
  audio: boolean;
  /** The computer's sound can be shared with a screen or window (Windows only). */
  systemAudio: boolean;
  /**
   * Screens and windows are picked in the system's own picker, which Chord's
   * opens (`SYSTEM_SHARE_SOURCE`): macOS 15 and later, and Wayland's portal.
   * Chord lists only tabs itself then.
   */
  systemPicker: boolean;
}

/**
 * A tab playing media, or paused a moment ago, for the sidebar's Now playing
 * card (DESIGN.md §7.10). What it plays comes from the page's Media Session,
 * read where the page's scripts can't see (ARCHITECTURE.md §9).
 */
export interface NowPlaying {
  nodeId: string;
  /** The track, from the page's Media Session; empty when it gives none (the card shows the tab's title instead). */
  title: string;
  artist: string;
  album: string;
  /** The track's artwork as a small data: URL, or null (the card shows the site's icon). */
  artwork: string | null;
  /** Playing now; false while it waits, paused, for a little while before the card lets it go. */
  playing: boolean;
  /** Chord can pause and play it: its player is in the page itself, not an embedded frame. */
  pausable: boolean;
  /** A video is playing that can pop out into picture-in-picture. */
  video: boolean;
  /** Its video is in picture-in-picture now, put there by Chord or by the site itself. */
  pip: boolean;
  /** It plays in Chord Player, for this tab (ARCHITECTURE.md §9): the card goes back to the player, not the tab, and mutes the player. */
  player?: boolean;
  /** The player's own mute (a tab's is `TabNode.muted`). */
  muted?: boolean;
}

/**
 * What the frame of a tab that plays in Chord Player shows (DESIGN.md §7.14). Docked (Windows), the
 * player's page is glued over the frame, so the frame shows only what's left when it isn't there:
 * that it's starting, or a still picture of the page while something of Chord's covers it.
 */
export interface PlayerFrame {
  nodeId: string;
  /** It plays in the tab (Windows), not in a window of its own. */
  docked: boolean;
  /** Widevine isn't ready yet, so the page can't show. */
  starting: boolean;
  /** Docked: a JPEG data URL of the page, from the last time it hid for something of Chord's. */
  still: string | null;
}

/** What the Now playing card's buttons ask main to do (a tab's mute and Go to tab are commands; Chord Player's mute is `mute`/`unmute`). */
export const MediaAction = z.enum(['play', 'pause', 'pictureInPicture', 'mute', 'unmute']);
export type MediaAction = z.infer<typeof MediaAction>;

/** Everything the popover shows: cards stack top-right over the page. */
/** One row of a folder's hover preview. */
export interface PreviewRow {
  title: string;
  url: string;
  favicon: string | null;
}

/** A hover preview (DESIGN.md §7.6): what main sends the preview view to draw, in the hovered tab's chord colors. */
export type PreviewCard = {
  theme: ChordThemeSpec;
  interface: InterfaceSettings;
  /** Crossfade between cards (Settings → Motion → Animate the sidebar, and reduced motion). */
  animate: boolean;
} & (
  | {
      kind: 'tab';
      id: string;
      title: string;
      url: string;
      favicon: string | null;
      /** "Opened 2 h ago". */
      opened: string;
      /** The last picture of the page, as a data URL; null shows its icon on its tint. */
      thumbnail: string | null;
    }
  | {
      kind: 'folder';
      id: string;
      title: string;
      /** The first six tabs inside, nested folders flattened. */
      rows: PreviewRow[];
      /** "and 4 more". */
      more: number;
    }
);

/** The sidebar row the pointer rests on (shell coordinates), or null when it leaves. */
export const PreviewTarget = z
  .object({
    nodeId: id,
    top: z.number().min(-10_000).max(100_000),
    bottom: z.number().min(-10_000).max(100_000),
  })
  .nullable();
export type PreviewTarget = z.infer<typeof PreviewTarget>;

/**
 * Chord's own passwords (docs/decisions/S17-passwords.md): Settings → Passwords
 * as main sees it. Sign-ins come with usernames, never passwords; the list is
 * empty unless the vault is open.
 */
export interface PasswordsView {
  /** `none`: no passphrase yet (it's chosen with the first password). */
  state: 'none' | 'locked' | 'open';
  /** *Keep unlocked on this computer*. */
  kept: boolean;
  /** This computer can keep the key with the OS (not Linux without a keyring). */
  canKeep: boolean;
  count: number;
  logins: LoginSummary[];
  /** Sign-ins whose sealed copy didn't open: left as they are. */
  unreadable: number;
  /** *Sites Chord never saves for*. */
  nevers: string[];
  /** Deleted this session, newest first, for Undo. */
  deleted: { id: string; origin: string; username: string }[];
}

/** A step's answer: the view as it is now, or why not. `keyring`: the OS can't keep the key here. `passphrase`: a change of address needs it typed again (Show asks for it). */
export type PasswordStepResult =
  | { ok: true; view: PasswordsView }
  | { ok: false; problem: 'wrong' | 'invalid' | 'locked' | 'none' | 'exists' | 'missing' | 'keyring' | 'io' | 'passphrase' };

/** *Show* and *Copy*: `passphrase`, it must be typed again first (more than 5 minutes since it was). */
export type PasswordRevealResult = { ok: true; password?: string } | { ok: false; problem: 'passphrase' | 'wrong' | 'locked' | 'missing' | 'io' };

/**
 * Settings → Passwords → Import…: a CSV chosen and read, its sign-ins staged
 * in chord-data by `stageId` (main keeps the path), and what it would do.
 * `cancelled`: the dialog was closed; `busy`: another import is running.
 */
export type PasswordImportOpened = { ok: true; stageId: string; name: string; preview: PasswordImportSummary } | { ok: false; problem: 'cancelled' | 'busy' | 'unreadable' };

/** What an import did, with its id for Undo; or why not (`none`: choose the passphrase first, `passphrase` the step's). */
export type PasswordImportRun =
  | { ok: true; importId: string | null; result: PasswordImportResult }
  | { ok: false; problem: 'missing' | 'busy' | 'locked' | 'none' | 'invalid' | 'io' };

/**
 * How a password import is going, pushed to Settings (`passwords:importProgress`): `writing`, `done` of `total`
 * written; `undone` after its Undo, from the card or the window's toast.
 */
export interface PasswordImportProgress {
  stageId: string;
  importId: string | null;
  phase: 'writing' | 'undone';
  done: number;
  total: number;
  undone?: PasswordImportUndone;
}

/**
 * An import's Undo: what it took back, or why not. `failed`: part of it couldn't be taken back (a full disk), and the
 * rest is still the import's, so Undo can be pressed again; `busy`: one is running; `missing`: nothing to undo.
 */
export type PasswordUndoResult = { ok: true; undone: PasswordImportUndone } | { ok: false; problem: 'missing' | 'busy' | 'failed' };

/** *Export passwords…*: saved (`name`, how many), or why not. `passphrase`: it must be typed again first, as for *Show*. */
export type PasswordExportResult =
  | { ok: true; exportId: string; name: string; count: number }
  | { ok: false; problem: 'passphrase' | 'wrong' | 'locked' | 'none' | 'empty' | 'cancelled' | 'busy' | 'io' };

/** The unlock card. `problem`: the last passphrase typed wasn't it. */
export interface PasswordUnlockPrompt {
  id: number;
  keep: boolean;
  canKeep: boolean;
  problem: 'wrong' | null;
  busy: boolean;
}

/**
 * The menu under a sign-in field (S17 §9): the page's saved accounts by username, and their
 * host where it isn't the page's. Never a password. Main moves the highlight (the page keeps
 * the keyboard: ↓ ↑ Enter go through main) and places the view under the field.
 */
export interface PasswordMenu {
  id: number;
  /** The page's host. */
  host: string;
  /**
   * `locked`: one row, *Unlock passwords*. `generate`: a new password's field (S17 §6, §9; the owner's design 3A):
   * *Use a strong password* first, with `generated`, then the accounts and *Other passwords…* as `accounts` has them;
   * choosing it saves it (asking to unlock, or for the first passphrase, first) and fills.
   */
  state: 'accounts' | 'locked' | 'generate';
  /**
   * On a new password's field: the password, shown in mono, and ↻ for another (`passwords:menuRegenerate`, or
   * `PASSWORD_REGENERATE_KEYS`). `again`: the one this tab saved for the site a moment ago (a second step's
   * confirmation, the page reloaded), offered again rather than a new one. `vault`: what choosing it asks first.
   * `rule`: the site's rules that shaped it, in plain words (`Letters and digits, 12–16, as this site asks`), or null.
   * `strong`: false when the site's rules hold it under 8 characters or about 40 bits: the row is then *Use a password
   * this site allows*, and `rule` says why (`Only 4 digits, as this site asks`).
   */
  generated?: { password: string; again: boolean; vault: 'open' | 'locked' | 'none'; rule: string | null; strong: boolean };
  /** `madeAt`: a generated password no sign-in has confirmed yet (*Not confirmed · made today*), and when it was made. */
  accounts: { username: string; host: string | null; madeAt?: number }[];
  /**
   * The highlighted row: an account's index, `accounts.length` for *Other passwords…*, 0 when locked. With `generated`,
   * every row is one lower: 0 is *Use a strong password*.
   */
  index: number;
  /** An `http:` page (S17 §5): the menu says it isn't secure. */
  insecure: boolean;
}

/**
 * The save and update cards (S17 §9), after a sign-in that worked: the username, never the
 * password, which the card shows only when you ask (`passwords:saveCardReveal`).
 */
export interface PasswordSaveCard {
  id: number;
  /**
   * `update`: the site has this username saved with another password (or a change form's account Chord matched).
   * `change`: a change-password form whose account Chord can't tell (none or several saved ones have its current
   * password, S17 §6): the card asks which, from `accounts`, with the sign-in box's chooser; **Update** sends the one
   * chosen (`account`), *Save as new* (`new`) keeps it as another. `saved`: a sign-up with Chord's own password, saved
   * already and confirmed now: *Your new password … is saved*, **Done**, *Delete it* (`delete`). `refused`: that saved
   * card after a late error took the sign-in back (S17 §6, phase 3A-2): *… didn't take your new password.*, kept *Not
   * confirmed*, **Done**, *Delete it*.
   */
  kind: 'new' | 'update' | 'change' | 'saved' | 'refused';
  /** A sign-up's (`new`): *Save the password for your new account on …?* */
  signUp?: boolean;
  /** `change`: the site's saved usernames to choose from, best first. */
  accounts?: string[];
  /**
   * A generated password with no vault yet (S17 §6): Save chooses the passphrase, saves it, and only then fills it.
   * Its username is empty: the form's submit gives it one.
   */
  generated?: boolean;
  host: string;
  username: string;
  /** The first password: the card chooses the passphrase too. */
  setup: boolean;
  busy: boolean;
  problem: 'io' | null;
  /**
   * Save or Update was pressed while a late error could still take the sign-in back (S17 §6, phase 3A-2): *Saving…*
   * (*Updating…*), the fields read-only, until the window closes. × cancels it.
   */
  waiting?: boolean;
  /**
   * A new sign-in on a site that takes a one-time code after the password (Apple's list, S17 §6 phase 3D; the owner's
   * design 1A): `trimmed`, the card will save the password without its last 6 digits; `kept`, as typed. The card's
   * `code` action switches between them, and the eye shows the one Save will save.
   */
  code?: 'trimmed' | 'kept';
}

/** The longest text a page's `prompt` can get back: what Chromium lets a page send the other way, and some. */
export const DIALOG_TEXT_MAX = 100_000;

/** The pages that would be left, with changes that may not be saved (#144). */
export interface LeavingPages {
  /** How many. */
  pages: number;
  /** The first of where they are, each once: a site's host (with its port), or an extension's name, which may read like one. */
  names: ({ site: string } | { extension: string })[];
  /** Further places, those with no name counted as one. */
  more: number;
}

/**
 * What the card over a page asks: its `alert`, `confirm` or `prompt` (#240), or Chord's own question, whether to leave it
 * (#144: the rest is empty then).
 */
export interface PageDialog {
  id: number;
  kind: 'alert' | 'confirm' | 'prompt' | 'leave';
  leave?: LeavingPages;
  /**
   * Who asks, as main sees the frame it came from, never as the page says: a site's host (with its port), an
   * extension's name, the page itself when it has no site (a file), or a part of the page with none (a sandboxed frame).
   */
  who: { site: string } | { extension: string } | 'page' | 'part';
  /** The page's own words, cut to a length that can be read. */
  message: string;
  /** `prompt`: the answer the page suggests. */
  text: string;
  /** The page asked before since it loaded: the card offers to stop it. */
  again: boolean;
}

/** The card over a page (its own view, on that page's alone). */
export interface PageDialogState {
  theme: ChordThemeSpec | null;
  interface: InterfaceSettings;
  /** The OS asks for less motion, and Settings → Motion follows it. */
  reducedMotion: boolean;
  /** Null once it's answered: the view goes. */
  dialog: PageDialog | null;
  /** A link that opens an app, asked about in a mini window (#904): the same card as the popover's, in this view. */
  appLink?: AppLinkPrompt | null;
  /** Its time on screen, by its number: OK waits its moment from each. 0 while it's off (its tab is behind). */
  shown: number;
}

/**
 * Whether a page's card (#240) lies over a view of Chord's cards, even in part: `yours` the card of the page you're on,
 * `beside` only another pane's.
 */
export type PopoverCover = 'yours' | 'beside' | null;

export interface SitePermissionsCard {
  origin: string;
  host: string;
  decisions: Partial<Record<SitePermission, PermissionDecision>>;
  private: boolean;
}

export interface PopoverState {
  /** Goes up as the cards are moved or come out from under something: they take no clicks for a moment, as when one comes or goes (#765). */
  moves: number;
  /** Under a page's card they take no click; under yours no key but Esc, and find's own beside another's (#797). */
  covered: PopoverCover;
  theme: ChordThemeSpec | null;
  interface: InterfaceSettings;
  find: FindState | null;
  permission: PermissionPrompt | null;
  appLink: AppLinkPrompt | null;
  extensionAdd: ExtensionAddCard | null;
  extensionUpdate: ExtensionUpdateCard | null;
  extensionAsk: ExtensionAskCard | null;
  share: SharePrompt | null;
  auth: AuthPrompt | null;
  passkey: PasskeyPrompt | null;
  /** Unlock passwords: the passphrase card at the top of the tab (S17 §7), when something needs the vault open. */
  passwordsUnlock: PasswordUnlockPrompt | null;
  /** The menu under a sign-in field: while it's open the popover shows it alone, placed under the field. */
  passwordMenu: PasswordMenu | null;
  /** Save or update a password, for the tab on screen. */
  passwordSave: PasswordSaveCard | null;
  /** The one-time offer to turn Safe Browsing on, with its notice (profiles from before it existed). */
  safeBrowsingOffer: boolean;
  /** The page is on a service that needs Widevine, which Chord doesn't include yet (D4). */
  drm: DrmNotice | null;
  /** The Effects card for the site on screen (DESIGN.md §7.15); `opened` changes each time it opens, and it takes the keyboard. */
  effects: { host: string; opened: number } | null;
  /** Per-site permissions card opened from the address bar's site permissions button. */
  sitePermissions: SitePermissionsCard | null;
  /** An outside agent asks to use Chord (S18 M1d): centered at the top of the page, never taking the keyboard. */
  agentCard: AgentConnectCard | AgentSiteCard | AgentStepCard | null;
}

/** The connect card (S18 M1d; mocks/agents-s18-m1.html §1). */
export interface AgentConnectCard {
  kind?: 'connect';
  id: string;
  /** The name the agent gives (a hint, never proof). */
  name: string;
  /** The folder its client runs in: an absolute path with nothing hidden in it, shortened in the middle; null if it isn't one. */
  folder: string | null;
  /** The program that started it (claude.exe), once Chord has looked; null until then, or if it can't tell. */
  startedBy: string | null;
  /**
   * Chord looked and can't tell which program started it (S18 M2a): the card says so, and Always allow isn't offered,
   * since an allowance is kept by its program and there's none to keep it by.
   */
  noProgram?: boolean;
}

/** The site card (S18 M2c; mocks/agents-s18-m2.html §1): an outside agent's first action on a site. */
export interface AgentSiteCard {
  kind: 'site';
  id: string;
  /** The name the agent gives. */
  name: string;
  /** The site (a registrable domain, or an address with its port). */
  site: string;
  /** What it wants to do first, in Chord's words: `click “Start a return”`. */
  action: string;
  /** *Always on this site* is offered: only to an agent you always allow. */
  always: boolean;
}

/**
 * The risky-step card (S18 M2d; mocks/agents-s18-m2.html §3): every time an agent is about to submit, pay, send,
 * delete, sign out or make an account. Never the agent's words: the title says what will happen, the note what Chord
 * sees it about to do, and the fields what goes with it, by label only.
 */
export interface AgentStepCard {
  kind: 'step';
  id: string;
  /** The name the agent gives. */
  name: string;
  /** *Place the order on shop.example?* (core's stepTitle). */
  title: string;
  /** What it's about to do, in Chord's words: `click “Place order”`. */
  action: string;
  /** What goes with it: up to 6 fields' labels, then how many more. */
  fields: string[];
  more: number;
  /** What the element shows, when its name says otherwise (both are on the card). */
  shows?: string;
  /** What type will put in (and send), cut: the user is allowing that text. */
  typed?: string;
  /** For a title that names the button (core's stepHint, #360): what its words suggest, after the card's other lines. */
  hint?: string;
  /**
   * An action that's sending data (the owner's default, 2026-11-23): the sites it goes to (the page's own first), and
   * whether any is another site. The action's done; `action` is what it did: `Clicked “Mark as read”`.
   */
  sends?: { sites: string[]; other: boolean };
  /** Sent between actions: the tab's, not an action's (*Codex’s tab wants to send data to its site.*). */
  idle?: boolean;
  /** *Allow until done* offered (a send card's: never a risky step's): its answer is `always`. */
  untilDone?: boolean;
  /** Where the page itself is going, when that's the step (a script sending it to an address that deletes). */
  going?: string;
  /** Where a form or link goes, when that's another site than the page's. */
  to?: string;
  /** Allow in the danger color (paying, deleting). */
  danger: boolean;
}

/** Settings → Agents (S18 M1d; mocks/agents-s18-m1.html §4). */
export interface AgentsView {
  /** The lines to paste into a terminal, from this Chord's own executable. */
  setup: { claude: string; codex: string };
  /** Connected agents you stopped, each to let continue. */
  stopped: { id: string; name: string; tabs: number }[];
  /** Agents let in for good, each with the sites it may act on without asking (M2c). */
  allowed: { name: string; parent: string; signIns: string; connected: boolean; tabs: number; lastUsedAt: number; sites: string[] }[];
  /** This build lets agents act on pages (M2, agentActions): Settings shows the sites. */
  acting?: boolean;
}

/** Settings → Agents' *Add to Antigravity*: add Chord to its MCP config, or Undo that. */
type AntigravityRequest = { do: 'add' } | { do: 'undo'; token: string };
/**
 * `invalid`: its config can't be read as JSONC, or isn't an object (left as it was); `link`: it's a symbolic link (never
 * written through); `unwritable`: it couldn't be read or written; `changed`: Chord's entry isn't the one it wrote any
 * more (Undo leaves it); `gone`: nothing to undo.
 */
export type AntigravityAnswer = { ok: true; token: string | null } | { ok: false; why: 'invalid' | 'link' | 'unwritable' | 'changed' | 'gone' };

type AgentsRequest = { do: 'view' } | { do: 'remove'; name: string; parent: string } | { do: 'removeSite'; name: string; parent: string; site: string } | { do: 'continue'; id: string };

const OTHER_BROWSERS = ['chrome', 'edge', 'firefox', 'safari', 'brave'] as const;
export type OtherBrowserId = (typeof OTHER_BROWSERS)[number];

/** The DRM notice: the service, Chord Player when it's offered, and up to two other browsers on this computer to open its page in. */
export interface DrmNotice {
  service: string;
  browsers: { id: OtherBrowserId; name: string }[];
  /** Chord Player (ARCHITECTURE.md §9): null in Google-free mode, private windows, and where it can't run or no signed release is found. */
  player: PlayerOffer | null;
  /** Linux: some services refuse it or play it at lower quality (S14 §1). */
  linux: boolean;
  /** Windows: Chord Player plays it in the tab itself, not in a window of its own (ARCHITECTURE.md §9). */
  inTab?: boolean;
}

/**
 * What the DRM notice offers of Chord Player (DESIGN.md §7.1, the notice's states): installing it
 * (its download's size; `update` when the installed one is too old for this Chord), its progress,
 * opening the page in it, or why installing failed (with Try again).
 */
export type PlayerOffer =
  | { state: 'install'; size: number; update: boolean }
  | { state: 'installing'; phase: 'downloading' | 'checking' | 'unpacking'; percent: number }
  | { state: 'ready' }
  | { state: 'opening' }
  | { state: 'failed'; why: PlayerFailure };

/** Why installing or starting Chord Player failed. */
export type PlayerFailure = 'download' | 'verify' | 'unpack' | 'start' | 'widevine';

/** What Settings offers of installing Chord Player: Install, its progress, or why it failed (download, verify, unpack). */
export type PlayerInstallOffer = Extract<PlayerOffer, { state: 'install' | 'installing' | 'failed' }>;

/** Chord Player for Settings (General → Chord Player). */
export interface PlayerStatus {
  /** This computer can have it: a supported OS and architecture, not a Flatpak, and a build that can check its signature. */
  available: boolean;
  googleFree: boolean;
  installed: { version: string; ecs: string; vmp: 'production' | 'development' | 'none' } | null;
  /** A newer version downloaded, waiting to start the next time the player opens. */
  pending: string | null;
  running: boolean;
  /** While it isn't installed: Install, its progress, or why it failed. Null in Google-free mode, where it can't run, while Chord finds out, and when no release was found. */
  install: PlayerInstallOffer | null;
  /** Windows: it plays in the tab, not in a window of its own. */
  inTab?: boolean;
}

/**
 * Safe Browsing on this computer (ARCHITECTURE.md §14.5), for Settings and
 * first run. `available`: this build has Google's API key (or, in
 * development, a test server); without it Chord never turns it on.
 */
export interface SafeBrowsingStatus {
  available: boolean;
  /** On, and not stopped by Google-free mode. */
  active: boolean;
  /** When the lists last updated, or null before the first time. */
  updatedAt: number | null;
  /** The last update failed; Chord tries again later. */
  failing: boolean;
  /** Hash prefixes in the lists on this computer. */
  entries: number;
}

/**
 * Settings → Privacy → Proxy: the proxies that can't be set (#325). Their pages wait, never going direct, and Chord
 * tries again. One entry per proxy: the one for every chord (`own` false, the chords using it), or a chord's own.
 */
export interface ProxyStatus {
  failing: {
    /**
     * What Try again tries: a chord's own proxy's profile; or null for the proxy for every chord, which tries every
     * session failing (the default profile's, other chords' sign-ins that use it, private windows', Chord's own).
     */
    owner: string | null;
    /** A chord's own proxy (named by its chord), or the one for every chord. */
    own: boolean;
    /** The chords whose pages wait for it, in switcher order. */
    chordIds: string[];
    /** Chromium's words for why (`net::ERR_…`). */
    reason: string;
  }[];
}

/**
 * A chord whose pages wait for a proxy that can't be set (#331): its header's proxy icon turns into a warning button.
 * `own`: its own proxy, else the one for every chord (which its button opens, as the toast's Settings does).
 */
export interface ProxyFailingChord {
  chordId: string;
  own: boolean;
}

/** Ad and tracker blocking's lists on this computer (ARCHITECTURE.md §9), for Settings → Privacy. */
export interface AdBlockingStatus {
  /** On (Settings' switch). */
  active: boolean;
  /** Each list's version (its `! Version:` line) and when Chord last got it or confirmed it was current. */
  lists: { id: string; name: string; version: string | null; checkedAt: number | null }[];
  /** The last refresh failed; Chord tries again later and keeps blocking with the lists it has. */
  failing: boolean;
  /**
   * Chords' profiles whose blocking isn't on though the switch is (#284): adding it failed, or it wasn't on by the time
   * their pages stopped waiting, so their pages load without it. Each failed, or being tried again (`adBlocking:retry`).
   */
  notOn: { profileId: string; state: 'failed' | 'retrying' }[];
}

/** The permissions a site can be asked for, in Settings' order. */
const SITE_PERMISSIONS = ['camera', 'microphone', 'location', 'notifications', 'clipboard-read', 'window-management'] as const satisfies readonly SitePermission[];
const _permissionsMatch = (p: SitePermission): (typeof SITE_PERMISSIONS)[number] => p;
void _permissionsMatch;
const siteOrigin = z.string().max(300).regex(/^https?:[/][/][^/]+$/);

/** History pages, archived tabs and learned picks for a command bar query (chord-data's SearchResult). */
export interface HistorySearch {
  history: { url: string; title: string; visitCount: number; typedCount: number; lastVisitAt: number; frecency: number }[];
  choices: Choice[];
  archive: ArchivedTab[];
}

/**
 * A tab's article for its reader view (ARCHITECTURE.md §9), already cleaned
 * by core's `sanitizeArticle`, as JSON text of a `ReaderArticleView`: main
 * passes it along without walking it. An image's `src` is a number: the
 * reader loads `imageBase` + that number, which main fetches through the
 * tab's own session (its cookies), and nothing else.
 */
export interface ReaderPage {
  article: string;
  /** `chord://reader/image/<this reader's key>/`. */
  imageBase: string;
}

/** What a reader view's `article` holds. */
export type ReaderArticleView = Omit<ReaderArticle, 'images'>;

/** How a reader view looks: its tab's chord colors, Settings' interface and reader choices, and its keys. */
export interface ReaderLook {
  theme: ChordThemeSpec | null;
  interface: InterfaceSettings;
  reader: ReaderSettings;
  /** The OS asks for reduced motion and Settings → Motion follows it. */
  reducedMotion: boolean;
  /** The keycap for showing and hiding reader view ("F9", "⌥⌘R"), as you set it; empty when it has none. */
  toggleKeys: string;
}

/** A change to the reader's controls, from the reader itself. */
const ReaderSettingsPatch = z
  .strictObject({
    size: z.number().int().min(0).max(READER_SIZES - 1),
    width: z.enum(READER_WIDTHS),
    theme: z.enum(READER_THEMES),
    font: z.enum(READER_FONTS),
  })
  .partial();

/**
 * Settings a Chord file brings (S15 §5), checked in main against the same
 * schema Settings' own changes pass: only the ones that travel (never the
 * interface's size or update checks, which are this computer's), with the
 * three no Settings row sets alone: Safe Browsing's notice answered, reader
 * view's look, and the whole *Never read* list. That one at any length: two
 * computers' lists make a longer one, and one refused is sites read again.
 */
export const ImportedSettings = SettingsPatch.omit({ uiScale: true, checkForUpdates: true }).extend({
  safeBrowsingAsked: z.boolean().optional(),
  reader: ReaderSettingsPatch.optional(),
  assistant: SettingsPatch.shape.assistant
    .unwrap()
    .extend({ neverSites: z.array(z.string().max(NEVER_ENTRY_MAX)).optional() })
    .optional(),
});

/** The archive page's entries, newest first (chord-data's ArchivePage). */
export interface ArchiveList {
  items: ArchivedTab[];
  more: boolean;
}

/** What the archive page needs besides its entries: its chord's look, and every chord's name. */
export interface ArchiveSnapshot {
  theme: ChordThemeSpec | null;
  interface: InterfaceSettings;
  chords: Pick<Chord, 'id' | 'name' | 'icon'>[];
}

/** A short-lived note in the sidebar, usually with Undo (DESIGN.md §7.5). */
/** A trackpad scroll gesture starting, ending, or ending in a fling (momentum follows). */
export type GesturePhase = 'begin' | 'end' | 'fling';

/** What a toast's button does: a command in the shell's store (Undo), "Restart to update", or a screenshot's Save or Ask about it. */
export type ToastAction =
  | { label: string; command: RendererCommand }
  | { label: string; update: 'restart' }
  | { label: string; screenshot: { id: string; do: 'save' | 'assistant' } }
  /** Undo a password *Remember* just changed: the one before it back (main allows it once, for that window's toast). */
  | { label: string; passwordRevert: string }
  /**
   * A proxy that isn't working's *Settings* (#325): Settings → Privacy → Proxy at the proxy that's failing, a chord's own
   * (its id) or the one for every chord (null), whatever chord is active when it's clicked (Neon's N-SF4 on #331).
   */
  | { label: string; proxySettings: string | null }
  /** A link's *Stop always*, or its Undo (#899): main knows what, by its token, once. */
  | { label: string; appLink: string }
  /** A held update's *Review* (#591): opens its card. */
  | { label: string; extensionUpdate: { profileId: string; id: string } }
  /** *Reload* on "{Name} works on {site} after a reload" (#732): main knows the tab, by its token, once. */
  | { label: string; extensionReload: string };

export interface Toast {
  id: string;
  message: string;
  /** Most run a command in the shell's store (Undo); "Restart to update" asks main to install. */
  action?: ToastAction;
  /** A second button, before the first (a screenshot's Ask about it beside its Save). */
  secondary?: ToastAction;
  /** A second line with its own action, about the same thing ("Always open linear.app here?" under "Moved to Work"). */
  also?: { message: string; action: { label: string; command: RendererCommand } };
  /** Shown even in presenting mode, which hides Chord's other toasts: it's about the share itself, or answers what you just did (a screenshot). */
  whilePresenting?: boolean;
  /** No clock: it stays until it's answered or closed, with a ✕ of its own (#893: a downloaded update's *Restart to update*). */
  stays?: boolean;
}

/** A downloaded update, ready to restart into (#893): what the sidebar's button says. */
export interface UpdateReady {
  /** *Chord 0.19.1*. */
  name: string;
}

/** Taking a screenshot (DESIGN.md §7.12): where the page is, in UI units (the overlay's CSS pixels). */
export interface CaptureStart {
  pane: Rect;
  /** Picking elements to hide (Effects, DESIGN.md §7.15) rather than a screenshot; the site they're hidden on. */
  hide?: { host: string };
}

/** The element under the pointer: where it shows (UI units, cut to the pane), what it is, and its size in the page. */
export interface CaptureHit {
  rect: Rect;
  label: string;
  width: number;
  height: number;
}

/** What to take: the picked element, a dragged area (UI units), what's on screen, or the whole page. */
export const ScreenshotChoice = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('element') }),
  z.strictObject({ kind: z.literal('area'), rect: z.strictObject({ x: z.number(), y: z.number(), width: z.number().positive().max(100_000), height: z.number().positive().max(100_000) }) }),
  z.strictObject({ kind: z.literal('visible') }),
  z.strictObject({ kind: z.literal('page') }),
]);
export type ScreenshotChoice = z.infer<typeof ScreenshotChoice>;

/** One of the recent screenshots, with its thumbnail as a data URL (JPEG). */
export interface ScreenshotItem extends ScreenshotEntry {
  thumb: string | null;
  /** The assistant may be asked about it here (it's set up, and may read the page it's of). */
  assistant: boolean;
}

export interface ChordEdit {
  chordId: string;
  field: 'name' | 'icon';
}

export interface AboutInfo {
  version: string;
  electron: string;
  chromium: string;
  node: string;
  platform: Platform;
  arch: string;
}

export const Rect = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() });
export type Rect = z.infer<typeof Rect>;

const OverlayOpen = z.object({
  /**
   * `new`: centered command bar for a new tab. `edit`: anchored on the address,
   * editing the current tab. `downloads`: the downloads panel, anchored on the
   * button that opened it (`anchor`).
   */
  mode: z.enum(['new', 'edit', 'downloads', 'extensions', 'split']),
  anchor: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }).optional(),
});
type OverlayOpen = z.infer<typeof OverlayOpen>;

/** What main tells the overlay when it opens. */
export interface OverlayOpenEvent {
  /**
   * `peek`: Peek's chrome around a link from a pinned tab (main opens it; the shell can't).
   * `split`: the command bar for "Split with…": what you pick opens beside the current tab.
   */
  mode: 'new' | 'edit' | 'downloads' | 'extensions' | 'split' | 'peek' | 'capture';
  /** Where the address sits, for the anchored placement (window coordinates). */
  anchor: Rect | null;
  /** The current tab's address, prefilled in edit mode. */
  url: string;
  /** Which opening this is: a close for an earlier one is ignored (it can arrive after a newer open). */
  seq: number;
  /** Peek's page and card, in peek mode. */
  peek?: PeekState;
  /** Taking a screenshot: the page's pane, in capture mode. */
  capture?: CaptureStart;
  /**
   * When main got the request to open (the shortcut, or the shell's button), in
   * epoch ms (`performance.timeOrigin + performance.now()`). The command bar
   * measures its open budget from here (ARCHITECTURE.md §1).
   */
  requestedAt: number;
}

export interface StateSnapshot {
  windowId: string;
  state: State;
}

export interface StatePatchEvent {
  version: number;
  /** Immer patches; applied with `applyPatches`. */
  patches: unknown[];
}

/* ---------- Assistant (ARCHITECTURE.md §11) ---------- */

const AssistantProviderSchema = z.enum(ASSISTANT_PROVIDERS);

/** What the panel asks main to do. Everything is checked again in main (scope, private, never-sites). */
export const AssistantAction = z.discriminatedUnion('do', [
  z.object({ do: z.literal('toggle'), open: z.boolean().optional() }),
  /** Settings → Assistant, from the panel (what it can read). */
  z.object({ do: z.literal('settings') }),
  z.object({ do: z.literal('dismissFirstUse') }),
  z.object({ do: z.literal('setup'), provider: AssistantProviderSchema }),
  /** The assistant off (or back on) in the window's current chord. */
  z.object({ do: z.literal('chordOff'), off: z.boolean() }),
  z.object({ do: z.literal('signIn'), provider: AssistantProviderSchema }),
  z.object({ do: z.literal('refresh') }),
  // `threadId`: the chat it was written in. One that isn't shown any more never gets it, nor does the one that is.
  /** `threadId`: the chat it was written in (the view's `chat`), whichever is shown by the time it comes. */
  z.object({ do: z.literal('send'), text: z.string().min(1).max(50_000), threadId: z.string().max(100).nullable().optional(), late: z.number().int().min(0).optional() }),
  z.object({ do: z.literal('stop') }),
  z.object({ do: z.literal('retry') }),
  z.object({ do: z.literal('unqueue'), index: z.number().int().min(0).max(100) }),
  /** Send, with nothing typed, while messages wait after a reply that failed (#786): the first of them goes. */
  z.object({ do: z.literal('sendWaiting'), threadId: z.string().max(100) }),
  z.object({ do: z.literal('approve'), messageId: id, decision: z.enum(['once', 'thread', 'always', 'denied']) }),
  // An acting card's Show me (S18 M2e): the element outlined in its page, the card still up.
  z.object({ do: z.literal('showStep'), messageId: id }),
  z.object({ do: z.literal('new') }),
  z.object({ do: z.literal('open'), threadId: id }),
  z.object({ do: z.literal('continue') }),
  z.object({ do: z.literal('delete'), threadId: id }),
  z.object({ do: z.literal('rename'), threadId: id, title: z.string().min(1).max(80) }),
  z.object({ do: z.literal('scope'), scope: assistantScope }),
  z.object({ do: z.literal('model'), provider: AssistantProviderSchema, model: z.string().max(ASSISTANT_MODEL_MAX).nullable() }),
  z.object({ do: z.literal('attach'), nodeId: id }),
  z.object({ do: z.literal('detach'), nodeId: id }),
  z.object({ do: z.literal('unattachImage'), id: z.string().regex(/^[0-9a-f]{24}$/) }),
  /** Edit and send again: that message's images go back in the composer. */
  z.object({ do: z.literal('reuseImages'), messageId: id }),
  /** `late`: the last of the view's `late` that's in it. */
  z.object({
    do: z.literal('draft'),
    text: z.string().max(ASSISTANT_DRAFT_MAX),
    threadId: z.string().max(100).nullable().optional(),
    late: z.number().int().min(0).optional(),
  }),
  z.object({ do: z.literal('citation'), messageId: id, n: z.number().int().min(1).max(500) }),
  /** An image in the chat: copy it, or save it to Downloads. */
  z.object({ do: z.literal('image'), id: z.string().regex(/^[0-9a-f]{24}$/), what: z.enum(['copy', 'save']) }),
  /** Claude said it can't make the image asked for: go on with Codex, asking it again. */
  z.object({ do: z.literal('makeWithCodex') }),
  /** A tab a reply mentions: switch to it, or open its page if it's gone. */
  z.object({ do: z.literal('showTab'), ref: z.string().regex(/^t[0-9]{1,4}$/) }),
  /**
   * A fill card's Fill (D16): the fields you kept, with your values. Main checks each against
   * what it read, the tab against the one on screen, and the page against the one read.
   */
  z.object({
    do: z.literal('fill'),
    messageId: id,
    fields: z
      .array(z.strictObject({ id: z.string().regex(/^f[0-9]{1,6}$/), value: z.union([z.string().max(ASSISTANT_FORM_AREA_MAX), z.boolean()]) }))
      .max(ASSISTANT_FORM_MAX_FIELDS),
  }),
  /** A fill card's Not now. */
  z.object({ do: z.literal('dismissFill'), messageId: id }),
  z.object({ do: z.literal('export') }),
]);
export type AssistantAction = z.infer<typeof AssistantAction>;

export interface AssistantProviderInfo {
  provider: AssistantProvider;
  installed: boolean;
  path: string | null;
  version: string | null;
  signedIn: boolean | null;
  billing: 'subscription' | 'api-key' | 'other' | null;
  tooOld: boolean;
  /** Installed only inside WSL: the distro it runs in ("Claude Code in WSL (Ubuntu)"). */
  wsl: string | null;
  /** Claude Code and Codex: not looked for yet, so nothing is said of it or offered (#881). */
  looking?: boolean;
  /** Ollama: the models on this computer, or null when it isn't running. Nothing else has them. */
  models?: AssistantLocalModel[] | null;
}

/** A model Ollama has on this computer: its name, and its size on disk in bytes. */
export interface AssistantLocalModel {
  name: string;
  bytes: number;
}

/** What one window's assistant panel shows (pushed as `assistant:state`). */
export interface AssistantView {
  /** The assistant is on (Settings) and this isn't a private window. */
  enabled: boolean;
  open: boolean;
  provider: AssistantProvider | null;
  providers: AssistantProviderInfo[];
  chordOff: boolean;
  /** Settings → Assistant's "Nothing": no tabs, pages or images, and no scope to choose per chat. */
  readsNothing: boolean;
  /** The transparency card hasn't been dismissed yet: one for the apps, and one for a model on this computer. */
  firstUse: boolean;
  /** Models on this computer are on (Settings → Assistant): the model menu has them. */
  localModels: boolean;
  /** `newer`: with an app this Chord doesn't know, so it's only shown (AssistantThread). */
  thread: { id: string | null; title: string; scope: AssistantScope; provider: AssistantProvider; model: string | null; newer: boolean } | null;
  /** The chat the message box writes in, for `send` and `draft`: its id, or for a new one a name of its chord's own. Empty where there's none. */
  chat: string;
  /** What `chat` was before its first message, if it has just been given its id: the box goes on as it is. */
  was: string | null;
  continueFrom: { id: string; title: string } | null;
  /** Over a new chat: why it's a new one (a cloud app picked in a chat that stayed on this computer). */
  note: string | null;
  threads: { id: string; title: string; lastUsedAt: number }[];
  messages: AssistantMessage[];
  busy: boolean;
  startedAt: number | null;
  /** A model on this computer is being loaded for the reply under way, before it can start: which, and its size if known. */
  loading: { model: string; bytes: number | null } | null;
  queue: string[];
  attachments: { nodeId: string; title: string; url: string; current: boolean }[];
  attachable: { nodeId: string; title: string; url: string }[];
  readTabIds: string[];
  error: { kind: string; message: string } | null;
  draft: string;
  /** Words main has put at that text's end itself: what you dictated before you left the chat, written down after. Each once, by its number. */
  late: (LateWords & { n: number })[];
  /** How full the chat's context is, when the provider's CLI reports it (null hides the meter). */
  context: AssistantContextUsage | null;
  /** Images waiting in the composer, to go with the next message (a pasted image, a screenshot). */
  pendingImages: { id: string }[];
  /**
   * Thumbnails (JPEG data URLs) of images in the chat or the composer, by id: each sent to a window
   * once (all of them when it asks for the whole view), so a streaming reply doesn't resend them.
   */
  imageThumbs: Record<string, string>;
  /** Codex can make images (allowed, installed, signed in): Claude's "can't" offers it. */
  codexImages: boolean;
  /** The chat's tabs by handle ("t1"), so a reply that mentions one shows its name. */
  tabNames: Record<string, AssistantTabName>;
  /** Providers Setup is still looking for inside WSL (Windows). */
  lookingInWsl: AssistantProvider[];
  /** The message box has a microphone: this build has dictation, and it's on. */
  dictation: boolean;
  /** It clicks and types when asked (S18 M2e: a build with it, Settings' switch on, not *Nothing*): the first-use note says so. */
  acting: boolean;
}

/* ---------- Import from other browsers (ARCHITECTURE.md §9) ---------- */

/** A browser profile Chord found. Main keeps where it is; a renderer only names it back by `key`. */
export interface ImportSource {
  key: string;
  browser: ImportBrowser;
  /** "Chrome", or "Chrome · Work" when the browser has several profiles; Flatpak and Snap copies say so. */
  label: string;
  /** Safari without Full Disk Access: Chord says how to grant it. */
  denied: boolean;
}

/**
 * Why a profile couldn't be read: macOS' Full Disk Access (`denied`), a file
 * the browser holds (`locked`), a damaged or unknown file (`unreadable`),
 * nothing there (`missing`), or another import still running (`busy`).
 */
export type ImportProblem = 'denied' | 'locked' | 'unreadable' | 'missing' | 'busy';

/** What a profile holds, counted before anything is imported, with each group's mapping to start from. */
export interface ImportSummary extends ImportOverview {
  key: string;
}

export type ImportPreviewResult = { ok: true; summary: ImportSummary } | { ok: false; problem: ImportProblem };
export type ImportRunResult = { ok: true; importId: string } | { ok: false; problem: ImportProblem };

/** What an import brought. */
export interface ImportCounts {
  bookmarks: number;
  folders: number;
  chords: number;
  favorites: number;
  tabs: number;
  /** History pages written. */
  pages: number;
}

/** How an import is going, pushed to whoever started it (`import:progress`). */
export interface ImportProgress {
  importId: string;
  /**
   * `bookmarks` while folders and tabs land, `history` while pages are
   * written (`done` of `total`), then `done`; `failed` keeps what had landed;
   * `undone` after Undo.
   */
  phase: 'bookmarks' | 'history' | 'done' | 'failed' | 'undone';
  done: number;
  total: number;
  counts: ImportCounts;
  problem?: ImportProblem;
}

const importTarget = z.custom<ImportTarget>((v) => typeof v === 'string' && /^(new|favorites|skip|chord:[A-Za-z0-9-]{1,64})$/.test(v));

/** Where each group, the open tabs and the history go. Main checks every chord again, and never uses a private window's. */
const ImportChoicesSchema = z.strictObject({
  groups: z.record(z.string().regex(/^r\d{1,4}(\/\d{1,6})?$/), importTarget).refine((groups) => Object.keys(groups).length <= 2000),
  tabs: importTarget,
  history: z.boolean(),
});
const _choicesMatch = (c: z.infer<typeof ImportChoicesSchema>): ImportChoices => c;
void _choicesMatch;
const importKey = z.string().regex(/^[0-9a-f]{16}$/);

/* ---------- Your data: export (docs/decisions/S15-your-data.md §7–§8) ---------- */

/** Why an export stopped: Chord couldn't write where you chose (`write`), or couldn't read its own data (`read`). */
/** `locked`: the vault locked while its passwords were being written, so the file isn't kept. */
export type ExportProblem = 'write' | 'read' | 'locked';

/** `cancelled`: the save dialog was closed; `busy`: another export is still being written. */
/** With passwords: `passphrase`, the vault's passphrase must be typed again first (as for *Show*); `wrong`; `locked`: unlock first. */
export type ExportRunResult = { ok: true; exportId: string; name: string } | { ok: false; problem: 'cancelled' | 'busy' | 'passphrase' | 'wrong' | 'locked' | 'vault-passphrase' };

/** How an export is going, pushed to Settings (`export:progress`). */
export interface ExportProgress {
  exportId: string;
  /**
   * `key` while the passphrase becomes the file's key, then each part as it's
   * written (setup, Today tabs and icons, history, the assistant), then `done` or `failed`.
   */
  phase: 'key' | 'setup' | 'today' | 'history' | 'assistant' | 'done' | 'failed';
  /** History's pages, or the assistant's chats, written so far, of `total`. */
  done: number;
  total: number;
  /** How much of the whole is written, 0 to 1: the bar. */
  share: number;
  /** The file's name, without its folder. */
  name: string;
  /** Its size, once saved. */
  bytes?: number;
  /** Things left out for being bigger than a file's line may be (32 MB): a huge image, say. */
  skipped?: number;
  /** Passwords written (an encrypted file with *Passwords* on); absent when it has none (a plain file never does). */
  passwords?: number;
  /** Passwords saved here and left out of this file (a plain one, or *Passwords* off): the result says so. */
  passwordsLeftOut?: number;
  problem?: ExportProblem;
}

/** What goes in, and how (a passphrase only when Encrypt with a passphrase is on). Main checks the passphrase's length again. */
const ExportRequestSchema = z.strictObject({
  history: z.boolean(),
  assistant: z.boolean(),
  /**
   * Passwords too (S17 decision 6): only into an encrypted file, so with a `passphrase`; a plain file never has
   * them. Asks for the vault's passphrase as *Show* does (`vaultPassphrase`, when it asks).
   */
  passwords: z.boolean().optional(),
  /** Settings → Passwords → Export…'s *Chord file, encrypted*: the passwords alone, no setup. */
  only: z.literal('passwords').optional(),
  vaultPassphrase: z
    .string()
    .min(1)
    .max(PASSPHRASE_MAX * 4)
    .optional(),
  passphrase: z
    .string()
    .max(PASSPHRASE_MAX * 4)
    .refine((p) => passphraseProblem(p) === null)
    .nullable(),
});
export type ExportRequest = z.infer<typeof ExportRequestSchema>;

/* ---------- Your data: import from a Chord file (docs/decisions/S15-your-data.md §5, §8) ---------- */

/**
 * Why a Chord file can't be imported: it isn't one (`not-chord`), a newer
 * Chord wrote it (`newer`), it's encrypted (`needs-passphrase`) and that
 * passphrase doesn't open it (`wrong-passphrase`), Chord couldn't read it
 * (`unreadable`), the file chosen isn't open any more (`missing`), or another
 * import is still running (`busy`).
 */
export type FileImportProblem = 'not-chord' | 'newer' | 'needs-passphrase' | 'wrong-passphrase' | 'unreadable' | 'missing' | 'busy';

/** What a Chord file would bring, counted before anything comes in, against what's here (S15 §8). */
export interface FileImportPreview {
  fileId: string;
  /** The file's name, without its folder. */
  name: string;
  encrypted: boolean;
  /** This computer wrote it (its id is the file's). */
  thisComputer: boolean;
  /** When it was exported (ISO 8601), and by which Chord. */
  created: string;
  app: string;
  /** A clearly fresh Chord here (core's planMerge): everything in the file comes in, and Settings from the file starts on. */
  newProfile: boolean;
  /** Setup that's new, and newer than yours; everything else is here already. */
  counts: { new: MergeCounts; newer: MergeCounts };
  history: { pages: number; newPages: number };
  assistant: { chats: number; newChats: number; images: number };
  /** Sites with Effects that are new or newer, for the switch's list. */
  effects: { host: string; new: boolean }[];
  /** Each setting the file would change, and each chord's own proxy, named. */
  settings: SettingChange[];
  /** Things from a newer Chord, passed over. */
  skipped: number;
  /** New chords, tabs and folders past what one import brings (core's IMPORT_LIMITS), left out; folders nested too deep, moved up. */
  capped: MergeCapped;
  /** Part of the file is damaged or cut short: what's counted is what could be read. */
  damaged: boolean;
  /**
   * Passwords in the file (an encrypted one's only: a plain file's are passed over and counted in `skipped`), staged
   * for their own preview: `passwords:importPreview` with `passwordStage`, which compares them once the vault is open.
   */
  passwords: number;
  passwordStage: string | null;
}

export type FileChooseResult = { ok: true; fileId: string; name: string } | { ok: false; problem: 'cancelled' | 'busy' };
export type FileOpenResult = { ok: true; preview: FileImportPreview } | { ok: false; problem: FileImportProblem };

/** The preview's switches. Main checks the file again, and the reducer every part of it. */
/** For a file's passwords that differ from yours: keep yours or take the file's, and those chosen the other way, by their place. */
const PasswordImportChoicesSchema = z.strictObject({ take: z.enum(['yours', 'file']), except: z.array(z.number().int().min(0).max(1_000_000)).max(100_000) });

const FileImportChoicesSchema = z.strictObject({
  history: z.boolean(),
  assistant: z.boolean(),
  effects: z.boolean(),
  settings: z.boolean(),
  /** The file's passwords, as chosen; left out (or null): none come in. The vault must be open by then. */
  passwords: PasswordImportChoicesSchema.nullable().optional(),
});
export type FileImportChoices = z.infer<typeof FileImportChoicesSchema>;
export type FileRunResult = { ok: true; importId: string } | { ok: false; problem: 'missing' | 'busy' };

/** What an import from a Chord file brought (core's importedText says it). */
export type FileImportCounts = ImportedCounts;

/** How an import from a Chord file is going, pushed to Settings (`importFile:progress`). */
export interface FileImportProgress {
  importId: string;
  /** `setup` while chords and tabs land, `history` while pages are written (`done` of `total`), `assistant`, then `done`; `failed` keeps what landed; `undone` after Undo. */
  phase: 'setup' | 'history' | 'assistant' | 'done' | 'failed' | 'undone';
  done: number;
  total: number;
  counts: FileImportCounts;
}

/* ---------- Your data: sync (docs/decisions/S15-your-data.md §6–§8) ---------- */

/** Where sync stands, for Settings: chord-data's status, and main's part of it. */
export interface SyncView extends SyncStatus {
  /** The folder's own name ("Dropbox"), to show: Settings never sees a path it could send back. */
  folderName: string | null;
  /** This computer keeps the key (safeStorage); false on Linux without a keyring, which asks after each launch. */
  keyKept: boolean;
  /** Kept with no keyring behind it, because you asked to remember it anyway: any program you run could read it. */
  keyWeak: boolean;
  /** After launch, the key this computer kept is still being read: sync isn't asking for the passphrase (it may not need to). */
  opening: boolean;
  /** *Turn off* or *Remove*, waiting for its Undo to run out. */
  pendingUndo: { what: 'off' | 'remove'; device?: string; token: string; until: number } | null;
}

/** The folder picked (by an id, main keeps the path), and what's in it. `busy`: sync is on already. */
export type SyncFolderResult = { ok: true; folderId: string; name: string; inspection: FolderInspection } | { ok: false; problem: 'cancelled' | 'busy' };

/** A step's answer: where sync stands now, or why it didn't work (`full`: this computer's disk refused the step's writes). */
export type SyncStepResult = { ok: true; view: SyncView } | { ok: false; problem: 'wrong' | 'conflict' | 'newer' | 'damaged' | 'missing' | 'io' | 'busy' | 'full' };

/** A typed passphrase: anything up to the longest a new one may be (a wrong one is the vault's to say). */
const typedPassphrase = z.string().min(1).max(PASSPHRASE_MAX * 4);
const newPassphrase = z
  .string()
  .max(PASSPHRASE_MAX * 4)
  .refine((p) => passphraseProblem(p) === null);
const loginId = z.string().regex(/^[0-9a-f-]{36}$/);
const loginFields = {
  origin: z.string().min(1).max(PASSWORD_LIMITS.origin),
  username: z.string().max(PASSWORD_LIMITS.username),
  password: z.string().min(1).max(PASSWORD_LIMITS.password),
  note: z.string().max(PASSWORD_LIMITS.note),
};

const syncPassphrase = z
  .string()
  .max(PASSPHRASE_MAX * 4)
  .refine((p) => passphraseProblem(p) === null);
const deviceId = z.string().regex(/^[0-9a-f]{16}$/);

/** Renderer → main requests (`ipcRenderer.invoke`). */
export const invokeChannels = {
  // Your data: sync. Settings only; a passphrase is passed on and kept nowhere, a folder is named by its id.
  // Settings → Passwords (S17 §9). A password reaches Settings only through *Show*, after the check in §7. Their
  // requests' problems are never described (main's handle()): what was sent may hold a password.
  'passwords:view': { roles: ['internal'], request: z.void(), response: z.custom<PasswordsView>() },
  'passwords:setup': { roles: ['internal'], request: z.strictObject({ passphrase: newPassphrase }), response: z.custom<PasswordStepResult>() },
  'passwords:unlock': { roles: ['internal'], request: z.strictObject({ passphrase: typedPassphrase }), response: z.custom<PasswordStepResult>() },
  'passwords:lock': { roles: ['internal'], request: z.void(), response: z.custom<PasswordsView>() },
  /** *Keep unlocked on this computer*; turning it on needs the vault open and the passphrase typed lately (`passphrase` when it asks). */
  'passwords:keep': { roles: ['internal'], request: z.strictObject({ on: z.boolean(), passphrase: typedPassphrase.optional() }), response: z.custom<PasswordStepResult>() },
  'passwords:passphrase': { roles: ['internal'], request: z.strictObject({ current: typedPassphrase, next: newPassphrase }), response: z.custom<PasswordStepResult>() },
  /** *Show*: the password, or `passphrase` when it must be typed again first (then sent with it). */
  'passwords:reveal': { roles: ['internal'], request: z.strictObject({ id: loginId, passphrase: typedPassphrase.optional() }), response: z.custom<PasswordRevealResult>() },
  /** *Copy*: main puts it on the clipboard (it leaves after a minute); Settings never gets it. */
  'passwords:copy': { roles: ['internal'], request: z.strictObject({ id: loginId, passphrase: typedPassphrase.optional() }), response: z.custom<PasswordRevealResult>() },
  'passwords:add': { roles: ['internal'], request: z.strictObject(loginFields), response: z.custom<PasswordStepResult>() },
  /** A change of address asks for the passphrase as *Show* does (`passphrase` when it asks). */
  'passwords:edit': {
    roles: ['internal'],
    request: z.strictObject({ id: loginId, patch: z.strictObject(loginFields).partial(), passphrase: typedPassphrase.optional() }),
    response: z.custom<PasswordStepResult>(),
  },
  'passwords:delete': { roles: ['internal'], request: z.strictObject({ id: loginId }), response: z.custom<PasswordStepResult>() },
  'passwords:undelete': { roles: ['internal'], request: z.strictObject({ id: loginId }), response: z.custom<PasswordStepResult>() },
  'passwords:forgetNever': { roles: ['internal'], request: z.strictObject({ site: z.string().min(1).max(300) }), response: z.custom<PasswordStepResult>() },
  /** A forgotten passphrase: every password goes. */
  'passwords:startOver': { roles: ['internal'], request: z.void(), response: z.custom<PasswordsView>() },
  // Import and export (S17 §10). A file is named by its stage id, never a path; the preview carries no password.
  /** *Import…*: the open dialog, then the CSV read in the import process and staged in chord-data. */
  'passwords:importChoose': { roles: ['internal'], request: z.void(), response: z.custom<PasswordImportOpened>() },
  /** The preview again (after an unlock, say): null when the file was let go. */
  'passwords:importPreview': { roles: ['internal'], request: z.strictObject({ stageId: id }), response: z.custom<PasswordImportSummary | null>() },
  /** *Import*: as chosen; `passphrase` makes the vault first when there's none (the passphrase step). */
  'passwords:importRun': {
    roles: ['internal'],
    request: z.strictObject({ stageId: id, choices: PasswordImportChoicesSchema, passphrase: newPassphrase.optional() }),
    response: z.custom<PasswordImportRun>(),
  },
  'passwords:importDrop': { roles: ['internal'], request: z.strictObject({ stageId: id }), response: z.void() },
  /** An import's Undo, this session. */
  'passwords:importUndo': { roles: ['internal'], request: z.strictObject({ importId: id }), response: z.custom<PasswordUndoResult>() },
  /** *Export…*: asks for the passphrase as *Show* does, then the save dialog; a CSV in Chrome's shape. */
  'passwords:export': { roles: ['internal'], request: z.strictObject({ passphrase: typedPassphrase.optional() }), response: z.custom<PasswordExportResult>() },
  /** How many passwords are saved, counted without opening the vault (Your data's export card). */
  'passwords:count': { roles: ['internal'], request: z.void(), response: z.custom<number>() },
  /** *Show in folder* for a CSV just saved: named by its id, never a path. */
  'passwords:exportShow': { roles: ['internal'], request: z.strictObject({ exportId: id }), response: z.void() },
  /** *Change password on the site* (S17 §9): the site's own page for it opens in a tab. False when there's no address to open. */
  'passwords:changeOnSite': { roles: ['internal'], request: z.strictObject({ id: loginId }), response: z.boolean() },
  /** The popover's unlock card: the passphrase (and whether to keep the vault unlocked here), or null to cancel. */
  'passwords:unlockCard': {
    roles: ['popover'],
    request: z.strictObject({ id: z.number().int().min(1), passphrase: typedPassphrase.nullable(), keep: z.boolean() }),
    response: z.void(),
  },
  /** The menu under a field: a row clicked (the keyboard's choices go through main). */
  'passwords:menuChoose': { roles: ['popover'], request: z.strictObject({ id: z.number().int().min(1), index: z.number().int().min(0).max(1000) }), response: z.void() },
  /** The menu's ↻ on a new password's field: another password (S17 §6, §9). */
  'passwords:menuRegenerate': { roles: ['popover'], request: z.strictObject({ id: z.number().int().min(1) }), response: z.void() },
  /**
   * The save card: Save (with the username as you left it, and the passphrase on the first one), *Never for this
   * site*, ×, and whether you're in it (`hold`: it doesn't go by itself meanwhile).
   */
  'passwords:saveCard': {
    roles: ['popover'],
    request: z.strictObject({
      id: z.number().int().min(1),
      action: z.enum(['save', 'never', 'close', 'hold', 'release', 'new', 'delete', 'code']),
      username: z.string().max(500).optional(),
      passphrase: newPassphrase.optional(),
      /** A `change` card's account: its index in `accounts`. */
      account: z.number().int().min(0).max(1000).optional(),
    }),
    response: z.void(),
  },
  /** The save card's eye: the password it would save, to that card's popover only, when you ask. */
  'passwords:saveCardReveal': { roles: ['popover'], request: z.strictObject({ id: z.number().int().min(1) }), response: z.custom<{ password: string } | null>() },
  'sync:status': { roles: ['internal'], request: z.void(), response: z.custom<SyncView>() },
  'sync:chooseFolder': { roles: ['internal'], request: z.void(), response: z.custom<SyncFolderResult>() },
  'sync:setup': { roles: ['internal'], request: z.strictObject({ folderId: id, passphrase: syncPassphrase }), response: z.custom<SyncStepResult>() },
  // Joining takes any passphrase that could be one: a wrong one is told by the folder's key check.
  'sync:join': { roles: ['internal'], request: z.strictObject({ folderId: id, passphrase: z.string().min(1).max(PASSPHRASE_MAX * 4) }), response: z.custom<SyncStepResult>() },
  'sync:choose': { roles: ['internal'], request: z.strictObject({ mode: z.enum(['synced', 'both']) }), response: z.custom<SyncStepResult>() },
  'sync:unlock': { roles: ['internal'], request: z.strictObject({ passphrase: z.string().min(1).max(PASSPHRASE_MAX * 4) }), response: z.custom<SyncStepResult>() },
  'sync:passphrase': { roles: ['internal'], request: z.strictObject({ passphrase: syncPassphrase }), response: z.custom<SyncStepResult>() },
  'sync:off': { roles: ['internal'], request: z.void(), response: z.custom<SyncView>() },
  'sync:remove': { roles: ['internal'], request: z.strictObject({ device: deviceId }), response: z.custom<SyncView>() },
  'sync:undo': { roles: ['internal'], request: z.strictObject({ token: z.string().regex(/^[0-9a-f]{16,32}$/) }), response: z.custom<SyncView>() },
  'sync:rename': { roles: ['internal'], request: z.strictObject({ name: z.string().trim().min(1).max(100) }), response: z.custom<SyncView>() },
  'sync:pause': { roles: ['internal'], request: z.strictObject({ paused: z.boolean() }), response: z.custom<SyncView>() },
  // The folder moved: the system's folder picker again. A lost passphrase: start over under a new one. No keyring: remember the key anyway.
  'sync:relocate': { roles: ['internal'], request: z.void(), response: z.custom<SyncStepResult>() },
  'sync:startOver': { roles: ['internal'], request: z.strictObject({ passphrase: syncPassphrase }), response: z.custom<SyncStepResult>() },
  'sync:rememberKey': { roles: ['internal'], request: z.strictObject({ on: z.boolean() }), response: z.custom<SyncView>() },
  // Import from other browsers: first run's step (shell) and Settings → Your data. Never from a private window.
  'import:sources': { roles: ['shell', 'internal'], request: z.void(), response: z.custom<ImportSource[]>() },
  'import:preview': { roles: ['shell', 'internal'], request: z.strictObject({ key: importKey }), response: z.custom<ImportPreviewResult>() },
  'import:run': { roles: ['shell', 'internal'], request: z.strictObject({ key: importKey, choices: ImportChoicesSchema }), response: z.custom<ImportRunResult>() },
  /** Settings' Undo (the window's toast dispatches import.undo). */
  'import:undo': { roles: ['internal'], request: z.strictObject({ importId: id }), response: z.void() },
  /** macOS: System Settings → Privacy & Security → Full Disk Access, which Safari's files need. */
  'import:openAccess': { roles: ['shell', 'internal'], request: z.void(), response: z.void() },
  // Your data: Settings' Export card. Main shows the save dialog and starts the export process, which reads and writes
  // everything itself; Settings hears only how far it's got (export:progress) and can show the saved file in its folder.
  'export:counts': { roles: ['internal'], request: z.void(), response: z.custom<ExportCounts>() },
  'export:run': { roles: ['internal'], request: ExportRequestSchema, response: z.custom<ExportRunResult>() },
  'export:show': { roles: ['internal'], request: z.strictObject({ exportId: id }), response: z.void() },
  // Your data: from a Chord file. Main shows the system's open dialog and keeps the path; a process of its own reads the
  // file. A renderer names the file by its id, never a path. The passphrase goes to that process and is kept nowhere.
  'importFile:choose': { roles: ['internal'], request: z.void(), response: z.custom<FileChooseResult>() },
  'importFile:open': { roles: ['internal'], request: z.strictObject({ fileId: id, passphrase: z.string().max(PASSPHRASE_MAX * 4).nullable() }), response: z.custom<FileOpenResult>() },
  'importFile:run': { roles: ['internal'], request: z.strictObject({ fileId: id, choices: FileImportChoicesSchema }), response: z.custom<FileRunResult>() },
  /** Settings' Undo (the window's toast dispatches import.undo). */
  'importFile:undo': { roles: ['internal'], request: z.strictObject({ importId: id }), response: z.void() },
  'assistant:view': { roles: ['shell'], request: z.void(), response: z.custom<AssistantView>() },
  'assistant:do': { roles: ['shell'], request: AssistantAction, response: z.void() },
  /** The box has saved its text with the words that came as you talk, as far as that number. */
  'dictation:has': { roles: ['shell'], request: z.number().int().nonnegative(), response: z.void() },
  /** The message box's microphone (S21, main/dictation). Starting one takes a press of yours that main heard itself. */
  'dictation:do': { roles: ['shell'], request: z.enum(DICTATION_ACTIONS), response: z.enum(['started', 'busy', 'no', 'model']).nullable() },
  /** The speech models, for the box's card and Settings. Null in a build without dictation. `now`: only what main has of them already. */
  'dictation:models': { roles: ['shell', 'internal'], request: z.literal('now').optional(), response: z.custom<SpeechModelsView | null>() },
  /** One of them: fetched, stopped and taken away, or removed. Fetching and removing take a press of yours: one that main heard, or `yours`, the preload's, which no script in the page can make or use twice (preload/press.ts). Whether it counted. */
  'dictation:model': { roles: ['shell', 'internal'], request: z.strictObject({ kind: z.enum(DICTATION_KINDS), action: z.enum(SPEECH_MODEL_ACTIONS), yours: z.boolean() }), response: z.boolean() },
  /** The command bar's @chats. */
  'assistant:search': { roles: ['overlay'], request: z.strictObject({ query: z.string().max(200) }), response: z.custom<AssistantHit[]>() },
  'assistant:openHit': { roles: ['overlay'], request: z.strictObject({ chordId: id, threadId: id }), response: z.void() },
  /** Settings → Assistant: the providers on this computer, sign in, clear all chats. */
  /** Settings → Agents (S18 M1d): what it shows, Remove an allowed agent, let a stopped one continue. */
  'settings:agents': {
    roles: ['internal'],
    request: z.discriminatedUnion('do', [
      z.strictObject({ do: z.literal('view') }),
      z.strictObject({ do: z.literal('remove'), name: z.string().min(1).max(60), parent: z.string().min(1).max(1000) }),
      // M2c: a site an agent may act on without asking, removed (it asks again there).
      z.strictObject({ do: z.literal('removeSite'), name: z.string().min(1).max(60), parent: z.string().min(1).max(1000), site: z.string().min(1).max(253) }),
      z.strictObject({ do: z.literal('continue'), id: z.string().min(1).max(40) }),
    ]),
    response: z.custom<AgentsView>(),
  },
  'settings:antigravity': {
    roles: ['internal'],
    request: z.discriminatedUnion('do', [z.strictObject({ do: z.literal('add') }), z.strictObject({ do: z.literal('undo'), token: z.string().regex(/^[0-9a-f]{24}$/) })]),
    response: z.custom<AntigravityAnswer>(),
  },
  /** The connect card's answer (S18 M1d): Deny (or ×), Allow once, Always allow. */
  // `show`: a step card's Show me (the card stays up).
  'agents:card': { roles: ['popover'], request: z.strictObject({ id: z.string().regex(/^[0-9a-f]{16}$/), answer: z.enum(['deny', 'once', 'always', 'show']) }), response: z.void() },
  'settings:assistant': {
    roles: ['internal'],
    request: z.discriminatedUnion('do', [z.object({ do: z.literal('detect') }), z.object({ do: z.literal('signIn'), provider: AssistantProviderSchema }), z.object({ do: z.literal('clearAll') })]),
    response: z.custom<AssistantProviderInfo[]>(),
  },
  'system:info': { roles: ['shell', 'overlay', 'popover', 'internal', 'archive', 'preview', 'mini', 'reader', 'devtools', 'dialog'], request: z.void(), response: SystemInfo },
  'preview:hover': { roles: ['shell'], request: PreviewTarget, response: z.void() },
  'preview:size': { roles: ['preview'], request: z.object({ width: z.number().min(0).max(2000), height: z.number().min(0).max(2000) }), response: z.void() },
  'state:snapshot': { roles: ['shell', 'overlay'], request: z.void(), response: z.custom<StateSnapshot>() },
  'cmd:dispatch': { roles: ['shell', 'overlay'], request: RendererCommand, response: z.void() },
  'nav:command': { roles: ['shell', 'overlay'], request: z.object({ action: NavAction }), response: z.void() },
  'overlay:open': { roles: ['shell'], request: OverlayOpen, response: z.void() },
  /** `dismissed`: Esc or a click outside, rather than a pick (the keyboard goes back where it came from). */
  'overlay:close': { roles: ['overlay'], request: z.object({ seq: z.number().int(), dismissed: z.boolean().optional() }), response: z.void() },
  /** F6 (DESIGN.md §10): the shell moves the keyboard to the page, the find bar or permission prompt, or itself. */
  'focus:move': { roles: ['shell'], request: z.strictObject({ to: z.enum(['page', 'devtools', 'popover', 'shell', 'sidebar']) }), response: z.void() },
  /** The command bar has started and listens for openings (a new window opens it as soon as it is). */
  'overlay:ready': { roles: ['overlay'], request: z.void(), response: z.void() },
  /** The command bar's chosen row is a page: main opens a connection to its server now, so it loads sooner on Enter. */
  'overlay:preconnect': { roles: ['overlay'], request: z.object({ url: z.string().max(4096) }), response: z.void() },
  /** The shell reports where the URL pill / address field sits, for anchored ⌘L. */
  'layout:anchor': { roles: ['shell'], request: Rect.nullable(), response: z.void() },
  /**
   * Launch timing (ARCHITECTURE.md §1): the shell's sidebar is in the DOM with its handlers attached
   * (`ready`), then its first frame is painted (`painted`). Main times the launch up to each, and
   * once the window is up, lets its command bar warm up for its first opening.
   */
  'perf:shell': { roles: ['shell'], request: z.strictObject({ milestone: z.enum(['ready', 'painted']) }), response: z.void() },
  'download:action': {
    roles: ['shell', 'overlay'],
    request: z.object({ id, action: z.enum(['open', 'show', 'pause', 'resume', 'cancel', 'retry', 'remove', 'keep', 'discard']) }),
    response: z.void(),
  },
  // Safe Browsing (ARCHITECTURE.md §14.5). Settings and first run read whether it's available.
  'safeBrowsing:status': { roles: ['shell', 'internal'], request: z.void(), response: z.custom<SafeBrowsingStatus>() },
  /** First run's step and the one-time offer: on or off, having seen the notice. */
  'safeBrowsing:choose': { roles: ['shell', 'popover'], request: z.strictObject({ on: z.boolean() }), response: z.void() },
  /** The warning's "Back to safety": the page before, or the tab closes if there's none. */
  'safeBrowsing:back': { roles: ['shell'], request: z.strictObject({ nodeId: id }), response: z.void() },
  /** The warning's "Visit anyway": the site isn't flagged again until Chord quits. */
  'safeBrowsing:proceed': { roles: ['shell'], request: z.strictObject({ nodeId: id }), response: z.void() },
  /** Ad and tracker blocking's lists (ARCHITECTURE.md §9), for Settings → Privacy. */
  'adBlocking:status': { roles: ['internal'], request: z.void(), response: z.custom<AdBlockingStatus>() },
  // #325: the proxies that can't be set, and Try again (now, not at its next try).
  'proxy:status': { roles: ['internal'], request: z.void(), response: z.custom<ProxyStatus>() },
  'proxy:retry': { roles: ['internal'], request: z.strictObject({ owner: z.string().min(1).max(200).nullable() }), response: z.void() },
  // Settings → Privacy's Try again, for a chord whose blocking didn't come on (#284).
  'adBlocking:retry': { roles: ['internal'], request: z.strictObject({ profileId: z.string().min(1).max(200) }), response: z.void() },
  'downloads:openFolder': { roles: ['shell', 'overlay'], request: z.void(), response: z.void() },
  // Taking a screenshot (DESIGN.md §7.12), from the overlay's capture mode: the element under the pointer (UI units),
  // its parent or child, what to take, and the wheel passed on to the page.
  'capture:hover': { roles: ['overlay'], request: z.strictObject({ x: z.number(), y: z.number() }), response: z.custom<CaptureHit | null>() },
  'capture:step': { roles: ['overlay'], request: z.strictObject({ to: z.enum(['parent', 'child']) }), response: z.custom<CaptureHit | null>() },
  'capture:take': { roles: ['overlay'], request: ScreenshotChoice, response: z.void() },
  'capture:scroll': { roles: ['overlay'], request: z.strictObject({ x: z.number(), y: z.number(), deltaX: z.number(), deltaY: z.number() }), response: z.void() },
  /** Picking for Effects: hide the element under the pointer on the site, and stay picking. Answers what was hidden. */
  'capture:hide': { roles: ['overlay'], request: z.void(), response: z.custom<{ label: string } | null>() },
  // The Effects card (DESIGN.md §7.15), in the popover: its site's Effects, and what it changes.
  'effects:view': { roles: ['popover'], request: z.void(), response: z.custom<EffectsView | null>() },
  'effects:do': { roles: ['popover'], request: EffectsAction, response: z.void() },
  /** Settings → Effects: a site dry or wet, or removed. */
  'settings:effects': { roles: ['internal'], request: EffectsSiteChange, response: z.void() },
  // The recent screenshots, in the downloads panel (the window's own, for a private window), and the toast's Save.
  'screenshots:list': { roles: ['overlay'], request: z.void(), response: z.custom<ScreenshotItem[]>() },
  'screenshots:do': { roles: ['overlay', 'shell'], request: z.strictObject({ id: z.string().regex(/^[0-9a-f]{24}$/), do: z.enum(['copy', 'save', 'delete', 'assistant']) }), response: z.void() },
  'screenshots:clear': { roles: ['overlay'], request: z.void(), response: z.void() },
  /** *Password updated for …*'s Undo: the password before *Remember* changed it, back. Only for an update that window was told of. */
  'passwords:revert': { roles: ['shell'], request: z.strictObject({ id: z.string().max(100) }), response: z.void() },
  /** The command bar's history and learned picks for what was typed (in the window's chord). */
  'history:search': { roles: ['overlay'], request: z.object({ query: z.string().max(1000) }), response: z.custom<HistorySearch>() },
  /** Search suggestions while typing, from the chosen engine (or a keyword's engine); empty when they're off. */
  /** "Search … for this image" in the command bar: the window opens the engine's upload (main/image-search.ts). */
  /** "Ask about this image" in the command bar: the assistant opens with the image and the words typed (main/assistant/service.ts). */
  'assistant:ask': {
    roles: ['overlay'],
    maxBinaryBytes: 4_500_000,
    request: z.strictObject({
      text: z.string().max(50_000),
      image: z.strictObject({
        bytes: z.instanceof(Uint8Array).refine((b) => b.byteLength > 0 && b.byteLength <= 4_000_000),
        thumb: z.instanceof(Uint8Array).refine((b) => b.byteLength > 0 && b.byteLength <= 500_000),
        width: z.number().int().positive().max(4096),
        height: z.number().int().positive().max(4096),
      }),
    }),
    response: z.void(),
  },
  'search:image': {
    roles: ['overlay'],
    maxBinaryBytes: 4_000_000,
    request: z.strictObject({
      engine: z.enum(['google', 'bing']),
      where: z.enum(['current', 'front', 'background']),
      image: z.strictObject({
        bytes: z.instanceof(Uint8Array).refine((b) => b.byteLength > 0 && b.byteLength <= 4_000_000),
        width: z.number().int().positive().max(4096),
        height: z.number().int().positive().max(4096),
        originalWidth: z.number().int().positive().max(100_000),
        originalHeight: z.number().int().positive().max(100_000),
      }),
    }),
    response: z.void(),
  },
  'search:suggest': {
    roles: ['overlay'],
    request: z.strictObject({ query: z.string().max(200), engine: z.enum(engineIds).optional() }),
    response: z.array(z.string().max(200)).max(10),
  },
  /** The command bar remembers which row was picked for what was typed. */
  'history:choose': {
    roles: ['overlay'],
    request: z.object({ text: z.string().max(1000), destination: z.string().min(1).max(2048), address: url.optional() }),
    response: z.void(),
  },
  /**
   * Bring an archived tab back. From the command bar it opens and is shown;
   * from the archive page it waits in its chord's sidebar, so you can bring back several.
   */
  'archive:restore': { roles: ['overlay', 'archive'], request: z.strictObject({ archiveId: id }), response: z.void() },
  // The archive page (chord://archive), a tab of its own role.
  'archive:snapshot': { roles: ['archive'], request: z.void(), response: z.custom<ArchiveSnapshot>() },
  'archive:list': {
    roles: ['archive'],
    request: z.strictObject({ query: z.string().max(1000), limit: z.number().int().min(1).max(5000) }),
    response: z.custom<ArchiveList>(),
  },
  /** Forget an archived tab for good. */
  'archive:remove': { roles: ['archive'], request: z.strictObject({ archiveId: id }), response: z.void() },
  /** Windows/Linux options button: pop the app menu below this rect. */
  'menu:app': { roles: ['shell'], request: Rect, response: z.void() },
  /** Right-click on a chord in the switcher, at this point in the window. */
  'menu:chord': { roles: ['shell'], request: z.object({ chordId: id, x: z.number(), y: z.number() }), response: z.void() },
  /** Right-click on a tab or folder row, at this point in the window. */
  'menu:tab': { roles: ['shell'], request: z.object({ nodeId: id, x: z.number(), y: z.number() }), response: z.void() },
  /** Right-click on a favorite. */
  'menu:favorite': { roles: ['shell'], request: z.object({ favoriteId: id, x: z.number(), y: z.number() }), response: z.void() },
  /** Drop a tab on a chord in the switcher: it moves there, with Undo (and a reload if sign-ins differ). */
  'sidebar:moveToChord': { roles: ['shell'], request: z.strictObject({ nodeId: id, chordId: id }), response: z.void() },
  /** Delete a folder and what's in it, with Undo. */
  'sidebar:deleteFolder': { roles: ['shell'], request: z.strictObject({ nodeId: id }), response: z.void() },
  /** Minimal mode: lift the sidebar over the page while it peeks, and put it back. */
  'layout:peek': { roles: ['shell'], request: z.strictObject({ open: z.boolean() }), response: z.void() },
  /** A tab is being dragged from the sidebar: lift the shell over the page for split drop zones, and put it back. */
  'layout:lift': { roles: ['shell'], request: z.strictObject({ lifted: z.boolean() }), response: z.void() },
  /**
   * The frame's snapshot (ARCHITECTURE.md §5): its pictures are painted where the pages are (`shown`),
   * or have reached where the pages are going (`moved`).
   */
  'layout:snapshot': { roles: ['shell'], request: z.strictObject({ seq: z.number().int().min(1), phase: z.enum(['shown', 'moved']) }), response: z.void() },
  /** The shell is listening: send it a MessagePort for the snapshot's events (`frame:port`). */
  'layout:snapshotPort': { roles: ['shell'], request: z.void(), response: z.void() },
  /** Run an action from the shortcut registry, as if its keys were pressed. */
  'action:run': { roles: ['shell', 'overlay'], request: z.object({ action: ActionId }), response: z.void() },
  // #325: a proxy toast's Settings, at the proxy it's about (a chord's own, or null: the one for every chord).
  'proxy:settings': { roles: ['shell'], request: z.strictObject({ chordId: z.string().min(1).max(200).nullable() }), response: z.void() },
  // #331: the chords whose proxy isn't working, for the header's sign (then each change, as `proxy:failing` events).
  'proxy:failing': { roles: ['shell'], request: z.void(), response: z.custom<ProxyFailingChord[]>() },
  // Extensions (ARCHITECTURE.md §12): toolbar buttons in the shell, the list in Settings.
  'extensions:state': { roles: ['shell', 'overlay'], request: z.void(), response: z.custom<ExtensionsBarState>() },
  /** Click an extension's button (or its row in the list): its popup opens under `anchor` (window coordinates). */
  'extension:activate': { roles: ['shell', 'overlay'], request: z.strictObject({ id: extensionId, anchor: Rect }), response: z.void() },
  /** Settings → Extensions, from the list or a button's menu. */
  'extensions:manage': { roles: ['shell', 'overlay'], request: z.void(), response: z.void() },
  /** Right-click an extension's button, at this point in the window. */
  'extension:menu': { roles: ['shell'], request: z.strictObject({ id: extensionId, x: z.number(), y: z.number() }), response: z.void() },
  /** Install from the Chrome Web Store: an extension ID or a store page's address. Into the profile of the caller's chord. */
  'extensions:install': { roles: ['shell', 'internal'], request: z.strictObject({ input: z.string().min(1).max(2048) }), response: z.custom<InstallResult>() },
  'extensions:remove': { roles: ['internal'], request: z.strictObject({ profileId: id, id: extensionId }), response: z.void() },
  /** Open an extension's options page in a new tab of the last-used window. */
  'extensions:options': { roles: ['internal'], request: z.strictObject({ profileId: id, id: extensionId }), response: z.void() },
  /** An update that asks for more (#591): its card, in the caller's window, or from Settings in one of its profile. */
  'extensions:review': { roles: ['shell', 'internal'], request: z.strictObject({ profileId: id, id: extensionId }), response: z.void() },
  /** Check the Chrome Web Store for newer versions now; resolves with how many were updated. */
  'extensions:update': { roles: ['internal'], request: z.void(), response: z.custom<number>() },
  // The Settings window (chord://settings). It sees settings and one chord's theme, not tabs.
  'settings:snapshot': { roles: ['internal'], request: z.void(), response: z.custom<SettingsSnapshot>() },
  'settings:set': { roles: ['internal'], request: SettingsPatch, response: z.void() },
  'settings:theme': { roles: ['internal'], request: z.strictObject({ chordId: id, theme: ChordThemePatch }), response: z.void() },
  'settings:about': { roles: ['internal'], request: z.void(), response: z.custom<AboutInfo>() },
  'settings:saveTheme': { roles: ['internal'], request: z.strictObject({ theme: CustomThemeSchema }), response: z.void() },
  'settings:deleteTheme': { roles: ['internal'], request: z.strictObject({ id: z.string().min(1).max(64) }), response: z.void() },
  /** Put text on the clipboard (Chord's own pages have no clipboard permission of their own). */
  'settings:copyText': { roles: ['internal'], request: z.strictObject({ text: z.string().max(10_000) }), response: z.void() },
  // While Settings records a shortcut, main lets every key through to it (⌘T mustn't open a tab).
  'settings:recordingShortcut': { roles: ['internal'], request: z.strictObject({ recording: z.boolean() }), response: z.void() },
  'settings:chordSignIns': { roles: ['internal'], request: z.strictObject({ chordId: id, separate: z.boolean() }), response: z.void() },
  // A chord's own proxy, or (null) the proxy for every chord; one for a chord sharing sign-ins gives it its own (main offers Undo).
  'settings:chordProxy': { roles: ['internal'], request: z.strictObject({ chordId: id, proxy: ProxySettingsSchema.nullable() }), response: z.void() },
  // Also the shell's, for first run's "Open links in Chord?".
  'settings:defaultBrowser': { roles: ['internal', 'shell'], request: z.void(), response: DefaultBrowserStatus },
  'settings:makeDefaultBrowser': { roles: ['internal', 'shell'], request: z.void(), response: DefaultBrowserStatus },
  'settings:updateStatus': { roles: ['internal'], request: z.void(), response: z.custom<UpdateStatus>() },
  'settings:checkForUpdates': { roles: ['internal'], request: z.void(), response: z.custom<UpdateStatus>() },
  // "Restart to update", from Settings → About or the update's toast.
  'update:restart': { roles: ['internal', 'shell'], request: z.void(), response: z.void() },
  'update:ready': { roles: ['shell'], request: z.void(), response: z.custom<UpdateReady | null>() },
  /** Its toast was closed with its ✕: it isn't brought back in another window. The sidebar's button stays. */
  'update:dismiss': { roles: ['shell'], request: z.void(), response: z.void() },
  // Settings → Site permissions: change one decision (null asks again next time), or forget a site.
  'settings:sitePermission': {
    roles: ['internal'],
    request: z.strictObject({ origin: siteOrigin, permission: z.enum(SITE_PERMISSIONS), decision: z.enum(['allow', 'block']).nullable() }),
    response: z.void(),
  },
  /** Settings → Assistant: one entry put on the *Never read* list, or taken off it. Never the whole list, which may have changed. */
  'settings:neverSite': { roles: ['internal'], request: z.strictObject({ site: z.string().min(1).max(NEVER_ENTRY_MAX), on: z.boolean() }), response: z.void() },
  'settings:forgetSite': { roles: ['internal'], request: z.strictObject({ origin: siteOrigin }), response: z.void() },
  'settings:forgetAppLink': { roles: ['internal'], request: z.strictObject({ origin: siteOrigin, kind: z.string().max(40) }), response: z.void() },
  /** Settings → General → Link routes: send a site's links to a chord, or (null) stop. */
  'settings:linkRoute': { roles: ['internal'], request: z.strictObject({ host: z.string().min(1).max(1000), chordId: id.nullable() }), response: z.void() },
  // Developer tools in the window (DESIGN.md §7.16): their header in the shell, and the bar of ones in a window of their own.
  'devtools:do': { roles: ['shell', 'devtools'], request: DevtoolsAction, response: z.void() },
  'devtools:bar': { roles: ['devtools'], request: z.void(), response: z.custom<DevtoolsBar>() },
  // A mini window's bar (DESIGN.md §7.9): links from other apps open there.
  'mini:state': { roles: ['mini'], request: z.void(), response: z.custom<MiniState>() },
  /** Move the page into its "Open in" chord, as a tab with its history. */
  'mini:promote': { roles: ['mini'], request: z.void(), response: z.void() },
  /** "Open in ▾": the chords, below this rect; picking one moves the page there. */
  'mini:chooseChord': { roles: ['mini'], request: Rect, response: z.void() },
  /** Site permissions menu, below the mini window's site pill. */
  'mini:sitePermissions': { roles: ['mini'], request: Rect, response: z.void() },
  'mini:copyLink': { roles: ['mini'], request: z.void(), response: z.void() },
  /** Peek's "Open in Today": the page becomes a tab, history and all. Closing goes through overlay:close. */
  'peek:expand': { roles: ['overlay'], request: z.void(), response: z.void() },
  /**
   * Peek's card moved or resized (a drag, or a frame of going back to the center): main places Peek's page in it and
   * remembers it for the window's next Peek. Null: back home, the default box. At most one a frame, the latest.
   * Answers with the card as placed (kept inside the page area), or null with no Peek open.
   */
  'peek:move': {
    roles: ['overlay'],
    request: z.strictObject({ card: z.strictObject({ x: z.number(), y: z.number(), width: z.number().min(0), height: z.number().min(0) }).nullable() }),
    response: z.custom<Rect | null>(),
  },
  // Screen sharing (ARCHITECTURE.md §9): the picker answers (a source's id, SYSTEM_SHARE_SOURCE, or null to refuse);
  // the sidebar's Stop ends a share, from the sharing tab's row or the shared tab's.
  'share:respond': {
    roles: ['popover'],
    request: z.strictObject({ id: z.number().int().min(1), sourceId: z.string().max(200).nullable(), audio: z.boolean() }),
    response: z.void(),
  },
  'share:stop': { roles: ['shell'], request: z.strictObject({ nodeId: id }), response: z.void() },
  /** A sidebar row's reload button: reload that tab's page, on screen or not. */
  'tab:reload': { roles: ['shell'], request: z.strictObject({ nodeId: id }), response: z.void() },
  /** The key beside the address: the tab's closed save card again (S17 §9). Nothing it carries is a value. */
  'passwords:reopenCard': { roles: ['shell'], request: z.strictObject({ nodeId: id }), response: z.void() },
  // Now playing (DESIGN.md §7.10): what the window's card offers, and its play, pause and picture-in-picture buttons.
  'media:view': { roles: ['shell'], request: z.void(), response: z.custom<NowPlaying[]>() },
  /** What the frame of the tab that plays in Chord Player shows; null when no tab does. */
  'player:view': { roles: ['shell'], request: z.void(), response: z.custom<PlayerFrame | null>() },
  'media:do': { roles: ['shell'], request: z.strictObject({ nodeId: id, action: MediaAction }), response: z.void() },
  // The card over a page that asks something (#240): each card's view gets its own page's question, and answers only that.
  'dialog:state': { roles: ['dialog'], request: z.void(), response: z.custom<PageDialogState>() },
  /** This question is drawn: main shows the card, which takes the keyboard if the page had it. */
  'dialog:drawn': { roles: ['dialog'], request: z.strictObject({ id: z.number().int().min(1) }), response: z.void() },
  /** A mini window's app-link card's answer (#904): to its own page's card, as the popover's is. */
  'dialog:appLink': { roles: ['dialog'], request: z.strictObject({ id: z.number().int().min(1), open: z.boolean() }), response: z.void() },
  /** OK or Leave (`ok`, with what was typed for a `prompt`), or Cancel or Stay; `stop`: no more from this page until it loads again. */
  'dialog:answer': {
    roles: ['dialog'],
    request: z.strictObject({ id: z.number().int().min(1), ok: z.boolean(), text: z.string().max(DIALOG_TEXT_MAX), stop: z.boolean() }),
    response: z.void(),
  },
  // The popover: find bar and permission prompts, over the page (ARCHITECTURE.md §5).
  'popover:state': { roles: ['popover'], request: z.void(), response: z.custom<PopoverState>() },
  /** The popover's content size, so main can fit the view to its cards (0 × 0 hides it). */
  'popover:size': { roles: ['popover'], request: z.object({ width: z.number().min(0).max(2000), height: z.number().min(0).max(2000) }), response: z.void() },
  'find:query': { roles: ['popover'], request: z.object({ text: z.string().max(1000), forward: z.boolean() }), response: z.void() },
  'find:close': { roles: ['popover'], request: z.void(), response: z.void() },
  'permission:respond': {
    roles: ['popover'],
    request: z.object({ id: z.number().int().min(1), decision: z.enum(['allow', 'block', 'dismiss']) }),
    response: z.void(),
  },
  /** Toggle the per-site permissions card in the popover for the active tab's http(s) origin. */
  'site-permissions:open': { roles: ['shell'], request: z.void(), response: z.void() },
  'site-permissions:close': { roles: ['popover'], request: z.void(), response: z.void() },
  'site-permissions:set': {
    roles: ['popover'],
    request: z.strictObject({
      origin: z.string().min(1).max(2048),
      permission: z.enum(SITE_PERMISSIONS),
      decision: z.enum(['allow', 'block']).nullable(),
    }),
    response: z.void(),
  },
  'site-permissions:settings': { roles: ['popover'], request: z.void(), response: z.void() },
  /** The answer to the card as you add an extension. `store` opens its page in the Chrome Web Store, and the card stays. */
  'extensionAdd:respond': { roles: ['popover'], request: z.strictObject({ id: z.number().int().min(1), answer: z.enum(['add', 'cancel', 'store']) }), response: z.void() },
  /** The answer to a held update's card: *Update*, or *Keep the old version*. */
  'extensionUpdate:respond': { roles: ['popover'], request: z.strictObject({ id: z.number().int().min(1), update: z.boolean() }), response: z.void() },
  /** A link to another program: open it, or not now (or just OK, with no program for it). Main has its address. */
  'appLink:respond': { roles: ['popover'], request: z.strictObject({ id: z.number().int().min(1), open: z.boolean(), always: z.boolean().optional() }), response: z.void() },
  'appLink:toast': { roles: ['shell'], request: z.strictObject({ token: z.string().max(40) }), response: z.void() },
  /** The answer to an extension's card that asks for more (#732): *Allow* or *Not now*. */
  'extensionAsk:respond': { roles: ['popover'], request: z.strictObject({ id: z.number().int().min(1), allow: z.boolean() }), response: z.void() },
  /** That card is on screen now: its buttons answer from a moment later. */
  'extensionAsk:seen': { roles: ['popover'], request: z.strictObject({ id: z.number().int().min(1) }), response: z.void() },
  /** A toast's *Reload*, after an extension was given more (#732). */
  'extensions:reloadFromToast': { roles: ['shell'], request: z.strictObject({ token: z.string().max(40) }), response: z.void() },
  /**
   * A sign-in box's answer: what was typed, a saved sign-in by its place in the box's `accounts` (main sends its
   * password), or null to cancel (the site then shows its own "unauthorized" page). `remember`: save what was typed
   * once the server takes it. Like `passwords:` channels, a bad request's problem is never described.
   */
  'auth:respond': {
    roles: ['popover'],
    request: z.strictObject({
      id: z.number().int().min(1),
      credentials: z
        .union([
          z.strictObject({ username: z.string().max(1000), password: z.string().max(1000) }),
          z.strictObject({ account: z.number().int().min(0).max(1000), username: z.string().max(1000) }),
        ])
        .nullable(),
      remember: z.boolean().optional(),
    }),
    response: z.void(),
  },
  /** The box's *Unlock passwords*: the unlock card, then the box fills. */
  'auth:unlock': { roles: ['popover'], request: z.strictObject({ id: z.number().int().min(1) }), response: z.void() },
  /** The DRM notice's buttons: the window's page in another browser the notice offered, or not now (until Chord quits). */
  'drm:open': { roles: ['popover'], request: z.strictObject({ browser: z.enum(OTHER_BROWSERS) }), response: z.void() },
  'drm:dismiss': { roles: ['popover'], request: z.void(), response: z.void() },
  /** The notice's Chord Player button, for the page the sender's window shows: install it (then open the page), open the page in it, or try again. */
  'drm:player': { roles: ['popover'], request: z.strictObject({ action: z.enum(['install', 'open', 'retry']) }), response: z.void() },
  /** A tab that plays in Chord Player: back to the player, or show the page here instead. */
  'player:do': { roles: ['shell'], request: z.strictObject({ nodeId: id, action: z.enum(['show', 'release']) }), response: z.void() },
  /** Settings → General → Chord Player: its state, and removing it (with its sign-ins). */
  'settings:player': { roles: ['internal'], request: z.void(), response: z.custom<PlayerStatus>() },
  'settings:installPlayer': { roles: ['internal'], request: z.void(), response: z.custom<PlayerStatus>() },
  'settings:removePlayer': { roles: ['internal'], request: z.void(), response: z.custom<PlayerStatus>() },
  /** A passkey chosen (one the prompt offered), or null to decline: the site then gets NotAllowedError, as after Cancel in Chrome. */
  'passkey:respond': { roles: ['popover'], request: z.strictObject({ id: z.number().int().min(1), credentialId: z.string().max(1024).nullable() }), response: z.void() },
  // A tab's reader view (chord://reader): its own tab's article, how it looks, its controls, and closing it.
  'reader:page': { roles: ['reader'], request: z.void(), response: z.custom<ReaderPage>() },
  'reader:look': { roles: ['reader'], request: z.void(), response: z.custom<ReaderLook>() },
  /** The article is on the page: main can put the view in front of the tab's page now. */
  'reader:ready': { roles: ['reader'], request: z.void(), response: z.void() },
  'reader:set': { roles: ['reader'], request: ReaderSettingsPatch, response: z.void() },
  /** Esc or the close button: the tab's page comes back, as it was. */
  'reader:close': { roles: ['reader'], request: z.void(), response: z.void() },
  /** Open a web link from Settings (About, help) in a new tab of the last-used window. */
  'settings:openUrl': { roles: ['internal'], request: z.strictObject({ url: z.url({ protocol: /^https$/ }) }), response: z.void() },
} as const satisfies Record<string, { roles: readonly Role[]; request: z.ZodType; response: z.ZodType; maxBinaryBytes?: number }>;

/** Main → renderer events (`webContents.send`). */
interface EventPayloads {
  'system:changed': SystemInfo;
  'state:patch': StatePatchEvent;
  'overlay:open': OverlayOpenEvent;
  'settings:changed': SettingsSnapshot;
  /** Settings → Agents changed (an agent connected, went, stopped or continued): ask for its view again. */
  'settings:agentsChanged': null;
  'popover:state': PopoverState;
  'dialog:state': PageDialogState;
  /** What the hover preview shows, or null to clear it. */
  'preview:card': PreviewCard | null;
  'toast:show': Toast;
  /** The command bar or Peek is open over the window (true) or closed: the shell's drag regions stand down meanwhile. */
  'overlay:shown': boolean;
  /** F6 or ⇧F6 (DESIGN.md §10): move the keyboard to the next or previous region, starting from `from`. */
  'focus:region': FocusRegionEvent;
  /** The shell's trackpad gesture phases, for the chord swipe's release (DESIGN.md §6.4). */
  'gesture:phase': GesturePhase;
  /** Start renaming a chord, or choosing its icon, in the sidebar (from its menu). */
  'chord:edit': ChordEdit;
  /** Start renaming a folder in the sidebar (a new one, or from its menu). */
  'sidebar:rename': { nodeId: string };
  /**
   * Tabs about to go to the archive (Clear Today, or tidying up idle tabs), sent just before the state
   * patch that removes them: their rows leave for the footer's Archive button (DESIGN.md §6.5).
   */
  'sidebar:archived': { nodeIds: string[] };
  /** Jump to a Settings section (`shortcuts` from ⌘⌥/). */
  'settings:section': string;
  'extensions:state': ExtensionsBarState;
  /** The chords whose proxy isn't working now (#331), whenever that changes. */
  'proxy:failing': ProxyFailingChord[];
  'update:ready': UpdateReady | null;
  /** The archive gained or lost entries: the archive page lists them again. */
  'archive:changed': null;
  'archive:snapshot': ArchiveSnapshot;
  'mini:state': MiniState;
  'devtools:bar': DevtoolsBar;
  /** Main closed this opening of the overlay itself (Peek, by Esc in its page, ⌘W, or Open in Today). */
  'overlay:dismiss': { seq: number };
  /** The window is up (its shell painted): the command bar may warm itself for its first opening now. */
  'overlay:warm': null;
  /** Peek's page moved on (title, address), or its card or page area changed (the window resized, the sidebar docked). */
  'peek:state': PeekState;
  'assistant:state': AssistantView;
  /** What the message box shows of a dictation started in it, ten times a second while it listens. */
  'dictation:sign': DictationSign;
  /** Something about the speech models changed (while one is fetched, once for each megabyte). */
  'dictation:changed': SpeechModelsView;
  /** Words for the box: all of them at the cursor, more after the last ones as you talk, the whole of those as it ends, or those taken out again (you cancelled). `period`: one belongs at their end, if nothing comes after them in the box. `n`: their number, for those that come as you talk; 0 for the others. */
  'dictation:words': { text: string; how: 'all' | 'more' | 'whole' | 'back'; period: boolean; n: number };
  /** The frame changes size by its snapshot (ARCHITECTURE.md §5): pictures of the pages to show, move, then drop. */
  'frame:snapshot': FrameSnapshotEvent;
  /** An import from another browser, to the view that started it. */
  'import:progress': ImportProgress;
  /** An export of your data, to Settings. */
  'export:progress': ExportProgress;
  /** An import from a Chord file, to Settings. */
  'importFile:progress': FileImportProgress;
  /** Where sync stands, to Settings, whenever it changes. */
  'sync:status': SyncView;
  /**
   * The vault changed (locked, unlocked, a sign-in saved): Settings asks for its view again (null). `hide`: it locked,
   * so a password Settings shows goes, without asking (with the key kept, asking would open it again).
   */
  'passwords:changed': { hide: true } | null;
  /** A password import's bar, and its Undo from the window's toast. */
  'passwords:importProgress': PasswordImportProgress;
  /** Tabs in the window's chords playing media (or paused a moment ago), newest first, when that changes. */
  'media:state': NowPlaying[];
  /** The frame of the tab that plays in Chord Player changed (docked, starting, its still picture), or no tab does (null). */
  'player:state': PlayerFrame | null;
  /** A reader view's look changed: its chord's colors, its controls, reduced motion. */
  'reader:look': ReaderLook;
  /** The Effects card's site changed (or the card closed: null). */
  'effects:state': EffectsView | null;
}

/**
 * One page's picture: where it is, in the shell's CSS pixels, and its pixels
 * as `capturePage` gives them (BGRA, `width` × `height`, device pixels). The
 * shell turns them into RGBA off its main thread.
 */
export interface SnapshotPane {
  rect: Rect;
  width: number;
  height: number;
  pixels: Uint8Array;
  /**
   * Docked developer tools (DESIGN.md §7.16): `rect` is their whole frame, and
   * the picture fills it below the header Chord draws for that tab, `height` tall.
   */
  header?: { tab: string; height: number };
}

/**
 * The snapshot technique, step by step (ARCHITECTURE.md §5): `show` the
 * pictures where the pages are; `move` them to where the pages are going (the
 * frame changed; again if it changes on the way); `drop` them once the pages
 * are back.
 */
/** The `message` event's data on the shell's window when main's snapshot port arrives (`connectSnapshots`). */
export const SNAPSHOT_PORT_MESSAGE = 'chord:frame-port';

export type FrameSnapshotEvent =
  | { seq: number; phase: 'show'; panes: SnapshotPane[] }
  | { seq: number; phase: 'move'; rects: Rect[] }
  | { seq: number; phase: 'drop' };

export type InvokeChannel = keyof typeof invokeChannels;
export type EventChannel = keyof EventPayloads;
export type InvokeRequest<C extends InvokeChannel> = z.input<(typeof invokeChannels)[C]['request']>;
export type InvokeResponse<C extends InvokeChannel> = z.output<(typeof invokeChannels)[C]['response']>;
export type EventPayload<C extends EventChannel> = EventPayloads[C];

/** Largest accepted request payload, serialized (ARCHITECTURE.md §8). */
export const MAX_PAYLOAD_BYTES = 256 * 1024;

interface StateApi {
  snapshot(): Promise<StateSnapshot>;
  onPatch(listener: (event: StatePatchEvent) => void): () => void;
  dispatch(command: RendererCommand): Promise<void>;
}

/** `window.chord` in the shell. */
export interface ShellApi {
  system: {
    info(): Promise<SystemInfo>;
    onChange(listener: (info: SystemInfo) => void): () => void;
  };
  state: StateApi;
  nav: { command(action: NavAction): Promise<void> };
  sitePermissions: { open(): Promise<void> };
  overlay: { open(mode: OverlayOpen['mode'], anchor?: Rect): Promise<void> };
  downloads: DownloadsApi;
  layout: {
    anchor(rect: Rect | null): Promise<void>;
    /** Whether the command bar or Peek is open over the window. */
    onOverlay(listener: (shown: boolean) => void): () => void;
    /** Minimal mode's sidebar peek: main lifts the shell above the page while it's open. */
    peek(open: boolean): Promise<void>;
    /** While a tab is dragged, the shell sits above the page so split view's drop zones show over it. */
    lift(lifted: boolean): Promise<void>;
    /** The frame's snapshot: main's pictures of the pages while the frame changes size, and the shell's replies. */
    onSnapshot(listener: (event: FrameSnapshotEvent) => void): () => void;
    snapshot(seq: number, phase: 'shown' | 'moved'): Promise<void>;
    /**
     * Ask main for a port of its own for the snapshot's events, so pictures skip
     * the preload: it arrives as a `message` event on this window, data
     * `SNAPSHOT_PORT_MESSAGE`. Until then (and if it never does), they come
     * through `onSnapshot`.
     */
    connectSnapshots(): Promise<void>;
  };
  menu: {
    app(anchor: Rect): Promise<void>;
    tab(nodeId: string, at: { x: number; y: number }): Promise<void>;
    chord(chordId: string, at: { x: number; y: number }): Promise<void>;
    favorite(favoriteId: string, at: { x: number; y: number }): Promise<void>;
  };
  sidebar: {
    moveToChord(nodeId: string, chordId: string): Promise<void>;
    deleteFolder(nodeId: string): Promise<void>;
    onRename(listener: (event: { nodeId: string }) => void): () => void;
    /** Rows about to leave for the archive (comes before the patch that removes them). */
    onArchived(listener: (event: { nodeIds: string[] }) => void): () => void;
  };
  chords: { onEdit(listener: (edit: ChordEdit) => void): () => void };
  toasts: { onShow(listener: (toast: Toast) => void): () => void };
  gestures: { onPhase(listener: (phase: GesturePhase) => void): () => void };
  action: { run(action: CoreActionId): Promise<void> };
  /**
   * A proxy toast's Settings (#325): at the proxy it's about. `failing`/`onFailing`: the chords whose proxy isn't
   * working, for the header's sign (#331).
   */
  proxy: {
    openSettings(chordId: string | null): Promise<void>;
    failing(): Promise<ProxyFailingChord[]>;
    onFailing(listener: (failing: ProxyFailingChord[]) => void): () => void;
  };
  /** "Restart to update" from a toast or the sidebar; a downloaded update, for the sidebar's button (#893). */
  updates: { restart(): Promise<void>; ready(): Promise<UpdateReady | null>; onReady(listener: (ready: UpdateReady | null) => void): () => void; dismiss(): Promise<void> };
  /** A screenshot toast's Save and Ask about it. */
  screenshots: { act(id: string, action: 'save' | 'assistant'): Promise<void> };
  extensions: {
    state(): Promise<ExtensionsBarState>;
    onState(listener: (state: ExtensionsBarState) => void): () => void;
    activate(id: string, anchor: Rect): Promise<void>;
    menu(id: string, at: { x: number; y: number }): Promise<void>;
    install(input: string): Promise<InstallResult>;
    review(profileId: string, id: string): Promise<void>;
  };
  /** First run's "Open links in Chord?" (DESIGN.md §8.1). */
  defaultBrowser: { status(): Promise<DefaultBrowserStatus>; make(): Promise<DefaultBrowserStatus> };
  /** The assistant's panel in this window (ARCHITECTURE.md §11). */
  assistant: { view(): Promise<AssistantView>; act(action: AssistantAction): Promise<void>; onState(listener: (view: AssistantView) => void): () => void };
  /** The message box's microphone. */
  dictation: {
    /** `model`: there's none here yet. */
    act(action: DictationAction): Promise<'started' | 'busy' | 'no' | 'model' | null>;
    /** It has saved the words that came as you talk, as far as number `n`. After the save itself: it goes the same way. */
    has(n: number): Promise<void>;
    onSign(listener: (sign: DictationSign) => void): () => void;
    onWords(listener: (words: { text: string; how: 'all' | 'more' | 'whole' | 'back'; period: boolean; n: number }) => void): () => void;
    /** `now`: as they are, with nothing loaded or looked at for it. Null with nothing loaded: then none is being fetched. */
    models: SpeechModelsApi & { now(): Promise<SpeechModelsView | null> };
  };
  /** Stop a tab's share (its sidebar row shows it's sharing), or the shares of a tab that's being shared. */
  share: { stop(nodeId: string): Promise<void> };
  /** Reload a tab's page from its sidebar row. */
  tab: { reload(nodeId: string): Promise<void> };
  /** The key beside the address: a closed save card, back; and *Password updated*'s Undo. */
  passwords: { reopen(nodeId: string): Promise<void>; revert(id: string): Promise<void> };
  appLink: { toast(token: string): Promise<void> };
  /** A toast's *Reload*, after an extension was given more (#732). */
  extensionReload: { toast(token: string): Promise<void> };
  /** A tab that plays in Chord Player: back to the player, or show its page here instead; and what its frame shows. */
  player: { act(nodeId: string, action: 'show' | 'release'): Promise<void>; view(): Promise<PlayerFrame | null>; onState(listener: (frame: PlayerFrame | null) => void): () => void };
  /** The Now playing card: the window's media as main pushes it, and the card's own buttons. */
  media: {
    view(): Promise<NowPlaying[]>;
    onState(listener: (playing: NowPlaying[]) => void): () => void;
    act(nodeId: string, action: MediaAction): Promise<void>;
  };
  /** The pinned tab or folder row the pointer rests on, for its hover preview (null when it leaves). */
  preview: { hover(target: PreviewTarget): Promise<void> };
  /** Launch timing: the sidebar is ready to use, then painted. */
  perf: { shell(milestone: 'ready' | 'painted'): Promise<void> };
  /** F6's regions (DESIGN.md §10): main says where the keyboard is; the shell picks the next region. */
  focus: {
    onRegion(listener: (event: FocusRegionEvent) => void): () => void;
    move(to: 'page' | 'devtools' | 'popover' | 'shell' | 'sidebar'): Promise<void>;
  };
  /** Developer tools docked in the frame: their header's buttons and the edge between them and the page. */
  devtools: { act(action: DevtoolsAction): Promise<void> };
  /** Safe Browsing: first run's step, and the warning's two ways out. */
  safeBrowsing: {
    status(): Promise<SafeBrowsingStatus>;
    choose(on: boolean): Promise<void>;
    back(nodeId: string): Promise<void>;
    proceed(nodeId: string): Promise<void>;
  };
  /** First run's "Bring your bookmarks?" step. */
  imports: ImportApi;
}

/** Import from other browsers: first run's step and Settings → Your data (ARCHITECTURE.md §9). */
export interface ImportApi {
  sources(): Promise<ImportSource[]>;
  /** Read a profile (copies of its files, off main) and count what it holds. */
  preview(key: string): Promise<ImportPreviewResult>;
  run(key: string, choices: ImportChoices): Promise<ImportRunResult>;
  undo(importId: string): Promise<void>;
  /** macOS: open the Full Disk Access settings, for Safari. */
  openAccess(): Promise<void>;
  onProgress(listener: (progress: ImportProgress) => void): () => void;
}

/** F6 or ⇧F6: which way, where the keyboard is now, and whether a find bar or prompt shows over the page. */
export interface FocusRegionEvent {
  direction: 1 | -1;
  from: 'shell' | 'popover' | 'page' | 'devtools';
  popover: boolean;
  /** The focused pane's tab has developer tools docked beside it (a region of their own, after the page). */
  devtools: boolean;
}

interface DownloadsApi {
  run(id: string, action: DownloadAction): Promise<void>;
  openFolder(): Promise<void>;
}

/** `window.chord` in the Settings window. */
export interface SettingsApi {
  system: {
    info(): Promise<SystemInfo>;
    onChange(listener: (info: SystemInfo) => void): () => void;
  };
  settings: {
    snapshot(): Promise<SettingsSnapshot>;
    onChange(listener: (snapshot: SettingsSnapshot) => void): () => void;
    onSection(listener: (section: string) => void): () => void;
    set(patch: SettingsPatch): Promise<void>;
    theme(chordId: string, theme: ChordThemePatch): Promise<void>;
    saveTheme(theme: CustomTheme): Promise<void>;
    deleteTheme(id: string): Promise<void>;
    copyText(text: string): Promise<void>;
    /** Settings is recording a shortcut: main doesn't act on keys pressed in it until this is turned off (or it loses focus). */
    recordingShortcut(recording: boolean): Promise<void>;
    /** Keep a chord's sign-ins separate, or share them again (its tabs reload; the window offers Undo). */
    chordSignIns(chordId: string, separate: boolean): Promise<void>;
    /**
     * A chord's own proxy, or (null) the proxy for every chord. A chord sharing sign-ins gets its own with it:
     * its tabs reload, signed out, and the window offers Undo.
     */
    chordProxy(chordId: string, proxy: CoreProxySettings | null): Promise<void>;
    /** Whether Chord opens web links from other apps; `unavailable` in development builds. */
    /** Change one remembered decision for a site (null asks again), or forget the site entirely. */
    sitePermission(origin: string, permission: SitePermission, decision: 'allow' | 'block' | null): Promise<void>;
    neverSite(site: string, on: boolean): Promise<void>;
    forgetSite(origin: string): Promise<void>;
    /** A site's *Always* for a kind of link, taken back, with Undo in the window you used last (#899). */
    forgetAppLink(origin: string, kind: string): Promise<void>;
    /** Send a site's links to a chord, or (null) stop. */
    linkRoute(host: string, chordId: string | null): Promise<void>;
    defaultBrowser(): Promise<DefaultBrowserStatus>;
    /** Asks the OS to make Chord the default (on Windows, opens Settings → Default apps), then reports again. */
    makeDefaultBrowser(): Promise<DefaultBrowserStatus>;
    /** The update check's last answer, and asking again now. */
    updateStatus(): Promise<UpdateStatus>;
    checkForUpdates(): Promise<UpdateStatus>;
    /** Install the downloaded update and reopen Chord. */
    restartToUpdate(): Promise<void>;
    about(): Promise<AboutInfo>;
    /** Settings → Assistant: which providers are installed and signed in; sign in; clear all chats. */
    assistant(request: { do: 'detect' } | { do: 'signIn'; provider: AssistantProvider } | { do: 'clearAll' }): Promise<AssistantProviderInfo[]>;
    /** Settings → Agents (S18 M1d). */
    agents(request: AgentsRequest): Promise<AgentsView>;
    /** Settings → Agents' *Add to Antigravity*, and its Undo. */
    antigravity(request: AntigravityRequest): Promise<AntigravityAnswer>;
    onAgentsChange(listener: () => void): () => void;
    /** Settings → Assistant → Dictation. */
    speechModels: SpeechModelsApi;
    openUrl(url: string): Promise<void>;
    /** Settings → Privacy → Safe Browsing: available in this build, and how its lists are doing. */
    safeBrowsing(): Promise<SafeBrowsingStatus>;
    /** Settings → Privacy → Block ads and trackers: the lists on this computer. */
    adBlocking(): Promise<AdBlockingStatus>;
    retryAdBlocking(profileId: string): Promise<void>;
    /** Settings → Privacy → Proxy: the proxies that can't be set (#325), and Try again for one (null: the proxy for every chord, every session failing). */
    proxyStatus(): Promise<ProxyStatus>;
    retryProxy(owner: string | null): Promise<void>;
    /** Settings → General → Chord Player. */
    player(): Promise<PlayerStatus>;
    /** Installs Chord Player, and opens nothing; resolves once it's installed or failed. */
    installPlayer(): Promise<PlayerStatus>;
    removePlayer(): Promise<PlayerStatus>;
    /** Settings → Effects: a site dry or wet, or removed. */
    effects(change: EffectsSiteChange): Promise<void>;
  };
  extensions: {
    install(input: string): Promise<InstallResult>;
    remove(profileId: string, id: string): Promise<void>;
    options(profileId: string, id: string): Promise<void>;
    review(profileId: string, id: string): Promise<void>;
    update(): Promise<number>;
  };
  /** Settings → Your data → From another browser. */
  imports: ImportApi;
  /** Settings → Your data → Export. */
  exports: ExportApi;
  /** Settings → Your data → From a Chord file. */
  files: FileImportApi;
  /** Settings → Your data → Sync. */
  sync: SyncApi;
  /** Settings → Passwords. */
  passwords: PasswordsApi;
}

/** Settings → Passwords (docs/decisions/S17-passwords.md §9). */
interface PasswordsApi {
  view(): Promise<PasswordsView>;
  setup(passphrase: string): Promise<PasswordStepResult>;
  unlock(passphrase: string): Promise<PasswordStepResult>;
  lock(): Promise<PasswordsView>;
  keep(on: boolean, passphrase?: string): Promise<PasswordStepResult>;
  changePassphrase(current: string, next: string): Promise<PasswordStepResult>;
  reveal(id: string, passphrase?: string): Promise<PasswordRevealResult>;
  copy(id: string, passphrase?: string): Promise<PasswordRevealResult>;
  add(login: { origin: string; username: string; password: string; note: string }): Promise<PasswordStepResult>;
  edit(id: string, patch: Partial<{ origin: string; username: string; password: string; note: string }>, passphrase?: string): Promise<PasswordStepResult>;
  remove(id: string): Promise<PasswordStepResult>;
  undo(id: string): Promise<PasswordStepResult>;
  forgetNever(site: string): Promise<PasswordStepResult>;
  startOver(): Promise<PasswordsView>;
  /** Import… (a CSV): the dialog, the file read and staged, and its preview. */
  importChoose(): Promise<PasswordImportOpened>;
  importPreview(stageId: string): Promise<PasswordImportSummary | null>;
  importRun(stageId: string, choices: PasswordImportChoices, passphrase?: string): Promise<PasswordImportRun>;
  importDrop(stageId: string): Promise<void>;
  importUndo(importId: string): Promise<PasswordUndoResult>;
  /** Export… as a CSV, after the passphrase check. */
  exportCsv(passphrase?: string): Promise<PasswordExportResult>;
  exportShow(exportId: string): Promise<void>;
  /** How many are saved, without opening the vault or restarting *Lock after*. */
  count(): Promise<number>;
  onImportProgress(listener: (progress: PasswordImportProgress) => void): () => void;
  /** *Change password on the site*: opens the site's page for it in a tab. */
  changeOnSite(id: string): Promise<boolean>;
  /** `hide`: the vault locked; hide any shown password, and don't ask for the view. */
  onChange(listener: (change: { hide: true } | null) => void): () => void;
}

/** Your data's sync (Settings → Your data → Sync, docs/decisions/S15-your-data.md §8). */
interface SyncApi {
  status(): Promise<SyncView>;
  /** The system's folder picker; the folder is then the session's, by its id. */
  chooseFolder(): Promise<SyncFolderResult>;
  setup(folderId: string, passphrase: string): Promise<SyncStepResult>;
  join(folderId: string, passphrase: string): Promise<SyncStepResult>;
  choose(mode: 'synced' | 'both'): Promise<SyncStepResult>;
  unlock(passphrase: string): Promise<SyncStepResult>;
  changePassphrase(passphrase: string): Promise<SyncStepResult>;
  /** Turn off, or remove a computer: each happens when its Undo runs out. */
  off(): Promise<SyncView>;
  remove(device: string): Promise<SyncView>;
  undo(token: string): Promise<SyncView>;
  rename(name: string): Promise<SyncView>;
  pause(paused: boolean): Promise<SyncView>;
  /** The folder moved: pick where it is now. */
  relocate(): Promise<SyncStepResult>;
  /** A lost passphrase: this computer's setup in the folder under a new one. */
  startOver(passphrase: string): Promise<SyncStepResult>;
  /** Linux without a keyring: keep the key anyway, or forget it again. */
  rememberKey(on: boolean): Promise<SyncView>;
  onStatus(listener: (view: SyncView) => void): () => void;
}

/** Your data's import from a Chord file (Settings → Your data, docs/decisions/S15-your-data.md §8). */
interface FileImportApi {
  /** The system's open dialog; the file is then the session's, by its id. */
  choose(): Promise<FileChooseResult>;
  /** Read it (off main), with its passphrase if it's encrypted, and count what it would bring. */
  open(fileId: string, passphrase: string | null): Promise<FileOpenResult>;
  run(fileId: string, choices: FileImportChoices): Promise<FileRunResult>;
  undo(importId: string): Promise<void>;
  onProgress(listener: (progress: FileImportProgress) => void): () => void;
}

/** Your data's export (Settings → Your data, docs/decisions/S15-your-data.md §8). */
interface ExportApi {
  counts(): Promise<ExportCounts>;
  /** The save dialog, then the export, which goes on by itself and reports through `onProgress`. */
  run(request: ExportRequest): Promise<ExportRunResult>;
  /** The saved file, selected in the system's file manager. */
  show(exportId: string): Promise<void>;
  onProgress(listener: (progress: ExportProgress) => void): () => void;
}

/** `window.chord` in a mini window's bar. */
export interface MiniApi {
  system: {
    info(): Promise<SystemInfo>;
    onChange(listener: (info: SystemInfo) => void): () => void;
  };
  mini: {
    state(): Promise<MiniState>;
    onState(listener: (state: MiniState) => void): () => void;
    promote(): Promise<void>;
    chooseChord(anchor: Rect): Promise<void>;
    sitePermissions(anchor: Rect): Promise<void>;
    copyLink(): Promise<void>;
  };
}

/** `window.chord` in the card over a page that asks something (#240). */
export interface PageDialogApi {
  system: {
    info(): Promise<SystemInfo>;
    onChange(listener: (info: SystemInfo) => void): () => void;
  };
  dialog: {
    state(): Promise<PageDialogState>;
    onState(listener: (state: PageDialogState) => void): () => void;
    drawn(id: number): Promise<void>;
    answer(id: number, answer: { ok: boolean; text: string; stop: boolean }): Promise<void>;
    /** A mini window's app-link card's answer (#904). */
    appLink(id: number, open: boolean): Promise<void>;
  };
}

/** `window.chord` in the bar of a tab's developer tools in a window of their own (DESIGN.md §7.16). */
export interface DevtoolsBarApi {
  system: {
    info(): Promise<SystemInfo>;
    onChange(listener: (info: SystemInfo) => void): () => void;
  };
  devtools: {
    bar(): Promise<DevtoolsBar>;
    onBar(listener: (bar: DevtoolsBar) => void): () => void;
    /** Put them back in the window, beside the tab's page. */
    dock(): Promise<void>;
  };
}

/** `window.chord` on the archive page. */
export interface ArchiveApi {
  system: {
    info(): Promise<SystemInfo>;
    onChange(listener: (info: SystemInfo) => void): () => void;
  };
  archive: {
    snapshot(): Promise<ArchiveSnapshot>;
    onSnapshot(listener: (snapshot: ArchiveSnapshot) => void): () => void;
    list(query: string, limit: number): Promise<ArchiveList>;
    onChange(listener: () => void): () => void;
    restore(archiveId: string): Promise<void>;
    remove(archiveId: string): Promise<void>;
  };
}

/** `window.chord` in a reader view. */
export interface ReaderApi {
  system: {
    info(): Promise<SystemInfo>;
    onChange(listener: (info: SystemInfo) => void): () => void;
  };
  reader: {
    page(): Promise<ReaderPage>;
    look(): Promise<ReaderLook>;
    onLook(listener: (look: ReaderLook) => void): () => void;
    ready(): Promise<void>;
    set(patch: z.input<typeof ReaderSettingsPatch>): Promise<void>;
    close(): Promise<void>;
  };
}

/** `window.chord` in the hover-preview view. */
export interface PreviewApi {
  system: {
    info(): Promise<SystemInfo>;
    onChange(listener: (info: SystemInfo) => void): () => void;
  };
  preview: {
    onCard(listener: (card: PreviewCard | null) => void): () => void;
    /** The card's size; 0 × 0 hides the view. */
    size(width: number, height: number): Promise<void>;
  };
}

/** `window.chord` in the popover (find bar, permission prompts). */
export interface PopoverApi {
  system: {
    info(): Promise<SystemInfo>;
    onChange(listener: (info: SystemInfo) => void): () => void;
  };
  popover: {
    state(): Promise<PopoverState>;
    onState(listener: (state: PopoverState) => void): () => void;
    size(width: number, height: number): Promise<void>;
  };
  find: {
    query(text: string, forward: boolean): Promise<void>;
    close(): Promise<void>;
  };
  permission: { respond(id: number, decision: 'allow' | 'block' | 'dismiss'): Promise<void> };
  sitePermissions: {
    set(origin: string, permission: SitePermission, decision: 'allow' | 'block' | null): Promise<void>;
    close(): Promise<void>;
    openSettings(): Promise<void>;
  };
  appLink: { respond(id: number, open: boolean, always?: boolean): Promise<void> };
  extensionAdd: { respond(id: number, answer: 'add' | 'cancel' | 'store'): Promise<void> };
  extensionUpdate: { respond(id: number, update: boolean): Promise<void> };
  extensionAsk: { respond(id: number, allow: boolean): Promise<void>; seen(id: number): Promise<void> };
  /** The screen-share picker: a source to share (or SYSTEM_SHARE_SOURCE, the system's picker), or null to cancel. */
  share: { respond(id: number, sourceId: string | null, audio: boolean): Promise<void> };
  /** A sign-in box: a username and password, or null to cancel. */
  auth: {
    /** What was typed, or a saved sign-in by its place in the box's `accounts`, or null to cancel; `remember` saves what was typed once it works. */
    respond(id: number, credentials: { username: string; password: string } | { account: number; username: string } | null, remember?: boolean): Promise<void>;
    unlock(id: number): Promise<void>;
  };
  /** Choosing a passkey: one the prompt offered, or null to decline. */
  passkey: { respond(id: number, credentialId: string | null): Promise<void> };
  /** The connect card (S18 M1d). */
  agents: { respond(id: string, answer: 'deny' | 'once' | 'always' | 'show'): Promise<void> };
  /** Unlock passwords: the passphrase, or null to cancel. The menu under a field, and the save card. */
  passwords: {
    unlock(id: number, passphrase: string | null, keep: boolean): Promise<void>;
    choose(id: number, index: number): Promise<void>;
    /** The menu's ↻: another generated password. */
    regenerate(id: number): Promise<void>;
    card(id: number, action: 'save' | 'never' | 'close' | 'hold' | 'release' | 'new' | 'delete' | 'code', details?: { username?: string; passphrase?: string; account?: number }): Promise<void>;
    reveal(id: number): Promise<{ password: string } | null>;
  };
  /** The one-time offer: turn Safe Browsing on, or not now (either way it isn't offered again). */
  safeBrowsing: { choose(on: boolean): Promise<void> };
  /** The DRM notice: open the page in another browser or Chord Player (installing it first), or not now. */
  drm: { open(browser: OtherBrowserId): Promise<void>; dismiss(): Promise<void>; player(action: 'install' | 'open' | 'retry'): Promise<void> };
  /** The Effects card: its site's Effects as main pushes them, and its changes. */
  effects: { view(): Promise<EffectsView | null>; onState(listener: (view: EffectsView | null) => void): () => void; act(action: z.input<typeof EffectsAction>): Promise<void> };
}

/** `window.chord` in the command bar overlay. */
export interface OverlayApi {
  system: {
    info(): Promise<SystemInfo>;
    onChange(listener: (info: SystemInfo) => void): () => void;
  };
  state: StateApi;
  overlay: {
    onOpen(listener: (event: OverlayOpenEvent) => void): () => void;
    /** Main closed an opening itself: forget it, so it never shows again. */
    onDismiss(listener: (seq: number) => void): () => void;
    /** The window's launch is over: warming up for the first opening won't slow it down. */
    onWarm(listener: () => void): () => void;
    /** `dismissed`: Esc or a click outside, so the keyboard goes back where it was. */
    close(seq: number, dismissed?: boolean): Promise<void>;
    /** Listening now: main may open the command bar. */
    ready(): Promise<void>;
    /** The chosen row would open this page: connect to its server ahead of Enter. */
    preconnect(url: string): Promise<void>;
  };
  action: { run(action: CoreActionId): Promise<void> };
  downloads: DownloadsApi;
  history: {
    search(query: string): Promise<HistorySearch>;
    choose(text: string, destination: string, address?: string): Promise<void>;
  };
  extensions: {
    state(): Promise<ExtensionsBarState>;
    activate(id: string, anchor: Rect): Promise<void>;
    manage(): Promise<void>;
  };
  search: {
    /** What the engine suggests for the text; a newer call cancels an older one. */
    suggest(query: string, engine?: SearchEngineId): Promise<string[]>;
    /** Search by a pasted image, in a new tab (front or behind) or the current one. */
    image(engine: 'google' | 'bing', image: { bytes: Uint8Array<ArrayBuffer>; width: number; height: number; originalWidth: number; originalHeight: number }, where: 'current' | 'front' | 'background'): Promise<void>;
  };
  archive: { restore(archiveId: string): Promise<void> };
  /** Peek's chrome: its page's title and address as they change, "Open in Today", and moving its card. */
  peek: {
    onState(listener: (state: PeekState) => void): () => void;
    expand(): Promise<void>;
    /** The card's new box (null: back home); resolves with the card as main placed it, or null with no Peek open. */
    move(card: Rect | null): Promise<Rect | null>;
  };
  /** @chats: assistant chats by their words, and opening one; and asking about a pasted image. */
  assistant: {
    search(query: string): Promise<AssistantHit[]>;
    open(chordId: string, threadId: string): Promise<void>;
    ask(text: string, image: { bytes: Uint8Array<ArrayBuffer>; thumb: Uint8Array<ArrayBuffer>; width: number; height: number }): Promise<void>;
  };
  /** Taking a screenshot (capture mode). */
  capture: {
    hover(x: number, y: number): Promise<CaptureHit | null>;
    step(to: 'parent' | 'child'): Promise<CaptureHit | null>;
    take(choice: ScreenshotChoice): Promise<void>;
    scroll(x: number, y: number, deltaX: number, deltaY: number): Promise<void>;
    /** Picking for Effects: hide the element under the pointer. */
    hide(): Promise<{ label: string } | null>;
  };
  /** The recent screenshots, in the downloads panel. */
  screenshots: {
    list(): Promise<ScreenshotItem[]>;
    act(id: string, action: 'copy' | 'save' | 'delete' | 'assistant'): Promise<void>;
    clear(): Promise<void>;
  };
}
