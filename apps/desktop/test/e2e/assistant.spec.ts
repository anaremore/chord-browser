/**
 * The assistant, end to end, with a fake Claude Code (fake-claude.mjs) speaking the
 * real stream-json protocol: no network, no real CLI, no sign-in. The fake
 * keeps its "session files" in a temp CLAUDE_CONFIG_DIR, so resume, fallback
 * and deletion of the provider's copy can be checked on disk.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { ASSISTANT_WORLD, EXTRACT_SCRIPT } from '../../src/main/assistant/extract';
import { formScripts } from '../../src/main/assistant/forms';
import { buildPdf, SAMPLE_PDF_PAGES } from '../fixtures/pdf';
import { isOverlay, isPopover, isSettings, isShell, newPage, pageWhere, setReducedMotion } from './a11y-kit';
import { failOnMainErrors, watchForMainErrors } from './main-errors';

failOnMainErrors();

/** Requests for the test PDF, and whether each carried the sign-in cookie. */
const pdfRequests: { signedIn: boolean }[] = [];

/**
 * A sign-up form for the assistant to fill (D16), below the fold: fields it may fill, a
 * password, a card number, a one-time code, a hidden field, one moved off
 * screen, and another site's frame with a form of its own. Its name field is
 * controlled the way React does it (a setter on the element tracks what the
 * framework wrote; only an input event whose value it hasn't seen is a
 * change), its regions follow the country chosen, and the page notes clicks,
 * changes and any submit.
 */
const signupPage = (port: number) => `<title>Sign up</title>
<h1>Join the band</h1>
<div style="height: 1600px"></div>
<form id="signup" action="/submitted" method="post">
  <p><label>Full name <input id="name" name="name" autocomplete="name" required></label></p>
  <p><label>Email <input id="email" type="email" name="email" autocomplete="email"></label></p>
  <p><label>Password <input id="pw" type="password" name="password" autocomplete="new-password"></label></p>
  <p><label>Card number <input id="card" name="cardnumber" autocomplete="cc-number"></label></p>
  <p><label>Verification code <input id="otp" name="otp" autocomplete="one-time-code"></label></p>
  <input type="hidden" name="csrf" value="csrf-secret-token">
  <input id="sneaky" name="nickname" aria-label="Nickname" style="position: absolute; left: -9999px">
  <p><label>Country <select id="country" name="country"><option value="">Choose one</option><option value="ca">Canada</option><option value="uk">United Kingdom</option></select></label></p>
  <p><label>Region <select id="region" name="region"><option>Any</option></select></label></p>
  <fieldset><legend>Plan</legend><label><input type="radio" name="plan" value="free" checked> Free</label> <label><input type="radio" name="plan" value="pro"> Pro</label></fieldset>
  <p><label><input id="news" type="checkbox" name="news"> Send me news</label></p>
  <p><label>Bio <textarea id="bio" name="bio"></textarea></label></p>
  <button id="submit" type="submit">Sign up</button>
</form>
<iframe src="http://localhost:${port}/frame-form" title="Partner"></iframe>
<script>
  const nameField = document.getElementById('name');
  const native = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  let tracked = nameField.value;
  Object.defineProperty(nameField, 'value', { configurable: true, get() { return native.get.call(this); }, set(v) { tracked = String(v); native.set.call(this, v); } });
  window.react = { name: '', changes: [] };
  nameField.addEventListener('input', () => { if (nameField.value !== tracked) { tracked = nameField.value; window.react.name = nameField.value; window.react.changes.push(nameField.value); } });
  window.seen = { clicks: [], changes: [], submits: 0, animations: 0 };
  document.addEventListener('click', (e) => window.seen.clicks.push(e.target.id || e.target.name), true);
  document.addEventListener('change', (e) => window.seen.changes.push(e.target.name), true);
  document.getElementById('signup').addEventListener('submit', (e) => { e.preventDefault(); window.seen.submits++; });
  const regions = { '': ['Any'], ca: ['Ontario', 'Quebec'], uk: ['England', 'Scotland', 'Wales'] };
  document.getElementById('country').addEventListener('change', (e) => {
    document.getElementById('region').replaceChildren(...regions[e.target.value].map((r) => new Option(r)));
  });
  // The most fields outlined at once: Chord's highlight is Web Animations, which leave nothing else in the page.
  setInterval(() => { window.seen.animations = Math.max(window.seen.animations, document.getAnimations().length); }, 20);
</script>`;

const appDir = resolve(import.meta.dirname, '../..');
const fake = resolve(import.meta.dirname, 'fake-claude.mjs');
/** The adapter tests' stand-in for Codex, which passes Setup's checks too. */
const fakeCodex = resolve(import.meta.dirname, '../unit/fixtures/fake-codex.mjs');
const capturesDir = resolve(appDir, 'test-results', 'captures');

/**
 * A page with problems for page_diagnostics: a console error and warning, an uncaught exception, a 404 image
 * and a fetch to a port nothing listens on, each address with a query that must never reach the model, and a
 * cookie. `window.done` once all of it has happened.
 */
const brokenPage = (closedPort: number) => `<title>Broken</title><h1>A broken page</h1>
<img src="/missing.png?sig=QUERY-SECRET-1">
<script>
  document.cookie = 'chord_diag=COOKIE-SECRET; path=/';
  console.log('just-info-message');
  console.error('Render failed for', { id: 7 });
  console.warn('Old API used');
  fetch('http://127.0.0.1:${closedPort}/api?key=QUERY-SECRET-2').catch(() => undefined).finally(() => {
    setTimeout(() => { throw new Error('kaboom near https://x.example/p?token=QUERY-SECRET-3'); });
    setTimeout(() => { window.done = true; }, 50);
  });
</script>`;

let site: { server: Server; origin: string };
/** A port nothing listens on: a request there is refused. */
let closedPort = 0;
test.beforeAll(async () => {
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done));
  closedPort = (probe.address() as AddressInfo).port;
  await new Promise<void>((done) => probe.close(() => done()));
  const pages: Record<string, string> = {
    '/article': '<title>Article</title><h1>Chords</h1><p>Chords are three notes played together, and they sound full.</p>',
    '/second': '<title>Second page</title><p>Another page.</p>',
    // Form values must never leave the page, whatever the field.
    '/form':
      '<title>Form</title><h1>Account settings</h1><p>Visible words here.</p>' +
      '<input value="hunter2-secret"><input type="password" value="pw-very-secret"><textarea>my-draft-note</textarea>' +
      '<select><option>card-4242-selected</option></select><input autocomplete="one-time-code" value="otp-123456">',
    // Layouts that hid real text from the assistant: a page wrapped in display: contents (Substack's), a section
    // that skips rendering off screen, and a long page's top once you've scrolled down. Then what stays hidden.
    '/layouts':
      '<title>Layouts</title><p>Top of a long page.</p>' +
      '<div style="display: contents"><article><h1>Wrapped</h1><p>Inside a display-contents wrapper.</p></article></div>' +
      '<div style="height: 9000px"></div>' +
      '<section style="content-visibility: auto; contain-intrinsic-size: auto 400px"><p>A section that renders only on screen.</p></section>' +
      '<div style="height: 9000px"></div><p>Bottom of the page.</p>' +
      '<p hidden>hidden-attribute</p><p style="display: none">display-none</p><p style="visibility: hidden">visibility-hidden</p>' +
      '<p style="opacity: 0">opacity-zero</p><div style="position: absolute; left: -9999px">moved-off-screen</div>' +
      '<div style="display: contents" hidden><p>hidden-contents-wrapper</p></div>',
    // A page of 5,000 fields: reading its form has to stay bounded.
    '/many': `<title>Many</title><form>${Array.from({ length: 5000 }, (_, i) => `<label>Field ${i} <input name="field${i}"></label>`).join('')}</form>`,
  };
  const server = createServer((req, res) => {
    // A PDF behind a sign-in: /login sets the cookie and goes on to it; without the cookie it's 403.
    if (req.url === '/login') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'chord_pdf=yes; Path=/; HttpOnly' });
      res.end('<title>Signing in</title><meta http-equiv="refresh" content="0;url=/guide.pdf">');
      return;
    }
    if (req.url?.startsWith('/guide.pdf')) {
      const signedIn = /(^|;\s*)chord_pdf=yes/.test(req.headers.cookie ?? '');
      pdfRequests.push({ signedIn });
      // no-store: the assistant's own copy has to come through the network, with the tab's cookies.
      res.writeHead(signedIn ? 200 : 403, { 'content-type': signedIn ? 'application/pdf' : 'text/plain', 'cache-control': 'no-store' });
      res.end(signedIn ? Buffer.from(buildPdf(SAMPLE_PDF_PAGES, { title: 'Field guide' })) : 'sign in first');
      return;
    }
    // The 404 that page_diagnostics reports: its header, cookie and body must never reach the model.
    if (req.url?.startsWith('/missing.png')) {
      res.writeHead(404, { 'content-type': 'text/plain', 'x-diag-secret': 'HEADER-SECRET', 'set-cookie': 'srv=SERVER-COOKIE-SECRET; Path=/' });
      res.end('BODY-SECRET');
      return;
    }
    if (req.url === '/broken' || req.url === '/noisy') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(req.url === '/broken' ? brokenPage(closedPort) : '<title>Noisy</title><script>console.error("noisy-tab-error")</script>');
      return;
    }
    const port = (server.address() as AddressInfo).port;
    const body = req.url === '/signup' ? signupPage(port) : req.url === '/frame-form' ? '<title>Partner</title><label>Frame field <input name="frame_field"></label>' : pages[req.url ?? '/'];
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body ?? 'not found');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  site = { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
});
test.afterAll(() => site.server.close());

interface Setup {
  profile: string;
  config: string;
}
const fresh = (): Setup => ({ profile: mkdtempSync(join(tmpdir(), 'chord-e2e-')), config: mkdtempSync(join(tmpdir(), 'chord-claude-')) });

async function launch(setup: Setup, home: string, env: Record<string, string> = {}): Promise<ElectronApplication> {
  const childEnv: Record<string, string> = {
    ...(process.env as Record<string, string>),
    CHORD_USER_DATA: setup.profile,
    CHORD_HOME_URL: `${site.origin}${home}`,
    CHORD_ASSISTANT_CLAUDE: fake,
    // No Codex in these tests (a path that doesn't exist).
    CHORD_ASSISTANT_CODEX: join(setup.config, 'no-codex'),
    CLAUDE_CONFIG_DIR: setup.config,
    // Nor an Ollama: one running on this computer isn't asked.
    OLLAMA_HOST: `127.0.0.1:${closedPort}`,
    ...env,
  };
  delete childEnv['ELECTRON_RUN_AS_NODE'];
  return watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir, '--no-first-run'], env: childEnv, cwd: appDir }));
}

async function shellOf(app: ElectronApplication): Promise<Page> {
  await expect.poll(() => app.windows().some((p) => p.url().startsWith('chord://shell') || p.url().includes('/shell/index.html')), { timeout: 20_000 }).toBe(true);
  return app.windows().find((p) => p.url().startsWith('chord://shell') || p.url().includes('/shell/index.html'))!;
}

const runAction = (shell: Page, action: string) => shell.evaluate((a) => (window as unknown as { chord: { action: { run(a: string): Promise<void> } } }).chord.action.run(a), action);

async function openAssistant(shell: Page): Promise<Locator> {
  await runAction(shell, 'assistant.toggle');
  const panel = shell.getByRole('complementary', { name: 'Assistant' });
  await expect(panel).toBeVisible();
  return panel;
}

async function setUp(panel: Locator): Promise<void> {
  await panel.getByRole('button', { name: 'Use this' }).first().click();
  await panel.getByRole('button', { name: 'Got it' }).click();
}

async function send(panel: Locator, text: string): Promise<void> {
  const input = panel.getByRole('textbox', { name: 'Message' });
  await input.fill(text);
  await input.press('Enter');
}

const fakeLog = (setup: Setup) =>
  readFileSync(join(setup.config, 'fake-log.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as { resume: string | null; session: string; summary: boolean; restricted: boolean; tools: string });

const sessionFiles = (setup: Setup) => {
  const projects = join(setup.config, 'projects');
  if (!existsSync(projects)) return [];
  return readdirSync(projects).flatMap((dir) => readdirSync(join(projects, dir)).filter((f) => f.endsWith('.jsonl')).map((f) => join(projects, dir, f)));
};

test('what the assistant can read: "Ask every time" attaches nothing for you; "Nothing", set in Settings, gives Claude no tools and no page, and no chat can change it', async () => {
  const setup = fresh();
  const app = await launch(setup, '/article');
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await setUp(panel);
    // One button says what the chat reads; its menu has the ladder, each choice with what it means.
    const reads = panel.getByRole('button', { name: /^(Reads |Asks before reading)/ });
    await expect(reads).toHaveText('Reads this tab');
    await reads.click();
    const ladder = panel.getByRole('menu', { name: 'What it can read' });
    await expect(ladder.getByRole('menuitemradio')).toHaveText([/^Ask every time/, /^The tab you’re on/, /^Tabs in this chord/, /^All your tabs/]);
    await expect(ladder.getByRole('menuitemradio', { name: 'The tab you’re on' })).toHaveAttribute('aria-checked', 'true');
    await expect(ladder.getByRole('menuitemradio', { name: 'Tabs in this chord' })).toHaveAccessibleDescription('It reads this chord’s tabs, history and Archive without asking.');
    await panel.screenshot({ path: join(capturesDir, 'assistant-reads-menu.png') });
    const chip = panel.getByText(/^Reading 127\.0\.0\.1/);
    await expect(chip).toBeVisible();
    // Ask every time: nothing goes with a message unless you attach it.
    await ladder.getByRole('menuitemradio', { name: 'Ask every time' }).click();
    await expect(ladder).toHaveCount(0);
    await expect(reads).toHaveText('Asks before reading');
    await expect(chip).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Attach a tab' })).toBeVisible();

    // Nothing, in Settings → Assistant.
    await runAction(shell, 'app.settings');
    const settings = await pageWhere(app, isSettings);
    await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Assistant' }).click();
    const choice = settings.getByRole('radiogroup', { name: 'What it can read' });
    await expect(choice.getByRole('radio')).toHaveCount(5);
    await choice.getByRole('radio', { name: /^Nothing/ }).click();
    await expect(choice.getByRole('radio', { name: /^Nothing/ })).toHaveAttribute('aria-checked', 'true');
    mkdirSync(capturesDir, { recursive: true });
    await settings.screenshot({ path: join(capturesDir, 'settings-assistant-reading.png') });

    // The panel says so, with no choice per chat, nothing attached and no way to attach.
    await expect(reads).toHaveCount(0);
    await expect(panel.getByText('Reads nothing', { exact: true })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Change in Settings' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Attach a tab' })).toHaveCount(0);
    await expect(chip).toHaveCount(0);
    await panel.screenshot({ path: join(capturesDir, 'assistant-reads-nothing.png') });

    // Claude gets no tools and no page; a read it tries anyway is refused, and it's told why.
    await send(panel, 'What can you see?');
    await expect(panel.getByText('I have no tools.')).toBeVisible();
    const seen = JSON.parse(readFileSync(join(setup.config, 'seen.json'), 'utf8')) as { tools: string[]; text: string; images: number; tried: string; instructions: string };
    expect(seen.tools).toEqual([]);
    expect(seen.text).not.toContain('Attached:');
    expect(seen.images).toBe(0);
    expect(seen.tried).toContain('read nothing');
    expect(seen.tried).not.toContain('Chords are three notes');
    expect(seen.instructions).toContain('set you to read nothing');
    expect(seen.instructions).not.toContain('read_tab');

    // Effects' "Restyle this site" reads the page's outline: it isn't offered either.
    await runAction(shell, 'effects.open');
    const popover = await pageWhere(app, isPopover);
    const card = popover.getByRole('dialog', { name: /^Effects on / });
    await expect(card).toBeVisible();
    await expect(card.getByRole('textbox', { name: 'Restyle this site' })).toHaveCount(0);

    // "Change in Settings" opens the assistant's section, and choosing a scope there reads again.
    await popover.keyboard.press('Escape');
    await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'General' }).click();
    await expect(choice).toHaveCount(0);
    await panel.getByRole('button', { name: 'Change in Settings' }).click();
    await expect(choice).toBeVisible();
    await choice.getByRole('radio', { name: /^The tab you’re on/ }).click();
    // The chat's own choice is back (it was Ask every time; Settings' choice is for new chats).
    await expect(reads).toHaveText('Asks before reading');
  } finally {
    await app.close();
  }
});

