/**
 * The chats' unsent texts, in random orders (sim-kit.ts): two chats and two windows, where you type by the letter, delete, talk, stop, send, leave a
 * chat and come back, and words are written down after you left. What a window and main say to each other is on its way for as long as it likes, each
 * way in order. Main's own part is assistant/drafts.ts, and the box's is live-words.ts. The words are few, so they're there many times.
 *
 * You use one window at a time, and the other shows a chat too. Every word that's typed or said is in what was sent or is left, as often as it was typed or
 * said and not deleted, and whole; and a window that only hears of something never saves.
 */
import { expect, it, vi } from 'vitest';
import { Drafts } from '../../src/main/assistant/drafts';
import { boxFor, caughtUp, listening, said, stays, withWords, type Box, type LiveWords } from '../../src/renderer/shell/live-words';
import { forSeeds, invariant, type Sim } from './sim-kit';

type View = Parameters<typeof boxFor>[0];
interface Window {
  /** What it said to main, and main to it, and hasn't come. */
  toMain: (() => void)[];
  toBox: (() => void)[];
  /** What main shows in it. */
  chat: string | null;
  /** The panel, as it's drawn. */
  box: Box | null;
  view: View | null;
  at: number;
  /** It's dictating, so it isn't typed in. */
  on: boolean;
  live: LiveWords | null;
  unsaved: (() => void) | null;
  /** Done or Esc was pressed, and the box hasn't heard back. */
  ending: boolean;
  /** It's gone, and main hasn't heard: what comes there is nobody's. */
  dead: boolean;
  /** You've asked for another chat, and don't see it yet. */
  going: boolean;
  /** What's still to be typed of a word. */
  keys: string[] | null;
}

const WORDS = ['to', 'so', 'it', 'a'];
const count = (text: string) => {
  const all = new Map<string, number>();
  for (const word of text.split(/\s+/).filter(Boolean)) all.set(word, (all.get(word) ?? 0) + 1);
  return all;
};

