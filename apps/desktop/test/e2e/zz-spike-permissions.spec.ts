// Temporary: runs the S24 spike's main.mjs in the container. Never committed.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';

test('spike', async () => {
  test.setTimeout(240_000);
  const out = mkdtempSync(join(tmpdir(), 'chord-spike-'));
  const env: NodeJS.ProcessEnv = { ...process.env, SPIKE_OUT: out };
  delete env['ELECTRON_RUN_AS_NODE'];
  const electron = createRequire(import.meta.url)('electron') as unknown as string;
  const child = spawn(electron, [resolve(import.meta.dirname, '../../../../spikes/s24-extension-permissions/main.mjs')], { env, stdio: ['ignore', 'inherit', 'inherit'] });
  const code = await new Promise((done) => child.on('close', done));
  if (process.env['CHORD_E2E_SHARE']) cpSync(join(out, 'results.json'), join(process.env['CHORD_E2E_SHARE'], 'spike-results.json'));
  expect(code).toBe(0);
});
