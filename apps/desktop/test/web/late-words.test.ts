/**
 * What you said before you left a chat comes in the box that shows it by then (#861): the real panel, with the real React, the real unsent texts of main
 * (assistant/drafts.ts) and what goes between them held back as long as a row says. What the box shows, what it would send and what's kept are one text.
 *
 * And what the box says of it that's for a screen reader too, with the models' part of it (#863).
 */
import type { AssistantAction, AssistantView } from '@chord/ipc';
import type { DictationSign, SpeechModelsView, SpeechModelState } from '@chord/core';
import { parseHTML } from 'linkedom';
import { act, createElement } from 'react';
import type { createRoot as CreateRoot, Root } from 'react-dom/client';
import { PresenceContext } from 'motion/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Drafts } from '../../src/main/assistant/drafts';

vi.mock('../../src/renderer/shell/announce', () => ({ announce: vi.fn(), Announcer: () => null }));

const dom = parseHTML('<!doctype html><html><body></body></html>');
const globals = globalThis as unknown as Record<string, unknown>;
const doc = dom.document as unknown as Document;
type Area = HTMLTextAreaElement & { at?: [number, number] };
type Words = { text: string; how: 'all' | 'more' | 'whole' | 'back'; period: boolean; n: number };
/** A window's shell: what main says to its box. */
interface Shell {
  signs: Set<(sign: DictationSign) => void>;
  words: Set<(words: Words) => void>;
  models: Set<(view: SpeechModelsView) => void>;
  /** What it said it has saved of the words that came, and what main had in the chat's text by then. */
  has: [number, string][];
}

let createRoot: typeof CreateRoot;
let Panel: (props: object) => unknown;
/** The window that's being drawn. */
let shell: Shell;
let drafts: Drafts;
/** What the boxes said to main, and whether it has come. */
let said: AssistantAction[];
let held: AssistantAction[] | null;
let sent: string[];
/** What main has of the models as the panel opens, and when it's here. */
let models: Promise<SpeechModelsView | null>;
/** What main says to a press on the microphone. */
let answer: string | undefined;
/** What a screen reader is told. */
let told: string[];
/** What was put in as typing does it, so it can be undone. */
let typedIn: string[];
const arrives = (action: AssistantAction) => {
  if (action.do === 'draft') drafts.keep(action.threadId!, action.text, action.late);
  if (action.do !== 'send') return;
  drafts.send(action.threadId!, action.late);
  sent.push(action.text);
};

beforeAll(async () => {
  (doc as unknown as { oninput: null }).oninput = null;
  const window = dom.window as unknown as Record<string, unknown>;
  for (const name of ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'CustomEvent']) if (!(name in globals) || name === 'window' || name === 'document') globals[name] = (dom as unknown as Record<string, unknown>)[name] ?? window[name];
  globals['IS_REACT_ACT_ENVIRONMENT'] = true;
  const observer = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  const style = { lineHeight: '20', paddingBlockStart: '0', paddingBlockEnd: '0', minBlockSize: '0', getPropertyValue: () => '' };
  for (const on of [globals, window]) Object.assign(on, { ResizeObserver: observer, IntersectionObserver: observer, getComputedStyle: () => style, requestAnimationFrame: (f: () => void) => setTimeout(f, 16), cancelAnimationFrame: clearTimeout, matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) });
  window['chord'] = {
    focus: { move: async () => undefined },
    assistant: {
      act: async (action: AssistantAction) => {
        said.push(action);
        if (held) held.push(action);
        else arrives(action);
      },
    },
    dictation: {
      act: async () => answer,
      has: async (n: number) => void shell.has.push([n, drafts.texts['c1'] ?? '']),
      onSign: (on: (sign: DictationSign) => void) => (shell.signs.add(on), () => undefined),
      onWords: (on: (words: Words) => void) => (shell.words.add(on), () => undefined),
      models: { now: () => models, view: () => new Promise(() => undefined), onChanged: (on: (view: SpeechModelsView) => void) => (shell.models.add(on), () => undefined) },
    },
  };
  // As a browser's text box: a new text has its cursor at its end. And what's typed by the page's own hand goes where the cursor is.
  const area = Object.getPrototypeOf(doc.createElement('textarea')) as object;
  const { get, set } = Object.getOwnPropertyDescriptor(area, 'value')!;
  const active: Area[] = [];
  Object.defineProperties(area, {
    value: {
      configurable: true,
      get,
      set(this: Area, text: string) {
        if (text === get!.call(this)) return;
        set!.call(this, text);
        this.at = [text.length, text.length];
      },
    },
    // (linkedom has no such thing, and React puts its first text there.)
    defaultValue: { configurable: true, get, set(this: Area, text: string) { this.value = text; } },
    selectionStart: { configurable: true, get(this: Area) { return this.at?.[0] ?? 0; } },
    selectionEnd: { configurable: true, get(this: Area) { return this.at?.[1] ?? 0; } },
    setSelectionRange: { configurable: true, value(this: Area, from: number, to: number) { this.at = [from, to]; } },
    focus: { configurable: true, value(this: Area) { active.splice(0, 1, this); } },
    blur: { configurable: true, value() { active.length = 0; } },
  });
  Object.assign(Object.getPrototypeOf(Object.getPrototypeOf(doc.createElement('span')) as object) as object, { scrollIntoView() {} });
  Object.defineProperty(doc, 'activeElement', { configurable: true, get: () => active[0] ?? doc.body });
  (doc as unknown as { hasFocus: unknown }).hasFocus = () => false;
  (doc as unknown as { execCommand: unknown }).execCommand = (_: string, __: boolean, text: string) => {
    typedIn.push(text);
    const area = active[0]!;
    const [from, to] = area.at!;
    put(area, area.value.slice(0, from) + text + area.value.slice(to), from + text.length);
  };
  ({ createRoot } = await import('react-dom/client'));
  const { announce } = await import('../../src/renderer/shell/announce');
  vi.mocked(announce).mockImplementation((text) => void told.push(text));
  ({ AssistantPanel: Panel } = (await import('../../src/renderer/shell/Assistant')) as unknown as { AssistantPanel: typeof Panel });
});

