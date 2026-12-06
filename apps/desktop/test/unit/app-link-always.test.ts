/** A site's *Always* for a kind of link (#899; S22's always.md): when it's offered, when it's used, and where it's kept. */
import { EventEmitter } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import type { AppLinkAlways, AppLinksAlways, NodeId } from '@chord/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fits, inApplications, mayOffer } from '../../src/main/app-links/always';
import { AppLinks, type AppLinksDeps } from '../../src/main/app-links/broker';
import { linuxProgram } from '../../src/main/app-links/linux-program';

const A = 'https://a.example';
const B = 'https://b.example';
const T = 't' as NodeId;
const ZOOM_PATH = '/opt/zoom/Zoom.desktop';
const ROW: AppLinkAlways = { program: 'Zoom', path: ZOOM_PATH, at: 5 };

describe('where an app may be, on macOS (A7)', () => {
  it.each([
    ['/Applications/zoom.us.app', true],
    ['/System/Applications/Mail.app', true],
    ['/Users/a/Applications/Zoom.app', true],
    ['/ApplicationsEvil/zoom.us.app', false],
    ['/Applications', false],
    ['/Users/a/Downloads/zoom.us.app', false],
    ['/Users/ab/Applications/Zoom.app', false],
  ])('%s: %s', (path, ok) => {
    expect(inApplications(path, '/Users/a', 'darwin', '/')).toBe(ok);
  });

  it('anywhere elsewhere', () => {
    expect(inApplications('/tmp/x.desktop', '/home/a', 'linux', '/')).toBe(true);
    expect(inApplications('C:\\Users\\a\\AppData\\Local\\Zoom\\bin\\Zoom.exe', 'C:\\Users\\a', 'win32', '\\')).toBe(true);
  });
});

describe('when it’s offered, and when a row is for this app', () => {
  const own = { origin: A, secure: true, oneSite: true };
  const app = { program: 'Zoom', path: ZOOM_PATH };
  it.each([
    ['a page of one site, on https, its app known', own, app, true],
    ['plain http', { ...own, secure: false }, app, false],
    ['through another site', { ...own, oneSite: false }, app, false],
    ['an address the person entered', null, app, false],
    ['the app’s path not known', own, { ...app, path: null }, false],
  ])('%s', (_, asker, which, offered) => {
    expect(mayOffer(asker, which, '/home/a', 'linux', '/')).toBe(offered);
    expect(fits(ROW, asker, which, '/home/a', 'linux', '/')).toBe(offered);
  });

  it.each([
    ['another name', { program: 'Zoom Workplace', path: ZOOM_PATH }],
    ['another path', { program: 'Zoom', path: '/home/a/.local/share/applications/zoom.desktop' }],
  ])('not for %s (A5)', (_, which) => {
    expect(fits(ROW, own, which, '/home/a', 'linux', '/')).toBe(false);
  });

  it('on macOS, never outside an Applications folder, a row or not', () => {
    const mac = { program: 'Zoom', path: '/Users/a/Downloads/zoom.us.app' };
    expect(mayOffer(own, mac, '/Users/a', 'darwin', '/')).toBe(false);
    expect(fits({ ...ROW, path: mac.path }, own, mac, '/Users/a', 'darwin', '/')).toBe(false);
  });
});

/** A tab's page: its events, and its document's origin. */
class Page extends EventEmitter {
  mainFrame: { origin: string; parent: null } = { origin: A, parent: null };
  go(url: string, { by = A, through = [] as string[] }: { by?: string | null; through?: string[] } = {}) {
    const addresses = [...through, url];
    const details = { isMainFrame: true, isSameDocument: false, frame: { frameTreeNodeId: 7 } };
    this.emit('did-start-navigation', { ...details, url: addresses[0], initiator: by === null ? null : { origin: by } });
    for (const next of addresses.slice(1)) this.emit('will-redirect', { ...details, url: next });
  }
}

