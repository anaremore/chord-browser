/**
 * Split view (ROADMAP.md Phase 2, DESIGN.md §7.9, §8.4): made by dropping a
 * tab on the page, from a tab's menu, or with "Split with…"; focus follows
 * clicks and keys act on the focused pane; dividers resize; a pane dragged
 * out (or Separate) un-splits; and a split comes back after a relaunch.
 * Native menus can't be clicked from a test, so the menu a right-click pops
 * is caught in main and its item clicked there.
 */
import { mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { closeSettings, turnOnSidebarPeek } from './a11y-kit';
import { failOnMainErrors, kill, watchForMainErrors } from './main-errors';
import { systemPointer, systemPointerAvailable } from './system-pointer';

failOnMainErrors();

const appDir = resolve(import.meta.dirname, '../..');

/** A title like a news headline or a post's: wider than any window the tests open. */
const LONG_TITLE = 'A page whose title runs on far longer than the sidebar has room for, the way headlines and posts do: a developer hid a key on a server left unpatched and dared anyone to take it, and many hours later nobody has, which goes well past the width of the whole window';

/** While set, the site answers no page until it resolves: a page seen loading for as long as a test needs (#685). */
let heldPages: Promise<void> | null = null;

function startSite(): Promise<{ server: Server; origin: string }> {
  const pages: Record<string, string> = {
    '/': '<title>First page</title><p>First</p>',
    '/second': '<title>Second page</title><p>Second</p>',
    '/third': '<title>Third page</title><p>Third</p>',
    '/long': `<title>${LONG_TITLE}</title><p>Long</p>`,
  };
  const server = createServer(async (req, res) => {
    await heldPages;
    const body = pages[req.url ?? '/'];
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body ?? 'not found');
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done({ server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })));
}

async function launch(env: Record<string, string>, profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'))): Promise<ElectronApplication> {
  // A fresh profile per launch unless a test reuses one: tests never touch a developer's real data.
  const childEnv: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: profile, ...env };
  delete childEnv['ELECTRON_RUN_AS_NODE'];
  return watchForMainErrors(await electron.launch({ chromiumSandbox: true, args: [appDir, '--no-first-run'], env: childEnv, cwd: appDir }));
}

async function pageWhere(app: ElectronApplication, match: (url: string) => boolean): Promise<Page> {
  await expect.poll(() => app.windows().some((p) => match(p.url())), { timeout: 20_000 }).toBe(true);
  return app.windows().find((p) => match(p.url()))!;
}

const isShell = (url: string) => url.startsWith('chord://shell') || url.includes('/shell/index.html');
const isOverlay = (url: string) => url.startsWith('chord://overlay') || url.includes('/overlay/index.html');

interface Chord {
  chord: {
    action: { run(a: string): Promise<void> };
    overlay: { open(m: string): Promise<void> };
    state: { snapshot(): Promise<{ windowId: string; state: { windows: Record<string, { activeChordId: string; activeTab: Record<string, string | null> }>; nodes: Record<string, Record<string, Node>>; chords: Record<string, { id: string; rank: string }> } }>; dispatch(c: unknown): Promise<void> };
  };
}
interface Node {
  id: string;
  kind: string;
  parentId: string | null;
  rank: string;
  title?: string;
  url?: string;
  direction?: string;
  sizes?: number[];
}

const runAction = (shell: Page, action: string) => shell.evaluate((a) => (window as unknown as Chord).chord.action.run(a), action);
const dispatch = (shell: Page, command: unknown) => shell.evaluate((c) => (window as unknown as Chord).chord.state.dispatch(c), command);

/** The split on screen (if any): its panes' titles in order, how they share the frame, and the focused one. */
const splitState = (shell: Page) =>
  shell.evaluate(async () => {
    const { windowId, state } = await (window as unknown as Chord).chord.state.snapshot();
    const win = state.windows[windowId]!;
    const active = win.activeTab[win.activeChordId] ?? null;
    const nodes = Object.values(state.nodes).flatMap((b) => Object.values(b));
    const parent = active ? Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.id === (active))?.parentId : null;
    const split = parent ? nodes.find((n) => n.id === parent && n.kind === 'split') : undefined;
    const panes = split ? nodes.filter((n) => n.parentId === split.id).sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id < b.id ? -1 : 1)) : [];
    return {
      windowId,
      active: active ? (Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.id === (active))?.title ?? '') : '',
      activeId: active,
      ids: Object.fromEntries(nodes.filter((n) => n.kind === 'tab').map((n) => [n.title ?? '', n.id])),
      panes: panes.map((p) => p.title ?? ''),
      sizes: split?.sizes ?? [],
      direction: split?.direction ?? null,
      splits: nodes.filter((n) => n.kind === 'split').length,
    };
  });

/** The web pages in the window's frame, left to right (then top to bottom), with their bounds. */
const pageViews = async (app: ElectronApplication) => {
  const all = await app.evaluate(({ BaseWindow }) =>
    BaseWindow.getAllWindows()[0]!.contentView.children.map((v) => ({
      ...v.getBounds(),
      visible: v.getVisible(),
      url: 'webContents' in v ? (v as { webContents: { getURL(): string } }).webContents.getURL() : '',
    })),
  );
  return all.filter((v) => /^https?:/.test(v.url)).sort((a, b) => a.x - b.x || a.y - b.y);
};

/** A row's box once the list has settled: a pointer presses, and aims, where it is, not where it's gliding to. */
async function settledBox(shell: Page, row: Locator) {
  let box = (await row.boundingBox())!;
  for (let settled = false; !settled; ) {
    await shell.waitForTimeout(100);
    const again = (await row.boundingBox())!;
    settled = again.x === box.x && again.y === box.y;
    box = again;
  }
  return box;
}

