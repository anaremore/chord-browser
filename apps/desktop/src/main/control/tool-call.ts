/** What every control tool shares (split from tools.ts, #213): one call's view of its agent, the tab it names, its page, and the refusals. */
import { committedTitle } from '../page-title';
import { firstLoadPending, pickersUnsecured } from '../agents/pickers';
import { type RiskWhy, CONTROL_REFUSALS, ACT_REFUSALS, barAddress, wholeAddress, isNeverReadable, nodeOf, toolResult, type AssistantToolName, type NodeId, type PageThreat, type State, type TabNode } from '@chord/core';
import type { WebContents, WebContentsView } from 'electron';
import { pageOf } from '../view-page';
import { controlPage, type ControlPage, type LoadGate } from './page';
import { shownOrigin } from './sends';
import type { PageRead } from './extract';
import type { ControlAgent, ControlCard } from './gate';
import type { ControlScope, ToolMemory, ToolOutput } from './scope';

/** What of the browser the tools use: its state, its tabs' pages and reader view. */
export interface ControlBrowser {
  readonly store: { readonly state: State };
  readonly tabs: LoadGate & { get(nodeId: NodeId): WebContentsView | undefined; ensure(nodeId: NodeId): WebContentsView | undefined };
  readonly readers: { viewFor(nodeId: NodeId): WebContentsView | undefined };
}

/** PDFs kept per agent for later ranges and citations; the oldest goes first. */
export const PDFS_KEPT = 3;

export const NEVER = 'This page can never be read (a private window, a Chord page, or a site the user keeps private).';
/** A picture of a page with such a site's frame in it (#734): which site isn't said. */
export const NEVER_FRAME = 'No picture was taken: part of this page is from a site the user keeps private, and the picture would show it. Read the page as text instead, which leaves that part out.';

/** Why a tab the scope won't read is refused: the scope's own words if it has them (sharing ended), else NEVER. */
export const unreadable = (scope: ControlScope, node: TabNode): string => scope.whyNot?.(node) ?? NEVER;

export const refuse = (why: string, problems?: string[]): ToolOutput => ({ text: toolResult({ refused: why, ...(problems ? { problems } : {}) }, false), isError: true });

/** One call's view of its agent: the scope, the browser, and the call's own Stop. */
export interface Call {
  scope: ControlScope;
  browser: ControlBrowser;
  signal: AbortSignal;
  /** The scope's card for this read, if it needs one: null to go on, else the refusal (`no`, in the front door's words, for a no). */
  card(tool: AssistantToolName, node: TabNode | null, description: string, target: string[], no: string): Promise<ToolOutput | null>;
  /** Stop came while the call waited: it answers already, and must change nothing more (the agent's memory, the chat). */
  stopped(): boolean;
  /** The scope's activity line, unless the call was stopped. */
  activity(tool: string, summary: string, detail?: string, ok?: boolean): Promise<void>;
  /** #143: when this call answers by (Date.now() time; scope.callDeadlineMs from its start), or null: no deadline. */
  deadline: number | null;
  /** The tab it's on, once that's known. */
  on?: NodeId;
  /** An action: whether its input, or its load, has gone in. */
  went?: () => boolean;
}

/** A refusal's sentence: the shared layer's `{data: {refused}}`, or an agent's plain text (toPlain). */
export function refusalOf(out: ToolOutput): string {
  try {
    const data = (JSON.parse(out.text ?? '') as { data?: { refused?: unknown; error?: unknown } }).data;
    if (typeof data?.refused === 'string') return data.refused;
    if (typeof data?.error === 'string') return data.error;
  } catch {
    // Plain words already.
  }
  return out.text || 'That page could not be read.';
}

/** A refusal's sentence changed, everything else it says kept (its notes, its envelope). */
export function withRefused(out: ToolOutput, why: string): ToolOutput {
  try {
    const parsed = JSON.parse(out.text ?? '') as { trust?: string; data?: Record<string, unknown> };
    if (!parsed.data) return refuse(why);
    const { error: _error, ...data } = parsed.data;
    return { ...out, text: toolResult({ ...data, refused: why }, parsed.trust === 'untrusted') };
  } catch {
    return refuse(why);
  }
}



const isTab = (browser: ControlBrowser) => (id: NodeId) => nodeOf(browser.store.state, id)?.kind === 'tab';

/** The tab a ref names, or the refusal: `unknown` in the front door's words, a closed tab's in the gate's. */
export function resolveTab(call: Call, ref: unknown, unknown: string): TabNode | ToolOutput {
  const found = call.scope.refs.resolve(ref, isTab(call.browser));
  if (!found.ok) return refuse(found.why === 'closed' ? CONTROL_REFUSALS.closed : unknown);
  return onTab(call, nodeOf(call.browser.store.state, found.id) as TabNode);
}

