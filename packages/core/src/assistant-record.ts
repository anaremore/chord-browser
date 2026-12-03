/**
 * What a chat remembers about where its contents came from and where they have been sent (docs/decisions/S23-local-or-cloud),
 * and what of it goes to a cloud app. The pure half: main's assistant/to-cloud.ts saves it and makes what's sent.
 *
 * What isn't known is a value of its own, 'unknown', and always the worse of the two: never "no sites", never "nobody".
 * It's saved as nothing at all, so a record from before this, from a file, or one that can't be read is unknown by itself.
 */
import { earlierPart, type AssistantAttachment, type AssistantMessage, type AssistantProvider, type AssistantThread } from './assistant';
import { isNeverReadable, neverSiteKey } from './control-tools';

// Core compiles without DOM types; URL is a global in Node and every browser.
declare const URL: new (url: string) => { protocol: string; hostname: string; origin: string };

/**
 * The sites behind a text, or unknown. Sites alone, as a *Never read* entry names them (`neverSiteKey`), never an address: whether a
 * page is kept or held is asked of its site, and an address can be made up by a page and say what somebody looked for.
 */
export type AssistantFrom = readonly string[] | 'unknown';
/** A cloud app that was given an item, and when. `request`: as what was asked of it, not as an earlier item. */
export interface AssistantGiven {
  app: string;
  at: number;
  request?: true;
}
/** Each cloud app that was given an item, none, or unknown. */
export type AssistantSent = readonly AssistantGiven[] | 'unknown';
/** Who answered, and whether that ran on this computer. */
export interface AssistantBy {
  app: AssistantProvider;
  model: string | null;
  here: boolean;
}
/** The marks as a message's body keeps them: a missing one is unknown. Never in a file (core's records.ts), nor sent to the panel. */
export interface AssistantMarks {
  by?: AssistantBy;
  from?: readonly string[];
  sent?: readonly AssistantGiven[];
}

/** A chat and one of its apps. */
export interface AssistantApp {
  app: AssistantProvider;
  /** Claude's session id or Codex's thread id; null for none, and always for Ollama, which keeps nothing. */
  sessionId: string | null;
  /** Sites of this chat's pages that it hasn't been given and the person hasn't ticked. Unknown: every page. */
  held: AssistantFrom;
  /** The last item that was considered for it: what came before isn't again, sent or not. */
  asked: string | null;
  /** Every site behind what it has been told in this chat. Never shrinks: a model has one stream of text. */
  told: AssistantFrom;
}

export const newAssistantApp = (app: AssistantProvider): AssistantApp => ({ app, sessionId: null, held: [], asked: null, told: [] });

/** More than this in one list is unknown. */
export const SITES_MAX = 200;
const GIVEN_MAX = 50;

/** The site an address is of. Null: none that says whose text it is (a file, a blank page). */
export function siteBehind(url: string): string | null {
  try {
    const u = new URL(url);
    // Made by a page of that site.
    if (u.protocol === 'blob:') return siteBehind(`${u.origin}/`);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const site = neverSiteKey(u.hostname);
    // As an entry it has to be for the same site again (`www.www.example.com` isn't).
    return neverSiteKey(site) === site ? site : null;
  } catch {
    return null;
  }
}

/** What's behind text from these addresses. One that says nothing (a file, a blank page) makes it unknown. */
export function sitesBehind(urls: readonly string[]): AssistantFrom {
  const out = new Set<string>();
  for (const url of urls) {
    const site = siteBehind(url);
    if (site === null) return 'unknown';
    out.add(site);
  }
  return out.size > SITES_MAX ? 'unknown' : [...out];
}

export function joinFrom(...lists: readonly AssistantFrom[]): AssistantFrom {
  const out = new Set<string>();
  for (const list of lists) {
    if (list === 'unknown') return 'unknown';
    for (const a of list) out.add(a);
  }
  return out.size > SITES_MAX ? 'unknown' : [...out];
}

export const sameFrom = (a: AssistantFrom, b: AssistantFrom): boolean => a === b || (a !== 'unknown' && b !== 'unknown' && a.length === b.length && a.every((x) => b.includes(x)));

/** Sites found to be written as Chord writes them: a chat has the same few in each of its messages. */
const sound = new Set<string>();
function isSite(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  if (sound.has(v)) return true;
  if (siteBehind(`http://${v}/`) !== v) return false;
  if (sound.size >= 5000) sound.clear();
  sound.add(v);
  return true;
}

/** A list as it was saved: anything that isn't one Chord wrote is unknown, never a shorter list. */
export function fromOf(raw: unknown): AssistantFrom {
  if (!Array.isArray(raw) || raw.length > SITES_MAX) return 'unknown';
  return raw.every(isSite) ? raw : 'unknown';
}

export function sentOf(raw: unknown): AssistantSent {
  if (!Array.isArray(raw) || raw.length > GIVEN_MAX) return 'unknown';
  const given = (raw as (Partial<AssistantGiven> | null)[]).flatMap((g) =>
    g && typeof g.app === 'string' && g.app && typeof g.at === 'number' && Number.isFinite(g.at) ? [{ app: g.app, at: g.at, ...(g.request === true ? { request: true as const } : {}) }] : [],
  );
  return given.length === raw.length ? given : 'unknown';
}

