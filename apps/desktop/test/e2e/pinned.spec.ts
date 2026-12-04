/**
 * A long Pinned (DESIGN.md §6.7): it grows to its cap, half the chord's pane,
 * then scrolls on its own, windowed above 150 rows as Today is, and its lower
 * edge fades while there's more below. Today keeps the rest of the pane.
 * Scrolling, the keyboard, a drag past its edge, drags across the lists and
 * into a folder, each chord's scroll kept, reduced transparency, and a short
 * Pinned left as it was. The seeded tabs come from CHORD_PERF_PINNED and
 * CHORD_PERF_FOLDERS (src/main/perf-seed.ts), asleep.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { audit, capturesDir, dispatch, isSettings, isShell, launch, pageWhere, runAction, setReducedMotion, startSite, type Site } from './a11y-kit';
import { failOnMainErrors } from './main-errors';
import { nodeList, nodeOf } from '@chord/core';

failOnMainErrors();

const ROW = 32;
/** 300 pinned tabs: 200 loose, then 5 folders of 20, the 1st, 3rd and 5th open. */
const PINNED = 300;
const ROWS = 200 + 5 + 3 * 20;

let site: Site;
test.beforeAll(async () => {
  site = await startSite({ '/': '<title>First page</title><p>One</p>' });
  mkdirSync(capturesDir, { recursive: true });
});
test.afterAll(() => site.server.close());

const pinnedTree = (shell: Page) => shell.getByRole('tree', { name: 'Pinned', exact: true });
const todayTree = (shell: Page) => shell.getByRole('tree', { name: 'Unpinned tabs' });

async function longPinned(env: Record<string, string> = {}): Promise<{ app: ElectronApplication; shell: Page }> {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/`, CHORD_PERF_TABS: '20', CHORD_PERF_PINNED: String(PINNED), CHORD_PERF_FOLDERS: '5', ...env });
  const shell = await pageWhere(app, isShell);
  await expect(pinnedTree(shell).getByRole('treeitem').first()).toHaveAttribute('aria-setsize', '205', { timeout: 30_000 });
  // Whatever the OS says (macOS CI runners have reduce transparency on): the fade, unless a test turns it off.
  await setReducedTransparency(app, shell, false);
  return { app, shell };
}

/** Reduce transparency on or off, stubbed in main and announced (as a11y.spec.ts does). */
async function setReducedTransparency(app: ElectronApplication, shell: Page, reduce: boolean): Promise<void> {
  await app.evaluate(({ nativeTheme }, r) => {
    Object.defineProperty(nativeTheme, 'prefersReducedTransparency', { configurable: true, get: () => r });
    nativeTheme.emit('updated');
  }, reduce);
  await expect.poll(() => shell.evaluate(() => document.documentElement.hasAttribute('data-reduced-transparency'))).toBe(reduce);
}

type Node = { id: string; kind: string; chordId: string; section: string; parentId: string | null; rank: string; collapsed?: boolean };
type Snapshot = { windowId: string; state: { windows: Record<string, { activeChordId: string }>; nodes: Record<string, Record<string, Node>> } };
const snapshot = (shell: Page) =>
  shell.evaluate(() => (window as unknown as { chord: { state: { snapshot(): Promise<Snapshot> } } }).chord.state.snapshot());

/** Pinned's rows from main's state, as the sidebar flattens them: each folder's children after it when it's open. */
async function pinnedOrder(shell: Page): Promise<string[]> {
  const { windowId, state } = await snapshot(shell);
  const chordId = state.windows[windowId]!.activeChordId;
  const nodes = nodeList(state).filter((n) => n.chordId === chordId && n.section === 'pinned');
  const out: string[] = [];
  const walk = (parent: string | null) => {
    for (const n of nodes.filter((m) => m.parentId === parent).sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id < b.id ? -1 : 1))) {
      out.push(n.id);
      if (n.kind === 'folder' && !n.collapsed) walk(n.id);
    }
  };
  walk(null);
  return out;
}

/** The rows in the DOM: each one's ID and the slot it's drawn in. */
const drawn = (list: Locator) =>
  list.evaluate((ul, row) => {
    const top = ul.getBoundingClientRect().top - ul.scrollTop;
    return [...ul.querySelectorAll<HTMLElement>(':scope > [data-row]')].map((el) => ({ id: el.dataset['id']!, slot: Math.round((el.getBoundingClientRect().top - top) / row) }));
  }, ROW);

/** The focused row: its ID, which list it's in, and whether it shows inside that list's box. */
const focusedRow = (shell: Page) =>
  shell.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    const list = el?.closest<HTMLElement>('[role="tree"]');
    if (!el || !list) return null;
    const box = list.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    return { id: el.dataset['id'], tree: list.getAttribute('aria-label'), shows: r.top >= box.top - 1 && r.bottom <= box.bottom + 1 };
  });

const scrollTo = async (list: Locator, row: number) => {
  await list.evaluate((ul, top) => ul.scrollTo({ top }), row * ROW);
  await expect.poll(async () => (await drawn(list)).some((r) => r.slot === row)).toBe(true);
};

const mask = (list: Locator) => list.evaluate((ul) => getComputedStyle(ul).maskImage);

for (const appearance of ['light', 'dark'] as const) {
  test(`a long Pinned stops at half the pane and scrolls on its own, windowed, its lower edge fading while there's more (${appearance})`, async () => {
    const { app, shell } = await longPinned({ CHORD_APPEARANCE: appearance });
    try {
      const pinned = pinnedTree(shell);
      const today = todayTree(shell);
      const order = await pinnedOrder(shell);
      expect(order).toHaveLength(ROWS);
      /** Mounted rows sit in their slots, in the state's order, and only rows near the view are mounted. */
      const check = async (where: string) => {
        const rows = await drawn(pinned);
        expect(rows.length, `rows mounted, ${where}`).toBeLessThan(40);
        for (const r of rows) expect(order[r.slot], `a row drawn where it belongs, ${where}`).toBe(r.id);
      };

      // At most half the chord's pane; Today has the rest, its rows on screen.
      // The chord's pane: the first box around Pinned's (the tree around both lists has none of its own).
      const pane = await pinned.evaluate((ul) => {
        let el = ul.parentElement!.parentElement;
        while (el && getComputedStyle(el).display === 'contents') el = el.parentElement;
        return el!.getBoundingClientRect().height;
      });
      const box = (await pinned.boundingBox())!;
      expect(box.height).toBeLessThanOrEqual(pane / 2 + 1);
      expect(box.height).toBeGreaterThan(pane / 2 - ROW);
      // Whole rows, on the row grid: scrolled to either end, no row shows cut.
      expect(box.height % ROW).toBe(0);
      await expect(today.getByRole('treeitem').first()).toBeInViewport();
      expect((await today.boundingBox())!.height).toBeGreaterThan(4 * ROW);
      // The full height scrolls, so the scrollbar tells the truth.
      expect(await pinned.evaluate((ul) => ul.scrollHeight)).toBe(ROWS * ROW);
      await check('at the top');
      // At its cap it scrolls; more below, the lower edge fades.
      await expect(pinned).toHaveAttribute('data-capped');
      expect(await pinned.evaluate((ul) => getComputedStyle(ul).overflowY)).toBe('auto');
      await expect(pinned).toHaveAttribute('data-more');
      expect(await mask(pinned)).toMatch(/gradient/);
      await shell.screenshot({ path: resolve(capturesDir, `pinned-cap-${appearance}.png`) });

      await scrollTo(pinned, 120);
      await check('in the middle');
      // Rows unmounted above and below: still a tree a screen reader can read (DESIGN.md §10).
      expect(await audit(shell, `windowed Pinned (${appearance})`, { appearance, include: '[role="tree"][aria-label="Pinned"]' })).toEqual([]);

      // A wheel, the way a hand scrolls, to the end: its folders, and no fade past the last row.
      await shell.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let i = 0; i < 30; i++) await shell.mouse.wheel(0, 400);
      await expect.poll(async () => (await drawn(pinned)).some((r) => r.slot === ROWS - 1)).toBe(true);
      await expect(pinned.locator(`[data-row][data-id="${order.at(-1)}"]`)).toBeInViewport();
      await check('at the end');
      await expect(pinned).not.toHaveAttribute('data-more');
      expect(await mask(pinned)).toBe('none');
      // Whole rows: at the end, the first row on screen starts at Pinned's top edge.
      expect(await pinned.evaluate((ul, row) => ul.scrollTop % row, ROW)).toBe(0);
      // The pointer off the rows, so none shows hovered: onto the shell's own top bar (over the page, it's the
      // page's, and the shell never hears it leave).
      await shell.mouse.move(box.x + box.width + 400, 8);
      await expect(pinned.locator('[data-row]:hover')).toHaveCount(0);
      // Its hover background fades out (fade-fast) before the capture.
      await shell.waitForTimeout(400);
      await shell.screenshot({ path: resolve(capturesDir, `pinned-cap-end-${appearance}.png`) });
      // Today didn't move.
      expect(await today.evaluate((ul) => ul.scrollTop)).toBe(0);
    } finally {
      await app.close();
    }
  });
}

