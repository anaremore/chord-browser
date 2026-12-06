/** From a page's request to the program (app-links/broker.ts, #712), Electron's events stood in for as they were measured (S22's evidence.md). */
import { EventEmitter } from 'node:events';
import type { NodeId } from '@chord/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppLinks, type AppLinksDeps } from '../../src/main/app-links/broker';

const A = 'https://a.example';
const B = 'https://b.example';
const T = 't' as NodeId;

/** A tab's page: its events, and its document's origin. */
class Page extends EventEmitter {
  mainFrame: { origin: string; parent: null } = { origin: A, parent: null };
  /** A navigation of a page's own, to its end: its frame's start, each redirect, and the request for the last address. */
  go(url: string, { by = A, main = true, frame = 7, through = [] as string[] }: { by?: string | null; main?: boolean; frame?: number; through?: string[] } = {}) {
    const addresses = [...through, url];
    const details = { isMainFrame: main, isSameDocument: false, frame: { frameTreeNodeId: frame } };
    this.emit('did-start-navigation', { ...details, url: addresses[0], initiator: by === null ? null : { origin: by } });
    for (const next of addresses.slice(1)) this.emit('will-redirect', { ...details, url: next });
  }
}

let now: number;
let page: Page;
let links: AppLinks;
let alive: Set<string>;
let agent: boolean;
const deps = {
  nameOf: vi.fn<AppLinksDeps['nameOf']>(),
  iconOf: vi.fn<AppLinksDeps['iconOf']>(),
  open: vi.fn<AppLinksDeps['open']>(),
  failed: vi.fn<AppLinksDeps['failed']>(),
  tellAgent: vi.fn<AppLinksDeps['tellAgent']>(),
  changed: vi.fn(),
  pathOf: vi.fn<AppLinksDeps['pathOf']>(),
  save: vi.fn<AppLinksDeps['save']>(),
  toast: vi.fn<AppLinksDeps['toast']>(),
  refusedActing: vi.fn<AppLinksDeps['refusedActing']>(),
};
const pages = new Map<unknown, string>();
beforeEach(() => {
  vi.resetAllMocks();
  deps.nameOf.mockImplementation(({ kind }) => (kind === 'zoommtg' ? 'Zoom' : ''));
  deps.iconOf.mockResolvedValue(null);
  deps.open.mockResolvedValue();
  deps.pathOf.mockResolvedValue(null);
  now = 1_000_000;
  agent = false;
  alive = new Set([T]);
  pages.clear();
  links = new AppLinks({ ...deps, own: 'Chord', home: '/home/a', privateScope: () => null, saved: () => ({}), acting: () => false, nodeFor: (contents) => pages.get(contents) as NodeId | undefined, agentTab: () => agent, exists: (id) => alive.has(id), platform: 'linux' }, () => now);
  page = new Page();
  pages.set(page, T);
  links.attach(page as never, T);
  links.onScreen(new Set([T]));
});
const asks = (url: string, how: Parameters<Page['go']>[1] = {}) => {
  page.go(url, how);
  links.requested(page as never, url);
  return links.promptFor(T);
};
const yes = () => ((now += 1000), links.respond(T, links.promptFor(T)!.id, true));

