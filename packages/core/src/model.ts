/**
 * Chord's domain model (ARCHITECTURE.md §6–7). Plain serializable data: the
 * main process owns the authoritative copy, renderers mirror it via patches,
 * and chord-data persists everything except `live` and `closed` (the archive
 * keeps closed tabs in its own table).
 */
import { emptyNodes, type NodeBuckets } from './nodes';
import { DEFAULT_DEVTOOLS, type DevtoolsPlace, type DevtoolsSettings } from './devtools';
import type { ExtensionAgreement } from './extension-access';
import type { AssistantKeep, AssistantProvider, AssistantScope } from './assistant';
import type { DictationKind } from './dictation';
import type { ImportRecord } from './import';
import { DEFAULT_READER, type ReaderSettings } from './reader';
import { DEFAULT_PASSWORD_SETTINGS, type PasswordSettings } from './passwords';
import type { ProxySettings } from './proxy';
import type { PageThreat, ThreatKind } from './safe-browsing';
import type { ActionId, ShortcutOverrides } from './shortcuts';

export type ChordId = string;
export type NodeId = string;
export type WindowId = string;
export type ProfileId = string;

/**
 * The sign-ins every chord shares, unless it keeps its own ("Keep sign-ins
 * separate" gives it a profile of its own: ARCHITECTURE.md §6, Profiles).
 */
export const DEFAULT_PROFILE: ProfileId = 'default';

/** A private window's sign-ins: one per window, in memory only, gone when the window closes. */
export const privateProfileId = (windowId: WindowId): ProfileId => `private-${windowId}`;
export const isPrivateProfile = (profileId: ProfileId): boolean => profileId.startsWith('private-');
/** The private window a private profile belongs to. */
export const privateWindowOf = (profileId: ProfileId): WindowId => profileId.slice('private-'.length);

/** An id as records from sync, import and export may hold one: letters, digits, `-` and `_`, at most 64. */
export const isId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v);

/**
 * A profile id (`isId`: letters, digits, `-`, `_`) as a partition's name, one-to-one and already in lower case (#315):
 * `_` → `__`, an upper-case letter → `_` and its lower case. Electron keeps `persist:<name>` in a folder named in lower
 * case on every platform, so `Work` and `work` would otherwise share one. An id with neither (all of Chord's own:
 * uuidv7 and `default`) is unchanged. migrations.ts' 25 spells the same in SQL; a test holds them to each other.
 * Extensions' folders are named the same way (#319).
 */
export const profileFolderName = (profileId: ProfileId): string => profileId.replace(/[A-Z_]/g, (c) => (c === '_' ? '__' : `_${c.toLowerCase()}`));

/**
 * The Electron session partition that holds a profile's cookies, storage and
 * cache. A private window's has no `persist:` prefix, so Electron keeps it in
 * memory only.
 */
export const profilePartition = (profileId: ProfileId): string =>
  profileId === DEFAULT_PROFILE ? 'persist:default' : isPrivateProfile(profileId) ? `chord-${profileId}` : `persist:p-${profileFolderName(profileId)}`;

export interface Oklch {
  l: number;
  c: number;
  h: number;
}

export interface ChordThemeSpec {
  stops: Oklch[];
  grain: number;
  /** `auto` follows Settings → Appearance → Color scheme. */
  appearance: 'light' | 'dark' | 'auto';
  /** The library theme this came from (`preset:dusk`, or a custom theme's id), so editing it updates the chord. */
  themeId?: string | null;
}

/** A theme the person made (or imported), in Settings → Appearance. */
export interface CustomTheme {
  id: string;
  name: string;
  stops: Oklch[];
  grain: number;
}

export type ColorScheme = 'system' | 'light' | 'dark';

/** The sizes Chord's own interface comes in (DESIGN.md §10: 90–150%), as zoom factors. */
export const UI_SCALES = [0.9, 1, 1.1, 1.25, 1.5] as const;
export type UiScale = (typeof UI_SCALES)[number];
export const isUiScale = (value: unknown): value is UiScale => UI_SCALES.includes(value as UiScale);

/** Settings → Appearance → Interface, each 0–1 with 0.5 the default. */
export interface InterfaceSettings {
  contrast: number;
  /** How much color covers the window material ("Window tint"). */
  glass: number;
}

/** A set of tabs with its own color: what other browsers call a space. */
export interface Chord {
  id: ChordId;
  profileId: ProfileId;
  name: string;
  /** Emoji, a symbol name, or a single letter. */
  icon: string;
  theme: ChordThemeSpec;
  rank: string;
  createdAt: number;
  /** A private window's own chord: only that window sees it, and nothing of it is ever saved. */
  private?: boolean;
  /**
   * An outside agent's chord (S18): its own tabs, with the sign-ins of the window where the user let it in.
   * Kept in memory only, never in the chord switcher: the sidebar shows it as a section below your chord.
   */
  agent?: { name: string };
  /** A private window's chord only: sites its page menu turned ad blocking off for, on top of Settings' list, forgotten with the window. */
  blockingOff?: string[];
  /**
   * A proxy of its own (ARCHITECTURE.md §9, Proxies); absent, it uses
   * Settings' proxy for every chord. Only a chord that keeps its own sign-ins
   * has one: Electron sets proxies per session.
   */
  proxy?: ProxySettings;
}

/** How a private window's chord looks: quiet graphite, always dark. */
export const PRIVATE_CHORD_THEME: ChordThemeSpec = { stops: [{ l: 0.72, c: 0.015, h: 260 }], grain: 0.2, appearance: 'dark' };

