// CI-only measurement for #939 (a spike branch, never merged): how long main's close of a deep page takes.
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';

const appDir = resolve(import.meta.dirname, '../..');
const RUNS = 20;

const sends = (tag: string, extra = '') => {
  const b = (e: string) => `navigator.sendBeacon('/sent?${tag}&e=${e}', 'x')`;
  return (
    `addEventListener('pagehide', () => { fetch('/sent?${tag}&e=ph-fetch', { method: 'POST', body: 'x', keepalive: true }).catch(() => {}); ${b('ph-beacon')}; });` +
    `addEventListener('unload', () => ${b('unload')});` +
    `addEventListener('beforeunload', () => ${b('bu')});` +
    `addEventListener('visibilitychange', () => ${b('vis')});` +
    extra
  );
};

function serve(arrived: string[]): Promise<{ server: Server; port: number }> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (req.method === 'POST') {
      arrived.push(url.search.slice(1));
      req.resume();
      res.writeHead(200, { 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin' });
      return void res.end('ok');
    }
    const tag = url.search.slice(1);
    const port = (server.address() as AddressInfo).port;
    const k = url.searchParams.get('k') ?? '';
    const w = (to: string) => tag.replace(/w=\w+/, `w=${to}`);
    const headers: Record<string, string> = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'cross-origin-resource-policy': 'cross-origin' };
    if (k === 'coep') headers['cross-origin-embedder-policy'] = 'require-corp';
    if (url.pathname === '/f') {
      res.writeHead(200, headers);
      return void res.end(`<p>f</p><script>${sends(tag)}</script>`);
    }
    if (url.pathname === '/d') {
      const lvl = Number(url.searchParams.get('lvl'));
      res.writeHead(200, headers);
      const kids = lvl < 3 ? [1, 2].map((j) => `<iframe src="http://l${lvl}n${j}.test:${port}/d?${tag.replace(/lvl=\d/, `lvl=${lvl + 1}`).replace(/w=\w+/, `w=d${lvl + 1}`)}"></iframe>`).join('') : '';
      return void res.end(`<p>d${lvl}</p>${kids}<script>${sends(tag)}</script>`);
    }
    if (k === 'csp') headers['content-security-policy'] = `frame-src http://l0n1.test:${port}/f`;
    res.writeHead(200, headers);
    const cross = `<iframe src="http://l0n1.test:${port}/f?${w('cross')}"></iframe>`;
    let body = '';
    let topExtra = '';
    let frames = 1;
    if (k === 'deep') {
      body = [1, 2, 3, 4, 5].map((i) => `<iframe src="http://l0n${i}.test:${port}/d?${w('d1')}&lvl=1"></iframe>`).join('');
      frames = 6;
    }
    if (k === 'stallph') topExtra = `addEventListener('pagehide', () => { const end = performance.now() + 550; while (performance.now() < end); });`;
    if (k === 'navapi') topExtra = `navigation.addEventListener('navigate', (e) => { window.cancelled = (window.cancelled ?? 0) + 1; if (e.cancelable) e.preventDefault(); });`;
    if (k === 'b1') topExtra = `addEventListener('beforeunload', () => { const end = performance.now() + 600; while (performance.now() < end); });`;
    if (k === 'srcdoc') {
      body = `<iframe sandbox="allow-scripts" srcdoc="<script>${sends(w('sandboxed')).replaceAll('"', '&quot;')}</script>"></iframe>`;
      frames = 2;
    }
    if (k === 'fetchlater')
      topExtra = `window.hasFetchLater = typeof fetchLater === 'function'; try { fetchLater('/sent?${tag}&e=fetchlater', { method: 'POST', body: 'x', activateAfter: 60000 }); } catch (e) { window.fetchLaterError = String(e); }`;
    res.end(
      `<title>p</title><p>top</p>${cross}${body}` +
        `<script>${sends(tag, topExtra)}; let n = 0; for (const f of document.querySelectorAll('iframe')) f.addEventListener('load', () => { if (++n === ${frames}) document.title = 'ready'; });</script>`,
    );
  });
  return new Promise((done) => server.listen(0, '0.0.0.0', () => done({ server, port: (server.address() as AddressInfo).port })));
}

async function launch(home: string): Promise<{ app: ElectronApplication; profile: string }> {
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const env: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: profile, CHORD_HOME_URL: home };
  delete env['ELECTRON_RUN_AS_NODE'];
  const app = await electron.launch({ chromiumSandbox: true, args: [appDir, '--no-first-run', '--host-resolver-rules=MAP *.test 127.0.0.1'], env, cwd: appDir });
  await expect.poll(() => app.evaluate(({ webContents }, o) => webContents.getAllWebContents().some((w) => w.getURL().startsWith(o)), home), { timeout: 30_000 }).toBe(true);
  return { app, profile };
}

