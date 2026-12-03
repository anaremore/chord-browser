/** Outside agents acting (S18 M2c–d), end to end: typing, clicking and choosing in its own tab, the cards for a site, a risky step and what a page sends, and what a page does meanwhile. Split from agents.spec.ts (#213). */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { cpus, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { ACT_REFUSALS, ACT_SENDS_WAITING, CONTROL_REFUSALS, sendsLater } from '@chord/core';
import { failOnMainErrors } from './main-errors';
import { dispatch, isPopover, isShell, pageWhere, pressReal, where } from './a11y-kit';
import { CLAUDE, CODEX, agents, agentsSettings, answer, appDir, launch, reached, refOf, relay, siteCardOf, startAgentSite } from './agents-shared';

failOnMainErrors();

let site: Awaited<ReturnType<typeof startAgentSite>>;
test.beforeAll(async () => {
  site = await startAgentSite();
});
test.afterAll(() => site.server.close());


/** Who has the focus, who asked for it, and who closes a popup, each with its time and Chord's own callers. */
const watchFocus = (app: ElectronApplication) =>
  app.evaluate(({ app, webContents, BaseWindow }) => {
    const g = globalThis as unknown as { focusLog: string[] };
    const log = (g.focusLog = [] as string[]);
    const t0 = performance.now();
    const add = (what: string) => {
      const now = webContents.getFocusedWebContents();
      log.push(`${(performance.now() - t0).toFixed(1)} ${what} | focused: ${now ? `${now.id} ${now.getURL().slice(0, 60)}` : 'none'} | window ${BaseWindow.getFocusedWindow()?.id ?? 'none'}`);
    };
    const callers = () => (new Error().stack ?? '').split('\n').slice(3, 11).map((l) => l.trim().replace(/^at /, '').replace(/\(.*[\\/]/, '(')).join(' < ');
    const watch = (c: Electron.WebContents) => {
      const name = () => `${c.id} ${c.isDestroyed() ? 'gone' : c.getURL().slice(0, 60) || '(new)'}`;
      for (const e of ['focus', 'blur', 'did-finish-load', 'did-start-loading', 'did-stop-loading', 'destroyed', 'did-start-navigation', 'did-fail-load', 'did-navigate', 'dom-ready'] as const) c.on(e as 'focus', () => add(`${e} ${name()}`));
      const focus = c.focus.bind(c);
      c.focus = () => {
        add(`focus() ${name()} by ${callers()}`);
        focus();
        add(`focus() done ${name()}`);
      };
      const load = c.loadURL.bind(c);
      c.loadURL = (url, o) => {
        add(`loadURL ${c.id} ${url}`);
        const p = load(url, o);
        p.then(() => add(`loadURL ok ${c.id}`), (e) => add(`loadURL no ${c.id} ${String(e).slice(0, 90)}`));
        return p;
      };
      const send = c.debugger.sendCommand.bind(c.debugger);
      c.debugger.sendCommand = (m, ...a) => {
        add(`debugger ${c.id} ${m}`);
        const p = send(m, ...a) as Promise<unknown>;
        p.then(() => add(`debugger ok ${c.id} ${m}`), (e) => add(`debugger no ${c.id} ${m} ${String(e).slice(0, 90)}`));
        return p;
      };
      const close = c.close.bind(c);
      c.close = (...a) => {
        add(`close() ${name()} by ${callers()}`);
        close(...a);
      };
    };
    webContents.getAllWebContents().forEach(watch);
    app.on('web-contents-created', (_e, c) => { add(`made ${c.id} ${c.getType()}`); watch(c); });
    const sessions = new Set<Electron.Session>();
    const session = (s: Electron.Session) => {
      if (sessions.has(s)) return;
      sessions.add(s);
      s.serviceWorkers.on('running-status-changed', (d) => add(`worker ${d.versionId} ${d.runningStatus}`));
      s.serviceWorkers.on('registration-completed', (_e, d) => add(`worker registered ${d.scope}`));
      s.serviceWorkers.on('console-message', (_e, d) => add(`worker says ${d.message.slice(0, 200)}`));
      for (const e of ['extension-loaded', 'extension-ready', 'extension-unloaded'] as const) s.extensions.on(e as 'extension-loaded', (_e, x) => add(`${e} ${x.id}`));
      const start = s.serviceWorkers.startWorkerForScope.bind(s.serviceWorkers);
      s.serviceWorkers.startWorkerForScope = (scope) => {
        add(`start worker ${scope}`);
        const p = start(scope);
        p.then((w) => add(`start worker ok ${w.versionId}`), (e) => add(`start worker no ${String(e).slice(0, 90)}`));
        return p;
      };
      const loadExt = s.extensions.loadExtension.bind(s.extensions);
      s.extensions.loadExtension = (path, o) => {
        add(`load extension ${path.slice(-40)}`);
        const p = loadExt(path, o);
        p.then(() => add(`load extension ok ${path.slice(-40)}`), () => add(`load extension no ${path.slice(-40)}`));
        return p;
      };
    };
    app.on('session-created', session);
    for (const c of webContents.getAllWebContents()) session(c.session);
    for (const w of BaseWindow.getAllWindows()) for (const e of ['focus', 'blur'] as const) w.on(e as 'focus', () => add(`window ${w.id} ${e}`));
  });
const focusLog = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { focusLog: string[] }).focusLog.join('\n'));

