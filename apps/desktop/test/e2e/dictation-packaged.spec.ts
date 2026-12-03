/** The test build itself (a packaged one), with the real model: the microphone's button, and a recording's words in the box. */
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test } from '@playwright/test';
import { fakeClaude } from './a11y-kit';

const share = process.env['CHORD_E2E_SHARE'] ?? '';
for (const flags of [[], ['--no-auto-volume']]) {
  test(`the packaged test build writes a recording down ${flags.join(' ')}`, async () => {
    test.setTimeout(180_000);
    const root = mkdtempSync(join(tmpdir(), 'chord-try-'));
    mkdirSync(join(root, 'bin'));
    mkdirSync(join(root, 'config'));
    writeFileSync(join(root, 'bin/claude'), `#!/bin/sh\nexec "${process.execPath}" "${fakeClaude}" "$@"\n`);
    chmodSync(join(root, 'bin/claude'), 0o755);
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${join(root, 'bin')}:${process.env['PATH']}`, CLAUDE_CONFIG_DIR: join(root, 'config'), SHELL: '/bin/sh' };
    delete env['ELECTRON_RUN_AS_NODE'];
    const child = spawn(
      join(share, 'app/chord'),
      [`--user-data-dir=${join(root, 'profile')}`, '--remote-debugging-port=0', '--no-first-run', `--speech-models=${join(share, "models")}`, '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${join(share, 'speech.wav')}%noloop`, ...flags],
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
      await expect(panel.getByText('0:08')).toBeVisible({ timeout: 20_000 });
      await panel.getByRole('button', { name: 'Done dictating' }).click();
      const box = panel.getByRole('textbox', { name: 'Message' });
      await expect(box).not.toHaveValue('', { timeout: 90_000 });
      console.log(`[S21 try] ${flags.join(' ') || 'as it is'}: ${await box.inputValue()}`);
      await browser.close();
    } catch (error) {
      console.log(output.slice(-3000));
      throw error;
    } finally {
      child.kill();
    }
  });
}
