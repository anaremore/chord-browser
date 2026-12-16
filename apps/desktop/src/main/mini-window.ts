/**
 * Mini windows (DESIGN.md §7.9): a link another app hands Chord opens in a
 * small window of its own, not a tab you have to go find. Its 36 px bar shows
 * the site, copy link and **Open in ▾ [chord]** (⌘↵); the OS's own caption
 * controls close it, as they do Chord's other windows. "Open in" moves the page into the chord's Today, page and history
 * intact, and the mini window fades away.
 *
 * Each link gets its own mini window, cascaded. It remembers the size you
 * last gave one. On Wayland the compositor places it.
 */
import { hostOf, uuidv7, type ChordId, type NodeId, type PermissionDecision, type SitePermission, type State } from '@chord/core';
import type { MiniState, Rect } from '@chord/ipc';
import { size } from '@chord/tokens';
import { type BaseWindow, clipboard, Menu, nativeTheme, screen, type Session, type WebContents, type WebContentsView } from 'electron';
import { sitePermissionMenuItems } from './context-menu';
import { send } from './ipc';
import { atLeastWide, miniMinSize } from './bounds';
import { ownWindow } from './own-window';
import { miniWindowChromeOptions, onUiScale, platform, systemInfo, titleBarOverlay, trafficLightPosition, uiScale } from './platform';
import type { TabManager } from './tabs';
import { pageOf } from './view-page';
import { createUiView, putCardOn, takeCardOff } from './window';

export interface MiniDeps {
  /** Chord quits: no window opens any more (quit.ts). */
  quitting?(): boolean;
  state(): State;
  tabs: TabManager;
  uiSession: Session;
  /** The session of a chord's sign-ins. */
  sessionFor(chordId: ChordId): Session;
  /** Where "Open in" points at first: the chord of the normal window used last. */
  defaultChord(): ChordId | null;
  /** Chords "Open in ▾" offers (never a private window's). */
  chords(): { id: ChordId; name: string; icon: string }[];
  /** Move the page into `chordId` (Browser picks the window). */
  promote(nodeId: NodeId, chordId: ChordId, page: WebContents): void;
  /** The mini window's size changed: remember it for the next one. */
  rememberSize(width: number, height: number): void;
  /** The card over a page that asks something (#240), while it shows. */
  cardOver(page: WebContents): WebContentsView | null;
  /** Whether its page may close now; if not, it's asked first, and `again` closes the window (#144). */
  mayClose(page: WebContents, again: () => void): boolean;
  /** A page's developer tools in a window of their own, in Chord's DevTools session (devtools.ts toggleDevtoolsWindow). */
  toggleDevtools(page: WebContents): void;
  /** Keys and right-click for the bar, as Chord's other views have. */
  wire(bar: WebContents): void;
  /** Whether a mini window is `showing` may have changed: shown, hidden, minimized, restored, its page's full screen (#904). */
  shownChanged(): void;
  /** A mini window came to the front: a click that brought it there isn't its card's (#904, A3). */
  focused(nodeId: NodeId): void;
  /** Site permissions menu for a mini window's page (clicking the site pill). */
  sitePermissions?(page: WebContents): {
    forUrl(url: string): { origin: string; decisions: Partial<Record<SitePermission, PermissionDecision>> } | null;
    set(origin: string, permission: SitePermission, decision: PermissionDecision | null): void;
    openSettings?(): void;
  };
}

/** How long promoting takes to fade the window out. */
const FADE_MS = 140;
/** Each further mini window opens this far down and right. */
const CASCADE = 24;
const WAYLAND = platform === 'linux' && (process.env['XDG_SESSION_TYPE'] === 'wayland' || Boolean(process.env['WAYLAND_DISPLAY']));

