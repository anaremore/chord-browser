/**
 * Chord Player (ARCHITECTURE.md §9; DESIGN.md §7.1, §7.10, §7.14), Chord
 * driving the real player: packaged on castLabs ECS for Linux x64 exactly as
 * CI packages it (apps/player/scripts/package.mjs), served from a local
 * stand-in for GitHub Releases with its manifest signed by a test key, as
 * updates.spec.ts does.
 *
 * The services' addresses are this machine (--host-resolver-rules, which
 * Chord passes on to the player in development builds asked for it), and
 * "Netflix" is a Widevine test page: Shaka Player with Shaka's Angel One
 * stream and its no-auth licence server, as spike S14 played. The CDM, the
 * stream and the licence come from the network.
 *
 * Linux x64 and Windows x64: the E2E container and CI's jobs for those. On
 * Windows the player plays in the tab (player/dock.ts); the tests written for
 * a window of its own run there with docking off (CHORD_PLAYER_NO_DOCK), and
 * the last test docks it. macOS builds are checked by the player's own smoke
 * test (.github/workflows/player.yml).
 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { artworkPng, watchPage } from '../../../player/scripts/test-page.mjs';
import { capturesDir, closeSettings, dispatch, isOverlay, isPopover, isSettings, isShell, launch, newPage, pageWhere, runAction, where } from './a11y-kit';
import { failOnMainErrors } from './main-errors';

failOnMainErrors();
/** Chord's console (the player's goes there too, in development builds), shown when a test fails. */
let output = '';
test.afterEach(async () => {
  const info = test.info();
  if (info.status !== info.expectedStatus) console.log(`--- Chord's output (last 12000 characters) ---\n${output.slice(-12_000)}`);
  output = '';
});
test.skip(!((process.platform === 'linux' || process.platform === 'win32') && process.arch === 'x64'), 'Chord Player is driven end to end on Linux and Windows x64; other OSes run its smoke test');
const target = `${process.platform}-${process.arch}`;

const repo = resolve(import.meta.dirname, '../../../..');
const keys = generateKeyPairSync('ed25519');
const publicPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();

interface Release {
  tag: string;
  version: string;
  manifestName: string;
  manifest: string;
  zip: string;
  zipName: string;
  size: number;
}

let release: Release;
let site: { server: Server; origin: string; port: number; corrupt: boolean };

/** The player, packaged for this machine (or the one CI built, in CHORD_PLAYER_PACKAGE_DIR). */
function packagePlayer(): Release {
  let dir = process.env['CHORD_PLAYER_PACKAGE_DIR'];
  if (!dir) {
    dir = mkdtempSync(join(tmpdir(), 'chord-player-package-'));
    const env = { ...process.env } as Record<string, string>;
    delete env['ELECTRON_RUN_AS_NODE'];
    const result = spawnSync(process.execPath, [join(repo, 'apps/player/scripts/package.mjs'), '--out', dir], { cwd: repo, env, stdio: 'inherit', timeout: 15 * 60_000 });
    if (result.status !== 0) throw new Error(`Packaging Chord Player failed (${result.status ?? result.signal})`);
  }
  const manifestName = readdirSync(dir).find((n) => n === `chord-player-${target}.json`)!;
  const manifest = readFileSync(join(dir, manifestName), 'utf8');
  const { version, file, size } = JSON.parse(manifest) as { version: string; file: string; size: number };
  return { tag: `player-v${version}`, version, manifestName, manifest, zip: join(dir, file), zipName: file, size };
}

