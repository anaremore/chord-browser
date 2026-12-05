/**
 * Chord started again as it quits, with an update ready or being installed (update-installer.ts' startAgain, #826). The
 * installers themselves run only in a packaged Chord: what's here is which of them opens Chord, and which file.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

const updater = vi.hoisted(() => ({
  on: vi.fn((event: string, heard: (path: string) => void) => void (updater.heard[event] = heard)),
  off: vi.fn(),
  heard: {} as Record<string, (path: string) => void>,
  autoInstallOnAppQuit: false,
  quitAndInstallCalled: false,
  installs: true,
  quitAndInstall: vi.fn(() => void (updater.quitAndInstallCalled = updater.installs)),
  setFeedURL: vi.fn(),
  checkForUpdates: vi.fn(async () => ({ isUpdateAvailable: true, downloadPromise: Promise.resolve() })),
}));
const world = vi.hoisted(() => ({ isPackaged: true, getName: () => 'Chord', getPath: () => '' }));
vi.mock('electron', () => ({ app: world, session: { fromPartition: () => ({}) } }));
vi.mock('electron-updater', () => ({ autoUpdater: updater, Provider: class {} }));
vi.mock('electron-updater/out/electronHttpExecutor', () => ({ NET_SESSION_NAME: 'x' }));
vi.mock('electron-updater/out/providers/Provider', () => ({ Provider: class {}, parseUpdateInfo: () => ({}), resolveFiles: () => [] }));
vi.mock('../../src/main/proxy', () => ({ proxies: { ready: async () => undefined } }));
vi.mock('node:fs', async (original) => ({ ...(await original<object>()), existsSync: () => true }));
const { UpdateInstaller } = await import('../../src/main/update-installer');
const { UpdateChecker } = await import('../../src/main/updates');

const { platform, execPath } = process;
afterEach(() => {
  process.execPath = execPath;
  Object.defineProperty(process, 'platform', { value: platform });
  vi.unstubAllEnvs();
  Object.assign(updater, { quitAndInstallCalled: false, installs: true, autoInstallOnAppQuit: false });
  updater.quitAndInstall.mockClear();
  world.isPackaged = true;
});
async function installer(on: 'win32' | 'linux', { ready = true, from = '/tmp/.mount_x/chord' } = {}) {
  Object.defineProperty(process, 'platform', { value: on });
  if (on === 'linux') {
    vi.stubEnv('APPIMAGE', '/apps/Chord-1.0.0.AppImage');
    vi.stubEnv('APPDIR', '/tmp/.mount_x');
    process.execPath = from;
  }
  const made = new UpdateInstaller();
  if (ready) await made.prepare({ version: '2.0.0', tag: 'v2.0.0' } as never, () => undefined);
  return made;
}

it('no update: the same file, or the AppImage’s own', async () => {
  expect((await installer('win32', { ready: false })).startAgain()).toEqual({});
  expect((await installer('linux', { ready: false })).startAgain()).toEqual({ execPath: '/apps/Chord-1.0.0.AppImage' });
  expect(updater.quitAndInstall).not.toHaveBeenCalled();
});

it('a copy that installs nothing by itself (a Mac, a package): Chord starts itself', () => {
  expect(new UpdateChecker({} as never).startAgain()).toEqual({});
  expect(new UpdateChecker({ installer: { startAgain: () => null } } as never).startAgain()).toBeNull();
});

it('a .deb’s Chord that another AppImage’s app started: that file isn’t Chord’s to start, nor to update', async () => {
  const other = await installer('linux', { ready: false, from: '/opt/Chord/chord' });
  expect([other.startAgain(), other.supported]).toEqual([{}, false]);
  const own = await installer('linux', { ready: false });
  expect([own.startAgain(), own.supported]).toEqual([{ execPath: '/apps/Chord-1.0.0.AppImage' }, true]);
});

it('one that only waits stays waiting, wherever it is: installed now, it would be from under the Chord that starts', async () => {
  const onWindows = await installer('win32');
  expect(updater.autoInstallOnAppQuit).toBe(true);
  expect(onWindows.startAgain()).toEqual({});
  expect([updater.autoInstallOnAppQuit, updater.quitAndInstall.mock.calls]).toEqual([false, []]);
  updater.autoInstallOnAppQuit = true;
  expect((await installer('linux')).startAgain()).toEqual({ execPath: '/apps/Chord-1.0.0.AppImage' });
  expect([updater.autoInstallOnAppQuit, updater.quitAndInstall.mock.calls]).toEqual([false, []]);
});

it('after *Restart to update*, Windows’ installer opens the new one; one that couldn’t be started leaves it to Chord', async () => {
  const made = await installer('win32');
  made.restart();
  expect(updater.quitAndInstall.mock.calls).toEqual([[true, true]]);
  expect([made.startAgain(), updater.autoInstallOnAppQuit]).toEqual([null, true]);
  Object.assign(updater, { quitAndInstallCalled: false, installs: false });
  made.restart();
  expect(made.startAgain()).toEqual({});
});

it('after *Restart to update*, an AppImage’s new one came while this one saved, so it’s started where it is now', async () => {
  const made = await installer('linux');
  made.restart();
  updater.heard['appimage-filename-updated']!('/apps/Chord-2.0.0.AppImage');
  expect(made.startAgain()).toEqual({ execPath: '/apps/Chord-2.0.0.AppImage' });
  expect(updater.autoInstallOnAppQuit).toBe(true);
});

it('a development build has nothing to install: its updater is left alone', async () => {
  const made = await installer('win32');
  world.isPackaged = false;
  updater.autoInstallOnAppQuit = true;
  updater.quitAndInstallCalled = true;
  expect([made.startAgain(), updater.autoInstallOnAppQuit]).toEqual([{}, true]);
});

it('electron-updater still does what that’s built on: the installer first, then app.quit(), and by these names', () => {
  const out = dirname(createRequire(import.meta.url).resolve('electron-updater'));
  const base = readFileSync(join(out, 'BaseUpdater.js'), 'utf8');
  const restart = base.slice(base.indexOf('    quitAndInstall('), base.indexOf('    executeDownload('));
  // *Restart to update* is a quit as any: `before-quit`, and Chord's own order.
  expect(restart.indexOf('this.install(')).toBeGreaterThan(0);
  expect(restart.indexOf('this.app.quit()')).toBeGreaterThan(restart.indexOf('this.install('));
  expect(restart).not.toMatch(/closeAll|\.close\(|\.destroy\(|app\.exit/);
  expect(base).toContain('this.quitAndInstallCalled = true');
  expect(base).toContain('if (!this.autoInstallOnAppQuit)');
  const appImage = readFileSync(join(out, 'AppImageUpdater.js'), 'utf8');
  expect(appImage).toContain('this.emit("appimage-filename-updated", destination)');
});
