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
async function look(app: ElectronApplication, shell: Page, when: string): Promise<void> {
  const pages = await app.evaluate(({ webContents, BaseWindow }) => ({ all: webContents.getAllWebContents().map((w) => (w.isDestroyed() ? 'gone' : `${w.getURL().slice(0, 60)}${w.isLoading() ? ' loading' : ''}`)), windows: BaseWindow.getAllWindows().map((w) => `${w.isVisible()} ${w.isFocused()} ${w.isMinimized()} ${JSON.stringify(w.getBounds())}`) }));
  const state = await shell.evaluate(async () => {
    const { windowId, state: st } = await (window as unknown as { chord: { state: { snapshot(): Promise<{ windowId: string; state: any }> } } }).chord.state.snapshot();
    const w = st.windows[windowId];
    const nodes = Object.values(st.nodes as Record<string, Record<string, any>>).flatMap((b) => Object.values(b)).filter((n: any) => n.kind === 'tab').map((n: any) => `${n.id.slice(-4)} ${n.section} ${n.url}`);
    return { windows: Object.keys(st.windows).length, active: Object.values(w.activeTab).map((a: any) => a?.slice(-4)), nodes, live: Object.fromEntries(Object.entries(st.live).map(([k, v]: any) => [k.slice(-4), JSON.stringify(Object.fromEntries(Object.entries(v).filter(([, x]) => x)))])) };
  }).catch((e: Error) => String(e));
  console.log(`[M] ${when}: ${JSON.stringify(pages)} state ${JSON.stringify(state)} says ${(await shell.evaluate(() => document.body.innerText).catch(String)).replace(/\s+/g, ' ').slice(0, 300)}`);
  await shell.screenshot({ path: test.info().outputPath(`${when.replace(/\W+/g, '-')}.png`) }).catch(() => undefined);
}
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

test('in your tab: it goes whatever it says and does, and Back to safety is the page before it', async () => {
  test.setTimeout(300_000);
  const { app, shell } = await start();
  try {
    for (const name of ['after', 'goes-nowhere', 'goes-empty', 'goes-next', 'in-unload', 'again', 'pushes', 'cut'] as const)
      await test.step(name, async () => {
        const from = log.length;
        const url = `${site.origin}/bad-${name}`;
        await answeredOnceSeen(async () => {
          await afterBefore(app, shell, `/bad-${name}`);
          await click(app, url);
          const does = ({ 'goes-nowhere': '/never?by-page', 'goes-empty': '/empty?by-page', 'goes-next': '/slow-next', cut: '/cut-off' } as Partial<Record<Name, string>>)[name];
          if (does) await asked(does, from);
          if (name === 'pushes') await expect.poll(() => urls(app)).toContain(`${url}?4`);
          else await alive(url);
        });
        await goneUnder(app, shell, url);
        await safety(shell).click();
        await expect(warningIn(shell)).toHaveCount(0);
        await drawn(app, `${site.origin}/before`, 'h1');
        expect((await urls(app)).filter((u) => /bad|next|never|empty/.test(u)), name).toEqual([]);
        await runAction(shell, 'tab.close');
        await expect.poll(() => urls(app)).not.toContain(`${site.origin}/before`);
      });

    await test.step('a frame that’s flagged long after', async () => {
      const url = `${site.origin}/framed`;
      await answeredOnceSeen(async () => {
        await afterBefore(app, shell, '/framed');
        await click(app, url);
        await asked('/bad-late-frame');
      });
      await goneUnder(app, shell, url);
      // Back, as a key or the toolbar's button does it, is Back to safety.
      await shell.getByRole('button', { name: 'Back', exact: true }).click();
      await expect(warningIn(shell)).toHaveCount(0);
      await expect.poll(() => urls(app)).toContain(`${site.origin}/before`);
    });

    await test.step('only you take it down: a worker of the page’s site sends the tab on, and the page that opened it', async () => {
      const url = `${site.origin}/bad-worker`;
      await answeredOnceSeen(async () => {
        await afterBefore(app, shell, '/bad-worker');
        await click(app, url);
        await asked('by-worker');
      });
      await goneUnder(app, shell, url);
      // It tries 12 times, every 100 ms.
      await shell.waitForTimeout(1500);
      await expect(warningIn(shell)).toBeVisible();
      await safety(shell).click();
      await expect(warningIn(shell)).toHaveCount(0);
      expect(await urls(app)).not.toContain(url);

      await answeredOnceSeen(async () => {
        await open(shell, '/opens');
        await click(app, `${site.origin}/opens`);
        await drawn(app, `${site.origin}/bad-opened`, '#b');
      });
      await expect(warningIn(shell)).toBeVisible({ timeout: 15_000 });
      const inOpener = (code: string) => app.evaluate(({ webContents }, [u, c]) => webContents.getAllWebContents().find((w) => w.getURL() === u)!.executeJavaScript(c) as Promise<number>, [`${site.origin}/opens`, code] as const);
      await inOpener('again()');
      await expect.poll(() => inOpener('tries'), { timeout: 15_000 }).toBeGreaterThanOrEqual(3);
      // Its window is closed, for the page that opened it too.
      expect(log.filter((l) => l.path.includes('by-opener')).length).toBe(0);
      await expect(warningIn(shell)).toBeVisible();
      expect((await urls(app)).filter((u) => u.includes('bad'))).toEqual([]);
      await safety(shell).click();
      await expect(warningIn(shell)).toHaveCount(0);
    });

    await test.step('first in its tab: Back to safety closes it', async () => {
      await answeredOnceSeen(async () => {
        await open(shell, '/bad-first');
        await click(app, `${site.origin}/bad-first`);
      });
      await goneUnder(app, shell, `${site.origin}/bad-first`);
      await safety(shell).click();
      await expect(warningIn(shell)).toHaveCount(0);
      expect((await urls(app)).filter((u) => /bad|about/.test(u))).toEqual([]);
    });
  } finally {
    await app.close();
  }
});