/** The tab this call is on, or its refusal: with Safe Browsing's warning in the page's place there's nothing there, for any tool. */
export function onTab(call: Call, node: TabNode): TabNode | ToolOutput {
  call.on = node.id;
  const why = warnedWhy(call, node);
  return why ? refuse(why) : node;
}

/** The page that was flagged, or the frame in it, is a site the user keeps private: an agent hears nothing of the warning. */
export const flaggedPrivate = (threat: PageThreat, sites: readonly string[]): boolean => [threat.url, threat.frameUrl].some((url) => url !== null && isNeverReadable(url, sites));

/**
 * What's said of a tab with Safe Browsing's warning in its page's place; null if there's none, or the agent may not know of it. The
 * tab's own address is the page's before it: where the flagged one was is the threat's.
 */
function warnedWhy(call: Call, node: TabNode): string | null {
  const threat = call.browser.store.state.live?.[node.id]?.threat;
  if (!threat || !call.scope.readable(node)) return null;
  if (flaggedPrivate(threat, call.scope.neverSites())) return NEVER;
  // A tab shared on one site, and it was on another.
  if (call.scope.siteOk && !call.scope.siteOk(node, threat.url)) return unreadable(call.scope, node);
  return call.went?.() ? CONTROL_REFUSALS.warnedAfter : CONTROL_REFUSALS.warned;
}

/** What the user said or did about it stands, whatever came of the page. (Sends dropped as they didn't answer aren't: that says to do the step again.) */
const THEIRS = new Set<string>([ACT_REFUSALS.sendsDenied, ACT_REFUSALS.sharedPaused]);
const isTheirs = (why: string): boolean => (why.startsWith('The user ') && why !== ACT_REFUSALS.sendsDropped) || THEIRS.has(why);

/**
 * The answer, if the warning came up during the call: its page was closed then, at any of a tool's waits, and each has its
 * own words for a page that's gone. Said here, for all of them.
 */
export function warnedMeanwhile(call: Call, out: ToolOutput): ToolOutput {
  const node = out.isError && call.on ? nodeOf(call.browser.store.state, call.on) : undefined;
  const why = node?.kind === 'tab' ? warnedWhy(call, node) : null;
  return why && !isTheirs(refusalOf(out)) ? withRefused(out, why) : out;
}

export const isOutput = (x: TabNode | ToolOutput): x is ToolOutput => !('kind' in x);

/** Addresses a page can be read at; anything else (blank, an error page, not loaded yet) is simply not readable now. */
export const READABLE_ADDRESS = /^(https?|file):/i;

/**
 * Whether the tab can still be read where it is now, as its refusal; null if so. Asked again after the approval
 * card, after the load and after the read: a redirect or a navigation meanwhile can land on a *Never read* site,
 * and what was read there is thrown away. A tab that closed, or a page that's gone, is refused too. `page`: where
 * the page is, which can be ahead of the tab's saved address; `urls`: where the read itself says it was;
 * `unread`: what to say when one of them is no web address (the read's usual words).
 */
/**
 * A crashed page's refusal (#115 PR 2; #336), by the TAB, never the caller's scope alone (Neon's NB3): `went`, input
 * (or a load) had gone in, so the step may have gone in.
 * - A tab of the user's (not an agent's chord), leased or shared: Chord reloads it, so no reload advice (Fable's S4).
 * - An outside agent's own tab (an agent's chord), the agent itself acting there (no lease): Chord never reloads it, so
 *   its own way first, a new tab of the address and this one closed (Fable's S2).
 * - An agent's tab reached by a caller that can't open or close tabs (the assistant): the user's reload, nothing else.
 */
export function crashedWhy(call: Call, nodeId: NodeId, went: boolean): string {
  const state = call.browser.store.state;
  const node = nodeOf(state, nodeId);
  const agents = Boolean(node && state.chords?.[node.chordId]?.agent);
  if (!agents) return went ? ACT_REFUSALS.crashedAfterYours : ACT_REFUSALS.crashedYours;
  if (call.scope.act && !call.scope.act.lease) return went ? ACT_REFUSALS.crashedAfter : ACT_REFUSALS.crashed;
  return went ? ACT_REFUSALS.crashedAfterAgentTab : ACT_REFUSALS.crashedAgentTab;
}

export function blockedNow(call: Call, nodeId: NodeId, page: ControlPage | null, unread: string, ...urls: string[]): string | null {
  return blockedAfter(call, nodeId, page, unread, false, ...urls);
}