describe('whose link it is', () => {
  it.each<[string, Parameters<Page['go']>[1], string | null]>([
    ['the page’s own', {}, 'a.example'],
    ['a redirect’s: the site that sent the person there', { through: [`${B}/to`] }, 'b.example'],
    ['a frame of the page’s own', { main: false }, 'a.example'],
    ['another site’s frame', { by: B, main: false }, null],
    ['another site’s frame sends the page', { by: B }, null],
    ['a limited frame', { by: 'null', main: false }, null],
    ['Chord’s own load, or nobody there any more', { by: null }, null],
    ['a frame on its way to another site', { main: false, through: [`${B}/to`] }, null],
  ])('%s', (_, how, site) => {
    expect(asks('zoommtg:x', how)?.site ?? null).toBe(site);
  });

  it.each<[string, { origin: string } | null, string | null]>([
    ['the page itself, or a frame of its own', { origin: A }, 'a.example'],
    ['another site’s frame', { origin: B }, null],
    ['a limited frame', { origin: 'null' }, null],
    ['a frame that’s gone', null, null],
  ])('one that wants a new tab: %s', (_, by, site) => {
    links.newTab(page as never, 'zoommtg:x', by as never);
    expect(links.promptFor(T)?.site ?? null).toBe(site);
    // Electron's own request for it comes after, with no navigation in this tab: not a second one.
    links.requested(page as never, 'zoommtg:x');
    expect(deps.nameOf).toHaveBeenCalledTimes(site ? 1 : 0);
  });

  it('one that wants a new tab: whether anyone could be asked, by the ask’s own rules', () => {
    const may = (url = 'zoommtg:x') => links.mayAsk(page as never, url);
    expect(may()).toBe(true);
    expect(may('ssh://example.com')).toBe(false);
    agent = true;
    expect(may()).toBe(false);
    agent = false;
    links.newTab(page as never, 'zoommtg:x', { origin: A } as never);
    expect(may('mailto:a')).toBe(false);
    now += 1000;
    links.respond(T, links.promptFor(T)!.id, false);
    expect(may('mailto:a')).toBe(false);
    links.pressed(T);
    expect(may('mailto:a')).toBe(true);
    // On plain http only with a click; never a page that isn't a website's.
    page.mainFrame.origin = 'http://a.example';
    expect(may('mailto:a')).toBe(true);
    now += 6000;
    expect(may('mailto:a')).toBe(false);
    page.mainFrame.origin = 'null';
    expect(may('mailto:a')).toBe(false);
    page.mainFrame.origin = A;
    expect(may('mailto:a')).toBe(true);
    pages.clear();
    expect(may('mailto:a')).toBe(false);
  });

  it('a request with no navigation in this tab is nobody’s: another tab’s doing, or long after one', () => {
    links.requested(page as never, 'zoommtg:x');
    expect(links.promptFor(T)).toBeNull();
    page.go('zoommtg:x');
    now += 3000;
    links.requested(page as never, 'zoommtg:x');
    expect(links.promptFor(T)).toBeNull();
  });

  it('a navigation is one request’s, and another address’s is never taken for it', () => {
    page.go('zoommtg:other');
    links.requested(page as never, 'zoommtg:x');
    expect(links.promptFor(T)).toBeNull();
    asks('zoommtg:x');
    yes();
    links.pressed(T);
    links.requested(page as never, 'zoommtg:x');
    expect(links.promptFor(T)).toBeNull();
  });

  it('a move within the page, or another frame’s way, doesn’t take its place; another document does', () => {
    page.go('zoommtg:x');
    page.emit('did-start-navigation', { isSameDocument: true, isMainFrame: true, frame: { frameTreeNodeId: 7 }, url: `${A}/#b`, initiator: { origin: A } });
    links.requested(page as never, 'zoommtg:x');
    expect(links.promptFor(T)).not.toBeNull();
    yes();
    links.pressed(T);
    page.go('zoommtg:y', { main: false, frame: 9 });
    page.go('zoommtg:z', { by: B, main: false, frame: 8 });
    links.requested(page as never, 'zoommtg:y');
    expect(links.promptFor(T)?.site).toBe('a.example');
    yes();
    links.pressed(T);
    page.go('zoommtg:x');
    page.emit('did-navigate');
    links.requested(page as never, 'zoommtg:x');
    expect(links.promptFor(T)).toBeNull();
  });

  it('a redirect that takes its time: counted from its last address', () => {
    const details = { isMainFrame: true, isSameDocument: false, frame: { frameTreeNodeId: 7 } };
    page.emit('did-start-navigation', { ...details, url: `${A}/slow`, initiator: { origin: A } });
    now += 30_000;
    page.emit('will-redirect', { ...details, url: 'zoommtg:x' });
    links.requested(page as never, 'zoommtg:x');
    expect(links.promptFor(T)?.site).toBe('a.example');
  });

  // 300 frames with megabyte addresses kept 297 MB (#765 r1, S1).
  it('what a page has on its way is kept for so many frames, the last ones, and no address too long to open', () => {
    const kept = () => [...(links as unknown as { going: WeakMap<object, Map<number, unknown>> }).going.get(page)!.values()];
    const long = 'a'.repeat(1_000_000);
    for (let i = 0; i < 300; i++) page.go(i % 2 ? `${A}/${long}` : `zoommtg:${i}${long}`, { main: false, frame: i, through: [`${A}/?${long}`] });
    expect(kept()).toHaveLength(64);
    expect(JSON.stringify(kept()).length).toBeLessThan(64 * 1000);
    // One that goes again is the newest.
    page.go('zoommtg:again', { main: false, frame: 236 });
    page.go(`${A}/`, { main: false, frame: 999 });
    links.requested(page as never, 'zoommtg:again');
    expect(links.promptFor(T)).not.toBeNull();
    yes();
    links.pressed(T);
    expect(asks('zoommtg:x', { main: false, frame: 2 })?.site).toBe('a.example');
  });

  it('two frames at once, each its own: the last to come to that address', () => {
    page.go('zoommtg:x', { by: B, main: false, frame: 8 });
    expect(asks('zoommtg:x', { main: false, frame: 9 })?.site).toBe('a.example');
  });

  it('on plain http it’s said, and only with a click', () => {
    page.mainFrame.origin = 'http://a.example';
    expect(asks('zoommtg:x', { by: 'http://a.example' })).toBeNull();
    links.pressed(T);
    expect(asks('zoommtg:x', { by: 'http://a.example' })?.site).toBe('http://a.example');
  });

  it('a page that isn’t a tab’s (Peek’s, a mini window’s, a popup’s) asks nobody', () => {
    pages.clear();
    asks('zoommtg:x');
    expect(links.promptFor(T)).toBeNull();
  });
});

