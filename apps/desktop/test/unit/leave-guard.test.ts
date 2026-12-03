/**
 * main/leave-guard.ts' rules, one by one (#144): which pages are asked, what *Stay* and *Leave* do, and what's let through.
 * Any order of things is leave-guard.sim.test.ts'; the real thing is leave-page.spec.ts. And every place in main that
 * closes a tab by itself is listed here, with why it needn't ask.
 */
import { EventEmitter } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LEAVE_AGAIN, LEAVE_WATCH } from '../../src/main/leave-again';
import { ASKED_MS, CLICKED_MS, LeaveGuard, PASS_MS, type LeaveGuardDeps } from '../../src/main/leave-guard';
import { leavingPages } from '../../src/main/page-dialogs';
import { code } from './source-code';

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
  navigationHistory = { canGoBack: () => true };
  isDestroyed = () => this.destroyed;
  isCrashed = () => this.crashed;
  isWaitingForResponse = () => this.waiting;
  use(type = 'mouseDown', name = 'input-event') {
    this.emit(name, {}, { type });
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
    setTimeout(() => {
      if (this.minds) this.unload();
      let stopped = false;
      this.emit('-before-unload-fired', { preventDefault: () => (stopped = true) }, !this.minds);
      expect(stopped, 'the page is asked, never closed').toBe(true);
    }, 1);
  }
}

