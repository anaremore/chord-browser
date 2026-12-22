/**
 * Performance baselines (ARCHITECTURE.md §1 and §15.5): launch and idle memory,
 * held against what the same runner measured before (perf-baseline.json,
 * baselines.ts). Writes test-results/perf.json and prints a summary table.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { availableParallelism, cpus, release, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { framePreloadsLimit, grew, launchLimit, memoryLimit, runnerKey, UPDATE_COMMAND, type Baselines, type Measured } from './baselines';
import { failOnMainErrors, watchForMainErrors } from './main-errors';

failOnMainErrors();

const appDir = resolve(import.meta.dirname, '../..');
const ENFORCE = process.env['CHORD_PERF_ENFORCE'] === '1';
const BUDGET = { launchMs: 1500, launchWindowMs: 550, launchFirstPageMs: 750 } as const;
const VISITS = 2000;

type Status = 'pass' | 'miss' | 'needs an unlocked run' | 'needs a 120 Hz display' | 'no data' | 'no baseline';

interface Check {
  label: string;
  value: number;
  limit: number;
  unit: 'ms' | 'MB' | '×';
  status: Status;
  baseline?: number;
}

interface Row {
  group: 'launch' | 'memory' | 'preloads';
  name: string;
  scenario: string;
  motion: 'on' | 'off' | null;
  locked: boolean | null;
  cpuBusy: number;
  checks: Check[];
  detail: Record<string, unknown>;
}

interface Environment {
  os: string;
  cpu: string;
  cores: number;
  memoryGb: number;
  electron: string;
  chromium: string;
  display: { hz: number; width: number; height: number; scale: number } | null;
  idleFrameMs: number | null;
}

const rows: Row[] = [];
let environment: Environment | null = null;

function screenLocked(): boolean | null {
  if (process.platform !== 'win32') return null;
  try {
    return /LogonUI\.exe/i.test(execFileSync('tasklist', ['/FI', 'IMAGENAME eq LogonUI.exe', '/NH'], { encoding: 'utf8' }));
  } catch {
    return null;
  }
}

function check(
  label: string,
  value: number,
  limit: number,
  { display = false, locked, unit = 'ms' }: { display?: boolean; locked: boolean | null; unit?: Check['unit'] },
): Check {
  let status: Status = value <= limit ? 'pass' : 'miss';
  if (!Number.isFinite(value)) status = 'no data';
  else if (display && locked) status = 'needs an unlocked run';
  return { label, value: round(value), limit, unit, status };
}

const RUNNER = runnerKey(process.platform, process.arch, process.env, availableParallelism());
const BASELINE = RUNNER ? (JSON.parse(readFileSync(resolve(import.meta.dirname, 'perf-baseline.json'), 'utf8')) as Baselines)[RUNNER] : undefined;
const measured: Omit<Measured, 'runner'> = {};

function againstBaseline(label: string, value: number, base: number | undefined, limit: (base: number) => number, unit: Check['unit']): Check {
  if (base === undefined) return { label, value, limit: NaN, unit, status: 'no baseline' };
  const maxVal = limit(base);
  return { label, value, limit: maxVal, unit, status: !Number.isFinite(value) ? 'no data' : value <= maxVal ? 'pass' : 'miss', baseline: base };
}

let cpuBusy = 0;
async function measureCpuBusy(ms = 1000): Promise<number> {
  const sample = () => cpus().reduce((a, { times: t }) => ({ idle: a.idle + t.idle, total: a.total + t.user + t.nice + t.sys + t.irq + t.idle }), { idle: 0, total: 0 });
  const a = sample();
  await new Promise((done) => setTimeout(done, ms));
  const b = sample();
  return round(100 * (1 - (b.idle - a.idle) / Math.max(1, b.total - a.total)));
}

function record(row: Omit<Row, 'cpuBusy'>): void {
  (row as Row).cpuBusy = cpuBusy;
  rows.push(row as Row);
  for (const c of row.checks) {
    if (c.baseline !== undefined) {
      // A row with more than one check (the frame preloads') says which.
      const what = `${row.name}${row.checks.length > 1 ? `, ${c.label}` : ''} (${row.scenario}, ${RUNNER})`;
      const why = Number.isFinite(c.value)
        ? grew(what, c.value, c.baseline, c.limit, c.unit)
        : `${what}: not measured, where the baseline has ${c.baseline} ${c.unit}. If it's meant to be gone, take a new baseline: ${UPDATE_COMMAND}`;
      expect.soft(c.status, why).toBe('pass');
      continue;
    }
    if (!ENFORCE && c.unit === 'ms') continue;
    const what = `${row.name} (${row.scenario}${row.motion ? `, motion ${row.motion}` : ''}): ${c.label} ${c.value} ${c.unit}, budget ${c.limit}`;
    expect.soft(c.status, what).not.toMatch(/^(miss|no data)$/);
  }
}

const round = (n: number) => Math.round(n * 10) / 10;
const median = (xs: readonly number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)]! : NaN;
};
const max = (xs: readonly number[]) => (xs.length ? Math.max(...xs) : NaN);

test.afterAll(() => {
  const out = resolve(appDir, 'test-results');
  mkdirSync(out, { recursive: true });
  const file = join(out, 'perf.json');
  const earlier = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { results: Row[]; environment: Environment | null; measured: Measured | null }) : null;
  if (earlier) rows.unshift(...earlier.results);
  environment ??= earlier?.environment ?? null;
  const all = { ...earlier?.measured, ...measured };
  const report = {
    version: 1,
    date: new Date().toISOString(),
    enforced: ENFORCE,
    budgets: BUDGET,
    environment,
    measured: RUNNER && (all.launch !== undefined || all.memoryMb || all.framePreloads || all.frameScripts || all.ownFrames) ? { ...all, runner: RUNNER } : null,
    results: rows,
  };
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
  console.log(table());
});

function table(): string {
  const env = environment;
  const busy = rows.map((r) => r.cpuBusy);
  const lines = [
    `Performance (${ENFORCE ? 'enforced' : 'report only'}): ${env?.cpu ?? '?'}; display ${env?.display?.hz ?? '?'} Hz` +
      `; other CPU use ${busy.length ? `${Math.min(...busy)}–${Math.max(...busy)}%` : '?'}` +
      `${rows.some((r) => r.locked) ? '; screen LOCKED for some (display-bound checks not held)' : ''}` +
      `; baseline ${RUNNER ? `${RUNNER}${BASELINE ? '' : ' (none yet)'}` : 'none here'}`,
  ];
  const pad = (s: string, n: number) => (s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length));
  const mark: Record<Status, string> = { pass: 'ok', miss: 'MISS', 'needs an unlocked run': 'unlocked run', 'needs a 120 Hz display': '120 Hz display', 'no data': 'no data', 'no baseline': 'no baseline' };
  for (const r of rows) {
    const checks = r.checks.map((c) => `${c.label} ${c.value}${c.status === 'no baseline' ? '' : `/${c.limit}`}${c.unit === 'ms' ? '' : ` ${c.unit}`} ${mark[c.status]}`).join('; ');
    lines.push(`${pad(r.name, 44)} ${pad(r.scenario, 17)} ${pad(r.motion ?? '', 3)} ${checks}${r.locked ? ' [locked]' : ''}`);
  }
  return lines.join('\n');
}

function startSite(): Promise<{ server: Server; origin: string }> {
  const server = createServer((req, res) => {
    const n = /^\/perf\/(\d+)$/.exec(req.url ?? '')?.[1];
    // An ad's 40 KB script.
    if (req.url === '/inner.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      return void res.end(Array.from({ length: 1100 }, (_, i) => `var ad${i} = { n: ${i}, s: 'an ad' };`).join('\n'));
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    // A news front page (S17 §5's): 30 stories, each with an ad's frame from a site of its own running a 40 KB script,
    // and each with a 1×1 frame from another site of its own (neutral names: Chord's ad blocking took one called ad1). 61 frames, each in a process of its own; each says
    // when its first script ran, for the frame preloads' cost (#922).
    const port = (server.address() as AddressInfo).port;
    if (req.url === '/frames/61') {
      const stories = Array.from({ length: 30 }, (_, i) => `<article><h2>Story ${i}</h2><p>${'Words of a story. '.repeat(30)}</p><iframe src="http://s${i}.test:${port}/inner?${i}" style="width:300px;height:60px"></iframe></article>`);
      return void res.end(`<title>Frames</title><script>window.firsts=[];addEventListener('message',(e)=>firsts.push(e.data))</script><h1>News</h1>${stories.join('')}`);
    }
    const ad = /^\/inner\?(\d+)$/.exec(req.url ?? '')?.[1];
    if (ad !== undefined) return void res.end(`<script>top.postMessage(performance.now(),'*')</script><script src="/inner.js"></script><p>${'An ad. '.repeat(20)}</p><iframe src="http://t${ad}.test:${port}/pixel" width="1" height="1"></iframe>`);
    if (req.url === '/pixel') return void res.end(`<script>top.postMessage(performance.now(),'*')</script>`);
    res.end(n ? `<title>Page ${n}</title><h1>Page ${n}</h1><p>${'Words on a page. '.repeat(40)}</p>` : '<title>Home</title><p>Home</p>');
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done({ server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })));
}

let site: { server: Server; origin: string };
test.beforeAll(async () => {
  site = await startSite();
});
test.afterAll(() => site.server.close());

async function launch(env: Record<string, string>, profile = mkdtempSync(join(tmpdir(), 'chord-perf-')), args: string[] = []): Promise<ElectronApplication> {
  const childEnv: Record<string, string> = {
    ...(process.env as Record<string, string>),
    CHORD_USER_DATA: profile,
    CHORD_HOME_URL: `${site.origin}/`,
    CHORD_E2E_HOOKS: '1',
    CHORD_ASSISTANT_CLAUDE: join(profile, 'no-claude'),
    CHORD_ASSISTANT_CODEX: join(profile, 'no-codex'),
    ...env,
  };
  delete childEnv['ELECTRON_RUN_AS_NODE'];
  return watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir, '--no-first-run', ...args], env: childEnv, cwd: appDir }));
}

async function bareElectronLaunch(profile: string): Promise<number> {
  const env: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: profile };
  delete env['ELECTRON_RUN_AS_NODE'];
  const app = await electron.launch({ chromiumSandbox: true, args: [resolve(appDir, 'test/fixtures/bare-electron/main.mjs')], env, cwd: appDir });
  try {
    const read = () => app.evaluate(() => (globalThis as { bareLaunch?: () => Record<string, number> }).bareLaunch?.() ?? null);
    await expect.poll(async () => (await read())?.['loaded'] ?? null, { timeout: 30_000 }).not.toBeNull();
    const marks = (await read())!;
    return marks['loaded']! - marks['processStart']!;
  } finally {
    await app.close();
  }
}

async function pageWhere(app: ElectronApplication, match: (url: string) => boolean): Promise<Page> {
  await expect.poll(() => app.windows().some((p) => match(p.url())), { timeout: 20_000 }).toBe(true);
  return app.windows().find((p) => match(p.url()))!;
}

const isShell = (url: string) => url.startsWith('chord://shell') || url.includes('/shell/index.html');
const todaySize = (today: Locator) => today.getByRole('treeitem').first();

type LaunchTimings = Partial<Record<'processStart' | 'mainEntry' | 'ready' | 'restored' | 'windowCreated' | 'shellLoaded' | 'windowShown' | 'shellReady' | 'shellPainted', number>>;

async function settled(ready: () => Promise<boolean>, ms: number): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until && !(await ready())) await new Promise((done) => setTimeout(done, 100));
}

async function launchTimings(app: ElectronApplication): Promise<LaunchTimings> {
  const read = () => app.evaluate(() => (globalThis as { chordTestHooks?: { launch(): LaunchTimings } }).chordTestHooks?.launch() ?? null);
  await expect.poll(async () => (await read())?.shellReady ?? null, { timeout: 30_000 }).not.toBeNull();
  await settled(async () => (await read())?.shellPainted !== undefined, 10_000);
  return (await read())!;
}

async function homePaintedAt(app: ElectronApplication): Promise<number> {
  const home = await pageWhere(app, (url) => url.startsWith(`${site.origin}/`));
  let at = 0;
  await expect
    .poll(
      async () =>
        (at = await home
          .evaluate(() => {
            const fcp = performance.getEntriesByType('paint').find((e) => e.name === 'first-contentful-paint');
            return fcp ? performance.timeOrigin + fcp.startTime : 0;
          })
          .catch(() => 0)),
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  return at;
}

async function readEnvironment(app: ElectronApplication): Promise<Environment> {
  const info = await app.evaluate(({ BaseWindow, screen }) => {
    const d = screen.getDisplayMatching(BaseWindow.getAllWindows()[0]!.getBounds());
    return {
      display: { hz: d.displayFrequency, width: d.size.width, height: d.size.height, scale: d.scaleFactor },
      electron: process.versions.electron,
      chromium: process.versions.chrome,
    };
  });
  return {
    os: `${process.platform} ${release()}`,
    cpu: cpus()[0]?.model.trim() ?? 'unknown',
    cores: cpus().length,
    memoryGb: Math.round(totalmem() / 2 ** 30),
    ...info,
    idleFrameMs: null,
  };
}

test('launch: from main entry to a usable window', async () => {
  test.setTimeout(300_000);
  cpuBusy = await measureCpuBusy();
  const runs = async (scenario: string, profile: (() => string) | null, count: number, bareProfile?: string, env: Record<string, string> = {}, inspect?: (app: ElectronApplication, profile: string | null) => Promise<void>) => {
    const all: LaunchTimings[] = [];
    const firstPage: number[] = [];
    const bare: number[] = [];
    let locked: boolean | null = null;
    for (let i = 0; i < count; i++) {
      locked = screenLocked() || locked;
      if (bareProfile) bare.push(await bareElectronLaunch(bareProfile));
      const dir = profile ? profile() : mkdtempSync(join(tmpdir(), 'chord-perf-'));
      const app = await launch(env, dir);
      try {
        const timings = await launchTimings(app);
        environment ??= await readEnvironment(app);
        all.push(timings);
        if (!profile) firstPage.push((await homePaintedAt(app)) - timings.mainEntry!);
        await inspect?.(app, dir);
      } finally {
        await app.close();
      }
    }
    const since = (mark: keyof LaunchTimings) => all.map((t) => t[mark]! - t.mainEntry!);
    const ready = since('shellReady');
    const painted = since('shellPainted');
    const stages = ['ready', 'restored', 'windowCreated', 'shellLoaded', 'windowShown', 'shellReady', 'shellPainted'] as const;
    const breakdown = Object.fromEntries(stages.map((s) => [s, since(s).map(round)]));
    const beforeMain = all.map((t) => round(t.mainEntry! - t.processStart!));
    record({
      group: 'launch',
      name: 'Launch to sidebar ready (worst run)',
      scenario,
      motion: null,
      locked,
      checks: [check('worst run', max(ready), BUDGET.launchMs, { locked })],
      detail: { runs: ready.map(round), median: round(median(ready)), sinceMainEntry: breakdown, processStartToMainEntry: beforeMain },
    });
    record({
      group: 'launch',
      name: 'Launch to usable window, painted (worst run)',
      scenario,
      motion: null,
      locked,
      checks: [check('worst run', max(painted), BUDGET.launchMs, { display: true, locked })],
      detail: { runs: painted.map(round), median: round(median(painted)) },
    });
    if (!profile) {
      const created = since('windowCreated');
      record({
        group: 'launch',
        name: 'Launch to window created, fresh profile (median)',
        scenario,
        motion: null,
        locked,
        checks: [check('median', median(created), BUDGET.launchWindowMs, { locked })],
        detail: { runs: created.map(round), median: round(median(created)) },
      });
      record({
        group: 'launch',
        name: 'Launch to first page painted, fresh profile (median)',
        scenario,
        motion: null,
        locked,
        checks: [check('median', median(firstPage), BUDGET.launchFirstPageMs, { locked })],
        detail: { runs: firstPage.map(round), median: round(median(firstPage)) },
      });
    }
    if (!bareProfile) return;
    const total = all.map((t) => t.shellReady! - t.processStart!);
    const times = Math.round((100 * median(total)) / median(bare)) / 100;
    measured.launch = times;
    record({
      group: 'launch',
      name: `Launch to sidebar ready, against bare Electron (median of ${count})`,
      scenario,
      motion: null,
      locked,
      checks: [againstBaseline('median', times, BASELINE?.launch, launchLimit, '×')],
      detail: { chordMs: total.map(round), bareElectronMs: bare.map(round), medianChordMs: round(median(total)), medianBareElectronMs: round(median(bare)) },
    });
  };

  const endpoint = (dir: string | null) => (dir ? join(dir, 'agent-endpoint.json') : '');
  await runs('fresh profile', null, 2, undefined, {}, async (app, dir) => {
    expect(existsSync(endpoint(dir))).toBe(false);
    expect(await app.evaluate(() => (globalThis as unknown as { chordTestHooks: { agents(): Promise<{ serving: string | null }> } }).chordTestHooks.agents())).toMatchObject({ serving: null });
  });
  await runs('fresh profile, Agents on', null, 1, undefined, { CHORD_AGENTS: '1' }, async (app, dir) => {
    const agents = await app.evaluate(() => (globalThis as unknown as { chordTestHooks: { agents(): Promise<{ serving: string | null; connections: number; restricted: number | null }> } }).chordTestHooks.agents());
    expect(agents).toMatchObject({ connections: 0, restricted: null });
    expect(agents.serving).toBeTruthy();
    expect(existsSync(endpoint(dir))).toBe(true);
  });

  const profile = mkdtempSync(join(tmpdir(), 'chord-perf-'));
  const seeded = await launch({ CHORD_PERF_TABS: '200', CHORD_PERF_VISITS: String(VISITS) }, profile);
  try {
    const shell = await pageWhere(seeded, isShell);
    await expect(todaySize(shell.getByRole('tree', { name: 'Unpinned tabs' }))).toHaveAttribute('aria-setsize', '201', { timeout: 20_000 });
  } finally {
    await seeded.close();
  }
  const bareProfile = mkdtempSync(join(tmpdir(), 'chord-perf-'));
  await bareElectronLaunch(bareProfile);
  await runs('200 tabs restored', () => profile, 3, bareProfile);
});

const OWN_PROCESSES = ['main', 'shell', 'command bar', 'popover', 'hover preview', 'page', 'GPU', 'chord-data'] as const;
const UI_VIEWS: Record<string, string> = { shell: 'shell', overlay: 'command bar', popover: 'popover', preview: 'hover preview' };

async function processMemory(app: ElectronApplication): Promise<Map<string, number>> {
  const metrics = await app.evaluate(
    ({ app: electronApp, webContents }, { from, views }) => {
      const byPid = new Map<number, string>();
      for (const contents of webContents.getAllWebContents()) {
        const url = contents.getURL();
        const view = views[/^chord:\/\/([a-z]+)\//.exec(url)?.[1] ?? ''];
        if (view || url.startsWith(from)) byPid.set(contents.getOSProcessId(), view ?? 'page');
      }
      return electronApp.getAppMetrics().map((m) => ({
        pid: m.pid,
        name: m.type === 'Browser' ? 'main' : m.type === 'GPU' ? 'GPU' : m.name === 'Chord Data' ? 'chord-data' : (byPid.get(m.pid) ?? [m.type, m.name].filter(Boolean).join(' ')),
        kb: m.memory.privateBytes ?? m.memory.workingSetSize,
      }));
    },
    { from: site.origin, views: UI_VIEWS },
  );
  const status = (pid: number, key: string) => Number(new RegExp(`^${key}:\\s+(\\d+) kB`, 'm').exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? NaN);
  const memory = new Map<string, number>();
  for (const { pid, name, kb } of metrics) {
    const mb = (process.platform === 'linux' ? status(pid, 'RssAnon') + status(pid, 'VmSwap') : kb) / 1024;
    memory.set(name, (memory.get(name) ?? 0) + mb);
  }
  return memory;
}

async function collectGarbage(app: ElectronApplication): Promise<void> {
  for (const page of app.windows()) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('HeapProfiler.collectGarbage');
    await cdp.detach();
  }
  await app.evaluate(() => {
    process.getBuiltinModule('v8').setFlagsFromString('--expose-gc');
    (process.getBuiltinModule('vm').runInNewContext('gc') as () => void)();
  });
}

test("memory: Chord's own processes, idle with one window and one page", async () => {
  test.setTimeout(180_000);
  cpuBusy = await measureCpuBusy();
  const launches: Map<string, number>[] = [];
  for (let i = 0; i < 3; i++) {
    const app = await launch({});
    try {
      await launchTimings(app);
      const loaded = () =>
        app.evaluate(
          ({ webContents }, from) => webContents.getAllWebContents().filter((c) => (c.getURL().startsWith(from) || /^chord:\/\/(shell|overlay|popover|preview)\//.test(c.getURL())) && !c.isLoading()).length,
          site.origin,
        );
      await expect.poll(loaded, { timeout: 30_000 }).toBe(5);
      await new Promise((done) => setTimeout(done, 3000));
      const gpu = (await processMemory(app)).get('GPU') ?? NaN;
      await collectGarbage(app);
      await new Promise((done) => setTimeout(done, 1000));
      const memory = await processMemory(app);
      memory.set('GPU', gpu);
      launches.push(memory);
    } finally {
      await app.close();
    }
  }
  const memoryMb: Record<string, number> = {};
  for (const name of new Set(launches.flatMap((m) => [...m.keys()]))) memoryMb[name] = round(median(launches.map((m) => m.get(name) ?? NaN).filter(Number.isFinite)));
  measured.memoryMb = Object.fromEntries(OWN_PROCESSES.filter((name) => Number.isFinite(memoryMb[name])).map((name) => [name, memoryMb[name]!]));
  for (const name of OWN_PROCESSES) {
    record({
      group: 'memory',
      name: `Memory at idle: ${name}`,
      scenario: 'one window, one page',
      motion: null,
      locked: null,
      checks: [againstBaseline('private', memoryMb[name] ?? NaN, BASELINE?.memoryMb?.[name], memoryLimit, 'MB')],
      detail: { launches: launches.map((m) => round(m.get(name) ?? NaN)) },
    });
  }
});

/* ---------- Frame preloads ---------- */

