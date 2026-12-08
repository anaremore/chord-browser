/**
 * The orchestrator: owns windows, runs reducer effects against real views,
 * broadcasts patches to renderer mirrors, and carries out keyboard actions.
 */
import {
  ARCHIVE_URL,
  type ImageSearchEngine,
  activeTab,
  duplicateTab,
  markedCopy,
  activeTabId,
  blockingOffSites,
  blockingSite,
  children,
  chordsFor,
  countShows,
  DEFAULT_PROFILE,
  DEFAULT_READER,
  hostOf,
  isBlockingOff,
  isCrossSite,
  effectsHost,
  isInternalUrl,
  agentChords,
  isAgentChord,
  isPrivateChord,
  passwordsOnIn,
  isPrivateProfile,
  privateWindowOf,
  proxyLabel,
  sameProxy,
  keycapFor,
  markdownLink,
  mediaVisibleTo,
  motionEnabled,
  READER_SIZES,
  reopenableIndex,
  routeFor,
  routeHost,
  shareableTabs,
  shownTabs,
  favoriteFits,
  sortedChords,
  splitMembers,
  splitOf,
  stepOf,
  SPLIT,
  findShortcut,
  tabsInOrder,
  openedTab,
  uuidv7,
  nodeOf,
  nodeList,
  patchTouchesNode,
  type ActionId,
  type PermissionDecision,
  type SitePermission,
  type ArchiveReason,
  type Command,
  type Effect,
  IDLE_LIVE,
  type LiveTab,
  type PageThreat,
  type SavedEffects,
  type NodeId,
  type ProxySettings,
  type State,
  type TabNode,
  type WindowId,
  type ChordId,
  type TabSandbox,
  zoomStep,
} from '@chord/core';
import type { ArchiveEntry, HistoryEvent, NavState } from '@chord/data';
import { GesturePhases } from './gesture-phases';
import type { MenuRefusal } from './menu-open';
import type { AgentConnectCard, AgentSiteCard, AgentStepCard, ArchiveSnapshot, DevtoolsAction, DrmNotice, GesturePhase, MediaAction, NowPlaying, OtherBrowserId, PageDialogState, PopoverState, PreviewTarget, ReaderLook, Rect, SettingsSnapshot, SitePermissionsCard, SyncView, Toast, UpdateReady } from '@chord/ipc';
import { THEME_VARS, type KeyReport, type Theme } from '@chord/player-protocol';
import { createChordTheme, durations, hexToRgb, rgbToOklch, size } from '@chord/tokens';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { app, BaseWindow, BrowserWindow, clipboard, Menu, nativeTheme, screen, webContents, webFrameMain, type Session, type WebContents, type WebContentsView } from 'electron';
import { AutoPip } from './auto-pip';
import { placeOnDisplays } from './bounds';
import { buildActs } from './assistant/preview';
import { attachContextMenu } from './context-menu';
import { clicksTheTab, isAgentInput, usesTheTab } from './control/input';
import { DevTools, toggleDevtoolsWindow } from './devtools';
import { DrmNotices, drmServiceFor, findBrowsers, launchEnv } from './drm';
import { Effects } from './effects/service';
import { CHECK_WAIT_MS } from './player/install-state';
import type { PlayerInstaller } from './player/installer';
import { ChordPlayer, type ChordPlayerDeps } from './player/service';
import { imageSearchRequest, type SearchImage } from './image-search';
import { Extensions } from './extensions';
import type { WebStore } from './extensions/webstore';
import { FindInPage } from './find';
import { send } from './ipc';
import { PageDialogCards, placePopupCard, windowCardDeps } from './page-dialog-card';
import { UpdatePrompt } from './update-prompt';
import { closedBy, type UsedPage } from './closed-by';
import { LeaveGuard } from './leave-guard';
import { extensionAmong, leavingPages, PageDialogs, startsAfresh, type DialogCard } from './page-dialogs';
import { lastGestureIn, watchGestures } from './popup-cap';
import { noteUserTab, userTabCatching } from './control/user-watch';
import { yourLoadStarting } from './control/frame-sends';
import { closeLeasedPage, closesThroughMain, pageGoing, pageGoingClosed } from './control/leased-close';
import { attachShortcuts, takenByChord, watchYourHands, type KeyboardHandlers } from './keyboard';
import { setShortcutOverrides, shortcutOverrides } from './shortcut-overrides';
import { IdleKeeper, keptAwake, type IdleTiming } from './idle';
import { MiniWindows } from './mini-window';
import { MediaWatcher } from './media';
import { liveOf, Peeks } from './peek';
import type { Going } from './agents/chords';
import { noLongerShared, sharesEnded } from './agents/shares';
import { AgentPages } from './agents/agent-pages';
import { buildAgentTabMenu, buildAppMenu, buildChordMenu, buildFavoriteMenu, buildFolderMenu, buildSplitMenu, buildTabMenu, OPTIONS_MENU_WIDTH, type AgentShareMenu } from './menu';
import { AppLinks, type AppLinksDeps } from './app-links/broker';
import { handedOver } from './load-gate';
import type { PermissionBroker } from './permissions';
import { Previews } from './previews';
import { unaskedLoad } from './own-loads';
import { Readers, type ReaderLinkTarget } from './reader/service';
import type { Verdict } from './safe-browsing/database';
import { SafeBrowsingGuard, type GuardDeps } from './safe-browsing/guard';
import type { ScreenShareBroker } from './screen-share';
import { type AuthBroker, UpdateUndos } from './http-auth';
import type { PasskeyBroker } from './passkeys';
import type { PasswordService } from './passwords/service';
import { PasswordAssist, type AssistVault } from './passwords/assist';
import { popoverSender } from './passwords/senders';
import type { PasswordDetector } from './passwords/detector';
import type { Screenshots } from './screenshots/service';
import { HistorySaver } from './history-saver';
import { SiteZoom, zoomHost } from './site-zoom';
import { spellcheckLanguages } from './spellcheck';
import { elsewhere, type OtherKind, type OtherWindow } from './other-windows';
import { DIALOG_WORLD, runInWorld } from './page-world';
import { platform, setUiScale, systemInfo, uiScale } from './platform';
import { SettingsWindow } from './settings-window';
import { Store, type Change } from './store';
import { madeBy, TabManager, type AgentHeld } from './tabs';
import { pageOf } from './view-page';
import { AppWindow, createUiView, hwndOf } from './window';

/** Histories of tabs archived this session, kept in memory so ⌘⇧T doesn't wait on the database. */
const MAX_REMEMBERED_HISTORIES = 100;
/** The command bar connects to the same server ahead of Enter at most this often (`preconnect`). */
const PRECONNECT_EVERY_MS = 10_000;
/** In the world page dialogs and leaving a page go on in, at once, loaded or not (page-world.ts). */
const inDialogWorld = (contents: WebContents, code: string): Promise<unknown> => runInWorld(contents, DIALOG_WORLD, code);
/** How long the installer, or the last window, takes to quit Chord once you've said it may. */
const QUITS_WITHIN_MS = 10_000;
/** What closes an open Peek, or shows another tab in its place. */
const ENDS_PEEK = /^(address\.edit|tab\.(new|close|reopen|next|previous|recentNext|recentPrevious)|app\.history|effects\.(open|site|hide)|page\.viewSource|split\.(with|focusNext|focusPrevious)|chord\.(next|previous|goto\d))$/;

/** Whether two addresses share an origin (a pinned tab that left its site shows ↩). Unparseable counts as the same. */
function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return true;
  }
}

export interface BrowserOptions {
  initial: State;
  uiSession: Session;
  profileSession(profileId: string): Session;
  /** The profile whose session this is, if it's one made already (never makes one). */
  profileOf(session: Session): string | undefined;
  /** Answers permission requests; connected here once the store exists. */
  permissions: PermissionBroker;
  /** The programs links open (#712): the system's. */
  programs: Pick<AppLinksDeps, 'own' | 'nameOf' | 'iconOf' | 'open' | 'pathOf' | 'home'>;
  /** Where visits, page titles and archived tabs go (chord-data). */
  history(event: HistoryEvent): void;
  /** Reads from chord-data's archive: one entry, or the newest archived for some reasons. */
  archive: { entry(which: { archiveId: string } | { reasons: ArchiveReason[] }): Promise<ArchiveEntry | null> };
  /** When idle tabs are archived and put to sleep. */
  idle: IdleTiming;
  /** The computer is low on memory: tabs sleep sooner (idle.ts). */
  memoryLow(): boolean;
  /** The computer is on battery: tabs sleep sooner (idle.ts) and Now playing reads less often (media.ts). */
  onBattery(): boolean;
  /** Answers getDisplayMedia with Chord's picker; connected here once the store exists. */
  screenShare: ScreenShareBroker;
  /** Answers sites and proxies that ask for a username and password; connected here once the store exists. */
  httpAuth: AuthBroker;
  /** Screenshots (DESIGN.md §7.12): capture mode, the clipboard, Save and the recent list. */
  screenshots: Screenshots;
  /** Chooses a passkey when an authenticator holds several for a site; connected here once the store exists. */
  passkeys: PasskeyBroker;
  /** Chord's own passwords: the unlock card each window's popover may show, and what the menu under a field and the save cards ask. */
  passwords: Pick<PasswordService, 'unlockPromptFor' | 'windowClosed' | 'httpAccountsFor' | 'httpPasswordFor' | 'revertUpdate'> & AssistVault;
  /** The password detector (S17): a tab's page is the only one its agent's channels answer. */
  passwordDetector: PasswordDetector;
  /** Persistence hook: every change, after it's applied. */
  onChange?(change: Change): void;
  /** A window was made, its shell not loaded yet. */
  windowMade?(w: AppWindow): void;
  /** A Chord window came to the front (sync looks at its folder then, S15 §6). */
  windowFocused?(): void;
  /** A Chord window lost the focus (sync's watch, on Windows, follows whether any is in front). */
  windowBlurred?(): void;
  /** Open tabs' back/forward histories as chord-data saved them, by node id. */
  histories?: Record<string, NavState>;
  /** Save an open tab's back/forward history (never a private window's). */
  saveHistory(nodeId: NodeId, nav: NavState | null): void;
  /** What's been dispatched so far is on the disk: false if it can't be written now. */
  saved(): Promise<boolean>;
  /** A private window closed: drop its session (cookies, storage, cache) and anything kept for it. */
  releaseProfile(profileId: string): void;
  /**
   * What a session's next request waits for while its proxy is being set (ARCHITECTURE.md §9, Proxies);
   * null, almost always, when it's in place. Pages wait for it before they load.
   */
  proxyReady(session: Session): Promise<void> | null;
  /**
   * The session developer tools load in (DESIGN.md §7.16): Chord's own,
   * persistent one, or with a profile id an in-memory one of its own: a
   * private window's, or a chord's with its own proxy (through it). Never a profile's.
   */
  devtoolsSession(profileId: string | null): Session;
  /** Safe Browsing (ARCHITECTURE.md §14.5): checks pages while it's on, and whether to offer turning it on. */
  safeBrowsing: {
    enabled(): boolean;
    check(urls: string[]): Promise<Verdict>;
    /** The one-time offer applies: available, never asked, not in Google-free mode. */
    offer(): boolean;
  };
  /** Ad and tracker blocking (ARCHITECTURE.md §9): each page's element hiding, which profile a page's session is, and when a change is in. */
  adBlocking: {
    attachPage(contents: WebContents): void;
    profileOf(contents: WebContents): string | undefined;
    settled(): Promise<void>;
  };
  /** Chord Player (ARCHITECTURE.md §9): its installer, how to start it, and what to do once it's gone. */
  player: {
    installer: PlayerInstaller;
    host: ChordPlayerDeps['host'];
    /** Windows: the window-owner helper, so the player plays in the tab (player/dock.ts); null: a window of its own. */
    dockHelper: string | null;
    /** The player quit: with no windows left (Windows, Linux), Chord quits too. */
    closed(): void;
  };
  /** Effects (ARCHITECTURE.md §9): every saved site, how to save one, and the sanitizer's worker as built. */
  effects: {
    saved: readonly SavedEffects[];
    persist(host: string, site: SavedEffects | null, fromSync?: boolean): void;
    workerPath: string;
  };
  /** Chrome extensions (ARCHITECTURE.md §12). */
  extensions: {
    /** Where Web Store extensions are unpacked. */
    root: string;
    /** The extension library's preload, as built. */
    preloadPath: string;
    /** The worker that verifies and unpacks Web Store packages, as built. */
    unpackWorkerPath: string;
    webStore: WebStore;
    /** Development and tests only: the key packages must be signed with instead of the Web Store's. */
    publisherKeyHash?: string;
    /** Tests only: how long pages may wait for their content scripts. */
    scriptsLimitMs?: number | undefined;
  };
}

/** Trackpad scroll phases forwarded to the shell, for the chord swipe. */

export class Browser {
  readonly store: Store;
  readonly tabs: TabManager;
  /** Open tabs' histories, saved so a restart or a crash brings them back where they were. */
  private readonly histories: HistorySaver;
  readonly extensions: Extensions;
  /** Safe Browsing's warnings: which pages show one, "Back to safety" and "Visit anyway". */
  readonly safeBrowsing: SafeBrowsingGuard;
  /** Links that open another program: who asked, the card, and the opening (#712). */
  readonly appLinks: AppLinks;

  get screenshots(): Screenshots {
    return this.options.screenshots;
  }
  private readonly windows = new Map<WindowId, AppWindow>();
  private readonly finders = new Map<WindowId, FindInPage>();
  /** The last popover state sent to each window, so unchanged state isn't re-sent on every engine event. */
  private readonly popoverSent = new Map<WindowId, string>();
  /** Per-window open Site permissions card: the origin it was opened for (clears when the tab changes origin). */
  private readonly sitePermissionsOpen = new Map<WindowId, string>();
  /** The same, for each window's menu view (the menu under a field). */
  private readonly menuSent = new Map<WindowId, string>();
  /** When the command bar last had each server connected ahead of Enter, by profile and origin (`preconnect`). */
  private readonly preconnected = new Map<string, number>();
  /** Tabs playing media, for the Now playing cards (DESIGN.md §7.10), and what each window's card was last sent. */
  readonly media: MediaWatcher;
  private readonly drm: DrmNotices;
  /** Chord Player: the DRM notice's first offer, the tab it plays for, its card entry (ARCHITECTURE.md §9). */
  readonly player: ChordPlayer;
  /** A popover refresh for when a young Chord Player check stops holding the DRM notice back. */
  private playerWait: ReturnType<typeof setTimeout> | null = null;
  private readonly mediaSent = new Map<WindowId, string>();
  /** Chord's passwords in the page (S17 §9): the menu under a field, filling, and the save cards. */
  readonly passwordAssist: PasswordAssist;
  /** Each tab's page, to its tab: the menu and the save cards are a tab's. */
  private readonly tabOfPage = new WeakMap<WebContents, NodeId>();
  /** The boxes asking for the keyboard that you've left, in any window (window-boxes.ts). */
  private readonly leftBoxes = new Set<string>();
  /** Pages that were ever an outside agent's (S18), until they're gone (#921 r1). */
  private readonly agentPages = new AgentPages();
  /** The browser window used most recently: menus, Settings and links from Settings act on it. */
  private lastWindowId: WindowId | null = null;
  private settingsWindow: SettingsWindow | null = null;
  private recent: { windowId: WindowId; order: NodeId[]; index: number } | null = null;
  readonly idle: IdleKeeper;
  /** The assistant (set once main has it): the panel's toggle and window bookkeeping. */
  assistant: { act(windowId: WindowId, action: { do: 'toggle' }): Promise<void>; forgetWindow(windowId: WindowId): void } | null = null;
  /** Some window shows an agent's bar (S18): syncAgentBars has bars to take down even once no agent is left. */
  private agentBars = false;
  /** An outside agent's connect card for a window (S18 M1d). Set by main once there's an agent service. */
  agentCardFor: ((windowId: WindowId) => AgentConnectCard | AgentSiteCard | AgentStepCard | null) | null = null;

  /** This build has dictation (S21). Set by main. */
  hasDictation = false;

  get settingsContents(): WebContents | undefined {
    return this.settingsWindow?.view.webContents;
  }

  /** Settings → Agents asks for its view again (an agent connected, went, stopped or continued). */
  agentsChanged(): void {
    const contents = this.settingsWindow?.view.webContents;
    if (contents && !contents.isDestroyed()) send(contents, 'settings:agentsChanged', null);
  }

  /** A window closed: an agent's connect card in it moves on (S18 M1d). Set by main. */
  agentWindowClosed: ((windowId: WindowId) => void) | null = null;
  /**
   * Sharing a tab with an outside agent (S18 M1e): the key, the command bar and the tab menu's item toggle it
   * (`agentId`: the menu's chosen agent; else the one that called last). Set by main while Agents is on.
   */
  agentShare: ((windowId: WindowId, nodeId: NodeId, agentId?: string) => void) | null = null;
  /** The tab menu's item for a tab: whom it can be shared with, or whom it's shared with now; null for none. Set by main. */
  agentShareMenu: ((nodeId: NodeId) => AgentShareMenu | null) | null = null;
  /** #548 r2: every tab shared with an agent now, and with whom (its name): a sign-ins change's toast says which ended. */
  agentShares: (() => ReadonlyMap<string, string>) | null = null;
  /** Whether any tab is shared with an agent now (its bar). Set by main. */
  agentSharing: (() => boolean) | null = null;
  /** The agents' tabs at full speed for their session (#358: AgentChords.fullSpeedTabs), parked off screen; set with the agents. */
  agentFullSpeedTabs: (() => NodeId[]) | null = null;
  /** Whether one tab runs at full speed (AgentChords.isFullSpeed, O(1)): the idle keeper asks for every tab (round 2 of #361). */
  agentIsFullSpeed: ((nodeId: NodeId) => boolean) | null = null;

  /** Which agent tabs run at full speed changed (#358): they're parked, or let go, now. */
  agentSpeedChanged(): void {
    this.syncParking();
  }
  /** A normal window came to the front: a connect card waiting for one shows there (S18). */
  agentWindowFocused: ((windowId: WindowId) => void) | null = null;

  /** Every window's popover again (the agents' connect cards changed). */
  refreshPopovers(): void {
    this.syncPopovers();
  }

  /** Ctrl+. / ⌘. (S18): stop every outside agent and every assistant reply. Set by main. */
  stopAll: (() => void) | null = null;
  /** What pages of yours ask (`alert`, `confirm`, `prompt`), and the card over each (#240). */
  private readonly dialogCards: PageDialogCards;
  /** A mini window's app-link card (#904): its own view, where its page dialogs go too. */
  private readonly appLinkCards: PageDialogCards;
  private readonly appLinkCardOf = new Map<NodeId, DialogCard>();
  private readonly pageDialogs: PageDialogs;
  /** Leaving a page with unsaved changes (#144). */
  private readonly leaveGuard: LeaveGuard;
  /** You said, or needn't be asked, that everything may go: till then, for the quit that follows. */
  private mayGoUntil = 0;
  /** How often Ctrl was let go, for Ctrl+Tab. */
  private controlUps = 0;
  /** A popup window's page, and the tab it's from. */
  private readonly popupOpener = new WeakMap<WebContents, NodeId>();
  /** Pages that are all of a window of their own: a website's popup, an extension's. */
  private readonly ownWindows = new WeakMap<WebContents, BrowserWindow>();
  /** Tabs whose page waits for your answer, by that page (its view may be gone as it ends). */
  private readonly askingTabs = new WeakMap<WebContents, NodeId>();
  /** An outside agent's tab's page was made (S18): main/agents wires it (the typing pause, leaving without asking). */
  agentContents: ((contents: WebContents, nodeId: NodeId) => void) | null = null;
  /** Something an agent's tab held or refused (a dialog, a file picker, a popup, a download), for the agent. */
  agentHeld: ((nodeId: NodeId, what: AgentHeld, detail: string, from?: string) => void) | null = null;
  /**
   * Chord's own buttons, keys or menus are about to reload or move this page (S18 M2e-1): if it's an agent's tab, you
   * take it over (agents/chords.ts' takeOverPage). Never called for a page navigating itself. Set by main.
   */
  userNavigates: ((contents: WebContents, going?: Going) => void) | null = null;
  /** The assistant has a bar up over a tab of yours (S18 M2e-2a): the bars are kept in step for it too (Neon's B8 on #147). */
  assistantBars = false;
  /** Your key or click in a tab's page (never input Chord sends): the assistant stops acting there (S18 M2e-2a). Set by main. */
  userInput: ((nodeId: NodeId, why: string) => void) | null = null;
  /** #635: your key or click in a popup window (not a tab): it may be a window of an acted tab's group. Set by main. */
  userWindowInput: ((contents: WebContents) => void) | null = null;
  /** What's on screen changed outside the store (Peek, a window minimized): the assistant checks its acting. Set by main. */
  screenChanged: (() => void) | null = null;
  /** The assistant's panel width (DESIGN.md §3: 380, 320–560). */
  readonly assistantWidth = size.assistantWidth;

  /** A window by id (the assistant acts in the window a message came from). */
  window(id: WindowId): AppWindow | undefined {
    return this.windows.get(id);
  }

  get allWindows(): AppWindow[] {
    return [...this.windows.values()];
  }
  private readonly autoPip: AutoPip;
  /** Hover previews for pinned tabs and folders, and the pictures behind them (DESIGN.md §7.6). */
  private readonly previews: Previews;
  /** Effects (DESIGN.md §7.15): per-site styles, the card, the picker, and asking the assistant. */
  readonly effects: Effects;
  private readonly siteZoom: SiteZoom;
  private readonly archivedHistory = new Map<string, NavState | null>();
  /** Archive entries being restored, so a double click brings a tab back once. */
  private readonly restoring = new Set<string>();
  private archiveChangedTimer: ReturnType<typeof setTimeout> | undefined;
  /** Chord is quitting: windows closing now stay in the saved state, to come back at the next launch. */
  private quitting = false;
  /** The Settings view while it records a shortcut: main acts on none of its keys until it's done. */
  private recordingIn: WebContents | null = null;
  /** Peek over each window (DESIGN.md §8.5), and the mini windows links from other apps open in (§7.9). */
  readonly peeks: Peeks;
  /** Tabs' reader views (DESIGN.md §7.11), and what each was last told about how it looks. */
  readonly readers: Readers;
  /** Tabs' developer tools, docked beside their page or in a window of their own (DESIGN.md §7.16). */
  readonly devtools: DevTools;
  private readonly readerSent = new Map<number, string>();
  readonly minis: MiniWindows;
  /** How often a site's pages went to each chord this session, for offering a link route (never silently). */
  private readonly routeHints = new Map<string, Map<string, number>>();
  /** Sites a route was offered for this session: one offer each. */
  private readonly routeOffered = new Set<string>();
  /** Windows opened for a page that's on its way (a mini window's): they don't open the command bar. */
  private readonly quietWindows = new Set<WindowId>();
  /** Whether a page was sharing when Chord last looked: presenting mode starts and ends with that. */
  private wasSharing = false;
  /** Whether presenting mode was on when Chord last acted on it, and the windows whose sidebar it collapsed (Settings), to dock again. */
  private presentingOn = false;
  private readonly collapsedForPresenting = new Set<WindowId>();
  private readonly keyboard: KeyboardHandlers = {
    run: (action, contents) => this.run(action, contents),
    onControlUp: () => {
      this.controlUps++;
      this.finishRecentCycle();
    },
    paused: (contents) => contents === this.recordingIn,
  };
  /** The application menu (macOS menu bar; on Windows/Linux the ⋯ menu, whose accelerators stay live). */
  appMenu: Menu;

