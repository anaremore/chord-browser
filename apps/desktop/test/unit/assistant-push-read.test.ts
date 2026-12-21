/**
 * #971: the assistant panel's update (AssistantService's schedulePush, then pushAll) ends quietly when chord-data
 * can't answer as it reads (closed as Chord quits, say): no rejection left unhandled, and the next update runs anew.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '/tmp', isPackaged: false }, ipcMain: { on: () => undefined, handle: () => undefined }, BrowserWindow: class {}, net: {}, shell: {}, nativeImage: {}, webContents: { getAllWebContents: () => [] } }));

afterEach(() => vi.useRealTimers());

describe('the assistant panel’s update, chord-data not answering (#971)', () => {
  it('ends with nothing unhandled; the next update runs again', async () => {
    vi.useFakeTimers();
    const { AssistantService } = await import('../../src/main/assistant/service');
    const service = Object.create(AssistantService.prototype) as { schedulePush(): void; pushAll(): Promise<void>; pushTimer: unknown };
    service.pushTimer = undefined;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => void unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      let pushes = 0;
      service.pushAll = () => (pushes++, Promise.reject(new Error('chord-data: assistant before open')));
      service.schedulePush();
      await vi.advanceTimersByTimeAsync(100);
      // A turn of the event loop, for Node to report one left unhandled.
      vi.useRealTimers();
      await new Promise((done) => setTimeout(done, 10));
      expect(unhandled).toEqual([]);
      vi.useFakeTimers();
      service.schedulePush();
      await vi.advanceTimersByTimeAsync(100);
      expect(pushes).toBe(2);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