let now: number;
let page: Page;
let links: AppLinks;
let saved: AppLinksAlways;
let scope: string | null;
let acting: boolean;
let path: string | null;
let name: string | Error;
let agent: boolean;
const deps = {
  iconOf: vi.fn<AppLinksDeps['iconOf']>(),
  open: vi.fn<AppLinksDeps['open']>(),
  failed: vi.fn<AppLinksDeps['failed']>(),
  tellAgent: vi.fn<AppLinksDeps['tellAgent']>(),
  changed: vi.fn(),
  save: vi.fn<AppLinksDeps['save']>(),
  toast: vi.fn<AppLinksDeps['toast']>(),
  refusedActing: vi.fn<AppLinksDeps['refusedActing']>(),
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.resetAllMocks();
  deps.iconOf.mockResolvedValue(null);
  deps.open.mockResolvedValue();
  deps.save.mockImplementation((origin, kind, always) => {
    const kinds = { ...saved[origin] };
    if (always) kinds[kind] = always;
    else delete kinds[kind];
    saved = { ...saved, [origin]: kinds };
  });
  now = 1_000_000;
  saved = {};
  scope = null;
  acting = false;
  path = ZOOM_PATH;
  name = 'Zoom';
  agent = false;
  links = new AppLinks(
    {
      ...deps,
      own: 'Chord',
      home: '/home/a',
      platform: 'linux',
      nameOf: ({ kind }) => (kind !== 'zoommtg' ? '' : name instanceof Error ? Promise.reject(name) : name),
      pathOf: async () => path,
      nodeFor: () => T,
      agentTab: () => agent,
      exists: () => true,
      privateScope: () => scope,
      saved: () => saved,
      acting: () => acting,
      now: () => 42,
    },
    () => now,
  );
  page = new Page();
  links.attach(page as never, T);
  links.onScreen(new Set([T]));
});

const asks = async (url = 'zoommtg:x', how?: Parameters<Page['go']>[1]) => {
  page.go(url, how);
  links.requested(page as never, url);
  await settle();
  // The card's app is looked up as it's first drawn.
  links.promptFor(T);
  await settle();
  return links.promptFor(T);
};
const answer = async (always: boolean) => {
  now += 1000;
  links.respond(T, links.promptFor(T)!.id, true, always);
  await settle();
};
const click = () => links.pressed(T);

describe('the box', () => {
  it('waits for the app’s path, keeping its room, and then says what it does', async () => {
    let found: (path: string | null) => void = () => undefined;
    links = new AppLinks({ ...(links as unknown as { deps: AppLinksDeps }).deps, pathOf: () => new Promise((resolve) => (found = resolve)) }, () => now);
    links.attach(page as never, T);
    links.onScreen(new Set([T]));
    page.go('zoommtg:x');
    links.requested(page as never, 'zoommtg:x');
    expect(links.promptFor(T)?.always).toBe('waiting');
    found(ZOOM_PATH);
    await settle();
    expect(links.promptFor(T)?.always).toBe('Always open Zoom from a.example');
  });

  it('comes under the pointer: the card’s buttons are dead again for a moment (S3)', async () => {
    let found: (path: string | null) => void = () => undefined;
    links = new AppLinks({ ...(links as unknown as { deps: AppLinksDeps }).deps, pathOf: () => new Promise((resolve) => (found = resolve)) }, () => now);
    links.attach(page as never, T);
    links.onScreen(new Set([T]));
    page.go('zoommtg:x');
    links.requested(page as never, 'zoommtg:x');
    const card = links.promptFor(T)!;
    now += 1000;
    found(ZOOM_PATH);
    await settle();
    links.respond(T, card.id, true, true);
    expect(deps.open).not.toHaveBeenCalled();
    expect(links.promptFor(T)?.id).toBe(card.id);
  });

  it.each<[string, Parameters<Page['go']>[1]]>([
    ['through another site', { through: [`${B}/to`] }],
  ])('none %s', async (_, how) => {
    expect((await asks('zoommtg:x', how))?.always).toBeNull();
  });

  it('none on plain http', async () => {
    page.mainFrame.origin = 'http://a.example';
    click();
    expect((await asks('zoommtg:x', { by: 'http://a.example' }))?.always).toBeNull();
  });

  it('none for an address the person entered', async () => {
    links.typed(T, 'zoommtg:x');
    await settle();
    expect(links.promptFor(T)?.always).toBeNull();
  });

  it('none when the app’s path can’t be told', async () => {
    path = null;
    expect((await asks())?.always).toBeNull();
  });
});

