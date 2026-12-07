/**
 * What a page in a tab of yours asks with `alert`, `confirm` and `prompt` (#240): Chord's own card over that page, never
 * a native box (DESIGN.md §7.18, ARCHITECTURE.md §9). The page's script waits, as in every browser; the rest of Chord
 * goes on.
 *
 * **The hook.** Chromium hands each question to Electron, which emits it on the page as `-run-dialog` (the frame, the
 * kind, the words, and a callback for the answer) and takes questions back with `-cancel-dialogs`. Both are private to
 * Electron, whose own listeners open the native box and can't be stopped otherwise, so they're taken off here. An
 * Electron that renames them is caught by page-dialogs.spec.ts, and by the upgrade checklist
 * (docs/releasing/patch-runbook.md). An outside agent's tab is never attached: its questions stay refused and held, as
 * they were (agents/, `disableDialogs`).
 *
 * **Who asks** is read from the frame, in main. Nothing the page says names it.
 *
 * **Letting go.** A question ends without you when its tab goes elsewhere, closes, crashes or sleeps, when Electron
 * takes it back, or when the frame that asked goes:
 *
 * - A navigation waits for the page's own question, which nothing cancels, so it's answered *Cancel* as one starts.
 * - **A page that closes is answered first** (`close`, which Electron emits on the page before it goes, whoever closes it:
 *   Chord as its tab closes, sleeps or is archived, its window, its opener). Chromium counts a page's process as blocked
 *   while it asks, and only an answer takes that back: left without one, every other page of that process (a site's tabs
 *   share one) took no click or key till all of them were closed. Its scripts run on from there till it's gone, and what
 *   they ask then is Cancel at once too (`closing`).
 * - **A frame that went is never answered** (#738): with a debugger on the tab (the assistant's, DevTools), Chromium
 *   reads the frame it can't find, and Chord's main process ends with it. Electron says nothing when such a frame goes,
 *   so Chord looks, with the same lookup Chromium makes (`frameHere`), while a card is up and before every answer.
 * - Chromium then still counts that question as open: the page's own navigations wait, and its next pages' frames never
 *   load. Any other question's answer clears that. With none waiting, Chord asks one of its own (dialog-release.ts).
 *   If the page won't run it, the tab is made again and says why (`stuck`).
 *
 * **A page that keeps asking.** From its second question since you came to it, the card offers to stop it; then its
 * questions are answered Cancel, unseen. The count and the stop are its site's, in this tab, until a load of yours
 * (`startsAfresh`): another site starts with its own, whoever took the tab there, and a page that reloads itself, or goes
 * away and comes back, finds its own as they were. Answers nobody sees are paced (`unseen`): a page that loops on
 * `alert` asked main 3,700 times a second, 82% of a core, when each was answered at once.
 */
import { cleanName, hostOf, siteOf } from '@chord/core';
import type { LeavingPages, PageDialog } from '@chord/ipc';
import type { WebContents } from 'electron';
import { isReleaseAlert, releaseToken } from './dialog-release';
import { pageGoing } from './control/leased-close';

/** What Electron says of the frame that asks. */
export interface AskingFrame {
  readonly origin: string;
  readonly processId: number;
  readonly routingId: number;
  readonly parent: unknown;
}

/** Electron's `-run-dialog`, as 45.6 emits it. The answer always has both parts: with one, Electron throws and the page stays frozen. */
interface RunDialog {
  frame: AskingFrame | null;
  dialogType: string;
  messageText: string;
  defaultPromptText: string;
}
type Answer = (ok: boolean, text: string) => void;

/** The card's view, as this module uses it. */
export interface DialogCard {
  /** The page has another question, or none: draw it. */
  update(): void;
  /** Its question is drawn: over the page, with the keyboard if the page had it. */
  show(): void;
  /** Answered: off the page, the keyboard back with it if the card had it. */
  hide(): void;
  /** For good. */
  close(): void;
}

