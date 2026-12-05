/**
 * Where Safe Browsing meets pages (ARCHITECTURE.md §14.5): every navigation
 * of a tab, Peek, mini window or popup, in every window (private ones too),
 * is checked as it starts and at each redirect, frames included.
 *
 * Chord can't hold a navigation while it's checked: Electron's only hook
 * that can wait is `session.webRequest`, and using it silently turns off
 * extensions' chrome.webRequest (ARCHITECTURE.md §9). Nothing waits, then.
 * The local check answers in well under a millisecond, long before a page
 * arrives; only an address whose prefix is on a list waits for the service
 * (a fraction of a percent of them), and the page loads meanwhile. When the
 * answer is unsafe, the tab's page is closed there and then, as a sleeping
 * tab's is, and the frame shows the warning. Until you answer it there's no
 * page: not the flagged one, nor the one before it (tabs.ts' ensure makes
 * none). "Visit anyway" is remembered for the site until Chord quits, and a
 * private window's only while it's open.
 */
import { hostOf, type Command, type NodeId, type PageThreat, type State } from '@chord/core';
import type { NavState } from '@chord/data';
import type { Session, WebContents, WebFrameMain } from 'electron';
import { trimNavState } from '../nav';
import { unaskedLoad } from '../own-loads';
import type { Verdict } from './database';

export interface GuardDeps {
  state(): State;
  dispatch(command: Command): void;
  /** Safe Browsing is on (and available); off, nothing is checked at all. */
  enabled(): boolean;
  check(urls: string[]): Promise<Verdict>;
  /** Whether this is the tab's page right now (not Peek's, a mini window's, or one being replaced). */
  isTab(contents: WebContents, nodeId: NodeId): boolean;
  /** A page that isn't a tab's was flagged: it closes, and `url` opens as a tab (in `nodeId`'s window), where the warning shows. False if it's none of those. */
  handOver(contents: WebContents, nodeId: NodeId, url: string): boolean;
  /** The tab's page closes, whatever it's doing, and the warning takes its place. `nav`: the pages before it, for *Back to safety*; none, if there are none. */
  warn(nodeId: NodeId, threat: PageThreat, nav: NavState | null): void;
  /** The warning goes, and the tab loads the page before it, as a sleeping tab does. */
  wake(nodeId: NodeId): void;
  /** The pages before the one that was flagged, if there are any. */
  before(nodeId: NodeId): NavState | null;
  /** The page that opened this one. */
  madeBy(contents: WebContents): WebContents | undefined;
  /** The page a frame is in. */
  pageOf(frame: WebFrameMain): WebContents | undefined;
  /** The session a tab's page loads in. */
  sessionOf(nodeId: NodeId): Session | null;
  /** "Back to safety" with nothing to go back to. */
  closeTab(nodeId: NodeId): void;
}

/** An address that was asked about. */
interface Ask {
  url: string;
  /** Another address led to it. */
  led?: boolean;
  /** It's unsafe, or a frame in its page is. */
  threat: PageThreat | null;
  /** Called then, for every page that's there by it: its own, and what it wrote itself, there or in a page it opened. */
  here: Set<() => void>;
}

/** What's asked about one page. The page that has arrived is asked about as it arrives, so it doesn't matter which load it came by. */
interface Watch {
  /** The page that's there: itself, as it arrived, and the addresses it may have come by. What a page wrote or opened has its answers too. */
  here: Ask[];
  /** Where it begins in the history: what comes after is its own. */
  from: number;
  /** Addresses set out for, till everything has come. */
  out: Ask[];
  /** The last of those: unsafe, it's closed before it's there. */
  next: Ask[];
  /** Those that went on to another address: whatever arrives may have come by them. */
  by: Ask[];
  /** Those that turned out unsafe here. */
  bad: Ask[];
  /** Whose content comes with a blank page, or a written one, that was set out for: the one that sent it there. Null, nobody's. */
  sent: Map<string, Ask[] | null>;
  /** It was unsafe, and is closing: what it opens or writes meanwhile is unsafe too. */
  over: boolean;
}

