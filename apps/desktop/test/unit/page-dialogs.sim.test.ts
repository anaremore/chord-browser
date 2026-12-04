/**
 * Page dialogs in random orders (main/page-dialogs.ts, sim-kit.ts): pages and their frames ask, frames go with no word of
 * it, tabs navigate, crash and close, the assistant's catch comes and goes, you answer the card you see (or one just
 * gone), and Chord's own alert runs late, or can't. Held after every step:
 *
 * - **A frame that's gone is never answered** (#738: with a debugger there, Chord's main process ends).
 * - No question is answered twice, and only the one the card shows hears your OK.
 * - The card shows the oldest question waiting, and none when nothing waits.
 *
 * And once it all settles: every question whose frame is there was answered, unless it's waiting for you; and Chromium
 * counts none open that nobody can answer.
 */
import { EventEmitter } from 'node:events';
import { expect, it } from 'vitest';
import { CARD_KEPT_MS, LOOK_MS, PageDialogs, type DialogCard, type PageDialogDeps } from '../../src/main/page-dialogs';
import { forSeeds, type Sim } from './sim-kit';

interface Frame {
  id: number;
  here: boolean;
  parent: object | null;
}
interface Question {
  frame: Frame;
  said: string;
  answers: { ok: boolean; text: string }[];
}

class Page extends EventEmitter {
  destroyed = false;
  frames: Frame[] = [];
  questions: Question[] = [];
  /** As Chromium has it: a question is open until any question's answer. */
  countsOpen = false;
  isDestroyed() {
    return this.destroyed;
  }
}

