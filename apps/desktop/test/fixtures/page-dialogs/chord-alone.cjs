// Chord itself with no Playwright (page-dialogs.spec.ts): loaded before its main (electron -r), it drives the app from
// inside. A frame of another site asks, the page takes the frame away, and the page goes on: with nothing on the tab, a
// debugger of Chord's, or DevTools (CHORD_ALONE_WITH). Before #240, answering that question with a debugger there ended
// main (#738).
/* oxlint-disable typescript/no-require-imports -- Electron loads it as it is, with nothing built. */
const { app, BaseWindow, webContents, dialog } = require('electron');
const { execFileSync } = require('node:child_process');
const http = require('node:http');

const withWhat = process.env.CHORD_ALONE_WITH;
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

async function until(what, get, ms = 30_000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(50)) {
    try {
      const value = await get();
      if (value) return value;
    } catch {
      // Not there yet.
    }
  }
  throw new Error(`never: ${what}`);
}

let nativeBoxes = 0;
dialog.showMessageBox = () => {
  nativeBoxes++;
  return Promise.resolve({ response: 0, checkboxChecked: false });
};

const port = Number(process.env.CHORD_ALONE_PORT);
http
  .createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(request.url.startsWith('/frame') ? '<title>Frame</title>' : `<title>Host</title><iframe id=f src="http://localhost:${port}/frame"></iframe>`);
  })
  .listen(port);

const find = (test) => webContents.getAllWebContents().find((c) => !c.isDestroyed() && test(c.getURL()));
const card = () => find((url) => url.startsWith('chord://dialog'));
const cardSays = (words) => card()?.executeJavaScript(`document.querySelector('[role=alertdialog]')?.textContent.includes(${JSON.stringify(words)}) ?? false`);
const cardGone = async () => !card() || card().executeJavaScript(`!document.querySelector('[role=alertdialog]')`);
const pressOk = () =>
  card()?.executeJavaScript(`(() => {
    const ok = [...document.querySelectorAll('button')].find((b) => b.textContent === 'OK');
    if (!ok || ok.getAttribute('aria-disabled') === 'true') return false;
    ok.click();
    return true;
  })()`);

app.whenReady().then(async () => {
  try {
    const page = await until('the page', () => find((url) => url.endsWith('/host')));
    if (process.env.XDG_SESSION_TYPE === 'wayland') {
      BaseWindow.prototype.isFocused = function () {
        return !this.isDestroyed();
      };
      BaseWindow.getFocusedWindow = () => BaseWindow.getAllWindows().find((w) => !w.isDestroyed()) ?? null;
      BaseWindow.getFocusedWindow()?.emit('focus');
    }
    const frame = () => page.mainFrame.frames.find((f) => f.url.includes('localhost'));
    await until('its frame', () => frame() && !page.isLoading());
    if (withWhat === 'a debugger') {
      page.debugger.attach('1.3');
      await page.debugger.sendCommand('Page.enable');
    }
    if (withWhat === 'DevTools') {
      page.openDevTools({ mode: 'detach', activate: false });
      await until('DevTools', () => page.devToolsWebContents && !page.devToolsWebContents.isLoading());
      // Its front end turns Page on a moment after it loads.
      await wait(1500);
    }
    void frame()
      .executeJavaScript('confirm("From the frame")')
      .catch(() => undefined);
    await until('the card', () => cardSays('From the frame'));
    await page.mainFrame.executeJavaScript('document.getElementById("f").remove()');
    await until('the card gone with its frame', cardGone);
    // A script's navigation, with no click: it waits for ever if Chromium still counts the question as open.
    await page.mainFrame.executeJavaScript('setTimeout(() => { location.href = "/host?2"; }, 200); 1');
    await until('the page’s own navigation', () => page.getURL().endsWith('/host?2'));
    await until('the next page’s frame', () => frame() && !page.isLoading());
    const framesOfNextPage = page.mainFrame.framesInSubtree.length;
    const heard = frame().executeJavaScript('confirm("Asked again")');
    await until('the card again', () => cardSays('Asked again'));
    // As a person has it: on screen, so it paints and counts its moment (Playwright says every page is visible).
    await until('the card on screen', () => card().executeJavaScript(`document.visibilityState === 'visible'`));
    // The page is given the keyboard while its script waits (it never says so): the card has it, and a real key answers.
    page.focus();
    await until('the keyboard on the card', () => card().isFocused());
    if (process.env.CHORD_ALONE_KEYS) {
      await until('OK ready', () => card().executeJavaScript(`[...document.querySelectorAll('button')].some((b) => b.textContent === 'OK' && b === document.activeElement && b.getAttribute('aria-disabled') !== 'true')`));
      execFileSync('xdotool', ['key', 'Return']);
    } else await until('OK', pressOk);
    const answered = await Promise.race([heard, wait(5000)]);
    await until('the keyboard back on the page', () => page.isFocused());
    process.stdout.write(`RESULT ${JSON.stringify({ framesOfNextPage, answered, nativeBoxes })}\n`);
    app.exit(0);
  } catch (error) {
    process.stdout.write(`${String(error)}; ${webContents.getAllWebContents().map((c) => c.getURL()).join(' ')}\n`);
    app.exit(3);
  }
});
