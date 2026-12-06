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
 * keep you, as in Chrome. Electron doesn't hold to that by itself. A key Chord takes itself is no use of the page (the Ctrl+W
 * that closes it), nor is a modifier, or a button let go there that went down elsewhere.
 *
 * **Asking gives a page something:** Electron counts it as a click of yours there (`NotifyUserActivation`), or a page whose
 * last one was a while ago would never answer. So for a few seconds it can do what a click lets it. Chord refuses it
 * fullscreen till you use it again (`gained`), and never asks a page nobody is at: Chord putting a tab to sleep asks nothing.
 *
 * **Whatever is asked is asked of one document** (`Held`), and its answer comes later: another page may be there by then, or
 * none. One thing says whether it's still that one (`here`), and each answer looks there first.
 *
 * **An outside agent's tab is never attached**: it always leaves (agents/chords.ts). What the assistant's click sets off in
 * a tab of yours stays as it was: the page stays, and its chat says so (`quiet`).
 */
import type { WebContents } from 'electron';
import { clicksTheTab, isAgentInput, usesTheTab } from './control/input';
import { takenByChord } from './keyboard';
import { LEAVE_AGAIN, LEAVE_WATCH, leaveTake, type LeaveTaken } from './leave-again';

const dbg = (m: string) => void ((globalThis as Record<string, unknown>)['leaveDbg'] ??= [] as string[], ((globalThis as Record<string, unknown>)['leaveDbg'] as string[]).push(`${Date.now() % 100000} ${m}`));
/** How long *Leave* lets the same thing through, at most: till the page is gone, usually a moment. */
export const PASS_MS = 5000;
/** And once it's been used, at most. */
const PASS_USED_MS = 1000;
/** A page that can't run Chord's script in this time hangs: nothing it has can be saved, and it's left. Chromium's own limit for its `beforeunload` is 500 ms. */
export const ANSWER_MS = 500;
/** All the pages asked at once, at most. */
export const ASKED_MS = 1200;
/** A page's own Back (`history.back()`) counts as one you clicked for this long after your click. */
export const CLICKED_MS = 1000;
/** A load Chord called starts, or asks, within this. */
export const MOVING_MS = 5000;

/** Does nothing, so the page is asked rather than closed. Taken off again, each time its own: the last one's going never takes this one's. */
const listen = (n: number) => `addEventListener('beforeunload', (globalThis.chordAsks ??= {})[${n}] = () => {}); 1`;
const unlisten = (n: number) => `removeEventListener('beforeunload', globalThis.chordAsks?.[${n}]); delete globalThis.chordAsks?.[${n}]; 1`;

export interface LeaveGuardDeps {
  /** What the assistant's click set off there is being caught: as it was. */
  quiet(contents: WebContents): boolean;
  /** The page waits for an answer of its own already (an `alert`): it can't run anything. */
  asking(contents: WebContents): boolean;
  /** You stopped this site's messages here (page-dialogs.ts): it brings no card by going by itself. */
  stopped(contents: WebContents): boolean;
  /** The window shows something of Chord's in the page's place (a warning, why it didn't load): no card over it could be seen. */
  hidden(contents: WebContents): boolean;
  /** Everything goes now, asked already: Chord is quitting. */
  leavingAll(): boolean;
  /** Run this in a world of Chord's in the page's top frame. */
  run(contents: WebContents, code: string): Promise<unknown>;
  /** Your last click or key in the page. */
  lastGesture(contents: WebContents): number;
  /**
   * One card over the first of these you can be shown, for all of them: those that are still there, each time it's called. `byPage`: not your doing, so nothing is brought to
   * the front for it. `from`: the window you did it in. `answered` once; null: another question took its place. False: nobody could see it, so nothing is asked.
   */
  ask(pages: () => WebContents[], byPage: boolean, answered: (leave: boolean | null) => void, from?: unknown): boolean;
  /** It opens another program (a `zoommtg:` link): no page goes anywhere for it, and Chord's own card asks about it (#712). */
  opensProgram(contents: WebContents, url: string): boolean;
  /** A link of a pinned tab's that goes to another site opens in Peek, with the page where it was. True: it did. */
  peeked(contents: WebContents, url: string, at: number): boolean;
  /** Whether the leave card is up over this page. */
  asked(contents: WebContents): boolean;
  /** Back in this page. */
  back(contents: WebContents): void;
  /** The page minds, so a load of yours there is off: it's still there, at the address it had. */
  stayed(contents: WebContents): void;
}

