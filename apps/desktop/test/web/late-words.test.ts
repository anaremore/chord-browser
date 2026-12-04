/**
 * What you said before you left a chat comes in the box that shows it by then (#861), with the real React: what the box shows, what it would send and
 * what's kept are one text, whatever you do to it next.
 */
import { spokenAt, type LateWords } from '@chord/core';
import { parseHTML } from 'linkedom';
import { act, createElement, useEffect, useRef, useState } from 'react';
import type { createRoot as CreateRoot, Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type * as Module from '../../src/renderer/shell/late-words';

const dom = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
const globals = globalThis as unknown as Record<string, unknown>;
let createRoot: typeof CreateRoot;
let late: typeof Module;

type Box = HTMLTextAreaElement & { at: [number, number] };
beforeAll(async () => {
  (dom.document as unknown as { oninput: null }).oninput = null;
  for (const name of ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'Event']) {
    if (!(name in globals) || name === 'window' || name === 'document') globals[name] = (dom as unknown as Record<string, unknown>)[name] ?? (dom.window as unknown as Record<string, unknown>)[name];
  }
  globals['IS_REACT_ACT_ENVIRONMENT'] = true;
  // As a browser's: a new text has its cursor at its end, and `setRangeText` is none of React's business.
  const area = Object.getPrototypeOf(dom.document.createElement('textarea')) as object;
  const { get, set } = Object.getOwnPropertyDescriptor(area, 'value')!;
  Object.defineProperties(area, {
    value: {
      configurable: true,
      get,
      set(this: Box, text: string) {
        if (text === get!.call(this)) return;
        set!.call(this, text);
        this.at = [text.length, text.length];
      },
    },
    selectionStart: { configurable: true, get(this: Box) { return this.at?.[0] ?? 0; } },
    selectionEnd: { configurable: true, get(this: Box) { return this.at?.[1] ?? 0; } },
    setSelectionRange: { configurable: true, value(this: Box, from: number, to: number) { this.at = [from, to]; } },
    setRangeText: { configurable: true, value(this: Box, text: string, from: number, to: number) { const now = get!.call(this) as string; set!.call(this, now.slice(0, from) + text + now.slice(to)); } },
  });
  ({ createRoot } = await import('react-dom/client'));
  late = await import('../../src/renderer/shell/late-words');
});

let root: Root;
/** What Enter would send. */
let sends = '';
let kept: string[] = [];
function Composer({ words, waits, draft }: { words: (LateWords & { n: number })[]; waits: boolean; draft: string }) {
  const [text, setText] = useState(draft);
  const input = useRef<HTMLTextAreaElement>(null);
  const seenRef = useRef(0);
  late.useLateWords({
    late: words,
    seenRef,
    input,
    waits,
    put: (value, n) => {
      seenRef.current = n;
      setText(value);
      kept.push(value);
    },
  });
  useEffect(() => {
    sends = text;
  });
  // oxlint-disable-next-line react/refs -- it's handed on, as `ref={input}` is
  return createElement('textarea', { ref: input, value: text, onChange: (e: { target: HTMLTextAreaElement }) => setText(e.target.value) });
}
beforeEach(() => {
  kept = [];
  root = createRoot(dom.document.getElementById('root') as unknown as HTMLElement);
});
afterEach(() => act(() => root.unmount()));

const show = (words: (LateWords & { n: number })[], { waits = false, draft = '' } = {}) => {
  act(() => root.render(createElement(Composer, { words, waits, draft })));
  return dom.document.querySelector('textarea') as unknown as Box;
};
/** As a key does it: the text changes by itself, and then the page hears of it. */
const type = (box: Box, text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box) as object, 'value')!.set!.call(box, text);
    box.dispatchEvent(new dom.Event('input', { bubbles: true }) as unknown as Event);
  });
const said = (text: string, n: number, was = '', at: LateWords['at'] = null) => ({ was, text, period: false, at, n });

describe('words that come late, in the box', () => {
  it.each(['', 'Typed'])('deleted at once, back to %j: they’re gone, and nothing is sent', (draft) => {
    const box = show([], { draft });
    show([said('one two', 1)], { draft });
    const all = draft ? `${draft} one two` : 'one two';
    expect([box.value, sends, kept]).toEqual([all, all, [all]]);
    type(box, draft);
    expect([box.value, sends]).toEqual([draft, draft]);
    // Drawn again, with the same words in the chat: they're no news.
    show([said('one two', 1)], { draft });
    expect([box.value, sends, kept.length]).toEqual([draft, draft, 1]);
  });

  it('they wait while others show as you talk, and come once, in order', () => {
    const words = [said('one', 1), said('two', 2)];
    const box = show(words, { waits: true });
    expect([box.value, kept]).toEqual(['', []]);
    show(words);
    expect([box.value, sends, kept]).toEqual(['one two', 'one two', ['one two']]);
  });

  it('the cursor, and what’s selected, stay where they were; at the end, it goes on after them', () => {
    const at = spokenAt('Say one to them', 4, 'one', 1);
    for (const [from, to, after] of [[0, 3, [0, 3]], [4, 4, [4, 4]], [7, 11, [15, 19]], [5, 15, [5, 23]], [15, 15, [23, 23]]] as const) {
      // (linkedom's box has its first text only once it's drawn again.)
      show([], { draft: 'Say one to them' });
      const box = show([], { draft: 'Say one to them' });
      box.setSelectionRange(from, to);
      show([said('one and two', 1, 'one', at)], { draft: 'Say one to them' });
      expect([box.value, box.at], `${from}–${to}`).toEqual(['Say one and two to them', after]);
      act(() => root.unmount());
      root = createRoot(dom.document.getElementById('root') as unknown as HTMLElement);
    }
  });

  it('you’ve changed them: the box stays as it is, and that’s what is kept', () => {
    const box = show([], { draft: 'Say none' });
    show([said('one and two', 1, 'one', spokenAt('Say one', 4, 'one', 1))], { draft: 'Say none' });
    expect([box.value, sends, kept]).toEqual(['Say none', 'Say none', ['Say none']]);
  });
});
