/** What keeps an extension's process from being ended for being stuck (#836): anything that would go with it, or says the extension is well. */
import { describe, expect, it, vi } from 'vitest';

const pages: { mainFrame: { framesInSubtree: object[] } }[] = [];
vi.mock('electron', () => {
  const any: object = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : any), apply: () => any, construct: () => any });
  return new Proxy({} as Record<string | symbol, unknown>, { get: (_t, k) => (k === 'then' ? undefined : k === 'webContents' ? { getAllWebContents: () => pages } : any), has: () => true });
});

const { ExtensionHost } = await import('../../src/main/extensions/host');

const OWN = 'chrome-extension://one/';
const PROCESS = 5;
const frame = (url: string, processId = PROCESS) => ({ url, processId, detached: false, isDestroyed: () => false });

function inUse({ frames = [], workers = [], native = false }: { frames?: object[]; workers?: { scope: string; renderProcessId: number }[]; native?: boolean }): boolean {
  pages.splice(0, pages.length, { mainFrame: { framesInSubtree: frames } });
  const host = { lib: { hasNativeHost: (id: string) => native && id === 'one' }, session: { serviceWorkers: { getAllRunning: () => Object.fromEntries(workers.map((w, i) => [i, w])) } } };
  return (ExtensionHost.prototype as unknown as { inUse(id: string, own: string, processId: number): boolean }).inUse.call(host, 'one', OWN, PROCESS);
}

describe('an extension’s process, before it’s ended', () => {
  it('nothing of it there: only its pages that haven’t come, and what others have elsewhere', () => {
    expect(inUse({ frames: [frame(''), frame('about:blank'), frame('https://example.com/', 9)], workers: [{ scope: 'chrome-extension://two/', renderProcessId: 9 }] })).toBe(false);
  });

  it.each([
    ['a page of it, in whatever process', { frames: [frame(`${OWN}options.html`, 9)] }],
    ['a part of a website’s page that’s its own', { frames: [frame('https://example.com/', 9), frame(`${OWN}frame.html`)] }],
    ['its worker runs', { workers: [{ scope: OWN, renderProcessId: 9 }] }],
    ['a native host', { native: true }],
    ['another extension’s worker in the same process', { workers: [{ scope: 'chrome-extension://two/', renderProcessId: PROCESS }] }],
    ['another’s page in the same process', { frames: [frame('https://example.com/')] }],
  ])('kept for %s', (_what, there) => {
    expect(inUse(there)).toBe(true);
  });

  it('a page that’s going as it’s looked at is none', () => {
    pages.splice(0, pages.length);
    expect(inUse({ frames: [{ ...frame(`${OWN}options.html`), isDestroyed: () => true }] })).toBe(false);
  });
});
