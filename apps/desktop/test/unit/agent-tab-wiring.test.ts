/**
 * #920, #921 r1 (Fable's S1 and S3, Opus's N3): how the extensions library learns which pages are an agent's. Its
 * `hiddenTab` is the host's `agentTab`, which is the app's `agentPage`, which holds a page from its making until it's gone,
 * even once its node has gone as its tab closes.
 */
import type { WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: true } }));
const made = vi.hoisted(() => ({ options: null as null | { hiddenTab(contents: unknown): boolean } }));
vi.mock('@chord/chrome-extensions', () => ({
  ElectronChromeExtensions: class {
    constructor(options: { hiddenTab(contents: unknown): boolean }) {
      made.options = options;
    }
    on() {}
  },
}));
vi.mock('../../src/main/proxy', () => ({ proxies: { takenOrHeld: () => null } }));
const { ExtensionHost } = await import('../../src/main/extensions/host');
const { AgentPages } = await import('../../src/main/agents/agent-pages');

const page = (name: string) => ({ name }) as unknown as WebContents;
const agents = page('agent’s');
const yours = page('yours');

describe('which pages are an agent’s', () => {
  it('the library’s hiddenTab is the host’s agentTab', () => {
    const session = { extensions: { on: () => undefined }, serviceWorkers: {} };
    new ExtensionHost('default', session as never, '', { agentTab: (contents: WebContents) => contents === agents } as never);
    expect([made.options!.hiddenTab(agents), made.options!.hiddenTab(yours)]).toEqual([true, false]);
  });

  it.each<[string, boolean, boolean, boolean]>([
    ['an agent’s tab’s page', true, true, true],
    ['…as its tab closes: its node has gone, its page hasn’t yet', true, false, true],
    ['yours', false, false, false],
    ['one whose tab is an agent’s now, made before that was known', false, true, true],
  ])('%s', (_what, marked, now, agent) => {
    const pages = new AgentPages();
    if (marked) pages.mark(agents);
    expect(pages.has(agents, () => now)).toBe(agent);
  });

  it('browser.ts marks an agent’s tab’s page as it’s made, and asks AgentPages for it (r2, N1)', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../../src/main/browser.ts', import.meta.url), 'utf8');
    const made = source.slice(source.indexOf('onContentsCreated: (contents, nodeId) => {'));
    expect(made.slice(0, made.indexOf('else')), 'marked in onContentsCreated, for an agent’s node').toMatch(/if \(this\.isAgentNode\(nodeId\)\) \{\s*this\.agentPages\.mark\(contents\);/);
    expect(source, 'the extensions’ agentPage is AgentPages’ answer').toMatch(/agentPage: \(contents\) =>\s*this\.agentPages\.has\(contents, /);
  });
});

describe('pages an extension’s document opened (#921 r6, Fable’s N2)', () => {
  it('main/index.ts holds each page as it’s made: every page Electron makes, before its first document changes', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8');
    expect(source).toMatch(/app\.on\('web-contents-created', \(_event, contents\) => fenceIfOpenedByExtension\(contents\)\);/);
  });

  it('chrome.tabs.update (navigateTab) asks mayShow first, and refuses with what to use instead', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../../src/main/extensions/index.ts', import.meta.url), 'utf8');
    expect(source).toMatch(/navigateTab: \(contents, url\) => \{\s*if \(!mayShow\(contents, url\)\) throw new Error\(NOT_HERE\);\s*this\.deps\.tabMoves\.load\(contents, url\);\s*\}/);
  });
});
