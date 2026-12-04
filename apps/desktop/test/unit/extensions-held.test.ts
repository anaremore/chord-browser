/**
 * An update that asks for more than you agreed to waits for a yes (#591; S24's checklist, F): the real Extensions, over a stand-in for Electron's
 * extensions and a disk in memory. In any order with everything else that happens to one: extensions-queue.sim.test.ts.
 */
import type { InstalledExtension } from '@chord/core';
import { agreedTo, NONE, requiredAccess } from '@chord/core/extension-access';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Manifest = Record<string, unknown>;
const disk = vi.hoisted(() => ({ folders: new Map<string, Record<string, unknown>>(), norm: (path: string) => path.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '').replace(/\/manifest\.json$/, '') }));
vi.mock('node:fs', async (original) => ({
  ...(await original<object>()),
  existsSync: (path: string) => disk.folders.has(disk.norm(path)),
  readFileSync: (path: string) => {
    const manifest = disk.folders.get(disk.norm(path));
    if (!manifest) throw new Error(`ENOENT ${path}`);
    return JSON.stringify(manifest);
  },
}));
vi.mock('node:fs/promises', async (original) => ({ ...(await original<object>()), readdir: async () => [], rm: async (path: string) => void disk.folders.delete(disk.norm(path)) }));
vi.mock('../../src/main/extensions/unpack', () => ({ unpackInWorker: async (_worker: string, { dest, crx }: { dest: string; crx: Manifest }) => void disk.folders.set(disk.norm(dest), crx) }));
vi.mock('electron', () => ({ app: { isPackaged: true }, BaseWindow: class {}, BrowserWindow: class {}, Menu: {}, nativeImage: { createFromPath: () => ({ isEmpty: () => true }) }, WebContentsView: class {} }));
vi.mock('@chord/chrome-extensions', () => ({ ElectronChromeExtensions: class extends EventEmitter { getActionState = () => ({ actions: [] }); dispatchRuntimeInstalled = async () => true; } }));
vi.mock('../../src/main/ipc', () => ({ send: () => {} }));
vi.mock('../../src/main/extensions/popup', () => ({ ExtensionPopup: class {} }));
vi.mock('../../src/main/proxy', () => ({ proxies: { takenOrHeld: () => null } }));

const { Extensions } = await import('../../src/main/extensions/index');

const ID = 'a'.repeat(32);
const KEY = `default:${ID}`;
const A = { host_permissions: ['https://a.example/*'] };
const AB = { host_permissions: ['https://a.example/*', 'https://b.example/*'] };
const AC = { host_permissions: ['https://a.example/*', 'https://c.example/*'] };
const ALL = { host_permissions: ['<all_urls>'] };
/** What you've been told of and haven't agreed to, after one that asks for AB. */
const B = requiredAccess({ host_permissions: ['https://b.example/*'] });

/** As the migration leaves one that was there. */
const BEFORE = { ...agreedTo(NONE), before: true as const };

let said: { mockRestore(): void };
beforeEach(() => {
  vi.useFakeTimers({ now: 1_000 });
  disk.folders.clear();
  said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  said.mockRestore();
  vi.useRealTimers();
});

