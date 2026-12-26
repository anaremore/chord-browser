/**
 * IPC requests that can carry a password or a passphrase (`passwords:` and `auth:` channels, S17 §7, *Where the
 * key lives*): a bad one is refused without a word about what was in it, so no zod message, which can quote what it
 * read, reaches a log or a crash report.
 */
import { describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>();
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, run: (event: unknown, payload: unknown) => Promise<unknown>) => handlers.set(channel, run) } }));

const { handle, registerCaller } = await import('../../src/main/ipc');

/** The popover's page, registered as Chord's UI. */
const frame = { url: 'chord://popover/index.html' };
const popover = { id: 7, mainFrame: frame, once: () => undefined };
registerCaller(popover as never, 'popover', ['chord://popover']);
const call = (channel: string, payload: unknown) => handlers.get(channel)!({ sender: popover, senderFrame: frame }, payload);
/** Settings' page, registered as Chord's own (the `internal` role sync's channels take). */
const settingsFrame = { url: 'chord://settings/index.html' };
const settings = { id: 8, mainFrame: settingsFrame, once: () => undefined };
registerCaller(settings as never, 'internal', ['chord://settings']);
const callInternal = (channel: string, payload: unknown) => handlers.get(channel)!({ sender: settings, senderFrame: settingsFrame }, payload);

/** The card over a page that asks (#240): what you type for a `prompt` goes through it. */
const dialogFrame = { url: 'chord://dialog/index.html' };
const dialog = { id: 9, mainFrame: dialogFrame, once: () => undefined };
registerCaller(dialog as never, 'dialog', ['chord://dialog']);
const callDialog = (payload: unknown) => handlers.get('dialog:answer')!({ sender: dialog, senderFrame: dialogFrame }, payload);

/** The overlay's page, registered as Chord's UI (`search:image`, `assistant:ask`, `history:search`). */
const overlayFrame = { url: 'chord://overlay/index.html' };
const overlay = { id: 10, mainFrame: overlayFrame, once: () => undefined };
registerCaller(overlay as never, 'overlay', ['chord://overlay']);
const callOverlay = (channel: string, payload: unknown) => handlers.get(channel)!({ sender: overlay, senderFrame: overlayFrame }, payload);

const PASSWORD = 'Zq9-never-in-an-error';

describe('what you type for a page’s prompt (#240)', () => {
  it.each([
    ['more than it takes', { id: 1, ok: true, text: PASSWORD.repeat(6000), stop: false }],
    ['an extra field beside it', { id: 1, ok: true, text: PASSWORD, stop: false, again: PASSWORD }],
    ['a wrong type', { id: 1, ok: PASSWORD, text: PASSWORD, stop: false }],
  ])('dialog:answer with %s: refused, saying nothing of it', async (_name, payload) => {
    const answer = vi.fn();
    handle('dialog:answer', answer as never);
    const error = await callDialog(payload).then(
      () => null,
      (e: Error) => e,
    );
    expect(answer).not.toHaveBeenCalled();
    expect(error?.message).toBe('dialog:answer: invalid request');
    expect(JSON.stringify({ message: error?.message, stack: error?.stack, cause: (error as { cause?: unknown }).cause })).not.toContain(PASSWORD);
  });

  it('only the card answers: the popover and Settings are refused, whatever they send', async () => {
    const answer = vi.fn();
    handle('dialog:answer', answer as never);
    const good = { id: 1, ok: true, text: 'typed', stop: false };
    await expect(call('dialog:answer', good)).rejects.toThrow();
    await expect(callInternal('dialog:answer', good)).rejects.toThrow();
    expect(answer).not.toHaveBeenCalled();
    await callDialog(good);
    expect(answer).toHaveBeenCalledExactlyOnceWith(good, dialog);
  });
});

describe('a bad request on a channel that carries a password', () => {
  it.each([
    ['a password too long', { id: 1, credentials: { username: 'ada', password: `${PASSWORD}${'x'.repeat(1000)}` } }],
    ['an extra field beside it', { id: 1, credentials: { username: 'ada', password: PASSWORD, realm: PASSWORD } }],
    ['an index without its username', { id: 1, credentials: { account: 0, password: PASSWORD } }],
    ['a wrong type for remember', { id: 1, credentials: { username: 'ada', password: PASSWORD }, remember: PASSWORD }],
  ])('auth:respond with %s: refused, saying nothing of it', async (_name, payload) => {
    const respond = vi.fn();
    handle('auth:respond', respond as never);
    const error = await call('auth:respond', payload).then(
      () => null,
      (e: Error) => e,
    );
    expect(respond).not.toHaveBeenCalled();
    expect(error?.message).toBe('auth:respond: invalid request');
    expect(JSON.stringify({ message: error?.message, stack: error?.stack, cause: (error as { cause?: unknown }).cause })).not.toContain(PASSWORD);
  });

  it('a good one reaches the handler', async () => {
    const respond = vi.fn();
    handle('auth:respond', respond as never);
    await call('auth:respond', { id: 1, credentials: { account: 0, username: 'ada' }, remember: true });
    expect(respond).toHaveBeenCalledWith({ id: 1, credentials: { account: 0, username: 'ada' }, remember: true }, popover);
  });
});

