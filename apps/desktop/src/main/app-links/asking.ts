/**
 * When a link to another program is asked about, and what may be opened (#712; S22's plan, *When it may ask*, and section E of its
 * checklist). It opens, shows and looks up nothing: it's told what happens in the tabs, says which card a tab has, and gives back a
 * link only for the person's own yes to that very card (`answer`).
 *
 * - **Two steps.** A request begins in its own tick (`request`), while it's known whose document it is. Its program is looked up
 *   then, which can take a while, and `found` makes the card, unless another document, the person or their own address came over it.
 * - **One ask in all for each click or key in a tab,** and one to start with. A page never earns one by reloading, redirecting or
 *   going on. A tab a page opened shares its opener's until the person clicks in it: one click, one ask.
 * - **A gesture is its document's,** for as long as Chromium's own, and goes with the document. On plain `http:` only with one.
 * - **One card for a tab,** shown only while the tab is on screen, its buttons dead for a moment so a click meant for the page
 *   isn't its. It goes with its document.
 * - ***Not now*** keeps that program quiet for the document, whatever the kind of link and whichever site it's sent through.
 *   *No app opens this link* comes once in a document.
 *
 * - ***Always*** (#899): a link a site's *Always* is for takes its ask and waits for the tab as a card does, but nothing is drawn.
 *   When it's due (`due`) broker.ts checks it all again and opens it, or makes it a card (`ask`).
 */
import type { AppLink } from './address';
import type { Asker } from './asker';

/** A click or key counts this long: Chromium's own activation. */
export const GESTURE_MS = 5000;
/** A card's buttons do nothing this long after it shows. Counted from here, not from when it's drawn. */
export const DEAD_MS = 500;
/** A card waits this long for its tab to be on screen. */
export const WAIT_MS = 5 * 60_000;
/** Kinds looked up for a document between two clicks, each once: a page can make up kinds without end. */
export const KINDS_KEPT = 16;

/** A card, as it's drawn. Its address stays here: the one who answers says only its `id`. */
export interface Card {
  id: number;
  kind: string;
  /** The program's name, or null: nothing opens it. */
  program: string | null;
  /** The site that asks; null for an address the person entered. */
  asker: Asker | null;
}

interface Waiting extends Card {
  link: AppLink;
  /** Since when it's been on screen, or waited for that. */
  since: number;
  /** A site's *Always* is for it: no card, it's opened once it's due. */
  auto: boolean;
}

/** What a yes opens, and the program the person saw. */
export interface Yes {
  link: AppLink;
  program: string;
  /** Who asked; null for an address the person entered. */
  asker: Asker | null;
}

/** A link whose program is being looked up. */
export interface Pending {
  readonly link: AppLink;
  readonly asker: Asker | null;
}

interface Tab {
  /** Whether there's an ask left. One object for a tab and the tabs it opened, until the person clicks in one of them. */
  ask: { left: boolean };
  /** When the person last clicked or typed in the document that's there. */
  gestureAt: number | null;
  /** Programs, and null for *no app*: not again in this document. */
  quiet: Set<string | null>;
  /** What opens each kind this document asked for, as it was looked up: null for none, undefined when that couldn't be told. */
  programs: Map<string, string | null | undefined>;
  pending: Pending | null;
  waiting: Waiting | null;
  onScreen: boolean;
  /** Counts the documents and the person's own goings: one opened with no card is for the one it was asked in. */
  doc: number;
}

export class Asking<Id> {
  private readonly tabs = new Map<Id, Tab>();
  private nextId = 1;

  /** `now`: a clock that never steps back. */
  constructor(private readonly now: () => number = () => performance.now()) {}

  /**
   * A tab there is; told twice, the first counts. `by`: the tab whose page opened it, with a click or not, `noopener` or not; null
   * when a page did and its tab isn't known any more (it closed itself): no ask then, until the person clicks.
   */
  opened(id: Id, by?: Id | null): void {
    if (this.tabs.has(id)) return;
    const ask = by === undefined ? { left: true } : ((by !== null && this.tabs.get(by)?.ask) || { left: false });
    this.tabs.set(id, { ask, gestureAt: null, quiet: new Set(), programs: new Map(), pending: null, waiting: null, onScreen: false, doc: 0 });
  }

