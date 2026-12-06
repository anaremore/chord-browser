/**
 * What the shell tells main as F6 lands in it (#797): the sidebar by name, since one that's out over the page slides away
 * again, and the keyboard doesn't stay in what you can't see; what stays of the shell (the assistant, the strip) as the shell.
 */
import type { FocusRegionEvent } from '@chord/ipc';
import { parseHTML } from 'linkedom';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const dom = parseHTML(
  '<!doctype html><html><body><nav data-region="sidebar"><button tabindex="0">A tab</button></nav><aside data-region="assistant"><textarea tabindex="0"></textarea></aside><div data-region="bar"><button tabindex="0" data-address>Address</button></div></body></html>',
);
const globals = globalThis as unknown as Record<string, unknown>;
const move = vi.fn(async () => undefined);
let cycleRegion: (event: FocusRegionEvent) => void;

beforeAll(async () => {
  (dom.window as unknown as { chord: unknown }).chord = { focus: { move } };
  globals['window'] = dom.window;
  globals['document'] = dom.document;
  // linkedom lays nothing out: everything here is on screen, and reached by Tab where it says so.
  const element = (dom.window as unknown as { Element: { prototype: { getClientRects(): unknown[]; getAttribute(name: string): string | null } } }).Element.prototype;
  element.getClientRects = () => [{}];
  Object.defineProperty(element, 'tabIndex', { configurable: true, get(this: typeof element) { return Number(this.getAttribute('tabindex') ?? -1); } });
  ({ cycleRegion } = await import('../../src/renderer/shell/regions'));
});
beforeEach(() => move.mockClear());

describe('F6 into the shell says which part of it', () => {
  it.each([
    ['back from the page, to the sidebar', -1, 'sidebar'],
    ['on from the page, to the assistant', 1, 'shell'],
  ] as const)('%s', (_what, direction, told) => {
    cycleRegion({ direction, from: 'page', popover: false, devtools: false });
    expect(move).toHaveBeenCalledWith(told);
  });
});