export interface PageDialogDeps {
  /** The card for this page, made the first time it asks. */
  card(contents: WebContents): DialogCard;
  /**
   * Cancel at once, unseen: while what the assistant's click set off in a tab of yours is caught (S18 A6), as its chat
   * says it was.
   */
  quiet(contents: WebContents): boolean;
  /** The page waits for you, or doesn't any more. */
  changed(contents: WebContents, asking: boolean): void;
  /** Whether Chromium still has this frame: its own lookup, by process and routing id. */
  frameHere(processId: number, routingId: number): boolean;
  /** Run this in a world of Chord's in the page's top frame. It settles once it has run, or can't. */
  run(contents: WebContents, code: string): Promise<unknown>;
  /** The address the page is at (its top frame's). */
  address(contents: WebContents): string;
  /** An extension's name, for its own pages. */
  extensionName(contents: WebContents, id: string): string | null;
  /** The page can't be let go on (above): make the tab again, and say why. */
  stuck(contents: WebContents): void;
}

interface Ask {
  id: number;
  dialog: Omit<PageDialog, 'id' | 'again'>;
  /** The frame that asks. */
  processId: number;
  routingId: number;
  again: boolean;
  answer: Answer;
  /** Chord's own question, whether to leave (leave-guard.ts): no frame waits for it, so none of the rules about frames hold. */
  leaving?: boolean;
  /** And another such question took its place. */
  replaced?: () => void;
}

interface Page {
  contents: WebContents;
  /** Waiting for you, oldest first: the card shows the first. A page and a frame of another site can both be. */
  asks: Ask[];
  /** To be answered unseen, each waiting its turn. */
  unseen: Set<Ask>;
  /** Each site's questions since the last load of yours, and whether you stopped it. */
  sites: Map<string, { count: number; stopped: boolean }>;
  /** When a card last came up here, or you last answered one. */
  lastAsked: number;
  /** The navigation under way is yours. */
  yours: boolean;
  /** How many unseen answers can go at once now, and since when. */
  budget: number;
  budgetAt: number;
  card: DialogCard | null;
  cardTimer: ReturnType<typeof setTimeout> | undefined;
  look: ReturnType<typeof setInterval> | undefined;
  /** Chromium counts a question as open whose frame went. */
  owed: boolean;
  /** Chord's own `alert`, asked of the page it's on now, until it's done. */
  releasing: object | null;
}

/** More than anyone reads in a card; Chromium stops at 10,240. */
const MESSAGE_MAX = 2000;
/** A `prompt`'s suggested answer: as long as Chromium lets a message be, which it doesn't hold a suggestion to. What you type has room beyond it. */
const SUGGESTED_MAX = 10_240;
/** How often Chord looks whether a frame that asks is still there. */
const LOOK_MS = 400;
/** A card's view waits this long for the page's next question before it goes. */
const CARD_KEPT_MS = 30_000;
/** A page that couldn't run Chord's own `alert` is asked again after this. */
const RELEASE_AGAIN_MS = 1000;
/** Answers nobody sees: this many at once, then one each QUIET_MS. */
const QUIET_BURST = 50;
const QUIET_MS = 100;

/** How long after your click or key in a page a load is yours by it (tabs.ts' YOURS_MS). */
const YOURS_MS = 1000;

/**
 * Whether the load starting in a tab is yours, so its page's questions count from none again:
 *
 * - no page started it, and Chord calls one you asked for (the address bar, Reload, Back, Forward: `called`);
 * - or you clicked or pressed a key in the page just before, and after its last card: a link, a form, the mouse's Back
 *   (which Chromium does by itself). An old click, or the one that led to the card, makes nothing yours.
 */
export function startsAfresh(load: { byPage: boolean; called: boolean; lastInput: number; lastAsked: number; now: number }): boolean {
  if (!load.byPage && load.called) return true;
  return load.lastInput > load.lastAsked && load.now - load.lastInput < YOURS_MS;
}