/** `sent` without one entry that was put there, and with what it had taken the place of (`before`): whatever else came since stays. */
export function withoutGiven(sent: AssistantSent, put: AssistantGiven, before: AssistantSent): AssistantSent {
  if (sent === 'unknown' || before === 'unknown') return sent;
  const mine = (g: AssistantGiven) => g.app === put.app && Boolean(g.request) === Boolean(put.request);
  return sent.some((g) => mine(g) && g.at === put.at) ? [...before.filter(mine), ...sent.filter((g) => !mine(g))] : sent;
}

/** The marks of a message, as they are used everywhere: a step, a card or a divider has none to give. */
export function marksOf(message: AssistantMessage): KnownMarks {
  const body = message.body as AssistantMarks;
  let known = knownMarks.get(body);
  if (!known) {
    const by = body.by;
    known = { by: by && typeof by.app === 'string' && typeof by.here === 'boolean' ? by : 'unknown', from: fromOf(body.from), sent: sentOf(body.sent) };
    knownMarks.set(body, known);
  }
  return known;
}

interface KnownMarks {
  readonly by: AssistantBy | 'unknown';
  readonly from: AssistantFrom;
  readonly sent: AssistantSent;
}
/** Worked out once for each body, which is never changed but replaced: a message to a cloud app asks for all of its chat's. */
const knownMarks = new WeakMap<object, KnownMarks>();

/** Marks to put in a body: an unknown one is left out, and takes the place of one that was known. */
export function marks(m: { by?: AssistantBy | 'unknown'; from?: AssistantFrom; sent?: AssistantSent }): AssistantMarks {
  return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v === 'unknown' ? undefined : v])) as AssistantMarks;
}

/** A question or an answer, with words: what can be given to an app as an earlier turn. */
export const isItem = (m: AssistantMessage): boolean => (m.body.role === 'user' || m.body.role === 'assistant') && m.body.text.trim() !== '';

/** Whether text from there may not reach a cloud app, with these sites kept on this computer: unknown may be from any of them. */
export const isKept = (from: AssistantFrom, kept: readonly string[]): boolean => kept.length > 0 && (from === 'unknown' || from.some((site) => covers(kept, site)));

/** Whether one of the sites is this one or what it's under: *Never read*'s rule, the only one for which site a page is of. */
const covers = (sites: readonly string[], site: string): boolean => isNeverReadable(`http://${site}/`, sites);

/** Whether a cloud app has been given an item: unknown isn't a yes. */
export const wasGiven = (sent: AssistantSent, app: string): boolean => sent !== 'unknown' && sent.some((g) => g.app === app);

/**
 * Whether nothing of a chat has left this computer. The chat's own word isn't enough: an older Chord doesn't write it, and
 * leaves its turns unmarked.
 */
export const stayedHere = (thread: Pick<AssistantThread, 'left'> | null, messages: readonly AssistantMessage[]): boolean =>
  thread?.left === false && messages.filter(isItem).every((m) => marksOf(m).sent.length === 0);

/**
 * The items that were asked or answered on this computer: never sent by a way nobody ticks. An answer that doesn't say who
 * wrote it (#711's) is its question's.
 */
function madeHere(messages: readonly AssistantMessage[]): ReadonlySet<string> {
  const here = new Set<string>();
  let asked = false;
  for (const m of messages) {
    if (m.body.role === 'user') asked = Boolean(m.body.local);
    else if (m.body.role !== 'assistant') continue;
    const { by } = marksOf(m);
    if (by === 'unknown' ? asked : by.here) here.add(m.id);
  }
  return here;
}

/**
 * What Chord sends by itself while there's no card to tick (S23 slice 1a), as it did before: to a session that has seen the
 * chat, what another cloud app was told since, and turns an older Chord wrote since, which don't say who was (once again, at the
 * most, to the app that was); to a new one, every turn. Never what stayed on this computer.
 */
export function everyTurn(earlier: readonly AssistantMessage[], row: AssistantApp, seen: boolean): ReadonlySet<string> {
  const here = madeHere(earlier);
  const items = earlier.filter((m) => isItem(m) && !here.has(m.id));
  if (!seen) return new Set(items.map((m) => m.id));
  const since = earlier.findIndex((m) => m.id === row.asked) + 1;
  const later = new Set(earlier.slice(since).map((m) => m.id));
  const another = (sent: AssistantSent) => (sent === 'unknown' ? since > 0 : sent.length > 0 && !wasGiven(sent, row.app));
  return new Set(items.filter((m) => later.has(m.id) && another(marksOf(m).sent)).map((m) => m.id));
}

/** What's given of the chat to a cloud app with a message: the earlier items' text, which they are, the tabs it's told are attached, and what it changes for that app. */
export interface ForCloud {
  text: string;
  attachments: readonly AssistantAttachment[];
  given: ReadonlySet<string>;
  row: AssistantApp;
}

