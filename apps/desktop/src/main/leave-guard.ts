/**
 * Leaving a page of yours with unsaved changes (#144): Chord's own card asks first (DESIGN.md §7.18, ARCHITECTURE.md §9).
 * Which pages have any is theirs to say, with `beforeunload`, as in every browser. Before this, a page that said so
 * couldn't be left at all (no card, nothing happened), and closing its tab, its window or Chord lost what was there.
 *
 * **A page that's going elsewhere** (the address bar, Reload, Back, Forward, a link, a form). Chromium asks Electron, which
 * emits `will-prevent-unload` and wants its answer at once. So the page stays, the card comes up, and *Leave* does the same
 * thing again, let through this time:
 *
 * - Chord's own loads say how as they start (`moving`).
 * - The page's own are heard in a world apart, where the page can't see or change it (`leave-again.ts`): a link, a script,
 *   a form with all that was in it.
 *
 * **A page that's closing** (its tab, its window, Chord itself: `free`). Electron closes one without asking, so Chord asks
 * first, by the one way Electron has that doesn't close it: `close({ waitForBeforeUnload: true })`, stopped at
 * `-before-unload-fired`, which says whether the page minds. Private to Electron, as `-run-dialog` is (page-dialogs.ts): an
 * Electron that changes it is caught by leave-page.spec.ts in a bare one, and by the upgrade checklist. A page with no
 * `beforeunload` of its own would be closed by that call, not asked, so it's given one that does nothing, for as long as
 * it's asked. All of them are asked at once, and one card speaks for them all.
 *
 * **Only a page you've used** (a click, a key, a touch since it loaded, yours or the assistant's) is ever asked, or may
 * keep you, as in Chrome. Electron doesn't hold to that by itself.
 *
 * **An outside agent's tab is never attached**: it always leaves (agents/chords.ts). What the assistant's click sets off in
 * a tab of yours stays as it was: the page stays, and its chat says so (`quiet`).
 */
import type { WebContents } from 'electron';
import { LEAVE_AGAIN, LEAVE_WATCH, leaveTake } from './leave-again';

/** How long *Leave* lets the same thing through, at most: till the page is gone, usually a moment. */
export const PASS_MS = 5000;
/** A page that can't run Chord's script in this time hangs: nothing it has can be saved, and it's left. Chromium's own limit for its `beforeunload` is 500 ms. */
export const ANSWER_MS = 500;
/** All the pages asked at once, at most. */
export const ASKED_MS = 1200;
/** A page's own Back (`history.back()`) counts as one you clicked for this long after your click. */
export const CLICKED_MS = 1000;
/** A load Chord called starts, or asks, within this. */
const MOVING_MS = 5000;

/** Does nothing, so the page is asked rather than closed. Taken off again, each time its own: the last one's going never takes this one's. */
const listen = (n: number) => `addEventListener('beforeunload', (globalThis.chordAsks ??= {})[${n}] = () => {}); 1`;
const unlisten = (n: number) => `removeEventListener('beforeunload', globalThis.chordAsks?.[${n}]); delete globalThis.chordAsks?.[${n}]; 1`;

export interface LeaveGuardDeps {
  /** What the assistant's click set off there is being caught: as it was. */
  quiet(contents: WebContents): boolean;
  /** The page waits for an answer of its own already (an `alert`): it can't run anything. */
  asking(contents: WebContents): boolean;
  /** The window shows something of Chord's in the page's place (a warning, why it didn't load): no card over it could be seen. */
  hidden(contents: WebContents): boolean;
  /** Everything goes now, asked already: Chord is quitting. */
  leavingAll(): boolean;
  /** Run this in a world of Chord's in the page's top frame. */
  run(contents: WebContents, code: string): Promise<unknown>;
  /** Your last click or key in the page. */
  lastGesture(contents: WebContents): number;
  /** One card over the first of these you can be shown, for all of them. `byPage`: not your doing, so nothing is brought to the front for it. `answered` once, unless another takes its place. */
  ask(pages: WebContents[], byPage: boolean, answered: (leave: boolean) => void): void;
  /** Whether the leave card is up over this page. */
  asked(contents: WebContents): boolean;
  /** Back in this page. */
  back(contents: WebContents): void;
  /** A load of yours was kept: the page is still there, at the address it had. */
  stayed(contents: WebContents): void;
}

