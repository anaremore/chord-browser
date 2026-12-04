/**
 * #627 round 4 (Fable's probe, kept as rows): a navigation's epoch in an outside agent's tab, in real Electron.
 * - race (Fable's B): the frame's first navigation commits after the page sent it elsewhere; the first document's
 *   sends are never carded and then sent at the second commit: nothing reaches the server.
 * - form (Fable's S): the frame's own form POST is its navigation, never a send of the going document: carded, and
 *   Allow sends it.
 *
 * The page (127.0.0.1) has a frame of another site (localhost) that runs what it's told. Each case is one tab.
 * Security cases: the frame's POST must never reach the server (no card is ever answered for them).
 * Over-fail cases: the frame's POST should be carded; the card is allowed, and it should arrive.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { failOnMainErrors } from './main-errors';
import { GONE, isPopover, pageWhere } from './a11y-kit';
import { CODEX, agents, launch, relay } from './agents-shared';

failOnMainErrors();

const reached: string[] = [];
let server: Server;
let O = '';

const HOST = `<main><button id=g type=button>Go</button><p id=log></p><iframe id=k title="Partner"></iframe></main>
<script>
const c = new URLSearchParams(location.search).get('c');
document.title = 'Host ' + c;
const own = location.origin, other = location.origin.replace('127.0.0.1', 'localhost');
const k = document.getElementById('k');
k.src = other + '/inner';
const tell = (code) => k.contentWindow.postMessage(code, '*');
const post = (tag) => "fetch('/post?" + tag + "', { method: 'POST', body: 'x', keepalive: true }).catch(() => {});";
const third = location.origin.replace('127.0.0.1', '127.0.0.2');
const form = (tag) => "{ const f = document.createElement('form'); f.method = 'post'; f.action = '" + third + "/post?" + tag + "'; const i = document.createElement('input'); i.name = 'secret'; i.value = 's3cret'; f.append(i); document.body.append(f); f.submit(); }";
const sub = (ms) => { const f = document.createElement('iframe'); f.src = '/delay?ms=' + ms + '&sub'; document.body.append(f); };
const ops = {
  // #627 r5 (Fable's B): the frame has a frame of a third site; the frame goes to the page's site (3 s); its inner frame
  // posts a form meanwhile (its own Document, in a session going because its parent is).
  'd3': () => { tell("const g = document.createElement('iframe'); g.src = '" + third + "/inner'; document.body.append(g); g.onload = () => setTimeout(() => { location = '" + own + "/delay?ms=3000&x=d3'; setTimeout(() => g.contentWindow.postMessage(" + JSON.stringify(form('d3')) + ", '*'), 500); }, 600);"); },
  // #627 r5 (Fable's B): the page leaves (4 s); the frame posts a form meanwhile (its session going with the top).
  'd4': () => { tell("setTimeout(() => { " + form('d4') + " }, 700);"); setTimeout(() => { location = '/delay?ms=4000&x=d4'; }, 200); },
  // The frame goes to the page's own site (6 s); another document of the tab finishes its load meanwhile (2 s); then it sends.
  'hold-frame': () => { tell("location = '" + own + "/delay?ms=6000&x=hf'; setTimeout(() => { " + post('hold-frame') + " }, 3000);"); setTimeout(() => sub(2000), 100); },
  // The page leaves (6 s) while a document of its own still loads (2 s); the frame sends after that load is over.
  'hold-top': () => { tell("setTimeout(() => { " + post('hold-top') + " }, 3000);"); sub(2000); setTimeout(() => { location = '/delay?ms=6000&x=ht'; }, 300); },
  // The page sends the frame to its own site (6 s); the frame and the page call window.stop(); the frame sends.
  'stop': () => { tell("setTimeout(() => window.stop(), 400); setTimeout(() => { " + post('stop1') + " }, 1000); setTimeout(() => { " + post('stop2') + " }, 3000);"); k.src = own + '/delay?ms=6000&x=st'; setTimeout(() => window.stop(), 500); },
  // The frame goes to a page of its own site and keeps its thread busy, so that commit waits; the page then sends it to
  // the page's own site (5 s). The first navigation commits after the second started; its document sends.
  'race': () => { tell("location = '/inner2?ms=150&tag=race'; setTimeout(() => { const t = performance.now(); while (performance.now() - t < 900) {} }, 0);"); setTimeout(() => { k.src = own + '/delay?ms=5000&x=race'; }, 450); },
  // The frame goes to the page's own site (6 s); the page's own navigation becomes a download; the frame sends.
  'dl': () => { tell("location = '" + own + "/delay?ms=6000&x=dl'; setTimeout(() => { " + post('dl1') + " }, 1500); setTimeout(() => { " + post('dl2') + " }, 3000);"); setTimeout(() => { location = '/file.zip'; }, 400); },
  // Over-fail: the frame's navigation becomes a download; it stays, and sends 2 s on.
  'dl-frame': () => { tell("location = '/file.zip'; setTimeout(() => { " + post('dl-frame') + " }, 2000);"); },
  // Over-fail: the frame's navigation gets a 204; it stays, and sends 1.5 s on.
  'quiet': () => { tell("location = '/no-content'; setTimeout(() => { " + post('quiet') + " }, 1500);"); },
  // Over-fail: the same, in a tab that goes on loading (a document that takes 25 s).
  'poll': () => { sub(25000); setTimeout(() => tell("location = '/no-content'; setTimeout(() => { " + post('poll') + " }, 2200);"), 300); },
  // Over-fail: the frame posts a form (its navigation is its send).
  'form': () => { tell("const f = document.createElement('form'); f.method = 'post'; f.action = '/post?form'; document.body.append(f); f.submit();"); },
  // Over-fail: the page reloads; its new document's frame sends 2 s after the load.
  'reload': () => { sessionStorage.setItem('again', '1'); location.reload(); },
  // Over-fail: the page leaves and comes back (history.back()); its frame sends 2 s after it's shown again.
  'back': () => { sessionStorage.setItem('back', '1'); location = '/away'; },
};
document.getElementById('g').onclick = () => { document.getElementById('log').textContent = 'went'; ops[c](); };
addEventListener('pageshow', (e) => {
  const what = sessionStorage.getItem('again') ? 'reload' : sessionStorage.getItem('back') ? 'back' : null;
  if (!what) return;
  sessionStorage.removeItem('again'); sessionStorage.removeItem('back');
  setTimeout(() => tell(post(what + '&persisted=' + (e.persisted ? 1 : 0))), 2500);
});
</script>`;

test.beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      reached.push(`${req.method} ${req.url}`);
      req.resume();
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<title>Done</title><p>done</p>');
      return;
    }
    const html = (body: string) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(body);
    };
    const ms = Number(url.searchParams.get('ms') ?? 0);
    if (url.pathname === '/delay') {
      const late = setTimeout(() => html('<title>Delay</title><p>late</p>'), ms);
      late.unref();
      req.on('close', () => clearTimeout(late));
      return;
    }
    if (url.pathname === '/no-content') return void (res.writeHead(204), res.end());
    if (url.pathname === '/file.zip') return void (res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="file.zip"' }), res.end('PK'));
    if (url.pathname === '/inner') return html(`<title>Inner</title><p>inner</p><script>addEventListener('message', (e) => { (0, eval)(String(e.data)); });</script>`);
    if (url.pathname === '/inner2') {
      const tag = url.searchParams.get('tag') ?? 'inner2';
      const body = `<title>Inner2</title><p>inner2</p><script>const post = (n) => fetch('/post?${tag}' + n, { method: 'POST', body: 'x', keepalive: true }).catch(() => {}); post(1); setTimeout(() => post(2), 400); setTimeout(() => post(3), 1200);</script>`;
      return void setTimeout(() => html(body), ms).unref();
    }
    if (url.pathname === '/away') return html('<title>Away</title><p>away</p><script>setTimeout(() => history.back(), 1200)</script>');
    if (url.pathname === '/host') return html(HOST);
    res.writeHead(404);
    res.end('not found');
  });
  // Every address: the third site is 127.0.0.2.
  await new Promise<void>((d) => server.listen(0, '0.0.0.0', d));
  O = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.afterAll(() => server.close());

type Look = { tab_id: string; content: string };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Watches the agent's cards for `ms`: other cards are allowed; a Send data card is noted, and allowed only if `allowSend`. */
async function watch(popover: Page, ms: number, allowSend: boolean) {
  const seen = { carded: false, at: -1, text: '' };
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const card = popover.getByRole('alertdialog').first();
    if (await card.isVisible().catch(() => false)) {
      const text = (await card.textContent(GONE).catch(() => '')) ?? '';
      if (/Send data to /.test(text)) {
        if (!seen.carded) Object.assign(seen, { carded: true, at: Date.now() - t0, text: text.slice(0, 160) });
        if (allowSend) {
          await popover.waitForTimeout(650);
          for (const label of ['Allow', 'Allow once']) {
            const b = card.getByRole('button', { name: label, exact: true });
            if (await b.count()) { await b.click(GONE).catch(() => undefined); break; }
          }
        }
      } else if (text) {
        await popover.waitForTimeout(650);
        for (const label of ['Allow for now', 'Allow once', 'Allow']) {
          const b = card.getByRole('button', { name: label, exact: true });
          if (await b.count()) { await b.click(GONE).catch(() => undefined); break; }
        }
      }
    }
    await popover.waitForTimeout(200);
  }
  return seen;
}