describe('kept', () => {
  it('ticked: opened, then kept for that app, by its name and path', async () => {
    await asks();
    await answer(true);
    expect(deps.open).toHaveBeenCalledOnce();
    expect(deps.save).toHaveBeenCalledWith(A, 'zoommtg', { program: 'Zoom', path: ZOOM_PATH, at: 42 });
  });

  it('not ticked: opened, and nothing kept', async () => {
    await asks();
    await answer(false);
    expect(deps.open).toHaveBeenCalledOnce();
    expect(deps.save).not.toHaveBeenCalled();
  });

  it('another app by the same name since the box was shown: nothing opens, nothing’s kept (B1)', async () => {
    await asks();
    path = '/elsewhere/zoom.desktop';
    await answer(true);
    expect(deps.open).not.toHaveBeenCalled();
    expect(deps.save).not.toHaveBeenCalled();
    expect(deps.failed).toHaveBeenCalledWith(T, 'Zoom');
  });

  it('a private window’s: in memory, never saved, and gone with the window (B2, G2)', async () => {
    scope = 'private-1';
    await asks();
    await answer(true);
    expect(deps.save).not.toHaveBeenCalled();
    click();
    expect(await asks()).toBeNull();
    expect(deps.open).toHaveBeenCalledTimes(2);
    links.forgetScope('private-1');
    click();
    expect(await asks()).not.toBeNull();
  });

  it('a private window never uses what’s saved', async () => {
    saved = { [A]: { zoommtg: ROW } };
    scope = 'private-1';
    expect(await asks()).not.toBeNull();
    expect(deps.open).not.toHaveBeenCalled();
  });
});

