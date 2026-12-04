/** What you said in a chat before you left it, written down since (#861): main has put it in the chat's text, and the box that shows the chat by now takes it in, too. */
import type { LateWords } from '@chord/core';
import { useEffect, useEffectEvent, type RefObject } from 'react';
import { withLate } from './live-words';

type Late = readonly (LateWords & { n: number })[];

/** Puts them in the box. By its own `value`, which React hears of: after `setRangeText`, deleting them again would be no change to it. Whether any of them belong there. */
function takeIn(box: HTMLTextAreaElement, late: Late): boolean {
  const { value, selectionStart: from, selectionEnd: to, scrollTop } = box;
  const next = withLate({ value, from, to }, late);
  if (!next) return false;
  box.value = next.value;
  box.setSelectionRange(next.from, next.to);
  if (from < value.length) box.scrollTop = scrollTop;
  return true;
}

/** `seenRef`: the number of the last that's in the box. `waits`: words show over the box as you talk, and these come after. `put`: the box's text is this now, with all up to number `n` seen to; `any`: some of them are in it. */
export function useLateWords({ late, seenRef, input, waits, put }: { late: Late; seenRef: RefObject<number>; input: RefObject<HTMLTextAreaElement | null>; waits: boolean; put(text: string, n: number, any: boolean): void }): void {
  const come = useEffectEvent(() => {
    const box = input.current;
    const news = late.filter(({ n }) => n > seenRef.current);
    if (!box || waits || news.length === 0) return;
    const any = takeIn(box, news);
    put(box.value, news.at(-1)!.n, any);
  });
  useEffect(() => come(), [late, waits]);
}