export type Section = 'pinned' | 'today';

export interface TabNode {
  kind: 'tab';
  id: NodeId;
  chordId: ChordId;
  section: Section;
  parentId: NodeId | null;
  rank: string;
  url: string;
  title: string;
  /** The pinned "home" URL; null for Today tabs. */
  pinnedUrl: string | null;
  customTitle: string | null;
  /** Small data: URL for the site icon, or null for the monogram fallback. */
  favicon: string | null;
  lastActiveAt: number;
  createdAt: number;
  /** You muted it: its page stays silent through sleep and restarts until you unmute it. */
  muted?: boolean;
  /**
   * A popup's tab whose page a site opened with limits (a sandboxed frame or page, #598, #601): a fresh page here would
   * drop them. Absent on every other tab, and on one whose page answered clean. It never syncs and isn't exported.
   */
  sandbox?: TabSandbox;
}

/**
 * #601: what's known of a sandboxed popup's tab. `pending` from its making till its page first answers (so it never
 * sleeps meanwhile); `marked` once it answered sandboxed, or not at all, for good. The loosest seen on the original's
 * pages, for its page to be made again with (#601 PR 2, `sandboxPolicy`): `opaque` if every page was (no
 * `allow-same-origin`); `scripts` if any page ran them, read script-free (#609 r1, B1), and absent while no page has
 * said (no answer: made with scripts off). A tab with one never gets a fresh page of its own (main's `ensure`): it's made again sandboxed, or
 * Chord's frame says why.
 */
export type TabSandbox = { state: 'pending' } | { state: 'marked'; opaque: boolean; scripts?: boolean };

/** A stored `sandbox` read back (chord.db, an archive), or undefined for none. Anything unreadable is the strictest mark. */
export function tabSandboxOf(v: unknown): TabSandbox | undefined {
  if (v === null || v === undefined) return undefined;
  const o = typeof v === 'object' ? (v as Record<string, unknown>) : {};
  if (o['state'] === 'pending') return { state: 'pending' };
  return { state: 'marked', opaque: o['opaque'] !== false, ...(typeof o['scripts'] === 'boolean' ? { scripts: o['scripts'] } : {}) };
}

/** The limits a marked tab's page is made again with (#601 PR 2): the frame's `sandbox` flags, and whether scripts run. */
export interface SandboxPolicy {
  /** No `allow-same-origin`: the page's origin is opaque. */
  opaque: boolean;
  /** Scripts run (`allow-scripts`); with none, the page is made with JavaScript off. */
  scripts: boolean;
  /** `allow-forms`: only with scripts as the original showed them (#601 plan v2's nit). */
  forms: boolean;
}

/**
 * A mark's policy. What the original showed, if it said: its origin, its scripts, and forms only with scripts (a known
 * widening: a scripted original without `allow-forms` is made with it). Whatever wasn't seen is the strictest, as
 * opaque is (#617 r1, the planner's call): a tab still pending (Chord closed before its page said), or marked with no
 * answer about its scripts, is made opaque, with scripts off and no forms. So unknown is never same-origin, and never
 * scripts on, whatever the mark says of its origin: a property of the policy itself (Fable's S1).
 */
export function sandboxPolicy(mark: TabSandbox): SandboxPolicy {
  if (mark.state === 'pending' || mark.scripts === undefined) return { opaque: true, scripts: false, forms: false };
  return { opaque: mark.opaque, scripts: mark.scripts, forms: mark.scripts };
}

/** Two marks of one original together: the loosest each part was seen (#601's review, B2). */
export function looserMark(a: TabSandbox, b: TabSandbox): TabSandbox {
  if (a.state === 'pending') return b;
  if (b.state === 'pending') return a;
  const scripts = a.scripts === true || b.scripts === true ? true : a.scripts === false || b.scripts === false ? false : undefined;
  return { state: 'marked', opaque: a.opaque && b.opaque, ...(scripts === undefined ? {} : { scripts }) };
}

export interface FolderNode {
  kind: 'folder';
  id: NodeId;
  chordId: ChordId;
  section: 'pinned';
  parentId: NodeId | null;
  rank: string;
  title: string;
  collapsed: boolean;
  createdAt: number;
}

/** Panes side by side (`row`) or stacked (`column`). */
export type SplitDirection = 'row' | 'column';

/**
 * A split view (DESIGN.md §7.9, §8.4): 2–4 tabs shown together, saved as one
 * unit in Pinned or Today. Its tabs are its children (their `parentId` is the
 * split), in pane order; `sizes` are their shares of the frame, in the same
 * order, summing to 1.
 */
export interface SplitNode {
  kind: 'split';
  id: NodeId;
  chordId: ChordId;
  section: Section;
  parentId: NodeId | null;
  rank: string;
  direction: SplitDirection;
  sizes: number[];
  createdAt: number;
}

export type SidebarNode = TabNode | FolderNode | SplitNode;

/** Split view's limits (DESIGN.md §7.9): up to 4 panes, none narrower than 320 px, 8 px apart. */
export const SPLIT = { maxPanes: 4, minPane: 320, gap: 8 } as const;

/**
 * A site in the Favorites row at the top of the sidebar (ROADMAP.md Q5):
 * shared by every chord, or one chord's own (`chordId`). Opening one switches
 * to a tab already showing that site in the current chord, or opens it there.
 * A chord's row is the shared ones and its own, in one order (`rank`).
 */
