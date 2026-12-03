/**
 * A page's card (#240) and Chord's own views, joined: the real AppWindow places the real PageDialogCards' cards, with the
 * keyboard simulated (#797). Nobody answers a card they can't see, nobody uses a box of Chord's that's covered, and a
 * page's question never takes the keyboard from anything of Chord's that has it.
 */
import { EventEmitter } from 'node:events';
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
      this.moves++;
      const c = this.contentView.children;
      if (c.includes(view)) c.splice(c.indexOf(view), 1);
      if (index === undefined) c.push(view);
      else c.splice(index, 0, view);
    }),
    removeChildView: vi.fn((view: unknown) => {
      const c = this.contentView.children;
      if (c.includes(view)) c.splice(c.indexOf(view), 1);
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

  it('with the popover over, what was under the card stays under it; the preview goes back above the popover after', () => {
    const s = world();
    s.tab.page.focus();
    const card = s.ask(s.tab);
    s.cardsOfSize();
    s.w.setPopoverOver(true);
    expect(s.above(s.own.popover, card.view, s.own.preview)).toBe(true);
    expect(s.above(card.view, s.own.preview)).toBe(true);
    s.w.setPopoverOver(false);
    expect(s.above(s.own.preview, s.own.popover)).toBe(true);
    expect(s.above(card.view, s.own.preview, s.own.popover)).toBe(true);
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