async function run(sim: Sim): Promise<void> {
  const { rng } = sim;
  const drafts = new Drafts();
  const words = () => Array.from({ length: 1 + rng.int(4) }, () => rng.pick(WORDS));
  /** How often each word is to be there. */
  const all: Record<string, Map<string, number>> = { c1: new Map(), c2: new Map() };
  const counts = (chat: string, word: string, by: number) => all[chat]!.set(word, (all[chat]!.get(word) ?? 0) + by);
  const sent: Record<string, string[]> = { c1: [], c2: [] };
  const windows = [0, 1].map((): Window => ({ toMain: [], toBox: [], chat: null, box: null, view: null, at: 0, on: false, live: null, unsaved: null, ending: false, dead: false, going: false, keys: null }));
  /** The one you use. */
  let mine = windows[0]!;
  const name = (w: Window) => `w${windows.indexOf(w)}`;

  // Main's part.
  /** `saved`: how many of its words the box has said it has. */
  let talk: { window: Window; chat: string; words: string[]; put: number; saved: number } | null = null;
  const away: { chat: string; words: string[] }[] = [];
  const push = (w: Window) => {
    const view = w.chat && { chat: w.chat, draft: drafts.texts[w.chat] ?? '', late: drafts.lateIn(w.chat) };
    w.toBox.push(() => draw(w, view || null));
  };
  const shows = (w: Window, chat: string | null) => {
    if (talk?.window === w && talk.chat !== chat) {
      const { put } = talk;
      away.push({ chat: talk.chat, words: talk.words.slice(put) });
      w.toBox.push(() => over(w));
      talk = null;
    }
    w.chat = chat;
    push(w);
  };

  // The window's part, as Assistant.tsx, Dictate.tsx and late-words.ts do it.
  const save = (w: Window) => {
    const { unsaved } = w;
    w.unsaved = null;
    if (unsaved) w.toMain.push(unsaved);
  };
  const keep = (w: Window, text: string) => {
    const { chat, late } = w.box!;
    invariant(w === mine, 'a window nobody uses saves');
    w.unsaved = () => drafts.keep(chat, text, late);
  };
  const is = (w: Window, text: string, at: number) => {
    w.box = { ...w.box!, text, yours: true };
    w.at = at;
    keep(w, text);
  };
  const over = (w: Window) => {
    const { live } = w;
    [w.on, w.live] = [false, null];
    if (!live?.words || !w.box) return;
    is(w, withWords(live), live.before.length + live.words.length);
    save(w);
  };
  /** The word you're at is there before the box is another's. */
  const typed = (w: Window) => {
    while (w === mine && w.keys) type();
  };
  const draw = (w: Window, view: View | null) => {
    w.view = view;
    if (view?.chat !== w.box?.chat) {
      typed(w);
      save(w);
      w.going = false;
      w.box = view && boxFor(view);
      [w.at, w.live] = [w.box?.text.length ?? 0, null];
      return;
    }
    if (!w.on && rng.chance(0.5)) hear(w);
  };
  const hear = (w: Window) => {
    const next = w.box && w.view && !w.on && caughtUp(w.box, w.view);
    if (!next) return;
    const { text } = w.box!;
    w.box = next;
    if (!stays(w.at, text, next.text)) w.at = next.text.length;
    sim.log(`${name(w)} heard: ${JSON.stringify(next.text)}, at ${w.at}`);
  };

  /** You can do something in the box. */
  const ready = () => mine.box !== null && !mine.on && mine.keys === null;
  const gaps = (text: string) => [0, text.length, ...[...text.matchAll(/ /g)].map(({ index }) => index)];
  const type = () => {
    const { box, keys, at } = mine;
    if (!box || !keys || mine.on) return;
    // As you see it when you begin.
    if (keys.length > 0 && keys[0] === '') {
      keys.shift();
      if (/\S$/.test(box.text.slice(0, at))) keys.unshift(' ');
      if (/^\S/.test(box.text.slice(at))) keys.push(' ');
    }
    const key = keys.shift()!;
    is(mine, box.text.slice(0, at) + key + box.text.slice(at), at + 1);
    if (keys.length === 0) mine.keys = null;
    sim.log(`${name(mine)} types: ${JSON.stringify(mine.box!.text)}`);
  };
  const says = (what: () => void) => {
    const w = mine;
    w.toMain.push(what);
  };
  const ops: Record<string, () => void> = {
    'a word': () => {
      if (!ready()) return;
      const word = rng.pick(WORDS);
      counts(mine.box!.chat, word, 1);
      mine.at = rng.pick(gaps(mine.box!.text));
      mine.keys = ['', ...word];
      type();
    },
    key: type,
    'delete a word': () => {
      if (!ready()) return;
      const { text, chat } = mine.box!;
      const found = [...text.matchAll(/\S+\s?/g)];
      if (found.length === 0) return;
      const { 0: gone, index } = rng.pick(found);
      counts(chat, gone.trim(), -1);
      is(mine, text.slice(0, index) + text.slice(index + gone.length), index);
      sim.log(`${name(mine)} deletes ${gone}: ${JSON.stringify(mine.box!.text)}`);
    },
    'it’s saved': () => save(mine),
    'it hears of it': () => hear(rng.pick(windows)),
    talk: () => {
      if (!ready()) return;
      const w = mine;
      says(() => {
        if (talk || !w.chat) return;
        talk = { window: w, chat: w.chat, words: words(), put: 0, saved: 0 };
        for (const word of talk.words) counts(talk.chat, word, 1);
        sim.log(`main: ${name(w)} talks in ${w.chat}: ${talk.words.join(' ')}`);
        w.toBox.push(() => {
          typed(w);
          w.on = true;
        });
      });
    },
    'words come': () => {
      if (!talk || talk.put === talk.words.length) return;
      const { window: w, put } = talk;
      const word = talk.words[talk.put++]!;
      w.toBox.push(() => {
        w.live = said(w.live ?? listening(w.box!.chat, w.box!.text, w.at, w.at), put ? ` ${word}` : word);
        w.box = { ...w.box!, yours: true };
        keep(w, withWords(w.live));
        save(w);
        const now = talk;
        w.toMain.push(() => {
          if (now && talk === now) now.saved = put + 1;
        });
        sim.log(`${name(w)} shows: ${withWords(w.live)}`);
      });
    },
    done: () => {
      if (!mine.on || !rng.chance(0.3)) return;
      const w = mine;
      w.ending = true;
      says(() => {
        if (talk?.window !== w) return void (w.ending = false);
        while (talk.put < talk.words.length) ops['words come']!();
        talk = null;
        w.toBox.push(() => {
          w.ending = false;
          over(w);
        });
      });
    },
    cancel: () => {
      if (!mine.on || !rng.chance(0.2)) return;
      const w = mine;
      w.ending = true;
      says(() => {
        if (talk?.window !== w) return void (w.ending = false);
        for (const word of talk.words) counts(talk.chat, word, -1);
        const { put } = talk;
        talk = null;
        w.toBox.push(() => {
          w.ending = false;
          if (put) keep(w, w.box!.text);
          save(w);
          [w.live, w.on] = [null, false];
        });
      });
    },
    'its window goes, with what’s on its way there': () => {
      // Not looked at: Done or Esc is on its way. The last words go with the window then, or what you cancelled stays. (What you've typed and isn't saved goes, as ever.)
      if (mine.ending || mine.keys || mine.going || mine.unsaved || !mine.box || !rng.chance(0.2)) return;
      const w = mine;
      sim.log(`${name(w)} is gone, ${w.toBox.length} on their way there`);
      [w.dead, w.box, w.view, w.on, w.live] = [true, null, null, false, null];
      // What it had said comes first.
      says(() => {
        if (talk?.window === w) {
          away.push({ chat: talk.chat, words: talk.words.slice(talk.saved) });
          talk = null;
        }
        [w.toBox, w.dead] = [[], false];
        shows(w, null);
      });
    },
    'another chat, or none': () => {
      const chat = rng.pick(['c1', 'c2', null]);
      if (mine.keys || mine.going || chat === (mine.box?.chat ?? null) || !rng.chance(0.4)) return;
      const w = mine;
      w.going = true;
      // (It saves as it starts to close.)
      save(w);
      sim.log(`${name(w)} goes to ${chat}`);
      says(() => shows(w, chat));
    },
    send: () => {
      if (!ready() || !mine.box!.text.trim() || !rng.chance(0.4)) return;
      const { chat, text, late } = mine.box!;
      sent[chat]!.push(text);
      mine.unsaved = null;
      mine.box = { ...mine.box!, text: '', yours: true };
      mine.at = 0;
      sim.log(`${name(mine)} sends: ${text}`);
      says(() => drafts.send(chat, late));
    },
    'the other window': () => {
      if (!rng.chance(0.2) || talk || mine.keys || mine.on || mine.unsaved || windows.some((w) => w.toMain.length + w.toBox.length > 0)) return;
      mine = windows.find((w) => w !== mine)!;
      sim.log(`now ${name(mine)}`);
      // You open it anew there: a box that was left open has what it had then.
      shows(mine, null);
      while (arrives());
    },
    'it’s written down': () => {
      const next = away.shift();
      if (!next) return;
      sim.log(`written down for ${next.chat}: ${next.words.join(' ')}`);
      if (next.words.length > 0) invariant(drafts.dictated(next.chat, { was: '', text: next.words.join(' ') }), 'there’s room');
      for (const w of windows) if (w.chat === next.chat) push(w);
    },
    'it’s drawn again': () => push(rng.pick(windows)),
  };
  const arrives = () => {
    for (const w of windows) if (w.dead) w.toBox = [];
    const ways = windows.flatMap((w) => [w.toMain, w.toBox]).filter((way) => way.length > 0);
    if (ways.length === 0) return false;
    rng.pick(ways).shift()!();
    return true;
  };
  for (const w of windows) shows(w, 'c1');
  const names = Object.keys(ops);
  for (let i = 0; i < 120; i++) {
    if (rng.chance(0.5)) arrives();
    else ops[rng.chance(0.2) ? 'words come' : rng.chance(0.3) ? 'key' : rng.pick(names)]!();
  }
  // All of it comes to an end, and you're back in each chat.
  const rest = () => {
    while (mine.keys && mine.box && !mine.on) type();
    while (arrives());
    while (away.length > 0) ops['it’s written down']!();
    while (arrives());
  };
  rest();
  for (const chat of ['c1', 'c2']) {
    for (const to of [null, chat]) {
      save(mine);
      says(() => shows(mine, to));
      rest();
    }
    hear(mine);
    const text = drafts.texts[chat] ?? '';
    invariant(mine.box!.text === text, `in the end the box has ${JSON.stringify(mine.box!.text)}, and main ${JSON.stringify(text)}`);
    const there = count([...sent[chat]!, text].join(' '));
    for (const word of new Set([...there.keys(), ...all[chat]!.keys()])) invariant((there.get(word) ?? 0) === (all[chat]!.get(word) ?? 0), `${chat} has “${word}” ${there.get(word) ?? 0} times, not ${all[chat]!.get(word) ?? 0}: ${JSON.stringify(sent[chat])}, ${JSON.stringify(text)}`);
  }
}

it('2,000 seeds', { timeout: 60_000 }, async () => {
  await forSeeds(2000, run);
  expect(vi.isFakeTimers()).toBe(false);
});