test.beforeAll(async () => {
  test.setTimeout(20 * 60_000);
  release = packagePlayer();
  const zip = readFileSync(release.zip);
  const corrupted = Buffer.from(zip);
  corrupted[corrupted.length >> 1]! ^= 0xff;
  const signature = sign(null, Buffer.from(release.manifest), keys.privateKey).toString('base64');
  const art = artworkPng();
  const pages: Record<string, string> = {
    '/': '<title>Home</title><p>Nothing to watch here.</p>',
    '/elsewhere': '<title>Elsewhere</title><p>A page that isn’t a streaming service’s.</p>',
  };
  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0]!;
    if (path === '/releases') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify([{ tag_name: 'v99.0.0', draft: false }, { tag_name: release.tag, draft: false }]));
    }
    if (path === '/watch') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(watchPage({ links: [{ id: 'elsewhere', href: `${site.origin}/elsewhere`, text: 'Elsewhere' }] }));
    }
    if (path === '/art.png') {
      res.writeHead(200, { 'content-type': 'image/png' });
      return res.end(art);
    }
    const files: Record<string, Buffer | string> = {
      [`/download/${release.tag}/${release.manifestName}`]: release.manifest,
      [`/download/${release.tag}/${release.manifestName}.sig`]: signature,
      [`/download/${release.tag}/${release.zipName}`]: site.corrupt ? corrupted : zip,
    };
    const body = files[decodeURIComponent(path)] ?? pages[path];
    res.writeHead(body === undefined ? 404 : 200, { 'content-type': pages[path] ? 'text/html; charset=utf-8' : 'application/octet-stream' });
    res.end(body ?? 'not found');
  });
  await new Promise<void>((done) => server.listen(0, done));
  const port = (server.address() as AddressInfo).port;
  site = { server, origin: `http://127.0.0.1:${port}`, port, corrupt: false };
});
test.afterAll(() => site?.server.close());

const netflix = () => `http://www.netflix.com:${site.port}`;

/** Chord, with a player folder of its own and the stand-in release. */
async function launchChord(root = mkdtempSync(join(tmpdir(), 'chord-player-root-')), { dock = false } = {}): Promise<{ app: ElectronApplication; root: string }> {
  const app = await launch(
    {
      // Windows docks the player in the tab; the tests of its window of its own turn that off.
      ...(dock ? {} : { CHORD_PLAYER_NO_DOCK: '1' }),
      CHORD_HOME_URL: `${site.origin}/`,
      CHORD_E2E_HOOKS: '1',
      CHORD_PLAYER_ROOT: root,
      CHORD_PLAYER_FEED: `${site.origin}/releases`,
      CHORD_PLAYER_DOWNLOADS: `${site.origin}/download/`,
      CHORD_PLAYER_PUBLIC_KEY: publicPem,
      CHORD_PLAYER_TEST: '1',
      CHORD_PLAYER_SECURE_ORIGINS: netflix(),
    },
    { args: ['--host-resolver-rules=MAP www.netflix.com 127.0.0.1'] },
  );
  for (const stream of [app.process().stdout, app.process().stderr]) stream?.on('data', (chunk: Buffer) => (output = (output + chunk.toString()).slice(-50_000)));
  return { app, root };
}

interface PlayerDebug {
  url: string;
  video: { currentTime: number; paused: boolean; width: number; height: number; error: number | null } | null;
  muted: boolean;
  cdm: string;
  focusRequests: number;
  bar: { controls: { width: number } };
  drawn: { zoom: number; height: number; width: number; smallest: number[]; pageZoom: number };
}
type Hooks = { chordTestHooks: { player(): Record<string, unknown>; playerDebug(): Promise<PlayerDebug | null>; playerTest(body: Record<string, unknown>): Promise<unknown> } };
const debug = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as Hooks).chordTestHooks.playerDebug());
const playerTest = (app: ElectronApplication, body: Record<string, unknown>) => app.evaluate((_e, b) => (globalThis as unknown as Hooks).chordTestHooks.playerTest(b), body);
const inspect = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as Hooks).chordTestHooks.player());

async function setInterfaceSize(app: ElectronApplication, shell: Page, uiScale: number): Promise<void> {
  await runAction(shell, 'app.settings');
  const settings = await pageWhere(app, isSettings);
  await settings.evaluate((s) => (window as unknown as { chord: { settings: { set(s: unknown): Promise<void> } } }).chord.settings.set({ uiScale: s }), uiScale);
  await closeSettings(app);
}

