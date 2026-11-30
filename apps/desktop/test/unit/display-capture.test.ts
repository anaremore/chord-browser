/**
 * Display capture only through Chord's picker (display-capture.ts): a grant the picker hears of as it's given (Electron
 * calls the display-media handler inside it) stands; one it doesn't stops every renderer process of the tab.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WebContents } from 'electron';
import { grantThroughPicker, pickerAsked } from '../../src/main/display-capture';

/** A tab: its frames' processes (the page's, a frame of another site's), and its crash. */
const page = (pids: number[] = [4101, 4102]) => ({
  isDestroyed: () => false,
  forcefullyCrashRenderer: vi.fn(),
  mainFrame: { framesInSubtree: pids.map((pid) => ({ osProcessId: pid })) },
});

afterEach(() => vi.restoreAllMocks());

describe('display capture through the picker only', () => {
  it('getDisplayMedia: granted, the picker asked inside the grant, the tab left alone', () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const contents = page();
    const callback = vi.fn(() => pickerAsked());
    grantThroughPicker(contents as unknown as WebContents, callback);
    expect(callback).toHaveBeenCalledWith(true);
    expect(contents.forcefullyCrashRenderer).not.toHaveBeenCalled();
    expect(kill).not.toHaveBeenCalled();
  });

  it('a desktop source asked another way: every renderer process of the tab killed (a frame of another site’s too), then the page crashed', () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const contents = page([4101, 4102, 4101]);
    const callback = vi.fn();
    grantThroughPicker(contents as unknown as WebContents, callback);
    expect(callback).toHaveBeenCalledWith(true);
    expect(kill.mock.calls).toEqual([
      [4101, 'SIGKILL'],
      [4102, 'SIGKILL'],
    ]);
    expect(contents.forcefullyCrashRenderer).toHaveBeenCalledTimes(1);
  });

  it('never Chord’s own process, nor a pid that isn’t one', () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const contents = page([process.pid, 0, -1, 4103]);
    grantThroughPicker(contents as unknown as WebContents, vi.fn());
    expect(kill.mock.calls).toEqual([[4103, 'SIGKILL']]);
  });

  it('a tab already gone, or none: nothing to stop', () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const contents = { isDestroyed: () => true, forcefullyCrashRenderer: vi.fn(), mainFrame: { framesInSubtree: [] } };
    grantThroughPicker(contents as unknown as WebContents, vi.fn());
    grantThroughPicker(null, vi.fn());
    expect(contents.forcefullyCrashRenderer).not.toHaveBeenCalled();
    expect(kill).not.toHaveBeenCalled();
  });
});
