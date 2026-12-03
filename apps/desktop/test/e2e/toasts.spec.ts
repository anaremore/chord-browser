/**
 * The toast deck (DESIGN.md §6.5): up to three toasts stack like a deck,
 * older ones 6 px higher and smaller behind the newest, and fan out while
 * the stack is hovered or has focus, so every toast's button can be reached. And each toast at the sidebar's widths and
 * the interface's sizes: its message has the room there is, its buttons together beside it or under it (#827).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { closeSettings, dispatch, isSettings, pageWhere, runAction, where } from './a11y-kit';
import { layoutFindings } from './layout-kit';
import { failOnMainErrors, watchForMainErrors } from './main-errors';

failOnMainErrors();

const appDir = resolve(import.meta.dirname, '../..');

async function launch(): Promise<ElectronApplication> {
  const env: Record<string, string> = { ...(process.env as Record<string, string>), CHORD_USER_DATA: mkdtempSync(join(tmpdir(), 'chord-e2e-')), CHORD_HOME_URL: 'about:blank' };
  delete env['ELECTRON_RUN_AS_NODE'];
  return watchForMainErrors(await electron.launch({ args: [appDir, '--no-first-run'], env, cwd: appDir, chromiumSandbox: true }));
}

async function shellOf(app: ElectronApplication): Promise<Page> {
  const isShell = (url: string) => url.startsWith('chord://shell') || url.includes('/shell/index.html');
  await expect.poll(() => app.windows().some((p) => isShell(p.url())), { timeout: 20_000 }).toBe(true);
  return app.windows().find((p) => isShell(p.url()))!;
}

/** A toast, its buttons by their labels: they do nothing. */
interface Shown {
  id: string;
  message: string;
  secondary?: string;
  /** Undo when not given; null for none. */
  action?: string | null;
  also?: { message: string; action: string };
}

/** What main sends the shell for a toast (window.ts `toast`). */
const show = (app: ElectronApplication, { id, message, secondary, action = 'Undo', also }: Shown) =>
  app.evaluate(({ webContents }, { id, message, secondary, action, also }) => {
    const shell = webContents.getAllWebContents().find((c) => c.getURL().startsWith('chord://shell') || c.getURL().includes('/shell/index.html'))!;
    const button = (label: string) => ({ label, command: { t: 'chord.select', chordId: 'none' } });
    shell.send('toast:show', { id, message, ...(secondary && { secondary: button(secondary) }), ...(action && { action: button(action) }), ...(also && { also: { message: also.message, action: button(also.action) } }) });
  }, { id, message, secondary, action, also });

/** Each toast's box in the shell, newest first; its bottom is what shows of it, after its clip. */
const boxes = (shell: Page) =>
  shell.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[aria-label="Notifications"] [role="group"]')].map((el) => {
      const r = el.getBoundingClientRect();
      const clip = Number(/inset\(0(?:px)? 0(?:px)? ([\d.]+)px/.exec(el.style.clipPath)?.[1] ?? 0);
      return { top: r.top, bottom: r.top + (el.offsetHeight - clip) * (r.width / el.offsetWidth), width: r.width };
    }),
  );

/** Tucked in: each older toast's top shows 6 px above the one in front, narrower, and never below it. */
const tucked = async (shell: Page) => {
  const [front, second, third] = await boxes(shell);
  if (!front || !second || !third) return 'missing';
  const ok =
    Math.abs(front.top - second.top - 6) <= 1 &&
    Math.abs(second.top - third.top - 6) <= 1 &&
    second.bottom <= front.bottom + 0.5 &&
    third.width < second.width &&
    second.width < front.width;
  return ok ? 'deck' : JSON.stringify({ front, second, third });
};

/** Fanned out: none overlapping. */
const apart = async (shell: Page) => {
  const [front, second, third] = await boxes(shell);
  if (!front || !second || !third) return 'missing';
  return second.bottom <= front.top - 7 && third.bottom <= second.top - 7 ? 'apart' : JSON.stringify({ front, second, third });
};