class MiniWindow {
  readonly window: BaseWindow;
  readonly bar: WebContentsView;
  readonly page: WebContentsView;
  /** "Open in": the chord the page moves to. */
  target: ChordId | null;
  /** Its page has gone to a chord; the window is fading out. */
  promoted = false;
  /** The page is in HTML fullscreen (a video): it covers the bar too. */
  private fullScreen = false;
  private sizeTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    readonly nodeId: NodeId,
    url: string,
    private readonly deps: MiniDeps,
    index: number,
    private readonly onClosed: (mini: MiniWindow) => void,
    /** A popup Chromium made (#613 r1: a mini window's new-tab link), and the chord of the mini window it came from. */
    from?: { guest: WebContents; target: ChordId | null },
  ) {
    this.target = from ? from.target : deps.defaultChord();
    const remembered = deps.state().settings.miniWindowSize;
    const min = miniMinSize(uiScale(), screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea);
    const width = Math.max(remembered?.width ?? size.miniWidth, min.width);
    const height = remembered?.height ?? size.miniHeight;
    this.window = ownWindow({
      width,
      height,
      ...this.position(width, height, index),
      minWidth: min.width,
      minHeight: min.height,
      title: hostOf(url) ?? 'Chord',
      show: false,
      ...miniWindowChromeOptions(),
    });
    this.bar = createUiView(deps.uiSession, 'mini');
    deps.wire(this.bar.webContents);
    this.page = deps.tabs.createFloating(nodeId, { session: from?.guest.session ?? this.sessionForTarget(), url, private: false, ...(from ? { guest: from.guest } : {}) });
    this.page.setBorderRadius(0);
    this.window.contentView.addChildView(this.page);
    this.window.contentView.addChildView(this.bar);
    this.layout();

    const contents = this.page.webContents;
    const push = () => this.push();
    for (const event of ['did-navigate', 'did-navigate-in-page', 'page-title-updated', 'did-start-loading', 'did-stop-loading'] as const) {
      contents.on(event as 'did-navigate', push);
    }
    contents.on('page-title-updated', (_event, title) => {
      if (!this.window.isDestroyed()) this.window.setTitle(title || hostOf(contents.getURL()) || 'Chord');
    });
    contents.on('enter-html-full-screen', () => this.setFullScreen(true));
    contents.on('leave-html-full-screen', () => this.setFullScreen(false));
    this.window.on('resize', () => {
      this.layout();
      clearTimeout(this.sizeTimer);
      this.sizeTimer = setTimeout(() => {
        if (this.window.isDestroyed() || this.window.isMaximized() || this.window.isFullScreen()) return;
        const [w, h] = this.window.getSize();
        if (w && h) deps.rememberSize(w, h);
      }, 400);
    });
    const onTheme = () => send(this.bar.webContents, 'system:changed', systemInfo());
    nativeTheme.on('updated', onTheme);
    const stopScale = onUiScale(() => {
      if (this.window.isDestroyed()) return;
      if (platform === 'darwin') this.window.setWindowButtonPosition(trafficLightPosition(size.miniBar, 12));
      else this.window.setTitleBarOverlay?.(titleBarOverlay(null, size.miniBar));
      this.fitSmallestSize();
      onTheme();
      this.layout();
    });
    // What a card over its page counts from (#904, Neon's B2): the window's first showing (an ask before it waits for it), each
    // minimizing and restoring, and its coming to the front.
    for (const event of ['show', 'hide', 'minimize', 'restore'] as const) this.window.on(event as 'show', () => deps.shownChanged());
    this.window.on('focus', () => deps.focused(nodeId));
    this.window.on('close', (event) => {
      const open = this.promoted ? undefined : pageOf(this.page);
      if (open && !deps.mayClose(open, () => void (this.window.isDestroyed() || this.window.close()))) event.preventDefault();
    });
    this.window.on('closed', () => {
      stopScale();
      nativeTheme.off('updated', onTheme);
      clearTimeout(this.sizeTimer);
      pageOf(this.bar)?.close();
      this.onClosed(this);
    });
    this.bar.webContents.once('did-finish-load', () => {
      if (this.window.isDestroyed()) return;
      this.push();
      this.window.show();
      contents.focus();
    });
  }

  /** The smallest size for the interface size, on the screen the window is on; a window now under it grows. */
  private fitSmallestSize(): void {
    const now = this.window.getBounds();
    const area = screen.getDisplayMatching(now).workArea;
    const min = miniMinSize(uiScale(), area);
    this.window.setMinimumSize(min.width, min.height);
    if (now.width < min.width && !this.window.isMaximized() && !this.window.isFullScreen()) this.window.setBounds(atLeastWide(now, min.width, area));
  }

  /** Centered on the display you're using, cascaded; on Wayland the compositor decides. */
  private position(width: number, height: number, index: number): { x?: number; y?: number } {
    if (WAYLAND) return {};
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const offset = (index % 8) * CASCADE;
    return {
      x: Math.round(area.x + Math.max(0, (area.width - width) / 2) + offset),
      y: Math.round(area.y + Math.max(0, (area.height - height) / 2) + offset),
    };
  }

  /** The page loads with the sign-ins of the chord it would go to, so promoting keeps them. */
  private sessionForTarget(): Session {
    return this.deps.sessionFor(this.target ?? this.deps.chords()[0]?.id ?? '');
  }

  private setFullScreen(on: boolean): void {
    this.fullScreen = on;
    this.bar.setVisible(!on);
    this.layout();
    this.deps.shownChanged();
  }

  /**
   * Whether a card over its page can be seen as Chord's (#904): shown and not minimized, its page still its own, and not in the
   * page's full screen, where the page could draw one (A4, as a Chord window's `inPageFullScreen`).
   */
  get showing(): boolean {
    return !this.promoted && !this.window.isDestroyed() && this.window.isVisible() && !this.window.isMinimized() && !this.fullScreen;
  }

  private layout(): void {
    if (this.window.isDestroyed()) return;
    const { width, height } = this.window.getContentBounds();
    const bar = Math.round(size.miniBar * uiScale());
    const top = this.fullScreen ? 0 : bar;
    this.bar.setBounds({ x: 0, y: 0, width, height: bar });
    this.page.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) });
    this.placeCard();
  }

  /** Its page asks something (#240): the card over it, while it's here. */
  private card: WebContentsView | null = null;
  placeCard(): void {
    if (this.window.isDestroyed()) return;
    const root = this.window.contentView;
    const contents = this.promoted ? undefined : pageOf(this.page);
    const card = contents ? this.deps.cardOver(contents) : null;
    if (this.card && this.card !== card) takeCardOff(root, this.card);
    this.card = card;
    if (card) putCardOn(root, this.page, card, 0);
  }

  state(): MiniState {
    const contents = pageOf(this.page);
    const url = contents?.getURL() ?? '';
    const chord = this.target ? this.deps.state().chords[this.target] : undefined;
    return {
      url,
      host: hostOf(url) ?? '',
      title: contents?.getTitle() ?? '',
      secure: url.startsWith('https:'),
      loading: Boolean(contents?.isLoading()),
      target: chord && !chord.private ? { id: chord.id, name: chord.name, icon: chord.icon } : null,
    };
  }

  push(): void {
    send(pageOf(this.bar), 'mini:state', this.state());
  }

  /** Fade out (where the OS can), then close. */
  fadeAndClose(): void {
    if (this.window.isDestroyed()) return;
    if (platform === 'linux') return this.window.close();
    const start = performance.now();
    const timer = setInterval(() => {
      if (this.window.isDestroyed()) return clearInterval(timer);
      const k = Math.min(1, (performance.now() - start) / FADE_MS);
      this.window.setOpacity(1 - k);
      if (k >= 1) {
        clearInterval(timer);
        this.window.close();
      }
    }, 16);
  }
}