test('the keyboard walks a long Pinned: arrows cross its window and into Today, each row scrolled into view in its own list', async () => {
  const { app, shell } = await longPinned();
  try {
    const pinned = pinnedTree(shell);
    const today = todayTree(shell);
    const order = await pinnedOrder(shell);
    // From Today's first row, ↑ is Pinned's last: Pinned scrolls to its end to show it.
    await today.getByRole('treeitem').first().focus();
    await shell.keyboard.press('ArrowUp');
    await expect.poll(() => focusedRow(shell)).toEqual({ id: order.at(-1), tree: 'Pinned', shows: true });
    for (let i = 0; i < 40; i++) await shell.keyboard.press('ArrowUp');
    await expect.poll(() => focusedRow(shell)).toEqual({ id: order.at(-41), tree: 'Pinned', shows: true });

    // Scrolled away with the wheel, the focused row keeps the focus (it stays mounted), and ↓ brings it back.
    await scrollTo(pinned, 0);
    expect((await focusedRow(shell))?.id).toBe(order.at(-41));
    await shell.keyboard.press('ArrowDown');
    await expect.poll(() => focusedRow(shell)).toEqual({ id: order.at(-40), tree: 'Pinned', shows: true });

    // Home: Pinned's first row, at the top.
    await shell.keyboard.press('Home');
    await expect.poll(() => focusedRow(shell)).toEqual({ id: order[0], tree: 'Pinned', shows: true });
    expect(await pinned.evaluate((ul) => ul.scrollTop)).toBe(0);

    // Picked up with Space and moved down: it stays under the keyboard, mounted wherever Pinned scrolls.
    for (let i = 0; i < 20; i++) await shell.keyboard.press('ArrowDown');
    const picked = order[20]!;
    await expect.poll(() => focusedRow(shell)).toEqual({ id: picked, tree: 'Pinned', shows: true });
    await shell.keyboard.press('Space');
    await expect(shell.getByTestId('announcer')).toContainText('Picked up');
    await shell.keyboard.press('ArrowDown');
    await expect.poll(() => focusedRow(shell)).toEqual({ id: picked, tree: 'Pinned', shows: true });
    await pinned.evaluate((ul) => ul.scrollTo({ top: ul.scrollHeight }));
    await expect(pinned.locator(`[data-row][data-id="${picked}"]`)).toBeAttached();
    await shell.keyboard.press('Space');
    await expect(shell.getByTestId('announcer')).toContainText('Dropped');
    expect((await pinnedOrder(shell)).indexOf(picked)).toBe(21);
  } finally {
    await app.close();
  }
});

