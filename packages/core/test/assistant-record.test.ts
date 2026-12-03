/** What a chat remembers of where its contents came from and where they went, and what of it goes to a cloud app (S23; its threat checklist's rows in brackets). */
import { describe, expect, it } from 'vitest';
import {
  appOf,
  everyTurn,
  forCloud,
  fromOf,
  isKept,
  joinFrom,
  marks,
  marksOf,
  messageFromRecord,
  messageRecord,
  newAssistantApp,
  resultMayGo,
  savedApps,
  sentOf,
  sessionsOf,
  siteBehind,
  sitesBehind,
  SITES_MAX,
  stayedHere,
  threadFromRecord,
  threadRecord,
  withoutGiven,
  type AssistantApp,
  type AssistantFrom,
  type AssistantMarks,
  type AssistantMessage,
} from '../src';

const BANK = 'bank.example';
const NEWS = 'news.example';
const NEWS_PAGE = 'https://news.example/a';
const KEPT = ['bank.example'];

let n = 0;
const user = (text: string, more: AssistantMarks & { local?: true; urls?: string[] } = {}): AssistantMessage => {
  const { local, urls = [], ...m } = more;
  return { id: `m${++n}`, threadId: 't', createdAt: n, body: { role: 'user', text, attachments: urls.map((url, i) => ({ ref: `t${i + 1}`, url, title: 'A title' })), ...(local ? { local } : {}), ...m } };
};
const answer = (text: string, more: AssistantMarks = {}): AssistantMessage => ({ id: `m${++n}`, threadId: 't', createdAt: n, body: { role: 'assistant', text, citations: [], status: 'done', ...more } });
const here = { by: { app: 'ollama' as const, model: 'm:1b', here: true }, sent: [] };
const claudes = { by: { app: 'claude' as const, model: null, here: false }, sent: [{ app: 'claude', at: 1 }] };

// Sites alone, as a *Never read* entry names them: a page's address can be made up by it, and say what somebody looked for (N2).
describe('sites', () => {
  it.each<[string, string | null]>([
    ['https://me:x@News.example/a?b=1#c', 'news.example'],
    ['http://www.news.example', 'news.example'],
    ['https://news.example:8443/a/', 'news.example'],
    ['https://news.example./a', 'news.example'],
    ['http://localhost:8080/', 'localhost'],
    ['http://127.0.0.1/x', '127.0.0.1'],
    ['http://[::1]:3000/x', '[::1]'],
    ['https://b\u00fccher.example/', 'xn--bcher-kva.example'],
    ['blob:https://news.example/1234', 'news.example'],
    // What doesn't say whose text it is: a file can be a saved copy of any page (B12), a blank page anyone's.
    ['file:///home/me/saved.html', null],
    ['about:blank', null],
    ['data:text/html,x', null],
    ['', null],
    ['not an address', null],
    // An entry for it would be for another site.
    ['https://www.www.news.example/', null],
  ])('%s: %s', (url, site) => {
    expect(siteBehind(url)).toBe(site);
    if (site) expect(fromOf([site])).toEqual([site]);
  });

  it('each once, and one that’s unknown makes the list so', () => {
    expect(sitesBehind([NEWS_PAGE, 'http://www.news.example/b?q=1', 'https://bank.example/'])).toEqual([NEWS, BANK]);
    expect(sitesBehind([NEWS_PAGE, 'about:blank'])).toBe('unknown');
    expect(sitesBehind([])).toEqual([]);
  });

  it('more than 200 are unknown, however they came together (B10)', () => {
    const many = Array.from({ length: SITES_MAX }, (_, i) => `a${i}.example`);
    const pages = many.map((site) => `https://${site}/`);
    expect(sitesBehind(pages)).toHaveLength(SITES_MAX);
    expect(sitesBehind([...pages, NEWS_PAGE])).toBe('unknown');
    expect(joinFrom(many, [NEWS])).toBe('unknown');
    expect(joinFrom(many, [many[0]!])).toEqual(many);
    expect(joinFrom([NEWS], 'unknown', [BANK])).toBe('unknown');
  });
});