export class MiniWindows {
  private readonly open = new Map<NodeId, MiniWindow>();

  constructor(private readonly deps: MiniDeps) {}

  get count(): number {
    return this.open.size;
  }

  /** Open a link from another app in a mini window of its own. */
  show(url: string): void {
    if (this.deps.quitting?.()) return;
    this.make(url);
  }

  /**
   * A mini window's new-tab link (#613 r1, the planner's call): the popup Chromium made, shown in a mini window of its
   * own (keeping what its frame set on it; its mark is the floating page's), with the chord of the one it came from, in
   * its sign-ins. Whether it's shown: never from a mini window that's gone or moving to a tab.
   */
  showGuest(fromNodeId: NodeId, url: string, guest: WebContents): boolean {
    const from = this.open.get(fromNodeId);
    if (this.deps.quitting?.() || !from || from.promoted || from.page.webContents?.session !== guest.session) return false;
    const mini = this.make(url, { guest, target: from.target });
    // Its page closes itself (window.close), or Chromium closes it: the window goes with it (as Peek's, #606 SF8).
    const gone = () => {
      if (!mini.window.isDestroyed()) mini.window.close();
    };
    (guest as unknown as NodeJS.EventEmitter).once('close', gone);
    guest.once('destroyed', gone);
    return true;
  }