  closed(id: Id): void {
    this.tabs.delete(id);
  }

  /** The person pressed a button of the mouse in the page, or a key the page got. Never an agent's or the assistant's. The ask is this tab's alone from here. */
  pressed(id: Id): void {
    const tab = this.tabs.get(id);
    if (!tab) return;
    tab.ask = { left: true };
    tab.gestureAt = this.now();
    tab.programs.clear();
  }

  /**
   * Its main frame has another document, or none (it crashed, or the tab went to sleep): what the last one had, and its card, go. An
   * address the person entered isn't the document's.
   */
  committed(id: Id): void {
    const tab = this.tabs.get(id);
    if (!tab) return;
    tab.doc++;
    tab.gestureAt = null;
    tab.quiet.clear();
    tab.programs.clear();
    if (tab.pending?.asker) tab.pending = null;
    if (tab.waiting?.asker) tab.waiting = null;
  }

  /** The person went elsewhere in the tab (an address, a bookmark, back): the card goes, theirs too. */
  left(id: Id): void {
    const tab = this.tabs.get(id);
    if (!tab) return;
    tab.doc++;
    tab.pending = tab.waiting = null;
  }

  /** Which document the tab has, as `doc` counts them; null for one that isn't known. */
  docOf(id: Id): number | null {
    return this.tabs.get(id)?.doc ?? null;
  }

  /** The tab came on screen, or went off it (its window minimized too). */
  shown(id: Id, onScreen: boolean): void {
    const tab = this.tabs.get(id);
    if (!tab || tab.onScreen === onScreen) return;
    const waiting = this.waitingIn(tab);
    tab.onScreen = onScreen;
    if (waiting) waiting.since = this.now();
  }

  /** Its window came to the front: a click that brought it there isn't the card's. */
  refocused(id: Id): void {
    const tab = this.tabs.get(id);
    if (tab?.waiting && tab.onScreen) tab.waiting.since = this.now();
  }

  /** A page asked: what to look up a program for, or null if it isn't asked about. In the request's own tick: whose it is is known only then. */
  request(id: Id, link: AppLink, asker: Asker): Pending | null {
    const tab = this.tabs.get(id);
    if (!tab || !this.could(id, link.kind, asker.secure)) return null;
    return (tab.pending = { link, asker });
  }

  /** Whether a page in the tab could be asked about for this kind now. `secure`: as Asker's. */
  could(id: Id, kind: string, secure: boolean): boolean {
    const tab = this.tabs.get(id);
    if (!tab || !tab.ask.left || tab.pending || this.waitingIn(tab)) return false;
    if (!secure && (tab.gestureAt === null || this.now() - tab.gestureAt > GESTURE_MS)) return false;
    if (!tab.programs.has(kind)) return tab.programs.size < KINDS_KEPT;
    const known = tab.programs.get(kind);
    return known !== undefined && !tab.quiet.has(known);
  }

  /** The person entered the address: asked as a link is, in place of a page's own, and never counted as the page's. */
  entered(id: Id, link: AppLink): Pending | null {
    const tab = this.tabs.get(id);
    return tab ? (tab.pending = { link, asker: null }) : null;
  }

  /**
   * The program for what was asked was looked up (null or no name: there's none). A card, unless something came over it; or with
   * `auto`, one that a site's *Always* is for, which opens with none once it's due. Whether there is one.
   */
  found(id: Id, pending: Pending, name: string | null, auto = false): boolean {
    const tab = this.tabs.get(id);
    if (!tab || tab.pending !== pending) return false;
    tab.pending = null;
    const program = name || null;
    const { link, asker } = pending;
    if (asker) {
      tab.programs.set(link.kind, program);
      if (!tab.ask.left || tab.quiet.has(program)) return false;
      tab.ask.left = false;
      // Once in a document: said, whatever is answered.
      if (program === null) tab.quiet.add(null);
    }
    tab.waiting = { id: this.nextId++, kind: link.kind, program, asker, link, since: this.now(), auto: auto && program !== null && asker !== null };
    return true;
  }

