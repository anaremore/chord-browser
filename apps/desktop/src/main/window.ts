/**
 * One Chord window (ARCHITECTURE.md §5). Views, bottom to top (window-stack.ts has the whole order):
 *   shell    Chord's UI, full window, transparent
 *   tabs     the active tab, or 2–4 split panes, inset and rounded;
 *            a pane's docked developer tools beside its page (DESIGN.md §7.16)
 *   popover  find bar and permission prompts: sized to its cards, at the frame's top-right
 *   preview  a pinned tab's or folder's hover preview, beside the sidebar (DESIGN.md §7.6)
 *   floating an extension's popup, under its button (at most one)
 *   overlay  the command bar: always loaded, hidden until ⌘T / ⌘L (and Peek's scrim and header)
 *   peek     Peek's page, in the card the overlay draws (DESIGN.md §7.9)
 * At launch, popover, preview and overlay load once the shell has painted (`deferViews`).
 */
import { join } from 'node:path';
import { cardsYours, registerWindowShown, shownIn, unregisterWindowShown, type ShownParts } from './window-shown';
import { AGENT_BAR_HEIGHT, clampPeekCard, DEFAULT_DEVTOOLS, devtoolsLayout, devtoolsSize, paneRects, peekArea, type Bounds, type DevtoolsLayout, type DevtoolsSettings, type SplitDirection, type WindowId, type WindowModel } from '@chord/core';
import type { OverlayOpenEvent, PeekState, PopoverCover as Cover, Rect, Role, Toast } from '@chord/ipc';
import type { DockWindow } from './player/dock';
import { frameRadius, radius, size, space, springCurve, springs } from '@chord/tokens';
import { BaseWindow, MessageChannelMain, app, WebContentsView, nativeTheme, screen, webContents, type Menu, type MessagePortMain, type Session, type WebContents, type View } from 'electron';
import { FrameSnapshots, offscreen } from './frame-snapshot';
import { registerCaller, send } from './ipc';
import { epochNow, markLaunch } from './perf';
import { atLeastTall, browserMinSize, keptInside } from './bounds';
import { applyMaterial, onUiScale, platform, systemInfo, titleBarOverlay, trafficLightPosition, uiScale, windowChromeOptions } from './platform';
import { lockToOrigins } from './security';
import { originOf } from './urls';
import { pageOf } from './view-page';
import { isAgentInput } from './control/input';
import { keysTo, stays, usable, type Place, type Put, type There, type To } from './window-keys';
import { applyOrder, stackOrder } from './window-stack';

export type SidebarMode = WindowModel['sidebar'];

export interface AppWindowOptions {
  id: WindowId;
  uiSession: Session;
  bounds: Bounds | null;
  sidebar: SidebarMode;
  sidebarWidth: number;
  /** A private window: always dark, and titled so in the taskbar and window switcher. */
  private?: boolean;
  onBounds(bounds: Bounds): void;
  /** Presenting mode is on: Chord's toasts aren't shown, except about the share itself. */
  presenting(): boolean;
  /** Where docked developer tools go, and how big they are (Settings' one setting). */
  devtools?: DevtoolsSettings;
  /**
   * Launch: the command bar, popover and preview load only once the shell has
   * painted. Main serves every file of Chord's own views, so loading them
   * alongside the shell slows its start.
   */
  deferViews?: boolean;
}

interface FrameOrigin {
  left: number;
  top: number;
}

/** Where the content frame starts: right of the sidebar, or just inset when it's collapsed (DESIGN.md §3.3). */
function frameOrigin(sidebar: SidebarMode, sidebarWidth: number): FrameOrigin {
  if (sidebar === 'collapsed') return { left: size.frameInset, top: size.strip };
  return { left: sidebarWidth, top: platform === 'darwin' ? size.frameInset : size.strip };
}

const FRAME_SPRING = springCurve(springs.smooth);
const FRAME_TICK_MS = 1000 / 60;
/** How long a parked tab stays a pixel taller to repaint (`repaintParked`): long enough for two separate relayouts. */
const NUDGE_MS = 250;
/** The hover preview glides between rows on `snappy` (DESIGN.md §7.6). */
const PREVIEW_SPRING = springCurve(springs.snappy);
/** The preview page pads its card so the whole shadow shows (more below); the card's own edge sits this far in. */
const PREVIEW_PAD = space[6];
/** Views held back at launch load this long after the shell loaded, if it hasn't painted by then (`deferViews`). */
const DEFERRED_VIEWS_CAP_MS = 2000;

/**
 * A rect in Chord's UI units (the shell's CSS pixels, which is what the shell
 * reports and what the layout below works in) as window pixels, at the
 * interface size (DESIGN.md §10). Edges are rounded rather than sizes, so
 * neighbors stay flush.
 */
export function toWindowRect(r: Rect, s = uiScale()): Rect {
  const x = Math.round(r.x * s);
  const y = Math.round(r.y * s);
  return { x, y, width: Math.round((r.x + r.width) * s) - x, height: Math.round((r.y + r.height) * s) - y };
}

/**
 * A window's HWND as a decimal string, for the window-owner helper (player/dock.ts); '0' off Windows,
 * where the native handle is something else (an NSView pointer, an X11 id, nothing on Wayland).
 */
export function hwndOf(window: BaseWindow): string {
  if (process.platform !== 'win32' || window.isDestroyed()) return '0';
  const handle = window.getNativeWindowHandle();
  return handle.length >= 8 ? handle.readBigUInt64LE(0).toString() : '0';
}

/** Where the menu under a sign-in field goes: the field's box in its page's CSS pixels, and that page's zoom. */
export interface PopoverAnchor {
  readonly contents: WebContents;
  readonly rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly zoom: number;
}

/** How split panes share the content frame (DESIGN.md §7.9). */
export interface PaneLayout {
  direction: SplitDirection;
  sizes: number[];
}

export type UiSurface = 'shell' | 'overlay' | 'popover' | 'preview' | 'settings' | 'archive' | 'mini' | 'reader' | 'devtools' | 'dialog';

/** A pane's developer tools, docked beside its page (DESIGN.md §7.16): their view, and the tab they inspect. */
export interface DockedDevtools {
  view: WebContentsView;
  tab: string;
}

/** A view that floats over the page until something else happens (an extension's popup). */
export interface FloatingView {
  readonly view: WebContentsView;
  close(): void;
}

/**
 * Each surface's preload and IPC role. Settings and the archive page are both
 * Chord's own pages, but only the archive sees archived tabs; a reader view
 * sees its own tab's article.
 */
const SURFACES: Record<UiSurface, { preload: string; role: Role }> = {
  shell: { preload: 'shell', role: 'shell' },
  overlay: { preload: 'overlay', role: 'overlay' },
  popover: { preload: 'popover', role: 'popover' },
  preview: { preload: 'preview', role: 'preview' },
  settings: { preload: 'internal', role: 'internal' },
  archive: { preload: 'archive', role: 'archive' },
  mini: { preload: 'mini', role: 'mini' },
  reader: { preload: 'reader', role: 'reader' },
  devtools: { preload: 'devtools', role: 'devtools' },
  dialog: { preload: 'dialog', role: 'dialog' },
};

/**
 * Put a view at `rect`, unless it's there already. Every move of a page makes
 * it lay itself out again, so pages move only when they really go somewhere.
 */
function place(view: WebContentsView, rect: Rect): void {
  const to = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
  const now = view.getBounds();
  if (now.x !== to.x || now.y !== to.y || now.width !== to.width || now.height !== to.height) view.setBounds(to);
}

/** A page's card (#240), just above the page's view and exactly its size. Moved in the stack only when it isn't there already. */
export function putCardOn(root: View, page: View, card: WebContentsView, corners: number): void {
  place(card, page.getBounds());
  const at = root.children.indexOf(page);
  if (at < 0) return takeCardOff(root, card);
  if (root.children[at + 1] !== card) {
    if (root.children.includes(card)) root.removeChildView(card);
    root.addChildView(card, root.children.indexOf(page) + 1);
  }
  card.setBorderRadius(corners);
  if (!card.getVisible()) card.setVisible(true);
}

/** A key that's Chord's own wherever you are: with a modifier, or a function key. */
export const isShortcut = (input: { control: boolean; meta: boolean; alt: boolean; key: string }): boolean => input.control || input.meta || input.alt || /^F\d/.test(input.key);

/** Off this root, if it's on it: one that moved on with its page (a mini window's to a tab) is the other window's now. */
export function takeCardOff(root: View, card: WebContentsView): void {
  if (!root.children.includes(card)) return;
  if (pageOf(card)) card.setVisible(false);
  root.removeChildView(card);
}

/** Peek's card at home (its default box): up to 88% of the focused pane, at most 1200 × 900, centered in it (DESIGN.md §7.9). */
const PEEK_SHARE = 0.88;
const PEEK_MAX = { width: 1200, height: 900 } as const;

/** What a Peek shows, apart from where its card is (main works that out from the window). */
export type PeekInfo = Omit<PeekState, 'card' | 'home' | 'area' | 'growing'>;

function uiUrl(surface: UiSurface): string {
  const dev = process.env['ELECTRON_RENDERER_URL'];
  return dev ? `${dev}/${surface}/index.html` : `chord://${surface}/`;
}

/** A view of Chord's own UI: sandboxed, on the in-memory UI session, locked to its origin. */
/** Chord's own views reload when their renderer dies, at most this often, so one that crashes as it loads doesn't spin. */
const UI_CRASH_RELOADS = 3;
const UI_CRASH_WINDOW_MS = 60_000;

/**
 * A view of Chord's own comes back by itself when its renderer crashes or is
 * killed: reloaded, and the window, which resets what it knew of the view as
 * it starts loading, carries on. The archive page is a tab: tabs.ts brings it back.
 */
function reloadOnCrash(contents: WebContents, surface: UiSurface): void {
  const crashes: number[] = [];
  contents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit' || contents.isDestroyed()) return;
    const now = Date.now();
    while (crashes.length > 0 && now - crashes[0]! > UI_CRASH_WINDOW_MS) crashes.shift();
    if (crashes.length >= UI_CRASH_RELOADS) {
      console.error(`[chord] the ${surface} view keeps stopping (${details.reason}); not reloading it again`);
      return;
    }
    crashes.push(now);
    contents.reload();
  });
}

export function createUiView(uiSession: Session, surface: UiSurface, hash?: string, { load = true }: { load?: boolean } = {}): WebContentsView {
  const { preload, role } = SURFACES[surface];
  const view = new WebContentsView({
    webPreferences: {
      session: uiSession,
      preload: join(import.meta.dirname, `../preload/${preload}.cjs`),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      zoomFactor: uiScale(),
      // A view that loads out of sight never takes the keyboard with it (#848): the window gives it (settleKeys).
      focusOnNavigation: surface !== 'popover' && surface !== 'preview' && surface !== 'overlay',
    },
  });
  view.setBackgroundColor('#00000000');
  // The interface size (DESIGN.md §10): kept across reloads, and followed when it changes.
  const contents = view.webContents;
  const zoom = () => {
    if (!contents.isDestroyed() && Math.abs(contents.getZoomFactor() - uiScale()) > 0.001) contents.setZoomFactor(uiScale());
  };
  contents.on('did-navigate', zoom);
  const stopZoom = onUiScale(zoom);
  contents.once('destroyed', stopZoom);
  const url = uiUrl(surface);
  const origin = originOf(url);
  if (!origin) throw new Error(`Bad UI URL ${url}`);
  registerCaller(view.webContents, role, [origin]);
  lockToOrigins(view.webContents, [origin]);
  if (surface !== 'archive') reloadOnCrash(contents, surface);
  if (load) void view.webContents.loadURL(hash ? `${url}#${encodeURIComponent(hash)}` : url);
  return view;
}

