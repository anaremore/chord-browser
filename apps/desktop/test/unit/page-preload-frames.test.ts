/**
 * Chord's page preload (preload/page.ts) where the session's frame preloads load in every frame (#922): in a tab of
 * yours it acts in the top frame only, but for `prompt()`, which Electron takes from every frame; in an agent's tab
 * (main's answer, frame-gate.ts), in every frame. Its own parts
 * are stood in for: what's looked at is which of them it starts, and what it tells main.
 */
import { afterEach, expect, it, vi } from 'vitest';

const seen = vi.hoisted(() => ({ agentTab: false, calls: [] as string[] }));
const note = (what: string) => () => void seen.calls.push(what);
vi.mock('electron', () => ({
  contextBridge: { executeInMainWorld: ({ func }: { func: { name?: string } }) => void seen.calls.push(`main world ${func.name || 'anonymous'}`) },
  webFrame: {},
  ipcRenderer: {
    sendSync: (channel: string) => {
      seen.calls.push(`ask ${channel}`);
      return channel === 'chord:agent-tab' ? seen.agentTab : false;
    },
    send: (channel: string) => void seen.calls.push(`send ${channel}`),
    on: () => undefined,
  },
}));
vi.mock('../../src/preload/agent-guard', () => ({ installAgentGuard: note('agent guard'), installFrameGuard: note('frame guard') }));
vi.mock('../../src/preload/copy-report', () => ({ installCopyReport: note('copy report') }));
vi.mock('../../src/preload/agent-hold', () => ({ holdForAgent: function holdForAgent() {} }));
vi.mock('../../src/preload/keep-listening', () => ({ keepListening: note('keep listening') }));
vi.mock('../../src/preload/page-prompt', () => ({ ELECTRON_REFUSES: '', chromiumsPrompt: () => null, mendPrompt: function mendPrompt() {} }));
vi.mock('../../src/preload/share-hook', () => ({ shareHook: function shareHook() {}, watchShares: () => ({ count: () => ({ live: 0, heard: 0 }), stop: () => 0 }) }));

const globals = globalThis as unknown as Record<string, unknown>;
const KEYS = ['location', 'document', 'top', 'addEventListener', 'origin', 'Event'];

afterEach(() => {
  // Main's answer, kept for the document's other preloads (frame-gate.ts): each row is a document of its own.
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('chord.agentTabPage')];
  for (const k of KEYS) delete globals[k];
  seen.agentTab = false;
  seen.calls = [];
  vi.resetModules();
});

async function load(where: 'top' | 'frame', agentTab: boolean): Promise<string[]> {
  seen.agentTab = agentTab;
  globals['location'] = { protocol: 'https:', href: 'https://example.com/' };
  globals['origin'] = 'https://example.com';
  globals['document'] = { domain: 'example.com', createElement: () => ({ addEventListener: () => undefined }), addEventListener: () => undefined };
  globals['addEventListener'] = () => undefined;
  globals['Event'] = class {};
  globals['top'] = where === 'top' ? globalThis : {};
  await import('../../src/preload/page');
  return seen.calls;
}

it('a frame of a page of yours: it asks main once, and gives back prompt(); nothing else', async () => {
  expect(await load('frame', false)).toEqual(['ask chord:agent-tab', 'main world mendPrompt']);
});

it('a tab’s top frame of yours: its parts for your tabs, never an agent’s', async () => {
  const calls = await load('top', false);
  expect(calls).toContain('agent guard');
  expect(calls).toContain('main world mendPrompt');
  expect(calls).toContain('send page:sandbox');
  expect(calls).not.toContain('main world holdForAgent');
  expect(calls).not.toContain('frame guard');
});

it('a frame of an agent’s tab: the agent’s hold and the frame’s guard; nothing of your tabs’', async () => {
  const calls = await load('frame', true);
  expect(calls).toContain('main world holdForAgent');
  expect(calls).toContain('frame guard');
  expect(calls).not.toContain('agent guard');
  expect(calls).not.toContain('main world mendPrompt');
  expect(calls).not.toContain('send page:sandbox');
});

it('an agent’s tab’s top frame: the agent’s hold and guard', async () => {
  const calls = await load('top', true);
  expect(calls).toContain('main world holdForAgent');
  expect(calls).toContain('agent guard');
  expect(calls).not.toContain('main world mendPrompt');
});
