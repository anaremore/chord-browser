/**
 * What the assistant's service writes down of where a chat's contents came from and where they went (S23 slice 1a; the threat
 * checklist's rows in brackets), against what each app was really given.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sitesBehind, appOf, localPart, marksOf, sessionsOf, stayedHere, type AssistantMessage, type AssistantProvider, type AssistantThread } from '@chord/core';
import { describe, expect, it, vi } from 'vitest';
import { BoxWords } from '../../src/renderer/shell/box-words';
import { settle, setup, tool } from './assistant-chat-kit';

const codex = { do: 'model', provider: 'codex', model: null };
const claude = { do: 'model', provider: 'claude', model: null };
const PAGE = 'https://mail.example/inbox';

const started = async (provider: AssistantProvider, saved: Parameters<typeof setup>[0] = []) => {
  const t = setup(saved, provider);
  const app = t.start();
  await app.inner.opened;
  const ask = async (text: string) => {
    await app.act({ do: 'send', text });
    await settle();
  };
  /** The chat as it's saved. */
  const chat = () => [...t.threads.values()].at(-1)!;
  const texts = () => chat().messages.filter((m) => m.body.role === 'user' || m.body.role === 'assistant');
  const own = app.service as unknown as { persistence: { assistant(op: { op: string; message?: AssistantMessage }): Promise<unknown> }; root: string; drop(id: string): void; left: { provider: string; id: string }[] };
  return { ...t, ...app, own, ask, chat, texts, marks: () => texts().map((m) => marksOf(m)) };
};
/** A page's text, from there. */
const reads = (...urls: string[]) => (tool.answer = () => ({ text: `{"content":"words of ${urls[0]}"}`, from: sitesBehind(urls) }));

const picture = { mime: 'image/jpeg' as const, width: 1, height: 1, bytes: Buffer.from('a picture'), thumb: Buffer.from('t') };

describe('a chat with a model on this computer', () => {
  it('nothing of it has left, its question went to nobody, and each answer has every page that session was told of (B1, B2)', async () => {
    const t = await started('ollama');
    await t.ask('What does it say?');
    reads(PAGE);
    await t.of('ollama')[0]!.events.onTool('read_tab', { tab_id: 't1' });
    await t.answer('ollama', 'A summary.');
    await t.ask('Tell me a joke');
    await t.answer('ollama', 'A joke.');
    const [question, summary, next, joke] = t.marks();
    const all = ['on-screen.example', 'mail.example'];
    expect(question).toEqual({ by: 'unknown', from: [], sent: [] });
    expect(summary).toEqual({ by: { app: 'ollama', model: 'm:1b', here: true }, from: all, sent: [] });
    expect(next).toEqual({ by: 'unknown', from: [], sent: [] });
    expect(joke!.from).toEqual(all);
    expect(t.chat().thread.left).toBe(false);
    expect(stayedHere(t.chat().thread, t.chat().messages)).toBe(true);
    // For a Chord with only the stopgap: still a local chat (G12).
    expect(localPart('ollama', t.chat().messages)).toBe('all');
    // None of it is the panel's.
    expect(JSON.stringify(await t.view())).not.toMatch(/"(by|sent|from)":/);
  });

  it('a new session (idle, another model, a relaunch) starts with all of it behind it (B3, B4, B6)', async () => {
    const t = await started('ollama');
    await t.ask('What does it say?');
    reads(PAGE);
    await t.of('ollama')[0]!.events.onTool('read_tab', { tab_id: 't1' });
    await t.answer('ollama', 'A summary.');
    t.own.drop(t.chat().thread.id);
    await t.ask('And now?');
    await t.answer('ollama', 'More.');
    expect(t.of('ollama')).toHaveLength(2);
    expect(t.marks().at(-1)!.from).toContain('mail.example');
    const next = t.start();
    await next.inner.opened;
    await next.act({ do: 'send', text: 'After a relaunch' });
    await settle();
    await t.answer('ollama', 'Still here.');
    expect(t.marks().at(-1)!.from).toContain('mail.example');
    expect(t.chat().thread.left).toBe(false);
  });

  it('what it’s about to be told is saved first, also for a reply that never has words; if that fails, it isn’t told (B7)', async () => {
    const t = await started('ollama');
    await t.ask('What does it say?');
    const session = t.of('ollama')[0]!;
    const told = () => appOf(t.chat().thread, 'ollama').told;
    reads(PAGE);
    let seen: unknown;
    await session.events.onTool('read_tab', { tab_id: 't1' }).then((out) => (seen = [out.text, told()]));
    expect(seen).toEqual([`{"content":"words of ${PAGE}"}`, ['on-screen.example', 'mail.example']]);
    // Stopped with no words: the next answer still has it behind it.
    await t.act({ do: 'stop' });
    await settle();
    await t.ask('Something else');
    await t.answer('ollama', 'Done.');
    expect(t.marks().at(-1)!.from).toContain('mail.example');
    // Not saved, not told; and asked again, it's saved again.
    await t.ask('And this?');
    const real = t.own.persistence.assistant;
    t.own.persistence.assistant = async (op) => (op.op === 'saveThread' ? Promise.reject(new Error('disk full')) : real(op));
    reads('https://bank.example/');
    const refused = await t.of('ollama').at(-1)!.events.onTool('read_tab', { tab_id: 't1' });
    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).not.toContain('bank.example');
    expect(told()).not.toContain('bank.example');
    t.own.persistence.assistant = real;
    expect((await t.of('ollama').at(-1)!.events.onTool('read_tab', { tab_id: 't1' })).text).toContain('bank.example');
    expect(told()).toContain('bank.example');
  });

  it('two reads at once are each saved before they’re given', async () => {
    const t = await started('ollama');
    await t.ask('Compare them');
    const session = t.of('ollama')[0]!;
    tool.answer = (_name, args) => ({ text: String(args['tab_id']), from: [`${String(args['tab_id'])}.example`] });
    const seen = await Promise.all(['a', 'b', 'a'].map(async (id) => [(await session.events.onTool('read_tab', { tab_id: id })).text, appOf(t.chat().thread, 'ollama').told]));
    for (const [id, told] of seen) expect(told).toContain(`${String(id)}.example`);
    // The same page twice, its save still on its way: neither is given before it has landed.
    const real = t.own.persistence.assistant;
    let land = () => {};
    const slow = new Promise<void>((r) => (land = r));
    t.own.persistence.assistant = async (op) => {
      if (op.op === 'saveThread') await slow;
      return real(op);
    };
    const given: string[] = [];
    const both = ['c', 'c'].map(async (id) => given.push((await session.events.onTool('read_tab', { tab_id: id })).text!));
    await new Promise((r) => setTimeout(r, 20));
    expect(given).toEqual([]);
    land();
    await Promise.all(both);
    expect(given).toEqual(['c', 'c']);
  });

  it('a page that moved on while it was read: all of its addresses; a tool that says none: unknown, from then on (C2, B11)', async () => {
    const t = await started('ollama');
    await t.ask('What does it say?');
    reads('https://news.example/', 'https://bank.example/after', 'https://news.example/');
    await t.of('ollama')[0]!.events.onTool('read_tab', { tab_id: 't1' });
    await t.answer('ollama', 'One.');
    expect(t.marks().at(-1)!.from).toEqual(['on-screen.example', 'news.example', 'bank.example']);
    await t.ask('And?');
    tool.answer = () => ({ text: 'x' });
    await t.of('ollama')[0]!.events.onTool('read_tab', { tab_id: 't1' });
    await t.answer('ollama', 'Two.');
    expect(t.marks().at(-1)!.from).toBe('unknown');
  });

  it('a model that answered from another computer: the question has left, and nobody can say who has it (F8)', async () => {
    const t = await started('ollama');
    await t.ask('Where do you run?');
    const s = t.of('ollama')[0]!;
    s.busy = false;
    s.events.onTurnEnd({ status: 'error', error: { kind: 'model', message: 'It left.', left: true } });
    await settle();
    expect(t.marks().map((m) => m.sent)).toEqual(['unknown', 'unknown']);
    expect(t.marks().at(-1)!.by).toBe('unknown');
    expect(t.chat().thread).not.toHaveProperty('left');
    // Never cleared, whatever is answered here after.
    await t.ask('Hello?');
    await t.answer('ollama', 'Hi.');
    expect(stayedHere(t.chat().thread, t.chat().messages)).toBe(false);
  });
});