/** Ends a process, if there's one: gone already is fine, any other failure isn't. */
function killIfThere(pid: number): void {
  try {
    process.kill(pid, 'SIGKILL');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
}

test('quitting with a reply in flight: it’s kept as interrupted; and with chord-data frozen, Chord still quits (#684)', async () => {
  const setup = fresh();
  let app = await launch(setup, '/article');
  /** Quit as a person does, and how long until main's process has ended. */
  const quit = async () => {
    const child = app.process();
    const ended = new Promise<number>((done) => child.once('exit', () => done(Date.now())));
    const began = Date.now();
    await app.evaluate(({ app: electronApp }) => void setTimeout(() => electronApp.quit(), 0));
    return (await ended) - began;
  };
  try {
    const first = await openAssistant(await shellOf(app));
    await setUp(first);
    await send(first, 'write something long');
    await expect(first.getByText(/word5 /)).toBeVisible();
    // Nothing stuck: the limit isn't waited for.
    const took = await quit();
    console.log(`quit with a reply in flight: ${took} ms`);
    app = await launch(setup, '/article');
    const panel = await openAssistant(await shellOf(app));
    await expect(panel.getByText(/word5 /)).toBeVisible();
    await expect(panel.getByText('Interrupted.')).toBeVisible();

    // Windows can't freeze a process with a signal.
    if (process.platform === 'win32') return;
    await send(panel, 'write something long');
    await expect(panel.getByText(/word5 /)).toHaveCount(2);
    const data = await app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().find((m) => m.name === 'Chord Data')!.pid);
    process.kill(data, 'SIGSTOP');
    try {
      const stuck = await quit();
      console.log(`quit with chord-data frozen: ${stuck} ms`);
    } finally {
      // Frozen, it can't hear that Chord went. On macOS it's gone by now all the same.
      killIfThere(data);
    }
  } finally {
    await app.close().catch(() => undefined);
  }
});

test('Assistant: set up, ask about the page with a citation, gate reads, stop, and resume after a relaunch', async () => {
  const setup = fresh();
  let app = await launch(setup, '/article');
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await expect(panel.getByText('Chat about your pages.')).toBeVisible();
    await setUp(panel);

    // The current tab is attached; reading it needs no card; the reply cites it.
    await expect(panel.getByText(/Reading 127\.0\.0\.1/)).toBeVisible();
    await send(panel, 'Summarize this page');
    await expect(panel.getByText('Here is the gist.')).toBeVisible();
    try {
      await expect(panel.getByRole('button', { name: /^Source 1: “/ })).toBeVisible();
      await expect(panel.getByRole('button', { name: /Read “Article”/ })).toBeVisible();
    } catch (error) {
      // What read_tab gave the stand-in (#165: on Windows it once came back with no text, unexplained).
      const kept = join(setup.config, 'summarize-read.jsonl');
      console.log(`read_tab returned: ${existsSync(kept) ? readFileSync(kept, 'utf8') : '(nothing kept)'}`);
      throw error;
    }
    await expect(shell.getByRole('img', { name: 'Read by the assistant' })).toBeVisible();
    // Browse mode: no built-in tools, the user's settings ignored.
    expect(fakeLog(setup)[0]).toMatchObject({ restricted: true, tools: '', resume: null });

    // A tab named by its handle shows as its title (not "t2.micro"); clicking it goes back to that tab.
    await send(panel, 'which tab is this');
    const named = panel.getByText(/the one you attached/);
    await expect(named.getByRole('button', { name: 'Tab: Article' })).toBeVisible();
    await expect(named).toContainText('a t2.micro');
    await expect(named).not.toContainText('tab t1');
    const activeTitle = () =>
      shell.evaluate(async () => {
        const { windowId, state } = await (window as unknown as { chord: { state: { snapshot(): Promise<{ windowId: string; state: { windows: Record<string, { activeChordId: string; activeTab: Record<string, string | null> }>; nodes: Record<string, Record<string, { id: string; title?: string }>> } }> } } }).chord.state.snapshot();
        const w = state.windows[windowId]!;
        return Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.id === (w.activeTab[w.activeChordId] ?? ''))?.title;
      });
    await shell.evaluate(async (url) => {
      const chord = (window as unknown as { chord: { state: { snapshot(): Promise<{ windowId: string }>; dispatch(c: unknown): Promise<void> } } }).chord;
      await chord.state.dispatch({ t: 'tab.open', windowId: (await chord.state.snapshot()).windowId, url });
    }, `${site.origin}/second`);
    await expect.poll(activeTitle).toBe('Second page');
    await named.getByRole('button', { name: 'Tab: Article' }).click();
    await expect.poll(activeTitle).toBe('Article');

    // The tab you're on (the default): listing tabs asks; "Allow for this chat" stops it asking again.
    await send(panel, 'list my tabs');
    await panel.getByRole('group', { name: 'Asking permission' }).getByRole('button', { name: 'Allow for this chat' }).click();
    await expect(panel.getByText(/I can see \d+ tabs\./)).toBeVisible();
    await send(panel, 'list them again');
    await expect(panel.getByText(/I can see \d+ tabs\./)).toHaveCount(2);
    await expect(panel.getByText('See the list of your tabs')).toHaveCount(1);

    // Stop ends a long reply where it is.
    await send(panel, 'write something long');
    await expect(panel.getByText(/word5 /)).toBeVisible();
    await panel.getByRole('button', { name: 'Stop' }).click();
    await expect(panel.getByText('Interrupted.')).toBeVisible();
  } finally {
    await app.close();
  }

  const first = fakeLog(setup)[0]!.session;
  app = await launch(setup, '/article');
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    // The chat was used just now, so it's still there.
    await expect(panel.getByText('Here is the gist.')).toBeVisible();
    await send(panel, 'hello again');
    await expect(panel.getByText('Hello from the fake.')).toBeVisible();
    expect(fakeLog(setup).at(-1)).toMatchObject({ resume: first });

    // @chats finds the chat by its words.
    // The command bar loads after launch (deferred, once the shell paints): waited for, never read once (#311).
    const overlay = await pageWhere(app, isOverlay);
    await shell.evaluate(() => (window as unknown as { chord: { overlay: { open(m: string): Promise<void> } } }).chord.overlay.open('new'));
    await expect(overlay.getByRole('dialog')).toBeVisible();
    // The space sets the filter itself; Enter on a half-typed one raced the results on a slow machine.
    await overlay.keyboard.type('@chats ');
    await expect(overlay.getByTestId('scope-chip')).toHaveText('Chats');
    await overlay.keyboard.type('gist');
    await expect(overlay.getByRole('option').first()).toContainText('Summarize this page');
  } finally {
    await app.close();
  }
});

test('Assistant: a lost session continues from a summary; after the idle window a fresh chat offers Continue; delete removes the provider copy too', async () => {
  const setup = fresh();
  let app = await launch(setup, '/article');
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await setUp(panel);
    await send(panel, 'Summarize this page');
    await expect(panel.getByText('Here is the gist.')).toBeVisible();
  } finally {
    await app.close();
  }

  // The provider's copy goes away (an upgrade, a cleanup): the assistant starts again from a summary.
  for (const file of sessionFiles(setup)) rmSync(file);
  app = await launch(setup, '/article');
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await send(panel, 'hello');
    await expect(panel.getByText('Continued with a summary')).toBeVisible();
    await expect(panel.getByText('Hello from the fake.')).toBeVisible();
    // The chat so far comes with the message, as untrusted data, never in the instructions: the assistant's replies can carry what pages said.
    expect(fakeLog(setup).at(-1)).toMatchObject({ resume: null, summary: false });
    const earlier = readFileSync(join(setup.config, 'fake-earlier.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { trust: string; turns: { role: string; text: string }[] });
    expect(earlier.at(-1)!.trust).toBe('untrusted');
    expect(earlier.at(-1)!.turns.map((t) => [t.role, t.text.trim()])).toEqual([
      ['user', 'Summarize this page'],
      ['assistant', 'Here is the gist.'],
    ]);
  } finally {
    await app.close();
  }

  // Past the idle window, the panel starts fresh and offers to continue.
  app = await launch(setup, '/article', { CHORD_ASSISTANT_IDLE_MS: '1' });
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await expect(panel.getByText('Ask about this page, your tabs, or anything you’re working on.')).toBeVisible();
    await panel.getByRole('button', { name: 'Continue “Summarize this page”' }).click();
    await expect(panel.getByText('Here is the gist.')).toBeVisible();

    // Deleting the chat deletes the provider's copy too.
    expect(sessionFiles(setup).length).toBeGreaterThan(0);
    await panel.getByRole('button', { name: 'Chats' }).click();
    await panel.getByRole('menuitem', { name: 'Delete this chat' }).click();
    await expect(panel.getByText('Here is the gist.')).toHaveCount(0);
    await expect.poll(() => sessionFiles(setup).length).toBe(0);
  } finally {
    await app.close();
  }
});

test('The assistant reads text in display: contents wrappers, off-screen sections and a scrolled page’s top, and still not hidden text', async () => {
  const app = await launch(fresh(), '/layouts');
  try {
    await shellOf(app);
    const url = `${site.origin}/layouts`;
    await expect.poll(() => app.windows().some((p) => p.url() === url), { timeout: 20_000 }).toBe(true);
    const page = app.windows().find((p) => p.url() === url)!;
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(15_000);
    const read = (await app.evaluate(
      ({ webContents }, { url, world, code }) => webContents.getAllWebContents().find((w) => w.getURL() === url)!.executeJavaScriptInIsolatedWorld(world, [{ code }]),
      { url, world: ASSISTANT_WORLD, code: EXTRACT_SCRIPT },
    )) as { text: string };
    for (const shown of ['Top of a long page.', '# Wrapped', 'Inside a display-contents wrapper.', 'A section that renders only on screen.', 'Bottom of the page.']) expect(read.text).toContain(shown);
    for (const hidden of ['hidden-attribute', 'display-none', 'visibility-hidden', 'opacity-zero', 'moved-off-screen', 'hidden-contents-wrapper']) expect(read.text).not.toContain(hidden);
  } finally {
    await app.close();
  }
});

test('Assistant: form values never leave the page, and a Never site is refused even under All my tabs', async () => {
  const setup = fresh();
  const app = await launch(setup, '/form');
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await setUp(panel);
    await send(panel, 'what does the secret page say');
    const reply = panel.getByText(/The page says:/);
    await expect(reply).toContainText('Account settings');
    for (const secret of ['hunter2-secret', 'pw-very-secret', 'my-draft-note', 'card-4242-selected', 'otp-123456']) await expect(reply).not.toContainText(secret);

    // Mark the site "Never", then let the assistant read all tabs: it still can't have it.
    await runAction(shell, 'app.settings');
    await expect.poll(() => app.windows().some((p) => p.url().includes('settings'))).toBe(true);
    const settings = app.windows().find((p) => p.url().includes('settings'))!;
    await settings.getByRole('button', { name: 'Assistant' }).click();
    const add = settings.getByRole('textbox', { name: 'Add a site it never reads' });
    await add.fill('127.0.0.1');
    await add.press('Enter');
    await panel.getByRole('button', { name: /^(Reads |Asks before reading)/ }).click();
    await panel.getByRole('menu', { name: 'What it can read' }).getByRole('menuitemradio', { name: 'All your tabs' }).click();
    await expect(panel.getByText(/Reading 127\.0\.0\.1/)).toHaveCount(0);
    await send(panel, 'list my tabs');
    await expect(panel.getByText('I can see 0 tabs.')).toBeVisible();

    // Off in this chord: no composer until it's turned back on, from the panel itself.
    await panel.getByRole('button', { name: 'Chats' }).click();
    await panel.getByRole('menuitem', { name: 'Turn off in this chord' }).click();
    await expect(panel.getByText(/The assistant is off in this chord/)).toBeVisible();
    await expect(panel.getByRole('textbox', { name: 'Message' })).toHaveCount(0);
    await panel.getByRole('button', { name: 'Turn on in this chord' }).click();
    await expect(panel.getByRole('textbox', { name: 'Message' })).toBeVisible();
  } finally {
    await app.close();
  }
});

/** The sign-up page's fields as they are now: what's typed, chosen and checked, and what the page saw happen. */
const signupState = (tab: Page) =>
  tab.evaluate(() => {
    const value = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
    const w = window as unknown as { react: { name: string; changes: string[] }; seen: { clicks: string[]; changes: string[]; submits: number; animations: number } };
    return {
      name: value('name'),
      email: value('email'),
      country: value('country'),
      region: value('region'),
      plan: (document.querySelector('input[name=plan]:checked') as HTMLInputElement | null)?.value ?? null,
      news: (document.getElementById('news') as HTMLInputElement).checked,
      bio: value('bio'),
      react: w.react,
      seen: w.seen,
      scrolled: window.scrollY,
      url: location.href,
    };
  });

