/**
 * Chord's floating views and the keyboard (#200, #201): on macOS AppKit makes a view of the window its first responder
 * when it's shown while nothing else in the window has the focus, or as the window comes back to the front: the
 * popover's cards (with a card or not), the menu under a field. A floating view keeps the keyboard only when it owns it:
 * the cards when Chord gave it to them (focusPopover, F6) or you clicked in them; the menu when you clicked in it.
 * Otherwise it goes back to where it was. Windows and Linux never move it.
 */
import { EventEmitter } from 'node:events';
import type { WindowId } from '@chord/core';
import type { Session, WebContentsView } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { FakeView, type FakeContents } from './fake-view';

const focus = vi.hoisted(() => ({ window: null as unknown, contents: null as unknown, platform: 'darwin', packaged: true }));

class FakeWindow extends EventEmitter {
  static getFocusedWindow = () => focus.window;
  content = { x: 0, y: 0, width: 1280, height: 820 };
  readonly contentView = {
    children: [] as unknown[],
    addChildView: vi.fn((view: unknown, index?: number) => {
      const c = this.contentView.children;
      if (index === undefined) c.push(view);
      else c.splice(index, 0, view);
    }),
    removeChildView: vi.fn((view: unknown) => {
      const c = this.contentView.children;
      if (c.includes(view)) c.splice(c.indexOf(view), 1);
    }),
  };
  getContentBounds = () => ({ ...this.content });
  getBounds = () => this.getContentBounds();
  isDestroyed = () => false;
  isVisible = () => true;
  isMinimized = () => false;
  isMaximized = () => false;
  isFullScreen = () => false;
  maximize = vi.fn();
  show = vi.fn();
  setTitleBarOverlay = vi.fn();
  setWindowButtonPosition = vi.fn();
}

vi.mock('electron', async () => ({
  WebContentsView: (await import('./fake-view')).FakeView,
  BaseWindow: FakeWindow,
  webContents: { getFocusedWebContents: () => focus.contents },
  app: {
    get isPackaged() {
      return focus.packaged;
    },
  },
  MessageChannelMain: class {},
  nativeTheme: { on: vi.fn(), off: vi.fn(), shouldUseDarkColors: false },
  screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 860 } }), getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 860 } }) },
  systemPreferences: {},
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}));
vi.mock('../../src/main/ipc', () => ({ registerCaller: vi.fn(), send: vi.fn() }));
vi.mock('../../src/main/security', () => ({ lockToOrigins: vi.fn() }));
vi.mock('../../src/main/perf', () => ({ epochNow: () => 0, markLaunch: vi.fn() }));
vi.mock('../../src/main/platform', () => ({
  get platform() {
    return focus.platform;
  },
  applyMaterial: vi.fn(),
  onUiScale: () => () => undefined,
  systemInfo: () => ({}),
  titleBarOverlay: () => ({}),
  trafficLightPosition: () => ({ x: 0, y: 0 }),
  uiScale: () => 1,
  windowChromeOptions: () => ({}),
}));

const { AppWindow } = await import('../../src/main/window');

/** Browser's word that a box asks for the keyboard (`setBoxes`): a new one each time, as ids are never used twice. */
let boxIds = 0;
const newBox = () => [`auth:${++boxIds}`];

function newWindow() {
  focus.platform = 'darwin';
  const w = new AppWindow({ id: 'w1' as WindowId, uiSession: {} as Session, bounds: null, sidebar: 'docked', sidebarWidth: 240, onBounds: vi.fn(), presenting: () => false });
  w.markShellPainted();
  const page = new FakeView();
  w.showTabs([page as unknown as WebContentsView], 0, null, []);
  const window = (w as unknown as { window: FakeWindow }).window;
  focus.window = window;
  const popover = w.popover as unknown as FakeView;
  const shell = w.shell as unknown as FakeView;
  // Who has the keyboard: one contents at a time, as main sees it.
  for (const c of [page.page, popover.page, shell.page]) c.isFocused = () => focus.contents === c;
  focus.contents = page.page;
  // Only what happens next counts (showing the tab focused it already).
  page.page.focus.mockClear();
  /** The OS makes `c` the first responder (its focus event; `then`, in the same native event), then a turn goes by. */
  const osFocuses = (c: FakeContents, then?: () => void) => {
    focus.contents = c;
    c.emit('focus');
    then?.();
    vi.runOnlyPendingTimers();
  };
  /** Chord goes behind, and comes back to the front with `c` made the first responder. */
  const comesBack = (c: FakeContents) => {
    window.emit('blur');
    focus.window = null;
    focus.contents = c;
    focus.window = window;
    window.emit('focus');
    vi.runOnlyPendingTimers();
  };
  const cardUp = () => w.setPopoverSize(360, 200);
  /** A press in `c`, which is how you put the keyboard somewhere (window.ts, `chosen`): its focus comes with it. */
  const press = (c: FakeContents) => {
    focus.contents = c;
    c.emit('before-mouse-event', {}, { type: 'mouseDown' });
    c.emit('focus');
  };
  return { w, page, window, popover, shell, osFocuses, comesBack, cardUp, press };
}

