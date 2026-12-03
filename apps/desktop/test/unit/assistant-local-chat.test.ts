/**
 * A chat that was with a model on this computer never goes on with a cloud app (#710; S21): a cloud app picked in it starts
 * a new one, and nothing of it goes along. Every way a message can reach a session, against what each session was given.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyState, type AssistantAttachment, type AssistantMessage, type AssistantProvider, type AssistantThread, type State } from '@chord/core';
import type { AssistantView } from '@chord/ipc';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false }, shell: {}, clipboard: {}, BrowserWindow: class {}, WebContentsView: class {}, net: {}, nativeImage: {}, ClipboardItem: class {} }));
/** Every session made, with what it was made with and given; none answers by itself. */
interface Fake {
  provider: AssistantProvider;
  sent: string[];
  resumeId: string | null;
  events: { onText(text: string): void; onTurnEnd(outcome: unknown): void; onExit(error: unknown): void; onSessionId(id: string): void };
}
const made = vi.hoisted(() => [] as unknown[]);
const session = vi.hoisted(() => (provider: string) =>
  class {
    readonly provider = provider;
    readonly sent: string[] = [];
    alive = true;
    busy = false;
    readonly resumeId: string | null;
    constructor(
      options: { resumeId?: string | null },
      readonly events: Fake['events'],
    ) {
      this.resumeId = options.resumeId ?? null;
      made.push(this);
    }
    send(text: string) {
      this.sent.push(text);
      this.busy = true;
    }
    stop() {
      if (!this.busy) return;
      this.busy = false;
      this.events.onTurnEnd({ status: 'interrupted' });
    }
    close() {
      this.stop();
      this.alive = false;
    }
  });
vi.mock('../../src/main/assistant/claude', () => ({ ClaudeSession: session('claude') }));
vi.mock('../../src/main/assistant/codex', () => ({ CodexSession: session('codex') }));
vi.mock('../../src/main/assistant/ollama', async (actual) => ({ ...(await actual<Record<string, unknown>>()), OllamaSession: session('ollama') }));
const { AssistantService } = await import('../../src/main/assistant/service');
const { Store } = await import('../../src/main/store');

const theme = { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' as const };
const dirs: string[] = [];
const opening: Promise<unknown>[] = [];
afterEach(async () => {
  await Promise.allSettled(opening.splice(0));
  made.length = 0;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
});

/** Words that are the local chat's, in each way they could travel. */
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
      return {};
    },
  };
  const start = () => {
    const browser = { store, allWindows: [{ id: 'w1', isPrivate: false, window: { isMinimized: () => false, isDestroyed: () => true } }], peeks: { isOpen: () => false }, tabs: { get: () => undefined }, assistantBars: false };
    const service = new AssistantService(browser as never, persistence as never, dir);
    const inner = service as unknown as { opened: Promise<void>; statuses: Record<string, unknown>; launches: Record<string, unknown>; pending: Map<string, unknown[]>; panel(w: string): { extra: string[] }; imagesToSend: unknown };
    opening.push(inner.opened);
    for (const p of ['claude', 'codex', 'ollama']) inner.statuses[p] = { provider: p, installed: true, signedIn: true, version: '2.1.0', models: p === 'ollama' ? [{ name: 'm:1b', bytes: 1e9 }] : null };
    inner.launches['claude'] = inner.launches['codex'] = { command: 'x', prefix: [], env: {} };
    const act = (action: Record<string, unknown>) => service.act('w1', action as never);
    const view = (): Promise<AssistantView> => service.view('w1', true);
    return { service, inner, act, view };
  };
  const of = (p: string) => (made as Fake[]).filter((s) => s.provider === p);
  /** Everything a cloud app was ever given. */
  const cloud = () => [...of('claude'), ...of('codex')].flatMap((s) => [...s.sent, s.resumeId ?? '']).join('\n');
  const answer = async (p: string, text: string, status = 'done') => {
    const s = of(p).at(-1)! as Fake & { busy: boolean };
    s.events.onText(text);
    s.busy = false;
    s.events.onTurnEnd({ status, ...(status === 'error' ? { error: { kind: 'other', message: 'no' } } : {}) });
    await settle();
  };
  return { store, threads, extra, start, of, cloud, answer };
}
/** Long enough for a message to reach its session: it writes a file on the way. */
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 5));
};
const NOTE = 'This chat stayed on this computer, so Claude Code starts a new one.';
const pickClaude = { do: 'model', provider: 'claude', model: 'opus' };