/** Switch the window to the tab with this title. */
const activateTab = (shell: Page, title: string) =>
  shell.evaluate(async (title) => {
    const chord = (window as unknown as { chord: { state: { snapshot(): Promise<{ windowId: string; state: { nodes: Record<string, Record<string, { id: string; title?: string }>> } }>; dispatch(c: unknown): Promise<void> } } }).chord;
    const { windowId, state } = await chord.state.snapshot();
    const node = Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.title === title)!;
    await chord.state.dispatch({ t: 'tab.activate', windowId, nodeId: node.id });
  }, title);

test('The assistant fills a form you ask it to: you check and change its values in a card, Fill puts them in as typing would, nothing is submitted, and Undo puts back what was there', async () => {
  const setup = fresh();
  const app = await launch(setup, '/signup');
  try {
    const shell = await shellOf(app);
    const tab = await pageWhere(app, (url) => url === `${site.origin}/signup`);
    // What you'd typed already, as a framework writes it (its own setter, so it isn't a change React would hear of).
    await tab.evaluate(() => {
      (document.getElementById('name') as HTMLInputElement).value = 'typed-before';
      (document.getElementById('email') as HTMLInputElement).value = 'old@example.com';
      (document.getElementById('bio') as HTMLTextAreaElement).value = 'draft-bio-secret';
    });
    const panel = await openAssistant(shell);
    await setUp(panel);
    await send(panel, "Fill in this sign-up form for me: I'm Ada Lovelace, ada@example.com, in the UK, on the Pro plan, send me news, and my bio is Mathematician.");
    const host = new URL(site.origin).host;
    const card = panel.getByRole('group', { name: `Fill this form on ${host}` });
    await expect(card).toBeVisible();
    await expect(panel.getByText('Check the values in the card, then press Fill.')).toBeVisible();

    // What the assistant was given: each fillable field's structure, never what's in it, nothing sensitive, hidden or in another site's frame.
    const read = readFileSync(join(setup.config, 'form-read.json'), 'utf8');
    const form = JSON.parse(read) as { trust: string; fields: { id: string; name: string; label: string; kind: string; options?: string[] }[]; left_out: Record<string, number> };
    expect(form.trust).toBe('untrusted');
    expect(form.fields.map((f) => [f.name, f.label, f.kind])).toEqual([
      ['name', 'Full name', 'text'],
      ['email', 'Email', 'text'],
      ['country', 'Country', 'select'],
      ['region', 'Region', 'select'],
      ['plan', 'Plan', 'radio'],
      ['news', 'Send me news', 'checkbox'],
      ['bio', 'Bio', 'textarea'],
    ]);
    expect(form.fields.find((f) => f.name === 'country')?.options).toEqual(['Choose one', 'Canada', 'United Kingdom']);
    expect(form.left_out).toEqual({ password: 1, payment: 1, code: 1 });
    for (const never of ['typed-before', 'old@example.com', 'draft-bio-secret', 'csrf', 'nickname', 'Nickname', 'frame_field', 'Frame field', 'cardnumber', 'otp']) expect(read).not.toContain(never);
    expect(JSON.parse(readFileSync(join(setup.config, 'fill-tools.json'), 'utf8'))).toEqual(expect.arrayContaining(['read_form', 'propose_fill']));
    // An id Chord never gave is caught, and so is a second card for the same message.
    expect(readFileSync(join(setup.config, 'fill-stale.json'), 'utf8')).toContain('f999: not a field in your last read_form');
    expect(readFileSync(join(setup.config, 'fill-again.json'), 'utf8')).toContain('You already showed the user values for this message');

    // The card: each field with the assistant's value, and what Chord left out. Nothing is in the page yet.
    await expect(card.getByRole('textbox', { name: 'Full name' })).toHaveValue('Ada Lovelace');
    await expect(card.getByRole('textbox', { name: 'Email' })).toHaveValue('ada@example.com');
    await expect(card.getByRole('combobox', { name: 'Country' })).toHaveValue('United Kingdom');
    await expect(card.getByRole('combobox', { name: 'Region' })).toHaveValue('Any');
    await expect(card.getByRole('combobox', { name: 'Plan' })).toHaveValue('Pro');
    await expect(card.getByRole('combobox', { name: 'Send me news' })).toHaveValue('yes');
    await expect(card.getByRole('textbox', { name: 'Bio' })).toHaveValue('Mathematician.');
    await expect(card).toContainText('Left out: Password, Card number and Verification code. Chord never fills passwords, payment details and one-time codes, so fill those yourself.');
    expect(await signupState(tab)).toMatchObject({ name: 'typed-before', email: 'old@example.com', country: '', plan: 'free', news: false, bio: 'draft-bio-secret' });

    // Change one value and leave one out, then Fill.
    await card.getByRole('textbox', { name: 'Email' }).fill('ada@lovelace.dev');
    await card.getByRole('checkbox', { name: 'Fill “Bio”' }).uncheck();
    await expect(card.getByRole('textbox', { name: 'Bio' })).toBeDisabled();
    mkdirSync(capturesDir, { recursive: true });
    await card.screenshot({ path: join(capturesDir, `assistant-${process.platform}-${process.arch}-fill-card.png`) });
    await tab.evaluate(() => window.scrollTo(0, 0));
    await card.getByRole('button', { name: 'Fill 6 fields' }).click();

    // In the page as typing would put them: React's controlled field heard its input event; nothing was clicked but
    // the checkbox and radio Chord set, nothing submitted, nowhere navigated. The fields were outlined, the first scrolled to.
    // The regions changed with the country, so Region was left alone, and the card says so.
    await expect.poll(async () => (await signupState(tab)).name).toBe('Ada Lovelace');
    const filled = await signupState(tab);
    expect(filled).toMatchObject({ name: 'Ada Lovelace', email: 'ada@lovelace.dev', country: 'uk', region: 'England', plan: 'pro', news: true, bio: 'draft-bio-secret', url: `${site.origin}/signup` });
    expect(filled.react).toEqual({ name: 'Ada Lovelace', changes: ['Ada Lovelace'] });
    expect(filled.seen.clicks.sort()).toEqual(['news', 'plan']);
    expect(filled.seen.changes).toEqual(['name', 'email', 'country', 'plan', 'news']);
    expect(filled.seen.submits).toBe(0);
    await expect.poll(async () => (await signupState(tab)).seen.animations).toBeGreaterThanOrEqual(5);
    await expect.poll(async () => (await signupState(tab)).scrolled).toBeGreaterThan(0);
    await expect(panel.getByText('Filled 5 fields. Region changed as the other fields went in, so Chord left it alone. Ask again for it.')).toBeVisible();
    await expect(card).toHaveCount(0);

    // Undo puts back every field the fill changed, as typing would, and still nothing is submitted.
    const toast = shell.getByRole('region', { name: 'Notifications' }).getByRole('group', { name: `Filled 5 fields on ${host}` });
    await toast.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(async () => (await signupState(tab)).name).toBe('typed-before');
    const undone = await signupState(tab);
    expect(undone).toMatchObject({ name: 'typed-before', email: 'old@example.com', country: '', region: 'Any', plan: 'free', news: false, bio: 'draft-bio-secret' });
    expect(undone.react.name).toBe('typed-before');
    expect(undone.seen.submits).toBe(0);
    await expect(panel.getByText('Filled 5 fields, then undone.')).toBeVisible();
  } finally {
    await app.close();
  }
  // Chord keeps the card's line, never its values.
  const saved = Buffer.concat(['chord.db', 'chord.db-wal'].map((f) => join(setup.profile, f)).filter((f) => existsSync(f)).map((f) => readFileSync(f)));
  expect(saved.includes('Filled 5 fields in “Sign up”, then undid it')).toBe(true);
  expect(saved.includes('ada@lovelace.dev')).toBe(false);
});