/** The site a page's count and stop are kept for: a web page's, an extension's own, or one for every page that has none. */
const askingSite = (url: string): string => siteOf(hostOf(url.replace(/^blob:/, '')) ?? /^chrome-extension:\/\/([a-p]+)/.exec(url)?.[1] ?? '');

const KINDS = new Set(['alert', 'confirm', 'prompt']);

/** The page's words as plain text: no control characters but its line breaks and tabs, and only as much as can be read. */
function readable(message: string, max = MESSAGE_MAX): string {
  // eslint-disable-next-line no-control-regex
  const plain = message.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
  return plain.length > max ? `${cut(plain, max).trimEnd()}…` : plain;
}

/** The first `max` of it, never half a character. */
function cut(text: string, max: number): string {
  return text.length > max ? text.slice(0, /[\ud800-\udbff]/.test(text[max - 1]!) ? max - 1 : max) : text;
}

/** The longest name the store takes. One loaded from a folder may have a paragraph for its name, which would read as Chord's words. */
const EXTENSION_NAME_MAX = 75;

/** Who asks, from the frame's origin as Chromium has it. */
function askerOf(frame: Pick<AskingFrame, 'origin' | 'parent'>, extensionName: (id: string) => string | null): PageDialog['who'] {
  const other = frame.parent ? 'part' : 'page';
  try {
    const { protocol, host } = new URL(frame.origin);
    if ((protocol === 'http:' || protocol === 'https:') && host) return { site: host };
    if (protocol === 'chrome-extension:') {
      const name = cleanName((extensionName(host) ?? '').replace(/\s+/g, ' '));
      if (name) return { extension: name.length > EXTENSION_NAME_MAX ? `${cut(name, EXTENSION_NAME_MAX).trimEnd()}…` : name };
    }
  } catch {
    // "null": a sandboxed frame, a page with no site.
  }
  return other;
}

/** An extension's name, as one of these pages' profiles has it: each profile has its own. */
export function extensionAmong(pages: readonly Pick<WebContents, 'session'>[], id: string): string | null {
  for (const { session } of pages) {
    const name = session.extensions.getExtension(id)?.name;
    if (name) return name;
  }
  return null;
}

/** Places a card names before it counts the rest. */
const NAMED_MAX = 2;

/** Which pages would be left, by their top frames. */
export function leavingPages(frames: readonly Pick<AskingFrame, 'origin'>[], extensionName: (id: string) => string | null): LeavingPages {
  const names = new Map<string, LeavingPages['names'][number]>();
  let unnamed = 0;
  for (const { origin } of frames) {
    const who = askerOf({ origin, parent: null }, extensionName);
    if (typeof who === 'string') unnamed = 1;
    else names.set(JSON.stringify(who), who);
  }
  const named = [...names.values()].slice(0, NAMED_MAX);
  return { pages: frames.length, names: named, more: named.length === 0 ? 0 : names.size - named.length + unnamed };
}

export class PageDialogs {
  private readonly pages = new Map<WebContents, Page>();
  /** Closing, and not gone yet: whatever they ask now is Cancel at once. */
  private readonly closing = new WeakSet<WebContents>();
  private nextId = 1;

  constructor(private readonly deps: PageDialogDeps) {}

