// #712's check: what Electron tells main about a link that opens another program. A bare app, hidden windows, not Chord.
const { app, BrowserWindow, shell, session } = require('electron');
const { createServer } = require('node:http');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), cp = require('node:child_process');
const OUT = process.env.PROBE_OUT, SCHEME = 'chordprobe', LOG = path.join(OUT, 'handler.log');
const lines = []; const say = (w, d) => { lines.push(`${w} ${typeof d === 'string' ? d : JSON.stringify(d)}`); fs.appendFileSync(path.join(OUT, 'out.txt'), lines.at(-1) + '\n'); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const within = (p, ms) => Promise.race([p, wait(ms).then(() => { throw new Error(`no answer in ${ms} ms`); })]);
app.setPath('userData', path.join(OUT, 'ud'));
if (process.platform === 'darwin') app.setActivationPolicy('prohibited');
app.on('window-all-closed', () => {});

function register() {
  const node = process.env.PROBE_NODE, script = path.join(OUT, 'handler.cjs');
  fs.writeFileSync(script, `require('fs').appendFileSync(${JSON.stringify(LOG)}, JSON.stringify(process.argv.slice(2)) + '\\n')`);
  fs.writeFileSync(path.join(OUT, 'icon.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
  if (process.platform === 'linux') {
    const dir = path.join(os.homedir(), '.local/share/applications'); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'chordprobe.desktop'), `[Desktop Entry]\nType=Application\nName=Chord Probe\nIcon=${path.join(OUT, 'icon.png')}\nExec=${node} ${script} %u\nMimeType=x-scheme-handler/${SCHEME};\nNoDisplay=true\n`);
    cp.execFileSync('xdg-mime', ['default', 'chordprobe.desktop', `x-scheme-handler/${SCHEME}`]);
  } else if (process.platform === 'win32') {
    const k = `HKCU\\Software\\Classes\\${SCHEME}`; const add = (...a) => cp.execFileSync('reg', ['add', ...a, '/f']);
    add(k, '/ve', '/d', 'URL:Chord Probe'); add(k, '/v', 'URL Protocol', '/d', '');
    add(`${k}\\shell\\open\\command`, '/ve', '/d', `"${node}" "${script}" "%1"`);
  } else {
    const a = path.join(os.homedir(), 'Applications', 'Chord Probe.app');
    fs.mkdirSync(path.join(os.homedir(), 'Applications'), { recursive: true });
    cp.execFileSync('osacompile', ['-o', a, '-e', `on open location u\ndo shell script "printf '%s\\\\n' " & quoted form of u & " >> " & quoted form of ${JSON.stringify(LOG)}\nend open location`]);
    const pl = path.join(a, 'Contents/Info.plist');
    const pb = (c) => cp.execFileSync('/usr/libexec/PlistBuddy', ['-c', c, pl]);
    pb('Add :CFBundleURLTypes array'); pb('Add :CFBundleURLTypes:0 dict'); pb('Add :CFBundleURLTypes:0:CFBundleURLName string probe'); pb('Add :CFBundleURLTypes:0:CFBundleURLSchemes array'); pb(`Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string ${SCHEME}`);
    try { pb('Set :CFBundleIdentifier com.example.chordprobe'); } catch { pb('Add :CFBundleIdentifier string com.example.chordprobe'); }
    cp.execFileSync('codesign', ['--force', '--deep', '-s', '-', a]);
    cp.execFileSync('/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister', ['-f', a]);
  }
}
function unregister() {
  try {
    if (process.platform === 'linux') fs.rmSync(path.join(os.homedir(), '.local/share/applications/chordprobe.desktop'), { force: true });
    else if (process.platform === 'win32') cp.execFileSync('reg', ['delete', `HKCU\\Software\\Classes\\${SCHEME}`, '/f']);
    else cp.execFileSync('/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister', ['-u', path.join(os.homedir(), 'Applications', 'Chord Probe.app')]);
  } catch (e) { say('unregister', String(e)); }
}
const handled = () => { try { return fs.readFileSync(LOG, 'utf8').trim().split('\n'); } catch { return []; } };

async function main() {
  await app.whenReady();
  say('versions', { electron: process.versions.electron, platform: process.platform, arch: process.arch, os: os.release() });
  try { register(); } catch (e) { say('register-failed', String(e.stderr || e)); }
  await wait(1500);
  const pages = {};
  const server = createServer((q, r) => {
    const u = new URL(q.url, 'http://x');
    if (u.pathname === '/to') { r.writeHead(302, { location: u.searchParams.get('u') }); return r.end(); }
    if (u.pathname === '/302') { r.writeHead(302, { location: `${SCHEME}:redirected` }); return r.end(); }
    r.setHeader('content-type', 'text/html'); r.end(pages[u.pathname] ?? '<p>empty');
  });
  await new Promise((d) => server.listen(0, '127.0.0.1', d));
  const port = server.address().port, A = `http://a.localhost:${port}`, B = `http://b.localhost:${port}`;
  const S = SCHEME;
  // [name, page, click the middle?, frame page served at /f on B]

  const G = 'GESTURE ';
  const cases = [
    ['frame, cross-site, with a click', `<iframe src="${B}/f"></iframe>`, G + `location.href='${S}:x1'`, 'x'],
    ['frame, cross-site, a link followed with a click', `<iframe src="${B}/f"></iframe>`, G + `const a=document.createElement('a');a.href='${S}:x2';document.body.append(a);a.click()`, 'x'],
    ['frame, cross-site, top.location with a click', `<iframe src="${B}/f"></iframe>`, G + `top.location.href='${S}:x3'`, 'x'],
    ['frame, cross-site, top.location with no click', `<iframe src="${B}/f"></iframe>`, `try{top.location.href='${S}:x4'}catch(e){String(e)}`, 'x'],
    ['frame, cross-site, window.open with a click', `<iframe src="${B}/f"></iframe>`, G + `window.open('${S}:x5');1`, 'x'],
    ['frame, sandbox=allow-scripts, with a click', `<iframe sandbox="allow-scripts" src="${B}/f"></iframe>`, G + `location.href='${S}:x6'`, 'x'],
    ['frame, sandbox=allow-scripts allow-popups, by itself', `<iframe sandbox="allow-scripts allow-popups" src="${B}/f"></iframe>`, `location.href='${S}:x7'`, 'x'],
    ['frame, sandbox=allow-scripts allow-top-navigation-by-user-activation, with a click', `<iframe sandbox="allow-scripts allow-top-navigation-by-user-activation" src="${B}/f"></iframe>`, G + `location.href='${S}:x8'`, 'x'],
    ['A goes to B, which redirects (302)', `x`, `location.href='${B}/to?u=${S}:r1'`],
    ['A goes to A, which redirects to B, which redirects', `x`, `location.href='${A}/to?u='+encodeURIComponent('${B}/to?u=${S}:r2')`],
    ['a frame from B, its address redirects', `<iframe src="${B}/to?u=${S}:r3"></iframe>`, '1'],
    ['Chord itself loads B, which redirects', `x`, 'LOAD ' + `${B}/to?u=${S}:r4`],
    ['Chord itself loads the link', `x`, 'LOAD ' + `${S}:r5`],
    ['data: page, by itself', `x`, 'LOAD ' + `data:text/html,<script>location.href='${S}:d1'<\/script>`],
    ['two in one go, two kinds', `x`, `location.href='${S}:m1';setTimeout(()=>location.href='mailto:m2',50);1`],
    ['page gone as it asks', `x`, `location.href='${S}:g1';location.href='/other';1`],
  ];
  let n = 0;
  for (const [name, page, click, frame, ms] of cases) {
    const ses = session.fromPartition(`p${n++}`); const ev = [];
    const short = (u) => String(u).replaceAll(`:${port}`, '').slice(0, 130);
    const fr = (f) => { try { return f ? `${short(f.url)} origin=${short(f.origin)} top=${f.parent === null}` : String(f); } catch (e) { return 'gone'; } };
    ses.setPermissionRequestHandler((c, p, cb, d) => {
      ev.push(`REQUEST ${p} page=${short(c?.getURL())} type=${c?.getType()} ${JSON.stringify({ ...d, externalURL: d.externalURL && `${short(d.externalURL)} (${d.externalURL.length})`, requestingUrl: short(d.requestingUrl) })} keys=${Object.keys(d)}`); cb(false); });
    ses.setPermissionCheckHandler((c, p) => { if (p === 'openExternal') ev.push('CHECK openExternal'); return false; });
    const w = new BrowserWindow({ show: false, width: 400, height: 300, webPreferences: { session: ses, sandbox: true, backgroundThrottling: false } });
    const hook = (c, tag) => {
      c.on('will-frame-navigate', (e) => { if (!/^http/.test(e.url)) ev.push(`${tag}will-frame-navigate ${short(e.url)} main=${e.isMainFrame} frame=[${fr(e.frame)}] by=[${fr(e.initiator)}]`); });
      c.on('will-redirect', (e) => ev.push(`${tag}will-redirect ${short(e.url)}`));
      c.on('did-start-navigation', (e) => { if (!/^http/.test(e.url)) ev.push(`${tag}did-start-navigation ${short(e.url)} main=${e.isMainFrame} by=[${fr(e.initiator)}]`); });
      c.on('did-fail-load', (_e, code, desc, u, m) => ev.push(`${tag}did-fail-load ${code} ${desc} ${short(u)} main=${m}`));
      c.setWindowOpenHandler((d) => { ev.push(`${tag}window-open ${short(d.url)} ${d.disposition}`); return { action: 'allow', overrideBrowserWindowOptions: { show: false } }; });
      c.on('did-create-window', (x) => { hook(x.webContents, 'CHILD '); wins.push(x); });
    };
    const wins = []; hook(w.webContents, '');
    pages['/p'] = page; pages['/f'] = frame ?? '';
    await within(w.loadURL(`${A}/p`), 5000).catch((e) => ev.push(`load ${String(e).slice(0, 90)}`));
    await wait(300);
    if (click.startsWith('LOAD ')) await within(w.loadURL(click.slice(5)), 3000).catch((e) => ev.push(`loadURL rejected ${short(e.message)}`));
    else { const f = frame ? w.webContents.mainFrame.frames[0] : w.webContents.mainFrame; const g = click.startsWith(G);
      ev.push('script: ' + await within(f.executeJavaScript(g ? click.slice(G.length) : click, g), 3000).then(short, (e) => short(e.message))); }
    await wait(ms ?? (click ? 1400 : 1300));
    ev.push(`after: page at ${short(w.webContents.getURL())}`);
    say(`CASE ${name}`, '\n    ' + ev.join('\n    '));
    for (const x of [...wins, w]) if (!x.isDestroyed()) x.destroy();
  }

  // Let through: what the program is given, Electron's own way and shell.openExternal's.
  const odd = [`${S}:plain?a=1&b=2`, `${S}:a b"c'd&e|f%20g%22h^i$(j)\`k\`é<z>%PATH%`, `${S}:--flag`, `${S}:long${'y'.repeat(1990)}`, `${S}:long${'y'.repeat(2100)}`, `${S}:long${'y'.repeat(9000)}`, `${S}:long${'y'.repeat(40000)}`];
  for (const u of odd) {
    fs.rmSync(LOG, { force: true }); const t = performance.now();
    const r = await within(shell.openExternal(u), 8000).then(() => 'resolved', (e) => `rejected ${String(e).slice(0, 160)}`); const took = Math.round(performance.now() - t);
    await wait(2500); const got = handled();
    say('OPEN shell', { asked: u.slice(0, 90), length: u.length, r, took, got: got.map((g) => g.slice(0, 150)), gotLength: got.map((g) => g.length) });
  }
  for (const u of odd.slice(0, 5)) {
    fs.rmSync(LOG, { force: true }); const ses = session.fromPartition(`o${n++}`); let ext;
    ses.setPermissionRequestHandler((_c, p, cb, d) => { ext = d.externalURL; cb(true); });
    const w = new BrowserWindow({ show: false, webPreferences: { session: ses } });
    pages['/p'] = `<script>location.href=${JSON.stringify(u).replaceAll('<', '\\u003c')}</script>`;
    await within(w.loadURL(`${A}/p`), 5000).catch(() => {}); await wait(3000);
    say('OPEN callback(true)', { asked: u.slice(0, 90), externalURL: ext?.slice(0, 130), got: handled().map((g) => g.slice(0, 150)), gotLength: handled().map((g) => g.length) }); w.destroy();
  }
  for (const how of ['the page went on', 'the window closed']) {
    fs.rmSync(LOG, { force: true }); const ses = session.fromPartition(`h${n++}`); let answer;
    ses.setPermissionRequestHandler((_c, _p, cb) => { answer = cb; });
    const w = new BrowserWindow({ show: false, webPreferences: { session: ses } });
    pages['/p'] = `<script>location.href='${S}:held'</script>`; await within(w.loadURL(`${A}/p`), 5000).catch(() => {}); await wait(500);
    if (how === 'the page went on') await within(w.loadURL(`${A}/q`), 5000).catch(() => {}); else w.destroy();
    let r = 'never asked'; try { if (answer) { answer(true); r = 'answered'; } } catch (e) { r = String(e); } await wait(2500);
    say('HELD', { how, r, got: handled() }); if (!w.isDestroyed()) w.destroy();
  }
  for (const u of ['nosuchapp712:x']) { const t = performance.now(); say('OPEN none', { u, r: await within(shell.openExternal(u), 8000).then(() => 'resolved', (e) => String(e).slice(0, 200)), took: Math.round(performance.now() - t) }); }
  for (const u of [`${S}:x`, 'nosuchapp712:x', 'mailto:x', 'https://example.com', 'zoommtg:x']) {
    let t = performance.now(); let name; try { name = app.getApplicationNameForProtocol(u); } catch (e) { name = `threw ${e.message}`; } const a = Math.round((performance.now() - t) * 10) / 10;
    t = performance.now(); const info = app.getApplicationInfoForProtocol ? await within(app.getApplicationInfoForProtocol(u), 5000).then((i) => ({ name: i.name, path: i.path, icon: i.icon?.isEmpty() ? 'empty' : i.icon?.getSize() }), (e) => `rejected ${String(e).slice(0, 120)}`) : 'no such function';
    say('WHO', { u, name, ms: a, info, infoMs: Math.round(performance.now() - t) });
  }
  // The app gone after it was found.
  const bad = process.env.PROBE_NODE + '-gone';
  if (process.platform === 'linux') { const f = path.join(os.homedir(), '.local/share/applications/chordprobe.desktop'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/Exec=\S+/, `Exec=${bad}`)); }
  if (process.platform === 'win32') cp.execFileSync('reg', ['add', `HKCU\\Software\\Classes\\${S}\\shell\\open\\command`, '/ve', '/d', `"${bad}" "%1"`, '/f']);
  if (process.platform === 'darwin') fs.rmSync(path.join(os.homedir(), 'Applications', 'Chord Probe.app'), { recursive: true });
  say('GONE', { name: (() => { try { return app.getApplicationNameForProtocol(`${S}:x`); } catch (e) { return String(e); } })(), open: await within(shell.openExternal(`${S}:x`), 8000).then(() => 'resolved', (e) => String(e).slice(0, 200)) });
  unregister(); server.close(); say('DONE', ''); app.exit(0);
}
main().catch((e) => { say('CRASH', String(e.stack)); unregister(); app.exit(1); });