const fake = () => {
  vi.useFakeTimers();
  return () => vi.useRealTimers();
};

describe('coming back to a window, never the keyboard on a floating view that doesn’t own it (#201, agents.spec’s “coming back to Chord”)', () => {
  it('a popover with no card: it goes to your page', () => {
    const done = fake();
    const { page, popover, comesBack } = newWindow();
    comesBack(popover.page);
    expect(page.page.focus).toHaveBeenCalled();
    done();
  });

  it('a card that doesn’t own it: it goes to your page, however long after the card came', () => {
    const done = fake();
    const { page, popover, comesBack, cardUp } = newWindow();
    cardUp();
    vi.advanceTimersByTime(5_000);
    page.page.focus.mockClear();
    comesBack(popover.page);
    expect(page.page.focus).toHaveBeenCalled();
    done();
  });

  it('a card Chord gave the keyboard (find, a card that asks) keeps it, shown or hidden for a moment', () => {
    const done = fake();
    const { w, page, popover, comesBack, cardUp } = newWindow();
    cardUp();
    w.focusPopover();
    page.page.focus.mockClear();
    let moving = false;
    Object.defineProperty((w as unknown as { snapshots: object }).snapshots, 'active', { get: () => moving });
    for (moving of [false, true]) {
      cardUp();
      expect(popover.getVisible()).toBe(!moving);
      comesBack(popover.page);
      expect(page.page.focus, String(moving)).not.toHaveBeenCalled();
    }
    done();
  });

  it('back to where the keyboard was as the window went behind: the shell (its address bar), not the page', () => {
    const done = fake();
    const { page, popover, shell, comesBack, press } = newWindow();
    press(shell.page);
    comesBack(popover.page);
    expect(shell.page.focus).toHaveBeenCalled();
    expect(page.page.focus).not.toHaveBeenCalled();
    done();
  });

  it('a page parked here that takes the keyboard gives it back to your page', () => {
    const done = fake();
    const { w, page } = newWindow();
    const agent = new FakeView();
    w.park([agent as unknown as WebContentsView]);
    page.page.focus.mockClear();
    focus.contents = agent.page;
    agent.page.emit('focus');
    vi.runOnlyPendingTimers();
    expect(page.page.focus).toHaveBeenCalled();
    done();
  });
});

