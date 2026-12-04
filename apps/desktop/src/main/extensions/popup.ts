/**
 * An extension's popup (ARCHITECTURE.md §12): a view on the extension's
 * profile session, floating under its button and sized to its page, as
 * Chrome sizes popups (25×25 to 800×600). Only the popup's own rectangle
 * covers the window, so the rest of Chord stays clickable. It closes on Esc,
 * when focus moves elsewhere in Chord, and when the window's page or layout
 * changes. Focus leaving Chord entirely (to copy a code from another app)
 * keeps it open.
 */
import type { Rect } from '@chord/ipc';
import { durations, radius } from '@chord/tokens';
import { WebContentsView, type Session, type WebContents } from 'electron';
import { uiScale } from '../platform';
import { toWindowRect, type AppWindow, type FloatingView } from '../window';
import { POPUP_MAX, popupPosition, popupSize } from './geometry';
import { openableFrom } from './links';
import { parseSizeMessage, SIZER_SCRIPT, SIZER_WORLD } from './sizer';
import { onlyOwnLoads } from '../own-loads';
import { pageOf } from '../view-page';

export interface ExtensionPopupOptions {
  extensionId: string;
  session: Session;
  url: string;
  /** The button it came from (window coordinates), or null to hang from the frame's top-right. */
  anchor: Rect | null;
  /** Links the popup opens go to tabs. */
  openTab(url: string): void;
  onClosed(reason: 'blur' | 'other'): void;
  /** Its page is made: what it asks is Chord's card over it (page-dialogs.ts). */
  made(contents: WebContents): void;
  /** Whether that card has the keyboard. */
  cardHasKeys(): boolean;
  /** What its first load waits for in its session (its proxy, its chord's ad-blocking rules; tabs.ts' whenProxied). */
  proxyReady?(session: Session): Promise<void> | null;
}

/** What its page asks needs this much room (PageDialogCard, a `prompt` with all it can have), at the interface's own size: a smaller popup grows while it asks. */
const ASKING = { width: 340, height: 280 } as const;

/** How far outside the window a popup waits while it measures itself. */
const OFFSTAGE_GAP = 100;

