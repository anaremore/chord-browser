/** Outside agents acting (S18 M2c–d), end to end: typing, clicking and choosing in its own tab, the cards for a site, a risky step and what a page sends, and what a page does meanwhile. Split from agents.spec.ts (#213). */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { ACT_REFUSALS, ACT_SENDS_WAITING, CONTROL_REFUSALS, sendsLater } from '@chord/core';
import { failOnMainErrors } from './main-errors';
import { dispatch, isPopover, isShell, pageWhere, pressReal, where } from './a11y-kit';
import { CLAUDE, CODEX, agents, agentsSettings, answer, appDir, launch, reached, refOf, relay, siteCardOf, startAgentSite } from './agents-shared';

failOnMainErrors();

let site: Awaited<ReturnType<typeof startAgentSite>>;
test.beforeAll(async () => {
  site = await startAgentSite();
});
test.afterAll(() => site.server.close());


/** Who has the focus, who asked for it, and who closes a popup, each with its time and Chord's own callers. */
const watchFocus = (app: ElectronApplication) =>
  app.evaluate(({ app, webContents, BaseWindow }) => {
    const g = globalThis as unknown as { focusLog: string[] };
    const log = (g.focusLog = [] as string[]);
    const t0 = performance.now();
    const add = (what: string) => {
      const now = webContents.getFocusedWebContents();
      log.push(`${(performance.now() - t0).toFixed(1)} ${what} | focused: ${now ? `${now.id} ${now.getURL().slice(0, 60)}` : 'none'} | window ${BaseWindow.getFocusedWindow()?.id ?? 'none'}`);
    };
    const callers = () => (new Error().stack ?? '').split('\n').slice(3, 11).map((l) => l.trim().replace(/^at /, '').replace(/\(.*[\\/]/, '(')).join(' < ');
    const watch = (c: Electron.WebContents) => {
      const name = () => `${c.id} ${c.isDestroyed() ? 'gone' : c.getURL().slice(0, 60) || '(new)'}`;
      for (const e of ['focus', 'blur', 'did-finish-load', 'destroyed'] as const) c.on(e as 'focus', () => add(`${e} ${name()}`));
      const focus = c.focus.bind(c);
      c.focus = () => {
        add(`focus() ${name()} by ${callers()}`);
        focus();
        add(`focus() done ${name()}`);
      };
      const close = c.close.bind(c);
      c.close = (...a) => {
        add(`close() ${name()} by ${callers()}`);
        close(...a);
      };
    };
    webContents.getAllWebContents().forEach(watch);
    app.on('web-contents-created', (_e, c) => { add(`made ${c.id} ${c.getType()}`); watch(c); });
    for (const w of BaseWindow.getAllWindows()) for (const e of ['focus', 'blur'] as const) w.on(e as 'focus', () => add(`window ${w.id} ${e}`));
  });
const focusLog = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { focusLog: string[] }).focusLog.join('\n'));

test('extensions never list an agent’s tab in chrome.tabs (the owner, 2026-11-23); their content scripts still run there, the stated limit', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch(profile, { CHORD_AGENTS: '1', CHORD_HOME_URL: `${site.origin}/notes`, CHORD_LOAD_EXTENSION: resolve(appDir, 'test/fixtures/extension') });
  try {
    const shell = await pageWhere(app, isShell);
    await pageWhere(app, (url) => url === `${site.origin}/notes`);
    await expect.poll(async () => (await agents(app)).serving).toBeTruthy();
    await watchFocus(app);
    const mcp = relay(profile);
    await mcp.request('initialize', CODEX);
    const opening = mcp.call('open_tab', { url: `${site.origin}/act` });
    await answer(app, 'Codex', 'Allow once');
    expect((await opening).text, 'open_tab opened its tab').toMatch(/^\{/);
    // The extension's own view of the tabs, from its popup.
    const button = shell.locator('[data-placement="sidebar"]').getByRole('button', { name: /^Chord Test/ });
    await expect(button).toBeVisible({ timeout: 20_000 });
    await app.evaluate(() => void (globalThis as unknown as { focusLog: string[] }).focusLog.push('--- the click'));
    await button.click();
    await app.evaluate(() => void (globalThis as unknown as { focusLog: string[] }).focusLog.push('--- clicked'));
    const seen = await pageWhere(app, (url) => url.startsWith('chrome-extension://') && url.endsWith('/popup.html')).then(() => true, () => false);
    console.log(`popup ${seen ? 'SEEN' : 'NEVER'}\n${await focusLog(app)}\nEND`);
    expect(seen).toBe(true);
    const popup = await pageWhere(app, (url) => url.startsWith('chrome-extension://') && url.endsWith('/popup.html'));
    const urls = await popup.evaluate(() => (globalThis as unknown as { chrome: { tabs: { query(q: object): Promise<{ url?: string }[]> } } }).chrome.tabs.query({}).then((tabs) => tabs.map((t) => t.url ?? '')));
    expect(urls).toContain(`${site.origin}/notes`);
    expect(urls.filter((u) => u.startsWith(`${site.origin}/act`))).toEqual([]);
    // The stated limit: its content script (session-wide, as an agent's tab shares the chord's sign-ins) runs there too.
    const injected = await app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((c) => c.getURL() === url)!.executeJavaScript('document.documentElement.dataset.chordTestExtension ?? null'), `${site.origin}/act`);
    expect(injected).toBe('injected');
    mcp.child.stdin!.end();
    await mcp.exited;
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

