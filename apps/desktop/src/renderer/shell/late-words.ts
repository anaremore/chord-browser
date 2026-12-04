/** What you said in a chat before you left it, written down since (#861): main has put it in the chat's text, and the box that shows the chat by now takes it in, too. */
import { lateEdit, withEdit, type LateWords } from '@chord/core';
import { useEffect, useEffectEvent, type RefObject } from 'react';

type Late = readonly (LateWords & { n: number })[];

/**
 * In the box, with what you've typed since, and the cursor where it was: at its end if it was there. Whether any of them belong in it.
 * By the box's own `value`, as React knows of nothing else: after `setRangeText`, deleting them again would be no change to it.
 */
export function takeIn(box: HTMLTextAreaElement, late: Late): boolean {
  const before = box.value;
  const top = box.scrollTop;
  let [value, from, to] = [before, box.selectionStart, box.selectionEnd];
  const atEnd = from === value.length;
  let any = false;
  for (const words of late) {
    const edit = lateEdit(value, words);
    if (!edit) continue;
    any = true;
    const end = edit.from + edit.text.length;
    const moved = (at: number) => (at <= edit.from ? at : at >= edit.to ? at + end - edit.to : Math.min(at, end));
    value = withEdit(value, edit);
    [from, to] = [moved(from), moved(to)];
  }
  if (value !== before) {
    box.value = value;
    if (atEnd) box.setSelectionRange(value.length, value.length);
    else {
      box.setSelectionRange(from, to);
      box.scrollTop = top;
    }
  }
  return any;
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
