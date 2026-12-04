/** A page closed from within each of its own events, as Safe Browsing's answer can (safe-browsing/guard.ts): a tab's view by `close()`, a popup's window by `destroy()`. 25 times each, in Chord's own build. */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { isShell, launch, pageWhere } from './a11y-kit';
import { failOnMainErrors } from './main-errors';

failOnMainErrors();

const WHEN = ['did-start-navigation', 'did-redirect-navigation', 'did-navigate', 'did-fail-provisional-load', 'frame start', 'frame redirect', 'then, of did-start-navigation', 'then, of did-navigate'] as const;

test('a page closed in its own event takes nothing with it', async () => {
  test.setTimeout(300_000);
  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0]!;
    if (path === '/redirect') return void res.writeHead(302, { location: '/page' }).end();
    if (path === '/cut') return void req.socket.destroy();
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(path === '/framed' ? '<iframe src="/redirect"></iframe><p>framed</p>' : '<p>page</p>');
  });
  await new Promise<void>((d) => server.listen(0, '127.0.0.1', d));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const app = await launch({ CHORD_HOME_URL: `${origin}/` });
  try {
    await pageWhere(app, isShell);
    for (const how of ['view', 'window'] as const)
      for (const when of WHEN) {
        const said = await app.evaluate(
          async ({ BrowserWindow, WebContentsView }, [o, way, at]) => {
            let hit = 0;
            let atOnce = 0;
            let gone = 0;
            for (let i = 0; i < 25; i++) {
              const host = new BrowserWindow({ show: false, width: 400, height: 300, webPreferences: { sandbox: true } });
              const view = way === 'view' ? new WebContentsView({ webPreferences: { sandbox: true } }) : null;
              if (view) {
                host.contentView.addChildView(view);
                view.setBounds({ x: 0, y: 0, width: 300, height: 200 });
              }
              const c = view ? view.webContents : host.webContents;
              const destroyed = new Promise<void>((done) => void c.once('destroyed', () => (gone++, done())));
              let done = false;
              const end = () => {
                if (done) return;
                done = true;
                hit++;
                if (view) c.close();
                else host.destroy();
                if (c.isDestroyed()) atOnce++;
                // As Chord does right after: its window is drawn without it.
                if (view && !host.isDestroyed()) host.contentView.removeChildView(view);
              };
              const frame = at.startsWith('frame');
              const event = at.replace('then, of ', '').replace('frame start', 'did-start-navigation').replace('frame redirect', 'did-redirect-navigation');
              c.on(event as never, (...args: unknown[]) => {
                const main = event.startsWith('did-fail') || event === 'did-navigate' || (args[0] as { isMainFrame: boolean }).isMainFrame;
                if (main === frame) return;
                if (at.startsWith('then')) void Promise.resolve().then(end);
                else end();
              });
              const path = event.startsWith('did-fail') ? '/cut' : frame ? '/framed' : event.startsWith('did-redirect') ? '/redirect' : '/page';
              void c.loadURL(o + path).catch(() => undefined);
              await Promise.race([destroyed, new Promise((r) => setTimeout(r, 4000))]);
              if (!host.isDestroyed()) host.destroy();
            }
            return { hit, atOnce, gone };
          },
          [origin, how, when] as const,
        );
        expect(said, `${how} in ${when}`).toMatchObject({ hit: 25, gone: 25 });
      }
  } finally {
    await app.close();
    server.closeAllConnections();
    server.close();
  }
});
