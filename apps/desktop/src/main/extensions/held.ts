/**
 * An update that asks for more than you agreed to (#591; docs/decisions/S24-extension-permissions): it isn't installed, the old version runs on,
 * and you're told once, in a toast. Its card opens only from that, or from Settings. What's held is in the extension's record (core's
 * extension-access.ts); this is the telling, the cards and your answer. Getting the update, and putting it in, is index.ts's.
 */
import { extensionKey, type InstalledExtension, type WindowId } from '@chord/core';
import { agreedTo, extensionName, heldLines, isNews, NONE, toldOf, waiting, type ExtensionAccess } from '@chord/core/extension-access';
import type { ExtensionUpdateCard, ToastAction } from '@chord/ipc';

export interface HeldDeps {
  installed(): readonly InstalledExtension[];
  record(extension: InstalledExtension): void;
  /** What the version that's installed requires. */
  has(e: InstalledExtension): ExtensionAccess;
  /** Its icon, as Settings has it. */
  icon(e: InstalledExtension): string | null;
  /** A normal window that shows this profile, the last used first; else the last used one. Never a private one. */
  windowFor(profileId: string): WindowId | undefined;
  isNormal(windowId: WindowId): boolean;
  /** You're in this window now: what it shows is seen. */
  hasFocus(windowId: WindowId): boolean;
  /** False when nobody can see it now (presenting). */
  toast(windowId: WindowId, id: string, message: string, action?: ToastAction): boolean;
  /** The windows' cards are as `cardFor` says by now. */
  cardsChanged(): void;
  /** Its window in front, and the keyboard in its card. */
  show(windowId: WindowId): void;
  /** Gets the store's newest now, and puts it in if it asks for nothing beyond what was agreed to and `allowed`. */
  update(e: InstalledExtension, allowed: ExtensionAccess): Promise<UpdateOutcome>;
}

/** What came of getting an update: `later` is one that Chord couldn't put in now, though nothing's wrong with it (index.ts's rulesets). */
export type UpdateOutcome = 'in' | 'held' | 'gone' | 'later';

interface Card {
  id: number;
  key: string;
  /** What it lists. With another list it's another card. */
  lists: ReturnType<typeof heldLines>;
}

const same = (a: Card['lists'], b: Card['lists']) => JSON.stringify(a) === JSON.stringify(b);

export class HeldUpdates {
  private readonly cards = new Map<WindowId, Card>();
  private nextId = 1;
  /** Updates you said yes to that are on their way in (by extensionKey). */
  private readonly going = new Set<string>();

  constructor(private readonly deps: HeldDeps) {}

  private find(key: string): InstalledExtension | undefined {
    return this.deps.installed().find((e) => extensionKey(e.profileId, e.id) === key);
  }

  private lists(e: InstalledExtension): Card['lists'] {
    return heldLines(e.access ?? agreedTo(NONE), this.deps.has(e));
  }

  /** Whether its held update is about what it has, too: Chord doesn't know that you agreed to it. */
  already(e: InstalledExtension): boolean {
    return this.lists(e).already.length > 0;
  }

  /**
   * Tells you of each that asks for something you haven't been told of, if you're in the window that shows its toast. If you aren't, it's told
   * once you are: this is called at each check, and as a window gets the focus.
   */
  tell(): void {
    for (const e of this.deps.installed()) {
      if (!e.access || !isNews(e.access)) continue;
      const windowId = this.deps.windowFor(e.profileId);
      if (windowId === undefined || !this.deps.hasFocus(windowId)) continue;
      const shown = this.deps.toast(windowId, `extension-update:${extensionKey(e.profileId, e.id)}`, `${extensionName(e.name)}’s update ${this.already(e) ? 'needs your OK' : 'asks for more'}`, { label: 'Review', extensionUpdate: { profileId: e.profileId, id: e.id } });
      if (shown) this.deps.record({ ...e, access: toldOf(e.access) });
    }
  }

  /** *Review*, from the toast or from Settings. */
  review(profileId: string, id: string, from?: WindowId): void {
    const key = extensionKey(profileId, id);
    const e = this.find(key);
    if (!e?.access?.held || this.going.has(key)) return;
    const windowId = from !== undefined && this.deps.isNormal(from) ? from : this.deps.windowFor(profileId);
    if (windowId === undefined) return;
    // You've given it all that since: there's nothing left to ask you.
    if (!waiting(e.access)) return void this.go(windowId, key, NONE);
    this.cards.set(windowId, { id: this.nextId++, key, lists: this.lists(e) });
    this.deps.cardsChanged();
    this.deps.show(windowId);
  }

  /** The card a window shows, if it has one. Gone with what it's about, or once there's nothing left to ask you, and another once it has something else to list: the update asks for that, or you took back what you'd given. */
  cardFor(windowId: WindowId): ExtensionUpdateCard | null {
    const card = this.cards.get(windowId);
    if (!card) return null;
    const e = this.find(card.key);
    if (!e || !waiting(e.access)) {
      this.cards.delete(windowId);
      return null;
    }
    const lists = this.lists(e);
    if (!same(card.lists, lists)) Object.assign(card, { id: this.nextId++, lists });
    return { id: card.id, name: extensionName(e.name), icon: this.deps.icon(e), already: lists.already, lines: lists.fresh };
  }

  /** Your answer, to the card with this number in this window. */
  async answer(windowId: WindowId, id: number, update: boolean): Promise<void> {
    const card = this.cards.get(windowId);
    // As the window has it now: one whose list has changed is another by this.
    if (!card || this.cardFor(windowId)?.id !== id) return;
    const { key, lists } = card;
    this.cards.delete(windowId);
    const e = this.find(key)!;
    if (isNews(e.access!)) this.deps.record({ ...e, access: toldOf(e.access!) });
    this.deps.cardsChanged();
    if (update) await this.go(windowId, key, lists.shown);
  }

  windowClosed(windowId: WindowId): void {
    this.cards.delete(windowId);
  }

  private async go(windowId: WindowId, key: string, allowed: ExtensionAccess): Promise<void> {
    if (this.going.has(key)) return;
    this.going.add(key);
    let came: UpdateOutcome | { problem: string };
    try {
      came = await this.deps.update(this.find(key)!, allowed);
    } catch (error) {
      came = { problem: error instanceof Error ? error.message : String(error) };
    } finally {
      this.going.delete(key);
    }
    const now = this.find(key);
    // Removed meanwhile: there's nothing to say of it.
    if (!now || came === 'gone') return;
    const where = this.deps.isNormal(windowId) ? windowId : this.deps.windowFor(now.profileId);
    if (where === undefined) return;
    // The store had another by then, and it asks for something the card didn't show.
    if (came === 'held') return this.review(now.profileId, now.id, where);
    const name = extensionName(now.name);
    const message = came === 'in' ? `Updated ${name}` : came === 'later' ? `Couldn’t update ${name} now. Try again later.` : `Couldn’t update ${name}: ${came.problem}`;
    this.deps.toast(where, `extension-update:${key}`, message);
  }
}
