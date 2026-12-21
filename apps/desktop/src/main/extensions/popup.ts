/**
 * An extension's popup (ARCHITECTURE.md §12): a view on the extension's
 * profile session, floating under its button and sized to its page, as
 * Chrome sizes popups (25×25 to 800×600). Only the popup's own rectangle
 * covers the window, so the rest of Chord stays clickable. It closes on Esc,
 * when focus moves elsewhere in Chord, and when the window's page or layout
 * changes; while it still loads, also as you go elsewhere, as a box asks, and
 * as its window goes behind. Focus leaving Chord entirely (to copy a code from another app)
 * keeps it open.
 */
import type { Rect } from '@chord/ipc';
import { durations, radius } from '@chord/tokens';
import { BaseWindow, webContents, WebContentsView, type Event, type MouseInputEvent, type Session, type WebContents } from 'electron';
import { uiScale } from '../platform';
import { toWindowRect, type AppWindow, type FloatingView } from '../window';
import { POPUP_MAX, popupPosition, popupSize } from './geometry';
import { openableFrom } from './links';
import { framesReaching, hasOpaqueFrame, isExtensionAddress } from './opened-by';
import { parseSizeMessage, SIZER_SCRIPT, SIZER_WORLD } from './sizer';
import { whileRunning } from './stuck';
import { onlyOwnLoads } from '../own-loads';
import { isAgentInput } from '../control/input';
import { pageOf } from '../view-page';
import { closeDevtoolsWindow, devtoolsOpen } from '../devtools';

export interface ExtensionPopupOptions {
  extensionId: string;
  session: Session;
  url: string;
  /** The button it came from (window coordinates), or null to hang from the frame's top-right. */
  anchor: Rect | null;
  /** Links the popup opens go to tabs. */
  openTab(url: string): void;
  /** Adopt a window opened while the popup has a sandboxed frame (#946), keeping its sandbox flags as a tab. */
  adoptTab?(url: string, guest: WebContents): WebContents;
  onClosed(reason: 'blur' | 'other'): void;
  /** Its page is made: what it asks is Chord's card over it (page-dialogs.ts). */
  made(contents: WebContents): void;
  /** Whether that card has the keyboard. */
  cardHasKeys(): boolean;
  /** What its first load waits for in its session (its proxy, its chord's ad-blocking rules; tabs.ts' whenProxied). */
  proxyReady?(session: Session): Promise<void> | null;
  /** It's being loaded, `came` once it's there. True: the extension was stuck and isn't now, and it can be loaded again (stuck.ts). Never rejects. */
  freeIfStuck(came: () => boolean): Promise<boolean>;
  /** Whether the extension's process has been ended for being stuck, which refuses what was being loaded in it. */
  wasEnded(): boolean;
  /** It was stuck, and still doesn't come. */
  stillStuck(): void;
}

/** What its page asks needs this much room (PageDialogCard, a `prompt` with all it can have), at the interface's own size: a smaller popup grows while it asks. */
const ASKING = { width: 340, height: 280 } as const;

