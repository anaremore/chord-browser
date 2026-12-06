// A bare Electron, with nothing of Chord's (page-dialogs.spec.ts): what Chord's page dialogs rest on, as this Electron has it.
/* oxlint-disable typescript/no-require-imports -- Electron loads it as it is, with nothing built. */
const { app, BaseWindow, WebContentsView, webFrameMain } = require('electron');
const http = require('node:http');

app.enableSandbox();
app.whenReady().then(async () => {
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' });
    const blank = '<title>Blank</title><iframe></iframe><iframe src="about:blank"></iframe><script>globalThis.atScript = blankLoads.length</script>';
    response.end(request.url === '/blank' ? blank : request.url === '/' ? '<title>Top</title><iframe src="/frame"></iframe>' : '<title>Frame</title>');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const window = new BaseWindow({ width: 600, height: 400, show: false });
  const view = new WebContentsView({ webPreferences: { sandbox: true } });
  window.contentView.addChildView(view);
  const page = view.webContents;
  const listeners = { '-run-dialog': page.listenerCount('-run-dialog'), '-cancel-dialogs': page.listenerCount('-cancel-dialogs') };
  const runsInAWorld = typeof page._executeJavaScript;
  const asked = [];
  let onePartAnswer = 'no throw';
  page.removeAllListeners('-run-dialog');
  page.removeAllListeners('-cancel-dialogs');
  page.on('-run-dialog', (info, answer) => {
    asked.push({
      type: info.dialogType,
      message: info.messageText,
      text: info.defaultPromptText,
      origin: info.frame.origin === origin ? 'ours' : info.frame.origin,
      ids: Number.isInteger(info.frame.processId) && Number.isInteger(info.frame.routingId),
      parts: Object.keys(info),
    });
    if (info.messageText !== 'Answered with one part') return answer(true, 'typed');
    // The page never hears: the answer is spent, and the page stays frozen.
    try {
      answer(true);
    } catch (error) {
      onePartAnswer = String(error);
    }
  });
  await page.loadURL(`${origin}/`);
  const run = (frame, code) =>
    Promise.race([
      frame.executeJavaScript(`(() => { try { return String(${code}); } catch (e) { return String(e); } })()`),
      new Promise((done) => setTimeout(() => done('no answer'), 5000)),
    ]);
  const topPromptIs = await run(page.mainFrame, 'prompt');
  const topPrompt = await run(page.mainFrame, 'prompt("At the top", "before")');
  const framePrompt = await run(page.mainFrame.frames[0], 'prompt("In a frame", "before")');
  void page.mainFrame.frames[0].executeJavaScript('confirm("Answered with one part")').catch(() => undefined);
  for (let i = 0; i < 50 && asked.length < 2; i++) await new Promise((done) => setTimeout(done, 100));
  asked.pop();
  // A page closed while it asks: told before it's gone, with its frame still there to be answered.
  const other = new WebContentsView({ webPreferences: { sandbox: true } }).webContents;
  let open;
  other.removeAllListeners('-run-dialog');
  other.on('-run-dialog', (info) => (open = { processId: info.frame.processId, routingId: info.frame.routingId }));
  let closing = 'never told';
  other.once('close', () => (closing = webFrameMain.fromId(open.processId, open.routingId) ? 'told, its frame there' : 'told, its frame gone'));
  await other.loadURL(`${origin}/frame`);
  void other.executeJavaScript('confirm("Closing")').catch(() => undefined);
  for (let i = 0; i < 50 && !open; i++) await new Promise((done) => setTimeout(done, 100));
  await new Promise((done) => {
    other.once('destroyed', done);
    other.close();
  });
  // With preloads in every frame (#922): Electron refuses prompt() in a frame too; a world of Chord's own keeps Chromium's,
  // which answers before the call returns (page-prompt.ts).
  const window2 = new BaseWindow({ width: 600, height: 400, show: false });
  const everyFrame = new WebContentsView({ webPreferences: { sandbox: true, nodeIntegrationInSubFrames: true, preload: require('node:path').join(__dirname, 'bare-preload.cjs') } });
  window2.contentView.addChildView(everyFrame);
  const worldAsked = [];
  everyFrame.webContents.removeAllListeners('-run-dialog');
  everyFrame.webContents.on('-run-dialog', (info, answer) => {
    worldAsked.push(`${info.messageText} ${info.frame === everyFrame.webContents.mainFrame ? 'top' : 'frame'}`);
    answer(true, 'typed');
  });
  await everyFrame.webContents.loadURL(`${origin}/`);
  const withPreloads = {
    framePrompt: await run(everyFrame.webContents.mainFrame.frames[0], 'prompt("In a frame", "before")'),
    worldPrompt: await run(everyFrame.webContents.mainFrame.frames[0], 'worldPrompt("From the world")'),
    asked: worldAsked.slice(),
    electronsCame: await run(everyFrame.webContents.mainFrame.frames[0], 'electronsCame'),
  };
  await everyFrame.webContents.loadURL(`${origin}/blank`);
  const blankTop = everyFrame.webContents.mainFrame;
  const blankFrames = {
    preload: await run(blankTop, 'typeof frames[0].worldPrompt'),
    prompt: await run(blankTop, 'frames[0].prompt("Blank")'),
    loadsBeforeTheNextScript: await run(blankTop, 'atScript'),
    loads: await run(blankTop, 'JSON.stringify(blankLoads)'),
    madeByAScript: await run(blankTop, '(() => { const n = blankLoads.length; document.body.append(document.createElement("iframe")); return blankLoads.length - n; })()'),
    worldPrompt: await run(blankTop, 'worldPromptAt([0], "From the world, for a blank frame")'),
    asked: worldAsked.slice(1),
  };
  process.stdout.write(`RESULT ${JSON.stringify({ listeners, runsInAWorld, topPrompt, topPromptIs, framePrompt, asked, onePartAnswer, closing, withPreloads, blankFrames })}\n`);
  app.exit(0);
});
