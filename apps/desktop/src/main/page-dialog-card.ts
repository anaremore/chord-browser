/**
 * The card over a page that asks something (#240; main/page-dialogs.ts): a view of Chord's own, in the page's window,
 * just above the page's view and exactly its size. It dims that page alone, takes its clicks, and nothing the page draws
 * is ever over it. The window that shows the page places it (AppWindow.placeCards, a mini window's, or here for a popup's
 * own window), so it's off screen with its page and back with it.
 *
 * Never a child of the page's view: Electron (45) draws those behind the page, though the view says it's visible and a
 * debugger's page says the same. page-dialogs.spec.ts looks at the screen itself.
 *
 * The keyboard goes to the card where the page had it, or where nothing of yours does, and to the page with the answer:
 * a page never takes it from the sidebar, the command bar or another page. In a Chord window the window settles that
 * (AppWindow.settleKeys); a card in a window of the page's own (a mini window's, a popup's) sees to it here.
 */
import type { PageDialogState } from '@chord/ipc';
import { nativeTheme, View, type BrowserWindow, type Session, type WebContents, type WebContentsView } from 'electron';
import { send } from './ipc';
import type { DialogCard } from './page-dialogs';
import { onUiScale, systemInfo } from './platform';
import { pageOf } from './view-page';
import { createUiView, putCardOn, takeCardOff, type AppWindow } from './window';
import { isShortcut } from './window-keyboard';

/** How often a card that shows looks whether its page was given the keyboard. */
const KEYS_MS = 80;

export interface DialogCardDeps {
  uiSession: Session;
  /** The window that shows the page places its card, or takes it off: it asks `over`. */
  place(contents: WebContents): void;
  /** Settles the keyboard of the Chord window that shows this page; false in a window of the page's own. */
  settle(contents: WebContents): boolean;
  /** Whether something is over this page's card (#797): it takes no key and no click, and isn't armed. */
  waits(contents: WebContents): boolean;
  /** A mouse button went down on this page's card. */
  pressed(contents: WebContents, card: WebContents): void;
  stateFor(contents: WebContents | undefined): Omit<PageDialogState, 'shown'>;
  /** Keys and right-click, as Chord's other views have. */
  wire(card: WebContents): void;
}

/** What a card asks of the Chord window that shows its page: nothing, for a mini window's page or a popup's. */
export const windowCardDeps = (windowFor: (contents: WebContents) => AppWindow | undefined): Pick<DialogCardDeps, 'settle' | 'waits' | 'pressed'> => ({
  settle: (contents) => {
    const w = windowFor(contents);
    w?.settleKeys();
    return Boolean(w);
  },
  waits: (contents) => Boolean(windowFor(contents)?.cardWaits(contents)),
  pressed: (contents, card) => windowFor(contents)?.cardPressed(contents, card),
});

export class PageDialogCards {
  /** Each card's own page: what it may see and answer. */
  private readonly pages = new WeakMap<WebContents, WebContents>();
  /** Each card's time on screen, by its number (the first is 1); none while it's off. OK waits its moment from each. */
  private readonly onScreen = new WeakMap<WebContents, number>();
  /** The cards that show, by their page. */
  private readonly shown = new Map<WebContents, WebContentsView>();
  /** Each page's card's own look at whether it's on screen with nothing over it. */
  private readonly looks = new WeakMap<WebContents, () => void>();

  constructor(private readonly deps: DialogCardDeps) {}

  /** The page this card is over. */
  pageOf(card: WebContents): WebContents | undefined {
    return this.pages.get(card);
  }

  /** The card that shows over this page. */
  over(contents: WebContents): WebContentsView | null {
    return this.shown.get(contents) ?? null;
  }

  /**
   * Whether this card may be answered now: not with something over it (#797). Asked of main too, since a finger's tap and
   * a screen reader's press come by neither listener below.
   */
  mayAnswer(card: WebContents): boolean {
    const contents = this.pages.get(card);
    return Boolean(contents) && !this.deps.waits(contents!);
  }

  /**
   * What's over this page's card may have changed (AppWindow). The card looks at once: covered and free again between
   * two of its own looks, OK would never wait its moment anew.
   */
  look(contents: WebContents): void {
    if (this.shown.has(contents)) this.looks.get(contents)?.();
  }

  /** What this card shows: its own page's question. */
  stateOf(card: WebContents): PageDialogState {
    return { ...this.deps.stateFor(this.pages.get(card)), shown: this.onScreen.get(card) ?? 0 };
  }