  private make(url: string, from?: { guest: WebContents; target: ChordId | null }): MiniWindow {
    const nodeId = uuidv7();
    const mini = new MiniWindow(
      nodeId,
      url,
      this.deps,
      this.open.size,
      (closed) => {
        this.open.delete(closed.nodeId);
        // Closed without "Open in": the page goes. (Promoted, it's a tab by now and this does nothing.)
        this.deps.tabs.closeFloating(closed.nodeId);
      },
      from,
    );
    this.open.set(nodeId, mini);
    // ⌘↵ / Ctrl+Enter: "Open in", as in Peek.
    for (const contents of [mini.page.webContents, mini.bar.webContents]) {
      contents.on('before-input-event', (event, input) => {
        const command = platform === 'darwin' ? input.meta : input.control;
        if (input.type !== 'keyDown' || input.key !== 'Enter' || !command || input.alt || input.shift) return;
        event.preventDefault();
        this.promote(contents);
      });
    }
    return mini;
  }

  /** The mini window this contents belongs to: its bar, or its page. */
  forContents(contents: WebContents): MiniWindow | undefined {
    for (const mini of this.open.values()) {
      if (mini.bar.webContents === contents || mini.page.webContents === contents) return mini;
    }
    return undefined;
  }

  has(nodeId: NodeId): boolean {
    return this.open.has(nodeId);
  }

  /** Each that's open, with its page's id: the app-link cards follow what's shown (#904). */
  all(): readonly MiniWindow[] {
    return [...this.open.values()];
  }

  /**
   * Every mini window whose page is in this session goes (its proxy began failing, #331): its page out of it at once
   * (closeFloatingIn closes it), the window fading away as "Open in" does. What each showed, and its chord, come back,
   * for a tab there that waits for the proxy like any (Carbon's SF6).
   */
  closeIn(ses: Session): { nodeId: NodeId; chordId: ChordId | null; url: string }[] {
    const gone: { nodeId: NodeId; chordId: ChordId | null; url: string }[] = [];
    for (const mini of [...this.open.values()]) {
      const page = mini.page.webContents;
      if (page.isDestroyed() || page.session !== ses || mini.promoted) continue;
      mini.promoted = true;
      // Before its first page came, its address is where it's going (Carbon's SF-R2-3, as promote's NSF2).
      gone.push({ nodeId: mini.nodeId, chordId: mini.target, url: this.deps.tabs.floatingAddress(mini.nodeId) ?? page.getURL() });
      if (!mini.window.isDestroyed()) mini.window.contentView.removeChildView(mini.page);
      mini.fadeAndClose();
    }
    return gone;
  }

  /** The page of the mini window that is this OS window. */
  contentsIn(window: BaseWindow): WebContents | undefined {
    for (const mini of this.open.values()) if (mini.window === window && !mini.promoted) return pageOf(mini.page);
    return undefined;
  }

  /** The OS window of the mini window this contents is in. */
  windowFor(contents: WebContents): BaseWindow | undefined {
    return this.forContents(contents)?.window;
  }

  stateFor(contents: WebContents): MiniState | null {
    return this.forContents(contents)?.state() ?? null;
  }