// A busy machine: more spinning processes than it has CPUs, for as long as the tests run.
const busy: ChildProcess[] = [];
const loaded = () => { if (busy.length === 0) for (let i = 0; i < cpus().length * 2; i++) busy.push(spawn(process.execPath, ['-e', 'for(;;);'], { stdio: 'ignore' })); };
test.afterAll(() => busy.forEach((b) => b.kill('SIGKILL')));

interface Variant { late?: boolean; load?: boolean; name: string; nopage?: boolean; norules?: boolean; noagent?: boolean }
const VARIANTS: Variant[] = [{ name: 'asis' }, { name: 'nopage', nopage: true }, { name: 'norules', norules: true }, { name: 'noagent', noagent: true }].flatMap((v) => [v, { ...v, name: `${v.name} late`, late: true }, { ...v, name: `${v.name} loaded`, load: true }, { ...v, name: `${v.name} late loaded`, late: true, load: true }]);
const withoutRules = (): string => {
  const dir = join(mkdtempSync(join(tmpdir(), 'chord-norules-')), 'extension');
  cpSync(resolve(appDir, 'test/fixtures/extension'), dir, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as Record<string, unknown>;
  delete manifest['declarative_net_request'];
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
  return dir;
};

for (const v of VARIANTS) test(`variant ${v.name}:`, async () => {
  test.setTimeout(240_000);
  if (v.load) loaded();
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch(profile, { CHORD_AGENTS: '1', CHORD_HOME_URL: `${site.origin}/notes`, CHORD_LOAD_EXTENSION: v.norules ? withoutRules() : resolve(appDir, 'test/fixtures/extension'), ...(v.nopage ? { CHORD_PROBE_NO_RULES: '1' } : {}) });
  if (!v.late) await watchFocus(app);
  try {
    const shell = await pageWhere(app, isShell);
    await pageWhere(app, (url) => url === `${site.origin}/notes`);
    await expect.poll(async () => (await agents(app)).serving).toBeTruthy();
    if (v.late) await watchFocus(app);
    const mcp = v.noagent ? null : relay(profile);
    if (mcp) {
    await mcp.request('initialize', CODEX);
    const opening = mcp.call('open_tab', { url: `${site.origin}/act` });
    await answer(app, 'Codex', 'Allow once');
    expect((await opening).text, 'open_tab opened its tab').toMatch(/^\{/);
    }
    // The extension's own view of the tabs, from its popup.
    const button = shell.locator('[data-placement="sidebar"]').getByRole('button', { name: /^Chord Test/ });
    await expect(button).toBeVisible({ timeout: 60_000 });
    await app.evaluate(() => void (globalThis as unknown as { focusLog: string[] }).focusLog.push('--- the click'));
    await button.click();
    await app.evaluate(() => void (globalThis as unknown as { focusLog: string[] }).focusLog.push('--- clicked'));
    const seen = await pageWhere(app, (url) => url.startsWith('chrome-extension://') && url.endsWith('/popup.html')).then(() => true, () => false);
    if (!seen) await app.evaluate(async ({ app, webContents, BrowserWindow }) => {
      const log = (globalThis as unknown as { focusLog: string[] }).focusLog;
      const t = performance.now();
      await new Promise((r) => setTimeout(r, 1));
      const say = (w: string) => void log.push(`AFTER +${(performance.now() - t).toFixed(0)} ${w}`);
      const { execFileSync } = process.getBuiltinModule('node:child_process');
      const pids = new Map<number, string>();
      for (const c of webContents.getAllWebContents()) {
        pids.set(c.getOSProcessId(), `${pids.get(c.getOSProcessId()) ?? ''} ${c.id}:${c.getURL().slice(0, 50) || '(new)'}`);
        say(`contents ${c.id} ${c.getType()} pid ${c.getOSProcessId()} loading ${c.isLoading()} waiting ${c.isWaitingForResponse()} ${c.getURL().slice(0, 70)}`);
      }
      for (const m of app.getAppMetrics()) say(`process ${m.pid} ${m.type} ${m.name ?? ''} ${m.serviceName ?? ''} cpu ${m.cpu.percentCPUUsage.toFixed(1)} made ${new Date(m.creationTime).toISOString().slice(17)} |${pids.get(m.pid) ?? ''}`);
      if (process.platform === 'darwin')
        for (const m of app.getAppMetrics().filter((m) => m.type === 'Tab' || m.type === 'Browser')) {
          try {
            const out = execFileSync('sample', [String(m.pid), '1', '-mayDie'], { encoding: 'utf8', timeout: 20_000, maxBuffer: 1 << 26 });
            say(`SAMPLE ${m.pid} ${m.type}${pids.get(m.pid) ?? ''}\n${out.slice(out.indexOf('Call graph'), out.indexOf('Binary Images')).slice(0, 7000)}\nSAMPLE END`);
          } catch (e) { say(`no sample ${String(e).slice(0, 100)}`); }
        }
      for (let i = 0; i < 60; i++) {
        const back = webContents.getAllWebContents().find((c) => c.getURL().endsWith('/popup.html'));
        if (back) { say('the popup CAME BACK by itself'); break; }
        if (i === 59) say('the popup did NOT come back in 60 s more');
        await new Promise((r) => setTimeout(r, 1000));
      }
      const tab = webContents.getAllWebContents().find((c) => c.getURL().endsWith('/notes'))!;
      const s = tab.session;
      const ext = s.extensions.getAllExtensions()[0]!;
      const race = <T>(p: Promise<T>, ms = 6000) => Promise.race([p.then((v) => `ok ${JSON.stringify(v ?? null).slice(0, 200)}`, (e) => `no ${String(e).slice(0, 160)}`), new Promise<string>((r) => setTimeout(() => r('NOTHING in time'), ms))]);
      say(`extensions ${s.extensions.getAllExtensions().map((e) => `${e.name} ${e.id}`).join(', ')}; workers ${JSON.stringify(s.serviceWorkers.getAllRunning()).slice(0, 600)}`);
      for (const page of ['popup.html', 'manifest.json', '_generated_background_page.html']) {
        const w = new BrowserWindow({ show: false, webPreferences: { session: s, sandbox: true } });
        say(`${page}: ${await race(w.loadURL(`chrome-extension://${ext.id}/${page}`))}`);
        w.destroy();
      }
      say(`start worker: ${await race(s.serviceWorkers.startWorkerForScope(`chrome-extension://${ext.id}/`).then((w) => w.versionId))}`);
      say(`nowhere: ${await race(s.extensions.loadExtension('/nonexistent/nothing').then(() => 1))}`);
      const path = ext.path;
      s.extensions.removeExtension(ext.id);
      say(`loaded again: ${await race(s.extensions.loadExtension(path).then((e) => e.id))}`);
      const w = new BrowserWindow({ show: false, webPreferences: { session: s, sandbox: true } });
      say(`popup.html after: ${await race(w.loadURL(`chrome-extension://${ext.id}/popup.html`))}`);
      w.destroy();
    });
    console.log(`popup ${seen ? 'SEEN' : 'NEVER'}\n${await focusLog(app)}\nEND`);
    expect(seen).toBe(true);
    mcp?.child.stdin!.end();
    await mcp?.exited;
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

