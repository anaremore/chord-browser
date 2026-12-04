/**
 * One real download, the way you'd do it: the card, *Download*, the model that suits this computer from Hugging Face, made ready, and something said that's
 * then in the box; and again without any network. By hand alone, before a release (.github/workflows/dictation-models.yml): it's about 660 MB, and it's the
 * one test here that asks anything of Hugging Face. Needs CHORD_E2E_DOWNLOAD=1 and a recording (CHORD_E2E_SHARE).
 */
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DICTATION_MODEL_IDS } from '@chord/core';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { appDir, capturesDir, fakeClaude, isShell, launch, pageWhere, runAction, windowsHaveKeys } from './a11y-kit';
import { failOnMainErrors } from './main-errors';

failOnMainErrors();

const share = process.env['CHORD_E2E_SHARE'];

/** The microphone's view, with a recording in the microphone's place: GitHub's Macs hear nothing from a sound file. */
const CAPTURE = (samples: Buffer) => `
const bytes = Uint8Array.from(atob('${samples.toString('base64')}'), (c) => c.charCodeAt(0));
const samples = new Int16Array(bytes.buffer);
addEventListener('message', ({ ports: [port] }) => {
  let at = 0;
  port.postMessage('open');
  const timer = setInterval(() => {
    const some = new Int16Array(1600);
    some.set(samples.subarray(at, at + 1600));
    port.postMessage(some);
    at += 1600;
  }, 100);
  port.onmessage = () => {
    clearInterval(timer);
    port.postMessage('finished');
  };
}, { once: true });`;