/** Drag with the mouse the way a hand does: pick up, travel, settle, let go. */
async function drag(shell: Page, from: Locator, to: { x: number; y: number }) {
  const a = (await from.boundingBox())!;
  await shell.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await shell.mouse.down();
  await shell.mouse.move(a.x + a.width / 2, a.y + a.height / 2 + 6, { steps: 4 });
  await shell.mouse.move(to.x, to.y, { steps: 16 });
  await shell.waitForTimeout(250);
  await shell.mouse.move(to.x + 1, to.y, { steps: 2 });
  await shell.mouse.up();
  // A new drag can't start while this drop's animation settles.
  await shell.waitForTimeout(600);
}

/**
 * `drag`, with the system's pointer (system-pointer.ts) instead of
 * Playwright's mouse, so it meets the pages' views over the frame as a hand's
 * does. Returns the drop zone the shell showed just before letting go.
 */
async function pointerDrag(app: ElectronApplication, shell: Page, from: Locator, to: { x: number; y: number }, uiScale = 1): Promise<string | null> {
  const pointer = await systemPointer(app);
  try {
    // `to` is in the window's pixels (pageViews); the row's box is in the shell's, which the interface size zooms.
    const a = await settledBox(shell, from);
    const start = { x: (a.x + a.width / 2) * uiScale, y: (a.y + a.height / 2) * uiScale };
    await pointer.move(start.x, start.y);
    await shell.waitForTimeout(100);
    await pointer.down();
    for (let i = 1; i <= 4; i++) {
      await pointer.move(start.x, start.y + (6 * i) / 4);
      await shell.waitForTimeout(16);
    }
    for (let i = 1; i <= 16; i++) {
      await pointer.move(start.x + ((to.x - start.x) * i) / 16, start.y + 6 + ((to.y - start.y - 6) * i) / 16);
      await shell.waitForTimeout(16);
    }
    await shell.waitForTimeout(250);
    await pointer.move(to.x + 1, to.y);
    await shell.waitForTimeout(50);
    const zone = await shell.evaluate(() => document.querySelector('[data-testid="split-drop"]')?.getAttribute('data-zone') ?? null);
    // The dragged row is drawn as a row, under the pointer, and lets it through to what's below (dnd-kit.css).
    const row = await shell.evaluate(() => {
      const el = document.querySelector('[data-dnd-dragging]');
      return el ? { pointerEvents: getComputedStyle(el).pointerEvents, rect: el.getBoundingClientRect().toJSON() as DOMRect } : null;
    });
    expect(row?.pointerEvents, 'the dragged row lets the pointer through').toBe('none');
    const p = { x: (to.x + 1) / uiScale, y: to.y / uiScale };
    expect(row!.rect.left <= p.x + 1 && p.x - 1 <= row!.rect.right && row!.rect.top <= p.y + 1 && p.y - 1 <= row!.rect.bottom, `the dragged row ${JSON.stringify(row!.rect)} is under the pointer ${JSON.stringify(p)}`).toBe(true);
    if (zone === null) {
      // What the shell drew and where things were, to see why there was no zone.
      const seen = await shell.evaluate(() => {
        const box = (el: Element | null) => (el ? JSON.stringify(el.getBoundingClientRect()) : 'none');
        return {
          lifted: document.querySelector('[data-lifted]') !== null,
          dragged: box(document.querySelector('[data-dnd-dragging]')),
          host: box(document.querySelector('[data-testid="split-drop"]')),
          viewport: `${innerWidth}×${innerHeight} at ${devicePixelRatio}`,
        };
      });
      console.log(`[pointer drag] no drop zone: ${JSON.stringify(seen)}`);
      await shell.screenshot({ path: join(appDir, 'test-results', 'captures', `pointer-drag-${Date.now()}.png`) });
    }
    await pointer.up();
    await shell.waitForTimeout(600);
    return zone;
  } finally {
    pointer.close();
  }
}

/** Catch the next native menu main pops up, and click its item labeled `label`. */
async function clickMenuItem(app: ElectronApplication, open: () => Promise<void>, label: string) {
  await app.evaluate(({ Menu }) => {
    const g = globalThis as { caughtMenu?: unknown };
    g.caughtMenu = undefined;
    Menu.prototype.popup = function (this: unknown) {
      g.caughtMenu = this;
    };
  });
  await open();
  await expect.poll(() => app.evaluate(() => Boolean((globalThis as { caughtMenu?: unknown }).caughtMenu))).toBe(true);
  const clicked = await app.evaluate((_, wanted) => {
    const menu = (globalThis as { caughtMenu?: { items: { label: string; enabled: boolean; click(): void }[] } }).caughtMenu!;
    const item = menu.items.find((i) => i.label === wanted);
    if (!item?.enabled) return false;
    item.click();
    return true;
  }, label);
  expect(clicked, `menu item “${label}”`).toBe(true);
}

let site: { server: Server; origin: string };
test.beforeAll(async () => {
  site = await startSite();
});
test.afterAll(() => site.server.close());

/** Shell, command bar, and a few tabs opened through it (the newest is active, at the top of Today). */
async function setUp(app: ElectronApplication, paths: string[]) {
  const shell = await pageWhere(app, isShell);
  const overlay = await pageWhere(app, isOverlay);
  const today = shell.getByRole('tree', { name: 'Unpinned tabs' });
  await expect(today).toContainText('First page');
  for (const path of paths) {
    await shell.evaluate(() => (window as unknown as Chord).chord.overlay.open('new'));
    await expect(overlay.getByRole('dialog')).toBeVisible();
    await overlay.keyboard.type(`${site.origin}${path}`);
    await overlay.keyboard.press('Enter');
    await expect(today.getByRole('treeitem').first()).toContainText(new RegExp(path.slice(1), 'i'));
  }
  return { shell, overlay, today };
}

const GAP = 8;
/** A pane's narrowest (SPLIT.minPane in @chord/core). */
const MIN_PANE = 320;

