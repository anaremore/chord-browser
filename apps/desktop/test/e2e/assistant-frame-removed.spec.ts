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
import { dispatch, tabIdByTitle, where } from './a11y-kit';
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
    if (url.pathname === '/inner') {
      res.end(`<title>Inner</title><script>addEventListener('message', (e) => fetch('/move?' + e.data, { method: 'POST', body: 'x', keepalive: e.data.startsWith('k') }));</script>`);
      return;
    }
    const other = O.replace('localhost', '127.0.0.1');
    res.end(`<title>Host</title><iframe id="f" src="${other}/inner"></iframe>` + button('Frame keep', "document.getElementById('f').contentWindow.postMessage('keep', '*')") + button('Frame plain', "document.getElementById('f').contentWindow.postMessage('plain', '*')"));
  });
  await new Promise<void>((d) => server.listen(0, '127.0.0.1', d));
  O = `http://localhost:${(server.address() as AddressInfo).port}`;
});
test.afterAll(() => server.close());

test('a frame of another site removed while its POST is held: nothing sent, a keepalive one either (#620)', async () => {
  test.setTimeout(300_000);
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
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: await tabIdByTitle(shell, 'Host') });
    const turns = () => { try { return readFileSync(join(config, 'acting.jsonl'), 'utf8').trim().split('\n').length; } catch { return 0; } };
    for (const [name, i] of [['Frame keep', 1], ['Frame plain', 2], ['Frame keep', 3]] as const) {
      await js(`${O}/host`, `if (!document.getElementById('f')) { const f = document.createElement('iframe'); f.id = 'f'; f.src = '${O.replace('localhost', '127.0.0.1')}/inner'; document.body.prepend(f); } 1`);
      await shell.waitForTimeout(1500);
      reached.length = 0;
      const before = turns();
      const input = panel.getByRole('textbox', { name: 'Message' });
      await input.fill(`Act: ${JSON.stringify([{ tool: 'snapshot', args: { find: name } }, { tool: 'click', name }])}`);
      await input.press('Enter');
      let carded = false;
      for (let t = 0; t < 120 && !carded; t++) {
        const site = panel.getByRole('group', { name: /^Let the assistant click and type on / }).last().getByRole('button', { name: 'Allow for this chat' });
        if (await site.isVisible().catch(() => false)) { await shell.waitForTimeout(700); await site.click().catch(() => undefined); }
        if (await panel.getByRole('group', { name: /^Send data to / }).last().isVisible().catch(() => false)) carded = true;
        await shell.waitForTimeout(250);
      }
      // The card's up: the page removes the frame.
      await js(`${O}/host`, `document.getElementById('f').remove(); 1`);
      await shell.waitForTimeout(3000);
      expect(carded, `${name} #${i}`).toBe(true);
      expect(reached, `${name} #${i}`).toEqual([]);
      await panel.getByRole('group', { name: /^Send data to / }).last().getByRole('button', { name: 'Don’t', exact: true }).click().catch(() => undefined);
      await expect.poll(turns, { timeout: 30000 }).toBeGreaterThan(before);
      await shell.waitForTimeout(7500);
    }
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});
