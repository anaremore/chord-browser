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
import type { WebContents, WebFrameMain } from 'electron';
import { appLink, LONGEST_ELSEWHERE, type AppLink } from './address';
import { askerOf, websiteOf, type Navigation } from './asker';
import { Asking, type Pending, type Yes } from './asking';
import { kindName, programName } from './program';

export interface AppLinksDeps {
  /** The tab whose page this is, as it is now, or Peek's page while it's open (#904): never a mini window's or a popup's (they've no card yet). */
  nodeFor(contents: WebContents): NodeId | undefined;
  /** An outside agent's tab: it opens nothing. */
  agentTab(nodeId: NodeId): boolean;
  /** Said to that agent, with its next result. */
  tellAgent(nodeId: NodeId, kind: string): void;
  /** Whether the tab is still one of the person's. */
  exists(nodeId: NodeId): boolean;
  /** Chord's own name, as the system has it: its own kinds of link, or the web's where it's the default browser, open no other program. */
  own: string;
  /** The system's name for the program a link opens; empty for none. A promise where asking takes a while (Linux); one that rejects couldn't tell. */
  nameOf(link: AppLink): string | Promise<string>;
  /** Its icon, as a data: address, once the system has it; null without one. */
  iconOf(link: AppLink): Promise<string | null>;
  /** Hands the link to its program. Rejects if the system says it couldn't. */
  open(link: AppLink): Promise<void>;
  /** It couldn't be opened after all (Linux never says), or that program isn't there for it any more. */
  failed(nodeId: NodeId, program: string): void;
  /** A card came, went or changed. */
  changed(): void;
  platform?: NodeJS.Platform;
}

/** A navigation under way in one frame, and the last address it's for (empty for one too long to open anything: it isn't kept). */
interface Going extends Omit<Navigation, 'page'> {
  through: string[];
  url: string;
  site: string;
  at: number;
}

/** Frames a page has on their way at once: the oldest goes first. */
const GOING_KEPT = 64;
const where = (url: string): Pick<Going, 'url' | 'site'> => ({ url: url.length > LONGEST_ELSEWHERE ? '' : url, site: (/^https?:/i.test(url) && websiteOf(url)) || 'null' });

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
  /** The last yes in each tab, while its program is looked up once more. */
  private readonly opening = new Map<NodeId, Yes>();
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
      const frame = frameIdOf(details);
      going.delete(frame);
      if (going.size >= GOING_KEPT) going.delete(going.keys().next().value!);
      going.set(frame, { by: originOf(details.initiator), main: details.isMainFrame, through: [], ...where(details.url), at: this.now() });
    });
    contents.on('will-redirect', (details) => {
      const one = going.get(frameIdOf(details));
      if (!one) return;
      one.through.push(one.site);
      Object.assign(one, where(details.url), { at: this.now() });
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
    this.opening.delete(nodeId);
    this.asking.closed(nodeId);
  }

  /** The person clicked in the tab's page, or pressed a key it got (keyboard.ts' watchYourHands). */
  pressed(nodeId: NodeId): void {
    this.asking.pressed(nodeId);
  }

  /** The person sent the tab elsewhere. */
  left(nodeId: NodeId): void {
    this.opening.delete(nodeId);
    this.asking.left(nodeId);
  }

  /** A page asked Electron to open a program. It's been refused already: this is whether the person is asked. */
  requested(contents: WebContents, url: string): void {
    this.asked(contents, url, this.take(contents, url));
  }

  /** Whether the page itself could ask for one that wants a new tab: nothing's made to find out who wants it otherwise. */
  mayAsk(contents: WebContents, url: string): boolean {
    const nodeId = this.deps.nodeFor(contents);
    const link = appLink(url, this.deps.platform);
    const page = originOf(contents.mainFrame);
    const asker = askerOf({ by: page, page: page ?? '', main: true, through: [] });
    return Boolean(nodeId && link && asker && !this.deps.agentTab(nodeId) && this.asking.could(nodeId, link.kind, asker.secure));
  }

  /** A page, or a frame in it, wants one in a new tab: asked in its place, with no tab (tabs.ts' programLink). `by`: who started it, null when that's gone. */
  newTab(contents: WebContents, url: string, by: WebFrameMain | null): void {
    this.asked(contents, url, { by: originOf(by), main: true, through: [] });
  }

  private asked(contents: WebContents, url: string, going: Omit<Navigation, 'page'> | null): void {
    const nodeId = this.deps.nodeFor(contents);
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
      if (name === null) {
        // Nothing true to say of a page's. An address the person entered is never without an answer.
        if (this.asking.unknown(nodeId, pending) && !pending.asker) this.deps.failed(nodeId, `this “${kindName(pending.link.kind)}” link`);
      } else if (this.asking.found(nodeId, pending, name)) this.deps.changed();
    });
  }

  /** The name for a link's program, made fit for a card: empty for none, or Chord itself; null when it couldn't be told. */
  private named(link: AppLink, then: (name: string | null) => void): void {
    const other = (name: string) => (programName(name) === programName(this.deps.own) ? '' : programName(name));
    const name = this.deps.nameOf(link);
    if (typeof name === 'string') then(other(name));
    else void name.then(other, () => null).then(then);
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

  /**
   * On a yes, by the program the person saw, and no other that took the kind of link since. Not once they've gone elsewhere or
   * closed the tab; its page going on by itself, as many do once they've asked, takes nothing back.
   */
  private open(nodeId: NodeId, answer: Yes): void {
    this.opening.set(nodeId, answer);
    this.named(answer.link, (program) => {
      if (this.opening.get(nodeId) !== answer) return;
      this.opening.delete(nodeId);
      if (program !== answer.program) return this.deps.failed(nodeId, answer.program);
      void this.handOver(answer.link).catch((error: unknown) => {
        // Never the address: a meeting's password can be in it.
        console.warn(`Opening a ${answer.link.kind} link failed:`, error instanceof Error ? error.name : 'unknown');
        this.deps.failed(nodeId, answer.program);
      });
    });
  }

  /** Electron can throw at once for an address it can't read. */
  private async handOver(link: AppLink): Promise<void> {
    await this.deps.open(link);
  }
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
