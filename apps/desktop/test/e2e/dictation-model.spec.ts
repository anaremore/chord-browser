/**
 * The speech model's download (S21 slice 4; docs/decisions/S21-dictation/threat-checklist.md, D1 to D22), in the whole of Chord: the card, Settings, the real
 * request and worker. A made-up model of a few thousand bytes comes from a server on this computer, which writes down everything it's asked: nothing
 * here ever downloads a real one. The engine's worker is a script of ours, as in dictation.spec.ts.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DICTATION_MODEL_IDS } from '@chord/core';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { SMALL, SMALL_MODEL } from '../unit/small-speech-model';
import { appDir, capturesDir, closeSettings, fakeClaude, isSettings, isShell, launch, listenedFor, pageWhere, runAction, windowsHaveKeys } from './a11y-kit';
import { failOnMainErrors } from './main-errors';

failOnMainErrors();

const WORKER = `postMessage('up'); addEventListener('message', (e) => { const port = e.ports[0]; port.onmessage = ({ data }) => data.forget || port.postMessage(data.samples ? { says: 'tokens', session: data.session, piece: data.piece, tokens: Uint16Array.from(data.piece === 0 ? [0, 1] : []), speech: true } : { says: 'ready' }); }, { once: true });`;

let root: string;
let app: ElectronApplication;
let shell: Page;
let panel: Locator;
let server: Server;
let port: number;
/** Every request that reached the server: the first is the file's address, then where it was sent on to. */
let asked: { url: string; headers: IncomingMessage['headers'] }[];
/** How many of them are still open. */
let opened: number;
/** Sends no more than this much of the encoder, and keeps the line open; null sends all. */
let holds: number | null;
/** Sends what it held back. */
let go: () => void;

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'chord-speech-'));
  mkdirSync(join(root, 'config'));
  asked = [];
  opened = 0;
  holds = null;
  server = createServer((request, response) => {
    // Through a proxy the whole address is asked for.
    const path = new URL(request.url!, 'http://speech.test').pathname;
    asked.push({ url: request.url!, headers: request.headers });
    opened++;
    response.once('close', () => opened--);
    // As Hugging Face does: sent on, with a cookie.
    if (!path.startsWith('/at/')) return void response.writeHead(302, { location: `/at${path}`, 'set-cookie': 'who=you; Path=/' }).end();
    const name = path.slice(4);
    const file = SMALL.published[name]!;
    const from = Number(/bytes=(\d+)-/.exec(request.headers.range ?? '')?.[1] ?? 0);
    response.writeHead(from > 0 ? 206 : 200, { 'content-length': file.length - from, 'set-cookie': 'who=you; Path=/', ...(from > 0 && { 'content-range': `bytes ${from}-${file.length - 1}/${file.length}` }) });
    if (holds === null || name !== 'encoder.int8.onnx') response.end(file.subarray(from));
    // (Nothing more than it has: then not even its headers are sent.)
    else if (from < holds) {
      const at = holds;
      response.write(file.subarray(from, at));
      go = () => void response.end(file.subarray(at));
    }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  port = (server.address() as AddressInfo).port;
});
test.afterEach(async () => {
  await app.close().catch(() => undefined);
  server.closeAllConnections();
  server.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const models = () => join(root, 'models');
const folder = (kind: 'live' | 'after') => join(models(), DICTATION_MODEL_IDS[kind]);
const origin = () => `http://speech.test:${port}`;

async function open({ languages = ['en-US'] }: { languages?: string[] } = {}): Promise<void> {
  const engine = join(root, 'main/dictation-engine');
  if (!existsSync(engine)) {
    cpSync(join(appDir, 'out/main/dictation-engine'), engine, { recursive: true });
    mkdirSync(join(root, 'preload'));
    cpSync(join(appDir, 'out/preload/dictation-port.cjs'), join(root, 'preload/dictation-port.cjs'));
    writeFileSync(join(engine, 'engine.js'), WORKER);
  }
  const entry = (kind: 'live' | 'after') => ({ ...SMALL_MODEL, id: DICTATION_MODEL_IDS[kind], live: kind === 'live' });
  const first = !existsSync(join(root, 'profile'));
  app = await launch(
    {
      CHORD_HOME_URL: 'data:text/html,<title>Home</title>',
      CHORD_ASSISTANT_CLAUDE: fakeClaude,
      CHORD_ASSISTANT_CODEX: join(root, 'no-codex'),
      CLAUDE_CONFIG_DIR: join(root, 'config'),
      CHORD_SPEECH_MODELS: models(),
      CHORD_SPEECH_TEST: JSON.stringify({ origin: origin(), models: { live: entry('live'), after: entry('after') } }),
      CHORD_DICTATION_ENGINE: engine,
    },
    { profile: join(root, 'profile'), args: ['--use-fake-device-for-media-stream', '--host-resolver-rules=MAP speech.test 127.0.0.1'] },
  );
  await app.evaluate(({ app: chord }, list) => void (chord.getPreferredSystemLanguages = () => list), languages);
  if (process.platform !== 'linux') await app.evaluate(({ systemPreferences }) => void (systemPreferences.getMediaAccessStatus = () => 'granted'));
  shell = await pageWhere(app, isShell);
  await windowsHaveKeys(app);
  panel = shell.getByRole('complementary', { name: 'Assistant' });
  // (Whether it's open again after a launch isn't what's looked at here.)
  await shell.waitForTimeout(first ? 0 : 1000);
  if (!(await panel.isVisible())) await runAction(shell, 'assistant.toggle');
  await expect(panel).toBeVisible();
  if (first) {
    await panel.getByRole('button', { name: 'Use this' }).first().click();
    await panel.getByRole('button', { name: 'Got it' }).click();
  }
}

const calm = () => shell.waitForTimeout(600);
/** A real click, the way main hears yours: Playwright's own never reaches main. */
async function click(button: Locator, where: 'shell' | 'settings' = 'shell'): Promise<void> {
  // Not in the half second after the last press (still.ts; dictation-presses.spec.ts has what comes then).
  await calm();
  await expect(button).not.toHaveAttribute('aria-disabled', 'true');
  // Where it stays: the card grows and shrinks as it changes.
  await button.click({ trial: true });
  const at = (await button.boundingBox())!;
  await app.evaluate(
    ({ webContents }, [p, w]) => {
      const page = webContents.getAllWebContents().find((c) => c.getURL().includes(w))!;
      page.focus();
      for (const type of ['mouseDown', 'mouseUp'] as const) page.sendInputEvent({ type, ...p, button: 'left', clickCount: 1 });
    },
    [{ x: Math.round(at.x + at.width / 2), y: Math.round(at.y + at.height / 2) }, where] as const,
  );
}
const microphone = () => panel.getByRole('button', { name: 'Dictate' });
/** On a busy computer its files take longer to come, be checked and be named than five seconds. */
const FETCHED = { timeout: 30_000 };
const card = (name: string) => panel.getByRole('group', { name });
/** Which of the two this computer is offered: the runners differ. */
const offered = async (): Promise<'live' | 'after'> => {
  await expect(card('Talk instead of typing')).toBeVisible();
  return (await card('Talk instead of typing').getByText('Your words show as you talk').count()) > 0 ? 'live' : 'after';
};

test('the card says what comes from where, nothing is asked for before Download, and then the microphone works', async () => {
  await open();
  await click(microphone());
  const ask = card('Talk instead of typing');
  await expect(ask).toContainText('download from Hugging Face, once. Your disk needs 1.6 GB free for it.');
  await expect(ask).toContainText('your voice never leaves it');
  const kind = await offered();
  await expect(ask.getByRole('button', { name: 'NVIDIA’s license' })).toHaveCount(kind === 'live' ? 1 : 0);
  await expect(panel.getByRole('textbox', { name: 'Message' })).toBeFocused();
  await ask.screenshot({ path: join(capturesDir, 'dictation-card.png') });
  // Not now, and the box has the keyboard again.
  await click(ask.getByRole('button', { name: 'Not now' }));
  await expect(ask).toHaveCount(0);
  await expect(panel.getByRole('textbox', { name: 'Message' })).toBeFocused();
  await click(microphone());
  // Your press opened the card, and is used up: a script in the shell right after it downloads nothing.
  const script = () => app.evaluate(({ webContents }, k) => webContents.getAllWebContents().find((c) => c.getURL().includes('shell'))!.executeJavaScript(`chord.dictation.models.act('${k}', 'download')`, false) as Promise<boolean>, kind);
  expect(await script()).toBe(false);
  // Nor with no press of yours in the last five seconds: nothing. (Playwright's own calls count as presses.)
  await new Promise((done) => setTimeout(done, 5500));
  expect(await script()).toBe(false);
  await expect(ask).toBeVisible();
  expect([asked, existsSync(models())]).toEqual([[], false]);

  await click(ask.getByRole('button', { name: 'Download' }));
  await expect(card('Talk instead of typing')).toHaveCount(0);
  await expect.poll(() => readdirSync(models()), FETCHED).toEqual([DICTATION_MODEL_IDS[kind]]);
  for (const [name, bytes] of Object.entries(SMALL.files)) expect(readFileSync(join(folder(kind), name)).equals(bytes), name).toBe(true);
  // Each file's address, then where it was sent on to, and nothing in any of them says who's asking.
  expect(asked.map(({ url }) => url)).toEqual(Object.keys(SMALL.published).flatMap((name) => [`/${name}`, `/at/${name}`]));
  const pageHeaders = new Set(['host', 'connection', 'user-agent', 'accept-encoding', 'accept-language', 'accept', 'pragma', 'cache-control', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest', 'priority']);
  for (const { headers } of asked) {
    expect(Object.keys(headers).filter((name) => !pageHeaders.has(name))).toEqual([]);
    expect(headers['user-agent']).not.toContain('Chord');
    expect(headers['user-agent']).not.toContain('Electron');
  }

  await click(microphone());
  // Some of it heard.
  await listenedFor(app, panel, 1);
  await click(panel.getByRole('button', { name: 'Done dictating' }));
  await expect(panel.getByRole('textbox', { name: 'Message' })).toHaveValue('hello there');
  // Its folder is deleted by hand while Chord is open: the microphone asks again, and it can be had again.
  rmSync(folder(kind), { recursive: true });
  await click(microphone());
  await click(ask.getByRole('button', { name: 'Download' }));
  await expect.poll(() => existsSync(join(folder(kind), 'tokens.txt')), FETCHED).toBe(true);
});

test('it stops as Chord quits, asks nobody at the next launch, and Continue goes on from there; Cancel leaves nothing', async () => {
  holds = 20_000;
  await open();
  await click(microphone());
  const kind = await offered();
  await click(card('Talk instead of typing').getByRole('button', { name: 'Download' }));
  await expect(card('Getting the speech model').getByRole('progressbar')).toBeVisible();
  // The button you pressed is gone: the keys are with the card, and not with the one in its place.
  await expect(card('Getting the speech model')).toBeFocused();
  const half = join(models(), `${DICTATION_MODEL_IDS[kind]}.part`, 'encoder.int8.onnx');
  await expect.poll(() => existsSync(half) && readFileSync(half).length).toBe(20_000);
  const began = Date.now();
  await app.close();
  expect(Date.now() - began).toBeLessThan(10_000);
  expect(readFileSync(half)).toHaveLength(20_000);
  asked = [];
  await open();
  await shell.waitForTimeout(1000);
  expect(asked).toEqual([]);
  await click(microphone());
  const stopped = card('The download stopped');
  await expect(stopped).toContainText('and picks up from there');
  await stopped.screenshot({ path: join(capturesDir, 'dictation-card-stopped.png') });
  await click(stopped.getByRole('button', { name: 'Continue' }));
  await expect.poll(() => asked.map(({ headers }) => headers.range)).toEqual(['bytes=20000-', 'bytes=20000-']);
  // (It moves as the card changes, and takes no press.)
  await calm();
  await card('Getting the speech model').getByRole('button', { name: 'Cancel' }).click();
  await expect(card('Talk instead of typing')).toBeVisible();
  expect(readdirSync(models())).toEqual([]);
  // The request is over too.
  await expect.poll(() => opened).toBe(0);
  // And once more, all of it, with the keys somewhere else meanwhile: they stay there as it's done.
  holds = 20_000;
  await click(card('Talk instead of typing').getByRole('button', { name: 'Download' }));
  await expect.poll(() => existsSync(half) && readFileSync(half).length).toBe(20_000);
  const elsewhere = panel.getByRole('button', { name: 'Close assistant' });
  await elsewhere.focus();
  go();
  await expect.poll(() => readdirSync(models()), FETCHED).toEqual([DICTATION_MODEL_IDS[kind]]);
  await expect(card('Getting the speech model')).toHaveCount(0);
  await expect(elsewhere).toBeFocused();
});

test('the keyboard stays in the box: what you type after the shortcut is yours, and no key held down downloads anything', async () => {
  await open();
  const box = panel.getByRole('textbox', { name: 'Message' });
  const press = (key: string) => shell.keyboard.press(key);
  const ask = card('Talk instead of typing');
  await box.fill('Dear');
  await press('Control+Shift+KeyD');
  await expect(ask).toBeVisible();
  await shell.waitForTimeout(700);
  await shell.keyboard.type(' you, ');
  await expect(box).toHaveValue('Dear you, ');
  // Esc puts it away, and what you typed stays.
  await press('Escape');
  await expect(ask).toHaveCount(0);
  // Enter on the microphone, held: the first press opens it, and that's all.
  await calm();
  await microphone().focus();
  await shell.keyboard.down('Enter');
  await expect(ask).toBeVisible();
  for (let i = 0; i < 20; i++) {
    await shell.keyboard.down('Enter');
    await shell.waitForTimeout(50);
  }
  await shell.keyboard.up('Enter');
  await expect(microphone()).toBeFocused();
  // Once more: to the card, where Enter is nobody's yet.
  await calm();
  await press('Enter');
  await expect(ask).toBeFocused();
  await press('Enter');
  await expect(ask).toBeVisible();
  expect(asked).toEqual([]);
  // From the box, the first Tab goes to the card; its buttons come after it.
  await calm();
  await ask.getByRole('button', { name: 'Not now' }).click();
  await expect(box).toBeFocused();
  await press('Control+Shift+KeyD');
  await expect(ask).toBeVisible();
  await press('Tab');
  await expect(ask).toBeFocused();
  await ask.getByRole('button', { name: 'Download' }).focus();
  holds = 20_000;
  await calm();
  await shell.keyboard.down('Enter');
  for (let i = 0; i < 5; i++) await shell.keyboard.down('Enter');
  await shell.keyboard.up('Enter');
  const getting = card('Getting the speech model');
  await expect(getting).toBeVisible();
  // ✕ puts it away, it goes on, and the microphone shows it again.
  await calm();
  await getting.getByRole('button', { name: 'Close' }).click();
  await expect(getting).toHaveCount(0);
  await expect(box).toBeFocused();
  await click(microphone());
  await expect(getting).toBeVisible();
  expect(asked.length).toBeGreaterThan(0);
  await calm();
  await getting.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toBeVisible();
});

test('the card is the one that’s being got, also when that’s the other; in a low window the box stays whole', async () => {
  await open();
  await runAction(shell, 'app.settings');
  const settings = await pageWhere(app, isSettings);
  await settings.getByRole('navigation').getByText('Assistant', { exact: true }).click();
  await settings.getByRole('radio', { name: 'Shows words as you talk' }).click();
  holds = 20_000;
  // Wherever NVIDIA's can be fetched, what that accepts is there.
  const way = settings.locator('[role="radiogroup"] > div').filter({ has: settings.getByRole('radio', { name: 'Shows words as you talk' }) });
  const agree = way.getByText('By downloading it you accept');
  await way.getByRole('button', { name: /^Download/ }).scrollIntoViewIfNeeded();
  await expect(agree).toBeVisible();
  await click(way.getByRole('button', { name: /^Download/ }), 'settings');
  await expect(way.getByRole('progressbar')).toBeVisible();
  await expect.poll(() => asked.length).toBe(2);
  await settings.getByRole('switch', { name: 'Dictate messages' }).click();
  await settings.getByRole('switch', { name: 'Dictate messages' }).click();
  await expect(way.getByRole('button', { name: /^Continue/ })).toBeVisible();
  await expect(agree).toBeVisible();
  await calm();
  await way.getByRole('button', { name: /^Remove it/ }).click();
  const button = (label: string) => settings.getByRole('button', { name: `${label}: Writes when you stop` });
  await button('Download').scrollIntoViewIfNeeded();
  await click(button('Download'), 'settings');
  await expect(button('Cancel')).toBeVisible();
  // The assistant off: nothing to download for, and it says why.
  await settings.getByRole('switch', { name: 'Show the assistant' }).click();
  await expect(settings.getByRole('button', { name: 'Download: Shows words as you talk' })).toBeDisabled();
  await expect(settings.getByText('Turn on the assistant to download it.').first()).toBeVisible();
  await settings.getByRole('switch', { name: 'Show the assistant' }).click();
  await button('Continue').scrollIntoViewIfNeeded();
  await click(button('Continue'), 'settings');
  await expect(button('Cancel')).toBeVisible();
  await closeSettings(app);
  await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]!.setContentSize(1000, 480));
  if (!(await panel.isVisible())) await runAction(shell, 'assistant.toggle');
  await click(microphone());
  await expect(card('Getting the speech model')).toContainText('of 670 MB');
  await calm();
  await card('Getting the speech model').getByRole('button', { name: 'Cancel' }).click();
  const ask = card('Talk instead of typing');
  // The one you chose. Another one chosen in Settings meanwhile is the card's too.
  await expect(ask).toContainText('Your words show as you talk');
  await runAction(shell, 'app.settings');
  const choices = await pageWhere(app, isSettings);
  await choices.getByRole('navigation').getByText('Assistant', { exact: true }).click();
  for (const [way, words] of [['Writes when you stop', 'when you stop talking'], ['Shows words as you talk', 'Your words show as you talk']] as const) {
    await choices.getByRole('radio', { name: way }).click();
    await expect(ask).toContainText(words);
  }
  await closeSettings(app);
  /** The box is whole, and over it the card has *Download* with what it accepts and how much it is, all of them in sight. */
  const fits = async () => {
    const at = async (what: Locator) => (await what.boundingBox())!;
    const [whole, own, box] = [await at(panel), await at(ask), await at(panel.getByRole('textbox', { name: 'Message' }))];
    expect(box.y + box.height).toBeLessThanOrEqual(whole.y + whole.height);
    expect(own.y + own.height).toBeLessThanOrEqual(box.y);
    for (const part of [ask.getByRole('button', { name: 'Download' }), ask.getByRole('button', { name: 'NVIDIA’s license' }), ask.getByText('660 MB download.')]) {
      await expect(part).toBeVisible();
      const { y, height } = await at(part);
      expect([y >= own.y, y + height <= own.y + own.height]).toEqual([true, true]);
    }
  };
  await fits();
  // And with the interface at 150%.
  await runAction(shell, 'app.settings');
  const sized = await pageWhere(app, isSettings);
  await sized.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Appearance' }).click();
  await sized.getByRole('radio', { name: '150%' }).click();
  await closeSettings(app);
  await app.evaluate(({ BaseWindow }) => {
    const [w] = BaseWindow.getAllWindows();
    w!.setMinimumSize(400, 300);
    w!.setContentSize(1200, 620);
  });
  await expect.poll(async () => (await panel.boundingBox())!.height).toBeLessThan(420);
  if (!(await ask.isVisible())) await click(microphone());
  await ask.screenshot({ path: join(capturesDir, 'dictation-card-150.png') });
  await fits();
});

test('Settings: each model by itself, one download at a time, the one you asked for is used, and off takes the microphone away', async () => {
  await open();
  await runAction(shell, 'app.settings');
  const settings = await pageWhere(app, isSettings);
  await settings.getByRole('navigation').getByText('Assistant', { exact: true }).click();
  const ways = settings.getByRole('radiogroup', { name: 'How it writes' });
  const button = (label: string, way: string) => ways.getByRole('button', { name: `${label}: ${way}` });
  const [LIVE, AFTER] = ['Shows words as you talk', 'Writes when you stop'];
  await expect(ways).toContainText('By downloading it you accept NVIDIA’s license');
  expect(asked).toEqual([]);
  holds = 20_000;
  await button('Download', AFTER).scrollIntoViewIfNeeded();
  await click(button('Download', AFTER), 'settings');
  await expect(button('Cancel', AFTER)).toBeFocused();
  await expect(button('Download', LIVE)).toBeDisabled();
  await ways.screenshot({ path: join(capturesDir, 'dictation-settings.png') });
  await click(button('Cancel', AFTER), 'settings');
  holds = null;
  await click(button('Download', AFTER), 'settings');
  await expect(button('Remove', AFTER)).toBeVisible();
  await expect(ways.getByRole('radio', { name: AFTER })).toBeChecked();
  await click(button('Download', LIVE), 'settings');
  await expect(button('Remove', LIVE)).toBeVisible();
  await expect(ways.getByRole('radio', { name: LIVE })).toBeChecked();
  expect(readdirSync(models()).sort()).toEqual(Object.values(DICTATION_MODEL_IDS).sort());
  // The one that's used goes, once you've said so twice: the other is taken in its place.
  await click(button('Remove', LIVE), 'settings');
  await expect(ways).toContainText('Remove it? Getting it back is a 660 MB download.');
  expect(existsSync(folder('live'))).toBe(true);
  await click(button('Remove it', LIVE), 'settings');
  await expect(button('Download', LIVE)).toBeVisible();
  await expect(button('Download', LIVE)).toBeFocused();
  await expect(ways.getByRole('radio', { name: AFTER })).toBeChecked();
  expect(existsSync(folder('live'))).toBe(false);
  // Chosen all the same, and not here: the other is used until it is, and the microphone works.
  await settings.waitForTimeout(600);
  await ways.getByRole('radio', { name: LIVE }).click();
  await expect(ways.getByRole('radio', { name: LIVE })).toBeChecked();
  await expect(ways).toContainText('Used once it’s downloaded. Until then the other one is.');
  await ways.screenshot({ path: join(capturesDir, 'dictation-settings-comes.png') });
  await settings.getByRole('switch', { name: 'Dictate messages' }).click();
  await expect(ways).toHaveCount(0);
  await expect(microphone()).toHaveCount(0);
  await settings.getByRole('switch', { name: 'Dictate messages' }).click();
  await expect(microphone()).toBeVisible();
  await closeSettings(app);
  await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]!.focus());
  await click(microphone());
  await expect(panel.getByText('0:01')).toBeVisible();
  await click(panel.getByRole('button', { name: 'Done dictating' }));
  await expect(panel.getByRole('textbox', { name: 'Message' })).toHaveValue('hello there');
});

