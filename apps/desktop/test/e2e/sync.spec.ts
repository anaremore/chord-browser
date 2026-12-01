/**
 * Sync's journey (docs/decisions/S15-your-data.md §9 step 3; DESIGN.md §8.8):
 * two Chords with profiles of their own share one temp folder, as two
 * computers share a Dropbox. Sync is set up on one and joined from the
 * other; each changes something and the other has it; then a third tries a
 * wrong passphrase, and the first removes the second, which stops syncing and
 * keeps what it has. The system's folder picker is answered in main, so no
 * window but Chord's opens.
 */
import { existsSync, mkdtempSync, readdirSync, renameSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { dispatch, isSettings, isShell, launch, pageWhere, runAction, startSite, type Site } from './a11y-kit';
import { failOnMainErrors } from './main-errors';
import { nodeList } from '@chord/core';

failOnMainErrors();

let site: Site;
test.beforeAll(async () => {
  site = await startSite({ '/': '<title>Home page</title><p>Home</p>', '/mail': '<title>Mail</title><p>Mail</p>', '/news': '<title>News</title><p>News</p>' });
});
test.afterAll(() => site.server.close());

const PASSPHRASE = 'harbor lantern quietly orbit maple';

interface Snapshot {
  windowId: string;
  state: {
    windows: Record<string, { activeChordId: string }>;
    chords: Record<string, { id: string; name: string; rank: string }>;
    nodes: Record<string, Record<string, { id: string; kind: string; section: string; chordId: string; title?: string; pinnedUrl?: string | null; url?: string }>>;
    favorites: Record<string, { url: string }>;
    settings: { searchEngine: string };
  };
}
const snapshot = (shell: Page) => shell.evaluate(() => (window as unknown as { chord: { state: { snapshot(): Promise<Snapshot> } } }).chord.state.snapshot());

/** What sync carries, as one computer has it: chord names, pinned tabs' homes, Favorites, the search engine. */
async function synced(shell: Page) {
  const { state } = await snapshot(shell);
  return {
    chords: Object.values(state.chords)
      .map((c) => c.name)
      .sort(),
    pinned: nodeList(state)
      .filter((n) => n.kind === 'tab' && n.section === 'pinned')
      .map((n) => n.pinnedUrl)
      .sort(),
    favorites: Object.values(state.favorites)
      .map((f) => f.url)
      .sort(),
    searchEngine: state.settings.searchEngine,
  };
}

const hooks = (app: ElectronApplication, name: 'syncWrite' | 'syncRead') => app.evaluate((_electron, hook) => (globalThis as unknown as { chordTestHooks: Record<string, () => Promise<unknown>> }).chordTestHooks[hook]!(), name);
/** One computer writes what's waiting, the other looks: as the 3 s write and the folder's watch would, without waiting for either. */
async function carry(from: ElectronApplication, to: ElectronApplication): Promise<void> {
  await hooks(from, 'syncWrite');
  await hooks(to, 'syncRead');
}

async function openSync(app: ElectronApplication, shell: Page, folder: string): Promise<Page> {
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog;
  }, folder);
  await runAction(shell, 'app.settings');
  const settings = await pageWhere(app, isSettings);
  await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Your data' }).click();
  return settings;
}

/**
 * `keyring: false`: safeStorage taken as having no keyring behind it, as on Linux without one (a development
 * build's switch), so the key isn't kept and a relaunch asks for the passphrase, on any system.
 */