/** Electron keeps this many entries: past it, the first ones go. */
const MOST_ENTRIES = 50;
/** Its address, whatever part of it. */
const pagePart = (url: string): string => url.split('#')[0]!;
/** Content a page wrote itself, not something that was fetched: as safe as that page is. */
const OWN = /^(blob|data|javascript|filesystem):/i;
const BLANK = /^about:/i;
const same = (a: string, b: string): boolean => a === b || (URL.canParse(a) && URL.canParse(b) && new URL(a).href === new URL(b).href);
const originOf = (url: string): string => (URL.canParse(url) ? new URL(url).origin : url);

export class SafeBrowsingGuard {
  private readonly watches = new WeakMap<WebContents, Watch>();
  /** "Visit anyway": hosts every normal window lets through until Chord quits. */
  private readonly allowed = new Set<string>();
  /** A private window's, kept with its session (in memory, gone with the window). */
  private readonly allowedPrivate = new WeakMap<Session, Set<string>>();

  /** Addresses being asked about now. */
  private readonly asking = new Map<string, Promise<Verdict>>();
  /** Flagged as they were becoming tabs (Peek growing into one). */
  private readonly late = new WeakMap<WebContents, () => void>();

  constructor(private readonly deps: GuardDeps) {}

  /** A tab's page, or a page that may become one (Peek, a mini window), under the tab's id. */
  attach(contents: WebContents, nodeId: NodeId): void {
    this.watch(contents, (watch, threat, arrived) => {
      const warn = () => this.deps.warn(nodeId, threat, this.safeBefore(contents, watch, arrived));
      if (this.deps.isTab(contents, nodeId)) warn();
      // Peek or a mini window: it closes, and the page opens as a tab, where the warning shows. One that's neither is on its
      // way to being a tab, or going.
      else if (!this.deps.handOver(contents, nodeId, threat.url)) this.late.set(contents, warn);
    });
  }

  /** The page is a tab's from now on. */
  adopted(contents: WebContents): void {
    const warn = this.late.get(contents);
    if (warn && this.late.delete(contents) && !contents.isDestroyed()) warn();
  }

  /** A popup a page opened (sign-in, payment): flagged, it closes and the warning shows in a tab beside its opener. */
  attachPopup(contents: WebContents, openerNodeId: NodeId): void {
    this.watch(contents, (_watch, threat) => this.deps.handOver(contents, openerNodeId, threat.url));
  }

  /** The answer about `url`, asked once at a time. */
  private check(url: string): Promise<Verdict> {
    const asked = this.asking.get(url) ?? this.deps.check([url]).finally(() => this.asking.delete(url));
    this.asking.set(url, asked);
    return asked;
  }