/** Picks a row up, carries it to (x, y) the way a hand does, and holds it there; `drop` lets go. */
async function carry(shell: Page, from: Locator, to: { x: number; y: number }) {
  const b = (await from.boundingBox())!;
  const x = b.x + b.width / 2;
  await shell.mouse.move(x, b.y + b.height / 2);
  await shell.mouse.down();
  await shell.mouse.move(x, b.y + b.height / 2 + 6, { steps: 4 });
  await shell.mouse.move(to.x, to.y, { steps: 12 });
}

/** Two animation frames in the shell: what a move set has been drawn. */
const frames = (shell: Page) => shell.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

// #503: a drop lands where the drag showed the row, even when the pointer's last move before letting go is the one that
// moved it (its place changed with no move after it). Carried down a pixel at a time until its place changes, then let
// go at once: before, the drop used the place from the move before (one row short).
test('let go right after the move that gave the row its place: it lands there, never one above (#503)', async () => {
  const { app, shell } = await longPinned();
  try {
    const pinned = pinnedTree(shell);
    const order = await pinnedOrder(shell);
    const id = order[1]!;
    const row = pinned.locator(`[data-row][data-id="${id}"]`).first();
    const b = (await row.boundingBox())!;
    const x = b.x + b.width / 2;
    let y = b.y + b.height / 2;
    await shell.mouse.move(x, y);
    await shell.mouse.down();
    await shell.mouse.move(x, y + 6, { steps: 4 });
    y += 6;
    // Down to just short of where the row would move past the one under it (a few rows down), a pixel at a time.
    const place = async () => Number(await row.getAttribute('aria-posinset'));
    let shown = await place();
    const start = shown;
    for (let i = 0; i < 6 * ROW && shown - start < 3; i++) {
      y += 1;
      await shell.mouse.move(x, y);
      await frames(shell);
      shown = await place();
    }
    expect(shown - start).toBeGreaterThanOrEqual(3);
    // That move gave it its place: let go now.
    await shell.mouse.up();
    await expect.poll(async () => (await pinnedOrder(shell)).indexOf(id)).toBe(shown - 1);
    await expect(row).toHaveAttribute('aria-posinset', String(shown));
  } finally {
    await app.close();
  }
});

// #508 r1 (Fable's B1, SF2): at the depth the drag shows, too. A folder's last tab carried left a pixel at a time, let go
// at each offset in turn: the parent it lands in is the one its indent showed when it was let go (an indent step is
// crossed within these offsets).
test('let go at any point of a sideways drag: it lands at the depth its indent showed (#508)', async () => {
  const { app, shell } = await longPinned();
  try {
    const pinned = pinnedTree(shell);
    const order = await pinnedOrder(shell);
    // The first folder (open) is after the 200 loose tabs; its last tab is the 20th after it.
    const folder = order[200]!;
    const id = order[220]!;
    const parentNow = async () => nodeOf((await snapshot(shell)).state, id)!.parentId;
    expect(await parentNow()).toBe(folder);
    const depths = new Set<string>();
    for (let k = 1; k <= 12; k++) {
      // Pinned draws only the rows near what shows: scrolled to the folder's end first.
      await pinned.evaluate((ul, top) => ul.scrollTo({ top }), 216 * ROW);
      const row = pinned.locator(`[data-row][data-id="${id}"]`).first();
      await expect(row).toBeVisible();
      const b = (await row.boundingBox())!;
      const y = b.y + b.height / 2;
      let x = b.x + b.width / 2;
      // On the row, and still a moment: after the scroll above, Chromium sends a mousemove of its own from where it
      // last saw the pointer, which mustn't land mid-drag.
      await shell.mouse.move(x, y);
      await shell.waitForTimeout(250);
      await frames(shell);
      await shell.mouse.down();
      // Past the 4 px that start a drag, then a pixel at a time.
      for (let i = 0; i < 4 + k; i++) {
        x -= 1;
        await shell.mouse.move(x, y);
        await frames(shell);
      }
      // The indent as drawn for the last move: dnd-kit takes a move at the next frame and React draws it at the one
      // after, so read until it holds across two more frames.
      const depthNow = () => row.evaluate((el) => (el as HTMLElement).style.getPropertyValue('--depth'));
      let shown = await depthNow();
      for (let settle = 0; settle < 10; settle++) {
        await frames(shell);
        const again = await depthNow();
        if (again === shown) break;
        shown = again;
      }
      depths.add(shown);
      await shell.mouse.up();
      await expect.poll(async () => ((await parentNow()) === null ? '0' : '1'), { message: `let go ${k} px past the start, its indent showed depth ${shown}` }).toBe(shown);
      // Back in its folder, last, for the next offset.
      await dispatch(shell, { t: 'node.move', nodeId: id, section: 'pinned', index: 19, parentId: folder });
      await expect.poll(parentNow).toBe(folder);
    }
    // The offsets crossed the step: both depths were shown.
    expect([...depths].sort()).toEqual(['0', '1']);
  } finally {
    await app.close();
  }
});

// #508 r1 (Fable's SF2): held at a long Pinned's bottom edge while it scrolls, then let go there without a move: it
// lands where it shows (on main, never: a projection from before the scroll's last move).
test('held at the edge while Pinned scrolls, then let go without a move: it lands where it shows (#508)', async () => {
  const { app, shell } = await longPinned();
  try {
    const pinned = pinnedTree(shell);
    const id = (await pinnedOrder(shell))[1]!;
    const box = (await pinned.boundingBox())!;
    await carry(shell, pinned.locator(`[data-row][data-id="${id}"]`), { x: box.x + box.width / 2, y: box.y + box.height - 4 });
    await expect.poll(() => pinned.evaluate((ul) => ul.scrollTop), { timeout: 15_000 }).toBeGreaterThan(60 * ROW);
    // At the release itself, read in the page as the pointer goes up: the list goes on scrolling while the row is held at
    // its edge, so a read before mouse.up() could be rows behind (#547: it landed 2-4 past it).
    const read = await releaseOf(pinned, id);
    await shell.mouse.up();
    const { shown, under, inView, top } = await read();
    expect(top, 'scrolled down as it was let go').toBeGreaterThan(60 * ROW);
    // A slow machine draws the place late, even out of view: under the pointer then (#699).
    const place = inView ? shown : under;
    await expect.poll(async () => (await pinnedOrder(shell)).indexOf(id) + 1, { message: `shown at ${shown}, the pointer over ${under}` }).toBe(place);
  } finally {
    await app.close();
  }
});

