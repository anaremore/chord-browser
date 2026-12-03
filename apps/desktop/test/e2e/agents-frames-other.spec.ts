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
      await settings.evaluate((sites) => Promise.all(sites.map((site) => (window as unknown as { chord: { settings: { neverSite(site: string, on: boolean): Promise<void> } } }).chord.settings.neverSite(site, true))), never);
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
    // No ref inside it (slice 1: read only), nor in its own frame.
    expect(look.content).not.toMatch(/button "Pay now" \[ref=/);
    expect(look.content).not.toMatch(/button "Inner button" \[ref=/);
    // wait_for doesn't look inside it yet, and says so, never "not there"; nor ever "gone" past it (#451, S1).
    for (const gone of [false, true]) {
      const waited = JSON.parse((await allowed('wait_for', { tab_id: look.tab_id, text: 'Card accepted soon', gone, timeout_ms: 1500 })).text) as { data: { met: boolean; note?: string } };
      expect(waited.data.met, `gone: ${gone}`).toBe(false);
      expect(waited.data.note, `gone: ${gone}`).toContain('wait_for doesn’t look inside frames from another origin yet, so what’s in them may be there: call snapshot to read them.');
    }
    // The diff after an action reads the frame as the snapshot does (#451, B2): nothing of it gone.
    const note = /button "Note" \[ref=(e\d+)\]/.exec(look.content)![1]!;
    const clicked = JSON.parse((await allowed('click', { tab_id: look.tab_id, ref: note })).text) as { data: Record<string, unknown> };
    // Nothing changed, frame and all: no page_changes at all (a bailed diff would have one, with a note: round 2's nit).
    expect(clicked.data['page_changes']).toBeUndefined();
    // Gone, past it, for what the frame shows (#451 round 3): its button, and a long line's tail past the snapshot's
    // 120-character clip (B1). Never met while it shows; the note says why.
    // And round 4's shapes (Fable): a long link's tail, a long heading's, the tail of a pointer container's second
    // paragraph, a button's words under an aria-label that says something else.
    for (const text of ['Pay now', 'and the tail of the long card note', 'the tail of the long link', 'the tail of the long heading', 'and the tail of the pointer box', 'Processing payment']) {
      const held = JSON.parse((await allowed('wait_for', { tab_id: look.tab_id, text, gone: true, timeout_ms: 1500 })).text) as { data: { met: boolean; note?: string } };
      expect(held.data.met, text).toBe(false);
      expect(held.data.note, text).toContain('wait_for doesn’t look inside frames from another origin yet');
    }
    // The waits' own reads never take the agent's snapshot's place (S1): its refs still good after four of them.
    for (let i = 0; i < 4; i++) await allowed('wait_for', { tab_id: look.tab_id, text: `Nothing ${i}`, gone: i % 2 === 0, timeout_ms: 300 });
    const again = JSON.parse((await allowed('click', { tab_id: look.tab_id, ref: note })).text) as { data?: { done?: string } };
    expect(again.data?.done, 'the same ref after four waits').toBe('Clicked “Note”');
    // Gone, past it: met once the text is nowhere, the frame's read included (#451 round 2, NB1).
    const nowhere = JSON.parse((await allowed('wait_for', { tab_id: look.tab_id, text: 'Nothing like this anywhere', gone: true, timeout_ms: 3000 })).text) as { data: { met: boolean; waited_ms: number; note?: string } };
    expect(nowhere.data.met).toBe(true);
    expect(nowhere.data.note).toBeUndefined();
  });
});

test('a frame of another origin in a form whose controls shadow parentNode, childNodes, parentElement and previousElementSibling is read as any (#472, DOM_LIB in #451’s frame key)', async () => {
  test.setTimeout(90_000);
  await agentOn(async ({ open }) => {
    const look = await open('/xo-clobber');
    expect(look.content).toContain(`iframe "Help" [from ${host('help')}]`);
    expect(look.content).toContain('button "Help button"');
    expect(look.content).toContain('Words after the forms');
  });
});

test('wait_for gone past another site’s frame (an ad): met at once, as on main, with no note (#451 round 2, NB1)', async () => {
  test.setTimeout(90_000);
  await agentOn(async ({ allowed, open }) => {
    const look = await open('/xo-ads');
    const gone = JSON.parse((await allowed('wait_for', { tab_id: look.tab_id, text: 'Not on this page', gone: true, timeout_ms: 3000 })).text) as { data: { met: boolean; waited_ms: number; note?: string } };
    expect(gone.data.met).toBe(true);
    expect(gone.data.waited_ms).toBeLessThan(1000);
    expect(gone.data.note).toBeUndefined();
    // Appearing, not met: nothing said about another site's frames either.
    const shows = JSON.parse((await allowed('wait_for', { tab_id: look.tab_id, text: 'Not on this page', timeout_ms: 800 })).text) as { data: { met: boolean; note?: string } };
    expect(shows.data.met).toBe(false);
    expect(shows.data.note).toBeUndefined();
  });
});