describe('a card never takes the keyboard on its own (#200)', () => {
  it('focus the OS gives a card as it appears, or any time after, goes back to the page', () => {
    const done = fake();
    const { page, popover, osFocuses, cardUp } = newWindow();
    cardUp();
    osFocuses(popover.page);
    expect(page.page.focus).toHaveBeenCalledTimes(1);
    focus.contents = page.page;
    vi.advanceTimersByTime(1_500);
    osFocuses(popover.page);
    expect(page.page.focus).toHaveBeenCalledTimes(2);
    done();
  });

  it('a click in a card that didn’t ask owns it: its focus event can come before the mouse-down (B1)', () => {
    const done = fake();
    const { page, popover, osFocuses, cardUp } = newWindow();
    cardUp();
    osFocuses(popover.page, () => popover.page.emit('before-mouse-event', {}, { type: 'mouseDown' }));
    expect(page.page.focus).not.toHaveBeenCalled();
    done();
  });

  it('a card that asked keeps it, asked before or after it showed, and after a frame snapshot hid it for more than a second (B2)', () => {
    const done = fake();
    const after = newWindow();
    after.cardUp();
    after.w.focusPopover();
    after.osFocuses(after.popover.page);
    expect(after.page.page.focus).not.toHaveBeenCalled();
    const before = newWindow();
    before.w.focusPopover();
    before.cardUp();
    expect(before.popover.page.focus).toHaveBeenCalled();
    let moving = true;
    Object.defineProperty((before.w as unknown as { snapshots: object }).snapshots, 'active', { get: () => moving });
    before.cardUp();
    expect(before.popover.getVisible()).toBe(false);
    vi.advanceTimersByTime(1_500);
    moving = false;
    before.cardUp();
    before.osFocuses(before.popover.page);
    expect(before.page.page.focus).not.toHaveBeenCalled();
    done();
  });

  it('what the cards owned goes with the last card: the next one, which didn’t ask, doesn’t own it (S1)', () => {
    const done = fake();
    const { w, page, popover, osFocuses, cardUp } = newWindow();
    cardUp();
    w.focusPopover();
    w.setCards(false);
    w.setPopoverSize(0, 0);
    cardUp();
    osFocuses(popover.page);
    expect(page.page.focus).toHaveBeenCalled();
    done();
  });

  it('the card that asked answered, others left: they don’t own it, and it goes back (Browser: popoverDoneAsking)', () => {
    const done = fake();
    const { w, page, popover, cardUp } = newWindow();
    cardUp();
    w.setBoxes(newBox());
    focus.contents = popover.page;
    w.setBoxes([]);
    vi.runOnlyPendingTimers();
    expect(page.page.focus).toHaveBeenCalled();
    done();
  });

  it('F6 to the cards owns it only while they’re shown; F6 elsewhere ends it (S1, S2)', () => {
    const done = fake();
    const hidden = newWindow();
    hidden.w.focusRegion('popover');
    hidden.cardUp();
    hidden.shell.page.focus.mockClear();
    hidden.osFocuses(hidden.popover.page);
    // Back where that F6 left you: the shell.
    expect(hidden.shell.page.focus).toHaveBeenCalled();
    const shown = newWindow();
    shown.cardUp();
    shown.w.focusRegion('popover');
    shown.osFocuses(shown.popover.page);
    expect(shown.page.page.focus).not.toHaveBeenCalled();
    shown.w.focusRegion('page');
    focus.contents = shown.page.page;
    shown.page.page.focus.mockClear();
    shown.osFocuses(shown.popover.page);
    expect(shown.page.page.focus).toHaveBeenCalled();
    done();
  });

  it('back to where the keyboard was when the card came: the shell, not the page (B3)', () => {
    const done = fake();
    const { page, popover, shell, osFocuses, cardUp, press } = newWindow();
    press(shell.page);
    cardUp();
    osFocuses(popover.page);
    expect(shell.page.focus).toHaveBeenCalled();
    expect(page.page.focus).not.toHaveBeenCalled();
    done();
  });

  it('nothing while the window isn’t the focused one (B5), and nothing on Windows or Linux (B4)', () => {
    const done = fake();
    const behind = newWindow();
    behind.cardUp();
    focus.window = null;
    behind.osFocuses(behind.popover.page);
    expect(behind.page.page.focus).not.toHaveBeenCalled();
    for (const os of ['win32', 'linux']) {
      const other = newWindow();
      focus.platform = os;
      other.cardUp();
      other.osFocuses(other.popover.page);
      other.comesBack(other.popover.page);
      expect(other.page.page.focus, os).not.toHaveBeenCalled();
    }
    done();
  });

  it('the menu under a field never keeps the keyboard it didn’t get by a click (#200’s run: the menu had it)', () => {
    const done = fake();
    const { w, page, osFocuses } = newWindow();
    const menu = w.ensureMenuView() as unknown as FakeContents;
    menu.isFocused = () => focus.contents === menu;
    osFocuses(menu);
    expect(page.page.focus).toHaveBeenCalledTimes(1);
    focus.contents = page.page;
    osFocuses(menu, () => menu.emit('before-mouse-event', {}, { type: 'mouseDown' }));
    expect(page.page.focus).toHaveBeenCalledTimes(1);
    done();
  });
});

