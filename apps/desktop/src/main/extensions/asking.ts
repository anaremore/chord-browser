/**
 * An extension asks for more while you use it (#732; docs/decisions/S24-extension-permissions, *When it may ask*): whether it may, its card,
 * and your answer. It decides and nothing else: what a page is, what a window shows and the giving are index.ts's.
 *
 * What has to hold, in any order of things: never a yes without your answer to a card for exactly that; never two cards of one extension, nor
 * two in one window; and never a yes to a page that's gone.
 */
import { extensionKey, type WindowId } from '@chord/core';
import { accessLines, askedFor, extensionName, givenIn, isNothing, isNotGiven, readRequest, type AccessLine, type Given } from '@chord/core/extension-access';

/** How long a click of yours lets it ask, as in Chromium. */
export const CLICK_MS = 5_000;
/** How long a card's buttons do nothing: from when it's on screen, moved, or you last clicked or pressed a key in its window meanwhile. As long after your answer, a click isn't for another card: it's a double click's second. */
export const DEAD_MS = 500;
/** How long a card waits for you. */
export const WAIT_MS = 5 * 60_000;
/** *Not now* in a row to its cards, whatever they say, and then it isn't asked about until Chord starts again. */
export const NOT_NOW = 2;

/** Chrome's own words, which extensions look for. */
export const NO_CLICK = 'This function must be called during a user gesture';

/** Who asks: one of the extension's own pages, which has its document (another one in its place is another asker), or its worker. */
export interface Asker {
  profileId: string;
  id: string;
  page: object | null;
}

/** An extension that's loaded, with nothing of Chord's under way with it. */
export interface Running {
  /** Another once it's been loaded again, however that came. */
  load: unknown;
  name: string;
  icon: string | null;
  /** As it's loaded: with what it was given. */
  manifest: Readonly<Record<string, unknown>>;
}

export interface AskingDeps {
  /**
   * Null while it's out, loading, or being added, updated or removed, and for one Chord gives nothing (a folder loaded for development). Also from when any of
   * that is queued, as what you take back is: until its turn, the manifest is the old one. An update that's held is no reason.
   */
  running(asker: Asker): Running | null;
  /** The window its card goes in, if it may ask from there: its page is a top one and is shown, or a worker has a window of its profile in front. Never a private one. */
  windowFor(asker: Asker): WindowId | undefined;
  /** Its page is there, and is still the one shown in that window; for a worker, that window is still open. */
  stays(asker: Asker, windowId: WindowId): boolean;
  /** Its page is there, shown or not. A worker's always is: nobody else can have its answer. */
  isThere(asker: Asker): boolean;
  /** That window shows another extension's card: one that's being added, or an update's. */
  hasOtherCard(windowId: WindowId): boolean;
  /** That window is the one you're in. An answer from one that isn't is nobody's: a click that brings it forward isn't meant for its card. */
  inFront(windowId: WindowId): boolean;
  /** The assistant or an agent is doing something that could have set this off. */
  agentActs(asker: Asker): boolean;
  /** It's given this, as this load of it (`Running.load`): true once it has it. A version wouldn't say whether it was removed and added again meanwhile. */
  give(asker: Asker, more: Given, load: unknown): Promise<boolean>;
  /** How long that's waited for, as a turn is (queue.ts). One that never ends would keep it from asking, and from its updates, until Chord starts again. */
  giveLimitMs(): number;
  /** You said yes, and it couldn't be given. */
  failed(asker: Asker, windowId: WindowId): void;
  /** The windows' cards are as `cardFor` says by now. */
  cardsChanged(): void;
}

export interface AskCard {
  id: number;
  name: string;
  icon: string | null;
  lines: AccessLine[];
  /** *Not now* is the highlighted one. */
  lot: boolean;
}

interface Waiting {
  asker: Asker;
  key: string;
  windowId: WindowId;
  running: Running;
  /** What it was called with, and what that would give. */
  request: { permissions: string[]; origins: string[] };
  fresh: Given;
  card: AskCard;
  /** From when its buttons do something; null until you can see it. */
  alive: number | null;
  timer: ReturnType<typeof setTimeout>;
  answer(yes: boolean): void;
}

const keyOf = ({ profileId, id }: Asker) => extensionKey(profileId, id);

