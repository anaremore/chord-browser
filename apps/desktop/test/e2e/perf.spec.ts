/**
 * Performance budgets (ARCHITECTURE.md §1 and §15.5, DESIGN.md §6.7): launch,
 * the command bar, and the shell's frames during the interactions of DESIGN.md
 * §6.5, with a typical sidebar (20 Today tabs) and a full one (200), motion on
 * and off.
 *
 * Writes test-results/perf.json and prints a table. Counts (renders in a
 * frame, page moves, late results) don't depend on the machine, so a miss
 * fails anywhere, CI included. Times only report, because CI runners are
 * noisy; with CHORD_PERF_ENFORCE=1 (on reference hardware) a time over its
 * budget fails too. Memory at idle and warm launches are held to what the
 * same runner measured before (perf-baseline.json, baselines.ts) instead of
 * a budget. How to run it and read the report: docs/testing/performance.md.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { availableParallelism, cpus, release, tmpdir, totalmem } from 'node:os';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type CDPSession, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { appendRecords, writeSnapshot, writeSyncFile, type DataRecord, type OwnSegment, type SyncFs } from '@chord/core';
import { nodeCrypto } from '@chord/data/crypto';
import { grew, launchLimit, memoryLimit, runnerKey, UPDATE_COMMAND, type Baselines, type Measured } from './baselines';
import { browserPid, busiestWindow, frameIntervals, framesOf, insideLongestTask, layoutsOf, longestTask, profile, trace, type Frame, type TraceEvent } from './frames';
import { failOnMainErrors, watchForMainErrors } from './main-errors';

failOnMainErrors();

const appDir = resolve(import.meta.dirname, '../..');
const ENFORCE = process.env['CHORD_PERF_ENFORCE'] === '1';
/** Also sample the shell's CPU during each interaction and report where its time goes (slows it a little; for finding costs). */
const PROFILE = process.env['CHORD_PERF_PROFILE'] === '1';
/** ARCHITECTURE.md §1. */
const BUDGET = { launchMs: 1500, launchWindowMs: 550, launchFirstPageMs: 750, commandBarOpenMs: 50, historyKeystrokeMs: 16, frameMs: 16, fastFrameMs: 8 } as const;
/**
 * The passwords sentinel (S17 §8; M0 §6 measured nothing: 0.1 ms, memory within ±0.3 MB): its built size, and what it adds
 * to a page without a sign-in field, with it registered against without, alternated in one launch.
 */
const SENTINEL = { sizeKb: 4, pageMemoryMb: 1.5, pageLoadMs: 2 } as const;
/**
 * The frame preloads in every frame (#922): what they add to a page with 20 other sites' frames, with them against
 * without, alternated in one launch, a fresh window each load: the page's load, a frame's first script, and the
 * memory of the page's processes. Budgets from CI's runs on Linux x64 X11 and Windows x64.
 */
const FRAME_PRELOADS = { pageLoadMs: 30, firstScriptMs: 30, memoryMb: 25 } as const;
/** Long enough for the slowest functional spring (`gentle`, 417 ms) to settle. */
const SETTLE_MS = 700;
const VISITS = 2000;

/* ---------- The report ---------- */

/**
 * `no data`: nothing was measured (a headless runner may paint no frames); enforced runs count it as a miss.
 * `no baseline`: held to a baseline this runner doesn't have (perf-baseline.json), so only reported.
 */
type Status = 'pass' | 'miss' | 'needs an unlocked run' | 'needs a 120 Hz display' | 'no data' | 'no baseline';

interface Check {
  /** What's measured, e.g. "frame work". */
  label: string;
  value: number;
  /** The budget: the value is held to at most this. */
  limit: number;
  unit: 'ms' | 'late' | 'renders' | 'moves' | 'MB' | 'KB' | '×' | 'rows';
  status: Status;
  /** Held to this runner's baseline rather than a budget: what it measured before (`limit` adds the margin). */
  baseline?: number;
}

interface Row {
  group: 'launch' | 'command bar' | 'frames' | 'renders' | 'page view' | 'memory' | 'passwords' | 'export' | 'import' | 'sync' | 'snapshot' | 'preloads';
  name: string;
  scenario: string;
  motion: 'on' | 'off' | null;
  /** The screen was locked when this was measured (Windows: LogonUI.exe is running), or null if unknown. */
  locked: boolean | null;
  /** How busy the machine's CPUs were just before (%, all cores, Chord idle): other work makes every number noisier. */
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
  /** The median gap between frames while the shell is idle but animating nothing: what the display allows. */
  idleFrameMs: number | null;
}

const rows: Row[] = [];
let environment: Environment | null = null;

/** Whether the Windows session is locked: the logon screen covers it, and Chromium paints to a slow virtual display. */
function screenLocked(): boolean | null {
  if (process.platform !== 'win32') return null;
  try {
    return /LogonUI\.exe/i.test(execFileSync('tasklist', ['/FI', 'IMAGENAME eq LogonUI.exe', '/NH'], { encoding: 'utf8' }));
  } catch {
    return null;
  }
}

/**
 * Budgets that don't depend on the display are always held. Ones that do
 * (time to a painted frame, a frame's work, frame rate) need the screen on: a
 * locked Windows session paints to a virtual display at about 55 Hz. The
 * 120 Hz frame budget needs a display that fast.
 */
function check(
  label: string,
  value: number,
  limit: number,
  { display = false, fast = false, locked, unit = 'ms' }: { display?: boolean; fast?: boolean; locked: boolean | null; unit?: Check['unit'] },
): Check {
  const hz = environment?.display?.hz ?? 0;
  let status: Status = value <= limit ? 'pass' : 'miss';
  if (!Number.isFinite(value)) status = 'no data';
  else if ((display || fast) && locked) status = 'needs an unlocked run';
  else if (fast && hz < 120) status = 'needs a 120 Hz display';
  return { label, value: round(value), limit, unit, status };
}

/** This runner's baseline for memory and warm launches, if it has one (baselines.ts says which runners can). */
const RUNNER = runnerKey(process.platform, process.arch, process.env, availableParallelism());
const BASELINE = RUNNER ? (JSON.parse(readFileSync(resolve(import.meta.dirname, 'perf-baseline.json'), 'utf8')) as Baselines)[RUNNER] : undefined;
/** What this run measured, in the baseline's terms: perf.json's `measured`, which `perf:baseline` takes in. */
const measured: Omit<Measured, 'runner'> = {};

/** Held to this runner's baseline plus its margin; with no baseline, reported only. */
function againstBaseline(label: string, value: number, base: number | undefined, limit: (base: number) => number, unit: Check['unit']): Check {
  if (base === undefined) return { label, value, limit: NaN, unit, status: 'no baseline' };
  const max = limit(base);
  return { label, value, limit: max, unit, status: !Number.isFinite(value) ? 'no data' : value <= max ? 'pass' : 'miss', baseline: base };
}

/** CPU use over `ms`, all cores, as a percentage. Taken before each test, while Chord sits idle. */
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
      const what = `${row.name} (${row.scenario}, ${RUNNER})`;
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
const percentile = (xs: readonly number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]! : NaN;
};
const max = (xs: readonly number[]) => (xs.length ? Math.max(...xs) : NaN);

test.afterAll(() => {
  const out = resolve(appDir, 'test-results');
  mkdirSync(out, { recursive: true });
  const file = join(out, 'perf.json');
  // A failed test restarts Playwright's worker, and this file's state with it; the measures the worker
  // before it took are already in the report (Playwright empties test-results when a run starts).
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
    measured: RUNNER && (all.launch !== undefined || all.memoryMb) ? { ...all, runner: RUNNER } : null,
    results: rows,
  };
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
  console.log(table());
});

/** One line per measure: each check as `label value/budget STATUS` (ok, MISS, or what it needs). */
function table(): string {
  const env = environment;
  const busy = rows.map((r) => r.cpuBusy);
  const lines = [
    `Performance (${ENFORCE ? 'enforced' : 'report only'}): ${env?.cpu ?? '?'}; display ${env?.display?.hz ?? '?'} Hz, idle frame ${env?.idleFrameMs ?? '?'} ms` +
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

/* ---------- Launching ---------- */

/** A page that repaints a full-size canvas every frame: moving gradients and a few hundred shapes, a stand-in for video. */
const PLAYING = `<title>Playing</title><style>html,body{margin:0;height:100%;overflow:hidden;background:#000}canvas{display:block;width:100vw;height:100vh}</style>
<canvas></canvas><script>
const canvas = document.querySelector('canvas');
const g = canvas.getContext('2d');
const fit = () => { canvas.width = innerWidth * devicePixelRatio; canvas.height = innerHeight * devicePixelRatio; };
addEventListener('resize', fit);
fit();
const draw = (t) => {
  const w = canvas.width, h = canvas.height;
  const fill = g.createLinearGradient(0, 0, w, h);
  fill.addColorStop(0, 'hsl(' + (t / 20) % 360 + ' 60% 40%)');
  fill.addColorStop(1, 'hsl(' + (t / 20 + 120) % 360 + ' 60% 30%)');
  g.fillStyle = fill;
  g.fillRect(0, 0, w, h);
  for (let i = 0; i < 300; i++) {
    g.fillStyle = 'hsla(' + (i * 7 + t / 10) % 360 + ' 70% 60% / 0.5)';
    g.beginPath();
    g.arc((Math.sin(t / 900 + i) * 0.5 + 0.5) * w, (Math.cos(t / 700 + i * 1.3) * 0.5 + 0.5) * h, 20 + (i % 40), 0, 2 * Math.PI);
    g.fill();
  }
  requestAnimationFrame(draw);
};
requestAnimationFrame(draw);
</script>`;

/** Made-up pages for the seeded tabs (CHORD_PERF_TABS), so nothing needs the network. */
function startSite(): Promise<{ server: Server; origin: string }> {
  const server = createServer((req, res) => {
    const n = /^\/perf\/(\d+)$/.exec(req.url ?? '')?.[1];
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    // A sign-in page, for the passwords agent's cost when it wakes (S17 §8).
    if (req.url === '/signin') return void res.end('<title>Sign in</title><form><input name="email" type="email"><input name="password" type="password"><button>Sign in</button></form>');
    // A page with 20 other sites' frames (localhost is another site than 127.0.0.1), each saying when its first
    // script ran, for the frame preloads' cost (#922).
    if (req.url === '/frames/20') {
      const port = (server.address() as AddressInfo).port;
      return void res.end(
        `<title>Frames</title><script>window.firsts=[];addEventListener('message',(e)=>firsts.push(e.data))</script><h1>Frames</h1>${`<iframe src="http://localhost:${port}/frame-ad" style="width:300px;height:60px"></iframe>`.repeat(20)}`,
      );
    }
    if (req.url === '/frame-ad') return void res.end(`<script>parent.postMessage(performance.now(),'*')</script><p>${'An ad. '.repeat(20)}</p>`);
    // Peek over a page that draws every frame, as a playing video does (the *peek:* test).
    if (req.url === '/peek-from') return void res.end('<title>Peek from</title><p><a id="playing" href="/playing">Playing</a></p>');
    if (req.url === '/playing') return void res.end(PLAYING);
    // An agent's snapshot of a heavy page (#502): 400 icon buttons (2,800 SVG elements) and 400 labelled fields.
    if (req.url === '/svg-icons')
      return void res.end(
        '<title>Icons</title><main>' +
          Array.from({ length: 400 }, (_, i) => `<button aria-label="Icon ${i}"><svg width=16 height=16 viewBox="0 0 16 16"><g><path d="M0 0h16v16H0z"/><circle cx=8 cy=8 r=4 /><rect x=2 y=2 width=4 height=4 /><line x1=0 y1=0 x2=16 y2=16 /><polyline points="0,16 8,8 16,16" /></g></svg></button><label>Field ${i} <input name="f${i}"></label>`).join('') +
          '</main>',
      );
    res.end(n ? `<title>Page ${n}</title><h1>Page ${n}</h1><p>${'Words on a page. '.repeat(40)}</p>` : '<title>Home</title><p>Home</p>');
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done({ server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })));
}

let site: { server: Server; origin: string };
test.beforeAll(async () => {
  site = await startSite();
});
test.afterAll(() => site.server.close());

async function launch(env: Record<string, string>, profile = mkdtempSync(join(tmpdir(), 'chord-perf-'))): Promise<ElectronApplication> {
  // A fresh profile per launch unless a run reuses one: tests never touch a developer's real data.
  const childEnv: Record<string, string> = {
    ...(process.env as Record<string, string>),
    CHORD_USER_DATA: profile,
    CHORD_HOME_URL: `${site.origin}/`,
    CHORD_E2E_HOOKS: '1',
    // The assistant's panel opens without looking for a real Claude Code or Codex on this machine (paths that don't exist).
    CHORD_ASSISTANT_CLAUDE: join(profile, 'no-claude'),
    CHORD_ASSISTANT_CODEX: join(profile, 'no-codex'),
    ...env,
  };
  delete childEnv['ELECTRON_RUN_AS_NODE'];
  return watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir, '--no-first-run'], env: childEnv, cwd: appDir }));
}

/**
 * Electron alone, from its process starting to one small page loaded in a
 * window (test/fixtures/bare-electron): how fast this machine launches
 * anything at that moment, so Chord's launch can be judged against it.
 */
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
const isOverlay = (url: string) => url.startsWith('chord://overlay') || url.includes('/overlay/index.html');
const isSettings = (url: string) => url.startsWith('chord://settings') || url.includes('/settings/index.html');

type LaunchTimings = Partial<Record<'processStart' | 'mainEntry' | 'ready' | 'restored' | 'windowCreated' | 'shellLoaded' | 'windowShown' | 'shellReady' | 'shellPainted', number>>;

/** Polls until `ready` or `ms` pass, without failing: a measure that never comes is reported as "no data". */
async function settled(ready: () => Promise<boolean>, ms: number): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until && !(await ready())) await new Promise((done) => setTimeout(done, 100));
}

/** Main's launch marks (src/main/perf.ts), once the shell is ready and, if it paints at all, has painted. */
async function launchTimings(app: ElectronApplication): Promise<LaunchTimings> {
  const read = () => app.evaluate(() => (globalThis as { chordTestHooks?: { launch(): LaunchTimings } }).chordTestHooks?.launch() ?? null);
  await expect.poll(async () => (await read())?.shellReady ?? null, { timeout: 30_000 }).not.toBeNull();
  await settled(async () => (await read())?.shellPainted !== undefined, 10_000);
  return (await read())!;
}

/** When the home page (the test site's) first painted, ms since the epoch: its `performance.timeOrigin` plus its FCP. */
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

/** On screen, focused, and never throttled as a background page: frames are measured as they'd be in use. */
async function bringToFront(app: ElectronApplication, shell: Page): Promise<void> {
  await app.evaluate(({ BaseWindow, webContents }) => {
    const w = BaseWindow.getAllWindows()[0]!;
    w.show();
    w.focus();
    w.moveTop();
    for (const c of webContents.getAllWebContents()) c.setBackgroundThrottling(false);
  });
  await expect.poll(() => shell.evaluate(() => document.visibilityState)).toBe('visible');
}

/**
 * Motion on or off, whatever the OS says: main's reduced-motion setting is
 * replaced and announced (renderers re-read it live), and the pages' own
 * `prefers-reduced-motion` follows, for Motion's `reducedMotion="user"`.
 */
