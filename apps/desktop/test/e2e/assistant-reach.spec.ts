/**
 * #607: the assistant never acts in a tab that can reach another window of a site it has, whose requests nothing would
 * hold; and while it acts, no window of the group joins, nor goes into the other's site. Three sites on one server
 * (shop.test, code.test and pay.test, each this machine by --host-resolver-rules), the assistant played by fake-claude.mjs.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { GONE, closeSettings, dispatch, isSettings, runAction, tabIdByTitle, where } from './a11y-kit';
import { failOnMainErrors, watchForMainErrors } from './main-errors';

failOnMainErrors();

const appDir = resolve(import.meta.dirname, '../..');
const fake = resolve(import.meta.dirname, 'fake-claude.mjs');

const reached: string[] = [];
let server: Server;
let A = '';
let B = '';
let C = '';
const button = (name: string, js: string) => `<button onclick="${js.replaceAll('"', '&quot;')}">${name}</button>`;
const post = (tag: string) => `fetch('/move?${tag}', { method: 'POST', body: 'x' })`;
// A window that does what it's told by postMessage: open a window, or go somewhere.
const OBEYS = `<script>addEventListener('message', (e) => { const [op, url] = String(e.data).split('|'); if (op === 'open') window.open(url); if (op === 'go') location = url; if (op === 'gosib') window.sib.location = url; if (op === 'kidopen') window.kid.postMessage('open|' + url, '*'); });</script>`;

test.beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.method === 'POST') {
      reached.push(`POST ${req.url}`);
      req.resume();
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('ok');
      return;
    }
    const url = new URL(req.url ?? '/', 'http://x');
    const n = url.searchParams.get('n') ?? '';
    if (url.pathname === '/r') {
      res.writeHead(302, { location: url.searchParams.get('to') ?? '/' });
      res.end();
      return;
    }
    const pages: Record<string, () => string> = {
      '/table': () => '<title>Table 7</title><h1>Hand 12</h1>',
      '/opener': () => `<title>Opener ${n}</title><p>opener</p>${url.searchParams.get('frame') ? `<iframe src="${url.searchParams.get('frame')}"></iframe>` : ''}${OBEYS}`,
      '/pop': () =>
        `<title>Pop ${n}</title>` +
        (url.searchParams.has('disown') ? '<script>window.kept = opener; opener = null;</script>' : '') +
        (url.searchParams.has('sib') ? '<script>window.sibh = opener.sib;</script>' : '') +
        button('Opener fetch', `opener.${post('openerfetch')}`) +
        button('Opener XHR', `const x = new opener.XMLHttpRequest(); x.open('POST', '/move?openerxhr'); x.send('x')`) +
        button('Opener beacon', `opener.navigator.sendBeacon('/move?openerbeacon', 'x')`) +
        button('Kept fetch', `window.kept.${post('kept')}`) +
        button('Frame fetch', `opener.frames[0].${post('framefetch')}`) +
        button('Sibling fetch', `window.sibh.${post('sibling')}`),
      '/mid': () => `<title>Mid ${n}</title><p>mid</p>`,
      '/leaf': () => `<title>Leaf ${n}</title><script>window.relh = opener && opener.opener;</script>` + button('Handle fetch', `window.relh.${post('handle')}`),
      '/frame': () => '<title>Frame</title><p>frame</p>',
      // A page of yours with a frame of another site whose button opens that site's window (a pay button and its popup).
      '/shop': () => `<title>Shop ${n}</title>${button('Own fetch', post('own'))}<iframe title="Pay" src="${C}/paybtn?n=${n}"></iframe>`,
      '/paybtn': () => `<title>Pay button</title>${button('Pay', `window.open('${C}/paypop?n=${n}')`)}`,
      '/paypop': () => `<title>Pay popup ${n}</title><p>pay</p>`,
      // Notes that opened a code host's tab (another site): the control, and the group's gates during the tail.
      '/notes': () =>
        `<title>Notes ${n}</title>` +
        button('Own fetch', post('notesown')) +
        button('Poke open', `window.kid.postMessage('open|${A}/x?n=${n}', '*')`) +
        button('Poke go', `window.kid.postMessage('go|${A}/x?n=${n}', '*')`) +
        button('Frame go', `document.querySelector('iframe').src = '${B}/x?frame=${n}'`) +
        button('Frame redirect', `document.querySelector('iframe').src = '/r?to=${encodeURIComponent(`${B}/x?redirected=${n}`)}'`) +
        button('Poke opener', `opener.postMessage('gosib|${A}/x?sib=${n}', '*')`) +
        button('Poke popup', `opener.postMessage('kidopen|${A}/x?pop=${n}', '*')`) +
        button('Poke secret', `window.kid.postMessage('open|${B}/x?secret=4242', '*')`) +
        button('Go redirect', `location = '/r?to=${encodeURIComponent(`${B}/x?mainredirect=${n}`)}'`) +
        button('Noop', '0') +
        `<iframe title="Inner" src="/frame"></iframe>`,
      '/code': () => `<title>Code ${n}</title><p>code</p><a id="toshop" href="${A}/x?you=${n}">To the shop</a> <a id="newtab" href="/x?yours=${n}" target="_blank">New tab</a>${OBEYS}`,
      '/idp': () => `<title>Sign in ${n}</title><p>idp</p>${OBEYS}`,
      // A link that opens a tab of its own site (target=_blank: noopener).
      '/links': () => `<title>Links ${n}</title><a id="same" href="/notes?n=${n}1" target="_blank">Same site</a> <a id="plain" href="/notes?n=${n}3">Plain</a>`,
      '/x': () => `<title>X</title><p>x</p>`,
    };
    const page = pages[url.pathname];
    res.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(page ? page() : 'not found');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as AddressInfo).port;
  A = `http://shop.test:${port}`;
  B = `http://code.test:${port}`;
  C = `http://pay.test:${port}`;
});
test.afterAll(() => server.close());

async function launch(profile: string, config: string): Promise<ElectronApplication> {
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    CHORD_USER_DATA: profile,
    CHORD_HOME_URL: `${A}/table`,
    CHORD_ASSISTANT_CLAUDE: fake,
    CHORD_ASSISTANT_CODEX: join(config, 'no-codex'),
    CLAUDE_CONFIG_DIR: config,
    CHORD_DOWNLOADS_DIR: join(profile, 'downloads'),
  };
  mkdirSync(join(profile, 'downloads'), { recursive: true });
  delete env['ELECTRON_RUN_AS_NODE'];
  return watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir, '--no-first-run', '--host-resolver-rules=MAP *.test 127.0.0.1'], env, cwd: appDir }));
}

const lastActing = (config: string): { tool: string; result: string }[] => JSON.parse(readFileSync(join(config, 'acting.jsonl'), 'utf8').trim().split('\n').at(-1)!) as { tool: string; result: string }[];
const actingTurns = (config: string): number => {
  try {
    return readFileSync(join(config, 'acting.jsonl'), 'utf8').trim().split('\n').length;
  } catch {
    return 0;
  }
};

test('a tab that can reach another window of a site it has: never acted in; while it acts, nothing joins or crosses (#607)', async () => {
  test.setTimeout(400_000);
  test.skip(!process.env['CI'] && !process.env['CHORD_E2E_DISPLAY'], 'Linux container or CI');
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const config = mkdtempSync(join(tmpdir(), 'chord-claude-'));
  const app = await launch(profile, config);
  try {
    const isShell = (p: Page) => p.url().startsWith('chord://shell') || p.url().includes('/shell/index.html');
    await expect.poll(() => app.windows().some(isShell), { timeout: 20_000 }).toBe(true);
    const shell = app.windows().find(isShell)!;
    // A site the user keeps private (pay.test), for the refusal that names nothing of it.
    await runAction(shell, 'app.settings');
    await expect.poll(() => app.windows().some((p) => isSettings(p.url()))).toBe(true);
    await app.windows().find((p) => isSettings(p.url()))!.evaluate((sites) => Promise.all(sites.map((site) => (window as unknown as { chord: { settings: { neverSite(site: string, on: boolean): Promise<void> } } }).chord.settings.neverSite(site, true))), ['pay.test']);
    await closeSettings(app);
    await shell.evaluate(() => (window as unknown as { chord: { action: { run(a: string): Promise<void> } } }).chord.action.run('assistant.toggle'));
    const panel: Locator = shell.getByRole('complementary', { name: 'Assistant' });
    await expect(panel).toBeVisible();
    await panel.getByRole('button', { name: 'Use this' }).first().click();
    await panel.getByRole('button', { name: 'Got it' }).click();
    const { windowId } = await where(shell);
    const urls = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().map((w) => w.getURL()));
    const open = async (url: string) => {
      await dispatch(shell, { t: 'tab.open', windowId, url });
      await expect.poll(urls).toContain(url);
    };
    /** Script in the page at `url` (its main frame, or its first frame), as a user's click would run it. */
    const js = (url: string, code: string, frame = false) =>
      app.evaluate(
        ({ webContents }, [u, c, f]) => {
          const w = webContents.getAllWebContents().find((x) => x.getURL() === u)!;
          return (f ? w.mainFrame.frames[0]! : w.mainFrame).executeJavaScript(c, true);
        },
        [url, code, frame] as const,
      );
    /** Your own click on the element `id` of the page at `url` (real input, never the assistant's), with modifier keys. */
    const yourClick = (url: string, id: string, modifiers: ('control' | 'meta')[] = []) =>
      app.evaluate(
        async ({ webContents }, [u, el, mods]) => {
          const page = webContents.getAllWebContents().find((w) => w.getURL() === u)!;
          page.focus();
          const [x, y] = (await page.executeJavaScriptInIsolatedWorld(996, [{ code: `(() => { const r = document.getElementById('${el}').getBoundingClientRect(); return [Math.round(r.x + 5), Math.round(r.y + 5)]; })()` }])) as [number, number];
          page.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1, modifiers: [...mods] });
          page.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1, modifiers: [...mods] });
        },
        [url, id, modifiers] as const,
      );
    const showTab = async (title: string) => {
      // The tab by its title, once its page has named itself (its address can come first: a tab Chord adopts from a
      // popup is named at its page's title, a moment after the commit the address poll sees).
      const titles = () =>
        shell.evaluate(async () => {
          const { state } = await (window as unknown as { chord: { state: { snapshot(): Promise<{ state: { nodes: Record<string, Record<string, { kind: string; title: string }>> } }> } } }).chord.state.snapshot();
          return Object.values(state.nodes).flatMap((b) => Object.values(b)).filter((n) => n.kind === 'tab').map((n) => n.title);
        });
      await expect.poll(titles, { timeout: 10_000, message: `a tab titled ${title}` }).toContain(title);
      await dispatch(shell, { t: 'tab.activate', windowId, nodeId: await tabIdByTitle(shell, title) });
      await shell.waitForTimeout(800);
    };
    let turns = actingTurns(config);
    /** The assistant clicks `name` in the tab on screen: what the click answered, and whether a Send data card came. */
    const click = async (name: string) => {
      const input = panel.getByRole('textbox', { name: 'Message' });
      // The snapshot asked for that name, so a long page's outline never hides it.
      await input.fill(`Act: ${JSON.stringify([{ tool: 'snapshot', args: { find: name } }, { tool: 'click', name }])}`);
      await input.press('Enter');
      let card = false;
      const until = Date.now() + 30_000;
      while (Date.now() < until && actingTurns(config) <= turns) {
        for (const [group, label] of [[/^Send data to /, /^Allow( once)?$/], [/^Let the assistant click and type on /, 'Allow for this chat']] as const) {
          const b = panel.getByRole('group', { name: group }).last().getByRole('button', { name: label }).last();
          if ((await b.isVisible().catch(() => false)) && (await b.getAttribute('aria-disabled', GONE).catch(() => 'true')) !== 'true') {
            if (group.source.startsWith('^Send')) card = true;
            await shell.waitForTimeout(700);
            await b.click(GONE).catch(() => undefined);
          }
        }
        await shell.waitForTimeout(250);
      }
      turns = actingTurns(config);
      // Past the lease's catch (AFTER_MS), so the next case starts clean.
      await shell.waitForTimeout(7000);
      const said = lastActing(config).find((s) => s.tool === 'click')?.result ?? '';
      // A click that found nothing proves nothing (a folded snapshot hid its button).
      expect(said, name).not.toContain('There’s no element');
      return { said, card };
    };
    const refused = async (title: string, names: string[], must: RegExp) => {
      await showTab(title);
      for (const name of names) {
        reached.length = 0;
        const { said } = await click(name);
        expect(said, `${title}: ${name}`).toMatch(must);
        expect(said, `${title}: ${name}`).not.toContain('Clicked');
        expect(reached, `${title}: ${name}`).toEqual([]);
      }
    };
    const REACH = /This tab can reach .*Ask the user to do this step, or to close that window and ask again/;

    // R1: a popup tab whose opener is the same site: fetch, XHR and sendBeacon through it.
    await open(`${A}/opener?n=1`);
    await js(`${A}/opener?n=1`, `void window.open('/pop?n=1')`);
    await expect.poll(urls).toContain(`${A}/pop?n=1`);
    await refused('Pop 1', ['Opener fetch', 'Opener XHR', 'Opener beacon'], /This tab can reach “Opener 1” \(shop\.test\)/);

    // A disowned opener (opener = null, a handle kept): still the group's.
    await open(`${A}/opener?n=2`);
    await js(`${A}/opener?n=2`, `void window.open('/pop?n=2&disown')`);
    await expect.poll(urls).toContain(`${A}/pop?n=2&disown`);
    await refused('Pop 2', ['Kept fetch'], REACH);

    // A closed window between them: the leaf reaches the first by its name, and by a handle handed over before.
    await open(`${A}/opener?n=3`);
    await js(`${A}/opener?n=3`, `window.name = 'rel3'; void window.open('/mid?n=3')`);
    await expect.poll(urls).toContain(`${A}/mid?n=3`);
    await js(`${A}/mid?n=3`, `const leaf = window.open('/leaf?n=3'); leaf.relh = window.opener; 1`);
    await expect.poll(urls).toContain(`${A}/leaf?n=3`);
    await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((x) => x.getURL() === u)!.close(), `${A}/mid?n=3`);
    await expect.poll(urls).not.toContain(`${A}/mid?n=3`);
    // The route works, run as you would (Fable's nit on #610): only then is its refusal worth asserting. (A name,
    // open('', 'rel3'), never finds the adopted tab from here in Chromium, so it's no route: Fable's run.)
    reached.length = 0;
    await js(`${A}/leaf?n=3`, `window.relh.${post('reach3')}; 1`);
    await expect.poll(() => reached).toContain('POST /move?reach3');
    await refused('Leaf 3', ['Handle fetch'], REACH);

    // Two siblings whose opener closed (Opus's B1 on #610): one reaches the other by its name all the same.
    await open(`${A}/opener?n=9`);
    await js(`${A}/opener?n=9`, `window.sib = window.open('/mid?n=9'); void window.open('/pop?n=9&sib'); 1`);
    await expect.poll(urls).toContain(`${A}/pop?n=9&sib`);
    await expect.poll(urls).toContain(`${A}/mid?n=9`);
    await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((x) => x.getURL() === u)!.close(), `${A}/opener?n=9`);
    await expect.poll(urls).not.toContain(`${A}/opener?n=9`);
    reached.length = 0;
    await js(`${A}/pop?n=9&sib`, `window.sibh.${post('reach9')}; 1`);
    await expect.poll(() => reached).toContain('POST /move?reach9');
    await refused('Pop 9', ['Sibling fetch'], /This tab can reach “Mid 9” \(shop\.test\)/);

    // opener.frames[0]: an opener of another site with a frame of the popup's.
    await open(`${B}/opener?n=4&frame=${encodeURIComponent(`${A}/frame`)}`);
    await js(`${B}/opener?n=4&frame=${encodeURIComponent(`${A}/frame`)}`, `void window.open('${A}/pop?n=4')`);
    await expect.poll(urls).toContain(`${A}/pop?n=4`);
    await refused('Pop 4', ['Frame fetch'], /This tab can reach a part of “Opener 4” from shop\.test/);

    // The acted tab's own frame (a pay button, another site) opened that site's window; that site is one the user keeps
    // private, so nothing of it is named.
    await open(`${A}/shop?n=5`);
    // Its frame's button there first (the frame loads after the page).
    await expect.poll(() => js(`${A}/shop?n=5`, `Boolean(document.querySelector('button'))`, true).catch(() => false)).toBe(true);
    await js(`${A}/shop?n=5`, `document.querySelector('button').click(); 1`, true);
    await expect.poll(urls).toContain(`${C}/paypop?n=5`);
    await showTab('Shop 5');
    reached.length = 0;
    const five = await click('Own fetch');
    expect(five.said).toMatch(/This tab can reach another window of the same site/);
    expect(five.said).not.toContain('pay.test');
    expect(five.said).not.toContain('Pay popup');
    expect(reached).toEqual([]);

    // The controls: another site's tab it opened (notes → a code host); acted in, its own send asks as ever.
    await open(`${A}/notes?n=6`);
    await js(`${A}/notes?n=6`, `window.kid = window.open('${B}/code?n=6'); 1`);
    await expect.poll(urls).toContain(`${B}/code?n=6`);
    await showTab('Notes 6');
    reached.length = 0;
    const own = await click('Own fetch');
    expect(own.said).toContain('Clicked');
    expect(own.card).toBe(true);
    // While it acts, a member opens a window of the acted site (B3), or goes there (B4): neither happens.
    await click('Poke open');
    await click('Poke go');
    expect(await urls()).not.toContain(`${A}/x?n=6`);
    expect(await urls()).toContain(`${B}/code?n=6`);
    // The acted tab's own frame sent to the member's site (B4): stopped.
    const frameGo = await click('Frame go');
    const frameUrl = await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((x) => x.getURL() === u)!.mainFrame.frames[0]!.url, `${A}/notes?n=6`);
    expect(frameUrl).toBe(`${A}/frame`);
    // Said as this tab's own move (Fable's S1 on #610).
    expect(frameGo.said).toMatch(/This tab tried to go to .*code\.test.*Ask the user to do this step/);
    // … and sent to its own site, redirected into the member's (Opus's B3 on #610): stopped at the redirect.
    reached.length = 0;
    await click('Frame redirect');
    const redirected = await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((x) => x.getURL() === u)!.mainFrame.frames[0]!.url, `${A}/notes?n=6`);
    expect(redirected).toBe(`${A}/frame`);
    expect(await urls()).not.toContain(`${B}/x?redirected=6`);
    // The tab itself sent to its own site, redirected into the member's (Fable's B1 on #610: a sign-in's callback).
    expect((await click('Go redirect')).said).toContain('Clicked');
    expect(await urls()).toContain(`${A}/notes?n=6`);
    expect(await urls()).not.toContain(`${B}/x?mainredirect=6`);
    // Your own click in the member, to the acted site, while the assistant's click catches (Opus's S2 on #610): #605's
    // "yours" is for the member's own moves, not into the acted tab's site.
    await showTab('Notes 6');
    const before = actingTurns(config);
    const input = panel.getByRole('textbox', { name: 'Message' });
    await input.fill(`Act: ${JSON.stringify([{ tool: 'snapshot', args: { find: 'Noop' } }, { tool: 'click', name: 'Noop' }])}`);
    await input.press('Enter');
    await expect.poll(() => actingTurns(config), { timeout: 30_000 }).toBeGreaterThan(before);
    turns = actingTurns(config);
    expect(lastActing(config).find((s) => s.tool === 'click')?.result).toContain('Clicked');
    await showTab('Code 6');
    // Your click to the acted tab's site: not.
    await yourClick(`${B}/code?n=6`, 'toshop');
    await shell.waitForTimeout(1000);
    expect(await urls()).not.toContain(`${A}/x?you=6`);
    expect(await urls()).toContain(`${B}/code?n=6`);
    // Your own new-tab click there, to its own site, still in the lease (Fable's B6 on #610): yours, it opens.
    await yourClick(`${B}/code?n=6`, 'newtab');
    await expect.poll(urls, { timeout: 3000 }).toContain(`${B}/x?yours=6`);
    await shell.waitForTimeout(7000);

    // Two hops: a page of another site opened the acted tab and a sibling (a third site); the acted tab gets their opener
    // to move the sibling. Not the acted tab's own move, nor a page it came from or opened: its group's, all the same.
    await open(`${B}/opener?n=8`);
    await js(`${B}/opener?n=8`, `window.open('${A}/notes?n=8'); window.sib = window.open('${C}/code?n=8'); 1`);
    await expect.poll(urls).toContain(`${A}/notes?n=8`);
    await expect.poll(urls).toContain(`${C}/code?n=8`);
    await showTab('Notes 8');
    await click('Poke opener');
    expect(await urls()).toContain(`${C}/code?n=8`);
    expect(await urls()).not.toContain(`${A}/x?sib=8`);

    // A sign-in popup of another site, its opener with no frame of that site: acted in.
    await open(`${A}/notes?n=7`);
    await js(`${A}/notes?n=7`, `window.kid = window.open('${B}/idp?n=7', 'signin', 'width=400,height=400'); 1`);
    await expect.poll(urls).toContain(`${B}/idp?n=7`);
    await showTab('Notes 7');
    reached.length = 0;
    const seven = await click('Own fetch');
    expect(seven.said).toContain('Clicked');
    expect(reached).toEqual(['POST /move?notesown']);

    // A popup window (wirePopup's handler) of a group being acted in opens a window (Opus's S4 on #610): a page of
    // another site opened the acted tab and a sign-in popup; the acted tab gets their opener to have the popup open one.
    await open(`${C}/opener?n=12`);
    await js(`${C}/opener?n=12`, `window.open('${A}/notes?n=12'); window.kid = window.open('${B}/idp?n=12', 'signin12', 'width=400,height=400'); 1`);
    await expect.poll(urls).toContain(`${A}/notes?n=12`);
    await expect.poll(urls).toContain(`${B}/idp?n=12`);
    await showTab('Notes 12');
    await click('Poke popup');
    expect(await urls()).not.toContain(`${A}/x?pop=12`);

    // The control (Opus's S1 on #610): a link with target=_blank opens a tab of the same site with no opener, which no
    // page of its opener's can reach: acted in.
    await open(`${A}/links?n=10`);
    await js(`${A}/links?n=10`, `document.getElementById('same').click(); 1`);
    await expect.poll(urls).toContain(`${A}/notes?n=101`);
    await showTab('Notes 101');
    reached.length = 0;
    const ten = await click('Own fetch');
    expect(ten.said).toContain('Clicked');
    expect(reached).toEqual(['POST /move?notesown']);
    // So is one opened with 'noopener', and one by your Ctrl-click (Cmd on macOS: Fable's B5 on #610; its nit, r2).
    await js(`${A}/links?n=10`, `void window.open('/notes?n=102', '_blank', 'noopener'); 1`);
    await expect.poll(urls).toContain(`${A}/notes?n=102`);
    await showTab('Links 10');
    await yourClick(`${A}/links?n=10`, 'plain', [process.platform === 'darwin' ? 'meta' : 'control']);
    await expect.poll(urls).toContain(`${A}/notes?n=103`);
    for (const title of ['Notes 102', 'Notes 103']) {
      await showTab(title);
      reached.length = 0;
      const said = await click('Own fetch');
      expect(said.said, title).toContain('Clicked');
      expect(reached, title).toEqual(['POST /move?notesown']);
    }

    // A window of a site the user keeps private, in the group, opens one with a secret in its address (Fable's S2 on
    // #610): refused, and said naming nothing of it.
    await open(`${A}/notes?n=14`);
    await js(`${A}/notes?n=14`, `window.kid = window.open('${C}/code?n=14'); 1`);
    await expect.poll(urls).toContain(`${C}/code?n=14`);
    await showTab('Notes 14');
    const secret = await click('Poke secret');
    expect(secret.said).toContain('A window this tab can reach tried to open a page Chord doesn’t name');
    expect(await urls()).not.toContain(`${B}/x?secret=4242`);
    expect(JSON.stringify(lastActing(config))).not.toContain('4242');
    expect(await panel.innerText()).not.toContain('4242');

    // The assistant's own back, or navigate, into a site of a window the tab can reach (Fable's B2 on #610): a sign-in tab
    // of another site, whose back entry is on its opener's site. Refused before it goes, nothing loaded.
    await open(`${A}/notes?n=13`);
    await js(`${A}/notes?n=13`, `void window.open('/x?n=13a'); 1`);
    await expect.poll(urls).toContain(`${A}/x?n=13a`);
    await js(`${A}/x?n=13a`, `location = '${B}/idp?n=13b'; 1`);
    await expect.poll(urls).toContain(`${B}/idp?n=13b`);
    await showTab('Sign in 13b');
    for (const step of [{ tool: 'back' }, { tool: 'navigate', args: { url: `${A}/x?n=13c` } }]) {
      const input = panel.getByRole('textbox', { name: 'Message' });
      await input.fill(`Act: ${JSON.stringify([{ tool: 'snapshot' }, step])}`);
      await input.press('Enter');
      const until = Date.now() + 30_000;
      while (Date.now() < until && actingTurns(config) <= turns) {
        const allow = panel.getByRole('button', { name: /^Allow( once| for this chat)?$/ }).last();
        if ((await allow.isVisible().catch(() => false)) && (await allow.getAttribute('aria-disabled', GONE).catch(() => 'true')) !== 'true') {
          await shell.waitForTimeout(700);
          await allow.click(GONE).catch(() => undefined);
        }
        await shell.waitForTimeout(250);
      }
      turns = actingTurns(config);
      const said = lastActing(config).find((s) => s.tool === step.tool)?.result ?? '';
      expect(said, step.tool).toMatch(REACH);
      expect(await urls(), step.tool).toContain(`${B}/idp?n=13b`);
      expect(await urls(), step.tool).not.toContain(`${A}/x?n=13a`);
      expect(await urls(), step.tool).not.toContain(`${A}/x?n=13c`);
      await shell.waitForTimeout(7000);
    }
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});
