/** #978: an extension's page sends its frame to a page of its own while the frame's about:srcdoc is still on its way: Chord runs on. */
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { appDir, launch } from './agents-shared';

// Every try counts once: no retry on CI. (Main's exits are counted here, so not failOnMainErrors, which would only say one.)
test.describe.configure({ retries: 0 });

const GAPS = Array.from({ length: 16 }, (_, ms) => ms);
const ROUNDS = 100;
/** Past this many exits, the rate is known. */
const MOST_EXITS = 150;

/** The stack of the newest crash report macOS wrote since `since`, if it has. */
async function crashStack(since: number): Promise<string | undefined> {
  if (process.platform !== 'darwin') return undefined;
  const folder = join(homedir(), 'Library/Logs/DiagnosticReports');
  for (let n = 0; n < 40; n++) {
    let names: string[] = [];
    try {
      names = readdirSync(folder).filter((f) => f.endsWith('.ips'));
    } catch {
      // None written yet.
    }
    for (const name of names) {
      try {
        const [, ...body] = readFileSync(join(folder, name), 'utf8').split('\n');
        const report = JSON.parse(body.join('\n')) as {
          captureTime: string;
          faultingThread: number;
          exception: unknown;
          usedImages: { name?: string; uuid?: string }[];
          threads: { frames: { imageOffset: number; imageIndex: number; symbol?: string; symbolLocation?: number }[] }[];
        };
        if (Date.parse(report.captureTime.replace(/^(\S+) (\S+) ([+-]\d\d)(\d\d)$/, '$1T$2$3:$4')) < since) continue;
        const frames = report.threads[report.faultingThread]!.frames.slice(0, 45);
        const line = (f: (typeof frames)[number]) => `${report.usedImages[f.imageIndex]?.name ?? '?'} +0x${f.imageOffset.toString(16)} ${f.symbol ?? ''}${f.symbol ? ` +${f.symbolLocation}` : ''}`;
        return [name, JSON.stringify(report.exception), JSON.stringify(report.usedImages[frames[0]!.imageIndex]), ...frames.map(line)].join('\n');
      } catch {
        // Not whole yet.
      }
    }
    await new Promise((done) => setTimeout(done, 500));
  }
  return undefined;
}

test('an extension’s frame sent to its own page as its about:srcdoc is on its way: Chord runs on (#978)', async () => {
  test.setTimeout(80 * 60_000);
  const root = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const folder = join(root, 'extension');
  cpSync(join(appDir, 'test/fixtures/extension'), folder, { recursive: true });
  writeFileSync(join(folder, 'echo.html'), '<!doctype html><html><body>echo</body></html>');
  writeFileSync(join(folder, 'srcdoc.html'), '<!doctype html><html><body><script src="srcdoc.js"></script></body></html>');
  writeFileSync(
    join(folder, 'srcdoc.js'),
    `const turn = () => new Promise((done) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); done(); }; c.port2.postMessage(0); });
window.once = async (gap) => {
  const f = document.createElement('iframe');
  f.srcdoc = '<p>x</p>';
  document.body.append(f);
  const from = performance.now();
  while (performance.now() - from < gap) await turn();
  // Its first window's document still (about:blank): its about:srcdoc hasn't come.
  const onItsWay = f.contentDocument.URL !== 'about:srcdoc';
  f.contentWindow.location.href = 'echo.html?' + gap;
  let at = '';
  for (const until = performance.now() + 5000; performance.now() < until; ) {
    try { at = f.contentWindow.location.href; } catch { at = 'another origin'; }
    if (at.endsWith('/echo.html?' + gap) && f.contentDocument.readyState === 'complete') break;
    await new Promise((done) => setTimeout(done, 5));
  }
  f.remove();
  return { onItsWay, at: at.replace(/^chrome-extension:\\/\\/[a-p]+/, '') };
};`,
  );

  const by = GAPS.map((gap) => ({ gap, tries: 0, onItsWay: 0, exits: 0 }));
  const elsewhere: Record<string, number> = {};
  const exits: string[] = [];
  let tries = 0;
  let launches = 0;
  let app: ElectronApplication | undefined;
  let page = '';
  let exited: Promise<string> | undefined;
  const start = async () => {
    launches++;
    const profile = join(root, `profile-${launches}`);
    mkdirSync(profile);
    const started = await launch(profile, { CHORD_HOME_URL: 'about:blank', CHORD_LOAD_EXTENSION: folder });
    app = started;
    const child = started.process();
    exited = new Promise((done) => child.once('exit', (code, signal) => done(`code ${code}, signal ${signal}`)));
    page = await started.evaluate(async ({ BrowserWindow, webContents }) => {
      for (let n = 0; n < 600; n++) {
        for (const contents of webContents.getAllWebContents()) {
          const extension = contents.session.extensions.getAllExtensions().find((e) => e.name === 'Chord Test Extension');
          if (!extension) continue;
          // As tabs are made.
          const win = new BrowserWindow({ show: false, webPreferences: { session: contents.session, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, nodeIntegrationInSubFrames: true } });
          const url = `${extension.url.replace(/\/$/, '')}/srcdoc.html`;
          // Listed a moment before its pages can load.
          const loaded = await win.loadURL(url).then(() => true, () => false);
          if (loaded) return url;
          win.destroy();
          break;
        }
        await new Promise((done) => setTimeout(done, 50));
      }
      throw new Error('the extension never loaded');
    });
  };
  for (let round = 0; round < ROUNDS && exits.length < MOST_EXITS; round++) {
    for (const row of by) {
      if (!app) await start();
      const since = Date.now() - 2000;
      row.tries++;
      tries++;
      const said = await Promise.race([
        app!
          .evaluate(
            ({ webContents }, [url, gap]) => webContents.getAllWebContents().find((c) => c.getURL() === url)!.executeJavaScript(`once(${gap})`) as Promise<{ onItsWay: boolean; at: string }>,
            [page, row.gap] as const,
          )
          .catch(async (error: Error) => {
            const end = await Promise.race([exited!, new Promise<undefined>((done) => setTimeout(done, 10_000))]);
            if (end === undefined) throw error;
            return end;
          }),
        exited!,
      ]);
      if (typeof said === 'string') {
        row.exits++;
        exits.push(`try ${tries}, launch ${launches}, gap ${row.gap} ms: ${said}`);
        console.log(`[#978] exit: ${exits.at(-1)}`);
        if (exits.length <= 3) console.log(`[#978] stack: ${(await crashStack(since)) ?? 'none'}`);
        app = undefined;
        continue;
      }
      if (said.onItsWay) row.onItsWay++;
      if (said.at !== `/echo.html?${row.gap}`) elsewhere[said.at] = (elsewhere[said.at] ?? 0) + 1;
    }
  }
  await app?.close();
  console.log(`[#978] ${JSON.stringify({ tries, launches, exits: exits.length, elsewhere, by })}`);
  expect(exits, 'main’s exits').toEqual([]);
  expect(elsewhere, 'frames that ended elsewhere').toEqual({});
});
