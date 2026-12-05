/**
 * Leaving pages in random orders (main/leave-guard.ts with main/page-dialogs.ts' card, sim-kit.ts): you use pages and change
 * them, they save by themselves, go elsewhere by themselves, hang and crash; you send them elsewhere, close some, close
 * all, choose *Stay* or *Leave*, or take your time. Held after every step:
 *
 * - **No page you changed goes without your Leave**, whichever way: it closed, or its next page came. Only one that hangs (or
 *   did till a moment ago, and couldn't say in time) or crashed has nothing to say, and what you change in the moment it takes to ask them all isn't seen.
 * - A page you never used, or that says it's fine, is never asked about, and never keeps you.
 * - Asking a page never closes it, and *Stay* closes none.
 * - What you were doing is done at most once for each time you did it.
 * - What was asked of one document is never done to another, nor is a card ever over a page that crashed or has gone.
 *
 * At each thing the guard waits for, another page may come, or this one crash or close (`meanwhile`).
 *
 * And once you've answered everything, nothing waits: every page can still be closed.
 */
import { EventEmitter } from 'node:events';
import { expect, it } from 'vitest';
import { LEAVE_AGAIN } from '../../src/main/leave-again';
import { ASKED_MS, LeaveGuard } from '../../src/main/leave-guard';
import { PageDialogs, type DialogCard } from '../../src/main/page-dialogs';
import { forSeeds, type Sim } from './sim-kit';

class Page extends EventEmitter {
  destroyed = false;
  crashed = false;
  hangs = false;
  /** When it last stopped hanging. */
  freeAt = -Infinity;
  used = false;
  changed = false;
  /** When you last changed it, or first used it changed. */
  changedAt = 0;
  /** You said *Leave* to a card that was about this page, as it is now. */
  mayGo = false;
  /** Which of its tab's pages it is. */
  doc = 0;
  /** What it set off by itself last, for Leave. */
  own: (() => void) | null = null;
  listens = new Set<string>();
  /** What was sent to it while it hung. */
  waiting: (() => void)[] = [];
  readonly mainFrame = { url: 'https://a.example/', origin: 'https://a.example', frames: [] };
  readonly navigationHistory = { canGoBack: () => true };
  constructor(
    readonly n: number,
    readonly sim: Sim,
  ) {
    super();
  }
  isDestroyed = () => this.destroyed;
  isCrashed = () => this.crashed;
  isWaitingForResponse = () => false;
  get minds() {
    return this.used && this.changed;
  }
  /** Something the guard waits for begins: what may happen to the page before it ends. */
  meanwhile: (what: Wait) => void = () => undefined;
  /** It's really going: closed, or another page in its place. */
  lost: string[] = [];
  goes(how: string) {
    const justNow = Date.now() - this.changedAt <= ASKED_MS + 50 || Date.now() - this.freeAt <= ASKED_MS;
    // Said after the step: it goes in a callback of the guard's, which would swallow it.
    if (this.minds && !this.mayGo && !this.hangs && !this.crashed && !justNow) this.lost.push(`page ${this.n} ${how} with what you changed`);
  }
  /** Chromium asks it, as it would leave. */
  unload(): boolean {
    if (this.hangs || this.crashed || !this.minds) return true;
    let left = false;
    this.emit('will-prevent-unload', { preventDefault: () => (left = true) });
    return left;
  }
  /** As Electron does it, private event and all. */
  close(how?: { waitForBeforeUnload: boolean }) {
    expect(how).toEqual({ waitForBeforeUnload: true });
    expect(this.listens.size, 'one with no listener would close').toBeGreaterThan(0);
    this.meanwhile('its answer');
    const until = Date.now() + 500;
    const answers = () => {
      if (this.destroyed) return;
      // It hangs now: it says so once it's free, and Chromium waits half a second for that.
      if (this.hangs && !this.crashed && Date.now() < until) return void setTimeout(answers, 10);
      const minds = !this.hangs && !this.crashed && this.minds;
      if (minds) this.unload();
      let stopped = false;
      this.emit('-before-unload-fired', { preventDefault: () => (stopped = true) }, !minds);
      expect(stopped, 'asking closes nothing').toBe(true);
    };
    setTimeout(answers, this.sim.rng.latency(20));
  }
}

/** Each thing the guard waits for, and what ends a document meanwhile: how often each came about, over all the seeds. */
const WAITS = ['its listener', 'its answer', 'what it set off', 'a Peek in the way', 'your answer'] as const;
const ENDS = ['another page comes', 'it crashes', 'it closes'] as const;
type Wait = (typeof WAITS)[number];
const came = new Map<string, number>();