/** One extension, at 1.0 with `has`, as it was before #591, and the store with whatever it's given. */
function chord(has: Manifest = A, over: Partial<InstalledExtension> = {}) {
  const path = `/x/default/${ID}/1.0_0`;
  disk.folders.set(path, { ...has, manifest_version: 3, name: 'Note Clipper', version: '1.0' });
  const loaded = new Map<string, { id: string; path: string; name: string; version: string; manifest: Manifest }>();
  const electron = Object.assign(new EventEmitter(), {
    getExtension: (id: string) => loaded.get(id) ?? null,
    getAllExtensions: () => [...loaded.values()],
    loadExtension: async (folder: string) => {
      const manifest = disk.folders.get(disk.norm(folder));
      if (!manifest) throw new Error('not there');
      const ext = { id: ID, path: folder, name: 'Note Clipper', version: String(manifest['version']), manifest };
      loaded.set(ID, ext);
      electron.emit('extension-loaded', {}, ext);
      return ext;
    },
    removeExtension: (id: string) => {
      const was = loaded.get(id);
      if (loaded.delete(id)) electron.emit('extension-unloaded', {}, was);
    },
  });
  const session = { extensions: electron, serviceWorkers: { startWorkerForScope: async () => undefined }, isPersistent: () => true };
  const state = {
    extensions: { [KEY]: { id: ID, profileId: 'default', name: 'Note Clipper', version: '1.0', source: 'store', path, notifiedVersion: '1.0', access: BEFORE, pinned: true, installedAt: 1, updatedAt: 1, ...over } } as Record<string, InstalledExtension>,
    settings: {},
    windows: { w1: { activeChordId: 'home' }, w2: { activeChordId: 'work' }, p: { activeChordId: 'private' } },
    chords: { home: { profileId: 'default' }, work: { profileId: 'work' }, private: { profileId: 'private-p' } },
    nodes: {},
  };
  const window = (id: string, isPrivate = false) => ({ id, isPrivate, window: { isFocused: () => t.focused.includes(id) } });
  const windows = [window('p', true), window('w2'), window('w1')];
  const t = {
    state,
    downloads: 0,
    /** Downloads of it at once, and the most there were: two would unpack into one folder. */
    now: 0,
    most: 0,
    /** What the store's next answer waits for. */
    asked: null as Promise<void> | null,
    /** What a download waits for. */
    network: Promise.resolve() as Promise<void>,
    /** What the store has: its version, and what it asks for; null for nothing newer. */
    store: null as [string, Manifest] | null,
    offline: false,
    /** What was asked of the store, a request each. */
    requests: [] as string[],
    /** The store's answer when it has nothing newer. */
    none: 'noupdate',
    /** Where you are: only there is a toast seen. */
    focused: ['w1'],
    window,
    /** Not while presenting. */
    seen: true,
    last: windows[1],
    windows,
    toasts: [] as string[],
    shown: [] as string[],
    record: () => state.extensions[KEY]!,
    running: () => loaded.get(ID)?.version ?? null,
    folders: () => [...disk.folders.keys()].map((f) => f.split('/').at(-1)),
    extensions: undefined as unknown as InstanceType<typeof Extensions>,
    check: () => t.extensions.checkForUpdates(),
    launch() {
      t.extensions = new Extensions({
        state: () => state,
        dispatch: (command: { t: string; extension: InstalledExtension }) => {
          if (command.t === 'extension.record') state.extensions = { ...state.extensions, [KEY]: command.extension };
          if (command.t === 'extension.forget') state.extensions = {};
        },
        profileSession: () => session,
        root: '/x',
        webStore: {
          check: async (asked: { id: string; version: string }[]) => {
            t.requests.push(asked.map((a) => `${a.id[0]} ${a.version}`).join(', '));
            if (t.offline) throw new Error('no network');
            const waits = t.asked;
            t.asked = null;
            await waits;
            // As the store does: one answer for an extension, for the version it was asked with.
            const ids = [...new Set(asked.map((a) => a.id))];
            return ids.map((id) => (t.store && asked.find((a) => a.id === id)!.version !== t.store[0] ? { id, status: 'ok', version: t.store[0], codebase: 'x', sha256: null } : { id, status: t.none }));
          },
          download: async () => {
            t.downloads++;
            t.most = Math.max(t.most, ++t.now);
            const [version, asks] = t.store!;
            await t.network;
            t.now--;
            return { ...asks, manifest_version: 3, name: 'Note Clipper', version };
          },
        },
        windows: () => windows,
        windowById: (id: string) => windows.find((w) => w.id === id),
        lastWindow: () => t.last,
        liveTabs: () => [],
        toast: (windowId: string, message: string, action?: { label: string }) => {
          if (t.seen) t.toasts.push(`${windowId}: ${message}${action ? ` [${action.label}]` : ''}`);
          return t.seen;
        },
        cardsChanged: () => undefined,
        showCard: (windowId: string) => void t.shown.push(windowId),
        saved: async () => true,
        language: () => 'en-US',
        changed: () => undefined,
      } as never);
      // The toolbar isn’t here.
      Object.assign(t.extensions, { sync: () => undefined });
      return t.extensions.start();
    },
    /** The card in the window *Review* opens it in. */
    review(from?: string) {
      t.extensions.held.review('default', ID, from);
      return t.card(t.shown.at(-1)!);
    },
    card: (windowId = 'w1') => t.extensions.held.cardFor(windowId),
    lines: (windowId = 'w1') => t.card(windowId)?.lines.map((l) => l.text) ?? null,
    answer: (update: boolean, id = t.card()!.id) => t.extensions.held.answer('w1', id, update),
  };
  return t;
}

