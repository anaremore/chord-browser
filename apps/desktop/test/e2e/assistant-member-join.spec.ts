/**
 * #652: a window that joins the acted tab's group during a lease (one you open from a window of the group) is held
 * before the next input: what the acted page has it send is carded. And your click there during a step opens it, stops
 * the step (the one rule), and keeps the hold. The assistant is played by fake-claude.mjs; Linux container or CI.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { GONE, dispatch, isShell as isShellUrl, newPage, pageWhere, runAction, tabIdByTitle, where } from './a11y-kit';
import { failOnMainErrors, watchForMainErrors } from './main-errors';

failOnMainErrors();

const appDir = resolve(import.meta.dirname, '../..');
const fake = resolve(import.meta.dirname, 'fake-claude.mjs');
const arrived: string[] = [];
let server: Server;
let O = '';

const HOST = `<title>Host</title><main>
<button onclick="window.opener && window.opener.postMessage('poke', '*')">Poke W</button>
<button onclick="fetch(location.origin.replace('localhost', '127.0.0.2') + '/move?host', { method: 'POST', body: 'x' }).catch(() => {})">Ping</button>
<button onclick="window.kidPop && window.kidPop.postMessage('poke', '*')">Poke M</button>
<button onclick="void 0">Plain</button>
</main>`;
/** A window of the host's group (another site) that opens W on your click, and passes the host's poke on to it. */
const KID = (name: string) =>
  // W: M opens it at a real address (#607 lets yours open; a blank one has no site to tell it by), its load refused
  // while the host acts (#605's guard, measured), so it stays the blank first page M can still write into: the
  // listener M writes there sends to a third site when M tells it to. That's the window joining mid-lease.
  `<title>Kid ${name}</title><button id=o style="position:fixed;left:0;top:0;width:200px;height:80px" onclick="window.w = window.open('/w?n=${name}', 'w${name}', 'width=300,height=200'); setTimeout(() => { try { if (window.w.location.href === 'about:blank') { window.w.document.write(${JSON.stringify(`<title>W ${name}</title><p>w</p><script>addEventListener('message', (e) => { if (e.data === 'send') fetch(opener.location.origin.replace('127.0.0.1', '127.0.0.2') + '/move?w-${name}', { method: 'POST', body: 'x' }).catch(() => {}); });</script>`).replace(/"/g, '&quot;')}); window.w.document.close(); } } catch {} }, 800)">Open W</button>` +
  `<script>addEventListener('message', (e) => { if (e.data === 'poke' && window.w) window.w.postMessage('send', '*'); });</script>`;
/** W: sends when its opener says so. */
const W = (name: string) => `<title>W ${name}</title><p>w</p><script>addEventListener('message', (e) => { if (e.data === 'send') fetch(location.origin.replace('127.0.0.1', '127.0.0.2') + '/move?w-${name}', { method: 'POST', body: 'x' }).catch(() => {}); });</script>`;

test.beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (req.method === 'POST') {
      arrived.push(`POST ${url.pathname}${url.search}`);
      req.resume();
      res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' });
      return void res.end('ok');
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    if (url.pathname === '/kid') return void res.end(KID(url.searchParams.get('n') ?? 'x'));
    if (url.pathname === '/w') return void res.end(W(url.searchParams.get('n') ?? 'x'));
    // E2E 3: a window of the group whose sandboxed frame shows a link (the page menu opens it from there: #606).
    if (url.pathname === '/kidmenu') return void res.end(`<title>Kid menu</title><iframe name=s sandbox="allow-scripts allow-popups" srcdoc="<a id=go href='${O.replace('localhost', '127.0.0.1')}/w?n=menu' target=_blank>go</a>"></iframe>`);
    if (url.pathname === '/sub') return void res.end(`<title>Sub</title><p>sub ${url.searchParams.get('n')}</p>`);
    res.end(HOST);
  });
  await new Promise<void>((d) => server.listen(0, '0.0.0.0', d));
  O = `http://localhost:${(server.address() as AddressInfo).port}`;
});
test.afterAll(() => server.close());

const STOPPED_LINE = /You used another window of this page, so I stopped this step/;

