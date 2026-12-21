/** Spike for #974: the two rare orders a held frame was traced getting stuck in, many times each, with how often each came and where its frame ended. */
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { appDir, launch } from './agents-shared';

test.describe.configure({ retries: 0 });

const PER_LAUNCH = 300;
const SIZES = [1, 1, 3, 8];

/** `site`: thenSite's; `first`: accessible-redirect-new's; `direct`: accessible-new's. */
type Kind = 'site' | 'first' | 'direct';
interface Tally { tries: number; order: number; stuck: number; stuckInOrder: number; elsewhere: Record<string, number> }

for (const kind of ['site', 'first', 'direct'] as const satisfies readonly Kind[])
  for (const [length, MINUTES] of [['smoke', 1], ['long', 12]] as const) test(`loop ${kind} ${length}: where a held frame ends (#974)`, async () => {
    test.setTimeout((MINUTES + 8) * 60_000);
    const server = createServer((req, res) => {
      const url = new URL(req.url!, 'http://x');
      const wait = Number(url.searchParams.get('d') ?? 0);
      const answer = () => {
        if (url.pathname === '/302') return void res.writeHead(302, { location: url.searchParams.get('to')! }).end();
        res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>site</title><p>site</p>');
      };
      if (wait) setTimeout(answer, wait);
      else answer();
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const site = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const root = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
    const folder = join(root, 'extension');
    cpSync(join(appDir, 'test/fixtures/extension'), folder, { recursive: true });
    const { readFileSync } = await import('node:fs');
    const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')) as Record<string, unknown>;
    manifest.web_accessible_resources = [{ resources: ['outer.html', 'end.html'], matches: ['http://127.0.0.1/*'] }];
    writeFileSync(join(folder, 'manifest.json'), JSON.stringify(manifest));
    writeFileSync(join(folder, 'host.html'), '<!doctype html><p>host</p>');
    writeFileSync(join(folder, 'plain.html'), '<!doctype html><p>plain</p>');
    writeFileSync(join(folder, 'end.html'), '<!doctype html><p>end</p>');
    writeFileSync(join(folder, 'outer.html'), '<!doctype html><html><body><script src="outer.js"></script></body></html>');
    writeFileSync(join(folder, 'outer.js'), "document.body.append(document.createElement('iframe'));");

    const tally: Tally = { tries: 0, order: 0, stuck: 0, stuckInOrder: 0, elsewhere: {} };
    const paths: Record<string, number> = {};
    const orders: Record<string, number> = {};
    const exits: string[] = [];
    let launches = 0;
    const until = Date.now() + MINUTES * 60_000;
    while (Date.now() < until && exits.length < 100) {
      launches++;
      const profile = join(root, `profile-${launches}`);
      mkdirSync(profile);
      const app: ElectronApplication = await launch(profile, { CHORD_HOME_URL: 'about:blank', CHORD_LOAD_EXTENSION: folder });
      const exited = new Promise<string>((done) => app.process().once('exit', (code, signal) => done(`code ${code}, signal ${signal}`)));
      await app.evaluate(async ({ BrowserWindow, webContents, webFrameMain }, [kind, site]) => {
        const g = globalThis as Record<string, unknown>;
        for (let n = 0; n < 600; n++) {
          for (const contents of webContents.getAllWebContents()) {
            const extension = contents.session.extensions.getAllExtensions().find((e) => e.name === 'Chord Test Extension');
            if (!extension) continue;
            const ext = extension.url.replace(/\/$/, '');
            const win = new BrowserWindow({ show: false, webPreferences: { session: contents.session, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, nodeIntegrationInSubFrames: true } });
            if (!(await win.loadURL(`${ext}/host.html`).then(() => true, () => false))) { win.destroy(); break; }
            if (kind !== 'site') await win.loadURL(`${site}/host`);
            // What happened to each frame, in order.
            const events = new Map<number, string[]>();
            g.last = Date.now();
            const note = (id: number | undefined, what: string) => {
              g.last = Date.now();
              if (id === undefined) return;
              if (!events.has(id)) events.set(id, []);
              events.get(id)!.push(what.replace(ext, 'EXT').replace(site, 'SITE').replace(/\?chord-fresh-frame#.*/, '?standin').replace(/(EXT|SITE)(\/[a-z0-9.]+).*/, '$1$2'));
            };
            const w = win.webContents;
            type D = { url: string; isMainFrame: boolean; frame?: { frameTreeNodeId: number } | null; initiator?: unknown };
            const on = (e: string, l: (...a: never[]) => void) => w.on(e as 'did-stop-loading', l as unknown as () => void);
            on('did-start-navigation', (d: D) => { if (!d.isMainFrame) note(d.frame?.frameTreeNodeId, `start ${d.url}${d.initiator ? '' : ' by no one'}`); });
            on('will-frame-navigate', (d: D) => { if (!d.isMainFrame) note(d.frame?.frameTreeNodeId, `will ${d.url}`); });
            on('will-redirect', (d: D) => { if (!d.isMainFrame) note(d.frame?.frameTreeNodeId, `redirect ${d.url}`); });
            const ended = (what: string) => (_e: unknown, url: string, main: boolean, p: number, r: number) => { if (!main) note(webFrameMain.fromId(p, r)?.frameTreeNodeId, `${what} ${url}`); };
            on('did-frame-navigate', (e: unknown, url: string, _c: number, _s: string, main: boolean, p: number, r: number) => ended('commit')(e, url, main, p, r));
            on('did-fail-provisional-load', (e: unknown, _c: number, _d: string, url: string, main: boolean, p: number, r: number) => ended('fail')(e, url, main, p, r));
            g.batch = async (size: number, seed: number) => {
              events.clear();
              const d = [0, 0, 1, 2, 4, 8][seed % 6]!;
              await w.executeJavaScript(
                kind === 'site'
                  ? `for (let i = 0; i < ${size}; i++) { const f = document.createElement('iframe'); f.src = 'plain.html?' + i; document.body.append(f); f.src = '${site}/notes?d=${d}&i=' + i; } 0`
                  : `Promise.all(Array.from({ length: ${size} }, (_, i) => new Promise((done) => {
                      const f = document.createElement('iframe'); f.src = '${ext}/outer.html?' + i; document.body.append(f); let n = 0;
                      const t = () => { try { if (f.contentWindow.frames.length) return void ((f.contentWindow.frames[0].location = ${kind === 'direct' ? `'${ext}/end.html?' + i` : `'${site}/302?d=${d}&to=' + encodeURIComponent('${ext}/end.html?' + i)`}), done()); } catch {} if (++n > 20000) return done(); setTimeout(t, 0); };
                      t();
                    }))).then(() => 0)`,
              );
              for (const end = Date.now() + 6000; Date.now() < end && (w.isLoading() || Date.now() - (g.last as number) < 200); ) await new Promise((done) => setTimeout(done, 20));
              const out = w.mainFrame.framesInSubtree
                .filter((f) => (kind === 'site' ? f.parent === w.mainFrame : f.parent && f.parent.parent === w.mainFrame))
                .map((f) => ({ url: f.url.replace(ext, 'EXT').replace(site, 'SITE').replace(/\?chord-fresh-frame#.*/, '?standin').replace(/(EXT|SITE)(\/[a-z0-9.]+).*/, '$1$2'), events: events.get(f.frameTreeNodeId) ?? [] }));
              await w.executeJavaScript(`document.querySelectorAll('iframe').forEach((f) => f.remove()); 0`);
              return out;
            };
            return;
          }
          await new Promise((done) => setTimeout(done, 50));
        }
        throw new Error('the extension never loaded');
      }, [kind, site] as const);
      let here = 0;
      let batch = 0;
      while (here < PER_LAUNCH && Date.now() < until) {
        const size = SIZES[batch % SIZES.length]!;
        const seed = Math.floor(batch / SIZES.length);
        batch++;
        const said = await Promise.race([
          app.evaluate((_, [size, seed]) => (globalThis as unknown as { batch(a: number, b: number): Promise<{ url: string; events: string[] }[]> }).batch(size, seed), [size, seed] as const).catch((e: Error) => Promise.race([exited, new Promise<string>((done) => setTimeout(() => done(`evaluate: ${e.message.slice(0, 200)}`), 10_000))])),
          exited,
        ]);
        if (typeof said === 'string') {
          exits.push(`launch ${launches}, batch ${batch}: ${said}`);
          break;
        }
        for (const { url, events } of said) {
          here++;
          tally.tries++;
          const came = events.map((e) => e.replace(/^start /, 's ').replace(/^commit /, 'c '));
          const order =
            kind === 'site'
              ? came.some((e, i) => e === 'c SITE/notes' && came[i + 1] === 'c about:blank?standin')
              : came.some((e, i) => /^(will|redirect) EXT\/end/.test(e) && came.slice(i).includes('c about:blank'));
          const stuck = url.startsWith('about:blank');
          if (order) tally.order++;
          if (stuck) tally.stuck++;
          if (stuck && order) tally.stuckInOrder++;
          if (url !== (kind === 'site' ? 'SITE/notes' : 'EXT/end.html')) tally.elsewhere[url] = (tally.elsewhere[url] ?? 0) + 1;
          const key = came.join(' > ');
          orders[key] = (orders[key] ?? 0) + 1;
          if ((stuck && tally.stuck <= 60) || (order && tally.order < 8)) console.log(`[#974 loop] ${kind} ${stuck ? 'STUCK' : 'ok'} at ${url}: ${key}`);
        }
        if (batch % 40 === 0) console.log(`[#974 loop] ${kind} so far ${JSON.stringify(tally)}`);
      }
      const more = await Promise.race([app.evaluate(() => (globalThis as unknown as { paths974?: Record<string, number> }).paths974 ?? {}).catch(() => ({})), exited.then(() => ({}))]);
      for (const [k, n] of Object.entries(more as Record<string, number>)) paths[k] = (paths[k] ?? 0) + n;
      await Promise.race([app.close().catch(() => undefined), exited, new Promise((done) => setTimeout(done, 15_000))]);
    }
    server.close();
    const top = Object.entries(orders).sort((a, b) => b[1] - a[1]).slice(0, 25);
    console.log(`[#974 loop] ${kind} RESULT ${JSON.stringify({ ...tally, launches, exits, paths })}`);
    for (const [key, n] of top) console.log(`[#974 loop] ${kind} order ${n}: ${key}`);
    expect(tally.tries).toBeGreaterThan(0);
    expect(tally.stuck, 'frames left on a blank page').toBe(0);
  });