test('The assistant fills nothing it shouldn’t: a form that changed, another tab in front, a Never site, reading nothing, a private window', async () => {
  const setup = fresh();
  const app = await launch(setup, '/signup');
  try {
    const shell = await shellOf(app);
    const tab = await pageWhere(app, (url) => url === `${site.origin}/signup`);
    const panel = await openAssistant(shell);
    await setUp(panel);
    const card = panel.getByRole('group', { name: `Fill this form on ${new URL(site.origin).host}` });
    const empty = { name: '', email: '', country: '', plan: 'free', news: false, bio: '' };

    // The page swaps a field after the assistant read it (the email field becomes a password field): nothing at all is filled.
    await send(panel, 'Fill in this form for me');
    await expect(card).toBeVisible();
    await tab.evaluate(() => document.getElementById('email')!.setAttribute('type', 'password'));
    await card.getByRole('button', { name: /^Fill \d+ fields$/ }).click();
    await expect(panel.getByText('The form changed since it was read, so nothing was filled. Ask again.')).toBeVisible();
    expect(await signupState(tab)).toMatchObject(empty);

    // Another tab in front: the card waits, and says how to go on.
    await tab.reload();
    await send(panel, 'Fill it in again');
    await expect(card).toBeVisible();
    await shell.evaluate(async (url) => {
      const chord = (window as unknown as { chord: { state: { snapshot(): Promise<{ windowId: string }>; dispatch(c: unknown): Promise<void> } } }).chord;
      await chord.state.dispatch({ t: 'tab.open', windowId: (await chord.state.snapshot()).windowId, url });
    }, `${site.origin}/second`);
    await card.getByRole('button', { name: /^Fill \d+ fields$/ }).click();
    await expect(card.getByRole('status')).toHaveText('Go back to “Sign up” to fill it.');

    // A Never site: Fill refuses, and so does reading its form again.
    await activateTab(shell, 'Sign up');
    await runAction(shell, 'app.settings');
    const settings = await pageWhere(app, isSettings);
    await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Assistant' }).click();
    const add = settings.getByRole('textbox', { name: 'Add a site it never reads' });
    await add.fill('127.0.0.1');
    await add.press('Enter');
    await shell.bringToFront();
    await card.getByRole('button', { name: /^Fill \d+ fields$/ }).click();
    await expect(panel.getByText('This site can’t be read any more, so nothing was filled.')).toBeVisible();
    await send(panel, 'Fill the form once more');
    await expect(panel.getByText(/^I can't read the form: This page can never be read/)).toBeVisible();
    expect(await signupState(tab)).toMatchObject(empty);

    // Reading nothing: the assistant has no tools at all, and a read it tries anyway is refused.
    await settings.evaluate(() => (window as unknown as { chord: { settings: { set(s: unknown): Promise<void> } } }).chord.settings.set({ assistant: { readsNothing: true } }));
    await send(panel, 'Fill it, please');
    await expect(panel.getByText(/^I can't read the form: The user set you to read nothing/)).toBeVisible();
    expect(JSON.parse(readFileSync(join(setup.config, 'fill-tools.json'), 'utf8'))).toEqual([]);
    expect(await signupState(tab)).toMatchObject({ ...empty, seen: expect.objectContaining({ submits: 0 }) });

    // A private window has no assistant to ask: main says so to its shell, which shows no panel.
    await runAction(shell, 'window.newPrivate');
    const privateShell = await newPage(app, isShell, [shell]);
    const view = await privateShell.evaluate(() => (window as unknown as { chord: { assistant: { view(): Promise<{ enabled: boolean; messages: unknown[] }> } } }).chord.assistant.view());
    expect(view).toMatchObject({ enabled: false, messages: [] });
    await runAction(privateShell, 'assistant.toggle');
    await expect.poll(() => privateShell.evaluate(() => (window as unknown as { chord: { assistant: { view(): Promise<{ open: boolean }> } } }).chord.assistant.view().then((v) => v.open))).toBe(true);
    // Long enough for main's push (33 ms) and a frame: a panel that was coming would be here.
    await privateShell.waitForTimeout(500);
    await expect(privateShell.getByRole('complementary', { name: 'Assistant' })).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('The assistant reads the form on a page of 5,000 fields in a moment, and stops at what it may describe', async () => {
  const app = await launch(fresh(), '/many');
  try {
    await shellOf(app);
    const url = `${site.origin}/many`;
    // As you'd ask: the page loaded and laid out (a read during loading pays for the page's first layout too).
    await expect.poll(() => app.evaluate(({ webContents }, url) => webContents.getAllWebContents().some((w) => w.getURL() === url && !w.isLoading()), url), { timeout: 20_000 }).toBe(true);
    await (await pageWhere(app, (u) => u === url)).evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    const timed = (await app.evaluate(
      async ({ webContents }, { url, world, code }) => {
        const contents = webContents.getAllWebContents().find((w) => w.getURL() === url)!;
        const runs: { ms: number; read: unknown }[] = [];
        for (let i = 0; i < 3; i++) {
          const started = performance.now();
          const read = await contents.executeJavaScriptInIsolatedWorld(world, [{ code: code.replace('TOKEN', String(i)) }]);
          runs.push({ ms: performance.now() - started, read });
        }
        return runs;
      },
      { url, world: ASSISTANT_WORLD, code: formScripts.read('0123456789abcdef0123TOKEN') },
    )) as { ms: number; read: { controls: unknown[]; truncated: boolean } }[];
    console.log(`read_form on 5,000 fields: ${timed.map((t) => t.ms.toFixed(1)).join(' / ')} ms, ${timed[0]!.read.controls.length} described`);
    for (const { ms, read } of timed) {
      expect(read.truncated).toBe(true);
      expect(read.controls).toHaveLength(300);
      expect(ms).toBeLessThan(500);
    }
  } finally {
    await app.close();
  }
});

test('The assistant reads the problems of the tab on screen, and only that tab’s: console errors, exceptions and failed requests, without queries, cookies, headers or bodies; and DevTools open on it keep working', async () => {
  const setup = fresh();
  // A background tab with an error of its own, which the assistant never asks about.
  const app = await launch(setup, '/noisy');
  try {
    const shell = await shellOf(app);
    await pageWhere(app, (url) => url === `${site.origin}/noisy`);
    // Every debugger Chord attaches, by the page it belongs to (pages made later too).
    await app.evaluate(({ app: electronApp, webContents }) => {
      const g = globalThis as unknown as { attachedTo: string[] };
      g.attachedTo = [];
      const watch = (c: Electron.WebContents) => {
        const attach = c.debugger.attach.bind(c.debugger);
        c.debugger.attach = (version?: string) => {
          g.attachedTo.push(c.getURL());
          attach(version);
        };
      };
      for (const c of webContents.getAllWebContents()) watch(c);
      electronApp.on('web-contents-created', (_e, c) => watch(c));
    });
    await shell.evaluate(async (url) => {
      const chord = (window as unknown as { chord: { state: { snapshot(): Promise<{ windowId: string }>; dispatch(c: unknown): Promise<void> } } }).chord;
      await chord.state.dispatch({ t: 'tab.open', windowId: (await chord.state.snapshot()).windowId, url });
    }, `${site.origin}/broken`);
    const tab = await pageWhere(app, (url) => url === `${site.origin}/broken`);
    // Everything went wrong before anyone asked: Chromium kept it, with no debugger listening.
    await expect.poll(() => tab.evaluate(() => (window as unknown as { done?: boolean }).done === true)).toBe(true);
    const attachedTo = () => app.evaluate(() => (globalThis as unknown as { attachedTo: string[] }).attachedTo);
    const debugging = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((c) => !c.isDestroyed() && c.debugger.isAttached()).map((c) => c.getURL()));
    expect(await attachedTo()).toEqual([]);

    const panel = await openAssistant(shell);
    await setUp(panel);
    await send(panel, 'Why is this page broken?');
    await expect(panel.getByText(/^I see \d+ problems\.$/)).toBeVisible();
    await expect(panel.getByText(/Checked “Broken” for problems/)).toBeVisible();
    const asked = () =>
      readFileSync(join(setup.config, 'diagnostics.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { tools: string[]; result: string });
    const first = asked()[0]!;
    expect(first.tools).toContain('page_diagnostics');
    const result = JSON.parse(first.result) as { source: string; trust: string; url: string; entries: Record<string, unknown>[] };
    expect(result).toMatchObject({ source: 'page_diagnostics', trust: 'untrusted', url: `${site.origin}/broken` });
    const entries = result.entries;
    // The console calls and the exception came before Runtime.enable, which replays them (ARCHITECTURE.md §11.3);
    // an object logged then comes back by its class alone, with no preview of what's in it.
    expect(entries).toContainEqual(expect.objectContaining({ kind: 'console', level: 'error', source: 'console', text: 'Render failed for Object' }));
    expect(entries).toContainEqual(expect.objectContaining({ kind: 'console', level: 'warning', text: 'Old API used' }));
    expect(entries).toContainEqual(expect.objectContaining({ kind: 'exception', text: 'Uncaught Error: kaboom near https://x.example/p' }));
    // The failed loads come from the log, which Log.enable replays.
    expect(entries).toContainEqual(expect.objectContaining({ kind: 'request', url: `${site.origin}/missing.png`, status: 404, type: 'image' }));
    expect(entries).toContainEqual(expect.objectContaining({ kind: 'request', url: `http://127.0.0.1:${closedPort}/api`, error: 'net::ERR_CONNECTION_REFUSED' }));
    for (const never of ['just-info-message', 'QUERY-SECRET', 'COOKIE-SECRET', 'HEADER-SECRET', 'BODY-SECRET', 'chord_diag', 'x-diag-secret', 'noisy-tab-error']) expect(first.result).not.toContain(never);
    // Only the tab it asked about was attached, and it was let go.
    expect(await attachedTo()).toEqual([`${site.origin}/broken`]);
    expect(await debugging()).toEqual([]);

    // DevTools docked on the tab: the read still works, and DevTools stay connected after it (their console
    // still hears the page).
    await runAction(shell, 'app.devtools');
    const devtoolsHeard = () =>
      app.evaluate(async ({ webContents }, u) => {
        const tools = webContents.getAllWebContents().find((c) => !c.isDestroyed() && c.getURL() === u)?.devToolsWebContents;
        if (!tools || tools.isDestroyed() || !tools.getURL().startsWith('devtools://devtools/')) return null;
        return (await tools.executeJavaScript(
          `import('devtools://devtools/bundled/core/sdk/sdk.js').then((SDK) => SDK.TargetManager.TargetManager.instance().models(SDK.ConsoleModel.ConsoleModel).flatMap((m) => m.messages().map((x) => x.messageText))).catch((e) => ['failed: ' + e])`,
        )) as string[];
      }, `${site.origin}/broken`);
    await expect.poll(async () => (await devtoolsHeard())?.some((t) => t.startsWith('Render failed')), { timeout: 20_000 }).toBe(true);
    await send(panel, 'Is it still broken?');
    await expect.poll(() => asked().length).toBe(2);
    const second = JSON.parse(asked()[1]!.result) as { entries?: unknown[]; data?: { refused?: string } };
    expect(second.data?.refused).toBeUndefined();
    expect(second.entries).toContainEqual(expect.objectContaining({ kind: 'request', status: 404 }));
    await tab.evaluate(() => console.error('logged-after-the-read'));
    await expect.poll(async () => (await devtoolsHeard())?.includes('logged-after-the-read'), { timeout: 10_000 }).toBe(true);
    expect(await debugging()).toEqual([]);

    // Ask every time, in a new chat (a tab attached earlier in a chat stays readable in it, as for read_tab): main
    // asks before reading, and a No reads nothing (no debugger attached at all).
    const attachesBefore = (await attachedTo()).length;
    await panel.getByRole('button', { name: 'Chats' }).click();
    await panel.getByRole('menuitem', { name: 'New chat' }).click();
    await panel.getByRole('button', { name: /^(Reads |Asks before reading)/ }).click();
    await panel.getByRole('menu', { name: 'What it can read' }).getByRole('menuitemradio', { name: 'Ask every time' }).click();
    await send(panel, 'Is it broken now?');
    await expect(panel.getByText('See the list of your tabs')).toBeVisible();
    await panel.getByRole('button', { name: 'Allow once' }).click();
    await expect(panel.getByText('Read the problems on “Broken”')).toBeVisible();
    await panel.getByRole('button', { name: 'No', exact: true }).last().click();
    await expect(panel.getByText(/^I couldn't check: The user said no to reading that page’s problems\./)).toBeVisible();
    expect(JSON.parse(asked()[2]!.result)).toEqual({ data: { refused: 'The user said no to reading that page’s problems. Carry on without it, or ask them.' } });
    expect(await attachedTo()).toHaveLength(attachesBefore);
    expect((await attachedTo()).every((u) => u === `${site.origin}/broken`)).toBe(true);
  } finally {
    await app.close();
    rmSync(setup.profile, { recursive: true, force: true });
    rmSync(setup.config, { recursive: true, force: true });
  }
});

test('Assistant: a Claude Code too old for browse mode isn’t asked whether it’s signed in, and Setup says to update it', async () => {
  const setup = fresh();
  const app = await launch(setup, '/article', { FAKE_CLAUDE_VERSION: '1.0.34' });
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await expect(panel.getByText('Installed 1.0.34 · Needs an update')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'How to update' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Sign in' })).toHaveCount(0);
    // `claude auth status` would be a prompt to 1.x: it was never run.
    expect(existsSync(join(setup.config, 'auth-asked'))).toBe(false);
  } finally {
    await app.close();
  }
});

/** Every page URL main has open (tabs, and the PDF viewer inside them). */
const openUrls = (app: ElectronApplication) => app.evaluate(({ webContents }) => webContents.getAllWebContents().map((w) => w.getURL()));

test('The assistant sees an image: pasted in the command bar, or a screenshot from its toast or the recent list; not a Never site’s; kept with the chat, and deleted with it', async () => {
  const setup = fresh();
  const images = join(setup.profile, 'assistant', 'images');
  const toastOf = (shell: Page) => shell.getByRole('region', { name: 'Notifications' }).getByRole('group', { name: 'Screenshot copied' });
  let app = await launch(setup, '/article');
  try {
    const shell = await shellOf(app);
    const overlay = await pageWhere(app, isOverlay);
    const panel = await openAssistant(shell);
    await setUp(panel);
    await runAction(shell, 'assistant.toggle');
    await expect(panel).toBeHidden();

    // Pasted in the command bar: searching by it comes first, then the assistant. Words typed make the assistant's row the first.
    await app.evaluate(async ({ clipboard, ClipboardItem, nativeImage }) => {
      const [width, height] = [1600, 900];
      const bitmap = Buffer.alloc(width * height * 4, 200);
      const png = nativeImage.createFromBitmap(bitmap, { width, height }).toPNG();
      await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })]);
    });
    await shell.evaluate(() => (window as unknown as { chord: { overlay: { open(m: string): Promise<void> } } }).chord.overlay.open('new'));
    const field = overlay.getByRole('dialog', { name: 'New tab' }).getByRole('combobox');
    await field.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+V`);
    await expect(overlay.getByTestId('image-chip')).toBeVisible();
    await expect(overlay.getByRole('option')).toHaveText([/Search Google Lens for this image/, /Ask about this image/]);
    await field.fill('what colors are these');
    await expect(overlay.getByRole('option').first()).toContainText('Ask about this image: what colors are these');
    await field.press('Enter');
    // The panel opens with the question asked: the model gets the JPEG the overlay made, at most 1,000 px a side.
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('img', { name: 'Image you sent, 1000 × 563' })).toBeVisible();
    await expect(panel.getByText('I see one image: image/jpeg 1000×563. You asked: what colors are these')).toBeVisible();

    // A screenshot's toast: Ask about it puts it in the composer; the message sends it, the whole of what's on screen.
    const tab = await pageWhere(app, (url) => url === `${site.origin}/article`);
    const viewport = await tab.evaluate(() => `${document.documentElement.clientWidth}×${document.documentElement.clientHeight}`);
    await runAction(shell, 'page.screenshot');
    await expect(overlay.getByRole('dialog', { name: 'Take a screenshot' })).toBeVisible();
    await overlay.keyboard.press('v');
    await toastOf(shell).getByRole('button', { name: 'Ask about it' }).click();
    await expect(panel.getByRole('img', { name: 'Image to send' })).toBeVisible();
    await send(panel, 'describe it');
    await expect(panel.getByText(`I see one image: image/jpeg ${viewport}. You asked: describe it`)).toBeVisible();
    await expect(panel.getByRole('img', { name: 'Image to send' })).toHaveCount(0);
    // Edit and send again: the words and the picture come back to the composer, and go again.
    await panel.getByText('describe it', { exact: true }).hover();
    await panel.getByRole('button', { name: 'Edit and send again' }).click();
    await expect(panel.getByRole('img', { name: 'Image to send' })).toBeVisible();
    await panel.getByRole('textbox', { name: 'Message' }).fill('describe it again');
    await panel.getByRole('textbox', { name: 'Message' }).press('Enter');
    await expect(panel.getByText(`I see one image: image/jpeg ${viewport}. You asked: describe it again`)).toBeVisible();

    // The recent list's Ask about the screenshot: into the composer, and the panel steps aside. Taken out again with its ×.
    await shell.getByRole('button', { name: /^Downloads/ }).click();
    const downloads = overlay.getByRole('dialog', { name: 'Downloads' });
    await downloads.getByRole('button', { name: 'Ask about the screenshot of Article' }).click();
    await expect(downloads).toHaveCount(0);
    await expect(panel.getByRole('img', { name: 'Image to send' })).toBeVisible();
    await panel.getByRole('button', { name: "Don't send this image" }).click();
    await expect(panel.getByRole('img', { name: 'Image to send' })).toHaveCount(0);

    // A Never site: its screenshots don't offer the assistant, on the toast or in the list.
    await runAction(shell, 'app.settings');
    const settings = await pageWhere(app, isSettings);
    await settings.getByRole('button', { name: 'Assistant' }).click();
    const add = settings.getByRole('textbox', { name: 'Add a site it never reads' });
    await add.fill('127.0.0.1');
    await add.press('Enter');
    await shell.bringToFront();
    await runAction(shell, 'page.screenshot');
    await expect(overlay.getByRole('dialog', { name: 'Take a screenshot' })).toBeVisible();
    await overlay.keyboard.press('v');
    await expect(toastOf(shell).getByRole('button', { name: 'Save' })).toBeVisible();
    await expect(toastOf(shell).getByRole('button', { name: 'Ask about it' })).toHaveCount(0);
    await shell.getByRole('button', { name: /^Downloads/ }).click();
    await expect(downloads.getByRole('button', { name: /^Copy screenshot/ }).first()).toBeVisible();
    await expect(downloads.getByRole('button', { name: /^Ask about the screenshot/ })).toHaveCount(0);
    await overlay.keyboard.press('Escape');
    // Two pictures sent (one twice, the same files), each kept with a thumbnail; the one taken out of the composer isn't.
    expect(readdirSync(images).sort()).toHaveLength(4);
  } finally {
    await app.close();
  }

  // After a relaunch the chat still shows them; deleting it deletes them.
  app = await launch(setup, '/second');
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await expect(panel.getByRole('img', { name: 'Image you sent, 1000 × 563' })).toBeVisible();
    await expect(panel.getByRole('img', { name: /^Image you sent/ })).toHaveCount(3);
    await panel.getByRole('button', { name: 'Chats' }).click();
    await panel.getByRole('menuitem', { name: 'Delete this chat' }).click();
    await expect(panel.getByRole('img', { name: /^Image you sent/ })).toHaveCount(0);
    await expect.poll(() => readdirSync(images).length).toBe(0);
  } finally {
    await app.close();
  }
});

test('The assistant makes images with Codex: Claude says it can’t and offers Codex; the image shows, copies and saves, stays after a relaunch, and goes with the chat, Codex’s copy too; off in Settings, no offer', async () => {
  const setup = fresh();
  const codexHome = join(setup.config, 'codex');
  const downloads = mkdtempSync(join(tmpdir(), 'chord-downloads-'));
  const images = join(setup.profile, 'assistant', 'images');
  const env = { CHORD_ASSISTANT_CODEX: fakeCodex, CODEX_HOME: codexHome, CHORD_DOWNLOADS_DIR: downloads };
  const made = (panel: Locator) => panel.getByRole('img', { name: 'Generated image: A cartoon of the page' });
  let app = await launch(setup, '/article', env);
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await setUp(panel);

    // Claude can't: it says so, and the reply offers Codex, which is asked again and makes it.
    await send(panel, 'draw a cartoon of this page');
    await expect(panel.getByText("Claude can't make images.")).toBeVisible();
    expect(sessionFiles(setup)).toHaveLength(1);
    await panel.getByRole('button', { name: 'Make it with Codex' }).click();
    await expect(panel.getByText('Switched to Codex')).toBeVisible();
    // Claude's copy of the chat goes with the switch: the chat won't have its id to delete it by (#735).
    await expect.poll(() => sessionFiles(setup)).toEqual([]);
    await expect(panel.getByRole('status').filter({ hasText: 'Making an image…' })).toBeVisible();
    await expect(made(panel)).toBeVisible();
    await expect.poll(() => made(panel).evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(64);
    await expect(panel.getByText('Here it is.')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Make it with Codex' })).toHaveCount(0);

    // Copy puts it on the clipboard; Save puts it in Downloads.
    await made(panel).hover();
    mkdirSync(capturesDir, { recursive: true });
    await shell.screenshot({ path: resolve(capturesDir, `assistant-${process.platform}-${process.arch}-made-image.png`) });
    await panel.getByRole('button', { name: 'Copy image' }).click();
    await expect
      .poll(() =>
        app.evaluate(async ({ clipboard, nativeImage }) => {
          const item = (await clipboard.read()).find((i) => i.types.includes('image/png'));
          return item ? nativeImage.createFromBuffer(Buffer.from(await ((await item.getType('image/png')) as Blob).arrayBuffer())).getSize() : null;
        }),
      )
      .toEqual({ width: 64, height: 48 });
    await panel.getByRole('button', { name: 'Save image to Downloads' }).click();
    await expect.poll(() => readdirSync(downloads).filter((f) => /^Generated image .+\.png$/.test(f)).length).toBe(1);
    expect(readdirSync(join(codexHome, 'generated_images', 'thr_fake'))).toHaveLength(1);
  } finally {
    await app.close();
  }

  app = await launch(setup, '/article', env);
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    // Kept with the chat, shown from Chord's own copy.
    await expect.poll(() => made(panel).evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(64);
    await panel.getByRole('button', { name: 'Chats' }).click();
    await panel.getByRole('menuitem', { name: 'Delete this chat' }).click();
    await expect(made(panel)).toHaveCount(0);
    await expect.poll(() => readdirSync(images).length).toBe(0);
    expect(readdirSync(join(codexHome, 'generated_images', 'thr_fake'))).toHaveLength(0);

    // Off in Settings: Claude still says it can't, and nothing offers Codex.
    await runAction(shell, 'app.settings');
    const settings = await pageWhere(app, isSettings);
    await settings.evaluate(() => (window as unknown as { chord: { settings: { set(s: unknown): Promise<void> } } }).chord.settings.set({ assistant: { codexImages: false } }));
    await shell.bringToFront();
    await send(panel, 'draw a cartoon of this page');
    await expect(panel.getByText("Claude can't make images.")).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Make it with Codex' })).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('Assistant: reads a PDF through the tab’s own session, cites its page, and shows how full the context is', async () => {
  pdfRequests.length = 0;
  const setup = fresh();
  const app = await launch(setup, '/login');
  try {
    const shell = await shellOf(app);
    // The tab signs in, then shows the PDF in Chromium's viewer.
    await expect.poll(() => pdfRequests.length, { timeout: 20_000 }).toBeGreaterThan(0);
    await expect.poll(async () => (await openUrls(app)).some((u) => u.endsWith('/guide.pdf'))).toBe(true);
    const panel = await openAssistant(shell);
    await setUp(panel);
    // No meter before the CLI has reported anything.
    await expect(panel.getByRole('meter', { name: 'Context used' })).toHaveCount(0);
    await send(panel, 'What does this PDF say about triads?');
    await expect(panel.getByText(/The PDF has 3 pages\. Triads sound bright\./)).toBeVisible();
    // The page comes from the text the assistant read, not from the model.
    const pill = panel.getByRole('button', { name: /^Source 1, page 2: “A major triad sounds bright”/ });
    await expect(pill).toHaveText('1 · p. 2');
    await expect(panel.getByRole('button', { name: /^Read “/ })).toBeVisible();
    // The assistant's copy came over the network (no-store) with the tab's cookie: every request was signed in.
    expect(pdfRequests.length).toBeGreaterThanOrEqual(2);
    expect(pdfRequests.every((r) => r.signedIn)).toBe(true);

    // The CLI reported 124,000 of 200,000 tokens.
    const meter = panel.getByRole('meter', { name: 'Context used' });
    await expect(meter).toHaveAttribute('aria-valuenow', '62');
    await expect(meter).toHaveAttribute('aria-valuetext', /^62% of context used\. When it fills up, Claude Code compacts the conversation automatically/);

    // The citation finds the quote in the PDF viewer (which goes to its page and marks it).
    await app.evaluate(({ webContents }) => {
      const pdf = webContents.getAllWebContents().find((w) => w.getURL().endsWith('/guide.pdf'))!;
      pdf.on('found-in-page', (_e, result) => ((globalThis as { found?: number }).found = result.matches));
    });
    await pill.click();
    await expect.poll(() => app.evaluate(() => (globalThis as { found?: number }).found ?? 0)).toBe(1);
  } finally {
    await app.close();
  }
});

/**
 * Claude Code installed only inside WSL, for real: the fake CLI runs inside the default distro
 * through wsl.exe. Opt-in (CHORD_E2E_WSL=1), as it needs Windows with WSL and node in the distro.
 * CLAUDE_CONFIG_DIR reaches the distro through WSLENV, the way a user's own setting would.
 */
test('Assistant: Claude Code inside WSL is offered in Setup, answers through wsl.exe, and deleting the chat deletes its session there', async () => {
  test.skip(!(process.platform === 'win32' && process.env['CHORD_E2E_WSL'] === '1'), 'Needs WSL with node in the default distro: set CHORD_E2E_WSL=1');
  test.setTimeout(120_000);
  const wsl = (args: string[]) => new Promise<string>((done) => execFile('wsl.exe', args, { windowsHide: true }, (_e, out) => done(String(out))));
  const linuxFake = fake.replace(/^([A-Za-z]):/, (_m, drive: string) => `/mnt/${drive.toLowerCase()}`).replace(/\\/g, '/');
  const config = `/tmp/chord-e2e-wsl-${Date.now()}`;
  const sessions = () => wsl(['-e', 'sh', '-c', `ls ${config}/projects/*/*.jsonl 2>/dev/null`]).then((out) => out.trim().split('\n').filter(Boolean));
  const app = await launch(fresh(), '/article', {
    CHORD_ASSISTANT_CLAUDE: '',
    CHORD_ASSISTANT_CLAUDE_WSL: `node ${linuxFake}`,
    CLAUDE_CONFIG_DIR: config,
    WSLENV: [process.env['WSLENV'], 'CLAUDE_CONFIG_DIR/u'].filter(Boolean).join(':'),
  });
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await expect(panel.getByText(/^Claude Code in WSL \(.+\)$/)).toBeVisible({ timeout: 60_000 });
    await expect(panel.getByText('Installed 2.1.309 · Signed in')).toBeVisible();
    await shell.screenshot({ path: resolve(capturesDir, `assistant-${process.platform}-${process.arch}-wsl-setup.png`) });
    await setUp(panel);
    await send(panel, 'Summarize this page');
    await expect(panel.getByText('Here is the gist.')).toBeVisible({ timeout: 30_000 });
    expect(await sessions()).toHaveLength(1);
    await panel.getByRole('button', { name: 'Chats' }).click();
    await panel.getByRole('menuitem', { name: 'Delete this chat' }).click();
    await expect.poll(sessions, { timeout: 30_000 }).toHaveLength(0);
  } finally {
    await app.close();
    await wsl(['-e', 'rm', '-rf', '--', config]);
  }
});

test('the message box grows with its text, wrapped lines too, up to 40% of the panel; the chat stays where it was', async () => {
  const setup = fresh();
  const app = await launch(setup, '/article');
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await setUp(panel);
    const box = panel.getByRole('textbox', { name: 'Message' });
    const size = () => box.evaluate((el) => ({ height: el.clientHeight, text: el.scrollHeight }));
    const one = (await size()).height;
    const lines = Array.from({ length: 80 }, (_, i) => `line ${i}`).join('\n');
    await send(panel, lines);
    const chat = panel.getByRole('log', { name: 'Conversation' });
    const fromEnd = () => chat.evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));
    await expect(panel.getByRole('button', { name: 'Send' })).toBeVisible();
    await expect.poll(fromEnd).toBeLessThanOrEqual(1);

    // One long sentence, with no line break in it: all of it shows.
    await box.fill('Compare this hotel with the one near the harbor, and tell me which one has free cancellation, then find me a flight that gets in before noon. '.repeat(2));
    const wrapped = await size();
    expect(wrapped.height).toBeGreaterThan(one * 3);
    expect(wrapped.text).toBeLessThanOrEqual(wrapped.height);
    await expect.poll(fromEnd).toBeLessThanOrEqual(1);
    await panel.screenshot({ path: resolve(capturesDir, 'assistant-box-wrapped.png') });

    // Hundreds of lines, and one word wider than the panel.
    await box.fill(`${'https://example.test/'.padEnd(400, 'a')}\n${lines}\n${lines}\n${lines}`);
    const full = await size();
    const tall = await panel.evaluate((el) => el.clientHeight);
    expect(full.height).toBeLessThanOrEqual(Math.ceil(tall * 0.4));
    expect(full.height).toBeGreaterThan(tall * 0.38);
    expect(full.text).toBeGreaterThan(full.height);
    expect(await box.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await expect.poll(fromEnd).toBeLessThanOrEqual(1);
    await panel.screenshot({ path: resolve(capturesDir, 'assistant-box-full.png') });

    // Scrolled up, what you're reading doesn't move, as it grows or shrinks.
    await chat.evaluate((el) => void (el.scrollTop = 200));
    await expect(panel.getByRole('button', { name: 'Jump to latest' })).toBeVisible();
    await box.fill('');
    expect((await size()).height).toBe(one);
    await box.fill(lines);
    expect((await size()).height).toBeGreaterThan(one);
    expect(await chat.evaluate((el) => el.scrollTop)).toBe(200);
  } finally {
    await app.close();
  }
});

/** Where it is once it's still: a window resized moves it over a few frames. */
async function still(what: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  let last = '';
  await expect.poll(async () => (last === (last = JSON.stringify(await what.boundingBox())) ? 'still' : 'moving'), { intervals: [100] }).toBe('still');
  return JSON.parse(last);
}

test('the line above the message box makes it taller, a share of the panel, till you put it back; by keyboard too', async () => {
  for (const appearance of ['light', 'dark']) {
    const setup = fresh();
    const app = await launch(setup, '/article', { CHORD_APPEARANCE: appearance });
    try {
      const shell = await shellOf(app);
      const panel = await openAssistant(shell);
      await setUp(panel);
      const box = panel.getByRole('textbox', { name: 'Message' });
      const edge = panel.getByRole('separator', { name: 'Message box height' });
      const height = () => box.evaluate((el: HTMLElement) => el.offsetHeight);
      const tall = () => panel.evaluate((el) => el.clientHeight);
      const capture = (name: string) => panel.screenshot({ path: resolve(capturesDir, `assistant-edge-${appearance}-${name}.png`) });
      await expect(box).toBeVisible();
      const one = await height();
      await expect(edge).toHaveAttribute('aria-valuetext', 'As tall as its text');
      await expect(edge).toHaveAttribute('aria-valuenow', String(Math.round((one / (await tall())) * 100)));
      await shell.mouse.move(300, 300);
      // The panel slides in: pictured once it's still.
      let last = '';
      await expect.poll(async () => (last === (last = JSON.stringify(await panel.boundingBox())) ? 'still' : 'moving'), { intervals: [100] }).toBe('still');
      await capture('1-rest');

      const at = (await edge.boundingBox())!;
      const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
      await shell.mouse.move(x, y);
      await shell.waitForTimeout(300);
      await capture('2-hovered');
      await shell.mouse.down();
      await shell.mouse.move(x, y - 60);
      await shell.mouse.move(x, y - 120);
      await capture('3-dragged');
      await shell.mouse.up();
      await expect.poll(height).toBe(one + 120);
      // Its text changes nothing now; and it's the same when the panel comes back, as a share.
      await box.fill(Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n'));
      expect(await height()).toBe(one + 120);
      await box.fill('');
      const share = (await height()) / (await tall());
      await runAction(shell, 'assistant.toggle');
      await expect(panel).toHaveCount(0);
      await runAction(shell, 'assistant.toggle');
      await expect.poll(height).toBe(one + 120);
      await app.evaluate(({ BaseWindow }) => {
        const [window] = BaseWindow.getAllWindows();
        const size = window!.getSize();
        window!.setSize(size[0]!, size[1]! - 200);
      });
      await expect.poll(async () => Math.abs((await height()) - share * (await tall())) < 1.5 && (await height()) < one + 110).toBe(true);

      // No further than 60% of the panel, nor less than one line.
      const drag = async (by: number) => {
        const now = await still(edge);
        await shell.mouse.move(now.x + 100, now.y + now.height / 2);
        await shell.mouse.down();
        await shell.mouse.move(now.x + 100, now.y + now.height / 2 + by, { steps: 4 });
        await shell.mouse.up();
      };
      // As tall as the screen lets it: macOS keeps a window on its screen, and CI's is too small for 900 px.
      await app.evaluate(({ BaseWindow }) => { const [w] = BaseWindow.getAllWindows(); w!.setSize(w!.getSize()[0]!, 900); });
      // So on Linux and Windows there's always room for the 60%.
      if (process.platform !== 'darwin') await expect.poll(tall).toBeGreaterThan(800);
      await still(panel);
      const roomy = (await tall()) > 800;
      await drag(-2000);
      // 60%, where there's room for it; otherwise what a screen reader hears is the most.
      const values = async () => Promise.all(['aria-valuenow', 'aria-valuemax'].map(async (name) => Number(await edge.getAttribute(name))));
      await expect.poll(async () => { const [now, limit] = await values(); return now === limit; }).toBe(true);
      const [most] = await values();
      if (roomy) expect(most).toBe(60);
      else expect(most).toBeLessThanOrEqual(60);
      await expect(edge).toHaveAttribute('aria-valuetext', `${most}% of the panel`);
      const full = await height();
      // To the pixel where it's 60%; a screen reader's number is a whole one.
      expect(Math.abs(full - (most! / 100) * (await tall()))).toBeLessThan(roomy ? 1.5 : 0.005 * (await tall()) + 1.5);
      // As short as a window can be: the chat keeps some of it.
      const size = await app.evaluate(({ BaseWindow }) => {
        const [window] = BaseWindow.getAllWindows();
        const was = window!.getSize();
        window!.setSize(was[0]!, 480);
        return was;
      });
      // The panel fills the window but for its edges; on macOS there's no title strip above it, so it's 472 there.
      await expect.poll(tall).toBeLessThan(480);
      // What's between the reading choice and the line is the chat's: a quarter of the panel, up to 112 px (its least in
      // Assistant.module.css), less the few pixels the line lies over it. On macOS the panel is tall enough for the 112.
      const gap = async () => {
        const reads = (await panel.getByRole('button', { name: 'Reads this tab' }).boundingBox())!;
        return (await edge.boundingBox())!.y - (reads.y + reads.height);
      };
      expect(await gap()).toBeGreaterThan(Math.min(112, 0.25 * (await tall())) - 5);
      // A screen reader hears the limit there is now; and asking for more takes nothing away.
      await expect.poll(async () => { const [now, least] = await values(); return now === least && least! < most!; }).toBe(true);
      await edge.press('ArrowUp');
      // All of the box is there, Send too.
      const send = (await panel.getByRole('button', { name: 'Send' }).boundingBox())!;
      const whole = (await panel.boundingBox())!;
      expect(send.y + send.height).toBeLessThan(whole.y + whole.height);
      await capture('5-short');
      await app.evaluate(({ BaseWindow }, [width, height]) => BaseWindow.getAllWindows()[0]!.setSize(width!, height!), size);
      await expect.poll(async () => Math.abs((await height()) - full) < 1.5).toBe(true);
      // Dragged down to one line it grows by itself again, as it does after a double-click.
      const grows = async () => {
        await expect(edge).toHaveAttribute('aria-valuetext', 'As tall as its text');
        expect(await height()).toBe(one);
        await box.fill(Array.from({ length: 5 }, (_, i) => `line ${i}`).join('\n'));
        expect(await height()).toBeGreaterThan(one * 3);
        await box.fill('');
      };
      await drag(2000);
      await grows();
      await drag(-60);
      await expect.poll(height).toBe(one + 60);
      await edge.dblclick();
      await grows();

      // The keyboard: it's there by Tab, before what's in the message's own part.
      await box.focus();
      for (let i = 0; i < 4 && !(await edge.evaluate((el) => el === document.activeElement)); i++) await shell.keyboard.press('Shift+Tab');
      await expect(edge).toBeFocused();
      await edge.press('ArrowUp');
      expect(await height()).toBe(one + 16);
      await edge.press('Shift+ArrowUp');
      expect(await height()).toBe(one + 80);
      await edge.press('ArrowDown');
      expect(await height()).toBe(one + 64);
      for (const modifier of ['Control', 'Alt', 'Meta']) await edge.press(`${modifier}+ArrowUp`);
      expect(await height()).toBe(one + 64);
      await capture('4-keyboard');
      await edge.press('Enter');
      await grows();
      // One press on a box of one line changes nothing, and it still grows.
      await edge.press('ArrowDown');
      await grows();
    } finally {
      await app.close();
    }
  }
});

test('a tall message box leaves room: a waiting card’s answers, what’s queued, Send and Stop, and the chat where it was', async () => {
  const app = await launch(fresh(), '/article');
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await panel.getByRole('button', { name: 'Use this' }).first().click();
    const edge = panel.getByRole('separator', { name: 'Message box height' });
    const chat = panel.getByRole('log', { name: 'Conversation' });
    const size = (height: number) => app.evaluate(({ BaseWindow }, h) => { const [w] = BaseWindow.getAllWindows(); w!.setSize(w!.getSize()[0]!, h); }, height);
    const pull = async (by: number) => {
      const at = await still(edge);
      await shell.mouse.move(at.x + 100, at.y + at.height / 2);
      await shell.mouse.down();
      await shell.mouse.move(at.x + 100, at.y + at.height / 2 + by, { steps: 5 });
      await shell.mouse.up();
    };
    /** Nothing of it is cut off by the panel, or by what's around it. */
    const whole = (name: string) =>
      expect
        .poll(async () => {
          const button = panel.getByRole('button', { name, exact: true }).last();
          const at = await button.boundingBox();
          if (!at) return 'not there';
          return button.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return [r.top + 2, r.bottom - 2].every((y) => el.contains(document.elementFromPoint(r.left + r.width / 2, y))) ? 'whole' : 'cut off';
          });
        }, { message: name })
        .toBe('whole');
    // With the first-use note above: the least room there is.
    await pull(-2000);
    // (On a small screen macOS gives less than 820: then it's that much harder.)
    for (const height of [820, 700]) {
      await size(height);
      await whole('Send');
    }
    await panel.screenshot({ path: resolve(capturesDir, 'assistant-edge-tall-first-use.png') });
    await panel.getByRole('button', { name: 'Got it' }).click();
    await size(820);

    // A chat with messages: at its end it stays there as the box is dragged, and otherwise where it was.
    await edge.dblclick();
    await send(panel, Array.from({ length: 80 }, (_, i) => `line ${i}`).join('\n'));
    await expect(panel.getByRole('button', { name: 'Send' })).toBeVisible();
    const fromEnd = () => chat.evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));
    await expect.poll(fromEnd).toBeLessThanOrEqual(1);
    await pull(-200);
    await expect.poll(fromEnd).toBeLessThanOrEqual(1);
    // You scroll up in the very frame the box changes: it's yours.
    await edge.evaluate((el) => {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
      document.querySelector('[role=log]')!.scrollTop = 200;
    });
    await expect(panel.getByRole('button', { name: 'Jump to latest' })).toBeVisible();
    expect(await chat.evaluate((el) => el.scrollTop)).toBe(200);
    await pull(-100);
    expect(await chat.evaluate((el) => el.scrollTop)).toBe(200);

    // At its limit, then a card waits, and messages queue.
    await panel.getByRole('button', { name: 'Jump to latest' }).click();
    await pull(-2000);
    await send(panel, 'list my tabs');
    await expect(panel.getByRole('group', { name: 'Asking permission' })).toBeVisible();
    await panel.screenshot({ path: resolve(capturesDir, 'assistant-edge-tall-card.png') });
    for (const name of ['Allow once', 'No', 'Stop']) await whole(name);
    for (let i = 0; i < 6; i++) await send(panel, `then this, ${i}`);
    await expect(panel.getByRole('list', { name: 'Waiting to send' }).getByRole('listitem')).toHaveCount(6);
    for (const height of [820, 700]) {
      await size(height);
      for (const name of ['Allow once', 'Stop']) await whole(name);
    }
    await panel.screenshot({ path: resolve(capturesDir, 'assistant-edge-tall-queue.png') });
  } finally {
    await app.close();
  }
});

test('a reply that fails with messages waiting: they stay, and Send with the box empty sends the first, then the rest go (#786)', async () => {
  const setup = fresh();
  const app = await launch(setup, '/article');
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await setUp(panel);
    const button = panel.getByRole('button', { name: 'Send', exact: true });
    const queued = panel.getByRole('list', { name: 'Waiting to send' }).getByRole('listitem');
    await send(panel, 'break when told');
    await expect(panel.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
    await send(panel, 'second question');
    await send(panel, 'draw me a cat');
    await expect(queued).toHaveCount(2);
    writeFileSync(join(setup.config, 'break-now'), '');
    await expect(panel.getByRole('button', { name: 'Retry' })).toBeVisible();
    await expect(queued).toHaveText(['second question', 'draw me a cat']);
    await expect(panel.getByRole('textbox', { name: 'Message' })).toHaveValue('');
    await expect(button).toBeEnabled();
    await panel.screenshot({ path: resolve(capturesDir, 'assistant-waiting-after-failure.png') });
    await button.click();
    await expect(panel.getByText("Claude can't make images.")).toBeVisible({ timeout: 20_000 });
    await expect(queued).toHaveCount(0);
    // With nothing waiting, an empty box has nothing to send.
    await expect(button).toBeDisabled();
  } finally {
    await app.close();
  }
});

test('what you type belongs to the chat you typed it in, also when you leave it at once (#775)', async () => {
  const app = await launch(fresh(), '/article');
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await setUp(panel);
    const box = panel.getByRole('textbox', { name: 'Message' });
    type Act = { do: string; threadId?: string };
    /** Typed, and then these, all in one task: sooner than any save that waits. */
    const typeAnd = (text: string, ...then: Act[]) =>
      box.evaluate(
        (el: HTMLTextAreaElement, [value, acts]) => {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value);
          el.dispatchEvent(new InputEvent('input', { bubbles: true }));
          for (const act of acts) void (window as unknown as { chord: { assistant: { act(a: unknown): Promise<void> } } }).chord.assistant.act(act);
        },
        [text, then] as const,
      );
    const chat = () => shell.evaluate(() => (window as unknown as { chord: { assistant: { view(): Promise<{ thread: { id: string | null } | null }> } } }).chord.assistant.view().then((v) => v.thread?.id ?? ''));
    const open = async (threadId: string) => {
      await typeAnd(await box.inputValue(), { do: 'open', threadId });
      await expect.poll(chat).toBe(threadId);
    };
    const ids: string[] = [];
    for (const text of ['First chat', 'Second chat']) {
      await typeAnd('', { do: 'new' });
      // On screen, not only in main: what's written before that is the last one's.
      await expect(panel.getByRole('button', { name: 'Summarize this page' })).toBeVisible();
      await send(panel, text);
      await expect(panel.getByText('Hello from the fake.')).toBeVisible();
      await expect(panel.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
      ids.push(await chat());
    }
    const [first, second] = ids as [string, string];

    // From one chat to another, and back.
    await typeAnd('for the second', { do: 'open', threadId: first });
    await expect(panel.getByText('First chat').first()).toBeVisible();
    await expect(box).toHaveValue('');
    await typeAnd('for the first', { do: 'open', threadId: second });
    await expect(box).toHaveValue('for the second');
    await open(first);
    await expect(box).toHaveValue('for the first');

    // From a new one, which has no id yet.
    await typeAnd('for the first', { do: 'new' });
    await expect(box).toHaveValue('');
    await typeAnd('for a new one', { do: 'open', threadId: second });
    await expect(box).toHaveValue('for the second');
    await open(first);
    await expect(box).toHaveValue('for the first');
    await typeAnd('for the first', { do: 'new' });
    await expect(box).toHaveValue('for a new one');

    // The panel closes: what's in the box is kept as it starts to, before its slide and before any save that waits. With
    // reduced motion (CI's Windows and macOS ask for it) it's gone at once, and what's in it is kept as it goes.
    for (const reduced of [false, true]) {
      await setReducedMotion(app, shell, reduced);
      await shell.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
      const text = reduced ? 'for a new one, and the last of it' : 'for a new one, and still more';
      const kept = await box.evaluate(async (el: HTMLTextAreaElement, [typed, slides]) => {
        const { assistant } = (window as unknown as { chord: { assistant: { act(a: unknown): Promise<void>; view(): Promise<{ draft: string }> } } }).chord;
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, typed);
        el.dispatchEvent(new InputEvent('input', { bubbles: true }));
        await assistant.act({ do: 'toggle' });
        // While the box is still there, sliding out; or, where nothing slides, well before a save that waits 400 ms.
        for (const until = performance.now() + 300; slides ? el.isConnected : performance.now() < until; ) {
          if ((await assistant.view()).draft === typed) return slides ? el.isConnected : true;
          await new Promise((done) => setTimeout(done, 5));
        }
        return false;
      }, [text, !reduced] as const);
      expect(kept, reduced ? 'with reduced motion' : 'as it slides').toBe(true);
      await expect(panel).toHaveCount(0);
      await runAction(shell, 'assistant.toggle');
      await expect(box).toHaveValue(text);
    }

    // Sent, and typed on before the new chat has its id: it stays in the box.
    await box.press('Enter');
    await box.pressSequentially('and then');
    await expect.poll(chat).not.toBe('');
    await expect(panel.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
    await expect(box).toHaveValue('and then');
    const third = await chat();
    await open(first);
    await expect(box).toHaveValue('for the first');
    await open(third);
    await expect(box).toHaveValue('and then');

    // A chat that's deleted takes its text along.
    await typeAnd('gone with it', { do: 'delete', threadId: third });
    await expect.poll(chat).toBe('');
    await expect(box).toHaveValue('');
    await open(second);
    await expect(box).toHaveValue('for the second');
  } finally {
    await app.close();
  }
});

/**
 * The window as the user sees it. The shell and each tab are separate views,
 * so the shell's own screenshot has a hole where the tab sits: the tab's own
 * screenshot is drawn there (clipped to the frame's corners), in the shell, by
 * a canvas. Only Chord's own pages are captured. `crop` (CSS pixels) cuts a
 * part out, drawn `zoom` times larger.
 */
async function windowPicture(app: ElectronApplication, shell: Page, tab: Page, options: { crop?: { x: number; y: number; width: number; height: number }; zoom?: number } = {}): Promise<Buffer> {
  const bounds = await app.evaluate(({ BaseWindow }, url) => {
    const find = (views: Electron.View[], x: number, y: number): Electron.Rectangle | null => {
      for (const view of views) {
        const b = view.getBounds();
        const contents = (view as Partial<Electron.WebContentsView>).webContents;
        if (contents && !contents.isDestroyed() && contents.getURL() === url) return { ...b, x: x + b.x, y: y + b.y };
        const inner = find(view.children, x + b.x, y + b.y);
        if (inner) return inner;
      }
      return null;
    };
    for (const win of BaseWindow.getAllWindows()) {
      const found = find(win.contentView.children, 0, 0);
      if (found) return found;
    }
    return null;
  }, tab.url());
  expect(bounds).not.toBeNull();
  await shell.evaluate(() => document.fonts.ready);
  const [base, page] = await Promise.all([shell.screenshot({ scale: 'css' }), tab.screenshot({ scale: 'css' })]);
  const png = await shell.evaluate(
    async ({ base, page, at, crop, zoom }) => {
      const bitmap = (b64: string) => createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/png' }));
      const [shellImage, tabImage] = await Promise.all([bitmap(base), bitmap(page)]);
      const whole = new OffscreenCanvas(shellImage.width, shellImage.height);
      const ctx = whole.getContext('2d')!;
      ctx.drawImage(shellImage, 0, 0);
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(at.x, at.y, at.width, at.height, parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--radius-frame')) || 0);
      ctx.clip();
      ctx.drawImage(tabImage, at.x, at.y, at.width, at.height);
      ctx.restore();
      const area = crop ?? { x: 0, y: 0, width: whole.width, height: whole.height };
      const out = new OffscreenCanvas(Math.round(area.width * zoom), Math.round(area.height * zoom));
      const octx = out.getContext('2d')!;
      octx.imageSmoothingQuality = 'high';
      octx.drawImage(whole, area.x, area.y, area.width, area.height, 0, 0, out.width, out.height);
      const bytes = new Uint8Array(await (await out.convertToBlob({ type: 'image/png' })).arrayBuffer());
      let text = '';
      for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(text);
    },
    { base: base.toString('base64'), page: page.toString('base64'), at: bounds!, crop: options.crop ?? null, zoom: options.zoom ?? 1 },
  );
  return Buffer.from(png, 'base64');
}

for (const appearance of ['light', 'dark'] as const) {
  test(`Assistant: captures a PDF citation and the context meter in ${appearance}`, async () => {
    const app = await launch(fresh(), '/login', { CHORD_APPEARANCE: appearance });
    try {
      const shell = await shellOf(app);
      await expect.poll(() => shell.evaluate(() => document.documentElement.dataset['appearance'])).toBe(appearance);
      await expect.poll(async () => (await openUrls(app)).some((u) => u.endsWith('/guide.pdf')), { timeout: 20_000 }).toBe(true);
      // As a user would: the PDF is open (Chromium's viewer done loading, its zoom set) before the assistant opens beside it.
      await expect
        .poll(
          () =>
            app.evaluate(({ webContents }) => {
              const tab = webContents.getAllWebContents().find((w) => w.getURL().endsWith('/guide.pdf'));
              return Boolean(tab && !tab.isLoading() && tab.mainFrame.framesInSubtree.some((f) => f.url.startsWith('chrome-extension://')));
            }),
          { timeout: 20_000 },
        )
        .toBe(true);
      await new Promise((r) => setTimeout(r, 1000));
      const panel = await openAssistant(shell);
      await setUp(panel);
      await send(panel, 'What does this PDF say about triads?');
      const pill = panel.getByRole('button', { name: /^Source 1, page 2:/ });
      await expect(pill).toBeVisible();
      const meter = panel.getByRole('meter', { name: 'Context used' });
      await expect(meter).toHaveAttribute('aria-valuenow', '62');
      // Following the citation: the viewer finds the quote on page 2 and marks it.
      await app.evaluate(({ webContents }) => {
        const pdf = webContents.getAllWebContents().find((w) => w.getURL().endsWith('/guide.pdf'))!;
        pdf.on('found-in-page', (_e, result) => ((globalThis as { found?: number }).found = result.matches));
      });
      await pill.click();
      await expect.poll(() => app.evaluate(() => (globalThis as { found?: number }).found ?? 0)).toBe(1);
      // At rest: the pointer off the pill and the meter, the viewer done scrolling to the match.
      await shell.mouse.move(120, 400);
      await new Promise((r) => setTimeout(r, 600));
      const viewer = app.windows().find((p) => p.url().endsWith('/guide.pdf'))!;
      mkdirSync(capturesDir, { recursive: true });
      const name = (step: string) => resolve(capturesDir, `assistant-${process.platform}-${process.arch}-${appearance}-${step}.png`);
      writeFileSync(name('4-pdf-citation-and-context'), await windowPicture(app, shell, viewer));
      // Close up: the header's meter and the reply's "1 · p. 2", twice as large.
      const box = (await panel.boundingBox())!;
      const reply = (await panel.getByText(/Triads sound bright\./).boundingBox())!;
      const crop = { x: box.x, y: box.y, width: box.width, height: reply.y + reply.height + 16 - box.y };
      writeFileSync(name('5-context-meter-and-citation-closeup'), await windowPicture(app, shell, viewer, { crop, zoom: 2 }));
    } finally {
      await app.close();
    }
  });
}

for (const appearance of ['light', 'dark'] as const) {
  test(`Assistant: captures the panel in ${appearance} for design QA`, async () => {
    const app = await launch(fresh(), '/article', { CHORD_APPEARANCE: appearance });
    try {
      const shell = await shellOf(app);
      await expect.poll(() => shell.evaluate(() => document.documentElement.dataset['appearance'])).toBe(appearance);
      const panel = await openAssistant(shell);
      const capture = async (step: string) => {
        await shell.evaluate(() => document.fonts.ready);
        // The panel slides in (DESIGN.md §6.5): captured once it has landed.
        let last = '';
        await expect.poll(async () => (last === (last = JSON.stringify(await panel.boundingBox())) ? 'still' : 'moving'), { intervals: [100] }).toBe('still');
        await shell.screenshot({ path: resolve(capturesDir, `assistant-${process.platform}-${process.arch}-${appearance}-${step}.png`) });
      };
      await expect(panel.getByText('Chat about your pages.')).toBeVisible();
      await capture('1-setup');
      await panel.getByRole('button', { name: 'Use this' }).first().click();
      await expect(panel.getByRole('button', { name: 'Got it' })).toBeVisible();
      await capture('2-first-use');
      await panel.getByRole('button', { name: 'Got it' }).click();
      await send(panel, 'Summarize this page');
      await expect(panel.getByText('Here is the gist.')).toBeVisible();
      await send(panel, 'list my tabs');
      await expect(panel.getByRole('group', { name: 'Asking permission' })).toBeVisible();
      await capture('3-conversation');
    } finally {
      await app.close();
    }
  });
}

/**
 * #939: a tab the assistant is acting in, closed by you (Chord's close) while its step is under way: nothing its page
 * sends as it goes reaches the site, from its own document or its frames in other processes, whatever the page does as
 * it goes. One row per kind of page; how the close ended (gracefully: every frame let go of by main's own empty pages;
 * or its processes ended) as the row expects. A request on the tab's session after it's gone marks when to look. Linux
 * container or CI.
 */
const CLOSES: { name: string; graceful: boolean | null; quit?: true; private?: true; host: (o: { frame: (path: string, site?: number) => string; sends: (tag: string) => string }) => { html: string; headers?: Record<string, string> } }[] = [
  { name: 'a frame of another site', graceful: true, host: ({ frame, sends }) => ({ html: `${frame('/frame?frame')}<script>${sends('host')}</script>` }) },
  {
    name: 'frames three deep, of three sites',
    graceful: true,
    host: ({ frame, sends }) => ({ html: `${frame('/nest?d=1', 1)}<script>${sends('host')}</script>` }),
  },
  {
    name: 'a page that requires its frames to opt in (COEP)',
    graceful: true,
    host: ({ frame, sends }) => ({ html: `${frame('/frame?frame')}<script>${sends('host')}</script>`, headers: { 'cross-origin-embedder-policy': 'require-corp' } }),
  },
  {
    name: 'a sandboxed frame of no origin',
    graceful: null,
    host: ({ frame, sends }) => ({ html: `${frame('/frame?frame')}<iframe sandbox="allow-scripts" srcdoc="<script>${sends('sandboxed').replaceAll('"', '&quot;')}</script>"></iframe><script>${sends('host')}</script>` }),
  },
  {
    name: 'a page that asks before it’s left',
    graceful: true,
    host: ({ frame, sends }) => ({ html: `${frame('/frame?frame')}<script>${sends('host')}; addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = 'stay'; });</script>` }),
  },
  {
    name: 'a page that opens a window and starts a download as it goes',
    graceful: true,
    host: ({ frame, sends }) => ({
      html: `${frame('/frame?frame')}<a id=dl href="/file" download>file</a><script>${sends('host')}; addEventListener('pagehide', () => { window.open('/opened'); document.getElementById('dl').click(); });</script>`,
    }),
  },
  {
    name: 'a page that moves its frame as it’s hidden',
    // Its move is a load, which gets the hold's empty answer (let go of gracefully, measured in the container); either ending will do.
    graceful: null,
    host: ({ frame, sends }) => ({
      html: `${frame('/frame?frame')}<script>${sends('host')}; addEventListener('visibilitychange', () => { document.querySelector('iframe').src = '${'${THIRD}'}/frame?third'; });</script>`,
    }),
  },
  {
    name: 'a frame of another site, with ad blocking on in its session and a private window open',
    graceful: true,
    private: true,
    host: ({ frame, sends }) => ({ html: `${frame('/frame?frame')}<script>${sends('host')}</script>` }),
  },
  {
    name: 'at quit: a frame of another site',
    graceful: null,
    quit: true,
    host: ({ frame, sends }) => ({ html: `${frame('/frame?frame')}<script>${sends('host')}</script>` }),
  },
  {
    name: 'at quit: a page that keeps busy as it goes, past quit’s own cap',
    graceful: null,
    quit: true,
    host: ({ frame, sends }) => ({ html: `${frame('/frame?frame')}<script>${sends('host')}; addEventListener('pagehide', () => { const end = performance.now() + 4000; while (performance.now() < end); });</script>` }),
  },
  {
    name: 'a page that keeps busy as it goes',
    graceful: false,
    host: ({ frame, sends }) => ({ html: `${frame('/frame?frame')}<script>${sends('host')}; addEventListener('pagehide', () => { const end = performance.now() + 4000; while (performance.now() < end); });</script>` }),
  },
];
for (const kind of CLOSES) {
  test(`the assistant acting: closing its tab sends nothing from the page as it goes: ${kind.name} (#939)`, async () => {
    test.setTimeout(240_000);
    test.skip(!process.env['CI'] && !process.env['CHORD_E2E_DISPLAY'], 'Linux container or CI');
    const arrived: string[] = [];
    let port = 0;
    // Sites by number, each its own site and process: 0 is the tab's own (localhost), 1 is 127.0.0.1, and the rest are
    // names under localhost (macOS answers only 127.0.0.1 of 127/8; Chromium sends *.localhost there itself).
    const at = (site: number) => (site === 0 ? `http://localhost:${port}` : site === 1 ? `http://127.0.0.1:${port}` : `http://s${site}.localhost:${port}`);
    const sends = (tag: string) =>
      `addEventListener('pagehide', () => { fetch('/sent?${tag}-pagehide', { method: 'POST', body: 'x', keepalive: true }).catch(() => {}); navigator.sendBeacon('/sent?${tag}-beacon', 'x'); });` +
      `addEventListener('visibilitychange', () => void navigator.sendBeacon('/sent?${tag}-hidden', 'x'));` +
      `addEventListener('unload', () => void navigator.sendBeacon('/sent?${tag}-unload', 'x'));`;
    const frame = (path: string, site = 1) => `<iframe src="${at(site)}${path}"></iframe>`;
    const corp = { 'cross-origin-resource-policy': 'cross-origin', 'cross-origin-embedder-policy': 'require-corp' };
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      // Anything but the page's own loads counts: what it sends, and a window or a download it starts.
      if (req.method === 'POST' || url.pathname === '/opened' || url.pathname === '/file') {
        arrived.push(`${url.pathname}${url.search}`);
        req.resume();
        res.writeHead(200, { 'access-control-allow-origin': '*', ...corp });
        return void res.end('ok');
      }
      const html = (body: string, headers: Record<string, string> = {}) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...corp, ...headers });
        res.end(body);
      };
      if (url.pathname === '/frame') return html(`<p>frame</p><script>${sends(url.search.slice(1))}</script>`);
      // Three deep: site 1 holds site 2, which holds a frame of the tab's own site.
      if (url.pathname === '/nest') {
        const d = Number(url.searchParams.get('d'));
        return html(`<p>d${d}</p>${d < 3 ? frame(`/nest?d=${d + 1}`, d === 1 ? 2 : 0) : ''}<script>${sends(`d${d}`)}</script>`);
      }
      const { html: body, headers } = kind.host({ frame, sends });
      html(`<title>Host</title><main><button>Plain</button></main>${body.replace('${THIRD}', at(3))}`, headers);
    });
    await new Promise<void>((done) => server.listen(0, '0.0.0.0', done));
    port = (server.address() as AddressInfo).port;
    const O = at(0);
    const setup = fresh();
    let app = await launch(setup, '/', { CHORD_HOME_URL: `${O}/host`, CHORD_E2E_HOOKS: '1' });
    try {
      const shell = await shellOf(app);
      const panel = await openAssistant(shell);
      await setUp(panel);
      type Hooks = { sendHold(id: number): { held: boolean | null }; leasedCloses(): { graceful: boolean; killed: number }[] };
      // By its id once found: as it goes, its address changes (main's own blank page).
      const host = (what: 'alive' | 'held' | 'loaded') =>
        app.evaluate(({ webContents }, [url, what]) => {
          const g = globalThis as Record<string, unknown>;
          const page = typeof g['hostId'] === 'number' ? webContents.fromId(g['hostId']) : webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === url);
          if (!page || page.isDestroyed()) return false;
          g['hostId'] = page.id;
          // Its session kept, for the request after it's gone.
          (globalThis as Record<string, unknown>)['hostSession'] = page.session;
          if (what === 'loaded') return !page.isLoading() && page.mainFrame.framesInSubtree.length > 1;
          return what === 'alive' || ((globalThis as Record<string, unknown>)['chordTestHooks'] as Hooks).sendHold(page.id).held === true;
        }, [`${O}/host`, what] as const);
      await expect.poll(() => host('loaded'), { timeout: 20_000 }).toBe(true);
      if (kind.private) {
        // Ad blocking's rules applied in the tab's session (its own request listeners there), and a private window beside.
        type AdHooks = { adBlocking(): { profiles: Record<string, { applied: boolean }> } };
        await expect.poll(() => app.evaluate(() => ((globalThis as Record<string, unknown>)['chordTestHooks'] as AdHooks).adBlocking().profiles['default']?.applied), { timeout: 30_000 }).toBe(true);
        await runAction(shell, 'window.newPrivate');
        await expect.poll(() => app.windows().filter((p) => p.url().includes('shell')).length, { timeout: 20_000 }).toBeGreaterThan(1);
      }
      // A step that stays under way a while: its click, then a wait.
      await send(panel, `Act: ${JSON.stringify([{ tool: 'snapshot', args: { find: 'Plain' } }, { tool: 'click', name: 'Plain' }, { sleep: 8000 }])}`);
      await expect
        .poll(
          async () => {
            const allow = panel.getByRole('group', { name: /^Let the assistant click and type on / }).last().getByRole('button', { name: 'Allow for this chat' });
            if (await allow.isVisible().catch(() => false)) await allow.click({ timeout: 2000 }).catch(() => undefined);
            return host('held');
          },
          { timeout: 60_000 },
        )
        .toBe(true);
      if (kind.quit) {
        // You quit Chord as the step goes on: nothing is sent once it's gone, and the tab comes back next time.
        const child = app.process();
        const ended = new Promise<void>((done) => child.once('exit', () => done()));
        await app.evaluate(({ app: electronApp }) => void setTimeout(() => electronApp.quit(), 0));
        await ended;
        // What it left on its sockets read first: two requests of the test's own, one after the other.
        for (let i = 0; i < 2; i++) await (await fetch(`${O}/drain`)).text();
        expect(arrived).toEqual([]);
        app = await launch(setup, '/', { CHORD_HOME_URL: `${O}/blank` });
        await expect.poll(() => app.evaluate(({ webContents }, url) => webContents.getAllWebContents().some((w) => w.getURL() === url), `${O}/host`), { timeout: 20_000 }).toBe(true);
        return;
      }
      // You close it as the step goes on.
      await runAction(shell, 'tab.close');
      await expect.poll(() => host('alive'), { timeout: 15_000 }).toBe(false);
      await app.evaluate(async (_e, url) => void (await ((globalThis as Record<string, unknown>)['hostSession'] as Electron.Session).fetch(url, { method: 'POST', body: 'x' })), `${O}/after`);
      await expect.poll(() => arrived.includes('/after'), { timeout: 10_000 }).toBe(true);
      expect(arrived).toEqual(['/after']);
      const ended = await app.evaluate(() => ((globalThis as Record<string, unknown>)['chordTestHooks'] as Hooks).leasedCloses().at(-1));
      expect(ended).toBeDefined();
      if (kind.graceful !== null) expect(ended!.graceful).toBe(kind.graceful);
      // Ended by the kill: its processes were.
      if (kind.graceful === false) expect(ended!.killed).toBeGreaterThan(0);
      // No card asked whether to leave it.
      await expect(shell.getByRole('button', { name: 'Leave' })).toHaveCount(0);
    } finally {
      await app.close();
      server.close();
      rmSync(setup.profile, { recursive: true, force: true });
      rmSync(setup.config, { recursive: true, force: true });
    }
  });
}