/** As the pointer next goes up: where the row shows (from 1), whether that's in view, the row under the pointer, and the list's scroll. */
async function releaseOf(list: Locator, id: string) {
  type Release = { shown: number; under: number; inView: boolean; top: number };
  await list.evaluate(
    (ul, { rowId, row }) => {
      const at = ul as HTMLElement & { release?: unknown };
      const read = (e: PointerEvent) => {
        const box = ul.getBoundingClientRect();
        const shown = Number(ul.querySelector(`[data-row][data-id="${rowId}"]`)?.getAttribute('aria-posinset'));
        const middle = (shown - 0.5) * row - ul.scrollTop;
        at.release = { shown, under: Math.floor((e.clientY - box.top + ul.scrollTop) / row) + 1, inView: middle >= 0 && middle <= box.height, top: ul.scrollTop };
      };
      window.addEventListener('pointerup', read, { capture: true, once: true });
    },
    { rowId: id, row: ROW },
  );
  return () => list.evaluate((ul) => (ul as HTMLElement & { release?: unknown }).release as Release);
}

// #699: on a slow computer the list scrolls on while the place drawn stands still, far out of view. Let go there, the row
// landed at that place, where nobody was looking (on 0.17.0, up to 158 rows from the pointer). It lands under the pointer.
for (const section of ['pinned', 'today'] as const)
  test(`held at the edge on a slow computer, its place out of view as it’s let go: it lands under the pointer, in view (${section}, #699)`, async () => {
    test.slow();
    const { app, shell } = await longPinned(section === 'today' ? { CHORD_PERF_TABS: '300' } : {});
    try {
      const list = section === 'pinned' ? pinnedTree(shell) : todayTree(shell);
      const order = async () => {
        if (section === 'pinned') return await pinnedOrder(shell);
        const { windowId, state } = await snapshot(shell);
        const chordId = state.windows[windowId]!.activeChordId;
        return nodeList(state).filter((n) => n.chordId === chordId && n.section === 'today').sort((a, b) => (a.rank < b.rank ? -1 : 1)).map((n) => n.id);
      };
      const id = (await order())[1]!;
      const row = list.locator(`[data-row][data-id="${id}"]`).first();
      const box = (await list.boundingBox())!;
      const cdp = await app.context().newCDPSession(shell);
      let rate = 16;
      await cdp.send('Emulation.setCPUThrottlingRate', { rate });
      await carry(shell, row, { x: box.x + box.width / 2, y: box.y + box.height - 4 });
      // Its place well out of view: rows above the first one showing. In case a fast machine's keeps up at 16×, slowed twice
      // as much again each 60 rows, before the list's end (never needed where this was written, so not seen to work).
      const behind = async () => {
        const { top, shown } = await list.evaluate((ul, { rowId, height }) => ({ top: ul.scrollTop / height, shown: Number(ul.querySelector(`[data-row][data-id="${rowId}"]`)?.getAttribute('aria-posinset')) }), { rowId: id, height: ROW });
        if (top - shown <= 10 && rate < 128 && top > 60 * (Math.log2(rate / 16) + 1)) await cdp.send('Emulation.setCPUThrottlingRate', { rate: (rate *= 2) });
        return top - shown;
      };
      await expect.poll(behind, { message: 'rows its place is above the first one showing', timeout: 60_000, intervals: [50] }).toBeGreaterThan(10);
      const read = await releaseOf(list, id);
      // From the release on, how far above the list's top edge the row is ever drawn, until dnd-kit is done with it.
      await list.evaluate((ul, rowId) => {
        const at = ul as HTMLElement & { above699?: number; done699?: boolean };
        at.above699 = 0;
        const sample = () => {
          const el = ul.querySelector(`[data-row][data-id="${rowId}"]:not([data-dnd-placeholder])`);
          if (el) at.above699 = Math.max(at.above699!, ul.getBoundingClientRect().top - el.getBoundingClientRect().top);
          if (ul.querySelector('[data-dnd-dragging], [data-dnd-dropping], [data-dnd-placeholder]')) requestAnimationFrame(sample);
          else at.done699 = true;
        };
        window.addEventListener('pointerup', () => requestAnimationFrame(sample), { capture: true, once: true });
      }, id);
      await shell.mouse.up();
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      const { shown, under, inView, top } = await read();
      expect(inView, `its place (${shown}) out of view, the pointer over ${under}`).toBe(false);
      await expect.poll(async () => (await order()).indexOf(id) + 1).toBe(under);
      // Drawn there too, where the person is looking: it doesn't fly off to the place left behind first, and the list stays.
      await expect(row).toHaveAttribute('aria-posinset', String(under));
      await expect.poll(() => list.evaluate((ul) => (ul as HTMLElement & { done699?: boolean }).done699)).toBe(true);
      await frames(shell);
      await frames(shell);
      expect(await list.evaluate((ul) => (ul as HTMLElement & { above699?: number }).above699), 'px above the list it was drawn').toBe(0);
      // And once Chromium's scroll anchoring is back on, when it made up for all of it: a row's slip, half a second on.
      await expect.poll(() => list.evaluate((ul) => (ul as HTMLElement).style.overflowAnchor)).toBe('');
      await frames(shell);
      await frames(shell);
      expect(Math.abs((await list.evaluate((ul) => ul.scrollTop)) - top), 'px the list scrolled after the drop').toBeLessThan(2);
      await expect(row).toBeInViewport();
    } finally {
      await app.close();
    }
  });

