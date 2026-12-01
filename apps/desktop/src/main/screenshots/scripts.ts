/**
 * What screenshots run in a page (DESIGN.md §7.12): finding the element
 * under the pointer, and walking to its parent or child, from Chord's own
 * isolated world, so the page never sees the pointer or the picker. The
 * picked element is kept in that world (`Symbol.for('__chordShot')`) between calls; its
 * rect is in the page's CSS pixels, from the top-left of its viewport, plus
 * the scroll, so a capture can reach past the screen.
 */

/** Chord's isolated world for screenshots (the assistant reads in 4400, reader view in 4410). */
export const SHOT_WORLD = 4420;

const DESCRIBE = String.raw`
  const describe = (el) => {
    if (!el || !el.isConnected) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return null;
    const id = el.id ? '#' + el.id : '';
    const cls = !id && typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/)[0] : '';
    return {
      rect: { x: r.x, y: r.y, width: r.width, height: r.height },
      scroll: { x: scrollX, y: scrollY },
      viewport: { width: innerWidth, height: innerHeight },
      label: (el.localName + id + cls).slice(0, 60),
    };
  };
  // The page itself isn't an element to pick: that's Visible or Full page.
  const pickable = (el) => el && el !== document.documentElement && el !== document.body;
`;

/** The element at a point in the page's CSS pixels, into open shadow roots; null over the page itself. */
export function hitScript(x: number, y: number): string {
  return String.raw`(() => {${DESCRIBE}
  let el = document.elementFromPoint(${Number(x)}, ${Number(y)});
  for (let i = 0; el && el.shadowRoot && i < 16; i++) {
    const inner = el.shadowRoot.elementFromPoint(${Number(x)}, ${Number(y)});
    if (!inner || inner === el) break;
    el = inner;
  }
  globalThis[Symbol.for('__chordShot')] = pickable(el) ? el : null;
  return describe(globalThis[Symbol.for('__chordShot')]);
})()`;
}

/** The picked element's parent (up to, not including, the page itself) or its first visible child. */
export function stepScript(to: 'parent' | 'child'): string {
  return String.raw`(() => {${DESCRIBE}
  const now = globalThis[Symbol.for('__chordShot')];
  if (!now || !now.isConnected) return null;
  let next = null;
  if (${JSON.stringify(to)} === 'parent') {
    const up = now.parentElement || (now.getRootNode() instanceof ShadowRoot ? now.getRootNode().host : null);
    next = pickable(up) ? up : null;
  } else {
    for (const child of now.children) if (describe(child)) { next = child; break; }
  }
  if (next) globalThis[Symbol.for('__chordShot')] = next;
  return describe(globalThis[Symbol.for('__chordShot')]);
})()`;
}

/** The picked element as it is now (it may have moved since it was picked). */
export const PICKED_SCRIPT = String.raw`(() => {${DESCRIBE}
  return describe(globalThis[Symbol.for('__chordShot')]);
})()`;

/** Forget the pick (the screenshot is done or cancelled). */
export const FORGET_SCRIPT = `globalThis[Symbol.for('__chordShot')] = null;`;

/** An element whose content is taller than its box, as the scroller choice sees it (#656). */
export interface ScrollerFacts {
  /** Its area on screen (cut to the viewport), in CSS pixels². */
  area: number;
  /** Its computed `overflow-y`. */
  overflowY: string;
  /** Its content's height and its box's (`scrollHeight`, `clientHeight`). */
  scrollHeight: number;
  clientHeight: number;
  /** Whether it shows (`checkVisibility` with `visibility` and opacity): a hidden sheet never wins (#657 r1, S4). */
  visible: boolean;
}

/** The least share of the screen a scroller covers to be the page's (#657 r1, S2): a small box of long text never is. */
export const MIN_SCROLLER_SHARE = 0.3;

/**
 * The page's main scroller, when the document itself doesn't scroll (#656): of the visible elements that scroll
 * vertically (`overflow-y` auto or scroll, content taller than the box) and cover at least MIN_SCROLLER_SHARE of the
 * screen, the one with the most of it. Its index, or -1. Two side by side: the larger; nested: the outer, as a rule.
 */
export function mainScroller(candidates: readonly ScrollerFacts[], screenArea: number, minShare: number): number {
  let best = -1;
  for (const [i, c] of candidates.entries()) {
    if (!c.visible || (c.overflowY !== 'auto' && c.overflowY !== 'scroll') || c.scrollHeight <= c.clientHeight + 1) continue;
    if (c.area < screenArea * minShare) continue;
    if (best < 0 || c.area > candidates[best]!.area) best = i;
  }
  return best;
}


/** A page element as markScroller and restorePage touch it (main has no DOM types; units run them on fakes, #657 r1). */
export interface ShotElement {
  scrollTop: number;
  scrollLeft: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly parentElement: ShotElement | null;
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number };
  checkVisibility?(options: { visibilityProperty: boolean; opacityProperty: boolean }): boolean;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

/** The page's window, as far as markScroller and restorePage go. */
export interface ShotWindow {
  readonly document: { querySelectorAll(selectors: string): Iterable<ShotElement> };
  readonly innerWidth: number;
  readonly innerHeight: number;
  getComputedStyle(el: ShotElement): { overflowY: string };
}

