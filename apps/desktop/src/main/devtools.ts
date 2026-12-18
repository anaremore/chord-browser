/**
 * Developer tools in the window (DESIGN.md §7.16; ARCHITECTURE.md §9). Each
 * tab's DevTools are a view of Chord's own: the tab's page is pointed at it
 * (`setDevToolsWebContents`) and opens DevTools there in `detach` mode, so
 * the DevTools page fills its view and Chord places it. Docked, the window
 * lays it out beside the page (`AppWindow.layout`); popped out, it moves,
 * unreloaded, into a window of its own with a bar to dock it back.
 *
 * Why not Electron's own docking: the page's window has caption controls
 * over its content (WCO) on Windows and Linux, and Electron undocks DevTools
 * docked on the right there; its docked DevTools also live inside the page's
 * own view, where the frame snapshot can't picture them.
 *
 * Each tab keeps its own, open or closed; they close with its page (the tab
 * closing, sleeping, or loading again in other sign-ins). DevTools load in a
 * session of their own (`persist:chord-devtools`; a private window's, in
 * memory), never a profile's: what they fetch themselves (source maps) stays
 * out of your sign-ins, and a private window's out of the disk. Their own
 * preferences are Electron's, kept with the inspected page's session.
 */
import { hostOf, type DevtoolsPlace, type DevtoolsSettings, type NodeId } from '@chord/core';
import type { DevtoolsBar } from '@chord/ipc';
import { frameRadius, size } from '@chord/tokens';
import { type BaseWindow, nativeTheme, screen, WebContentsView, type Rectangle, type Session, type WebContents } from 'electron';
import { isAgentInput } from './control/input';
import { send } from './ipc';
import { ownWindow } from './own-window';
import { backgroundHex, miniWindowChromeOptions, onUiScale, platform, systemInfo, titleBarOverlay, trafficLightPosition, uiScale } from './platform';
import { createUiView } from './window';

export interface DevtoolsDeps {
  /** Chord quits: no window opens any more (quit.ts). */
  quitting?(): boolean;
  /** The tab's page, if it has one. */
  page(nodeId: NodeId): WebContents | undefined;
  /** The session the tab's DevTools load in: Chord's own for them, or a private window's in-memory one. */
  sessionFor(nodeId: NodeId): Session;
  uiSession: Session;
  settings(): DevtoolsSettings;
  /** Remember a choice for the next DevTools (the side, a window or not). */
  remember(patch: Partial<DevtoolsSettings>): void;
  /** A tab's DevTools opened, closed, popped out or docked: the windows showing it lay out again. */
  changed(nodeId: NodeId, place: DevtoolsPlace | null): void;
  /** The window showing the tab, to open a DevTools window near. */
  nearBounds(nodeId: NodeId): Rectangle | undefined;
  /** Keys and focus for DevTools and their bar, as Chord's other views have. */
  wire(contents: WebContents, nodeId: NodeId): void;
  /** A link DevTools asked to open (an address in the console): a new tab beside the inspected one. */
  openUrl(nodeId: NodeId, url: string): void;
  /** Docking from a DevTools window: the tab comes forward in its window, so they show. */
  reveal(nodeId: NodeId): void;
}

/** A tab's DevTools to be opened once its DevTools window's are gone: the element to show then, if Inspect asked. */
interface Waiting {
  inspect?: { x: number; y: number };
}

interface Entry {
  nodeId: NodeId;
  page: WebContents;
  view: WebContentsView;
  /**
   * The DevTools page in that view, kept from when it was made: once it is destroyed (quitting with DevTools
   * open), `view.webContents` is undefined on macOS, while this object still answers `isDestroyed()`.
   */
  contents: WebContents;
  place: DevtoolsPlace;
  window: DevtoolsWindow | null;
  unwatch(): void;
}

/** A DevTools window's size, and how far from the tab's window it opens. */
const WINDOW_SIZE = { width: 960, height: 640 } as const;
const WINDOW_OFFSET = 48;
const WAYLAND = platform === 'linux' && (process.env['XDG_SESSION_TYPE'] === 'wayland' || Boolean(process.env['WAYLAND_DISPLAY']));

