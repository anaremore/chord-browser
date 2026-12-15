/**
 * TabManager (ARCHITECTURE.md §9): one WebContentsView per live tab, created
 * lazily, wired to report navigation back into the Store. A tab can also
 * sleep: its page closes, and its back/forward history (scroll position
 * included) comes back when it's shown again.
 */
import { extensionOpenFrom, extensionOpenOf, framesReaching, hasOpaqueFrame, isExtensionAddress, mayOpenExtensionTop, type ExtensionOpen } from './extensions/opened-by';
import { committedTitle } from './page-title';
import { uuidv7, chordsFor, countShows, isCrossSite, isInternalUrl, isNeverReadable, pageBadge, placeKey, usableDataIcon, nodeOf, type Command, type LiveTab, type NodeId, type State, type TabCount, type TabNode, type TabSandbox, type WindowId, type ChordId, looserMark, sandboxPolicy } from '@chord/core';
import { isAgentInput } from './control/input';
import { anyUserLease, noteUserTab, userTabCatching, userTabCopied, userTabCopyUnheard, userTabGroupJoined, userTabMemberGoing, userTabNewDocument, userTabReachMember, userTabReachNavigation, userTabReachOpen } from './control/user-watch';
import { navigationCame, navigationStarted, reachAddress, reachPending, reachSettled, setReachGroup } from './control/reach';
import type { NavState } from '@chord/data';
import { frameRadius } from '@chord/tokens';
import { WebContentsView, webContents as electronContents, type BrowserWindow, type BrowserWindowConstructorOptions, type HandlerDetails, type Session, type WebContents, type WebFrameMain, type WindowOpenHandlerResponse } from 'electron';
import { windowIcon } from './app-icon';
import { handedOver } from './load-gate';
import { trimNavState } from './nav';
import { platform } from './platform';
import { pageCall } from './page-call';
import { followInPage, pinDocument, withinDocument } from './page-world';
import { failHeld } from './control/sends';
import { closeLeasedPage, closesThroughMain, pageGoing } from './control/leased-close';
import { yourLoadStarts } from './control/frame-sends';
import { pickFavicon } from './favicon-pick';
import type * as PasswordSites from '@chord/core/password-sites';

/** The Public Suffix List's sites (tldts), loaded the first time a tab of yours fetches an icon: off the launch path. */
let faviconSitesModule: Promise<typeof PasswordSites> | undefined;
/** Null when it doesn't load: then every icon of yours goes without cookies (fails closed), and the next tries again. */
const faviconSites = (): Promise<typeof PasswordSites | null> =>
  (faviconSitesModule ??= import('@chord/core/password-sites').catch((error: unknown) => {
    faviconSitesModule = undefined;
    throw error;
  })).catch(() => null);
import { pageOf } from './view-page';
import { hearSandboxReports, isMenuIntent, refuseMenuIntent, sameUrl, takeMenuIntent, topIsClean } from './menu-open';
import { mayOpenPopup, watchGestures, WINDOW_MANAGEMENT_POPUPS_PER_GESTURE } from './popup-cap';
import { hearLinkClicks, takeLinkClick } from './link-intent';
import { defaultHost, remakeGuest } from './sandbox-remake';
import { iconOn, TabIconIndex } from './site-icons';
import { holdFilePickers, bypassServiceWorkers, firstLoadPending, holdFailed, setFirstLoadPending } from './agents/pickers';
import { agentGuardUp } from './control/page';
import { followFrames } from './control/pictured';
import { heldFromFrame } from './agents/held';
import { blankedOut, onlyOwnLoads, unaskedLoad } from './own-loads';

const MAX_FAVICON_BYTES = 64 * 1024;
/** Sites whose icon each session keeps (TabManager.siteIcons). */
const SITE_ICONS = 256;