// #555: let go after Pinned scrolled far down, it stays where it was, the dropped row in view. On main, a frame drew the old
// order (the drop's let go of before the state with the move was drawn): the row back near the top, and Pinned's scroll
// anchoring followed it there (to 0 from rows down, in about 1 drop of 4 under --slow).
test('held at the edge while Pinned scrolls, then let go: Pinned keeps its scroll, and the row is drawn where the state has it (#555)', async () => {
  const { app, shell } = await longPinned();
  try {
    const pinned = pinnedTree(shell);
    const id = (await pinnedOrder(shell))[1]!;
    const box = (await pinned.boundingBox())!;
    await carry(shell, pinned.locator(`[data-row][data-id="${id}"]`), { x: box.x + box.width / 2, y: box.y + box.height - 4 });
    await expect.poll(() => pinned.evaluate((ul) => ul.scrollTop), { timeout: 15_000 }).toBeGreaterThan(60 * ROW);
    // From the release on, the lowest scroll each frame, for 3 s (a jump lasts: it's to 0 and stays there).
    await pinned.evaluate((ul) => {
      const at = ul as HTMLElement & { lowest555?: number; atRelease555?: number };
      window.addEventListener(
        'pointerup',
        () => {
          at.atRelease555 = ul.scrollTop;
          at.lowest555 = ul.scrollTop;
          const until = performance.now() + 3_000;
          const sample = () => {
            at.lowest555 = Math.min(at.lowest555!, ul.scrollTop);
            if (performance.now() < until) requestAnimationFrame(sample);
          };
          requestAnimationFrame(sample);
        },
        { capture: true, once: true },
      );
    });
    await shell.mouse.up();
    await shell.waitForTimeout(3_300);
    const { atRelease, lowest } = await pinned.evaluate((ul) => {
      const at = ul as HTMLElement & { lowest555?: number; atRelease555?: number };
      return { atRelease: at.atRelease555 ?? Number.NaN, lowest: at.lowest555 ?? Number.NaN };
    });
    expect(atRelease, 'scrolled down as it was let go').toBeGreaterThan(60 * ROW);
    // Settling may move it a row or two (the row's own landing); never back up the list.
    expect(lowest, `Pinned's lowest scroll after the drop (it was ${atRelease})`).toBeGreaterThan(atRelease - 3 * ROW);
    // Drawn where the state has it (round 1 of #570, SF2: a reorder dnd-kit reported after the drop left it drawn rows
    // from there, for good).
    const row = pinned.locator(`[data-row][data-id="${id}"]`).first();
    expect(Number(await row.getAttribute('aria-posinset')), 'drawn where the state has it').toBe((await pinnedOrder(shell)).indexOf(id) + 1);
  } finally {
    await app.close();
  }
});

// Round 1 of #570 (Fable's SF1): an open folder dragged up a place and back, then let go where it was: main makes no change
// for that, so no state comes to draw; the drag's order (which drew it closed) is let go of at once, never a second on.
test('an open folder dropped back where it was opens again at once (#570)', async () => {
  const { app, shell } = await longPinned();
  try {
    const pinned = pinnedTree(shell);
    const order = await pinnedOrder(shell);
    const folder = order[200]!;
    const child = order[201]!;
    // The folder in the middle of what Pinned shows, wherever its edge is: at a fixed 192 rows down, it sat at the list's
    // bottom on macOS (a shorter Pinned), under the divider to Today, which took the press (#570 CI, measured).
    await pinned.evaluate((ul, [at, row]) => ul.scrollTo({ top: at * row - (ul.clientHeight - row) / 2 }), [200, ROW] as const);
    const row = pinned.locator(`[data-row][data-id="${folder}"]`).first();
    await expect(row).toBeVisible();
    await expect(pinned.locator(`[data-row][data-id="${child}"]`).first()).toBeVisible();
    const b = (await row.boundingBox())!;
    const x = b.x + b.width / 2;
    let y = b.y + b.height / 2;
    // The press lands on the folder's own row, nothing over it.
    expect(await shell.evaluate(([px, py, id]) => document.elementFromPoint(px, py)?.closest('[data-row]')?.getAttribute('data-id') === id, [x, y, folder] as const), 'the folder’s row under the pointer').toBe(true);
    await shell.mouse.move(x, y);
    await shell.waitForTimeout(250);
    await frames(shell);
    await shell.mouse.down();
    await shell.mouse.move(x, y - 6, { steps: 4 });
    y -= 6;
    const place = async () => Number(await row.getAttribute('aria-posinset'));
    const start = await place();
    let shown = start;
    for (let i = 0; i < 3 * ROW && shown === start; i++) {
      y -= 1;
      await shell.mouse.move(x, y);
      await frames(shell);
      shown = await place();
    }
    expect(shown, 'moved up one').toBe(start - 1);
    for (let i = 0; i < 4 * ROW && shown !== start; i++) {
      y += 1;
      await shell.mouse.move(x, y);
      await frames(shell);
      shown = await place();
    }
    expect(shown, 'back at its place').toBe(start);
    await frames(shell);
    await pinned.evaluate((ul, c) => {
      const at = window as unknown as { opened570: number | null };
      at.opened570 = null;
      window.addEventListener(
        'pointerup',
        () => {
          const t0 = performance.now();
          const sample = () => {
            if (ul.querySelector(`[data-row][data-id="${c}"]`)) at.opened570 = Math.round(performance.now() - t0);
            else if (performance.now() < t0 + 3_000) requestAnimationFrame(sample);
          };
          requestAnimationFrame(sample);
        },
        { capture: true, once: true },
      );
    }, child);
    await shell.mouse.up();
    await expect.poll(() => shell.evaluate(() => (window as unknown as { opened570: number | null }).opened570), { timeout: 4_000 }).not.toBeNull();
    const opened = await shell.evaluate(() => (window as unknown as { opened570: number | null }).opened570);
    // Well under the 1 s backstop, with room for a loaded runner (291 ms seen under load: #570 r1, Opus's S1).
    expect(opened, 'ms from the drop until its first child is drawn again').toBeLessThan(600);
    expect((await pinnedOrder(shell)).indexOf(folder)).toBe(200);
  } finally {
    await app.close();
  }
});

