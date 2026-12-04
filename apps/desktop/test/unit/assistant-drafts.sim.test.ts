/**
 * The chats' unsent texts, in random orders (sim-kit.ts): two chats and two windows, where you type by the letter, delete, talk, stop, send, leave a
 * chat and come back, and words are written down after you left. What a window and main say to each other is on its way for as long as it likes, each
 * way in order. Main's own part is assistant/drafts.ts, and the box's is live-words.ts. The words are few, so they're there many times.
 *
 * *New chat* is there too: it has no id till its first message, and has another running name each time you press it, and one text.
 *
 * You use one window at a time, and the other shows a chat too. It may send what's only words that came late, while this one dictates or is typed in. Every word that's typed or said is in what was sent or is left, as often as it was typed or
 * said and not deleted, and whole; and a window that only hears of something never saves.
 */
import { expect, it, vi } from 'vitest';
import { withLate } from '@chord/core';
import { Drafts } from '../../src/main/assistant/drafts';
import { boxFor, caughtUp, listening, said, stays, withWords, type Box, type LiveWords } from '../../src/renderer/shell/live-words';
import { forSeeds, invariant, type Sim } from './sim-kit';

type View = Parameters<typeof boxFor>[0] & { was: string | null };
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
  /** Dictate was pressed, and the box hasn't heard back. */
  asked: boolean;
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
  const all: Record<string, Map<string, number>> = {};
  const sent: Record<string, string[]> = {};
  /** A chat by what it's first called: a new one gets an id later. */
  const first = (chat: string) => chat.replace('id:', 'new:');
  const counts = (chat: string, word: string, by: number) => {
    const words = (all[first(chat)] ??= new Map());
    words.set(word, (words.get(word) ?? 0) + by);
  };
  const sends = (chat: string, text: string) => void (sent[first(chat)] ??= []).push(text);
  /** The chord's new chat, and the ids the ones before it got: main's part, as assistant/service.ts does it. */
  let fresh = 0;
  const became = new Map<string, string>();
  const keyOf = (chat: string) => (chat.startsWith('new:') ? (became.get(chat) ?? 'fresh') : chat);
  let named = 0;
  const names = new Map<string, string>();
  const nameOf = (chat: string, anew = false) => {
    if (anew || !names.has(chat)) {
      names.set(chat, `name ${++named}`);
      drafts.called(names.get(chat)!, keyOf(chat));
    }
    return names.get(chat)!;
  };
  const windows = [0, 1].map((): Window => ({ toMain: [], toBox: [], chat: null, box: null, view: null, at: 0, on: false, live: null, unsaved: null, asked: false, ending: false, dead: false, going: false, keys: null }));
  /** The one you use. */
  let mine = windows[0]!;
  const name = (w: Window) => `w${windows.indexOf(w)}`;

  // Main's part.
  /** `saved`: how many of its words the box has said it has. */
  let talk: { window: Window; chat: string; name: string; words: string[]; put: number; saved: number } | null = null;
  const away: { chat: string; name: string; words: string[] }[] = [];
  const push = (w: Window) => {
    const { chat } = w;
    const view = chat && { chat: became.get(chat) ?? chat, was: became.has(chat) ? chat : null, draft: drafts.texts[keyOf(chat)] ?? '', late: drafts.lateIn(keyOf(chat)) };
    w.toBox.push(() => draw(w, view || null));
  };
  const shows = (w: Window, chat: string | null, anew = false) => {
    const name = chat && nameOf(chat, anew);
    if (talk?.window === w && talk.name !== name) {
      const { put } = talk;
      away.push({ chat: talk.chat, name: talk.name, words: talk.words.slice(put) });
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
    w.unsaved = () => drafts.keep(keyOf(chat), text, late);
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
    // It got its id: the same box.
    if (view && w.box && view.was === w.box.chat) {
      w.box = { ...w.box, chat: view.chat };
      if (w.live) w.live = { ...w.live, chat: view.chat };
    }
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
  /** A message has come to main. A new chat's first gives it its id. */
  const goes = (chat: string, late: number) => {
    drafts.send(keyOf(chat), late);
    if (keyOf(chat) !== 'fresh') return;
    const id = `id:${fresh++}`;
    sim.log(`main: ${chat} is ${id}`);
    became.set(chat, id);
    drafts.moved('fresh', id);
    for (const w of windows) if (w.chat === chat) push(w);
  };
  const ops: Record<string, () => void> = {
    'the other window sends what came late, and you go on here': () => {
      const w = mine;
      if (!w.box || w.keys || w.going || w.dead || w.toMain.length + w.toBox.length > 0 || w.chat !== first(w.box.chat)) return;
      const key = keyOf(w.chat);
      const text = drafts.texts[key];
      // Nothing of it is this box's own.
      const news = drafts.lateIn(key).filter(({ n }) => n > w.box!.late);
      if (!text || text !== news.reduce(withLate, '')) return;
      const other = windows.find((one) => one !== w)!;
      other.toBox = [];
      other.toMain = [];
      other.going = other.on = false;
      [other.unsaved, other.live, other.chat] = [null, null, w.chat];
      other.box = { ...boxFor({ chat: became.get(w.chat) ?? w.chat, draft: text, late: drafts.lateIn(key) }), text: '', yours: true };
      sim.log(`${name(other)} sends: ${text}`);
      sends(w.chat, text);
      goes(w.chat, other.box.late);
      for (const one of windows) push(one);
      // It hears at once: what it shows in that moment can be sent twice, as ever.
      while (w.toBox.length > 0) w.toBox.shift()!();
    },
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
      if (!ready() || mine.asked) return;
      const w = mine;
      w.asked = true;
      says(() => {
        if (talk || !w.chat) return void (w.asked = false);
        talk = { window: w, chat: w.chat, name: nameOf(w.chat), words: words(), put: 0, saved: 0 };
        for (const word of talk.words) counts(talk.chat, word, 1);
        sim.log(`main: ${name(w)} talks in ${w.chat}: ${talk.words.join(' ')}`);
        w.toBox.push(() => {
          typed(w);
          [w.on, w.asked] = [true, false];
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
      if (!mine.on || mine.ending || !rng.chance(0.3)) return;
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
      if (!mine.on || mine.ending || !rng.chance(0.2)) return;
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
          away.push({ chat: talk.chat, name: talk.name, words: talk.words.slice(talk.saved) });
          talk = null;
        }
        [w.toBox, w.dead, w.asked] = [[], false, false];
        shows(w, null);
      });
    },
    'another chat, or none': () => {
      // Often back to where words are still on their way.
      const chat = away.length > 0 && rng.chance(0.5) ? rng.pick(away).chat : rng.pick(['c1', 'c2', `new:${rng.int(fresh + 1)}`, `new:${fresh}`, null]);
      if (mine.keys || mine.going || chat === (mine.box && first(mine.box.chat)) || !rng.chance(0.4)) return;
      const w = mine;
      w.going = true;
      // (It saves as it starts to close.)
      save(w);
      sim.log(`${name(w)} goes to ${chat}`);
      says(() => shows(w, chat));
    },
    'you close it as you talk': () => {
      if (!mine.on || mine.ending || mine.going) return;
      const w = mine;
      w.going = true;
      save(w);
      sim.log(`${name(w)} closes`);
      says(() => shows(w, null));
    },
    'you’re back before it’s written down': () => {
      const w = mine;
      if (w.box || w.going || w.dead || away.length === 0 || w.toMain.length + w.toBox.length > 0) return;
      const { chat } = rng.pick(away);
      w.going = true;
      sim.log(`${name(w)} is back in ${chat}`);
      says(() => shows(w, chat));
    },
    'New chat': () => {
      if (mine.keys || mine.going || !mine.box || !rng.chance(0.3)) return;
      const w = mine;
      // In one it's the same box.
      const same = w.box!.chat === `new:${fresh}`;
      w.going = true;
      save(w);
      sim.log(`${name(w)}: New chat`);
      says(() => {
        shows(w, `new:${fresh}`, true);
        if (same) w.toBox.push(() => void (w.going = false));
      });
    },
    send: () => {
      if (!ready() || !mine.box!.text.trim() || !rng.chance(0.4)) return;
      const { chat, text, late } = mine.box!;
      sends(chat, text);
      mine.unsaved = null;
      mine.box = { ...mine.box!, text: '', yours: true };
      mine.at = 0;
      sim.log(`${name(mine)} sends: ${text}`);
      says(() => goes(chat, late));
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
      const key = drafts.keyOf(next.name)!;
      sim.log(`written down for ${next.name}, ${key}: ${next.words.join(' ')}`);
      if (next.words.length > 0) invariant(drafts.dictated(key, { was: '', text: next.words.join(' ') }), 'there’s room');
      for (const w of windows) if (w.chat && keyOf(w.chat) === key) push(w);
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
  const each = Object.keys(ops);
  for (let i = 0; i < 120; i++) {
    // (It seldom can.)
    if (rng.chance(0.3)) ops['the other window sends what came late, and you go on here']!();
    if (rng.chance(0.5)) arrives();
    else ops[rng.chance(0.2) ? 'words come' : rng.chance(0.3) ? 'key' : rng.pick(each)]!();
  }
  // All of it comes to an end, and you're back in each chat.
  const rest = () => {
    while (mine.keys && mine.box && !mine.on) type();
    while (arrives());
    while (away.length > 0) ops['it’s written down']!();
    while (arrives());
  };
  rest();
  for (const chat of ['c1', 'c2', ...Array.from({ length: fresh + 1 }, (_, i) => `new:${i}`)]) {
    for (const to of [null, chat]) {
      save(mine);
      says(() => shows(mine, to));
      rest();
    }
    hear(mine);
    const text = drafts.texts[keyOf(chat)] ?? '';
    const had = sent[chat] ?? [];
    const words = all[chat] ?? new Map<string, number>();
    invariant(mine.box!.text === text, `in the end the box has ${JSON.stringify(mine.box!.text)}, and main ${JSON.stringify(text)}`);
    const there = count([...had, text].join(' '));
    for (const word of new Set([...there.keys(), ...words.keys()])) invariant((there.get(word) ?? 0) === (words.get(word) ?? 0), `${chat} has “${word}” ${there.get(word) ?? 0} times, not ${words.get(word) ?? 0}: ${JSON.stringify(had)}, ${JSON.stringify(text)}`);
  }
}

it('2,000 seeds', { timeout: 60_000 }, async () => {
  await forSeeds(2000, run);
  expect(vi.isFakeTimers()).toBe(false);
});
