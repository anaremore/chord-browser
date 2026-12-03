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
  const cases = [
    ['a link, a click', L(`${S}:c`), '', 'click'],
    ['a link, Enter', L(`${S}:c`, 'id=a') + '<script>a.focus()</script>', '', 'key'],
    ['a script at load', `<script>location.href='${S}:c'</script>`, '', ''],
    ['a script, location.replace', `<script>location.replace('${S}:c')</script>`, '', ''],
    ['a form', `<form action="${S}:c"><input name=q></form><script>document.forms[0].submit()</script>`, '', ''],
    ['meta refresh', `<meta http-equiv=refresh content="0;url=${S}:c">`, '', ''],
    ['a frame of the page, its src', `<iframe src="${S}:c"></iframe>`, '', ''],
    ['a frame of the page, src set by a script later', `<iframe id=f></iframe><script>setTimeout(()=>{f.src='${S}:c'},200)</script>`, '', ''],
    ['a named frame of B, sent there by A', `<iframe name=n src="${B}/f"></iframe><script>setTimeout(()=>window.open('${S}:c','n'),400)</script>`, '', ''],
    ['a frame of B, itself, no input', F(`${B}/f`), `<script>location.href='${S}:c'</script>`, ''],
    ['a frame of B, a link, a click in it', F(`${B}/f`), L(`${S}:c`), 'click'],
    ['a frame of B, a link, Enter in it', F(`${B}/f`), L(`${S}:c`, 'id=a') + '<script>a.focus()</script>', 'clickthenkey'],
    ['a frame of B, a link with target=_top, a click', F(`${B}/f`), L(`${S}:c`, 'target=_top'), 'click'],
    ['a frame of B, top.location, a click', F(`${B}/f`), `<body style="height:100vh" onclick="top.location.href='${S}:c'">x`, 'click'],
    ['a small frame of B retries, the click is on A', `<body style="height:100vh"><iframe style="position:fixed;left:350px;top:250px;width:20px;height:20px" src="${B}/f"></iframe>`, `<script>setInterval(()=>{window.focus();location.href='${S}:c'},150)</script>`, 'click'],
    ['a link to B, which redirects, a click', L(`${B}/to?u=${S}:c`), '', 'click'],
    ['a link to B, whose page asks at load, a click on A', L(`${B}/f`), `<script>location.href='${S}:c'</script>`, 'click', 2500],
    ['a frame of B whose address redirects', F(`${B}/to?u=${S}:c`), '', ''],
    ['a frame of B that goes to its own redirect, a click', F(`${B}/f`), L(`/to?u=${S}:c`), 'click'],
    ['a sandboxed frame at the page\'s own address (allow-scripts allow-popups)', F(`${A}/f`, 'sandbox="allow-scripts allow-popups"'), `<script>location.href='${S}:c'</script>`, ''],
    ['an about:blank frame, written by A', `<iframe id=f></iframe><script>const s=f.contentDocument.createElement('script');s.textContent="location.href='${S}:c'";f.contentDocument.body.append(s)</script>`, '', ''],
    ['a page that goes on as it asks', `<script>location.href='${S}:c';setTimeout(()=>location.href='/other',0)</script>`, '', ''],
    ['two kinds at once', `<script>location.href='${S}:c';setTimeout(()=>location.href='mailto:d',0)</script>`, '', ''],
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
    pages['/p'] = page; pages['/f'] = frame; t0.at = performance.now();
    await within(w.loadURL(`${A}/p`), 6000).catch((e) => ev.push(`load ${String(e).slice(0, 80)}`));
    if (input) {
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
