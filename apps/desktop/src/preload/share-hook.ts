/**
 * Sharing's watch (#510; ARCHITECTURE.md §9). Electron can't end a share from outside the page, and nothing in main
 * says whether a page still captures a screen or a window, so Chord follows the page's shared tracks itself: to tell
 * when sharing is over, and to stop it from the sidebar.
 *
 * Two halves, so the page can't make Chord say sharing ended while it captures:
 * - `shareHook`, in the page's own world as its document starts, before any of its scripts: it wraps
 *   `getDisplayMedia` and the two ways to clone a track, and reports each track the page gets, and each clone of a
 *   reported or display-captured track, to Chord's world: as a `MediaStreamTrackEvent` dispatched on an element the
 *   preload made (`watchShares`), which the page never holds. What it calls on its way was taken as it started
 *   (`Reflect`, `dispatchEvent`, the event's constructor, `then`, `getTracks`, `getSettings`, the originals it
 *   wraps), and it reads nothing through a prototype the page owns: the promise it waits on gets its own
 *   `constructor` (undefined: the built-in `then` then makes its promise without asking the page), and the event's
 *   options have no prototype. A page that patches its world later doesn't run code inside the report.
 * - `watchShares`, in Chord's own world (the preload's): it hears those events, keeps the tracks (each by this world's
 *   own wrapper of the same track), and answers main with this world's own `readyState` and `stop()`, which the page
 *   can't patch. Until it has heard of a track, main keeps showing the share.
 */

/** The page's globals the hook touches (the preload's project has no DOM types; this runs in the page's own world). */
interface HookGlobals {
  MediaDevices?: { prototype: Record<string, unknown> };
  MediaStream?: { prototype: Record<string, unknown> };
  MediaStreamTrack?: { prototype: Record<string, unknown> };
  MediaStreamTrackEvent?: new (type: string, init: object) => unknown;
  EventTarget: { prototype: { dispatchEvent: (event: unknown) => boolean } };
  WeakSet: WeakSetConstructor;
  Proxy: ProxyConstructor;
  Promise: PromiseConstructor;
  Reflect: typeof Reflect;
}

/** The event the hook reports a track with, on the preload's element. */
export const SHARE_EVENT = 'chord-share';

/**
 * Runs in the page's world (`contextBridge.executeInMainWorld`): self-contained, as it's sent as source. `to`: the
 * element the preload made (in no document), which the hook reports on; only the hook and the preload hold it.
 */