  constructor(private readonly options: BrowserOptions) {
    this.store = new Store(options.initial);
    setShortcutOverrides(this.store.state.settings.shortcuts);
    this.safeBrowsing = new SafeBrowsingGuard(this.warnings());
    this.effects = new Effects({
      workerPath: options.effects.workerPath,
      saved: options.effects.saved,
      persist: (host, site, fromSync) => options.effects.persist(host, site, fromSync),
      everywhere: () => this.store.state.settings.effects.wet,
      setEverywhere: (wet) => this.store.dispatch({ t: 'settings.set', settings: { effects: { wet } } }),
      // A private window's session is its own profile (`private-<window id>`).
      privateWindowOf: (contents) => {
        const profileId = options.adBlocking.profileOf(contents);
        return profileId && isPrivateProfile(profileId) ? privateWindowOf(profileId) : null;
      },
      nodeFor: (contents) => this.tabs.nodeFor(contents),
      setLive: (nodeId, effects) => this.setEffectsLive(nodeId, effects),
      windows: () => this.windows.values(),
      front: (windowId) => {
        const nodeId = activeTabId(this.store.state, windowId);
        const contents = nodeId ? this.tabs.get(nodeId)?.webContents : undefined;
        return nodeId && contents && !contents.isDestroyed() ? { nodeId, contents, url: contents.getURL() } : null;
      },
      popoverChanged: (windowId) => {
        const w = this.windows.get(windowId);
        if (w) this.syncPopover(w);
      },
      sendView: (windowId, view) => {
        const w = this.windows.get(windowId);
        if (w) send(w.popover.webContents, 'effects:state', view);
      },
      startPicker: (windowId, host) => {
        const w = this.windows.get(windowId);
        return w ? this.options.screenshots.start(w, { host }) : false;
      },
      pickerPage: (windowId) => {
        const w = this.windows.get(windowId);
        return w ? this.options.screenshots.pickerPage(w) : null;
      },
      settingsChanged: () => this.settingsWindow?.update(this.settingsSnapshot()),
    });
    // Before any window: Chord's own views open at the interface size (DESIGN.md §10).
    setUiScale(this.store.state.settings.uiScale);
    this.appMenu = buildAppMenu((action, window) => this.runInFocusedWindow(action, window), this.store.state.presenting !== null);
    this.passwordAssist = new PasswordAssist({
      vault: options.passwords,
      detector: options.passwordDetector,
      host: {
        tabOf: (contents) => {
          const nodeId = this.tabOfPage.get(contents);
          const node = nodeId ? nodeOf(this.store.state, nodeId) : undefined;
          if (!nodeId || node?.kind !== 'tab') return null;
          const windowId = this.windowShowing(nodeId);
          if (!windowId) return null;
          return { nodeId, windowId, chordId: node.chordId, private: isPrivateChord(this.store.state, node.chordId) };
        },
        // On screen in a pane of its window, with nothing of Chord's in front of it (Peek).
        shown: (contents) => {
          const w = this.windowFor(contents);
          return !!w && w.paneContents.includes(contents) && !this.peeks.contents(w);
        },
        changed: (windowId) => {
          const w = this.windows.get(windowId);
          if (w) this.syncPopover(w);
        },
        focusPage: (contents) => {
          if (contents.isDestroyed()) return;
          contents.focus();
          this.windowFor(contents)?.keysLeftFloating();
        },
        accent: (nodeId) => this.accentOf(nodeId),
        toast: (windowId, id, message) => this.windows.get(windowId)?.toast({ id, message }),
        openPasswords: () => this.openSettings('passwords'),
        offer: (nodeId, on) => {
          const live = this.store.state.live[nodeId];
          if (nodeOf(this.store.state, nodeId)?.kind === 'tab' && Boolean(live?.passwordOffer) !== on) this.store.dispatch({ t: 'tab.live', nodeId, live: { passwordOffer: on } });
        },
        prepareMenu: (windowId) => void this.windows.get(windowId)?.ensureMenuView(),
        passwordsOn: (chordId) => {
          const state = this.store.state;
          const chord = chordId ? state.chords[chordId] : undefined;
          if (!chord) return false;
          // A private window's chord: the switch alone (it never saves anyway).
          return passwordsOnIn(state.settings.passwords, chord.private ? null : chord, state.extensions);
        },
      },
    });
    this.dialogCards = new PageDialogCards({
      uiSession: options.uiSession,
      place: (contents) => this.placeDialogCard(contents),
      ...windowCardDeps((contents) => this.windowFor(contents)),
      stateFor: (contents) => this.dialogStateFor(contents),
      wire: (card) => {
        attachShortcuts(card, this.keyboard);
        // An extension's popup goes as you look away from it, and from its card.
        card.on('blur', () => this.extensions.popupOf(this.dialogCards.pageOf(card))?.popup.lostKeys());
        attachContextMenu(card, {
          surface: 'ui',
          inspect: !app.isPackaged,
          searchEngine: () => this.store.state.settings.searchEngine,
          openTab: (url) => this.openUrlInLastWindow(url),
          // At the pointer, in the window in front.
          placement: () => undefined,
        });
      },
    });
    this.appLinkCards = new PageDialogCards({
      uiSession: options.uiSession,
      place: (contents) => this.minis.forContents(contents)?.placeCard(),
      // A mini window is the page's own window: no Chord window settles its keys, and nothing is over its card.
      ...windowCardDeps(() => undefined),
      stateFor: (contents) => {
        const nodeId = contents && this.tabs.floatingNodeFor(contents);
        return { ...this.dialogStateFor(undefined), dialog: null, appLink: nodeId ? this.appLinks.promptFor(nodeId) : null };
      },
      wire: (card) => attachShortcuts(card, this.keyboard),
    });
    this.pageDialogs = new PageDialogs({
      card: (contents) => this.dialogCards.create(contents),
      // What the assistant's click sets off in a tab of yours (S18 A6): Cancel at once, and its chat says so.
      quiet: (contents) => userTabCatching(contents),
      changed: (contents, asking) => {
        this.extensions.popupOf(contents)?.popup.asks(asking);
        this.markAsking(contents, asking);
      },
      frameHere: (processId, routingId) => Boolean(webFrameMain.fromId(processId, routingId)),
      run: (contents, code) => inDialogWorld(contents, code),
      address: (contents) => contents.mainFrame.url,
      extensionName: (contents, id) => contents.session.extensions.getExtension(id)?.name ?? null,
      stuck: (contents) => this.remakeStuck(contents),
    });
    this.leaveGuard = new LeaveGuard({
      quiet: (contents) => userTabCatching(contents),
      asking: (contents) => this.pageDialogs.waits(contents),
      hidden: (contents) => {
        const nodeId = this.tabs.nodeFor(contents);
        return Boolean(nodeId && this.explained(nodeId));
      },
      leavingAll: () => this.quitting,
      run: (contents, code) => inDialogWorld(contents, code),
      lastGesture: (contents) => lastGestureIn(contents),
      stopped: (contents) => this.pageDialogs.stoppedIn(contents),
      ask: (pages, byPage, answered, from) => this.askToLeave(pages, byPage, answered, from as AppWindow | undefined),
      opensProgram: (contents, url) => handedOver(url, contents.session),
      peeked: (contents, url, at) => {
        const nodeId = this.tabs.nodeFor(contents);
        return Boolean(nodeId && this.tabs.peekInstead(nodeId, contents, url, at));
      },
      asked: (contents) => this.pageDialogs.askedToLeave(contents),
      back: (contents) => this.tabs.go(contents, 'back'),
      stayed: (contents) => this.stayedOn(contents),
    });
    this.tabs = new TabManager({
      quitting: () => this.quitting,
      moving: (contents, again, yours) => this.leaveGuard.moving(contents, again, yours),
      gaveClick: (contents) => this.leaveGuard.gaveClick(contents),
      state: () => this.store.state,
      dispatch: (command) => this.store.dispatch(command),
      sessionFor: (node) => options.profileSession(this.store.state.chords[node.chordId]?.profileId ?? 'default'),
      proxyReady: (session) => options.proxyReady(session),
      navigationQueued: (contents) => this.safeBrowsing.navigationQueued(contents),
      // The archive is Chord's only page shown as a tab so far.
      createInternalView: () => createUiView(options.uiSession, 'archive'),
      windowFor: (nodeId) => this.windowShowing(nodeId),
      // Outside agents' tabs (S18): no dialogs, no popups, and what they held goes to the agent (main/agents).
      agentTab: (nodeId) => this.isAgentNode(nodeId),
      onAgentRefused: (nodeId, what, detail) => this.agentHeld?.(nodeId, what, detail),
      mayProgramLink: (contents, url) => this.appLinks.mayAsk(contents, url),
      onProgramLink: (contents, url, by) => this.appLinks.newTab(contents, url, by),
      // A private window's pages never reach history.
      onVisit: (url, title, nodeId) => {
        if (!this.isPrivateNode(nodeId)) options.history({ k: 'visit', url, title, at: Date.now() });
      },
      onTitle: (url, title, nodeId) => {
        if (!this.isPrivateNode(nodeId)) options.history({ k: 'title', url, title });
      },
      onContentsCreated: (contents, nodeId) => {
        attachShortcuts(contents, this.keyboard);
        if (this.isAgentNode(nodeId)) {
          this.agentPages.mark(contents);
          this.agentContents?.(contents, nodeId);
        }
        // What a page of yours asks is Chord's card over it (#240). An agent's tab asks no one: refused and held (S18).
        else {
          this.pageDialogs.attach(contents);
          this.leaveGuard.attach(contents);
          // Now-playing cards are for your tabs only: an agent's tab never fetches artwork outside the Fetch hold.
          this.media.attach(contents, nodeId);
        }
        options.passwordDetector.attachPage(contents);
        this.tabOfPage.set(contents, nodeId);
        this.passwordAssist.attachPage(contents);
        this.extensions.tabCreated(contents, nodeId);
        this.safeBrowsing.attach(contents, nodeId);
        this.autoPip.attach(contents, nodeId);
        this.siteZoom.attach(contents);
        this.readers.attach(contents, nodeId);
        options.adBlocking.attachPage(contents);
        this.effects.attachPage(contents);
        contents.on('did-stop-loading', () => this.previews.loaded(nodeId));
        // Whatever a page asked for is denied once it's gone or replaced by another page.
        contents.on('did-start-navigation', (details) => {
          if (details.isMainFrame) this.leaveGuard.started(contents, { byPage: Boolean(details.initiator), within: details.isSameDocument });
          if (!details.isMainFrame || details.isSameDocument || unaskedLoad(contents)) return;
          options.permissions.forgetTab(nodeId);
          options.httpAuth.forgetTab(nodeId);
          options.passkeys.forgetTab(nodeId);
          this.leavingPage(contents, details.initiator);
        });
        // A share ends once another page has replaced it, never when a navigation only starts: one that never commits (a
        // 204, a download) leaves the page, and its capture, where they were (#517 round 1, B4); those fire no
        // did-fail-provisional-load at all. Electron says nothing on did-navigate for an error page, which replaces it
        // too: a main-frame navigation that fails before it commits commits one instead, unless it was called off (-3,
        // aborted: the page stays). A page that committed and whose body then fails (the server cuts it) is still the
        // page, capturing: its did-fail-load ends nothing (#517 round 4, B7).
        contents.on('did-navigate', () => options.screenShare.forgetTab(nodeId));
        // A frame made, or a window opened, by the page: realms Chord's sharing hook isn't in (#517 round 2, B5).
        contents.on('frame-created', (_event, details) => {
          // Not the main frame; one Electron can't name any more is taken as a frame (round 3: fail closed).
          if (!details.frame || details.frame.parent) options.screenShare.otherRealm(nodeId);
        });
        contents.on('did-create-window', () => options.screenShare.otherRealm(nodeId));
        contents.on('did-fail-provisional-load', (_event, errorCode, _description, _url, isMainFrame) => {
          if (isMainFrame && errorCode !== -3) options.screenShare.forgetTab(nodeId);
        });
        contents.once('destroyed', () => {
          options.permissions.forgetTab(nodeId);
          options.screenShare.forgetTab(nodeId);
          options.httpAuth.forgetTab(nodeId, true);
          options.passkeys.forgetTab(nodeId);
        });
        // Clicking into a split's pane focuses it: the address, buttons and keys act on it from then on. Not a click Chord
        // sends for an agent (control/input.ts), should the page take focus from it.
        contents.on('focus', () => {
          if (!isAgentInput(contents)) this.paneFocused(nodeId);
        });
        // Your key or click in a tab of yours: the assistant stops acting there for this message (S18 M2e-2a, F1). Never
        // input Chord sends, and never a key Chord takes for itself (Stop's: #549).
        // The page that made it, a tab's or a floating one's (Peek's, a mini window's), shares its click with it (#904, Neon's B1);
        // Peek from a pinned tab's link has no maker but that tab.
        const maker = madeBy(contents);
        this.appLinks.attach(contents, nodeId, maker ? (this.tabs.nodeFor(maker) ?? this.tabs.floatingNodeFor(maker) ?? null) : this.tabs.floatingBy(nodeId));
        watchYourHands(contents, (why, asks) => {
          if (asks) this.appLinks.pressed(nodeId);
          this.userInput?.(nodeId, why);
        });
        contents.on('input-event', (_event, input) => {
          // A click Chord sends for an agent (control/input.ts) doesn't move your focus to its pane.
          if (input.type === 'mouseDown' && !isAgentInput(contents)) {
            this.paneFocused(nodeId);
          }
          // Scrolling, typing or a click changes what the saved history should bring back (scroll, form fields).
          if (input.type === 'mouseWheel' || input.type === 'keyDown' || input.type === 'mouseUp') this.histories.touch(nodeId);
        });
        contents.on('did-navigate', (_event, url) => {
          this.pageDialogs.arrived(contents);
          // #939: not the blank page Chord sends one it's closing to; its history is saved as it was.
          if (!pageGoing(contents)) this.histories.touch(nodeId, true);
          // The tab left its service: it shows its own page again (the player plays on, still on the card).
          if (nodeId === this.player.nodeId && !drmServiceFor(url)) this.player.release(nodeId);
        });
        contents.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
          if (isMainFrame) this.histories.touch(nodeId, true);
        });
        // A page going fullscreen (a video) covers the whole window; Esc, or the page, brings Chord back.
        contents.on('enter-html-full-screen', () => {
          this.windowFor(contents)?.setPageFullScreen(true);
          this.syncPopovers();
        });
        contents.on('leave-html-full-screen', () => {
          this.windowFor(contents)?.setPageFullScreen(false);
          this.syncPopovers();
        });
        attachContextMenu(contents, {
          surface: 'web',
          // Every web page; the archive (Chord's own page) only in development builds, as Chord's other views.
          inspect: !app.isPackaged || nodeOf(this.store.state, nodeId)?.kind !== 'tab' || !isInternalUrl((nodeOf(this.store.state, nodeId) as TabNode).url),
          // A tab's page opens its developer tools where they live (docked, or their window); Peek's and a mini window's, popped out.
          inspectElement: (x, y) => this.inspectAt(contents, nodeId, x, y),
          searchEngine: () => this.store.state.settings.searchEngine,
          openTab: (url, background) => {
            // A mini window's links open in mini windows of their own.
            if (this.minis.has(nodeId)) return this.minis.show(url);
            const windowId = this.windowShowing(nodeId);
            // View page source of a sandboxed popup's tab carries its mark (#609 r1, SF-1); its links are #606's.
            const tab = nodeOf(this.store.state, nodeId);
            const mark = tab?.kind === 'tab' && url.startsWith('view-source:') ? markedCopy(tab) : {};
            if (windowId) this.store.dispatch({ t: 'tab.open', windowId, url, background, ...mark });
          },
          // Any tab can open a link in Peek this way, a private window's too (it has no pinned tabs);
          // Peek's own page and mini windows can't, until they're tabs.
          peek: {
            available: () => this.tabs.get(nodeId)?.webContents === contents && this.windowFor(contents)?.activeTabContents === contents,
            open: (url, at) => {
              const w = this.windowFor(contents);
              if (w && w.activeTabContents === contents) this.peeks.show(w, nodeId, url, at);
            },
          },
          placement: () => {
            const owner = this.windowFor(contents)?.window ?? this.minis.windowFor(contents);
            const bounds = (this.tabs.get(nodeId) ?? this.tabs.getFloating(nodeId))?.getBounds();
            return owner && bounds ? { window: owner, x: bounds.x, y: bounds.y } : undefined;
          },
          extensionItems: (params) => this.extensions.contextMenuItems(contents, params),
          navigates: (going) => this.userNavigates?.(contents, going),
          reload: () => this.tabs.reload(contents, { yours: true }),
          go: (way) => this.tabs.go(contents, way, true),
          // A sandboxed popup's page (#606): its tab's mark (#601), or its floating page's (Peek's).
          marked: () => {
            const node = nodeOf(this.store.state, nodeId);
            return (node?.kind === 'tab' && Boolean(node.sandbox)) || Boolean(this.tabs.floatingSandbox(nodeId));
          },
          refused: (why) => this.menuRefused(this.windowFor(contents) ?? this.windowOfId(this.peeks.windowOf(nodeId) ?? this.windowShowing(nodeId)), why),
          scriptless: (url, background) => this.openScriptless(nodeId, url, background),
          adBlocking: this.blockingMenu(contents),
          sitePermissions: this.sitePermissionsMenu(contents),
          screenshot: () => {
            const w = this.windowFor(contents);
            if (w) this.options.screenshots.start(w);
          },
          // Effects act on the tab in front, so only its own page offers them.
          effects: {
            available: () => this.windowFor(contents)?.activeTabContents === contents && effectsHost(contents.getURL()) !== null,
            open: () => {
              const w = this.windowFor(contents);
              if (w) this.effects.open(w);
            },
            hide: () => {
              const w = this.windowFor(contents);
              if (w) this.effects.startPick(w);
            },
          },
        });
      },
      // A link's new tab this window can't show (its page's chord isn't one it shows, #598): said, never a silent nothing.
      // A sandboxed popup's tab's page made again, or closed by its tripwire (#601 PR 2): windows showing it take it.
      onSandboxedPage: (nodeId) => {
        for (const w of this.windows.values()) if (shownTabs(this.store.state, w.id).includes(nodeId)) this.showPanes(w);
      },
      onPopupRefused: (windowId, _url, why = 'chord') => {
        const message = {
          chord: 'Link not opened: it belongs to a chord this window can’t show.',
          signins: 'Link not opened: it would open with other sign-ins than this page’s.',
          nowhere: 'Link not opened: there’s no window to open it in.',
          flood: 'Chord stopped this page from opening more tabs or windows on its own.',
        }[why];
        (this.windowOfId(windowId) ?? this.lastNormalWindow())?.toast({ id: `popup:${Date.now()}`, message });
      },
      windowManagementAllowed: (contents) => options.permissions.isAllowed(contents, 'window-management'),
      onPeek: (openerNodeId, url, origin) => {
        const windowId = this.windowShowing(openerNodeId);
        const w = windowId ? this.windows.get(windowId) : undefined;
        // Peek opens over the window showing the pinned tab; a background one just gets a new tab.
        if (w && w.activeTabContents && w.activeTabContents === this.tabs.get(openerNodeId)?.webContents) this.peeks.show(w, openerNodeId, url, origin);
        else if (windowId) this.store.dispatch({ t: 'tab.open', windowId, url, background: true });
      },
      // The popup a pinned tab's link made (#606): Peek shows it if the window shows the pinned tab and Peek can take it
      // now; otherwise tabs.ts makes it a tab behind.
      onPeekGuest: (openerNodeId, url, guest) => {
        const windowId = this.windowShowing(openerNodeId);
        const w = windowId ? this.windows.get(windowId) : undefined;
        if (!w?.activeTabContents || w.activeTabContents !== this.tabs.get(openerNodeId)?.webContents) return false;
        return this.peeks.show(w, openerNodeId, url, null, guest);
      },
      floatingHome: (floatingId) => this.floatingHome(floatingId),
      // A mini window's new-tab link (#613 r1): a mini window of its own, around the popup Chromium made.
      isMini: (floatingId) => this.minis.has(floatingId),
      onMiniGuest: (floatingId, url, guest) => this.minis.showGuest(floatingId, url, guest),
      onOpenedBehind: (_floatingId, windowId, nodeId) =>
        this.windows.get(windowId)?.toast({ id: `opened-behind:${nodeId}`, message: 'Opened in a new tab', action: { label: 'Show', command: { t: 'tab.activate', windowId, nodeId } } }),
      onPopupCreated: (contents, openerNodeId) => {
        // #635 and #652's one rule: your key or click there, as the page sees it (never Chord's for the assistant).
        // Chord's reserved keys work in it (Close tab, Stop all agents), and one Chord takes isn't input there.
        attachShortcuts(contents, this.keyboard);
        contents.on('before-input-event', (event, input) => {
          if (usesTheTab(input) && !isAgentInput(contents) && !takenByChord(event)) this.userWindowInput?.(contents);
        });
        contents.on('before-mouse-event', (_event, mouse) => {
          if (clicksTheTab(mouse) && !isAgentInput(contents)) this.userWindowInput?.(contents);
        });
        // Open until it closes: the tab's share is never shown ended on a check meanwhile, whatever page it's on (#517
        // round 3, B6). A popup's own popups count for the tab too (openerNodeId is the tab's).
        contents.once('destroyed', options.screenShare.popupOpened(openerNodeId));
        this.popupOpener.set(contents, openerNodeId);
        this.asksInItsWindow(contents, BrowserWindow.fromWebContents(contents));
        this.safeBrowsing.attachPopup(contents, openerNodeId);
        options.adBlocking.attachPage(contents);
        this.effects.attachPage(contents);
        attachContextMenu(contents, {
          surface: 'web',
          inspect: true,
          // In a window of their own, in Chord's DevTools session (never the popup's own).
          inspectElement: (x, y) => this.toggleDevtoolsOf(contents, { x, y }),
          searchEngine: () => this.store.state.settings.searchEngine,
          // Links from a sign-in window open beside the page that opened it.
          openTab: (url, background) => {
            const windowId = this.windowShowing(openerNodeId);
            if (windowId) this.store.dispatch({ t: 'tab.open', windowId, url, background });
          },
          placement: () => {
            const popup = BrowserWindow.fromWebContents(contents);
            return popup ? { window: popup, x: 0, y: 0 } : undefined;
          },
          // Through the gate, as a tab's are (#326): never before the session is ready, and gone with the popup.
          reload: () => this.tabs.reload(contents, { yours: true }),
          go: (way) => this.tabs.go(contents, way, true),
          // A popup window is never a tab's mark; its page's own report says whether it's sandboxed (#606).
          marked: () => false,
          refused: (why) => this.menuRefused(this.windowOfId(this.windowShowing(openerNodeId)), why),
          scriptless: (url, background) => this.openScriptless(openerNodeId, url, background),
          sitePermissions: this.sitePermissionsMenu(contents),
        });
      },
    });
    this.media = new MediaWatcher({
      isTab: (contents, nodeId) => this.tabs.get(nodeId)?.webContents === contents,
      changed: () => this.syncMedia(),
      onBattery: options.onBattery,
    });
    this.drm = new DrmNotices({ browsers: () => findBrowsers(launchEnv(process.env, homedir())), changed: () => this.syncPopovers() });
    this.player = new ChordPlayer({
      installer: options.player.installer,
      host: options.player.host,
      // Widevine's CDM comes from Google's component updater: never in Google-free mode.
      enabled: () => !this.store.state.settings.googleFree,
      tabExists: (nodeId) => nodeOf(this.store.state, nodeId)?.kind === 'tab',
      setTabInPlayer: (nodeId, inPlayer) => this.store.dispatch({ t: 'tab.live', nodeId, live: { player: inPlayer } }),
      openLink: (url, nodeId) => this.openPlayerLink(url, nodeId),
      back: (nodeId) => this.backFromPlayer(nodeId),
      theme: (nodeId) => this.playerTheme(nodeId),
      changed: () => this.syncPopovers(),
      mediaChanged: () => this.syncMedia(),
      closed: () => options.player.closed(),
      dockHelper: options.player.dockHelper,
      dockWindows: (nodeId) => {
        const contents = this.tabs.get(nodeId)?.webContents;
        return contents ? [...this.windows.values()].filter((w) => !w.isPrivate).map((w) => w.dockFor(contents)) : [];
      },
      frameChanged: () => {
        const frame = this.player.frame();
        for (const w of this.windows.values()) send(w.shell.webContents, 'player:state', frame);
      },
      key: (input, nodeId) => this.playerKey(input, nodeId),
    });
    const sessionForChord = (chordId: string) => options.profileSession(this.store.state.chords[chordId]?.profileId ?? DEFAULT_PROFILE);
    this.peeks = new Peeks({
      state: () => this.store.state,
      dispatch: (command) => this.store.dispatch(command),
      tabs: this.tabs,
      sessionFor: sessionForChord,
      animates: () => motionEnabled(this.store.state.settings, 'commandBar', systemInfo().prefersReducedMotion),
      adopted: (contents, nodeId) => this.pageAdopted(contents, nodeId),
      dismiss: (w) => this.closePeek(w),
      changed: () => {
        this.syncPopovers();
        // Peek over the assistant's tab: its acting ends at once (Neon's S1, round 2 of #147).
        this.screenChanged?.();
      },
    });
    this.readers = new Readers({
      workerPath: join(import.meta.dirname, 'reader.js'),
      dispatch: (command) => this.store.dispatch(command),
      page: (nodeId) => this.tabs.get(nodeId)?.webContents,
      createView: () => createUiView(options.uiSession, 'reader'),
      changed: (nodeId) => {
        for (const w of this.windows.values()) if (shownTabs(this.store.state, w.id).includes(nodeId)) this.showPanes(w);
      },
      wire: (contents, nodeId) => this.wireReader(contents, nodeId),
      follow: (nodeId, url, target) => this.followFromReader(nodeId, url, target),
      failed: (nodeId) => {
        const windowId = this.windowShowing(nodeId);
        this.windows.get(windowId ?? '')?.toast({ id: `reader:${nodeId}`, message: 'Chord couldn’t find an article on this page.' });
      },
    });
    this.devtools = new DevTools({
      quitting: () => this.quitting,
      page: (nodeId) => this.tabs.get(nodeId)?.webContents,
      sessionFor: (nodeId) => {
        const node = nodeOf(this.store.state, nodeId);
        return this.devtoolsSessionOf(node ? this.store.state.chords[node.chordId] : undefined);
      },
      uiSession: options.uiSession,
      settings: () => this.store.state.settings.devtools,
      remember: (patch) => this.store.dispatch({ t: 'settings.set', settings: { devtools: patch } }),
      changed: (nodeId, place) => {
        // A sleeping tab has no live entry; reporting would wake it in the sidebar.
        const live = this.store.state.live[nodeId];
        if (live && live.devtools !== place) this.store.dispatch({ t: 'tab.live', nodeId, live: { devtools: place } });
        for (const w of this.windows.values()) if (shownTabs(this.store.state, w.id).includes(nodeId)) this.showPanes(w);
      },
      nearBounds: (nodeId) => this.windows.get(this.windowShowing(nodeId) ?? '')?.window.getBounds(),
      wire: (contents, nodeId) => {
        attachShortcuts(contents, this.keyboard);
        // Into a split's pane's DevTools, that pane is the focused one, as clicking into its page makes it.
        contents.on('focus', () => this.paneFocused(nodeId));
        contents.on('input-event', (_event, input) => {
          if (input.type === 'mouseDown') this.paneFocused(nodeId);
        });
      },
      openUrl: (nodeId, url) => {
        const windowId = this.windowShowing(nodeId);
        if (windowId && /^https?:/i.test(url)) this.store.dispatch({ t: 'tab.open', windowId, url });
      },
      reveal: (nodeId) => {
        const w = this.windows.get(this.windowShowing(nodeId) ?? '');
        if (!w) return;
        if (!shownTabs(this.store.state, w.id).includes(nodeId)) this.store.dispatch({ t: 'tab.activate', windowId: w.id, nodeId });
        if (w.window.isMinimized()) w.window.restore();
        w.window.focus();
      },
    });
    // Reader views follow the computer's appearance, accent and reduced motion, as Chord's other views do.
    nativeTheme.on('updated', () => {
      this.syncReaders(true);
      this.player.themeChanged();
    });
    this.minis = new MiniWindows({
      quitting: () => this.quitting,
      cardOver: (page) => this.dialogCards.over(page) ?? this.appLinkCards.over(page),
      mayClose: (page, again) => this.quitting || this.leaveGuard.free([page], again),
      state: () => this.store.state,
      tabs: this.tabs,
      uiSession: options.uiSession,
      sessionFor: sessionForChord,
      defaultChord: () => {
        const last = this.lastNormalWindow();
        return (last && this.store.state.windows[last.id]?.activeChordId) || (sortedChords(this.store.state)[0]?.id ?? null);
      },
      chords: () => sortedChords(this.store.state).map((c) => ({ id: c.id, name: c.name, icon: c.icon })),
      promote: (nodeId, chordId, page) => this.promoteMini(nodeId, chordId, page),
      toggleDevtools: (page) => this.toggleDevtoolsOf(page),
      wire: (bar) => {
        attachShortcuts(bar, this.keyboard);
        attachContextMenu(bar, {
          surface: 'ui',
          inspect: !app.isPackaged,
          searchEngine: () => this.store.state.settings.searchEngine,
          openTab: (url) => this.openUrlInLastWindow(url),
          placement: () => undefined,
        });
      },
      rememberSize: (width, height) => this.store.dispatch({ t: 'settings.set', settings: { miniWindowSize: { width, height } } }),
      sitePermissions: (page) => this.sitePermissionsMenu(page),
      shownChanged: () => this.syncAppLinks(),
      focused: (nodeId) => this.appLinks.refocused(nodeId),
    });
    this.appLinks = new AppLinks({
      ...options.programs,
      // A tab's page, Peek's while it's open, or a mini window's (#904): each card is over its own page.
      nodeFor: (contents) => {
        const tab = this.tabs.nodeFor(contents);
        if (tab) return tab;
        const floating = this.tabs.floatingNodeFor(contents);
        return floating && (this.peeks.windowOf(floating) || this.minis.has(floating)) ? floating : undefined;
      },
      agentTab: (nodeId) => this.isAgentNode(nodeId),
      tellAgent: (nodeId, kind) => this.agentHeld?.(nodeId, 'program', `the page tried to open another program (a ${kind} link); it wasn’t opened`),
      // A floating page is one that may become a tab.
      exists: (nodeId) => nodeOf(this.store.state, nodeId) !== undefined || this.tabs.floatingAddress(nodeId) !== undefined,
      // Peek's page's window too (#904, Neon's S2).
      failed: (nodeId, program) => this.windowOfId(this.peeks.windowOf(nodeId) ?? this.windowShowing(nodeId))?.toast({ id: `program:${Date.now()}`, message: `Chord couldn’t open ${program}.` }),
      changed: () => this.syncPopovers(),
      privateScope: (nodeId) => {
        const node = nodeOf(this.store.state, nodeId);
        const profileId = node ? this.store.state.chords[node.chordId]?.profileId : undefined;
        // Not a chord's tab (a page that may become one): nothing of it is saved.
        if (!profileId) return `unknown:${nodeId}`;
        return isPrivateProfile(profileId) ? profileId : null;
      },
      saved: () => this.store.state.appLinksAlways,
      save: (origin, kind, always) => this.store.dispatch({ t: 'appLink.always', origin, kind, always }),
      acting: (nodeId) => {
        const contents = this.tabs.get(nodeId)?.webContents;
        return Boolean(contents && userTabCatching(contents));
      },
      refusedActing: (nodeId, address) => {
        const contents = this.tabs.get(nodeId)?.webContents;
        // Whole (to 4096): the note judges it by its site, then cuts it, as permissions.ts' refusal does.
        if (contents) noteUserTab(contents, 'external', address.slice(0, 4096));
      },
      toast: (nodeId, message, button) =>
        this.windowOfId(this.peeks.windowOf(nodeId) ?? this.windowShowing(nodeId))?.toast({ id: `app-link:${button.token}`, message, action: { label: button.label, appLink: button.token } }),
    });
    this.extensions = new Extensions({
      state: () => this.store.state,
      dispatch: (command) => this.yours(command),
      onceMayDo: (commands, work, w) => this.onceMayDo(commands, work, w),
      profileSession: (profileId) => options.profileSession(profileId),
      // (Your clicks there are heard as in a tab: after one, what it asks is asked afresh.)
      popupMade: (contents) => {
        watchGestures(contents);
        this.asksInCard(contents);
      },
      ownWindowMade: (window) => {
        watchGestures(window.webContents);
        this.asksInItsWindow(window.webContents, window);
      },
      cardHasKeys: (contents) => Boolean(pageOf(this.dialogCards.over(contents) ?? undefined)?.isFocused()),
      proxyReady: (session) => options.proxyReady(session),
      tabMoves: this.tabs,
      root: options.extensions.root,
      preloadPath: options.extensions.preloadPath,
      unpackWorkerPath: options.extensions.unpackWorkerPath,
      webStore: options.extensions.webStore,
      scriptsLimitMs: options.extensions.scriptsLimitMs,
      ...(options.extensions.publisherKeyHash ? { publisherKeyHash: options.extensions.publisherKeyHash } : {}),
      windows: () => this.windows.values(),
      windowById: (windowId) => this.windows.get(windowId),
      // An outside agent's tab: never in extensions' chrome.tabs (the owner, 2026-11-23).
      // Once an agent's, until it's gone (#921 r1, Fable's S1).
      agentPage: (contents) => this.isAgentPage(contents),
      // Extensions never open tabs in a private window (they don't run there).
      lastWindow: () => this.lastNormalWindow(),
      quitting: () => this.quitting,
      wireOwnWindow: (contents) => attachShortcuts(contents, this.keyboard),
      windowOfNode: (nodeId) => this.windowShowing(nodeId),
      nodeFor: (contents) => this.tabs.nodeFor(contents),
      liveTabs: () => this.tabs.entries(),
      windowOf: (contents) => this.windowFor(contents)?.id,
      reloadTab: (nodeId) => this.reloadTab(nodeId),
      ensureTab: (nodeId) => this.tabs.ensure(nodeId)?.webContents,
      toast: (windowId, message, action, id) => this.windows.get(windowId)?.toast({ id: id ?? `extension:${Date.now()}`, message, ...(action ? { action } : {}) }) ?? false,
      cardsChanged: () => this.syncPopovers(),
      showCard: (windowId, keyboard) => {
        const w = this.windows.get(windowId);
        if (!w) return;
        // Never over another program you've gone to meanwhile. In front already: left alone, or the keyboard could move within it.
        const front = BaseWindow.getFocusedWindow();
        if (front && front !== w.window) {
          if (w.window.isMinimized()) w.window.restore();
          w.window.focus();
        }
        if (keyboard) w.focusPopover();
      },
      openSettings: (section) => this.openSettings(section),
      saved: () => options.saved(),
      changed: () => this.settingsWindow?.update(this.settingsSnapshot()),
    });
    this.histories = new HistorySaver({
      history: (nodeId) => this.tabs.history(nodeId),
      save: (nodeId, nav) => options.saveHistory(nodeId, nav),
      savable: (nodeId) => nodeOf(this.store.state, nodeId)?.kind === 'tab' && !this.isPrivateNode(nodeId),
    });
    // Back where they were: each open tab's saved history, if it still ends on the tab's page.
    for (const [nodeId, nav] of Object.entries(options.histories ?? {})) {
      const node = nodeOf(this.store.state, nodeId);
      if (node?.kind !== 'tab' || nav.entries[nav.index]?.url !== node.url) continue;
      this.tabs.restoreHistoryOnLoad(nodeId as NodeId, nav);
      this.histories.restored(nodeId as NodeId, nav);
    }
    options.permissions.connect({
      state: () => this.store.state,
      dispatch: (command) => this.store.dispatch(command),
      nodeFor: (contents) => this.tabs.nodeFor(contents),
      onChange: () => this.syncPopovers(),
      // Outside agents' tabs (S18): only the harmless permissions, never a prompt.
      agentTab: (nodeId) => this.isAgentNode(nodeId),
      noFullscreen: (contents) => this.leaveGuard.gained(contents),
      programAsked: (contents, url) => this.appLinks.requested(contents, url),
    });
    this.previews = new Previews(join(app.getPath('userData'), 'Captures'), {
      state: () => this.store.state,
      contentsOf: (nodeId) => this.tabs.get(nodeId)?.webContents,
      onScreen: (contents) => [...this.windows.values()].some((w) => w.paneContents.includes(contents) && !w.window.isMinimized()),
      animate: () => motionEnabled(this.store.state.settings, 'sidebar', systemInfo().prefersReducedMotion),
    });
    void this.previews.open();
    this.autoPip = new AutoPip({
      state: () => this.store.state,
      dispatch: (command) => this.store.dispatch(command),
      nodeFor: (contents) => this.tabs.nodeFor(contents),
      contents: (nodeId) => this.tabs.get(nodeId)?.webContents,
      loaded: () => this.tabs.loaded(),
      isShown: (nodeId) => {
        const contents = this.tabs.get(nodeId)?.webContents;
        return Boolean(contents) && [...this.windows.values()].some((w) => w.paneContents.includes(contents!));
      },
      // "Back to tab" in the PiP window: the tab comes forward in its window.
      bringBack: (nodeId) => {
        const windowId = this.windowShowing(nodeId);
        const w = windowId ? this.windows.get(windowId) : undefined;
        if (!w) return;
        this.store.dispatch({ t: 'tab.activate', windowId: w.id, nodeId });
        if (w.window.isMinimized()) w.window.restore();
        w.window.focus();
      },
    });
    this.siteZoom = new SiteZoom({
      state: () => this.store.state,
      dispatch: (command) => this.store.dispatch(command),
      // A tab's by its chord. Any other page's (a popup, a window of an extension's) by its session: one that keeps nothing
      // on disk is a private one, and its sites aren't written there either.
      isPrivate: (contents) => {
        const node = nodeOf(this.store.state, this.tabs.nodeFor(contents) ?? '');
        return node ? isPrivateChord(this.store.state, node.chordId) : !contents.session.isPersistent();
      },
    });
    options.httpAuth.connect({
      // Outside agents' tabs (S18): no sign-in box; the agent is told instead.
      agentTab: (nodeId) => this.isAgentNode(nodeId),
      agentRefused: (nodeId, detail) => this.agentHeld?.(nodeId, 'signin', detail),
      // A tab's page, or Peek's (its box shows over Peek). A mini window has no popover to ask in.
      nodeFor: (contents) => {
        const floating = this.tabs.floatingNodeFor(contents);
        return this.tabs.nodeFor(contents) ?? (floating && this.peeks.windowOf(floating) ? floating : undefined);
      },
      onChange: () => this.syncPopovers(),
      // Chord's passwords fill the box and remember what you ask it to (S17 §10): the vault's own gates decide.
      tabOf: (nodeId) => {
        const node = nodeOf(this.store.state, nodeId);
        return node ? { chordId: node.chordId, private: isPrivateChord(this.store.state, node.chordId) } : null;
      },
      windowOf: (nodeId) => this.windowShowing(nodeId),
      vault: {
        accounts: (origin, realm, chordId) => options.passwords.httpAccountsFor(origin, realm, chordId),
        password: (id, origin, realm, chordId) => options.passwords.httpPasswordFor(id, origin, realm, chordId),
        remember: (signIn) => options.passwords.saveCandidate(signIn),
        askUnlock: (windowId) => options.passwords.askUnlock(windowId),
      },
      firstSave: (contents, signIn) => void this.passwordAssist.offerFirstSave(contents, signIn),
      frameOf: (processId, routingId) => webFrameMain.fromId(processId, routingId)?.frameTreeNodeId,
      framesOf: (contents) => contents.mainFrame.framesInSubtree.map((frame) => frame.frameTreeNodeId),
      // A changed password says so, with Undo: the one before it back.
      updated: (windowId, { id, host, changedAt }) => {
        this.passwordReverts.offer(id, windowId, changedAt);
        this.windows.get(windowId)?.toast({ id: `passwords:updated:${id}`, message: `Password updated for ${host}`, action: { label: 'Undo', passwordRevert: id } });
      },
    });
    // Choosing a passkey, over the same tab or Peek a sign-in box would show over. Agent pages are always declined.
    options.passkeys.connect({
      nodeFor: (contents) => {
        const floating = this.tabs.floatingNodeFor(contents);
        return this.tabs.nodeFor(contents) ?? (floating && this.peeks.windowOf(floating) ? floating : undefined);
      },
      isAgentPage: (contents) => this.isAgentPage(contents),
      onChange: () => this.syncPopovers(),
    });
    options.screenShare.connect({
      state: () => this.store.state,
      // Outside agents' tabs (S18) never share the screen.
      agentTab: (nodeId) => this.isAgentNode(nodeId),
      dispatch: (command) => this.store.dispatch(command),
      nodeFor: (contents) => this.tabs.nodeFor(contents),
      // A tab picked that fell asleep while the picker was up wakes to be shared.
      contentsOf: (nodeId) => this.tabs.ensure(nodeId)?.webContents,
      shareableTabs: (nodeId) => shareableTabs(this.store.state, nodeId, this.tabs.loaded()),
      onChange: () => this.syncPopovers(),
      sharingChanged: () => this.syncSharing(),
      repaint: (nodeId) => {
        const view = this.tabs.get(nodeId);
        if (view) for (const w of this.windows.values()) w.repaintParked(view);
      },
      cantStop: (nodeId, host) => {
        const windowId = this.windowShowing(nodeId);
        const w = windowId ? this.windows.get(windowId) : undefined;
        if (w) w.toast({ id: `share:${nodeId}`, message: `Chord can't stop this share. Use ${host}'s own Stop button.`, whilePresenting: true });
      },
    });
    this.idle = new IdleKeeper(
      {
        state: () => this.store.state,
        dispatch: (command) => this.store.dispatch(command),
        tabs: this.tabs,
        isCapturing: (nodeId) => options.permissions.isCapturing(nodeId),
        unsaved: (nodeId) => {
          const contents = pageOf(this.tabs.get(nodeId));
          return Boolean(contents && this.leaveGuard.knownUnsaved(contents));
        },
        memoryLow: options.memoryLow,
        onBattery: options.onBattery,
        // An agent's tab its session runs at full speed stays awake (#358; SF1 on #361).
        agentFullSpeed: (nodeId) => this.agentIsFullSpeed?.(nodeId) ?? false,
      },
      options.idle,
    );
    this.store.subscribe((change) => {
      this.broadcast(change);
      this.runEffects(change.effects);
      // An agent's bar (S18): the tab on screen that has one shows its page below it.
      if (change.patches.some((p) => p.path[0] === 'windows' || (p.path[0] === 'live' && (p.path.length === 2 || p.path[2] === 'agent')))) {
        this.syncAgentBars(change.state);
        if (change.patches.some((p) => p.path[0] === 'live' && p.path[2] === 'agent')) this.syncParking();
      }
      this.syncPopovers();
      // A playing tab moved, closed or changed chords: the cards that may show it change.
      if (change.patches.some((p) => p.path[0] === 'nodes' || p.path[0] === 'chords' || p.path[0] === 'windows')) this.syncMedia();
      // Chord Player: the tab it plays for closed, or its chord's colors or the interface size changed.
      if (this.player.nodeId && !nodeOf(change.state, this.player.nodeId)) this.player.tabClosed(this.player.nodeId);
      if (change.patches.some((p) => p.path[0] === 'chords' || (this.player.nodeId !== null && patchTouchesNode(p.path, this.player.nodeId)) || (p.path[0] === 'settings' && (p.path[1] === 'interface' || p.path[1] === 'uiScale')))) this.player.themeChanged();
      this.extensions.sync();
      if (change.patches.some((p) => p.path[0] === 'extensions')) this.extensions.reconcile();
      if (change.patches.some((p) => p.path[0] === 'chords')) this.extensions.adding.chordsChanged();
      // Pictures of tabs that were closed, archived or unpinned go; turning previews off takes them all.
      // "Keep recent screenshots" turned off: the kept ones go.
      if (!change.state.settings.keepScreenshots && change.patches.some((p) => p.path[0] === 'settings' && p.path[1] === 'keepScreenshots')) void this.options.screenshots.forgetAll();
      if (change.patches.some((p) => p.path[0] === 'nodes' || p.path[0] === 'chords' || (p.path[0] === 'settings' && p.path[1] === 'pagePreviews'))) {
        this.previews.sync();
        if (!change.state.settings.pagePreviews) for (const w of this.windows.values()) w.hidePreview();
      }
      // Dry or wet everywhere: every page's Effects follow.
      if (change.patches.some((p) => p.path[0] === 'settings' && p.path[1] === 'effects')) this.effects.everywhereChanged();
      // Presenting mode started or ended: what it hides, and the sidebars it collapses (after this change is out).
      if (change.patches.some((p) => p.path[0] === 'presenting')) {
        const presenting = change.state.presenting !== null;
        queueMicrotask(() => this.presentingChanged(presenting));
      }
      // A window moved while a screen is shared: whether it's on the shared screen may have changed.
      if (change.patches.some((p) => p.path[0] === 'windows') && this.options.screenShare.sources().some((s) => s.kind === 'screen')) {
        queueMicrotask(() => this.syncSharedWindows());
      }
      // New keys apply at once: the router reads them live, and the menus are rebuilt to show and accept them.
      if (change.patches.some((p) => p.path[0] === 'settings' && p.path[1] === 'shortcuts')) {
        setShortcutOverrides(change.state.settings.shortcuts);
        this.applyAppMenu();
      }
      setUiScale(change.state.settings.uiScale);
      // Developer tools' side and size: docked ones move in every window, and DevTools windows' bars say where docking puts them.
      if (change.patches.some((p) => p.path[0] === 'settings' && p.path[1] === 'devtools')) {
        for (const w of this.windows.values()) w.setDevtoolsSettings(change.state.settings.devtools);
        this.devtools.settingsChanged();
      }
      if (this.settingsWindow && change.patches.some((p) => ['settings', 'chords', 'windows', 'extensions', 'sitePermissions', 'appLinksAlways', 'linkRoutes'].includes(String(p.path[0])))) {
        this.settingsWindow.update(this.settingsSnapshot());
      }
      if (change.patches.some((p) => p.path[0] === 'chords')) this.minis.refresh();
      // Reader views: their chord's colors (a tab can move chords), their controls, their keys.
      if (change.patches.some((p) => p.path[0] === 'settings' || p.path[0] === 'chords' || p.path[0] === 'nodes')) this.syncReaders();
      if (change.patches.some((p) => p.path[0] === 'chords' || (p.path[0] === 'settings' && p.path[1] === 'interface'))) {
        for (const contents of this.archivePages()) send(contents, 'archive:snapshot', this.archiveSnapshot(contents));
      }
      options.onChange?.(change);
    });
  }

  /** Open a window for every window in the state that isn't open yet (or a new one if there are none), and show its active tab. */
  start(): void {
    if (this.quitting) return;
    const models = Object.values(this.store.state.windows);
    if (models.length === 0) this.newWindow();
    for (const model of models) if (!this.windows.has(model.id)) this.openWindow(model.id, { deferViews: true });
    this.idle.start();
  }

  /** Quitting: every window closing from now on is remembered for the next launch, as Chrome does. */
  prepareToQuit(): void {
    this.quitting = true;
    this.extensions.closePages();
    // While the pages are still there: where each one is now.
    this.histories.flush();
  }

  /**
   * ⌘N or ⌘⇧N: a new window on the chord you're in (or a private window with
   * a chord of its own), with the command bar open. Returns its id.
   */
  newWindow({ from, private: isPrivate = false }: { from?: WindowId; private?: boolean } = {}): WindowId {
    const windowId = uuidv7();
    // None opens while Chord quits (quit.ts), and the ones that close then aren't windows you closed before.
    if (this.quitting) return windowId;
    if (!isPrivate) {
      // A window you closed while only private ones were open was kept for the next launch; this one replaces it.
      for (const model of Object.values(this.store.state.windows)) {
        if (!model.private && !this.windows.has(model.id)) this.store.dispatch({ t: 'window.close', windowId: model.id });
      }
    }
    this.store.dispatch({ t: 'window.create', windowId, ...(from ? { from } : {}), ...(isPrivate ? { privateChordId: uuidv7() } : {}) });
    return windowId;
  }

  /**
   * Each window's page sits below the agent's bar while the tab on screen (alone, not a split) has one (S18). With
   * no agent's chord and no bar up, there's nothing to do.
   */
  private syncAgentBars(state: State): void {
    // A tab you shared has a bar too (M1e), though its agent may have no chord: with no bar up, no agent's chord and
    // nothing shared, there's nothing to do.
    if (!this.agentBars && !this.assistantBars && agentChords(state).length === 0 && !this.agentSharing?.()) return;
    let any = false;
    for (const w of this.windows.values()) {
      const shown = shownTabs(state, w.id);
      const on = shown.length === 1 && Boolean(state.live[shown[0]!]?.agent);
      w.setAgentBar(on);
      any ||= on;
    }
    this.agentBars = any;
  }

  /** A download an outside agent's tab started (S18): refused, and the agent told. False for any other page. */
  agentDownload(contents: WebContents, url: string, filename: string): boolean {
    const nodeId = this.tabOfPage.get(contents);
    if (!nodeId || !this.isAgentNode(nodeId)) return false;
    this.agentHeld?.(nodeId, 'download', filename, url);
    return true;
  }

  /** An outside agent's tab (S18). */
  /**
   * Whether a page is an outside agent's tab's: once an agent's, until it's gone (#921 r1, Fable's S1). Extensions'
   * chrome.tabs never list it, and each frame's preloads ask it (frame-gate.ts' AGENT_TAB_ASK, main/index.ts).
   */
  isAgentPage(contents: WebContents): boolean {
    return this.agentPages.has(contents, () => {
      const nodeId = this.tabOfPage.get(contents);
      return Boolean(nodeId && this.isAgentNode(nodeId));
    });
  }

  private isAgentNode(nodeId: NodeId): boolean {
    const node = nodeOf(this.store.state, nodeId);
    return node ? isAgentChord(this.store.state, node.chordId) : false;
  }

  /** A private window's tab, or an agent's (S18): neither's visits or history are kept. */
  private isPrivateNode(nodeId: NodeId): boolean {
    const node = nodeOf(this.store.state, nodeId);
    return node ? isPrivateChord(this.store.state, node.chordId) || isAgentChord(this.store.state, node.chordId) : false;
  }

  /** Chord launched again without a link: its first window comes forward (or its windows come back, if only mini windows were open). */
  focusFirstWindow(): void {
    if (this.windows.size === 0) this.start();
    const [first] = this.windows.values();
    if (!first) return;
    if (first.window.isMinimized()) first.window.restore();
    first.window.focus();
  }

  get windowCount(): number {
    return this.windows.size;
  }

  /**
   * A trackpad's gesture phase, for tests (chordTestHooks.gesturePhase): what macOS sends with a two-finger swipe, which
   * a test's own wheel events don't have, on any platform. To the last focused window's shell, as its input-event
   * handler would.
   */
  gesturePhaseForTests(phase: GesturePhase): void {
    const w = this.windows.get(this.lastWindowId ?? ('' as WindowId));
    if (w && !w.shell.webContents.isDestroyed()) send(w.shell.webContents, 'gesture:phase', phase);
  }

  /** Each window's last snapshot fallback, for tests (chordTestHooks). */
  snapshotFallbacks(): AppWindow['snapshotFallback'][] {
    return [...this.windows.values()].map((w) => w.snapshotFallback);
  }

  windowFor(contents: WebContents): AppWindow | undefined {
    // The card over a page that asks is where its page is.
    const asker = this.dialogCards.pageOf(contents);
    if (asker) return this.windowFor(asker);
    for (const w of this.windows.values()) {
      if ([w.shell.webContents, w.overlay.webContents, w.popover.webContents, w.preview.webContents, w.peekContents, w.menuPage, ...w.paneContents].includes(contents)) return w;
    }
    const nodeId = this.tabs.nodeFor(contents);
    const windowId = nodeId ? this.windowShowing(nodeId) : undefined;
    return windowId ? this.windows.get(windowId) : undefined;
  }

  /** Whether one of Settings → Motion's switches is on, and the OS allows motion (DESIGN.md §6.8). */
  animates(gate: Parameters<typeof motionEnabled>[1]): boolean {
    return motionEnabled(this.store.state.settings, gate, systemInfo().prefersReducedMotion);
  }

  /**
   * Dock or collapse a window's sidebar (toggle it, with no `sidebar`). The
   * page's frame glides there by its snapshot (DESIGN.md §6.5), or changes at
   * once with "Animate the sidebar" off or reduced motion. Which way a toggle
   * goes is decided when it runs, so two quick toggles go there and back.
   */
  setSidebar(w: AppWindow, sidebar?: 'docked' | 'collapsed'): void {
    if (sidebar && this.store.state.windows[w.id]?.sidebar === sidebar) return;
    w.changeFrame(() => {
      const now = this.store.state.windows[w.id]?.sidebar;
      if (!now) return;
      this.store.dispatch({ t: 'window.sidebar', windowId: w.id, sidebar: sidebar ?? (now === 'collapsed' ? 'docked' : 'collapsed') });
    }, this.animates('sidebar'));
  }

  /** The pointer rests on a pinned tab or folder row in a window's sidebar (or left it). */
  previewHover(w: AppWindow, target: PreviewTarget): Promise<void> {
    return this.previews.hover(w, target);
  }

  activeUrl(windowId: WindowId): string {
    return activeTab(this.store.state, windowId)?.url ?? '';
  }

  private openWindow(windowId: WindowId, { commandBar = false, deferViews = false } = {}): AppWindow {
    const model = this.store.state.windows[windowId]!;
    const w = new AppWindow({
      id: windowId,
      uiSession: this.options.uiSession,
      bounds: model.bounds && placeOnDisplays(model.bounds, screen.getAllDisplays().map((d) => d.workArea)),
      sidebar: model.sidebar,
      sidebarWidth: model.sidebarWidth,
      private: Boolean(model.private),
      onBounds: (bounds) => this.store.dispatch({ t: 'window.bounds', windowId, bounds }),
      presenting: () => this.store.state.presenting !== null,
      devtools: this.store.state.settings.devtools,
      deferViews,
      leftBoxes: this.leftBoxes,
    });
    this.windows.set(windowId, w);
    w.cardOver = (page) => this.dialogCards.over(page);
    w.lookAtCard = (page) => this.dialogCards.look(page);
    // Chord Player docked in a tab follows the window and whatever covers its pages (player/dock.ts).
    w.onPlacement = () => {
      this.player?.placementChanged();
      // Minimized, hidden: the assistant's acting there ends at once (Neon's S1, round 2 of #147).
      this.screenChanged?.();
    };
    // Told in the middle of the window's layout: its cards hear once that's done.
    w.onPopoverMoved = () =>
      queueMicrotask(() => {
        if (this.windows.get(windowId) !== w || w.window.isDestroyed()) return;
        this.appLinks.refocused(this.peeks.nodeOf(w) ?? activeTabId(this.store.state, w.id));
        // An extension's card that asks for more, moved under your pointer: its buttons wait a moment again (#732).
        this.extensions.asks.moved(w.id);
        this.syncPopover(w);
      });
    this.finders.set(windowId, new FindInPage(() => this.syncPopover(w)));
    // A load can finish after its window has closed (quitting right after launch): only an open window syncs.
    w.popover.webContents.on('did-finish-load', () => {
      if (this.windows.get(windowId) !== w) return;
      this.popoverSent.delete(windowId);
      w.popoverLoaded();
      this.syncPopover(w);
    });
    // The menu under a field has a view of its own, made the first time it's wanted: a press on it, before its page
    // sees it, keeps the menu through the field's blur that follows (M0 §3); its state once it has loaded.
    w.onMenuView = (contents) => {
      contents.on('before-mouse-event', (_event, mouse) => this.passwordAssist.popoverMouse(windowId, mouse.type));
      contents.on('did-finish-load', () => {
        if (this.windows.get(windowId) !== w) return;
        this.menuSent.delete(windowId);
        this.syncPopover(w);
      });
    };
    w.shell.webContents.on('did-finish-load', () => {
      if (this.windows.get(windowId) !== w) return;
      // A shell that loaded again lost its toasts: a downloaded update's is sent again (#907, Neon's N2).
      this.updatePrompt.shellLoaded(windowId);
      this.extensions.forget(windowId);
      this.extensions.sync();
      // A shell that loaded again asks for the card's media itself, and hears every change from now on.
      this.mediaSent.delete(windowId);
    });
    // The chord swipe's phases (DESIGN.md §6.4): macOS's alone (gesture-phases.ts); elsewhere the shell ends a swipe
    // when its events stop. A window that loses focus mid-gesture never hears its end: it's sent one.
    const phases = new GesturePhases(process.platform);
    w.shell.webContents.on('input-event', (_event, input) => {
      const phase = phases.input(input.type);
      if (phase) send(w.shell.webContents, 'gesture:phase', phase);
    });
    w.window.on('blur', () => {
      const phase = phases.blurred();
      if (phase && !w.shell.webContents.isDestroyed()) send(w.shell.webContents, 'gesture:phase', phase);
    });
    this.options.windowMade?.(w);
    this.lastWindowId ??= windowId;
    w.window.on('focus', () => this.windowFocused(w));
    w.window.on('blur', () => this.options.windowBlurred?.());
    // A link's card waits while its window is minimized (syncAppLinks).
    w.window.on('minimize', () => this.syncPopover(w));
    w.window.on('restore', () => this.syncPopover(w));
    w.window.on('close', (event) => {
      // Pages that go with it, with unsaved changes: asked first (#144).
      if (!this.mayCloseWindow(w)) return event.preventDefault();
      // Windows destroys a window's owned windows with it: Chord Player, docked in one of its tabs, lets go first.
      if (process.platform === 'win32') this.player.dock.ownerClosing(hwndOf(w.window));
    });
    for (const contents of [w.shell.webContents, w.overlay.webContents]) {
      attachShortcuts(contents, this.keyboard);
      attachContextMenu(contents, {
        surface: 'ui',
        inspect: !app.isPackaged,
        searchEngine: () => this.store.state.settings.searchEngine,
        openTab: (url, background) => this.store.dispatch({ t: 'tab.open', windowId, url, background }),
        placement: () => ({ window: w.window, x: 0, y: 0 }),
      });
    }
    w.window.on('closed', () => {
      // A downloaded update's toast that wasn't answered there comes to the window used next, once this one's out of the list (#893).
      queueMicrotask(() => this.updatePrompt.windowClosed(windowId));
      this.assistant?.forgetWindow(windowId);
      // An agent's connect card there (S18) moves to the window used last, or is a no.
      this.agentWindowClosed?.(windowId);
      this.options.screenshots.windowClosed(windowId);
      this.options.passwords.windowClosed(windowId);
      this.passwordAssist.windowClosed(windowId);
      this.effects.forgetWindow(windowId);
      this.windows.delete(windowId);
      this.player.placementChanged();
      this.finders.delete(windowId);
      this.popoverSent.delete(windowId);
      this.menuSent.delete(windowId);
      this.mediaSent.delete(windowId);
      this.extensions.forget(windowId);
      this.peeks.forget(windowId);
      this.quietWindows.delete(windowId);
      this.collapsedForPresenting.delete(windowId);
      if (this.lastWindowId === windowId) this.lastWindowId = this.windows.keys().next().value ?? null;
      this.windowClosed(windowId);
      // A shared tab waiting out of sight in this window goes to another one, so it keeps painting.
      this.syncParking();
      // A mini window still open keeps Chord running; closing it then quits (window-all-closed).
      if (this.windows.size === 0 && this.minis.count === 0 && process.platform !== 'darwin') {
        this.idle.stop();
        this.media.stop();
        this.histories.flush();
        this.tabs.destroyAll();
        this.settingsWindow?.window.close();
        app.quit();
      }
    });
    this.showPanes(w);
    if (commandBar) w.openOverlay('new', '');
    // A downloaded update's toast that had no normal window to be in comes here (#907, Neon's B2).
    if (!w.isPrivate) this.updatePrompt.windowOpened();
    return w;
  }

  /**
   * A window closed. A private window is forgotten at once, sign-ins and all.
   * Closing one of several windows forgets it too; the last normal one, or
   * any while quitting, stays saved so it comes back next time.
   */
  private windowClosed(windowId: WindowId): void {
    const state = this.store.state;
    const model = state.windows[windowId];
    if (!model || this.quitting) return;
    if (model.private) {
      const profileId = state.chords[model.activeChordId]?.profileId;
      this.store.dispatch({ t: 'window.close', windowId });
      if (profileId) this.options.releaseProfile(profileId);
      return;
    }
    const normalOpen = [...this.windows.keys()].some((id) => !state.windows[id]?.private);
    if (normalOpen) this.store.dispatch({ t: 'window.close', windowId });
  }

  /** The window showing a tab (alone or as a split's pane), else one on its chord, else one on its side of the private line. */
  private windowShowing(nodeId: NodeId): WindowId | undefined {
    const peeking = this.peeks.windowOf(nodeId);
    if (peeking) return peeking;
    const models = Object.values(this.store.state.windows);
    const showing = models.find((m) => shownTabs(this.store.state, m.id).includes(nodeId));
    if (showing) return showing.id;
    const node = nodeOf(this.store.state, nodeId);
    const priv = node ? isPrivateChord(this.store.state, node.chordId) : false;
    return models.find((m) => m.activeChordId === node?.chordId)?.id ?? (priv ? undefined : models.find((m) => !m.private)?.id);
  }

  private broadcast(change: Change): void {
    if (change.patches.length === 0) return;
    const event = { version: change.state.version, patches: change.patches };
    // Archived rows leave the sidebar their own way (DESIGN.md §6.5): the shell hears which, before they go.
    const archived = change.effects.flatMap((e) => (e.e === 'archive.save' && e.tab.reason !== 'closed' ? [e.nodeId] : []));
    for (const w of this.windows.values()) {
      if (archived.length > 0) send(w.shell.webContents, 'sidebar:archived', { nodeIds: archived });
      send(w.shell.webContents, 'state:patch', event);
      send(w.overlay.webContents, 'state:patch', event);
    }
  }

  private runEffects(effects: Effect[]): void {
    let repark = false;
    for (const effect of effects) {
      switch (effect.e) {
        case 'view.ensure':
          this.tabs.ensure(effect.nodeId);
          break;
        case 'split.refused':
          this.windows.get(effect.windowId)?.toast({
            id: `split-refused:${Date.now()}`,
            message: effect.pending ? 'This tab can’t go in a split until its page has loaded.' : 'This tab can’t go in a split: the site that opened it limited what it can do.',
          });
          break;
        case 'view.show': {
          const w = this.windows.get(effect.windowId);
          if (!w) break;
          // Peek belongs to the page it came from: another tab, pane or chord closes it.
          this.peeks.close(w);
          this.showPanes(w);
          break;
        }
        case 'view.navigate': {
          // Going between Chord's own page and the web makes a new view; windows showing the tab take it.
          const before = this.tabs.get(effect.nodeId);
          // Yours (the address bar, a link in reader view, back to the pinned page): GHSA-282j's yourLoadStarts.
          this.tabs.navigate(effect.nodeId, effect.url, true);
          const after = this.tabs.get(effect.nodeId);
          if (after && after !== before) {
            for (const w of this.windows.values()) if (shownTabs(this.store.state, w.id).includes(effect.nodeId)) this.showPanes(w);
          }
          break;
        }
        case 'view.openOver':
          this.tabs.openOver(effect.nodeId, effect.url);
          this.showAgain(effect.nodeId);
          break;
        case 'view.destroy':
          this.shareLost(effect.nodeId);
          this.histories.forget(effect.nodeId);
          if (this.heldParked(effect.nodeId)) repark = true;
          this.tabs.destroy(effect.nodeId);
          break;
        case 'view.mute':
          this.tabs.setMuted(effect.nodeId, effect.muted);
          break;
        case 'view.sleep':
          if (this.heldParked(effect.nodeId)) repark = true;
          this.tabs.sleep(effect.nodeId);
          // Asleep, its history is what brings it back, after a crash too.
          this.histories.touch(effect.nodeId, true);
          break;
        case 'archive.save': {
          // Before its view goes: the history is what brings it back where it was.
          const nav = this.tabs.history(effect.nodeId);
          this.rememberHistory(effect.tab.id, nav);
          this.options.history({ k: 'archive', tab: effect.tab, nav });
          this.archiveChanged();
          break;
        }
        case 'archive.restored':
          this.tabs.restoreHistoryOnLoad(effect.nodeId, this.archivedHistory.get(effect.archiveId) ?? null);
          this.archivedHistory.delete(effect.archiveId);
          this.options.history({ k: 'unarchive', id: effect.archiveId });
          this.archiveChanged();
          break;
        case 'window.layout':
          // Docking and collapsing glide by the frame's snapshot (setSidebar below); here the frame just moves.
          this.windows.get(effect.windowId)?.setSidebar(effect.sidebar, effect.width);
          break;
        case 'window.open':
          if (!this.windows.has(effect.windowId) && !this.quitting) this.openWindow(effect.windowId, { commandBar: !this.quietWindows.has(effect.windowId) });
          break;
        case 'site.reload': {
          // Ad blocking changed for a site from its page's menu: its pages on screen reload once the change is in
          // (after this change's subscribers have asked for it, hence the microtask).
          const { site, chordId } = effect;
          queueMicrotask(() =>
            void this.options.adBlocking.settled().then(() => {
              for (const w of this.windows.values()) {
                if (chordId ? this.store.state.windows[w.id]?.activeChordId !== chordId : w.isPrivate) continue;
                for (const contents of w.paneContents) {
                  if (contents.isDestroyed() || !isBlockingOff(contents.getURL(), [site])) continue;
                  this.userNavigates?.(contents);
                  // Through the gate (#326): a load already waiting is dropped for it, never raced.
                  this.tabs.reload(contents);
                }
              }
            }),
          );
          break;
        }
      }
    }
    // A parked view closed or put to sleep: its window lets it go now, never holding a dead view (SF5 on #361).
    if (repark) this.syncParking();
  }

  /** Whether a window holds this tab's view parked off screen (an agent's, a shared tab's), not as a pane you see (round 2 of #361). */
  private heldParked(nodeId: NodeId): boolean {
    const view = this.tabs.get(nodeId);
    return Boolean(view && [...this.windows.values()].some((w) => w.parks(view)));
  }

  /**
   * The command bar's chosen row would open this page: open a connection to its server now (DNS, TCP, TLS),
   * in the session the page would load in, so it starts sooner on Enter, as Chrome's address bar does
   * (ROADMAP, P0 Performance). One connection, at most once per server every 10 s; web addresses only.
   */
  preconnect(w: AppWindow, url: string): void {
    let origin: string;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return;
      origin = parsed.origin;
    } catch {
      return;
    }
    const chordId = this.store.state.windows[w.id]?.activeChordId;
    const profileId = chordId ? this.store.state.chords[chordId]?.profileId : undefined;
    if (!profileId) return;
    const key = `${profileId} ${origin}`;
    const now = Date.now();
    if (now - (this.preconnected.get(key) ?? -Infinity) < PRECONNECT_EVERY_MS) return;
    // Forget the oldest once the list is long: it only stops repeats.
    if (this.preconnected.size >= 256) this.preconnected.delete(this.preconnected.keys().next().value!);
    const session = this.options.profileSession(profileId);
    // Only through the proxy the page will load through: while it's being set, no connection ahead.
    if (this.options.proxyReady(session)) return;
    this.preconnected.delete(key);
    this.preconnected.set(key, now);
    session.preconnect({ url: origin, numSockets: 1 });
  }

  /**
   * A tab's "Show count on tab": offered when its page gives itself a count, or its site's is
   * hidden, so it can come back. Not in private windows (the list is saved), nor with counts off.
   */
  private countMenu(tab: TabNode): { shown: boolean; toggle(): void } | null {
    const settings = this.store.state.settings.tabCounts;
    if (!settings.enabled || isPrivateChord(this.store.state, tab.chordId)) return null;
    const shown = countShows(tab.url, settings);
    if (shown && !this.tabs.hasBadge(tab.id)) return null;
    return { shown, toggle: () => this.store.dispatch({ t: 'tabCounts.site', site: tab.url, off: shown }) };
  }

  /** A page's "Block ads on this site": whether blocking is on there, and turning it off (or on again) with Undo. */
  private blockingMenu(contents: WebContents): { on(url: string): boolean | null; set(url: string, on: boolean): void } {
    const scope = () => {
      const profileId = this.options.adBlocking.profileOf(contents);
      const state = this.store.state;
      if (!profileId) return null;
      const privateChord = isPrivateProfile(profileId) ? Object.values(state.chords).find((c) => c.private && c.profileId === profileId) : undefined;
      return { profileId, chordId: privateChord?.id };
    };
    return {
      on: (url) => {
        const where = scope();
        if (!where || !this.store.state.settings.adBlocking.enabled || !blockingSite(url)) return null;
        return !isBlockingOff(url, blockingOffSites(this.store.state, where.profileId));
      },
      set: (url, on) => {
        const where = scope();
        const site = blockingSite(url);
        if (!where || !site) return;
        const command = (off: boolean) => ({ t: 'adBlocking.site' as const, site, off, ...(where.chordId ? { chordId: where.chordId } : {}) });
        this.store.dispatch(command(!on));
        this.windowFor(contents)?.toast({
          id: `blocking:${site}`,
          message: on ? `Blocking ads on ${site} again` : `Not blocking ads on ${site}`,
          action: { label: 'Undo', command: command(on) },
        });
      },
    };
  }

  /**
   * Put a window's pages in its frame as the state says: the active tab, or
   * every pane of its split (focused on the active tab), laid out as the
   * split says. Videos in pages that left the screen may pop out (auto
   * picture-in-picture); pages back on screen take theirs back.
   */
  private showPanes(w: AppWindow): void {
    const state = this.store.state;
    // A tab in reader view shows its reader view in the frame; its page waits behind, and counts as shown.
    const pages = (list: WebContents[]) => list.map((contents) => this.readers.pageOf(contents) ?? contents);
    const before = pages(w.paneContents);
    const active = activeTabId(state, w.id);
    // Every pane, each in its place: one with no page (a sandboxed popup's tab, Chord's frame instead) keeps it empty
    // (#609 r1, B2).
    const slots = shownTabs(state, w.id).map((nodeId) => ({ nodeId, view: this.tabs.ensure(nodeId) ?? null }));
    const shown = slots.flatMap((p) => (p.view ? [{ nodeId: p.nodeId, view: p.view }] : []));
    const split = active ? splitOf(state, active) : null;
    // Hover previews: picture the pages going off screen while their views are still attached.
    const showing = shown.map((p) => p.view.webContents);
    for (const contents of before) {
      const nodeId = showing.includes(contents) || contents.isDestroyed() ? undefined : this.tabs.nodeFor(contents);
      if (nodeId) this.previews.leaving(nodeId, contents);
    }
    // A shared tab leaving the screen stays where it is, out of sight, rather than being taken off the window.
    this.syncParking();
    w.showTabs(
      slots.map((p) => (p.view ? (this.readers.viewFor(p.nodeId) ?? p.view) : null)),
      Math.max(0, slots.findIndex((p) => p.nodeId === active)),
      split ? { direction: split.direction, sizes: split.sizes } : null,
      // Each pane's docked developer tools, beside its page (or its reader view: they're the page's).
      slots.map((p) => {
        const view = p.view ? this.devtools.dockedView(p.nodeId) : null;
        return view ? { view, tab: p.nodeId } : null;
      }),
    );
    for (const { nodeId, view } of shown) if (!before.includes(view.webContents)) this.previews.shown(nodeId);
    this.extensions.tabShown(w);
    const after = pages(w.paneContents);
    for (const contents of before) {
      if (after.includes(contents) || contents.isDestroyed()) continue;
      this.autoPip.left(contents);
      const nodeId = this.tabs.nodeFor(contents);
      if (nodeId) this.media.left(nodeId);
    }
    for (const { nodeId, view } of shown) {
      this.autoPip.returned(nodeId);
      if (!before.includes(view.webContents)) this.autoPip.cameBack(nodeId);
    }
    this.syncPopover(w);
  }

  /**
   * A share started or ended (ARCHITECTURE.md §9): presenting mode starts
   * with the first and ends with the last, unless you turned it on yourself;
   * windows being shared get their tinted edge; shared tabs keep painting.
   */
  private syncSharing(): void {
    const sharing = this.options.screenShare.count > 0;
    if (sharing !== this.wasSharing) {
      this.wasSharing = sharing;
      this.store.dispatch({ t: 'presenting.set', on: sharing, by: 'share' });
    }
    this.syncSharedWindows();
    this.syncParking();
  }

  /**
   * Which of Chord's windows a page is sharing: one shared as a window, and
   * every window on a shared screen (all of them when the OS doesn't say
   * which screen). What the system's picker chose, Chord can't know.
   */
  private syncSharedWindows(): void {
    const windowIds: WindowId[] = [];
    for (const source of this.options.screenShare.sources()) {
      for (const w of this.windows.values()) {
        if (w.window.isDestroyed()) continue;
        const shared =
          source.kind === 'window'
            ? w.window.getMediaSourceId() === source.id
            : source.kind === 'screen' && (source.displayId === '' || String(screen.getDisplayMatching(w.window.getBounds()).id) === source.displayId);
        if (shared) windowIds.push(w.id);
      }
    }
    this.store.dispatch({ t: 'sharing.windows', windowIds });
  }

  /**
   * Shared tabs keep painting for the page capturing them (ARCHITECTURE.md
   * §9): one that isn't on screen stays attached to the window that has it,
   * out of sight, as the frame snapshot parks pages; a detached view has no
   * compositor, and its stream would freeze. A shared tab no window has yet
   * goes to the window of the page sharing it. One a window is about to show
   * stays where it is until it's a pane there.
   */
  private syncParking(): void {
    const state = this.store.state;
    const wanted = new Map<WindowId, WebContentsView[]>();
    const windows = [...this.windows.values()].filter((w) => !w.window.isDestroyed());
    for (const { nodeId, by } of this.options.screenShare.sharedTabs()) {
      const view = this.tabs.get(nodeId);
      if (!view || !pageOf(view)) continue;
      const shownIn = Object.values(state.windows).find((m) => shownTabs(state, m.id).includes(nodeId))?.id;
      const holder = windows.find((w) => w.holds(view))?.id;
      // In reader view, the article stands in the frame and the page isn't on the window at all: it waits behind it.
      const reading = Boolean(this.readers.viewFor(nodeId));
      if (shownIn && !reading && shownIn !== holder) continue;
      const home = holder ?? (reading ? shownIn : undefined) ?? by.map((id) => this.windowShowing(id)).find((id) => id && this.windows.has(id)) ?? this.windowShowing(nodeId);
      if (home) wanted.set(home, [...(wanted.get(home) ?? []), view]);
    }
    // An outside agent's tab for its session (S18; #358: from its first call until it's done, stopped or paused, and
    // while it has called within AGENT_UNTHROTTLED_IDLE_MS): parked the same way, so its pictures and reads see a painted
    // page, and its page keeps its animation frames while the agent thinks (a detached view has none). In the window
    // used last, if no window has it. Without the agents' chords, the tabs its bar shows as worked on.
    // An agent's own tabs park by the agents' set, never a tab that isn't an agent's (B1 on #361); a tab of yours the
    // built-in assistant works in parks by its bar, Agents on or not (N1 on #361).
    const isAgentTab = (id: NodeId) => isAgentChord(state, nodeOf(state, id)?.chordId ?? '');
    const working = Object.entries(state.live).flatMap(([nodeId, live]) => (live.agent?.state === 'working' ? [nodeId as NodeId] : []));
    const fullSpeed = this.agentFullSpeedTabs?.();
    const agentTabs = fullSpeed ? [...new Set([...fullSpeed.filter(isAgentTab), ...working.filter((id) => !isAgentTab(id))])] : working;
    for (const nodeId of agentTabs) {
      const view = this.tabs.get(nodeId);
      if (!view || !pageOf(view) || Object.values(state.windows).some((m) => shownTabs(state, m.id).includes(nodeId))) continue;
      const last = this.lastBrowserWindow();
      const home = windows.find((w) => w.holds(view))?.id ?? (last && !last.isPrivate ? last.id : undefined);
      if (home) wanted.set(home, [...(wanted.get(home) ?? []), view]);
    }
    for (const w of windows) w.park(wanted.get(w.id) ?? []);
  }

  /**
   * Presenting mode started or ended. Starting, hover previews go and, with
   * Settings → General's switch, sidebars collapse; ending, the sidebars it
   * collapsed dock again. The rest (history, previews, notifications,
   * toasts) is refused where it comes from, as long as it's on.
   */
  private presentingChanged(presenting: boolean): void {
    // Only on and off count (a share's mode becoming yours changes nothing here), and only the latest.
    if (presenting === this.presentingOn || presenting !== (this.store.state.presenting !== null)) return;
    this.presentingOn = presenting;
    this.applyAppMenu();
    // Presenting mode takes Chord's toasts down, a downloaded update's too: it's back as that ends (#907, Neon's S2).
    this.updatePrompt.presenting(presenting);
    if (presenting) {
      for (const w of this.windows.values()) w.hidePreview();
      if (!this.store.state.settings.presentingHidesSidebar) return;
      for (const w of this.windows.values()) {
        if (this.store.state.windows[w.id]?.sidebar !== 'docked') continue;
        this.collapsedForPresenting.add(w.id);
        this.setSidebar(w, 'collapsed');
      }
      return;
    }
    for (const id of this.collapsedForPresenting) {
      const w = this.windows.get(id);
      if (w) this.setSidebar(w, 'docked');
    }
    this.collapsedForPresenting.clear();
    // Nobody was to see it till now.
    this.extensions.held.tell();
  }

  /**
   * A shared tab's page is about to close while the tab stays: it moved to
   * other sign-ins (a page can't change session), so its share ends with it.
   * The window says so, even while presenting: it's about the share itself.
   */
  private shareLost(nodeId: NodeId): void {
    const contents = this.tabs.get(nodeId)?.webContents;
    const node = nodeOf(this.store.state, nodeId);
    const chord = node ? this.store.state.chords[node.chordId] : undefined;
    if (!contents || contents.isDestroyed() || node?.kind !== 'tab' || !chord || !this.options.screenShare.isShared(nodeId)) return;
    if (contents.session === this.options.profileSession(chord.profileId)) return;
    // In the window of the page that was sharing it.
    const by = this.options.screenShare.sharedTabs().find((t) => t.nodeId === nodeId)?.by ?? [];
    const windowId = [...by, nodeId].map((id) => this.windowShowing(id)).find(Boolean);
    const title = node.customTitle || node.title || hostOf(node.url) || 'the tab';
    this.windows.get(windowId ?? '')?.toast({
      id: `share-ended:${nodeId}`,
      message: `Stopped sharing “${title}”: it moved to other sign-ins, so it loaded again`,
      whilePresenting: true,
    });
  }

  /** A page took the keyboard: if it's a pane of its window's split, that pane is now the focused one. */
  private paneFocused(nodeId: NodeId): void {
    const state = this.store.state;
    for (const w of Object.values(state.windows)) {
      if (activeTabId(state, w.id) === nodeId || !shownTabs(state, w.id).includes(nodeId)) continue;
      this.store.dispatch({ t: 'tab.activate', windowId: w.id, nodeId });
      return;
    }
  }

  /** How long *Password updated*'s Undo works: its toast's time, five times over, as a toast pauses under the pointer. */
  private static readonly PASSWORD_UNDO_MS = durations.toast * 5;

  /** Passwords *Remember* just changed, by id: the window whose toast may undo each, once, while it lasts (its toast's time), and what the update wrote. */
  private readonly passwordReverts = new UpdateUndos(Browser.PASSWORD_UNDO_MS);

  /** *Password updated*'s Undo, from that window's toast only, while it lasts: the password before it back, if it's still what Remember wrote. */
  async revertPasswordUpdate(windowId: WindowId, id: string): Promise<void> {
    const revert = this.passwordReverts.take(id, windowId);
    if (!revert) return;
    if (!(await this.options.passwords.revertUpdate(id, revert.changedAt))) this.windows.get(windowId)?.toast({ id: `passwords:updated:${id}`, message: 'Chord couldn’t undo that. The password is in Settings → Passwords.' });
  }

  /** What a window's popover shows: the find bar for its page, and the active tab's permission prompt. */
  popoverState(w: AppWindow): PopoverState {
    const state = this.store.state;
    const model = state.windows[w.id];
    const find = this.finders.get(w.id);
    const shown = this.peeks.contents(w) ?? w.activeTabContents;
    return {
      moves: w.popoverMoves,
      covered: w.popoverCover(),
      theme: model ? (state.chords[model.activeChordId]?.theme ?? null) : null,
      interface: state.settings.interface,
      find: find && find.target === shown ? find.state : null,
      permission: this.options.permissions.promptFor(activeTabId(state, w.id)),
      // Peek's page is in front while it's open: its card, and the tab's waits under it (#904).
      appLink: this.appLinks.promptFor(this.peeks.nodeOf(w) ?? activeTabId(state, w.id)),
      // Only in a window that isn't private: extensions don't run there.
      extensionAdd: w.isPrivate ? null : this.extensions.adding.cardFor(w.id),
      extensionUpdate: w.isPrivate ? null : this.extensions.held.cardFor(w.id),
      extensionAsk: w.isPrivate ? null : this.extensions.asks.cardFor(w.id),
      share: this.options.screenShare.promptFor(activeTabId(state, w.id)),
      // Peek's page is in front while it's open: its sign-in box first.
      auth: this.options.httpAuth.promptFor(this.peeks.nodeOf(w) ?? activeTabId(state, w.id)),
      passkey: this.options.passkeys.promptFor(this.peeks.nodeOf(w) ?? activeTabId(state, w.id)),
      passwordsUnlock: this.options.passwords.unlockPromptFor(w.id),
      // The menu is its own view's (`menuState`): the cards' page doesn't re-render on every ↓ ↑.
      passwordMenu: null,
      passwordSave: this.passwordAssist.cardFor(activeTabId(state, w.id)),
      // Not over first run (which asks itself), nor in a private window.
      safeBrowsingOffer: !w.isPrivate && state.settings.onboarded && this.options.safeBrowsing.offer(),
      // A tab whose service plays in Chord Player says so in its frame instead.
      drm: state.settings.onboarded || w.isPrivate ? (this.tabInPlayer(w) ? null : this.drmNotice(w)) : null,
      effects: this.effects.cardFor(w.id),
      sitePermissions: this.sitePermissionsCardFor(w),
      // An outside agent asking to use Chord (S18): never in a private window.
      agentCard: w.isPrivate ? null : (this.agentCardFor?.(w.id) ?? null),
    };
  }

  /** A tab's Effects state for the button beside its address, sent only when it changes. */
  private setEffectsLive(nodeId: NodeId, effects: LiveTab['effects']): void {
    const live = this.store.state.live[nodeId];
    if (nodeOf(this.store.state, nodeId)?.kind === 'tab' && (live?.effects ?? null) !== effects) this.store.dispatch({ t: 'tab.live', nodeId, live: { effects } });
  }

  /** The DRM notice for the window's page, saying where Chord Player would play it (in the tab, on Windows). */
  private drmNotice(w: AppWindow): DrmNotice | null {
    const notice = this.drm.noticeFor(this.activeUrl(w.id), w.isPrivate ? null : this.playerOffer());
    return notice && this.player.dock.available ? { ...notice, inTab: true } : notice;
  }

  private tabInPlayer(w: AppWindow): boolean {
    const nodeId = activeTabId(this.store.state, w.id);
    return Boolean(nodeId && this.store.state.live[nodeId]?.player);
  }

  /** What the notice offers of Chord Player; while Chord finds out, the card waits a moment, then shows without it. */
  private playerOffer(): ReturnType<ChordPlayer['offer']> {
    const offer = this.player.offer();
    if (offer === 'pending' && !this.playerWait) {
      this.playerWait = setTimeout(() => {
        this.playerWait = null;
        this.syncPopovers();
      }, CHECK_WAIT_MS + 100);
    }
    return offer;
  }

  /**
   * The command bar's "Search … for this image" (main/image-search.ts): a new
   * tab, in front or behind, or the current one when its address was being
   * edited, loads the engine's upload as its first page. Never Google in
   * Google-free mode.
   */
  searchByImage(w: AppWindow, engine: ImageSearchEngine, image: SearchImage, where: 'current' | 'front' | 'background'): void {
    const state = this.store.state;
    if (engine === 'google' && state.settings.googleFree) return;
    const request = imageSearchRequest(engine, image, app.isPackaged ? undefined : process.env['CHORD_IMAGE_SEARCH_ORIGIN'] || undefined);
    const contents = where === 'current' ? w.activeTabContents : this.openTabFor(w, request.home, where === 'background');
    if (!contents || contents.isDestroyed()) return;
    // Loading it into the tab on screen moves it: an agent's tab is yours from here (S18 M2e-1).
    if (where === 'current') this.userNavigates?.(contents, { url: request.url });
    const upload = () => {
      if (contents.isDestroyed()) return;
      contents.loadURL(request.url, { postData: [{ type: 'rawData', bytes: request.body }], extraHeaders: `Content-Type: ${request.contentType}
` }).catch(() => {});
    };
    // A tab just made in a session not ready yet (its proxy being set, its rules not on) waits, as its page does, and
    // takes over from the page's own first load (tabs.ts' whenProxied): the upload is what loads.
    this.tabs.queueLoad(contents, upload);
  }

  /** A new tab in the window, on `url` for now, and its page, so main can load into it (an upload, say). */
  private openTabFor(w: AppWindow, url: string, background: boolean): WebContents | null {
    const nodeId = uuidv7();
    const before = this.store.state;
    this.store.dispatch({ t: 'tab.open', windowId: w.id, url, background, id: nodeId });
    return openedTab(before, this.store.state, w.id, nodeId) ? (this.tabs.ensure(nodeId)?.webContents ?? null) : null;
  }

  /** The DRM notice's buttons, for the page the window shows: another browser, Chord Player (installing it first), or Not now. */
  drmAction(sender: WebContents, action: { open: OtherBrowserId } | { player: 'install' | 'open' | 'retry' } | 'dismiss'): void {
    const w = this.windowFor(sender);
    if (!w) return;
    const url = this.activeUrl(w.id);
    if (action === 'dismiss') this.drm.dismiss(url);
    else if ('open' in action) this.drm.open(url, action.open);
    else {
      // Never from a private window or in Google-free mode, and only for a service's page.
      const nodeId = activeTabId(this.store.state, w.id);
      if (w.isPrivate || this.store.state.settings.googleFree || !nodeId || !drmServiceFor(url)) return;
      void this.player.openFor(nodeId, url);
    }
  }

  /** Chord Player's install state changed: the DRM notices show it. */
  playerChanged(): void {
    this.syncPopovers();
  }

  /** A link Chord Player handed back: a new tab beside the tab it plays for, in that window, which comes forward. */
  private openPlayerLink(url: string, nodeId: NodeId | null): void {
    const showing = nodeId ? this.windows.get(this.windowShowing(nodeId) ?? '') : undefined;
    const w = showing && !showing.isPrivate ? showing : this.normalWindowForLinks();
    if (!w) return;
    this.store.dispatch({ t: 'tab.open', windowId: w.id, url });
    if (w.window.isMinimized()) w.window.restore();
    w.window.focus();
  }

  /** The player's Back to Chord: the tab it plays for comes forward in its window (a window comes back if none is open). */
  private backFromPlayer(nodeId: NodeId | null): void {
    if (this.windows.size === 0) this.start();
    const showing = nodeId ? this.windows.get(this.windowShowing(nodeId) ?? '') : undefined;
    const w = showing ?? this.lastNormalWindow();
    if (!w) return;
    if (nodeId && nodeOf(this.store.state, nodeId)) this.store.dispatch({ t: 'tab.activate', windowId: w.id, nodeId });
    if (w.window.isMinimized()) w.window.restore();
    // macOS doesn't let a background app take activation unless asked; this came from your click in the player.
    if (process.platform === 'darwin') app.focus({ steal: true });
    // Windows ignores focus() from an app that isn't in front (its foreground lock), and the player is. Being on top a
    // moment is allowed, so the window at least comes forward, even if Windows keeps the keyboard where it was.
    if (process.platform === 'win32') {
      w.window.setAlwaysOnTop(true);
      w.window.setAlwaysOnTop(false);
    }
    w.window.focus();
  }

  /** The tab's chord's colors, as a solid window draws them (DESIGN.md §5). */
  private chordTheme(nodeId: NodeId) {
    const state = this.store.state;
    const node = nodeOf(state, nodeId);
    const chord = node ? state.chords[node.chordId] : undefined;
    if (!chord) return null;
    const info = systemInfo();
    const accent = info.accentColor ? hexToRgb(info.accentColor) : null;
    return createChordTheme(chord.theme, {
      systemAppearance: info.appearance,
      material: 'solid',
      contrast: state.settings.interface.contrast,
      glass: state.settings.interface.glass,
      focus: accent ? rgbToOklch(accent) : null,
    });
  }

  /** The tab's chord's accent, as CSS: what outlines the fields the assistant fills. */
  accentOf(nodeId: NodeId): string | null {
    return this.chordTheme(nodeId)?.vars['--color-accent'] ?? null;
  }

  /** The chord's colors for the player's bar (the tab's chord, as a solid window draws it, DESIGN.md §5) and the interface size. */
  private playerTheme(nodeId: NodeId): Theme | null {
    const theme = this.chordTheme(nodeId);
    if (!theme) return null;
    const vars: Theme['vars'] = {};
    for (const name of THEME_VARS) if (theme.vars[name]) vars[name] = theme.vars[name];
    return { appearance: theme.appearance, vars, scale: this.store.state.settings.uiScale };
  }

  /** A tab that plays in Chord Player: back to the player, or its page here instead. Only a tab the window's card or frame shows. */
  async playerAction(w: AppWindow, nodeId: NodeId, action: 'show' | 'release'): Promise<void> {
    if (nodeId !== this.player.nodeId || mediaVisibleTo(this.store.state, w.id, [{ nodeId }]).length === 0) return;
    if (action === 'release') return this.player.release(nodeId);
    // Docked, the player is its tab: going back to it is going to the tab, in the window the card's in when it can be.
    if (this.player.docked) {
      const showing = this.windows.get(this.windowShowing(nodeId) ?? '') ?? w;
      this.store.dispatch({ t: 'tab.activate', windowId: showing.id, nodeId });
      showing.window.focus();
      return;
    }
    await this.player.focus();
  }

  /**
   * A key pressed in the docked player: one of Chord's reserved shortcuts runs for the tab it plays in, as if
   * pressed in the tab (⌘T, ⌘L, ⌘W, Ctrl+Tab…). Page-first keys stay the page's, as in any tab.
   */
  private playerKey(input: KeyReport, nodeId: NodeId): void {
    const contents = this.tabs.get(nodeId)?.webContents;
    if (!contents || contents.isDestroyed()) return;
    if (input.type === 'keyUp') return this.keyboard.onControlUp(contents);
    const shortcut = findShortcut(input, platform, 'reserved', shortcutOverrides());
    if (shortcut) this.keyboard.run(shortcut.id, contents);
  }

  /** Everything that plays in a window's chords: Chord Player (for its tab) and the tabs themselves, newest first. */
  private allMedia(): NowPlaying[] {
    const player = this.player.nowPlaying();
    const tabs = this.media.list();
    return player ? [player, ...tabs.filter((m) => m.nodeId !== player.nodeId)] : tabs;
  }

  /** What a window's Now playing card may offer: tabs in its chords playing media, newest first. */
  nowPlaying(windowId: WindowId): NowPlaying[] {
    return mediaVisibleTo(this.store.state, windowId, this.allMedia());
  }

  /** The card's Play, Pause and picture-in-picture, for a tab the window's card offers; and Mute for Chord Player. */
  async mediaAction(w: AppWindow, nodeId: NodeId, action: MediaAction): Promise<void> {
    if (mediaVisibleTo(this.store.state, w.id, [{ nodeId }]).length === 0) return;
    if (nodeId === this.player.nodeId && this.player.nowPlaying()) {
      if (action !== 'pictureInPicture') await this.player.act(action);
      return;
    }
    if (!this.media.has(nodeId) || action === 'mute' || action === 'unmute') return;
    if (action === 'pictureInPicture') await this.autoPip.toggle(nodeId);
    else await this.media.act(nodeId, action);
  }

  /**
   * Each window's card hears what changed: the media in its chords. Compared by
   * the watcher's version and which tabs, so artwork isn't compared byte by byte.
   */
  private syncMedia(): void {
    const playing = this.allMedia();
    for (const w of this.windows.values()) {
      const shown = mediaVisibleTo(this.store.state, w.id, playing);
      const key = `${this.media.version}:${this.player.version}:${shown.map((p) => p.nodeId).join(',')}`;
      if (this.mediaSent.get(w.id) === key) continue;
      this.mediaSent.set(w.id, key);
      send(w.shell.webContents, 'media:state', shown);
    }
  }

  findFor(contents: WebContents): FindInPage | undefined {
    const w = this.windowFor(contents);
    return w ? this.finders.get(w.id) : undefined;
  }

  /** A Peek that waited for the overlay opened (`AppWindow.markOverlayReady`): the popover follows the page now in front. */
  peekShown(w: AppWindow): void {
    this.syncPopover(w);
  }

  /** The tabs a link's card can show over: each window's own, but not under a page that fills the screen, which could draw one. */
  private syncAppLinks(): void {
    const shown = new Set<NodeId>();
    for (const w of this.windows.values()) {
      // Its pages go a moment after it.
      if (w.window.isDestroyed()) continue;
      // Peek's page while it's open, and not the tab under it (#904).
      const nodeId = this.peeks.nodeOf(w) ?? activeTabId(this.store.state, w.id);
      if (nodeId && !w.inPageFullScreen && !w.window.isMinimized()) shown.add(nodeId);
    }
    // A mini window's page, while its card can be seen (#904, Neon's B2), and not while one of the page's own questions is up: the two
    // never show together, and the app-link card's moment starts again once the question's answered (B3).
    for (const mini of this.minis.all()) {
      const page = pageOf(mini.page);
      if (mini.showing && page && !this.dialogCards.over(page)) shown.add(mini.nodeId);
    }
    this.appLinks.onScreen(shown);
    this.syncMiniAppLinks();
  }

  /**
   * An address the person entered that opens another program: asked about over the tab they're in, whatever tab it was for, and
   * never loaded (load-gate.ts), so no tab is left with it. True if it was one.
   */
  enteredProgram(w: AppWindow, url: string): boolean {
    const contents = w.activeTabContents;
    if (isInternalUrl(url) || !handedOver(url, contents?.session ?? this.options.profileSession('default'))) return false;
    const nodeId = activeTabId(this.store.state, w.id);
    if (nodeId) this.appLinks.typed(nodeId, url);
    return true;
  }

  /** The answer to a link's card: for the tab its window shows, from that window's own cards. */
  answerAppLink(sender: WebContents, id: number, open: boolean, always = false): void {
    const windowId = this.popoverWindow(sender, 'cards');
    const w = windowId ? this.windows.get(windowId) : undefined;
    if (w) this.appLinks.respond(this.peeks.nodeOf(w) ?? activeTabId(this.store.state, w.id), id, open, always);
  }

  /** Settings' *Remove* of a site's *Always* (#899), with Undo in the window you used last. */
  forgetAppLink(origin: string, kind: string): void {
    const undo = this.appLinks.forgetSaved(origin, kind);
    if (undo) this.lastNormalWindow()?.toast({ id: `app-link:${undo.token}`, message: undo.message, action: { label: 'Undo', appLink: undo.token } });
  }

  /** The answer to the card as you add an extension, from that window's own cards. */
  answerExtensionAdd(sender: WebContents, id: number, answer: 'add' | 'cancel' | 'store'): void {
    const windowId = this.popoverWindow(sender, 'cards');
    if (windowId) this.extensions.adding.respond(windowId, id, answer);
  }

  /** The answer to a held update's card, from that window's own cards. */
  async answerExtensionUpdate(sender: WebContents, id: number, update: boolean): Promise<void> {
    const windowId = this.popoverWindow(sender, 'cards');
    if (windowId) await this.extensions.held.answer(windowId, id, update);
  }

  answerExtensionAsk(sender: WebContents, id: number, allow: boolean): void {
    const windowId = this.popoverWindow(sender, 'cards');
    if (windowId) this.extensions.asks.respond(windowId, id, allow);
  }

  /** A window comes to the front. */
  private windowFocused(w: AppWindow): void {
    // A click that brings the window to the front isn't its card's (#712), nor an extension's card that asks for more's (#732).
    this.appLinks.refocused(this.peeks.nodeOf(w) ?? activeTabId(this.store.state, w.id));
    this.extensions.asks.moved(w.id);
    this.lastWindowId = w.id;
    if (!w.isPrivate) this.agentWindowFocused?.(w.id);
    // An update that asks for more, which nobody was there to be told of.
    this.extensions.held.tell();
    this.settingsWindow?.update(this.settingsSnapshot());
    this.options.windowFocused?.();
  }

  extensionAskSeen(sender: WebContents, id: number): void {
    const windowId = this.popoverWindow(sender, 'cards');
    if (windowId) this.extensions.asks.seen(windowId, id);
  }

  private syncPopovers(): void {
    this.syncAppLinks();
    for (const w of this.windows.values()) if (!w.window.isDestroyed()) this.drawPopover(w);
  }

  private syncPopover(w: AppWindow): void {
    this.syncAppLinks();
    this.drawPopover(w);
  }

  /** The frame says something in this tab's page's place: why it didn't load, that it crashed, a warning, the player. */
  private explained(nodeId: NodeId): boolean {
    const live = this.store.state.live[nodeId];
    return Boolean(live?.error || live?.crashed || live?.threat || live?.player);
  }

  /**
   * Keep one window's popover and frame in step with its active tab: the
   * find bar closes when its page isn't shown any more, a page that failed or
   * crashed is hidden behind the frame's explanation, and the popover gets
   * fresh state only when something it shows changed.
   */
  private drawPopover(w: AppWindow): void {
    const find = this.finders.get(w.id);
    // Find works on the focused pane, or Peek's page over it; it closes when focus moves elsewhere.
    if (find?.target && find.target !== (this.peeks.contents(w) ?? w.activeTabContents)) find.close(false);
    const state = this.store.state;
    // The frame explains errors and crashes (pane by pane), and holds first run's cards, instead of the page.
    const onboarding = !state.settings.onboarded && !w.isPrivate;
    const hidden = new Set<WebContents>();
    for (const nodeId of shownTabs(state, w.id)) {
      const contents = this.tabs.get(nodeId)?.webContents;
      if (contents && (onboarding || this.explained(nodeId))) hidden.add(contents);
    }
    w.setHiddenPanes(hidden);
    // The menu under a field: closed once its page isn't on screen, else the popover goes under the field.
    this.passwordAssist.check(w.id);
    w.setMenuAnchor(this.passwordAssist.anchorFor(w.id));
    // The menu's own view gets the menu and the chord's look, nothing of the cards; each sent only when it changes.
    const menuPage = w.menuPage;
    if (menuPage) {
      const menu = this.menuState(w);
      const menuJson = JSON.stringify(menu);
      if (this.menuSent.get(w.id) !== menuJson) {
        this.menuSent.set(w.id, menuJson);
        send(menuPage, 'popover:state', menu);
      }
    }
    const popover = this.popoverState(w);
    // A box that takes a secret or a yes of yours goes over a page's card, and the card waits (#797). An extension's card that asks for more also goes over
    // its popup (#732): nothing the extension or a site draws in the window lies over its words. A window any extension made over this one ends its
    // card (extensions/index.ts, `ownWindowOver`).
    w.setPopoverOver(Boolean(popover.auth || popover.passkey || popover.passwordsUnlock || popover.passwordSave || popover.extensionAsk), Boolean(popover.extensionAsk));
    // Centered only while the connect card is all it shows: find and the page's prompts keep their corner.
    // The password menu counts as something else it shows (it hangs from its field, not the page's top).
    const { agentCard, moves: _moves, covered: _covered, theme: _theme, interface: _interface, ...others } = popover;
    w.setPopoverCentered(Boolean(agentCard) && Object.values(others).every((v) => !v));
    // Whether it has a card at all, from here, not from the size the popover reports late (#245, Neon's B1). The
    // password menu is the menu's own view, not a card.
    const { passwordMenu: _menu, ...cards } = others;
    const hasCards = Boolean(agentCard) || Object.values(cards).some(Boolean);
    if (hasCards) w.ensurePopoverLoaded();
    w.setCards(hasCards);
    const json = JSON.stringify(popover);
    if (this.popoverSent.get(w.id) === json) return;
    this.popoverSent.set(w.id, json);
    send(w.popover.webContents, 'popover:state', popover);
    // A sign-in box, passkey choice or passwords unlock takes the keyboard, ready to answer, unless you've left it (#797).
    // Once none asks, the cards left don't own the keyboard it was given (#200).
    w.setBoxes([popover.auth && `auth:${popover.auth.id}`, popover.passkey && `passkey:${popover.passkey.id}`, popover.passwordsUnlock && `passwords:${popover.passwordsUnlock.id}`].filter((box): box is string => Boolean(box)));
  }

  /** What the card over a page shows (#240): that page's question, in its chord's colors; or a mini window's app-link card (#904). */
  pageDialogState(card: WebContents): PageDialogState {
    return this.appLinkCards.pageOf(card) ? this.appLinkCards.stateOf(card) : this.dialogCards.stateOf(card);
  }

  pageDialogDrawn(card: WebContents, id: number): void {
    const own = this.appLinkCards.pageOf(card);
    if (own) {
      const nodeId = this.tabs.floatingNodeFor(own);
      if (!nodeId || this.appLinks.promptFor(nodeId)?.id !== id) return;
      this.appLinkCardOf.get(nodeId)?.show();
      // Its moment counts from now, as it's drawn, not from when it was asked for (#904, Neon's S4).
      this.appLinks.refocused(nodeId);
      return;
    }
    const contents = this.dialogCards.pageOf(card);
    if (contents) this.pageDialogs.drawn(contents, id);
  }

  /** A mini window's app-link card's answer (#904): for its own page alone. */
  answerMiniAppLink(card: WebContents, id: number, open: boolean): void {
    const page = this.appLinkCards.pageOf(card);
    const nodeId = page && this.tabs.floatingNodeFor(page);
    if (nodeId && this.minis.has(nodeId)) this.appLinks.respond(nodeId, id, open);
  }

  /** Your answer, in that page's own card: it reaches no other page's question. */
  answerPageDialog(card: WebContents, id: number, answer: { ok: boolean; text: string; stop: boolean }): void {
    // With something over the card, it can't be answered: the card is yours to answer again (#797).
    if (!this.dialogCards.mayAnswer(card)) throw new Error('dialog:answer: the card waits under something');
    const contents = this.dialogCards.pageOf(card);
    if (contents) this.pageDialogs.respond(contents, id, answer);
  }

  /** A page's tab starts to go elsewhere: whether that's yours (page-dialogs.ts' `leaving`). */
  private leavingPage(contents: WebContents, initiator: unknown): void {
    this.pageDialogs.leaving(contents, (lastAsked) =>
      startsAfresh({ byPage: Boolean(initiator), called: yourLoadStarting(contents), lastInput: lastGestureIn(contents), lastAsked, now: Date.now() }),
    );
  }

  /** A command of yours, from this window if it's from one. One that would close pages with unsaved changes asks first, and is done if you leave (#144). */
  yours(command: Command, from?: AppWindow): void {
    if (this.mayDo([command], () => this.yours(command, from), from)) this.store.dispatch(command);
  }

  /** Do this once its commands may be done: at once, or when you leave. It rejects if you stay. For callers that wait (extensions). */
  onceMayDo<T>(commands: readonly Command[], work: () => T, from?: AppWindow): Promise<T> {
    return new Promise((done, fail) => {
      const go = () => {
        if (!this.mayDo(commands, go, from, () => fail(new Error('A page with unsaved changes is in the way, and stays')))) return;
        try {
          done(work());
        } catch (error) {
          fail(error as Error);
        }
      };
      go();
    });
  }

  /** Whether these may be done now. If not, a page that would close is asked first, and `again` comes back here; on *Stay*, `stayed`. */
  mayDo(commands: readonly Command[], again: () => void, from?: AppWindow, stayed?: () => void): boolean {
    const used = this.leaveGuard.used();
    if (used.length === 0) return true;
    const peeks = new Map([...this.windows.values()].map((w) => [this.peeks.contents(w), w.id]));
    // A popup's own window stays as it is when its sign-ins' proxy changes.
    const profileOf = (page: WebContents) => (this.ownWindows.has(page) ? undefined : this.options.adBlocking.profileOf(page));
    const pages = used.map((page): UsedPage<WebContents> => ({ page, nodeId: this.tabs.nodeFor(page), peekOf: peeks.get(page), profileId: profileOf(page) }));
    return this.leaveGuard.free(closedBy(this.store.state, commands, pages, () => uuidv7()), again, from, stayed);
  }

  /** Whether a window may close: its Peek goes with it, a private one's tabs, and with the last one (but on macOS) everything. */
  private mayCloseWindow(w: AppWindow): boolean {
    if (this.quitting) return true;
    // The last one: Chord quits with it. A card may have opened another window meanwhile (the last was a private one, the
    // page isn't), so it's the quit that's done again, not this window's close.
    if (this.windows.size === 1 && this.minis.count === 0 && process.platform !== 'darwin') return this.mayQuit(() => app.quit());
    const again = () => void (w.window.isDestroyed() || w.window.close());
    const chord = w.isPrivate ? this.store.state.windows[w.id]?.activeChordId : undefined;
    const peek = this.peeks.contents(w);
    const goes = (contents: WebContents) => {
      const nodeId = chord ? this.tabs.nodeFor(contents) : undefined;
      return contents === peek || Boolean(nodeId && nodeOf(this.store.state, nodeId)?.chordId === chord);
    };
    return this.leaveGuard.free(this.leaveGuard.used().filter(goes), again, w);
  }

  /**
   * Whether Chord may quit now. If not, its pages are asked first, one card for all of them, and `again` is called if you leave;
   * `stayed` if you stay (or another question took this one's place).
   */
  mayQuit(again: () => void, stayed?: () => void): boolean {
    if (this.quitting || Date.now() < this.mayGoUntil) return true;
    if (!this.leaveGuard.free(this.leaveGuard.used(), again, undefined, stayed)) return false;
    // What follows (an update's installer, the last window going) quits a moment later: not asked again.
    this.mayGoUntil = Date.now() + QUITS_WITHIN_MS;
    return true;
  }

  /** Chord quits now whatever its pages have: nobody is there to ask (a signal). */
  quitsAnyway(): void {
    this.mayGoUntil = Date.now() + QUITS_WITHIN_MS;
  }

  /** Close Peek, as Esc, a click outside it and the sidebar do; what its page asks first may keep it, and `then` waits with it. */
  closePeek(w: AppWindow, then: () => void = () => undefined): void {
    const peek = this.peeks.contents(w);
    if (peek && !this.leaveGuard.free([peek], () => this.closePeek(w, then), w)) return;
    this.peeks.close(w);
    then();
  }

  /**
   * One card for these pages, over the one you see (in the window you were in, or used last), or else the first. That one
   * comes to the front if this is your doing (not `byPage`): in the window you did it in, if it can show it. False when no
   * window can: then nothing is asked, and nothing waits for what nobody can see.
   */
  private askToLeave(asked: () => WebContents[], byPage: boolean, answered: (leave: boolean | null) => void, from?: AppWindow): boolean {
    // One may have gone while a Peek in the way was asked about, or have another page by now.
    const pages = asked();
    if (pages.length === 0) return (answered(true), true);
    const here = [from, this.lastWindow(), ...this.windows.values()].filter((w): w is AppWindow => Boolean(w && !w.window.isDestroyed()));
    const seen = here.flatMap((w) => (w.peekContents ? [w.peekContents] : w.paneContents)).map((contents) => this.readers.pageOf(contents) ?? contents);
    const over = seen.find((contents) => pages.includes(contents)) ?? pages.find((contents) => !this.tabs.nodeFor(contents)) ?? pages[0]!;
    // Its card is over the page itself: reader view is left for it.
    const nodeId = this.tabs.nodeFor(over);
    if (nodeId) this.readers.leave(nodeId);
    if (!byPage) {
      const w = nodeId ? this.windowToShow(nodeId, here) : this.windowFor(over);
      // A Peek there would be in the way, and goes as its window shows something else: if you used it, it's asked about first.
      const peek = w && this.peeks.contents(w);
      if (peek && peek !== over) {
        const then = () => void (this.askToLeave(asked, byPage, answered, w) || answered(true));
        if (!this.leaveGuard.free([peek], then, w, () => answered(false))) return true;
        this.peeks.close(w);
      }
      if (!this.bringUp(over, nodeId, w)) {
        console.warn('[chord] a page with unsaved changes has no window to ask in: going on without');
        return false;
      }
    }
    const frames = [over, ...pages.filter((contents) => contents !== over)].map((contents) => contents.mainFrame);
    this.pageDialogs.askToLeave(over, leavingPages(frames, (id) => extensionAmong(pages, id)), answered);
    return true;
  }

  /** The window that shows this tab, or the first of these that can; one is opened if none can (you closed the last of its side). */
  private windowToShow(nodeId: NodeId, windows: readonly AppWindow[]): AppWindow | undefined {
    const state = this.store.state;
    const chordId = nodeOf(state, nodeId)?.chordId;
    if (!chordId) return undefined;
    const can = (w: AppWindow) => (w.isPrivate ? state.windows[w.id]?.activeChordId === chordId : !isPrivateChord(state, chordId));
    const found = windows.find((w) => shownTabs(state, w.id).includes(nodeId)) ?? windows.find((w) => can(w) && !this.peeks.contents(w)) ?? windows.find(can);
    if (found || isPrivateChord(state, chordId)) return found;
    this.start();
    return [...this.windows.values()].find((w) => can(w));
  }

  /** This page in front, with the keyboard: its tab, its window. False when it has no window to be in. */
  private bringUp(contents: WebContents, nodeId: NodeId | undefined, w: AppWindow | undefined): boolean {
    if (w && nodeId && !shownTabs(this.store.state, w.id).includes(nodeId)) this.store.dispatch({ t: 'tab.activate', windowId: w.id, nodeId });
    const window = w?.window ?? this.minis.windowFor(contents) ?? this.ownWindows.get(contents);
    if (!window || window.isDestroyed() || (w && w.peekContents !== contents && !w.paneContents.includes(contents))) return false;
    if (window.isMinimized()) window.restore();
    if (!window.isFocused()) window.focus();
    // The command bar would be over it.
    w?.closeOverlay();
    contents.focus();
    return true;
  }

  /** A load of yours was kept back: the tab has its page's address again, not the one it was sent to. */
  private stayedOn(contents: WebContents): void {
    const nodeId = this.tabs.nodeFor(contents);
    const node = nodeId ? nodeOf(this.store.state, nodeId) : undefined;
    if (node?.kind !== 'tab') return;
    const url = contents.mainFrame.url;
    if (node.url !== url) this.store.dispatch({ t: 'tab.updated', nodeId: node.id, url, title: contents.getTitle() });
  }

  /** What this page asks is Chord's card over it, for a page that's no tab's. (A tab's is told of its loads by tabs.ts.) */
  private asksInCard(contents: WebContents): void {
    this.pageDialogs.attach(contents);
    contents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) this.leavingPage(contents, details.initiator);
    });
    contents.on('did-navigate', () => this.pageDialogs.arrived(contents));
  }

  /** The same for one that's all of its window, which asks before it goes. */
  private asksInItsWindow(contents: WebContents, window: BrowserWindow | null): void {
    this.leaveGuard.attach(contents);
    contents.on('did-start-navigation', (details) => {
      if (details.isMainFrame) this.leaveGuard.started(contents, { byPage: Boolean(details.initiator), within: details.isSameDocument });
    });
    this.asksInCard(contents);
    if (!window) return;
    this.ownWindows.set(contents, window);
    // It asks its page as it closes, by itself (Electron's, not Chord's, as a tab's is).
    window.on('close', (event) => {
      if (contents.isDestroyed()) return;
      // #939: its page Chord is closing now: the window stays (out of sight) until that close's own last step.
      if (pageGoing(contents)) {
        if (!pageGoingClosed(contents)) event.preventDefault();
        return;
      }
      // A window of a group the assistant is acting in: Chord closes its page first, so nothing it sends as it goes is
      // sent; the window, out of sight meanwhile, goes with it.
      // Or an agent's held tab, or one windows of its group close through (#959): the same.
      if (closesThroughMain(contents)) {
        event.preventDefault();
        window.hide();
        void closeLeasedPage(contents).finally(() => void (window.isDestroyed() || window.destroy()));
        return;
      }
      this.leaveGuard.windowCloses(contents, () => void (window.isDestroyed() || window.close()));
    });
  }

  /** A tab whose page waits for your answer, or doesn't any more: its row says so, it's kept awake, and the assistant is told. */
  private markAsking(contents: WebContents, asking: boolean): void {
    const nodeId = asking ? this.tabs.nodeFor(contents) : this.askingTabs.get(contents);
    if (!nodeId) return;
    if (asking) this.askingTabs.set(contents, nodeId);
    else this.askingTabs.delete(contents);
    if (this.store.state.live[nodeId]) this.store.dispatch({ t: 'tab.live', nodeId, live: { asking } });
  }

  /** A floating page (Peek's, a mini window's) is a tab's now. */
  private pageAdopted(contents: WebContents, nodeId: NodeId): void {
    this.extensions.tabCreated(contents, nodeId);
    this.readers.detect(nodeId);
    this.adoptedAsking(contents);
    this.safeBrowsing.adopted(contents);
  }

  /** Peek's or a mini window's page is a tab now: if it was asking as it became one, its tab is. */
  private adoptedAsking(contents: WebContents): void {
    if (this.pageDialogs.current(contents)) this.markAsking(contents, true);
  }

  /** Each mini window's app-link card (#904): there while its page has one on screen (never under one of the page's own questions). */
  private syncMiniAppLinks(): void {
    const open = new Set<NodeId>();
    for (const mini of this.minis.all()) {
      const page = pageOf(mini.page);
      const prompt = page && !mini.promoted && !this.dialogCards.over(page) ? this.appLinks.promptFor(mini.nodeId) : null;
      if (!page || !prompt) continue;
      open.add(mini.nodeId);
      let card = this.appLinkCardOf.get(mini.nodeId);
      if (!card) {
        card = this.appLinkCards.create(page);
        this.appLinkCardOf.set(mini.nodeId, card);
      }
      card.update();
    }
    for (const [nodeId, card] of this.appLinkCardOf) {
      if (open.has(nodeId)) continue;
      this.appLinkCardOf.delete(nodeId);
      card.close();
    }
  }

  /** The window that shows this page has its card placed, or taken off: a Chord window's, a mini window's, a popup's own. */
  private placeDialogCard(contents: WebContents): void {
    for (const w of this.windows.values()) w.placeCards();
    this.minis.forContents(contents)?.placeCard();
    // A mini window's page question came or went (answered, or its page moved on): its app-link card follows (#904, Neon's B3).
    if (this.minis.forContents(contents)) this.syncAppLinks();
    const own = this.ownWindows.get(contents);
    if (own && !own.isDestroyed()) placePopupCard(own, this.dialogCards.over(contents));
  }

  private dialogStateFor(contents: WebContents | undefined): Omit<PageDialogState, 'shown'> {
    const state = this.store.state;
    const nodeId = contents && (this.tabs.nodeFor(contents) ?? this.popupOpener.get(contents));
    const w = contents && this.windowFor(contents)?.id;
    // A mini window's is the chord it's in. An extension's popup: its window's. Its own window: that of the window you used last.
    const windowId = w ?? this.extensions.popupOf(contents)?.windowId ?? this.lastNormalWindow()?.id;
    const chordId = (nodeId ? nodeOf(state, nodeId)?.chordId : undefined) ?? (contents && this.minis.forContents(contents)?.target) ?? (windowId ? state.windows[windowId]?.activeChordId : undefined);
    return {
      theme: (chordId ? state.chords[chordId]?.theme : undefined) ?? null,
      interface: state.settings.interface,
      reducedMotion: state.settings.motion.followSystem && systemInfo().prefersReducedMotion,
      dialog: contents ? this.pageDialogs.current(contents) : null,
      appLink: null,
    };
  }

  /**
   * A page whose question's frame went, and that can't be let go on (page-dialogs.ts): its tab is made again, as it is
   * when its session changes (holdTabs), and says why.
   */
  private remakeStuck(contents: WebContents): void {
    const nodeId = this.tabs.nodeFor(contents);
    if (!nodeId) return;
    const windows = [...this.windows.values()].filter((w) => shownTabs(this.store.state, w.id).includes(nodeId));
    if (windows.length === 0) return void this.store.dispatch({ t: 'tab.sleep', nodeId });
    this.tabs.sleep(nodeId);
    this.histories.touch(nodeId, true);
    for (const w of windows) {
      this.showPanes(w);
      w.toast({ id: `dialog-stuck:${nodeId}`, message: 'Chord loaded this page again. Part of it went away while it was asking you something.' });
    }
  }

  /** Run an action for the window that owns this contents (keys, the shell's buttons, the command bar). */
  run(action: ActionId, from: WebContents): boolean {
    // A key in the card over a page that asks (#240) acts for that page: closing its tab, switching, reloading.
    // A card's keys are its page's: a page question's, or a mini window's app-link card's (#904, Neon's S1 on #911).
    const contents = this.dialogCards.pageOf(from) ?? this.appLinkCards.pageOf(from) ?? from;
    // A key in a tab's developer tools (or their window's bar) acts for that tab.
    const devtoolsOf = this.devtools.nodeOf(contents);
    if (devtoolsOf) return this.runInDevtools(action, devtoolsOf, contents);
    const own = this.windowFor(contents);
    if (own) return this.runAction(action, own, contents);
    const other = this.otherWindow(contents, null);
    return other ? this.runElsewhere(action, other) : false;
  }

  /**
   * The window of Chord's that isn't a browser window (#840), by contents in it or by itself: Settings, a mini window,
   * developer tools Electron made a window for (a mini window's, Peek's), an extension's own, a popup a page opened.
   */
  private otherWindow(contents: WebContents | null, window: BaseWindow | null): OtherWindow | null {
    if (window?.isDestroyed()) return null;
    // The window in front says which it is. A page says only where there's no window to go by: the one with the keyboard
    // may be another window's than the one in front.
    const from = !window && contents && !contents.isDestroyed() ? contents : null;
    const settings = this.settingsWindow;
    if (settings && (window ? window === settings.window : from !== null && from === settings.view.webContents)) return { kind: 'settings', window: settings.window, page: pageOf(settings.view) ?? null };
    // Not one fading out after Open in: its page is a tab's by then.
    const miniWindow = window ?? (from ? this.minis.windowFor(from) : undefined);
    const miniPage = miniWindow ? this.minis.contentsIn(miniWindow) : undefined;
    if (miniWindow && miniPage) return { kind: 'mini', window: miniWindow, page: miniPage };
    const popup = window instanceof BrowserWindow ? window : from ? BrowserWindow.fromWebContents(from) : null;
    if (popup && !popup.isDestroyed() && (this.extensions.isOwnWindow(popup) || this.popupOpener.has(popup.webContents))) return { kind: 'page', window: popup, page: popup.webContents };
    if (from?.getURL().startsWith('devtools://') && !this.devtools.nodeOf(from)) {
      const of = webContents.getAllWebContents().find((page) => page.devToolsWebContents === from);
      if (of) return { kind: 'devtools', window: null, page: null, close: () => of.closeDevTools() };
    }
    return null;
  }

  /** A shortcut in one of those (other-windows.ts). False: it's that window's own key. */
  private runElsewhere(action: ActionId, other: OtherWindow): boolean {
    const { kind, window, page } = other;
    switch (elsewhere(action, kind)) {
      case 'close':
        if (other.close) other.close();
        else window?.close();
        return true;
      case 'app':
        this.runForTheApp(action);
        return true;
      case 'zoom':
        if (page) this.zoomElsewhere(action, kind, page);
        return true;
      case 'fullscreen':
        window?.setFullScreen(!window.isFullScreen());
        return Boolean(window);
      case 'page':
        if (!page) return false;
        // A mini window's page is a tab's, and goes about it as one does.
        if (kind === 'mini') return this.minis.run(action, page);
        if (action === 'nav.back') this.tabs.go(page, 'back', true);
        else if (action === 'nav.forward') this.tabs.go(page, 'forward', true);
        else if (action === 'nav.reload' || action === 'nav.hardReload') this.tabs.reload(page, { ignoreCache: action === 'nav.hardReload', yours: true });
        else if (action === 'address.copy') clipboard.writeText(page.getURL());
        else if (action === 'page.print') page.print();
        else this.toggleDevtoolsOf(page);
        return true;
      case 'nothing':
        return false;
    }
  }

  /** Zoom in a window of its own: a page's as its site's; Settings over the interface size, until it's closed. */
  private zoomElsewhere(action: ActionId, kind: OtherKind, page: WebContents): void {
    const step = action === 'view.zoomIn' ? 1 : -1;
    if (kind !== 'settings' && zoomHost(page.getURL())) {
      if (action === 'view.zoomReset') this.siteZoom.reset(page);
      else this.siteZoom.step(page, step);
      return;
    }
    const base = kind === 'settings' ? uiScale() : 1;
    page.setZoomFactor(action === 'view.zoomReset' ? base : zoomStep(page.getZoomFactor() / base, step) * base);
  }

  /**
   * The app's own, pressed away from its browser windows: done in the one used last. A new tab and History open in it, so
   * a normal one (a private window has no History), made if there's none, and brought forward.
   */
  private runForTheApp(action: ActionId): void {
    const opens = action === 'tab.new' || action === 'app.history';
    let w = this.lastNormalWindow() ?? (opens ? undefined : this.lastWindow());
    if (!w && opens) w = this.windows.get(this.newWindow());
    if (!w) return this.runWithNoWindow(action);
    if (opens) {
      if (w.window.isMinimized()) w.window.restore();
      w.window.focus();
    }
    this.runAction(action, w);
  }

  /** macOS, with every window closed: Settings still opens, ⌘N and ⌘⇧N still make one, and Chord quits. */
  private runWithNoWindow(action: ActionId): void {
    if (action === 'app.settings' || action === 'app.shortcuts') this.openSettings(action === 'app.shortcuts' ? 'shortcuts' : undefined);
    else if (action === 'window.new' || action === 'window.newPrivate') this.newWindow({ private: action === 'window.newPrivate' });
    else if (action === 'app.quit') app.quit();
  }

  /**
   * A reserved key pressed in a tab's developer tools, as Chrome has them:
   * F12 closes them, reloading reloads their page. Docked, the rest act in
   * their window as from the page beside them (it's the focused pane by
   * then). In their own window, closing it (⌘W) closes them; other keys are
   * DevTools' own.
   */
  private runInDevtools(action: ActionId, nodeId: NodeId, contents: WebContents): boolean {
    const page = pageOf(this.tabs.get(nodeId));
    switch (action) {
      case 'app.devtools':
        this.devtools.close(nodeId);
        return true;
      case 'app.devtoolsWindow':
        this.devtools.toggleWindow(nodeId, true);
        return true;
      case 'nav.reload':
        if (page) this.reloadPage(page);
        return true;
      case 'nav.hardReload':
        if (page) this.reloadPage(page, { ignoreCache: true });
        return true;
      case 'app.quit':
        app.quit();
        return true;
    }
    if (this.devtools.placeOf(nodeId) === 'docked') {
      const w = this.windows.get(this.windowShowing(nodeId) ?? '');
      return w ? this.runAction(action, w, contents) : false;
    }
    return this.runElsewhere(action, { kind: 'devtools', window: this.devtools.windowOf(nodeId), page: null, close: () => this.devtools.close(nodeId) });
  }

  /** Inspect, from a page's right-click menu: a tab's developer tools where they live; Peek's or a mini window's, popped out. */
  private inspectAt(contents: WebContents, nodeId: NodeId, x: number, y: number): void {
    if (this.tabs.get(nodeId)?.webContents === contents) {
      this.devtools.inspect(nodeId, x, y);
      return;
    }
    this.toggleDevtoolsOf(contents, { x, y });
  }

  /** The DevTools session for a chord's pages: what they fetch (source maps) goes to the page's site, so a private window's stays in its memory, and a chord's own proxy carries it. */
  private devtoolsSessionOf(chord: { profileId: string; proxy?: unknown } | undefined): Session {
    return this.options.devtoolsSession(chord && (isPrivateProfile(chord.profileId) || chord.proxy) ? chord.profileId : null);
  }

  /** A page that isn't a tab's (Peek's, a mini window's, a popup's, an extension's window's): its DevTools in a window, in the DevTools session of the chord whose sign-ins it has. */
  toggleDevtoolsOf(page: WebContents, inspect?: { x: number; y: number }): void {
    if (page.isDestroyed()) return;
    const profileId = this.options.profileOf(page.session);
    const chords = Object.values(this.store.state.chords).filter((c) => c.profileId === profileId);
    const chord = chords.find((c) => c.proxy) ?? chords[0];
    toggleDevtoolsWindow(page, this.devtoolsSessionOf(chord), inspect);
  }

  /**
   * Developer tools' header in the shell (a tab its window shows), or the bar
   * of their window (its own tab): close, pop out, dock, the other side, and
   * the edge between them and the page, dragged live and saved when let go.
   */
  devtoolsAction(sender: WebContents, action: DevtoolsAction): void {
    const barOf = this.devtools.nodeOfBar(sender);
    if (barOf) {
      if (action.do === 'dock') this.devtools.dock(barOf, true);
      else if (action.do === 'close') this.devtools.close(barOf);
      return;
    }
    const w = this.windowFor(sender);
    if (!w) return;
    const settings = this.store.state.settings.devtools;
    switch (action.do) {
      case 'resize':
        if (!action.done) return w.dragDevtools(action.size);
        this.store.dispatch({ t: 'settings.set', settings: { devtools: settings.side === 'right' ? { width: action.size } : { height: action.size } } });
        w.dragDevtools(null);
        return;
      case 'side':
        this.store.dispatch({ t: 'settings.set', settings: { devtools: { side: action.side } } });
        return;
    }
    const nodeId = action.nodeId;
    if (!nodeId || !shownTabs(this.store.state, w.id).includes(nodeId)) return;
    if (action.do === 'close') this.devtools.close(nodeId);
    else if (action.do === 'window') this.devtools.popOut(nodeId);
    else this.devtools.dock(nodeId);
  }

  /** Whether a tab's developer tools may open: any web page; Chord's own pages only in development builds, as Inspect Chord UI. */
  private devtoolsAllowed(nodeId: NodeId): boolean {
    const node = nodeOf(this.store.state, nodeId);
    return node?.kind === 'tab' && (!app.isPackaged || !isInternalUrl(node.url));
  }

  /**
   * A menu item, or a key no page kept (the menu's accelerators): in the window it came from, the one in front. In any
   * other, or with none in front (macOS: all minimized or closed; a folder, save or print dialog), only the app's own:
   * no tab that isn't in front is acted on (#840).
   */
  private runInFocusedWindow(action: ActionId, from?: BaseWindow): void {
    const focused = from ?? BaseWindow.getFocusedWindow();
    const contents = webContents.getFocusedWebContents();
    const own = [...this.windows.values()].find((x) => x.window === focused);
    if (own) return void this.runAction(action, own, contents);
    // Developer tools in a window of their own.
    const of = contents && !contents.isDestroyed() ? this.devtools.nodeOf(contents) : undefined;
    if (contents && of && (!focused || focused === this.devtools.windowOf(of))) return void this.run(action, contents);
    const other = this.otherWindow(contents, focused);
    if (other) return void this.runElsewhere(action, other);
    if (elsewhere(action, 'settings') === 'app') this.runForTheApp(action);
  }

  /** The normal browser window used most recently: Settings acts on it, never on a private window. */
  lastBrowserWindow(): AppWindow | undefined {
    return this.lastNormalWindow();
  }

  /** Where sync stands, to Settings if it's open (Your data → Sync). */
  /**
   * The window whose popover page this is, for the password channels: the cards' page (`cards`: the save card, its
   * eye) or the menu's view (`menu`: choosing a row). Neither answers for the other (passwords/senders.ts).
   */
  popoverWindow(sender: WebContents, view: 'cards' | 'menu'): WindowId | null {
    const pages = [...this.windows.values()].map((w) => ({ id: w.id, cards: w.popover.webContents, menu: w.menuPage }));
    return popoverSender(pages, sender, view);
  }

  /** What the menu's own view is sent: the menu under a field and the chord's look; every card left out. */
  menuState(w: AppWindow): PopoverState {
    const state = this.store.state;
    const model = state.windows[w.id];
    return {
      moves: 0,
      covered: w.menuCover(),
      theme: model ? (state.chords[model.activeChordId]?.theme ?? null) : null,
      interface: state.settings.interface,
      find: null,
      permission: null,
      appLink: null,
      extensionAdd: null,
      extensionUpdate: null,
      extensionAsk: null,
      share: null,
      auth: null,
      passkey: null,
      passwordsUnlock: null,
      passwordMenu: this.passwordAssist.menuFor(w.id),
      passwordSave: null,
      safeBrowsingOffer: false,
      drm: null,
      effects: null,
      sitePermissions: null,
      agentCard: null,
    };
  }

  /** The state for whichever of the window's popover pages asks: the menu's view gets only the menu's. */
  popoverStateFor(sender: WebContents, w: AppWindow): PopoverState {
    return sender === w.menuPage ? this.menuState(w) : this.popoverState(w);
  }

  /** Context-menu / mini-window site permissions hook for a web page. */
  private sitePermissionsMenu(contents: WebContents): {
    forUrl(url: string): { origin: string; decisions: Partial<Record<SitePermission, PermissionDecision>> } | null;
    set(origin: string, permission: SitePermission, decision: PermissionDecision | null): void;
    openSettings?(): void;
  } {
    const scope = () => this.options.permissions.scopeOf(contents);
    return {
      forUrl: (url) => {
        const s = scope();
        return s === undefined ? null : this.options.permissions.decisionsFor(s, url);
      },
      set: (origin, permission, decision) => {
        const s = scope();
        if (s !== undefined) this.options.permissions.setDecision(s, origin, permission, decision);
      },
      openSettings: () => this.openSettings('sites'),
    };
  }

  /** The Site permissions popover card for `w`, or null if closed or the active tab moved to another origin. */
  private sitePermissionsCardFor(w: AppWindow): SitePermissionsCard | null {
    const want = this.sitePermissionsOpen.get(w.id);
    if (!want) return null;
    const contents = w.activeTabContents;
    if (!contents || contents.isDestroyed()) {
      this.sitePermissionsOpen.delete(w.id);
      return null;
    }
    const scope = this.options.permissions.scopeOf(contents);
    const info = scope === undefined ? null : this.options.permissions.decisionsFor(scope, contents.getURL());
    if (!info || info.origin !== want) {
      this.sitePermissionsOpen.delete(w.id);
      return null;
    }
    return { origin: info.origin, host: info.host, decisions: info.decisions, private: w.isPrivate };
  }

  /** Toggle the Site permissions popover card for the active tab's http(s) origin. */
  toggleSitePermissions(w: AppWindow): void {
    const contents = w.activeTabContents;
    if (!contents || contents.isDestroyed()) return;
    const scope = this.options.permissions.scopeOf(contents);
    const info = scope === undefined ? null : this.options.permissions.decisionsFor(scope, contents.getURL());
    if (!info) return;
    if (this.sitePermissionsOpen.get(w.id) === info.origin) this.sitePermissionsOpen.delete(w.id);
    else this.sitePermissionsOpen.set(w.id, info.origin);
    this.drawPopover(w);
  }

  closeSitePermissions(w: AppWindow): void {
    if (!this.sitePermissionsOpen.delete(w.id)) return;
    this.drawPopover(w);
  }

  setSitePermissionFromPopover(w: AppWindow, origin: string, permission: SitePermission, decision: PermissionDecision | null): void {
    if (this.sitePermissionsOpen.get(w.id) !== origin) return;
    const contents = w.activeTabContents;
    if (!contents || contents.isDestroyed()) return;
    const scope = this.options.permissions.scopeOf(contents);
    if (scope === undefined) return;
    this.options.permissions.setDecision(scope, origin, permission, decision);
  }

  openSitePermissionsSettings(w: AppWindow): void {
    this.sitePermissionsOpen.delete(w.id);
    this.drawPopover(w);
    this.openSettings('sites');
  }

  /** The vault changed: popovers show the unlock card or don't, and Settings asks for its view again. */
  passwordsChanged(): void {
    this.passwordAssist.switched();
    this.syncPopovers();
    const contents = this.settingsWindow?.view.webContents;
    if (contents && !contents.isDestroyed()) send(contents, 'passwords:changed', null);
  }

  /** The vault locked: Settings hides a password it shows, without asking for its view again. */
  passwordsHide(): void {
    const contents = this.settingsWindow?.view.webContents;
    if (contents && !contents.isDestroyed()) send(contents, 'passwords:changed', { hide: true });
  }

  syncChanged(view: SyncView): void {
    const contents = this.settingsWindow?.view.webContents;
    if (contents && !contents.isDestroyed()) send(contents, 'sync:status', view);
  }

  private lastWindow(): AppWindow | undefined {
    return (this.lastWindowId ? this.windows.get(this.lastWindowId) : undefined) ?? this.windows.values().next().value;
  }

  /** The window used most recently that isn't private: where Settings, links from other apps and extensions act. */
  private lastNormalWindow(): AppWindow | undefined {
    const last = this.lastWindow();
    if (last && !last.isPrivate) return last;
    return [...this.windows.values()].find((w) => !w.isPrivate);
  }

  settingsSnapshot(): SettingsSnapshot {
    const state = this.store.state;
    const last = this.lastNormalWindow();
    const model = last ? state.windows[last.id] : undefined;
    const chord = model ? state.chords[model.activeChordId] : sortedChords(state)[0];
    return {
      settings: state.settings,
      chord: chord ? { id: chord.id, name: chord.name, icon: chord.icon, theme: chord.theme } : null,
      extensions: this.extensions.infos(),
      chords: sortedChords(state).map((c) => ({ id: c.id, name: c.name, icon: c.icon, profileId: c.profileId, theme: c.theme, ...(c.proxy ? { proxy: c.proxy } : {}) })),
      sitePermissions: state.sitePermissions,
      appLinksAlways: Object.entries(state.appLinksAlways).flatMap(([origin, kinds]) => Object.entries(kinds).map(([kind, { program }]) => ({ origin, kind, program }))),
      spellcheckLanguages: spellcheckLanguages(),
      linkRoutes: Object.values(state.linkRoutes).sort((a, b) => a.host.localeCompare(b.host)),
      effects: this.effects.sites(),
      assistantActing: buildActs(),
      dictation: this.hasDictation,
    };
  }

  /** Builds the menus from the current shortcuts and installs the app menu. */
  applyAppMenu(): void {
    this.appMenu = buildAppMenu((action, window) => this.runInFocusedWindow(action, window), this.store.state.presenting !== null);
    Menu.setApplicationMenu(this.appMenu);
  }

  /** The Settings window, when `contents` is its page: what its dialogs belong to. */
  settingsWindowOf(contents: WebContents): BaseWindow | null {
    return contents === this.settingsWindow?.view.webContents ? this.settingsWindow.window : null;
  }

  /** Settings is (or stops) recording a shortcut in this contents. Only the Settings view may ask. */
  setRecordingShortcut(contents: WebContents, recording: boolean): void {
    this.recordingIn = recording && contents === this.settingsWindow?.view.webContents ? contents : null;
  }

  openSettings(section?: string): void {
    if (this.settingsWindow) {
      this.settingsWindow.show(section);
      return;
    }
    if (this.quitting) return;
    this.settingsWindow = new SettingsWindow(this.options.uiSession, this.lastWindow()?.window.getBounds(), section, () => {
      this.settingsWindow = null;
      this.recordingIn = null;
    });
    // Recording a shortcut ends when Settings loses focus, whatever its page says.
    this.settingsWindow.window.on('blur', () => {
      this.recordingIn = null;
    });
    attachShortcuts(this.settingsWindow.view.webContents, this.keyboard);
    attachContextMenu(this.settingsWindow.view.webContents, {
      surface: 'ui',
      inspect: !app.isPackaged,
      searchEngine: () => this.store.state.settings.searchEngine,
      openTab: (url) => this.openUrlInLastWindow(url),
      placement: () => (this.settingsWindow ? { window: this.settingsWindow.window, x: 0, y: 0 } : undefined),
    });
  }

  /**
   * Links from other apps (Chord as the default browser). A link route sends
   * its site straight to its chord, as a tab. Otherwise it opens in a mini
   * window (Settings → General, the default) or as a tab in the normal window
   * used last. Never into a private window.
   */
  openExternalUrls(urls: readonly string[]): void {
    const state = this.store.state;
    const tabs: { url: string; chordId: string | null }[] = [];
    for (const url of urls) {
      const routed = routeFor(state, url);
      if (!routed && state.settings.externalLinks === 'mini') this.minis.show(url);
      else tabs.push({ url, chordId: routed });
    }
    if (tabs.length === 0) return;
    const w = this.normalWindowForLinks();
    if (!w) return;
    for (const { url, chordId } of tabs) {
      if (chordId && chordId !== this.store.state.windows[w.id]?.activeChordId) this.store.dispatch({ t: 'chord.activate', windowId: w.id, chordId });
      this.store.dispatch({ t: 'tab.open', windowId: w.id, url });
    }
    if (w.window.isMinimized()) w.window.restore();
    w.window.focus();
  }

  /** The normal window links go to: the one used last, after bringing windows back (macOS keeps running without any). */
  private normalWindowForLinks({ quiet = false } = {}): AppWindow | undefined {
    if (this.quitting) return undefined;
    if (this.windows.size === 0) this.start();
    if (!this.lastNormalWindow()) {
      const id = this.newWindow();
      if (quiet) this.quietWindows.add(id);
    }
    return this.lastNormalWindow();
  }

  private windowOfId(windowId: WindowId | undefined): AppWindow | undefined {
    return windowId ? this.windows.get(windowId) : undefined;
  }

  /**
   * A link the page menu couldn't open (#606, route 6), said in the window the page is in (a mini window's: the normal
   * window used last).
   */
  private menuRefused(w: AppWindow | undefined, why: MenuRefusal | 'mini' | 'reader'): void {
    const message = {
      limited: 'This link didn’t open: the page stopped Chord from opening it where it is.',
      changed: 'This link didn’t open: its page changed since the menu opened.',
      agent: 'This link didn’t open: an agent is using this tab, and its links open nothing.',
      address: 'This can’t open in a new tab from here: its address isn’t a web address.',
      mini: 'This link can’t open from a mini window: its frame runs no scripts. Open the page in a chord first.',
      reader: 'This link can’t open in a new tab: the site that opened this tab limited what it can do. Click it to go there in this tab.',
    }[why];
    (w ?? this.lastNormalWindow())?.toast({ id: `menu-refused:${Date.now()}`, message });
  }

  /**
   * The menu's open of a link in a frame whose scripts don't run (#613 r1, the planner's call): it can't open as the
   * frame's own popup, so a tab with the strictest mark (opaque) instead, never a fresh page: Chord makes its page with
   * those limits (#601), or its frame says why. In the window and chord of the page's tab, or Peek's; a mini window's
   * can't (it has no tab), and says so.
   */
  private openScriptless(nodeId: NodeId, url: string, background: boolean): void {
    if (this.minis.has(nodeId)) return this.menuRefused(this.lastNormalWindow(), 'mini');
    const node = nodeOf(this.store.state, nodeId);
    const peekWindow = this.peeks.windowOf(nodeId);
    const windowId = peekWindow ?? this.windowShowing(nodeId);
    // An agent's tab opens nothing, and its chord would drop the tab without a word (#613 r2): said as the agent's.
    if (!peekWindow && this.isAgentNode(nodeId)) return this.menuRefused(this.windowOfId(windowId), 'agent');
    const chordId = peekWindow ? this.peeks.chordOf(nodeId) : node?.chordId;
    if (!windowId || !chordId) return this.menuRefused(this.lastNormalWindow(), 'changed');
    const id = uuidv7();
    // In front: Peek gives way to it. Behind: Peek stays, and it's said with Show, as Peek's other links (#613 r2, N5).
    if (peekWindow && !background) this.peeks.close(this.windows.get(peekWindow)!);
    this.store.dispatch({ t: 'tab.open', windowId, url, background, chordId, id, sandbox: { state: 'marked', opaque: true } });
    if (peekWindow && background) this.windows.get(windowId)?.toast({ id: `opened-behind:${id}`, message: 'Opened in a new tab', action: { label: 'Show', command: { t: 'tab.activate', windowId, nodeId: id } } });
  }

  /**
   * Where Peek's page's new-tab links go as tabs (#606, SF9): Peek's window, in its pinned tab's chord. Only a window
   * that's there: none is ever made for it (#613 r1: a page's script could open Chord windows with no gesture). A mini
   * window's links are mini windows of their own (onMiniGuest).
   */
  private floatingHome(floatingId: NodeId): { windowId: WindowId; chordId: ChordId } | undefined {
    const peekWindow = this.peeks.windowOf(floatingId);
    const peekChord = this.peeks.chordOf(floatingId);
    return peekWindow && peekChord ? { windowId: peekWindow, chordId: peekChord } : undefined;
  }

  /**
   * "Open in" from a mini window: its page becomes the top tab of `chordId`
   * in a normal window (one already on that chord, else the one used last,
   * which switches to it). With the same sign-ins the live page moves,
   * history and all; with different ones it opens again there.
   */
  private promoteMini(nodeId: NodeId, chordId: string, page: WebContents): void {
    const state = this.store.state;
    const chord = state.chords[chordId];
    if (!chord || chord.private) return;
    // Before its first page came, its address is where it's going (Neon's NSF2, round 1 of #323).
    const url = this.tabs.floatingAddress(nodeId) ?? page.getURL();
    const onChord = [...this.windows.values()].find((x) => !x.isPrivate && state.windows[x.id]?.activeChordId === chordId);
    const w = onChord ?? this.normalWindowForLinks({ quiet: true });
    if (!w) return;
    // A mini window showing a popup's page (#613 r1: a mini window's new-tab link) has its mark: its tab carries it.
    const sandbox = this.tabs.floatingSandbox(nodeId);
    if (page.session === this.options.profileSession(chord.profileId)) {
      const view = this.tabs.adopt(nodeId);
      if (view) {
        this.store.dispatch({ t: 'tab.adopt', windowId: w.id, nodeId, chordId, url, title: page.getTitle(), live: liveOf(page), ...(sandbox ? { sandbox } : {}) });
        this.pageAdopted(page, nodeId);
      }
    } else {
      this.tabs.closeFloating(nodeId);
      if (this.store.state.windows[w.id]?.activeChordId !== chordId) this.store.dispatch({ t: 'chord.activate', windowId: w.id, chordId });
      this.store.dispatch({ t: 'tab.open', windowId: w.id, url, ...(sandbox ? { sandbox } : {}) });
      w.toast({ id: `mini-moved:${nodeId}`, message: `Opened in ${chord.name} (sign-ins differ, so it loaded again)` });
    }
    if (w.window.isMinimized()) w.window.restore();
    w.window.focus();
    const offer = this.routeOffer(url, chordId, w);
    if (offer) {
      w.toast({
        id: `route-offer:${offer}`,
        message: `Always open ${offer} in ${chord.name}?`,
        action: { label: 'Always', command: { t: 'linkRoute.set', host: offer, chordId } },
      });
    }
  }

  /**
   * Learning which chord a site belongs in (from Crest), as an offer, never
   * silently: the second time this session a site's page goes to the same
   * chord (from a mini window, or moved there), Chord asks once whether its
   * links should always open there. Returns the site to ask about, if it's time.
   */
  private routeOffer(url: string, chordId: string, w: AppWindow): string | null {
    const host = routeHost(hostOf(url) ?? '');
    const chord = this.store.state.chords[chordId];
    if (!host || !chord || chord.private || w.isPrivate || this.routeOffered.has(host) || this.store.state.linkRoutes[host]) return null;
    const counts = this.routeHints.get(host) ?? new Map<string, number>();
    const seen = (counts.get(chordId) ?? 0) + 1;
    counts.set(chordId, seen);
    this.routeHints.set(host, counts);
    if (seen < 2) return null;
    this.routeOffered.add(host);
    return host;
  }

  /** Close the overlay for this opening; Peek's closes Peek. */
  closeOverlay(contents: WebContents, seq: number, dismissed = false): void {
    const w = this.windowFor(contents);
    if (!w) return;
    if (w.peekOverlaySeq === seq) this.closePeek(w);
    else {
      if (!dismissed) w.picked(seq);
      w.closeOverlay(seq, dismissed);
    }
    // Capture mode closed without taking anything (a no-op otherwise); picking for Effects says what it hid.
    this.options.screenshots.cancel(w);
    this.effects.pickDone(w.id);
  }

  /** Peek's "Open in Today", from its header. */
  expandPeek(contents: WebContents): void {
    const w = this.windowFor(contents);
    if (w) this.peeks.expand(w);
  }

  /** Settings → General → Link routes: send a site to a chord, or stop. */
  setLinkRoute(host: string, chordId: string | null): void {
    if (chordId) this.store.dispatch({ t: 'linkRoute.set', host, chordId });
    else this.store.dispatch({ t: 'linkRoute.delete', host });
  }

  /** A link from Settings opens as a new tab in the normal window used last, which comes forward. */
  openUrlInLastWindow(url: string): void {
    const w = this.lastNormalWindow();
    if (!w) return;
    this.store.dispatch({ t: 'tab.open', windowId: w.id, url });
    w.window.focus();
  }

  /** A sidebar row's reload button. A tab asleep or not loaded yet has no page to reload. */
  reloadTab(nodeId: string): void {
    const contents = this.tabs.get(nodeId)?.webContents;
    // A sandboxed popup's tab showing Chord's frame (#601 PR 2): its Try again, the remake once more.
    if (!contents && this.tabs.retrySandboxed(nodeId)) return;
    if (!contents || contents.isDestroyed()) return;
    this.reloadPage(contents);
  }

  /**
   * Your Reload, from anywhere (the toolbar, Ctrl/Cmd+R, the sidebar, the tab menu, DevTools, the page menu): it moves
   * the page (an agent's tab is yours from here), and a page stopped before it ever loaded loads its tab's address
   * rather than reloading nothing (tabs.reload, #287).
   */
  private reloadPage(contents: WebContents, options: { ignoreCache?: boolean } = {}): void {
    this.userNavigates?.(contents);
    this.tabs.reload(contents, { ...options, yours: true });
  }

  /**
   * Your Back or Forward, from the keys or the app menu (the toolbar's and the page menu's go the same way): it moves the
   * page, and a load still waiting for its session is dropped first (tabs.go, round 1 of #292, SF1).
   */
  private goPage(contents: WebContents, way: 'back' | 'forward'): void {
    this.userNavigates?.(contents, way);
    this.tabs.go(contents, way, true);
  }

  openAppMenu(contents: WebContents, anchor: Rect): void {
    this.windowFor(contents)?.popupMenu(this.appMenu, anchor, OPTIONS_MENU_WIDTH);
  }

  openTabMenu(contents: WebContents, nodeId: NodeId, at: { x: number; y: number }): void {
    const w = this.windowFor(contents);
    const node = nodeOf(this.store.state, nodeId);
    if (!w || !node) return;
    if (node.kind === 'folder') {
      w.popupMenu(
        buildFolderMenu({
          collapsed: node.collapsed,
          toggle: () => this.store.dispatch({ t: 'folder.toggle', nodeId, collapsed: !node.collapsed }),
          rename: () => send(w.shell.webContents, 'sidebar:rename', { nodeId }),
          newFolderInside: () => this.createFolder(w, node.chordId, null, nodeId),
          delete: () => this.deleteFolder(w, nodeId),
        }),
        { ...at, width: 0, height: 0 },
      );
      return;
    }
    if (node.kind === 'split') {
      const pinned = node.section === 'pinned';
      const first = splitMembers(this.store.state, nodeId)[0];
      w.popupMenu(
        buildSplitMenu({
          pinned,
          canPin: !isPrivateChord(this.store.state, node.chordId),
          togglePin: () => first && this.store.dispatch({ t: pinned ? 'tab.unpin' : 'tab.pin', nodeId: first.id }),
          separate: () => this.separateSplit(w, nodeId),
          close: () => this.closeTabs(w, splitMembers(this.store.state, nodeId).map((t) => t.id)),
        }),
        { ...at, width: 0, height: 0 },
      );
      return;
    }
    const tab: TabNode = node;
    // An outside agent's tab (S18 M2e-1): copy its link, reload it (you take it over), or close it.
    if (isAgentChord(this.store.state, tab.chordId)) {
      w.popupMenu(
        buildAgentTabMenu({
          url: tab.url,
          copyLink: () => clipboard.writeText(tab.url),
          reload: () => this.reloadTab(nodeId),
          close: () => this.store.dispatch({ t: 'tab.close', windowId: w.id, nodeId }),
        }),
        { ...at, width: 0, height: 0 },
      );
      return;
    }
    const state = this.store.state;
    const from = state.chords[tab.chordId];
    // "Open in split" puts it beside the tab on screen (or in that tab's split, if there's room).
    const shown = activeTab(state, w.id);
    const shownSplit = shown ? splitOf(state, shown.id) : null;
    const inShownSplit = shownSplit !== null && tab.parentId === shownSplit.id;
    const room = !shownSplit || splitMembers(state, shownSplit.id).length < SPLIT.maxPanes;
    // Never a sandboxed popup's tab, either side (#609 r1, SF-3: it never sits in a split).
    const canSplit = shown !== null && shown.id !== tab.id && shown.chordId === tab.chordId && !inShownSplit && room && !tab.sandbox && !shown.sandbox;
    const ownSplit = splitOf(state, tab.id);
    w.popupMenu(
      buildTabMenu({
        url: tab.url,
        pinned: tab.section === 'pinned',
        // Nothing pins in a private window.
        canPin: !isPrivateChord(this.store.state, tab.chordId),
        togglePin: () => this.store.dispatch({ t: tab.section === 'pinned' ? 'tab.unpin' : 'tab.pin', nodeId }),
        copyLink: () => clipboard.writeText(tab.url),
        copyMarkdown: () => clipboard.writeText(markdownLink(tab.title, tab.url)),
        reload: () => {
          const page = pageOf(this.tabs.get(nodeId));
          if (page) this.reloadPage(page);
        },
        // A sandboxed popup's tab's copy is one too (#601): never a fresh page of its own.
        duplicate: () => this.store.dispatch(duplicateTab(tab, w.id)),
        muted: Boolean(tab.muted),
        toggleMute: () => this.store.dispatch({ t: 'tab.mute', nodeId, muted: !tab.muted }),
        count: this.countMenu(tab),
        close: () => this.yours({ t: 'tab.close', windowId: w.id, nodeId }, w),
        addFavorite: this.canFavorite(tab) ? () => this.store.dispatch({ t: 'favorite.add', favoriteId: uuidv7(), nodeId }) : null,
        newFolder: () => this.createFolder(w, tab.chordId, nodeId),
        openInSplit: canSplit && shown ? () => this.store.dispatch({ t: 'split.add', windowId: w.id, withId: shown.id, nodeId }) : null,
        splitHidden: Boolean(tab.sandbox),
        removeFromSplit: ownSplit ? () => this.store.dispatch({ t: 'split.remove', nodeId }) : null,
        moveTargets: (isPrivateChord(state, tab.chordId) ? [] : chordsFor(state, w.id))
          .filter((c) => c.id !== tab.chordId)
          .map((c) => ({ id: c.id, label: `${c.icon}  ${c.name}`, signInsDiffer: c.profileId !== from?.profileId })),
        moveTo: (chordId) => this.moveToChord(w, nodeId, chordId),
        // Sharing with an outside agent (S18 M1e): only while one is let in, or the tab is shared.
        agentShare: this.agentShareMenu?.(nodeId) ?? null,
        shareWithAgent: (agentId) => this.agentShare?.(w.id, nodeId, agentId),
        stopSharing:
          state.live[nodeId]?.sharing || state.live[nodeId]?.shared
            ? { label: state.live[nodeId]?.sharing ? 'Stop sharing' : 'Stop sharing this tab', click: () => void this.options.screenShare.stop(nodeId) }
            : null,
        // Reader view, for a page that reads as an article (or shows one now): the tab comes to the front for it.
        reader: state.live[nodeId]?.reader || state.live[nodeId]?.readable ? { on: Boolean(state.live[nodeId]?.reader) } : null,
        toggleReader: () => {
          if (!shownTabs(this.store.state, w.id).includes(nodeId)) this.store.dispatch({ t: 'tab.activate', windowId: w.id, nodeId });
          void this.readers.toggle(nodeId);
        },
        backToPinned: tab.pinnedUrl && tab.section === 'pinned' && !sameOrigin(tab.url, tab.pinnedUrl) ? () => this.store.dispatch({ t: 'tab.navigate', nodeId, url: tab.pinnedUrl! }) : null,
      }),
      { ...at, width: 0, height: 0 },
    );
  }

  /** The page in a window's focused pane: behind its reader view, if it has one open. */
  pageIn(w: AppWindow): WebContents | null {
    return this.readers.pageOf(w.activeTabContents) ?? w.activeTabContents;
  }

  /** A reader view's page gets what Chord's views get, plus what a tab's page gets: zoom keys and the wheel, and focus that picks a split's pane. */
  private wireReader(contents: WebContents, nodeId: NodeId): void {
    attachShortcuts(contents, this.keyboard);
    attachContextMenu(contents, {
      surface: 'reader',
      inspect: !app.isPackaged,
      searchEngine: () => this.store.state.settings.searchEngine,
      openTab: (url, background) => this.readerOpenTab(nodeId, url, background),
      placement: () => {
        const owner = this.windowFor(contents)?.window;
        const bounds = this.readers.viewFor(nodeId)?.getBounds();
        return owner && bounds ? { window: owner, x: bounds.x, y: bounds.y } : undefined;
      },
    });
    contents.on('focus', () => this.paneFocused(nodeId));
    contents.on('input-event', (_event, input) => {
      if (input.type === 'mouseDown') this.paneFocused(nodeId);
    });
    // Your click or key in its reader view is the tab's, for a link's one ask too: Peek from a link followed there shares it (#904,
    // Neon's N2). The view has no scripts of its own, so only you follow its links.
    watchYourHands(contents, (_why, asks) => {
      if (asks) this.appLinks.pressed(nodeId);
    });
    // Ctrl + wheel (and pinching) changes the text size, as the zoom keys do.
    contents.on('zoom-changed', (_event, direction) => this.stepReaderSize(direction === 'in' ? 1 : -1));
    contents.once('destroyed', () => this.readerSent.delete(contents.id));
  }

  /** Reader view's menu's new tab: beside its tab; a sandboxed popup's tab's reader opens no fresh page (#613 r1, S2), and says so. */
  private readerOpenTab(nodeId: NodeId, url: string, background: boolean): void {
    const windowId = this.windowShowing(nodeId);
    const node = nodeOf(this.store.state, nodeId);
    if (node?.kind === 'tab' && node.sandbox) return this.menuRefused(this.windowOfId(windowId), 'reader');
    if (windowId) this.store.dispatch({ t: 'tab.open', windowId, url, background });
  }

  /** Reader view's text, a size bigger or smaller (every reader view follows: it's one setting). */
  private stepReaderSize(by: 1 | -1): void {
    const size = Math.min(READER_SIZES - 1, Math.max(0, this.store.state.settings.reader.size + by));
    this.store.dispatch({ t: 'settings.set', settings: { reader: { size } } });
  }

  /**
   * A link in a reader view, followed as one in its tab would be: from a
   * pinned tab to another site, in Peek (unless asked for behind); otherwise
   * in the tab (reader view closes as the page goes), or in a new tab.
   */
  private followFromReader(nodeId: NodeId, url: string, target: ReaderLinkTarget): void {
    const windowId = this.windowShowing(nodeId);
    const w = windowId ? this.windows.get(windowId) : undefined;
    const node = nodeOf(this.store.state, nodeId);
    if (!w || node?.kind !== 'tab') return;
    // A sandboxed popup's tab (#613 r1, Fable's S2): its links go in the tab itself, its page keeping its limits; never
    // a fresh Peek or tab.
    const marked = Boolean(node.sandbox);
    if (!marked && target !== 'background' && node.section === 'pinned' && isCrossSite(node.url, url)) this.peeks.show(w, nodeId, url, null);
    else if (marked || target === 'here') {
      // A link you followed in its reader view: an agent's tab is yours from here (S18 M2e-1).
      const page = pageOf(this.tabs.get(nodeId));
      if (page) this.userNavigates?.(page, { url });
      this.store.dispatch({ t: 'tab.navigate', nodeId, url });
    } else this.store.dispatch({ t: 'tab.open', windowId: w.id, url, background: target === 'background' });
  }

  /** How a reader view looks: its tab's chord colors, the interface and reader settings, reduced motion, its keys. */
  readerLook(contents: WebContents): ReaderLook {
    const state = this.store.state;
    const nodeId = this.readers.nodeOf(contents);
    const node = nodeId ? nodeOf(state, nodeId) : undefined;
    return {
      theme: node ? (state.chords[node.chordId]?.theme ?? null) : null,
      interface: state.settings.interface,
      reader: state.settings.reader,
      reducedMotion: state.settings.motion.followSystem && systemInfo().prefersReducedMotion,
      toggleKeys: keycapFor('view.reader', platform, state.settings.shortcuts),
    };
  }

  /** Each reader view hears when how it looks changed (and, with `system`, the computer's settings too). */
  private syncReaders(system = false): void {
    for (const contents of this.readers.contents()) {
      if (system) send(contents, 'system:changed', systemInfo());
      const look = this.readerLook(contents);
      const json = JSON.stringify(look);
      if (this.readerSent.get(contents.id) === json) continue;
      this.readerSent.set(contents.id, json);
      send(contents, 'reader:look', look);
    }
  }

  openFavoriteMenu(contents: WebContents, favoriteId: string, at: { x: number; y: number }): void {
    const w = this.windowFor(contents);
    const favorite = this.store.state.favorites[favoriteId];
    const chordId = w ? this.store.state.windows[w.id]?.activeChordId : undefined;
    const chord = chordId ? this.store.state.chords[chordId] : undefined;
    if (!w || !favorite || !chord) return;
    const menu = buildFavoriteMenu({
      chordName: chord.name,
      everyChord: !favorite.chordId,
      // In a chord's row, a favorite that's another chord's own isn't shown: this one is this chord's or every chord's.
      onlyHere: () => this.store.dispatch({ t: 'favorite.scope', favoriteId, chordId: chord.id }),
      inEveryChord: () => this.store.dispatch({ t: 'favorite.scope', favoriteId, chordId: null }),
      remove: () => this.store.dispatch({ t: 'favorite.remove', favoriteId }),
    });
    w.popupMenu(menu, { ...at, width: 0, height: 0 });
  }

  /** A web page that isn't a favorite yet in its chord's row, and that row has room. */
  private canFavorite(tab: TabNode): boolean {
    const url = tab.pinnedUrl ?? tab.url;
    return /^https?:/i.test(url) && favoriteFits(this.store.state, url, tab.chordId) === 'fits';
  }

  /**
   * A new folder, named "New folder" and ready to rename: around `tabId`
   * (pinning it), or empty at the end of Pinned, or inside `parentId`.
   */
  createFolder(w: AppWindow, chordId: string, tabId: NodeId | null, parentId: NodeId | null = null): void {
    const folderId = uuidv7();
    this.store.dispatch({ t: 'folder.create', folderId, chordId, title: 'New folder', ...(tabId ? { tabId } : {}) });
    if (!nodeOf(this.store.state, folderId)) return;
    if (parentId) this.store.dispatch({ t: 'node.move', nodeId: folderId, section: 'pinned', index: Number.MAX_SAFE_INTEGER, parentId });
    send(w.shell.webContents, 'sidebar:rename', { nodeId: folderId });
  }

  /** Delete at once and offer Undo (DESIGN.md §9: "Deleted folder 'Reading' · Undo"). */
  deleteFolder(w: AppWindow, nodeId: NodeId): void {
    const folder = nodeOf(this.store.state, nodeId);
    if (folder?.kind !== 'folder') return;
    if (!this.mayDo([{ t: 'folder.delete', nodeId }], () => this.deleteFolder(w, nodeId), w)) return;
    this.store.dispatch({ t: 'folder.delete', nodeId });
    w.toast({
      id: `folder-deleted:${nodeId}`,
      message: `Deleted folder “${folder.title}”`,
      action: { label: 'Undo', command: { t: 'folder.restore', nodeId } },
    });
  }

  /**
   * Move a tab to another chord, with Undo back to the exact spot. With
   * different sign-ins its page closes and reloads in the new session, and
   * the toast says so (DESIGN.md §9).
   */
  moveToChord(w: AppWindow, nodeId: NodeId, chordId: string): void {
    const state = this.store.state;
    const tab = nodeOf(state, nodeId);
    const to = state.chords[chordId];
    if (tab?.kind !== 'tab' || !to || tab.chordId === chordId) return;
    // A private window's tabs stay in it, and nothing moves into one.
    if (to.private || isPrivateChord(state, tab.chordId)) return;
    if (!this.mayDo([{ t: 'node.moveToChord', nodeId, chordId }], () => this.moveToChord(w, nodeId, chordId), w)) return;
    const from = tab.chordId;
    const place = { section: tab.section, parentId: tab.parentId, rank: tab.rank };
    const reloads = state.chords[from]?.profileId !== to.profileId;
    // A shared tab's page closes with other sign-ins, and its share ends: the move's own toast says so (replacing shareLost's).
    const presenting = reloads && this.options.screenShare.isShared(nodeId);
    // So does a tab shared with an agent: it was shared with these sign-ins only (#546).
    const agentMenu = reloads ? this.agentShareMenu?.(nodeId) : null;
    const unshared = presenting || (agentMenu != null && 'sharedWith' in agentMenu);
    this.store.dispatch({ t: 'node.moveToChord', nodeId, chordId });
    const offer = this.routeOffer(tab.url, chordId, w);
    w.toast({
      id: unshared ? `share-ended:${nodeId}` : `tab-moved:${nodeId}`,
      message: unshared ? `Moved to ${to.name} (sign-ins differ, so it reloaded and is no longer shared)` : reloads ? `Moved to ${to.name} (sign-ins differ, so it reloaded)` : `Moved to ${to.name}`,
      ...(presenting ? { whilePresenting: true } : {}),
      action: { label: 'Undo', command: { t: 'node.moveToChord', nodeId, chordId: from, place } },
      // The second move of a site's page to this chord: offer a route on the same toast.
      ...(offer ? { also: { message: `Always open ${offer} here?`, action: { label: 'Always', command: { t: 'linkRoute.set', host: offer, chordId } } } } : {}),
    });
  }

  /** Clear: every Today tab in the chord goes to the archive, and Undo brings them back in place. */
  private clearToday(w: AppWindow): void {
    const state = this.store.state;
    const chordId = state.windows[w.id]?.activeChordId;
    if (!chordId) return;
    // Splits stay: you set them up on purpose (separate one to let its tabs go).
    const nodeIds = children(state, chordId, 'today', null)
      .filter((n) => n.kind === 'tab')
      .map((n) => n.id);
    if (nodeIds.length === 0) return;
    this.clear(w, chordId, nodeIds, activeTabId(state, w.id));
  }

  /** These tabs, as they were when you cleared: not what's in Today, or which chord you're in, once you've answered a card. */
  private clear(w: AppWindow, chordId: string, tabs: NodeId[], shown: NodeId | null): void {
    const state = this.store.state;
    const nodeIds = tabs.filter((id) => ((node) => node?.kind === 'tab' && node.chordId === chordId && node.section === 'today' && node.parentId === null)(nodeOf(state, id)));
    if (nodeIds.length === 0) return;
    const archives = !isPrivateChord(state, chordId);
    const clears: Command[] = archives ? [{ t: 'tab.archive', nodeIds, reason: 'cleared' }] : nodeIds.map((nodeId) => ({ t: 'tab.close', windowId: w.id, nodeId }));
    if (!this.mayDo(clears, () => this.clear(w, chordId, nodeIds, shown), w)) return;
    for (const command of clears) this.store.dispatch(command);
    w.toast({
      id: `today-cleared:${chordId}`,
      message: `${archives ? 'Archived' : 'Closed'} ${nodeIds.length} ${nodeIds.length === 1 ? 'tab' : 'tabs'}`,
      action: { label: 'Undo', command: { t: 'closed.restore', windowId: w.id, nodeIds, activate: shown && nodeIds.includes(shown) ? shown : null } },
    });
  }

  /** Close these tabs, all or (asked, and kept) none. */
  private closeTabs(w: AppWindow, nodeIds: readonly NodeId[]): void {
    const closes = nodeIds.map((nodeId): Command => ({ t: 'tab.close', windowId: w.id, nodeId }));
    if (!this.mayDo(closes, () => this.closeTabs(w, nodeIds), w)) return;
    for (const command of closes) this.store.dispatch(command);
  }

  /**
   * Separate a split's tabs, each back in the sidebar where the split was,
   * with Undo (DESIGN.md §8.4: each step can be undone from a toast).
   */
  separateSplit(w: AppWindow, splitId: NodeId): void {
    const state = this.store.state;
    const split = nodeOf(state, splitId);
    if (split?.kind !== 'split') return;
    const nodeIds = splitMembers(state, splitId).map((t) => t.id);
    const focus = activeTabId(state, w.id);
    this.store.dispatch({ t: 'split.separate', splitId });
    w.toast({
      id: `split-separated:${splitId}`,
      message: 'Separated split tabs',
      action: {
        label: 'Undo',
        command: {
          t: 'split.join',
          windowId: w.id,
          splitId,
          nodeIds,
          direction: split.direction,
          sizes: split.sizes,
          ...(focus && nodeIds.includes(focus) ? { focus } : {}),
        },
      },
    });
  }

  /** While a tab is dragged from the sidebar, the shell sits above the page to draw split drop zones. */
  setLifted(contents: WebContents, lifted: boolean): void {
    this.windowFor(contents)?.setLifted(lifted);
  }

  /** Minimal mode's peek: the shell goes above the page while the sidebar floats over it. */
  setPeek(contents: WebContents, open: boolean): void {
    const w = this.windowFor(contents);
    if (w && this.store.state.windows[w.id]?.sidebar === 'collapsed') w.setPeek(open);
    else w?.setPeek(false);
  }

  openChordMenu(contents: WebContents, chordId: string, at: { x: number; y: number }): void {
    const w = this.windowFor(contents);
    const chord = this.store.state.chords[chordId];
    // A private window's chord has nothing to change: no name, colors, sign-ins or delete.
    if (!w || !chord || chord.private) return;
    const onlyChord = sortedChords(this.store.state).length < 2;
    w.popupMenu(
      buildChordMenu({
        rename: () => {
          this.store.dispatch({ t: 'chord.activate', windowId: w.id, chordId });
          send(w.shell.webContents, 'chord:edit', { chordId, field: 'name' });
        },
        changeIcon: () => {
          this.store.dispatch({ t: 'chord.activate', windowId: w.id, chordId });
          send(w.shell.webContents, 'chord:edit', { chordId, field: 'icon' });
        },
        editColors: () => {
          this.store.dispatch({ t: 'chord.activate', windowId: w.id, chordId });
          this.lastWindowId = w.id;
          // Appearance, with the chord's colors open on the wheel.
          this.openSettings('appearance/colors');
        },
        separateSignIns: chord.profileId !== DEFAULT_PROFILE,
        toggleSeparateSignIns: () => this.toggleSeparateSignIns(w, chordId),
        ownProxy: chord.proxy ? proxyLabel(chord.proxy) : null,
        sameProxyAsAll: () => this.setChordProxy(chordId, null, w),
        editProxy: () => this.openProxySettings(w, chordId),
        delete: onlyChord ? null : () => this.deleteChord(w, chordId),
      }),
      { ...at, width: 0, height: 0 },
    );
  }

  /** A downloaded update (#893): its toast stays until it's answered, and every window's sidebar has its button until Chord restarts. */
  private readonly updatePrompt = new UpdatePrompt({
    target: () => {
      const w = this.lastNormalWindow();
      return w && !w.window.isDestroyed() ? w : undefined;
    },
    quitting: () => this.quitting,
  });

  /** "Chord 0.2.0 is ready": a downloaded update, whose toast restarts into it. */
  announceUpdateReady(id: string, message: string, name: string): void {
    for (const w of this.windows.values()) if (!w.window.isDestroyed()) send(w.shell.webContents, 'update:ready', { name });
    this.updatePrompt.announce(id, message, name);
  }

  /** What a window's sidebar shows for it (#893), asked as its shell loads. */
  updateReadyNow(): UpdateReady | null {
    const name = this.updatePrompt.name;
    return name === null ? null : { name };
  }

  /** Its toast was closed with its ✕: not brought back. The sidebar's button stays. */
  dismissUpdate(): void {
    this.updatePrompt.dismiss();
  }

  /** *Restart to update* was pressed, and then a page's question kept Chord open (*Stay*): its toast comes back (#907). */
  updateRestartStayed(): void {
    this.updatePrompt.restartStayed();
  }

  /** What Safe Browsing's warnings need of Chord (safe-browsing/guard.ts). */
  private warnings(): GuardDeps {
    return {
      state: () => this.store.state,
      dispatch: (command) => this.store.dispatch(command),
      enabled: () => this.options.safeBrowsing.enabled(),
      check: (urls) => this.options.safeBrowsing.check(urls),
      isTab: (contents, nodeId) => this.tabs.get(nodeId)?.webContents === contents,
      handOver: (contents, nodeId, url) => this.openFlaggedAsTab(contents, nodeId, url),
      warn: (nodeId, threat, nav) => this.warnOf(nodeId, threat, nav),
      wake: (nodeId) => this.wakeFromWarning(nodeId),
      before: (nodeId) => this.tabs.history(nodeId),
      madeBy,
      pageOf: (frame) => webContents.fromFrame(frame),
      sessionOf: (nodeId) => {
        const node = nodeOf(this.store.state, nodeId);
        return node ? this.options.profileSession(this.store.state.chords[node.chordId]?.profileId ?? 'default') : null;
      },
      closeTab: (nodeId) => {
        const windowId = this.windowShowing(nodeId);
        if (windowId) this.store.dispatch({ t: 'tab.close', windowId, nodeId });
      },
    };
  }

  /**
   * Safe Browsing flagged a page that isn't a tab's (Peek's, a mini window's,
   * or a popup): it closes, and the address opens as a tab, where the frame
   * shows the warning with its ways out. Peek and popups open beside the tab
   * they came from; a mini window's goes to the normal window used last.
   */
  private openFlaggedAsTab(contents: WebContents, nodeId: NodeId, url: string): boolean {
    const peeking = this.peeks.windowOf(nodeId);
    // Only a popup has a window of its own: what Electron says is any other page's window can be Chord's.
    if (this.popupOpener.has(contents)) {
      // One from a mini window has none of its own to go to: the normal one used last, there before it closes (Chord could quit with it).
      const shown = this.windowShowing(nodeId) ?? peeking;
      const other = !shown && this.minis.has(nodeId) ? this.normalWindowForLinks() : undefined;
      const windowId = shown ?? other?.id;
      // Closed whatever its page says; one of a group the assistant is acting in, its page by Chord first (#939).
      const window = BrowserWindow.fromWebContents(contents);
      if (closesThroughMain(contents)) {
        window?.hide();
        void closeLeasedPage(contents).finally(() => void (window?.isDestroyed() || window?.destroy()));
      } else window?.destroy();
      if (windowId) this.store.dispatch({ t: 'tab.open', windowId, url });
      // You weren't in that window: there it is, with the warning.
      if (other) this.comeForward(other);
      return true;
    }
    const peekWindow = peeking ? this.windows.get(peeking) : undefined;
    if (peekWindow) {
      // A popup's page in Peek (#606, SF2): its tab keeps its mark, so it's Chord's frame, never a fresh page.
      const sandbox = this.tabs.floatingSandbox(nodeId);
      this.peeks.close(peekWindow);
      this.store.dispatch({ t: 'tab.open', windowId: peekWindow.id, url, ...(sandbox ? { sandbox } : {}) });
      return true;
    }
    const mini = this.minis.forContents(contents);
    if (mini) {
      // It goes whatever it says: a flagged page is never kept (#144).
      this.leaveGuard.letGo(contents);
      // A mini window showing a popup's page (#613 r1): its tab keeps the mark, read before the window closes.
      const sandbox = this.tabs.floatingSandbox(nodeId);
      // First the window it goes to: if the mini window is the only one, Chord would quit with it.
      const w = this.normalWindowForLinks();
      mini.window.close();
      if (w) {
        this.store.dispatch({ t: 'tab.open', windowId: w.id, url, ...(sandbox ? { sandbox } : {}) });
        this.comeForward(w);
      }
      return true;
    }
    return false;
  }

  private comeForward(w: AppWindow): void {
    if (w.window.isMinimized()) w.window.restore();
    w.window.focus();
  }

  /** Safe Browsing's warning: the tab's page closes with what it was doing, and its frame says why. The tab goes by the page before it, if there's one. */
  private warnOf(nodeId: NodeId, threat: PageThreat, nav: NavState | null): void {
    const agent = this.store.state.live[nodeId]?.agent ?? null;
    // First the warning, so nothing makes the tab another page (tabs.ensure).
    this.store.dispatch({ t: 'tab.live', nodeId, live: { ...IDLE_LIVE, agent, asking: false, waitingForSession: false, canGoBack: nav !== null, threat } });
    const before = nav?.entries[nav.index];
    this.store.dispatch({ t: 'tab.updated', nodeId, url: before?.url ?? threat.url, title: before?.title ?? hostOf(threat.url) ?? threat.url, favicon: null });
    this.tabs.warned(nodeId, nav);
    this.histories.touch(nodeId, true);
    this.showAgain(nodeId);
  }

  private wakeFromWarning(nodeId: NodeId): void {
    this.store.dispatch({ t: 'tab.live', nodeId, live: { threat: null, loading: true } });
    this.showAgain(nodeId);
  }

  /** A tab's page went, or is to come, where it's on screen. */
  private showAgain(nodeId: NodeId): void {
    for (const w of this.windows.values()) if (shownTabs(this.store.state, w.id).includes(nodeId)) this.showPanes(w);
    // One that was shared, out of sight.
    this.syncParking();
    this.syncPopovers();
  }

  /** The warning's buttons, for a tab the sender's window shows. */
  safeBrowsingAction(sender: WebContents, nodeId: NodeId, action: 'back' | 'proceed'): void {
    const w = this.windowFor(sender);
    if (w && shownTabs(this.store.state, w.id).includes(nodeId)) this.answerWarning(nodeId, action);
  }

  /** Back, where there's a warning instead of a page: Back to safety, if there's a page before it. */
  backToSafety(w: AppWindow): void {
    const nodeId = activeTabId(this.store.state, w.id);
    const live = nodeId ? this.store.state.live[nodeId] : undefined;
    if (nodeId && live?.threat && live.canGoBack) this.answerWarning(nodeId, 'back');
  }

  private answerWarning(nodeId: NodeId, action: 'back' | 'proceed'): void {
    const threat = this.store.state.live[nodeId]?.threat;
    if (!threat) return;
    if (action === 'back') this.safeBrowsing.back(nodeId);
    else this.safeBrowsing.proceed(nodeId);
    // An agent's tab is yours from here (S18 M2e-1), with its new page.
    const page = pageOf(this.tabs.get(nodeId));
    if (page) this.userNavigates?.(page, action === 'proceed' ? { url: threat.url } : 'stay');
  }

  /** A download Safe Browsing holds: the downloads panel opens where it started, so you can keep or delete it. */
  showHeldDownload(privateWindow: WindowId | undefined): void {
    const w = privateWindow ? this.windows.get(privateWindow) : this.lastNormalWindow();
    if (!w) return;
    this.peeks.close(w);
    w.openOverlay('downloads', '');
  }

  /** A note for the window used last, with a link that opens as a tab there (a new Chord version, for one). */
  announce(id: string, message: string, link?: { label: string; url: string }): void {
    const w = this.lastNormalWindow();
    if (!w) return;
    w.toast({ id, message, ...(link && { action: { label: link.label, command: { t: 'tab.open', windowId: w.id, url: link.url } } }) });
  }

  /**
   * Delete at once and offer Undo in a toast: no confirmation box (native ones
   * also make Windows play a warning sound).
   */
  private deleteChord(w: AppWindow, chordId: string): void {
    const chord = this.store.state.chords[chordId];
    if (!chord || chord.private) return;
    if (!this.mayDo([{ t: 'chord.delete', chordId }], () => this.deleteChord(w, chordId), w)) return;
    this.store.dispatch({ t: 'chord.delete', chordId });
    w.toast({
      id: `chord-deleted:${chordId}`,
      message: `Deleted “${chord.name}”`,
      action: { label: 'Undo', command: { t: 'chord.restore', windowId: w.id, chordId } },
    });
  }

  private toggleSeparateSignIns(w: AppWindow, chordId: string): void {
    const chord = this.store.state.chords[chordId];
    if (chord) this.setSeparateSignIns(chordId, chord.profileId === DEFAULT_PROFILE, w);
  }

  /**
   * "Keep sign-ins separate": the chord gets a profile of its own (its tabs
   * reload in it, signed out), or shares the default one again, and with it
   * the proxy for every chord. Undo goes back to the sign-ins it had, which
   * stay on disk until the next launch, and to its own proxy if it had one.
   */
  setSeparateSignIns(chordId: string, separate: boolean, w = this.lastNormalWindow()): void {
    const chord = this.store.state.chords[chordId];
    if (!chord || chord.private || (chord.profileId !== DEFAULT_PROFILE) === separate) return;
    const previous = chord.profileId;
    const ownProxy = chord.proxy ?? null;
    const change: Command = { t: 'chord.profile', chordId, profileId: separate ? uuidv7() : DEFAULT_PROFILE };
    if (!this.mayDo([change], () => this.setSeparateSignIns(chordId, separate, w), w)) return;
    const sharedBefore = this.agentShares?.() ?? new Map();
    this.store.dispatch(change);
    if (!w) return;
    // A tab shared with an agent was shared with these sign-ins only: its share ended, said so (#548 r2).
    const ended = noLongerShared(sharesEnded(sharedBefore, this.agentShares?.() ?? new Map()));
    const shared = ownProxy ? `“${chord.name}” shares sign-ins with your other chords again, and their proxy.` : `“${chord.name}” shares sign-ins with your other chords again.`;
    w.toast({
      id: `chord-signins:${chordId}`,
      message: separate
        ? `“${chord.name}” keeps its own sign-ins now. Its tabs reloaded, signed out${ended ? `, and are ${ended}` : ''}.`
        : `${shared}${ended ? ` Its tabs reloaded, and are ${ended}.` : ''}`,
      action: { label: 'Undo', command: ownProxy ? { t: 'chord.proxy', chordId, proxy: ownProxy, profileId: previous } : { t: 'chord.profile', chordId, profileId: previous } },
    });
  }

  /**
   * A chord's own proxy, or (null) the proxy for every chord again
   * (ARCHITECTURE.md §9, Proxies). Electron sets proxies per session, so a
   * chord sharing sign-ins gets its own with it: its tabs reload, signed out,
   * as Settings said before you chose. Undo puts back the proxy and the sign-ins it had.
   */
  setChordProxy(chordId: string, proxy: ProxySettings | null, w = this.lastNormalWindow()): void {
    const chord = this.store.state.chords[chordId];
    if (!chord || chord.private || sameProxy(chord.proxy, proxy)) return;
    const previous = { proxy: chord.proxy ?? null, profileId: chord.profileId };
    const separate = proxy !== null && chord.profileId === DEFAULT_PROFILE;
    const change: Command = { t: 'chord.proxy', chordId, proxy, ...(separate ? { profileId: uuidv7() } : {}) };
    if (!this.mayDo([change], () => this.setChordProxy(chordId, proxy, w), w)) return;
    const sharedBefore = this.agentShares?.() ?? new Map();
    this.store.dispatch(change);
    const now = this.store.state.chords[chordId];
    if (!w || !now || sameProxy(now.proxy, previous.proxy)) return;
    // Its own sign-ins came with the proxy: a tab shared with an agent stopped being shared, said so (#548 r2).
    const ended = noLongerShared(sharesEnded(sharedBefore, this.agentShares?.() ?? new Map()));
    w.toast({
      id: `chord-proxy:${chordId}`,
      message: separate
        ? `“${chord.name}” keeps its own sign-ins and proxy now. Its tabs reloaded, signed out${ended ? `, and are ${ended}` : ''}.`
        : proxy
          ? `“${chord.name}” uses its own proxy now.`
          : `“${chord.name}” uses the proxy for all chords again.`,
      action: { label: 'Undo', command: { t: 'chord.proxy', chordId, ...previous } },
    });
  }

  /**
   * A toast in each window showing one of these chords now, and with `privateToo` in private windows (whose pages the
   * proxy for every chord holds), but not in those `skip` names (a proxy that isn't working, #325): the ones that got it.
   */
  toastWhereChords(chordIds: readonly string[], toast: Toast, options: { privateToo: boolean; skip: (windowId: string) => boolean }): string[] {
    const got: string[] = [];
    for (const [windowId, w] of this.windows) {
      const model = this.store.state.windows[windowId];
      if (!model || options.skip(windowId)) continue;
      if (!(chordIds.includes(model.activeChordId) || (options.privateToo && model.private))) continue;
      // Skipped while presenting: not shown, so still due there (Opus's nit on #331).
      if (w.toast(toast)) got.push(windowId);
    }
    return got;
  }

  /**
   * A session whose proxy can't be set (#331, the owner's pick, 2026-11-26): each tab whose page is in it closes that
   * page, keeping its history and its place, title and all. A tab on screen loads again at once, through the gate,
   * which holds it (loading, as any held tab) until the proxy takes; one off screen loads when it's shown. A page open
   * before the failure could otherwise still send around the proxy. What was typed in it, and its scroll, may be lost.
   */
  holdPages(ses: Session): void {
    this.closePagesIn(ses);
  }

  /**
   * A session whose route changed (#467, rounds 1 and 2 of #525): its pages close and come back from their history, as
   * for a failing proxy (holdPages), so nothing they opened on the old route carries on (a stream, a WebSocket), whatever
   * the page: one with a beforeunload handler (close skips it), one a form POST answered (it loads its address again as a
   * GET, never a second POST), and one whose new route never answers (the old page is gone at once, not when a new one
   * commits). A tab off screen sleeps, and loads when it's shown; one kept awake on purpose (keptAwake: an agent's, one
   * playing sound…) loads again at once instead. An open Peek or mini window closes and its address opens as a tab, in
   * the background: the change was made in Settings, so nothing takes the focus or switches a window's chord. A page with
   * a load already waiting at the gate (an address typed during the change) keeps it: that load goes on the new route.
   * What was typed in a page, and its scroll, may be lost.
   */
  reroutePages(ses: Session): void {
    this.closePagesIn(ses, { keep: (contents) => this.tabs.loadWaiting(contents), background: true });
  }

  /**
   * holdPages' and reroutePages' work: the session's Peeks, mini windows and tabs closed, but those `keep` names. With
   * `background`, a Peek's or mini window's address opens as a tab behind the one showing, in its own chord.
   */
  private closePagesIn(ses: Session, { keep = () => false, background = false }: { keep?: (contents: WebContents) => boolean; background?: boolean } = {}): void {
    // A page that isn't a tab yet (Peek, a mini window) in that session closes with what shows it, as openFlaggedAsTab
    // closes them (Neon's SF1-r3: never a Peek card or a mini window left open on a closed page); then any page left.
    // Each one's address opens as a tab, held like the rest (Carbon's SF6): a Peek's in its window, a mini window's in
    // its chord's. After the tabs below are held, so a new one isn't put to sleep with them.
    const promoted: { w: AppWindow; url: string; chordId?: string; sandbox?: TabSandbox }[] = [];
    for (const w of this.windows.values()) {
      // An open Peek, and one growing into the frame (Open in Today), each: a growing one's page closes below with the
      // session's floating pages, so its growth ends with no tab of it (#455), and its address is kept here as an open
      // one's is (#461). Both at once when one opened while the last still grew (#469 r1, Fable's N2).
      const open = this.peeks.contents(w);
      const growing = this.peeks.growingOf(w);
      const found = [
        ...(open ? [{ page: open, nodeId: this.peeks.nodeOf(w), isOpen: true }] : []),
        ...(growing && growing.contents !== open ? [{ page: growing.contents, nodeId: growing.nodeId, isOpen: false }] : []),
      ];
      for (const { page, nodeId, isOpen } of found) {
        if (page.isDestroyed() || page.session !== ses) continue;
        const url = (nodeId && this.tabs.floatingAddress(nodeId)) || page.getURL();
        // A popup's page in Peek (#606, SF2): its tab keeps its mark (Chord's frame), never a fresh page of it.
        const sandbox = nodeId ? this.tabs.floatingSandbox(nodeId) : undefined;
        if (isOpen) this.peeks.close(w);
        if (url) promoted.push({ w, url, ...(sandbox ? { sandbox } : {}) });
      }
    }
    for (const { nodeId, chordId, url } of this.minis.closeIn(ses)) {
      if (!chordId || !url) continue;
      const onChord = [...this.windows.values()].find((x) => !x.isPrivate && this.store.state.windows[x.id]?.activeChordId === chordId);
      const w = onChord ?? this.normalWindowForLinks({ quiet: true });
      if (!w) continue;
      // A mini window showing a popup's page (#613 r1): its tab carries the mark, read before its page closes below.
      const sandbox = this.tabs.floatingSandbox(nodeId);
      if (background) {
        promoted.push({ w, url, chordId, ...(sandbox ? { sandbox } : {}) });
        continue;
      }
      if (this.store.state.windows[w.id]?.activeChordId !== chordId) this.store.dispatch({ t: 'chord.activate', windowId: w.id, chordId });
      promoted.push({ w, url, ...(sandbox ? { sandbox } : {}) });
    }
    this.tabs.closeFloatingIn(ses);
    this.holdTabs(ses, keep);
    for (const { w, url, chordId, sandbox } of promoted) {
      this.store.dispatch({ t: 'tab.open', windowId: w.id, url, ...(background ? { background: true } : {}), ...(chordId ? { chordId } : {}), ...(sandbox ? { sandbox } : {}) });
    }
  }

  /**
   * holdPages' tabs: each tab's page in `ses` closes, its history kept; but those `keep` names. One off screen sleeps,
   * unless it's kept awake on purpose (keptAwake, a page playing, an agent's full speed): that one's page is made again
   * at once, as a shown one's is (#525 r2), so its bar and its sound aren't lost to a sleep.
   */
  private holdTabs(ses: Session, keep: (contents: WebContents) => boolean = () => false): void {
    const held = [...this.tabs.entries()].filter(([, contents]) => !contents.isDestroyed() && contents.session === ses && !keep(contents)).map(([nodeId]) => nodeId);
    if (!held.length) return;
    const onScreen = (nodeId: NodeId) => [...this.windows.values()].some((w) => shownTabs(this.store.state, w.id).includes(nodeId));
    for (const nodeId of held) {
      if (!onScreen(nodeId) && this.awake(nodeId)) {
        this.tabs.sleep(nodeId);
        this.histories.touch(nodeId, true);
        // The old page's last word (silent, out of PiP, its badge cleared) never comes: its view is gone first. The new
        // page says its own, so none of the old one's stays to keep it awake for good (#650). An agent's stays its own.
        if (this.store.state.live[nodeId]) this.store.dispatch({ t: 'tab.live', nodeId, live: { audible: false, pip: false, badge: null } });
        this.tabs.ensure(nodeId);
        continue;
      }
      if (!onScreen(nodeId)) {
        this.store.dispatch({ t: 'tab.sleep', nodeId });
        // The store leaves some alone (a tab in a window closed but remembered, one with no `live` entry): their page
        // is closed all the same. No path leaves a live page in a failing session (Neon's B1-r2 on #331).
        if (!this.tabs.get(nodeId)) continue;
      }
      this.tabs.sleep(nodeId);
      // Asleep, its history is what brings it back.
      this.histories.touch(nodeId, true);
    }
    for (const w of this.windows.values()) if (held.some((nodeId) => shownTabs(this.store.state, w.id).includes(nodeId))) this.showPanes(w);
  }

  /** A tab that stays awake on purpose, as IdleKeeper keeps it: its camera or microphone in use too (#650). */
  private awake(nodeId: NodeId): boolean {
    return keptAwake(this.store.state.live[nodeId]) || this.tabs.isPlaying(nodeId) || (this.agentIsFullSpeed?.(nodeId) ?? false) || this.options.permissions.isCapturing(nodeId);
  }

  /**
   * A proxy toast's Settings (#325): Settings → Privacy → Proxy, at a chord's own proxy or (null) the one for every
   * chord, over `w`, the window the toast was in.
   */
  openProxySettingsAt(chordId: string | null, w?: AppWindow): void {
    if (w) this.lastWindowId = w.id;
    this.openSettings(`privacy/proxy/${chordId ?? ''}`);
  }

  /** Settings → Privacy → Proxy, with this chord's own proxy open to change. */
  private openProxySettings(w: AppWindow, chordId: string): void {
    this.lastWindowId = w.id;
    this.openSettings(`privacy/proxy/${chordId}`);
  }

  /** `source`: the contents the key or click came from (F6 starts there; Esc on the command bar goes back there). */
  private runAction(action: ActionId, w: AppWindow, source: WebContents | null = null): boolean {
    const active = activeTabId(this.store.state, w.id);
    const tab = activeTab(this.store.state, w.id);
    // While Peek is open, page actions (back, reload, find, zoom, print, copy) act on its page.
    const peek = this.peeks.contents(w);
    // What's in front: find and print act on a reader view; going back, reloading and developer tools, on its page.
    const activeContents = peek ?? w.activeTabContents;
    const pageContents = peek ?? this.pageIn(w);
    const reader = !peek && this.readers.pageOf(activeContents) !== undefined;
    const from = w.focusSource(source) === 'shell' ? 'shell' : 'page';
    if (peek && ENDS_PEEK.test(action)) {
      const ups = this.controlUps;
      const again = () => {
        this.runAction(action, w, source);
        // Ctrl+Tab's Ctrl was let go while the page was asked: that's the tab you meant. Still held, Tab goes on from there.
        if (this.controlUps !== ups) this.finishRecentCycle();
      };
      if (!this.leaveGuard.free([peek], again, w)) return true;
    }
    switch (action) {
      case 'address.edit':
        this.peeks.close(w);
        w.openOverlay('edit', this.activeUrl(w.id), null, from);
        return true;
      case 'tab.new':
        this.peeks.close(w);
        w.openOverlay('new', '', null, from);
        return true;
      case 'view.focusNextRegion':
      case 'view.focusPreviousRegion': {
        // The command bar and Peek are modal: F6 stays out of them.
        const at = w.focusSource(source);
        if (at === 'overlay' || peek) return true;
        send(w.shell.webContents, 'focus:region', { direction: action === 'view.focusNextRegion' ? 1 : -1, from: at, popover: w.popoverShown, devtools: w.devtoolsShown });
        return true;
      }
      case 'tab.close':
        // ⌘W closes Peek first, as Esc does.
        if (peek) this.peeks.close(w);
        else if (active) this.yours({ t: 'tab.close', windowId: w.id, nodeId: active }, w);
        return true;
      case 'tab.reopen':
        // This session's closed tabs keep their place; after that, the archive remembers what you closed.
        // A private window reopens only its own, and has no archive.
        if (reopenableIndex(this.store.state, w.id) >= 0) this.store.dispatch({ t: 'tab.reopenClosed', windowId: w.id });
        else if (!w.isPrivate) void this.options.archive.entry({ reasons: ['closed', 'cleared'] }).then((entry) => entry && this.restoreEntry(w.id, entry, true));
        return true;
      case 'app.history':
        if (!w.isPrivate) this.openArchive(w.id);
        return true;
      case 'window.new':
      case 'window.newPrivate':
        this.newWindow({ from: w.id, private: action === 'window.newPrivate' });
        return true;
      case 'tab.recentNext':
      case 'tab.recentPrevious':
        this.cycleRecent(w.id, action === 'tab.recentNext' ? 1 : -1);
        return true;
      case 'tab.next':
      case 'tab.previous':
        this.store.dispatch({ t: 'tab.cycle', windowId: w.id, direction: action === 'tab.next' ? 1 : -1 });
        return true;
      case 'tab.moveUp':
      case 'tab.moveDown': {
        // #562: they had keys and no action, so their key went to the page. One place, as the sidebar's keyboard move.
        const step = stepOf(this.store.state, w.id, action === 'tab.moveUp' ? -1 : 1);
        if (step) this.store.dispatch({ t: 'node.move', ...step });
        return true;
      }
      case 'nav.reload':
        if (pageContents) this.reloadPage(pageContents);
        return true;
      case 'nav.hardReload':
        if (pageContents) this.reloadPage(pageContents, { ignoreCache: true });
        return true;
      case 'nav.back':
        if (!pageContents) this.backToSafety(w);
        else if (pageContents.navigationHistory.canGoBack()) this.goPage(pageContents, 'back');
        return true;
      case 'nav.forward':
        if (pageContents?.navigationHistory.canGoForward()) this.goPage(pageContents, 'forward');
        return true;
      case 'view.fullscreen':
        w.window.setFullScreen(!w.window.isFullScreen());
        return true;
      case 'view.toggleSidebar':
        this.setSidebar(w);
        return true;
      case 'view.presenting':
        // The switch (and its shortcut), for when another app shares Chord's window: Chord can't tell.
        this.store.dispatch({ t: 'presenting.set', on: this.store.state.presenting === null, by: 'you' });
        return true;
      case 'view.zoomIn':
      case 'view.zoomOut':
        // In reader view, the text size, as Safari does; otherwise remembered for the site, as in Chrome.
        if (reader) this.stepReaderSize(action === 'view.zoomIn' ? 1 : -1);
        else if (activeContents) this.siteZoom.step(activeContents, action === 'view.zoomIn' ? 1 : -1);
        return true;
      case 'view.zoomReset':
        if (reader) this.store.dispatch({ t: 'settings.set', settings: { reader: { size: DEFAULT_READER.size } } });
        else if (activeContents) this.siteZoom.reset(activeContents);
        return true;
      case 'view.reader':
        // For the tab on screen; Peek's page isn't a tab.
        if (!peek && active) void this.readers.toggle(active);
        return true;
      case 'page.screenshot':
        this.options.screenshots.start(w);
        return true;
      // Effects act on the tab in front; Peek's page isn't a tab.
      case 'effects.open':
        this.peeks.close(w);
        this.effects.open(w);
        return true;
      case 'effects.site':
        this.peeks.close(w);
        this.effects.toggleSite(w);
        return true;
      case 'effects.everywhere':
        this.effects.toggleEverywhere(w);
        return true;
      case 'effects.hide':
        this.peeks.close(w);
        this.effects.startPick(w);
        return true;
      case 'page.print':
        activeContents?.print();
        return true;
      case 'page.viewSource':
        // A sandboxed popup's tab's source is one too (#609 r1, SF-1): never a fresh page of its own.
        if (tab && /^https?:/i.test(tab.url)) this.store.dispatch({ t: 'tab.open', windowId: w.id, url: `view-source:${tab.url}`, ...markedCopy(tab) });
        return true;
      case 'address.copy':
        if (peek) clipboard.writeText(peek.getURL());
        else if (tab) clipboard.writeText(tab.url);
        return true;
      case 'address.copyMarkdown':
        if (tab) clipboard.writeText(markdownLink(tab.title, tab.url));
        return true;
      case 'view.find':
        if (activeContents) {
          this.finders.get(w.id)?.open(activeContents);
          w.focusPopover();
        }
        return true;
      case 'view.findNext':
      case 'view.findPrevious':
        if (activeContents) {
          this.finders.get(w.id)?.step(activeContents, action === 'view.findNext');
          w.focusPopover();
        }
        return true;
      case 'tab.pin':
        if (tab) this.store.dispatch({ t: tab.section === 'pinned' ? 'tab.unpin' : 'tab.pin', nodeId: tab.id });
        return true;
      case 'tab.mute':
        if (tab) this.store.dispatch({ t: 'tab.mute', nodeId: tab.id, muted: !tab.muted });
        return true;
      case 'tab.favorite':
        if (tab && this.canFavorite(tab)) this.store.dispatch({ t: 'favorite.add', favoriteId: uuidv7(), nodeId: tab.id });
        return true;
      case 'folder.new': {
        const chordId = this.store.state.windows[w.id]?.activeChordId;
        if (chordId) this.createFolder(w, chordId, tab && !isInternalUrl(tab.url) ? tab.id : null);
        return true;
      }
      case 'today.clear':
        this.clearToday(w);
        return true;
      case 'split.with':
        // Pick what opens beside the current tab; with nothing shown there's nothing to split. A Peek goes first.
        if (!active) return true;
        this.peeks.close(w);
        w.openOverlay('split', '', null, from);
        return true;
      case 'split.focusNext':
      case 'split.focusPrevious':
        this.store.dispatch({ t: 'split.focus', windowId: w.id, direction: action === 'split.focusNext' ? 1 : -1 });
        return true;
      case 'split.separate': {
        const split = active ? splitOf(this.store.state, active) : null;
        if (split) this.separateSplit(w, split.id);
        return true;
      }
      case 'app.settings':
        this.openSettings();
        return true;
      case 'app.shortcuts':
        this.openSettings('shortcuts');
        return true;
      case 'app.devtools':
        // Peek's page: popped out, in a plain window (DESIGN.md §7.16). A tab's: docked, or in their window.
        if (peek) this.toggleDevtoolsOf(peek);
        else if (active && this.devtoolsAllowed(active)) this.devtools.toggle(active);
        return true;
      case 'app.devtoolsSide':
        if (active && this.devtools.placeOf(active) === 'docked') {
          this.store.dispatch({ t: 'settings.set', settings: { devtools: { side: this.store.state.settings.devtools.side === 'right' ? 'bottom' : 'right' } } });
        }
        return true;
      case 'app.devtoolsWindow':
        if (active) this.devtools.toggleWindow(active, true);
        return true;
      case 'window.close':
        w.window.close();
        return true;
      case 'app.quit':
        app.quit();
        return true;
      case 'chord.delete': {
        const chordId = this.store.state.windows[w.id]?.activeChordId;
        // Your chords only: an agent's (S18) never counts toward the one that must stay.
        if (chordId && sortedChords(this.store.state).length > 1) this.deleteChord(w, chordId);
        return true;
      }
      case 'assistant.toggle':
        void this.assistant?.act(w.id, { do: 'toggle' });
        return true;
      case 'agents.stopAll':
        // Every outside agent (S18) and every assistant reply, at once.
        this.stopAll?.();
        return true;
      case 'agents.share': {
        // The tab on screen (M1e); Peek's page isn't a tab. With Agents off, nothing.
        const nodeId = activeTabId(this.store.state, w.id);
        if (nodeId) this.agentShare?.(w.id, nodeId);
        return true;
      }
      case 'chord.separateSignIns': {
        const chordId = this.store.state.windows[w.id]?.activeChordId;
        if (chordId) this.toggleSeparateSignIns(w, chordId);
        return true;
      }
      case 'chord.proxy': {
        // A private window's chord has no proxy of its own: it uses the one for every chord, shown with the rest.
        const chord = this.store.state.chords[this.store.state.windows[w.id]?.activeChordId ?? ''];
        if (chord) this.openProxySettings(w, chord.private ? '' : chord.id);
        return true;
      }
      case 'chord.next':
      case 'chord.previous':
        this.store.dispatch({ t: 'chord.cycle', windowId: w.id, direction: action === 'chord.next' ? 1 : -1 });
        return true;
      default: {
        const goto = /^chord\.goto(\d)$/.exec(action);
        if (goto) this.store.dispatch({ t: 'chord.goto', windowId: w.id, index: Number(goto[1]) - 1 });
        return Boolean(goto);
      }
    }
  }

  /** Show the archive page: the one already open in this chord, or a new tab. */
  private openArchive(windowId: WindowId): void {
    const chordId = this.store.state.windows[windowId]?.activeChordId;
    const open = chordId ? tabsInOrder(this.store.state, chordId).find((t) => t.url.startsWith(ARCHIVE_URL)) : undefined;
    if (open) this.store.dispatch({ t: 'tab.activate', windowId, nodeId: open.id });
    else this.store.dispatch({ t: 'tab.open', windowId, url: ARCHIVE_URL });
  }

  /**
   * Bring a tab back from the archive into the window `contents` belongs to.
   * The command bar opens it; the archive page leaves it waiting in the sidebar.
   */
  async restoreArchived(contents: WebContents, archiveId: string): Promise<void> {
    const w = this.windowFor(contents);
    if (!w || this.restoring.has(archiveId)) return;
    this.restoring.add(archiveId);
    try {
      const entry = await this.options.archive.entry({ archiveId });
      if (entry) this.restoreEntry(w.id, entry, contents === w.overlay.webContents);
    } finally {
      this.restoring.delete(archiveId);
    }
  }

  private restoreEntry(windowId: WindowId, entry: ArchiveEntry, activate: boolean): void {
    this.rememberHistory(entry.tab.id, entry.nav);
    this.store.dispatch({ t: 'archive.restore', windowId, nodeId: uuidv7(), tab: entry.tab, activate });
  }

  /** Forget an archived tab for good (the archive page's Remove). */
  removeArchived(archiveId: string): void {
    this.archivedHistory.delete(archiveId);
    this.options.history({ k: 'unarchive', id: archiveId });
    this.archiveChanged();
  }

  private rememberHistory(archiveId: string, nav: NavState | null): void {
    this.archivedHistory.set(archiveId, nav);
    while (this.archivedHistory.size > MAX_REMEMBERED_HISTORIES) this.archivedHistory.delete(this.archivedHistory.keys().next().value!);
  }

  /** Every archive page that's loaded. */
  private archivePages(): WebContents[] {
    return nodeList(this.store.state)
      .filter((n): n is TabNode => n.kind === 'tab' && isInternalUrl(n.url))
      .map((n) => this.tabs.get(n.id)?.webContents)
      .filter((c): c is WebContents => c !== undefined && !c.isDestroyed());
  }

  /** Archive pages list their entries again, once a burst of changes settles. */
  private archiveChanged(): void {
    clearTimeout(this.archiveChangedTimer);
    this.archiveChangedTimer = setTimeout(() => {
      for (const contents of this.archivePages()) send(contents, 'archive:changed', null);
    }, 100);
  }

  /** What an archive page shows besides its entries: its chord's colors and every chord's name. */
  archiveSnapshot(contents: WebContents): ArchiveSnapshot {
    const state = this.store.state;
    const nodeId = this.tabs.nodeFor(contents);
    const node = nodeId ? nodeOf(state, nodeId) : undefined;
    return {
      theme: node ? (state.chords[node.chordId]?.theme ?? null) : null,
      interface: state.settings.interface,
      chords: sortedChords(state).map((c) => ({ id: c.id, name: c.name, icon: c.icon })),
    };
  }

  /** Hold Ctrl and press Tab to walk back through recently used tabs; release to land. */
  private cycleRecent(windowId: WindowId, direction: 1 | -1): void {
    const state = this.store.state;
    if (!this.recent || this.recent.windowId !== windowId) {
      const chordId = state.windows[windowId]?.activeChordId;
      if (!chordId) return;
      const order = tabsInOrder(state, chordId)
        .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
        .map((t) => t.id);
      if (order.length < 2) return;
      this.recent = { windowId, order, index: 0 };
    }
    const r = this.recent;
    r.index = (r.index + direction + r.order.length) % r.order.length;
    this.store.dispatch({ t: 'tab.activate', windowId, nodeId: r.order[r.index]!, touch: false });
  }

  private finishRecentCycle(): void {
    const r = this.recent;
    this.recent = null;
    if (r) this.store.dispatch({ t: 'tab.activate', windowId: r.windowId, nodeId: r.order[r.index]!, touch: true });
  }
}