describe('the card', () => {
  it('has the program’s name at once and its icon when it comes; never the address', async () => {
    deps.nameOf.mockReturnValue('Zoom‮\nWorkplace.app');
    let icon: (image: string) => void = () => undefined;
    deps.iconOf.mockReturnValue(new Promise((resolve) => (icon = resolve)));
    const card = asks('zoommtg:secret');
    expect(card).toEqual({ id: 1, program: 'Zoom Workplace', kind: 'zoommtg', site: 'a.example', icon: null, always: 'waiting' });
    deps.changed.mockClear();
    icon('data:image/png;base64,AA');
    await Promise.resolve();
    await Promise.resolve();
    expect(deps.changed).toHaveBeenCalled();
    expect(links.promptFor(T)!.icon).toBe('data:image/png;base64,AA');
    expect(deps.iconOf).toHaveBeenCalledOnce();
    expect(JSON.stringify(links.promptFor(T))).not.toContain('secret');
  });

  it('an icon that can’t be had changes nothing', async () => {
    deps.iconOf.mockRejectedValue(new Error('no icon'));
    asks('zoommtg:x');
    await Promise.resolve();
    expect(links.promptFor(T)).toMatchObject({ program: 'Zoom', icon: null });
  });

  it('says when nothing opens it, and then opens nothing', () => {
    expect(asks('nothing:x')).toEqual({ id: 1, program: null, kind: 'nothing', site: 'a.example', icon: null, always: null });
    yes();
    expect(deps.open).not.toHaveBeenCalled();
    expect(deps.iconOf).not.toHaveBeenCalled();
  });

  it('is for its own tab, while that’s on screen', () => {
    asks('zoommtg:x');
    expect(links.promptFor('other' as NodeId)).toBeNull();
    expect(links.promptFor(null)).toBeNull();
    links.onScreen(new Set());
    expect(links.promptFor(T)).toBeNull();
    links.onScreen(new Set([T]));
    expect(links.promptFor(T)).not.toBeNull();
  });
});

