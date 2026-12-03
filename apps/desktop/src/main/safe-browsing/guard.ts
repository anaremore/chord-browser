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
import type { Session, WebContents } from 'electron';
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
  /** A page that isn't a tab's was flagged: it closes, and `url` opens as a tab (in `nodeId`'s window), where the warning shows. */
  handOver(contents: WebContents, nodeId: NodeId, url: string): void;
  /** The tab's page closes, whatever it's doing, and the warning takes its place. `nav`: the pages before it, for *Back to safety*; none, if there are none. */
  warn(nodeId: NodeId, threat: PageThreat, nav: NavState | null): void;
  /** The warning goes, and the tab loads the page before it, as a sleeping tab does. */
  wake(nodeId: NodeId): void;
  /** The pages before the one that was flagged, if there are any. */
  before(nodeId: NodeId): NavState | null;
  /** The session a tab's page loads in. */
  sessionOf(nodeId: NodeId): Session | null;
  /** "Back to safety" with nothing to go back to. */
  closeTab(nodeId: NodeId): void;
}

/** A main-frame navigation, with the addresses it has gone by. */
interface Load {
  urls: string[];
  /** One of them is unsafe. */
  threat: PageThreat | null;
}

/** One page's navigations, to know which page an answer is about. */
interface Watch {
  /** Those that may still arrive, the newest last. */
  coming: Load[];
  /** The one whose page is there: more than one, if they went to the same address. */
  here: Load[];
  /** The newest counts as soon as its answer is there, before it arrives. Not once you've asked for another that waits for the session. */
  newest: Load | null;
  /** Where the page that's there begins in the history: what comes after is its own. */
  from: number;
  /** Addresses that turned out unsafe here: never gone back to. */
  bad: Set<string>;
}

/** Electron keeps this many entries: past it, the first ones go. */
const MOST_ENTRIES = 50;
/** Its address, whatever part of it. */
const pagePart = (url: string): string => url.split('#')[0]!;
const originOf = (url: string): string => (URL.canParse(url) ? new URL(url).origin : url);

export class SafeBrowsingGuard {
  private readonly watches = new WeakMap<WebContents, Watch>();
  /** "Visit anyway": hosts every normal window lets through until Chord quits. */
  private readonly allowed = new Set<string>();
  /** A private window's, kept with its session (in memory, gone with the window). */
  private readonly allowedPrivate = new WeakMap<Session, Set<string>>();

  constructor(private readonly deps: GuardDeps) {}

  /** A tab's page, or a page that may become one (Peek, a mini window), under the tab's id. */
  attach(contents: WebContents, nodeId: NodeId): void {
    this.watch(contents, (watch, threat, arrived) => {
      // Peek or a mini window: it closes, and the page opens as a tab, where the warning shows.
      if (this.deps.isTab(contents, nodeId)) this.deps.warn(nodeId, threat, this.safeBefore(contents, watch, arrived));
      else this.deps.handOver(contents, nodeId, threat.url);
    });
  }

  /** A popup a page opened (sign-in, payment): flagged, it closes and the warning shows in a tab beside its opener. */
  attachPopup(contents: WebContents, openerNodeId: NodeId): void {
    this.watch(contents, (_watch, threat) => this.deps.handOver(contents, openerNodeId, threat.url));
  }

  private watch(contents: WebContents, onThreat: (watch: Watch, threat: PageThreat, arrived: boolean) => void): void {
    const watch: Watch = { coming: [], here: [], newest: null, from: 0, bad: new Set() };
    this.watches.set(contents, watch);
    const flagged = (threat: PageThreat, arrived: boolean) => {
      // Once: the page is gone with it.
      if (contents.isDestroyed() || !this.watches.delete(contents)) return;
      watch.bad.add(pagePart(threat.url));
      onThreat(watch, threat, arrived);
    };
    /** `then`: what an unsafe answer does. */
    const inspect = (url: string, then: (kind: PageThreat['kind']) => void) => {
      if (!this.deps.enabled() || !/^https?:/i.test(url) || this.isAllowed(contents.session, url)) return;
      void this.deps.check([url]).then((verdict) => {
        if (verdict.verdict === 'unsafe') then(verdict.kind);
      });
    };
    const inspectLoad = (load: Load, url: string) =>
      inspect(url, (kind) => {
        load.threat = { kind, url, frameUrl: null };
        watch.bad.add(pagePart(url));
        if (watch.here.includes(load)) flagged(load.threat, true);
        else if (watch.newest === load) flagged(load.threat, false);
      });
    const inspectFrame = (url: string) => {
      const { here } = watch;
      const page = contents.getURL();
      inspect(url, (kind) => {
        if (watch.here === here) flagged({ kind, url: page || url, frameUrl: url }, true);
      });
    };
    contents.on('did-start-navigation', (details) => {
      // Refused before it goes anywhere (own-loads.ts): the page that stays is still the one being checked.
      if (details.isSameDocument || (details.isMainFrame && unaskedLoad(contents))) return;
      if (!details.isMainFrame) return inspectFrame(details.url);
      const load: Load = { urls: [details.url], threat: null };
      watch.coming.push(load);
      watch.newest = load;
      inspectLoad(load, details.url);
    });
    contents.on('did-redirect-navigation', (details) => {
      if (!details.isMainFrame) return inspectFrame(details.url);
      const load = watch.coming.at(-1);
      if (!load) return;
      load.urls.push(details.url);
      inspectLoad(load, details.url);
    });
    const arrived = (url: string) => {
      const same = watch.coming.filter((load) => load.urls.at(-1) === url);
      // Told by its address. One Electron writes another way could be any of them.
      watch.here = same.length > 0 ? same : [...watch.coming];
      // Those before the first it can be won't arrive any more.
      if (same[0]) watch.coming = watch.coming.slice(watch.coming.indexOf(same[0]) + 1);
      watch.from = contents.navigationHistory.getActiveIndex();
      const threat = watch.here.find((load) => load.threat)?.threat;
      if (threat) flagged(threat, true);
    };
    contents.on('did-navigate', (_event, url) => arrived(url));
    // An error page is a page too. (Called off, -3: the one before stays.)
    contents.on('did-fail-provisional-load', (_event, code, _description, url, mainFrame) => {
      if (mainFrame && code !== -3) arrived(url);
    });
  }

  /** The pages before the flagged one, if any: not its own entries, and none that turned out unsafe. */
  private safeBefore(contents: WebContents, watch: Watch, arrived: boolean): NavState | null {
    const history = contents.navigationHistory;
    const all = history.getAllEntries();
    let entries = all.slice(0, arrived ? watch.from : history.getActiveIndex() + 1);
    const own = originOf(contents.getURL());
    // So many that the first ones went: where it begins isn't known any more, so none of its site's.
    if (arrived && all.length >= MOST_ENTRIES) entries = all.slice(0, history.getActiveIndex()).filter((entry) => originOf(entry.url) !== own);
    const last = entries.findLastIndex(({ url }) => url !== '' && !/^about:/i.test(url) && !watch.bad.has(pagePart(url)));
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
   * page's next one, so an answer still out about one on its way can't stop it. That one stops; its answer counts only if
   * it arrives all the same (Opus's L1, round 2 of #323).
   */
  navigationQueued(contents: WebContents): void {
    const watch = this.watches.get(contents);
    if (!watch) return;
    if (watch.coming.length > 0) contents.stop();
    watch.newest = null;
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
