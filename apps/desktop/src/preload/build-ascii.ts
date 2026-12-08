/**
 * The build's, not a preload: the preloads' output written in ASCII (electron.vite.config.ts, without preload sourcemaps).
 * One character past it (a typographic apostrophe in a message) makes V8 keep a preload's whole source at two bytes a
 * character, in each frame's process that loads it (#926). Each such character, by its UTF-16 code units, becomes its `\u`
 * escape, which means the same in a string, an untagged template, a regular expression (with or without `u` or `v`, apart
 * from `.source`), a BMP identifier, or a comment without U+2028/U+2029—not a tagged template's `.raw` (`String.raw`) or
 * an astral identifier.
 */
export function asciiOnly(code: string): string {
  return code.replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
