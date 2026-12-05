/**
 * Passwords in a same-origin frame (S17 phase 3C), end to end with the real sentinel, agent and main: the tab's page
 * holds only a frame of its own origin, and test/fixtures/passwords/frame-sign-in.html, in that frame, is the sign-in.
 *
 * 1. **The sentinel wakes on the frame's password field** (the preload runs in the top frame only, and looks into the
 *    frames it may use at load). The first sign-in, typed in the frame, posted by the frame's script, which sends the
 *    tab on, is saved from the card, which offers the email.
 * 2. **The menu under the frame's field** offers the account; Enter fills both fields in the frame, the frame's own
 *    script reads them, and the server gets them.
 * 3. **The sentinel's frame cap counts usable frames only** (review round 2 of #67): 25 other sites' frames ahead of the
 *    login frame, and it still wakes on the login frame's field.
 * 4. **A frame loaded sandboxed, its attribute removed at its load** (P3a, the real sentinel's record): the agent is
 *    awake on the page's own field, and the frame's sign-in gets no menu and sends nothing.
 * 5. **A frame sign-in's own answer** (#68): a form in the frame posts within the frame. A 401, or a 200 with the form
 *    drawn again (also once its page's load is held by a slow image), takes the sign-in back (no save card left); the
 *    probe's clean message, read in the agent's world, is Chromium's exact string; a frame sandboxed by a CSP header (allow-same-origin)
 *    sends nothing; a 302 then a 200 is signed in; a 200 to another page is saved as before.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { isPopover, isShell, launch, pageWhere, pressReal } from './a11y-kit';
import { failOnMainErrors } from './main-errors';

failOnMainErrors();

const USER = 'ada@acme-e2e.dev';
const PASSWORD = 'Zq9-frame-Sekrit';
const PASSPHRASE = 'correct horse battery staple';
const FRAME = readFileSync(resolve(import.meta.dirname, '../fixtures/passwords/frame-sign-in.html'), 'utf8');
const LOGIN = '<!doctype html><title>Sign in</title><h1>Sign in</h1><iframe id="fr" src="/frame" style="width:420px;height:260px;border:0"></iframe>';
const HOME = '<title>Home</title><p>Signed in.</p>';

const isMenu = (url: string) => isPopover(url) && url.endsWith('#menu');
/** Runs `code` in the page's world 4440 (the agent's), from main. */
const inAgentWorld = (app: ElectronApplication, url: string, code: string) =>
  app.evaluate(({ webContents }, [u, c]) => webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL().startsWith(u))!.executeJavaScriptInIsolatedWorld(4440, [{ code: c }]), [url, code] as const);
interface Hooks {
  passwordEvents(): Record<string, unknown>[];
  clearPasswordEvents(): void;
}
const types = async (app: ElectronApplication) => (await app.evaluate(() => (globalThis as unknown as { chordTestHooks: Hooks }).chordTestHooks.passwordEvents())).map((e) => e['type']);
const isCards = (url: string) => isPopover(url) && !url.includes('#');

interface Site {
  server: Server;
  origin: string;
  host: string;
  posts: Record<string, string>[];
}

