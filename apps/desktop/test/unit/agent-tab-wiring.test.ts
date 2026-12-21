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
    const nonAgent = made.slice(made.indexOf('else'), made.indexOf('options.passwordDetector.attachPage(contents);'));
    expect(nonAgent, 'media.attach runs only in the non-agent branch').toContain('this.media.attach(contents, nodeId);');
    expect(made.slice(made.indexOf('options.passwordDetector.attachPage(contents);')), 'media.attach is not attached unconditionally').not.toContain('this.media.attach(');
    expect(source, 'the extensions’ agentPage is AgentPages’ answer').toMatch(/agentPage: \(contents\) => this\.isAgentPage\(contents\),/);
    expect(source).toMatch(/isAgentPage\(contents: WebContents\): boolean \{\s*return this\.agentPages\.has\(contents, /);
    // And each frame's preloads ask the same (#923 r1): main/index.ts answers with it, on each page of a profile's session.
    const index = readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8');
    expect(index).toMatch(/answerAgentTabAsks\(contents, \(ses\) => \[\.\.\.profiles\.values\(\)\]\.includes\(ses\), \(page\) => browser\?\.isAgentPage\(page\) \?\? false\)/);
    // Never on every page's channel (dictation-engine.spec.ts: nothing listens to a page outside them).
    expect(index).not.toMatch(/ipcMain\.on\(/);
  });
});

describe('pages an extension’s document opened (#921 r6, Fable’s N2)', () => {
  it('main/index.ts holds each page as it’s made: every page Electron makes, before its first document changes', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8');
    expect(source).toMatch(/app\.on\('web-contents-created', \(_event, contents\) => fenceIfOpenedByExtension\(contents\)\);/);
  });

  it('main/index.ts holds each V2 background page as it’s made (#923)', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8');
    expect(source).toMatch(/app\.on\('web-contents-created', \(_event, contents\) => fenceBackgroundPage\(contents\)\);/);
  });

  it('chrome.tabs.update (navigateTab) asks mayShow first, and refuses with what to use instead', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../../src/main/extensions/index.ts', import.meta.url), 'utf8');
    expect(source).toMatch(/navigateTab: \(contents, url\) => \{\s*if \(!mayShow\(contents, url\)\) throw new Error\(NOT_HERE\);\s*this\.deps\.tabMoves\.load\(contents, url\);\s*\}/);
  });
});

describe('the frame preloads in every web page’s frames (#922, #923 r1)', () => {
  it('tabs.ts: every page it makes, and every one Chromium makes for it, has PAGE_PREFERENCES; the remade one has it too', async () => {
    const { readFileSync } = await import('node:fs');
    const tabs = readFileSync(new URL('../../src/main/tabs.ts', import.meta.url), 'utf8');
    expect(tabs).toMatch(/const PAGE_PREFERENCES = \{[^}]*nodeIntegrationInSubFrames: true[^}]*\} as const;/);
    // Each webPreferences in it, to its first closing brace: a tab's view, a floating one, an adopted one (guestView), each
    // popup's override. Only scriptsOffFor's keeps the one it's given (which has it), turning scripts off.
    const prefs = [...tabs.matchAll(/webPreferences: \{[^}]*\}/g)].map((m) => m[0]);
    expect(prefs.length).toBeGreaterThanOrEqual(9);
    expect(prefs.filter((p) => !p.includes('...PAGE_PREFERENCES'))).toEqual(['webPreferences: { ...options.webPreferences, javascript: false }']);
  });

  it.each(['sandbox-remake.ts', 'extension-page.ts', 'extensions/popup.ts', 'extensions/index.ts'])('%s: every page it makes has them too', async (file) => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL(`../../src/main/${file}`, import.meta.url), 'utf8');
    const prefs = [...source.matchAll(/webPreferences: \{[^}]*\}/g)].map((m) => m[0]);
    expect(prefs.length).toBeGreaterThan(0);
    expect(prefs.filter((p) => !p.includes('nodeIntegrationInSubFrames: true'))).toEqual([]);
  });
});

describe('who main answers whether a page is an agent’s tab’s (#923)', () => {
  /** A page's own channel, as Electron has it. */
  const page = (session: object) => {
    const on = new Map<string, (event: { sender: unknown; returnValue?: unknown }) => void>();
    return { session, ipc: { on: (channel: string, listener: never) => void on.set(channel, listener) }, on };
  };
  it.each<[string, boolean, boolean, unknown]>([
    ['a page in a profile’s session, an agent’s tab’s', true, true, true],
    ['…anyone else’s there', true, false, false],
    ['a page in any other session (Chord’s own, the dictation engine): not even listened to', false, true, undefined],
  ])('%s', async (_what, profile, agent, answer) => {
    const { answerAgentTabAsks } = await import('../../src/main/agents/agent-tab-ask');
    const p = page({});
    answerAgentTabAsks(p as never, () => profile, () => agent);
    const listener = p.on.get('chord:agent-tab');
    expect(listener === undefined).toBe(answer === undefined);
    if (listener) {
      const event = { sender: p, returnValue: undefined as unknown };
      listener(event);
      expect(event.returnValue).toBe(answer);
    }
  });

  it.each([1, 'true', {}, [true]])('main answers %j, not true: answered false (r4, S3)', async (said) => {
    const { answerAgentTabAsks } = await import('../../src/main/agents/agent-tab-ask');
    const p = page({});
    answerAgentTabAsks(p as never, () => true, () => said as never);
    const event = { sender: p, returnValue: undefined as unknown };
    p.on.get('chord:agent-tab')!(event);
    expect(event.returnValue).toBe(false);
  });

  it('main can’t tell (isAgentPage throws): answered false, nothing thrown (r3, N4)', async () => {
    const { answerAgentTabAsks } = await import('../../src/main/agents/agent-tab-ask');
    const p = page({});
    answerAgentTabAsks(p as never, () => true, () => {
      throw new Error('Object has been destroyed');
    });
    const event = { sender: p, returnValue: undefined as unknown };
    expect(() => p.on.get('chord:agent-tab')!(event)).not.toThrow();
    expect(event.returnValue).toBe(false);
  });

  it('one whose session can’t be read: not listened to', async () => {
    const { answerAgentTabAsks } = await import('../../src/main/agents/agent-tab-ask');
    const p = page({});
    answerAgentTabAsks(p as never, () => {
      throw new Error('Object has been destroyed');
    }, () => true);
    expect(p.on.size).toBe(0);
  });
});