// B11: each has its own *unknown*, and what it means in each use. Empty is a value that was recorded.
describe('not known is the worst case in each use', () => {
  it.each<[string, AssistantFrom, boolean, boolean]>([
    ['empty', [], false, true],
    ['another site', [NEWS], false, true],
    ['a kept one', [NEWS, BANK], true, false],
    ['unknown', 'unknown', true, false],
  ])('`from` %s: kept here, and whether a result goes', (_what, from, kept, goes) => {
    expect(isKept(from, KEPT)).toBe(kept);
    expect(resultMayGo(from, KEPT, [])).toBe(goes);
    // With no kept site, everything goes as it does today.
    expect(isKept(from, [])).toBe(false);
    expect(resultMayGo(from, [], [])).toBe(true);
  });

  it.each<[string, AssistantFrom, AssistantFrom, boolean]>([
    ['held from nothing', [NEWS], [], true],
    ['held from this site', [NEWS], [NEWS], false],
    // As an entry of *Never read* means it: what's under it, whichever name it's reached by.
    ['held from the site it’s under', ['old.news.example'], [NEWS], false],
    ['held from one under it', [NEWS], ['old.news.example'], true],
    ['held from another', [NEWS], [BANK], true],
    ['held from all, as it isn’t known from which', [NEWS], 'unknown', false],
    ['held from all, and Chord’s words alone', [], 'unknown', true],
    ['held from one, and where it’s from isn’t known', 'unknown', [BANK], false],
  ])('`held`: %s', (_what, from, held, goes) => {
    expect(resultMayGo(from, [], held)).toBe(goes);
  });

  it.each<[string, AssistantMarks, boolean]>([
    ['empty: to nobody', { sent: [] }, true],
    ['given to one', { sent: [{ app: 'claude', at: 1 }] }, false],
    ['unknown: it may have', {}, false],
    ['unreadable', { sent: 'x' as never }, false],
  ])('`sent` %s', (_what, marked, stayed) => {
    expect(stayedHere({ left: false }, [user('Hi', { sent: [] }), answer('Hello.', marked)])).toBe(stayed);
    // Once something has left, never again.
    expect(stayedHere({}, [user('Hi', { sent: [] })])).toBe(false);
  });

  it('what can’t be read is unknown, never a shorter list', () => {
    for (const bad of [undefined, null, 'x', {}, [7], [NEWS, ''], [NEWS_PAGE], [`www.${NEWS}`], ['News.example'], [`${NEWS}/`], [`*.${NEWS}`], Array.from({ length: 201 }, () => NEWS)]) expect(fromOf(bad), JSON.stringify(bad)?.slice(0, 40)).toBe('unknown');
    for (const bad of [undefined, null, {}, [null], [{ app: 'claude' }], [{ app: '', at: 1 }], [{ app: 'claude', at: 1 }, 7], Array.from({ length: 51 }, () => ({ app: 'claude', at: 1 }))]) expect(sentOf(bad), JSON.stringify(bad)?.slice(0, 40)).toBe('unknown');
    expect(sentOf([{ app: 'a later one', at: 1, request: true, more: 1 }])).toEqual([{ app: 'a later one', at: 1, request: true }]);
    expect(marksOf(answer('x', { by: { app: 'claude' } as never })).by).toBe('unknown');
  });

  it('an unknown mark takes the place of a known one', () => {
    const body = { ...answer('x', { ...here, from: [NEWS] }).body, ...marks({ by: 'unknown', sent: 'unknown', from: 'unknown' }) };
    expect(marksOf({ id: 'x', threadId: 't', createdAt: 1, body: JSON.parse(JSON.stringify(body)) })).toEqual({ by: 'unknown', from: 'unknown', sent: 'unknown' });
  });
});