describe('a bad request on a sync channel, which carries the sync passphrase (security review)', () => {
  it.each([
    ['sync:unlock', 'a passphrase too long', { passphrase: `${PASSWORD}${'x'.repeat(5000)}` }],
    ['sync:unlock', 'an extra field beside it', { passphrase: PASSWORD, hint: PASSWORD }],
    ['sync:setup', 'a folder id that isn’t text', { folderId: 7, passphrase: PASSWORD }],
    ['sync:join', 'a wrong type', { folderId: 1, passphrase: PASSWORD }],
    ['sync:startOver', 'a passphrase that isn’t text', { passphrase: [PASSWORD] }],
  ])('%s with %s: refused, saying nothing of it', async (channel, _name, payload) => {
    const run = vi.fn();
    handle(channel as never, run as never);
    const error = await callInternal(channel, payload).then(
      () => null,
      (e: Error) => e,
    );
    expect(run).not.toHaveBeenCalled();
    expect(error?.message).toBe(`${channel}: invalid request`);
    expect(JSON.stringify({ message: error?.message, stack: error?.stack, cause: (error as { cause?: unknown }).cause })).not.toContain(PASSWORD);
  });
});

describe('IPC payload size budgets (binary vs non-binary)', () => {
  const imageSearchPayload = (byteLength: number, extra?: Record<string, unknown>) => ({
    engine: 'google' as const,
    where: 'front' as const,
    image: { bytes: new Uint8Array(byteLength).fill(0xab), width: 1000, height: 600, originalWidth: 2000, originalHeight: 1200 },
    ...extra,
  });
  const assistantAskPayload = (bytesLength: number, thumbLength: number, text = 'what is this?') => ({
    text,
    image: {
      bytes: new Uint8Array(bytesLength).fill(0xcd),
      thumb: new Uint8Array(thumbLength).fill(0xef),
      width: 1000,
      height: 600,
    },
  });

  it.each([
    ['search:image with a realistic 150 KB JPEG', 'search:image', imageSearchPayload(150_000)],
    ['search:image at its 4 MB binary cap', 'search:image', imageSearchPayload(4_000_000)],
    ['assistant:ask with a realistic 200 KB JPEG and 25 KB thumb', 'assistant:ask', assistantAskPayload(200_000, 25_000)],
    ['assistant:ask at its 4.5 MB combined binary cap', 'assistant:ask', assistantAskPayload(4_000_000, 500_000)],
  ])('allows %s', async (_name, channel, payload) => {
    const run = vi.fn();
    handle(channel as never, run as never);
    await callOverlay(channel, payload);
    expect(run).toHaveBeenCalledOnce();
  });

  it.each([
    ['search:image above its 4 MB binary cap', 'search:image', imageSearchPayload(4_000_001)],
    ['assistant:ask above its 4.5 MB combined binary cap', 'assistant:ask', assistantAskPayload(4_000_001, 500_000)],
    ['search:image with >256 KB non-binary JSON', 'search:image', imageSearchPayload(1_000, { extra: 'x'.repeat(260 * 1024) })],
    ['assistant:ask with >256 KB non-binary text', 'assistant:ask', assistantAskPayload(1_000, 500, 'x'.repeat(260 * 1024))],
    ['a normal channel with a >256 KB Uint8Array', 'history:search', { query: new Uint8Array(260 * 1024) }],
    ['a normal channel with a >256 KB ArrayBuffer', 'history:search', { query: new ArrayBuffer(260 * 1024) }],
    ['a normal channel with a >256 KB string', 'history:search', { query: 'x'.repeat(260 * 1024) }],
    ['a huge array', 'history:search', { query: new Array(200_000) }],
    [
      'a deeply nested object',
      'history:search',
      (() => {
        let cur: Record<string, unknown> = { leaf: 1 };
        for (let i = 0; i < 100; i++) cur = { next: cur };
        return cur;
      })(),
    ],
    [
      'a circular reference',
      'history:search',
      (() => {
        const circular: Record<string, unknown> = {};
        circular['self'] = circular;
        return circular;
      })(),
    ],
  ])('rejects %s with IpcDenied', async (_name, channel, payload) => {
    const run = vi.fn();
    handle(channel as never, run as never);
    await expect(callOverlay(channel, payload)).rejects.toThrow(`${channel}: payload too large`);
    expect(run).not.toHaveBeenCalled();
  });
});
