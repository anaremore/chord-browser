/**
 * A page's card (#240) and Chord's own views, joined: the real AppWindow places the real PageDialogCards' cards, with the
 * keyboard simulated (#797). Nobody answers a card they can't see, nobody uses a box of Chord's that's covered, and a
 * page's question never takes the keyboard from anything of Chord's that has it.
 */
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WindowId } from '@chord/core';
import type { Session, WebContents, WebContentsView } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeView, type FakeContents } from './fake-view';

/** Who has the keyboard: one page at a time, each hearing it come and go. */
const keys = vi.hoisted(() => ({ now: null as { emit(e: string): boolean } | null }));

/** A view whose page really takes the keyboard when asked. */
class SimView extends FakeView {
  constructor(options?: ConstructorParameters<typeof FakeView>[0]) {
    super(options);
    const page = this.page;
    page.focus = vi.fn(() => {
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
    FakeWindow.focused = this;
  }
  getContentBounds = () => ({ ...this.content });
  getBounds = () => this.getContentBounds();
  isDestroyed = () => false;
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
  uiScale: () => 1,
  windowChromeOptions: () => ({}),
}));

const { AppWindow } = await import('../../src/main/window');
const { PageDialogCards, windowCardDeps } = await import('../../src/main/page-dialog-card');
const { send } = await import('../../src/main/ipc');

const info = { url: 'http://localhost/staff', host: 'localhost', title: '', origin: null };

/** A browser window with a tab on screen, and the cards of the pages that ask, wired as Browser wires them. */
function world({ width = 1280, height = 820, split = false } = {}) {
  const w = new AppWindow({ id: 'w1' as WindowId, uiSession: {} as Session, bounds: null, sidebar: 'docked', sidebarWidth: 240, onBounds: vi.fn(), presenting: () => false });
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
  if (input === 'mouse') page.emit('before-mouse-event', event, { type: 'mouseDown' });
  else page.emit('before-input-event', event, { type: 'keyDown', control: false, meta: false, alt: false, isAutoRepeat: false, ...input });
  return event.preventDefault.mock.calls.length === 0;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(send).mockClear();
  keys.now = null;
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
    s.w.focusPopover('ask');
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
    s.w.focusPopover('ask');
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
    s.w.focusPopover('you');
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
    s.w.focusPopover('you');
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

  it.each([
    ['the box clear of it', 360, false],
    ['the box over part of it', 600, true],
  ])('a popup from before the card stays under it with a box up and the other pane asking: %s', (_what, box, covered) => {
    const s = world({ split: true });
    s.tab.page.focus();
    const popup = new SimView();
    popup.setBounds({ x: 700, y: 60, width: 400, height: 500 });
    s.w.showFloating({ view: popup as unknown as WebContentsView, close: vi.fn() });
    // The box hangs from the right pane's corner, or the left's and reaches into it.
    s.w.showTabs([s.tab, s.beside] as unknown as WebContentsView[], 0, { direction: 'row', sizes: [0.5, 0.5] }, []);
    s.cardsOfSize(box, 300);
    s.w.setPopoverOver(true);
    const other = s.ask(s.beside);
    expect(s.above(other.view, popup, s.beside)).toBe(true);
    expect(s.above(s.own.popover, other.view)).toBe(true);
    expect(other.waits()).toBe(covered);
    expect(other.mayAnswer()).toBe(!covered);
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

  it('a popup that goes gives it back to the card', () => {
    const s = world();
    s.tab.page.focus();
    const card = s.ask(s.tab);
    const popup = popupIn(s);
    popup.view.page.focus();
    vi.advanceTimersByTime(400);
    popup.floating.close();
    expect(keys.now).toBeNull();
    vi.advanceTimersByTime(400);
    expect(keys.now).toBe(card.view.page);
  });

  it('a save-password box that goes gives it back to the card', () => {
    const s = world();
    s.tab.page.focus();
    const card = s.ask(s.tab);
    s.w.setPopoverOver(true);
    s.cardsOfSize();
    s.w.focusPopover('ask');
    vi.advanceTimersByTime(400);
    expect(keys.now).toBe(s.own.popover.page);
    s.w.setPopoverOver(false);
    s.w.setPopoverSize(0, 0);
    s.w.setCards(false);
    s.w.popoverDoneAsking();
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

describe('the menu under a field, out from under a card', () => {
  it('takes no pointer while it settles, as the popover’s cards take none (test/web/popover-covered.test.ts)', () => {
    const css = readFileSync(join(import.meta.dirname, '../../src/renderer/popover/Popover.module.css'), 'utf8');
    expect(css).toMatch(/^\.root\[data-settling\] > \* \{\s*pointer-events: none;/m);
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
    expect(keys.now).toBe(s.tab.page);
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