/**
 * Full page on a page that scrolls inside a panel (#656): find its main scroller and mark it, its ancestors, and every
 * element scrolled now, with the attribute `attr` = `s`, `a` or `k`: a name of this capture's own (`data-` and a random
 * word, #657 r2 N-1/N-2: never one of the page's, and saying nothing of Chord). Nothing else of the page is touched: the
 * user stylesheet main inserts for those marks draws the scroller whole (#657 r1, B1: a `style` attribute write is
 * refused by a strict `style-src`, and its restore with it). Each scrolled element's offsets are kept to put back
 * (B2: a side nav stretched by its row loses its own). The scroller's height to draw, at most `cap`; null: none.
 */
export function markScroller(win: ShotWindow, attr: string, cap: number, choose: (facts: ScrollerFacts[], screenArea: number) => number): { height: number } | null {
  const doc = win.document;
  const all = [...doc.querySelectorAll('body, body *')];
  const els = all.filter((el) => el.scrollHeight > el.clientHeight + 1);
  const facts = els.map((el) => {
    const r = el.getBoundingClientRect();
    const w = Math.max(0, Math.min(r.right, win.innerWidth) - Math.max(r.left, 0));
    const h = Math.max(0, Math.min(r.bottom, win.innerHeight) - Math.max(r.top, 0));
    const visible = typeof el.checkVisibility === 'function' ? el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) : true;
    return { area: w * h, overflowY: win.getComputedStyle(el).overflowY, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, visible };
  });
  const best = choose(facts, win.innerWidth * win.innerHeight);
  if (best < 0) return null;
  const scroller = els[best]!;
  const marks = new Map<ShotElement, string>();
  for (const el of all) if (el.scrollTop || el.scrollLeft) marks.set(el, 'k');
  for (let e = scroller.parentElement; e; e = e.parentElement) marks.set(e, 'a');
  marks.set(scroller, 's');
  const scrolled = all.filter((el) => el.scrollTop || el.scrollLeft).map((el) => [el, el.scrollTop, el.scrollLeft] as const);
  for (const [el, kind] of marks) el.setAttribute(attr, kind);
  // Spelled out, not a constant: this runs in the page as its own source, with nothing of this module around it. A
  // Symbol.for key in Chord's world, never a plain name (#499).
  (win as unknown as Record<symbol, unknown>)[Symbol.for('__chordShotKept')] = { attr, marked: [...marks.keys()], scrolled };
  return { height: Math.min(scroller.scrollHeight, cap) };
}

/**
 * After the capture, with the expanding stylesheet gone: every kept scroll offset back; each marked element laid out
 * as it is now, while transitions are still off (#657 r2, S-2: else, with nothing scrolled to force it, the scroller
 * animates shut once they're back on); then the marks off.
 */
export function restorePage(win: ShotWindow): boolean {
  const store = win as unknown as Record<symbol, { attr: string; marked: ShotElement[]; scrolled: (readonly [ShotElement, number, number])[] } | null>;
  const key = Symbol.for('__chordShotKept');
  const kept = store[key];
  if (!kept) return false;
  store[key] = null;
  for (const [el, top, left] of kept.scrolled) {
    el.scrollTop = top;
    el.scrollLeft = left;
  }
  for (const el of kept.marked) el.getBoundingClientRect();
  for (const el of kept.marked) el.removeAttribute(kept.attr);
  return true;
}

/** The marking, run in the page's isolated world. */
export const markScript = (attr: string, cap: number): string =>
  `(${markScroller.toString()})(window, ${JSON.stringify(attr)}, ${Number(cap)}, (facts, area) => (${mainScroller.toString()})(facts, area, ${MIN_SCROLLER_SHARE}))`;

/** The restore, run in the page's isolated world. */
export const RESTORE_SCRIPT = `(${restorePage.toString()})(window)`;

/** Two frames on, so a stylesheet just inserted is drawn. */
export const FRAMES_SCRIPT = 'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))';

/** The user stylesheet that draws the marked scroller whole: user `!important` beats the page's, inline included. */
export const expandCss = (attr: string, height: number): string =>
  // `clip`, not `visible`: as tall as its content, it's the same; capped (a list that draws a row for every pixel of its
  // box), what's past the cap stays out of the page's size, so the picture isn't scaled down to a sliver (#657 r2, S3).
  `[${attr}="s"] { height: ${Math.ceil(height)}px !important; max-height: none !important; min-height: 0 !important; overflow: clip !important }\n` +
  `[${attr}="a"] { height: auto !important; max-height: none !important; overflow: visible !important }`;

/**
 * Transitions off on everything marked, for the capture and its undoing (#657 r1, S5: a height that animates loses its
 * scroll). Not animations (#657 r2, B-1): turning one off sends a `forwards` fade back to its start, a blank page, and
 * replays a slide-in when it's back.
 */
export const stillCss = (attr: string): string => `[${attr}] { transition: none !important }`;

/** A name for a capture's marks: `data-` and a random word (letters first), the page's own never touched. */
export const markName = (random: string): string => `data-v${random.replace(/[^a-z0-9]/gi, '').toLowerCase()}`;
