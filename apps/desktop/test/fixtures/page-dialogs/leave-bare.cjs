// A bare Electron, with nothing of Chord's (leave-page.spec.ts): what asking a page before it closes rests on (#144, leave-guard.ts).
/* oxlint-disable typescript/no-require-imports -- Electron loads it as it is, with nothing built. */
const { app, BaseWindow, BrowserWindow, WebContentsView } = require('electron');
const http = require('node:http');

const MINDS = `addEventListener('beforeunload', (e) => e.preventDefault());`;
const PAGES = {
  '/plain': '<title>Plain</title>',
  '/minds': `<title>Minds</title><script>${MINDS}</script>`,
  '/free': `<title>Free</title><script>addEventListener('beforeunload', () => {});</script>`,
  '/framed': '<title>Framed</title><iframe src="/minds"></iframe>',
  '/hung': `<title>Hung</title><script>${MINDS}</script>`,
};
const WORLD = 4460;
const LISTEN = `addEventListener('beforeunload', globalThis.chordAsks ??= () => {}); 1`;
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

app.enableSandbox();
app.whenReady().then(async () => {
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(PAGES[request.url] ?? '');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const window = new BaseWindow({ width: 600, height: 400, show: false });
  const inTab = () => {
    const view = new WebContentsView({ webPreferences: { sandbox: true } });
    window.contentView.addChildView(view);
    return view.webContents;
  };
  const inPopup = () => new BrowserWindow({ show: false, webPreferences: { sandbox: true } }).webContents;

  /** Asked as Chord asks: what it says, and whether it's still there, and asked again. */
  const probe = async (path, make = inTab) => {
    const page = make();
    await page.loadURL(`${origin}${path}`);
    // Chromium asks only a page that's been used.
    await page.executeJavaScript('1', true);
    const unload = [];
    page.on('will-prevent-unload', () => unload.push('asked'));
    if (path === '/hung') {
      void page.executeJavaScript('for (;;);').catch(() => undefined);
      await wait(300);
    } else await page._executeJavaScript(WORLD, [{ code: LISTEN }], false);
    const ask = () =>
      new Promise((done) => {
        const from = Date.now();
        page.once('-before-unload-fired', (event, proceed) => {
          event.preventDefault();
          done({ minds: !proceed, ms: Date.now() - from });
        });
        page.once('destroyed', () => done({ minds: 'closed' }));
        page.close({ waitForBeforeUnload: true });
      });
    const first = await ask();
    await wait(50);
    const there = !page.isDestroyed();
    const second = path === '/hung' || !there ? first : await ask();
    return { minds: [first.minds, second.minds], there, unload: unload.length, slow: first.ms > 300 };
  };
  const results = {};
  for (const path of Object.keys(PAGES)) results[path] = await probe(path);
  results.popup = await probe('/minds', inPopup);
  // With no listener at all, that call closes the page: why Chord adds one that does nothing.
  const bare = inTab();
  await bare.loadURL(`${origin}/plain`);
  const closed = new Promise((done) => bare.once('destroyed', () => done('closed')));
  bare.on('-before-unload-fired', (event) => event.preventDefault());
  bare.close({ waitForBeforeUnload: true });
  results.noListener = await Promise.race([closed, wait(1500).then(() => 'still there')]);
  // A load the page minds: kept, unless \`will-prevent-unload\` is prevented.
  const going = inTab();
  await going.loadURL(`${origin}/minds`);
  await going.executeJavaScript('1', true);
  await going.loadURL(`${origin}/plain`).catch(() => undefined);
  const kept = going.getTitle();
  await wait(200);
  going.once('will-prevent-unload', (event) => event.preventDefault());
  await going.loadURL(`${origin}/plain`).catch(() => undefined);
  await wait(500);
  results.going = [kept, going.getTitle()];
  process.stdout.write(`RESULT ${JSON.stringify(results)}\n`);
  app.exit(0);
});