/** GET /login holds the frame, GET /frame is the fixture, POST /session records what was posted, GET /home is after. */
function startSite(): Promise<Site> {
  const posts: Record<string, string>[] = [];
  const server = createServer((req, res) => {
    // #68: the frame's own post, answered by `mode`.
    if (req.method === 'POST' && req.url?.startsWith('/frame-session')) {
      const mode = new URL(req.url, 'http://x').searchParams.get('mode');
      req.resume();
      req.on('end', () => {
        if (mode === '401') res.writeHead(401, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><p>Wrong password.</p>');
        else if (mode === 'redirect') res.writeHead(302, { location: '/frame-done' }).end();
        else if (mode === 'slow') res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`${FRAME_FORM('slow')}<img src="/slow.png" alt="">`);
        else if (mode === 'again') res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(FRAME_FORM('again'));
        else res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><p>Signed in.</p>');
      });
      return;
    }
    // An image that holds the answer page's load (#521 r1: its load not heard when the old window goes).
    if (req.url === '/slow.png') {
      setTimeout(() => res.writeHead(404).end(), 2_500);
      return;
    }
    if (req.url === '/frame-done') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><p>Signed in.</p>');
      return;
    }
    const framed = req.url?.match(/^\/frame-form\/(401|again|ok|csp|redirect|slow)$/);
    if (framed) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...(framed[1] === 'csp' ? { 'content-security-policy': 'sandbox allow-same-origin allow-scripts allow-forms' } : {}) });
      res.end(FRAME_FORM(framed[1]!));
      return;
    }
    const outer = req.url?.match(/^\/frame-login\/(401|again|ok|csp|redirect|slow)$/);
    if (outer) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><title>Sign in</title><h1>Sign in</h1><iframe id="fr" src="/frame-form/${outer[1]}" style="width:420px;height:260px;border:0"></iframe>`);
      return;
    }
    if (req.method === 'POST' && req.url === '/session') {
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
      req.on('end', () => {
        posts.push(Object.fromEntries(new URLSearchParams(body)));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      });
      return;
    }
    // #922: your own sign-in, and another site's in a frame (localhost: another site than 127.0.0.1).
    if (req.url === '/cross-site-login') {
      const port = (ads.address() as AddressInfo).port;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><title>Sign in</title><form><input id="own" type="password" aria-label="Password"></form><iframe id="fr" src="http://localhost:${port}/login" style="width:420px;height:260px;border:0"></iframe>`);
      return;
    }
    const page = req.url === '/login' ? LOGIN : req.url === '/frame' ? FRAME : req.url === '/home' ? HOME : req.url === '/ads-login' ? ADS_LOGIN() : req.url === '/sandboxed-login' ? SANDBOXED_LOGIN : null;
    res.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(page ?? 'not found');
  });
  return new Promise((done) =>
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      done({ server, origin: `http://127.0.0.1:${port}`, host: `127.0.0.1:${port}`, posts });
    }),
  );
}

let site: Site;
/** Another site (another port, so another origin): its ad frames. */
let ads: Server;
let adsOrigin = '';
test.beforeAll(async () => {
  site = await startSite();
  ads = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    // #922: a sign-in in another site's frame.
    res.end(req.url === '/login' ? FRAME_FORM('ok') : '<!doctype html><p>Ad</p>');
  });
  await new Promise<void>((done) => ads.listen(0, '127.0.0.1', () => done()));
  adsOrigin = `http://127.0.0.1:${(ads.address() as AddressInfo).port}`;
});
test.afterAll(() => {
  site.server.close();
  ads.close();
});
/** #68: a sign-in form that posts within its frame, answered by `mode`. */
const FRAME_FORM = (mode: string) =>
  `<!doctype html><title>Frame</title><form method="post" action="/frame-session?mode=${mode}"><input id="email" name="email" type="email" autocomplete="username" aria-label="Email"><input id="password" name="password" type="password" autocomplete="current-password" aria-label="Password"><button id="go">Sign in</button></form>`;

/** 25 other sites' frames, then the login frame. */
const ADS_LOGIN = () =>
  `<!doctype html><title>Sign in</title><h1>Sign in</h1>${`<iframe src="${adsOrigin}/ad" style="width:60px;height:30px"></iframe>`.repeat(25)}<iframe id="fr" src="/frame" style="width:420px;height:260px;border:0"></iframe>`;
/** The page's own sign-in, and a frame loaded sandboxed whose attribute goes at its load. */
const SANDBOXED_LOGIN =
  '<!doctype html><title>Sign in</title><form><input id="own" type="password" aria-label="Password"></form><iframe id="fr" src="/frame" sandbox="allow-same-origin allow-scripts allow-forms" onload="this.removeAttribute(\'sandbox\')" style="width:420px;height:260px;border:0"></iframe>';