async function setMotion(app: ElectronApplication, shell: Page, overlay: Page, on: boolean): Promise<void> {
  await app.evaluate(({ nativeTheme, systemPreferences }, reduced) => {
    systemPreferences.getAnimationSettings = () => ({ shouldRenderRichAnimation: !reduced, scrollAnimationsEnabledBySystem: !reduced, prefersReducedMotion: reduced, prefersAnimatedImagesStartPaused: reduced });
    nativeTheme.emit('updated');
  }, !on);
  for (const page of [shell, overlay]) await page.emulateMedia({ reducedMotion: on ? 'no-preference' : 'reduce' });
  await expect.poll(() => shell.evaluate(() => document.documentElement.hasAttribute('data-reduced-motion'))).toBe(!on);
  await expect.poll(() => shell.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(!on);
}

async function readEnvironment(app: ElectronApplication, shell: Page): Promise<Environment> {
  const info = await app.evaluate(({ BaseWindow, screen }) => {
    const d = screen.getDisplayMatching(BaseWindow.getAllWindows()[0]!.getBounds());
    return {
      display: { hz: d.displayFrequency, width: d.size.width, height: d.size.height, scale: d.scaleFactor },
      electron: process.versions.electron,
      chromium: process.versions.chrome,
    };
  });
  const idle = await frameIntervals(shell, () => shell.waitForTimeout(1000));
  return {
    os: `${process.platform} ${release()}`,
    cpu: cpus()[0]?.model.trim() ?? 'unknown',
    cores: cpus().length,
    memoryGb: Math.round(totalmem() / 2 ** 30),
    ...info,
    idleFrameMs: round(median(idle)),
  };
}

/* ---------- Launch ---------- */

test('launch: from main entry to a usable window', async () => {
  test.setTimeout(300_000);
  cpuBusy = await measureCpuBusy();
  /** With `bareProfile`, bare Electron launches before each of Chord's, and the median of Chord's is held to its baseline against them. */
  const runs = async (scenario: string, profile: (() => string) | null, count: number, bareProfile?: string, env: Record<string, string> = {}, inspect?: (app: ElectronApplication, profile: string | null) => Promise<void>) => {
    const all: LaunchTimings[] = [];
    /** The home page's first contentful paint, from main's entry (the launch marks' clock is the epoch's, as the page's). */
    const firstPage: number[] = [];
    const bare: number[] = [];
    let locked: boolean | null = null;
    for (let i = 0; i < count; i++) {
      locked = screenLocked() || locked;
      // In turns, so a busy moment on the machine slows both.
      if (bareProfile) bare.push(await bareElectronLaunch(bareProfile));
      const dir = profile ? profile() : mkdtempSync(join(tmpdir(), 'chord-perf-'));
      const app = await launch(env, dir);
      try {
        const timings = await launchTimings(app);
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
    // Where the time goes, run by run: each milestone after main's first line.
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
    // A fresh profile's launch (#583): its window, and its first page, which waits for its chord's ad-blocking rules to
    // be applied (#189; about 200 ms of the window's time on a first launch, accepted on #581). Main measured 440 ms and
    // about 630 ms in the Linux container; the budgets hold those with a margin, so a regression on this path shows.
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
    // From the process starting, so what runs before main's first line counts too. Times vary from machine to
    // machine, and between CI's runners of one kind; Chord's launch against Electron's own on the same machine varies far less.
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

  // Outside agents (S18) off, the default: no pipe and nothing written for them. On: one pipe and one token file, and
  // nothing else until an agent connects; the launch is reported beside the plain one (held by the same budget).
  const endpoint = (dir: string | null) => (dir ? join(dir, 'agent-endpoint.json') : '');
  await runs('fresh profile', null, 3, undefined, {}, async (app, dir) => {
    expect(existsSync(endpoint(dir))).toBe(false);
    expect(await app.evaluate(() => (globalThis as unknown as { chordTestHooks: { agents(): Promise<{ serving: string | null }> } }).chordTestHooks.agents())).toMatchObject({ serving: null });
  });
  await runs('fresh profile, Agents on', null, 3, undefined, { CHORD_AGENTS: '1' }, async (app, dir) => {
    const agents = await app.evaluate(() => (globalThis as unknown as { chordTestHooks: { agents(): Promise<{ serving: string | null; connections: number; restricted: number | null }> } }).chordTestHooks.agents());
    expect(agents).toMatchObject({ connections: 0, restricted: null });
    expect(agents.serving).toBeTruthy();
    expect(existsSync(endpoint(dir))).toBe(true);
  });

  // A profile with 200 Today tabs and a used history, restored at launch.
  const profile = mkdtempSync(join(tmpdir(), 'chord-perf-'));
  const seeded = await launch({ CHORD_PERF_TABS: '200', CHORD_PERF_VISITS: String(VISITS) }, profile);
  try {
    const shell = await pageWhere(seeded, isShell);
    await expect(todaySize(shell.getByRole('tree', { name: 'Unpinned tabs' }))).toHaveAttribute('aria-setsize', '201', { timeout: 20_000 });
  } finally {
    await seeded.close();
  }
  // Warm launches: the profile, the disk cache and the OS's file cache are as a day's second launch finds them.
  const bareProfile = mkdtempSync(join(tmpdir(), 'chord-perf-'));
  await bareElectronLaunch(bareProfile);
  await runs('200 tabs restored', () => profile, 7, bareProfile);
});

/* ---------- Memory ---------- */

/**
 * Chord's own processes, held to the runner's baseline: main, the window's
 * views of Chord's UI (a renderer each), the GPU process, chord-data's
 * utility process, and the page's renderer, as Chord's scripts run in every
 * page. Chromium's other utilities (the network service and the like) are reported only.
 */
const OWN_PROCESSES = ['main', 'shell', 'command bar', 'popover', 'hover preview', 'page', 'GPU', 'chord-data'] as const;
const UI_VIEWS: Record<string, string> = { shell: 'shell', overlay: 'command bar', popover: 'popover', preview: 'hover preview' };

/**
 * Each process's private memory, MB, the way Chromium counts its own
 * footprint: on Linux its anonymous memory and swap (/proc's RssAnon and
 * VmSwap), on Windows its private bytes, on macOS (reported only) its
 * resident set. Private pages from smaps_rollup made main and the GPU process
 * jump 10–16 MB from launch to launch: a library's pages count as private
 * only while no other process on the machine maps them.
 */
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

/** A full garbage collection in main and in every renderer, so what's measured is what's kept, not what's waiting to go. */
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
      // The page has loaded, and so have the window's four views of Chord's UI.
      const loaded = () =>
        app.evaluate(
          ({ webContents }, from) => webContents.getAllWebContents().filter((c) => (c.getURL().startsWith(from) || /^chord:\/\/(shell|overlay|popover|preview)\//.test(c.getURL())) && !c.isLoading()).length,
          site.origin,
        );
      await expect.poll(loaded, { timeout: 30_000 }).toBe(5);
      await new Promise((done) => setTimeout(done, 3000));
      // The GPU process first: attaching DevTools to collect garbage makes the views paint again, which grew it by 3.5 MB.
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
  // The median of three launches, process by process.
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
  const others = Object.entries(memoryMb).filter(([name]) => !(OWN_PROCESSES as readonly string[]).includes(name));
  record({ group: 'memory', name: 'Memory at idle: other processes (reported only)', scenario: 'one window, one page', motion: null, locked: null, checks: [], detail: Object.fromEntries(others) });
});

/* ---------- Snapshot ---------- */

/**
 * An agent's snapshot of a heavy page (#502), as a multiple of a plain walk of the same page in the same world (the
 * hook's baseline: checkVisibility and computed style per element, 8 times over), alternated so load falls on both,
 * past the first 20 (#599 round 1: the walk's functions are still being optimized then, about 0.50×). Held on every
 * runner as a ratio, loosely: in the Linux container 0.41–0.45× on 4 CPUs and up to 0.52× on 1 (Fable's), against
 * 0.585–0.65× compiled anew for each snapshot, as before #502 (CI's main runs, every platform). What carries "made once"
 * is the check beside it, which doesn't depend on the machine: the walk is in the document, a function, the same one
 * from one snapshot to the next.
 */
const SNAPSHOT_HEAVY_RATIO = 0.7;
/** Snapshots taken, and how many of the first are left out (warm-up). */
const SNAPSHOT_HEAVY_RUNS = { runs: 40, skip: 20 } as const;

test('snapshot: an agent’s outline of a heavy page, against a plain walk of it', async () => {
  test.setTimeout(180_000);
  cpuBusy = await measureCpuBusy();
  const app = await launch({});
  try {
    await launchTimings(app);
    const page = await pageWhere(app, (u) => u.startsWith(site.origin));
    const url = `${site.origin}/svg-icons`;
    await page.goto(url);
    const timed = (await app.evaluate(
      (_electron, [u, runs]) => (globalThis as unknown as { chordTestHooks: { agentSnapshotTimes(u: string, r: number): Promise<unknown> } }).chordTestHooks.agentSnapshotTimes(u, runs),
      [url, SNAPSHOT_HEAVY_RUNS.runs] as const,
    )) as { times: number[]; walk: number[]; nodes: number; cut: Record<string, boolean> | null } | null;
    expect(timed, 'the page’s snapshot').not.toBeNull();
    const snapshotMs = median(timed!.times.slice(SNAPSHOT_HEAVY_RUNS.skip));
    const walkMs = median(timed!.walk.slice(SNAPSHOT_HEAVY_RUNS.skip));
    // Made once (#599 round 1, S1): the walk kept in the document (Chord's world, 4400), a function, and the same one
    // after another snapshot.
    const walkKept = () =>
      app.evaluate(
        ({ webContents }, u) =>
          webContents
            .getAllWebContents()
            .find((c) => c.getURL() === u)!
            .executeJavaScriptInIsolatedWorld(4400, [{ code: `(() => { const f = globalThis[Symbol.for('__chordSnapshotWalkBoxes')]; const was = globalThis.__perfWalkSeen; globalThis.__perfWalkSeen = f; return { fn: typeof f === 'function', same: was === undefined ? null : was === f }; })()` }]) as Promise<{ fn: boolean; same: boolean | null }>,
        url,
      );
    expect(await walkKept(), 'the walk, kept in the document').toEqual({ fn: true, same: null });
    await app.evaluate((_electron, u) => (globalThis as unknown as { chordTestHooks: { agentSnapshotTimes(u: string, r: number): Promise<unknown> } }).chordTestHooks.agentSnapshotTimes(u, 1), url);
    expect(await walkKept(), 'the same walk after another snapshot').toEqual({ fn: true, same: true });
    record({
      group: 'snapshot',
      name: 'Snapshot of a heavy page',
      scenario: `/svg-icons: 400 icon buttons, 2,800 SVG elements, 400 fields (${timed!.nodes} nodes)`,
      motion: null,
      locked: null,
      // Two decimals: a ratio near 0.5 reads nothing at one (#599 round 1).
      checks: [{ ...check('against a plain walk', snapshotMs / walkMs, SNAPSHOT_HEAVY_RATIO, { locked: null, unit: '×' }), value: Math.round((snapshotMs / walkMs) * 100) / 100 }],
      detail: { snapshotMs: round(snapshotMs), walkMs: round(walkMs), cut: timed!.cut },
    });
  } finally {
    await app.close();
  }
});

/* ---------- Passwords ---------- */

/**
 * The passwords sentinel (S17 §8): registered on the session only while passwords are on, it adds two passive
 * listeners and a `querySelector` to a page without a sign-in field. Held: its built size, and the page's
 * memory with it against without (the page reloaded each time, the two alternated, the median of each).
 * The page's load time is held only on reference hardware, as every time is. Waking the agent on a
 * sign-in page is reported: one script compile and a scan.
 */
test('passwords: the sentinel on a page without a sign-in field, and the agent woken on one', async () => {
  test.setTimeout(180_000);
  cpuBusy = await measureCpuBusy();
  // Held in bytes (4 KB is 4,096 of them, not 4,147 rounded down to 4.0), shown in KB (review of 3B).
  const sizeBytes = statSync(resolve(appDir, 'out', 'preload', 'passwords.cjs')).size;
  const app = await launch({});
  try {
    await launchTimings(app);
    const page = await pageWhere(app, (u) => u.startsWith(site.origin));
    const enable = (on: boolean) => app.evaluate((_electron, value) => (globalThis as unknown as { chordTestHooks: { passwordsEnabled(on: boolean): void } }).chordTestHooks.passwordsEnabled(value), on);
    /** The page loaded afresh (a preload registered or not takes effect from a load), its load time, and its renderer's memory once idle. */
    const measure = async (url: string) => {
      await page.goto(url);
      const loadMs = await page.evaluate(() => {
        const n = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
        return n ? n.loadEventEnd - n.startTime : NaN;
      });
      await new Promise((done) => setTimeout(done, 1500));
      await collectGarbage(app);
      await new Promise((done) => setTimeout(done, 500));
      return { loadMs, memoryMb: (await processMemory(app)).get('page') ?? NaN };
    };
    const plain = { off: [] as { loadMs: number; memoryMb: number }[], on: [] as { loadMs: number; memoryMb: number }[] };
    for (let pass = 0; pass < 5; pass++) {
      for (const on of pass % 2 ? [true, false] : [false, true]) {
        await enable(on);
        plain[on ? 'on' : 'off'].push(await measure(`${site.origin}/perf/1`));
      }
    }
    await enable(true);
    const signIn = [];
    for (let i = 0; i < 3; i++) signIn.push(await measure(`${site.origin}/signin`));
    // The agent woke in world 4440 on the sign-in page: what was measured is its cost.
    const woke = await app.evaluate(({ webContents }, from) => webContents.getAllWebContents().find((c) => c.getURL() === `${from}/signin`)!.executeJavaScriptInIsolatedWorld(4440, [{ code: 'typeof chordPasswords' }]), site.origin);
    expect(woke).toBe('object');
    const med = (xs: { loadMs: number; memoryMb: number }[], k: 'loadMs' | 'memoryMb') => median(xs.map((x) => x[k]).filter(Number.isFinite));
    const memoryDelta = round(med(plain.on, 'memoryMb') - med(plain.off, 'memoryMb'));
    const loadDelta = round(med(plain.on, 'loadMs') - med(plain.off, 'loadMs'));
    record({
      group: 'passwords',
      name: 'Passwords: the sentinel',
      scenario: 'a page, no sign-in',
      motion: null,
      locked: null,
      checks: [
        { ...check('preload size', sizeBytes, SENTINEL.sizeKb * 1024, { locked: null, unit: 'KB' }), value: round(sizeBytes / 1024), limit: SENTINEL.sizeKb },
        check('page memory, on − off', memoryDelta, SENTINEL.pageMemoryMb, { locked: null, unit: 'MB' }),
        check('page load, on − off', loadDelta, SENTINEL.pageLoadMs, { locked: null }),
      ],
      detail: {
        offMemoryMb: plain.off.map((x) => round(x.memoryMb)),
        onMemoryMb: plain.on.map((x) => round(x.memoryMb)),
        offLoadMs: plain.off.map((x) => round(x.loadMs)),
        onLoadMs: plain.on.map((x) => round(x.loadMs)),
      },
    });
    record({
      group: 'passwords',
      name: 'Passwords: the agent woken (reported only)',
      scenario: 'a sign-in page',
      motion: null,
      locked: null,
      checks: [],
      detail: { memoryMb: round(med(signIn, 'memoryMb')), overPlainOffMb: round(med(signIn, 'memoryMb') - med(plain.off, 'memoryMb')), loadMs: round(med(signIn, 'loadMs')) },
    });
  } finally {
    await app.close();
  }
});

/* ---------- Frame preloads ---------- */

/**
 * The session's frame preloads (Chord's page preload, the extensions' and the passwords sentinel) load in every frame
 * of a tab, and each acts only where it's meant (#922). A page with 20 other sites' frames, loaded in a fresh hidden
 * window on the tabs' session with them in subframes and without, ten of each, alternated: the page's load time, the
 * median frame's time to its first script (a preload runs before it), and the memory of the processes the page's
 * frames are in, once idle.
 */
test('frame preloads: a page with 20 other sites’ frames, with the preloads in subframes against without', async () => {
  test.setTimeout(240_000);
  const app = await launch({});
  try {
    await pageWhere(app, (u) => u.startsWith(site.origin));
    await app.evaluate(({ webContents }, from) => {
      const tabs = webContents.getAllWebContents().find((c) => c.getURL().startsWith(from))!.session;
      (globalThis as unknown as { framesSession: Electron.Session }).framesSession = tabs;
    }, site.origin);
    const load = async (inSubframes: boolean) => {
      const r = await app.evaluate(async ({ BrowserWindow }, [url, on]) => {
        const session = (globalThis as unknown as { framesSession: Electron.Session }).framesSession;
        const win = new BrowserWindow({ show: false, width: 1280, height: 800, webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, nodeIntegrationInSubFrames: on } });
        (globalThis as unknown as { framesWindow: Electron.BrowserWindow }).framesWindow = win;
        await win.loadURL(url);
        const read = () => win.webContents.executeJavaScript('({ firsts: window.firsts.slice(), load: (() => { const n = performance.getEntriesByType("navigation")[0]; return n ? n.loadEventEnd - n.startTime : NaN; })() })') as Promise<{ firsts: number[]; load: number }>;
        let page = await read();
        for (let i = 0; i < 50 && page.firsts.length < 20; i++) page = await new Promise((done) => setTimeout(() => done(read()), 100));
        return { ...page, frames: win.webContents.mainFrame.framesInSubtree.length };
      }, [`${site.origin}/frames/20`, inSubframes] as const);
      await new Promise((done) => setTimeout(done, 1500));
      const memoryMb = await app.evaluate(({ app: electronApp }) => {
        const win = (globalThis as unknown as { framesWindow: Electron.BrowserWindow }).framesWindow;
        const pids = new Set(win.webContents.mainFrame.framesInSubtree.map((f) => f.osProcessId));
        return electronApp.getAppMetrics().filter((m) => pids.has(m.pid)).map((m) => ({ pid: m.pid, kb: m.memory.privateBytes ?? m.memory.workingSetSize }));
      });
      await app.evaluate(() => (globalThis as unknown as { framesWindow: Electron.BrowserWindow }).framesWindow.destroy());
      const status = (pid: number, key: string) => Number(new RegExp(`^${key}:\\s+(\\d+) kB`, 'm').exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? NaN);
      const mb = memoryMb.reduce((sum, { pid, kb }) => sum + (process.platform === 'linux' ? status(pid, 'RssAnon') + status(pid, 'VmSwap') : kb) / 1024, 0);
      expect(r.frames).toBe(21);
      expect(r.firsts).toHaveLength(20);
      return { loadMs: r.load, firstScriptMs: median(r.firsts), memoryMb: mb, processes: memoryMb.length };
    };
    type One = Awaited<ReturnType<typeof load>>;
    const runs = { off: [] as One[], on: [] as One[] };
    // One of each first, not counted: the first loads warm the caches.
    await load(false);
    await load(true);
    for (let pass = 0; pass < 10; pass++) for (const on of pass % 2 ? [true, false] : [false, true]) runs[on ? 'on' : 'off'].push(await load(on));
    const med = (xs: One[], k: 'loadMs' | 'firstScriptMs' | 'memoryMb') => median(xs.map((x) => x[k]).filter(Number.isFinite));
    const delta = (k: 'loadMs' | 'firstScriptMs' | 'memoryMb') => round(med(runs.on, k) - med(runs.off, k));
    record({
      group: 'preloads',
      name: 'Frame preloads in subframes',
      scenario: 'a page, 20 other sites’ frames',
      motion: null,
      locked: null,
      checks: [
        check('page load, on − off', delta('loadMs'), FRAME_PRELOADS.pageLoadMs, { locked: null }),
        check('frame’s first script, on − off', delta('firstScriptMs'), FRAME_PRELOADS.firstScriptMs, { locked: null }),
        check('page’s processes memory, on − off', delta('memoryMb'), FRAME_PRELOADS.memoryMb, { locked: null, unit: 'MB' }),
      ],
      detail: Object.fromEntries(
        (['off', 'on'] as const).flatMap((side) => [
          [`${side}LoadMs`, runs[side].map((x) => round(x.loadMs))],
          [`${side}FirstScriptMs`, runs[side].map((x) => round(x.firstScriptMs))],
          [`${side}MemoryMb`, runs[side].map((x) => round(x.memoryMb))],
          [`${side}Processes`, runs[side].map((x) => x.processes)],
        ]),
      ),
    });
  } finally {
    await app.close();
  }
});

test('spike: frame preload breakdown', async () => {
  test.setTimeout(600_000);
  const app = await launch({});
  try {
    await pageWhere(app, (u) => u.startsWith(site.origin));
    const info = await app.evaluate(({ webContents, app: a, ipcMain }, from) => {
      const fs = process.getBuiltinModule('fs') as { writeFileSync(p: string, d: string): void; readFileSync(p: string, e: 'utf8'): string; statSync(p: string): { size: number } };
      const path = process.getBuiltinModule('path') as { join(...p: string[]): string };
      const ses = webContents.getAllWebContents().find((c) => c.getURL().startsWith(from))!.session;
      const g = globalThis as unknown as Record<string, unknown>;
      g.framesSession = ses;
      const orig = ses.getPreloadScripts().filter((p) => p.type === 'frame').map((p) => ({ id: p.id!, type: p.type, filePath: p.filePath }));
      g.origPreloads = orig;
      const empty = path.join(a.getPath('userData'), 'empty-preload.cjs');
      fs.writeFileSync(empty, '');
      g.emptyPreload = empty;
      const pw = fs.readFileSync(orig.find((p) => p.id === 'chord-passwords')!.filePath, 'utf8');
      const files: Record<string, string> = {
        'pw-guarded': `(function () { if (globalThis.top !== globalThis) return;\n${pw}\n})();`,
        'g-noact': `function body() {\n${pw.slice(0, pw.indexOf('var { protocol } = page.location;'))}\n}\nif (globalThis.top === globalThis) body();`,
        'g-req': `if (globalThis.top === globalThis) { const electron = require('electron'); void electron.ipcRenderer; void electron.contextBridge; void electron.webFrame; }`,
        'g-req-only': `if (globalThis.top === globalThis) { const electron = require('electron'); void electron; }`,
        'g-mo-ctor': `if (globalThis.top === globalThis) { const w = new MutationObserver(() => {}); void w; }`,
        't-cdoc': `if (globalThis.top === globalThis) document.addEventListener('load', (e) => { const t = e.target; if (t && t.tagName === 'IFRAME') void t.contentDocument; }, { capture: true, passive: true });`,
        't-mo': `if (globalThis.top === globalThis) new MutationObserver(() => {}).observe(document, { attributes: true, attributeFilter: ['sandbox'], subtree: true });`,
        't-qsa': `if (globalThis.top === globalThis) globalThis.addEventListener('load', () => { for (const f of Array.from(document.querySelectorAll('iframe,frame'))) void f.hasAttribute('sandbox'); }, { once: true });`,
        't-listen': `if (globalThis.top === globalThis) { globalThis.addEventListener('focusin', () => {}, { capture: true, passive: true }); globalThis.addEventListener('input', () => {}, { capture: true, passive: true }); }`,
        'g-sub': `function body() {\n${pw}\n}\nif (globalThis.top !== globalThis) body();`,
        'g-decl': `function body() {\n${pw}\n}\nif (globalThis.top === globalThis) body();`,
        'g-decl-anc': `function body() {\n${pw}\n}\nif (globalThis.location.ancestorOrigins.length === 0) body();`,
        'g-report': `(function () { const t = globalThis.top !== globalThis; require('electron').ipcRenderer.send('spike-mf', 'guard', t, globalThis.location.href); if (t) return;\n${pw}\n})();`,
        'r-full': `(function () { return;\n${pw}\n})();`,
        'r-noasync': `(function () { return;\n${pw.replace('async function wake', 'function wake').replace(/\bawait /g, '')}\n})();`,
        'r-head': `(function () { return;\n${pw.split('\n').slice(0, 29).join('\n')}\n})();`,
        'r-tail': `(function () { return;\n${pw.split('\n').slice(53).join('\n')}\n})();`,
        'top': `void (globalThis.top === globalThis);`,
        'parent': `void (globalThis.parent === globalThis);`,
        'ancestors': `const n = globalThis.location.ancestorOrigins.length; require('electron').ipcRenderer.send('spike-mf', 'ancestors', n, globalThis.location.href);`,
        'mainframe': `const m = process.isMainFrame; require('electron').ipcRenderer.send('spike-mf', 'mainframe', m, globalThis.location.href);`,
        'pw-never': `function never() {\n${pw}\n}`,
        'pw-string': `const text = ${JSON.stringify(pw)};`,
        'pw-half1': pw.split('\n').slice(0, Math.floor(pw.split('\n').length / 2)).map((l) => '// ' + l).join('\n') + '\nvoid 0;',
        'e-require': `const { contextBridge, ipcRenderer, webFrame } = require('electron'); void contextBridge; void ipcRenderer; void webFrame;`,
        'e-ipc': `require('electron').ipcRenderer;`,
        'e-webframe': `require('electron').webFrame;`,
        'dom': `globalThis.location.protocol; const o = new MutationObserver(() => {}); globalThis.addEventListener('focusin', () => {}, { capture: true, passive: true });`,
        'argv': `process.argv.length;`,
      };
      const made: Record<string, string> = {};
      for (const [k, v] of Object.entries(files)) { const f = path.join(a.getPath('userData'), `${k}.cjs`); fs.writeFileSync(f, v); made[k] = f; }
      g.madePreloads = made;
      const seen: unknown[] = [];
      g.spikeSeen = seen;
      ipcMain.on('spike-mf', (_e: unknown, ...a: unknown[]) => { if (seen.length < 200) seen.push(a); });
      return orig.map((p) => ({ ...p, bytes: fs.statSync(p.filePath).size }));
    }, site.origin);
    console.log('[spike] preloads', JSON.stringify(info));
    const variants: Record<string, string[] | null> = { off: null, none: [], empty: ['__empty'], page: ['chord-page'], pw: ['chord-passwords'], all: info.map((p) => p.id) };
    const use = (ids: string[]) => app.evaluate((_e, ids) => {
      const g = globalThis as unknown as { framesSession: Electron.Session; origPreloads: { id: string; type: 'frame'; filePath: string }[]; emptyPreload: string };
      for (const p of g.framesSession.getPreloadScripts()) if (p.type === 'frame') g.framesSession.unregisterPreloadScript(p.id!);
      for (const id of ids) {
        if (id === '__empty') g.framesSession.registerPreloadScript({ type: 'frame', id: 'empty', filePath: g.emptyPreload });
        else if (id.startsWith('made:')) g.framesSession.registerPreloadScript({ type: 'frame', id, filePath: (g as unknown as { madePreloads: Record<string, string> }).madePreloads[id.slice(5)]! });
        else g.framesSession.registerPreloadScript(g.origPreloads.find((p) => p.id === id)!);
      }
    }, ids);
    const load = async (inSubframes: boolean) => {
      const r = await app.evaluate(async ({ BrowserWindow }, [url, on]) => {
        const session = (globalThis as unknown as { framesSession: Electron.Session }).framesSession;
        const win = new BrowserWindow({ show: false, width: 1280, height: 800, webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, nodeIntegrationInSubFrames: on } });
        (globalThis as unknown as { framesWindow: Electron.BrowserWindow }).framesWindow = win;
        await win.loadURL(url);
        const read = () => win.webContents.executeJavaScript('({ firsts: window.firsts.slice(), load: (() => { const n = performance.getEntriesByType("navigation")[0]; return n ? n.loadEventEnd - n.startTime : NaN; })() })') as Promise<{ firsts: number[]; load: number }>;
        let page = await read();
        for (let i = 0; i < 50 && page.firsts.length < 20; i++) page = await new Promise((done) => setTimeout(() => done(read()), 100));
        return { ...page, frames: win.webContents.mainFrame.framesInSubtree.length };
      }, [`${site.origin}/frames/20`, inSubframes] as const);
      await new Promise((done) => setTimeout(done, 1500));
      const memoryMb = await app.evaluate(({ app: electronApp }) => {
        const win = (globalThis as unknown as { framesWindow: Electron.BrowserWindow }).framesWindow;
        const pids = new Set(win.webContents.mainFrame.framesInSubtree.map((f) => f.osProcessId));
        const top = win.webContents.mainFrame.osProcessId;
        return electronApp.getAppMetrics().filter((m) => pids.has(m.pid)).map((m) => ({ pid: m.pid, top: m.pid === top, kb: m.memory.privateBytes ?? m.memory.workingSetSize }));
      });
      await app.evaluate(() => (globalThis as unknown as { framesWindow: Electron.BrowserWindow }).framesWindow.destroy());
      const status = (pid: number, key: string) => Number(new RegExp(`^${key}:\\s+(\\d+) kB`, 'm').exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? NaN);
      const mb = memoryMb.reduce((sum, { pid, kb }) => sum + (process.platform === 'linux' ? status(pid, 'RssAnon') + status(pid, 'VmSwap') : kb) / 1024, 0);
      const topMb = memoryMb.filter((m) => m.top).reduce((sum, { pid, kb }) => sum + (process.platform === 'linux' ? status(pid, 'RssAnon') + status(pid, 'VmSwap') : kb) / 1024, 0);
      return { loadMs: r.load, firstScriptMs: median(r.firsts), memoryMb: mb, topMb };
    };
    const runs: Record<string, { loadMs: number; firstScriptMs: number; memoryMb: number; topMb: number }[]> = {};
    const names = Object.keys(variants);
    for (let pass = -1; pass < 6; pass++) {
      for (const name of pass % 2 ? names : [...names].reverse()) {
        const v = variants[name]!;
        await use(v ?? info.map((p) => p.id));
        const one = await load(v !== null);
        if (pass >= 0) (runs[name] ??= []).push(one);
      }
    }
    await use(info.map((p) => p.id));
    const out: Record<string, unknown> = {};
    for (const name of names) {
      const xs = runs[name]!;
      out[name] = { load: round(median(xs.map((x) => x.loadMs))), first: round(median(xs.map((x) => x.firstScriptMs))), mb: round(median(xs.map((x) => x.memoryMb))) };
      console.log(`[spike] raw ${name} top=${xs.map((x) => round((x as unknown as { topMb: number }).topMb)).join(',')} mb=${xs.map((x) => round(x.memoryMb)).join(',')} load=${xs.map((x) => round(x.loadMs)).join(',')}`);
    }
    console.log('[spike] medians', JSON.stringify(out));
    console.log('[spike] seen', JSON.stringify(await app.evaluate(() => { const s = (globalThis as unknown as { spikeSeen: unknown[][] }).spikeSeen; const u = new Map<string, number>(); for (const a of s) { const k = JSON.stringify([a[0], a[1], String(a[2]).replace(/:\\d+/, '')]); u.set(k, (u.get(k) ?? 0) + 1); } return [...u]; })));
  } finally {
    await app.close();
  }
});

/* ---------- Peek ---------- */

/** Starts counting a page's frames (requestAnimationFrame); the function returned stops and gives the gaps between them. */
async function countFrames(page: Page): Promise<() => Promise<number[]>> {
  await page.evaluate(() => {
    const probe = { times: [] as number[], on: true };
    (window as unknown as { __chordPeekFrames?: typeof probe }).__chordPeekFrames = probe;
    const step = (t: number) => {
      probe.times.push(t);
      if (probe.on) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  return async () => {
    const times = await page.evaluate(() => {
      const probe = (window as unknown as { __chordPeekFrames: { times: number[]; on: boolean } }).__chordPeekFrames;
      probe.on = false;
      return probe.times;
    });
    return times.slice(1).map((t, i) => t - times[i]!);
  };
}

/**
 * Moving and resizing Peek (DESIGN.md §8.5) over a page that draws every frame, as a playing video does. The card
 * follows the pointer in the overlay once a frame, and main moves only Peek's page under it, from the latest box
 * (`peek:move`): never the tab underneath, never more than once a frame. Measured with Peek still (before) and while a
 * hand drags it around and resizes it (after), the pointer sending moves faster than frames come.
 */
test('peek: moving and resizing Peek over a page that draws every frame', async () => {
  test.setTimeout(180_000);
  cpuBusy = await measureCpuBusy();
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/peek-from` });
  try {
    const shell = await pageWhere(app, isShell);
    const overlay = await pageWhere(app, isOverlay);
    const from = await pageWhere(app, (u) => u === `${site.origin}/peek-from`);
    await bringToFront(app, shell);
    await setMotion(app, shell, overlay, true);
    environment ??= await readEnvironment(app, shell);

    // Open link in Peek, from the page's menu.
    type Hooks = { chordTestHooks: { contextMenu(id: number): string[] | null; chooseContextMenuItem(id: number, label: string): void } };
    const fromId = await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((c) => c.getURL() === u)!.id, `${site.origin}/peek-from`);
    await from.locator('#playing').click({ button: 'right' });
    await expect.poll(() => app.evaluate((_electron, i) => (globalThis as unknown as Hooks).chordTestHooks.contextMenu(i), fromId)).toContain('Open link in Peek');
    await app.evaluate((_electron, i) => (globalThis as unknown as Hooks).chordTestHooks.chooseContextMenuItem(i, 'Open link in Peek'), fromId);
    const card = overlay.getByRole('dialog', { name: /^Peek/ });
    await expect(card).toBeVisible();
    const playing = await pageWhere(app, (u) => u === `${site.origin}/playing`);
    await bringToFront(app, shell);

    // Each view's moves in main (`setBounds`): Peek's page, once it's in its card, and the tab underneath.
    const urls = { peek: `${site.origin}/playing`, tab: `${site.origin}/peek-from` };
    await expect
      .poll(() =>
        app.evaluate(({ BaseWindow }, u) => {
          type Watched = { setBounds(b: unknown): void; webContents?: { getURL(): string }; chordMoves?: number };
          const views = BaseWindow.getAllWindows()[0]!.contentView.children as unknown as Watched[];
          const peek = views.find((v) => v.webContents?.getURL() === u.peek);
          const tab = views.find((v) => v.webContents?.getURL() === u.tab);
          if (!peek || !tab) return false;
          for (const view of [peek, tab]) {
            const setBounds = view.setBounds.bind(view);
            view.chordMoves = 0;
            view.setBounds = (b) => {
              view.chordMoves = (view.chordMoves ?? 0) + 1;
              setBounds(b);
            };
          }
          (globalThis as { chordPeekWatch?: Record<string, Watched> }).chordPeekWatch = { peek, tab };
          return true;
        }, urls),
      )
      .toBe(true);
    const takeMoves = () =>
      app.evaluate(() => {
        const w = (globalThis as unknown as { chordPeekWatch: Record<'peek' | 'tab', { chordMoves: number }> }).chordPeekWatch;
        const moves = { peek: w.peek.chordMoves, tab: w.tab.chordMoves };
        w.peek.chordMoves = 0;
        w.tab.chordMoves = 0;
        return moves;
      });
    const pids = await app.evaluate(
      ({ webContents }, u) => {
        const all = webContents.getAllWebContents();
        return { overlay: all.find((c) => /overlay/.test(c.getURL()))!.getOSProcessId(), page: all.find((c) => c.getURL() === u)!.getOSProcessId() };
      },
      urls.peek,
    );
    const cdp = await shell.context().newCDPSession(shell);

    /** While `act` runs: the overlay's and Peek's page's frames (gaps, and the overlay's work from a trace), main's longest task, the views' moves. */
    const measure = async (act: () => Promise<void>) => {
      const locked = screenLocked();
      await takeMoves();
      const stops = await Promise.all([countFrames(overlay), countFrames(playing)]);
      const events = await trace(cdp, act);
      const [overlayGaps, pageGaps] = await Promise.all(stops.map((stop) => stop()));
      const frames = framesOf(events, pids.overlay);
      const main = browserPid(events);
      return {
        locked,
        overlayGaps: overlayGaps!,
        pageGaps: pageGaps!,
        overlayTask: longestTask(events, pids.overlay).ms,
        overlayWork: frames.map((f) => f.work),
        worst: frames.reduce<Frame | null>((w, f) => (!w || f.work > w.work ? f : w), null),
        mainTask: main === undefined ? NaN : longestTask(events, main, 'CrBrowserMain').ms,
        moves: await takeMoves(),
      };
    };

    // Before: Peek open and still, its page drawing every frame.
    const still = await measure(() => overlay.waitForTimeout(2000));

    // After: a hand drags it around by its header for 2 s, then resizes it from a corner for 1 s.
    const header = (await overlay.locator('[title="Drag to move"]').boundingBox())!;
    const grab = { x: header.x + header.width / 2, y: header.y + header.height / 2 };
    let pointerMoves = 0;
    const sweep = async (at: { x: number; y: number }, ms: number, path: (k: number) => { x: number; y: number }) => {
      await overlay.mouse.move(at.x, at.y);
      await overlay.mouse.down();
      const start = Date.now();
      for (let t = 0; t < ms; t = Date.now() - start) {
        // Four moves at a time, a millisecond's travel apart: more pointer moves than frames, as a fast mouse sends.
        await Promise.all(
          [3, 2, 1, 0].map((back) => {
            const p = path(Math.max(0, t - back) / ms);
            pointerMoves++;
            return overlay.mouse.move(at.x + p.x, at.y + p.y);
          }),
        );
      }
      await overlay.mouse.up();
    };
    const dragging = await measure(async () => {
      // Two laps of an ellipse that keeps the card inside the window, then a corner pulled in and out.
      await sweep(grab, 2000, (k) => ({ x: 60 * Math.sin(k * 4 * Math.PI), y: 30 * (1 - Math.cos(k * 4 * Math.PI)) }));
      const b = (await card.boundingBox())!;
      await sweep({ x: b.x + b.width + 2, y: b.y + b.height + 2 }, 1000, (k) => ({ x: -200 * Math.sin(k * Math.PI), y: -120 * Math.sin(k * Math.PI) }));
    });
    const overlayFrames = dragging.overlayWork.length;
    const locked = dragging.locked;
    const summary = (r: typeof still) => ({
      overlayMedianGapMs: round(median(r.overlayGaps)),
      overlayP95GapMs: round(percentile(r.overlayGaps, 0.95)),
      overlayMaxGapMs: round(max(r.overlayGaps)),
      overlayWorstFrameMs: round(max(r.overlayWork)),
      overlayLongestTaskMs: round(r.overlayTask),
      pageMedianGapMs: round(median(r.pageGaps)),
      pageP95GapMs: round(percentile(r.pageGaps, 0.95)),
      pageMaxGapMs: round(max(r.pageGaps)),
      mainLongestTaskMs: round(r.mainTask),
      moves: r.moves,
      worstFrame: r.worst && {
        script: round(r.worst.script),
        styleLayout: round(r.worst.styleLayout),
        paint: round(r.worst.paint),
        calls: r.worst.calls.map((c) => `${c.name} ${round(c.ms)} ms`),
      },
    });
    record({
      group: 'frames',
      name: 'Drag and resize Peek',
      scenario: 'page drawing',
      motion: 'on',
      locked,
      checks: [
        check('task', dragging.overlayTask, BUDGET.frameMs, { locked }),
        check('frame', max(dragging.overlayWork), BUDGET.frameMs, { display: true, locked }),
        check('gap', max(dragging.overlayGaps), 20, { display: true, locked }),
        // Peek's page goes on drawing every frame as its view moves.
        check('page gap', max(dragging.pageGaps), 20, { display: true, locked }),
        check('main task', dragging.mainTask, BUDGET.frameMs, { locked }),
      ],
      detail: { before: summary(still), after: summary(dragging), pointerMoves, overlayFrames },
    });
    record({
      group: 'page view',
      name: 'Drag and resize Peek: page view moves',
      scenario: 'page drawing',
      motion: 'on',
      locked,
      checks: [
        // One move of Peek's page a frame at most, however many pointer moves came in it (and one as each gesture ends,
        // its last box sent at once); the tab underneath never.
        check('Peek', dragging.moves.peek, overlayFrames + 2, { locked, unit: 'moves' }),
        check('tab', dragging.moves.tab, 0, { locked, unit: 'moves' }),
      ],
      detail: { peekMoves: dragging.moves.peek, tabMoves: dragging.moves.tab, pointerMoves, overlayFrames, stillMoves: still.moves },
    });
    expect(dragging.moves.peek, 'Peek’s page moved with the card').toBeGreaterThan(10);
  } finally {
    await app.close();
  }
});

/* ---------- Interactions ---------- */

interface Session {
  app: ElectronApplication;
  shell: Page;
  overlay: Page;
  cdp: CDPSession;
  /** The renderer processes whose frames count: the shell's and the command bar's, by OS process ID. */
  renderers: { pid: number; name: string }[];
  scenario: string;
  motion: 'on' | 'off';
}

/**
 * One measured step. Only `act` is traced, and it drives Chord with raw input
 * (mouse coordinates, keys, Chord's own API): Playwright's locators run in the
 * page, so finding things and checking them happens in `setup` and `verify`.
 */
interface Step {
  setup?: () => Promise<void>;
  act: () => Promise<void>;
  verify?: () => Promise<void>;
}

/**
 * Runs `steps`, tracing each one's `act`, and records against the frame
 * budget: the longest task (anywhere), the worst frame's work at 60 Hz and
 * 120 Hz, and the slowest gap between frames (60 fps). See frames.ts.
 * `traced` sees each step's trace too (every process is in it).
 */
async function interaction(s: Session, name: string, steps: Step[], traced?: (events: TraceEvent[]) => Promise<void> | void): Promise<void> {
  const frames: (Frame & { renderer: string })[] = [];
  const tasks: { renderer: string; ms: number; calls: { name: string; ms: number }[] }[] = [];
  const intervals: number[] = [];
  const selfTime = new Map<string, number>();
  const layoutReads = new Map<string, number>();
  let locked: boolean | null = null;
  for (const step of steps) {
    await step.setup?.();
    locked = screenLocked() || locked;
    const act = () => trace(s.cdp, async () => void intervals.push(...(await frameIntervals(s.shell, step.act))));
    // The profiler starts and stops outside the trace: starting it blocks the renderer for tens of milliseconds,
    // which would count as a frame of the interaction's own (it read as a 40 ms frame of Undo Clear Today).
    let events: TraceEvent[] = [];
    if (PROFILE) {
      const self = await profile(s.cdp, async () => void (events = await act()), layoutReads);
      for (const [fn, ms] of self) selfTime.set(fn, (selfTime.get(fn) ?? 0) + ms);
    } else events = await act();
    for (const { pid, name: renderer } of s.renderers) {
      frames.push(...framesOf(events, pid).map((f) => ({ ...f, renderer })));
      tasks.push({ renderer, ...longestTask(events, pid) });
    }
    await traced?.(events);
    await step.verify?.();
  }
  const work = frames.map((f) => f.work);
  const worst = frames.reduce<(typeof frames)[number] | null>((w, f) => (!w || f.work > w.work ? f : w), null);
  const longest = tasks.reduce<(typeof tasks)[number] | null>((w, t) => (!w || t.ms > w.ms ? t : w), null);
  record({
    group: 'frames',
    name,
    scenario: s.scenario,
    motion: s.motion,
    locked,
    checks: [
      check('task', longest?.ms ?? 0, BUDGET.frameMs, { locked }),
      check('frame', max(work), BUDGET.frameMs, { display: true, locked }),
      check('frame@120Hz', max(work), BUDGET.fastFrameMs, { fast: true, locked }),
      // Never under 60 fps: no gap between frames over 1.2 × 16.7 ms.
      check('gap', max(intervals), 20, { display: true, locked }),
    ],
    detail: {
      longestTask: longest && { renderer: longest.renderer, ms: round(longest.ms), calls: longest.calls.map((c) => `${c.name} ${round(c.ms)} ms`) },
      frames: frames.length,
      steps: steps.length,
      p95WorkMs: round(percentile(work, 0.95)),
      over16: work.filter((w) => w > BUDGET.frameMs).length,
      over8: work.filter((w) => w > BUDGET.fastFrameMs).length,
      worstFrame: worst && {
        renderer: worst.renderer,
        work: round(worst.work),
        script: round(worst.script),
        styleLayout: round(worst.styleLayout),
        paint: round(worst.paint),
        calls: worst.calls.map((c) => `${c.name} ${round(c.ms)} ms`),
        ...(worst.kinds && { kinds: worst.kinds.map((k) => `${k.name} ${round(k.ms)} ms`) }),
      },
      medianFrameIntervalMs: round(median(intervals)),
      // CHORD_PERF_PROFILE=1: the shell's functions with the most self time, over every step.
      ...(PROFILE && {
        shellSelfTime: [...selfTime]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 15)
          .map(([fn, ms]) => `${fn} ${round(ms)} ms`),
        // Where the forced layouts came from: each layout-reading DOM call by its callers.
        layoutReads: [...layoutReads]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 10)
          .map(([key, ms]) => `${key} ${round(ms)} ms`),
      }),
    },
  });
}

/**
 * Today's size: above 150 rows the list is windowed (DESIGN.md §6.7), so only
 * rows near the view are in the DOM, but every row says how many there are.
 */
const todaySize = (today: Locator) => today.getByRole('treeitem').first();

/**
 * Counts what the archive arc draws (DESIGN.md §6.5), from just before a
 * Clear: rows drawn again as they leave (`[data-exit]`), favicons flying to
 * the Archive button (`[data-flight]`), and the most of both at once (§6.7:
 * under 50 nodes animating).
 */
const watchArc = (shell: Page) =>
  shell.evaluate(() => {
    const arc = { exits: 0, flights: 0, now: 0, peak: 0 };
    (window as unknown as { arc: typeof arc }).arc = arc;
    const count = (nodes: NodeList, by: number) => {
      for (const node of nodes) {
        if (!(node instanceof HTMLElement)) continue;
        const exits = node.matches('[data-exit]') ? 1 : node.querySelectorAll('[data-exit]').length;
        const flights = node.matches('[data-flight]') ? 1 : node.querySelectorAll('[data-flight]').length;
        if (by > 0) {
          arc.exits += exits;
          arc.flights += flights;
        }
        arc.now += by * (exits + flights);
        arc.peak = Math.max(arc.peak, arc.now);
      }
    };
    new MutationObserver((records) => {
      for (const r of records) {
        count(r.addedNodes, 1);
        count(r.removedNodes, -1);
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
const arcSeen = (shell: Page) => shell.evaluate(() => (window as unknown as { arc: { exits: number; flights: number; peak: number } }).arc);

/** What a Clear drew: with motion, on-screen rows leave and up to six favicons fly; without, nothing animates. */
async function expectArc(shell: Page, motion: 'on' | 'off') {
  const arc = await arcSeen(shell);
  if (motion === 'on') {
    expect(arc.exits, 'rows that were on screen animate out').toBeGreaterThan(0);
    expect(arc.flights, 'favicons fly to the Archive button, at most six').toBeGreaterThan(0);
    expect(arc.flights).toBeLessThanOrEqual(6);
    expect(arc.peak, 'under 50 nodes animate at once').toBeLessThan(50);
  } else {
    expect(arc).toMatchObject({ exits: 0, flights: 0 });
  }
}

const runAction = (shell: Page, action: string) =>
  shell.evaluate((a) => (window as unknown as { chord: { action: { run(a: string): Promise<void> } } }).chord.action.run(a), action);

const dispatch = (shell: Page, command: Record<string, unknown>) =>
  shell.evaluate((c) => (window as unknown as { chord: { state: { dispatch(c: unknown): Promise<void> } } }).chord.state.dispatch(c), command);

/** Asks for the command bar the way the shell's own buttons do (synthetic keys can't reach Chord's shortcut router). */
const requestCommandBar = (shell: Page) =>
  shell.evaluate(() => (window as unknown as { chord: { overlay: { open(m: string): Promise<void> } } }).chord.overlay.open('new'));

async function openCommandBar(shell: Page, overlay: Page) {
  await requestCommandBar(shell);
  await expect(overlay.getByRole('dialog')).toBeVisible();
}

async function closeCommandBar(overlay: Page) {
  await overlay.keyboard.press('Escape');
  await expect(overlay.getByRole('dialog')).toBeHidden();
}

/** The middle of an element, for clicking it without Playwright looking for it again. */
async function centerOf(target: Locator): Promise<{ x: number; y: number }> {
  const b = (await target.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

/** Drag with the mouse the way a hand does: pick up, travel, settle, let go (as in sidebar.spec.ts). */
async function drag(shell: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await shell.mouse.move(from.x, from.y);
  await shell.mouse.down();
  await shell.mouse.move(from.x, from.y + 6, { steps: 4 });
  await shell.mouse.move(to.x, to.y, { steps: 12 });
  await shell.waitForTimeout(200);
  await shell.mouse.move(to.x + 1, to.y, { steps: 2 });
  await shell.mouse.up();
}

/** The command bar's User Timing measures (src/renderer/overlay/CommandBar.tsx), cleared as they're read. */
const takeMeasures = (overlay: Page, name: string) =>
  overlay.evaluate((n) => {
    const entries = performance.getEntriesByName(n, 'measure') as PerformanceMeasure[];
    performance.clearMeasures(n);
    return entries.map((e) => ({ duration: e.duration, detail: e.detail as Record<string, number | string | boolean> }));
  }, name);

/** Types like a person, a key at a time, then waits for the last results. */
async function typeSlowly(overlay: Page, text: string) {
  for (const key of text) {
    await overlay.keyboard.type(key);
    await overlay.waitForTimeout(120);
  }
  await overlay.waitForTimeout(300);
}

/**
 * The shell's renders while `run` runs: every commit of its App leaves a
 * `chord:shell-render` mark (src/renderer/shared/perf.ts), and a
 * requestAnimationFrame loop marks where each frame begins. A frame should
 * hold at most one render, however many state patches arrive in it.
 */
async function shellRenders(shell: Page, run: () => Promise<void>): Promise<{ total: number; mostInAFrame: number }> {
  await shell.evaluate(() => {
    performance.clearMarks('chord:shell-render');
    const probe = { times: [] as number[], on: true };
    (window as unknown as { __chordRenderFrames?: typeof probe }).__chordRenderFrames = probe;
    const step = (t: number) => {
      probe.times.push(t);
      if (probe.on) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  await run();
  return shell.evaluate(() => {
    const probe = (window as unknown as { __chordRenderFrames: { times: number[]; on: boolean } }).__chordRenderFrames;
    probe.on = false;
    const renders = performance.getEntriesByName('chord:shell-render', 'mark').map((m) => m.startTime);
    // Renders between one frame's start and the next's belong to the same frame.
    let most = 0;
    for (let i = 0; i < probe.times.length; i++) {
      const from = probe.times[i]!;
      const to = probe.times[i + 1] ?? Infinity;
      most = Math.max(most, renders.filter((t) => t >= from && t < to).length);
    }
    return { total: renders.length, mostInAFrame: most };
  });
}

/**
 * From now on, counts each shown page view's moves (`setBounds` calls) in
 * main: the snapshot technique moves a page at most twice per frame change
 * (ARCHITECTURE.md §5), where moving it every frame would relayout it every frame.
 */
async function watchPageMoves(app: ElectronApplication, origin: string): Promise<void> {
  await app.evaluate(({ BaseWindow }, from) => {
    interface Watched {
      setBounds(bounds: unknown): void;
      webContents?: { getURL(): string };
      chordMoves?: number;
      chordWatched?: boolean;
    }
    const views = BaseWindow.getAllWindows()[0]!.contentView.children as unknown as Watched[];
    const pages = views.filter((v) => v.webContents?.getURL().startsWith(from));
    (globalThis as { chordMoveWatch?: Watched[] }).chordMoveWatch = pages;
    for (const view of pages) {
      view.chordMoves = 0;
      if (view.chordWatched) continue;
      view.chordWatched = true;
      const setBounds = view.setBounds.bind(view);
      view.setBounds = (bounds) => {
        view.chordMoves = (view.chordMoves ?? 0) + 1;
        setBounds(bounds);
      };
    }
  }, origin);
}

/** The renderer processes of the pages shown (the site's), by OS process ID. */
const pageRenderers = (app: ElectronApplication, origin: string) =>
  app.evaluate(({ webContents }, from) => [...new Set(webContents.getAllWebContents().filter((c) => c.getURL().startsWith(from)).map((c) => c.getOSProcessId()))], origin);

/** The most any watched page view moved since `watchPageMoves`. */
const pageMoves = (app: ElectronApplication) =>
  app.evaluate(() => Math.max(0, ...((globalThis as { chordMoveWatch?: { chordMoves?: number }[] }).chordMoveWatch ?? []).map((v) => v.chordMoves ?? 0)));

/** Ten openings, the first since launch included: the open budget, to the first frame and to its paint. */
async function commandBarOpens(s: Session): Promise<void> {
  const { shell, overlay } = s;
  const locked = screenLocked();
  await takeMeasures(overlay, 'chord:command-bar-open');
  for (let i = 0; i < 10; i++) {
    await openCommandBar(shell, overlay);
    await overlay.waitForTimeout(150);
    await closeCommandBar(overlay);
  }
  await settled(async () => (await overlay.evaluate(() => performance.getEntriesByName('chord:command-bar-open').length)) >= 10, 10_000);
  const opens = await takeMeasures(overlay, 'chord:command-bar-open');
  const toFrame = opens.map((o) => Number(o.detail['frame']));
  const toPaint = opens.map((o) => o.duration);
  const base = { group: 'command bar' as const, scenario: s.scenario, motion: s.motion, locked };
  record({
    ...base,
    name: `Open to first frame (worst of ${opens.length})`,
    checks: [check('worst', max(toFrame), BUDGET.commandBarOpenMs, { locked })],
    detail: {
      first: round(toFrame[0]!),
      median: round(median(toFrame)),
      runs: toFrame.map(round),
      // Main to the command bar (IPC), and to its commit in the DOM: the rest is waiting for the frame.
      received: opens.map((o) => round(Number(o.detail['received']))),
      committed: opens.map((o) => round(Number(o.detail['committed']))),
    },
  });
  record({
    ...base,
    name: `Open to painted (worst of ${opens.length})`,
    checks: [check('worst', max(toPaint), BUDGET.commandBarOpenMs, { display: true, locked })],
    detail: { first: round(toPaint[0]!), median: round(median(toPaint)), runs: toPaint.map(round) },
  });
}

/** Typing: rows from memory in the keystroke's own frame, history and the archive within 16 ms. */
async function commandBarTyping(s: Session, label: string, typing: readonly string[]): Promise<void> {
  const { shell, overlay } = s;
  const locked = screenLocked();
  await takeMeasures(overlay, 'chord:keystroke');
  await takeMeasures(overlay, 'chord:keystroke-history');
  for (const text of typing) {
    await openCommandBar(shell, overlay);
    await typeSlowly(overlay, text);
    await closeCommandBar(overlay);
  }
  await recordTyping(s, label, locked);
}

/** The keystrokes typed since their measures were last taken, against the keystroke budgets. */
async function recordTyping(s: Session, label: string, locked: boolean | null): Promise<void> {
  const { overlay } = s;
  const keys = await takeMeasures(overlay, 'chord:keystroke');
  const history = await takeMeasures(overlay, 'chord:keystroke-history');
  const base = { group: 'command bar' as const, scenario: s.scenario, motion: s.motion, locked };
  const late = keys.filter((k) => k.detail['sameFrame'] !== true).length;
  record({
    ...base,
    name: `Keystroke: tabs and actions in its frame (${label})`,
    // Every keystroke's rows from memory are in the DOM before its frame begins.
    checks: [check('late', late, 0, { locked, unit: 'late' })],
    detail: {
      keystrokes: keys.length,
      committedMs: { median: round(median(keys.map((k) => Number(k.detail['committed'])))), worst: round(max(keys.map((k) => Number(k.detail['committed'])))) },
      paintedMs: { median: round(median(keys.map((k) => k.duration))), worst: round(max(keys.map((k) => k.duration))) },
    },
  });
  const committed = history.map((h) => Number(h.detail['committed']));
  record({
    ...base,
    name: `Keystroke: history and archive (${label})`,
    checks: [check('to commit', max(committed), BUDGET.historyKeystrokeMs, { locked }), check('to paint', max(history.map((h) => h.duration)), BUDGET.historyKeystrokeMs, { display: true, locked })],
    detail: {
      replies: history.length,
      committedMs: committed.map(round),
      // Keystroke → search sent, then overlay → main → chord-data → back (the query and both hops).
      sentMs: history.map((h) => round(Number(h.detail['sent']))),
      roundTripMs: history.map((h) => round(Number(h.detail['roundTrip']))),
      rows: max(history.map((h) => Number(h.detail['rows']))),
    },
  });
}

for (const tabs of [20, 200]) {
  for (const motion of ['on', 'off'] as const) {
    test(`interactions with ${tabs} Today tabs, motion ${motion}`, async () => {
      test.setTimeout(300_000);
      cpuBusy = await measureCpuBusy();
      const app = await launch({ CHORD_PERF_TABS: String(tabs), CHORD_PERF_VISITS: String(VISITS) });
      try {
        const shell = await pageWhere(app, isShell);
        const overlay = await pageWhere(app, isOverlay);
        const today = shell.getByRole('tree', { name: 'Unpinned tabs' });
        const pinned = shell.getByRole('tree', { name: 'Pinned', exact: true });
        const todayRows = today.locator('[data-row="tab"]');
        await expect(todaySize(today)).toHaveAttribute('aria-setsize', String(tabs + 1), { timeout: 20_000 });
        await bringToFront(app, shell);
        await setMotion(app, shell, overlay, motion === 'on');
        environment ??= await readEnvironment(app, shell);
        const renderers = await app.evaluate(({ webContents }) =>
          webContents
            .getAllWebContents()
            .map((c) => ({ pid: c.getOSProcessId(), name: /shell/.test(c.getURL()) ? 'shell' : /overlay/.test(c.getURL()) ? 'command bar' : '' }))
            .filter((r) => r.name),
        );
        const cdp = await shell.context().newCDPSession(shell);
        const s: Session = { app, shell, overlay, cdp, renderers, scenario: `${tabs} tabs`, motion };
        const settle = () => shell.waitForTimeout(SETTLE_MS);
        const repeat = (n: number, step: (i: number) => Step) => Array.from({ length: n }, (_, i) => step(i));
        let at = { x: 0, y: 0 };

        // The command bar: opening (the first since launch included), its entrance, typing.
        await commandBarOpens(s);
        await interaction(s, 'Open the command bar', repeat(3, () => ({
          act: async () => {
            await requestCommandBar(shell);
            await settle();
          },
          verify: () => closeCommandBar(overlay),
        })));
        await commandBarTyping(s, 'history', ['harmony', 'cadence 1']);
        await interaction(s, 'Type in the command bar', [
          { setup: () => openCommandBar(shell, overlay), act: () => typeSlowly(overlay, 'melody'), verify: () => closeCommandBar(overlay) },
        ]);

        // Switching tabs: the active pill glides (DESIGN.md §6.5). Each switch's state patches render the shell once a frame at most.
        const switchRenders: { total: number; mostInAFrame: number }[] = [];
        let switchLocked: boolean | null = null;
        await interaction(s, 'Switch tabs', repeat(6, (i) => ({
          setup: async () => {
            at = await centerOf(todayRows.nth(1 + i * 2));
            switchLocked = screenLocked() || switchLocked;
          },
          act: async () => {
            switchRenders.push(
              await shellRenders(shell, async () => {
                await shell.mouse.click(at.x, at.y);
                await settle();
              }),
            );
          },
          verify: () => expect(todayRows.nth(1 + i * 2)).toHaveAttribute('aria-current', 'page'),
        })));
        record({
          group: 'renders',
          name: 'Switch tabs: shell renders',
          scenario: s.scenario,
          motion: s.motion,
          locked: switchLocked,
          checks: [check('most in a frame', max(switchRenders.map((r) => r.mostInAFrame)), 1, { locked: switchLocked, unit: 'renders' })],
          detail: { perSwitch: switchRenders.map((r) => r.total), mostInAFramePerSwitch: switchRenders.map((r) => r.mostInAFrame) },
        });

        // Collapsing and docking the sidebar, and the assistant's panel: the page frame changes size by the
        // snapshot technique (DESIGN.md §6.5), so each page view moves at most twice, never every frame.
        const frameChange = async (name: string, change: () => Promise<void>, ready: () => Promise<void>, done: () => Promise<void>) => {
          const moves: number[] = [];
          // The page's own cost: each resize lays it out again, so a page moved every frame relayouts every frame.
          const layouts: { count: number; ms: number }[] = [];
          let pagePids: number[] = [];
          let locked: boolean | null = null;
          await interaction(
            s,
            name,
            repeat(3, () => ({
              setup: async () => {
                await ready();
                await watchPageMoves(app, site.origin);
                pagePids = await pageRenderers(app, site.origin);
                locked = screenLocked() || locked;
              },
              act: async () => {
                await change();
                await settle();
              },
              verify: async () => {
                await done();
                moves.push(await pageMoves(app));
              },
            })),
            (events) => {
              const each = pagePids.map((pid) => layoutsOf(events, pid));
              layouts.push({ count: each.reduce((n, l) => n + l.count, 0), ms: round(each.reduce((n, l) => n + l.ms, 0)) });
            },
          );
          record({
            group: 'page view',
            name: `${name}: page view moves`,
            scenario: s.scenario,
            motion: s.motion,
            locked,
            checks: [check('most in one', max(moves), 2, { locked, unit: 'moves' })],
            detail: { moves, pageLayouts: layouts.map((l) => l.count), pageLayoutMs: layouts.map((l) => l.ms) },
          });
        };
        const hideSidebar = shell.getByRole('button', { name: 'Hide sidebar' });
        const showSidebar = shell.getByRole('button', { name: 'Show sidebar' });
        const toggleSidebar = () => runAction(shell, 'view.toggleSidebar');
        const docked = async () => {
          if (await showSidebar.isVisible()) {
            await toggleSidebar();
            await settle();
          }
          await expect(hideSidebar).toBeVisible();
        };
        const collapsed = async () => {
          if (await hideSidebar.isVisible()) {
            await toggleSidebar();
            await settle();
          }
          await expect(showSidebar).toBeVisible();
        };
        await frameChange('Collapse the sidebar', toggleSidebar, docked, () => expect(showSidebar).toBeVisible());
        await frameChange('Dock the sidebar', toggleSidebar, collapsed, () => expect(hideSidebar).toBeVisible());
        await docked();
        const assistantPanel = shell.getByRole('complementary', { name: 'Assistant' });
        const toggleAssistant = () => runAction(shell, 'assistant.toggle');
        const assistantClosed = async () => {
          if (await assistantPanel.isVisible()) {
            await toggleAssistant();
            await settle();
          }
          await expect(assistantPanel).toBeHidden();
        };
        const assistantOpen = async () => {
          if (!(await assistantPanel.isVisible())) {
            await toggleAssistant();
            await settle();
          }
          await expect(assistantPanel).toBeVisible();
        };
        await frameChange('Open the assistant', toggleAssistant, assistantClosed, () => expect(assistantPanel).toBeVisible());
        await frameChange('Close the assistant', toggleAssistant, assistantOpen, () => expect(assistantPanel).toBeHidden());
        await assistantClosed();

        // Pinning: the row travels into Pinned.
        await interaction(s, 'Pin a tab', repeat(3, (i) => ({
          setup: async () => {
            await todayRows.nth(2).click();
            await expect(todayRows.nth(2)).toHaveAttribute('aria-current', 'page');
            await settle();
          },
          act: async () => {
            await runAction(shell, 'tab.pin');
            await settle();
          },
          verify: () => expect(pinned.locator('[data-row="tab"]')).toHaveCount(i + 1),
        })));

        // A folder of five tabs, folded and unfolded.
        await todayRows.nth(1).click();
        await settle();
        await runAction(shell, 'folder.new');
        const folderName = shell.getByRole('textbox', { name: 'Folder name' });
        await folderName.fill('Reading');
        await folderName.press('Enter');
        const folder = pinned.locator('[data-row="folder"]');
        const folderId = (await folder.getAttribute('data-id'))!;
        // Rows leaving Today stay in the DOM while they animate out: let them go, then read the IDs once.
        await settle();
        const inFolder = new Set(await pinned.locator(`[data-parent="${folderId}"]`).evaluateAll((els) => els.map((el) => el.getAttribute('data-id'))));
        const moving = (await todayRows.evaluateAll((els) => els.map((el) => el.getAttribute('data-id')!))).filter((id) => !inFolder.has(id)).slice(1, 5);
        for (const [i, nodeId] of moving.entries()) await dispatch(shell, { t: 'node.move', nodeId, section: 'pinned', index: i + 1, parentId: folderId });
        await expect(pinned.locator(`[data-parent="${folderId}"]`)).toHaveCount(5);
        await settle();
        await interaction(s, 'Fold and unfold a folder', repeat(4, (i) => ({
          setup: async () => {
            at = await centerOf(folder);
          },
          act: async () => {
            await shell.mouse.click(at.x, at.y);
            await settle();
          },
          verify: () => expect(folder).toHaveAttribute('aria-expanded', i % 2 === 0 ? 'false' : 'true'),
        })));

        // Reordering Today by dragging: rows make room live, then the drop settles.
        let to = { x: 0, y: 0 };
        await interaction(s, 'Drag to reorder Today', repeat(2, () => ({
          setup: async () => {
            at = await centerOf(todayRows.nth(1));
            const target = (await todayRows.nth(4).boundingBox())!;
            to = { x: target.x + target.width / 2, y: target.y + target.height - 4 };
          },
          act: async () => {
            await drag(shell, at, to);
            await settle();
          },
        })));

        // Switching chords: the sidebar slides, and the full chord's rows mount again.
        await shell.getByRole('button', { name: 'New chord' }).click();
        await shell.getByRole('textbox', { name: 'Chord name' }).fill('Work');
        await shell.getByRole('textbox', { name: 'Chord name' }).press('Enter');
        await settle();
        const chords = shell.getByRole('tablist', { name: 'Chords' });
        const chordTab = (i: number) => chords.getByRole('tab', { name: i % 2 === 0 ? 'Personal' : 'Work' });
        await interaction(s, 'Switch chords', repeat(4, (i) => ({
          setup: async () => {
            at = await centerOf(chordTab(i));
          },
          act: async () => {
            await shell.mouse.click(at.x, at.y);
            await settle();
          },
          verify: () => expect(chordTab(i)).toHaveAttribute('aria-selected', 'true'),
        })));
        await chordTab(0).click();
        await expect(chordTab(0)).toHaveAttribute('aria-selected', 'true');
        await settle();

        // Clear Today: every row goes to the archive at once, the ones on screen with the archive arc
        // (DESIGN.md §6.5); Undo brings them back.
        const count = await todaySize(today).getAttribute('aria-setsize');
        const clear = shell.getByRole('button', { name: 'Clear', exact: true });
        const clearToday = (name: string, scrolled: boolean) =>
          interaction(s, name, [
            {
              setup: async () => {
                // From the end of the list: in a windowed one, the rows on screen were never mounted at the start.
                if (scrolled) await today.evaluate((list) => list.scrollTo({ top: list.scrollHeight }));
                await shell.getByRole('separator').first().hover();
                at = await centerOf(clear);
                await settle();
                await watchArc(shell);
              },
              act: async () => {
                await shell.mouse.click(at.x, at.y);
                await settle();
              },
              verify: async () => {
                await expect(todayRows).toHaveCount(0);
                await expectArc(shell, motion);
              },
            },
          ]);
        const undo = shell.getByRole('button', { name: 'Undo' });
        await clearToday('Clear Today', false);
        await interaction(s, 'Undo Clear Today', [
          {
            setup: async () => {
              at = await centerOf(undo);
            },
            act: async () => {
              await shell.mouse.click(at.x, at.y);
              await settle();
            },
            verify: () => expect(todaySize(today)).toHaveAttribute('aria-setsize', count!),
          },
        ]);
        await clearToday('Clear Today, scrolled to the end', true);
        await undo.click();
        await expect(todaySize(today)).toHaveAttribute('aria-setsize', count!);
        await settle();

        // History and the archive together: cleared again, so the archive holds the whole list.
        await shell.getByRole('separator').first().hover();
        await clear.click();
        await expect(todayRows).toHaveCount(0);
        await commandBarTyping(s, 'history + archive', ['harmony']);
      } finally {
        await app.close();
      }
    });
  }
}

/* ---------- A long Pinned ---------- */

const PINNED = 5000;
/** Rows a windowed Pinned may mount: a tall window's worth, its overscan, and the rows kept wherever they are. */
const PINNED_MOUNTED_MAX = 80;

/**
 * 5,000 pinned tabs with icons, the last 400 in 20 folders (DESIGN.md §6.7):
 * the shell's launch, switching to and from the chord, the wheel over Pinned
 * and a drag within it. How many of Pinned's rows are in the DOM doesn't
 * depend on the machine, so it's held everywhere.
 */
for (const motion of ['on', 'off'] as const) {
  test(`interactions with ${PINNED.toLocaleString('en-US')} pinned tabs, motion ${motion}`, async () => {
    test.setTimeout(300_000);
    cpuBusy = await measureCpuBusy();
    const app = await launch({ CHORD_PERF_TABS: '20', CHORD_PERF_PINNED: String(PINNED), CHORD_PERF_FOLDERS: '20' });
    try {
      const shell = await pageWhere(app, isShell);
      const overlay = await pageWhere(app, isOverlay);
      const pinned = shell.getByRole('tree', { name: 'Pinned', exact: true });
      const pinnedRows = pinned.locator('[data-row]');
      await expect(pinned.getByRole('treeitem').first()).toHaveAttribute('aria-setsize', String(PINNED - 400 + 20), { timeout: 60_000 });
      const launched = await launchTimings(app);
      await bringToFront(app, shell);
      await setMotion(app, shell, overlay, motion === 'on');
      environment ??= await readEnvironment(app, shell);
      const renderers = await app.evaluate(({ webContents }) =>
        webContents
          .getAllWebContents()
          .map((c) => ({ pid: c.getOSProcessId(), name: /shell/.test(c.getURL()) ? 'shell' : /overlay/.test(c.getURL()) ? 'command bar' : '' }))
          .filter((r) => r.name),
      );
      const cdp = await shell.context().newCDPSession(shell);
      const scenario = `${PINNED.toLocaleString('en-US')} pinned`;
      const s: Session = { app, shell, overlay, cdp, renderers, scenario, motion };
      const settle = () => shell.waitForTimeout(SETTLE_MS);
      const repeat = (n: number, step: (i: number) => Step) => Array.from({ length: n }, (_, i) => step(i));
      let at = { x: 0, y: 0 };
      let to = { x: 0, y: 0 };
      const mounted: number[] = [await pinnedRows.count()];
      const locked = screenLocked();
      record({
        group: 'launch',
        name: 'Launch with a long Pinned',
        scenario,
        motion,
        locked,
        checks: [
          check('ready', (launched.shellReady ?? NaN) - (launched.mainEntry ?? NaN), BUDGET.launchMs, { locked }),
          check('painted', (launched.shellPainted ?? NaN) - (launched.mainEntry ?? NaN), BUDGET.launchMs, { display: true, locked }),
        ],
        detail: { sinceMainEntry: launched },
      });

      // The wheel over Pinned, down and back up.
      await interaction(s, 'Wheel over Pinned', [
        {
          setup: async () => {
            const box = (await pinned.boundingBox())!;
            at = { x: box.x + box.width / 2, y: Math.min(box.y + 200, box.y + box.height / 2) };
            await shell.mouse.move(at.x, at.y);
          },
          act: async () => {
            for (let i = 0; i < 20; i++) {
              await shell.mouse.wheel(0, 240);
              await shell.waitForTimeout(16);
            }
            for (let i = 0; i < 20; i++) {
              await shell.mouse.wheel(0, -240);
              await shell.waitForTimeout(16);
            }
            await settle();
          },
          verify: async () => void mounted.push(await pinnedRows.count()),
        },
      ]);

      // A drag within Pinned: rows make room live, then the drop settles.
      await interaction(s, 'Drag to reorder Pinned', repeat(2, () => ({
        setup: async () => {
          at = await centerOf(pinnedRows.nth(1));
          const target = (await pinnedRows.nth(4).boundingBox())!;
          await settle();
          to = { x: target.x + target.width / 2, y: target.y + target.height - 4 };
        },
        act: async () => {
          await drag(shell, at, to);
          await settle();
        },
        verify: async () => void mounted.push(await pinnedRows.count()),
      })));

      // Switching chords: to an empty one and back, where all of Pinned's rows draw again. Through the store, as
      // the switcher's keys do: before Pinned scrolled, its rows covered the switcher.
      const ids = () =>
        shell.evaluate(async () => {
          const chord = (window as unknown as { chord: { state: { snapshot(): Promise<{ windowId: string; state: { windows: Record<string, { activeChordId: string }>; chords: Record<string, { id: string; name: string }> } }> } } }).chord;
          const { windowId, state } = await chord.state.snapshot();
          return { windowId, active: state.windows[windowId]!.activeChordId, chords: Object.values(state.chords).map((c) => ({ id: c.id, name: c.name })) };
        });
      const home = await ids();
      await dispatch(shell, { t: 'chord.create', windowId: home.windowId, name: 'Work', icon: 'briefcase', theme: { stops: [{ l: 0.72, c: 0.1, h: 200 }], grain: 0.2, appearance: 'light' } });
      const work = (await ids()).chords.find((c) => c.name === 'Work')!.id;
      await settle();
      await interaction(s, 'Switch chords, long Pinned', repeat(4, (i) => ({
        act: async () => {
          await dispatch(shell, { t: 'chord.activate', windowId: home.windowId, chordId: i % 2 === 0 ? home.active : work });
          await settle();
        },
        verify: async () => {
          expect((await ids()).active).toBe(i % 2 === 0 ? home.active : work);
          if (i % 2 === 0) mounted.push(await pinnedRows.count());
        },
      })));

      record({
        group: 'renders',
        name: 'Pinned rows mounted',
        scenario,
        motion,
        locked: null,
        checks: [check('most mounted', max(mounted), PINNED_MOUNTED_MAX, { locked: null, unit: 'rows' })],
        detail: { mounted },
      });
    } finally {
      await app.close();
    }
  });
}

/* ---------- Your data's export ---------- */

/** S15's profile: 50,000 visits on 15,000 pages, and a sidebar's worth of Today tabs. */
const EXPORT = { visits: 50_000, pages: 15_000, tabs: 60 } as const;
/** The words typed while the export runs: long enough to cover it, every keystroke searching history. */
const EXPORT_TYPING = 'harmony cadence melody tempo chorus';

/**
 * Main while `run` runs: how late its 5 ms timer fires at worst (its event
 * loop's delay), and the CPU time its process used, which tells main's own
 * work from waiting for a CPU the other processes are using.
 */
async function mainLoad(app: ElectronApplication, run: () => Promise<void>): Promise<{ lag: number; cpuMs: number; wallMs: number }> {
  await app.evaluate(() => {
    const probe = { worst: 0, on: true, cpu: process.cpuUsage(), at: performance.now() };
    (globalThis as { chordLag?: typeof probe }).chordLag = probe;
    let last = performance.now();
    const tick = () => {
      const now = performance.now();
      probe.worst = Math.max(probe.worst, now - last - 5);
      last = now;
      if (probe.on) setTimeout(tick, 5);
    };
    setTimeout(tick, 5);
  });
  await run();
  return app.evaluate(() => {
    const probe = (globalThis as { chordLag?: { worst: number; on: boolean; cpu: NodeJS.CpuUsage; at: number } }).chordLag!;
    probe.on = false;
    const cpu = process.cpuUsage(probe.cpu);
    return { lag: probe.worst, cpuMs: (cpu.user + cpu.system) / 1000, wallMs: performance.now() - probe.at };
  });
}

/**
 * Typing in the command bar while Your data's work runs (an export, an
 * import): `typing` types EXPORT_TYPING with the command bar open while
 * `during` runs (until it's told typing is done), records the keystrokes, and
 * says what main did meanwhile, read from the same trace.
 */
async function typingSession(app: ElectronApplication, shell: Page, overlay: Page) {
  const renderers = await app.evaluate(({ webContents }) =>
    webContents
      .getAllWebContents()
      .map((c) => ({ pid: c.getOSProcessId(), name: /shell/.test(c.getURL()) ? 'shell' : /overlay/.test(c.getURL()) ? 'command bar' : '' }))
      .filter((r) => r.name),
  );
  const cdp = await shell.context().newCDPSession(shell);
  const s: Session = { app, shell, overlay, cdp, renderers, scenario: '50,000 visits', motion: 'on' };
  const typing = async (when: string, during?: (typed: () => boolean) => Promise<void>) => {
    await openCommandBar(shell, overlay);
    await takeMeasures(overlay, 'chord:keystroke');
    await takeMeasures(overlay, 'chord:keystroke-history');
    const locked = screenLocked();
    let typed = false;
    const act = async () => void (await Promise.all([during?.(() => typed), typeSlowly(overlay, EXPORT_TYPING).then(() => (typed = true))]));
    // Main's own work, from the same trace: its longest task, what was in it, and its busiest 30 ms.
    let task = NaN;
    let inside: string[] = [];
    let busiest = { ms: NaN, tasks: [] as number[] };
    const main = await mainLoad(app, () =>
      interaction(s, `Type in the command bar, ${when}`, [{ act }], (events) => {
        const pid = browserPid(events);
        if (pid === undefined) return;
        task = longestTask(events, pid, 'CrBrowserMain').ms;
        inside = insideLongestTask(events, pid, 'CrBrowserMain');
        busiest = busiestWindow(events, pid, 'CrBrowserMain', 30);
      }),
    );
    await recordTyping(s, when, locked);
    await closeCommandBar(overlay);
    return { ...main, task, inside, busiest, locked };
  };
  return { s, typing };
}

/**
 * Exporting 50,000 visits while typing in the command bar (S15 §7), exports
 * one after another so every keystroke lands during one: the export reads the
 * database in a process of its own, so the keystroke budgets hold (history's
 * searches go to chord-data, which the export never waits on), the shell's and
 * command bar's frames stay in budget, and main's own work, read from the same
 * trace, stays under a frame. Then the same profile once more, encrypted.
 */
test('export: 50,000 visits while typing in the command bar', async () => {
  test.setTimeout(300_000);
  cpuBusy = await measureCpuBusy();
  const out = mkdtempSync(join(tmpdir(), 'chord-perf-export-'));
  const app = await launch({ CHORD_PERF_TABS: String(EXPORT.tabs), CHORD_PERF_VISITS: String(EXPORT.visits), CHORD_PERF_PAGES: String(EXPORT.pages) });
  try {
    const overlay = await pageWhere(app, isOverlay);
    // Once every visit is written: the seeded pages, and the home page.
    const { shell, settings } = await yourData(app);
    const target = join(out, 'export.jsonl');
    await app.evaluate(({ dialog }, path) => {
      dialog.showSaveDialog = (async () => ({ canceled: false, filePath: path })) as typeof dialog.showSaveDialog;
    }, target);

    await bringToFront(app, shell);
    await setMotion(app, shell, overlay, true);
    environment ??= await readEnvironment(app, shell);
    const { s, typing } = await typingSession(app, shell, overlay);
    /** One export, from Settings' button as a click would: its wall time there, to *Saved*, and its size. */
    const exportOnce = () =>
      settings.evaluate(
        () =>
          new Promise<{ ms: number; bytes: number; phase: string }>((resolve) => {
            const api = (window as unknown as { chord: { exports: { onProgress(l: (p: { phase: string; bytes?: number }) => void): () => void } } }).chord.exports;
            const button = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Choose where to save…');
            const start = () => {
              // The last export's Saved has rendered, and the button is back.
              if (!button() || button()!.disabled) return void requestAnimationFrame(start);
              const t0 = performance.now();
              const off = api.onProgress((p) => {
                if (p.phase !== 'done' && p.phase !== 'failed') return;
                off();
                resolve({ ms: performance.now() - t0, bytes: p.bytes ?? 0, phase: p.phase });
              });
              button()!.click();
            };
            start();
          }),
      );

    // A first pass warms the command bar up; then typing alone, what main does without an export.
    await openCommandBar(shell, overlay);
    await typeSlowly(overlay, 'warm up');
    await closeCommandBar(overlay);
    const alone = await typing('before an export');
    // Then the same words while exports run one after another, so every keystroke lands during one.
    const runs: { ms: number; bytes: number; phase: string }[] = [];
    const during = await typing('during exports', async (typed) => {
      while (!typed()) runs.push(await exportOnce());
    });
    expect(runs.length).toBeGreaterThan(0);
    expect(runs.every((r) => r.phase === 'done')).toBe(true);
    const text = readFileSync(target, 'utf8');
    const pages = text.split('\n').filter((line) => line.startsWith('{"type":"page"')).length;
    expect(pages).toBe(EXPORT.pages + 1);
    const walls = runs.map((r) => r.ms);
    record({
      group: 'export',
      name: 'Export: 50,000 visits, plain',
      scenario: s.scenario,
      motion: null,
      locked: during.locked,
      checks: [
        // Main's own work while exports run, from the trace: no task past a frame, and room to spare in any 30 ms (rule 1).
        check('main task', during.task, BUDGET.frameMs, { locked: during.locked }),
        check('main busiest 30 ms', during.busiest.ms, BUDGET.frameMs, { locked: during.locked }),
        check('wall time', median(walls), 10_000, { locked: during.locked }),
      ],
      detail: {
        mainTaskMs: { alone: round(alone.task), during: round(during.task), inside: during.inside },
        mainBusiest30Ms: { alone: alone.busiest, during: during.busiest },
        // How late a 5 ms timer in main fired at worst: reported, not held, since it varies run to run (typing alone too).
        mainLagMs: { alone: round(alone.lag), during: round(during.lag) },
        // Main's process CPU time (every thread, IPC and launching processes included): what each export costs it.
        mainCpuMs: { alone: round(alone.cpuMs), during: round(during.cpuMs), perExport: round((during.cpuMs - alone.cpuMs * (during.wallMs / alone.wallMs)) / runs.length) },
        exports: runs.length,
        wallMs: { median: round(median(walls)), worst: round(max(walls)), runs: walls.map(round) },
        bytes: runs.at(-1)?.bytes ?? 0,
        pages,
        typedMs: round(EXPORT_TYPING.length * 120 + 300),
      },
    });

    // The same profile encrypted: scrypt's half second, then deflate and AES-GCM, all in the export's process.
    await settings.getByRole('switch', { name: 'Encrypt with a passphrase' }).click();
    await settings.getByRole('button', { name: 'Suggest one' }).click();
    await app.evaluate(({ dialog }, path) => {
      dialog.showSaveDialog = (async () => ({ canceled: false, filePath: path })) as typeof dialog.showSaveDialog;
    }, join(out, 'export.chorddata'));
    const sealed = await exportOnce();
    expect(sealed.phase).toBe('done');
    record({
      group: 'export',
      name: 'Export: 50,000 visits, encrypted',
      scenario: s.scenario,
      motion: null,
      locked: screenLocked(),
      checks: [check('wall time', sealed.ms, 10_000, { locked: null })],
      detail: { wallMs: round(sealed.ms), bytes: sealed.bytes, plainBytes: runs.at(-1)?.bytes ?? 0 },
    });
  } finally {
    await app.close();
  }
});

/* ---------- Your data's import ---------- */

/** One import from Settings' API, as its buttons do: the file read and counted, imported, then undone. */
interface ImportRun {
  phase: string;
  readMs: number;
  importMs: number;
  undoMs: number;
  pages: number;
  /** The preview said it was a new profile: a restore. */
  newProfile: boolean;
}

/** S15's profile, each launch a fresh one: 50,000 visits on 15,000 pages and a sidebar's worth of Today tabs. */
const SEEDED = { CHORD_PERF_TABS: String(EXPORT.tabs), CHORD_PERF_VISITS: String(EXPORT.visits), CHORD_PERF_PAGES: String(EXPORT.pages) };
/**
 * A new profile: first run's one tab, and no more history than a clearly fresh
 * Chord has (core's FRESH_PAGES, the home page's with these): enough to search
 * as you type, though most of what's found arrives with the import.
 */
const FRESH = { CHORD_PERF_TABS: '0', CHORD_PERF_VISITS: '15', CHORD_PERF_PAGES: '15' };

/**
 * Settings → Your data, its Export card open, once every seeded visit is written. The card counts once, as it opens, so
 * chord-data's count is waited for first: the first tab's page can be written after the seeded ones, and on a slow
 * runner after the card has counted, which then never showed the last page (#459).
 */
async function yourData(app: ElectronApplication, pages = '15,001 pages'): Promise<{ shell: Page; settings: Page }> {
  const shell = await pageWhere(app, isShell);
  await shell.evaluate(() => (window as unknown as { chord: { action: { run(a: string): Promise<void> } } }).chord.action.run('app.settings'));
  const settings = await pageWhere(app, isSettings);
  const want = Number(pages.replace(/\D/g, ''));
  const written = () => settings.evaluate(() => (window as unknown as { chord: { exports: { counts(): Promise<{ pages: number }> } } }).chord.exports.counts().then((c) => c.pages));
  await expect.poll(written, { timeout: 60_000 }).toBe(want);
  await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Your data' }).click();
  await settings.getByRole('button', { name: 'Export…' }).click();
  await expect(settings.getByText(pages, { exact: true })).toBeVisible();
  return { shell, settings };
}

/** The file the import checks bring in: S15's profile, exported once. */
let importFile: Promise<string> | null = null;
const fileToImport = () => (importFile ??= exportForImport());
async function exportForImport(): Promise<string> {
  const file = join(mkdtempSync(join(tmpdir(), 'chord-perf-import-')), 'import.jsonl');
  const from = await launch(SEEDED);
  try {
    const { settings } = await yourData(from);
    await from.evaluate(({ dialog }, path) => {
      dialog.showSaveDialog = (async () => ({ canceled: false, filePath: path })) as typeof dialog.showSaveDialog;
    }, file);
    await settings.getByRole('button', { name: 'Choose where to save…' }).click();
    await expect(settings.getByText(/^Saved import\.jsonl, /)).toBeVisible({ timeout: 60_000 });
    return file;
  } finally {
    await from.close();
  }
}

/**
 * Importing a Chord file of 50,000 visits on 15,000 pages while typing in the
 * command bar (S15 §7, §9): S15's profile exported, then imported into another
 * with the same pages visited at other times, so every page is weighed against
 * its own visits; each import is undone and the next begins, so every
 * keystroke lands during one (reading, setup, history or Undo). Into a profile
 * with data (something pinned), and into a new one, where the file's chord
 * takes the first-run chord's place and the window goes to it (a restore). The
 * import process reads and plans; history goes to chord-data in batches that
 * fit between two keystrokes' searches, and Undo gives it back in slices; main
 * applies setup a part at a time. The keystroke budgets hold, the shell's and
 * command bar's frames stay in budget, and main's own work, read from the same
 * trace, stays under a frame.
 */
for (const into of ['a profile with data', 'a new profile'] as const) {
  test(`import: 50,000 visits into ${into} while typing in the command bar`, async () => {
    test.setTimeout(400_000);
    const file = await fileToImport();
    cpuBusy = await measureCpuBusy();
    const fresh = into === 'a new profile';
    const app = await launch(fresh ? FRESH : SEEDED);
    try {
      const overlay = await pageWhere(app, isOverlay);
      const { shell, settings } = await yourData(app, fresh ? '16 pages' : '15,001 pages');
      if (into === 'a profile with data') {
        // Something pinned: the profile keeps its chord, and the file's comes in beside it.
        const tab = await shell.evaluate(async () => {
          const { state } = await (window as unknown as { chord: { state: { snapshot(): Promise<{ state: { nodes: Record<string, Record<string, { id: string; kind: string; section: string }>> } }> } } }).chord.state.snapshot();
          return Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.section === 'today')!.id;
        });
        await shell.evaluate((nodeId) => (window as unknown as { chord: { state: { dispatch(c: unknown): Promise<void> } } }).chord.state.dispatch({ t: 'tab.pin', nodeId }), tab);
      }
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog;
      }, file);
      await bringToFront(app, shell);
      await setMotion(app, shell, overlay, true);
      environment ??= await readEnvironment(app, shell);
      const { s, typing } = await typingSession(app, shell, overlay);
      const importOnce = () =>
        settings.evaluate(async (): Promise<ImportRun> => {
          type Progress = { importId: string; phase: string; counts: { pages: number } };
          const api = (
            window as unknown as {
              chord: {
                files: {
                  choose(): Promise<{ ok: boolean; fileId?: string }>;
                  open(fileId: string, passphrase: null): Promise<{ ok: true; preview: { newProfile: boolean } } | { ok: false }>;
                  run(fileId: string, choices: Record<string, boolean>): Promise<{ ok: boolean; importId?: string }>;
                  undo(importId: string): Promise<void>;
                  onProgress(listener: (p: Progress) => void): () => void;
                };
              };
            }
          ).chord.files;
          const next = (phases: string[]) =>
            new Promise<Progress>((resolve) => {
              const off = api.onProgress((p) => {
                if (!phases.includes(p.phase)) return;
                off();
                resolve(p);
              });
            });
          const t0 = performance.now();
          const chosen = await api.choose();
          const opened = chosen.ok ? await api.open(chosen.fileId!, null) : { ok: false as const };
          if (!opened.ok) return { phase: 'unread', readMs: 0, importMs: 0, undoMs: 0, pages: 0, newProfile: false };
          const t1 = performance.now();
          const finished = next(['done', 'failed']);
          const run = await api.run(chosen.fileId!, { history: true, assistant: true, effects: true, settings: false });
          if (!run.ok) return { phase: 'refused', readMs: t1 - t0, importMs: 0, undoMs: 0, pages: 0, newProfile: opened.preview.newProfile };
          const done = await finished;
          const t2 = performance.now();
          const undone = next(['undone']);
          await api.undo(run.importId!);
          await undone;
          return { phase: done.phase, readMs: t1 - t0, importMs: t2 - t1, undoMs: performance.now() - t2, pages: done.counts.pages, newProfile: opened.preview.newProfile };
        });

      // A first pass warms the command bar up; then typing alone, what main does without an import.
      await openCommandBar(shell, overlay);
      await typeSlowly(overlay, 'warm up');
      await closeCommandBar(overlay);
      const alone = await typing('before an import');
      // Then the same words while imports run one after another, so every keystroke lands during one.
      const runs: ImportRun[] = [];
      const during = await typing('during imports', async (typed) => {
        while (!typed()) runs.push(await importOnce());
      });
      expect(runs.length).toBeGreaterThan(0);
      expect(runs.every((r) => r.phase === 'done')).toBe(true);
      // A restore only into a clearly fresh Chord: every import, since each is undone before the next.
      expect(runs.map((r) => r.newProfile)).toEqual(runs.map(() => fresh));
      // Every page was here, visited at other times: each one's visits came in.
      expect(runs.map((r) => r.pages)).toEqual(runs.map(() => EXPORT.pages + 1));
      const imports = runs.map((r) => r.importMs);
      record({
        group: 'import',
        name: `Import: 50,000 visits into ${into}`,
        scenario: s.scenario,
        motion: null,
        locked: during.locked,
        checks: [
          // Main's own work while imports run, from the trace: no task past a frame, and room to spare in any 30 ms (rule 1).
          check('main task', during.task, BUDGET.frameMs, { locked: during.locked }),
          check('main busiest 30 ms', during.busiest.ms, BUDGET.frameMs, { locked: during.locked }),
          check('wall time', median(imports), 10_000, { locked: during.locked }),
        ],
        detail: {
          mainTaskMs: { alone: round(alone.task), during: round(during.task), inside: during.inside },
          mainBusiest30Ms: { alone: alone.busiest, during: during.busiest },
          // How late a 5 ms timer in main fired at worst: reported, not held, since it varies run to run (typing alone too).
          mainLagMs: { alone: round(alone.lag), during: round(during.lag) },
          // Main's process CPU time (every thread, IPC and launching processes included): what each import and its Undo cost it.
          mainCpuMs: { alone: round(alone.cpuMs), during: round(during.cpuMs), perImport: round((during.cpuMs - alone.cpuMs * (during.wallMs / alone.wallMs)) / runs.length) },
          imports: runs.length,
          // Reading the file and counting it against what's here; importing (setup, then history); and its Undo.
          readMs: { median: round(median(runs.map((r) => r.readMs))), worst: round(max(runs.map((r) => r.readMs))) },
          importMs: { median: round(median(imports)), worst: round(max(imports)), runs: imports.map(round) },
          undoMs: { median: round(median(runs.map((r) => r.undoMs))), worst: round(max(runs.map((r) => r.undoMs))) },
          pages: runs[0]!.pages,
        },
      });
    } finally {
      await app.close();
    }
  });
}

/* ---------- Your data's sync ---------- */

/** Sync's costs as chord-data measures them (main's test hook): writes with sync on and off, the stamping hook, frames, merged slices. */
interface SyncTimings {
  write: number[];
  writeOff: number[];
  stamp: number[];
  frame: number[];
  frameBytes: number[];
  merge: number[];
  plan: number[];
  /** Pages of a snapshot, read for the worker as it writes them. */
  page: number[];
  /** Sync's other steps on chord-data's thread, by name. */
  steps: { what: string; ms: number }[];
}
/** The slowest of sync's other steps on chord-data's thread: what they were, and how long. */
const slowest = (steps: { what: string; ms: number }[], n = 3) => [...steps].sort((a, b) => b.ms - a.ms).slice(0, n).map((s) => `${s.what} ${round(s.ms)}`);
const syncHook = <T>(app: ElectronApplication, name: string) => app.evaluate((_electron, hook) => (globalThis as unknown as { chordTestHooks: Record<string, () => Promise<unknown>> }).chordTestHooks[hook]!(), name) as Promise<T>;
const SYNC_PASSPHRASE = 'harbor lantern quietly orbit maple';
/** scrypt at its smallest for a folder the test writes itself: the cost measured is sync's, not the key's. */
const FAST_KDF = { N: 2 ** 10, r: 8, p: 1 };

/** A folder on the disk, as sync's worker sees one (the test writes another computer's log into it with core's protocol). */
function diskFolder(root: string): SyncFs {
  const at = (path: string) => (path ? join(root, ...path.split('/')) : root);
  return {
    list: async (path) => (existsSync(at(path)) ? readdirSync(at(path)) : null),
    stat: async (path) => {
      const s = statSync(at(path), { throwIfNoEntry: false });
      return s?.isFile() ? { size: s.size, mtime: s.mtimeMs } : null;
    },
    read: async (path, position, length) => {
      const fd = openSync(at(path), 'r');
      try {
        const buffer = Buffer.alloc(length);
        return new Uint8Array(buffer.subarray(0, readSync(fd, buffer, 0, length, position)));
      } finally {
        closeSync(fd);
      }
    },
    create: async (path, bytes, exclusive) => writeFileSync(at(path), bytes, { flag: exclusive ? 'wx' : 'w' }),
    append: async (path, bytes) => appendFileSync(at(path), bytes),
    rename: async (from, to) => renameSync(at(from), at(to)),
    mkdir: async (path) => void mkdirSync(at(path), { recursive: true }),
    remove: async (path) => rmSync(at(path), { recursive: true, force: true }),
    cutBack: async (path, to, expect) => {
      const bytes = readFileSync(at(path));
      if (bytes.length !== to + expect.length || !bytes.subarray(to).equals(Buffer.from(expect))) return false;
      truncateSync(at(path), to);
      return true;
    },
  };
}

/** Turns sync on in Settings' own way (its API), the folder picker answered in main: a new folder, or one to join with *Keep both*. */
async function turnOnSync(app: ElectronApplication, shell: Page, folder: string): Promise<Page> {
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog;
  }, folder);
  await shell.evaluate(() => (window as unknown as { chord: { action: { run(a: string): Promise<void> } } }).chord.action.run('app.settings'));
  const settings = await pageWhere(app, isSettings);
  const state = await settings.evaluate(async (passphrase) => {
    const sync = (
      window as unknown as {
        chord: {
          sync: {
            chooseFolder(): Promise<{ ok: boolean; folderId?: string; inspection?: { state: string } }>;
            setup(id: string, p: string): Promise<{ ok: boolean; view?: { state: string } }>;
            join(id: string, p: string): Promise<{ ok: boolean; view?: { state: string } }>;
            choose(mode: string): Promise<{ ok: boolean; view?: { state: string } }>;
          };
        };
      }
    ).chord.sync;
    const folder = await sync.chooseFolder();
    if (!folder.ok) return 'no folder';
    if (folder.inspection?.state === 'new') return (await sync.setup(folder.folderId!, passphrase)).view?.state ?? 'failed';
    const joined = await sync.join(folder.folderId!, passphrase);
    if (joined.view?.state === 'choosing') return (await sync.choose('both')).view?.state ?? 'failed';
    return joined.view?.state ?? 'failed';
  }, SYNC_PASSPHRASE);
  expect(state).toBe('on');
  return settings;
}

/** chord-data's private memory (MB): its worker thread, when there is one, is in the same process. */
async function chordDataMemory(app: ElectronApplication): Promise<number> {
  await new Promise((done) => setTimeout(done, 2000));
  return round((await processMemory(app)).get('chord-data') ?? NaN);
}

/**
 * Where the sync row is (#662): it hung once on Windows, and a timeout alone says nothing of where. Printed only when it
 * times out: each step with its time, whether main and chord-data still answer, then whether Chord can quit and what's left.
 */
let syncSteps: { what: string; at: number }[] = [];
let syncApp: ElectronApplication | undefined;
const syncStep = (what: string) => void syncSteps.push({ what, at: Date.now() });
test.afterEach(async () => {
  const steps = syncSteps;
  const app = syncApp;
  syncSteps = [];
  syncApp = undefined;
  if (test.info().status !== 'timedOut' || steps.length === 0) return;
  const answers = async (ask: () => Promise<unknown>, ms = 5000) => {
    const t0 = Date.now();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<string>((done) => (timer = setTimeout(() => done(`no answer in ${ms / 1000} s`), ms)));
    const answer = ask().then(
      (value) => `answers in ${Date.now() - t0} ms: ${JSON.stringify(value)}`,
      (error: unknown) => `fails: ${String(error).slice(0, 300)}`,
    );
    return Promise.race([answer, late]).finally(() => clearTimeout(timer));
  };
  const now = Date.now();
  const lines = steps.map((s, i) => `  ${s.what}: ${(steps[i + 1]?.at ?? now) - s.at} ms${i === steps.length - 1 ? ' (stuck here)' : ''}`);
  let processes: { pid: number; what: string }[] = [];
  if (app) {
    lines.push(
      `  main ${await answers(async () => {
        processes = await app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().map((m) => ({ pid: m.pid, what: m.name ?? m.type })));
        return processes.map((p) => `${p.what} ${p.pid}`);
      })}`,
    );
    lines.push(`  chord-data ${await answers(async () => slowest((await syncHook<SyncTimings>(app, 'syncTimings')).steps))}`);
  }
  if (app) {
    // Quitting as a person would: main allows 2 s for each part of it, so 20 s is far past a slow one.
    lines.push(`  quit ${await answers(() => app.close().then(() => 'closed'), 20_000)}`);
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        // Windows won't let us open a sandboxed process (EPERM): it's still there.
        return (error as NodeJS.ErrnoException).code === 'EPERM';
      }
    };
    lines.push(`  left running: ${processes.filter((p) => alive(p.pid)).map((p) => `${p.what} ${p.pid}`).join(', ') || (processes.length > 0 ? 'none' : 'unknown (main never answered)')}`);
  }
  console.log(`#662: the sync row timed out\n${lines.join('\n')}`);
});

/**
 * One change, from its stamp to its frame (S15 §7): a chord renamed, then
 * written to the folder at once (not 3 s later), each time; with a sidebar's
 * worth of tabs. Before: the same writes with sync off. After: the stamping
 * hook inside write(), the whole write, and the worker's frame from asking to
 * answer, with the frame's size. And chord-data's memory with sync off, with
 * its worker on, and off again.
 */
test('sync: one change, stamp to frame; chord-data’s memory with the sync worker on and off', async () => {
  test.setTimeout(240_000);
  cpuBusy = await measureCpuBusy();
  const folder = mkdtempSync(join(tmpdir(), 'chord-perf-sync-'));
  syncStep('launch');
  const app = await launch({ CHORD_PERF_TABS: String(EXPORT.tabs) });
  syncApp = app;
  syncStep('the window, and two tabs pinned');
  try {
    const shell = await pageWhere(app, isShell);
    await expect(shell.getByRole('tree', { name: 'Unpinned tabs' })).toBeVisible();
    const chordId = await shell.evaluate(async () => {
      const { state, windowId } = await (window as unknown as { chord: { state: { snapshot(): Promise<{ windowId: string; state: { windows: Record<string, { activeChordId: string }> } }> } } }).chord.state.snapshot();
      return state.windows[windowId]!.activeChordId;
    });
    // Two of its Today tabs pinned, so the chord has synced tabs as well as a name.
    await shell.evaluate(async () => {
      const chord = (window as unknown as { chord: { state: { snapshot(): Promise<{ state: { nodes: Record<string, Record<string, { id: string; kind: string; section: string }>> } }>; dispatch(c: unknown): Promise<void> } } }).chord.state;
      const { state } = await chord.snapshot();
      for (const node of Object.values(state.nodes).flatMap((b) => Object.values(b)).filter((n) => n.kind === 'tab' && n.section === 'today').slice(0, 2)) await chord.dispatch({ t: 'tab.pin', nodeId: node.id });
    });
    const CHANGES = 30;
    const rename = async (i: number) => {
      await shell.evaluate(({ chordId, name }) => (window as unknown as { chord: { state: { dispatch(c: unknown): Promise<void> } } }).chord.state.dispatch({ t: 'chord.update', chordId, name }), { chordId, name: `Chord ${i}` });
      const t0 = Date.now();
      await syncHook(app, 'syncWrite');
      return Date.now() - t0;
    };
    syncStep('memory, sync off');
    const memoryOff = await chordDataMemory(app);
    for (let i = 0; i < CHANGES; i++) {
      syncStep(`sync off, change ${i + 1}`);
      await rename(i);
    }
    syncStep('timings, sync off');
    const before = await syncHook<SyncTimings>(app, 'syncTimings');

    syncStep('turning sync on');
    await turnOnSync(app, shell, folder);
    syncStep('memory, sync on');
    const memoryOn = await chordDataMemory(app);
    const ends: number[] = [];
    for (let i = 0; i < CHANGES; i++) {
      syncStep(`sync on, change ${i + 1}`);
      ends.push(await rename(CHANGES + i));
    }
    syncStep('timings, sync on');
    const after = await syncHook<SyncTimings>(app, 'syncTimings');
    syncStep('turning sync off');
    await syncHook(app, 'syncOff');
    syncStep('memory, sync off again');
    const memoryAfter = await chordDataMemory(app);

    const writesOff = before.writeOff.slice(-CHANGES);
    const writesOn = after.write.slice(-CHANGES);
    const stamps = after.stamp.slice(-CHANGES);
    const frames = after.frame.slice(-CHANGES);
    expect(frames.length).toBe(CHANGES);
    record({
      group: 'sync',
      name: 'Sync: one change, stamp to frame',
      scenario: `${EXPORT.tabs} Today tabs`,
      motion: null,
      locked: screenLocked(),
      checks: [
        // chord-data's thread answers the command bar's searches: the hook and the write it's in stay far under a frame.
        check('write with sync on', max(writesOn), BUDGET.fastFrameMs, { locked: null }),
        check('stamping hook', max(stamps), BUDGET.fastFrameMs, { locked: null }),
        // The frame: the worker seals and appends it, off chord-data's thread.
        check('frame', median(frames), 100, { locked: null }),
      ],
      detail: {
        writeOffMs: { median: round(median(writesOff)), worst: round(max(writesOff)) },
        writeOnMs: { median: round(median(writesOn)), worst: round(max(writesOn)) },
        stampMs: { median: round(median(stamps) * 100) / 100, worst: round(max(stamps) * 100) / 100 },
        frameMs: { median: round(median(frames)), worst: round(max(frames)) },
        frameBytes: { median: median(after.frameBytes.slice(-CHANGES)), worst: max(after.frameBytes.slice(-CHANGES)) },
        // From the test asking for the write to the frame being in the folder: main, chord-data and the worker, round trip.
        changeToFrameMs: { median: round(median(ends)), worst: round(max(ends)) },
        changes: CHANGES,
      },
    });
    record({
      group: 'sync',
      name: 'Sync: chord-data’s memory, worker on and off',
      scenario: 'one window',
      motion: null,
      locked: null,
      // Reported: the worker thread's own heap, and what turning sync off gives back.
      checks: [],
      detail: { offMb: memoryOff, onMb: memoryOn, offAgainMb: memoryAfter, workerMb: round(memoryOn - memoryOff) },
    });
  } finally {
    syncStep('closing');
    await app.close();
  }
});

/**
 * Keystrokes during a large merge (S15 §7): S15's realistic setup (12 chords,
 * 260 pinned tabs in 40 folders, 200 icons, 24 Favorites, 30 routes, Effects
 * on 40 sites) is another computer's log in the folder, which this Chord, with
 * 50,000 visits of history, joins while the command bar types: about 1,500
 * records merged and 600 things applied. Then, typing again, that computer
 * renames every folder and tab, a frame of 300 records a few times a second
 * (its own writes come 3 s apart at most), each merged by chord-data in slices
 * between the searches and applied by main a part at a time. The keystroke
 * budgets hold, and main's own work stays under a frame.
 */
test('sync: keystrokes during a large merge', async () => {
  test.setTimeout(400_000);
  cpuBusy = await measureCpuBusy();
  const folder = mkdtempSync(join(tmpdir(), 'chord-perf-sync-merge-'));
  // Another computer's log, written as its worker would, with core's own protocol.
  const fs = diskFolder(join(folder, 'Chord sync'));
  await fs.mkdir('');
  const root = await writeSyncFile(fs, 1, SYNC_PASSPHRASE, 'f00df00df00df00d', nodeCrypto, FAST_KDF);
  const OTHER = 'f00df00df00df00d';
  let clock = Date.now() - 60_000;
  const stamp = (): [number, number, string] => [++clock, 0, OTHER];
  const THEME = { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' };
  const icons = Array.from({ length: 200 }, (_, i) => {
    const bytes = Buffer.from(`icon ${i} `.repeat(40));
    return { id: `sha256-${createHash('sha256').update(bytes).digest('hex')}`, mime: 'image/png', data: bytes.toString('base64') };
  });
  const setup: DataRecord[] = [
    { type: 'device', id: OTHER, at: stamp(), set: { name: 'Perf desk', os: 'Linux', app: '0.5.0' } },
    ...icons.map((icon): DataRecord => ({ type: 'icon', id: icon.id, set: { mime: icon.mime, data: icon.data } })),
    ...Array.from({ length: 12 }, (_, c): DataRecord => ({ type: 'chord', id: `c${c}`, at: stamp(), set: { name: `Chord ${c}`, icon: 'C', theme: THEME, rank: `a${String(c).padStart(2, '0')}V`, profile: 'default', created: 1 } })),
    ...Array.from({ length: 40 }, (_, f): DataRecord => ({ type: 'folder', id: `f${f}`, at: stamp(), set: { pos: { chord: `c${f % 12}`, section: 'pinned', parent: null, rank: `b${String(f).padStart(3, '0')}V` }, title: `Folder ${f}`, collapsed: true, created: 1 } })),
    ...Array.from({ length: 260 }, (_, t): DataRecord => {
      const inFolder = t < 200;
      const chord = inFolder ? `c${(t % 40) % 12}` : `c${t % 12}`;
      return {
        type: 'tab',
        id: `t${t}`,
        at: stamp(),
        set: { pos: { chord, section: 'pinned', parent: inFolder ? `f${t % 40}` : null, rank: `c${String(t).padStart(3, '0')}` }, pinnedUrl: `${site.origin}/perf/${t}`, title: `Page ${t}`, customTitle: null, icon: icons[t % 200]!.id, muted: false, created: 1 },
      };
    }),
    ...Array.from({ length: 24 }, (_, i): DataRecord => ({ type: 'favorite', id: `fav${i}`, at: stamp(), set: { url: `https://fav${i}.test/`, title: `Favorite ${i}`, icon: icons[i]!.id, rank: `a${String(i).padStart(2, '0')}V`, created: 1 } })),
    ...Array.from({ length: 30 }, (_, i): DataRecord => ({ type: 'route', id: `route${i}.test`, at: stamp(), set: { chord: `c${i % 12}`, created: 1 } })),
    ...Array.from({ length: 40 }, (_, i): DataRecord => ({ type: 'effects', id: `fx${i}.test`, at: stamp(), set: { wet: true, css: `h1 { color: rgb(${i}, 0, 0) }`, cssOn: true, hidden: [], presets: [], assistant: [] } })),
  ];
  let own: OwnSegment = await writeSnapshot(fs, { generation: 1, device: OTHER }, [setup], root, { app: '0.5.0', device: [setup[0]!] }, nodeCrypto);
  let generation = 0;
  /** That computer renames every folder and tab: one frame of 300 records. */
  const renameAll = async () => {
    generation++;
    const records: DataRecord[] = [
      ...Array.from({ length: 40 }, (_, f): DataRecord => ({ type: 'folder', id: `f${f}`, at: stamp(), set: { title: `Folder ${f} · ${generation}` } })),
      ...Array.from({ length: 260 }, (_, t): DataRecord => ({ type: 'tab', id: `t${t}`, at: stamp(), set: { customTitle: `Page ${t} · ${generation}` } })),
    ];
    const appended = await appendRecords(fs, own, records, root, { app: '0.5.0', device: [] }, nodeCrypto);
    if (!appended.ok) throw new Error(appended.problem);
    own = appended.own;
  };

  const app = await launch(SEEDED);
  try {
    const overlay = await pageWhere(app, isOverlay);
    const { shell, settings } = await yourData(app);
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog;
    }, folder);
    /** Pinned folders and tabs, and how many are named with `suffix`: read in main by a development hook, so the check costs main next to nothing. */
    const pinned = (suffix = '') => app.evaluate((_electron, end) => (globalThis as unknown as { chordTestHooks: { pinnedNames(s: string): { count: number; named: number } } }).chordTestHooks.pinnedNames(end), suffix);
    /** Joining, as Settings' card does it (*Keep both*: this profile has 50,000 visits of its own), and the whole setup in the sidebar. */
    const join = async (): Promise<number> => {
      const t0 = performance.now();
      const state = await settings.evaluate(async (passphrase) => {
        const sync = (
          window as unknown as {
            chord: { sync: { chooseFolder(): Promise<{ ok: boolean; folderId?: string }>; join(id: string, p: string): Promise<{ ok: boolean; view?: { state: string } }>; choose(mode: string): Promise<{ ok: boolean; view?: { state: string } }> } };
          }
        ).chord.sync;
        const folder = await sync.chooseFolder();
        const joined = await sync.join(folder.folderId!, passphrase);
        return joined.view?.state === 'choosing' ? ((await sync.choose('both')).view?.state ?? 'failed') : (joined.view?.state ?? 'failed');
      }, SYNC_PASSPHRASE);
      expect(state).toBe('on');
      await expect.poll(async () => (await pinned()).count, { timeout: 30_000, intervals: [100] }).toBe(300);
      return performance.now() - t0;
    };
    /** One frame from that computer: written, chord-data told to look, and every tab's new name on screen. */
    const roundOnce = async (): Promise<number> => {
      const t0 = performance.now();
      await renameAll();
      await syncHook(app, 'syncRead');
      const name = `· ${generation}`;
      await expect.poll(async () => (await pinned(name)).named, { timeout: 20_000, intervals: [100] }).toBe(300);
      return performance.now() - t0;
    };

    await bringToFront(app, shell);
    await setMotion(app, shell, overlay, true);
    environment ??= await readEnvironment(app, shell);
    const { s, typing } = await typingSession(app, shell, overlay);
    await openCommandBar(shell, overlay);
    await typeSlowly(overlay, 'warm up');
    await closeCommandBar(overlay);
    const alone = await typing('before a merge');
    // The large merge: joining, while typing. Its 1,500 records merged, and 600 things applied.
    let joinMs = NaN;
    const joining = await typing('while joining', async () => {
      joinMs = await join();
    });
    const before = await syncHook<SyncTimings>(app, 'syncTimings');
    // Then frames of 300 changes from that computer, one after another, a few times a second (its own writes come 3 s apart at most).
    const rounds: number[] = [];
    const during = await typing('during frames of 300 changes', async (typed) => {
      while (!typed()) {
        rounds.push(await roundOnce());
        await new Promise((done) => setTimeout(done, 400));
      }
    });
    expect(rounds.length).toBeGreaterThan(0);
    const after = await syncHook<SyncTimings>(app, 'syncTimings');
    const joinMerges = before.merge;
    const merges = after.merge.slice(before.merge.length);
    for (const [label, main, extra] of [
      ['while joining', joining, { joinMs: round(joinMs), mergeSliceMs: { median: round(median(joinMerges)), worst: round(max(joinMerges)), slices: joinMerges.length }, planMs: { worst: round(max(before.plan)) }, writeMs: { worst: round(max(before.write)) }, snapshotPageMs: { worst: round(max(before.page)), pages: before.page.length }, otherStepsMs: slowest(before.steps) }],
      [
        'during frames of 300 changes',
        during,
        {
          rounds: rounds.length,
          // From the other computer writing its frame to every tab's new name in the sidebar.
          roundMs: { median: round(median(rounds)), worst: round(max(rounds)) },
          mergeSliceMs: { median: round(median(merges)), worst: round(max(merges)), slices: merges.length },
          // chord-data's other work for each frame: what changed, read back for main (its pushes); main's writes of what it applied.
          planMs: { median: round(median(after.plan.slice(before.plan.length))), worst: round(max(after.plan.slice(before.plan.length))) },
          writeMs: { median: round(median(after.write.slice(before.write.length))), worst: round(max(after.write.slice(before.write.length))) },
          otherStepsMs: slowest(after.steps.slice(before.steps.length)),
        },
      ],
    ] as const) {
      const slices = label === 'while joining' ? joinMerges : merges;
      record({
        group: 'sync',
        name: `Sync: a large merge, ${label}`,
        scenario: s.scenario,
        motion: null,
        locked: main.locked,
        checks: [
          // Main's own work while changes are applied, from the trace: no task past a frame, and room to spare in any 30 ms (rule 1).
          check('main task', main.task, BUDGET.frameMs, { locked: main.locked }),
          check('main busiest 30 ms', main.busiest.ms, BUDGET.frameMs, { locked: main.locked }),
          // chord-data's thread answers the command bar's searches between merged slices: none past a keystroke's budget.
          check('merge slice', max(slices), BUDGET.historyKeystrokeMs, { locked: null }),
        ],
        detail: {
          mainTaskMs: { alone: round(alone.task), during: round(main.task), inside: main.inside },
          mainBusiest30Ms: { alone: alone.busiest, during: main.busiest },
          mainLagMs: { alone: round(alone.lag), during: round(main.lag) },
          ...extra,
        },
      });
    }
  } finally {
    await app.close();
  }
});
/**
 * Keystrokes while joining with a large setup of this computer's own (S15
 * §13): 500 pinned tabs here, each with an icon of its own, and Effects at
 * their largest on 40 sites, join a small synced setup (*Keep both*) while the
 * command bar types. What's here is read into the copy a page at a time, by
 * bytes, and added in slices of about 128 KB; then, typing again, `local` is
 * checked against the rows (the idle reconcile's drift check), a page at a
 * time. The keystroke budgets hold, and none of sync's steps on chord-data's
 * thread passes a keystroke's.
 */
test('sync: keystrokes while joining with 500 pinned tabs and 40 large Effects here', async () => {
  test.setTimeout(400_000);
  cpuBusy = await measureCpuBusy();
  const folder = mkdtempSync(join(tmpdir(), 'chord-perf-sync-join-'));
  const fs = diskFolder(join(folder, 'Chord sync'));
  await fs.mkdir('');
  const OTHER = 'f00df00df00df00e';
  const root = await writeSyncFile(fs, 1, SYNC_PASSPHRASE, OTHER, nodeCrypto, FAST_KDF);
  const THEME = { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' };
  const setup: DataRecord[] = [
    { type: 'device', id: OTHER, at: [Date.now() - 60_000, 0, OTHER], set: { name: 'Perf laptop', os: 'Linux', app: '0.5.0' } },
    { type: 'chord', id: 'synced', at: [Date.now() - 60_000, 1, OTHER], set: { name: 'Synced', icon: 'S', theme: THEME, rank: 'az', profile: 'default', created: 1 } },
  ];
  await writeSnapshot(fs, { generation: 1, device: OTHER }, [setup], root, { app: '0.5.0', device: [setup[0]!] }, nodeCrypto);

  const app = await launch({ ...SEEDED, CHORD_PERF_PINNED: '500', CHORD_PERF_EFFECTS: '40' });
  try {
    const overlay = await pageWhere(app, isOverlay);
    const { shell, settings } = await yourData(app);
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog;
    }, folder);
    const pinned = () => app.evaluate(() => (globalThis as unknown as { chordTestHooks: { pinnedNames(s: string): { count: number } } }).chordTestHooks.pinnedNames('').count);
    await expect.poll(pinned, { timeout: 30_000 }).toBe(500);

    await bringToFront(app, shell);
    await setMotion(app, shell, overlay, true);
    environment ??= await readEnvironment(app, shell);
    const { s, typing } = await typingSession(app, shell, overlay);
    await openCommandBar(shell, overlay);
    await typeSlowly(overlay, 'warm up');
    await closeCommandBar(overlay);
    const alone = await typing('before joining with a large setup here');
    const start = await syncHook<SyncTimings>(app, 'syncTimings');
    let joinMs = NaN;
    const joining = await typing('while joining with a large setup here', async () => {
      const t0 = performance.now();
      const state = await settings.evaluate(async (passphrase) => {
        const sync = (
          window as unknown as {
            chord: { sync: { chooseFolder(): Promise<{ ok: boolean; folderId?: string }>; join(id: string, p: string): Promise<{ ok: boolean; view?: { state: string } }>; choose(mode: string): Promise<{ ok: boolean; view?: { state: string } }> } };
          }
        ).chord.sync;
        const folder = await sync.chooseFolder();
        const joined = await sync.join(folder.folderId!, passphrase);
        return joined.view?.state === 'choosing' ? ((await sync.choose('both')).view?.state ?? 'failed') : (joined.view?.state ?? 'failed');
      }, SYNC_PASSPHRASE);
      expect(state).toBe('on');
      joinMs = performance.now() - t0;
    });
    const joined = await syncHook<SyncTimings>(app, 'syncTimings');
    const checking = await typing('while local is checked against the rows', async () => {
      await syncHook(app, 'syncDrift');
    });
    const after = await syncHook<SyncTimings>(app, 'syncTimings');
    // A part's steps: those since the part before (chord-data keeps the last 500; past that, all it keeps).
    const since = (from: SyncTimings, to: SyncTimings) => (to.steps.length < 500 ? to.steps.slice(from.steps.length) : to.steps);
    const joinSteps = since(start, joined);
    const driftSteps = since(joined, after).filter((step) => step.what === 'drift');
    expect(driftSteps.length).toBeGreaterThan(1);
    const worstOf = (what: string) => round(max(joinSteps.filter((step) => step.what === what).map((step) => step.ms)));
    for (const [label, main, steps, extra] of [
      ['while joining', joining, joinSteps, { joinMs: round(joinMs), readPageMs: { worst: worstOf('local') }, addSliceMs: { worst: worstOf('add') }, joinEndMs: worstOf('joined') }],
      ['while local is checked against the rows', checking, driftSteps, { pages: driftSteps.length }],
    ] as const) {
      record({
        group: 'sync',
        name: `Sync: a large setup here, ${label}`,
        scenario: `${s.scenario}, 500 pinned tabs with icons, 40 large Effects`,
        motion: null,
        locked: main.locked,
        checks: [
          check('main task', main.task, BUDGET.frameMs, { locked: main.locked }),
          // chord-data's thread answers the command bar's searches between sync's steps: none past a keystroke's budget.
          check('sync step', max(steps.map((step) => step.ms)), BUDGET.historyKeystrokeMs, { locked: null }),
        ],
        detail: { mainTaskMs: { alone: round(alone.task), during: round(main.task), inside: main.inside }, slowestStepsMs: slowest([...steps]), ...extra },
      });
    }
  } finally {
    await app.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

/**
 * Keystrokes while the first computer sets up with 5,000 pinned tabs, each
 * with an icon of its own, then while their chord is deleted, and while its
 * Undo brings them back (S15 §13, the ninth review): setting up adds this
 * computer's things a slice at a time, as a join does, and the deletion and
 * its Undo go as a durable intent a part at a time (about 100 tabs), searches
 * answered between. The keystroke budgets hold, and none of chord-data's
 * steps, setting up or writing, passes a keystroke's.
 */
test('sync: keystrokes while setting up with 5,000 pinned tabs, then deleting their chord, and its Undo', async () => {
  test.setTimeout(600_000);
  cpuBusy = await measureCpuBusy();
  const folder = mkdtempSync(join(tmpdir(), 'chord-perf-sync-setup-'));
  const app = await launch({ ...SEEDED, CHORD_PERF_PINNED: '5000' });
  try {
    const overlay = await pageWhere(app, isOverlay);
    const { shell, settings } = await yourData(app);
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog;
    }, folder);
    const pinned = () => app.evaluate(() => (globalThis as unknown as { chordTestHooks: { pinnedNames(s: string): { count: number } } }).chordTestHooks.pinnedNames('').count);
    await expect.poll(pinned, { timeout: 60_000 }).toBe(5000);
    const chord = (what: 'spare' | 'delete' | 'restore') => app.evaluate((_electron, w) => (globalThis as unknown as { chordTestHooks: { chordForTests(w: string): Promise<void> } }).chordTestHooks.chordForTests(w), what);
    await chord('spare');

    await bringToFront(app, shell);
    await setMotion(app, shell, overlay, true);
    environment ??= await readEnvironment(app, shell);
    const { s, typing } = await typingSession(app, shell, overlay);
    await openCommandBar(shell, overlay);
    await typeSlowly(overlay, 'warm up');
    await closeCommandBar(overlay);
    const alone = await typing('before setting up with 5,000 pinned tabs');
    const timings = () => syncHook<SyncTimings>(app, 'syncTimings');
    // A part's steps and writes: those since the part before (chord-data keeps the last 500 of each; past that, all it keeps).
    const since = <T>(from: T[], to: T[]) => (to.length < 500 ? to.slice(from.length) : to);
    const start = await timings();
    let setupMs = NaN;
    const settingUp = await typing('while setting up with 5,000 pinned tabs', async () => {
      const t0 = performance.now();
      const state = await settings.evaluate(async (passphrase) => {
        const sync = (window as unknown as { chord: { sync: { chooseFolder(): Promise<{ ok: boolean; folderId?: string }>; setup(id: string, p: string): Promise<{ ok: boolean; view?: { state: string } }> } } }).chord.sync;
        const chosen = await sync.chooseFolder();
        return (await sync.setup(chosen.folderId!, passphrase)).view?.state ?? 'failed';
      }, SYNC_PASSPHRASE);
      expect(state).toBe('on');
      setupMs = performance.now() - t0;
    });
    const setUp = await timings();
    let deleteMs = NaN;
    const deleting = await typing('while their chord is deleted', async () => {
      const t0 = performance.now();
      await chord('delete');
      deleteMs = performance.now() - t0;
    });
    const deleted = await timings();
    expect(await pinned()).toBe(0);
    let undoMs = NaN;
    const undoing = await typing('while its Undo brings them back', async () => {
      const t0 = performance.now();
      await chord('restore');
      undoMs = performance.now() - t0;
    });
    const undone = await timings();
    expect(await pinned()).toBe(5000);
    for (const [label, main, from, to, ms] of [
      ['setting up', settingUp, start, setUp, setupMs],
      ['deleting their chord', deleting, setUp, deleted, deleteMs],
      ['its Undo', undoing, deleted, undone, undoMs],
    ] as const) {
      const steps = since(from.steps, to.steps);
      const writes = since(from.write, to.write);
      record({
        group: 'sync',
        name: `Sync: 5,000 pinned tabs, ${label}`,
        scenario: `${s.scenario}, 5,000 pinned tabs with icons`,
        motion: null,
        locked: main.locked,
        checks: [
          check('main task', main.task, BUDGET.frameMs, { locked: main.locked }),
          // chord-data's thread answers the command bar's searches between sync's steps and a write's parts: none past a keystroke's budget.
          check('sync step', max([...steps.map((step) => step.ms), ...writes]), BUDGET.historyKeystrokeMs, { locked: null }),
        ],
        detail: { mainTaskMs: { alone: round(alone.task), during: round(main.task), inside: main.inside }, allMs: round(ms), slowestStepsMs: slowest([...steps]), writes: writes.length, slowestWriteMs: round(max(writes)) },
      });
    }
  } finally {
    await app.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
