/**
 * Display capture only through Chord's picker (display-capture.ts): a grant the picker hears of as it's given (Electron
 * calls the display-media handler inside it) stands; one it doesn't stops the asking frames' renderer processes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WebContents } from 'electron';
import { askingFrames, grantThroughPicker, pickerAsked } from '../../src/main/display-capture';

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

/** A tab: a page of one site that frames another's page (in that site's own process, which its own tabs use too). */
const framing = () => [
  { origin: 'http://evil.test', url: 'http://evil.test/ask', osProcessId: 5001 },
  { origin: 'http://victim.test', url: 'http://victim.test/', osProcessId: 5002 },
  { origin: 'http://evil.test', url: 'about:blank', osProcessId: 5001 },
  { origin: 'null', url: 'http://evil.test/sandboxed', osProcessId: 5003 },
  { origin: 'null', url: 'http://victim.test/sandboxed', osProcessId: 5002 },
];

describe('the frames that asked: only the asking origin’s, never another site’s it framed', () => {
  it('by its origin, with or without the trailing slash; an about:blank frame of that origin is its own', () => {
    const asked = askingFrames(framing(), { isMainFrame: true, requestingUrl: 'http://evil.test/ask', securityOrigin: 'http://evil.test/' });
    expect(asked.map((f) => f.url)).toEqual(['http://evil.test/ask', 'about:blank']);
    expect(askingFrames(framing(), { securityOrigin: 'http://evil.test' }).map((f) => f.osProcessId)).not.toContain(5002);
  });

  it('an opaque origin (a sandboxed frame, "null"): by its address, among the opaque ones', () => {
    const asked = askingFrames(framing(), { isMainFrame: false, requestingUrl: 'http://evil.test/sandboxed', securityOrigin: 'null' });
    expect(asked.map((f) => f.osProcessId)).toEqual([5003]);
  });

  it('none found: every frame of the tab, as the last resort', () => {
    expect(askingFrames(framing(), { securityOrigin: 'http://elsewhere.test' })).toHaveLength(5);
    expect(askingFrames(framing(), { securityOrigin: 'null', requestingUrl: 'about:srcdoc' })).toHaveLength(5);
  });

  it('a grant the picker didn’t hear of: the asker’s processes killed, never the framed site’s', () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const contents = { isDestroyed: () => false, forcefullyCrashRenderer: vi.fn(), mainFrame: { framesInSubtree: framing() } };
    grantThroughPicker(contents as unknown as WebContents, vi.fn(), { isMainFrame: true, requestingUrl: 'http://evil.test/ask', securityOrigin: 'http://evil.test/' });
    expect(kill.mock.calls).toEqual([[5001, 'SIGKILL']]);
    expect(contents.forcefullyCrashRenderer).toHaveBeenCalledTimes(1);
  });
});