  private watch(contents: WebContents, onThreat: (watch: Watch, threat: PageThreat, arrived: boolean) => void): void {
    const watch: Watch = { here: [], from: 0, out: [], next: [], by: [], bad: [], sent: new Map(), over: false };
    this.watches.set(contents, watch);
    const flagged = (threat: PageThreat, arrived: boolean) => {
      // Once: the page is gone with it.
      if (contents.isDestroyed() || watch.over) return;
      watch.over = true;
      onThreat(watch, threat, arrived);
    };
    const unsafeHere = () => {
      const threat = watch.here.find((ask) => ask.threat)?.threat;
      if (threat) flagged(threat, true);
    };
    const nowHere = (url: string, asks: readonly Ask[]) => {
      for (const ask of watch.here) ask.here.delete(unsafeHere);
      watch.here = [{ url, threat: null, here: new Set() }, ...asks];
      for (const ask of watch.here) ask.here.add(unsafeHere);
    };
    const hereIn = (page: WebContents | undefined) => (page && this.watches.get(page)?.here) ?? null;
    // What a page opens is its own till something is fetched there; unsafe already, it goes once it's made.
    nowHere('', hereIn(this.deps.madeBy(contents)) ?? []);
    setImmediate(unsafeHere);

    /** `then`: what an unsafe answer does. */
    const inspect = (url: string, then: (kind: PageThreat['kind']) => void) => {
      if (!this.deps.enabled() || !/^https?:/i.test(url) || this.isAllowed(contents.session, url)) return;
      void this.check(url).then((verdict) => {
        if (verdict.verdict === 'unsafe') then(verdict.kind);
      });
    };
    const ask = (url: string): Ask => {
      const asked: Ask = { url, threat: null, here: new Set() };
      inspect(url, (kind) => {
        asked.threat = { kind, url, frameUrl: null };
        watch.bad.push(asked);
        for (const unsafe of [...asked.here]) unsafe();
        if (watch.next.includes(asked)) flagged(asked.threat, false);
      });
      return asked;
    };
    const askFrame = (url: string) => {
      const { here } = watch;
      const page = contents.getURL() || url;
      inspect(url, (kind) => {
        const threat = { kind, url: page, frameUrl: url };
        const [self] = here;
        self!.threat = threat;
        watch.bad.push(self!);
        for (const unsafe of [...self!.here]) unsafe();
      });
    };
    contents.on('did-start-navigation', (details) => {
      // Refused before it goes anywhere (own-loads.ts): the page that stays is still the one being checked.
      if (details.isSameDocument || (details.isMainFrame && unaskedLoad(contents))) return;
      if (!details.isMainFrame) return askFrame(details.url);
      if (BLANK.test(details.url) || OWN.test(details.url)) {
        watch.sent.set(details.url, hereIn(details.initiator ? this.deps.pageOf(details.initiator) : undefined));
      }
      const asked = ask(details.url);
      watch.out.push(asked);
      watch.next = [asked];
    });
    contents.on('did-redirect-navigation', (details) => {
      if (!details.isMainFrame) return askFrame(details.url);
      watch.by = [...watch.out];
      const asked = ask(details.url);
      asked.led = true;
      watch.out.push(asked);
      watch.next.push(asked);
    });
    /** Nobody sent it there (a reload, a step in its history), or they're gone by now: the page that's there, else the one that made it, if it can be. Null, not known. */
    const gone = (url: string): Ask[] | null => {
      // Nothing was fetched here yet: it's its maker's as it was.
      if (BLANK.test(url)) return watch.here[0]!.url === '' ? watch.here : null;
      const can = (asks: Ask[] | null) => asks?.some((ask) => originOf(ask.url) === originOf(url)) === true;
      const maker = hereIn(this.deps.madeBy(contents));
      return can(watch.here) ? watch.here : can(maker) ? maker : null;
    };
    /** One load to `url` is over; there can be more. Which isn't known: one that another address led to counts till the last. */
    const ended = (url: string, came: boolean) => {
      const ways = watch.out.filter((asked) => same(asked.url, url));
      const over = ways.find((asked) => !asked.led) ?? ways[0];
      watch.out = watch.out.filter((asked) => asked !== over);
      // With all that was on the way to it.
      if (same(watch.next.at(-1)?.url ?? '', url) && (came || !watch.out.some((asked) => same(asked.url, url)))) watch.next = [];
    };
    const arrived = (url: string) => {
      // Set out for by its own address, and nothing led to it: it came by nothing else.
      const ways = watch.out.filter((asked) => same(asked.url, url));
      const by = ways.length > 0 && !ways.some((asked) => asked.led) ? [] : watch.by;
      ended(url, true);
      const written = OWN.test(url) || BLANK.test(url);
      const sent = written ? (watch.sent.get(url) ?? gone(url)) : null;
      // What the page wrote itself is still that page, and it begins where that does.
      if (written && (sent === watch.here || (OWN.test(url) && !sent))) return;
      watch.from = contents.navigationHistory.getActiveIndex();
      nowHere(url, sent ?? [ask(url), ...by]);
      unsafeHere();
    };
    contents.on('did-navigate', (_event, url) => arrived(url));
    // An error page is a page too. Called off (-3), the one before stays.
    contents.on('did-fail-provisional-load', (_event, code, _description, url, mainFrame) => {
      if (mainFrame && code === -3) ended(url, false);
      else if (mainFrame) arrived(url);
    });
    // Everything has come, or won't.
    contents.on('did-stop-loading', () => {
      if (!contents.isDestroyed() && !contents.isLoading()) Object.assign(watch, { out: [], next: [], by: [], sent: new Map() });
    });
    contents.once('destroyed', () => {
      for (const ask of watch.here) ask.here.delete(unsafeHere);
    });
    // An entry that Chord takes off the list moves what comes after it (an agent's tab's first blank one).
    const history = contents.navigationHistory;
    const remove = history.removeEntryAtIndex?.bind(history);
    if (remove) {
      const removing = (index: number) => {
        const removed = remove(index);
        if (removed && index < watch.from) watch.from--;
        return removed;
      };
      Object.defineProperty(history, 'removeEntryAtIndex', { configurable: true, writable: true, value: removing });
    }
  }