/**
 * The session's frame preloads (Chord's page preload, the extensions' and the passwords sentinel) load in every frame
 * of a tab, and each acts only where it's meant (#922). A news page with 60 frames, each on a site of its own and so in
 * a process of its own (S17 §5's), loaded in a fresh hidden window on the tabs' session with them in subframes and
 * without, in 16 passes of one each, alternated: the page's load time, the median frame's time to its first script (a
 * preload runs before it), the memory of the processes the page's frames are in, once idle, and their CPU time. Each
 * on − off is the median of the passes' own (a pass's two loads side by side), held to the same runner's baseline
 * (perf-baseline.json, framePreloadsLimit).
 */
const PASSES = 16;
const FRAME_SCRIPTS = `chrome.storage.sync.get(null, () => {}); chrome.storage.onChanged.addListener(() => {});`;
for (const [key, name, scenario] of [
  ['framePreloads', 'frame preloads', 'a page, 60 other sites’ frames'],
  // With an extension's script in each that uses `storage`: what the view of `storage.sync` adds there too (#1017).
  ['frameScripts', 'frame preloads and an extension’s script', 'a page, 60 other sites’ frames, an extension’s script in each'],
] as const) test(`${name}: a page with 60 other sites’ frames, with the preloads in subframes against without`, async () => {
  test.setTimeout(900_000);
  const folder = mkdtempSync(join(tmpdir(), 'chord-perf-extension-'));
  writeFileSync(join(folder, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Chord Perf Scripts', version: '1.0', permissions: ['storage'], content_scripts: [{ matches: ['http://*.test/*'], js: ['c.js'], all_frames: true, run_at: 'document_start' }] }));
  writeFileSync(join(folder, 'c.js'), FRAME_SCRIPTS);
  // Each ad's site, and each of its frames', is this machine.
  const app = await launch(key === 'frameScripts' ? { CHORD_LOAD_EXTENSION: folder } : {}, undefined, ['--host-resolver-rules=MAP *.test 127.0.0.1']);
  try {
    await pageWhere(app, (u) => u.startsWith(site.origin));
    await app.evaluate(({ webContents }, from) => {
      const tabs = webContents.getAllWebContents().find((c) => c.getURL().startsWith(from))!.session;
      (globalThis as unknown as { framesSession: Electron.Session }).framesSession = tabs;
    }, site.origin);
    if (key === 'frameScripts') await expect.poll(() => app.evaluate(() => (globalThis as unknown as { framesSession: Electron.Session }).framesSession.extensions.getAllExtensions().some((e) => e.name === 'Chord Perf Scripts')), { timeout: 20_000 }).toBe(true);
    const load = async (inSubframes: boolean) => {
      const r = await app.evaluate(async ({ BrowserWindow }, [url, on]) => {
        const session = (globalThis as unknown as { framesSession: Electron.Session }).framesSession;
        const win = new BrowserWindow({ show: false, width: 1280, height: 800, webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, nodeIntegrationInSubFrames: on } });
        (globalThis as unknown as { framesWindow: Electron.BrowserWindow }).framesWindow = win;
        await win.loadURL(url);
        const read = () => win.webContents.executeJavaScript('({ firsts: window.firsts.slice(), load: (() => { const n = performance.getEntriesByType("navigation")[0]; return n ? n.loadEventEnd - n.startTime : NaN; })() })') as Promise<{ firsts: number[]; load: number }>;
        let page = await read();
        for (let i = 0; i < 150 && (page.firsts.length < 60 || win.webContents.mainFrame.framesInSubtree.length < 61); i++) page = await new Promise((done) => setTimeout(() => done(read()), 100));
        return { ...page, frames: win.webContents.mainFrame.framesInSubtree.length, urls: win.webContents.mainFrame.framesInSubtree.map((f) => `${f.url} ${f.origin} ${f.osProcessId}`) };
      }, [`${site.origin}/frames/61`, inSubframes] as const);
      await new Promise((done) => setTimeout(done, 1500));
      const memoryMb = await app.evaluate(({ app: electronApp }) => {
        const win = (globalThis as unknown as { framesWindow: Electron.BrowserWindow }).framesWindow;
        const pids = new Set(win.webContents.mainFrame.framesInSubtree.map((f) => f.osProcessId));
        return electronApp.getAppMetrics().filter((m) => pids.has(m.pid)).map((m) => ({ pid: m.pid, kb: m.memory.privateBytes ?? m.memory.workingSetSize, cpuS: m.cpu.cumulativeCPUUsage ?? NaN }));
      });
      await app.evaluate(() => (globalThis as unknown as { framesWindow: Electron.BrowserWindow }).framesWindow.destroy());
      const status = (pid: number, key: string) => Number(new RegExp(`^${key}:\\s+(\\d+) kB`, 'm').exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? NaN);
      const mb = memoryMb.reduce((sum, { pid, kb }) => sum + (process.platform === 'linux' ? status(pid, 'RssAnon') + status(pid, 'VmSwap') : kb) / 1024, 0);
      expect([r.frames, r.firsts.length], r.urls.join('\n')).toEqual([61, 60]);
      expect(r.firsts).toHaveLength(60);
      return { loadMs: r.load, firstScriptMs: median(r.firsts), memoryMb: mb, processes: memoryMb.length, cpuS: memoryMb.reduce((sum, { cpuS }) => sum + cpuS, 0) };
    };
    type One = Awaited<ReturnType<typeof load>>;
    const runs = { off: [] as One[], on: [] as One[] };
    // One of each first, not counted: the first loads warm the caches.
    await load(false);
    await load(true);
    for (let pass = 0; pass < PASSES; pass++) for (const on of pass % 2 ? [true, false] : [false, true]) runs[on ? 'on' : 'off'].push(await load(on));
    // Each pass's on − off, and their median: a runner's loads drift by more than the cost over a run (2.4 s to 2.0 s on
    // Windows x64), which a median of each side apart takes in, and a pass's two loads, side by side, don't.
    const delta = (k: 'loadMs' | 'firstScriptMs' | 'memoryMb') => round(median(runs.on.map((on, i) => on[k] - runs.off[i]![k]).filter(Number.isFinite)));
    // Held to what the same runner measured before (perf-baseline.json), as launch and memory are.
    const cost = { pageLoadMs: delta('loadMs'), firstScriptMs: delta('firstScriptMs'), memoryMb: delta('memoryMb') };
    measured[key] = cost;
    record({
      group: 'preloads',
      name: key === 'framePreloads' ? 'Frame preloads in subframes' : 'Frame preloads and an extension’s script in subframes',
      scenario,
      motion: null,
      locked: null,
      checks: [
        againstBaseline('page load, on − off', cost.pageLoadMs, BASELINE?.[key]?.pageLoadMs, (b) => framePreloadsLimit(b, 'ms'), 'ms'),
        againstBaseline('frame’s first script, on − off', cost.firstScriptMs, BASELINE?.[key]?.firstScriptMs, (b) => framePreloadsLimit(b, 'ms'), 'ms'),
        againstBaseline('page’s processes memory, on − off', cost.memoryMb, BASELINE?.[key]?.memoryMb, (b) => framePreloadsLimit(b, 'MB'), 'MB'),
      ],
      detail: Object.fromEntries(
        (['off', 'on'] as const).flatMap((side) => [
          [`${side}LoadMs`, runs[side].map((x) => round(x.loadMs))],
          [`${side}FirstScriptMs`, runs[side].map((x) => round(x.firstScriptMs))],
          [`${side}MemoryMb`, runs[side].map((x) => round(x.memoryMb))],
          [`${side}Processes`, runs[side].map((x) => x.processes)],
          [`${side}CpuS`, runs[side].map((x) => round(x.cpuS))],
        ]),
      ),
    });
  } finally {
    await app.close();
  }
});

/* ---------- An extension's own frames ---------- */

/**
 * An extension's page with 5 frames of its own pages in its markup (#941): each frame shows a blank page of its own before
 * its document (Chord's main, extensions/fresh-frames.ts), and the page's load waits for them (the extensions' preload).
 * Ten loads, after one not counted, in a fresh hidden window on the tabs' session: until the page hears its load, held to
 * the same runner's baseline (perf-baseline.json, framePreloadsLimit).
 */
test('own frames: an extension page with 5 frames of its own pages in its markup', async () => {
  test.setTimeout(300_000);
  const folder = mkdtempSync(join(tmpdir(), 'chord-perf-extension-'));
  writeFileSync(join(folder, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Chord Perf Frames', version: '1.0' }));
  writeFileSync(join(folder, 'page.html'), `<!doctype html><script src="page.js"></script>${[1, 2, 3, 4, 5].map((i) => `<iframe src="frame.html?${i}"></iframe>`).join('')}`);
  writeFileSync(join(folder, 'page.js'), `addEventListener('load', () => { window.heard = performance.now(); });`);
  writeFileSync(join(folder, 'frame.html'), '<!doctype html><p>frame</p>');
  const app = await launch({ CHORD_LOAD_EXTENSION: folder });
  try {
    await pageWhere(app, (u) => u.startsWith(site.origin));
    const id = async () =>
      app.evaluate(({ webContents }, from) => {
        const session = webContents.getAllWebContents().find((c) => c.getURL().startsWith(from))!.session;
        (globalThis as unknown as { framesSession: Electron.Session }).framesSession = session;
        return session.extensions.getAllExtensions().find((e) => e.name === 'Chord Perf Frames')?.id ?? null;
      }, site.origin);
    await expect.poll(id).toBeTruthy();
    const url = `chrome-extension://${await id()}/page.html`;
    const once = () =>
      app.evaluate(async ({ BrowserWindow }, u) => {
        const session = (globalThis as unknown as { framesSession: Electron.Session }).framesSession;
        // As a tab's page is made (PAGE_PREFERENCES in tabs.ts): the session's preloads in its frames too.
        const win = new BrowserWindow({ show: false, width: 1280, height: 800, webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, nodeIntegrationInSubFrames: true } });
        await win.loadURL(u);
        let heard: number | null = null;
        for (let i = 0; i < 250 && heard === null; i++) {
          heard = (await win.webContents.executeJavaScript('window.heard ?? null')) as number | null;
          if (heard === null) await new Promise((done) => setTimeout(done, 20));
        }
        const frames = win.webContents.mainFrame.framesInSubtree.slice(1).map((f) => f.url.replace(/^chrome-extension:\/\/[a-p]+/, ''));
        win.destroy();
        return { heard, frames };
      }, url);
    await once();
    const runs: number[] = [];
    for (let pass = 0; pass < 10; pass++) {
      const r = await once();
      expect(r.frames.sort()).toEqual([1, 2, 3, 4, 5].map((i) => `/frame.html?${i}`));
      expect(r.heard).not.toBeNull();
      runs.push(r.heard!);
    }
    const loadMs = round(median(runs));
    measured.ownFrames = { loadMs };
    record({
      group: 'preloads',
      name: 'Extension page with frames of its own',
      scenario: 'an extension page, 5 frames of its own pages in its markup',
      motion: null,
      locked: null,
      checks: [againstBaseline('until the page hears its load', loadMs, BASELINE?.ownFrames?.loadMs, (b) => framePreloadsLimit(b, 'ms'), 'ms')],
      detail: { runs: runs.map(round) },
    });
  } finally {
    await app.close();
  }
});

