import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
test('links', async () => {
  test.setTimeout(400_000);
  const out = mkdtempSync(join(tmpdir(), 'links-'));
  const env: Record<string, string> = { ...(process.env as Record<string, string>), PROBE_OUT: out, PROBE_NODE: process.execPath };
  delete env['ELECTRON_RUN_AS_NODE'];
  const exe = createRequire(import.meta.url)('electron') as unknown as string;
  const child = spawn(exe, [join(import.meta.dirname, 'zz-links-main.cjs')], { env, stdio: 'inherit' });
  const code = await new Promise((r) => child.on('exit', r));
  console.log(readFileSync(join(out, 'out.txt'), 'utf8'));
  expect(code).toBe(0);
});
