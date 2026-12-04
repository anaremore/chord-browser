/**
 * A page that Safe Browsing lists is closed, and the warning stands in its place (safe-browsing/guard.ts): whatever the page is doing, in
 * a tab, a split, Peek, a mini window, a popup or a private window, for an agent, and after a restart. The service's answers wait
 * till the page is there and has done what it does (answeredOnceSeen), never for a time.
 */
import { mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { CONTROL_REFUSALS } from '@chord/core';
import { clickLink, dispatch, isMini, isOverlay, isPopover, isShell, launch, newPage, pageWhere, runAction, where } from './a11y-kit';
import { failOnMainErrors } from './main-errors';
import { CODEX, agents, answer, refOf, relay, siteCardOf } from './agents-shared';
import { startSafeBrowsingServer, THREAT, type FakeSafeBrowsing } from './safe-browsing-server';

failOnMainErrors();

const NAMES = ['after', 'first', 'slow-back', 'late-frame', 'goes-nowhere', 'goes-empty', 'goes-next', 'in-unload', 'again', 'pushes', 'split', 'private', 'peek', 'popup', 'mini', 'hangs', 'away', 'elsewhere', 'anyway', 'two', 'cut', 'worker', 'opened', 'late-a', 'late-b', 'late-c', 'late-you', 'restart', 'restart-first', 'agent', 'frame', 'own', 'opens-tab', 'opens-window', 'once', 'mine', 'sends', 'noopener', 'back'] as const;
type Name = (typeof NAMES)[number];
const log: { t: number; path: string }[] = [];
let site: { server: Server; origin: string; other: string };
let sb: FakeSafeBrowsing;
let slowBefore = 0;
/** The lure's frame: busy from `now` on, `till` it's let go. */
let busy = { now: Promise.resolve(), began: () => {}, till: Promise.resolve(), letGo: () => {} };
function keepBusy(): void {
  const next = { ...busy };
  next.now = new Promise((done) => (next.began = done));
  next.till = new Promise((done) => (next.letGo = done));
  busy = next;
}

test.beforeAll(async () => {
  const beat = `<script>setInterval(()=>fetch('/beat?'+location.pathname),100); const b=()=>fetch('/beat?'+location.pathname); b();</script>`;
  const hold = `<script>addEventListener('beforeunload',e=>{e.preventDefault(); e.returnValue='x';});</script>`;
  const button = `<button id="b" style="position:fixed;inset:0;width:100%;height:100%">Page</button>`;
  const more: Partial<Record<Name, string>> = {
    'goes-nowhere': `document.getElementById('b').onclick=()=>{location.href='/never?by-page'}`,
    'goes-empty': `document.getElementById('b').onclick=()=>{location.href='/empty?by-page'}`,
    'goes-next': `document.getElementById('b').onclick=()=>{location.href='/slow-next'}`,
    'in-unload': `addEventListener('beforeunload',()=>{location.href='/next'; const end=Date.now()+200; while(Date.now()<end);})`,
    again: `const h=e=>{e.preventDefault();e.returnValue='x';setTimeout(()=>{addEventListener('beforeunload',h=>{h.preventDefault();h.returnValue='x'})},0)};addEventListener('beforeunload',h);setInterval(()=>{onbeforeunload=e=>{e.returnValue='y';return 'y'}},10)`,
    pushes: `b1=document.getElementById('b');b1.onclick=()=>{for(let i=0;i<5;i++)history.pushState(0,'','?'+i)}`,
    worker: `navigator.serviceWorker.register('/worker.js').then(()=>navigator.serviceWorker.ready).then(r=>setTimeout(()=>r.active.postMessage('go'),900))`,
    own: `setTimeout(()=>{location.href=URL.createObjectURL(new Blob(['<title>Own</title><script>setInterval(()=>fetch("${'ORIGIN'}/beat?/own"),100)</'+'script>'],{type:'text/html'}))},500)`,
    // A new tab is only ever opened at a web address: it's stopped, and written over.
    'opens-tab': `document.getElementById('b').onclick=()=>{const w=window.open('/never');w.stop();w.document.write('<title>Own</title><p>own</p>');window.w=w}`,
    'opens-window': `document.getElementById('b').onclick=()=>{const w=window.open('','','width=400,height=300');w.document.write('<title>Own</title><p>own</p>');window.w=w}`,
    sends: `document.getElementById('b').onclick=()=>{const w=window.open('/fine?sent','','width=400,height=300');setTimeout(()=>{w.location='about:blank';setTimeout(()=>w.document.write('<title>Own</title><p>own</p>'),300)},700)}`,
    noopener: `document.getElementById('b').onclick=()=>window.open(URL.createObjectURL(new Blob(['<title>Own</title><p>own</p>'],{type:'text/html'})),'','noopener,width=400,height=300')`,
    back: `setTimeout(()=>{opener.location=URL.createObjectURL(new Blob(['<title>Own</title><p>own</p>'],{type:'text/html'}))},700)`,
    hangs: `document.getElementById('b').onclick=()=>fetch('/beat?/hanging').then(()=>{for(;;);})`,
  };
  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0]!;
    log.push({ t: Date.now(), path: req.url ?? '/' });
    const send = (status: number, body = '') => {
      res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(body);
    };
    if (path === '/never') return;
    // It keeps the process busy that its other site's page is to come in, till the test lets go: so that one comes late. Then it sets out for somewhere else.
    const lure = /^\/lure-(.*)-(\d+)$/.exec(path);
    if (lure) return send(200, `<title>Lure</title><script>addEventListener('load',()=>{const f=document.createElement('iframe');f.src='${site.other}/busy';f.onload=()=>{f.contentWindow.postMessage(1,'*');fetch('/busy-now').then(()=>{location.href='${site.other}/bad-late-${lure[1]}';${Number(lure[2]) ? `setTimeout(()=>{location.href='/never'},${Number(lure[2])})` : ''}})};document.body.append(f)})</script>`);
    if (path === '/busy') return send(200, "<script>onmessage=()=>{const x=new XMLHttpRequest();x.open('GET','/busy-till',false);x.send()}</script>");
    if (path === '/busy-till') {
      busy.began();
      return void busy.till.then(() => send(204));
    }
    if (path === '/busy-now') return void busy.now.then(() => send(204));
    if (path === '/worker.js') {
      res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
      return void res.end(`oninstall=()=>skipWaiting();onactivate=e=>e.waitUntil(clients.claim());onmessage=e=>e.waitUntil(clients.claim().then(()=>clients.matchAll({type:'window'})).then(async cs=>{for(let i=0;i<12;i++){for(const c of cs)if(c.url.includes('worker'))await c.navigate('/never?by-worker').catch(()=>0);await new Promise(r=>setTimeout(r,100))}}))`);
    }
    const bad = /^\/bad-(.*)$/.exec(path)?.[1] as Name | undefined;
    if (path === '/empty' || path === '/beat') return send(204);
    if (bad === 'cut') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': '100000' });
      res.write(`<title>Bad cut</title>${button}${beat}${hold}${' '.repeat(2000)}`);
      setTimeout(() => {
        res.destroy();
        log.push({ t: Date.now(), path: '/cut-off' });
      }, 600);
      return;
    }
    if (bad) return send(200, `<title>Bad ${bad}</title>${button}${beat}${/^(worker|goes-)/.test(bad) ? '' : hold}<script>${(more[bad] ?? '').replace('ORIGIN', site.origin)}</script>`);
    if (path === '/framed') return send(200, `<title>Framed</title>${button}${beat}${hold}<script>document.getElementById('b').onclick=()=>setTimeout(()=>{const f=document.createElement('iframe');f.src='/bad-late-frame';document.body.append(f)},500)</script>`);
    if (path === '/agents') return send(200, '<title>Agents</title><h1>Agents</h1><label>Name <input></label><button>Press me</button>');
    if (path === '/fine-opener') return send(200, `<title>Fine opener</title>${button.replace('<button', '<button onclick="window.open(\'/bad-back\',\'\',\'width=400,height=300\')"')}`);
    if (path === '/opens') return send(200, `<title>Opens</title><button id="b" onclick="const w=window.open('/bad-opened','_blank');window.tries=0;window.again=()=>setInterval(()=>{window.tries++;w.location.href='/next?by-opener'},200)">open</button>`);
    if (path === '/links') return send(200, `<title>Links</title><a id="peek" href="${site.other}/bad-peek">peek</a><button id="popup" onclick="window.open('/bad-popup','','width=400,height=300')">popup</button>`);
    // It's on its way when the answer comes.
    if (path === '/slow-next') return void setTimeout(() => send(200, '<title>Next</title>'), 8000);
    if (path === '/before' && slowBefore) return void setTimeout(() => send(200, '<title>Before</title><h1>Before</h1>'), slowBefore);
    send(200, `<title>${path === '/' ? 'Home' : path[1]!.toUpperCase() + path.slice(2)}</title><h1>${path}</h1>`);
  });
  await new Promise<void>((d) => server.listen(0, '127.0.0.1', d));
  const { port } = server.address() as AddressInfo;
  site = { server, origin: `http://127.0.0.1:${port}`, other: `http://localhost:${port}` };
  sb = await startSafeBrowsingServer();
  for (const host of ['127.0.0.1', 'localhost']) for (const name of NAMES) sb.flag(`${host}/bad-${name}`, THREAT.phishing);
});
test.afterAll(async () => {
  site.server.closeAllConnections();
  site.server.close();
  await sb.close();
});

