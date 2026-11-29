/**
 * #463 / #472: a page that clobbers DOM properties (a form's named controls shadow the form element's own properties;
 * named elements shadow the document's) never hides itself from the agent, never freezes the tab, and never gets a
 * step past its card: snapshot, find, wait_for, read_tab, read_form and an action's checks read it as any page.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { failOnMainErrors } from './main-errors';
import { isPopover, pageWhere } from './a11y-kit';
import { CODEX, DOC_NAMES, FORM_NAMES, agents, launch, relay, startAgentSite } from './agents-shared';

failOnMainErrors();

let site: Awaited<ReturnType<typeof startAgentSite>>;
test.beforeAll(async () => {
  site = await startAgentSite();
});
test.afterAll(() => site.server.close());

type Look = { tab_id: string; content: string; note?: string; data?: { tab_id?: string } };
type Ctx = { app: ElectronApplication; mcp: ReturnType<typeof relay>; allowed: Awaited<ReturnType<typeof allowing>>; open: (path: string) => Promise<Look> };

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

async function agentOn(run: (ctx: Ctx) => Promise<void>) {
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch(profile, { CHORD_AGENTS: '1' });
  try {
    await expect.poll(async () => (await agents(app)).serving).toBeTruthy();
    const mcp = relay(profile);
    await mcp.request('initialize', CODEX);
    const allowed = await allowing(app, mcp);
    const open = async (path: string) => {
      const opened = JSON.parse((await allowed('open_tab', { url: `${site.origin}${path}` })).text) as Look;
      const tab = opened.data?.tab_id ?? opened.tab_id;
      await new Promise((r) => setTimeout(r, 300));
      const text = (await allowed('snapshot', { tab_id: tab })).text;
      return { ...(JSON.parse(text.startsWith('{') ? text : '{"content":""}') as Look), tab_id: tab };
    };
    await run({ app, mcp, allowed, open });
    mcp.child.stdin!.end();
    await mcp.exited;
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
}

/**
 * What the agent can no longer do on a page: snapshot, find, wait_for, read_tab, read_form (a form's own field) and a
 * click on the button, which must change it (round 1's nit: never only "Clicked").
 */
async function brokenOn({ allowed, open }: Ctx, label: string, path: string, o: { button: string; words: string; field?: string; pressed?: string; framed?: boolean }): Promise<string[]> {
  const look = await open(path);
  if (!look.content.includes(`button "${o.button}"`)) return [`snapshot ${label}`];
  const out: string[] = [];
  const tab = look.tab_id;
  if (!(await allowed('wait_for', { tab_id: tab, text: o.words, timeout_ms: 1500 })).text.includes('"met":true')) out.push(`wait_for ${label}`);
  if (!(await allowed('snapshot', { tab_id: tab, find: o.button })).text.includes(o.button)) out.push(`find ${label}`);
  // read_tab reads the top document only (a frame's words are snapshot's).
  if (!o.framed && !(await allowed('read_tab', { tab_id: tab })).text.includes(o.words)) out.push(`read_tab ${label}`);
  if (o.field && !(await allowed('read_form', { tab_id: tab })).text.includes(o.field)) out.push(`read_form ${label}`);
  const ref = new RegExp(`button "${o.button}" \\[ref=(e\\d+)\\]`).exec(look.content)?.[1];
  if (!ref) return [...out, `no ref for ${o.button} ${label}`];
  const clicked = (await allowed('click', { tab_id: tab, ref })).text;
  if (!clicked.includes('Clicked')) return [...out, `click ${label}: ${clicked.slice(0, 140)}`];
  const pressed = o.pressed ?? o.button.replace('Press', 'Pressed');
  const after = (await allowed('snapshot', { tab_id: tab, find: pressed })).text;
  if (!(JSON.parse(after.startsWith('{') ? after : '{"content":""}') as Look).content.includes(`button "${pressed}"`)) out.push(`click ${label}: the button didn't change`);
  return out;
}

const AFTER = { button: 'Press after', words: 'Words after the forms' };
const INSIDE = { button: 'Press inside', words: 'Words inside the form' };

// The 42 form names, in three groups (round 1's nit: never one 25-minute test), each after the form and inside it.
for (const [g, names] of [FORM_NAMES.slice(0, 14), FORM_NAMES.slice(14, 28), FORM_NAMES.slice(28)].entries()) {
  test(`a form whose control shadows one of its own properties never hides the page: group ${g + 1} of 3 (#463)`, async () => {
    test.setTimeout(600_000);
    await agentOn(async (ctx) => {
      const broken: string[] = [];
      for (const n of names) {
        broken.push(...(await brokenOn(ctx, `field:${n}`, `/clobber?form=${n}`, { ...AFTER, field: `Field ${n}` })));
        broken.push(...(await brokenOn(ctx, `field:${n} inside`, `/clobber?form=${n}&inside=1`, { ...INSIDE, field: `Field ${n}` })));
      }
      expect(broken).toEqual([]);
    });
  });
}

test('a named element that shadows the document’s own properties never hides the page: 18 names as an img, a form and an embed (#463)', async () => {
  test.setTimeout(600_000);
  await agentOn(async (ctx) => {
    const broken: string[] = [];
    for (const kind of ['img', 'form', 'embed']) for (const n of DOC_NAMES) broken.push(...(await brokenOn(ctx, `${kind}:${n}`, `/clobber?doc=${n}&kind=${kind}`, AFTER)));
    expect(broken).toEqual([]);
  });
});

