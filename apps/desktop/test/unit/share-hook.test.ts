/**
 * #510, #517 round 1: sharing's watch. `watchShares` (Chord's own world) counts the tracks reported to it and stops
 * them; `shareHook` (the page's world, as its document starts) reports each track `getDisplayMedia` gives the page, and
 * each clone of a reported or display-captured track, without running anything the page put in its world.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SHARE_EVENT, shareHook, watchShares } from '../../src/preload/share-hook';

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

/** The element the hook reports on, as Chord's world listens on it. */
function element() {
  const listeners: ((event: { track?: unknown }) => void)[] = [];
  return {
    addEventListener: (type: string, listener: (event: { track?: unknown }) => void) => {
      if (type === SHARE_EVENT) listeners.push(listener);
    },
    report: (track: unknown) => listeners.forEach((l) => l({ track })),
  };
}
const Event = class {
  constructor(readonly type: string) {}
};

describe('sharing’s watch (#510, #517)', () => {
  it('nothing heard: none live, none told of; Stop says it can’t reach the share', () => {
    const on = element();
    const shares = watchShares(on, Event);
    expect(shares.count()).toEqual({ live: 0, heard: 0 });
    expect(shares.stop()).toBe(-1);
  });

  it('counts the reported tracks that still capture, and how many it was told of in all', () => {
    const on = element();
    const shares = watchShares(on, Event);
    const a = new FakeTrack();
    const b = new FakeTrack();
    on.report(a);
    on.report(b);
    on.report({ notATrack: true });
    expect(shares.count()).toEqual({ live: 2, heard: 2 });
    a.stop();
    expect(shares.count()).toEqual({ live: 1, heard: 2 });
    b.stop();
    expect(shares.count()).toEqual({ live: 0, heard: 2 });
    // A second share in the same document: told of more (main reads `heard` before it, #517's S1).
    on.report(new FakeTrack());
    expect(shares.count()).toEqual({ live: 1, heard: 3 });
  });

  it('Stop ends each that captures and says "ended" to the page, as the OS would', () => {
    const on = element();
    const shares = watchShares(on, Event);
    const a = new FakeTrack();
    const b = new FakeTrack();
    b.stop();
    on.report(a);
    on.report(b);
    expect(shares.stop()).toBe(1);
    expect(a.readyState).toBe('ended');
    expect(a.heard).toEqual(['ended']);
    expect(b.heard).toEqual([]);
    expect(shares.count()).toEqual({ live: 0, heard: 2 });
  });
});

/** A page's world for the hook: its own media classes, the real Reflect, WeakSet, Proxy and Promise. */
function page() {
  class Track {
    constructor(public settings: Record<string, unknown>) {}
    getSettings() {
      return this.settings;
    }
    clone() {
      return new Track(this.settings);
    }
  }
  class Stream {
    constructor(public tracks: Track[]) {}
    getTracks() {
      return this.tracks;
    }
    clone() {
      return new Stream(this.tracks.map((t) => new Track(t.settings)));
    }
  }
  const reported: unknown[] = [];
  const inits: object[] = [];
  class TrackEvent {
    track: unknown;
    constructor(
      readonly type: string,
      init: { track: unknown; bubbles?: unknown; cancelable?: unknown; composed?: unknown },
    ) {
      // As the platform reads its options dictionary.
      void [init.bubbles, init.cancelable, init.composed];
      this.track = init.track;
      inits.push(init);
    }
  }
  const to = { events: [] as TrackEvent[] };
  /** The promise getDisplayMedia itself returned (the one the hook waits on). */
  const asked: { inner?: Promise<unknown> } = {};
  const display = () => new Stream([new Track({ displaySurface: 'monitor' })]);
  const world = {
    Reflect,
    WeakSet,
    Proxy,
    Promise,
    MediaStreamTrackEvent: TrackEvent,
    EventTarget: {
      prototype: {
        dispatchEvent(this: typeof to, event: TrackEvent) {
          this.events.push(event);
          reported.push(event.track);
          return true;
        },
      },
    },
    MediaDevices: { prototype: { getDisplayMedia: () => (asked.inner = Promise.resolve(display())) } as Record<string, unknown> },
    MediaStream: { prototype: Stream.prototype as unknown as Record<string, unknown> },
    MediaStreamTrack: { prototype: Track.prototype as unknown as Record<string, unknown> },
  };
  // The hook's own source, run with this world as its globalThis.
  new Function('globalThis', `return (${shareHook.toString()})`)(world)(to);
  const getDisplayMedia = () => (world.MediaDevices.prototype['getDisplayMedia'] as () => Promise<Stream>).call({});
  return { world, to, reported, inits, getDisplayMedia, Track, Stream, asked };
}

