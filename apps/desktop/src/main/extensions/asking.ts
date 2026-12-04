/**
 * An extension asks for more while you use it (#732; docs/decisions/S24-extension-permissions, *When it may ask*): whether it may, its card,
 * and your answer. It decides and nothing else: what a page is, what a window shows and the giving are index.ts's.
 *
 * What has to hold, in any order of things: never a yes without your answer to a card for exactly that; never two cards of one extension, nor
 * two in one window; and never a yes to a page that's gone.
 */
import { extensionKey, type WindowId } from '@chord/core';
import { accessLines, askedFor, extensionName, isALot, isNothing, isNotGiven, type AccessLine, type Given } from '@chord/core/extension-access';

/** How long a click of yours lets it ask, as in Chromium. */
export const CLICK_MS = 5_000;
/** How long a card's buttons do nothing: from when it came, moved, or you last clicked or pressed a key in its window meanwhile. */
export const DEAD_MS = 500;
/** How long a card waits for you. */
export const WAIT_MS = 5 * 60_000;
/** *Not now* to a card that says the same, and then it isn't asked about until Chord starts again. */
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
  version: string;
  name: string;
  icon: string | null;
  /** As it's loaded: with what it was given. */
  manifest: Readonly<Record<string, unknown>>;
}

export interface AskingDeps {
  /** Null while it's out, loading, or being added, updated or removed, and for one Chord gives nothing (a folder loaded for development). An update that's held is no reason. */
  running(asker: Asker): Running | null;
  /** The window its card goes in, if it may ask from there: its page is a top one and is shown, or a worker has a window of its profile in front. Never a private one. */
  windowFor(asker: Asker): WindowId | undefined;
  /** Its page is there, and is still the one shown in that window; for a worker, that window is still open. */
  stays(asker: Asker, windowId: WindowId): boolean;
  /** Its page is there, shown or not. A worker's always is: nobody else can have its answer. */
  isThere(asker: Asker): boolean;
  /** That window shows another extension's card: one that's being added, or an update's. */
  hasOtherCard(windowId: WindowId): boolean;
  /** The assistant or an agent is doing something that could have set this off. */
  agentActs(asker: Asker): boolean;
  /** It's given this, to this version: true once it has it. */
  give(asker: Asker, more: Given, version: string): Promise<boolean>;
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
  request: unknown;
  fresh: Given;
  card: AskCard;
  /** From when its buttons do something. */
  alive: number;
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
  /** *Not now*, by extension and what its card said. */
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
    this.clicks.set(extensionKey(profileId, id), this.now());
  }

  /**
   * `permissions.request`: true once it has all of it. It throws what Chrome does for what can't be asked for, or without a click. Anything else that's in the way
   * is a no. Up to the card there's no wait, so nothing can come between.
   */
  async ask(asker: Asker, called: unknown): Promise<boolean> {
    // What whoever asked does to its own after this changes nothing.
    const request = structuredClone(called);
    this.look();
    const key = keyOf(asker);
    const running = this.deps.running(asker);
    // Manifest V2's are refused, as ever.
    if (!running || running.manifest['manifest_version'] !== 3) return false;
    const asked = askedFor(running.manifest, request);
    if ('error' in asked) throw new Error(asked.error);
    const { fresh, more, had } = asked;
    if (isNotGiven(fresh)) return true;
    const clicked = this.takeClick(key);
    if (!clicked || this.deps.agentActs(asker)) throw new Error(NO_CLICK);
    const windowId = this.deps.windowFor(asker);
    if (windowId === undefined || this.holds(asker.profileId, asker.id) || this.cards.has(windowId) || this.deps.hasOtherCard(windowId)) return false;
    // Nothing to say of it, as at an install or an update: no card.
    if (isNothing(more)) return await this.give(asker, fresh, running.version);
    const card: AskCard = { id: this.nextId++, name: extensionName(running.name), icon: running.icon, lines: accessLines(more, had), lot: isALot(more, had) };
    if ((this.refusals.get(saidOf(key, card)) ?? 0) >= NOT_NOW) return false;
    const yes = await new Promise<boolean>((answer) => {
      const timer = setTimeout(() => this.end(waiting, false), WAIT_MS);
      timer.unref?.();
      const waiting: Waiting = { asker, key, windowId, running, request, fresh, card, alive: this.now() + DEAD_MS, timer, answer };
      this.cards.set(windowId, waiting);
      // One that can't be shown isn't waited for.
      if (!this.showCards()) this.end(waiting, false);
    });
    return yes && (await this.give(asker, fresh, running.version, windowId));
  }

  /** A card of its own is up, or it's being given what you said yes to: no update starts meanwhile. */
  holds(profileId: string, id: string): boolean {
    const key = extensionKey(profileId, id);
    return this.giving.has(key) || [...this.cards.values()].some((waiting) => waiting.key === key);
  }

  cardFor(windowId: WindowId): AskCard | null {
    return this.cards.get(windowId)?.card ?? null;
  }

  /** Your answer, to the card with this number in this window. Too soon, or for another card, it's nobody's. */
  respond(windowId: WindowId, cardId: number, allow: boolean): void {
    this.look();
    const waiting = this.cards.get(windowId);
    // Pressed too soon: the wait begins anew, so a double click never answers.
    if (waiting && this.now() < waiting.alive) return this.touched(windowId);
    if (waiting?.card.id !== cardId) return;
    const said = saidOf(waiting.key, waiting.card);
    if (allow) this.refusals.delete(said);
    else this.refusals.set(said, (this.refusals.get(said) ?? 0) + 1);
    this.end(waiting, allow);
  }

  /** You clicked or pressed a key in this window: its card's buttons, if they do nothing yet, do nothing for a while longer. */
  touched(windowId: WindowId): void {
    const waiting = this.cards.get(windowId);
    if (waiting && this.now() < waiting.alive) waiting.alive = this.now() + DEAD_MS;
  }

  /** Its card came on screen (the window was full screen, say), or is somewhere else now. */
  moved(windowId: WindowId): void {
    const waiting = this.cards.get(windowId);
    if (waiting) waiting.alive = this.now() + DEAD_MS;
  }

  /** Something changed: a page, a window, an extension. A card whose asker isn't there as it was goes, as a no. */
  look(): void {
    for (const waiting of [...this.cards.values()]) if (!this.stands(waiting)) this.end(waiting, false);
  }

  private stands({ asker, windowId, running, request, fresh, card }: Waiting): boolean {
    const now = this.deps.running(asker);
    if (now === null || now.load !== running.load || !this.deps.stays(asker, windowId)) return false;
    // It can give some back itself, with no load. What the card left out, as it had that already, would come in unsaid.
    const asked = askedFor(now.manifest, request);
    return !('error' in asked) && JSON.stringify([asked.fresh, accessLines(asked.more, asked.had)]) === JSON.stringify([fresh, card.lines]);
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
  private async give(asker: Asker, fresh: Given, version: string, saidIn?: WindowId): Promise<boolean> {
    const key = keyOf(asker);
    this.giving.add(key);
    let given = false;
    try {
      given = await this.deps.give(asker, fresh, version);
    } catch (error) {
      console.error(`Giving ${asker.id} what you allowed failed:`, error);
    } finally {
      this.giving.delete(key);
    }
    if (!given && saidIn !== undefined) this.deps.failed(asker, saidIn);
    return given && this.deps.isThere(asker);
  }

  /** One click gives one ask. */
  private takeClick(key: string): boolean {
    const at = this.clicks.get(key);
    this.clicks.delete(key);
    return at !== undefined && this.now() - at <= CLICK_MS;
  }
}

/** What you said no to is what you read, however it was asked for. */
const saidOf = (key: string, { lines }: AskCard) => JSON.stringify([key, lines]);
