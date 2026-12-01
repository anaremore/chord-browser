/**
 * #656: Full page on a page that scrolls inside a panel takes its main scroller whole. Which element that is, when the
 * document itself doesn't scroll: of the elements that scroll vertically, the one with the most of the screen. (The
 * document scrolling is told apart in main, by its content size: today's path, the scroller never looked for.)
 */
import { describe, expect, it } from 'vitest';
import { EXPAND_SCRIPT, mainScroller, RESTORE_SCRIPT, type ScrollerFacts } from '../../src/main/screenshots/scripts';

const box = (area: number, overflowY = 'auto', scrollHeight = 3000, clientHeight = 700): ScrollerFacts => ({ area, overflowY, scrollHeight, clientHeight });

describe('the main scroller (#656)', () => {
  // [case, the elements whose content is taller than their box, the one chosen (-1: none)]
  const table: [string, ScrollerFacts[], number][] = [
    ['none: nothing scrolls', [], -1],
    ['one inner scroller', [box(800 * 700)], 0],
    ['`overflow-y: scroll` too', [box(800 * 700, 'scroll')], 0],
    ['two side by side: the larger', [box(300 * 700), box(900 * 700)], 1],
    ['nested: the one with more of the screen (the outer)', [box(1000 * 700), box(400 * 300)], 0],
    ['clipped, not scrolling (`overflow-y: hidden`, `visible`, `clip`): never', [box(1000 * 700, 'hidden'), box(1000 * 700, 'visible'), box(1000 * 700, 'clip')], -1],
    ['as tall as its box (a pixel over is rounding): never', [box(1000 * 700, 'auto', 701, 700)], -1],
    ['off screen: never', [box(0)], -1],
    ['a small scroller beside a clipped large panel: the scroller', [box(1000 * 700, 'hidden'), box(200 * 200)], 1],
  ];
  it.each(table)('%s', (_, candidates, chosen) => {
    expect(mainScroller(candidates)).toBe(chosen);
  });

  it('the page’s scripts carry the choice as written, and put back every style attribute they touched', () => {
    // The choice runs in the page's isolated world as this function's own source.
    expect(EXPAND_SCRIPT).toContain(mainScroller.toString());
    expect(RESTORE_SCRIPT).toContain("removeAttribute('style')");
  });
});
