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
