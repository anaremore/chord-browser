/**
 * #620: while the assistant acts in a tab of yours, a frame of another site (its own process) sends a POST, held on a
 * Send data card; the page then removes the frame. Its session detaching would send what's held (a keepalive request
 * outlives its frame), so it fails as the frame is detached (Page.frameDetached, ahead of the detach). Nothing reaches
 * the server. The assistant is played by fake-claude.mjs; Linux container or CI.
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
const reached: string[] = [];
let server: Server;
let O = '';
/** The frame's POST, keepalive or not, as it's told. */
const button = (name: string, js: string) => `<button onclick="${js.replaceAll('"', '&quot;')}">${name}</button>`;
test.beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.method === 'POST') {
      reached.push(`POST ${req.url}`);
      req.resume();
      res.writeHead(200);
      res.end('ok');
      return;
    }
    const url = new URL(req.url ?? '/', 'http://x');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    // The frame (another site): a POST when told (keepalive for `keep`), going where it's told; or (#627 r2) going to
    // the page's own site and then sending: in the same task (`same`), or 500 ms on while it loads slowly (`slow`).
    if (url.pathname === '/inner') {
      res.end(
        `<title>Inner</title><script>addEventListener('message', (e) => { const [op, to] = String(e.data).split('|'); const late = () => fetch('/move?late', { method: 'POST', body: 'x', keepalive: true }); if (op === 'go') { location = to; return; } if (op === 'same') { location = to + '/own'; late(); return; } if (op === 'slow') { location = to + '/slow'; setTimeout(late, 500); return; } fetch('/move?' + op, { method: 'POST', body: 'x', keepalive: op !== 'plain' }); });</script>`,
      );
      return;
    }
    if (url.pathname === '/slow') {
      setTimeout(() => res.end('<title>Own</title><p>slow</p>'), 5000).unref();
      return;
    }
    if (url.pathname === '/own') {
      res.end('<title>Own</title><p>the page’s own site</p>');
      return;
    }
    res.end(
      `<title>Host</title>` +
        button('Frame keep', "document.getElementById('f').contentWindow.postMessage('keep', '*')") +
        button('Frame plain', "document.getElementById('f').contentWindow.postMessage('plain', '*')") +
        button('Frame same', "document.getElementById('f').contentWindow.postMessage('same|' + location.origin, '*')") +
        button('Frame slow', "document.getElementById('f').contentWindow.postMessage('slow|' + location.origin, '*')"),
    );
  });
  await new Promise<void>((d) => server.listen(0, '127.0.0.1', d));
  O = `http://localhost:${(server.address() as AddressInfo).port}`;
});
test.afterAll(() => server.close());