export interface Favorite {
  id: string;
  url: string;
  title: string;
  favicon: string | null;
  rank: string;
  createdAt: number;
  /** Only in this chord's row. Absent: in every chord's. */
  chordId?: ChordId;
}

/** The most favorites in one chord's row (the shared ones and its own); the row wraps well before this. */
export const MAX_FAVORITES = 48;

/** The sidebar's width range (DESIGN.md §3.1): resizable, with a detent at the default. */
export const SIDEBAR_WIDTH = { default: 248, min: 200, max: 400, detent: 8 } as const;

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
}

export interface WindowModel {
  id: WindowId;
  activeChordId: ChordId;
  /** The tab shown for each chord, so switching back lands where you were. */
  activeTab: Record<ChordId, NodeId | null>;
  sidebar: 'docked' | 'collapsed';
  /** The docked sidebar's width, within SIDEBAR_WIDTH. */
  sidebarWidth: number;
  bounds: Bounds | null;
  /** A private window: it shows only its own chord, and Chord forgets it when it closes. */
  private?: boolean;
  /**
   * An agent's tab this window shows over its own chord's (S18): its chord and tab stay as they were, and showing
   * any other tab or chord lets it go. Never saved.
   */
  agentTab?: NodeId;
}

/** Engine state that is shown but never persisted. */
/** Why the page didn't load: Chromium's net error code and the address it was loading. */
export interface LoadError {
  code: number;
  url: string;
}

/** An agent's tab, while the agent works on it or is held (S18): what its bar says. Null: no bar. */
export interface AgentLive {
  /** The agent's name, as it gives it. */
  name: string;
  chordId: ChordId;
  /**
   * Working: a call runs on the tab. Paused: you're using the tab. Stopped: you pressed Stop. Shared: a tab of
   * yours you shared with the agent (M1e; `chordId` is then its chord's, or '' while it has none).
   */
  state: 'working' | 'paused' | 'stopped' | 'shared';
  /** Working (M2c): what it's doing now, after its name (core's barDoing: `is clicking “Start a return”`). */
  doing?: string;
  /** Working, with a card of its up (a site's, M2c): the bar says it's waiting for you. */
  waiting?: boolean;
}

export interface LiveTab {
  /** An agent's tab while it works or is held (S18); null otherwise. */
  agent: AgentLive | null;
  loading: boolean;
  /**
   * Its page waits for its session (its proxy, its chord's rules) and nothing of it has loaded: its spinner shows over
   * its icon too, as it would on a tab with none (a tab held for its proxy, Carbon's SF4 on #331).
   */
  waitingForSession?: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  audible: boolean;
  crashed: boolean;
  /** The main frame failed to load; the frame shows why instead of a blank page. */
  error: LoadError | null;
  /** Chord popped the page's video out into picture-in-picture (auto PiP, ARCHITECTURE.md §9). */
  pip: boolean;
  /** The page is sharing your screen, a window or a tab (getDisplayMedia, ARCHITECTURE.md §9). */
  sharing: boolean;
  /** A page is sharing this tab (picked in Chord's picker): it never sleeps, and stays painting off screen. */
  shared: boolean;
  /** Safe Browsing suspects the page (or a frame in it): the frame shows a warning instead (ARCHITECTURE.md §14.5). */
  threat: PageThreat | null;
  /** The page reads as an article: the address offers reader view (ARCHITECTURE.md §9). */
  readable: boolean;
  /** The tab shows its article in reader view, over its page. */
  reader: boolean;
  /** Its service plays in Chord Player instead (ARCHITECTURE.md §9): the frame says so, with a way back. */
  player: boolean;
  /**
   * The count the page gave itself (the Badging API, as an app's icon shows unread messages):
   * a number, 'dot' for one without a number, or null. Null when counts are hidden for its site.
   */
  badge: number | 'dot' | null;
  /** A save card you closed can come back (S17 §9): the key beside the address, while what was typed lasts. */
  passwordOffer?: boolean;
  /**
   * Effects on its page's site (ARCHITECTURE.md §9): applied (`wet`), kept but
   * not applied (`dry`, the site's switch or the one for everywhere), or none.
   */
  effects: 'wet' | 'dry' | null;
  /** The tab's developer tools are open: docked beside its page, or in a window of their own (DESIGN.md §7.16). */
  devtools: DevtoolsPlace | null;
  /** #601: a sandboxed popup's tab Chord won't make a fresh page for: the frame says why instead. */
  sandboxBlocked?: boolean;
  /** Its page waits for your answer to an `alert`, a `confirm` or a `prompt` (#240): its row says so until you look, and it never sleeps. */
  asking?: boolean;
}

type DownloadState = 'progressing' | 'paused' | 'completed' | 'cancelled' | 'interrupted';

/** A file being or having been downloaded (ARCHITECTURE.md §9). */
export interface Download {
  id: string;
  url: string;
  filename: string;
  /** Where it's saved; empty until the engine has picked a path. */
  path: string;
  mime: string;
  state: DownloadState;
  received: number;
  /** 0 when the server didn't say. */
  total: number;
  /** Bytes per second while progressing. */
  speed: number;
  startedAt: number;
  endedAt: number | null;
  /** Started in this private window: listed only there, never saved, and forgotten when it closes (the file stays). */
  privateWindow?: WindowId;
  /**
   * Safe Browsing suspects where it came from: Chord holds it, paused, until
   * you keep or delete it. Never saved: a held download comes back as interrupted.
   */
  threat?: ThreatKind;
}