const VIEW = {
  enabled: true, open: true, provider: 'claude', providers: [{ provider: 'claude', installed: true, signedIn: true }], chordOff: false, readsNothing: true, firstUse: false, localModels: false, thread: null, was: null, continueFrom: null, note: null, threads: [], messages: [], busy: false, startedAt: null, loading: null,
  queue: [], attachments: [], attachable: [], readTabIds: [], error: null, context: null, pendingImages: [], imageThumbs: {}, codexImages: false, tabNames: {}, lookingInWsl: [], dictation: true, acting: false,
} as unknown as AssistantView;
const PROPS = { windowId: 'w1', info: { platform: 'linux' }, slide: { enter: { duration: 0 }, exit: { duration: 0 } } };

/** The box's text by a key's own hand, and the page hears of it. */
function put(area: Area, text: string, at: number) {
  // (By the browser's own setter: React has one over it, to tell what it wrote itself.)
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(area) as object, 'value')!.set!.call(area, text);
  area.at = [at, at];
  area.dispatchEvent(new dom.Event('input', { bubbles: true }) as unknown as Event);
}
const open: Root[] = [];
/** A window with the panel open. */
function panel(chat = 'c1') {
  const mine: Shell = { signs: new Set(), words: new Set(), models: new Set(), has: [] };
  const at = doc.body.appendChild(doc.createElement('div'));
  const root = createRoot(at);
  open.push(root);
  let isPresent = true;
  const hears = (view: Partial<AssistantView> = {}) => {
    if (view.chat) chat = view.chat;
    shell = mine;
    const drawn = createElement(Panel as never, { ...PROPS, view: { ...VIEW, chat, draft: drafts.texts[chat] ?? '', late: drafts.lateIn(chat), ...view } } as never);
    act(() => root.render(createElement(PresenceContext.Provider, { value: { id: 'panel', isPresent, register: () => () => undefined } }, drawn)));
  };
  hears();
  const area = at.querySelector('textarea') as unknown as Area;
  return {
    area,
    /** What main says of the chat by now is here. */
    hears,
    type: (text: string) =>
      act(() => {
        for (const letter of text) {
          const from = area.selectionStart;
          put(area, area.value.slice(0, from) + letter + area.value.slice(area.selectionEnd), from + 1);
        }
      }),
    is: (text: string) => act(() => put(area, text, text.length)),
    on: (type: string) => act(() => void area.dispatchEvent(new dom.Event(type, { bubbles: true }) as unknown as Event)),
    enter: () =>
      act(() => {
        const event = new dom.Event('keydown', { bubbles: true, cancelable: true }) as unknown as Event;
        Object.defineProperties(event, { key: { value: 'Enter' }, code: { value: 'Enter' }, nativeEvent: { value: {} } });
        area.dispatchEvent(event);
      }),
    sign: (sign: object) => act(() => mine.signs.forEach((on) => on(sign as DictationSign))),
    words: (text: string, how: Words['how'] = 'more', n = 0) => act(() => mine.words.forEach((on) => on({ text, how, period: false, n }))),
    models: (view: SpeechModelsView) => act(() => mine.models.forEach((on) => on(view))),
    /** The line that's shown: under the box, or where the card goes. */
    line: () => [...at.querySelectorAll('p')].map((p) => (p.querySelector('span') ?? p).textContent).find((text) => /^(You can talk|Chord uses the model|Stopped when|This computer is too slow|Stops by itself)/.test(text)) ?? null,
    /** By the keyboard, as a screen reader has it. */
    microphone: () =>
      act(async () => {
        const event = new dom.Event('click', { bubbles: true, cancelable: true }) as unknown as Event;
        Object.defineProperty(event, 'detail', { value: 0 });
        at.querySelector('[data-steady]')!.dispatchEvent(event);
        await Promise.resolve();
      }),
    /** It slides away, and is still drawn. */
    leaves: () => {
      isPresent = false;
      hears();
    },
    closes: () => act(() => root.unmount()),
  };
}
const time = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const LISTENS = { is: 'listening', level: 0, seconds: 1 };
const FAILED = { is: 'failed', why: 'engine', kept: true, left: '' };