describe('a chat with a cloud app', () => {
  it('its messages say who was given them, before they go; if that can’t be saved, nothing goes (A10)', async () => {
    const t = await started('claude');
    const real = t.own.persistence.assistant;
    t.own.persistence.assistant = async (op) => (op.op === 'saveGiven' ? Promise.reject(new Error('disk full')) : real(op));
    await t.ask('Hello');
    expect(t.of('claude').flatMap((s) => s.sent)).toEqual([]);
    expect((await t.view()).error!.message).toContain('nothing was sent');
    expect(t.marks()[0]!.sent).toEqual([]);
    expect(t.chat().thread.left).toBe(false);
    t.own.persistence.assistant = async (op) => {
      // It's written down, and only then given.
      if (op.op === 'saveGiven') expect(t.of('claude').flatMap((s) => s.sent)).toEqual([]);
      return real(op);
    };
    await t.act({ do: 'retry' });
    await settle();
    expect(t.of('claude').flatMap((s) => s.sent)).toHaveLength(1);
    await t.answer('claude', 'Hi.');
    expect(t.marks().at(-2)!.sent).toEqual([{ app: 'claude', at: expect.any(Number), request: true }]);
    expect(t.marks().at(-1)).toMatchObject({ by: { app: 'claude', here: false }, sent: [{ app: 'claude' }], from: ['on-screen.example'] });
    expect(t.chat().thread).not.toHaveProperty('left');
  });

  // Between two cloud apps everything goes as it did, through toCloud(). What's new is that each goes on with its own session (G5).
  it('switched to Codex and back: each has its own session, gets what it hasn’t seen and nothing twice, and Delete deletes both', async () => {
    const t = await started('claude');
    await t.ask('One');
    t.of('claude')[0]!.events.onSessionId('claude-session-1');
    await t.answer('claude', 'First.');
    await t.act(codex);
    await t.ask('Two');
    expect(t.of('codex')[0]!.sent[0]).toContain('"text":"One"');
    expect(t.of('codex')[0]!.sent[0]).toContain('"text":"First."');
    t.of('codex')[0]!.events.onSessionId('codex-session-1');
    await t.answer('codex', 'Second.');
    await t.act(claude);
    expect(t.own.left).toEqual([]);
    await t.ask('Three');
    const back = t.of('claude').at(-1)!;
    expect(back.resumeId).toBe('claude-session-1');
    expect(JSON.parse(back.sent[0]!.split('\n\n')[0]!)).toMatchObject({ turns: [{ text: 'Two' }, { text: 'Second.' }] });
    await t.answer('claude', 'Third.');
    await t.ask('Four');
    expect(back.sent[1]).toMatch(/^Four/);
    await t.answer('claude', 'Fourth.');
    expect(sessionsOf(t.chat().thread).map((s) => s.id).sort()).toEqual(['claude-session-1', 'codex-session-1']);
    // After a relaunch too.
    const next = t.start();
    await next.inner.opened;
    await next.act(codex);
    await next.act({ do: 'send', text: 'Five' });
    await settle();
    expect(t.of('codex').at(-1)!.resumeId).toBe('codex-session-1');
    expect(t.of('codex').at(-1)!.sent[0]).toContain('"text":"Third."');
    expect(t.of('codex').at(-1)!.sent[0]).not.toContain('"text":"Second."');
    await t.answer('codex', 'Fifth.');
    const deleted: string[] = [];
    (next.service as unknown as { deleteProviderCopy(c: { providerSessionId: string }): Promise<boolean> }).deleteProviderCopy = async (c) => Boolean(deleted.push(c.providerSessionId));
    await next.act({ do: 'delete', threadId: t.chat().thread.id });
    await vi.waitFor(() => expect(deleted.sort()).toEqual(['claude-session-1', 'codex-session-1']));
  });

  it('a message whose save failed takes nothing with it: the next one brings what the app hasn’t seen', async () => {
    const t = await started('claude');
    await t.ask('One');
    t.of('claude')[0]!.events.onSessionId('claude-session-1');
    await t.answer('claude', 'First.');
    await t.act(codex);
    await t.ask('Two');
    await t.answer('codex', 'Second.');
    await t.act(claude);
    const real = t.own.persistence.assistant;
    t.own.persistence.assistant = async (op) => (op.op === 'saveGiven' ? Promise.reject(new Error('disk full')) : real(op));
    await t.ask('Three');
    t.own.persistence.assistant = real;
    await t.ask('Four');
    expect(JSON.parse(t.of('claude').at(-1)!.sent[0]!.split('\n\n')[0]!)).toMatchObject({ turns: [{ text: 'Two' }, { text: 'Second.' }] });
    expect(t.chat().messages.map((m) => [(m.body as { text: string }).text, marksOf(m).sent]).find(([text]) => text === 'Three')![1]).toEqual([]);
  });

  // S1 of the review: the marks are written, then it doesn't go after all.
  it.each<[string, (t: Awaited<ReturnType<typeof started>>) => unknown]>([
    ['Stop, as they’re saved', (t) => t.act({ do: 'stop' })],
    ['its session let go of, as they’re saved', (t) => t.own.drop(t.chat().thread.id)],
  ])('%s: nothing says it went, on the disk too, and the app gets it the next time', async (what, meanwhile) => {
    const t = await started('claude');
    await t.ask('One');
    t.of('claude')[0]!.events.onSessionId('claude-session-1');
    await t.answer('claude', 'First.');
    await t.act(codex);
    await t.ask('Two');
    await t.answer('codex', 'Second.');
    await t.act(claude);
    const real = t.own.persistence.assistant;
    let held: (() => void) | null = null;
    t.own.persistence.assistant = async (op) => {
      const out = await real(op);
      if (op.op === 'saveGiven' && !held) await new Promise<void>((r) => (held = r));
      return out;
    };
    const sending = t.act({ do: 'send', text: 'Three' });
    await vi.waitFor(() => expect(held).not.toBeNull());
    await meanwhile(t);
    held!();
    await sending;
    await settle();
    if (what.startsWith('Stop')) {
      expect(t.of('claude').slice(1).flatMap((s) => s.sent)).toEqual([]);
      await vi.waitFor(() => expect(marksOf(t.texts().find((m) => (m.body as { text: string }).text === 'Three')!).sent).toEqual([]));
      expect(marksOf(t.texts().find((m) => (m.body as { text: string }).text === 'Two')!).sent).toEqual([{ app: 'codex', at: expect.any(Number), request: true }]);
      // A relaunch reads it so.
      const next = t.start();
      await next.inner.opened;
      await next.act({ do: 'send', text: 'Four' });
      await settle();
    }
    const last = t.of('claude').at(-1)!;
    expect(last.sent).toHaveLength(1);
    expect(JSON.parse(last.sent[0]!.split('\n\n')[0]!)).toMatchObject({ turns: [{ text: 'Two' }, { text: 'Second.' }] });
  });

  // S2 of the other review: an undo takes back what its own call set, and nothing that came while it was saved.
  it('a local model picked as a message to Codex is saved: what went with the pick stays gone, in memory and on the disk', async () => {
    const t = await started('claude');
    await t.ask('One');
    t.of('claude')[0]!.events.onSessionId('claude-session-1');
    await t.answer('claude', 'First.');
    await t.act(codex);
    await t.ask('Two');
    t.of('codex')[0]!.events.onSessionId('codex-session-1');
    await t.answer('codex', 'Second.');
    const real = t.own.persistence.assistant;
    let held: (() => void) | null = null;
    t.own.persistence.assistant = async (op) => {
      const out = await real(op);
      if (op.op === 'saveGiven' && !held) await new Promise<void>((r) => (held = r));
      return out;
    };
    const sending = t.act({ do: 'send', text: 'Three' });
    await vi.waitFor(() => expect(held).not.toBeNull());
    await t.act({ do: 'model', provider: 'ollama', model: 'm:1b' });
    expect(sessionsOf(t.chat().thread)).toEqual([]);
    held!();
    await sending;
    await settle();
    expect(t.of('ollama').at(-1)!.sent.join()).toContain('Three');
    const inMemory = ([...t.inner.threads.values()].at(-1) as unknown as { thread: AssistantThread }).thread;
    for (const thread of [inMemory, t.chat().thread]) {
      expect(sessionsOf(thread)).toEqual([]);
      expect(appOf(thread, 'codex').asked).toBe(t.texts()[2]!.id);
    }
    // It went to nobody, and the first question is still the one Claude and Codex were given.
    expect(marksOf(t.texts().find((m) => (m.body as { text: string }).text === 'Three')!).sent).toEqual([]);
    expect(marksOf(t.texts()[0]!).sent).toMatchObject([{ app: 'claude', request: true }, { app: 'codex' }]);
  });

  it('Stop as a message is saved, and another sent at once: the second brings what the first took back', async () => {
    const t = await started('claude');
    await t.ask('One');
    t.of('claude')[0]!.events.onSessionId('claude-session-1');
    await t.answer('claude', 'First.');
    await t.act(codex);
    await t.ask('Two');
    await t.answer('codex', 'Second.');
    await t.act(claude);
    const real = t.own.persistence.assistant;
    let held: (() => void) | null = null;
    t.own.persistence.assistant = async (op) => {
      const out = await real(op);
      if (op.op === 'saveGiven' && !held) await new Promise<void>((r) => (held = r));
      return out;
    };
    const first = t.act({ do: 'send', text: 'Three' });
    await vi.waitFor(() => expect(held).not.toBeNull());
    await t.act({ do: 'stop' });
    const second = t.act({ do: 'send', text: 'Four' });
    await new Promise((r) => setTimeout(r, 20));
    held!();
    await Promise.all([first, second]);
    await settle();
    const last = t.of('claude').at(-1)!;
    expect(last.sent).toHaveLength(1);
    expect(JSON.parse(last.sent[0]!.split('\n\n')[0]!)).toMatchObject({ turns: [{ text: 'Two' }, { text: 'Second.' }] });
  });

  it('taken back, with the app’s row written again meanwhile: the newer stays', async () => {
    const t = await started('claude');
    const real = t.own.persistence.assistant;
    let held: (() => void) | null = null;
    t.own.persistence.assistant = async (op) => {
      const out = await real(op);
      if (op.op === 'saveGiven' && !held) await new Promise<void>((r) => (held = r));
      return out;
    };
    const sending = t.act({ do: 'send', text: 'One' });
    await vi.waitFor(() => expect(held).not.toBeNull());
    const { thread } = [...t.inner.threads.values()].at(-1) as unknown as { thread: AssistantThread };
    thread.apps = [{ ...appOf(thread, 'claude'), asked: 'a newer one', held: ['bank.example'] }];
    await t.act({ do: 'stop' });
    held!();
    await sending;
    expect(appOf(thread, 'claude')).toMatchObject({ asked: 'a newer one', held: ['bank.example'] });
  });

  it('deleted as a message’s marks are saved: it never goes, and the chat isn’t written again', async () => {
    const t = await started('claude');
    const real = t.own.persistence.assistant;
    let held: (() => void) | null = null;
    const ops: string[] = [];
    t.own.persistence.assistant = async (op) => {
      ops.push(op.op);
      const out = await real(op);
      if (op.op === 'saveGiven' && !held) await new Promise<void>((r) => (held = r));
      return out;
    };
    const sending = t.act({ do: 'send', text: 'One' });
    await vi.waitFor(() => expect(held).not.toBeNull());
    const id = t.chat().thread.id;
    await t.act({ do: 'delete', threadId: id });
    ops.length = 0;
    held!();
    await sending;
    await settle();
    expect(t.of('claude').flatMap((s) => s.sent)).toEqual([]);
    expect(ops.filter((op) => op.startsWith('save'))).toEqual([]);
    expect(t.threads.has(id)).toBe(false);
  });

  it('a message whose marks can’t be saved after another of the chat has gone: it isn’t said to have stayed here', async () => {
    const t = await started('claude');
    const real = t.own.persistence.assistant;
    t.own.persistence.assistant = async (op) => (op.op === 'saveGiven' ? Promise.reject(new Error('disk full')) : real(op));
    await t.ask('One');
    const thread = () => ([...t.inner.threads.values()].at(-1) as unknown as { thread: AssistantThread }).thread;
    expect(thread().left).toBe(false);
    // As it's being saved, something else says it went.
    t.own.persistence.assistant = async (op) => {
      if (op.op !== 'saveGiven') return real(op);
      const asked = [...t.inner.threads.values()].at(-1) as unknown as { messages: AssistantMessage[] };
      const one = asked.messages.find((m) => m.body.role === 'user')!;
      one.body = { ...one.body, sent: [{ app: 'codex', at: 1 }] } as never;
      throw new Error('disk full');
    };
    await t.ask('Two');
    expect(thread()).not.toHaveProperty('left');
  });

  it('a page’s save that fails late takes back only its own: what was written since stays (N1)', async () => {
    const t = await started('claude');
    await t.ask('One');
    const session = t.of('claude')[0]!;
    const real = t.own.persistence.assistant;
    let fail: (() => void) | null = null;
    t.own.persistence.assistant = async (op) => {
      if (op.op !== 'saveThread') return real(op);
      await new Promise<void>((_ok, no) => (fail = () => no(new Error('disk full'))));
    };
    reads(PAGE);
    const late = session.events.onTool('read_tab', { tab_id: 't1' });
    await vi.waitFor(() => expect(fail).not.toBeNull());
    // Another write of the app's row, with more in it, lands meanwhile.
    const { thread } = [...t.inner.threads.values()][0] as unknown as { thread: AssistantThread };
    thread.apps = thread.apps!.map((a) => ({ ...a, told: [...(a.told as string[]), 'later.example'] }));
    fail!();
    expect((await late).isError).toBe(true);
    expect(appOf(thread, 'claude').told).toContain('later.example');
    t.own.persistence.assistant = real;
  });

  it('another app picked as a page is read: it’s written down for the app that read it, not for the one the chat has now', async () => {
    const t = await started('claude');
    await t.ask('One');
    let land = () => {};
    tool.answer = () => new Promise((r) => (land = () => r({ text: 'x', from: ['mail.example'] })));
    const reading = t.of('claude')[0]!.events.onTool('read_tab', { tab_id: 't1' });
    await new Promise((r) => setTimeout(r, 5));
    await t.act(codex);
    land();
    await reading;
    const { thread } = [...t.inner.threads.values()].at(-1) as unknown as { thread: AssistantThread };
    expect(appOf(thread, 'claude').told).toContain('mail.example');
    expect(appOf(thread, 'codex').told).not.toContain('mail.example');
  });

  it('an app’s id whose save failed is saved as Chord quits: Delete gives its copy back after a relaunch', async () => {
    const t = await started('codex');
    await t.ask('One');
    const real = t.own.persistence.assistant;
    t.own.persistence.assistant = async (op) => (op.op === 'saveThread' ? Promise.reject(new Error('disk full')) : real(op));
    t.of('codex')[0]!.events.onSessionId('codex-session-1');
    await settle();
    t.own.persistence.assistant = real;
    expect(t.chat().thread.providerSessionId).toBeNull();
    await t.service.quit();
    expect(sessionsOf(t.chat().thread)).toEqual([{ app: 'codex', id: 'codex-session-1' }]);
  });

  it('back with an app, its own session is the chat’s on the disk, which is what an older Chord goes on with', async () => {
    const t = await started('claude');
    await t.ask('One');
    t.of('claude')[0]!.events.onSessionId('claude-session-1');
    await t.answer('claude', 'First.');
    await t.act(codex);
    expect(t.chat().thread.providerSessionId).toBeNull();
    await t.act(claude);
    expect(t.chat().thread).toMatchObject({ provider: 'claude', providerSessionId: 'claude-session-1' });
  });

  it('a chat deleted as a page was read for it isn’t saved again', async () => {
    const t = await started('claude');
    await t.ask('One');
    const id = t.chat().thread.id;
    let land = () => {};
    tool.answer = () => new Promise((r) => (land = () => r({ text: 'x', from: [PAGE] })));
    const reading = t.of('claude')[0]!.events.onTool('read_tab', { tab_id: 't1' });
    await new Promise((r) => setTimeout(r, 5));
    await t.act({ do: 'delete', threadId: id });
    land();
    expect((await reading).isError).toBe(true);
    await settle();
    expect(t.threads.has(id)).toBe(false);
  });

  it('a chat this Chord knew had stayed here, gone on with in an older one: something may have left, for good', async () => {
    const t = await started('ollama');
    await t.ask('One');
    await t.answer('ollama', 'First.');
    expect(t.chat().thread.left).toBe(false);
    // 0.17.1 writes turns with no marks, and leaves the rest of the chat's row as it is.
    t.chat().messages.push({ id: 'z', threadId: t.chat().thread.id, createdAt: Date.now(), body: { role: 'user', text: 'Asked elsewhere', attachments: [] } });
    const next = t.start();
    await next.inner.opened;
    await next.act({ do: 'send', text: 'Two' });
    await settle();
    expect(t.chat().thread).not.toHaveProperty('left');
  });

  it('nothing of the chat is in what an app is started with: its options, its instructions, its folder (A12)', async () => {
    const t = await started('claude');
    await t.ask('MARKER of a question');
    await t.answer('claude', 'MARKER of an answer');
    await t.act(codex);
    await t.ask('And now?');
    for (const s of [...t.of('claude'), ...t.of('codex')]) expect(JSON.stringify(s.options)).not.toMatch(/MARKER|on-screen/);
    for (const folder of ['instructions', 'empty']) for (const file of readdirSync(join(t.own.root, folder))) expect(readFileSync(join(t.own.root, folder, file), 'utf8'), file).not.toMatch(/MARKER|on-screen/);
    // It's in the message, and only there.
    expect(t.of('codex')[0]!.sent[0]).toContain('MARKER of an answer');
  });

  it('a local model picked in it: no cloud app goes on with it, so both copies go', async () => {
    const t = await started('claude');
    await t.ask('One');
    t.of('claude')[0]!.events.onSessionId('claude-session-1');
    await t.answer('claude', 'First.');
    await t.act(codex);
    await t.ask('Two');
    t.of('codex')[0]!.events.onSessionId('codex-session-1');
    await t.answer('codex', 'Second.');
    const deleted: string[] = [];
    (t.service as unknown as { deleteProviderCopy(c: { providerSessionId: string }): Promise<boolean> }).deleteProviderCopy = async (c) => Boolean(deleted.push(c.providerSessionId));
    await t.act({ do: 'model', provider: 'ollama', model: 'm:1b' });
    await vi.waitFor(() => expect(deleted.sort()).toEqual(['claude-session-1', 'codex-session-1']));
    expect(sessionsOf(t.chat().thread)).toEqual([]);
    await t.ask('Three');
    await t.answer('ollama', 'Third.');
    // What it was told is behind its answer, and something of this chat has left.
    expect(t.marks().at(-1)!.from).toEqual(['on-screen.example']);
    expect(t.marks().at(-1)!.by).toMatchObject({ here: true });
    expect(stayedHere(t.chat().thread, t.chat().messages)).toBe(false);
  });

  it('its session is gone (A3): a new one gets the chat as it did, and what it was told isn’t forgotten', async () => {
    const t = await started('claude');
    await t.ask('One');
    t.of('claude')[0]!.events.onSessionId('claude-session-1');
    reads(PAGE);
    await t.of('claude')[0]!.events.onTool('read_tab', { tab_id: 't1' });
    await t.answer('claude', 'First.');
    t.own.drop(t.chat().thread.id);
    await t.ask('Two');
    const gone = t.of('claude').at(-1)!;
    expect(gone.resumeId).toBe('claude-session-1');
    gone.alive = false;
    gone.events.onExit({ kind: 'resume-failed', message: 'gone' });
    await settle();
    expect(t.of('claude').at(-1)!.sent[0]).toContain('"text":"First."');
    await t.answer('claude', 'Second.');
    expect(t.marks().at(-1)!.from).toContain('mail.example');
  });

  it('a chat from before this: its turns are unknown, nothing is made up, and it goes on as it did', async () => {
    const messages: AssistantMessage[] = [
      { id: 'm1', threadId: 'old', createdAt: 1, body: { role: 'user', text: 'Before', attachments: [] } },
      { id: 'm2', threadId: 'old', createdAt: 2, body: { role: 'assistant', text: 'Answered.', citations: [], status: 'done' } },
    ];
    const thread: AssistantThread = { id: 'old', chordId: 'c1', title: 'Old', provider: 'claude', model: null, providerSessionId: 'claude-session-0', scope: 'ask', createdAt: 1, updatedAt: 1, lastUsedAt: Date.now() };
    const t = await started('claude', [{ thread, messages }]);
    await t.ask('Go on');
    expect(t.of('claude')[0]!.resumeId).toBe('claude-session-0');
    expect(t.of('claude')[0]!.sent[0]).toMatch(/^Go on/);
    await t.answer('claude', 'Sure.');
    expect(t.marks().slice(0, 2)).toEqual(Array(2).fill({ by: 'unknown', from: 'unknown', sent: 'unknown' }));
    // Nobody knows what that session was told.
    expect(t.marks().at(-1)!.from).toBe('unknown');
    expect(t.chat().thread).not.toHaveProperty('left');
  });
});

