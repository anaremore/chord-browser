/**
 * Demo screen recordings (1920x1080 WebM) for the Chord YouTube video.
 *
 * Runs inside the Linux E2E container on X11 (Xvfb + openbox) with
 * `CHORD_E2E_SCREEN=1920x1080x24` and Chord at 1.5x scale (1280x720 CSS px =
 * 1920x1080 device px) so UI labels, blue agent bars, and safety cards read
 * effortlessly at 1080p.
 *
 * Uses local synthetic `.example` pages and the fake MCP relay driving Chord as
 * "Claude Code" — no live sites, no real accounts, no secrets or personal data.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { clickLink, dispatch, isOverlay, isPopover, isSettings, isShell, pageWhere, runAction, type ChordGlobal } from '../e2e/a11y-kit';
import { failOnMainErrors, watchForMainErrors } from '../e2e/main-errors';
import { startDemoSite, type DemoSite } from './fixtures';
import { startScreenRecording } from './recorder';

failOnMainErrors();

const appDir = resolve(import.meta.dirname, '../..');
const outDir = resolve(appDir, 'test-results', 'video');
/** Clean demo working directory shown on the connect card ("Started by … in /work/demo-project"). */
const DEMO_CWD = '/work/demo-project';

const SIZE = { width: 1280, height: 720 };
const SCALE = 1.5;

