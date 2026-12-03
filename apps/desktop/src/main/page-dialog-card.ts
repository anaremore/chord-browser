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
 * a page never takes it from the sidebar, the command bar or another page.
 */
import type { PageDialogState } from '@chord/ipc';
import { nativeTheme, View, type BrowserWindow, type Session, type WebContents, type WebContentsView } from 'electron';
import { send } from './ipc';
import type { DialogCard } from './page-dialogs';
import { onUiScale, systemInfo } from './platform';
import { pageOf } from './view-page';
import { createUiView, putCardOn, takeCardOff } from './window';

/** How often a card that shows looks whether its page was given the keyboard. */
const KEYS_MS = 80;

export interface DialogCardDeps {
  uiSession: Session;
  /** The window that shows the page places its card, or takes it off: it asks `over`. */
  place(contents: WebContents): void;
  /** Whether the card may take the keyboard: the page has it, or you're on that page and typing nowhere else. */
  mayTakeKeys(contents: WebContents): boolean;
  stateFor(contents: WebContents): PageDialogState;
  /** Keys and right-click, as Chord's other views have. */
  wire(card: WebContents): void;
}

export class PageDialogCards {
  /** Each card's own page: what it may see and answer. */
  private readonly pages = new WeakMap<WebContents, WebContents>();
  /** The cards that show, by their page. */
  private readonly shown = new Map<WebContents, WebContentsView>();

  constructor(private readonly deps: DialogCardDeps) {}

  /** The page this card is over. */
  pageOf(card: WebContents): WebContents | undefined {
    return this.pages.get(card);
  }

  /** The card that shows over this page. */
  over(contents: WebContents): WebContentsView | null {
    return this.shown.get(contents) ?? null;
  }

  create(contents: WebContents): DialogCard {
    const view = createUiView(this.deps.uiSession, 'dialog');
    const card = view.webContents;
    this.pages.set(card, contents);
    this.deps.wire(card);
    view.setVisible(false);
    const shown = () => this.shown.get(contents) === view && Boolean(pageOf(view));
    /**
     * The page is given the keyboard while its card is up (its tab comes back, its window, the command bar closes): the
     * card takes it. Looked at, not heard: a page whose script waits never says `focus` (measured, Electron 45.6, X11).
     */
    let watch: ReturnType<typeof setInterval> | undefined;
    const takeKeys = () => {
      if (pageOf(view) && view.getVisible() && !contents.isDestroyed() && contents.isFocused()) card.focus();
    };
    const system = () => send(pageOf(view), 'system:changed', systemInfo());
    nativeTheme.on('updated', system);
    const stopScale = onUiScale(system);
    const off = () => {
      if (this.shown.get(contents) !== view) return;
      clearInterval(watch);
      const gone = contents.isDestroyed();
      const had = !gone && (Boolean(pageOf(view)?.isFocused()) || contents.isFocused());
      this.shown.delete(contents);
      // Before its view goes, and after: taking a view off gives the keyboard to the window's first.
      if (had) contents.focus();
      this.deps.place(contents);
      if (had && !contents.isDestroyed()) contents.focus();
    };
    return {
      update: () => send(pageOf(view), 'dialog:state', this.deps.stateFor(contents)),
      show: () => {
        if (shown() || !pageOf(view) || contents.isDestroyed()) return;
        this.shown.set(contents, view);
        this.deps.place(contents);
        if (view.getVisible() && this.deps.mayTakeKeys(contents)) card.focus();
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