export class ExtensionAsks {
  /** By window, so a window has one. */
  private readonly cards = new Map<WindowId, Waiting>();
  /** Those being given something (by extensionKey). */
  private readonly giving = new Set<string>();
  /** Your last click in each (by extensionKey), not used up. */
  private readonly clicks = new Map<string, number>();
  /** When you last answered a card of each (by extensionKey). */
  private readonly answered = new Map<string, number>();
  /** *Not now* in a row to each (by extensionKey). */
  private readonly refusals = new Map<string, number>();
  private nextId = 1;

  constructor(
    private readonly deps: AskingDeps,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** You clicked in a page of its own at the top, or pressed Enter or Space there, or used its button or its menu item. Heard by main, and never an agent's. */
  clicked(profileId: string, id: string): void {
    // A card that's over by now doesn't take this one with it.
    this.look();
    const key = extensionKey(profileId, id);
    const answered = this.answered.get(key);
    if (answered === undefined || this.now() >= answered + DEAD_MS) this.clicks.set(key, this.now());
  }

  /**
   * `permissions.request`: true once it has all of it. It throws what Chrome does for what can't be asked for, or without a click, which is looked for first, as there:
   * nothing it asks for is read before that. Anything else that's in the way is a no. Up to the card there's no wait, so nothing can come between.
   */
  async ask(asker: Asker, called: unknown): Promise<boolean> {
    this.look();
    const key = keyOf(asker);
    const running = this.deps.running(asker);
    // Manifest V2's are refused, as ever.
    if (!running || running.manifest['manifest_version'] !== 3) return false;
    const at = this.clicks.get(key);
    if (at === undefined || this.now() - at > CLICK_MS) throw new Error(NO_CLICK);
    if (this.deps.agentActs(asker)) {
      this.clicks.delete(key);
      throw new Error(NO_CLICK);
    }
    // A copy: what whoever asked does to its own after this changes nothing.
    const request = readRequest(called);
    if ('error' in request) throw new Error(request.error);
    const asked = askedFor(running.manifest, request);
    if ('error' in asked) throw new Error(asked.error);
    const { fresh, more, had } = asked;
    if (isNotGiven(fresh)) return true;
    // One click gives one ask, whatever comes of it.
    this.clicks.delete(key);
    const windowId = this.deps.windowFor(asker);
    if (windowId === undefined || this.holds(asker.profileId, asker.id) || this.cards.has(windowId) || this.deps.hasOtherCard(windowId)) return false;
    // Nothing to say of it, as at an install or an update: no card.
    if (isNothing(more)) return await this.give(asker, fresh, running.load);
    if ((this.refusals.get(key) ?? 0) >= NOT_NOW) return false;
    const lines = accessLines(more, had);
    const card: AskCard = { id: this.nextId++, name: extensionName(running.name), icon: running.icon, lines, lot: lines.some((line) => line.lot) };
    const yes = await new Promise<boolean>((answer) => {
      const timer = setTimeout(() => this.end(waiting, false), WAIT_MS);
      timer.unref?.();
      const waiting: Waiting = { asker, key, windowId, running, request, fresh, card, alive: null, timer, answer };
      this.cards.set(windowId, waiting);
      // One that can't be shown isn't waited for.
      if (!this.showCards()) this.end(waiting, false);
    });
    return yes && (await this.give(asker, fresh, running.load, windowId));
  }

  /** A card of its own is up, or it's being given what you said yes to: no update starts meanwhile. */
  holds(profileId: string, id: string): boolean {
    const key = extensionKey(profileId, id);
    return this.giving.has(key) || [...this.cards.values()].some((waiting) => waiting.key === key);
  }

  /** That window shows a card of this extension's: its popup stays open while the keyboard is in the card. */
  showsIn(windowId: WindowId, profileId: string, id: string): boolean {
    return this.cards.get(windowId)?.key === extensionKey(profileId, id);
  }

  /** A copy: what was asked is what was shown, whatever's done with this. */
  cardFor(windowId: WindowId): AskCard | null {
    return structuredClone(this.cards.get(windowId)?.card ?? null);
  }

  /** Your answer, to the card with this number in this window: only `true` is a yes. Too soon, or for another card, it's nobody's. */
  respond(windowId: WindowId, cardId: number, allow: unknown): void {
    this.look();
    const waiting = this.cards.get(windowId);
    // Pressed too soon: the wait begins anew, so a double click never answers. And from a window you're not in: the wait begins anew too.
    if (waiting && this.isDead(waiting)) return this.touched(windowId);
    if (waiting && !this.deps.inFront(windowId)) return this.moved(windowId);
    if (waiting?.card.id !== cardId) return;
    const { key } = waiting;
    this.answered.set(key, this.now());
    if (allow === true) this.refusals.delete(key);
    else this.refusals.set(key, (this.refusals.get(key) ?? 0) + 1);
    this.end(waiting, allow === true);
  }

  /** This card is on screen in that window, or is there again: its buttons do nothing until then, and for a while after. */
  seen(windowId: WindowId, cardId: number): void {
    const waiting = this.cards.get(windowId);
    if (waiting?.card.id === cardId) waiting.alive = this.now() + DEAD_MS;
  }

  /** You clicked or pressed a key in this window: its card's buttons, if they do nothing yet, do nothing for a while longer. */
  touched(windowId: WindowId): void {
    const waiting = this.cards.get(windowId);
    if (waiting && this.isDead(waiting)) this.moved(windowId);
  }

  /** Its card is somewhere else now. */
  moved(windowId: WindowId): void {
    const waiting = this.cards.get(windowId);
    if (waiting && waiting.alive !== null) waiting.alive = this.now() + DEAD_MS;
  }

  private isDead({ alive }: Waiting): boolean {
    return alive === null || this.now() < alive;
  }

  /** Something changed: a page, a window, an extension, another kind of card. A card whose asker isn't there as it was goes, as a no. */
  look(): void {
    for (const waiting of [...this.cards.values()]) if (!this.stands(waiting)) this.end(waiting, false);
  }

  private stands({ asker, windowId, running, request, fresh, card }: Waiting): boolean {
    try {
      const now = this.deps.running(asker);
      if (now === null || now.load !== running.load || !this.deps.stays(asker, windowId) || this.deps.hasOtherCard(windowId)) return false;
      // Of one load, only what it was given can change: it can give some back itself, and isn't loaded again for that.
      if (JSON.stringify(givenIn(now.manifest)) === JSON.stringify(givenIn(running.manifest))) return true;
      // What the card left out, as it had that already, would come in unsaid.
      const asked = askedFor(now.manifest, request);
      return !('error' in asked) && JSON.stringify([asked.fresh, accessLines(asked.more, asked.had)]) === JSON.stringify([fresh, card.lines]);
    } catch (error) {
      console.error(`Whether ${asker.id} still asks can't be told:`, error);
      return false;
    }
  }

  private end(waiting: Waiting, yes: boolean): void {
    if (this.cards.get(waiting.windowId) !== waiting) return;
    this.cards.delete(waiting.windowId);
    clearTimeout(waiting.timer);
    // What you clicked while it was up was never for the next one.
    this.clicks.delete(waiting.key);
    // Held from here on, with no moment between.
    if (yes) this.giving.add(waiting.key);
    waiting.answer(yes);
    this.showCards();
  }

  private showCards(): boolean {
    try {
      this.deps.cardsChanged();
      return true;
    } catch (error) {
      console.error('Showing what an extension asks for failed:', error);
      return false;
    }
  }

  /** `saidIn`: where you said yes to it. */
  private async give(asker: Asker, fresh: Given, load: unknown, saidIn?: WindowId): Promise<boolean> {
    const key = keyOf(asker);
    this.giving.add(key);
    let given = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<false>((resolve) => {
      timer = setTimeout(() => {
        console.error(`Giving ${asker.id} what you allowed takes too long.`);
        resolve(false);
      }, this.deps.giveLimitMs());
      timer.unref?.();
    });
    try {
      given = await Promise.race([this.deps.give(asker, fresh, load), late]);
    } catch (error) {
      console.error(`Giving ${asker.id} what you allowed failed:`, error);
    } finally {
      clearTimeout(timer);
      this.giving.delete(key);
    }
    if (!given && saidIn !== undefined) this.deps.failed(asker, saidIn);
    return given && this.deps.isThere(asker);
  }
}
