/**
 * A Chord window's keyboard (#797): where you put it, what's on screen, and `settleKeys`, the one step that gives a view
 * the focus; window-keys.ts says where it belongs. `AppWindow` (window.ts) is the window it reads, and wraps what
 * changes what's shown in `change`.
 */
import type { PopoverCover as Cover } from '@chord/ipc';
import { app, BaseWindow, webContents, type View, type WebContents, type WebContentsView } from 'electron';
import { isAgentInput } from './control/input';
import { platform } from './platform';
import { pageOf } from './view-page';
import type { DockedDevtools, FloatingView } from './window';
import { keysTo, stays, usable, type Place, type Put, type There, type To } from './window-keys';
import { cardsYours, shownIn, type ShownParts } from './window-shown';

/** A key that's Chord's own wherever you are: with a modifier, or a function key. */
export const isShortcut = (input: { control: boolean; meta: boolean; alt: boolean; key: string }): boolean => input.control || input.meta || input.alt || /^F\d/.test(input.key);

export abstract class WindowKeyboard {
  abstract readonly window: BaseWindow;
  abstract readonly shell: WebContentsView;
  abstract readonly overlay: WebContentsView;
  abstract readonly popover: WebContentsView;
  protected abstract menuView: WebContentsView | null;
  protected abstract floating: FloatingView | null;
  protected abstract panes: WebContentsView[];
  protected abstract parked: WebContentsView[];
  protected abstract hiddenPanes: Set<WebContentsView>;
  protected abstract devtools: (DockedDevtools | null)[];
  protected abstract cardsOn: WebContentsView[];
  protected abstract overlayVisible: boolean;
  protected abstract popoverOver: boolean;
  protected abstract pageFullScreen: boolean;
  protected abstract peekView: WebContentsView | null;
  protected abstract peekIn: WebContentsView | null;
  protected abstract readonly snapshots: { readonly active: boolean };
  abstract cardOver: ((page: WebContents) => WebContentsView | null) | null;
  protected abstract get tabView(): WebContentsView | null;
  abstract get activeTabContents(): WebContents | null;
  abstract get peekContents(): WebContents | null;
  protected abstract get peekOnScreen(): boolean;
  protected abstract cardOnPage(): WebContentsView | null;
  abstract cardWaits(contents: WebContents): boolean;
  abstract popoverCover(): Cover;
  protected abstract covered(card: View): boolean;
  protected abstract dockedDevtools(i: number): DockedDevtools | null;
  protected abstract lookAtCards(): void;

  /**
   * Where you put the keyboard, the latest first: with what's on screen, all `settleKeys` goes by. A choice comes from a
   * press or a command. A page's focus event, or an extension popup's, counts as one only because Chord can't hear the
   * press there, and only while nothing is being shown or hidden: showing, hiding and moving views moves the focus
   * without you. Measured (Electron 45.6, X11): `focus()` tells both pages before it returns; hiding or removing the view
   * that has the keyboard leaves it with nobody, and nothing gives it back later; `addChildView` of a view the window
   * has already reorders it and keeps its focus (restack takes a view off to move it, and so loses it). macOS hands it
   * on instead, to a view of its own choosing (#200, #201).
   */
  protected readonly chosen: WebContents[] = [];
  /** What the change under way sends it to: there if it can be, as the change ends. Nothing is owed after. */
  protected named: WebContents[] = [];
  /** A box that asks is among the cards, and whether you could see it at the last look: as it comes into sight, it has it. */
  protected boxAsks = false;
  protected boxSeen = false;
  /** Find was asked for before its bar was on screen: as it comes, it has the keyboard, unless you've gone elsewhere. */
  protected findComing = false;
  /** How many changes to what's shown are under way: the keyboard is settled once, as the outermost one ends. */
  protected changing = 0;
  /** `settleKeys` is moving the keyboard: the focus events that follow are its own. */
  protected settling = false;
  /** Who had the keyboard as the change under way began. */
  protected heldBefore: WebContents | null = null;
  /** The sidebar has just slid away, with what you did in it: the keyboard doesn't stay there. */
  protected slidIn = false;

  protected readonly pagesWatched = new WeakSet<WebContents>();

