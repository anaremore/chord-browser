/**
 * Claude Code and Codex aren't said to be missing before they've been looked for, here or in the WSL about to be asked
 * for one not found here (#881): the panel's rows say they're being looked for.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyState, type AssistantProvider, type State } from '@chord/core';
import type { AssistantProviderInfo } from '@chord/ipc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Detect from '../../src/main/assistant/detect';

vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false }, shell: {}, clipboard: {}, BrowserWindow: class {}, WebContentsView: class {}, net: {}, nativeImage: {}, ClipboardItem: class {} }));

/** What each look finds, each held until the test says it has answered. */
const look = vi.hoisted(() => ({
  here: new Map<string, (found: boolean) => void>(),
  ollama: null as null | (() => void),
  distro: null as null | ((name: string | null) => void),
  wsl: null as null | ((found: string[]) => void),
  windows: true,
}));
vi.mock('../../src/main/assistant/detect', async (actual) => {
  const real = await actual<typeof Detect>();
  const found = (provider: AssistantProvider, installed: boolean, wsl: string | null = null) => ({
    status: { ...real.notInstalled(provider), ...(installed ? { installed: true, signedIn: true, version: '2.1.0', wsl } : {}) },
    launch: installed ? { command: 'x', prefix: [], env: {} } : null,
  });
  return {
    ...real,
    mayBeInWsl: () => look.windows,
    detect: (provider: AssistantProvider) => new Promise((done) => look.here.set(provider, (is) => done(found(provider, is)))),
    detectOllama: () => new Promise((done) => (look.ollama = () => done({ ...real.notInstalled('ollama'), models: null }))),
    detectInWsl: (providers: AssistantProvider[], distro: string) => new Promise((done) => (look.wsl = (there) => done(providers.map((p) => found(p, there.includes(p), there.includes(p) ? distro : null))))),
  };
});
vi.mock('../../src/main/assistant/launch', async (actual) => ({
  ...(await actual<Record<string, unknown>>()),
  defaultWslDistro: () => new Promise((done) => (look.distro = done)),
}));
const { AssistantService } = await import('../../src/main/assistant/service');
const { Store } = await import('../../src/main/store');

const dirs: string[] = [];
beforeEach(() => {
  look.here.clear();
  look.ollama = look.distro = look.wsl = null;
  look.windows = true;
});
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
});

async function setup() {
  const state: State = emptyState();
  state.chords['c1'] = { id: 'c1', profileId: 'default', name: 'Personal', icon: '✦', theme: { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' }, rank: 'a0', createdAt: 0 };
  state.windows['w1'] = { id: 'w1', activeChordId: 'c1', activeTab: { c1: null }, sidebar: 'docked', sidebarWidth: 248, bounds: null };
  state.settings = { ...state.settings, assistant: { ...state.settings.assistant, enabled: true, localModels: true } };
  const browser = { store: new Store(state), allWindows: [{ id: 'w1', isPrivate: false, window: { isMinimized: () => false, isDestroyed: () => true } }], peeks: { isOpen: () => false }, tabs: { get: () => undefined }, assistantBars: false };
  const dir = mkdtempSync(join(tmpdir(), 'chord-assistant-'));
  dirs.push(dir);
  const service = new AssistantService(browser as never, { assistant: async () => ({ threads: [] }) } as never, dir);
  await (service as unknown as { opened: Promise<void> }).opened;
  /** Claude Code's row and Codex's, as the panel is sent them, and what's being asked of WSL. */
  const rows = async () => {
    const view = await service.view('w1', true);
    const says = (p: AssistantProviderInfo) => (view.lookingInWsl.includes(p.provider) && !p.installed ? 'in WSL' : p.looking ? 'looking' : p.installed ? 'installed' : 'not installed');
    return view.providers.filter((p) => p.provider !== 'ollama').map(says);
  };
  const turn = () => new Promise((r) => setTimeout(r, 5));
  const answers = async (claude: boolean, codex: boolean) => {
    look.here.get('claude')!(claude);
    look.here.get('codex')!(codex);
    await turn();
  };
  return { service, rows, turn, answers };
}

describe('Claude Code and Codex before they’ve been looked for (#881)', () => {
  it('before any look, and while one is under way, neither is said to be missing', async () => {
    const t = await setup();
    expect(await t.rows()).toEqual(['looking', 'looking']);
    const done = t.service.refreshProviders('never');
    await t.turn();
    expect(await t.rows()).toEqual(['looking', 'looking']);
    await t.answers(false, true);
    expect(await t.rows()).toEqual(['not installed', 'installed']);
    look.ollama!();
    await done;
    expect(await t.rows()).toEqual(['not installed', 'installed']);
  });

  /** Both rows at each wait of a look that asks WSL: for Ollama, for the distro, for what's in it, and after. */
  async function asking(here: [boolean, boolean], distro: string | null, there: string[]) {
    const t = await setup();
    const done = t.service.refreshProviders('always');
    await t.turn();
    await t.answers(...here);
    const seen = [await t.rows()];
    look.ollama!();
    await t.turn();
    seen.push(await t.rows());
    if (look.distro) {
      (look.distro as (name: string | null) => void)(distro);
      await t.turn();
      seen.push(await t.rows());
    }
    if (look.wsl) (look.wsl as (found: string[]) => void)(there);
    await done;
    seen.push(await t.rows());
    return seen;
  }

  it.each([
    ['neither here, one in WSL', [false, false], 'Ubuntu', ['claude'], [['looking', 'looking'], ['looking', 'looking'], ['in WSL', 'in WSL'], ['installed', 'not installed']]],
    ['one here, the other nowhere', [true, false], 'Ubuntu', [], [['installed', 'looking'], ['installed', 'looking'], ['installed', 'in WSL'], ['installed', 'not installed']]],
    ['no WSL: nothing about it shows', [false, false], null, [], [['looking', 'looking'], ['looking', 'looking'], ['not installed', 'not installed'], ['not installed', 'not installed']]],
    ['both here: WSL isn’t asked', [true, true], 'Ubuntu', [], [['installed', 'installed'], ['installed', 'installed'], ['installed', 'installed']]],
  ] as const)('a look that asks WSL, %s', async (_what, here, distro, there, seen) => {
    expect(await asking([...here], distro, [...there])).toEqual(seen);
  });

  it('where there’s no WSL to ask (macOS, Linux), what isn’t found here is missing at once', async () => {
    look.windows = false;
    expect(await asking([false, false], null, [])).toEqual([['not installed', 'not installed'], ['not installed', 'not installed'], ['not installed', 'not installed']]);
  });
});
