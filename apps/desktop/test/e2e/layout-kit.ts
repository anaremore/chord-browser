/**
 * What a page of Chord's own UI looks like when it doesn't fit (#737), measured in the page: text squeezed into a
 * narrow column, text or a control cut off or spilling out of its box, and anything that needs scrolling sideways.
 * Scrolling down is fine.
 */
import type { Page } from '@playwright/test';

export interface LayoutFinding {
  kind: 'squeezed' | 'cut' | 'sideways';
  /** The element, as a short readable name. */
  what: string;
  detail: string;
}

/** Text that wraps needs room for about this many letters. */
const LETTERS = 12;

/** `within`: a selector for the part of the page to measure (all of it when not given). */
export const layoutFindings = (page: Page, within?: string): Promise<LayoutFinding[]> =>
  page.evaluate(({ letters, within }) => {
    const root = within ? document.querySelector(within)! : document.body;
    const findings: LayoutFinding[] = [];
    const canvas = document.createElement('canvas').getContext('2d')!;
    /** The width of about `letters` letters in an element's font. */
    const roomFor = (el: Element) => {
      const s = getComputedStyle(el);
      canvas.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
      return canvas.measureText('abcdefghijklmnopqrstuvwxyz').width * (letters / 26);
    };
    const name = (el: Element) => {
      const text = (el.getAttribute('aria-label') ?? el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 48);
      const role = el.getAttribute('role');
      return `${el.tagName.toLowerCase()}${role ? `[${role}]` : ''} “${text}”`;
    };
    const shown = (el: Element) => el.checkVisibility({ visibilityProperty: true });
    const px = (n: number) => `${Math.round(n)}px`;

    /** How far `rect` (of `from` or inside it) reaches past what can show it: a clipping ancestor, or the window. */
    const cutBy = (rect: DOMRect, from: Element | null): string | null => {
      let { left, right, top, bottom } = rect;
      for (let a = from; a && a !== document.documentElement && a !== document.body; a = a.parentElement) {
        const s = getComputedStyle(a);
        const box = a.getBoundingClientRect();
        if (s.overflowX !== 'visible' && (left < box.left - 1 || right > box.right + 1)) {
          // An ellipsis says there's more: that's meant (how narrow it got is measured as squeezed).
          if (s.textOverflow !== 'ellipsis') return `${px(Math.max(box.left - left, right - box.right))} past the side of ${name(a)}`;
          left = Math.max(left, box.left);
          right = Math.min(right, box.right);
        }
        if (s.overflowY === 'auto' || s.overflowY === 'scroll') {
          // Reached by scrolling down; from here on it's the scroller that has to be in sight.
          top = box.top;
          bottom = Math.min(box.bottom, box.top + 1);
        } else if (s.overflowY !== 'visible' && (top < box.top - 1 || bottom > box.bottom + 1)) {
          return `${px(Math.max(box.top - top, bottom - box.bottom))} past the top or bottom of ${name(a)}`;
        }
      }
      const over = Math.max(-left, right - innerWidth, -top, bottom - innerHeight);
      return over > 1 ? `${px(over)} outside the window` : null;
    };
    const add = (kind: LayoutFinding['kind'], el: Element, detail: string) => {
      const what = name(el);
      if (!findings.some((f) => f.kind === kind && f.what === what)) findings.push({ kind, what, detail });
    };

    // Text.
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
      const parent = node.parentElement;
      if (!text || !parent || !shown(parent) || parent.closest('svg, option, select, [aria-hidden="true"] [aria-hidden="true"]')) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rects = [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1);
      if (rects.length === 0) continue;
      let block: Element = parent;
      while (block.parentElement && getComputedStyle(block).display === 'inline') block = block.parentElement;
      // Hidden from sight on purpose, for screen readers.
      if (block.getBoundingClientRect().width <= 1) continue;
      const s = getComputedStyle(block);
      const width = block.clientWidth - parseFloat(s.paddingInlineStart) - parseFloat(s.paddingInlineEnd);
      const lines = new Set(rects.map((r) => Math.round(r.top))).size;
      const room = roomFor(parent);
      if (lines > 1 && width < room - 1) add('squeezed', parent, `${lines} lines in ${px(width)}, under ${px(room)}`);
      if (s.textOverflow === 'ellipsis' && block.scrollWidth > block.clientWidth && width < room - 1) add('squeezed', parent, `cut to ${px(width)}, under ${px(room)}`);
      const button = parent.closest('button, a, [role="radio"], [role="tab"]');
      for (const rect of rects) {
        if (button) {
          const box = button.getBoundingClientRect();
          const spill = Math.max(box.left - rect.left, rect.right - box.right, box.top - rect.top, rect.bottom - box.bottom);
          if (spill > 2 && getComputedStyle(block).textOverflow !== 'ellipsis') add('cut', button, `its text spills ${px(spill)} out of it`);
        }
        const cut = cutBy(rect, parent);
        if (cut) add('cut', parent, `text ${cut}`);
      }
    }

    // Controls.
    for (const el of root.querySelectorAll('button, a[href], input, select, textarea, canvas, img')) {
      const rect = el.getBoundingClientRect();
      if (!shown(el) || rect.width <= 1 || rect.height <= 1) continue;
      const cut = cutBy(rect, el.parentElement);
      if (cut) add('cut', el, cut);
      const field = el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && ['text', 'search', 'password', 'url', 'email'].includes(el.type));
      // A field that takes the room it's given has to be given some; one with a size of its own (a port) is that size.
      if (field && getComputedStyle(el).flexGrow !== '0' && rect.width < roomFor(el) - 1) add('squeezed', el, `a field ${px(rect.width)} wide`);
    }

    // Sideways scrolling, or more width than shows.
    for (const el of [within ? root : document.documentElement, ...root.querySelectorAll('*')]) {
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || el.closest('svg, [aria-hidden="true"]')) continue;
      const s = getComputedStyle(el);
      if (el !== document.documentElement && (s.overflowX === 'visible' || s.textOverflow === 'ellipsis' || !shown(el))) continue;
      const over = el.scrollWidth - el.clientWidth;
      if (el.clientWidth > 1 && over > 1) add('sideways', el, `${px(over)} more than its ${px(el.clientWidth)}`);
    }
    return findings;
  }, { letters: LETTERS, within });