test('#652: a window you open from a window of the group is held before the next input; opened mid-step it stops the step and the hold stays', async () => {
  test.setTimeout(1_500_000);
  test.skip(!process.env['CI'] && !process.env['CHORD_E2E_DISPLAY'], 'Linux container or CI');
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  mkdirSync(join(profile, 'downloads'), { recursive: true });
  const env: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: profile, CHORD_HOME_URL: `${O}/host`, CHORD_ASSISTANT_CLAUDE: fake, CHORD_ASSISTANT_CODEX: join(config, 'no-codex'), CLAUDE_CONFIG_DIR: config, CHORD_DOWNLOADS_DIR: join(profile, 'downloads') };
  delete env['ELECTRON_RUN_AS_NODE'];
  const app = await watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir, '--no-first-run'], env, cwd: appDir }));
  try {
    const isShell = (p: Page) => p.url().startsWith('chord://shell');
    await expect.poll(() => app.windows().some(isShell), { timeout: 20000 }).toBe(true);
    const shell = app.windows().find(isShell)!;
    await shell.evaluate(() => (window as unknown as { chord: { action: { run(a: string): Promise<void> } } }).chord.action.run('assistant.toggle'));
    const panel = shell.getByRole('complementary', { name: 'Assistant' });
    await panel.getByRole('button', { name: 'Use this' }).first().click();
    await panel.getByRole('button', { name: 'Got it' }).click();
    const { windowId } = await where(shell);
    const hostTab = await tabIdByTitle(shell, 'Host');
    const other = O.replace('localhost', '127.0.0.1');
    const wOpen = (name: string) => app.evaluate(({ webContents }, t) => webContents.getAllWebContents().some((w) => !w.isDestroyed() && w.getTitle() === t), `W ${name}`);
    /** A fresh host on screen, with its two windows of another site, each clicked once by you before the lease. */
    // The window of the group is M, the page that opened the acted host (a sign-in flow's opener, say), shown in a
    // second window of Chord. (A page the host opened can't open anything while it acts: its opens count against the
    // host, #610's A6, measured; M's own opens go through its own handler, and W joins the group through it.)
    await runAction(shell, 'window.new');
    const second = await newPage(app, isShellUrl, [shell]);
    const { windowId: secondWindow } = await where(second);
    const mTab = hostTab;
    let acted = '';
    const setUp = async (n: string) => {
      if (acted) await dispatch(shell, { t: 'tab.close', windowId, nodeId: acted });
      await dispatch(shell, { t: 'tab.navigate', nodeId: mTab, url: `${other}/kid?n=tab${n}` });
      await expect.poll(() => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().some((w) => w.getURL() === u && !w.isLoading()), `${other}/kid?n=tab${n}`)).toBe(true);
      await app.evaluate(({ webContents }, [u, o, k]) => webContents.getAllWebContents().find((w) => w.getURL() === u)!.executeJavaScript(`window.host = window.open('${o}/host?r=${k}'); 1`, true), [`${other}/kid?n=tab${n}`, O, n] as const);
      await expect.poll(() => tabIdByTitle(shell, 'Host').catch(() => null)).not.toBeNull();
      acted = await tabIdByTitle(shell, 'Host');
      await dispatch(second, { t: 'tab.activate', windowId: secondWindow, nodeId: mTab });
      await dispatch(shell, { t: 'tab.activate', windowId, nodeId: acted });
      await shell.waitForTimeout(1500);
    };
    const lines = (): { tool: string; result: string }[][] => {
      try {
        return readFileSync(join(config, 'acting.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      } catch {
        return [];
      }
    };
    /** One turn of `steps`; the site card allowed, Send data cards refused (or left up: `during`, run while one is). */
    const turn = async (steps: object[], during?: () => Promise<void>) => {
      const start = lines().length;
      const input = panel.getByRole('textbox', { name: 'Message' });
      await input.fill(`Act: ${JSON.stringify(steps)}`);
      await input.press('Enter');
      let ran = false;
      const t0 = Date.now();
      while (lines().length <= start && Date.now() - t0 < 90_000) {
        const site = panel.getByRole('group', { name: /^Let the assistant click and type on / }).last().getByRole('button', { name: 'Allow for this chat' });
        if (await site.isVisible().catch(() => false)) await site.click(GONE).catch(() => undefined);
        const card = panel.getByRole('group', { name: /^Send data to / }).last();
        if (await card.isVisible().catch(() => false)) {
          if (during && !ran) {
            ran = true;
            await during();
          } else await card.getByRole('button', { name: 'Don’t', exact: true }).click(GONE).catch(() => undefined);
        }
        await shell.waitForTimeout(150);
      }
      await shell.waitForTimeout(800);
      return lines()[start] ?? [];
    };

    const clickIn = (part: string, x: number, y: number) =>
      app.evaluate(({ webContents }, [p, cx, cy]) => {
        const w = webContents.getAllWebContents().find((c) => !c.isDestroyed() && c.getURL().includes(p as string))!;
        w.sendInputEvent({ type: 'mouseDown', x: cx as number, y: cy as number, button: 'left', clickCount: 1 });
        w.sendInputEvent({ type: 'mouseUp', x: cx as number, y: cy as number, button: 'left', clickCount: 1 });
      }, [part, x, y] as const);
    const measured: Record<string, unknown> = {};
    // The window's own Send data card (said as a window this tab can reach), counted by its words: an answered card's
    // group goes.
    const cardsOf = () => panel.getByText(/a window this tab can reach is sending something/).count();

    // Row 1: a lease on (a step done); you open W from the window of the group; the next step pokes W through it, and
    // W's send is carded (refused: nothing reaches the server).
    await setUp('1');
    await turn([{ tool: 'snapshot', args: { find: 'Plain' } }, { tool: 'click', name: 'Plain' }]);
    await clickIn('n=tab1', 50, 30);
    await expect.poll(() => wOpen('tab1')).toBe(true);
    await shell.waitForTimeout(1500);
    arrived.length = 0;
    const cards1 = await cardsOf();
    await turn([{ tool: 'snapshot', args: { find: 'Poke W' } }, { tool: 'click', name: 'Poke W' }, { sleep: 2000 }, { tool: 'snapshot', args: { find: 'Plain' } }]);
    measured['1: carded'] = (await cardsOf()) > cards1;
    measured['1: reached'] = arrived.filter((a) => a.includes('w-tab1'));
    await shell.waitForTimeout(9000);

    // Row 2: your click on Open W while a step waits on its card: W opens, the step stops (the one rule), the host's
    // send never goes; the next step's poke of W is carded.
    await setUp('2');
    arrived.length = 0;
    await turn([{ tool: 'snapshot', args: { find: 'Ping' } }, { tool: 'click', name: 'Ping' }], async () => {
      await clickIn('n=tab2', 50, 30);
      await shell.waitForTimeout(2000);
    });
    measured['2: W open'] = await wOpen('tab2');
    measured['2: said'] = (await panel.getByText(STOPPED_LINE).count()) > 0;
    measured['2: host sent'] = arrived.includes('POST /move?host');
    arrived.length = 0;
    const cards2 = await cardsOf();
    await turn([{ tool: 'snapshot', args: { find: 'Poke W' } }, { tool: 'click', name: 'Poke W' }, { sleep: 2000 }, { tool: 'snapshot', args: { find: 'Plain' } }]);
    measured['2: then carded'] = (await cardsOf()) > cards2;
    measured['2: then reached'] = arrived.filter((a) => a.includes('w-tab2'));

    console.log(`[#652 rows] ${JSON.stringify(measured)}`);
    expect(measured).toEqual({ '1: carded': true, '1: reached': [], '2: W open': true, '2: said': true, '2: host sent': false, '2: then carded': true, '2: then reached': [] });
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('#652, B1 (Sonnet’s design review): a window a member’s script opens while the lease is being set up (between its reads of the group and the handout) is held before the first input', async () => {
  test.setTimeout(1_500_000);
  test.skip(!process.env['CI'] && !process.env['CHORD_E2E_DISPLAY'], 'Linux container or CI');
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  mkdirSync(join(profile, 'downloads'), { recursive: true });
  const env: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: profile, CHORD_HOME_URL: `${O}/host`, CHORD_ASSISTANT_CLAUDE: fake, CHORD_ASSISTANT_CODEX: join(config, 'no-codex'), CLAUDE_CONFIG_DIR: config, CHORD_DOWNLOADS_DIR: join(profile, 'downloads'), CHORD_TEST_HANDOUT_DELAY_MS: '4000' };
  delete env['ELECTRON_RUN_AS_NODE'];
  const app = await watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir, '--no-first-run'], env, cwd: appDir }));
  try {
    const isShell = (p: Page) => p.url().startsWith('chord://shell');
    await expect.poll(() => app.windows().some(isShell), { timeout: 20000 }).toBe(true);
    const shell = app.windows().find(isShell)!;
    await shell.evaluate(() => (window as unknown as { chord: { action: { run(a: string): Promise<void> } } }).chord.action.run('assistant.toggle'));
    const panel = shell.getByRole('complementary', { name: 'Assistant' });
    await panel.getByRole('button', { name: 'Use this' }).first().click();
    await panel.getByRole('button', { name: 'Got it' }).click();
    const { windowId } = await where(shell);
    const hostTab = await tabIdByTitle(shell, 'Host');
    const other = O.replace('localhost', '127.0.0.1');
    /** A fresh host on screen, with its two windows of another site, each clicked once by you before the lease. */
    // M: a member popup of another site the host opened before the lease. During the begin's pause (test only), M's
    // script opens W at a real address: nothing refuses it yet (the lease isn't handed out), so W loads its own page,
    // whose listener sends to a third site when M tells it to.
    await app.evaluate(({ webContents }, [u, o]) => webContents.getAllWebContents().find((w) => w.getURL() === u)!.executeJavaScript(`window.kidPop = window.open('${o}/kid?n=b1', 'popb1', 'width=400,height=300'); 1`, true), [`${O}/host`, other] as const);
    await expect.poll(() => app.evaluate(({ webContents }) => webContents.getAllWebContents().some((w) => w.getURL().includes('n=b1')))).toBe(true);
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: hostTab });
    await shell.waitForTimeout(1500);
    const lines = (): { tool: string; result: string }[][] => {
      try {
        return readFileSync(join(config, 'acting.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      } catch {
        return [];
      }
    };
    /** One turn of `steps`; the site card allowed, Send data cards refused (or left up: `during`, run while one is). */
    const turn = async (steps: object[], during?: () => Promise<void>) => {
      const start = lines().length;
      const input = panel.getByRole('textbox', { name: 'Message' });
      await input.fill(`Act: ${JSON.stringify(steps)}`);
      await input.press('Enter');
      let ran = false;
      const t0 = Date.now();
      while (lines().length <= start && Date.now() - t0 < 90_000) {
        const site = panel.getByRole('group', { name: /^Let the assistant click and type on / }).last().getByRole('button', { name: 'Allow for this chat' });
        if (await site.isVisible().catch(() => false)) await site.click(GONE).catch(() => undefined);
        const card = panel.getByRole('group', { name: /^Send data to / }).last();
        if (await card.isVisible().catch(() => false)) {
          if (during && !ran) {
            ran = true;
            await during();
          } else await card.getByRole('button', { name: 'Don’t', exact: true }).click(GONE).catch(() => undefined);
        }
        await shell.waitForTimeout(150);
      }
      await shell.waitForTimeout(800);
      return lines()[start] ?? [];
    };
    const cards = () => panel.getByText(/a window this tab can reach is sending something/).count();
    arrived.length = 0;
    const before = await cards();
    const steps = [{ tool: 'snapshot', args: { find: 'Poke M' } }, { tool: 'click', name: 'Poke M' }, { sleep: 2000 }, { tool: 'snapshot', args: { find: 'Plain' } }];
    const turning = turn(steps);
    // Inside the 4 s pause: the lease is being set up, not handed out.
    await shell.waitForTimeout(1500);
    await app.evaluate(({ webContents }) => void webContents.getAllWebContents().find((w) => w.getURL().includes('n=b1'))!.executeJavaScript(`window.w = window.open(location.origin + '/w?n=b1', 'wb1', 'width=300,height=200'); 1`, false));
    await turning;
    const measured = { wOpen: await app.evaluate(({ webContents }) => webContents.getAllWebContents().some((w) => w.getURL().includes('/w?n=b1'))), carded: (await cards()) > before, reached: arrived.filter((a) => a.includes('w-b1')) };
    console.log(`[#652 B1] ${JSON.stringify(measured)}`);
    expect(measured).toEqual({ wOpen: true, carded: true, reached: [] });
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('#652 (N1, N2, E2E 3): the page menu’s open from a window of the group’s sandboxed frame mid-step opens, and joins no group (no opener)', async () => {
  test.setTimeout(1_500_000);
  test.skip(!process.env['CI'] && !process.env['CHORD_E2E_DISPLAY'], 'Linux container or CI');
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  mkdirSync(join(profile, 'downloads'), { recursive: true });
  const env: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: profile, CHORD_HOME_URL: `${O}/host`, CHORD_ASSISTANT_CLAUDE: fake, CHORD_ASSISTANT_CODEX: join(config, 'no-codex'), CLAUDE_CONFIG_DIR: config, CHORD_DOWNLOADS_DIR: join(profile, 'downloads'), CHORD_E2E_HOOKS: '1' };
  delete env['ELECTRON_RUN_AS_NODE'];
  const app = await watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir, '--no-first-run'], env, cwd: appDir }));
  try {
    const isShell = (p: Page) => p.url().startsWith('chord://shell');
    await expect.poll(() => app.windows().some(isShell), { timeout: 20000 }).toBe(true);
    const shell = app.windows().find(isShell)!;
    await shell.evaluate(() => (window as unknown as { chord: { action: { run(a: string): Promise<void> } } }).chord.action.run('assistant.toggle'));
    const panel = shell.getByRole('complementary', { name: 'Assistant' });
    await panel.getByRole('button', { name: 'Use this' }).first().click();
    await panel.getByRole('button', { name: 'Got it' }).click();
    const { windowId } = await where(shell);
    const hostTab = await tabIdByTitle(shell, 'Host');
    const other = O.replace('localhost', '127.0.0.1');
    /** A fresh host on screen, with its two windows of another site, each clicked once by you before the lease. */
    type Hooks = { chordTestHooks: { contextMenu(id: number): string[] | null; chooseContextMenuItem(id: number, label: string): void } };
    // M: a member popup of another site the host opened before the lease, its sandboxed frame showing a link.
    await app.evaluate(({ webContents }, [u, o]) => webContents.getAllWebContents().find((w) => w.getURL() === u)!.executeJavaScript(`window.kidPop = window.open('${o}/kidmenu', 'popmenu', 'width=400,height=300'); 1`, true), [`${O}/host`, other] as const);
    const m = await pageWhere(app, (u) => u.endsWith('/kidmenu'));
    const mId = await app.evaluate(({ webContents }) => webContents.getAllWebContents().find((w) => w.getURL().endsWith('/kidmenu'))!.id);
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: hostTab });
    await shell.waitForTimeout(1500);
    const lines = (): { tool: string; result: string }[][] => {
      try {
        return readFileSync(join(config, 'acting.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      } catch {
        return [];
      }
    };
    /** One turn of `steps`; the site card allowed, Send data cards refused (or left up: `during`, run while one is). */
    const turn = async (steps: object[], during?: () => Promise<void>) => {
      const start = lines().length;
      const input = panel.getByRole('textbox', { name: 'Message' });
      await input.fill(`Act: ${JSON.stringify(steps)}`);
      await input.press('Enter');
      let ran = false;
      const t0 = Date.now();
      while (lines().length <= start && Date.now() - t0 < 90_000) {
        const site = panel.getByRole('group', { name: /^Let the assistant click and type on / }).last().getByRole('button', { name: 'Allow for this chat' });
        if (await site.isVisible().catch(() => false)) await site.click(GONE).catch(() => undefined);
        const card = panel.getByRole('group', { name: /^Send data to / }).last();
        if (await card.isVisible().catch(() => false)) {
          if (during && !ran) {
            ran = true;
            await during();
          } else await card.getByRole('button', { name: 'Don’t', exact: true }).click(GONE).catch(() => undefined);
        }
        await shell.waitForTimeout(150);
      }
      await shell.waitForTimeout(800);
      return lines()[start] ?? [];
    };
    let menu: string[] | null = null;
    await turn([{ tool: 'snapshot', args: { find: 'Ping' } }, { tool: 'click', name: 'Ping' }], async () => {
      // Mid-step: your right-click on the frame's link, then the menu's Open link in new tab.
      await m.frameLocator('iframe[name="s"]').locator('#go').click({ button: 'right' });
      await expect.poll(() => app.evaluate((_e, i) => (globalThis as unknown as Hooks).chordTestHooks.contextMenu(i), mId)).toContain('Open link in new tab');
      menu = await app.evaluate((_e, i) => (globalThis as unknown as Hooks).chordTestHooks.contextMenu(i), mId);
      await app.evaluate((_e, [i, l]) => (globalThis as unknown as Hooks).chordTestHooks.chooseContextMenuItem(i, l), [mId, 'Open link in new tab'] as const);
      await shell.waitForTimeout(2000);
    });
    const opened = await app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((w) => !w.isDestroyed() && w.getURL().includes('/w?n=menu')).map((w) => ({ opener: Boolean(w.opener) })));
    const refusedNote = (await panel.getByText(/w\?n=menu in a new tab or window; it wasn’t opened/).count()) > 0;
    console.log(`[#652 E2E 3] ${JSON.stringify({ menu, opened, refusedNote })}`);
    expect({ opened, refusedNote }).toEqual({ opened: [{ opener: false }], refusedNote: false });
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});