async function run(sim: Sim) {
  const { rng } = sim;
  let quitting = false;
  /** You answer what's left now, with *Leave*, and nothing else comes between. */
  let calm = false;
  let done = 0;
  let asked = 0;
  let answeredAt = 0;
  let leftAt = 0;
  const pages: Page[] = [];
  const open = () => pages.filter((p) => !p.destroyed);
  /** What each card that's up is about: those pages' documents. */
  const about = new Map<Page, { p: Page; doc: number }[]>();

  const dialogs = new PageDialogs({
    card: () => ({ update: () => undefined, show: () => undefined, hide: () => undefined, close: () => undefined }) satisfies DialogCard,
    quiet: () => false,
    changed: () => undefined,
    frameHere: () => true,
    run: () => Promise.resolve(),
    address: () => 'https://a.example/',
    extensionName: () => null,
    stuck: () => expect.fail('never stuck'),
  });
  const guard = new LeaveGuard({
    quiet: () => false,
    asking: (contents) => dialogs.waits(contents),
    hidden: () => false,
    stopped: () => false,
    peeked: () => false,
    opensProgram: () => false,
    leavingAll: () => quitting,
    run: (contents, js) =>
      new Promise((ran, failed) => {
        const page = contents as unknown as Page;
        if (js.startsWith('addEventListener')) page.meanwhile('its listener');
        if (js.includes('take(')) page.meanwhile('what it set off');
        const runs = () => {
          // Not while it hangs: once it’s over, if it ever is.
          if (page.hangs) return void page.waiting.push(runs);
          if (page.destroyed || page.crashed) return failed(new Error('gone'));
          const listener = /\[(\d+)\]/.exec(js)?.[1] ?? '';
          if (js.startsWith('addEventListener')) page.listens.add(listener);
          if (js.startsWith('removeEventListener')) page.listens.delete(listener);
          if (js === LEAVE_AGAIN) page.own?.();
          // What it said is heard a moment later: its next page may be there by then, and used.
          const said = js.includes('take(') ? page.own && { url: 'https://b.example/', moves: true } : 1;
          setTimeout(() => ran(said), rng.latency(20));
        };
        setTimeout(runs, rng.latency(20));
      }),
    lastGesture: () => Date.now(),
    ask: (asks, _byPage, answered) => {
      const card = () => {
        const which = asks() as unknown as Page[];
        // As Browser's askToLeave: nothing is left to ask about.
        if (which.length === 0) return answered(true);
        expect(which.filter((page) => page.destroyed || page.crashed), 'no card over a page that’s gone').toEqual([]);
        expect(which.every((page) => page.used), 'only pages you used are asked about').toBe(true);
        const over = which[0]!;
        about.set(over, which.map((p) => ({ p, doc: p.doc })));
        dialogs.askToLeave(over as never, { pages: which.length, names: [], more: 0 }, (leave) => {
          // Another took its place: that one's is up now.
          if (leave !== null) about.delete(over);
          answered(leave);
        });
        over.meanwhile('your answer');
      };
      // A Peek in the way is asked about first: it goes, or you stay for it.
      if (rng.chance(0.8)) card();
      else {
        for (const page of asks() as unknown as Page[]) page.meanwhile('a Peek in the way');
        setTimeout(() => (calm || rng.chance(0.8) ? card() : answered(false)), rng.latency(300));
      }
      return true;
    },
    asked: (contents) => dialogs.askedToLeave(contents),
    back: () => undefined,
    stayed: () => undefined,
  });
  const click = (page: Page) => {
    if (page.destroyed || page.crashed) return;
    if (!page.used) page.changedAt = Date.now();
    page.used = true;
    page.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left' });
  };
  const make = () => {
    const page = new Page(pages.length, sim);
    pages.push(page);
    dialogs.attach(page as never);
    guard.attach(page as never);
    page.meanwhile = (what) => {
      if (calm || !rng.chance(0.08)) return;
      const ends = rng.pick(ENDS);
      const { doc } = page;
      setTimeout(() => {
        if (page.destroyed || page.crashed || page.doc !== doc) return;
        came.set(`${what}: ${ends}`, (came.get(`${what}: ${ends}`) ?? 0) + 1);
        sim.log(`page ${page.n}, while it waits for ${what}: ${ends}`);
        // Asked before it was changed, or closed by its own opener: nobody's to stop.
        page.mayGo = true;
        if (ends === 'another page comes') next(page, 'went elsewhere');
        else if (ends === 'it closes') gone(page, 'was closed');
        else crash(page);
      }, rng.latency(40));
    };
    return page;
  };
  const gone = (page: Page, how: string) => {
    if (page.destroyed) return;
    page.goes(how);
    page.emit('close');
    page.destroyed = true;
    page.emit('destroyed');
  };
  /** Its next page is there. */
  const next = (page: Page, how: string) => {
    page.goes(how);
    Object.assign(page, { doc: page.doc + 1, used: false, changed: false, hangs: false, crashed: false, mayGo: false, own: null, listens: new Set(), waiting: [] });
    page.emit('did-navigate');
    dialogs.arrived(page as never);
    // You were about to click there anyway.
    if (rng.chance(0.4)) setTimeout(() => click(page), rng.latency(5));
  };
  const crash = (page: Page) => {
    page.crashed = true;
    page.emit('render-process-gone');
    expect(dialogs.askedToLeave(page as never), 'its card goes with it').toBe(false);
    // Chord loads it again, at once or later, or leaves it there.
    if (rng.chance(0.7)) setTimeout(() => void (page.destroyed || !page.crashed || next(page, 'came back')), rng.latency(300));
  };
  /** A load, yours or its own: asked first, then there after a while. */
  const load = (page: Page, how: string) => {
    if (page.destroyed || !page.unload()) return;
    guard.started(page as never, { byPage: how.endsWith('itself'), within: false });
    setTimeout(() => {
      // Changed since it was asked, and gone all the same: as in every browser.
      page.mayGo = true;
      if (!page.destroyed) next(page, how);
    }, rng.latency(50));
  };
  const closeThem = (which: Page[], once: { done: boolean }) => {
    if (!guard.free(which as never[], () => closeThem(which, once))) return;
    expect(once.done, 'done once').toBe(false);
    once.done = true;
    done++;
    for (const page of which) gone(page, 'closed');
  };
  /** You answer the card over this page. */
  const answer = (page: Page, leave: boolean) => {
    const now = dialogs.current(page as never);
    if (!now) return;
    // Its own words: how many, now.
    const which = (about.get(page) ?? []).filter(({ p, doc }) => p.doc === doc).map(({ p }) => p);
    if (leave) for (const p of which) p.mayGo = true;
    // A Leave said just before still goes on, while another page that hangs is waited for.
    else if (Date.now() - leftAt > ASKED_MS * 2) for (const p of which) p.mayGo = false;
    answeredAt = Date.now();
    if (leave) leftAt = answeredAt;
    const here = open().length;
    dialogs.respond(page as never, now.id, { ok: leave, text: '', stop: false });
    if (!leave) expect(open().length, 'Stay closes nothing').toBe(here);
  };
  for (let i = 0; i < 3; i++) make();

  for (let step = 0; step < 60; step++) {
    if (open().length === 0) make();
    const page = rng.pick(open());
    const op = rng.pick(['use', 'use', 'change', 'change', 'save', 'load', 'own', 'close', 'closeAll', 'stay', 'leave', 'leave', 'hang', 'crash', 'open'] as const);
    sim.log(`${step} ${op} page ${page.n}`);
    if (op === 'use') click(page);
    else if (op === 'change' && !page.hangs) {
      page.changedAt = Date.now();
      page.changed = true;
      // What you said before was about less, unless what you were doing then still goes on (another page's card).
      if (about.size === 0 && Date.now() - answeredAt > ASKED_MS * 2) page.mayGo = false;
    } else if (op === 'save') page.changed = false;
    else if (op === 'load') {
      const { doc } = page;
      const again = () => {
        if (page.doc !== doc) page.lost.push(`page ${page.n}: what its document ${doc} was asked is done to its document ${page.doc}`);
        guard.moving(page as never, again, true);
        load(page, 'was sent elsewhere');
      };
      again();
    } else if (op === 'own' && !page.hangs && !page.crashed) {
      const own = () => load(page, 'went elsewhere by itself');
      page.own = own;
      own();
    } else if (op === 'close') {
      asked++;
      closeThem([page], { done: false });
    } else if (op === 'closeAll') {
      asked++;
      closeThem(open(), { done: false });
    } else if (op === 'stay' || op === 'leave') {
      for (const p of open()) if (dialogs.askedToLeave(p as never)) answer(p, op === 'leave');
    } else if (op === 'hang' && !page.hangs && rng.chance(0.2)) page.hangs = true;
    else if (op === 'hang' && page.hangs) {
      page.hangs = false;
      page.freeAt = Date.now();
      for (const late of page.waiting.splice(0)) late();
    } else if (op === 'crash' && rng.chance(0.2)) {
      crash(page);
    } else if (op === 'open' && pages.length < 8) make();
    expect(done).toBeLessThanOrEqual(asked);
    await sim.advance(rng.chance(0.7) ? rng.int(60) : rng.int(ASKED_MS * 2));
    expect(pages.flatMap((p) => p.lost)).toEqual([]);
  }

  // You answer what's left, and everything can go.
  await sim.advance(ASKED_MS * 2);
  for (const p of open()) answer(p, false);
  const last = { done: false };
  calm = true;
  closeThem(open(), last);
  // As many cards as there are pages, at most: each Leave has the others asked once more.
  for (let i = 0; i <= pages.length; i++) {
    await sim.advance(ASKED_MS * 2);
    for (const p of open()) answer(p, true);
  }
  expect(pages.flatMap((p) => p.lost)).toEqual([]);
  expect(last.done, 'everything goes in the end').toBe(true);
  expect(open()).toEqual([]);
  quitting = true;
}

it('leaving pages, in any order: nothing you changed goes without your Leave, and nothing is held for ever', async () => {
  await forSeeds(400, run);
  // Each of them, or this shows nothing.
  if (!process.env['SIM_SEED']) for (const wait of WAITS) for (const ends of ENDS) expect(came.get(`${wait}: ${ends}`) ?? 0, `${wait}: ${ends}`).toBeGreaterThan(5);
}, 60_000);