test('a drag past the edge of a long Pinned scrolls it, and the row lands among rows that weren’t mounted when it began', async () => {
  const { app, shell } = await longPinned();
  try {
    const pinned = pinnedTree(shell);
    const mountedAtStart = new Set((await drawn(pinned)).map((r) => r.slot));
    const order = await pinnedOrder(shell);
    const id = order[1]!;
    const box = (await pinned.boundingBox())!;
    const x = box.x + box.width / 2;
    // Held at Pinned's bottom edge: it scrolls, and the rows coming into view mount.
    await carry(shell, pinned.locator(`[data-row][data-id="${id}"]`), { x, y: box.y + box.height - 4 });
    await expect.poll(() => pinned.evaluate((ul) => ul.scrollTop), { timeout: 15_000 }).toBeGreaterThan(60 * ROW);
    // Back into the list, where it stops scrolling, over rows that weren't there when it was picked up.
    await shell.mouse.move(x, box.y + box.height / 2, { steps: 8 });
    await shell.waitForTimeout(300);
    await shell.mouse.move(x, box.y + box.height / 2 + 2, { steps: 2 });
    await shell.waitForTimeout(300);
    // Where it has made room for itself (its siblings are all loose tabs up here): its place among them.
    const landing = Number(await pinned.locator(`[data-row][data-id="${id}"]`).first().getAttribute('aria-posinset'));
    expect(landing).toBeGreaterThan(60);
    expect(mountedAtStart.has(landing - 1), 'it lands where no row was mounted when the drag began').toBe(false);
    await shell.mouse.up();
    // Main has it there, and the list doesn't jump back on the way.
    await expect.poll(async () => (await pinnedOrder(shell)).indexOf(id)).toBe(landing - 1);
    await expect(pinned.locator('[data-dnd-placeholder]')).toHaveCount(0);
    await expect(pinned.locator(`[data-row][data-id="${id}"]`)).toHaveAttribute('aria-posinset', String(landing));
  } finally {
    await app.close();
  }
});

test('drags across a long Pinned’s scrolled edge: from Today into a folder at its end, and from deep in Pinned to Today', async () => {
  const { app, shell } = await longPinned();
  try {
    const pinned = pinnedTree(shell);
    const today = todayTree(shell);
    const node = async (id: string) => nodeOf((await snapshot(shell)).state, id)!;

    // Pinned scrolled to its end, where its last folder is open: a Today tab dropped on one of that folder's tabs joins it.
    await pinned.evaluate((ul) => ul.scrollTo({ top: ul.scrollHeight }));
    const order = await pinnedOrder(shell);
    const into = order.at(-5)!;
    const folder = (await node(into)).parentId!;
    expect((await node(folder)).kind).toBe('folder');
    const target = pinned.locator(`[data-row][data-id="${into}"]`);
    await expect(target).toBeInViewport();
    const moving = (await today.locator('[data-row="tab"]').nth(2).getAttribute('data-id'))!;
    const t = (await target.boundingBox())!;
    await carry(shell, today.locator(`[data-row][data-id="${moving}"]`), { x: t.x + t.width / 2, y: t.y + t.height / 2 - 4 });
    await shell.waitForTimeout(300);
    await shell.mouse.move(t.x + t.width / 2 + 1, t.y + t.height / 2 - 4, { steps: 2 });
    await shell.mouse.up();
    await expect.poll(async () => {
      const n = await node(moving);
      return [n.section, n.parentId];
    }).toEqual(['pinned', folder]);
    await expect(pinned.locator(`[data-row][data-id="${moving}"]`)).toHaveAttribute('data-parent', folder);

    // From the middle of Pinned (rows never mounted at the start) onto Today: it's unpinned there.
    await scrollTo(pinned, 100);
    const out = (await pinnedOrder(shell))[102]!;
    const onto = today.locator('[data-row="tab"]').nth(3);
    const o = (await onto.boundingBox())!;
    await carry(shell, pinned.locator(`[data-row][data-id="${out}"]`), { x: o.x + o.width / 2, y: o.y + 6 });
    await shell.waitForTimeout(300);
    await shell.mouse.move(o.x + o.width / 2 + 1, o.y + 6, { steps: 2 });
    await shell.mouse.up();
    await expect.poll(async () => (await node(out)).section).toBe('today');
    await expect(today.locator(`[data-row][data-id="${out}"]`)).toBeVisible();
  } finally {
    await app.close();
  }
});

