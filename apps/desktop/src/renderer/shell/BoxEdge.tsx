/**
 * The line between the chat and the message box (#719; DESIGN.md §7.8): drag it to make the box taller, by a share of the panel's height, so
 * a taller window gives a taller box. Double-click, or Enter, puts it back to growing with its text.
 */
import { useCallback, useEffect, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import styles from './Assistant.module.css';

/** The most of the panel it can be. The chat keeps the rest, less what's above the box. */
const MOST = 0.6;
/** Arrow keys move it this far; with Shift, further (as split view's dividers). */
const KEY_STEP = 16;
const KEY_STEP_LARGE = 64;

/** This window's, until it closes: its shell is here as long as it is, and the panel isn't. Null: as tall as its text. */
let remembered: number | null = null;

export function useBoxShare(): [number | null, (share: number | null) => void] {
  const [share, setShare] = useState(remembered);
  return [share, (next) => setShare((remembered = next))];
}

const panelOf = (el: HTMLElement) => el.closest('aside')!.clientHeight;
/** One line, with the box's own padding. */
function line(el: HTMLElement): number {
  const { lineHeight, paddingBlockStart, paddingBlockEnd } = getComputedStyle(el);
  return [lineHeight, paddingBlockStart, paddingBlockEnd].reduce((sum, value) => sum + Number.parseFloat(value), 0);
}
/** As tall as it can be now: the chat above keeps its least (Assistant.module.css). */
function most(el: HTMLElement): number {
  const chat = el.closest(`.${styles.composer}`)!.previousElementSibling as HTMLElement;
  return Math.min(MOST * panelOf(el), el.offsetHeight + chat.offsetHeight - Number.parseFloat(getComputedStyle(chat).minBlockSize));
}

export function BoxEdge({ box, share, onShare }: { box: RefObject<HTMLTextAreaElement | null>; share: number | null; onShare(share: number | null): void }) {
  /** How tall the box is and may be, in percent of the panel: what a screen reader hears. */
  const [now, setNow] = useState({ percent: 0, least: 0, most: MOST * 100 });
  const measure = useCallback(() => {
    const el = box.current!;
    const panel = panelOf(el);
    const percent = (height: number) => Math.round((height / panel) * 100);
    if (panel > 0) setNow({ percent: percent(el.offsetHeight), least: percent(line(el)), most: percent(most(el)) });
  }, [box]);
  useEffect(() => {
    const resized = new ResizeObserver(measure);
    resized.observe(box.current!);
    resized.observe(box.current!.closest('aside')!);
    return () => resized.disconnect();
  }, [box, measure]);
  const to = (height: number) => {
    const el = box.current!;
    const panel = panelOf(el);
    const limit = most(el);
    // No room for more: what it was made in a taller window stays, and it's that tall again there.
    if (remembered !== null && height >= limit && remembered * panel >= limit) return;
    onShare(Math.min(limit, Math.max(line(el), height)) / panel);
  };
  /** Left at one line, it grows by itself: a long text in one line, for no reason you can see, is what the line is there against. */
  const settle = () => {
    const el = box.current!;
    if (el.offsetHeight <= Math.ceil(line(el))) onShare(null);
  };
  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label="Message box height"
      aria-valuemin={now.least}
      aria-valuemax={now.most}
      aria-valuenow={now.percent}
      aria-valuetext={share === null ? 'As tall as its text' : `${now.percent}% of the panel`}
      title={share === null ? undefined : 'Double-click to let it grow by itself again'}
      tabIndex={0}
      className={styles.boxEdge}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        // The box keeps the keyboard.
        e.preventDefault();
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        const from = e.clientY;
        const height = box.current!.offsetHeight;
        const move = (ev: PointerEvent) => {
          // A click, or the first of two, isn't a drag.
          if (!('active' in el.dataset) && Math.abs(ev.clientY - from) < 3) return;
          el.dataset['active'] = '';
          to(height + from - ev.clientY);
        };
        const end = () => {
          el.removeEventListener('pointermove', move);
          el.removeEventListener('pointerup', end);
          el.removeEventListener('pointercancel', end);
          el.removeEventListener('lostpointercapture', end);
          if ('active' in el.dataset) settle();
          delete el.dataset['active'];
        };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', end);
        el.addEventListener('pointercancel', end);
        el.addEventListener('lostpointercapture', end);
      }}
      // The chat may have more room since: a note above it closed.
      onFocus={measure}
      onDoubleClick={() => onShare(null)}
      onKeyDown={(e) => {
        if (e.ctrlKey || e.altKey || e.metaKey) return;
        if (e.key === 'Enter') onShare(null);
        else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          flushSync(() => to(box.current!.offsetHeight + (e.shiftKey ? KEY_STEP_LARGE : KEY_STEP) * (e.key === 'ArrowUp' ? 1 : -1)));
          settle();
        } else return;
        e.preventDefault();
      }}
    />
  );
}
