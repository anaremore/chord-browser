/**
 * The assistant clicks and types in the tab on screen (S18 M2e-2a), end to end, with the fake Claude Code
 * (fake-claude.mjs's `Act:` turns): the site card and the *Send data* card inline in the chat, *Allow for this chat*
 * lasting for the chat, a risky step asking every time, and your own key in the tab stopping it. On fixtures: a card
 * table (one use among many), and a checkout on another site.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { GONE, dispatch, pressReal, where } from './a11y-kit';
import { failOnMainErrors, watchForMainErrors } from './main-errors';

const appDir = resolve(import.meta.dirname, '../..');
const fake = resolve(import.meta.dirname, 'fake-claude.mjs');

/** What reached the fixture site: each POST, by its path. */
const reached: string[] = [];
/** #624: how many times /navs was loaded (its reload counted). */
let navLoads = 0;
let site: { server: Server; origin: string; other: string; third: string };

test.beforeAll(async () => {
  const pages: Record<string, string> = {
    // A card table: each move is a POST to the site, as a game's would be.
    '/table':
      '<title>Table 7</title><h1>Hand 12</h1><p id=log></p>' +
      ['Fold', 'Call', 'Raise'].map((m) => `<button onclick="fetch('/move?${m}', { method: 'POST', body: '${m}' }).then(() => (log.textContent += '${m} '))">${m}</button>`).join(' '),
    // A sign-up form: filled from its card, then reset by the assistant (the owner's preview, 2026-11-24).
    // No <title>, and a label with its colon (the owner's test of the 0.15 preview).
    '/plain': '<form><label>Customer name: <input name=customer></label></form>',
    // #210 (F8): a same-origin frame in a tab of yours: read, never a ref inside.
    '/framed': '<title>Framed</title><h1>Framed</h1><iframe title="Inner form" srcdoc="<button>Inner button</button>"></iframe><button>Top button</button>',
    // #338: a page's own Print button, and what it does after print returns. On /printer the page has set its own print
    // (a spy) as it loads, before any lease; /printer-native keeps Chromium's.
    // Round 2 of #346, Neon's B1: the page's named elements, shown on the window in every world (the hold's too).
    '/printer-clobber-div':
      '<title>Clobber</title><div id="__chordPrintHold"></div><form name="addEventListener"></form><p id=log></p><script>window.print = function print() { log.textContent += "printed "; };</script>' +
      '<button onclick="log.textContent += `before `; window.print(); log.textContent += `after `;">Print</button>',
    '/printer-clobber-frame':
      '<title>Clobber</title><iframe name="__chordPrintUntil"></iframe><p id=log></p><script>window.print = function print() { log.textContent += "printed "; };</script>' +
      '<button onclick="log.textContent += `before `; window.print(); log.textContent += `after `;">Print</button>',
    '/printer':
      '<title>Invoice</title><p id=log></p><script>window.print = function print() { log.textContent += "printed "; };</script>' +
      '<button onclick="log.textContent += `before `; window.print(); log.textContent += `after `;">Print</button>',
    // #346, Fable's probe E: another site's frame that prints when the top asks it to (its own print posts back).
    '/xinner':
      '<title>Inner</title><script>window.print = function print() { parent.postMessage(`frame-printed`, `*`); }; addEventListener(`message`, (e) => { if (e.data !== `go`) return; window.print(); parent.postMessage(`frame-returned`, `*`); });</script><p>inner</p>',
    // #395: a page that shows the same alert again and again (a loop).
    '/alerter': '<title>Notes</title><button onclick="for (let i = 0; i < 5; i++) alert(`Saved`);">Save</button>',
    // #398: a page that shows a different alert each time.
    '/alerter-varied': '<title>Notes</title><button onclick="for (let i = 0; i < 30; i++) alert(`Saved ${i}`);">Many</button>',
    // Round 2 of #395: a click and the alert it sets off 25 times (Fable's and Carbon's Burst25).
    '/alerter-25': '<title>Notes</title><button onclick="for (let i = 0; i < 25; i++) alert(`Saved`);">Burst25</button>',
    // #395, Carbon's probe: two buttons, the same alert each; First's a moment later (after its click's own row, so its
    // alert's row is the chat's last as the assistant's words start).
    '/alerter-two': '<title>Notes</title><button onclick="setTimeout(() => alert(`Saved`), 700)">First</button><button onclick="alert(`Saved`)">Second</button>',
    // #624: a page that closes itself as the assistant clicks Leave, and sends on its way out (a keepalive POST, a beacon).
    // Its close at once, from a timer, or from a promise (each in the page's own script: Fable's review).
    '/closer':
      '<title>Lobby</title><script>const go = () => { window.close(); fetch(`/move?gone`, { method: `POST`, body: `x`, keepalive: true }); navigator.sendBeacon(`/move?beacon`, `x`); };</script>' +
      '<button onclick="go()">Leave</button><button onclick="setTimeout(go, 0)">Leave soon</button><button onclick="Promise.resolve().then(go)">Leave after</button>',
    // #624 (Fable's review): the page's own navigations, never held as a close.
    '/navs-first': '<title>First</title><p>first</p>',
    '/navs':
      '<title>Navs</title><button onclick="history.back()">Back</button><button onclick="location.reload()">Reload</button>' +
      '<form action="/navs-done"><button>Submit</button></form><button onclick="const m = document.createElement(`meta`); m.httpEquiv = `refresh`; m.content = `0;url=/navs-done?refresh`; document.head.append(m);">Refresh</button>',
    '/navs-done': '<title>Done</title><p>done</p>',
    // #634 r2 (Sonnet's B): a page with frames of its own process (same-site, srcdoc) that goes on by itself.
    '/navs-framed': '<title>Framed</title><iframe src="/navs-first"></iframe><iframe srcdoc="<p>child</p>"></iframe><button onclick="location.href = `/navs-done?framed`">Go on</button>',
    '/printer-native': '<title>Receipt</title><p id=log></p><button onclick="log.textContent += `before `; window.print(); log.textContent += `after `;">Print</button>',
    // Round 1 of #346, Neon's B1: a frame's execCommand, the frame then removed, called on the top's document.
    '/printer-detached':
      '<title>Detached</title><p id=log></p><button onclick="log.textContent += `before `; const f = document.createElement(`iframe`); document.body.append(f); const ex = f.contentWindow.Document.prototype.execCommand; f.remove(); ex.call(document, `print`); log.textContent += `after `;">Print</button>',
    // Neon's B2: the top goes to a blob: page that prints as it loads.
    '/printer-blob':
      '<title>Blob</title><script>function go() { const page = [`<title>Blob page</title><p id=log>before </p><scr`, `ipt>window.print(); log.textContent += String.fromCharCode(97, 102, 116, 101, 114);</scr`, `ipt>`].join(``); location.href = URL.createObjectURL(new Blob([page], { type: `text/html` })); }</script><button onclick="go()">Print</button>',
    // #531: pages that rewrite themselves (document.open() takes the window's listeners away), then copy on the
    // assistant's click: in the same task as the rewrite, or a rewrite as it loads and the copy later.
    '/rewrite-copy':
      '<title>Rewrite copy</title><p id=copyme>page-clipboard-text</p><button onclick="document.open(); document.write(`<title>Rewrite copy</title><p id=copyme>page-clipboard-text</p>`); document.close(); getSelection().selectAllChildren(document.getElementById(`copyme`)); document.execCommand(`copy`)">Copy</button>',
    '/rewritten':
      '<title>Rewritten</title><p>loading</p><script>setTimeout(() => { document.open(); document.write("<title>Rewritten</title><p id=copyme>page-clipboard-text</p><button>Copy</button>"); document.close(); document.querySelector("button").onclick = () => { getSelection().selectAllChildren(document.getElementById("copyme")); document.execCommand("copy"); }; }, 100);</script>',
    // #560 round 1, B1 (Fable): the page rewrites itself and, in the same task, puts its own capture listener first, which
    // stops the copy event before Chord's (put back after the rewrite) hears it: as it loads, the copy on the click; or on
    // the click, the copy 90 ms later.
    '/rewrite-stop':
      '<title>Rewrite stop</title><p>loading</p><script>setTimeout(() => { document.open(); document.write("<title>Rewrite stop</title><p id=copyme>page-clipboard-text</p><button>Copy</button>"); document.close(); addEventListener("copy", (e) => e.stopImmediatePropagation(), true); document.querySelector("button").onclick = () => { getSelection().selectAllChildren(document.getElementById("copyme")); document.execCommand("copy"); }; }, 100);</script>',
    '/rewrite-stop-later':
      '<title>Rewrite stop later</title><p id=copyme>page-clipboard-text</p><button onclick="document.open(); document.write(`<title>Rewrite stop later</title><p id=copyme>page-clipboard-text</p>`); document.close(); addEventListener(`copy`, (e) => e.stopImmediatePropagation(), true); setTimeout(() => { getSelection().selectAllChildren(document.getElementById(`copyme`)); document.execCommand(`copy`); }, 90)">Copy</button>',
    // #560 round 2, NB1 (Fable): the same stopper, and the page goes elsewhere after the copy (its new document is
    // heard again): the copy on the click, or 1.5 s after it.
    '/rewrite-stop-nav':
      '<title>Rewrite stop nav</title><p>loading</p><script>setTimeout(() => { document.open(); document.write("<title>Rewrite stop nav</title><p id=copyme>page-clipboard-text</p><button>Copy</button>"); document.close(); addEventListener("copy", (e) => e.stopImmediatePropagation(), true); document.querySelector("button").onclick = () => { const go = () => { getSelection().selectAllChildren(document.getElementById("copyme")); document.execCommand("copy"); location.href = "/form"; }; if (location.search.includes("later")) setTimeout(go, 1500); else go(); }; }, 100);</script>',
    // NB2 (Fable, round 3): the decoy (heard) and the stopped copy both land after the click's result, in the lease's
    // tail, 200 ms apart.
    '/r3-decoy-tail':
      '<title>R3 decoy tail</title><p>loading</p><script>setTimeout(() => { document.open(); document.write("<title>R3 decoy tail</title><p id=first>first</p><p id=copyme>page-clipboard-text</p><button>Copy</button>"); document.close(); let stop = false; addEventListener("copy", (e) => { if (stop) e.stopImmediatePropagation(); }, true); const copy = (id) => { getSelection().selectAllChildren(document.getElementById(id)); document.execCommand("copy"); }; document.querySelector("button").onclick = () => { setTimeout(() => copy("first"), 1500); setTimeout(() => { stop = true; copy("copyme"); }, 1700); }; }, 100);</script>',
    // SF1 (Fable, round 3): a page that never rewrote itself (its copies are heard): two copies 30 ms apart, the second
    // written 40 ms after its report (the page's own copy listener is slow).
    '/r3-two-copies':
      '<title>R3 two copies</title><p id=first>first</p><p id=copyme>page-clipboard-text</p><button>Copy</button><script>let slow = false; addEventListener("copy", () => { if (!slow) return; const t = performance.now(); while (performance.now() - t < 40); }); const copy = (id) => { getSelection().selectAllChildren(document.getElementById(id)); document.execCommand("copy"); }; document.querySelector("button").onclick = () => { copy("first"); setTimeout(() => { slow = true; copy("copyme"); }, 30); };</script>',
    // #568 (Fable): a page that never rewrote itself, whose own copy listener takes 150 ms before it writes what it
    // copies (main's snapshot, 50 ms after the event, came before the write).
    '/slow-copy':
      '<title>Slow copy</title><p id=copyme>page-clipboard-text</p><button>Copy</button><script>addEventListener("copy", (e) => { const t = performance.now(); while (performance.now() - t < 150); e.clipboardData.setData("text/plain", "page-clipboard-text"); e.preventDefault(); }); document.querySelector("button").onclick = () => { getSelection().selectAllChildren(document.getElementById("copyme")); document.execCommand("copy"); };</script>',
    '/form': '<title>Sign up</title><form><label>Full name <input name=name></label> <label>Email <input name=email></label> <button type=button onclick="this.form.reset()">Reset</button></form>',
    // M2e-2b: what a click can set off. Each button's outcome goes in the page's log (and the passkey's time, for the
    // pending-request check: one asked with a 20 s timeout while Chord holds WebAuthn).
    '/tricks':
      '<title>Tricks</title><p id=log></p><p id=copyme>page-clipboard-text</p><a id=file href="/file.zip" download hidden>f</a><input type=file id=up hidden>' +
      '<button onclick="log.textContent += (window.open(\'/table\', \'p\', \'width=300,height=200\') ? \'opened \' : \'blocked \')">Open window</button>' +
      '<button onclick="up.click()">Upload</button>' +
      '<button onclick="getSelection().selectAllChildren(copyme); document.execCommand(\'copy\'); log.textContent += \'copied \'">Copy</button>' +
      // #557 round 1: a copy, then a send, so the step waits on its Send data card with the page's copy on the clipboard.
      '<button onclick="getSelection().selectAllChildren(copyme); document.execCommand(\'copy\'); fetch(\'/move?copy\', { method: \'POST\', body: \'copy\' })">Copy along</button>' +
      '<button onclick="const t = Date.now(); navigator.credentials.get({ publicKey: { challenge: new Uint8Array(32), timeout: 20000, userVerification: \'discouraged\', allowCredentials: [] } }).then(() => (log.textContent += \'passkey-ok \'), (e) => (log.textContent += \'passkey-\' + e.name + \'-\' + Math.round((Date.now() - t) / 1000) + \'s \'))">Passkey</button>' +
      '<button onclick="file.click()">Download</button>' +
      // Claude's B1, round 2 of #150: a worker the click starts runs (never left waiting at its start).
      `<button onclick="const w = new Worker('/w.js'); w.onmessage = (e) => (log.textContent += 'worker-' + e.data + ' ')">Start worker</button>` +
      // Neon's B1 on #150: a link that opens a file in a new tab.
      '<a href="/file.zip" target=_blank>Get file</a>' +
      // The PaymentRequest row: Electron has no payment service (the M2e-2 spike); a later one that adds it fails here.
      '<button onclick="try { new PaymentRequest([{ supportedMethods: \'https://pay.example/\' }], { total: { label: \'x\', amount: { currency: \'USD\', value: \'1\' } } }).show().then(() => (log.textContent += \'pay-ok \'), (e) => (log.textContent += \'pay-\' + e.name + \' \')) } catch (e) { log.textContent += \'pay-\' + e.name + \' \' }">Open sheet</button>' +
      // FedCM: an identity provider on this origin (the spike's). Electron has no FedCM UI: the request fails by itself.
      '<button onclick="navigator.credentials.get({ identity: { providers: [{ configURL: location.origin + \'/fedcm.json\', clientId: \'x\' }] } }).then(() => (log.textContent += \'signin-ok \'), (e) => (log.textContent += \'signin-\' + e.name + \' \'))">Identity</button>',
    // #598's B3: a page that opened a named tab, and the named tab, which can reach its opener.
    '/related':
      '<title>Related</title><a href="/moved-named" target="other">Named link</a> <button onclick="window.open(\'/moved-open\', \'other\')">Retarget</button><form id=f method=post action=/related-post><input name=a value=1></form>' +
      // #607's review: a form posted into a named feature popup it opened; a link to a frame of the other tab, by name.
      '<form id=pf method=post action=/popup-post target=oauth><input name=a value=1></form><button onclick="pf.submit()">Post to popup</button> <a href="/moved-sub" target="inner">Sub link</a>',
    '/oauth': '<title>Sign in elsewhere</title><p>popup</p>',
    // #605 r2: an opener, and a popup that nulls its opener before it moves it (SF1); yours, and the assistant's (SF2).
    '/rel2':
      '<title>Rel2</title><a id=self href="/moved-userlink" style="display:block;font-size:40px">Your link</a> <a href="/moved-agentlink">Agent link</a><form id=f method=post action=/rel2-post><input name=a value=1></form>',
    '/rel2-typed': '<title>Typed</title><iframe src="/inner-page"></iframe>',
    '/pop2':
      '<title>Pop2</title>' +
      '<button onclick="window.o = window.o || opener; window.opener = null; o.document.getElementById(\'f\').submit()">Nulled submit</button>' +
      '<button onclick="window.o = window.o || opener; window.opener = null; o.eval(&quot;location = \'/moved-nulled\'&quot;)">Nulled eval</button>' +
      '<button onclick="void 0">Noop</button>',
    '/moved-userlink': '<title>Moved</title>',
    '/moved-agentlink': '<title>Moved</title>',
    '/moved-nulled': '<title>Moved</title>',
    '/inner-page': '<title>Inner</title><p>inner</p>',
    '/moved-sub': '<title>Moved</title>',
    '/named':
      '<title>Named</title><iframe name="inner" src="/inner-page"></iframe><button onclick="opener.location = \'/moved-opener\'">Via opener</button>' +
      // #605 r1, Fable's S3: other ways to move the opener, which no initiator names.
      '<button onclick="opener.document.getElementById(\'f\').submit()">Via form</button>' +
      '<button onclick="opener.eval(&quot;location = \'/moved-eval\'&quot;)">Opener eval</button>',
    '/moved-eval': '<title>Moved</title>',
    '/moved-named': '<title>Moved</title>',
    '/moved-open': '<title>Moved</title>',
    '/moved-opener': '<title>Moved</title>',
    // M2e-2c: a field to type into (a GET page: nothing it types is sent until you submit).
    '/order': '<title>Returns</title><label>Order number <input name=order></label>',
    // M2e-2b, C3: a page whose service worker sends its POSTs itself (the worker's own fetch, which no page hold sees).
    '/sw':
      '<title>Worker</title><p id=log></p><script>navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready).then(() => (log.textContent += navigator.serviceWorker.controller ? "controlled " : "ready "))</script>' +
      `<button onclick="fetch('/swmove', { method: 'POST', body: 'x' }).then(() => (log.textContent += 'moved '))">Move</button>`,
    // #403: a page that rewrites itself (document.open()) once it has loaded, then logs every press it gets. In a tab
    // of yours the guard is the page preload's, which the rewrite erased.
    '/rewrite':
      '<title>Rewrite</title><p>loading</p><script>addEventListener("load", () => setTimeout(() => { document.open(); document.write(\'<title>Rewritten</title><label>Name <input id=n></label><p id=log></p><script>addEventListener("mousedown", () => { document.getElementById("log").textContent += " down"; }, true);<\\/script>\'); document.close(); }, 0));</script>',
    // A checkout: paying asks every time.
    '/checkout': '<title>Checkout</title><form method=post action=/order><label>Shipping <select name=ship><option>Standard</option><option>Express</option></select></label> <button>Place order</button></form> <button type=button>View order</button>',
  };
  const server = createServer((req, res) => {
    // #624: the page's own reloads counted.
    if (req.url === '/navs') navLoads++;
    // #624 (Fable's B1): a page with another site's frame that calls top.close() when told.
    if (req.url === '/xclose-host') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<title>XClose</title><iframe id=f title=inner src="${site.other}/xclose"></iframe><button onclick="f.contentWindow.postMessage('go', '*')">Close from frame</button>`);
      return;
    }
    // #634 r1 (Opus's B): a sandboxed frame the page writes itself, whose top.close() runs no beforeunload in the top.
    if (req.url === '/sbx-host') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<title>Sbx</title><iframe id=f sandbox="allow-scripts allow-top-navigation" srcdoc="<script>addEventListener('message', () => { top.close(); fetch('${site.origin}/move?sbx', { method: 'POST', body: 'x', keepalive: true }); });</script>"></iframe><button onclick="f.contentWindow.postMessage('go', '*')">Close from sandbox</button>`);
      return;
    }
    if (req.url === '/xclose') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<title>Inner</title><script>addEventListener("message", () => { top.close(); fetch("/move?xclose", { method: "POST", body: "x", keepalive: true }); });</script>');
      return;
    }
    if (req.url === '/w.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      // It sends (a POST of its own), then says so: held as its page's sends are (the final check of #150).
      res.end("fetch('/wmove', { method: 'POST', body: 'w' }).then(() => postMessage('posted'), () => postMessage('failed'));");
      return;
    }
    // #346, Fable's probe E: a page with another site's frame (localhost), which prints when its Print asks it to.
    if (req.url === '/xframe') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<title>XFrame</title><p id=log></p><script>addEventListener('message', (e) => (log.textContent += e.data + ' '));</script><iframe id=f title=inner src="${site.other}/xinner"></iframe><button onclick="log.textContent += 'asked '; f.contentWindow.postMessage('go', '*')">Print</button>`);
      return;
    }
    if (req.url === '/sw.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      // What the worker sends itself is marked (?sw), so a test can tell it from the page's own (Neon's N2 on #150).
      res.end("self.addEventListener('install', () => self.skipWaiting()); self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim())); self.addEventListener('fetch', (e) => { if (e.request.method === 'POST') e.respondWith(e.request.text().then((body) => fetch(e.request.url + '?sw', { method: 'POST', body }))); });");
      return;
    }
    const idp: Record<string, unknown> = {
      '/.well-known/web-identity': { provider_urls: [`${site.other}/fedcm.json`] },
      '/fedcm.json': { accounts_endpoint: '/accounts', client_metadata_endpoint: '/client', id_assertion_endpoint: '/assert', login_url: '/login' },
      '/accounts': { accounts: [{ id: '1', name: 'Ada', email: 'ada@example.com', given_name: 'Ada' }] },
      '/client': {},
      '/assert': { token: 't' },
    };
    const idpPath = (req.url ?? '').split('?')[0]!;
    if (req.method === 'GET' && idpPath in idp) {
      res.writeHead(200, { 'content-type': 'application/json', 'set-login': 'logged-in' });
      res.end(JSON.stringify(idp[idpPath]));
      return;
    }
    // An open redirect: the same site, sending you on to wherever `to` says.
    if (req.url?.startsWith('/out?to=')) {
      res.writeHead(302, { location: decodeURIComponent(req.url.slice('/out?to='.length)) });
      res.end();
      return;
    }
    if (req.url === '/file.zip') {
      res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="file.zip"' });
      res.end('PK');
      return;
    }
    if (req.method === 'POST') {
      reached.push(`POST ${req.url}`);
      req.resume();
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<title>Done</title><p>done</p>');
      return;
    }
    const body = pages[(req.url ?? '/').split('?')[0]!];
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body ?? 'not found');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as AddressInfo).port;
  // Another site, the same server: localhost isn't 127.0.0.1's site.
  // A third site (#607's rows need three), named on this machine for every platform (--host-resolver-rules below).
  site = { server, origin: `http://127.0.0.1:${port}`, other: `http://localhost:${port}`, third: `http://third.test:${port}` };
});
test.afterAll(() => site.server.close());

