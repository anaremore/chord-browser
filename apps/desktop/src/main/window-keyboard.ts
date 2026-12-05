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
import type { AskingBoxes } from './window-boxes';
import { keysTo, stays, usable, type Place, type Put, type There, type To } from './window-keys';
import { cardsYours, shownIn, type ShownParts } from './window-shown';

/** A key that's Chord's own wherever you are: with a modifier, or a function key. */
export const isShortcut = (input: { control: boolean; meta: boolean; alt: boolean; key: string }): boolean => input.control || input.meta || input.alt || /^F\d/.test(input.key);

const MODIFIERS = new Set(['Alt', 'AltGraph', 'CapsLock', 'Control', 'Fn', 'Meta', 'NumLock', 'ScrollLock', 'Shift']);
/** A key that types where it goes: not one of Chord's own (a paste is typing), a modifier held alone, nor an Esc that only leaves (`leaving`: a full screen, the sidebar out). */
export const types = (input: { type: string; control: boolean; meta: boolean; alt: boolean; key: string }, leaving: boolean): boolean =>
  input.type === 'keyDown' && (!isShortcut(input) || /^v$/i.test(input.key)) && !MODIFIERS.has(input.key) && !(leaving && input.key === 'Escape');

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
  /** The popover's cards wait their moment anew (Popover.tsx): the window counts them as moved, and Browser tells them. */
  protected abstract popoverMoved(): void;
  abstract closeFloating(): void;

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
  /** It has been in front: the keyboard has been settled there once. */
  protected wasInFront = false;
  /** What the change under way sends it to: there if it can be, as the change ends. Nothing is owed after. */
  protected named: WebContents[] = [];
  /** The boxes in the popover that ask for the keyboard, and which you've left. */
  protected abstract readonly boxes: AskingBoxes;
  /** One of them asks for it now, and whether you could see it at the last look: as it comes into sight, it has it. */
  protected boxAsks = false;
  protected boxSeen = false;
  /** The keyboard is in the shell only because a page asked and nothing else could have it: nowhere of yours. */
  private waitsInShell = false;
  /** Whether the popover's cards were in sight, nothing over them, at the last look. */
  private cardsSeen = false;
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
      // A tab just opened, with no page in it yet, is given the focus by Chromium itself, after the change that showed it
      // (measured, X11, #805): not you. A screen reader puts you only in a page that has something in it.
      if (contents.getURL() === '') return this.keysLeftFloating();
      this.pageTaken(contents);
      this.keysLeftFloating();
    });
    // A press in a page that has the keyboard already sends no focus.
    contents.on('input-event', (_event, input) => {
      if (input.type !== 'mouseDown' || this.isParkedOnly(contents) || isAgentInput(contents)) return;
      this.pageTaken(contents);
    });
    // Nor does typing there, where the keyboard came without either: as the command bar closed, or under a full screen.
    contents.on('before-input-event', (_event, input) => {
      if (!types(input, this.pageFullScreen) || this.isParkedOnly(contents) || isAgentInput(contents)) return;
      // (In an extension's popup it's the popup's: you come back from that.)
      if (contents === pageOf(this.floating?.view)) return;
      this.leaveCards();
      // A find just asked for still comes with the keyboard: what you type meanwhile is for it.
      if (!this.findComing) this.choose(contents);
    });
  }

  /** You put the keyboard in a page (a pane, Peek, Reader view, developer tools), or in an extension's popup. */
  private pageTaken(contents: WebContents): void {
    if (contents !== pageOf(this.floating?.view)) {
      this.leaveLoadingPopup();
      this.leaveCards();
    }
    this.choose(contents);
  }

  /**
   * You've gone elsewhere from the popover's cards: they aren't given the keyboard again until you put it there. A box
   * that asks and you've never had in sight keeps its claim: you can't have left what you never saw. The command bar and
   * an extension's popup you open from a box aren't elsewhere: you come back from them. What you pick in the bar is.
   */
  protected leaveCards(): void {
    this.boxes.leave();
    if (this.boxAsks && this.boxes.asking) return;
    this.boxAsks = false;
    const cards = pageOf(this.popover);
    this.forget((c) => c === cards);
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
    // A box that asks is left only by going elsewhere (leaveCards).
    if (cards && this.popover.getVisible() && !cards.isFocused() && !this.boxAsks) this.forget((c) => c === cards);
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
    // A box that asks keeps its claim until it's answered, whatever came under it.
    this.forget((c) => c === pageOf(this.menuView) || (c === pageOf(this.popover) && !this.boxAsks));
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
    this.lookForCards();
    const there = !this.window.isDestroyed() && BaseWindow.getFocusedWindow?.() === this.window ? this.there() : null;
    // What the change said is for this settle alone, read before the focus moves: a page taking it can change what's
    // shown there and then (a pane you focus becomes the one you're on), and that change settles inside this one.
    const { heldBefore } = this;
    let { named } = this;
    this.named = [];
    this.heldBefore = null;
    // (A sidebar that slid away behind another window is still gone as you come back.)
    if (!there) {
      // A window that starts behind another: where it's told to put the keyboard as it opens (its page, a new window's
      // command bar) waits for it to come in front. Meanwhile the shell takes it as it loads, which counts for nothing.
      if (!this.wasInFront) this.named = named;
      return;
    }
    // Kept from before it was in front, it counts only if you've put the keyboard nowhere since: a press or typing (window.ts).
    if (!this.wasInFront && named[0] !== this.chosen[0]) named = [];
    this.wasInFront = true;
    this.slidIn = false;
    const focused = this.focusedNow();
    // The change took the keyboard from who had it (a view moved or hidden: nobody has it then, or on macOS whoever the
    // OS passed it to): that counts for nothing, and who had it keeps it, if it still can.
    const taken = Boolean(heldBefore && heldBefore !== focused);
    const held = taken ? heldBefore : focused;
    const was = this.placeOf(held);
    const waiting = this.waitsInShell && was === 'shell';
    const now = was && !waiting && (!taken || stays(was, there)) ? was : null;
    const put = (choice: WebContents): Put<WebContents>[] => {
      const place = this.placeOf(choice);
      return place && (place !== 'other' || this.mayBeSent(choice)) ? [{ place, choice }] : [];
    };
    const popover = pageOf(this.popover);
    const seen = this.boxAsks && (usable('box', there) || usable('find', there));
    if (seen) this.boxes.see();
    // What asks comes first, as it comes into sight; then where a command sends it.
    const wanted = [...(seen && !this.boxSeen && popover ? [popover] : []), ...named].flatMap(put);
    // (Out of sight for a frame's glide isn't gone: it doesn't come into sight again after.)
    if (!this.snapshots.active) this.boxSeen = seen;
    // A frame snapshot moving: what's out of sight for a moment gets it back.
    if (this.snapshots.active && wanted.length === 0 && (!now || focused === popover)) return;
    const to = keysTo(now, wanted, this.chosen.flatMap(put), there);
    // Sent to the shell for want of anywhere else, it goes on to the card, or the page, as soon as it can.
    if (to) this.waitsInShell = to.place === 'shell' && (there.asking || waiting) && this.chosen[0] !== pageOf(this.shell);
    const target = to ? this.viewFor(to) : taken && now ? held : null;
    if (!target) return;
    if (target === focused) return;
    if (focused && this.isFloating(focused)) this.noteFloatingFocus('leaves', { to: to?.place });
    // Its cards wait their moment anew: what you were typing as it moved answers nothing. (They're told just after, in a microtask.)
    if (target === popover) this.popoverMoved();
    const outer = this.settling;
    this.settling = true;
    try {
      target.focus();
    } finally {
      this.settling = outer;
    }
  }

  /** The popover's cards come into view, again or the first time: they wait their moment from now. */
  private lookForCards(): void {
    const seen = !this.window.isDestroyed() && this.popover.getVisible() && !this.covered(this.popover);
    if (seen && !this.cardsSeen) this.popoverMoved();
    this.cardsSeen = seen;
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
    if (contents === pageOf(this.floating?.view)) return 'popup';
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

  /**
   * A popup still loading closes as you go elsewhere, as a box asks, or as its window goes behind: it would show later
   * over where you are, with the keyboard.
   */
  leaveLoadingPopup(): void {
    if (this.floating && !this.popupOnScreen()) this.closeFloating();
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
      boxYours: this.cardsOwner !== null,
      popoverCovered: this.popoverCover() === 'yours',
      barOrFull: (this.overlayVisible && !this.peekOnScreen) || this.pageFullScreen,
      full: this.pageFullScreen && !this.peekOnScreen,
      overlay: this.overlayVisible,
      shell: !this.slidIn,
      menu: mac ? this.chosen.some((c) => c === pageOf(this.menuView)) : Boolean(this.menuView?.getVisible()),
      // One still loading waits off the window (popup.ts): nothing you could be typing in.
      popup: this.popupOnScreen(),
      popupKeeps: Boolean(this.floating),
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

  /** Give the popover the keyboard, now or as soon as it's shown: you asked (find). */
  focusPopover(): void {
    this.askPopover('you');
  }

  /**
   * Browser's word on the boxes there that ask, by id (the sign-in box, passkey, the passwords unlock). One that comes, or
   * comes back with its tab, has the keyboard as you first see it, unless you've left it; it waits while the command bar or
   * a page's full screen covers it.
   */
  setBoxes(boxes: readonly string[]): void {
    const news = this.boxes.show(boxes);
    if (news === 'came') this.askPopover('ask');
    else if (news === 'gone') this.doneAsking();
  }

  /** The popover's page loaded anew: what asks there comes again. */
  popoverLoaded(): void {
    this.boxes.again();
  }

  /** You put the keyboard in the cards: the boxes there are yours. */
  protected takeBoxes(): void {
    this.boxAsks = false;
    this.boxes.take();
  }

  private askPopover(by: 'ask' | 'you'): void {
    this.noteFloatingFocus('asked', { by, visible: this.popover.getVisible() });
    this.change(() => {
      clearTimeout(this.floatingTimer);
      if (by === 'ask') {
        this.leaveLoadingPopup();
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
   * No box asks any more (answered, or gone with its tab, or only ones you've left): what they owned ends, and the
   * keyboard goes back unless something else owns it. Also when Browser has already said no card is left (setCards).
   */
  private doneAsking(): void {
    this.change(() => {
      if (this.cardsOwner === 'ask') {
        const cards = pageOf(this.popover);
        this.forget((c) => c === cards);
        // What's left in the popover asked for no keyboard (a save-password box): it goes where you'd be without it.
        if (cards && this.focusedNow() === cards) this.sendKeys(this.chosen[0] ?? this.pageOnScreen());
      }
      this.boxAsks = false;
    });
  }
}