test('Back to safety pressed while it’s still there, and one that hangs', async () => {
  test.setTimeout(180_000);
  const { app, shell } = await start();
  try {
    await test.step('the page before takes 4 s: the warning stays till it’s gone', async () => {
      const url = `${site.origin}/bad-slow-back`;
      await answeredOnceSeen(async () => {
        await afterBefore(app, shell, '/bad-slow-back');
        await click(app, url);
      });
      try {
        slowBefore = 4000;
        await expect(warningIn(shell)).toBeVisible({ timeout: 15_000 });
        await safety(shell).click();
        await neverBare(app, shell, url);
        await expect(warningIn(shell)).toHaveCount(0);
        await expect.poll(() => urls(app), { timeout: 15_000 }).toContain(`${site.origin}/before`);
      } finally {
        slowBefore = 0;
      }
    });
    await test.step('it hangs: the page before comes, or its tab closes, and it’s never seen again', async () => {
      const url = `${site.origin}/bad-hangs`;
      await answeredOnceSeen(async () => {
        await afterBefore(app, shell, '/bad-hangs');
        await click(app, url);
        await asked('/hanging');
      });
      await expect(warningIn(shell)).toBeVisible({ timeout: 15_000 });
      await safety(shell).click();
      await neverBare(app, shell, url);
      await expect(warningIn(shell)).toHaveCount(0);
    });
  } finally {
    await app.close();
  }
});

