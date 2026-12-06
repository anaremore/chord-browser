/**
 * Links that open another program, from a page's request to the program (#712; S22's plan). The request itself is always refused,
 * at once: an answer kept for later would open the link after its page had gone (measured). What was asked is kept here (asking.ts),
 * the person's card comes from it, and their yes opens the address, made safe (address.ts), by Chord.
 *
 * Who asked comes from the tab's own navigation events right before the request, never from what the request says (asker.ts). A
 * request with none is nobody's: Chord's own load (load-gate.ts stops those), or another tab's doing, whose request comes for
 * the tab that did it.
 */
import type { AppLinkAlways, AppLinksAlways, NodeId } from '@chord/core';
import type { AppLinkPrompt } from '@chord/ipc';
import type { WebContents, WebFrameMain } from 'electron';
import { appLink, LONGEST_ELSEWHERE, type AppLink } from './address';
import { fits, mayOffer } from './always';
import { askerOf, websiteOf, type Asker, type Navigation } from './asker';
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
  /** The app's path for a link, resolved (`realpath`): the desktop file's on Linux. Null when there's none or it can't be told. */
  pathOf(link: AppLink): Promise<string | null>;
  /** The person's home folder: macOS's `~/Applications`. */
  home: string;
  /** A private window's profile, for a tab in one: its *Always* is kept here, in memory, never saved (#899, B2). Null for the person's own. */
  privateScope(nodeId: NodeId): string | null;
  /** The saved *Always*, as the state has it now. */
  saved(): AppLinksAlways;
  /** Saves a site's *Always* for a kind of link, or (null) takes it back. Never a private window's. */
  save(origin: string, kind: string, always: AppLinkAlways | null): void;
  /** The assistant is acting in the tab, or did in the last 6 s (`userTabCatching`): what a page asks then is refused, and said in the chat. */
  acting(nodeId: NodeId): boolean;
  refusedActing(nodeId: NodeId, address: string): void;
  /** A toast in the tab's window: *Opened Zoom* with *Stop always*, and after that, its Undo. `token` is the button's, for `toastAct`. */
  toast(nodeId: NodeId, message: string, button: { label: string; token: string }): void;
  now?: () => number;
  platform?: NodeJS.Platform;
}

/** What a toast's button does, by its token. */
interface ToastDoes {
  scope: string | null;
  origin: string;
  kind: string;
  /** What to put back (Undo), or null to take it back (*Stop always*). */
  always: AppLinkAlways | null;
  nodeId: NodeId;
  program: string;
  host: string;
}

/** What's known of a card's app while it's up: its icon, and its path for the *Always* box (S4: by card, not one for all). */
interface CardApp {
  nodeId: NodeId;
  image: string | null;
  path: string | null | undefined;
}