const notice = (popover: Page, service = 'Netflix') => popover.getByRole('dialog', { name: `${service} won’t play in Chord yet` });

test('installs Chord Player from the notice, plays a Widevine stream in it, and Chord controls it', async () => {
  test.setTimeout(6 * 60_000);
  const { app, root } = await launchChord();
  try {
    const shell = await pageWhere(app, isShell);
    const popover = await pageWhere(app, isPopover);
    const { windowId } = await where(shell);
    await dispatch(shell, { t: 'tab.open', windowId, url: `${netflix()}/watch` });

    // Before it's installed: Install, with the download's size, ahead of other browsers.
    const card = notice(popover);
    const install = card.getByRole('button', { name: `Install Chord Player (about ${Math.round(release.size / 1e6)} MB)` });
    await expect(install).toBeVisible({ timeout: 20_000 });
    await expect(card).toContainText('Chord Player, a companion app with Widevine');
    await card.screenshot({ path: join(capturesDir, 'player-notice-install.png') });
    await install.click();

    // Then progress, then the page opens in the player and the tab says so.
    const playing = shell.getByRole('status').filter({ hasText: 'Playing in Chord Player' });
    await expect(playing).toBeVisible({ timeout: 120_000 });
    await expect(card).toHaveCount(0);
    expect(existsSync(join(root, release.version))).toBe(true);
    expect((await inspect(app))['hello']).toMatchObject({ protocol: 1, app: release.version });

    // It plays: the video advances and has a size, with Widevine from Google's component updater.
    await expect
      .poll(async () => {
        const d = await debug(app);
        return Boolean(d?.video && d.video.currentTime > 3 && d.video.width > 0 && !d.video.paused);
      }, { timeout: 150_000, intervals: [1000] })
      .toBe(true);
    const state = (await debug(app))!;
    expect(state.url).toBe(`${netflix()}/watch`);
    expect(state.cdm).toBe('ready');
    writeFileSync(join(capturesDir, 'player-window.png'), Buffer.from((await playerTest(app, { do: 'capture' })) as string, 'base64'));

    // The interface size (DESIGN.md §7.14, §10): the bar takes it, while the player's open; the video's page never.
    expect(state.drawn).toMatchObject({ zoom: 1, height: 40, pageZoom: 1, smallest: [480, 320] });
    const controls = state.bar.controls.width;
    await setInterfaceSize(app, shell, 1.5);
    await expect.poll(async () => (await debug(app))!.drawn, { timeout: 15_000 }).toMatchObject({ zoom: 1.5, height: 60, pageZoom: 1, smallest: [720, 340] });
    // The window's own controls keep their size: in the bar's pixels they take less room.
    expect((await debug(app))!.bar.controls.width).toBe(Math.ceil(controls / 1.5));
    expect(await playerTest(app, { do: 'bar-at-smallest' })).toEqual({ back: true, name: true });
    writeFileSync(join(capturesDir, 'player-window-150.png'), Buffer.from((await playerTest(app, { do: 'capture' })) as string, 'base64'));
    await shell.screenshot({ path: join(capturesDir, 'player-tab.png') });

    // Away from the tab, the Now playing card has the player, as a tab would be, with Back to the player.
    await dispatch(shell, { t: 'tab.open', windowId, url: `${site.origin}/` });
    const nowPlaying = shell.getByRole('group', { name: 'Now playing' });
    await expect(nowPlaying).toContainText('Angel One', { timeout: 20_000 });
    await expect(nowPlaying).toContainText('Shaka Player test streams');
    await nowPlaying.screenshot({ path: join(capturesDir, 'player-now-playing.png') });

    await nowPlaying.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect.poll(async () => (await debug(app))?.video?.paused).toBe(true);
    await expect(nowPlaying.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
    await nowPlaying.getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(async () => (await debug(app))?.video?.paused).toBe(false);
    await nowPlaying.getByRole('button', { name: 'Mute Chord Player' }).click();
    await expect.poll(async () => (await debug(app))?.muted).toBe(true);
    await nowPlaying.getByRole('button', { name: 'Unmute Chord Player' }).click();
    await expect.poll(async () => (await debug(app))?.muted).toBe(false);

    const focusBefore = (await debug(app))!.focusRequests;
    await nowPlaying.getByRole('button', { name: /Back to the player/ }).click();
    await expect.poll(async () => (await debug(app))?.focusRequests).toBeGreaterThan(focusBefore);

    // A link the page follows to anywhere else opens in Chord, and the player stays on its page.
    const today = shell.getByRole('tree', { name: 'Unpinned tabs' });
    await playerTest(app, { do: 'navigate-page', url: `${site.origin}/elsewhere` });
    await expect(today.getByRole('treeitem', { name: 'Elsewhere' })).toHaveCount(1, { timeout: 20_000 });
    expect((await debug(app))!.url).toBe(`${netflix()}/watch`);

    // The bar's Back to Chord brings the tab it plays for forward.
    const netflixTab = await shell.evaluate(async () => {
      const { state } = await (window as unknown as { chord: { state: { snapshot(): Promise<{ state: { nodes: Record<string, Record<string, { kind: string; url?: string; id: string }>> } }> } } }).chord.state.snapshot();
      return Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url?.includes('/watch'))!.id;
    });
    await playerTest(app, { do: 'back' });
    await expect.poll(async () => (await where(shell)).tabId).toBe(netflixTab);
    await expect(playing).toBeVisible();

    // Closing the player's window: the tab shows its page again, and the notice now opens the player.
    await playerTest(app, { do: 'close-window' });
    await expect(playing).toHaveCount(0, { timeout: 20_000 });
    await expect(card.getByRole('button', { name: 'Open in Chord Player' })).toBeVisible({ timeout: 20_000 });
    await expect(nowPlaying).toHaveCount(0);

    // And one opened at the size starts that way.
    await card.getByRole('button', { name: 'Open in Chord Player' }).click();
    await expect(playing).toBeVisible({ timeout: 120_000 });
    await expect.poll(async () => (await debug(app))?.drawn, { timeout: 60_000 }).toMatchObject({ zoom: 1.5, height: 60, pageZoom: 1, smallest: [720, 340] });
    await playerTest(app, { do: 'close-window' });
    await expect(playing).toHaveCount(0, { timeout: 20_000 });
    await expect(card.getByRole('button', { name: 'Open in Chord Player' })).toBeVisible({ timeout: 20_000 });

    // Settings → General → Chord Player: Remove (asked twice) takes it, and its sign-ins, away.
    await runAction(shell, 'app.settings');
    const settings = await pageWhere(app, isSettings);
    await settings.getByRole('button', { name: 'General' }).click();
    const remove = settings.getByRole('button', { name: 'Remove', exact: true });
    await expect(settings.getByText(`Chord Player ${release.version}`)).toBeVisible();
    await remove.click();
    await settings.getByRole('button', { name: 'Remove it and its sign-ins?' }).click();
    await expect.poll(() => existsSync(root)).toBe(false);
    await expect(card.getByRole('button', { name: /Install Chord Player/ })).toBeVisible({ timeout: 20_000 });

    // Settings offers Install as well, with the download's size. Installing there opens nothing: the notice then offers Open.
    const installHere = settings.getByRole('button', { name: 'Install', exact: true });
    await expect(installHere).toBeVisible({ timeout: 20_000 });
    await expect(settings.getByText(`The download is about ${Math.round(release.size / 1e6)} MB.`)).toBeVisible();
    await settings.screenshot({ path: join(capturesDir, 'player-settings-install.png') });
    await installHere.click();
    await expect(settings.getByText(`Chord Player ${release.version}`)).toBeVisible({ timeout: 120_000 });
    expect(existsSync(join(root, release.version))).toBe(true);
    expect((await inspect(app))['running']).toBe(false);
    await expect(card.getByRole('button', { name: 'Open in Chord Player' })).toBeVisible({ timeout: 20_000 });
    await expect(playing).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('a corrupted download is refused; private windows and Google-free mode don’t offer Chord Player', async () => {
  test.setTimeout(3 * 60_000);
  site.corrupt = true;
  const { app, root } = await launchChord();
  try {
    const shell = await pageWhere(app, isShell);
    const popover = await pageWhere(app, isPopover);
    const { windowId } = await where(shell);
    await dispatch(shell, { t: 'tab.open', windowId, url: `${netflix()}/watch` });
    const card = notice(popover);
    await card.getByRole('button', { name: /Install Chord Player/ }).click();
    await expect(card.getByRole('alert')).toHaveText('The download didn’t match its signature, so Chord didn’t install it.', { timeout: 60_000 });
    await expect(card.getByRole('button', { name: 'Try again' })).toBeVisible();
    expect(existsSync(join(root, release.version))).toBe(false);
    await card.screenshot({ path: join(capturesDir, 'player-notice-refused.png') });

    // A private window: the notice, without Chord Player (it has one profile, which keeps sign-ins).
    const shells = app.windows().filter((p) => isShell(p.url()));
    const popovers = app.windows().filter((p) => isPopover(p.url()));
    await runAction(shell, 'window.newPrivate');
    const privateShell = await newPage(app, isShell, shells);
    const privatePopover = await newPage(app, isPopover, popovers);
    const { windowId: privateId } = await where(privateShell);
    await dispatch(privateShell, { t: 'tab.open', windowId: privateId, url: `${netflix()}/watch` });
    const privateCard = notice(privatePopover);
    await expect(privateCard).toBeVisible({ timeout: 20_000 });
    await expect(privateCard).toContainText('which Chord doesn’t include yet');
    await expect(privateCard.getByRole('button', { name: /Chord Player/ })).toHaveCount(0);

    // Settings says why too, with Try again.
    await runAction(shell, 'app.settings');
    const settings = await pageWhere(app, isSettings);
    await settings.getByRole('button', { name: 'General' }).click();
    await expect(settings.getByText('The download didn’t match its signature, so Chord didn’t install it.')).toBeVisible();
    await expect(settings.getByRole('button', { name: 'Try again', exact: true })).toBeVisible();

    // Google-free mode: Widevine's CDM comes from Google, so the notice offers no player in any window, nor does Settings.
    await settings.getByRole('button', { name: 'Privacy' }).click();
    await settings.getByRole('switch', { name: 'Google-free mode' }).click();
    await expect(settings.getByText('Not offered, and closed if it’s open')).toBeVisible();
    await expect(card).toContainText('which Chord doesn’t include yet');
    await expect(card.getByRole('button', { name: /Chord Player|Try again/ })).toHaveCount(0);
    await settings.getByRole('button', { name: 'General' }).click();
    await expect(settings.getByText('Off in Google-free mode, because Widevine, which it plays with, comes from Google.')).toBeVisible();
    await expect(settings.getByRole('button', { name: /^(Install|Update|Try again)$/ })).toHaveCount(0);
  } finally {
    site.corrupt = false;
    await app.close();
  }
});

interface DockDebug {
  docked: boolean;
  visible: boolean;
  bounds: { x: number; y: number; width: number; height: number } | null;
  ownWindowVisible: boolean;
}
const docked = async (app: ElectronApplication) => ((await debug(app)) as unknown as { docked?: DockDebug } | null)?.docked ?? null;
const dockState = async (app: ElectronApplication) => (await inspect(app))['dock'] as { supported: boolean | null; sent: { bounds: DockDebug['bounds']; windowId: string } | null; owned: { handle: string; owner: string } | null };

test('plays in the tab on Windows: over the tab, following it, under Chord’s own UI, and closing with it', async () => {
  test.skip(process.platform !== 'win32', 'Only Windows plays Chord Player in the tab');
  test.setTimeout(6 * 60_000);
  const { app } = await launchChord(undefined, { dock: true });
  try {
    const shell = await pageWhere(app, isShell);
    const popover = await pageWhere(app, isPopover);
    const { windowId } = await where(shell);
    await dispatch(shell, { t: 'tab.open', windowId, url: `${netflix()}/watch` });
    await notice(popover).getByRole('button', { name: /Install Chord Player/ }).click({ timeout: 20_000 });

    // Docked: the tab's frame is the player's (no window of its own), and it plays there.
    await expect(shell.locator('[data-player-docked]')).toBeVisible({ timeout: 120_000 });
    await expect
      .poll(async () => {
        const d = await debug(app);
        return Boolean(d?.video && d.video.currentTime > 3 && !d.video.paused);
      }, { timeout: 150_000, intervals: [1000] })
      .toBe(true);
    await expect.poll(async () => (await docked(app))?.visible).toBe(true);
    expect((await docked(app))!.ownWindowVisible).toBe(false);

    // Exactly over the tab's page, and owned by Chord's window (window-owner.exe set it).
    const state = await dockState(app);
    expect(state.supported).toBe(true);
    expect((await docked(app))!.bounds).toEqual(state.sent!.bounds);
    const chordHandle = await app.evaluate(({ BaseWindow }) => BaseWindow.getFocusedWindow()?.getNativeWindowHandle().readBigUInt64LE(0).toString() ?? BaseWindow.getAllWindows()[0]!.getNativeWindowHandle().readBigUInt64LE(0).toString());
    const helper = join(repo, 'apps/desktop/out/window-owner/window-owner.exe');
    await expect.poll(() => execFileSync(helper, ['get', state.owned?.handle ?? '0']).toString().trim()).toBe(chordHandle);
    await shell.screenshot({ path: join(capturesDir, 'player-docked-frame.png') });

    // It follows the window.
    const before = (await docked(app))!.bounds!;
    await app.evaluate(({ BaseWindow }) => {
      const w = BaseWindow.getAllWindows().find((x) => x.isVisible())!;
      const b = w.getBounds();
      w.setPosition(b.x + 40, b.y + 30);
    });
    await expect.poll(async () => (await docked(app))?.bounds).toEqual({ ...before, x: before.x + 40, y: before.y + 30 });

    // The command bar is drawn over the tab: the player hides, leaving a still picture of itself, and comes back after.
    const overlay = await pageWhere(app, isOverlay);
    await runAction(shell, 'address.edit');
    await expect.poll(async () => (await docked(app))?.visible).toBe(false);
    await expect.poll(async () => (await inspect(app))['still']).toBeGreaterThan(0);
    await expect(shell.locator('[data-player-docked] img')).toBeVisible();
    await shell.screenshot({ path: join(capturesDir, 'player-docked-still.png') });
    await overlay.keyboard.press('Escape');
    await expect.poll(async () => (await docked(app))?.visible).toBe(true);

    // Another tab: hidden; back: shown again.
    const netflixTab = (await where(shell)).tabId!;
    await dispatch(shell, { t: 'tab.open', windowId, url: `${site.origin}/` });
    await expect.poll(async () => (await docked(app))?.visible).toBe(false);
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: netflixTab });
    await expect.poll(async () => (await docked(app))?.visible).toBe(true);

    // Chord's shortcuts pressed in the player go to Chord: Ctrl+T opens the command bar for a new tab over it.
    await playerTest(app, { do: 'key', key: 't', control: true });
    await expect.poll(async () => (await docked(app))?.visible).toBe(false);
    await overlay.keyboard.press('Escape');
    await expect.poll(async () => (await docked(app))?.visible).toBe(true);
    expect((await where(shell)).tabId).toBe(netflixTab);

    // The tab is the player: Ctrl+W in it closes the tab, and the player with it.
    await playerTest(app, { do: 'key', key: 'w', control: true });
    await expect.poll(async () => (await inspect(app))['running'], { timeout: 20_000 }).toBe(false);
    await expect.poll(async () => (await where(shell)).tabId).not.toBe(netflixTab);
  } finally {
    await app.close();
  }
});