/** What the downloads panel can do with one download. `keep` and `discard` answer a held one. */
export type DownloadAction = 'open' | 'show' | 'pause' | 'resume' | 'cancel' | 'retry' | 'remove' | 'keep' | 'discard';

/** A Chrome extension installed in a profile (ARCHITECTURE.md §12). */
export interface InstalledExtension {
  /** 32 letters a–p; for the Chrome Web Store, the store's ID. */
  id: string;
  profileId: string;
  name: string;
  version: string;
  /** `store`: from the Chrome Web Store, verified and kept up to date. `unpacked`: a folder loaded for development. */
  source: 'store' | 'unpacked';
  /** The unpacked folder it loads from. */
  path: string;
  /**
   * The version the extension was last told it was installed or updated to
   * (`runtime.onInstalled`); null until it has been told once. Electron skips
   * Chrome's install step, so Chord does this itself.
   */
  notifiedVersion: string | null;
  /**
   * The version whose declarativeNetRequest rulesets Chord has set, as its manifest says (#686: Electron skips that step of
   * Chrome's too). Set once a version: within one, which are on is the extension's own, but for
   * - `owed`: still to turn on, as Chromium refused them, or setting them didn't finish;
   * - `restore`: an update of this version is under way, and changes what's on by the extension's ID. Should this version load
   *   again (the update failed, or Chord was killed), exactly these go back on, and any `owed`;
   * - `unasked`: update checks in a row that couldn't find out what's on, and left the update for the next.
   */
  rulesets?: { version: string; owed: string[]; restore?: string[]; unasked?: number };
  /** What you agreed to its having, and an update that waits for you (#591; extension-access.ts). With none, nothing. */
  access?: ExtensionAgreement;
  /** Its button shows in the sidebar's extensions shelf (or the title bar); every install starts pinned. */
  pinned: boolean;
  installedAt: number;
  updatedAt: number;
}

/** Where extension buttons go (DESIGN.md §3): the sidebar's shelf, or the title bar. */
export type ExtensionButtons = 'sidebar' | 'titleBar';

/** Installed extensions are keyed by profile and ID: the same extension can be in two profiles. */
export const extensionKey = (profileId: string, id: string): string => `${profileId}:${id}`;

/** Permissions a site has to ask for (ARCHITECTURE.md §9). Camera and microphone are separate decisions. */
export type SitePermission = 'camera' | 'microphone' | 'location' | 'notifications' | 'clipboard-read' | 'window-management';
export type PermissionDecision = 'allow' | 'block';
/** Remembered decisions, by site origin. */
export type SitePermissions = Record<string, Partial<Record<SitePermission, PermissionDecision>>>;

/**
 * A site's *Always* for one kind of link (#899, S22's always.md): that link opens this app with no card. This computer's own: never
 * synced, exported or imported, as the apps are this computer's.
 */
export interface AppLinkAlways {
  /** The app's name and its path, as the system gave them when *Always* was chosen. Another app for the kind of link: the card again. */
  program: string;
  path: string;
  at: number;
}
/** By site origin, then kind of link (`zoommtg`). One app each. */
export type AppLinksAlways = Record<string, Record<string, AppLinkAlways>>;

export interface ClosedTab {
  node: TabNode;
  windowId: WindowId;
  closedAt: number;
  /** Its entry in the archive, which keeps it (with its back/forward history) after this session; null for Chord's own pages. */
  archiveId: string | null;
}

/** Why a tab went to the archive: you closed it, cleared Today, or it sat unused (ARCHITECTURE.md §7). */
export type ArchiveReason = 'auto' | 'closed' | 'cleared';

/** A Today tab in the archive: enough to show it, search it and bring it back. */
export interface ArchivedTab {
  id: string;
  chordId: ChordId;
  url: string;
  title: string;
  favicon: string | null;
  reason: ArchiveReason;
  archivedAt: number;
  /** #601: a sandboxed popup's tab, archived: restored, it's still one. */
  sandbox?: TabSandbox;
}

/** Settings → General → "Archive tabs after": how long a Today tab may sit unused. */
export type ArchiveAfter = '12h' | '24h' | '7d' | '30d' | 'never';

export type SearchEngineId = 'google' | 'duckduckgo' | 'bing' | 'brave' | 'kagi' | 'ecosia';

/** Settings → Motion (DESIGN.md §6.8). Off means instant: no animation is created at all. */
export interface MotionSettings {
  /** Honor the OS "reduce motion" preference. */
  followSystem: boolean;
  /** The ⌘L address morph and the ⌘T panel entrance. */
  commandBar: boolean;
  /** Switching chords. */
  chordSlide: boolean;
  /** Pin, archive, reorder, drop settle, close collapse. */
  tabMoves: boolean;
  /** Collapse and dock, peek, folders. */
  sidebar: boolean;
  /** The theme crossfade between chords. */
  colorBlend: boolean;
}