/** Cards' apps kept at once: the oldest goes first. */
const CARD_APPS_KEPT = 16;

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
  /** Each card's app, as it's looked up (by card id). */
  private readonly cardApps = new Map<number, CardApp>();
  /** Private windows' *Always*, by profile: in memory alone (#899, B2). */
  private readonly privateAlways = new Map<string, AppLinksAlways>();
  /** Toasts' buttons, by token. */
  private readonly toasts = new Map<string, ToastDoes>();
  private nextToken = 1;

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
    for (const id of shown) if (this.known.has(id)) this.due(id);
  }

  /** The tab's window came to the front. */
  refocused(nodeId: NodeId | null): void {
    if (nodeId) this.asking.refocused(nodeId);
  }

  /** The card over a tab, or null. */
  promptFor(nodeId: NodeId | null): AppLinkPrompt | null {
    const card = nodeId ? this.asking.card(nodeId) : null;
    if (!card) return null;
    const app = card.program === null ? null : this.findApp(nodeId!, card.id, { kind: card.kind, address: `${card.kind}:` });
    return {
      id: card.id,
      program: card.program,
      kind: kindName(card.kind),
      site: card.asker && siteName(card.asker.origin, card.asker.secure),
      icon: app?.image ?? null,
      always: card.program === null ? null : this.box(card.asker, card.program, app?.path),
    };
  }

  /** The *Always* box's words, `waiting` while the app's path may still allow it (its height kept: S3), or null for none. */
  private box(asker: Asker | null, program: string, path: string | null | undefined): AppLinkPrompt['always'] {
    if (!asker?.secure || !asker.oneSite) return null;
    if (path === undefined) return 'waiting';
    return mayOffer(asker, { program, path }, this.deps.home, this.platform) ? `Always open ${program} from ${new URL(asker.origin).host}` : null;
  }

  /** The person answered the card over a tab; `always`, with its box ticked. */
  respond(nodeId: NodeId | null, id: number, yes: boolean, always = false): void {
    const offered = nodeId !== null && always ? this.cardApps.get(id)?.path : undefined;
    const answer = nodeId ? this.asking.answer(nodeId, id, yes) : null;
    this.deps.changed();
    if (!answer) return;
    // Kept only if the box was there: offered for that site, with the app's path known.
    const keep = offered && mayOffer(answer.asker, { program: answer.program, path: offered }, this.deps.home, this.platform) ? offered : null;
    this.open(nodeId!, answer, keep);
  }

  /** A toast's button: *Stop always*, or its Undo. Each once. */
  toastAct(token: string): void {
    const does = this.toasts.get(token);
    if (!does) return;
    this.toasts.delete(token);
    const before = this.rowIn(does.scope, does.origin, does.kind);
    this.keep(does.scope, does.origin, does.kind, does.always);
    if (does.always !== null) return;
    if (!before) return;
    const undo = this.token({ ...does, always: before });
    this.deps.toast(does.nodeId, `${does.host} will ask before it opens ${does.program}`, { label: 'Undo', token: undo });
  }

  /** Settings' *Remove* of a saved *Always*: what its Undo's toast says, and its token; null for one that isn't there. */
  forgetSaved(origin: string, kind: string): { message: string; token: string } | null {
    const before = this.rowIn(null, origin, kind);
    if (!before) return null;
    this.keep(null, origin, kind, null);
    const host = new URL(origin).host;
    // No tab's: the toast is put in a window by whoever asked.
    const token = this.token({ scope: null, origin, kind, always: before, nodeId: '' as NodeId, program: before.program, host });
    return { message: `${host} will ask before it opens ${before.program}`, token };
  }

  /** A private window closed: its *Always* go with it (G2). */
  forgetScope(scope: string): void {
    this.privateAlways.delete(scope);
    for (const [token, does] of this.toasts) if (does.scope === scope) this.toasts.delete(token);
  }

  /** A site's *Always* for a kind of link, in the tab's own place for them: a private window's map, or what's saved. */
  private rowFor(nodeId: NodeId, asker: Asker | null, kind: string): AppLinkAlways | undefined {
    return asker ? this.rowIn(this.deps.privateScope(nodeId), asker.origin, kind) : undefined;
  }

  private rowIn(scope: string | null, origin: string, kind: string): AppLinkAlways | undefined {
    return (scope === null ? this.deps.saved() : this.privateAlways.get(scope))?.[origin]?.[kind];
  }

  /** Kept, or (null) taken back, in its own place: a private window's never leave its map (B2). */
  private keep(scope: string | null, origin: string, kind: string, always: AppLinkAlways | null): void {
    if (scope === null) return this.deps.save(origin, kind, always);
    const site = this.privateAlways.get(scope) ?? {};
    const kinds = { ...site[origin] };
    if (always) kinds[kind] = always;
    else delete kinds[kind];
    const next = { ...site };
    if (Object.keys(kinds).length > 0) next[origin] = kinds;
    else delete next[origin];
    this.privateAlways.set(scope, next);
  }

  private token(does: ToastDoes): string {
    const token = `app-link-${this.nextToken++}`;
    this.toasts.set(token, does);
    // Not without end: a toast's button is pressed soon or never.
    if (this.toasts.size > 32) this.toasts.delete(this.toasts.keys().next().value!);
    return token;
  }

  /**
   * One that a site's *Always* is for, on screen now: all of it checked again, as it was waited for (B1). The assistant acting there:
   * nothing, said in the chat (S1). Anything else that doesn't hold: the card.
   */
  private due(nodeId: NodeId): void {
    const due = this.asking.due(nodeId);
    if (!due) return;
    const doc = this.asking.docOf(nodeId);
    const still = () => this.deps.exists(nodeId) && !this.deps.agentTab(nodeId) && this.asking.docOf(nodeId) === doc;
    this.named(due.link, (program) => {
      // Which app it is can't be told now: nothing, as for a page's request whose app can't be looked up (B1).
      if (program === null) return;
      void this.pathOf(due.link).then((path) => {
        if (!still()) return;
        if (this.deps.acting(nodeId)) return this.deps.refusedActing(nodeId, due.link.address);
        // Off screen again as it was looked up: due again when it's back, never opened unseen (S1).
        if (!this.asking.onScreen(nodeId)) return this.asking.again(nodeId, due);
        const row = this.rowFor(nodeId, due.asker, due.link.kind);
        if (!program || !fits(row, due.asker, { program, path }, this.deps.home, this.platform)) {
          // The card, with the app the system has now, or none (B1).
          this.asking.ask(nodeId, due, program || null);
          this.deps.changed();
          return;
        }
        const host = new URL(due.asker!.origin).host;
        void this.handOver(due.link).then(
          () => {
            const stop = this.token({ scope: this.deps.privateScope(nodeId), origin: due.asker!.origin, kind: due.link.kind, always: null, nodeId, program, host });
            this.deps.toast(nodeId, `Opened ${program}`, { label: 'Stop always', token: stop });
          },
          (error: unknown) => {
            console.warn(`Opening a ${due.link.kind} link failed:`, error instanceof Error ? error.name : 'unknown');
            this.deps.failed(nodeId, program);
          },
        );
      });
    });
  }

  /** The app's path, resolved; null when it can't be told. */
  private async pathOf(link: AppLink): Promise<string | null> {
    return await this.deps.pathOf(link).catch(() => null);
  }

  private get platform(): NodeJS.Platform {
    return this.deps.platform ?? process.platform;
  }

  /** The navigation that ended at this address in this page, just now; once. */
  private take(contents: WebContents, url: string): Going | null {
    const going = this.going.get(contents);
    let found: [number, Going] | null = null;
    for (const entry of going ?? []) if (entry[1].url === url && this.now() - entry[1].at <= JUST_NOW_MS && (!found || entry[1].at >= found[1].at)) found = entry;
    if (found) going!.delete(found[0]);
    return found && found[1];
  }

  /** Its program's name, for its card; at once where the system has it at once. A site's *Always* for it: its path too, and no card. */
  private lookUp(nodeId: NodeId, pending: Pending): void {
    this.named(pending.link, (name) => {
      if (name === null) {
        // Nothing true to say of a page's. An address the person entered is never without an answer.
        if (this.asking.unknown(nodeId, pending) && !pending.asker) this.deps.failed(nodeId, `this “${kindName(pending.link.kind)}” link`);
        return;
      }
      const row = name && this.rowFor(nodeId, pending.asker, pending.link.kind);
      if (!row || row.program !== name) {
        if (this.asking.found(nodeId, pending, name)) this.deps.changed();
        return;
      }
      void this.pathOf(pending.link).then((path) => {
        const auto = fits(row, pending.asker, { program: name, path }, this.deps.home, this.platform);
        if (!this.asking.found(nodeId, pending, name, auto)) return;
        this.deps.changed();
        if (auto) this.due(nodeId);
      });
    });
  }

  /** The name for a link's program, made fit for a card: empty for none, or Chord itself; null when it couldn't be told. */
  private named(link: AppLink, then: (name: string | null) => void): void {
    const other = (name: string) => (programName(name) === programName(this.deps.own) ? '' : programName(name));
    const name = this.deps.nameOf(link);
    if (typeof name === 'string') then(other(name));
    else void name.then(other, () => null).then(then);
  }

  /** Its icon and its path, kept by card. The card doesn't wait for them: up to a second on macOS. */
  private findApp(nodeId: NodeId, id: number, link: AppLink): CardApp {
    const known = this.cardApps.get(id);
    if (known) return known;
    const app: CardApp = { nodeId, image: null, path: undefined };
    this.cardApps.set(id, app);
    if (this.cardApps.size > CARD_APPS_KEPT) this.cardApps.delete(this.cardApps.keys().next().value!);
    void this.deps.iconOf(link).then(
      (image) => {
        if (!image || this.cardApps.get(id) !== app) return;
        app.image = image;
        this.deps.changed();
      },
      () => undefined,
    );
    void this.pathOf(link).then((path) => {
      if (this.cardApps.get(id) !== app) return;
      app.path = path;
      // The box comes, or the space kept for it goes: under the pointer, so the card's buttons are dead again for a moment (S3).
      this.asking.rearm(nodeId, id);
      this.deps.changed();
    });
    return app;
  }

  /**
   * On a yes, by the program the person saw, and no other that took the kind of link since. Not once they've gone elsewhere or
   * closed the tab; its page going on by itself, as many do once they've asked, takes nothing back. `keep`: the path the box was
   * offered for: the site's *Always* is kept once the app is that one still, by its path too (B1), and once it's opened.
   */
  private open(nodeId: NodeId, answer: Yes, keep: string | null = null): void {
    this.opening.set(nodeId, answer);
    this.named(answer.link, (program) => {
      if (this.opening.get(nodeId) !== answer) return;
      if (program !== answer.program) {
        this.opening.delete(nodeId);
        return this.deps.failed(nodeId, answer.program);
      }
      const go = (): void =>
        void this.handOver(answer.link).then(
          () => {
            if (keep && answer.asker) this.keep(this.deps.privateScope(nodeId), answer.asker.origin, answer.link.kind, { program, path: keep, at: (this.deps.now ?? Date.now)() });
          },
          (error: unknown) => {
            // Never the address: a meeting's password can be in it.
            console.warn(`Opening a ${answer.link.kind} link failed:`, error instanceof Error ? error.name : 'unknown');
            this.deps.failed(nodeId, answer.program);
          },
        );
      if (!keep) {
        this.opening.delete(nodeId);
        return go();
      }
      void this.pathOf(answer.link).then((path) => {
        if (this.opening.get(nodeId) !== answer) return;
        this.opening.delete(nodeId);
        // Another app by the same name since the box was shown: it opens nothing, as any other app would.
        if (path !== keep) return this.deps.failed(nodeId, answer.program);
        go();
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