// S2 of Neon's review.
it('a result that’s held back from a cloud app is never written down as told', async () => {
  const t = await started('claude');
  await t.ask('One');
  const { thread } = t.inner.threads.get(t.chat().thread.id)!;
  thread!.apps = [{ ...appOf(thread!, 'claude'), held: ['bank.example'] }];
  reads('https://bank.example/');
  expect((await t.of('claude')[0]!.events.onTool('read_tab', { tab_id: 't1' })).text).toContain('isn’t available in this chat');
  expect(appOf(thread!, 'claude').told).not.toContain('bank.example');
  reads('https://news.example/');
  expect((await t.of('claude')[0]!.events.onTool('read_tab', { tab_id: 't1' })).text).not.toContain('isn’t available');
  expect(appOf(thread!, 'claude').told).toContain('news.example');
});

// B8: the person's own words aren't marked. What Chord puts back in the box is, until the box is empty.
describe('an earlier question, edited and sent again', () => {
  const asked = async () => {
    const t = await started('ollama');
    /** As a window's box does it: with the chat it's written in, and what's behind its words. */
    const window = async (of: Pick<typeof t, 'act' | 'view'> = t) => {
      const words = new BoxWords((await of.view()).draftFrom);
      const { chat } = await of.view();
      let text = '';
      return {
        type: (value: string, undone = false) => void (words.has((text = value), undone)),
        save: () => of.act({ do: 'draft', text, threadId: chat, behind: words.behind }),
        reuse: async () => {
          const message = t.texts()[0]!;
          words.reuse(message.id);
          text = (message.body as { text: string }).text;
          await of.act({ do: 'reuse', messageId: message.id });
        },
        send: async (value = text) => {
          words.has((text = value));
          const { chat: now } = await of.view();
          await of.act({ do: 'send', text, threadId: now, behind: words.behind });
          text = '';
          words.shows([]);
          await settle();
        },
      };
    };
    const own = await window();
    const box = async (what: 'send' | 'draft', value: string) => {
      if (what === 'send') return own.send(value);
      own.type(value);
      await own.save();
      await settle();
    };
    await t.service.attachImage('w1', picture);
    await box('send', 'What is this?');
    await t.answer('ollama', 'A page.');
    const edit = own.reuse;
    /** Its words alone: a picture is unknown by itself, and would hide what's behind them. */
    const editWords = async () => {
      await edit();
      await t.act({ do: 'unattachImage', id: (await t.view()).pendingImages[0]!.id });
    };
    const saved = () => JSON.parse(readFileSync(join(t.own.root, 'panel.json'), 'utf8')) as { drafts: Record<string, string>; draftFrom: Record<string, unknown> };
    return { ...t, box, edit, editWords, window, saved, asks: () => t.texts().filter((m) => m.body.role === 'user').map((m) => [(m.body as { text: string }).text, marksOf(m).from]) };
  };

  it('keeps what’s behind it: its image, and its words alone, also after a relaunch', async () => {
    const t = await asked();
    // A picture can show a frame of any site.
    expect(t.marks()[0]!.from).toBe('unknown');
    await t.edit();
    expect((await t.view()).pendingImages).toHaveLength(1);
    await t.box('draft', 'What is this, really?');
    await t.act({ do: 'unattachImage', id: (await t.view()).pendingImages[0]!.id });
    await vi.waitFor(() => expect(t.saved().draftFrom).toEqual({ [t.chat().thread.id]: null }));
    const next = t.start();
    await next.inner.opened;
    // The box has the draft again, with what's behind it.
    expect((await next.view()).draftFrom).toBeNull();
    await (await t.window(next)).send('What is this, really?');
    expect(t.asks().at(-1)).toEqual(['What is this, really?', 'unknown']);
    // Sent: nothing of it is left on the disk.
    await vi.waitFor(() => expect([t.saved().drafts, t.saved().draftFrom]).toEqual([{}, {}]));
  });

  it('its words alone, without its image', async () => {
    const t = await asked();
    await t.edit();
    await t.act({ do: 'unattachImage', id: (await t.view()).pendingImages[0]!.id });
    await t.box('send', 'What was this?');
    expect(t.asks().at(-1)).toEqual(['What was this?', 'unknown']);
  });

  it('an empty box is clean again, and so is the next message; a suggestion’s words are Chord’s, and the box keeps its own', async () => {
    const t = await asked();
    await t.edit();
    await t.act({ do: 'unattachImage', id: (await t.view()).pendingImages[0]!.id });
    await t.box('draft', '');
    await t.box('send', 'My own words');
    expect(t.asks().at(-1)).toEqual(['My own words', []]);
    await t.answer('ollama', 'Yes.');
    await t.edit();
    await t.act({ do: 'unattachImage', id: (await t.view()).pendingImages[0]!.id });
    await t.box('draft', 'Edited');
    await t.ask('Summarize this page');
    expect(t.asks().at(-1)).toEqual(['Summarize this page', []]);
    await t.answer('ollama', 'Yes.');
    await t.box('send', 'Edited');
    expect(t.asks().at(-1)).toEqual(['Edited', 'unknown']);
    await t.answer('ollama', 'Yes.');
    await t.box('send', 'My own again');
    expect(t.asks().at(-1)).toEqual(['My own again', []]);
  });

  it('a draft’s marks that can’t be read are unknown', async () => {
    const t = await asked();
    await t.box('draft', 'x');
    const file = join(t.own.root, 'panel.json');
    await vi.waitFor(() => expect(t.saved().drafts).toEqual({ [t.chat().thread.id]: 'x' }));
    writeFileSync(file, JSON.stringify({ ...t.saved(), draftFrom: { [t.chat().thread.id]: 'nowhere' } }));
    const next = t.start();
    await next.inner.opened;
    await (await t.window(next)).send('x');
    expect(t.asks().at(-1)).toEqual(['x', 'unknown']);
  });

  // B2 of Neon's review: it was kept beside the chat's draft, where another window, or this one's own timer, took it away.
  it.each<[string, (other: Awaited<ReturnType<Awaited<ReturnType<typeof asked>>['window']>>) => Promise<unknown>]>([
    ['empties its box', async (other) => (other.type('x'), await other.save(), other.type(''), other.save())],
    ['sends its own words', (other) => other.send('From the other window')],
  ])('two windows have the chat, and the other one %s: this one’s words keep what’s behind them', async (_what, meanwhile) => {
    const t = await asked();
    const [one, two] = [await t.window(), await t.window()];
    await one.reuse();
    await t.act({ do: 'unattachImage', id: (await t.view()).pendingImages[0]!.id });
    await meanwhile(two);
    if (t.inner.live.get(t.chat().thread.id)?.session.busy) await t.answer('ollama', 'Yes.');
    await one.send('What is this, then?');
    expect(t.asks().at(-1)).toEqual(['What is this, then?', 'unknown']);
    expect(t.asks().filter(([text]) => text === 'From the other window').map(([, from]) => from)).toEqual(t.asks().length > 2 ? [[]] : []);
  });

  it('emptied, and Edit and send again before that’s saved: the save that comes late has the box as it was then', async () => {
    const t = await asked();
    const box = await t.window();
    box.type('x');
    box.type('');
    const { chat } = await t.view();
    const late = { do: 'draft', text: '', threadId: chat, behind: { from: [], reused: [] } };
    await box.reuse();
    await t.act({ do: 'unattachImage', id: (await t.view()).pendingImages[0]!.id });
    await t.act(late);
    await box.send('What is this, then?');
    expect(t.asks().at(-1)).toEqual(['What is this, then?', 'unknown']);
  });

  // N3 of Opus's review: the three other ways a box's text is kept.
  it('a text with something behind it, whose chat isn’t shown any more as it’s sent, is kept with that', async () => {
    const t = await asked();
    const { chat } = await t.view();
    const { id } = t.chat().thread;
    await t.act({ do: 'new' });
    await t.act({ do: 'send', text: 'Late', threadId: chat, behind: { from: [], reused: [t.texts()[0]!.id] } });
    await vi.waitFor(() => expect(t.saved()).toMatchObject({ drafts: { [id]: 'Late' }, draftFrom: { [id]: null } }));
  });

  it('the same as a private chord comes into view', async () => {
    const t = await asked();
    const { chat } = await t.view();
    const { id } = t.chat().thread;
    const inner = t.store as unknown as { current: { chords: Record<string, object> } };
    inner.current = { ...inner.current, chords: { ...inner.current.chords, c1: { ...inner.current.chords['c1']!, private: true } } };
    await t.act({ do: 'send', text: 'Late', threadId: chat, behind: { from: ['a.example'], reused: [] } });
    await vi.waitFor(() => expect(t.saved()).toMatchObject({ drafts: { [id]: 'Late' }, draftFrom: { [id]: ['a.example'] } }));
  });

  it('what’s in a new chat’s box as a suggestion is pressed is that chat’s, with what’s behind it', async () => {
    const t = await asked();
    await t.act({ do: 'new' });
    await t.act({ do: 'draft', text: 'Mine, later', threadId: (await t.view()).chat, behind: { from: ['a.example'], reused: [] } });
    await t.act({ do: 'send', text: 'Summarize this page' });
    await settle();
    const { thread } = await t.view();
    await vi.waitFor(() => expect(t.saved()).toMatchObject({ drafts: { [thread!.id!]: 'Mine, later' }, draftFrom: { [thread!.id!]: ['a.example'] } }));
  });

  it('a box that doesn’t say what’s behind its words, or names a message that isn’t there: unknown', async () => {
    const t = await asked();
    const { chat } = await t.view();
    for (const behind of [undefined, { from: [], reused: ['gone'] }, { from: ['https://a.example/with/a/path'], reused: [] }]) {
      await t.act({ do: 'send', text: 'x', threadId: chat, behind });
      await settle();
      expect(t.asks().at(-1)).toEqual(['x', 'unknown']);
      await t.answer('ollama', 'Yes.');
    }
    // Nor is an address ever written down.
    await t.act({ do: 'draft', text: 'x', threadId: chat, behind: { from: ['https://a.example/with/a/path'], reused: [] } });
    await vi.waitFor(() => expect(t.saved().drafts).toEqual({ [t.chat().thread.id]: 'x' }));
    expect(t.saved().draftFrom).toEqual({ [t.chat().thread.id]: null });
  });

  /** Two waiting behind a reply, the first with marks, then what happens to them: each that goes has its own. */
  it.each<[string, (t: Awaited<ReturnType<typeof asked>>) => unknown, [string, unknown][]]>([
    ['both go, in turn', () => undefined, [['Edited, waiting', 'unknown'], ['Mine, waiting', []]]],
    ['the first isn’t sent (its ×)', (t) => t.act({ do: 'unqueue', index: 0 }), [['Mine, waiting', []]]],
    ['the second isn’t sent', (t) => t.act({ do: 'unqueue', index: 1 }), [['Edited, waiting', 'unknown']]],
    ['Stop, and two others are written', async (t) => {
      await t.act({ do: 'stop' });
      await settle();
      await t.box('send', 'After Stop');
      await t.box('send', 'After Stop, waiting');
    }, [['After Stop', []], ['After Stop, waiting', []]]],
  ])('waiting behind a reply: %s', async (_what, meanwhile, expected) => {
    const t = await asked();
    await t.box('send', 'First');
    await t.editWords();
    await t.box('send', 'Edited, waiting');
    await t.box('send', 'Mine, waiting');
    await meanwhile(t);
    for (let i = 0; i < 4; i++) if (t.inner.live.get(t.chat().thread.id)?.session.busy) await t.answer('ollama', 'Yes.');
    expect(t.asks().slice(2)).toEqual(expected);
  });

  it('Stop with several waiting: none of their marks is the next one’s', async () => {
    const t = await asked();
    await t.box('send', 'First');
    for (const words of ['Edited, waiting', 'Edited, waiting too']) {
      await t.editWords();
      await t.box('send', words);
    }
    await t.act({ do: 'stop' });
    await settle();
    await t.box('send', 'After Stop');
    await t.box('send', 'After Stop, waiting');
    for (let i = 0; i < 4; i++) if (t.inner.live.get(t.chat().thread.id)?.session.busy) await t.answer('ollama', 'Yes.');
    expect(t.asks().slice(2)).toEqual([['After Stop', []], ['After Stop, waiting', []]]);
  });

  it('a chat that’s deleted while one waits: the next chat’s own words are its own', async () => {
    const t = await asked();
    await t.box('send', 'First');
    await t.editWords();
    await t.box('send', 'Edited, waiting');
    await t.act({ do: 'delete', threadId: t.chat().thread.id });
    await settle();
    await t.box('send', 'A new chat');
    await t.box('send', 'And one behind');
    await t.answer('ollama', 'Yes.');
    expect(t.asks()).toEqual([['A new chat', []], ['And one behind', []]]);
  });

  it('retried: as it was', async () => {
    const t = await asked();
    await t.editWords();
    await t.box('send', 'Edited');
    await t.answer('ollama', '', 'error');
    await t.act({ do: 'retry' });
    await settle();
    expect(t.asks().slice(-2)).toEqual([['Edited', 'unknown'], ['Edited', 'unknown']]);
  });

  it.each<[string, (t: Awaited<ReturnType<typeof asked>>) => unknown]>([
    ['deleted', (t) => t.act({ do: 'delete', threadId: t.chat().thread.id })],
    ['cleared with all the others', (t) => t.service.clearAll()],
    ['gone with an import’s Undo', (t) => t.service.importChanged([t.chat().thread])],
    ['past its date, at launch', async (t) => {
      t.store.dispatch({ t: 'settings.set', settings: { assistant: { keep: '30d' } } });
      (t.service as unknown as { refreshProviders(): Promise<unknown> }).refreshProviders = async () => [];
      await t.service.afterLaunch();
    }],
  ])('a chat that’s %s: no address behind its unsent text stays on the disk', async (_what, go) => {
    const t = await asked();
    const id = t.chat().thread.id;
    await t.editWords();
    await t.box('draft', 'Edited');
    await vi.waitFor(() => expect(t.saved()).toMatchObject({ drafts: { [id]: 'Edited' }, draftFrom: { [id]: null } }));
    await go(t);
    await vi.waitFor(() => expect([t.saved().drafts, t.saved().draftFrom]).toEqual([{}, {}]));
  });
});