test('each chord keeps where its Pinned and Today were scrolled, and reduce transparency gives the fade a hard edge', async () => {
  const { app, shell } = await longPinned();
  try {
    const pinned = pinnedTree(shell);
    const today = todayTree(shell);
    await scrollTo(pinned, 150);
    // Once the list has heard of it, a frame later: that's when it's remembered (useListWindow.ts).
    await today.evaluate((ul, top) => new Promise<void>((heard) => (ul.addEventListener('scroll', () => heard(), { once: true }), ul.scrollTo({ top }))), 3 * ROW);
    const before = { pinned: await pinned.evaluate((ul) => ul.scrollTop), today: await today.evaluate((ul) => ul.scrollTop) };
    expect(before.today).toBeGreaterThan(0);

    const { windowId, state } = await snapshot(shell);
    const home = state.windows[windowId]!.activeChordId;
    await dispatch(shell, { t: 'chord.create', windowId, name: 'Work', icon: 'briefcase', theme: { stops: [{ l: 0.72, c: 0.1, h: 200 }], grain: 0.2, appearance: 'light' } });
    await expect(pinnedTree(shell)).toHaveCount(0);
    await dispatch(shell, { t: 'chord.activate', windowId, chordId: home });
    await expect.poll(async () => ({ pinned: await pinned.evaluate((ul) => ul.scrollTop), today: await today.evaluate((ul) => ul.scrollTop) })).toEqual(before);
    // Back where it was, with the rows there mounted and in their places.
    const order = await pinnedOrder(shell);
    const rows = await drawn(pinned);
    expect(rows.some((r) => r.slot === 150)).toBe(true);
    for (const r of rows) expect(order[r.slot]).toBe(r.id);

    // Reduce transparency: no fade, a hard edge.
    await expect.poll(() => mask(pinned)).toMatch(/gradient/);
    await setReducedTransparency(app, shell, true);
    await expect.poll(() => mask(pinned)).toBe('none');
    await setReducedTransparency(app, shell, false);
    await expect.poll(() => mask(pinned)).toMatch(/gradient/);
  } finally {
    await app.close();
  }
});