  create(contents: WebContents): DialogCard {
    const view = createUiView(this.deps.uiSession, 'dialog');
    const card = view.webContents;
    this.pages.set(card, contents);
    this.deps.wire(card);
    // Nobody answers a card they can't see: with something over it, no key and no click reaches it, however it got the
    // keyboard. Chord's shortcuts, which have a modifier or are function keys, go on. Nor does an Esc that's still held
    // from closing what was over it: only a press of its own cancels.
    card.on('before-input-event', (event, input) => {
      if ((input.key === 'Escape' && input.isAutoRepeat) || (this.deps.waits(contents) && !isShortcut(input))) event.preventDefault();
    });
    card.on('before-mouse-event', (event, mouse) => {
      if (this.deps.waits(contents)) event.preventDefault();
      if (mouse.type === 'mouseDown') this.deps.pressed(contents, card);
    });
    view.setVisible(false);
    const shown = () => this.shown.get(contents) === view && Boolean(pageOf(view));
    const update = () => {
      if (pageOf(view)) send(card, 'dialog:state', this.stateOf(card));
    };
    let times = 0;
    /**
     * It came on screen, or went (with its tab, by its window's own placing, or under something): told both, so OK is off
     * as it goes, and waits its moment as it's back.
     */
    const look = () => {
      const now = Boolean(pageOf(view)) && view.getVisible() && !this.deps.waits(contents);
      if (now === this.onScreen.has(card)) return;
      if (now) this.onScreen.set(card, ++times);
      else this.onScreen.delete(card);
      update();
    };
    this.looks.set(contents, look);
    /**
     * The page is given the keyboard while its card is up (its tab comes back, its window, the command bar closes), or
     * nobody you see has it (a view of Chord's out of sight, as the window starts): the card takes it. Looked at, not heard: a page whose script waits never says `focus` (measured, Electron 45.6, X11).
     */
    let watch: ReturnType<typeof setInterval> | undefined;
    const takeKeys = () => {
      look();
      if (pageOf(view) && view.getVisible() && !contents.isDestroyed()) give(card, () => contents.isFocused() && !this.deps.waits(contents));
    };
    /** A Chord window settles its own keyboard. In a window of the page's own, `to` takes it here, `when` it should. */
    const give = (to: WebContents, when: () => boolean) => {
      if (!this.deps.settle(contents) && when()) to.focus();
    };
    const system = () => send(pageOf(view), 'system:changed', systemInfo());
    nativeTheme.on('updated', system);
    const stopScale = onUiScale(system);
    const off = () => {
      if (this.shown.get(contents) !== view) return;
      clearInterval(watch);
      const gone = contents.isDestroyed();
      // In a window of the page's own, the keyboard the card or its page had is the page's.
      const had = !gone && (Boolean(pageOf(view)?.isFocused()) || contents.isFocused());
      this.shown.delete(contents);
      // Before its view goes, and after: taking a view off gives the keyboard to the window's first.
      if (!gone) give(contents, () => had);
      this.deps.place(contents);
      if (!contents.isDestroyed()) give(contents, () => had);
      look();
    };
    return {
      update,
      show: () => {
        if (shown() || !pageOf(view) || contents.isDestroyed()) return;
        // Asked first: a popup's page view moves as its first card is placed, and the keyboard leaves it.
        const had = contents.isFocused();
        this.shown.set(contents, view);
        this.deps.place(contents);
        look();
        give(card, () => had && view.getVisible() && !this.deps.waits(contents));
        clearInterval(watch);
        watch = setInterval(takeKeys, KEYS_MS);
      },
      hide: off,
      close: () => {
        off();
        nativeTheme.off('updated', system);
        stopScale();
        pageOf(view)?.close();
      },
    };
  }
}

/** Popup windows whose page asked something: the page's view in a root of its own, so the card can be its neighbor. */
const popupRoots = new WeakMap<BrowserWindow, { root: View; page: View; card: WebContentsView | null }>();

/**
 * A popup's own window (`window.open` with a size) is all page: Electron makes the page's view the window's whole
 * content. The first time it asks, that view moves into a plain one with room for the card.
 */
export function placePopupCard(popup: BrowserWindow, card: WebContentsView | null): void {
  if (popup.isDestroyed()) return;
  let own = popupRoots.get(popup);
  if (!own) {
    if (!card) return;
    const page = popup.contentView;
    const root = new View();
    popup.setContentView(root);
    root.addChildView(page);
    const made = { root, page, card: null as WebContentsView | null };
    own = made;
    popupRoots.set(popup, made);
    const layout = () => {
      const { width, height } = popup.getContentBounds();
      page.setBounds({ x: 0, y: 0, width, height });
      if (made.card) putCardOn(root, page, made.card, 0);
    };
    popup.on('resize', layout);
    layout();
  }
  if (own.card && own.card !== card) takeCardOff(own.root, own.card);
  own.card = card;
  if (card) putCardOn(own.root, own.page, card, 0);
}