function setup(over: Partial<LeaveGuardDeps> = {}) {
  const asks: { pages: Page[]; byPage: boolean; answer(leave: boolean): void }[] = [];
  const ran: string[] = [];
  const heard = { own: false, gesture: 0 };
  const back = vi.fn();
  const stayed = vi.fn();
  const guard = new LeaveGuard({
    quiet: () => false,
    asking: () => false,
    hidden: () => false,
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
    ask: (pages, byPage, answer) => void asks.push({ pages: pages as unknown as Page[], byPage, answer }),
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

describe('a page that’s closing (free)', () => {
  it('untouched: it goes, never asked', () => {
    const t = setup();
    const page = t.page(false);
    page.use('mouseMove');
    expect(t.guard.free(of(page), vi.fn())).toBe(true);
    expect(page.probes).toBe(0);
  });

  it.each([
    ['a click', 'mouseDown', 'input-event'],
    ['a click in another site’s frame', 'mouseUp', 'before-mouse-event'],
    ['a key in one', 'keyDown', 'before-input-event'],
    ['a touch', 'touchStart', 'input-event'],
  ])('%s is use: it’s asked', (_what, type, name) => {
    const t = setup();
    const page = t.page(false);
    page.use(type, name);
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

  it('that hangs, crashed, waits for you, or is on its way elsewhere: it goes, asked nothing', async () => {
    const asking = new Set<unknown>();
    const t = setup({ asking: (contents) => asking.has(contents) });
    const [hangs, crashed, waits, going] = [t.page(), t.page(), t.page(), t.page()];
    hangs.hangs = crashed.crashed = going.waiting = true;
    asking.add(waits);
    const again = vi.fn();
    t.guard.free(of(hangs, crashed, waits, going), again);
    await vi.advanceTimersByTimeAsync(ASKED_MS);
    expect(again).toHaveBeenCalledTimes(1);
    expect([hangs, crashed, waits, going].map((p) => p.probes)).toEqual([0, 0, 0, 0]);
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
    t.guard.started(page as never);
    t.heard.own = true;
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
    t.heard.own = true;
    expect(page.unload()).toBe('stays');
    await t.settle();
    expect(t.asks[0]).toMatchObject({ pages: [page], byPage: true });
    t.asks[0]!.answer(true);
    expect(t.ran.at(-1)).toBe(LEAVE_AGAIN);
    expect(page.unload()).toBe('goes');
  });

  it.each([
    ['a click just before, no frames', CLICKED_MS, 0, true],
    ['no click', CLICKED_MS + 1, 0, false],
    ['a frame, which may be what goes', 10, 1, false],
  ])('nothing heard, %s: its own Back, or kept as it was', async (_what, ago, frames, asked) => {
    const t = setup();
    const page = t.page();
    t.heard.gesture = Date.now() - ago;
    page.frames.length = frames;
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
    t.heard.own = true;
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
    page.use('rawKeyDown');
    expect(t.guard.used()).toEqual([page]);
    expect(t.ran).toEqual([LEAVE_WATCH, LEAVE_WATCH]);
  });
});

describe('a tab Chord would put to sleep or archive (keepsAwake)', () => {
  it('stays with unsaved changes, asked once, till you use it again; one that’s fine doesn’t', async () => {
    const t = setup();
    const page = t.page();
    const ask = async () => {
      const answer = t.guard.keepsAwake(page as never);
      await t.settle();
      return answer;
    };
    expect([await ask(), await ask()]).toEqual([true, true]);
    expect(page.probes).toBe(1);
    page.use();
    page.minds = false;
    expect(await ask()).toBe(false);
    expect(page.probes).toBe(2);
    expect(await t.guard.keepsAwake(t.page(false) as never)).toBe(false);
    expect(t.asks).toEqual([]);
  });
});

describe('what the card names (leavingPages)', () => {
  const name = (id: string) => (id.startsWith('abc') ? 'Notes' : null);
  it.each([
    [['https://a.example'], { pages: 1, names: ['a.example'], more: 0 }],
    [['null'], { pages: 1, names: [], more: 0 }],
    [['https://a.example', 'https://a.example', 'https://a.example'], { pages: 3, names: ['a.example'], more: 0 }],
    [['https://a.example', 'http://localhost:3000'], { pages: 2, names: ['a.example', 'localhost:3000'], more: 0 }],
    [['https://a.example', 'https://b.example', 'https://c.example', 'https://d.example', 'https://b.example'], { pages: 5, names: ['a.example', 'b.example'], more: 2 }],
    [['null', 'https://a.example', 'file://'], { pages: 3, names: ['a.example'], more: 1 }],
    [['null', 'null'], { pages: 2, names: [], more: 0 }],
    [['chrome-extension://abcdefghijklmnopabcdefghijklmnop'], { pages: 1, names: ['Notes'], more: 0 }],
  ])('%j', (origins, says) => {
    expect(leavingPages(origins.map((origin) => ({ origin })), name)).toEqual(says);
  });
});

describe('every tab main closes or puts to sleep by itself is listed, with why it needn’t ask (Browser.yours does)', () => {
  const CLOSES = /dispatch\(\s*\{\s*t: '(tab\.close|tab\.archive|tab\.sleep|window\.close|chord\.delete|chord\.profile|chord\.proxy|folder\.delete|node\.moveToChord)'/g;
  const LISTED: Record<string, [string, string][]> = {
    'browser.ts': [
      ['tab.close', 'Safe Browsing’s Back to safety, with nothing to go back to: a flagged page is never kept'],
      ['window.close', 'a window that was remembered but isn’t open: it has no page'],
      ['window.close', 'a private window that closed: asked as it closed (mayCloseWindow)'],
      ['window.close', 'a window that closed: its tabs stay'],
      ['tab.sleep', 'a page Chord can’t let go on (remakeStuck): it answers nothing any more'],
      ['tab.close', 'an agent’s tab, from its menu: it always leaves without asking (S18)'],
      ['folder.delete', 'asked just before (mayDo)'],
      ['node.moveToChord', 'asked just before (mayDo)'],
      ['chord.delete', 'asked just before (mayDo)'],
      ['tab.sleep', 'a session whose proxy failed: no page may stay in it'],
    ],
    'idle.ts': [
      ['tab.archive', 'only tabs that said they have nothing unsaved (notInUse)'],
      ['tab.sleep', 'only tabs that said they have nothing unsaved (notInUse)'],
    ],
    'index.ts': [
      ['chord.delete', 'a test hook (CHORD_E2E)'],
      ['chord.delete', 'the perf run’s'],
    ],
    'tabs.ts': [['tab.close', 'a page that closed itself: it’s gone already']],
  };
  it('as listed', () => {
    const main = resolve(import.meta.dirname, '../../src/main');
    const found: Record<string, string[]> = {};
    for (const file of readdirSync(main).filter((name) => name.endsWith('.ts'))) {
      const seen = [...code(readFileSync(join(main, file), 'utf8')).matchAll(CLOSES)].map((m) => m[1]!);
      if (seen.length > 0) found[file] = seen;
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(LISTED).map(([file, rows]) => [file, rows.map(([what]) => what)])));
  });
});