test('a short Pinned is as it was: as tall as its rows, nothing to scroll, no fade', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/`, CHORD_PERF_TABS: '20', CHORD_PERF_PINNED: '4' });
  try {
    const shell = await pageWhere(app, isShell);
    const pinned = pinnedTree(shell);
    await expect(pinned.getByRole('treeitem')).toHaveCount(4, { timeout: 20_000 });
    expect(await pinned.evaluate((ul) => [ul.clientHeight, ul.scrollHeight, ul.scrollTop])).toEqual([4 * ROW, 4 * ROW, 0]);
    await expect(pinned).not.toHaveAttribute('data-more');
    expect(await mask(pinned)).toBe('none');
    // Nothing clipped: the active pill gliding in from Today, a lifted row's shadow, a landing's overshoot.
    await expect(pinned).not.toHaveAttribute('data-capped');
    expect(await pinned.evaluate((ul) => [getComputedStyle(ul).overflowY, getComputedStyle(ul.nextElementSibling!).overflowY])).toEqual(['visible', 'visible']);
    // Today starts right under it, past the divider and New tab, as before.
    const gap = (await todayTree(shell).boundingBox())!.y - ((await pinned.boundingBox())!.y + 4 * ROW);
    expect(gap).toBeGreaterThan(0);
    expect(gap).toBeLessThan(3 * ROW);
  } finally {
    await app.close();
  }
});

test('the tab on screen shows in a long Pinned: switched to from out of view, or just pinned at its end; a click doesn’t scroll it', async () => {
  const { app, shell } = await longPinned();
  try {
    const pinned = pinnedTree(shell);
    const today = todayTree(shell);
    const { windowId } = await snapshot(shell);
    const order = await pinnedOrder(shell);
    const row = (id: string) => pinned.locator(`[data-row][data-id="${id}"]`);

    // Switched to as the command bar or Ctrl+Tab does: Pinned scrolls to it.
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: order[150] });
    await expect(row(order[150]!)).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => row(order[150]!).evaluate((el) => {
      const box = el.closest('ul')!.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
    })).toBe(true);

    // A click on a row that shows doesn't scroll Pinned.
    const visible = (await drawn(pinned)).find((r) => r.slot === 148)!.id;
    const before = await pinned.evaluate((ul) => ul.scrollTop);
    await row(visible).click();
    await expect(row(visible)).toHaveAttribute('aria-selected', 'true');
    await shell.waitForTimeout(200);
    expect(await pinned.evaluate((ul) => ul.scrollTop)).toBe(before);

    // A Today tab pinned with its key lands at Pinned's end, scrolled into view.
    await pinned.evaluate((ul) => ul.scrollTo({ top: 0 }));
    const tab = (await today.locator('[data-row="tab"]').nth(2).getAttribute('data-id'))!;
    await today.locator(`[data-row][data-id="${tab}"]`).click();
    await runAction(shell, 'tab.pin');
    await expect(row(tab)).toBeAttached();
    await expect.poll(() => row(tab).evaluate((el) => {
      const box = el.closest('ul')!.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
    })).toBe(true);
  } finally {
    await app.close();
  }
});

test('a row leaving a scrolled long Pinned goes out where it was, inside Pinned: with motion, reduced motion, and tab moves off', async () => {
  const { app, shell } = await longPinned();
  try {
    const pinned = pinnedTree(shell);
    const box = (await pinned.boundingBox())!;
    // Rows drawn leaving Pinned, from now on: where each started.
    const watch = () =>
      shell.evaluate(() => {
        const seen: { top: number; bottom: number }[] = [];
        (window as unknown as { exits: typeof seen }).exits = seen;
        new MutationObserver((records) => {
          for (const r of records)
            for (const n of r.addedNodes)
              if (n instanceof HTMLElement && n.matches('[data-exit]')) {
                const b = n.getBoundingClientRect();
                seen.push({ top: b.top, bottom: b.bottom });
              }
        }).observe(document.body, { childList: true, subtree: true });
      });
    const seen = () => shell.evaluate(() => (window as unknown as { exits: { top: number; bottom: number }[] }).exits);
    /** Unpins the row at `slot` (scrolled to the middle first), the way its menu does. */
    const unpin = async (slot: number) => {
      await scrollTo(pinned, 100);
      const id = (await drawn(pinned)).find((r) => r.slot === slot)!.id;
      await watch();
      await dispatch(shell, { t: 'node.move', nodeId: id, section: 'today', index: 0 });
      await expect(pinned.locator(`[data-row][data-id="${id}"]`)).toHaveCount(0);
      await shell.waitForTimeout(400);
      return seen();
    };
    // The leaving layer is clipped to Pinned at its cap: nothing draws over the divider.
    expect(await pinned.evaluate((ul) => getComputedStyle(ul.nextElementSibling!).overflowY)).toBe('hidden');

    await setReducedMotion(app, shell, false);
    await shell.emulateMedia({ reducedMotion: 'no-preference' });
    const moving = await unpin(103);
    expect(moving).toHaveLength(1);
    // Where it was: its slot, less how far Pinned is scrolled.
    expect(Math.abs(moving[0]!.top - (box.y + (103 - 100) * ROW))).toBeLessThanOrEqual(2);
    expect(moving[0]!.bottom).toBeLessThanOrEqual(box.y + box.height + 1);

    await setReducedMotion(app, shell, true);
    await shell.emulateMedia({ reducedMotion: 'reduce' });
    expect(await unpin(104), 'reduced motion: it goes at once').toEqual([]);

    await setReducedMotion(app, shell, false);
    await shell.emulateMedia({ reducedMotion: 'no-preference' });
    await runAction(shell, 'app.settings');
    const settings = await pageWhere(app, isSettings);
    await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Motion' }).click();
    const tabMoves = settings.getByRole('switch', { name: 'Animate tab moves' });
    await tabMoves.click();
    await expect(tabMoves).toHaveAttribute('aria-checked', 'false');
    await expect.poll(() => shell.evaluate(() => document.documentElement.dataset['motionOff'])).toContain('tabMoves');
    expect(await unpin(105), 'tab moves off: nothing animates').toEqual([]);
  } finally {
    await app.close();
  }
});

test('a Pinned reaching its cap scrolls from the frame it does: no frame spills over Today, and a tab pinned there shows', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/`, CHORD_PERF_TABS: '30', CHORD_PERF_PINNED: '2' });
  try {
    const shell = await pageWhere(app, isShell);
    const pinned = pinnedTree(shell);
    const today = todayTree(shell);
    await expect(pinned.getByRole('treeitem')).toHaveCount(2, { timeout: 20_000 });
    await setReducedTransparency(app, shell, false);
    // How many rows fit under the cap: half the chord's pane.
    const fit = await pinned.evaluate((ul, row) => {
      let el = ul.parentElement!.parentElement;
      while (el && getComputedStyle(el).display === 'contents') el = el.parentElement;
      return Math.floor(el!.getBoundingClientRect().height / 2 / row);
    }, ROW);
    const { windowId } = await snapshot(shell);
    const todayIds = () => today.locator('[data-row="tab"]').evaluateAll((els) => els.map((el) => el.getAttribute('data-id')!));
    // Pinned filled to its cap, from elsewhere (as another window or a drop would): it fits, nothing scrolls.
    for (const id of (await todayIds()).slice(1, fit - 1)) await dispatch(shell, { t: 'node.move', nodeId: id, section: 'pinned', index: 0, parentId: null });
    await expect(pinned.getByRole('treeitem')).toHaveCount(fit);
    await expect(pinned).not.toHaveAttribute('data-capped');

    /** From now on, every frame: whether Pinned's rows are taller than it while it doesn't scroll (spilling over Today). */
    const watchSpill = () =>
      pinned.evaluate((ul) => {
        const probe = { spilled: 0, frames: 0 };
        (window as unknown as { spill: typeof probe }).spill = probe;
        // Laid-out heights, not transforms: a row sliding into place isn't a spill.
        const spills = () => {
          const rows = [...ul.children].reduce((sum, li) => sum + (li as HTMLElement).offsetHeight, 0);
          return ul.isConnected && rows > ul.clientHeight + 1 && getComputedStyle(ul).overflowY === 'visible';
        };
        // As each frame is about to be painted: a ResizeObserver reports after layout, before paint (rows reaching
        // the cap resize the list), as does a frame's first callback after the shell's own.
        const observer = new ResizeObserver(() => {
          if (spills()) probe.spilled++;
        });
        observer.observe(ul);
        const step = () => {
          probe.frames++;
          if (spills()) probe.spilled++;
          if (probe.frames < 60) requestAnimationFrame(step);
          else observer.disconnect();
        };
        requestAnimationFrame(step);
      });
    const spilled = () => shell.evaluate(() => (window as unknown as { spill: { spilled: number; frames: number } }).spill);

    // One more from elsewhere: it scrolls from the first frame its rows don't fit.
    await watchSpill();
    await dispatch(shell, { t: 'node.move', nodeId: (await todayIds())[1], section: 'pinned', index: 0, parentId: null });
    await expect(pinned).toHaveAttribute('data-capped');
    await expect.poll(async () => (await spilled()).frames).toBe(60);
    expect((await spilled()).spilled, 'no frame spills over Today').toBe(0);

    // Back under the cap, then the tab on screen pinned with its key, past it: it lands at the end, in view.
    const last = await pinned.locator('[data-row]').first().getAttribute('data-id');
    await dispatch(shell, { t: 'node.move', nodeId: last, section: 'today', index: 0 });
    await expect(pinned).not.toHaveAttribute('data-capped');
    const tab = (await todayIds())[3]!;
    await dispatch(shell, { t: 'tab.activate', windowId, nodeId: tab });
    await expect(today.locator(`[data-row][data-id="${tab}"]`)).toHaveAttribute('aria-selected', 'true');
    await watchSpill();
    await runAction(shell, 'tab.pin');
    const row = pinned.locator(`[data-row][data-id="${tab}"]`);
    await expect(row).toBeAttached();
    await expect(pinned).toHaveAttribute('data-capped');
    await expect.poll(() => row.evaluate((el) => {
      const box = el.closest('ul')!.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
    })).toBe(true);
    await expect.poll(async () => (await spilled()).frames).toBe(60);
    expect((await spilled()).spilled, 'no frame spills over Today').toBe(0);
  } finally {
    await app.close();
  }
});