/** Launched, with an update held that asks for b.example too. */
async function holding(asks: Manifest = AB) {
  const t = chord();
  await t.launch();
  t.store = ['2.0', asks];
  expect(await t.check()).toBe(0);
  expect([t.running(), t.record().access!.held!.version]).toEqual(['1.0', '2.0']);
  return t;
}

describe('an update that asks for more', () => {
  it('isn’t installed: the old version runs on, the new one’s files are gone, and you’re told, in a window of its profile (F1)', async () => {
    const t = await holding();
    expect(t.record()).toMatchObject({ version: '1.0', access: { agreed: requiredAccess(A), held: { version: '2.0', asks: requiredAccess(AB), since: 1_000 } } });
    expect(t.folders()).toEqual(['1.0_0']);
    expect(t.toasts).toEqual(['w1: Note Clipper’s update asks for more [Review]']);
    expect(t.extensions.infos()[0]).toMatchObject({ version: '1.0', loaded: true, held: { since: 1_000, already: false } });
    // Never a card by itself.
    expect([t.card('w1'), t.card('w2'), t.card('p')]).toEqual([null, null, null]);
  });

  it('isn’t downloaded again at each check, nor told again; after a relaunch either (F5)', async () => {
    const t = await holding();
    await t.check();
    await t.launch();
    await t.check();
    expect([t.downloads, t.toasts.length]).toEqual([1, 1]);
  });

  it.each<[string, Manifest, string | null]>([
    ['with the same list: held without a word', AB, null],
    ['with the same in other words', { host_permissions: ['https://b.example/x/*', 'https://A.example/*'] }, null],
    ['with another list: told once more', AC, 'w1: Note Clipper’s update asks for more [Review]'],
  ])('a newer one %s, since the first of them', async (_what, asks, toast) => {
    const t = await holding();
    vi.advanceTimersByTime(5_000);
    t.toasts.length = 0;
    t.store = ['3.0', asks];
    await t.check();
    expect(t.record().access!.held).toMatchObject({ version: '3.0', since: 1_000 });
    expect(t.toasts).toEqual(toast ? [toast] : []);
    expect([t.running(), ...t.folders()]).toEqual(['1.0', '1.0_0']);
  });

  it('a newer one that asks for nothing new goes in, and nothing waits any more', async () => {
    const t = await holding();
    t.store = ['3.0', A];
    expect(await t.check()).toBe(1);
    expect([t.running(), t.extensions.infos()[0]!.held, ...t.folders()]).toEqual(['3.0', null, '3.0_0']);
    expect(t.record().access).toEqual({ ...agreedTo(requiredAccess(A)), told: B });
  });

  it.each([
    ['noupdate', false],
    // As it answers when asked without a version, or by another store's server.
    ['ok', false],
    // It's unsure of the extension itself: that says nothing of the update.
    ['error-internal', true],
  ])('the store has nothing newer by now (%s): still waiting is %j (F16)', async (none, waits) => {
    const t = await holding();
    Object.assign(t, { store: null, none });
    await t.check();
    expect([t.running(), t.record().access!.agreed, Boolean(t.record().access!.held)]).toEqual(['1.0', requiredAccess(A), waits]);
  });

  it('what’s agreed to shrinks with what it asks for, so what it gave up is asked for again (F3)', async () => {
    const t = chord(AB);
    await t.launch();
    t.store = ['2.0', A];
    await t.check();
    expect([t.running(), t.record().access]).toEqual(['2.0', agreedTo(requiredAccess(A))]);
    t.store = ['3.0', AB];
    await t.check();
    expect([t.running(), t.record().access!.held!.version]).toEqual(['2.0', '3.0']);
  });

  it('you’re in another program, or in Settings: told once you’re in its window, not before (F15)', async () => {
    const t = chord();
    await t.launch();
    t.store = ['2.0', AB];
    for (const focused of [[], ['w2'], ['p']]) {
      t.focused = focused;
      await t.check();
      t.extensions.held.tell();
    }
    expect([t.toasts, t.record().access!.told]).toEqual([[], undefined]);
    // As a window gets the focus.
    t.focused = ['w1'];
    t.extensions.held.tell();
    t.extensions.held.tell();
    expect(t.toasts).toEqual(['w1: Note Clipper’s update asks for more [Review]']);
  });

  it.each<[string, (t: Awaited<ReturnType<typeof holding>>) => void]>([
    ['one that asks for less went in', (t) => void (t.store = ['3.0', A])],
    ['the store said once that there’s nothing newer', (t) => void (t.store = null)],
  ])('%s between: the same ask isn’t told again (N2)', async (_what, between) => {
    const t = await holding();
    between(t);
    await t.check();
    expect(t.record().access!.held).toBeUndefined();
    t.store = ['4.0', AB];
    await t.check();
    expect([t.record().access!.held!.version, t.toasts.length]).toEqual(['4.0', 1]);
  });

  it('told as another is being downloaded: that isn’t told again, as what counts is the record once it’s here (N5, F11)', async () => {
    const t = chord();
    await t.launch();
    t.focused = [];
    t.store = ['2.0', AB];
    await t.check();
    let arrives = () => undefined as void;
    t.network = new Promise((resolve) => (arrives = resolve));
    t.store = ['3.0', AB];
    const checked = t.check();
    await vi.waitFor(() => expect(t.now).toBe(1));
    // Meanwhile: told, its button unpinned, and kept.
    t.review();
    await t.answer(false);
    t.state.extensions[KEY] = { ...t.record(), pinned: false };
    t.focused = ['w1'];
    arrives();
    await checked;
    expect([t.record().pinned, t.record().access!.held!.version, t.toasts]).toEqual([false, '3.0', []]);
  });

  it('nobody could see the toast (presenting, or no window): told at the next check (F15)', async () => {
    const t = chord();
    await t.launch();
    t.store = ['2.0', AB];
    t.seen = false;
    await t.check();
    t.seen = true;
    t.last = undefined as never;
    t.windows.splice(1);
    await t.check();
    expect(t.toasts).toEqual([]);
    t.windows.push(t.window('w3'));
    t.focused = ['w3'];
    t.last = t.windows[1]!;
    await t.check();
    await t.check();
    // No window shows its profile: the one used last.
    expect(t.toasts).toEqual(['w3: Note Clipper’s update asks for more [Review]']);
    expect(t.downloads).toBe(1);
  });
});