/** A web page's site, for its icon: its origin. Null for anything else (Chord's pages, about:, files). */
function siteOf(url: string): string | null {
  if (!/^https?:\/\//i.test(url)) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}
/** The page that opened `contents`, if it's still there. */
function openerOf(contents: WebContents): WebContents | undefined {
  const frame = contents.opener;
  const page = frame ? electronContents.fromFrame(frame) : undefined;
  return page && !page.isDestroyed() ? page : undefined;
}

/**
 * Who opened whom (#605 r2, Fable's SF1; #607's graph): each page Chord made from another's popup (a tab it adopted, a
 * popup window), recorded in main as it's made. A page can't undo it: nulling `window.opener` or closing a window in
 * between leaves it. M2's group rules (#607) build on this: `openedBy`, and `relatedPages`.
 */
export const openedBy = new WeakMap<WebContents, WebContents>();
/**
 * Which page made each page Chord made from a popup, `noopener` or not (#632 r1, B1's chain cap). Unlike `openedBy`,
 * which leaves a `noopener` page out of its opener's group (#610 r1, S1), a chain of `noopener` popups still counts
 * against the page that began it.
 */
const startedBy = new WeakMap<WebContents, WebContents>();
/** Records `guest`'s maker for the chain cap: the frame's page that opened it, else `fallback` (the opener tab's page). */
function noteMade(guest: WebContents, fallback: WebContents | undefined): void {
  const by = (guest.opener ? electronContents.fromFrame(guest.opener) : undefined) ?? fallback;
  if (by) startedBy.set(guest, by);
}
/** The page that made this one, `noopener` or not; undefined for one no page did. */
export const madeBy = (contents: WebContents): WebContents | undefined => startedBy.get(contents);
/** The page a popup's chain began with (#632 r1, B1): its maker's maker, and so on; itself if nothing made it. */
function openerRoot(contents: WebContents): WebContents {
  let root = contents;
  for (let i = 0, up = startedBy.get(root); up && up !== root && i < 64; i++, up = startedBy.get(root)) root = up;
  return root;
}

/**
 * #652: who opened a page, recorded (openedBy's only writer: a source-scan row keeps it so), and the page handed to
 * every lease whose group it has just joined, held before the next input (control/workers.ts' join). Called as the
 * page is made (adopt, createWindow: its target is attachable then, measured: S-a).
 */
function recordOpener(guest: WebContents, by: WebContents): void {
  openedBy.set(guest, by);
  // Never in the way of the page being made (#665 r1, Sonnet's N2): a failure here refuses the next action anyway.
  try {
    userTabGroupJoined(guest);
  } catch {
    /* the backstop (actionOn) takes it on */
  }
}

/** Each page `contents` came from, nearest first: its opener, its opener's, …, through closed ones too. */
function openersOf(contents: WebContents): WebContents[] {
  const out: WebContents[] = [];
  for (let at = openedBy.get(contents); at && !out.includes(at) && at !== contents; at = openedBy.get(at)) out.push(at);
  return out;
}

/**
 * The pages related to `contents` (#598 made them related): every page it came from (openedBy, and its live `opener`),
 * and every page that came from it, at any depth, live ones only. Not `contents` itself.
 */
export function relatedPages(contents: WebContents): WebContents[] {
  const out = new Set<WebContents>();
  const live = (c: WebContents | undefined): c is WebContents => Boolean(c && c !== contents && !c.isDestroyed());
  for (const up of [...openersOf(contents), openerOf(contents)]) if (live(up)) out.add(up);
  for (const other of electronContents.getAllWebContents()) {
    if (!live(other)) continue;
    if (openersOf(other).includes(contents) || openerOf(other) === contents) out.add(other);
  }
  return [...out];
}

/**
 * #607: `contents`' whole group: the pages related to it (relatedPages), theirs in turn, and so on, live ones only. A
 * page reaches its sibling through their opener (`opener.eval("sibling.location = …")`), and the sibling's popups through
 * it. Not `contents` itself. Closed pages are walked through, never given (#610 r1, Opus's B1: two siblings whose opener
 * closed are still one group, as their pages still reach each other by name). One pass over the live pages, not one per
 * page walked: it runs at every navigation while a lease is on.
 */
export function relatedGroup(contents: WebContents): WebContents[] {
  const links = new Map<WebContents, WebContents[]>();
  const link = (a: WebContents, b: WebContents) => {
    if (a === b) return;
    (links.get(a) ?? links.set(a, []).get(a)!).push(b);
    (links.get(b) ?? links.set(b, []).get(b)!).push(a);
  };
  // Each live page and every page it came from (its record, through closed ones, and its live `opener`).
  for (const page of electronContents.getAllWebContents()) {
    for (const up of openersOf(page)) link(page, up);
    const opener = openerOf(page);
    if (opener) link(page, opener);
  }
  // `contents` itself, should it be closed (so not listed above).
  for (const up of openersOf(contents)) link(contents, up);
  const seen = new Set<WebContents>([contents]);
  const queue = [contents];
  for (let at = queue.shift(); at; at = queue.shift()) {
    for (const page of links.get(at) ?? []) {
      if (seen.has(page)) continue;
      seen.add(page);
      queue.push(page);
    }
  }
  seen.delete(contents);
  return [...seen].filter((page) => !page.isDestroyed());
}
setReachGroup(relatedGroup);

/**
 * A page of `contents`' group (relatedGroup: two hops too, #607) that the assistant's click is setting things off in;
 * none at all with no lease on (cheap, before any walk). Never `contents` itself.
 */
function relatedCatching(contents: WebContents): WebContents | null {
  if (!anyUserLease()) return null;
  return relatedGroup(contents).find((page) => userTabCatching(page)) ?? null;
}

/** A frame's parent, if it has one and it can be read (null otherwise). */
function parentOf(frame: WebFrameMain | null | undefined): WebFrameMain | null {
  try {
    return frame?.parent ?? null;
  } catch {
    return null;
  }
}

/** A frame's key among a page's navigations under way (#607): its tree node, or one for any that can't be read. */
function frameKey(frame: WebFrameMain | null | undefined): number {
  try {
    return frame?.frameTreeNodeId ?? -1;
  } catch {
    return -1;
  }
}

/**
 * #607: a window this page opens, refused while a page of its group is acted in (userTabReachOpen); one after your own
 * click or key in it is yours (#610 r1, Fable's B6), unless it goes to an acted tab's site.
 */
function reachOpenRefused(contents: WebContents, url: string): boolean {
  return userTabReachOpen(contents, url, Date.now() - (yourInput.get(contents) ?? 0) < YOURS_MS);
}

/** How long after your own click or key in a page its navigations are yours (#605 r2, SF2). */
const YOURS_MS = 1000;
/** Pages' last real input of yours (never one Chord sends for the assistant). */
const yourInput = new WeakMap<WebContents, number>();
/** Pages loading a navigation no page started (you typed an address, Back, Reload): their frames' loads are theirs. */
const yourLoad = new WeakSet<WebContents>();

/**
 * Any frame of `contents` navigated (#605 r1, Fable's S3; #607's review) while the assistant's click is setting things
 * off in the page that started it, or in a page related to it (`relatedPages`): refused, as a popup of that page is
 * (A6), and said in the chat. Whoever started it: `opener.location`, a form of the opener's submitted, `opener.eval`, a
 * name targeted, a form posted into a named popup, a related page's frame. Yours stays yours (#605 r2, SF2): what the
 * page itself starts within a second of your click, key or touch there (once: the first such navigation spends it), and
 * its frames' loads while it loads a navigation you
 * made. Refused in a page the assistant is acting in itself, it's said there, in its own words. One listener per page:
 * tabs (wire) and feature popups (wirePopup). M2's group rules build on this (#607).
 */
export function guardRelatedNavigations(contents: WebContents): void {
  contents.on('input-event', (_event, input) => {
    if (isAgentInput(contents)) return;
    // A click, a key, or a touch (#605 r3): yours.
    if (input.type === 'mouseDown' || input.type === 'keyDown' || input.type === 'rawKeyDown' || input.type === 'touchStart') yourInput.set(contents, Date.now());
  });
  contents.on('did-frame-navigate', () => navigationCame(contents));
  contents.on('did-start-navigation', (details) => {
    if (details.isSameDocument) return;
    navigationStarted(contents);
    // #607: where each frame is going counts among the page's sites till it stops loading (#610 r1, Fable's B4); an
    // about: or blob: address by the origin it will have (#610 r2, Fable's S1). A frame's with no initiator (an empty
    // iframe's first page) by its parent's, whose origin it takes (#610 r3, Fable's A); a main frame's stays unknown.
    reachPending(contents, frameKey(details.frame), reachAddress(details.url, details.initiator ?? (details.isMainFrame ? null : parentOf(details.frame))));
    if (!details.isMainFrame) return;
    if (details.initiator) yourLoad.delete(contents);
    else yourLoad.add(contents);
  });
  contents.on('did-redirect-navigation', (details) => {
    if (!details.isSameDocument) reachPending(contents, frameKey(details.frame), details.url);
  });
  contents.on('did-stop-loading', () => {
    yourLoad.delete(contents);
    reachSettled(contents);
  });
  // #607: a redirect is asked as its start was (#610 r1, Opus's B3: a frame sent to its own site, redirected into the
  // other's).
  contents.on('will-redirect', (event, url) => {
    if (!anyUserLease()) return;
    // By the origin its document will have (#610 r3, (e)).
    const as = reachAddress(url, event.initiator);
    if (userTabReachNavigation(contents, url, as) || userTabReachMember(contents, url, as)) event.preventDefault();
  });
  contents.on('will-frame-navigate', (event) => {
    if (!anyUserLease()) return;
    // #607: the acted tab's own frame going to a site a page of its group has (said there); a page of its group going to
    // a site the acted tab has, whoever started it, yours too (#610 r1, Opus's S2: said in the acted tab).
    // By the origin its document will have: a blob: address its creator's site (#610 r3, (e)). (An about: navigation never
    // comes here: Electron emits no will-frame-navigate for one; reach.ts' record of navigations under way counts it.)
    const as = reachAddress(event.url, event.initiator ?? (event.isMainFrame ? null : parentOf(event.frame)));
    if (userTabReachNavigation(contents, event.url, as) || userTabReachMember(contents, event.url, as)) return void event.preventDefault();
    const by = event.initiator ? electronContents.fromFrame(event.initiator) : undefined;
    const catcher = by && by !== contents && !by.isDestroyed() && userTabCatching(by) ? by : relatedCatching(contents);
    if (!catcher) return;
    // The page's own, on your input there, or a frame of a page loading what you asked for: yours.
    const own = !by || by === contents;
    if (own && !event.isMainFrame && yourLoad.has(contents)) return;
    // Spent by the first navigation it lets through (#605 r3, Limit 2): a page that keeps trying after your one click
    // gets one through, not every try for a second.
    if (own && Date.now() - (yourInput.get(contents) ?? 0) < YOURS_MS) {
      yourInput.delete(contents);
      return;
    }
    event.preventDefault();
    const url = event.url.slice(0, 4096);
    // Its own move, in a page the assistant is acting in itself: said there. Set off from the catching page: said there.
    if (own && userTabCatching(contents)) noteUserTab(contents, 'related', url);
    else noteUserTab(catcher, 'popup', url);
  });
}

/**
 * A page that's to be closed opens nothing till then: Electron lets one with no handler open real windows, with no cap, and its opener
 * can call its `open` at once (#779).
 */
function opensNothing(guest: WebContents): void {
  guest.setWindowOpenHandler(() => ({ action: 'deny' }));
}

/**
 * A popup Electron made that won't be a tab (#598): handed back, as Electron wants, and closed once it has it. Its first
 * request may have gone out by then, in its opener's session (with its opener's proxy and rules): a request the opener's
 * page could have made itself (#605 r1, N2).
 */
function closeLater(guest: WebContents): WebContents {
  if (guest.isDestroyed?.()) return guest;
  opensNothing(guest);
  setImmediate(() => {
    if (!guest.isDestroyed()) guest.close();
  });
  return guest;
}

/** How long a refused window waits for its first navigation before it's closed anyway. */
const FIRST_NAVIGATION_MS = 2000;

/**
 * A window Chromium made for a page's `window.open` that's refused (#954): nothing loads there, and it's closed once its first
 * navigation has started (or FIRST_NAVIGATION_MS on). Closed at once, its opener's `window.open` never returned: measured in
 * the container, a website's script with an extension's frame on its page stopped there.
 */
function closeOnceStarted(guest: WebContents): WebContents {
  if (guest.isDestroyed?.()) return guest;
  opensNothing(guest);
  guest.on('will-frame-navigate', (d: { isMainFrame: boolean; preventDefault(): void }) => {
    if (d.isMainFrame) d.preventDefault();
  });
  // A popup window (wirePopup) already reports isLoading() when wired, though its navigation events still follow: close a known refusal now.
  if (guest.isLoading?.()) return closeLater(guest);
  const started = (d: { isMainFrame: boolean }) => {
    if (d.isMainFrame) close();
  };
  const destroyed = () => {
    clearTimeout(timer);
    guest.off('did-start-navigation', started as never);
  };
  const close = () => {
    clearTimeout(timer);
    guest.off('did-start-navigation', started as never);
    guest.off?.('destroyed', destroyed);
    if (!guest.isDestroyed?.()) closeLater(guest);
  };
  guest.on('did-start-navigation', started as never);
  guest.once?.('destroyed', destroyed);
  const timer = setTimeout(close, FIRST_NAVIGATION_MS);
  timer.unref?.();
  return guest;
}

/** Held until their first navigation names who started them, so V8 doesn't collect an unadopted guest meanwhile. */
const waitingOnInitiator = new Set<WebContents>();

/**
 * A window Chromium made at an extension's page with no opener (`noopener`, a link's target), from a page whose frames
 * don't all reach it alike (#954): its first navigation's initiator says. Held unadopted until then so a refused open never
 * flashes a tab or leaks the address to tab listeners; a sandboxed frame's that may reach it adopts then (#946), another's
 * that may opens on its own instead (`own`), and otherwise nothing does.
 */
function byFirstInitiator(guest: WebContents, actions: { adopt(): void; own(url: string): void; notAdopted?(): void; prevent?: boolean }): WebContents {
  if (guest.isDestroyed?.()) return guest;
  opensNothing(guest);
  waitingOnInitiator.add(guest);
  let decided: ExtensionOpen | undefined;
  const cleanup = () => {
    clearTimeout(timer);
    waitingOnInitiator.delete(guest);
    guest.off('did-start-navigation', started as never);
    guest.off('will-frame-navigate', going as never);
    guest.off?.('destroyed', cleanup);
  };
  const decide = (details: { url: string; initiator?: WebFrameMain | null }): ExtensionOpen => {
    if (decided !== undefined) return decided;
    decided = /^chrome-extension:/i.test(details.url) ? extensionOpenFrom(guest.session, details.url, details.initiator) : 'refuse';
    if (decided === 'adopt') {
      cleanup();
      if (!guest.isDestroyed?.()) actions.adopt();
    } else {
      // Leave `going` attached until `will-frame-navigate` runs after `did-start-navigation`, so the navigation is prevented too.
      clearTimeout(timer);
      waitingOnInitiator.delete(guest);
      guest.off?.('destroyed', cleanup);
      actions.notAdopted?.();
      if (decided === 'own') actions.own(details.url);
      closeLater(guest);
    }
    return decided;
  };
  const started = (details: { isMainFrame: boolean; url: string; initiator?: WebFrameMain | null }) => {
    if (!details.isMainFrame) return;
    guest.off('did-start-navigation', started as never);
    decide(details);
  };
  const going = (details: { isMainFrame: boolean; url: string; initiator?: WebFrameMain | null; preventDefault(): void }) => {
    if (!details.isMainFrame) return;
    guest.off('will-frame-navigate', going as never);
    if (decide(details) !== 'adopt' && actions.prevent !== false) details.preventDefault();
  };
  const timeout = () => {
    if (decided !== undefined) return;
    decided = 'refuse';
    cleanup();
    actions.notAdopted?.();
    closeLater(guest);
  };
  guest.on('did-start-navigation', started as never);
  guest.on('will-frame-navigate', going as never);
  guest.once?.('destroyed', cleanup);
  const timer = setTimeout(timeout, FIRST_NAVIGATION_MS);
  timer.unref?.();
  return guest;
}
/**
 * A page made with JavaScript off (#601 PR 2, a no-scripts original): what it opens is made so too (#617 r1, Fable's
 * B1). A popup keeps its frame's sandbox flags, and the remake's frame has allow-scripts (it opens the page), so only
 * this keeps a remade page's popups from running scripts, with its site's origin if the original had it.
 */
function scriptsOffFor(opener: WebContents, response: WindowOpenHandlerResponse): WindowOpenHandlerResponse {
  if (response.action !== 'allow' || !scriptsOff.has(opener)) return response;
  const options = response.overrideBrowserWindowOptions ?? {};
  const make = response.createWindow;
  return {
    ...response,
    overrideBrowserWindowOptions: { ...options, webPreferences: { ...options.webPreferences, javascript: false } },
    // Its popup is one too, and so on down (a popup window's are, in wirePopup).
    ...(make
      ? {
          createWindow: (o: BrowserWindowConstructorOptions) => {
            scriptsOff.add((o as { webContents: WebContents }).webContents);
            return make(o);
          },
        }
      : {}),
  };
}
/**
 * #625: popups asked for while their opener's top document had said, from Chord's world, that it isn't sandboxed: the
 * opener, and the address asked for. Its first navigation tells whose flags it got (its initiator frame, which a page
 * can't forge); from that top, it gets no mark at all (watchSandbox).
 */
const cleanTopOf = new WeakMap<WebContents, { from: WebContents; url: string }>();
/** What a clean top asks for (#625): its popups are remembered with it, the opener's report read now, at the handler. */
function cleanTopFor(opener: WebContents, url: string, marked: boolean, response: WindowOpenHandlerResponse): WindowOpenHandlerResponse {
  const make = response.createWindow;
  // As the page menu's rule (#626 r1, Fable's N5): never from a sandboxed popup's page, whatever its top said.
  if (response.action !== 'allow' || !make || marked || opener.isDestroyed() || !topIsClean(opener, opener.getURL())) return response;
  return {
    ...response,
    createWindow: (o: BrowserWindowConstructorOptions) => {
      cleanTopOf.set((o as { webContents: WebContents }).webContents, { from: opener, url });
      return make(o);
    },
  };
}

/**
 * A web page's preferences: a tab's, and every page Chromium makes for one (a popup, Peek's or a mini window's, an
 * adopted one). The session's frame preloads load in every frame of it, each acting only where it's meant (#922): an
 * extension's own frames get its APIs and their checks, a web page's frames nothing, and an agent's tab's its holds and
 * typing guard. Electron doesn't carry this from the opener, so a page made without it has none in its frames.
 */
const PAGE_PREFERENCES = { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, nodeIntegrationInSubFrames: true } as const;
/** Pages made with JavaScript off (#617 r1): a remade no-scripts page, and what each opens. Electron can't be asked. */
const scriptsOff = new WeakSet<WebContents>();
/**
 * The view for a page Chromium made (an adopted popup, Peek's or a mini window's, a remade one), with its preferences
 * whole: a view made around a page with none drops what it was made with, and the first recompute (a load, a colour
 * scheme, a user agent) turned scripts back on in a JavaScript-off page (#617 r2, Fable's B1, measured in the
 * container). Every wrap of a guest goes through here, so none can forget.
 */
function guestView(guest: WebContents): WebContentsView {
  return new WebContentsView({
    webContents: guest,
    webPreferences: { ...PAGE_PREFERENCES, ...(scriptsOff.has(guest) ? { javascript: false } : {}) },
  });
}
/** #598's look at an adopted popup's page: #68's probe (frames.ts), in a world of its own. */
const SANDBOX_WORLD = 4450;
/** What a look that got no answer in time gives: pending still while the page loads, a mark once it's stopped. */
const NO_ANSWER = Symbol('no answer');
/**
 * #601: what's known of a page's sandbox, from that world: #68's probe (Chromium's message) and whether its origin is
 * opaque (no `allow-same-origin`), and whether the document is the page's own, an http(s) one, as it says itself (#609
 * r2, Fable's BL-1: Chromium's error page for a load that failed isn't sandboxed, though the address it shows is the
 * failed one). Nothing in the page changes, and nothing runs in it (#609 r1, B1: an inserted script
 * reached strict-CSP sites' reports, and a page could see it). Whether its scripts run (#601 PR 2): the `scripting`
 * media feature, read from this world, which writes nothing (#617 r1, B: a `<noscript>` parse is a Trusted Types sink,
 * so it threw and sent the site a report). Measured in the container: it matched the page's own script on every CSP
 * sandbox, `javascript: false`, and Trusted Types, from this world (the preload's world can't tell: it said scripts
 * ran with JavaScript off). Each part its own try: one that throws is unknown, never the others.
 */
const SANDBOX_LOOK = `(() => {
  let domain, opaque, scripts, web;
  try { document.domain = ''; domain = 'no throw'; } catch (e) { try { domain = String(e && e.message); } catch {} }
  try { opaque = self.origin === 'null'; } catch {}
  try { scripts = matchMedia('(scripting: enabled)').matches ? true : matchMedia('(scripting: none)').matches ? false : undefined; } catch {}
  try { web = location.protocol === 'http:' || location.protocol === 'https:' || location.protocol === 'chrome-extension:'; } catch {}
  return { domain, opaque, scripts, web };
})()`;
const CLEAN_DOMAIN_ANSWER = "Failed to set the 'domain' property on 'Document': '' is an empty domain.";
/** Chromium's answer for a sandboxed page (#601 PR 2: a remade page must give this one, word for word). */
const SANDBOXED_DOMAIN_ANSWER = "Failed to set the 'domain' property on 'Document': Assignment is forbidden for sandboxed iframes.";
/**
 * A page's close: one whose sends the assistant holds, or that windows of its group are closing through, is main's to
 * run (#939, control/leased-close.ts); any other's, closed at once.
 */
function closePage(contents: WebContents): void {
  // A close that fails has ended and closed the page all the same (#966): only said.
  if (closesThroughMain(contents)) void closeLeasedPage(contents).catch((error: unknown) => console.warn('[chord] held close failed:', error));
  else contents.close();
}

const MAX_CRASH_RELOADS = 2;
/** A navigation this soon after a click (or Enter) in the page counts as you following a link, not the page redirecting itself. */
const LINK_GESTURE_MS = 1500;

type PopupRefusal = 'chord' | 'signins' | 'nowhere' | 'flood';

export interface TabManagerDeps {
  state(): State;
  dispatch(command: Command): void;
  sessionFor(node: Pick<TabNode, 'chordId'>): Session;
  /**
   * While a session's proxy is being set, what its pages wait for before they load (ARCHITECTURE.md §9,
   * Proxies): a page never starts the old way. Null, almost always, when it's in place.
   */
  proxyReady(session: Session): Promise<void> | null;
  /** A view for one of Chord's own pages (`chord://archive`), on Chord's UI session with its own preload. */
  createInternalView(url: string): WebContentsView;
  /** The window a tab belongs to, for opening links from it. */
  windowFor(nodeId: NodeId): WindowId | undefined;
  /** Hook for keyboard shortcuts and other per-contents wiring. */
  onContentsCreated(contents: WebContents, nodeId: NodeId): void;
  /** A page was visited (or its title arrived): history keeps it. */
  onVisit(url: string, title: string, nodeId: NodeId): void;
  onTitle(url: string, title: string, nodeId: NodeId): void;
  /** A page opened a popup window (sign-in, payment): wire its context menu. */
  onPopupCreated(contents: WebContents, openerNodeId: NodeId): void;
  /** A link in a pinned tab leads to another site: it opens in Peek (DESIGN.md §8.5), from `origin` (in the page) if known. */
  onPeek(openerNodeId: NodeId, url: string, origin: { x: number; y: number } | null): void;
  /**
   * The popup a pinned tab's link to another site made (#606): Peek shows that page, not a fresh one (it keeps what the
   * page that opened it set on it, a sandboxed frame's flags above all). Whether Peek took it, now: never queued (B4).
   */
  onPeekGuest(openerNodeId: NodeId, url: string, guest: WebContents): boolean;
  /**
   * Where Peek's page's new-tab links go as tabs (#606): Peek's window and its pinned tab's chord. Never a window made
   * for it (#613 r1: a page's script could open Chord windows with no gesture).
   */
  floatingHome?(floatingId: NodeId): { windowId: WindowId; chordId: ChordId } | undefined;
  /** Whether this floating page is a mini window's: its new-tab links open as mini windows of their own (#613 r1). */
  isMini?(floatingId: NodeId): boolean;
  /** A mini window's new-tab link: the popup Chromium made, in a mini window of its own, its chord as the first's. Shown? */
  onMiniGuest?(floatingId: NodeId, url: string, guest: WebContents): boolean;
  /** A link opened as a tab behind, from a floating page or Peek's fallback (#606): said there, with Show. */
  onOpenedBehind?(floatingId: NodeId, windowId: WindowId, nodeId: NodeId): void;
  /** A sandboxed popup's tab's page, made again or closed by the tripwire (#601 PR 2): windows showing the tab take it, or the frame. */
  onSandboxedPage?(nodeId: NodeId): void;
  /** The remake's hidden host (#601 PR 2; a seam for tests). */
  createRemakeHost?(session: Session): WebContentsView;
  /**
   * A link that wanted a new tab, refused before any page was made (#598, #606), said where the person is: `chord`, a
   * chord the window can't show; `signins`, its page's sign-ins aren't that chord's; `nowhere`, no window to put it in;
   * `flood`, the page opened too many on its own (#621, said once a burst).
   */
  onPopupRefused?(windowId: WindowId | undefined, url: string, why?: PopupRefusal): void;
  /** Whether the page's origin is allowed `window-management`, letting one click restore a multi-window layout. */
  windowManagementAllowed?(contents: WebContents): boolean;
  /**
   * An outside agent's tab (S18): its page gets no dialogs (Electron's `disableDialogs`, so none is ever a native
   * modal and no read hangs on one), its preloads know it (they ask main, AGENT_TAB_ASK: they hold them, and file pickers), and it
   * opens no popups or tabs.
   */
  agentTab?(nodeId: NodeId): boolean;
  /** Something an agent's tab tried that Chord refused (a popup or a new tab), for the agent's next result. */
  onAgentRefused?(nodeId: NodeId, what: AgentHeld, detail: string): void;
  /** Whether one that wants a new tab could be asked about now, for this tab's page. */
  mayProgramLink?(contents: WebContents, url: string): boolean;
  /** A tab's page, or a frame in it (`by`, null when it's gone), wants a link to another program in a new tab (#712). */
  onProgramLink?(contents: WebContents, url: string, by: WebFrameMain | null): void;
  /** A navigation asked of a tab waits for its session (Safe Browsing's guard: Neon's NSF1b, round 1 of #323). */
  navigationQueued?(contents: WebContents): void;
  /** Chord calls this load now; `again` is the same once more, should the page have unsaved changes (#144, leave-guard.ts). */
  moving?(contents: WebContents, again: () => void, yours: boolean): (() => void) | void;
  /** Chord ran a script in this page with a gesture (#636): fullscreen isn't let through on that synthetic click. */
  gaveClick?(contents: WebContents): void;
  /** Chord is quitting: no tab is made a page again (#939: a tab closed at quit stays closed). */
  quitting?(): boolean;
}

/** What an agent's tab held or refused: a page dialog, a file picker, a popup or new tab, a download. */
export type AgentHeld = 'dialog' | 'file' | 'print' | 'popup' | 'download' | 'signin' | 'frame' | 'program' | 'moved';

/** A page made for a link to another program starts at once (within 20 ms, measured): one that doesn't is closed. */
const PROGRAM_LINK_MS = 2000;

/** What an agent hears of something else sending its tab elsewhere. Never where to: an extension chose that. */
const MOVED = {
  stayed: 'something other than the page itself tried to load this tab again or send it elsewhere (an extension of the user’s, or a link in a PDF); Chord kept the page. A load of yours in the tab may have been cut off: check its address',
  back: 'something other than the page itself put a blank page in this tab (an extension of the user’s, most likely); Chord went back, so the page was loaded again. Take a new snapshot',
  blank: 'something other than the page itself put a blank page in this tab (an extension of the user’s, most likely), and there was no page to go back to. If one was loading, it didn’t: open it again',
};


/**
 * Whether a message came from the page's top frame, as it is now (#923 r1, N1): never one whose frame is gone (no
 * sender), nor a frame below it, whose preload runs now too but says nothing.
 */
export const fromTop = (event: { senderFrame: WebFrameMain | null }, contents: WebContents): boolean => {
  const frame = event.senderFrame;
  return !!frame && !frame.parent && frame === contents.mainFrame;
};

/** A page that isn't a tab yet: a Peek's or a mini window's (DESIGN.md §7.9). */
interface FloatingPage {
  view: WebContentsView;
  /** Its first page's address: what Reload loads while it has never loaded (Opus's SF1, round 1 of #323). */
  url: string;
  /** A private window's Peek: its visits never reach history. */
  private: boolean;
  /** The tab whose link opened it, when no popup of its page did (Peek from a pinned tab's link): its click is this page's too (#904). */
  by?: NodeId;
}

export class TabManager {
  /** Agent tabs loading their blank first page (createView): its navigation is never the tab's. */
  private readonly priming = new WeakSet<WebContents>();
  private readonly views = new Map<NodeId, WebContentsView>();
  private readonly crashReloads = new Map<NodeId, number>();
  /** Tabs playing audio or video right now (muted video counts). */
  private readonly playing = new Set<NodeId>();
  /** History to load instead of the tab's address the next time its view is made: it slept, or came back from the archive. */
  private readonly pendingHistory = new Map<NodeId, NavState>();
  /**
   * The history a tab's page is restoring, from the moment its view is made until its page commits: what `history`
   * says meanwhile, so a page still waiting for its session (held for its proxy, #331) never has its saved history
   * written over with an empty one (Neon's SF1-r2).
   */
  private readonly restoring = new Map<NodeId, { contents: WebContents; nav: NavState }>();
  /**
   * A view's tab's saved address and title, as `ensure` made it, for its page's first commit only (#529): kept there
   * until the page names itself, rather than wiped for a moment (its host showing, a split's panes unnamed). Dropped
   * when the tab is sent somewhere (`navigate`, round 1 of #537): only a page coming back where it was keeps it.
   */
  private readonly savedTitles = new WeakMap<WebContents, { url: string; title: string }>();
  /** Pages that stopped working and show it, until another comes. */
  private readonly stoppedWorking = new WeakSet<WebContents>();
  /** Tabs showing one of Chord's own pages, on Chord's UI session. */
  private readonly internal = new Set<NodeId>();
  /** Pages that aren't tabs yet, by the id they'll have as one. */
  private readonly floating = new Map<NodeId, FloatingPage>();
  /** The count each tab's page gave itself (the Badging API), shown or not: Settings can hide it, then show it again. */
  private readonly badges = new Map<NodeId, Exclude<TabCount, null>>();
  /** The count each service worker gave its site, by its scope, per session: its tabs show it when their page has none. */
  private readonly scopeBadges = new WeakMap<Session, Map<string, Exclude<TabCount, null>>>();
  /**
   * Each site's icon, by origin, per session (a private window's go with it):
   * a tab arriving on a site Chord has an icon for shows it at once, and a
   * page that never names its icon, or whose icon can't be fetched, keeps it.
   */
  private readonly siteIcons = new WeakMap<Session, Map<string, string>>();
  /** Tabs with an icon, by site, kept up to date as tabs change: no pass over every tab to find one. */
  private readonly tabIcons: TabIconIndex;

  /** Each page's newest load waiting for its session (whenProxied): an older one's wait ends without loading. */
  private readonly loadTurns = new WeakMap<WebContents, { overtaken?: () => void; restore?: boolean }>();
  /** Pages whose wait for their session marked their first load pending (whenProxied): unmarked as it loads. */
  private readonly waitMarked = new WeakSet<WebContents>();
  /** Pages with a load waiting for their session now (whenProxied): what Stop drops (stopWaiting). */
  private readonly waiting = new WeakSet<WebContents>();

  /** Whether a load asked of this page waits at the gate (its session's proxy not taken yet). */
  loadWaiting(contents: WebContents): boolean {
    return this.waiting.has(contents);
  }

  constructor(private readonly deps: TabManagerDeps) {
    this.tabIcons = new TabIconIndex(() => deps.state());
  }

  /**
   * Load in `contents` once its session is ready (its proxy in place, its chord's ad-blocking rules on, #189): at once
   * when it is. Only the newest load asked for here runs: one asked for during the wait (a navigation, an upload) is
   * never landed on by an older one, whose `overtaken` is called. The session is asked again before loading (a wait
   * can end while another starts). Meanwhile the tab shows loading, and an agent's tool call waits for the page
   * (agents/pickers.ts' firstLoadPending, which pageLoaded waits on) rather than calling it unloadable. `load` returning
   * false says it didn't load after all (what it was for had gone by then): the loading this wait put on comes off
   * (round 1 of #333).
   */
  whenProxied(contents: WebContents, load: () => boolean | void, overtaken?: () => void, restore = false): () => void {
    this.loadTurns.get(contents)?.overtaken?.();
    // `restore`: this load brings a tab's saved history back (what your Stop leaves waiting: userStop).
    const turn: { overtaken?: () => void; restore?: boolean } = { ...(overtaken ? { overtaken } : {}), ...(restore ? { restore } : {}) };
    this.loadTurns.set(contents, turn);
    // `failed`: a wait that rejected (#299): it's over. Asked again, a source answering that same wait isn't waited on.
    const go = (failed?: Promise<void>) => {
      if (this.loadTurns.get(contents) !== turn) return;
      if (contents.isDestroyed()) {
        if (this.waitMarked.delete(contents)) setFirstLoadPending(contents, false);
        // Gone: its load never runs, and whoever waits on it hears so, never left hanging (Neon's NB1, round 2 of #333).
        return turn.overtaken?.();
      }
      const asked = this.deps.proxyReady(contents.session);
      const pending = asked === failed ? null : asked;
      if (pending) {
        this.waiting.add(contents);
        if (!firstLoadPending(contents)) {
          this.waitMarked.add(contents);
          setFirstLoadPending(contents, true);
          const nodeId = this.nodeFor(contents);
          if (nodeId) this.deps.dispatch({ t: 'tab.live', nodeId, live: { loading: true, waitingForSession: true } });
        }
        pending.then(
          () => go(),
          () => go(pending),
        );
        return;
      }
      this.waiting.delete(contents);
      // A wait put the tab's loading on (this turn's, or one it took over from: Neon's NSF2, round 2 of #333); its
      // spinner over its icon comes off as it loads (Carbon's SF4 on #331).
      const marked = this.waitMarked.delete(contents);
      const nodeId = marked ? this.nodeFor(contents) : undefined;
      if (marked) {
        setFirstLoadPending(contents, false);
        if (nodeId) this.deps.dispatch({ t: 'tab.live', nodeId, live: { waitingForSession: false } });
      }
      if (load() === false && nodeId) this.deps.dispatch({ t: 'tab.live', nodeId, live: { loading: false } });
    };
    go();
    // Its drop: while it still waits, it's no longer the tab's (never run, the tab's loading off), as Stop does but
    // without calling its own `overtaken` (Fable's FN3 on #333: a tool's load it gave up on).
    return () => {
      if (this.loadTurns.get(contents) !== turn || !this.waiting.has(contents)) return;
      this.waiting.delete(contents);
      this.loadTurns.set(contents, {});
      if (this.waitMarked.delete(contents)) {
        setFirstLoadPending(contents, false);
        const nodeId = this.nodeFor(contents);
        if (nodeId) this.deps.dispatch({ t: 'tab.live', nodeId, live: { loading: false, waitingForSession: false } });
      }
    };
  }

  /**
   * A load asked for over a page (not its first): through the gate (whenProxied), and when it waits, Safe Browsing hears
   * of it as of a navigation, so a late answer about the page before can't stop or drop it (#323's NSF1b; round 1 of
   * #333: every one, the agent's and extensions' too).
   */
  queueLoad(contents: WebContents, load: () => boolean | void, overtaken?: () => void): () => void {
    const drop = this.whenProxied(contents, load, overtaken);
    if (this.waiting.has(contents)) this.deps.navigationQueued?.(contents);
    return drop;
  }

  /** `url` in the page, as queueLoad does. `yours`: a load you asked for (GHSA-282j: frame-sends.ts' yourLoadStarts). */
  load(contents: WebContents, url: string, yours = false): void {
    this.queueLoad(contents, () => {
      if (yours) yourLoadStarts(contents);
      this.deps.moving?.(contents, () => this.load(contents, url, yours), yours);
      this.start(contents, url);
    });
  }

  /**
   * A link of the page's own that you clicked (#636), followed from its top as its own click would be (followInPage, with
   * what the link said of `Referer`), never loaded as a typed address is: through the gate as load is, and said to the
   * leave guard, whose *Leave* follows it again the same way. Only from the document you clicked in (`from`, pinned as you
   * click): one that came while it waited (another site's, a reload) never sends it as its own. A link to a part of that
   * same page unloads nothing, so the guard isn't told. Not the web's: nothing at all.
   */
  follow(contents: WebContents, url: string, referrer?: Electron.Referrer, from?: { still(): boolean }): void {
    if (!/^https?:/i.test(url)) return;
    const pinned = from ?? pinDocument(contents);
    this.queueLoad(contents, () => {
      if (!pinned.still()) return false;
      const cancel = !withinDocument(contents.getURL(), url) ? this.deps.moving?.(contents, () => this.follow(contents, url, referrer, pinned), false) : undefined;
      this.deps.gaveClick?.(contents);
      void followInPage(contents, url, referrer).then((went) => {
        if (!went) cancel?.();
      });
    });
  }

  /**
   * An address loaded now, its session ready. Load failures surface through did-fail-load; one that was refused before it
   * started (load-gate.ts) has no events, so the tab is told what its page is really doing: never loading for good, and a
   * newer load's spinner stays (#749 r1, Opus's S1).
   */
  private start(contents: WebContents, url: string): void {
    void contents.loadURL(url).catch(() => {
      if (contents.isDestroyed() || !handedOver(url, contents.session)) return;
      const nodeId = this.nodeFor(contents);
      if (nodeId) this.deps.dispatch({ t: 'tab.live', nodeId, live: { loading: this.waiting.has(contents) || contents.isLoading() } });
    });
  }

  /**
   * Your Stop on a page whose load is still waiting for its session (#277), or on an agent tab still being primed for
   * its first page (round 1 of #282): that load is dropped (as one asked for over it is; an agent tab's first page is
   * overtaken, its hold failed), and the tab stops showing loading. False when no load was waiting and none is being
   * primed: the page's own Stop is all there is, and a first page already loading keeps its hold.
   */
  stopWaiting(contents: WebContents): boolean {
    if (!this.waiting.has(contents) && !this.priming.has(contents)) return false;
    this.waiting.delete(contents);
    this.loadTurns.get(contents)?.overtaken?.();
    this.loadTurns.set(contents, {});
    if (this.waitMarked.delete(contents)) setFirstLoadPending(contents, false);
    const nodeId = this.nodeFor(contents);
    if (nodeId) this.deps.dispatch({ t: 'tab.live', nodeId, live: { loading: false, waitingForSession: false } });
    return true;
  }

  /**
   * Your Stop (the toolbar's, the page's menu, Esc). A tab whose saved history is waiting to come back (held for its
   * proxy, #331, or asleep and woken while its session waits) only stops showing loading: that restore was never your
   * load to drop, and dropping it would leave the tab blank until you reloaded (Carbon's B3); it comes back once the
   * session is ready. Any other load waiting is dropped (stopWaiting, #277).
   */
  userStop(contents: WebContents): void {
    const nodeId = this.nodeFor(contents);
    if (nodeId && this.waiting.has(contents) && this.restoring.get(nodeId)?.contents === contents && this.loadTurns.get(contents)?.restore) {
      this.deps.dispatch({ t: 'tab.live', nodeId, live: { loading: false, waitingForSession: false } });
      return;
    }
    this.stopWaiting(contents);
  }

  /**
   * Your Reload (round 1 of #282): a page that never loaded (stopped while it waited for its session) has nothing to
   * reload, so its address loads, as a navigation; any other page reloads. A tab's, and a mini window's or a Peek's
   * (Opus's SF1, round 1 of #323: from its window's Reload, or the page's menu).
   */
  reload(contents: WebContents, options: { ignoreCache?: boolean; yours?: boolean } = {}): void {
    // A page already gone (its menu can outlive it: Neon's SF3, round 1 of #292).
    if (contents.isDestroyed()) return;
    const nodeId = this.nodeFor(contents);
    const node = nodeId ? nodeOf(this.deps.state(), nodeId) : undefined;
    const floatingId = nodeId ? undefined : this.floatingFor(contents);
    const url = node?.kind === 'tab' ? node.url : floatingId ? this.floating.get(floatingId)?.url : undefined;
    const history = contents.navigationHistory;
    // An agent tab stopped while primed has only its blank page, which is never the tab's (#287); a page made again
    // while its session is held (#331) may have only an empty first entry, never loaded either.
    const first = history.length() === 1 ? history.getEntryAtIndex(0)?.url : undefined;
    const never = history.length() === 0 || first === 'about:blank' || first === '';
    if (url !== undefined && never) {
      // Its own first load still on its way (waiting for its session, an agent tab's hold arming or its blank page
      // primed, or its page asked for and not come): left alone, it loads the address anyway, and an agent tab keeps
      // its hold. Only with nothing in flight (after Stop) does the address load again (Opus's N1, Neon's B1).
      if (this.waiting.has(contents) || this.priming.has(contents) || firstLoadPending(contents)) {
        // Still waiting after your Stop (userStop on a held tab): it shows waiting again (Carbon's N-R2-1).
        if (nodeId && this.waiting.has(contents) && this.waitMarked.has(contents)) this.deps.dispatch({ t: 'tab.live', nodeId, live: { loading: true, waitingForSession: true } });
        return;
      }
      // A tab whose saved history never came back (its restore dropped while it waited): that history, never a
      // navigation, which would leave it with only this page (Carbon's B3 on #331).
      const restoring = nodeId ? this.restoring.get(nodeId) : undefined;
      if (restoring?.contents === contents) {
        this.whenProxied(contents, () => this.restoreInto(contents, restoring.nav, url), undefined, true);
        return;
      }
      if (nodeId) return this.navigate(nodeId, url, options.yours);
      // Load failures show in the page itself, as they would in a tab.
      return this.load(contents, url, options.yours);
    }
    // Once its session is ready, like any load (Neon's B2): never over the old connection, nor before its rules are on.
    // A load waiting already is overtaken by this one. Hard Reload too (round 1 of #292, SF2).
    this.queueLoad(contents, () => {
      // GHSA-282j: your Reload, as Chord calls it (never a crash's: frame-sends.ts' yourLoadStarts).
      if (options.yours) yourLoadStarts(contents);
      this.deps.moving?.(contents, () => this.reload(contents, options), Boolean(options.yours));
      return options.ignoreCache ? contents.reloadIgnoringCache() : contents.reload();
    });
  }

  /**
   * A page loaded at `url` and then reloaded, once its session is ready (#326): a PDF citation's page, which Chromium's
   * viewer reads from `#page=` only as it loads.
   */
  reopenAt(contents: WebContents, url: string): void {
    if (contents.isDestroyed()) return;
    this.queueLoad(contents, () => {
      const turn = this.loadTurns.get(contents);
      contents.loadURL(url).then(
        // Only after a load that went (not one stopped, or overtaken by yours or another citation's), and only while it's
        // still this turn's; through the gate again, as the session may have changed meanwhile (Neon's B1, round 1 of
        // #333).
        () => {
          if (!contents.isDestroyed() && this.loadTurns.get(contents) === turn) this.queueLoad(contents, () => contents.reload());
        },
        () => {},
      );
    });
  }

  /**
   * Your Back or Forward (#287): a load still waiting for its session is dropped first (stopWaiting), so it never lands
   * over the page you went to.
   */
  go(contents: WebContents, way: 'back' | 'forward', yours = false): void {
    if (contents.isDestroyed()) return;
    const can = () => (way === 'back' ? contents.navigationHistory.canGoBack() : contents.navigationHistory.canGoForward());
    // Nowhere to go: nothing, and a load waiting isn't dropped for it (round 2 of #292).
    if (!can()) return;
    // Once its session is ready (Neon's B2, round 1 of #292), and only if there's still somewhere to go then; if not,
    // the tab stops showing loading, put on while it waited (round 2 of #292).
    // Waiting for the session: Safe Browsing hears of it, as of a navigation, so a late answer can't drop it (Neon's
    // round 2 of #323): queueLoad.
    this.queueLoad(contents, () => {
      if (!can()) {
        const nodeId = this.nodeFor(contents);
        if (nodeId) this.deps.dispatch({ t: 'tab.live', nodeId, live: { loading: false } });
        return;
      }
      if (yours) yourLoadStarts(contents);
      this.deps.moving?.(contents, () => this.go(contents, way, yours), yours);
      if (way === 'back') contents.navigationHistory.goBack();
      else contents.navigationHistory.goForward();
    });
  }

  /** Keep a site's icon, the newest first out of `SITE_ICONS` (a few KB each). */
  private rememberIcon(session: Session, url: string, icon: string): void {
    const site = siteOf(url);
    if (!site) return;
    let icons = this.siteIcons.get(session);
    if (!icons) this.siteIcons.set(session, (icons = new Map()));
    icons.delete(site);
    icons.set(site, icon);
    if (icons.size > SITE_ICONS) icons.delete(icons.keys().next().value!);
  }

  /** Read every tab into the icon index (after launch), a slice of buckets a turn, rather than on the first navigation that needs it. */
  warmIcons(): void {
    this.tabIcons.catchUpInSlices();
  }

  /** A site's icon if Chord has one: kept from earlier, or on another of this session's tabs there. */
  private knownIcon(session: Session, site: string): string | null {
    const kept = this.siteIcons.get(session)?.get(site);
    if (kept) return kept;
    // Only a tab that's still the state's own node, in this session (a closed private window's never: site-icons.ts).
    const node = iconOn(this.tabIcons, this.deps.state(), site, (n) => this.deps.sessionFor(n) === session);
    if (!node?.favicon) return null;
    this.rememberIcon(session, node.url, node.favicon);
    return node.favicon;
  }

  get(nodeId: NodeId): WebContentsView | undefined {
    return this.views.get(nodeId);
  }

  /** Every tab that has a page, and its contents. */
  *entries(): IterableIterator<[NodeId, WebContents]> {
    for (const [id, view] of this.views) {
      const contents = pageOf(view);
      if (contents) yield [id, contents];
    }
  }

  nodeFor(contents: WebContents): NodeId | undefined {
    for (const [id, view] of this.views) if (view.webContents === contents) return id;
    return undefined;
  }

  /** The tab whose link opened a floating page, when no popup did (Peek from a pinned tab's link, #904). */
  floatingBy(nodeId: NodeId): NodeId | undefined {
    return this.floating.get(nodeId)?.by;
  }

  /** The id of a page that isn't a tab (yet): Peek's, or a mini window's. */
  floatingNodeFor(contents: WebContents): NodeId | undefined {
    for (const [id, page] of this.floating) if (page.view.webContents === contents) return id;
    return undefined;
  }

  /** Tabs with a page loaded. */
  loaded(): NodeId[] {
    return [...this.views.keys()];
  }

  isPlaying(nodeId: NodeId): boolean {
    return this.playing.has(nodeId);
  }

  /** Whether the tab's page shows a video in picture-in-picture. */
  async inPictureInPicture(nodeId: NodeId): Promise<boolean> {
    const contents = pageOf(this.views.get(nodeId));
    if (!contents || this.internal.has(nodeId)) return false;
    // An isolated world shares the page's DOM but not its scripts, so a page can't fake this. A hung page
    // answers no (it can go to sleep), rather than holding up every tab after it.
    return Boolean(await pageCall(contents.executeJavaScriptInIsolatedWorld(999, [{ code: 'Boolean(document.pictureInPictureElement)' }]), false));
  }

  /** The tab's back/forward history as it is now (or as it fell asleep), ready to restore later. */
  history(nodeId: NodeId): NavState | null {
    const contents = pageOf(this.views.get(nodeId));
    if (!contents) return this.pendingHistory.get(nodeId) ?? null;
    if (this.internal.has(nodeId)) return null;
    const restoring = this.restoring.get(nodeId);
    if (restoring?.contents === contents) return restoring.nav;
    return trimNavState(contents.navigationHistory.getAllEntries(), contents.navigationHistory.getActiveIndex());
  }

  /** Load this history, rather than the tab's address, the next time the tab's view is made. */
  restoreHistoryOnLoad(nodeId: NodeId, nav: NavState | null): void {
    if (nav) this.pendingHistory.set(nodeId, nav);
  }

  /** Popups on their way to being tabs (#598), each until tab.open's view.ensure makes its view (openAdopted). */
  private readonly adopting = new Map<NodeId, WebContents>();
  /** Floating pages' sandbox marks (#606, SF1), by the id each would have as a tab: a popup's, till it answers clean. */
  private readonly floatingMarks = new Map<NodeId, TabSandbox>();
  /** Remakes in flight (#601 PR 2, B4), one per tab: sleep, destroy (a close, a move, holdTabs) cancel theirs. */
  private readonly remaking = new Map<NodeId, { cancelled: boolean }>();
  /** Pages made again (#601 PR 2): what they answer never moves a mark (it's frozen at the remake), and a clean one closes them. */
  private readonly remade = new WeakSet<WebContents>();

  ensure(nodeId: NodeId): WebContentsView | undefined {
    const existing = this.views.get(nodeId);
    if (existing) return existing;
    if (this.deps.quitting?.()) return undefined;
    const node = nodeOf(this.deps.state(), nodeId);
    if (node?.kind !== 'tab') return undefined;
    // A warning is up (Safe Browsing): nothing makes the tab a page till you've answered it.
    if (this.deps.state().live[nodeId]?.threat) return undefined;
    const guest = this.adopting.get(nodeId);
    if (guest) {
      // A popup made into this tab (openFrom): its view, around the page Chromium made, which loads itself.
      this.adopting.delete(nodeId);
      const view = guestView(guest);
      view.setBorderRadius(frameRadius[platform]);
      this.views.set(nodeId, view);
      this.wire(nodeId, guest, false);
      this.deps.onContentsCreated(guest, nodeId);
      this.watchSandbox(nodeId, guest);
      // Muted stays muted, as a fresh page's (#601's review, B4).
      if (node.muted) guest.setAudioMuted(true);
      return view;
    }
    // A sandboxed popup's tab (#601): never a fresh page of its own, which would drop the limits its site opened it
    // with. Its page only ever came adopted (above); with it gone (asleep, a relaunch, archived, reopened, another
    // chord's sign-ins, a duplicate), Chord's frame says why instead. The one gate: nothing makes such a tab's page but
    // this (#601's review, B4).
    // Chord's own pages (its session, never the site's) aren't a fresh page of the site: a marked tab may show them
    // (#609 r1, N2). The way back to the web stays here.
    if (node.sandbox && isInternalUrl(node.url) && this.deps.state().live[nodeId]?.sandboxBlocked) {
      // Chord's page now, not the frame.
      queueMicrotask(() => this.deps.dispatch({ t: 'tab.live', nodeId, live: { sandboxBlocked: false } }));
    }
    // PR 2: its page made again with its limits put back (remake), never a fresh one; Chord's frame if that can't be
    // done, till Try again.
    if (node.sandbox && !isInternalUrl(node.url)) {
      if (!this.remaking.has(nodeId) && !this.deps.state().live[nodeId]?.sandboxBlocked) this.remake(nodeId, node);
      return undefined;
    }

    const internal = isInternalUrl(node.url);
    const view = internal
      ? this.deps.createInternalView(node.url)
      : new WebContentsView({
          webPreferences: {
            session: this.deps.sessionFor(node),
            ...PAGE_PREFERENCES,
            ...(this.deps.agentTab?.(nodeId) ? { disableDialogs: true } : {}),
          },
        });
    // And its file pickers held for its whole life, at a layer no page reaches (agents/pickers.ts), armed before its
    // page loads (a frame already on its way when the hold starts would be held without the hold hearing of it).
    // Only an agent's tab waits: any other loads at once, as before (a load asked for right after, an image search's
    // POST, must come after this one, never be overtaken by it).
    const armed = !internal && this.deps.agentTab?.(nodeId) ? holdFilePickers(view.webContents, (detail) => this.deps.onAgentRefused?.(nodeId, 'file', detail)) : null;
    // Only Chord, you, the agent and the page itself send it anywhere, while it's an agent's (own-loads.ts). DevTools do too, while
    // they're open on it.
    if (armed) {
      const page = view.webContents;
      onlyOwnLoads(page, {
        on: () => Boolean(this.deps.agentTab?.(nodeId)) && !page.isDevToolsOpened(),
        told: (what) => {
          this.deps.onAgentRefused?.(nodeId, 'moved', MOVED[what]);
          // A page that stopped working still has: a refused load only gave it an empty renderer (did-start-loading cleared the mark).
          if (this.stoppedWorking.has(page)) this.deps.dispatch({ t: 'tab.live', nodeId, live: { crashed: true, loading: false } });
          // Its first page, if that was on its way, was cut off: nothing waits for it, and Reload loads it.
          if (!this.waiting.has(page) && !this.priming.has(page)) setFirstLoadPending(page, false);
        },
      });
    }
    view.setBorderRadius(frameRadius[platform]);
    this.views.set(nodeId, view);
    if (internal) this.internal.add(nodeId);
    // Made for a tab with a saved title (a relaunch, a crash's restore, waking from sleep): its first page keeps it (#529),
    // unless the tab is being sent elsewhere (navigate drops it: a new view for a crossing, or an asleep tab's address).
    if (!internal && node.title) this.savedTitles.set(view.webContents, { url: node.url, title: node.title });
    this.wire(nodeId, view.webContents, internal);
    this.deps.onContentsCreated(view.webContents, nodeId);
    if (internal) return view;

    // An agent's tab is never restored: it loads its blank priming page first, and Electron restores no history over a
    // page that has loaded anything ("Cannot restore history on webContents that have previously loaded a page"). Its
    // address instead, so a read finds its page (Fable's P1 on #361). Dropped here, so a Stop and Reload before its
    // first page never restores it either (Neon's SF on #373). What it had before it slept is lost: its back/forward
    // list, its scroll position and any unsent form fields.
    const nav = armed ? undefined : this.pendingHistory.get(nodeId);
    this.pendingHistory.delete(nodeId);
    const contents = view.webContents;
    if (nav) {
      this.restoring.set(nodeId, { contents, nav });
      // Committed (restored, or a page of its own): its own history from then on.
      contents.once('did-navigate', () => {
        if (this.restoring.get(nodeId)?.contents === contents) this.restoring.delete(nodeId);
      });
    }
    // Muted stays muted: after sleeping, a restart, or a move to other sign-ins (a new page each time).
    if (node.muted) contents.setAudioMuted(true);
    const url = node.url;
    const load = () => {
      if (contents.isDestroyed()) return;
      if (nav) {
        this.restoreInto(contents, nav, url);
      } else {
        this.start(contents, url);
      }
    };
    // An agent's tab: a blank page first, for a renderer to bypass service workers in (agents/pickers.ts), then its
    // address, only if that answered (fail closed: a service worker would send out of the hold's sight). The blank
    // page is never the tab's: not its address, nor in its back list.
    let overtaken = false;
    /** Its first page's load has started: a load over it from then is only a load, its hold on (#287). */
    let started = false;
    const primed = async () => {
      // Overtaken (or closed) while its hold armed: no blank page asked of it, never a throw from a page gone.
      if (overtaken || contents.isDestroyed()) return void this.priming.delete(contents);
      this.priming.add(contents);
      await contents.loadURL('about:blank').catch(() => undefined);
      // Overtaken while the blank page loaded: no bypass asked for a page that isn't this one's (round 1 of #282).
      if (overtaken) return;
      const bypassed = await bypassServiceWorkers(contents);
      this.priming.delete(contents);
      // Another load came first (whenProxied): it's the page now, never this one over it.
      if (overtaken) return;
      // No bypass, no page (fail closed): the hold is failed (nothing acts there), and what waits on it stops waiting.
      if (!bypassed || contents.isDestroyed()) {
        holdFailed(contents);
        return setFirstLoadPending(contents, false);
      }
      const arrived = () => {
        // A navigation queued behind a new gate meanwhile: a tool call still waits, for that one (Neon's SF5).
        if (this.waiting.has(contents)) this.waitMarked.add(contents);
        else setFirstLoadPending(contents, false);
        contents.off('did-fail-load', arrived);
        const history = contents.navigationHistory;
        if (history.getActiveIndex() > 0 && history.getEntryAtIndex(0)?.url === 'about:blank') history.removeEntryAtIndex(0);
      };
      contents.once('did-navigate', arrived);
      contents.once('did-fail-load', arrived);
      // Through the gate again: the session may have started changing while the hold armed or the page primed (Neon's
      // NB2, round 1 of #323). This turn replaces the one that ran `due` without overtaking it, and a load asked for
      // over it before it starts still overtakes it.
      this.loadTurns.set(contents, {});
      this.whenProxied(
        contents,
        () => {
          started = true;
          load();
        },
        overtake,
      );
    };
    // Its first page is on its way from now (a read or open_tab waits for it, never the blank page before it).
    if (armed) setFirstLoadPending(contents, true);
    // A load asked for over an agent tab's first page before it came (you, in the address bar): its hold is failed (nothing
    // acts there, as a page loaded without its service workers bypassed), and nothing waits for a first page that won't come.
    const overtake = () => {
      if (!firstLoadPending(contents) || started) return;
      overtaken = true;
      // The overtaking page is the tab's: its address, title and history reported, never swallowed as the blank page's
      // (Neon's SF2 on #282).
      this.priming.delete(contents);
      holdFailed(contents);
      setFirstLoadPending(contents, false);
    };
    // An agent's tab is being primed from the moment its load is due, its hold still arming: Stop and Reload see it there
    // (Neon's SF1, round 1 of #292).
    const due = () => {
      if (!armed) return load();
      this.priming.add(contents);
      void armed.then(primed);
    };
    this.whenProxied(contents, due, armed ? overtake : undefined, Boolean(nav));
    return view;
  }

  /** Back where it was: same page, same back/forward list, same scroll position; its address if that fails. */
  private restoreInto(contents: WebContents, nav: NavState, url: string): void {
    const turn = this.loadTurns.get(contents);
    // A history with an address no page shows was never Chord's to save (load-gate.ts): as one that can't be restored.
    const never = nav.entries.some((entry) => handedOver(entry.url, contents.session));
    (never ? Promise.reject(new Error('Not restored')) : contents.navigationHistory.restore({ entries: nav.entries, index: nav.index })).catch(() => {
      // Its address instead, once the session is ready (Neon's NN2, round 1 of #323); never over a load asked for
      // since, waiting or already loading (round 2).
      if (contents.isDestroyed() || contents.navigationHistory.length() > 0 || this.loadTurns.get(contents) !== turn) return;
      // A remade page is never loaded fresh (#617 r2, Opus's N-1): the tripwire closes it, and the frame shows.
      if (this.remade.has(contents)) {
        const nodeId = this.nodeFor(contents);
        return nodeId ? this.tripped(nodeId, contents) : undefined;
      }
      this.whenProxied(contents, () => this.start(contents, url));
    });
  }

  /**
   * A page that isn't a tab yet (Peek, a mini window): a tab's view and
   * wiring, under the id it will have as a tab, so `adopt` can make it one
   * without reloading. Its reports to the store wait until then; its visits
   * still count as history unless it's private.
   */
  createFloating(nodeId: NodeId, { session, url, private: isPrivate, guest, by }: { session: Session; url: string; private: boolean; guest?: WebContents; by?: NodeId }): WebContentsView {
    // A popup Chromium made (#606: Peek's, from a pinned tab's link): its view is made around it, and it loads itself.
    const view = guest
      ? guestView(guest)
      : new WebContentsView({
          webPreferences: { session, ...PAGE_PREFERENCES },
        });
    // A popup its opener can still reach: about:blank till its first page commits, as an adopted tab (#605).
    this.floating.set(nodeId, { view, private: isPrivate, url: guest?.opener ? 'about:blank' : url, ...(by ? { by } : {}) });
    // The page as made: the view forgets it once it's destroyed (view-page.ts), and the proxy may take a while.
    const contents = view.webContents;
    this.wire(nodeId, contents, false);
    this.deps.onContentsCreated(contents, nodeId);
    if (guest) {
      // Pending till its page answers, as an adopted tab's (#606, SF1): Open as tab carries it to the tab's node.
      this.floatingMarks.set(nodeId, { state: 'pending' });
      this.watchSandbox(nodeId, guest);
      return view;
    }
    this.whenProxied(contents, () => {
      void contents.loadURL(url).catch(() => {
        // Load failures show in the page itself, as they would in a tab.
      });
    });
    return view;
  }

  /**
   * A floating page's address: where it is, or, before its first page came (waiting for the session), where it's going
   * (Neon's NSF2, round 1 of #323: Open in, or Peek's Open in Today, never opens a blank tab).
   */
  floatingAddress(nodeId: NodeId): string | undefined {
    const page = this.floating.get(nodeId);
    if (!page) return undefined;
    const contents = pageOf(page.view);
    return contents?.getURL() || page.url;
  }

  /** The floating page with this contents, if it is one. */
  floatingFor(contents: WebContents): NodeId | undefined {
    for (const [id, page] of this.floating) if (page.view.webContents === contents) return id;
    return undefined;
  }

  /**
   * A floating page's sandbox mark (#606, SF1), as a tab's node has one (#601): a popup's page, pending till it
   * answers. What it becomes as a tab carries it (tab.adopt's `sandbox`), so it's never made fresh later.
   */
  floatingSandbox(nodeId: NodeId): TabSandbox | undefined {
    return this.floatingMarks.get(nodeId);
  }

  getFloating(nodeId: NodeId): WebContentsView | undefined {
    return this.floating.get(nodeId)?.view;
  }

  /** The floating page becomes the tab `nodeId` (tab.adopt makes the node), keeping its page and history. */
  adopt(nodeId: NodeId): WebContentsView | undefined {
    const page = this.floating.get(nodeId);
    if (!page || !pageOf(page.view)) return undefined;
    this.floating.delete(nodeId);
    // Its mark is the node's now (tab.adopt's `sandbox`, read first: floatingSandbox).
    this.floatingMarks.delete(nodeId);
    this.views.set(nodeId, page.view);
    page.view.setBorderRadius(frameRadius[platform]);
    // A tab now: closing itself closes it, as any tab's page (#605 r2's nit).
    const contents = pageOf(page.view);
    if (contents) this.closeTabWithPage(nodeId, page.view, contents);
    return page.view;
  }

  /** Every floating page in this session closes (its proxy began failing, #331): none is left sending around it. */
  closeFloatingIn(ses: Session): void {
    for (const [nodeId, page] of [...this.floating]) {
      const contents = pageOf(page.view);
      if (contents && !contents.isDestroyed() && contents.session === ses) this.closeFloating(nodeId);
    }
  }

  /** A floating page that won't become a tab: its page closes. */
  closeFloating(nodeId: NodeId): void {
    const page = this.floating.get(nodeId);
    this.floating.delete(nodeId);
    this.floatingMarks.delete(nodeId);
    const contents = pageOf(page?.view);
    // A page's close takes a moment: a load waiting for its session never starts in it (Neon's SF2, round 1 of #292).
    if (contents) this.stopWaiting(contents);
    if (contents) closePage(contents);
  }

  navigate(nodeId: NodeId, url: string, yours = false): void {
    const view = this.views.get(nodeId);
    if (!view) return;
    // Chord's pages and web pages live in different sessions: crossing over needs a new view.
    if (isInternalUrl(url) !== this.internal.has(nodeId)) {
      this.destroy(nodeId);
      // A navigation, not a restore: its page never keeps the last page's title (round 1 of #537, B1).
      const page = pageOf(this.ensure(nodeId));
      if (page) this.savedTitles.delete(page);
      return;
    }
    const contents = pageOf(view);
    if (!contents || isInternalUrl(url)) return;
    // An asleep tab sent elsewhere has its view made just before this (view.ensure, then view.navigate): never kept.
    this.savedTitles.delete(contents);
    this.load(contents, url, yours);
  }

  /** Silence the tab's page, or let it be heard. A tab without a page is silenced when it gets one (ensure). */
  setMuted(nodeId: NodeId, muted: boolean): void {
    pageOf(this.views.get(nodeId))?.setAudioMuted(muted);
  }

  /** A tab's count as it shows: its page's, else its site's service worker's; hidden when counts are off, or off for its site. */
  private shownBadge(nodeId: NodeId, url: string): TabCount {
    const badge = this.badges.get(nodeId) ?? this.scopeBadge(nodeId, url);
    return badge !== null && countShows(url, this.deps.state().settings.tabCounts) ? badge : null;
  }

  /** The count a service worker gave the tab's site: the one whose scope is the longest start of its address, in its session. */
  private scopeBadge(nodeId: NodeId, url: string): TabCount {
    const node = nodeOf(this.deps.state(), nodeId);
    const scopes = node?.kind === 'tab' ? this.scopeBadges.get(this.deps.sessionFor(node)) : undefined;
    let best: { scope: string; badge: Exclude<TabCount, null> } | null = null;
    for (const [scope, badge] of scopes ?? []) if (url.startsWith(scope) && (!best || scope.length > best.scope.length)) best = { scope, badge };
    return best?.badge ?? null;
  }

  /** A service worker set or cleared its site's count: its tabs under `scope`, in its session, show it now. */
  setScopeBadge(ses: Session, scope: string, raw: unknown): void {
    const badge = pageBadge(raw);
    if (badge === undefined || !/^https?:\/\//.test(scope)) return;
    let scopes = this.scopeBadges.get(ses);
    if (!scopes) this.scopeBadges.set(ses, (scopes = new Map()));
    if (badge === null) scopes.delete(scope);
    else scopes.set(scope, badge);
    this.refreshCounts();
  }

  /** Whether the tab has a count of its own or its site's (its menu offers to hide or show it). */
  hasBadge(nodeId: NodeId): boolean {
    const contents = pageOf(this.views.get(nodeId));
    return this.badges.has(nodeId) || (contents ? this.scopeBadge(nodeId, contents.getURL()) !== null : false);
  }

  /** Counts were turned on or off, hidden for a site, or a service worker's changed: every awake tab shows its own as it is now. */
  refreshCounts(): void {
    const state = this.deps.state();
    for (const [nodeId, view] of this.views) {
      const contents = pageOf(view);
      if (!contents || !state.live[nodeId]) continue;
      const badge = this.shownBadge(nodeId, contents.getURL());
      if (state.live[nodeId]!.badge !== badge) this.deps.dispatch({ t: 'tab.live', nodeId, live: { badge } });
    }
  }

  /** Close the tab's page, keeping its history to load when it's shown again. */
  sleep(nodeId: NodeId): void {
    const nav = this.history(nodeId);
    // Asleep isn't closed: a sandboxed popup's tab keeps its node's mark (#601), so its next page is Chord's frame, never
    // a fresh one.
    this.destroy(nodeId);
    this.restoreHistoryOnLoad(nodeId, nav);
  }

  /** Close the tab's page for a warning (Safe Browsing), keeping only the pages before it. */
  warned(nodeId: NodeId, nav: NavState | null): void {
    this.destroy(nodeId);
    this.restoreHistoryOnLoad(nodeId, nav);
  }

  /** A page for `url`, after the pages the tab kept (`warned`), so Back goes to them. */
  openOver(nodeId: NodeId, url: string): void {
    const nav = this.pendingHistory.get(nodeId);
    // One that isn't from the web is loaded by its address, as a restored history has none.
    this.pendingHistory.delete(nodeId);
    if (nav && /^https?:/i.test(url)) this.restoreHistoryOnLoad(nodeId, { entries: [...nav.entries.slice(0, nav.index + 1), { url, title: '' }], index: nav.index + 1 });
    // Another page: never with the last one's title.
    const page = pageOf(this.ensure(nodeId));
    if (page) this.savedTitles.delete(page);
  }

  destroy(nodeId: NodeId): void {
    // A remake on its way is let go (#601 PR 2, B4): its guest is closed when it comes.
    this.cancelRemake(nodeId);
    const view = this.views.get(nodeId);
    const contents = pageOf(view);
    // What its hold holds fails first, while the debugger that holds it is still on (#115, SF1: a held send never
    // resumed by the close; the agent's letGo, later, finds no page).
    if (contents && !contents.isDestroyed()) {
      failHeld(contents);
      // #608 (#618 r1, B2): what a lease of its group holds from it, too.
      userTabMemberGoing(contents);
    }
    // A page's close takes a moment: a load waiting for its session never starts in it (Neon's SF2, round 1 of #292).
    if (contents) this.stopWaiting(contents);
    this.views.delete(nodeId);
    this.crashReloads.delete(nodeId);
    this.playing.delete(nodeId);
    this.badges.delete(nodeId);
    this.pendingHistory.delete(nodeId);
    this.restoring.delete(nodeId);
    this.internal.delete(nodeId);
    // removeChildView alone keeps the renderer alive; close() frees it (ARCHITECTURE.md §5).
    if (contents) closePage(contents);
  }

  destroyAll(): void {
    for (const id of [...this.views.keys()]) this.destroy(id);
    for (const id of [...this.floating.keys()]) this.closeFloating(id);
  }

  private wire(nodeId: NodeId, contents: WebContents, internal: boolean): void {
    // Whether it's an agent's page, decided once (Neon's nits, round 4 and the final pass of #112): an agent's page is
    // never another's (a tab you keep gets a new page).
    const agentPage = Boolean(this.deps.agentTab?.(nodeId));
    // A page being closed (a pinned tab unloading) still fires a few events on its way out.
    // Only the tab's current page may report, or a late event would mark it loaded again.
    const current = () => !contents.isDestroyed() && this.views.get(nodeId)?.webContents === contents;
    // The tab's page, or its floating page's (Peek, a mini window): whose favicon it may still load.
    const ours = () => current() || (!contents.isDestroyed() && this.floating.get(nodeId)?.view.webContents === contents);
    const dispatch = (command: Command) => {
      if (current()) this.deps.dispatch(command);
    };
    // A page being torn down still fires did-stop-loading; its history is gone by then.
    const history = () =>
      contents.isDestroyed() ? {} : { canGoBack: contents.navigationHistory.canGoBack(), canGoForward: contents.navigationHistory.canGoForward() };
    const live = (patch: Partial<LiveTab>) => dispatch({ t: 'tab.live', nodeId, live: patch });
    // A floating page (Peek, a mini window) isn't in the store yet, but its visits are history (unless private).
    const reportsHistory = () => {
      if (current()) return true;
      const page = this.floating.get(nodeId);
      return Boolean(page && !page.private && page.view.webContents === contents && !contents.isDestroyed());
    };

    /** A restored tab's saved title, kept at its first commit until the page names itself or finishes with none (#529). */
    let savedHeld = false;
    contents.on('did-start-loading', () => live({ loading: true, crashed: false }));
    // A load still waiting for the session keeps the tab loading (a navigation stopped for it: Opus's L1 on #323).
    contents.on('did-stop-loading', () => {
      live({ loading: this.waiting.has(contents), ...history() });
      // Loaded with no title of its own: none (its host shows), as for any page (#529). Not Chord's blank page as it
      // closes one (#939).
      if (savedHeld && !contents.isDestroyed() && !pageGoing(contents)) {
        savedHeld = false;
        dispatch({ t: 'tab.updated', nodeId, title: committedTitle(contents.getTitle(), contents.getURL()) });
      }
    });
    if (internal) {
      // Chord's own page keeps its chord:// address (in development it's served from elsewhere),
      // isn't history, and has no site icon.
      contents.on('page-title-updated', (_event, title) => dispatch({ t: 'tab.updated', nodeId, title }));
      return;
    }

    // Which sites' frames came in it, from its start: what a picture of it may have in it (#734).
    followFrames(contents);

    // History: one visit per page a tab shows. In-page navigations count when they reach a
    // different place (pushState routing), not when only the fragment changes.
    let visited: string | null = null;
    const visit = (url: string) => {
      const place = placeKey(url);
      if (!place || place === visited || !reportsHistory()) return;
      visited = place;
      // The title arrives with page-title-updated; at this point it may still be the last page's.
      this.deps.onVisit(url, '', nodeId);
    };
    contents.on('did-navigate', (_event, url, code) => {
      // Another document at the top: its copy report is heard again (#560 round 1, B1).
      userTabNewDocument(contents);
      // An agent's tab's blank first page (createView), or one nobody asked for (own-loads.ts): never its address. Nor
      // the blank page Chord sends one it's closing to (#939: at quit, the tab comes back as it was).
      if (this.priming.has(contents) || blankedOut(contents) || pageGoing(contents)) return;
      this.stoppedWorking.delete(contents);
      // A new page: the last one's count goes with it.
      const had = this.badges.delete(nodeId);
      const shown = this.shownBadge(nodeId, url);
      if (had || shown !== null) live({ badge: shown });
      // Its icon stays while the site does (a page may never name one, or fail to load it). On another
      // site, the icon Chord has for that one, or none until the page's own arrives: never the last site's.
      const before = nodeOf(this.deps.state(), nodeId);
      const site = siteOf(url);
      // The new entry's own title, never the last page's: a page with no <title> gets no page-title-updated, so the last
      // one stayed and named the wrong page in the sidebar and the assistant's cards (the owner's test of the 0.15
      // preview). A reload or Back keeps the entry's title; one with only its address has none, and its host shows.
      let title = committedTitle(contents.getTitle(), url);
      // The one exception (#529): a restored tab's first commit, of the address it was saved with, keeps its saved
      // title until the page names itself (page-title-updated) or finishes loading with none (did-stop-loading). A
      // redirect elsewhere, and every later navigation, follow the rule above.
      const saved = this.savedTitles.get(contents);
      this.savedTitles.delete(contents);
      savedHeld = false;
      if (saved && !title && url.split('#')[0] === saved.url.split('#')[0]) {
        title = saved.title;
        savedHeld = true;
      }
      if (before?.kind === 'tab' && siteOf(before.url) !== site) {
        dispatch({ t: 'tab.updated', nodeId, url, title, favicon: site ? this.knownIcon(contents.session, site) : null });
      } else {
        dispatch({ t: 'tab.updated', nodeId, url, title });
      }
      live(history());
      visited = null;
      if (code > 0) visit(url);
    });
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame || pageGoing(contents)) return;
      dispatch({ t: 'tab.updated', nodeId, url });
      live(history());
      visit(url);
    });
    contents.on('did-start-navigation', (details) => {
      // One that's refused (own-loads.ts) replaces nothing: what the tab says of its page stays.
      if (!details.isMainFrame || details.isSameDocument || this.priming.has(contents) || unaskedLoad(contents)) return;
      // The icon waits for the page to commit (did-navigate): a navigation can still be cancelled, or download.
      live({ error: null });
    });
    // The frame explains failures instead of showing a blank page. -3 is ERR_ABORTED: the
    // user (or the page) stopped it, which isn't an error.
    contents.on('did-fail-load', (_event, code, _description, url, isMainFrame) => {
      if (isMainFrame && code !== -3) live({ loading: false, error: { code, url }, ...history() });
    });
    contents.on('page-title-updated', (_event, title) => {
      // #939: not the blank page Chord sends one it's closing to.
      if (pageGoing(contents)) return;
      savedHeld = false;
      dispatch({ t: 'tab.updated', nodeId, title });
      if (reportsHistory()) this.deps.onTitle(contents.getURL(), title, nodeId);
    });
    contents.on('page-favicon-updated', (_event, favicons) => void this.loadFavicon(nodeId, contents, favicons, agentPage, ours));
    contents.on('audio-state-changed', (event) => live({ audible: event.audible }));
    // An agent's tab (S18): a dialog or file picker its preload held, or a print its stub refused (#115 PR 2), for the
    // agent's next result. Any frame's.
    contents.ipc.on('page:agentHeld', (event, raw: unknown) => {
      // Only while it's the tab's page (#336, Neon's N2): a page the tab no longer shows is never heard.
      if (!agentPage || !current() || !raw || typeof raw !== 'object') return;
      const { kind, detail } = raw as { kind?: unknown; detail?: unknown };
      if ((kind !== 'dialog' && kind !== 'file' && kind !== 'print') || typeof detail !== 'string') return;
      this.deps.onAgentRefused?.(nodeId, kind, heldFromFrame(kind, detail, event.senderFrame, contents.mainFrame));
    });
    // A tab of yours copied (its page preload): the assistant's lease there puts it back if its click set it off (S18 M2e-2b).
    contents.ipc.on('page:copied', (event) => {
      if (!agentPage && fromTop(event, contents)) userTabCopied(contents);
    });
    // The page rewrote itself (#560 round 1, B1): its copy report can be stopped by the page from here on, so the
    // assistant's lease takes any change of the clipboard as the page's, until the top frame has another document.
    contents.ipc.on('page:copyUnheard', (event) => {
      if (!agentPage && fromTop(event, contents)) userTabCopyUnheard(contents);
    });
    // A frame of an agent's tab, as its preload starts: is an action's guard up? (agent-guard.ts' installFrameGuard)
    contents.ipc.on('page:agentGuardState', (event) => {
      event.returnValue = agentPage && agentGuardUp(contents);
    });
    // The count the page gives itself (counts on tabs, ARCHITECTURE.md §9), from Chord's page preload: its top frame's only.
    contents.ipc.on('page:badge', (event, raw: unknown) => {
      const badge = pageBadge(raw);
      if (badge === undefined || !fromTop(event, contents) || !current()) return;
      if (badge === null) this.badges.delete(nodeId);
      else this.badges.set(nodeId, badge);
      live({ badge: this.shownBadge(nodeId, contents.getURL()) });
    });
    // Playing tabs are never slept or archived, even muted (ARCHITECTURE.md §9).
    contents.on('media-started-playing', () => {
      if (current()) this.playing.add(nodeId);
    });
    contents.on('media-paused', () => {
      if (current()) this.playing.delete(nodeId);
    });

    contents.on('render-process-gone', (_event, details) => {
      // #939: one Chord is closing (its processes ended) is never loaded again.
      if (details.reason === 'clean-exit' || !current() || pageGoing(contents)) return;
      // Reload automatically at most twice, then show "This page stopped" (borrowed from Crest). Never an agent's tab:
      // reloaded at once, it would load before its hold is armed again (round 4 of #112); it shows "This page stopped",
      // and its hold, lost, refuses acting there until it's armed again.
      const attempts = agentPage ? MAX_CRASH_RELOADS : (this.crashReloads.get(nodeId) ?? 0);
      if (attempts < MAX_CRASH_RELOADS) {
        // Through the gate, as your Reload is (#326): never before the session's proxy is set or its rules are on. Not over
        // a load you asked for that's waiting: it starts a renderer anyway, and it's where the tab is going (Opus's SF1,
        // round 1 of #333); and then not counted, as it didn't run (round 2).
        if (!this.waiting.has(contents)) {
          this.crashReloads.set(nodeId, attempts + 1);
          this.reload(contents);
        }
      } else {
        this.stoppedWorking.add(contents);
        live({ crashed: true, loading: false });
      }
      if (this.badges.delete(nodeId)) live({ badge: null });
    });

    // The page menu's open from a frame (#606, route 6) reads what its page said of itself.
    hearSandboxReports(contents);
    hearLinkClicks(contents);
    watchGestures(contents);
    // #607: never while another window of its group is being acted in (before #621's cap counts it); then #606's sandbox rules.
    contents.setWindowOpenHandler((details) =>
      // #939: a page Chord is closing opens nothing.
      pageGoing(contents) || (!isMenuIntent(contents, details) && reachOpenRefused(contents, details.url))
        ? { action: 'deny' }
        : this.capped(nodeId, contents, details, agentPage, () => scriptsOffFor(contents, cleanTopFor(contents, details.url, this.marked(nodeId), this.openFrom(nodeId, details, agentPage, contents)))),
    );
    contents.on('did-create-window', (popup, details) => this.wirePopup(popup, nodeId, contents, details?.url));
    guardRelatedNavigations(contents);
    const tabView = this.views.get(nodeId);
    if (tabView && pageOf(tabView) === contents) this.closeTabWithPage(nodeId, tabView, contents);

    // Peek (DESIGN.md §8.5): following a link in a pinned tab to another site opens it in Peek, so
    // the pinned page stays put. Only links you follow: a page redirecting itself (sign-in flows)
    // navigates as usual, so a navigation counts only just after a click or Enter in the page.
    const gesture: { at: number; point: { x: number; y: number } | null } = { at: 0, point: null };
    this.linkGestures.set(contents, gesture);
    contents.on('input-event', (_event, input) => {
      // Only your hands: a click Chord sends for the assistant never opens Peek (S18 M2e-2b; Neon's B5).
      if (isAgentInput(contents)) return;
      if (input.type === 'mouseDown' || input.type === 'mouseUp') {
        gesture.at = Date.now();
        const mouse = input as Electron.MouseInputEvent;
        gesture.point = { x: mouse.x, y: mouse.y };
      } else if (input.type === 'keyDown' && (input as Electron.KeyboardInputEvent).keyCode === 'Enter') {
        gesture.at = Date.now();
        gesture.point = null;
      }
    });
    contents.on('will-navigate', (event) => {
      if (event.isMainFrame && !event.isSameDocument && this.peekInstead(nodeId, contents, event.url, Date.now())) event.preventDefault();
    });
  }

  /** Your last click, or Enter, in each page: what makes a link one you follow. */
  private readonly linkGestures = new WeakMap<WebContents, { at: number; point: { x: number; y: number } | null }>();

  /**
   * A link followed at `at` opens in Peek, with the pinned page where it was. Asked as the page would go (`will-navigate`),
   * or before, when it has unsaved changes and so isn't going yet (#144, leave-guard.ts).
   */
  peekInstead(nodeId: NodeId, contents: WebContents, url: string, at: number): boolean {
    const gesture = this.linkGestures.get(contents);
    if (!gesture || at - gesture.at > LINK_GESTURE_MS || !this.leadsToPeek(nodeId, contents, url)) return false;
    this.deps.onPeek(nodeId, url, gesture.point);
    return true;
  }

  /**
   * A page that closes itself (`window.close()`, or its opener's `w.close()`): its tab goes too, never left on a page
   * that's gone, which nothing reloads (#605 r1, Fable's S4). Electron's `close` (undocumented: its CloseContents, before
   * the page is destroyed) says the page asked; a page destroyed otherwise (quitting, its window going) never does.
   * Chord's own closes (a close, sleeping, a move) take the page off the tab first, so they never land here.
   */
  private closeTabWithPage(nodeId: NodeId, tabView: WebContentsView, contents: WebContents): void {
    (contents as unknown as NodeJS.EventEmitter).once('close', () => {
      // Still this tab's view as its page asked: nothing of Chord's took it off first. Not one Chord is closing (#939: at
      // quit, it's on its tab still, which comes back next launch).
      if (this.views.get(nodeId) !== tabView || pageGoing(contents)) return;
      // The window that shows the tab, or one that can show its chord (#605 r2): tab.close lands that window elsewhere.
      const state = this.deps.state();
      const node = nodeOf(state, nodeId);
      const windowId = this.deps.windowFor(nodeId) ?? (node ? Object.keys(state.windows).find((id) => chordsFor(state, id).some((c) => c.id === node.chordId)) : undefined);
      if (windowId) this.deps.dispatch({ t: 'tab.close', windowId, nodeId });
    });
  }

  /** Whether following `url` from this tab's page opens Peek: it's pinned, and the link leaves its site. */
  private leadsToPeek(nodeId: NodeId, contents: WebContents, url: string): boolean {
    const node = nodeOf(this.deps.state(), nodeId);
    // Never from a sandboxed popup's tab (#606, B1): Peek's page would be a fresh one, without its limits. Its link opens
    // in the tab itself, as any tab's.
    return node?.kind === 'tab' && node.section === 'pinned' && !node.sandbox && this.views.get(nodeId)?.webContents === contents && isCrossSite(contents.getURL(), url);
  }

  /** Pages with a page made for a link of theirs that's still there (programLink). */
  private readonly linkPages = new WeakSet<WebContents>();
  /** The pages made for them. */
  private readonly linkGuests = new WeakSet<WebContents>();

  /** Whether this page was made only to see whose link to another program it is: never shown, and soon closed. */
  forProgramLink(contents: WebContents): boolean {
    return this.linkGuests.has(contents);
  }

  /**
   * A link to another program that wants a new tab or window (`target=_blank`, `window.open`: many mail links). The handler isn't
   * told which frame asks, and it can be another site's. So the page Chromium makes for it is let be made, never shown: its first
   * navigation says who started it (measured on Linux and Windows, with `noopener` and `noreferrer` too), and it's closed then.
   *
   * One at a time for a page, within the popup cap (`capped`), and only while the page itself could ask. Until it's closed its
   * opener can write in it, as in any popup, but it opens nothing, shows no dialog, and isn't heard. A limit: another site's frame
   * can keep that one place for PROGRAM_LINK_MS, by a navigation it calls off, as often as the cap lets it.
   */
  private programLink(opener: WebContents, url: string): WindowOpenHandlerResponse {
    if (this.linkPages.has(opener) || !this.deps.mayProgramLink?.(opener, url)) return { action: 'deny' };
    return {
      action: 'allow',
      outlivesOpener: true,
      overrideBrowserWindowOptions: { webPreferences: { ...PAGE_PREFERENCES, disableDialogs: true } },
      createWindow: (options) => {
        const guest = (options as { webContents: WebContents }).webContents;
        this.linkPages.add(opener);
        this.linkGuests.add(guest);
        // Its opener can reach it: of one group for the assistant, whatever the page does to its `opener` (#605 r2, SF1).
        if (guest.opener) recordOpener(guest, opener);
        guest.once('destroyed', () => this.linkPages.delete(opener));
        opensNothing(guest);
        guest.setAudioMuted(true);
        const done = () => void closeLater(guest);
        const late = setTimeout(done, PROGRAM_LINK_MS);
        guest.once('did-start-navigation', (details) => {
          clearTimeout(late);
          // First: it goes whatever comes of the asking, and only once this event is over.
          done();
          if (!opener.isDestroyed()) this.deps.onProgramLink?.(opener, details.url, details.initiator ?? null);
        });
        return guest;
      },
    };
  }

  /**
   * window.open from a tab, or from a popup it opened. Real popups (window
   * features given: OAuth, payments) stay windows at the size they asked for,
   * keeping window.opener so they can report back. Everything else becomes a
   * tab in the opener's Chord window.
   */
  private openFrom(openerNodeId: NodeId, details: HandlerDetails, agentPage = Boolean(this.deps.agentTab?.(openerNodeId)), from?: WebContents): WindowOpenHandlerResponse {
    const { url, features } = details;
    let { disposition } = details;
    // An agent's tab (S18) opens nothing: no window, no tab of yours. Your menu's open there is refused as such, and the
    // menu says so (#613 r1, Fable's S4); anything else, the agent hears of.
    if (agentPage) {
      if (!(from && refuseMenuIntent(from, details, 'agent'))) this.deps.onAgentRefused?.(openerNodeId, 'popup', url);
      return { action: 'deny' };
    }
    // The page menu's open from a frame (#606, SF4): yours, its background as asked, never Peek. One-shot.
    const intent = from ? takeMenuIntent(from, details) : undefined;
    if (intent) disposition = intent.background ? 'background-tab' : 'foreground-tab';
    // What the assistant's click set off in a tab of yours (S18 M2e-2b, A6; Neon's B5 and B1 on #150): nothing opens. A
    // window would be unwatched; a new tab, in front or behind, would load with no lease of its own (a download saved
    // unasked, a redirect to an address that deletes or signs out). Said in the chat; the assistant can go there itself,
    // and leaving the site asks every time.
    const opener = pageOf(this.views.get(openerNodeId));
    if (opener !== undefined && !intent && userTabCatching(opener)) {
      // Whole (to 4096): the note judges it by its site, then cuts it (#374, Neon's SF1).
      noteUserTab(opener, 'popup', url.slice(0, 4096));
      return { action: 'deny' };
    }
    // A link to another program (#712), with a size or not: no window and no tab, whatever comes of it. By the page that asks: a
    // tab's, or a floating page's (Peek's or a mini window's, #904), and whether it's asked about is AppLinks' (`mayProgramLink`). A popup's, or a frame's that isn't the page's own, is neither, and is refused, with a size too
    // (Electron would show an empty window).
    const asker = opener ?? pageOf(this.floating.get(openerNodeId)?.view);
    if (from && handedOver(url, from.session)) return asker && from === asker ? this.programLink(asker, url) : { action: 'deny' };
    // An extension's own page, at its blob: addresses too, never in a page that keeps an unsandboxed extension document as
    // its opener (#921 r3, r4), from its popup, its other pages or anything else; nor sent there after (wirePopup,
    // opened-by.ts). It opens as `chrome.tabs.create` would: a tab of its own, with no opener, in the opener's window and
    // chord (#921 r6, Opus's N3). When the opener has an opaque frame (#946), Chromium makes the window or tab so a
    // sandboxed frame's flags stay on it; if its opener turns out to be an unsandboxed extension document, it's closed and
    // opened on its own instead. A blob: or filesystem: one is a document of the page that made it, and isn't opened.
    // Only where the frame that asks may reach it, by its extension's `web_accessible_resources` (#954): Electron doesn't say
    // which frame asked, so with every frame able to, it opens on its own here; with none, nothing opens; otherwise Chromium
    // makes the window, whose opener (or first navigation's initiator, for one with none) says.
    const extensionPage = isExtensionAddress(url);
    if (extensionPage) {
      if (!/^chrome-extension:/i.test(url) || !from) return { action: 'deny' };
      if (!hasOpaqueFrame(from)) {
        const reach = framesReaching(from, url);
        if (reach === 'none') return { action: 'deny' };
        if (reach === 'all') {
          this.openOnItsOwn(openerNodeId, url, disposition === 'background-tab');
          return { action: 'deny' };
        }
      }
    }
    if (!intent && disposition === 'new-window' && features) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          ...windowIcon(),
          // The size a page asks for is its own area, as in Chrome, not the window's frame.
          useContentSize: true,
          autoHideMenuBar: true,
          webPreferences: { ...PAGE_PREFERENCES },
        },
      };
    }
    if (!extensionPage && !/^https?:/i.test(url)) return { action: 'deny' };
    // A floating page's (Peek's, a mini window's) link that wants a new tab (#606, routes 3 and 4). Never its address
    // loaded in the floating page's own top: a fresh page there drops a sandboxed frame's flags, and moves a top the
    // frame wasn't allowed to. Main can't tell a sandboxed frame's link from any other here, so every one goes so: the
    // popup Chromium makes, keeping what its frame set on it.
    const floating = !extensionPage ? this.floating.get(openerNodeId) : undefined;
    if (floating) {
      const page = pageOf(floating.view);
      if (!page) return { action: 'deny' };
      // A link you clicked in its own clean top document (#619): it loads right there, through the gate, as before #606.
      // Never a popup's page (it has a mark), nor one whose top hasn't said it's clean.
      if (!intent && from === page && !this.marked(openerNodeId) && topIsClean(page, page.getURL()) && takeLinkClick(page, details)) {
        this.follow(page, url, details.referrer);
        return { action: 'deny' };
      }
      const background = intent ? intent.background : true;
      // A mini window's: a mini window of its own, where you're looking (#613 r1, the planner's call), in its sign-ins.
      if (this.deps.isMini?.(openerNodeId)) {
        return {
          action: 'allow',
          outlivesOpener: true,
          overrideBrowserWindowOptions: { webPreferences: { ...PAGE_PREFERENCES } },
          createWindow: (options) => {
            const guest = (options as { webContents: WebContents }).webContents;
            if (page.isDestroyed() || guest.session !== page.session) return closeLater(guest);
            // Who opened it (#605 r2, SF1): the frame's page, or the mini window's. One map for #605's related-navigation
            // guard (#613 r2, Fable's S1) and #607's reach group, so a `noopener` guest has no record, like every other
            // adopt (#610 r1, S1); #632's chain cap counts it anyway (noteMade).
            const by = guest.opener ? (electronContents.fromFrame(guest.opener) ?? page) : undefined;
            if (by) recordOpener(guest, by);
            noteMade(guest, page);
            if (!this.deps.onMiniGuest?.(openerNodeId, url, guest)) return closeLater(guest);
            return guest;
          },
        };
      }
      // Peek's: a tab behind (in front, if your menu asked) in Peek's window and its pinned tab's chord, said with Show.
      // What can be known before any page is made is refused before one is, and said (#613 r1, S5).
      const home = this.deps.floatingHome?.(openerNodeId);
      if (!home) {
        this.deps.onPopupRefused?.(undefined, url, 'nowhere');
        return { action: 'deny' };
      }
      if (!chordsFor(this.deps.state(), home.windowId).some((c) => c.id === home.chordId)) {
        this.deps.onPopupRefused?.(home.windowId, url, 'chord');
        return { action: 'deny' };
      }
      if (this.deps.sessionFor({ chordId: home.chordId }) !== page.session) {
        this.deps.onPopupRefused?.(home.windowId, url, 'signins');
        return { action: 'deny' };
      }
      return {
        action: 'allow',
        outlivesOpener: true,
        overrideBrowserWindowOptions: { webPreferences: { ...PAGE_PREFERENCES } },
        createWindow: (options) => {
          const guest = (options as { webContents: WebContents }).webContents;
          // Checked again, now there's a page (fail closed, #606, SF9): its sign-ins are the floating page's and the chord's.
          if (page.isDestroyed() || guest.session !== page.session || this.deps.sessionFor({ chordId: home.chordId }) !== guest.session) return closeLater(guest);
          // Only with an opener (#610 r1, S1): a `noopener` one is in a group of its own.
          const by = guest.opener ? (electronContents.fromFrame(guest.opener) ?? page) : undefined;
          noteMade(guest, page);
          const nodeId = this.adoptAsTab(home.windowId, home.chordId, by, url, guest, background);
          if (!nodeId) return closeLater(guest);
          if (background) this.deps.onOpenedBehind?.(openerNodeId, home.windowId, nodeId);
          return guest;
        },
      };
    }
    // A pinned tab's link to another site opens in Peek, unless it was asked for in the background (⌘/Ctrl-click). Peek
    // shows the popup Chromium makes (#606, route 1), so it keeps what its frame set on it; one Peek can't take now (it's
    // growing into a tab, or its window isn't showing the pinned tab) is a tab behind, never held for later (B4).
    if (!extensionPage && !intent && disposition !== 'background-tab' && opener && this.leadsToPeek(openerNodeId, opener, url)) {
      const peekWindow = this.deps.windowFor(openerNodeId);
      // No window for it: refused before any page, as the general path does (#613 r1, S5), and said.
      if (!peekWindow) {
        this.deps.onPopupRefused?.(undefined, url, 'nowhere');
        return { action: 'deny' };
      }
      return {
        action: 'allow',
        outlivesOpener: true,
        overrideBrowserWindowOptions: { webPreferences: { ...PAGE_PREFERENCES } },
        createWindow: (options) => {
          const guest = (options as { webContents: WebContents }).webContents;
          const node = nodeOf(this.deps.state(), openerNodeId);
          if (node?.kind !== 'tab' || this.deps.agentTab?.(openerNodeId) || this.deps.sessionFor(node) !== guest.session) return closeLater(guest);
          // Only with an opener (#610 r1, S1): a `noopener` one is in a group of its own.
          const by = guest.opener ? (electronContents.fromFrame(guest.opener) ?? pageOf(this.views.get(openerNodeId))) : undefined;
          if (by) recordOpener(guest, by);
          noteMade(guest, pageOf(this.views.get(openerNodeId)));
          if (this.deps.onPeekGuest(openerNodeId, url, guest)) return guest;
          // Peek can't take it now (growing, about 300 ms; or its window isn't showing the pinned tab): a tab behind, said.
          const nodeId = this.adoptAsTab(peekWindow, node.chordId, by, url, guest, true);
          if (!nodeId) return closeLater(guest);
          this.deps.onOpenedBehind?.(openerNodeId, peekWindow, nodeId);
          return guest;
        },
      };
    }
    const windowId = this.deps.windowFor(openerNodeId);
    if (!windowId) return { action: 'deny' };
    // What can be known before any page is made, refused before one is (#605 r1, Fable's N1): no request of a link or
    // a form that won't be a tab ever leaves. Not a tab's; or its chord one the window can't show (said there).
    const state = this.deps.state();
    const openerNode = nodeOf(state, openerNodeId);
    if (openerNode?.kind !== 'tab') return { action: 'deny' };
    if (!chordsFor(state, windowId).some((c) => c.id === openerNode.chordId)) {
      this.deps.onPopupRefused?.(windowId, url, 'chord');
      return { action: 'deny' };
    }
    // The tab is the popup Chromium makes (#598), not a fresh page loading its address: so it keeps what the page that
    // opened it set on it. A sandboxed frame's or page's flags above all (unless it allowed
    // `allow-popups-to-escape-sandbox`), and a form's POST, and `window.opener` for a `window.open` without `noopener`,
    // as in Chrome. It outlives its opener, as a tab does. Every disposition that wants a tab (Alt-click's
    // `save-to-disk` too, #605 r1, Fable's N2: a fresh page there would be unsandboxed, its download allowed).
    return {
      action: 'allow',
      outlivesOpener: true,
      // Its page's preferences, set here, never left to Electron's copy of the opener's and the page's own `features`
      // (`noopener,nodeIntegration=yes` comes this way: #605 r1, N1).
      overrideBrowserWindowOptions: { webPreferences: { ...PAGE_PREFERENCES } },
      createWindow: (options) => {
        const guest = (options as { webContents: WebContents }).webContents;
        const background = disposition === 'background-tab';
        if (extensionPage) {
          const currentOpener = nodeOf(this.deps.state(), openerNodeId);
          if (currentOpener?.kind !== 'tab' || this.deps.agentTab?.(openerNodeId) || this.deps.sessionFor(currentOpener) !== guest.session) return closeLater(guest);
          const how = extensionOpenOf(guest, url);
          if (how === 'own') this.openOnItsOwn(openerNodeId, url, background);
          if (how === 'own' || how === 'refuse') return closeOnceStarted(guest);
          if (how === 'initiator') {
            return byFirstInitiator(guest, {
              adopt: () => void this.openAdopted(openerNodeId, windowId, url, guest, background),
              own: (to) => this.openOnItsOwn(openerNodeId, to, background),
            });
          }
        }
        return this.openAdopted(openerNodeId, windowId, url, guest, background);
      },
    };
  }

  /** `url` in a tab of its own beside `openerNodeId`'s, as a fresh page with no opener; nothing where there's no such window or chord. */
  private openOnItsOwn(openerNodeId: NodeId, url: string, background: boolean): void {
    const windowId = this.deps.windowFor(openerNodeId);
    const state = this.deps.state();
    const opener = nodeOf(state, openerNodeId);
    if (!windowId || opener?.kind !== 'tab' || !chordsFor(state, windowId).some((c) => c.id === opener.chordId)) return;
    this.deps.dispatch({ t: 'tab.open', windowId, url, background, id: uuidv7(), chordId: opener.chordId });
  }

  /**
   * The popup `guest` becomes a new tab in `windowId`, its view made at once (a background tab's too), so every path
   * that walks the tabs (a proxy's hold, a close) sees it from its first load on. Electron wants `guest` back whatever
   * happens: one that can't be a tab here is closed instead, never a tab of a fresh page in its place (which would drop
   * its sandbox). It goes in its opener's chord, whose sign-ins (session) it lives in; a window that can't show that
   * chord makes no tab, and says so.
   */
  private openAdopted(openerNodeId: NodeId, windowId: WindowId, url: string, guest: WebContents, background: boolean): WebContents {
    const opener = nodeOf(this.deps.state(), openerNodeId);
    // Checked again, now there's a page (openFrom checked what it could): fail closed. Not a tab's, an agent's chord
    // (an agent's tab opens nothing: openFrom), or not its opener's sign-ins.
    if (opener?.kind !== 'tab' || this.deps.agentTab?.(openerNodeId) || this.deps.sessionFor(opener) !== guest.session) return closeLater(guest);
    // Who opened it (#605 r2, SF1): the page whose frame asked, or the opener tab's page; kept whatever its page does.
    // Only a popup with an opener (#610 r1, Opus's S1): a `noopener` one (every `target=_blank` link) is in a group of its
    // own, which no page of the opener's can reach.
    const by = guest.opener ? (electronContents.fromFrame(guest.opener) ?? pageOf(this.views.get(openerNodeId))) : undefined;
    noteMade(guest, pageOf(this.views.get(openerNodeId)));
    return this.adoptAsTab(windowId, opener.chordId, by, url, guest, background) ? guest : closeLater(guest);
  }

  /**
   * Adopt a window opened from an extension's popup or own window when it has a sandboxed frame (#946): sandboxed `https:`
   * and `chrome-extension:` opens keep their sandbox flags as a tab, while an unsandboxed opener's extension open becomes
   * a fresh tab with no opener.
   */
  adoptWindowOpen(windowId: WindowId, url: string, guest: WebContents, background = false): WebContents {
    const state = this.deps.state();
    const win = state.windows[windowId];
    if (!win) return closeLater(guest);
    const candidates = chordsFor(state, windowId);
    const active = candidates.find((c) => c.id === win.activeChordId);
    const chord =
      active && !active.agent && this.deps.sessionFor({ chordId: active.id }) === guest.session
        ? active
        : candidates.find((c) => !c.agent && this.deps.sessionFor({ chordId: c.id }) === guest.session);
    if (!chord) return closeLater(guest);
    let openerOrigin: string | null | undefined;
    try {
      openerOrigin = guest.opener ? guest.opener.origin : null;
    } catch {
      openerOrigin = undefined;
    }
    if (openerOrigin === undefined) return closeLater(guest);
    if (isExtensionAddress(url)) {
      if (!/^chrome-extension:/i.test(url)) return closeLater(guest);
      // By its opener's reach (#954): a website's frame in the extension's window may open only what the extension lets it.
      const own = (to: string) => this.deps.dispatch({ t: 'tab.open', windowId, url: to, background, id: uuidv7(), chordId: chord.id });
      const how = extensionOpenOf(guest, url);
      if (how === 'own') own(url);
      if (how === 'own' || how === 'refuse') return closeOnceStarted(guest);
      if (how === 'initiator') {
        return byFirstInitiator(guest, {
          adopt: () => {
            const current = this.deps.state();
            const currentWin = current.windows[windowId];
            if (!currentWin) return void closeLater(guest);
            const currentChords = chordsFor(current, windowId);
            const currentActive = currentChords.find((c) => c.id === currentWin.activeChordId);
            const targetChord =
              currentActive && !currentActive.agent && this.deps.sessionFor({ chordId: currentActive.id }) === guest.session
                ? currentActive
                : currentChords.find((c) => !c.agent && this.deps.sessionFor({ chordId: c.id }) === guest.session);
            if (!targetChord || !this.adoptAsTab(windowId, targetChord.id, undefined, url, guest, background)) closeLater(guest);
          },
          own,
        });
      }
    } else if (openerOrigin !== null && openerOrigin !== 'null') {
      if (!/^https?:/i.test(url)) return closeLater(guest);
      this.deps.dispatch({ t: 'tab.open', windowId, url, background, id: uuidv7(), chordId: chord.id });
      return closeLater(guest);
    }
    const by = guest.opener ? electronContents.fromFrame(guest.opener) : undefined;
    if (by) noteMade(guest, by);
    return this.adoptAsTab(windowId, chord.id, by, url, guest, background) ? guest : closeLater(guest);
  }

  /** openAdopted's tab, for a tab's popup or a floating page's (#606): its id, or null if none was made (said). */
  private adoptAsTab(windowId: WindowId, chordId: ChordId, by: WebContents | undefined, url: string, guest: WebContents, background: boolean): NodeId | null {
    const nodeId = uuidv7();
    this.adopting.set(nodeId, guest);
    if (by) recordOpener(guest, by);
    // Its address till its first page commits: what its page is. One its opener can still reach (`window.opener`) could
    // be written into at the address asked for (open, stop, document.write), so that one shows about:blank, as Chrome.
    const shown = guest.opener ? 'about:blank' : url;
    // Born pending (#601): counted as sandboxed, kept so in chord.db, till its page first answers.
    this.deps.dispatch({ t: 'tab.open', windowId, url: shown, background, id: nodeId, chordId, sandbox: { state: 'pending' } });
    // tab.open's view.ensure took it; still here, no tab was made.
    if (this.adopting.delete(nodeId)) {
      this.deps.onPopupRefused?.(windowId, url, 'chord');
      return null;
    }
    return nodeId;
  }

  /**
   * A page's popup, under the cap (#621, popup-cap.ts): one right after your click or key, or the page menu's, always
   * goes on to `open`; others while the page is under the cap. Past it, refused before any page is made, and said where
   * the page is, once a burst. An agent's page opens nothing anyway, and the agent hears of each (openFrom).
   */
  private capped(nodeId: NodeId, contents: WebContents, details: HandlerDetails, agentPage: boolean, open: () => WindowOpenHandlerResponse): WindowOpenHandlerResponse {
    if (agentPage || isMenuIntent(contents, details)) return open();
    const said = () => this.deps.onPopupRefused?.(this.deps.windowFor(nodeId) ?? this.deps.floatingHome?.(nodeId)?.windowId, details.url, 'flood');
    const perGesture = this.deps.windowManagementAllowed?.(contents) ? WINDOW_MANAGEMENT_POPUPS_PER_GESTURE : undefined;
    return mayOpenPopup(contents, openerRoot(contents), said, undefined, perGesture) ? open() : { action: 'deny' };
  }

  /** Whether this tab's page, or its floating page, is a sandboxed popup's (pending or marked), as the page menu asks (#606). */
  private marked(nodeId: NodeId): boolean {
    const node = nodeOf(this.deps.state(), nodeId);
    return (node?.kind === 'tab' && Boolean(node.sandbox)) || this.floatingMarks.has(nodeId);
  }

  /** Chord's frame for a sandboxed popup's tab with no page (#601): it says why, with Try again and Close tab. */
  private blockSandboxed(nodeId: NodeId): void {
    if (!this.deps.state().live[nodeId]?.sandboxBlocked) queueMicrotask(() => this.deps.dispatch({ t: 'tab.live', nodeId, live: { sandboxBlocked: true, loading: false } }));
  }

  private cancelRemake(nodeId: NodeId): void {
    const job = this.remaking.get(nodeId);
    if (!job) return;
    job.cancelled = true;
    this.remaking.delete(nodeId);
  }

  /**
   * Try again, from Chord's frame (#601 PR 2): the remake once more, never a reload or a fresh page. Whether there was
   * one to try (a marked tab with no page, its frame showing).
   */
  retrySandboxed(nodeId: NodeId): boolean {
    const node = nodeOf(this.deps.state(), nodeId);
    if (node?.kind !== 'tab' || !node.sandbox || this.views.has(nodeId) || this.remaking.has(nodeId) || isInternalUrl(node.url)) return false;
    // Nor over a warning (ensure).
    if (this.deps.state().live[nodeId]?.threat) return false;
    this.remake(nodeId, node);
    return true;
  }

  /**
   * A sandboxed popup's tab's page, made again with its limits (#601 PR 2; sandbox-remake.ts): the policy its mark
   * gives, in its own sign-ins. Async against the synchronous `ensure` (B4): one per tab, cancellable; on arrival the
   * tab must still be there, marked, with no page, in the guest's session, or the guest is closed. Then it's the tab's
   * page, and its history (kept for `history()` meanwhile) is restored through the session's gate.
   */
  private remake(nodeId: NodeId, node: TabNode): void {
    const mark = node.sandbox!;
    // An agent's tab is never a popup's (it opens none); if one were marked, nothing is made for it.
    if (this.deps.agentTab?.(nodeId)) return this.blockSandboxed(nodeId);
    const job = { cancelled: false };
    this.remaking.set(nodeId, job);
    // Frozen at the first remake (#601 plan v2): a tab still pending (Chord closed before its page said) is marked with
    // the strictest policy it's made with, and a remade page's clean answer can never clear it.
    const session = this.deps.sessionFor(node);
    // Never from inside ensure itself (it runs in the store's effects).
    queueMicrotask(() => {
      if (mark.state === 'pending') this.deps.dispatch({ t: 'tab.sandbox', nodeId, sandbox: { state: 'marked', opaque: true } });
      if (this.remaking.get(nodeId) === job) this.deps.dispatch({ t: 'tab.live', nodeId, live: { sandboxBlocked: false, loading: true } });
    });
    const deps = {
      createHost: this.deps.createRemakeHost ?? defaultHost,
      look: (guest: WebContents) => pageCall(guest.executeJavaScriptInIsolatedWorld(SANDBOX_WORLD, [{ code: SANDBOX_LOOK }]), undefined),
      sandboxed: SANDBOXED_DOMAIN_ANSWER,
    };
    const gone = () => job.cancelled || this.remaking.get(nodeId) !== job;
    const startUrl = node.url;
    void remakeGuest(session, sandboxPolicy(mark), deps, gone).then((guest) => {
      const mine = !gone();
      if (mine) this.remaking.delete(nodeId);
      const now = nodeOf(this.deps.state(), nodeId);
      const still = mine && now?.kind === 'tab' && Boolean(now.sandbox) && !this.views.has(nodeId) && !isInternalUrl(now.url);
      if (!guest || guest.isDestroyed() || !still || this.deps.sessionFor(now as TabNode) !== guest.session) {
        if (guest && !guest.isDestroyed()) guest.close();
        if (still) this.blockSandboxed(nodeId);
        return;
      }
      // An address typed meanwhile (#617 r1, Fable's N2): the page goes there, never back to its old history.
      if ((now as TabNode).url !== startUrl) this.pendingHistory.delete(nodeId);
      this.adoptRemade(nodeId, now as TabNode, guest);
    });
  }

  /** The remade guest as the tab's page: wired as any, its history restored (or its address loaded) once its session's ready. */
  private adoptRemade(nodeId: NodeId, node: TabNode, guest: WebContents): void {
    // Made with JavaScript off (a no-scripts policy): its view keeps it so, and what it opens is too (#617 r1, r2).
    if (!sandboxPolicy(node.sandbox!).scripts) scriptsOff.add(guest);
    const view = guestView(guest);
    view.setBorderRadius(frameRadius[platform]);
    this.views.set(nodeId, view);
    this.remade.add(guest);
    this.wire(nodeId, guest, false);
    this.deps.onContentsCreated(guest, nodeId);
    this.watchSandbox(nodeId, guest);
    // The fresh page's tail (#601's review): muted stays muted, its history restored, through the gate.
    if (node.muted) guest.setAudioMuted(true);
    // Always a history restored: one with none gets its address as its one entry (#617 r1). (The load that ran scripts
    // with JavaScript off was the view dropping its preferences: guestView, r2.)
    const nav = this.pendingHistory.get(nodeId) ?? { entries: [{ url: node.url, title: node.title ?? '' }], index: 0 };
    this.pendingHistory.delete(nodeId);
    this.restoring.set(nodeId, { contents: guest, nav });
    guest.once('did-navigate', () => {
      if (this.restoring.get(nodeId)?.contents === guest) this.restoring.delete(nodeId);
    });
    this.whenProxied(
      guest,
      () => {
        if (!guest.isDestroyed()) this.restoreInto(guest, nav, node.url);
      },
      undefined,
      true,
    );
    this.deps.onSandboxedPage?.(nodeId);
  }

  /** A JavaScript-off page that ran scripts (#617 r2): a tab's, tripped; a floating page's, closed (Peek or its mini window goes with it). */
  private scriptsSlipped(nodeId: NodeId, guest: WebContents): void {
    if (this.views.get(nodeId)?.webContents === guest) return this.tripped(nodeId, guest);
    if (this.floating.get(nodeId)?.view.webContents === guest) this.closeFloating(nodeId);
    else if (!guest.isDestroyed()) guest.close();
  }

  /** A remade page that answered unsandboxed (the tripwire, #601 plan v2): closed, its history kept, and the frame shows. */
  private tripped(nodeId: NodeId, guest: WebContents): void {
    if (this.views.get(nodeId)?.webContents !== guest) return;
    this.sleep(nodeId);
    // At once (a page's answer, never inside the store's effects): the windows told next must find the frame, or their
    // ensure would make it again, over and over.
    this.deps.dispatch({ t: 'tab.live', nodeId, live: { sandboxBlocked: true, loading: false } });
    this.deps.onSandboxedPage?.(nodeId);
  }

  /**
   * Whether this tab is an adopted popup (#598) whose page was found sandboxed, couldn't be asked, or hasn't answered
   * clean yet: it never sleeps (a fresh page would drop its sandbox).
   */
  sandboxed(nodeId: NodeId): boolean {
    const node = nodeOf(this.deps.state(), nodeId);
    // Only while its page is here: one with none (Chord's frame) has nothing a sleep would lose, and is archived as any
    // tab is (#609 r1, S1).
    return node?.kind === 'tab' && Boolean(node.sandbox) && this.views.has(nodeId);
  }

  /**
   * An adopted popup's page (#598), asked at each top-level commit till it's found sandboxed (#68's probe, in a world of
   * Chord's): its flags would be lost to a fresh page, so it's marked for good. It counts as sandboxed from adoption on
   * (pending) till a clean answer (#605 r1, SF3: a first load that never commits, or a commit just before an idle look,
   * left it sleepable). Any answer but the clean one marks it, and so does no answer (fail closed).
   */
  private watchSandbox(nodeId: NodeId, guest: WebContents): void {
    // The tab's node's mark; or, while it's a floating page still (#606, SF1), its floating mark, under the same id.
    const mark = () => {
      const node = nodeOf(this.deps.state(), nodeId);
      return node?.kind === 'tab' ? node.sandbox : this.floatingMarks.get(nodeId);
    };
    const set = (sandbox: TabSandbox | null) => {
      if (nodeOf(this.deps.state(), nodeId)) return this.deps.dispatch({ t: 'tab.sandbox', nodeId, sandbox });
      if (!this.floatingMarks.has(nodeId)) return;
      if (sandbox) this.floatingMarks.set(nodeId, sandbox);
      else this.floatingMarks.delete(nodeId);
    };
    /**
     * An answer for this page's document: clean, from the page's own document, clears a pending mark, for good; clean
     * from another (Chromium's error page: #609 r2, Fable's BL-1) changes nothing, asked again at its next commit;
     * anything else marks it.
     */
    const answered = (answer: { domain?: unknown; opaque?: unknown; scripts?: unknown; web?: unknown } | null) => {
      const now = mark();
      if (!now || guest.isDestroyed()) return;
      if (answer?.domain === CLEAN_DOMAIN_ANSWER && answer.web !== true) return;
      if (this.remade.has(guest)) {
        // A page made again (#601 PR 2): its mark is frozen. The tripwire (fail closed: closed, and the frame shows): a
        // page of the site that doesn't say it's sandboxed, word for word; or has its origin where the policy has none;
        // or runs scripts where it has none (#617 r1, Opus's S1, Fable's S3). Only main's look reads scripts: the
        // preload's report says nothing of them (its world can't tell), and that's no trip.
        // (Chromium's error page answers clean, not from the web, and is let go above: #609 r2, BL-1.)
        const policy = sandboxPolicy(now);
        if (!answer) return;
        if (answer.domain !== SANDBOXED_DOMAIN_ANSWER || (policy.opaque && answer.opaque !== true) || (!policy.scripts && answer.scripts === true)) this.tripped(nodeId, guest);
        return;
      }
      // A page made with JavaScript off that runs scripts (an inherited popup, #617 r2): its preferences slipped. Closed
      // (fail closed), and its mark never loosened by it.
      if (scriptsOff.has(guest) && answer?.scripts === true) return this.scriptsSlipped(nodeId, guest);
      if (now.state === 'pending' && answer?.domain === CLEAN_DOMAIN_ANSWER) return set(null);
      // Sandboxed, or no answer (fail closed: opaque is the strictest, scripts unknown). The original's loosest, page
      // after page: opaque only if every one was, scripts if any ran them (#601's review, B2). A page Chord made with
      // JavaScript off never turns its mark to scripts (#617 r2); one that runs them was closed just above, so this is
      // the backstop. Any other page's report may (#617 r3, Fable's N1: a first page that sandboxed itself without
      // scripts, then one with them, was remade with JavaScript off, and broken, for no safety).
      const seen: TabSandbox = { state: 'marked', opaque: answer?.opaque !== false, ...(typeof answer?.scripts === 'boolean' ? { scripts: answer.scripts } : {}) };
      const next = looserMark(now, seen);
      set(scriptsOff.has(guest) && now.state === 'marked' && now.scripts === false && next.state === 'marked' ? { ...next, scripts: false } : next);
    };
    // From a clean top (#625): its first navigation is the one asked for, started by that top frame (and the opener it
    // keeps, if any, is that frame): its flags are the top's, so it gets no mark. Anything else (a frame's, none named,
    // another first navigation) stays pending, as ever: a page that never says is then strictest.
    const clean = cleanTopOf.get(guest);
    if (clean) {
      const first = (event: { isMainFrame: boolean; url: string; initiator?: unknown }) => {
        if (!event.isMainFrame) return;
        guest.off('did-start-navigation', first as never);
        const top = clean.from.isDestroyed() ? undefined : clean.from.mainFrame;
        const opener = guest.opener;
        if (top && event.initiator === top && (opener === null || opener === undefined || opener === top) && sameUrl(event.url, clean.url) && mark()?.state === 'pending') set(null);
      };
      guest.on('did-start-navigation', first as never);
    }
    // At its document's start (#609 r1, SF-4): Chord's page preload reports the probe, from its own world, before the
    // page's scripts and whatever its load waits on. Only the tab's top frame's; a document that answered clean is final.
    guest.ipc.on('page:sandbox', (event, raw: unknown) => {
      if (event.senderFrame !== guest.mainFrame || typeof raw !== 'object' || raw === null) return;
      const answer = raw as { domain?: unknown; opaque?: unknown; scripts?: unknown; web?: unknown };
      const bool = (v: unknown) => (v === true ? true : v === false ? false : undefined);
      answered({ domain: typeof answer.domain === 'string' ? answer.domain : undefined, opaque: bool(answer.opaque), scripts: bool(answer.scripts), web: answer.web === true });
    });
    // The backstop, should no report come (a page the preload doesn't run in): asked at each commit and when it stops
    // loading. Each look's number: only the newest one's lack of an answer may mark it (#605 r3, Fable's Limit 1).
    let looks = 0;
    const look = () => {
      // Its node gone, or no longer marked (it answered clean): nothing to do.
      if (guest.isDestroyed() || !mark()) return;
      const mine = ++looks;
      void pageCall(guest.executeJavaScriptInIsolatedWorld(SANDBOX_WORLD, [{ code: SANDBOX_LOOK }]), NO_ANSWER).then((answer) => {
        if (!mark() || guest.isDestroyed()) return;
        // No answer while its page still loads (Electron answers once a page's load is over): as it was, asked again
        // when it stops loading (#605 r2, Fable's B1). Only the newest look's no answer, once it's stopped, marks it.
        if (answer === NO_ANSWER && (guest.isLoading() || mine !== looks)) return;
        // A remade page that can't be asked once it's stopped loading: tripped (#617 r1), never trusted.
        if (answer === NO_ANSWER && this.remade.has(guest)) return this.tripped(nodeId, guest);
        answered(answer === NO_ANSWER ? null : (answer as { domain?: unknown; opaque?: unknown; scripts?: unknown; web?: unknown } | null));
      });
    };
    guest.on('did-navigate', look);
    guest.on('did-stop-loading', look);
  }

  private wirePopup(popup: BrowserWindow, openerNodeId: NodeId, opener: WebContents, initialUrl = ''): void {
    // Not the app menu: Alt would otherwise reveal it on Windows and Linux.
    popup.removeMenu();
    const contents = popup.webContents;
    // Opened by a page with JavaScript off: made so (scriptsOffFor), and what it opens is too (#617 r1).
    if (scriptsOff.has(opener)) scriptsOff.add(contents);
    // Its navigations too: a caught tab moving a popup window it opened (#605 r1, Fable's limit).
    guardRelatedNavigations(contents);
    let extensionTopAllowed = /^chrome-extension:/i.test(initialUrl) ? initialUrl : null;
    // By its opener's reach, or its first navigation's initiator's for one with none (#954): kept only as a sandboxed frame's.
    const how = extensionTopAllowed ? extensionOpenOf(contents, extensionTopAllowed) : undefined;
    if (extensionTopAllowed && (how === 'own' || how === 'refuse')) {
      if (how === 'own') this.openOnItsOwn(openerNodeId, extensionTopAllowed, false);
      popup.hide?.();
      closeOnceStarted(contents);
      return;
    }
    if (extensionTopAllowed && how === 'initiator') {
      const target = extensionTopAllowed;
      byFirstInitiator(contents, {
        adopt: () => {},
        own: () => this.openOnItsOwn(openerNodeId, target, false),
        notAdopted: () => {
          extensionTopAllowed = null;
          popup.hide?.();
        },
        prevent: false,
      });
    }
    let topCommitted = false;
    contents.once('did-navigate', () => {
      topCommitted = true;
    });
    const opaqueHere = (): boolean => {
      try {
        return contents.opener?.origin === 'null' || (topCommitted && contents.mainFrame.origin === 'null');
      } catch {
        return false;
      }
    };
    // Never to an extension's own page (unless opened by a sandboxed frame, #946), nor its blob: ones (#921 r4).
    const extensionTop = (details: { isMainFrame: boolean; url: string; initiator?: WebFrameMain | null; preventDefault(): void }) => {
      if (!details.isMainFrame || !isExtensionAddress(details.url)) return;
      const allowed =
        mayOpenExtensionTop(contents, details.url) &&
        (opaqueHere() || (!topCommitted && extensionTopAllowed !== null && details.url === extensionTopAllowed)) &&
        // Only where a sandboxed initiator may reach it (#946, #954): an unsandboxed one opens on its own instead.
        extensionOpenFrom(contents.session, details.url, details.initiator) === 'adopt';
      if (!allowed) details.preventDefault();
    };
    contents.on('will-frame-navigate', extensionTop);
    contents.on('will-redirect', extensionTop);
    // Popups follow the same rules as their opener, so a sign-in window can't spawn unchecked windows.
    hearSandboxReports(contents);
    watchGestures(contents);
    // #607: never while another window of its group is being acted in (before #621's cap counts it); then #606's sandbox rules.
    contents.setWindowOpenHandler((details) =>
      // #939: a page Chord is closing opens nothing.
      pageGoing(contents) || (!isMenuIntent(contents, details) && reachOpenRefused(contents, details.url)) ? { action: 'deny' } : this.capped(openerNodeId, contents, details, false, () => scriptsOffFor(contents, this.openFrom(openerNodeId, details, undefined, contents))),
    );
    // Who opened it, kept whatever the page does to `window.opener` (#605 r2, SF1); a `noopener` one has none (#610 r1, S1).
    if (contents.opener) recordOpener(contents, opener);
    startedBy.set(contents, opener);
    contents.on('did-create-window', (child, details) => this.wirePopup(child, openerNodeId, contents, details?.url));
    this.deps.onPopupCreated(contents, openerNodeId);
  }

  /**
   * Fetch through the tab's own session (its cookies apply), keep small icons
   * as data: URLs, and remember each for its site. An icon that can't be had
   * changes nothing: the tab keeps the one it has (its site's, or the monogram).
   */
  /**
   * `agent` is the page's kind as wire() latched it, never the tab's now (#322's B2: a kept or closing tab is no longer
   * an agent's, but its page's late events are still that page's); `ours` whether the page is still the tab's (or its
   * floating page's).
   */
  private async loadFavicon(nodeId: NodeId, contents: WebContents, favicons: string[], agent: boolean, ours: () => boolean): Promise<void> {
    if (!ours()) return;
    // The page this icon is for: by the time it's fetched, the tab may be on another site.
    const page = contents.getURL();
    // An agent's tab (#115, B1): only a data: or own-origin icon, with no credentials and no redirect; none on a Never
    // site (favicon-pick.ts).
    const never = (url: string) => isNeverReadable(url, this.deps.state().settings?.assistant?.neverSites ?? []);
    // A tab of yours: its own site by the Public Suffix List (#324), read in only when it's needed (its icon an http(s)
    // address), as passwords do. Not loaded: no site, so the icon goes without cookies (Neon's SF2, round 1 of #337).
    const first = favicons.find((u) => /^(https?|data):/i.test(u));
    const site = !agent && first && /^https?:/i.test(first) ? (await faviconSites())?.loginSite : undefined;
    // The page may have closed, or stopped being the tab's, while the list loaded (Neon's SF1).
    if (!ours()) return;
    const picked = pickFavicon(favicons, page, { agent, never, ...(site ? { site } : {}) });
    if (!picked) return;
    const { url } = picked;
    const session = contents.session;
    let icon: string | null = null;
    try {
      if (/^data:/i.test(url)) {
        if (usableDataIcon(url, MAX_FAVICON_BYTES)) icon = url;
      } else {
        const signal = AbortSignal.timeout(8000);
        let response: Response;
        try {
          response = await contents.session.fetch(url, { ...picked.init, signal });
        } catch (error) {
          // A tab of yours' own-site icon that redirected (or failed): once more without cookies, wherever it goes, never
          // on to another site with that site's cookies (#324). An agent's: nothing (#115).
          if (agent || picked.init.credentials === 'omit' || signal.aborted || !ours()) throw error;
          response = await contents.session.fetch(url, { credentials: 'omit', signal });
        }
        const type = (response.headers.get('content-type') ?? '').split(';')[0]!.trim();
        const bytes = response.ok && /^image\//.test(type) ? Buffer.from(await response.arrayBuffer()) : null;
        if (bytes && bytes.length > 0 && bytes.length <= MAX_FAVICON_BYTES) icon = `data:${type};base64,${bytes.toString('base64')}`;
      }
    } catch {
      // Unreachable: the tab keeps the icon it has.
    }
    if (!icon) return;
    // An agent's page closed meanwhile, or gone on to a Never site: never kept (#322's SF2).
    if (agent && (contents.isDestroyed() || never(contents.getURL()))) return;
    this.rememberIcon(session, page, icon);
    if (!ours() || siteOf(contents.getURL()) !== siteOf(page)) return;
    this.deps.dispatch({ t: 'tab.updated', nodeId, favicon: icon });
  }
}