  /** A page of yours as it's made (a tab's, Peek's, a mini window's, a popup's): its questions are Chord's from now on. */
  attach(contents: WebContents): void {
    const events = contents as unknown as NodeJS.EventEmitter;
    events.removeAllListeners('-run-dialog');
    events.removeAllListeners('-cancel-dialogs');
    events.on('-run-dialog', (info: RunDialog, answer: Answer) => this.asked(contents, info, answer));
    events.on('-cancel-dialogs', () => this.letGo(contents));
    contents.on('render-process-gone', () => this.letGo(contents, true));
    // Before it's destroyed, with its frames still there to answer (above). Undocumented, as tabs.ts' closeTabWithPage has it.
    events.on('close', () => {
      // First: the answer lets its script run on, and ask again.
      this.closing.add(contents);
      this.letGo(contents, true);
    });
    contents.once('destroyed', () => {
      const page = this.pages.get(contents);
      this.pages.delete(contents);
      if (!page) return;
      // Answered as it closed (`close`), or its process is gone: nothing is sent to a page that's gone.
      clearInterval(page.look);
      clearTimeout(page.cardTimer);
      page.card?.close();
      if (page.asks.length > 0) this.deps.changed(contents, false);
      this.drop(page, (ask) => Boolean(ask.leaving));
    });
  }

  /**
   * The page's tab starts to go elsewhere. The navigation waits for the page's own question, so that's Cancel (above).
   * `yours`: whether it's a load of yours, told when a card last came up there (`startsAfresh`).
   */
  leaving(contents: WebContents, yours: (lastAsked: number) => boolean): void {
    this.letGo(contents);
    const page = this.pages.get(contents);
    if (page) page.yours = yours(page.lastAsked);
  }

  /** Its tab has another page (or the same one again). Yours, it may ask as any page does. */
  arrived(contents: WebContents): void {
    const page = this.pages.get(contents);
    if (!page) return;
    if (page.yours) page.sites.clear();
    page.yours = false;
    // What you'd have left is gone: whatever else was to go with it, stays.
    if (this.drop(page, (ask) => Boolean(ask.leaving)).length > 0) this.next(page);
    // One that went with the last page, and couldn't be seen to there (a page that crashed never answers).
    page.releasing = null;
    this.release(page);
  }

  /**
   * Whether to leave (#144, leave-guard.ts), over this page: `answered` once, with *Stay* if the page goes, crashes or
   * closes first. Asked again before you answer, the new one takes its place, and the old one hears null.
   */
  askToLeave(contents: WebContents, leave: LeavingPages, answered: (leave: boolean | null) => void): void {
    if (contents.isDestroyed()) return;
    const page = this.pageFor(contents);
    const answer: Answer = (ok) => answered(ok);
    const up = page.asks.find((ask) => ask.leaving);
    const replaced = () => answered(null);
    if (up) {
      const before = up.replaced;
      Object.assign(up, { answer, replaced });
      before?.();
      if (JSON.stringify(up.dialog.leave) === JSON.stringify(leave)) return;
      up.dialog = { ...up.dialog, leave };
      up.id = this.nextId++;
      return page.card?.update();
    }
    this.push(page, { id: this.nextId++, dialog: { kind: 'leave', who: 'page', message: '', text: '', leave }, processId: 0, routingId: 0, again: false, answer, leaving: true, replaced });
  }

  /** Whether the page waits for an answer of its own (never Chord's own question). */
  waits(contents: WebContents): boolean {
    return this.pages.get(contents)?.asks.some((ask) => !ask.leaving) ?? false;
  }

  /** Whether you stopped the messages of the site it's on now. */
  stoppedIn(contents: WebContents): boolean {
    const page = this.pages.get(contents);
    return Boolean(page && !contents.isDestroyed() && page.sites.get(askingSite(this.deps.address(contents)))?.stopped);
  }

  /** Whether the card that asks to leave is up over it. */
  askedToLeave(contents: WebContents): boolean {
    return this.pages.get(contents)?.asks.some((ask) => ask.leaving) ?? false;
  }

  /** The question the page's card shows: its oldest. */
  current(contents: WebContents): PageDialog | null {
    const ask = this.pages.get(contents)?.asks[0];
    return ask ? { id: ask.id, ...ask.dialog, again: ask.again } : null;
  }

  /** The card drew this question: it shows, if it's still the one. */
  drawn(contents: WebContents, id: number): void {
    const page = this.pages.get(contents);
    if (page?.asks[0]?.id === id) page.card?.show();
  }