export function shareHook(to: unknown): void {
  'use strict';
  const g = globalThis as unknown as HookGlobals;
  const R = g.Reflect;
  const apply = R.apply;
  const define = R.defineProperty;
  const dispatch = g.EventTarget.prototype.dispatchEvent;
  const TrackEvent = g.MediaStreamTrackEvent;
  const mediaDevices = g.MediaDevices?.prototype;
  const streams = g.MediaStream?.prototype;
  const tracks = g.MediaStreamTrack?.prototype;
  if (!TrackEvent || !mediaDevices || !streams || !tracks || !to) return;
  const getDisplayMedia = mediaDevices['getDisplayMedia'];
  const getTracks = streams['getTracks'] as (this: unknown) => unknown[];
  const getSettings = tracks['getSettings'] as (this: unknown) => Record<string, unknown>;
  const cloneTrack = tracks['clone'];
  const cloneStream = streams['clone'];
  const then = g.Promise.prototype.then;
  const seen = new g.WeakSet<object>();
  const add = g.WeakSet.prototype.add;
  const has = g.WeakSet.prototype.has;
  const ProxyOf = g.Proxy;
  if (typeof getDisplayMedia !== 'function' || typeof getTracks !== 'function') return;

  const report = (track: unknown) => {
    try {
      apply(add, seen, [track as object]);
      // Options with no prototype: their dictionary is read without a getter the page put on Object.prototype.
      // The event's name written out: the hook is sent as source, so it reads nothing of this module (SHARE_EVENT).
      apply(dispatch, to, [new TrackEvent('chord-share', { __proto__: null, track })]);
    } catch {
      // Nothing the page can reach throws here; a failure goes unreported, which keeps the share shown.
    }
  };
  // Indexes only: a for…of would call the page's Array iterator.
  const listOf = (stream: unknown): unknown[] => {
    try {
      return apply(getTracks, stream, []);
    } catch {
      return [];
    }
  };
  // A track Chord reported, or one that captures a display (its own settings say so, read by the getter taken first).
  const shared = (track: unknown) => {
    try {
      if (apply(has, seen, [track as object])) return true;
      const settings = typeof getSettings === 'function' ? apply(getSettings, track, []) : null;
      return Boolean(settings && R.getOwnPropertyDescriptor(settings, 'displaySurface'));
    } catch {
      return false;
    }
  };
  const reportAll = (stream: unknown) => {
    const list = listOf(stream);
    for (let i = 0; i < list.length; i++) report(list[i]);
    return stream;
  };
  // Each wrapper is a Proxy of the original, so it still reads as built-in.
  mediaDevices['getDisplayMedia'] = new ProxyOf(getDisplayMedia as (...args: unknown[]) => unknown, {
    apply: (target, self, args) => {
      const asked = apply(target, self, args) as object;
      // Its own constructor, undefined: `then` makes its promise with the built-in Promise, never a constructor (or a
      // getter for one) the page put on Promise.prototype, so nothing of the page's runs before the tracks are reported.
      // A promise that won't take it isn't the built-in's: the page gets it as it is (unreported: the share stays shown).
      if (!define(asked, 'constructor', { __proto__: null, value: undefined } as PropertyDescriptor)) return asked;
      return apply(then, asked, [reportAll]);
    },
  });
  // A clone captures as its original does: reported when its original was, or captures a display.
  if (typeof cloneTrack === 'function')
    tracks['clone'] = new ProxyOf(cloneTrack as (...args: unknown[]) => unknown, {
      apply: (target, self, args) => {
        const copy = apply(target, self, args);
        if (shared(self)) report(copy);
        return copy;
      },
    });
  if (typeof cloneStream === 'function')
    streams['clone'] = new ProxyOf(cloneStream as (...args: unknown[]) => unknown, {
      apply: (target, self, args) => {
        const copy = apply(target, self, args);
        const from = listOf(self);
        const toList = listOf(copy);
        for (let i = 0; i < from.length && i < toList.length; i++) if (shared(from[i])) report(toList[i]);
        return copy;
      },
    });
}

/** A shared track, as Chord's own world sees it. */
interface Track {
  readyState: string;
  stop(): void;
  dispatchEvent(event: unknown): boolean;
}

/** The element the hook reports on, in Chord's own world. */
interface Reports {
  addEventListener(type: string, listener: (event: { track?: unknown }) => void): void;
}

/**
 * In the preload's world: hears the hook's reports on `on` (an element in no document, which `document.open()` can't
 * take away) and answers main. `count`: how many of the page's shared tracks still capture, and how many it has been
 * told of in this document in all (main compares that with what it read as a share began). `stop`: ends each that
 * still captures, as the OS would (its "ended" event), and says how many; -1 before it has heard of one (Chord can't
 * reach that share).
 */
export function watchShares(on: Reports, Event: new (type: string) => unknown): { count(): { live: number; heard: number }; stop(): number } {
  const tracks = new Set<Track>();
  let heard = 0;
  // Those that ended are let go, so the page can drop them.
  const prune = () => {
    for (const t of tracks) if (t.readyState !== 'live') tracks.delete(t);
  };
  on.addEventListener(SHARE_EVENT, (event) => {
    const track = event.track as Track | undefined;
    if (!track || typeof track.readyState !== 'string') return;
    prune();
    tracks.add(track);
    heard++;
  });
  return {
    count: () => {
      prune();
      return { live: tracks.size, heard };
    },
    stop: () => {
      if (heard === 0) return -1;
      prune();
      let stopped = 0;
      for (const t of [...tracks]) {
        t.stop();
        // stop() doesn't fire "ended"; pages listen for it to say sharing stopped, as when the OS ends it.
        t.dispatchEvent(new Event('ended'));
        stopped++;
      }
      prune();
      return stopped;
    },
  };
}
