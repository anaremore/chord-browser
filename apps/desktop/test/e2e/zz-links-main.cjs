// #712's third check (S2 of the design review): each way in, its events, in order, with the frame; and whose click main can know of. Windows shown: real input needs it.
const { app, BrowserWindow, session } = require('electron');
const { createServer } = require('node:http');
const fs = require('node:fs'), path = require('node:path');
const OUT = process.env.PROBE_OUT, S = 'chordprobe';
const say = (w) => fs.appendFileSync(path.join(OUT, 'out.txt'), w + '\n');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const within = (p, ms) => Promise.race([p, wait(ms).then(() => { throw new Error(`no answer in ${ms} ms`); })]);
app.setPath('userData', path.join(OUT, 'ud'));
app.on('window-all-closed', () => {});
async function main() {
  await app.whenReady(); say(`versions ${process.versions.electron} ${process.platform} ${process.arch}`);
  const pages = {};
  const server = createServer((q, r) => { const u = new URL(q.url, 'http://x');
    if (u.pathname === '/to') { r.writeHead(302, { location: u.searchParams.get('u') }); return r.end(); }
    r.setHeader('content-type', 'text/html; charset=utf-8'); r.end(pages[u.pathname] ?? '<p>empty'); });
  await new Promise((d) => server.listen(0, '127.0.0.1', d));
  const port = server.address().port, A = `http://a.localhost:${port}`, B = `http://b.localhost:${port}`;
  const full = 'style="position:fixed;inset:0;width:100%;height:100%;border:0"';
  const L = (u, x = '') => `<a ${full.replace('border:0', 'display:block;background:#eee')} ${x} href="${u}">x</a>`;
  const F = (src, x = '') => `<iframe ${full} ${x} src="${src}"></iframe>`;
  // [name, A's page, the frame's page, input: click | key | '' , ms]
const T = `<a style="position:fixed;inset:0" href="#">x</a>`;
  // [name, A's page, B's page, what's done]
  const cases = [
    ['(first window, not a case)', T, '', 'click'],
    ['a link, a click', L(`${S}:c`), '', 'click'],
    ['a link, Enter', L(`${S}:c`, 'id=a') + '<script>a.focus()</script>', '', 'key'],
    ['a frame of B sends the top page, with a click', F(`${B}/f`), '', async (c) => c.mainFrame.frames[0].executeJavaScript(`top.location.href='${S}:c';1`, true)],
    ['the same, and the page removes the frame at once', F(`${B}/f`) + `<script>addEventListener('message',()=>document.querySelector('iframe').remove())</script>`, '', async (c) => c.mainFrame.frames[0].executeJavaScript(`top.location.href='${S}:c';top.postMessage(1,'*');1`, true)],
    ['a frame of B inside a frame of B: it sends the top page, and B removes it at once', F(`${B}/f`), `<iframe src="/g"></iframe>`, async (c) => { const f = c.mainFrame.frames[0]; await f.executeJavaScript(`addEventListener('message',()=>document.querySelector('iframe').remove());1`); return f.frames[0].executeJavaScript(`top.location.href='${S}:c';parent.postMessage(1,'*');1`, true); }],
    ['the same, removed in the same script', F(`${B}/f`), `<iframe src="/g"></iframe>`, async (c) => c.mainFrame.frames[0].executeJavaScript(`const g=document.querySelector('iframe');g.contentWindow.top.location.href='${S}:c';g.remove();1`, true)],
    ['another tab (B, which opened this one) sets its location', 'x', '', 'opener'],
    ['the same, and B closes itself at once', 'x', '', 'openerclose'],
  ];
  let n = 0;
  for (const [name, page, frame, input, ms] of cases) {
    const ses = session.fromPartition(`p${n++}`); const ev = []; const t0 = { at: 0 };
    const at = () => `${String(Math.round(performance.now() - t0.at)).padStart(5)} ms `;
    const short = (u) => String(u).replaceAll(`:${port}`, '').replaceAll('http://a.localhost', 'A').replaceAll('http://b.localhost', 'B').slice(0, 70);
    const ids = new Map(); const fr = (f) => { try { if (!f) return String(f); const k = `${f.processId}/${f.frameTreeNodeId}`; if (!ids.has(k)) ids.set(k, ids.size); return `#${ids.get(k)} ${short(f.origin)}${f.parent ? ' frame' : ' top'}`; } catch { return 'gone'; } };
    const w = new BrowserWindow({ show: true, width: 420, height: 340, x: 20, y: 20, webPreferences: { session: ses, sandbox: true, backgroundThrottling: false } });
    const c = w.webContents; const inter = (u) => /^(chordprobe|mailto):|\/to\?/.test(u);
    ses.setPermissionRequestHandler((_c, p, cb, d) => { ev.push(`${at()}REQUEST ${p} url=${short(d.externalURL)} requestingUrl=${short(d.requestingUrl)} main=${d.isMainFrame} focused=[${fr(c.focusedFrame)}]`); cb(false); });
    c.on('did-start-navigation', (e) => inter(e.url) && ev.push(`${at()}did-start-navigation ${short(e.url)} frame=[${fr(e.frame)}] by=[${fr(e.initiator)}]`));
    c.on('will-frame-navigate', (e) => inter(e.url) && ev.push(`${at()}will-frame-navigate ${short(e.url)} frame=[${fr(e.frame)}] by=[${fr(e.initiator)}]`));
    c.on('will-navigate', (e) => inter(e.url) && ev.push(`${at()}will-navigate ${short(e.url)}`));
    c.on('will-redirect', (e) => inter(e.url) && ev.push(`${at()}will-redirect ${short(e.url)} frame=[${fr(e.frame)}] by=[${fr(e.initiator)}]`));
    c.on('did-frame-navigate', (_e, u, _s, _t, m) => t0.on && ev.push(`${at()}did-frame-navigate ${short(u)} main=${m}`));
    c.on('did-fail-load', (_e, code, _d, u, m) => ev.push(`${at()}did-fail-load ${code} ${short(u)} main=${m}`));
    c.on('did-fail-provisional-load', (_e, code, _d, u, m) => ev.push(`${at()}did-fail-provisional-load ${code} ${short(u)} main=${m}`));
    c.on('input-event', (_e, i) => /mouseDown|mouseUp|rawKeyDown|keyDown/.test(i.type) && ev.push(`${at()}heard input-event ${i.type}`));
    c.on('before-mouse-event', (_e, i) => /mouseDown|mouseUp/.test(i.type) && ev.push(`${at()}heard before-mouse-event ${i.type} focused=[${fr(c.focusedFrame)}]`));
    c.on('before-input-event', (_e, i) => i.type === 'keyDown' && ev.push(`${at()}heard before-input-event ${i.key} focused=[${fr(c.focusedFrame)}]`));
    pages['/g'] = 'g'; pages['/p'] = page; pages['/f'] = frame; t0.at = performance.now();
    await within(w.loadURL(`${A}/p`), 6000).catch((e) => ev.push(`load ${String(e).slice(0, 80)}`));
    if (typeof input === 'function') { await wait(700); t0.on = true; ev.push(`${at()}-- script: ${await within(input(c), 3000).catch((e) => short(e.message))}`); }
    else if (input.startsWith?.('opener')) {
      // B's own window opens A's, keeps it, then sends it off.
      const o = new BrowserWindow({ show: true, width: 300, height: 200, x: 460, y: 20, webPreferences: { session: ses, sandbox: true } }); let kid;
      o.webContents.setWindowOpenHandler(() => ({ action: 'allow' })); o.webContents.on('did-create-window', (k) => { kid = k; });
      ids.clear(); await within(o.loadURL(`${B}/f`), 4000); await o.webContents.executeJavaScript(`window.w=window.open('${A}/p','k','width=200,height=200');1`, true); await wait(900);
      const k = kid.webContents; for (const name of ['did-start-navigation', 'will-frame-navigate', 'will-redirect']) k.on(name, (e) => inter(e.url) && ev.push(`${at()}IN THE OTHER TAB ${name} ${short(e.url)} frame=[${fr(e.frame)}] by=[${fr(e.initiator)}]`));
      ses.setPermissionRequestHandler((wc, p, cb, d) => { ev.push(`${at()}REQUEST ${p} from=${wc === k ? 'the tab sent off' : wc === o.webContents ? 'the tab that did it' : 'another'} url=${short(d.externalURL)} requestingUrl=${short(d.requestingUrl)} main=${d.isMainFrame}`); cb(false); });
      ev.push(`${at()}-- script: ${await within(o.webContents.executeJavaScript(`window.w.location.href='${S}:c';${input === 'openerclose' ? 'window.close();' : ''}1`, true), 2500).catch((e) => short(e.message))}`);
      await wait(900); for (const x of [kid, o]) if (!x.isDestroyed()) x.destroy();
    } else if (input) {
      await wait(700); t0.on = true; w.focus(); c.focus(); await wait(150); ev.push(`${at()}-- input`);
      const click = async () => { for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) { c.sendInputEvent({ type, x: 150, y: 120, button: 'left', clickCount: 1 }); await wait(40); } };
      if (input === 'click') await click();
      if (input === 'key') for (const type of ['rawKeyDown', 'char', 'keyUp']) c.sendInputEvent({ type, keyCode: 'Enter' });
      if (input === 'clickthenkey') { pages.x = 1; await c.mainFrame.frames[0]?.executeJavaScript('a.onclick=(e)=>{if(e.detail)e.preventDefault()};1').catch(() => {}); await click(); await wait(200); ev.push(`${at()}-- key`); for (const type of ['rawKeyDown', 'char', 'keyUp']) c.sendInputEvent({ type, keyCode: 'Enter' }); }
    }
    await wait(ms ?? 1300);
    // Whose click it was, as the engine has it (a page can put another answer there: its own world).
    for (const f of [c.mainFrame, ...c.mainFrame.frames]) { const a = await within(f.executeJavaScript('JSON.stringify([navigator.userActivation.isActive, navigator.userActivation.hasBeenActive])'), 1500).catch(() => 'no answer'); ev.push(`       activation [${fr(f)}] active, ever = ${a}`); }
    say(`CASE ${name}\n    ${ev.join('\n    ')}`); if (!w.isDestroyed()) w.destroy();
  }
  server.close(); say('DONE'); app.exit(0);
}
main().catch((e) => { say('CRASH ' + e.stack); app.exit(1); });
