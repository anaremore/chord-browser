/**
 * A chat's unsent text, which its box and main both have, in random orders (sim-kit.ts): you type, delete, talk, leave, come back and send, words are written
 * down after you left, and what either side says is on its way for a while. Main's own (assistant/drafts.ts) and the box's own (late-words.ts, live-words.ts)
 * play their parts. Every word that's typed or said is there once, in the order it was said, unless you deleted it; nothing deleted or sent comes back.
 */
import { expect, it, vi } from 'vitest';
import { Drafts } from '../../src/main/assistant/drafts';
import { takeIn } from '../../src/renderer/shell/late-words';
import { listening, said, saidAt, withWords, type LiveWords } from '../../src/renderer/shell/live-words';
import { forSeeds, invariant, type Sim } from './sim-kit';

interface Talk {
  /** All of it, as it's written down in the end. */
  words: string[];
  /** How many have come as you talk. */
  came: number;
  /** You've changed or sent what came of it since you left: the rest may not be put in. */
  touched: boolean;
  over: boolean;
}

async function run(sim: Sim): Promise<void> {
  const { rng } = sim;
  const drafts = new Drafts();
  const key = 'c1';
  let count = 0;
  const word = (what: string) => `${what}${++count}`;
  const typed = new Set<string>();
  const deleted = new Set<string>();
  const sent: string[] = [];
  const talks: Talk[] = [];
  /** Left, and written down some time after. */
  const away: { talk: Talk; was: string; at: ReturnType<Drafts['saidIn']> }[] = [];

  /** The message box, while the panel is open. */
  let box: { area: HTMLTextAreaElement; seen: number; dirty: boolean; live: LiveWords | null; talk: Talk | null } | null = null;
  const area = (value: string) => ({ value, selectionStart: value.length, selectionEnd: value.length, scrollTop: 0, setSelectionRange(from: number, to: number) { Object.assign(this, { selectionStart: from, selectionEnd: to }); } }) as unknown as HTMLTextAreaElement;
  const save = () => {
    if (box?.dirty) drafts.keep(key, box.area.value, box.seen);
    if (box) box.dirty = false;
  };
  /** Between two words, or at either end. */
  const gap = (text: string) => rng.pick([0, text.length, ...[...text.matchAll(/ /g)].map(({ index }) => index)]);
  /** What came before you left isn't there as it was any more. Also for those that are written down, and on their way to the box. */
  const touch = (text: string) => {
    const coming = drafts.lateIn(key).filter(({ n }) => n > (box?.seen ?? 0)).map((words) => ({ was: words.was, talk: talks.find((talk) => words.text.startsWith(talk.words[0]!))! }));
    for (const { talk, was } of [...away, ...coming]) if (was && !text.includes(was)) talk.touched = true;
  };
  const ops: Record<string, () => void> = {
    type: () => {
      if (!box || box.live) return;
      const { value } = box.area;
      const at = gap(value);
      const now = word('t');
      typed.add(now);
      box.area.value = at === 0 ? `${now}${value && ' '}${value}` : `${value.slice(0, at)} ${now}${value.slice(at)}`;
      box.area.setSelectionRange(at, at);
      box.dirty = true;
      touch(box.area.value);
      sim.log(`type: ${box.area.value}`);
    },
    'delete a word': () => {
      const words = box && !box.live ? box.area.value.split(' ').filter(Boolean) : [];
      if (!box || words.length === 0) return;
      const [gone] = words.splice(rng.int(words.length), 1);
      deleted.add(gone!);
      box.area.value = words.join(' ');
      box.dirty = true;
      touch(box.area.value);
      sim.log(`delete ${gone}: ${box.area.value}`);
    },
    'it’s saved': save,
    talk: () => {
      if (!box || box.live) return;
      const at = gap(box.area.value);
      const n = talks.length;
      box.talk = { words: Array.from({ length: 1 + rng.int(4) }, (_, i) => `s${n}.${i}`), came: 0, touched: false, over: false };
      talks.push(box.talk);
      box.live = listening(key, box.area.value, at, at);
      sim.log(`talk ${n} at ${at} of ${JSON.stringify(box.area.value)}`);
    },
    'words come': () => {
      if (!box?.live || !box.talk || box.talk.came === box.talk.words.length) return;
      box.live = said(box.live, `${box.talk.came ? ' ' : ''}${box.talk.words[box.talk.came++]}`);
      box.dirty = false;
      drafts.keep(key, withWords(box.live), box.seen, saidAt(box.live));
      touch(withWords(box.live));
      sim.log(`came: ${withWords(box.live)}`);
    },
    done: () => {
      if (!box?.live || !box.talk) return;
      const all = said({ ...box.live, words: '' }, box.talk.words.join(' '));
      box.area.value = withWords(all);
      box.talk.over = true;
      box.live = box.talk = null;
      box.dirty = true;
      save();
      touch(box.area.value);
      sim.log(`done: ${box.area.value}`);
    },
    'the panel closes': () => {
      if (!box) return;
      const { live, talk } = box;
      if (live && talk) {
        const was = talk.words.slice(0, talk.came).join(' ');
        away.push({ talk, was, at: was ? drafts.saidIn(key) : null });
      }
      save();
      box = null;
      sim.log(`closed: ${drafts.texts[key]}`);
    },
    'the panel opens': () => {
      if (box) return;
      box = { area: area(drafts.texts[key] ?? ''), seen: drafts.lateIn(key).at(-1)?.n ?? 0, dirty: false, live: null, talk: null };
      sim.log(`opened: ${box.area.value}`);
    },
    'it’s written down': () => {
      const next = away.shift();
      if (!next) return;
      const { talk, was, at } = next;
      talk.over = true;
      drafts.dictated(key, { was, text: talk.words.join(' '), period: false, at });
      sim.log(`written down: ${talk.words.join(' ')}, in place of ${JSON.stringify(was)}: ${drafts.texts[key]}`);
    },
    'the box hears of it': () => {
      if (!box || box.live) return;
      const { seen } = box;
      const news = drafts.lateIn(key).filter(({ n }) => n > seen);
      if (news.length === 0) return;
      takeIn(box.area, news);
      box.seen = news.at(-1)!.n;
      box.dirty = true;
      save();
      invariant(drafts.texts[key] === box.area.value, `the box has “${box.area.value}”, and main “${drafts.texts[key]}”`);
      sim.log(`heard: ${box.area.value}`);
    },
    send: () => {
      if (!box || box.live || !box.area.value || !rng.chance(0.4)) return;
      sent.push(box.area.value);
      drafts.send(key, box.seen);
      touch('');
      box.area.value = '';
      box.dirty = false;
      sim.log(`sent: ${sent.at(-1)}`);
    },
  };
  const names = Object.keys(ops);
  for (let i = 0; i < 60; i++) ops[rng.chance(0.3) ? 'words come' : rng.pick(names)]!();
  // All of it comes to an end.
  ops['done']!();
  while (away.length > 0) ops['it’s written down']!();
  ops['the panel opens']!();
  ops['the box hears of it']!();
  save();
  const text = box!.area.value;
  invariant((drafts.texts[key] ?? '') === text, `in the end the box has “${text}”, and main “${drafts.texts[key]}”`);
  const all = [...sent, text].join(' ').split(/\s+/).filter(Boolean);
  const times = (what: string) => all.filter((one) => one === what).length;
  for (const what of typed) invariant(times(what) === (deleted.has(what) ? 0 : 1), `${what} was typed${deleted.has(what) ? ' and deleted' : ''}, and is there ${times(what)} times: ${all.join(' ')}`);
  for (const talk of talks) {
    for (const what of talk.words) {
      invariant(times(what) <= (deleted.has(what) ? 0 : 1), `${what} was said${deleted.has(what) ? ' and deleted' : ''}, and is there ${times(what)} times: ${all.join(' ')}`);
      invariant(talk.touched || deleted.has(what) || times(what) === 1, `${what} was said, and isn’t there: ${all.join(' ')}`);
    }
    const order = talk.words.map((what) => all.indexOf(what)).filter((at) => at >= 0);
    invariant(order.every((at, i) => i === 0 || at > order[i - 1]!), `said in another order: ${all.join(' ')}`);
  }
}

it('2,000 seeds', { timeout: 60_000 }, async () => {
  await forSeeds(2000, run);
  expect(vi.isFakeTimers()).toBe(false);
});