/**
 * #939: a window of the tab's group (a popup of another site, with a frame of a third), closed by you while the
 * assistant's step is under way in the tab: nothing it sends as it goes reaches the site. A request on its session
 * after it's gone marks when to look. (A window of the same site in the group can't come up here: the assistant's step
 * is refused while one is open, #607.) Linux container or CI.
 */
test('the assistant acting: closing a popup of its tab’s group sends nothing from it as it goes (#939)', async () => {
  test.setTimeout(240_000);
  test.skip(!process.env['CI'] && !process.env['CHORD_E2E_DISPLAY'], 'Linux container or CI');
  const arrived: string[] = [];
  let port = 0;
  // As above: 127.0.0.1 for site 1, names under localhost for the rest (macOS answers only 127.0.0.1 of 127/8).
  const at = (site: number) => (site === 0 ? `http://localhost:${port}` : site === 1 ? `http://127.0.0.1:${port}` : `http://s${site}.localhost:${port}`);
  const sends = (tag: string) =>
    `addEventListener('pagehide', () => { fetch('/sent?${tag}-pagehide', { method: 'POST', body: 'x', keepalive: true }).catch(() => {}); navigator.sendBeacon('/sent?${tag}-beacon', 'x'); });` +
    `addEventListener('visibilitychange', () => void navigator.sendBeacon('/sent?${tag}-hidden', 'x'));` +
    `addEventListener('unload', () => void navigator.sendBeacon('/sent?${tag}-unload', 'x'));`;
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (req.method === 'POST') {
      arrived.push(`${url.pathname}${url.search}`);
      req.resume();
      res.writeHead(200, { 'access-control-allow-origin': '*' });
      return void res.end('ok');
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    if (url.pathname === '/kid') return void res.end(`<title>Kid</title><p>kid</p><iframe src="${at(2)}/frame"></iframe><script>${sends('kid')}</script>`);
    if (url.pathname === '/frame') return void res.end(`<p>frame</p><script>${sends('kid-frame')}</script>`);
    res.end(`<title>Host</title><main><button>Plain</button></main>`);
  });
  await new Promise<void>((done) => server.listen(0, '0.0.0.0', done));
  port = (server.address() as AddressInfo).port;
  const O = at(0);
  const setup = fresh();
  const app = await launch(setup, '/', { CHORD_HOME_URL: `${O}/host`, CHORD_E2E_HOOKS: '1' });
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await setUp(panel);
    type Hooks = { sendHold(id: number): { held: boolean | null }; leasedCloses(): { graceful: boolean; killed: number }[] };
    const page = (part: string, what: 'alive' | 'held' | 'loaded') =>
      app.evaluate(({ webContents }, [p, what]) => {
        // By its id once found: as it goes, its address changes (main's own blank page).
        const g = globalThis as Record<string, unknown>;
        const ids = (g['pageIds'] ??= {}) as Record<string, number>;
        const found = ids[p] !== undefined ? webContents.fromId(ids[p]) : webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL().endsWith(p));
        if (!found || found.isDestroyed()) return false;
        ids[p] = found.id;
        (globalThis as Record<string, unknown>)['kidSession'] = found.session;
        if (what === 'loaded') return !found.isLoading() && found.mainFrame.framesInSubtree.length > 1;
        return what === 'alive' || ((globalThis as Record<string, unknown>)['chordTestHooks'] as Hooks).sendHold(found.id).held === true;
      }, [part, what] as const);
    await expect.poll(() => page('/host', 'alive'), { timeout: 20_000 }).toBe(true);
    // Opened before the assistant acts: a window of the tab's group.
    await app.evaluate(({ webContents }, [host, kid]) => webContents.getAllWebContents().find((w) => w.getURL() === host)!.executeJavaScript(`window.kid = window.open('${kid}', 'kid', 'width=400,height=300'); 1`, true), [`${O}/host`, `${at(1)}/kid`] as const);
    await expect.poll(() => page('/kid', 'loaded'), { timeout: 20_000 }).toBe(true);
    await send(panel, `Act: ${JSON.stringify([{ tool: 'snapshot', args: { find: 'Plain' } }, { tool: 'click', name: 'Plain' }, { sleep: 8000 }])}`);
    await expect
      .poll(
        async () => {
          const allow = panel.getByRole('group', { name: /^Let the assistant click and type on / }).last().getByRole('button', { name: 'Allow for this chat' });
          if (await allow.isVisible().catch(() => false)) await allow.click({ timeout: 2000 }).catch(() => undefined);
          return page('/kid', 'held');
        },
        { timeout: 60_000 },
      )
      .toBe(true);
    // You close its window, as its close button does.
    await app.evaluate(({ BrowserWindow, webContents }, url) => BrowserWindow.fromWebContents(webContents.getAllWebContents().find((w) => w.getURL() === url)!)!.close(), `${at(1)}/kid`);
    await expect.poll(() => page('/kid', 'alive'), { timeout: 15_000 }).toBe(false);
    await app.evaluate(async (_e, url) => void (await ((globalThis as Record<string, unknown>)['kidSession'] as Electron.Session).fetch(url, { method: 'POST', body: 'x' })), `${O}/after`);
    await expect.poll(() => arrived.includes('/after'), { timeout: 10_000 }).toBe(true);
    expect(arrived).toEqual(['/after']);
    const ended = await app.evaluate(() => ((globalThis as Record<string, unknown>)['chordTestHooks'] as Hooks).leasedCloses().at(-1));
    expect(ended?.graceful).toBe(true);
  } finally {
    await app.close();
    server.close();
    rmSync(setup.profile, { recursive: true, force: true });
    rmSync(setup.config, { recursive: true, force: true });
  }
});

