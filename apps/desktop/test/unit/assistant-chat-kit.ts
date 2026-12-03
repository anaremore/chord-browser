/**
 * The assistant's service with its apps and its store faked, for tests of what each session is given (imported for its mocks, so
 * before anything that loads the service).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sitesBehind, emptyState, nodeOf, type AssistantMessage, type AssistantProvider, type AssistantThread, type State } from '@chord/core';
import type { AssistantView } from '@chord/ipc';
import { afterEach, vi } from 'vitest';
import type { ToolOutput } from '../../src/main/control/scope';

vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false }, shell: {}, clipboard: {}, BrowserWindow: class {}, WebContentsView: class {}, net: {}, nativeImage: {}, ClipboardItem: class {} }));
/** Every session made, with what it was made with and given; none answers by itself. */
export interface Fake {
  provider: AssistantProvider;
  sent: string[];
  images: unknown[][];
  alive: boolean;
  busy: boolean;
  planted: readonly string[];
  resumeId: string | null;
  newSessionId: string;
  /** All it was started with. */
  options: Record<string, unknown>;
  close(): void;
  events: { onTool(name: string, args: Record<string, unknown>, goingOn?: boolean): Promise<{ text?: string; isError?: boolean }>; onPlanted(passages: string[]): void; onText(text: string): void; onTurnEnd(outcome: unknown): void; onExit(error: unknown): void; onSessionId(id: string): void };
}
const made = vi.hoisted(() => [] as unknown[]);
const session = vi.hoisted(() => (provider: string) =>
  class {
    readonly provider = provider;
    readonly sent: string[] = [];
    readonly images: unknown[][] = [];
    readonly planted: readonly string[];
    alive = true;
    busy = false;
    readonly resumeId: string | null;
    readonly newSessionId: string;
    constructor(
      readonly options: { newSessionId?: string; resumeId?: string | null; planted?: readonly string[] },
      readonly events: Fake['events'],
    ) {
      this.resumeId = options.resumeId ?? null;
      this.newSessionId = options.newSessionId ?? '';
      this.planted = options.planted ?? [];
      made.push(this);
    }
    send(what: string | { text: string; images: unknown[] }, images: unknown[] = []) {
      this.sent.push(typeof what === 'string' ? what : what.text);
      this.images.push(typeof what === 'string' ? images : what.images);
      this.busy = true;
    }
    stop() {
      if (!this.busy) return;
      this.busy = false;
      this.events.onTurnEnd({ status: 'interrupted' });
    }
    async deleteThread() {
      return true;
    }
    /** Ollama's is over at once; a CLI goes on a little, and says so only when its process ends. */
    close() {
      if (provider === 'ollama') {
        this.stop();
        this.alive = false;
      } else
        setTimeout(() => {
          this.alive = false;
          this.events.onExit(null);
        }, 3);
    }
  });
vi.mock('../../src/main/assistant/claude', () => ({ ClaudeSession: session('claude') }));
vi.mock('../../src/main/assistant/codex', () => ({ CodexSession: session('codex') }));
/** Files asked to go inside WSL, and whether they do. */
const wsl = vi.hoisted(() => ({ asked: [] as string[][], works: true }));
vi.mock('../../src/main/assistant/launch', async (actual) => ({
  ...(await actual<Record<string, unknown>>()),
  removeInWsl: async (_target: unknown, paths: string[]) => {
    wsl.asked.push(paths);
    return wsl.works;
  },
}));
vi.mock('../../src/main/assistant/ollama', async (actual) => ({ ...(await actual<Record<string, unknown>>()), OllamaSession: session('ollama') }));
/** Each tool run, and whether a card would have been asked for the tab it names, at that moment. */
const ran = vi.hoisted(() => [] as { name: string; asks: boolean }[]);
/** What a tool answers, where a test says: else a page's text, from the tab's address. */
const tool = vi.hoisted(() => ({ answer: null as null | ((name: string, args: Record<string, unknown>) => unknown) }));
vi.mock('../../src/main/control/tools', async (actual) => ({
  ...(await actual<Record<string, unknown>>()),
  runControlTool: async (scope: { refs: { get(r: string): string | undefined }; needsCard(tool: string, node: unknown): unknown }, browser: { store: { state: State } }, name: string, args: { tab_id?: string }) => {
    const node = nodeOf(browser.store.state, scope.refs.get(args.tab_id ?? '') ?? '');
    ran.push({ name, asks: Boolean(scope.needsCard(name, node ?? null)) });
    if (tool.answer) return tool.answer(name, args) as ToolOutput;
    return node?.kind === 'tab' ? { text: '{"content":"x"}', from: sitesBehind([node.url]) } : { text: '{"error":"no"}', isError: true, from: [] };
  },
}));
const { AssistantService } = await import('../../src/main/assistant/service');
export const { claudeProjectFolder } = await import('../../src/main/assistant/detect');
const { Store } = await import('../../src/main/store');