export interface Settings {
  searchEngine: SearchEngineId;
  motion: MotionSettings;
  /** Light, dark, or the computer's setting; also what web pages see as their color scheme. */
  colorScheme: ColorScheme;
  interface: InterfaceSettings;
  /** Chord's sidebar, bars, menus and Settings at this size (Settings → Appearance). Pages keep their own zoom. */
  uiScale: UiScale;
  themes: CustomTheme[];
  extensionButtons: ExtensionButtons;
  /** Searches from the engine while typing in the command bar (ROADMAP Q4: on, with a switch). Typed addresses never go out. */
  searchSuggestions: boolean;
  /** Installed builds ask GitHub Releases once a day whether a newer Chord is out; nothing installs by itself. */
  checkForUpdates: boolean;
  /**
   * Outside agents (Claude Code, Codex) may connect to Chord through `chord mcp` (docs/decisions/S18-agent-mcp.md):
   * on, Chord serves its local endpoint; off (the default), nothing is served and nothing is written.
   * Development builds only until Settings → Agents (S18 M1d); packaged builds ignore it.
   */
  agentsEnabled: boolean;
  /** Outside agents you've let in for good (the connect card's *Always allow*), each with the sign-ins it uses. */
  agentsAllowed: AgentAllowance[];
  /** New chords keep their own sign-ins (a profile of their own) instead of sharing everyone's. */
  separateSignIns: boolean;
  /** First run is done (DESIGN.md §8.1). Only a brand-new profile starts without it. */
  onboarded: boolean;
  /** Today tabs unused this long go to the archive. */
  archiveAfter: ArchiveAfter;
  /** Background tabs unused for an hour (sooner on battery or low memory) free their memory, and wake when shown again. */
  sleepTabs: boolean;
  /** A playing video pops out into a floating window when you switch away from its tab (ARCHITECTURE.md §9). Off by default. */
  autoPip: boolean;
  /** The one-time switch-off of `autoPip`, when its default became off (2026-10-25), is done: profiles from before get it once. */
  autoPipDefaultOff: boolean;
  /** Hovering a pinned tab or folder shows a preview; pinned pages are kept as small pictures in `<userData>/Captures/` (DESIGN.md §7.6). */
  pagePreviews: boolean;
  /** Presenting mode collapses each window's sidebar, and docks it again when it ends (ARCHITECTURE.md §9). */
  presentingHidesSidebar: boolean;
  /** Minimal mode: pointing at the window's left edge, or resting on the sidebar button, shows the hidden sidebar over the page (DESIGN.md §3.3). Off unless you turn it on. */
  sidebarPeek: boolean;
  /** Hovering a tab's sidebar row shows a reload button beside its × (DESIGN.md §7.2). On unless you turn it off. */
  tabReloadButton: boolean;
  /** Windows and Linux, sidebar showing: Back, Forward and Reload sit at the sidebar header's right edge, beside the top strip's address, not beside the sidebar button (DESIGN.md §3.2). On unless you turn it off. */
  navButtonsByAddress: boolean;
  /** Recent screenshots are kept in `<userData>/Screenshots/` for the downloads panel's list (DESIGN.md §7.12); off deletes them. */
  keepScreenshots: boolean;
  /** Your changes to the keyboard shortcuts (Settings → Keyboard shortcuts); actions not listed keep the registry's keys. */
  shortcuts: ShortcutOverrides;
  spellcheck: SpellcheckSettings;
  /**
   * Chord itself never contacts Google (docs/decisions/S10-google-free.md): a
   * non-Google search engine (so its suggestions aren't Google's either),
   * spelling only with dictionaries already downloaded, and no background
   * Web Store update checks. Pages you visit can still load from Google.
   */
  googleFree: boolean;
  /**
   * Safe Browsing (ARCHITECTURE.md §14.5): warnings before suspected phishing
   * and malware sites and downloads, from Google's lists. Off in Google-free
   * mode, and never on before its notice was shown.
   */
  safeBrowsing: boolean;
  /** Safe Browsing's notice has been shown and answered (first run, the one-time offer, or Settings). */
  safeBrowsingAsked: boolean;
  /** Ad and tracker blocking (ARCHITECTURE.md §9, decision D5): on by default, in every chord and private window. */
  adBlocking: AdBlockingSettings;
  tabCounts: TabCountsSettings;
  /** The assistant, the chat panel (ARCHITECTURE.md §11). */
  assistant: AssistantSettings;
  /** Where links from other apps open (Chord as the default browser): a mini window, or a new tab. */
  externalLinks: ExternalLinks;
  /** The mini window's size, as you last left it; null until you resize one (DESIGN.md §7.9). */
  miniWindowSize: { width: number; height: number } | null;
  /** Reader view's text size, line width, colors and font, the same on every page (DESIGN.md §7.11). */
  reader: ReaderSettings;
  /** Effects (ARCHITECTURE.md §9): the Dry/Wet switch for every site at once. */
  effects: EffectsSettings;
  /** Developer tools: the side and size docked ones take, and whether new ones open in a window (DESIGN.md §7.16). */
  devtools: DevtoolsSettings;
  /**
   * The proxy for every chord (Settings → Privacy → Proxy): private windows'
   * and Chord's own requests too, and every chord without one of its own.
   * The system's, as Electron does by default, unless you choose another.
   */
  proxy: ProxySettings;
  /** Settings → Your data → Export: *Encrypt with a passphrase*, remembered for next time (the passphrase never is). */
  encryptExports: boolean;
  /** Chord's own passwords (docs/decisions/S17-passwords.md): the switch, when the vault locks, and each chord's own (on despite an extension, or off by hand). */
  passwords: PasswordSettings;
}

/** Settings → Effects: dry everywhere keeps every site's Effects and applies none; each site keeps its own switch too. */
interface EffectsSettings {
  wet: boolean;
}

export type ExternalLinks = 'mini' | 'tab';

/**
 * A link route (from Crest): links to this site, from other apps or typed in
 * the command bar, open in this chord. `host` matches itself and its
 * subdomains (`github.com` covers `gist.github.com`).
 */