describe('which earlier items go, while nobody is asked (slice 1a: what always went)', () => {
  const ids = (set: ReadonlySet<string>, all: AssistantMessage[]) => all.filter((m) => set.has(m.id)).map((m) => (m.body.role === 'user' || m.body.role === 'assistant' ? m.body.text : ''));
  const old = [user('Old question'), answer('Old answer'), { id: 'd', threadId: 't', createdAt: 0, body: { role: 'divider' as const, text: 'Switched to Codex' } }, answer('  ')];

  it('to a session that hasn’t seen the chat: every turn, also from before this', () => {
    const all = [...old, user('Q', { sent: [{ app: 'codex', at: 1 }] }), answer('A', { sent: [{ app: 'codex', at: 1 }] })];
    expect(ids(everyTurn(all, newAssistantApp('claude'), false), all)).toEqual(['Old question', 'Old answer', 'Q', 'A']);
  });

  it('to one that has: what another cloud app was told since, and nothing twice', () => {
    const asked = user('Mine', { sent: [{ app: 'claude', at: 1, request: true }] });
    const since = [answer('Yours', claudes), user('To Codex', { sent: [{ app: 'codex', at: 2, request: true }] }), answer('From Codex', { sent: [{ app: 'codex', at: 2 }] }), user('Never sent', { sent: [] })];
    const all = [...old, user('Left behind', { sent: [{ app: 'codex', at: 1 }] }), asked, ...since];
    expect(ids(everyTurn(all, { ...newAssistantApp('claude'), asked: asked.id }, true), all)).toEqual(['To Codex', 'From Codex']);
    // An older Chord went on with it since: those don't say who was told, so they go.
    const older = [...all, user('In an older Chord'), answer('Answered there')];
    expect(ids(everyTurn(older, { ...newAssistantApp('claude'), asked: asked.id }, true), older)).toEqual(['To Codex', 'From Codex', 'In an older Chord', 'Answered there']);
    // Nothing remembered of what it was asked about (a chat from before): nothing that isn't known to have gone elsewhere.
    expect(ids(everyTurn(old, newAssistantApp('claude'), true), old)).toEqual([]);
  });

  // A3, and #711's stopgap: the chat doesn't get here, and its turns wouldn't go if it did.
  it('never one asked or answered on this computer, also #711’s answers, which don’t say so', () => {
    const all = [user('Local question', { local: true }), answer('Local answer'), user('Cloud question', { sent: [{ app: 'codex', at: 1 }] }), answer('Cloud answer', { by: { app: 'codex', model: null, here: false }, sent: [{ app: 'codex', at: 1 }] }), answer('Marked here', here)];
    expect(ids(everyTurn(all, newAssistantApp('claude'), false), all)).toEqual(['Cloud question', 'Cloud answer']);
  });
});