interface Page {
  /** Which of its tab's pages it is, counted. */
  doc: number;
  /** Used since it loaded. */
  touched: boolean;
  /** It had unsaved changes the last time it was asked about, and you chose *Stay*. */
  unsaved: boolean;
  /** Let through until then: you chose *Leave*. */
  pass: number;
  /** Let through until then, whatever else: Chord takes you off it. */
  letGo: number;
  /** When it was last asked, which counted as a click of yours. */
  given: number;
  /** When you last chose *Stay* here. */
  stayed: number;
  /** The load Chord is calling there now, and how to do it again. */
  moving: { again: () => void; yours: boolean; at: number } | null;
  /** Being asked, without its going. */
  probe: Promise<boolean> | null;
  /** Ends that, unanswered. */
  answer: ((minds: boolean) => void) | null;
  /** Listening for your next key there, since it was asked. */
  keys: ((event: object, input: Electron.Input) => void) | null;
  /** Stop listening for its first use. */
  deaf: (() => void) | null;
}

/** A page's document, as something was asked of it. */
interface Held {
  contents: WebContents;
  page: Page;
  doc: number;
}

export class LeaveGuard {
  private readonly pages = new Map<WebContents, Page>();
  /** Asked already, for what's being done this moment (`free`): each, and which of its pages it was. */
  private cleared: ReadonlyMap<WebContents, number> = new Map();
  /** Those of them you chose to leave. The others only said they're fine a moment ago: asked once more if it goes on from here. */
  private left: ReadonlyMap<WebContents, number> = new Map();
  private probes = 0;

  constructor(private readonly deps: LeaveGuardDeps) {}

  /** A page of yours as it's made: a tab's, Peek's, a mini window's, a popup's. */
  attach(contents: WebContents): void {
    const page: Page = { doc: 0, touched: false, unsaved: false, pass: 0, letGo: 0, given: 0, stayed: 0, moving: null, probe: null, answer: null, keys: null, deaf: null };
    this.pages.set(contents, page);
    this.hear(contents, page);
    contents.on('will-prevent-unload', (event) => this.keeps(contents, page, event));
    contents.on('did-navigate', (_e, url) => {
      dbg(`did-navigate ${url}`);
      // What it was asked went with it, even if it never answered (it crashed, and is here again).
      this.unanswered(page);
      this.noKeys(contents, page);
      Object.assign(page, { doc: page.doc + 1, touched: false, unsaved: false, pass: 0, letGo: 0, given: 0, stayed: 0, moving: null });
      this.hear(contents, page);
    });
    contents.on('render-process-gone', () => this.unanswered(page));
    contents.once('destroyed', () => {
      this.pages.delete(contents);
      this.unanswered(page);
    });
  }

  /** This page's document, to be looked for again once it has been asked. */
  private hold(contents: WebContents, page: Page): Held {
    return { contents, page, doc: page.doc };
  }

  /** Whether it's still there: the same one, in its tab, running. */
  private here({ contents, page, doc }: Held): boolean {
    return page.doc === doc && !contents.isDestroyed() && !contents.isCrashed();
  }