export interface LinkRoute {
  /** The site it covers, as `routeKey` gives it: a host, and maybe a path (`github.com/acme`). */
  host: string;
  chordId: ChordId;
  createdAt: number;
}

/** What Google-free mode searches with until you pick another (any engine but Google). */
export const GOOGLE_FREE_ENGINE: SearchEngineId = 'duckduckgo';

/** Settings → Privacy → Block ads and trackers, and the sites it's off for. */
/** Counts on tabs: the number a page shows on an installed web app's icon (ARCHITECTURE.md §9). */
export interface TabCountsSettings {
  enabled: boolean;
  /** Hosts whose counts don't show (`mail.google.com`), subdomains included. */
  offSites: string[];
}

interface AdBlockingSettings {
  enabled: boolean;
  /** Sites (registrable domains, `nytimes.com`) where nothing is blocked, subdomains included. */
  offSites: string[];
}

/** Spelling in text fields (ARCHITECTURE.md §9). */
export interface SpellcheckSettings {
  enabled: boolean;
  /** A dictionary language like `en-US` (Windows and Linux); null follows the system. macOS always uses its own. */
  language: string | null;
}

/**
 * An outside agent let in for good (S18 M1d): by the name it gives and the program that started it (both
 * hints, never proof: S18 §3), with the sign-ins of the window that allowed it. If those sign-ins are gone,
 * Chord asks again.
 */
export interface AgentAllowance {
  name: string;
  /** The executable that started `chord mcp` (claude.exe, codex.exe…). Never empty: without it nothing is kept (name alone matches nothing). */
  parent: string;
  profileId: ProfileId;
  allowedAt: number;
  lastUsedAt: number;
  /**
   * Sites it may act on without asking (S18 M2c, the site card's *Always on this site*): registrable domains, newest
   * last, at most AGENT_ACT_SITES_MAX (the oldest go). Settings → Agents lists them, each with Remove.
   */
  actSites?: string[];
}

/** At most this many sites an agent may act on without asking. */
export const AGENT_ACT_SITES_MAX = 100;

/** At most this many agents allowed for good. */
export const AGENTS_ALLOWED_MAX = 50;

/** A list as saved or sent, kept to what an allowance can be. */
/** An allowance's sites, kept to what a site can be: a host-like name (a registrable domain, or an address with its port), once each, the newest kept. */
function actSitesOf(value: unknown): { actSites?: string[] } {
  if (!Array.isArray(value)) return {};
  // As a site is written now (core's normalHost, loginSite): lowercase, without a fully qualified name's trailing dot
  // (an older one kept with it would never match again).
  const sites = [...new Set(value.filter((s): s is string => typeof s === 'string' && /^[a-z0-9.:[\]-]{1,253}$/i.test(s)).map((s) => s.toLowerCase().replace(/\.+(?=$|:)/, '')).filter(Boolean))];
  return sites.length ? { actSites: sites.slice(-AGENT_ACT_SITES_MAX) } : {};
}

export function cleanAgentsAllowed(value: unknown): AgentAllowance[] {
  if (!Array.isArray(value)) return [];
  const out: AgentAllowance[] = [];
  for (const item of value.slice(0, AGENTS_ALLOWED_MAX * 4)) {
    if (!item || typeof item !== 'object') continue;
    const a = item as Record<string, unknown>;
    if (typeof a['name'] !== 'string' || !a['name'].trim() || typeof a['profileId'] !== 'string' || !a['profileId']) continue;
    // Who started it is what an allowance matches on: one without it would match by name alone.
    if (typeof a['parent'] !== 'string' || !a['parent'].trim()) continue;
    const time = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
    out.push({
      name: a['name'].trim().slice(0, 60),
      parent: a['parent'].slice(0, 1000),
      profileId: a['profileId'].slice(0, 100),
      allowedAt: time(a['allowedAt']),
      lastUsedAt: time(a['lastUsedAt']),
      ...actSitesOf(a['actSites']),
    });
  }
  if (out.length <= AGENTS_ALLOWED_MAX) return out;
  // Over the cap: the ones used longest ago go, the rest keep their order.
  const keep = new Set([...out].sort((x, y) => y.lastUsedAt - x.lastUsedAt).slice(0, AGENTS_ALLOWED_MAX));
  return out.filter((a) => keep.has(a));
}