test('you, meanwhile: another tab, a split, somewhere else, and Visit anyway', async () => {
  test.setTimeout(180_000);
  const { app, shell } = await start();
  try {
    await test.step('you’re on another tab when the answer comes', async () => {
      const url = `${site.origin}/bad-away`;
      let at = { windowId: '', tabId: '' as string | null };
      await answeredOnceSeen(async () => {
        await afterBefore(app, shell, '/bad-away');
        at = await where(shell);
        await click(app, url);
        await open(shell, '/other');
        await drawn(app, `${site.origin}/other`, 'h1');
      });
      const { windowId, tabId } = at;
      await expect.poll(() => urls(app), { timeout: 15_000 }).not.toContain(url);
      await dispatch(shell, { t: 'tab.activate', windowId, nodeId: tabId });
      await expect(warningIn(shell)).toBeVisible();
      await safety(shell).click();
      await expect(warningIn(shell)).toHaveCount(0);
    });
    await test.step('it’s put in a split before the answer comes', async () => {
      await open(shell, '/other');
      const { tabId: other } = await where(shell);
      const url = `${site.origin}/bad-split`;
      await answeredOnceSeen(async () => {
        await afterBefore(app, shell, '/bad-split');
        const { windowId, tabId } = await where(shell);
        await click(app, url);
        await dispatch(shell, { t: 'split.add', windowId, withId: other, nodeId: tabId, direction: 'row' });
        await expect.poll(async () => (await urls(app)).filter((u) => [url, `${site.origin}/other`].includes(u)).length).toBeGreaterThanOrEqual(2);
      });
      await goneUnder(app, shell, url);
      await safety(shell).click();
      await expect(warningIn(shell)).toHaveCount(0);
      expect((await urls(app)).filter((u) => u.includes('bad'))).toEqual([]);
    });
    await test.step('you go somewhere else while it’s there', async () => {
      const url = `${site.origin}/bad-elsewhere`;
      await answeredOnceSeen(async () => {
        await afterBefore(app, shell, '/bad-elsewhere');
        await click(app, url);
      });
      await expect(warningIn(shell)).toBeVisible({ timeout: 15_000 });
      await goTo(shell, '/next');
      await expect.poll(() => urls(app)).toContain(`${site.origin}/next`);
      await expect(warningIn(shell)).toHaveCount(0);
      expect(await urls(app)).not.toContain(url);
    });
    await test.step('Visit anyway', async () => {
      const url = `${site.origin}/bad-anyway`;
      await answeredOnceSeen(async () => {
        await afterBefore(app, shell, '/bad-anyway');
        await click(app, url);
      });
      await goneUnder(app, shell, url);
      await warningIn(shell).getByText('Details', { exact: true }).click();
      await warningIn(shell).getByRole('button', { name: 'Visit anyway' }).click();
      await expect(warningIn(shell)).toHaveCount(0);
      await alive(url, 10);
      expect(await urls(app)).toContain(url);
      await expect(warningIn(shell)).toHaveCount(0);
    });
  } finally {
    await app.close();
  }
});

test('Peek, a popup window, a private window and a mini window', async () => {
  test.setTimeout(240_000);
  const { app, shell, profile } = await start();
  let running = true;
  try {
    await test.step('a popup window: it closes, and the warning is in a tab', async () => {
      await answeredOnceSeen(async () => {
        await open(shell, '/links');
        await drawn(app, `${site.origin}/links`, '#popup');
        await clickLink(app, `${site.origin}/links`, '#popup');
        await click(app, `${site.origin}/bad-popup`);
      });
      await goneUnder(app, shell, `${site.origin}/bad-popup`);
      await safety(shell).click();
      await expect(warningIn(shell)).toHaveCount(0);
    });
    await test.step('Peek', async () => {
      await open(shell, '/links?peek');
      const { windowId, tabId } = await where(shell);
      await dispatch(shell, { t: 'tab.pin', windowId, nodeId: tabId });
      await drawn(app, `${site.origin}/links?peek`, '#peek');
      await answeredOnceSeen(async () => {
        await clickLink(app, `${site.origin}/links?peek`, '#peek');
        await click(app, `${site.other}/bad-peek`);
      });
      await goneUnder(app, shell, `${site.other}/bad-peek`);
      const overlay = await pageWhere(app, isOverlay);
      await expect(overlay.getByRole('dialog', { name: /^Peek/ })).toHaveCount(0);
      await safety(shell).click();
      await expect(warningIn(shell)).toHaveCount(0);
    });
    await test.step('a private window', async () => {
      await runAction(shell, 'window.newPrivate');
      const own = await newPage(app, isShell, [shell]);
      await ready(own);
      await answeredOnceSeen(async () => {
        await dispatch(own, { t: 'tab.open', windowId: (await where(own)).windowId, url: `${site.origin}/bad-private` });
        await click(app, `${site.origin}/bad-private`);
      });
      await goneUnder(app, own, `${site.origin}/bad-private`);
      await safety(own).click();
      await expect(warningIn(own)).toHaveCount(0);
    });
    await app.close();
    running = false;
    await test.step('a mini window', async () => {
      let go = () => {};
      sb.held = new Promise<void>((done) => (go = done));
      const second = await start(['--single-argument', `${site.origin}/bad-mini`], profile);
      try {
        await pageWhere(second.app, isMini);
        await click(second.app, `${site.origin}/bad-mini`);
        sb.held = null;
        go();
        const own = await pageWhere(second.app, isShell);
        await goneUnder(second.app, own, `${site.origin}/bad-mini`);
      } finally {
        sb.held = null;
        go();
        await second.app.close();
      }
    });
  } finally {
    if (running) await app.close();
  }
});