test('a tab dropped on the page splits the frame; clicks move focus, keys act on the focused pane, dividers resize', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/` });
  try {
    const { shell, today } = await setUp(app, ['/second']);
    const [frame] = await pageViews(app);
    expect(frame).toBeDefined();

    // Drop "First page" on the right of the page: it opens beside "Second page".
    await drag(shell, today.getByRole('treeitem').filter({ hasText: 'First page' }), { x: frame!.x + frame!.width - 60, y: frame!.y + frame!.height / 2 });
    await expect.poll(async () => (await splitState(shell)).panes).toEqual(['Second page', 'First page']);
    expect(await splitState(shell)).toMatchObject({ active: 'First page', direction: 'row', sizes: [0.5, 0.5] });
    // Both pages are on screen, side by side, 8 px apart, filling the frame.
    await expect.poll(async () => (await pageViews(app)).map((v) => v.url)).toEqual([`${site.origin}/second`, `${site.origin}/`]);
    const [left, right] = await pageViews(app);
    expect(left!.x).toBe(frame!.x);
    expect(right!.x - (left!.x + left!.width)).toBe(GAP);
    expect(right!.x + right!.width).toBe(frame!.x + frame!.width);
    expect(Math.abs(left!.width - right!.width)).toBeLessThanOrEqual(1);
    // In the sidebar it's one row, with its titles joined; the focused pane has the ring.
    await expect(today.getByRole('treeitem', { name: 'Split: Second page + First page' })).toHaveAttribute('aria-current', 'page');
    const ids = (await splitState(shell)).ids;
    await expect(shell.locator(`[data-pane="${ids['First page']}"]`)).toHaveAttribute('data-focused');

    // Clicking into the other page focuses it: the address and the ring follow.
    const second = await pageWhere(app, (url) => url === `${site.origin}/second`);
    await second.mouse.click(120, 120);
    await expect.poll(async () => (await splitState(shell)).active).toBe('Second page');
    await expect(shell.locator(`[data-pane="${ids['Second page']}"]`)).toHaveAttribute('data-focused');
    await expect(shell.getByRole('button', { name: /127\.0\.0\.1/ }).first()).toHaveAttribute('title', `${site.origin}/second`);

    // Dragging the divider resizes both panes live; near even it snaps to even; double-click evens out.
    const divider = shell.locator('[data-divider="0"]');
    const box = (await divider.boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await shell.mouse.move(cx, cy);
    await shell.mouse.down();
    await shell.mouse.move(cx - 80, cy, { steps: 6 });
    await shell.mouse.move(cx - 160, cy, { steps: 6 });
    await shell.mouse.up();
    await expect.poll(async () => (await splitState(shell)).sizes[0]!).toBeLessThan(0.45);
    // Well over 120 px narrower, unless that would take it under a pane's minimum (on a small screen, it does).
    const narrowed = Math.max(MIN_PANE, left!.width - 120);
    await expect.poll(async () => (await pageViews(app))[0]!.width).toBeLessThanOrEqual(narrowed);
    expect((await pageViews(app))[0]!.width).toBeGreaterThanOrEqual(MIN_PANE);
    const moved = (await splitState(shell)).sizes;
    expect(moved[0]! + moved[1]!).toBeCloseTo(1, 6);
    await divider.dblclick();
    await expect.poll(async () => (await splitState(shell)).sizes).toEqual([0.5, 0.5]);
    const nudge = (await divider.boundingBox())!;
    await shell.mouse.move(nudge.x + nudge.width / 2, nudge.y + nudge.height / 2);
    await shell.mouse.down();
    await shell.mouse.move(nudge.x + nudge.width / 2 + 5, nudge.y + nudge.height / 2, { steps: 3 });
    await shell.mouse.up();
    await shell.waitForTimeout(300);
    expect((await splitState(shell)).sizes).toEqual([0.5, 0.5]);

    // Keyboard actions act on the focused pane. (Playwright's key presses in a page never reach
    // before-input-event, so they're run through the action registry, as the shortcut handler does.)
    await runAction(shell, 'address.copy');
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(`${site.origin}/second`);
    // Close tab closes the focused pane; the split of one dissolves.
    await runAction(shell, 'tab.close');
    await expect.poll(async () => (await splitState(shell)).splits).toBe(0);
    expect((await splitState(shell)).active).toBe('First page');
    await expect.poll(async () => (await pageViews(app)).map((v) => v.url)).toEqual([`${site.origin}/`]);
    expect((await pageViews(app))[0]).toMatchObject({ x: frame!.x, width: frame!.width });
  } finally {
    await app.close();
  }
});

// At the default interface size and a larger one: it zooms the shell, and with it the drag's geometry.
for (const uiScale of [1, 1.25]) test(`a tab dragged onto the page with the system pointer splits it, beside or below (interface size ${uiScale * 100}%)`, async () => {
  test.skip(!systemPointerAvailable, 'needs a pointer a test can move: X11 with xdotool, or Windows');
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/` });
  try {
    // The dragged tab has a long title: while it's dragged, its row must stay a row's size, under the pointer.
    const { shell, today } = await setUp(app, ['/long', '/second']);
    if (uiScale !== 1) {
      const before = await shell.evaluate(() => devicePixelRatio);
      // Through Settings, as a person would (the shell may only finish onboarding with settings.set).
      await runAction(shell, 'app.settings');
      const settings = await pageWhere(app, (url) => url.startsWith('chord://settings') || url.includes('/settings/index.html'));
      await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Appearance' }).click();
      await settings.getByRole('radiogroup', { name: 'Interface size' }).getByRole('radio', { name: `${uiScale * 100}%` }).click();
      await app.evaluate(({ BaseWindow }) => {
        for (const w of BaseWindow.getAllWindows()) {
          if (w.contentView.children.some((v) => 'webContents' in v && /settings/.test((v as { webContents: { getURL(): string } }).webContents.getURL()))) w.close();
        }
      });
      await expect.poll(() => app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().length)).toBe(1);
      await expect.poll(() => shell.evaluate(() => devicePixelRatio)).toBeCloseTo(before * uiScale, 2);
      await shell.waitForTimeout(300);
    }
    const [frame] = await pageViews(app);
    const beside = await pointerDrag(app, shell, today.getByRole('treeitem').filter({ hasText: 'A page whose title' }), { x: frame!.x + frame!.width - 60, y: frame!.y + frame!.height / 2 }, uiScale);
    // The shell showed where it would go (so it had the pointer over the page), then the drop made the split.
    expect(beside, 'the drop zone shown just before letting go').not.toBeNull();
    await expect.poll(async () => (await splitState(shell)).panes).toEqual(['Second page', LONG_TITLE]);
    expect((await splitState(shell)).direction).toBe('row');

    // Separate, then the bottom edge: one above the other.
    await runAction(shell, 'split.separate');
    await expect.poll(async () => (await splitState(shell)).splits).toBe(0);
    const [whole] = await pageViews(app);
    // Whichever of the two isn't shown now goes below the one that is.
    const other = (await splitState(shell)).active === 'Second page' ? 'A page whose title' : 'Second page';
    const below = await pointerDrag(app, shell, today.getByRole('treeitem').filter({ hasText: other }), { x: whole!.x + whole!.width / 2, y: whole!.y + whole!.height - 30 }, uiScale);
    expect(below, 'the drop zone shown just before letting go').not.toBeNull();
    await expect.poll(async () => (await splitState(shell)).splits).toBe(1);
    expect((await splitState(shell)).direction).toBe('column');
  } finally {
    await app.close();
  }
});