/** A local chat with a question, an attached tab, and an answer. */
async function localChat() {
  const t = setup();
  const app = t.start();
  await app.inner.opened;
  await app.act({ do: 'attach', nodeId: t.extra });
  await app.act({ do: 'send', text: `I live in ${SECRET}` });
  await settle();
  await t.answer('ollama', `So you live in ${SECRET}.`);
  const local = (await app.view()).thread!;
  expect(local.provider).toBe('ollama');
  return { ...t, ...app, local: local.id! };
}

describe('a cloud app picked in a chat that was on this computer', () => {
  it('starts a new chat, says why, and is given nothing of the old one', async () => {
    const t = await localChat();
    await t.act({ do: 'draft', text: `and ${SECRET} too`, threadId: t.local });
    t.inner.pending.set('w1', [{ image: { id: 'i' } }]);
    await t.act(pickClaude);
    const now = await t.view();
    expect(now).toMatchObject({ thread: { id: null, provider: 'claude', model: 'opus' }, note: NOTE, messages: [], queue: [], draft: '', pendingImages: [], continueFrom: { id: t.local } });
    // The tab on screen shows as it does over any new chat; the one added in the old chat is gone.
    expect(now.attachments.map((a) => a.url)).toEqual(['https://on-screen.example/']);
    expect(now.firstUse).toBe(true);
    await t.act({ do: 'send', text: 'Hello' });
    await settle();
    expect(t.of('claude')).toHaveLength(1);
    expect(t.of('claude')[0]!.sent).toEqual(['Hello\n\nAttached: tab t1 · on-screen.example']);
    expect(t.cloud()).not.toContain(SECRET);
    const after = await t.view();
    // The line stays over the new chat. The old one is as it was, still local.
    expect(after.messages[0]!.body).toEqual({ role: 'divider', text: NOTE });
    expect(after.thread).toMatchObject({ provider: 'claude', model: 'opus' });
    expect(t.threads.get(t.local)!.thread.provider).toBe('ollama');
    expect(t.threads.get(t.local)!.messages).toHaveLength(2);
    // What new chats use isn't changed by it.
    expect(t.store.state.settings.assistant).toMatchObject({ provider: 'ollama', model: 'm:1b' });
    await t.act({ do: 'new' });
    expect(await t.view()).toMatchObject({ thread: { id: null, provider: 'ollama' }, note: null });
  });

  it('the choice in Settings doesn’t move the chat: it stays local, and new chats use it', async () => {
    const t = await localChat();
    t.store.dispatch({ t: 'settings.set', settings: { assistant: { provider: 'claude', model: null } } });
    expect((await t.view()).thread).toMatchObject({ id: t.local, provider: 'ollama' });
    await t.act({ do: 'send', text: 'And now?' });
    await settle();
    expect(t.of('ollama').at(-1)!.sent.at(-1)).toContain('And now?');
    await t.answer('ollama', 'Here.');
    // The local models turned off too: it says so, and no other app answers.
    t.store.dispatch({ t: 'settings.set', settings: { assistant: { localModels: false } } });
    await t.act({ do: 'send', text: 'Still?' });
    await settle();
    expect((await t.view()).error!.message).toContain('Models on this computer are off');
    await t.act({ do: 'retry' });
    await settle();
    expect([...t.of('claude'), ...t.of('codex')]).toEqual([]);
  });

  it('a retry stays here; after the pick there’s nothing to retry', async () => {
    const t = await localChat();
    await t.act({ do: 'send', text: `Again, ${SECRET}` });
    await settle();
    await t.answer('ollama', '', 'error');
    await t.act({ do: 'retry' });
    await settle();
    expect(t.of('ollama').at(-1)!.sent.at(-1)).toContain(`Again, ${SECRET}`);
    await t.answer('ollama', '', 'error');
    await t.act(pickClaude);
    await t.act({ do: 'retry' });
    await settle();
    expect(t.cloud()).toBe('');
  });

  it('an edited message: the box’s text, saved or sent a moment late, stays with the old chat', async () => {
    const t = await localChat();
    await t.act(pickClaude);
    // As the box does: what was typed there is saved as that chat's, and Enter pressed just before the new one showed.
    await t.act({ do: 'draft', text: `I moved from ${SECRET}`, threadId: t.local });
    expect((await t.view()).draft).toBe('');
    await t.act({ do: 'send', text: `I moved from ${SECRET} today`, threadId: t.local });
    await settle();
    expect(t.cloud()).toBe('');
    expect(await t.view()).toMatchObject({ thread: { id: null }, messages: [], draft: '' });
    await t.act({ do: 'continue' });
    expect(await t.view()).toMatchObject({ thread: { id: t.local, provider: 'ollama' }, draft: `I moved from ${SECRET} today` });
  });

  it('a queued message goes to the model it was for, in its own chat', async () => {
    const t = await localChat();
    await t.act({ do: 'send', text: 'First' });
    await settle();
    await t.act({ do: 'send', text: `Second, ${SECRET}` });
    expect((await t.view()).queue).toEqual([`Second, ${SECRET}`]);
    await t.act(pickClaude);
    await settle();
    expect(await t.view()).toMatchObject({ thread: { id: null }, queue: [], busy: false });
    await vi.waitFor(() => expect(t.of('ollama').flatMap((s) => s.sent).join('\n')).toContain(`Second, ${SECRET}`));
    expect(t.cloud()).toBe('');
  });

  it('a chat brought back after a restart', async () => {
    const t = await localChat();
    const again = t.start();
    await again.inner.opened;
    expect((await again.view()).thread).toMatchObject({ id: t.local, provider: 'ollama' });
    await again.act(pickClaude);
    expect(await again.view()).toMatchObject({ thread: { id: null, provider: 'claude' }, note: NOTE });
    await again.act({ do: 'send', text: 'Hello' });
    await settle();
    expect(t.cloud()).toContain('Hello');
    expect(t.cloud()).not.toContain(SECRET);
  });

  it('*Make it with Codex*, if a page gets a local model to write its mark: a new chat, and nothing sent', async () => {
    const t = await localChat();
    await t.act({ do: 'makeWithCodex' });
    await settle();
    expect(await t.view()).toMatchObject({ thread: { id: null, provider: 'codex' }, note: 'This chat stayed on this computer, so Codex starts a new one.' });
    expect(t.cloud()).toBe('');
  });

  it('a chat begun with a cloud app, then local: part of it stayed here', async () => {
    const t = setup([], 'claude');
    const app = t.start();
    await app.inner.opened;
    await app.act({ do: 'send', text: 'Hello' });
    await settle();
    await t.answer('claude', 'Hi.');
    // Picked and not used yet: back to Claude is the same chat.
    await app.act({ do: 'model', provider: 'ollama', model: 'm:1b' });
    await app.act(pickClaude);
    expect(await app.view()).toMatchObject({ thread: { provider: 'claude' }, note: null });
    expect((await app.view()).messages).not.toEqual([]);
    await app.act({ do: 'model', provider: 'ollama', model: 'm:1b' });
    await app.act({ do: 'send', text: `I live in ${SECRET}` });
    await settle();
    await t.answer('ollama', SECRET);
    await app.act(pickClaude);
    expect(await app.view()).toMatchObject({ thread: { id: null }, note: 'Part of this chat stayed on this computer, so Claude Code starts a new one.' });
    await app.act({ do: 'send', text: 'Hello again' });
    await settle();
    expect(t.cloud()).not.toContain(SECRET);
  });

  it('a local model picked as a message is on its way to Claude: the chat has been local from there', async () => {
    const t = setup([], 'claude');
    const app = t.start();
    await app.inner.opened;
    const sending = app.act({ do: 'send', text: `I live in ${SECRET}` });
    // The thread is there before its session is: the pick lands between the two.
    while (!(await app.view()).thread?.id) await new Promise((r) => setImmediate(r));
    await app.act({ do: 'model', provider: 'ollama', model: 'm:1b' });
    await sending;
    await settle();
    const went = t.of('ollama').some((s) => s.sent.length > 0);
    if (went) await t.answer('ollama', SECRET);
    await app.act(pickClaude);
    // Whichever of the two got it: what a local model got never goes on to Claude.
    expect((await app.view()).thread!.id === null).toBe(went);
  });

  it('a saved chat whose record says it was here, under a cloud app’s name: no session is made for it', async () => {
    const thread: AssistantThread = { id: 't1', chordId: 'c1', title: 'x', provider: 'claude', model: null, providerSessionId: 'abcdefgh-1234', scope: 'ask', createdAt: Date.now(), updatedAt: Date.now(), lastUsedAt: Date.now() };
    const attachments: AssistantAttachment[] = [];
    const t = setup([{ thread, messages: [{ id: 'm1', threadId: 't1', createdAt: 1, body: { role: 'user', text: SECRET, attachments, local: true } }] }], 'claude');
    const app = t.start();
    await app.inner.opened;
    await app.act({ do: 'send', text: 'Go on' });
    await settle();
    expect(made).toEqual([]);
    expect((await app.view()).error!.message).toBe('This chat stayed on this computer, so Claude Code can’t go on with it. Start a new chat.');
  });
});