describe('the same extension in two profiles, at two versions', () => {
  /** In Work too, where 2.0 waits; here it's in already. */
  async function two(work: string) {
    const t = await holding();
    const held = t.record();
    t.state.extensions = { [KEY]: { ...held, version: '2.0', access: agreedTo(requiredAccess(AB)) }, [`work:${ID}`]: { ...held, profileId: 'work', version: work } };
    t.requests.length = 0;
    return t;
  }
  it('each is asked about by itself, so one’s newest isn’t taken for the other’s: what waits goes on waiting', async () => {
    const t = await two('1.0');
    await t.check();
    expect(t.requests).toEqual(['a 2.0', 'a 1.0']);
    expect(t.state.extensions[`work:${ID}`]!.access!.held!.version).toBe('2.0');
  });
  it('others are asked about in the same request', async () => {
    const t = await two('1.0');
    const other = 'b'.repeat(32);
    t.state.extensions[`default:${other}`] = { ...t.state.extensions[KEY]!, id: other };
    await t.check();
    expect(t.requests).toEqual(['a 2.0, b 2.0', 'a 1.0']);
  });
  it('at the same version: asked once', async () => {
    const t = await two('2.0');
    await t.check();
    expect(t.requests).toEqual(['a 2.0']);
  });
});

describe('from before, and from another Chord (F17, F9)', () => {
  it('what it has the first time Chord starts with this is agreed to, and written down then', async () => {
    const t = chord(A);
    await t.launch();
    expect(t.record().access).toEqual(agreedTo(requiredAccess(A)));
  });
  it('its folder can’t be read then: not written down, and an update that asks for anything waits', async () => {
    const t = chord(A);
    const path = t.record().path;
    const manifest = disk.folders.get(path)!;
    disk.folders.delete(path);
    await t.launch();
    expect(t.record().access).toEqual(BEFORE);
    t.store = ['2.0', A];
    await t.check();
    expect(t.record().access).toMatchObject({ agreed: NONE, held: { version: '2.0' } });
    disk.folders.set(path, manifest);
  });
  it.each<[string, Partial<InstalledExtension>]>([
    ['a record that couldn’t be read', { access: agreedTo(NONE) }],
    ['no record, as a row an older Chord makes', { access: undefined }],
  ])('%s: nothing was agreed to. It runs on, and its next update waits, in words of its own, with what it has apart from what’s new (D6b)', async (_what, over) => {
    const t = chord(A, over);
    await t.launch();
    expect(t.running()).toBe('1.0');
    t.store = ['2.0', AB];
    await t.check();
    expect(t.toasts).toEqual(['w1: Note Clipper’s update needs your OK [Review]']);
    expect(t.extensions.infos()[0]!.held).toEqual({ since: 1_000, already: true });
    t.review();
    expect([t.running(), t.card()!.already.map((l) => l.text), t.lines()]).toEqual(['1.0', ['Read and change a.example'], ['Read and change b.example']]);
    await t.answer(true);
    expect([t.running(), t.record().access]).toEqual(['2.0', agreedTo(requiredAccess(AB))]);
  });
  it('an older Chord put the held one in: it isn’t held any more, and what it asked for is still to be agreed to', async () => {
    const t = await holding();
    t.state.extensions[KEY] = { ...t.record(), version: '2.0' };
    await t.launch();
    expect(t.record().access).toEqual({ ...agreedTo(requiredAccess(A)), told: B });
  });
  it('a folder loaded as it is, for development: nothing’s agreed to, or asked', async () => {
    const t = chord(A, { source: 'unpacked' });
    await t.launch();
    expect(t.record().access).toEqual(BEFORE);
  });
  it('one that’s added is agreed to with what it asks for', async () => {
    const t = chord();
    await t.launch();
    t.extensions.remove('default', ID);
    t.store = ['5.0', ALL];
    const added = t.extensions.install('default', ID);
    await vi.waitFor(() => expect(t.extensions.adding.cardFor('w1')).not.toBeNull());
    t.extensions.adding.respond('w1', t.extensions.adding.cardFor('w1')!.id, 'add');
    expect(await added).toMatchObject({ ok: true });
    expect(t.record().access).toEqual(agreedTo(requiredAccess(ALL)));
  });
});