// By dnd-kit's rule, the dragged row's own shape touching a target is enough when the pointer is on none. So a tab grabbed by its
// left end went into a split with the page its row stuck out over, though the pointer never left the sidebar and nothing on
// screen had shown one; and let go just above the chords, it could change chord.
/** A tab carried by its left end, so most of its row sticks out past the pointer. Still held. */
async function carryByItsEnd(shell: Page, row: Locator, to: { x: number; y: number }) {
  const box = await settledBox(shell, row);
  await shell.mouse.move(box.x + 14, box.y + box.height / 2);
  await shell.mouse.down();
  await shell.mouse.move(box.x + 14, box.y + box.height / 2 + 8, { steps: 4 });
  await shell.mouse.move(to.x, to.y, { steps: 12 });
  await shell.waitForTimeout(250);
  // It's being dragged: what comes next would prove nothing otherwise (#758 r1, Opus's S1).
  await expect(shell.locator('[data-dnd-dragging]')).toHaveCount(1);
}

test('a tab let go in the sidebar, its row over the page or over another chord: only the pointer says where it goes', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/` });
  try {
    const { shell, today } = await setUp(app, ['/second', '/third']);
    const { windowId, ids } = await splitState(shell);
    const id = ids['First page']!;
    const chordOf = () => shell.evaluate(async (tab) => (Object.values((await (window as unknown as Chord).chord.state.snapshot()).state.nodes).flatMap((b) => Object.values(b)).find((n) => n.id === tab) as unknown as { chordId: string }).chordId, id);
    const home = await chordOf();
    const theme = await shell.evaluate(async () => (Object.values((await (window as unknown as Chord).chord.state.snapshot()).state.chords)[0] as unknown as { theme: unknown }).theme);
    await dispatch(shell, { t: 'chord.create', windowId, name: 'Other', icon: 'O', theme });
    const chords = shell.getByRole('tablist', { name: 'Chords' }).getByRole('tab');
    await expect(chords).toHaveCount(2);
    await chords.first().click();
    const row = today.getByRole('treeitem').filter({ hasText: 'First page' });
    await expect(row).toBeVisible();
    const [frame] = await pageViews(app);
    const other = (await chords.nth(1).boundingBox())!;

    const places = [
      ['over the page', { x: frame!.x - 14, y: (await settledBox(shell, row)).y + 150 }],
      ['over the other chord', { x: other.x + other.width / 2, y: other.y - 6 }],
    ] as const;
    for (const [where, to] of places) {
      await carryByItsEnd(shell, row, to);
      // Nor does the chord light up, as if it would go there.
      await expect(chords.nth(1), where).not.toHaveAttribute('data-drop-target');
      await shell.mouse.up();
      // The drop is sent as it's let go, and its animation is over by then.
      await shell.waitForTimeout(800);
      expect((await splitState(shell)).splits, `${where}: splits`).toBe(0);
      expect(await chordOf(), `${where}: its chord`).toBe(home);
    }
  } finally {
    await app.close();
  }
});

// dnd-kit takes the pointer's events for a drag, so the sidebar heard that it had left, and went from under the hand; and the page
// under it got what was let go there (#761).
test('a tab dragged with the sidebar peeking: it stays for the whole drag, and what’s let go on it is never the page’s', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/` });
  try {
    const { shell, today } = await setUp(app, ['/second', '/third']);
    const { windowId, ids } = await splitState(shell);
    const id = ids['First page']!;
    type Placed = { id: string; kind: string; chordId: string; section: string };
    const placed = () => shell.evaluate(async (tab) => {
      const { state } = await (window as unknown as Chord).chord.state.snapshot();
      const all = Object.values(state.nodes).flatMap((b) => Object.values(b)) as unknown as Placed[];
      return { chord: all.find((n) => n.id === tab)!.chordId, splits: all.filter((n) => n.kind === 'split').length };
    }, id);
    const home = (await placed()).chord;
    const theme = await shell.evaluate(async () => (Object.values((await (window as unknown as Chord).chord.state.snapshot()).state.chords)[0] as unknown as { theme: unknown }).theme);
    await dispatch(shell, { t: 'chord.create', windowId, name: 'Other', icon: 'O', theme });
    const chords = shell.getByRole('tablist', { name: 'Chords' }).getByRole('tab');
    await expect(chords).toHaveCount(2);
    await chords.first().click();
    await turnOnSidebarPeek(app, shell);
    const sidebar = shell.getByRole('navigation', { name: 'Sidebar' });
    await shell.getByRole('button', { name: 'Hide sidebar' }).click();
    const row = today.getByRole('treeitem').filter({ hasText: 'First page' });
    const peek = async () => {
      await expect(sidebar).toBeHidden();
      await shell.mouse.move(700, 300);
      await shell.mouse.move(1, 300, { steps: 6 });
      await expect(sidebar).toBeVisible();
      await shell.mouse.move(60, 300, { steps: 4 });
    };
    /** Picked up, out over the page for longer than the sidebar waits for a pointer that left, then to `to`. Still held. */
    const carry = async (to: { x: number; y: number }) => {
      const box = await settledBox(shell, row);
      await shell.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await shell.mouse.down();
      await shell.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 8, { steps: 4 });
      await shell.mouse.move(700, 400, { steps: 10 });
      await shell.waitForTimeout(800);
      await shell.mouse.move(to.x, to.y, { steps: 12 });
      await shell.waitForTimeout(250);
      await expect(shell.locator('[data-dnd-dragging]')).toHaveCount(1);
    };
    const drop = async () => {
      await shell.mouse.up();
      await shell.waitForTimeout(800);
    };
    const zone = () => shell.evaluate(() => document.querySelector('[data-testid="split-drop"]')?.hasAttribute('data-zone') ?? false);

    // In the sidebar, below its tabs: nothing, and it's still there.
    await peek();
    const bar = (await sidebar.boundingBox())!;
    const empty = { x: bar.x + bar.width - 20, y: (await settledBox(shell, row)).y + 220 };
    await carry(empty);
    await expect(sidebar).toBeVisible();
    expect(await zone()).toBe(false);
    await drop();
    expect(await placed()).toEqual({ chord: home, splits: 0 });
    await expect(sidebar).toBeVisible();
    await shell.mouse.move(700, 300, { steps: 6 });

    // On another chord: there.
    await peek();
    const other = (await chords.nth(1).boundingBox())!;
    await carry({ x: other.x + other.width / 2, y: other.y + other.height / 2 });
    await expect(chords.nth(1)).toHaveAttribute('data-drop-target');
    await shell.keyboard.press('Escape');
    await shell.mouse.up();
    await shell.waitForTimeout(800);
    await shell.mouse.move(700, 300, { steps: 6 });

    // Esc, and let go outside the window: nothing moves, and the sidebar goes, as the pointer isn't in it.
    for (const how of ['Escape', 'outside'] as const) {
      await peek();
      await carry(how === 'Escape' ? { x: 1000, y: 400 } : { x: -40, y: 300 });
      await expect(sidebar, how).toBeVisible();
      if (how === 'Escape') await shell.keyboard.press('Escape');
      else await shell.mouse.up();
      await expect(sidebar, how).toBeHidden();
      await shell.mouse.up();
      expect(await placed(), how).toEqual({ chord: home, splits: 0 });
    }

    // On the page: a split, and then the sidebar goes, as the pointer isn't in it.
    await peek();
    await carry({ x: 1000, y: 400 });
    await expect(sidebar).toBeVisible();
    expect(await zone()).toBe(true);
    await drop();
    expect(await placed()).toEqual({ chord: home, splits: 1 });
    await expect(sidebar).toBeHidden();
  } finally {
    await app.close();
  }
});