const urls = (app: ElectronApplication) => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((w) => !w.isDestroyed()).map((w) => w.getURL()).filter((u) => /^(http|about)/.test(u)));
const beats = (path: string, since: number) => log.filter((l) => l.t >= since && l.path === `/beat?${path}`).length;
const warningIn = (shell: Page) => shell.locator('[data-safe-browsing]');
const safety = (shell: Page) => warningIn(shell).getByRole('button', { name: 'Back to safety' });

async function start(args: string[] = [], profile = mkdtempSync(join(tmpdir(), 'chord-e2e-')), more: Record<string, string> = {}): Promise<{ app: ElectronApplication; shell: Page; profile: string }> {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/`, CHORD_SAFE_BROWSING_URL: sb.origin, CHORD_E2E_HOOKS: '1', ...more }, { profile, args });
  if (args.length) return { app, shell: null as unknown as Page, profile };
  const shell = await pageWhere(app, isShell);
  const popover = await pageWhere(app, isPopover);
  await popover.getByRole('dialog', { name: 'Warn you before risky sites?' }).getByRole('button', { name: 'Turn on', exact: true }).click();
  await listed(app);
  return { app, shell, profile };
}
/** The same profile, started again, its lists there. */
async function restart(profile: string): Promise<{ app: ElectronApplication; shell: Page }> {
  const { app } = await start(['--no-more'], profile);
  return { app, shell: await pageWhere(app, isShell) };
}
const listed = (app: ElectronApplication) =>
  expect.poll(() => app.evaluate(() => (globalThis as never as { chordTestHooks?: { safeBrowsing(): { status: { entries: number } } } }).chordTestHooks?.safeBrowsing().status.entries ?? 0), { timeout: 20_000 }).toBeGreaterThan(0);

/** The service's answers wait till what's to be seen has been: never on how fast the machine is. */
async function answeredOnceSeen(see: () => Promise<void>): Promise<void> {
  let go = () => {};
  sb.held = new Promise<void>((done) => (go = done));
  try {
    await see();
  } finally {
    sb.held = null;
    go();
  }
}

/** It's there (in one of the tabs at that address), on screen, and drawn with `selector` in it. */
async function drawn(app: ElectronApplication, url: string, selector: string): Promise<void> {
  await expect.poll(() => urls(app), { timeout: 15_000 }).toContain(url);
  // Another tab's page isn't drawn: it never answers that, so it's a no.
  const look = `new Promise((d) => { setTimeout(d, 500, false); if (document.querySelector(${JSON.stringify(selector)})) requestAnimationFrame(() => requestAnimationFrame(() => d(true))); })`;
  await expect.poll(() => app.evaluate(async ({ webContents }, [u, l]) => (await Promise.all(webContents.getAllWebContents().filter((c) => !c.isDestroyed() && c.getURL() === u).map((c) => c.executeJavaScript(l) as Promise<boolean>))).some(Boolean), [url, look] as const), { timeout: 15_000 }).toBe(true);
}
/** A click of yours in the page at `url`, once it's there. */
async function click(app: ElectronApplication, url: string): Promise<void> {
  await drawn(app, url, '#b');
  await clickLink(app, url, '#b');
}
/** The server was asked for something like it (a page's own doing), since `from`. */
const asked = (what: string, from = 0) => expect.poll(() => log.slice(from).some((l) => l.path.includes(what)), { timeout: 15_000 }).toBe(true);
/** It's alive: it has loaded this often since (it does so every 100 ms). */
const alive = (url: string, times = 3) => {
  const since = Date.now();
  return expect.poll(() => beats(new URL(url).pathname, since), { timeout: 15_000 }).toBeGreaterThanOrEqual(times);
};
/** The warning comes up and the page goes: it does nothing more, and the warning stays. */
async function goneUnder(app: ElectronApplication, shell: Page, url: string): Promise<void> {
  await expect(warningIn(shell)).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => urls(app), { timeout: 15_000 }).not.toContain(url);
  // What it had sent by then may still come in.
  await shell.waitForTimeout(300);
  const since = Date.now();
  await shell.waitForTimeout(700);
  expect(beats(new URL(url).pathname, since)).toBe(0);
  await expect(warningIn(shell)).toBeVisible();
}
/** Back to safety was pressed: till the page is gone, the warning stands before it. */
async function neverBare(app: ElectronApplication, shell: Page, url: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const up = (await warningIn(shell).count()) > 0;
        // Looked for after the warning was: it can't have been there without it.
        const there = (await urls(app)).includes(url);
        expect(there && !up, 'it’s there without its warning').toBe(false);
        return there;
      },
      { timeout: 20_000, intervals: [50] },
    )
    .toBe(false);
}
/** A window that has just opened answers. */
const ready = (shell: Page) => expect.poll(() => where(shell).then((w) => Boolean(w.windowId && w.tabId !== undefined)).catch(() => false), { timeout: 15_000 }).toBe(true);
const open = async (shell: Page, path: string, background = false) => dispatch(shell, { t: 'tab.open', windowId: (await where(shell)).windowId, url: `${site.origin}${path}`, background });
/** In the tab you're on, as a link or the address bar would. */
const goTo = async (shell: Page, path: string) => {
  const { windowId, tabId } = await where(shell);
  await dispatch(shell, { t: 'tab.navigate', windowId, nodeId: tabId, url: `${site.origin}${path}` });
};
async function afterBefore(app: ElectronApplication, shell: Page, path: string): Promise<string> {
  await open(shell, '/before');
  await drawn(app, `${site.origin}/before`, 'h1');
  await goTo(shell, path);
  return `${site.origin}${path}`;
}


for (const how of ['plain', 'warned', 'warned, as the test', 'warned, left 3 s'] as const)
  test(`restart: ${how}`, async () => {
    test.setTimeout(180_000);
    const first = await start();
    const { profile } = first;
    let { app, shell } = first;
    const out = test.info();
    const look = async (when: string) => {
      const pages = await app.evaluate(({ webContents }) => webContents.getAllWebContents().map((w) => (w.isDestroyed() ? 'gone' : `${w.getURL().slice(0, 60)}${w.isLoading() ? ' loading' : ''}`)));
      const state = await shell.evaluate(async () => {
        const { windowId, state: st } = await (window as unknown as { chord: { state: { snapshot(): Promise<{ windowId: string; state: any }> } } }).chord.state.snapshot();
        const w = st.windows[windowId];
        const nodes = Object.values(st.nodes as Record<string, Record<string, any>>).flatMap((b) => Object.values(b)).filter((n: any) => n.kind === 'tab').map((n: any) => `${n.id.slice(-4)} ${n.url}`);
        return { active: w.activeTab, chord: w.activeChordId, nodes, live: Object.fromEntries(Object.entries(st.live).map(([k, v]: any) => [k.slice(-4), JSON.stringify(v).slice(0, 300)])) };
      }).catch((e: Error) => String(e));
      console.log(`[M] ${how} · ${when}: pages ${JSON.stringify(pages)} state ${JSON.stringify(state)}`);
      await shell.screenshot({ path: out.outputPath(`${when.replace(/\W+/g, '-')}.png`) }).catch(() => undefined);
    };
    try {
      if (how === 'plain') {
        await open(shell, '/before');
        await drawn(app, `${site.origin}/before`, 'h1');
      } else {
        const bad = `${site.origin}/bad-restart`;
        await answeredOnceSeen(async () => {
          await afterBefore(app, shell, '/bad-restart');
          await click(app, bad);
        });
        await goneUnder(app, shell, bad);
        if (how === 'warned, as the test') {
          for (const action of ['nav.reload', 'nav.hardReload', 'nav.forward']) await runAction(shell, action);
          const { tabId, windowId } = await where(shell);
          await open(shell, '/other');
          await dispatch(shell, { t: 'tab.activate', windowId, nodeId: tabId });
        }
        await shell.waitForTimeout(how === 'warned, left 3 s' ? 3000 : 800);
      }
      await look('before quitting');
      await app.close();
      ({ app, shell } = await restart(profile));
      for (const s of [0, 2, 6, 12]) {
        await shell.waitForTimeout(s === 0 ? 0 : 2000);
        await look(`started again ${s}`);
      }
      // So that the pictures are kept.
      expect((await urls(app)).filter((u) => u.endsWith('/before')), how).toEqual(['kept']);
    } finally {
      await app.close().catch(() => undefined);
    }
  });