test('a page that comes after another was set out for: still the one that’s warned of', async () => {
  test.setTimeout(240_000);
  const { app, shell } = await start();
  try {
    for (const [name, gap, first] of [['a', 60, 'the answer'], ['b', 100, 'the answer'], ['c', 300, 'the page'], ['you', 0, 'the page']] as const)
      await test.step(`${name}: ${gap} ms after it, and ${first} comes first`, async () => {
        const bad = `${site.other}/bad-late-${name}`;
        const from = log.length;
        const answers = sb.answers;
        keepBusy();
        try {
          await answeredOnceSeen(async () => {
            await afterBefore(app, shell, `/lure-${name}-${gap}`);
            await asked(`/bad-late-${name}`, from);
            if (name === 'you') await goTo(shell, '/empty?you');
            await asked(name === 'you' ? '/empty?you' : '/never', from);
            // Both are on their way, and neither has come.
            expect(beats(new URL(bad).pathname, 0)).toBe(0);
            if (first === 'the page') {
              busy.letGo();
              await expect.poll(() => beats(new URL(bad).pathname, 0), { timeout: 15_000 }).toBeGreaterThan(0);
            }
          });
          await expect.poll(() => sb.answers, { timeout: 15_000 }).toBeGreaterThan(answers);
          busy.letGo();
          await expect(warningIn(shell)).toBeVisible({ timeout: 15_000 });
        } finally {
          busy.letGo();
        }
        await expect
          .poll(() => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((w) => !w.isDestroyed()).flatMap((w) => [w.getURL(), w.mainFrame.url])), { timeout: 15_000 })
          .not.toContain(bad);
        // What it had sent by then may still come in; then nothing does.
        await shell.waitForTimeout(300);
        const since = Date.now();
        await shell.waitForTimeout(700);
        expect(beats(new URL(bad).pathname, since)).toBe(0);
        await safety(shell).click();
        await expect(warningIn(shell)).toHaveCount(0);
        await runAction(shell, 'tab.close');
      });
  } finally {
    await app.close();
  }
});

test('the history: Visit anyway, then Back; and Chord started again with a warning up', async () => {
  test.setTimeout(180_000);
  const first = await start();
  const { profile } = first;
  let { app, shell } = first;
  try {
    // On the site's other host: this one isn't checked again till a restart.
    await open(shell, '/before');
    await drawn(app, `${site.origin}/before`, 'h1');
    const url = `${site.other}/bad-two`;
    const at = await where(shell);
    await answeredOnceSeen(async () => {
      await dispatch(shell, { t: 'tab.navigate', windowId: at.windowId, nodeId: at.tabId, url });
      await click(app, url);
    });
    await goneUnder(app, shell, url);
    await warningIn(shell).getByText('Details', { exact: true }).click();
    await warningIn(shell).getByRole('button', { name: 'Visit anyway' }).click();
    await drawn(app, url, '#b');
    await runAction(shell, 'nav.back');
    await expect.poll(() => urls(app)).toContain(`${site.origin}/before`);
    expect(await urls(app)).not.toContain(url);
    await expect(warningIn(shell)).toHaveCount(0);

    // Reload and a click on its tab under a warning: nothing.
    const again = `${site.origin}/bad-restart`;
    await answeredOnceSeen(async () => {
      await afterBefore(app, shell, '/bad-restart');
      await click(app, again);
    });
    await goneUnder(app, shell, again);
    for (const action of ['nav.reload', 'nav.hardReload', 'nav.forward']) await runAction(shell, action);
    const { tabId, windowId } = await where(shell);
    await open(shell, '/other');
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: tabId });
    await shell.waitForTimeout(800);
    await expect(warningIn(shell)).toBeVisible();
    expect((await urls(app)).filter((u) => u.includes('bad-restart'))).toEqual([]);
    await look(app, shell, 'before quitting');
    await app.close();

    ({ app, shell } = await restart(profile));
    for (let i = 0; i < 4; i++) {
      await look(app, shell, `again ${i}`);
      await shell.waitForTimeout(2000);
    }
    // The page before it is back.
    await drawn(app, `${site.origin}/before`, 'h1');
    await expect(warningIn(shell)).toHaveCount(0);
    expect((await urls(app)).filter((u) => u.includes('bad-restart'))).toEqual([]);

    // First in its tab: its address is the tab's, and it's warned of again.
    await open(shell, '/bad-restart-first');
    await expect(warningIn(shell)).toBeVisible({ timeout: 15_000 });
    await app.close();
    ({ app, shell } = await restart(profile));
    await expect(warningIn(shell)).toBeVisible({ timeout: 15_000 });
    expect((await urls(app)).filter((u) => u.includes('bad'))).toEqual([]);
  } finally {
    await app.close().catch(() => undefined);
  }
});

