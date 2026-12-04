/**
 * Adding an extension asks you first (#591; S24's checklist, H1 to H7): the cards (main/extensions/adding.ts), and the real Extensions with
 * them, over a stand-in for Electron's extensions and a disk in memory. In any order with the rest: extensions-queue.sim.test.ts.
 */
import type { InstalledExtension } from '@chord/core';
import { agreedTo, requiredAccess } from '@chord/core/extension-access';
import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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
/** Until when files are still being deleted. */
const deleting = vi.hoisted(() => ({ done: null as Promise<void> | null }));
vi.mock('node:fs/promises', async (original) => ({ ...(await original<object>()), readdir: async () => [], rm: async (path: string) => (await deleting.done, void disk.folders.delete(disk.norm(path))) }));
vi.mock('../../src/main/extensions/unpack', () => ({ unpackInWorker: async (_worker: string, { dest, crx }: { dest: string; crx: Manifest }) => void disk.folders.set(disk.norm(dest), crx) }));
vi.mock('electron', () => ({ app: { isPackaged: true }, BaseWindow: class {}, BrowserWindow: class {}, Menu: {}, nativeImage: { createFromPath: () => ({ isEmpty: () => true }) }, WebContentsView: class {} }));
vi.mock('@chord/chrome-extensions', () => ({ ElectronChromeExtensions: class extends EventEmitter { getActionState = () => ({ actions: [] }); dispatchRuntimeInstalled = async () => true; } }));
vi.mock('../../src/main/ipc', () => ({ send: () => {} }));
vi.mock('../../src/main/extensions/popup', () => ({ ExtensionPopup: class {} }));
vi.mock('../../src/main/proxy', () => ({ proxies: { takenOrHeld: () => null } }));

const { Extensions } = await import('../../src/main/extensions/index');

const [ID, OTHER] = ['a'.repeat(32), 'b'.repeat(32)] as [string, string];
const ALL = { host_permissions: ['<all_urls>'] };
const NOTES = { host_permissions: ['https://notes.example/*'] };
beforeEach(() => {
  disk.folders.clear();
  deleting.done = null;
});
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

