// #712's last check: a new tab's link (target=_blank, window.open). A hidden page is let be made, as Chord's createWindow route does, and closed at once after: who does its first navigation say started it, and where does the request come?
const { app, BrowserWindow, WebContentsView, session } = require('electron');
const { createServer } = require('node:http');
const fs = require('node:fs'), path = require('node:path');
const OUT = process.env.PROBE_OUT, S = 'testprogram';
const say = (w) => fs.appendFileSync(path.join(OUT, 'out.txt'), w + '\n');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const within = (p, ms) => Promise.race([p, wait(ms).then(() => { throw new Error(`no answer in ${ms} ms`); })]);
app.setPath('userData', path.join(OUT, 'ud')); app.on('window-all-closed', () => {});
async function main() {
  await app.whenReady(); say(`versions ${process.versions.electron} ${process.platform} ${process.arch}`);
  const pages = {};
  const server = createServer((q, r) => { const u = new URL(q.url, 'http://x'); r.setHeader('content-type', 'text/html; charset=utf-8'); r.end(pages[u.pathname] ?? '<p>empty'); });
  await new Promise((d) => server.listen(0, '127.0.0.1', d));
  const port = server.address().port, A = `http://a.localhost:${port}`, B = `http://b.localhost:${port}`;
  const link = (x = '') => `<a id=a href="${S}:c" target=_blank ${x}>x</a>`, go = 'a.click();1';
  const cases = [
    ['A, target=_blank', link(), '', 'page', go],
    ['A, target=_blank rel=opener', link('rel=opener'), '', 'page', go],
    ['A, target=_blank rel=noreferrer', link('rel=noreferrer'), '', 'page', go],
    ['A, window.open', 'x', '', 'page', `window.open('${S}:c');1`],
    ['A, window.open noopener', 'x', '', 'page', `window.open('${S}:c','_blank','noopener');1`],
    ['A, window.open with a size', 'x', '', 'page', `window.open('${S}:c','n','width=200,height=200');1`],
    ['A, window.open(about:blank), then its location', 'x', '', 'page', `const w=window.open('about:blank');setTimeout(()=>{w.location.href='${S}:c'},100);1`],
    ['a frame of B, target=_blank', `<iframe src="${B}/f"></iframe>`, link(), 'frame', go],
    ['a frame of B, target=_blank rel=noreferrer', `<iframe src="${B}/f"></iframe>`, link('rel=noreferrer'), 'frame', go],
    ['a frame of B, window.open noopener', `<iframe src="${B}/f"></iframe>`, 'x', 'frame', `window.open('${S}:c','_blank','noopener');1`],
    ['a frame of B, and it goes at once', `<iframe src="${B}/f"></iframe><script>addEventListener('message',()=>document.querySelector('iframe').remove())</script>`, link(), 'frame', `a.click();top.postMessage(1,'*');1`],
    ['a sandboxed frame at A (allow-scripts allow-popups)', `<iframe sandbox="allow-scripts allow-popups" src="/f"></iframe>`, link(), 'frame', go],
    ['a sandboxed frame at A (allow-scripts)', `<iframe sandbox="allow-scripts" src="/f"></iframe>`, link(), 'frame', go],
    ['a frame of A, target=_blank', `<iframe src="/f"></iframe>`, link(), 'frame', go],
  ];
  let n = 0;
  for (const how of ['createWindow, closed as it is made', 'createWindow, kept 1 s']) for (const [name, page, frame, where, code] of cases) {
    const ses = session.fromPartition(`p${n++}`), ev = []; let t0 = 0; const at = () => `${String(Math.round(performance.now() - t0)).padStart(5)} ms `;
    const short = (u) => String(u).replaceAll(`:${port}`, '').replaceAll('http://a.localhost', 'A').replaceAll('http://b.localhost', 'B').slice(0, 70);
    const fr = (f) => { try { return f ? `${short(f.origin)}${f.parent ? ' frame' : ' top'}` : String(f); } catch { return 'gone'; } };
    const w = new BrowserWindow({ show: true, width: 420, height: 340, webPreferences: { session: ses, sandbox: true } }); const c = w.webContents; const made = [];
    ses.setPermissionRequestHandler((wc, p, cb, d) => { ev.push(`${at()}REQUEST ${p} for ${wc === c ? 'the page' : made.includes(wc) ? 'the new one' : wc ? 'another' : 'none'} requestingUrl=${short(d.requestingUrl)} main=${d.isMainFrame} url=${short(d.externalURL)}`); cb(false); });
    c.on('did-start-navigation', (e) => e.url.startsWith(S) && ev.push(`${at()}the page: did-start-navigation by=[${fr(e.initiator)}]`));
    c.setWindowOpenHandler((d) => { ev.push(`${at()}handler ${short(d.url)} ${d.disposition} referrer=${short(d.referrer?.url)} features=${d.features}`);
      return { action: 'allow', outlivesOpener: true, overrideBrowserWindowOptions: { show: false, webPreferences: { sandbox: true, session: ses } }, createWindow: (o) => {
        const guest = o.webContents ?? new WebContentsView({ webPreferences: { session: ses, sandbox: true } }).webContents; made.push(guest);
        ev.push(`${at()}createWindow: given a page ${Boolean(o.webContents)}, opener=[${fr(guest.opener)}]`);
        guest.on('did-start-navigation', (e) => ev.push(`${at()}the new one: did-start-navigation ${short(e.url)} by=[${fr(e.initiator)}]`));
        guest.on('will-frame-navigate', (e) => ev.push(`${at()}the new one: will-frame-navigate ${short(e.url)} by=[${fr(e.initiator)}]`));
        guest.once('destroyed', () => ev.push(`${at()}the new one is gone`));
        if (how.includes('as it is made')) setImmediate(() => { if (!guest.isDestroyed()) guest.close(); }); else setTimeout(() => { if (!guest.isDestroyed()) guest.close(); }, 1000);
        return guest; } }; });
    pages['/p'] = page; pages['/f'] = frame; await within(w.loadURL(`${A}/p`), 6000).catch((e) => ev.push(String(e).slice(0, 80))); await wait(350); t0 = performance.now();
    const f = where === 'frame' ? c.mainFrame.frames[0] : c.mainFrame; await within(f.executeJavaScript(code, true), 2500).catch((e) => ev.push(`${at()}script: ${short(e.message)}`));
    await wait(1400); say(`CASE [${how}] ${name}\n    ${ev.join('\n    ')}`); if (!w.isDestroyed()) w.destroy();
  }
  server.close(); say('DONE'); app.exit(0);
}
main().catch((e) => { say('CRASH ' + e.stack); app.exit(1); });