export class AppWindow {
  readonly id: WindowId;
  readonly window: BaseWindow;
  readonly shell: WebContentsView;
  readonly overlay: WebContentsView;
  readonly popover: WebContentsView;
  readonly preview: WebContentsView;
  private previewSize = { width: 0, height: 0 };
  /** A preview has a place and a size: it shows, unless a box over a page's card hides it. */
  private previewWanted = false;
  /** The hovered row's top and bottom, while a preview is wanted. */
  private previewAnchor: { top: number; bottom: number } | null = null;
  private previewGlide = false;
  private previewAnimation: ReturnType<typeof setInterval> | undefined;
  /** The pages shown: one tab, or a split's panes in order. */
  private panes: WebContentsView[] = [];
  private focusedPane = 0;
  /**
   * Each pane's place in the split's layout (#609 r1, B2): a split pane with no page (a sandboxed popup's tab, Chord's
   * frame in its place) leaves its place empty for the shell, rather than the others moving up into it.
   */
  private paneSlots: number[] = [];
  private slotCount = 0;
  /** The split's active pane has no page: the shell holds the keyboard. */
  private focusOnShell = false;
  private paneLayout: PaneLayout | null = null;
  /** Each pane's docked developer tools, in pane order; null where its tab has none open here. */
  private devtools: (DockedDevtools | null)[] = [];
  /** The tab on screen is an agent's with its bar (S18): the page sits below it. */
  private agentBar = false;
  /** The popover shows an agent's connect card (S18): it's placed centered. */
  private popoverCentered = false;
  private devtoolsSettings: Pick<DevtoolsSettings, 'side' | 'width' | 'height'> = DEFAULT_DEVTOOLS;
  /** The edge between a page and its developer tools is being dragged: their size until it's let go. */
  private devtoolsDrag: number | null = null;
  /** Pages hidden while the frame shows why they didn't load (or that they crashed). */
  private hiddenPanes = new Set<WebContentsView>();
  /** Shared tabs this window keeps out of sight while they aren't on screen, so they keep painting (`park`). */
  private parked: WebContentsView[] = [];
  /** Parked tabs a pixel taller for a moment, so they paint (`repaintParked`). */
  private readonly nudged = new Set<WebContentsView>();
  private popoverSize = { width: 0, height: 0 };
  /**
   * The menu under a sign-in field (S17 §9): a small view of its own, so the popover's cards stay where they are
   * (and keep what's typed in them). Made the first time a window needs it, then shown and hidden, never made again.
   */
  private menuView: WebContentsView | null = null;
  private menuSize = { width: 0, height: 0 };
  private menuAnchor: PopoverAnchor | null = null;
  private readonly uiSession: Session;
  /** The menu's view was made: main hears its presses (before-mouse-event) from then on. */
  onMenuView: ((contents: WebContents) => void) | null = null;
  private anchor: Rect | null = null;
  private overlayVisible = false;
  /**
   * Where the pages are, or what covers them, may have changed: the window
   * moved, resized or minimized, the layout changed, or one of Chord's views
   * over the pages came or went. Chord Player, docked in a tab, follows (player/dock.ts).
   */
  onPlacement: (() => void) | null = null;
  /** How often the popover's cards moved, or came out from under something: a click meant for what was there isn't theirs (#765). */
  popoverMoves = 0;
  onPopoverMoved: (() => void) | null = null;
  private popoverWas = '';
  private overlaySeq = 0;
  /** The overlay is the extensions or downloads list: one that's open as a page starts to ask goes (#797). */
  private overlayList = false;
  /**
   * Where you put the keyboard, the latest first: with what's on screen, all `settleKeys` goes by. A choice comes from a
   * press or a command. A page's focus event, or an extension popup's, counts as one only because Chord can't hear the
   * press there, and only while nothing is being shown or hidden: showing, hiding and moving views moves the focus
   * without you. Measured (Electron 45.6, X11): `focus()` tells both pages before it returns; hiding or removing the view
   * that has the keyboard leaves it with nobody, and nothing gives it back later; `addChildView` of a view the window
   * has already reorders it and keeps its focus (restack takes a view off to move it, and so loses it). macOS hands it
   * on instead, to a view of its own choosing (#200, #201).
   */
  private readonly chosen: WebContents[] = [];
  /** What the change under way sends it to: there if it can be, as the change ends. Nothing is owed after. */
  private named: WebContents[] = [];
  /** A box that asks is among the cards, and whether you could see it at the last look: as it comes into sight, it has it. */
  private boxAsks = false;
  private boxSeen = false;
  /** Find was asked for before its bar was on screen: as it comes, it has the keyboard, unless you've gone elsewhere. */
  private findComing = false;
  /** How many changes to what's shown are under way: the keyboard is settled once, as the outermost one ends. */
  private changing = 0;
  /** `settleKeys` is moving the keyboard: the focus events that follow are its own. */
  private settling = false;
  /** Who had the keyboard as the change under way began. */
  private heldBefore: WebContents | null = null;
  /** A box that takes a secret or a yes of yours is among the popover's cards (Browser): the popover is over a page's card. */
  private popoverOver = false;
  /** The command bar listens only once it has started; an opening asked for before that waits here. */
  private overlayReady = false;
  /** Toasts wait for the shell to load: one sent earlier (an update found at launch) would be lost. */
  private shellLoaded = false;
  private pendingToasts: Toast[] = [];
  private pendingOpen: { mode: OverlayOpenEvent['mode']; url: string; anchor: Rect | null; from: 'shell' | 'page'; requestedAt: number; capture?: OverlayOpenEvent['capture'] } | null = null;
  /** The shell has painted its first frame: the window's launch is over. */
  private shellPainted = false;
  readonly isPrivate: boolean;
  private readonly presenting: () => boolean;
  private origin: FrameOrigin;
  /** The frame changes size by its pages' snapshot (ARCHITECTURE.md §5), never by moving them every frame. */
  private readonly snapshots: FrameSnapshots;
  /** The shell's port for the snapshot's events, once it asks (connectSnapshots); gone when the shell loads again. */
  private snapshotPort: MessagePortMain | null = null;
  /** Minimal mode's peek: the shell sits above the page so the sidebar can float over it. */
  private peeking = false;
  /** The shell had the keyboard as the sidebar came out. */
  private shellHadKeys = false;
  /** The sidebar has just slid away, with what you did in it: the keyboard doesn't stay there. */
  private slidIn = false;
  /** A tab is being dragged from the sidebar: the shell sits above the pages to show split drop zones. */
  private lifted = false;
  /** The page is in HTML fullscreen (a video): it covers the whole window, above Chord's own views. */
  private pageFullScreen = false;
  private floating: FloatingView | null = null;
  /** Peek: its page, and what its chrome in the overlay shows. */
  private peekView: WebContentsView | null = null;
  /** Peek's page once it's in the window: it goes in once its card has landed. */
  private peekIn: WebContentsView | null = null;
  private peek: PeekInfo | null = null;
  private peekSeq = 0;
  /**
   * Where Peek's card was left in this window (moved or resized), for this Peek and the next; null: at home. In
   * memory only, so each window has its own until Chord quits. Clamped to the page area as it's read, not here,
   * so a window that shrinks and grows again gives it back.
   */
  private peekBox: Rect | null = null;
  /** Open as tab is growing Peek's page into the frame (`growPeekToFrame`): its card doesn't move any more. */
  private peekGrowing = false;
  private peekTimer: ReturnType<typeof setTimeout> | undefined;
  /** Peek asked for before the overlay listens (a click just after launch): it opens once it does. */
  private pendingPeek: { view: WebContentsView; info: PeekInfo; delayMs: number } | null = null;
  /** The assistant's panel on the right (0 when closed): the page's frame ends before it, with a gap. */
  private assistantWidth = 0;
  /** The assistant's openings and closings waiting for their frame change, oldest first. */
  private readonly assistantChanges: { width: number; publish(): void }[] = [];
  /** Views waiting for the shell's first paint to load (`deferViews`). */
  private deferred: { view: WebContentsView; surface: UiSurface }[] = [];

