/**
 * #463: a page that clobbers DOM properties (a form's named inputs shadow the form element's own properties; named
 * elements shadow the document's) must never hide itself from the agent: snapshot, find, wait_for and an action's
 * checks read it as they read any page.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { failOnMainErrors } from './main-errors';
import { isPopover, pageWhere } from './a11y-kit';
import { CODEX, agents, launch, relay, startAgentSite } from './agents-shared';

failOnMainErrors();

let site: Awaited<ReturnType<typeof startAgentSite>>;
test.beforeAll(async () => {
  site = await startAgentSite();
});
test.afterAll(() => site.server.close());

type Look = { tab_id: string; content: string; data?: { tab_id?: string } };

/** The names a form's input can shadow on the form element, and a document's named elements on the document. */
export const FORM_NAMES = ['childNodes', 'parentNode', 'parentElement', 'children', 'firstChild', 'lastChild', 'nextSibling', 'previousSibling', 'previousElementSibling', 'nextElementSibling', 'nodeType', 'nodeName', 'localName', 'tagName', 'getAttribute', 'hasAttribute', 'getRootNode', 'shadowRoot', 'attributes', 'closest', 'matches', 'querySelector', 'querySelectorAll', 'getBoundingClientRect', 'ownerDocument', 'hidden', 'checkVisibility', 'id', 'textContent', 'innerText', 'isConnected', 'contains', 'getClientRects', 'role', 'labels', 'elements', 'action', 'method', 'length', 'contentDocument', 'assignedSlot', 'inert'];
export const DOC_NAMES = ['body', 'documentElement', 'activeElement', 'querySelector', 'querySelectorAll', 'createTreeWalker', 'getElementById', 'defaultView', 'title', 'designMode', 'hidden', 'visibilityState', 'elementFromPoint', 'scrollingElement', 'head', 'forms', 'location', 'readyState'];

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

async function agentOn(run: (ctx: { allowed: Awaited<ReturnType<typeof allowing>>; open: (path: string) => Promise<Look> }) => Promise<void>) {
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch(profile, { CHORD_AGENTS: '1' });
  try {
    await expect.poll(async () => (await agents(app)).serving).toBeTruthy();
    const mcp = relay(profile);
    await mcp.request('initialize', CODEX);
    const allowed = await allowing(app, mcp);
    let first = true;
    const open = async (path: string) => {
      const opened = JSON.parse((await allowed('open_tab', { url: `${site.origin}${path}` })).text) as Look;
      const tab = opened.data?.tab_id ?? opened.tab_id;
      await new Promise((r) => setTimeout(r, 300));
      const text = (await allowed('snapshot', { tab_id: tab })).text;
      first = false;
      return { ...(JSON.parse(text.startsWith('{') ? text : '{"content":""}') as Look), tab_id: tab, raw: text } as Look;
    };
    void first;
    await run({ allowed, open });
    mcp.child.stdin!.end();
    await mcp.exited;
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
}

/** What the agent can no longer do on a page that clobbers `label`'s name: snapshot, find, wait_for, read_tab, a click. */
async function brokenOn(allowed: Awaited<ReturnType<typeof allowing>>, open: (path: string) => Promise<Look>, label: string, path: string, inside: boolean): Promise<string[]> {
  const button = inside ? 'Press inside' : 'Press after';
  const words = inside ? 'Words inside the form' : 'Words after the forms';
  const look = await open(path);
  if (!look.content.includes(`button "${button}"`)) return [`snapshot ${label}`];
  const out: string[] = [];
  const tab = look.tab_id;
  if (!(await allowed('wait_for', { tab_id: tab, text: words, timeout_ms: 1500 })).text.includes('"met":true')) out.push(`wait_for ${label}`);
  if (!(await allowed('snapshot', { tab_id: tab, find: button })).text.includes(button)) out.push(`find ${label}`);
  if (!(await allowed('read_tab', { tab_id: tab })).text.includes(words)) out.push(`read_tab ${label}`);
  // A form's own field, through the form reader (forms.ts): the clobbering input itself.
  const field = /^field:(\w+)/.exec(label)?.[1];
  if (field && !(await allowed('read_form', { tab_id: tab })).text.includes(`Field ${field}`)) out.push(`read_form ${label}`);
  const ref = new RegExp(`button "${button}" \\[ref=(e\\d+)\\]`).exec(look.content)?.[1];
  if (!ref) return [...out, `no ref for ${button} ${label}`];
  const clicked = (await allowed('click', { tab_id: tab, ref })).text;
  if (!clicked.includes('Clicked')) out.push(`click ${label}: ${clicked.slice(0, 140)}`);
  return out;
}

test('a page that clobbers DOM properties never hides from the agent: each name, on a form and on the document, for snapshot, find, wait_for, read_tab and a click (#463)', async () => {
  test.setTimeout(1_500_000);
  await agentOn(async ({ allowed, open }) => {
    const broken: string[] = [];
    for (const n of FORM_NAMES) {
      broken.push(...(await brokenOn(allowed, open, `field:${n}`, `/clobber?form=${n}`, false)));
      broken.push(...(await brokenOn(allowed, open, `field:${n} inside`, `/clobber?form=${n}&inside=1`, true)));
    }
    for (const kind of ['img', 'form', 'embed']) for (const n of DOC_NAMES) broken.push(...(await brokenOn(allowed, open, `${kind}:${n}`, `/clobber?doc=${n}&kind=${kind}`, false)));
    console.log(`#463 broken: ${JSON.stringify(broken)}`);
    expect(broken).toEqual([]);
  });
});
