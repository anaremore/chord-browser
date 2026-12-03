/**
 * Links that open another program, from a page's request to the program (#712; S22's plan). The request itself is always refused,
 * at once: an answer kept for later would open the link after its page had gone (measured). What was asked is kept here (asking.ts),
 * the person's card comes from it, and their yes opens the address, made safe (address.ts), by Chord.
 *
 * Who asked comes from the tab's own navigation events right before the request, never from what the request says (asker.ts). A
 * request with none is nobody's: Chord's own load (load-gate.ts stops those), or another tab's doing, whose request comes for
 * the tab that did it.
 */
import type { NodeId } from '@chord/core';
import type { AppLinkPrompt } from '@chord/ipc';
import type { WebContents } from 'electron';
import { appLink, type AppLink } from './address';
import { askerOf, type Navigation } from './asker';
import { Asking, type Pending, type Yes } from './asking';
import { kindName, programName } from './program';

export interface AppLinksDeps {
  /** The tab whose page this is, as it is now: never Peek's, a mini window's or a popup's (they've no card yet). */
  nodeFor(contents: WebContents): NodeId | undefined;
  /** An outside agent's tab: it opens nothing. */
  agentTab(nodeId: NodeId): boolean;
  /** Said to that agent, with its next result. */
  tellAgent(nodeId: NodeId, kind: string): void;
  /** Whether the tab is still one of the person's. */
  exists(nodeId: NodeId): boolean;
  /** The system's name for the program a link opens; empty for none. Chord itself is none. A promise where asking takes a while (Linux). */
  nameOf(link: AppLink): string | Promise<string>;
  /** Its icon, as a data: address, once the system has it; null without one. */
  iconOf(link: AppLink): Promise<string | null>;
  /** Hands the link to its program. Rejects if the system says it couldn't. */
  open(link: AppLink): Promise<void>;
  /** The system couldn't open it after all (Linux never says). */
  failed(nodeId: NodeId, program: string): void;
  /** A card came, went or changed. */
  changed(): void;
  platform?: NodeJS.Platform;
}

/** A navigation under way in one frame, and the last address it's for. */
interface Going extends Omit<Navigation, 'page'> {
  through: string[];
  url: string;
  at: number;
}

/** A request comes within a moment of its navigation's last event (0 to 3 ms, measured): far longer is another one's. */
const JUST_NOW_MS = 2000;

const originOf = (frame: { origin: string } | null | undefined): string | null => {
  try {
    return frame?.origin ?? null;
  } catch {
    return null;
  }
};

export class AppLinks {
  private readonly asking: Asking<NodeId>;
  /** Each page's navigations under way, by frame. */
  private readonly going = new WeakMap<WebContents, Map<number, Going>>();
  private readonly known = new Set<NodeId>();
  /** The card's program's icon, once it came. */
  private icon: { id: number; image: string | null } | null = null;

  constructor(
    private readonly deps: AppLinksDeps,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.asking = new Asking(now);
  }

