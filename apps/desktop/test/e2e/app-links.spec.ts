/**
 * Links that open another program (#712, docs/decisions/S22-app-links). Chord hands none over yet. What's here so far: an
 * address like that is never loaded in a page by Chord itself, which Electron would ask about in the name of the page
 * that's there (main/load-gate.ts).
 */
import { mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { failOnMainErrors, watchForMainErrors } from './main-errors';

const appDir = resolve(import.meta.dirname, '../..');
/** A kind no program has: were one asked for after all, nothing could open. */
const KIND = 'chorde2e-nothing';

failOnMainErrors();

let server: Server;
let origin: string;
test.beforeAll(async () => {
  server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<title>Page</title><a id="own" href="${KIND}:own">open</a>`);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.afterAll(() => server.close());

async function launch(profile: string): Promise<ElectronApplication> {
  const env: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: profile, CHORD_E2E_HOOKS: '1', CHORD_HOME_URL: `${origin}/` };
  delete env['ELECTRON_RUN_AS_NODE'];
  return watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir], env, cwd: appDir }));
}

async function pageWhere(app: ElectronApplication, match: (url: string) => boolean): Promise<Page> {
  await expect.poll(() => app.windows().some((p) => match(p.url())), { timeout: 30_000 }).toBe(true);
  return app.windows().find((p) => match(p.url()))!;
}
const isShell = (url: string) => url.startsWith('chord://shell') || url.includes('/shell/index.html');

type Tab = { id: string; kind: string; url: string };
type State = { nodes: Record<string, Record<string, Tab>> | Record<string, Tab>; live: Record<string, { loading: boolean }> };
type Chord = { chord: { state: { snapshot(): Promise<{ state: State; windowId: string }>; dispatch(command: unknown): Promise<void> } } };
const dispatch = (shell: Page, command: object) => shell.evaluate(async (c) => {
  const { state } = (window as unknown as Chord).chord;
  const { windowId } = await state.snapshot();
  await state.dispatch({ ...c, windowId });
}, command);

test('an address for another program is never loaded by Chord itself: the page there is never said to have asked', async () => {
  const app = await launch(mkdtempSync(join(tmpdir(), 'chord-e2e-')));
  try {
    const shell = await pageWhere(app, isShell);
    const tab = await pageWhere(app, (url) => url === `${origin}/`);
    await tab.waitForLoadState('load');
    // What Electron asks, in the tabs' session, in place of Chord's own answer (no, always).
    await app.evaluate(({ webContents }, at) => {
      const asked: string[] = ((globalThis as unknown as { asked712: string[] }).asked712 = []);
      webContents.getAllWebContents().find((c) => c.getURL() === at)!.session.setPermissionRequestHandler((_contents, permission, answer, details) => {
        asked.push(`${permission} ${(details as { externalURL?: string }).externalURL ?? ''}`);
        answer(false);
      });
    }, `${origin}/`);
    const asked = () => app.evaluate(() => (globalThis as unknown as { asked712: string[] }).asked712);

    // A new tab, this tab sent there, and a load from anywhere in main, with Chord's own kind too (it isn't one in a page's session).
    await dispatch(shell, { t: 'tab.open', url: `${KIND}:new`, background: true });
    const nodeId = await shell.evaluate(async () => {
      const { state, windowId } = (await (window as unknown as Chord).chord.state.snapshot()) as unknown as { state: { windows: Record<string, { activeChordId: string; activeTab: Record<string, string> }> }; windowId: string };
      const w = state.windows[windowId]!;
      return w.activeTab[w.activeChordId]!;
    });
    await dispatch(shell, { t: 'tab.navigate', nodeId, url: `${KIND}:sent` });
    const refused = await app.evaluate(
      async ({ webContents }, { at, kind }) => {
        const page = webContents.getAllWebContents().find((c) => c.getURL() === at)!;
        return await Promise.all([`${kind}:main`, 'chord://shell/index.html', `view-source:${kind}:x`, 'steam://a<b'].map((url) => page.loadURL(url).then(() => 'loaded', (error: Error) => error.message)));
      },
      { at: `${origin}/`, kind: KIND },
    );
    for (const message of refused) expect(message).toContain('Not loaded');

    // The page is still there, and its own link does ask: what's heard is heard.
    expect(tab.url()).toBe(`${origin}/`);
    await tab.locator('#own').click();
    await expect.poll(asked).toContain(`openExternal ${KIND}:own`);
    expect(await asked()).toEqual([`openExternal ${KIND}:own`]);
    // The new tab has nothing to show, and isn't loading for good.
    await expect
      .poll(async () => await shell.evaluate(async (url) => {
        const { state } = await (window as unknown as Chord).chord.state.snapshot();
        const tabs = Object.values(state.nodes).flatMap((n) => ('kind' in n ? [n as Tab] : Object.values(n as Record<string, Tab>)));
        const id = tabs.find((n) => n.url === url)?.id;
        return id ? state.live[id]?.loading : 'no tab';
      }, `${KIND}:new`))
      .toBe(false);
  } finally {
    await app.close();
  }
});
