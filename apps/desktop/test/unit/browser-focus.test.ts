/**
 * A window coming to the front, on Browser's real method: a click that brings it there isn't for a card in it. An
 * extension's card that asks for more waits a moment again (#732), as a link's does (#712).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { emptyState } from '@chord/core';
import { describe, expect, it, vi } from 'vitest';
import { code } from './source-code';

vi.mock('electron', () => {
  const any: object = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : any), apply: () => any, construct: () => any });
  return new Proxy({} as Record<string | symbol, unknown>, { get: (_t, k) => (k === 'then' ? undefined : any), has: () => true });
});
const { Browser } = await import('../../src/main/browser');

describe('a window comes to the front', () => {
  it('its extension’s card’s buttons wait again, its link’s card hears it, and it’s the last window', () => {
    const moved = vi.fn();
    const refocused = vi.fn();
    const browser = Object.assign(Object.create(Browser.prototype) as InstanceType<typeof Browser>, {
      appLinks: { refocused },
      peeks: { nodeOf: () => 'peek' },
      store: { state: emptyState() },
      extensions: { asks: { moved }, held: { tell: vi.fn() } },
      options: {},
    });
    (browser as unknown as { windowFocused(w: object): void }).windowFocused({ id: 'w1', isPrivate: false });
    expect([moved.mock.calls, refocused.mock.calls, (browser as unknown as { lastWindowId: string }).lastWindowId]).toEqual([[['w1']], [['peek']], 'w1']);
  });

  it('each window’s focus is heard there', () => {
    const source = code(readFileSync(resolve(import.meta.dirname, '../../src/main/browser.ts'), 'utf8'));
    expect(source).toContain(`w.window.on('focus', () => this.windowFocused(w));`);
  });
});
