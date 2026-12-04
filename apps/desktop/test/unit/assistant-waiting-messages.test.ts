/**
 * Messages waiting behind a reply (#786): they stay when a reply fails or is cut off, and go in their order.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyState, nodeOf, type AssistantMessage, type AssistantProvider, type AssistantThread, type State } from '@chord/core';
import type { AssistantView } from '@chord/ipc';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false }, shell: {}, clipboard: {}, BrowserWindow: class {}, WebContentsView: class {}, net: {}, nativeImage: {}, ClipboardItem: class {} }));
/** Every session made, with what it was made with and given; none answers by itself. */
interface Fake {
  provider: AssistantProvider;
  sent: string[];
  images: unknown[][];
  alive: boolean;
  busy: boolean;
  planted: readonly string[];
  resumeId: string | null;
  newSessionId: string;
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
      options: { newSessionId?: string; resumeId?: string | null; planted?: readonly string[] },
      readonly events: Fake['events'],
    ) {
      this.resumeId = options.resumeId ?? null;
      this.newSessionId = options.newSessionId ?? '';
      this.planted = options.planted ?? [];
      made.push(this);
    }
    send(text: string, images: unknown[] = []) {
      this.sent.push(text);
      this.images.push(images);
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
vi.mock('../../src/main/assistant/ollama', async (actual) => ({ ...(await actual<Record<string, unknown>>()), OllamaSession: session('ollama') }));
vi.mock('../../src/main/control/tools', async (actual) => ({
  ...(await actual<Record<string, unknown>>()),
  runControlTool: async (scope: { refs: { get(r: string): string | undefined }; needsCard(tool: string, node: unknown): unknown }, browser: { store: { state: State } }, name: string, args: { tab_id?: string }) => {
    const node = nodeOf(browser.store.state, scope.refs.get(args.tab_id ?? '') ?? '');
    return node ? { text: '{"content":"x"}' } : { text: '{"error":"no"}', isError: true };
  },
}));
const { AssistantService } = await import('../../src/main/assistant/service');
const { Store } = await import('../../src/main/store');

const theme = { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' as const };
const dirs: string[] = [];
const opening: Promise<unknown>[] = [];
afterEach(async () => {
  await Promise.allSettled(opening.splice(0));
  made.length = 0;
  started.length = 0;
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
});

const SECRET = 'elm-street';

function setup(saved: { thread: AssistantThread; messages: AssistantMessage[] }[] = [], provider: AssistantProvider = 'ollama') {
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
    assistant: async (op: { op: string; threadId?: string; thread?: AssistantThread; message?: AssistantMessage }) => {
      if (op.op === 'threads') return { threads: [...threads.values()].map((t) => structuredClone(t.thread)) };
      if (op.op === 'thread') return structuredClone(threads.get(op.threadId!) ?? { thread: null, messages: [] });
      if (op.op === 'saveThread') threads.set(op.thread!.id, { thread: structuredClone(op.thread!), messages: threads.get(op.thread!.id)?.messages ?? [] });
      if (op.op === 'saveMessage') {
        const t = threads.get(op.message!.threadId)!;
        t.messages = [...t.messages.filter((m) => m.id !== op.message!.id), structuredClone(op.message!)];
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
    const service = new AssistantService(browser as never, persistence as never, dir);
    const inner = service as unknown as { opened: Promise<void>; statuses: Record<string, unknown>; launches: Record<string, unknown>; live: Map<string, { session: Fake }>; threads: Map<string, { streaming: unknown }>; launchFor(p: string): Promise<unknown> };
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
  /** The app's answer and the end of its turn, with no wait for what Chord then does. */
  const say = (p: string, text: string, status = 'done') => {
    const s = of(p).at(-1)!;
    s.events.onText(text);
    s.busy = false;
    s.events.onTurnEnd({ status, ...(status === 'error' ? { error: { kind: 'other', message: 'no' } } : {}) });
  };
  const answer = async (p: string, text: string, status = 'done') => {
    say(p, text, status);
    await settle();
  };
  return { store, threads, extra, start, of, cloud, say, answer };
}
const pickClaude = { do: 'model', provider: 'claude', model: 'opus' };
/** Every service a test started, for `settle` to ask. */
const started: { threads: Map<string, { thread: { id: string } | null; sending: boolean; streaming: unknown; queue: string[]; lastError: unknown }>; live: Map<string, { session: { busy: boolean } }> }[] = [];
/**
 * Until each chat is at rest: its message is with a session, or it has none under way (one on its way writes files, so how
 * long that takes isn't known). A test that holds one up on purpose waits it out.
 */
const settle = async () => {
  const atRest = () => started.every((s) => [...s.threads.values()].every((t) => !t.sending && (t.streaming ? s.live.get(t.thread?.id ?? '')?.session.busy : t.queue.length === 0 || t.lastError)));
  const ticks = async (n: number) => {
    for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 5));
  };
  for (let i = 0; i < 60 && !atRest(); i++) await ticks(5);
  await ticks(3);
};

describe('messages waiting behind a reply (#786)', () => {
  /** 'Ask' under way with `provider`, and these waiting behind it. */
  async function waiting(provider: AssistantProvider, ...behind: string[]) {
    const t = setup([], provider);
    const app = t.start();
    await app.inner.opened;
    await app.view();
    await app.act({ do: 'send', text: 'Ask' });
    await settle();
    for (const text of behind) await app.act({ do: 'send', text });
    expect((await app.view()).queue).toEqual(behind);
    /** How many messages any session was given. */
    const given = () => t.of(provider).flatMap((s) => s.sent).length;
    /** Your messages in the chat, as it shows them. */
    const yours = async () => (await app.view()).messages.flatMap((m) => (m.body.role === 'user' ? [m.body.text] : []));
    const fail = () => t.answer(provider, '', 'error');
    return { ...t, ...app, given, yours, fail };
  }
  /** Long enough for anything that was going to be sent: for where a message is left waiting, which `settle` would sit out. */
  const moment = () => new Promise((r) => setTimeout(r, 50));
  const providers: AssistantProvider[] = ['claude', 'codex', 'ollama'];
  const lists = [[], ['One'], ['One', 'Two']];
  const cases = providers.flatMap((provider) => lists.map((behind) => [provider, behind.length, behind] as const));

  it.each(cases)('%s: a reply fails with %i waiting: they all stay, in their order, and nothing goes', async (provider, _n, behind) => {
    const t = await waiting(provider, ...behind);
    await t.fail();
    expect(await t.view()).toMatchObject({ busy: false, queue: behind });
    expect(t.given()).toBe(1);
    expect(await t.yours()).toEqual(['Ask']);
  });

  it.each(['claude', 'codex'] as const)('%s ends in the middle of a reply: they stay', async (provider) => {
    const t = await waiting(provider, 'One', 'Two');
    const s = t.of(provider)[0]!;
    s.busy = false;
    s.alive = false;
    s.events.onExit({ kind: 'other', message: 'It stopped.' });
    await settle();
    expect(await t.view()).toMatchObject({ busy: false, queue: ['One', 'Two'] });
    expect(t.given()).toBe(1);
  });

  it.each(providers)('%s: Retry sends the failed one again, and then each waiting one, once', async (provider) => {
    const t = await waiting(provider, 'One', 'Two');
    await t.fail();
    await t.act({ do: 'retry' });
    await settle();
    expect((await t.view()).queue).toEqual(['One', 'Two']);
    for (let i = 0; i < 3; i++) await t.answer(provider, 'Yes.');
    expect(await t.yours()).toEqual(['Ask', 'Ask', 'One', 'Two']);
    expect(t.given()).toBe(4);
    expect(await t.view()).toMatchObject({ busy: false, queue: [] });
  });

  it('Retry pressed twice asks once', async () => {
    const t = await waiting('claude', 'One');
    await t.fail();
    await Promise.all([t.act({ do: 'retry' }), t.act({ do: 'retry' })]);
    await settle();
    expect((await t.view()).queue).toEqual(['One']);
    await t.answer('claude', 'Yes.');
    await t.answer('claude', 'Yes.');
    expect(await t.yours()).toEqual(['Ask', 'Ask', 'One']);
    expect(t.given()).toBe(3);
  });

  it.each(providers)('%s: a message typed after the failure goes after the ones waiting, the first of which goes now', async (provider) => {
    const t = await waiting(provider, 'One', 'Two');
    await t.fail();
    await t.act({ do: 'send', text: 'Three' });
    await settle();
    expect(await t.view()).toMatchObject({ busy: true, queue: ['Two', 'Three'] });
    for (let i = 0; i < 3; i++) await t.answer(provider, 'Yes.');
    expect(await t.yours()).toEqual(['Ask', 'One', 'Two', 'Three']);
    expect(t.given()).toBe(4);
  });

  it('Send with nothing typed sends the first one waiting, once however often it’s pressed', async () => {
    const t = await waiting('claude', 'One', 'Two');
    await t.fail();
    const threadId = (await t.view()).chat;
    // Pressed in another chat, shown a moment ago: not these.
    await t.act({ do: 'sendWaiting', threadId: 'another' });
    expect((await t.view()).queue).toEqual(['One', 'Two']);
    await Promise.all([t.act({ do: 'sendWaiting', threadId }), t.act({ do: 'sendWaiting', threadId })]);
    await settle();
    await t.act({ do: 'sendWaiting', threadId });
    expect(await t.view()).toMatchObject({ busy: true, queue: ['Two'] });
    expect(await t.yours()).toEqual(['Ask', 'One']);
    expect(t.given()).toBe(2);
  });

  it('one that was waiting fails too: it’s in the chat with Retry, and the ones behind it still wait', async () => {
    const t = await waiting('ollama', 'One', 'Two');
    await t.fail();
    await t.act({ do: 'sendWaiting', threadId: (await t.view()).chat });
    await settle();
    await t.fail();
    expect(await t.view()).toMatchObject({ busy: false, queue: ['Two'] });
    expect(await t.yours()).toEqual(['Ask', 'One']);
    expect(t.given()).toBe(2);
  });

  it('a waiting one keeps the image and the tab it was sent with, and can be taken out', async () => {
    const t = await waiting('claude');
    await t.act({ do: 'attach', nodeId: t.extra });
    await t.image('one’s');
    await t.act({ do: 'send', text: 'One' });
    await t.act({ do: 'send', text: 'Two' });
    await t.fail();
    await t.act({ do: 'unqueue', index: 1 });
    expect((await t.view()).queue).toEqual(['One']);
    await t.act({ do: 'sendWaiting', threadId: (await t.view()).chat });
    await settle();
    expect(t.of('claude').at(-1)!.sent.at(-1)).toContain(SECRET);
    expect(t.of('claude').at(-1)!.images.at(-1)).toEqual([{ mime: 'image/jpeg', data: Buffer.from('one’s').toString('base64') }]);
    await t.answer('claude', 'Yes.');
    expect(await t.yours()).toEqual(['Ask', 'One']);
    expect((await t.view()).queue).toEqual([]);
  });

  it.each(providers)('%s: you press Stop instead: nothing waits and nothing more goes, as before', async (provider) => {
    const t = await waiting(provider, 'One', 'Two');
    await t.act({ do: 'stop' });
    await settle();
    expect(await t.view()).toMatchObject({ busy: false, queue: [] });
    expect(t.given()).toBe(1);
  });

  /** The reply's own save is held until `go`. */
  function held(app: { service: object }) {
    const persistence = (app.service as unknown as { persistence: { assistant(op: { op: string; message?: AssistantMessage }): Promise<unknown> } }).persistence;
    const was = persistence.assistant;
    let go: () => void = () => undefined;
    const gate = new Promise<void>((ok) => (go = ok));
    persistence.assistant = async (op) => {
      if (op.op === 'saveMessage' && op.message!.body.role === 'assistant') await gate;
      return was(op);
    };
    return () => go();
  }

  it.each(['done', 'error'])('a message typed while a reply that ended (%s) is still being saved goes after the ones waiting', async (status) => {
    const t = await waiting('claude', 'One', 'Two');
    const go = held(t);
    t.say('claude', 'Hm.', status);
    await new Promise((r) => setTimeout(r, 5));
    await t.act({ do: 'send', text: 'Three' });
    go();
    await settle();
    for (let i = 0; i < 3; i++) await t.answer('claude', 'Yes.');
    expect(await t.yours()).toEqual(['Ask', 'One', 'Two', 'Three']);
    expect(t.given()).toBe(4);
  });

  it('you leave the chat as the reply fails: nothing goes, and they’re waiting when you come back', async () => {
    const t = await waiting('claude', 'One', 'Two');
    const id = (await t.view()).thread!.id!;
    const go = held(t);
    t.say('claude', '', 'error');
    await new Promise((r) => setTimeout(r, 5));
    await t.act({ do: 'new' });
    go();
    await settle();
    expect((await t.view()).queue).toEqual([]);
    await t.act({ do: 'open', threadId: id });
    await settle();
    expect(await t.view()).toMatchObject({ busy: false, queue: ['One', 'Two'] });
    expect(t.given()).toBe(1);
  });

  it('you delete the chat as the reply fails: nothing waiting goes', async () => {
    const t = await waiting('claude', 'One', 'Two');
    const id = (await t.view()).thread!.id!;
    const go = held(t);
    t.say('claude', '', 'error');
    await new Promise((r) => setTimeout(r, 5));
    const deleting = t.act({ do: 'delete', threadId: id });
    go();
    await deleting;
    await settle();
    expect(await t.view()).toMatchObject({ busy: false, queue: [] });
    expect(t.given()).toBe(1);
  });

  it('the assistant is off for the chord when their turn comes: they stay', async () => {
    const t = await waiting('claude', 'One', 'Two');
    t.store.dispatch({ t: 'settings.set', settings: { assistant: { offChords: ['c1'] } } });
    t.say('claude', 'Yes.');
    await vi.waitFor(async () => expect((await t.view()).busy).toBe(false));
    await moment();
    expect(t.given()).toBe(1);
    t.store.dispatch({ t: 'settings.set', settings: { assistant: { offChords: [] } } });
    expect((await t.view()).queue).toEqual(['One', 'Two']);
  });

  /** Each thing that cuts a reply off but Stop, which empties the wait. */
  const cuts: [string, (t: Awaited<ReturnType<typeof waiting>>) => unknown][] = [
    ['you pick another model', (t) => t.act({ do: 'model', provider: 'claude', model: 'sonnet' })],
    ['you pick another app', (t) => t.act({ do: 'model', provider: 'codex', model: null })],
    ['you start a new chat', (t) => t.act({ do: 'new' })],
    ['acting is turned on or off', (t) => t.store.dispatch({ t: 'settings.set', settings: { assistant: { acting: !t.store.state.settings.assistant.acting } } })],
    ['it’s set to read nothing', (t) => t.store.dispatch({ t: 'settings.set', settings: { assistant: { readsNothing: true } } })],
  ];

  it.each(cuts)('%s while a reply streams, with messages waiting: only a reply that’s done sends the next, so they wait', async (_what, cut) => {
    const t = await waiting('claude', 'One', 'Two');
    const id = (await t.view()).thread!.id!;
    await cut(t);
    await moment();
    await t.act({ do: 'open', threadId: id });
    await moment();
    expect(made.flatMap((s) => (s as Fake).sent)).toHaveLength(1);
    expect(await t.view()).toMatchObject({ busy: false, queue: ['One', 'Two'] });
    expect(await t.yours()).toEqual(['Ask']);
  });

  it('a cloud app picked in a local chat with words waiting: they go to no cloud app by themselves, and wait where they were written', async () => {
    const t = await waiting('ollama', `Mind ${SECRET}`);
    const id = (await t.view()).thread!.id!;
    await t.act(pickClaude);
    await moment();
    expect(t.of('claude')).toEqual([]);
    expect(await t.view()).toMatchObject({ busy: false, queue: [] });
    await t.act({ do: 'open', threadId: id });
    await moment();
    expect(t.cloud()).toBe('');
    expect(t.given()).toBe(1);
    expect(await t.view()).toMatchObject({ busy: false, queue: [`Mind ${SECRET}`] });
  });

  it('models on this computer are turned off while one answers: what waits stays, also as they’re turned on again', async () => {
    const t = await waiting('ollama', 'One');
    t.store.dispatch({ t: 'settings.set', settings: { assistant: { localModels: false } } });
    await moment();
    t.store.dispatch({ t: 'settings.set', settings: { assistant: { localModels: true } } });
    await moment();
    expect(await t.view()).toMatchObject({ busy: false, queue: ['One'] });
    expect(t.given()).toBe(1);
  });

  it('the assistant is turned off while a reply streams: when it’s done nothing waiting goes', async () => {
    const t = await waiting('claude', 'One');
    t.store.dispatch({ t: 'settings.set', settings: { assistant: { enabled: false } } });
    t.say('claude', 'Yes.');
    await moment();
    t.store.dispatch({ t: 'settings.set', settings: { assistant: { enabled: true } } });
    await moment();
    expect(t.given()).toBe(1);
    expect(await t.view()).toMatchObject({ busy: false, queue: ['One'] });
  });

  /** The next save of a message of yours is held until `go`: it's on its way meanwhile. */
  function heldOnItsWay(app: { service: object }) {
    const persistence = (app.service as unknown as { persistence: { assistant(op: { op: string; message?: AssistantMessage }): Promise<unknown> } }).persistence;
    const was = persistence.assistant;
    let go: () => void = () => undefined;
    const gate = new Promise<void>((ok) => (go = ok));
    persistence.assistant = async (op) => {
      if (op.op === 'saveMessage' && op.message!.body.role === 'user') await gate;
      return was(op);
    };
    return () => go();
  }
  /** A message on its way, held there: the first of a new chat, or one that was waiting. */
  const onItsWay: [string, (provider: AssistantProvider) => Promise<{ t: Awaited<ReturnType<typeof waiting>>; go: () => void; sending: Promise<void>; before: number; text: string }>][] = [
    [
      'typed',
      async (provider) => {
        const t = await waiting(provider);
        await t.answer(provider, 'Yes.');
        const go = heldOnItsWay(t);
        const sending = t.act({ do: 'send', text: 'On its way' });
        await moment();
        return { t, go, sending, before: 1, text: 'On its way' };
      },
    ],
    [
      'one that was waiting',
      async (provider) => {
        const t = await waiting(provider, 'One', 'Two');
        await t.fail();
        const go = heldOnItsWay(t);
        const sending = t.act({ do: 'sendWaiting', threadId: (await t.view()).chat });
        await moment();
        return { t, go, sending, before: 1, text: 'One' };
      },
    ],
  ];

  it.each(onItsWay)('while a message is on its way (%s) the panel is busy: Send and Retry aren’t offered', async (_what, hold) => {
    const { t, go, sending } = await hold('claude');
    expect(await t.view()).toMatchObject({ busy: true });
    go();
    await sending;
    await settle();
    expect(await t.view()).toMatchObject({ busy: true });
  });

  it.each(providers.flatMap((provider) => onItsWay.map(([what, hold]) => [provider, what, hold] as const)))('%s: Stop while a message is on its way (%s): no app is given it, it’s in the chat with Retry, and nothing waits', async (provider, _what, hold) => {
    const { t, go, sending, before, text } = await hold(provider);
    await t.act({ do: 'stop' });
    go();
    await sending;
    await settle();
    expect(t.given()).toBe(before);
    const view = await t.view();
    expect(view).toMatchObject({ busy: false, queue: [] });
    expect(view.messages.slice(-2).map((m) => [m.body.role, m.body.role === 'user' ? m.body.text : m.body.role === 'assistant' ? m.body.status : ''])).toEqual([['user', text], ['assistant', 'interrupted']]);
    // Retry asks it, as for any reply you stopped.
    await t.act({ do: 'retry' });
    await settle();
    expect(t.given()).toBe(before + 1);
  });

  it.each(['after a reply failed', 'behind a reply under way'])('Chord quits with messages waiting %s: none is sent, and their words are in that chat’s box, before what you’d typed', async (when) => {
    const t = await waiting('claude', 'One', 'Two');
    const id = (await t.view()).thread!.id!;
    if (when === 'after a reply failed') await t.fail();
    await t.act({ do: 'draft', text: 'unsent', threadId: id });
    const quitting = t.service.quit();
    // The box's own save, a moment late: it doesn't take their place.
    await t.act({ do: 'draft', text: 'unsent still', threadId: id });
    await quitting;
    await moment();
    await (t.service as unknown as { panelSaved: Promise<void> }).panelSaved;
    const saved = JSON.parse(readFileSync(join((t.service as unknown as { root: string }).root, 'panel.json'), 'utf8')) as { drafts: Record<string, string> };
    expect(saved.drafts[id]).toBe('One\n\nTwo\n\nunsent still');
    expect(t.given()).toBe(1);
  });
});