/**
 * #633: while the assistant acts in a tab, a page of its group that's closed with no beforeunload (a popup window its
 * opener closes, from another process; the tab itself, by a sandboxed frame's top.close()) sends nothing as it goes:
 * what its pagehide and unload send is held, and fails with the page. Linux container or CI.
 */
test('the assistant acting: a popup its opener closes, and a tab a sandboxed frame closes, send nothing as they go (#633)', async () => {
  test.setTimeout(240_000);
  test.skip(!process.env['CI'] && !process.env['CHORD_E2E_DISPLAY'], 'Linux container or CI');
  const arrived: string[] = [];
  let O = '';
  const sends = (tag: string) =>
    `addEventListener('pagehide', () => { fetch('/sent?${tag}-pagehide', { method: 'POST', body: 'x', keepalive: true }).catch(() => {}); navigator.sendBeacon('/sent?${tag}-beacon', 'x'); addEventListener('unload', () => void navigator.sendBeacon('/sent?${tag}-unload', 'x')); });`;
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (req.method === 'POST') {
      arrived.push(`${url.pathname}${url.search}`);
      req.resume();
      res.writeHead(200, { 'access-control-allow-origin': '*' });
      return void res.end('ok');
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    if (url.pathname === '/kid') return void res.end(`<title>Kid</title><p>kid</p><script>${sends('kid')}</script>`);
    res.end(
      `<title>Host</title><main><button onclick="window.kid && window.kid.close()">Close the popup</button>` +
        `<button onclick="document.getElementById('sb').contentWindow.postMessage('go', '*')">Close by the frame</button><button>Plain</button></main>` +
        `<iframe id=sb sandbox="allow-scripts allow-top-navigation" srcdoc="<script>addEventListener('message', () => top.close());</script>"></iframe>` +
        `<script>${sends('host')}</script>`,
    );
  });
  await new Promise<void>((done) => server.listen(0, '0.0.0.0', done));
  O = `http://localhost:${(server.address() as AddressInfo).port}`;
  const setup = fresh();
  const app = await launch(setup, '/', { CHORD_HOME_URL: `${O}/host` });
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await setUp(panel);
    const alive = (part: string) => app.evaluate(({ webContents }, p) => webContents.getAllWebContents().some((w) => !w.isDestroyed() && w.getURL().includes(p)), part);
    await expect.poll(() => alive(`${O}/host`), { timeout: 20_000 }).toBe(true);
    // A popup window of another site (another process), opened before the assistant acts: a window of the tab's group.
    await app.evaluate(({ webContents }, [host, kid]) => webContents.getAllWebContents().find((w) => w.getURL() === host)!.executeJavaScript(`window.kid = window.open('${kid}', 'kid', 'width=400,height=300'); 1`, true), [`${O}/host`, `${O.replace('localhost', '127.0.0.1')}/kid`] as const);
    await expect.poll(() => alive('/kid')).toBe(true);
    await shell.waitForTimeout(1000);
    const acted = () => {
      try {
        return readFileSync(join(setup.config, 'acting.jsonl'), 'utf8').trim().split('\n').length;
      } catch {
        return 0;
      }
    };
    const turn = async (button: string) => {
      const start = acted();
      await send(panel, `Act: ${JSON.stringify([{ tool: 'snapshot', args: { find: button } }, { tool: 'click', name: button }, { sleep: 2000 }])}`);
      await expect
        .poll(
          async () => {
            const allow = panel.getByRole('group', { name: /^Let the assistant click and type on / }).last().getByRole('button', { name: 'Allow for this chat' });
            if (await allow.isVisible().catch(() => false)) await allow.click({ timeout: 2000 }).catch(() => undefined);
            return acted() > start;
          },
          { timeout: 60_000 },
        )
        .toBe(true);
    };
    await turn('Close the popup');
    await expect.poll(() => alive('/kid'), { timeout: 10_000 }).toBe(false);
    await turn('Close by the frame');
    await expect.poll(() => alive(`${O}/host`), { timeout: 10_000 }).toBe(false);
    await shell.waitForTimeout(2000);
    expect(arrived).toEqual([]);
  } finally {
    await app.close();
    server.close();
    rmSync(setup.profile, { recursive: true, force: true });
    rmSync(setup.config, { recursive: true, force: true });
  }
});