test('passwords: a sign-in form in a same-origin frame is saved and filled', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-passwords-frames-'));
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/login`, CHORD_E2E_HOOKS: '1', CHORD_APPEARANCE: 'light', CHORD_E2E_NO_KEYRING: '1' }, { profile });
  try {
    const shell = await pageWhere(app, isShell);
    let page = await pageWhere(app, (u) => u.startsWith(`${site.origin}/login`));
    const popover = await pageWhere(app, isCards);
    const frame = page.frameLocator('#fr');

    // 1. Typed in the frame: the page's own tree has no field at all; the sentinel found the frame's at load.
    expect(await page.evaluate(() => document.querySelector('input'))).toBeNull();
    await frame.locator('#email').click();
    await page.waitForTimeout(300);
    await frame.locator('#email').fill(USER);
    await frame.locator('#password').fill(PASSWORD);
    await frame.locator('#go').click();
    await page.waitForURL(`${site.origin}/home`);
    expect(site.posts.at(-1)).toEqual({ email: USER, password: PASSWORD });
    const save = popover.getByRole('dialog', { name: `Save this password for ${site.host}?` });
    await expect(save).toBeVisible({ timeout: 15_000 });
    await expect(save.getByLabel('Username')).toHaveValue(USER);
    await save.getByLabel('Passphrase', { exact: true }).fill(PASSPHRASE);
    await save.getByLabel('Again').fill(PASSPHRASE);
    await save.getByRole('button', { name: 'Save' }).click();
    await expect(save).toHaveCount(0);
    await expect(shell.getByText('Saved. It’s in Settings → Passwords.')).toBeVisible();

    // 2. Back on the form: the menu under the frame's email offers the account; Enter fills both, in the frame.
    page = await pageWhere(app, (u) => u.startsWith(`${site.origin}/`));
    await page.goto(`${site.origin}/login`);
    await page.frameLocator('#fr').locator('#email').click();
    const menu = (await pageWhere(app, isMenu)).getByRole('listbox', { name: `Passwords for ${site.host}` });
    await expect(menu).toBeVisible({ timeout: 10_000 });
    await expect(menu.getByRole('option', { name: USER })).toHaveAttribute('aria-selected', 'true');
    await pressReal(app, `${site.origin}/login`, 'Enter');
    await expect(page.frameLocator('#fr').locator('#email')).toHaveValue(USER);
    await expect(page.frameLocator('#fr').locator('#password')).toHaveValue(PASSWORD);
    await expect(menu).toHaveCount(0);
    // The frame's own script reads them and posts them.
    await page.frameLocator('#fr').locator('#go').click();
    await page.waitForURL(`${site.origin}/home`);
    expect(site.posts.at(-1)).toEqual({ email: USER, password: PASSWORD });
  } finally {
    await app.close();
  }
});

test('passwords: 25 other sites’ frames ahead of a same-origin login frame, and one loaded sandboxed: the sentinel’s frame look', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-passwords-frames-look-'));
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/ads-login`, CHORD_E2E_HOOKS: '1', CHORD_APPEARANCE: 'light', CHORD_E2E_NO_KEYRING: '1' }, { profile });
  try {
    // 3. The page's own tree has no field; the login frame comes after 25 others: the sentinel still wakes the agent.
    await pageWhere(app, (u) => u.startsWith(`${site.origin}/ads-login`));
    await expect.poll(() => inAgentWorld(app, `${site.origin}/ads-login`, 'typeof chordPasswords'), { timeout: 10_000 }).toBe('object');

    // 4. A frame loaded sandboxed, its attribute removed at its load: still sandboxed, and never used.
    const page = await pageWhere(app, (u) => u.startsWith(`${site.origin}/`));
    await page.goto(`${site.origin}/sandboxed-login`);
    await expect.poll(() => inAgentWorld(app, `${site.origin}/sandboxed-login`, 'typeof chordPasswords'), { timeout: 10_000 }).toBe('object');
    expect(await page.evaluate(() => document.getElementById('fr')!.hasAttribute('sandbox'))).toBe(false);
    const frame = page.frameLocator('#fr');
    await frame.locator('#email').click();
    await frame.locator('#email').fill(USER);
    await frame.locator('#password').fill(PASSWORD);
    await frame.locator('#password').press('Enter');
    await page.waitForTimeout(2000);
    expect(await types(app)).not.toContain('submitted');
    expect(await app.evaluate(({ webContents }) => webContents.getAllWebContents().some((w) => w.getURL().endsWith('#menu') && w.isFocused()))).toBe(false);
  } finally {
    await app.close();
  }
});

