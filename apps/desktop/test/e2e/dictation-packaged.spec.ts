/** The test build itself (a packaged one), with the real model: the microphone's button, and a recording's words in the box. */
import { spawn } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test } from '@playwright/test';
import { fakeClaude } from './a11y-kit';

const share = process.env['CHORD_E2E_SHARE'] ?? '';
for (const [kind, n] of [['live', 1], ['live', 2], ['after', 1], ['live', 3], ['live', 4]] as const) {
  test(`the packaged test build writes a recording down ${kind} ${n}`, async () => {
    test.setTimeout(300_000);
    const root = mkdtempSync(join(tmpdir(), 'chord-try-'));
    mkdirSync(join(root, 'bin'));
    mkdirSync(join(root, 'config'));
    // Read from this computer's own disk, as it will be: the folder shared with the container is many times slower.
    cpSync(join(share, `models-${kind}`), join(root, 'models'), { recursive: true });
    writeFileSync(join(root, 'bin/claude'), `#!/bin/sh\nexec "${process.execPath}" "${fakeClaude}" "$@"\n`);
    chmodSync(join(root, 'bin/claude'), 0o755);
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${join(root, 'bin')}:${process.env['PATH']}`, CLAUDE_CONFIG_DIR: join(root, 'config'), SHELL: '/bin/sh' };
    delete env['ELECTRON_RUN_AS_NODE'];
    const child = spawn(
      join(share, 'app/chord'),
      [`--user-data-dir=${join(root, 'profile')}`, '--remote-debugging-port=0', '--no-first-run', `--speech-models=${join(root, 'models')}`, '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${join(share, 'speech.wav')}%noloop`],
      { env, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => void (output += chunk.toString()));
    try {
      await expect.poll(() => /DevTools listening on (ws:\/\/\S+)/.exec(output)?.[1], { timeout: 30_000 }).toBeTruthy();
      const browser = await chromium.connectOverCDP(/DevTools listening on (ws:\/\/\S+)/.exec(output)![1]!);
      const find = () => browser.contexts().flatMap((c) => c.pages()).find((p) => p.url() === 'chord://shell/');
      await expect.poll(() => find() !== undefined, { timeout: 20_000 }).toBe(true);
      const shell = find()!;
      await shell.evaluate(() => (window as unknown as { chord: { action: { run(a: string): Promise<void> } } }).chord.action.run('assistant.toggle'));
      const panel = shell.getByRole('complementary', { name: 'Assistant' });
      await panel.getByRole('button', { name: 'Use this' }).first().click({ timeout: 20_000 });
      await panel.getByRole('button', { name: 'Got it' }).click();
      await panel.getByRole('button', { name: 'Dictate' }).click();
      const began = Date.now();
      let was = '';
      const look = setInterval(() => void panel.evaluate((p) => (p as HTMLElement).innerText.replace(/\s+/g, ' ').slice(-400)).then((now) => {
        if (now !== was) console.log(`[S21 try] ${kind} ${n} ${Date.now() - began}: ${(was = now)}`);
      }, () => undefined), 250);
      setTimeout(() => clearInterval(look), 30_000);
      await expect(panel.getByText('0:08')).toBeVisible({ timeout: 20_000 });
      await panel.getByRole('button', { name: 'Done dictating' }).click();
      const box = panel.getByRole('textbox', { name: 'Message' });
      await expect(box).toBeEditable({ timeout: 90_000 });
      console.log(`[S21 try] ${kind}: the line under the box: ${JSON.stringify(await panel.getByRole('alert').allInnerTexts())}`);
      expect((await box.inputValue()).length).toBeGreaterThan(10);
      console.log(`[S21 try] ${kind}: ${await box.inputValue()}`);
      await browser.close();
    } catch (error) {
      console.log(output.slice(-3000));
      throw error;
    } finally {
      child.kill();
    }
  });
}
