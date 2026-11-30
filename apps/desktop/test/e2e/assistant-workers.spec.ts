/**
 * #608: while the assistant acts in a tab of yours, its site's own background workers are held too: a service worker's
 * send held and asked about from its first request (running, or stopped and started for the action), a shared worker's
 * blocked during the action and its tail and free between actions, a worker started during the action taken as found,
 * and a held send never sent by the tab's close. Each row asserts what the server received. The assistant is played by
 * fake-claude.mjs; the site is localhost (a service worker needs a secure context).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { dispatch, tabIdByTitle, where } from './a11y-kit';
import { failOnMainErrors, watchForMainErrors } from './main-errors';

failOnMainErrors();

const appDir = resolve(import.meta.dirname, '../..');
const fake = resolve(import.meta.dirname, 'fake-claude.mjs');

const reached: string[] = [];
let server: Server;
let O = '';
const button = (name: string, js: string) => `<button onclick="${js.replaceAll('"', '&quot;')}">${name}</button>`;

const SW = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(clients.claim()));
self.addEventListener('message', (e) => e.waitUntil(fetch('/move?' + e.data, { method: 'POST', body: 'x' }).catch(() => 0)));`;
const SHARED = `onconnect = (c) => { const p = c.ports[0]; p.onmessage = (e) => fetch('/move?' + e.data, { method: 'POST', body: 'x' }).catch(() => 0); };`;
// A worker that sends as it starts, then on each message.
const LATE = `fetch('/move?late-start', { method: 'POST', body: 'x' }).catch(() => 0); ${SHARED}`;

test.beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.method === 'POST') {
      reached.push(`POST ${req.url}`);
      req.resume();
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('ok');
      return;
    }
    const url = new URL(req.url ?? '/', 'http://x');
    const scripts: Record<string, string> = { '/sw.js': SW, '/sh.js': SHARED, '/late.js': LATE };
    if (scripts[url.pathname]) {
      // The service worker's own CSP allows only its site: a request to anywhere else (a "prime") is blocked there
      // (#618 r1, Fable's B2), so holding it can't rest on one.
      res.writeHead(200, { 'content-type': 'text/javascript', ...(url.pathname === '/sw.js' ? { 'content-security-policy': "connect-src 'self'" } : {}) });
      res.end(scripts[url.pathname]);
      return;
    }
    // A window of another site (127.0.0.1) whose listener sends on what it's told (S6).
    if (url.pathname === '/kid') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<title>Kid</title><script>addEventListener('message', (e) => { fetch('/move?' + e.data, { method: 'POST', body: 'x', keepalive: true }); if (String(e.data).startsWith('close')) setTimeout(() => window.close(), 50); });</script>`);
      return;
    }
    // A window of another site with a frame, which goes back in its own history when told (#610 r4's P1).
    if (url.pathname === '/kidf') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<title>Kidf</title><iframe src="/kid-inner"></iframe><script>addEventListener('message', (e) => { const [op, to] = String(e.data).split('|'); if (op === 'back') history.back(); if (op === 'away') document.querySelector('iframe').src = '/kid-inner?2'; if (op === 'to') document.querySelector('iframe').src = to; });</script>`);
      return;
    }
    if (url.pathname === '/kid-inner') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<title>Inner</title><p>inner</p>');
      return;
    }
    if (url.pathname !== '/app') {
      res.writeHead(404);
      res.end();
      return;
    }
    const n = url.searchParams.get('n') ?? '';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      `<title>App ${n}</title>` +
        `<script>navigator.serviceWorker.register('/sw.js'); const sh = new SharedWorker('/sh.js'); sh.port.start();
window.swPost = (t) => navigator.serviceWorker.ready.then((r) => r.active.postMessage(t));
window.shPost = (t) => sh.port.postMessage(t);</script>` +
        button('Ping worker', `swPost('sw-${n}')`) +
        button('Ping shared', `shPost('sh-${n}')`) +
        button('Start late', `window.late = new SharedWorker('/late.js'); late.port.start()`) +
        button('Ping late', `late.port.postMessage('late-${n}')`) +
        button('Poke kid', `window.kid.postMessage('kid-${n}', '*')`) +
        // Fable's B1 on #618: the window sends (keepalive), then closes itself while that's held.
        button('Poke and close kid', `window.kid.postMessage('closekid-${n}', '*')`) +
        // #610 r4's P1: the window goes back in its own history (its frame to a stored blank of this page's origin),
        // then this page sends through that frame.
        button('Back kid', `window.kid.postMessage('back', '*'); setTimeout(() => { try { window.kid.frames[0].fetch(location.origin + '/move?back-${n}', { method: 'POST', body: 'x' }); } catch {} }, 800)`) +
        // Fable's B on #610 r3: the window sent to about:blank takes this page's origin; then scripted from here.
        button('Blank kid', `try { window.kid.location = 'about:blank'; } catch {} setTimeout(() => { try { window.kid.fetch('/move?blank-${n}', { method: 'POST', body: 'x' }); } catch {} }, 400)`) +
        button('Noop', '0'),
    );
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  O = `http://localhost:${(server.address() as AddressInfo).port}`;
});
test.afterAll(() => server.close());

async function launch(profile: string, config: string): Promise<ElectronApplication> {
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    CHORD_USER_DATA: profile,
    CHORD_HOME_URL: `${O}/app?n=home`,
    CHORD_ASSISTANT_CLAUDE: fake,
    CHORD_ASSISTANT_CODEX: join(config, 'no-codex'),
    CLAUDE_CONFIG_DIR: config,
    CHORD_DOWNLOADS_DIR: join(profile, 'downloads'),
  };
  mkdirSync(join(profile, 'downloads'), { recursive: true });
  delete env['ELECTRON_RUN_AS_NODE'];
  return watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir, '--no-first-run'], env, cwd: appDir }));
}

const lastActing = (config: string): { tool: string; result: string }[] => JSON.parse(readFileSync(join(config, 'acting.jsonl'), 'utf8').trim().split('\n').at(-1)!) as { tool: string; result: string }[];
const actingTurns = (config: string): number => {
  try {
    return readFileSync(join(config, 'acting.jsonl'), 'utf8').trim().split('\n').length;
  } catch {
    return 0;
  }
};

test('the acted site’s service and shared workers: held, blocked between nothing, taken as they start, and nothing held sent by a close (#608)', async () => {
  test.setTimeout(400_000);
  test.skip(!process.env['CI'] && !process.env['CHORD_E2E_DISPLAY'], 'Linux container or CI');
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch(profile, config);
  try {
    const isShell = (p: Page) => p.url().startsWith('chord://shell') || p.url().includes('/shell/index.html');
    await expect.poll(() => app.windows().some(isShell), { timeout: 20_000 }).toBe(true);
    const shell = app.windows().find(isShell)!;
    await shell.evaluate(() => (window as unknown as { chord: { action: { run(a: string): Promise<void> } } }).chord.action.run('assistant.toggle'));
    const mainPanel: Locator = shell.getByRole('complementary', { name: 'Assistant' });
    await expect(mainPanel).toBeVisible();
    await mainPanel.getByRole('button', { name: 'Use this' }).first().click();
    await mainPanel.getByRole('button', { name: 'Got it' }).click();
    const { windowId } = await where(shell);
    const urls = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().map((w) => w.getURL()));
    /** Script in the page at `url`, as its own would run it. */
    const js = (url: string, code: string) => app.evaluate(({ webContents }, [u, c]) => webContents.getAllWebContents().find((x) => x.getURL() === u)!.executeJavaScript(c, true), [url, code] as const);
    const open = async (n: string) => {
      const url = `${O}/app?n=${n}`;
      await dispatch(shell, { t: 'tab.open', windowId, url });
      await expect.poll(urls).toContain(url);
      // Its service worker controls it, and its shared worker is up.
      await expect.poll(() => js(url, 'Boolean(navigator.serviceWorker.controller)'), { timeout: 15_000 }).toBe(true);
      await dispatch(shell, { t: 'tab.activate', windowId, nodeId: await tabIdByTitle(shell, `App ${n}`) });
      await shell.waitForTimeout(800);
      return url;
    };
    let turns = actingTurns(config);
    /**
     * The assistant clicks `name` in the tab on screen: what its result said, and whether a Send data card came. `send`:
     * how a Send data card is answered (or left up, `leave`, with `whileUp` run as it shows).
     */
    const click = async (name: string, send: 'allow' | 'deny' | 'leave' = 'deny', whileUp?: () => Promise<void>, { panel = mainPanel, settle = 7000 }: { panel?: Locator; settle?: number } = {}) => {
      const input = panel.getByRole('textbox', { name: 'Message' });
      await input.fill(`Act: ${JSON.stringify([{ tool: 'snapshot', args: { find: name } }, { tool: 'click', name }])}`);
      await input.press('Enter');
      let card = false;
      let cardText = '';
      let cardAt = 0;
      const until = Date.now() + 30_000;
      while (Date.now() < until && actingTurns(config) <= turns) {
        const site = panel.getByRole('group', { name: /^Let the assistant click and type on / }).last().getByRole('button', { name: 'Allow for this chat' });
        if ((await site.isVisible().catch(() => false)) && (await site.getAttribute('aria-disabled').catch(() => 'true')) !== 'true') {
          await shell.waitForTimeout(700);
          await site.click().catch(() => undefined);
        }
        const sendCard = panel.getByRole('group', { name: /^Send data to / }).last();
        if (!card && (await sendCard.isVisible().catch(() => false))) {
          card = true;
          cardAt = Date.now();
          cardText = await sendCard.innerText().catch(() => '');
          if (whileUp) await whileUp();
          if (send === 'leave') break;
          await shell.waitForTimeout(700);
          await sendCard.getByRole('button', { name: send === 'allow' ? 'Allow' : 'Don’t', exact: true }).last().click().catch(() => undefined);
        }
        await shell.waitForTimeout(250);
      }
      // A turn that never ended: what the panel showed, to say why. (One whose card was left up ends as its tab closes.)
      if (send === 'leave') await expect.poll(() => actingTurns(config), { timeout: 30_000 }).toBeGreaterThan(turns);
      if (actingTurns(config) <= turns) throw new Error(`no turn for ${name}: ${(await panel.innerText().catch(() => '')).slice(-1500)}`);
      turns = actingTurns(config);
      const ended = Date.now();
      // Past the lease's catch (AFTER_MS), so the next case starts clean (unless asked otherwise).
      await shell.waitForTimeout(settle);
      const said = lastActing(config).find((s) => s.tool === 'click')?.result ?? '';
      if (send !== 'leave') expect(said, name).not.toContain('There’s no element');
      return { said, card, cardText, ended, cardAt };
    };

    // A running service worker: its send held, carded, and never received with Don't; Allow sends it.
    const one = await open('1');
    reached.length = 0;
    const t0 = Date.now();
    const held = await click('Ping worker', 'deny', undefined, { settle: 0 });
    const runningMs = held.ended - t0;
    await shell.waitForTimeout(7000);
    expect(held.card).toBe(true);
    expect(held.cardText).toContain('the page’s background worker is sending something to its site');
    expect(held.said).toContain('the user said no to what the page then tried to send');
    expect(reached).toEqual([]);
    reached.length = 0;
    const allowed = await click('Ping worker', 'allow');
    expect(allowed.card).toBe(true);
    expect(reached).toEqual(['POST /move?sw-1']);

    // Between actions, the page's own sends go, with no card (the control).
    reached.length = 0;
    await js(one, `swPost('yours-sw'); shPost('yours-sh'); 1`);
    await expect.poll(() => [...reached].sort(), { timeout: 15_000 }).toEqual(['POST /move?yours-sh', 'POST /move?yours-sw']);

    // A shared worker: blocked during the action, said; free again once its tail is over.
    reached.length = 0;
    const blocked = await click('Ping shared');
    expect(blocked.card).toBe(false);
    expect(blocked.said).toContain('background worker tried to send data while the assistant acted; Chord stopped it');
    await shell.waitForTimeout(1500);
    expect(reached).toEqual([]);
    await js(one, `shPost('after-sh'); 1`);
    await expect.poll(() => reached, { timeout: 15_000 }).toEqual(['POST /move?after-sh']);

    // A stopped service worker: started and primed for the action, held from its first real request (the prime goes to
    // an address no server answers).
    await app.evaluate(async ({ webContents }, u) => {
      const d = webContents.getAllWebContents().find((x) => x.getURL() === u)!.debugger;
      d.attach('1.3');
      await d.sendCommand('ServiceWorker.enable');
      await d.sendCommand('ServiceWorker.stopAllWorkers');
      d.detach();
    }, one);
    await shell.waitForTimeout(1000);
    reached.length = 0;
    const t1 = Date.now();
    const stopped = await click('Ping worker', 'deny', undefined, { settle: 0 });
    // What starting, holding and stopping it costs the step (Opus's N3 on #618): said in the report.
    test.info().annotations.push({ type: 'begin cost', description: `a step with the worker running: ${runningMs} ms; stopped (started for it): ${stopped.ended - t1} ms` });
    console.log(`[#608] a step with the worker running: ${runningMs} ms; stopped (started for it): ${stopped.ended - t1} ms`);
    await shell.waitForTimeout(7000);
    expect(stopped.card, `${stopped.said} | ${JSON.stringify(reached)}`).toBe(true);
    expect(stopped.said).toContain('the user said no to what the page then tried to send');
    expect(reached).toEqual([]);

    // A worker started during the action: taken as found, and said; its later send in an action blocked.
    reached.length = 0;
    const late = await click('Start late');
    expect(late.said).toContain('A background worker of this site started while the assistant acted');
    reached.length = 0;
    const lateSend = await click('Ping late');
    expect(lateSend.said).toContain('Chord stopped it');
    expect(reached).toEqual([]);

    // A held send, then the tab closed while its card is up: never received.
    reached.length = 0;
    await click('Ping worker', 'leave', async () => {
      await dispatch(shell, { t: 'tab.close', windowId, nodeId: await tabIdByTitle(shell, 'App 1') });
    });
    await expect.poll(urls).not.toContain(one);
    await shell.waitForTimeout(3000);
    expect(reached).toEqual([]);

    // S6: a window of another site the acted page opened, whose listener sends on what it's posted: held, and with
    // Don't never received. Between actions, it sends.
    const three = await open('3');
    const kidUrl = `${O.replace('localhost', '127.0.0.1')}/kid`;
    await js(three, `window.kid = window.open('${kidUrl}'); 1`);
    await expect.poll(urls).toContain(kidUrl);
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: await tabIdByTitle(shell, 'App 3') });
    await shell.waitForTimeout(800);
    reached.length = 0;
    const poked = await click('Poke kid', 'deny');
    expect(poked.card, `${poked.said} | ${JSON.stringify(reached)}`).toBe(true);
    expect(reached).toEqual([]);
    await js(three, `window.kid.postMessage('kid-yours', '*'); 1`);
    await expect.poll(() => reached, { timeout: 15_000 }).toEqual(['POST /move?kid-yours']);
    // The window sent to about:blank during the action (its document the acted page's origin then), then its fetch:
    // never received with Don't (refused as it goes there, or held and carded there: #610 r3's (e), and S6).
    reached.length = 0;
    const blanked = await click('Blank kid', 'deny');
    await shell.waitForTimeout(1500);
    expect(reached, `${blanked.said} | card: ${blanked.card}`).toEqual([]);

    // Fable's B1 on #618: the window sends (keepalive) and closes itself while its send is held: never received.
    const four = await open('4');
    const kid4 = `${O.replace('localhost', '127.0.0.1')}/kid?4`;
    await js(four, `window.kid = window.open('${kid4}'); 1`);
    await expect.poll(urls).toContain(kid4);
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: await tabIdByTitle(shell, 'App 4') });
    await shell.waitForTimeout(800);
    reached.length = 0;
    // Its card (if it came before the window went) answered only once the window has closed.
    const closing = await click('Poke and close kid', 'deny', async () => {
      await expect.poll(urls).not.toContain(kid4);
    });
    await expect.poll(urls).not.toContain(kid4);
    await shell.waitForTimeout(2000);
    expect(reached, `${closing.said} | card: ${closing.card}`).toEqual([]);

    // #610 r4's P1: a window's frame has this page's site in its history (the window took it there itself, then away,
    // before the lease); the window's own history.back() brings it back during the action, and this page sends through
    // it: held by the window's hold. (The stored about:blank of the reviewers' probe can't be set up from this page:
    // Chromium refuses it navigating another site's frame. Back restores this page's origin into the frame either way.)
    const seven = await open('7');
    const kidf = `${O.replace('localhost', '127.0.0.1')}/kidf`;
    await js(seven, `window.kid = window.open('${kidf}'); 1`);
    await expect.poll(urls).toContain(kidf);
    const innerOrigin = () =>
      app.evaluate(({ webContents }, u) => {
        const w = webContents.getAllWebContents().find((x) => x.getURL() === u);
        return w?.mainFrame.frames[0]?.origin ?? null;
      }, kidf);
    await expect.poll(innerOrigin).toBe(O.replace('localhost', '127.0.0.1'));
    await js(kidf, `window.postMessage('to|${O}/kid-inner?acted', '*'); 1`);
    await expect.poll(innerOrigin, { message: 'the frame went to this page’s site' }).toBe(O);
    await js(kidf, `window.postMessage('away', '*'); 1`);
    await expect.poll(innerOrigin).toBe(O.replace('localhost', '127.0.0.1'));
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: await tabIdByTitle(shell, 'App 7') });
    await shell.waitForTimeout(800);
    reached.length = 0;
    const back = await click('Back kid', 'deny');
    const backOrigin = await innerOrigin();
    console.log(`[#608] the window's own Back during the action: its frame on ${backOrigin}; card ${back.card}; ${back.said.slice(0, 400)}`);
    expect(reached, `${back.said} | card: ${back.card}`).toEqual([]);
    // Either the frame came back to this page's site and what it sent was held for the card (the window's hold), or
    // #607's gate kept it from coming back (said in the chat).
    if (backOrigin === O) expect(back.card).toBe(true);
    else expect(back.said).toContain('A window this tab can reach tried to go to');

    // N4, two leases: a second window on another chord of the same sign-ins (one site's workers), its own chat. Its
    // worker send, while the first window's lease is past its tail but still on, is held for the second's card.
    const five = await open('5');
    await shell.evaluate(() => (window as unknown as { chord: { action: { run(a: string): Promise<void> } } }).chord.action.run('window.new'));
    await expect.poll(() => app.windows().filter(isShell).length).toBe(2);
    const shell2 = app.windows().filter(isShell).find((p) => p !== shell)!;
    await shell2.keyboard.press('Escape').catch(() => undefined);
    const { windowId: windowId2 } = await where(shell2);
    await dispatch(shell2, { t: 'chord.create', windowId: windowId2, name: 'Work', icon: 'W', theme: { stops: [{ l: 0.72, c: 0.12, h: 40 }], grain: 0.2, appearance: 'auto' } });
    const six = `${O}/app?n=6`;
    await dispatch(shell2, { t: 'tab.open', windowId: windowId2, url: six });
    await expect.poll(urls).toContain(six);
    await expect.poll(() => js(six, 'Boolean(navigator.serviceWorker.controller)'), { timeout: 15_000 }).toBe(true);
    await shell2.evaluate(() => (window as unknown as { chord: { action: { run(a: string): Promise<void> } } }).chord.action.run('assistant.toggle'));
    const panel2 = shell2.getByRole('complementary', { name: 'Assistant' });
    await expect(panel2).toBeVisible();
    await panel2.getByRole('button', { name: 'Use this' }).first().click({ timeout: 3000 }).catch(() => undefined);
    await panel2.getByRole('button', { name: 'Got it' }).click({ timeout: 3000 }).catch(() => undefined);
    void five;
    // A acts (nothing sent), then B, once A's tail is over.
    const a = await click('Noop', 'deny', undefined, { settle: 1600 });
    reached.length = 0;
    const b = await click('Ping worker', 'deny', undefined, { panel: panel2 });
    expect(b.card, b.said).toBe(true);
    // A's lease was still on (AFTER_MS, 6 s, after its action) when B's send was held.
    expect(b.cardAt - a.ended).toBeLessThan(5500);
    expect(reached).toEqual([]);

    // Background Sync is off in this Electron (a version that turns it on needs its own hold).
    const two = await open('2');
    expect(await js(two, `navigator.serviceWorker.ready.then((r) => r.sync ? r.sync.register('x').then(() => 'registered', (e) => 'refused: ' + e.name) : 'none')`)).not.toBe('registered');
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});