test('with no message box open a toast says it: that you can talk now, and with one here already that it’s the new one', async () => {
  await open();
  await runAction(shell, 'assistant.toggle');
  await expect(panel).toHaveCount(0);
  await runAction(shell, 'app.settings');
  const settings = await pageWhere(app, isSettings);
  await settings.getByRole('navigation').getByText('Assistant', { exact: true }).click();
  const button = (label: string, way: string) => settings.getByRole('button', { name: `${label}: ${way}` });
  const first = shell.getByText('You can talk to the assistant now: there’s a microphone in its message box.');
  const second = shell.getByText('Dictation uses the model you downloaded now.');
  await button('Download', 'Writes when you stop').scrollIntoViewIfNeeded();
  for (const [way, says, not] of [['Writes when you stop', first, second], ['Shows words as you talk', second, first]] as const) {
    await click(button('Download', way), 'settings');
    await expect(says).toBeVisible(FETCHED);
    await expect(not).toHaveCount(0);
    await expect(button('Remove', way)).toBeVisible();
  }
});

test('the panel opens while a model comes: the line in it says so, and no toast', async () => {
  await open();
  holds = 20_000;
  await click(microphone());
  await click(card('Talk instead of typing').getByRole('button', { name: 'Download' }));
  await expect(card('Getting the speech model').getByRole('progressbar')).toBeVisible();
  await expect.poll(() => asked.length).toBe(2);
  // What has come so far has been told: the next thing that's heard of it is after the panel is open again.
  await shell.waitForTimeout(1000);
  await runAction(shell, 'assistant.toggle');
  await expect(panel).toHaveCount(0);
  await runAction(shell, 'assistant.toggle');
  await expect(microphone()).toBeVisible();
  go();
  await expect(panel.getByText('You can talk now:')).toBeVisible(FETCHED);
  await expect(shell.getByText('You can talk to the assistant now:')).toHaveCount(0);
});