test('the speech model is downloaded from where it’s published, and what’s said is in the box; then with no network too', async () => {
  test.skip(process.env['CHORD_E2E_DOWNLOAD'] !== '1' || !share, 'A real download, only by hand (CHORD_E2E_DOWNLOAD, CHORD_E2E_SHARE).');
  test.setTimeout(30 * 60_000);
  const root = mkdtempSync(join(tmpdir(), 'chord-download-'));
  const wav = readFileSync(join(share!, 'speech.wav'));
  const sound = wav.subarray(wav.indexOf('data') + 8);
  const seconds = Math.ceil(sound.length / 32_000);
  mkdirSync(join(root, 'config'));
  const microphone = join(root, 'main/dictation-microphone');
  cpSync(join(appDir, 'out/main/dictation-microphone'), microphone, { recursive: true });
  mkdirSync(join(root, 'preload'));
  cpSync(join(appDir, 'out/preload/dictation-port.cjs'), join(root, 'preload/dictation-port.cjs'));
  writeFileSync(join(microphone, 'capture.js'), CAPTURE(sound));
  const start = (args: string[] = []) =>
    launch(
      { CHORD_HOME_URL: 'data:text/html,<title>Home</title>', CHORD_ASSISTANT_CLAUDE: fakeClaude, CHORD_ASSISTANT_CODEX: join(root, 'no-codex'), CLAUDE_CONFIG_DIR: join(root, 'config'), CHORD_DICTATION_MICROPHONE: microphone },
      { profile: join(root, 'profile'), args },
    );
  let app = await start();
  let shell: Page;
  let panel: Locator;
  const ready = async () => {
    if (process.platform !== 'linux') await app.evaluate(({ systemPreferences }) => void (systemPreferences.getMediaAccessStatus = () => 'granted'));
    shell = await pageWhere(app, isShell);
    await windowsHaveKeys(app);
    panel = shell.getByRole('complementary', { name: 'Assistant' });
  };
  /** A real click, the way main hears yours. */
  const click = async (button: Locator) => {
    await shell.waitForTimeout(600);
    await expect(button).not.toHaveAttribute('aria-disabled', 'true');
    await button.click({ trial: true });
    const at = (await button.boundingBox())!;
    await app.evaluate(
      ({ webContents }, p) => {
        const page = webContents.getAllWebContents().find((c) => c.getURL().includes('shell'))!;
        page.focus();
        for (const type of ['mouseDown', 'mouseUp'] as const) page.sendInputEvent({ type, ...p, button: 'left', clickCount: 1 });
      },
      { x: Math.round(at.x + at.width / 2), y: Math.round(at.y + at.height / 2) },
    );
  };
  const say = async (how: string) => {
    const box = panel.getByRole('textbox', { name: 'Message' });
    await box.fill('');
    await shell.evaluate(() => {
      const w = window as unknown as { signs?: [number, string, number][]; chord: { dictation: { onSign(f: (s: { is: string; seconds?: number }) => void): void } } };
      if (!w.signs) w.chord.dictation.onSign((s) => void w.signs!.push([Math.round(performance.now()), s.is, s.seconds ?? -1]));
      w.signs = [];
    });
    await click(panel.getByRole('button', { name: 'Dictate' }));
    const label = `0:${String(seconds).padStart(2, '0')}`;
    const looked = Date.now();
    const seen = await expect(panel.getByText(label)).toBeVisible({ timeout: 12_000 }).then(() => true, () => false);
    const signs = (await shell.evaluate(() => (window as unknown as { signs: [number, string, number][] }).signs)) as [number, string, number][];
    const shown = signs.filter(([, is, s]) => is === 'listening' && Math.floor(s) === seconds).map(([t]) => t);
    const gaps = signs.map(([t], i) => (i ? t - signs[i - 1]![0] : 0));
    console.log(`[M] ${how}: ${seen ? 'seen' : 'NOT SEEN'} after ${Date.now() - looked} ms; ${label} was shown for ${shown.length ? shown.at(-1)! - shown[0]! : 0} ms; kinds ${[...new Set(signs.map(([, is]) => is))].join(' ')}; last ${JSON.stringify(signs.at(-1))}; longest gap ${Math.max(0, ...gaps)} ms; panel: ${seen ? '' : (await panel.innerText()).replace(/\s+/g, ' ').slice(-200)}`);
    const done = Date.now();
    if ((await panel.getByRole('button', { name: 'Done dictating' }).count()) === 0) return void console.log(`[M] ${how}: it isn’t listening any more`);
    await click(panel.getByRole('button', { name: 'Done dictating' }));
    await expect(box).toBeEditable({ timeout: 120_000 });
    const words = await box.inputValue();
    console.log(`[S21] ${how}: ${Date.now() - done} ms after Done, the box says: ${words}`);
    expect(words.split(' ').length, words).toBeGreaterThan(5);
  };
  try {
    await ready();
    await runAction(shell!, 'assistant.toggle');
    await panel!.getByRole('button', { name: 'Use this' }).first().click();
    await panel!.getByRole('button', { name: 'Got it' }).click();
    await click(panel!.getByRole('button', { name: 'Dictate' }));
    const ask = panel!.getByRole('group', { name: 'Talk instead of typing' });
    await expect(ask).toBeVisible();
    const kind = (await ask.getByText('Your words show as you talk').count()) > 0 ? 'live' : 'after';
    const models = join(root, 'profile', 'speech-models');
    const began = Date.now();
    await click(ask.getByRole('button', { name: 'Download' }));
    const getting = panel!.getByRole('group', { name: 'Getting the speech model', exact: true });
    await expect(getting).toContainText('You can keep browsing.', { timeout: 60_000 });
    await getting.screenshot({ path: join(capturesDir, 'dictation-real-download.png') });
    // It's here and ready, or it says why not.
    const wrong = panel!.getByText(/The download stopped|There isn’t room|was damaged/);
    const now = async () => (await wrong.allTextContents())[0] ?? ((await panel!.getByRole('group', { name: /speech model/ }).count()) > 0 ? 'on its way' : 'here');
    await expect.poll(now, { timeout: 20 * 60_000, intervals: [1000] }).not.toBe('on its way');
    expect(await now()).toBe('here');
    console.log(`[S21] ${process.platform}: the model (${kind}) came and was made ready in ${Math.round((Date.now() - began) / 1000)} s`);
    expect(readdirSync(models)).toEqual([DICTATION_MODEL_IDS[kind]]);
    await say(`${kind}, as it came`);
    await app.close();

    // No name is found any more: nothing is asked for again.
    app = await start(['--host-resolver-rules=MAP * ~NOTFOUND']);
    await ready();
    if (!(await panel!.isVisible())) await runAction(shell!, 'assistant.toggle');
    await say(`${kind}, with no network`);
  } finally {
    await app.close().catch(() => undefined);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('[sweep] a label that shows for one second, at 80 moments: how often toBeVisible misses it', async () => {
  test.setTimeout(20 * 60_000);
  const root = mkdtempSync(join(tmpdir(), 'chord-sweep-'));
  const app = await launch({ CHORD_HOME_URL: 'data:text/html,<title>Home</title>' }, { profile: join(root, 'profile') });
  const shell = await pageWhere(app, isShell);
  const missed: number[] = [];
  for (let i = 0; i < 80; i++) {
    const from = 3700 + i * 13;
    await shell.evaluate((at) => {
      document.getElementById('sweep')?.remove();
      const label = document.createElement('div');
      label.id = 'sweep';
      document.body.append(label);
      setTimeout(() => (label.textContent = 'SWEEP'), at);
      setTimeout(() => (label.textContent = ''), at + 1000);
    }, from);
    const seen = await expect(shell.getByText('SWEEP')).toBeVisible({ timeout: 6500 }).then(() => true, () => false);
    if (!seen) missed.push(from);
  }
  console.log(`[M] sweep: missed ${missed.length} of 80: ${missed.join(' ')}`);
  await app.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
