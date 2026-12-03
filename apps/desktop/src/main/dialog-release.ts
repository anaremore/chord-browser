/**
 * Chord's own `alert`, which lets Chromium go on after a question whose frame went (main/page-dialogs.ts, #738). It
 * runs in a world of Chord's in the page, where the page's scripts never are, and is answered as it's asked, so nothing
 * is shown. It's known by a random token, new each time: the page never sees it, and whoever records a page's dialogs
 * over the debugger (the assistant's lease, control/user-watch.ts) asks here and leaves it out.
 */
import { randomUUID } from 'node:crypto';

const tokens = new WeakMap<object, Set<string>>();
/** A page's latest tokens kept: a debugger's word on one comes a moment after its answer. */
const KEPT = 20;

/** A new token for an `alert` of Chord's on this page. */
export function releaseToken(contents: object): string {
  const token = `chord-release-${randomUUID()}`;
  const known = tokens.get(contents) ?? new Set<string>();
  known.add(token);
  if (known.size > KEPT) known.delete(known.values().next().value!);
  tokens.set(contents, known);
  return token;
}

/** Whether this is Chord's own `alert` on this page, whole: a page's words that only look like one aren't. */
export const isReleaseAlert = (contents: object, message: unknown): boolean => typeof message === 'string' && Boolean(tokens.get(contents)?.has(message));
