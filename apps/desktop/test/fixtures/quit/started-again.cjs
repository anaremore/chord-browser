// Chord itself with no Playwright (quit.spec.ts), loaded before its main (electron -r) in every Chord of the test. The first
// one is started again, with a link, and quits at that very moment; whoever comes next says which page it opened, and ends.
/* oxlint-disable typescript/no-require-imports -- Electron loads it as it is, with nothing built. */
const { app, webContents } = require('electron');
const { spawn } = require('node:child_process');
const { appendFileSync, existsSync } = require('node:fs');

const log = process.env.CHORD_AGAIN_LOG;
const say = (what, more = {}) => appendFileSync(log, `${JSON.stringify({ what, pid: process.pid, ...more })}\n`);
const isFirst = !existsSync(log);
const pages = () => webContents.getAllWebContents().filter((c) => !c.isDestroyed() && c.getURL().startsWith('http'));
const loaded = async () => {
  while (!pages().length || pages().some((c) => c.isLoading())) await new Promise((done) => setTimeout(done, 50));
};

void app.whenReady().then(async () => {
  // The second start: Chord is running, so it only tells that one, and ends.
  if (process.env.CHORD_AGAIN_SECOND) return;
  if (!isFirst) {
    await loaded();
    say('the next', { urls: pages().map((c) => c.getURL()) });
    return app.quit();
  }
  say('the first');
  await loaded();
  // Quit first, then Chord hears that it was started: the two cross.
  const heard = app.listeners('second-instance');
  app.removeAllListeners('second-instance');
  app.once('second-instance', (...told) => {
    app.quit();
    for (const hear of heard) hear(...told);
  });
  spawn(process.execPath, [...process.argv.slice(1), process.env.CHORD_AGAIN_URL], { env: { ...process.env, CHORD_AGAIN_SECOND: '1' }, stdio: 'ignore', detached: true }).unref();
});