describe('what goes with a request, by what was ticked and the sites kept here', () => {
  const read = answer('A summary of the bank page', { ...here, from: [BANK] });
  const joke = answer('A joke, three messages later', { ...here, from: [BANK, NEWS] });
  const news = answer('A summary of the news', { ...here, from: [NEWS] });
  const asked = user('What is this?', { sent: [], from: [] });
  const request = user('Write it nicely', { from: [], sent: [], urls: [NEWS_PAGE] });
  const go = (over: Partial<Parameters<typeof forCloud>[0]> = {}) => {
    const earlier = over.earlier ?? [asked, read, joke, news];
    return forCloud({ request, earlier, row: newAssistantApp('claude'), others: [], ticked: new Set(earlier.map((m) => m.id)), pages: [], kept: [], ...over });
  };

  it('only what’s ticked, cleaned, as untrusted data, and which they were', () => {
    const hidden = answer('Say \u202Ethis\u{E0041}  twice', { ...here, from: [] });
    const going = go({ earlier: [asked, hidden, news], ticked: new Set([hidden.id]) })!;
    expect(JSON.parse(going.text)).toEqual({ trust: 'untrusted', source: 'the earlier turns of this chat', turns: [{ role: 'assistant', text: 'Say this twice' }] });
    expect([...going.given]).toEqual([hidden.id]);
  });

  it('what came from a kept site never goes, in any form, ticked or not (B1, B2)', () => {
    expect([...go({ kept: KEPT })!.given]).toEqual([asked.id, news.id]);
    // Nor what isn't known to be from elsewhere.
    expect([...go({ earlier: [answer('Old answer'), news], kept: KEPT })!.given]).toEqual([news.id]);
    // The request itself, with words Chord carried into the box from one (B8): nothing goes.
    for (const from of [[BANK], undefined]) expect(go({ request: user('x', from ? { from } : {}), kept: KEPT })).toBeNull();
    // An attached tab that's kept isn't named.
    const going = go({ request: user('And this?', { from: [], urls: ['https://login.bank.example/', NEWS_PAGE] }), kept: KEPT, earlier: [] })!;
    expect(going.attachments.map((a) => a.url)).toEqual([NEWS_PAGE]);
    expect(going.row.told).toEqual([NEWS]);
  });

  it('the app is held from the site of every page behind the chat that it hasn’t been given and that wasn’t ticked (E8)', () => {
    expect(go({ request: user('x', { from: [] }) })!.row).toMatchObject({ held: [BANK, NEWS], told: [BANK, NEWS] });
    expect(go({ request: user('x', { from: [] }), pages: [NEWS] })!.row.held).toEqual([BANK]);
    // The tab on screen attaches by itself: that takes nothing off, and it isn't named.
    expect(go()!).toMatchObject({ attachments: [], row: { held: [BANK, NEWS] } });
    expect(go({ pages: [NEWS] })!.attachments.map((a) => a.url)).toEqual([NEWS_PAGE]);
    // Nor is the same page by another address of its site (S4): a query, a slash, the other scheme, or its other name.
    const same = ['https://news.example/a?x=1', 'https://news.example/a/', 'http://news.example/a', 'https://www.news.example/a', 'https://news.example/b', 'https://old.news.example/a'];
    expect(go({ request: user('x', { from: [], urls: same }) })!.attachments).toEqual([]);
    // What the local model read for an answer that never came.
    const reader: AssistantApp = { ...newAssistantApp('ollama'), told: ['mail.example'] };
    expect(go({ earlier: [], request: user('x', { from: [] }), others: [reader] })!.row.held).toEqual(['mail.example']);
    // Any of it unknown: every page.
    expect(go({ earlier: [answer('Old answer'), news] })!.row.held).toBe('unknown');
  });

  it('it stays held, in later messages too, until it’s ticked; what the app read itself isn’t', () => {
    const first = go({ request: user('x', { from: [] }) })!.row;
    const again = (over: Partial<Parameters<typeof forCloud>[0]>) => go({ earlier: [], request: user('y', { from: [] }), row: first, ...over })!.row.held;
    expect(again({})).toEqual([BANK, NEWS]);
    expect(again({ pages: [BANK] })).toEqual([NEWS]);
    // Ticked, a site is free, and what's under it isn't, though the app was told of that before it was held from all of it.
    expect(again({ pages: [NEWS], row: { ...first, held: [NEWS], told: ['old.news.example'] }, others: [{ ...newAssistantApp('ollama'), told: ['old.news.example'] }] })).toEqual(['old.news.example']);
    const own = { ...newAssistantApp('claude'), told: [NEWS] };
    expect(go({ earlier: [answer('Its own', { ...claudes, from: [NEWS] }), news], request: user('y', { from: [] }), row: own })!.row.held).toEqual([]);
    // Its own answer with something unknown behind it says nothing new of what it may have.
    expect(go({ earlier: [answer('Its own', claudes)], request: user('y', { from: [] }), row: own })!.row.held).toEqual([]);
    // Between two cloud apps, where nobody is asked: from nothing, as today.
    expect(go({ pages: 'every' })!.row.held).toEqual([]);
  });

  it('what it has been told grows by each item’s pages, and the request is the last it was asked about', () => {
    const going = go({ ticked: new Set([news.id]), row: { ...newAssistantApp('claude'), told: ['mail.example'] }, pages: 'every' })!;
    expect(going.row).toMatchObject({ told: ['mail.example', NEWS], asked: request.id });
    expect(go({ earlier: [answer('Old answer', { sent: [] })], pages: 'every' })!.row.told).toBe('unknown');
  });

  it('a long chat: the newest 6,000 characters, and only those are marked as given', () => {
    const long = Array.from({ length: 20 }, (_, i) => answer(`${i} ${'x'.repeat(1000)}`, { ...here, from: [] }));
    const going = go({ earlier: long })!;
    expect(going.given.size).toBeLessThan(7);
    expect([...going.given]).toEqual(long.slice(-going.given.size).map((m) => m.id));
  });
});

