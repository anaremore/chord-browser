/**
 * Frames of another origin of the same site (#275, slice 1: read only; docs/decisions/S18-m2g-timed-pages/
 * frames-other-origin.md). In an agent's own tab, such a frame is read in its own Chord world, under its line, saying
 * where it's from, with no ref. Sandboxed (opaque) ones, a CSP sandbox, ones not shown, a Never host and ones under
 * another site's frame stay closed; at most 8 are read. wait_for says it doesn't look inside them. And the cost, measured
 * at 0, 1 and 8 such frames.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { failOnMainErrors } from './main-errors';
import { closeSettings, isPopover, isSettings, isShell, pageWhere, runAction } from './a11y-kit';
import { CODEX, agents, launch, relay, startAgentSite } from './agents-shared';

failOnMainErrors();

let site: Awaited<ReturnType<typeof startAgentSite>>;
test.beforeAll(async () => {
  site = await startAgentSite();
});
test.afterAll(() => site.server.close());

/** The page's own host for these: a.localhost, whose subdomains are the same site (another origin each). */
const at = (path: string) => site.origin.replace('127.0.0.1', 'a.localhost') + path;
const host = (sub: string) => `${sub}.${new URL(at('/')).host}`;

type Look = { tab_id: string; content: string; note?: string; data?: { tab_id?: string } };

async function allowing(app: ElectronApplication, mcp: ReturnType<typeof relay>) {
  const popover = await pageWhere(app, isPopover);
  return async (name: string, args: Record<string, unknown>) => {
    const calling = mcp.call(name, args);
    for (;;) {
      const card = popover.getByRole('alertdialog').first();
      const next = await Promise.race([calling.then(() => 'done' as const), card.waitFor({ state: 'visible', timeout: 30_000 }).then(() => 'card' as const)]);
      if (next === 'done') return calling;
      await popover.waitForTimeout(600);
      for (const label of ['Allow once', 'Allow for now', 'Allow']) {
        const button = card.getByRole('button', { name: label, exact: true });
        if (await button.count()) {
          await button.click();
          break;
        }
      }
    }
  };
}

async function agentOn(run: (ctx: { app: ElectronApplication; mcp: ReturnType<typeof relay>; allowed: Awaited<ReturnType<typeof allowing>>; open: (path: string) => Promise<Look> }) => Promise<void>, never: string[] = []) {
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch(profile, { CHORD_AGENTS: '1' });
  try {
    if (never.length) {
      const shell = await pageWhere(app, isShell);
      await runAction(shell, 'app.settings');
      const settings = await pageWhere(app, isSettings);
      await settings.evaluate((sites) => (window as unknown as { chord: { settings: { set(s: unknown): Promise<void> } } }).chord.settings.set({ assistant: { neverSites: sites } }), never);
      await closeSettings(app);
    }
    await expect.poll(async () => (await agents(app)).serving).toBeTruthy();
    const mcp = relay(profile);
    await mcp.request('initialize', CODEX);
    const allowed = await allowing(app, mcp);
    const open = async (path: string) => {
      const opened = JSON.parse((await allowed('open_tab', { url: at(path) })).text) as Look;
      const tab = opened.data?.tab_id ?? opened.tab_id;
      // The frames are made after the top loads: the snapshot the test reads is taken once they're in.
      await new Promise((r) => setTimeout(r, 1200));
      // An action first (the site card, Allow): refs inside frames, and so frames of another origin, are an acting agent's.
      const look = JSON.parse((await allowed('snapshot', { tab_id: tab })).text) as Look;
      return { ...look, tab_id: tab };
    };
    await run({ app, mcp, allowed, open });
    mcp.child.stdin!.end();
    await mcp.exited;
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
}

test('a frame of another origin of the site: read in its own world, under its line, where it’s from, with no ref; its srcdoc frame too; wait_for says it doesn’t look inside', async () => {
  test.setTimeout(90_000);
  await agentOn(async ({ allowed, open }) => {
    const look = await open('/xo-top');
    expect(look.content).toContain(`iframe "Payment" [from ${host('pay')}]`);
    expect(look.content).toContain('button "Pay now"');
    expect(look.content).toContain('button "Inner button"');
    // A ref inside it (slice 2), and in its own srcdoc frame; acting there is refused until click and hover land, with
    // nothing pressed (the page counts its presses).
    const ref = /button "Pay now" \[ref=(e\d+)\]/.exec(look.content)?.[1];
    expect(ref, 'a ref inside the frame').toBeTruthy();
    expect(look.content).toMatch(/button "Inner button" \[ref=/);
    const clicked = await allowed('click', { tab_id: look.tab_id, ref });
    expect(clicked.text).toContain('That element is in a frame from another part of the site. Chord can read it but can’t act in it yet');
    // wait_for doesn't look inside it yet, and says so, never "not there".
    const waited = JSON.parse((await allowed('wait_for', { tab_id: look.tab_id, text: 'Card accepted soon', timeout_ms: 1500 })).text) as { data: { met: boolean; note?: string } };
    expect(waited.data.met).toBe(false);
    expect(waited.data.note).toContain('wait_for doesn’t look inside frames from another origin yet');
  });
});

test('closed: a sandboxed frame and a CSP sandbox at same-site addresses, a 0×0 and an off-screen frame, a Never host, and one under another site’s frame', async () => {
  test.setTimeout(90_000);
  await agentOn(async ({ open }) => {
    const look = await open('/xo-closed');
    for (const name of ['Sandboxed', 'CSP', 'Zero', 'Away', 'Never', 'Other site']) expect(look.content, name).toContain(`iframe "${name}" [contents not accessible: another site]`);
    for (const inside of ['Pay now', 'CSP inside', 'Wrapped words', 'Inner button']) expect(look.content, inside).not.toContain(inside);
    expect(look.content).not.toContain('[from ');
  }, [host('never')]);
});

test('at most 8 frames of another origin a snapshot: the ninth says so, and the snapshot says what’s not in it', async () => {
  test.setTimeout(90_000);
  await agentOn(async ({ open }) => {
    const look = await open('/xo-nine');
    expect(look.content.match(/\[from p\d\./g) ?? []).toHaveLength(8);
    expect(look.content).toContain('[contents not read: too many frames]');
    expect(look.note).toContain('Some frames weren’t read (too many, or out of time), so what’s in them isn’t here.');
  });
});

test('the cost of a snapshot, at 0, 1 and 8 frames of another origin (measured, printed; #275)', async () => {
  test.setTimeout(120_000);
  await agentOn(async ({ mcp, open }) => {
    const out: Record<string, number> = {};
    for (const [label, path] of [['0 frames', '/xo-none'], ['1 frame', '/xo-top'], ['8 frames', '/xo-eight']] as const) {
      const { tab_id } = await open(path);
      const times: number[] = [];
      for (let i = 0; i < 11; i++) {
        const began = performance.now();
        await mcp.call('snapshot', { tab_id });
        times.push(performance.now() - began);
      }
      times.sort((a, b) => a - b);
      out[label] = Math.round(times[5]! * 10) / 10;
    }
    console.log(`#275 snapshot median ms: ${JSON.stringify(out)}`);
    // Within the snapshot's one deadline, whatever the machine.
    expect(out['8 frames']).toBeLessThan(5000);
  });
});