  /** Its program couldn't be looked up: whether there's one isn't known, so there's no card, and it isn't tried again until the person clicks. Whether it was still asked. */
  unknown(id: Id, pending: Pending): boolean {
    const tab = this.tabs.get(id);
    if (tab?.pending !== pending) return false;
    tab.pending = null;
    if (pending.asker) tab.programs.set(pending.link.kind, undefined);
    return true;
  }

  /** The card to show over a tab, if it has one and is on screen. Never one that a site's *Always* is for. */
  card(id: Id): Card | null {
    const tab = this.tabs.get(id);
    const waiting = tab?.onScreen ? this.waitingIn(tab) : null;
    return waiting && !waiting.auto ? { id: waiting.id, kind: waiting.kind, program: waiting.program, asker: waiting.asker } : null;
  }

  /** One that a site's *Always* is for, on screen now: taken, to be checked again and opened (or made a card, `ask`). */
  due(id: Id): (Yes & { id: number }) | null {
    const tab = this.tabs.get(id);
    const waiting = tab?.onScreen ? this.waitingIn(tab) : null;
    if (!waiting?.auto || waiting.program === null) return null;
    waiting.auto = false;
    tab!.waiting = null;
    return { id: waiting.id, link: waiting.link, program: waiting.program, asker: waiting.asker };
  }

  /**
   * What `due` gave, a card after all: its *Always* didn't hold when it was checked again. It names the app the system has now (null
   * for none), and isn't one that app is quiet for in this document. It's the tab's card, as if just shown.
   */
  ask(id: Id, due: Yes & { id: number }, program: string | null): void {
    const tab = this.tabs.get(id);
    if (!tab || tab.waiting || tab.quiet.has(program)) return;
    // Once in a document, as `found` does: "No app opens this link" is said once, whatever is answered.
    if (program === null && due.asker) tab.quiet.add(null);
    tab.waiting = { id: due.id, kind: due.link.kind, program, asker: due.asker, link: due.link, since: this.now(), auto: false };
  }

  /** What `due` gave, waiting again: its tab went off screen as it was checked. It's due again when the tab is back, as before. */
  again(id: Id, due: Yes & { id: number }): void {
    const tab = this.tabs.get(id);
    if (!tab || tab.waiting) return;
    tab.waiting = { id: due.id, kind: due.link.kind, program: due.program, asker: due.asker, link: due.link, since: this.now(), auto: true };
  }

  /** Whether the tab is on screen now. */
  onScreen(id: Id): boolean {
    return Boolean(this.tabs.get(id)?.onScreen);
  }

  /** The card changed under the pointer (its *Always* box came): its buttons are dead again for a moment. */
  rearm(id: Id, cardId: number): void {
    const tab = this.tabs.get(id);
    if (tab?.waiting?.id === cardId && !tab.waiting.auto) tab.waiting.since = this.now();
  }

  /**
   * The person answered a card. What to open, for a yes to the card that's there, on screen, long enough to have been meant.
   * Anything else opens nothing; too soon, or a card that's gone, changes nothing either.
   */
  answer(id: Id, cardId: number, yes: boolean): Yes | null {
    const tab = this.tabs.get(id);
    if (!tab?.waiting || this.card(id)?.id !== cardId || this.now() - tab.waiting.since < DEAD_MS) return null;
    const { link, program, asker } = tab.waiting;
    tab.waiting = null;
    if (yes && program !== null) return { link, program, asker };
    if (asker) tab.quiet.add(program);
    return null;
  }

  /** What waits in a tab, if it hasn't waited too long. */
  private waitingIn(tab: Tab): Waiting | null {
    if (tab.waiting && !tab.onScreen && this.now() - tab.waiting.since > WAIT_MS) tab.waiting = null;
    return tab.waiting;
  }
}