test('three toasts stack like a deck, and fan out on hover and on focus', async () => {
  const app = await launch();
  try {
    const shell = await shellOf(app);
    await expect(shell.getByRole('treeitem').first()).toBeVisible();
    for (const [id, message] of [
      ['one', 'Closed 3 tabs'],
      ['two', 'Moved “Release notes” to Work'],
      ['three', 'Archived 12 tabs'],
    ] as const)
      await show(app, { id, message });
    const stack = shell.getByRole('region', { name: 'Notifications' });
    await expect(stack.getByRole('group')).toHaveCount(3);
    // Move the pointer away from the stack, so it's tucked in.
    await shell.mouse.move(1, 1);

    await expect.poll(() => tucked(shell)).toBe('deck');
    // Only the front one's words show.
    await expect(stack.getByRole('group', { name: 'Closed 3 tabs' }).getByText('Closed 3 tabs')).toHaveCSS('opacity', '0');

    // Hovered: fanned out, none overlapping, and the oldest's Undo is the one a click would reach.
    await stack.hover({ position: { x: 40, y: 4 } });
    await expect.poll(() => apart(shell)).toBe('apart');
    const oldestUndo = stack.getByRole('group', { name: 'Closed 3 tabs' }).getByRole('button', { name: 'Undo' });
    await oldestUndo.click({ trial: true });

    // The keyboard gets the same: focus inside the stack fans it out.
    await shell.mouse.move(1, 1);
    await expect.poll(() => tucked(shell)).toBe('deck');
    await oldestUndo.focus();
    await expect.poll(() => apart(shell)).toBe('apart');

    // A click on a toast itself, not its button, dismisses just that one.
    await stack.getByRole('group', { name: 'Moved “Release notes” to Work' }).getByText('Moved “Release notes” to Work').click();
    await expect(stack.getByRole('group')).toHaveCount(2);
    await expect(stack.getByRole('group', { name: 'Moved “Release notes” to Work' })).toHaveCount(0);
  } finally {
    await app.close();
  }
});

/** The toasts Chord has, by their shape: the longest of each, and what a name can do to one. */
const TOASTS: Omit<Shown, 'id'>[] = [
  { message: 'Screenshot copied', secondary: 'Ask about it', action: 'Save' },
  { message: 'Screenshot taken, but couldn’t be copied', secondary: 'Ask about it', action: 'Save' },
  { message: 'Claude Code finished. Keep these tabs?', secondary: 'Close all', action: 'Keep' },
  { message: 'Closed 3 tabs' },
  { message: 'Deleted folder “Garden plans”' },
  { message: 'Chord 0.19.0 is ready', action: 'Restart to update' },
  { message: 'Moved to Work', also: { message: 'Always open news.test here?', action: 'Always' } },
  { message: 'Moved to Work (sign-ins differ, so it reloaded and is no longer shared)', also: { message: 'Always open a-rather-long-host-name.example.test here?', action: 'Always' } },
  { message: 'Chord loaded this page again. Part of it went away while it was asking you something.', action: null },
  { message: 'Deleted “Donaudampfschifffahrtsgesellschaftskapitänsmützenabzeichen”' },
];