// The widest sidebar covers more than the left half of the smallest window's page: what's beside it has both halves' zones (#761).
for (const uiScale of [1, 1.5]) for (const side of ['left', 'right'] as const) test(`with the sidebar peeking, the page’s ${side} half can be dropped on in the smallest window, the sidebar at its widest (interface size ${uiScale * 100}%)`, async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/` });
  try {
    const { shell, today } = await setUp(app, ['/second']);
    const { windowId } = await splitState(shell);
    await turnOnSidebarPeek(app, shell);
    await runAction(shell, 'app.settings');
    const settings = await pageWhere(app, (url) => url.startsWith('chord://settings') || url.includes('/settings/index.html'));
    await settings.evaluate((scale) => (window as unknown as { chord: { settings: { set(s: unknown): Promise<void> } } }).chord.settings.set({ uiScale: scale }), uiScale);
    await closeSettings(app);
    await dispatch(shell, { t: 'window.sidebarWidth', windowId, width: 400 });
    await shell.getByRole('button', { name: 'Hide sidebar' }).click();
    await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]!.setSize(1, 1));
    const sidebar = shell.getByRole('navigation', { name: 'Sidebar' });
    await expect(sidebar).toBeHidden();
    const size = () => shell.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await expect.poll(async () => (await size()).width).toBeLessThanOrEqual(Math.ceil(720 / uiScale));
    const { width, height } = await size();
    const row = today.getByRole('treeitem').filter({ hasText: 'First page' });
    await shell.mouse.move(width - 20, height / 2);
    await shell.mouse.move(1, height / 2, { steps: 6 });
    await expect(sidebar).toBeVisible();
    await shell.mouse.move(60, height / 2, { steps: 4 });
    const bar = (await sidebar.boundingBox())!;
    const box = await settledBox(shell, row);
    await shell.mouse.move(box.x + 60, box.y + box.height / 2);
    await shell.mouse.down();
    await shell.mouse.move(box.x + 60, box.y + box.height / 2 + 8, { steps: 4 });
    const free = { x: bar.x + bar.width, width: width - bar.x - bar.width };
    const to = { x: free.x + free.width * (side === 'left' ? 0.2 : 0.8), y: height / 2 };
    await shell.mouse.move(to.x, to.y, { steps: 12 });
    await shell.waitForTimeout(250);
    // Where it goes is drawn beside the sidebar, on that side.
    const zone = (await shell.locator('[data-testid="split-drop"] > span').boundingBox())!;
    expect(zone.x, side).toBeGreaterThanOrEqual(Math.floor(free.x));
    expect(to.x > zone.x && to.x < zone.x + zone.width, side).toBe(true);
    expect(zone.width, side).toBeLessThan(free.width * 0.6);
    await shell.mouse.up();
    await expect.poll(async () => (await splitState(shell)).panes, { message: side }).toEqual(side === 'left' ? ['First page', 'Second page'] : ['Second page', 'First page']);
    await expect(sidebar).toBeHidden();
  } finally {
    await app.close();
  }
});

// Here the page won over the zone under the pointer: the row's shape on the one counted for more than the pointer on the other.
test('a tab carried by its left end to the empty Pinned is pinned, though its row sticks out over the page', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/` });
  try {
    const { shell, today } = await setUp(app, ['/second']);
    const [frame] = await pageViews(app);
    const row = today.getByRole('treeitem').filter({ hasText: 'First page' });
    const id = (await splitState(shell)).ids['First page']!;
    // The zone is there only while a tab is dragged, over the divider above Today.
    const box = await settledBox(shell, row);
    await carryByItsEnd(shell, row, { x: frame!.x - 20, y: box.y + box.height / 2 + 12 });
    const zone = (await shell.getByText('Drop here to pin').boundingBox())!;
    await shell.mouse.move(frame!.x - 20, zone.y + zone.height / 2, { steps: 6 });
    await shell.waitForTimeout(250);
    await shell.mouse.up();
    const sectionOf = () => shell.evaluate(async (tab) => (Object.values((await (window as unknown as Chord).chord.state.snapshot()).state.nodes).flatMap((b) => Object.values(b)).find((n) => n.id === tab) as unknown as { section: string }).section, id);
    await expect.poll(sectionOf).toBe('pinned');
    expect((await splitState(shell)).splits).toBe(0);
  } finally {
    await app.close();
  }
});