test('what a page wrote itself goes with it: in its place, in a tab and in a window; it’s asked about once', async () => {
  test.setTimeout(180_000);
  const { app, shell } = await start();
  const pages = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((w) => !w.isDestroyed()).map((w) => [w.getURL(), w.getTitle()].join(' ')).filter((t) => /blob:|Own|bad-|^about/.test(t)));
  try {
    await test.step('in its place', async () => {
      await answeredOnceSeen(async () => {
        await afterBefore(app, shell, '/bad-own');
        await expect.poll(async () => (await pages()).some((t) => t.startsWith('blob:')), { timeout: 15_000 }).toBe(true);
      });
      await expect(warningIn(shell)).toBeVisible({ timeout: 15_000 });
      await shell.waitForTimeout(800);
      expect(await pages()).toEqual([]);
      expect(beats('/own', Date.now() - 600)).toBe(0);
      await safety(shell).click();
      await expect.poll(() => urls(app)).toContain(`${site.origin}/before`);
      await expect(warningIn(shell)).toHaveCount(0);
    });
    for (const name of ['opens-tab', 'opens-window'] as const)
      await test.step(name, async () => {
        await answeredOnceSeen(async () => {
          await click(app, await afterBefore(app, shell, `/bad-${name}`));
          await expect.poll(async () => (await pages()).some((t) => t.includes('Own')), { timeout: 15_000 }).toBe(true);
        });
        await expect.poll(pages, { timeout: 15_000 }).toEqual([]);
        await shell.waitForTimeout(500);
        await expect(warningIn(shell)).toBeVisible();
      });
    // Who Electron says sent each page to what was written: the guard goes by that.
    await app.evaluate(({ app: a, webContents }) => {
      const told = ((globalThis as never as { told: string[] }).told = [] as string[]);
      const hear = (c: Electron.WebContents) =>
        c.on('did-start-navigation', (d) => {
          if (!d.isMainFrame || d.isSameDocument || !/^(about|blob)/.test(d.url)) return;
          const by = d.initiator ? webContents.fromFrame(d.initiator) : null;
          told.push(`${c.getURL().replace(/http:..[^/]*/, '') || 'a new page'} to ${d.url.split(':')[0]}, sent by ${d.initiator ? (by?.getURL().replace(/http:..[^/]*/, '') ?? 'a frame of no page') : 'nobody'}`);
        });
      for (const c of webContents.getAllWebContents()) hear(c);
      a.on('web-contents-created', (_e, c) => hear(c));
    });
    for (const name of ['sends', 'noopener', 'back'] as const)
      await test.step(name, async () => {
        await answeredOnceSeen(async () => {
          await click(app, await afterBefore(app, shell, name === 'back' ? '/fine-opener' : `/bad-${name}`));
          await expect.poll(async () => (await pages()).some((t) => t.includes('Own')), { timeout: 15_000 }).toBe(true);
          expect((await app.evaluate(() => (globalThis as never as { told: string[] }).told.splice(0))).join()).toContain(`sent by /bad-${name}`);
        });
        await expect.poll(pages, { timeout: 15_000 }).toEqual([]);
        await shell.waitForTimeout(500);
        expect(await pages()).toEqual([]);
        await expect(warningIn(shell)).toBeVisible();
      });
    await test.step('one question to the service for a visit', async () => {
      sb.requests.length = 0;
      await open(shell, '/bad-once');
      await expect(warningIn(shell)).toBeVisible({ timeout: 15_000 });
      await shell.waitForTimeout(2500);
      expect(sb.requests.filter((r) => r.path === '/v5/hashes:search')).toHaveLength(1);
    });
    await test.step('Visit anyway in a private window is that window’s', async () => {
      await runAction(shell, 'window.newPrivate');
      const own = await newPage(app, isShell, [shell]);
      await ready(own);
      await dispatch(own, { t: 'tab.open', windowId: (await where(own)).windowId, url: `${site.origin}/bad-mine` });
      await expect(warningIn(own)).toBeVisible({ timeout: 15_000 });
      await warningIn(own).getByText('Details', { exact: true }).click();
      await warningIn(own).getByRole('button', { name: 'Visit anyway' }).click();
      await alive(`${site.origin}/bad-mine`, 10);
      await expect(warningIn(own)).toHaveCount(0);
      await open(shell, '/bad-mine');
      await expect(warningIn(shell)).toBeVisible({ timeout: 15_000 });
    });
  } finally {
    await app.close();
  }
});