async function chordApp(profile: string, { keyring = true } = {}): Promise<{ app: ElectronApplication; shell: Page }> {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/`, CHORD_E2E_HOOKS: '1', ...(keyring ? {} : { CHORD_E2E_NO_KEYRING: '1' }) }, { profile });
  const shell = await pageWhere(app, isShell);
  await expect(shell.getByRole('tree', { name: 'Unpinned tabs' })).toContainText('Home page');
  return { app, shell };
}

test('two Chords sync through one folder: set up, join, edit on both, a wrong passphrase, and one removed', async () => {
  test.setTimeout(240_000);
  const folder = mkdtempSync(join(tmpdir(), 'chord-e2e-sync-folder-'));
  const desk = await chordApp(mkdtempSync(join(tmpdir(), 'chord-e2e-desk-')));
  const laptop = await chordApp(mkdtempSync(join(tmpdir(), 'chord-e2e-laptop-')));
  try {
    // The desk: some setup of its own first. A pinned tab, a Favorite, a search engine.
    const deskState = await snapshot(desk.shell);
    const deskChord = deskState.state.windows[deskState.windowId]!.activeChordId;
    await dispatch(desk.shell, { t: 'chord.update', chordId: deskChord, name: 'Work' });
    await dispatch(desk.shell, { t: 'tab.open', windowId: deskState.windowId, url: `${site.origin}/mail` });
    await expect(desk.shell.getByRole('tree', { name: 'Unpinned tabs' })).toContainText('Mail');
    const mail = nodeList((await snapshot(desk.shell)).state).find((n) => n.kind === 'tab' && n.url?.endsWith('/mail'))!.id;
    await dispatch(desk.shell, { t: 'tab.pin', nodeId: mail });
    // #592: its chord gets a proxy of its own before sync is set up (the usual order, #604 r1, S2): set-up stamps it.
    const own = { mode: 'none', server: null, pac: null };
    await dispatch(desk.shell, { t: 'chord.proxy', chordId: deskChord, proxy: own, profileId: crypto.randomUUID() });

    // Set up on the desk: a new folder, a passphrase, Start syncing.
    const deskSettings = await openSync(desk.app, desk.shell, folder);
    await deskSettings.getByRole('button', { name: 'Turn on sync…' }).click();
    await expect(deskSettings.getByText(/Choose a passphrase\./)).toBeVisible();
    const fields = deskSettings.getByRole('group', { name: 'Turn on sync' });
    await fields.getByLabel('Passphrase', { exact: true }).fill(PASSPHRASE);
    await fields.getByLabel('Again').fill(PASSPHRASE);
    await fields.getByRole('button', { name: 'Start syncing' }).click();
    await expect(deskSettings.getByText(/^On · .* › Chord sync · /)).toBeVisible({ timeout: 30_000 });
    // What's in the folder: one generation's file, and this computer's log; nothing readable.
    expect(readdirSync(join(folder, 'Chord sync')).sort()).toEqual(['1', 'sync-1.json']);

    // Join from the laptop: a clearly fresh Chord, so the synced setup replaces its first-run chord without asking.
    const laptopSettings = await openSync(laptop.app, laptop.shell, folder);
    await laptopSettings.getByRole('button', { name: 'Turn on sync…' }).click();
    await expect(laptopSettings.getByText(/syncs 1 computer already\. Enter your passphrase\./)).toBeVisible();
    await laptopSettings.getByLabel('Passphrase', { exact: true }).fill(PASSPHRASE);
    await laptopSettings.getByRole('button', { name: 'Join' }).click();
    await expect(laptopSettings.getByText(/^On · .* › Chord sync · /)).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (await synced(laptop.shell)).chords, { timeout: 15_000 }).toEqual(['Work']);
    await expect.poll(async () => (await synced(laptop.shell)).pinned).toEqual([`${site.origin}/mail`]);
    // Both computers are listed on each.
    await expect(laptopSettings.getByRole('list', { name: 'Computers that sync' }).getByRole('listitem')).toHaveCount(2);

    // Edit on both. The laptop adds a Favorite and changes the search engine; the desk renames its chord and pins another tab.
    const laptopState = await snapshot(laptop.shell);
    const laptopMail = nodeList(laptopState.state).find((n) => n.kind === 'tab' && n.pinnedUrl?.endsWith('/mail'))!.id;
    await dispatch(laptop.shell, { t: 'favorite.add', favoriteId: crypto.randomUUID(), nodeId: laptopMail });
    // A setting, through Settings' own channel, as a person changes it.
    await laptopSettings.evaluate(() => (window as unknown as { chord: { settings: { set(patch: unknown): Promise<void> } } }).chord.settings.set({ searchEngine: 'duckduckgo' }));
    await dispatch(desk.shell, { t: 'chord.update', chordId: deskChord, name: 'Studio' });
    await dispatch(desk.shell, { t: 'tab.open', windowId: deskState.windowId, url: `${site.origin}/news` });
    await expect(desk.shell.getByRole('tree', { name: 'Unpinned tabs' })).toContainText('News');
    const news = nodeList((await snapshot(desk.shell)).state).find((n) => n.kind === 'tab' && n.url?.endsWith('/news'))!.id;
    await dispatch(desk.shell, { t: 'tab.pin', nodeId: news });
    await carry(laptop.app, desk.app);
    await carry(desk.app, laptop.app);
    const expected = { chords: ['Studio'], pinned: [`${site.origin}/mail`, `${site.origin}/news`].sort(), favorites: [`${site.origin}/mail`], searchEngine: 'duckduckgo' };
    await expect.poll(() => synced(desk.shell), { timeout: 20_000 }).toEqual(expected);
    await expect.poll(() => synced(laptop.shell), { timeout: 20_000 }).toEqual(expected);

    // #592: Studio has had a proxy of its own on the desk since before set-up. The proxy never syncs; the laptop is told
    // Studio has one there, on the desk by name.
    type SyncApi = { chord: { sync: { status(): Promise<{ computers: { name: string; self: boolean }[] }> } } };
    const nameOf = (settings: Page) => settings.evaluate(async () => (await (window as unknown as SyncApi).chord.sync.status()).computers.find((c) => c.self)!.name);
    const deskName = await nameOf(deskSettings);
    await laptopSettings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Privacy' }).click();
    const elsewhere = laptopSettings.getByText(`Studio has its own proxy on ${deskName}, not on this one.`);
    await expect(elsewhere).toBeVisible({ timeout: 20_000 });
    // Its button says so too, after the row's own words (#604 r1, N3).
    await expect(laptopSettings.getByRole('button', { name: 'Its own…, proxy for Studio' })).toHaveAccessibleDescription(`Same as all chords Studio has its own proxy on ${deskName}, not on this one.`);
    // Its own proxy on the laptop too: nothing to say.
    const laptopChord = Object.keys((await snapshot(laptop.shell)).state.chords).find((id) => id === deskChord)!;
    await dispatch(laptop.shell, { t: 'chord.proxy', chordId: laptopChord, proxy: own, profileId: crypto.randomUUID() });
    await expect(elsewhere).toBeHidden();
    // The desk's own proxy goes: now it's the desk that's told, of the laptop's.
    await dispatch(desk.shell, { t: 'chord.proxy', chordId: deskChord, proxy: null });
    await carry(desk.app, laptop.app);
    await carry(laptop.app, desk.app);
    await deskSettings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Privacy' }).click();
    const laptopName = await nameOf(laptopSettings);
    await expect(deskSettings.getByText(`Studio has its own proxy on ${laptopName}, not on this one.`)).toBeVisible({ timeout: 20_000 });
    await deskSettings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Your data' }).click();

    // A third Chord with the wrong passphrase: the folder's key check says so, and nothing comes in.
    const third = await chordApp(mkdtempSync(join(tmpdir(), 'chord-e2e-third-')));
    try {
      const thirdSettings = await openSync(third.app, third.shell, folder);
      await thirdSettings.getByRole('button', { name: 'Turn on sync…' }).click();
      await thirdSettings.getByLabel('Passphrase', { exact: true }).fill('not the passphrase at all');
      await thirdSettings.getByRole('button', { name: 'Join' }).click();
      await expect(thirdSettings.getByText('That passphrase doesn’t open this folder.')).toBeVisible({ timeout: 20_000 });
      expect((await synced(third.shell)).chords).not.toContain('Studio');
    } finally {
      await third.app.close();
    }

    // The desk removes the laptop. It happens when Undo runs out; the laptop then stops, and keeps what it has.
    await deskSettings.getByRole('button', { name: /^Remove / }).click();
    await expect(deskSettings.getByRole('button', { name: 'Undo' })).toBeVisible();
    await expect(deskSettings.getByRole('button', { name: 'Undo' })).toBeHidden({ timeout: 15_000 });
    await carry(desk.app, laptop.app);
    await laptopSettings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Your data' }).click();
    await expect(laptopSettings.getByText(/This computer was removed from sync/)).toBeVisible({ timeout: 20_000 });
    expect((await synced(laptop.shell)).chords).toEqual(['Studio']);
    await expect(deskSettings.getByRole('list', { name: 'Computers that sync' }).getByRole('listitem')).toHaveCount(1);
  } finally {
    await desk.app.close();
    await laptop.app.close();
  }
});

type Computer = { app: ElectronApplication; shell: Page; settings: Page; profile: string };

/** Sets sync up on one Chord and joins it from another, through Settings, as the journey above does. The laptop has no keyring. */
async function syncedPair(folder: string): Promise<{ desk: Computer; laptop: Computer }> {
  const deskProfile = mkdtempSync(join(tmpdir(), 'chord-e2e-desk-'));
  const deskApp = await chordApp(deskProfile);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-laptop-'));
  const laptopApp = await chordApp(profile, { keyring: false });
  const deskSettings = await openSync(deskApp.app, deskApp.shell, folder);
  await deskSettings.getByRole('button', { name: 'Turn on sync…' }).click();
  const fields = deskSettings.getByRole('group', { name: 'Turn on sync' });
  await fields.getByLabel('Passphrase', { exact: true }).fill(PASSPHRASE);
  await fields.getByLabel('Again').fill(PASSPHRASE);
  await fields.getByRole('button', { name: 'Start syncing' }).click();
  await expect(deskSettings.getByText(/^On · /)).toBeVisible({ timeout: 30_000 });
  const laptopSettings = await openSync(laptopApp.app, laptopApp.shell, folder);
  await laptopSettings.getByRole('button', { name: 'Turn on sync…' }).click();
  await laptopSettings.getByLabel('Passphrase', { exact: true }).fill(PASSPHRASE);
  await laptopSettings.getByRole('button', { name: 'Join' }).click();
  await expect(laptopSettings.getByText(/^On · /)).toBeVisible({ timeout: 30_000 });
  return { desk: { ...deskApp, settings: deskSettings, profile: deskProfile }, laptop: { ...laptopApp, settings: laptopSettings, profile } };
}

/** A computer quit and launched again on its profile, with Settings open at sync; `meanwhile` runs while it isn't running. */
async function relaunchComputer(computer: Computer, folder: string, options: { keyring?: boolean; meanwhile?: () => void } = {}): Promise<Computer> {
  await computer.app.close();
  options.meanwhile?.();
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/`, CHORD_E2E_HOOKS: '1', ...(options.keyring === false ? { CHORD_E2E_NO_KEYRING: '1' } : {}) }, { profile: computer.profile });
  const shell = await pageWhere(app, isShell);
  return { app, shell, settings: await openSync(app, shell, folder), profile: computer.profile };
}

