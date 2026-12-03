/**
 * The bar at Chord's interface size (DESIGN.md §7.14, §10; #780). The bar's page is zoomed, so what's placed around it
 * grows by as much: its height, the window's smallest size, and the room it keeps for the OS's window controls, which
 * keep their own size. The service's page under it is never zoomed. Pure, so it's unit-tested.
 */
import { size } from '@chord/tokens';

/** The window's smallest size at 100%. */
export const SMALLEST = { width: 480, height: 320 };

export interface BarSizes {
  /** The bar's height, in window pixels. */
  height: number;
  /** The window's smallest size: the bar at its width, and as much room for the page under it as at 100%. */
  smallest: { width: number; height: number };
  /** The room the window's controls take, in the bar's own (zoomed) pixels. */
  controls: number;
}

/** `controls`: the width of the OS's window controls; `area`: the screen's work area, which the smallest size stays in. */
export function barSizes(scale: number, controls: number, area: { width: number; height: number }): BarSizes {
  const height = Math.round(size.playerBar * scale);
  return {
    height,
    smallest: { width: Math.min(Math.round(SMALLEST.width * scale), area.width), height: Math.min(SMALLEST.height + height - size.playerBar, area.height) },
    controls: Math.ceil(controls / scale),
  };
}