  /** Your answer, from that page's own card, to the question it shows. */
  respond(contents: WebContents, id: number, answer: { ok: boolean; text: string; stop: boolean }): void {
    const page = this.pages.get(contents);
    const ask = page?.asks[0];
    if (!page || ask?.id !== id) return;
    page.asks.shift();
    if (ask.leaving) {
      // First: what it does (the page closes) finds no card.
      this.next(page);
      return ask.answer(answer.ok, '');
    }
    page.lastAsked = Date.now();
    this.settle(page, ask, answer.ok, answer.ok && ask.dialog.kind === 'prompt' ? answer.text : '');
    if (answer.stop && ask.again) {
      this.siteIn(page).stopped = true;
      for (const other of page.asks.filter((a) => !a.leaving)) this.unseen(page, other);
      page.asks = page.asks.filter((a) => a.leaving);
    }
    this.next(page);
  }

  private pageFor(contents: WebContents): Page {
    let page = this.pages.get(contents);
    if (!page) {
      page = {
        contents,
        asks: [],
        unseen: new Set(),
        sites: new Map(),
        lastAsked: 0,
        yours: false,
        budget: QUIET_BURST,
        budgetAt: Date.now(),
        card: null,
        cardTimer: undefined,
        look: undefined,
        owed: false,
        releasing: null,
      };
      this.pages.set(contents, page);
    }
    return page;
  }

  private siteIn(page: Page): { count: number; stopped: boolean } {
    const site = askingSite(this.deps.address(page.contents));
    let own = page.sites.get(site);
    if (!own) page.sites.set(site, (own = { count: 0, stopped: false }));
    return own;
  }

  private asked(contents: WebContents, info: RunDialog, answer: Answer): void {
    if (contents.isDestroyed()) return;
    // #939: a page Chord is closing asks nothing (a window of the assistant's group too).
    if (this.closing.has(contents) || pageGoing(contents)) return answer(false, '');
    const page = this.pageFor(contents);
    // Chord's own (release, below): answered as it's asked, and that's all it was for.
    if (isReleaseAlert(contents, info.messageText)) {
      page.owed = false;
      return answer(true, '');
    }
    const { frame } = info;
    // Never seen: it has to be there to ask. Named or not, it hears something now.
    if (!frame) return answer(false, '');
    const site = this.siteIn(page);
    const kind = KINDS.has(info.dialogType) ? (info.dialogType as PageDialog['kind']) : 'alert';
    const ask: Ask = {
      id: this.nextId++,
      dialog: {
        kind,
        who: askerOf(frame, (id) => this.deps.extensionName(contents, id)),
        message: readable(info.messageText),
        text: kind === 'prompt' ? cut(info.defaultPromptText, SUGGESTED_MAX) : '',
      },
      processId: frame.processId,
      routingId: frame.routingId,
      again: site.count > 0,
      answer,
    };
    if (this.deps.quiet(contents) || site.stopped) return this.unseen(page, ask);
    site.count++;
    page.lastAsked = Date.now();
    page.look ??= setInterval(() => this.lookFor(page), LOOK_MS);
    this.push(page, ask);
  }

  /** For you, after what waits already. */
  private push(page: Page, ask: Ask): void {
    page.card ??= this.deps.card(page.contents);
    clearTimeout(page.cardTimer);
    page.asks.push(ask);
    if (page.asks.length > 1) return;
    this.deps.changed(page.contents, true);
    page.card.update();
  }

  /** These questions go, unanswered by you: Chord's own is *Stay*; the page's are the caller's to settle. */
  private drop(page: Page, which: (ask: Ask) => boolean): Ask[] {
    const gone = page.asks.filter(which);
    if (gone.length === 0) return gone;
    page.asks = page.asks.filter((ask) => !gone.includes(ask));
    for (const ask of gone) if (ask.leaving) ask.answer(false, '');
    return gone;
  }

