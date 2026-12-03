/**
 * When a link to another program is asked about, and what may be opened (#712; S22's plan, *When it may ask*, and section E of its
 * checklist). It opens and shows nothing: it's told what happens in the tabs, says which card a tab has, and gives back an address
 * to open only for the person's own yes to that very card (`answer`), or for an *Always* (`ask`, `shown`).
 *
 * - **One ask in all for each click or key in a tab,** and one to start with. A page never earns one by reloading, redirecting or
 *   going on. A tab a page opened by itself shares its opener's.
 * - **A gesture is its document's,** for as long as Chromium's own, and goes with the document. On plain `http:` only with one.
 * - **One card for a tab,** shown only while the tab is on screen, its buttons dead for a moment so a click meant for the page
 *   isn't its. It goes with its document.
 * - ***Not now*** keeps that site and that program quiet for the document, whatever the kind of link. *No app opens this link*
 *   comes once for a site in a document.
 */
import type { AppLink } from './address';
import type { Asker } from './asker';

/** A click or key counts this long: Chromium's own activation. */
export const GESTURE_MS = 5000;
/** A tab a page opens this soon after a click or key is the person's (as a popup is theirs, popup-cap.ts): it has an ask of its own. */
export const OPENED_MS = 1500;
/** A card's buttons do nothing this long after it shows. */
export const DEAD_MS = 500;
/** A card waits this long for its tab to be on screen. */
export const WAIT_MS = 5 * 60_000;

export interface Request {
  link: AppLink;
  asker: Asker;
  /** The program that has it (its name and path, as *Always* is kept for), or null for none. Looked up only once the page may ask. */
  program(): string | null;
  /** Whether the person gave *Always* for this site, kind and program. Asked only where it may be used (`asker.mayRemember`). */
  always(program: string): boolean;
}

/** A card, as it's drawn. Its address stays here: the one who answers says only its `id`. */
export interface Card {
  id: number;
  kind: string;
  program: string | null;
  /** The site that asks; null for an address the person typed. */
  asker: Asker | null;
}

interface Waiting extends Card {
  link: AppLink;
  /** *Always* opens it with no card, once its tab is on screen: only ever waiting while it isn't. */
  always: boolean;
  /** Since when it's been on screen, or waited for that. */
  since: number;
}

/** Asks left, one at most. Shared by a tab and the tabs its page opened by itself. */
interface Allowance {
  left: boolean;
}

interface Tab {
  allowance: Allowance;
  /** When the person last clicked or typed in the document that's there. */
  gestureAt: number | null;
  /** Site and program, or site alone for *no app*: not again in this document. */
  quiet: Set<string>;
  waiting: Waiting | null;
  onScreen: boolean;
}

const about = (origin: string, program: string | null) => `${origin}\n${program ?? ''}`;

export class Asking<Id> {
  private readonly tabs = new Map<Id, Tab>();
  private nextId = 1;

  constructor(private readonly now: () => number = Date.now) {}

  /** A tab there is. `by`: the tab whose page opened it. With no click or key of the person's just before, it has no ask of its own. */
  opened(id: Id, by?: Id): void {
    const from = by === undefined ? undefined : this.tabs.get(by);
    const opener = from?.gestureAt != null && this.now() - from.gestureAt <= OPENED_MS ? undefined : from;
    this.tabs.set(id, { allowance: opener?.allowance ?? { left: true }, gestureAt: null, quiet: new Set(), waiting: null, onScreen: false });
  }

  closed(id: Id): void {
    this.tabs.delete(id);
  }

  /** The person pressed a button of the mouse in the page, or a key the page got. Never an agent's or the assistant's. */
  pressed(id: Id): void {
    const tab = this.tabs.get(id);
    if (!tab) return;
    tab.allowance.left = true;
    tab.gestureAt = this.now();
  }

  /** Its main frame has another document: what the last one had, and its card, go. An address the person typed isn't the document's. */
  committed(id: Id): void {
    const tab = this.tabs.get(id);
    if (!tab) return;
    tab.gestureAt = null;
    tab.quiet.clear();
    if (tab.waiting?.asker) tab.waiting = null;
  }

  /** The person went elsewhere in the tab (an address, a bookmark, back): a typed link's card goes too. */
  left(id: Id): void {
    const tab = this.tabs.get(id);
    if (tab) tab.waiting = null;
  }

  /** The tab came on screen, or went off it. The link to open now, if one waited for that with *Always*. */
  shown(id: Id, onScreen: boolean): AppLink | null {
    const tab = this.tabs.get(id);
    if (!tab || tab.onScreen === onScreen) return null;
    const waiting = this.waitingIn(tab);
    tab.onScreen = onScreen;
    if (!waiting) return null;
    waiting.since = this.now();
    if (!waiting.always) return null;
    tab.waiting = null;
    return waiting.link;
  }

  /** Whether a page may ask now, before its program is looked up. It takes nothing: `ask` does. */
  mayAsk(id: Id, asker: Asker): boolean {
    const tab = this.tabs.get(id);
    if (!tab || !tab.allowance.left || this.waitingIn(tab)) return false;
    return asker.secure || (tab.gestureAt !== null && this.now() - tab.gestureAt <= GESTURE_MS);
  }

  /** A page asked. The link to open now with *Always*; otherwise null, and `card` says whether there's one to show. */
  ask(id: Id, { link, asker, program: find, always: given }: Request): AppLink | null {
    const tab = this.tabs.get(id);
    if (!tab || !this.mayAsk(id, asker)) return null;
    const program = find();
    const what = about(asker.origin, program);
    if (tab.quiet.has(what)) return null;
    tab.allowance.left = false;
    // Once for a site in a document: said, whatever is answered.
    if (program === null) tab.quiet.add(what);
    const always = program !== null && asker.mayRemember && given(program);
    if (always && tab.onScreen) return link;
    tab.waiting = { id: this.nextId++, kind: link.kind, program, asker, link, always, since: this.now() };
    return null;
  }

  /** The person typed the address: asked as a link is, in place of a page's own card, and never counted as the page's. */
  typed(id: Id, link: AppLink, program: string | null): void {
    const tab = this.tabs.get(id);
    if (!tab) return;
    tab.waiting = { id: this.nextId++, kind: link.kind, program, asker: null, link, always: false, since: this.now() };
  }

  /** The card to show over a tab, if it has one and is on screen. */
  card(id: Id): Card | null {
    const tab = this.tabs.get(id);
    const waiting = tab?.onScreen ? this.waitingIn(tab) : null;
    return waiting ? { id: waiting.id, kind: waiting.kind, program: waiting.program, asker: waiting.asker } : null;
  }

  /**
   * The person answered a card. The link to open, for a yes to the card that's there, on screen, long enough to have been meant.
   * Anything else opens nothing; too soon, or a card that's gone, changes nothing either.
   */
  answer(id: Id, cardId: number, yes: boolean): AppLink | null {
    const tab = this.tabs.get(id);
    if (!tab?.waiting || this.card(id)?.id !== cardId || this.now() - tab.waiting.since < DEAD_MS) return null;
    const { link, program, asker } = tab.waiting;
    tab.waiting = null;
    if (yes && program !== null) return link;
    if (asker) tab.quiet.add(about(asker.origin, program));
    return null;
  }

  /** What waits in a tab, if it hasn't waited too long. */
  private waitingIn(tab: Tab): Waiting | null {
    if (tab.waiting && !tab.onScreen && this.now() - tab.waiting.since > WAIT_MS) tab.waiting = null;
    return tab.waiting;
  }
}