/** Round 3 of #245 (Neon's and Opus's reviews of 989d8aa): who owns the keyboard, and when that ends. */
describe('who owns the keyboard, and when that ends (#245, round 3)', () => {
  it('a card that asks owns it until it’s answered; one you clicked in keeps it when another card’s ask ends (B1)', () => {
    const done = fake();
    const { w, page, popover, osFocuses, cardUp } = newWindow();
    cardUp();
    w.setBoxes(newBox());
    // You click into the save card beside it (a passphrase), then the page cancels the sign-in box.
    popover.page.emit('before-mouse-event', {}, { type: 'mouseDown' });
    w.setBoxes([]);
    osFocuses(popover.page);
    expect(page.page.focus).not.toHaveBeenCalled();
    done();
  });

  it('find (yours) is never ended by an ask being answered (B1)', () => {
    const done = fake();
    const { w, page, popover, osFocuses, cardUp } = newWindow();
    cardUp();
    w.focusPopover();
    w.setBoxes([]);
    osFocuses(popover.page);
    expect(page.page.focus).not.toHaveBeenCalled();
    done();
  });

  it('find, then Esc to the page, then coming back: the popover owns nothing any more (B2, #201)', () => {
    const done = fake();
    const { w, page, popover, comesBack, cardUp } = newWindow();
    cardUp();
    w.focusPopover();
    focus.contents = page.page;
    popover.page.emit('blur');
    vi.runOnlyPendingTimers();
    page.page.focus.mockClear();
    comesBack(popover.page);
    expect(page.page.focus).toHaveBeenCalled();
    done();
  });

  it('a click in a card, then one in the page, then coming back: the card owns nothing any more (B2, #201)', () => {
    const done = fake();
    const { page, popover, osFocuses, comesBack, cardUp } = newWindow();
    cardUp();
    osFocuses(popover.page, () => popover.page.emit('before-mouse-event', {}, { type: 'mouseDown' }));
    focus.contents = page.page;
    popover.page.emit('blur');
    vi.runOnlyPendingTimers();
    page.page.focus.mockClear();
    comesBack(popover.page);
    expect(page.page.focus).toHaveBeenCalled();
    done();
  });

  it('the keyboard going to the shell ends it too, without a blur (B2: blur may not come on macOS)', () => {
    const done = fake();
    const { w, page, popover, shell, comesBack, cardUp, press } = newWindow();
    cardUp();
    w.focusPopover();
    press(shell.page);
    page.page.focus.mockClear();
    comesBack(popover.page);
    expect(shell.page.focus).toHaveBeenCalled();
    done();
  });

  it('not when the window went behind, nor while a frame snapshot hides the cards: they still own it (B2)', () => {
    const done = fake();
    const { w, page, popover, cardUp, comesBack } = newWindow();
    cardUp();
    w.focusPopover();
    focus.window = null;
    focus.contents = null;
    popover.page.emit('blur');
    vi.runOnlyPendingTimers();
    comesBack(popover.page);
    expect(page.page.focus).not.toHaveBeenCalled();
    let moving = true;
    Object.defineProperty((w as unknown as { snapshots: object }).snapshots, 'active', { get: () => moving });
    cardUp();
    focus.contents = page.page;
    popover.page.emit('blur');
    vi.runOnlyPendingTimers();
    moving = false;
    cardUp();
    comesBack(popover.page);
    expect(page.page.focus).not.toHaveBeenCalled();
    done();
  });

  it('an old card’s late 0 × 0 never takes a new card’s ask away (B3)', () => {
    const done = fake();
    const { w, page, popover, osFocuses, cardUp } = newWindow();
    cardUp();
    // The old card closes (Browser says so), a new one asks while the popover reports the old one gone, late.
    w.setCards(false);
    popover.setVisible(false);
    w.setBoxes(newBox());
    w.setCards(true);
    w.setPopoverSize(0, 0);
    cardUp();
    expect(popover.page.focus).toHaveBeenCalled();
    osFocuses(popover.page);
    expect(page.page.focus).not.toHaveBeenCalled();
    done();
  });

  it('no card left (Browser’s word): nothing owned, nothing waiting; the next card that doesn’t ask owns nothing (S1)', () => {
    const done = fake();
    const { w, page, popover, osFocuses, cardUp } = newWindow();
    cardUp();
    w.focusPopover();
    w.setCards(false);
    w.setPopoverSize(0, 0);
    cardUp();
    osFocuses(popover.page);
    expect(page.page.focus).toHaveBeenCalled();
    done();
  });

  it('a card that asks waits while the command bar covers it, and takes the keyboard as it closes (B4)', () => {
    const done = fake();
    const { w, popover, cardUp } = newWindow();
    w.markOverlayReady();
    w.openOverlay('new', '');
    cardUp();
    popover.page.focus.mockClear();
    w.setBoxes(newBox());
    expect(popover.page.focus).not.toHaveBeenCalled();
    w.closeOverlay();
    expect(popover.page.focus).toHaveBeenCalled();
    done();
  });

  it('and while a page is full screen, until it leaves it (B4)', () => {
    const done = fake();
    const { w, popover, cardUp } = newWindow();
    cardUp();
    w.setPageFullScreen(true);
    popover.page.focus.mockClear();
    w.setBoxes(newBox());
    expect(popover.page.focus).not.toHaveBeenCalled();
    w.setPageFullScreen(false);
    vi.runOnlyPendingTimers();
    expect(popover.page.focus).toHaveBeenCalled();
    done();
  });

  it('the command bar opening ends what the cards owned; the keyboard goes back to the command bar (S1)', () => {
    const done = fake();
    const { w, page, popover, osFocuses, cardUp } = newWindow();
    const overlay = (w.overlay as unknown as FakeView).page;
    overlay.isFocused = () => focus.contents === overlay;
    cardUp();
    w.focusPopover();
    w.markOverlayReady();
    w.openOverlay('new', '');
    overlay.focus.mockClear();
    osFocuses(popover.page);
    expect(overlay.focus).toHaveBeenCalled();
    expect(page.page.focus).not.toHaveBeenCalled();
    done();
  });

  it('never back to another window’s contents, nor a pane that’s hidden: the page you see, then the shell (Should-fix 5)', () => {
    const done = fake();
    const { page, popover, osFocuses, cardUp } = newWindow();
    const other = new FakeView().page;
    focus.contents = other;
    cardUp();
    osFocuses(popover.page);
    expect(other.focus).not.toHaveBeenCalled();
    expect(page.page.focus).toHaveBeenCalled();
    done();
  });

  it('never back to where it was once that’s gone from sight: not to the command bar after it closed', () => {
    const done = fake();
    const { w, page, popover, osFocuses, cardUp } = newWindow();
    const overlay = (w.overlay as unknown as FakeView).page;
    w.markOverlayReady();
    w.openOverlay('new', '');
    w.closeOverlay();
    // Nothing of this window's had it as the card came (the closing command bar's focus hasn't landed yet).
    focus.contents = null;
    cardUp();
    overlay.focus.mockClear();
    page.page.focus.mockClear();
    osFocuses(popover.page);
    expect(overlay.focus).not.toHaveBeenCalled();
    expect(page.page.focus).toHaveBeenCalled();
    done();
  });

  it('F6 elsewhere ends the menu’s click, too (S1: keysMovedOnPurpose)', () => {
    const done = fake();
    const { w, page, osFocuses } = newWindow();
    const menu = w.ensureMenuView() as unknown as FakeContents;
    menu.isFocused = () => focus.contents === menu;
    osFocuses(menu, () => menu.emit('before-mouse-event', {}, { type: 'mouseDown' }));
    expect(page.page.focus).not.toHaveBeenCalled();
    w.focusRegion('page');
    page.page.focus.mockClear();
    osFocuses(menu);
    expect(page.page.focus).toHaveBeenCalled();
    done();
  });

  it('the popover is placed before it’s shown, never shown where it was last (B6)', () => {
    const { w, popover } = newWindow();
    popover.setBounds.mockClear();
    popover.setVisible.mockClear();
    w.setPopoverSize(360, 200);
    const placed = popover.setBounds.mock.invocationCallOrder[0]!;
    const shown = popover.setVisible.mock.invocationCallOrder.find((_, i) => popover.setVisible.mock.calls[i]![0] === true)!;
    expect(placed).toBeLessThan(shown);
  });

  it('the focus log: only with the test hooks on, in an unpackaged build', () => {
    process.env['CHORD_E2E_HOOKS'] = '1';
    try {
      focus.packaged = true;
      const packaged = newWindow();
      packaged.cardUp();
      expect(packaged.w.cardFocusForTests()).toEqual([]);
      focus.packaged = false;
      const unpackaged = newWindow();
      unpackaged.cardUp();
      expect(unpackaged.w.cardFocusForTests().length).toBeGreaterThan(0);
    } finally {
      delete process.env['CHORD_E2E_HOOKS'];
      focus.packaged = true;
    }
  });
});