interface Page {
  /** Used since it loaded. */
  touched: boolean;
  /** It said it has unsaved changes as Chord wanted it to sleep, and you haven't used it since. */
  kept: boolean;
  /** Let through until then. */
  pass: number;
  /** When you last chose *Stay* here. */
  stayed: number;
  /** The load Chord is calling there now, and how to do it again. */
  moving: { again: () => void; yours: boolean; at: number } | null;
  /** Being asked, without its going. */
  probe: Promise<boolean> | null;
  answer: ((minds: boolean) => void) | null;
  /** Stop listening for its first use. */
  deaf: (() => void) | null;
}

export class LeaveGuard {
  private readonly pages = new Map<WebContents, Page>();
  /** Asked already, for what's being done this moment (`free`). */
  private cleared: ReadonlySet<WebContents> = new Set();
  private probes = 0;

  constructor(private readonly deps: LeaveGuardDeps) {}

  /** A page of yours as it's made: a tab's, Peek's, a mini window's, a popup's. */
  attach(contents: WebContents): void {
    const page: Page = { touched: false, kept: false, pass: 0, stayed: 0, moving: null, probe: null, answer: null, deaf: null };
    this.pages.set(contents, page);
    this.hear(contents, page);
    contents.on('will-prevent-unload', (event) => this.keeps(contents, page, event));
    contents.on('did-navigate', () => {
      Object.assign(page, { touched: false, kept: false, pass: 0, stayed: 0, moving: null });
      this.hear(contents, page);
    });
    contents.once('destroyed', () => {
      this.pages.delete(contents);
      page.answer?.(false);
    });
  }

  /** Every page that may have something to lose. */
  used(): WebContents[] {
    return [...this.pages].filter(([contents, page]) => page.touched && !contents.isDestroyed()).map(([contents]) => contents);
  }

  /** Chord calls a load in this page now (the address bar, Reload, Back, Forward; an extension's isn't `yours`): `again` is the same once more. */
  moving(contents: WebContents, again: () => void, yours: boolean): void {
    const page = this.pages.get(contents);
    if (page) page.moving = { again, yours, at: Date.now() };
  }

  /** Its tab's page starts to go somewhere, or only to another part of itself: whatever was called there is on its way, asked or not. */
  started(contents: WebContents): void {
    const page = this.pages.get(contents);
    if (page) page.moving = null;
  }

  /** The page goes, whatever it says: Safe Browsing takes you off it. */
  letGo(contents: WebContents): void {
    const page = this.pages.get(contents);
    if (page) page.pass = Date.now() + PASS_MS;
  }

  /**
   * These pages are about to close. True: go on now, nothing there can be lost. False: they're being asked, and `again` is
   * called once it may go on, at once if none minds, or when you choose *Leave*. It comes through here again, and is let
   * by; on *Stay* it never is.
   */
  free(contents: Iterable<WebContents>, again: () => void): boolean {
    const ask = [...new Set(contents)].filter((c) => !c.isDestroyed() && this.pages.get(c)?.touched && !this.cleared.has(c));
    if (ask.length === 0) return true;
    void this.settle(ask, again, this.cleared);
    return false;
  }

  private async settle(asked: WebContents[], again: () => void, cleared: ReadonlySet<WebContents>): Promise<void> {
    const minds = await Promise.all(asked.map((contents) => within(this.unsaved(contents), ASKED_MS)));
    const go = (free: WebContents[]) => {
      this.cleared = new Set([...cleared, ...free]);
      try {
        again();
      } finally {
        this.cleared = new Set();
      }
    };
    // Not one that went meanwhile, nor one whose next page is there.
    const unsaved = asked.filter((contents, i) => minds[i] && !contents.isDestroyed() && this.pages.get(contents)?.touched);
    if (unsaved.length === 0) return go(asked);
    this.deps.ask(unsaved, false, (leave) => {
      // Only the ones the card was about: you may have changed another since, so those are asked once more.
      if (leave) return go(unsaved);
      for (const contents of unsaved) this.stay(contents);
    });
  }

  /** Chord would put this page to sleep, or archive its tab, by itself: one with unsaved changes is kept, until you use it again. */
  async keepsAwake(contents: WebContents): Promise<boolean> {
    const page = this.pages.get(contents);
    if (!page?.touched) return false;
    if (page.kept) return true;
    if (!(await within(this.unsaved(contents), ASKED_MS)) || contents.isDestroyed()) return false;
    page.kept = true;
    this.hear(contents, page);
    return true;
  }

  /** Whether the page says it has unsaved changes, without its going (above). One that hangs, crashed or waits can't say, and one that's hidden can't be asked about: no. */
  private unsaved(contents: WebContents): Promise<boolean> {
    const page = this.pages.get(contents);
    if (!page || contents.isDestroyed() || contents.isCrashed() || this.deps.asking(contents) || this.deps.hidden(contents)) return Promise.resolve(false);
    // Its next page has been asked for, and this one let go.
    if (contents.isWaitingForResponse()) return Promise.resolve(false);
    page.probe ??= this.probe(contents, page).finally(() => void (page.probe = null));
    return page.probe;
  }