/**
 * A file the assistant's click starts, by a link and by a form whose answer is one: asked about in the chat, only under
 * its pending name until you say, and gone if you don't. A form's data is asked about before it: nothing reaches the
 * site until you allow that, and then no file is saved until you allow it too. Linux container or CI.
 */
test('the assistant acting: a download its click starts is saved only once you allow it, and a form’s data is asked about first', async () => {
  test.setTimeout(180_000);
  test.skip(!process.env['CI'] && !process.env['CHORD_E2E_DISPLAY'], 'Linux container or CI');
  const posted: string[] = [];
  const file = (name: string) => ({ 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${name}"` });
  const server = createServer((req, res) => {
    if (req.method === 'POST') {
      posted.push(req.url ?? '');
      req.resume();
      res.writeHead(200, file('answer.zip'));
      return void res.end('PK answer');
    }
    if (req.url === '/linked') {
      res.writeHead(200, file('linked.zip'));
      return void res.end('PK linked');
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end('<title>Files</title><main><a href="/linked">Linked file</a> <button onclick="document.forms[0].submit()">Prepare file</button><form method=post action="/answer"><input type=hidden name=kind value=all></form></main>');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const setup = fresh();
  const downloads = join(setup.profile, 'downloads');
  mkdirSync(downloads);
  const app = await launch(setup, '/', { CHORD_HOME_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, CHORD_DOWNLOADS_DIR: downloads });
  try {
    const shell = await shellOf(app);
    const panel = await openAssistant(shell);
    await setUp(panel);
    const files = () => readdirSync(downloads).sort();
    const turns = () => {
      const log = join(setup.config, 'acting.jsonl');
      return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').length : 0;
    };
    const click = (name: string) => send(panel, `Act: ${JSON.stringify([{ tool: 'snapshot', args: { find: name } }, { tool: 'click', name, again: true }])}`);
    const siteCard = panel.getByRole('group', { name: /^Let the assistant click and type on / });
    const sendCard = panel.getByRole('group', { name: /^Send data to / });
    const saveCard = (name: string) => panel.getByRole('group', { name: new RegExp(`^Save ${name} from `) });
    /** Pressed once it can be; then the card is answered. One that doesn't come fails with what the clicks were told. */
    const answer = async (card: Locator, button: string) => {
      const log = join(setup.config, 'acting.jsonl');
      await card.waitFor({ timeout: 20_000 }).catch(() => {
        throw new Error(`no card for ${button}; its turns so far: ${existsSync(log) ? readFileSync(log, 'utf8') : 'none'}`);
      });
      await card.getByRole('button', { name: button, exact: true }).click();
      await expect(card).toHaveCount(0);
    };

    // A link: its file is kept from its name while you're asked, and gone when you don't.
    await click('Linked file');
    await answer(siteCard, 'Allow for this chat');
    await expect(saveCard('linked\\.zip')).toBeVisible({ timeout: 20_000 });
    await expect.poll(files).toEqual(['linked.zip.crdownload']);
    await answer(saveCard('linked\\.zip'), 'Don’t');
    await expect.poll(files).toEqual([]);
    await expect.poll(turns, { timeout: 20_000 }).toBe(1);
    // Allowed: it takes its name, whole.
    await click('Linked file');
    await answer(saveCard('linked\\.zip'), 'Allow');
    await expect.poll(files).toEqual(['linked.zip']);
    expect(readFileSync(join(downloads, 'linked.zip'), 'utf8')).toBe('PK linked');
    await expect.poll(turns, { timeout: 20_000 }).toBe(2);

    // A form: not sent while you're asked, nor once you don't, so there's no file to ask about.
    await click('Prepare file');
    await expect(sendCard).toBeVisible({ timeout: 20_000 });
    expect(posted).toEqual([]);
    await answer(sendCard, 'Don’t');
    await expect.poll(turns, { timeout: 20_000 }).toBe(3);
    expect(posted).toEqual([]);
    await expect(saveCard('answer\\.zip')).toHaveCount(0);
    expect(files()).toEqual(['linked.zip']);
    // Sent, once: allowing the data isn't allowing the file.
    for (const [say, left] of [['Don’t', ['linked.zip']], ['Allow', ['answer.zip', 'linked.zip']]] as const) {
      posted.length = 0;
      const before = turns();
      await click('Prepare file');
      await answer(sendCard, 'Allow');
      await expect(saveCard('answer\\.zip')).toBeVisible({ timeout: 20_000 });
      await expect.poll(files).toEqual(['answer.zip.crdownload', 'linked.zip']);
      await answer(saveCard('answer\\.zip'), say);
      await expect.poll(files).toEqual(left);
      await expect.poll(turns, { timeout: 20_000 }).toBe(before + 1);
      expect(posted).toEqual(['/answer']);
    }
    expect(readFileSync(join(downloads, 'answer.zip'), 'utf8')).toBe('PK answer');
  } finally {
    await app.close();
    server.close();
    rmSync(setup.profile, { recursive: true, force: true });
    rmSync(setup.config, { recursive: true, force: true });
  }
});