  /** A tab's page was made. `by`: the tab whose page opened it, null when a page did and its tab isn't known. A tab that slept keeps what it had left: it earns nothing by waking. */
  attach(contents: WebContents, nodeId: NodeId, by?: NodeId | null): void {
    if (!this.known.has(nodeId)) {
      for (const id of this.known) if (!this.deps.exists(id)) this.forget(id);
      this.known.add(nodeId);
      this.asking.opened(nodeId, by);
    }
    const going = new Map<number, Going>();
    this.going.set(contents, going);
    contents.on('did-start-navigation', (details) => {
      if (details.isSameDocument) return;
      going.set(frameIdOf(details), { by: originOf(details.initiator), above: aboveOf(details.initiator), main: details.isMainFrame, through: [], url: details.url, at: this.now() });
    });
    contents.on('will-redirect', (details) => {
      const one = going.get(frameIdOf(details));
      if (!one) return;
      one.through.push(one.url);
      one.url = details.url;
      one.at = this.now();
    });
    // Another document is there: its page's, or the error page of one that couldn't load, which has no did-navigate.
    const another = () => {
      going.clear();
      this.asking.committed(nodeId);
      this.deps.changed();
    };
    contents.on('did-navigate', another);
    contents.on('did-fail-provisional-load', (_event, code, _description, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) another();
    });
    contents.on('render-process-gone', another);
    contents.once('destroyed', () => {
      if (this.deps.exists(nodeId)) this.asking.committed(nodeId);
      else this.forget(nodeId);
      this.deps.changed();
    });
  }

  private forget(nodeId: NodeId): void {
    this.known.delete(nodeId);
    this.asking.closed(nodeId);
  }

  /** The person clicked in the tab's page, or pressed a key it got (keyboard.ts' watchYourHands). */
  pressed(nodeId: NodeId): void {
    this.asking.pressed(nodeId);
  }

  /** The person sent the tab elsewhere. */
  left(nodeId: NodeId): void {
    this.asking.left(nodeId);
  }

  /** A page asked Electron to open a program. It's been refused already: this is whether the person is asked. */
  requested(contents: WebContents, url: string): void {
    const nodeId = this.deps.nodeFor(contents);
    const going = this.take(contents, url);
    const link = appLink(url, this.deps.platform);
    if (!nodeId || !link) return;
    if (this.deps.agentTab(nodeId)) return this.deps.tellAgent(nodeId, kindName(link.kind));
    const asker = going && askerOf({ ...going, page: originOf(contents.mainFrame) ?? '' });
    const pending = asker && this.asking.request(nodeId, link, asker);
    if (pending) this.lookUp(nodeId, pending);
  }

  /** An address for another program that the person entered, for the tab they're in. False for one Chord never opens. */
  typed(nodeId: NodeId, url: string): boolean {
    const link = appLink(url, this.deps.platform);
    if (!link || this.deps.agentTab(nodeId)) return false;
    const pending = this.asking.entered(nodeId, link);
    if (pending) this.lookUp(nodeId, pending);
    return true;
  }

  /** The tabs a card can show over now. Called whenever what's on screen may have changed. */
  onScreen(shown: ReadonlySet<NodeId>): void {
    for (const id of this.known) this.asking.shown(id, shown.has(id));
  }

  /** The tab's window came to the front. */
  refocused(nodeId: NodeId | null): void {
    if (nodeId) this.asking.refocused(nodeId);
  }

  /** The card over a tab, or null. */
  promptFor(nodeId: NodeId | null): AppLinkPrompt | null {
    const card = nodeId ? this.asking.card(nodeId) : null;
    if (!card) return null;
    if (card.program !== null) this.findIcon(card.id, { kind: card.kind, address: `${card.kind}:` });
    return {
      id: card.id,
      program: card.program,
      kind: kindName(card.kind),
      site: card.asker && siteName(card.asker.origin, card.asker.secure),
      icon: this.icon?.id === card.id ? this.icon.image : null,
    };
  }

  /** The person answered the card over a tab. */
  respond(nodeId: NodeId | null, id: number, yes: boolean): void {
    const answer = nodeId ? this.asking.answer(nodeId, id, yes) : null;
    this.deps.changed();
    if (answer) this.open(nodeId!, answer);
  }

  /** The navigation that ended at this address in this page, just now; once. */
  private take(contents: WebContents, url: string): Going | null {
    const going = this.going.get(contents);
    let found: [number, Going] | null = null;
    for (const entry of going ?? []) if (entry[1].url === url && this.now() - entry[1].at <= JUST_NOW_MS && (!found || entry[1].at >= found[1].at)) found = entry;
    if (found) going!.delete(found[0]);
    return found && found[1];
  }

  /** Its program's name, for its card; at once where the system has it at once. */
  private lookUp(nodeId: NodeId, pending: Pending): void {
    this.named(pending.link, (name) => {
      if (this.asking.found(nodeId, pending, name)) this.deps.changed();
    });
  }

  /** The name for a link's program, made fit for a card. Not to be had is none. */
  private named(link: AppLink, then: (name: string) => void): void {
    const name = this.deps.nameOf(link);
    if (typeof name === 'string') then(programName(name));
    else void name.catch(() => '').then((found) => then(programName(found)));
  }

  /** The card doesn't wait for it: up to a second on macOS. */
  private findIcon(id: number, link: AppLink): void {
    if (this.icon?.id === id) return;
    this.icon = { id, image: null };
    void this.deps.iconOf(link).then(
      (image) => {
        if (this.icon?.id !== id || !image) return;
        this.icon.image = image;
        this.deps.changed();
      },
      () => undefined,
    );
  }

  /** On a yes, by the program the person saw: one that took the kind of link since is asked about by itself. */
  private open(nodeId: NodeId, answer: Yes): void {
    this.named(answer.link, (program) => {
      if (program !== answer.program) {
        this.asking.again(nodeId, answer, program);
        return this.deps.changed();
      }
      void this.handOver(answer.link).catch((error: unknown) => {
        // Never the address: a meeting's password can be in it.
        console.warn(`Opening a ${answer.link.kind} link failed:`, error instanceof Error ? error.name : 'unknown');
        this.deps.failed(nodeId, program);
      });
    });
  }

  /** Electron can throw at once for an address it can't read. */
  private async handOver(link: AppLink): Promise<void> {
    await this.deps.open(link);
  }
}

/** The documents around one in a frame, inside out: each could have put it there. */
function aboveOf(frame: { parent: unknown } | null | undefined): string[] {
  const found: string[] = [];
  try {
    for (let at = frame?.parent as { origin: string; parent: unknown } | null; at; at = at.parent as typeof at) found.push(at.origin);
  } catch {
    // Gone meanwhile: nobody's that can be told.
    found.push('null');
  }
  return found;
}

/** Electron gives no frame for one that's gone: the tab's own can't be. */
function frameIdOf(details: { frame?: { frameTreeNodeId: number } | null; isMainFrame: boolean }): number {
  try {
    return details.isMainFrame ? 0 : (details.frame?.frameTreeNodeId ?? -1);
  } catch {
    return -1;
  }
}

/** A site on the card: its host, as on a permission's; with `http://` when anyone on the network could be it. */
const siteName = (origin: string, secure: boolean): string => {
  const { host, protocol } = new URL(origin);
  return secure || protocol === 'https:' ? host : `http://${host}`;
};