describe('used', () => {
  beforeEach(() => {
    saved = { [A]: { zoommtg: ROW } };
  });

  it('no card: it opens, and says so, with Stop always', async () => {
    expect(await asks()).toBeNull();
    expect(deps.open).toHaveBeenCalledOnce();
    expect(deps.toast).toHaveBeenCalledWith(T, 'Opened Zoom', { label: 'Stop always', token: expect.any(String) });
  });

  it('takes the ask, as a card would: one opening for each click (E6)', async () => {
    await asks();
    await asks();
    expect(deps.open).toHaveBeenCalledOnce();
    click();
    await asks();
    expect(deps.open).toHaveBeenCalledTimes(2);
  });

  it.each<[string, () => void]>([
    ['another app took the kind of link (A5)', () => void (path = '/elsewhere/zoom.desktop')],
    ['an app of another name', () => void (name = 'Zoom Workplace')],
  ])('%s: the card, with its box', async (_, change) => {
    change();
    const card = await asks();
    expect(card).not.toBeNull();
    expect(deps.open).not.toHaveBeenCalled();
  });

  it('through another site: the card', async () => {
    expect(await asks('zoommtg:x', { through: [`${B}/to`] })).not.toBeNull();
    expect(deps.open).not.toHaveBeenCalled();
  });

  it('a tab behind waits, and opens once it’s on screen (A8)', async () => {
    links.onScreen(new Set());
    expect(await asks()).toBeNull();
    expect(deps.open).not.toHaveBeenCalled();
    links.onScreen(new Set([T]));
    await settle();
    expect(deps.open).toHaveBeenCalledOnce();
    expect(deps.toast).toHaveBeenCalledOnce();
  });

  it.each<[string, () => void]>([
    ['the row taken back', () => void (saved = {})],
    ['another app took the kind of link', () => void (path = '/elsewhere/zoom.desktop')],
  ])('checked again as it opens (B1): %s while it waited, and it’s a card', async (_, change) => {
    links.onScreen(new Set());
    await asks();
    change();
    links.onScreen(new Set([T]));
    await settle();
    expect(deps.open).not.toHaveBeenCalled();
    expect(links.promptFor(T)).not.toBeNull();
  });

  it('the assistant acting there as it’s due: nothing, said in the chat, and no card (S1, F2)', async () => {
    links.onScreen(new Set());
    await asks();
    acting = true;
    links.onScreen(new Set([T]));
    await settle();
    expect(deps.open).not.toHaveBeenCalled();
    expect(deps.refusedActing).toHaveBeenCalledWith(T, 'zoommtg:x');
    expect(links.promptFor(T)).toBeNull();
  });

  it('which app it is can’t be told as it’s due: nothing, no card and nothing opened (B1)', async () => {
    links.onScreen(new Set());
    await asks();
    name = new Error('xdg-mime');
    links.onScreen(new Set([T]));
    await settle();
    expect(deps.open).not.toHaveBeenCalled();
    expect(links.promptFor(T)).toBeNull();
  });

  it('another app took the kind of link while it waited: the card names that one (B1)', async () => {
    links.onScreen(new Set());
    await asks();
    name = 'Other Meetings';
    links.onScreen(new Set([T]));
    await settle();
    expect(deps.open).not.toHaveBeenCalled();
    expect(links.promptFor(T)?.program).toBe('Other Meetings');
  });

  it('no app for it any more as it’s due: the card says none does (B1)', async () => {
    links.onScreen(new Set());
    await asks();
    name = '';
    links.onScreen(new Set([T]));
    await settle();
    expect(links.promptFor(T)?.program).toBeNull();
    // Said once in a document, even unanswered (Neon's N1): its tab behind for longer than a card waits, and the same again
    // through *Always*'s way to a card, the app there as it's asked and gone as it's due. No second card.
    links.onScreen(new Set());
    now += 6 * 60_000;
    expect(links.promptFor(T)).toBeNull();
    name = 'Zoom';
    click();
    await asks();
    name = '';
    links.onScreen(new Set([T]));
    await settle();
    expect(links.promptFor(T)).toBeNull();
    expect(deps.open).not.toHaveBeenCalled();
  });

  it('off screen again as it was looked up: never opened unseen, and due again once it’s back (S1)', async () => {
    let found: (path: string | null) => void = () => undefined;
    links.onScreen(new Set());
    await asks();
    const deps2 = (links as unknown as { deps: AppLinksDeps }).deps;
    deps2.pathOf = () => new Promise((resolve) => (found = resolve));
    links.onScreen(new Set([T]));
    links.onScreen(new Set());
    found(ZOOM_PATH);
    await settle();
    expect(deps.open).not.toHaveBeenCalled();
    deps2.pathOf = async () => ZOOM_PATH;
    links.onScreen(new Set([T]));
    await settle();
    expect(deps.open).toHaveBeenCalledOnce();
  });

  it('an agent’s tab: never, on its request or while it waited (F1)', async () => {
    agent = true;
    expect(await asks()).toBeNull();
    expect(deps.open).not.toHaveBeenCalled();
    agent = false;
    click();
    links.onScreen(new Set());
    await asks();
    agent = true;
    links.onScreen(new Set([T]));
    await settle();
    expect(deps.open).not.toHaveBeenCalled();
  });

  it('the page gone while it waited: nothing', async () => {
    links.onScreen(new Set());
    await asks();
    page.emit('did-navigate');
    links.onScreen(new Set([T]));
    await settle();
    expect(deps.open).not.toHaveBeenCalled();
  });
});

