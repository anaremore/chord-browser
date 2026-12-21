/**
 * A page's card (#240) and Chord's own views, joined: the real AppWindow places the real PageDialogCards' cards, with the
 * keyboard simulated (#797). Nobody answers a card they can't see, nobody uses a box of Chord's that's covered, and a
 * page's question never takes the keyboard from anything of Chord's that has it.
 */
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WindowId } from '@chord/core';
import { durations } from '@chord/tokens';
import type { Session, WebContents, WebContentsView } from 'electron';
import { parseHTML } from 'linkedom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PromptKeys } from '../../src/renderer/popover/prompt-keys';
import { FakeView, type FakeContents } from './fake-view';

/** Who has the keyboard: one page at a time, each hearing it come and go. */
const keys = vi.hoisted(() => ({ now: null as { emit(e: string): boolean } | null, asked: 0 }));

/** A view whose page really takes the keyboard when asked. */
class SimView extends FakeView {
  constructor(options?: ConstructorParameters<typeof FakeView>[0]) {
    super(options);
    const page = this.page;
    const set = this.setVisible;
    // As Electron's (measured, 45.6, X11): hiding the view that has the keyboard leaves it with nobody.
    this.setVisible = vi.fn((visible: boolean) => {
      set(visible);
      if (visible || keys.now !== page) return;
      keys.now = null;
      page.emit('blur');
    });
    page.focus = vi.fn(() => {
      keys.asked++;
      if (keys.now === page) return;
      const was = keys.now;
      keys.now = page;
      was?.emit('blur');
      page.emit('focus');
    });
    page.isFocused = () => keys.now === page;
  }
}

class FakeWindow extends EventEmitter {
  static focused: FakeWindow | null = null;
  /** The next window opens behind another app's (Windows can refuse a new window the front). */
  static opensBehind = false;
  static getFocusedWindow = () => FakeWindow.focused;
  content = { x: 0, y: 0, width: 1280, height: 820 };
  moves = 0;
  readonly contentView = {
    children: [] as unknown[],
    addChildView: vi.fn((view: unknown, index?: number) => {
      if ((view as SimView).page.destroyed) throw new Error("Can't add a destroyed child view to a parent view");
      this.moves++;
      const c = this.contentView.children;
      if (c.includes(view)) c.splice(c.indexOf(view), 1);
      if (index === undefined) c.push(view);
      else c.splice(index, 0, view);
    }),
    // As Electron's: a view taken off loses the keyboard, and it's nobody's until something takes it.
    removeChildView: vi.fn((view: unknown) => {
      const c = this.contentView.children;
      if (!c.includes(view)) return;
      c.splice(c.indexOf(view), 1);
      const page = (view as SimView).page;
      if (keys.now !== page) return;
      keys.now = null;
      page.emit('blur');
    }),
  };
  constructor() {
    super();
    if (!FakeWindow.opensBehind) FakeWindow.focused = this;
  }
  getContentBounds = () => ({ ...this.content });
  getBounds = () => this.getContentBounds();
  isDestroyed = () => false;
  isFocused = () => FakeWindow.focused === this;
  isVisible = () => true;
  isMinimized = () => false;
  isMaximized = () => false;
  isFullScreen = () => false;
  setFullScreen = vi.fn();
  maximize = vi.fn();
  show = vi.fn();
  setTitleBarOverlay = vi.fn();
  setWindowButtonPosition = vi.fn();
}

/** The interface size (Settings → Appearance). */
const scale = vi.hoisted(() => ({ now: 1 }));
vi.mock('electron', () => ({
  WebContentsView: SimView,
  BaseWindow: FakeWindow,
  View: class {},
  MessageChannelMain: class {},
  webContents: { getFocusedWebContents: () => keys.now },
  nativeTheme: { on: vi.fn(), off: vi.fn(), shouldUseDarkColors: false },
  screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 860 } }), getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 860 } }) },
  systemPreferences: {},
  app: { isPackaged: false },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}));
vi.mock('../../src/main/ipc', () => ({ registerCaller: vi.fn(), send: vi.fn() }));
vi.mock('../../src/main/security', () => ({ lockToOrigins: vi.fn() }));
vi.mock('../../src/main/perf', () => ({ epochNow: () => 0, markLaunch: vi.fn() }));
vi.mock('../../src/main/platform', () => ({
  platform: 'linux',
  applyMaterial: vi.fn(),
  onUiScale: () => () => undefined,
  systemInfo: () => ({}),
  titleBarOverlay: () => ({}),
  trafficLightPosition: () => ({ x: 0, y: 0 }),
  uiScale: () => scale.now,
  windowChromeOptions: () => ({}),
}));

const { AppWindow } = await import('../../src/main/window');
const { PageDialogCards, windowCardDeps } = await import('../../src/main/page-dialog-card');
const { send } = await import('../../src/main/ipc');
const { sendAgentInput } = await import('../../src/main/control/input');
const { ExtensionPopup } = await import('../../src/main/extensions/popup');
const { pageOf } = await import('../../src/main/view-page');

/** Browser's word that a box asks for the keyboard (`setBoxes`): a new one each time, as ids are never used twice. */
let boxIds = 0;
const newBox = () => [`auth:${++boxIds}`];

const info = { url: 'http://localhost/staff', host: 'localhost', title: '', origin: null };

/** A browser window with a tab on screen, and the cards of the pages that ask, wired as Browser wires them. */
function world({ width = 1280, height = 820, split = false, leftBoxes = undefined as Set<string> | undefined } = {}) {
  const w = new AppWindow({ id: 'w1' as WindowId, uiSession: {} as Session, bounds: null, sidebar: 'docked', sidebarWidth: 240, onBounds: vi.fn(), presenting: () => false, leftBoxes });
  const window = (w as unknown as { window: FakeWindow }).window;
  window.content = { x: 0, y: 0, width, height };
  w.markShellPainted();
  w.markOverlayReady();
  const tab = new SimView();
  const beside = new SimView();
  w.showTabs((split ? [tab, beside] : [tab]) as unknown as WebContentsView[], 0, split ? { direction: 'row', sizes: [0.5, 0.5] } : null, []);
  const own = w as unknown as { popover: SimView; preview: SimView; shell: SimView; overlay: SimView; menuView: SimView | null; popoverMoves: number };
  const cards = new PageDialogCards({
    uiSession: {} as Session,
    place: () => w.placeCards(),
    stateFor: () => ({ theme: null, interface: {} as never, reducedMotion: false, dialog: null }),
    wire: () => undefined,
    ...windowCardDeps(() => w),
  });
  w.cardOver = (contents) => cards.over(contents);
  w.lookAtCard = (contents) => cards.look(contents);
  /** A page asks. Its card, once Chord has looked at it a few times. */
  const ask = (page: SimView) => {
    const dialog = cards.create(page.page as unknown as WebContents);
    dialog.show();
    vi.advanceTimersByTime(400);
    const view = cards.over(page.page as unknown as WebContents) as unknown as SimView;
    const shown = () => cards.stateOf(view.page as unknown as WebContents).shown;
    const waits = () => w.cardWaits(page.page as unknown as WebContents);
    const mayAnswer = () => cards.mayAnswer(view.page as unknown as WebContents);
    return { dialog, view, shown, waits, mayAnswer };
  };
  const views = window.contentView.children;
  const above = (top: unknown, ...under: unknown[]) => views.includes(top) && under.every((view) => views.indexOf(top) > views.indexOf(view));
  /** The popover with cards of this size, as its page reports them. */
  const cardsOfSize = (w2 = 360, h = 300) => w.setPopoverSize(w2, h);
  return { w, window, tab, beside, own, cards, ask, above, views, cardsOfSize };
}