describe('its card', () => {
  it('only from Review, with what’s new alone; with the keyboard, in the window you asked in, never a private one (F18)', async () => {
    const t = await holding();
    expect(t.review('w2')).toMatchObject({ name: 'Note Clipper', lines: [{ text: 'Read and change b.example' }] });
    t.review('p');
    t.review();
    t.last = t.windows[2];
    t.review();
    expect(t.shown).toEqual(['w2', 'w1', 'w1', 'w1']);
  });
  it('nothing waits: no card', async () => {
    const t = chord();
    await t.launch();
    t.extensions.held.review('default', ID);
    t.extensions.held.review('work', ID);
    expect([t.shown, t.card()]).toEqual([[], null]);
  });
  it('another list, as it’s up: another card, and an answer to the first does nothing (F12)', async () => {
    const t = await holding();
    const first = t.review()!;
    expect(t.card()).toEqual(first);
    t.store = ['3.0', ALL];
    await t.check();
    const second = t.card()!;
    expect(second.id).not.toBe(first.id);
    expect(second.lines.map((l) => l.text)).toEqual(['Read and change everything on every site']);
    await t.answer(true, first.id);
    expect([t.running(), t.card()!.id]).toEqual(['1.0', second.id]);
  });
  it('…though it hasn’t been drawn yet', async () => {
    const t = await holding();
    const { id } = t.review()!;
    t.store = ['3.0', ALL];
    await t.check();
    await t.answer(true, id);
    expect([t.running(), t.downloads]).toEqual(['1.0', 2]);
  });
  it('the same list in a newer version, as it’s up: the same card', async () => {
    const t = await holding();
    const { id } = t.review()!;
    t.store = ['3.0', AB];
    await t.check();
    expect(t.card()!.id).toBe(id);
  });
  it('goes with the extension, and with what waits', async () => {
    const t = await holding();
    t.review();
    t.extensions.remove('default', ID);
    expect(t.card()).toBeNull();
    const u = await holding();
    u.review();
    u.store = ['3.0', A];
    await u.check();
    expect(u.card()).toBeNull();
  });
});