interface AssistantSettings {
  /** Off removes the panel, its button, shortcut and menu items; nothing is ever spawned. */
  enabled: boolean;
  /** Chosen in Setup; null until then. */
  provider: AssistantProvider | null;
  /** The provider's model alias or id; null uses its default. */
  model: string | null;
  /**
   * Models on this computer, with Ollama (S21): off until you turn it on, and never on from another computer or a file. Off,
   * Chord doesn't ask Ollama anything but while Setup or Settings → Assistant shows what's here, and `provider` is never it.
   */
  localModels: boolean;
  keep: AssistantKeep;
  /** What new threads may read without asking. */
  scope: AssistantScope;
  /**
   * Settings' "Nothing": the assistant reads no pages at all, whatever a chat's scope.
   * Its sessions get no tools, and nothing can be attached (ARCHITECTURE.md §11.3).
   */
  readsNothing: boolean;
  /** Sites the assistant may never read or have attached (origins). */
  neverSites: string[];
  /** Chords where the assistant is off. */
  offChords: string[];
  /** Codex may make images when asked (its own image tool, on the user's plan). */
  codexImages: boolean;
  /**
   * The assistant clicks and types in the tab on screen when you ask (S18 M2e: Settings → Assistant's *Click and type
   * on pages*, on by default). Off: it gets no acting tools. Stays on this computer.
   */
  acting: boolean;
  /** Sites you said *Always on this site* for (registrable domains), the newest last, at most AGENT_ACT_SITES_MAX. Stays on this computer. */
  actSites: string[];
  /** The message box has a microphone (S21: *Dictate messages*). */
  dictate: boolean;
  /** How dictation writes (S21), once you've chosen; null is what suits this computer. Stays on it. */
  dictation: DictationKind | null;
  /** What you dictate is tidied as it ends (spoken.ts): *um* left out, prices and web addresses written as people do. */
  tidyDictation: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  searchEngine: 'google',
  motion: { followSystem: true, commandBar: true, chordSlide: true, tabMoves: true, sidebar: true, colorBlend: true },
  colorScheme: 'system',
  interface: { contrast: 0.5, glass: 0.5 },
  uiScale: 1,
  themes: [],
  extensionButtons: 'sidebar',
  searchSuggestions: true,
  checkForUpdates: true,
  agentsEnabled: false,
  agentsAllowed: [],
  separateSignIns: false,
  onboarded: true,
  archiveAfter: '12h',
  sleepTabs: true,
  autoPip: false,
  autoPipDefaultOff: true,
  pagePreviews: true,
  presentingHidesSidebar: false,
  sidebarPeek: false,
  tabReloadButton: true,
  navButtonsByAddress: true,
  keepScreenshots: true,
  spellcheck: { enabled: true, language: null },
  shortcuts: {},
  googleFree: false,
  // Off until its notice has been seen: first run shows it (and turns it on), older profiles get a one-time offer.
  safeBrowsing: false,
  safeBrowsingAsked: false,
  adBlocking: { enabled: true, offSites: [] },
  tabCounts: { enabled: true, offSites: [] },
  assistant: { enabled: true, provider: null, model: null, localModels: false, keep: 'forever', scope: 'ask', readsNothing: false, neverSites: [], offChords: [], codexImages: true, acting: true, actSites: [], dictate: true, dictation: null, tidyDictation: true },
  externalLinks: 'mini',
  miniWindowSize: null,
  reader: DEFAULT_READER,
  effects: { wet: true },
  devtools: DEFAULT_DEVTOOLS,
  proxy: { mode: 'system', server: null, pac: null },
  // Plain by default (S15 §3): a forgotten passphrase is a worse failure for a backup than a file someone else might read.
  encryptExports: false,
  passwords: DEFAULT_PASSWORD_SETTINGS,
};

/** A fresh copy of the defaults (State is frozen by Immer, so nothing may share these objects). */
export const defaultSettings = (): Settings => ({
  ...DEFAULT_SETTINGS,
  motion: { ...DEFAULT_SETTINGS.motion },
  interface: { ...DEFAULT_SETTINGS.interface },
  themes: [],
  agentsAllowed: [],
  spellcheck: { ...DEFAULT_SETTINGS.spellcheck },
  shortcuts: {},
  adBlocking: { ...DEFAULT_SETTINGS.adBlocking, offSites: [] },
  tabCounts: { ...DEFAULT_SETTINGS.tabCounts, offSites: [] },
  assistant: { ...DEFAULT_SETTINGS.assistant, neverSites: [], offChords: [] },
  reader: { ...DEFAULT_SETTINGS.reader },
  effects: { ...DEFAULT_SETTINGS.effects },
  devtools: { ...DEFAULT_SETTINGS.devtools },
  proxy: { mode: 'system', server: null, pac: null },
  passwords: { ...DEFAULT_SETTINGS.passwords, onChords: [], offChords: [] },
});

/**
 * Whether an animation runs: its switch is on, and the OS isn't asking for
 * reduced motion (unless the user chose to ignore that). Off means instant.
 */
export function motionEnabled(settings: Settings, gate: Exclude<keyof MotionSettings, 'followSystem'>, osReducedMotion: boolean): boolean {
  return settings.motion[gate] && !(settings.motion.followSystem && osReducedMotion);
}

/** A partial change to settings; nested groups merge. */
export interface SettingsPatch {
  searchEngine?: SearchEngineId;
  motion?: Partial<MotionSettings>;
  colorScheme?: ColorScheme;
  interface?: Partial<InterfaceSettings>;
  uiScale?: UiScale;
  extensionButtons?: ExtensionButtons;
  searchSuggestions?: boolean;
  checkForUpdates?: boolean;
  agentsEnabled?: boolean;
  /** The whole new list (main's: the connect card adds, Settings → Agents removes). */
  agentsAllowed?: AgentAllowance[];
  separateSignIns?: boolean;
  onboarded?: boolean;
  archiveAfter?: ArchiveAfter;
  sleepTabs?: boolean;
  autoPip?: boolean;
  autoPipDefaultOff?: boolean;
  pagePreviews?: boolean;
  presentingHidesSidebar?: boolean;
  sidebarPeek?: boolean;
  tabReloadButton?: boolean;
  navButtonsByAddress?: boolean;
  keepScreenshots?: boolean;
  spellcheck?: Partial<SpellcheckSettings>;
  externalLinks?: ExternalLinks;
  miniWindowSize?: { width: number; height: number } | null;
  googleFree?: boolean;
  /** Ignored while Google-free mode is on. Turning it on counts as having seen its notice. */
  safeBrowsing?: boolean;
  safeBrowsingAsked?: boolean;
  /** `offSites` is the whole new list; entries that aren't sites are dropped. */
  adBlocking?: Partial<AdBlockingSettings>;
  /** `offSites` is the whole new list; entries that aren't hosts are dropped. */
  tabCounts?: Partial<TabCountsSettings>;
  /** Per action: its whole new list of keys, or null to go back to the registry's. */
  shortcuts?: Partial<Record<ActionId, readonly string[] | null>>;
  assistant?: Partial<AssistantSettings>;
  reader?: Partial<ReaderSettings>;
  effects?: Partial<EffectsSettings>;
  /** Sizes are clamped to their side's minimum and DEVTOOLS.max. */
  devtools?: Partial<DevtoolsSettings>;
  /** The whole new proxy for every chord; one that can't be used (core's cleanProxy) is ignored. */
  proxy?: ProxySettings;
  encryptExports?: boolean;
  /** `onChords` and `offChords` are each the whole new list. */
  passwords?: Partial<PasswordSettings>;
}