const CLAUDE = {
  protocolVersion: '2025-11-25',
  capabilities: {},
  clientInfo: { name: 'claude-code', title: 'Claude Code', version: '2.1.328' },
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Hooks = { chordTestHooks: { agents(): Promise<{ serving: string | null; connections: number; restricted: number | null }> } };

async function waitForAgentsServing(app: ElectronApplication) {
  await expect.poll(() => app.evaluate(() => Boolean((globalThis as unknown as Partial<Hooks>).chordTestHooks))).toBe(true);
  await expect.poll(async () => (await app.evaluate(() => (globalThis as unknown as Hooks).chordTestHooks.agents())).serving).toBeTruthy();
}

function resolveElectron(): string {
  return process.getBuiltinModule('module').createRequire(join(appDir, 'package.json'))('electron') as string;
}

/** `chord mcp` relay, started as Claude Code would from a clean folder. */
function relay(profile: string) {
  mkdirSync(DEMO_CWD, { recursive: true });
  const env: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: profile };
  delete env['ELECTRON_RUN_AS_NODE'];
  const child: ChildProcess = spawn(resolveElectron(), [appDir, '--ozone-platform=headless', 'mcp'], {
    env,
    cwd: DEMO_CWD,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const waiting = new Map<number, (m: { result: Record<string, unknown> }) => void>();
  let buffer = '';
  child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
    buffer += chunk;
    let i: number;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i).trim();
      buffer = buffer.slice(i + 1);
      if (line) {
        const m = JSON.parse(line) as { id: number; result: Record<string, unknown> };
        waiting.get(m.id)?.(m);
      }
    }
  });
  let id = 0;
  const request = (method: string, params: unknown) =>
    new Promise<{ result: Record<string, unknown> }>((done) => {
      const n = ++id;
      waiting.set(n, done);
      child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`);
    });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await request('tools/call', { name, arguments: args });
    const content = r.result['content'] as { text: string }[];
    return { isError: r.result['isError'], text: content[0]!.text };
  };
  return {
    child,
    request,
    call,
    close: async () => {
      try {
        child.stdin!.end();
      } catch {
        // already ended
      }
      await Promise.race([new Promise<void>((done) => child.once('exit', () => done())), sleep(2000)]);
      if (!child.killed) child.kill();
    },
  };
}

const refOf = (outline: string, line: string) => {
  const found = outline.split('\n').find((l) => l.trim().startsWith(`- ${line} [ref=`));
  if (!found) throw new Error(`No "${line}" in\n${outline}`);
  return /\[ref=(e\d+)\]/.exec(found)![1]!;
};

const connectCard = (popover: Page) => popover.getByRole('alertdialog', { name: 'Claude Code wants to use Chord' });
const siteCard = (popover: Page) => popover.getByRole('alertdialog', { name: /^Let Claude Code click and type on / });
const stepCard = (popover: Page, title: RegExp) => popover.getByRole('alertdialog', { name: title });

function parkPointer() {
  execFileSync('xdotool', ['mousemove', '1918', '1078']);
}

async function waitPagesLoaded(app: ElectronApplication) {
  for (const end = Date.now() + 15_000; Date.now() < end; await sleep(150)) {
    const loading = await app.evaluate(({ webContents }) => webContents.getAllWebContents().some((c) => !c.isDestroyed() && c.isLoading()));
    if (!loading) return;
  }
}

let site: DemoSite;

test.beforeAll(async () => {
  if (process.platform !== 'linux' || !process.env['DISPLAY'] || process.env['WAYLAND_DISPLAY']) {
    throw new Error('Demo recordings run inside the Linux container on X11: node scripts/dev/record-demos.mjs');
  }
  mkdirSync(outDir, { recursive: true });
  site = await startDemoSite();
});

test.afterAll(async () => {
  await site?.close();
});

async function launchChord(
  homeUrl = 'https://guide.example/shortcuts',
  extraEnv: Record<string, string> = {},
  { keepHomeActive = false }: { keepHomeActive?: boolean } = {},
) {
  const profile = mkdtempSync(join(tmpdir(), 'chord-video-profile-'));
  const childEnv: Record<string, string> = {
    ...(process.env as Record<string, string>),
    CHORD_USER_DATA: profile,
    CHORD_E2E_HOOKS: '1',
    CHORD_IMPORT_ROOT: join(profile, 'no-browsers'),
    CHORD_HOME_URL: homeUrl,
    CHORD_APPEARANCE: 'light',
    CHORD_AGENTS: '1',
    ...extraEnv,
  };
  delete childEnv['ELECTRON_RUN_AS_NODE'];

  const app = watchForMainErrors(
    await electron.launch({
      chromiumSandbox: true,
      args: [appDir, '--no-first-run', `--force-device-scale-factor=${SCALE}`, ...site.hostArgs],
      env: childEnv,
      cwd: appDir,
    }),
  );

  const shell = await pageWhere(app, isShell);
  await shell.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BaseWindow }, size) => {
    const win = BaseWindow.getAllWindows().find((w) => w.getTitle() === 'Chord');
    win?.setBounds({ x: 0, y: 0, ...size });
  }, SIZE);

  // Add two clean pinned tabs and activate Chord Handbook (unless keepHomeActive is set).
  const { windowId } = await shell.evaluate(() => (window as unknown as ChordGlobal).chord.state.snapshot());
  await dispatch(shell, { t: 'tab.open', windowId, url: 'https://docs.example/', background: keepHomeActive, pinned: true });
  await dispatch(shell, { t: 'tab.open', windowId, url: 'https://changelog.example/', background: true, pinned: true });
  await waitPagesLoaded(app);
  await shell.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  parkPointer();
  await sleep(400);

  return {
    app,
    shell,
    profile,
    windowId,
    cleanup: async () => {
      await app.close();
      rmSync(profile, { recursive: true, force: true });
    },
  };
}

/** Connect Claude Code and approve the connect card before recording starts. */
async function preconnect(app: ElectronApplication, profile: string, url: string, grant: 'Allow once' | 'Always allow' = 'Always allow') {
  const mcp = relay(profile);
  await mcp.request('initialize', CLAUDE);
  const opening = mcp.call('open_tab', { url });
  const popover = await pageWhere(app, isPopover);
  const card = connectCard(popover);
  await expect(card).toBeVisible({ timeout: 15_000 });
  await sleep(650);
  await card.getByRole('button', { name: grant, exact: true }).click();
  await expect(card).toHaveCount(0);
  await opening;
  return { mcp, popover };
}

/* ---------- 1. Hook: agent fills a form, blue bar & outline, then hits Send data card ---------- */

test('hook-agent-form', async () => {
  const { app, shell, profile, cleanup } = await launchChord();
  let mcp: ReturnType<typeof relay> | null = null;
  try {
    await waitForAgentsServing(app);
    const connected = await preconnect(app, profile, 'https://forms.example/support', 'Always allow');
    mcp = connected.mcp;
    const popover = connected.popover;

    // Pre-approve acting on forms.example so the hook goes straight into typing + Send data card.
    const snap = async (tabId = 'a1') => (JSON.parse((await mcp!.call('snapshot', { tab_id: tabId })).text) as { content: string }).content;
    const warm = mcp.call('hover', { tab_id: 'a1', ref: refOf(await snap(), 'textbox "Full name"') });
    const sc = siteCard(popover);
    await expect(sc).toBeVisible({ timeout: 15_000 });
    await sleep(650);
    await sc.getByRole('button', { name: 'Always on this site', exact: true }).click();
    await expect(sc).toHaveCount(0);
    await warm;

    // Close the warmup tab so the recording opens a fresh tab cleanly in the Agent section.
    await mcp.call('close_tab', { tab_id: 'a1' });
    await sleep(500);
    parkPointer();

    const rec = await startScreenRecording(app, join(outDir, 'hook-agent-form.webm'));
    try {
      await sleep(1000);
      await mcp.call('open_tab', { url: 'https://forms.example/support' });
      const section = shell.getByRole('region', { name: 'Claude Code’s tabs' });
      await expect(section.getByRole('button', { name: /Return Request/ })).toBeVisible();
      await sleep(700);
      await section.getByRole('button', { name: /Return Request/ }).click();
      await sleep(900);

      const outline = await snap('a2');
      await mcp.call('type', { tab_id: 'a2', ref: refOf(outline, 'textbox "Full name"'), text: 'Jordan Taylor' });
      await sleep(1400);
      await mcp.call('type', { tab_id: 'a2', ref: refOf(outline, 'textbox "Email"'), text: 'jordan@example.com' });
      await sleep(1400);
      await mcp.call('type', { tab_id: 'a2', ref: refOf(outline, 'textbox "Order number"'), text: 'ORD-4821' });
      await sleep(1400);
      await mcp.call('type', { tab_id: 'a2', ref: refOf(outline, 'textbox "Details"'), text: 'Box arrived with a bent corner; requesting a replacement.' });
      await sleep(1500);

      // Click Save draft -> triggers POST /api/draft -> held -> "Send data to forms.example?" card.
      const saving = mcp.call('click', { tab_id: 'a2', ref: refOf(outline, 'button "Save draft"') });
      const sendCard = stepCard(popover, /^Send data to forms\.example\?$/);
      await expect(sendCard).toBeVisible({ timeout: 15_000 });
      await sleep(3000);

      // End cleanly while the card is up (Don't drops the POST cleanly after recording stops).
      await rec.stop();
      await sendCard.getByRole('button', { name: 'Don’t', exact: true }).click();
      await saving;
    } finally {
      await rec.stop();
    }
  } finally {
    await mcp?.close();
    await cleanup();
  }
});

/* ---------- 2. Connect card (Deny / Allow once / Always allow) ---------- */

test('connect-card', async () => {
  const { app, shell, profile, cleanup } = await launchChord();
  let mcp: ReturnType<typeof relay> | null = null;
  try {
    await waitForAgentsServing(app);
    mcp = relay(profile);
    await mcp.request('initialize', CLAUDE);
    const popover = await pageWhere(app, isPopover);
    parkPointer();

    const rec = await startScreenRecording(app, join(outDir, 'connect-card.webm'));
    try {
      await sleep(1500);
      const opening = mcp.call('open_tab', { url: 'https://shop.example/orders' });
      const card = connectCard(popover);
      await expect(card).toBeVisible({ timeout: 15_000 });
      // Wait so the "Started by …" lookup finishes and viewers can read all three buttons.
      await sleep(3000);
      await card.getByRole('button', { name: 'Allow once', exact: true }).click();
      await expect(card).toHaveCount(0);
      await opening;
      await expect(shell.getByRole('region', { name: 'Claude Code’s tabs' })).toBeVisible();
      await sleep(2000);
    } finally {
      await rec.stop();
    }
  } finally {
    await mcp?.close();
    await cleanup();
  }
});

/* ---------- 3. Site card (first action on a site) ---------- */

test('site-card', async () => {
  const { app, shell, profile, cleanup } = await launchChord();
  let mcp: ReturnType<typeof relay> | null = null;
  try {
    await waitForAgentsServing(app);
    const connected = await preconnect(app, profile, 'https://shop.example/orders', 'Always allow');
    mcp = connected.mcp;
    const popover = connected.popover;

    await shell.getByRole('region', { name: 'Claude Code’s tabs' }).getByRole('button', { name: /Orders/ }).click();
    const outline = (JSON.parse((await mcp.call('snapshot', { tab_id: 'a1' })).text) as { content: string }).content;
    await sleep(600);
    parkPointer();

    const rec = await startScreenRecording(app, join(outDir, 'site-card.webm'));
    try {
      await sleep(1500);
      const typing = mcp.call('type', { tab_id: 'a1', ref: refOf(outline, 'searchbox "Search orders"'), text: 'wool', submit: true });
      const card = siteCard(popover);
      await expect(card).toBeVisible({ timeout: 15_000 });
      await sleep(3000);
      await card.getByRole('button', { name: 'Allow for now', exact: true }).click();
      await expect(card).toHaveCount(0);
      await typing;
      await sleep(2200);
    } finally {
      await rec.stop();
    }
  } finally {
    await mcp?.close();
    await cleanup();
  }
});

/* ---------- 4. Risky step card ("Place the order …") with Show me / Don't / Allow ---------- */

test('risky-step', async () => {
  const { app, shell, profile, cleanup } = await launchChord();
  let mcp: ReturnType<typeof relay> | null = null;
  try {
    await waitForAgentsServing(app);
    const connected = await preconnect(app, profile, 'https://shop.example/checkout', 'Always allow');
    mcp = connected.mcp;
    const popover = connected.popover;

    const snap = async () => (JSON.parse((await mcp!.call('snapshot', { tab_id: 'a1' })).text) as { content: string }).content;
    const outline = await snap();
    // Approve acting on shop.example ahead of time so the clip focuses cleanly on the risky-step card.
    const warm = mcp.call('hover', { tab_id: 'a1', ref: refOf(outline, 'textbox "Gift note"') });
    const sc = siteCard(popover);
    await expect(sc).toBeVisible({ timeout: 15_000 });
    await sleep(650);
    await sc.getByRole('button', { name: 'Always on this site', exact: true }).click();
    await expect(sc).toHaveCount(0);
    await warm;
    await sleep(600);
    parkPointer();

    // User is currently looking at their own Chord Handbook tab while Claude Code works in its tab.
    const rec = await startScreenRecording(app, join(outDir, 'risky-step.webm'));
    try {
      await sleep(1500);
      const placing = mcp.call('click', { tab_id: 'a1', ref: refOf(outline, 'button "Place order · $48.20"') });
      const card = stepCard(popover, /^Place the order on shop\.example\?$/);
      await expect(card).toBeVisible({ timeout: 15_000 });
      await sleep(2500);

      // Click "Show me" so Chord brings up Claude Code's Checkout tab and outlines the button while the card stays up.
      await card.getByRole('button', { name: 'Show me', exact: true }).click();
      await expect(shell.getByRole('status').filter({ hasText: 'Claude Code is waiting for you' })).toBeVisible();
      await sleep(2500);

      // Click "Don't" -> nothing ordered.
      await card.getByRole('button', { name: 'Don’t', exact: true }).click();
      await expect(card).toHaveCount(0);
      await placing;
      await sleep(1800);
    } finally {
      await rec.stop();
    }
  } finally {
    await mcp?.close();
    await cleanup();
  }
});

/* ---------- 5. "Send data to …?" card with Allow until done ---------- */

test('send-data', async () => {
  const { app, shell, profile, cleanup } = await launchChord();
  let mcp: ReturnType<typeof relay> | null = null;
  try {
    await waitForAgentsServing(app);
    const connected = await preconnect(app, profile, 'https://app.example/workspace', 'Always allow');
    mcp = connected.mcp;
    const popover = connected.popover;

    await shell.getByRole('region', { name: 'Claude Code’s tabs' }).getByRole('button', { name: /Workspace Preferences/ }).click();
    const snap = async () => (JSON.parse((await mcp!.call('snapshot', { tab_id: 'a1' })).text) as { content: string }).content;
    const outline = await snap();

    // Pre-approve acting on app.example.
    const warm = mcp.call('hover', { tab_id: 'a1', ref: refOf(outline, 'button "Sync now"') });
    const sc = siteCard(popover);
    await expect(sc).toBeVisible({ timeout: 15_000 });
    await sleep(650);
    await sc.getByRole('button', { name: 'Allow for now', exact: true }).click();
    await expect(sc).toHaveCount(0);
    await warm;
    await sleep(600);
    parkPointer();

    const rec = await startScreenRecording(app, join(outDir, 'send-data.webm'));
    try {
      await sleep(1500);
      // Toggle Compact density -> POST /api/prefs -> held -> "Send data to app.example?" with Allow until done.
      const toggling = mcp.call('click', { tab_id: 'a1', ref: refOf(outline, 'checkbox "Enable"') });
      const card = stepCard(popover, /^Send data to app\.example\?$/);
      await expect(card).toBeVisible({ timeout: 15_000 });
      await expect(card.getByRole('button', { name: 'Allow until done', exact: true })).toBeVisible();
      await sleep(3000);

      await card.getByRole('button', { name: 'Allow until done', exact: true }).click();
      await expect(card).toHaveCount(0);
      await toggling;
      await sleep(1500);

      // Follow-up POST on the same site goes through with no repeated card.
      const syncing = await mcp.call('click', { tab_id: 'a1', ref: refOf(await snap(), 'button "Sync now"') });
      expect(syncing.isError).toBe(false);
      await sleep(2000);
    } finally {
      await rec.stop();
    }
  } finally {
    await mcp?.close();
    await cleanup();
  }
});

/* ---------- 6. Pause & takeover: user clicks in agent's tab, bar says Paused ---------- */

test('pause-takeover', async () => {
  const { app, shell, profile, cleanup } = await launchChord();
  let mcp: ReturnType<typeof relay> | null = null;
  try {
    await waitForAgentsServing(app);
    const connected = await preconnect(app, profile, 'https://forms.example/support', 'Always allow');
    mcp = connected.mcp;
    const popover = connected.popover;

    await shell.getByRole('region', { name: 'Claude Code’s tabs' }).getByRole('button', { name: /Return Request/ }).click();
    const snap = async () => (JSON.parse((await mcp!.call('snapshot', { tab_id: 'a1' })).text) as { content: string }).content;
    const outline = await snap();

    const warm = mcp.call('hover', { tab_id: 'a1', ref: refOf(outline, 'textbox "Full name"') });
    const sc = siteCard(popover);
    await expect(sc).toBeVisible({ timeout: 15_000 });
    await sleep(650);
    await sc.getByRole('button', { name: 'Allow for now', exact: true }).click();
    await expect(sc).toHaveCount(0);
    await warm;
    await sleep(600);
    parkPointer();

    const rec = await startScreenRecording(app, join(outDir, 'pause-takeover.webm'));
    try {
      await sleep(1300);
      await mcp.call('type', { tab_id: 'a1', ref: refOf(outline, 'textbox "Full name"'), text: 'Jordan Taylor' });
      await sleep(1400);

      // User clicks inside the agent's tab -> immediately pauses Claude Code.
      await app.evaluate(({ webContents }) => {
        const c = webContents.getAllWebContents().find((x) => x.getURL().startsWith('https://forms.example/support'))!;
        c.sendInputEvent({ type: 'mouseDown', x: 220, y: 120, button: 'left', clickCount: 1 });
        c.sendInputEvent({ type: 'mouseUp', x: 220, y: 120, button: 'left', clickCount: 1 });
      });
      const pausedBar = shell.getByRole('status').filter({ hasText: 'Paused while you use this tab' });
      await expect(pausedBar).toBeVisible({ timeout: 10_000 });
      await sleep(2800);

      // Hand control back to Claude Code.
      await pausedBar.getByRole('button', { name: 'Let Claude Code continue' }).click();
      await expect(pausedBar).toHaveCount(0);
      await sleep(800);
      await mcp.call('type', { tab_id: 'a1', ref: refOf(outline, 'textbox "Email"'), text: 'jordan@example.com' });
      await sleep(1800);
    } finally {
      await rec.stop();
    }
  } finally {
    await mcp?.close();
    await cleanup();
  }
});

/* ---------- 7. Settings -> Agents: allowed agent, allowed sites, and Remove ---------- */

test('settings-agents', async () => {
  const { app, shell, profile, cleanup } = await launchChord();
  let mcp: ReturnType<typeof relay> | null = null;
  try {
    await waitForAgentsServing(app);
    const connected = await preconnect(app, profile, 'https://shop.example/orders', 'Always allow');
    mcp = connected.mcp;
    const popover = connected.popover;

    const snap = async (tabId: string) => (JSON.parse((await mcp!.call('snapshot', { tab_id: tabId })).text) as { content: string }).content;

    // Grant "Always on this site" for shop.example and forms.example so both appear in Settings -> Agents.
    const hoverShop = mcp.call('hover', { tab_id: 'a1', ref: refOf(await snap('a1'), 'searchbox "Search orders"') });
    let sc = siteCard(popover);
    await expect(sc).toBeVisible({ timeout: 15_000 });
    await sleep(650);
    await sc.getByRole('button', { name: 'Always on this site', exact: true }).click();
    await expect(sc).toHaveCount(0);
    await hoverShop;

    await mcp.call('open_tab', { url: 'https://forms.example/support' });
    const hoverForms = mcp.call('hover', { tab_id: 'a2', ref: refOf(await snap('a2'), 'textbox "Full name"') });
    sc = siteCard(popover);
    await expect(sc).toBeVisible({ timeout: 15_000 });
    await sleep(650);
    await sc.getByRole('button', { name: 'Always on this site', exact: true }).click();
    await expect(sc).toHaveCount(0);
    await hoverForms;

    // Open Settings -> Agents and size/center the Settings window cleanly over Chord.
    await runAction(shell, 'app.settings');
    const settings = await pageWhere(app, isSettings);
    await app.evaluate(({ BaseWindow }) => {
      const win = BaseWindow.getAllWindows().find((w) => w.getTitle() === 'Chord Settings');
      win?.setBounds({ x: 80, y: 24, width: 1120, height: 672 });
    });
    await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Agents' }).click();
    await expect(settings.getByRole('main').getByRole('heading', { level: 1 })).toHaveText('Agents');
    // Flip the persisted toggle on so the switch visibly matches the active connection.
    await settings.evaluate(() => (window as unknown as { chord: { settings: { set(s: unknown): Promise<void> } } }).chord.settings.set({ agentsEnabled: true }));
    await expect(settings.getByRole('switch', { name: 'Let agents connect' })).toBeChecked();
    const sitesGroup = settings.getByRole('group', { name: 'Sites Claude Code can click and type on' });
    await expect(sitesGroup).toContainText('shop.example');
    await expect(sitesGroup).toContainText('forms.example');
    await sleep(500);
    parkPointer();

    const rec = await startScreenRecording(app, join(outDir, 'settings-agents.webm'));
    try {
      await sleep(2000);
      // Scroll smoothly down to the Allowed section if needed so all sites and Remove buttons are centered.
      await settings.evaluate(() => {
        const main = document.querySelector('main');
        if (main) main.scrollTo({ top: main.scrollHeight, behavior: 'smooth' });
      });
      await sleep(2200);

      await sitesGroup.getByRole('button', { name: 'Remove shop.example for Claude Code' }).click();
      await expect(sitesGroup).not.toContainText('shop.example');
      await sleep(1800);

      await sitesGroup.getByRole('button', { name: 'Remove forms.example for Claude Code' }).click();
      await expect(sitesGroup).toContainText('Asks before acting on any site.');
      await sleep(2000);
    } finally {
      await rec.stop();
    }
  } finally {
    await mcp?.close();
    await cleanup();
  }
});

/* ---------- 8. Browser tour: chords in the sidebar, Peek, split view ---------- */

test('tour-chords-peek-split', async () => {
  const { app, shell, windowId, cleanup } = await launchChord();
  try {
    // Keep Personal on Chord's default theme; add Work and Reading chords so chord switching is vivid.
    const { state } = await shell.evaluate(() => (window as unknown as ChordGlobal).chord.state.snapshot());
    const personalId = state.windows[windowId]!.activeChordId;

    await dispatch(shell, {
      t: 'chord.create',
      windowId,
      name: 'Work',
      icon: '◆',
      theme: { stops: [{ l: 0.72, c: 0.1, h: 165 }, { l: 0.72, c: 0.11, h: 235 }], grain: 0.2, appearance: 'auto' },
    });
    await dispatch(shell, { t: 'tab.open', windowId, url: 'https://app.example/workspace', background: false, pinned: true });
    await dispatch(shell, { t: 'tab.open', windowId, url: 'https://guide.example/shortcuts', background: true });
    const { state: s2 } = await shell.evaluate(() => (window as unknown as ChordGlobal).chord.state.snapshot());
    const workId = s2.windows[windowId]!.activeChordId;

    await dispatch(shell, {
      t: 'chord.create',
      windowId,
      name: 'Reading',
      icon: '♪',
      theme: { stops: [{ l: 0.72, c: 0.13, h: 85 }, { l: 0.72, c: 0.15, h: 55 }], grain: 0.2, appearance: 'auto' },
    });
    await dispatch(shell, { t: 'tab.open', windowId, url: 'https://notes.example/architecture', background: false });

    // Switch back to Personal and activate the pinned Docs tab (links out of pinned tabs open in Peek).
    await dispatch(shell, { t: 'chord.activate', windowId, chordId: personalId });
    const docsTabId = await shell.evaluate(async () => {
      const { state: st } = await (window as unknown as ChordGlobal).chord.state.snapshot();
      const tab = Object.values(st.nodes)
        .flatMap((b) => Object.values(b))
        .find((n) => n.kind === 'tab' && n.url === 'https://docs.example/');
      return tab!.id;
    });
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: docsTabId });
    await waitPagesLoaded(app);
    await shell.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    parkPointer();
    await sleep(600);

    const rec = await startScreenRecording(app, join(outDir, 'tour-chords-peek-split.webm'));
    try {
      // 1. Personal chord (default theme)
      await sleep(1800);

      // 2. Switch to Work chord (sidebar smoothly re-tints)
      await dispatch(shell, { t: 'chord.activate', windowId, chordId: workId });
      await sleep(2200);

      // 3. Switch back to Personal chord
      await dispatch(shell, { t: 'chord.activate', windowId, chordId: personalId });
      await sleep(1600);

      // 4. Click external link on pinned Docs tab -> opens Peek overlay
      await clickLink(app, 'https://docs.example/', '#peek-link');
      const overlay = await pageWhere(app, isOverlay);
      const peek = overlay.getByRole('dialog', { name: /^Peek/ });
      await expect(peek).toBeVisible({ timeout: 15_000 });
      await waitPagesLoaded(app);
      await sleep(2600);

      // Close Peek
      await peek.getByRole('button', { name: 'Close Peek' }).click();
      await expect(peek).toBeHidden();
      await sleep(1200);

      // 5. Split view: open Keyboard Shortcuts beside Chord Handbook
      await dispatch(shell, { t: 'split.add', windowId, withId: docsTabId, url: 'https://guide.example/shortcuts' });
      await waitPagesLoaded(app);
      await sleep(3000);
    } finally {
      await rec.stop();
    }
  } finally {
    await cleanup();
  }
});

/* ---------- 9. B-roll: Passwords (save with passphrase, autofill menu, vault & lock) ---------- */

test('broll-passwords', async () => {
  const isMenu = (url: string) => isPopover(url) && url.endsWith('#menu');
  const isCards = (url: string) => isPopover(url) && !url.includes('#');
  const { app, shell, cleanup } = await launchChord(
    'https://login.example/signin',
    { CHORD_E2E_NO_KEYRING: '1', CHORD_AGENTS: '0' },
    { keepHomeActive: true },
  );
  try {
    let page = await pageWhere(app, (u) => u.startsWith('https://login.example/signin'));
    const popover = await pageWhere(app, isCards);
    await sleep(500);
    parkPointer();

    const rec = await startScreenRecording(app, join(outDir, 'broll-passwords.webm'));
    try {
      await sleep(1200);
      await page.locator('#u').click();
      await page.locator('#u').pressSequentially('jordan@example.com', { delay: 35 });
      await sleep(300);
      await page.locator('#p').click();
      await page.locator('#p').pressSequentially('Maple-River-4821!', { delay: 35 });
      await sleep(500);
      await page.locator('#go').click();
      await page.waitForURL('https://login.example/session');

      const saveCard = popover.getByRole('dialog', { name: 'Save this password for login.example?' });
      await expect(saveCard).toBeVisible({ timeout: 15_000 });
      await sleep(1800);
      await saveCard.getByLabel('Passphrase', { exact: true }).fill('correct horse battery staple');
      await saveCard.getByLabel('Again').fill('correct horse battery staple');
      await sleep(900);
      await saveCard.getByRole('button', { name: 'Save' }).click();
      await expect(saveCard).toHaveCount(0);
      await expect(shell.getByText('Saved. It’s in Settings → Passwords.')).toBeVisible();
      await sleep(1400);

      // Revisit sign-in page and show the autofill dropdown menu under the field.
      page = await pageWhere(app, (u) => u.startsWith('https://login.example/'));
      await page.goto('https://login.example/signin');
      await waitPagesLoaded(app);
      await sleep(500);
      await page.locator('#u').click();
      const menuPage = await pageWhere(app, isMenu);
      const menu = menuPage.getByRole('listbox', { name: 'Passwords for login.example' });
      await expect(menu).toBeVisible({ timeout: 10_000 });
      await sleep(2000);
      await menu.getByRole('option', { name: 'jordan@example.com' }).click();
      await expect(page.locator('#p')).toHaveValue('Maple-River-4821!');
      await sleep(1400);

      // Open Settings -> Passwords, inspect the vault entry, and lock the vault.
      await runAction(shell, 'app.settings');
      const settings = await pageWhere(app, isSettings);
      await app.evaluate(({ BaseWindow }) => {
        const win = BaseWindow.getAllWindows().find((w) => w.getTitle() === 'Chord Settings');
        win?.setBounds({ x: 80, y: 24, width: 1120, height: 672 });
      });
      await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Passwords' }).click();
      const main = settings.getByRole('main');
      const row = main.getByRole('list', { name: 'Saved passwords' }).getByRole('button', { name: /login\.example/ });
      await expect(row).toBeVisible({ timeout: 10_000 });
      await sleep(1200);
      await row.click();
      await expect(main.getByRole('img', { name: 'Password hidden' })).toBeVisible();
      await sleep(2000);
      await main.getByRole('button', { name: 'Lock now' }).click();
      await expect(main.getByText('Your passwords are locked.')).toBeVisible();
      await sleep(2200);
    } finally {
      await rec.stop();
    }
  } finally {
    await cleanup();
  }
});

/* ---------- 10. B-roll: Assistant side panel (fake-claude.mjs E2E fake, zero real models) ---------- */

test('broll-assistant', async () => {
  const fakeClaude = resolve(appDir, 'test/e2e/fake-claude.mjs');
  const claudeConfig = mkdtempSync(join(tmpdir(), 'chord-video-claude-'));
  const { app, shell, cleanup } = await launchChord(
    'https://notes.example/architecture',
    {
      CHORD_AGENTS: '0',
      CHORD_ASSISTANT_CLAUDE: fakeClaude,
      CHORD_ASSISTANT_CODEX: join(claudeConfig, 'no-codex'),
      CLAUDE_CONFIG_DIR: claudeConfig,
    },
    { keepHomeActive: true },
  );
  try {
    // Complete one-time Assistant setup before recording so the panel opens cleanly to chat.
    await runAction(shell, 'assistant.toggle');
    const panel = shell.getByRole('complementary', { name: 'Assistant' });
    await expect(panel).toBeVisible();
    await panel.getByRole('button', { name: 'Use this' }).first().click();
    await panel.getByRole('button', { name: 'Got it' }).click();
    await expect(panel.getByRole('textbox', { name: 'Message' })).toBeVisible();
    await runAction(shell, 'assistant.toggle');
    await expect(panel).toHaveCount(0);
    await sleep(600);
    parkPointer();

    const rec = await startScreenRecording(app, join(outDir, 'broll-assistant.webm'));
    try {
      await sleep(1400);
      // Open the Assistant side panel cleanly.
      await runAction(shell, 'assistant.toggle');
      await expect(panel).toBeVisible();
      await sleep(1600);

      // Show the reading-scope permission ladder.
      const readsBtn = panel.getByRole('button', { name: /^(Reads |Asks before reading)/ });
      await readsBtn.click();
      const ladder = panel.getByRole('menu', { name: 'What it can read' });
      await expect(ladder).toBeVisible();
      await sleep(2600);
      await shell.keyboard.press('Escape');
      await expect(ladder).toHaveCount(0);
      await sleep(800);

      // Ask the fake local Claude to summarize the current tab (reads via MCP + cites source).
      const input = panel.getByRole('textbox', { name: 'Message' });
      await input.click();
      await input.pressSequentially('Summarize this page', { delay: 45 });
      await input.press('Enter');
      await expect(panel.getByText('Here is the gist.')).toBeVisible({ timeout: 15_000 });
      await expect(panel.getByRole('button', { name: /^Source 1:/ })).toBeVisible();
      await sleep(2800);

      // Ask to list tabs -> triggers the inline permission card ("Asking permission").
      await input.click();
      await input.pressSequentially('List my tabs', { delay: 45 });
      await input.press('Enter');
      const askCard = panel.getByRole('group', { name: 'Asking permission' });
      await expect(askCard).toBeVisible({ timeout: 15_000 });
      await sleep(2400);
      await askCard.getByRole('button', { name: 'Allow for this chat' }).click();
      await expect(panel.getByText(/I can see \d+ tabs\./)).toBeVisible({ timeout: 15_000 });
      await sleep(2400);

      // Close the Assistant side panel cleanly.
      await runAction(shell, 'assistant.toggle');
      await expect(panel).toHaveCount(0);
      await sleep(1600);
    } finally {
      await rec.stop();
    }
  } finally {
    await cleanup();
    rmSync(claudeConfig, { recursive: true, force: true });
  }
});

/* ---------- 11. B-roll: Extensions shelf, popup, Settings -> Extensions & Privacy (EasyList) ---------- */

test('broll-extensions', async () => {
  const extensionFixture = resolve(appDir, 'test/fixtures/extension');
  const FIXTURE_ID = 'ofclpclncfjjgjdhlgdfpcfolkjfpiag';
  const isPopup = (url: string) => url === `chrome-extension://${FIXTURE_ID}/popup.html`;

  const { app, shell, cleanup } = await launchChord(
    'https://guide.example/shortcuts',
    { CHORD_AGENTS: '0', CHORD_LOAD_EXTENSION: extensionFixture },
  );
  try {
    const shelf = shell.locator('[data-placement="sidebar"]');
    const extBtn = shelf.getByRole('button', { name: 'Chord Test, 7' });
    await expect(extBtn).toBeVisible({ timeout: 20_000 });
    await sleep(600);
    parkPointer();

    const rec = await startScreenRecording(app, join(outDir, 'broll-extensions.webm'));
    try {
      await sleep(1800);

      // Click the pinned extension button in the sidebar shelf -> opens its Chrome extension popup.
      await extBtn.click();
      const popup = await pageWhere(app, isPopup);
      await expect(popup.locator('#hello')).toBeVisible();
      await sleep(2800);
      await popup.locator('#close').click();
      await expect.poll(() => app.windows().some((p) => isPopup(p.url()))).toBe(false);
      await sleep(1200);

      // Open the puzzle-piece Extensions popover from the shelf.
      const overlay = await pageWhere(app, isOverlay);
      await shelf.getByRole('button', { name: 'Extensions', exact: true }).click();
      const list = overlay.getByRole('dialog', { name: 'Extensions' });
      await expect(list).toBeVisible();
      await sleep(2400);
      await overlay.keyboard.press('Escape');
      await expect(list).toHaveCount(0);
      await sleep(900);

      // Open Settings -> Extensions, then Settings -> Privacy (EasyList & EasyPrivacy ad blocking).
      await runAction(shell, 'app.settings');
      const settings = await pageWhere(app, isSettings);
      await app.evaluate(({ BaseWindow }) => {
        const win = BaseWindow.getAllWindows().find((w) => w.getTitle() === 'Chord Settings');
        win?.setBounds({ x: 80, y: 24, width: 1120, height: 672 });
      });
      await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Extensions' }).click();
      await expect(settings.getByRole('listitem', { name: 'Chord Test Extension' })).toBeVisible();
      await sleep(3600);

      await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Privacy' }).click();
      await expect(settings.getByRole('main').getByRole('heading', { level: 1 })).toHaveText('Privacy');
      await sleep(4200);
    } finally {
      await rec.stop();
    }
  } finally {
    await cleanup();
  }
});
