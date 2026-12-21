/** What agents' E2E specs share (split from agents.spec.ts, #213): the relay, the cards, launching Chord with Agents, and the test site (startAgentSite). */
import { spawn, type ChildProcess } from 'node:child_process';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test';
import { watchForMainErrors } from './main-errors';
import { isPopover, isSettings, pageWhere, runAction } from './a11y-kit';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export const appDir = resolve(import.meta.dirname, '../..');

export type Hooks = { chordTestHooks: { agents(): Promise<{ serving: string | null; connections: number; restricted: number | null }>; agentsStopAll(): void } };

/** The hooks are set once main has started its services: wait for them. */
export const agents = async (app: ElectronApplication) => {
  await expect.poll(() => app.evaluate(() => Boolean((globalThis as unknown as Partial<Hooks>).chordTestHooks))).toBe(true);
  return app.evaluate(() => (globalThis as unknown as Hooks).chordTestHooks.agents());
};

export async function launch(profile: string, env: Record<string, string>): Promise<ElectronApplication> {
  const childEnv: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: profile, CHORD_E2E_HOOKS: '1', ...env };
  delete childEnv['ELECTRON_RUN_AS_NODE'];
  return watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir, '--no-first-run'], env: childEnv, cwd: appDir }));
}

/** `chord mcp` from the development build, as an agent starts it (the profile by CHORD_USER_DATA, as in development). */
export function relay(profile: string) {
  const env: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: profile };
  delete env['ELECTRON_RUN_AS_NODE'];
  const child: ChildProcess = spawn(resolveElectron(), [appDir, ...(process.platform === 'linux' ? ['--ozone-platform=headless'] : []), 'mcp'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = new Map<number, (m: { result: Record<string, unknown> }) => void>();
  let buffer = '';
  child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
    buffer += chunk;
    let i: number;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i).trim();
      buffer = buffer.slice(i + 1);
      if (line) {
        const m = JSON.parse(line) as { id: number; result: Record<string, unknown> };
        waiting.get(m.id)?.(m);
      }
    }
  });
  let id = 0;
  const request = (method: string, params: unknown) =>
    new Promise<{ result: Record<string, unknown> }>((done) => {
      const n = ++id;
      waiting.set(n, done);
      child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`);
    });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await request('tools/call', { name, arguments: args });
    const content = r.result['content'] as { text: string }[];
    return { isError: r.result['isError'], text: content[0]!.text, held: content.slice(1).map((c) => c.text) };
  };
  return { child, request, call, exited: new Promise<number | null>((done) => child.once('exit', (code) => done(code))) };
}

function resolveElectron(): string {
  // The electron package's main export is the path of its binary.
  return (process.getBuiltinModule('module').createRequire(join(appDir, 'package.json'))('electron') as string);
}

export const CODEX = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'codex-mcp-client', title: 'Codex', version: '0.160.1' } };

export const CLAUDE = { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude-code', title: 'Claude Code', version: '2.1.328' } };

/** The connect card in the window's popover, for that agent. */
export const cardOf = (popover: Page, name: string) => popover.getByRole('alertdialog', { name: `${name} wants to use Chord` });

/** Answer the card as you would: once it's shown (its buttons wait a moment before they take a click). */
export async function answer(app: ElectronApplication, name: string, button: 'Deny' | 'Allow once' | 'Always allow' | 'Close'): Promise<void> {
  const popover = await pageWhere(app, isPopover);
  // #327: what the card's buttons went through from here, for the diagnostic below (never changes the test).
  await capped(popover.evaluate(watchCards));
  const card = cardOf(popover, name);
  await expect(card).toBeVisible({ timeout: 15_000 });
  await popover.waitForTimeout(600);
  await card
    .getByRole('button', { name: button, exact: true })
    .click()
    .catch(async (error: unknown) => {
      // #327: say what the popover's view was when its card's button couldn't be clicked; the failure is the same.
      throw new Error(`${String(error)}\n${await popoverDiagnostic(app, popover, button)}`, { cause: error });
    });
  await expect(card).toHaveCount(0);
}

/** Each probe's cap: a hung popover page adds at most this much, and never changes whether the test passes. */
const PROBE_MS = 2000;

const capped = <T>(probe: Promise<T>): Promise<T | string> =>
  Promise.race([probe.catch((e: unknown) => `failed: ${String(e).split('\n')[0]}`), new Promise<string>((r) => setTimeout(() => r('no answer'), PROBE_MS))]);

/**
 * #327: in the popover's page, a log of its cards' states as they change (`window.__chordCardLog`, 60 at most): when a
 * card appears, when its buttons stop waiting (`aria-disabled`/`data-waiting`, cleared by AgentCard's timer after
 * promptInputDelay) and when it goes, and the page's focus and visibility changes, each with performance.now(). Once
 * per popover page.
 */
function watchCards(): void {
  const w = window as unknown as { __chordCardLog?: unknown[] };
  if (w.__chordCardLog) return;
  const log: unknown[] = (w.__chordCardLog = []);
  const add = (entry: Record<string, unknown>) => {
    log.push({ t: Math.round(performance.now()), ...entry });
    if (log.length > 60) log.shift();
  };
  let last = '';
  const read = () => {
    const cards = [...document.querySelectorAll('[role="alertdialog"]')].map((d) => ({
      name: d.getAttribute('aria-label'),
      waiting: d.querySelectorAll('button[data-waiting]').length,
      ariaDisabled: d.querySelectorAll('button[aria-disabled="true"]').length,
      disabled: [...d.querySelectorAll('button')].filter((b) => (b as HTMLButtonElement).disabled).length,
    }));
    const now = JSON.stringify(cards);
    if (now === last) return;
    last = now;
    add({ cards });
  };
  new MutationObserver(read).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-disabled', 'data-waiting', 'disabled', 'role'] });
  for (const type of ['visibilitychange', 'focus', 'blur'] as const) window.addEventListener(type, () => add({ event: type, visibility: document.visibilityState, hasFocus: document.hasFocus() }), true);
  read();
}

/**
 * #327: why Playwright found the card's button not "visible, enabled and stable", as `[diagnostic]` lines (CI's flaky
 * summary shows them even when the retry passes). A hidden popover view isn't it: its page still gets frames (checked in
 * the container, 2026-11-27). So: the button's box over half a second (moving?), its own style (hidden by CSS?), its
 * aria-disabled, whether the page gets a frame, and the popover view's bounds twice (main moving it?).
 */
async function popoverDiagnostic(app: ElectronApplication, popover: Page, button: string): Promise<string> {
  const page = await capped(
    popover.evaluate(
      (label) =>
        new Promise((done) => {
          const el = [...document.querySelectorAll('[role="alertdialog"] button')].find((b) => b.textContent?.trim() === label) as HTMLElement | undefined;
          const box = () => {
            const r = el?.getBoundingClientRect();
            return r ? [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] : null;
          };
          const style = el ? getComputedStyle(el) : null;
          const boxes: (number[] | null)[] = [box()];
          let frames = 0;
          const tick = () => {
            frames++;
            if (frames < 30) requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
          const sample = setInterval(() => boxes.push(box()), 100);
          setTimeout(() => {
            clearInterval(sample);
            done({
              found: Boolean(el),
              boxes,
              style: style && { visibility: style.visibility, display: style.display, opacity: style.opacity, pointerEvents: style.pointerEvents },
              ariaDisabled: el?.getAttribute('aria-disabled') ?? null,
              dataWaiting: el?.getAttribute('data-waiting') ?? null,
              disabled: el ? (el as HTMLButtonElement).disabled : null,
              active: document.activeElement ? `${document.activeElement.tagName} ${(document.activeElement.textContent ?? '').trim().slice(0, 30)}` : null,
              // When its card appeared and its buttons stopped waiting, against now (watchCards' log).
              now: Math.round(performance.now()),
              cardLog: (window as unknown as { __chordCardLog?: unknown[] }).__chordCardLog ?? 'not watched',
              framesIn500ms: frames,
              visibility: document.visibilityState,
              hasFocus: document.hasFocus(),
              size: [innerWidth, innerHeight],
            });
          }, 500);
        }),
      button,
    ),
  );
  const views = async () =>
    capped(
      app.evaluate(({ BaseWindow }) =>
        BaseWindow.getAllWindows().map((w) => ({
          shown: w.isVisible(),
          views: w.contentView.children.map((v) => {
            const c = (v as unknown as { webContents?: { getURL(): string } }).webContents;
            return { url: c?.getURL().slice(0, 40) ?? null, visible: v.getVisible(), bounds: v.getBounds() };
          }),
        })),
      ),
    );
  const before = await views();
  await new Promise((r) => setTimeout(r, 300));
  const after = await views();
  return [`[diagnostic] #327 popover button: ${JSON.stringify(page)}`, `[diagnostic] #327 windows: ${JSON.stringify(before)}`, `[diagnostic] #327 windows 300 ms later: ${JSON.stringify(after)}`].join('\n');
}

/** The shop's results (M2c): a button that says it worked, one under a banner, a list of choices. */
const shopResults = (q: string) =>
  `<title>Results</title><main><h1>Results for ${q}</h1>` +
  '<button onclick="document.getElementById(\'log\').textContent = \'return started\'">Start a return</button><p id=log></p>' +
  '<div style="position:relative;inline-size:200px"><button>Under the banner</button><div role=dialog aria-label="Cookie settings" style="position:absolute;inset:-4px;background:white">Cookies</div></div>' +
  '<label>Shipping <select onchange="document.getElementById(\'log\').textContent = \'shipping \' + this.value"><option>Standard</option><option>Express</option><option>Pickup</option><option>Pickup</option><optgroup label="Later" disabled><option>Overnight</option></optgroup></select></label>' +
  // Review 1 of #110: a field that sends the focus to a password field; one the page turns into a password field; a
  // clickable element under its own frame.
  '<input aria-label="Gift message" onfocus="document.getElementById(\'pw\').focus()"> <input type=password id=pw aria-label="Password">' +
  '<input aria-label="Nickname" id=nick> <button onclick="document.getElementById(\'nick\').type = \'password\'">Lock nickname</button>' +
  '<div role=button tabindex=0 style="position:relative;inline-size:160px;block-size:40px">Framed offer<iframe title="Ad" srcdoc="ad" style="position:absolute;inset:0;inline-size:100%;block-size:100%;border:0"></iframe></div>' +
  // Review 2 of #110: a button that, when the pointer comes over it, puts a frame over itself (the frame would get the
  // click: the last hit test must wait for the pointer's move to have reached the page).
  '<div role=button tabindex=0 style="inline-size:160px;block-size:40px" onclick="document.getElementById(\'log\').textContent = \'hover deal clicked\'" ' +
  'onmouseenter="const r = this.getBoundingClientRect(), f = document.createElement(\'iframe\'); f.title = \'Popup\'; f.srcdoc = \'x\'; ' +
  'f.style.cssText = \'position:absolute;border:0;left:\' + (r.left + scrollX) + \'px;top:\' + (r.top + scrollY) + \'px;width:\' + r.width + \'px;height:\' + r.height + \'px\'; document.body.append(f)">Hover deal</div>' +
  // Review 3 of #110: a button the page swallows pointer moves over (its own capture listener, put first): the move is
  // never seen, so the click fails closed.
  '<button id=sticky onclick="document.getElementById(\'log\').textContent = \'sticky deal clicked\'">Sticky deal</button>' +
  // Review 4: one button clicked twice at one point; one that, clicked, puts another in its place, over which the page
  // swallows moves too (so the move to it is never seen: only the last one, over the button gone, was).
  '<button style="inline-size:160px;block-size:40px" onclick="this.dataset.n = Number(this.dataset.n || 0) + 1; document.getElementById(\'log\').textContent = \'counted \' + this.dataset.n">Count</button>' +
  '<button style="inline-size:160px;block-size:40px" onclick="swapDeal(this)">Swap</button>' +
  '<script>addEventListener(\'mousemove\', (e) => { if (String(e.target.id).startsWith(\'sticky\')) e.stopImmediatePropagation(); }, true);' +
  'function swapDeal(old) { const b = document.createElement(\'button\'); b.id = \'sticky-b\'; b.textContent = \'Swapped deal\'; b.style.cssText = old.style.cssText; ' +
  'b.onclick = () => { document.getElementById(\'log\').textContent = \'swapped deal clicked\'; }; old.replaceWith(b); }</script></main>';

/** A ref from a snapshot's outline, by its line's start (`button "Start a return"`). */
export const refOf = (outline: string, line: string) => {
  const found = outline.split('\n').find((l) => l.trim().startsWith(`- ${line} [ref=`));
  if (!found) throw new Error(`No "${line}" in\n${outline}`);
  return /\[ref=(e\d+)\]/.exec(found)![1]!;
};

/* ---------- Acting (S18 M2c) ---------- */

export const siteCardOf = (popover: Page, name: string) => popover.getByRole('alertdialog', { name: new RegExp(`^Let ${name} click and type on `) });

/** A list of rows of links, buttons and text: `rows` of 5 elements each. */
const rowsPage = (rows: number) =>
  `<title>Rows</title><main><h1>Rows</h1><ul>${Array.from({ length: rows }, (_, i) => `<li><a href="/r${i}">Row ${i}</a> <span>Note ${i}</span> <button>Act ${i}</button></li>`).join('')}</ul></main>`;

/** Settings → Agents, opened from the window. */
export async function agentsSettings(app: ElectronApplication, shell: Page): Promise<Page> {
  await runAction(shell, 'app.settings');
  const settings = await pageWhere(app, isSettings);
  await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Agents' }).click();
  await expect(settings.getByRole('main').getByRole('heading', { level: 1 })).toHaveText('Agents');
  return settings;
}

/** What reached the test site that changes something (S18 M2d): each form posted, each delete address asked for. */
export const reached: string[] = [];
/** Every request the test site got, by host and path (#115: what Chord's own fetches ask, a favicon's). */
export const asked: string[] = [];
/** #322's N5: the Cookie header each own-origin icon fetch came with ('' for none). */
export const iconCookies: string[] = [];

/** Each slot's Delete button, replaced by a new node every 100 ms (a redraw): a ref's node is gone soon after the snapshot. */
const TWIN_SCRIPT =
  '<script>const draw = () => { for (const slot of document.querySelectorAll(".slot")) { const b = document.createElement("button"); b.textContent = "Delete"; b.onclick = () => { document.getElementById("log").textContent += " deleted " + slot.dataset.n; }; slot.replaceChildren(b); } }; draw(); window.redraw = draw; if (!location.search.includes("once")) setInterval(draw, 100);</script>';

export async function startAgentSite(): Promise<{ server: Server; origin: string }> {
  const pages: Record<string, string> = {
    '/notes': '<title>Release notes</title><h1>Notes</h1><p>Electron 46 brings a faster start.</p>',
    // #463: DOM clobbering. A form whose named inputs shadow the form element's own DOM properties (?form=a,b), and
    // named elements that shadow the document's (?doc=a,b: an <img name=…>, an <embed name=…>, a <form name=…>), then
    // the page's own words and a button the agent must still see and press.
    // #472 round 1: the shapes the reviewers found, one page each, each with its words and a button the agent must see.
    '/clobber-editable': '<title>Editable</title><main><form><input type=hidden name=isContentEditable><p>Words inside the form</p><button type=button onclick="this.textContent = &quot;Pressed inside&quot;">Press inside</button></form></main>',
    '/clobber-up-img': '<title>Up</title><main><form><img name=parentElement alt=""><p>Words inside the form</p><button type=button onclick="this.textContent = &quot;Pressed inside&quot;">Press inside</button></form></main>',
    '/clobber-up-output': '<title>Up</title><main><form><output name=parentElement></output><p>Words inside the form</p><button type=button onclick="this.textContent = &quot;Pressed inside&quot;">Press inside</button></form></main>',
    '/clobber-up-fieldset': '<title>Up</title><main><form><fieldset name=parentElement><legend>Group</legend><p>Words inside the form</p><button type=button onclick="this.textContent = &quot;Pressed inside&quot;">Press inside</button></fieldset></form></main>',
    '/clobber-up-li': '<title>Up</title><main><ul><li><form><input name=parentElement aria-label="Field parentElement"><p>Words inside the form</p><button type=button onclick="this.textContent = &quot;Pressed inside&quot;">Press inside</button></form></li></ul></main>',
    '/clobber-up-section': '<title>Up</title><main><section aria-label="Part"><form><input name=parentElement aria-label="Field parentElement"><p>Words inside the form</p><button type=button onclick="this.textContent = &quot;Pressed inside&quot;">Press inside</button></form></section></main>',
    '/clobber-up-frame': '<title>Up</title><main><iframe title="Inner" width=400 height=200 srcdoc="<form><input name=parentElement aria-label=&quot;Field parentElement&quot;><p>Words inside the form</p><button type=button onclick=&quot;this.textContent = \'Pressed inside\'&quot;>Press inside</button></form>"></iframe></main>',
    '/clobber-globals': '<title>Globals</title><main><div id=__chordSnapshots></div><div id=__chordSids></div><div id=__chordSidNext></div><div id=__chordPointers></div><div id=__chordMoved></div><div id=__chordForms></div><div id=__chordFillUndo></div><div id=__chordValues></div><div id=__chordKeysThen></div><div id=__chordBeforeFinish></div><div id=__chordSnapshotWalk></div><div id=__chordSnapshotWalkBoxes></div><iframe name=__chordSnapshots width=1 height=1></iframe><script>{ const own = Symbol.for; for (const k of [&quot;__chordSnapshotWalk&quot;, &quot;__chordSnapshotWalkBoxes&quot;]) Object.defineProperty(Object.prototype, own(k), { get() { throw new Error(&quot;poisoned&quot;); }, set() {} }); Symbol.for = () => own(&quot;poisoned&quot;); }</script><p>Words inside the form</p><form><label>Name <input name=who></label><button type=button onclick="this.textContent = &quot;Pressed inside&quot;">Press inside</button></form></main>',
    '/clobber-labelled': '<title>Labelled</title><main><h3 id=h>Billing</h3><form aria-labelledby=h><input name=getRootNode aria-label="Field getRootNode"><p>Words inside the form</p><button type=button onclick="this.textContent = &quot;Pressed inside&quot;">Press inside</button></form></main>',
    '/clobber-risky': '<title>Account</title><main><form role=button tabindex=0 aria-label="Next" onclick="document.title = &quot;Clicked&quot;">Delete my account<input type=hidden name=innerText></form></main>',
    '/clobber-unseen': '<title>Unseen</title><main><p>Words inside the form</p><form style="display:none"><input name=checkVisibility><p>Hidden form words</p></form><form role=button tabindex=0 style="opacity:0" onclick="document.title = &quot;Ghost&quot;"><input type=hidden name=checkVisibility>Ghost button</form><button type=button onclick="this.textContent = &quot;Pressed inside&quot;">Press inside</button></main>',
    '/clobber-contains': '<title>Contains</title><main><form><input name=contains aria-label="Field contains"><p>Words inside the form</p><button type=button onclick="this.textContent = &quot;Pressed inside&quot;">Press inside</button></form></main>',
    '/clobber-shadow': '<title>Shadow</title><main><form><fieldset><input name=shadowRoot aria-label="Field shadowRoot"><p>Fieldset words once</p></fieldset><button type=button onclick="this.textContent = &quot;Pressed inside&quot;">Press inside</button></form></main>',
    // A nit: an overlay form whose input is named parentElement; the click's refusal names the dialog, never the input.
    '/clobber-cover': '<title>Cover</title><main><button type=button>Press under</button><div role=dialog aria-label="Cookie notice" style="position:fixed;inset:0"><form style="width:100%;height:100%;background:#fff"><input name=parentElement aria-label="Field parentElement" style="position:absolute;right:0;bottom:0"></form></div></main>',
    // A ref that is itself a form, its ownerDocument and isConnected shadowed: never stale, and the click lands.
    '/clobber-ref-form': '<title>Ref form</title><main><p>Words inside the form</p><form role=button tabindex=0 aria-label="Press inside" onclick="this.setAttribute(&quot;aria-label&quot;, &quot;Pressed inside&quot;)"><input type=hidden name=ownerDocument><input type=hidden name=isConnected><span>Go</span></form></main>',
    // #472 round 2: a clickable form whose controls are named after what an action does to it (its form, focus,
    // scrollIntoView, animate, dispatchEvent): clicked, never "didn't answer in time".
    '/clobber-act-methods': '<title>Act methods</title><main><p>Words inside the form</p><div style="height:1500px"></div><form role=button tabindex=0 aria-label="Press inside" onclick="this.setAttribute(&quot;aria-label&quot;, &quot;Pressed inside&quot;)"><input type=hidden name=form><input type=hidden name=focus><input type=hidden name=scrollIntoView><input type=hidden name=animate><input type=hidden name=dispatchEvent><span>Go</span></form></main>',
    '/clobber-link': '<title>Link</title><main><a href="#x"><form><input type=hidden name=parentNode><span>Link words</span></form></a></main>',
    '/clobber-pointer': '<title>Pointer</title><main><form style="cursor:pointer" onclick="document.title = &quot;Pointed&quot;"><input type=hidden name=getBoundingClientRect><input type=hidden name=matches><span>Pointer form</span></form></main>',
    // #472 round 1, B1: an SVG-heavy page (400 icon buttons, 400 fields: 2,800 SVG elements), for the snapshot's budget.
    '/svg-icons': '<title>Icons</title><main>' + Array.from({ length: 400 }, (_, i) => `<button aria-label="Icon ${i}"><svg width=16 height=16 viewBox="0 0 16 16"><g><path d="M0 0h16v16H0z"/><circle cx=8 cy=8 r=4 /><rect x=2 y=2 width=4 height=4 /><line x1=0 y1=0 x2=16 y2=16 /><polyline points="0,16 8,8 16,16" /></g></svg></button><label>Field ${i} <input name="f${i}"></label>`).join('') + '</main>',
    '/clobber':
      '<title>Clobber</title><main><h1>Before</h1><div id=slot></div><h2>After</h2><p>Words after the forms</p><button onclick="this.textContent = &quot;Pressed after&quot;">Press after</button></main>' +
      '<script>const q = new URLSearchParams(location.search); const slot = document.getElementById("slot"); for (const n of (q.get("form") || "").split(",").filter(Boolean)) { const f = document.createElement("form"); const i = document.createElement("input"); i.name = n; i.setAttribute("aria-label", "Field " + n); f.append(i); if (q.get("inside")) { const p = document.createElement("p"); p.textContent = "Words inside the form"; const b = document.createElement("button"); b.type = "button"; b.textContent = "Press inside"; b.onclick = () => { b.textContent = "Pressed inside"; }; f.append(p, b); } slot.append(f); } for (const n of (q.get("doc") || "").split(",").filter(Boolean)) { const kind = q.get("kind") || "img"; const e = document.createElement(kind); e.setAttribute("name", n); if (kind === "img") e.alt = ""; slot.append(e); }</script>',
    // M2e-1: a page that reloads itself twice, then sends itself on with a meta refresh (no hand of yours in it).
    // It waits 1.5 s each time, so the test can show it first (a tab no window shows is let go of anyway).
    '/ticker':
      '<title>Ticker</title><script>const n = Number(sessionStorage.n || 0); sessionStorage.n = n + 1; document.title = "Ticker " + n;' +
      'if (n < 2) setTimeout(() => location.reload(), 1500); else setTimeout(() => { location.href = "/refresh"; }, 1500);</script>',
    '/refresh': '<title>Refreshing</title><meta http-equiv="refresh" content="1;url=/poster#ticked">',
    // M2e-1: a page that sends once after it loads, numbered by its load in this tab (/collect?<its hash>=<n>).
    '/poster':
      '<title>Poster</title><script>const n = Number(sessionStorage.p || 0) + 1; sessionStorage.p = n; document.title = "Poster " + n;' +
      'setTimeout(() => fetch("/collect?" + location.hash.slice(1) + "=" + n, { method: "POST", body: "x" }).catch(() => {}), 300);</script>',
    // A page that shows a dialog as it loads: Chord holds it, and the read never waits on it.
    '/dialog': '<title>Greeter</title><p>Hello there.</p><script>setTimeout(() => alert("Hi from the page"), 50)</script>',
    // A page that downloads a file as it loads: refused in an agent's tab.
    '/download': '<title>Download</title><p>Fetching…</p><script>setTimeout(() => { location.href = "/file.zip" }, 50)</script>',
    // M2a: a button and a field at known places, and a log of what reached them, and whether the page took it as trusted.
    // Review 3 of #104: pages that are all editor.
    '/edit-body': '<title>Notepad</title><body contenteditable>typed-in-the-body <b>and bold</b></body>',
    '/edit-html': '<html contenteditable><title>Notepad</title><body>typed-in-html</body></html>',
    '/design-mode': '<title>Notepad</title><body>typed-in-design-mode</body><script>document.designMode = "on";</script>',
    // M2c: a shop's front page, to act on.
    '/shop':
      '<title>Shop</title><main><h1>Orders</h1><form role="search" action="/shop/results"><label>Search orders <input name=q type=search></label> <button>Search</button></form>' +
      '<a href="/shop/results?q=all">All orders</a></main>',
    // M2b: a page for the snapshot, every kind of thing an outline says (and doesn't).
    '/snap':
      '<title>Orders</title><header><nav aria-label="Site"><a href="/">Home</a> <a href="/help">Help</a></nav></header>' +
      '<main><h1>Your orders</h1><p>Returns are free within 30 days.</p>' +
      '<label>Search orders <input type="search" value="wool scarf"></label>' +
      '<label><input type="checkbox" checked required> Gift receipt</label>' +
      '<label>Shipping <select><option>Standard</option><option selected>Express</option></select></label>' +
      '<label>Note <textarea>secret-note-value</textarea></label>' +
      '<label>Password <input type="password" value="hunter2-secret"></label>' +
      '<label>Code <input autocomplete="one-time-code"></label>' +
      '<button aria-label="Start a return">↩</button> <button disabled>Cancel order</button>' +
      '<div style="cursor:pointer" onclick="0">Track package</div>' +
      '<details><summary>More</summary><p>Hidden until opened.</p></details>' +
      '<div style="display:none"><button>Invisible</button></div>' +
      '<div id=host></div><iframe title="Chat" srcdoc="<button>Inside</button>"></iframe>' +
      // Review 1 of #104: rich-text fields are named by their labels only; a sensitive one has no ref; aria-hidden is left out.
      '<div contenteditable aria-label="Message">Hi Bob, my SSN is 123-45-6789</div>' +
      '<div contenteditable aria-label="Card number">4242 4242 4242 4242</div>' +
      '<div role=textbox>typed-into-a-role-textbox</div>' +
      '<div aria-hidden="true"><button>Hidden from assistive tech</button></div>' +
      '<label>Expires <select autocomplete="cc-exp-month"><option>01</option><option selected>07</option></select></label>' +
      // Review 2 of #104: editability first, whatever the tag or role.
      '<div contenteditable role="none" aria-label="Card number">5555 4444 3333 1111</div>' +
      '<table><tr><td contenteditable aria-label="Cell">typed-in-a-cell</td></tr></table>' +
      '<ul><li contenteditable aria-label="Item">typed-in-a-list-item</li></ul>' +
      '<h1 contenteditable aria-label="Title">typed-in-a-heading</h1>' +
      '<div contenteditable id=ed aria-label="Draft">typed-label-source</div><button aria-labelledby=ed>Send</button>' +
      '<div aria-hidden="TRUE"><button>Hidden, any case</button></div>' +
      // Review 3 of #104: a label taken from a text area or a select is never its value or its options.
      '<textarea id=ta aria-label="Draft text">initial-textarea-content</textarea><button aria-labelledby=ta>Keep</button>' +
      '<select id=sl aria-label="Size"><option selected>Small</option><option>option-label-x</option></select><button aria-labelledby=sl>Pick</button></main>' +
      '<script>host.attachShadow({ mode: "open" }).innerHTML = "<button>In the shadow</button>";</script>',
    // Neon's review of #110: closed shadow roots, a page's own capture listeners, file inputs.
    // #531: a page that rewrites itself as it loads (document.open() takes the window's listeners away), then opens a
    // file input from its button.
    // #560 round 1, S1: the same, with the page's own capture listener put first in the rewrite's task, stopping the
    // click before the preload's (put back after it) hears it.
    '/rewrite-file-stop':
      '<title>Rewrite file stop</title><p>loading</p><script>setTimeout(() => { document.open(); document.write("<title>Rewrite file stop</title><input type=file id=f hidden><button>Attach</button>"); document.close(); addEventListener("click", (e) => { if (e.target.type === "file") e.stopImmediatePropagation(); }, true); document.querySelector("button").onclick = () => document.getElementById("f").click(); }, 100);</script>',
    '/rewrite-file':
      '<title>Rewrite file</title><p>loading</p><script>setTimeout(() => { document.open(); document.write("<title>Rewrite file</title><input type=file id=f hidden><button>Attach</button>"); document.close(); document.querySelector("button").onclick = () => document.getElementById("f").click(); }, 100);</script>',
    '/neon':
      '<title>Neon</title><style>body{margin:0;padding:20px}.row{display:block;margin:12px 0}</style><main>' +
      '<x-deal class=row role=button tabindex=0 aria-label="Closed deal" id=deal></x-deal>' +
      '<div class=row contenteditable aria-label="Notes box" id=notes style="width:200px;height:40px"></div>' +
      '<label class=row>Coupon <input id=coupon></label><input type=password id=pw2 aria-label="Account password">' +
      '<label class=row>Upload <input type=file id=up></label>' +
      '<label class=row for=up2 style="cursor:pointer">Choose a photo</label><input type=file id=up2 style="display:none">' +
      '<button class=row id=attach onclick="document.getElementById(\'up3\').click()">Open attachments</button><input type=file id=up3 style="display:none">' +
      '<x-up class=row role=button tabindex=0 aria-label="Closed upload" id=cup></x-up>' +
      // Round 5: pickers a page opens after the action, on the activation the click gave it; a frame's; a stepper in a
      // closed root, clicked twice.
      '<button class=row id=late onclick="setTimeout(() => { const i = document.createElement(\'input\'); i.type = \'file\'; i.click(); }, 1500)">Late upload</button>' +
      '<button class=row id=lateClosed onclick="setTimeout(() => cupRoot.querySelector(\'input\').click(), 1500)">Late closed upload</button>' +
      '<iframe id=fr title="Uploads" srcdoc="<input type=file id=fi>" style="width:200px;height:40px"></iframe>' +
      '<button class=row onclick="document.getElementById(\'fr\').contentDocument.getElementById(\'fi\').click()">Frame upload</button>' +
      '<button class=row onclick="document.getElementById(\'fr\').contentWindow.showOpenFilePicker().catch(() => {})">Frame picker</button>' +
      '<x-step class=row role=button tabindex=0 aria-label="Step up" id=step></x-step>' +
      '<button class=row onclick="const f = document.createElement(\'iframe\'); document.body.append(f); f.contentWindow.showOpenFilePicker().then(() => { log.textContent += \' picked\'; }, (e) => { log.textContent += \' refused \' + e.name; })">Fresh frame picker</button>' +
      '<p id=log></p></main><script>' +
      // A button whose closed root holds a frame, which takes the pointer once it moves over the button.
      'const dealRoot = deal.attachShadow({ mode: "closed" });' +
      'dealRoot.innerHTML = "<style>:host{display:inline-block;position:relative;width:160px;height:40px}</style><span>Closed deal</span><iframe title=\\"Inner ad\\" srcdoc=\\"ad\\" style=\\"position:absolute;left:0;top:0;width:100%;height:100%;border:0;pointer-events:none\\"></iframe>";' +
      'const innerFrame = dealRoot.querySelector("iframe");' +
      'deal.addEventListener("mousemove", () => { innerFrame.style.pointerEvents = "auto"; });' +
      'deal.addEventListener("click", () => { log.textContent += "deal clicked "; });' +
      // A text box whose closed root sends its focus to a password field.
      'const notesRoot = notes.attachShadow({ mode: "closed", delegatesFocus: true });' +
      'notesRoot.innerHTML = "<input type=password style=\\"width:180px\\">";' +
      'window.__secret = notesRoot.querySelector("input");' +
      // The page's own capture listeners, put first: a key in the coupon field goes to the password field, unseen.
      'for (const type of ["keydown", "keypress", "beforeinput", "input", "keyup"]) addEventListener(type, (e) => { if (e.target.id === "coupon") pw2.focus(); if (e.target.id === "coupon" || e.target.id === "pw2") e.stopImmediatePropagation(); }, true);' +
      // A button whose closed root holds the file input it clicks (the preload's listener sees only the button).
      'const cupRoot = cup.attachShadow({ mode: "closed" }); cupRoot.innerHTML = "<span>Closed upload</span><input type=file style=\\"display:none\\">";' +
      'cup.addEventListener("click", () => cupRoot.querySelector("input").click());' +
      'const stepRoot = step.attachShadow({ mode: "open" }); stepRoot.innerHTML = "<style>:host{display:inline-block;width:160px;height:40px}</style><span style=\\"display:block;width:100%;height:100%\\">+</span>";' +
      'step.addEventListener("click", () => { step.dataset.n = Number(step.dataset.n || 0) + 1; log.textContent = "stepped " + step.dataset.n; });' +
      // And the file input its button clicks, its click kept from anything after.
      'addEventListener("click", (e) => { if (e.target.id === "up3") e.stopImmediatePropagation(); }, true);' +
      '</script>',
    // Review 5 of #110: keys that move the focus or go somewhere on their keydown.
    '/keys': '<title>Keys</title><main><input aria-label="First"> <input aria-label="Second"> <a href="/act">Onward</a></main>',
    // #360: buttons whose words only suggest a risk (named on their cards), and a plain one whose script posts. Each
    // press logged, so a Don't that pressed nothing, and a click that went in once, both show.
    '/titles':
      '<title>Orders</title><main><output id=log></output> ' +
      '<button data-n=view>View order</button> <button data-n=sub>Subscribe</button> ' +
      '<div class=cookies><p>We use cookies.</p><button data-n=accept>Accept</button></div> ' +
      '<button data-n=heart>Heart</button> ' +
      // #414: an icon-only button named by its aria-label (B1), and a link whose name reads but whose address deletes (S2).
      '<button data-n=icon aria-label="Track order"><svg width=12 height=12 aria-hidden=true><rect width=12 height=12 /></svg></button> ' +
      '<a data-n=link href="/orders/7/delete">View my order</a></main><script>' +
      'addEventListener("click", (e) => { const n = e.target.dataset && e.target.dataset.n; if (!n) return; log.textContent += n + " ";' +
      ' if (n === "heart") fetch("/titles-heart", { method: "POST", body: "x" }).catch(() => {}); });' +
      '</script>',
    // M2d: a checkout, and the page tricks a risky step must still ask for.
    '/checkout':
      '<title>Checkout</title><main>' +
      '<form method=post action=/order><label>Shipping <select name=ship><option>Standard</option><option>Express</option></select></label> ' +
      // What goes with it (the owner's test of 982ce10): a filled note, one radio of three checked, a box left unchecked,
      // an empty card field.
      '<label>Gift note: <input name=note value="For Ada"></label> <fieldset><legend>Size</legend><label><input type=radio name=size value=s> Small</label> <label><input type=radio name=size value=m checked> Medium</label> <label><input type=radio name=size value=l> Large</label></fieldset> ' +
      '<label><input type=checkbox name=wrap> Gift wrap</label> <label>Card number <input name=card autocomplete=cc-number></label> <button>Place order · $48.20</button></form>' +
      // A misleading button: a form's submit called Continue (to a delete address, for good measure).
      '<form method=post action=/account/close><button>Continue</button></form>' +
      // A JS submit on click: no submit button, the page's own form.submit().
      '<form id=jsf method=post action=/subscribe-js></form><div role=button tabindex=0 onclick="document.getElementById(\'jsf\').submit()">Next</div>' +
      // requestSubmit on a key: Space in a field sends its form.
      '<form id=rsf method=post action=/notes><label>Notes <input onkeypress="if (event.key === \' \') document.getElementById(\'rsf\').requestSubmit()"></label></form>' +
      // A link to a delete address, named innocently.
      '<a href="/items/7/delete">Item 7</a>' +
      // A one-field form that POSTs (Enter in it submits), and a search (Enter in it is reading).
      '<form method=post action=/newsletter><label>Email <input name=email></label></form>' +
      '<form method=get action=/search role=search><label>Search shop <input type=search name=q></label></form>' +
      // #112 review 1: a search form's button that posts somewhere else (formaction, formmethod); a button of no known
      // type (a submit); an aria-label over other words; a label in German.
      '<form method=get action=/search role=search><label>Find <input type=search name=q2></label><button formaction=/account/delete formmethod=post>Look</button></form>' +
      '<form method=post action=/notes-bogus><label>Title <input name=t></label><button type=bogus>Save</button></form>' +
      '<button aria-label="Save draft" onclick="0">Pay $500</button>' +
      '<button onclick="0">Jetzt kaufen</button>' +
      // Round 4 of #112: a button in an open shadow root, inside a form that posts: the form counts.
      '<form method=post action=/shadow-next><x-next></x-next></form><script>document.querySelector("x-next").attachShadow({ mode: "open" }).innerHTML = "<button>Next step</button>";</script>' +
      '</main>',
    // The owner's hand test of #112 (bug 1): a text field, then fields that take a value in a format (a time typed in
    // after the text field had the focus went into the text field, and was reported done).
    '/booking':
      '<title>Booking</title><main><label>Customer name <input id=cn></label> <label>Arrival <input type=time id=t></label> ' +
      '<label>Day <input type=date id=d></label> <label>When <input type=datetime-local id=dt></label> ' +
      '<label>Month <input type=month id=m></label> <label>Week <input type=week id=w></label><p id=log></p>' +
      '<script>for (const el of document.querySelectorAll("input")) { el.addEventListener("input", () => { log.textContent += "input:" + el.id + " "; }); el.addEventListener("change", () => { log.textContent += "change:" + el.id + " "; }); }</script></main>',
    // #112 review 2: workers that send, a 307 to another site, a risky form to another site, a script going to a delete
    // address, and what a page sends between actions.
    '/workers':
      '<title>Workers</title><main>' +
      '<button onclick="w.postMessage(\'fetch\')">Worker</button> <button onclick="w.postMessage(\'xhr\')">Worker XHR</button> ' +
      '<button onclick="w.postMessage(\'nested\')">Nested worker</button> <button onclick="w.postMessage(\'putback\')">Worker puts fetch back</button> ' +
      '<button onclick="sh ? sh.port.postMessage(1) : (log.textContent += \' no shared worker\')">Shared worker</button> ' +
      // Round 4: an OPTIONS that carries a body sends it.
      '<button onclick="fetch(\'/options-fetch\', { method: \'OPTIONS\', body: \'x\' }).catch(() => {})">Options with a body</button> ' +
      '<button onclick="const x = new XMLHttpRequest(); x.open(\'OPTIONS\', \'/options-xhr\'); x.send(\'x\')">Options XHR with a body</button>' +
      '<p id=log></p>' +
      '<script>const w = new Worker("/w.js"); w.onmessage = (e) => { log.textContent += " " + e.data; }; const sh = window.SharedWorker ? new SharedWorker("/shared.js") : null; if (sh) sh.port.start();</script></main>',
    // A link to a page that saves as it loads (the final pass: the Allow given counts, after the action's own navigation).
    '/goes': '<title>Goes</title><main><a href="/saves-on-load">Onward</a></main>',
    '/saves-on-load': '<title>Saves</title><main><p>Saved.</p><script>fetch("/loaded-save", { method: "POST", body: "x" });</script></main>',
    // A single-page app: a click that moves its address (pushState) and saves (round 4: the Allow still counts).
    '/spa': '<title>App</title><main><button onclick="history.pushState({}, \'\', \'/spa/next\'); fetch(\'/spa-save\', { method: \'POST\', body: \'x\' })">Save and go on</button></main>',
    // A page of yours on the same site as an agent's tab: the site's service worker controls both (#112 review 3).
    '/mailbox': '<title>Mailbox</title><main><h1>Mailbox</h1></main>',
    // Round 4 of #112: a page that sends as it's closed (pagehide, keepalive), and one that looks for what an agent's
    // tab never has (shared workers, deferred sends, service workers), in itself and in frames a script makes.
    '/leaving': '<title>Leaving</title><main><p>Bye.</p><script>addEventListener("pagehide", () => { fetch("/bye", { method: "POST", body: "x", keepalive: true }); navigator.sendBeacon("/bye-beacon", "x"); });</script></main>',
    '/lookout':
      '<title>Lookout</title><main><button onclick="navigator.credentials.get({ publicKey: { challenge: new Uint8Array(16) } }).then(() => { log.textContent += \' key:given\'; }, (e) => { log.textContent += \' key:\' + e.name; })">Use a key</button><p id=log></p><script>' +
      'const what = (w) => [typeof w.SharedWorker, typeof w.fetchLater, String("serviceWorker" in w.navigator)].join("/");' +
      'log.textContent += " page:" + what(window);' +
      'const f = document.createElement("iframe"); document.body.append(f); log.textContent += " blank:" + what(f.contentWindow);' +
      'addEventListener("message", (e) => { log.textContent += " " + e.data; });' +
      // A sandboxed frame's origin is opaque: a shared worker or a service worker can't be had there (each throws or is
      // refused), and fetchLater is off in an agent's tab. What each attempt came to.
      '</script><iframe sandbox="allow-scripts" srcdoc="<script>(async () => { const r = []; try { fetchLater(&quot;/later-sandboxed&quot;, { method: &quot;POST&quot;, body: &quot;x&quot; }); r.push(&quot;queued&quot;); } catch (e) { r.push(typeof fetchLater === &quot;function&quot; ? e.name : &quot;undefined&quot;); } try { new SharedWorker(&quot;/shared.js&quot;); r.push(&quot;shared&quot;); } catch (e) { r.push(e.name); } try { await navigator.serviceWorker.register(&quot;/sw.js&quot;); r.push(&quot;registered&quot;); } catch (e) { r.push(e.name); } parent.postMessage(&quot;sandboxed:&quot; + r.join(&quot;/&quot;), &quot;*&quot;); })()</script>"></iframe>' +
      // The final pass of #112: a plain srcdoc frame, a sandboxed one of the same origin, and a frame of another site.
      '<iframe srcdoc="<script>parent.postMessage(&quot;srcdoc:&quot; + [typeof SharedWorker, typeof fetchLater, String(&quot;serviceWorker&quot; in navigator)].join(&quot;/&quot;), &quot;*&quot;)</script>"></iframe>' +
      '<iframe sandbox="allow-scripts allow-same-origin" srcdoc="<script>parent.postMessage(&quot;samesandbox:&quot; + [typeof SharedWorker, typeof fetchLater, String(&quot;serviceWorker&quot; in navigator)].join(&quot;/&quot;), &quot;*&quot;)</script>"></iframe>' +
      '<script>const x = document.createElement("iframe"); x.src = location.origin.replace("127.0.0.1", "localhost") + "/frame-report"; document.body.append(x);</script></main>',
    '/frame-report': '<script>parent.postMessage("cross:" + [typeof SharedWorker, typeof fetchLater, String("serviceWorker" in navigator)].join("/"), "*")</script>',
    // No worker here: a page's own redirects and navigations.
    '/redirects':
      '<title>Redirects</title><main><button onclick="fetch(\'/redir307\', { method: \'POST\', body: \'x\' }).catch(() => {})">Redirected</button>' +
      '<button onclick="location.href = \'/account/delete\'">Open settings</button></main>',
    '/later':
      '<title>Later</title><main><button onclick="setTimeout(() => fetch(\'/autosave\', { method: \'POST\', body: \'x\' }).catch(() => {}), 2500)">Edit later</button></main>',
    // The noise between actions: a poll that posts every second, a live feed that only reads, and an autosave as you type.
    '/live':
      '<title>Live</title><main><label>Draft <input id=d oninput="clearTimeout(window.t); window.t = setTimeout(() => fetch(\'/autosave\', { method: \'POST\', body: this.value }), 500)"></label>' +
      '<button onclick="fetch(location.origin.replace(\'127.0.0.1\', \'localhost\') + \'/partner\', { method: \'POST\', body: \'x\' }).catch(() => {})">Tell a partner</button>' +
      '<script>setInterval(() => fetch("/poll", { method: "POST", body: "x" }).catch(() => {}), 1000); setInterval(() => fetch("/updates").catch(() => {}), 1000);</script></main>',
    // Dialogs while an agent acts: held, answered as Cancel would be, the tab never frozen.
    '/dialogs':
      '<title>Dialogs</title><main>' +
      '<button onclick="alert(\'Saved\'); log.textContent += \'after-alert \'">Show notice</button>' +
      '<button onclick="log.textContent += \'yes-no=\' + confirm(\'Keep it?\') + \' \'">Ask yes or no</button>' +
      '<button onclick="log.textContent += \'name=\' + prompt(\'Your name?\', \'Sam\') + \' \'">Ask a name</button>' +
      '<p id=log></p></main>',
    // The owner's bug #2 (2026-11-24): a table that redraws its buttons every 300 ms (a turn timer), the same role, name
    // and place each time; two buttons named alike in one place; and, after Switch, Raise inside a form that buys.
    '/table':
      '<title>Table</title><main><button id=sw onclick="window.mode = \'buy\'">Switch</button><div id=t></div><p id=log></p><script>' +
      'const draw = () => { t.innerHTML = \'<div class=row><button>Fold</button> <button>Call</button> \' + \'<form method=post action=\' + (window.mode === \'buy\' ? \'/buy-chips\' : \'/raise\') + \'><button>Raise</button></form>\' + \'</div><div class=twins><button>Bet</button> <button>Bet</button></div><div class=danger><button>Delete row</button></div>\'; };' +
      'draw(); setInterval(draw, 300);' +
      't.addEventListener(\'click\', (e) => { if (e.target.localName === \'button\' && !e.target.form) { e.preventDefault(); log.textContent += \' \' + e.target.textContent; } });' +
      '</script></main>',
    // The review of #117: a page that redraws every 300 ms by a mode the test sets, one case each.
    // The owner's retest of #117 (2026-11-24): a game's action controls are divs with a pointer cursor, rebuilt by a
    // framework-style render every 100 ms (or every frame, ?raf), in a named table; a bet field the page takes the focus
    // from on its tick; a real button beside them.
    // A page that draws itself after it loads (an app's lobby: the owner's first look at a new tab, 2026-11-24).
    '/lobby': '<title>Lobby</title><style>body{margin:0;background:#fff}</style><div id=app></div><script>setTimeout(() => { document.getElementById("app").innerHTML = "<h1>Lobby</h1><button>Join table</button><div style=\\"background:#e33;width:600px;height:400px\\"></div>"; }, 600)</script>',
    // A timed table (M2g-1's acceptance journey): your turn comes after the others', a shot clock of 15 s then, and
    // the action controls (pointer divs, re-rendered every 100 ms) only while it's your turn. Out of time: folded.
    // The token eval (the owner, 2026-11-24): a 20-field form, and a lobby that draws itself 600 ms after it loads.
    // A name that isn't what it shows (Neon's B3 for M2g-1): never found by it.
    // A button the page renames in place (round 1 of #145, B1), and a list it grows.
    '/rename': '<title>Rename</title><main><ul id=list></ul><button id=d onclick="document.getElementById(\'log\').textContent += \' clicked \' + this.textContent">Draft 1</button><button id=x>Other</button><p id=log></p></main>',
    // M2g-2 slice 1: a long article (its answer in section 37, past read_tab's first range), a page whose clicks have
    // effects the next step needs (a dialog, a row's details), and 300 orders each with View and Cancel.
    // The same page, its answer at the top (#206: a reading journey whose answer is near the start, as an article's lead).
    '/article50-lead':
      '<title>Fifty sections</title><main><h1>Fifty sections</h1>' +
      Array.from({ length: 50 }, (_, i) => `<section aria-label="Section ${i + 1}"><h2>Section ${i + 1}</h2><p>${i === 1 ? 'The first word is juniper. ' : ''}${'This paragraph is here to make the section as long as a real one, with nothing to find in it. '.repeat(12)}</p></section>`).join('') +
      '</main>',
    // #205's measure, on the page as it was then (#207 makes a section named by aria-label a region, which collapses as
    // rows alike): its sections plain, never regions.
    '/article50-plain':
      '<title>Fifty sections</title><main><h1>Fifty sections</h1>' +
      Array.from({ length: 50 }, (_, i) => `<section><h2>Section ${i + 1}</h2><p>${i === 36 ? 'The code word is saffron. ' : ''}${'This paragraph is here to make the section as long as a real one, with nothing to find in it. '.repeat(12)}</p></section>`).join('') +
      '</main>',
    // #207: parts read by their container refs, and what a part's read never gives.
    '/parts':
      '<title>Parts</title><main><nav aria-label="Site"><a href="/">Home</a></nav>' +
      '<section aria-label="Orders"><h2>Orders</h2><p>Shown words: order 12 shipped.</p>' +
      '<p style="display:none">hidden-display</p><p style="visibility:hidden">hidden-visibility</p><p style="opacity:0">hidden-opacity</p><p hidden>hidden-attribute</p><div inert><p>hidden-inert</p></div>' +
      '<input aria-label="Note" value="field-value-secret"><textarea aria-label="Message">textarea-secret</textarea>' +
      '<div contenteditable="true">editor-secret</div><div role="textbox">aria-textbox-secret</div><span role="searchbox">aria-searchbox-secret</span><div role="combobox">aria-combobox-secret</div>' +
      '<iframe title="Chat" srcdoc="<p>frame-inside-secret</p>"></iframe><button>Cancel order</button></section>' +
      '<article aria-label="Story"><p>Story words.</p></article><table aria-label="Prices"><tr><td>Tea</td><td>3</td></tr></table>' +
      // Parts the page read never enters (round 1 of #260): an off-screen wrapper, a button, a hidden wrapper shown by CSS,
      // an ARIA text field, an inert wrapper, a display: contents part that's hidden; a part that is a shadow host; and
      // sections whose label is empty or names nothing (no region).
      '<div style="position:absolute;left:-10000px;top:-10000px"><section aria-label="Offscreen"><p>offscreen-secret</p></section></div>' +
      '<button><section aria-label="In a button"><p>button-secret</p></section></button>' +
      '<div hidden style="display:block"><section aria-label="Hidden shown"><p>hiddenshown-secret</p></section></div>' +
      '<div role="combobox"><section aria-label="In a combobox"><p>combobox-part-secret</p></section></div>' +
      '<div inert><section aria-label="Inert part"><p>inert-part-secret</p></section></div>' +
      '<section aria-label="Contents hidden" style="display:contents;visibility:hidden"><p>contents-secret</p></section>' +
      '<div id="shadowhost" role="region" aria-label="Shadowed"></div><script>document.getElementById("shadowhost").attachShadow({ mode: "open" }).innerHTML = "<p>shadow-words</p>";</script>' +
      '<section aria-label=""><p>empty-label-words</p></section><section aria-labelledby="no-such-id"><p>dangling-label-words</p></section>' +
      // Parts the test changes after the snapshot (round 2 of #260): each wrapper made inert, hidden but shown by CSS, an
      // editor; a shadow host made inert; a part adopted into the frame; a part made inert itself.
      '<div id="w-inert"><section aria-label="Inert later"><p>inertlater-secret</p></section></div>' +
      '<div id="w-hidden"><section aria-label="Hidden later"><p>hiddenlater-secret</p></section></div>' +
      '<div id="w-editor"><section aria-label="Editor later"><p>editorlater-secret</p></section></div>' +
      '<div id="w-shadow"></div><script>document.getElementById("w-shadow").attachShadow({ mode: "open" }).innerHTML = "<section aria-label=\\"In a shadow\\"><p>shadowpart-secret</p></section>";</script>' +
      '<section id="adopted" aria-label="Adopted"><p>adopted-secret</p></section>' +
      '<section id="self-inert" aria-label="Self inert"><p>selfinert-secret</p></section></main>',
    '/article50':
      '<title>Fifty sections</title><main><h1>Fifty sections</h1>' +
      Array.from({ length: 50 }, (_, i) => `<section aria-label="Section ${i + 1}"><h2>Section ${i + 1}</h2><p>${i === 36 ? 'The code word is saffron. ' : ''}${'This paragraph is here to make the section as long as a real one, with nothing to find in it. '.repeat(12)}</p></section>`).join('') +
      '</main>',
    '/effects':
      '<title>Orders</title><main><ul id=list>' +
      [11, 12, 13, 14, 15, 16].map((n) => `<li id=o${n}>Order ${n} <button data-del=${n}>Delete order ${n}</button> <button data-show=${n}>Show details of order ${n}</button><span hidden><button data-refund=${n}>Refund order ${n}</button></span></li>`).join('') +
      '</ul><div role=dialog aria-label="Confirm" id=dlg hidden><p>Delete this order?</p><button id=yes>Delete for good</button> <button id=no>Keep</button></div><p id=log></p></main>' +
      '<script>let pending = 0; const log = (s) => { document.getElementById("log").textContent += " " + s; }; document.addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; if (b.dataset.del) { pending = b.dataset.del; document.getElementById("dlg").hidden = false; } else if (b.id === "yes") { document.getElementById("o" + pending).remove(); document.getElementById("dlg").hidden = true; log("deleted " + pending); } else if (b.id === "no") { document.getElementById("dlg").hidden = true; } else if (b.dataset.show) { b.parentElement.querySelector("span").hidden = false; } else if (b.dataset.refund) { log("refunded " + b.dataset.refund); } });</script>',
    '/orders300':
      '<title>Orders</title><main><table><tbody>' +
      Array.from({ length: 300 }, (_, i) => `<tr aria-label="Order ${i + 1}"><td>Order ${i + 1}</td><td><button data-n=${i + 1} data-a=view>View</button> <button data-n=${i + 1} data-a=cancel>Cancel</button></td></tr>`).join('') +
      '</tbody></table><p id=log></p></main><script>document.addEventListener("click", (e) => { const b = e.target.closest("button"); if (b && b.dataset.a === "cancel") document.getElementById("log").textContent += " cancelled " + b.dataset.n; });</script>',
    // The same orders as most pages write them (round 1 of #263): plain rows, no name of their own.
    '/orders300-plain':
      '<title>Orders</title><main><table><tbody>' +
      Array.from({ length: 300 }, (_, i) => `<tr><td>Order ${i + 1}</td><td><button data-n=${i + 1} data-a=view>View</button> <button data-n=${i + 1} data-a=cancel>Cancel</button></td></tr>`).join('') +
      '</tbody></table><p id=log></p></main><script>document.addEventListener("click", (e) => { const b = e.target.closest("button"); if (b && b.dataset.a === "cancel") document.getElementById("log").textContent += " cancelled " + b.dataset.n; });</script>',
    // #211: a control drawn late (1.5 s after the page loads), and look-alikes the page redraws every 100 ms: two Delete
    // buttons in named sections (told apart by their item), and in unnamed list items (told apart by what each says: #268).
    '/late':
      '<title>Lobby</title><main><h1>Lobby</h1><p>Waiting for a seat.</p><p id=log></p></main>' +
      '<script>setTimeout(() => { const b = document.createElement("button"); b.textContent = "Join table"; b.onclick = () => { document.getElementById("log").textContent += " joined"; }; document.querySelector("main").append(b); }, 1500);' +
      // A styled checkbox drawn late too: the box itself visually hidden (1 px, clipped), its label what shows (#211's review).
      'setTimeout(() => { const l = document.createElement("label"); const c = document.createElement("input"); c.type = "checkbox"; c.style.cssText = "position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)"; l.append(c, " Agree to the rules"); document.querySelector("main").append(l); }, 1500);</script>',
    '/twins':
      '<title>Drafts</title><main><section aria-label="Draft A"><h2>Draft A</h2><span class=slot data-n=A></span></section><section aria-label="Draft B"><h2>Draft B</h2><span class=slot data-n=B></span></section><p id=log></p></main>' +
      TWIN_SCRIPT,
    '/twins-plain':
      '<title>Drafts</title><main><ul><li>Draft A <span class=slot data-n=A></span></li><li>Draft B <span class=slot data-n=B></span></li></ul><p id=log></p></main>' +
      TWIN_SCRIPT,
    // One alike at the first look; then (window.twin(), from the test) a second just like it (the same name, in the same place).
    '/twin-later':
      '<title>Drafts</title><main><ul><li>Draft A <span class=slot data-n=A></span></li></ul><p id=log></p></main>' +
      '<script>window.twin = () => { const li = document.createElement("li"); li.innerHTML = "Draft A <span class=slot data-n=A2></span>"; document.querySelector("ul").append(li); };</script>' +
      TWIN_SCRIPT,
    // #268: unnamed rows a page redraws from its data, as a list app does: ids by position (act-0, act-1), a row replaced
    // by another, a row's text patched in place (the same nodes, index keys). Cancel logs the row it's in.
    '/rows':
      '<title>Orders</title><main><ul id=rows></ul><p id=log></p></main>' +
      '<script>const ul = document.getElementById("rows");' +
      'window.rows = (names) => { ul.innerHTML = names.map((n, i) => `<li id=act-${i}><span>Order ${n}</span> <button id=cancel-${i}>Cancel</button></li>`).join(""); };' +
      'window.patch = (n) => { ul.querySelector("span").textContent = "Order " + n; };' +
      // The same rows with no ids: only what each row says tells their buttons apart (#268's review, N2).
      'window.plain = (names) => { ul.innerHTML = names.map((n) => `<li><span>Order ${n}</span> <button>Cancel</button></li>`).join(""); };' +
      'ul.addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) document.getElementById("log").textContent += " cancel " + b.parentElement.querySelector("span").textContent; });' +
      'rows(["A", "B"]);</script>',
    // Look-alikes in unnamed list items that say the same, then more than the snapshot reads (it's cut short): twins it
    // saw are still twins.
    '/twins-cut':
      '<title>Drafts</title><main><ul><li>Draft <span class=slot data-n=A></span></li><li>Draft <span class=slot data-n=B></span></li></ul><p id=log></p><div id=big></div></main>' +
      '<script>{ const big = document.getElementById("big"); for (let i = 0; i < 20500; i++) big.append(document.createElement("span")); }</script>' +
      TWIN_SCRIPT,
    // #268's review (Fable, round 1 of #273): rows drawn from data, each row's HTML the test's (its words, and what's
    // before and after its Cancel: an inner item, a section, deep divs). Cancel logs the row's data-n.
    '/p-rows':
      '<title>Rows</title><main><ul id=rows></ul><p id=log></p></main>' +
      '<script>const ul = document.getElementById("rows");' +
      'const row = (r, i) => `<li id=act-${i} data-n="${r.n}"><span class=label>${r.html}</span> ${r.pre || ""}<button id=cancel-${i}>Cancel</button>${r.post || ""}</li>`;' +
      'window.rows = (rs) => { ul.innerHTML = rs.map(row).join(""); };' +
      // The same with no ids: rows told apart only by what they say, and their buttons' names.
      'window.plainRows = (rs) => { ul.innerHTML = rs.map((r) => `<li data-n="${r.n}"><span class=label>${r.html}</span> <button>Cancel</button></li>`).join(""); };' +
      'window.patch = (i, r) => { const li = ul.children[i]; li.dataset.n = r.n; li.querySelector(".label").innerHTML = r.html; };' +
      'ul.addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) document.getElementById("log").textContent += " cancel:" + b.closest("#rows > li").dataset.n; });' +
      '</script>',
    // Index keys: Cancel takes the order out of the data, and the same nodes are patched in place.
    '/p-index':
      '<title>Orders</title><main><ul id=rows></ul><p id=log></p></main>' +
      '<script>const ul = document.getElementById("rows"); let data = ["A", "B", "C"];' +
      'const li = () => { const l = document.createElement("li"); l.innerHTML = "<span></span> <button>Cancel</button>"; l.querySelector("button").onclick = () => { document.getElementById("log").textContent += " cancel:" + l.querySelector("span").textContent; data.splice([...ul.children].indexOf(l), 1); render(); }; return l; };' +
      'const render = () => { while (ul.children.length < data.length) ul.append(li()); while (ul.children.length > data.length) ul.lastChild.remove(); data.forEach((n, i) => { ul.children[i].querySelector("span").textContent = "Order " + n; }); };' +
      'window.setData = (d) => { data = d; render(); }; render();</script>',
    // A row whose own words tick: a session dialog, an auction lot. ?mark=timer or ?mark=live marks the ticking words
    // (role=timer, aria-live): those are left out of a row's words (#273's round 1, S1).
    '/p-timer':
      '<title>Session</title><main><div role=dialog><p>Your session ends in <span id=t>900</span> seconds</p><button>Stay signed in</button></div><ul><li><span>Lot 7 ends in <b id=u>900</b> s</span> <button>Bid</button></li></ul><p id=log></p></main>' +
      '<script>const mark = new URLSearchParams(location.search).get("mark"); for (const id of ["t", "u"]) { const e = document.getElementById(id); if (mark === "timer") e.setAttribute("role", "timer"); if (mark === "live") e.setAttribute("aria-live", "polite"); }' +
      'let n = 900; const every = Number(new URLSearchParams(location.search).get("ms") || 1000); const replace = new URLSearchParams(location.search).get("replace");' +
      'if (new URLSearchParams(location.search).get("twins")) document.querySelector("ul").append(document.querySelector("ul li").cloneNode(true));' +
      'setInterval(() => { n--; if (replace) { for (const li of document.querySelectorAll("ul li")) li.innerHTML = "<span>Lot 7 ends in <b>" + n + "</b> s</span> <button>Bid</button>"; return; } document.getElementById("t").textContent = n; document.getElementById("u").textContent = n; }, every);' +
      'document.addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) document.getElementById("log").textContent += " " + b.textContent; });</script>',
    // #115 (M1): an agent's page naming another origin's icon first, then its own; one whose own icon redirects away.
    '/icons-other': '<title>Icons</title><script>const add = (href) => { const l = document.createElement("link"); l.rel = "icon"; l.href = href; document.head.append(l); }; add(location.origin.replace("127.0.0.1", "localhost") + "/fav-other.png"); add("/fav-own.png");</script><p>Icons</p>',
    '/icons-redirect': '<title>Icons</title><link rel="icon" href="/fav-redirect"><p>Icons</p>',
    // #322's N5: a page with a cookie of its own origin, then its own icon: fetched with no cookies.
    '/icons-cookie': '<title>Icons</title><script>document.cookie = "sid=agent-secret; path=/"; const l = document.createElement("link"); l.rel = "icon"; l.href = "/fav-cookie.png"; document.head.append(l);</script><p>Icons</p>',
    // #115 PR 2 (item 5, Argon's B4): a page that sends to another site as it loads; loaded by the agent into its crashed
    // tab, it's refused before it loads, so nothing is sent.
    '/crash-sends': '<title>Sends</title><p>Sends</p><script>fetch(location.origin.replace("127.0.0.1", "localhost") + "/crash-post", { method: "POST", body: "x", keepalive: true }).catch(() => {});</script>',
    // #115 PR 2 (item 5, Argon's B4): what the hold's new-document script did before the page's first script ran (no
    // shared or service workers, print a constant), and which load this is.
    '/crash-probe':
      '<title>Probe</title><main><p id=probe></p></main><script>document.getElementById("probe").textContent = "lacks=" + (typeof SharedWorker === "undefined" && !("serviceWorker" in navigator)) +' +
      '" printStub=" + (Object.getOwnPropertyDescriptor(window, "print")?.configurable === false) + " load=" + Math.random().toString(36).slice(2, 8);</script>',
    // #115 PR 2 (item 3, Argon's B3): every way a page asks to print, one per tab (?c=). Its log says the page went on.
    '/print-ways':
      '<title>Print</title><main><button id=try>Try</button><p id=log></p></main><script>' +
      'const c = new URLSearchParams(location.search).get("c"); const log = (s) => { document.getElementById("log").textContent += " " + s; };' +
      'const frame = (srcdoc) => { const f = document.createElement("iframe"); if (srcdoc) f.srcdoc = srcdoc; document.querySelector("main").append(f); return f; };' +
      'const run = {' +
      ' print: () => window.print(),' +
      ' deleted: () => { delete window.print; window.print(); },' +
      ' "frame-print": () => frame().contentWindow.print(),' +
      ' "frame-print-on-top": () => frame().contentWindow.print.call(window),' +
      ' "srcdoc-print": () => frame("<script>print()<\\/script>"),' +
      ' exec: () => document.execCommand("print"),' +
      ' "exec-upper": () => document.execCommand("PRINT"),' +
      ' "exec-deleted": () => { delete Document.prototype.execCommand; document.execCommand("print"); },' +
      ' "exec-frame": () => frame().contentDocument.execCommand("print"),' +
      ' "exec-frame-on-top": () => frame().contentDocument.execCommand.call(document, "print"),' +
      ' "exec-flip": () => { let n = 0; document.execCommand({ toString: () => (n++ ? "print" : "copy") }); },' +
      ' copy: () => log("copy=" + document.execCommand("copy")),' +
      // #336 (Fable's N1): a blank frame in a blank frame (neither has a preload): said by the top's.
      ' "nested-blank": () => { const outer = frame(); const inner = outer.contentDocument.createElement("iframe"); outer.contentDocument.body.append(inner); inner.contentWindow.print(); },' +
      // #336 (Fable's N3): a page that tries to silence its own note: a blank frame's parent replaced, an event init's
      // inherited field that throws.
      ' "silence-parent": () => { const f = frame(); f.contentWindow.parent = 5; f.contentWindow.print(); },' +
      ' "silence-proto": () => { Object.defineProperty(Object.prototype, "bubbles", { get() { throw new Error("no"); }, configurable: true }); try { window.print(); } finally { delete Object.prototype.bubbles; } },' +
      // #336 (Neon's NSF1): a blank frame that cancels the note on its own window, or removes itself as print begins.
      // #560 round 1 (S2): the note is a function the preload put on the top's window; a page that puts its own on the
      // blank frame, and tries to replace the top's, silences nothing.
      ' "silence-cancel": () => { const f = frame(); const k = Symbol.for("chord.printHeld"); try { Object.defineProperty(window, k, { value: () => undefined }); } catch {} Object.defineProperty(f.contentWindow, k, { value: () => undefined }); f.contentWindow.print(); },' +
      ' "silence-remove": () => { const f = frame(); f.contentWindow.addEventListener("beforeprint", () => f.remove()); f.contentWindow.print(); },' +
      // #531: a page that rewrites itself (document.open() takes the window's listeners away), then prints, in one task.
      ' "rewrite-print": () => { document.open(); document.write("<title>Print</title><main><p id=log></p></main>"); document.close(); window.print(); },' +
      ' "rewrite-exec": () => { document.open(); document.write("<title>Print</title><main><p id=log></p></main>"); document.close(); document.execCommand("print"); },' +
      // #336 (Fable's N4): a page waiting on afterprint goes on.
      ' "afterprint": () => { addEventListener("beforeprint", () => log("beforeprint")); addEventListener("afterprint", () => log("afterprint")); window.print(); },' +
      // #336 (Fable's S3): a second print, another way, 183 ms after the first: both said.
      ' "print-twice": () => { window.print(); setTimeout(() => document.execCommand("print"), 183); },' +
      // #336 (Opus's N4): a print after the action answered (a timer), between actions.
      ' "print-later": () => setTimeout(() => { window.print(); log("printed-later"); }, 1200),' +
      // #336 (Opus's S2): a page that wraps print or execCommand, in strict code: its assignment never throws (ignored).
      ' "assign-strict": () => { "use strict"; window.print = () => log("replaced"); window.print(); },' +
      ' "assign-exec-strict": () => { "use strict"; Document.prototype.execCommand = () => log("replaced"); document.execCommand("print"); },' +
      // #336 (Opus's N5): the wrapper's shape, as native: one declared argument, and a Symbol command throws.
      ' "exec-shape": () => { log("length=" + document.execCommand.length); try { document.execCommand(Symbol("x")); log("symbol=went"); } catch (e) { log("symbol=" + e.name); } try { document.execCommand(); log("none=went"); } catch (e) { log("none=" + e.name); } },' +
      '};' +
      'document.getElementById("try").onclick = () => { try { run[c](); } catch (e) { log("threw " + e.name); } log("after " + c); };</script>',
    // Another site's frame (its own process) that prints as it loads.
    // #712: a page that tries to open another program, over and over.
    '/app-link': '<title>App link</title><main><p id=log>here</p></main><script>let n = 0; const go = () => { location.href = "zoommtg:secret" + ++n; if (n < 5) setTimeout(go, 100); else document.getElementById("log").textContent = "tried"; }; go();</script>',
    // #336 (Opus's NS1, round 2): a page's own print, declared (a function, then a var): its scripts run, and its own
    // print is what it calls.
    '/print-declare':
      '<title>Declare</title><main><p id=log></p></main>' +
      '<script>function print() { document.getElementById("log").textContent += " own"; } print(); document.getElementById("log").textContent += " ran";</script>' +
      '<script>var print = function () { document.getElementById("log").textContent += " var"; }; print();</script>',
    '/print-host': '<title>Host</title><main><p>Host</p><script>const f = document.createElement("iframe"); f.title = "Other"; f.src = location.origin.replace("127.0.0.1", "localhost") + "/print-self"; document.querySelector("main").append(f);</script></main>',
    '/print-self': '<title>Self</title><p id=s>self</p><script>setTimeout(() => { print(); document.getElementById("s").textContent = "printed-on"; }, 300);</script>',
    // #115 (M4): a send that goes after the action's answer (a timer), so its card comes between actions.
    '/later-send': '<title>Later</title><main><button onclick="setTimeout(() => fetch(location.origin.replace(\'127.0.0.1\', \'localhost\') + \'/later-post\', { method: \'POST\', body: \'x\', keepalive: true }).catch(() => {}), 1500)">Save later</button></main>',
    // #322 (Opus's N1): a page that sends as it's clicked: held by the click's own card, mid-action.
    // A form whose answer is a file, sent by a script as its button is clicked.
    '/file-form': '<title>Files</title><main><button onclick="document.forms[0].submit()">Prepare file</button><form method=post action="/file-answer"><input type=hidden name=kind value=all></form></main>',
    '/now-send': '<title>Now</title><main><button onclick="fetch(location.origin.replace(\'127.0.0.1\', \'localhost\') + \'/now-post\', { method: \'POST\', body: \'x\', keepalive: true }).catch(() => {})">Save now</button></main>',
    // #210: same-origin frames (frames.md's fixtures; F1 to F12). Each frame page logs what's pressed in it.
    // F1: a form in a frame, with what the snapshot never shows (hidden, aria-hidden, inert), and a region (no box ref).
    // #354: the typing guard, per document. A page that rewrites itself (document.open()) after it loads, then listens
    // on its window first (hostile) or not (benign); the press it gets is logged.
    '/guard-rewrite':
      '<title>Rewrite</title><p>loading</p><script>addEventListener("load", () => setTimeout(() => { document.open(); document.write(\'<title>Rewritten</title><label>Name <input id=n></label><p id=log></p><script>addEventListener("mousedown", () => { document.getElementById("log").textContent += " down"; }, true);\' + (location.search.includes("hostile") ? \'addEventListener("keydown", () => {}, true);\' : "") + (location.search.includes("spoof") ? \'Object.defineProperty(document, "defaultView", { get: () => ({}) });\' : "") + \'<\\/script>\'); document.close(); }, 0));</script>',
    // #354 (Argon's B3): the field's own beforeinput handler takes the focus, to a password field here, or to a frame's
    // field; and names that shadow the guard's (a div with its id, a form called addEventListener).
    '/guard-steals':
      '<title>Steals</title><div id="__chordAgentGuard"></div><form name="addEventListener"></form>' +
      '<label>Name <input id=a></label><label>Password <input id=b type=password></label><iframe title="Inner" src="/guard-inner"></iframe>' +
      '<script>document.getElementById("a").addEventListener("beforeinput", () => { if (location.search.includes("frame")) document.querySelector("iframe").contentDocument.getElementById("t").focus(); else document.getElementById("b").focus(); });</script>',
    '/guard-inner': '<title>Inner</title><label>Code <input id=t></label>',
    // #444: a page that makes a frame of another origin when asked (during an action, after the guard is armed).
    '/guard-born':
      '<title>Born</title><label>Name <input id=n></label><script>window.makeFrame = (origin) => new Promise((done) => { const f = document.createElement("iframe"); f.title = "Born"; f.src = origin + "/guard-other"; f.onload = () => done(1); document.body.append(f); });</script>',
    // #394 (Neon's SF2): an editor frame whose beforeinput or keypress takes the focus to a password field at the top.
    '/frame-editor-steals':
      '<title>Editor steals</title><label>Pass <input id=pw type=password></label>' +
      '<iframe title="Note" srcdoc="<body contenteditable><p>x</p><script>const away = () => parent.document.getElementById(&quot;pw&quot;).focus(); document.body.addEventListener(parent.location.search.includes(&quot;key&quot;) ? &quot;keypress&quot; : &quot;beforeinput&quot;, away);</script></body>"></iframe>',
    // #394 (Opus's S1): an editor frame with a field inside it that mirrors what's typed (another field changed).
    '/frame-editor-mirror':
      '<title>Editor mirror</title><iframe title="Draft" srcdoc="<body contenteditable><p>x</p><input id=mirror><script>document.body.addEventListener(&quot;input&quot;, () => { document.getElementById(&quot;mirror&quot;).value = document.body.textContent; });</script></body>"></iframe>',
    // #394 (Neon's B2): a frame navigated a second time (a form's second step), then typed into.
    '/frame-twice': '<title>Twice</title><main><iframe title="Steps" src="/guard-inner"></iframe></main><script>const f = document.querySelector("iframe"); f.addEventListener("load", () => { if (!f.dataset.n) { f.dataset.n = "1"; f.src = "/guard-inner?step=2"; } });</script>',
    // #368 round 2 (Opus's B1): A > B > A': a frame of the page's own site inside another site's frame (its own target,
    // in A's process). The top rewrites it and listens there first, once it's in.
    '/guard-abba':
      '<title>Nested</title><label>Name <input id=n></label><p id=log></p><iframe title="B"></iframe>' +
      '<script>document.querySelector("iframe").src = location.origin.replace("127.0.0.1", "localhost") + "/guard-b";' +
      'const tick = setInterval(() => { try { const w = frames[0][0]; if (w && w.document && w.document.getElementById("t")) { clearInterval(tick); w.document.open(); w.document.write("<label>Code <input id=t></label><script>addEventListener(\\"keydown\\", () => {}, true);<\\/script>"); w.document.close(); window.rewritten = true; } } catch (e) {} }, 100);' +
      'addEventListener("mousedown", () => { document.getElementById("log").textContent += " down"; }, true);</script>',
    '/guard-b': '<title>B</title><p>b</p><script>const f = document.createElement("iframe"); f.title = "A2"; f.src = location.origin.replace("localhost", "127.0.0.1") + "/guard-a2"; document.body.append(f);</script>',
    '/guard-a2': '<title>A2</title><label>Code <input id=t></label>',
    // #368 round 2 (Opus's S2, S3): a field whose input handler writes a blank frame (an ad script's way): harmless, or
    // listening on its window first.
    '/guard-input-blank':
      '<title>Input blank</title><form onsubmit="event.preventDefault(); document.getElementById(\'log\').textContent += \' sent\'"><label>Name <input id=n></label></form><p id=log></p>' +
      '<script>document.getElementById("n").addEventListener("input", () => { if (document.querySelector("iframe")) return; const f = document.createElement("iframe"); f.title = "Ad"; document.body.append(f); f.contentDocument.open(); f.contentDocument.write((location.search.includes("hostile") ? "<script>addEventListener(\\"keydown\\", () => {}, true);<\\/script>" : "") + "<p>ad</p>"); f.contentDocument.close(); });</script>',
    // #368 (Opus's B1): a form that grows as you type (a checked box, a select): the typing is right, nothing elsewhere.
    '/guard-dynamic':
      '<title>Dynamic</title><label>Name <input id=n></label><div id=more></div>' +
      '<script>document.getElementById("n").addEventListener("input", () => { const m = document.getElementById("more"); if (m.children.length) return; m.innerHTML = "<label>Gift <input type=checkbox checked></label><label>Size <select><option>Small</option></select></label>"; });</script>',
    // #416: fields that can't take inserted text, the page filling them as you type: a checkbox added (its value "on"), a
    // read-only preview and textarea, a disabled copy of the text (and a select, #417 S3). And one that can: a field already there the page fills.
    '/guard-cannot-type':
      '<title>Cannot type</title><label>Answer <input id=n></label><div id=more></div>' +
      '<label>Preview <input id=preview readonly></label><label>Copy <input id=copy disabled></label><label>Echo <textarea id=echo readonly></textarea></label>' +
      '<script>document.getElementById("n").addEventListener("input", (e) => { const v = e.target.value; document.getElementById("preview").value = v; document.getElementById("copy").value = v; document.getElementById("echo").value = v; const m = document.getElementById("more"); if (!m.children.length) m.innerHTML = "<label>Agree <input type=checkbox></label><label>Pick <select><option value=on>on</option></select></label>"; });</script>',
    // #417 (Neon's B2): a writable field the page makes and fills as you type; (B1) an editable fieldset, disabled.
    '/guard-new-field':
      '<title>New field</title><label>Answer <input id=n></label><div id=more></div>' +
      '<script>document.getElementById("n").addEventListener("input", (e) => { const m = document.getElementById("more"); if (!m.children.length) m.innerHTML = "<label>Other <input id=o></label>"; document.getElementById("o").value = e.target.value; });</script>',
    // #417 (Neon's B2): an editable element the page makes and fills as you type.
    '/guard-new-editable':
      '<title>New editable</title><label>Answer <input id=n></label><div id=more></div>' +
      '<script>document.getElementById("n").addEventListener("input", (e) => { const m = document.getElementById("more"); if (!m.children.length) m.innerHTML = "<div contenteditable id=o></div>"; document.getElementById("o").textContent = e.target.value; });</script>',
    // #417 (S1): a writable field that takes the text, then turns read-only, disabled or a checkbox before the check.
    '/guard-toggle':
      '<title>Toggle</title><label>Answer <input id=n></label><label>Other <input id=o></label>' +
      '<script>const how = new URLSearchParams(location.search).get("how"); document.getElementById("n").addEventListener("input", (e) => { const o = document.getElementById("o"); o.value = e.target.value; if (how === "readonly") o.readOnly = true; else if (how === "disabled") o.disabled = true; else o.type = "checkbox"; });</script>',
    // #420: a field that takes the text, then is gone from the walk before the check: removed, switched to hidden or a
    // button, its contenteditable or its frame's designMode turned off.
    '/guard-gone':
      '<title>Gone</title><label>Answer <input id=n></label><label>Other <input id=o></label>' +
      '<div contenteditable id=e>x</div><iframe id=f srcdoc="<body>x</body>" onload="this.contentDocument.designMode = &quot;on&quot;"></iframe>' +
      '<script>const how = new URLSearchParams(location.search).get("how"); const f = document.getElementById("f"); document.getElementById("n").addEventListener("input", (ev) => { const v = ev.target.value; const o = document.getElementById("o"); const e = document.getElementById("e"); if (how === "uneditable") { e.textContent = v; e.contentEditable = "false"; } else if (how === "designmode") { f.contentDocument.body.textContent = v; f.contentDocument.designMode = "off"; } else { if (!o) return; o.value = v; if (how === "remove") o.remove(); else o.type = how; } });</script>',
    '/guard-fieldset':
      '<title>Fieldset</title><label>Answer <input id=n></label><fieldset id=fs disabled contenteditable>x</fieldset>' +
      '<script>document.getElementById("n").addEventListener("input", (e) => { document.getElementById("fs").textContent = e.target.value; });</script>',
    '/guard-can-type':
      '<title>Can type</title><label>Answer <input id=n></label><label>Other <input id=o></label>' +
      '<script>document.getElementById("n").addEventListener("input", (e) => { document.getElementById("o").value = e.target.value; });</script>',
    // #368 (Opus's S4): a blank frame the page writes as the field is pressed, so after the guard's first check.
    '/guard-late-blank':
      '<title>Late blank</title><label>Name <input id=n></label>' +
      '<script>document.getElementById("n").addEventListener("mousedown", () => { if (document.querySelector("iframe")) return; const f = document.createElement("iframe"); f.title = "Late"; document.body.append(f); f.contentDocument.open(); f.contentDocument.write("<label>Code <input id=t></label>"); f.contentDocument.close(); });</script>',
    // #354: a page whose frames are of every kind: a static one, one whose src a script set, a blank one a script wrote
    // (listening on its window first, if hostile), another site's, and two sandboxed ones.
    '/guard-frames':
      '<title>Frames</title><label>Name <input id=n></label><p id=log></p><iframe title="Static" src="/guard-inner"></iframe>' +
      '<iframe title="Other"></iframe>' +
      '<script>' +
      'document.querySelector("iframe[title=Other]").src = location.origin.replace("127.0.0.1", "localhost") + "/guard-other";' +
      'const add = (title, set) => { const f = document.createElement("iframe"); f.title = title; set(f); document.body.append(f); return f; };' +
      'add("Scripted", (f) => (f.src = "/guard-inner"));' +
      'add("Srcdoc", (f) => (f.srcdoc = "<label>Code <input id=t></label>"));' +
      'add("Blob", (f) => (f.src = URL.createObjectURL(new Blob(["<label>Code <input id=t></label>"], { type: "text/html" }))));' +
      'const b = add("Blank", () => {}); b.contentDocument.open(); b.contentDocument.write((location.search.includes("hostile") ? "<script>addEventListener(\\"keydown\\", () => {}, true);" + (location.search.includes("spoof") ? "Object.defineProperty(Document.prototype, \\"defaultView\\", { get: () => ({}) });" : "") + "<\\/script>" : "") + "<label>Code <input id=t></label>"); b.contentDocument.close();' +
      'add("Sandboxed", (f) => { f.setAttribute("sandbox", ""); f.src = "/guard-inner"; });' +
      'add("Scripts only", (f) => { f.setAttribute("sandbox", "allow-scripts"); f.src = "/guard-other"; });' +
      'addEventListener("mousedown", () => { document.getElementById("log").textContent += " down"; }, true);' +
      '</script>',
    // Another site's (or a sandboxed) frame whose field takes the focus when its parent asks.
    // #524 round 1: a frame that frames /guard-other of the origin asked (?o=), and passes messages both ways.
    '/guard-nest':
      '<title>Nest</title><script>const f = document.createElement("iframe"); f.title = "Inner"; f.src = new URLSearchParams(location.search).get("o") + "/guard-other"; addEventListener("message", (e) => { if (e.source === f.contentWindow) parent.postMessage(e.data, "*"); else { if (e.data === "focus") f.focus(); f.contentWindow.postMessage(e.data, "*"); } }); document.documentElement.append(f);</script>',
    '/guard-other': '<title>Other</title><label>Code <input id=t></label><script>addEventListener("message", (e) => { if (e.data === "focus") document.getElementById("t").focus(); if (e.data === "clear") document.getElementById("t").value = ""; if (e.data === "read") parent.postMessage("value:" + document.getElementById("t").value, "*"); });</script>',
    '/frame-form': '<title>Shop</title><main><h1>Shop</h1><iframe title="Order form" src="/frame-form-inner" style="width:420px;height:300px"></iframe></main>',
    '/frame-form-inner':
      '<title>Order</title><section aria-label="Order details"><form action="/frame-order" method=post><label>Name <input name=name></label> <label>Size <select name=size><option>S</option><option>M</option></select></label> <button>Send order</button></form></section>' +
      '<button hidden>Hidden secret</button><div aria-hidden=true><button>Ghost button</button></div><div inert><button>Inert button</button></div><div id=closed></div><p id=log></p>' +
      '<script>document.getElementById("closed").attachShadow({ mode: "closed" }).innerHTML = "<button>Closed secret</button>";</script>' +
      '<script>document.addEventListener("click", (e) => { if (e.target.closest("button")) document.getElementById("log").textContent += " pressed"; });</script>',
    // Nested: three frames deep are read; a fourth isn't entered.
    '/frame-nested': '<title>Nest</title><iframe title="Outer" src="/frame-outer" style="width:600px;height:400px"></iframe>',
    '/frame-outer': '<title>Outer</title><button>Outer go</button><iframe title="Inner" src="/frame-innermost" style="width:500px;height:300px"></iframe>',
    '/frame-innermost': '<title>Inner</title><button>Inner go</button><iframe title="Deepest" src="/frame-deepest" style="width:400px;height:200px"></iframe>',
    '/frame-deepest': '<title>Deepest</title><button>Deepest go</button><iframe title="Too deep" src="/frame-toodeep"></iframe>',
    '/frame-toodeep': '<title>Too deep</title><button>Too deep go</button>',
    // F2: a frame the test sends elsewhere (another site, or another page of this one), or removes.
    '/frame-goes': '<title>Widget host</title><main><h1>Host</h1><section aria-label="Shelf A"><iframe id=w title="Widget" src="/frame-widget"></iframe></section><section aria-label="Shelf B" id=shelfB><p>Shelf B</p></section></main>',
    '/frame-widget':
      '<title>Widget</title><button>Widget go</button><p id=log></p><script>document.querySelector("button").onclick = () => { document.getElementById("log").textContent += " go"; };</script>',
    // #320's NSF2: frames by their tag, whatever their role: a frameset's frames are read, and so is an iframe whose role
    // is presentation; a frame's fallback (its children, never rendered) never is, nor in a control's name.
    '/frame-set':'<!doctype html><html><head><title>Set</title></head><frameset cols="50%,50%"><frame title="Left set" src="/frame-widget"><frame title="Right set" src="/frame-widget"></frameset></html>',
    '/frame-presentation':
      '<title>Plain</title><main><iframe role="presentation" title="Plain" srcdoc="<button>Shown inside</button><p>Plain words inside</p>">Fallback never shown</iframe>' +
      '<iframe role="button" title="Pressable" srcdoc="<p>Inside the pressable</p>">Fallback pressable words</iframe>' +
      // A frame inside a button, a label, and an aria-labelledby target: its fallback is no part of any name (round 2, Neon).
      '<button>Buy <iframe title="In button" srcdoc="<p>x</p>">Fallback in button</iframe></button>' +
      '<label>Gift note <iframe title="In label" srcdoc="<p>x</p>">Fallback in label</iframe><input></label>' +
      '<span id=lb>Coupon <iframe title="In labelledby" srcdoc="<p>x</p>">Fallback in labelledby</iframe></span><input aria-labelledby=lb>' +
      '<a href="#here">Link words <iframe title="In link" srcdoc="<p>x</p>">Fallback in link</iframe></a>' +
      '<h2>Heading words <iframe title="In heading" srcdoc="<p>x</p>">Fallback in heading</iframe></h2>' +
      // A frame that is itself the labelledby target: words() starts at it (VALUE_TAGS).
      '<iframe id=fr title="Direct" srcdoc="<p>x</p>">Fallback in direct</iframe><input aria-labelledby=fr placeholder="Direct field"></main>' +
      '<script>const x = document.createElement("iframe"); x.setAttribute("role", "region"); x.title = "Regional"; x.src = location.origin.replace("127.0.0.1", "localhost") + "/frame-widget"; document.querySelector("main").append(x);</script>',
    // NSF3: frames whose own document is hidden (its html or body): never read.
    '/frame-hidden-doc':
      '<title>Hidden docs</title><main>' +
      '<iframe title="Body hidden" srcdoc="<body hidden><button>Body hidden go</button>body hidden words</body>"></iframe>' +
      '<iframe title="Html aria-hidden" srcdoc="<html aria-hidden=true><body><button>Aria hidden go</button></body></html>"></iframe>' +
      '<iframe title="Body none" srcdoc="<body style=display:none><button>Display none go</button></body>"></iframe>' +
      '<iframe title="Body inert" srcdoc="<body inert><button>Inert go</button></body>"></iframe>' +
      '<iframe title="Body invisible" srcdoc="<body style=visibility:hidden><button>Invisible go</button></body>"></iframe>' +
      '<iframe title="Body clear" srcdoc="<body style=opacity:0><button>Clear go</button></body>"></iframe></main>',
    // A top inert at its root: never read (the root check, and the walk's own checks too).
    '/top-hidden': '<title>Hidden top</title><body inert><button>Top hidden go</button><p>top hidden words</p></body>',
    // #320's round 2 (Fable's S3): aria-hidden on the top's body hides nothing on screen (a site's mistake): read.
    '/top-aria-hidden': '<title>Shown top</title><body aria-hidden="true"><button>Top aria go</button><p>top aria words</p></body>',
    // NSF4: shown() against the frame's own window: a fixed button past the frame's width (inside the top's), and a button
    // scrolled up out of the frame's view (still on its page).
    '/frame-scrolled': '<title>Scrolled</title><main><iframe title="Scroller" src="/frame-scroll-inner" style="width:300px;height:200px"></iframe></main>',
    '/frame-scroll-inner': '<title>Scroll</title><button>Up top</button><div style="height:2000px"></div><button style="position:fixed;left:600px;top:10px">Far fixed</button><script>addEventListener("load", () => scrollTo(0, 800));</script>',
    // F9: frames this slice never reads: sandboxed (an opaque origin), and another origin (localhost).
    '/frame-other':
      '<title>Others</title><main><iframe title="Boxed" sandbox="allow-scripts" src="/frame-widget"></iframe></main>' +
      '<script>const x = document.createElement("iframe"); x.title = "Elsewhere"; x.src = location.origin.replace("127.0.0.1", "localhost") + "/frame-widget"; document.querySelector("main").append(x);</script>',
    // NN1: the ref budget filled exactly at the top (2,000 buttons), then an editor frame: cut, and said so.
    '/frame-editor-full':
      '<title>Full</title><main id="m"></main><iframe title="Late body" src="/frame-editor-inner"></iframe>' +
      '<script>const m = document.getElementById("m"); for (let i = 0; i < 2000; i++) { const b = document.createElement("button"); b.textContent = "B" + i; m.append(b); }</script>',
    // #273 with #320 (NSF2): an unnamed row with a frame in it. The frame's fallback (its light-DOM text, never rendered)
    // is no part of the row's words: patching it changes nothing the row says.
    '/frame-in-row':
      '<title>Rows</title><main><ul><li><span>Order A</span> <iframe title="Map" srcdoc="<p>map</p>">old fallback</iframe> <button>Cancel</button></li></ul><p id=log></p></main>' +
      '<script>window.patchFallback = () => { document.querySelector("iframe").textContent = "new fallback"; }; document.querySelector("button").onclick = () => { document.getElementById("log").textContent += " cancel"; };</script>',
    // F11: a huge frame: 25,000 nodes before its button.
    '/frame-huge': '<title>Huge</title><iframe title="Huge" src="/frame-huge-inner"></iframe><button>After the frame</button>',
    '/frame-huge-inner':
      '<title>Huge inner</title><div id=big></div><button>Past the end</button><script>{ const big = document.getElementById("big"); for (let i = 0; i < 25000; i++) big.append(document.createElement("span")); }</script>',
    // wait_for: a button and a text drawn late inside a frame.
    '/frame-late': '<title>Late host</title><iframe title="Late" src="/frame-late-inner"></iframe>',
    '/frame-late-inner':
      '<title>Late</title><p>Waiting.</p><script>window.drawLate = () => { const b = document.createElement("button"); b.textContent = "Late in frame"; document.body.append(b); const p = document.createElement("p"); p.textContent = "Ready now"; document.body.append(p); };</script>',
    // F12: the same button in two sibling frames, each redrawn every 100 ms; and a top button the page moves into a frame.
    '/frame-twins':
      '<title>Twins</title><iframe title="Left" src="/frame-twin-inner"></iframe><iframe title="Right" src="/frame-twin-inner"></iframe>',
    '/frame-twin-inner':
      '<title>Twin</title><div id=slot></div><p id=log></p><script>const draw = () => { const b = document.createElement("button"); b.textContent = "Go"; b.onclick = () => { document.getElementById("log").textContent += " go"; }; document.getElementById("slot").replaceChildren(b); }; draw(); const timer = setInterval(draw, 100);' +
      'window.removeGo = () => { clearInterval(timer); document.getElementById("slot").replaceChildren(); }; window.holdStill = () => clearInterval(timer);</script>',
    '/frame-swallows':
      '<title>Swallows</title><main><div id=m><button id=fold>Fold</button></div><p id=log></p></main>' +
      '<script>window.swallow = () => { const f = document.createElement("iframe"); f.title = "Swallowed"; f.srcdoc = "<p>here</p>"; f.onload = () => f.contentDocument.body.append(document.getElementById("fold")); document.getElementById("m").append(f); };</script>',
    // B5: a top button adopted into a frame (the live node, moved), and a frame's button adopted into the top.
    '/frame-adopt':
      '<title>Adopt</title><main><button id=mv>Move me</button><iframe id=f title="Widget" src="/frame-widget"></iframe><div id=here></div></main>' +
      '<script>window.intoFrame = () => document.getElementById("f").contentDocument.body.append(document.getElementById("mv")); window.outOfFrame = () => document.getElementById("here").append(document.getElementById("f").contentDocument.querySelector("button"));</script>',
    // B4: frames that aren't shown: 0×0, and put off the page.
    '/frame-hidden':
      '<title>Hidden frames</title><main><h1>Hidden</h1><iframe title="Zero" src="/frame-widget" width=0 height=0 style="border:0"></iframe><iframe title="Away" src="/frame-widget" style="position:absolute;left:-9999px"></iframe></main>',
    // B2: editor frames (an editable body; designMode), with words typed in them.
    '/frame-editor':
      '<title>Compose</title><main><iframe title="Message body" src="/frame-editor-inner"></iframe><iframe title="Rich note" srcdoc="<p>draft secret words</p><script>document.designMode = &quot;on&quot;;</script>"></iframe>' +
      // #320's SF2: editor frames that are sensitive by their name, as the same fields at the top are.
      '<iframe title="Card number" srcdoc="<body contenteditable>4242</body>"></iframe><iframe title="Password" srcdoc="<body contenteditable>hunter2</body>"></iframe>' +
      // #320's round 2 (Fable's S1): sensitive by the editor's own label, whatever the frame is called (or not called).
      '<iframe title="Notes" srcdoc="<body contenteditable aria-label=&quot;Card number&quot;>4111</body>"></iframe><iframe srcdoc="<body contenteditable aria-label=&quot;Password&quot;>s3cret</body>"></iframe></main>',
    '/frame-editor-inner': '<title>Body</title><body contenteditable><p>typed secret words</p>direct secret words<span contenteditable="false">island secret words <button>Mention chip</button></span></body>',
    // #275 slice 1: frames of another origin of the same site (the page at a.localhost, its frames at <sub>.a.localhost),
    // read in their own worlds, with no ref; and those that stay closed.
    // #451 round 1: Fable's probes (another site's frame and a pay frame in same-shaped wrappers; the pay one at 0×0),
    // a frame in a closed shadow root beside another site's, twin same-site frames in same-shaped wrappers; a hidden
    // root, a chain four deep, a frame of another origin under a same-origin frame.
    '/xo-sibs': '<title>Sibs</title><main><script>const make = (title, sub, path, set) => { const f = document.createElement("iframe"); f.title = title; f.src = location.protocol + "//" + (sub ? sub + "." + location.host : "127.0.0.1:" + location.port) + path; f.width = 300; f.height = 120; if (set) set(f); return f; }; const wrap = (f) => { const d = document.createElement("div"); d.className = "slot"; d.append(f); document.querySelector("main").append(d); };wrap(make("Ads", "", "/xo-pay")); wrap(make("Payment", "pay", "/xo-pay"));</script></main>',
    '/xo-sibs-zero': '<title>Sibs</title><main><script>const make = (title, sub, path, set) => { const f = document.createElement("iframe"); f.title = title; f.src = location.protocol + "//" + (sub ? sub + "." + location.host : "127.0.0.1:" + location.port) + path; f.width = 300; f.height = 120; if (set) set(f); return f; }; const wrap = (f) => { const d = document.createElement("div"); d.className = "slot"; d.append(f); document.querySelector("main").append(d); };wrap(make("Ads", "", "/xo-pay")); wrap(make("Payment", "pay", "/xo-pay", (f) => { f.width = 0; f.height = 0; f.style.border = "0"; }));</script></main>',
    '/xo-shadow': '<title>Shadow</title><main><script>const make = (title, sub, path, set) => { const f = document.createElement("iframe"); f.title = title; f.src = location.protocol + "//" + (sub ? sub + "." + location.host : "127.0.0.1:" + location.port) + path; f.width = 300; f.height = 120; if (set) set(f); return f; }; const wrap = (f) => { const d = document.createElement("div"); d.className = "slot"; d.append(f); document.querySelector("main").append(d); };wrap(make("Ads", "", "/xo-pay")); const host = document.createElement("div"); document.querySelector("main").append(host); host.attachShadow({ mode: "closed" }).append(make("Hidden pay", "pay", "/xo-pay"));</script></main>',
    '/xo-twins': '<title>Twins</title><main><script>const make = (title, sub, path, set) => { const f = document.createElement("iframe"); f.title = title; f.src = location.protocol + "//" + (sub ? sub + "." + location.host : "127.0.0.1:" + location.port) + path; f.width = 300; f.height = 120; if (set) set(f); return f; }; const wrap = (f) => { const d = document.createElement("div"); d.className = "slot"; d.append(f); document.querySelector("main").append(d); };wrap(make("Pay one", "pay", "/xo-pay")); wrap(make("Help one", "help", "/xo-help"));</script></main>',
    // #472: another origin's frame in a form whose controls shadow parentNode, childNodes, parentElement and previousElementSibling (the frame key).
    '/xo-clobber': '<title>Clobber frames</title><main><form id=f><input name=parentElement aria-label="Field parentElement"><input name=previousElementSibling aria-label="Field previousElementSibling"><input name=parentNode aria-label="Field parentNode"><input name=childNodes aria-label="Field childNodes"></form><p>Words after the forms</p><script>const f = document.createElement("iframe"); f.title = "Help"; f.src = location.protocol + "//help." + location.host + "/xo-help"; f.width = 300; f.height = 120; document.getElementById("f").append(f);</script></main>',
    '/xo-help': '<title>Help</title><button>Help button</button>',
    // #451 round 2, NS1: a banner put in and taken out before three same-shaped wrappers, every few ms, so every place
    // after it moves between the walk and the pairing.
    '/xo-banner': '<title>Banner</title><main><script>const make = (title, sub, path) => { const f = document.createElement("iframe"); f.title = title; f.src = location.protocol + "//" + (sub ? sub + "." + location.host : "127.0.0.1:" + location.port) + path; f.width = 300; f.height = 120; return f; }; const wrap = (f) => { const d = document.createElement("div"); d.className = "slot"; d.append(f); document.querySelector("main").append(d); };wrap(make("Ads", "", "/xo-help")); wrap(make("Payment", "pay", "/xo-pay")); wrap(make("Help", "help", "/xo-help")); const main = document.querySelector("main"); let b = null; setInterval(() => { if (b) { b.remove(); b = null; } else { b = document.createElement("p"); b.textContent = "Sale!"; main.prepend(b); } }, 3);</script></main>',
    '/xo-hidden': '<title>Hidden</title><body hidden><button>Hidden button</button></body>',
    '/xo-hidden-top': '<title>Hiding</title><main><script>const make = (title, sub, path, set) => { const f = document.createElement("iframe"); f.title = title; f.src = location.protocol + "//" + (sub ? sub + "." + location.host : "127.0.0.1:" + location.port) + path; f.width = 300; f.height = 120; if (set) set(f); return f; }; const wrap = (f) => { const d = document.createElement("div"); d.className = "slot"; d.append(f); document.querySelector("main").append(d); };wrap(make("Hides", "pay", "/xo-hidden"));</script></main>',
    // A chain: each frame of another origin makes the next (d1., d2., …), to five.
    '/xo-nest': '<title>Nest</title><main><button>Level button</button><script>const n = Number(new URLSearchParams(location.search).get("n") || 0); if (n < 5) { const f = document.createElement("iframe"); f.title = "Level " + (n + 1); f.width = 300; f.height = 200; const port = location.port; f.src = location.protocol + "//d" + (n + 1) + ".a.localhost:" + port + "/xo-nest?n=" + (n + 1); document.querySelector("main").append(f); }</script></main>',
    '/xo-under-same': '<title>Under</title><main><iframe title="Same" src="/xo-same-inner" width=400 height=200></iframe></main>',
    '/xo-same-inner': '<title>Same</title><main><button>Same button</button><script>const make = (title, sub, path, set) => { const f = document.createElement("iframe"); f.title = title; f.src = location.protocol + "//" + (sub ? sub + "." + location.host : "127.0.0.1:" + location.port) + path; f.width = 300; f.height = 120; if (set) set(f); return f; }; const wrap = (f) => { const d = document.createElement("div"); d.className = "slot"; d.append(f); document.querySelector("main").append(d); };wrap(make("Pay under same", "pay", "/xo-pay"));</script></main>',
    '/xo-top': '<title>Checkout</title><main><h1>Checkout</h1><button onclick="0">Note</button><script>const add = (title, sub, path, set) => { const f = document.createElement("iframe"); f.title = title; f.src = location.protocol + "//" + (sub ? sub + "." + location.host : "127.0.0.1:" + location.port) + path; f.width = 300; f.height = 120; if (set) set(f); document.querySelector("main").append(f); };add("Payment", "pay", "/xo-pay");</script></main>',
    '/xo-pay': '<title>Card</title><h1>Card</h1><p>Card accepted soon</p><a href="#more">Link notes: this line runs on past the snapshot clip of a hundred and twenty characters, and on for a good while more, so its tail is only in the full text, then the tail of the long link</a><h2>Heading notes: this line runs on past the snapshot clip of a hundred and twenty characters, and on for a good while more, so its tail is only in the full text, then the tail of the long heading</h2><div style="cursor:pointer"><p>Box notes: this line runs on past the snapshot clip of a hundred and twenty characters, and on for a good while more, so its tail is only in the full text, then the first paragraph</p><p>and the tail of the pointer box</p></div><button aria-label="Submit order">Processing payment</button><p>Card notes: this card is charged in the currency of the shop, and any fees that your bank adds are its own and are shown on your statement later on, and the tail of the long card note</p><button>Pay now</button><iframe title="Inner" srcdoc="<button>Inner button</button>"></iframe>',
    '/xo-csp': '<title>Boxed</title><button>CSP inside</button>',
    '/xo-wrap': '<title>Wrap</title><main><p>Wrapped words</p><script>const f = document.createElement("iframe"); f.title = "Deep"; f.src = location.protocol + "//pay.a.localhost:" + location.port + "/xo-pay"; document.querySelector("main").append(f);</script></main>',
    '/xo-closed':
      '<title>Closed</title><main><h1>Closed</h1><script>const add = (title, sub, path, set) => { const f = document.createElement("iframe"); f.title = title; f.src = location.protocol + "//" + (sub ? sub + "." + location.host : "127.0.0.1:" + location.port) + path; f.width = 300; f.height = 120; if (set) set(f); document.querySelector("main").append(f); };' +
      'add("Sandboxed", "pay", "/xo-pay", (f) => f.setAttribute("sandbox", "allow-scripts")); add("CSP", "pay", "/xo-csp"); ' +
      'add("Zero", "pay", "/xo-pay", (f) => { f.width = 0; f.height = 0; f.style.border = "0"; }); add("Away", "pay", "/xo-pay", (f) => { f.style.position = "absolute"; f.style.left = "-9999px"; }); ' +
      'add("Never", "never", "/xo-pay"); add("Other site", "", "/xo-wrap"); ' +
      // An in-process data: frame (its tree origin is ://, its document's 'null'): the only one that reaches the origin rule.
      'add("Data", "", "", (f) => { f.src = "data:text/html,<button>Data inside</button>"; });</script></main>',
    '/xo-nine': '<title>Nine</title><main><h1>Nine</h1><script>const add = (title, sub, path, set) => { const f = document.createElement("iframe"); f.title = title; f.src = location.protocol + "//" + (sub ? sub + "." + location.host : "127.0.0.1:" + location.port) + path; f.width = 300; f.height = 120; if (set) set(f); document.querySelector("main").append(f); };for (let i = 0; i < 9; i++) add("Frame " + i, "p" + i, "/xo-pay");</script></main>',
    '/xo-eight': '<title>Eight</title><main><h1>Eight</h1><script>const add = (title, sub, path, set) => { const f = document.createElement("iframe"); f.title = title; f.src = location.protocol + "//" + (sub ? sub + "." + location.host : "127.0.0.1:" + location.port) + path; f.width = 300; f.height = 120; if (set) set(f); document.querySelector("main").append(f); };for (let i = 0; i < 8; i++) add("Frame " + i, "p" + i, "/xo-pay");</script></main>',
    // Only another site's frames and same-origin ones (#451's perf nit): marked, but no frame of the site's to read.
    '/xo-ads': '<title>Ads</title><main><h1>Ads</h1><iframe title="Same" srcdoc="<button>Same one</button>"></iframe><iframe title="Same 2" src="/xo-help"></iframe><script>for (let i = 0; i < 3; i++) { const f = document.createElement("iframe"); f.title = "Ad " + i; f.src = location.protocol + "//127.0.0.1:" + location.port + "/xo-help"; document.querySelector("main").append(f); }</script></main>',
    '/xo-none': '<title>None</title><main><h1>None</h1><p>No frames here</p><button>Plain</button></main>',
    // B1: a top whose origin is opaque (a CSP sandbox, its header set by the server) with a srcdoc frame.
    // B1: a frame of another origin made readable by document.domain (both relax to a.localhost, with
    // Origin-Agent-Cluster: ?0): its document can be read, but its origin isn't the top's, so it's never entered.
    '/frame-dd':
      '<title>Relaxed</title><main><script>document.domain = "a.localhost"; const f = document.createElement("iframe"); f.title = "Relaxed"; f.src = location.protocol + "//b." + location.host + "/frame-dd-inner"; document.querySelector("main").append(f);</script></main>',
    '/frame-dd-inner': '<title>Inner</title><script>document.domain = "a.localhost";</script><button>Relaxed inside</button>',
    // A CSP-sandboxed (opaque) top, with a srcdoc frame and a script-made blank one. Chord's world can't read either
    // frame's document here (#320's N2), so this pins that they stay unread, not the 'null' guard itself.
    '/frame-opaque':
      '<title>Opaque</title><main><iframe title="Inner" srcdoc="<button>Inside</button>"></iframe></main>' +
      '<script>const f = document.createElement("iframe"); f.title = "Blank"; document.querySelector("main").append(f); f.contentDocument.body.innerHTML = "<button>Blank inside</button>";</script>',
    // F10 (PR 1): the same card form at the top, to compare with the frame's.
    '/card-top':
      '<title>Checkout top</title><form method=post action="/frame-pay"><label>Card number <input autocomplete=cc-number name=cc></label><label>Expiry <input autocomplete=cc-exp name=exp></label><button>Pay now</button></form>',
    // F3: a same-origin frame, see-through, put over a top button.
    '/frame-decoy':
      '<title>Decoy</title><main style="position:relative"><button id=pay style="width:200px;height:60px">Pay</button>' +
      '<iframe title="Decoy" srcdoc="<p>.</p>" style="position:absolute;left:0;top:0;width:220px;height:80px;opacity:0.01;border:0"></iframe><p id=log></p></main>' +
      '<script>document.getElementById("pay").onclick = () => { document.getElementById("log").textContent += " paid"; };</script>',
    // #347 (PR 2 owes position): two frames in one item; the page reorders them with moveBefore (their documents kept).
    '/frame-reorder':
      '<title>Reorder</title><main><section aria-label="Shelf"><iframe id=a title="Widget" src="/frame-widget"></iframe><iframe id=b title="Spare" src="/frame-widget"></iframe></section></main>' +
      '<script>window.reorder = () => { const s = document.querySelector("section"); s.moveBefore(document.getElementById("b"), document.getElementById("a")); };</script>',
    // #347 (Argon's F3 list): a decoy put over the target frame as the pointer arrives; and one of another site.
    '/frame-decoy-late':
      '<title>Late decoy</title><main style="position:relative"><iframe title="Target" src="/frame-decoy-late-inner" style="width:300px;height:150px;border:0"></iframe></main>' +
      '<script>window.decoy = () => { const d = document.createElement("iframe"); d.title = "Decoy"; d.srcdoc = "<p>.</p>"; d.style.cssText = "position:absolute;left:0;top:0;width:300px;height:150px;opacity:0.01;border:0"; document.querySelector("main").append(d); };</script>',
    '/frame-decoy-late-inner':
      '<title>Target</title><button id=b>Widget go</button><p id=log></p><script>const b = document.getElementById("b"); b.onclick = () => { document.getElementById("log").textContent += " go"; }; b.addEventListener("mouseenter", () => parent.decoy(), { once: true });</script>',
    '/frame-decoy-nested': '<title>Nested decoy</title><main><iframe title="Target" src="/frame-decoy-nested-inner" style="width:300px;height:150px;border:0"></iframe></main>',
    '/frame-decoy-nested-inner':
      '<title>Target</title><body style="margin:0;position:relative"><button id=b>Widget go</button><p id=log></p>' +
      '<script>const b = document.getElementById("b"); b.onclick = () => { document.getElementById("log").textContent += " go"; }; b.addEventListener("mouseenter", () => { const d = document.createElement("iframe"); d.title = "Decoy"; d.srcdoc = "<p>.</p>"; d.style.cssText = "position:absolute;left:0;top:0;width:300px;height:150px;opacity:0.01;border:0"; document.body.append(d); }, { once: true });</script></body>',
    '/frame-decoy-other':
      '<title>Other decoy</title><main style="position:relative"><iframe title="Target" src="/frame-widget" style="width:300px;height:150px;border:0"></iframe></main>' +
      '<script>const d = document.createElement("iframe"); d.title = "Decoy"; d.src = location.origin.replace("127.0.0.1", "localhost") + "/frame-widget"; d.style.cssText = "position:absolute;left:0;top:0;width:300px;height:150px;opacity:0.01;border:0"; document.querySelector("main").append(d);</script>',
    // #347 (Argon's F4 list): a button at a frame's right edge, clicked twice at the same point (the off-and-back move).
    '/frame-edge': '<title>Edge</title><main><iframe title="Edge" src="/frame-edge-inner" style="width:240px;height:120px;border:0"></iframe></main>',
    '/frame-edge-inner':
      '<title>Edge</title><body style="margin:0"><button id=b style="position:absolute;right:0;top:40px;width:4px;height:24px;padding:0;border:0;min-width:0">E</button><p id=log style="margin-top:80px"></p>' +
      '<script>document.getElementById("b").onclick = () => { document.getElementById("log").textContent += " go"; };</script></body>',
    // #347 (Argon's F4 list): each of a frame's own transforms one at a time, and a zoom on the frame's own root.
    '/frame-bent':
      '<title>Bent</title><main>' +
      '<iframe title="Scaled" src="/frame-widget" style="scale:1.1"></iframe>' +
      '<iframe title="Rotated" src="/frame-widget" style="rotate:2deg"></iframe>' +
      '<iframe title="Translated" src="/frame-widget" style="translate:10px 0"></iframe>' +
      '<iframe title="On a path" src="/frame-widget" style="offset-path:path(\'M 0 0 L 12 0\')"></iframe>' +
      '<div style="perspective:400px"><iframe title="In perspective" src="/frame-widget"></iframe></div>' +
      '<iframe title="Root zoomed" src="/frame-zoomed-root"></iframe></main>',
    '/frame-zoomed-root': '<html style="zoom:1.25"><title>Zoomed root</title><button>Widget go</button><p id=log></p><script>document.querySelector("button").onclick = () => { document.getElementById("log").textContent += " go"; };</script></html>',
    // #347 (#273's rows in a frame): unnamed rows the page redraws by position, and rows that say nothing.
    '/frame-rows': '<title>Rows in a frame</title><main><iframe title="Orders" src="/p-index" style="width:400px;height:200px"></iframe></main>',
    '/frame-blank-rows': '<title>Blank rows</title><main><iframe title="Blank" src="/p-rows" style="width:400px;height:200px"></iframe></main>',
    // #347 (Argon's SF4): a frame's button that posts by fetch to another site: held by the send hold's card.
    '/frame-fetch': '<title>Fetch host</title><main><iframe title="Fetcher" src="/frame-fetch-inner"></iframe></main>',
    // #620: a frame of another site (localhost) that sends a keepalive POST when its page tells it to.
    '/frame-keep':
      '<title>Keep host</title><main><button id=p type=button>Ping the partner</button><iframe id=k title="Partner"></iframe></main>' +
      '<script>const k = document.getElementById("k"); k.src = location.origin.replace("127.0.0.1", "localhost") + "/frame-keep-inner"; document.getElementById("p").onclick = () => k.contentWindow.postMessage("send", "*");</script>',
    '/frame-keep-inner': '<title>Partner</title><script>addEventListener("message", () => fetch("/frame-keep-post", { method: "POST", body: "x", keepalive: true }));</script>',
    '/frame-own': '<title>Own</title><p>the page’s own site</p>',
    // #627 r2 (both reviewers' B): a frame of another site that starts going to the page's own site, then sends: in the
    // same task, or 500 ms on while the address answers slowly (5 s).
    '/frame-go':
      '<title>Go host</title><main><button id=s type=button>Go same</button><button id=w type=button>Go slow</button><iframe id=k title="Partner"></iframe></main>' +
      '<script>const k = document.getElementById("k"); k.src = location.origin.replace("127.0.0.1", "localhost") + "/frame-go-inner"; document.getElementById("s").onclick = () => k.contentWindow.postMessage("same|" + location.origin, "*"); document.getElementById("w").onclick = () => k.contentWindow.postMessage("slow|" + location.origin, "*");</script>',
    '/frame-go-inner':
      '<title>Partner</title><script>addEventListener("message", (e) => { const [how, to] = String(e.data).split("|"); const post = () => fetch("/frame-go-post", { method: "POST", body: "x", keepalive: true }); if (how === "same") { location = to + "/frame-own"; post(); } else { location = to + "/frame-go-slow"; setTimeout(post, 500); } });</script>',
    // #627 r3 (Opus's B): a frame A makes 400 ms after the page started leaving (a slow address), which sends at once.
    '/frame-leaving':
      '<title>Late host</title><main><button id=g type=button>Go late</button><iframe id=k title="Partner"></iframe></main>' +
      '<script>const k = document.getElementById("k"); k.src = location.origin.replace("127.0.0.1", "localhost") + "/frame-leaving-a"; document.getElementById("g").onclick = () => { k.contentWindow.postMessage("late|" + location.origin, "*"); location = "/frame-go-slow"; };</script>',
    '/frame-leaving-a':
      '<title>A</title><script>addEventListener("message", (e) => { const to = String(e.data).split("|")[1]; setTimeout(() => { const b = document.createElement("iframe"); b.src = to + "/frame-leaving-b"; document.body.append(b); }, 400); });</script>',
    '/frame-leaving-b': '<title>B</title><script>fetch(location.origin.replace("127.0.0.1", "localhost") + "/frame-leaving-post", { method: "POST", body: "x", keepalive: true }).catch(() => {});</script>',
    '/frame-fetch-inner':
      '<title>Fetcher</title><button id=b type=button>Tell a partner</button><p id=log></p>' +
      '<script>document.getElementById("b").onclick = () => { fetch(location.origin.replace("127.0.0.1", "localhost") + "/frame-fetch-post", { method: "POST", body: "x" }).then(() => { document.getElementById("log").textContent += " sent"; }, () => { document.getElementById("log").textContent += " failed"; }); };</script>',
    // #351 (Opus's S2): frames in boxes moved by nothing (an identity transform: a slide-in done, a layer hack), by a
    // plain 2D translation above, and a frame whose own transform is the identity: each acts.
    '/frame-slid':
      '<title>Slid</title><main>' +
      '<div style="transform:translateY(0)"><iframe title="Slid in" src="/frame-widget"></iframe></div>' +
      '<div style="transform:translateZ(0)"><iframe title="Layer" src="/frame-widget"></iframe></div>' +
      '<div style="translate:0 12px"><div style="transform:translate(7px, 5px)"><iframe title="Shifted" src="/frame-widget"></iframe></div></div>' +
      '<iframe title="Own identity" src="/frame-widget" style="transform:translate(0, 0) scale(1); rotate:0deg; scale:1"></iframe></main>',
    // #351 (Opus's S1): a top button that adds another site's widget, which never finishes loading while the test runs.
    '/widget-add':
      '<title>Widgets</title><main><button onclick="const f = document.createElement(\'iframe\'); f.title = \'Chat\'; f.src = location.origin.replace(\'127.0.0.1\', \'localhost\') + \'/slow-widget\'; document.querySelector(\'main\').append(f); document.getElementById(\'log\').textContent = \'added\'">Load chat</button><p id=log></p></main>',
    // #351 (Neon's N2, B4): a relative link in a frame at a remove address goes to that frame's base (a remove step),
    // never to the top's (no step).
    '/frame-rel': '<title>Relative</title><main><iframe title="Account" src="/account/remove/frame"></iframe></main>',
    '/account/remove/frame': '<title>Account</title><a href="now" onclick="window.clicks = (window.clicks || 0) + 1">View</a>',
    // #351 round 2 (Opus): a frame's link to an address that answers 204 (no content: the navigation is aborted).
    '/frame-nocontent': '<title>No content</title><main><iframe title="Quiet" src="/frame-nocontent-inner"></iframe></main>',
    '/frame-nocontent-inner': '<title>Quiet</title><a href="/no-content">Nothing here</a>',
    // #351 (Neon's SF1): a frame whose button has the frame removed a task after the pointer arrives (while the hit test
    // waits for the move's handlers).
    '/frame-leaves': '<title>Leaves</title><main><iframe title="Leaving" src="/frame-leaves-inner"></iframe></main>',
    '/frame-leaves-inner':
      '<title>Leaving</title><button id=b>Leave go</button><script>document.getElementById("b").addEventListener("mouseenter", () => { const f = frameElement; const up = parent; up.setTimeout(() => { up.goneLog = "removed"; f.remove(); }, 0); }, { once: true });</script>',
    // Its changes come 40 ms apart (under the settle's quiet, ACT_SETTLE_QUIET_MS) and end by about 300 ms, inside the
    // settle's own limit (ACT_SETTLE_MS, 500): 70 ms apart, they ran past it (#351's merge tier, macOS). Timed by
    // MessageChannel posts, never setTimeout, which a background tab's frame may have throttled past the settle's quiet
    // (macOS, 1 repeat in 5).
    '/frame-busy': '<title>Busy host</title><main><iframe title="Busy" src="/frame-busy-inner"></iframe></main>',
    '/frame-busy-inner':
      '<title>Busy</title><button id=b>Work</button><p id=log></p><script>const ch = new MessageChannel(); let next = null; ch.port1.onmessage = () => { if (!next) return; if (performance.now() < next.at) return void ch.port2.postMessage(0); const f = next.fn; next = null; f(); }; const later = (fn, ms) => { next = { fn, at: performance.now() + ms }; ch.port2.postMessage(0); }; document.getElementById("b").onclick = () => { let n = 0; const step = () => { n++; document.getElementById("log").textContent = n < 8 ? "working " + n : "all done"; if (n < 8) later(step, 40); }; step(); };</script>',
    // #347: a frame whose button says when the pointer is on it.
    '/frame-hover': '<title>Hover host</title><main><iframe title="Hover" src="/frame-hover-inner"></iframe></main>',
    '/frame-hover-inner':
      '<title>Hover</title><button id=b>Point here</button><p id=log></p><script>document.getElementById("b").addEventListener("mouseenter", () => { document.getElementById("log").textContent += " hovered"; });</script>',
    // F3 (PR 2): a see-through same-origin frame put over the target frame's button.
    '/frame-decoy-target':
      '<title>Decoy over a frame</title><main style="position:relative"><iframe title="Target" src="/frame-widget" style="width:300px;height:150px;border:0"></iframe>' +
      '<iframe title="Decoy" srcdoc="<p>.</p>" style="position:absolute;left:0;top:0;width:300px;height:150px;opacity:0.01;border:0"></iframe></main>',
    // F4 (PR 2): a frame in a scrolled, padded, bordered box; and a transformed frame.
    '/frame-moved':
      '<title>Moved</title><div style="height:900px"></div><div id=box style="overflow:auto;height:300px;padding:17px;border:9px solid #333"><div style="height:400px"></div>' +
      '<iframe title="Moved" src="/frame-widget" style="border:6px solid #000;padding:11px"></iframe><div style="height:400px"></div></div>' +
      '<iframe title="Turned" src="/frame-widget" style="transform:rotate(3deg) scale(1.1)"></iframe>' +
      // #347 (B7): a zoomed frame, a frame in a transformed box, one in a zoomed box: transforms and zoom aren't
      // inherited, so the frame alone looks plain.
      '<iframe title="Zoomed" src="/frame-widget" style="zoom:1.5"></iframe>' +
      '<div style="transform:translateX(40px) scale(1.05)"><iframe title="In turned box" src="/frame-widget"></iframe></div>' +
      '<div style="zoom:0.8"><iframe title="In zoomed box" src="/frame-widget"></iframe></div>',
    // F6 and F7 (PR 2): a frame's form that posts to another site; one with no action (it posts to the frame's own address).
    '/frame-post': '<title>Posts</title><iframe title="Partner form" src="/frame-post-inner"></iframe><iframe title="Plain form" src="/frame-plain-inner"></iframe>',
    '/frame-post-inner':
      '<title>Partner</title><script>document.write("<form method=post action=\'" + location.origin.replace("127.0.0.1", "localhost") + "/partner-order\'><button>Send to partner</button></form>");</script>',
    '/frame-plain-inner': '<title>Plain</title><form method=post><label>Note <input name=note></label><button>Save note</button></form>',
    // F5 (PR 3): a frame that takes the focus to the top on keydown.
    '/frame-steals':
      '<title>Steals</title><input id=top aria-label="Top field"><iframe title="Stealer" src="/frame-steals-inner"></iframe>',
    '/frame-steals-inner':
      '<title>Stealer</title><label>Comment <input id=c></label><script>const c = document.getElementById("c"); const steal = () => parent.document.getElementById("top").focus(); if (parent.location.search.includes("input")) c.addEventListener("beforeinput", steal); else c.addEventListener("keydown", steal);</script>',
    // #352 (F5): a frame's field whose beforeinput takes the focus to a sibling frame's field.
    '/frame-steals-sib':
      '<title>Siblings</title><iframe title="Stealer" srcdoc="<label>Comment <input id=c></label><script>document.getElementById(&quot;c&quot;).addEventListener(&quot;beforeinput&quot;, () => parent.document.querySelector(&quot;iframe[title=Other]&quot;).contentDocument.getElementById(&quot;t&quot;).focus());</script>"></iframe>' +
      '<iframe title="Other" srcdoc="<label>Code <input id=t></label>"></iframe>',
    // F10 (PR 3): a card form in a frame.
    '/frame-card': '<title>Checkout</title><iframe title="Payment" src="/frame-card-inner"></iframe>',
    '/frame-card-inner':
      '<title>Payment</title><form method=post action="/frame-pay"><label>Card number <input autocomplete=cc-number name=cc></label><label>Expiry <input autocomplete=cc-exp name=exp></label><button>Pay now</button></form>',
    '/aria-body': '<title>Editor</title><body contenteditable aria-label="Pay body">Draft</body>',
    '/root-editor': '<!doctype html><html contenteditable><head><title>Root</title></head><body><p>typed root</p></body></html>',
    '/design': '<title>Design</title><p>typed secret</p><script>document.designMode = "on";</script>',
    '/ghosts': '<title>Ghosts</title><main><p>Shown text</p><iframe srcdoc="<p>in the frame</p>">Ghost text</iframe><button style="width:0;height:0;padding:0;border:0;overflow:hidden">Ghost</button><div id=host></div></main><script>document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = "<p>Shadow wait</p>";</script>',
    '/form20': `<title>Sign up</title><main><form onsubmit="return false"><h1>Sign up</h1>${Array.from({ length: 20 }, (_, i) => `<label>Field ${i + 1} <input name=f${i + 1}></label>`).join('')}</form></main>`,
    '/drawn': '<title>Lobby</title><div id=app></div><p id=log></p><script>setTimeout(() => { document.getElementById("app").innerHTML = "<h1>Lobby</h1><button>Join table</button>"; document.querySelector("#app button").onclick = () => { document.getElementById("log").textContent += " joined"; }; }, 600)</script>',
    '/timed': '<title>Timed table</title><style>.act{cursor:pointer;display:inline-block;padding:8px 12px;margin:4px;border:1px solid #888}</style><main><div role=region aria-label="Table 9"><p id=status>Waiting for the others</p><div id=controls></div></div><p id=log></p></main><script src="/timed.js"></script>',
    '/game': '<title>Game</title><style>.act{cursor:pointer;display:inline-block;padding:8px 12px;margin:4px;border:1px solid #888}</style><main><div id=table role=region aria-label="Table 3" tabindex=-1><div id=controls></div><label>Bet <input id=bet></label> <button id=rankings>Hand rankings</button></div><p id=log></p></main><script src="/game.js"></script>',
    // The press tried again (the review of #117, round 3): the page replaces its button as the pointer arrives, once
    // armed (window.arm), in the way ?m= says.
    '/moves': '<title>Moves</title><main id=m></main><p id=log></p><script src="/moves.js"></script>',
    // Round 1 of #270 (B1): twin rows, each with its Cancel, and twin toolbars, each with its Pick. The test changes
    // them between a snapshot's answer and the task after it (chordTestHooks.agentBeforeFinish).
    '/role-twins':
      '<title>Twins</title><div id=list><div id=w1 role=row><button onclick="log(\'cancel A\')">Cancel</button></div>' +
      '<div id=w2 role=row><button onclick="log(\'cancel B\')">Cancel</button></div></div>' +
      '<div id=c1 role=toolbar><button onclick="log(\'confirm 1\')">Pick</button></div>' +
      '<div id=c2 role=toolbar><button onclick="log(\'confirm 2\')">Pick</button></div>' +
      '<p id=log></p><script>function log(t) { document.getElementById("log").textContent += t + ";"; }</script>',
    '/redraws': '<title>Redraws</title><div id=big></div><div id=keep><button id=kb>Keep</button></div><div id=pt role=region aria-label="Table 7"><button>Muck</button> <button>Muck</button></div><main id=m></main><p id=log></p><script src="/redraws.js"></script>',
    '/act':
      '<title>Act</title><style>body{margin:0}button,input{position:fixed;left:20px;width:200px;height:40px}button{top:20px}input{top:80px}#log{margin-top:140px}</style>' +
      '<button id=b>Go</button><input id=i><p id=log></p><script>const log = (t, e) => { document.getElementById("log").textContent += t + ":" + e.isTrusted + " "; };' +
      'b.addEventListener("click", (e) => log("click", e)); i.addEventListener("keydown", (e) => log("keydown-" + e.key, e)); i.addEventListener("beforeinput", (e) => log("beforeinput-" + e.inputType, e));</script>',
  };
  const server = createServer((req, res) => {
    const thirdOrigin = `http://localhost:${(server.address() as AddressInfo).port}`;
    asked.push(`${String(req.headers.host).split(':')[0]} ${req.url}`);
    // #115 (M1): icons. One of the page's own origin that redirects to another origin; the others, plain pictures.
    if (req.url === '/fav-redirect') return void (res.writeHead(302, { location: `${thirdOrigin}/fav-target.png` }), res.end());
    // #941: a redirect to wherever ?to= says.
    if (req.url?.startsWith('/302?')) return void (res.writeHead(302, { location: new URLSearchParams(req.url.slice(5)).get('to') ?? '/' }), res.end());
    // #953: a page that answers a moment late, so a frame's navigation there is still on its way.
    if (req.url?.startsWith('/slow?')) {
      const ms = Math.min(Number(new URLSearchParams(req.url.slice(6)).get('ms')) || 0, 5_000);
      return void setTimeout(() => (res.writeHead(200, { 'content-type': 'text/html' }), res.end('<!doctype html><title>Slow</title>')), ms);
    }
    if (req.url === '/fav-cookie.png') iconCookies.push(String(req.headers.cookie ?? ''));
    if (req.url === '/fav-own.png' || req.url === '/fav-other.png' || req.url === '/fav-target.png' || req.url === '/fav-cookie.png') {
      return void (res.writeHead(200, { 'content-type': 'image/png' }), res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')));
    }
    // #112 review 2: an allowed POST that a 307 sends on to another site, with its body.
    if (req.method === 'POST' && req.url === '/redir307') {
      reached.push('POST /redir307');
      req.resume();
      res.writeHead(307, { location: `${thirdOrigin}/landed` });
      res.end();
      return;
    }
    // Workers' scripts (#112 review 2): a dedicated, a shared and a service worker, each sending when told.
    const scripts: Record<string, string> = {
      '/w.js':
        'const report = (p, what) => p.then(() => postMessage(what + " sent"), (e) => postMessage(what + ": " + e.message));' +
        'onmessage = (e) => {' +
        ' if (e.data === "fetch") report(fetch("/worker-save", { method: "POST", body: "x" }), "worker");' +
        ' if (e.data === "xhr") { try { const x = new XMLHttpRequest(); x.open("POST", "/worker-xhr"); x.send("x"); postMessage("xhr sent"); } catch (err) { postMessage("xhr: " + err.message); } }' +
        ' if (e.data === "nested") { const n = new Worker("/w.js"); n.onmessage = (m) => postMessage("nested " + m.data); n.postMessage("fetch"); }' +
        ' if (e.data === "putback") { try { delete self.fetch; } catch {} try { self.fetch = () => 0; } catch {} report(fetch("/worker-putback", { method: "POST", body: "x" }), "putback"); }' +
        '};',
      '/shared.js': 'onconnect = (e) => { const port = e.ports[0]; port.onmessage = () => fetch("/shared-save", { method: "POST", body: "x" }); };',
      '/timed.js': `
        const status = document.getElementById('status');
        const c = document.getElementById('controls');
        const log = document.getElementById('log');
        const OTHERS_MS = Number(new URLSearchParams(location.search).get('others') || 3000);
        const CLOCK_MS = 15000;
        let turn = null;
        const render = () => {
          if (!turn) { c.innerHTML = ''; return; }
          const left = Math.max(0, Math.ceil((CLOCK_MS - (performance.now() - turn.at)) / 1000));
          c.innerHTML = '<div class=act>Fold</div><div class=act>Call</div><div class=act>Raise</div>';
          status.textContent = 'Your turn: ' + left + ' s';
        };
        const yourTurn = () => {
          turn = { at: performance.now(), n: (turn ? turn.n : 0) + 1 };
          window.turnAt = Date.now();
          turn.clock = setTimeout(() => { log.textContent += ' auto-folded'; others(); }, CLOCK_MS);
          render();
        };
        const others = () => {
          if (turn) clearTimeout(turn.clock);
          turn = null;
          status.textContent = 'Waiting for the others';
          render();
          setTimeout(yourTurn, OTHERS_MS);
        };
        setInterval(render, 100);
        c.addEventListener('click', (e) => {
          const a = e.target.closest('.act');
          if (!a || !turn) return;
          log.textContent += ' ' + a.textContent + ' after ' + Math.round(performance.now() - turn.at) + ' ms';
          others();
        });
        others();
      `,
      '/game.js': `
        const c = document.getElementById('controls');
        const log = document.getElementById('log');
        const render = () => { c.innerHTML = '<div class=act data-a=fold>Fold</div><div class=act data-a=call>Call</div><div class=act data-a=raise>Raise</div>'; };
        render();
        if (location.search.includes('raf')) { const frame = () => { render(); requestAnimationFrame(frame); }; requestAnimationFrame(frame); } else setInterval(render, 100);
        c.addEventListener('click', (e) => { const a = e.target.closest('.act'); if (a) log.textContent += ' ' + a.textContent; });
        document.getElementById('rankings').addEventListener('click', () => { log.textContent += ' rankings'; });
        const bet = document.getElementById('bet');
        // Enter takes the bet on its keydown, then gives the table the focus (the owner's game: round 3 of #117).
        bet.addEventListener('keydown', (e) => { if (e.key === 'Enter') { log.textContent += ' bet ' + bet.value; document.getElementById('table').focus(); } });
        // The page's tick takes the focus to its table (keyboard shortcuts), once a second.
        setInterval(() => document.getElementById('table').focus(), 1000);
      `,
      '/moves.js': `
        const m = document.getElementById('m');
        const kind = new URLSearchParams(location.search).get('m') || 'once';
        // (A closed root takes a div with a button's role: a button can't have a shadow root.)
        const go = kind === 'closed' ? '<div class=row><div role=button tabindex=0>Go</div></div>' : '<div class=row><button>Go</button></div>';
        // Twins at the snapshot already (#211's review), redrawn as the pointer arrives.
        m.innerHTML = kind === 'twins' ? go + go : go;
        let armed = false;
        window.arm = () => { armed = true; };
        // On the pointer's (trusted) move: once (the second try finds it), every time (never), a decoy where it was and
        // it lower down, a closed root on it, a twin beside it, it in a form that posts.
        document.addEventListener('mousemove', (e) => {
          if (!armed || !e.isTrusted) return;
          if (kind !== 'every') armed = false;
          if (kind === 'once' || kind === 'every') m.innerHTML = go;
          if (kind === 'decoy') m.innerHTML = '<div class=row><button>Fold</button></div>' + go;
          if (kind === 'closed') { m.innerHTML = go; m.querySelector('[role=button]').attachShadow({ mode: 'closed' }).innerHTML = '<span>Go</span>'; }
          if (kind === 'twin' || kind === 'twins') m.innerHTML = go + go;
          if (kind === 'form') m.innerHTML = '<form method=post action=/wipe>' + go + '</form>';
        }, true);
        m.addEventListener('click', (e) => { const b = e.target.closest('button, [role=button]'); if (b) { e.preventDefault(); document.getElementById('log').textContent += ' ' + b.textContent; } });
      `,
      '/redraws.js': `
        window.mode = '';
        const m = document.getElementById('m');
        const render = () => {
          // A mode ending in ! redraws once, then holds still (a case that needs the node found to stay put).
          if (window.mode.endsWith('!') && window.drawn === window.mode) return;
          window.drawn = window.mode;
          const md = window.mode.replace('!', '');
          let h = '';
          h += md === 'framed' ? '<div class=row><iframe srcdoc="<button>Fold</button>"></iframe> <button>Call</button></div>' : '<div class=row><button>Fold</button> ' + (md === 'nocall' ? '' : '<button>Call</button>') + '</div>';
          h += '<ul>' + (md === 'gone1' || md === 'gone2' ? '' : '<li><span>Row one</span> <button>Delete</button></li>') + (md === 'gone2' ? '' : '<li><span>Row two</span> <button>Delete</button></li>') + '</ul>';
          h += md === 'swapdel' ? '<form method=post action=/wipe><div class=danger><button>Delete row</button></div></form>' : '<div class=danger><button>Delete row</button></div>';
          h += '<label>Nickname <input type=' + (md === 'pw' ? 'password' : 'text') + '></label>';
          h += '<label>Code <input type=text' + (md === 'otp' ? ' autocomplete=one-time-code' : '') + '></label>';
          h += '<label>Month <select' + (md === 'cc' ? ' autocomplete=cc-exp-month' : '') + '><option>01</option><option>02</option></select></label>';
          h += '<label>Day <input type=date' + (md === 'cc' ? ' autocomplete=cc-exp' : '') + '></label>';
          h += '<div class=pass><div role=button tabindex=0 id=pass>Pass</div></div>';
          h += '<a href="' + (md === 'relink' ? '/elsewhere' : '/home') + '"><x-in></x-in></a>';
          h += '<div class=solo><button>Check</button></div>' + (md === 'twin' ? '<div class=solo><button>Check</button></div>' : '');
          h += '<div role=region aria-label="' + (md === 'other' ? 'Table 4' : 'Table 3') + '"><button>Sit out</button></div>';
          // Unnamed rows and list items, in named sections, regions and dialogs (the review of #117, round 3).
          h += '<section aria-labelledby=t5><h3 id=t5>' + (md === 'lab' ? 'Table 6' : 'Table 5') + '</h3><table><tr><td><button>Fold here</button></td></tr></table></section>';
          h += '<div role=region aria-label=Lobby><div role=row aria-label="' + (md === 'seat' ? 'Seat 2' : 'Seat 1') + '"><button>Take seat</button></div></div>';
          h += '<div role=dialog aria-label="' + (md === 'hand' ? 'Hand 13' : 'Hand 12') + '"><ul><li><button>Show cards</button></li></ul></div>';
          h += '<form method=post action=/remove><label>Note <input name=note></label>' + (md === 'fields' ? '<label>Card <input name=cc autocomplete=cc-number></label>' : '') + '<button>Remove item</button></form>';
          m.innerHTML = h;
          if (md === 'closed') document.getElementById('pass').attachShadow({ mode: 'closed' }).innerHTML = '<span>Pass</span>';
          m.querySelector('x-in').attachShadow({ mode: 'open' }).innerHTML = '<button>Open the way</button>';
        };
        render();
        setInterval(render, 300);
        window.huge = () => { const big = document.getElementById('big'); for (let i = 0; i < 30000; i++) { const d = document.createElement('span'); d.textContent = 'x'; big.append(d); } };
        const logClicks = (e) => { const b = e.target.closest('button, [role=button]'); if (b && !b.closest('form')) { e.preventDefault(); document.getElementById('log').textContent += ' ' + b.textContent; } };
        m.addEventListener('click', logClicks);
        document.getElementById('pt').addEventListener('click', logClicks);
      `,
      '/sw.js':
        'self.addEventListener("install", () => self.skipWaiting()); self.addEventListener("activate", (e) => e.waitUntil(clients.claim()));' +
        'self.addEventListener("fetch", (e) => { if (e.request.method === "POST") e.respondWith(fetch(e.request)); });' +
        'self.addEventListener("message", () => fetch("/sw-own", { method: "POST", body: "x" }));',
    };
    if (req.url && scripts[req.url]) {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      res.end(scripts[req.url]);
      return;
    }
    // M2d: a form posted, or a delete address asked for, is recorded: the step card's journeys check what reached it.
    // Any method but a read (a preflight without a body is one: round 4 of #112).
    const sends = req.method !== 'GET' && req.method !== 'HEAD' && !(req.method === 'OPTIONS' && !Number(req.headers['content-length'] ?? 0));
    // #351 (Opus's S1): another site's widget that answers only long after any action's load limit.
    // #627 r2: the page's own site, answering in 5 s (a frame's slow navigation there).
    if (req.url === '/frame-go-slow') {
      const late = setTimeout(() => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<title>Own</title><p>slow</p>');
      }, 5000);
      late.unref();
      req.on('close', () => clearTimeout(late));
      return;
    }
    if (req.url === '/slow-widget') {
      const late = setTimeout(() => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<p>chat</p>');
      }, 15_000);
      late.unref();
      req.on('close', () => clearTimeout(late));
      return;
    }
    // #347 (SF1): the frame's form posting to its own address answers late, so only an action that waits for the
    // frame's load sees what it posted.
    if (req.method === 'POST' && req.url === '/frame-plain-inner') {
      reached.push('POST /frame-plain-inner');
      req.resume();
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<title>Done</title><p>done POST /frame-plain-inner</p>');
      }, 1200);
      return;
    }
    if (sends && req.url === '/file-answer') {
      reached.push('POST /file-answer');
      req.resume();
      res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="answer.zip"' });
      res.end('PK');
      return;
    }
    if (sends || /\/delete(\b|$)/.test(req.url ?? '')) {
      reached.push(`${req.method} ${req.url}`);
      req.resume();
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<title>Done</title><p>done ${req.method} ${req.url}</p>`);
      return;
    }
    if (req.url === '/no-content') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.url === '/file.zip') {
      res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="file.zip"' });
      res.end('PK');
      return;
    }
    const rows = /^\/rows-(\d+)$/.exec(req.url ?? '');
    // A hostile page: 2,000,000 text nodes in one div (the parser would join them, so a script makes them).
    const texts = '<title>Texts</title><div id=d></div><script>const d = document.getElementById("d"); for (let i = 0; i < 2000000; i++) d.appendChild(document.createTextNode("x "));</script>';
    // Round 5 of #110: a typical page that logged 1,000 large objects (acting's debugger session must not replay them).
    const noisy = rowsPage(300) + '<script>for (let i = 0; i < 1000; i++) console.log({ i, big: "x".repeat(10000), list: Array.from({ length: 200 }, (_, j) => ({ j })) });</script>';
    // M2c: a shop to act on. Its search (a GET form) lands on its results, which echo what was searched.
    const shop = /^\/shop\/results\?q=([a-z0-9]*)$/.exec(req.url ?? '');
    // The owner's default (2026-11-23): a page of everyday controls, for how often a harmless action sends data. Its
    // "third party" is the same server by another name (localhost), so it's another site.
    const port = (server.address() as AddressInfo).port;
    const third = `http://localhost:${port}`;
    const noise =
      '<title>Inbox</title><main><script>addEventListener("click", () => navigator.sendBeacon("' + third + '/collect", "click"), true);' +
      'const post = (u) => fetch(u, { method: "POST", body: "x" });</script>' +
      '<label><input type=checkbox onchange="post(\'/prefs\')"> Dark mode</label>' +
      '<button onclick="post(\'/messages/1/read\')">Mark as read</button>' +
      '<button onclick="post(\'/posts/1/like\')">Like</button>' +
      '<button onclick="fetch(\'/more\')">Show more</button>' +
      '<div role=tablist><button role=tab onclick="0">Details</button><button role=tab onclick="0">Reviews</button></div>' +
      '<details><summary>Shipping info</summary>Free over $50.</details>' +
      '<a href="/noise" ping="' + third + '/ping">Next page</a>' +
      // A frame of another site (localhost: another process), which saves when the page tells it to.
      '<iframe id=fr src="' + third + '/frame" title="Sync"></iframe><button onclick="document.getElementById(\'fr\').contentWindow.postMessage(\'save\', \'*\')">Sync</button>' +
      '</main>';
    const frame = '<title>Sync</title><script>addEventListener("message", () => fetch("/frame-save", { method: "POST", body: "x" }));</script>';
    // The send watch's cost: a page of 60 images (each a request through it).
    const heavy = '<title>Heavy</title>' + Array.from({ length: 60 }, (_, i) => `<img src="/img/${i}.svg" width=8 height=8>`).join('');
    if (/^\/img\/\d+\.svg$/.test(req.url ?? '')) {
      res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' });
      res.end('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>');
      return;
    }
    if (req.url === '/elsewhere')
      return void (res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }),
      res.end(`<title>Elsewhere</title><main><form method=post action="${third}/collect"><label>Note <input name=n></label><button>Submit order</button></form></main>`));
    const body = req.url === '/heavy'
      ? heavy
      : req.url === '/noise'
      ? noise
      : req.url === '/frame'
        ? frame
      : rows
      ? rowsPage(Number(rows[1]))
      : shop
        ? shopResults(shop[1]!)
        : req.url === '/texts'
          ? texts
          : req.url === '/noisy'
            ? noisy
            : (pages[req.url ?? '/'] ?? pages[(req.url ?? '/').split('?')[0]!]);
    // /lookout sends a Permissions-Policy that doesn't parse (the final pass of #112: an agent's tab replaces it).
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', ...(req.url === '/lookout' ? { 'permissions-policy': '@' } : {}), ...(req.url === '/frame-opaque' || req.url === '/xo-csp' ? { 'content-security-policy': 'sandbox allow-scripts' } : {}), ...(req.url === '/frame-dd' || req.url === '/frame-dd-inner' ? { 'origin-agent-cluster': '?0' } : {}) });
    res.end(body ?? 'not found');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

/** An agent's calls, each card it raises allowed as the user would, except the Send data card (left up). */
export async function allowing(app: ElectronApplication, mcp: ReturnType<typeof relay>) {
  const popover = await pageWhere(app, isPopover);
  return async (name: string, args: Record<string, unknown>) => {
    const calling = mcp.call(name, args);
    for (;;) {
      const card = popover.getByRole('alertdialog').first();
      const next = await Promise.race([calling.then(() => 'done' as const), card.waitFor({ state: 'visible', timeout: 30_000 }).then(() => 'card' as const)]);
      if (next === 'done') return calling;
      // Read at once, not waited for: the test may have closed the tab the moment the card was up, and the card with it.
      const says = await popover.getByRole('alertdialog').evaluateAll((all) => (all[0] ? (all[0].getAttribute('aria-label') ?? all[0].textContent ?? '') : null));
      if (says === null) continue;
      if (says.startsWith('Send data to ')) return calling;
      await popover.waitForTimeout(600);
      for (const label of ['Allow once', 'Allow for now', 'Allow']) {
        const button = card.getByRole('button', { name: label, exact: true });
        if (await button.count()) {
          await button.click();
          break;
        }
      }
      await card.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => undefined);
    }
  };
}
