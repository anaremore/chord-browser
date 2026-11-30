/**
 * Display capture only through Chord's picker (display-capture.ts): a grant the picker hears of as it's given (Electron
 * calls the display-media handler inside it) stands; one it doesn't stops the page's renderer.
 */
import { describe, expect, it, vi } from 'vitest';
import type { WebContents } from 'electron';
import { grantThroughPicker, pickerAsked } from '../../src/main/display-capture';

const page = () => ({ isDestroyed: () => false, forcefullyCrashRenderer: vi.fn() });

describe('display capture through the picker only', () => {
  it('getDisplayMedia: granted, the picker asked inside the grant, the page left alone', () => {
    const contents = page();
    const callback = vi.fn(() => pickerAsked());
    grantThroughPicker(contents as unknown as WebContents, callback);
    expect(callback).toHaveBeenCalledWith(true);
    expect(contents.forcefullyCrashRenderer).not.toHaveBeenCalled();
  });

  it('a desktop source asked another way: the picker never hears of it, and the page is stopped at once', () => {
    const contents = page();
    const callback = vi.fn();
    grantThroughPicker(contents as unknown as WebContents, callback);
    expect(callback).toHaveBeenCalledWith(true);
    expect(contents.forcefullyCrashRenderer).toHaveBeenCalledTimes(1);
  });

  it('a page already gone: nothing to stop', () => {
    const contents = { isDestroyed: () => true, forcefullyCrashRenderer: vi.fn() };
    grantThroughPicker(contents as unknown as WebContents, vi.fn());
    expect(contents.forcefullyCrashRenderer).not.toHaveBeenCalled();
    grantThroughPicker(null, vi.fn());
  });
});