test('the tab menu and "Split with…" split too; dragging a pane out or Separate un-splits, with Undo', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/` });
  try {
    const { shell, overlay, today } = await setUp(app, ['/second', '/third']);

    // Right-click → Open in split: beside the page on screen.
    await clickMenuItem(app, () => today.getByRole('treeitem', { name: 'First page', exact: true }).click({ button: 'right' }), 'Open in split');
    await expect.poll(async () => (await splitState(shell)).panes).toEqual(['Third page', 'First page']);

    // "Split with…" (its shortcut is in the registry): the command bar picks what opens beside it.
    await runAction(shell, 'split.with');
    await expect(overlay.getByRole('dialog')).toBeVisible();
    await expect(overlay.getByRole('combobox')).toHaveAttribute('placeholder', 'Split with a tab or a page');
    await overlay.keyboard.type('second');
    await expect(overlay.getByRole('option').first()).toContainText('Second page');
    await overlay.keyboard.press('Enter');
    await expect.poll(async () => (await splitState(shell)).panes).toEqual(['Third page', 'First page', 'Second page']);
    expect((await splitState(shell)).active).toBe('Second page');
    await expect.poll(async () => (await pageViews(app)).length).toBe(3);

    // ⌘⌥[ / ⌘⌥] move focus between panes.
    await runAction(shell, 'split.focusPrevious');
    await expect.poll(async () => (await splitState(shell)).active).toBe('First page');

    // Opened, the split lists its tabs; dragging one out to the sidebar takes it out of the split.
    const splitRow = today.getByRole('treeitem', { name: /^Split: / });
    await splitRow.hover();
    await shell.locator('[data-split-toggle]').click();
    await expect(today.getByRole('treeitem')).toHaveCount(4);
    const splitBox = (await splitRow.boundingBox())!;
    await drag(shell, shell.locator('[data-row="tab"][data-parent]').filter({ hasText: 'Second page' }), { x: splitBox.x + splitBox.width / 2, y: splitBox.y + splitBox.height - 4 });
    await expect.poll(async () => (await splitState(shell)).panes).toEqual(['Third page', 'First page']);
    await expect(today.getByRole('treeitem', { name: 'Second page', exact: true })).toBeVisible();
    await expect.poll(async () => (await pageViews(app)).length).toBe(2);

    // Separate: every pane its own tab again, and Undo joins them back as they were.
    await runAction(shell, 'split.separate');
    await expect.poll(async () => (await splitState(shell)).splits).toBe(0);
    await expect.poll(async () => (await pageViews(app)).length).toBe(1);
    await shell.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(async () => (await splitState(shell)).panes).toEqual(['Third page', 'First page']);
    await expect.poll(async () => (await pageViews(app)).length).toBe(2);

    // Dragging out one of the last two dissolves the split.
    const again = (await today.getByRole('treeitem', { name: 'Second page', exact: true }).boundingBox())!;
    await drag(shell, shell.locator('[data-row="tab"][data-parent]').filter({ hasText: 'First page' }), { x: again.x + again.width / 2, y: again.y + again.height - 4 });
    await expect.poll(async () => (await splitState(shell)).splits).toBe(0);
    await expect.poll(async () => (await pageViews(app)).length).toBe(1);
  } finally {
    await app.close();
  }
});

test('a split comes back after a relaunch, exactly as it was', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  let app = await launch({ CHORD_HOME_URL: `${site.origin}/` }, profile);
  try {
    const { shell } = await setUp(app, ['/second']);
    const { windowId, activeId, ids } = await splitState(shell);
    await dispatch(shell, { t: 'split.add', windowId, withId: activeId, nodeId: ids['First page'], direction: 'column' });
    await expect.poll(async () => (await splitState(shell)).panes).toEqual(['Second page', 'First page']);
    const splitId = await shell.evaluate(async () => {
      const { state } = await (window as unknown as Chord).chord.state.snapshot();
      return Object.values(state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'split')!.id;
    });
    await dispatch(shell, { t: 'split.resize', splitId, sizes: [0.3, 0.7] });
    await expect.poll(async () => (await splitState(shell)).sizes).toEqual([0.3, 0.7]);
  } finally {
    await app.close();
  }

  app = await launch({ CHORD_HOME_URL: `${site.origin}/` }, profile);
  try {
    const shell = await pageWhere(app, isShell);
    const today = shell.getByRole('tree', { name: 'Unpinned tabs' });
    await expect(today.getByRole('treeitem', { name: 'Split: Second page + First page' })).toBeVisible();
    expect(await splitState(shell)).toMatchObject({ panes: ['Second page', 'First page'], direction: 'column', sizes: [0.3, 0.7] });
    // Stacked, the first pane about 30% of the frame.
    await expect.poll(async () => (await pageViews(app)).length).toBe(2);
    const [top, bottom] = (await pageViews(app)).sort((a, b) => a.y - b.y);
    expect(top!.x).toBe(bottom!.x);
    expect(bottom!.y - (top!.y + top!.height)).toBe(GAP);
    expect(top!.height / (top!.height + bottom!.height)).toBeCloseTo(0.3, 2);
  } finally {
    await app.close();
  }
});

test('killed mid-session, Chord brings back every window, chord and split', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  let app = await launch({ CHORD_HOME_URL: `${site.origin}/` }, profile);
  try {
    const { shell } = await setUp(app, ['/second']);
    const { windowId, activeId, ids } = await splitState(shell);
    await dispatch(shell, { t: 'split.add', windowId, withId: activeId, nodeId: ids['First page'], direction: 'row' });
    await expect.poll(async () => (await splitState(shell)).panes).toEqual(['Second page', 'First page']);
    await dispatch(shell, { t: 'chord.create', windowId, name: 'Work', icon: 'W', theme: { stops: [{ l: 0.72, c: 0.12, h: 40 }], grain: 0.2, appearance: 'auto' } });
    await runAction(shell, 'window.new');
    await expect.poll(() => app.windows().filter((p) => isShell(p.url())).length).toBe(2);
    // Written within about 250 ms of each change: read it from chord-data's own database.
    const saved = () => {
      const db = new DatabaseSync(join(profile, 'chord.db'), { readOnly: true });
      try {
        const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
        return {
          windows: count('SELECT count(*) AS n FROM window_state'),
          chords: count('SELECT count(*) AS n FROM chord WHERE deleted_at IS NULL'),
          splits: count('SELECT count(*) AS n FROM split'),
        };
      } finally {
        db.close();
      }
    };
    await expect.poll(saved, { timeout: 10_000 }).toEqual({ windows: 2, chords: 2, splits: 1 });
  } finally {
    // No quit, no flush: the way a crash, a power cut or a force-quit ends it.
    await kill(app);
  }

  app = await launch({}, profile);
  try {
    await expect.poll(() => app.windows().filter((p) => isShell(p.url())).length).toBe(2);
    // Both windows list both chords. Making Work switched the windows to it; back on the first chord, the split is there.
    const shell = app.windows().find((p) => isShell(p.url()))!;
    // As the split's panes load again, each keeps its saved title until its page names itself (#529): read every 10 ms
    // from the moment the window is back until the split is named again, alongside the steps below, no pane of a split
    // is ever unnamed.
    const sampled = shell.evaluate(async () => {
      const w = window as unknown as Chord & { chordStopSampling?: boolean; chordSawLoading?: boolean; chordLoadingNow?: boolean };
      const seen: string[][] = [];
      let loading = false;
      let reads = 0;
      // Until the test says stop (once the split's panes are named again), never a fixed time (round 1 of #537, S2).
      while (!w.chordStopSampling) {
        const { state } = await w.chord.state.snapshot();
        reads++;
        const nodes = Object.values(state.nodes).flatMap((b) => Object.values(b));
        for (const split of nodes.filter((n) => n.kind === 'split')) {
          const panes = nodes.filter((n) => n.parentId === split.id && n.kind === 'tab');
          if (panes.some((n) => !n.title)) seen.push(panes.map((n) => n.title ?? ''));
          const live = (state as unknown as { live?: Record<string, { loading?: boolean } | undefined> }).live ?? {};
          w.chordLoadingNow = panes.some((n) => live[n.id]?.loading);
          if (w.chordLoadingNow) w.chordSawLoading = loading = true;
        }
        await new Promise((done) => setTimeout(done, 10));
      }
      return { seen, loading, reads };
    });
    // Never an unhandled rejection if a step below fails first (round 1 of #537, N2).
    sampled.catch(() => undefined);
    await expect(shell.getByRole('tablist', { name: 'Chords' }).getByRole('tab')).toHaveCount(2);
    const { windowId, first } = await shell.evaluate(async () => {
      const { windowId, state } = await (window as unknown as Chord).chord.state.snapshot();
      return { windowId, first: Object.values(state.chords).sort((a, b) => (a.rank < b.rank ? -1 : 1))[0]!.id };
    });
    // The panes' pages answer only once the sampling has seen one loading (#685): they can load between two reads of it,
    // and the saved titles below are right before either has started.
    let answer = () => {};
    heldPages = new Promise((done) => (answer = done));
    try {
      await dispatch(shell, { t: 'chord.activate', windowId, chordId: first });
      await expect(shell.getByRole('tree', { name: 'Unpinned tabs' }).getByRole('treeitem', { name: 'Split: Second page + First page' })).toBeVisible();
      await expect.poll(() => shell.evaluate(() => (window as unknown as { chordSawLoading?: boolean }).chordSawLoading === true), { message: 'a pane seen loading' }).toBe(true);
    } finally {
      heldPages = null;
      answer();
    }
    // The panes reload as the split comes back: each keeps its saved title until its <title> arrives (#529), and the
    // split's state is waited for, not read once (#526).
    await expect
      .poll(async () => {
        const { panes, direction } = await splitState(shell);
        return { panes, direction };
      })
      .toEqual({ panes: ['Second page', 'First page'], direction: 'row' });
    // Their loads over too: a name lost as one ends is seen.
    await expect.poll(() => shell.evaluate(() => (window as unknown as { chordLoadingNow?: boolean }).chordLoadingNow), { message: 'the panes loaded' }).toBe(false);
    // Then the sampling stops: it saw a pane loading (so it watched the reload), and never one unnamed.
    await shell.evaluate(() => void ((window as unknown as { chordStopSampling?: boolean }).chordStopSampling = true));
    const { seen, loading, reads } = await sampled;
    expect(loading, `a pane seen loading in ${reads} reads`).toBe(true);
    expect(seen, 'a pane read with no title as the split came back').toEqual([]);
  } finally {
    await app.close();
  }
});

/**
 * #594: a split's own row dragged in the sidebar: within Today, and into a Pinned folder. Its tabs stay together, in their
 * order, and in it; a drag let go of with Esc puts it back where it was. (A sidebar drag has no Undo toast: Esc is how a
 * drag is taken back.)
 */
test('a split’s row dragged within Today and into a Pinned folder keeps its tabs together and in order; Esc puts it back (#594)', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/` });
  try {
    const { shell, today } = await setUp(app, ['/second', '/third', '/long']);
    const pinned = shell.getByRole('tree', { name: 'Pinned', exact: true });
    type Node = { id: string; kind: string; title?: string; section: string; parentId: string | null; rank: string; chordId: string };
    const nodes = () =>
      shell.evaluate(async () => {
        const { windowId, state } = await (window as unknown as Chord).chord.state.snapshot();
        return { windowId, chordId: state.windows[windowId]!.activeChordId, all: Object.values(state.nodes).flatMap((b) => Object.values(b)) as unknown as Node[] };
      });
    const byRank = (a: Node, b: Node) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id < b.id ? -1 : 1);
    const { windowId, chordId, all } = await nodes();
    const id = (title: string) => all.find((n) => n.kind === 'tab' && n.title === title)!.id;
    const [first, second, third, long] = ['First page', 'Second page', 'Third page', LONG_TITLE].map(id) as [string, string, string, string];

    // Third in a folder in Pinned; Second and First a split in Today, beside Long.
    // "New folder with this tab": the folder is made around it, in Pinned.
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: third });
    await runAction(shell, 'folder.new');
    await expect(pinned.locator(`[data-row][data-id="${third}"]`)).toBeVisible();
    await shell.keyboard.press('Escape');
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: second });
    await dispatch(shell, { t: 'split.add', windowId, withId: second, nodeId: first, direction: 'column' });
    await expect.poll(async () => (await splitState(shell)).panes).toEqual(['Second page', 'First page']);
    const splitId = (await nodes()).all.find((n) => n.kind === 'split')!.id;
    const members = async () => (await nodes()).all.filter((n) => n.parentId === splitId).sort(byRank).map((n) => n.id);
    const place = async () => {
      const split = (await nodes()).all.find((n) => n.id === splitId)!;
      return { section: split.section, parentId: split.parentId };
    };
    const todayOrder = async () => (await nodes()).all.filter((n) => n.chordId === chordId && n.section === 'today' && n.parentId === null).sort(byRank).map((n) => n.id);
    const row = (list: typeof today, nodeId: string) => list.locator(`[data-row][data-id="${nodeId}"]`);
    await expect(row(today, splitId)).toBeVisible();
    expect(await todayOrder()).toEqual([long, splitId]);

    // Within Today: above Long.
    const l = await settledBox(shell, row(today, long));
    // Its upper part, clear of Today's top edge (the divider and Pinned's drop zone are just above).
    await drag(shell, row(today, splitId), { x: l.x + l.width / 2, y: l.y + l.height * 0.3 });
    await expect.poll(todayOrder).toEqual([splitId, long]);
    expect(await members()).toEqual([second, first]);

    // Esc mid-drag: back where it was.
    const before = await todayOrder();
    const a = await settledBox(shell, row(today, splitId));
    const b = await settledBox(shell, row(today, long));
    await shell.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await shell.mouse.down();
    await shell.mouse.move(a.x + a.width / 2, a.y + a.height / 2 + 6, { steps: 4 });
    await shell.mouse.move(b.x + b.width / 2, b.y + b.height - 4, { steps: 12 });
    // Under way, so Esc has a drag to take back: the row carried, not the placeholder it left.
    const carried = today.locator(`[data-dnd-dragging][data-id="${splitId}"]`);
    await expect(carried).toHaveCount(1);
    await shell.keyboard.press('Escape');
    await expect(carried).toHaveCount(0);
    await shell.mouse.up();
    await shell.waitForTimeout(600);
    expect(await todayOrder()).toEqual(before);
    expect(await members()).toEqual([second, first]);

    // Into the Pinned folder: dropped on its tab's upper half, it joins the folder, its tabs still in it, in order.
    const folderId = (await nodes()).all.find((n) => n.kind === 'folder')!.id;
    const t = await settledBox(shell, row(pinned, third));
    await drag(shell, row(today, splitId), { x: t.x + t.width / 2, y: t.y + 4 });
    await expect.poll(place).toEqual({ section: 'pinned', parentId: folderId });
    expect(await members()).toEqual([second, first]);
    expect((await nodes()).all.filter((n) => n.kind === 'split')).toHaveLength(1);
    await expect.poll(async () => (await splitState(shell)).splits).toBe(1);
  } finally {
    await app.close();
  }
});
