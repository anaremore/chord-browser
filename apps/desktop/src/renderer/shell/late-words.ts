/** What you said in a chat before you left it, written down since (#861): main has put it in the chat's text, and the box that shows the chat shows it too. */
import type { AssistantView } from '@chord/ipc';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, type RefObject } from 'react';
import { announce } from './announce';
import { caughtUp, stays, type Box } from './live-words';

/** They come in once you've typed nothing for this long. */
export const PAUSE_MS = 1000;

/**
 * `waits`: words show over the box as you talk. These come after, and once you've stopped typing. They're never saved from here: main has them, and
 * puts them in whatever you save before. What it gives: whether a change of the box's text is them coming in, and not you.
 */
export function useLateWords({ view, box, setBox, input, waits }: { view: AssistantView; box: Box; setBox(box: Box): void; input: RefObject<HTMLTextAreaElement | null>; waits: boolean }): () => boolean {
  const typing = useRef({ composes: false, last: -Infinity });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** The box with them, as they're put in. */
  const coming = useRef<Box | null>(null);
  /** What's selected then, once that's drawn. */
  const selected = useRef<{ text: string; from: number; to: number; scroll: number } | null>(null);
  const select = (area: HTMLTextAreaElement) => {
    const now = selected.current;
    if (!now || area.value !== now.text) return;
    selected.current = null;
    area.setSelectionRange(now.from, now.to);
    if (now.from < now.text.length) area.scrollTop = now.scroll;
  };
  const come = useEffectEvent(() => {
    const area = input.current;
    const next = caughtUp(box, view);
    if (!area || !next || waits || typing.current.composes) return;
    const { selectionStart: from, selectionEnd: to, scrollTop: scroll } = area;
    const { length } = next.text;
    selected.current = { text: next.text, scroll, ...(stays(from, box.text, next.text) && stays(to, box.text, next.text) ? { from, to } : { from: length, to: length }) };
    if (document.activeElement === area) {
      // As typing does it, so one Undo takes them out, and the next ones what you typed.
      let same = 0;
      while (same < box.text.length && box.text[same] === next.text[same]) same++;
      coming.current = next;
      area.setSelectionRange(same, box.text.length);
      document.execCommand('insertText', false, next.text.slice(same));
      coming.current = null;
      select(area);
    }
    setBox(next);
    announce('Done');
  });
  // (Always in a turn of its own: React takes a change of the text for yours while it draws.)
  const soon = useEffectEvent(() => {
    clearTimeout(timer.current);
    if (!waits && !typing.current.composes && caughtUp(box, view)) timer.current = setTimeout(come, Math.max(0, typing.current.last + PAUSE_MS - performance.now()));
  });
  useEffect(() => soon(), [view, box, waits]);
  useLayoutEffect(() => {
    if (input.current) select(input.current);
  }, [box, input]);
  useEffect(() => {
    const area = input.current;
    const on = (e: Event) => {
      if (coming.current) return;
      if (e.type !== 'input') typing.current.composes = e.type === 'compositionstart';
      typing.current.last = performance.now();
      soon();
    };
    const all = ['input', 'compositionstart', 'compositionend'];
    for (const type of all) area?.addEventListener(type, on);
    return () => {
      clearTimeout(timer.current);
      for (const type of all) area?.removeEventListener(type, on);
    };
  }, [input]);
  return () => {
    if (!coming.current) return false;
    setBox(coming.current);
    return true;
  };
}
