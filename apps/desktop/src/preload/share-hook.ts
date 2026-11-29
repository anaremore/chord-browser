/**
 * Sharing's watch (#510; ARCHITECTURE.md §9). Electron can't end a share from outside the page, and nothing in main
 * says whether a page still captures a screen or a window, so Chord follows the page's shared tracks itself: to tell
 * when sharing is over, and to stop it from the sidebar.
 *
 * Two halves, so the page can't make Chord say sharing ended while it captures:
 * - `shareHook`, in the page's own world as its document starts, before any of its scripts: it wraps
 *   `getDisplayMedia` and the two ways to clone a track, and reports each track the page gets (and each clone of one)
 *   with a `MediaStreamTrackEvent` of a type made for this document. Everything it calls was taken as it started
 *   (`Reflect.apply`, `dispatchEvent`, the event's constructor, the originals it wraps), so a page that patches its
 *   world later changes nothing of it. A page that learns the type can only report more tracks, which keeps sharing
 *   shown longer: never shorter.
 * - `watchShares`, in Chord's own world (the preload's): it hears those events, keeps the tracks (each by this world's
 *   own wrapper of the same track), and answers main's questions with this world's own `readyState` and `stop()`,
 *   which the page can't patch. Until it has heard of a track it says -1: main keeps showing the share.
 */

/** The page's globals the hook touches (the preload's project has no DOM types; this runs in the page's own world). */
interface HookGlobals {
  MediaDevices?: { prototype: Record<string, unknown> };
  MediaStream?: { prototype: Record<string, unknown> };
  MediaStreamTrack?: { prototype: Record<string, unknown> };
  MediaStreamTrackEvent?: new (type: string, init: { track: unknown }) => unknown;
  EventTarget: { prototype: { dispatchEvent: (event: unknown) => boolean } };
  WeakSet: WeakSetConstructor;
  Proxy: ProxyConstructor;
  Promise: PromiseConstructor;
  Reflect: typeof Reflect;
}

/**
 * Runs in the page's world (`contextBridge.executeInMainWorld`): self-contained, as it's sent as source. `type` is the
 * event type it reports with, made for this document.
 */
export function shareHook(type: string): void {
  const g = globalThis as unknown as HookGlobals;
  const apply = g.Reflect.apply;
  const dispatch = g.EventTarget.prototype.dispatchEvent;
  const TrackEvent = g.MediaStreamTrackEvent;
  const mediaDevices = g.MediaDevices?.prototype;
  const streams = g.MediaStream?.prototype;
  const tracks = g.MediaStreamTrack?.prototype;
  if (!TrackEvent || !mediaDevices || !streams || !tracks) return;
  const getDisplayMedia = mediaDevices['getDisplayMedia'];
  const getTracks = streams['getTracks'] as (this: unknown) => unknown[];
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
      apply(dispatch, globalThis, [new TrackEvent(type, { track })]);
    } catch {
      // The page broke this one; it goes unreported, which keeps the share shown.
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
  const reportAll = (stream: unknown) => {
    const list = listOf(stream);
    for (let i = 0; i < list.length; i++) report(list[i]);
    return stream;
  };
  // Each wrapper is a Proxy of the original, so it still reads as built-in.
  mediaDevices['getDisplayMedia'] = new ProxyOf(getDisplayMedia as (...args: unknown[]) => unknown, {
    apply: (target, self, args) => apply(then, apply(target, self, args), [reportAll]),
  });
  // A clone captures as its original does: reported when its original was.
  if (typeof cloneTrack === 'function')
    tracks['clone'] = new ProxyOf(cloneTrack as (...args: unknown[]) => unknown, {
      apply: (target, self, args) => {
        const copy = apply(target, self, args);
        try {
          if (apply(has, seen, [self as object])) report(copy);
        } catch {
          // The page broke this one; it goes unreported, which keeps the share shown.
        }
        return copy;
      },
    });
  if (typeof cloneStream === 'function')
    streams['clone'] = new ProxyOf(cloneStream as (...args: unknown[]) => unknown, {
      apply: (target, self, args) => {
        const copy = apply(target, self, args);
        const from = listOf(self);
        const to = listOf(copy);
        for (let i = 0; i < from.length && i < to.length; i++) {
          try {
            if (apply(has, seen, [from[i] as object])) report(to[i]);
          } catch {
            // The page broke this one; it goes unreported, which keeps the share shown.
          }
        }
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

/** Chord's own world's window, for the events. */
interface WatchWindow {
  addEventListener(type: string, listener: (event: { track?: unknown }) => void, capture: boolean): void;
  Event: new (type: string) => unknown;
}

/**
 * In the preload's world: hears the hook's reports and answers main. `count`: how many of the page's shared tracks
 * still capture, or -1 before the hook has reported one. `stop`: ends each that does, as the OS would (its "ended"
 * event), and says how many; -1 before the hook has reported one (Chord can't reach that share).
 */
export function watchShares(win: WatchWindow, type: string): { count(): number; stop(): number } {
  const tracks = new Set<Track>();
  let heard = false;
  // Capture, on the window, registered before any of the page's scripts run: the first to hear it.
  win.addEventListener(
    type,
    (event) => {
      const track = event.track as Track | undefined;
      if (!track || typeof track.readyState !== 'string') return;
      tracks.add(track);
      heard = true;
    },
    true,
  );
  const live = () => [...tracks].filter((t) => t.readyState === 'live');
  return {
    count: () => {
      if (!heard) return -1;
      for (const t of tracks) if (t.readyState !== 'live') tracks.delete(t);
      return tracks.size;
    },
    stop: () => {
      if (!heard) return -1;
      let stopped = 0;
      for (const t of live()) {
        t.stop();
        // stop() doesn't fire "ended"; pages listen for it to say sharing stopped, as when the OS ends it.
        t.dispatchEvent(new win.Event('ended'));
        stopped++;
      }
      return stopped;
    },
  };
}