test('a passphrase changed on one computer pauses the other until it has it; with a keyring a relaunch carries on, with none it asks again; start over, remember the key anyway, and a folder that moved', async () => {
  test.setTimeout(240_000);
  const folder = mkdtempSync(join(tmpdir(), 'chord-e2e-sync-folder-'));
  const pair = await syncedPair(folder);
  let desk = pair.desk;
  const laptop = pair.laptop;
  const relaunched: { app: ElectronApplication | null } = { app: null };
  try {
    // The desk changes the passphrase: a new generation, and its snapshot under it.
    const NEW = 'cobalt meadow tinker suitcase lighthouse';
    await desk.settings.getByRole('button', { name: 'Change passphrase…' }).click();
    await desk.settings.getByLabel('Passphrase', { exact: true }).fill(NEW);
    await desk.settings.getByLabel('Again').fill(NEW);
    await desk.settings.getByRole('button', { name: 'Change passphrase', exact: true }).click();
    // Looks at the folder meanwhile (a watch or a poll can come at any moment) find the new generation, which is the desk's own: no pause.
    for (let i = 0; i < 5; i++) await hooks(desk.app, 'syncRead');
    await expect(desk.settings.getByRole('button', { name: 'Change passphrase…' })).toBeVisible({ timeout: 30_000 });
    expect(readdirSync(join(folder, 'Chord sync')).sort()).toEqual(['1', '2', 'sync-1.json', 'sync-2.json']);

    // The laptop pauses, and says who changed it; the old passphrase no longer opens it, the new one does.
    await hooks(laptop.app, 'syncRead');
    // It names the desk: the desk said so in its log under the old passphrase, before it moved.
    await expect(laptop.settings.getByText(/The passphrase was changed on .+\. Enter the new one to keep syncing\./)).toBeVisible({ timeout: 20_000 });
    await laptop.settings.getByLabel('Passphrase', { exact: true }).fill(PASSPHRASE);
    await laptop.settings.getByRole('button', { name: 'Unlock' }).click();
    await expect(laptop.settings.getByText('That passphrase doesn’t open this folder.')).toBeVisible({ timeout: 20_000 });
    await laptop.settings.getByLabel('Passphrase', { exact: true }).fill(NEW);
    await laptop.settings.getByRole('button', { name: 'Unlock' }).click();
    // The row says On throughout; *Pause* is there only once sync runs again.
    await expect(laptop.settings.getByRole('button', { name: 'Pause' })).toBeVisible({ timeout: 20_000 });
    // It moved: its log is under the new generation, and its old one has gone.
    await expect.poll(() => readdirSync(join(folder, 'Chord sync', '2')).length, { timeout: 20_000 }).toBe(2);

    // And a change still crosses, under the new passphrase.
    const deskState = await snapshot(desk.shell);
    await dispatch(desk.shell, { t: 'chord.update', chordId: deskState.state.windows[deskState.windowId]!.activeChordId, name: 'After the change' });
    await carry(desk.app, laptop.app);
    await expect.poll(async () => (await synced(laptop.shell)).chords, { timeout: 20_000 }).toEqual(['After the change']);

    // With a keyring (DPAPI on Windows, the Keychain on macOS; the Linux container has none), the desk kept the new key:
    // a relaunch carries on, never asking, not even for a moment while the key is read.
    if (process.platform !== 'linux') {
      desk = await relaunchComputer(desk, folder);
      const asked = desk.settings.getByText('Sync is paused. Enter your passphrase.');
      await expect(desk.settings.getByRole('button', { name: 'Pause' }).or(asked)).toBeVisible({ timeout: 20_000 });
      await expect(asked).toBeHidden();
      await expect(desk.settings.getByRole('button', { name: 'Pause' })).toBeVisible();
    }

    // Without a keyring (the laptop's, on any system): it kept no key, so after a relaunch sync waits for the passphrase.
    let current: Computer = laptop;
    const relaunch = async () => {
      current = await relaunchComputer(current, folder, { keyring: false });
      relaunched.app = current.app;
      return current;
    };
    let again = await relaunch();
    await expect(again.settings.getByText('Sync is paused. Enter your passphrase.')).toBeVisible({ timeout: 20_000 });

    // Lost it: start over under a new passphrase. The laptop's setup goes in under it, and the desk pauses until it has it.
    const OVER = 'violet harbor pretzel ankle compass';
    await again.settings.getByRole('button', { name: 'Lost it? Start over…' }).click();
    await again.settings.getByLabel('Passphrase', { exact: true }).fill(OVER);
    await again.settings.getByLabel('Again').fill(OVER);
    await again.settings.getByRole('button', { name: 'Start over', exact: true }).click();
    await expect(again.settings.getByRole('button', { name: 'Pause' })).toBeVisible({ timeout: 30_000 });
    expect(readdirSync(join(folder, 'Chord sync'))).toEqual(expect.arrayContaining(['3', 'sync-3.json']));
    expect(readdirSync(join(folder, 'Chord sync', '3'))).toHaveLength(1);
    await hooks(desk.app, 'syncRead');
    // Started over without the old passphrase, the laptop couldn't say so under it: the desk names no one.
    await expect(desk.settings.getByText('Sync was started again in this folder with a new passphrase. Enter it to keep syncing.')).toBeVisible({ timeout: 20_000 });

    // Remember the key anyway, behind its warning: the next launch carries on without asking.
    await expect(again.settings.getByText(/This computer has no safe place for the key, so Chord asks for the passphrase after each launch\./)).toBeVisible();
    await again.settings.getByRole('switch', { name: 'Remember the key on this computer' }).click();
    await expect(again.settings.getByText(/Kept without a keyring: any program you run could read it/)).toBeVisible({ timeout: 10_000 });
    again = await relaunch();
    await expect(again.settings.getByRole('button', { name: 'Pause' })).toBeVisible({ timeout: 20_000 });
    await expect(again.settings.getByText('Sync is paused. Enter your passphrase.')).toBeHidden();

    // The folder moved while Chord wasn't running (on Windows a running Chord's watch of it can hold it, and a folder
    // something holds can't be renamed there): relaunched, Chord can't find it, and *Choose folder…* picks where it is now.
    await desk.app.close();
    const moved = `${folder}-moved`;
    again = await relaunchComputer(again, folder, { keyring: false, meanwhile: () => renameSync(folder, moved) });
    relaunched.app = again.app;
    await hooks(again.app, 'syncRead');
    await expect(again.settings.getByText('Chord can’t find the sync folder. Is your sync app running?')).toBeVisible({ timeout: 20_000 });
    await again.app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog;
    }, moved);
    await again.settings.getByRole('button', { name: 'Choose folder…' }).click();
    await expect(again.settings.getByRole('button', { name: 'Pause' })).toBeVisible({ timeout: 20_000 });
    await expect(again.settings.getByText(/^On · .*-moved › Chord sync/)).toBeVisible();
    // A pass reads from where it is now, and finds nothing wrong.
    await hooks(again.app, 'syncRead');
    await expect(again.settings.getByText('Chord can’t find the sync folder. Is your sync app running?')).toBeHidden();
    // Where a watch doesn't hold the folder (macOS, Linux), it moves while Chord runs too, and comes back: the watch and the looks
    // go on through both, and the next look finds it where it was.
    if (process.platform !== 'win32') {
      /** Every byte in a folder and the folders in it. */
      // What the folder holds, in bytes. A file renamed into place between the listing and its stat (a temp file of the
      // write under way) counts as nothing that moment, never an ENOENT that fails the poll (round 2 of #539, Fable's N1).
      const sizeOf = (path: string): number => {
        try {
          return statSync(path).size;
        } catch {
          return 0;
        }
      };
      const bytesIn = (dir: string): number => {
        try {
          return readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? bytesIn(join(dir, e.name)) : sizeOf(join(dir, e.name))), 0);
        } catch {
          return 0;
        }
      };
      const bytesBefore = bytesIn(moved);
      renameSync(moved, folder);
      await hooks(again.app, 'syncRead');
      await expect(again.settings.getByText('Chord can’t find the sync folder. Is your sync app running?')).toBeVisible({ timeout: 20_000 });
      // A change written while it's gone waits: nothing is made at the folder's path meanwhile, so it can come back (#527:
      // a folder made there again failed this rename with ENOTEMPTY).
      const { windowId, state } = await snapshot(again.shell);
      await dispatch(again.shell, { t: 'chord.update', chordId: state.windows[windowId]!.activeChordId, name: 'While it was gone' });
      await hooks(again.app, 'syncWrite');
      expect(existsSync(moved), 'the sync folder made again while it was gone').toBe(false);
      renameSync(folder, moved);
      await hooks(again.app, 'syncRead');
      await expect(again.settings.getByText('Chord can’t find the sync folder. Is your sync app running?')).toBeHidden({ timeout: 20_000 });
      await expect(again.settings.getByRole('button', { name: 'Pause' })).toBeVisible();
      // What waited goes once it's back (round 1 of #539): the folder grows by it.
      await hooks(again.app, 'syncWrite');
      await expect.poll(() => bytesIn(moved), { timeout: 10_000 }).toBeGreaterThan(bytesBefore);
    }
  } finally {
    await desk.app.close().catch(() => undefined);
    await relaunched.app?.close();
    await laptop.app.close().catch(() => undefined);
  }
});