/** In main: open(url) → a hidden window's page, held as a lease holds it; closeHeld(id, atDeadline) → v4's close, CLOSE_MS 500. */
async function install(app: ElectronApplication, home: string): Promise<void> {
  await app.evaluate(({ BrowserWindow, webContents }, home) => {
    const g = globalThis as Record<string, unknown>;
    const host = webContents.getAllWebContents().find((w) => w.getURL().startsWith(home))!;
    const PAT = { patterns: [{ urlPattern: '*', requestStage: 'Request' }] };
    const pages = new Map<number, { wc: Electron.WebContents; log: string[]; close: (atDeadline: 'destroy' | 'crash' | 'killtop', movesFrame?: boolean) => Promise<void> }>();
    const WAIT_OLD = true;
    const ready = async (wc: Electron.WebContents) => {
      let title = '';
      for (let k = 0; k < 60 && title !== 'ready'; k++) {
        title = String(await Promise.race([wc.executeJavaScript('document.title').catch(() => 'x'), new Promise((d) => setTimeout(() => d('slow'), 500))]));
        if (title !== 'ready') await new Promise((d) => setTimeout(d, 50));
      }
      return title;
    };
    const hold = async (wc: Electron.WebContents, log: string[]) => {
      const dbg = wc.debugger;
      dbg.attach('1.3');
      const parent = new Map<string, string>();
      const urls = new Map<string, string>();
      const done = new Set<string>();
      let committed = false;
      let going = false;
      let failClosed: (() => void) | undefined;
      let navigatingTop = false;
      let lastPause = 0;
      const ours = new Set<string>();
      const answers: Promise<unknown>[] = [];
      let t0 = performance.now();
      const t = () => Math.round(performance.now() - t0);
      dbg.on('message', (_e, method, params: Record<string, unknown>, from?: string) => {
        if (method === 'Target.attachedToTarget') {
          const sid = params['sessionId'] as string;
          const info = params['targetInfo'] as { type: string; url: string };
          parent.set(sid, from || '');
          urls.set(sid, info.url);
          log.push(`attached ${info.type} ${info.url.slice(0, 60)} t=${t()}`);
          void (async () => {
            await dbg.sendCommand('Fetch.enable', PAT, sid).catch((e) => log.push(`fetch ${e}`));
            await dbg.sendCommand('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sid).catch((e) => log.push(`aa ${e}`));
            if (params['waitingForDebugger'] && !going) await dbg.sendCommand('Runtime.runIfWaitingForDebugger', undefined, sid).catch((e) => log.push(`run ${e}`));
          })();
        }
        if (method === 'Target.detachedFromTarget') {
          const sid = params['sessionId'] as string;
          parent.delete(sid);
          if (going) log.push(`detached ${ours.has(sid) ? 'ours' : 'NOT ours'} t=${t()}`);
          if (going && !ours.has(sid) && !navigatingTop) failClosed?.();
        }
        if (method === 'Fetch.requestPaused') {
          const id = params['requestId'] as string;
          const u = (params['request'] as { url: string }).url;
          if (u.includes('chord-gone=')) {
            log.push(`fulfil t=${t()}`);
            answers.push(
              dbg
                .sendCommand(
                  'Fetch.fulfillRequest',
                  {
                    requestId: id,
                    responseCode: 200,
                    responseHeaders: [
                      { name: 'content-type', value: 'text/html' },
                      { name: 'cross-origin-embedder-policy', value: 'require-corp' },
                      { name: 'cross-origin-resource-policy', value: 'cross-origin' },
                    ],
                    body: '',
                  },
                  from || undefined,
                )
                .catch((e) => log.push(`fulfil ${e}`)),
            );
            return;
          }
          if (!going) return void dbg.sendCommand('Fetch.continueRequest', { requestId: id }, from || undefined).catch(() => undefined);
          lastPause = t();
          log.push(`paused ${u.replace(/^.*w=(\w+)&.*e=([\w-]+).*$/, '$1:$2')} t=${t()}`);
          answers.push(dbg.sendCommand('Fetch.failRequest', { requestId: id, errorReason: 'BlockedByClient' }, from || undefined).catch((e) => log.push(`fail ${e}`)));
        }
        if (method === 'Page.frameNavigated') {
          if (!from) committed = true;
          else done.add(from);
        }
      });
      await dbg.sendCommand('Fetch.enable', PAT);
      await dbg.sendCommand('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
      await new Promise((d) => setTimeout(d, 300));
      const killUnshared = (why: string) => {
        const pids = new Set<number>();
        try {
          for (const f of wc.mainFrame.framesInSubtree) pids.add(f.osProcessId);
        } catch {
          // a frame going
        }
        for (const p of known) pids.add(p);
        const others = new Set<number>();
        for (const o of webContents.getAllWebContents())
          if (o !== wc && !o.isDestroyed())
            try {
              for (const f of o.mainFrame.framesInSubtree) others.add(f.osProcessId);
            } catch {
              // a frame going
            }
        const killed: number[] = [];
        for (const pid of pids)
          if (pid > 0 && pid !== process.pid && !others.has(pid))
            try {
              process.kill(pid, 'SIGKILL');
              killed.push(pid);
            } catch {
              // gone
            }
        log.push(`${why}: killed ${killed.length}/${pids.size} t=${t()}`);
      };
      const known = new Set<number>();
      return async (atDeadline: 'destroy' | 'crash' | 'killtop', movesFrame = false) => {
        try {
          for (const f of wc.mainFrame.framesInSubtree) known.add(f.osProcessId);
        } catch {
          // a frame going
        }
        if (atDeadline === 'killtop') {
          t0 = performance.now();
          going = true;
          wc.forcefullyCrashRenderer();
          await new Promise((r) => setTimeout(r, 300));
          log.push(`top killed crashed=${wc.isCrashed()} t=${t()}`);
          wc.close();
          return;
        }
        going = true;
        failClosed = () => killUnshared('detach not ours');
        if (movesFrame) {
          // Script off in its frames' sessions first; then the page itself moves its cross-site frame (as on visibilitychange).
          await Promise.all([...parent.keys()].map((sid) => dbg.sendCommand('Emulation.setScriptExecutionDisabled', { value: true }, sid).catch((e) => log.push(`off ${e}`))));
          await wc.executeJavaScript(`document.querySelector('iframe').src = 'about:blank'; 1`);
          await new Promise((r) => setTimeout(r, 300));
          log.push(`moved t=${t()}`);
        }
        t0 = performance.now();
        let over = false;
        const deadline = new Promise<void>((d) => setTimeout(() => ((over = true), d()), 5000));
        const steps = (async () => {
          const depth = (sid: string) => {
            let d = 0;
            for (let p = parent.get(sid); p; p = parent.get(p)) d++;
            return d;
          };
          const sids = [...parent.keys()];
          for (let d = Math.max(-1, ...sids.map(depth)); d >= 0 && !over; d--) {
            const level = sids.filter((s) => depth(s) === d && parent.has(s));
            await Promise.all(
              level.map(async (sid) => {
                await dbg.sendCommand('Page.enable', undefined, sid).catch(() => undefined);
                const tree = (await dbg.sendCommand('Page.getFrameTree', undefined, sid).catch(() => null)) as { frameTree: { frame: { url: string; securityOrigin?: string } } } | null;
                if (!tree) return void log.push(`no tree d=${d}`);
                const u = tree.frameTree.frame.url;
                // Its own path, and an unguessable query: a frame-src that lists the path lets it in. One of no origin (sandboxed): about:blank.
                const to = /^https?:/.test(u) ? `${new URL(u).origin}${new URL(u).pathname}?chord-gone=${Math.random()}` : `${new URL(wc.getURL()).origin}/f?chord-gone=${Math.random()}`;
                log.push(`frame ${u.slice(0, 50)} → ${to.slice(0, 50)}`);
                ours.add(sid);
                await dbg.sendCommand('Page.navigate', { url: to }, sid).catch((e) => log.push(`subnav ${e}`));
              }),
            );
            for (let k = 0; k < 100 && !over && level.some((s) => !done.has(s)); k++) await new Promise((r) => setTimeout(r, 10));
            log.push(`level ${d}: ${level.filter((s) => done.has(s)).length}/${level.length} came, ${level.filter((s) => parent.has(s)).length} still on, t=${t()}`);
            // Its old documents unload after the new ones come: quiet first (50 ms with no pause).
            for (let seen = -1; seen !== answers.length && !over; ) {
              seen = answers.length;
              await new Promise((r) => setTimeout(r, 50));
            }
          }
          if (over) return;
          await dbg.sendCommand('Page.enable');
          const oldTop = wc.mainFrame;
          navigatingTop = true;
          void dbg.sendCommand('Page.navigate', { url: 'about:blank' }).catch((e) => log.push(`nav ${e}`));
          for (let k = 0; k < 100 && !committed && !over; k++) await new Promise((r) => setTimeout(r, 10));
          log.push(`top committed=${committed} t=${t()}`);
          if (WAIT_OLD) {
            void oldTop;
            // Quiet: 50 ms with no pause.
            const committedAt = t();
            for (let seen = -1; seen !== answers.length && !over; ) {
              seen = answers.length;
              await new Promise((r) => setTimeout(r, 50));
            }
            log.push(`quiet t=${t()} lastPauseAfterCommit=${lastPause - committedAt}`);
          }
          if (committed) await Promise.all(answers);
        })();
        await Promise.race([steps, deadline]);
        if (over) {
          log.push(`DEADLINE (${atDeadline}) t=${t()}`);
          if (atDeadline === 'crash') {
            killUnshared('deadline');
            await new Promise((r) => setTimeout(r, 100));
          }
        }
        wc.close();
      };
    };
    let next = 0;
    g['open'] = async (url: string) => {
      const id = next++;
      const log: string[] = [];
      const win = new BrowserWindow({ show: false, webPreferences: { session: host.session, sandbox: true, contextIsolation: true } });
      const wc = win.webContents;
      (wc as unknown as NodeJS.EventEmitter).on('will-prevent-unload', (e: { preventDefault(): void }) => e.preventDefault());
      await Promise.race([wc.loadURL(url).catch(() => undefined), new Promise((d) => setTimeout(d, 8000))]);
      log.push(`title=${await ready(wc)}`);
      const close = await hold(wc, log);
      pages.set(id, { wc, log, close });
      return id;
    };
    g['page'] = (id: number) => pages.get(id)!;
    g['closeHeld'] = async (id: number, atDeadline: 'destroy' | 'crash' | 'killtop', movesFrame = false) => {
      const p = pages.get(id)!;
      const t0 = performance.now();
      const gone = new Promise((d) => p.wc.once('destroyed', d));
      await p.close(atDeadline, movesFrame);
      await Promise.race([gone, new Promise((d) => setTimeout(d, 3000))]);
      p.log.push(`destroyed=${p.wc.isDestroyed()} ms=${Math.round(performance.now() - t0)}`);
      return p.log;
    };
  }, home);
}

const short = (a: string) => a.replace(/^.*w=(\w+)&.*e=([\w-]+).*$/, '$1:$2');

test('#939 close time, deep page', async () => {
  test.setTimeout(900_000);
  const arrived: string[] = [];
  const { server, port } = await serve(arrived);
  const O = `http://localhost:${port}`;
  const { app, profile } = await launch(`${O}/f?home`);
  try {
    await install(app, `${O}/f?home`);
    const rows: [string, string, 'destroy' | 'crash' | 'killtop'][] = [
      ['S16 35 frames three deep', 'deep', 'crash'],
    ];
    for (const [name, k, atDeadline] of rows) {
      let leakedRuns = 0;
      const leaks: Record<string, number> = {};
      const ms: number[] = [];
      const deadlines: number[] = [];
      for (let i = 0; i < RUNS; i++) {
        const tag = `v=${k}-${atDeadline}&i=${i}&w=top&k=${k}`;
        const before = arrived.length;
        const id = await app.evaluate((_e, [u]) => (globalThis as unknown as { open: (u: string) => Promise<number> }).open(u), [`${O}/p?${tag}`] as const);
        const log = await app.evaluate((_e, [id, a, m]) => (globalThis as unknown as { closeHeld: (id: number, a: string, m: boolean) => Promise<string[]> }).closeHeld(id, a, m), [id, atDeadline, k === 's3b'] as const);
        await new Promise((d) => setTimeout(d, 500));
        const mine = arrived.slice(before).filter((a) => a.includes(`v=${k}-${atDeadline}&i=${i}&`));
        if (mine.length) leakedRuns++;
        const d = /ms=(\d+)/.exec(log.join(' '));
        if (d) ms.push(Number(d[1]));
        if (log.some((l) => l.startsWith('DEADLINE'))) deadlines.push(i);
        if (i === 0) console.log(`[v4 frames] ${name}: ${log.filter((l) => l.startsWith('attached')).length} sessions`);
        for (const m of mine) leaks[short(m)] = (leaks[short(m)] ?? 0) + 1;
        if (i === 0 || mine.length) console.log(`[v4 ${name}] ${i} leaked=${JSON.stringify(mine.map(short))} ${JSON.stringify(k === 'deep' ? log.filter((l) => !/^(attached|frame|fulfil|paused d[23])/.test(l)) : log).slice(0, 6000)}`);
      }
      const sm = [...ms].sort((a, b) => a - b);
      console.log(`[v4 summary] ${name}: ${leakedRuns}/${RUNS} runs leaked ${JSON.stringify(leaks)}; deadline in ${deadlines.length}; close ms p50=${sm[Math.floor(sm.length / 2)]} p99=${sm[Math.floor(sm.length * 0.99)]} max=${sm.at(-1)}`);
    }
  } finally {
    await app.close().catch(() => undefined);
    server.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