/** What's wrong with the toast on screen, measured: an empty list when nothing is. */
const wrong = (shell: Page) =>
  shell.evaluate(() => {
    const out: string[] = [];
    const card = document.querySelector<HTMLElement>('[aria-label="Notifications"] [role="group"]')!;
    const inner = (el: Element) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return { left: r.left + parseFloat(s.paddingLeft), right: r.right - parseFloat(s.paddingRight) };
    };
    const texts = [...card.querySelectorAll('span')].filter((el) => !el.querySelector('button'));
    for (const text of texts) {
      const node = text.firstChild as Text;
      const line = text.parentElement!;
      const room = inner(line);
      const buttons = [...line.querySelectorAll('button')].map((b) => b.getBoundingClientRect());
      const rects = (from: number, to: number) => {
        const range = document.createRange();
        range.setStart(node, from);
        range.setEnd(node, to);
        return [...range.getClientRects()].filter((r) => r.width > 0);
      };
      const lines = new Set(rects(0, node.length).map((r) => Math.round(r.top))).size;
      // Its width on one line, and its words' (as they're broken: at a hyphen too).
      const measure = (words: string) => {
        const probe = document.createElement('span');
        probe.style.cssText = 'position: absolute; white-space: pre; font: inherit; visibility: hidden';
        probe.textContent = words;
        line.append(probe);
        const { width } = probe.getBoundingClientRect();
        probe.remove();
        return width;
      };
      for (const word of node.data.matchAll(/[^\s-]+-?/g)) {
        const parts = new Set(rects(word.index, word.index + word[0].length).map((r) => Math.round(r.top))).size;
        if (parts > 1 && measure(word[0]) < room.right - room.left - 1) out.push(`“${word[0]}” is broken`);
      }
      if (buttons.length === 0) continue;
      const words = Math.max(...rects(0, node.length).map((r) => r.bottom));
      const gap = parseFloat(getComputedStyle(line).columnGap);
      const first = Math.min(...buttons.map((b) => b.left));
      const last = Math.max(...buttons.map((b) => b.right));
      if (new Set(buttons.map((b) => Math.round(b.top))).size > 1) out.push('its buttons are apart');
      if (Math.abs(last - room.right) > 1) out.push('its buttons aren’t at the end');
      const spare = room.right - room.left - (last - first) - gap - measure(node.data);
      const under = buttons[0]!.top >= words - 1;
      if (spare > 1 && (under || lines > 1)) out.push(`“${node.data}” fits beside its buttons, and isn’t`);
      if (spare < -1 && !under) out.push(`“${node.data}” doesn’t fit beside its buttons, and they aren’t under it`);
    }
    return out;
  });

test('each toast’s message has its room, with its buttons beside it or under it, at any width and size (#827)', async () => {
  test.setTimeout(180_000);
  const app = await launch();
  try {
    const shell = await shellOf(app);
    await expect(shell.getByRole('treeitem').first()).toBeVisible();
    const { windowId } = await where(shell);
    const stack = shell.getByRole('region', { name: 'Notifications' });
    const usual = await shell.evaluate(() => devicePixelRatio);
    for (const size of [1, 1.5]) {
      await runAction(shell, 'app.settings');
      const settings = await pageWhere(app, isSettings);
      await settings.evaluate((s) => (window as unknown as { chord: { settings: { set(s: unknown): Promise<void> } } }).chord.settings.set({ uiScale: s }), size);
      await closeSettings(app);
      await expect.poll(() => shell.evaluate(() => devicePixelRatio)).toBeCloseTo(usual * size, 2);
      for (const width of [200, 248]) {
        await dispatch(shell, { t: 'window.sidebarWidth', windowId, width });
        await expect.poll(() => shell.evaluate(() => Math.round(document.querySelector('nav[aria-label="Sidebar"]')!.getBoundingClientRect().width))).toBe(width);
        for (const [i, toast] of TOASTS.entries()) {
          const what = `${toast.message} at ${width} px, ${size * 100}%`;
          await show(app, { id: `${size}-${width}-${i}`, ...toast });
          const card = stack.getByRole('group');
          await expect(card, what).toHaveCount(1);
          expect.soft(await wrong(shell), what).toEqual([]);
          if (toast.message === 'Closed 3 tabs') expect.soft(await card.evaluate((el: HTMLElement) => el.offsetHeight), `${what}: a row's height`).toBe(32);
          expect.soft((await layoutFindings(shell, '[aria-label="Notifications"]')).filter((f) => f.kind !== 'squeezed'), what).toEqual([]);
          await card.evaluate((el: HTMLElement) => el.click());
          await expect(card, what).toHaveCount(0);
        }
      }
    }

    // The deck with tall ones: the tallest behind, cut to the one in front; whole when fanned out.
    await dispatch(shell, { t: 'window.sidebarWidth', windowId, width: 200 });
    for (const [id, i] of [['tall', 7], ['middle', 0], ['front', 3]] as const) await show(app, { id, ...TOASTS[i]! });
    await expect(stack.getByRole('group')).toHaveCount(3);
    await shell.mouse.move(1, 1);
    await expect.poll(() => tucked(shell)).toBe('deck');
    await stack.getByRole('button', { name: 'Ask about it' }).focus();
    await expect.poll(() => apart(shell)).toBe('apart');
  } finally {
    await app.close();
  }
});
