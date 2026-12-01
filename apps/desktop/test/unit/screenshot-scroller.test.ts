/**
 * #656: Full page on a page that scrolls inside a panel takes its main scroller whole. Which element that is, when the
 * document itself doesn't scroll (told apart in main, by its content size); and what's marked for the user stylesheets
 * that draw it whole, and put back after (#657 r1). The page's own scripts run these functions' source as it is.
 */
import { describe, expect, it } from 'vitest';
import { mainScroller, markName, markScript, markScroller, MIN_SCROLLER_SHARE, RESTORE_SCRIPT, restorePage, stillCss, type ScrollerFacts, type ShotWindow } from '../../src/main/screenshots/scripts';

const SCREEN = 1000 * 700;
const box = (area: number, overflowY = 'auto', scrollHeight = 3000, clientHeight = 700, visible = true): ScrollerFacts => ({ area, overflowY, scrollHeight, clientHeight, visible });

describe('the main scroller (#656)', () => {
  // [case, the elements whose content is taller than their box, the one chosen (-1: none)]
  const table: [string, ScrollerFacts[], number][] = [
    ['none: nothing scrolls', [], -1],
    ['one inner scroller', [box(800 * 700)], 0],
    ['`overflow-y: scroll` too', [box(800 * 700, 'scroll')], 0],
    ['two side by side: the larger', [box(300 * 700), box(700 * 700)], 1],
    ['nested: the one with more of the screen (the outer)', [box(1000 * 700), box(500 * 500)], 0],
    ['clipped, not scrolling (`overflow-y: hidden`, `visible`, `clip`): never', [box(1000 * 700, 'hidden'), box(1000 * 700, 'visible'), box(1000 * 700, 'clip')], -1],
    ['as tall as its box (a pixel over is rounding): never', [box(1000 * 700, 'auto', 701, 700)], -1],
    ['off screen: never', [box(0)], -1],
    ['hidden (a sheet with `visibility: hidden` over the page): never, the panel instead (#657 r1, S4)', [box(1000 * 700, 'auto', 5000, 700, false), box(600 * 700)], 1],
    ['a small box of long text on a page that fits (a textarea): never (#657 r1, S2)', [box(300 * 100)], -1],
    ['just under the share of the screen: never; at it: chosen', [box(SCREEN * MIN_SCROLLER_SHARE - 1), box(SCREEN * MIN_SCROLLER_SHARE)], 1],
  ];
  it.each(table)('%s', (_, candidates, chosen) => {
    expect(mainScroller(candidates, SCREEN, MIN_SCROLLER_SHARE)).toBe(chosen);
  });
});

/** What the restore did to the page, in order: each element laid out, each mark taken off. */
const done: string[] = [];

/** A page element as markScroller and restorePage touch it. */
class El {
  readonly attrs = new Map<string, string>();
  scrollTop = 0;
  scrollLeft = 0;
  constructor(
    readonly name: string,
    readonly parentElement: El | null,
    readonly box: { width: number; height: number; scrollHeight: number; overflowY: string },
  ) {}
  get scrollHeight() {
    return this.box.scrollHeight;
  }
  get clientHeight() {
    return this.box.height;
  }
  getBoundingClientRect() {
    done.push(`layout ${this.name}`);
    return { left: 0, top: 0, right: this.box.width, bottom: this.box.height };
  }
  checkVisibility() {
    return true;
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, value);
  }
  removeAttribute(name: string) {
    done.push(`unmark ${this.name}`);
    this.attrs.delete(name);
  }
}

/** A window over these elements; its querySelectorAll honours `body` and `body *` as the page's would (#657 r2, N-3). */
function windowOf(all: El[]): ShotWindow {
  const [body, ...below] = all;
  const query = (selectors: string) => [...new Set(selectors.split(',').flatMap((part) => (part.trim() === 'body' ? [body!] : part.trim() === 'body *' ? below : [])))];
  return { document: { querySelectorAll: query }, innerWidth: 1000, innerHeight: 700, getComputedStyle: (el: El) => ({ overflowY: el.box.overflowY }) } as unknown as ShotWindow;
}

