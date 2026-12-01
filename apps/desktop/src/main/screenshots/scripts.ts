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
}

/**
 * The page's main scroller, when the document itself doesn't scroll (#656): of the elements that scroll vertically
 * (`overflow-y` auto or scroll, content taller than the box), the one with the most of the screen. Its index, or -1.
 * Two side by side: the larger; nested: the one with more of the screen (the outer, as a rule).
 */
export function mainScroller(candidates: readonly ScrollerFacts[]): number {
  let best = -1;
  for (const [i, c] of candidates.entries()) {
    if ((c.overflowY !== 'auto' && c.overflowY !== 'scroll') || c.scrollHeight <= c.clientHeight + 1 || c.area < 1) continue;
    if (best < 0 || c.area > candidates[best]!.area) best = i;
  }
  return best;
}

const KEPT = `Symbol.for('__chordShotKept')`;

/**
 * Full page on a page that scrolls inside a panel (#656): its main scroller drawn whole for the capture. The scroller
 * gets its content's height, and it and every element above it lose their height limit and clipping; each one's
 * `style` attribute and the scroller's scroll are kept (in this world) to put back exactly. True once it's drawn
 * (two frames on), false when there's no scroller to expand.
 */
export const EXPAND_SCRIPT = String.raw`(() => {
  const mainScroller = ${mainScroller.toString()};
  const els = [...document.querySelectorAll('body *')].filter((el) => el.scrollHeight > el.clientHeight + 1);
  const facts = els.map((el) => {
    const r = el.getBoundingClientRect();
    const w = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
    const h = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
    return { area: w * h, overflowY: getComputedStyle(el).overflowY, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
  });
  const i = mainScroller(facts);
  if (i < 0) return false;
  const scroller = els[i];
  const chain = [scroller];
  for (let e = scroller.parentElement; e; e = e.parentElement) chain.push(e);
  globalThis[${KEPT}] = { scroller, top: scroller.scrollTop, left: scroller.scrollLeft, styles: chain.map((e) => [e, e.hasAttribute('style') ? e.getAttribute('style') : null]) };
  const height = scroller.scrollHeight;
  for (const e of chain) {
    e.style.setProperty('max-height', 'none', 'important');
    e.style.setProperty('overflow', 'visible', 'important');
    e.style.setProperty('height', e === scroller ? height + 'px' : 'auto', 'important');
  }
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));
})()`;

/** The page put back as it was before EXPAND_SCRIPT: each `style` attribute as it was (or none), and the scroll. */
export const RESTORE_SCRIPT = String.raw`(() => {
  const kept = globalThis[${KEPT}];
  if (!kept) return false;
  globalThis[${KEPT}] = null;
  for (const [e, style] of kept.styles) {
    // Set first even when there was none: a style changed through element.style is written back to the attribute
    // lazily, so removing it alone leaves style="" behind (measured, #656). Setting it syncs it; then it goes.
    e.setAttribute('style', style ?? '');
    if (style === null) e.removeAttribute('style');
  }
  kept.scroller.scrollTop = kept.top;
  kept.scroller.scrollLeft = kept.left;
  return true;
})()`;
