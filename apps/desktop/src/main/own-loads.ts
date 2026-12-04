/**
 * Pages that only Chord, you, the agent and the page itself send anywhere: an agent's tab, and an extension's popup and pop-out window.
 *
 * A load that starts is Chord's (one of its own calls, told by the address), the page's (it names the frame), or neither. One that's
 * neither is refused: nothing is sent, and the page goes on with what it was doing. If a blank page came instead, it's left for the one
 * before it. Whoever has the tab hears of it, never where to.
 */
import type { WebContents } from 'electron';
import { handedOver } from './load-gate';

interface OwnLoadsOptions {
  /** Whether it counts now, asked at each start. */
  on?(): boolean;
  /** Something sent the page elsewhere: it stayed, or a blank page came, and it goes back or has nowhere to. Never where to: an extension chose that. */
  told?(what: 'stayed' | 'back' | 'blank'): void;
}

/** Chord's ways to load, each with the addresses it can go to from `at` (Back and Forward pass entries a page added by itself). */
const CALLS: Record<string, (arg: unknown, urls: string[], at: number) => string[]> = {
  loadURL: (url) => [String(url)],
  reload: (_, urls, at) => urls.slice(at, at + 1),
  reloadIgnoringCache: (_, urls, at) => urls.slice(at, at + 1),
  goBack: (_, urls, at) => urls.slice(0, at),
  goForward: (_, urls, at) => urls.slice(at + 1),
  goToIndex: (index, urls) => urls.slice(Number(index)).slice(0, 1),
  goToOffset: (by, urls, at) => urls.slice(Math.max(at + Number(by), 0)).slice(0, 1),
};

/** Pages with a load under way that nobody asked for: its address, and what to say once it's dropped. */
const unasked = new WeakMap<object, { url: string; dropped(): void }>();

/** Whether the page's load under way is to be refused: what acts on a start leaves it. */
export const unaskedLoad = (contents: object): boolean => unasked.has(contents);

/** Pages that are a blank one nobody asked for, until another comes. */
const blanked = new WeakSet<object>();

/** Whether the page is a blank one nobody asked for: never its tab's address. */
export const blankedOut = (contents: object): boolean => blanked.has(contents);

/** Whether the page's paused request for `url` is such a load's (control/sends.ts drops it). One a load just replaced can be paused yet. */
export function dropsUnasked(contents: object, url: string): boolean {
  const load = unasked.get(contents);
  if (!load || !same(load.url.split('#')[0]!, url)) return false;
  unasked.delete(contents);
  load.dropped();
  return true;
}

const same = (a: string, b: string): boolean => a === b || (URL.canParse(a) && URL.canParse(b) && new URL(a).href === new URL(b).href);
const isBlank = (url: string) => /^about:/i.test(url);

/** Keeps `contents` from being sent anywhere but by Chord, you and itself. Before its first load. */
export function onlyOwnLoads(contents: WebContents, { on = () => true, told }: OwnLoadsOptions = {}): void {
  const history = contents.navigationHistory;
  const urls = () => history.getAllEntries().map((e) => e.url);
  /** Chord's last call, until its load starts: a move in the history, and one whose page is asked first, start later. */
  let waiting: { to: string[]; again: boolean; move: boolean } | null = null;
  /** Whether the last blank page to start was asked for. */
  let blankAsked = true;

  for (const owner of [contents, history] as object[]) {
    for (const [name, goes] of Object.entries(CALLS)) {
      const real = (owner as Record<string, unknown>)[name];
      if (typeof real !== 'function') continue;
      const apply = (method: typeof real, self: unknown, args: unknown[]): unknown => {
        // Never loaded, whoever asks (load-gate.ts): no load is to come of it.
        if (name === 'loadURL' && handedOver(String(args[0]), contents.session)) return Reflect.apply(method, self, args);
        waiting = { to: goes(args[0], urls(), history.getActiveIndex()), again: name !== 'loadURL', move: name.startsWith('go') };
        return Reflect.apply(method, self, args);
      };
      Object.defineProperty(owner, name, { configurable: true, writable: true, value: new Proxy(real, { apply }) });
    }
  }

  const before = () => urls().slice(0, history.getActiveIndex()).findLastIndex((url) => !isBlank(url));
  const leaveBlank = () => {
    if (contents.isDestroyed() || !on() || blankAsked || !isBlank(contents.getURL())) return;
    if (before() >= 0) history.goToIndex(before());
  };
  const forgetBlanks = () => {
    if (contents.isDestroyed() || !on()) return;
    for (let i = history.length() - 1; i >= 0; i--) if (i !== history.getActiveIndex() && isBlank(history.getEntryAtIndex(i).url)) history.removeEntryAtIndex(i);
  };
  const stayed = () => {
    told?.('stayed');
    // It may have ended the way back from a blank page.
    setImmediate(leaveBlank);
  };

  contents.on('did-start-navigation', ({ url, isMainFrame, isSameDocument, initiator }) => {
    if (!isMainFrame) return;
    unasked.delete(contents);
    // Chord's, by its address. One Chromium writes another way than Chord did is only ever loadURL's, and it isn't blank or here.
    const elsewhere = !isBlank(url) && !same(url, contents.getURL());
    const call = !initiator && waiting && (waiting.to.some((t) => same(t, url)) || (elsewhere && !waiting.again)) ? waiting : null;
    // Any start ends a load whose page was asked first. A move in the history can start yet.
    if (call || !waiting?.move) waiting = null;
    const off = !on();
    const asked = Boolean(initiator || call) || off;
    // Yours by now: a blank page in its list is as any other.
    if (off) blankAsked = true;
    // Loading one again, or a move to it, doesn't make it asked for.
    if (isBlank(url) && !call?.again) blankAsked = asked || (blankAsked && isBlank(contents.getURL()));
    if (!asked && !isSameDocument) unasked.set(contents, { url, dropped: stayed });
  });
  contents.on('will-frame-navigate', (details) => {
    if (!details.isMainFrame || details.initiator || !on()) return;
    details.preventDefault();
    unasked.delete(contents);
    stayed();
  });
  contents.on('did-navigate', (_event, url) => {
    const asked = !unasked.delete(contents);
    // A page came, so a move called before it has gone or won't.
    if (!isBlank(url)) waiting = null;
    if (isBlank(url) && !(asked && blankAsked)) {
      blanked.add(contents);
      told?.(!blankAsked && before() >= 0 ? 'back' : 'blank');
    } else blanked.delete(contents);
    if (blankAsked) return;
    // A turn later: Chromium has only just put it there. Past a blank page, it isn't left for Back or Forward to go to.
    setImmediate(isBlank(url) ? leaveBlank : forgetBlanks);
  });
}