  /** "Open in": the page moves into the chord as a tab, and the mini window fades away. */
  promote(contents: WebContents, chordId?: ChordId): void {
    const mini = this.forContents(contents);
    const target = chordId ?? mini?.target;
    const page = pageOf(mini?.page);
    if (!mini || !target || !page || mini.promoted) return;
    // With other sign-ins it opens afresh there, and this page goes: with unsaved changes, it's asked first (#144).
    const signIns = this.deps.state().chords[target];
    if (signIns && this.deps.sessionFor(target) !== page.session && !this.deps.mayClose(page, () => this.promote(contents, target))) return;
    mini.promoted = true;
    // Out of the mini window first: a view has one parent, and the tab's window takes it next.
    mini.placeCard();
    if (!mini.window.isDestroyed()) mini.window.contentView.removeChildView(mini.page);
    this.deps.promote(mini.nodeId, target, page);
    mini.fadeAndClose();
  }

  /** "Open in ▾": the chords, below the button; picking one moves the page there. */
  chooseChord(contents: WebContents, anchor: Rect): void {
    const mini = this.forContents(contents);
    if (!mini || mini.window.isDestroyed()) return;
    const menu = Menu.buildFromTemplate(
      this.deps.chords().map((chord) => ({
        label: `${chord.icon}  ${chord.name}`,
        type: 'radio' as const,
        checked: chord.id === mini.target,
        click: () => this.promote(contents, chord.id),
      })),
    );
    const s = uiScale();
    menu.popup({ window: mini.window, x: Math.round(anchor.x * s), y: Math.round((anchor.y + anchor.height + 4) * s) });
  }

  /** Clicking the mini window's site pill: toggle permissions for this site's origin. */
  sitePermissions(contents: WebContents, anchor: Rect): void {
    const mini = this.forContents(contents);
    if (!mini || mini.window.isDestroyed()) return;
    const page = pageOf(mini.page);
    if (!page || page.isDestroyed()) return;
    const perms = this.deps.sitePermissions?.(page);
    const info = perms?.forUrl(page.getURL());
    if (!perms || !info) return;
    const menu = Menu.buildFromTemplate(
      sitePermissionMenuItems(
        info.origin,
        info.decisions,
        (permission, decision) => perms.set(info.origin, permission, decision),
        perms.openSettings,
      ),
    );
    const s = uiScale();
    menu.popup({ window: mini.window, x: Math.round(anchor.x * s), y: Math.round((anchor.y + anchor.height + 4) * s) });
  }

  copyLink(contents: WebContents): void {
    const url = this.forContents(contents)?.state().url;
    if (url) clipboard.writeText(url);
  }

  /** A shortcut pressed in a mini window: the few that make sense there. Returns whether it was handled. */
  run(action: string, contents: WebContents): boolean {
    const mini = this.forContents(contents);
    // Fading out after Open in: its page is a tab's now (Neon's NN1, round 1 of #323).
    if (!mini || mini.promoted) return false;
    const page = pageOf(mini.page);
    if (!page) return false;
    switch (action) {
      // Through the tab manager's, as a tab's are (#300): a load waiting for its session is dropped first, and these wait
      // for it too; Back and Forward look again once it's ready.
      case 'nav.back':
        this.deps.tabs.go(page, 'back', true);
        return true;
      case 'nav.forward':
        this.deps.tabs.go(page, 'forward', true);
        return true;
      case 'nav.reload':
        this.deps.tabs.reload(page, { yours: true });
        return true;
      case 'nav.hardReload':
        this.deps.tabs.reload(page, { ignoreCache: true, yours: true });
        return true;
      case 'address.copy':
        clipboard.writeText(page.getURL());
        return true;
      case 'page.print':
        page.print();
        return true;
      case 'app.devtools':
        // The page's developer tools, in a window of their own (DESIGN.md §7.16).
        this.deps.toggleDevtools(page);
        return true;
      default:
        return false;
    }
  }

  /** A chord changed name or went away: bars show the new "Open in". */
  refresh(): void {
    for (const mini of this.open.values()) {
      const chords = this.deps.chords();
      if (mini.target && !chords.some((c) => c.id === mini.target)) mini.target = this.deps.defaultChord();
      mini.push();
    }
  }

  closeAll(): void {
    for (const mini of [...this.open.values()]) if (!mini.window.isDestroyed()) mini.window.close();
  }
}