test('passwords: a frame sign-in’s own answer: a 401 or its form again takes it back, a CSP-sandboxed frame sends nothing, a 200 is saved (#68)', async () => {
  test.setTimeout(150_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-passwords-frames-status-'));
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/frame-login/401`, CHORD_E2E_HOOKS: '1', CHORD_APPEARANCE: 'light', CHORD_E2E_NO_KEYRING: '1' }, { profile });
  try {
    let page = await pageWhere(app, (u) => u.startsWith(`${site.origin}/frame-login/401`));
    const popover = await pageWhere(app, isCards);
    const save = popover.getByRole('dialog', { name: `Save this password for ${site.host}?` });
    const signIn = async (mode: string) => {
      await app.evaluate(() => (globalThis as unknown as { chordTestHooks: Hooks }).chordTestHooks.clearPasswordEvents());
      if (!page.url().endsWith(`/frame-login/${mode}`)) await page.goto(`${site.origin}/frame-login/${mode}`);
      const frame = page.frameLocator('#fr');
      await frame.locator('#email').click();
      await page.waitForTimeout(300);
      await frame.locator('#email').fill(USER);
      await frame.locator('#password').fill(PASSWORD);
      await frame.locator('#go').click();
    };
    const sees = (type: string) => expect.poll(() => types(app), { timeout: 15_000 }).toContain(type);

    // A 401 in the frame: taken back (or never offered), no card left.
    await signIn('401');
    await sees('failed');
    expect(await types(app)).toContain('submitted');
    await expect(save).toHaveCount(0);

    // A 200 with the same form drawn again: taken back.
    page = await pageWhere(app, (u) => u.startsWith(`${site.origin}/`));
    await signIn('again');
    await sees('failed');
    await expect(save).toHaveCount(0);

    // The same, the answer page's load held 2.5 s by an image (#521 r1): its form is still read, and taken back.
    await signIn('slow');
    await sees('failed');
    await expect(save).toHaveCount(0);

    // The canary, in Electron (the agent's world): a clean frame's message is Chromium's exact full string (#521 r1).
    await page.goto(`${site.origin}/frame-login/ok`);
    await expect
      .poll(() =>
        inAgentWorld(
          app,
          `${site.origin}/frame-login/ok`,
          `(() => { const f = document.getElementById('fr'); try { Object.getOwnPropertyDescriptor(Document.prototype, 'domain').set.call(f.contentDocument, ''); return 'no throw'; } catch (e) { return String(e.message); } })()`,
        ),
      )
      .toBe("Failed to set the 'domain' property on 'Document': '' is an empty domain.");

    // A frame sandboxed by a CSP header, allow-same-origin: never used.
    await signIn('csp');
    // Nothing must come here: a fixed wait, then nothing.
    await page.waitForTimeout(3000);
    expect(await types(app)).not.toContain('submitted');

    // A 302, then a 200: signed in, nothing taken back.
    await signIn('redirect');
    await sees('signedIn');
    // Nothing taken back after it, either: once the frame's new page is in, its forms are checked `SETTLE_MS` (1.5 s,
    // passwords/saving.ts) after it stops loading, and a reappeared form would take it back; 3 s from there covers that
    // check with room (#521's nit: 2 s from the click, before the page was in).
    await expect(page.frameLocator('#fr').getByText('Signed in.')).toBeVisible();
    await page.waitForTimeout(3_000);
    expect(await types(app)).not.toContain('failed');

    // A 200 to another page: saved as before.
    await signIn('ok');
    await expect(save).toBeVisible({ timeout: 15_000 });
    await expect(save.getByLabel('Username')).toHaveValue(USER);
  } finally {
    await app.close();
  }
});

test('passwords: a top-level sign-in page served with a CSP sandbox header gets no save card; the same page without it does (#512)', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-passwords-top-sandbox-'));
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/frame-form/csp`, CHORD_E2E_HOOKS: '1', CHORD_APPEARANCE: 'light', CHORD_E2E_NO_KEYRING: '1' }, { profile });
  try {
    const page = await pageWhere(app, (u) => u.startsWith(`${site.origin}/frame-form/csp`));
    const popover = await pageWhere(app, isCards);
    const save = popover.getByRole('dialog', { name: `Save this password for ${site.host}?` });
    const signIn = async () => {
      await app.evaluate(() => (globalThis as unknown as { chordTestHooks: Hooks }).chordTestHooks.clearPasswordEvents());
      await page.locator('#email').click();
      await page.waitForTimeout(300);
      await page.locator('#email').fill(USER);
      await page.locator('#password').fill(PASSWORD);
      await page.locator('#go').click();
    };
    // Sandboxed by its header (allow-same-origin): no agent, so nothing is reported, and no card. A fixed wait, then nothing.
    await signIn();
    await page.waitForTimeout(3_000);
    expect(await types(app)).toEqual([]);
    await expect(save).toHaveCount(0);
    // The canary: the same page without the header is offered for saving.
    await page.goto(`${site.origin}/frame-form/ok`);
    await expect.poll(() => inAgentWorld(app, `${site.origin}/frame-form/ok`, 'typeof chordPasswords'), { timeout: 10_000 }).toBe('object');
    await signIn();
    await expect(save).toBeVisible({ timeout: 15_000 });
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('passwords: with the sentinel on, a sign-in in another site’s frame: Chord does nothing there, and hears nothing from it (#922)', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-passwords-frames-cross-'));
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/cross-site-login`, CHORD_E2E_HOOKS: '1', CHORD_APPEARANCE: 'light', CHORD_E2E_NO_KEYRING: '1' }, { profile });
  try {
    await app.evaluate(() => (globalThis as unknown as { chordTestHooks: { passwordsEnabled(on: boolean): void } }).chordTestHooks.passwordsEnabled(true));
    // Everything a frame below the top sends main.
    await app.evaluate(({ webContents }) => {
      const heard: string[] = [];
      (globalThis as unknown as { framesHeard: string[] }).framesHeard = heard;
      for (const c of webContents.getAllWebContents())
        c.on('ipc-message', (event, channel) => {
          if (event.senderFrame?.parent) heard.push(`${channel} ${event.senderFrame.url}`);
        });
    });
    const page = await pageWhere(app, (u) => u.startsWith(`${site.origin}/`));
    // Loaded again with the sentinel on: it takes effect from a load.
    await page.goto(`${site.origin}/cross-site-login`);
    await expect.poll(() => inAgentWorld(app, `${site.origin}/cross-site-login`, 'typeof chordPasswords'), { timeout: 10_000 }).toBe('object');
    const frame = page.frameLocator('#fr');
    await expect(frame.locator('#email')).toBeVisible();
    // Your own field: the sentinel is on here, and says so.
    await app.evaluate(() => (globalThis as unknown as { chordTestHooks: Hooks }).chordTestHooks.clearPasswordEvents());
    await page.locator('#own').click();
    await expect.poll(() => types(app)).toContain('focus');
    // The frame's: nothing.
    await app.evaluate(() => (globalThis as unknown as { chordTestHooks: Hooks }).chordTestHooks.clearPasswordEvents());
    await frame.locator('#email').click();
    await frame.locator('#email').fill(USER);
    await frame.locator('#password').click();
    await frame.locator('#password').fill(PASSWORD);
    await frame.locator('#password').press('Enter');
    await page.waitForTimeout(2000);
    // Only your own field's blur, as the frame took the focus.
    expect(await types(app)).toEqual(['blur']);
    expect(await app.evaluate(() => (globalThis as unknown as { framesHeard: string[] }).framesHeard)).toEqual([]);
    // And the frame's page has nothing of Chord's in its own world.
    const world = await app.evaluate(({ webContents }, from) => {
      const c = webContents.getAllWebContents().find((w) => w.getURL().startsWith(from))!;
      return c.mainFrame.frames[0]!.executeJavaScript('({ chromeApp: typeof window.chrome?.app, require: typeof require, process: typeof process })');
    }, `${site.origin}/cross-site-login`);
    expect(world).toEqual({ chromeApp: 'undefined', require: 'undefined', process: 'undefined' });
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
