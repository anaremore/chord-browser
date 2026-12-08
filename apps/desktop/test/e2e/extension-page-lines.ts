/**
 * The extension page lines in main's stderr (src/main/extensions/page-log.ts, #968), whole lines only: a chunk of
 * stderr can end inside one, and the rest comes with the next. Apart from main-errors.ts, so a unit test can check it.
 */
const EXTENSION_PAGE = /^\[chord\] extension page:.*$/gm;

/** A held line longer than this isn't one of the log's: only its end is kept. */
const PARTIAL_KEPT = 2000;

/** The extension page lines that `chunk` completes, after `partial` (the last chunk's unfinished line), and what's unfinished now. */
export function extensionPageLines(partial: string, chunk: string): { lines: string[]; partial: string } {
  const text = partial + chunk;
  const end = text.lastIndexOf('\n') + 1;
  return { lines: [...text.slice(0, end).matchAll(EXTENSION_PAGE)].map(([line]) => line), partial: text.slice(end).slice(-PARTIAL_KEPT) };
}