/** One whose process was ended for being stuck, how long its page is given to come then. */
const AGAIN_MS = 10_000;
/** How many waits of AGAIN_MS in which Chord hardly ran before it's said all the same: each is five late steps, so a few seconds at least. */
const STARVED_ROUNDS = 6;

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
  /** What had the keyboard as its button was pressed. */
  private readonly from: WebContents | null;
  /** Stops hearing presses meant for something else while it's still coming. */
  private readonly unheard: (() => void)[] = [];
  private showTimer: ReturnType<typeof setTimeout> | undefined;
  private roomTimer: ReturnType<typeof setTimeout> | undefined;
  /** Its page is asked for a second time. */
  private again = false;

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
        // Its frames get the extension's APIs, and their checks, as its page does (#922).
        nodeIntegrationInSubFrames: true,
        // It takes the keyboard as it's shown, and not before: it may not be wanted any more by then.
        focusOnNavigation: false,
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
    const say = (what: string): void => void ((globalThis as unknown as { popupTrace?: string[] }).popupTrace ??= []).push(`${Date.now()} popup: ${what}`);
    say(`made, focused ${webContents.getFocusedWebContents()?.getURL()}, front ${BaseWindow.getFocusedWindow()?.id}`);
    for (const e of ['did-start-loading', 'did-start-navigation', 'did-navigate', 'dom-ready', 'did-finish-load', 'did-fail-load', 'render-process-gone', 'destroyed', 'focus', 'blur']) contents.on(e as 'dom-ready', () => say(e));
    // Until it's shown, a press anywhere else in the window says what it says once it is: you've moved on (#413). One in a page that
    // hadn't the keyboard moves it there, which `show` sees.
    this.from = webContents.getFocusedWebContents();
    for (const at of new Set([pageOf(host.shell), this.from])) {
      if (!at) continue;
      // Never the assistant's or an agent's, acting in your page.
      const pressed = (_event: Event, mouse: MouseInputEvent): void => {
        if (mouse.type === 'mouseDown' && !isAgentInput(at)) this.close('blur');
      };
      at.on('before-mouse-event', pressed);
      this.unheard.push(() => {
        if (!at.isDestroyed()) at.off('before-mouse-event', pressed);
      });
    }
    // No other extension sends it anywhere (own-loads.ts).
    onlyOwnLoads(contents, { on: () => !devtoolsOpen(contents) });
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
    // Links open as tabs; the popup itself stays on the extension's own pages. A sandboxed frame's open keeps its sandbox
    // (#946), and a website's frame inside the popup may open only what web_accessible_resources lets it (#954).
    contents.setWindowOpenHandler(({ url }) => {
      const openable = openableFrom(contents, url);
      if (!openable) return { action: 'deny' };
      const reach = isExtensionAddress(openable) ? framesReaching(contents, openable) : 'all';
      if (reach === 'none') return { action: 'deny' };
      if (hasOpaqueFrame(contents) || reach !== 'all') {
        if (!options.adoptTab) return { action: 'deny' };
        return {
          action: 'allow',
          outlivesOpener: true,
          overrideBrowserWindowOptions: {
            show: false,
            webPreferences: { session: options.session, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, nodeIntegrationInSubFrames: true },
          },
          createWindow: (o) => options.adoptTab!(openable, (o as { webContents: WebContents }).webContents),
        };
      }
      options.openTab(openable);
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
      else this.ask(contents, load);
    };
    load();
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /**
   * Its page, asked for; and once more, by `load`, if the extension was stuck and has been got going. What's known of it is each
   * try's own: the first is refused as its process is ended, and that can be heard after the second has begun.
   */
  private ask(contents: WebContents, load: () => void): void {
    const first = !this.again;
    let came = false;
    let refused = false;
    let was: boolean | undefined;
    // Its process was ended at an earlier press: a refusal now is an answer, and only no page at all is said to be stuck.
    const endedBefore = this.options.wasEnded();
    /** One whose process was ended has that long to come. No more is done for it then, so it's said. */
    const say = (): void => {
      this.close();
      this.options.stillStuck();
    };
    const arrived = (): void => void (came = true);
    contents.once('did-navigate', arrived);
    ((globalThis as unknown as { popupTrace?: string[] }).popupTrace ??= []).push(`${Date.now()} popup: asked for its page`);
    contents.loadURL(this.options.url).catch(() => {
      refused = true;
      // Closing refuses it too. That says nothing of the extension, which is got going for the next press.
      if (this.closed) return;
      // Its process was ended for being stuck at this press: what comes of that is below, or, if that's been heard already and
      // nothing came of it, it's said now. The same either way round.
      if (first && !endedBefore && this.options.wasEnded()) {
        if (was === false) say();
        return;
      }
      came = true;
      this.close();
    });
    const orSay = async (): Promise<void> => {
      // A computer that gives Chord no time again and again (a sleep is one break, and the wait just starts again): said all the
      // same, so the popup isn't left open and empty for good.
      for (let starved = 0; !(await whileRunning(AGAIN_MS, () => came || this.closed)); ) {
        if (came || this.closed) return;
        if (++starved === STARVED_ROUNDS) break;
      }
      say();
    };
    if (!first) return void orSay();
    void this.options.freeIfStuck(() => came).then((yes) => {
      was = yes;
      // It came meanwhile: one that joined a look, after the process was ended.
      if (came || this.closed || contents.isDestroyed()) return;
      if (yes) {
        this.again = true;
        contents.off('did-navigate', arrived);
        load();
      } else if (this.options.wasEnded()) {
        // Its process was told to end at this press, and the rest didn't happen (it wasn't heard to, it was taken out): it's said.
        // Refused at a later press, it was closed as it was refused.
        if (refused && !endedBefore) say();
        else if (!refused) void orSay();
      } else if (refused) this.close();
    });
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
      if ((this.host.window.isFocused() || BaseWindow.getFocusedWindow() !== null) && !devtoolsOpen(contents, true)) this.close('blur');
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

  /**
   * Whether you've moved on since its button was pressed: to another of Chord's windows, or to something else in this one that had
   * no keyboard then. The sidebar counts only if the press didn't come from there: a click on the button gives it the keyboard on
   * every platform, and a shortcut from a page doesn't. What you type where the keyboard was isn't seen: that's where it was when
   * you asked for the popup.
   */
  private movedOn(): boolean {
    const front = BaseWindow.getFocusedWindow();
    if (front && front !== this.host.window) return true;
    if (!front) return false;
    const now = webContents.getFocusedWebContents();
    // A card the page it came from put up meanwhile has the keyboard in its place: that's not you (a press on it still is, window.ts' cardPressed).
    const card = this.from ? pageOf(this.host.cardOver?.(this.from)) : null;
    // Nor is Chord's card over it, with what its page asks: that's the popup's own (#750).
    return Boolean(now && now !== this.from && now !== pageOf(this.view) && now !== card && !this.options.cardHasKeys());
  }

  /** Move into place at the measured size (again whenever the page's size changes). */
  private show(): void {
    if (this.closed) return;
    // One shown for what its page asks before it said its size still gets one, if it never does: the timer can grow it to full size
    // while it asks, as a size it said then would.
    if (this.size) clearTimeout(this.showTimer);
    if (!this.shown && this.movedOn()) return this.close('blur');
    this.place();
    // Shown already: it has moved, and the cards are placed again (#797).
    if (this.shown) return this.host.popupShown(false);
    this.shown = true;
    if (this.host.window.isFocused()) return this.takeKeyboard();
    this.host.popupShown(false);
    // Its window behind as it shows: shown, as one already shown stays, but the keyboard isn't taken from the app in front. It is
    // once you're back in this window, unless you've moved on by then. A press there meanwhile still closes it, as until now.
    // Only one asked for while the window was behind gets here: one whose window goes behind as it loads is closed by the
    // window (window-keyboard.ts' leaveLoadingPopup), which wins.
    const back = (): void => {
      if (this.closed) return;
      if (this.movedOn()) this.close('blur');
      // Back by its card, which keeps the keyboard till it's answered; the popup hears no press elsewhere from here, as it would have it.
      else if (this.options.cardHasKeys()) for (const stop of this.unheard.splice(0)) stop();
      else this.takeKeyboard();
    };
    const win = this.host.window;
    win.once('focus', back);
    this.unheard.push(() => void (win.isDestroyed() || win.off('focus', back)));
  }

  /** It has the keyboard now, and hears no press elsewhere any more: its own losing the keyboard says that from here. */
  private takeKeyboard(): void {
    for (const stop of this.unheard.splice(0)) stop();
    // Through the window: a page's card over it keeps the keyboard (#797).
    this.host.popupShown(true);
  }

  close(reason: 'blur' | 'other' = 'other'): void {
    if (this.closed) return;
    this.closed = true;
    ((globalThis as unknown as { popupTrace?: string[] }).popupTrace ??= []).push(`${Date.now()} popup: closed (${reason}) shown ${this.shown} ${new Error().stack?.split('\n').slice(2, 7).join(' < ')}`);
    for (const stop of this.unheard.splice(0)) stop();
    clearTimeout(this.showTimer);
    clearTimeout(this.roomTimer);
    this.host.releaseFloating(this);
    const contents = pageOf(this.view);
    if (contents) {
      closeDevtoolsWindow(contents);
      if (contents.isDevToolsOpened()) contents.closeDevTools();
      contents.close();
    }
    this.options.onClosed(reason);
  }
}
