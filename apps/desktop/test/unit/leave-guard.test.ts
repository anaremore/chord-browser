/**
 * main/leave-guard.ts' rules, one by one (#144): which pages are asked, what *Stay* and *Leave* do, and what's let through.
 * Any order of things is leave-guard.sim.test.ts'; the real thing is leave-page.spec.ts. What a command would close, and
 * every place in main that closes a page by itself, are closed-by.test.ts'.
 */
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LEAVE_AGAIN, LEAVE_WATCH } from '../../src/main/leave-again';
import { ANSWER_MS, ASKED_MS, CLICKED_MS, LeaveGuard, MOVING_MS, PASS_MS, type LeaveGuardDeps } from '../../src/main/leave-guard';
import { attachShortcuts } from '../../src/main/keyboard';
import { extensionAmong, leavingPages } from '../../src/main/page-dialogs';

beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
afterEach(() => void vi.useRealTimers());

/** A page as Electron has it: whether it minds being left, and whether it answers at all. */
class Page extends EventEmitter {
  minds = true;
  hangs = false;
  waiting = false;
  crashed = false;
  destroyed = false;
  /** Chord's own listener is there: without one, asking closes the page. */
  listens = false;
  probes = 0;
  frames: unknown[] = [];
  mainFrame = { frames: this.frames };
  canGoBack = true;
  navigationHistory = { canGoBack: () => this.canGoBack };
  /** Its `beforeunload` never ends, and Chromium never gives up on it (a debugger is there). */
  neverAnswers = false;
  isDestroyed = () => this.destroyed;
  isCrashed = () => this.crashed;
  isWaitingForResponse = () => this.waiting;
  use(name = 'before-mouse-event', input: object = { type: 'mouseDown', button: 'left' }) {
    this.emit(name, {}, input);
  }
  /** Chromium asks whether it may go. */
  unload(): 'goes' | 'stays' {
    const event = { preventDefault: vi.fn() };
    this.emit('will-prevent-unload', event);
    return event.preventDefault.mock.calls.length > 0 ? 'goes' : 'stays';
  }
  close(how?: { waitForBeforeUnload: boolean }) {
    expect(how).toEqual({ waitForBeforeUnload: true });
    expect(this.listens, 'a page with no listener is closed, not asked').toBe(true);
    this.probes++;
    if (this.neverAnswers) return;
    setTimeout(() => {
      if (this.minds) this.unload();
      let stopped = false;
      this.emit('-before-unload-fired', { preventDefault: () => (stopped = true) }, !this.minds);
      expect(stopped, 'the page is asked, never closed').toBe(true);
    }, 1);
  }
}

function setup(over: Partial<LeaveGuardDeps> = {}) {
  const asks: { pages: Page[]; still(): Page[]; byPage: boolean; answer(leave: boolean | null): void }[] = [];
  const ran: string[] = [];
  const heard: { own: { url: string; moves: boolean } | null; gesture: number } = { own: null, gesture: 0 };
  const back = vi.fn();
  const stayed = vi.fn();
  const guard = new LeaveGuard({
    quiet: () => false,
    asking: () => false,
    hidden: () => false,
    stopped: () => false,
    peeked: () => false,
    opensProgram: () => false,
    leavingAll: () => false,
    run: (contents, js) => {
      const page = contents as unknown as Page;
      if (page.hangs) return new Promise(() => undefined);
      ran.push(js);
      if (js.startsWith('addEventListener')) page.listens = true;
      if (js.startsWith('removeEventListener')) page.listens = false;
      return Promise.resolve(js.includes('take(') ? heard.own : 1);
    },
    lastGesture: () => heard.gesture,
    ask: (pages, byPage, answer) => Boolean(asks.push({ pages: pages() as unknown as Page[], still: pages as unknown as () => Page[], byPage, answer })),
    asked: () => false,
    back,
    stayed,
    ...over,
  });
  const page = (used = true) => {
    const made = new Page();
    guard.attach(made as never);
    if (used) made.use();
    return made;
  };
  return { guard, page, asks, ran, heard, back, stayed, settle: () => vi.advanceTimersByTimeAsync(5) };
}
const of = (...pages: Page[]) => pages as never;
const OWN = { url: 'https://b.example/', moves: true };
/** Its tab goes to another page. */
const elsewhere = { byPage: false, within: false };

