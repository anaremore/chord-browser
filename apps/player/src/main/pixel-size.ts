/**
 * #220: a capturePage() picture's size in device pixels. Electron 45 gives the picture at scale 1, getSize() in pixels;
 * Electron 46 keeps the screen's scale on it (getScaleFactors() is [1.25] at 125%), and getSize() says DIPs: 772 × 775
 * for 965 × 969 pixels. The pixels are the DIPs times the scale, rounded. A DIP size is its pixels' cut down, so where
 * the bitmap's length is known (`bytes`), the size is the one near that which fills it exactly.
 *
 * Chord's main has the same function (apps/desktop/src/main/pixel-size.ts): the two apps share no main code.
 */
export interface Pictured {
  getSize(): { width: number; height: number };
  getScaleFactors(): number[];
}

export function pixelSize(image: Pictured, bytes?: number): { width: number; height: number } {
  const scale = Math.max(1, ...image.getScaleFactors());
  const dip = image.getSize();
  const width = Math.round(dip.width * scale);
  const height = Math.round(dip.height * scale);
  if (bytes === undefined || scale === 1 || width * height * 4 === bytes) return { width, height };
  for (const w of span(dip.width, scale)) for (const h of span(dip.height, scale)) if (w * h * 4 === bytes) return { width: w, height: h };
  return { width, height };
}

/** The pixel counts a side of `dip` DIPs may have at `scale`, nearest first. */
function span(dip: number, scale: number): number[] {
  const out: number[] = [];
  for (let p = Math.floor(dip * scale); p <= Math.ceil((dip + 1) * scale); p++) out.push(p);
  return out.sort((a, b) => Math.abs(a - dip * scale) - Math.abs(b - dip * scale));
}