/** The last push of #245 (Opus's round 3 at ee90173): the last ask answered, a pane's focus, and the guards' tests. */
describe('the last push (#245, Opus’s round 3)', () => {
  it('the last card that asked, answered: the keyboard comes back, though Browser already said no card is left (P1)', () => {
    const done = fake();
    const { w, page, popover, cardUp } = newWindow();
    cardUp();
    w.setBoxes(newBox());
    focus.contents = popover.page;
    page.page.focus.mockClear();
    // Browser's order: the cards are gone, then the ask is answered.
    w.setCards(false);
    w.setBoxes([]);
    vi.runOnlyPendingTimers();
    expect(page.page.focus).toHaveBeenCalled();
    done();
  });

  it('the page taking the keyboard, with no blur from the cards, ends what they owned (P3: find closing)', () => {
    const done = fake();
    const { w, page, popover, comesBack, cardUp } = newWindow();
    cardUp();
    w.focusPopover();
    focus.contents = page.page;
    page.page.emit('focus');
    page.page.focus.mockClear();
    comesBack(popover.page);
    expect(page.page.focus).toHaveBeenCalled();
    done();
  });

  it('a card asked for while the keyboard was in the shell gives it back to the shell when answered', () => {
    const done = fake();
    const { w, page, popover, shell, cardUp, press } = newWindow();
    focus.contents = null;
    cardUp();
    press(shell.page);
    page.page.focus.mockClear();
    w.setBoxes(newBox());
    focus.contents = popover.page;
    w.setBoxes([]);
    vi.runOnlyPendingTimers();
    expect(shell.page.focus).toHaveBeenCalled();
    expect(page.page.focus).not.toHaveBeenCalled();
    done();
  });

  it('never back to Peek while it isn’t on screen (waiting for the command bar to start)', () => {
    const done = fake();
    const { w, page, popover, osFocuses, cardUp } = newWindow();
    const peek = new FakeView();
    w.openPeek(peek as unknown as WebContentsView, { url: 'https://peek.test/' } as never, 0);
    focus.contents = peek.page;
    cardUp();
    osFocuses(popover.page);
    expect(peek.page.focus).not.toHaveBeenCalled();
    expect(page.page.focus).toHaveBeenCalled();
    done();
  });

  it('never back to a pane that isn’t shown: the shell instead', () => {
    const done = fake();
    const { page, popover, shell, osFocuses, cardUp } = newWindow();
    page.setVisible(false);
    focus.contents = page.page;
    cardUp();
    osFocuses(popover.page);
    expect(page.page.focus).not.toHaveBeenCalled();
    expect(shell.page.focus).toHaveBeenCalled();
    done();
  });

  it('F6 into the cards owns the keyboard: the OS’s next focus there stays', () => {
    const done = fake();
    const { w, page, popover, osFocuses, cardUp } = newWindow();
    cardUp();
    w.focusRegion('popover');
    page.page.focus.mockClear();
    osFocuses(popover.page);
    expect(page.page.focus).not.toHaveBeenCalled();
    done();
  });

  it('another tab, or Peek closing, ends what the cards owned', () => {
    const done = fake();
    const tab = newWindow();
    tab.cardUp();
    tab.w.focusPopover();
    const other = new FakeView();
    other.page.isFocused = () => focus.contents === other.page;
    tab.w.showTabs([other as unknown as WebContentsView], 0, null, []);
    other.page.focus.mockClear();
    tab.osFocuses(tab.popover.page);
    expect(other.page.focus).toHaveBeenCalled();
    const peeked = newWindow();
    peeked.w.markOverlayReady();
    peeked.w.openPeek(new FakeView() as unknown as WebContentsView, { url: 'https://peek.test/' } as never, 0);
    peeked.cardUp();
    peeked.w.focusPopover();
    peeked.w.closePeek();
    peeked.page.page.focus.mockClear();
    focus.contents = null;
    peeked.osFocuses(peeked.popover.page);
    expect(peeked.page.page.focus).toHaveBeenCalled();
    done();
  });

  it('the menu’s click ends with it: a new menu doesn’t own the keyboard', () => {
    const done = fake();
    const { w, page, osFocuses } = newWindow();
    const first = w.ensureMenuView() as unknown as FakeContents;
    first.isFocused = () => focus.contents === first;
    osFocuses(first, () => first.emit('before-mouse-event', {}, { type: 'mouseDown' }));
    first.destroy();
    const next = w.ensureMenuView() as unknown as FakeContents;
    next.isFocused = () => focus.contents === next;
    page.page.focus.mockClear();
    osFocuses(next);
    expect(page.page.focus).toHaveBeenCalled();
    done();
  });

  it('an ask waiting for hidden cards still takes the keyboard after the command bar opened and closed over it (P2)', () => {
    const done = fake();
    const { w, popover, cardUp } = newWindow();
    w.setBoxes(newBox());
    w.markOverlayReady();
    w.openOverlay('new', '');
    cardUp();
    expect(popover.page.focus).not.toHaveBeenCalled();
    w.closeOverlay();
    expect(popover.page.focus).toHaveBeenCalled();
    done();
  });
});