const restore: (() => void)[] = [];
afterEach(() => {
  while (restore.length) restore.pop()!();
});
/** Patch a built-in for one test, as a page would; put back after it. */
function patch(target: object, key: PropertyKey, descriptor: PropertyDescriptor) {
  const was = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, ...descriptor });
  restore.push(() => (was ? Object.defineProperty(target, key, was) : delete (target as Record<PropertyKey, unknown>)[key]));
}

describe('the hook in the page’s world (#517 round 1, S3)', () => {
  it('reports each track getDisplayMedia gives the page, on the preload’s element, before the page has it', async () => {
    const p = page();
    const stream = await p.getDisplayMedia();
    expect(p.reported).toEqual(stream.getTracks());
    expect(p.to.events.map((e) => e.type)).toEqual([SHARE_EVENT]);
  });

  it('B1: a getter the page put on Promise.prototype.constructor never runs inside the hook’s then', async () => {
    const p = page();
    // Which promises the page's getter was read on: never the one getDisplayMedia returned, which the hook's `then`
    // reads its constructor from (code there could clone the tracks and stop the originals before they're reported).
    // An await's read of the promise the page gets is the page's own business.
    const on: unknown[] = [];
    patch(Promise.prototype, 'constructor', {
      get(this: unknown) {
        on.push(this);
        return Promise;
      },
    });
    const stream = await p.getDisplayMedia();
    expect(p.reported).toEqual(stream.getTracks());
    expect(p.asked.inner).toBeDefined();
    expect(on).not.toContain(p.asked.inner);
  });

  it('B2: a getter the page put on Object.prototype for the event’s options never runs, and the report goes out', async () => {
    const p = page();
    patch(Object.prototype, 'bubbles', {
      get: () => {
        throw new Error('the page');
      },
    });
    const stream = await p.getDisplayMedia();
    expect(p.reported).toEqual(stream.getTracks());
    expect(p.inits.every((i) => Object.getPrototypeOf(i) === null)).toBe(true);
  });

  it('S2: a clone of a reported track, or of any track that captures a display, is reported; another isn’t', async () => {
    const p = page();
    const stream = await p.getDisplayMedia();
    const [track] = stream.getTracks();
    const copy = track!.clone();
    expect(p.reported).toContain(copy);
    // A display track Chord wasn't told of (got another way): its clone still is.
    const other = new p.Track({ displaySurface: 'window' });
    const otherCopy = other.clone();
    expect(p.reported).toContain(otherCopy);
    // A camera's: not a share.
    const camera = new p.Track({ deviceId: 'cam' });
    expect(p.reported).not.toContain(camera.clone());
    // A stream's clone: its display tracks' copies.
    const streamCopy = stream.clone();
    expect(p.reported).toContain(streamCopy.getTracks()[0]);
  });

  it('what the page patches after the hook is in changes nothing of it', async () => {
    const p = page();
    // The page's world, after the hook: dispatchEvent, Reflect.apply, WeakSet, then, getTracks all replaced.
    p.world.EventTarget.prototype.dispatchEvent = () => true;
    patch(Reflect, 'apply', { value: () => undefined, writable: true });
    patch(WeakSet.prototype, 'add', { value: () => undefined, writable: true });
    patch(Promise.prototype, 'then', {
      value: function (this: Promise<unknown>, ...args: unknown[]) {
        return (Object.getOwnPropertyDescriptor(Promise.prototype, 'catch')!.value as (...a: unknown[]) => unknown).call(this, ...args.slice(1));
      },
      writable: true,
    });
    (p.world.MediaStream.prototype as Record<string, unknown>)['getTracks'] = () => [];
    restore.reverse();
    const asked = (p.world.MediaDevices.prototype['getDisplayMedia'] as () => Promise<unknown>).call({});
    // Read back with the built-in then (restored before the assertion's await).
    while (restore.length) restore.pop()!();
    const stream = (await asked) as { tracks: unknown[] };
    expect(p.reported).toEqual(stream.tracks);
  });
});