test('a system in German is offered the model that writes it; *Other choices* opens Settings at Dictation', async () => {
  await open({ languages: ['de-DE', 'en-US'] });
  await click(microphone());
  expect(await offered()).toBe('after');
  await click(card('Talk instead of typing').getByRole('button', { name: 'Other choices' }));
  const settings = await pageWhere(app, isSettings);
  await expect(settings.getByRole('radio', { name: 'Writes when you stop' })).toBeFocused();
  await expect(settings.getByRole('heading', { name: 'Dictation' })).toBeInViewport();
  await closeSettings(app);
});

test('Chord’s proxy has every request; one that can’t be reached sends nothing around it', async () => {
  await open();
  await runAction(shell, 'app.settings');
  const settings = await pageWhere(app, isSettings);
  const through = (to: number | null) => settings.evaluate((p) => (window as unknown as { chord: { settings: { set(s: unknown): Promise<void> } } }).chord.settings.set({ proxy: p === null ? { mode: 'system', server: null, pac: null } : { mode: 'server', server: { scheme: 'http', host: '127.0.0.1', port: p, bypass: [] }, pac: null } }), to);
  // Nothing listens there.
  await through(9);
  await settings.getByRole('navigation').getByText('Assistant', { exact: true }).click();
  const button = (label: string) => settings.getByRole('button', { name: `${label}: Writes when you stop` });
  await button('Download').scrollIntoViewIfNeeded();
  await click(button('Download'), 'settings');
  await expect(button('Cancel')).toBeVisible();
  await settings.waitForTimeout(3000);
  expect(asked).toEqual([]);
  await click(button('Cancel'), 'settings');
  // Changed while it loads: what's left is asked for by the new way, and nothing by the old one.
  await through(null);
  holds = 20_000;
  await click(button('Download'), 'settings');
  await expect.poll(() => asked.length).toBe(2);
  await through(9);
  const before = asked.length;
  go();
  await settings.waitForTimeout(3000);
  expect(asked.length).toBe(before);
  holds = null;
  await click(button('Cancel'), 'settings');
  await expect(button('Download')).toBeVisible();
  asked = [];
  // Our server as the proxy: it's asked for whole addresses.
  await through(port);
  await click(button('Download'), 'settings');
  await expect(button('Remove')).toBeVisible();
  expect(asked.length).toBe(8);
  expect(asked.every(({ url }) => url.startsWith(origin()))).toBe(true);
});