test('round 1’s shapes: isContentEditable, parentElement climbs (an img, an output, a fieldset; in a list item, a section, a frame), Chord’s own globals named by elements, a labelled form’s getRootNode, contains, shadowRoot, a link and a pointer form (#472)', async () => {
  test.setTimeout(600_000);
  await agentOn(async (ctx) => {
    const broken: string[] = [];
    // B2: a form that reads as editable is never one text field: its words and button are there.
    broken.push(...(await brokenOn(ctx, 'isContentEditable', '/clobber-editable', INSIDE)));
    // B3: every climb, with the parent a form's control named parentElement (never a frozen tab).
    for (const kind of ['img', 'output', 'fieldset', 'li', 'section', 'frame']) broken.push(...(await brokenOn(ctx, `parentElement ${kind}`, `/clobber-up-${kind}`, { ...INSIDE, framed: kind === 'frame' })));
    // B4: elements named after Chord's own globals (ids, a frame's name): snapshot, read_form, a click, typing.
    broken.push(...(await brokenOn(ctx, 'globals', '/clobber-globals', { ...INSIDE, field: 'Name' })));
    const globals = await ctx.open('/clobber-globals');
    const name = /textbox "Name" \[ref=(e\d+)\]/.exec(globals.content)?.[1];
    const typed = (await ctx.allowed('type', { tab_id: globals.tab_id, ref: name, text: 'Ada' })).text;
    if (!typed.includes('Typed')) broken.push(`type globals: ${typed.slice(0, 140)}`);
    // B5: a labelled form whose control is named getRootNode.
    broken.push(...(await brokenOn(ctx, 'getRootNode labelled', '/clobber-labelled', INSIDE)));
    // S3: contains (read_tab), and a fieldset walked once with shadowRoot clobbered.
    broken.push(...(await brokenOn(ctx, 'contains', '/clobber-contains', INSIDE)));
    const shadow = await ctx.open('/clobber-shadow');
    if (shadow.content.split('Fieldset words once').length - 1 !== 1) broken.push(`shadowRoot: the fieldset read ${shadow.content.split('Fieldset words once').length - 1} times`);
    // The act.ts fixtures: a link whose form clobbers parentNode, a pointer form with getBoundingClientRect and matches.
    const link = await ctx.open('/clobber-link');
    const linkRef = /link "Link words" \[ref=(e\d+)\]/.exec(link.content)?.[1];
    const linked = (await ctx.allowed('click', { tab_id: link.tab_id, ref: linkRef })).text;
    if (!linked.includes('Clicked')) broken.push(`link: ${linked.slice(0, 140)}`);
    const pointer = await ctx.open('/clobber-pointer');
    const pointerRef = /"Pointer form" \[ref=(e\d+)\]/.exec(pointer.content)?.[1];
    const pointed = (await ctx.allowed('click', { tab_id: pointer.tab_id, ref: pointerRef })).text;
    if (!pointed.includes('Clicked')) broken.push(`pointer: ${pointed.slice(0, 140)}`);
    // S4: a ref that is itself a form, with ownerDocument and isConnected clobbered.
    broken.push(...(await brokenOn(ctx, 'ref form', '/clobber-ref-form', INSIDE)));
    // Round 2: a clickable form whose controls are named form, focus, scrollIntoView, animate and dispatchEvent.
    broken.push(...(await brokenOn(ctx, 'act methods', '/clobber-act-methods', INSIDE)));
    // A nit: what covers a button is named by its own role (the dialog), never as the form's clobbering input.
    const cover = await ctx.open('/clobber-cover');
    const coverRef = /button "Press under" \[ref=(e\d+)\]/.exec(cover.content)?.[1];
    const covered = (await ctx.allowed('click', { tab_id: cover.tab_id, ref: coverRef })).text;
    if (!covered.includes('Something is covering that element: dialog “Cookie notice”')) broken.push(`cover: ${covered.slice(0, 160)}`);
    expect(broken).toEqual([]);
  });
});

test('a hidden or invisible form never shows or gets a ref, its checkVisibility clobbered (#472, S2)', async () => {
  test.setTimeout(180_000);
  await agentOn(async (ctx) => {
    // S2: display:none's text never read; an opacity:0 button form gets no ref.
    const unseen = await ctx.open('/clobber-unseen');
    expect(unseen.content).not.toContain('Hidden form words');
    expect(unseen.content).not.toContain('Ghost button');
    expect((await ctx.allowed('read_tab', { tab_id: unseen.tab_id })).text).not.toContain('Hidden form words');
  });
});

test('a form that clicks like a button still asks for its risky words, its innerText clobbered (#472, S1)', async () => {
  test.setTimeout(180_000);
  await agentOn(async (ctx) => {
    // The site's click grant, given first, so the next card is the risky step's own.
    const plain = await ctx.open('/clobber-contains');
    const press = /button "Press inside" \[ref=(e\d+)\]/.exec(plain.content)?.[1];
    expect((await ctx.allowed('click', { tab_id: plain.tab_id, ref: press })).text).toContain('Clicked');
    // S1: the risky step's card, by its own words (Delete my account), never skipped.
    const risky = await ctx.open('/clobber-risky');
    const ref = /"Next" \[ref=(e\d+)\]/.exec(risky.content)?.[1];
    expect(ref, 'the form button has a ref').toBeTruthy();
    const popover = await pageWhere(ctx.app, isPopover);
    const calling = ctx.mcp.call('click', { tab_id: risky.tab_id, ref });
    const card = popover.getByRole('alertdialog', { name: /^Delete this on / });
    await expect(card).toBeVisible({ timeout: 15_000 });
    await popover.waitForTimeout(600);
    await card.getByRole('button', { name: 'Don’t', exact: true }).click();
    expect((await calling).text).toContain('The user said no to this step');
  });
});