describe('Keep the old version', () => {
  it('keeps it: no card, nothing said again, and Settings still offers it', async () => {
    const t = await holding();
    t.review();
    await t.answer(false);
    await t.check();
    expect([t.card(), t.running(), t.downloads, t.toasts.length, t.record().access!.held!.version]).toEqual([null, '1.0', 1, 1, '2.0']);
    expect(t.review()).not.toBeNull();
  });
  it('the card told you, though no toast did', async () => {
    const t = chord();
    await t.launch();
    t.store = ['2.0', AB];
    t.seen = false;
    await t.check();
    t.review();
    await t.answer(false);
    t.seen = true;
    await t.check();
    expect(t.toasts).toEqual([]);
  });
});

describe('Update', () => {
  it('gets it again, and puts it in', async () => {
    const t = await holding();
    t.review();
    await t.answer(true);
    expect([t.running(), t.downloads, t.card(), ...t.folders()]).toEqual(['2.0', 2, null, '2.0_0']);
    expect(t.record()).toMatchObject({ version: '2.0', access: { agreed: requiredAccess(AB) } });
    expect(t.record().access!.held).toBeUndefined();
    expect(t.toasts.at(-1)).toBe('w1: Updated Note Clipper');
  });
  it('the store has a newer one by then, with nothing the card didn’t show: that one goes in (F4)', async () => {
    const t = await holding();
    t.review();
    t.store = ['3.0', { host_permissions: ['https://b.example/*'] }];
    await t.answer(true);
    expect([t.running(), t.record().access]).toEqual(['3.0', agreedTo(requiredAccess({ host_permissions: ['https://b.example/*'] }))]);
  });
  it('…that asks for something else: nothing goes in, and there’s a card for that, with all that’s new in it (F13)', async () => {
    const t = await holding();
    const { id } = t.review()!;
    t.toasts.length = 0;
    t.store = ['3.0', { ...AB, permissions: ['cookies'] }];
    await t.answer(true);
    expect([t.running(), ...t.folders()]).toEqual(['1.0', '1.0_0']);
    expect(t.card()!.id).not.toBe(id);
    expect(t.lines()).toEqual(['Use your sign-ins', 'Read and change b.example']);
    expect(t.toasts).toEqual([]);
    await t.answer(true);
    expect(t.running()).toBe('3.0');
  });
  it.each<[string, (t: Awaited<ReturnType<typeof holding>>) => void, string, boolean]>([
    ['no network', (t) => void (t.offline = true), 'w1: Couldn’t update Note Clipper: no network', true],
    ['the store has taken it back', (t) => void (t.store = null), 'w1: Couldn’t update Note Clipper: The Chrome Web Store doesn’t have it.', false],
    ['the store fails at answering: it may still have it', (t) => void Object.assign(t, { store: null, none: 'error-internal' }), 'w1: Couldn’t update Note Clipper: The Chrome Web Store said “error-internal”.', true],
  ])('%s: the old one runs on, and it says so', async (_what, happens, toast, waits) => {
    const t = await holding();
    t.review();
    happens(t);
    await t.answer(true);
    expect([t.running(), t.toasts.at(-1), Boolean(t.record().access!.held)]).toEqual(['1.0', toast, waits]);
  });
  it('removed meanwhile: not put back, and nothing’s said of it', async () => {
    const t = await holding();
    t.review();
    t.toasts.length = 0;
    const answered = t.answer(true);
    t.extensions.remove('default', ID);
    await answered;
    expect([t.running(), t.record(), t.toasts]).toEqual([null, undefined, []]);
  });
  it.each<[string, boolean, boolean]>([
    ['removed, then back (Undo), as it comes', true, false],
    ['removed as the store can’t be reached', false, true],
  ])('%s: nothing’s said of it', async (_what, back, offline) => {
    const t = await holding();
    t.review();
    t.toasts.length = 0;
    const was = t.record();
    let arrives = () => undefined as void;
    t.network = new Promise((resolve) => (arrives = resolve));
    t.offline = offline;
    const answered = t.answer(true);
    if (!offline) await vi.waitFor(() => expect(t.now).toBe(1));
    t.extensions.remove('default', ID);
    // As another one by now: what comes is for the one before.
    if (back) t.state.extensions = { [KEY]: { ...was, path: `${was.path}x` } };
    arrives();
    await answered;
    expect(t.toasts).toEqual([]);
  });
  it('its window closes with the card open: nothing’s kept of it, and another window has its own', async () => {
    const t = await holding();
    t.review('w1');
    t.review('w2');
    t.extensions.forget('w1');
    expect([t.card('w1'), t.card('w2') !== null]).toEqual([null, true]);
  });
  it('asked for again as it’s on its way: one download, and no card', async () => {
    const t = await holding();
    t.review();
    const answered = t.answer(true);
    t.extensions.held.review('default', ID);
    expect(t.card()).toBeNull();
    await t.check();
    await answered;
    expect([t.running(), t.downloads]).toEqual(['2.0', 2]);
  });
  it('yes in two windows: it’s got once, and said once', async () => {
    const t = await holding();
    const [one, two] = [t.review('w1')!, t.review('w2')!];
    t.toasts.length = 0;
    await Promise.all([t.answer(true, one.id), t.extensions.held.answer('w2', two.id, true)]);
    expect([t.running(), t.downloads, t.toasts]).toEqual(['2.0', 2, ['w1: Updated Note Clipper']]);
  });
  it.each([
    ['is getting a newer one already', true],
    ['begins to, in the same moment', false],
  ])('a check %s: that’s waited for, never two downloads of it at once', async (_what, already) => {
    const t = await holding();
    t.review();
    t.toasts.length = 0;
    t.store = ['3.0', AB];
    let arrives = () => undefined as void;
    t.network = new Promise((resolve) => (arrives = resolve));
    const checked = t.check();
    if (already) await vi.waitFor(() => expect(t.now).toBe(1));
    const answered = t.answer(true);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.now).toBe(1);
    arrives();
    await Promise.all([checked, answered]);
    expect([t.running(), t.most, t.record().access!.held, t.toasts]).toEqual(['3.0', 1, undefined, ['w1: Updated Note Clipper']]);
  });

  it('a check is asking as you say yes, and that version is held by the time it’s told of it: not got once more', async () => {
    const t = await holding();
    t.review();
    let answers = () => undefined as void;
    t.asked = new Promise((resolve) => (answers = resolve));
    t.store = ['3.0', ALL];
    const checked = t.check();
    await t.answer(true);
    expect([t.record().access!.held!.version, t.downloads]).toEqual(['3.0', 2]);
    answers();
    await checked;
    expect(t.downloads).toBe(2);
  });

  it('another version goes in before it: the yes was for what you had then, and lets in nothing after (S1)', async () => {
    const t = await holding(ALL);
    t.review();
    t.store = ['6.0', {}];
    let arrives = () => undefined as void;
    t.network = new Promise((resolve) => (arrives = resolve));
    const checked = t.check();
    await vi.waitFor(() => expect(t.now).toBe(1));
    const answered = t.answer(true);
    t.store = ['8.0', A];
    arrives();
    await Promise.all([checked, answered]);
    expect([t.running(), t.record().access!.agreed]).toEqual(['6.0', NONE]);
    await t.check();
    expect([t.running(), t.record().access!.held!.version]).toEqual(['6.0', '8.0']);
  });

  it('…and the store can’t be reached by then: it’s in all the same, so it says that', async () => {
    const t = await holding(ALL);
    t.review();
    t.toasts.length = 0;
    t.store = ['6.0', {}];
    let arrives = () => undefined as void;
    t.network = new Promise((resolve) => (arrives = resolve));
    const checked = t.check();
    await vi.waitFor(() => expect(t.now).toBe(1));
    const answered = t.answer(true);
    t.offline = true;
    arrives();
    await Promise.all([checked, answered]);
    expect([t.running(), t.toasts]).toEqual(['6.0', ['w1: Updated Note Clipper']]);
  });

  it('a check begins to get another as the store is asked, and that fails: what the check leaves is what there is', async () => {
    const t = await holding(ALL);
    t.review();
    t.toasts.length = 0;
    let fails = () => undefined as void;
    t.asked = new Promise((_resolve, reject) => (fails = () => reject(new Error('no network'))));
    const answered = t.answer(true);
    await vi.advanceTimersByTimeAsync(0);
    t.store = ['6.0', {}];
    let arrives = () => undefined as void;
    t.network = new Promise((resolve) => (arrives = resolve));
    const checked = t.check();
    await vi.waitFor(() => expect(t.now).toBe(1));
    fails();
    await vi.advanceTimersByTimeAsync(0);
    arrives();
    await Promise.all([checked, answered]);
    expect([t.running(), t.toasts]).toEqual(['6.0', ['w1: Updated Note Clipper']]);
  });

  it('the download a check began never ends: given up on, and it says so (S1)', async () => {
    const t = await holding();
    t.review();
    t.toasts.length = 0;
    t.store = ['3.0', AB];
    t.network = new Promise(() => undefined);
    void t.check();
    await vi.waitFor(() => expect(t.now).toBe(1));
    const answered = t.answer(true);
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    await answered;
    expect(t.toasts).toEqual(['w1: Couldn’t update Note Clipper: It took too long, and was given up on.']);
    expect(t.review()).not.toBeNull();
  });

  it('it can’t be put in just now, with nothing wrong with it: says that, and it can be asked for again (N4)', async () => {
    const t = await holding();
    t.review();
    t.toasts.length = 0;
    // What Chord does when it can't find out which of its rules are on (#690).
    vi.spyOn(t.extensions as unknown as { putUpdateIn(): Promise<string> }, 'putUpdateIn').mockResolvedValueOnce('later');
    await t.answer(true);
    expect([t.running(), t.toasts]).toEqual(['1.0', ['w1: Couldn’t update Note Clipper now. Try again later.']]);
    t.review();
    await t.answer(true);
    expect(t.running()).toBe('2.0');
  });
});
