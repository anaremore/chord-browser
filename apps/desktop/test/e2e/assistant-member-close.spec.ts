/**
 * #635: a window of the acted tab's group closing itself while the assistant acts is held as the tab's own close is
 * (#624): left open, said in the chat as that window's, what it sends as it goes held. After the tail its own close
 * goes. And the one rule (#635 with #652): your click in such a window mid-step lets its own action go (its Close
 * closes it), stops the step with the chat saying so, and keeps the hold. The assistant is played by fake-claude.mjs;
 * Linux container or CI.
 *
 * The host (localhost) opens, before the lease, a tab and a popup window of another site (127.0.0.1), each given a
 * click of yours (so its close can be held: Chromium keeps no cancel without one).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { GONE, dispatch, tabIdByTitle, where } from './a11y-kit';
import { failOnMainErrors, watchForMainErrors } from './main-errors';

failOnMainErrors();

const appDir = resolve(import.meta.dirname, '../..');
const fake = resolve(import.meta.dirname, 'fake-claude.mjs');
const arrived: string[] = [];
let server: Server;
let O = '';

const HOST = `<title>Host</title><main>
<button onclick="for (const k of [window.kidTab, window.kidPop]) { try { k && k.postMessage('close', '*'); } catch {} }">Close kids</button>
<button onclick="fetch(location.origin.replace('localhost', '127.0.0.2') + '/move?host', { method: 'POST', body: 'x' }).catch(() => {})">Ping</button>
<button onclick="window.kidPop && window.kidPop.postMessage('frame', '*')">Kid frame</button>
<button onclick="window.kidPop && window.kidPop.postMessage('self', '*')">Kid self</button>
<button onclick="void 0">Plain</button>
</main>`;
const KID = (name: string) =>
  `<title>Kid ${name}</title><button id=c style="position:fixed;left:0;top:0;width:200px;height:80px" onclick="window.close()">Close me</button>` +
  // #664 r1: a close your click sets off a task later (only closeRelease lets it go); and a spot that does nothing.
  // #664 r2 (probe R): a close 4 s after your click (an OAuth popup finishing).
  `<button id=s style="position:fixed;left:0;top:80px;width:200px;height:20px" onclick="setTimeout(() => window.close(), 4000)">Slow</button>` +
  `<button id=l style="position:fixed;left:200px;top:0;width:150px;height:80px" onclick="setTimeout(() => { window.close(); fetch('/move?kid-${name}-later', { method: 'POST', body: 'x', keepalive: true }).catch(() => {}); }, 300)">Later</button>` +
  // Row 9: a frame of its own site (in its process), which it can send elsewhere.
  `<iframe id=sub src="/sub?n=${name}" style="position:fixed;top:100px"></iframe>` +
  `<script>addEventListener('message', (e) => {` +
  ` if (e.data === 'frame') return void (document.getElementById('sub').contentWindow.location = '/sub?n=${name}-moved');` +
  ` if (e.data === 'self') return void (location.href = '/kid?n=${name}-self');` +
  ` if (e.data !== 'close') return; window.close(); fetch('/move?kid-${name}', { method: 'POST', body: 'x', keepalive: true }).catch(() => {}); });</script>`;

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
    if (url.pathname === '/sub') return void res.end(`<title>Sub</title><p>sub ${url.searchParams.get('n')}</p>`);
    res.end(HOST);
  });
  await new Promise<void>((d) => server.listen(0, '0.0.0.0', d));
  O = `http://localhost:${(server.address() as AddressInfo).port}`;
});
test.afterAll(() => server.close());

const HELD_NOTE = /A window of this page tried to close itself while the assistant acted; Chord kept it open/;
const STOPPED_LINE = /You used another window of this page, so I stopped this step/;

test('#635: a window of the group closing itself while the assistant acts: held, said, its sends held; after the tail it goes; your click there mid-step goes and stops the step, the hold kept', async () => {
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
    const alive = (part: string) => app.evaluate(({ webContents }, p) => webContents.getAllWebContents().some((w) => !w.isDestroyed() && w.getURL().includes(p)), part);
    /** A fresh host on screen, with its two windows of another site, each clicked once by you before the lease. */
    const setUp = async (n: string, clicked = true) => {
      await dispatch(shell, { t: 'tab.navigate', nodeId: hostTab, url: `${O}/host` });
      await expect.poll(() => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().some((w) => w.getURL() === u && !w.isLoading()), `${O}/host`)).toBe(true);
      await app.evaluate(({ webContents }, [u, o, k]) => webContents.getAllWebContents().find((w) => w.getURL() === u)!.executeJavaScript(`window.kidTab = window.open('${o}/kid?n=tab${k}'); window.kidPop = window.open('${o}/kid?n=pop${k}', 'pop${k}', 'width=400,height=300'); 1`, true), [`${O}/host`, other, n] as const);
      for (const kid of [`tab${n}`, `pop${n}`]) await expect.poll(() => alive(`n=${kid}`)).toBe(true);
      await shell.waitForTimeout(1200);
      // A click of yours in each (its sticky activation), well before the lease (row 4′: none).
      if (clicked) await app.evaluate(({ webContents }, k) => {
        for (const w of webContents.getAllWebContents().filter((x) => x.getURL().includes(`n=tab${k}`) || x.getURL().includes(`n=pop${k}`))) {
          w.sendInputEvent({ type: 'mouseDown', x: 300, y: 200, button: 'left', clickCount: 1 });
          w.sendInputEvent({ type: 'mouseUp', x: 300, y: 200, button: 'left', clickCount: 1 });
        }
      }, n);
      await dispatch(shell, { t: 'tab.activate', windowId, nodeId: hostTab });
      // Past its transient activation (Chromium's 5 s): only the sticky one stays, so its close is held, not yours.
      await shell.waitForTimeout(6000);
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

    // Rows 1, 3, 8: the host's click tells both windows to close; each closes itself (it had your click) and posts.
    await setUp('1');
    arrived.length = 0;
    const one = await turn([{ tool: 'snapshot', args: { find: 'Close kids' } }, { tool: 'click', name: 'Close kids' }, { sleep: 2500 }, { tool: 'snapshot', args: { find: 'Plain' } }]);
    // (The chat groups the same words in one row, a count beside them: #371.)
    const held = { tab: await alive('n=tab1'), pop: await alive('n=pop1'), said: (await panel.getByText(HELD_NOTE).count()) > 0, reached: arrived.filter((a) => a.includes('kid')) };
    console.log(`[#635] held: ${JSON.stringify(held)}; the click's result: ${JSON.stringify(one.find((r) => r.tool === 'click')?.result.slice(0, 500))}; the row: ${JSON.stringify(await panel.getByText(HELD_NOTE).first().locator('..').textContent(GONE).catch(() => ''))}`);
    expect(held).toEqual({ tab: true, pop: true, said: true, reached: [] });
    // After the tail and the lease: their own close goes.
    await shell.waitForTimeout(9000);
    await app.evaluate(({ webContents }) => {
      for (const w of webContents.getAllWebContents().filter((x) => x.getURL().includes('n=tab1') || x.getURL().includes('n=pop1'))) void w.executeJavaScript('window.close(); 1', true);
    });
    await expect.poll(async () => [await alive('n=tab1'), await alive('n=pop1')], { timeout: 10_000 }).toEqual([false, false]);

    // Row 10: your click on a window's Close while a step waits on its Send data card: it closes, the step stops and
    // the chat says so; the hold is kept (the host's send still waits, then is refused).
    await setUp('2');
    arrived.length = 0;
    // (Named Ping: a button named Send is a risky step, asked first.)
    const results = await turn([{ tool: 'snapshot', args: { find: 'Ping' } }, { tool: 'click', name: 'Ping' }, { tool: 'snapshot', args: { find: 'Plain' } }], async () => {
      await app.evaluate(({ webContents }) => {
        // The popup window (its own window, on screen: a tab behind the acted one takes no input).
        const kid = webContents.getAllWebContents().find((x) => x.getURL().includes('n=pop2'))!;
        kid.sendInputEvent({ type: 'mouseDown', x: 20, y: 20, button: 'left', clickCount: 1 });
        kid.sendInputEvent({ type: 'mouseUp', x: 20, y: 20, button: 'left', clickCount: 1 });
      });
      await shell.waitForTimeout(1500);
    });
    const ten = { closed: !(await alive('n=pop2')), line: await panel.getByText(STOPPED_LINE).count(), click: results.find((r) => r.tool === 'click')?.result.slice(0, 160) ?? '', hostSent: arrived.includes('POST /move?host') };
    console.log(`[#635] your click mid-step: ${JSON.stringify(ten)}; turns ${lines().length}: ${JSON.stringify(results).slice(0, 600)}`);
    console.log(`[#635] the panel: ${JSON.stringify(((await panel.innerText().catch(() => '')) ?? '').slice(-900))}`);
    expect(ten.closed, 'its Close went').toBe(true);
    expect(ten.line, 'said').toBeGreaterThan(0);
    expect(ten.hostSent, 'the hold kept: the host’s send never went').toBe(false);

    // Logged first, asserted at the end (each row's own words).
    const measured: Record<string, unknown> = {};
    const tell = (code: string) => app.evaluate(({ webContents }, [u, c]) => void webContents.getAllWebContents().find((w) => w.getURL() === u)?.executeJavaScript(c, false).catch(() => 0), [`${O}/host`, code] as const);

    // #664 r1 (B): a step waiting on its card past AFTER_MS: a member's close 8 s in is still held (renewed).
    await shell.waitForTimeout(9000);
    await setUp('7');
    arrived.length = 0;
    await turn([{ tool: 'snapshot', args: { find: 'Ping' } }, { tool: 'click', name: 'Ping' }], async () => {
      await shell.waitForTimeout(8000);
      await tell("window.kidPop.postMessage('close', '*'); 1");
      await shell.waitForTimeout(1500);
      measured['B: a close 8 s into a step, held'] = { open: await alive('n=pop7'), reached: arrived.filter((x) => x.includes('kid-pop7')) };
    });

    // #664 r1 (Opus's S): your click in the popup off its Close (in the tail), then the next step's page-driven close:
    // held (your click counts only in its own task).
    await shell.waitForTimeout(9000);
    await setUp('8');
    arrived.length = 0;
    await turn([{ tool: 'snapshot', args: { find: 'Plain' } }, { tool: 'click', name: 'Plain' }]);
    await app.evaluate(({ webContents }) => {
      const kid = webContents.getAllWebContents().find((x) => x.getURL().includes('n=pop8'))!;
      kid.sendInputEvent({ type: 'mouseDown', x: 380, y: 280, button: 'left', clickCount: 1 });
      kid.sendInputEvent({ type: 'mouseUp', x: 380, y: 280, button: 'left', clickCount: 1 });
    });
    await shell.waitForTimeout(300);
    await turn([{ tool: 'snapshot', args: { find: 'Close kids' } }, { tool: 'click', name: 'Close kids' }, { sleep: 2000 }, { tool: 'snapshot', args: { find: 'Plain' } }]);
    measured['S: your click off its Close, then the page’s close next step'] = { open: await alive('n=pop8'), reached: arrived.filter((x) => x.includes('kid-pop8')) };

    // N7: closeRelease alone: your click on Later mid-step closes it a task later (the in-script exemption can't).
    await shell.waitForTimeout(9000);
    await setUp('9');
    await turn([{ tool: 'snapshot', args: { find: 'Ping' } }, { tool: 'click', name: 'Ping' }], async () => {
      await app.evaluate(({ webContents }) => {
        const kid = webContents.getAllWebContents().find((x) => x.getURL().includes('n=pop9'))!;
        kid.sendInputEvent({ type: 'mouseDown', x: 270, y: 30, button: 'left', clickCount: 1 });
        kid.sendInputEvent({ type: 'mouseUp', x: 270, y: 30, button: 'left', clickCount: 1 });
      });
      await shell.waitForTimeout(1500);
    });
    measured['N7: closeRelease alone (a close a task after your click)'] = await alive('n=pop9');
    await shell.waitForTimeout(9000);

    // #664 r2 (probe R): your click on Slow mid-step (its card up), the popup closing itself 4 s on: never held again by
    // the renewal while the stopped step runs on.
    await setUp('11');
    await turn([{ tool: 'snapshot', args: { find: 'Ping' } }, { tool: 'click', name: 'Ping' }], async () => {
      await app.evaluate(({ webContents }) => {
        const kid = webContents.getAllWebContents().find((x) => x.getURL().includes('n=pop11'))!;
        kid.sendInputEvent({ type: 'mouseDown', x: 100, y: 90, button: 'left', clickCount: 1 });
        kid.sendInputEvent({ type: 'mouseUp', x: 100, y: 90, button: 'left', clickCount: 1 });
      });
      await shell.waitForTimeout(5500);
      measured['R: a close 4 s after your click, card up: still open'] = await alive('n=pop11');
    });
    await shell.waitForTimeout(9000);

    const urlOf = (part: string) => app.evaluate(({ webContents }, p) => webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL().includes(p))?.getURL() ?? 'gone', part);
    const frameOf = (part: string) =>
      app.evaluate(({ webContents }, p) => {
        const w = webContents.getAllWebContents().find((x) => !x.isDestroyed() && x.getURL().includes(p));
        return w ? (w.mainFrame.framesInSubtree.find((f) => f !== w.mainFrame)?.url ?? 'none') : 'gone';
      }, part);

    // Row 9 (N1, T2): the member's own frame's in-script navigation, and its own location.href, while the assistant acts.
    await setUp('3');
    arrived.length = 0;
    await turn([{ tool: 'snapshot', args: { find: 'Kid frame' } }, { tool: 'click', name: 'Kid frame' }, { sleep: 1500 }, { tool: 'snapshot', args: { find: 'Kid self' } }, { tool: 'click', name: 'Kid self' }, { sleep: 1500 }, { tool: 'snapshot', args: { find: 'Plain' } }]);
    measured['9 frame'] = await frameOf('n=pop3');
    measured['9 self'] = await urlOf('n=pop3-self');
    await shell.waitForTimeout(9000);

    // Row 4′: windows you never clicked in: their close escapes (T3); what #618's memberGoing net still catches.
    await setUp('4', false);
    arrived.length = 0;
    await turn([{ tool: 'snapshot', args: { find: 'Close kids' } }, { tool: 'click', name: 'Close kids' }, { sleep: 2500 }, { tool: 'snapshot', args: { find: 'Plain' } }]);
    measured['4′ open'] = { tab: await alive('n=tab4'), pop: await alive('n=pop4') };
    measured['4′ reached'] = arrived.filter((a) => a.includes('kid'));
    await shell.waitForTimeout(9000);

    // Row 5 (cost): a turn's time with the group's two windows held, and with none (each a click on Plain).
    const timed = async () => {
      const t0 = Date.now();
      await turn([{ tool: 'snapshot', args: { find: 'Plain' } }, { tool: 'click', name: 'Plain' }]);
      return Date.now() - t0;
    };
    await setUp('5');
    const withMembers = [await timed(), (await shell.waitForTimeout(9000), await timed())];
    await dispatch(shell, { t: 'tab.navigate', nodeId: hostTab, url: `${O}/host?alone` });
    await shell.waitForTimeout(9000);
    for (const w of ['tab5', 'pop5']) await app.evaluate(({ webContents }, k) => webContents.getAllWebContents().filter((x) => x.getURL().includes(`n=${k}`)).forEach((x) => x.close()), w);
    await shell.waitForTimeout(1500);
    const alone = [await timed(), (await shell.waitForTimeout(9000), await timed())];
    measured['5 turn ms (2 members, none)'] = { withMembers, alone };

    // Row 6 (S1): the acted tab closed mid-step with a clicked member popup open: the member's own close (no gesture
    // of this moment) tried 2 s and 7 s on.
    await setUp('6');
    let closedAt = 0;
    await turn([{ tool: 'snapshot', args: { find: 'Ping' } }, { tool: 'click', name: 'Ping' }], async () => {
      await dispatch(shell, { t: 'tab.close', windowId, nodeId: hostTab });
      closedAt = Date.now();
    });
    // The member *tab* (a popup goes with its opener: #664 r1, Sonnet's S).
    const tryClose = () => app.evaluate(({ webContents }) => void webContents.getAllWebContents().find((x) => x.getURL().includes('n=tab6'))?.executeJavaScript('window.close(); 1', false).catch(() => 0));
    await shell.waitForTimeout(Math.max(0, closedAt + 300 - Date.now()));
    await tryClose();
    await shell.waitForTimeout(500);
    measured['6 at 0.3 s: still open'] = await alive('n=tab6');
    await shell.waitForTimeout(Math.max(0, closedAt + 7000 - Date.now()));
    await tryClose();
    await shell.waitForTimeout(800);
    measured['6 at 7 s: still open'] = await alive('n=tab6');

    console.log(`[#635 rows] ${JSON.stringify(measured)}`);
    // Row 9 (measured): a window of the group navigating itself (its frame, its own address) while the assistant acts is
    // refused by #607's guard (tabs.ts' guardRelatedNavigations), before the close hold sees anything.
    expect([measured['9 frame'], measured['9 self']], 'row 9: refused by #607').toEqual([expect.stringContaining('sub?n=pop3'), 'gone']);
    // Row 4′ (T3, a stated limit): windows never clicked in close freely, and what they send as they go isn't held.
    expect(measured['4′ open'], 'row 4′').toEqual({ tab: false, pop: false });
    // Row 6 (S1): with the acted tab gone mid-step, the member tab's own close is still held a moment, then goes.
    expect([measured['6 at 0.3 s: still open'], measured['6 at 7 s: still open']], 'row 6').toEqual([true, false]);
    // Row 5: no measurable cost (within 50% and 300 ms of a turn with none).
    const [w, a] = [Math.max(...withMembers), Math.max(...alone)];
    expect(w, 'row 5').toBeLessThanOrEqual(a * 1.5 + 300);
    // #664 r1 rows.
    expect(measured['B: a close 8 s into a step, held'], 'B').toEqual({ open: true, reached: [] });
    expect(measured['S: your click off its Close, then the page’s close next step'], 'S: per task').toEqual({ open: true, reached: [] });
    expect(measured['N7: closeRelease alone (a close a task after your click)'], 'N7').toBe(false);
    expect(measured['R: a close 4 s after your click, card up: still open'], 'R').toBe(false);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});