/**
 * Why presenting mode is on (ARCHITECTURE.md §9): a page in Chord is sharing
 * something (`share`, it ends with the last share), or you turned it on
 * (`you`: the switch or its shortcut, for when another app shares Chord).
 */
export type Presenting = 'share' | 'you';

export interface State {
  /** Increments on every change, so mirrors can detect gaps. */
  version: number;
  settings: Settings;
  sitePermissions: SitePermissions;
  /** Links a site opens in an app with no card (#899). Never a private window's: those are main's, in memory. */
  appLinksAlways: AppLinksAlways;
  downloads: Record<string, Download>;
  /** By `extensionKey(profileId, id)`. */
  extensions: Record<string, InstalledExtension>;
  /** Extensions removed this session, newest first, for Undo (not persisted). */
  removedExtensions: InstalledExtension[];
  chords: Record<ChordId, Chord>;
  /** In buckets by ID (nodes.ts): read and change them through `nodeOf`, `nodeList`, `setNode` and `deleteNode`. */
  nodes: NodeBuckets;
  windows: Record<WindowId, WindowModel>;
  live: Record<NodeId, LiveTab>;
  /**
   * Tabs you closed (or cleared) this session, newest first, for ⌘⇧T. They're
   * in the archive too; this keeps their exact place in the sidebar.
   */
  closed: ClosedTab[];
  /** Chords deleted this session, with their tabs, for Undo (newest first; not persisted). */
  deletedChords: DeletedChord[];
  /**
   * Chords sync took away this session (another computer deleted them, or they made way for the synced setup), with
   * their tabs and what moved out of them, for the toast's Undo (newest first; not persisted). Apart from
   * deletedChords, so deleting chords here never pushes one out.
   */
  syncUndo: DeletedChord[];
  /** The Favorites: shared by every chord, or one chord's own. */
  favorites: Record<string, Favorite>;
  /** Folders deleted this session, with what was in them, for Undo (newest first; not persisted). */
  deletedFolders: DeletedFolder[];
  /** Page zoom you chose for a site, by host (1 isn't stored). Shared by every chord, like permissions. */
  siteZoom: Record<string, number>;
  /** Link routes, by host. */
  linkRoutes: Record<string, LinkRoute>;
  /** What each import from another browser added this session, for its Undo (not persisted). */
  imports: Record<string, ImportRecord>;
  /** Presenting mode, and why it's on; null when off. Hides what's private while something is shared (not persisted). */
  presenting: Presenting | null;
  /** Chord windows a page is sharing, as a window or on a shared screen: their edge is tinted (not persisted). */
  sharedWindows: WindowId[];
  /**
   * Outside agents let in now (S18 M1e; not persisted): a tab can be shared only while there's one, so the tab menu
   * and the command bar offer it only then. Always 0 in a build without Agents.
   */
  agentsLetIn: number;
}

interface DeletedFolder {
  folder: FolderNode;
  /** Everything that was inside, at any depth. */
  nodes: SidebarNode[];
  deletedAt: number;
}

interface DeletedChord {
  chord: Chord;
  nodes: SidebarNode[];
  deletedAt: number;
  /** What moved out of it to another chord's Today as it went (sync, S15 §13), as it was: Undo puts it back. */
  moved?: SidebarNode[];
  /** Sync's: which entry it is, for the toast that offers its Undo. */
  id?: string;
  /** Sync took some of its pinned tabs and folders away, not the chord (another computer deleted them): Undo puts them back in it. */
  nodesOnly?: boolean;
  /** Its own Favorites, which went with it: Undo puts them back. */
  favorites?: Favorite[];
}

export const emptyState = (): State => ({
  version: 0,
  settings: defaultSettings(),
  sitePermissions: {},
  appLinksAlways: {},
  downloads: {},
  extensions: {},
  removedExtensions: [],
  chords: {},
  nodes: emptyNodes(),
  windows: {},
  live: {},
  closed: [],
  deletedChords: [],
  syncUndo: [],
  favorites: {},
  deletedFolders: [],
  siteZoom: {},
  linkRoutes: {},
  imports: {},
  presenting: null,
  sharedWindows: [],
  agentsLetIn: 0,
});

export const IDLE_LIVE: LiveTab = { agent: null, loading: false, canGoBack: false, canGoForward: false, audible: false, crashed: false, error: null, pip: false, sharing: false, shared: false, threat: null, readable: false, reader: false, player: false, badge: null, effects: null, devtools: null };

/** Page zoom Chord remembers per site: Chromium's own range. */
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 5;
