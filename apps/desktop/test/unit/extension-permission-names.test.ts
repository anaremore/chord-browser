/** The names core's words are made for are this Electron's: when it changes, run scripts/dev/extension-permission-names.mjs, and give each new one its words (S24's C7). */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import listed from '../../../../packages/core/src/extension-permission-names.json';

it('the list is this Electron’s', () => {
  const electron = JSON.parse(readFileSync(createRequire(import.meta.url).resolve('electron/package.json'), 'utf8')) as { version: string };
  expect(listed.electron).toBe(electron.version);
});