function chord(asks: Manifest = NOTES) {
  const loads: string[] = [];
  const loaded = new Map<string, object>();
  const electron = Object.assign(new EventEmitter(), {
    getExtension: (id: string) => loaded.get(id) ?? null,
    getAllExtensions: () => [...loaded.values()],
    loadExtension: async (folder: string) => {
      const id = disk.norm(folder).split('/').at(-2)!;
      const manifest = disk.folders.get(disk.norm(folder))!;
      loads.push(`${id[0]} ${manifest['version'] as string}${loaded.has(id) ? ' over another' : ''}`);
      if (manifest['broken']) throw new Error('It can’t be read.');
      const ext = { id, path: folder, name: 'Page Helper', version: String(manifest['version']), manifest };
      loaded.set(id, ext);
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
    extensions: {} as Record<string, InstalledExtension>,
    settings: {},
    windows: { home: { activeChordId: 'personal' }, work: { activeChordId: 'work' } } as Record<string, object>,
    chords: { personal: { name: 'Personal', profileId: 'default' }, family: { name: 'Family', profileId: 'default' }, work: { name: 'Work', profileId: 'p-work' } },
    nodes: {},
  };
  const windows = ['private', 'home', 'work'].map((id) => ({ id, isPrivate: id === 'private', window: { isFocused: () => true } }));
  const t = {
    state,
    loads,
    asks,
    version: '1.0',
    windows,
    last: windows[1] as (typeof windows)[number] | undefined,
    toasts: [] as string[],
    shown: [] as [string, boolean][],
    opened: [] as string[],
    /** What the windows showed each time they were told to look: home's card and work's. */
    drawn: [] as (string | null)[][],
    running: () => [...loaded.keys()].map((id) => id[0]),
    folders: () => [...disk.folders.keys()].map((f) => f.split('/').slice(-3).join('/').replace(/([a-p])\1{31}/, '$1')),
    card: (windowId = 'home') => t.extensions.adding.cardFor(windowId),
    extensions: undefined as unknown as InstanceType<typeof Extensions>,
    /** It's asked for, and its card is up. */
    async adds(profileId = 'default', from?: string, id = ID) {
      const added = t.extensions.install(profileId, id, from);
      await settled();
      return added;
    },
  };
  t.extensions = new Extensions({
    state: () => state,
    dispatch: (command: { t: string; url?: string; profileId: string; id: string; extension: InstalledExtension }) => {
      if (command.t === 'extension.record') state.extensions = { ...state.extensions, [`${command.extension.profileId}:${command.extension.id}`]: command.extension };
      if (command.t === 'extension.forget') state.extensions = Object.fromEntries(Object.entries(state.extensions).filter(([key]) => key !== `${command.profileId}:${command.id}`));
      if (command.t === 'tab.open') t.opened.push(command.url!);
    },
    profileSession: () => session,
    root: '/x',
    webStore: {
      check: async (ids: { id: string }[]) => ids.map(({ id }) => ({ id, status: 'ok', version: t.version, codebase: 'x', sha256: null })),
      download: async () => ({ manifest_version: 3, name: 'Page Helper', version: t.version, ...t.asks }),
    },
    windows: () => windows,
    windowById: (id: string) => windows.find((w) => w.id === id),
    lastWindow: () => t.last,
    liveTabs: () => [],
    toast: (windowId: string, message: string) => (t.toasts.push(`${windowId}: ${message}`), true),
    cardsChanged: () => void t.drawn.push(['home', 'work'].map((w) => t.card(w)?.name ?? null)),
    showCard: (windowId: string, keyboard: boolean) => void t.shown.push([windowId, keyboard]),
    language: () => 'en-US',
    saved: async () => true,
    changed: () => undefined,
  } as never);
  Object.assign(t.extensions, { sync: () => undefined });
  return t;
}

/** Its promise, so a test can wait for the card and not for the Add. */
const begin = async (t: ReturnType<typeof chord>, ...args: Parameters<ReturnType<typeof chord>['adds']>) => {
  const [profileId = 'default', from, id = ID] = args;
  const added = t.extensions.install(profileId, id, from);
  await settled();
  return { added };
};

describe('adding an extension', () => {
  it('nothing of it is loaded before your yes, and then it’s in, agreed to with what the card showed (H1)', async () => {
    const t = chord();
    const { added } = await begin(t, 'default', 'home');
    expect(t.card()).toMatchObject({ name: 'Page Helper', chord: null, lot: false, lines: [{ text: 'Read and change notes.example' }] });
    expect([t.loads, t.state.extensions, t.folders()]).toEqual([[], {}, ['default/a/1.0_0']]);
    // The window draws it, and the keyboard stays where it is.
    expect([t.drawn, t.shown]).toEqual([[['Page Helper', null]], [['home', false]]]);
    t.extensions.adding.respond('home', t.card()!.id, 'add');
    expect(await added).toEqual({ ok: true, name: 'Page Helper' });
    expect([t.loads, t.card(), t.drawn.at(-1), t.toasts]).toEqual([['a 1.0'], null, [null, null], ['home: Added Page Helper']]);
    expect(t.state.extensions[`default:${ID}`]!.access).toEqual(agreedTo(requiredAccess(NOTES)));
  });

  it('Cancel: its files go, nothing is said, and it can be asked for again', async () => {
    const t = chord();
    const { added } = await begin(t, 'default', 'home');
    const { id } = t.card()!;
    t.extensions.adding.respond('home', id, 'cancel');
    expect(await added).toEqual({ ok: false, error: '', canceled: true });
    expect([t.loads, t.state.extensions, t.folders(), t.toasts, t.card()]).toEqual([[], {}, [], [], null]);
    await begin(t, 'default', 'home');
    expect(t.card()!.id).not.toBe(id);
  });

  it('Cancel, and Add again at once, with the first one’s files still going: asked again, once for both (Fable’s S1)', async () => {
    const t = chord();
    const { added } = await begin(t, 'default', 'home');
    let gone = () => undefined as void;
    deleting.done = new Promise((resolve) => (gone = resolve));
    t.extensions.adding.respond('home', t.card()!.id, 'cancel');
    await settled();
    const again = await begin(t, 'default', 'home');
    const thrice = await begin(t, 'default', 'home');
    expect(t.card()).toBeNull();
    gone();
    expect(await added).toEqual({ ok: false, error: '', canceled: true });
    await settled();
    t.extensions.adding.respond('home', t.card()!.id, 'add');
    expect([await again.added, await thrice.added, t.loads]).toEqual([{ ok: true, name: 'Page Helper' }, { ok: true, name: 'Page Helper' }, ['a 1.0']]);
  });

  it('your yes waits its turn: nothing’s loaded while something else is under way with it (Fable’s S2)', async () => {
    const t = chord();
    const { added } = await begin(t);
    let over = () => undefined as void;
    void (t.extensions as unknown as { turns: { run(key: string, turn: () => Promise<void>): Promise<void> } }).turns.run(`default:${ID}`, () => new Promise((resolve) => (over = resolve)));
    t.extensions.adding.respond('home', t.card()!.id, 'add');
    await settled();
    expect(t.loads).toEqual([]);
    over();
    expect(await added).toMatchObject({ ok: true });
    expect(t.loads).toEqual(['a 1.0']);
  });

  it('its files are changed under its card: not added, and they go (Fable’s N2)', async () => {
    const t = chord();
    const { added } = await begin(t, 'default', 'home');
    const [path] = [...disk.folders.keys()] as [string];
    disk.folders.set(path, { ...disk.folders.get(path), ...ALL });
    t.extensions.adding.respond('home', t.card()!.id, 'add');
    expect(await added).toEqual({ ok: false, error: 'Its files were changed while you were asked.' });
    expect([t.loads, t.state.extensions, t.folders()]).toEqual([[], {}, []]);
  });

  it.each<[string, Manifest, boolean, string[]]>([
    ['a lot: Cancel is the highlighted one', { ...ALL, permissions: ['cookies'] }, true, ['Read and change everything on every site', 'Use your sign-ins']],
    ['a little', NOTES, false, ['Read and change notes.example']],
    ['nothing to speak of', { permissions: ['storage', 'alarms'] }, false, []],
  ])('it asks for %s', async (_what, asks, lot, lines) => {
    const t = chord(asks);
    await begin(t);
    expect([t.card()!.lot, t.card()!.lines.map((l) => l.text)]).toEqual([lot, lines]);
  });

  it('the store has another version as you say yes: what was shown is what’s added (H2)', async () => {
    const t = chord();
    const { added } = await begin(t);
    Object.assign(t, { version: '2.0', asks: ALL });
    t.extensions.adding.respond('home', t.card()!.id, 'add');
    await added;
    expect(t.state.extensions[`default:${ID}`]).toMatchObject({ version: '1.0', access: agreedTo(requiredAccess(NOTES)) });
  });

  it.each<[string, string | undefined, string, string, string | null]>([
    ['in the window you asked in', 'home', 'p-work', 'home', 'Work'],
    ['from Settings: in one that shows its chord', undefined, 'p-work', 'work', 'Work'],
    ['never in a private one', 'private', 'default', 'home', null],
  ])('its card is %s, and names the chord if it alone has those sign-ins (G2)', async (_what, from, profileId, where, name) => {
    const t = chord();
    await begin(t, profileId, from);
    expect([t.card(where)?.chord, t.windows.filter((w) => t.card(w.id)).map((w) => w.id)]).toEqual([name, [where]]);
  });

  it('with no window to ask in: not added, and it says so', async () => {
    const t = chord();
    t.windows.length = 0;
    t.last = undefined;
    const { added } = await begin(t);
    expect(await added).toEqual({ ok: false, error: 'Open a Chord window first, so Chord can ask you about it.' });
    expect(t.folders()).toEqual([]);
  });

  it('its window closes: a no, for each it had, and for no other’s (H4)', async () => {
    const t = chord();
    const one = await begin(t, 'default', 'home');
    const two = await begin(t, 'default', 'home', OTHER);
    const work = await begin(t, 'p-work', 'work');
    t.extensions.forget('home');
    expect([await one.added, await two.added]).toEqual([{ ok: false, error: '', canceled: true }, { ok: false, error: '', canceled: true }]);
    expect([t.folders(), t.card('work') !== null]).toEqual([['p-work/a/1.0_0'], true]);
    t.extensions.adding.respond('work', t.card('work')!.id, 'add');
    expect(await work.added).toMatchObject({ ok: true });
  });

  it('its chord is deleted, or has another’s sign-ins by now: the card goes, and nothing’s added (N3)', async () => {
    const t = chord();
    const work = await begin(t, 'p-work', 'work');
    const home = await begin(t, 'default', 'home');
    const rest = { ...t.state.chords } as Record<string, object>;
    delete rest['family'];
    Object.assign(t.state, { chords: rest });
    t.extensions.adding.chordsChanged();
    expect([t.card('work') !== null, t.card() !== null]).toEqual([true, true]);
    t.drawn.length = 0;
    Object.assign(t.state, { chords: { ...rest, work: { name: 'Work', profileId: 'default' } } });
    t.extensions.adding.chordsChanged();
    expect(await work.added).toEqual({ ok: false, error: '', canceled: true });
    expect([t.drawn, t.folders(), t.toasts]).toEqual([[['Page Helper', null]], ['default/a/1.0_0'], []]);
    t.extensions.adding.respond('home', t.card()!.id, 'add');
    expect(await home.added).toMatchObject({ ok: true });
    // Gone as it was downloaded: no card for it.
    expect(await (await begin(t, 'p-work', 'home', OTHER)).added).toMatchObject({ canceled: true });
  });

  it('an icon that isn’t a file’s name is none (N2)', async () => {
    const t = chord({ ...NOTES, icons: { 16: 3, 32: null, 48: ['x'] } });
    await begin(t);
    expect(t.card()!.icon).toBeNull();
  });

  it('two in one window: one card after the other, and an answer is only to the one that’s shown', async () => {
    const t = chord();
    const one = await begin(t, 'default', 'home');
    const two = await begin(t, 'default', 'home', OTHER);
    const first = t.card()!.id;
    t.extensions.adding.respond('home', first + 1, 'add');
    t.extensions.adding.respond('work', first, 'add');
    expect(t.card()!.id).toBe(first);
    t.extensions.adding.respond('home', first, 'cancel');
    expect(t.card()!.id).toBe(first + 1);
    t.extensions.adding.respond('home', first + 1, 'add');
    expect([await one.added, await two.added]).toMatchObject([{ canceled: true }, { ok: true }]);
    expect(t.running()).toEqual(['b']);
  });

  it('asked for again as its card is up: the same one, and one answer for both (H5)', async () => {
    const t = chord();
    const one = await begin(t, 'default', 'home');
    t.shown.length = 0;
    const again = await begin(t, 'default', 'work');
    // The window it's in comes to the front, or your second click would do nothing you can see.
    expect(t.shown).toEqual([['home', false]]);
    t.extensions.adding.respond('home', t.card()!.id, 'add');
    expect(await again.added).toEqual(await one.added);
    expect([t.loads, t.card('work')]).toEqual([['a 1.0'], null]);
  });

  it('…and not another’s: each has its own window', async () => {
    const t = chord();
    await begin(t, 'default', 'home');
    await begin(t, 'default', 'work', OTHER);
    await begin(t, 'p-work', 'work');
    t.shown.length = 0;
    await begin(t, 'default', 'home', OTHER);
    await begin(t, 'p-work', 'home');
    await begin(t, 'default', 'work');
    expect(t.shown.map(([w]) => w)).toEqual(['work', 'work', 'home']);
  });

  it('it won’t load after your yes: its files go, it says so, and it can be added again', async () => {
    const t = chord({ ...NOTES, broken: true });
    const { added } = await begin(t, 'default', 'home');
    t.extensions.adding.respond('home', t.card()!.id, 'add');
    expect(await added).toEqual({ ok: false, error: 'It can’t be read.' });
    expect([t.state.extensions, t.folders(), t.toasts]).toEqual([{}, [], ['home: Couldn’t add the extension: It can’t be read.']]);
    t.asks = NOTES;
    const again = await begin(t, 'default', 'home');
    // Its folder is free again too.
    expect(t.folders()).toEqual(['default/a/1.0_0']);
    t.extensions.adding.respond('home', t.card()!.id, 'add');
    expect(await again.added).toMatchObject({ ok: true });
  });

  it('for two profiles that differ only in case: each its own folder, though neither is in yet (#319)', async () => {
    const t = chord();
    Object.assign(t.state.chords, { other: { name: 'Other', profileId: 'P-WORK' } });
    await begin(t, 'p-work');
    await begin(t, 'P-WORK', 'home');
    expect(new Set(t.folders().map((f) => f.toLowerCase())).size).toBe(2);
  });

  it('its page in the store opens, and the card stays', async () => {
    const t = chord();
    await begin(t, 'default', 'home');
    t.extensions.adding.respond('home', t.card()!.id, 'store');
    expect([t.opened, t.card() !== null]).toEqual([[`https://chromewebstore.google.com/detail/${ID}`], true]);
  });

  it('Undo of one removed before, as its card is up, then Add: that one goes out first, and the new one is in its place', async () => {
    const t = chord();
    const { added } = await begin(t, 'default', 'home');
    t.extensions.adding.respond('home', t.card()!.id, 'add');
    await added;
    const was = t.state.extensions[`default:${ID}`]!;
    t.extensions.remove('default', ID);
    t.version = '2.0';
    const again = await begin(t, 'default', 'home');
    t.state.extensions = { [`default:${ID}`]: was };
    // As the store's change has it looked at: it's back at once, not once you've answered.
    t.extensions.reconcile();
    await settled();
    expect([t.running(), t.card() !== null]).toEqual([['a'], true]);
    t.extensions.adding.respond('home', t.card()!.id, 'add');
    expect(await again.added).toMatchObject({ ok: true });
    expect([t.loads, t.state.extensions[`default:${ID}`]!.version]).toEqual([['a 1.0', 'a 1.0', 'a 2.0'], '2.0']);
  });

  it('…and updates of that one go on as the card waits (Fable’s N3)', async () => {
    const t = chord();
    const { added } = await begin(t, 'default', 'home');
    t.extensions.adding.respond('home', t.card()!.id, 'add');
    await added;
    const was = t.state.extensions[`default:${ID}`]!;
    t.extensions.remove('default', ID);
    await begin(t, 'default', 'home');
    t.state.extensions = { [`default:${ID}`]: was };
    t.extensions.reconcile();
    await settled();
    t.version = '3.0';
    expect([await t.extensions.checkForUpdates(), t.state.extensions[`default:${ID}`]!.version, t.card() !== null]).toEqual([1, '3.0', true]);
  });

  it('…and that one has been updated since, or is the same: it stays, and what was unpacked goes', async () => {
    for (const version of ['3.0', '1.0']) {
      disk.folders.clear();
      const t = chord();
      const { added } = await begin(t, 'default', 'home');
      const back = { id: ID, profileId: 'default', name: 'Page Helper', version, source: 'store', path: `/x/default/${ID}/back`, notifiedVersion: version, pinned: false, installedAt: 1, updatedAt: 1, access: agreedTo(requiredAccess({})) } as InstalledExtension;
      disk.folders.set(`/x/default/${ID}/back`, { version });
      t.state.extensions = { [`default:${ID}`]: back };
      t.extensions.adding.respond('home', t.card()!.id, 'add');
      expect(await added).toEqual({ ok: true, name: 'Page Helper' });
      expect([t.state.extensions[`default:${ID}`], t.folders()]).toEqual([back, ['default/a/back']]);
    }
  });

  it('Undo of one removed before, as its card is up, then Cancel: the one that’s back stays, files and all (H7)', async () => {
    const t = chord();
    const { added } = await begin(t, 'default', 'home');
    t.extensions.adding.respond('home', t.card()!.id, 'add');
    await added;
    const was = t.state.extensions[`default:${ID}`]!;
    t.extensions.remove('default', ID);
    const again = await begin(t, 'default', 'home');
    t.state.extensions = { [`default:${ID}`]: was };
    t.extensions.adding.respond('home', t.card()!.id, 'cancel');
    expect(await again.added).toMatchObject({ canceled: true });
    await settled();
    expect([t.running(), t.folders().includes('default/a/1.0_0')]).toEqual([['a'], true]);
  });
});
