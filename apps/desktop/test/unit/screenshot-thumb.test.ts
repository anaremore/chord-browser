/**
 * #657: a screenshot whose thumbnail was left out (its capture didn't answer in time, so it's empty) is listed with the
 * list's plain placeholder, never an empty image; Ask about it shows the picture it sends instead.
 */
import type { ScreenshotEntry } from '@chord/core';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ clipboard: {}, ClipboardItem: class {} }));
const { Screenshots } = await import('../../src/main/screenshots/service');

const entry: ScreenshotEntry = { id: 'a'.repeat(24), kind: 'page', createdAt: 1, width: 1000, height: 2460, bytes: 10, title: 'Panel', url: 'https://site.test/' };
const ask = Buffer.from('ask-jpeg');

function setup(thumb: Buffer) {
  const disk = {
    list: async () => [entry],
    add: async () => undefined,
    png: async () => Buffer.from('png'),
    thumb: async () => thumb,
    ask: async () => ask,
    remove: async () => undefined,
    clear: async () => undefined,
  };
  const askAssistant = vi.fn();
  const shots = new Screenshots({ uiScale: () => 1, keep: () => true, disk: disk as never, saveFile: async () => undefined, assistantReady: () => true, askAssistant });
  const w = { id: 'w1', isPrivate: false } as never;
  return { shots, w, askAssistant };
}

describe('a thumbnail left out (#657)', () => {
  it('listed with the placeholder (no image), never an empty data URL; one there, as an image', async () => {
    const none = setup(Buffer.alloc(0));
    expect((await none.shots.list(none.w))[0]!.thumb).toBeNull();
    const some = setup(Buffer.from('thumb-jpeg'));
    expect((await some.shots.list(some.w))[0]!.thumb).toBe(`data:image/jpeg;base64,${Buffer.from('thumb-jpeg').toString('base64')}`);
  });

  it('Ask about it: the composer shows the picture it sends; with a thumbnail, the thumbnail', async () => {
    const none = setup(Buffer.alloc(0));
    await none.shots.act(none.w, entry.id, 'assistant');
    expect(none.askAssistant.mock.calls[0]![1]).toMatchObject({ bytes: ask, thumb: ask });
    const some = setup(Buffer.from('thumb-jpeg'));
    await some.shots.act(some.w, entry.id, 'assistant');
    expect(some.askAssistant.mock.calls[0]![1]).toMatchObject({ bytes: ask, thumb: Buffer.from('thumb-jpeg') });
  });
});
