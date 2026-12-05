/**
 * Chord reads an extension's match patterns itself (core's extension-access.ts), and what it reads is what its cards say. So each pattern of the
 * unit tests' table is given to this Electron too, and Chromium has to make the same of it (S24's C1). One that Chord can't read, it says so of and counts
 * as a lot, so whatever Chromium makes of that one is never less than was said. In a session of its own with nothing of Chord's in it. Nothing here
 * reaches the network.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { parsePattern, requiredAccess, writePattern } from '@chord/core/extension-access';
import { PATTERNS } from '../fixtures/extension-patterns';
import { failOnMainErrors, watchForMainErrors } from './main-errors';

const appDir = resolve(import.meta.dirname, '../..');
failOnMainErrors();

test('every pattern Chord reads is the same one to Chromium', async () => {
  test.setTimeout(120_000);
  const env: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: mkdtempSync(join(tmpdir(), 'chord-e2e-')), CHORD_HOME_URL: 'about:blank' };
  delete env['ELECTRON_RUN_AS_NODE'];
  const app = await watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir], env, cwd: appDir }));
  try {
    /** What Chromium says an extension with these has: its own answer, in its own page. */
    const has = (how: 'host_permissions' | 'content_scripts', pattern: string) => {
      const dir = mkdtempSync(join(tmpdir(), 'chord-ext-'));
      const asks = how === 'host_permissions' ? { host_permissions: [pattern] } : { content_scripts: [{ matches: [pattern], js: ['c.js'] }] };
      for (const [file, text] of Object.entries({ 'manifest.json': JSON.stringify({ manifest_version: 3, name: 'P', version: '1', ...asks }), 'p.html': '<title>p</title>', 'c.js': '' })) writeFileSync(join(dir, file), text);
      return app.evaluate(async ({ session, BrowserWindow }, folder) => {
        const own = session.fromPartition('persist:patterns');
        // One that won't load has nothing.
        const loaded = await own.extensions.loadExtension(folder).catch(() => null);
        if (!loaded) return null;
        const window = new BrowserWindow({ show: false, webPreferences: { session: own, sandbox: true, contextIsolation: true } });
        try {
          await window.loadURL(`chrome-extension://${loaded.id}/p.html`);
          return (await window.webContents.executeJavaScript('chrome.permissions.getAll().then((all) => all.origins)')) as string[];
        } finally {
          window.destroy();
          own.extensions.removeExtension(loaded.id);
        }
      }, dir);
    };
    for (const [pattern] of PATTERNS) {
      const { sites: ours, unread } = requiredAccess({ host_permissions: [pattern] });
      if (unread.length > 0) continue;
      for (const how of ['host_permissions', 'content_scripts'] as const) {
        const theirs = ((await has(how, pattern)) ?? [])
          // Chromium keeps a content script's path, which gives no less: the site is what's compared.
          .map((origin) => parsePattern(origin))
          .filter((p) => p !== 'file')
          .map((p) => (p === null ? 'unreadable' : writePattern(p)));
        expect.soft([...new Set(theirs)], `${how}: ${JSON.stringify(pattern)}`).toEqual(ours);
      }
    }
  } finally {
    await app.close();
  }
});
