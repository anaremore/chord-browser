/**
 * The two ways out of a chat to a cloud app (S23, its checklist's A1, A10 and A13): what they make is the only thing a cloud
 * session takes, which the types say, and here, that nothing goes round the types.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { newAssistantApp, type AssistantMessage, type AssistantThread } from '@chord/core';
import { describe, expect, it } from 'vitest';
import { requestForCloud, resultForCloud, toCloud, type Given, type ToCloud } from '../../src/main/assistant/to-cloud';

const thread: AssistantThread = { id: 't', chordId: 'c', title: '', provider: 'claude', model: null, providerSessionId: null, apps: [newAssistantApp('ollama')], left: false, scope: 'ask', createdAt: 0, updatedAt: 0, lastUsedAt: 0 };
const request: AssistantMessage = { id: 'q', threadId: 't', createdAt: 2, body: { role: 'user', text: 'Write it nicely', attachments: [{ ref: 't1', url: 'https://news.example/a', title: 'News' }], from: [], sent: [] } };
const earlier: AssistantMessage[] = [{ id: 'a', threadId: 't', createdAt: 1, body: { role: 'assistant', text: 'A summary', citations: [], status: 'done', from: ['https://news.example/a'], sent: [] } }];
const what = (over: Partial<ToCloud> = {}): ToCloud => ({ app: 'claude', thread, request, images: [], earlier, ticked: new Set(['a']), pages: 'every', kept: [], now: 7, save: async () => undefined, ...over });

describe('toCloud', () => {
  it('writes down where everything goes, as one, before there’s anything to send', async () => {
    let given: Given | null = null;
    let made = false;
    const going = toCloud(what({ save: async (g) => void ((given = g), expect(made).toBe(false)) })).then((m) => ((made = true), m));
    const message = (await going)!;
    expect(message.text).toContain('"turns":[{"role":"assistant","text":"A summary"}]');
    expect(message.text.endsWith('Write it nicely\n\nAttached: tab t1 · news.example')).toBe(true);
    const { thread: t, messages } = given!;
    expect(t).not.toHaveProperty('left');
    expect(t.apps).toEqual([newAssistantApp('ollama'), { app: 'claude', sessionId: null, held: [], asked: 'q', told: ['https://news.example/a'] }]);
    expect(messages.map((m) => [m.id, (m.body as { sent?: unknown }).sent])).toEqual([
      ['a', [{ app: 'claude', at: 7 }]],
      ['q', [{ app: 'claude', at: 7, request: true }]],
    ]);
    // What was here isn't changed by it: the caller's are the new ones.
    expect(thread.left).toBe(false);
    expect(request.body).toMatchObject({ sent: [] });
  });

  it('couldn’t be saved: there’s no message (A10)', async () => {
    await expect(toCloud(what({ save: async () => Promise.reject(new Error('disk full')) }))).rejects.toThrow('disk full');
  });

  it('from a site kept here: no message, and nothing is written down', async () => {
    const save = async () => expect.unreachable();
    expect(await toCloud(what({ request: { ...request, body: { ...request.body, from: ['https://bank.example/'] } as never }, kept: ['bank.example'], save }))).toBeNull();
  });

  it('where an item went before stays unknown if it was, and another app’s giving stays', async () => {
    let given: Given | null = null;
    const save = async (g: Given) => void (given = g);
    const was = (sent: unknown) => [{ ...earlier[0]!, body: { ...earlier[0]!.body, sent } as never }];
    const sentOf = () => (given!.messages[0]!.body as { sent?: unknown }).sent;
    await toCloud(what({ earlier: was(undefined), save }));
    expect(sentOf()).toBeUndefined();
    await toCloud(what({ earlier: was([{ app: 'codex', at: 1, request: true }, { app: 'claude', at: 2 }]), save }));
    expect(sentOf()).toEqual([{ app: 'codex', at: 1, request: true }, { app: 'claude', at: 7 }]);
  });
});

describe('what a tool gives back', () => {
  const kept = ['bank.example'];
  const said = 'MARKER words of a page';

  it.each<[string, readonly string[] | 'unknown' | undefined, boolean]>([
    ['Chord’s words alone', [], true],
    ['another site', ['https://news.example/'], true],
    ['a kept site among others', ['https://news.example/', 'https://login.bank.example/x'], false],
    ['unknown', 'unknown', false],
    ['no list at all: a tool that forgot it', undefined, false],
  ])('with a site kept here, from %s', (_what, from, goes) => {
    const out = resultForCloud({ text: said, ...(from ? { from } : {}) }, kept, []);
    expect(out.text === said).toBe(goes);
    // Dropped whole, in words that name nothing.
    if (!goes) {
      expect(out).toMatchObject({ isError: true, image: undefined });
      expect(out.text).not.toMatch(/MARKER|bank|news/);
    }
    expect(resultForCloud({ text: said, ...(from ? { from } : {}) }, [], []).text).toBe(said);
  });

  it('a picture is dropped as text is', () => {
    expect(resultForCloud({ image: { data: 'x', mimeType: 'image/png' } }, kept, []).image).toBeUndefined();
    expect(resultForCloud({ image: { data: 'x', mimeType: 'image/png' } }, [], []).image).toEqual({ data: 'x', mimeType: 'image/png' });
  });

  it('a request with no chat, about a kept site: none', () => {
    expect(requestForCloud('Restyle bank.example: bigger', ['https://bank.example/'], kept)).toBeNull();
    expect(requestForCloud('Restyle news.example: bigger', ['https://news.example/'], kept)!.text).toBe('Restyle news.example: bigger');
  });
});

describe('nothing goes round them (A1)', () => {
  const main = resolve(import.meta.dirname, '../../src/main');
  const files = readdirSync(main, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => [f.replaceAll('\\', '/'), readFileSync(join(main, f), 'utf8')] as const);
  const lines = (pattern: RegExp) => files.flatMap(([f, text]) => text.split('\n').filter((l) => pattern.test(l)).map((l) => `${f}: ${l.trim()}`));

  it('every call of a session’s send, and each is given what to-cloud.ts made, or is a local one', () => {
    expect(lines(/\bsession\??\.send\(/)).toEqual([
      'assistant/service.ts: session.send(going);',
      'assistant/service.ts: return going && { send: () => session.send(going), undo };',
      'assistant/service.ts: return { send: () => session.send(earlierTurns(earlier) + userTurnText(text, attachments), images), undo: () => undefined };',
    ]);
  });

  it('nothing else calls itself one, and only these places make one', () => {
    expect(lines(/\bas (unknown as )?Cloud(Message|Result)\b/)).toEqual([]);
    expect(lines(/\b(toCloud|requestForCloud)\(/).filter((l) => !l.startsWith('assistant/to-cloud.ts'))).toEqual(['assistant/service.ts: const going = requestForCloud(request.text, from, this.kept());', 'assistant/service.ts: const going = await toCloud({']);
    expect(lines(/new (ClaudeSession|CodexSession)\(/)).toHaveLength(3);
  });
});