  /** Cancel, unseen, in its turn (above). */
  private unseen(page: Page, ask: Ask): void {
    const now = Date.now();
    page.budget = Math.min(QUIET_BURST, page.budget + (now - page.budgetAt) / QUIET_MS);
    page.budgetAt = now;
    if (page.budget >= 1) {
      page.budget--;
      this.settle(page, ask, false, '');
      return this.release(page);
    }
    page.unseen.add(ask);
    setTimeout(() => {
      if (!page.unseen.delete(ask)) return;
      this.settle(page, ask, false, '');
      this.release(page);
    }, QUIET_MS);
  }

  /**
   * One answer, once. Never for a frame that's gone (#738, above): then Chromium still counts it as open, until another
   * is answered.
   */
  private settle(page: Page, ask: Ask, ok: boolean, text: string): void {
    if (page.contents.isDestroyed()) return;
    if (!this.deps.frameHere(ask.processId, ask.routingId)) {
      page.owed = true;
      return;
    }
    page.owed = false;
    ask.answer(ok, text);
  }

  /**
   * Everything the page asks is Cancel now: it's going elsewhere, it crashed, or Electron took its questions back. Chord's
   * own question, whether to leave, goes too if the page does (`gone`).
   */
  private letGo(contents: WebContents, gone = false): void {
    const page = this.pages.get(contents);
    if (!page || contents.isDestroyed()) return;
    const asks = this.drop(page, (ask) => gone || !ask.leaving);
    const all = [...asks.filter((ask) => !ask.leaving), ...page.unseen];
    page.unseen.clear();
    if (all.length === 0 && asks.length === 0) return;
    for (const ask of all) this.settle(page, ask, false, '');
    this.next(page);
  }

  /** Frames that ask and are gone: their questions go, no answer sent. */
  private lookFor(page: Page): void {
    if (page.contents.isDestroyed()) return;
    const gone = page.asks.filter((ask) => !ask.leaving && !this.deps.frameHere(ask.processId, ask.routingId));
    if (gone.length === 0) return;
    page.asks = page.asks.filter((ask) => !gone.includes(ask));
    page.owed = true;
    this.next(page);
  }

  /** After an answer: the page's next question, or the card goes and the page is yours again. */
  private next(page: Page): void {
    if (page.contents.isDestroyed()) return;
    if (page.asks.length > 0) return page.card?.update();
    clearInterval(page.look);
    page.look = undefined;
    if (page.card) {
      page.card.hide();
      page.card.update();
      clearTimeout(page.cardTimer);
      page.cardTimer = setTimeout(() => {
        page.card?.close();
        page.card = null;
      }, CARD_KEPT_MS);
    }
    this.deps.changed(page.contents, false);
    this.release(page);
  }

  /**
   * A question whose frame went, and nothing else waiting to be answered: Chord asks one of its own, so Chromium goes on
   * (above). A page that's busy runs it when it can. One that ran it and asked nothing (a page not allowed dialogs) can't
   * be let go on: the tab is made again.
   */
  private release(page: Page): void {
    const { contents } = page;
    const others = () => page.unseen.size > 0 || page.asks.some((ask) => !ask.leaving);
    if (!page.owed || page.releasing || others() || contents.isDestroyed()) return;
    const mine = (page.releasing = {});
    const done = (ran: boolean) => {
      if (page.releasing !== mine) return;
      page.releasing = null;
      if (contents.isDestroyed() || !page.owed || others()) return;
      if (ran) return this.deps.stuck(contents);
      // It couldn't run there (the page was on its way out, or only just coming): again, or on the page that comes.
      setTimeout(() => this.release(page), RELEASE_AGAIN_MS);
    };
    void (async () => this.deps.run(contents, `alert(${JSON.stringify(releaseToken(contents))})`))().then(
      () => done(true),
      () => done(false),
    );
  }
}