// What a cloud app is given goes through to-cloud.ts; with a site kept on this computer (S23 slice 3b), it's what holds.
describe('with a site kept here, at each of the service’s two ways out', () => {
  const keeping = (service: unknown) => void ((service as { kept(): readonly string[] }).kept = () => ['bank.example']);

  it('a tool’s answer from it never reaches a cloud app, and one from elsewhere does', async () => {
    const t = await started('claude');
    await t.ask('One');
    keeping(t.service);
    const { onTool } = t.of('claude')[0]!.events;
    reads('https://login.bank.example/');
    const refused = await onTool('read_tab', { tab_id: 't1' });
    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).not.toMatch(/words of|bank/);
    tool.answer = () => ({ text: 'words of nobody knows where' });
    expect((await onTool('read_tab', { tab_id: 't1' })).text).not.toContain('words of');
    reads('https://news.example/');
    expect((await onTool('read_tab', { tab_id: 't1' })).text).toContain('words of');
  });

  it('Effects: no request about it, and no outline of it', async () => {
    const t = await started('claude');
    const ask = (url: string) => t.service.oneShot({ instructions: 'Restyle', text: `Restyle ${url}`, tool: { name: 'outline' } as never, url, onTool: async () => 'OUTLINE', signal: new AbortController().signal, timeoutMs: 5000 });
    const { length } = t.of('claude');
    keeping(t.service);
    expect(await ask('https://bank.example/account')).toEqual({ ok: false, error: 'This page can’t be read, so it can’t be restyled.' });
    expect(t.of('claude')).toHaveLength(length);
    const going = ask('https://news.example/');
    await vi.waitFor(() => expect(t.of('claude')).toHaveLength(length + 1));
    const session = t.of('claude').at(-1)!;
    expect(session.sent).toEqual(['Restyle https://news.example/']);
    expect((await session.events.onTool('outline', {})).text).toBe('OUTLINE');
    session.events.onTurnEnd({ status: 'done' });
    expect(await going).toMatchObject({ ok: true });
  });
});

