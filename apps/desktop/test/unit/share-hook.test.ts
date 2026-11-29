/**
 * #510: sharing's watch in Chord's own world (preload/share-hook.ts). It says -1 until the hook has reported a track,
 * counts the reported ones that still capture, and stops them as the OS would.
 */
import { describe, expect, it } from 'vitest';
import { watchShares } from '../../src/preload/share-hook';

class FakeTrack {
  readyState = 'live';
  heard: string[] = [];
  stop() {
    this.readyState = 'ended';
  }
  dispatchEvent(event: { type: string }) {
    this.heard.push(event.type);
    return true;
  }
}

function setup() {
  const listeners = new Map<string, (event: { track?: unknown }) => void>();
  const win = {
    addEventListener: (type: string, listener: (event: { track?: unknown }) => void) => listeners.set(type, listener),
    Event: class {
      constructor(readonly type: string) {}
    },
  };
  const shares = watchShares(win, 'chord-share-x');
  const report = (track: unknown, type = 'chord-share-x') => listeners.get(type)?.({ track });
  return { shares, report };
}

describe('sharing’s watch (#510)', () => {
  it('-1 until a track is reported: main keeps showing the share, and says it can’t stop it', () => {
    const { shares, report } = setup();
    expect(shares.count()).toBe(-1);
    expect(shares.stop()).toBe(-1);
    // Another type than this document's: nothing.
    report(new FakeTrack(), 'chord-share-other');
    expect(shares.count()).toBe(-1);
  });

  it('counts the reported tracks that still capture; 0 once each has ended', () => {
    const { shares, report } = setup();
    const a = new FakeTrack();
    const b = new FakeTrack();
    report(a);
    report(b);
    report({ notATrack: true });
    expect(shares.count()).toBe(2);
    a.stop();
    expect(shares.count()).toBe(1);
    b.stop();
    expect(shares.count()).toBe(0);
  });

  it('Stop ends each that captures and says "ended" to the page, as the OS would', () => {
    const { shares, report } = setup();
    const a = new FakeTrack();
    const b = new FakeTrack();
    b.stop();
    report(a);
    report(b);
    expect(shares.stop()).toBe(1);
    expect(a.readyState).toBe('ended');
    expect(a.heard).toEqual(['ended']);
    expect(b.heard).toEqual([]);
    expect(shares.count()).toBe(0);
  });
});