/** A key or a mouse press reaching a view, as main hears it first: whether it got through. */
function reaches(page: FakeContents, input: { key: string; isAutoRepeat?: boolean; control?: boolean } | 'mouse'): boolean {
  const event = { preventDefault: vi.fn() };
  if (input === 'mouse') page.emit('before-mouse-event', event, { type: 'mouseDown', x: 1, y: 1 });
  else page.emit('before-input-event', event, { type: 'keyDown', control: false, meta: false, alt: false, isAutoRepeat: false, ...input });
  return event.preventDefault.mock.calls.length === 0;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(send).mockClear();
  keys.now = null;
  scale.now = 1;
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('B1: a page’s question never takes the keyboard from anything of Chord’s that has it', () => {
  /** A box that takes a secret or a yes, up with the keyboard, as Browser puts it. */
  function typingInABox() {
    const s = world();
    s.tab.page.focus();
    s.w.setPopoverOver(true);
    s.cardsOfSize();
    s.w.setBoxes(newBox());
    expect(keys.now).toBe(s.own.popover.page);
    return s;
  }

  it('a sign-in box you’re typing in keeps it, goes over the card, and the card waits', () => {
    const s = typingInABox();
    const card = s.ask(s.tab);
    expect(keys.now).toBe(s.own.popover.page);
    expect(s.above(s.own.popover, card.view)).toBe(true);
    expect(s.above(card.view, s.tab)).toBe(true);
    expect(card.waits()).toBe(true);
    expect(card.shown()).toBe(0);
    expect(card.mayAnswer()).toBe(false);
    expect(reaches(s.own.popover.page, { key: 'a' })).toBe(true);
    expect(reaches(card.view.page, { key: 'Enter' })).toBe(false);
  });

  it('through the sidebar sliding out and in', () => {
    const s = typingInABox();
    const card = s.ask(s.tab);
    s.w.setPeek(true);
    vi.advanceTimersByTime(400);
    expect(keys.now).toBe(s.own.popover.page);
    s.w.setPeek(false);
    vi.advanceTimersByTime(400);
    expect(keys.now).toBe(s.own.popover.page);
    expect(card.view.page.focus).not.toHaveBeenCalled();
    expect(s.above(s.own.popover, card.view)).toBe(true);
  });

  it('a box that comes while the card has the keyboard takes it, and the card has it after', () => {
    const s = world();
    s.tab.page.focus();
    const card = s.ask(s.tab);
    expect(keys.now).toBe(card.view.page);
    s.w.setPopoverOver(true);
    s.cardsOfSize();
    s.w.setBoxes(newBox());
    vi.advanceTimersByTime(400);
    expect(keys.now).toBe(s.own.popover.page);
    // Answered: the popover has no card left.
    s.w.setPopoverOver(false);
    s.w.setPopoverSize(0, 0);
    s.w.setCards(false);
    s.tab.page.focus();
    vi.advanceTimersByTime(400);
    expect(keys.now).toBe(card.view.page);
    expect(card.waits()).toBe(false);
    expect(card.shown()).toBeGreaterThan(0);
  });

  it('find keeps it too, though it’s under the card: its keys do nothing there but Esc', () => {
    const s = world({ width: 720, height: 480 });
    s.tab.page.focus();
    s.cardsOfSize(360, 60);
    s.w.focusPopover();
    const card = s.ask(s.tab);
    expect(keys.now).toBe(s.own.popover.page);
    expect(s.above(card.view, s.own.popover)).toBe(true);
    expect(s.w.popoverCover()).toBe('yours');
    expect(reaches(s.own.popover.page, { key: 'a' })).toBe(false);
    expect(reaches(s.own.popover.page, { key: 'Enter' })).toBe(false);
    expect(reaches(s.own.popover.page, { key: 'Escape' })).toBe(true);
    expect(reaches(s.own.popover.page, { key: 'F6' })).toBe(true);
    expect(reaches(s.own.popover.page, { key: 'w', control: true })).toBe(true);
  });

  it('nor from the menu under a field', () => {
    const s = world();
    s.tab.page.focus();
    s.w.ensureMenuView();
    s.w.setMenuAnchor({ contents: s.tab.page as unknown as WebContents, rect: { x: 100, y: 100, width: 200, height: 30 }, zoom: 1 });
    s.w.setMenuSize(200, 100);
    const menu = s.own.menuView!;
    expect(menu.getVisible()).toBe(true);
    menu.page.focus();
    s.ask(s.tab);
    expect(keys.now).toBe(menu.page);
  });

  it('and not from the sidebar', () => {
    const s = world();
    s.own.shell.page.focus();
    s.ask(s.tab);
    expect(keys.now).toBe(s.own.shell.page);
  });
});

describe('B2: a box of Chord’s that’s covered, even in part, takes no click and no key', () => {
  /** The narrowest window: the popover hangs past its page, so part of it shows beside the card. */
  const narrow = () => {
    const s = world({ width: 720, height: 480 });
    s.tab.page.focus();
    s.cardsOfSize(600, 300);
    return s;
  };

  it('a permission prompt under your page’s card: nothing gets in, it’s told it’s covered, and F6 passes it', () => {
    const s = narrow();
    expect(reaches(s.own.popover.page, 'mouse')).toBe(true);
    expect(s.w.popoverShown).toBe(true);
    const before = s.own.popoverMoves;
    const card = s.ask(s.tab);
    expect(s.own.popover.getBounds().x).toBeLessThan(card.view.getBounds().x);
    expect(s.w.popoverCover()).toBe('yours');
    expect(s.own.popoverMoves).toBeGreaterThan(before);
    expect(reaches(s.own.popover.page, 'mouse')).toBe(false);
    expect(reaches(s.own.popover.page, { key: 'Enter' })).toBe(false);
    expect(reaches(s.own.popover.page, { key: ' ' })).toBe(false);
    expect(s.w.popoverShown).toBe(false);
    s.w.focusRegion('popover');
    expect(keys.now).toBe(s.own.shell.page);
    const covered = s.own.popoverMoves;
    card.dialog.hide();
    expect(s.w.popoverCover()).toBeNull();
    expect(s.own.popoverMoves).toBeGreaterThan(covered);
    expect(reaches(s.own.popover.page, 'mouse')).toBe(true);
  });

  it('the menu under a field, covered, takes none either', () => {
    const s = world();
    s.tab.page.focus();
    s.w.ensureMenuView();
    s.w.setMenuAnchor({ contents: s.tab.page as unknown as WebContents, rect: { x: 100, y: 100, width: 200, height: 30 }, zoom: 1 });
    s.w.setMenuSize(200, 100);
    s.ask(s.tab);
    expect(s.w.menuCover()).toBe('yours');
    expect(reaches(s.own.menuView!.page, 'mouse')).toBe(false);
    expect(reaches(s.own.menuView!.page, { key: 'Enter' })).toBe(false);
  });

  it('with the popover over, a hover preview is hidden, and back once the box is answered', () => {
    const s = world();
    s.tab.page.focus();
    s.w.anchorPreview({ top: 100, bottom: 130 }, false);
    s.w.setPreviewSize(320, 200);
    const card = s.ask(s.tab);
    expect(s.own.preview.getVisible()).toBe(true);
    expect(s.above(card.view, s.own.preview)).toBe(true);
    s.cardsOfSize();
    s.w.setPopoverOver(true);
    expect(s.above(s.own.popover, card.view)).toBe(true);
    expect(s.own.preview.getVisible()).toBe(false);
    // Hovering again meanwhile brings none.
    s.w.setPreviewSize(320, 220);
    expect(s.own.preview.getVisible()).toBe(false);
    s.w.setPopoverOver(false);
    expect(s.own.preview.getVisible()).toBe(true);
    expect(s.above(card.view, s.own.preview, s.own.popover)).toBe(true);
  });

  it('the menu under a field is above the popover, and under a box that goes over a card, and under the card', () => {
    const s = world();
    s.tab.page.focus();
    s.w.ensureMenuView();
    s.w.setMenuAnchor({ contents: s.tab.page as unknown as WebContents, rect: { x: 100, y: 100, width: 200, height: 30 }, zoom: 1 });
    s.w.setMenuSize(200, 100);
    const menu = s.own.menuView!;
    expect(s.above(menu, s.own.popover)).toBe(true);
    s.w.setPopoverOver(true);
    expect(s.above(s.own.popover, menu)).toBe(true);
    const card = s.ask(s.tab);
    expect(s.above(card.view, menu)).toBe(true);
    s.w.setPopoverOver(false);
    expect(s.above(card.view, menu, s.own.popover)).toBe(true);
    expect(s.above(menu, s.own.popover)).toBe(true);
  });

  it('a box that takes a yes is never under: the popover is over the card', () => {
    const s = narrow();
    s.w.setPopoverOver(true);
    const card = s.ask(s.tab);
    expect(s.above(s.own.popover, card.view)).toBe(true);
    expect(s.w.popoverCover()).toBeNull();
    expect(reaches(s.own.popover.page, 'mouse')).toBe(true);
    expect(card.waits()).toBe(true);
  });
});

describe('S1: beside a page that fills the screen', () => {
  it('another pane’s card stays under it, and waits; the full page’s own is over it', () => {
    const s = world({ split: true });
    s.tab.page.focus();
    s.w.setPageFullScreen(true);
    const beside = s.ask(s.beside);
    expect(s.above(s.tab, beside.view)).toBe(true);
    expect(beside.waits()).toBe(true);
    const own = s.ask(s.tab);
    expect(s.above(own.view, s.tab)).toBe(true);
    expect(own.waits()).toBe(false);
    // A box that would go over a card is under the page that fills the screen: nothing is shuffled for it.
    s.w.setPopoverOver(true);
    const moves = s.window.moves;
    s.w.placeCards();
    s.w.placeCards();
    expect(s.window.moves).toBe(moves);
  });
});

describe('S2: beside a pane that asks, your own page’s boxes have the keyboard', () => {
  it('find opens with it, and keeps its keys; the other card still covers it from clicks', () => {
    const s = world({ width: 720, height: 480, split: true });
    s.w.showTabs([s.tab, s.beside] as unknown as WebContentsView[], 1, { direction: 'row', sizes: [0.5, 0.5] }, []);
    s.beside.page.focus();
    const other = s.ask(s.tab);
    s.cardsOfSize(380, 60);
    s.w.focusPopover();
    expect(s.w.popoverCover()).toBe('beside');
    expect(keys.now).toBe(s.own.popover.page);
    expect(reaches(s.own.popover.page, { key: 'a' })).toBe(true);
    expect(reaches(s.own.popover.page, 'mouse')).toBe(false);
    expect(other.view.page.focus).not.toHaveBeenCalled();
  });
});

describe('S4: an extension’s popup over Peek', () => {
  it('Peek’s card stays over Peek’s page', () => {
    const s = world();
    const peek = new SimView();
    s.w.openPeek(peek as unknown as WebContentsView, info, 0);
    vi.advanceTimersByTime(50);
    const card = s.ask(peek);
    const popup = new SimView();
    popup.setBounds({ x: 700, y: 60, width: 300, height: 300 });
    s.w.showFloating({ view: popup as unknown as WebContentsView, close: vi.fn() });
    expect(s.above(card.view, peek)).toBe(true);
    expect(card.waits()).toBe(false);
  });
});

describe('the order is the window’s state, whatever came before', () => {
  it('a box answered in Peek over an asking tab leaves nothing behind: the command bar after it is on top, the card over find', () => {
    const s = world();
    s.tab.page.focus();
    const card = s.ask(s.tab);
    s.cardsOfSize();
    s.w.setPopoverOver(true);
    const peek = new SimView();
    s.w.openPeek(peek as unknown as WebContentsView, info, 0);
    vi.advanceTimersByTime(50);
    s.w.setPopoverOver(false);
    s.w.setPopoverSize(0, 0);
    s.w.closePeek();
    s.cardsOfSize(360, 60);
    s.w.openOverlay('new', '');
    expect(s.above(s.own.overlay, s.own.popover, s.own.preview, card.view, s.tab)).toBe(true);
    s.w.closeOverlay(undefined, true);
    vi.advanceTimersByTime(400);
    expect(s.above(card.view, s.own.popover, s.own.preview)).toBe(true);
    expect(keys.now).toBe(card.view.page);
  });

  it('a popup there before the card is over it, with a box up and the other pane asking: that card waits', () => {
    const s = world({ split: true });
    s.tab.page.focus();
    const popup = new SimView();
    popup.setBounds({ x: 700, y: 60, width: 400, height: 500 });
    s.w.showFloating({ view: popup as unknown as WebContentsView, close: vi.fn() });
    s.cardsOfSize(360, 300);
    s.w.setPopoverOver(true);
    const other = s.ask(s.beside);
    expect(s.above(popup, other.view, s.beside)).toBe(true);
    expect(other.waits()).toBe(true);
    expect(other.mayAnswer()).toBe(false);
  });

  it('with a page filling the screen, the command bar goes over it, and its card waits only while the bar is there', () => {
    const s = world();
    s.tab.page.focus();
    s.w.setPageFullScreen(true);
    const card = s.ask(s.tab);
    expect(card.waits()).toBe(false);
    s.w.openOverlay('edit', '');
    expect(s.above(s.own.overlay, card.view, s.tab)).toBe(true);
    expect(card.waits()).toBe(true);
    s.w.closeOverlay(undefined, true);
    vi.advanceTimersByTime(400);
    expect(card.waits()).toBe(false);
    expect(keys.now).toBe(card.view.page);
  });
});

describe('where the keyboard is as things come and go over a card', () => {
  const popupIn = (s: ReturnType<typeof world>) => {
    const view = new SimView();
    view.setBounds({ x: 700, y: 60, width: 400, height: 500 });
    const floating = { view: view as unknown as WebContentsView, close: vi.fn(() => s.w.releaseFloating(floating)) };
    s.w.showFloating(floating);
    return { view, floating };
  };

  it('a page’s question never takes it from an extension’s popup you’re typing in: the popup goes over its card', () => {
    const s = world();
    s.tab.page.focus();
    const popup = popupIn(s);
    popup.view.page.focus();
    const card = s.ask(s.tab);
    expect(keys.now).toBe(popup.view.page);
    expect(card.view.page.focus).not.toHaveBeenCalled();
    expect(popup.floating.close).not.toHaveBeenCalled();
    expect(s.above(popup.view, card.view, s.tab)).toBe(true);
    expect(card.waits()).toBe(true);
  });

  it('an extension’s card that asks for more, over its popup, is a box (#732): over the popup and a page’s card, which waits; the popup keeps the keyboard, and stays open', () => {
    const s = world();
    s.tab.page.focus();
    const popup = popupIn(s);
    popup.view.page.focus();
    const card = s.ask(s.tab);
    s.w.setPopoverOver(true, true);
    s.cardsOfSize();
    vi.advanceTimersByTime(400);
    expect(s.above(s.own.popover, popup.view, card.view, s.tab)).toBe(true);
    expect(card.waits()).toBe(true);
    expect(card.mayAnswer()).toBe(false);
    expect(keys.now).toBe(popup.view.page);
    expect(popup.floating.close).not.toHaveBeenCalled();
    // Clicked, it's the box's: a press there gets through, and none on the page's card does.
    expect(reaches(s.own.popover.page, 'mouse')).toBe(true);
    expect(reaches(card.view.page, { key: 'Enter' })).toBe(false);
    // Answered: the popup is over the page's card again.
    s.w.setPopoverOver(false);
    expect(s.above(popup.view, card.view, s.tab)).toBe(true);
  });

  it('nor from a popup that’s clear of your page’s card: the card doesn’t wait, and still takes nothing', () => {
    const s = world({ split: true });
    s.tab.page.focus();
    const view = new SimView();
    view.setBounds({ x: 900, y: 60, width: 300, height: 400 });
    s.w.showFloating({ view: view as unknown as WebContentsView, close: vi.fn() });
    view.page.focus();
    const card = s.ask(s.tab);
    expect(card.waits()).toBe(false);
    expect(keys.now).toBe(view.page);
  });

  it('under Peek a popup with no size yet holds up no card: it isn’t over any', () => {
    const s = world();
    const peek = new SimView();
    s.w.openPeek(peek as unknown as WebContentsView, info, 0);
    vi.advanceTimersByTime(50);
    const card = s.ask(peek);
    s.w.showFloating({ view: new SimView() as unknown as WebContentsView, close: vi.fn() });
    expect(card.waits()).toBe(false);
  });

  it('the sidebar sliding out and in leaves it on the card, which is never taken off', () => {
    const s = world();
    s.tab.page.focus();
    const card = s.ask(s.tab);
    const lost = vi.fn();
    card.view.page.on('blur', lost);
    s.w.setPeek(true);
    vi.advanceTimersByTime(400);
    s.w.setPeek(false);
    vi.advanceTimersByTime(400);
    expect(keys.now).toBe(card.view.page);
    expect(lost).not.toHaveBeenCalled();
  });

  it.each([
    ['a click in it', false, 'card'],
    ['it had the keyboard before it came out', true, 'shell'],
  ] as const)('the sidebar slid out and in again: %s', (_what, before, after) => {
    const s = world();
    s.tab.page.focus();
    const card = s.ask(s.tab);
    if (before) s.own.shell.page.focus();
    s.w.setPeek(true);
    s.own.shell.page.focus();
    vi.advanceTimersByTime(400);
    s.w.setPeek(false);
    vi.advanceTimersByTime(400);
    expect(keys.now).toBe(after === 'card' ? card.view.page : s.own.shell.page);
  });

  it('docked while it’s out, the sidebar keeps the keyboard it has', () => {
    const s = world();
    s.tab.page.focus();
    s.w.setPeek(true);
    s.own.shell.page.focus();
    s.w.setSidebar('docked', 240);
    expect(keys.now).toBe(s.own.shell.page);
  });

  it.each([
    ['the sidebar', (s: ReturnType<typeof world>) => s.own.shell],
    ['the page', (s: ReturnType<typeof world>) => s.tab],
  ])('opened from %s, a popup with the keyboard goes as the page asks: its card has it next (#750)', (_from, from) => {
    const s = world();
    from(s).page.focus();
    const popup = popupIn(s);
    s.w.popupShown(true);
    vi.advanceTimersByTime(400);
    expect(keys.now).toBe(popup.view.page);
    const card = s.ask(s.tab);
    vi.advanceTimersByTime(400);
    expect(keys.now).toBe(popup.view.page);
    popup.floating.close();
    vi.advanceTimersByTime(400);
    expect(keys.now).toBe(card.view.page);
  });

  it('opened from the sidebar, a popup whose page is gone before it closes, as the page asks: its card has the keyboard next', () => {
    const s = world();
    s.own.shell.page.focus();
    const popup = popupIn(s);
    s.w.popupShown(true);
    vi.advanceTimersByTime(400);
    const card = s.ask(s.tab);
    vi.advanceTimersByTime(400);
    popup.view.page.destroy();
    popup.floating.close();
    vi.advanceTimersByTime(400);
    expect(keys.now).toBe(card.view.page);
  });

  it('a popup you’d left goes as the page asks: the keyboard stays where you went', () => {
    const s = world();
    s.tab.page.focus();
    const popup = popupIn(s);
    s.w.popupShown(true);
    vi.advanceTimersByTime(400);
    reaches(s.own.shell.page, 'mouse');
    s.own.shell.page.focus();
    s.ask(s.tab);
    popup.floating.close();
    vi.advanceTimersByTime(400);
    expect(keys.now).toBe(s.own.shell.page);
  });

  it('a popup that goes gives it back to the card', () => {
    const s = world();
    s.tab.page.focus();
    const card = s.ask(s.tab);
    const popup = popupIn(s);
    popup.view.page.focus();
    vi.advanceTimersByTime(400);
    popup.floating.close();
    expect(keys.now).toBe(card.view.page);
    vi.advanceTimersByTime(400);
    expect(keys.now).toBe(card.view.page);
  });

  it('a save-password box that goes gives it back to the card', () => {
    const s = world();
    s.tab.page.focus();
    const card = s.ask(s.tab);
    s.w.setPopoverOver(true);
    s.cardsOfSize();
    s.w.setBoxes(newBox());
    vi.advanceTimersByTime(400);
    expect(keys.now).toBe(s.own.popover.page);
    s.w.setPopoverOver(false);
    s.w.setPopoverSize(0, 0);
    s.w.setCards(false);
    s.w.setBoxes([]);
    s.tab.page.focus();
    vi.advanceTimersByTime(400);
    expect(keys.now).toBe(card.view.page);
  });

  it.each([
    ['opened from the sidebar', 'shell'],
    ['opened over the page', 'page'],
  ] as const)('a list %s goes as your page asks, and the card that takes its place has it', (_what, from) => {
    const s = world();
    (from === 'shell' ? s.own.shell : s.tab).page.focus();
    s.w.openOverlay('downloads', '', null, from);
    expect(keys.now).toBe(s.own.overlay.page);
    const card = s.ask(s.tab);
    expect(s.own.overlay.getVisible()).toBe(false);
    expect(keys.now).toBe(card.view.page);
  });

  it('another pane asking leaves your list, and your keys in it', () => {
    const s = world({ split: true });
    s.tab.page.focus();
    s.w.openOverlay('downloads', '');
    const other = s.ask(s.beside);
    expect(s.own.overlay.getVisible()).toBe(true);
    expect(keys.now).toBe(s.own.overlay.page);
    expect(other.waits()).toBe(true);
    s.w.closeOverlay(undefined, true);
    expect(keys.now).toBe(s.tab.page);
    vi.advanceTimersByTime(400);
    expect(other.waits()).toBe(false);
  });
});

describe('S2: a find asked for under a card waits only while you type nowhere else', () => {
  const asked = () => {
    const s = world();
    s.tab.page.focus();
    const card = s.ask(s.tab);
    s.cardsOfSize(360, 60);
    s.w.focusPopover();
    expect(keys.now).toBe(card.view.page);
    return { s, card };
  };
  const goes = (s: ReturnType<typeof world>, card: ReturnType<ReturnType<typeof world>['ask']>) => {
    card.dialog.hide();
    return vi.advanceTimersByTimeAsync(400);
  };

  it('it has the keyboard as the card goes', async () => {
    const { s, card } = asked();
    await goes(s, card);
    expect(keys.now).toBe(s.own.popover.page);
  });

  it.each([
    ['you went to the sidebar', (s: ReturnType<typeof world>) => (s.own.shell.page.focus(), reaches(s.own.shell.page, 'mouse'))],
    ['you were in the sidebar and typed there', (s: ReturnType<typeof world>) => (s.own.shell.page.focus(), reaches(s.own.shell.page, { key: 'a' }))],
  ])('not if %s since: the card going leaves you where you type', async (_what, since) => {
    const { s, card } = asked();
    since(s);
    await goes(s, card);
    expect(keys.now).toBe(s.own.shell.page);
  });

  it.each([
    ['pressed', 'mouse'],
    ['typed', { key: 'a' }],
  ] as const)('nor if you %s in the sidebar it was asked from', async (_what, input) => {
    const s = world();
    s.own.shell.page.focus();
    const card = s.ask(s.tab);
    s.cardsOfSize(360, 60);
    s.w.focusPopover();
    reaches(s.own.shell.page, input);
    await goes(s, card);
    expect(keys.now).toBe(s.own.shell.page);
  });
});

describe('S3: with a sign-in box over the card, the box has the keyboard again whatever went', () => {
  const box = (s: ReturnType<typeof world>) => {
    s.w.setPopoverOver(true);
    s.cardsOfSize();
    s.w.setBoxes(newBox());
    expect(keys.now).toBe(s.own.popover.page);
  };
  const settled = () => vi.advanceTimersByTime(400);

  it('(a) the list you opened goes as your page asks', () => {
    const s = world();
    s.tab.page.focus();
    box(s);
    s.w.openOverlay('downloads', '');
    s.ask(s.tab);
    settled();
    expect(s.own.overlay.getVisible()).toBe(false);
    expect(keys.now).toBe(s.own.popover.page);
  });

  it.each([
    ['the box came while the card had the keyboard', false],
    ['the box came while the bar was open', true],
  ])('(b) the command bar over a card, Esc: %s', (_what, during) => {
    const s = world();
    s.tab.page.focus();
    s.ask(s.tab);
    if (!during) box(s);
    s.w.openOverlay('new', '');
    if (during) {
      s.w.setPopoverOver(true);
      s.cardsOfSize();
      s.w.setBoxes(newBox());
    }
    s.w.closeOverlay(undefined, true);
    settled();
    expect(keys.now).toBe(s.own.popover.page);
  });

  it.each(['page', 'shell'] as const)('(c) the page asks while the bar is open (from the %s), Esc: never the asking page', (from) => {
    const s = world();
    (from === 'page' ? s.tab : s.own.shell).page.focus();
    box(s);
    s.w.openOverlay('new', '', null, from);
    s.ask(s.tab);
    s.w.closeOverlay(undefined, true);
    settled();
    expect(keys.now).toBe(s.own.popover.page);
  });

  it.each([
    // You left the box for the sidebar: it isn't given back, and the page and its covered card can't have it.
    ['with the box, left: nowhere to go', true],
    ['with none, the card', false],
  ])('(d) a press in the sidebar as it’s out, and it slides in: %s', (_what, boxed) => {
    const s = world();
    s.w.setSidebar('collapsed', 240);
    s.tab.page.focus();
    if (boxed) box(s);
    const card = s.ask(s.tab);
    s.w.setPeek(true);
    s.own.shell.page.focus();
    reaches(s.own.shell.page, 'mouse');
    s.w.setPeek(false);
    settled();
    expect(keys.now).toBe(boxed ? s.own.shell.page : card.view.page);
  });
});

describe('S4: a popup you open is never under a card with the keyboard', () => {
  it.each([
    ['opened from the sidebar', 'shell'],
    ['opened from the page', 'page'],
  ])('the page asks while it loads, %s: it goes over the card as it shows', (_what, from) => {
    const s = world();
    (from === 'shell' ? s.own.shell : s.tab).page.focus();
    const popup = new SimView();
    popup.setBounds({ x: -900, y: 0, width: 800, height: 600 });
    s.w.showFloating({ view: popup as unknown as WebContentsView, close: vi.fn() });
    const card = s.ask(s.tab);
    popup.setBounds({ x: 700, y: 60, width: 400, height: 500 });
    popup.page.focus();
    vi.advanceTimersByTime(400);
    expect(keys.now).toBe(popup.page);
    expect(s.above(popup, card.view)).toBe(true);
    expect(card.waits()).toBe(true);
  });
});

describe('an extension’s popup still loading', () => {
  it('is nowhere to give the keyboard back to', () => {
    const s = world();
    s.w.setSidebar('collapsed', 240);
    s.tab.page.focus();
    const offstage = () => {
      const view = new SimView();
      view.setBounds({ x: -900, y: 0, width: 800, height: 600 });
      const floating = { view: view as unknown as WebContentsView, close: vi.fn(() => s.w.releaseFloating(floating)) };
      s.w.showFloating(floating);
      return { view, floating };
    };
    const first = offstage();
    first.view.setBounds({ x: 700, y: 60, width: 300, height: 300 });
    first.view.page.focus();
    s.w.setPeek(true);
    s.own.shell.page.focus();
    first.floating.close();
    const second = offstage();
    s.w.setPeek(false);
    expect(keys.now).not.toBe(second.view.page);
    expect(keys.now).toBe(s.tab.page);
  });
});

describe('S5: only what has to move does', () => {
  it.each([
    ['a tab dragged', (s: ReturnType<typeof world>, on: boolean) => s.w.setLifted(on)],
    ['the sidebar out', (s: ReturnType<typeof world>, on: boolean) => s.w.setPeek(on)],
  ])('%s with the keyboard in the shell: no page is taken off, and the shell keeps it', (_what, raise) => {
    const s = world({ split: true });
    s.own.shell.page.focus();
    const card = s.ask(s.tab);
    const taken = vi.spyOn(s.window.contentView, 'removeChildView');
    raise(s, true);
    expect(keys.now).toBe(s.own.shell.page);
    raise(s, false);
    expect(keys.now).toBe(s.own.shell.page);
    // Only the shell moves, and the card that goes under it and comes back: no page, and nothing else of Chord's.
    expect([...new Set(taken.mock.calls.map(([view]) => view))].sort((a) => (a === s.own.shell ? -1 : 1))).toEqual([s.own.shell, card.view]);
  });
});

describe('S5, with the keyboard on a page', () => {
  it('the sidebar out and back moves the shell alone', () => {
    const s = world({ split: true });
    s.tab.page.focus();
    const taken = vi.spyOn(s.window.contentView, 'removeChildView');
    s.w.setPeek(true);
    s.w.setPeek(false);
    expect(taken.mock.calls.map(([view]) => view)).toEqual([s.own.shell, s.own.shell]);
    expect(keys.now).toBe(s.tab.page);
  });
});

describe('what else the order holds', () => {
  it('a pane’s docked developer tools are in the window, over the shell, and go with their pane', () => {
    const s = world();
    const tools = new SimView();
    s.w.showTabs([s.tab] as unknown as WebContentsView[], 0, null, [{ view: tools as unknown as WebContentsView, tab: 't1' }]);
    expect(s.above(tools, s.own.shell)).toBe(true);
    s.w.showTabs([s.tab] as unknown as WebContentsView[], 0, null, []);
    expect(s.views).not.toContain(tools);
  });

  it('your list stays as another pane asks while your own page has been asking', () => {
    const s = world({ split: true });
    s.tab.page.focus();
    s.ask(s.tab);
    s.w.openOverlay('downloads', '');
    s.ask(s.beside);
    expect(s.own.overlay.getVisible()).toBe(true);
  });

  it('a Peek growing into the frame has no card on it till it’s a tab', () => {
    const s = world();
    const peek = new SimView();
    s.w.openPeek(peek as unknown as WebContentsView, info, 0);
    vi.advanceTimersByTime(50);
    const card = s.ask(peek);
    expect(s.views).toContain(card.view);
    s.w.growPeekToFrame(true, vi.fn());
    expect(s.views).not.toContain(card.view);
  });

  it.each([
    ['the menu under a field, before it’s said it has', (s: ReturnType<typeof world>) => (s.w.ensureMenuView(), s.own.menuView!)],
    ['Peek’s page', (s: ReturnType<typeof world>) => {
      const peek = new SimView();
      s.w.openPeek(peek as unknown as WebContentsView, info, 0);
      vi.advanceTimersByTime(50);
      return peek;
    }],
    ['a page filling the screen', (s: ReturnType<typeof world>) => (s.w.setPageFullScreen(true), s.tab)],
  ])('%s gone: the window is laid out without it, and nothing throws', (_what, make) => {
    const s = world();
    const view = make(s);
    // Gone, with no word of it yet.
    view.page.destroyed = true;
    expect(() => s.w.setPeek(true)).not.toThrow();
    expect(s.views).not.toContain(view);
  });
});

/**
 * Anything, in any order: pages ask and are answered, you open and close things, boxes come, you click and type. After
 * each step the keyboard is where it may be (window-keys.ts' rules, over the whole window).
 */
/** Opus's read of 853629a4: places that gave the keyboard past the one function, and things it was told that weren't so. */
describe('the keyboard is settled from what’s there and where you put it, after every change', () => {
  type World = ReturnType<typeof world>;
  const press = (view: SimView) => (view.page.focus(), reaches(view.page, 'mouse'));
  const settled = () => vi.advanceTimersByTime(400);
  const behind = () => ((FakeWindow.focused = null), (keys.now = null), (keys.asked = 0));
  const inFront = (s: World) => ((FakeWindow.focused = s.window), s.window.emit('focus'), settled());
  const box = (s: World) => (s.w.setPopoverOver(true), s.cardsOfSize(), s.w.setBoxes(newBox()));
  const gone = (s: World) => (s.w.setPopoverOver(false), s.w.setPopoverSize(0, 0), s.w.setCards(false), s.w.setBoxes([]));
  const popup = (s: World) => {
    const view = new SimView();
    view.setBounds({ x: 700, y: 60, width: 400, height: 500 });
    const floating = { view: view as unknown as WebContentsView, close: vi.fn(() => s.w.releaseFloating(floating)) };
    s.w.showFloating(floating);
    return { view, close: () => floating.close() };
  };
  const tabs = (s: World, views: SimView[], focused = 0) =>
    s.w.showTabs(views as unknown as WebContentsView[], focused, views.length > 1 ? { direction: 'row', sizes: views.map(() => 1 / views.length) } : null, []);

  it.each([
    ['a page asks while the downloads list is open', (s: World) => (s.w.openOverlay('downloads', ''), () => void s.ask(s.tab))],
    ['a popup closes itself', (s: World) => {
      const it = popup(s);
      it.view.page.focus();
      return () => it.close();
    }],
    ['the popover’s cards go', (s: World) => (s.cardsOfSize(), s.w.focusPopover(), () => gone(s))],
    ['another tab comes', (s: World) => () => tabs(s, [s.beside])],
    ['a box asks', (s: World) => () => box(s)],
  ])('in a window behind, no view is given the keyboard (focus() brings the window forward): %s', (_what, set) => {
    const s = world();
    s.tab.page.focus();
    const then = set(s);
    behind();
    then();
    settled();
    expect(keys.asked).toBe(0);
    inFront(s);
    expect(keys.now).not.toBeNull();
  });

  it.each([
    ['nothing else', (): void => undefined, 'page'],
    ['the OS giving the shell the focus it had, as the window comes in front', (shell: SimView): void => void shell.page.emit('focus'), 'page'],
    ['a press in the sidebar first', (shell: SimView): void => void reaches(shell.page, 'mouse'), 'shell'],
    ['typing in the sidebar first', (shell: SimView): void => void reaches(shell.page, { key: 'a' }), 'shell'],
  ] as const)('a window that starts behind another: the shell takes the keyboard as it loads; then, with %s, the window comes in front', (_what, then, after) => {
    behind();
    FakeWindow.opensBehind = true;
    const w = new AppWindow({ id: 'w2' as WindowId, uiSession: {} as Session, bounds: null, sidebar: 'docked', sidebarWidth: 240, onBounds: vi.fn(), presenting: () => false, leftBoxes: undefined });
    FakeWindow.opensBehind = false;
    const window = (w as unknown as { window: FakeWindow }).window;
    window.content = { x: 0, y: 0, width: 1280, height: 820 };
    const shell = (w as unknown as { shell: SimView }).shell;
    shell.page.focus();
    keys.asked = 0;
    w.markShellPainted();
    w.markOverlayReady();
    const tab = new SimView();
    w.showTabs([tab] as unknown as WebContentsView[], 0, null, []);
    settled();
    expect(keys.asked).toBe(0);
    expect(keys.now).toBe(shell.page);
    const inFrontNow = () => ((FakeWindow.focused = window), window.emit('focus'));
    // A press brings the window in front first; the OS's focus comes as it does.
    if (after === 'shell') then(shell);
    inFrontNow();
    if (after === 'page') then(shell);
    settled();
    expect(keys.now).toBe(after === 'page' ? tab.page : shell.page);
  });

  it('back in front after it has been: where you were, not where it was told meanwhile', () => {
    const s = world();
    s.own.shell.page.focus();
    settled();
    behind();
    s.own.shell.page.focus();
    tabs(s, [s.beside]);
    settled();
    inFront(s);
    expect(keys.now).toBe(s.own.shell.page);
  });

  it('Peek’s sign-in box keeps the keyboard as Peek’s page lands', () => {
    const s = world();
    s.tab.page.focus();
    const peek = new SimView();
    s.w.openPeek(peek as unknown as WebContentsView, info, 100);
    box(s);
    settled();
    expect(keys.now).toBe(s.own.popover.page);
    expect(peek.page.focus).not.toHaveBeenCalled();
    gone(s);
    settled();
    expect(keys.now).toBe(peek.page);
  });

  it('a box you type in over Peek keeps the keyboard as Peek closes: never the asking page under it', () => {
    const s = world();
    s.tab.page.focus();
    const card = s.ask(s.tab);
    const peek = new SimView();
    s.w.openPeek(peek as unknown as WebContentsView, info, 0);
    settled();
    box(s);
    s.tab.page.focus.mockClear();
    s.w.closePeek();
    settled();
    expect(keys.now).toBe(s.own.popover.page);
    expect(s.tab.page.focus).not.toHaveBeenCalled();
    gone(s);
    settled();
    expect(keys.now).toBe(card.view.page);
  });

  it('a box you type in keeps the keyboard as the tab under it is replaced; the new page has it once the box goes', () => {
    const s = world();
    s.tab.page.focus();
    box(s);
    const other = new SimView();
    tabs(s, [other]);
    settled();
    expect(keys.now).toBe(s.own.popover.page);
    expect(other.page.focus).not.toHaveBeenCalled();
    gone(s);
    settled();
    expect(keys.now).toBe(other.page);
  });

  it('the sidebar slid away from a page behind Chord’s error: the page you don’t see isn’t given the keyboard', () => {
    const s = world();
    s.w.setSidebar('collapsed', 240);
    s.tab.page.focus();
    s.w.setHiddenPanes(new Set([s.tab.page as unknown as WebContents]));
    s.w.setPeek(true);
    press(s.own.shell);
    s.tab.page.focus.mockClear();
    s.w.setPeek(false);
    settled();
    expect(s.tab.page.focus).not.toHaveBeenCalled();
    expect(keys.now).toBe(s.own.shell.page);
  });

  it('a press in the popover is where you put it: its cards going, you’re where you were before that', () => {
    const s = world();
    s.tab.page.focus();
    s.cardsOfSize();
    press(s.own.shell);
    press(s.own.popover);
    s.w.setPopoverSize(0, 0);
    s.w.setCards(false);
    settled();
    expect(keys.now).toBe(s.own.shell.page);
  });

  it('a press on a page’s card is where you put it', () => {
    const s = world();
    s.tab.page.focus();
    const card = s.ask(s.tab);
    press(s.own.shell);
    press(card.view);
    const it = popup(s);
    it.view.page.focus();
    it.close();
    settled();
    expect(keys.now).toBe(card.view.page);
  });

  it('a popup that closes as you switch panes doesn’t take you back to the pane you left', () => {
    const s = world({ split: true });
    s.tab.page.focus();
    popup(s).view.page.focus();
    s.tab.page.focus.mockClear();
    tabs(s, [s.tab, s.beside], 1);
    settled();
    expect(keys.now).toBe(s.beside.page);
    expect(s.tab.page.focus).not.toHaveBeenCalled();
  });

  it('a save-password box that comes after the card has the keyboard: it asks for none, so the card keeps it, and drops every key', () => {
    const s = world();
    s.tab.page.focus();
    const card = s.ask(s.tab);
    expect(keys.now).toBe(card.view.page);
    s.w.setPopoverOver(true);
    s.cardsOfSize();
    settled();
    expect(keys.now).toBe(card.view.page);
    expect(reaches(card.view.page, { key: 'Enter' })).toBe(false);
    gone(s);
    settled();
    expect(keys.now).toBe(card.view.page);
  });

  it('the same on switching to a tab that asks and has such a box', () => {
    const s = world();
    s.tab.page.focus();
    tabs(s, [s.beside]);
    const card = s.ask(s.beside);
    s.w.setPopoverOver(true);
    s.cardsOfSize();
    settled();
    expect(keys.now).toBe(card.view.page);
    expect(reaches(card.view.page, { key: 'Enter' })).toBe(false);
  });

  it.each([
    ['the bar open as it slides away', true],
    ['the bar closed first', false],
  ])('a sidebar that slid away doesn’t get the keyboard back: %s', (_what, open) => {
    const s = world();
    s.w.setSidebar('collapsed', 240);
    s.tab.page.focus();
    s.w.setPeek(true);
    press(s.own.shell);
    s.w.openOverlay('edit', '', null, 'shell');
    if (open) s.w.setPeek(false);
    s.w.closeOverlay(undefined, true);
    if (!open) s.w.setPeek(false);
    settled();
    expect(keys.now).toBe(s.tab.page);
  });

  it('F6 from your box goes past a page that asks under it, and F6 from there comes back to the box', () => {
    const s = world();
    s.tab.page.focus();
    s.ask(s.tab);
    box(s);
    settled();
    s.tab.page.focus.mockClear();
    s.w.focusRegion('page');
    expect(keys.now).toBe(s.own.shell.page);
    s.w.focusRegion('page');
    expect(keys.now).toBe(s.own.popover.page);
    expect(s.tab.page.focus).not.toHaveBeenCalled();
  });

  it('the command bar opened from an extension’s popup, dismissed: where you were before the popup', () => {
    const s = world();
    s.tab.page.focus();
    popup(s).view.page.focus();
    s.w.openOverlay('new', '');
    s.w.closeOverlay(undefined, true);
    settled();
    expect(keys.now).toBe(s.tab.page);
  });

  it('a view that takes the focus as it’s shown isn’t you: the keyboard stays, and nothing returns there later', () => {
    const s = world({ split: true });
    s.tab.page.focus();
    s.w.setHiddenPanes(new Set([s.beside.page as unknown as WebContents]));
    const set = s.beside.setVisible;
    s.beside.setVisible = vi.fn((visible: boolean) => (set(visible), visible && s.beside.page.focus()));
    s.w.setHiddenPanes(new Set());
    expect(keys.now).toBe(s.tab.page);
    const it = popup(s);
    it.view.page.focus();
    it.close();
    expect(keys.now).toBe(s.tab.page);
  });

  it('Chord’s views that load out of sight never take the keyboard with them (#848); the shell, first on screen, may', () => {
    const s = world();
    s.w.ensureMenuView();
    const takes = (view: SimView) => view.options?.webPreferences?.['focusOnNavigation'];
    expect([s.own.popover, s.own.preview, s.own.overlay, s.own.menuView!].map(takes)).toEqual([false, false, false, false]);
    expect(takes(s.own.shell)).toBe(true);
  });

  it.each([
    ['a screen reader or a finger puts you there with no press Chord hears', false, 'shell'],
    ['its own load doesn’t', true, 'tab'],
  ] as const)('the shell taking the focus: %s', (_what, loading, after) => {
    const s = world();
    s.tab.page.focus();
    s.own.shell.page.isLoading = () => loading;
    s.own.shell.page.focus();
    box(s);
    gone(s);
    settled();
    expect(keys.now).toBe(after === 'shell' ? s.own.shell.page : s.tab.page);
  });

  it.each([
    ['a sign-in box', (s: World) => box(s)],
    ['find', (s: World) => (s.cardsOfSize(), s.w.focusPopover())],
  ])('%s you type in keeps the keyboard as an agent’s tab out of sight takes it', (_what, open) => {
    const s = world();
    s.tab.page.focus();
    open(s);
    const agent = new SimView();
    s.w.park([agent as unknown as WebContentsView]);
    agent.page.focus();
    settled();
    expect(keys.now).toBe(s.own.popover.page);
  });

  it('the sidebar slid away from a page that failed while it was out: somebody has the keyboard', () => {
    const s = world();
    s.w.setSidebar('collapsed', 240);
    s.tab.page.focus();
    s.w.setPeek(true);
    s.w.setHiddenPanes(new Set([s.tab.page as unknown as WebContents]));
    s.w.setPeek(false);
    settled();
    expect(keys.now).toBe(s.own.shell.page);
  });

  it('an agent’s click in the other pane isn’t you', () => {
    const s = world({ split: true });
    s.tab.page.focus();
    Object.assign(s.beside.page, { sendInputEvent: () => s.beside.page.focus() });
    sendAgentInput(s.beside.page as unknown as WebContents, [{ type: 'mouseDown', x: 1, y: 1, button: 'left', clickCount: 1 }], true);
    // Given back after the agent's action (control/page.ts).
    s.tab.page.focus();
    s.w.setHiddenPanes(new Set([s.tab.page as unknown as WebContents]));
    settled();
    expect(keys.now).not.toBe(s.beside.page);
  });

  it('a frame’s glide hiding the box doesn’t make it come again: where you went since keeps the keyboard', () => {
    const s = world();
    s.tab.page.focus();
    box(s);
    press(s.own.shell);
    let moving = true;
    Object.defineProperty((s.w as unknown as { snapshots: object }).snapshots, 'active', { configurable: true, get: () => moving });
    s.cardsOfSize();
    moving = false;
    s.cardsOfSize();
    settled();
    expect(keys.now).toBe(s.own.shell.page);
  });

  it.each([
    ['find', (s: World) => (s.cardsOfSize(), s.w.focusPopover())],
    ['a box with a yes to press', (s: World) => box(s)],
    ['the sidebar', (s: World) => press(s.own.shell)],
    ['the command bar, closed over it', (s: World) => (press(s.own.shell), s.w.setPageFullScreen(true), s.w.openOverlay('new', '', null, 'shell'), s.w.closeOverlay(undefined, true))],
  ])('a page that fills the screen has the keyboard, not what it hides: %s', (_what, there) => {
    const s = world();
    s.tab.page.focus();
    there(s);
    s.w.setPageFullScreen(true);
    settled();
    expect(keys.now).toBe(s.tab.page);
  });

  it('a box that asked under a full screen has the keyboard as the page leaves it', () => {
    const s = world();
    s.tab.page.focus();
    s.w.setPageFullScreen(true);
    box(s);
    settled();
    expect(keys.now).toBe(s.tab.page);
    s.w.setPageFullScreen(false);
    settled();
    expect(keys.now).toBe(s.own.popover.page);
  });

  it('a card covered and free again at once waits its moment anew: it’s told, not only looked at now and then', () => {
    const s = world();
    s.tab.page.focus();
    const card = s.ask(s.tab);
    const was = card.shown();
    s.w.openOverlay('new', '');
    s.w.closeOverlay(undefined, true);
    expect(card.shown()).toBeGreaterThan(was);
  });

  it('a page that takes the focus can settle again at once (a pane becomes yours): nothing of the first change is left over', () => {
    const s = world({ split: true });
    const a = new SimView();
    const b = new SimView();
    let inside: boolean | null = null;
    // Browser's listener, there before the window's: the pane you focus is the one you're on.
    b.page.on('focus', () => {
      if (inside !== null) return;
      s.w.showTabs([a, b] as unknown as WebContentsView[], 1, { direction: 'row', sizes: [0.5, 0.5] }, []);
      inside = (s.w as unknown as { settling: boolean }).settling;
    });
    tabs(s, [a, b]);
    b.page.focus.mockClear();
    s.w.focusRegion('page');
    s.w.showTabs([a, b] as unknown as WebContentsView[], 1, { direction: 'row', sizes: [0.5, 0.5] }, []);
    settled();
    // Still the outer call's own focus once the inner one is done: its events aren't taken for yours.
    expect(inside).toBe(true);
    expect(keys.now).toBe(b.page);
  });

  it('Peek closing by itself leaves you in the sidebar', () => {
    const s = world();
    s.tab.page.focus();
    s.w.openPeek(new SimView() as unknown as WebContentsView, info, 0);
    settled();
    s.w.focusRegion('shell');
    s.w.closePeek();
    settled();
    expect(keys.now).toBe(s.own.shell.page);
  });

  it('where settling moves you isn’t where you put it: back from a popup, you’re where you were', () => {
    const s = world({ split: true });
    s.beside.page.focus();
    s.tab.page.focus();
    s.w.setHiddenPanes(new Set([s.tab.page as unknown as WebContents]));
    expect(keys.now).toBe(s.beside.page);
    s.w.setHiddenPanes(new Set());
    const it = popup(s);
    it.view.page.focus();
    it.close();
    expect(keys.now).toBe(s.tab.page);
  });

  it('a tab out of sight taking the keyboard isn’t you, though it was your pane before', () => {
    const s = world({ split: true });
    s.beside.page.focus();
    s.tab.page.focus();
    tabs(s, [s.tab]);
    s.w.park([s.beside as unknown as WebContentsView]);
    s.beside.page.focus();
    settled();
    expect(keys.now).toBe(s.tab.page);
    s.w.park([]);
    tabs(s, [s.tab, s.beside]);
    const it = popup(s);
    it.view.page.focus();
    it.close();
    expect(keys.now).toBe(s.tab.page);
  });

  it.each([
    ['dismissed: back where you were', true, 'shell'],
    ['after a pick: the page', false, 'tab'],
  ] as const)('the command bar opened from the sidebar, %s', (_what, dismissed, after) => {
    const s = world();
    s.tab.page.focus();
    press(s.own.shell);
    s.w.openOverlay('edit', '', null, 'shell');
    s.w.closeOverlay(undefined, dismissed);
    settled();
    expect(keys.now).toBe(after === 'shell' ? s.own.shell.page : s.tab.page);
  });

  it('a list closing after a pick leaves the keyboard where you’ve gone since', () => {
    const s = world();
    s.tab.page.focus();
    s.w.openOverlay('downloads', '');
    s.w.focusRegion('shell');
    s.w.closeOverlay();
    settled();
    expect(keys.now).toBe(s.own.shell.page);
  });

  it('nothing goes back to another pane that asks: not even where you were', () => {
    const s = world({ split: true });
    s.beside.page.focus();
    s.tab.page.focus();
    s.ask(s.beside);
    s.beside.page.focus.mockClear();
    s.w.setHiddenPanes(new Set([s.tab.page as unknown as WebContents]));
    settled();
    expect(s.beside.page.focus).not.toHaveBeenCalled();
  });
});

/** With popup.ts itself: its page is loading off the window until it says its size. */
describe('an extension’s popup while it loads', () => {
  const settled = () => vi.advanceTimersByTime(1_000);
  const press = (view: SimView) => (view.page.focus(), reaches(view.page, 'mouse'));
  const box = (s: ReturnType<typeof world>) => (s.w.setPopoverOver(true), s.cardsOfSize(), s.w.setBoxes(newBox()));
  function open(s: ReturnType<typeof world>) {
    const closed = vi.fn();
    // Its own card, with what its page asks, as browser.ts reads it (#750).
    const cardHasKeys = (): boolean => Boolean(pageOf(s.cards.over(popup.view.webContents) ?? undefined)?.isFocused());
    const popup: InstanceType<typeof ExtensionPopup> = new ExtensionPopup(s.w, { extensionId: 'x', session: {} as Session, url: 'chrome-extension://x/popup.html', anchor: null, openTab: vi.fn(), made: vi.fn(), cardHasKeys, onClosed: closed, freeIfStuck: async () => false, wasEnded: () => false, stillStuck: vi.fn() });
    const view = popup.view as unknown as SimView;
    const says = () => view.page.emit('console-message', { level: 'debug', frame: undefined, message: 'chord-popup-size:300x200' });
    return { popup, view, closed, says };
  }

  it('shows with the keyboard where you opened it and waited', () => {
    const s = world();
    s.tab.page.focus();
    const it = open(s);
    settled();
    // Loading, it has no keyboard: its view isn't given any as it loads (focusOnNavigation off).
    expect(keys.now).toBe(s.tab.page);
    it.says();
    settled();
    expect(it.popup.isClosed).toBe(false);
    expect(keys.now).toBe(it.view.page);
  });

  it('closes as a box that asks opens: what you type into the box never reaches it', () => {
    const s = world();
    s.tab.page.focus();
    const it = open(s);
    box(s);
    it.says();
    settled();
    expect(it.popup.isClosed).toBe(true);
    expect(keys.now).toBe(s.own.popover.page);
  });

  it('closes as its window goes behind: it never shows with a focus() that would bring Chord forward', () => {
    const s = world();
    s.tab.page.focus();
    const it = open(s);
    FakeWindow.focused = null;
    keys.now = null;
    s.window.emit('blur');
    keys.asked = 0;
    it.says();
    settled();
    expect(keys.asked).toBe(0);
    expect(it.popup.isClosed).toBe(true);
  });

  it('shown to a window already behind, nobody is given the keyboard', () => {
    const s = world();
    s.tab.page.focus();
    FakeWindow.focused = null;
    keys.now = null;
    const it = open(s);
    keys.asked = 0;
    it.says();
    settled();
    expect(keys.asked).toBe(0);
  });

  it.each([
    ['the page', 'nothing up', (s: ReturnType<typeof world>) => s.tab, () => undefined],
    ['the page', 'a save-password box up, which doesn’t ask', (s: ReturnType<typeof world>) => s.tab, (s: ReturnType<typeof world>) => (s.w.setPopoverOver(true), void s.cardsOfSize())],
    ['the sidebar', 'a box that asked before it opened', (s: ReturnType<typeof world>) => s.own.shell, (s: ReturnType<typeof world>) => void box(s)],
  ])('closes as you press %s while it loads, with %s', (_where, _with, at, up) => {
    const s = world();
    s.tab.page.focus();
    up(s);
    settled();
    const it = open(s);
    settled();
    expect(keys.now).not.toBe(it.view.page);
    press(at(s));
    settled();
    expect(it.popup.isClosed).toBe(true);
    expect(keys.now).toBe(at(s).page);
  });

  it('closes as you press the page that has the keyboard, before it has taken any: no focus says so, the press does', () => {
    const s = world();
    s.tab.page.focus();
    const it = open(s);
    s.tab.page.emit('input-event', {}, { type: 'mouseDown' });
    expect(it.popup.isClosed).toBe(true);
    expect(keys.now).toBe(s.tab.page);
  });

  const developerTools = (s: ReturnType<typeof world>) => {
    const view = new SimView();
    s.w.showTabs([s.tab] as unknown as WebContentsView[], 0, null, [{ view: view as unknown as WebContentsView, tab: 't' }]);
    return view;
  };
  const reader = (s: ReturnType<typeof world>) => {
    const view = new SimView();
    s.w.showTabs([view] as unknown as WebContentsView[], 0, null, []);
    return view;
  };
  const peek = (s: ReturnType<typeof world>) => {
    const view = new SimView();
    s.w.openPeek(view as unknown as WebContentsView, info, 0);
    return view;
  };

  it.each([
    ['docked developer tools', developerTools],
    ['Reader view', reader],
    ['Peek', peek],
  ])('closes as you press in %s, which has the keyboard already', (_what, there) => {
    const s = world();
    s.tab.page.focus();
    const view = there(s);
    settled();
    view.page.focus();
    const it = open(s);
    view.page.emit('input-event', {}, { type: 'mouseDown' });
    expect(it.popup.isClosed).toBe(true);
  });

  it('an agent’s press in the page leaves it loading', () => {
    const s = world();
    s.tab.page.focus();
    const it = open(s);
    Object.assign(s.tab.page, { sendInputEvent: () => s.tab.page.emit('input-event', {}, { type: 'mouseDown' }) });
    sendAgentInput(s.tab.page as unknown as WebContents, [{ type: 'mouseDown', x: 1, y: 1, button: 'left', clickCount: 1 }], true);
    expect(it.popup.isClosed).toBe(false);
  });

  it('closes as a screen reader puts you in a page, with no press', () => {
    const s = world({ split: true });
    s.tab.page.focus();
    const it = open(s);
    s.beside.page.focus();
    expect(it.popup.isClosed).toBe(true);
  });

  it('once shown, stays open when focus leaves Chord entirely and closes when focus moves to another Chord window', () => {
    const s = world();
    s.tab.page.focus();
    const it = open(s);
    it.says();
    settled();
    expect(it.popup.isClosed).toBe(false);

    // Focus leaves Chord entirely (another app): stays open.
    FakeWindow.focused = null;
    keys.now = null;
    it.view.page.emit('blur');
    settled();
    expect(it.popup.isClosed).toBe(false);

    // Focus moves to another Chord window: closes on blur.
    const other = world();
    FakeWindow.focused = other.window;
    other.tab.page.focus();
    it.view.page.emit('blur');
    settled();
    expect(it.popup.isClosed).toBe(true);
    expect(it.closed).toHaveBeenCalledWith('blur');
  });

  it('closes as you press a page’s card', () => {
    const s = world();
    s.tab.page.focus();
    const card = s.ask(s.tab);
    const it = open(s);
    reaches(card.view.page, 'mouse');
    expect(it.popup.isClosed).toBe(true);
  });

  it('opened while a box asks, it’s yours: you opened it, and it has the keyboard once it shows', () => {
    const s = world();
    s.tab.page.focus();
    box(s);
    const it = open(s);
    settled();
    expect(keys.now).toBe(s.own.popover.page);
    it.says();
    settled();
    expect(keys.now).toBe(it.view.page);
  });

  it('the page it came from asks while it loads: the card has the keyboard meanwhile, and it still shows, over the card, with the keyboard (S4)', () => {
    const s = world();
    s.tab.page.focus();
    const it = open(s);
    const card = s.ask(s.tab);
    settled();
    expect(keys.now).toBe(card.view.page);
    it.says();
    settled();
    expect(it.popup.isClosed).toBe(false);
    expect(keys.now).toBe(it.view.page);
    expect(card.waits()).toBe(true);
  });

  it.each([
    ['the page’s card', (_s: ReturnType<typeof world>, card: SimView) => card],
    ['the page it came from', (s: ReturnType<typeof world>) => s.tab],
  ])('shown to a window that’s behind, as the page asks: you come back with the keyboard in %s, and it stays', (_where, back) => {
    const s = world();
    s.tab.page.focus();
    FakeWindow.focused = null;
    const it = open(s);
    const card = s.ask(s.tab).view;
    it.says();
    settled();
    expect(it.popup.isClosed).toBe(false);
    FakeWindow.focused = s.window;
    back(s, card).page.focus();
    s.window.emit('focus');
    settled();
    expect(it.popup.isClosed).toBe(false);
    expect(keys.now).toBe(it.view.page);
  });
});

describe('a sidebar that slid away behind another window (#797)', () => {
  it('doesn’t keep the keyboard as you come back to Chord', () => {
    const s = world();
    s.w.setSidebar('collapsed', 240);
    s.tab.page.focus();
    s.w.setPeek(true);
    s.own.shell.page.focus();
    reaches(s.own.shell.page, 'mouse');
    FakeWindow.focused = null;
    keys.now = null;
    s.w.setPeek(false);
    FakeWindow.focused = s.window;
    // The OS gives it back to the view that had it.
    keys.now = s.own.shell.page;
    s.own.shell.page.emit('focus');
    s.window.emit('focus');
    vi.advanceTimersByTime(400);
    expect(keys.now).toBe(s.tab.page);
  });
});

/**
 * A box's own arming (popover/prompt-keys.ts), joined to the window as the popover wires it: it waits its moment again
 * each time main says the cards moved, which main says before it gives them the keyboard.
 */
function arming(s: ReturnType<typeof world>) {
  const keys = new PromptKeys();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const again = () => {
    keys.disarm();
    clearTimeout(timer);
    timer = setTimeout(() => keys.arm(), durations.promptInputDelay);
  };
  s.w.onPopoverMoved = again;
  again();
  /** Whether an Enter pressed now would answer what's in it. */
  const answers = () => {
    const ok = keys.keydown({ key: 'Enter', repeat: false });
    keys.keyup({ key: 'Enter' });
    return ok;
  };
  return { again, answers };
}

type Boxed = ReturnType<typeof world>;
/** A box that takes a secret or a yes, as Browser puts it up. */
const askingBox = (s: Boxed) => (s.w.setPopoverOver(true), s.cardsOfSize(), s.w.setBoxes(newBox()));
const boxAnswered = (s: Boxed) => (s.w.setPopoverOver(false), s.w.setPopoverSize(0, 0), s.w.setCards(false), s.w.setBoxes([]));
/** A press, as Electron tells main of it: the view takes the keyboard if it hadn't it, and hears the button go down. */
function pressOn(view: SimView, at: { x: number; y: number } = { x: 1, y: 1 }) {
  view.page.focus();
  view.page.emit('before-mouse-event', { preventDefault: vi.fn() }, { type: 'mouseDown', ...at });
  view.page.emit('input-event', {}, { type: 'mouseDown', ...at });
}
function popupOf(s: Boxed, bounds = { x: 700, y: 60, width: 400, height: 500 }) {
  const view = new SimView();
  view.setBounds(bounds);
  const floating = { view: view as unknown as WebContentsView, close: vi.fn(() => s.w.releaseFloating(floating)) };
  s.w.showFloating(floating);
  return { view, close: () => floating.close() };
}
const settle = () => vi.advanceTimersByTime(1_000);
const fillsAndLeaves = (s: Boxed) => (s.w.setPageFullScreen(true), settle(), s.w.setPageFullScreen(false));
const barAndBack = (s: Boxed) => (s.w.openOverlay('new', ''), settle(), s.w.closeOverlay(undefined, true));

describe('a box you left never gets the keyboard back by itself (#797)', () => {
  const leaves: [string, (s: Boxed) => void][] = [
    ['a press in the page', (s) => pressOn(s.tab)],
    ['a press in the sidebar', (s) => pressOn(s.own.shell)],
    ['a key typed in the sidebar', (s) => (s.own.shell.page.focus(), void reaches(s.own.shell.page, { key: 'a' }))],
    ['F6 to the sidebar', (s) => s.w.focusRegion('shell')],
    ['F6 to the page', (s) => s.w.focusRegion('page')],
    ['a screen reader putting you in the page', (s) => s.tab.page.focus()],
    [
      'a press in the menu under a field',
      (s) => {
        s.w.ensureMenuView();
        s.w.setMenuAnchor({ contents: s.tab.page as unknown as WebContents, rect: { x: 100, y: 500, width: 200, height: 30 }, zoom: 1 });
        s.w.setMenuSize(200, 100);
        pressOn(s.own.menuView!);
      },
    ],
  ];
  const then: [string, (s: Boxed) => void][] = [
    ['the page fills the screen and leaves', fillsAndLeaves],
    ['the page asks', (s) => void s.ask(s.tab)],
    ['you open the command bar and dismiss it', barAndBack],
    ['a popup opens and closes', (s) => {
      const popup = popupOf(s);
      popup.view.page.focus();
      popup.close();
    }],
    ['the page doesn’t load', (s) => s.w.setHiddenPanes(new Set([s.tab.page as unknown as WebContents]))],
  ];

  it.each(leaves.flatMap(([how, leave]) => then.map(([what, go]) => [how, what, leave, go] as const)))('left by %s; %s: the box isn’t given it', (_how, _what, leave, go) => {
    const s = world();
    s.tab.page.focus();
    askingBox(s);
    settle();
    expect(keys.now).toBe(s.own.popover.page);
    leave(s);
    settle();
    expect(keys.now).not.toBe(s.own.popover.page);
    s.own.popover.page.focus.mockClear();
    go(s);
    settle();
    expect(s.own.popover.page.focus).not.toHaveBeenCalled();
    expect(keys.now).not.toBe(s.own.popover.page);
  });

  it('the page you went back to starts to ask: not the box, and never the page', () => {
    const s = world();
    s.tab.page.focus();
    askingBox(s);
    settle();
    pressOn(s.tab);
    const card = s.ask(s.tab);
    settle();
    expect(card.waits()).toBe(true);
    expect(keys.now).not.toBe(s.own.popover.page);
    expect(keys.now).not.toBe(s.tab.page);
    boxAnswered(s);
    settle();
    expect(keys.now).not.toBe(s.tab.page);
  });

  it('left by a press on another pane’s card', () => {
    const s = world({ split: true });
    s.tab.page.focus();
    const card = s.ask(s.beside);
    askingBox(s);
    settle();
    expect(card.waits()).toBe(false);
    pressOn(card.view);
    settle();
    fillsAndLeaves(s);
    settle();
    expect(keys.now).not.toBe(s.own.popover.page);
  });

  it('a press in the page that fills the screen leaves a box you had seen: it doesn’t come back with the frame', () => {
    const s = world();
    s.tab.page.focus();
    askingBox(s);
    settle();
    s.w.setPageFullScreen(true);
    settle();
    expect(keys.now).toBe(s.tab.page);
    // It has the keyboard already: no focus says you pressed it.
    pressOn(s.tab);
    s.w.setPageFullScreen(false);
    settle();
    expect(keys.now).toBe(s.tab.page);
  });

  it('a box that came up under a full-screen page isn’t left by what you do there: it has the keyboard as it’s first seen', () => {
    const s = world();
    s.tab.page.focus();
    s.w.setPageFullScreen(true);
    askingBox(s);
    settle();
    pressOn(s.tab);
    s.w.setPageFullScreen(false);
    settle();
    expect(keys.now).toBe(s.own.popover.page);
  });

  it.each([
    ['the command bar opened from it and dismissed', barAndBack],
    ['an extension’s popup opened from it, which closes', (s: Boxed) => {
      const popup = popupOf(s);
      popup.view.page.focus();
      settle();
      popup.close();
    }],
    ['the page under it filling the screen and leaving', fillsAndLeaves],
  ])('not left: %s', (_what, go) => {
    const s = world();
    s.tab.page.focus();
    askingBox(s);
    settle();
    go(s);
    settle();
    expect(keys.now).toBe(s.own.popover.page);
  });

  it.each([
    ['you press in it', (s: Boxed) => pressOn(s.own.popover)],
    ['F6', (s: Boxed) => s.w.focusRegion('popover')],
  ])('brought back as %s, it’s yours again', (_what, bring) => {
    // Yours: what you open from it and dismiss brings you back.
    const s = world();
    s.tab.page.focus();
    askingBox(s);
    settle();
    pressOn(s.tab);
    bring(s);
    settle();
    expect(keys.now).toBe(s.own.popover.page);
    barAndBack(s);
    settle();
    expect(keys.now).toBe(s.own.popover.page);
  });

  it('another box that asks has the keyboard, whatever you did with the last', () => {
    const s = world();
    s.tab.page.focus();
    askingBox(s);
    settle();
    pressOn(s.tab);
    boxAnswered(s);
    askingBox(s);
    settle();
    expect(keys.now).toBe(s.own.popover.page);
  });
});

describe('each time Chord gives a box the keyboard, and each time it comes into view again, it waits its moment anew (#797)', () => {
  const behind = () => ((FakeWindow.focused = null), (keys.now = null));
  const inFront = (s: Boxed) => ((FakeWindow.focused = s.window), s.window.emit('focus'), vi.advanceTimersByTime(0));
  const savePassword = (s: Boxed) => (s.w.setPopoverOver(true), void s.cardsOfSize());

  type Act = (s: Boxed) => unknown;
  const given: [string, Act, Act][] = [
    ['it asks', () => undefined, askingBox],
    ['F6 brings you back to it', (s) => (askingBox(s), pressOn(s.own.shell)), (s) => s.w.focusRegion('popover')],
    ['the command bar opened from it is dismissed', (s) => (askingBox(s), s.w.openOverlay('new', '')), (s) => s.w.closeOverlay(undefined, true)],
    ['a popup opened from it closes', (s) => {
      askingBox(s);
      const popup = popupOf(s);
      popup.view.page.focus();
      return popup;
    }, (s) => s.w.closeFloating()],
    ['the page that filled the screen over it leaves', (s) => (askingBox(s), s.w.setPageFullScreen(true)), (s) => s.w.setPageFullScreen(false)],
    ['a box that came under a full-screen page is first seen', (s) => (s.w.setPageFullScreen(true), askingBox(s)), (s) => s.w.setPageFullScreen(false)],
    ['a save-password box, by F6', savePassword, (s) => s.w.focusRegion('popover')],
    ['a box that asked while the window was behind, as you come back', (s) => (behind(), askingBox(s)), inFront],
  ];

  it.each(given)('given the keyboard: %s', (_what, set, act) => {
    const s = world();
    s.tab.page.focus();
    const box = arming(s);
    set(s);
    settle();
    const page = s.own.popover.page;
    const take = page.focus.getMockImplementation()!;
    /** Whether an Enter at the very moment the keyboard moved would have answered. */
    const then: boolean[] = [];
    page.focus.mockImplementation(() => {
      const was = keys.now;
      take();
      if (was !== page && keys.now === page) then.push(box.answers());
    });
    act(s);
    vi.advanceTimersByTime(0);
    expect(keys.now).toBe(page);
    expect(then).toEqual([false]);
    vi.advanceTimersByTime(durations.promptInputDelay - 1);
    expect(box.answers()).toBe(false);
    settle();
    expect(box.answers()).toBe(true);
  });

  const back: [string, Act, Act][] = [
    ['the command bar over it closes', (s) => (pressOn(s.own.shell), s.w.openOverlay('new', '', null, 'shell')), (s) => s.w.closeOverlay(undefined, true)],
    ['the page over it leaves the full screen', (s) => (pressOn(s.tab), s.w.setPageFullScreen(true)), (s) => s.w.setPageFullScreen(false)],
    ['a popup over it closes', (s) => (pressOn(s.tab), popupOf(s)), (s) => s.w.closeFloating()],
  ];

  it.each(back)('back into view, without the keyboard: %s', (_what, set, act) => {
    const s = world();
    s.tab.page.focus();
    const box = arming(s);
    askingBox(s);
    settle();
    set(s);
    settle();
    expect(box.answers()).toBe(true);
    act(s);
    expect(box.answers()).toBe(false);
    expect(keys.now).not.toBe(s.own.popover.page);
  });

  it('in sight and left alone, it isn’t made to wait again', () => {
    const s = world();
    s.tab.page.focus();
    askingBox(s);
    settle();
    const moves = s.own.popoverMoves;
    s.cardsOfSize();
    s.w.setHiddenPanes(new Set());
    settle();
    expect(s.own.popoverMoves).toBe(moves);
  });

  it('as the window comes to the front again with the box still holding the keyboard: a page can bring it there under your Enter', () => {
    const s = world();
    s.tab.page.focus();
    const box = arming(s);
    askingBox(s);
    settle();
    expect(box.answers()).toBe(true);
    FakeWindow.focused = null;
    s.window.emit('blur');
    // The OS gives the view that had it the keyboard back.
    FakeWindow.focused = s.window;
    s.window.emit('focus');
    expect(box.answers()).toBe(false);
    settle();
    expect(keys.now).toBe(s.own.popover.page);
    expect(box.answers()).toBe(true);
  });
});

describe('small things about the keyboard (#797)', () => {
  it('from a tab with a sign-in box to one with a save-password box, which focuses nothing: the new page has the keyboard', () => {
    const s = world();
    s.tab.page.focus();
    askingBox(s);
    settle();
    // Browser's order: the tab, then what the popover holds now.
    s.w.showTabs([s.beside] as unknown as WebContentsView[], 0, null, []);
    s.w.setPopoverOver(true);
    s.cardsOfSize();
    s.w.setBoxes([]);
    settle();
    expect(keys.now).toBe(s.beside.page);
  });

  it('a window that’s gone isn’t read for what covers a card: it waits', () => {
    const s = world();
    const card = s.ask(s.tab);
    s.window.isDestroyed = () => true;
    Object.defineProperty(s.window, 'contentView', {
      get: () => {
        throw new TypeError('Object has been destroyed');
      },
    });
    expect(card.waits()).toBe(true);
    expect((s.w as unknown as { covered(view: unknown): boolean }).covered(card.view)).toBe(true);
  });
});

describe('what you type for the assistant never goes to the site as the sidebar slides away (#797)', () => {
  /** The sidebar hidden, the assistant open on the right, the page with the keyboard; then the sidebar slides out. */
  async function slidOut() {
    const s = world();
    s.w.setSidebar('collapsed', 240);
    s.w.setAssistant(320, () => undefined, false);
    await s.w.frameChanged();
    settle();
    s.tab.page.focus();
    s.w.setPeek(true);
    return s;
  }
  const away = (s: Boxed) => {
    s.tab.page.focus.mockClear();
    s.w.setPeek(false);
    settle();
  };
  const spots = {
    'in the assistant': { x: 1_200, y: 400 },
    'in the toolbar over the page': { x: 700, y: 10 },
    'in the sidebar': { x: 100, y: 400 },
    'at the sidebar’s own top': { x: 100, y: 10 },
    'on the page beside the sidebar': { x: 600, y: 400 },
  };

  it('the assistant is beside the page', async () => {
    const s = await slidOut();
    const page = s.tab.getBounds();
    expect(page.x + page.width).toBeLessThan(spots['in the assistant'].x);
    expect(page.y).toBeGreaterThan(spots['in the toolbar over the page'].y);
  });

  it.each([
    ['in the assistant', 'shell'],
    ['in the toolbar over the page', 'shell'],
    ['in the sidebar', 'tab'],
    ['at the sidebar’s own top', 'tab'],
    ['on the page beside the sidebar', 'tab'],
  ] as const)('a press %s, as it slid out from your page: the keyboard ends with the %s', async (spot, ends) => {
    const s = await slidOut();
    pressOn(s.own.shell, spots[spot]);
    away(s);
    expect(keys.now).toBe(ends === 'shell' ? s.own.shell.page : s.tab.page);
    if (ends === 'shell') expect(s.tab.page.focus).not.toHaveBeenCalled();
  });

  it('a press over Chord’s error in the frame is in what stays', async () => {
    const s = await slidOut();
    s.w.setHiddenPanes(new Set([s.tab.page as unknown as WebContents]));
    pressOn(s.own.shell, { x: 600, y: 400 });
    s.w.setHiddenPanes(new Set());
    away(s);
    expect(keys.now).toBe(s.own.shell.page);
  });

  it.each([
    ['the assistant, then the sidebar', ['in the assistant', 'in the sidebar'], 'tab'],
    ['the sidebar, then the assistant', ['in the sidebar', 'in the assistant'], 'shell'],
  ] as const)('the latest press counts: %s', async (_what, presses, ends) => {
    const s = await slidOut();
    for (const spot of presses) pressOn(s.own.shell, spots[spot]);
    away(s);
    expect(keys.now).toBe(ends === 'shell' ? s.own.shell.page : s.tab.page);
  });

  it('the next time it slides out, an old press in the assistant counts for nothing', async () => {
    const s = await slidOut();
    pressOn(s.own.shell, spots['in the assistant']);
    away(s);
    pressOn(s.tab);
    s.w.setPeek(true);
    pressOn(s.own.shell, spots['in the sidebar']);
    away(s);
    expect(keys.now).toBe(s.tab.page);
  });

  it('nor when a screen reader puts you in it the next time, which sends no press: it ends with the tab', async () => {
    const s = await slidOut();
    pressOn(s.own.shell, spots['in the assistant']);
    away(s);
    pressOn(s.tab);
    s.w.setPeek(true);
    s.own.shell.page.focus();
    away(s);
    expect(keys.now).toBe(s.tab.page);
  });

  it('F6 to Chord’s own while it’s out: the keyboard stays there', async () => {
    const s = await slidOut();
    s.w.focusRegion('shell');
    away(s);
    expect(keys.now).toBe(s.own.shell.page);
    expect(s.tab.page.focus).not.toHaveBeenCalled();
  });
});

describe('what a row has to notice about the keyboard (#797)', () => {
  /** A frame snapshot under way, as the window reads it. */
  function glide(s: Boxed) {
    const state = { on: false };
    Object.defineProperty((s.w as unknown as { snapshots: object }).snapshots, 'active', { get: () => state.on, configurable: true });
    return state;
  }

  it('another pane’s card with a popup over it isn’t sent the keyboard, though you pressed it before', () => {
    const s = world({ split: true });
    s.tab.page.focus();
    const card = s.ask(s.beside);
    pressOn(card.view);
    pressOn(s.tab);
    popupOf(s, { x: 700, y: 40, width: 580, height: 780 });
    expect(card.waits()).toBe(true);
    card.view.page.focus.mockClear();
    s.w.setHiddenPanes(new Set([s.tab.page as unknown as WebContents]));
    settle();
    expect(card.view.page.focus).not.toHaveBeenCalled();
  });

  it('another pane behind Peek isn’t sent the keyboard', () => {
    const s = world({ split: true });
    s.tab.page.focus();
    s.w.openPeek(new SimView() as unknown as WebContentsView, info, 0);
    settle();
    s.tab.page.focus.mockClear();
    s.w.focusRegion('page');
    settle();
    expect(s.tab.page.focus).not.toHaveBeenCalled();
  });

  it('a box that asks while a frame’s pictures move comes into sight after, though the last one had been seen', () => {
    const s = world();
    s.tab.page.focus();
    askingBox(s);
    settle();
    const moving = glide(s);
    moving.on = true;
    s.cardsOfSize(361);
    s.tab.page.focus();
    askingBox(s);
    moving.on = false;
    s.cardsOfSize(362);
    settle();
    expect(keys.now).toBe(s.own.popover.page);
  });

  it('with every card gone no box asks: what shows next isn’t given the keyboard', () => {
    const s = world();
    s.tab.page.focus();
    askingBox(s);
    settle();
    s.w.setPopoverOver(false);
    s.w.setPopoverSize(0, 0);
    s.w.setCards(false);
    settle();
    expect(keys.now).toBe(s.tab.page);
    s.cardsOfSize();
    settle();
    expect(keys.now).toBe(s.tab.page);
  });

  it('find asked for before it showed, and you went elsewhere: it comes without the keyboard', () => {
    const s = world();
    s.tab.page.focus();
    s.w.focusPopover();
    pressOn(s.tab);
    s.cardsOfSize(360, 60);
    settle();
    expect(keys.now).toBe(s.tab.page);
  });

  it('the command bar closed while a frame’s pictures move doesn’t keep the keyboard out of sight', () => {
    const s = world();
    s.tab.page.focus();
    s.w.openOverlay('new', '');
    const moving = glide(s);
    moving.on = true;
    s.w.closeOverlay(undefined, true);
    settle();
    expect(keys.now).not.toBe(s.own.overlay.page);
  });

  it('what a change takes from you while a frame’s pictures move is given back at once', () => {
    const s = world();
    s.own.shell.page.focus();
    const moving = glide(s);
    moving.on = true;
    // Lifting Chord's own above the pages puts its view in again, which takes the keyboard from it.
    s.w.setLifted(true);
    expect(keys.now).toBe(s.own.shell.page);
  });

  it('typing in the sidebar while the box is out of sight for a moment: it doesn’t take the keyboard back as it returns', () => {
    const s = world();
    s.own.shell.page.focus();
    askingBox(s);
    settle();
    expect(keys.now).toBe(s.own.popover.page);
    s.w.setPopoverSize(0, 0);
    settle();
    // Chord gave it back to where you were, which says nothing about you; what you type does.
    expect(keys.now).toBe(s.own.shell.page);
    reaches(s.own.shell.page, { key: 'a' });
    s.own.popover.page.focus.mockClear();
    s.cardsOfSize();
    settle();
    expect(s.own.popover.page.focus).not.toHaveBeenCalled();
    expect(keys.now).toBe(s.own.shell.page);
  });

  it('another tab under the command bar: the keyboard stays in the bar, and the tab has it after', () => {
    const s = world();
    s.tab.page.focus();
    s.w.openOverlay('new', '');
    s.w.showTabs([s.beside] as unknown as WebContentsView[], 0, null, []);
    settle();
    expect(keys.now).toBe(s.own.overlay.page);
    s.w.closeOverlay(undefined, true);
    settle();
    expect(keys.now).toBe(s.beside.page);
  });

  it.each([
    ['another pane', (s: Boxed) => (s.beside.page.focus(), s.beside)],
    ['an extension’s popup', (s: Boxed) => {
      const popup = popupOf(s);
      popup.view.page.focus();
      return popup.view;
    }],
  ])('Peek closing by itself leaves you in %s', (_what, go) => {
    const s = world({ split: true });
    s.tab.page.focus();
    s.w.openPeek(new SimView() as unknown as WebContentsView, info, 0);
    settle();
    const there = go(s);
    settle();
    s.w.closePeek();
    settle();
    expect(keys.now).toBe(there.page);
  });

  it('F6 to a box that asks makes it yours: another card left there keeps you once it’s answered', () => {
    const s = world();
    s.tab.page.focus();
    askingBox(s);
    settle();
    s.w.focusRegion('popover');
    s.w.setPopoverOver(false);
    s.w.setBoxes([]);
    settle();
    expect(keys.now).toBe(s.own.popover.page);
  });

  it('a press on Chord’s own as you come back to a window whose sidebar slid away: it keeps the keyboard', () => {
    const s = world();
    s.w.setSidebar('collapsed', 240);
    s.tab.page.focus();
    s.w.setPeek(true);
    pressOn(s.own.shell);
    FakeWindow.focused = null;
    keys.now = null;
    s.w.setPeek(false);
    // The press that brings the window forward is heard before the window's own look.
    FakeWindow.focused = s.window;
    pressOn(s.own.shell, { x: 700, y: 10 });
    s.window.emit('focus');
    settle();
    expect(keys.now).toBe(s.own.shell.page);
  });
});

describe('the keyboard through whatever happens', () => {
  const STEPS = 60;
  const RUNS = 600;

  async function run(seed: number): Promise<void> {
    let state = seed;
    const random = (n: number) => ((state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0), (state >>> 8) % n);
    const s = world({ split: random(3) === 0 });
    const split = (s.w as unknown as { panes: unknown[] }).panes.length > 1;
    const collapsed = random(2) === 0;
    if (collapsed) s.w.setSidebar('collapsed', 240);
    s.tab.page.focus();
    const third = new SimView();
    /** Without a split: the tab on screen, or none (an empty window). */
    let single = s.tab as SimView | null;
    /** Peek's page while it's open. */
    let peek = null as SimView | null;
    /** The page you're on fills the screen. */
    let full = false;
    /** The page behind Chord's error. */
    let broken = null as SimView | null;
    /** Where the keyboard was as the window went behind. */
    let away = null as { was: typeof keys.now } | null;
    const asks = new Map<SimView, ReturnType<typeof s.ask>>();
    /** A box over the popover: one that asked for the keyboard, or one that only came (save password). */
    let box = false;
    /** It's one that asked. */
    let asked = false;
    /** The box has had the keyboard; and you've since taken it elsewhere yourself. */
    let had = false;
    let left = false;
    /** The keyboard went to the shell only because a page asked: it goes on from there by itself. */
    let parked = false;
    /** The asking box's id, and what you'd done with one that's gone with its tab: the same as it comes back. */
    let boxId: string[] = [];
    let carried = null as { had: boolean; left: boolean } | null;
    /** Its own arming (prompt-keys.ts), hearing from the window; and whether an Enter at a moment Chord gave it the keyboard would have answered. */
    const arm = arming(s);
    let early = false;
    let pressing = false;
    const popover = s.own.popover.page;
    const take = popover.focus.getMockImplementation()!;
    popover.focus.mockImplementation(() => {
      const before = keys.now;
      take();
      if (!pressing && box && before !== popover && keys.now === popover && arm.answers()) early = true;
    });
    let find = false;
    let peeking = false;
    let shellHad = false;
    type Popup = { view: SimView; shown: boolean; close(): void };
    let popup = null as Popup | null;
    /** Where you were as you asked for find, until you click or type somewhere: it may take you from there when it can. */
    let askedFrom: unknown = undefined;
    const log: string[] = [];
    const shown = (view: SimView) => s.views.includes(view) && view.getVisible();
    const cardViews = () => [...asks.values()].map((c) => c.view);
    const pane = () => (s.w as unknown as { focusedPane: number }).focusedPane;
    /** The page you're on. */
    const current = () => peek ?? (split ? (pane() === 1 ? s.beside : s.tab) : single);
    const nameOfPage = (page: SimView | null) => (page === s.tab ? 'tab' : page === s.beside ? 'beside' : page === third ? 'third' : page ? 'peek' : 'nothing');
    /** Anything you can click moves the keyboard there; a popup you leave closes, as popup.ts has it. */
    const click = (view: SimView) => {
      askedFrom = undefined;
      pressing = true;
      view.page.focus();
      reaches(view.page, 'mouse');
      view.page.emit('input-event', {}, { type: 'mouseDown' });
      pressing = false;
      if (view === s.own.shell) parked = false;
      if (view === s.own.popover) left = false;
      else if (view !== popup?.view && had) left = true;
      if (popup?.shown && view !== popup.view) popup.close();
    };
    const comes = (asking: boolean) => {
      if (asking) carried = null;
      box = true;
      asked = asking;
      had = left = false;
      find = false;
      arm.again();
      // Browser's order: it asks for the keyboard before the popover has said its size.
      s.w.setPopoverOver(true);
      if (asking) s.w.setBoxes((boxId = newBox()));
      s.cardsOfSize();
    };
    const goes = () => {
      arm.again();
      s.w.setPopoverOver(false);
      s.w.setPopoverSize(0, 0);
      s.w.setCards(false);
      s.w.setBoxes([]);
    };
    for (let step = 0; step < STEPS; step++) {
      const was = keys.now;
      /** What the OS gave the keyboard back to, as the window came back: not Chord's moving it there. */
      let restored: unknown = undefined;
      const overlay = s.own.overlay.getVisible();
      const ops: [string, () => void, ((prev: unknown) => boolean)?][] = [];
      const here = current();
      /** For a command that takes you elsewhere: it may take the keyboard from anything but your box. */
      const elsewhere = (prev: unknown) => !(box && prev === s.own.popover.page);
      const pages = [s.tab, s.beside, third, ...(peek ? [peek] : [])];
      const page = random(3) === 0 && here ? here : pages[random(pages.length)]!;
      const name = nameOfPage(page);
      if (!asks.has(page)) ops.push([`${name} asks`, () => void asks.set(page, s.ask(page)), (prev) => prev === page.page || (overlay && prev === s.own.overlay.page)]);
      else {
        const card = asks.get(page)!;
        ops.push([`${name}’s card goes`, () => (card.dialog.hide(), void asks.delete(page)), (prev) => prev === card.view.page || prev === page.page]);
      }
      if (!box) {
        // And back: it asks again, unless you've left it.
        if (carried && !find) {
          ops.push(['its tab comes back', () => {
            const back = carried!;
            carried = null;
            box = asked = true;
            ({ had, left } = back);
            arm.again();
            s.w.setPopoverOver(true);
            s.w.setBoxes(boxId);
            s.cardsOfSize();
          }]);
        }
        ops.push(['a box asks', () => comes(true)]);
        ops.push(['a save-password box comes', () => comes(false), (prev) => cardViews().some((view) => view.page === prev) || prev === here?.page || prev === s.own.popover.page]);
      } else {
        ops.push(['the box is answered', () => {
          box = had = left = false;
          goes();
        }, (prev) => prev === s.own.popover.page]);
        // Another tab or pane under it, by no key or press of yours.
        if (asked && !find) ops.push(['the box goes with its tab', () => ((carried = { had, left }), (box = had = left = false), goes()), (prev) => prev === s.own.popover.page]);
      }
      if (find) ops.push(['close find', () => ((find = false), s.w.setPopoverSize(0, 0), s.w.setCards(false)), (prev) => prev === s.own.popover.page]);
      const open = popup;
      if (open) ops.push(['the popup closes', () => open.close(), (prev) => prev === open.view.page]);
      // A resize closes an extension's popup.
      ops.push(['resize', () => ((s.window.content = { x: 0, y: 0, width: 900 + random(6) * 90, height: 560 + random(4) * 60 }), void s.window.emit('resize')), (prev) => prev === open?.view.page]);
      if (away) {
        ops.push(['come back', () => {
          const { was: before } = away!;
          away = null;
          FakeWindow.focused = s.window;
          // The OS gives the keyboard back to the view that had it, if it's still there to have it.
          keys.now = restored = before;
          s.window.emit('focus');
        }, () => true]);
      } else {
        ops.push(['go to another window', () => ((away = { was: keys.now }), (FakeWindow.focused = null), (keys.now = null), void s.window.emit('blur')), () => true]);
        if (!overlay) {
          ops.push(['open the bar or a list', () => {
            if (popup) popup.close();
            s.w.openOverlay((['new', 'extensions', 'downloads'] as const)[random(3)]!, '', null, keys.now === s.own.shell.page ? 'shell' : 'page');
          }]);
          if (!box && !find) ops.push(['find', () => ((find = true), (askedFrom = keys.now), arm.again(), s.w.focusPopover(), void s.cardsOfSize(360, 60))]);
          if (box && !full && shown(s.own.popover) && !s.w.popoverCover()) ops.push(['press in the box', () => click(s.own.popover), () => true]);
          if (!full) {
            for (const region of ['page', 'shell', 'popover'] as const) {
              if (region === 'popover' && !(box && s.w.popoverShown)) continue;
              ops.push([`F6 to the ${region}`, () => {
                askedFrom = undefined;
                if (region === 'shell') parked = false;
                s.w.focusRegion(region);
                // To the page can be to your box, over a page that asks.
                if (keys.now === s.own.popover.page) left = false;
                else if (had) left = true;
              }, () => true]);
            }
          }
          // (Nothing of Chord's to press while a page fills the screen.)
          if (!popup && !full) {
            ops.push(['open a popup', () => {
              const view = new SimView();
              view.setBounds({ x: -900, y: 0, width: 800, height: 600 });
              const made = { view, shown: false, close: () => {
                popup = null;
                s.w.releaseFloating(floating);
              } };
              const floating = { view: view as unknown as WebContentsView, close: () => made.close() };
              popup = made;
              s.w.showFloating(floating);
            }]);
          }
          if (collapsed && !peeking && !full) ops.push(['the sidebar slides out', () => ((peeking = true), (shellHad = keys.now === s.own.shell.page), s.w.setPeek(true))]);
          if (!full) ops.push(['click the sidebar', () => click(s.own.shell)]);
          if (!peek && !peeking && !full) {
            ops.push(['open Peek', () => ((peek = new SimView()), (broken = null), s.w.setHiddenPanes(new Set()), s.w.openPeek(peek as unknown as WebContentsView, info, 50)), () => true]);
          }
        } else if (!peek) {
          ops.push(['close the bar', () => s.w.closeOverlay(undefined, true)]);
          ops.push(['pick in the bar', () => {
            if (had) left = true;
            s.w.picked((s.w as unknown as { overlaySeq: number }).overlaySeq);
            s.w.closeOverlay();
          }]);
        }
        if (popup && !popup.shown) ops.push(['the popup shows', () => ((popup!.shown = true), popup!.view.setBounds({ x: 700, y: 60, width: 400, height: 500 }), s.w.popupShown(true))]);
        // Clicking a pane makes it the one you're on, as Browser has it; a box is the tab's you're on, so not with one up.
        const onScreen = split ? [s.tab, s.beside] : single ? [single] : [];
        const clicked = onScreen[random(onScreen.length || 1)];
        if (clicked && !overlay && !peeking && clicked !== broken && (!split || !box || clicked === here) && (!full || clicked === here)) {
          const on = () => split && s.w.showTabs([s.tab, s.beside] as unknown as WebContentsView[], clicked === s.tab ? 0 : 1, { direction: 'row', sizes: [0.5, 0.5] }, []);
          const card = asks.get(clicked);
          if (!card) ops.push([`click ${nameOfPage(clicked)}`, () => (on(), click(clicked))]);
          else if (!card.waits()) ops.push([`click ${nameOfPage(clicked)}’s card`, () => (on(), card.waits() || click(card.view))]);
          if (!card && keys.now === clicked.page) {
            ops.push([`type in ${nameOfPage(clicked)}`, () => {
              askedFrom = undefined;
              if (had) left = true;
              clicked.page.emit('before-input-event', {}, { type: 'keyDown', key: 'a', control: false, meta: false, alt: false });
              if (popup?.shown) popup.close();
            }]);
          }
        }
      }
      if (peek) {
        ops.push(['close Peek', () => {
          const view = peek!;
          asks.get(view)?.dialog.hide();
          asks.delete(view);
          peek = null;
          s.w.closePeek();
        }, elsewhere]);
      } else {
        if (!split) {
          ops.push(['switch tabs', () => {
            single = [s.tab, third, null].filter((v) => v !== single)[random(2)]!;
            broken = null;
            s.w.setHiddenPanes(new Set());
            s.w.showTabs(single ? [single as unknown as WebContentsView] : [], 0, null, []);
          }, elsewhere]);
        }
        // Only a page that's there fills the screen.
        if (full || (current() && current() !== broken)) ops.push([full ? 'the page leaves full screen' : 'the page fills the screen', () => ((full = !full), s.w.setPageFullScreen(full)), () => true]);
        const failing = broken ?? current();
        if (failing && !full) {
          ops.push([broken ? 'the page loads again' : 'a page doesn’t load', () => {
            broken = broken ? null : failing;
            s.w.setHiddenPanes(new Set(broken ? [broken.page as unknown as WebContents] : []));
          // Its card back with it, a list open gives way.
          }, (prev) => prev === failing.page || prev === asks.get(failing)?.view.page || (overlay && prev === s.own.overlay.page)]);
        }
      }
      if (peeking) ops.push(['the sidebar slides in', () => ((peeking = false), s.w.setPeek(false)), (prev) => prev === s.own.shell.page]);

      const [what, go, mayMove] = ops[random(ops.length)]!;
      log.push(what);
      keys.asked = 0;
      go();
      // Timers, and what main puts off to the end of its turn.
      await vi.advanceTimersByTimeAsync(400);
      // A view hidden or gone meanwhile isn't one the OS gives it back to.
      if (away?.was && away.was !== s.own.shell.page && ![s.own.overlay, s.own.popover, s.tab, s.beside, third, ...(peek ? [peek] : []), ...cardViews(), ...(popup ? [popup.view] : [])].some((v) => v.page === away!.was && shown(v))) away.was = null;
      const now = keys.now;
      const nameOf = (page: unknown) =>
        Object.entries({ popover: s.own.popover, overlay: s.own.overlay, shell: s.own.shell, tab: s.tab, beside: s.beside, third, ...(peek ? { peek } : {}), ...Object.fromEntries([...asks].map(([at, c]) => [`${nameOfPage(at)}-card`, c.view])), ...(popup ? { popup: popup.view } : {}) }).find(([, view]) => view.page === page)?.[0] ?? (page ? 'gone' : 'nobody');
      const said = () => `seed ${seed}: ${log.join(', ')} (${nameOf(was)} → ${nameOf(now)})`;
      // A window behind is never given the keyboard: focus() would bring it forward.
      if (away) {
        expect(keys.asked, `focus() in a window behind; ${said()}`).toBe(0);
        continue;
      }
      // Never with something hidden: a view that's off the window or out of sight.
      const holder = [s.own.popover, s.own.overlay, s.tab, s.beside, third, ...(peek ? [peek] : []), ...cardViews(), ...(popup ? [popup.view] : [])].find((view) => view.page === now);
      if (now && now !== s.own.shell.page) {
        expect(holder, `the keyboard is with something gone; ${said()}`).toBeDefined();
        expect(shown(holder!), `the keyboard is with something hidden; ${said()}`).toBe(true);
      }
      // Never moved to something with a card over it.
      if (now !== was && now !== restored) {
        for (const [asking, its] of asks) if (now === its.view.page) expect(asking && its.waits(), `the keyboard went to a card with something over it; ${said()}`).toBe(false);
      }
      full = (s.w as unknown as { pageFullScreen: boolean }).pageFullScreen;
      // A full screen hides all but the page, its card and the command bar: what's hidden has no keyboard.
      if (full && !peek && now) {
        const seen = [current(), asks.get(current()!)?.view, s.own.overlay].map((v) => v?.page);
        expect(seen, `the keyboard is with something a full screen hides; ${said()}`).toContain(now);
      }
      expect(early, `a key as Chord gave the box the keyboard would have answered it; ${said()}`).toBe(false);
      if (box && now === s.own.popover.page) had = true;
      // A box you left is never given the keyboard back.
      if (left && now !== was && now !== restored) expect(now, `a box you left was given the keyboard; ${said()}`).not.toBe(s.own.popover.page);
      const on = current();
      const card = on ? asks.get(on) : undefined;
      if (on && card) {
        if (box) expect(now, `the keyboard is with the asking page, a box up; ${said()}`).not.toBe(on.page);
        // Its card in sight with nothing over it: the keyboard is there, or where you can type; never the page, never nobody.
        if (shown(card.view) && !card.waits()) {
          expect(now, `the keyboard is nobody’s, with a card that asks in sight; ${said()}`).not.toBeNull();
          expect(now, `the keyboard is with the page behind its card; ${said()}`).not.toBe(on.page);
        }
      }
      // Find you've just asked for is where you type, where nothing covers it: a page mustn't get what you search for.
      // Find you've just asked for is where you type, where nothing covers it: a page mustn't get what you search for.
      if (what === 'find' && !(on && card) && !full) expect(now, `find was asked for and doesn’t have the keyboard; ${said()}`).not.toBe(on?.page);
      // What only happens to you moves it only if what you typed in has gone.
      const toFind = find && was === askedFrom && now === s.own.popover.page;
      const toItsCard = [...asks].some(([asking, its]) => was === asking.page && now === its.view.page);
      const onwards = parked && was === s.own.shell.page;
      if (mayMove && was && !mayMove(was) && !toFind && !toItsCard && !onwards) expect(now, `the keyboard was taken from where you type; ${said()}`).toBe(was);
      if (now !== s.own.shell.page) parked = false;
      else if (now !== was && card && !what.startsWith('click the sidebar') && what !== 'F6 to the shell') parked = true;
      // A press in the sidebar that has slid in again leaves nothing there (what it had before it came out stays).
      // (In a split, a pane you pressed before is a place of yours too.)
      if (what === 'the sidebar slides in' && !shellHad && was === s.own.shell.page && box && asked && had && !left && card && !overlay && !split) expect(now, said()).toBe(s.own.popover.page);
    }
  }

  it('is never with what’s hidden, under a card, with an asking page, or given in a window behind, and never taken from where you type', async () => {
    for (let seed = 1; seed <= RUNS; seed++) {
      keys.now = null;
      vi.clearAllTimers();
      // Mocks keep every call, and each call its window.
      vi.clearAllMocks();
      await run(seed);
    }
  }, 120_000);
});

describe('a view whose page is gone', () => {
  it.each([
    ['a tab parked out of sight', (s: ReturnType<typeof world>, view: SimView) => s.w.park([view as unknown as WebContentsView])],
    ['an extension’s popup', (s: ReturnType<typeof world>, view: SimView) => s.w.showFloating({ view: view as unknown as WebContentsView, close: vi.fn() })],
  ])('%s: the window is laid out without it, and nothing throws', (_what, add) => {
    const s = world();
    const view = new SimView();
    add(s, view);
    expect(s.views).toContain(view);
    view.page.destroy();
    expect(() => s.window.emit('resize')).not.toThrow();
    s.w.setHiddenPanes(new Set());
    expect(s.views).not.toContain(view);
  });
});

describe('what the stylesheet keeps the pointer from while the popover’s cards, or the menu under a field, settle', () => {
  /**
   * Its rules for `[data-settling]`, matched against a popover drawn as Popover.tsx draws it: a click that script refuses
   * never reaches a button the stylesheet left alone. Which of the real cards' buttons carry these marks:
   * test/web/popover-box-wait.test.ts.
   */
  const css = readFileSync(join(import.meta.dirname, '../../src/renderer/popover/Popover.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]*\[data-settling\][^{}]*)\{\s*pointer-events:\s*(none|auto);\s*\}/g)].map((m) => ({ selector: m[1]!.trim().replace(/\.root\b/g, '#r'), value: m[2]! }));
  type Element = { id: string; parentElement: Element | null; matches(selector: string): boolean };
  const { document } = parseHTML(
    '<!doctype html><html><body><div id="r" data-settling>' +
      '<div role="search"><input id="find-field"><button id="find-next"></button></div>' +
      '<div data-yours><button id="effects"></button></div>' +
      '<div><div><button id="leaves" data-cancel><svg id="drawing"></svg></button></div><button id="answers"></button><input id="field"></div>' +
      '<div id="menu"><div id="row"></div></div>' +
      '</div></body></html>',
  ) as unknown as { document: { getElementById(id: string): Element | null } };
  /** The nearest rule up from it decides, as `pointer-events` is inherited; the exceptions are the more particular ones. */
  function takes(id: string): boolean {
    for (let at = document.getElementById(id); at && at.id !== 'r'; at = at.parentElement) {
      const matched = rules.filter((r) => at!.matches(r.selector)).map((r) => r.value);
      if (matched.length) return matched.includes('auto');
    }
    return true;
  }

  it.each([
    ['find’s field', 'find-field', true],
    ['find’s button', 'find-next', true],
    ['the effects card’s', 'effects', true],
    ['a card’s Cancel', 'leaves', true],
    ['its drawing', 'drawing', true],
    ['what answers a card', 'answers', false],
    ['a card’s field', 'field', false],
    ['a row of the menu', 'row', false],
  ])('%s (#%s) takes the pointer: %s', (_what, id, does) => {
    expect(takes(id)).toBe(does);
  });
});

describe('what placing cards costs (invariant 9): once in place, a resize or a Peek drag shuffles no view', () => {
  it.each([
    ['two panes asking, find open', false],
    ['a box that takes a secret over them', true],
  ])('a window resized: %s', (_what, over) => {
    const s = world({ split: true });
    s.tab.page.focus();
    s.cardsOfSize(360, 60);
    s.w.setPopoverOver(over);
    s.ask(s.tab);
    s.ask(s.beside);
    const moves = s.window.moves;
    for (let i = 0; i < 100; i++) {
      s.window.content = { x: 0, y: 0, width: 800 + (i % 7) * 60, height: 500 + (i % 5) * 40 };
      s.window.emit('resize');
    }
    expect(s.window.moves).toBe(moves);
  });

  it('a Peek dragged, its page asking, find open', () => {
    const s = world();
    const peek = new SimView();
    s.w.openPeek(peek as unknown as WebContentsView, info, 0);
    vi.advanceTimersByTime(50);
    s.cardsOfSize(360, 60);
    s.ask(peek);
    const moves = s.window.moves;
    for (let i = 0; i < 100; i++) s.w.movePeek({ x: 280 + i, y: 80 + (i % 30), width: 620, height: 520 });
    expect(s.window.moves).toBe(moves);
  });
});

describe('a card with something over it takes nothing, however it comes', () => {
  it.each([
    ['the command bar', (s: ReturnType<typeof world>) => (s.w.openOverlay('new', ''), () => s.w.closeOverlay(undefined, true))],
    ['the extensions list', (s: ReturnType<typeof world>) => (s.w.openOverlay('extensions', ''), () => s.w.closeOverlay(undefined, true))],
    ['the sidebar out over the pages', (s: ReturnType<typeof world>) => (s.w.setPeek(true), () => s.w.setPeek(false))],
    ['an extension’s popup', (s: ReturnType<typeof world>) => {
      const view = new SimView();
      view.setBounds({ x: 300, y: 60, width: 300, height: 300 });
      const floating = { view: view as unknown as WebContentsView, close: vi.fn(() => s.w.releaseFloating(floating)) };
      s.w.showFloating(floating);
      return () => s.w.releaseFloating(floating);
    }],
    ['a box that takes a secret', (s: ReturnType<typeof world>) => (s.cardsOfSize(), s.w.setPopoverOver(true), () => s.w.setPopoverOver(false))],
  ])('%s: no key, no press, OK off, no answer; all of it back after', (_what, open) => {
    const s = world({ width: 720, height: 480 });
    s.tab.page.focus();
    const card = s.ask(s.tab);
    expect(card.waits()).toBe(false);
    expect(reaches(card.view.page, { key: 'Enter' })).toBe(true);
    expect(reaches(card.view.page, 'mouse')).toBe(true);
    expect(card.mayAnswer()).toBe(true);
    const was = card.shown();
    expect(was).toBeGreaterThan(0);
    const close = open(s);
    vi.advanceTimersByTime(400);
    expect(card.waits()).toBe(true);
    for (const key of ['Enter', 'Escape', ' ', 'a']) expect(reaches(card.view.page, { key }), key).toBe(false);
    expect(reaches(card.view.page, { key: 'w', control: true })).toBe(true);
    expect(card.shown()).toBe(0);
    expect(card.mayAnswer()).toBe(false);
    const taken = card.view.page.focus.mock.calls.length;
    vi.advanceTimersByTime(400);
    expect(card.view.page.focus.mock.calls.length).toBe(taken);
    close();
    vi.advanceTimersByTime(400);
    expect(card.waits()).toBe(false);
    expect(card.shown()).toBeGreaterThan(was);
    expect(card.mayAnswer()).toBe(true);
    expect(reaches(card.view.page, { key: 'Escape' })).toBe(true);
  });

  it('takes no keyboard under something, whether it comes then or was there: not even from its own page', () => {
    const s = world({ split: true });
    s.tab.page.focus();
    const there = s.ask(s.tab);
    s.w.setPeek(true);
    s.tab.page.focus();
    vi.advanceTimersByTime(400);
    // Nor does the page that asks keep it: the sidebar's, which is what you see.
    expect(keys.now).toBe(s.own.shell.page);
    there.dialog.hide();
    s.tab.page.focus();
    const came = s.ask(s.tab);
    expect(came.view.page.focus).not.toHaveBeenCalled();
    s.w.setPeek(false);
    vi.advanceTimersByTime(400);
    expect(keys.now).toBe(came.view.page);
  });

  it('a press on it dismisses the extension’s popup that’s over it, and nothing else', () => {
    const s = world();
    const card = s.ask(s.tab);
    const view = new SimView();
    view.setBounds({ x: 700, y: 60, width: 300, height: 300 });
    const floating = { view: view as unknown as WebContentsView, close: vi.fn(() => s.w.releaseFloating(floating)) };
    s.w.showFloating(floating);
    expect(reaches(card.view.page, 'mouse')).toBe(false);
    expect(floating.close).toHaveBeenCalled();
    s.w.openOverlay('new', '');
    expect(reaches(card.view.page, 'mouse')).toBe(false);
    expect(s.own.overlay.getVisible()).toBe(true);
  });

  it('an Esc still held from closing what was over it cancels nothing', () => {
    const s = world();
    const card = s.ask(s.tab);
    expect(reaches(card.view.page, { key: 'Escape', isAutoRepeat: true })).toBe(false);
    expect(reaches(card.view.page, { key: 'Escape' })).toBe(true);
  });

  it('a list open as a page starts to ask goes, and is told', () => {
    const s = world();
    s.tab.page.focus();
    s.w.openOverlay('downloads', '');
    const opened = vi.mocked(send).mock.calls.find(([, channel]) => channel === 'overlay:open')![2] as { seq: number };
    s.ask(s.tab);
    expect(s.own.overlay.getVisible()).toBe(false);
    expect(vi.mocked(send).mock.calls.filter(([, channel]) => channel === 'overlay:dismiss').map(([, , payload]) => payload)).toEqual([{ seq: opened.seq }]);
  });
});

describe('who has the keyboard as a box comes back with its tab: whether you left it is remembered by its id (#797)', () => {
  const BOX = ['passkey:1'];
  const up = (s: Boxed, ids: string[] = BOX) => (s.w.setPopoverOver(true), s.cardsOfSize(), s.w.setBoxes(ids), settle());
  const away = (s: Boxed) => (boxAnswered(s), settle());
  const overFullScreen = (s: Boxed, act: () => void) => (s.w.setPageFullScreen(true), settle(), act(), settle(), s.w.setPageFullScreen(false), settle());
  const typed = (view: SimView, key: string) => void reaches(view.page, { key });
  const bar = (s: Boxed, picks: boolean) => {
    s.w.openOverlay('new', '');
    settle();
    if (picks) s.w.picked((s.w as unknown as { overlaySeq: number }).overlaySeq);
    s.w.closeOverlay(undefined, !picks);
    settle();
  };
  const byAnAgent = (s: Boxed, event: 'keyDown' | 'mouseDown') => {
    Object.assign(s.tab.page, {
      setIgnoreMenuShortcuts: vi.fn(),
      sendInputEvent: () => void (event === 'keyDown' ? s.tab.page.emit('before-input-event', {}, { type: 'keyDown', key: 'a' }) : s.tab.page.emit('input-event', {}, { type: 'mouseDown' })),
    });
    sendAgentInput(s.tab.page as unknown as WebContents, [{ type: event, keyCode: 'a', x: 1, y: 1 } as never], true);
  };

  /** What happens with the box in front of you, and whether it asks again as it comes back with its tab. */
  const events: [string, (s: Boxed) => unknown, 'it asks again' | 'it stays left'][] = [
    ['nothing', () => undefined, 'it asks again'],
    ['the command bar, dismissed', (s) => bar(s, false), 'it asks again'],
    ['the page fills the screen over it and leaves', fillsAndLeaves, 'it asks again'],
    ['an Esc that leaves the full screen', (s) => overFullScreen(s, () => typed(s.tab, 'Escape')), 'it asks again'],
    ['a modifier held alone in the full screen', (s) => overFullScreen(s, () => typed(s.tab, 'Shift')), 'it asks again'],
    ['an agent’s key in the page', (s) => byAnAgent(s, 'keyDown'), 'it asks again'],
    ['an agent’s press in the page', (s) => byAnAgent(s, 'mouseDown'), 'it asks again'],
    ['one of Chord’s own shortcuts from the full screen', (s) => overFullScreen(s, () => void reaches(s.tab.page, { key: 'l', control: true })), 'it asks again'],
    ['typing in an extension’s popup opened from it', (s) => {
      const popup = popupOf(s);
      popup.view.page.focus();
      typed(popup.view, 'a');
      popup.close();
    }, 'it asks again'],
    ['a paste in the full screen over it', (s) => overFullScreen(s, () => void reaches(s.tab.page, { key: 'v', control: true })), 'it stays left'],
    // Chromium's, after the change that showed it: nothing there yet a screen reader could put you in (#805).
    ['a page with nothing in it yet given the focus, no press or key', (s) => {
      const url = s.tab.page.getURL;
      s.tab.page.getURL = () => '';
      s.tab.page.focus();
      s.tab.page.getURL = url;
    }, 'it asks again'],
    ['pressed elsewhere, then into it again', (s) => (pressOn(s.tab), settle(), pressOn(s.own.popover)), 'it asks again'],
    ['pressed elsewhere, then F6 to it', (s) => (pressOn(s.tab), settle(), s.w.focusRegion('popover')), 'it asks again'],
    ['pressed elsewhere, into it again, and elsewhere again', (s) => (pressOn(s.tab), settle(), pressOn(s.own.popover), settle(), pressOn(s.tab)), 'it stays left'],
    ['a key typed in the full screen over it', (s) => overFullScreen(s, () => typed(s.tab, 'a')), 'it stays left'],
    ['an Esc in the page, no full screen to leave', (s) => (s.tab.page.focus(), typed(s.tab, 'Escape')), 'it stays left'],
    ['a pick in the command bar', (s) => bar(s, true), 'it stays left'],
    ['a press in the page', (s) => pressOn(s.tab), 'it stays left'],
    ['a screen reader putting you in the page', (s) => s.tab.page.focus(), 'it stays left'],
    ['a press in the sidebar', (s) => pressOn(s.own.shell), 'it stays left'],
    ['a screen reader putting you in the sidebar', (s) => s.own.shell.page.focus(), 'it stays left'],
    ['F6 to the page', (s) => s.w.focusRegion('page'), 'it stays left'],
  ];

  it.each(events)('%s: %s', (_what, act, ends) => {
    const s = world();
    s.tab.page.focus();
    up(s);
    expect(keys.now).toBe(s.own.popover.page);
    act(s);
    settle();
    away(s);
    s.tab.page.focus.mockClear();
    up(s);
    if (ends === 'it asks again') expect(keys.now).toBe(s.own.popover.page);
    else expect(keys.now).not.toBe(s.own.popover.page);
  });

  it.each([
    ['a command bar pick that stays on the tab, then the page asks with alert()', (s: Boxed) => (bar(s, true), void s.ask(s.tab))],
    ['a command bar pick, then the page fills the screen and leaves', (s: Boxed) => (bar(s, true), fillsAndLeaves(s))],
    ['typing in the page that filled the screen over it, as it leaves', (s: Boxed) => overFullScreen(s, () => typed(s.tab, 'a'))],
  ])('%s: the box isn’t given the keyboard', (_what, act) => {
    const s = world();
    s.tab.page.focus();
    up(s);
    s.own.popover.page.focus.mockClear();
    act(s);
    settle();
    expect(s.own.popover.page.focus).not.toHaveBeenCalled();
    expect(keys.now).not.toBe(s.own.popover.page);
  });

  it('what you type in the page between asking for find and its bar showing doesn’t cost find the keyboard', () => {
    const s = world();
    s.tab.page.focus();
    s.w.focusPopover();
    typed(s.tab, 'a');
    s.cardsOfSize(360, 60);
    settle();
    expect(keys.now).toBe(s.own.popover.page);
  });

  it('in a split: a press in the other pane, then back in the box’s: your press keeps the keyboard', () => {
    const s = world({ split: true });
    s.tab.page.focus();
    up(s);
    const on = (view: SimView) => s.w.showTabs([s.tab, s.beside] as unknown as WebContentsView[], view === s.tab ? 0 : 1, { direction: 'row', sizes: [0.5, 0.5] }, []);
    pressOn(s.beside);
    on(s.beside);
    away(s);
    pressOn(s.tab);
    on(s.tab);
    up(s);
    expect(keys.now).toBe(s.tab.page);
  });

  it('a box that comes while one you left is up takes the keyboard; as it goes, the one you left doesn’t', () => {
    const s = world();
    s.tab.page.focus();
    up(s, ['auth:left']);
    pressOn(s.tab);
    settle();
    up(s, ['auth:left', 'passkey:new']);
    expect(keys.now).toBe(s.own.popover.page);
    up(s, ['auth:left']);
    expect(keys.now).toBe(s.tab.page);
  });

  it('a passkey box you left stays left through a sign-in box that comes and goes', () => {
    const s = world();
    s.tab.page.focus();
    up(s, ['passkey:left']);
    pressOn(s.tab);
    settle();
    up(s, ['auth:comes', 'passkey:left']);
    up(s, ['passkey:left']);
    expect(keys.now).toBe(s.tab.page);
  });

  it('a second box that comes under a full screen, which you type in, is one you haven’t seen: it has the keyboard after', () => {
    const s = world();
    s.tab.page.focus();
    up(s, ['auth:seen']);
    s.w.setPageFullScreen(true);
    settle();
    up(s, ['auth:seen', 'passkey:unseen']);
    typed(s.tab, 'a');
    s.own.popover.page.focus.mockClear();
    s.w.setPageFullScreen(false);
    settle();
    expect(keys.now).toBe(s.own.popover.page);
  });

  it('moved with its tab to another window, a box you left stays left', () => {
    const left = new Set<string>();
    const first = world({ leftBoxes: left });
    first.tab.page.focus();
    up(first);
    pressOn(first.tab);
    const second = world({ leftBoxes: left });
    FakeWindow.focused = second.window;
    second.tab.page.focus();
    up(second);
    expect(keys.now).toBe(second.tab.page);
  });

  it('the popover loaded anew: what asks there comes again, unless you’d left it', () => {
    const s = world();
    s.tab.page.focus();
    up(s);
    // The load took the keyboard from it, without a word.
    keys.now = s.own.shell.page;
    s.w.popoverLoaded();
    up(s);
    expect(keys.now).toBe(s.own.popover.page);
    pressOn(s.tab);
    s.w.popoverLoaded();
    up(s);
    expect(keys.now).toBe(s.tab.page);
  });

  it('left for a page that then asks: from the shell, where it waited, the keyboard goes to the card as the box goes, and to the page after it', () => {
    const s = world();
    s.tab.page.focus();
    up(s);
    pressOn(s.tab);
    const card = s.ask(s.tab);
    settle();
    expect(keys.now).toBe(s.own.shell.page);
    boxAnswered(s);
    settle();
    expect(keys.now).toBe(card.view.page);
    card.dialog.hide();
    settle();
    expect(keys.now).toBe(s.tab.page);
  });

  it('waiting there, it goes back to the page though the page was out of sight for a while after it stopped asking', () => {
    const s = world();
    s.tab.page.focus();
    up(s);
    pressOn(s.tab);
    const card = s.ask(s.tab);
    settle();
    expect(keys.now).toBe(s.own.shell.page);
    const hidden = (pages: SimView[]) => (s.w.setHiddenPanes(new Set(pages.map((v) => v.page as unknown as WebContents))), settle());
    hidden([s.tab]);
    card.dialog.hide();
    settle();
    expect(keys.now).toBe(s.own.shell.page);
    boxAnswered(s);
    hidden([]);
    expect(keys.now).toBe(s.tab.page);
  });

  it('where you’ve pressed the shell while it waited there, it stays', () => {
    const s = world();
    s.tab.page.focus();
    up(s);
    pressOn(s.tab);
    const card = s.ask(s.tab);
    settle();
    pressOn(s.own.shell);
    boxAnswered(s);
    settle();
    card.dialog.hide();
    settle();
    expect(keys.now).toBe(s.own.shell.page);
  });
});

describe('the sidebar slid out: where your keys stay as it goes (#797)', () => {
  async function slidOut(split?: (s: Boxed) => void) {
    const s = world();
    s.w.setSidebar('collapsed', 240);
    s.w.setAssistant(320, () => undefined, false);
    await s.w.frameChanged();
    split?.(s);
    settle();
    s.tab.page.focus();
    s.w.setPeek(true);
    return s;
  }
  const away = (s: Boxed) => (s.w.setPeek(false), settle());
  const inSidebar = { x: 100, y: 400 };
  const typed = (s: Boxed, key: string) => void reaches(s.own.shell.page, { key });

  const kept: [string, (s: Boxed) => unknown, 'shell' | 'tab'][] = [
    ['pressed in it, Tab to the assistant, and typing', (s: Boxed) => (pressOn(s.own.shell, inSidebar), typed(s, 'Tab'), typed(s, 'a')), 'shell'],
    ['pressed in it and naming a folder', (s: Boxed) => (pressOn(s.own.shell, inSidebar), typed(s, 'n')), 'shell'],
    ['pressed in it, then Esc, which puts it away', (s: Boxed) => (pressOn(s.own.shell, inSidebar), typed(s, 'Escape')), 'tab'],
    ['pressed in it with a modifier held alone', (s: Boxed) => (pressOn(s.own.shell, inSidebar), typed(s, 'Shift')), 'tab'],
    ['typing, then a press in the sidebar', (s: Boxed) => (typed(s, 'a'), pressOn(s.own.shell, inSidebar)), 'tab'],
    ['F6 into the sidebar', (s: Boxed) => s.w.focusRegion('sidebar'), 'tab'],
    ['F6 to the assistant', (s: Boxed) => s.w.focusRegion('shell'), 'shell'],
    ['F6 to the assistant, then into the sidebar', (s: Boxed) => (s.w.focusRegion('shell'), s.w.focusRegion('sidebar')), 'tab'],
  ];
  it.each(kept)('%s: the keyboard ends with the %s', async (_what, act, ends) => {
    const s = await slidOut();
    act(s);
    away(s);
    expect(keys.now).toBe(ends === 'shell' ? s.own.shell.page : s.tab.page);
  });

  it('a larger interface size: the sidebar is as much wider, and a press in it is in it', async () => {
    scale.now = 1.5;
    const s = await slidOut();
    pressOn(s.own.shell, { x: 300, y: 400 });
    // (Over no page: only the sidebar's width says whose it is.)
    s.w.setHiddenPanes(new Set([s.tab.page as unknown as WebContents]));
    pressOn(s.own.shell, { x: 300, y: 400 });
    s.w.setHiddenPanes(new Set());
    away(s);
    expect(keys.now).toBe(s.tab.page);
  });

  it('a sidebar made wider: a press in what’s now its own is in it', async () => {
    const s = await slidOut();
    s.w.setSidebar('collapsed', 400);
    s.w.setHiddenPanes(new Set([s.tab.page as unknown as WebContents]));
    pressOn(s.own.shell, { x: 300, y: 400 });
    s.w.setHiddenPanes(new Set());
    away(s);
    expect(keys.now).toBe(s.tab.page);
  });

  it('a press on a page’s docked developer tools isn’t in what stays of Chord’s', async () => {
    const tools = new SimView();
    const s = await slidOut((s) => s.w.showTabs([s.tab] as unknown as WebContentsView[], 0, null, [{ view: tools as unknown as WebContentsView, tab: 't1' }]));
    const b = tools.getBounds();
    expect(b.width * b.height).toBeGreaterThan(0);
    pressOn(s.own.shell, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
    away(s);
    expect(keys.now).toBe(s.tab.page);
  });
});