async function run(sim: Sim) {
  const { rng } = sim;
  let nextFrame = 1;
  let said = 0;
  const frames = new Map<number, Frame>();
  const catching = new WeakSet<object>();
  const cards = new Map<Page, { shows: boolean; closed: boolean }>();
  const asking = new Map<Page, boolean>();
  const stuck: Page[] = [];
  const make = (parent: object | null): Frame => {
    const frame = { id: nextFrame++, here: true, parent };
    frames.set(frame.id, frame);
    return frame;
  };
  const gone = (frame: Frame) => {
    frame.here = false;
    frames.delete(frame.id);
  };

  /** A question, as Electron hands it over. */
  const ask = (page: Page, frame: Frame, message: string): Question => {
    const question: Question = { frame, said: message, answers: [] };
    page.questions.push(question);
    page.countsOpen = true;
    page.emit(
      '-run-dialog',
      { frame: { origin: 'https://a.example', processId: 1, routingId: frame.id, parent: frame.parent }, dialogType: rng.pick(['alert', 'confirm', 'prompt']), messageText: message, defaultPromptText: '' },
      (...answer: [boolean, string]) => {
        expect(answer, `${message} is answered in both parts`).toHaveLength(2);
        expect(frame.here, `${message}: its frame is gone, and it’s answered`).toBe(true);
        expect(question.answers, `${message} is answered once`).toHaveLength(0);
        question.answers.push({ ok: answer[0], text: answer[1] });
        page.countsOpen = false;
      },
    );
    return question;
  };

  const deps: PageDialogDeps = {
    card: (contents) => {
      const page = contents as unknown as Page;
      const card = { shows: false, closed: false };
      cards.set(page, card);
      return {
        update: () => {
          const now = dialogs.current(contents);
          // The card draws it a moment later, if it's still the one.
          if (now) setTimeout(() => dialogs.drawn(contents, now.id), rng.latency(150));
        },
        show: () => void (card.shows = true),
        hide: () => void (card.shows = false),
        close: () => void ((card.shows = false), (card.closed = true)),
      } satisfies DialogCard;
    },
    quiet: (contents) => catching.has(contents),
    changed: (contents, on) => void asking.set(contents as unknown as Page, on),
    frameHere: (_process, id) => frames.has(id),
    run: (contents, code) =>
      new Promise((done, failed) => {
        const page = contents as unknown as Page;
        const top = page.frames[0]!;
        const runs = () => {
          // A page that crashed may never say.
          if (page.destroyed || !top.here) return void (rng.chance(0.5) && failed(new Error('gone')));
          // A page whose own question is up runs nothing till it's answered.
          if (page.questions.some((q) => q.frame === top && q.answers.length === 0)) return void setTimeout(runs, 20);
          ask(page, top, JSON.parse(/^alert\((.*)\)$/.exec(code)![1]!) as string);
          done(undefined);
        };
        // Busy for a while, or it can't (it was only just coming).
        if (rng.chance(0.1)) setTimeout(() => failed(new Error('not yet')), rng.latency());
        else setTimeout(runs, rng.latency(800));
      }),
    address: () => 'https://a.example/',
    extensionName: () => null,
    stuck: (contents) => void stuck.push(contents as unknown as Page),
  };
  const dialogs = new PageDialogs(deps);
  const contentsOf = (page: Page) => page as never;

  const pages = [0, 1].map(() => {
    const page = new Page();
    const top = make(null);
    page.frames = [top, make(top), make(top)];
    dialogs.attach(contentsOf(page));
    return page;
  });
  const waiting = (page: Page) => page.questions.filter((q) => q.answers.length === 0 && q.frame.here && !q.said.startsWith('chord-release-'));
  /** The page goes elsewhere: every frame of it goes, the new one's come. */
  const navigate = (page: Page) => {
    const open = waiting(page);
    dialogs.leaving(contentsOf(page), () => rng.chance(0.5));
    // The navigation waits for them: each heard Cancel as it started.
    for (const q of open) expect(q.answers, `${q.said}: its tab goes elsewhere`).toEqual([{ ok: false, text: '' }]);
    page.emit('-cancel-dialogs');
    page.frames.forEach(gone);
    const top = make(null);
    page.frames = [top, make(top), make(top)];
    dialogs.arrived(contentsOf(page));
  };

  const invariants = () => {
    for (const page of pages) {
      const now = page.destroyed ? null : dialogs.current(contentsOf(page));
      const card = cards.get(page);
      if (!now) expect(card?.shows ?? false, 'no question, no card').toBe(false);
      if (page.destroyed && card) expect(card.closed, 'a closed page’s card goes').toBe(true);
      expect(asking.get(page) ?? false, 'the row says what’s so').toBe(Boolean(now));
    }
    expect(stuck, 'a page that runs Chord’s alert is never made again').toEqual([]);
  };

  for (let step = 0; step < 40; step++) {
    const page = rng.pick(pages);
    if (!page.destroyed) {
      const here = page.frames.filter((f) => f.here);
      const op = rng.pick(['ask', 'ask', 'ask', 'answer', 'answer', 'late', 'gone', 'gone', 'navigate', 'crash', 'catch', 'close'] as const);
      const frame = rng.pick(here);
      sim.log(`${step} ${op} page ${pages.indexOf(page)} frame ${frame.id}`);
      if (op === 'ask') {
        // A frame whose question waits asks nothing more.
        if (!page.questions.some((q) => q.frame === frame && q.answers.length === 0)) ask(page, frame, `q${++said}`);
      } else if (op === 'answer' || op === 'late') {
        const shown = dialogs.current(contentsOf(page));
        const before = waiting(page).length;
        const ok = rng.chance(0.5);
        const stop = rng.chance(0.2);
        // Late: the card's word on a question that's just gone.
        dialogs.respond(contentsOf(page), (shown?.id ?? 1) - (op === 'late' ? 1 : 0), { ok, text: 'typed', stop });
        const asked = shown && page.questions.find((q) => q.said === shown.message);
        if (op === 'answer' && asked?.frame.here) expect(asked.answers).toEqual([{ ok, text: ok && shown?.kind === 'prompt' ? 'typed' : '' }]);
        if (op === 'late') expect(waiting(page).length, 'a late answer reaches nothing').toBe(before);
      } else if (op === 'gone' && frame !== page.frames[0]) gone(frame);
      else if (op === 'navigate') navigate(page);
      else if (op === 'crash') {
        page.frames.forEach(gone);
        page.emit('-cancel-dialogs');
        page.emit('render-process-gone');
        await sim.advance(rng.latency());
        if (!page.destroyed) navigate(page);
      } else if (op === 'catch') {
        if (!catching.delete(page)) catching.add(page);
      } else if (op === 'close' && rng.chance(0.3)) {
        // Told as it closes, with its frames still there; then it's gone. Each question heard Cancel, or Chromium would
        // count its process as blocked for good.
        const open = waiting(page);
        page.emit('close');
        for (const q of open) expect(q.answers, `${q.said}: its page closes`).toEqual([{ ok: false, text: '' }]);
        // Its scripts run on till it's gone: what they ask then is the same.
        for (let more = rng.int(4); more > 0; more--) {
          const from = rng.pick(page.frames.filter((f) => f.here));
          if (page.questions.some((q) => q.frame === from && q.answers.length === 0)) continue;
          expect(ask(page, from, `q${++said}`).answers, 'asked as its page closes').toEqual([{ ok: false, text: '' }]);
        }
        page.destroyed = true;
        page.frames.forEach(gone);
        page.emit('destroyed');
      }
    }
    invariants();
    await sim.advance(rng.chance(0.7) ? rng.int(120) : rng.int(2000));
    invariants();
  }

  // Everything settles: you answer what's left.
  for (const page of pages) catching.delete(page);
  for (let i = 0; i < 30; i++) {
    await sim.advance(LOOK_MS * 3);
    for (const page of pages) {
      const now = page.destroyed ? null : dialogs.current(contentsOf(page));
      if (now) expect(page.questions.find((q) => q.said === now.message)?.frame.here, `${now.message}: its frame went, and its card stays`).toBe(true);
      if (now) dialogs.respond(contentsOf(page), now.id, { ok: true, text: '', stop: false });
    }
    invariants();
  }
  await sim.advance(CARD_KEPT_MS + 1000);
  for (const page of pages) {
    if (page.destroyed) continue;
    expect(waiting(page).map((q) => q.said), 'every question whose frame is there was answered').toEqual([]);
    expect(page.countsOpen, 'Chromium counts none open').toBe(false);
    expect(cards.get(page)?.closed ?? true, 'a card nobody needs goes').toBe(true);
  }
}

it('page dialogs, in any order: a gone frame is never answered, and nothing is left open', { timeout: 60_000 }, async () => {
  // About a second by itself. With the whole suite beside it on a busy computer it took more than the usual five.
  await forSeeds(400, run);
  // About 1.5 s; a busy machine takes longer.
}, 60_000);