describe('a view of Chord’s that loads out of sight (#848)', () => {
  it('never takes the keyboard with it: the command bar, the popover, the menu under a field, the preview; the shell, first on screen, may', () => {
    const { w, popover, shell } = newWindow();
    const takes = (view: unknown) => (view as FakeView).options?.webPreferences?.['focusOnNavigation'];
    w.ensureMenuView();
    const menu = (w as unknown as { menuView: FakeView }).menuView;
    expect([popover, w.overlay, w.preview, menu].map(takes)).toEqual([false, false, false, false]);
    expect(takes(shell)).toBe(true);
  });
});

describe('a split with a pane that has no page (#609 r1, B2: a sandboxed popup’s tab, Chord’s frame in its place)', () => {
  it('each page keeps its own place; the empty one is left for the shell, for 2 and 3 panes', () => {
    for (const count of [2, 3]) {
      const t = newWindow();
      const pages = Array.from({ length: count }, () => new FakeView());
      const sizes = Array.from({ length: count }, () => 1 / count);
      // All there: where each place is.
      t.w.showTabs(pages as unknown as WebContentsView[], 0, { direction: 'row', sizes }, []);
      const places = pages.map((v) => v.getBounds());
      // The middle (or last) one has no page now: the others stay in their places.
      const gone = 1;
      const views = pages.map((v, i) => (i === gone ? null : (v as unknown as WebContentsView)));
      t.w.showTabs(views, 0, { direction: 'row', sizes }, []);
      pages.forEach((v, i) => {
        if (i !== gone) expect(v.getBounds(), `${count} panes, pane ${i}`).toEqual(places[i]);
      });
    }
  });

  it('its active pane with no page: the shell takes the keyboard', () => {
    const t = newWindow();
    const left = new FakeView();
    t.w.showTabs([left as unknown as WebContentsView, null], 1, { direction: 'row', sizes: [0.5, 0.5] }, []);
    expect(t.shell.page.focus).toHaveBeenCalled();
    expect(left.page.focus).not.toHaveBeenCalled();
  });
});

describe('a box that asks as another tab comes (#797, Neon on ebac184c)', () => {
  it('keeps the keyboard it’s given: a tab switch doesn’t take its claim', () => {
    const done = fake();
    const { w, popover, osFocuses, cardUp } = newWindow();
    w.setPopoverOver(true);
    w.setBoxes(newBox());
    const other = new FakeView();
    other.page.isFocused = () => focus.contents === other.page;
    w.showTabs([other as unknown as WebContentsView], 0, null, []);
    cardUp();
    expect(popover.page.focus).toHaveBeenCalled();
    other.page.focus.mockClear();
    osFocuses(popover.page);
    expect(other.page.focus).not.toHaveBeenCalled();
    done();
  });
});
