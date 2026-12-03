/**
 * One rule for a press that changes what's under your hand (S21 slice 4, the reviews of #822): when it makes another control appear, or moves
 * the keyboard, the same press and its next half second do nothing in the place it's in. So Enter twice, a key held down or a double click
 * is one press, and what comes in a button's place, or the message box's Enter, is never what the second one hits.
 *
 * A place is the nearest element with `data-still`: the assistant's panel, one row in Settings. Call `still` as such a press is taken, and
 * again as what it changed is there. What you type goes on all the while, and Shift+Enter's new line.
 *
 * - **A key counts again** once it was let go and that time is over, never by going on.
 * - **A click** that began in that time is none, and neither is the second of a double click however slow.
 */
import { durations } from '@chord/tokens';

interface Place {
  until: number;
  /** Keys pressed since, so holding them on is theirs. */
  fresh: Set<string>;
  /** The pointer went down in that time, or went on from the press that started it. */
  stale: boolean;
}
const places = new WeakMap<HTMLElement, Place>();
const KEYS = new Set(['Enter', 'NumpadEnter', 'Space']);
const typesIn = (target: EventTarget | null): boolean => target instanceof HTMLElement && target.matches('textarea, input:not([type="checkbox"], [type="radio"], [type="button"]), [contenteditable="true"]');

function watch(root: HTMLElement): Place {
  const place: Place = { until: 0, fresh: new Set(), stale: false };
  const quiet = () => performance.now() < place.until;
  const drop = (e: Event) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  root.addEventListener(
    'keydown',
    (e) => {
      if (!KEYS.has(e.code) || e.isComposing || (typesIn(e.target) && (e.code === 'Space' || e.shiftKey))) return;
      if (quiet() || (e.repeat && !place.fresh.has(e.code))) {
        place.fresh.delete(e.code);
        drop(e);
      } else place.fresh.add(e.code);
    },
    true,
  );
  root.addEventListener('keyup', (e) => void place.fresh.delete(e.code), true);
  root.addEventListener(
    'pointerdown',
    (e) => {
      place.stale = quiet();
      // Not its default: the box still takes the cursor, and a button the focus.
      if (place.stale && !typesIn(e.target)) e.stopImmediatePropagation();
    },
    true,
  );
  root.addEventListener(
    'click',
    (e) => {
      if (typesIn(e.target)) return;
      if (quiet() || (place.stale && e.detail > 0) || (e.detail > 1 && place.until > 0)) drop(e);
      // A new press, and the last one's time is over.
      else place.until = 0;
    },
    true,
  );
  return place;
}

/** It changed nothing that could be pressed by mistake: the next press counts at once. (A key that's still held down doesn't.) */
export function over(from: Element | null | undefined): void {
  const place = places.get(from?.closest<HTMLElement>('[data-still]') as HTMLElement);
  if (place) place.until = 0;
}

/** From now on, for half a second, nothing is pressed in the place `from` is in. */
export function still(from: Element | null | undefined): void {
  const root = from?.closest<HTMLElement>('[data-still]');
  if (!root) return;
  let place = places.get(root);
  if (!place) places.set(root, (place = watch(root)));
  place.until = performance.now() + durations.promptInputDelay;
  place.fresh.clear();
}
