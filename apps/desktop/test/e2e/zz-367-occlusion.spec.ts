/** Measurement only (not for merge): does a minimized or covered Chord window keep its tabs painting? (#367, #369) */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { dispatch, isShell, pageWhere, where } from './a11y-kit';
import { CODEX, agents, answer, launch, relay, startAgentSite } from './agents-shared';

const counter = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { f: number };
    w.f = 0;
    const tick = () => {
      w.f++;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

for (const real of [false, true])
test(`probe: a minimized or covered window’s tabs (#367), real backgrounding ${real}`, async () => {
  test.setTimeout(150_000);
  const site = await startAgentSite();
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch(profile, { CHORD_AGENTS: '1', ...(real ? { CHORD_PROBE_REAL_BACKGROUNDING: '1' } : {}) });
    console.log(`PROBE ${process.platform} real=${real} switches: ${JSON.stringify(await app.evaluate(({ app }) => ['disable-backgrounding-occluded-windows', 'disable-renderer-backgrounding', 'disable-background-timer-throttling'].map((s) => app.commandLine.hasSwitch(s))))}`);
  try {
    const shell = await pageWhere(app, isShell);
    await expect.poll(async () => (await agents(app)).serving).toBeTruthy();
    const windowId = (await where(shell)).windowId;
    await dispatch(shell, { t: 'tab.open', windowId, url: `${site.origin}/shop?back` });
    const back = await pageWhere(app, (u) => u.endsWith('?back'));
    await dispatch(shell, { t: 'tab.open', windowId, url: `${site.origin}/shop?front` });
    const front = await pageWhere(app, (u) => u.endsWith('?front'));
    const mcp = relay(profile);
    await mcp.request('initialize', CODEX);
    const opening = mcp.call('open_tab', { url: `${site.origin}/shop?agent` });
    await answer(app, 'Codex', 'Allow once');
    await opening;
    const agent = await pageWhere(app, (u) => u.endsWith('?agent'));
    const pages = { front, back, agent };
    for (const p of Object.values(pages)) await counter(p);

    const win = () =>
      app.evaluate(({ BaseWindow }) => {
        const w = BaseWindow.getAllWindows().find((x) => x !== (globalThis as { probeCover?: unknown }).probeCover)!;
        return { minimized: w.isMinimized(), visible: w.isVisible(), focused: w.isFocused() };
      });
    const cpu = () => app.evaluate(({ app }) => app.getAppMetrics().reduce((s, m) => s + m.cpu.percentCPUUsage, 0));
    const measure = async (label: string) => {
      await shell.waitForTimeout(1000);
      await cpu();
      const at = Object.fromEntries(await Promise.all(Object.entries(pages).map(async ([k, p]) => [k, await p.evaluate(() => (window as unknown as { f: number }).f)])));
      await shell.waitForTimeout(1500);
      const row: Record<string, unknown> = { window: await win(), cpu: Number((await cpu()).toFixed(1)) };
      for (const [k, p] of Object.entries(pages)) {
        const f = await p.evaluate(() => (window as unknown as { f: number }).f);
        row[k] = { fps: Number(((f - (at[k] as number)) / 1.5).toFixed(1)), hidden: await p.evaluate(() => document.hidden) };
      }
      console.log(`PROBE ${process.platform} real=${real} ${label}: ${JSON.stringify(row)}`);
    };
    const main = (how: string) =>
      app.evaluate(({ BaseWindow }, h) => {
        const g = globalThis as { probeCover?: InstanceType<typeof BaseWindow> };
        const w = BaseWindow.getAllWindows().find((x) => x !== g.probeCover)!;
        if (h === 'minimize') w.minimize();
        if (h === 'restore') w.restore();
        if (h === 'cover') {
          const b = w.getBounds();
          g.probeCover = new BaseWindow({ x: b.x - 20, y: b.y - 20, width: b.width + 40, height: b.height + 40, backgroundColor: '#808080' });
          g.probeCover.setAlwaysOnTop(true);
          g.probeCover.show();
          g.probeCover.focus();
        }
        if (h === 'uncover') {
          g.probeCover?.destroy();
          g.probeCover = undefined;
          w.focus();
        }
      }, how);

    await measure('shown');
    await main('minimize');
    await measure('minimized');
    await shell.waitForTimeout(3000);
    await measure('minimized +3 s');
    await main('restore');
    await measure('restored');
    await main('cover');
    await measure('covered');
    await shell.waitForTimeout(3000);
    await measure('covered +3 s');
    await main('uncover');
    await measure('uncovered');
  } finally {
    await app.close();
    site.server.close();
  }
});