  constructor({ id, uiSession, bounds, sidebar, sidebarWidth, private: isPrivate = false, onBounds, presenting, devtools, deferViews = false }: AppWindowOptions) {
    this.id = id;
    this.uiSession = uiSession;
    if (devtools) this.devtoolsSettings = devtools;
    this.isPrivate = isPrivate;
    this.presenting = presenting;
    this.origin = frameOrigin(sidebar, sidebarWidth);
    const forced = isPrivate ? 'dark' : null;
    const area = (bounds ? screen.getDisplayMatching(bounds) : screen.getPrimaryDisplay()).workArea;
    const min = browserMinSize(uiScale(), area);
    // A size saved at a smaller interface size grows to this one's smallest.
    const saved = bounds && atLeastTall(bounds, min.height, area);
    this.window = new BaseWindow({
      ...(saved ? { x: saved.x, y: saved.y, width: saved.width, height: saved.height } : { width: 1280, height: 820 }),
      minWidth: min.width,
      minHeight: min.height,
      title: isPrivate ? 'Chord (private window)' : 'Chord',
      show: false,
      ...windowChromeOptions(forced),
    });
    if (bounds?.maximized) this.window.maximize();

    this.shell = createUiView(uiSession, 'shell');
    // What it shows, for the focus an agent's action gives back (#115, B2: never a page you left, nor the agent's).
    // As the floating views give the keyboard back (#322's SF1): a page you see (the shell, a pane on screen, the command
    // bar while open, Peek, a docked DevTools) or a floating view on screen; and the page it would give it to.
    registerWindowShown(this.window, {
      seen: (c) => shownIn(c, this.shownParts(), { floating: true }),
      page: () => this.focusHome(),
    });
    const load = !deferViews;
    this.popover = createUiView(uiSession, 'popover', undefined, { load });
    this.popover.setVisible(false);
    this.preview = createUiView(uiSession, 'preview', undefined, { load });
    this.preview.setVisible(false);
    this.overlay = createUiView(uiSession, 'overlay', undefined, { load });
    this.overlay.setVisible(false);
    // The command bar first: it's the one most likely to be wanted soon.
    if (deferViews) this.deferred = [{ view: this.overlay, surface: 'overlay' }, { view: this.popover, surface: 'popover' }, { view: this.preview, surface: 'preview' }];
    // Tab views go in at index 1, between the shell and the popover.
    this.window.contentView.addChildView(this.shell);
    this.window.contentView.addChildView(this.popover);
    this.window.contentView.addChildView(this.preview);
    this.window.contentView.addChildView(this.overlay);

    // The snapshot's rects are the layout's, in the shell's CSS pixels: the shell draws the pictures with them.
    this.snapshots = new FrameSnapshots({
      // Over the shell's own port when it has one: pictures skip the preload, and its worker makes them drawable.
      tell: (event) => {
        if (this.snapshotPort) this.snapshotPort.postMessage(event);
        else send(this.shell.webContents, 'frame:snapshot', event);
      },
      panes: () => this.framePictures(),
      canSnapshot: () => this.canSnapshot(),
      targets: () => this.framePictures().map((p) => p.rect),
      layout: () => this.layout(),
    });
    this.layout();
    let boundsTimer: ReturnType<typeof setTimeout> | undefined;
    const reportBounds = () => {
      clearTimeout(boundsTimer);
      boundsTimer = setTimeout(() => {
        if (this.window.isDestroyed() || this.window.isMinimized() || this.window.isFullScreen()) return;
        const maximized = this.window.isMaximized();
        const b = maximized ? this.window.getNormalBounds() : this.window.getBounds();
        onBounds({ x: b.x, y: b.y, width: b.width, height: b.height, maximized });
      }, 400);
    };
    this.window.on('resize', () => {
      this.change(() => {
        this.closeFloating();
        this.hidePreview();
        // A frame snapshot's pictures are going to where the frame was: the pages come back at once.
        this.snapshots.finish();
        this.layout();
      });
      reportBounds();
    });
    this.window.on('move', reportBounds);
    // Back in front: the OS gives the focus back to the view that had it last, which can be one that's gone, a page parked
    // here (an agent's), or on macOS a floating view (#201). A turn later, once it has.
    this.window.on('focus', () => setTimeout(() => this.settleKeys(), 0));
    // The cards' focus is watched from the start (#200): a click in them owns it; focus they didn't ask for goes back.
    this.watchFloating(
      pageOf(this.popover),
      () => {
        clearTimeout(this.floatingTimer);
        // Pressed into, the cards are yours, whatever box among them asked.
        this.boxAsks = false;
        this.choose(pageOf(this.popover));
      },
      () => this.popoverCover(),
    );
    // A press or typing in the shell or the command bar puts the keyboard there. So does the shell taking the focus when
    // Chord didn't give it and nothing is being shown or hidden: a screen reader or a finger sends no press Chord hears.
    // Not as it loads, which is Chromium's. The command bar's focus alone only leaves the floating views.
    for (const view of [this.shell, this.overlay]) {
      const contents = pageOf(view);
      contents?.on('focus', () => {
        if (this.settling || this.changing > 0) return;
        if (view === this.shell && !contents.isLoading()) this.choose(contents);
        this.keysLeftFloating();
      });
      contents?.on('before-input-event', (_event, input) => {
        if (input.type === 'keyDown' && !isShortcut(input)) this.choose(contents);
      });
      contents?.on('before-mouse-event', (_event, mouse) => {
        if (mouse.type === 'mouseDown') this.choose(contents);
      });
    }
    if (platform === 'darwin') this.window.on('leave-full-screen', () => this.refreshPageFullScreen());
    for (const event of ['move', 'minimize', 'restore', 'show', 'hide', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen', 'focus'] as const) {
      this.window.on(event as 'move', () => this.placementChanged());
    }
    this.window.on('maximize', reportBounds);
    this.window.on('unmaximize', reportBounds);

    const onTheme = () => {
      if (platform !== 'darwin') this.window.setTitleBarOverlay?.(titleBarOverlay(forced));
      applyMaterial(this.window, forced);
      for (const view of [this.shell, this.popover, this.preview, this.overlay]) send(view.webContents, 'system:changed', systemInfo());
    };
    nativeTheme.on('updated', onTheme);
    // A new interface size: the caption controls follow the strip, and everything is placed again.
    const stopScale = onUiScale(() => {
      if (this.window.isDestroyed()) return;
      if (platform === 'darwin') this.window.setWindowButtonPosition(trafficLightPosition(size.header, 16));
      this.fitSmallestSize();
      onTheme();
      this.closeFloating();
      this.hidePreview();
      this.layout();
    });
    this.window.on('closed', () => {
      unregisterWindowShown(this.window);
      stopScale();
      clearTimeout(this.floatingTimer);
      this.closeFloating();
      clearTimeout(this.peekTimer);
      this.pendingPeek = null;
      nativeTheme.off('updated', onTheme);
      clearTimeout(boundsTimer);
      this.snapshots.dispose();
      clearInterval(this.previewAnimation);
      for (const view of [this.shell, this.popover, this.preview, this.overlay, this.menuView]) pageOf(view)?.close();
    });

    markLaunch('windowCreated');
    // Quitting right after launch can close the window before its shell has loaded.
    this.shell.webContents.once('did-finish-load', () => {
      markLaunch('shellLoaded');
      if (this.window.isDestroyed()) return;
      this.window.show();
      markLaunch('windowShown');
      // A shell that never paints (its window out of sight) doesn't keep the rest from loading.
      if (this.deferred.length > 0) setTimeout(() => this.loadDeferred(), DEFERRED_VIEWS_CAP_MS);
    });
    this.shell.webContents.on('did-start-loading', () => {
      this.shellLoaded = false;
      this.snapshotPort?.close();
      this.snapshotPort = null;
    });
    this.shell.webContents.on('did-finish-load', () => {
      this.shellLoaded = true;
      const pending = this.pendingToasts;
      this.pendingToasts = [];
      for (const toast of pending) send(this.shell.webContents, 'toast:show', toast);
      if (this.overlayVisible) send(this.shell.webContents, 'overlay:shown', true);
    });
    // Loading again (a reload, or after a crash), the command bar isn't listening until it says so. An open Peek's
    // chrome went with the old page: it waits to open again, its page where it is, as one before the overlay listens.
    this.overlay.webContents.on('did-start-loading', () => {
      this.overlayReady = false;
      if (this.peek && this.peekView) {
        this.pendingPeek = { view: this.peekView, info: this.peek, delayMs: 0 };
        this.peek = null;
      }
    });
  }

  /**
   * A toast in this window's sidebar (or minimal bar), once its shell can show it. In presenting mode, only one about
   * the share: false when it's skipped there.
   */
  toast(toast: Toast): boolean {
    if (this.presenting() && !toast.whilePresenting) return false;
    if (this.shellLoaded) send(this.shell.webContents, 'toast:show', toast);
    // The same toast again replaces the one waiting, as it would on screen.
    else this.pendingToasts = [...this.pendingToasts.filter((t) => t.id !== toast.id), toast];
    return true;
  }

  /** The focused page: the active tab, or the focused pane of a split. */
  private get tabView(): WebContentsView | null {
    if (this.focusOnShell) return null;
    return this.panes[this.focusedPane] ?? null;
  }

  /** Whether the shell sits above the pages (the sidebar peeking, or a drag showing drop zones). */
  private get shellRaised(): boolean {
    return this.peeking || this.lifted;
  }

  /**
   * Show tabs' views in the content frame: one, or a split's panes laid out
   * by `layout`, with `focused` the one that takes the keyboard. None: the
   * shell's empty state shows through. `devtools`: each pane's docked
   * developer tools, beside its page (DESIGN.md §7.16). A null entry is a
   * pane with no page (#609 r1, B2): its place stays empty, the shell's frame
   * shows there, and focused, the shell takes the keyboard.
   */
  showTabs(views: readonly (WebContentsView | null)[], focused: number, layout: PaneLayout | null, devtools: readonly (DockedDevtools | null)[] = []): void {
    this.change(() => {
      // Pages coming or going while a frame snapshot moves: the pictures are of the old ones, so they're done.
      this.snapshots.finish();
      const slots = views.slice(0, 4);
      const next = slots.filter((v): v is WebContentsView => v !== null);
      const nextSlots = next.map((v) => slots.indexOf(v));
      const onShell = slots[focused] === null;
      const focus = onShell ? null : (slots[focused] ?? next[0] ?? null);
      const focusChanged = focus !== this.tabView;
      const same =
        next.length === this.panes.length && next.every((v, i) => v === this.panes[i]) && nextSlots.every((n, i) => n === this.paneSlots[i]) && slots.length === this.slotCount;
      this.paneLayout = slots.length > 1 ? layout : null;
      this.paneSlots = nextSlots;
      this.slotCount = slots.length;
      this.focusOnShell = onShell;
      // Beside their pages; taken off a pane, they stay open: their tab's.
      this.devtools = next.map((v) => devtools[slots.indexOf(v)] ?? null);
      if (same && !focusChanged) {
        this.layout();
        return;
      }
      // A box you're typing in keeps the keyboard, whatever tab comes under it.
      const inBox = focusChanged && this.placeNow() === 'box';
      if (focusChanged) {
        // Another tab: what the floating views owned was for the one you left.
        if (!inBox) this.forgetCards();
        this.closeFloating();
        // Fullscreen belonged to the page going away; Chord's frame comes back for the next one.
        if (this.pageFullScreen) this.leavePageFullScreen();
      }
      for (const view of next) {
        this.watchPage(view);
        view.setVisible(!this.hiddenPanes.has(view));
      }
      for (const tools of this.devtools) if (tools) this.watchPage(tools.view);
      this.panes = [...next];
      this.focusedPane = focus ? next.indexOf(focus) : 0;
      this.layout();
      if (!focusChanged) return;
      // A page that's gone, or an active pane with none (Chord's frame in its place, #609 r1, B2), leaves the keyboard
      // with the shell. Under the command bar or your box, it's where you'll be once that goes.
      const to = pageOf(focus) ?? pageOf(this.shell);
      if (this.overlayVisible || inBox) this.chooseNext(to);
      else this.sendKeys(to);
    });
  }

  get activeTabContents() {
    return pageOf(this.tabView) ?? null;
  }

  /**
   * Pane `i`'s docked developer tools while their page is there. Ones whose page is gone (quitting, or it
   * crashed away before DevTools.close cleared them here) aren't laid out, pictured or focused: their view
   * has no page to read on macOS (view-page.ts).
   */
  private dockedDevtools(i: number): DockedDevtools | null {
    const tools = this.devtools[i];
    return tools && pageOf(tools.view) ? tools : null;
  }

  /** Settings changed where docked developer tools go, or how big they are: they move now. */
  setDevtoolsSettings(settings: Pick<DevtoolsSettings, 'side' | 'width' | 'height'>): void {
    const was = this.devtoolsSettings;
    if (was.side === settings.side && was.width === settings.width && was.height === settings.height) return;
    this.devtoolsSettings = { side: settings.side, width: settings.width, height: settings.height };
    if (!this.devtools.some(Boolean) || this.window.isDestroyed()) return;
    this.snapshots.finish();
    this.layout();
  }

  /**
   * The edge between a page and its developer tools, dragged: they're `size`
   * px until it's let go (null), when Settings has the size. The pages follow
   * live, as split view's dividers do.
   */
  dragDevtools(size: number | null): void {
    if (this.devtoolsDrag === size || this.window.isDestroyed()) return;
    this.devtoolsDrag = size;
    this.snapshots.finish();
    this.layout();
  }

  /** Whether the focused pane's tab has its developer tools docked here (one of F6's regions). */
  get devtoolsShown(): boolean {
    return !this.window.isDestroyed() && Boolean(this.dockedDevtools(this.focusedPane));
  }

  /** Docked developer tools' page, edge and frame in a pane: at the edge being dragged, or the setting for their side. */
  private devtoolsLayoutIn(pane: Rect): DevtoolsLayout {
    return devtoolsLayout(pane, this.devtoolsSettings.side, this.devtoolsDrag ?? devtoolsSize(this.devtoolsSettings));
  }

  /** Each pane's page in the frame: its pane, less its docked developer tools. */
  private pageRectsIn(frame: Rect): Rect[] {
    return this.paneRectsIn(frame).map((pane, i) => (this.dockedDevtools(i) ? this.devtoolsLayoutIn(pane).page : pane));
  }

  /**
   * What the frame snapshot pictures, in the layout's units: each page, and
   * each pane's docked developer tools as their whole frame, the picture
   * under the header the shell draws for them.
   */
  private framePictures(): { view: WebContentsView; rect: Rect; header?: { tab: string; height: number } }[] {
    const frame = this.frameRect();
    const rects = this.paneRectsIn(frame);
    return this.panes.flatMap((view, i) => {
      const pane = rects[i] ?? frame;
      const tools = this.dockedDevtools(i);
      if (!tools) return [{ view, rect: pane }];
      const d = this.devtoolsLayoutIn(pane);
      return [
        { view, rect: d.page },
        { view: tools.view, rect: d.card, header: { tab: tools.tab, height: d.view.y - d.card.y } },
      ];
    });
  }

  /** Whether this window has the view: one of its panes, or a shared tab it keeps out of sight. */
  holds(view: WebContentsView): boolean {
    return this.panes.includes(view) || this.parked.includes(view);
  }

  /** Whether this view is parked here off screen only, not a pane you see. */
  parks(view: WebContentsView): boolean {
    return this.parked.includes(view) && !this.panes.includes(view);
  }

  private readonly pagesWatched = new WeakSet<WebContents>();

  /**
   * A page that takes the keyboard, or an extension's popup: where you put it, if nothing is being shown or hidden (see
   * `chosen`). Never a page parked here, which you can't have pressed, nor by input Chord sends for an agent.
   */
  private watchPage(view: WebContentsView): void {
    const contents = pageOf(view);
    if (!contents || this.pagesWatched.has(contents)) return;
    this.pagesWatched.add(contents);
    contents.on('focus', () => {
      if (this.settling || this.changing > 0 || this.isParkedOnly(contents) || isAgentInput(contents)) return;
      // A popup still loading off the window, under a box that asks: not somewhere you went, and the box has it back.
      if (contents === pageOf(this.floating?.view) && !this.popupKeeps()) return void setTimeout(() => this.settleKeys(), 0);
      this.choose(contents);
      this.keysLeftFloating();
    });
  }

  /** A page parked here and not shown (an agent's tab working behind your page). */
  private isParkedOnly(contents: WebContents): boolean {
    return this.parked.some((v) => v.webContents === contents && !this.panes.includes(v));
  }

  /** Parked pages whose taking the focus is watched. */
  private readonly watchedFocus = new WeakSet<WebContents>();

  /**
   * Keep these shared tabs attached while they aren't on screen (ARCHITECTURE.md
   * §9), out of sight the way the frame snapshot keeps its pages (`offscreen`):
   * a view taken off its window has no compositor, and the page sharing it
   * would get a frozen picture. Each waits at the frame's size, so what's
   * shared doesn't change shape. Ones not listed any more are let go, unless
   * they're on screen here.
   */
  park(views: readonly WebContentsView[]): void {
    this.change(() => {
      if (this.window.isDestroyed()) return;
      // Your focus stays where it is (Neon's review of #110, seen in agents.spec): a page parked here (an agent's tab)
      // that takes it (the OS handing a view just shown its window's focus, a page it loads, the agent's input) gives it
      // back at once (`settleKeys`).
      this.parked = views.filter((view) => Boolean(pageOf(view)));
      for (const view of this.parked) {
        if (this.panes.includes(view)) continue;
        view.setVisible(true);
        const contents = view.webContents;
        if (!this.watchedFocus.has(contents)) {
          this.watchedFocus.add(contents);
          contents.on('focus', () => setTimeout(() => this.settleKeys(), 0));
        }
      }
      this.layout();
    });
  }

  /**
   * A parked tab paints a fresh frame: a still page sends the page sharing it
   * nothing new otherwise, and a stream that started after its last frame
   * would stay empty. It grows a pixel, out of sight, and back a moment later:
   * each a relayout the page paints. Nothing for a page on screen.
   */
  repaintParked(view: WebContentsView): void {
    if (!this.parked.includes(view) || this.panes.includes(view) || this.nudged.has(view)) return;
    this.nudged.add(view);
    this.layout();
    setTimeout(() => {
      this.nudged.delete(view);
      this.layout();
    }, NUDGE_MS);
  }

  /* ---------- Peek (DESIGN.md §7.9, §8.5) ---------- */

  /** Peek's page, while one is open, or waits for the overlay to open it: page actions, find and fill act on it then too. */
  get peekContents() {
    return pageOf(this.peek ? this.peekView : (this.pendingPeek?.view ?? null)) ?? null;
  }

  /**
   * Peek's page is in its card on screen: open, or waiting again while the overlay reloads (its page stays put). A
   * Peek waiting for a new window's overlay isn't on screen yet: layout and screenshots then have no page in front.
   */
  private get peekOnScreen(): boolean {
    return this.peekView !== null && (this.peek !== null || this.pendingPeek?.view === this.peekView);
  }

  /** Which opening of the overlay is Peek's, so a close for it (overlay:close) closes the Peek. */
  get peekOverlaySeq(): number | null {
    return this.peek ? this.peekSeq : null;
  }

  /**
   * Open Peek over the frame: the overlay draws the scrim and the card's
   * header, growing from the click; the page goes into the card once the
   * card has landed (`delayMs`), so it never pops in ahead of it. Before
   * the overlay listens (a brand-new window), it waits for it, as the
   * command bar's opening does, and replaces one waiting there.
   */
  openPeek(view: WebContentsView, info: PeekInfo, delayMs: number): void {
    this.change(() => {
      if (this.window.isDestroyed()) return;
      if (!this.overlayReady) {
        this.pendingPeek = { view, info, delayMs };
        this.pendingOpen = null;
        return;
      }
      this.pendingPeek = null;
      this.closeFloating();
      this.hidePreview();
      this.peek = info;
      this.peekView = view;
      // Opening again after the overlay reloaded, its page is in its card already.
      if (this.peekIn !== view) this.peekIn = null;
      view.setBorderRadius(radius.lg);
      this.showOverlay(true);
      this.watchPage(view);
      // Esc and ⌘↵ work from the first frame (the command bar's view); the page takes it once it's in the card, unless
      // you've gone elsewhere since.
      this.sendKeys(pageOf(view), pageOf(this.overlay));
      this.peekSeq = ++this.overlaySeq;
      send(this.overlay.webContents, 'overlay:open', { mode: 'peek', anchor: null, url: info.url, seq: this.peekSeq, peek: this.peekState(), requestedAt: epochNow() });
      clearTimeout(this.peekTimer);
      this.peekTimer = setTimeout(() => {
        if (this.peekView !== view || this.window.isDestroyed()) return;
        this.change(() => {
          const there = this.placeNow() === 'overlay';
          this.peekIn = view;
          this.layout();
          if (there) this.sendKeys(pageOf(view));
        });
      }, delayMs);
      this.layout();
    });
  }

  /** The page moved on (address, title): Peek's header follows. */
  updatePeek(info: Partial<PeekInfo>): void {
    if (this.pendingPeek) this.pendingPeek.info = { ...this.pendingPeek.info, ...info };
    if (!this.peek) return;
    this.peek = { ...this.peek, ...info };
    send(this.overlay.webContents, 'peek:state', this.peekState());
  }

  /**
   * Peek's card moved or resized (DESIGN.md §8.5): the overlay draws the card where the pointer has it, and sends
   * its box here, at most once a frame. Only Peek's page and the popover hanging from it move: nothing else is laid
   * out, so the tab underneath never is. The window remembers the box for its next Peek; null puts it back home.
   * While Open as tab grows the page, a late box (a glide home, a drag) is ignored: the page grows from where it was.
   */
  movePeek(card: Rect | null): Rect | null {
    if (!this.peekOnScreen || this.peekGrowing || this.window.isDestroyed()) return null;
    this.peekBox = card && clampPeekCard(card, this.peekArea());
    this.placePeek();
    this.arrangeCards();
    return this.peekCard();
  }

  /** Peek's page in its card, and the popover (find) at the card's corner below the header. */
  private placePeek(): void {
    const page = this.peekPageRect();
    const { width: pw, height: ph } = this.popoverSize;
    this.hangPopover(keptInside({ x: Math.max(page.x, page.x + page.width - pw), y: page.y, width: pw, height: ph }, this.contentSize()));
    // Growing into the frame, the page is the glide's to place.
    if (this.peekView && !this.peekGrowing && this.peekIn === this.peekView) place(this.peekView, toWindowRect(page));
  }

  /** Take Peek's page out of the window (it closes, or becomes a tab) and put the overlay away. */
  closePeek(): WebContentsView | null {
    return this.change(() => {
      const view = this.peekView;
      // What a card owned over Peek (its find) goes with it; a box you're typing in keeps the keyboard, as does anywhere
      // else you are as Peek closes by itself (the sidebar).
      const here = this.placeNow();
      const inBox = here === 'box';
      const stay = inBox || here === 'shell' || here === 'popup' || here === 'other';
      if (view && !inBox) this.forgetCards();
      this.forget((c) => c === pageOf(view) || c === pageOf(this.overlay));
      this.pendingPeek = null;
      this.peekGrowing = false;
      clearTimeout(this.peekTimer);
      if (this.peek) send(this.overlay.webContents, 'overlay:dismiss', { seq: this.peekSeq });
      this.peek = null;
      this.peekView = null;
      this.peekIn = null;
      if (this.window.isDestroyed()) return view;
      if (this.overlayVisible) this.showOverlay(false);
      this.layout();
      const to = pageOf(this.tabView) ?? pageOf(this.shell);
      if (stay) this.chooseNext(to);
      else this.sendKeys(to);
      return view;
    });
  }

  /**
   * "Open in Today": Peek's page grows from its card to the whole frame
   * (`smooth`; as a tab of its own it replaces a split), then `done` makes it
   * the tab. With motion off it's immediate.
   */
  growPeekToFrame(animate: boolean, done: () => void): void {
    const view = this.peekView;
    if (!view || !this.peek || this.window.isDestroyed()) return done();
    clearTimeout(this.peekTimer);
    this.peekGrowing = true;
    this.peekIn = view;
    this.placeCards();
    // The overlay's card stops too: a glide home or a drag no longer moves its header as the page grows (#80).
    send(this.overlay.webContents, 'peek:state', this.peekState());
    const from = this.peekPageRect();
    const to = this.frameRect();
    if (!animate) return done();
    const start = performance.now();
    const timer = setInterval(() => {
      // The window gone: the growth just stops; `Peeks.forget` lets its page go.
      if (this.window.isDestroyed()) return clearInterval(timer);
      // The page closed mid-growth (Chord closing its session's floating pages as a proxy fails: `closeFloatingIn`):
      // the growth still ends, so Peek closes and its scrim with it (#455).
      if (!pageOf(view)) {
        clearInterval(timer);
        return done();
      }
      const elapsed = performance.now() - start;
      const k = FRAME_SPRING.at(elapsed);
      view.setBounds(
        toWindowRect({
          x: from.x + (to.x - from.x) * k,
          y: from.y + (to.y - from.y) * k,
          width: from.width + (to.width - from.width) * k,
          height: from.height + (to.height - from.height) * k,
        }),
      );
      if (elapsed >= FRAME_SPRING.durationMs) {
        clearInterval(timer);
        done();
      }
    }, FRAME_TICK_MS);
  }

  private peekState(): PeekState {
    return { ...this.peek!, card: this.peekCard(), home: this.peekHome(), area: this.peekArea(), ...(this.peekGrowing ? { growing: true } : {}) };
  }

  /** The window's content area in UI units. */
  private contentSize(): { width: number; height: number } {
    const { width, height } = this.window.getContentBounds();
    const s = uiScale();
    return { width: width / s, height: height / s };
  }

  /** The content frame, in UI units from the window's corner (left of the assistant's panel when it's open). */
  private frameRect(): Rect {
    const { width: windowWidth, height } = this.contentSize();
    const width = this.assistantWidth > 0 ? Math.max(0, windowWidth - this.assistantWidth - space[2]) : windowWidth;
    const x = Math.round(this.origin.left);
    const y = Math.round(this.origin.top);
    return { x, y, width: Math.max(0, width - x - size.frameInset), height: Math.max(0, height - y - size.frameInset) };
  }

  /**
   * Each pane's rect in the frame: a split's, or the frame for one tab. The shell draws them with the same math. An
   * agent's tab with its bar (S18) gives the bar the top of the frame.
   */
  private paneRectsIn(frame: Rect): Rect[] {
    // Each page in its own place in the split, by its slot (a pane with no page keeps its place empty: #609 r1, B2).
    if (this.paneLayout && this.slotCount > 1) {
      const all = paneRects(frame, this.paneLayout.direction, this.paneLayout.sizes);
      return this.panes.map((_, i) => all[this.paneSlots[i] ?? i] ?? frame);
    }
    if (this.agentBar) return [{ x: frame.x, y: frame.y + AGENT_BAR_HEIGHT, width: frame.width, height: Math.max(0, frame.height - AGENT_BAR_HEIGHT) }];
    return [frame];
  }

  /** The popover holds an agent's connect card (S18): centered at the page's top, not at its corner. */
  setPopoverCentered(on: boolean): void {
    if (this.popoverCentered === on || this.window.isDestroyed()) return;
    this.popoverCentered = on;
    this.layout();
  }

  /** The tab on screen is an agent's with its bar showing (S18): the page moves down under it, or back. */
  setAgentBar(on: boolean): void {
    if (this.agentBar === on || this.window.isDestroyed()) return;
    this.agentBar = on;
    this.snapshots.finish();
    this.layout();
  }

  /**
   * Peek's card: where it was left in this window, kept inside the page area as it is now (the window or the sidebar
   * may have changed since), or at home. Peek's page, the popover, screenshots and Open in Today all go by it.
   */
  private peekCard(): Rect {
    return this.peekBox ? clampPeekCard(this.peekBox, this.peekArea()) : this.peekHome();
  }

  /** Peek's card at home: it floats over the focused pane's page, centered. */
  private peekHome(): Rect {
    const whole = this.frameRect();
    const area = this.peekArea();
    const frame = this.pageRectsIn(whole)[this.focusedPane] ?? whole;
    const width = Math.round(Math.min(frame.width * PEEK_SHARE, PEEK_MAX.width));
    const height = Math.round(Math.min(frame.height * PEEK_SHARE, PEEK_MAX.height));
    const y = Math.round(frame.y + (frame.height - height) / 2);
    // A page area too narrow for a card: it takes the window's width (peekArea).
    if (area.width > whole.width) return clampPeekCard({ x: area.x, y, width: area.width, height }, area);
    return { x: Math.round(frame.x + (frame.width - width) / 2), y, width, height };
  }

  /** Where Peek's card may be (core's peekArea). */
  private peekArea(): Rect {
    return peekArea(this.frameRect(), this.contentSize().width, size.frameInset);
  }

  /** Peek's page: the card below its 40 px header. */
  private peekPageRect(): Rect {
    const card = this.peekCard();
    return { x: card.x, y: card.y + size.header, width: card.width, height: Math.max(0, card.height - size.header) };
  }

  /**
   * The page a screenshot takes (DESIGN.md §7.12), and where it is in UI
   * units: Peek's page while it's open, else the focused pane (the whole
   * window in fullscreen). None while the frame shows an explanation instead
   * of the page (an error, a crash) or there's no page.
   */
  captureTarget(): { contents: WebContents; rect: Rect } | null {
    if (this.window.isDestroyed()) return null;
    if (this.peekOnScreen) {
      const peek = pageOf(this.peekView);
      return peek ? { contents: peek, rect: this.peekPageRect() } : null;
    }
    // A Peek about to open is what's in front (page actions act on it): not the pinned tab under it.
    if (this.pendingPeek) return null;
    const view = this.tabView;
    const contents = pageOf(view);
    if (!view || !contents || this.hiddenPanes.has(view)) return null;
    if (this.pageFullScreen) return { contents, rect: { x: 0, y: 0, ...this.contentSize() } };
    const frame = this.frameRect();
    return { contents, rect: this.pageRectsIn(frame)[this.focusedPane] ?? frame };
  }

  /** Every page shown in the frame: a split's panes, or the one tab (a page that's gone, not at all). */
  get paneContents(): WebContents[] {
    return this.panes.flatMap((v) => pageOf(v) ?? []);
  }

  /**
   * A page entered or left HTML fullscreen. Electron makes the window
   * fullscreen itself; Chord lifts the page above its own views and lets it
   * fill the window, square-cornered, then puts the frame back.
   */
  get inPageFullScreen(): boolean {
    return this.pageFullScreen;
  }

  setPageFullScreen(on: boolean): void {
    this.change(() => {
      if (this.pageFullScreen === on || this.window.isDestroyed() || !this.tabView) return;
      this.snapshots.finish();
      if (!on) return this.leavePageFullScreen();
      this.pageFullScreen = true;
      this.closeFloating();
      this.hidePreview();
      this.closeOverlay();
      this.tabView.setBorderRadius(0);
      this.layout();
    });
  }

  /**
   * macOS: as the window animates out of fullscreen, Electron (45) tells the
   * page it's still fullscreen ("pending" while the transition runs) and
   * doesn't tell it again when the animation ends, so the page's element
   * stays fullscreen inside Chord's frame. Resizing the page's view makes
   * Chromium tell the page afresh, now that the transition is over.
   */
  private refreshPageFullScreen(): void {
    const view = this.tabView;
    if (!view || this.pageFullScreen || this.window.isDestroyed()) return;
    const bounds = view.getBounds();
    view.setBounds({ ...bounds, height: bounds.height + 1 });
    view.setBounds(bounds);
  }

  private leavePageFullScreen(): void {
    this.pageFullScreen = false;
    const view = this.tabView;
    if (view && !this.window.isDestroyed()) view.setBorderRadius(frameRadius[platform]);
    this.layout();
  }

  /** Hide these pages so the frame behind them can explain an error or a crash. */
  setHiddenPanes(hidden: ReadonlySet<WebContents>): void {
    this.change(() => {
      const next = new Set(this.panes.filter((v) => hidden.has(v.webContents)));
      // A page failed or crashed while its picture moved: the frame explains it now.
      if (next.size !== this.hiddenPanes.size || [...next].some((v) => !this.hiddenPanes.has(v))) this.snapshots.finish();
      this.hiddenPanes = next;
      for (const view of this.panes) view.setVisible(!this.hiddenPanes.has(view));
      this.placeCards();
    });
  }

  /** Why this window's last frame change that wanted pictures happened at once (FrameSnapshots.lastFallback). */
  get snapshotFallback(): FrameSnapshots['lastFallback'] {
    return this.snapshots.lastFallback;
  }

  /** The shell is listening for the snapshot's events: give it a port of its own (a fresh one each time it asks). */
  connectSnapshots(): void {
    const shell = pageOf(this.shell);
    if (!shell) return;
    this.snapshotPort?.close();
    const { port1, port2 } = new MessageChannelMain();
    this.snapshotPort = port1;
    shell.postMessage('frame:port', null, [port2]);
  }

  /** The menu's page, once its view is made: it gets the popover's state, and its size comes back on `popover:size`. */
  get menuPage(): WebContents | undefined {
    return pageOf(this.menuView);
  }

  /**
   * The menu's view, made the first time it's wanted (a sign-in field took focus in this window), loading while the
   * vault answers; afterwards it's only shown and hidden.
   */
  ensureMenuView(): WebContents | undefined {
    if (this.window.isDestroyed()) return undefined;
    if (!this.menuView) {
      this.menuView = createUiView(this.uiSession, 'popover', 'menu');
      this.menuView.setVisible(false);
      this.placeCards();
      const contents = this.menuView.webContents;
      // Never given the keyboard (your keys stay in the field): only a click in it owns it (#200).
      this.watchFloating(
        contents,
        () => {
          clearTimeout(this.floatingTimer);
          this.choose(contents);
        },
        () => this.menuCover(),
      );
      contents.once('destroyed', () => {
        this.menuView = null;
        this.menuSize = { width: 0, height: 0 };
      });
      this.onMenuView?.(contents);
    }
    return pageOf(this.menuView);
  }

  /** The menu under a field opened, moved with its field, or closed (null). */
  setMenuAnchor(anchor: PopoverAnchor | null): void {
    const a = this.menuAnchor;
    const same =
      a === anchor ||
      (!!a && !!anchor && a.contents === anchor.contents && a.zoom === anchor.zoom && a.rect.x === anchor.rect.x && a.rect.y === anchor.rect.y && a.rect.width === anchor.rect.width && a.rect.height === anchor.rect.height);
    this.menuAnchor = anchor;
    if (anchor) this.ensureMenuView();
    if (!same) this.layout();
  }

  /** The menu's view reports its size; 0 × 0 hides it. */
  setMenuSize(width: number, height: number): void {
    this.menuSize = { width: Math.ceil(width), height: Math.ceil(height) };
    this.layout();
  }

  /**
   * The menu's view under its field, in window pixels: its card's left edge on the field's, just below it, or
   * above it when there's no room below; never past the page's own edges, so never over the sidebar
   * (ARCHITECTURE.md §5). Null when the field isn't on screen. The view's padding (the card's shadow) is
   * `space[3]`, as Popover.module.css has it.
   */
  private menuPlacement(anchor: PopoverAnchor): Rect | null {
    const view = this.panes.find((v) => pageOf(v) === anchor.contents);
    if (!view?.getVisible()) return null;
    const page = view.getBounds();
    const s = uiScale();
    const pad = space[3] * s;
    const gap = space[1] * s;
    const width = this.menuSize.width * s;
    const height = this.menuSize.height * s;
    const card = height - 2 * pad;
    const left = page.x + anchor.rect.x * anchor.zoom;
    const top = page.y + anchor.rect.y * anchor.zoom;
    const bottom = top + anchor.rect.height * anchor.zoom;
    if (bottom <= page.y || top >= page.y + page.height) return null;
    const below = bottom + gap + card <= page.y + page.height || top - gap - card < page.y;
    const y = below ? bottom + gap - pad : top - gap - card - pad;
    const x = Math.max(page.x, Math.min(left - pad, page.x + page.width - width));
    return { x, y, width, height };
  }

  /** The popover reports its cards' size; 0 × 0 hides it. */
  setPopoverSize(width: number, height: number): void {
    this.popoverSize = { width: Math.ceil(width), height: Math.ceil(height) };
    this.layout();
  }

  private hangPopover(rect: { x: number; y: number; width: number; height: number }): void {
    place(this.popover, toWindowRect(rect));
    // By the corner it hangs from, or its middle: it grows from there with its cards, which settle by themselves.
    const at = this.popoverCentered ? rect.x + Math.round(rect.width / 2) : rect.x + rect.width;
    const is = `${at} ${rect.y} ${this.pageFullScreen} ${this.snapshots.active}`;
    if (is === this.popoverWas) return;
    this.popoverWas = is;
    if (rect.width === 0 || rect.height === 0) return;
    this.popoverMoves++;
    this.onPopoverMoved?.();
  }

  /** The popover shows while it has cards, except while a frame snapshot moves (it hangs from a page that's out of sight). */
  private showPopover(): void {
    const visible = this.popoverSize.width > 0 && this.popoverSize.height > 0 && !this.snapshots.active;
    if (this.popover.getVisible() !== visible) {
      this.popover.setVisible(visible);
      this.noteFloatingFocus(visible ? 'shown' : 'hidden', { owner: this.cardsOwner });
      const popover = pageOf(this.popover);
      if (visible && this.findComing && popover) this.named.push(popover);
      if (visible) this.findComing = false;
    }
    this.noteCovered();
  }

  /* ---------- The keyboard (window-keys.ts) ---------- */

  private floatingTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * Whose the keyboard in the popover is, as `chosen` has it. On macOS AppKit makes a view of the window its first
   * responder when it's shown while nothing else in the window has the focus, or as the window comes back to the front
   * (#200: the menu, as a sign-in's page navigated; #201: the popover, coming back to Chord), and your keys would go
   * there, not to your page. There, a floating view keeps the keyboard only while it's among your places: the cards
   * (`ask`: a card that asks, until it's answered or you press into them; `you`: given by you, until the keyboard leaves
   * them), the menu only after a click in it.
   */
  private get cardsOwner(): 'ask' | 'you' | null {
    const cards = pageOf(this.popover);
    return cards && this.chosen.includes(cards) ? (this.boxAsks ? 'ask' : 'you') : null;
  }

  /**
   * Watch a floating view's focus (once per contents): a click in it owns it; focus it didn't ask for is checked; and
   * the keyboard leaving it, while this window is in front and it's still shown, ends what it owned.
   */
  private watchFloating(contents: WebContents | undefined, own: () => void, cover: () => Cover): void {
    if (!contents) return;
    contents.on('before-mouse-event', (event, mouse) => {
      // Under a page's card, even in part, it takes no click (#797): what a button of it asks may be what's covered.
      if (cover()) event.preventDefault();
      else if (mouse.type === 'mouseDown') own();
    });
    // Nor a key where the card is on your page: Esc leaves, and Chord's shortcuts go on.
    contents.on('before-input-event', (event, input) => {
      if (cover() === 'yours' && input.key !== 'Escape' && !isShortcut(input)) event.preventDefault();
    });
    contents.on('focus', () => {
      this.noteFloatingFocus('focus', { menu: contents === pageOf(this.menuView) });
      this.checkFloatingFocus();
    });
    contents.on('blur', () => {
      if (!this.settling && this.changing === 0) setTimeout(() => this.keysLeftFloating(), 0);
    });
  }

  /**
   * You took the keyboard elsewhere in this window (a floating view's blur; the shell's, the command bar's or a page's
   * focus): a shown floating view without it owns nothing any more. Not when the window went behind (coming back gives it
   * back), nor a view hidden for a moment (a frame snapshot moving).
   */
  keysLeftFloating(): void {
    if (this.window.isDestroyed() || BaseWindow.getFocusedWindow?.() !== this.window) return;
    // Gone to nothing of yours here (an agent's tab out of sight took it): they're still theirs, and it comes back.
    if (this.placeOf(this.focusedNow()) === null) return;
    const cards = pageOf(this.popover);
    const menu = pageOf(this.menuView);
    if (cards && this.popover.getVisible() && !cards.isFocused()) this.forget((c) => c === cards);
    if (menu && this.menuView?.getVisible() && !menu.isFocused()) this.forget((c) => c === menu);
  }

  /**
   * macOS: a floating view was given the focus. On the next turn, so a click's mouse-down, which comes in the same native
   * event, owns it first.
   */
  private checkFloatingFocus(): void {
    if (platform !== 'darwin') return;
    clearTimeout(this.floatingTimer);
    this.floatingTimer = setTimeout(() => this.settleKeys(), 0);
  }

  /** The cards and the menu own nothing, and nothing waits to go there. */
  private forgetCards(): void {
    clearTimeout(this.floatingTimer);
    this.forget((c) => c === pageOf(this.popover) || c === pageOf(this.menuView));
  }

  /** You put the keyboard here (the first of them the likeliest). */
  private choose(...puts: (WebContents | null | undefined)[]): void {
    this.findComing = false;
    const added = puts.filter((c): c is WebContents => Boolean(c));
    this.forget((c) => c.isDestroyed() || added.includes(c));
    this.chosen.unshift(...added);
  }

  /** A command: there, if it can be had as the change ends; either way where you last put it. */
  private sendKeys(...to: (WebContents | null | undefined)[]): void {
    this.choose(...to);
    this.named = this.chosen.slice(0, to.filter(Boolean).length);
  }

  /** Where you'll be once what has the keyboard goes: just under your latest choice. */
  private chooseNext(contents: WebContents | undefined): void {
    if (!contents) return;
    this.forget((c) => c === contents);
    this.chosen.splice(1, 0, contents);
  }

  private forget(gone: (choice: WebContents) => boolean): void {
    for (let i = this.chosen.length - 1; i >= 0; i--) if (gone(this.chosen[i]!)) this.chosen.splice(i, 1);
  }

  /** Something that changes what's shown: the keyboard is settled once it's done, never halfway. */
  private change<T>(go: () => T): T {
    if (this.changing++ === 0) this.heldBefore = BaseWindow.getFocusedWindow?.() === this.window ? this.focusedNow() : null;
    try {
      return go();
    } finally {
      if (--this.changing === 0) {
        this.settleKeys();
        this.lookAtCards();
      }
    }
  }

  /**
   * The keyboard, where it belongs: the one place this window gives a view the focus (#797), after every change of what's
   * shown. It moves it in three cases only: what has it can't keep it; something that asks comes into sight; the change
   * is a command that names a place it can have now. Nothing is on its way anywhere (but find, to a bar not yet on
   * screen). Never in a window that isn't in front: focusing a page brings its window forward.
   */
  settleKeys(): void {
    if (this.changing > 0) return;
    const there = !this.window.isDestroyed() && BaseWindow.getFocusedWindow?.() === this.window ? this.there() : null;
    // What the change said is for this settle alone, read before the focus moves: a page taking it can change what's
    // shown there and then (a pane you focus becomes the one you're on), and that change settles inside this one.
    const { named, heldBefore } = this;
    this.named = [];
    this.heldBefore = null;
    this.slidIn = false;
    if (!there) return;
    const focused = this.focusedNow();
    // The change took the keyboard from who had it (a view moved or hidden: nobody has it then, or on macOS whoever the
    // OS passed it to): that counts for nothing, and who had it keeps it, if it still can.
    const taken = Boolean(heldBefore && heldBefore !== focused);
    const held = taken ? heldBefore : focused;
    const was = this.placeOf(held);
    const now = was && (!taken || stays(was, there)) ? was : null;
    const put = (choice: WebContents): Put<WebContents>[] => {
      const place = this.placeOf(choice);
      return place && (place !== 'other' || this.mayBeSent(choice)) ? [{ place, choice }] : [];
    };
    const popover = pageOf(this.popover);
    const seen = this.boxAsks && (usable('box', there) || usable('find', there));
    // What asks comes first, as it comes into sight; then where a command sends it.
    const wanted = [...(seen && !this.boxSeen && popover ? [popover] : []), ...named].flatMap(put);
    // (Out of sight for a frame's glide isn't gone: it doesn't come into sight again after.)
    if (!this.snapshots.active) this.boxSeen = seen;
    // A frame snapshot moving: what's out of sight for a moment gets it back.
    if (this.snapshots.active && wanted.length === 0 && (!now || focused === popover)) return;
    const to = keysTo(now, wanted, this.chosen.flatMap(put), there);
    const target = to ? this.viewFor(to) : taken && now ? held : null;
    if (!target) return;
    if (target === focused) return;
    if (focused && this.isFloating(focused)) this.noteFloatingFocus('leaves', { to: to?.place });
    const outer = this.settling;
    this.settling = true;
    try {
      target.focus();
    } finally {
      this.settling = outer;
    }
  }

  private viewFor(to: To<WebContents>): WebContents | null {
    if (to.from && to.from.place === to.place) return to.from.choice;
    switch (to.place) {
      case 'page':
        return this.pageOnScreen();
      case 'card':
        return pageOf(this.cardOnPage()) ?? null;
      case 'box':
      case 'find':
        return pageOf(this.popover) ?? null;
      case 'popup':
        return pageOf(this.floating?.view) ?? null;
      case 'overlay':
        return pageOf(this.overlay) ?? null;
      case 'shell':
        return pageOf(this.shell) ?? null;
      case 'menu':
      case 'other':
        return null;
    }
  }

  private focusedNow(): WebContents | null {
    return this.window.isDestroyed() ? null : (webContents?.getFocusedWebContents?.() ?? null);
  }

  private isFloating(contents: WebContents): boolean {
    return contents === pageOf(this.popover) || contents === pageOf(this.menuView);
  }

  /** The page you're on: Peek's, or the focused tab's. */
  private pageOnScreen(): WebContents | null {
    return (this.peekOnScreen ? this.peekContents : this.activeTabContents) ?? null;
  }

  /** Where in this window these contents are, for its keyboard (window-keys.ts); null: nowhere in it, or out of sight. */
  private placeOf(contents: WebContents | null): Place | null {
    if (!contents || contents.isDestroyed()) return null;
    if (contents === pageOf(this.popover)) return this.popoverOver ? 'box' : 'find';
    if (contents === pageOf(this.menuView)) return 'menu';
    if (contents === pageOf(this.floating?.view)) return this.popupKeeps() ? 'popup' : null;
    if (contents === pageOf(this.overlay)) return 'overlay';
    if (contents === pageOf(this.shell)) return 'shell';
    if (contents === this.pageOnScreen()) return 'page';
    if (contents === pageOf(this.cardOnPage())) return 'card';
    return this.shownHere(contents) || this.cardsOn.some((card) => pageOf(card) === contents) ? 'other' : null;
  }

  /** Whether another pane, its card or developer tools can be given the keyboard: nothing over it, and not asking. */
  private mayBeSent(contents: WebContents): boolean {
    const card = this.cardsOn.find((c) => pageOf(c) === contents);
    return card ? !this.covered(card) : !this.peekOnScreen && !this.cardOver?.(contents);
  }

  private placeNow(): Place | null {
    return this.placeOf(this.focusedNow());
  }

  /** Whether an extension's popup is on the window. One still loading waits off it (popup.ts): nothing you could type in. */
  private popupOnScreen(): boolean {
    return Boolean(this.floating && this.floating.view.getBounds().x + this.floating.view.getBounds().width > 0);
  }

  /** Whether the popup may hold the keyboard: loading off the window too, but for a box that asks in sight. */
  private popupKeeps(): boolean {
    return Boolean(this.floating) && (this.popupOnScreen() || !(this.popoverOver && this.popover.getVisible()));
  }

  private there(): There {
    const page = this.pageOnScreen();
    const asking = Boolean(page && this.cardOnPage());
    const mac = platform === 'darwin';
    return {
      page: Boolean(page && (this.peekOnScreen ? this.peekIn === this.peekView : this.tabView?.getVisible())),
      asking,
      cardCovered: asking && this.cardWaits(page!),
      popover: this.popover.getVisible(),
      popoverKeeps: !mac || this.cardsOwner !== null,
      box: this.popoverOver,
      popoverCovered: this.popoverCover() === 'yours',
      barOrFull: (this.overlayVisible && !this.peekOnScreen) || this.pageFullScreen,
      full: this.pageFullScreen && !this.peekOnScreen,
      overlay: this.overlayVisible,
      shell: !this.slidIn,
      menu: mac ? this.chosen.some((c) => c === pageOf(this.menuView)) : Boolean(this.menuView?.getVisible()),
      // One still loading waits off the window (popup.ts): nothing you could be typing in.
      popup: this.popupOnScreen(),
      popupKeeps: this.popupKeeps(),
    };
  }

  /** Where the control layer gives the focus back to after an action: the command bar, Peek, the page you see, the shell. */
  private focusHome(): WebContents | null {
    const overlay = this.overlayVisible ? pageOf(this.overlay) : undefined;
    const page = this.tabView?.getVisible() ? pageOf(this.tabView) : undefined;
    const home = overlay ?? (this.peekOnScreen ? this.peekContents : undefined) ?? page ?? pageOf(this.shell) ?? null;
    return home && !home.isDestroyed() ? home : null;
  }

  /**
   * A page of this window's that you see: the shell, a pane on screen, the command bar while it's open, Peek while it's
   * on screen, a pane's docked DevTools. Never a floating view, a page parked or hidden here, or another window's.
   */
  private shownHere(contents: WebContents): boolean {
    return shownIn(contents, this.shownParts());
  }

  /** This window's pages as `shownIn` reads them (window-shown.ts). */
  private shownParts(): ShownParts<WebContents> {
    const popover = pageOf(this.popover) ?? null;
    return {
      shell: pageOf(this.shell) ?? null,
      panes: this.panes.map((v) => ({ page: pageOf(v) ?? null, visible: v.getVisible(), hidden: this.hiddenPanes.has(v) })),
      parked: this.parked.map((v) => pageOf(v)).filter((p): p is WebContents => Boolean(p)),
      overlay: pageOf(this.overlay) ?? null,
      overlayOpen: this.overlayVisible,
      peek: this.peekOnScreen ? (this.peekContents ?? null) : null,
      docked: this.devtools.map((tools, i) => (tools && this.dockedDevtools(i) ? (pageOf(tools.view) ?? null) : null)),
      floating: [popover, pageOf(this.menuView) ?? null],
      yours: cardsYours(popover, this.popover.getVisible(), this.cardsOwner),
    };
  }

  /**
   * What happened to the floating views' focus lately, for a test that finds one focused (#200): shown, hidden, asked
   * for, focused, left; each with its time (ms) and whether the cards had the keyboard. Nothing typed. Only in an
   * unpackaged build with the test hooks on.
   */
  private readonly floatingLog: Record<string, unknown>[] = [];
  private noteFloatingFocus(kind: string, detail: Record<string, unknown> = {}): void {
    if (process.env['CHORD_E2E_HOOKS'] !== '1' || app.isPackaged) return;
    this.floatingLog.push({ kind, at: Date.now() % 100_000, cards: pageOf(this.popover)?.isFocused() ?? null, menu: pageOf(this.menuView)?.isFocused() ?? null, ...detail });
    if (this.floatingLog.length > 20) this.floatingLog.shift();
  }
  cardFocusForTests() {
    return this.floatingLog.slice();
  }

  /**
   * Give the popover the keyboard, now or as soon as it's shown: `you` asked (find), or a card that asks (`ask`: the
   * sign-in box, passkey, the passwords unlock), which waits while the command bar or a page's full screen covers it.
   */
  focusPopover(by: 'ask' | 'you' = 'you'): void {
    this.noteFloatingFocus('asked', { by, visible: this.popover.getVisible() });
    this.change(() => {
      clearTimeout(this.floatingTimer);
      if (by === 'ask') {
        this.boxAsks = true;
        this.boxSeen = false;
      }
      this.sendKeys(pageOf(this.popover));
      this.findComing = by === 'you' && !this.popover.getVisible();
    });
  }

  /**
   * Browser's word on the cards (not their size, which the popover reports late): with none, nothing is owned or
   * waiting, so an old card's late 0 × 0 never takes a new card's keyboard away.
   */
  setCards(any: boolean): void {
    if (any) return;
    this.change(() => {
      this.boxAsks = false;
      this.forget((c) => c === pageOf(this.popover));
    });
  }

  /**
   * The cards that asked for the keyboard are answered (Browser: none asks any more): what they owned ends, and the
   * keyboard goes back unless something else owns it. Also when Browser has already said no card is left (setCards).
   */
  popoverDoneAsking(): void {
    this.change(() => {
      if (this.cardsOwner === 'ask') this.forget((c) => c === pageOf(this.popover));
      this.boxAsks = false;
    });
  }

  /**
   * Show the hover preview beside the sidebar, its top level with the hovered
   * row (DESIGN.md §7.6). It appears once its page reports a size; while one
   * is up, the next glides to its row (`animate`) instead of jumping.
   */
  anchorPreview(anchor: { top: number; bottom: number }, animate: boolean): void {
    this.previewGlide = animate && this.preview.getVisible();
    this.previewAnchor = anchor;
    this.placePreview();
  }

  /** The preview page reports its card's size; 0 × 0 hides it. */
  setPreviewSize(width: number, height: number): void {
    this.previewSize = { width: Math.ceil(width), height: Math.ceil(height) };
    this.placePreview();
  }

  hidePreview(): void {
    this.previewAnchor = null;
    clearInterval(this.previewAnimation);
    this.previewAnimation = undefined;
    if (!this.window.isDestroyed()) this.showPreview(false);
  }

  /** Shown while it's wanted, but for a box over a page's card: it would lie on both. */
  private showPreview(wanted = this.previewWanted): void {
    this.previewWanted = wanted;
    const visible = wanted && !(this.popoverOver && this.cardsOn.length > 0);
    if (this.preview.getVisible() === visible) return;
    this.preview.setVisible(visible);
    this.placementChanged();
    this.lookAtCards();
  }

  /**
   * Where the preview goes: level with the row, kept inside the window. The
   * view starts at the sidebar's edge, never over it: a view takes the pointer
   * even where it's transparent, and the rows' buttons and the resize handle
   * are there.
   */
  private placePreview(): void {
    if (this.window.isDestroyed()) return;
    const { width: w, height: h } = this.previewSize;
    if (!this.previewAnchor || w === 0 || h === 0) return this.showPreview(false);
    const content = this.contentSize();
    const y = Math.max(0, Math.min(this.previewAnchor.top - PREVIEW_PAD, content.height - h));
    const to = toWindowRect({ x: this.origin.left, y, width: w, height: h });
    const from = this.preview.getBounds();
    clearInterval(this.previewAnimation);
    this.previewAnimation = undefined;
    if (!this.previewGlide || !this.preview.getVisible() || from.y === to.y) {
      this.preview.setBounds(to);
      return this.showPreview(true);
    }
    const start = performance.now();
    const step = () => {
      if (this.window.isDestroyed()) return clearInterval(this.previewAnimation);
      const elapsed = performance.now() - start;
      const k = PREVIEW_SPRING.at(elapsed);
      this.preview.setBounds({ ...to, y: Math.round(from.y + (to.y - from.y) * k) });
      if (elapsed >= PREVIEW_SPRING.durationMs) {
        clearInterval(this.previewAnimation);
        this.previewAnimation = undefined;
      }
    };
    this.previewAnimation = setInterval(step, FRAME_TICK_MS);
    step();
  }

  /**
   * The command bar's view shown or hidden, and the shell told: on Windows and Linux the window's drag regions are
   * the shell's whatever covers them, so a click on the bar's backdrop over the top strip would drag the window
   * instead of closing the bar. The shell turns them off while it's open.
   */
  private showOverlay(visible: boolean): void {
    this.overlayVisible = visible;
    this.overlay.setVisible(visible);
    if (this.shellLoaded) send(this.shell.webContents, 'overlay:shown', visible);
  }

  setAnchor(rect: Rect | null): void {
    this.anchor = rect;
  }

  /**
   * `anchor` places the downloads panel by its button, or the address bar on the
   * address that was clicked; ⌘L uses the address the shell reported. `from`: where the keyboard was, so dismissing it (Esc, a
   * click outside) gives the focus back there (DESIGN.md §10). `requestedAt` is
   * when the opening was asked for: the command bar's open budget counts from it.
   */
  openOverlay(mode: OverlayOpenEvent['mode'], url: string, anchor: Rect | null = null, from: 'shell' | 'page' = 'page', requestedAt = epochNow(), capture?: OverlayOpenEvent['capture']): void {
    this.change(() => {
      const here = this.placeNow();
      this.closeFloating();
      this.hidePreview();
      if (!this.overlayReady) {
        // A brand-new window: the command bar opens as soon as it's listening.
        this.pendingOpen = { mode, url, anchor, from, requestedAt, ...(capture ? { capture } : {}) };
        return;
      }
      this.overlayList = mode === 'extensions' || mode === 'downloads';
      const inCards = here === 'box' || here === 'find';
      if (!this.overlayVisible && !inCards) {
        // Over a page's card, it's the card you come back to, however you opened it.
        if (this.cardOnPage()) this.choose(this.pageOnScreen());
        else if (from === 'shell') this.choose(pageOf(this.shell));
      }
      this.showOverlay(true);
      // What you open goes over a page's card.
      this.placeCards();
      // A find that waited waits no more; one you're in, and a box that asks, you come back to.
      clearTimeout(this.floatingTimer);
      this.forget((c) => c === pageOf(this.menuView) || (!inCards && !this.boxAsks && c === pageOf(this.popover)));
      this.sendKeys(pageOf(this.overlay));
      send(this.overlay.webContents, 'overlay:open', { mode, anchor: mode === 'edit' ? (anchor ?? this.anchor) : anchor, url, seq: ++this.overlaySeq, requestedAt, ...(capture ? { capture } : {}) });
      this.placementChanged();
    });
  }

  /**
   * The command bar has started and listens for openings (it says so after every load). True when a Peek that
   * waited for it opens now: the popover should follow (Browser), as it does when a Peek opens.
   */
  markOverlayReady(): boolean {
    this.overlayReady = true;
    const peek = this.pendingPeek;
    const pending = this.pendingOpen;
    this.pendingOpen = null;
    if (peek) this.openPeek(peek.view, peek.info, peek.delayMs);
    else if (pending) this.openOverlay(pending.mode, pending.url, pending.anchor, pending.from, pending.requestedAt, pending.capture);
    else if (this.shellPainted) send(this.overlay.webContents, 'overlay:warm', null);
    return peek !== null;
  }

  /**
   * The shell painted its first frame. Only now may the command bar warm up
   * for its first opening (CommandBar.tsx): doing it alongside the shell's
   * start would slow the launch.
   */
  markShellPainted(): void {
    if (this.shellPainted) return;
    this.shellPainted = true;
    this.loadDeferred();
    if (this.overlayReady) send(this.overlay.webContents, 'overlay:warm', null);
  }

  /** The views `deferViews` held back start loading (once). */
  private loadDeferred(): void {
    const views = this.deferred;
    this.deferred = [];
    for (const { view, surface } of views) void pageOf(view)?.loadURL(uiUrl(surface));
  }

  /**
   * `seq` is the opening being closed; a close for an earlier one (racing a newer open) is ignored. Dismissed, the
   * keyboard goes back to where you were; otherwise to the page, as after a pick. Somewhere you went since keeps it.
   */
  closeOverlay(seq = this.overlaySeq, dismissed = false): void {
    if (!this.overlayVisible || seq !== this.overlaySeq) return;
    // Peek's chrome closes with Peek (Browser does both).
    if (this.peek && seq === this.peekSeq) return;
    this.change(() => {
      this.putOverlayAway(!dismissed);
      this.placementChanged();
    });
  }

  /** The command bar goes; `toPage`, the keyboard it had is for the page (its card, while it asks). */
  private putOverlayAway(toPage: boolean): void {
    const here = this.placeNow();
    this.showOverlay(false);
    this.forget((c) => c === pageOf(this.overlay));
    if (toPage && (here === 'overlay' || here === null)) this.sendKeys(this.pageOnScreen() ?? pageOf(this.shell));
  }

  /**
   * F6's regions (DESIGN.md §10): the shell decides the order, and asks for
   * the keyboard to go to the page, the popover (find, a permission prompt)
   * or back to itself.
   */
  focusRegion(to: 'page' | 'devtools' | 'popover' | 'shell'): void {
    if (this.window.isDestroyed()) return;
    this.change(() => {
      const tools = this.dockedDevtools(this.focusedPane);
      // A page that asks under your box is the box; from the box that would go no further, so past it.
      const under = to === 'page' && this.popoverOver && Boolean(this.cardOnPage());
      if (under) to = this.placeNow() === 'box' ? 'shell' : 'popover';
      const target =
        to === 'popover' && this.popoverShown ? pageOf(this.popover) : to === 'devtools' && tools ? pageOf(tools.view) : to === 'page' && this.tabView?.getVisible() ? pageOf(this.tabView) : undefined;
      // Sent on purpose: to the cards, they own it (only when they're shown); anywhere else, they own nothing.
      this.forgetCards();
      if (to === 'popover' && target) this.boxAsks = false;
      this.noteFloatingFocus('region', { to });
      // The shell otherwise, or when the region's page is gone.
      this.sendKeys(target ?? pageOf(this.shell));
    });
  }

  /** Whether a find bar or permission prompt shows over the page (it's one of F6's regions): not under the page's card. */
  get popoverShown(): boolean {
    return !this.window.isDestroyed() && this.popover.getVisible() && this.popoverCover() !== 'yours';
  }

  /** Which of the window's views has the keyboard, as F6 counts regions. */
  focusSource(contents: WebContents | null): 'shell' | 'popover' | 'overlay' | 'page' | 'devtools' {
    if (contents === this.shell.webContents) return 'shell';
    if (contents === this.popover.webContents) return 'popover';
    if (contents === this.overlay.webContents) return 'overlay';
    if (contents && this.devtools.some((d) => d?.view.webContents === contents)) return 'devtools';
    return 'page';
  }

  /**
   * The sidebar docked, collapsed or resized: the frame starts somewhere
   * else, and the page goes there at once. Docking and collapsing glide
   * because they come through `changeFrame`; resizing follows the pointer.
   */
  setSidebar(sidebar: SidebarMode, width: number): void {
    this.change(() => {
      this.closeFloating();
      this.hidePreview();
      // A resize while the pictures glide: the pages come back and follow the pointer.
      if (!this.snapshots.inChange) this.snapshots.finish();
      // Docked, it stays in view, with the keyboard if it has it.
      if (sidebar === 'docked') this.setPeek(false, true);
      this.origin = frameOrigin(sidebar, width);
      this.layout();
    });
  }

  /**
   * Change the frame's size with `change` (it docks the sidebar, say). With
   * `animate`, by the snapshot technique (ARCHITECTURE.md §5): the pages are
   * pictured first, so `change` may run a moment later. Changes run in order.
   */
  changeFrame(change: () => void, animate: boolean): void {
    this.snapshots.change(change, animate);
  }

  /** Resolves once the frame changes asked for so far have happened (their pictures may still be gliding). */
  frameChanged(): Promise<void> {
    return this.snapshots.settled();
  }

  /** The shell painted a snapshot's pictures (`shown`), or they arrived (`moved`). */
  ackSnapshot(seq: number, phase: 'shown' | 'moved'): void {
    this.snapshots.ack(seq, phase);
  }

  /**
   * Whether the frame's pages can be pictured for a snapshot: the window is
   * on screen with its shell up, and every page in the frame shows (none is
   * fullscreen, or hidden behind an error).
   */
  private canSnapshot(): boolean {
    if (this.window.isDestroyed() || !this.window.isVisible() || this.window.isMinimized()) return false;
    // Nor while a page asks something: its card (#240) isn't in the page's picture.
    if (this.cardsOn.length > 0) return false;
    return this.shellPainted && this.panes.length > 0 && !this.pageFullScreen && this.hiddenPanes.size === 0;
  }

  /**
   * Minimal mode's sidebar peek (DESIGN.md §3.3, §6.5): the shell is lifted
   * above the page while the sidebar floats over it, and goes back below when
   * it slides away. The page itself never moves.
   */
  setPeek(open: boolean, docking = false): void {
    if (this.peeking === open || this.window.isDestroyed()) return;
    this.change(() => {
      // A frame snapshot's pictures stand in for the pages, above the sidebar: the pages come back, under it.
      if (open) {
        this.snapshots.finish();
        this.shellHadKeys = this.placeNow() === 'shell';
      }
      const raised = this.shellRaised;
      this.peeking = open;
      this.hidePreview();
      if (raised !== this.shellRaised) this.placeShell();
      // It's gone again, with what you pressed in it: your keys don't stay in what you can't see.
      if (!open && !docking && !this.shellRaised && !this.shellHadKeys) {
        this.forget((c) => c === pageOf(this.shell));
        this.slidIn = true;
      }
    });
  }

  /**
   * Dragging a tab from the sidebar: the shell goes above the pages so it can
   * draw split view's drop zones over them (DESIGN.md §8.4), and back after.
   * Its transparent parts let the pages show through.
   */
  setLifted(on: boolean): void {
    if (this.lifted === on || this.window.isDestroyed()) return;
    const raised = this.shellRaised;
    this.lifted = on;
    if (on) {
      this.hidePreview();
      // The drop zones go over the pages themselves, not over a frame snapshot's pictures of them.
      this.snapshots.finish();
    }
    if (raised !== this.shellRaised) this.placeShell();
  }

  /** The shell went over the pages, or back under them. */
  private placeShell(): void {
    this.placeCards();
    this.placementChanged();
  }

  /** Float a view over the page, below the command bar. Whatever floated before closes. */
  showFloating(floating: FloatingView): void {
    this.change(() => {
      this.closeFloating();
      this.floating = floating;
      this.watchPage(floating.view);
      this.placeCards();
      this.placementChanged();
    });
  }

  /** Take a floating view off the window (it closed itself). */
  releaseFloating(floating: FloatingView): void {
    this.change(() => {
      if (this.floating === floating) this.floating = null;
      this.placeCards();
      this.placementChanged();
    });
  }

  closeFloating(): void {
    const floating = this.floating;
    if (!floating) return;
    this.change(() => {
      this.floating = null;
      floating.close();
      this.placementChanged();
    });
  }

  /** The window's content area and the page frame within it, in window pixels, for placing floating views. */
  get frameBounds(): { width: number; height: number; frameTop: number } {
    const { width, height } = this.window.getContentBounds();
    return { width, height, frameTop: Math.round(this.origin.top * uiScale()) };
  }

  /**
   * The assistant's panel opens (its width) or closes (0), and the page makes room for
   * it: with `animate`, by the frame's snapshot while the panel slides in
   * (DESIGN.md §6.5). `publish` tells the shell what the panel shows; it's
   * held back while the frame's change waits for its pictures, so the panel
   * and the page move together.
   */
  setAssistant(width: number, publish: () => void, animate: boolean): void {
    const waiting = this.assistantChanges.at(-1);
    if (waiting ? waiting.width === width : this.assistantWidth === width) {
      // Nothing changes size: what the panel shows goes now, or with the change it waits for.
      if (waiting) waiting.publish = publish;
      else publish();
      return;
    }
    const next = { width, publish };
    this.assistantChanges.push(next);
    this.changeFrame(() => {
      this.change(() => {
        this.assistantChanges.splice(this.assistantChanges.indexOf(next), 1);
        this.assistantWidth = next.width;
        this.closeFloating();
        next.publish();
      });
    }, animate);
  }

  /** The smallest size for the interface size, on the screen the window is on; a window now under it grows. */
  private fitSmallestSize(): void {
    const now = this.window.getBounds();
    const area = screen.getDisplayMatching(now).workArea;
    const min = browserMinSize(uiScale(), area);
    this.window.setMinimumSize(min.width, min.height);
    // Filling the screen, it's as tall as it goes.
    if (now.height < min.height && !this.window.isMaximized() && !this.window.isFullScreen()) this.window.setBounds(atLeastTall(now, min.height, area));
  }

  /** Everything placed again, and then the keyboard. */
  private layout(): void {
    this.change(() => this.arrange());
  }

  /** The content frame: inset from the window, right of the sidebar (if docked), below the strip on Windows/Linux. */
  private arrange(): void {
    if (this.window.isDestroyed()) return;
    const { width: windowWidth, height } = this.window.getContentBounds();
    const whole = { x: 0, y: 0, width: windowWidth, height };
    place(this.shell, whole);
    place(this.overlay, whole);
    // Worked out in UI units (the shell's CSS pixels), then placed in window pixels.
    const frame = this.frameRect();
    // The shell draws each pane's frame with the same math (DESIGN.md §7.9: 8 px gaps).
    const rects = this.paneRectsIn(frame);
    // While a frame snapshot's pictures move, the pages wait out of sight at the size they're going to be.
    const away = this.snapshots.active;
    this.panes.forEach((view, i) => {
      const pane = rects[i] ?? frame;
      // Docked developer tools share the pane with the page (DESIGN.md §7.16), with the shell's edge between them.
      const tools = this.dockedDevtools(i);
      const docked = tools ? this.devtoolsLayoutIn(pane) : null;
      // The page's rect in window pixels: the one place a page's rect leaves the layout's units (the shell's CSS pixels).
      const at = toWindowRect(docked?.page ?? pane);
      if (this.pageFullScreen && view === this.tabView) place(view, whole);
      else place(view, away ? offscreen(at, whole) : at);
      if (!tools || !docked) return;
      const toolsAt = toWindowRect(docked.view);
      place(tools.view, away ? offscreen(toolsAt, whole) : toolsAt);
    });
    const parkedAt = offscreen(toWindowRect(frame), whole);
    for (const view of this.parked) {
      if (this.panes.includes(view) || !pageOf(view)) continue;
      place(view, this.nudged.has(view) ? { ...parkedAt, height: parkedAt.height + 1 } : parkedAt);
    }
    // The menu under a field: its own view, under its field, and out of sight while the field is (or Peek covers it,
    // or a frame snapshot moves the pages).
    this.placeMenu();
    if (!this.peekOnScreen) this.placeCards();
    const { width: pw, height: ph } = this.popoverSize;
    // With Peek open, the popover (find) hangs from its card's corner, below its header, over Peek's page.
    // Placed first, then shown: it never appears where it was last.
    if (this.peekOnScreen) {
      this.placePeek();
      this.placeCards();
      this.showPopover();
      // Its chrome, unless that's waiting for the overlay to listen again.
      if (this.peek) send(this.overlay.webContents, 'peek:state', this.peekState());
      this.placementChanged();
      return;
    }
    // The popover (find, permission prompts) hangs from the focused page's top-right corner; its cards carry their own margin.
    // An agent's connect card (S18) is centered at the page's top, as its mock draws it.
    const pane = this.pageRectsIn(frame)[this.focusedPane] ?? frame;
    const x = this.popoverCentered ? pane.x + Math.max(0, Math.round((pane.width - pw) / 2)) : Math.max(pane.x, pane.x + pane.width - pw);
    this.hangPopover(keptInside({ x, y: pane.y, width: pw, height: ph }, this.contentSize()));
    this.showPopover();
    this.placementChanged();
  }

  /** The card over a page that asks something (#240), while it shows: Browser's word. */
  cardOver: ((page: WebContents) => WebContentsView | null) | null = null;
  /** What's over this page's card may have changed: it looks now, so being covered for a moment is never missed. */
  lookAtCard: ((page: WebContents) => void) | null = null;

  private lookAtCards(): void {
    if (!this.lookAtCard || this.window.isDestroyed()) return;
    for (const view of [...this.panes, ...(this.peekIn ? [this.peekIn] : [])]) {
      const page = pageOf(view);
      if (page && this.cardOver?.(page)) this.lookAtCard(page);
    }
  }
  /** The cards on this window's pages now. */
  private cardsOn: WebContentsView[] = [];

  /**
   * The window's views put in their order (window-stack.ts), and each shown page that asks something given its card,
   * exactly its size, so it dims that page alone. Called whenever something that decides the order may have changed; with
   * everything in place already, no view is touched.
   *
   * Who is asking is the card's top line, and nobody answers a card they can't see (#797): what you open yourself, and any
   * box of Chord's that takes a secret or a yes of yours (the sign-in box, passkey, unlock, save password), goes over the
   * card, and the card waits (`cardWaits`). What of Chord's was there goes under it, and takes no click while it's covered
   * (`popoverCover`). A page off screen has no card, nor one the frame explains, nor one whose picture moves or that grows
   * out of Peek: it's back with its page.
   */
  placeCards(): void {
    this.change(() => this.arrangeCards());
  }

  private arrangeCards(): void {
    if (this.window.isDestroyed()) return;
    const peek = this.peekOnScreen && !this.peekGrowing ? this.peekIn : null;
    const pages = this.snapshots.active ? [] : [...this.panes.filter((v) => !this.hiddenPanes.has(v)), ...(peek ? [peek] : [])];
    const asking = pages.flatMap((page) => {
      const contents = pageOf(page);
      const card = contents ? this.cardOver?.(contents) : null;
      return card && pageOf(card) ? [{ page, card, corners: page === peek ? radius.lg : frameRadius[platform] }] : [];
    });
    const was = this.cardsOn;
    const came = asking.filter((a) => !was.includes(a.card)).map((a) => a.card);
    const root = this.window.contentView;
    for (const card of was) if (!asking.some((a) => a.card === card)) takeCardOff(root, card);
    this.cardsOn = asking.map((a) => a.card);
    this.restack(asking);
    for (const { page, card, corners } of asking) {
      place(card, page.getBounds());
      card.setBorderRadius(corners);
      if (!card.getVisible()) card.setVisible(true);
    }
    if (this.previewWanted) this.showPreview();
    if (came.length > 0) this.listGivesWay(came);
    this.noteCovered();
    if (asking.length > 0 || was.length > 0) this.placementChanged();
  }

  /** Every view the window holds, in the order stackOrder gives; only what's out of place moves. */
  private restack(cards: readonly { page: WebContentsView; card: WebContentsView }[]): void {
    const root = this.window.contentView;
    const now = root.children;
    const pages: View[] = [...this.panes];
    for (const tools of this.devtools) if (tools) pages.push(tools.view);
    for (const view of this.parked) if (!this.panes.includes(view)) pages.push(view);
    // As they stand, new ones last: among themselves their order says nothing.
    const at = (view: View) => (now.indexOf(view) + 1 || Infinity) - 1;
    if (pages.length > 1) pages.sort((a, b) => at(a) - at(b));
    // A view whose page is gone can't be put in a window (a tab closing as the window is laid out). Chord's own four stay.
    const there = (view: WebContentsView | null) => (view && pageOf(view) ? view : null);
    const order = stackOrder<View>({
      shell: this.shell,
      raised: this.shellRaised,
      pages: pages.filter((view) => pageOf(view as WebContentsView)),
      popover: this.popover,
      menu: there(this.menuView),
      preview: this.preview,
      overlay: this.overlay,
      popup: there(this.floating?.view ?? null),
      peek: this.peekOnScreen ? { page: there(this.peekIn) } : null,
      full: there(this.pageFullScreen ? this.tabView : null),
      cards,
      boxOver: this.popoverOver,
    });
    applyOrder<View>(
      root,
      order,
      (view) => {
        // A page is never taken off for the sake of anything of Chord's (it repaints, and hears it went): going over the
        // pages and back, the shell moves, and they stay. Then rather not the one with the keyboard.
        if (pages.includes(view) || view === this.peekIn) return 1000;
        return pageOf(view as WebContentsView)?.isFocused() ? 100 : 1;
      },
      now,
    );
  }

  /**
   * A list open as the page you're on starts to ask goes, and hears that it did: the card that takes its place takes the
   * keyboard (page-dialog-card.ts), wherever the list was opened from. Another page's card waits under the list, which
   * stays: nobody's keyboard moves.
   */
  private listGivesWay(came: readonly WebContentsView[]): void {
    const yours = this.cardOnPage();
    if (!yours || !came.includes(yours) || !this.overlayVisible || !this.overlayList || this.peekOnScreen) return;
    this.putOverlayAway(true);
    send(this.overlay.webContents, 'overlay:dismiss', { seq: this.overlaySeq });
  }

  /** The card on the page you're on: Peek's, or the focused tab's. */
  private cardOnPage(): WebContentsView | null {
    const page = this.peekOnScreen ? this.peekContents : this.activeTabContents;
    const card = page ? this.cardOver?.(page) : null;
    return card && this.cardsOn.includes(card) ? card : null;
  }

  /**
   * Whether anything of Chord's, or another page, is drawn over this page's card (#797). The card waits: it takes no key
   * and no click, and OK waits its moment again after (page-dialog-card.ts).
   */
  cardWaits(contents: WebContents): boolean {
    const card = this.cardOver?.(contents);
    return Boolean(card && this.cardsOn.includes(card) && this.covered(card));
  }

  private covered(card: View): boolean {
    const stack = this.window.contentView.children;
    return stack.slice(stack.indexOf(card) + 1).some((top) => this.overlaps(top, card));
  }

  /**
   * Whether a page's card lies over the popover's cards, even in part: `yours` the card of the page you're on, `beside`
   * only another's. Under either they take no click; under yours no key either, and none is given to them.
   */
  popoverCover(): Cover {
    return this.coverOf(this.popover);
  }

  /** The same for the menu under a sign-in field. */
  menuCover(): Cover {
    return this.menuView ? this.coverOf(this.menuView) : null;
  }

  private coverOf(view: View): Cover {
    const yours = this.cardOnPage();
    if (yours && this.overlaps(yours, view)) return 'yours';
    return this.cardsOn.some((card) => this.overlaps(card, view)) ? 'beside' : null;
  }

  /** Whether `top` is drawn over `view`: both shown, `top` above it, and their rectangles meet. */
  private overlaps(top: View, view: View): boolean {
    const stack = this.window.contentView.children;
    if (!(top as WebContentsView).getVisible() || !(view as WebContentsView).getVisible() || stack.indexOf(top) <= stack.indexOf(view)) return false;
    const a = (top as WebContentsView).getBounds();
    const b = (view as WebContentsView).getBounds();
    return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  }

  /** Browser's word: whether a box that takes a secret or a yes of yours is among the popover's cards. */
  setPopoverOver(over: boolean): void {
    if (this.popoverOver === over || this.window.isDestroyed()) return;
    this.popoverOver = over;
    this.placeCards();
  }

  /**
   * A mouse button down on a page's card: you put the keyboard there. On one that waits, it's a press outside an
   * extension's popup, so the popup goes, as with any such press.
   */
  cardPressed(page: WebContents, card: WebContents): void {
    if (!this.cardWaits(page)) this.choose(card);
    else if (this.floating && !this.peekOnScreen) this.closeFloating();
  }

  private coveredWas = 'null null';

  /** The popover's cards, or the menu's, went under a page's card or came out: they take no click for a moment (#765). */
  private noteCovered(): void {
    const now = `${this.popoverCover()} ${this.menuCover()}`;
    if (now === this.coveredWas) return;
    this.coveredWas = now;
    this.popoverMoves++;
    this.onPopoverMoved?.();
    // A Peek drag, which places the cards and nothing else: what came out from under one may be waited for.
    this.settleKeys();
  }

  /** An extension's popup came on screen, or moved: it may lie over a card. */
  floatingMoved(): void {
    this.placeCards();
  }

  private placeMenu(): void {
    const view = this.menuView;
    if (!view || !pageOf(view)) return;
    const at = this.menuAnchor && !this.peekOnScreen && !this.snapshots.active && this.menuSize.width > 0 && this.menuSize.height > 0 ? this.menuPlacement(this.menuAnchor) : null;
    if (at) {
      place(view, at);
      if (!view.getVisible()) {
        view.setVisible(true);
        this.noteFloatingFocus('menuShown');
        // Something of Chord's is over the pages now: a docked Chord Player steps aside (player/dock.ts).
        this.placementChanged();
      }
    } else if (view.getVisible()) {
      view.setVisible(false);
      this.forget((c) => c === pageOf(view));
      this.placementChanged();
    }
  }

  private placementChanged(): void {
    if (!this.window.isDestroyed()) this.onPlacement?.();
  }

  /**
   * Whether something of Chord's is drawn over the pages: the command bar or
   * Peek, the popover, a hover preview, an extension's popup, the shell raised
   * over them (the sidebar peeking, a drag's drop zones), or a frame snapshot
   * moving pictures of them.
   */
  private get pagesCovered(): boolean {
    return this.overlayVisible || this.popover.getVisible() || Boolean(this.menuView?.getVisible()) || this.preview.getVisible() || Boolean(this.floating) || this.shellRaised || this.snapshots.active;
  }

  /** Where Chord Player would go, docked in this tab (`contents`): its pane on screen, in DIPs (player/dock.ts). */
  dockFor(contents: WebContents): DockWindow {
    const win = this.window;
    const visible = !win.isDestroyed() && win.isVisible() && !win.isMinimized();
    const view = this.panes.find((v) => v.webContents === contents);
    let rect: Rect | null = null;
    if (visible && view && !this.pageFullScreen) {
      const content = win.getContentBounds();
      const b = view.getBounds();
      if (b.width > 0 && b.height > 0) rect = { x: content.x + b.x, y: content.y + b.y, width: b.width, height: b.height };
    }
    return {
      id: this.id,
      handle: hwndOf(win),
      focused: !win.isDestroyed() && win.isFocused(),
      visible,
      rect,
      covered: this.pagesCovered,
      // As the pages round theirs (tabs.ts: setBorderRadius).
      radius: frameRadius[platform],
    };
  }

  /**
   * Pop a menu at a point (an empty rect), or below an anchor with its right
   * edge under the anchor's (the ⋯ button, by the window's right edge). The
   * anchor is the shell's, in UI units. Electron can't right-align native
   * menus, so `width` is the menu's measured width, in window pixels.
   */
  popupMenu(menu: Menu, anchor: Rect, width = 0): void {
    const s = uiScale();
    const below = anchor.height > 0 ? anchor.height + space[1] : 0;
    const x = Math.max(0, Math.round((anchor.x + anchor.width) * s - width));
    menu.popup({ window: this.window, x, y: Math.round((anchor.y + below) * s) });
  }
}
