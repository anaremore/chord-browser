/**
 * What the assistant's service writes down of where a chat's contents came from and where they went (S23 slice 1a; the threat
 * checklist's rows in brackets), against what each app was really given.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addressesOf, appOf, localPart, marksOf, sessionsOf, stayedHere, type AssistantMessage, type AssistantProvider, type AssistantThread } from '@chord/core';
import { describe, expect, it, vi } from 'vitest';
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
const reads = (...urls: string[]) => (tool.answer = () => ({ text: `{"content":"words of ${urls[0]}"}`, from: addressesOf(urls) }));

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
    const all = ['https://on-screen.example/', PAGE];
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
    expect(t.marks().at(-1)!.from).toContain(PAGE);
    const next = t.start();
    await next.inner.opened;
    await next.act({ do: 'send', text: 'After a relaunch' });
    await settle();
    await t.answer('ollama', 'Still here.');
    expect(t.marks().at(-1)!.from).toContain(PAGE);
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
    expect(seen).toEqual([`{"content":"words of ${PAGE}"}`, ['https://on-screen.example/', PAGE]]);
    // Stopped with no words: the next answer still has it behind it.
    await t.act({ do: 'stop' });
    await settle();
    await t.ask('Something else');
    await t.answer('ollama', 'Done.');
    expect(t.marks().at(-1)!.from).toContain(PAGE);
    // Not saved, not told; and asked again, it's saved again.
    await t.ask('And this?');
    const real = t.own.persistence.assistant;
    t.own.persistence.assistant = async (op) => (op.op === 'saveThread' ? Promise.reject(new Error('disk full')) : real(op));
    reads('https://bank.example/');
    const refused = await t.of('ollama').at(-1)!.events.onTool('read_tab', { tab_id: 't1' });
    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).not.toContain('bank.example');
    expect(told()).not.toContain('https://bank.example/');
    t.own.persistence.assistant = real;
    expect((await t.of('ollama').at(-1)!.events.onTool('read_tab', { tab_id: 't1' })).text).toContain('bank.example');
    expect(told()).toContain('https://bank.example/');
  });

  it('two reads at once are each saved before they’re given', async () => {
    const t = await started('ollama');
    await t.ask('Compare them');
    const session = t.of('ollama')[0]!;
    tool.answer = (_name, args) => ({ text: String(args['tab_id']), from: [`https://${String(args['tab_id'])}.example/`] });
    const seen = await Promise.all(['a', 'b', 'a'].map(async (id) => [(await session.events.onTool('read_tab', { tab_id: id })).text, appOf(t.chat().thread, 'ollama').told]));
    for (const [id, told] of seen) expect(told).toContain(`https://${String(id)}.example/`);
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
    expect(t.marks().at(-1)!.from).toEqual(['https://on-screen.example/', 'https://news.example/', 'https://bank.example/after']);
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
    expect(t.marks().at(-1)).toMatchObject({ by: { app: 'claude', here: false }, sent: [{ app: 'claude' }], from: ['https://on-screen.example/'] });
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
    expect(t.marks().at(-1)!.from).toEqual(['https://on-screen.example/']);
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
    expect(t.marks().at(-1)!.from).toContain(PAGE);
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

// B8: the person's own words aren't marked. What Chord puts back in the box is, until the box is empty.
describe('an earlier question, edited and sent again', () => {
  const picture = { mime: 'image/jpeg' as const, width: 1, height: 1, bytes: Buffer.from('a picture'), thumb: Buffer.from('t') };
  const asked = async () => {
    const t = await started('ollama');
    await t.service.attachImage('w1', picture);
    await t.ask('What is this?');
    await t.answer('ollama', 'A page.');
    return { ...t, edit: () => t.act({ do: 'reuseImages', messageId: t.texts()[0]!.id }) };
  };

  it('keeps what’s behind it, its image and its words, also after a relaunch', async () => {
    const t = await asked();
    // A picture can show a frame of any site.
    expect(t.marks()[0]!.from).toBe('unknown');
    await t.edit();
    await t.act({ do: 'draft', text: 'What is this, really?' });
    await t.act({ do: 'unattachImage', id: (await t.view()).pendingImages[0]!.id });
    await vi.waitFor(() => expect(JSON.parse(readFileSync(join(t.own.root, 'panel.json'), 'utf8')).draftFrom).toEqual({ [t.chat().thread.id]: null }));
    const next = t.start();
    await next.inner.opened;
    await next.act({ do: 'send', text: 'What is this, really?' });
    await settle();
    expect(t.marks().at(-1)!.from).toBe('unknown');
  });

  it('an empty box is clean again, and so is the next message', async () => {
    const t = await asked();
    await t.edit();
    await t.act({ do: 'unattachImage', id: (await t.view()).pendingImages[0]!.id });
    await t.act({ do: 'draft', text: '' });
    await t.ask('My own words');
    expect(t.marks().at(-1)!.from).toEqual([]);
    await t.answer('ollama', 'Yes.');
    await t.edit();
    await t.ask('Edited');
    expect(t.marks().at(-1)!.from).toBe('unknown');
    await t.answer('ollama', 'Yes.');
    await t.ask('My own again');
    expect(t.marks().at(-1)!.from).toEqual([]);
  });

  it('a draft’s marks that can’t be read are unknown', async () => {
    const t = await asked();
    await t.act({ do: 'draft', text: 'x' });
    const file = join(t.own.root, 'panel.json');
    await vi.waitFor(() => expect(JSON.parse(readFileSync(file, 'utf8')).drafts).toBeTruthy());
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), draftFrom: { [t.chat().thread.id]: 'nowhere' } }));
    const next = t.start();
    await next.inner.opened;
    await next.act({ do: 'send', text: 'x' });
    await settle();
    expect(t.marks().at(-1)!.from).toBe('unknown');
  });

  it('a retry and a message that waited carry theirs', async () => {
    const t = await asked();
    await t.edit();
    await t.act({ do: 'send', text: 'Edited' });
    await t.act({ do: 'send', text: 'Mine, behind it' });
    await settle();
    await t.answer('ollama', 'One.');
    expect(t.texts().filter((m) => m.body.role === 'user').map((m) => marksOf(m).from)).toEqual(['unknown', 'unknown', []]);
    // The other way round: the edited one waits, its words alone.
    await t.edit();
    await t.act({ do: 'unattachImage', id: (await t.view()).pendingImages[0]!.id });
    await t.act({ do: 'send', text: 'Edited, waiting' });
    await t.answer('ollama', 'Two.');
    expect(t.marks().at(-1)!.from).toBe('unknown');
    await t.answer('ollama', '', 'error');
    await t.act({ do: 'retry' });
    await settle();
    expect(t.marks().at(-1)!.from).toBe('unknown');
  });
});