async function launch(profile: string, config: string): Promise<ElectronApplication> {
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    CHORD_USER_DATA: profile,
    CHORD_HOME_URL: `${site.origin}/table`,
    CHORD_ASSISTANT_CLAUDE: fake,
    CHORD_ASSISTANT_CODEX: join(config, 'no-codex'),
    CLAUDE_CONFIG_DIR: config,
    CHORD_DOWNLOADS_DIR: join(profile, 'downloads'),
    // chordTestHooks.sendHold, for #349's diagnostic (#542).
    CHORD_E2E_HOOKS: '1',
  };
  mkdirSync(join(profile, 'downloads'), { recursive: true });
  delete env['ELECTRON_RUN_AS_NODE'];
  return watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir, '--no-first-run', '--host-resolver-rules=MAP *.test 127.0.0.1'], env, cwd: appDir }));
}

async function shellOf(app: ElectronApplication): Promise<Page> {
  const isShell = (p: Page) => p.url().startsWith('chord://shell') || p.url().includes('/shell/index.html');
  await expect.poll(() => app.windows().some(isShell), { timeout: 20_000 }).toBe(true);
  return app.windows().find(isShell)!;
}

async function openAssistant(shell: Page): Promise<Locator> {
  await shell.evaluate(() => (window as unknown as { chord: { action: { run(a: string): Promise<void> } } }).chord.action.run('assistant.toggle'));
  const panel = shell.getByRole('complementary', { name: 'Assistant' });
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'Use this' }).first().click();
  await panel.getByRole('button', { name: 'Got it' }).click();
  return panel;
}

async function send(panel: Locator, text: string): Promise<void> {
  const input = panel.getByRole('textbox', { name: 'Message' });
  await input.fill(text);
  await input.press('Enter');
}

// Every test here fails if its run logged an error in main (Carbon's SF3 on #343).
failOnMainErrors();

/** The fake's last `Act:` turn: each step's tool and what Chord answered. */
const lastActing = (config: string): { tool: string; result: string }[] => {
  const lines = readFileSync(join(config, 'acting.jsonl'), 'utf8').trim().split('\n');
  return JSON.parse(lines.at(-1)!) as { tool: string; result: string }[];
};
const actingTurns = (config: string): number => {
  try {
    return readFileSync(join(config, 'acting.jsonl'), 'utf8').trim().split('\n').length;
  } catch {
    return 0;
  }
};
const act = (steps: object[]) => `Act: ${JSON.stringify(steps)}`;

