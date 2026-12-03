/**
 * The Settings window's size at an interface size (DESIGN.md §10, #737): its page is zoomed, so the window grows by
 * as much, up to the screen, and the page keeps the room it's laid out for. Pure, so it's unit-tested.
 */
import type { Area } from './bounds';

export interface Size {
  width: number;
  height: number;
}

/** At 100%: as it opens, and the smallest it goes. */
export const SETTINGS_SIZE: Size = { width: 860, height: 620 };
export const SETTINGS_MIN: Size = { width: 640, height: 440 };

/** How far from the size Chord gave it a window can read and still count as untouched (the OS rounds). */
const ROUNDING = 3;

const scaled = (size: Size, scale: number, area: Area): Size => ({
  width: Math.min(Math.round(size.width * scale), area.width),
  height: Math.min(Math.round(size.height * scale), area.height),
});

/** `wanted` (in 100% units) at `scale` on a screen: the window's size and its smallest size. */
export function settingsSize(wanted: Size, scale: number, area: Area): { size: Size; min: Size } {
  const min = scaled(SETTINGS_MIN, scale, area);
  const size = scaled(wanted, scale, area);
  return { min, size: { width: Math.max(size.width, min.width), height: Math.max(size.height, min.height) } };
}

/** A window of `size` centered where `around` is, moved onto the screen. */
export function centeredOn(around: Area, size: Size, area: Area): Area {
  const within = (center: number, length: number, start: number, room: number) =>
    Math.round(Math.max(start, Math.min(center - length / 2, start + room - length)));
  return {
    ...size,
    x: within(around.x + around.width / 2, size.width, area.x, area.width),
    y: within(around.y + around.height / 2, size.height, area.y, area.height),
  };
}

/**
 * What an open window remembers between interface sizes: the size wanted, in 100% units, and the size it was last
 * given. A screen too small for it at one size doesn't make it smaller at the next.
 */
export interface SettingsSizing {
  scale: number;
  wanted: Size;
  given: Size;
}

/** The interface size changed while the window is `now`: its new size and smallest size, in place. */
export function rescale(sizing: SettingsSizing, now: Area, scale: number, area: Area): { sizing: SettingsSizing; min: Size; bounds: Area } {
  const untouched = Math.abs(now.width - sizing.given.width) <= ROUNDING && Math.abs(now.height - sizing.given.height) <= ROUNDING;
  // Resized by hand since: that's the size wanted now.
  const wanted = untouched ? sizing.wanted : { width: now.width / sizing.scale, height: now.height / sizing.scale };
  const { size, min } = settingsSize(wanted, scale, area);
  return { sizing: { scale, wanted, given: size }, min, bounds: centeredOn(now, size, area) };
}