/** blockedNow, after an action whose input (or load) may have gone in (`went`): a crash then says so (#336, Neon's NB2). */
export function blockedAfter(call: Call, nodeId: NodeId, page: ControlPage | null, unread: string, went: boolean, ...urls: string[]): string | null {
  // Settings' Nothing (or the scope's own off), turned on meanwhile: nothing more is read (round 1 of #232, SF2).
  const off = call.scope.off();
  if (off) return off;
  const now = nodeOf(call.browser.store.state, nodeId);
  if (now?.kind !== 'tab') return CONTROL_REFUSALS.closed;
  if (!call.scope.readable(now)) return unreadable(call.scope, now);
  const warned = warnedWhy(call, now);
  if (warned) return warned;
  if (page?.gone()) return unread;
  // Its page waits for your answer (#240): nothing in it answers till then, so that's said at once, never a read that
  // times out. After a step that went in, the step's own result stands.
  if (!went && call.browser.store.state.live?.[nodeId]?.asking) return CONTROL_REFUSALS.asking;
  // Its page crashed: said so, at once, for every read and act (#336, Fable's S1).
  if (page?.crashed?.()) return crashedWhy(call, nodeId, went);
  const addresses = [...(page ? [page.url()] : []), ...urls];
  const sites = call.scope.neverSites();
  if (addresses.some((url) => READABLE_ADDRESS.test(url) && isNeverReadable(url, sites))) return NEVER;
  // A tab shared on one site is never read on another (an outside agent's scope).
  if (call.scope.siteOk && addresses.some((url) => READABLE_ADDRESS.test(url) && !call.scope.siteOk!(now, url))) return unreadable(call.scope, now);
  return addresses.every((url) => READABLE_ADDRESS.test(url)) ? null : unread;
}

/**
 * Why a card's no wasn't the user's (S18 M2e-1, Neon's B2 on #116): the tab closed, Stop, or the user took the tab
 * over (its cards let go of since `released` was taken). Null: the user said no.
 */
export function notTheirNo(call: Call, agent: ControlAgent, nodeId: NodeId, released: number): string | null {
  if (nodeOf(call.browser.store.state, nodeId)?.kind !== 'tab') return CONTROL_REFUSALS.closed;
  if (call.stopped()) return CONTROL_REFUSALS.stopped;
  if (agent.state(nodeId).paused) return CONTROL_REFUSALS.paused;
  if (agent.releases(nodeId) !== released) return ACT_REFUSALS.takenOver;
  return null;
}

/** The tab's page, loading it if it's asleep or wasn't opened since launch. */
export async function loadedPage(browser: ControlBrowser, nodeId: NodeId, signal?: AbortSignal): Promise<ControlPage | null> {
  // A view whose page is gone (its renderer died) has none to wait on.
  const contents = pageOf(browser.tabs.ensure(nodeId));
  if (!contents) return null;
  // A page with a frame held unsecured never finishes loading (agents/pickers.ts): no waiting on it.
  // Stop and the client's cancel end the wait at once (round 1 of #145, SF3).
  // Nor on a crashed page (#336, Fable's S1): it never loads, and blockedNow says why at once.
  if (!pickersUnsecured(contents) && !contents.isCrashed()) await pageLoaded(contents, 15_000, signal);
  return contents.isDestroyed() ? null : controlPage(contents, browser.tabs);
}

/**
 * Waits (at most `ms`) for the tab's page to have loaded: not loading, and past an agent's tab's blank first page
 * (tabs.ts loads one first, to bypass service workers in, then the tab's address).
 */
export async function pageLoaded(contents: WebContents, ms: number, signal?: AbortSignal): Promise<void> {
  const until = Date.now() + ms;
  // Never on a crashed page (#336, Neon's NSF3): it won't load, and the read or action says why at once.
  const waiting = () => !contents.isDestroyed() && !contents.isCrashed() && (contents.isLoading() || firstLoadPending(contents));
  while (waiting() && Date.now() < until && !signal?.aborted) {
    await new Promise<void>((done) => {
      const finish = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', finish);
        contents.off('did-stop-loading', finish);
        contents.off('destroyed', finish);
        contents.off('render-process-gone', finish);
        done();
      };
      // An agent's tab between its blank page and its first: looked at again shortly (that load may not have started yet).
      const timer = setTimeout(finish, contents.isLoading() ? until - Date.now() : 50);
      signal?.addEventListener('abort', finish, { once: true });
      contents.once('did-stop-loading', finish);
      // Closed mid-load (#116), or crashed (NSF3): at once, not at the time limit.
      contents.once('destroyed', finish);
      contents.once('render-process-gone', finish);
    });
  }
}