test('a frame of another site removed while its POST is held: nothing sent, a keepalive one either (#620)', async () => {
  test.setTimeout(480_000);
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
    const js = (u: string, c: string) => app.evaluate(({ webContents }, [u, c]) => webContents.getAllWebContents().find((x) => x.getURL() === u)!.executeJavaScript(c, true), [u, c] as const);
    const hostTab = await tabIdByTitle(shell, 'Host');
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: hostTab });
    const turns = () => { try { return readFileSync(join(config, 'acting.jsonl'), 'utf8').trim().split('\n').length; } catch { return 0; } };
    const other = O.replace('localhost', '127.0.0.1');
    // Each case starts on the page loaded anew.
    const fresh = async () => {
      // Through the address bar: your own load, so acting is on again if Chord stopped it there (GHSA-282j).
      await dispatch(shell, { t: 'tab.navigate', nodeId: hostTab, url: `${O}/host` });
      await expect.poll(() => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().some((x) => x.getURL() === u && !x.isLoading()), `${O}/host`)).toBe(true);
      await shell.waitForTimeout(600);
    };
    // [what, the frame's address query, the button, what the page or frame then does while its POST is held (null: the
    // frame itself asks to be removed), whether nothing may be received]
    const cases: [string, string, string, string | null, boolean][] = [
      ['removed (keepalive)', '', 'Frame keep', `document.getElementById('f').remove()`, true],
      ['removed (plain)', '', 'Frame plain', `document.getElementById('f').remove()`, true],
      // #627 r1, both reviewers' B: moved into the page's own process, its session goes with no frameDetached.
      ['src to the page’s own site', '', 'Frame keep', `document.getElementById('f').src = '${O}/own'`, true],
      ['srcdoc', '', 'Frame keep', `document.getElementById('f').srcdoc = '<p>x</p>'`, true],
      ['the frame goes to the page’s site itself', '', 'Frame keep', `document.getElementById('f').contentWindow.postMessage('go|${O}/own', '*')`, true],
      // (Not held, measured: a keepalive just before the frame asks to be removed, a beacon from its pagehide: Limits.)
      // #627 r2 (Fable's B): the page itself reloading takes its frames, and what they hold, with it.
      ['the page reloads', '', 'Frame keep', `location.reload()`, true],
    ];
    for (const [what, query, name, then, nothing] of cases) {
      await fresh();
      await js(`${O}/host`, `{ document.getElementById('f')?.remove(); const f = document.createElement('iframe'); f.id = 'f'; f.src = '${other}/inner${query}'; document.body.prepend(f); } 1`);
      await shell.waitForTimeout(1500);
      reached.length = 0;
      const before = turns();
      const input = panel.getByRole('textbox', { name: 'Message' });
      await input.fill(`Act: ${JSON.stringify([{ tool: 'snapshot', args: { find: name } }, { tool: 'click', name }])}`);
      await input.press('Enter');
      let carded = false;
      for (let t = 0; t < 120 && !carded && (then !== null || turns() <= before); t++) {
        const site = panel.getByRole('group', { name: /^Let the assistant click and type on / }).last().getByRole('button', { name: 'Allow for this chat' });
        if (await site.isVisible().catch(() => false)) { await shell.waitForTimeout(700); await site.click(GONE).catch(() => undefined); }
        if (await panel.getByRole('group', { name: /^Send data to / }).last().isVisible().catch(() => false)) carded = true;
        await shell.waitForTimeout(250);
      }
      // Its POST held on the card: the page (or the frame) does what the case says.
      if (then) await js(`${O}/host`, `${then}; 1`);
      await shell.waitForTimeout(3000);
      console.log(`[#620] ${what}: carded ${carded}; received ${JSON.stringify(reached)}`);
      if (nothing) {
        expect(carded, what).toBe(true);
        expect(reached, what).toEqual([]);
      }
      // (In most of these it went with the frame.)
      const left = panel.getByRole('group', { name: /^Send data to / }).last().getByRole('button', { name: 'Don’t', exact: true });
      if (await left.isVisible()) await left.click({ timeout: 10_000 }).catch(() => undefined);
      await expect.poll(turns, { timeout: 30000 }).toBeGreaterThan(before);
      await shell.waitForTimeout(7500);
    }
    // #627 r2 (both reviewers' B): the frame starts going to the page's own site, then sends, in the same task or 500 ms
    // on while the address answers slowly. Its session is going: the POST fails at once, never carded, never sent.
    for (const name of ['Frame same', 'Frame slow']) {
      await fresh();
      await js(`${O}/host`, `{ document.getElementById('f')?.remove(); const f = document.createElement('iframe'); f.id = 'f'; f.src = '${other}/inner'; document.body.prepend(f); } 1`);
      await shell.waitForTimeout(1500);
      reached.length = 0;
      const before = turns();
      const input = panel.getByRole('textbox', { name: 'Message' });
      await input.fill(`Act: ${JSON.stringify([{ tool: 'snapshot', args: { find: name } }, { tool: 'click', name }])}`);
      await input.press('Enter');
      let carded = false;
      for (let t = 0; t < 60; t++) {
        const site = panel.getByRole('group', { name: /^Let the assistant click and type on / }).last().getByRole('button', { name: 'Allow for this chat' });
        if (await site.isVisible().catch(() => false)) { await shell.waitForTimeout(700); await site.click(GONE).catch(() => undefined); }
        if (await panel.getByRole('group', { name: /^Send data to / }).last().isVisible().catch(() => false)) carded = true;
        await shell.waitForTimeout(250);
      }
      await expect.poll(turns, { timeout: 30000 }).toBeGreaterThan(before);
      console.log(`[#627] ${name}: carded ${carded}; received ${JSON.stringify(reached)}`);
      expect(carded, name).toBe(false);
      expect(reached, name).toEqual([]);
      await shell.waitForTimeout(7500);
    }
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});
