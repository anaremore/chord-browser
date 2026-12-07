/**
 * Errors main logged instead of showing Electron's error box
 * (src/main/index.ts). Any one fails the test that caused it, with its stack,
 * so a bug in main can't hide behind a test that otherwise passed.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { firstPagesCanLoad } from './first-pages';

const MAIN_ERROR = /\[chord\] (Uncaught exception|Unhandled rejection) in main/;
const mainErrors: string[] = [];
/** Launch timelines main printed because its first page was slow (src/main/launch-timeline.ts): shown beside a failure. */
const slowLaunches: string[] = [];
const SLOW_LAUNCH = /\[chord\] slow launch:[\s\S]*?\[chord\] end of slow launch/;
/**
 * Each extension page's loading, as main wrote it on CI (src/main/extensions/page-log.ts, #968): shown beside a failure,
 * so a page that never came says where it stopped. The last ones only: a test that loads many keeps its end.
 */
const extensionPages: string[] = [];
const EXTENSION_PAGE = /^\[chord\] extension page:.*$/gm;
const EXTENSION_PAGES_KEPT = 300;
/** Apps a test ended on purpose with kill(): their exit isn't a crash. */
const killed = new WeakSet<ElectronApplication>();

/**
 * Watch a launched app's stderr for errors main caught; and, unless `waitForFirstPages` is false (a test that quits
 * right after launch), resolve once its chords can load their first pages (first-pages.ts, #321): every spec's launch
 * goes through here, so no test's first assertion races Chord's wait for ad-blocking rules.
 */
export async function watchForMainErrors(app: ElectronApplication, { waitForFirstPages = true } = {}): Promise<ElectronApplication> {
  let log = '';
  let slow = '';
  let partial = '';
  app.process().stderr?.on('data', (chunk: Buffer) => {
    // Whole lines only: a chunk can end inside one.
    const text = partial + chunk.toString();
    const end = text.lastIndexOf('\n') + 1;
    partial = text.slice(end).slice(-2000);
    for (const [line] of text.slice(0, end).matchAll(EXTENSION_PAGE)) extensionPages.push(line);
    if (extensionPages.length > EXTENSION_PAGES_KEPT) extensionPages.splice(0, extensionPages.length - EXTENSION_PAGES_KEPT);
    slow = (slow + chunk.toString()).slice(-8000);
    const timeline = SLOW_LAUNCH.exec(slow);
    if (timeline) {
      slowLaunches.push(timeline[0]);
      slow = '';
    }
    log += chunk.toString();
    const at = log.search(MAIN_ERROR);
    if (at < 0) {
      log = log.slice(-200);
      return;
    }
    // Keep the message and its stack together, then start over.
    mainErrors.push(log.slice(at, at + 2000));
    log = '';
  });
  // A crash (rather than a quit) says so, instead of only "Target page, context or browser has been closed".
  app.process().once('exit', (code, signal) => {
    if ((code !== 0 || signal) && !killed.has(app)) mainErrors.push(`Chord's main process exited with code ${code}, signal ${signal}. Its last output:\n${log}`);
  });
  throttlePages(app);
  if (waitForFirstPages) await firstPagesCanLoad(app);
  return app;
}

/**
 * `pnpm test:e2e:linux --throttle <rate>` (CHORD_E2E_CPU_THROTTLE): every web page's renderer runs that many times
 * slower (CDP's Emulation.setCPUThrottlingRate, through a session of Playwright's own, so Chord's own debugger clients
 * are untouched). Chord's own views (chord://) keep their speed: the page is what's slow, as on a busy machine's
 * heavy site. Here, beside the error watch, because every spec's launch goes through watchForMainErrors.
 */
function throttlePages(app: ElectronApplication): void {
  const rate = Number(process.env['CHORD_E2E_CPU_THROTTLE'] ?? '');
  if (!(rate > 1)) return;
  const throttle = async (page: Page) => {
    if (page.url().startsWith('chord://')) return;
    try {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate });
    } catch {
      // A page closed before it could be slowed: nothing to slow.
    }
  };
  for (const page of app.windows()) void throttle(page);
  app.on('window', (page) => void throttle(page));
}

/** Call once per spec file: each test fails if its run logged an error in main. */
export function failOnMainErrors(): void {
  test.afterEach(() => {
    const slow = slowLaunches.splice(0);
    const pages = extensionPages.splice(0);
    const info = test.info();
    if (slow.length > 0 && info.status !== info.expectedStatus) console.log(slow.join('\n'));
    if (pages.length > 0 && info.status !== info.expectedStatus) console.log(`Extension pages in this test (#968):\n${pages.join('\n')}`);
    const errors = mainErrors.splice(0);
    expect(errors, errors.join('\n---\n')).toEqual([]);
  });
}

/**
 * End Chord the way a crash, a power cut or a force-quit does: SIGKILL, so
 * nothing is flushed on the way out. Resolves once the process has exited.
 */
export async function kill(app: ElectronApplication): Promise<void> {
  killed.add(app);
  // Chromium's other processes (GPU, renderers, utilities) notice on their own and exit a moment later; on
  // Windows they hold the profile until then, and a Chord launched on it at once can't start.
  const processes = await app
    .evaluate(({ app: electronApp }) =>
      electronApp.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, what: [m.type, m.serviceName, m.name].filter(Boolean).join(' ') })),
    )
    .catch(() => [] as { pid: number; type: string; what: string }[]);
  // Chord's own browser process, by its id: on Windows the process Playwright holds isn't it (killing that one
  // left every Chord process running), so a crash is the browser process ending.
  const browser = processes.find((p) => p.type === 'Browser');
  if (browser) process.kill(browser.pid, 'SIGKILL');
  const child = app.process();
  const exited = new Promise((done) => (child.exitCode !== null || child.signalCode !== null ? done(null) : child.once('exit', done)));
  child.kill('SIGKILL');
  await exited;
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      // Windows won't let us open a sandboxed Chromium process (EPERM): it's still there.
      return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
  };
  for (const deadline = Date.now() + 15_000; processes.some((p) => alive(p.pid)) && Date.now() < deadline; ) await new Promise((done) => setTimeout(done, 100));
  // Chord's own processes must not outlive its main one: they'd hold the profile, and Chord couldn't start again.
  const left = processes.filter((p) => alive(p.pid));
  expect(left, `still running 15 s after main was killed: ${left.map((p) => `${p.what} (pid ${p.pid})`).join(', ')}`).toEqual([]);
}