/**
 * Which earlier items go with a request, by what was ticked and the sites kept on this computer, and what the app is then held
 * from: every site behind the chat's items that it hasn't been given and that wasn't ticked. `pages`: the sites of the pages ticked, or
 * every one (as today, between two cloud apps). Null: the request itself is from a kept site, or may be.
 */
export function forCloud(input: {
  request: AssistantMessage;
  earlier: readonly AssistantMessage[];
  row: AssistantApp;
  /** What the chat's other apps have been told, also where no answer came of it. */
  others: readonly AssistantApp[];
  ticked: ReadonlySet<string>;
  pages: 'every' | readonly string[];
  kept: readonly string[];
}): ForCloud | null {
  const { request, earlier, row, others, ticked, pages, kept } = input;
  const own = marksOf(request).from;
  if (request.body.role !== 'user' || isKept(own, kept)) return null;
  const part = earlierPart(earlier.filter((m) => isItem(m) && ticked.has(m.id) && !isKept(marksOf(m).from, kept)), { clean: true });
  const given = new Set(part.ids);
  // Its own answers, and what was asked of it, hold only what it was told itself.
  const itsOwn = (m: AssistantMessage) => {
    const { by, sent } = marksOf(m);
    return (by !== 'unknown' && by.app === row.app) || (sent !== 'unknown' && sent.some((g) => g.app === row.app && g.request));
  };
  const heldNow = (site: string) => row.held === 'unknown' || covers(row.held, site);
  const mayHave = (site: string) => pages.includes(site) || (row.told !== 'unknown' && row.told.includes(site) && !heldNow(site));
  const behind = joinFrom(row.held, ...others.map((o) => o.told), ...earlier.filter((m) => isItem(m) && !itsOwn(m)).map((m) => marksOf(m).from));
  const held = pages === 'every' ? [] : behind === 'unknown' ? behind : behind.filter((site) => !mayHave(site));
  // A tab of a site it's held from, or that's kept, isn't named to it. A page on screen attaches by itself, so being attached never
  // takes it off.
  const attachments = request.body.attachments.filter((a) => resultMayGo(sitesBehind([a.url]), kept, held));
  const told = joinFrom(row.told, own, sitesBehind(attachments.map((a) => a.url)), ...earlier.filter((m) => given.has(m.id)).map((m) => marksOf(m).from));
  return { text: part.text, attachments, given, row: { ...row, told, held, asked: request.id } };
}

/** Whether a tool's result may go to a cloud app: not when any site behind it is kept or held from it, or may be. */
export function resultMayGo(from: AssistantFrom, kept: readonly string[], held: AssistantFrom): boolean {
  if (isKept(from, kept)) return false;
  if (from === 'unknown') return held !== 'unknown' && held.length === 0;
  return held === 'unknown' ? from.length === 0 : !from.some((site) => covers(held, site));
}

/** A chat's app, as it is or a new one. */
export const appOf = (thread: Pick<AssistantThread, 'apps'>, app: AssistantProvider): AssistantApp => thread.apps?.find((a) => a.app === app) ?? newAssistantApp(app);

export const withApp = (apps: readonly AssistantApp[] | undefined, row: AssistantApp): AssistantApp[] => [...(apps ?? []).filter((a) => a.app !== row.app), row];

/**
 * A chat's apps as they were saved, with the session in the chat's own column, which an older Chord reads and writes: where the
 * two differ, the column is the newer, and nothing is known of what that session was told. `unmarked`: the chat's last turn with no
 * marks. With one, an older Chord may have gone on with any of the sessions, under the same id, and nothing is known of any.
 * `local`: it was with a model here.
 */
export function savedApps(thread: Pick<AssistantThread, 'provider' | 'providerSessionId'>, saved: readonly AssistantApp[], { local, unmarked }: { local: boolean; unmarked: string | null }): AssistantApp[] {
  const { provider, providerSessionId: id } = thread;
  const rows = unmarked ? saved.map((r): AssistantApp => ({ ...r, told: 'unknown' })) : [...saved];
  const row = rows.find((r) => r.app === provider);
  if (!id || (row?.sessionId === id && (row.asked || !unmarked))) return rows;
  // A session from before this, or one an older Chord began: it has the chat up to there, and what comes later is considered for it.
  return withApp(rows, { app: provider, sessionId: id, held: row?.held ?? (local ? 'unknown' : []), asked: unmarked, told: 'unknown' });
}

/** Every copy of a chat that a cloud app may keep. */
export const sessionsOf = (thread: Pick<AssistantThread, 'provider' | 'providerSessionId' | 'apps'>): { app: AssistantProvider; id: string }[] => {
  const all = [...(thread.apps ?? []).map((a) => ({ app: a.app, id: a.sessionId })), { app: thread.provider, id: thread.providerSessionId }];
  const seen = new Set<string>();
  return all.flatMap(({ app, id }) => (id && app !== 'ollama' && !seen.has(`${app} ${id}`) && seen.add(`${app} ${id}`) ? [{ app, id }] : []));
};