beforeEach(() => {
  vi.useFakeTimers();
  [drafts, said, held, sent, typedIn] = [new Drafts(), [], null, [], []];
  [models, answer, told] = [Promise.resolve(null), undefined, []];
  (doc.activeElement as Area).blur?.();
});
afterEach(() => {
  act(() => open.splice(0).forEach((root) => root.unmount()));
  doc.body.textContent = '';
  vi.useRealTimers();
});

describe('what you said before you left the chat, in its box', () => {
  it('hearing of it is never a reason to save; what you do next is saved with it', () => {
    drafts.keep('c1', 'Typed');
    const box = panel();
    drafts.dictated('c1', { was: '', text: 'one two' });
    box.hears();
    time(5000);
    expect([box.area.value, drafts.texts['c1'], said]).toEqual(['Typed one two', 'Typed one two', []]);
    // Drawn again, it's no news.
    box.hears();
    box.is('Typed one');
    time(400);
    expect([box.area.value, drafts.texts['c1'], said.length]).toEqual(['Typed one', 'Typed one', 1]);
    // Deleted: it's gone, and nothing is sent.
    box.is('');
    box.hears();
    box.enter();
    time(5000);
    expect([box.area.value, drafts.texts['c1'], sent]).toEqual(['', '', []]);
  });

  it('a second window on the same chat, which nobody has touched: it shows all there is, and wipes nothing', () => {
    const [a, b] = [panel(), panel()];
    a.type('Typed');
    a.sign({ is: 'asking' });
    a.sign(LISTENS);
    a.words('in part');
    a.closes();
    time(1000);
    drafts.dictated('c1', { was: '', text: 'and late' });
    b.hears();
    time(5000);
    expect([b.area.value, drafts.texts['c1']]).toEqual(['Typed in part and late', 'Typed in part and late']);
    expect(b.area.at).toEqual([22, 22]);
  });

  it('while you’re typing, they wait for a pause, and the word you’re at stays whole', () => {
    const box = panel();
    box.type('we sho');
    drafts.dictated('c1', { was: '', text: 'book the flight' });
    box.hears();
    time(600);
    box.type('uld ');
    expect(box.area.value).toBe('we should ');
    // Saved meanwhile without them: they're main's, and stay.
    time(999);
    expect([box.area.value, drafts.texts['c1']]).toEqual(['we should ', 'we should  book the flight']);
    time(1);
    expect([box.area.value, box.area.at]).toEqual(['we should  book the flight', [10, 10]]);
    box.type('go');
    time(400);
    expect([box.area.value, drafts.texts['c1']]).toEqual(['we should go book the flight', 'we should go book the flight']);
  });

  it('while you’re composing a word, however long that takes', () => {
    const box = panel();
    box.on('compositionstart');
    box.type('に');
    drafts.dictated('c1', { was: '', text: 'late' });
    box.hears();
    time(60_000);
    expect(box.area.value).toBe('に');
    box.type('ほ');
    box.on('compositionend');
    time(999);
    expect(box.area.value).toBe('にほ');
    time(1);
    expect([box.area.value, box.area.at]).toEqual(['にほ late', [2, 2]]);
  });

  it('while you dictate again: after those words', () => {
    const box = panel();
    box.sign({ is: 'asking' });
    drafts.dictated('c1', { was: '', text: 'first' });
    box.hears();
    box.sign(LISTENS);
    box.words('second');
    time(5000);
    expect([box.area.value, drafts.texts['c1']]).toEqual(['', 'second first']);
    box.sign({ is: 'off' });
    expect(box.area.value).toBe('second');
    time(1000);
    expect([box.area.value, drafts.texts['c1']]).toEqual(['second first', 'second first']);
  });

  it('each time words come it says that it has them, once they’re saved, by their number', () => {
    const box = panel();
    const has = shell.has;
    for (const [words, n] of [['one', 1], ['two', 5]] as const) {
      box.sign({ is: 'asking' });
      box.sign(LISTENS);
      box.words(words, 'more', n);
      box.words(' more', 'more', n + 1);
      box.sign({ is: 'off' });
      time(1000);
    }
    expect(has).toEqual([[1, 'one'], [2, 'one more'], [5, 'one more two'], [6, 'one more two more']]);
  });

  it('the panel starts to close: what you’ve just typed is saved then, and not once it has gone', () => {
    const box = panel();
    box.type('Typed');
    expect(drafts.texts['c1']).toBeUndefined();
    box.leaves();
    expect(drafts.texts['c1']).toBe('Typed');
  });

  it('a second window on the same chat that hasn’t heard of them yet: once they’re sent from the first, they don’t come back (Opus’s S1)', () => {
    for (const how of ['dictating', 'composing'] as const) {
      [drafts, sent] = [new Drafts(), []];
      const second = panel();
      if (how === 'dictating') {
        second.sign({ is: 'asking' });
        second.sign(LISTENS);
      } else {
        second.on('compositionstart');
        second.type('x');
      }
      drafts.dictated('c1', { was: '', text: 'said' });
      second.hears();
      const first = panel();
      expect(first.area.value, how).toBe('said');
      first.enter();
      first.hears();
      second.hears();
      expect([sent, drafts.texts['c1']], how).toEqual([['said'], undefined]);
      if (how === 'dictating') {
        second.words('second', 'all');
        second.sign({ is: 'off' });
      } else second.on('compositionend');
      time(5000);
      const left = how === 'dictating' ? 'second' : 'x';
      expect([second.area.value, drafts.texts['c1']], how).toEqual([left, left]);
    }
  });

  it('cancelled just before they come: what main had of it by then isn’t shown', () => {
    const box = panel();
    box.sign({ is: 'asking' });
    box.sign(LISTENS);
    box.words('second');
    held = [];
    box.words('', 'back');
    box.sign({ is: 'off' });
    drafts.dictated('c1', { was: '', text: 'first' });
    box.hears();
    time(0);
    expect([box.area.value, drafts.texts['c1']]).toEqual(['first', 'second first']);
    held.splice(0).forEach(arrives);
    expect(drafts.texts['c1']).toBe('first');
  });

  it('sent in that pause: they weren’t in it, and are next', () => {
    const box = panel();
    box.type('Now this');
    drafts.dictated('c1', { was: '', text: 'late' });
    box.hears();
    box.enter();
    expect([sent, box.area.value, drafts.texts['c1']]).toEqual([['Now this'], '', 'late']);
    box.hears();
    time(1000);
    expect([box.area.value, box.area.at]).toEqual(['late', [4, 4]]);
    box.enter();
    expect([sent, drafts.texts['c1']]).toEqual([['Now this', 'late'], undefined]);
  });

  it('what you typed is on its way as they’re put in: both are there, once', () => {
    const box = panel();
    box.type('Typed');
    held = [];
    time(400);
    drafts.dictated('c1', { was: '', text: 'late' });
    box.hears();
    time(600);
    expect(box.area.value).toBe('Typed late');
    held.splice(0).forEach(arrives);
    held = null;
    expect(drafts.texts['c1']).toBe('Typed late');
    box.type('!');
    time(400);
    expect(drafts.texts['c1']).toBe('Typed! late');
  });

  it('another chat, with words of its own: each once, in its own', () => {
    drafts.dictated('c1', { was: '', text: 'one' });
    drafts.dictated('c2', { was: '', text: 'two' });
    const box = panel();
    expect(box.area.value).toBe('one');
    box.hears({ chat: 'c2' });
    // (Typed at once: those that are there are no news.)
    box.is('two,');
    time(5000);
    expect(box.area.value).toBe('two,');
    drafts.dictated('c2', { was: '', text: 'three' });
    box.hears();
    time(5000);
    box.type('!');
    time(400);
    expect([box.area.value, drafts.texts]).toEqual(['two,! three', { c1: 'one', c2: 'two,! three' }]);
    // A new chat that gets its id with its first message is the same one.
    box.is('');
    box.type('more');
    drafts.moved('c2', 'c3');
    drafts.dictated('c3', { was: '', text: 'four' });
    box.hears({ chat: 'c3', was: 'c2' });
    time(1000);
    expect(box.area.value).toBe('more four');
  });

  it('*Try again* and *Put it in* go where they were: after a failure, with late words after them', () => {
    for (const [before, typed] of [['', ''], ['Say ', 'Say ']] as const) {
      drafts = new Drafts();
      const box = panel();
      if (typed) box.type(typed);
      box.area.focus();
      box.sign({ is: 'asking' });
      box.sign(LISTENS);
      box.words('one two');
      box.sign(FAILED);
      expect(box.area.value).toBe(`${before}one two`);
      drafts.dictated('c1', { was: '', text: 'late' });
      box.hears();
      time(1000);
      expect(box.area.value).toBe(`${before}one two late`);
      box.sign({ is: 'working' });
      box.words(' three');
      box.sign({ is: 'off' });
      expect([box.area.value, drafts.texts['c1']]).toEqual([`${before}one two three late`, `${before}one two three late`]);
      box.closes();
    }
  });

  describe.each([true, false])('the box has the keyboard: %s', (has) => it.each<[string, [number, number], { was: string; text: string }, string, [number, number]]>([
    ['Say one', [0, 3], { was: '', text: 'late' }, 'Say one late', [0, 3]],
    ['Say one', [7, 7], { was: '', text: 'late' }, 'Say one late', [7, 7]],
    ['Say one', [4, 7], { was: '', text: 'late' }, 'Say one late', [4, 7]],
    // In front of a word it would be, with no space.
    ['', [0, 0], { was: '', text: 'late' }, 'late', [4, 4]],
    ['Say thr', [7, 7], { was: 'thr', text: 'three four' }, 'Say three four', [14, 14]],
    ['Say thr', [3, 3], { was: 'thr', text: 'three four' }, 'Say three four', [3, 3]],
  ])('%j with the cursor at %j, and %j comes: it stays, or is after them', (text, at, late, is, then) => {
    const box = panel();
    if (text) box.is(text);
    time(1000);
    box.area[has ? 'focus' : 'blur']();
    box.area.at = [...at];
    drafts.dictated('c1', late);
    box.hears();
    time(0);
    expect([box.area.value, box.area.at, typedIn]).toEqual([is, then, has ? [is.slice(late.was ? 7 : text.length)] : []]);
    // And what's typed next is.
    box.is(`${is}!`);
    box.enter();
    expect([sent, said.filter((action) => action.do !== 'send')]).toEqual([[`${is}!`], text ? [{ do: 'draft', threadId: 'c1', text, late: 0 }] : []]);
  }));
});