/** ⌘⇧D / Ctrl+Shift+D inside DevTools: pop them out, or dock them (Chrome's key for it). */
function isToggleKey(input: Pick<Electron.Input, 'type' | 'key' | 'code' | 'control' | 'meta' | 'alt' | 'shift'>, os = platform): boolean {
  const mod = os === 'darwin' ? input.meta && !input.control : input.control && !input.meta;
  // By position, as Chord's shortcuts go with a modifier down: D on any layout.
  return input.type === 'keyDown' && mod && input.shift && !input.alt && (input.code === 'KeyD' || input.key.toLowerCase() === 'd');
}

/** DevTools' own partition: Chord's persistent one, or one in memory for a private window or a chord with its own proxy. A profile's is `p-…` (profilePartition): never this. */
export const devtoolsPartition = (profileId: string | null): string => (profileId ? `chord-devtools-${profileId}` : 'persist:chord-devtools');

/** What a DevTools page is made with: Chord's DevTools session, never a profile's (an extension's `devtools_page` loads in the session its DevTools are in). */
const devtoolsPreferences = (session: Session) => ({ session, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, spellcheck: false }) as const;

/** DevTools never leave DevTools or open windows. */
function keepToDevtools(contents: WebContents): void {
  contents.on('will-navigate', (event) => {
    if (!event.url.startsWith('devtools://')) event.preventDefault();
  });
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

/** Each page's DevTools window, while it's open (Electron's isDevToolsOpened doesn't count DevTools in a view of Chord's). */
const windows = new WeakMap<WebContents, { window: BaseWindow; contents: WebContents; close: () => void }>();
/**
 * A page's last DevTools page, closed (its DevTools window's, or its tab's), till it's gone: Electron lets go of DevTools
 * in a view of Chord's only then, and opens no others on the page till then. What waits for it waits for its `destroyed`,
 * which a closed page always sends (Electron's `close()`); if ever one didn't, its DevTools wouldn't open again on that
 * page, as Electron wouldn't open them there either.
 */
const leaving = new WeakMap<WebContents, WebContents>();
/** Pages whose DevTools window opens once the last one's DevTools are gone, and what's inspected then. */
const waitingWindows = new WeakMap<WebContents, { inspect?: { x: number; y: number } }>();

/**
 * Whether a page's DevTools are open: Electron's own, or in a window of Chord's (toggleDevtoolsWindow). `orComing`: or
 * on their way, while the last ones go (a popup kept open for them as you look away; never a page's loads).
 */
export function devtoolsOpen(page: WebContents, orComing = false): boolean {
  return page.isDevToolsOpened() || windows.has(page) || (orComing && waitingWindows.has(page));
}

/** The last DevTools of a page's DevTools window, while they're still there (`leaving`). */
function stillLeaving(page: WebContents): WebContents | undefined {
  const contents = leaving.get(page);
  return contents && !contents.isDestroyed() ? contents : undefined;
}

/**
 * Its DevTools window closed, and its DevTools with it, now (or one on its way, not opened): nothing of that window's
 * closes DevTools opened after it. Their page, while it's still there (closed now or before): DevTools open on the page
 * once that's gone.
 */
export function closeDevtoolsWindow(page: WebContents): WebContents | undefined {
  // One on its way opens no more.
  waitingWindows.delete(page);
  windows.get(page)?.close();
  return stillLeaving(page);
}

/**
 * A page's DevTools in a plain window (DESIGN.md §7.16): Peek's page, a mini window's, a popup's or an extension's
 * window's, opened or closed (F12, Inspect). They load in `session`, Chord's DevTools session, as a tab's do: never
 * the page's own. `inspect`: the element at a point, with them open.
 */

export function toggleDevtoolsWindow(page: WebContents, session: Session, inspect?: { x: number; y: number }): void {
  if (page.isDestroyed()) return;
  const open = windows.get(page);
  if (open && !open.window.isDestroyed()) {
    if (!inspect) return open.close();
    page.inspectElement(inspect.x, inspect.y);
    open.contents.focus();
    return;
  }
  // Its last DevTools window's still going (F12 twice, quickly): these open once those are gone, as a tab's do (DevTools.show).
  // F12 again meanwhile closes them, before they've opened; Inspect shows its element once they are.
  const last = stillLeaving(page);
  if (last) {
    const waiting = waitingWindows.get(page);
    if (waiting) {
      if (inspect) waiting.inspect = inspect;
      else waitingWindows.delete(page);
      return;
    }
    const wait: { inspect?: { x: number; y: number } } = { inspect };
    waitingWindows.set(page, wait);
    last.once('destroyed', () =>
      setImmediate(() => {
        if (waitingWindows.get(page) !== wait) return;
        waitingWindows.delete(page);
        if (!windows.has(page)) toggleDevtoolsWindow(page, session, wait.inspect);
      }),
    );
    return;
  }
  // Electron's own (opened before Chord's could be): DevTools can only show in one place.
  if (page.isDevToolsOpened()) page.closeDevTools();
  const window = ownWindow({ ...WINDOW_SIZE, minWidth: 480, minHeight: 320, title: 'Developer Tools', backgroundColor: backgroundHex() });
  const view = new WebContentsView({ webPreferences: devtoolsPreferences(session) });
  view.setBackgroundColor(backgroundHex());
  window.contentView.addChildView(view);
  const fit = () => {
    if (window.isDestroyed()) return;
    const { width, height } = window.getContentBounds();
    view.setBounds({ x: 0, y: 0, width, height });
  };
  fit();
  window.on('resize', fit);
  const contents = view.webContents;
  let closed = false;
  // Once, whichever comes first: the window closed, or closeDevtoolsWindow.
  const close = () => {
    if (closed) return;
    closed = true;
    if (windows.get(page)?.window === window) windows.delete(page);
    if (!page.isDestroyed()) {
      page.off('destroyed', gone);
      page.off('devtools-closed', gone);
      page.closeDevTools();
    }
    if (!contents.isDestroyed()) {
      leaving.set(page, contents);
      contents.close();
    }
    if (!window.isDestroyed()) window.close();
  };
  const gone = () => close();
  windows.set(page, { window, contents, close });
  keepToDevtools(contents);
  contents.on('page-title-updated', (_event, title) => window.isDestroyed() || window.setTitle(title));
  // Before they've navigated anywhere (Electron's rule): the page loads DevTools into this view.
  page.setDevToolsWebContents(contents);
  page.openDevTools({ mode: 'detach', activate: true });
  page.once('destroyed', gone);
  page.once('devtools-closed', gone);
  contents.once('destroyed', gone);
  window.once('closed', close);
  if (inspect) page.inspectElement(inspect.x, inspect.y);
  contents.focus();
}

/**
 * A tab's DevTools in a window of their own: a 36 px bar (the tab's site,
 * and Dock in the window) above them. The OS's caption controls close it,
 * and the DevTools with it.
 */
class DevtoolsWindow {
  readonly window: BaseWindow;
  readonly bar: WebContentsView;
  /** The bar's page, kept from when it was made (as Entry.contents is: the view forgets it once it's destroyed). */
  readonly barContents: WebContents;
  /** Their DevTools left for the tab's window: closing this one doesn't close them. */
  private released = false;

  constructor(
    private readonly entry: Entry,
    private readonly deps: DevtoolsDeps,
    private readonly onClosed: () => void,
    onToggle: () => void,
  ) {
    const near = deps.nearBounds(entry.nodeId);
    this.window = ownWindow({
      ...WINDOW_SIZE,
      ...this.position(near),
      minWidth: 480,
      minHeight: 320,
      title: this.title(),
      show: false,
      ...miniWindowChromeOptions(),
    });
    this.bar = createUiView(deps.uiSession, 'devtools');
    this.barContents = this.bar.webContents;
    deps.wire(this.barContents, entry.nodeId);
    // ⌘⇧D / Ctrl+Shift+D docks them from the bar too.
    this.barContents.on('before-input-event', (event, input) => {
      if (!isToggleKey(input)) return;
      event.preventDefault();
      onToggle();
    });
    entry.view.setBorderRadius(0);
    this.window.contentView.addChildView(entry.view);
    this.window.contentView.addChildView(this.bar);
    this.layout();
    this.window.on('resize', () => this.layout());
    const onTheme = () => send(this.barContents, 'system:changed', systemInfo());
    nativeTheme.on('updated', onTheme);
    const stopScale = onUiScale(() => {
      if (this.window.isDestroyed()) return;
      if (platform === 'darwin') this.window.setWindowButtonPosition(trafficLightPosition(size.miniBar, 12));
      else this.window.setTitleBarOverlay?.(titleBarOverlay(null, size.miniBar));
      onTheme();
      this.layout();
    });
    this.window.on('closed', () => {
      stopScale();
      nativeTheme.off('updated', onTheme);
      if (!this.barContents.isDestroyed()) this.barContents.close();
      if (!this.released) this.onClosed();
    });
    this.barContents.once('did-finish-load', () => {
      if (this.window.isDestroyed()) return;
      this.push();
      this.window.show();
      if (!entry.contents.isDestroyed()) entry.contents.focus();
    });
  }

  /** Down and right of the tab's window, on its display; on Wayland the compositor decides. */
  private position(near: Rectangle | undefined): { x?: number; y?: number } {
    if (WAYLAND || !near) return {};
    const area = screen.getDisplayMatching(near).workArea;
    const x = Math.min(near.x + WINDOW_OFFSET, area.x + Math.max(0, area.width - WINDOW_SIZE.width));
    const y = Math.min(near.y + WINDOW_OFFSET, area.y + Math.max(0, area.height - WINDOW_SIZE.height));
    return { x: Math.max(area.x, x), y: Math.max(area.y, y) };
  }

  private title(): string {
    const host = this.entry.page.isDestroyed() ? null : hostOf(this.entry.page.getURL());
    return host ? `Developer tools – ${host}` : 'Developer tools';
  }

  private layout(): void {
    if (this.window.isDestroyed()) return;
    const { width, height } = this.window.getContentBounds();
    const bar = Math.round(size.miniBar * uiScale());
    this.bar.setBounds({ x: 0, y: 0, width, height: bar });
    if (this.window.contentView.children.includes(this.entry.view)) this.entry.view.setBounds({ x: 0, y: bar, width, height: Math.max(0, height - bar) });
  }

  /** The page moved on: the bar and the title follow. */
  push(): void {
    if (this.window.isDestroyed()) return;
    this.window.setTitle(this.title());
    send(this.barContents, 'devtools:bar', barState(this.entry.page, this.deps.settings()));
  }

  /** Let their DevTools go (docking, or closing them), then close. */
  release(): void {
    this.released = true;
    if (this.window.isDestroyed()) return;
    if (this.window.contentView.children.includes(this.entry.view)) this.window.contentView.removeChildView(this.entry.view);
    this.window.close();
  }
}

function barState(page: WebContents, settings: DevtoolsSettings): DevtoolsBar {
  const url = page.isDestroyed() ? '' : page.getURL();
  return { host: hostOf(url) ?? url, title: page.isDestroyed() ? '' : page.getTitle(), side: settings.side };
}

export class DevTools {
  private readonly open = new Map<NodeId, Entry>();
  /** Tabs whose DevTools open once their DevTools window's are gone (show), and what's inspected then. */
  private readonly waiting = new Map<NodeId, Waiting>();

  constructor(private readonly deps: DevtoolsDeps) {}

  /** Where a tab's DevTools are, if they're open. */
  placeOf(nodeId: NodeId): DevtoolsPlace | null {
    return this.open.get(nodeId)?.place ?? null;
  }

  /** The window of their own a tab's DevTools are in, if they're in one. */
  windowOf(nodeId: NodeId): BaseWindow | null {
    return this.open.get(nodeId)?.window?.window ?? null;
  }

  /** A tab's DevTools while they're docked: the window lays them out beside its page. */
  dockedView(nodeId: NodeId): WebContentsView | null {
    const entry = this.open.get(nodeId);
    return entry?.place === 'docked' ? entry.view : null;
  }

  /** The tab whose DevTools (or DevTools window's bar) this is. */
  nodeOf(contents: WebContents): NodeId | undefined {
    for (const entry of this.open.values()) if (entry.contents === contents || entry.window?.barContents === contents) return entry.nodeId;
    return undefined;
  }

  /** The tab whose DevTools window has this bar. */
  nodeOfBar(contents: WebContents): NodeId | undefined {
    for (const entry of this.open.values()) if (entry.window?.barContents === contents) return entry.nodeId;
    return undefined;
  }

  /** What a DevTools window's bar shows. */
  barFor(contents: WebContents): DevtoolsBar {
    const entry = this.open.get(this.nodeOfBar(contents) ?? '');
    return entry ? barState(entry.page, this.deps.settings()) : { host: '', title: '', side: this.deps.settings().side };
  }

  /** Open them, or close them if they're open (F12). */
  toggle(nodeId: NodeId): void {
    if (this.open.has(nodeId) || this.waiting.has(nodeId)) this.close(nodeId);
    else this.show(nodeId);
  }

  /** Open a tab's DevTools (docked, or in a window, as last chosen), or bring them forward. */
  show(nodeId: NodeId, place: DevtoolsPlace = this.deps.settings().window ? 'window' : 'docked'): boolean {
    const existing = this.open.get(nodeId);
    if (existing) {
      this.focus(existing);
      return true;
    }
    // On their way already (below).
    if (this.waiting.has(nodeId)) return true;
    if (place === 'window' && this.deps.quitting?.()) return false;
    const page = this.deps.page(nodeId);
    if (!page || page.isDestroyed()) return false;
    // Its DevTools window (opened while the page was Peek's or a mini window's): DevTools can only show in one place.
    // These open once those are gone.
    const closing = closeDevtoolsWindow(page);
    if (closing) {
      const waiting: Waiting = {};
      this.waiting.set(nodeId, waiting);
      closing.once('destroyed', () =>
        setImmediate(() => {
          if (this.waiting.get(nodeId) !== waiting) return;
          this.waiting.delete(nodeId);
          if (this.show(nodeId, place) && waiting.inspect) this.inspect(nodeId, waiting.inspect.x, waiting.inspect.y);
        }),
      );
      return true;
    }
    if (page.isDevToolsOpened()) page.closeDevTools();
    const view = new WebContentsView({ webPreferences: devtoolsPreferences(this.deps.sessionFor(nodeId)) });
    // Chord's own background while DevTools load, rather than white.
    view.setBackgroundColor(backgroundHex());
    view.setBorderRadius(frameRadius[platform]);
    const contents = view.webContents;
    // Links they open come through the page (devtools-open-url).
    keepToDevtools(contents);
    // Before they've navigated anywhere (Electron's rule): the page loads DevTools into this view.
    page.setDevToolsWebContents(contents);
    page.openDevTools({ mode: 'detach', activate: false });
    const entry: Entry = { nodeId, page, view, contents, place, window: null, unwatch: () => {} };
    entry.unwatch = this.watch(entry);
    this.open.set(nodeId, entry);
    this.deps.wire(contents, nodeId);
    if (place === 'window') entry.window = this.windowFor(entry);
    this.deps.changed(nodeId, place);
    this.focus(entry);
    return true;
  }

  /** Close a tab's DevTools: their view goes, and their window if they have one. */
  close(nodeId: NodeId): void {
    this.waiting.delete(nodeId);
    const entry = this.open.get(nodeId);
    if (!entry) return;
    this.open.delete(nodeId);
    entry.unwatch();
    entry.window?.release();
    entry.window = null;
    // Out of the window that showed them first, then gone.
    this.deps.changed(nodeId, null);
    if (!entry.page.isDestroyed()) entry.page.closeDevTools();
    if (!entry.contents.isDestroyed()) {
      // Opened again before these are gone, they wait for them (show), as after a DevTools window.
      if (!entry.page.isDestroyed()) leaving.set(entry.page, entry.contents);
      entry.contents.close();
    }
  }

  /** Into a window of their own, as they are (nothing reloads); the next ones open there too. */
  popOut(nodeId: NodeId): void {
    if (this.deps.quitting?.()) return;
    const entry = this.open.get(nodeId);
    if (!entry || entry.place === 'window') return;
    entry.place = 'window';
    // Out of the tab's window first: a view has one parent.
    this.deps.changed(nodeId, 'window');
    entry.window = this.windowFor(entry);
    this.deps.remember({ window: true });
  }

  /** Back beside the page, as they are; the next ones open docked too. `reveal`: bring the tab forward so they show. */
  dock(nodeId: NodeId, reveal = false): void {
    const entry = this.open.get(nodeId);
    if (!entry || entry.place === 'docked') return;
    entry.place = 'docked';
    const window = entry.window;
    entry.window = null;
    window?.release();
    entry.view.setBorderRadius(frameRadius[platform]);
    this.deps.remember({ window: false });
    if (reveal) this.deps.reveal(nodeId);
    this.deps.changed(nodeId, 'docked');
    this.focus(entry);
  }

  /** ⌘⇧D / Ctrl+Shift+D, or Pop out and Dock: whichever they aren't. */
  toggleWindow(nodeId: NodeId, reveal = false): void {
    const place = this.placeOf(nodeId);
    if (place === 'docked') this.popOut(nodeId);
    else if (place === 'window') this.dock(nodeId, reveal);
  }

  /** Inspect: the element at a point in the page, with DevTools open (and opened, if they weren't). */
  inspect(nodeId: NodeId, x: number, y: number): void {
    if (!this.show(nodeId)) return;
    const entry = this.open.get(nodeId);
    // Still on their way (show): the element is shown once they're open.
    if (!entry) {
      const waiting = this.waiting.get(nodeId);
      if (waiting) waiting.inspect = { x, y };
      return;
    }
    if (!entry.page.isDestroyed()) entry.page.inspectElement(x, y);
    this.focus(entry);
  }

  /** Every DevTools window's bar says which side docking puts them on. */
  settingsChanged(): void {
    for (const entry of this.open.values()) entry.window?.push();
  }

  private focus(entry: Entry): void {
    if (entry.contents.isDestroyed()) return;
    if (entry.window && !entry.window.window.isDestroyed()) entry.window.window.focus();
    entry.contents.focus();
  }

  private windowFor(entry: Entry): DevtoolsWindow {
    return new DevtoolsWindow(
      entry,
      this.deps,
      () => {
        // Closed with the OS's caption control: the DevTools close with it.
        if (this.open.get(entry.nodeId) === entry) {
          entry.window = null;
          this.close(entry.nodeId);
        }
      },
      () => this.dock(entry.nodeId, true),
    );
  }

  /** What ends a tab's DevTools (their page going, their own renderer failing), and what they ask of Chord. */
  private watch(entry: Entry): () => void {
    const { page, nodeId } = entry;
    const contents = entry.contents;
    const gone = () => {
      if (this.open.get(nodeId) === entry) this.close(nodeId);
    };
    const failed = (_event: Electron.Event, details: Electron.RenderProcessGoneDetails) => {
      if (details.reason !== 'clean-exit') gone();
    };
    const openUrl = (_event: Electron.Event, url: string) => this.deps.openUrl(nodeId, url);
    const moved = () => entry.window?.push();
    const toggle = (event: Electron.Event, input: Electron.Input) => {
      if (!isToggleKey(input)) return;
      event.preventDefault();
      // An agent's key (control/input.ts) never opens DevTools: stopped, not toggled.
      if (isAgentInput(contents)) return;
      this.toggleWindow(nodeId, true);
    };
    page.once('destroyed', gone);
    page.on('devtools-open-url', openUrl);
    page.on('page-title-updated', moved);
    page.on('did-navigate', moved);
    page.on('did-navigate-in-page', moved);
    contents.once('destroyed', gone);
    contents.on('render-process-gone', failed);
    contents.on('before-input-event', toggle);
    return () => {
      page.off('destroyed', gone);
      page.off('devtools-open-url', openUrl);
      page.off('page-title-updated', moved);
      page.off('did-navigate', moved);
      page.off('did-navigate-in-page', moved);
      if (contents.isDestroyed()) return;
      contents.off('destroyed', gone);
      contents.off('render-process-gone', failed);
      contents.off('before-input-event', toggle);
    };
  }
}