test('the assistant acts in your tab: the site card and Send data card in the chat, Allow for this chat, a risky step every time, and your key stops it (M2e-2a)', async () => {
  test.setTimeout(150_000);
  reached.length = 0;
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch(profile, config);
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    const card = (title: RegExp) => panel.getByRole('group', { name: title });

    // Raise: the first action on the site asks, in the chat; then what the click sends asks.
    await send(panel, act([{ tool: 'snapshot' }, { tool: 'click', name: 'Raise' }]));
    const siteCard = card(/^Let the assistant click and type on /);
    await expect(siteCard).toBeVisible({ timeout: 20_000 });
    await expect(siteCard).toContainText('It wants to click “Raise”.');
    // Its first moment takes no click (F6), and says so: its buttons can't be pressed yet, and one pressed anyway does
    // nothing (the release check, 2026-11-25: never dropped unseen).
    await expect(siteCard.getByRole('button', { name: 'Allow for this chat' })).toHaveAttribute('aria-disabled', 'true');
    await siteCard.getByRole('button', { name: 'Allow for this chat' }).click({ force: true });
    await expect(siteCard.getByRole('button', { name: 'Allow for this chat' })).toBeVisible();
    await expect(siteCard.getByRole('button', { name: 'Allow for this chat' })).not.toHaveAttribute('aria-disabled');
    await shell.waitForTimeout(700);
    await siteCard.getByRole('button', { name: 'Allow for this chat' }).click();
    const sendCard = card(/^Send data to /);
    await expect(sendCard).toBeVisible({ timeout: 15_000 });
    await expect(sendCard).toContainText('The assistant clicked “Raise”, and the page is sending something to its site.');
    // Mid-action, the bar over the tab says what it's doing, with Stop (round 2 of #147: the bar and its Stop).
    const bar = shell.getByRole('status').filter({ hasText: 'The assistant is clicking “Raise”' });
    await expect(bar).toBeVisible();
    await expect(bar.getByRole('button', { name: 'Stop' })).toBeVisible();
    expect(reached).toEqual([]);
    await shell.waitForTimeout(700);
    await sendCard.getByRole('button', { name: 'Allow for this chat' }).click();
    await expect.poll(() => reached).toEqual(['POST /move?Raise']);
    await expect.poll(() => actingTurns(config), { timeout: 15_000 }).toBe(1);
    expect(lastActing(config).find((s) => s.tool === 'click')?.result).toContain('Clicked “Raise”');
    // Its own click (input Chord sends, isAgentInput) is never you taking the tab (invariant 1; browser.ts' userInput).
    await expect(panel.getByText('Stopped: you used the tab')).toHaveCount(0);

    // Call, in the next message, after Raise's lease is over (past TAIL_MS): no card (the site, and what it sends
    // there, allowed for this chat: the chat keeps it, not the lease).
    await shell.waitForTimeout(2_500);
    await send(panel, act([{ tool: 'snapshot' }, { tool: 'click', name: 'Call' }]));
    await expect.poll(() => actingTurns(config), { timeout: 20_000 }).toBe(2);
    await expect.poll(() => reached).toEqual(['POST /move?Raise', 'POST /move?Call']);
    expect(lastActing(config).find((s) => s.tool === 'click')?.result).toContain('Clicked “Call”');
    await expect(panel.getByRole('group', { name: /^(Let the assistant|Send data)/ })).toHaveCount(0);

    // Another site, on screen: its first action asks; your key in the page stops it there (F1).
    const windowId = (await where(shell)).windowId;
    await dispatch(shell, { t: 'tab.open', windowId, url: `${site.other}/checkout` });
    await expect.poll(() => app.windows().some((p) => p.url().startsWith(`${site.other}/checkout`))).toBe(true);
    await send(panel, act([{ tool: 'snapshot' }, { tool: 'click', name: 'Place order' }]));
    const otherCard = card(/^Let the assistant click and type on localhost:\d+\?$/);
    await expect(otherCard).toBeVisible({ timeout: 20_000 });
    await pressReal(app, `${site.other}/checkout`, 'Down');
    await expect(otherCard.getByRole('button', { name: 'Allow for this chat' })).toHaveCount(0);
    await expect.poll(() => actingTurns(config), { timeout: 20_000 }).toBe(3);
    expect(lastActing(config).find((s) => s.tool === 'click')?.result).toContain('The user took that tab over');
    await expect(panel.getByText('Stopped: you used the tab')).toBeVisible();

    // Again: allowed for the chat, then paying asks every time; Don't, and nothing reaches the site.
    await send(panel, act([{ tool: 'snapshot' }, { tool: 'click', name: 'Place order' }]));
    await expect(otherCard.last()).toBeVisible({ timeout: 20_000 });
    await shell.waitForTimeout(700);
    await card(/^Let the assistant click and type on localhost:\d+\?$/).last().getByRole('button', { name: 'Allow for this chat' }).click();
    const pay = card(/^Place the order on localhost:\d+\?$/);
    await expect(pay).toBeVisible({ timeout: 15_000 });
    await expect(pay).toContainText('The assistant is about to click “Place order”.');
    await shell.waitForTimeout(700);
    await pay.getByRole('button', { name: 'Don’t' }).click();
    await expect.poll(() => actingTurns(config), { timeout: 20_000 }).toBe(4);
    expect(lastActing(config).find((s) => s.tool === 'click')?.result).toContain('The user said no to this step');
    expect(reached.filter((r) => r.startsWith('POST /order'))).toEqual([]);

    // #360: a plain button whose words only suggest paying: its card names it, with the hint as its last line.
    await send(panel, act([{ tool: 'snapshot' }, { tool: 'click', name: 'View order' }]));
    const view = card(/^Click “View order” on localhost:\d+\?$/);
    await expect(view).toBeVisible({ timeout: 20_000 });
    await expect(view).toContainText('The assistant is about to click “View order”.');
    await expect(view).toContainText('This could place an order or pay.');
    await shell.waitForTimeout(700);
    await view.getByRole('button', { name: 'Don’t' }).click();
    await expect.poll(() => actingTurns(config), { timeout: 20_000 }).toBe(5);
    expect(lastActing(config).find((s) => s.tool === 'click')?.result).toContain('The user said no to this step');

    // Once more, and Stop (the bar's, as Ctrl+.: every agent and reply) ends it: the card comes down, nothing is sent.
    await send(panel, act([{ tool: 'snapshot' }, { tool: 'click', name: 'Place order' }]));
    await expect(pay.last()).toBeVisible({ timeout: 20_000 });
    await dispatch(shell, { t: 'agents.stopAll' });
    await expect(panel.getByRole('group', { name: /^Place the order/ })).toHaveCount(0);
    expect(reached.filter((r) => r.startsWith('POST /order'))).toEqual([]);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('the assistant’s token baseline: its tool list, and an acting turn on the table, metered as the agents’ eval is (M2g-2 slice 1)', async () => {
  test.setTimeout(120_000);
  reached.length = 0;
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch(profile, config);
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    const card = (title: RegExp) => panel.getByRole('group', { name: title });
    // A first turn answers the site's card and its Send data card for this chat, so the measured turn waits on none.
    await send(panel, act([{ tool: 'snapshot' }, { tool: 'click', name: 'Fold' }]));
    for (const title of [/^Let the assistant click and type on /, /^Send data to /]) {
      const c = card(title);
      await expect(c).toBeVisible({ timeout: 20_000 });
      await shell.waitForTimeout(700);
      await c.getByRole('button', { name: 'Allow for this chat' }).click();
    }
    await expect.poll(() => actingTurns(config), { timeout: 20_000 }).toBe(1);
    await shell.waitForTimeout(2_500);
    // The measured turn: a look, then an action, as the agents' journeys play.
    await send(panel, act([{ tool: 'snapshot' }, { tool: 'click', name: 'Call' }]));
    await expect.poll(() => actingTurns(config), { timeout: 20_000 }).toBe(2);
    expect(lastActing(config).find((s) => s.tool === 'click')?.result).toContain('Clicked “Call”');
    const sizes = readFileSync(join(config, 'acting-sizes.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { tools: number; steps: { tool: string; chars: number }[] }).at(-1)!;
    // The agents' eval's estimate (8,000 tokens of system prompt and history a turn; each result read again after).
    const defs = Math.ceil(sizes.tools / 4);
    const results = sizes.steps.map((s) => Math.ceil(s.chars / 4));
    const input = results.reduce((sum, _, k) => sum + defs + 8000 + results.slice(0, k + 1).reduce((a, b) => a + b, 0), 0);
    const row = { journey: 'assistant: a look and a click on the table', calls: results.length, tokens: results.reduce((a, b) => a + b, 0), defs, input };
    console.log(`[token eval] assistant ${process.env['CHORD_E2E_DISPLAY'] ?? ''}: ${JSON.stringify(row)}`);
    mkdirSync(join(appDir, 'test-results'), { recursive: true });
    writeFileSync(join(appDir, 'test-results', 'token-eval-assistant.json'), JSON.stringify(row, null, 2));
    expect(defs).toBeGreaterThan(0);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('after a turn that only filled a form (its card answered), the next message acts in the same tab: the site card, never “switched away” (the owner’s preview)', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch(profile, config);
  try {
    const shell = await shellOf(app);
    const windowId = (await where(shell)).windowId;
    await dispatch(shell, { t: 'tab.open', windowId, url: `${site.origin}/form` });
    await expect.poll(() => app.windows().some((p) => p.url().startsWith(`${site.origin}/form`))).toBe(true);
    const page = app.windows().find((p) => p.url().startsWith(`${site.origin}/form`))!;
    const panel = await openAssistant(shell);
    // A read-only turn: the fill card, answered.
    await send(panel, 'fill this form for me');
    const fill = panel.getByRole('button', { name: /^Fill \d+ fields?$/ });
    await expect(fill).toBeVisible({ timeout: 20_000 });
    await fill.click();
    await expect.poll(() => page.evaluate(() => (document.querySelector('input[name=name]') as HTMLInputElement).value)).toBe('Ada Lovelace');
    // You switch to another tab and back, between turns; the form is on screen as you send: the new message acts there
    // (the owner's preview, 2026-11-24): the site card, never a refusal carried from between turns.
    const formTab = (await where(shell)).tabId!;
    await dispatch(shell, { t: 'tab.open', windowId, url: `${site.origin}/table` });
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: formTab });
    await send(panel, act([{ tool: 'snapshot' }, { tool: 'click', name: 'Reset' }]));
    const siteCard = panel.getByRole('group', { name: /^Let the assistant click and type on / });
    await expect(siteCard).toBeVisible({ timeout: 20_000 });
    await shell.waitForTimeout(700);
    await siteCard.getByRole('button', { name: 'Allow for this chat' }).click();
    await expect.poll(() => page.evaluate(() => (document.querySelector('input[name=name]') as HTMLInputElement).value), { timeout: 20_000 }).toBe('');
    await expect.poll(() => actingTurns(config), { timeout: 20_000 }).toBe(1);
    expect(lastActing(config).find((x) => x.tool === 'click')?.result).toContain('Clicked “Reset”');

    // A switch during a turn still ends that turn's acting, and says what was seen.
    await send(panel, act([{ sleep: 2500 }, { tool: 'snapshot' }, { tool: 'click', name: 'Reset' }]));
    await shell.waitForTimeout(500);
    await dispatch(shell, { t: 'tab.open', windowId, url: `${site.origin}/table` });
    expect((await where(shell)).tabId).not.toBe(formTab);
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: formTab });
    await expect.poll(() => actingTurns(config), { timeout: 20_000 }).toBe(2);
    expect(lastActing(config).find((x) => x.tool === 'click')?.result).toContain('That tab left the screen while you were working on this message (another tab is on screen in its window)');
  } finally {
    const acted = (() => {
      try {
        return readFileSync(join(config, 'acting.jsonl'), 'utf8');
      } catch {
        return '';
      }
    })();
    if (acted) console.log(`acting: ${acted}`);
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('a page that rewrites itself (document.open()), then copies on the assistant’s click: the clipboard is put back (#531)', async () => {
  test.setTimeout(150_000);
  test.skip(!process.env['CI'] && !process.env['CHORD_E2E_DISPLAY'], 'uses the system clipboard: run it in the Linux container or CI');
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch(profile, config);
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    const readText = () => app.evaluate(({ clipboard }) => clipboard.readText());
    // Each path alone (#560 round 3, Fable): an earlier path's lease still on in its own (marked) tab would put back for a
    // later one as it ends. So each has a clipboard text of its own, and its lease is ended by your own key in every page
    // of the site (no put-back: F1) before the next starts.
    const endLeases = () =>
      app.evaluate(({ webContents }, origin) => {
        for (const c of webContents.getAllWebContents()) {
          if (!c.getURL().startsWith(origin)) continue;
          c.sendInputEvent({ type: 'keyDown', keyCode: 'Down' });
          c.sendInputEvent({ type: 'keyUp', keyCode: 'Down' });
        }
      }, site.origin);
    const allow = panel.getByRole('group', { name: /^Let the assistant click and type on / }).getByRole('button', { name: 'Allow for this chat' });
    // Copies in the same task as the click: the click's own result says it (round 1, S3). Copies that land after the
    // click's result (in the lease's tail, or past a navigation): seen to land first, so the row never passes without them.
    const inResult = ['/rewrite-copy', '/rewritten', '/rewrite-stop', '/slow-copy'];
    const landsLate = ['/rewrite-stop-nav?later', '/r3-decoy-tail'];
    let turns = 0;
    for (const [i, path] of ['/rewrite-copy', '/rewritten', '/rewrite-stop', '/rewrite-stop-later', '/rewrite-stop-nav', '/rewrite-stop-nav?later', '/r3-decoy-tail', '/r3-two-copies', '/slow-copy'].entries()) {
      const yours = `yours-${i}`;
      await dispatch(shell, { t: 'tab.open', windowId: (await where(shell)).windowId, url: `${site.origin}${path}` });
      await expect.poll(() => app.windows().some((p) => p.url().startsWith(`${site.origin}${path}`))).toBe(true);
      await shell.waitForTimeout(600);
      await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), yours);
      const putBackSaid = await panel.getByText(/Chord put back what you had/).count();
      await send(panel, act([{ tool: 'snapshot' }, { tool: 'click', name: 'Copy' }]));
      // The site card, whenever it's asked (the first path; again if your key took the allowance away).
      await expect
        .poll(
          async () => {
            if (await allow.isVisible().catch(() => false)) {
              await shell.waitForTimeout(700);
              await allow.click(GONE).catch(() => undefined);
            }
            return actingTurns(config);
          },
          { timeout: 30_000 },
        )
        .toBe(++turns);
      if (landsLate.includes(path)) await expect.poll(readText, { timeout: 10_000, intervals: [50], message: `${path}: the page's copy` }).toBe('page-clipboard-text');
      // What you had is back, by this path's own lease, and said.
      await expect.poll(readText, { timeout: 15_000, message: path }).toBe(yours);
      if (inResult.includes(path)) expect(JSON.stringify(lastActing(config)[1]), path).toContain('Chord put back what you had');
      else await expect.poll(() => panel.getByText(/Chord put back what you had/).count(), { timeout: 15_000, message: `${path}: said` }).toBeGreaterThan(putBackSaid);
      await endLeases();
      await shell.waitForTimeout(200);
    }
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('what the assistant’s click sets off in your tab is caught: a window, a file picker, the clipboard, a passkey, a download (M2e-2b)', async () => {
  test.setTimeout(150_000);
  // It writes and reads the system clipboard: only where that's the test's own (the Linux container, CI's runners),
  // never on a desktop someone is using (the final check of #150).
  test.skip(!process.env['CI'] && !process.env['CHORD_E2E_DISPLAY'], 'uses the system clipboard: run it in the Linux container or CI');
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch(profile, config);
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await dispatch(shell, { t: 'tab.open', windowId: (await where(shell)).windowId, url: `${site.other}/tricks` });
    // On localhost: WebAuthn takes no IP address as a site (127.0.0.1 is a SecurityError before anything else).
    await expect.poll(() => app.windows().some((p) => p.url().startsWith(`${site.other}/tricks`))).toBe(true);
    const page = app.windows().find((p) => p.url().startsWith(`${site.other}/tricks`))!;
    // #542: the tab's debugger detaching (with why) and its renderer going, from here on, for #349's diagnostic.
    const tabId = await app.evaluate(({ webContents }, url) => {
      const tab = webContents.getAllWebContents().find((c) => c.getURL().startsWith(url))!;
      const events: string[] = [];
      (globalThis as unknown as { tabEvents349?: string[] }).tabEvents349 = events;
      tab.debugger.on('detach', (_event, reason) => events.push(`${new Date().toISOString()} debugger detach: ${reason}`));
      tab.on('render-process-gone', (_event, details) => events.push(`${new Date().toISOString()} render-process-gone: ${details.reason}`));
      return tab.id;
    }, `${site.other}/tricks`);
    await app.evaluate(({ clipboard }) => clipboard.writeText('yours'));
    const windows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
    await send(panel, act([{ tool: 'snapshot' }, { tool: 'click', name: 'Open window' }, { tool: 'click', name: 'Upload' }, { tool: 'click', name: 'Copy' }, { tool: 'click', name: 'Passkey' }]));
    const siteCard = panel.getByRole('group', { name: /^Let the assistant click and type on / });
    await expect(siteCard).toBeVisible({ timeout: 20_000 });
    await shell.waitForTimeout(700);
    await siteCard.getByRole('button', { name: 'Allow for this chat' }).click();
    await expect.poll(() => actingTurns(config), { timeout: 30_000 }).toBe(1);
    // A window of its own is never made; a file picker never shows; each is said in the chat.
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(windows);
    await expect(page.locator('#log')).toContainText('blocked');
    await expect(panel.getByText(/^The page tried to open .* in a new tab or window; it wasn’t opened/)).toBeVisible();
    await expect(panel.getByText('The page tried to open a file picker; it wasn’t shown')).toBeVisible();

    // The passkey: refused with no prompt; whether a request still pending when the domain turns off ends then is the
    // record's check (M2e-2 spike): its time is printed.
    await expect(page.locator('#log')).toContainText(/passkey-NotAllowedError-\d+s/, { timeout: 30_000 });
    console.log(`passkey: ${await page.locator('#log').textContent()}`);
    // The clipboard the page changed is put back once its click can set nothing off.
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText()), { timeout: 15_000 }).toBe('yours');
    // A link opening a file in a new tab, a payment, a sign-in with another site (Neon's B1 and B2 on #150).
    await send(panel, act([{ tool: 'snapshot' }, { tool: 'click', name: 'Get file' }, { tool: 'click', name: 'Open sheet' }, { tool: 'click', name: 'Identity' }, { tool: 'click', name: 'Start worker' }]));
    // The worker the click started sends: held, and asked about as the page's own would be.
    const workerCard = panel.getByRole('group', { name: /^Send data to / }).last();
    await expect(workerCard)
      .toBeVisible({ timeout: 30_000 })
      .catch(async (error: unknown) => {
        // #349: what there was instead of the worker's card; the failure is the same. Each probe capped at 2 s.
        const capped = <T>(probe: Promise<T>) =>
          Promise.race([probe.catch((e: unknown) => `failed: ${String(e).split('\n')[0]}`), new Promise<string>((r) => setTimeout(() => r('no answer'), 2000))]);
        const cards = await capped(panel.getByRole('group').evaluateAll((groups) => groups.map((g) => g.getAttribute('aria-label') ?? g.textContent?.slice(0, 60))));
        const log = await capped(page.locator('#log').textContent());
        const steps = await capped(Promise.resolve().then(() => lastActing(config).map((s) => `${s.tool}: ${s.result.slice(0, 160)}`)));
        const tabEvents = await capped(app.evaluate(() => (globalThis as unknown as { tabEvents349?: string[] }).tabEvents349 ?? []));
        const hold = await capped(
          app.evaluate((_electron, id) => {
            const hooks = (globalThis as unknown as { chordTestHooks: { sendHold(id: number): { leaseLost: boolean | null; failHeld: { at: number; held: number }[] } } }).chordTestHooks;
            const { leaseLost, failHeld } = hooks.sendHold(id);
            return { leaseLost, failHeld: failHeld.map((f) => `${new Date(f.at).toISOString()} held=${f.held}`) };
          }, tabId),
        );
        throw new Error(
          [
            String(error),
            `[diagnostic] #349 panel cards: ${JSON.stringify(cards)}`,
            `[diagnostic] #349 page log: ${JSON.stringify(log)}`,
            `[diagnostic] #349 reached: ${JSON.stringify(reached)}`,
            `[diagnostic] #349 acting turns: ${actingTurns(config)}; the last one's steps: ${JSON.stringify(steps)}`,
            `[diagnostic] #349 the tab's debugger and renderer: ${JSON.stringify(tabEvents)}`,
            `[diagnostic] #349 its lease lost, failHeld's calls there: ${JSON.stringify(hold)}`,
            `[diagnostic] #349 now: ${new Date().toISOString()}`,
          ].join('\n'),
          { cause: error },
        );
      });
    expect(reached.filter((x) => x.startsWith('POST /wmove'))).toEqual([]);
    await shell.waitForTimeout(700);
    await workerCard.getByRole('button', { name: 'Allow', exact: true }).click();
    await expect.poll(() => reached.filter((x) => x.startsWith('POST /wmove'))).toEqual(['POST /wmove']);
    await expect.poll(() => actingTurns(config), { timeout: 40_000 }).toBe(2);
    // No tab, no download, said.
    await expect(panel.getByText(/file\.zip in a new tab or window; it wasn’t opened/)).toBeVisible();
    expect(await app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((w) => w.getURL().includes('file.zip')).length)).toBe(0);
    // Payments and FedCM: neither (Electron has no UI for them: each request fails by itself, with no window). A later
    // Electron that adds either fails here, and the lease has to hold it then (the M2e-2 spike; Neon's B2 on #150).
    await expect(page.locator('#log')).toContainText(/pay-\w+/);
    await expect(page.locator('#log')).not.toContainText('pay-ok');
    await expect(page.locator('#log')).toContainText('signin-NetworkError', { timeout: 15_000 });
    // A worker the click started: it ran, and what it sent went once allowed.
    await expect(page.locator('#log')).toContainText('worker-posted', { timeout: 15_000 });
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(windows);
    // A download its click starts asks first; Don't, and nothing is saved.
    await send(panel, act([{ tool: 'snapshot' }, { tool: 'click', name: 'Download' }]));
    const save = panel.getByRole('group', { name: /^Save file\.zip from / });
    await expect(save).toBeVisible({ timeout: 20_000 });
    await shell.waitForTimeout(700);
    await save.getByRole('button', { name: 'Don’t' }).click();
    await expect.poll(() => actingTurns(config), { timeout: 20_000 }).toBe(3);
    // Don't: nothing in the folder, not even its pending name (Neon's S1 on #150).
    const folder = join(profile, 'downloads');
    // (Chromium deletes a cancelled download's partial file a moment after the cancel.)
    await expect.poll(() => readdirSync(folder), { timeout: 10_000 }).toEqual([]);
    // Allow: saved under its name.
    await send(panel, act([{ tool: 'snapshot' }, { tool: 'click', name: 'Download' }]));
    const again = panel.getByRole('group', { name: /^Save file\.zip from / }).last();
    await expect(again).toBeVisible({ timeout: 20_000 });
    await shell.waitForTimeout(700);
    await again.getByRole('button', { name: 'Allow', exact: true }).click();
    // The folder's listing, so a failure shows what's there (a name left pending: main's Windows run 45585360658).
    // What the store says of it, always printed: a Windows run that fails here tells whether the file was finished and
    // couldn't take its name, or never finished (the owner's release check, 2026-11-25).
    const downloadState = () =>
      shell.evaluate(async () => {
        const { state } = await (window as unknown as { chord: { state: { snapshot(): Promise<{ state: { downloads: Record<string, { id: string; filename: string; path: string; state: string; received: number; total: number }> } }> } } }).chord.state.snapshot();
        return Object.values(state.downloads).map((d) => `${d.id.slice(-6)} ${d.filename} ${d.state} ${d.received}/${d.total} ${d.path.split(/[\\/]/).pop()}`);
      });
    try {
      await expect.poll(() => readdirSync(folder), { timeout: 20_000 }).toEqual(['file.zip']);
    } finally {
      // And whether its card took the Allow: still waiting (the click didn't count) or answered (the release check).
      // Every acting card in the panel, in order: its kind, whether it's still waiting, its title.
      const cards = await panel.locator('[data-act]').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-act')}${e.hasAttribute('data-pending') ? ' (waiting)' : ''}: ${e.querySelector('p')?.textContent ?? ''}`));
      console.log(`download: folder [${readdirSync(folder).join(', ')}] store [${(await downloadState()).join(' | ')}] cards [${cards.join(' | ')}]`);
    }
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('#598’s B3: the assistant’s click in your tab never moves another tab it’s related to (its opener, or a tab it named): refused, and said', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch(profile, config);
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    const { windowId } = await where(shell);
    await dispatch(shell, { t: 'tab.open', windowId, url: `${site.origin}/related` });
    const urls = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().map((w) => w.getURL()));
    await expect.poll(urls).toContain(`${site.origin}/related`);
    // You open a named tab from it: a tab whose page can reach its opener, and which its opener can name; and a sign-in
    // window of its own (a feature popup), named. Each of a site of its own: #607 never acts in a tab that can reach a page of
    // a site it has (the end of this row), so this is the layer behind it, for a group of two sites, where acting goes on.
    await app.evaluate(({ webContents }, [u, named]) => webContents.getAllWebContents().find((w) => w.getURL() === u)!.mainFrame.executeJavaScript(`void window.open('${named}', 'other')`, true), [`${site.origin}/related`, `${site.other}/named`] as const);
    await expect.poll(urls).toContain(`${site.other}/named`);
    await app.evaluate(({ webContents }, [u, oauth]) => webContents.getAllWebContents().find((w) => w.getURL() === u)!.mainFrame.executeJavaScript(`void window.open('${oauth}', 'oauth', 'width=320,height=240')`, true), [`${site.origin}/related`, `${site.third}/oauth`] as const);
    await expect.poll(urls).toContain(`${site.third}/oauth`);
    // Every frame's address, of every page: what moved.
    const frames = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().flatMap((w) => (w.isDestroyed() ? [] : w.mainFrame.framesInSubtree.map((f) => f.url))));
    await expect.poll(frames).toContain(`${site.other}/inner-page`);

    // The assistant acts in the named tab (on screen): its click sets its opener's address (#605 r1). Its opener's form and
    // eval are of another site from it here (same-site, #607 refuses the tab first: below).
    await send(panel, act([{ tool: 'snapshot' }, { tool: 'click', name: 'Via opener' }]));
    const siteCard = panel.getByRole('group', { name: /^Let the assistant click and type on / });
    await expect(siteCard).toBeVisible({ timeout: 20_000 });
    await shell.waitForTimeout(700);
    await siteCard.getByRole('button', { name: 'Allow for this chat' }).click();
    await expect.poll(() => actingTurns(config), { timeout: 30_000 }).toBe(1);
    const firstCaught = lastActing(config).filter((step) => step.tool === 'click').map((step) => (JSON.parse(step.result) as { data: { caught?: string[] } }).data.caught);
    // Its opener sent to the acted tab's own site: #607's gate (#610 r1, Opus's S2) refuses it before #605's, in its words.
    expect(firstCaught).toEqual([[`A window this tab can reach tried to go to ${site.other}/moved-opener while the assistant acted; Chord stopped it`]]);
    await expect(panel.getByText(/A window this tab can reach tried to go to .*moved-opener.* while the assistant acted; Chord stopped it/)).toBeVisible();
    expect(await urls()).toContain(`${site.origin}/related`);
    expect((await urls()).filter((u) => u.includes('/moved-'))).toEqual([]);

    // Back on the first tab: the assistant clicks its link named for the other tab, and a window.open naming it.
    const nodeId = await shell.evaluate(async (u) => {
      const { state } = await (window as unknown as { chord: { state: { snapshot(): Promise<{ state: { nodes: Record<string, Record<string, { id: string; kind: string; url?: string }>> } }> } } }).chord.state.snapshot();
      return Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url === u)!.id;
    }, `${site.origin}/related`);
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId });
    await send(panel, act([{ tool: 'snapshot' }, { tool: 'click', name: 'Named link' }, { tool: 'click', name: 'Retarget' }, { tool: 'click', name: 'Post to popup' }, { tool: 'click', name: 'Sub link' }]));
    // Its own site's card (the first was the named tab's site).
    await expect(siteCard.last()).toBeVisible({ timeout: 20_000 });
    await shell.waitForTimeout(700);
    await siteCard.last().getByRole('button', { name: 'Allow for this chat' }).click();
    // A click that submits asks first (a risky step): allowed, so the click happens, and what it sets off is refused.
    const sendCard = panel.getByRole('group', { name: /^Send this on / }).last();
    await expect(sendCard).toBeVisible({ timeout: 20_000 });
    await shell.waitForTimeout(700);
    await sendCard.getByRole('button', { name: 'Allow', exact: true }).click();
    await expect.poll(() => actingTurns(config), { timeout: 30_000 }).toBe(2);
    // Each click's result says what it set off and was refused (the chat shows the same, in the step's row).
    const caught = lastActing(config).filter((step) => step.tool === 'click').map((step) => (JSON.parse(step.result) as { data: { caught?: string[] } }).data.caught);
    // The tabs it targets by name are of other sites here: Chromium doesn't move them by a name from this page (nothing
    // moves, and nothing is set off to say). What it does set off, a post into its own popup, is refused and said. (Of its
    // own site, #607 refuses the tab before any click: the row's end.)
    // Into the acted tab's own site: #607's gate's words (#610 r1, Opus's S2).
    expect(caught[2]).toEqual([`A window this tab can reach tried to go to ${site.origin}/popup-post while the assistant acted; Chord stopped it`]);
    // Nothing posted into the popup, and the other tab's frame stayed.
    expect(reached.filter((r) => r.includes('/popup-post'))).toEqual([]);
    expect(await frames()).toContain(`${site.other}/inner-page`);
    expect((await frames()).filter((u) => u.includes('/moved-sub') || u.includes('/popup-post'))).toEqual([]);
    expect(await urls()).toContain(`${site.other}/named`);
    expect((await urls()).filter((u) => u.includes('/moved-'))).toEqual([]);

    // #607: a named tab of the same site, whose page could submit its opener's form or eval in it: the assistant never
    // acts there, so nothing it sets off can. (Past the last click's catch first: a window opened in it is refused.)
    await shell.waitForTimeout(7000);
    await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((w) => w.getURL() === u)!.mainFrame.executeJavaScript(`void window.open('/named', 'same')`, true), `${site.origin}/related`);
    await expect.poll(urls).toContain(`${site.origin}/named`);
    reached.length = 0;
    await send(panel, act([{ tool: 'snapshot' }, { tool: 'click', name: 'Via form' }, { tool: 'click', name: 'Opener eval' }]));
    await expect.poll(() => actingTurns(config), { timeout: 30_000 }).toBe(3);
    for (const step of lastActing(config).filter((s) => s.tool === 'click')) expect(step.result).toMatch(/This tab can reach “Related” \(127\.0\.0\.1:\d+\), a window of the same site/);
    expect(reached.filter((r) => r.includes('/related-post'))).toEqual([]);
    expect((await urls()).filter((u) => u.includes('/moved-'))).toEqual([]);
  } finally {
    await app.close();
  }
});

