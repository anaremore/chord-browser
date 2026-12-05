/**
 * Adding an extension asks you first (#591; docs/decisions/S24-extension-permissions): once its package is checked and unpacked, and before
 * anything of it is loaded, a card says what it asks for. This is the cards and your answers; index.ts does the adding.
 */
import type { WindowId } from '@chord/core';
import { accessLines, extensionName, isALot, type ExtensionAccess } from '@chord/core/extension-access';
import type { ExtensionAddCard } from '@chord/ipc';

export interface AddingDeps {
  /** A normal window that shows this profile, the last used first; else the last used one. Never a private one. */
  windowFor(profileId: string): WindowId | undefined;
  isNormal(windowId: WindowId): boolean;
  /** Whether any chord has this profile's sign-ins. */
  hasChord(profileId: string): boolean;
  /** The chord's name, if it alone has them. */
  chordOf(profileId: string): string | null;
  /** The windows' cards are as `cardFor` says by now. */
  cardsChanged(): void;
  /** This window in front, if you're in Chord. The keyboard stays where it is. */
  show(windowId: WindowId): void;
  openStore(windowId: WindowId, extensionId: string): void;
}

/** One that's unpacked, and waits for your answer. */
export interface Asked {
  profileId: string;
  id: string;
  name: string;
  icon: string | null;
  asks: ExtensionAccess;
}

interface Waiting {
  windowId: WindowId;
  extension: Asked;
  card: ExtensionAddCard;
  answer(add: boolean): void;
}

export class AddCards {
  /** In the order they were asked for: a window shows its first. */
  private readonly waiting: Waiting[] = [];
  private nextId = 1;

  constructor(private readonly deps: AddingDeps) {}

  /** Whether to add it. `from`: the window it was asked for in, or none (Settings). Its window closing is a no. */
  ask(extension: Asked, from?: WindowId): Promise<boolean> {
    const { profileId, name, icon, asks } = extension;
    if (!this.deps.hasChord(profileId)) return Promise.resolve(false);
    const windowId = from !== undefined && this.deps.isNormal(from) ? from : this.deps.windowFor(profileId);
    if (windowId === undefined) return Promise.reject(new Error('Open a Chord window first, so Chord can ask you about it.'));
    const card = { id: this.nextId++, name: extensionName(name, 'this extension'), icon, chord: this.deps.chordOf(profileId), lines: accessLines(asks), lot: isALot(asks) };
    return new Promise((resolve) => {
      this.waiting.push({ windowId, extension, card, answer: resolve });
      this.deps.cardsChanged();
      this.deps.show(windowId);
    });
  }

  /** Asked for once more while its card waits: that card's window is shown. */
  again(profileId: string, id: string): void {
    const waiting = this.waiting.find(({ extension }) => extension.profileId === profileId && extension.id === id);
    if (waiting) this.deps.show(waiting.windowId);
  }

  cardFor(windowId: WindowId): ExtensionAddCard | null {
    return this.waiting.find((w) => w.windowId === windowId)?.card ?? null;
  }

  /** Your answer, to the card with this number, which this window shows. */
  respond(windowId: WindowId, id: number, answer: 'add' | 'cancel' | 'store'): void {
    const at = this.waiting.findIndex((w) => w.windowId === windowId);
    const waiting = this.waiting[at];
    if (waiting?.card.id !== id) return;
    if (answer === 'store') return this.deps.openStore(windowId, waiting.extension.id);
    this.waiting.splice(at, 1);
    this.deps.cardsChanged();
    waiting.answer(answer === 'add');
  }

  windowClosed(windowId: WindowId): void {
    this.no((waiting) => waiting.windowId === windowId);
  }

  /** A chord was deleted, or shares another's sign-ins now: what was to be added to it isn't. */
  chordsChanged(): void {
    if (this.no(({ extension }) => !this.deps.hasChord(extension.profileId))) this.deps.cardsChanged();
  }

  private no(which: (waiting: Waiting) => boolean): boolean {
    const gone = this.waiting.filter(which);
    for (const waiting of gone) {
      this.waiting.splice(this.waiting.indexOf(waiting), 1);
      waiting.answer(false);
    }
    return gone.length > 0;
  }
}