// B1 of the verify of #804: a chat that couldn't be saved, dropped from memory and read again, was saved over the newer one as Chord quit.
describe('a chat whose save failed, and is read again', () => {
  const toldClaude = (t: Awaited<ReturnType<typeof started>>) => appOf(t.chat().thread, 'claude').told;
  it.each<[string, (t: Awaited<ReturnType<typeof started>>) => Promise<unknown>, Parameters<typeof started>[1]]>([
    ['after a Clear all chats that failed too', async (t) => expect(await t.service.clearAll()).toBe(false), []],
    ['after an import', (t) => t.service.importChanged(), [{ thread: { id: 'file', chordId: 'c1', title: 'x', provider: 'claude', model: null, providerSessionId: null, scope: 'ask', createdAt: 1, updatedAt: 1, lastUsedAt: Date.now(), importedAt: 5 } as AssistantThread, messages: [] }]],
  ])('%s: its session goes on, and what the app is told from then on stays written down', async (_what, dropped, saved) => {
    const t = await started('claude', saved);
    await t.ask('One');
    const real = t.own.persistence.assistant;
    t.own.persistence.assistant = async (op) => (op.op === 'saveThread' || op.op === 'deleteAll' ? Promise.reject(new Error('disk full')) : real(op));
    t.of('claude')[0]!.events.onSessionId('claude-session-1');
    await t.answer('claude', 'First.');
    expect(t.chat().thread.providerSessionId).toBeNull();
    await dropped(t);
    t.own.persistence.assistant = real;
    // There's room again, and it's read again.
    await t.ask('Two');
    const session = t.of('claude').at(-1)!;
    expect(session.resumeId).toBe('claude-session-1');
    reads('https://bank.example/');
    await session.events.onTool('read_tab', { tab_id: 't1' });
    expect(toldClaude(t)).toContain('bank.example');
    await t.service.quit();
    expect(toldClaude(t)).toContain('bank.example');
    expect(t.chat().thread.providerSessionId).toBe('claude-session-1');
  });

  it('still not saved when it’s read again: it goes on as it was, and is saved when that’s possible', async () => {
    const t = await started('claude');
    await t.ask('One');
    const real = t.own.persistence.assistant;
    t.own.persistence.assistant = async (op) => (op.op === 'saveThread' || op.op === 'deleteAll' ? Promise.reject(new Error('disk full')) : real(op));
    t.of('claude')[0]!.events.onSessionId('claude-session-1');
    await t.answer('claude', 'First.');
    await t.service.clearAll();
    await t.ask('Two');
    expect(t.of('claude').at(-1)!.resumeId).toBe('claude-session-1');
    t.own.persistence.assistant = real;
    await t.service.quit();
    expect(t.chat().thread.providerSessionId).toBe('claude-session-1');
  });

  it('once it’s saved it isn’t saved again as Chord quits, and one that’s deleted isn’t either', async () => {
    const quitting = async (meanwhile: (t: Awaited<ReturnType<typeof started>>) => unknown) => {
      const t = await started('claude');
      await t.ask('One');
      await t.answer('claude', 'First.');
      const real = t.own.persistence.assistant;
      t.own.persistence.assistant = async (op) => (op.op === 'saveThread' ? Promise.reject(new Error('disk full')) : real(op));
      await t.act({ do: 'scope', scope: 'all' });
      t.own.persistence.assistant = real;
      await meanwhile(t);
      const ops: string[] = [];
      t.own.persistence.assistant = async (op) => (ops.push(op.op), real(op));
      await t.service.quit();
      return ops.filter((op) => op === 'saveThread');
    };
    expect(await quitting(() => undefined)).toEqual(['saveThread']);
    expect(await quitting((t) => t.act({ do: 'scope', scope: 'ask' }))).toEqual([]);
    expect(await quitting((t) => t.act({ do: 'delete', threadId: t.chat().thread.id }))).toEqual([]);
    expect(await quitting((t) => t.service.clearAll())).toEqual([]);
    expect(await quitting((t) => t.service.importChanged([t.chat().thread]))).toEqual([]);
  });

  const diskFull = (t: Awaited<ReturnType<typeof started>>, ...ops: string[]) => {
    const real = t.own.persistence.assistant;
    t.own.persistence.assistant = async (op) => (ops.includes(op.op) ? Promise.reject(new Error('disk full')) : real(op));
    return () => void (t.own.persistence.assistant = real);
  };
  /** A chat that has an answer, whose session's id couldn't be saved. */
  const unsavedId = async () => {
    const t = await started('claude');
    await t.ask('One');
    const room = diskFull(t, 'saveThread');
    t.of('claude')[0]!.events.onSessionId('claude-session-1');
    await t.answer('claude', 'First.');
    room();
    expect(t.chat().thread.providerSessionId).toBeNull();
    return t;
  };

  it.each<[string, (t: Awaited<ReturnType<typeof started>>) => Promise<unknown>, string]>([
    ['Delete', (t) => t.act({ do: 'delete', threadId: t.chat().thread.id }), 'deleteThread'],
    ['Clear all chats', (t) => t.service.clearAll(), 'deleteAll'],
  ])('a %s that fails, and Chord quits: it’s saved all the same', async (_what, going, op) => {
    const t = await unsavedId();
    const room = diskFull(t, op);
    await going(t);
    room();
    await t.service.quit();
    expect(t.chat().thread.providerSessionId).toBe('claude-session-1');
  });

  it('a Clear all chats that fails, and one that doesn’t: nothing is written again as Chord quits', async () => {
    const t = await unsavedId();
    const room = diskFull(t, 'deleteAll');
    expect(await t.service.clearAll()).toBe(false);
    room();
    expect(await t.service.clearAll()).toBe(true);
    expect(t.threads.size).toBe(0);
    await t.service.quit();
    expect(t.threads.size).toBe(0);
  });

  it('nor is a chat that was never on the disk', async () => {
    const t = await started('claude');
    const room = diskFull(t, 'saveThread', 'saveGiven', 'saveMessage', 'deleteAll');
    await t.act({ do: 'send', text: 'One' });
    expect(t.threads.size).toBe(0);
    expect(await t.service.clearAll()).toBe(false);
    room();
    expect(await t.service.clearAll()).toBe(true);
    await t.service.quit();
    expect(t.threads.size).toBe(0);
  });

  it('taken away by an import’s Undo, and brought back: it doesn’t go on with a session whose copy went', async () => {
    const t = await unsavedId();
    const chat = structuredClone(t.chat());
    const { thread } = chat;
    vi.spyOn(t.service, 'deleteProviderCopy').mockResolvedValue(true);
    t.threads.delete(thread.id);
    await t.service.importChanged([thread]);
    t.threads.set(thread.id, chat);
    await t.act({ do: 'open', threadId: thread.id });
    await t.ask('Two');
    expect(t.of('claude').at(-1)!.resumeId).toBeNull();
  });

  it('a chat deleted as its message was on its way isn’t back after a Clear all chats that fails', async () => {
    const t = await started('claude');
    const real = t.own.persistence.assistant;
    let held: (() => void) | null = null;
    t.own.persistence.assistant = async (op) => {
      const out = await real(op);
      if (op.op === 'saveGiven' && !held) await new Promise<void>((r) => (held = r));
      return out;
    };
    const sending = t.act({ do: 'send', text: 'One' });
    await vi.waitFor(() => expect(held).not.toBeNull());
    await t.act({ do: 'delete', threadId: t.chat().thread.id });
    const room = diskFull(t, 'deleteAll');
    expect(await t.service.clearAll()).toBe(false);
    room();
    held!();
    await sending;
    await settle();
    expect(t.of('claude').flatMap((s) => s.sent)).toEqual([]);
    await t.service.quit();
    expect(t.threads.size).toBe(0);
  });

  // S1 of the second verify: it went on with the chat as it was before, and saved that over the newer one.
  it.each<[string, (t: Awaited<ReturnType<typeof started>>) => Promise<unknown>, string]>([
    ['Delete', (t) => t.act({ do: 'delete', threadId: t.chat().thread.id }), 'deleteThread'],
    ['Clear all chats', (t) => t.service.clearAll(), 'deleteAll'],
  ])('a %s that fails as a message’s picture is being written: that message doesn’t go, and the chat goes on from the disk', async (_what, going, op) => {
    const t = await started('claude');
    await t.ask('One');
    await t.answer('claude', 'First.');
    const images = (t.service as unknown as { images: { save(...x: unknown[]): Promise<void>; remove(x: { id: string }[]): Promise<void> } }).images;
    const save = images.save.bind(images);
    const removed = vi.spyOn(images, 'remove');
    let write: (() => void) | null = null;
    images.save = async (...x) => {
      await new Promise<void>((r) => (write = r));
      await save(...x);
    };
    await t.service.attachImage('w1', picture);
    const sending = t.act({ do: 'send', text: 'With a picture' });
    await vi.waitFor(() => expect(write).not.toBeNull());
    const room = diskFull(t, op);
    await going(t);
    room();
    images.save = save;
    // It's gone on with, and its app is told of another site.
    await t.act({ do: 'open', threadId: t.chat().thread.id });
    await t.ask('Two');
    const session = t.of('claude').at(-1)!;
    reads('https://bank.example/');
    await session.events.onTool('read_tab', { tab_id: 't1' });
    write!();
    await sending;
    await settle();
    expect(t.of('claude').flatMap((s) => s.sent).join()).not.toContain('With a picture');
    expect(t.texts().map((m) => (m.body as { text: string }).text)).not.toContain('With a picture');
    expect(removed.mock.calls.at(-1)![0]).toHaveLength(1);
    expect(toldClaude(t)).toContain('bank.example');
    await t.service.quit();
    expect(toldClaude(t)).toContain('bank.example');
  });

  // S2 of Opus's review.
  it('an earlier question sent again, and a Delete that fails as its picture is being written: the earlier message keeps it', async () => {
    const t = await started('claude');
    await t.service.attachImage('w1', picture);
    await t.act({ do: 'send', text: 'What is this?' });
    await settle();
    await t.answer('claude', 'First.');
    const { id } = (t.texts()[0]!.body as { images: { id: string }[] }).images[0]!;
    const images = (t.service as unknown as { images: { save(...x: unknown[]): Promise<void>; remove(x: { id: string }[]): Promise<void> } }).images;
    const removed = vi.spyOn(images, 'remove');
    let write: (() => void) | null = null;
    const save = images.save.bind(images);
    images.save = async (...x) => {
      await new Promise<void>((r) => (write = r));
      await save(...x);
    };
    await t.act({ do: 'reuse', messageId: t.texts()[0]!.id });
    await t.service.attachImage('w1', picture);
    const sending = t.act({ do: 'send', text: 'And now?' });
    await vi.waitFor(() => expect(write).not.toBeNull());
    const room = diskFull(t, 'deleteThread');
    await t.act({ do: 'delete', threadId: t.chat().thread.id });
    room();
    images.save = save;
    write!();
    await sending;
    const gone = removed.mock.calls.flatMap(([list]) => list.map((i) => i.id));
    expect(gone).toHaveLength(1);
    expect(gone).not.toContain(id);
  });

  // N1 of Opus's review.
  it('a Delete that fails as the app is being started, and another message: the first is over, and the second’s reply goes on', async () => {
    const t = await started('claude');
    const launch = (t.inner as unknown as { launchFor(p: string): Promise<unknown> }).launchFor.bind(t.inner);
    let found: (() => void) | null = null;
    t.inner.launchFor = async (p: string) => {
      if (!found) await new Promise<void>((r) => (found = r));
      return launch(p);
    };
    const first = t.act({ do: 'send', text: 'One' });
    await vi.waitFor(() => expect(found).not.toBeNull());
    const { id } = t.chat().thread;
    const room = diskFull(t, 'deleteThread');
    await t.act({ do: 'delete', threadId: id });
    room();
    await t.act({ do: 'open', threadId: id });
    await t.act({ do: 'send', text: 'Two' });
    await vi.waitFor(() => expect(t.of('claude')).toHaveLength(1));
    found!();
    await first;
    await settle();
    expect(t.of('claude')).toHaveLength(1);
    expect(t.inner.live.get(id)!.session.busy).toBe(true);
    await t.answer('claude', 'To two.');
    expect(t.texts().at(-1)!.body).toMatchObject({ role: 'assistant', text: 'To two.', status: 'done' });
  });

  it('a Delete that fails just before the app would be started: none is', async () => {
    const t = await started('claude');
    const launch = (t.inner as unknown as { launchFor(p: string): Promise<unknown> }).launchFor.bind(t.inner);
    const room = diskFull(t, 'deleteThread');
    t.inner.launchFor = async (p: string) => {
      const found = await launch(p);
      // It's found, and its instructions are written next, which takes longer than this.
      queueMicrotask(() => queueMicrotask(() => void t.act({ do: 'delete', threadId: t.chat().thread.id })));
      return found;
    };
    await t.act({ do: 'send', text: 'One' });
    await settle();
    room();
    expect(t.threads.size).toBe(1);
    expect(t.of('claude')).toHaveLength(0);
  });

  it('a Delete that fails as a message is being saved: it’s in the chat, and doesn’t go', async () => {
    const t = await started('claude');
    await t.ask('One');
    await t.answer('claude', 'First.');
    const real = t.own.persistence.assistant;
    let held: (() => void) | null = null;
    t.own.persistence.assistant = async (op) => {
      if (op.op === 'deleteThread') throw new Error('disk full');
      const out = await real(op);
      if (op.op === 'saveMessage' && !held) await new Promise<void>((r) => (held = r));
      return out;
    };
    const sending = t.act({ do: 'send', text: 'Two' });
    await vi.waitFor(() => expect(held).not.toBeNull());
    await t.act({ do: 'delete', threadId: t.chat().thread.id });
    const before = structuredClone(t.chat().thread);
    held!();
    await sending;
    await settle();
    expect(t.of('claude').flatMap((s) => s.sent).join()).not.toContain('Two');
    expect(t.texts().map((m) => (m.body as { text: string }).text)).toContain('Two');
    expect(t.chat().thread.apps).toEqual(before.apps);
  });

  it.each<[string, (t: Awaited<ReturnType<typeof started>>, id: string) => Promise<unknown>]>([
    ['Delete', (t, threadId) => t.act({ do: 'delete', threadId })],
    ['Clear all chats', (t) => t.service.clearAll()],
  ])('a chat that never got to the disk, and a %s that fails: it isn’t there after a relaunch', async (_what, going) => {
    const t = await started('claude');
    const room = diskFull(t, 'saveThread', 'saveGiven', 'saveMessage', 'deleteThread', 'deleteAll');
    await t.act({ do: 'send', text: 'One' });
    const { thread } = await t.view();
    expect(t.threads.size).toBe(0);
    await t.act({ do: 'draft', text: 'Not sent yet', threadId: (await t.view()).chat, behind: { from: [], reused: [] } });
    await going(t, thread!.id!);
    expect((await t.view()).note).toBeNull();
    room();
    await t.service.quit();
    expect(t.threads.size).toBe(0);
    expect(readFileSync(join(t.own.root, 'panel.json'), 'utf8')).not.toContain('Not sent yet');
  });

  // B1 of Neon's review.
  it('a site whose save failed as the session said its id is saved before it’s told again: never on the disk as if it hadn’t been', async () => {
    const t = await started('claude');
    await t.ask('One');
    const session = t.of('claude')[0]!;
    const onDisk = () => appOf(t.chat().thread, 'claude').told;
    const before = onDisk();
    reads('https://bank.example/');
    const real = t.own.persistence.assistant;
    let fail: (() => void) | null = null;
    t.own.persistence.assistant = async (op) => {
      if (op.op !== 'saveThread') return real(op);
      if (!fail) await new Promise<void>((r) => (fail = r));
      throw new Error('disk full');
    };
    const room = () => void (t.own.persistence.assistant = real);
    // The id comes while what the page says is being written down, and neither can be saved.
    const first = session.events.onTool('read_tab', { tab_id: 't1' });
    await vi.waitFor(() => expect(fail).not.toBeNull());
    session.events.onSessionId('claude-session-1');
    fail!();
    expect((await first).text).toContain('couldn’t save this chat');
    await settle();
    expect(onDisk()).toEqual(before);
    // Still no room: it isn't told.
    expect((await session.events.onTool('read_tab', { tab_id: 't1' })).text).toContain('couldn’t save this chat');
    room();
    expect((await session.events.onTool('read_tab', { tab_id: 't1' })).text).not.toContain('couldn’t save this chat');
    expect(onDisk()).toContain('bank.example');
  });

  it('a message that couldn’t be given: what its app was to be told is on the disk all the same, or is saved as Chord quits', async () => {
    const t = await started('claude');
    await t.ask('One');
    await t.answer('claude', 'First.');
    for (const ops of [['saveGiven'], ['saveGiven', 'saveThread']]) {
      const room = diskFull(t, ...ops);
      t.store.dispatch({ t: 'tab.open', windowId: 'w1', url: `https://${ops.length}.example/` });
      await t.act({ do: 'send', text: 'Two' });
      await settle();
      room();
    }
    await t.service.quit();
    expect(appOf(t.chat().thread, 'claude').told).toEqual(appOf(t.inner.threads.get(t.chat().thread.id)!.thread!, 'claude').told);
  });

  // S1 of Neon's review.
  it('an import puts turns without marks in a chat whose save failed: nothing is known of what its app was told', async () => {
    const t = await unsavedId();
    const { thread, messages } = t.chat();
    thread.importedAt = 5;
    t.inner.threads.get(thread.id)!.thread!.importedAt = 5;
    expect(appOf(thread, 'claude').told).not.toBe('unknown');
    messages.push({ id: 'zz-from-a-file', threadId: thread.id, createdAt: Date.now(), body: { role: 'user', text: 'From a file', attachments: [] } });
    thread.apps = thread.apps!.map((a) => ({ ...a, told: 'unknown' }));
    await t.service.importChanged();
    await t.act({ do: 'open', threadId: thread.id });
    await t.service.quit();
    expect(appOf(t.chat().thread, 'claude').told).toBe('unknown');
    expect(t.chat().thread.providerSessionId).toBe('claude-session-1');
  });

  // N1 of Neon's review.
  it.each([false, true])('a chat that never got to the disk, and is deleted (it fails: %s): nothing of it is kept in memory', async (fails) => {
    const t = await started('claude');
    const room = diskFull(t, 'saveThread', 'saveGiven', 'saveMessage', ...(fails ? ['deleteThread'] : []));
    await t.act({ do: 'send', text: 'One' });
    const unsaved = (t.inner as unknown as { unsaved: Map<string, unknown> }).unsaved;
    expect(unsaved.size).toBe(1);
    await t.act({ do: 'delete', threadId: (await t.view()).thread!.id! });
    room();
    expect(unsaved.size).toBe(0);
  });

  it('a chat that couldn’t be deleted is there again, and what’s new in it is saved', async () => {
    const t = await started('claude');
    await t.ask('One');
    await t.answer('claude', 'First.');
    const id = t.chat().thread.id;
    const real = t.own.persistence.assistant;
    t.own.persistence.assistant = async (op) => (op.op === 'deleteThread' ? Promise.reject(new Error('disk full')) : real(op));
    await t.act({ do: 'delete', threadId: id });
    t.own.persistence.assistant = real;
    expect(t.threads.has(id)).toBe(true);
    const { threads, note } = await t.view();
    expect(note).toBe('Chord couldn’t delete that chat, so it’s still in the list. Try again.');
    expect(threads.map((r) => r.id)).toContain(id);
    await t.act({ do: 'open', threadId: id });
    await t.ask('Two');
    expect(t.texts().filter((m) => m.threadId === id)).toHaveLength(3);
  });
});