test('#605 r2: a popup that drops its opener first still can’t move it (SF1); your own click and typed address there are yours, and the assistant’s own click there says why (SF2)', async () => {
  test.setTimeout(150_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch(profile, config);
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    const { windowId } = await where(shell);
    const o = site.origin;
    const urls = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().map((w) => w.getURL()));
    const frames = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().flatMap((w) => (w.isDestroyed() ? [] : w.mainFrame.framesInSubtree.map((f) => f.url))));
    const nodeOfUrl = (match: (u: string) => boolean) =>
      shell.evaluate(async (src) => {
        const test = new Function('u', `return (${src})(u)`) as (u: string) => boolean;
        const { state } = await (window as unknown as { chord: { state: { snapshot(): Promise<{ state: { nodes: Record<string, Record<string, { id: string; kind: string; url?: string }>> } }> } } }).chord.state.snapshot();
        return Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url !== undefined && test(n.url))!.id;
      }, match.toString());
    const activate = async (match: (u: string) => boolean) => dispatch(shell, { t: 'tab.activate', windowId, nodeId: await nodeOfUrl(match) });
    /** The assistant's turn: `steps` after a snapshot; each site's card and each step's card allowed as it comes. */
    let turns = 0;
    const turn = async (steps: object[]) => {
      await send(panel, act([{ tool: 'snapshot' }, ...steps]));
      const until = Date.now() + 30_000;
      while (Date.now() < until && actingTurns(config) <= turns) {
        for (const [group, label] of [[/^Let the assistant click and type on /, 'Allow for this chat'], [/^Send this on /, 'Allow']] as const) {
          const button = panel.getByRole('group', { name: group }).last().getByRole('button', { name: label, exact: true }).last();
          if ((await button.isVisible().catch(() => false)) && (await button.getAttribute('aria-disabled', GONE).catch(() => 'true')) !== 'true') {
            await shell.waitForTimeout(700);
            await button.click(GONE).catch(() => undefined);
          }
        }
        await shell.waitForTimeout(250);
      }
      turns++;
      await expect.poll(() => actingTurns(config), { timeout: 5_000 }).toBe(turns);
      return lastActing(config).filter((step) => step.tool === 'click');
    };
    const caughtOf = (steps: { result: string }[]) => steps.map((step) => (JSON.parse(step.result) as { data?: { caught?: string[] } }).data?.caught ?? []);

    await dispatch(shell, { t: 'tab.open', windowId, url: `${o}/rel2` });
    await expect.poll(urls).toContain(`${o}/rel2`);
    // Two popups: one of its own site, one of another (#607: the first is never acted in; the second is, and leases from it).
    const openFrom = (code: string) => app.evaluate(({ webContents }, [u, c]) => webContents.getAllWebContents().find((w) => w.getURL() === u)!.mainFrame.executeJavaScript(c, true), [`${o}/rel2`, code] as const);
    await openFrom(`void window.open('/pop2', 'same')`);
    await openFrom(`void window.open('${site.other}/pop2', 'cross')`);
    await expect.poll(urls).toContain(`${o}/pop2`);
    await expect.poll(urls).toContain(`${site.other}/pop2`);

    // SF1, through #607: the same-site popup nulls window.opener, then would submit the opener's form and eval its address.
    // The record of who opened it stays, so the assistant never acts there: nothing posted, nothing moved.
    await activate((u) => u.includes('127.0.0.1') && u.endsWith('/pop2'));
    for (const step of await turn([{ tool: 'click', name: 'Nulled submit' }, { tool: 'click', name: 'Nulled eval' }])) expect(step.result).toMatch(/This tab can reach “Rel2” \(127\.0\.0\.1:\d+\), a window of the same site/);
    expect(reached.filter((r) => r.includes('/rel2-post'))).toEqual([]);
    expect(await urls()).toContain(`${o}/rel2`);
    expect((await urls()).filter((u) => u.includes('/moved-nulled'))).toEqual([]);
    await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((w) => w.getURL() === u)!.close(), `${o}/pop2`);
    await expect.poll(urls).not.toContain(`${o}/pop2`);

    // SF2 (a): the assistant has just clicked in the other popup (its lease catches for a few seconds); you click a link
    // in the opener with your own hand: it moves.
    await activate((u) => u.includes('localhost') && u.endsWith('/pop2'));
    await turn([{ tool: 'click', name: 'Noop' }]);
    await activate((u) => u.endsWith('/rel2'));
    await app.evaluate(async ({ webContents }, u) => {
      const page = webContents.getAllWebContents().find((w) => w.getURL() === u)!;
      page.focus();
      const [x, y] = (await page.executeJavaScriptInIsolatedWorld(996, [{ code: `(() => { const r = document.getElementById('self').getBoundingClientRect(); return [Math.round(r.x + 10), Math.round(r.y + 10)]; })()` }])) as [number, number];
      page.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      page.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    }, `${o}/rel2`);
    await expect.poll(urls).toContain(`${o}/moved-userlink`);

    // An address you type there, during another lease: its frames load.
    await shell.waitForTimeout(7000);
    await activate((u) => u.includes('localhost') && u.endsWith('/pop2'));
    await turn([{ tool: 'click', name: 'Noop' }]);
    await dispatch(shell, { t: 'tab.navigate', nodeId: await nodeOfUrl((u) => u.endsWith('/moved-userlink')), url: `${o}/rel2-typed` });
    await expect.poll(frames).toContain(`${o}/inner-page`);

    // SF2 (b): the assistant's own click in the opener, while its click in the popup still catches: refused, and said
    // in the opener's own words.
    await shell.waitForTimeout(7000);
    await dispatch(shell, { t: 'tab.navigate', nodeId: await nodeOfUrl((u) => u.endsWith('/rel2-typed')), url: `${o}/rel2` });
    await expect.poll(urls).toContain(`${o}/rel2`);
    await activate((u) => u.includes('localhost') && u.endsWith('/pop2'));
    await turn([{ tool: 'click', name: 'Noop' }]);
    await activate((u) => u.endsWith('/rel2'));
    expect(caughtOf(await turn([{ tool: 'click', name: 'Agent link' }]))).toEqual([[`The page wasn’t moved to ${o}/moved-agentlink: a tab related to it was still under the assistant’s last action`]]);
    expect((await urls()).filter((u) => u.includes('/moved-agentlink'))).toEqual([]);
  } finally {
    await app.close();
  }
});