describe('a yes', () => {
  it.each([['another program took the kind since', 'Other'], ['it’s gone', ''], ['Chord itself has it now', 'Chord']])('is for the program on the card: %s, and that’s said', (_, name) => {
    asks('zoommtg:x');
    deps.nameOf.mockReturnValue(name);
    yes();
    expect(deps.open).not.toHaveBeenCalled();
    expect(deps.failed.mock.calls).toEqual([[T, 'Zoom']]);
    expect(links.promptFor(T)).toBeNull();
  });

  it('for an address Electron can’t read (it throws at once) is said as any that failed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    deps.open.mockImplementation(() => {
      throw new TypeError('Invalid URL');
    });
    asks('zoommtg:x');
    yes();
    await vi.waitFor(() => expect(deps.failed).toHaveBeenCalledWith(T, 'Zoom'));
    warn.mockRestore();
  });
});

// The web's links where Chord is the default browser, or its own kinds (A6). macOS may name it by its file.
it.each(['Chord', 'Chord.app', ' Chord '])('Chord itself (%j) is no other program', (name) => {
  deps.nameOf.mockReturnValue(name);
  expect(asks('web+tea:x')).toMatchObject({ program: null });
});

describe('the opening', () => {
  it('is the address made safe, on a yes, once', () => {
    asks('zoommtg:a b"c');
    yes();
    links.respond(T, 1, true);
    expect(deps.open.mock.calls).toEqual([[{ kind: 'zoommtg', address: 'zoommtg:a%20b%22c' }]]);
  });

  it('that fails is said, with the address in no log', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    deps.open.mockRejectedValue(new Error('couldn’t open zoommtg:secret'));
    asks('zoommtg:secret');
    yes();
    await vi.waitFor(() => expect(deps.failed).toHaveBeenCalledWith(T, 'Zoom'));
    expect(warn.mock.calls.flat().map(String).join(' ')).not.toContain('secret');
    warn.mockRestore();
  });
});

// On Linux the name takes a while (linux-program.ts).
describe('while its program is looked up', () => {
  let found: (name: string) => void;
  let lost: (error: Error) => void;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  beforeEach(() => void deps.nameOf.mockImplementation(() => new Promise((resolve, reject) => ([found, lost] = [resolve, reject]))));

  it('there’s no card, then there is, and one ask was taken for it', async () => {
    expect(asks('zoommtg:x')).toBeNull();
    found(' Zoom\n.app');
    await settle();
    expect(links.promptFor(T)).toMatchObject({ program: 'Zoom', site: 'a.example' });
    expect(deps.nameOf).toHaveBeenCalledOnce();
    // Once more for the yes, and none for what may not ask.
    yes();
    asks('zoommtg:y');
    expect(deps.nameOf).toHaveBeenCalledTimes(2);
  });

  it('another request doesn’t start one, nor take its place', async () => {
    asks('zoommtg:x');
    links.pressed(T);
    asks('zoommtg:y');
    expect(deps.nameOf).toHaveBeenCalledOnce();
    found('Zoom');
    await settle();
    yes();
    found('Zoom');
    await settle();
    expect(deps.open.mock.calls[0]![0].address).toBe('zoommtg:x');
  });

  it.each<[string, () => void]>([
    ['another document comes', () => page.emit('did-navigate')],
    ['its page goes', () => page.emit('destroyed')],
    ['the person goes elsewhere', () => links.left(T)],
  ])('%s: there’s no card after all', async (_, happens) => {
    asks('zoommtg:x');
    happens();
    found('Zoom');
    await settle();
    expect(links.promptFor(T)).toBeNull();
  });

  it('the person enters an address: that one’s card, whichever is found first', async () => {
    asks('zoommtg:x');
    const first = found;
    links.typed(T, 'mailto:a@example.com');
    found('Mail');
    await settle();
    first('Zoom');
    await settle();
    expect(links.promptFor(T)).toMatchObject({ program: 'Mail', site: null });
  });

  it('that can’t be done: whether there’s one isn’t known, so a page’s has no card; looked up again after a click', async () => {
    asks('zoommtg:x');
    lost(new Error('no xdg-mime'));
    await settle();
    expect(links.promptFor(T)).toBeNull();
    asks('zoommtg:x');
    expect(deps.nameOf).toHaveBeenCalledOnce();
    expect(deps.failed).not.toHaveBeenCalled();
    links.pressed(T);
    asks('zoommtg:y');
    found('Zoom');
    await settle();
    expect(links.promptFor(T)).toMatchObject({ program: 'Zoom' });
  });

  it('that can’t be done, for an address the person entered: that’s said, if it’s still theirs', async () => {
    links.typed(T, 'mailto:a@example.com');
    links.left(T);
    lost(new Error('no xdg-mime'));
    await settle();
    expect(deps.failed).not.toHaveBeenCalled();
    links.typed(T, 'mailto:a@example.com');
    lost(new Error('no xdg-mime'));
    await settle();
    expect(deps.failed.mock.calls).toEqual([[T, 'this “mailto” link']]);
  });

  it.each<[string, () => void, boolean]>([
    ['the person goes elsewhere', () => links.left(T), false],
    ['they close the tab', () => (alive.clear(), page.emit('destroyed')), false],
    ['its page goes on by itself', () => page.emit('did-navigate'), true],
  ])('after a yes, %s: opened %s', async (_, happens, opened) => {
    asks('zoommtg:x');
    found('Zoom');
    await settle();
    yes();
    happens();
    found('Zoom');
    await settle();
    expect(deps.open).toHaveBeenCalledTimes(opened ? 1 : 0);
  });

  it('after a yes, that can’t be done: not opened, and that’s said', async () => {
    asks('zoommtg:x');
    found('Zoom');
    await settle();
    yes();
    lost(new Error('too slow'));
    await settle();
    expect(deps.open).not.toHaveBeenCalled();
    expect(deps.failed.mock.calls).toEqual([[T, 'Zoom']]);
  });
});

