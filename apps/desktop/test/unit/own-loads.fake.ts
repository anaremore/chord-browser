/** A page with Chromium's rules, as far as own-loads.ts needs them: which loads start and when, what they name, which one ends another, and how the list of pages changes. */
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';

export const MAX = 50;
const FRAME = {};
type Load = { url: string; by: 'chord' | 'extension' | 'page'; index: number | null };

export function fakePage({ ms = () => 20, asks = () => false, blankAnyway = () => false, paused }: { ms?: () => number; asks?: () => boolean; blankAnyway?: () => boolean; paused?: (url: string) => boolean } = {}) {
  let entries: string[] = [];
  let index = -1;
  let under: { load: Load; timer: ReturnType<typeof setTimeout> } | null = null;
  let toStart: { timer: ReturnType<typeof setTimeout>; asks: boolean } | null = null;
  const log = { sent: [] as string[], came: [] as string[], asked: [] as string[] };
  const emitter = new EventEmitter();
  const url = () => entries[index] ?? '';
  /** The list, as the page that came has it. */
  const put = (load: Load) => {
    if (load.index !== null && entries[load.index] === load.url) index = load.index;
    else if (load.url !== url()) {
      entries = [...entries.slice(0, index + 1), load.url].slice(-MAX);
      index = entries.length - 1;
    }
  };
  const come = (load: Load) => {
    under = null;
    put(load);
    log.came.push(`${load.by} ${load.url}`);
    emitter.emit('did-navigate', {}, load.url);
  };
  const end = () => {
    if (under && !(under.load.url.startsWith('about:') && blankAnyway())) clearTimeout(under.timer);
    under = null;
  };
  const start = (load: Load) => {
    if (toStart?.asks) {
      clearTimeout(toStart.timer);
      toStart = null;
    }
    end();
    const within = load.url !== url() && load.url.split('#')[0] === url().split('#')[0] && load.url.includes('#');
    const initiator = load.by === 'page' ? FRAME : undefined;
    const details = { url: load.url, isMainFrame: true, isSameDocument: within, initiator };
    emitter.emit('did-start-navigation', details);
    // The same document, at another part of it.
    if (within) return put(load);
    const blank = load.url.startsWith('about:');
    if (!blank && load.by !== 'chord' && !(load.by === 'extension' && load.url === url())) {
      let refused = false;
      log.asked.push(load.url);
      emitter.emit('will-frame-navigate', { ...details, preventDefault: () => (refused = true) });
      if (refused) return;
    }
    // The agent's tab's hold: every request is paused, and one that's dropped ends its load.
    if (!blank && paused?.(load.url.split('#')[0]!)) return;
    if (!blank) log.sent.push(`${load.by} ${load.url}`);
    under = { load, timer: setTimeout(() => come(load), blank ? 0 : ms()) };
  };
  /** One whose page is asked first ends the load under way as it's called, and is over if any other starts meanwhile; a move in the history starts all the same. */
  const later = (load: Load, ms: number, asks: boolean) => {
    if (toStart) clearTimeout(toStart.timer);
    if (asks) end();
    toStart = { asks, timer: setTimeout(() => ((toStart = null), start(load)), ms) };
  };
  const go = (load: Load) => (load.by !== 'page' && asks() ? later(load, 15, true) : start(load));
  const move = (to: number) => {
    const target = entries[to];
    if (target !== undefined) later({ url: target, by: 'chord', index: to }, asks() ? 15 : 1, asks());
  };
  const history = {
    getActiveIndex: () => index,
    length: () => entries.length,
    getEntryAtIndex: (at: number) => ({ url: entries[at] ?? '', title: '' }),
    getAllEntries: () => entries.map((e) => ({ url: e, title: '' })),
    // Nothing here can be skipped.
    canGoBack: () => index > 0,
    goBack: () => move(index - 1),
    goForward: () => move(index + 1),
    goToIndex: (to: number) => move(to),
    goToOffset: (by: number) => move(index + by),
    removeEntryAtIndex: (at: number) => {
      if (at === index || entries[at] === undefined) return false;
      entries.splice(at, 1);
      if (at < index) index--;
      return true;
    },
  };
  const contents = Object.assign(emitter, {
    gone: false,
    session: { isPersistent: () => true, protocol: { isProtocolHandled: () => false } },
    isDestroyed: () => contents.gone,
    stop: () => end(),
    getURL: url,
    loadURL: async (to: string) => go({ url: URL.canParse(to) ? new URL(to).href : to, by: 'chord', index: null }),
    reload: () => go({ url: url(), by: 'chord', index }),
    reloadIgnoringCache: () => go({ url: url(), by: 'chord', index }),
    navigationHistory: history,
  });
  return {
    contents: contents as unknown as WebContents & { gone: boolean },
    log,
    url,
    entries: () => [...entries],
    busy: () => under !== null || toStart !== null,
    /** Another extension's calls. */
    extension: { update: (to: string) => go({ url: to, by: 'extension', index: null }), reload: () => go({ url: url(), by: 'extension', index }) },
    /** `push`: pushState, another address for the same page. */
    page: {
      push: (to: string) => {
        emitter.emit('did-start-navigation', { url: to, isMainFrame: true, isSameDocument: true, initiator: FRAME });
        entries = [...entries.slice(0, index + 1), to].slice(-MAX);
        index = entries.length - 1;
      },
      /** A frame in it goes somewhere, by itself or (a worker's `client.navigate()`) with no one named. */
      frame: (to: string, by?: object) => {
        let refused = false;
        const details = { url: to, isMainFrame: false, isSameDocument: false, initiator: by };
        emitter.emit('did-start-navigation', details);
        emitter.emit('will-frame-navigate', { ...details, preventDefault: () => (refused = true) });
        return refused;
      },
      link: (to: string) => start({ url: to, by: 'page', index: null }),
      reload: () => start({ url: url(), by: 'page', index }),
    },
  };
}
