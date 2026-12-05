/** Window placement helpers (pure, so they're unit-testable). */
import type { Bounds } from '@chord/core';

export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The browser window's smallest size at 100% (DESIGN.md §10). */
export const BROWSER_MIN = { width: 720, height: 480 };

/**
 * Its smallest size at an interface size (#737): the height grows with it, up to the screen, so the sidebar keeps the
 * room for its tabs. The width stays, so two windows still sit side by side.
 */
export function browserMinSize(scale: number, area: Area): { width: number; height: number } {
  return { width: BROWSER_MIN.width, height: Math.min(Math.round(BROWSER_MIN.height * scale), area.height) };
}

/** `bounds` at least `height` tall, moved up as far as it takes not to hang below the screen. */
export function atLeastTall<T extends Area>(bounds: T, height: number, area: Area): T {
  if (bounds.height >= height) return bounds;
  return { ...bounds, y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)), height };
}

/** A mini window's smallest size at 100% (DESIGN.md §7.9). */
export const MINI_MIN = { width: 420, height: 320 };

/** Its smallest size at an interface size (#737): the width grows with it, up to the screen, as its bar does. */
export function miniMinSize(scale: number, area: Area): { width: number; height: number } {
  return { width: Math.min(Math.round(MINI_MIN.width * scale), area.width), height: MINI_MIN.height };
}

/** `bounds` at least `width` wide, moved left as far as it takes to stay on the screen. */
export function atLeastWide<T extends Area>(bounds: T, width: number, area: Area): T {
  if (bounds.width >= width) return bounds;
  return { ...bounds, x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)), width };
}

/**
 * A card's view moved back inside a window of `size`, where it would run past an edge: in a small window at a large
 * interface size, a card is wider than the page it hangs from (#737). One that fits stays where it is.
 */
export function keptInside<T extends Area>(card: T, size: { width: number; height: number }): T {
  const within = (at: number, length: number, room: number) => Math.max(0, Math.min(at, room - length));
  return { ...card, x: within(card.x, card.width, size.width), y: within(card.y, card.height, size.height) };
}

/** Enough of the window's top edge to grab and drag it back. */
const GRAB_WIDTH = 120;
const GRAB_HEIGHT = 24;

function overlap(a: Area, b: Area): { width: number; height: number } {
  return {
    width: Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
    height: Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y),
  };
}

/**
 * Saved bounds as they can be used on today's displays. A window whose top
 * edge is no longer reachable (its monitor was unplugged, the layout
 * changed) is centered on the first display instead, shrunk to fit.
 */
export function placeOnDisplays(bounds: Bounds, workAreas: readonly Area[]): Bounds {
  const titleStrip = { x: bounds.x, y: bounds.y, width: bounds.width, height: GRAB_HEIGHT };
  const reachable = workAreas.some((area) => {
    const o = overlap(titleStrip, area);
    return o.width >= Math.min(GRAB_WIDTH, bounds.width) && o.height >= GRAB_HEIGHT;
  });
  const home = workAreas[0];
  if (reachable || !home) return bounds;
  const width = Math.min(bounds.width, home.width);
  const height = Math.min(bounds.height, home.height);
  return {
    ...bounds,
    x: Math.round(home.x + (home.width - width) / 2),
    y: Math.round(home.y + (home.height - height) / 2),
    width,
    height,
  };
}