  private async probe(contents: WebContents, page: Page): Promise<boolean> {
    const n = ++this.probes;
    if (!(await within(this.run(contents, listen(n)), ANSWER_MS)) || contents.isDestroyed()) return false;
    const minds = await new Promise<boolean>((done) => {
      page.answer = done;
      const events = contents as unknown as NodeJS.EventEmitter;
      // Never taken off before it's heard: with no one to stop it, the page would close.
      events.once('-before-unload-fired', (event: Electron.Event, proceed: boolean) => {
        event.preventDefault();
        done(!proceed);
      });
      contents.close({ waitForBeforeUnload: true });
    });
    page.answer = null;
    void this.run(contents, unlisten(n));
    return minds;
  }

  /** Whether the page ran it. */
  private async run(contents: WebContents, code: string): Promise<boolean> {
    if (contents.isDestroyed()) return false;
    try {
      await this.deps.run(contents, code);
      return true;
    } catch {
      return false;
    }
  }

  /** The page minds being left, and Chromium wants to know now: `preventDefault` lets it go, anything else keeps it. */
  private keeps(contents: WebContents, page: Page, event: Electron.Event): void {
    // Chord is only asking (probe): its answer comes by itself.
    if (page.probe) return;
    const now = Date.now();
    const moving = page.moving && now - page.moving.at < MOVING_MS ? page.moving : null;
    page.moving = null;
    if (this.deps.leavingAll() || now < page.pass) return event.preventDefault();
    if (this.deps.quiet(contents)) return;
    if (!page.touched || this.deps.hidden(contents)) return event.preventDefault();
    if (!moving) return void this.byPage(contents, page, now);
    this.deps.stayed(contents);
    this.ask(contents, page, !moving.yours, moving.again);
  }

  /** The page is going by itself: what it set off, if it's to be had. */
  private async byPage(contents: WebContents, page: Page, at: number): Promise<void> {
    const gesture = this.deps.lastGesture(contents);
    // You chose to stay, and did nothing there since: it can't ask for ever. A card already up has its own answer.
    if ((page.stayed > 0 && gesture <= page.stayed) || this.deps.asked(contents)) return;
    const what = await this.deps.run(contents, leaveTake(at)).catch(() => null);
    if (contents.isDestroyed() || !page.touched) return;
    if (what === true) return this.ask(contents, page, true, () => void this.deps.run(contents, LEAVE_AGAIN).catch(() => undefined));
    // Nothing heard: the page's own `history.back()`, which Chromium tells no listener of, or a frame of it going by itself.
    // Back is what a click there nearly always means, and with no frames it can't be one of them.
    if (at - gesture > CLICKED_MS || contents.mainFrame.frames.length > 0 || !contents.navigationHistory.canGoBack()) return;
    this.ask(contents, page, true, () => this.deps.back(contents));
  }

  private ask(contents: WebContents, page: Page, byPage: boolean, again: () => void): void {
    this.deps.ask([contents], byPage, (leave) => {
      if (!leave) return this.stay(contents);
      if (contents.isDestroyed()) return;
      page.pass = Date.now() + PASS_MS;
      again();
    });
  }

  private stay(contents: WebContents): void {
    const page = this.pages.get(contents);
    if (page) page.stayed = Date.now();
  }

  /** Its first use since it loaded (or since it was kept), whoever's: a click or a touch in any frame of it, or a key. */
  private hear(contents: WebContents, page: Page): void {
    if (page.deaf) return;
    const used = (_event: unknown, input: { type: string }) => {
      if (!USES.has(input.type)) return;
      page.deaf?.();
      page.deaf = null;
      page.kept = false;
      if (page.touched) return;
      page.touched = true;
      void this.run(contents, LEAVE_WATCH);
    };
    const events = contents as unknown as NodeJS.EventEmitter;
    // input-event misses another site's frame: popup-cap.ts. before-input-event hears its keys.
    for (const name of HEARD) events.on(name, used);
    page.deaf = () => {
      for (const name of HEARD) events.off(name, used);
    };
  }
}

const HEARD = ['input-event', 'before-mouse-event', 'before-input-event'];
const USES = new Set(['mouseDown', 'mouseUp', 'keyDown', 'rawKeyDown', 'touchStart']);

/** It, or false when it takes longer. */
async function within(answer: Promise<boolean>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((done) => (timer = setTimeout(() => done(false), ms)));
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
  }
}