/** body > row > (nav, main): a side nav and a panel, each scrolling; nav at 300, the panel at 500. */
function page() {
  const body = new El('body', null, { width: 1000, height: 700, scrollHeight: 700, overflowY: 'hidden' });
  const row = new El('row', body, { width: 1000, height: 640, scrollHeight: 640, overflowY: 'visible' });
  const nav = new El('nav', row, { width: 240, height: 640, scrollHeight: 1600, overflowY: 'auto' });
  const main = new El('main', row, { width: 760, height: 640, scrollHeight: 2400, overflowY: 'auto' });
  nav.scrollTop = 300;
  main.scrollTop = 500;
  return { win: windowOf([body, row, nav, main]), body, row, nav, main };
}
const choose = (facts: ScrollerFacts[], area: number) => mainScroller(facts, area, MIN_SCROLLER_SHARE);
const MARK = 'data-vabc123';

describe('marking the page for the capture, and putting it back (#657 r1, r2)', () => {
  it('marks the scroller, each element above it and each element scrolled now, under this capture’s own name; its whole height, at most the cap', () => {
    const { win, body, row, nav, main } = page();
    expect(markScroller(win, MARK, 16_384, choose)).toEqual({ height: 2400 });
    expect([body, row, nav, main].map((e) => e.attrs.get(MARK))).toEqual(['a', 'a', 'k', 's']);
    // Nothing else of the page: no style written, and no other attribute.
    expect([body, row, nav, main].every((e) => e.attrs.size === 1)).toBe(true);
    expect(markScroller(page().win, MARK, 1000, choose)).toEqual({ height: 1000 });
  });

  it('the body itself the scroller (`html, body` 100%, the body scrolling): marked, and drawn whole (#657 r1, S1)', () => {
    const body = new El('body', null, { width: 1000, height: 700, scrollHeight: 2460, overflowY: 'auto' });
    const header = new El('header', body, { width: 1000, height: 60, scrollHeight: 60, overflowY: 'visible' });
    body.scrollTop = 500;
    expect(markScroller(windowOf([body, header]), MARK, 16_384, choose)).toEqual({ height: 2460 });
    expect(body.attrs.get(MARK)).toBe('s');
  });

  it('every scroll back where it was, though the capture moved it (a nav its row stretched ends at 0); each element laid out before its mark goes; once', () => {
    const { win, body, row, nav, main } = page();
    markScroller(win, MARK, 16_384, choose);
    // As the browser leaves them while the scroller is drawn whole: the panel doesn't scroll, the nav is stretched.
    nav.scrollTop = 0;
    main.scrollTop = 0;
    done.length = 0;
    expect(restorePage(win)).toBe(true);
    expect([nav.scrollTop, main.scrollTop]).toEqual([300, 500]);
    expect([body, row, nav, main].map((e) => e.attrs.size)).toEqual([0, 0, 0, 0]);
    // Laid out with transitions still off, then unmarked (#657 r2, S-2).
    const firstUnmark = done.findIndex((d) => d.startsWith('unmark'));
    expect(done.slice(0, firstUnmark).sort()).toEqual(['layout body', 'layout main', 'layout nav', 'layout row']);
    expect(restorePage(win)).toBe(false);
  });

  it('the scripts the page runs, as text, with nothing of this module around them: the same marks and restore (#657 r2)', () => {
    const { win, body, row, nav, main } = page();
    // As the page runs them: a function's own source, called with `window`; nothing else in scope.
    const inPage = (code: string) => new Function('window', `return ${code}`)(win) as unknown;
    expect(inPage(markScript(MARK, 16_384))).toEqual({ height: 2400 });
    expect([body, row, nav, main].map((e) => e.attrs.get(MARK))).toEqual(['a', 'a', 'k', 's']);
    nav.scrollTop = 0;
    main.scrollTop = 0;
    expect(inPage(RESTORE_SCRIPT)).toBe(true);
    expect([nav.scrollTop, main.scrollTop]).toEqual([300, 500]);
    expect([body, row, nav, main].map((e) => e.attrs.size)).toEqual([0, 0, 0, 0]);
  });

  it('no scroller: nothing marked, and the restore has nothing to do', () => {
    const { win, body, row, nav, main } = page();
    expect(markScroller(win, MARK, 16_384, () => -1)).toBeNull();
    expect([body, row, nav, main].map((e) => e.attrs.size)).toEqual([0, 0, 0, 0]);
    expect(restorePage(win)).toBe(false);
  });

  it('a capture’s mark is a name of its own, saying nothing of Chord; the still sheet stops transitions only, never animations (#657 r2, N-1, N-2, B-1)', () => {
    expect(markName('9f3A-b2')).toBe('data-v9f3ab2');
    expect(markName('9f3a')).not.toMatch(/chord|shot/i);
    expect(stillCss(MARK)).toBe(`[${MARK}] { transition: none !important }`);
  });
});
