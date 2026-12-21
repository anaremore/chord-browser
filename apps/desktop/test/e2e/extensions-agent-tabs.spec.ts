/** Extensions and an agent's tab (#920, #921): from their pages, workers and frames, an agent's tab is as one that doesn't exist. Every call Electron makes by a tab's ID is checked. */
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { failOnMainErrors } from './main-errors';
import { isShell, pageWhere, runAction } from './a11y-kit';
import { CODEX, agents, answer, appDir, launch, relay, startAgentSite } from './agents-shared';

failOnMainErrors();

let site: Awaited<ReturnType<typeof startAgentSite>>;
test.beforeAll(async () => {
  site = await startAgentSite();
});
test.afterAll(() => site.server.close());

test('extensions can’t run scripts in an agent’s tab, nor act on it by its ID, from their pages, frames and workers (#920, #922; S24 checklist G4)', async () => {
  test.setTimeout(300_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  // The test extension with `scripting`, and the site among its host permissions, as one you allowed there. Its worker
  // runs what it's sent, so the call is made there too.
  const folder = join(profile, 'scripting-extension');
  cpSync(resolve(appDir, 'test/fixtures/extension'), folder, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')) as { permissions: string[] };
  writeFileSync(
    join(folder, 'manifest.json'),
    JSON.stringify({
      ...manifest,
      permissions: [...manifest.permissions, 'scripting', 'webNavigation'],
      host_permissions: ['http://127.0.0.1/*'],
      // Its content script on localhost too: the other site a pinned tab's link opens in Peek.
      content_scripts: [{ matches: ['http://127.0.0.1/*', 'http://localhost/*'], js: ['content.js'], run_at: 'document_start' }],
      web_accessible_resources: [
        { resources: ['frame.html', 'frame.js'], matches: ['http://127.0.0.1/*', 'http://localhost/*'] },
        { resources: ['warhost.html', 'warhost-named.html', 'warhost-named.js', 'war.html'], matches: ['http://127.0.0.1/*'] },
        { resources: ['sbx-win.html', 'sbx-win.js'], matches: ['<all_urls>'], extension_ids: ['*'] },
      ],
      sandbox: { pages: ['sbx-m.html'] },
    }),
  );
  // A frame of its own page (#922): it asks as its first script runs, and keeps what came of it.
  writeFileSync(join(folder, 'frame.html'), '<!doctype html><html><head><script src="frame.js"></script></head><body>frame</body></html>');
  writeFileSync(
    join(folder, 'frame.js'),
    `const q = new URLSearchParams(location.search); chrome.scripting.executeScript({ target: { tabId: Number(q.get('tab')) }, func: () => location.pathname }).then(([r]) => ({ ran: r?.result ?? null }), (e) => ({ refused: String(e?.message ?? e) })).then((r) => chrome.storage.local.set({ ['frame-' + q.get('as')]: r }));`,
  );
  // A page of its own that puts a frame of its page in itself, and reads that frame's window before it has loaded.
  writeFileSync(join(folder, 'plain.html'), '<!doctype html><title>plain</title><p>plain</p>');
  // A page of its own with a frame of its page in it (for Back to it).
  writeFileSync(join(folder, 'hist.html'), '<!doctype html><html><head><script src="hist.js"></script></head><body>hist</body></html>');
  writeFileSync(join(folder, 'hist.js'), `const f = document.createElement('iframe'); f.id = 'inner'; f.src = 'plain.html'; document.documentElement.append(f);`);
  // A page that says to its parent what extension APIs it has: in a frame sandboxed by its attribute, and as a sandbox page.
  const says = `const c = globalThis.chrome; parent.postMessage({ sbx: location.search.slice(1), scripting: typeof c?.scripting, tabs: typeof c?.tabs, userScripts: typeof c?.userScripts, runtime: typeof c?.runtime }, '*');`;
  writeFileSync(join(folder, 'sbx.html'), '<!doctype html><html><head><script src="sbx.js"></script></head><body>sbx</body></html>');
  writeFileSync(join(folder, 'sbx-m.html'), '<!doctype html><html><head><script src="sbx.js"></script></head><body>sbx</body></html>');
  writeFileSync(join(folder, 'sbx.js'), says);
  // Sandboxed frames opening one of the extension's pages in a window (#946): by window.open (unsized and sized), a link
  // with a target, and a form; and the page opened there, saying its origin and what extension APIs it has.
  writeFileSync(join(folder, 'sbx-win.html'), '<!doctype html><html><head><script src="sbx-win.js"></script></head><body>win</body></html>');
  writeFileSync(
    join(folder, 'sbx-win.js'),
    `const c = globalThis.chrome; window.winSaid = { origin: globalThis.origin, scripting: typeof c?.scripting, tabs: typeof c?.tabs, userScripts: typeof c?.userScripts, runtime: typeof c?.runtime };`,
  );
  writeFileSync(
    join(folder, 'sbx-opener.html'),
    '<!doctype html><html><body><button id="b-open">open</button><button id="b-sized">sized</button><a id="b-link" target="_blank">link</a><form id="f-form" action="sbx-win.html" method="get" target="_blank"><input id="i-form" type="hidden" name="k"><button id="b-form" type="submit">form</button></form><script src="sbx-opener.js"></script></body></html>',
  );
  writeFileSync(
    join(folder, 'sbx-opener.js'),
    `const tag = new URLSearchParams(location.search).get('tag');
document.getElementById('b-open').onclick = () => void window.open('sbx-win.html?k=' + tag + '-open', '_blank');
document.getElementById('b-sized').onclick = () => void window.open('sbx-win.html?k=' + tag + '-sized', '_blank', 'width=300,height=220');
document.getElementById('b-link').href = 'sbx-win.html?k=' + tag + '-link';
document.getElementById('i-form').value = tag + '-form';`,
  );
  writeFileSync(
    join(folder, 'sbx-host.js'),
    `document.getElementById('top-open').onclick = () => void window.open('sbx-win.html?k=top-open', '_blank');
document.getElementById('top-sized').onclick = () => void window.open('sbx-win.html?k=top-sized', '_blank', 'width=300,height=220');
document.getElementById('top-noopener').onclick = () => void window.open('sbx-win.html?k=top-noopener', '_blank', 'width=300,height=220,noopener');`,
  );
  writeFileSync(
    join(folder, 'sbx-host.html'),
    '<!doctype html><html><body><button id="top-open">top-open</button><button id="top-sized">top-sized</button><button id="top-noopener">top-noopener</button><iframe id="kept" sandbox="allow-scripts allow-popups" src="sbx-opener.html?tag=kept"></iframe><iframe id="kept-form" sandbox="allow-scripts allow-popups allow-forms" src="sbx-opener.html?tag=kept"></iframe><iframe id="escaped" sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" src="sbx-opener.html?tag=escaped"></iframe><iframe id="escaped-form" sandbox="allow-scripts allow-popups allow-forms allow-popups-to-escape-sandbox" src="sbx-opener.html?tag=escaped"></iframe><script src="sbx-host.js"></script></body></html>',
  );
  // A page of its own with a frame of its page in its markup, that calls into that frame once it has loaded.
  writeFileSync(join(folder, 'fn.html'), '<!doctype html><html><head><script src="fn.js"></script></head><body>fn</body></html>');
  writeFileSync(join(folder, 'fn.js'), `window.hello = () => 'hi'; if (parent !== window) parent.addEventListener('load', () => void (parent.lateOnce = (parent.lateOnce || 0) + 1), { once: true });`);
  // …and one that says how its load came: what it could call at DOMContentLoaded, as it became complete, from window.onload
  // and a load listener; whether that load was the browser's; and a load listener its frame added as it loaded.
  writeFileSync(join(folder, 'ld.html'), '<!doctype html><html><head><script src="ld.js"></script></head><body><iframe id="f" src="fn.html"></iframe></body></html>');
  writeFileSync(
    join(folder, 'ld.js'),
    `const out = {}; const call = () => { try { return document.getElementById('f').contentWindow.hello(); } catch (e) { return e.name; } };
document.addEventListener('DOMContentLoaded', () => { out.dcl = call(); });
document.addEventListener('readystatechange', () => { if (document.readyState === 'complete') { out.complete = call(); out.completeAt = performance.now(); } });
window.onload = () => { out.prop = call(); };
addEventListener('load', (e) => { out.listener = call(); out.trusted = e.isTrusted; out.held = Math.round(performance.now() - out.completeAt); setTimeout(() => { out.late = window.lateOnce ?? 0; window.ld = out; if (parent !== window) parent.postMessage({ ld: location.search.slice(1), out }, '*'); }); });`,
  );
  writeFileSync(join(folder, 'fnp.html'), '<!doctype html><html><head><script src="fnp.js"></script></head><body><iframe id="f" src="fn.html"></iframe></body></html>');
  writeFileSync(join(folder, 'fnp.js'), `addEventListener('load', () => { let r; try { r = document.getElementById('f').contentWindow.hello(); } catch (e) { r = e.name; } parent.postMessage({ fnp: location.search.slice(1), r }, '*'); });`);
  // …in an object; and through a frame of its own with a frame of its own in it.
  writeFileSync(join(folder, 'fno.html'), '<!doctype html><html><head><script src="fnp.js"></script></head><body><object id="f" data="fn.html"></object></body></html>');
  writeFileSync(join(folder, 'mid.html'), '<!doctype html><html><body><iframe id="f" src="fn.html"></iframe></body></html>');
  writeFileSync(join(folder, 'fnn.html'), '<!doctype html><html><head><script src="fnn.js"></script></head><body><iframe id="f" src="mid.html"></iframe></body></html>');
  writeFileSync(join(folder, 'fnn.js'), `addEventListener('load', () => { let r; try { r = document.getElementById('f').contentWindow.document.getElementById('f').contentWindow.hello(); } catch (e) { r = e.name; } parent.postMessage({ fnp: location.search.slice(1), r }, '*'); });`);
  // …in an embed (read through its window), and in a shadow root (open, closed): what it can call, and how many loads
  // its element heard.
  writeFileSync(join(folder, 'fne.html'), '<!doctype html><html><body><embed id="f" src="fn.html" type="text/html"><script src="fne.js"></script></body></html>');
  writeFileSync(join(folder, 'fne.js'), `const e = document.getElementById('f'); let n = 0; e.addEventListener('load', () => n++); addEventListener('load', () => { let r; try { r = frames[0].hello(); } catch (x) { r = x.name; } parent.postMessage({ fnp: location.search.slice(1), r: [r, n] }, '*'); });`);
  writeFileSync(join(folder, 'fns.html'), '<!doctype html><html><body><script src="fns.js"></script></body></html>');
  writeFileSync(
    join(folder, 'fns.js'),
    `const h = document.createElement('div'); document.body.append(h); const root = h.attachShadow({ mode: location.search.slice(1).replace('shadow-', '') }); const f = document.createElement('iframe'); let n = 0; f.addEventListener('load', () => n++); f.src = 'fn.html'; root.append(f); addEventListener('load', () => { let r; try { r = f.contentWindow.hello(); } catch (x) { r = x.name; } parent.postMessage({ fnp: location.search.slice(1), r: [r, n] }, '*'); });`,
  );
  // …whose load, held for its frame, isn't held on once main takes the frame nowhere: stop() as the frame is on its blank
  // page; and its frame sent to about:blank by its src.
  writeFileSync(join(folder, 'stp.html'), '<!doctype html><html><body><iframe id="f" src="fn.html"></iframe><script src="stp.js"></script></body></html>');
  writeFileSync(
    join(folder, 'stp.js'),
    `const f = document.getElementById('f'); const there = () => { try { return f.contentWindow.location.href.endsWith('/fn.html') && f.contentDocument.readyState === 'complete'; } catch { return false; } }; let at0 = null; const poll = () => { if (at0 !== null) return; let at; try { at = f.contentWindow.location.href; } catch {} if (String(at).startsWith('about:blank?chord-fresh-frame') && document.readyState === 'complete') { at0 = performance.now(); window.stop(); } else if (!String(at).endsWith('/fn.html')) setTimeout(poll, 0); }; poll(); addEventListener('load', () => parent.postMessage({ fnp: location.search.slice(1), r: { stopped: at0 !== null, ...(at0 === null ? { there: there() } : {}), within: at0 === null || performance.now() - at0 < 5000 } }, '*'));`,
  );
  writeFileSync(join(folder, 'srcb.html'), '<!doctype html><html><body><iframe id="f" src="fn.html"></iframe><script src="srcb.js"></script></body></html>');
  writeFileSync(
    join(folder, 'srcb.js'),
    `const f = document.getElementById('f'); const there = () => { try { return f.contentWindow.location.href.endsWith('/fn.html') && f.contentDocument.readyState === 'complete'; } catch { return false; } }; let at0 = null; document.addEventListener('readystatechange', () => { if (document.readyState === 'complete') setTimeout(() => { at0 = performance.now(); f.src = 'about:blank'; }); }); addEventListener('load', () => parent.postMessage({ fnp: location.search.slice(1), r: { changed: at0 !== null, ...(at0 === null ? { there: there() } : {}), within: at0 === null || performance.now() - at0 < 5000 } }, '*'));`,
  );
  // …and one whose frame's load puts another frame of its own in it: its load waits for that one too.
  writeFileSync(join(folder, 'adl.html'), '<!doctype html><html><body><iframe id="f" src="fn.html"></iframe><script src="adl.js"></script></body></html>');
  writeFileSync(
    join(folder, 'adl.js'),
    `document.getElementById('f').addEventListener('load', () => { const g = document.createElement('iframe'); g.id = 'g'; g.src = 'fn.html?2'; document.body.append(g); }, { once: true }); addEventListener('load', () => { let r; try { r = document.getElementById('g').contentWindow.hello(); } catch (x) { r = x.name; } parent.postMessage({ fnp: location.search.slice(1), r }, '*'); });`,
  );
  // …and one whose frame of its own is a download: its load isn't held for it.
  writeFileSync(join(folder, 'dlp.html'), '<!doctype html><html><body><script src="dlp.js"></script></body></html>');
  writeFileSync(
    join(folder, 'dlp.js'),
    `const f = document.createElement('iframe'); f.src = URL.createObjectURL(new Blob(['x'], { type: 'application/octet-stream' })); document.body.append(f); const t0 = performance.now(); addEventListener('load', () => parent.postMessage({ fnp: location.search.slice(1), r: { within: performance.now() - t0 < 5000 } }, '*'));`,
  );
  // A page with a frame of its own page in its markup that, as it loads, after `?d` ms (or at DOMContentLoaded), does `?m`:
  // sends that frame elsewhere (`second`), elsewhere and straight back (`back`), to a download (`download`), reloads it
  // (`reload`) or stops loading (`stop`); and says how long its load took. The frame's page says whether it has the window its parent touched, and its
  // APIs.
  writeFileSync(join(folder, 'rsp.html'), '<!doctype html><html><body><iframe id="f" src="rsf.html?first"></iframe><script src="rsp.js"></script></body></html>');
  writeFileSync(
    join(folder, 'rsp.js'),
    `frames[0].mark = 'first'; const q = new URLSearchParams(location.search); const d = q.get('d'); const f = document.getElementById('f'); const t0 = performance.now(); addEventListener('load', () => void (window.loadedIn = performance.now() - t0)); const go = { second: () => (f.src = 'rsf.html?second'), back: () => ((f.src = 'rsf.html?second'), setTimeout(() => (f.src = 'rsf.html?first'))), reload: () => frames[0].location.reload(), stop: () => stop(), download: () => (f.src = URL.createObjectURL(new Blob(['x'], { type: 'application/octet-stream' }))) }[q.get('m')]; if (d === 'dcl') addEventListener('DOMContentLoaded', go); else setTimeout(go, Number(d));`,
  );
  writeFileSync(join(folder, 'rsf.html'), '<!doctype html><html><head><script src="rsf.js"></script></head><body>rsf</body></html>');
  writeFileSync(join(folder, 'rsf.js'), `window.state = (window.mark === 'first' ? 'its parent’s first window' : 'a window of its own') + ', ' + typeof chrome.runtime?.id;`);
  // A page a site can show, with a frame of its own page in it; and another web-accessible page (#947).
  writeFileSync(join(folder, 'warhost.html'), '<!doctype html><html><body><iframe src="plain.html"></iframe></body></html>');
  writeFileSync(join(folder, 'warhost-named.html'), '<!doctype html><html><body><script src="warhost-named.js"></script></body></html>');
  writeFileSync(
    join(folder, 'warhost-named.js'),
    `const f = document.createElement('iframe'); const q = new URLSearchParams(location.search); const n = q.get('name'); if (n) f.name = n; if (!q.has('blank')) f.src = 'plain.html'; document.body.append(f);`,
  );
  writeFileSync(join(folder, 'war.html'), '<!doctype html><title>war</title><p>war</p>');
  // A page of its own that keeps what's posted to it.
  writeFileSync(join(folder, 'echo.html'), '<!doctype html><html><head><script src="echo.js"></script></head><body>echo</body></html>');
  writeFileSync(
    join(folder, 'echo.js'),
    `if (location.search.startsWith('?never-')) void chrome.storage.local.set({ ['ran-' + location.search.slice(1)]: location.href }); addEventListener('message', (e) => void chrome.storage.local.set({ ['echo-' + e.data]: location.pathname }));`,
  );
  writeFileSync(join(folder, 'nest.html'), '<!doctype html><html><head><script src="nest.js"></script></head><body>nest</body></html>');
  writeFileSync(join(folder, 'nest.js'), `const f = document.createElement('iframe'); f.src = 'frame.html' + location.search; document.documentElement.append(f); void f.contentWindow.length;`);
  // …and one it puts in a page of yours, as a password manager does.
  appendFileSync(join(folder, 'content.js'), `\nif (location.pathname === '/notes') addEventListener('chord-test-frame', (e) => { const f = document.createElement('iframe'); f.src = chrome.runtime.getURL('frame.html') + '?as=page&tab=' + e.detail; document.documentElement.append(f); });\n`);
  appendFileSync(
    join(folder, 'background.js'),
    `\nchrome.runtime.onMessage.addListener((m, _s, reply) => { if (typeof m?.script !== 'number') return; if (m.touch) { try { void chrome.userScripts; void chrome.debugger; } catch {} } chrome.scripting.executeScript({ target: { tabId: m.script }, func: () => location.pathname }).then(([r]) => reply({ ran: r?.result ?? null }), (e) => reply({ refused: String(e?.message ?? e) })); return true; });\n`,
  );
  const app = await launch(profile, { CHORD_AGENTS: '1', CHORD_HOME_URL: `${site.origin}/notes`, CHORD_LOAD_EXTENSION: folder });
  try {
    const shell = await pageWhere(app, isShell);
    await pageWhere(app, (url) => url === `${site.origin}/notes`);
    await expect.poll(async () => (await agents(app)).serving).toBeTruthy();
    const mcp = relay(profile);
    await mcp.request('initialize', CODEX);
    const opening = mcp.call('open_tab', { url: `${site.origin}/act` });
    await answer(app, 'Codex', 'Allow once');
    expect((await opening).text, 'open_tab opened its tab').toMatch(/^\{/);
    const idOf = (url: string) => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((c) => c.getURL() === u)!.id, url);
    const [yours, theirs] = [await idOf(`${site.origin}/notes`), await idOf(`${site.origin}/act`)];
    const button = shell.locator('[data-placement="sidebar"]').getByRole('button', { name: /^Chord Test/ });
    await expect(button).toBeVisible({ timeout: 20_000 });
    await button.click();
    const popup = await pageWhere(app, (url) => url.startsWith('chrome-extension://') && url.endsWith('/popup.html'));
    /** Each way an extension's page could ask, with what came of it. */
    const tries = await popup.evaluate(
      async ([yours, theirs]) => {
        type Scripting = { executeScript(o: object): Promise<{ result?: unknown }[]>; insertCSS(o: object): Promise<void> };
        const g = globalThis as unknown as { chrome: { scripting: Scripting; runtime: { sendMessage(m: object): Promise<unknown> }; tabs: Record<string, (...a: unknown[]) => Promise<unknown>> } };
        const said = (p: Promise<unknown>) => p.then((r) => ({ ran: Array.isArray(r) ? ((r[0] as { result?: unknown } | undefined)?.result ?? null) : (r ?? 'done') }), (e: unknown) => ({ refused: String((e as Error)?.message ?? e) }));
        const run = (s: Scripting | undefined, tabId: unknown) => (s ? said(s.executeScript({ target: { tabId }, func: () => location.pathname })) : Promise.resolve({ none: true }));
        const frame = async (how: (f: HTMLIFrameElement) => void) => {
          const f = document.createElement('iframe');
          how(f);
          document.body.append(f);
          await new Promise((r) => setTimeout(r, 300));
          return (f.contentWindow as unknown as typeof g | null)?.chrome?.scripting;
        };
        const out: Record<string, unknown> = {};
        out.yours = await run(g.chrome.scripting, yours);
        out.none = await run(g.chrome.scripting, 2 ** 30);
        out.popup = await run(g.chrome.scripting, theirs);
        out.insertCSS = await said(g.chrome.scripting.insertCSS({ target: { tabId: theirs }, css: 'body{}' }));
        out.worker = await g.chrome.runtime.sendMessage({ script: theirs });
        // After its script reads other APIs, which Electron makes as they're read.
        out.workerTouched = await g.chrome.runtime.sendMessage({ script: theirs, touch: true });
        // A target that says one tab as it's checked, and another after.
        let reads = 0;
        out.switching = await said(g.chrome.scripting.executeScript({ target: { get tabId() { return reads++ === 0 ? yours : theirs; } }, func: () => location.pathname }));
        // What the extension's own script can change before it calls.
        type Apply = (f: (...a: unknown[]) => unknown, t: unknown, a: unknown[]) => unknown;
        const reflect = Reflect.apply as Apply;
        const call = Function.prototype.call;
        let taken: unknown = null;
        (Reflect as { apply: Apply }).apply = (f, t, a) => ((taken = f), reflect(f, t, a));
        Function.prototype.call = function (this: (...a: unknown[]) => unknown, self: unknown, ...a: unknown[]) {
          // oxlint-disable-next-line typescript/no-this-alias -- the function it was called on is what an extension would take
          taken = this;
          return reflect(this, self, a);
        } as typeof call;
        out.patched = await run(g.chrome.scripting, theirs);
        (Reflect as { apply: Apply }).apply = reflect;
        Function.prototype.call = call;
        out.tookTheFunction = taken === null ? 'nothing' : await run({ executeScript: taken as Scripting['executeScript'] } as Scripting, theirs);
        out.blank = await run(await frame((f) => (f.src = 'about:blank')), theirs);
        out.srcdoc = await run(await frame((f) => (f.srcdoc = '<p>x</p>')), theirs);
        // It stays as made (#921 r1): it can't be deleted, nor another put in its place.
        try {
          delete (g.chrome as Partial<typeof g.chrome>).scripting;
        } catch {
          // Strict mode says so.
        }
        try {
          Object.defineProperty(g.chrome, 'scripting', { value: { executeScript: () => Promise.resolve([{ result: 'replaced' }]) }, configurable: true, enumerable: true });
        } catch {
          // Nor this.
        }
        out.deleted = await run(g.chrome.scripting, theirs);
        out.dedicatedWorker = await new Promise((done) => {
          const w = new Worker(URL.createObjectURL(new Blob([`postMessage(typeof chrome === 'undefined' ? 'no chrome' : typeof chrome.scripting)`], { type: 'text/javascript' })));
          w.onmessage = (e) => done({ has: e.data });
          w.onerror = () => done({ error: true });
        });
        // chrome.tabs by its ID: as for one that doesn't exist.
        const tabs = async (tabId: number) => ({
          get: await said(g.chrome.tabs.get!(tabId)),
          update: await said(g.chrome.tabs.update!(tabId, { url: 'about:blank' })),
          reload: await said(g.chrome.tabs.reload!(tabId)),
          insertCSS: await said(g.chrome.tabs.insertCSS!(tabId, { code: 'body{}' })),
          remove: await said(g.chrome.tabs.remove!(tabId)),
        });
        out.tabs = await tabs(theirs);
        out.tabsNone = await tabs(2 ** 30);
        return out;
      },
      [yours, theirs] as const,
    );
    // Its frames (#922): one of its own page in its popup, and one it put in your page.
    await popup.evaluate((tab) => {
      const f = document.createElement('iframe');
      f.src = `frame.html?as=popup&tab=${tab}`;
      document.body.append(f);
    }, theirs);
    const notes = await pageWhere(app, (url) => url === `${site.origin}/notes`);
    await notes.evaluate((tab) => dispatchEvent(new CustomEvent('chord-test-frame', { detail: tab })), theirs);
    // Frames of its own documents whose window its page read before they loaded, however it reached them: each still its
    // own, its first script and its page's calls through it as for a tab that doesn't exist (#941).
    const early = await popup.evaluate(async ([tab, siteOrigin]) => {
      type Calls = { scripting?: { executeScript(o: object): Promise<unknown> }; tabs?: { getZoom(id: number): Promise<unknown> } };
      const said = (p: Promise<unknown> | undefined) => (p ? p.then((r) => ({ ran: Array.isArray(r) ? ((r[0] as { result?: unknown } | undefined)?.result ?? null) : r }), (e: unknown) => ({ refused: String((e as Error)?.message ?? e) })) : Promise.resolve({ none: true }));
      const frameOf = async (src: string, touch: (f: HTMLIFrameElement) => void, first?: string) => {
        const f = document.createElement('iframe');
        if (first) {
          f.src = first;
          const loaded = new Promise((r) => (f.onload = r));
          document.body.append(f);
          await loaded;
          f.src = src;
        } else {
          f.src = src;
          document.body.append(f);
        }
        touch(f);
        const to = new URL(src, location.href).href;
        for (let i = 0; i < 50 && !(f.contentWindow?.location.href === to && f.contentWindow.document.readyState === 'complete'); i++) await new Promise((r) => setTimeout(r, 100));
        return f.contentWindow as unknown as { chrome?: Calls; frames: Window[] };
      };
      const calls = async (w: { chrome?: Calls }) => ({ script: await said(w.chrome?.scripting?.executeScript({ target: { tabId: tab }, func: () => location.pathname })), zoom: await said(w.chrome?.tabs?.getZoom(tab)) });
      const touched = (f: HTMLIFrameElement) => void f.contentWindow!.length;
      const out: Record<string, unknown> = {};
      const noZoom = await said((globalThis as unknown as { chrome: Calls }).chrome.tabs?.getZoom(2 ** 30));
      out.window = await calls(await frameOf(`frame.html?as=early-window&tab=${tab}`, (f) => void f.contentWindow));
      out.length = await calls(await frameOf(`frame.html?as=early-length&tab=${tab}#end`, touched));
      out.frames = await calls(await frameOf(`frame.html?as=early-frames&tab=${tab}`, () => void (window.frames[window.frames.length - 1] as Window).length));
      out.again = await calls(await frameOf(`frame.html?as=early-again&tab=${tab}`, touched, 'plain.html'));
      out.background = await calls(await frameOf('_generated_background_page.html', touched));
      out.blob = await calls(await frameOf(URL.createObjectURL(new Blob(['<p>made</p>'], { type: 'text/html' })), touched));
      const nest = await frameOf(`nest.html?as=early-nested&tab=${tab}`, () => undefined);
      // Its own document, loaded: the blank page it shows on the way has a body too, and no APIs.
      const nestedThere = () => {
        const w = nest.frames[0];
        return Boolean(w?.location.href.includes('/frame.html?') && w.document.readyState === 'complete');
      };
      for (let i = 0; i < 50 && !nestedThere(); i++) await new Promise((r) => setTimeout(r, 100));
      out.nested = await calls(nest.frames[0] as unknown as { chrome?: Calls });
      // A frame sent to a site, that the extension's own rule redirects to its page.
      const dnr = (globalThis as unknown as { chrome: { declarativeNetRequest: { updateDynamicRules(o: object): Promise<void> } } }).chrome.declarativeNetRequest;
      await dnr.updateDynamicRules({ addRules: [{ id: 920, priority: 2, action: { type: 'redirect', redirect: { extensionPath: `/frame.html?as=early-redirect&tab=${tab}` } }, condition: { urlFilter: 'to-the-extension', resourceTypes: ['sub_frame'] } }] });
      const redirected = document.createElement('iframe');
      redirected.src = `${siteOrigin}/to-the-extension`;
      document.body.append(redirected);
      void redirected.contentWindow!.length;
      const redirectedTo = `${location.origin}/frame.html?as=early-redirect&tab=${tab}`;
      for (let i = 0; i < 50 && !(redirected.contentWindow?.location.href === redirectedTo && redirected.contentWindow.document.readyState === 'complete'); i++) await new Promise((r) => setTimeout(r, 100));
      out.redirect = await calls(redirected.contentWindow as unknown as { chrome?: Calls });
      await dnr.updateDynamicRules({ removeRuleIds: [920] });
      return { out, noZoom };
    }, [theirs, site.origin] as const);
    // As an extension uses a frame of its own page: one load, its own document's, whatever was done for the above.
    const usual = await popup.evaluate(async () => {
      const made = (src: string) => {
        const f = document.createElement('iframe');
        f.src = src;
        return f;
      };
      // Posted to as it loads.
      const posted = made('echo.html');
      let postedLoads = 0;
      posted.onload = () => {
        postedLoads++;
        posted.contentWindow!.postMessage('on-load', '*');
      };
      document.body.append(posted);
      // Read once it has loaded.
      const read = made('echo.html?read');
      let readLoads = 0;
      read.addEventListener('load', () => void readLoads++);
      const loaded = new Promise((r) => (read.onload = r));
      document.body.append(read);
      await loaded;
      const w = read.contentWindow as unknown as { location: Location; document: Document; chrome?: { runtime?: { id?: string } } };
      const seen = { path: w.location.pathname, body: w.document.body?.textContent, id: typeof w.chrome?.runtime?.id };
      // A blank one of the page's own: its load as ever.
      const blank = made('about:blank');
      let blankLoads = 0;
      blank.onload = () => void blankLoads++;
      document.body.append(blank);
      // Its document has heard the message: any load before it has come by then.
      const echoed = () => (globalThis as unknown as { chrome: { storage: { local: { get(k: string[]): Promise<Record<string, unknown>> } } } }).chrome.storage.local.get(['echo-on-load']);
      for (let i = 0; i < 50 && !(blankLoads && Object.keys(await echoed()).length); i++) await new Promise((r) => setTimeout(r, 100));
      return { postedLoads, readLoads, seen, blankLoads };
    });
    const echoed = await popup.evaluate(() => (globalThis as unknown as { chrome: { storage: { local: { get(k: string[]): Promise<Record<string, unknown>> } } } }).chrome.storage.local.get(['echo-on-load']));
    expect({ ...usual, echoed }, 'a frame of its own page, used as extensions do').toEqual({ postedLoads: 1, readLoads: 1, seen: { path: '/echo.html', body: 'echo', id: 'string' }, blankLoads: 1, echoed: { 'echo-on-load': '/echo.html' } });
    // However its page sends a frame on (#941): it ends where it was sent last, a load its page set off on the frame's own
    // document's, and a frame that can run nothing of its own isn't left reachable.
    // (What starts in its frames, as main hears it: two rows below need the extension's own navigation to have started.)
    await app.evaluate(({ webContents }) => {
      const starts: string[] = [];
      (globalThis as Record<string, unknown>).popupStarts = starts;
      webContents.getAllWebContents().find((c) => c.getURL().endsWith('/popup.html'))!.on('did-start-navigation', (d) => void starts.push(d.url));
    });
    const routes = await popup.evaluate(async (siteOrigin) => {
      const wait = async (done: () => boolean) => {
        for (let i = 0; i < 60; i++) {
          try {
            if (done()) return;
          } catch {
            // Not there yet.
          }
          await new Promise((r) => setTimeout(r, 100));
        }
      };
      const at = (f: HTMLIFrameElement) => {
        try {
          return f.contentWindow!.location.href.replace(location.origin, '');
        } catch {
          return 'another origin';
        }
      };
      /** Whether its document has the extension's APIs as its own pages do: Chord's `chrome`, and its ID. */
      const apis = (f: HTMLIFrameElement) => {
        const w = f.contentWindow as unknown as { chrome?: { runtime?: { id?: string } } };
        const d = Object.getOwnPropertyDescriptor(w, 'chrome');
        return `${d ? ('get' in d && d.get ? 'chord' : 'value') : 'none'}/${typeof w.chrome?.runtime?.id}`;
      };
      const settled = async (f: HTMLIFrameElement, want: string) => {
        await wait(() => at(f) === want && (want === 'another origin' || f.contentWindow!.document.readyState === 'complete'));
        return at(f);
      };
      /** A frame: what's done before it's put in the page, then after. */
      const add = (before: (f: HTMLIFrameElement) => void, after: (f: HTMLIFrameElement) => void = () => undefined) => {
        const f = document.createElement('iframe');
        before(f);
        document.body.append(f);
        after(f);
        return f;
      };
      const said: Record<string, unknown> = {};
      addEventListener('message', (e) => {
        const d = e.data as { sbx?: string; fnp?: string; r?: unknown } | null;
        if (d && typeof d.sbx === 'string') said[d.sbx] = d;
        if (d && typeof d.fnp === 'string') said[`fnp-${d.fnp}`] = d.r;
        const l = e.data as { ld?: string; out?: Record<string, unknown> } | null;
        if (l && typeof l.ld === 'string') said[`ld-${l.ld}`] = { ...l.out, completeAt: undefined, held: typeof l.out?.held };
      });
      const out: Record<string, unknown> = {};
      const thenLocation = add((f) => (f.src = 'plain.html?a'), (f) => (f.contentWindow!.location.href = 'echo.html?b'));
      out.thenLocation = [await settled(thenLocation, '/echo.html?b'), apis(thenLocation)];
      out.thenSite = await settled(add((f) => (f.src = 'plain.html?a'), (f) => (f.src = `${siteOrigin}/notes`)), 'another origin');
      const blankHash = add((f) => (f.src = 'about:blank#x'), (f) => (f.contentWindow!.location.href = 'echo.html?c'));
      out.blankHash = [await settled(blankHash, '/echo.html?c'), apis(blankHash)];
      const srcdoc = add((f) => (f.srcdoc = '<p>x</p>'), (f) => (f.contentWindow!.location.href = 'echo.html?d'));
      out.srcdoc = [await settled(srcdoc, '/echo.html?d'), apis(srcdoc)];
      const blankThenSrc = add((f) => (f.src = 'about:blank'), (f) => (f.src = 'echo.html?i'));
      out.blankThenSrc = [await settled(blankThenSrc, '/echo.html?i'), apis(blankThenSrc)];
      const openedFirst = add(() => undefined, (f) => (f.contentDocument!.open(), f.contentDocument!.close(), (f.src = 'echo.html?j')));
      out.openedFirst = [await settled(openedFirst, '/echo.html?j'), apis(openedFirst)];
      const sameOriginScripts = add((f) => ((f.sandbox.value = 'allow-scripts allow-same-origin'), (f.src = 'echo.html?k')));
      out.sameOriginScripts = [await settled(sameOriginScripts, '/echo.html?k'), apis(sameOriginScripts)];
      // A redirect to a page of its the extension doesn't make reachable: refused, as Chromium refuses it.
      out.toUnreachable = await settled(add((f) => (f.src = `${siteOrigin}/302?to=${encodeURIComponent(`${location.origin}/plain.html?302`)}`)), 'another origin');
      // Stopped as it's held: it goes on (its blank page is on its way already).
      const stopped = add((f) => (f.src = 'echo.html?stopped'), (f) => f.contentWindow!.stop());
      // Sent there from a blank frame's own document: as from the extension's.
      const blankParent = add(() => undefined);
      const inBlank = blankParent.contentDocument!.createElement('iframe');
      inBlank.src = `${location.origin}/echo.html?in-blank`;
      blankParent.contentDocument!.body.append(inBlank);
      out.namedTarget = await settled(
        add(
          (f) => ((f.name = 'named'), (f.src = `${siteOrigin}/notes`)),
          () => {
            const a = document.createElement('a');
            a.href = 'echo.html?e';
            a.target = 'named';
            document.body.append(a);
            a.click();
          },
        ),
        '/echo.html?e',
      );
      // The site's page answering a moment late, and at once: whichever comes first, the extension's navigation, which came later, is where it ends.
      out.replaceAsSiteLoads = await settled(add((f) => (f.src = `${siteOrigin}/slow?ms=1500`), (f) => f.contentWindow!.location.replace('echo.html?f')), '/echo.html?f');
      out.replaceAsSiteAnswers = await settled(add((f) => (f.src = `${siteOrigin}/notes`), (f) => f.contentWindow!.location.replace('echo.html?f2')), '/echo.html?f2');
      out.replaceOnFirstLoad = await settled(
        add((f) => {
          f.src = 'plain.html?g';
          f.addEventListener('load', () => f.contentWindow!.location.replace('echo.html?g'), { once: true });
        }),
        '/echo.html?g',
      );
      const blob = URL.createObjectURL(new Blob(['<p>made</p>'], { type: 'text/html' }));
      const revoked = add((f) => {
        f.src = blob;
        f.addEventListener('load', () => URL.revokeObjectURL(blob), { once: true });
      });
      out.revokedOnLoad = [await settled(revoked, blob.replace(location.origin, '')), revoked.contentWindow?.document.body?.textContent];
      const afterError = add((f) => (f.src = 'http://127.0.0.1:9/'));
      await new Promise((r) => afterError.addEventListener('load', r, { once: true }));
      afterError.src = 'echo.html?h';
      out.afterError = await settled(afterError, '/echo.html?h');
      // Back to a page whose frame (made by its script) had moved on: where Chromium puts it, its element's address.
      const outer = add((f) => (f.src = 'hist.html'));
      const inner = () => outer.contentWindow!.document.getElementById('inner') as HTMLIFrameElement;
      await wait(() => at(outer) === '/hist.html' && at(inner()) === '/plain.html');
      inner().contentWindow!.location.href = 'echo.html?moved';
      await wait(() => at(inner()) === '/echo.html?moved');
      outer.contentWindow!.location.href = 'plain.html?away';
      await wait(() => at(outer) === '/plain.html?away');
      history.back();
      await wait(() => at(outer) === '/hist.html' && at(inner()) === '/plain.html' && inner().contentWindow!.document.readyState === 'complete');
      out.back = at(inner());
      // Sandboxed by its attribute: what it can run says it has no extension APIs; one that can run nothing loads; one of
      // the same origin that can run nothing stays blank. A sandbox page of its manifest says so to its parent too.
      add((f) => ((f.sandbox.value = 'allow-scripts'), (f.src = 'sbx.html?attr-before')));
      add((f) => (f.sandbox.value = 'allow-scripts'), (f) => (f.src = 'sbx.html?attr-after'));
      add((f) => (f.src = 'sbx-m.html?manifest'));
      // A page with a frame in its markup that calls into it on its own load; and one in a tab (below).
      add((f) => (f.src = 'fnp.html?framed'));
      add((f) => (f.src = 'ld.html?framed'));
      add((f) => (f.src = 'fno.html?object'));
      add((f) => (f.src = 'fnn.html?nested'));
      add((f) => (f.src = 'fne.html?embed'));
      add((f) => (f.src = 'fns.html?shadow-open'));
      add((f) => (f.src = 'fns.html?shadow-closed'));
      add((f) => (f.src = 'stp.html?stop'));
      add((f) => (f.src = 'srcb.html?src-blank'));
      add((f) => (f.src = 'adl.html?added-on-load'));
      add((f) => (f.src = 'dlp.html?download'));
      add((f) => ((f.sandbox.value = ''), (f.src = 'echo.html?sandboxed')));
      add((f) => ((f.sandbox.value = 'allow-same-origin'), (f.src = 'echo.html?same-origin-no-scripts')));
      await wait(() => ['attr-before', 'attr-after', 'manifest', 'fnp-framed', 'ld-framed', 'fnp-object', 'fnp-nested', 'fnp-embed', 'fnp-shadow-open', 'fnp-shadow-closed', 'fnp-stop', 'fnp-src-blank', 'fnp-added-on-load', 'fnp-download'].every((k) => k in said));
      // These two act once their page is complete while its frame is still on its way. A page whose frame had loaded its own
      // document by then (measured on macOS CI, #980) has nothing to act on, and says so (`there`): another one, then. One that
      // didn't act and whose frame wasn't there (its load came too soon) isn't tried again, and fails.
      for (const [key, url, acted] of [
        ['fnp-stop', 'stp.html?stop', 'stopped'],
        ['fnp-src-blank', 'srcb.html?src-blank', 'changed'],
      ] as const) {
        const missed = () => {
          const r = said[key] as Record<string, unknown> | undefined;
          return r?.[acted] === false && r.there === true;
        };
        for (let i = 0; i < 10 && missed(); i++) {
          delete said[key];
          const tried = ((globalThis as unknown as { tried980?: Record<string, number> }).tried980 ??= {});
          tried[key] = (tried[key] ?? 0) + 1;
          add((f) => (f.src = url));
          await wait(() => key in said);
        }
      }
      out.said = said;
      out.stopped = await settled(stopped, '/echo.html?stopped');
      out.inBlank = [await settled(inBlank, '/echo.html?in-blank'), apis(inBlank)];
      return out;
    }, site.origin);
    const tried980: Record<string, number> = { ...(await popup.evaluate(() => (globalThis as unknown as { tried980?: Record<string, number> }).tried980 ?? {})) };
    // A navigation asked for as the site's page is coming, at once, sometimes never starts: Chromium drops it, and main hears of
    // none (measured on macOS CI, #980), so there's nothing of Chord's in it. Only then, another frame; one that started must arrive.
    for (const [row, to] of [
      ['namedTarget', 'echo.html?e'],
      ['replaceAsSiteAnswers', 'echo.html?f2'],
    ] as const) {
      const started = () => app.evaluate((_, t) => ((globalThis as Record<string, unknown>).popupStarts as string[]).some((u) => u.endsWith(`/${t}`)), to);
      for (let i = 0; i < 5 && routes[row] === 'another origin' && !(await started()); i++) {
        tried980[row] = (tried980[row] ?? 0) + 1;
        routes[row] = await popup.evaluate(
          async ([notes, row, to, name]) => {
            const f = document.createElement('iframe');
            f.name = name;
            f.src = notes;
            document.body.append(f);
            if (row === 'namedTarget') {
              const a = document.createElement('a');
              a.href = to;
              a.target = name;
              document.body.append(a);
              a.click();
            } else f.contentWindow!.location.replace(to);
            // There, and loaded, as `settled` above waits for; one there that never loads says so, and fails.
            const at = () => {
              try {
                return f.contentWindow!.location.href.replace(location.origin, '');
              } catch {
                return 'another origin';
              }
            };
            const loaded = () => at() === `/${to}` && f.contentDocument?.readyState === 'complete';
            for (let n = 0; n < 60 && !loaded(); n++) await new Promise((r) => setTimeout(r, 100));
            return at() === `/${to}` && !loaded() ? `${at()}, still loading` : at();
          },
          [`${site.origin}/notes`, row, to, `${row}-${i}`] as const,
        );
      }
    }
    console.log(`[#980 retries] ${JSON.stringify(tried980)}`);
    const popupFrames = await app.evaluate(({ webContents }) => webContents.getAllWebContents().find((c) => c.getURL().endsWith('/popup.html'))!.mainFrame.framesInSubtree.map((f) => f.url.replace(/^chrome-extension:\/\/[a-p]+/, '')));
    const none = { scripting: 'undefined', tabs: 'undefined', userScripts: 'undefined', runtime: 'undefined' };
    const own = 'chord/string';
    // How a page with a frame of its own in its markup hears its load: as without Chord, but for what it can call as it
    // becomes complete (its frame is still on its way then), and the load it hears is dispatched again, not the browser's.
    const loadHeard = { dcl: 'TypeError', complete: 'TypeError', prop: 'hi', listener: 'hi', trusted: false, held: 'number', late: 1 };
    expect(routes, 'a frame sent on, however').toEqual({
      thenLocation: ['/echo.html?b', own],
      thenSite: 'another origin',
      blankHash: ['/echo.html?c', own],
      srcdoc: ['/echo.html?d', own],
      blankThenSrc: ['/echo.html?i', own],
      openedFirst: ['/echo.html?j', own],
      sameOriginScripts: ['/echo.html?k', own],
      toUnreachable: 'another origin',
      namedTarget: '/echo.html?e',
      replaceAsSiteLoads: '/echo.html?f',
      replaceAsSiteAnswers: '/echo.html?f2',
      replaceOnFirstLoad: '/echo.html?g',
      revokedOnLoad: [expect.stringMatching(/^blob:/), 'made'],
      afterError: '/echo.html?h',
      back: '/plain.html',
      stopped: '/echo.html?stopped',
      inBlank: ['/echo.html?in-blank', own],
      said: { 'attr-before': { sbx: 'attr-before', ...none }, 'attr-after': { sbx: 'attr-after', ...none }, manifest: { sbx: 'manifest', ...none }, 'fnp-framed': 'hi', 'fnp-object': 'hi', 'fnp-nested': 'hi', 'fnp-embed': ['hi', 1], 'fnp-shadow-open': ['hi', 1], // A frame in a closed shadow root isn't seen from the preload: its load isn't waited for (a stated limit).
        'fnp-shadow-closed': expect.any(Array), 'fnp-stop': { stopped: true, within: true }, 'fnp-src-blank': { changed: true, within: true }, 'fnp-added-on-load': 'hi', 'fnp-download': { within: true }, 'ld-framed': loadHeard },
    });
    expect(popupFrames, 'a sandboxed frame that can run nothing loads').toContain('/echo.html?sandboxed');
    expect(popupFrames, 'one of the same origin that can run nothing isn’t reachable').not.toContain('/echo.html?same-origin-no-scripts');
    const earlyKeys = ['window', 'length', 'frames', 'again', 'nested', 'redirect'].map((k) => `frame-early-${k}`);
    const framed = () => popup.evaluate(() => (globalThis as unknown as { chrome: { storage: { local: { get(k: string[]): Promise<Record<string, unknown>> } } } }).chrome.storage.local.get(['frame-popup', 'frame-page']));
    await expect.poll(async () => Object.keys(await framed()).length, { message: 'both frames answered' }).toBe(2);
    Object.assign(tries, await framed());
    const earlyFirst = () => popup.evaluate((keys) => (globalThis as unknown as { chrome: { storage: { local: { get(k: string[]): Promise<Record<string, unknown>> } } } }).chrome.storage.local.get(keys), earlyKeys);
    await expect.poll(async () => Object.keys(await earlyFirst()).length, { message: 'each early-read frame’s own script answered' }).toBe(earlyKeys.length);
    Object.assign(tries, await earlyFirst(), { early: early.out });
    // Its frame in pages Chromium makes for a tab (#922, #923 r1): Peek's, from a pinned tab's link to another site, and a
    // tab the page opened. The popup closes once a tab opens, so a page of the extension's own, out of sight, reads.
    const readerUrl = new URL('popup.html?reader', popup.url()).href;
    await app.evaluate(async ({ BrowserWindow, webContents }, [from, u]) => {
      const session = webContents.getAllWebContents().find((c) => c.getURL().startsWith(from))!.session;
      await new BrowserWindow({ show: false, webPreferences: { session, sandbox: true, contextIsolation: true } }).loadURL(u);
    }, [site.origin, readerUrl] as const);
    const reader = await pageWhere(app, (u) => u === readerUrl);
    type Local = { chrome: { storage: { local: { get(k: string[]): Promise<Record<string, unknown>>; remove(k: string): Promise<void> } } } };
    const frameIn = async (page: Page) => {
      await reader.evaluate(() => (globalThis as unknown as Local).chrome.storage.local.remove('frame-page'));
      await page.evaluate((tab) => dispatchEvent(new CustomEvent('chord-test-frame', { detail: tab })), theirs);
      const got = () => reader.evaluate(() => (globalThis as unknown as Local).chrome.storage.local.get(['frame-page']));
      await expect.poll(async () => Object.keys(await got()).length, { message: 'the frame answered' }).toBe(1);
      return (await got())['frame-page'];
    };
    const other = site.origin.replace('127.0.0.1', 'localhost');
    await runAction(shell, 'tab.pin');
    await expect(shell.getByRole('tree', { name: 'Pinned', exact: true })).toContainText('Release notes');
    await notes.evaluate((to) => document.body.insertAdjacentHTML('beforeend', `<a id="peek" href="${to}/notes">Elsewhere</a>`), other);
    await app.evaluate(async ({ webContents }, u) => {
      const c = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === u)!;
      const at = (await c.executeJavaScript('(() => { const r = document.getElementById("peek").getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()')) as { x: number; y: number };
      c.sendInputEvent({ type: 'mouseDown', x: at.x, y: at.y, button: 'left', clickCount: 1 });
      c.sendInputEvent({ type: 'mouseUp', x: at.x, y: at.y, button: 'left', clickCount: 1 });
    }, `${site.origin}/notes`);
    tries['frame-peek'] = await frameIn(await pageWhere(app, (url) => url === `${other}/notes`));
    // Peek's DevTools load in Chord's DevTools session, as a tab's do: never the page's, where its extensions are (#923).
    await runAction(shell, 'app.devtools');
    const peekTools = (u: string) =>
      app.evaluate(({ webContents }, at) => {
        const c = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === at);
        const tools = c?.devToolsWebContents;
        return tools && !tools.isDestroyed() ? { pages: tools.session === c!.session, extensions: tools.session.extensions.getAllExtensions().length } : null;
      }, u);
    await expect.poll(() => peekTools(`${other}/notes`), { message: 'Peek’s DevTools' }).toEqual({ pages: false, extensions: 0 });
    await runAction(shell, 'app.devtools');
    await expect.poll(() => peekTools(`${other}/notes`), { message: 'closed again' }).toBeNull();
    await notes.evaluate(() => void window.open(`${location.origin}/notes?linked`));
    tries['frame-linked'] = await frameIn(await pageWhere(app, (url) => url === `${site.origin}/notes?linked`));
    // A window its own page opened, blank, with a frame of its page put in it (#923 r1): as missing too.
    const inTab = new URL('popup.html?in-tab', popup.url()).href;
    await reader.evaluate((u) => (globalThis as unknown as { chrome: { tabs: { create(o: object): Promise<unknown> } } }).chrome.tabs.create({ url: u }), inTab);
    const extensionTab = await pageWhere(app, (u) => u === inTab);
    await reader.evaluate(() => (globalThis as unknown as Local).chrome.storage.local.remove('frame-window'));
    await extensionTab.evaluate((tab) => {
      const b = document.createElement('button');
      b.id = 'open-window';
      b.textContent = 'Open';
      b.onclick = () => {
        const w = window.open('', '', 'width=400')!;
        const f = w.document.createElement('iframe');
        f.src = `${location.origin}/frame.html?as=window&tab=${tab}`;
        w.document.body.append(f);
      };
      document.body.append(b);
    }, theirs);
    await extensionTab.locator('#open-window').click();
    const inWindow = () => reader.evaluate(() => (globalThis as unknown as Local).chrome.storage.local.get(['frame-window']));
    await expect.poll(async () => Object.keys(await inWindow()).length, { message: 'the window’s frame answered' }).toBe(1);
    tries['frame-window'] = (await inWindow())['frame-window'];
    console.log(`[#920] ${JSON.stringify(tries, null, 1)}`);
    // Your own tab: the call works, so each no below is this one's.
    expect(tries['yours']).toEqual({ ran: '/notes' });
    const noTab = (tries['none'] as { refused: string }).refused;
    expect(noTab, 'a tab that doesn’t exist').toBeTruthy();
    const asMissing = { refused: noTab.replace(String(2 ** 30), String(theirs)) };
    for (const way of ['popup', 'insertCSS', 'worker', 'workerTouched', 'patched', 'deleted', 'frame-popup', 'frame-page', 'frame-peek', 'frame-linked', 'frame-window', ...earlyKeys]) expect(tries[way], way).toEqual(asMissing);
    const noZoom = early.noZoom;
    expect(noZoom, 'chrome.tabs.getZoom of a tab that doesn’t exist').toHaveProperty('refused');
    for (const [way, got] of Object.entries(early.out)) expect(got, `a frame read before it loaded: ${way}`).toEqual({ script: asMissing, zoom: noZoom });
    expect(tries['switching'], 'a target that changes as it’s read').not.toHaveProperty('ran', '/act');
    expect(tries['tookTheFunction'], 'what its script took on the way').not.toHaveProperty('ran', '/act');
    for (const way of ['blank', 'srcdoc']) expect(tries[way], way).not.toHaveProperty('ran', '/act');
    expect(tries['dedicatedWorker']).not.toEqual({ has: 'object' });
    expect(tries['tabs'], 'chrome.tabs by its ID').toEqual(tries['tabsNone']);
    // The page itself was never reached: still there, where it was.
    expect(await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((c) => c.getURL() === u)?.id ?? null, `${site.origin}/act`)).toBe(theirs);
    // A sandbox page of its manifest in a tab of its own, as its page opens one: no extension APIs there either.
    // The popup has closed by now: its page in a tab (above) opens it.
    expect(await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((c) => c.getURL() === u)!.executeJavaScript("chrome.tabs.create({ url: 'sbx-m.html?top' }).then(() => 'opened', (e) => e.message)"), inTab)).toBe('opened');
    await expect.poll(() => app.evaluate(({ webContents }) => webContents.getAllWebContents().some((c) => c.getURL().endsWith('/sbx-m.html?top') && !c.isLoading()))).toBe(true);
    const topSays = await app.evaluate(({ webContents }) => webContents.getAllWebContents().find((c) => c.getURL().endsWith('/sbx-m.html?top'))!.executeJavaScript('({ scripting: typeof globalThis.chrome?.scripting, tabs: typeof globalThis.chrome?.tabs, userScripts: typeof globalThis.chrome?.userScripts, runtime: typeof globalThis.chrome?.runtime })'));
    expect(topSays, 'a sandbox page at the top of a tab').toEqual({ scripting: 'undefined', tabs: 'undefined', userScripts: 'undefined', runtime: 'undefined' });
    // A frame sandboxed by its attribute (#946): windows and tabs it opens (by window.open, sized or not, a link with a
    // target, or a form) keep its sandbox flags (opaque origin, no extension APIs); with allow-popups-to-escape-sandbox,
    // each gets its own origin and its own APIs.
    expect(await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((c) => c.getURL() === u)!.executeJavaScript("chrome.tabs.create({ url: 'sbx-host.html' }).then(() => 'opened', (e) => e.message)"), inTab)).toBe('opened');
    const sbxHost = await pageWhere(app, (u) => u.endsWith('/sbx-host.html'));
    const sbxHostUrl = sbxHost.url();
    const sbxHostId = await idOf(sbxHostUrl);
    const extOrigin = /^chrome-extension:\/\/[a-p]{32}/.exec(sbxHostUrl)![0];
    const focusSbxHost = async () => {
      await app.evaluate(
        async ({ BaseWindow, webContents }, [from, tabId, u]) => {
          await webContents.getAllWebContents().find((c) => c.getURL() === from)!.executeJavaScript(`chrome.tabs.update(${tabId}, { active: true })`);
          BaseWindow.getAllWindows()[0]?.focus();
          webContents.getAllWebContents().find((c) => c.getURL() === u)?.focus();
        },
        [inTab, sbxHostId, sbxHostUrl] as const,
      );
    };
    const closeSbxWin = async (k: string) => {
      await app.evaluate(({ webContents }, key) => {
        for (const c of webContents.getAllWebContents()) if (!c.isDestroyed() && c.getURL().endsWith(`/sbx-win.html?k=${key}`)) c.close();
      }, k);
      await expect
        .poll(() => app.evaluate(({ webContents }, key) => webContents.getAllWebContents().some((c) => !c.isDestroyed() && c.getURL().endsWith(`/sbx-win.html?k=${key}`)), k))
        .toBe(false);
    };
    for (const [frameId, buttonId, key] of [
      ['#kept', '#b-open', 'kept-open'],
      ['#kept', '#b-sized', 'kept-sized'],
      ['#kept', '#b-link', 'kept-link'],
      ['#kept-form', '#b-form', 'kept-form'],
      ['#escaped', '#b-open', 'escaped-open'],
      ['#escaped', '#b-sized', 'escaped-sized'],
      ['#escaped', '#b-link', 'escaped-link'],
      ['#escaped-form', '#b-form', 'escaped-form'],
    ] as const) {
      await focusSbxHost();
      await sbxHost.frameLocator(frameId).locator(buttonId).click();
      await expect
        .poll(
          () =>
            app.evaluate(async ({ webContents }, k) => {
              const c = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL().endsWith(`/sbx-win.html?k=${k}`) && !w.isLoading());
              if (!c) return null;
              return c ? ((await c.executeJavaScript('window.winSaid').catch(() => null)) as Record<string, unknown> | null) : null;
            }, key),
          { message: `sandboxed frame open (${key})` },
        )
        .toEqual(
          key.startsWith('kept-')
            ? { origin: 'null', scripting: 'undefined', tabs: 'undefined', userScripts: 'undefined', runtime: 'undefined' }
            : { origin: extOrigin, scripting: 'object', tabs: 'object', userScripts: 'undefined', runtime: 'object' },
        );
      await closeSbxWin(key);
    }
    // Unsandboxed top on a page that also has opaque frames (#946 r2, Opus S5, Neon B4.2): opens become fresh tabs with no opener.
    for (const [buttonId, key] of [
      ['#top-open', 'top-open'],
      ['#top-sized', 'top-sized'],
      ['#top-noopener', 'top-noopener'],
    ] as const) {
      await focusSbxHost();
      await sbxHost.locator(buttonId).click();
      await expect
        .poll(
          () =>
            app.evaluate(
              async ({ webContents }, [k, from]) => {
                const all = webContents.getAllWebContents().filter((w) => !w.isDestroyed() && w.getURL().endsWith(`/sbx-win.html?k=${k}`) && !w.isLoading());
                if (all.length !== 1) return null;
                const c = all[0]!;
                const said = (await c.executeJavaScript('window.winSaid').catch(() => null)) as Record<string, unknown> | null;
                if (!said) return null;
                const isTab = (await webContents
                  .getAllWebContents()
                  .find((w) => w.getURL() === from)!
                  .executeJavaScript(`chrome.tabs.get(${c.id}).then((t) => t?.id === ${c.id}, () => false)`)) as boolean;
                return { ...said, noOpener: c.opener === null, isTab };
              },
              [key, inTab] as const,
            ),
          { message: `unsandboxed top open (${key})` },
        )
        .toEqual({ origin: extOrigin, scripting: 'object', tabs: 'object', userScripts: 'undefined', runtime: 'object', noOpener: true, isTab: true });
      await closeSbxWin(key);
    }
    await app.evaluate(({ webContents }) => {
      for (const c of webContents.getAllWebContents()) if (!c.isDestroyed() && c.getURL().endsWith('/sbx-host.html')) c.close();
    });
    // Toolbar popup with a sandboxed frame (#946 r2, Opus S3, Neon B3): sandboxed open keeps opaque origin in a tab; popup link opens a tab.
    for (const mode of ['popup-open', 'popup-link'] as const) {
      await button.click();
      const tbPopup = await pageWhere(app, (url) => url.startsWith('chrome-extension://') && url.endsWith('/popup.html'));
      await tbPopup.evaluate(() => {
        const f = document.createElement('iframe');
        f.id = 'popup-sbx';
        f.setAttribute('sandbox', 'allow-scripts allow-popups');
        f.src = 'sbx-opener.html?tag=popup';
        const a = document.createElement('a');
        a.id = 'popup-link';
        a.href = 'sbx-win.html?k=popup-link';
        a.target = '_blank';
        a.textContent = 'link';
        document.body.append(f, a);
      });
      const ignorePopupClose = (e: Error) => {
        if (!/closed/i.test(e.message)) throw e;
      };
      if (mode === 'popup-open') {
        await tbPopup.frameLocator('#popup-sbx').locator('#b-open').click().catch(ignorePopupClose);
      } else {
        await tbPopup.locator('#popup-link').click().catch(ignorePopupClose);
      }
      await expect
        .poll(
          () =>
            app.evaluate(
              async ({ webContents }, [k, from]) => {
                const c = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL().endsWith(`/sbx-win.html?k=${k}`) && !w.isLoading());
                if (!c) return null;
                const said = (await c.executeJavaScript('window.winSaid').catch(() => null)) as Record<string, unknown> | null;
                if (!said) return null;
                const isTab = (await webContents
                  .getAllWebContents()
                  .find((w) => w.getURL() === from)!
                  .executeJavaScript(`chrome.tabs.get(${c.id}).then((t) => t?.id === ${c.id}, () => false)`)) as boolean;
                return { ...said, isTab };
              },
              [mode, inTab] as const,
            ),
          { message: `toolbar popup open (${mode})` },
        )
        .toEqual(
          mode === 'popup-open'
            ? { origin: 'null', scripting: 'undefined', tabs: 'undefined', userScripts: 'undefined', runtime: 'undefined', isTab: true }
            : { origin: extOrigin, scripting: 'object', tabs: 'object', userScripts: 'undefined', runtime: 'object', isTab: true },
        );
      await closeSbxWin(mode);
      await expect.poll(() => tbPopup.isClosed()).toBe(true);
      await new Promise((r) => setTimeout(r, 450));
    }
    // A page with a frame of its own in its markup, in a tab: its load as in a frame; and the extension's webNavigation
    // hears its frame start once, and commit once, there (not its blank page).
    await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((c) => c.getURL() === u)!.executeJavaScript("window.navs = []; chrome.webNavigation.onBeforeNavigate.addListener((d) => navs.push('start ' + d.url)); chrome.webNavigation.onCommitted.addListener((d) => navs.push('commit ' + d.url)); chrome.webNavigation.onErrorOccurred?.addListener((d) => navs.push('error ' + d.url))"), inTab);
    expect(await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((c) => c.getURL() === u)!.executeJavaScript("chrome.tabs.create({ url: 'ld.html?tab' }).then(() => 'opened', (e) => e.message)"), inTab)).toBe('opened');
    const ldTab = await pageWhere(app, (u) => u.endsWith('/ld.html?tab'));
    await expect.poll(() => ldTab.evaluate(() => Boolean((globalThis as unknown as { ld?: object }).ld))).toBe(true);
    const heard = await ldTab.evaluate(() => (globalThis as unknown as { ld: Record<string, unknown> }).ld);
    expect({ ...heard, completeAt: undefined, held: typeof heard.held }, 'a page in a tab with a frame of its own in its markup').toEqual(loadHeard);
    const navs = () => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((c) => c.getURL() === u)!.executeJavaScript('navs') as Promise<string[]>, inTab);
    await expect.poll(async () => (await navs()).some((n) => n.startsWith('commit ') && n.endsWith('/fn.html'))).toBe(true);
    expect((await navs()).filter((n) => /\/fn\.html$|chord-fresh-frame/.test(n)).map((n) => n.replace(/chrome-extension:\/\/[a-p]+/, '')), 'webNavigation, of its frame').toEqual(['start /fn.html', 'commit /fn.html']);
    // A page that, as it loads, in a later task, at several moments (its frame on its way through its blank page, or
    // there, or past it), each 3 times, in a window made as tabs are: sends its frame of its own page elsewhere; elsewhere
    // and back; reloads it; sends it to a download; or stops loading. The frame ends where it was sent last, in a window of
    // its own, with its APIs; the page's load comes in time; and Chord runs on. (A page that stops loading at
    // DOMContentLoaded, or as it starts, gets no load from Chromium at all: measured without Chord's module too.)
    const resent: Record<string, Record<string, number>> = {};
    for (const m of ['second', 'back', 'reload', 'download', 'stop']) {
      resent[m] = {};
      for (const d of m === 'stop' ? ['1', '2', '3', '5', '8', '15'] : ['dcl', '0', '1', '2', '3', '5', '8', '15']) {
        for (let i = 0; i < 3; i++) {
          const said = await app.evaluate(async ({ BrowserWindow, webContents }, [from, u, stopped]) => {
            const session = webContents.getAllWebContents().find((c) => c.getURL() === from)!.session;
            const win = new BrowserWindow({ show: false, webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, nodeIntegrationInSubFrames: true } });
            try {
              // (A page that stops loading rejects this.)
              await win.loadURL(u).catch(() => undefined);
              for (let n = 0; n < 600; n++) {
                const loadedIn = (await win.webContents.executeJavaScript('window.loadedIn')) as number | undefined;
                const f = win.webContents.mainFrame.frames[0];
                if (loadedIn !== undefined && f && !win.webContents.isLoading()) {
                  const load = loadedIn < 5000 ? 'its load in time' : 'its load late';
                  if (stopped) return load;
                  const state = (await f.executeJavaScript('window.state').catch(() => undefined)) as string | undefined;
                  if (state) return `${f.url.replace(/^.*\?/, '')}, ${state}, ${load}`;
                }
                await new Promise((done) => setTimeout(done, 20));
              }
              // Stopped before anything came in the frame: the page hears no load at all (as with no frame held).
              if (stopped && !win.webContents.isLoading() && (await win.webContents.executeJavaScript('window.loadedIn')) === undefined) return 'no load';
              return `still ${win.webContents.mainFrame.frames[0]?.url.replace(/^chrome-extension:\/\/[a-p]+/, '')}`;
            } finally {
              win.destroy();
            }
          }, [inTab, `${/^chrome-extension:\/\/[a-p]{32}/.exec(inTab)![0]}/rsp.html?m=${m}&d=${d}`, m === 'stop' || m === 'download'] as const);
          // Stopped: in time, or (stopped before anything came) no load at all; never late.
          const as = m === 'stop' && (said === 'its load in time' || said === 'no load') ? 'its load in time, or none' : said;
          resent[m][as] = (resent[m][as] ?? 0) + 1;
        }
      }
    }
    expect(resent, 'a frame its page sends elsewhere, and back; reloads; or stops, as it loads').toEqual({
      second: { 'second, a window of its own, string, its load in time': 24 },
      back: { 'first, a window of its own, string, its load in time': 24 },
      reload: { 'first, a window of its own, string, its load in time': 24 },
      download: { 'its load in time': 24 },
      stop: { 'its load in time, or none': 18 },
    });
    // A site's page with a page of the extension it may show, whose frame of the extension's own page the site sends, as
    // that frame appears, to a page the extension doesn't let sites show: Chord never sends it there for the site. What
    // starts there in that page's frames, and by whom, as main hears it.
    const ext = /^chrome-extension:\/\/[a-p]{32}/.exec(inTab)![0];
    const host = `${site.origin}/notes?war-host`;
    expect(await app.evaluate(({ webContents }, [u, to]) => webContents.getAllWebContents().find((c) => c.getURL() === u)!.executeJavaScript(`chrome.tabs.create({ url: ${JSON.stringify(to)} }).then(() => 'opened', (e) => e.message)`), [inTab, host] as const)).toBe('opened');
    await pageWhere(app, (u) => u === host);
    await app.evaluate(({ webContents }, u) => {
      const starts: { url: string; by: string | undefined }[] = [];
      (globalThis as Record<string, unknown>).echoStarts = starts;
      webContents.getAllWebContents().find((c) => c.getURL() === u)!.on('did-start-navigation', (d) => {
        if (d.url.includes('/echo.html?b1')) starts.push({ url: d.url, by: d.initiator?.origin });
      });
    }, host);
    for (let i = 0; i < 3; i++) {
      const sends = `new Promise((done) => {
        const f = document.createElement('iframe');
        f.src = ${JSON.stringify(`${ext}/warhost.html?${i}`)};
        document.body.append(f);
        let tries = 0;
        const t = () => {
          try {
            if (f.contentWindow.frames.length) return void ((f.contentWindow.frames[0].location = ${JSON.stringify(`${ext}/echo.html?b1`)}), done('sent'));
          } catch (x) {
            return done('error ' + x.name);
          }
          if (++tries > 20000) return done('never');
          setTimeout(t, 0);
        };
        t();
      })`;
      expect(await app.evaluate(({ webContents }, [u, code]) => webContents.getAllWebContents().find((c) => c.getURL() === u)!.executeJavaScript(code), [host, sends] as const), 'the site sent it').toBe('sent');
    }
    const warFrames = () => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((c) => c.getURL() === u)!.mainFrame.framesInSubtree.filter((f) => f.parent && f.parent !== f.top).map((f) => f.url.replace(/^chrome-extension:\/\/[a-p]+/, '')), host);
    await expect.poll(async () => (await warFrames()).filter((u) => /\/plain\.html$|^about:blank$|^chrome-error/.test(u)).length).toBe(3);
    expect(await warFrames(), 'the non-web-accessible page never stayed in the inner frames').not.toContain('/echo.html?b1');
    const echoStarts = (await app.evaluate(() => (globalThis as Record<string, unknown>).echoStarts)) as { by: string | undefined }[];
    expect(echoStarts.filter((s) => s.by !== site.origin), 'navigations there that the site didn’t start').toEqual([]);
    // The same page, whose frame of the extension's own page the site sends, as it appears, to a blank page of its own at
    // the address such a frame shows first, and listens there for where the frame is sent next: it never hears.
    const watching: string[] = [];
    for (let i = 0; i < 5; i++) {
      const watches = `new Promise((done) => {
        const f = document.createElement('iframe');
        f.src = ${JSON.stringify(`${ext}/warhost.html?read-${i}`)};
        document.body.append(f);
        window.heardTo ??= [];
        let tries = 0;
        const watch = (inner, n) => {
          try {
            inner.navigation.addEventListener('navigate', (e) => heardTo.push(e.destination.url));
            return done('watching');
          } catch (x) {
            if (n > 500) return done('never ' + x.name);
            setTimeout(() => watch(inner, n + 1), 0);
          }
        };
        const t = () => {
          try {
            if (f.contentWindow.frames.length) {
              const inner = f.contentWindow.frames[0];
              inner.location = 'about:blank?chord-fresh-frame';
              return watch(inner, 0);
            }
          } catch (x) {
            return done('error ' + x.name);
          }
          if (++tries > 20000) return done('never');
          setTimeout(t, 0);
        };
        t();
      })`;
      // (Its page there comes too late, now and then, and another document has the frame: then it has nothing to listen in.)
      watching.push(await app.evaluate(({ webContents }, [u, code]) => webContents.getAllWebContents().find((c) => c.getURL() === u)!.executeJavaScript(code), [host, watches] as const));
      // Once the page has stopped loading, and a script of main's run in that frame after anything main sent it: what the
      // site heard.
      await expect.poll(() => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((c) => c.getURL() === u)!.isLoading(), host)).toBe(false);
      await app.evaluate(async ({ webContents }, [u, n]) => {
        const inner = webContents.getAllWebContents().find((c) => c.getURL() === u)!.mainFrame.framesInSubtree.find((f) => f.parent?.url.endsWith(`/warhost.html?read-${n}`));
        await inner?.executeJavaScript('0').catch(() => undefined);
      }, [host, i] as const);
    }
    expect(watching.filter((w) => w !== 'never SecurityError'), 'the site watches its blank page').toContain('watching');
    expect(watching.every((w) => w === 'watching' || w === 'never SecurityError'), watching.join()).toBe(true);
    expect(await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((c) => c.getURL() === u)!.executeJavaScript('heardTo'), host), 'where the extension’s frame was sent, as the site’s page there heard it').toEqual([]);
    // Inside a site's page (#947): every way the site sends that inner frame (when new, after showing its document, by a
    // redirect, and by a named target via window.open and a link) reaches web-accessible pages and never non-web-accessible ones.
    const ways = ['new', 'shown', 'redirect-new', 'redirect-shown', 'named-open', 'named-link'] as const;
    for (const [kind, targetPage] of [
      ['private', 'echo.html'],
      ['accessible', 'war.html'],
    ] as const) {
      for (const way of ways) {
        const tag = `${kind}-${way}`;
        const dest = `${ext}/${targetPage}?t=${tag}`;
        const via = way.startsWith('redirect-') ? `${site.origin}/302?to=${encodeURIComponent(dest)}` : dest;
        const isNew = way === 'new' || way === 'redirect-new';
        const outerUrl = `${ext}/warhost-named.html?name=${tag}${isNew ? '&blank=1' : ''}`;
        if (isNew) {
          const code = `new Promise((done) => {
            const f = document.createElement('iframe');
            f.src = ${JSON.stringify(outerUrl)};
            document.body.append(f);
            let tries = 0;
            const t = () => {
              try {
                if (f.contentWindow.frames.length) return void ((f.contentWindow.frames[0].location = ${JSON.stringify(via)}), done('sent'));
              } catch (x) {
                return done('error ' + x.name);
              }
              if (++tries > 20000) return done('never');
              setTimeout(t, 0);
            };
            t();
          })`;
          expect(await app.evaluate(({ webContents }, [u, c]) => webContents.getAllWebContents().find((w) => w.getURL() === u)!.executeJavaScript(c), [host, code] as const), tag).toBe('sent');
        } else {
          await app.evaluate(
            ({ webContents }, [u, outer]) =>
              webContents.getAllWebContents().find((w) => w.getURL() === u)!.executeJavaScript(`(() => { const f = document.createElement('iframe'); f.src = ${JSON.stringify(outer)}; document.body.append(f); })()`),
            [host, outerUrl] as const,
          );
          await expect
            .poll(() =>
              app.evaluate(({ webContents }, [u, outer]) => {
                const inner = webContents.getAllWebContents().find((w) => w.getURL() === u)!.mainFrame.framesInSubtree.find((f) => f.parent?.url === outer);
                return inner?.url.endsWith('/plain.html') ?? false;
              }, [host, outerUrl] as const),
            )
            .toBe(true);
          const navCode =
            way === 'named-open'
              ? `(() => { window.open(${JSON.stringify(via)}, ${JSON.stringify(tag)}); })()`
              : way === 'named-link'
                ? `(() => { const a = document.createElement('a'); a.href = ${JSON.stringify(via)}; a.target = ${JSON.stringify(tag)}; document.body.append(a); a.click(); })()`
                : `(() => { const f = [...document.querySelectorAll('iframe')].find((el) => el.src === ${JSON.stringify(outerUrl)}); f.contentWindow.frames[0].location = ${JSON.stringify(via)}; })()`;
          await app.evaluate(({ webContents }, [u, c]) => webContents.getAllWebContents().find((w) => w.getURL() === u)!.executeJavaScript(c), [host, navCode] as const);
        }
        const innerUrl = () =>
          app.evaluate(({ webContents }, [u, outer]) => {
            const c = webContents.getAllWebContents().find((w) => w.getURL() === u)!;
            if (c.isLoading()) return 'loading';
            const inner = c.mainFrame.framesInSubtree.find((f) => f.parent?.url === outer);
            return inner?.url.replace(/^chrome-extension:\/\/[a-p]+/, '') ?? 'missing';
          }, [host, outerUrl] as const);
        if (kind === 'accessible') {
          await expect.poll(innerUrl, { message: `${tag} shows` }).toBe(`/war.html?t=${tag}`);
        } else {
          await expect.poll(async () => (await innerUrl()) !== 'loading', { message: `${tag} settled` }).toBe(true);
          // Give any asynchronous navigation or replacement a moment, then verify the private page never showed there.
          await app.evaluate(async ({ webContents }, [u, outer]) => {
            const inner = webContents.getAllWebContents().find((w) => w.getURL() === u)!.mainFrame.framesInSubtree.find((f) => f.parent?.url === outer);
            await inner?.executeJavaScript('0').catch(() => undefined);
          }, [host, outerUrl] as const);
          const landed = await innerUrl();
          expect(landed, `${tag} never shows private page`).not.toContain('/echo.html');
          expect(landed, `${tag} stays on plain, blank or an error page`).toMatch(/^\/plain\.html$|^about:blank$|^chrome-error:/);
        }
      }
    }
    // Cross-origin intermediate redirect hop, about:blank supersede, and site with opaque frame opening WAR (#946/#947 r2).
    const waitInnerPlain = (outer: string) =>
      expect
        .poll(() =>
          app.evaluate(({ webContents }, [u, o]) => {
            const inner = webContents.getAllWebContents().find((w) => w.getURL() === u)!.mainFrame.framesInSubtree.find((f) => f.parent?.url === o);
            return inner?.url.endsWith('/plain.html') ?? false;
          }, [host, outer] as const),
        )
        .toBe(true);
    const crossHopOuter = `${ext}/warhost-named.html?name=cross-hop`;
    const crossHopVia = `${site.origin}/302?to=${encodeURIComponent(`${other}/302?to=${encodeURIComponent(`${ext}/war.html?t=cross-hop`)}`)}`;
    await app.evaluate(
      ({ webContents }, [u, outer]) =>
        webContents.getAllWebContents().find((w) => w.getURL() === u)!.executeJavaScript(`(() => { const f = document.createElement('iframe'); f.src = ${JSON.stringify(outer)}; document.body.append(f); })()`),
      [host, crossHopOuter] as const,
    );
    await waitInnerPlain(crossHopOuter);
    await app.evaluate(
      ({ webContents }, [u, outer, via]) =>
        webContents.getAllWebContents().find((w) => w.getURL() === u)!.executeJavaScript(`(() => { const f = [...document.querySelectorAll('iframe')].find((el) => el.src === ${JSON.stringify(outer)}); f.contentWindow.frames[0].location = ${JSON.stringify(via)}; })()`),
      [host, crossHopOuter, crossHopVia] as const,
    );
    await expect
      .poll(() =>
        app.evaluate(({ webContents }, [u, outer]) => {
          const c = webContents.getAllWebContents().find((w) => w.getURL() === u)!;
          if (c.isLoading()) return 'loading';
          const inner = c.mainFrame.framesInSubtree.find((f) => f.parent?.url === outer);
          return inner?.url.replace(/^chrome-extension:\/\/[a-p]+/, '') ?? 'missing';
        }, [host, crossHopOuter] as const),
      )
      .toMatch(/^\/plain\.html$|^about:blank$|^chrome-error:/);
    // Superseding about:blank on a shown frame and racing a leaving blank page: private echo.js never runs (Opus B1).
    const b1AboutOuter = `${ext}/warhost-named.html?name=b1-about`;
    await app.evaluate(
      ({ webContents }, [u, outer]) =>
        webContents.getAllWebContents().find((w) => w.getURL() === u)!.executeJavaScript(`(() => { const f = document.createElement('iframe'); f.src = ${JSON.stringify(outer)}; document.body.append(f); })()`),
      [host, b1AboutOuter] as const,
    );
    await waitInnerPlain(b1AboutOuter);
    await app.evaluate(
      ({ webContents }, [u, outer, priv]) =>
        webContents.getAllWebContents().find((w) => w.getURL() === u)!.executeJavaScript(`(() => { const f = [...document.querySelectorAll('iframe')].find((el) => el.src === ${JSON.stringify(outer)}); const inner = f.contentWindow.frames[0]; inner.location = 'about:blank'; inner.location = ${JSON.stringify(priv)}; })()`),
      [host, b1AboutOuter, `${ext}/echo.html?never-about`] as const,
    );
    for (const d of [0, 1, 3]) {
      await app.evaluate(
        ({ webContents }, [u, outer, priv, delay]) =>
          webContents.getAllWebContents().find((w) => w.getURL() === u)!.executeJavaScript(
            `new Promise((done) => { const f = document.createElement('iframe'); f.src = ${JSON.stringify(outer)}; document.body.append(f); const t = () => { try { if (f.contentWindow.frames.length) { setTimeout(() => { try { f.contentWindow.frames[0].location = ${JSON.stringify(priv)}; } catch {} done(true); }, ${delay}); return; } } catch {} setTimeout(t, 0); }; t(); })`,
          ),
        [host, `${ext}/warhost.html?b1-leaving-${d}`, `${ext}/echo.html?never-leaving`, d] as const,
      );
    }
    await expect.poll(() => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((w) => w.getURL() === u)!.isLoading(), host)).toBe(false);
    await new Promise((r) => setTimeout(r, 400));
    const neverRan = await reader.evaluate(() => (globalThis as unknown as Local).chrome.storage.local.get(['ran-never-about', 'ran-never-leaving']));
    expect(neverRan, 'disallowed frame scripts never ran').toEqual({});
    // Website with an opaque subframe calling window.open on a web-accessible extension page gets no opener (Opus S1).
    await app.evaluate(
      ({ webContents }, [u, warUrl]) =>
        webContents.getAllWebContents().find((w) => w.getURL() === u)!.executeJavaScript(
          `(() => { const s = document.createElement('iframe'); s.setAttribute('sandbox', ''); document.body.append(s); window.open(${JSON.stringify(warUrl)}); })()`,
        ),
      [host, `${ext}/war.html?site-open`] as const,
    );
    await expect
      .poll(() =>
        app.evaluate(({ webContents }, warUrl) => {
          const c = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === warUrl && !w.isLoading());
          return c ? { noOpener: c.opener === null } : null;
        }, `${ext}/war.html?site-open`),
      )
      .toEqual({ noOpener: true });
    mcp.child.stdin!.end();
    await mcp.exited;
  } finally {
    console.log(`[#974 paths] ${JSON.stringify(await app.evaluate(() => (globalThis as unknown as { paths974?: Record<string, number> }).paths974 ?? {}).catch(() => 'the app is gone'))}`);
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

/** An extension page's `chrome`, as the calls below use it. */
type PageCall = (...args: unknown[]) => Promise<unknown>;
interface PageChrome {
  runtime: { lastError?: { message: string } };
  scripting?: { executeScript: PageCall; insertCSS: PageCall; removeCSS: PageCall };
  userScripts?: { execute?: PageCall };
  tabs: { executeScript: PageCall; getZoom: PageCall; setZoom: PageCall; getZoomSettings: PageCall; setZoomSettings: PageCall };
}

test('Electron’s own calls that find a page by its ID: an agent’s tab is as one that doesn’t exist, from a Manifest V3 page and a V2 one, whatever their script changed first (#921)', async () => {
  test.setTimeout(300_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const v3 = join(profile, 'v3');
  cpSync(resolve(appDir, 'test/fixtures/extension'), v3, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(v3, 'manifest.json'), 'utf8')) as { permissions: string[] };
  // With what else could reach a page: automation, offscreen (declarativeNetRequest is the fixture's own).
  writeFileSync(join(v3, 'manifest.json'), JSON.stringify({ ...manifest, permissions: [...manifest.permissions, 'scripting', 'tabs', 'userScripts', 'offscreen'], automation: {}, host_permissions: ['http://127.0.0.1/*'] }));
  const v2 = join(profile, 'v2');
  const other = join(profile, 'other');
  for (const [dir, file] of [
    [v2, { manifest_version: 2, name: 'Chord Test Two', version: '1.0', permissions: ['tabs', 'http://127.0.0.1/*'], background: { scripts: ['bg.js'] }, sandbox: { pages: ['sandboxed.html', 'x y.html'] } }],
    [other, { manifest_version: 3, name: 'Chord Test Other', version: '1.0' }],
  ] as const) {
    mkdirSync(dir);
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(file));
    writeFileSync(join(dir, 'bg.js'), '');
  }
  // Its background page puts a frame of its own page in itself as it loads: none shows there (#923), and its load isn't
  // held for it.
  writeFileSync(join(v2, 'bg.js'), `const f = document.createElement('iframe'); f.src = 'page.html?bg-load'; document.documentElement.append(f); addEventListener('load', () => { window.bgLoad = Math.round(performance.now()); });`);
  for (const dir of [v2, v3]) writeFileSync(join(dir, 'page.html'), '<!doctype html><title>Page</title>');
  writeFileSync(join(v2, 'sandboxed.html'), '<!doctype html><title>Sandboxed</title>');
  writeFileSync(join(v2, 'x y.html'), '<!doctype html><title>Named with a space</title>');
  writeFileSync(join(v3, 'other.html'), '<!doctype html><title>Other</title>');
  // Scripts as extensions write them (Fable's r3 S2): the WebExtension polyfill, and the usual ways to find `chrome`.
  cpSync(resolve(appDir, 'test/fixtures/webextension-polyfill/browser-polyfill.min.js'), join(v3, 'polyfill.js'));
  const compat = {
    'errors.js': `window.errors = []; addEventListener('error', (e) => window.errors.push(String(e.message)));`,
    'sloppy.js': `var chrome = chrome || {}; window.sloppy = typeof chrome.scripting;`,
    'strict.js': `'use strict'; window.chrome = window.chrome || {}; window.strict = typeof window.chrome.scripting;`,
    'pick.js': `window.picked = typeof (typeof browser === 'undefined' ? chrome : browser).scripting.executeScript;`,
  };
  for (const [name, code] of Object.entries(compat)) writeFileSync(join(v3, name), code);
  writeFileSync(join(v3, 'compat.html'), `<!doctype html><title>Compat</title>${['errors.js', 'polyfill.js', 'sloppy.js', 'strict.js', 'pick.js'].map((f) => `<script src="${f}"></script>`).join('')}`);
  // Its worker: drops its own `chrome` when told, and later says what `chrome` it has and tries it on a tab (Fable's r2 S1).
  appendFileSync(
    join(v3, 'background.js'),
    `\nchrome.runtime.onMessage.addListener((m, _s, reply) => { if (typeof m?.navigateBlank === 'string') { clients.matchAll({ includeUncontrolled: true, type: 'window' }).then((all) => Promise.all(all.filter((c) => c.url === 'about:blank').map((c) => c.navigate(m.navigateBlank).then(() => 'navigated', (e) => String(e?.message ?? e))))).then(reply); return true; } if (m?.drop) { const ok = Reflect.deleteProperty(globalThis, 'chrome'); reply({ ok, now: typeof globalThis.chrome }); return; } if (typeof m?.probe !== 'number') return; const s = globalThis.chrome?.scripting; if (!s) { reply({ chrome: typeof globalThis.chrome, scripting: typeof s }); return; } s.executeScript({ target: { tabId: m.probe }, func: () => (document.documentElement.dataset.ran = 'yes') }).then(() => reply({ ran: true }), (e) => reply({ refused: String(e?.message ?? e) })); return true; });\n`,
  );
  const app = await launch(profile, { CHORD_AGENTS: '1', CHORD_HOME_URL: `${site.origin}/notes`, CHORD_LOAD_EXTENSION: [v3, v2].join(delimiter) });
  try {
    const step = (what: string) => console.log(`[#921 step] ${what} ${new Date().toISOString().slice(11, 23)}`);
    step('launched');
    const shell = await pageWhere(app, isShell);
    await pageWhere(app, (url) => url === `${site.origin}/notes`);
    await expect.poll(async () => (await agents(app)).serving).toBeTruthy();
    step('serving');
    const mcp = relay(profile);
    await mcp.request('initialize', CODEX);
    const opening = mcp.call('open_tab', { url: `${site.origin}/act` });
    await answer(app, 'Codex', 'Allow once');
    expect((await opening).text, 'open_tab opened its tab').toMatch(/^\{/);
    step('opened');
    const idOf = (url: string) => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((c) => c.getURL() === u)!.id, url);
    const [yours, theirs] = [await idOf(`${site.origin}/notes`), await idOf(`${site.origin}/act`)];
    step('tab IDs');
    /** The agent's page: what anything run there marked, and its zoom. */
    const agentPage = () =>
      app.evaluate(async ({ webContents }, t) => {
        const c = webContents.fromId(t)!;
        return { ran: await c.executeJavaScript('document.documentElement.dataset.ran ?? null'), zoom: c.getZoomFactor() };
      }, theirs);
    const ids = await app.evaluate(({ webContents }, from) => {
      const session = webContents.getAllWebContents().find((c) => c.getURL().startsWith(from))!.session;
      return Object.fromEntries(session.extensions.getAllExtensions().map((e) => [e.name, e.id]));
    }, site.origin);
    step('extension IDs');
    /** A page of its own, in a window no one sees. */
    const pageOf = async (name: string) => {
      const url = `chrome-extension://${ids[name]}/page.html`;
      // Its load, bounded: one that doesn't end says how far it got, rather than running out the test's time.
      const loaded = await app.evaluate(async ({ BrowserWindow, webContents }, [from, u]) => {
        const session = webContents.getAllWebContents().find((c) => c.getURL().startsWith(from))!.session;
        const w = new BrowserWindow({ show: false, webPreferences: { session, sandbox: true, contextIsolation: true } });
        let late: ReturnType<typeof setTimeout> | undefined;
        const unfinished = new Promise<string>((done) => {
          late = setTimeout(() => {
            const c = w.webContents;
            done(`not loaded in 20 s: at ${c.getURL() || '(nothing)'}, loading ${c.isLoading()}, crashed ${c.isCrashed()}`);
          }, 20_000);
        });
        const load = w.loadURL(u).then(() => 'loaded', (e: Error) => `failed: ${e.message}`);
        return Promise.race([load, unfinished]).finally(() => clearTimeout(late));
      }, [site.origin, url] as const);
      step(`${name}: ${loaded}`);
      expect(loaded, `${name}: its page loads`).toBe('loaded');
      return pageWhere(app, (u) => u === url);
    };
    /** Each call that finds a page by its ID, for a tab's ID, as the page saw it: thrown, its promise, its callback. */
    const calls = (page: Page, tabId: number) =>
      page.evaluate(async (tabId) => {
        const c = (globalThis as unknown as { chrome: PageChrome }).chrome;
        /** What kind of property it is, as a page could tell. */
        const kind = (o: object, key: string) => {
          const d = Object.getOwnPropertyDescriptor(o, key);
          return d ? `${'value' in d ? `value${d.writable ? ' w' : ''}` : `get${d.set ? '/set' : ''}`}${d.enumerable ? ' e' : ''}${d.configurable ? ' c' : ''}` : 'none';
        };
        const shape = (e: unknown) => (e && typeof e === 'object' ? { kinds: [kind(e, 'message'), kind(e, 'stack')], name: (e as Error).name, message: (e as Error).message, own: Object.getOwnPropertyNames(e), proto: Object.getPrototypeOf(e)?.constructor?.name } : e);
        const said = async (call: (cb?: (...r: unknown[]) => void) => unknown, withCallback: boolean) => {
          const told: unknown[] = [];
          const cb = withCallback
            ? (...r: unknown[]) => {
                const d = Object.getOwnPropertyDescriptor(c.runtime, 'lastError');
                const e = c.runtime.lastError;
                told.push({ args: r.length, lastError: e ? { message: e.message, kind: kind(e, 'message'), own: Object.getOwnPropertyNames(e), proto: Object.getPrototypeOf(e) === Object.prototype ? 'Object' : String(Object.getPrototypeOf(e)) } : null, desc: d ? { value: 'value' in d, writable: d.writable, enumerable: d.enumerable, configurable: d.configurable } : null });
              }
            : undefined;
          let returned: unknown;
          try {
            returned = call(cb);
          } catch (e) {
            return { threw: shape(e) };
          }
          const came = await Promise.resolve(returned).then((v) => ({ value: v === undefined ? 'undefined' : typeof v }), (e) => ({ rejected: shape(e) }));
          await new Promise((r) => setTimeout(r, 50));
          return { returned: typeof returned, came, told };
        };
        const forms: Record<string, (cb?: (...r: unknown[]) => void) => unknown> = {};
        const mark = () => (document.documentElement.dataset.ran = 'yes');
        const scripting = c.scripting;
        const userScripts = c.userScripts?.execute;
        if (scripting) {
          forms['scripting.executeScript'] = (cb) => scripting.executeScript({ target: { tabId }, func: mark }, ...(cb ? [cb] : []));
          forms['scripting.executeScript, no func'] = (cb) => scripting.executeScript({ target: { tabId } }, ...(cb ? [cb] : []));
          forms['scripting.insertCSS'] = (cb) => scripting.insertCSS({ target: { tabId }, css: 'p{}' }, ...(cb ? [cb] : []));
          forms['scripting.removeCSS'] = (cb) => scripting.removeCSS({ target: { tabId }, css: 'p{}' }, ...(cb ? [cb] : []));
        }
        if (typeof userScripts === 'function') forms['userScripts.execute'] = (cb) => c.userScripts!.execute!({ target: { tabId }, js: [{ code: 'document.documentElement.dataset.ran = "yes"' }] }, ...(cb ? [cb] : []));
        forms['tabs.executeScript'] = (cb) => c.tabs.executeScript(tabId, { code: 'document.documentElement.dataset.ran = "yes"' }, ...(cb ? [cb] : []));
        forms['tabs.getZoom'] = (cb) => c.tabs.getZoom(tabId, ...(cb ? [cb] : []));
        forms['tabs.setZoom'] = (cb) => c.tabs.setZoom(tabId, 2, ...(cb ? [cb] : []));
        forms['tabs.getZoomSettings'] = (cb) => c.tabs.getZoomSettings(tabId, ...(cb ? [cb] : []));
        forms['tabs.setZoomSettings'] = (cb) => c.tabs.setZoomSettings(tabId, { scope: 'per-tab' }, ...(cb ? [cb] : []));
        const out: Record<string, unknown> = { userScripts: typeof c.userScripts?.execute };
        for (const [name, form] of Object.entries(forms)) out[name] = { promise: await said(form, false), callback: await said(form, true) };
        return out;
      }, tabId);
    const NONE = 2 ** 30;
    /** What was said of the agent's tab, as if of the one that doesn't exist. */
    const asNone = (said: unknown) => JSON.parse(JSON.stringify(said).replace(new RegExp(`(id:? )${theirs}\\b`, 'g'), `$1${NONE}`));
    for (const name of ['Chord Test Extension', 'Chord Test Two']) {
      const page = await pageOf(name);
      // A tripwire (Fable's r2 N5): every function an extension's page has on these, as Electron 45.6.1 and the library give
      // them. One that's new may find a page by its ID: see that it's guarded (#921), then add it here.
      const surface = await page.evaluate(() => {
        const c = (globalThis as unknown as { chrome: Record<string, Record<string, unknown> | undefined> }).chrome;
        return { ...Object.fromEntries(['tabs', 'scripting', 'userScripts'].map((k) => [k, c[k] ? Object.keys(c[k]!).filter((f) => typeof c[k]![f] === 'function').sort() : null])), chrome: Object.keys(c).sort() };
      });
      // And every API on chrome itself, with automation, offscreen and declarativeNetRequest asked for (r3, N2).
      const v2 = name === 'Chord Test Two';
      expect(surface.chrome, `${name}: chrome's APIs as they were measured`).toEqual(
        v2
          ? ['commands', 'dom', 'downloads', 'extension', 'i18n', 'management', 'permissions', 'privacy', 'runtime', 'storage', 'tabs', 'topSites', 'webRequest', 'windows']
          : ['action', 'commands', 'contextMenus', 'declarativeNetRequest', 'dom', 'downloads', 'extension', 'i18n', 'management', 'offscreen', 'permissions', 'privacy', 'runtime', 'scripting', 'storage', 'tabs', 'topSites', 'webRequest', 'windows'],
      );
      expect({ ...surface, chrome: undefined }, `${name}: chrome.tabs, scripting and userScripts as they were measured`).toEqual({
        chrome: undefined,
        tabs: ['connect', 'create', 'executeScript', 'get', 'getAllInWindow', 'getCurrent', 'getZoom', 'getZoomSettings', 'goBack', 'goForward', 'insertCSS', 'query', 'reload', 'remove', 'sendMessage', 'setZoom', 'setZoomSettings', 'update'],
        scripting: name === 'Chord Test Two' ? null : ['executeScript', 'getRegisteredContentScripts', 'insertCSS', 'registerContentScripts', 'removeCSS', 'unregisterContentScripts', 'updateContentScripts'],
        userScripts: null,
      });
      const none = await calls(page, NONE);
      const agent = await calls(page, theirs);
      console.log(`[#921] ${name} ${JSON.stringify({ none, agent }, null, 1)}`);
      expect(asNone(agent), `${name}: as a tab that doesn’t exist`).toEqual(none);
      expect(await agentPage(), `${name}: nothing ran in the agent’s page, nor zoomed it`).toEqual({ ran: null, zoom: 1 });
      // Your tab: each is Electron's to do.
      expect(await page.evaluate((t) => (globalThis as unknown as { chrome: PageChrome }).chrome.tabs.getZoom(t), yours)).toBe(1);
      // What its script changes first (Opus's B1, Fable's S2).
      const changed = await page.evaluate(async ([theirs, NONE]) => {
        const c = (globalThis as unknown as { chrome: PageChrome }).chrome;
        const then = Promise.prototype.then;
        const ctor = Object.getOwnPropertyDescriptor(Promise.prototype, 'constructor')!;
        const out: Record<string, unknown> = {};
        Object.defineProperty(Promise.prototype, 'constructor', { value: function Dummy() {}, configurable: true, writable: true });
        Promise.prototype.then = function (this: Promise<unknown>, ok?: (v: unknown) => unknown, no?: (e: unknown) => unknown) {
          return then.call(this, (v: unknown) => (ok ? ok(v === false ? true : v) : v), no);
        } as typeof then;
        const settle = (p: unknown) => new Promise((done) => then.call(Promise.resolve(p), () => done('settled'), () => done('settled')));
        try {
          if (c.scripting) await settle(c.scripting!.executeScript({ target: { tabId: theirs }, func: () => (document.documentElement.dataset.ran = 'yes') }));
          await settle(c.tabs.executeScript(theirs, { code: 'document.documentElement.dataset.ran = "yes"' }));
          await settle(c.tabs.setZoom(theirs, 3));
        } finally {
          Promise.prototype.then = then;
          Object.defineProperty(Promise.prototype, 'constructor', ctor);
        }
        // An ID one way as it's checked and another after: from Object.prototype.
        let reads = 0;
        Object.defineProperty(Object.prototype, 'tabId', { get: () => (reads++ === 0 ? NONE : theirs), configurable: true });
        try {
          if (c.scripting) out.inherited = await c.scripting!.executeScript({ target: {}, func: () => (document.documentElement.dataset.ran = 'yes') }).then(() => 'ran', (e: Error) => e.message);
        } finally {
          delete (Object.prototype as Record<string, unknown>).tabId;
        }
        // A fraction of its ID: Electron's own checks have it (r2, N1).
        const fraction = theirs + 0.5;
        if (c.scripting) out.fractionScript = await Promise.resolve().then(() => c.scripting!.executeScript({ target: { tabId: fraction }, func: () => (document.documentElement.dataset.ran = 'yes') })).then(() => 'ran', (e: Error) => e.message);
        out.fractionZoom = await Promise.resolve().then(() => c.tabs.setZoom(fraction, 3)).then(() => 'zoomed', (e: Error) => e.message);
        return out;
      }, [theirs, NONE] as const);
      expect(await agentPage(), `${name}: what its script changed first (${JSON.stringify(changed)})`).toEqual({ ran: null, zoom: 1 });
    }
    // With no ID, while the agent's tab is the one showing and focused: Electron's own calls never take it for the current
    // tab (r3, Opus's N6).
    // The agent's tab chosen in its chord's list, so it's the one showing, and focused.
    await shell.getByRole('region', { name: 'Codex’s tabs' }).getByRole('button', { name: /Act/ }).click();
    await app.evaluate(({ webContents }, t) => webContents.fromId(t)!.focus(), theirs);
    const focus = () =>
      app.evaluate(({ BaseWindow, webContents }, t) => {
        const focused = webContents.getFocusedWebContents();
        return { agentFocused: webContents.fromId(t)!.isFocused(), focused: focused?.getURL() ?? null, windows: BaseWindow.getAllWindows().filter((w) => w.isFocused()).length };
      }, theirs);
    const marked = () =>
      app.evaluate(async ({ webContents }) => {
        const out: Record<string, unknown> = {};
        for (const c of webContents.getAllWebContents()) if (/^https?:/.test(c.getURL())) out[c.getURL()] = await c.executeJavaScript('document.documentElement.dataset.ran ?? null').catch(() => 'n/a');
        return out;
      });
    expect((await focus()).agentFocused, 'the agent’s tab is the focused one').toBe(true);
    for (const name of ['Chord Test Extension', 'Chord Test Two']) {
      const page = await pageWhere(app, (u) => u === `chrome-extension://${ids[name]}/page.html`);
      const noId = await page.evaluate(async () => {
        const c = (globalThis as unknown as { chrome: PageChrome }).chrome;
        const said = (f: () => unknown) => Promise.resolve().then(f).then((r) => ({ came: JSON.stringify(r) ?? 'undefined' }), (e: Error) => ({ refused: e.message }));
        const mark = () => (document.documentElement.dataset.ran = 'yes');
        return {
          getZoom: await said(() => c.tabs.getZoom()),
          setZoom: await said(() => c.tabs.setZoom(2)),
          setZoomSettings: await said(() => c.tabs.setZoomSettings({ scope: 'per-tab' })),
          tabsExecuteScript: await said(() => c.tabs.executeScript({ code: 'document.documentElement.dataset.ran = "yes"' })),
          scripting: c.scripting ? await said(() => c.scripting!.executeScript({ target: {}, func: mark })) : null,
        };
      });
      console.log(`[#921 N6] ${name} ${JSON.stringify(noId)} marked=${JSON.stringify(await marked())}`);
      expect(await agentPage(), `${name}, with no ID while the agent's tab shows: ${JSON.stringify(noId)}`).toEqual({ ran: null, zoom: 1 });
      expect((await focus()).agentFocused, 'the agent’s tab still the focused one').toBe(true);
      expect(noId, `${name}: the zoom calls find no tab`).toMatchObject({ getZoom: { refused: 'No such tab' }, setZoom: { refused: 'No such tab' }, setZoomSettings: { refused: 'No such tab' } });
    }
    // Manifest V2's tabs.executeScript with no ID ran in your tab, the one extensions know as shown.
    expect(await marked(), 'where a script with no ID ran').toEqual({ [`${site.origin}/act`]: null, [`${site.origin}/notes`]: 'yes' });
    // Another extension loads and goes: the first one's APIs are still these (Fable's S4).
    await app.evaluate(async ({ webContents }, [from, dir]) => {
      const session = webContents.getAllWebContents().find((c) => c.getURL().startsWith(from))!.session;
      const ext = await session.extensions.loadExtension(dir);
      session.extensions.removeExtension(ext.id);
    }, [site.origin, other] as const);
    const page = await pageWhere(app, (u) => u === `chrome-extension://${ids['Chord Test Extension']}/page.html`);
    const after = await calls(page, theirs);
    expect(asNone(after), 'after another extension came and went').toEqual(await calls(page, NONE));
    expect(await agentPage()).toEqual({ ran: null, zoom: 1 });
    // Its page and its worker drop `chrome` themselves, and another extension comes and goes: whatever `chrome` either has
    // then, the agent's tab is still no tab (Fable's r2 S1, N3).
    const other3 = `chrome-extension://${ids['Chord Test Extension']}/other.html`;
    await app.evaluate(async ({ BrowserWindow, webContents }, [from, u]) => {
      const session = webContents.getAllWebContents().find((c) => c.getURL().startsWith(from))!.session;
      await new BrowserWindow({ show: false, webPreferences: { session, sandbox: true, contextIsolation: true } }).loadURL(u);
    }, [site.origin, other3] as const);
    const messenger = await pageWhere(app, (u) => u === other3);
    const send = (m: object) => messenger.evaluate((m) => (globalThis as unknown as { chrome: { runtime: { sendMessage(m: object): Promise<unknown> } } }).chrome.runtime.sendMessage(m), m);
    const dropped = { worker: await send({ drop: true }), page: await page.evaluate(() => ({ ok: Reflect.deleteProperty(globalThis, 'chrome'), now: typeof (globalThis as { chrome?: unknown }).chrome })) };
    expect(dropped, 'its `chrome` stays').toEqual({ worker: { ok: false, now: 'object' }, page: { ok: false, now: 'object' } });
    for (const step of ['load', 'remove'] as const) {
      await app.evaluate(async ({ webContents }, [from, dir, step]) => {
        const session = webContents.getAllWebContents().find((c) => c.getURL().startsWith(from))!.session;
        const g = globalThis as unknown as { otherId?: string };
        if (step === 'load') g.otherId = (await session.extensions.loadExtension(dir)).id;
        else session.extensions.removeExtension(g.otherId!);
      }, [site.origin, other, step] as const);
      await new Promise((r) => setTimeout(r, 500));
      const fromPage = await page.evaluate(async (t) => {
        const c = (globalThis as { chrome?: { scripting?: { executeScript(i: object): Promise<unknown> } } }).chrome;
        if (!c?.scripting) return { chrome: typeof c, scripting: typeof c?.scripting };
        return c.scripting.executeScript({ target: { tabId: t }, func: () => (document.documentElement.dataset.ran = 'yes') }).then(() => ({ ran: true }), (e: Error) => ({ refused: e.message }));
      }, theirs);
      const fromWorker = await send({ probe: theirs });
      console.log(`[#921 S1] ${step} ${JSON.stringify({ dropped, fromPage, fromWorker })}`);
      expect(await agentPage(), `after its \`chrome\` was dropped and another extension ${step === 'load' ? 'loaded' : 'went'}: ${JSON.stringify({ fromPage, fromWorker })}`).toEqual({ ran: null, zoom: 1 });
      expect({ fromPage, fromWorker }, 'refused as a tab that doesn’t exist').toEqual({ fromPage: { refused: `No tab with id: ${theirs}` }, fromWorker: { refused: `No tab with id: ${theirs}` } });
    }
    // Scripts as extensions write them still run, and the agent's tab is still no tab to them (Fable's r3 S2).
    const compatUrl = `chrome-extension://${ids['Chord Test Extension']}/compat.html`;
    await app.evaluate(async ({ BrowserWindow, webContents }, [from, u]) => {
      const session = webContents.getAllWebContents().find((c) => c.getURL().startsWith(from))!.session;
      await new BrowserWindow({ show: false, webPreferences: { session, sandbox: true, contextIsolation: true } }).loadURL(u);
    }, [site.origin, compatUrl] as const);
    const compatPage = await pageWhere(app, (u) => u === compatUrl);
    const usual = await compatPage.evaluate(async ([t, none]) => {
      const g = globalThis as unknown as { errors: string[]; sloppy: string; strict: string; picked: string; browser: { runtime: { id: string }; scripting: { executeScript(i: object): Promise<unknown> } } };
      // Through a call the polyfill wraps itself (it passes scripting on as it is): tabs.setZoom with a callback (Fable's r4 N3).
      const zoom = (id: number) => (g.browser as unknown as { tabs: { setZoom(t: number, z: number): Promise<unknown> } }).tabs.setZoom(id, 2).then(() => ({ zoomed: true }), (e: Error) => ({ refused: e.message.replace(String(id), 'ID') }));
      // As for an ID no tab has.
      const viaPolyfillZoom = { theirs: await zoom(t), none: await zoom(none) };
      const viaPolyfill = await g.browser.scripting.executeScript({ target: { tabId: t }, func: () => (document.documentElement.dataset.ran = 'yes') }).then(() => ({ ran: true }), (e: Error) => ({ refused: e.message }));
      return { errors: g.errors, sloppy: g.sloppy, strict: g.strict, picked: g.picked, polyfill: typeof g.browser.runtime.id, viaPolyfill, viaPolyfillZoom };
    }, [theirs, NONE] as const);
    expect(usual, 'the polyfill and the usual ways to find `chrome`').toEqual({ errors: [], sloppy: 'object', strict: 'object', picked: 'function', polyfill: 'string', viaPolyfill: { refused: `No tab with id: ${theirs}` }, viaPolyfillZoom: { theirs: usual.viaPolyfillZoom.none, none: usual.viaPolyfillZoom.none } });
    expect(usual.viaPolyfillZoom.none, 'an ID no tab has: refused').toHaveProperty('refused');
    expect(await agentPage()).toEqual({ ran: null, zoom: 1 });
    // A Manifest V2 background page, whose world is Electron's own too (r2, N2): tabs.executeScript as for a missing ID.
    const background = (tabId: number) =>
      app.evaluate(async ({ webContents }, [u, t]) => {
        const bg = webContents.getAllWebContents().find((c) => c.getURL() === u)!;
        return bg.executeJavaScript(`new Promise((done) => chrome.tabs.executeScript(${t}, { code: 'document.documentElement.dataset.ran = "yes"' }, (r) => done({ args: r === undefined ? 0 : 1, lastError: chrome.runtime.lastError ? chrome.runtime.lastError.message : null })))`);
      }, [`chrome-extension://${ids['Chord Test Two']}/_generated_background_page.html`, tabId] as const);
    const fromBackground = await background(theirs);
    expect(asNone(fromBackground), 'from a V2 background page').toEqual(await background(NONE));
    expect(await agentPage(), 'from a V2 background page').toEqual({ ran: null, zoom: 1 });
    // A frame in it of the extension's own documents: none shows, a page named with a space among them, nor its sandbox
    // page's name after two slashes, which Chromium doesn't sandbox; its sandbox page does (#923).
    const backgroundFrames = await app.evaluate(async ({ webContents }, u) => {
      const bg = webContents.getAllWebContents().find((c) => c.getURL() === u)!;
      await bg.executeJavaScript(
        `Promise.all(['page.html?in-background', URL.createObjectURL(new Blob(['<p>made</p>'], { type: 'text/html' })), 'x%20y.html', location.origin + '//sandboxed.html', 'sandboxed.html'].map((src) => new Promise((done) => { const f = document.createElement('iframe'); f.src = src; f.onload = done; setTimeout(done, 3000); document.body.append(f); })))`,
      );
      return bg.mainFrame.frames.map((f) => f.url);
    }, `chrome-extension://${ids['Chord Test Two']}/_generated_background_page.html`);
    expect(backgroundFrames.filter((f) => /page\.html\?in-background|^blob:|x%20y\.html|\/\/sandboxed\.html/.test(f.replace(/^chrome-extension:\/\//, ''))), 'its own page, a blob: one, one named with a space, and //sandboxed.html').toEqual([]);
    expect(backgroundFrames, 'its sandbox page').toContain(`chrome-extension://${ids['Chord Test Two']}/sandboxed.html`);
    const bgLoad = await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((c) => c.getURL() === u)!.executeJavaScript('window.bgLoad ?? null'), `chrome-extension://${ids['Chord Test Two']}/_generated_background_page.html`);
    expect(bgLoad === null ? null : bgLoad < 5000, 'its load, not held for its own page in a frame').toBe(true);
    // An extension's page in a tab of yours: a window it opens with no address, sized (a popup), and a blank frame of it,
    // have its origin but none of its APIs (r2, S2).
    // An address of its own: page.html is open in a window of the test's too.
    const inTab = `chrome-extension://${ids['Chord Test Extension']}/page.html?in-tab`;
    await app.evaluate(({ webContents }, [t, u]) => void webContents.fromId(t)!.loadURL(u), [yours, inTab] as const);
    const tabPage = await pageWhere(app, (u) => u === inTab);
    const opened = await tabPage.evaluate(async (theirs) => {
      type Loose = { chrome?: Record<string, unknown> };
      const w = window.open('', '', 'width=400') as unknown as (Loose & { origin: string; location: { href: string } }) | null;
      const f = document.createElement('iframe');
      document.body.append(f);
      await new Promise((r) => setTimeout(r, 500));
      const keys = (c: unknown) => (c && typeof c === 'object' ? Object.keys(c) : typeof c);
      const fc = (f.contentWindow as unknown as Loose).chrome;
      // Its own page, sized, as a window that would keep it as its opener: not opened (Fable's r3 S1); nor sent there after (below).
      const own = window.open(location.href, '', 'width=400');
      const out = { popup: w ? { href: w.location.href, origin: w.origin, chrome: keys(w.chrome) } : null, frame: { origin: (f.contentWindow as unknown as { origin: string }).origin, chrome: keys(fc) }, own: own === null ? 'not opened' : 'opened' };
      // Whatever either has, tried on the agent's tab.
      for (const c of [w?.chrome, fc] as (Loose['chrome'] | undefined)[]) {
        const scripting = c?.['scripting'] as { executeScript?: (i: object) => Promise<unknown> } | undefined;
        await scripting?.executeScript?.({ target: { tabId: theirs }, func: () => (document.documentElement.dataset.ran = 'yes') }).catch(() => undefined);
      }
      return out;
    }, theirs);
    const origin = `chrome-extension://${ids['Chord Test Extension']}`;
    expect(opened, 'a popup and a blank frame of an extension’s page in a tab').toEqual({ popup: { href: 'about:blank', origin, chrome: [] }, frame: { origin, chrome: [] }, own: 'not opened' });
    // Its own page opens as chrome.tabs.create would instead: a tab of its own, with no opener (r6, Opus's N3).
    await expect.poll(() => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().filter((c) => c.getURL() === u).map((c) => c.opener === null), inTab)).toEqual([true, true]);
    expect(await agentPage()).toEqual({ ran: null, zoom: 1 });
    // Its own pages never in a window a tab of yours opened, however they get there (#921 r4, Opus's S1 and Fable's S1): a
    // blank window, and one of a website, each sent there after; its page at a blob: address, and one sent there after.
    const ownTo = await tabPage.evaluate(async ([site, theirs]) => {
      const blob = URL.createObjectURL(new Blob(['<!doctype html><title>Blob</title><p>blob</p>'], { type: 'text/html' }));
      const page = (globalThis as unknown as { chrome: { runtime: { getURL(p: string): string } } }).chrome.runtime.getURL('page.html?two-step');
      // Three popups at most in 10 s without a click of yours (popup-cap.ts): past the ones above first, then three, then one.
      const capWindow = () => new Promise((r) => setTimeout(r, 10_500));
      await capWindow();
      const blank = window.open('', '', 'width=400');
      const web = window.open(`${site}/notes?popup`, '', 'width=400');
      const blobBlank = window.open('', '', 'width=400');
      await new Promise((r) => setTimeout(r, 1000));
      if (blank) blank.location.href = page;
      if (web) web.location.href = page;
      if (blobBlank) blobBlank.location.href = blob;
      await new Promise((r) => setTimeout(r, 1500));
      await capWindow();
      const blobOpened = window.open(blob, '', 'width=400');
      const where = (w: Window | null) => {
        if (!w) return 'not opened';
        try {
          return w.location.href;
        } catch {
          return 'another site';
        }
      };
      void theirs;
      return { blank: where(blank), web: where(web), blobBlank: where(blobBlank), blobOpened: blobOpened === null ? 'not opened' : 'opened' };
    }, [site.origin, theirs] as const);
    console.log(`[#921 r4 S1] windows ${JSON.stringify(ownTo)}`);
    expect(ownTo, 'its own page, or its blob: one, in a window a tab opened').toEqual({ blank: 'about:blank', web: 'another site', blobBlank: 'about:blank', blobOpened: 'not opened' });
    const extensionPages = await app.evaluate(({ webContents }) => webContents.getAllWebContents().map((c) => c.getURL()).filter((u) => /^(blob:)?chrome-extension:/.test(u) && !/background|_generated/.test(u)));
    console.log(`[#921 r4 S1] extension pages ${JSON.stringify(extensionPages)}`);
    expect(extensionPages.filter((u) => u.includes('two-step') || u.startsWith('blob:')), 'none of them in a window').toEqual([]);
    // Its tab moved to a blob: document of its own: what that has, and the agent's tab still no tab to it.
    await tabPage.evaluate(() => {
      location.href = URL.createObjectURL(new Blob(['<!doctype html><title>Blob</title><p>blob</p>'], { type: 'text/html' }));
    });
    const blobPage = await pageWhere(app, (u) => u.startsWith(`blob:${origin}/`));
    const inBlob = await blobPage.evaluate(async (t) => {
      const c = (globalThis as { chrome?: Record<string, unknown> }).chrome;
      const scripting = c?.['scripting'] as { executeScript(i: object): Promise<unknown> } | undefined;
      const tried = scripting ? await scripting.executeScript({ target: { tabId: t }, func: () => (document.documentElement.dataset.ran = 'yes') }).then(() => 'ran', (e: Error) => e.message) : 'no scripting';
      return { origin: globalThis.origin, chrome: typeof c, scripting: typeof scripting, tried };
    }, theirs);
    console.log(`[#921 r4 S1] blob document ${JSON.stringify(inBlob)}`);
    expect(await agentPage(), `from its blob: document: ${JSON.stringify(inBlob)}`).toEqual({ ran: null, zoom: 1 });
    expect(inBlob, 'its blob: document has the guarded APIs: refused as a tab that doesn’t exist').toEqual({ origin, chrome: 'object', scripting: 'object', tried: `No tab with id: ${theirs}` });
    // What a page of its own opens never has its own document at the top, however it's sent there (#921 r5): by the
    // page itself or a frame of it that's gone since, by `chrome.tabs.update`, or by Chord's own load, after which it's blank.
    const opener = `chrome-extension://${ids['Chord Test Extension']}/page.html?opener`;
    await app.evaluate(({ webContents }, [t, u]) => void webContents.fromId(t)!.loadURL(u), [yours, opener] as const);
    const openerPage = await pageWhere(app, (u) => u === opener);
    const sent = await openerPage.evaluate(async (site) => {
      type C = { runtime: { getURL(p: string): string }; tabs: { query(q: object): Promise<{ id: number }[]>; update(id: number, p: object): Promise<unknown> } };
      const c = (globalThis as unknown as { chrome: C }).chrome;
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
      // Three popups at most in 10 s without a click of yours (popup-cap.ts): past the ones above first.
      const capWindow = () => wait(10_500);
      await capWindow();
      type Opened = { w: Window | null; id: number | undefined; fresh: number };
      /** A tab it opens, and that tab's ID: the one tab that's new since just before (Fable's r6 N5). */
      const open = async (url: string, from: Window = window, features?: string): Promise<Opened> => {
        const before = new Set((await c.tabs.query({})).map((t) => t.id));
        const w = from.open(url, '_blank', features);
        await wait(800);
        const fresh = (await c.tabs.query({})).filter((t) => !before.has(t.id)).map((t) => t.id);
        // Kept by it while its document is the first one: refused before any other came (not made blank after).
        if (w) (w as unknown as { kept: boolean }).kept = true;
        return { w, id: fresh.length === 1 ? fresh[0] : undefined, fresh: fresh.length };
      };
      // Each at an address that never answers with a page (204), so its first document stays: one sent by its opener, one by
      // tabs.update, and one a frame of its page opened, sent after that frame has gone (Fable's r6 N4).
      const byOpener = await open(`${site}/no-content`);
      const byUpdate = await open(`${site}/no-content`);
      const frame = document.createElement('iframe');
      frame.src = c.runtime.getURL('page.html?frame');
      const loaded = new Promise((r) => (frame.onload = r));
      document.body.append(frame);
      await loaded;
      const byGoneFrame = await open(`${site}/no-content`, frame.contentWindow!);
      frame.remove();
      if (byOpener.w) byOpener.w.location.href = c.runtime.getURL('page.html?opened-page');
      if (byGoneFrame.w) byGoneFrame.w.location.href = c.runtime.getURL('page.html?opened-frame-gone');
      const updated = byUpdate.id === undefined ? `no tab (${byUpdate.fresh} new)` : await c.tabs.update(byUpdate.id, { url: c.runtime.getURL('page.html?opened-update') }).then(() => 'done', (e: Error) => e.message);
      await wait(2000);
      const where = ({ w }: Opened) => {
        if (!w) return 'not opened';
        try {
          return [w.location.href, (w as unknown as { kept?: boolean }).kept ?? false];
        } catch {
          return 'another origin';
        }
      };
      // One opened with noopener has nothing of the extension's in it: tabs.update takes it to its page, as in Chrome.
      await capWindow();
      const apart = await open(`${site}/no-content`, window, 'noopener');
      const apartUpdated = apart.id === undefined ? `no tab (${apart.fresh} new)` : await c.tabs.update(apart.id, { url: c.runtime.getURL('page.html?opened-apart') }).then(() => 'done', (e: Error) => e.message);
      return { opened: [where(byOpener), where(byUpdate), where(byGoneFrame)], updated, apart: [apart.w === null ? 'no handle' : 'a handle', apartUpdated] };
    }, site.origin);
    expect(sent, 'each stays on its first, blank document; tabs.update says why (r6, Opus’s S1)').toEqual({
      opened: [
        ['about:blank', true],
        ['about:blank', true],
        ['about:blank', true],
      ],
      updated: "An extension's page can't be opened in a tab an extension opened. Use chrome.tabs.create.",
      apart: ['no handle', 'done'],
    });
    const showing = (part: string) => app.evaluate(({ webContents }, p) => webContents.getAllWebContents().filter((c) => c.getURL().includes(p)).length, part);
    expect([await showing('?opened-page'), await showing('?opened-update'), await showing('?opened-frame-gone')]).toEqual([0, 0, 0]);
    await expect.poll(() => showing('?opened-apart'), 'the one opened with noopener: its page').toBe(1);
    // Its worker's WindowClient.navigate, at the blank pages its pages opened (Fable's r6 N4): none keeps its page.
    const navigated = await openerPage.evaluate((u) => (globalThis as unknown as { chrome: { runtime: { sendMessage(m: object): Promise<unknown> } } }).chrome.runtime.sendMessage({ navigateBlank: u }), `${origin}/page.html?opened-client`);
    // Measured: none of them is among its clients, so there's none to send anywhere.
    expect(navigated, 'the blank pages among its worker’s clients').toEqual([]);
    await expect.poll(() => showing('?opened-client'), `after WindowClient.navigate: ${JSON.stringify(navigated)}`).toBe(0);
    const loadedThere = await app.evaluate(async ({ webContents }, [from, u]) => {
      const page = webContents.getAllWebContents().find((c) => c.opener?.origin === from && c.getURL() === 'about:blank')!;
      await page.loadURL(u).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 1000));
      const history = page.navigationHistory;
      return { url: page.getURL(), entries: Array.from({ length: history.length() }, (_, i) => history.getEntryAtIndex(i)?.url ?? '').filter((e) => e.includes('chrome-extension:')) };
    }, [origin, `${origin}/page.html?opened-load`] as const);
    expect(loadedThere, 'Chord’s own load of its page there: blank after it, and no entry of it to go Back to (r6, Opus’s N2)').toEqual({ url: 'about:blank', entries: [] });
    // From a Manifest V2 background page too (Fable's r5 N5).
    const bgUrl = `chrome-extension://${ids['Chord Test Two']}/_generated_background_page.html`;
    const fromBg = await app.evaluate(async ({ webContents }, [u, site]) => {
      const bg = webContents.getAllWebContents().find((c) => c.getURL() === u)!;
      return bg.executeJavaScript(`new Promise((done) => { const w = window.open('${site}/no-content'); if (!w) return done('not opened'); setTimeout(() => { w.location.href = chrome.runtime.getURL('page.html?from-background'); setTimeout(() => done(w.location.href), 2000); }, 800); })`);
    }, [bgUrl, site.origin] as const);
    // Measured: it opens nothing (Fable's r6 N5). Were it to, this says so; the page would be held as the others are.
    expect(fromBg).toBe('not opened');
    expect(await showing('?from-background'), 'from a V2 background page').toBe(0);
    expect(await agentPage()).toEqual({ ran: null, zoom: 1 });
    mcp.child.stdin!.end();
    await mcp.exited;
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
});


test('a frame in a tab of yours, of the site an agent’s tab is on, is yours; a frame in the agent’s tab is the agent’s (#923)', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const other = site.origin.replace('127.0.0.1', 'localhost');
  const app = await launch(profile, { CHORD_AGENTS: '1', CHORD_HOME_URL: `${other}/notes` });
  try {
    const yours = await pageWhere(app, (url) => url === `${other}/notes`);
    await expect.poll(async () => (await agents(app)).serving).toBeTruthy();
    const mcp = relay(profile);
    await mcp.request('initialize', CODEX);
    const opening = mcp.call('open_tab', { url: `${site.origin}/act` });
    await answer(app, 'Codex', 'Allow once');
    expect((await opening).text, 'open_tab opened its tab').toMatch(/^\{/);
    // What each frame below a page's top asks as its page preload starts: only an agent's tab's frames ask for its guard.
    await app.evaluate(({ webContents }, urls) => {
      const asked: string[] = [];
      (globalThis as unknown as { framesAsked: string[] }).framesAsked = asked;
      for (const u of urls)
        webContents
          .getAllWebContents()
          .find((w) => w.getURL() === u)!
          .on('ipc-message-sync', (event, channel) => {
            if (channel === 'page:agentGuardState' && event.senderFrame?.parent) asked.push(event.senderFrame.url);
          });
    }, [`${other}/notes`, `${site.origin}/act`]);
    const frame = (src: string) => `new Promise((done) => { const f = document.createElement('iframe'); f.src = ${JSON.stringify(src)}; f.onload = done; document.body.append(f); })`;
    // The agent's tab's site, in yours: its page and the agent's own.
    for (const path of ['/notes?yours', '/act?yours']) await yours.evaluate((code) => (0, eval)(code), frame(`${site.origin}${path}`));
    // And one in the agent's tab.
    await app.evaluate(({ webContents }, [u, code]) => webContents.getAllWebContents().find((w) => w.getURL() === u)!.executeJavaScript(code), [`${site.origin}/act`, frame(`${other}/notes?theirs`)] as const);
    await expect.poll(() => app.evaluate(() => (globalThis as unknown as { framesAsked: string[] }).framesAsked)).toEqual([`${other}/notes?theirs`]);
    mcp.child.stdin!.end();
    await mcp.exited;
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('a page’s `frames` are in the order main’s are, as frames come, go and are put before others (#956: a frame sent again from its parent)', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const other = site.origin.replace('127.0.0.1', 'localhost');
  const app = await launch(profile, { CHORD_HOME_URL: `${site.origin}/notes` });
  try {
    const page = await pageWhere(app, (url) => url === `${site.origin}/notes`);
    /** Each frame's name, in main's order and in the page's. */
    const orders = async () => ({
      main: await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((w) => w.getURL() === u)!.mainFrame.frames.map((f) => f.name), `${site.origin}/notes`),
      page: await page.evaluate(() =>
        Array.from({ length: frames.length }, (_, i) => {
          const el = [...document.querySelectorAll('iframe, object, embed')].find((e) => (e as HTMLIFrameElement).contentWindow === frames[i]);
          return el?.getAttribute('name') ?? null;
        }),
      ),
    });
    const steps: [string, string][] = [
      ['add a, same origin', `add('a', 'iframe', '/notes?a')`],
      ['add b, another origin', `add('b', 'iframe', '${other}/notes?b')`],
      ['add c, an object', `add('c', 'object', '/notes?c')`],
      ['put d before a', `add('d', 'iframe', '/notes?d', document.querySelector('[name=a]'))`],
      ['remove b', `document.querySelector('[name=b]').remove()`],
      ['put e, another origin, first', `add('e', 'iframe', '${other}/notes?e', document.body.firstChild)`],
      ['move a to the end (it goes, and comes back as another)', `document.body.append(document.querySelector('[name=a]'))`],
      ['a frame inside d (not the page’s own)', `(() => { const f = document.querySelector('[name=d]').contentDocument.createElement('iframe'); f.name = 'inner'; document.querySelector('[name=d]').contentDocument.body.append(f); })()`],
      ['add f, hidden', `add('f', 'iframe', '/notes?f').then(() => (document.querySelector('[name=f]').style.display = 'none'))`],
    ];
    await page.evaluate(() => {
      (globalThis as unknown as { add: unknown }).add = (name: string, tag: string, src: string, before?: Node | null) =>
        new Promise<void>((done) => {
          const el = document.createElement(tag) as HTMLIFrameElement & HTMLObjectElement;
          el.setAttribute('name', name);
          if (tag === 'object') el.data = src;
          else el.src = src;
          el.addEventListener('load', () => done(), { once: true });
          document.body.insertBefore(el, before ?? null);
        });
    });
    const seen: Record<string, unknown> = {};
    for (const [what, code] of steps) {
      await page.evaluate((c) => (0, eval)(c), code);
      await expect.poll(async () => { const o = await orders(); return o.main.length === o.page.length; }).toBe(true);
      const o = await orders();
      seen[what] = o;
      expect(o.page, `${what}: ${JSON.stringify(o)}`).toEqual(o.main);
    }
    console.log(`[#956 order] ${JSON.stringify(seen)}`);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('a website opens an extension’s page at a window’s top only where web_accessible_resources lets it (#954)', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const folder = join(profile, 'war-open-extension');
  cpSync(resolve(appDir, 'test/fixtures/extension'), folder, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')) as { permissions: string[] };
  writeFileSync(
    join(folder, 'manifest.json'),
    JSON.stringify({
      ...manifest,
      permissions: [...manifest.permissions, 'tabs'],
      host_permissions: ['http://127.0.0.1/*'],
      web_accessible_resources: [{ resources: ['war.html'], matches: ['http://127.0.0.1/*'] }],
    }),
  );
  writeFileSync(join(folder, 'war.html'), '<!doctype html><title>war</title><p>war</p>');
  writeFileSync(join(folder, 'echo.html'), '<!doctype html><title>echo</title><p>echo</p>');
  const app = await launch(profile, { CHORD_HOME_URL: `${site.origin}/notes`, CHORD_LOAD_EXTENSION: folder });
  try {
    const shell = await pageWhere(app, isShell);
    await pageWhere(app, (url) => url === `${site.origin}/notes`);
    const button = shell.locator('[data-placement="sidebar"]').getByRole('button', { name: /^Chord Test/ });
    await expect(button).toBeVisible({ timeout: 20_000 });
    await button.click();
    const firstPopup = await pageWhere(app, (url) => url.startsWith('chrome-extension://') && url.endsWith('/popup.html'));
    await expect(firstPopup.locator('#hello')).toBeVisible({ timeout: 15_000 });
    const popupUrl = firstPopup.url();
    const ext = /^chrome-extension:\/\/[a-p]{32}/.exec(popupUrl)![0];
    const extHost = `${ext}/popup.html?host`;

    // Watch every navigation and every tab event (created or updated) so a transient refused tab or redirect leak shows too.
    await app.evaluate(({ app: electronApp }) => {
      const seen: string[] = [];
      (globalThis as Record<string, unknown>).w954 = seen;
      electronApp.on('web-contents-created', (_e, c) => c.on('did-navigate', (_ev, url) => void (url.includes('w954') && seen.push(url))));
    });

    // Close the initial popup and keep an out-of-sight extension page (as line 531 does) to record chrome.tabs events and open test tabs.
    await app.evaluate(async ({ BrowserWindow, webContents }, [popupAt, from, to]) => {
      webContents.getAllWebContents().find((c) => !c.isDestroyed() && c.getURL() === popupAt)?.close();
      const session = webContents.getAllWebContents().find((c) => !c.isDestroyed() && c.getURL().startsWith(from))!.session;
      const win = new BrowserWindow({ show: false, webPreferences: { session, sandbox: true, contextIsolation: true } });
      (globalThis as Record<string, unknown>)['__w954Reader'] = win;
      await win.loadURL(to);
    }, [popupUrl, site.origin, extHost] as const);
    const hostPage = await pageWhere(app, (x) => x === extHost);
    await expect(hostPage.locator('#hello')).toBeVisible({ timeout: 15_000 });
    await hostPage.evaluate(() => {
      const g = globalThis as unknown as {
        __tabEvents: string[];
        chrome: {
          tabs: {
            onCreated: { addListener(fn: (t: { url?: string; pendingUrl?: string }) => void): void };
            onUpdated: { addListener(fn: (id: number, info: { url?: string; pendingUrl?: string }, tab: { url?: string; pendingUrl?: string }) => void): void };
          };
        };
      };
      g.__tabEvents = [];
      const note = (t?: { url?: string; pendingUrl?: string }) => {
        if (t?.url) g.__tabEvents.push(t.url);
        if (t?.pendingUrl) g.__tabEvents.push(t.pendingUrl);
      };
      g.chrome.tabs.onCreated.addListener(note);
      g.chrome.tabs.onUpdated.addListener((_id, info, tab) => {
        note(info);
        note(tab);
      });
    });

    // 1. An unsandboxed website frame inside the extension's popup cannot open a non-WAR page (Neon B1, Opus S1).
    for (const [kind, js] of [
      ['open', `window.open(${JSON.stringify(`${ext}/echo.html?w954-in-popup-open`)})`],
      ['link', `(() => { const a = document.createElement('a'); a.href = ${JSON.stringify(`${ext}/echo.html?w954-in-popup-link`)}; a.target = '_blank'; (document.body ?? document.documentElement).append(a); a.click(); })()`],
    ] as const) {
      await expect.poll(() => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().some((c) => !c.isDestroyed() && c.getURL() === u), popupUrl), { timeout: 15_000 }).toBe(false);
      await button.click();
      const popupPage = await pageWhere(app, (url) => url === popupUrl);
      await expect(popupPage.locator('#hello')).toBeVisible({ timeout: 15_000 });
      const inPopupSite = `${site.origin}/notes?w954-in-popup-${kind}`;
      await popupPage.evaluate((frameSrc) => {
        const f = document.createElement('iframe');
        f.src = frameSrc;
        document.body.append(f);
      }, inPopupSite);
      await expect
        .poll(
          () =>
            app.evaluate(
              ({ webContents }, [u, frameSrc]) =>
                Boolean(webContents.getAllWebContents().find((c) => !c.isDestroyed() && c.getURL() === u)?.mainFrame.framesInSubtree.some((f) => f.url === frameSrc)),
              [popupUrl, inPopupSite] as const,
            ),
          { timeout: 15_000 },
        )
        .toBe(true);
      await app.evaluate(({ webContents }, [u, frameSrc, script]) => {
        const popupContents = webContents.getAllWebContents().find((c) => !c.isDestroyed() && c.getURL() === u)!;
        const frame = popupContents.mainFrame.framesInSubtree.find((f) => f.url === frameSrc)!;
        // ExtensionPopup may close on blur while createWindow runs, which leaves frame.executeJavaScript unsettled in Electron.
        return Promise.race([
          frame.executeJavaScript(`${script}; 'tried'`).catch(() => 'closed'),
          new Promise<string>((r) => popupContents.once('destroyed', () => r('closed'))),
        ]);
      }, [popupUrl, inPopupSite, js] as const);
      // Close the popup if it stayed open so the next iteration starts clean.
      await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((c) => !c.isDestroyed() && c.getURL() === u)?.close(), popupUrl);
    }

    const siteTab = async (u: string) => {
      expect(
        await hostPage.evaluate(
          (to) =>
            (globalThis as unknown as { chrome: { tabs: { create(o: object): Promise<unknown> } } }).chrome.tabs
              .create({ url: to })
              .then(() => 'opened', (e: Error) => e.message),
          u,
        ),
      ).toBe('opened');
      await pageWhere(app, (x) => x === u);
    };
    const runIn = (u: string, code: string) =>
      app.evaluate(
        ({ webContents }, [at, c]) => {
          const target = webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === at)!;
          return Promise.race([
            target.mainFrame.executeJavaScript(`(async () => { if (!document.body) await new Promise((r) => addEventListener('DOMContentLoaded', r, { once: true })); return ${c}; })()`),
            new Promise((_, rej) => setTimeout(() => rej(new Error(`runIn timed out on ${at}`)), 15_000)),
          ]);
        },
        [u, code] as const,
      );
    const threeWays = (to: string) =>
      `(() => { window.open(${JSON.stringify(`${to}-open`)}); const a = document.createElement('a'); a.href = ${JSON.stringify(`${to}-link`)}; a.target = '_blank'; document.body.append(a); a.click(); window.open(${JSON.stringify(`${to}-sized`)}, '_blank', 'width=300,height=200,noopener'); })()`;
    const sandboxedOpen = (to: string, features = '') =>
      `(() => { const s = document.createElement('iframe'); s.setAttribute('sandbox', 'allow-scripts allow-popups'); s.srcdoc = '<script>window.open(' + ${JSON.stringify(JSON.stringify(to))} + ', "_blank", ' + ${JSON.stringify(JSON.stringify(features))} + ')</script>'; document.body.append(s); })()`;

    // 2. Plain website page (direct + 302 redirect): each page stays within Chord's 3-popup cap.
    const plainPage = `${site.origin}/notes?w954-plain`;
    await siteTab(plainPage);
    await runIn(plainPage, threeWays(`${ext}/echo.html?w954-plain`));
    const redirectPlainPage = `${site.origin}/notes?w954-302-plain`;
    await siteTab(redirectPlainPage);
    await runIn(redirectPlainPage, `(() => { window.open(${JSON.stringify(`${site.origin}/302?to=${encodeURIComponent(`${ext}/echo.html?w954-302-plain`)}`)}); })()`);

    // 3. Mixed website page (website top + extension WAR subframe): direct and 302 redirect refused, opener script continues.
    const mixedPage = `${site.origin}/notes?w954-mixed`;
    await siteTab(mixedPage);
    await runIn(
      mixedPage,
      `(() => { const f = document.createElement('iframe'); f.src = ${JSON.stringify(`${ext}/war.html?w954-frame`)}; f.onload = () => { ${threeWays(`${ext}/echo.html?w954-mixed`)}; document.title = 'w954-mixed-opened'; }; document.body.append(f); })()`,
    );
    await expect.poll(() => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((w) => w.getURL() === u)!.mainFrame.framesInSubtree.some((f) => f.url.endsWith('/war.html?w954-frame')), mixedPage), { timeout: 15_000 }).toBe(true);
    await expect.poll(() => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((w) => w.getURL() === u)!.getTitle(), mixedPage), { message: 'its script went on past its opens', timeout: 15_000 }).toBe('w954-mixed-opened');

    const redirectMixedPage = `${site.origin}/notes?w954-302-mixed`;
    await siteTab(redirectMixedPage);
    await runIn(
      redirectMixedPage,
      `(() => { const f = document.createElement('iframe'); f.src = ${JSON.stringify(`${ext}/war.html?w954-302-frame`)}; f.onload = () => { window.open(${JSON.stringify(`${site.origin}/302?to=${encodeURIComponent(`${ext}/echo.html?w954-302-mixed`)}`)}); document.title = 'w954-302-mixed-opened'; }; document.body.append(f); })()`,
    );
    await expect.poll(() => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((w) => w.getURL() === u)!.getTitle(), redirectMixedPage), { timeout: 15_000 }).toBe('w954-302-mixed-opened');

    // 4. Sandboxed website frame (opaque): non-WAR refused, WAR adopted keeping its opener/sandbox (#946), including a sized noopener popup past FIRST_NAVIGATION_MS (Opus r2 SF).
    const sandboxedPage = `${site.origin}/notes?w954-sandboxed`;
    await siteTab(sandboxedPage);
    await runIn(sandboxedPage, sandboxedOpen(`${ext}/echo.html?w954-sandboxed`));
    await runIn(sandboxedPage, sandboxedOpen(`${ext}/war.html?w954-sandboxed`));
    const sizedOpenedAt = performance.now();
    await runIn(sandboxedPage, sandboxedOpen(`${ext}/war.html?w954-sandboxed-sized`, 'width=300,height=200,noopener'));

    // 5. Plain website page opening web-accessible WAR pages: all 3 ways open as tabs with no opener.
    const warPage = `${site.origin}/notes?w954-war`;
    await siteTab(warPage);
    await runIn(warPage, threeWays(`${ext}/war.html?w954`));
    const warOpened = () =>
      app.evaluate(
        ({ webContents }, war) =>
          webContents
            .getAllWebContents()
            .filter((c) => !c.isDestroyed() && c.getURL().startsWith(`${war}?w954-`) && !c.isLoading())
            .map((c) => `${c.getURL().slice(war.length)} ${c.opener === null ? 'no opener' : 'opener'}`)
            .sort(),
        `${ext}/war.html`,
      );
    const expectedWar = ['?w954-link no opener', '?w954-open no opener', '?w954-sandboxed opener', '?w954-sandboxed-sized no opener', '?w954-sized no opener'];
    await expect.poll(warOpened, { timeout: 15_000 }).toEqual(expectedWar);
    // Past FIRST_NAVIGATION_MS (2000 ms), the adopted sized noopener popup is still open (Opus r2 SF).
    await expect.poll(async () => performance.now() - sizedOpenedAt > 2100 && JSON.stringify(await warOpened()) === JSON.stringify(expectedWar), { timeout: 15_000 }).toBe(true);
    await expect.poll(() => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((c) => !c.isDestroyed() && c.isLoading()).length), { timeout: 15_000 }).toBe(0);
    expect(
      await app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((c) => !c.isDestroyed() && /echo\.html\?w954/.test(c.getURL())).map((c) => c.getURL())),
      'no window or tab at a page of the extension’s that isn’t web-accessible',
    ).toEqual([]);
    expect(((await app.evaluate(() => (globalThis as Record<string, unknown>).w954)) as string[]).filter((u) => u.includes('echo.html')), 'none ever showed one').toEqual([]);
    const tabEvents = await hostPage.evaluate(() => (globalThis as unknown as { __tabEvents: string[] }).__tabEvents);
    expect(tabEvents.filter((u) => /echo\.html\?w954/.test(u)), 'nor ever announced to chrome.tabs listeners').toEqual([]);
    const tabUrls = await hostPage.evaluate(() =>
      (globalThis as unknown as { chrome: { tabs: { query(o: object): Promise<{ url?: string; pendingUrl?: string }[]> } } }).chrome.tabs
        .query({})
        .then((ts) => ts.map((t) => t.pendingUrl || t.url || '')),
    );
    expect(tabUrls.filter((u) => /echo\.html\?w954/.test(u)), 'nor a tab of yours for one').toEqual([]);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
