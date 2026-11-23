/**
 * Local HTTPS fixture server for demo recordings.
 *
 * Serves synthetic RFC 2606 `.example` hosts over 127.0.0.1 with a throwaway
 * self-signed certificate so Chord displays clean domains (`shop.example`,
 * `forms.example`, `app.example`, `docs.example`, `notes.example`,
 * `guide.example`) with zero live sites, zero real accounts, and zero personal
 * data.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const HOSTS = [
  'forms.example',
  'shop.example',
  'app.example',
  'docs.example',
  'notes.example',
  'guide.example',
  'changelog.example',
  'login.example',
] as const;

export interface DemoSite {
  server: Server;
  port: number;
  hostArgs: string[];
  close(): Promise<void>;
}

const favicon = (bg: string, letter: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${bg}"/><text x="16" y="22" text-anchor="middle" font-family="system-ui,sans-serif" font-size="18" font-weight="700" fill="#fff">${letter}</text></svg>`;

const BASE_CSS = `
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font: 15px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif;
    color: #1c2430;
    background: #f6f8fb;
    min-height: 100vh;
  }
  header.nav {
    background: #ffffff;
    border-bottom: 1px solid #e3e8f0;
    padding: 14px 32px;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    font-weight: 700;
    font-size: 16px;
    color: #121821;
  }
  .brand-dot {
    width: 24px;
    height: 24px;
    border-radius: 7px;
    display: inline-grid;
    place-items: center;
    color: #fff;
    font-size: 13px;
    font-weight: 700;
  }
  .nav-links {
    display: flex;
    gap: 20px;
    font-size: 14px;
    color: #536073;
  }
  .nav-links a {
    color: inherit;
    text-decoration: none;
  }
  main {
    max-width: 720px;
    margin: 32px auto;
    padding: 0 24px 48px;
  }
  .card {
    background: #ffffff;
    border: 1px solid #e3e8f0;
    border-radius: 14px;
    padding: 28px 32px;
    box-shadow: 0 2px 10px rgba(15, 23, 42, 0.04);
  }
  h1 {
    margin: 0 0 6px;
    font-size: 23px;
    letter-spacing: -0.02em;
    color: #0f172a;
  }
  p.sub {
    margin: 0 0 22px;
    color: #5a6678;
    font-size: 14px;
  }
  .field {
    margin-bottom: 16px;
  }
  .row-2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 14px;
  }
  label {
    display: block;
    font-size: 13px;
    font-weight: 600;
    color: #334155;
    margin-bottom: 6px;
  }
  input[type="text"],
  input[type="email"],
  input[type="password"],
  input[type="search"],
  select,
  textarea {
    width: 100%;
    padding: 10px 12px;
    border: 1px solid #cbd5e1;
    border-radius: 8px;
    font: inherit;
    color: #0f172a;
    background: #fff;
  }
  input:focus, select:focus, textarea:focus {
    outline: 2px solid #3b82f6;
    outline-offset: -1px;
    border-color: transparent;
  }
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 10px 18px;
    border-radius: 8px;
    border: 1px solid #cbd5e1;
    background: #fff;
    color: #1e293b;
    font: inherit;
    font-weight: 600;
    font-size: 14px;
    text-decoration: none;
    cursor: pointer;
  }
  .btn-primary {
    background: #2563eb;
    border-color: #2563eb;
    color: #fff;
  }
  .btn-danger {
    background: #dc2626;
    border-color: #dc2626;
    color: #fff;
  }
  .actions {
    display: flex;
    gap: 10px;
    margin-top: 20px;
    align-items: center;
  }
  .status {
    margin-top: 14px;
    font-size: 13px;
    color: #2563eb;
    min-height: 20px;
  }
  .pill {
    display: inline-block;
    padding: 3px 10px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 600;
    background: #eff6ff;
    color: #1d4ed8;
  }
  .order-item {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 14px 16px;
    border: 1px solid #e2e8f0;
    border-radius: 10px;
    margin-top: 12px;
  }
  .muted { color: #64748b; font-size: 13px; }
  code {
    background: #f1f5f9;
    padding: 2px 6px;
    border-radius: 5px;
    font-size: 13px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    margin-top: 12px;
    font-size: 14px;
  }
  th, td {
    text-align: left;
    padding: 10px 12px;
    border-bottom: 1px solid #e2e8f0;
  }
  th { color: #475569; font-weight: 600; font-size: 13px; }
  .toggle-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 14px 0;
    border-bottom: 1px solid #eef2f6;
  }
  .toggle-row:last-of-type { border-bottom: 0; }
</style>
`;

const SUPPORT_FORM_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Return Request · Northwind</title>
  <link rel="icon" href="/favicon-forms.svg">
  ${BASE_CSS}
</head>
<body>
  <header class="nav">
    <div class="brand"><span class="brand-dot" style="background:#2563eb">N</span> Northwind Support</div>
    <nav class="nav-links"><a href="/support">Returns</a><a href="/support">Help Center</a></nav>
  </header>
  <main>
    <div class="card">
      <h1>Start a return request</h1>
      <p class="sub">Fill in your order details below. Nothing leaves this page until you send it.</p>
      <div class="row-2">
        <div class="field">
          <label for="name">Full name</label>
          <input id="name" type="text" placeholder="Jordan Taylor">
        </div>
        <div class="field">
          <label for="email">Email</label>
          <input id="email" type="email" spellcheck="false" placeholder="jordan@example.com">
        </div>
      </div>
      <div class="row-2">
        <div class="field">
          <label for="order">Order number</label>
          <input id="order" type="text" placeholder="ORD-4821">
        </div>
        <div class="field">
          <label for="reason">Reason</label>
          <select id="reason">
            <option>Wrong size</option>
            <option>Damaged in transit</option>
            <option>Changed my mind</option>
          </select>
        </div>
      </div>
      <div class="field">
        <label for="notes">Details</label>
        <textarea id="notes" rows="3" placeholder="Tell us what happened"></textarea>
      </div>
      <div class="actions">
        <button type="button" class="btn btn-primary" id="saveBtn">Save draft</button>
        <span class="muted" id="status">Draft not saved yet</span>
      </div>
    </div>
  </main>
  <script>
    document.getElementById('saveBtn').addEventListener('click', () => {
      document.getElementById('status').textContent = 'Saving draft…';
      fetch('/api/draft', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: document.getElementById('name').value,
          order: document.getElementById('order').value,
        }),
      })
        .then(() => { document.getElementById('status').textContent = 'Draft saved.'; })
        .catch(() => { document.getElementById('status').textContent = 'Draft not sent.'; });
    });
  </script>
</body>
</html>`;

const SHOP_ORDERS_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Orders · Cedar Goods</title>
  <link rel="icon" href="/favicon-shop.svg">
  ${BASE_CSS}
</head>
<body>
  <header class="nav">
    <div class="brand"><span class="brand-dot" style="background:#0f766e">C</span> Cedar Goods</div>
    <nav class="nav-links"><a href="/orders">Orders</a><a href="/checkout">Checkout</a></nav>
  </header>
  <main>
    <div class="card">
      <h1>Your orders</h1>
      <p class="sub">Search past orders or start a return within 30 days.</p>
      <form role="search" method="get" action="/orders/results" style="display:flex;gap:10px;margin-bottom:20px">
        <input aria-label="Search orders" name="q" type="search" placeholder="Search by item or order number">
        <button class="btn btn-primary">Search</button>
      </form>
      <div class="order-item">
        <div>
          <strong>Merino Wool Scarf · Slate</strong>
          <div class="muted">Order #4821 · Delivered Nov 18 · $48.20</div>
        </div>
        <span class="pill">Delivered</span>
      </div>
      <div class="order-item">
        <div>
          <strong>Canvas Desk Mat · Sand</strong>
          <div class="muted">Order #4790 · Delivered Nov 4 · $34.00</div>
        </div>
        <span class="pill">Delivered</span>
      </div>
    </div>
  </main>
</body>
</html>`;

const shopResultsPage = (q: string) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Results for ${q} · Cedar Goods</title>
  <link rel="icon" href="/favicon-shop.svg">
  ${BASE_CSS}
</head>
<body>
  <header class="nav">
    <div class="brand"><span class="brand-dot" style="background:#0f766e">C</span> Cedar Goods</div>
    <nav class="nav-links"><a href="/orders">Orders</a><a href="/checkout">Checkout</a></nav>
  </header>
  <main>
    <div class="card">
      <h1>Results for “${q}”</h1>
      <p class="sub">1 matching order found.</p>
      <div class="order-item">
        <div>
          <strong>Merino Wool Scarf · Slate</strong>
          <div class="muted">Order #4821 · Delivered Nov 18 · $48.20</div>
        </div>
        <button type="button" class="btn" onclick="document.getElementById('r').textContent='Return started for #4821.'">Start a return</button>
      </div>
      <p class="status" id="r"></p>
    </div>
  </main>
</body>
</html>`;

const SHOP_CHECKOUT_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Checkout · Cedar Goods</title>
  <link rel="icon" href="/favicon-shop.svg">
  ${BASE_CSS}
</head>
<body>
  <header class="nav">
    <div class="brand"><span class="brand-dot" style="background:#0f766e">C</span> Cedar Goods</div>
    <nav class="nav-links"><a href="/orders">Orders</a><a href="/checkout">Checkout</a></nav>
  </header>
  <main>
    <div class="card">
      <h1>Review and place your order</h1>
      <p class="sub">Merino Wool Scarf (1) · Subtotal $44.00 · Tax $4.20 · Total <strong>$48.20</strong></p>
      <form method="post" action="/order">
        <div class="row-2">
          <div class="field">
            <label for="ship">Shipping</label>
            <select id="ship" name="ship">
              <option>Standard (Free)</option>
              <option selected>Express (2-day)</option>
            </select>
          </div>
          <div class="field">
            <label for="note">Gift note</label>
            <input id="note" name="note" type="text" value="Happy birthday!">
          </div>
        </div>
        <div class="field">
          <label for="card">Card number</label>
          <input id="card" name="card" type="text" autocomplete="cc-number" placeholder="Entered by you only">
        </div>
        <div class="actions">
          <button type="submit" class="btn btn-primary">Place order · $48.20</button>
          <span class="muted">Chord asks before any payment step.</span>
        </div>
      </form>
    </div>
  </main>
</body>
</html>`;

const APP_WORKSPACE_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Workspace Preferences · Pulse</title>
  <link rel="icon" href="/favicon-app.svg">
  ${BASE_CSS}
</head>
<body>
  <header class="nav">
    <div class="brand"><span class="brand-dot" style="background:#7c3aed">P</span> Pulse Workspace</div>
    <nav class="nav-links"><a href="/workspace">Preferences</a><a href="/workspace">Activity</a></nav>
  </header>
  <main>
    <div class="card">
      <h1>Workspace preferences</h1>
      <p class="sub">Changes save back to <code>app.example</code> as you toggle them.</p>
      <div class="toggle-row">
        <div>
          <strong>Compact density</strong>
          <div class="muted">Show more rows per view across lists and tables.</div>
        </div>
        <label style="margin:0;display:flex;align-items:center;gap:8px;cursor:pointer">
          <input type="checkbox" id="compact"> Enable
        </label>
      </div>
      <div class="toggle-row">
        <div>
          <strong>Digest notifications</strong>
          <div class="muted">Bundle status updates into one summary per hour.</div>
        </div>
        <label style="margin:0;display:flex;align-items:center;gap:8px;cursor:pointer">
          <input type="checkbox" id="digest"> Enable
        </label>
      </div>
      <div class="actions">
        <button type="button" class="btn btn-primary" id="syncBtn">Sync now</button>
        <span class="muted" id="log">Waiting for changes…</span>
      </div>
    </div>
  </main>
  <script>
    const log = document.getElementById('log');
    const post = (path, label) => {
      log.textContent = 'Sending ' + label + '…';
      fetch(path, { method: 'POST', body: JSON.stringify({ label }) })
        .then(() => { log.textContent = label + ' saved.'; })
        .catch(() => { log.textContent = label + ' held.'; });
    };
    document.getElementById('compact').addEventListener('change', () => post('/api/prefs', 'Compact density'));
    document.getElementById('digest').addEventListener('change', () => post('/api/prefs', 'Digest notifications'));
    document.getElementById('syncBtn').addEventListener('click', () => post('/api/sync', 'Workspace sync'));
  </script>
</body>
</html>`;

const DOCS_HOME_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Chord Handbook</title>
  <link rel="icon" href="/favicon-docs.svg">
  ${BASE_CSS}
</head>
<body>
  <header class="nav">
    <div class="brand"><span class="brand-dot" style="background:#4f46e5">C</span> Chord Handbook</div>
    <nav class="nav-links"><a href="/">Overview</a><a href="https://notes.example/architecture">Architecture</a></nav>
  </header>
  <main>
    <div class="card">
      <span class="pill">Open Source · Preview</span>
      <h1 style="margin-top:12px">A calm, sidebar-first desktop browser</h1>
      <p class="sub">Tabs live in colorful chords. Pinned tabs stay anchored; links out open in Peek; related pages sit side by side in split view.</p>
      <p>Every platform — Windows, macOS, and Linux (X11 and Wayland) — is built and tested from the same monorepo with no account and no telemetry.</p>
      <div class="actions">
        <a id="peek-link" class="btn btn-primary" href="https://notes.example/architecture">Read Architecture Notes →</a>
      </div>
    </div>
  </main>
</body>
</html>`;

const NOTES_ARCH_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Process Architecture · Notes</title>
  <link rel="icon" href="/favicon-notes.svg">
  ${BASE_CSS}
</head>
<body>
  <header class="nav">
    <div class="brand"><span class="brand-dot" style="background:#0284c7">N</span> Architecture Notes</div>
    <nav class="nav-links"><a href="/architecture">Processes</a></nav>
  </header>
  <main>
    <div class="card">
      <span class="pill">Peek Preview</span>
      <h1 style="margin-top:12px">Process isolation &amp; view composition</h1>
      <p class="sub">Web content never receives Node or IPC access. Every IPC channel declares a schema and caller role in <code>packages/ipc</code>.</p>
      <table>
        <thead><tr><th>Layer</th><th>Responsibility</th></tr></thead>
        <tbody>
          <tr><td><strong>Main process</strong></td><td>Window layout, sessions, permissions, shortcut routing</td></tr>
          <tr><td><strong>SQLite worker</strong></td><td><code>node:sqlite</code> with FTS5 in a dedicated utility process</td></tr>
          <tr><td><strong>UI renderers</strong></td><td>Shell, command bar overlay, popover cards, Peek</td></tr>
        </tbody>
      </table>
    </div>
  </main>
</body>
</html>`;

const GUIDE_SHORTCUTS_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Keyboard Shortcuts · Guide</title>
  <link rel="icon" href="/favicon-guide.svg">
  ${BASE_CSS}
</head>
<body>
  <header class="nav">
    <div class="brand"><span class="brand-dot" style="background:#d97706">G</span> Quick Guide</div>
  </header>
  <main>
    <div class="card">
      <h1>Keyboard shortcuts</h1>
      <p class="sub">Everything in Chord works from the keyboard and the command bar.</p>
      <table>
        <thead><tr><th>Action</th><th>Shortcut</th></tr></thead>
        <tbody>
          <tr><td>Command bar / New tab</td><td><code>Ctrl+T</code> / <code>⌘T</code></td></tr>
          <tr><td>Toggle sidebar (minimal mode)</td><td><code>Ctrl+S</code> / <code>⌘S</code></td></tr>
          <tr><td>Switch chords</td><td><code>Ctrl+1–9</code> / <code>⌘1–9</code></td></tr>
          <tr><td>Stop all agents immediately</td><td><code>Ctrl+.</code> / <code>⌘.</code></td></tr>
          <tr><td>Toggle assistant panel</td><td><code>Ctrl+E</code> / <code>⌘E</code></td></tr>
        </tbody>
      </table>
    </div>
  </main>
</body>
</html>`;

const CHANGELOG_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Release Notes · Chord</title>
  <link rel="icon" href="/favicon-changelog.svg">
  ${BASE_CSS}
</head>
<body>
  <header class="nav">
    <div class="brand"><span class="brand-dot" style="background:#059669">R</span> Release Notes</div>
  </header>
  <main>
    <div class="card">
      <span class="pill">0.14.0 · Preview</span>
      <h1 style="margin-top:12px">Outside agents via MCP</h1>
      <p class="sub">Claude Code, Codex, and Antigravity connect locally over a named pipe or Unix socket — off by default until you turn it on.</p>
      <ul>
        <li>Dedicated Agent section in the sidebar, kept in memory only.</li>
        <li>Approval card on first connect, first site action, and every risky step.</li>
        <li>Your click or keypress pauses an agent immediately.</li>
      </ul>
    </div>
  </main>
</body>
</html>`;

const LOGIN_SIGNIN_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Sign in · Northwind</title>
  <link rel="icon" href="/favicon-login.svg">
  ${BASE_CSS}
</head>
<body>
  <header class="nav">
    <div class="brand"><span class="brand-dot" style="background:#0ea5e9">N</span> Northwind Account</div>
    <nav class="nav-links"><a href="/signin">Sign in</a><a href="/signin">Security</a></nav>
  </header>
  <main style="max-width:460px;margin-top:44px">
    <div class="card">
      <h1>Sign in to Northwind</h1>
      <p class="sub">Local fixture page for Chord's built-in password vault.</p>
      <form id="signin-form" action="/session" method="post">
        <div class="field">
          <label for="u">Email</label>
          <input id="u" name="email" type="email" autocomplete="username" placeholder="jordan@example.com">
        </div>
        <div class="field">
          <label for="p">Password</label>
          <input id="p" name="password" type="password" autocomplete="current-password" placeholder="Enter password">
        </div>
        <div class="actions">
          <button id="go" type="submit" class="btn btn-primary" style="width:100%">Sign in</button>
        </div>
      </form>
    </div>
  </main>
</body>
</html>`;

const LOGIN_WELCOME_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Welcome · Northwind</title>
  <link rel="icon" href="/favicon-login.svg">
  ${BASE_CSS}
</head>
<body>
  <header class="nav">
    <div class="brand"><span class="brand-dot" style="background:#0ea5e9">N</span> Northwind Account</div>
    <nav class="nav-links"><a href="/signin">Sign out</a></nav>
  </header>
  <main style="max-width:520px;margin-top:44px">
    <div class="card">
      <span class="pill">Signed in</span>
      <h1 style="margin-top:12px">Welcome back, Jordan</h1>
      <p class="sub">Your account session is active on <code>login.example</code>.</p>
      <div class="actions">
        <a id="again" class="btn" href="/signin">Back to sign-in</a>
      </div>
    </div>
  </main>
</body>
</html>`;

export async function startDemoSite(): Promise<DemoSite> {
  const certDir = mkdtempSync(join(tmpdir(), 'chord-video-cert-'));
  const san = HOSTS.map((h) => `DNS:${h}`).join(',');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '2',
      '-subj',
      '/CN=shop.example',
      '-addext',
      `subjectAltName=${san}`,
      '-keyout',
      join(certDir, 'key.pem'),
      '-out',
      join(certDir, 'cert.pem'),
    ],
    { stdio: 'ignore' },
  );

  const favicons: Record<string, string> = {
    '/favicon-forms.svg': favicon('#2563eb', 'N'),
    '/favicon-shop.svg': favicon('#0f766e', 'C'),
    '/favicon-app.svg': favicon('#7c3aed', 'P'),
    '/favicon-docs.svg': favicon('#4f46e5', 'C'),
    '/favicon-notes.svg': favicon('#0284c7', 'N'),
    '/favicon-guide.svg': favicon('#d97706', 'G'),
    '/favicon-changelog.svg': favicon('#059669', 'R'),
    '/favicon-login.svg': favicon('#0ea5e9', 'N'),
  };

  const server = createServer(
    {
      key: readFileSync(join(certDir, 'key.pem')),
      cert: readFileSync(join(certDir, 'cert.pem')),
    },
    (req, res) => {
      const host = (req.headers.host ?? '').split(':')[0] ?? '';
      const url = new URL(req.url ?? '/', `https://${host || 'shop.example'}`);
      const path = url.pathname;

      if (favicons[path]) {
        res.writeHead(200, { 'content-type': 'image/svg+xml' });
        res.end(favicons[path]);
        return;
      }

      if (req.method === 'POST') {
        req.resume();
        if (path.startsWith('/api/')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (host === 'login.example' && path === '/session') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(LOGIN_WELCOME_PAGE);
          return;
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><title>Done</title>${BASE_CSS}<main><div class="card"><h1>Order placed</h1><p class="sub">Confirmation #4822.</p></div></main>`);
        return;
      }

      let html: string | null = null;
      if (host === 'forms.example') html = SUPPORT_FORM_PAGE;
      else if (host === 'shop.example') {
        if (path === '/checkout') html = SHOP_CHECKOUT_PAGE;
        else if (path === '/orders/results') html = shopResultsPage(url.searchParams.get('q') ?? 'wool');
        else html = SHOP_ORDERS_PAGE;
      } else if (host === 'app.example') html = APP_WORKSPACE_PAGE;
      else if (host === 'docs.example') html = DOCS_HOME_PAGE;
      else if (host === 'notes.example') html = NOTES_ARCH_PAGE;
      else if (host === 'guide.example') html = GUIDE_SHORTCUTS_PAGE;
      else if (host === 'changelog.example') html = CHANGELOG_PAGE;
      else if (host === 'login.example') html = path === '/welcome' ? LOGIN_WELCOME_PAGE : LOGIN_SIGNIN_PAGE;

      res.writeHead(html ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html ?? 'not found');
    },
  );

  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const rules = HOSTS.map((h) => `MAP ${h} 127.0.0.1:${port}`).join(',');

  return {
    server,
    port,
    hostArgs: [`--host-resolver-rules=${rules}`, '--ignore-certificate-errors'],
    async close() {
      await new Promise<void>((done) => server.close(() => done()));
      rmSync(certDir, { recursive: true, force: true });
    },
  };
}