export const theme = { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' as const };
const dirs: string[] = [];
const opening: Promise<unknown>[] = [];
afterEach(async () => {
  await Promise.allSettled(opening.splice(0));
  made.length = 0;
  ran.length = 0;
  tool.answer = null;
  started.length = 0;
  wsl.asked.length = 0;
  wsl.works = true;
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
});

/** Words that are the local chat's, in each way they could travel. */
export const SECRET = 'elm-street';

/** `store`: a store of the test's own, in place of one that only remembers. */
export function setup(saved: { thread: AssistantThread; messages: AssistantMessage[] }[] = [], provider: AssistantProvider = 'ollama', store_?: { assistant(op: never): Promise<unknown> }) {
  const state: State = emptyState();
  state.chords['c1'] = { id: 'c1', profileId: 'default', name: 'Personal', icon: '✦', theme, rank: 'a0', createdAt: 0 };
  state.windows['w1'] = { id: 'w1', activeChordId: 'c1', activeTab: { c1: null }, sidebar: 'docked', sidebarWidth: 248, bounds: null };
  state.settings = { ...state.settings, assistant: { ...state.settings.assistant, enabled: true, localModels: true, provider, model: provider === 'ollama' ? 'm:1b' : null } };
  const store = new Store(state);
  store.dispatch({ t: 'tab.open', windowId: 'w1', url: 'https://on-screen.example/' });
  store.dispatch({ t: 'tab.open', windowId: 'w1', url: `https://${SECRET}.example/`, background: true });
  const extra = Object.values(store.state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url.includes(SECRET))!.id;
  const dir = mkdtempSync(join(tmpdir(), 'chord-assistant-'));
  dirs.push(dir);
  // Chord deletes Claude Code's copies of its chats: never in the folder of whoever runs this.
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(dir, 'claude'));
  const threads = new Map(saved.map((s) => [s.thread.id, { thread: s.thread, messages: [...s.messages] }]));
  const persistence = {
    assistant: async (op: { op: string; threadId?: string; thread?: AssistantThread; message?: AssistantMessage; messages?: AssistantMessage[] }) => {
      if (op.op === 'threads') return { threads: [...threads.values()].map((t) => structuredClone(t.thread)) };
      if (op.op === 'thread') return structuredClone(threads.get(op.threadId!) ?? { thread: null, messages: [] });
      if (op.op === 'saveThread' || op.op === 'saveGiven') threads.set(op.thread!.id, { thread: structuredClone(op.thread!), messages: threads.get(op.thread!.id)?.messages ?? [] });
      for (const message of op.op === 'saveMessage' ? [op.message!] : op.op === 'saveGiven' ? op.messages! : []) {
        const t = threads.get(message.threadId)!;
        const at = t.messages.findIndex((m) => m.id === message.id);
        t.messages = at < 0 ? [...t.messages, structuredClone(message)] : t.messages.with(at, structuredClone(message));
      }
      if (op.op === 'deleteThread') {
        const gone = threads.get(op.threadId!);
        threads.delete(op.threadId!);
        return { removed: gone ? [gone.thread] : [], images: [] };
      }
      if (op.op === 'deleteAll' || op.op === 'prune') {
        const removed = [...threads.values()].map((x) => x.thread);
        threads.clear();
        return { removed, images: [] };
      }
      return {};
    },
  };
  const start = () => {
    const browser = { store, allWindows: [{ id: 'w1', isPrivate: false, window: { isMinimized: () => false, isDestroyed: () => true } }], peeks: { isOpen: () => false }, tabs: { get: () => undefined }, assistantBars: false };
    const service = new AssistantService(browser as never, (store_ ?? persistence) as never, dir);
    const inner = service as unknown as { opened: Promise<void>; statuses: Record<string, unknown>; launches: Record<string, unknown>; live: Map<string, { session: Fake }>; threads: Map<string, { streaming: unknown; thread?: AssistantThread | null }>; launchFor(p: string): Promise<unknown> };
    opening.push(inner.opened);
    started.push(service as unknown as (typeof started)[number]);
    for (const p of ['claude', 'codex', 'ollama']) inner.statuses[p] = { provider: p, installed: true, signedIn: true, version: '2.1.0', models: p === 'ollama' ? [{ name: 'm:1b', bytes: 1e9 }] : null };
    inner.launches['claude'] = inner.launches['codex'] = { command: 'x', prefix: [], env: {} };
    const act = (action: Record<string, unknown>) => service.act('w1', action as never);
    /** An image put in the message box, whose bytes say which. */
    const image = (bytes: string) => service.attachImage('w1', { mime: 'image/jpeg', width: 1, height: 1, bytes: Buffer.from(bytes), thumb: Buffer.from('t') });
    const view = (): Promise<AssistantView> => service.view('w1', true);
    return { service, inner, act, view, image };
  };
  const of = (p: string) => (made as Fake[]).filter((s) => s.provider === p);
  /** Everything a cloud app was ever given. */
  const cloud = () => [...of('claude'), ...of('codex')].flatMap((s) => [...s.sent, s.resumeId ?? '']).join('\n');
  const answer = async (p: string, text: string, status = 'done') => {
    const s = of(p).at(-1)!;
    s.events.onText(text);
    s.busy = false;
    s.events.onTurnEnd({ status, ...(status === 'error' ? { error: { kind: 'other', message: 'no' } } : {}) });
    await settle();
  };
  return { store, threads, extra, start, of, cloud, answer };
}
/** Every service a test started, for `settle` to ask. */
const started: { threads: Map<string, { thread: { id: string } | null; sending: boolean; streaming: unknown; queue: string[] }>; live: Map<string, { session: { busy: boolean } }> }[] = [];
/**
 * Until each chat is at rest: its message is with a session, or it has none under way (one on its way writes files, so how
 * long that takes isn't known). A test that holds one up on purpose waits it out.
 */
const atRest = () => started.every((s) => [...s.threads.values()].every((t) => !t.sending && (t.streaming ? s.live.get(t.thread?.id ?? '')?.session.busy : t.queue.length === 0)));
export const settle = async () => {
  const ticks = async (n: number) => {
    for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 5));
  };
  for (let i = 0; i < 60 && !atRest(); i++) await ticks(5);
  await ticks(3);
};

/**
 * The same, for a simulation's thousands of waits: nothing under way for some turns of the loop, with timers only while a disk is
 * slow. (What's queued doesn't count: a reply that fails can leave one there, with nothing running, until #786 is fixed.)
 */
export const atRestSoon = async () => {
  const quiet = () => started.every((s) => [...s.threads.values()].every((t) => !t.sending && (!t.streaming || s.live.get(t.thread?.id ?? '')?.session.busy)));
  for (let i = 0, still = 0; still < 12; i++) {
    still = quiet() ? still + 1 : 0;
    if (i > 20_000) throw new Error('A chat never came to rest');
    await new Promise((r) => (i < 500 ? setImmediate(r) : setTimeout(r, 1)));
  }
};

export { made, ran, started, tool, wsl };