describe('what ends it', () => {
  it.each<[string, () => void]>([
    ['another document', () => page.emit('did-navigate')],
    ['the error page of one that couldn’t load', () => page.emit('did-fail-provisional-load', {}, -105, '', '', true)],
    ['its page crashed', () => page.emit('render-process-gone')],
    ['its page gone', () => page.emit('destroyed')],
    ['its tab gone', () => (alive.clear(), page.emit('destroyed'))],
    ['the person going elsewhere', () => links.left(T)],
  ])('%s', (_, happens) => {
    asks('zoommtg:x');
    now += 1000;
    happens();
    expect(links.promptFor(T)).toBeNull();
    links.respond(T, 1, true);
    expect(deps.open).not.toHaveBeenCalled();
  });

  it.each<[string, () => void]>([
    ['a load that was called off', () => page.emit('did-fail-provisional-load', {}, -3, '', '', true)],
    ['a frame’s that failed', () => page.emit('did-fail-provisional-load', {}, -105, '', '', false)],
    ['a move within the page', () => page.emit('did-start-navigation', { isSameDocument: true, isMainFrame: true, url: `${A}/#b`, initiator: null })],
  ])('not %s', (_, happens) => {
    asks('zoommtg:x');
    happens();
    expect(links.promptFor(T)).not.toBeNull();
  });

  it('a tab that slept has what it had left, no more', () => {
    asks('zoommtg:x');
    yes();
    page.emit('destroyed');
    page = new Page();
    pages.set(page, T);
    links.attach(page as never, T);
    expect(asks('zoommtg:x')).toBeNull();
    links.pressed(T);
    expect(asks('zoommtg:x')).not.toBeNull();
  });
});

it('a tab its page opened shares its one ask, with a click or not; one no page opened has its own', () => {
  const open = (id: string, by?: NodeId | null) => {
    alive.add(id);
    const guest = new Page();
    pages.set(guest, id);
    links.attach(guest as never, id as NodeId, by);
    links.onScreen(new Set([T, id as NodeId]));
    guest.go('zoommtg:x');
    links.requested(guest as never, 'zoommtg:x');
    return links.promptFor(id as NodeId);
  };
  links.pressed(T);
  asks('zoommtg:x');
  expect(open('child', T)).toBeNull();
  expect(open('orphan', null)).toBeNull();
  expect(open('mine')).not.toBeNull();
});