describe('a page that’s closing (free)', () => {
  it('untouched: it goes, never asked', () => {
    const t = setup();
    const page = t.page(false);
    // Nor by the pointer passing, the wheel, a button let go there, a modifier, or a key with no name.
    page.use('before-mouse-event', { type: 'mouseMove' });
    page.use('before-mouse-event', { type: 'mouseUp', button: 'left' });
    page.use('input-event', { type: 'mouseWheel' });
    page.use('before-input-event', { type: 'keyDown', key: 'Control' });
    page.use('before-input-event', { type: 'keyDown', key: '' });
    page.use('before-input-event', { type: 'keyUp', key: 'a' });
    expect(t.guard.free(of(page), vi.fn())).toBe(true);
    expect(page.probes).toBe(0);
  });

  it('a key Chord takes itself is no use of it: the Ctrl+W that closes it', () => {
    const t = setup();
    const page = new Page();
    attachShortcuts(page as never, { run: () => true, onControlUp: () => undefined } as never);
    t.guard.attach(page as never);
    const mod = process.platform === 'darwin' ? { meta: true, control: false } : { meta: false, control: true };
    page.emit('before-input-event', { preventDefault: vi.fn() }, { type: 'keyDown', key: 'w', code: 'KeyW', alt: false, shift: false, ...mod });
    expect(t.guard.used()).toEqual([]);
    page.emit('before-input-event', { preventDefault: vi.fn() }, { type: 'keyDown', key: 'w', code: 'KeyW', alt: false, shift: false, meta: false, control: false });
    expect(t.guard.used()).toEqual([page]);
  });

  it.each([
    ['a click, in any frame', 'before-mouse-event', { type: 'mouseDown', button: 'left' }],
    ['a key', 'before-input-event', { type: 'keyDown', key: 'a' }],
    ['a touch', 'input-event', { type: 'touchStart' }],
  ])('%s is use: it’s asked', (_what, name, input) => {
    const t = setup();
    const page = t.page(false);
    page.use(name, input);
    expect(t.guard.used()).toEqual([page]);
    expect(t.guard.free(of(page), vi.fn())).toBe(false);
  });

  it('that says it’s fine: it goes a moment later, with no card', async () => {
    const t = setup();
    const page = t.page();
    page.minds = false;
    const again = vi.fn(() => expect(t.guard.free(of(page), again)).toBe(true));
    expect(t.guard.free(of(page), again)).toBe(false);
    await t.settle();
    expect(again).toHaveBeenCalledTimes(1);
    expect(t.asks).toEqual([]);
    // What was put there for it is off again, and the next time it's asked afresh.
    expect(page.listens).toBe(false);
    expect(t.guard.free(of(page), vi.fn())).toBe(false);
  });

  it('that minds: one card for all that do; Stay leaves everything, and Leave goes on, let by once', async () => {
    const t = setup();
    const [a, b, fine, untouched] = [t.page(), t.page(), t.page(), t.page(false)];
    fine.minds = false;
    const again = vi.fn(() => void t.guard.free(of(a, b, fine, untouched), again));
    t.guard.free(of(a, b, fine, untouched), again);
    await t.settle();
    expect(t.asks).toHaveLength(1);
    expect(t.asks[0]).toMatchObject({ pages: [a, b], byPage: false });
    t.asks[0]!.answer(false);
    expect(again).not.toHaveBeenCalled();
    t.guard.free(of(a, b, fine, untouched), again);
    await t.settle();
    t.asks[1]!.answer(true);
    await t.settle();
    // Let by, but for the one the card wasn't about: asked once more, and fine.
    expect(again).toHaveBeenCalledTimes(2);
    expect(t.asks).toHaveLength(2);
    expect(t.guard.free(of(a), vi.fn())).toBe(false);
  });

  it('changed while the card for another was up: Leave is for that other one, and this is asked about too', async () => {
    const t = setup();
    const [a, b] = [t.page(), t.page()];
    b.minds = false;
    const again = vi.fn(() => void (t.guard.free(of(a, b), again) && went()));
    const went = vi.fn();
    t.guard.free(of(a, b), again);
    await t.settle();
    expect(t.asks[0]!.pages).toEqual([a]);
    b.minds = true;
    t.asks[0]!.answer(true);
    await t.settle();
    expect(went).not.toHaveBeenCalled();
    expect(t.asks[1]!.pages).toEqual([b]);
    t.asks[1]!.answer(true);
    expect(went).toHaveBeenCalledTimes(1);
    expect(t.asks).toHaveLength(2);
  });

  it('that hangs, crashed, waits for you, or has Chord’s own words in its place: it goes, asked nothing', async () => {
    const [asking, hidden] = [new Set<unknown>(), new Set<unknown>()];
    const t = setup({ asking: (contents) => asking.has(contents), hidden: (contents) => hidden.has(contents) });
    const [hangs, crashed, waits, warned] = [t.page(), t.page(), t.page(), t.page()];
    hangs.hangs = crashed.crashed = true;
    asking.add(waits);
    hidden.add(warned);
    const again = vi.fn();
    t.guard.free(of(hangs, crashed, waits, warned), again);
    await vi.advanceTimersByTimeAsync(ANSWER_MS - 1);
    expect(again).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(again).toHaveBeenCalledTimes(1);
    expect([hangs, crashed, waits, warned].map((p) => p.probes)).toEqual([0, 0, 0, 0]);
  });

  it('that never answers holds nothing for longer than the limit, with however many like it', async () => {
    const t = setup();
    const pages = Array.from({ length: 20 }, () => Object.assign(t.page(), { neverAnswers: true }));
    const again = vi.fn();
    t.guard.free(of(...pages), again);
    await vi.advanceTimersByTimeAsync(ASKED_MS - 1);
    expect(again).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(again).toHaveBeenCalledTimes(1);
  });

  it('busy for longer than it has to answer: what was put there for it is taken off all the same', async () => {
    let free = () => undefined as void;
    const ran: string[] = [];
    const t = setup({ run: (_c, js) => (ran.push(js), js.startsWith('addEventListener') ? new Promise((done) => (free = () => done(1))) : Promise.resolve(1)) });
    t.guard.free(of(t.page()), vi.fn());
    await vi.advanceTimersByTimeAsync(ANSWER_MS);
    free();
    await t.settle();
    const listener = /\[(\d+)\]/.exec(ran.find((js) => js.startsWith('addEventListener'))!)![1];
    expect(ran.filter((js) => js.startsWith('removeEventListener') && js.includes(`[${listener}]`))).toHaveLength(1);
  });

  it('whose next page is still loading is asked as any: what’s there is still yours', async () => {
    const t = setup();
    const page = t.page();
    page.waiting = true;
    t.guard.free(of(page), vi.fn());
    await t.settle();
    expect(t.asks).toHaveLength(1);
  });

  it.each([false, true])('whose next page comes just as it’s asked: that one has no listener, and asking would close it (you use it already: %s)', async (used) => {
    let ran = () => undefined as void;
    const t = setup({ run: (_c, js) => (js.startsWith('addEventListener') ? new Promise((done) => (ran = () => done(1))) : Promise.resolve(1)) });
    const page = t.page();
    const again = vi.fn();
    t.guard.free(of(page), again);
    page.emit('did-navigate');
    if (used) page.use();
    ran();
    await t.settle();
    expect(page.probes).toBe(0);
    expect(again).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['its next page comes', (page: Page) => page.emit('did-navigate')],
    ['it crashes', (page: Page) => page.emit('render-process-gone')],
    ['it’s gone', (page: Page) => page.emit('destroyed')],
  ])('%s while it’s asked: no answer is waited for, and the page after it is asked as any', async (_what, end) => {
    const t = setup();
    const page = Object.assign(t.page(), { neverAnswers: true });
    const again = vi.fn();
    t.guard.free(of(page), again);
    await t.settle();
    expect(page.probes).toBe(1);
    end(page);
    await t.settle();
    expect(again).toHaveBeenCalledTimes(1);
    if (_what === 'it’s gone') return;
    page.emit('did-navigate');
    page.neverAnswers = false;
    page.use();
    t.guard.free(of(page), vi.fn());
    await t.settle();
    expect(page.probes).toBe(2);
    expect(t.asks).toHaveLength(1);
  });

  it('let through already, by your Leave or because Chord takes you off it, isn’t asked again', async () => {
    const t = setup();
    const [left, flagged] = [t.page(), t.page()];
    t.guard.moving(left as never, vi.fn(), true);
    left.unload();
    t.asks[0]!.answer(true);
    t.guard.letGo(flagged as never);
    expect(t.guard.free(of(left, flagged), vi.fn())).toBe(true);
    // Its load turned out a download: it's still here, and minds.
    t.guard.started(left as never, elsewhere);
    expect(t.guard.free(of(left), vi.fn())).toBe(false);
  });

  it('your Leave for a load counts while Chord asks the page about closing too: the load goes, and isn’t lost', async () => {
    const t = setup();
    const page = Object.assign(t.page(), { neverAnswers: true });
    const load = vi.fn(() => expect(page.unload()).toBe('goes'));
    t.guard.moving(page as never, load, true);
    page.unload();
    t.guard.free(of(page), vi.fn());
    await t.settle();
    t.asks[0]!.answer(true);
    expect(load).toHaveBeenCalledTimes(1);
    // Used, it's over a moment later: one that went nowhere (another app's address) leaves nothing open behind it.
    vi.advanceTimersByTime(1001);
    expect(t.guard.free(of(page), vi.fn())).toBe(false);
  });

  it('your Leave is for the page it was about: the next one in its tab is asked as any', async () => {
    const t = setup();
    const [a, b] = [t.page(), t.page()];
    b.minds = false;
    const went = vi.fn();
    const again = vi.fn(() => void (t.guard.free(of(a, b), again) && went()));
    t.guard.free(of(a, b), again);
    await t.settle();
    b.minds = true;
    t.asks[0]!.answer(true);
    await t.settle();
    // While the other's card is up, the one you left goes elsewhere, and you change what's there now.
    a.emit('did-navigate');
    a.use();
    t.asks[1]!.answer(true);
    await t.settle();
    expect(went).not.toHaveBeenCalled();
    expect(t.asks[2]!.pages).toEqual([a]);
  });

  it('said it’s fine, and changed while another’s card was up, twice over: asked when it’s its turn', async () => {
    const t = setup();
    const [a, b, c] = [t.page(), t.page(), t.page(false)];
    a.minds = b.minds = false;
    const went = vi.fn();
    const again = vi.fn(() => void (t.guard.free(of(a, b, c), again) && went()));
    t.guard.free(of(a, b, c), again);
    // Used only now: it's asked next, and the others once more with it, so what they said before counts for nothing.
    c.use();
    await t.settle();
    expect(t.asks[0]!.pages).toEqual([c]);
    b.minds = true;
    t.asks[0]!.answer(true);
    await t.settle();
    expect(went).not.toHaveBeenCalled();
    expect(t.asks[1]!.pages).toEqual([b]);
    t.asks[1]!.answer(true);
    await t.settle();
    expect(went).toHaveBeenCalledTimes(1);
  });

  it('a page used while the others are asked, and one that hangs: it ends, with each asked twice at most', async () => {
    const t = setup();
    const [fine, hangs, late] = [t.page(), t.page(), t.page(false)];
    fine.minds = late.minds = false;
    hangs.hangs = true;
    const went = vi.fn();
    const again = vi.fn(() => void (t.guard.free(of(fine, hangs, late), again) && went()));
    t.guard.free(of(fine, hangs, late), again);
    await vi.advanceTimersByTimeAsync(10);
    late.use();
    await vi.advanceTimersByTimeAsync(ANSWER_MS * 3);
    expect(went).toHaveBeenCalledTimes(1);
    expect([fine.probes, late.probes]).toEqual([2, 1]);
  });

  it('one that minds, and has gone or has its next page by the time another has answered: nothing is done to it, and that next page is asked as any', async () => {
    for (const ends of ['closed', 'next'] as const) {
      const t = setup();
      const [page, slow] = [t.page(), t.page()];
      slow.neverAnswers = true;
      const again = vi.fn(() => void t.guard.free(of(page), again));
      t.guard.free(of(page, slow), again);
      await t.settle();
      if (ends === 'closed') page.destroyed = true;
      page.emit(ends === 'closed' ? 'destroyed' : 'did-navigate');
      if (ends === 'next') page.use();
      page.minds = false;
      await vi.advanceTimersByTimeAsync(ASKED_MS);
      expect([again.mock.calls.length, t.asks, t.stayed.mock.calls]).toEqual([ends === 'closed' ? 1 : 2, [], []]);
      expect(page.probes).toBe(ends === 'closed' ? 1 : 2);
    }
  });

  it('Stay is told to who asked, as is another question in its place; only Stay is yours', async () => {
    const t = setup();
    const page = t.page();
    const stayed = vi.fn();
    for (const answer of [null, false] as const) {
      t.guard.free(of(page), vi.fn(), undefined, stayed);
      await t.settle();
      t.asks.at(-1)!.answer(answer);
      expect(t.guard.knownUnsaved(page as never)).toBe(answer === false);
    }
    expect(stayed).toHaveBeenCalledTimes(2);
  });

  it('with nowhere to show a card: nothing is held', async () => {
    const t = setup({ ask: () => false });
    const page = t.page();
    const again = vi.fn();
    t.guard.free(of(page), again);
    await t.settle();
    expect(again).toHaveBeenCalledTimes(1);
    const load = vi.fn();
    t.guard.moving(page as never, load, true);
    page.unload();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('asking is a gain to it, till you use it again: no fullscreen meanwhile', async () => {
    const t = setup();
    const page = t.page();
    t.heard.gesture = Date.now() - 10;
    expect(t.guard.gained(page as never)).toBe(false);
    t.guard.free(of(page), vi.fn());
    await t.settle();
    expect(t.guard.gained(page as never)).toBe(true);
    t.heard.gesture = Date.now() + 1;
    expect(t.guard.gained(page as never)).toBe(false);
    // A key counts as much, in any frame of it: an F in a player another site's frame has.
    t.heard.gesture = 0;
    t.guard.free(of(page), vi.fn());
    await t.settle();
    page.use('before-input-event', { type: 'keyDown', key: 'Shift' });
    expect(t.guard.gained(page as never)).toBe(true);
    page.use('before-input-event', { type: 'keyDown', key: 'f' });
    expect(t.guard.gained(page as never)).toBe(false);
    // And it's heard no more, till it's asked again.
    expect(page.listenerCount('before-input-event')).toBe(0);
    t.guard.free(of(page), vi.fn());
    await t.settle();
    expect([t.guard.gained(page as never), page.listenerCount('before-input-event')]).toEqual([true, 1]);
    const popup = t.page();
    t.heard.gesture = 0;
    t.guard.windowCloses(popup as never, vi.fn());
    expect(t.guard.gained(popup as never)).toBe(true);
    popup.emit('did-navigate');
    expect(t.guard.gained(popup as never)).toBe(false);
  });

  it('asked twice at once, it’s asked once', async () => {
    const t = setup();
    const page = t.page();
    t.guard.free(of(page), vi.fn());
    t.guard.free(of(page), vi.fn());
    await t.settle();
    expect(page.probes).toBe(1);
  });

  it('that goes while it’s asked has nothing to ask about', async () => {
    const t = setup();
    const page = t.page();
    const again = vi.fn();
    t.guard.free(of(page), again);
    page.destroyed = true;
    page.emit('destroyed');
    await t.settle();
    expect(t.asks).toEqual([]);
    expect(again).toHaveBeenCalledTimes(1);
  });
});

describe('a page that’s going elsewhere (will-prevent-unload)', () => {
  it('a load of Chord’s: it stays, with its address; Leave does the same again, let through; Stay does nothing', () => {
    const t = setup();
    const page = t.page();
    const load = vi.fn(() => expect(page.unload()).toBe('goes'));
    t.guard.moving(page as never, load, true);
    expect(page.unload()).toBe('stays');
    expect(t.stayed).toHaveBeenCalledExactlyOnceWith(page);
    expect(t.asks[0]).toMatchObject({ pages: [page], byPage: false });
    t.asks[0]!.answer(false);
    expect(load).not.toHaveBeenCalled();
    t.guard.moving(page as never, load, true);
    page.unload();
    t.asks[1]!.answer(true);
    expect(load).toHaveBeenCalledTimes(1);
    // Never a way to keep it open: the pass is for the load it's for.
    vi.advanceTimersByTime(PASS_MS);
    expect(page.unload()).toBe('stays');
  });

  it('an extension’s load brings nothing to the front', () => {
    const t = setup();
    const page = t.page();
    t.guard.moving(page as never, vi.fn(), false);
    page.unload();
    expect(t.asks[0]!.byPage).toBe(true);
  });

  it('a load that started is done with: what the page does next isn’t taken for it', async () => {
    const t = setup();
    const page = t.page();
    const load = vi.fn();
    t.guard.moving(page as never, load, true);
    // Its own address changed, in the very `beforeunload` that's asking: not that.
    t.guard.started(page as never, { byPage: true, within: true });
    t.guard.started(page as never, elsewhere);
    t.heard.own = OWN;
    page.unload();
    await t.settle();
    t.asks[0]!.answer(true);
    expect(load).not.toHaveBeenCalled();
    expect(t.ran.at(-1)).toBe(LEAVE_AGAIN);
  });

  it('its own link, script or form: Leave does it again, where it was heard from its first use on', async () => {
    const t = setup();
    const page = t.page();
    expect(t.ran).toEqual([LEAVE_WATCH]);
    t.heard.own = OWN;
    expect(page.unload()).toBe('stays');
    await t.settle();
    expect(t.asks[0]).toMatchObject({ pages: [page], byPage: true });
    t.asks[0]!.answer(true);
    expect(t.ran.at(-1)).toBe(LEAVE_AGAIN);
    expect(page.unload()).toBe('goes');
  });

  it.each([
    ['a click just before, no frames', CLICKED_MS, 0, true, true],
    ['no click', CLICKED_MS + 1, 0, true, false],
    ['a frame, which may be what goes', 10, 1, true, false],
    ['nowhere to go back to', 10, 0, false, false],
  ])('nothing heard, %s: its own Back, or kept as it was', async (_what, ago, frames, canGoBack, asked) => {
    const t = setup();
    const page = t.page();
    t.heard.gesture = Date.now() - ago;
    page.frames.length = frames;
    page.canGoBack = canGoBack;
    expect(page.unload()).toBe('stays');
    await t.settle();
    expect(t.asks).toHaveLength(asked ? 1 : 0);
    t.asks[0]?.answer(true);
    expect(t.back).toHaveBeenCalledTimes(asked ? 1 : 0);
  });

  it('after Stay it can’t ask again by itself till you use it; and never over its own card', async () => {
    const cardUp = { now: false };
    const t = setup({ asked: () => cardUp.now });
    const page = t.page();
    t.heard.own = OWN;
    page.unload();
    await t.settle();
    t.asks[0]!.answer(false);
    expect(page.unload()).toBe('stays');
    await t.settle();
    expect(t.asks).toHaveLength(1);
    vi.advanceTimersByTime(10);
    t.heard.gesture = Date.now();
    cardUp.now = true;
    page.unload();
    await t.settle();
    expect(t.asks).toHaveLength(1);
    cardUp.now = false;
    page.unload();
    await t.settle();
    expect(t.asks).toHaveLength(2);
  });

  it.each([
    ['it was never used', {}, false, 'goes'],
    ['Chord is quitting, asked already', { leavingAll: () => true }, true, 'goes'],
    ['the window shows a warning in its place, so no card could be seen', { hidden: () => true }, true, 'goes'],
    ['what the assistant set off is being caught', { quiet: () => true }, true, 'stays'],
  ] as const)('%s: no card', async (_what, deps, used, how) => {
    const t = setup(deps);
    const page = t.page(used);
    t.guard.moving(page as never, vi.fn(), true);
    expect(page.unload()).toBe(how);
    await t.settle();
    expect(t.asks).toEqual([]);
  });

  it('Safe Browsing’s way off a flagged page is never kept', () => {
    const t = setup();
    const page = t.page();
    t.guard.letGo(page as never);
    expect(page.unload()).toBe('goes');
  });

  it('its next page starts afresh: unused, and heard again', () => {
    const t = setup();
    const page = t.page();
    page.emit('did-navigate');
    expect(t.guard.used()).toEqual([]);
    page.use();
    expect(t.guard.used()).toEqual([page]);
    expect(t.ran).toEqual([LEAVE_WATCH, LEAVE_WATCH]);
  });
});

describe('what else it can’t do', () => {
  it('the assistant’s click never leaves on the strength of a Leave of yours, but Safe Browsing’s way off goes all the same', () => {
    let quiet = false;
    const t = setup({ quiet: () => quiet });
    const page = t.page();
    t.guard.moving(page as never, vi.fn(), true);
    page.unload();
    t.asks[0]!.answer(true);
    quiet = true;
    expect(page.unload()).toBe('stays');
    t.guard.letGo(page as never);
    expect(page.unload()).toBe('goes');
  });

  it('its next page comes while it’s read what it set off, and you use that one already: what the last one wanted is nothing to it', async () => {
    let read = () => undefined as void;
    const opensProgram = vi.fn(() => false);
    const peeked = vi.fn(() => false);
    const t = setup({ opensProgram, peeked, run: (_c, js) => (js.startsWith('globalThis.chordLeave?.take(') ? new Promise((done) => (read = () => done(OWN))) : Promise.resolve(1)) });
    const page = t.page();
    t.heard.gesture = Date.now();
    expect(page.unload()).toBe('stays');
    page.emit('did-navigate');
    page.use();
    read();
    await t.settle();
    expect([t.asks, opensProgram.mock.calls, peeked.mock.calls]).toEqual([[], [], []]);
    // And it's kept as any.
    expect(page.unload()).toBe('stays');
  });

  /** What ends a document, whatever was asked of it: each leaves nothing to answer for it. */
  const ENDS: [string, (page: Page) => void][] = [
    ['another page comes, and you use it', (page) => (page.emit('did-navigate'), page.use())],
    ['it crashes', (page) => ((page.crashed = true), page.emit('render-process-gone'))],
    ['it crashes, and comes back', (page) => ((page.crashed = true), page.emit('render-process-gone'), (page.crashed = false), page.emit('did-navigate'), page.use())],
    ['it’s closed', (page) => ((page.destroyed = true), page.emit('destroyed'))],
  ];

  it.each(ENDS)('%s while a Peek in the way is asked about: nothing is left to ask, and its Leave is no other page’s', async (_what, ends) => {
    for (const load of ['Chord’s', 'its own', 'closing']) {
      const t = setup();
      const page = t.page();
      const again = vi.fn();
      t.heard.own = OWN;
      t.heard.gesture = Date.now();
      if (load === 'closing') t.guard.free(of(page), again);
      else {
        if (load === 'Chord’s') t.guard.moving(page as never, again, true);
        expect(page.unload()).toBe('stays');
      }
      await t.settle();
      expect(t.asks).toHaveLength(1);
      expect(t.asks[0]!.still()).toEqual([page]);
      t.ran.length = 0;
      ends(page);
      // What `askToLeave` looks at, with the Peek out of the way: no one to ask about, so it goes on (browser-leave.test.ts).
      expect(t.asks[0]!.still(), load).toEqual([]);
      t.asks[0]!.answer(true);
      await t.settle();
      expect(t.ran.filter((js) => js === LEAVE_AGAIN), load).toEqual([]);
      if (load === 'Chord’s') expect(again).not.toHaveBeenCalled();
      // The one there now is asked as any.
      if (!page.destroyed && !page.crashed) expect(page.unload(), load).toBe('stays');
    }
  });

  it.each(ENDS)('%s while it’s read what it set off: there’s nothing to ask', async (_what, ends) => {
    for (const own of [OWN, null]) {
      let read = () => undefined as void;
      const t = setup({ run: (_c, js) => (js.startsWith('globalThis.chordLeave?.take(') ? new Promise((done) => (read = () => done(own))) : Promise.resolve(1)) });
      const page = t.page();
      t.heard.gesture = Date.now();
      expect(page.unload()).toBe('stays');
      ends(page);
      read();
      await t.settle();
      expect([t.asks, t.back.mock.calls]).toEqual([[], []]);
    }
  });

  it('its next page comes while the card is up: the *Stay* that makes isn’t that one’s', async () => {
    for (const closing of [true, false]) {
      const t = setup();
      const page = t.page();
      t.heard.own = OWN;
      t.heard.gesture = Date.now();
      if (closing) t.guard.free(of(page), vi.fn());
      else page.unload();
      await t.settle();
      expect(t.asks).toHaveLength(1);
      page.emit('did-navigate');
      page.use();
      // The card goes with its page: that's *Stay* (page-dialogs.ts).
      t.asks[0]!.answer(false);
      expect(t.guard.knownUnsaved(page as never)).toBe(false);
      // It may ask, though you've clicked nothing since that Stay.
      expect(page.unload()).toBe('stays');
      await t.settle();
      expect(t.asks).toHaveLength(2);
    }
  });

  it('a site whose messages you stopped brings no card by going by itself; what you click there, and your own going, ask as ever', async () => {
    const peeked = vi.fn(() => false);
    const t = setup({ stopped: () => true, peeked, opensProgram: (_c, url) => url.startsWith('zoom') });
    const page = t.page();
    t.heard.own = OWN;
    t.heard.gesture = Date.now() - CLICKED_MS - 1;
    expect(page.unload()).toBe('stays');
    await t.settle();
    expect([t.asks.length, peeked.mock.calls.length]).toEqual([0, 0]);
    // A link you click there.
    t.heard.gesture = Date.now() - CLICKED_MS + 10;
    page.unload();
    await t.settle();
    expect([t.asks.length, peeked.mock.calls.length]).toEqual([1, 1]);
    // One to another program.
    t.heard.gesture = Date.now();
    t.heard.own = { url: 'zoommtg:x', moves: true };
    page.unload();
    await t.settle();
    expect(t.ran.at(-1)).toBe(LEAVE_AGAIN);
    t.guard.started(page as never, { byPage: true, within: false });
    // And the address bar, and closing it.
    t.guard.moving(page as never, vi.fn(), true);
    page.unload();
    t.guard.free(of(page), vi.fn());
    await t.settle();
    expect(t.asks).toHaveLength(3);
  });

  it('a link to another program leaves no page: let through at once, for its own card to ask', async () => {
    const t = setup({ opensProgram: (_c, url) => url.startsWith('zoom') });
    const page = t.page();
    t.heard.own = { url: 'zoommtg:join', moves: true };
    expect(page.unload()).toBe('stays');
    await t.settle();
    expect(t.asks).toEqual([]);
    expect(t.ran.at(-1)).toBe(LEAVE_AGAIN);
    expect(page.unload()).toBe('goes');
    // That's all it lets through: its next one is asked about.
    t.guard.started(page as never, { byPage: true, within: false });
    t.heard.own = OWN;
    page.unload();
    await t.settle();
    expect(t.asks).toHaveLength(1);
  });

  it('a link that opens in Peek asks nothing: the page isn’t going; a reload isn’t one', async () => {
    const peeked = vi.fn(() => true);
    const t = setup({ peeked });
    const page = t.page();
    t.heard.own = OWN;
    const at = Date.now();
    expect(page.unload()).toBe('stays');
    await t.settle();
    expect(peeked).toHaveBeenCalledExactlyOnceWith(page, OWN.url, at);
    expect(t.asks).toEqual([]);
    t.heard.own = { ...OWN, moves: false };
    page.unload();
    await t.settle();
    expect(peeked).toHaveBeenCalledTimes(1);
    expect(t.asks).toHaveLength(1);
  });

  it('Leave for a page that’s gone, or whose load was called long ago, does nothing', async () => {
    const t = setup();
    const page = t.page();
    const load = vi.fn();
    t.guard.moving(page as never, load, true);
    vi.advanceTimersByTime(MOVING_MS);
    page.unload();
    await t.settle();
    expect(t.asks).toEqual([]);
    t.guard.moving(page as never, load, true);
    page.unload();
    page.destroyed = true;
    t.asks[0]!.answer(true);
    expect(load).not.toHaveBeenCalled();
  });

  it('its next page is there before what it set off was heard: nothing is asked of that one', async () => {
    const t = setup();
    const page = t.page();
    t.heard.own = OWN;
    page.unload();
    page.emit('did-navigate');
    await t.settle();
    expect(t.asks).toEqual([]);
  });

  it('its next page starts afresh: no Stay, no Leave and no load of the last one’s counts there', async () => {
    const t = setup();
    const page = t.page();
    t.heard.own = OWN;
    t.guard.moving(page as never, vi.fn(), true);
    page.unload();
    t.asks[0]!.answer(false);
    t.guard.moving(page as never, vi.fn(), true);
    page.unload();
    t.asks[1]!.answer(true);
    const load = vi.fn();
    t.guard.moving(page as never, load, true);
    page.emit('did-navigate');
    page.use();
    expect(page.unload()).toBe('stays');
    await t.settle();
    expect(t.asks).toHaveLength(3);
    t.asks[2]!.answer(true);
    expect(load).not.toHaveBeenCalled();
  });

  it('Stay is known without asking, for the tab to be kept awake; until it says it’s fine, or goes', async () => {
    const t = setup();
    const page = t.page();
    expect(t.guard.knownUnsaved(page as never)).toBe(false);
    t.guard.free(of(page), vi.fn());
    await t.settle();
    t.asks[0]!.answer(false);
    expect(t.guard.knownUnsaved(page as never)).toBe(true);
    // Recorded for a closing too: it can't go by itself and ask, till you use it.
    t.heard.own = OWN;
    page.unload();
    await t.settle();
    expect(t.asks).toHaveLength(1);
    page.minds = false;
    t.guard.free(of(page), vi.fn());
    await t.settle();
    expect(t.guard.knownUnsaved(page as never)).toBe(false);
  });
});

describe('what the card names (leavingPages)', () => {
  it('an extension that only another of the pages’ profiles has', () => {
    const page = (names: Record<string, string>) => ({ session: { extensions: { getExtension: (id: string) => (names[id] ? { name: names[id] } : null) } } });
    const pages = [page({}), page({ a: 'Notes' }), page({ b: 'Clock' })] as never;
    expect(['a', 'b', 'c'].map((id) => extensionAmong(pages, id))).toEqual(['Notes', 'Clock', null]);
  });

  const name = (id: string) => (id.startsWith('abc') ? 'Notes' : id.startsWith('bcd') ? 'a.example' : null);
  it.each([
    [['https://a.example'], { pages: 1, names: [{ site: 'a.example' }], more: 0 }],
    [['null'], { pages: 1, names: [], more: 0 }],
    [['https://a.example', 'https://a.example', 'https://a.example'], { pages: 3, names: [{ site: 'a.example' }], more: 0 }],
    [['https://a.example', 'http://localhost:3000'], { pages: 2, names: [{ site: 'a.example' }, { site: 'localhost:3000' }], more: 0 }],
    [['https://a.example', 'https://b.example', 'https://c.example', 'https://d.example', 'https://b.example'], { pages: 5, names: [{ site: 'a.example' }, { site: 'b.example' }], more: 2 }],
    [['null', 'https://a.example', 'file://'], { pages: 3, names: [{ site: 'a.example' }], more: 1 }],
    [['null', 'null'], { pages: 2, names: [], more: 0 }],
    [['chrome-extension://abcdefghijklmnopabcdefghijklmnop'], { pages: 1, names: [{ extension: 'Notes' }], more: 0 }],
    // One that's called as a site is isn't that site.
    [['https://a.example', 'chrome-extension://bcdefghijklmnopabcdefghijklmnopa'], { pages: 2, names: [{ site: 'a.example' }, { extension: 'a.example' }], more: 0 }],
  ])('%j', (origins, says) => {
    expect(leavingPages(origins.map((origin) => ({ origin })), name)).toEqual(says);
  });
});