test('a banner put in and taken out before the frames as they’re read: never a frame’s contents under another’s line (#451 round 2, NS1)', async () => {
  test.setTimeout(120_000);
  await agentOn(async ({ mcp, open }) => {
    const { tab_id } = await open('/xo-banner');
    let read = 0;
    for (let i = 0; i < 25; i++) {
      const content = (JSON.parse((await mcp.call('snapshot', { tab_id })).text) as Look).content;
      // Another site's frame is never read; each frame read is under its own line.
      expect(content, `snapshot ${i}`).not.toContain('iframe "Ads" [from');
      expect(content, `snapshot ${i}`).not.toMatch(/iframe "Payment" \[from (?!pay\.)/);
      expect(content, `snapshot ${i}`).not.toMatch(/iframe "Help" \[from (?!help\.)/);
      // Pay's contents only under Payment's line, Help's only under Help's.
      const lines = content.split('\n');
      const owner = (needle: string) => {
        const at = lines.findIndex((l) => l.includes(needle));
        if (at < 0) return null;
        const indent = lines[at]!.search(/\S/);
        for (let j = at - 1; j >= 0; j--) if (lines[j]!.search(/\S/) < indent && lines[j]!.includes('- iframe')) return lines[j]!.trim();
        return null;
      };
      const pay = owner('button "Pay now"');
      if (pay) {
        read++;
        expect(pay, `snapshot ${i}`).toMatch(/^- iframe "Payment" \[from pay\./);
      }
      const help = owner('button "Help button"');
      if (help) expect(help, `snapshot ${i}`).toMatch(/^- iframe "Help" \[from help\./);
    }
    console.log(`#451 NS1: pay read under its own line in ${read} of 25 snapshots`);
  });
});

test('closed: a sandboxed frame and a CSP sandbox at same-site addresses, a 0×0 and an off-screen frame, a Never host, and one under another site’s frame', async () => {
  test.setTimeout(90_000);
  await agentOn(async ({ open }) => {
    const look = await open('/xo-closed');
    // Which rule closes each (Fable's S5): Sandboxed and CSP, another process (sandboxed documents are), so never in the
    // main session's tree; Zero and Away, not shown (B4: never marked); Never, its origin a Never host; Other site, another
    // process, and the same-site frame inside it under it; Data, in process, its document's origin 'null' (self.origin).
    for (const name of ['Sandboxed', 'CSP', 'Zero', 'Away', 'Never', 'Other site', 'Data']) expect(look.content, name).toContain(`iframe "${name}" [contents not accessible: another site]`);
    for (const inside of ['Pay now', 'CSP inside', 'Wrapped words', 'Inner button', 'Data inside']) expect(look.content, inside).not.toContain(inside);
    expect(look.content).not.toContain('[from ');
  }, [host('never')]);
});

test('pairing is by a unique place (#451, B1): another site’s frame beside a pay frame in same-shaped wrappers, the pay frame at 0×0, one in a closed shadow root, twin same-site frames', async () => {
  test.setTimeout(120_000);
  await agentOn(async ({ open }) => {
    const sibs = await open('/xo-sibs');
    expect(sibs.content).toContain('iframe "Ads" [contents not accessible: another site]');
    expect(sibs.content).toContain(`iframe "Payment" [from ${host('pay')}]`);
    expect(sibs.content.split('button "Pay now"').length - 1, 'the pay frame read once').toBe(1);
    const zero = await open('/xo-sibs-zero');
    expect(zero.content).not.toContain('Pay now');
    expect(zero.content).not.toContain('[from ');
    const shadow = await open('/xo-shadow');
    expect(shadow.content).not.toContain('Pay now');
    expect(shadow.content).not.toContain('[from ');
    const twins = await open('/xo-twins');
    expect(twins.content).toContain(`iframe "Pay one" [from ${host('pay')}]`);
    expect(twins.content).toContain(`iframe "Help one" [from ${host('help')}]`);
    expect(twins.content).toContain('button "Help button"');
  });
});

test('a hidden root, a chain four deep, a frame of another origin under a same-origin frame (#451, S4)', async () => {
  test.setTimeout(120_000);
  await agentOn(async ({ open }) => {
    const hidden = await open('/xo-hidden-top');
    expect(hidden.content).toContain('iframe "Hides" [contents not read: not shown]');
    expect(hidden.content).not.toContain('Hidden button');
    const nest = await open('/xo-nest');
    for (const n of [1, 2, 3]) expect(nest.content, `level ${n}`).toContain(`iframe "Level ${n}" [from ${host(`d${n}`)}]`);
    expect(nest.content).toContain('iframe "Level 4" [contents not read: too deep]');
    const under = await open('/xo-under-same');
    expect(under.content).toContain('button "Same button"');
    expect(under.content).toContain('iframe "Pay under same" [contents not accessible: another site]');
    expect(under.content).not.toContain('Pay now');
  });
});

test('at most 8 frames of another origin a snapshot: the ninth says so, and the snapshot says what’s not in it', async () => {
  test.setTimeout(90_000);
  await agentOn(async ({ open }) => {
    const look = await open('/xo-nine');
    expect(look.content.match(/\[from p\d\./g) ?? []).toHaveLength(8);
    expect(look.content).toContain('[contents not read: too many frames]');
    expect(look.note).toContain('Some frames weren’t read (too many, out of time, or not matched to their lines), so what’s in them isn’t here.');
  });
});

test('the cost of a snapshot, at 0, 1 and 8 frames of another origin (measured, printed; #275)', async () => {
  test.setTimeout(120_000);
  await agentOn(async ({ mcp, open }) => {
    const out: Record<string, number> = {};
    for (const [label, path] of [['0 frames', '/xo-none'], ['ads and same-origin only', '/xo-ads'], ['1 frame', '/xo-top'], ['8 frames', '/xo-eight']] as const) {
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