  /** The pages before the flagged one, if any: not its own entries, and none that turned out unsafe. */
  private safeBefore(contents: WebContents, watch: Watch, arrived: boolean): NavState | null {
    const history = contents.navigationHistory;
    const all = history.getAllEntries();
    let entries = all.slice(0, arrived ? watch.from : history.getActiveIndex() + 1);
    const own = originOf(watch.here[0]!.url);
    // So many that the first ones went: where it begins isn't known any more, so none of its site's.
    if (arrived && all.length >= MOST_ENTRIES) entries = all.slice(0, history.getActiveIndex()).filter((entry) => originOf(entry.url) !== own);
    // Nor what was on the way to it.
    const never = [...watch.bad, ...watch.by].map((asked) => asked.url);
    const last = entries.findLastIndex(({ url }) => url !== '' && !BLANK.test(url) && !OWN.test(url) && !never.some((u) => pagePart(u) === pagePart(url)));
    const before = entries[last];
    // One that isn't restored by its history (a file) is loaded by its address.
    return before ? (trimNavState(entries.slice(0, last + 1), last) ?? { entries: [{ url: before.url, title: before.title }], index: 0 }) : null;
  }

  private allowList(session: Session): Set<string> {
    if (session.isPersistent()) return this.allowed;
    let list = this.allowedPrivate.get(session);
    if (!list) this.allowedPrivate.set(session, (list = new Set()));
    return list;
  }

  private isAllowed(session: Session, url: string): boolean {
    const host = hostOf(url);
    return host !== null && this.allowList(session).has(host);
  }

  /**
   * A navigation you asked for is waiting for the page's session (tabs.ts' navigate, Neon's NSF1b on #323): it's the
   * page's next one. One that's on its way stops, so its answer can't stop yours; should it arrive all the same, it's
   * asked about then (Opus's L1, round 2 of #323).
   */
  navigationQueued(contents: WebContents): void {
    const watch = this.watches.get(contents);
    if (!watch) return;
    if (watch.next.length > 0) contents.stop();
    watch.next = [];
  }

  /** The warning's "Back to safety": the page before it, or the tab closes when there's none. */
  back(nodeId: NodeId): void {
    if (!this.deps.state().live[nodeId]?.threat) return;
    if (this.deps.before(nodeId)) this.deps.wake(nodeId);
    else this.deps.closeTab(nodeId);
  }

  /** "Visit anyway": the site isn't flagged again this session (in a private window, while it's open). */
  proceed(nodeId: NodeId): void {
    const threat = this.deps.state().live[nodeId]?.threat;
    if (!threat) return;
    const host = hostOf(threat.frameUrl ?? threat.url);
    const session = this.deps.sessionOf(nodeId);
    if (host && session) this.allowList(session).add(host);
    this.deps.dispatch({ t: 'tab.navigate', nodeId, url: threat.url });
  }
}