/** The tab's page as it is now, without waking it. */
export function currentPage(browser: ControlBrowser, nodeId: NodeId): ControlPage | null {
  const contents = pageOf(browser.tabs.get(nodeId));
  return contents ? controlPage(contents, browser.tabs) : null;
}

/** A tab read, and where (the assistant's readFrom: its origin then, Neon's B3 on #151). */
export function markRead(memory: ToolMemory, nodeId: NodeId, url: string): void {
  memory.read.add(nodeId);
  const origin = originOf(url);
  if (origin) memory.readFrom?.add(origin);
}

/**
 * The card's step for what an action's page held (askHeld): its sites, or the step a document's address is. Leaving:
 * the whole address, and what sent the tab on (`from`: the address navigate went to; else a page on the site), never the
 * bar's short one (Neon's B1 and N5 on #151). Another step (a delete or sign-out address): the short one.
 */
export function heldStep(held: { url: string; why: RiskWhy | null; by?: 'worker' | 'window' | null }[], sites: string[], why: RiskWhy | null, pageUrl: string, from?: string): NonNullable<ControlCard['step']> {
  // #608: all of it from the site's background worker, or from a window of the group: the card says so.
  const by = held[0]?.by;
  if (!why) return { why: 'send', site: shownOrigin(originOf(pageUrl), pageUrl), fields: [], more: 0, sends: sites.map((o) => shownOrigin(o, pageUrl)), ...(by && held.every((h) => h.by === by) ? { by } : {}) };
  const url = held.find((h) => h.why)?.url ?? '';
  const site = shownOrigin(sites[0] ?? '', pageUrl);
  if (why === 'leave') return { why, site, fields: [], more: 0, going: wholeAddress(url), from: from ?? `A page on ${shownOrigin(originOf(pageUrl), pageUrl)}` };
  return { why, site, fields: [], more: 0, going: barAddress(url) };
}

/** An address's origin (scheme, host and port), or empty. */
export function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}
/** The page id taken before a read, if the page is still that document: one that navigated meanwhile gets none. */
export const sameId = (page: ControlPage, before: string): string | undefined => (before && page.id === before ? before : undefined);

/** Chromium's PDF viewer: the page's own document says application/pdf (and the extractor sees only the viewer). */
export function isPdf(page: PageRead | null, url: string): boolean {
  if (page) return page.contentType === 'application/pdf';
  try {
    return /\.pdf$/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

export function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

/** How long a page's title a step's row or card says, in characters (`cleanTitle`). */
const TITLE_MAX = 100;

/**
 * A page's title as a row or a card says it (Carbon's SF1 on #408): no control or format characters (direction marks,
 * zero-width spaces, tag characters: a title can't reverse or hide Chord's own words), no line breaks, curly quotes
 * straight (a title can't close Chord's quote and go on as if Chord said it), its space collapsed, at most TITLE_MAX
 * characters with an ellipsis. Empty when nothing is left: the caller then names the page another way.
 */
export function cleanTitle(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const text = raw
    .replace(/[\p{Cc}\u2028\u2029]/gu, ' ')
    .replace(/\p{Cf}/gu, '')
    .replace(/[“”„‟«»]/g, '"')
    .replace(/[‘’‚‛‹›]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  const chars = [...text];
  return chars.length > TITLE_MAX ? `${chars.slice(0, TITLE_MAX - 1).join('').trimEnd()}…` : text;
}

/** A tab as a card or a row names it before anything of it is read: its title, cleaned, else its host. */
export const tabName = (node: { title?: string; url: string }): string => cleanTitle(node.title) || safeHost(node.url);

/**
 * A page as a step's row names it once it's read (#407, #409): the read page's own title, cleaned; then the tab's title,
 * only while the tab is still the page read at the address read (Chord takes a committed entry's own title with its
 * address, so a matching address never carries the last page's title); then the read page's host. Never a title
 * from before a navigation during the card. `samePage`: the page didn't move on while it was read.
 */
export function readName(browser: ControlBrowser, nodeId: NodeId, read: { title?: string; url: string }, samePage: boolean): string {
  const live = nodeOf(browser.store.state, nodeId);
  const liveTitle = samePage && live?.kind === 'tab' && live.url === read.url ? cleanTitle(live.title) : '';
  // A title that's only the page's address (Chromium's getTitle for an untitled page) is none (page-title.ts).
  return cleanTitle(committedTitle(read.title ?? '', read.url)) || liveTitle || safeHost(read.url);
}
