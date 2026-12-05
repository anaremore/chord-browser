/** Presenting ends (main/browser.ts' presentingChanged): an update that asks for more, which was kept from your screen, is told of then (#591). */
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => {
  const any: object = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : any), apply: () => any, construct: () => any });
  return new Proxy({} as Record<string | symbol, unknown>, { get: (_t, k) => (k === 'then' ? undefined : any), has: () => true });
});
const { Browser } = await import('../../src/main/browser');

describe('presenting', () => {
  it('the toast that waited comes as it ends, with the window in front all along: not as it begins', () => {
    const told = vi.fn();
    const state = { presenting: null as object | null, settings: { presentingHidesSidebar: true }, windows: {} };
    const self = Object.assign(Object.create(Browser.prototype) as object, { store: { state }, presentingOn: false, applyAppMenu: () => undefined, windows: new Map(), collapsedForPresenting: new Set(), extensions: { held: { tell: told } }, updatePrompt: { presenting: () => undefined } });
    const changed = (on: boolean) => {
      state.presenting = on ? {} : null;
      (Browser.prototype as unknown as { presentingChanged(on: boolean): void }).presentingChanged.call(self, on);
    };
    changed(true);
    expect(told).not.toHaveBeenCalled();
    changed(false);
    expect(told).toHaveBeenCalledOnce();
  });
});