describe('two cards at once (S4)', () => {
  it('each keeps its own app’s icon and path', async () => {
    const U = 'u' as NodeId;
    const other = new Page();
    links.attach(other as never, U);
    const d = (links as unknown as { deps: AppLinksDeps }).deps;
    d.nodeFor = (contents) => ((contents as unknown) === other ? U : T);
    // Two kinds of link, each with its own app, icon and path.
    const apps: Record<string, { name: string; icon: string; path: string }> = {
      zoommtg: { name: 'Zoom', icon: 'data:image/png;base64,Wg==', path: ZOOM_PATH },
      msteams: { name: 'Teams', icon: 'data:image/png;base64,VA==', path: '/opt/teams/teams.desktop' },
    };
    d.nameOf = async ({ kind }) => apps[kind]?.name ?? '';
    d.pathOf = async ({ kind }) => apps[kind]?.path ?? null;
    deps.iconOf.mockImplementation(async ({ kind }) => apps[kind]?.icon ?? null);
    links.onScreen(new Set([T, U]));
    await asks();
    other.go('msteams:y');
    links.requested(other as never, 'msteams:y');
    await settle();
    links.promptFor(U);
    await settle();
    const cardApps = (links as unknown as { cardApps: Map<number, { path: string | null }> }).cardApps;
    const t = links.promptFor(T)!;
    const u = links.promptFor(U)!;
    expect(t).toMatchObject({ program: 'Zoom', icon: apps['zoommtg']!.icon, always: 'Always open Zoom from a.example' });
    expect(u).toMatchObject({ program: 'Teams', icon: apps['msteams']!.icon, always: 'Always open Teams from a.example' });
    expect(cardApps.get(t.id)?.path).toBe(ZOOM_PATH);
    expect(cardApps.get(u.id)?.path).toBe('/opt/teams/teams.desktop');
  });
});

describe('Stop always, and its Undo', () => {
  it('takes it back, and Undo puts it back', async () => {
    saved = { [A]: { zoommtg: ROW } };
    await asks();
    const stop = deps.toast.mock.calls[0]![2].token;
    links.toastAct(stop);
    expect(saved[A]?.['zoommtg']).toBeUndefined();
    expect(deps.toast).toHaveBeenLastCalledWith(T, 'a.example will ask before it opens Zoom', { label: 'Undo', token: expect.any(String) });
    links.toastAct(deps.toast.mock.calls[1]![2].token);
    expect(saved[A]?.['zoommtg']).toEqual(ROW);
    // Each once.
    links.toastAct(stop);
    expect(saved[A]?.['zoommtg']).toEqual(ROW);
  });

  it('a private window’s touches nothing saved (B2)', async () => {
    saved = { [A]: { zoommtg: ROW } };
    scope = 'private-1';
    await asks();
    await answer(true);
    click();
    await asks();
    const stop = deps.toast.mock.calls.at(-1)![2].token;
    deps.save.mockClear();
    links.toastAct(stop);
    links.toastAct(deps.toast.mock.calls.at(-1)![2].token);
    expect(deps.save).not.toHaveBeenCalled();
    expect(saved[A]?.['zoommtg']).toEqual(ROW);
  });

  it('Settings’ Remove, with its Undo', () => {
    saved = { [A]: { zoommtg: ROW } };
    const undo = links.forgetSaved(A, 'zoommtg')!;
    expect(undo.message).toBe('a.example will ask before it opens Zoom');
    expect(saved[A]?.['zoommtg']).toBeUndefined();
    links.toastAct(undo.token);
    expect(saved[A]?.['zoommtg']).toEqual(ROW);
    expect(links.forgetSaved(B, 'zoommtg')).toBeNull();
  });
});

// From linux-program.test.ts, which #927 removed: where a Linux program was found is what *Always* is kept for.
describe.skipIf(process.platform === 'win32')('a Linux program’s path (#899)', () => {
  it('is its desktop file’s, the person’s own first', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'chord-always-path-'));
    try {
      const put = (path: string, data: string) => {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), data);
      };
      put('bin/xdg-mime', '#!/bin/sh\necho Zoom.desktop\n');
      chmodSync(join(dir, 'bin/xdg-mime'), 0o755);
      const env = { PATH: `${join(dir, 'bin')}${delimiter}/usr/bin${delimiter}/bin`, XDG_DATA_HOME: join(dir, 'own'), XDG_DATA_DIRS: join(dir, 'a') };
      put('a/applications/Zoom.desktop', '[Desktop Entry]\nName=Zoom\n');
      expect(await linuxProgram('zoommtg', env)).toMatchObject({ name: 'Zoom', path: join(dir, 'a/applications/Zoom.desktop') });
      put('own/applications/Zoom.desktop', '[Desktop Entry]\nName=Zoom of mine\n');
      expect(await linuxProgram('zoommtg', env)).toMatchObject({ name: 'Zoom of mine', path: join(dir, 'own/applications/Zoom.desktop') });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
