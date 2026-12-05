/**
 * One rule for a press that changes what's under your hand (S21 slice 4, the reviews of #822): when it makes another control appear, or moves
 * the keyboard, the same press and its next half second do nothing in the place it's in. So Enter twice, a key held down or a double click
 * is one press, and what comes in a button's place, or the message box's Enter, is never what the second one hits.
 *
 * A place is the nearest element with `data-still`: the assistant's panel, one row in Settings. Call `still` as such a press is taken, and
 * again as what it changed is there. What you type goes on all the while, and Shift+Enter's new line.
 *
 * - **The button that's always there** (`data-steady`: the microphone) counts in that time if it was in sight in the same place before the
 *   change: you may have waited for just that one. By the keyboard, if it had that before. Its own press has that half second like any other's.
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
  /** The steady button, as it was before what's changed. */
  was: Steady | null;
}
interface Steady {
  button: Element;
  at: DOMRect;
  focused: boolean;
}
const places = new WeakMap<HTMLElement, Place>();
const KEYS = new Set(['Enter', 'NumpadEnter', 'Space']);
const typesIn = (target: EventTarget | null): boolean => target instanceof HTMLElement && target.matches('textarea, input:not([type="checkbox"], [type="radio"], [type="button"]), [contenteditable="true"]');

/** The steady button, if it's in sight: nothing over it, and not scrolled away. */
function steady(root: HTMLElement): Steady | null {
  const button = root.querySelector('[data-steady]');
  if (!button) return null;
  const at = button.getBoundingClientRect();
  if (!button.contains(document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2))) return null;
  return { button, at, focused: document.activeElement === button };
}

function watch(root: HTMLElement): Place {
  const place: Place = { until: 0, fresh: new Set(), stale: false, was: null };
  const quiet = () => performance.now() < place.until;
  /** It's on the steady button, which is where it was. */
  const same = (e: Event): boolean => {
    const { was } = place;
    if (!was || !(e.target instanceof Element) || !was.button.contains(e.target)) return false;
    const now = was.button.getBoundingClientRect();
    return Math.abs(now.x - was.at.x) < 1 && Math.abs(now.y - was.at.y) < 1;
  };
  const drop = (e: Event) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  root.addEventListener(
    'keydown',
    (e) => {
      if (!KEYS.has(e.code) || e.isComposing || (typesIn(e.target) && (e.code === 'Space' || e.shiftKey))) return;
      if ((quiet() && (e.repeat || !place.was?.focused || !same(e))) || (e.repeat && !place.fresh.has(e.code))) {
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
      place.stale = quiet() && !same(e);
      // Not its default: the box still takes the cursor, and a button the focus.
      if (place.stale && !typesIn(e.target)) e.stopImmediatePropagation();
    },
    true,
  );
  root.addEventListener(
    'click',
    (e) => {
      if (typesIn(e.target)) return;
      if ((quiet() && !same(e)) || (place.stale && e.detail > 0) || (e.detail > 1 && place.until > 0)) drop(e);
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

function quieten(root: HTMLElement, was: Steady | null): void {
  let place = places.get(root);
  if (!place) places.set(root, (place = watch(root)));
  const now = performance.now();
  // One change after another: as it was before the first.
  if (now >= place.until || !was) place.was = was;
  place.until = now + durations.promptInputDelay;
  place.fresh.clear();
}

/** From now on, for half a second, nothing is pressed in the place `from` is in. Before it changes, or after a press that had this already. */
export function still(from: Element | null | undefined): void {
  const root = from?.closest<HTMLElement>('[data-still]');
  if (root) quieten(root, from!.closest('[data-steady]') ? null : steady(root));
}

/** It's about to change by itself. What this gives is for once it has: from then on it's as with `still`. */
export function changing(from: Element | null | undefined): () => void {
  const root = from?.closest<HTMLElement>('[data-still]');
  const was = root ? steady(root) : null;
  return () => {
    if (root) quieten(root, was);
  };
}