// Found by the simulation: what's deleted went by the disk, which didn't have the id.
describe('a chat whose session’s id couldn’t be saved, and is deleted', () => {
  it.each<[string, (t: Awaited<ReturnType<typeof started>>) => unknown]>([
    ['deleted by itself', (t) => t.act({ do: 'delete', threadId: t.chat().thread.id })],
    ['cleared with all the others', (t) => t.service.clearAll()],
    ['taken away by an import’s Undo', (t) => t.service.importChanged([t.chat().thread])],
  ])('%s: the app’s copy goes too', async (_what, gone) => {
    const t = await started('claude');
    await t.ask('One');
    const real = t.own.persistence.assistant;
    t.own.persistence.assistant = async (op) => (op.op === 'saveThread' ? Promise.reject(new Error('disk full')) : real(op));
    t.of('claude')[0]!.events.onSessionId('claude-session-1');
    await t.answer('claude', 'First.');
    t.own.persistence.assistant = real;
    expect(t.chat().thread.providerSessionId).toBeNull();
    const deleted = vi.spyOn(t.service, 'deleteProviderCopy').mockResolvedValue(true);
    await gone(t);
    await vi.waitFor(() => expect(deleted.mock.calls.map(([copy]) => [copy.provider, copy.providerSessionId])).toEqual([['claude', 'claude-session-1']]));
  });
});

describe('deleting', () => {
  it('Clear all chats that fails says so, and the chats are there again', async () => {
    const t = await started('claude');
    await t.ask('One');
    await t.answer('claude', 'First.');
    const real = t.own.persistence.assistant;
    t.own.persistence.assistant = async (op) => (op.op === 'deleteAll' ? Promise.reject(new Error('malformed JSON')) : real(op));
    expect(await t.service.clearAll()).toBe(false);
    t.own.persistence.assistant = real;
    expect((await t.view()).messages).toHaveLength(2);
    // And it can be gone on with.
    await t.ask('Two');
    await t.answer('claude', 'Second.');
    expect(t.texts()).toHaveLength(4);
    expect(await t.service.clearAll()).toBe(true);
    expect((await t.view()).messages).toEqual([]);
  });
});
