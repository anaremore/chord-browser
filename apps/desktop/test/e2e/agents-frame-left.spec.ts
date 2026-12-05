/**
 * GHSA-282j-2387-ch62 in an outside agent's tab: a frame of another site that leaves in a way Chord can't follow. The agent's next step is
 * refused in plain words until you load the page anew. A frame of ads moving on never sets it off.
 *
 * The page (127.0.0.1) has a frame of another site (localhost) that runs what it's told. Each case is one tab.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { failOnMainErrors } from './main-errors';
import { GONE, isPopover, isShell, pageWhere } from './a11y-kit';
import { CODEX, agents, launch, relay } from './agents-shared';

failOnMainErrors();

let server: Server;
let O = '';

const HOST = `<main><button id=g type=button>Go</button><button id=p type=button>Plain</button><p id=log></p><iframe id=k title="Partner"></iframe></main>
<script>
const c = new URLSearchParams(location.search).get('c');
document.title = 'Host ' + c;
const other = location.origin.replace('127.0.0.1', 'localhost');
const k = document.getElementById('k');
k.src = other + '/inner';
const tell = (code) => k.contentWindow.postMessage(code, '*');
const busy = (ms) => { const t = performance.now(); while (performance.now() - t < ms) {} };
const ops = {
  // The frame goes to a blank page while the page keeps its thread busy.
  leave: () => { setTimeout(() => { k.src = 'about:blank'; busy(2500); }, 200); },
  // A frame of ads, moving on to another site's page every 300 ms.
  ads: () => tell("location = '" + location.origin.replace('127.0.0.1', '127.0.0.2') + "/ad?n=0';"),
};
document.getElementById('g').onclick = () => { document.getElementById('log').textContent = 'went'; ops[c](); };
document.getElementById('p').onclick = () => { document.getElementById('log').textContent = 'plain'; };
</script>`;

const AD = (n: number) => `<title>Ad</title><p>ad ${n}</p>` + (n < 6 ? `<script>setTimeout(() => { location = '/ad?n=${n + 1}'; }, 300);</script>` : '');

test.beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      req.resume();
      res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' });
      return void res.end('ok');
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    if (url.pathname === '/inner') return void res.end(`<title>Inner</title><p>inner</p><script>addEventListener('message', (e) => { (0, eval)(String(e.data)); });</script>`);
    if (url.pathname === '/ad') return void res.end(AD(Number(url.searchParams.get('n') ?? 0)));
    res.end(HOST);
  });
  await new Promise<void>((d) => server.listen(0, '0.0.0.0', d));
  O = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.afterAll(() => server.close());

type Look = { tab_id: string; content: string };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const LEFT = 'moved on in a way Chord couldn’t follow';

/** Watches the agent's cards for `ms`: a Send data card refused, any other allowed. */
async function watch(popover: Page, ms: number) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const card = popover.getByRole('alertdialog').first();
    if (await card.isVisible().catch(() => false)) {
      const text = (await card.textContent(GONE).catch(() => '')) ?? '';
      await popover.waitForTimeout(650);
      const labels = /Send data to /.test(text) ? ['Don’t'] : ['Allow for now', 'Allow once', 'Allow'];
      for (const label of labels) {
        const b = card.getByRole('button', { name: label, exact: true });
        if (await b.count()) { await b.click(GONE).catch(() => undefined); break; }
      }
    }
    await popover.waitForTimeout(200);
  }
}

test('GHSA-282j: a frame leaving unfollowed in an agent’s tab: its steps refused, said plainly, until the user reloads; ads moving on never trip', async () => {
  test.setTimeout(480_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch(profile, { CHORD_AGENTS: '1' });
  try {
    await expect.poll(async () => (await agents(app)).serving).toBeTruthy();
    const mcp = relay(profile);
    await mcp.request('initialize', CODEX);
    const popover = await pageWhere(app, isPopover);
    /** A call with its cards watched until it answers. */
    const calm = async (name: string, args: Record<string, unknown>) => {
      const calling = mcp.call(name, args);
      let done = false;
      void calling.then(() => { done = true; });
      while (!done) await watch(popover, 400);
      return calling;
    };
    const click = async (tab: string, name: string) => {
      const look = (JSON.parse((await mcp.call('snapshot', { tab_id: tab })).text) as Look).content;
      const ref = new RegExp(`- button "${name}" \\[ref=(e\\d+)\\]`).exec(look)?.[1];
      expect(ref, look).toBeDefined();
      return (await calm('click', { tab_id: tab, ref: ref! })).text;
    };
    const outcomes: Record<string, string> = {};
    // A second tab of the site, open before the trip: refused after it too.
    const second = JSON.parse((await calm('open_tab', { url: `${O}/host?c=second`, snapshot: true })).text) as Look;
    await sleep(1000);
    for (const c of ['leave', 'ads']) {
      const opened = JSON.parse((await calm('open_tab', { url: `${O}/host?c=${c}`, snapshot: true })).text) as Look;
      await sleep(1500);
      await click(opened.tab_id, 'Go');
      await watch(popover, 4000);
      const next = await click(opened.tab_id, 'Plain');
      outcomes[c] = next.includes(LEFT) ? 'tripped' : 'acting';
      if (c !== 'leave') continue;
      expect(await click(second.tab_id, 'Plain'), 'another tab already on the site').toContain(LEFT);
      // The same site in a fresh tab: refused too, till the user reloads or closes this one.
      expect((await calm('open_tab', { url: `${O}/host?c=plain` })).text, 'a fresh tab of the site').toContain(LEFT);
      // Refused for good, a navigation too, until the user reloads the page.
      expect((await calm('navigate', { tab_id: opened.tab_id, url: `${O}/host?c=plain` })).text).toContain(LEFT);
      // The page's own reload (Chord's crash reload, a navigation with no page behind it): still refused.
      await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((w) => w.getURL() === u)!.reload(), `${O}/host?c=leave`);
      await sleep(2500);
      expect(await click(opened.tab_id, 'Plain'), 'a reload you didn’t ask for').toContain(LEFT);
      // Your Reload (the sidebar's): cleared. The tab is yours from there (S18 M2e-1), so the agent hears that instead.
      const shell = await pageWhere(app, isShell);
      const nodeId = await shell.getByRole('region', { name: 'Codex’s tabs' }).locator('[data-agent-tab]').filter({ hasText: /Host leave/ }).first().getAttribute('data-agent-tab');
      await shell.evaluate((id) => (window as unknown as { chord: { tab: { reload(id: string): Promise<void> } } }).chord.tab.reload(id), nodeId!);
      await sleep(2500);
      expect(await click(opened.tab_id, 'Plain'), 'your reload clears it').not.toContain(LEFT);
    }
    expect(outcomes).toEqual({ leave: 'tripped', ads: 'acting' });
    mcp.child.stdin!.end();
    await mcp.exited;
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
