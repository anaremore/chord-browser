/**
 * #348: one clock for when a note came and when a step began, so a step's result can tell its own notes from earlier
 * ones. Date.now() units, strictly increasing: a note and a step's start in the same millisecond (or under fake timers,
 * with no time gone by) still come in the order they happened (Argon's SF2).
 */
let last = 0;

export function stamp(): number {
  const now = Date.now();
  last = now > last ? now : last + 1;
  return last;
}