describe('what it says, on the screen and to a screen reader', () => {
  const NONE: SpeechModelState = { is: 'none' };
  const [FETCHING, MAKING, READY] = [{ is: 'fetching', have: 1, total: 2 }, { is: 'making', done: 0.9 }, { is: 'ready' }] as const satisfies SpeechModelState[];
  const view = (live: SpeechModelState, after: SpeechModelState = NONE, used: SpeechModelsView['used'] = live.is === 'ready' ? 'live' : after.is === 'ready' ? 'after' : null): SpeechModelsView => ({ states: { live, after }, wants: 'live', used, unwritten: null, writing: null, short: null });
  const [FIRST, SECOND] = ['You can talk now: click the microphone, or hold Ctrl+Shift+D.', 'Chord uses the model you downloaded now.'];
  const come = () => act(async () => void (await Promise.resolve()));
  const tells = () => told.splice(0);

  it('you left the window: said, and again as you’re back, where it can be heard; with another line in its place it isn’t', () => {
    const box = panel();
    const focus = () => act(() => void dom.window.dispatchEvent(new dom.Event('focus') as never));
    box.sign({ is: 'asking' });
    box.sign(LISTENS);
    box.sign({ is: 'working' });
    box.words('one', 'all');
    tells();
    box.sign({ is: 'off', left: true });
    expect([box.line(), tells()]).toEqual(['Stopped when you left this window.', ['Stopped when you left this window.']]);
    focus();
    focus();
    expect(tells()).toEqual(['Stopped when you left this window.']);
    // Gone meanwhile.
    box.sign({ is: 'asking' });
    box.sign({ is: 'off', left: true });
    box.type('x');
    tells();
    focus();
    expect([box.line(), tells()]).toEqual([null, []]);
    box.sign({ is: 'asking' });
    box.sign({ is: 'off', left: true, slow: true });
    expect([box.line(), tells()]).toEqual(['This computer is too slow to show words as you talk.', []]);
  });

  it('the last ten seconds are said once, whatever else changes in them', () => {
    const box = panel();
    box.sign({ is: 'asking' });
    for (const more of [{ seconds: 1 }, { seconds: 111, waits: true }, { seconds: 112 }, { seconds: 113, slow: true }, { seconds: 114 }]) box.sign({ ...LISTENS, ...more });
    expect(tells()).toEqual(['Listening', 'Stops by itself in 10 seconds.']);
    // And the next time again.
    box.sign({ is: 'off' });
    box.sign({ is: 'asking' });
    box.sign({ ...LISTENS, seconds: 115 });
    expect(tells()).toEqual(['Stops by itself in 10 seconds.']);
  });

  it.each<[string, SpeechModelsView | null, SpeechModelsView[], string | null]>([
    ['its last step is the first that’s heard of it', view(MAKING), [view(READY)], FIRST],
    ['of a download, too', view(FETCHING), [view(READY)], FIRST],
    ['the other one, with one here', view(FETCHING, READY), [view(READY, READY)], SECOND],
    ['all of it is heard', null, [view(FETCHING), view(MAKING), view(READY)], FIRST],
    // Its files have their name a moment before that’s said.
    ['it’s used already as it’s still being made', null, [view(MAKING), view(MAKING, NONE, 'live'), view(READY)], FIRST],
    ['it was here already', view(READY), [view(READY)], null],
    ['none is loaded, and nothing is known', null, [view(READY)], null],
  ])('a model comes as the panel has just opened: %s', async (_, now, events, line) => {
    for (const order of ['that first', 'the first event first', 'all of them first']) {
      let answers!: (view: SpeechModelsView | null) => void;
      models = new Promise((done) => (answers = done));
      const box = panel();
      for (const [i, event] of events.entries()) {
        if (i === (order === 'that first' ? 0 : 1)) {
          if (order !== 'all of them first') answers(now);
          await come();
        }
        box.models(event);
      }
      answers(now);
      await come();
      expect([order, box.line(), tells()]).toEqual([order, line, line ? [line === FIRST ? 'You can talk now.' : line] : []]);
      box.closes();
    }
  });

  it('what main had as the panel opened comes last of all, with the line put away by then: it isn’t there again', async () => {
    let answers!: (view: SpeechModelsView) => void;
    models = new Promise((done) => (answers = done));
    const box = panel();
    box.models(view(MAKING));
    box.models(view(READY));
    expect(box.line()).toBe(FIRST);
    box.type('x');
    tells();
    answers(view(FETCHING));
    await come();
    expect([box.line(), tells()]).toEqual([null, []]);
  });

  it('it comes while something else is shown: that isn’t said either, then or later', async () => {
    for (const [sign, after] of [[LISTENS, null], [{ is: 'off', left: true }, 'Stopped when you left this window.'], [FAILED, null]] as const) {
      const box = panel();
      box.models(view(MAKING, READY));
      box.sign({ is: 'asking' });
      box.sign(sign);
      tells();
      box.models(view(READY, READY));
      await come();
      expect([box.line(), tells()]).toEqual([after, []]);
      box.sign({ is: 'asking' });
      box.sign({ is: 'off' });
      expect([box.line(), tells()]).toEqual([null, []]);
      box.closes();
    }
  });

  it('you can talk, till no model is here any more, or the card is there', async () => {
    const box = panel();
    const here = () => {
      box.models(view(MAKING));
      box.models(view(READY));
      expect(box.line()).toBe(FIRST);
    };
    here();
    box.models(view(NONE));
    expect(box.line()).toBe(null);
    // Its folder was deleted by hand: only the press finds out.
    here();
    answer = 'model';
    await box.microphone();
    await come();
    expect(box.line()).toBe(null);
  });
});