it('a tab closed while it slept isn’t kept', () => {
  const known = () => [...(links as unknown as { known: Set<string> }).known];
  page.emit('destroyed');
  expect(known()).toEqual([T]);
  alive = new Set(['next']);
  links.attach(new Page() as never, 'next' as NodeId);
  expect(known()).toEqual(['next']);
});

it('an agent’s tab asks nobody, and the agent is told the kind, not the address', () => {
  agent = true;
  expect(asks('zoommtg:secret')).toBeNull();
  expect(deps.tellAgent.mock.calls).toEqual([[T, 'zoommtg']]);
  expect(links.typed(T, 'zoommtg:x')).toBe(false);
  expect(deps.nameOf).not.toHaveBeenCalled();
});

it('an address the person entered: asked about with no site, and never one that’s refused', () => {
  expect(links.typed(T, 'ZoomMTG:x')).toBe(true);
  expect(links.promptFor(T)).toEqual({ id: 1, program: 'Zoom', kind: 'zoommtg', site: null, icon: null, always: null });
  links.left(T);
  expect(links.typed(T, 'ssh://example.com')).toBe(false);
  expect(links.promptFor(T)).toBeNull();
});

it('a kind that’s never opened isn’t looked up, nor asked about', () => {
  expect(asks('ssh://example.com')).toBeNull();
  expect(deps.nameOf).not.toHaveBeenCalled();
});

describe('Peek (#904): its page asks over Peek, with the click that opened it', () => {
  const P = 'peek' as NodeId;
  let peek: Page;
  /** Peek's page, opened by the pinned tab's link (no popup: Browser passes the tab, `floatingBy`), in front of it. */
  const openPeek = () => {
    alive.add(P);
    peek = new Page();
    peek.mainFrame.origin = B;
    pages.set(peek, P);
    links.attach(peek as never, P, T);
    links.onScreen(new Set([P]));
  };
  const peekAsks = (url: string, how: Parameters<Page['go']>[1] = {}) => {
    peek.go(url, { by: B, ...how });
    links.requested(peek as never, url);
    return links.promptFor(P);
  };

  it('Peek’s page takes the click’s one ask: the tab under it has none left from it (Neon’s B1)', () => {
    links.pressed(T);
    openPeek();
    expect(peekAsks('zoommtg:x')?.site).toBe('b.example');
    links.onScreen(new Set([T]));
    expect(asks('zoommtg:x')).toBeNull();
  });

  it('the tab took it first: Peek’s page has none from that click, and one of its own after a click in it', () => {
    links.pressed(T);
    asks('zoommtg:x');
    now += 1000;
    links.respond(T, links.promptFor(T)!.id, false);
    openPeek();
    expect(peekAsks('zoommtg:y')).toBeNull();
    links.pressed(P);
    expect(peekAsks('zoommtg:y')).not.toBeNull();
  });

  it('the tab under Peek is off screen: its card isn’t shown, and can’t be answered, till Peek closes', () => {
    openPeek();
    links.pressed(T);
    page.go('zoommtg:x');
    links.requested(page as never, 'zoommtg:x');
    expect(links.promptFor(T)).toBeNull();
    now += 1000;
    links.respond(T, 1, true);
    expect(deps.open).not.toHaveBeenCalled();
    links.onScreen(new Set([T]));
    expect(links.promptFor(T)).not.toBeNull();
  });

  it('opened as a tab while its card is up: the same card, answered as the tab’s', () => {
    openPeek();
    const card = peekAsks('zoommtg:x')!;
    // As a tab it keeps its id (Open as tab carries the page to its node): the card is still there, and still its.
    expect(links.promptFor(P)?.id).toBe(card.id);
    now += 1000;
    links.respond(P, card.id, true);
    expect(deps.open).toHaveBeenCalledOnce();
  });

  it.each<[string, Parameters<Page['go']>[1]]>([
    ['another site’s frame', { by: A, main: false }],
    ['another site’s frame sends the page', { by: A }],
  ])('%s, in Peek: nobody’s asked', (_, how) => {
    links.pressed(T);
    openPeek();
    expect(peekAsks('zoommtg:x', how)).toBeNull();
  });
});