  /**
   * A page that takes the keyboard, or an extension's popup: where you put it, if nothing is being shown or hidden (see
   * `chosen`). Never a page parked here, which you can't have pressed, nor by input Chord sends for an agent.
   */
  protected watchPage(view: WebContentsView): void {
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
  protected isParkedOnly(contents: WebContents): boolean {
    return this.parked.some((v) => v.webContents === contents && !this.panes.includes(v));
  }

  /* ---------- The keyboard (window-keys.ts) ---------- */

  protected floatingTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * Whose the keyboard in the popover is, as `chosen` has it. On macOS AppKit makes a view of the window its first
   * responder when it's shown while nothing else in the window has the focus, or as the window comes back to the front
   * (#200: the menu, as a sign-in's page navigated; #201: the popover, coming back to Chord), and your keys would go
   * there, not to your page. There, a floating view keeps the keyboard only while it's among your places: the cards
   * (`ask`: a card that asks, until it's answered or you press into them; `you`: given by you, until the keyboard leaves
   * them), the menu only after a click in it.
   */
  protected get cardsOwner(): 'ask' | 'you' | null {
    const cards = pageOf(this.popover);
    return cards && this.chosen.includes(cards) ? (this.boxAsks ? 'ask' : 'you') : null;
  }

  /**
   * Watch a floating view's focus (once per contents): a click in it owns it; focus it didn't ask for is checked; and
   * the keyboard leaving it, while this window is in front and it's still shown, ends what it owned.
   */
  protected watchFloating(contents: WebContents | undefined, own: () => void, cover: () => Cover): void {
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
  protected checkFloatingFocus(): void {
    if (platform !== 'darwin') return;
    clearTimeout(this.floatingTimer);
    this.floatingTimer = setTimeout(() => this.settleKeys(), 0);
  }

  /** The cards and the menu own nothing, and nothing waits to go there. */
  protected forgetCards(): void {
    clearTimeout(this.floatingTimer);
    this.forget((c) => c === pageOf(this.popover) || c === pageOf(this.menuView));
  }

  /** You put the keyboard here (the first of them the likeliest). */
  protected choose(...puts: (WebContents | null | undefined)[]): void {
    this.findComing = false;
    const added = puts.filter((c): c is WebContents => Boolean(c));
    this.forget((c) => c.isDestroyed() || added.includes(c));
    this.chosen.unshift(...added);
  }

  /** A command: there, if it can be had as the change ends; either way where you last put it. */
  protected sendKeys(...to: (WebContents | null | undefined)[]): void {
    this.choose(...to);
    this.named = this.chosen.slice(0, to.filter(Boolean).length);
  }

  /** Where you'll be once what has the keyboard goes: just under your latest choice. */
  protected chooseNext(contents: WebContents | undefined): void {
    if (!contents) return;
    this.forget((c) => c === contents);
    this.chosen.splice(1, 0, contents);
  }

  protected forget(gone: (choice: WebContents) => boolean): void {
    for (let i = this.chosen.length - 1; i >= 0; i--) if (gone(this.chosen[i]!)) this.chosen.splice(i, 1);
  }

  /** Something that changes what's shown: the keyboard is settled once it's done, never halfway. */
  protected change<T>(go: () => T): T {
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

  protected viewFor(to: To<WebContents>): WebContents | null {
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

  protected focusedNow(): WebContents | null {
    return this.window.isDestroyed() ? null : (webContents?.getFocusedWebContents?.() ?? null);
  }

  protected isFloating(contents: WebContents): boolean {
    return contents === pageOf(this.popover) || contents === pageOf(this.menuView);
  }

  /** The page you're on: Peek's, or the focused tab's. */
  protected pageOnScreen(): WebContents | null {
    return (this.peekOnScreen ? this.peekContents : this.activeTabContents) ?? null;
  }

  /** Where in this window these contents are, for its keyboard (window-keys.ts); null: nowhere in it, or out of sight. */
  protected placeOf(contents: WebContents | null): Place | null {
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
  protected mayBeSent(contents: WebContents): boolean {
    const card = this.cardsOn.find((c) => pageOf(c) === contents);
    return card ? !this.covered(card) : !this.peekOnScreen && !this.cardOver?.(contents);
  }

  protected placeNow(): Place | null {
    return this.placeOf(this.focusedNow());
  }

  /** Whether an extension's popup is on the window. One still loading waits off it (popup.ts): nothing you could type in. */
  protected popupOnScreen(): boolean {
    return Boolean(this.floating && this.floating.view.getBounds().x + this.floating.view.getBounds().width > 0);
  }

  /** Whether a popup still loading off the window is giving the keyboard to a box that asks in sight (popup.ts). */
  popupGivesWay(): boolean {
    return Boolean(this.floating) && !this.popupKeeps();
  }

  /** Whether the popup may hold the keyboard: loading off the window too, but for a box that asks in sight. */
  protected popupKeeps(): boolean {
    return Boolean(this.floating) && (this.popupOnScreen() || !(this.popoverOver && this.popover.getVisible()));
  }

  protected there(): There {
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
  protected focusHome(): WebContents | null {
    const overlay = this.overlayVisible ? pageOf(this.overlay) : undefined;
    const page = this.tabView?.getVisible() ? pageOf(this.tabView) : undefined;
    const home = overlay ?? (this.peekOnScreen ? this.peekContents : undefined) ?? page ?? pageOf(this.shell) ?? null;
    return home && !home.isDestroyed() ? home : null;
  }

  /**
   * A page of this window's that you see: the shell, a pane on screen, the command bar while it's open, Peek while it's
   * on screen, a pane's docked DevTools. Never a floating view, a page parked or hidden here, or another window's.
   */
  protected shownHere(contents: WebContents): boolean {
    return shownIn(contents, this.shownParts());
  }

  /** This window's pages as `shownIn` reads them (window-shown.ts). */
  protected shownParts(): ShownParts<WebContents> {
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
  protected readonly floatingLog: Record<string, unknown>[] = [];
  protected noteFloatingFocus(kind: string, detail: Record<string, unknown> = {}): void {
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
}