test('#549: Stop’s key (Ctrl+.) pressed in the page while the assistant acts is Stop, never your input: the clipboard the page changed is put back, its card comes down, and the chat says it stopped', async () => {
  test.setTimeout(120_000);
  // The system clipboard: only where it's the test's own (the Linux container, CI's runners).
  test.skip(!process.env['CI'] && !process.env['CHORD_E2E_DISPLAY'], 'uses the system clipboard: run it in the Linux container or CI');
  test.skip(process.platform === 'darwin', 'Ctrl+. here; ⌘. on a Mac is the same shortcut');
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch(profile, config);
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await dispatch(shell, { t: 'tab.open', windowId: (await where(shell)).windowId, url: `${site.other}/tricks` });
    await expect.poll(() => app.windows().some((p) => p.url().startsWith(`${site.other}/tricks`))).toBe(true);
    await app.evaluate(({ clipboard }) => clipboard.writeText('yours'));
    await send(panel, act([{ tool: 'snapshot' }, { tool: 'click', name: 'Copy along' }]));
    const siteCard = panel.getByRole('group', { name: /^Let the assistant click and type on / });
    await expect(siteCard).toBeVisible({ timeout: 20_000 });
    await shell.waitForTimeout(700);
    await siteCard.getByRole('button', { name: 'Allow for this chat' }).click();
    // Its click copied, then sent: the step waits on the Send data card, the page's copy on the clipboard meanwhile.
    // (A plain Copy's step ends at once and puts it back itself, 0.2 s on: round 1 of #557, S1.)
    const sendCard = panel.getByRole('group', { name: /^Send data to / });
    await expect(sendCard).toBeVisible({ timeout: 20_000 });
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('page-clipboard-text');
    // Stop's key, in the page, with the card up. On main it was also your input, which ended the lease as yours: the
    // page's copy stayed, as if you'd copied it, and the chat said you used the tab.
    await pressReal(app, `${site.other}/tricks`, '.', ['control']);
    await expect(sendCard).toHaveCount(0);
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText()), { timeout: 5_000 }).toBe('yours');
    await expect(panel.getByText('Interrupted.')).toBeVisible();
    await expect(panel.getByText('Stopped: you used the tab')).toHaveCount(0);
    await shell.waitForTimeout(7_000);
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('yours');
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('a same-origin frame in your tab: the assistant reads it, with no ref inside, and never acts there (#210, F8)', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch(profile, config);
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await dispatch(shell, { t: 'tab.open', windowId: (await where(shell)).windowId, url: `${site.origin}/framed` });
    await expect.poll(() => app.windows().some((p) => p.url().startsWith(`${site.origin}/framed`))).toBe(true);
    await shell.waitForTimeout(800);
    const before = actingTurns(config);
    await send(panel, act([{ tool: 'snapshot' }]));
    await expect.poll(() => actingTurns(config), { timeout: 20_000 }).toBe(before + 1);
    const outline = lastActing(config)[0]!.result;
    expect(outline).toContain('Inner button');
    expect(outline).toMatch(/button \\"Top button\\" \[ref=e\d+\]/);
    expect(outline).not.toMatch(/Inner button\\" \[ref=/);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('a page with no title: the tab and the assistant name its host, never the last page’s title; a field’s label without its colon (the owner’s test of the 0.15 preview)', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch(profile, config);
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await dispatch(shell, { t: 'tab.open', windowId: (await where(shell)).windowId, url: `${site.origin}/form` });
    await expect.poll(() => app.windows().some((p) => p.url().startsWith(`${site.origin}/form`))).toBe(true);
    /** The tab on screen's title, as the store has it. */
    const title = () =>
      shell.evaluate(async () => {
        const { windowId, state } = await (window as unknown as { chord: { state: { snapshot(): Promise<{ windowId: string; state: { windows: Record<string, { activeChordId: string; activeTab: Record<string, string | null> }>; nodes: Record<string, Record<string, { title?: string }>> } }> } } }).chord.state.snapshot();
        const w = state.windows[windowId]!;
        const id = w.activeTab[w.activeChordId]!;
        for (const bucket of Object.values(state.nodes)) if (bucket[id]) return bucket[id]!.title ?? null;
        return null;
      });
    await expect.poll(title).toBe('Sign up');
    // The same tab goes to a page with no <title>: no title of its own, so its host shows, never "Sign up".
    const page = app.windows().find((p) => p.url().startsWith(`${site.origin}/form`))!;
    await page.goto(`${site.origin}/plain`);
    await expect.poll(title).toBe('');
    const host = new URL(site.origin).host;
    // The assistant names it by its host, and quotes the field without its colon.
    await send(panel, act([{ tool: 'snapshot' }, { tool: 'type', name: 'Customer name:', args: { text: 'Ada' } }]));
    const siteCard = panel.getByRole('group', { name: /^Let the assistant click and type on / });
    await expect(siteCard).toBeVisible({ timeout: 20_000 });
    await expect(siteCard).toContainText('It wants to type in “Customer name”.');
    await shell.waitForTimeout(700);
    await siteCard.getByRole('button', { name: 'Allow for this chat' }).click();
    await expect.poll(() => actingTurns(config), { timeout: 30_000 }).toBe(1);
    await expect(panel.getByText(`Looked over “${host}”`)).toBeVisible();
    await expect(panel.getByText('Sign up')).toHaveCount(0);
    await expect(page.locator('input[name=customer]')).toHaveValue('Ada');
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('leaving the site asks with the address, an open redirect away asks too, and a chat that searched history shows what it types (M2e-2c)', async () => {
  test.setTimeout(150_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch(profile, config);
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    const card = (title: RegExp) => panel.getByRole('group', { name: title });
    const answer = async (title: RegExp, button: string) => {
      const c = card(title).last();
      await expect(c).toBeVisible({ timeout: 20_000 });
      await shell.waitForTimeout(700);
      await c.getByRole('button', { name: button, exact: true }).click();
      return c;
    };
    /** A card's words, read while it waits (answered, it's no longer a group), then the answer. */
    const readThenAnswer = async (title: RegExp, words: string[], button: string) => {
      const c = card(title).last();
      await expect(c).toBeVisible({ timeout: 20_000 });
      for (const w of words) await expect(c).toContainText(w);
      await shell.waitForTimeout(700);
      await c.getByRole('button', { name: button, exact: true }).click();
    };
    const tabUrl = () => app.evaluate(({ webContents }, o) => webContents.getAllWebContents().find((w) => w.getURL().startsWith(o))?.getURL() ?? '', site.origin);

    // navigate to another site: one card, the leaving card, with the whole address, never that site's own card (going
    // to a page isn't acting on it: the owner's test of the 0.15 preview). Don't: it stays.
    const away = `${site.other}/checkout?from=table`;
    await send(panel, act([{ tool: 'navigate', args: { url: away } }]));
    await readThenAnswer(/^Go to localhost:\d+\?$/, [away], 'Don’t');
    await expect(card(/^Let the assistant click and type on /)).toHaveCount(0);
    await expect.poll(() => actingTurns(config), { timeout: 20_000 }).toBe(1);
    expect(lastActing(config)[0]?.result).toContain('The user said no to this step');
    expect(await tabUrl()).toBe(`${site.origin}/table`);

    // The same site's address that sends you on to another: held at the redirect, and asks as leaving does.
    await send(panel, act([{ tool: 'navigate', args: { url: `${site.origin}/out?to=${encodeURIComponent(away)}` } }]));
    await answer(/^Let the assistant click and type on 127\.0\.0\.1:\d+\?$/, 'Allow for this chat');
    // The whole address the redirect goes to, its query too, and what sent it on (Neon's B1 and N5 on #151).
    await readThenAnswer(/^Go to /, [away, 'sends your tab to:'], 'Don’t');
    await expect.poll(() => actingTurns(config), { timeout: 20_000 }).toBe(2);
    // Still where it was (Claude's review of #151: tabUrl finds only this origin's tab, so not-localhost proved nothing).
    expect(await tabUrl()).toBe(`${site.origin}/table`);

    // A chat that searched history: what it types is shown first, in full.
    await dispatch(shell, { t: 'tab.open', windowId: (await where(shell)).windowId, url: `${site.origin}/order` });
    await expect.poll(() => app.windows().some((p) => p.url().startsWith(`${site.origin}/order`))).toBe(true);
    await send(panel, act([{ tool: 'search_history', args: { query: 'order' } }, { tool: 'snapshot' }, { tool: 'type', name: 'Order number', args: { text: 'W-104388' } }]));
    // Reading history asks first in this chat's scope.
    const read = panel.getByRole('group', { name: 'Asking permission' }).last();
    await expect(read).toBeVisible({ timeout: 20_000 });
    await read.getByRole('button', { name: 'Allow once' }).click();
    await readThenAnswer(/^Type this in “Order number”\?$/, ['“W-104388”'], 'Allow');
    await expect.poll(() => actingTurns(config), { timeout: 20_000 }).toBe(3);
    const page = app.windows().find((p) => p.url().startsWith(`${site.origin}/order`))!;
    await expect(page.locator('input[name=order]')).toHaveValue('W-104388');
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('a page of yours that rewrote itself (document.open()): the assistant’s type is refused before its click, nothing pressed or typed (#403)', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch(profile, config);
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await dispatch(shell, { t: 'tab.open', windowId: (await where(shell)).windowId, url: `${site.origin}/rewrite` });
    await expect.poll(() => app.windows().some((p) => p.url().startsWith(`${site.origin}/rewrite`))).toBe(true);
    const page = app.windows().find((p) => p.url().startsWith(`${site.origin}/rewrite`))!;
    await expect(page).toHaveTitle('Rewritten', { timeout: 15_000 });
    await send(panel, act([{ tool: 'snapshot' }, { tool: 'type', name: 'Name', args: { text: 'Ada' } }]));
    const siteCard = panel.getByRole('group', { name: /^Let the assistant click and type on / });
    await expect(siteCard).toBeVisible({ timeout: 20_000 });
    await shell.waitForTimeout(700);
    await siteCard.getByRole('button', { name: 'Allow for this chat' }).click();
    await expect.poll(() => actingTurns(config), { timeout: 30_000 }).toBe(1);
    // Nothing pressed first (the page logs every mousedown: before #403 its click went in), then the words.
    await expect(page.locator('#log')).toHaveText('');
    expect(lastActing(config).find((x) => x.tool === 'type')?.result).toContain('Chord can’t guard typing on this page');
    await expect(page.locator('#n')).toHaveValue('');
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('Alt+Tab to another app while it acts: Alt alone in the tab isn’t your using it, and the step goes on (the owner’s test of the 0.15 preview)', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch(profile, config);
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await dispatch(shell, { t: 'tab.open', windowId: (await where(shell)).windowId, url: `${site.origin}/order` });
    await expect.poll(() => app.windows().some((p) => p.url().startsWith(`${site.origin}/order`))).toBe(true);
    const page = app.windows().find((p) => p.url().startsWith(`${site.origin}/order`))!;
    await send(panel, act([{ tool: 'snapshot' }, { tool: 'type', name: 'Order number', args: { text: 'W-104388' } }]));
    const siteCard = panel.getByRole('group', { name: /^Let the assistant click and type on / });
    await expect(siteCard).toBeVisible({ timeout: 20_000 });
    // Alt+Tab away and back: the Alt goes to the page (its Tab to the OS), as a key you press there would.
    await app.evaluate(({ webContents }, origin) => {
      const tab = webContents.getAllWebContents().find((w) => w.getURL().startsWith(origin))!;
      tab.sendInputEvent({ type: 'keyDown', keyCode: 'Alt', modifiers: ['alt'] });
      tab.sendInputEvent({ type: 'keyUp', keyCode: 'Alt' });
    }, `${site.origin}/order`);
    await shell.waitForTimeout(700);
    await siteCard.getByRole('button', { name: 'Allow for this chat' }).click();
    await expect.poll(() => actingTurns(config), { timeout: 30_000 }).toBe(1);
    await expect(page.locator('input[name=order]')).toHaveValue('W-104388');
    expect(lastActing(config).find((x) => x.tool === 'type')?.result).not.toContain('refused');
    await expect(panel.getByText('Stopped: you used the tab')).toHaveCount(0);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('read another tab, then type: each card answered with a click in the panel, the pointer left over the page, and nothing stops it (the owner’s test of 9d1ad40)', async () => {
  test.setTimeout(150_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch(profile, config);
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await dispatch(shell, { t: 'tab.open', windowId: (await where(shell)).windowId, url: `${site.origin}/order` });
    await expect.poll(() => app.windows().some((p) => p.url().startsWith(`${site.origin}/order`))).toBe(true);
    const page = app.windows().find((p) => p.url().startsWith(`${site.origin}/order`))!;
    // The list of tabs, the other tab read, a look at this one, then typing: as the owner asked it.
    await send(panel, act([{ tool: 'list_tabs' }, { tool: 'read_tab', args: { tab_id: 't2' } }, { tool: 'snapshot' }, { tool: 'type', name: 'Order number', args: { text: 'W-104388' } }]));
    // Every card answered with a real click in the panel; then the pointer rests over the page, as a hand on the mouse leaves it.
    const deadline = Date.now() + 90_000;
    const answered: string[] = [];
    while ((await actingTurns(config)) < 1 && Date.now() < deadline) {
      const pending = panel.locator('[data-pending]').last();
      if ((await pending.count()) > 0 && (await pending.isVisible())) {
        await shell.waitForTimeout(700);
        for (const name of ['Allow once', 'Allow for this chat', 'Allow']) {
          const button = pending.getByRole('button', { name, exact: true });
          if ((await button.count()) > 0) {
            answered.push(`${(await pending.getAttribute('aria-label')) ?? ''}: ${name}`);
            await button.click();
            break;
          }
        }
        await page.mouse.move(40, 40);
        await page.mouse.move(80, 60);
      }
      await shell.waitForTimeout(200);
    }
    console.log(`cards: ${answered.join(' | ')}`);
    const steps = lastActing(config);
    expect(steps.find((x) => x.tool === 'read_tab')?.result, 'the other tab was read').not.toContain('error');
    expect(steps.find((x) => x.tool === 'type')?.result).not.toContain('took');
    await expect(page.locator('input[name=order]')).toHaveValue('W-104388');
    await expect(panel.getByText(/Stopped: you used the tab/)).toHaveCount(0);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('a long task: earlier updates fold into one row that opens in place; the final answer stays whole (the owner’s approved mock, 2026-11-25)', async () => {
  test.setTimeout(90_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch(profile, config);
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    // Its page titled first (#356): each look is named by the tab's title, so after a slow launch the first look, taken
    // before the title came, was named by the host and never counted with the rest.
    await expect(shell.getByRole('tree', { name: 'Unpinned tabs' }).getByRole('treeitem', { name: 'Table 7', exact: true })).toBeVisible({ timeout: 20_000 });
    const steps = ['Hand 1: seven-two, I folded.', 'Hand 2: I called.', 'Hand 3: I won the pot.', 'Hand 4: dealing now.'].flatMap((say) => [{ say }, { tool: 'snapshot' }]);
    await send(panel, act([...steps, { say: 'Done: I’m at 512. ' }]));
    await expect.poll(() => actingTurns(config), { timeout: 30_000 }).toBe(1);
    const earlier = panel.getByRole('button', { name: 'Earlier in this task (4)' });
    await expect(earlier).toBeVisible();
    await expect(earlier).toHaveAttribute('aria-expanded', 'false');
    await expect(panel.getByText('Done: I’m at 512. Done.', { exact: true })).toBeVisible();
    await expect(panel.getByText('Hand 1: seven-two, I folded.', { exact: true })).toHaveCount(0);
    // The folded steps' quiet row, counted (the fourth look led to the final answer: it stays beside it).
    // The count beside the clipped words, in the row's own name (#395); the look named by its page's title (#408).
    await expect(panel.getByRole('button', { name: 'Looked over “Table 7” (3 times)', exact: true })).toBeVisible();
    await earlier.click();
    await expect(earlier).toHaveAttribute('aria-expanded', 'true');
    await expect(panel.getByText('Hand 1: seven-two, I folded.', { exact: true })).toBeVisible();
    await expect(panel.getByText('Hand 4: dealing now.', { exact: true })).toBeVisible();
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('what the assistant writes between its steps is a paragraph each, never glued together (the owner’s card-game run on 982ce10)', async () => {
  test.setTimeout(90_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch(profile, config);
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await send(panel, act([{ say: 'Waiting for the bots to act.' }, { tool: 'snapshot' }, { say: 'Only Arthur called. ' }]));
    await expect.poll(() => actingTurns(config), { timeout: 30_000 }).toBe(1);
    await expect(panel.getByText('Waiting for the bots to act.', { exact: true })).toBeVisible();
    await expect(panel.getByText('Only Arthur called. Done.', { exact: true })).toBeVisible();
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('a page whose service worker sends its POSTs: while the assistant acts, its requests skip the worker and are held and asked about; after, the worker is back (M2e-2b, C3)', async () => {
  test.setTimeout(120_000);
  reached.length = 0;
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch(profile, config);
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    const windowId = (await where(shell)).windowId;
    // On localhost: a service worker needs a secure context.
    await dispatch(shell, { t: 'tab.open', windowId, url: `${site.other}/sw` });
    await expect.poll(() => app.windows().some((p) => p.url().startsWith(`${site.other}/sw`))).toBe(true);
    const page = app.windows().find((p) => p.url().startsWith(`${site.other}/sw`))!;
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), { timeout: 15_000 }).toBe(true);
    // Before: the worker's own (the page sends through it, as it always does).
    await page.evaluate(() => fetch('/swmove', { method: 'POST', body: 'yours' }));
    expect(reached).toEqual(['POST /swmove?sw']);
    reached.length = 0;
    await send(panel, act([{ tool: 'snapshot' }, { tool: 'click', name: 'Move' }]));
    const siteCard = panel.getByRole('group', { name: /^Let the assistant click and type on / });
    await expect(siteCard).toBeVisible({ timeout: 20_000 });
    await shell.waitForTimeout(700);
    await siteCard.getByRole('button', { name: 'Allow for this chat' }).click();
    // The click's POST skipped the worker: held, and asked about; nothing reached the site meanwhile.
    const sendCard = panel.getByRole('group', { name: /^Send data to / });
    await expect(sendCard).toBeVisible({ timeout: 15_000 });
    expect(reached).toEqual([]);
    await shell.waitForTimeout(700);
    await sendCard.getByRole('button', { name: 'Allow', exact: true }).click();
    await expect.poll(() => reached).toEqual(['POST /swmove']);
    await expect.poll(() => actingTurns(config), { timeout: 20_000 }).toBe(1);
    // After the lease (6 s after its last action): the worker sends the page's POSTs again (Neon's N2 on #150).
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), { timeout: 15_000 }).toBe(true);
    await shell.waitForTimeout(7_000);
    reached.length = 0;
    await page.evaluate(() => fetch('/swmove', { method: 'POST', body: 'yours' }));
    await expect.poll(() => reached).toEqual(['POST /swmove?sw']);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('#624: a page that closes itself as the assistant clicks (at once, from a timer, from a promise): it stays, what it sends on its way out is held and asked about, and it’s left open', async () => {
  test.setTimeout(240_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch(profile, config);
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    const note = panel.getByText('The page tried to close itself while the assistant acted; Chord kept it open, and what it sent as it went waits on your answer');
    for (const [i, name] of ['Leave', 'Leave soon', 'Leave after'].entries()) {
      reached.length = 0;
      const url = `${site.origin}/closer?${i}`;
      await dispatch(shell, { t: 'tab.open', windowId: (await where(shell)).windowId, url });
      await expect.poll(() => app.windows().some((p) => p.url() === url)).toBe(true);
      const open = () => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().some((w) => !w.isDestroyed() && w.getURL() === u), url);
      const before = actingTurns(config);
      await send(panel, act([{ tool: 'snapshot' }, { tool: 'click', name }]));
      const siteCard = panel.getByRole('group', { name: /^Let the assistant click and type on / });
      if (i === 0) {
        await expect(siteCard).toBeVisible({ timeout: 20_000 });
        await shell.waitForTimeout(700);
        await siteCard.getByRole('button', { name: 'Allow for this chat' }).click();
      }
      // Its close held: the page stays, said in the chat; what it sent on its way out is held, its card up.
      await expect(note).toHaveCount(i + 1, { timeout: 20_000 });
      const sendCard = panel.getByRole('group', { name: /^Send data to / });
      await expect(sendCard.first()).toBeVisible();
      expect(await open(), name).toBe(true);
      expect(reached, name).toEqual([]);
      // Not sent: each card's Don't (one can replace another as it's asked).
      await expect
        .poll(
          async () => {
            const n = await sendCard.count();
            if (n > 0) await sendCard.first().getByRole('button', { name: 'Don’t' }).click({ timeout: 2000 }).catch(() => undefined);
            return n;
          },
          { timeout: 30_000 },
        )
        .toBe(0);
      await expect.poll(() => actingTurns(config), { timeout: 30_000 }).toBeGreaterThan(before);
      // Past the lease's end (its tail and AFTER_MS): left open, and nothing it held went.
      await shell.waitForTimeout(8000);
      expect(await open(), name).toBe(true);
      expect(reached.filter((r) => r.startsWith('POST /move')), name).toEqual([]);
    }
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('#624 (Fable’s review): the page’s own navigations as the assistant clicks (back, reload, a form, a meta refresh, a page with frames of its own) go, never held as a close; another site’s frame’s top.close(), and a sandboxed frame’s, aren’t held (stated limits)', async () => {
  test.setTimeout(240_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch(profile, config);
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    const closeNote = panel.getByText(/^The page tried to close itself while the assistant acted/);
    await dispatch(shell, { t: 'tab.open', windowId: (await where(shell)).windowId, url: `${site.origin}/navs-first` });
    await expect.poll(() => app.windows().some((p) => p.url() === `${site.origin}/navs-first`)).toBe(true);
    const page = app.windows().find((p) => p.url() === `${site.origin}/navs-first`)!;
    const toNavs = async () => {
      await page.evaluate(() => void (location.href = '/navs'));
      await expect.poll(() => page.url()).toBe(`${site.origin}/navs`);
      await page.waitForLoadState('load');
    };
    let allowed = false;
    const click = async (name: string) => {
      const before = actingTurns(config);
      await send(panel, act([{ tool: 'snapshot' }, { tool: 'click', name }]));
      if (!allowed) {
        const siteCard = panel.getByRole('group', { name: /^Let the assistant click and type on / });
        await expect(siteCard).toBeVisible({ timeout: 20_000 });
        await shell.waitForTimeout(700);
        await siteCard.getByRole('button', { name: 'Allow for this chat' }).click();
        allowed = true;
      }
      // A submit is a step that asks every time: its card allowed.
      await expect
        .poll(
          async () => {
            const step = panel.getByRole('group').filter({ hasText: 'The assistant is about to click' }).getByRole('button', { name: 'Allow', exact: true });
            if (await step.count()) await step.first().click({ timeout: 2000 }).catch(() => undefined);
            // What a page sends meanwhile (the frame's POST after its top.close()): not sent.
            const sending = panel.getByRole('group', { name: /^Send data to / }).getByRole('button', { name: 'Don’t' });
            if (await sending.count()) await sending.first().click({ timeout: 2000 }).catch(() => undefined);
            return actingTurns(config);
          },
          { timeout: 30_000 },
        )
        .toBeGreaterThan(before);
    };
    await toNavs();
    await click('Back');
    await expect.poll(() => page.url(), { timeout: 15_000 }).toBe(`${site.origin}/navs-first`);
    await toNavs();
    const loads = navLoads;
    await click('Reload');
    await expect.poll(() => navLoads, { timeout: 15_000 }).toBeGreaterThan(loads);
    await click('Submit');
    await expect.poll(() => page.url(), { timeout: 15_000 }).toMatch(/\/navs-done\?$|\/navs-done$/);
    await toNavs();
    await click('Refresh');
    await expect.poll(() => page.url(), { timeout: 15_000 }).toBe(`${site.origin}/navs-done?refresh`);
    // A page with frames of its own process going on by itself: never held by a frame's copy of the hold (#634 r2).
    await page.evaluate(() => void (location.href = '/navs-framed'));
    await expect.poll(() => page.url()).toBe(`${site.origin}/navs-framed`);
    await page.waitForLoadState('load');
    await click('Go on');
    await expect.poll(() => page.url(), { timeout: 15_000 }).toBe(`${site.origin}/navs-done?framed`);
    expect(await closeNote.count()).toBe(0);
    // Another site's frame (its own process) calling top.close(): no beforeunload runs there, so nothing is held as a
    // close (Fable's B1: a stated limit, #633). Measured in the spike: the page stayed.
    reached.length = 0;
    await page.evaluate(() => void (location.href = '/xclose-host'));
    await expect.poll(() => page.url()).toBe(`${site.origin}/xclose-host`);
    await page.waitForTimeout(1500);
    await click('Close from frame');
    await page.waitForTimeout(3000);
    expect(await closeNote.count()).toBe(0);
    const stayed = await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().some((w) => !w.isDestroyed() && w.getURL() === u), `${site.origin}/xclose-host`);
    console.log(`[#624] another site's frame's top.close(): page stayed ${stayed}; reached ${JSON.stringify(reached)}`);
    // A sandboxed frame the page writes itself (Opus's B on #634): no beforeunload in the top, so not held: the tab
    // closes and its keepalive goes. Logged, a stated limit (#633), until scripts can't close tabs (the owner's call).
    reached.length = 0;
    await page.evaluate(() => void (location.href = '/sbx-host'));
    await expect.poll(() => page.url()).toBe(`${site.origin}/sbx-host`);
    await page.waitForTimeout(1500);
    const sbxTurns = actingTurns(config);
    await send(panel, act([{ tool: 'snapshot' }, { tool: 'click', name: 'Close from sandbox' }]));
    await expect.poll(() => actingTurns(config), { timeout: 30_000 }).toBeGreaterThan(sbxTurns);
    await shell.waitForTimeout(3000);
    expect(await closeNote.count()).toBe(0);
    const sbxStayed = await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().some((w) => !w.isDestroyed() && w.getURL() === u), `${site.origin}/sbx-host`);
    console.log(`[#624] a sandboxed frame's top.close() (a stated limit): page stayed ${sbxStayed}; reached ${JSON.stringify(reached)}`);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('#338: a page’s Print the assistant clicks in your tab doesn’t print, and the chat says so; once it’s done, the page’s Print prints', async () => {
  test.setTimeout(150_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch(profile, config);
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await dispatch(shell, { t: 'tab.open', windowId: (await where(shell)).windowId, url: `${site.origin}/printer` });
    await expect.poll(() => app.windows().some((p) => p.url().startsWith(`${site.origin}/printer`))).toBe(true);
    const page = app.windows().find((p) => p.url().startsWith(`${site.origin}/printer`))!;
    await send(panel, act([{ tool: 'snapshot' }, { tool: 'click', name: 'Print' }]));
    const siteCard = panel.getByRole('group', { name: /^Let the assistant click and type on / });
    await expect(siteCard).toBeVisible({ timeout: 20_000 });
    await shell.waitForTimeout(700);
    await siteCard.getByRole('button', { name: 'Allow for this chat' }).click();
    await expect.poll(() => actingTurns(config), { timeout: 30_000 }).toBe(1);
    // Asked, held: the page went on, and its print (the spy) never ran.
    await expect(page.locator('#log')).toHaveText('before after ');
    await expect(panel.getByText('The page tried to print while the assistant acted; Chord didn’t print it')).toBeVisible();
    // In the click's own result, so the model hears it there (Fable's N1 on #346).
    expect(lastActing(config)[1]!.result).toContain('The page tried to print while the assistant acted');
    // The lease over (its tail and AFTER_MS past the last action): the page's own Print prints again.
    await page.waitForTimeout(8000);
    await page.getByRole('button', { name: 'Print' }).click();
    await expect(page.locator('#log')).toHaveText('before after before printed after ');
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('#338: Chromium’s own print, clicked by the assistant in your tab: no dialog holds the page, and the next read works', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch(profile, config);
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await dispatch(shell, { t: 'tab.open', windowId: (await where(shell)).windowId, url: `${site.origin}/printer-native` });
    await expect.poll(() => app.windows().some((p) => p.url().startsWith(`${site.origin}/printer-native`))).toBe(true);
    const page = app.windows().find((p) => p.url().startsWith(`${site.origin}/printer-native`))!;
    await send(panel, act([{ tool: 'snapshot' }, { tool: 'click', name: 'Print' }, { tool: 'read_tab' }]));
    const siteCard = panel.getByRole('group', { name: /^Let the assistant click and type on / });
    await expect(siteCard).toBeVisible({ timeout: 20_000 });
    await shell.waitForTimeout(700);
    await siteCard.getByRole('button', { name: 'Allow for this chat' }).click();
    await expect.poll(() => actingTurns(config), { timeout: 45_000 }).toBe(1);
    await expect(page.locator('#log')).toHaveText('before after ');
    const steps = lastActing(config);
    expect(steps.map((s) => s.tool)).toEqual(['snapshot', 'click', 'read_tab']);
    // Read: the page answered (before #338 it was held by the dialog: *That page could not be read.*).
    expect(steps[2]!.result).not.toContain('refused');
    expect(steps[2]!.result).toContain('before after');
    await expect(panel.getByText('The page tried to print while the assistant acted; Chord didn’t print it')).toBeVisible();
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

/** #346: the assistant on a page of the site, after Allow for this chat; its turn's steps, once they're done. */
async function actOn(path: string, steps: object[], turns = 1) {
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch(profile, config);
  const shell = await shellOf(app);
  const panel = await openAssistant(shell);
  const url = path.startsWith('http') ? path : `${site.origin}${path}`;
  await dispatch(shell, { t: 'tab.open', windowId: (await where(shell)).windowId, url });
  await expect.poll(() => app.windows().some((p) => p.url().startsWith(url))).toBe(true);
  const page = app.windows().find((p) => p.url().startsWith(url))!;
  await send(panel, act(steps));
  const siteCard = panel.getByRole('group', { name: /^Let the assistant click and type on / });
  await expect(siteCard).toBeVisible({ timeout: 20_000 });
  await shell.waitForTimeout(700);
  await siteCard.getByRole('button', { name: 'Allow for this chat' }).click();
  await expect.poll(() => actingTurns(config), { timeout: 45_000 }).toBe(turns);
  return {
    app,
    page,
    panel,
    steps: () => lastActing(config),
    close: async () => {
      await app.close();
      rmSync(profile, { recursive: true, force: true });
      rmSync(config, { recursive: true, force: true });
    },
  };
}

const PRINT_NOTE = 'The page tried to print while the assistant acted';

test('#346, Neon’s B1: a removed frame’s execCommand called on the top’s document, while the assistant acts: held, said, the page goes on', async () => {
  test.setTimeout(120_000);
  const r = await actOn('/printer-detached', [{ tool: 'snapshot' }, { tool: 'click', name: 'Print' }, { tool: 'read_tab' }]);
  try {
    await expect(r.page.locator('#log')).toHaveText('before after ');
    const steps = r.steps();
    expect(steps[1]!.result).toContain(PRINT_NOTE);
    expect(steps[2]!.result).not.toContain('refused');
  } finally {
    await r.close();
  }
});

test('#346, Neon’s B2: the top gone to a blob: page that prints as it loads, while the assistant acts: held, said, the page goes on', async () => {
  test.setTimeout(120_000);
  const r = await actOn('/printer-blob', [{ tool: 'snapshot' }, { tool: 'click', name: 'Print' }]);
  try {
    await expect.poll(() => r.page.url(), { timeout: 10_000 }).toMatch(/^blob:/);
    // The blob: page ran past its print: it isn't held by a dialog.
    await expect(r.page.locator('#log')).toHaveText('before after', { timeout: 10_000 });
    await expect(r.panel.getByText(/^The page tried to print while the assistant acted/)).toBeVisible({ timeout: 10_000 });
    // #348: the model hears it too: the click's own answer (refused, the blob: page never read) names it.
    expect(r.steps()[1]!.result).toContain(PRINT_NOTE);
  } finally {
    await r.close();
  }
});

test('#346, Fable’s B1 (probe E): another site’s frame printing while the assistant acts is held and said; once the lease is over, it prints with no reload', async () => {
  test.setTimeout(150_000);
  const r = await actOn('/xframe', [{ tool: 'snapshot' }, { tool: 'click', name: 'Print' }, { sleep: 1000 }, { tool: 'read_tab' }]);
  try {
    // Held in the frame: its own print (it set one: it posts frame-printed) never ran; it went on (frame-returned).
    await expect(r.page.locator('#log')).toContainText('frame-returned');
    await expect(r.page.locator('#log')).not.toContainText('frame-printed');
    await expect(r.panel.getByText(/^The page tried to print while the assistant acted/)).toBeVisible();
    // In the click's own result (Fable's nit 1, round 2).
    expect(r.steps()[1]!.result).toContain(PRINT_NOTE);
    // The lease over: your own click in the page, and the frame prints (its own print runs), with no reload.
    await r.page.waitForTimeout(9000);
    await r.page.getByRole('button', { name: 'Print' }).click();
    await expect(r.page.locator('#log')).toContainText('frame-printed');
  } finally {
    await r.close();
  }
});

test('#346, Fable’s SF1 (probe A): two prints in two steps back to back: each step’s result says its own', async () => {
  test.setTimeout(120_000);
  const r = await actOn('/printer-native', [{ tool: 'snapshot' }, { tool: 'click', name: 'Print' }, { tool: 'click', name: 'Print' }]);
  try {
    await expect(r.page.locator('#log')).toHaveText('before after before after ');
    const steps = r.steps();
    expect(steps[1]!.result).toContain(PRINT_NOTE);
    expect(steps[2]!.result).toContain(PRINT_NOTE);
  } finally {
    await r.close();
  }
});

for (const [path, what] of [
  ['/printer-clobber-div', '<div id="__chordPrintHold"> and <form name="addEventListener">'],
  ['/printer-clobber-frame', '<iframe name="__chordPrintUntil">'],
] as const) {
  test(`#346, Neon’s B1 (round 2): a page with ${what}, the names the hold once used, while the assistant acts: held, said, the page goes on`, async () => {
    test.setTimeout(120_000);
    const r = await actOn(path, [{ tool: 'snapshot' }, { tool: 'click', name: 'Print' }]);
    try {
      await expect(r.page.locator('#log')).toHaveText('before after ');
      expect(r.steps()[1]!.result).toContain(PRINT_NOTE);
    } finally {
      await r.close();
    }
  });
}

test('#395: the same alert again and again, in two steps with the assistant’s words between: each step’s row counts its own, never one above the words (Fable’s and Carbon’s B1)', async () => {
  test.setTimeout(120_000);
  const r = await actOn('/alerter', [{ tool: 'snapshot' }, { tool: 'click', name: 'Save' }, { say: 'Saved once.' }, { tool: 'click', name: 'Save' }]);
  try {
    // Each burst said once with its count, in its own place; never one row with both.
    await expect(r.panel.getByText(/\(5 times\)/)).toHaveCount(2);
    await expect(r.panel.getByText(/\(10 times\)/)).toHaveCount(0);
    // The model heard each step's own.
    const steps = r.steps();
    expect(steps[1]!.result).toContain('it was closed (5 times)');
    expect(steps[2]!.result).toContain('it was closed (5 times)');
  } finally {
    await r.close();
  }
});

test('#395, Carbon’s probe: an alert, the assistant’s words, then the same alert from another click: its own row after the words, never “(2 times)” on the one above', async () => {
  test.setTimeout(120_000);
  const r = await actOn('/alerter-two', [{ tool: 'snapshot' }, { tool: 'click', name: 'First' }, { sleep: 1500 }, { say: 'The page showed an alert on First. Trying Second now.' }, { tool: 'click', name: 'Second' }]);
  try {
    await expect(r.panel.getByText('The page showed an alert on First. Trying Second now.', { exact: true })).toBeVisible();
    await expect(r.panel.getByText(/\(2 times\)/)).toHaveCount(0);
    // First's came after its answer: the model hears it with Second's, as earlier; Second's own, as its own (#348).
    const second = JSON.parse(r.steps()[2]!.result) as { data: { caught?: string[]; earlier?: string[] } };
    expect(second.data.earlier).toEqual(['The page showed an alert (alert: “Saved”); it was closed']);
    expect(second.data.caught).toEqual(['The page showed an alert (alert: “Saved”); it was closed']);
  } finally {
    await r.close();
  }
});

test('#395, round 2: a click and the alert it set off 25 times: the closed row’s count is on screen, beside the clipped words, never clipped with them', async () => {
  test.setTimeout(120_000);
  const r = await actOn('/alerter-25', [{ tool: 'snapshot' }, { tool: 'click', name: 'Burst25' }]);
  try {
    const row = r.panel.locator('button[aria-expanded="false"][title*="(25 times)"]');
    await expect(row).toBeVisible();
    const count = row.getByText('(25 times)', { exact: true });
    await expect(count).toBeVisible();
    const [rowBox, countBox] = [await row.boundingBox(), await count.boundingBox()];
    expect(rowBox && countBox).toBeTruthy();
    // Inside the row's button, whole: its right edge within the button's, and nothing of it overflowed.
    expect(countBox!.x + countBox!.width).toBeLessThanOrEqual(rowBox!.x + rowBox!.width + 0.5);
    expect(await count.evaluate((el) => el.scrollWidth <= el.clientWidth + 0.5)).toBe(true);
    // Its whole label, in the order things came (the alerts, then the click's own row), as its title.
    expect(await row.getAttribute('title')).toBe('The page showed an alert (alert: “Saved”); it was closed (25 times) · Clicked “Burst25”');
  } finally {
    await r.close();
  }
});

test('#398: 30 different alerts on one click: 20 rows in the chat, then one row with how many more', async () => {
  test.setTimeout(120_000);
  const r = await actOn('/alerter-varied', [{ tool: 'snapshot' }, { tool: 'click', name: 'Many' }]);
  try {
    const row = r.panel.locator('button[aria-expanded][title*="more notes from this page"]');
    await expect(row).toBeVisible();
    // Closed: the tail on screen beside the clipped words, inside the button, never clipped with them (#412).
    const tail = row.locator('span', { hasText: /10 more notes from this page$/ }).last();
    await expect(tail).toBeVisible();
    const [rowBox, tailBox] = [await row.boundingBox(), await tail.boundingBox()];
    expect(tailBox!.x + tailBox!.width).toBeLessThanOrEqual(rowBox!.x + rowBox!.width + 0.5);
    expect(await tail.evaluate((el) => el.scrollWidth <= el.clientWidth + 0.5)).toBe(true);
    await row.click();
    await expect(r.panel.getByRole('listitem').filter({ hasText: /^The page showed an alert/ })).toHaveCount(20);
    await expect(r.panel.getByRole('listitem').filter({ hasText: /^10 more notes from this page/ })).toHaveCount(1);
    // The model hears them as #395 caps them (the unit test reads its whole result; the fixture keeps 600 characters).
    expect(r.steps()[1]!.result).toContain('The page showed an alert (alert: “Saved 0”)');
  } finally {
    await r.close();
  }
});