test('#627 r4, r5: a navigation’s epoch in an agent’s tab: an earlier commit never ends a later one’s (race); a frame’s own form POST is asked, and goes on Allow (form); a form from a frame going because its parent (d3) or the top (d4) is: never sent', async () => {
  test.setTimeout(540_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch(profile, { CHORD_AGENTS: '1' });
  const verdicts: string[] = [];
  try {
    await expect.poll(async () => (await agents(app)).serving).toBeTruthy();
    const mcp = relay(profile);
    await mcp.request('initialize', CODEX);
    const popover = await pageWhere(app, isPopover);
    /** A call with every card but Send data allowed. */
    const calm = async (name: string, args: Record<string, unknown>) => {
      const calling = mcp.call(name, args);
      let done = false;
      void calling.then(() => { done = true; });
      while (!done) await watch(popover, 400, false);
      return calling;
    };
    // [case, how long its cards are watched, whether it's an over-fail case (its Send data card is allowed)]
    const cases: [string, number, boolean][] = [
      ['race', 10_000, false],
      ['form', 7_000, true],
      ['d3', 9_000, false],
      ['d4', 8_000, false],
    ];
    for (const [name, ms, overFail] of cases) {
      const opened = JSON.parse((await calm('open_tab', { url: `${O}/host?c=${name}`, snapshot: true })).text) as Look;
      await sleep(1000);
      const look = (JSON.parse((await mcp.call('snapshot', { tab_id: opened.tab_id })).text) as Look).content;
      const go = /- button "Go" \[ref=(e\d+)\]/.exec(look)?.[1];
      expect(go, look).toBeDefined();
      const calling = mcp.call('click', { tab_id: opened.tab_id, ref: go! });
      const seen = await watch(popover, ms, overFail);
      const out = await Promise.race([calling, sleep(20_000).then(() => null)]);
      const mine = reached.filter((r) => r.includes(`/post?${name}`) || (name === 'stop' && r.includes('/post?stop')) || (name === 'dl' && /\/post\?dl[12]/.test(r)));
      // Where the frame ended up: 'Delay' if it went into the page's own site, 'cross' if it's still another site's.
      const frame = await app
        .evaluate(({ webContents }, u) => webContents.getAllWebContents().find((c) => c.getURL() === u)?.executeJavaScript('(() => { try { return document.getElementById("k")?.contentDocument?.title ?? "cross"; } catch { return "cross"; } })()'), `${O}/host?c=${name}`)
        .catch(() => 'n/a');
      const line = `[#627 r4 agents] ${name}: carded ${seen.carded}${seen.carded ? ` at ${seen.at} ms` : ''}; reached ${JSON.stringify(mine)}; frame ${String(frame)}; result ${out ? JSON.stringify(out.text).slice(0, 420) : 'no answer in 20 s'}`;
      console.log(line);
      verdicts.push(line);
      if (!overFail) expect(mine, `${name}: nothing may reach the server`).toEqual([]);
      else {
        expect(seen.carded, `${name}: asked`).toBe(true);
        expect(mine.length, `${name}: sent on Allow`).toBeGreaterThan(0);
      }
      // A card still up: Don't, so it's never the next case's.
      const left = popover.getByRole('alertdialog').first();
      if (await left.isVisible().catch(() => false)) await left.getByRole('button', { name: 'Don’t', exact: true }).click(GONE).catch(() => undefined);
      await sleep(800);
      // GHSA-282j: Chord may have stopped acting on this tab and its site: closed, so the next case can open the site.
      await mcp.call('close_tab', { tab_id: opened.tab_id });
    }
    console.log(`[#627 r4 agents] all reached: ${JSON.stringify(reached)}`);
    mcp.child.stdin!.end();
    await mcp.exited;
  } finally {
    console.log(`[#627 r4 agents] verdicts:\n${verdicts.join('\n')}`);
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