export class ExtensionPopup implements FloatingView {
  readonly view: WebContentsView;
  readonly extensionId: string;
  private closed = false;
  private shown = false;
  /** Its page's own, once it has said it. */
  private size: { width: number; height: number } | null = null;
  private asking = false;
  private showTimer: ReturnType<typeof setTimeout> | undefined;
  private roomTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly host: AppWindow,
    private readonly options: ExtensionPopupOptions,
  ) {
    this.extensionId = options.extensionId;
    this.view = new WebContentsView({
      webPreferences: {
        session: options.session,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
      },
    });
    this.view.setBorderRadius(radius.md);
    // Chrome's popups are white until the page paints its own background.
    this.view.setBackgroundColor('#ffffff');
    // Until the page has reported its size, it lays out at full size just
    // outside the window, where it can't be seen (a hidden view wouldn't lay out).
    this.view.setBounds({ x: -POPUP_MAX.width - OFFSTAGE_GAP, y: 0, ...POPUP_MAX });
    host.showFloating(this);

    const contents = this.view.webContents;
    // No other extension sends it anywhere (own-loads.ts).
    onlyOwnLoads(contents, { on: () => !contents.isDevToolsOpened() });
    options.made(contents);
    // A popup closes as you look away, and asks nothing about what's in it: nor does its page as it goes elsewhere by itself.
    contents.on('will-prevent-unload', (event) => event.preventDefault());
    // The page's size, from the sizer in Chord's own isolated world (see sizer.ts for why).
    contents.on('dom-ready', () => {
      void contents.executeJavaScriptInIsolatedWorld(SIZER_WORLD, [{ code: SIZER_SCRIPT }]).catch(() => undefined);
    });
    contents.on('console-message', (details) => {
      // A size can still arrive after the window has gone (Chord quit with the popup open).
      if (this.closed || this.host.window.isDestroyed()) return;
      if (details.level !== 'debug' || details.frame !== contents.mainFrame) return;
      const reported = parseSizeMessage(details.message);
      if (!reported) return;
      this.size = popupSize(reported, this.host.frameBounds);
      this.show();
    });
    // A page that never reports a size still appears, at full size.
    contents.once('did-finish-load', () => {
      this.showTimer = setTimeout(() => {
        this.size ??= { ...POPUP_MAX };
        this.show();
      }, 600);
    });
    contents.on('blur', () => this.lostKeys());
    contents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') {
        event.preventDefault();
        // Held since it was the card's: one press closes one of them.
        if (!input.isAutoRepeat) this.close();
      }
    });
    // window.close() from the popup's page.
    contents.on('close' as 'destroyed', () => this.close());
    contents.once('destroyed', () => this.close());
    // Links open as tabs; the popup itself stays on the extension's own pages.
    contents.setWindowOpenHandler(({ url }) => {
      const openable = openableFrom(contents, url);
      if (openable) options.openTab(openable);
      return { action: 'deny' };
    });
    contents.on('will-navigate', (event, url) => {
      if (!url.startsWith(`chrome-extension://${options.extensionId}/`)) {
        event.preventDefault();
        if (/^https?:/i.test(url)) options.openTab(url);
      }
    });
    // Its session's pages wait until it's ready (its proxy, its chord's ad-blocking rules); so does this one, asked again
    // as each wait ends, and never into a popup closed meanwhile (#287).
    // A wait that rejects is over (#299): asked again, a source answering that same wait isn't waited on.
    const load = (failed?: Promise<void>): void => {
      if (this.closed || contents.isDestroyed()) return;
      const asked = options.proxyReady?.(options.session) ?? null;
      const pending = asked === failed ? null : asked;
      if (pending)
        pending.then(
          () => load(),
          () => load(pending),
        );
      else void contents.loadURL(options.url).catch(() => this.close());
    };
    load();
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /**
   * The keyboard left its page, or the card over it. Focus moved within Chord (a click on the sidebar or the page): close.
   * Focus left Chord (another app): stay, so a code can be copied in. Open devtools also keep it, and that card does.
   * Decided a turn later: a closing window (Chord quitting) blurs its views while it takes
   * them down, and taking the popup out of the window in the middle of that crashes Chromium.
   */
  lostKeys(): void {
    const contents = this.view.webContents;
    setImmediate(() => {
      if (this.closed || this.host.window.isDestroyed() || contents.isDestroyed() || contents.isFocused() || this.options.cardHasKeys()) return;
      if (this.host.window.isFocused() && !contents.isDevToolsOpened()) this.close('blur');
    });
  }

  /** Its page waits for your answer, or doesn't any more. One that asks as it loads, before it could say its size, shows for that. */
  asks(asking: boolean): void {
    clearTimeout(this.roomTimer);
    const now = () => {
      this.asking = asking;
      if (asking) this.show();
      else this.place();
    };
    // Answered, it keeps its room a moment: a double click's second press would land on the page behind it.
    if (asking) now();
    else this.roomTimer = setTimeout(now, durations.promptInputDelay);
  }

  private place(): void {
    const own = this.size;
    // No size yet, and nothing asked any more: it stays as it is until its page says one, in a moment.
    if (this.closed || this.host.window.isDestroyed() || !(own || this.asking)) return;
    const anchor = this.options.anchor && toWindowRect(this.options.anchor);
    const room = this.asking ? { width: Math.max(own?.width ?? 0, ASKING.width * uiScale()), height: Math.max(own?.height ?? 0, ASKING.height * uiScale()) } : own!;
    const size = popupSize(room, this.host.frameBounds);
    const { x, y } = popupPosition(size, anchor, this.host.frameBounds);
    this.view.setBounds({ x, y, ...size });
    this.host.placeCards();
  }

  /** Move into place at the measured size (again whenever the page's size changes). */
  private show(): void {
    if (this.closed) return;
    clearTimeout(this.showTimer);
    this.place();
    if (this.shown) return;
    this.shown = true;
    pageOf(this.view)?.focus();
  }

  close(reason: 'blur' | 'other' = 'other'): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.showTimer);
    clearTimeout(this.roomTimer);
    this.host.releaseFloating(this);
    const contents = pageOf(this.view);
    if (contents) {
      if (contents.isDevToolsOpened()) contents.closeDevTools();
      contents.close();
    }
    this.options.onClosed(reason);
  }
}