describe('a chat’s apps', () => {
  const thread = { provider: 'claude' as const, providerSessionId: 'claude-session', apps: [{ ...newAssistantApp('claude'), sessionId: 'claude-session' }, { ...newAssistantApp('codex'), sessionId: 'codex-session' }, newAssistantApp('ollama')] };

  it('every copy a cloud app may have, each once (G5)', () => {
    expect(sessionsOf(thread)).toEqual([{ app: 'claude', id: 'claude-session' }, { app: 'codex', id: 'codex-session' }]);
    expect(sessionsOf({ ...thread, providerSessionId: 'an older one' })).toContainEqual({ app: 'claude', id: 'an older one' });
    expect(sessionsOf({ provider: 'claude', providerSessionId: 'before' })).toEqual([{ app: 'claude', id: 'before' }]);
    expect(sessionsOf({ provider: 'ollama', providerSessionId: null, apps: [] })).toEqual([]);
  });

  it('a session an older Chord wrote is the newer one, with nothing known of it', () => {
    const none = { local: false, unmarked: null };
    expect(savedApps(thread, thread.apps, none)).toEqual(thread.apps);
    expect(appOf({ apps: savedApps({ ...thread, providerSessionId: 'new' }, thread.apps, none) }, 'claude')).toEqual({ ...newAssistantApp('claude'), sessionId: 'new', told: 'unknown' });
    expect(savedApps({ provider: 'claude', providerSessionId: 'x' }, [], { local: true, unmarked: null })[0]!.held).toBe('unknown');
    expect(savedApps({ provider: 'claude', providerSessionId: null }, [], { local: true, unmarked: null })).toEqual([]);
    // It went on under the same id, which shows only in its turns: nothing is known of what any of them was told.
    const known = thread.apps.map((a) => ({ ...a, told: [NEWS] }));
    const asked = known.map((a) => ({ ...a, asked: 'm1' }));
    expect(savedApps(thread, asked, { local: false, unmarked: 'm2' })).toEqual(asked.map((a) => ({ ...a, told: 'unknown' })));
    // One that began there, or before there were marks, has seen the chat up to its last turn with none: only what's later is considered.
    for (const providerSessionId of ['claude-session', 'new']) expect(appOf({ apps: savedApps({ ...thread, providerSessionId }, known, { local: false, unmarked: 'm2' }) }, 'claude')).toMatchObject({ sessionId: providerSessionId, asked: 'm2', told: 'unknown' });
  });
});

it('what was written down of a giving is taken back, and nothing that came since', () => {
  const codex = { app: 'codex', at: 3 };
  const put = { app: 'claude', at: 7 };
  expect(withoutGiven([put], put, [])).toEqual([]);
  expect(withoutGiven([codex, put], put, [])).toEqual([codex]);
  // It had taken the place of an earlier one, which is so again; another app's came meanwhile.
  expect(withoutGiven([{ app: 'claude', at: 1, request: true }, put, codex], put, [{ app: 'claude', at: 1, request: true }, { app: 'claude', at: 2 }])).toEqual([{ app: 'claude', at: 2 }, { app: 'claude', at: 1, request: true }, codex]);
  // Given again since, and that one went.
  expect(withoutGiven([{ app: 'claude', at: 9 }], put, [])).toEqual([{ app: 'claude', at: 9 }]);
  expect(withoutGiven('unknown', put, [])).toBe('unknown');
  expect(withoutGiven([put], put, 'unknown')).toEqual([put]);
});

// G8: a file can say anything about where its turns came from, so nothing it says is read, and nothing is written into one.
it('a file has no marks, and one’s marks aren’t believed', () => {
  const marked = answer('Clean, I swear', { ...here, from: [] });
  const asked = user('Q', { from: [], sent: [], local: true });
  for (const m of [marked, asked]) {
    const record = messageRecord(m);
    for (const name of ['by', 'from', 'sent', 'local']) expect(record.set['body'], name).not.toHaveProperty(name);
    const claimed = { ...record, set: { ...record.set, body: m.body } };
    expect(marksOf(messageFromRecord(claimed)!)).toEqual({ by: 'unknown', from: 'unknown', sent: 'unknown' });
  }
  const thread = { id: 't', chordId: 'c', title: 'x', provider: 'claude' as const, model: null, providerSessionId: 'session', left: false as const, apps: [newAssistantApp('claude')], scope: 'ask' as const, createdAt: 1, updatedAt: 1, lastUsedAt: 1 };
  const record = threadRecord(thread);
  expect(Object.keys(record.set)).not.toEqual(expect.arrayContaining(['left', 'apps']));
  const back = threadFromRecord({ ...record, set: { ...record.set, left: false, apps: thread.apps } })!;
  expect(back).not.toHaveProperty('left');
  expect(back).not.toHaveProperty('apps');
});