test('an agent’s tab with a warning: nothing there for it, till you’ve answered; the tab’s yours from then', async () => {
  test.setTimeout(180_000);
  const { app, shell, profile } = await start([], undefined, { CHORD_AGENTS: '1' });
  try {
    const popover = await pageWhere(app, isPopover);
    await expect.poll(async () => (await agents(app)).serving).toBeTruthy();
    const mcp = relay(profile);
    await mcp.request('initialize', CODEX);
    const opening = mcp.call('open_tab', { url: `${site.origin}/agents` });
    await answer(app, 'Codex', 'Allow once');
    await opening;
    const front = JSON.parse((await mcp.call('snapshot', { tab_id: 'a1' })).text) as { content: string };
    const ref = refOf(front.content, 'button "Press me"');
    const pressing = mcp.call('click', { tab_id: 'a1', ref });
    const card = siteCardOf(popover, 'Codex');
    await expect(card).toBeVisible({ timeout: 15_000 });
    await popover.waitForTimeout(600);
    await card.getByRole('button', { name: 'Allow for now', exact: true }).click();
    await pressing;
    await shell.getByRole('region', { name: 'Codex’s tabs' }).getByRole('button', { name: /Agents/ }).click();
    await mcp.call('navigate', { tab_id: 'a1', url: `${site.origin}/bad-agent` });
    await expect(warningIn(shell)).toBeVisible({ timeout: 15_000 });
    for (const [tool, args] of [['read_tab', {}], ['snapshot', {}], ['tab_screenshot', {}], ['page_diagnostics', {}], ['wait_for', { text: 'x', timeout_ms: 300 }], ['click', { ref }], ['type', { ref, text: 'x' }], ['navigate', { url: `${site.origin}/next` }], ['back', {}]] as const) {
      const said = await mcp.call(tool, { tab_id: 'a1', ...args });
      expect([said.isError, said.text], tool).toEqual([true, CONTROL_REFUSALS.warned]);
    }
    await expect(warningIn(shell)).toBeVisible();
    expect((await urls(app)).filter((u) => /agents|bad|next/.test(u))).toEqual([]);
    await safety(shell).click();
    await expect(warningIn(shell)).toHaveCount(0);
    await expect.poll(() => urls(app)).toContain(`${site.origin}/agents`);
    expect((await mcp.call('read_tab', { tab_id: 'a1' })).text).toBe(CONTROL_REFUSALS.paused);
    mcp.child.stdin!.end();
  } finally {
    await app.close();
  }
});