  private unanswered(page: Page): void {
    page.answer?.(false);
    page.answer = null;
    page.probe = null;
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

  /** Its tab's page starts to go somewhere, or only to another part of itself. What was called there, or let through, is on its way. */
  started(contents: WebContents, how: { byPage: boolean; within: boolean }): void {
    const page = this.pages.get(contents);
    // Its own address changed by itself, as some do in the very `beforeunload` that's asking.
    if (!page || (how.byPage && how.within)) return;
    page.moving = null;
    // What *Leave* let through: if it's only a download, the page is still here, and minds the next time.
    if (!how.within) page.pass = 0;
  }

  /** A popup's own window closes, and asks its page itself, as Chord asks the others (`again` closes it). */
  windowCloses(contents: WebContents, again: () => void): void {
    this.moving(contents, again, true);
    const page = this.pages.get(contents);
    if (page) this.gives(contents, page);
  }

  /** It's being asked, which counts as a click of yours there: till you click, or press a key the page gets, in any frame of it. */
  private gives(contents: WebContents, page: Page): void {
    page.given = Date.now();
    if (page.keys) return;
    page.keys = (event, input) => {
      if (!usesTheTab(input) || takenByChord(event) || isAgentInput(contents)) return;
      page.given = 0;
      this.noKeys(contents, page);
    };
    contents.on('before-input-event', page.keys);
  }

  private noKeys(contents: WebContents, page: Page): void {
    if (page.keys) contents.off('before-input-event', page.keys);
    page.keys = null;
  }

  /** Being asked let the page act as if you'd clicked there, and you haven't since. */
  gained(contents: WebContents): boolean {
    const given = this.pages.get(contents)?.given ?? 0;
    return given > 0 && this.deps.lastGesture(contents) <= given;
  }

  /** It said it has unsaved changes, and you stayed: known without asking again. */
  knownUnsaved(contents: WebContents): boolean {
    return this.pages.get(contents)?.unsaved ?? false;
  }

  /** The page goes, whatever it says: Safe Browsing takes you off it. */
  letGo(contents: WebContents): void {
    const page = this.pages.get(contents);
    if (page) page.letGo = Date.now() + PASS_MS;
  }

  /**
   * These pages are about to close. True: go on now, nothing there can be lost. False: they're being asked, and `again` is
   * called once it may go on, at once if none minds, or when you choose *Leave*. It comes through here again, and is let
   * by; on *Stay* it never is, and `stayed` is called instead (or if another question took this one's place).
   */
  free(contents: Iterable<WebContents>, again: () => void, from?: unknown, stayed?: () => void): boolean {
    const now = Date.now();
    const ask = [...new Set(contents)].filter((c) => {
      const page = this.pages.get(c);
      return page?.touched && !c.isDestroyed() && this.left.get(c) !== page.doc && now >= page.pass && now >= page.letGo;
    });
    dbg(`free ask=${ask.length} of ${[...new Set(contents)].map((c) => { const p = this.pages.get(c); return `touched=${p?.touched} pass=${(p?.pass ?? 0) - now} letGo=${(p?.letGo ?? 0) - now} left=${this.left.get(c)} doc=${p?.doc}`; }).join(';')}`);
    if (ask.every((c) => this.cleared.get(c) === this.pages.get(c)?.doc)) return true;
    // All of them, those that just said they're fine too: asked in turns, each turn would need the other's answer again.
    void this.settle(ask, again, this.left, from, stayed);
    return false;
  }

  private async settle(asked: WebContents[], again: () => void, left: ReadonlyMap<WebContents, number>, from: unknown, stayed?: () => void): Promise<void> {
    // Before they're asked: another page may come while they are, or while the card is up.
    const held = asked.map((contents) => this.hold(contents, this.pages.get(contents)!));
    const minds = await Promise.all(asked.map((contents) => within(this.unsaved(contents), ASKED_MS)));
    /** (Each with its document: another that's there by now is asked as any.) */
    const go = (by: 'you' | 'itself', those: Held[]) => {
      const now = new Map([...left, ...those.map(({ contents, doc }) => [contents, doc] as const)]);
      this.cleared = now;
      this.left = by === 'you' ? now : left;
      try {
        again();
      } finally {
        this.cleared = this.left = new Map();
      }
    };
    // Not one that went meanwhile, nor one whose next page is there.
    dbg(`settle minds=${JSON.stringify(minds)}`);
    const still = held.filter((h) => this.here(h));
    const unsaved = still.filter((h) => minds[held.indexOf(h)]);
    for (const h of still) if (!unsaved.includes(h)) h.page.unsaved = false;
    if (unsaved.length === 0) return go('itself', held);
    // A load on its way there is off: Chromium drops it as the page minds.
    for (const { contents } of unsaved) this.deps.stayed(contents);
    const answered = (leave: boolean | null) => {
      // Only the ones the card was about: you may have changed another since, so those are asked once more.
      if (leave) return go('you', unsaved);
      if (leave === false) for (const h of unsaved) this.stay(h);
      stayed?.();
    };
    const seen = this.deps.ask(() => this.still(unsaved), false, answered, from);
    dbg(`settle seen=${seen}`);
    // Never held by what nobody can see.
    if (!seen) go('you', unsaved);
  }

  private still(those: Held[]): WebContents[] {
    return those.filter((h) => this.here(h)).map(({ contents }) => contents);
  }

  /** Whether the page says it has unsaved changes, without its going (above). One that hangs, crashed or waits can't say, and one that's hidden can't be asked about: no. */
  private unsaved(contents: WebContents): Promise<boolean> {
    const page = this.pages.get(contents);
    if (!page || contents.isDestroyed() || contents.isCrashed() || this.deps.asking(contents) || this.deps.hidden(contents)) {
      dbg(`unsaved: no (page=${!!page} asking=${page && this.deps.asking(contents)} hidden=${page && this.deps.hidden(contents)})`);
      return Promise.resolve(false);
    }
    if (page.probe) return page.probe;
    const probe = this.probe(contents, page).finally(() => {
      if (page.probe === probe) page.probe = null;
    });
    return (page.probe = probe);
  }

  private async probe(contents: WebContents, page: Page): Promise<boolean> {
    const n = ++this.probes;
    const held = this.hold(contents, page);
    const t0 = Date.now();
    const ran = await within(this.run(contents, listen(n)), ANSWER_MS);
    dbg(`probe ran=${ran} in ${Date.now() - t0} here=${this.here(held)}`);
    // Too busy to say, or another page came meanwhile: that one has no listener of Chord's, and asking would close it.
    if (!ran || !this.here(held)) {
      void this.run(contents, unlisten(n));
      return false;
    }
    const minds = await new Promise<boolean>((done) => {
      page.answer = done;
      this.gives(contents, page);
      const events = contents as unknown as NodeJS.EventEmitter;
      // Never taken off before it's heard: with no one to stop it, the page would close.
      events.once('-before-unload-fired', (event: Electron.Event, proceed: boolean) => {
        event.preventDefault();
        dbg(`before-unload-fired proceed=${proceed}`);
        done(!proceed);
      });
      contents.close({ waitForBeforeUnload: true });
    });
    if (this.here(held)) void this.run(contents, unlisten(n));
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
    const now = Date.now();
    dbg(`will-prevent-unload probe=${!!page.probe} pass=${page.pass - now} stayed=${page.stayed > 0} touched=${page.touched} moving=${!!page.moving}`);
    if (this.deps.leavingAll() || now < page.letGo) return event.preventDefault();
    // Never what the assistant's click set off, on the strength of a *Leave* of yours.
    const quiet = this.deps.quiet(contents);
    if (!quiet && now < page.pass) {
      // Used: a moment more, for its frames of other sites, which are asked after it.
      page.pass = Math.min(page.pass, now + PASS_USED_MS);
      return event.preventDefault();
    }
    // Chord is only asking (probe): its answer comes by itself.
    if (page.probe) return;
    const moving = page.moving && now - page.moving.at < MOVING_MS ? page.moving : null;
    page.moving = null;
    if (quiet) return;
    if (!page.touched || this.deps.hidden(contents)) return event.preventDefault();
    if (!moving) return void this.byPage(contents, page, now);
    this.deps.stayed(contents);
    this.ask(this.hold(contents, page), !moving.yours, moving.again);
  }

  /** The page is going by itself: what it set off, if it's to be had. */
  private async byPage(contents: WebContents, page: Page, at: number): Promise<void> {
    const gesture = this.deps.lastGesture(contents);
    // You chose to stay, and did nothing there since: it can't ask for ever. A card already up has its own answer.
    if ((page.stayed > 0 && gesture <= page.stayed) || this.deps.asked(contents)) return void dbg(`byPage: held (stayed=${page.stayed > 0 && gesture <= page.stayed})`);
    dbg(`byPage: asks gesture=${gesture - page.stayed}`);
    // You stopped its messages: it brings no card by going by itself. What you click there is yours, and asks as ever.
    if (at - gesture > CLICKED_MS && this.deps.stopped(contents)) return;
    const held = this.hold(contents, page);
    const what = (await this.deps.run(contents, leaveTake(at)).catch(() => null)) as LeaveTaken | null;
    // What that page wanted is nothing to the one that's there now, nor to one that crashed.
    if (!this.here(held)) return;
    if (what) {
      const again = () => void this.deps.run(contents, LEAVE_AGAIN).catch(() => undefined);
      // Let through, for the page itself to ask: who asked is read from its own navigation (app-links/broker.ts).
      if (what.moves && this.deps.opensProgram(contents, what.url)) return this.through(held, again);
      if (what.moves && this.deps.peeked(contents, what.url, at)) return;
      return this.ask(held, true, again);
    }
    // Nothing heard: the page's own `history.back()`, which Chromium tells no listener of, or a frame of it going by itself.
    // Back is what a click there nearly always means, and with no frames it can't be one of them.
    if (at - gesture > CLICKED_MS || contents.mainFrame.frames.length > 0 || !contents.navigationHistory.canGoBack()) return;
    this.ask(held, true, () => this.deps.back(contents));
  }

  private ask(held: Held, byPage: boolean, again: () => void): void {
    const go = () => this.through(held, again);
    const seen = this.deps.ask(() => this.still([held]), byPage, (leave) => (leave ? go() : leave === false && this.stay(held)));
    if (!seen) go();
  }

  /** The same once more, whatever the page says this time. Another page's there, or none: what this one was doing is over. */
  private through(held: Held, again: () => void): void {
    if (!this.here(held)) return;
    held.page.pass = Date.now() + PASS_MS;
    again();
  }

  /** You chose *Stay*, or its card went with the page it was about: that page alone has been stayed on. */
  private stay(held: Held): void {
    if (this.here(held)) Object.assign(held.page, { stayed: Date.now(), unsaved: true });
  }

  /**
   * Its first use since it loaded, whoever's: a button pressed or a touch in any frame of it, or a key it gets
   * (keyboard.ts' `watchYourHands` counts yours the same way; here the assistant's count too).
   */
  private hear(contents: WebContents, page: Page): void {
    if (page.deaf) return;
    const used = () => {
      page.deaf?.();
      page.deaf = null;
      page.touched = true;
      void this.run(contents, LEAVE_WATCH);
    };
    const onKey = (event: object, input: Electron.Input) => void (usesTheTab(input) && !takenByChord(event) && used());
    const onMouse = (_event: unknown, mouse: Electron.MouseInputEvent) => void (clicksTheTab(mouse) && used());
    const onInput = (_event: unknown, input: Electron.InputEvent) => void (input.type === 'touchStart' && used());
    contents.on('before-input-event', onKey);
    contents.on('before-mouse-event', onMouse);
    contents.on('input-event', onInput);
    page.deaf = () => {
      contents.off('before-input-event', onKey);
      contents.off('before-mouse-event', onMouse);
      contents.off('input-event', onInput);
    };
  }
}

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
