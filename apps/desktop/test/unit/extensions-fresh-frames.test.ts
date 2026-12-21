/** An extension's own document in a frame of its own document starts in a window of its own: held, blank, then on. */
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

const frames = vi.hoisted(() => new Map<string, unknown>());
vi.mock('electron', () => ({ webFrameMain: { fromId: (processId: number, routingId: number) => frames.get(`${processId}:${routingId}`) } }));
const { FRAME_ALLOWED_ASK, FRESH_FRAME, HELD_EVENT, STAYS_EVENT, STOPPED_START, freshExtensionFrames } = await import('../../src/main/extensions/fresh-frames');

const ID = 'a'.repeat(32);
const EXT = `chrome-extension://${ID}`;
const OTHER = `chrome-extension://${'b'.repeat(32)}`;
const SITE = 'https://site.test';

type Origin = string | (() => string);
interface Options {
  origin?: Origin;
  sandboxPages?: string[];
  webAccessible?: unknown[];
  /** The extensions Electron lists (the user's). */
  listed?: string[];
  type?: string;
}

/** A page with one frame (tree node 7, process 1, routing 2) whose own origin is `origin` (as it changes: `frame.at`). */
function page({ origin = EXT, sandboxPages, webAccessible, listed = [ID], type = 'window' }: Options = {}) {
  const contents = Object.assign(new EventEmitter(), {
    getType: () => type,
    isLoading: () => loading,
    session: {
      extensions: {
        getExtension: (id: string) =>
          id === ID
            ? { manifest: { ...(sandboxPages ? { sandbox: { pages: sandboxPages } } : {}), ...(webAccessible ? { web_accessible_resources: webAccessible } : {}) } }
            : null,
        getAllExtensions: () => listed.map((id) => ({ id })),
      },
    },
  });
  const ran: string[] = [];
  let loading = false;
  /** While set, main's scripts haven't run until `release()`. */
  let slow = false;
  const waiting: { done: () => void; fail: () => void }[] = [];
  /** What main ran in its parent (the extension's document, unless `parent.at` says otherwise), with a frame before it. */
  const parentRan: string[] = [];
  /** While set, what main runs in its parent hasn't run until `releaseParent()`. */
  let parentSlow = false;
  const parentWaiting: (() => void)[] = [];
  const parent = {
    at: EXT as string,
    frames: [] as object[],
    executeJavaScript: (code: string) => (parentRan.push(code), parentSlow ? new Promise<void>((done) => parentWaiting.push(done)) : Promise.resolve()),
  };
  Object.defineProperty(parent, 'origin', { get: () => parent.at });
  const frame = {
    at: origin,
    url: '',
    detached: false,
    frameTreeNodeId: 7,
    parent,
    get origin() {
      return typeof frame.at === 'function' ? frame.at() : frame.at;
    },
    executeJavaScript: (code: string) => (ran.push(code), slow ? new Promise<void>((done, fail) => waiting.push({ done, fail: () => fail(new Error('Its document went.')) })) : Promise.resolve()),
  };
  parent.frames.push({ frameTreeNodeId: 6 }, frame);
  frames.clear();
  frames.set('1:2', frame);
  freshExtensionFrames(contents as never);
  /** Who asked for it: its extension's document (its parent) unless said. */
  const byItsExtension = { origin: EXT };
  const go = (
    event: 'will-frame-navigate' | 'will-redirect' | 'did-start-navigation',
    url: string,
    more: { isMainFrame?: boolean; isSameDocument?: boolean; frame?: object | null; initiator?: object | null } = {},
  ) => {
    const details = { url, isMainFrame: false, isSameDocument: false, frame, initiator: byItsExtension, prevented: false, preventDefault: () => void (details.prevented = true), ...more };
    contents.emit(event, details);
    return event === 'did-start-navigation' ? (details as Record<symbol, unknown>)[STOPPED_START] === true : details.prevented;
  };
  const committed = (url: string) => ((frame.url = url), contents.emit('did-frame-navigate', {}, url, 200, 'OK', false, 1, 2));
  /** A load that fails (Electron reports none of one that's stopped, replaced by another, a download or a 204). */
  const failed = (url = '', provisional = false) => contents.emit(provisional ? 'did-fail-provisional-load' : 'did-fail-load', {}, -105, 'NAME_NOT_RESOLVED', url, false, 1, 2);
  const loaded = () => contents.emit('did-frame-finish-load', {}, false, 1, 2);
  /** Its blank page's own address (main's, with a fragment of its own). */
  const blank = () => /"(about:blank\?chord-fresh-frame#[^"]+)"/.exec(ran.find(isHold) ?? '')?.[1] ?? 'none';
  /** The page stops loading; `meanwhile` happens before main has seen it stay stopped (and it may start loading again). */
  const stopped = (meanwhile?: () => void, loadingAgain = false) => {
    vi.useFakeTimers();
    try {
      contents.emit('did-stop-loading');
      meanwhile?.();
      loading = loadingAgain;
      vi.advanceTimersByTime(1_000);
    } finally {
      loading = false;
      vi.useRealTimers();
    }
  };
  const holds = () => (globalThis as Record<symbol, WeakMap<object, (id: number) => boolean>>)[Symbol.for('chord.freshFrameHolds')]!.get(contents)!(7);
  const allowedSync = (senderFrame: object | null = frame) => {
    const event: { senderFrame: object | null; returnValue: unknown } = { senderFrame, returnValue: undefined };
    contents.emit('ipc-message-sync', event, FRAME_ALLOWED_ASK);
    return event.returnValue;
  };
  const setSlow = (on: boolean) => void (slow = on);
  const release = () => waiting.splice(0).forEach(({ done }) => done());
  /** Main's scripts waiting fail (their document went). */
  const reject = (first = waiting.length) => waiting.splice(0, first).forEach(({ fail }) => fail());
  /** The page stops loading, and nothing else: its wait runs on fake timers, which the test moves on. */
  const stop = () => contents.emit('did-stop-loading');
  const setLoading = (on: boolean) => void (loading = on);
  const setParentSlow = (on: boolean) => void (parentSlow = on);
  const releaseParent = () => parentWaiting.splice(0).forEach((done) => done());
  return { go, committed, failed, loaded, stopped, stop, holds, allowedSync, blank, ran, frame, parent, parentRan, setSlow, release, reject, setLoading, setParentSlow, releaseParent };
}

const tick = () => new Promise((done) => setTimeout(done, 0));
const isHold = (code: string) => code.includes(HELD_EVENT) && /location\.replace\("about:blank\?chord-fresh-frame#[0-9a-f-]{36}"\)/.test(code);
const isStays = (code: string) => code.includes(STAYS_EVENT) && !code.includes('location');
/** Its parent told it's held again (a hold given up, held again). */
const isHeld = (code: string) => code.includes(HELD_EVENT) && !code.includes('location');
/** What main ran in the frame: held (its blank page), told it stays, told it's held again, or something else. */
const kinds = (ran: string[]) => ran.map((code) => (isHold(code) ? 'hold' : isStays(code) ? 'stays' : isHeld(code) ? 'held' : 'other'));

/** The onward script, run as the blank page would: what it navigated to, if anything, and whether it said it stays. */
function runOnward(code: string, href: string): { to: string | null; stays: boolean } {
  let to: string | null = null;
  let stays = false;
  const frameElement = { dispatchEvent: (e: { type: string }) => void (stays ||= e.type === STAYS_EVENT) };
  globalThis.Event ??= class {
    constructor(readonly type: string) {}
  } as never;
  new Function('location', 'navigation', 'frameElement', code)({ href, replace: (u: string) => void (to = u) }, undefined, frameElement);
  return { to, stays };
}

/** What main runs in its parent to send it again: frame `at` of `count`, to `to`. */
const sentAgain = (at: number, count: number, to: string) =>
  `(() => { if (frames.length !== ${count}) return; const w = frames[${at}]; try { void w.location.href; return; } catch {} w.location.replace(${JSON.stringify(to)}); })()`;

/** That script, run in a parent whose frames are `frames` (each readable from there, or not): where each was sent. */
function runSentAgain(code: string, frames: { readable: boolean }[]): (string | null)[] {
  const to: (string | null)[] = frames.map(() => null);
  const windows = frames.map((f, i) => ({
    location: {
      get href() {
        if (!f.readable) throw new Error('SecurityError');
        return 'x';
      },
      replace: (u: string) => void (to[i] = u),
    },
  }));
  new Function('frames', code)(Object.assign(windows, { length: windows.length }));
  return to;
}

describe('a frame sent to an extension’s own document', () => {
  it.each<[string, Options, string, Record<string, unknown>, 'held' | 'refused' | 'on']>([
    ['its page, from a blank frame of the same extension', {}, `${EXT}/frame.html`, {}, 'held'],
    ['with a query and a fragment', {}, `${EXT}/frame.html?x#y`, {}, 'held'],
    ['a blob: document of it', {}, `blob:${EXT}/0f8c`, {}, 'held'],
    ['its origin in capitals', { origin: EXT.toUpperCase() }, `${EXT}/frame.html`, { initiator: { origin: EXT.toUpperCase() } }, 'held'],
    ['a frame whose origin can’t be read (refused)', { origin: () => { throw new Error('gone'); } }, `${EXT}/frame.html`, {}, 'refused'],
    ['asked for by a site (the frame’s ancestor, say)', {}, `${EXT}/frame.html`, { initiator: { origin: SITE } }, 'refused'],
    ['asked for by another extension', {}, `${EXT}/frame.html`, { initiator: { origin: OTHER } }, 'refused'],
    ['asked for by no frame (or one gone)', {}, `${EXT}/frame.html`, { initiator: null }, 'refused'],
    ['in a background page (none shows there)', { type: 'backgroundPage' }, `${EXT}/frame.html`, {}, 'refused'],
    ['a frame of a web page (another origin: no window kept)', { origin: SITE }, `${EXT}/frame.html`, {}, 'on'],
    ['a sandboxed frame (an opaque origin)', { origin: 'null' }, `${EXT}/frame.html`, {}, 'on'],
    ['another extension’s', { origin: OTHER }, `${EXT}/frame.html`, {}, 'on'],
    ['its sandbox page (an origin of its own)', { sandboxPages: ['sandboxed.html'] }, `${EXT}/sandboxed.html`, {}, 'on'],
    ['an extension Electron doesn’t list (Chromium’s PDF viewer)', { listed: [] }, `${EXT}/frame.html`, {}, 'on'],
    ['a site', {}, `${SITE}/`, {}, 'on'],
    ['the top frame', {}, `${EXT}/frame.html`, { isMainFrame: true }, 'on'],
    ['within its document', {}, `${EXT}/frame.html#y`, { isSameDocument: true }, 'on'],
  ])('%s: %s', (_name, options, url, more, outcome) => {
    const p = page(options);
    expect([p.go('will-frame-navigate', url, more), kinds(p.ran)]).toEqual(outcome === 'held' ? [true, ['hold']] : outcome === 'refused' ? [true, ['stays']] : [false, []]);
  });

  it('a frame that can’t be told: refused', () => {
    const p = page();
    expect(p.go('will-frame-navigate', `${EXT}/frame.html`, { frame: null })).toBe(true);
    expect(p.go('will-frame-navigate', `${SITE}/`, { frame: null })).toBe(false);
    expect(p.ran).toEqual([]);
  });

  it('held: blank first, then on to it once the blank page has loaded; the frame isn’t held again', () => {
    const p = page();
    const to = `${EXT}/frame.html?x`;
    p.go('will-frame-navigate', to);
    p.go('did-start-navigation', FRESH_FRAME);
    // A load of the frame's from before (its first blank document's, finishing late): it's still on its way.
    p.loaded();
    expect(p.ran).toHaveLength(1);
    p.committed(p.blank());
    p.loaded();
    expect(p.ran).toHaveLength(2);
    expect(runOnward(p.ran[1]!, p.blank())).toEqual({ to, stays: false });
    // Somewhere else by then: it stays there.
    expect(runOnward(p.ran[1]!, `${EXT}/other.html`).to).toBeNull();
    p.go('did-start-navigation', to);
    p.committed(to);
    // Its own next document, and any after: a window of its own already.
    expect(p.go('will-frame-navigate', `${EXT}/next.html`)).toBe(false);
    p.loaded();
    expect(p.ran).toHaveLength(2);
  });

  it('sent elsewhere by its extension as it’s held: the latest address is where it goes on to; by anything else, not', () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.go('did-start-navigation', `${EXT}/b.html`);
    p.go('did-start-navigation', `${SITE}/c`);
    p.go('did-start-navigation', `${EXT}/d.html#x`, { isSameDocument: true });
    // A site, or another extension, sending it somewhere: refused (below), and not where it goes on to.
    p.go('did-start-navigation', `${EXT}/not-for-sites.html`, { initiator: { origin: SITE } });
    expect(p.go('will-frame-navigate', `${EXT}/not-for-sites.html`, { initiator: { origin: SITE } })).toBe(true);
    p.go('did-start-navigation', `${EXT}/e.html`, { initiator: { origin: OTHER } });
    p.committed(p.blank());
    p.loaded();
    // On its way: not told it stays.
    expect(kinds(p.ran)).toEqual(['hold', 'other']);
    expect(runOnward(p.ran[1]!, p.blank())).toEqual({ to: `${SITE}/c`, stays: true });
  });

  it('sent on somewhere its parent’s load doesn’t wait for: told so', () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.go('did-start-navigation', 'about:blank');
    p.committed(p.blank());
    p.loaded();
    expect(runOnward(p.ran[1]!, p.blank())).toEqual({ to: 'about:blank', stays: true });
  });

  it('a redirect there: held, and sent again to where its extension first sent it', () => {
    const p = page();
    p.go('did-start-navigation', `${SITE}/to-the-extension`);
    expect(p.go('will-frame-navigate', `${SITE}/to-the-extension`)).toBe(false);
    expect(p.go('will-redirect', `${EXT}/frame.html`)).toBe(true);
    expect(kinds(p.ran)).toEqual(['hold']);
    p.committed(p.blank());
    p.loaded();
    expect(runOnward(p.ran[1]!, p.blank()).to).toBe(`${SITE}/to-the-extension`);
  });

  it.each<[string, Options, Record<string, unknown> | null]>([
    ['from where it isn’t known it began', {}, null],
    ['from where a site sent it', {}, { initiator: { origin: SITE } }],
    ['in a background page, where its extension sent it', { type: 'backgroundPage' }, {}],
  ])('a redirect there %s: refused, left blank (told so)', (_name, options, start) => {
    const p = page(options);
    if (start) p.go('did-start-navigation', `${SITE}/to-the-extension`, start);
    expect(p.go('will-redirect', `${EXT}/frame.html`)).toBe(true);
    expect(kinds(p.ran)).toEqual(['stays']);
  });

  it('where it began is forgotten once that commits or fails', () => {
    const p = page();
    p.go('did-start-navigation', `${SITE}/a`);
    p.failed(`${SITE}/a`);
    expect(p.go('will-redirect', `${EXT}/frame.html`)).toBe(true);
    p.go('did-start-navigation', `${SITE}/b`);
    // Committed as a document of no extension (an opaque one), then of the extension's again: where it began is gone.
    p.frame.at = 'null';
    p.committed(`${SITE}/b`);
    p.frame.at = EXT;
    expect(p.go('will-redirect', `${EXT}/frame.html`)).toBe(true);
    expect(kinds(p.ran)).not.toContain('hold');
  });

  it('where it began is forgotten once that fails before it commits', () => {
    const p = page();
    p.go('did-start-navigation', `${SITE}/a`);
    p.failed(`${SITE}/a`, true);
    expect(p.go('will-redirect', `${EXT}/frame.html`)).toBe(true);
    expect(kinds(p.ran)).not.toContain('hold');
  });

  it('a frame of another origin isn’t followed', () => {
    const p = page({ origin: SITE });
    p.go('did-start-navigation', `${SITE}/a`);
    p.frame.at = EXT;
    // Its origin is the extension’s now, but where it began wasn’t kept: refused.
    expect(p.go('will-redirect', `${EXT}/frame.html`)).toBe(true);
    expect(kinds(p.ran)).not.toContain('hold');
  });

  it('its blank page couldn’t be shown: nothing is owed, and it stays', async () => {
    const p = page();
    p.frame.executeJavaScript = (code: string) => (p.ran.push(code), Promise.reject(new Error('gone')));
    p.go('will-frame-navigate', `${EXT}/a.html`);
    await Promise.resolve();
    await Promise.resolve();
    p.frame.url = p.blank();
    p.loaded();
    expect([kinds(p.ran), p.holds()]).toEqual([['hold', 'stays'], false]);
  });

  it.each<[string, (p: ReturnType<typeof page>) => void, boolean]>([
    ['its blank page doesn’t come (stopped as it starts)', (p) => (p.go('did-start-navigation', p.blank()), p.stopped()), true],
    ['where it was sent on from there fails', (p) => (p.committed(p.blank()), p.loaded(), p.failed(`${EXT}/a.html`, true)), true],
    ['the page stops loading before its blank page starts (its step on its way)', (p) => p.stopped(), false],
  ])('%s: told it stays: %s', async (_name, then, told) => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    then(p);
    await tick();
    expect(kinds(p.ran).includes('stays')).toBe(told);
  });

  it('once where it was sent on from its blank page has come, a failure after isn’t one of it', () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.committed(p.blank());
    p.loaded();
    p.committed(`${EXT}/a.html`);
    p.failed(`${EXT}/a.html`);
    expect(kinds(p.ran)).toEqual(['hold', 'other']);
  });

  it('each frame held gets a blank page of its own address; the onward step runs only there', () => {
    // Another frame held before (each page() is a frame of its own; the last one made is the one Chromium knows).
    const q = page();
    q.go('will-frame-navigate', `${EXT}/a.html`);
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    expect(p.blank()).not.toBe(q.blank());
    p.committed(p.blank());
    p.loaded();
    // The same address with no fragment, or another's: a page another origin made there. It goes nowhere.
    expect([runOnward(p.ran[1]!, FRESH_FRAME).to, runOnward(p.ran[1]!, q.blank()).to, runOnward(p.ran[1]!, p.blank()).to]).toEqual([null, null, `${EXT}/a.html`]);
  });

  it('a blank page another origin put in it (a site sent it there): not sent on from, it isn’t held any more, and it stays', () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.frame.at = SITE;
    p.committed(FRESH_FRAME);
    p.loaded();
    expect([kinds(p.ran), p.holds()]).toEqual([['hold', 'stays'], false]);
  });

  it('its blank page, come after another document (its hold over): nothing sends it on, so it stays', () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    const blank = p.blank();
    p.frame.at = SITE;
    p.committed(`${SITE}/x`);
    p.committed(blank);
    p.loaded();
    expect([kinds(p.ran), p.holds()]).toEqual([['hold', 'stays'], false]);
  });

  it('sent on from its blank page while a site’s navigation in it is still on its way, which then fails: sent on once more if its step ran and never started (#974)', async () => {
    // As measured on macOS CI: the site's navigation starts after the blank page has, the blank page comes anyway, and the step
    // on from it, run while the site's is still on its way, never starts.
    const run = async (between?: (p: ReturnType<typeof page>) => void) => {
      const p = page();
      p.go('will-frame-navigate', `${EXT}/plain.html`);
      const blank = p.blank();
      p.go('did-start-navigation', blank, { initiator: p.frame });
      const site = { initiator: { origin: SITE } };
      p.go('did-start-navigation', `${EXT}/echo.html?b1`, site);
      expect(p.go('will-frame-navigate', `${EXT}/echo.html?b1`, site)).toBe(false);
      p.committed(blank);
      p.loaded();
      await tick();
      between?.(p);
      p.failed(`${EXT}/echo.html?b1`, true);
      p.failed(`${EXT}/echo.html?b1`);
      return { p, blank };
    };
    const { p, blank } = await run();
    expect(kinds(p.ran)).toEqual(['hold', 'other', 'other']);
    expect(runOnward(p.ran[2]!, blank)).toEqual({ to: `${EXT}/plain.html`, stays: false });
    // Its step on started meanwhile: not again.
    expect(kinds((await run((q) => void q.go('did-start-navigation', `${EXT}/plain.html`, { initiator: q.frame }))).p.ran)).toEqual(['hold', 'other']);
    // Not on its blank page any more: not again.
    expect(kinds((await run((q) => void (q.frame.url = `${EXT}/plain.html`))).p.ran)).toEqual(['hold', 'other']);
    // The site's navigation, refused, left its error page in the blank page's place (measured on macOS CI: the frame is at
    // that address, of no origin, as it fails): sent on from its parent, once.
    const errorPage = await run((q) => void ((q.frame.url = `${EXT}/echo.html?b1`), (q.frame.at = 'null')));
    expect([kinds(errorPage.p.ran), errorPage.p.parentRan]).toEqual([['hold', 'other'], [sentAgain(1, 2, `${EXT}/plain.html`)]]);
    // Another document of no origin at another address (a sandboxed page, say): not from its parent.
    expect((await run((q) => void ((q.frame.url = `${SITE}/sandboxed`), (q.frame.at = 'null')))).p.parentRan).toEqual([]);
    // Its extension sent it elsewhere since: that's on its way, not again.
    expect(kinds((await run((q) => void q.go('did-start-navigation', `${EXT}/b.html`))).p.ran)).toEqual(['hold', 'other']);
  });

  /** Held, its blank page started, a site's navigation in it started after (`to`), and its blank page come: loaded, its step on not run yet. */
  const raced = (to = `${EXT}/echo.html?b1`, options: Options = {}) => {
    const p = page(options);
    p.go('will-frame-navigate', `${EXT}/plain.html`);
    const blank = p.blank();
    p.go('did-start-navigation', blank, { initiator: p.frame });
    p.go('did-start-navigation', to, { initiator: { origin: SITE } });
    p.committed(blank);
    p.setSlow(true);
    p.loaded();
    return { p, blank, onward: () => kinds(p.ran).filter((k) => k === 'other').length };
  };

  it('its step on from its blank page not run yet as the other navigation fails: once it has run, and never started, sent on once more (#974 r2)', async () => {
    const { p, blank, onward } = raced();
    p.failed(`${EXT}/echo.html?b1`, true);
    p.failed(`${EXT}/echo.html?b1`);
    // Not before it has run: one slow to run isn't sent twice.
    expect(onward()).toBe(1);
    p.setSlow(false);
    p.release();
    await tick();
    expect(onward()).toBe(2);
    expect(runOnward(p.ran.at(-1)!, blank).to).toBe(`${EXT}/plain.html`);
    // Once only.
    p.failed(`${EXT}/echo.html?b1`);
    p.stopped();
    expect(onward()).toBe(2);
    // Its blank page reloaded, and the same again: as the first time, once it has run.
    p.go('did-start-navigation', `${EXT}/echo.html?b1`, { initiator: { origin: SITE } });
    p.committed(blank);
    p.setSlow(true);
    p.loaded();
    p.failed(`${EXT}/echo.html?b1`);
    expect(onward()).toBe(3);
    p.setSlow(false);
    p.release();
    await tick();
    expect(onward()).toBe(4);
    // It started as it ran: not again.
    const q = raced();
    q.p.failed(`${EXT}/echo.html?b1`);
    q.p.go('did-start-navigation', `${EXT}/plain.html`, { initiator: q.p.frame });
    q.p.release();
    await tick();
    expect(q.onward()).toBe(1);
  });

  it('the other navigation’s error page took its blank page’s place before its step on had run, or before it had loaded: sent on from its parent, once (#974 r2)', () => {
    const at = (p: ReturnType<typeof page>) => void ((p.frame.url = `${EXT}/echo.html?b1`), (p.frame.at = 'null'));
    const { p, onward } = raced();
    at(p);
    p.failed(`${EXT}/echo.html?b1`, true);
    p.failed(`${EXT}/echo.html?b1`);
    expect([onward(), p.parentRan, p.holds()]).toEqual([1, [sentAgain(1, 2, `${EXT}/plain.html`)], false]);
    // Its extension sent it elsewhere since: let go of, and not sent.
    const since = raced();
    since.p.go('did-start-navigation', `${EXT}/b.html`);
    at(since.p);
    since.p.failed(`${EXT}/echo.html?b1`);
    expect([since.p.parentRan, since.p.holds()]).toEqual([[], false]);
    // Still held, its blank page come but not loaded.
    const held = page();
    held.go('will-frame-navigate', `${EXT}/plain.html`);
    const blank = held.blank();
    held.go('did-start-navigation', blank, { initiator: held.frame });
    held.go('did-start-navigation', `${EXT}/echo.html?b1`, { initiator: { origin: SITE } });
    held.committed(blank);
    at(held);
    held.failed(`${EXT}/echo.html?b1`, true);
    held.failed(`${EXT}/echo.html?b1`);
    expect([held.parentRan, held.holds()]).toEqual([[sentAgain(1, 2, `${EXT}/plain.html`)], false]);
  });

  it('its step on never started, and the other navigation went with no event: sent on once more as the page has stopped loading; with no other one, a stop is kept (#974 r2)', async () => {
    const { p, blank, onward } = raced();
    p.setSlow(false);
    p.release();
    await tick();
    p.stopped();
    expect(onward()).toBe(2);
    expect(runOnward(p.ran.filter((c) => kinds([c])[0] === 'other').at(-1)!, blank).to).toBe(`${EXT}/plain.html`);
    p.stopped();
    expect(onward()).toBe(2);
    // Its step hadn't run as the page stopped loading: once it has.
    const late = raced();
    late.p.stopped();
    expect(late.onward()).toBe(1);
    late.p.setSlow(false);
    late.p.release();
    await new Promise((done) => setTimeout(done, 150));
    expect(late.onward()).toBe(2);
    // Another navigation started in it as the page stopped loading: that one says.
    const more = raced();
    more.p.setSlow(false);
    more.p.release();
    await tick();
    more.p.stopped(() => void more.p.go('did-start-navigation', `${SITE}/more`, { initiator: { origin: SITE } }));
    expect(more.onward()).toBe(1);
    // One its extension started before its blank page did (that's where it goes on to): the same.
    const own = page();
    own.go('will-frame-navigate', `${EXT}/plain.html`);
    own.go('did-start-navigation', `${SITE}/notes`);
    own.go('did-start-navigation', own.blank(), { initiator: own.frame });
    own.committed(own.blank());
    own.loaded();
    await tick();
    own.stopped();
    expect(own.ran.filter((c) => c.includes(`location.replace("${SITE}/notes")`))).toHaveLength(2);
    // Nothing else started in it: a stop came, and it's kept.
    const alone = page();
    alone.go('will-frame-navigate', `${EXT}/plain.html`);
    alone.go('did-start-navigation', alone.blank(), { initiator: alone.frame });
    alone.committed(alone.blank());
    alone.loaded();
    await tick();
    alone.stopped();
    expect(kinds(alone.ran)).toEqual(['hold', 'other']);
  });

  it('a site’s navigation on its way as its blank page loads: that’s where it goes; if it goes with no event, or fails, on to its extension’s (#974 r2)', async () => {
    const { p, blank, onward } = raced(`${SITE}/302`);
    expect(onward()).toBe(0);
    p.setSlow(false);
    p.stopped();
    expect(onward()).toBe(1);
    expect(runOnward(p.ran.at(-1)!, blank).to).toBe(`${EXT}/plain.html`);
    const fails = raced(`${SITE}/302`);
    fails.p.failed(`${SITE}/302`, true);
    expect(fails.onward()).toBe(1);
    // It came: it stays there.
    const comes = raced(`${SITE}/302`);
    comes.p.frame.at = SITE;
    comes.p.committed(`${SITE}/302`);
    comes.p.stopped();
    expect([comes.onward(), comes.p.parentRan]).toEqual([0, []]);
  });

  it('a site’s navigation started since it was held, then its first blank document reported: the site’s comes, and it isn’t sent again (#974 r2)', () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.go('did-start-navigation', `${SITE}/own`, { initiator: { origin: SITE } });
    p.go('did-start-navigation', 'about:blank', { initiator: null });
    p.committed('about:blank');
    expect(p.holds()).toBe(true);
    p.frame.at = SITE;
    p.committed(`${SITE}/own`);
    expect([p.holds(), p.parentRan]).toEqual([false, []]);
    // With no other one since, the first blank document's own start is no one's: a site's page that began before is sent on from.
    const q = page();
    q.go('will-frame-navigate', `${EXT}/a.html`);
    q.go('did-start-navigation', 'about:blank', { initiator: null });
    q.committed('about:blank');
    q.frame.at = SITE;
    q.committed(`${SITE}/before`);
    expect(q.parentRan).toEqual([sentAgain(1, 2, `${EXT}/a.html`)]);
  });

  it('a new frame’s first blank document, reported only once it’s held: the hold goes on, and it’s sent on from its blank page (#974)', async () => {
    // As measured on macOS CI: a site's redirect to a web-accessible page is held, then the frame's first document is reported.
    const p = page({ webAccessible: [{ resources: ['war.html'], matches: [`${SITE}/*`] }] });
    const to = `${EXT}/war.html?t=new`;
    p.go('did-start-navigation', to, { initiator: { origin: SITE } });
    p.go('will-frame-navigate', to, { initiator: { origin: SITE } });
    const blank = p.blank();
    p.go('did-start-navigation', 'about:blank', { initiator: null });
    p.committed('about:blank');
    expect(p.holds()).toBe(true);
    // Its hold's step runs there: its blank page, then on.
    p.go('did-start-navigation', blank, { initiator: p.frame });
    p.committed(blank);
    p.loaded();
    expect(kinds(p.ran)).toEqual(['hold', 'other']);
    expect(runOnward(p.ran[1]!, blank).to).toBe(to);
    // Its first blank document's commit started before the hold's navigation (that one, held, doesn't abort it): the same.
    const before = page();
    before.go('did-start-navigation', 'about:blank', { initiator: null });
    before.go('did-start-navigation', `${EXT}/a.html`);
    before.go('will-frame-navigate', `${EXT}/a.html`);
    before.committed('about:blank');
    expect(before.holds()).toBe(true);
    // …or before a site's navigation that's refused (that doesn't abort it either).
    const refused = page();
    refused.go('did-start-navigation', 'about:blank', { initiator: null });
    refused.go('did-start-navigation', `${EXT}/a.html`, { initiator: { origin: SITE } });
    expect(refused.go('will-frame-navigate', `${EXT}/a.html`, { initiator: { origin: SITE } })).toBe(true);
    refused.go('did-start-navigation', `${EXT}/a.html`);
    refused.go('will-frame-navigate', `${EXT}/a.html`);
    refused.committed('about:blank');
    expect(refused.holds()).toBe(true);
    // Someone's own about:blank (its extension's, say) still ends the hold, as before.
    const q = page();
    q.go('will-frame-navigate', `${EXT}/a.html`);
    q.go('did-start-navigation', 'about:blank');
    q.committed('about:blank');
    expect(q.holds()).toBe(false);
    // The hold's step has run already (its blank page didn't start): the hold ends there, and it's sent on from that document.
    const ran = page();
    ran.go('will-frame-navigate', `${EXT}/a.html`);
    ran.go('did-start-navigation', 'about:blank', { initiator: null });
    await tick();
    ran.committed('about:blank');
    expect([ran.holds(), kinds(ran.ran)]).toEqual([false, ['hold', 'other']]);
    // Its first blank document's commit, aborted by a site's navigation that went on, or failed: what commits later isn't it.
    const aborted = page();
    aborted.go('did-start-navigation', 'about:blank', { initiator: null });
    aborted.go('did-start-navigation', `${SITE}/own`, { initiator: { origin: SITE } });
    aborted.go('did-start-navigation', `${EXT}/a.html`);
    aborted.go('will-frame-navigate', `${EXT}/a.html`);
    aborted.committed('about:blank');
    expect(aborted.holds()).toBe(false);
    const failedFirst = page();
    failedFirst.go('did-start-navigation', 'about:blank', { initiator: null });
    failedFirst.failed('about:blank', true);
    failedFirst.go('did-start-navigation', `${EXT}/a.html`);
    failedFirst.go('will-frame-navigate', `${EXT}/a.html`);
    failedFirst.committed('about:blank');
    expect(failedFirst.holds()).toBe(false);
  });

  it('sent again by its extension before its blank page has started: stopped, the same blank page, on to the latest', () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    const blank = p.blank();
    expect(p.go('did-start-navigation', `${EXT}/b.html`)).toBe(true);
    expect(p.go('will-frame-navigate', `${EXT}/b.html`)).toBe(true);
    expect(kinds(p.ran)).toEqual(['hold']);
    p.go('did-start-navigation', blank);
    p.committed(blank);
    p.loaded();
    expect(runOnward(p.ran[1]!, blank).to).toBe(`${EXT}/b.html`);
  });

  it('once its blank page has started, nothing after is stopped, its extension’s or a site’s, nor its start marked', () => {
    for (const initiator of [{ origin: EXT }, { origin: SITE }]) {
      const p = page();
      p.go('will-frame-navigate', `${EXT}/a.html`);
      p.go('did-start-navigation', p.blank());
      expect(p.go('did-start-navigation', `${EXT}/b.html`, { initiator })).toBe(false);
      expect(p.go('will-frame-navigate', `${EXT}/b.html`, { initiator })).toBe(false);
      expect(p.go('will-redirect', `${EXT}/c.html`, { initiator })).toBe(false);
      expect(kinds(p.ran)).toEqual(['hold']);
    }
  });

  it('what took its started blank page’s place: its failure says it stays; its commit ends the hold', () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.go('did-start-navigation', p.blank());
    expect(p.go('did-start-navigation', `${EXT}/b.html`)).toBe(false);
    expect(p.go('will-frame-navigate', `${EXT}/b.html`)).toBe(false);
    p.failed(`${EXT}/b.html`, true);
    expect([kinds(p.ran), p.holds()]).toEqual([['hold', 'stays'], false]);
    const q = page();
    q.go('will-frame-navigate', `${EXT}/a.html`);
    q.go('did-start-navigation', q.blank());
    q.go('did-start-navigation', `${EXT}/b.html`);
    q.committed(`${EXT}/b.html`);
    expect([kinds(q.ran), q.holds()]).toEqual([['hold'], false]);
  });

  it('its started blank page stopped, or a download in its place: once the page stops loading it stays, and isn’t held; something come meanwhile: told so too, and not held', () => {
    for (const instead of [undefined, `${EXT}/file.zip`]) {
      const p = page();
      p.go('will-frame-navigate', `${EXT}/a.html`);
      p.go('did-start-navigation', p.blank());
      if (instead) p.go('did-start-navigation', instead);
      p.stopped();
      expect([kinds(p.ran), p.holds()]).toEqual([['hold', 'stays'], false]);
      // Still nothing shown: sent again, it's held again.
      expect(p.go('will-frame-navigate', `${EXT}/b.html`)).toBe(true);
      expect(kinds(p.ran)).toEqual(['hold', 'stays', 'hold']);
    }
    const q = page();
    q.go('will-frame-navigate', `${EXT}/a.html`);
    q.go('did-start-navigation', q.blank());
    q.go('did-start-navigation', `${EXT}/b.html`);
    q.committed(`${EXT}/b.html`);
    expect(kinds(q.ran)).toEqual(['hold']);
    // Its element may hear no load of what came (stopped before it loaded): once the page stops loading, told it stays.
    q.stopped();
    expect([kinds(q.ran), q.holds()]).toEqual([['hold', 'stays'], false]);
    // Where it was sent on from its blank page came, the same.
    const r = page();
    r.go('will-frame-navigate', `${EXT}/a.html`);
    r.go('did-start-navigation', r.blank());
    r.committed(r.blank());
    r.loaded();
    r.go('did-start-navigation', `${EXT}/a.html`, { initiator: r.frame });
    r.committed(`${EXT}/a.html`);
    expect(kinds(r.ran)).toEqual(['hold', 'other']);
    r.stopped();
    r.stopped();
    expect(kinds(r.ran)).toEqual(['hold', 'other', 'stays']);
  });

  it('told it stays once the page stops loading only once main’s step on from what came has run, and nothing has started since', async () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.go('did-start-navigation', p.blank());
    p.committed(p.blank());
    p.loaded();
    p.go('did-start-navigation', `${EXT}/a.html`, { initiator: p.frame });
    // Sent elsewhere by its extension since: on there from what came, by a step not run yet.
    p.go('did-start-navigation', `${EXT}/b.html`);
    p.setSlow(true);
    p.committed(`${EXT}/a.html`);
    expect(kinds(p.ran)).toEqual(['hold', 'other', 'other']);
    p.stopped();
    expect(kinds(p.ran)).toEqual(['hold', 'other', 'other']);
    // It runs, and goes nowhere (the page loads nothing more): told then.
    vi.useFakeTimers();
    try {
      p.release();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      vi.advanceTimersByTime(1_000);
    } finally {
      vi.useRealTimers();
    }
    expect(kinds(p.ran)).toEqual(['hold', 'other', 'other', 'stays']);
    // It runs and goes on: told once what comes there has, and the page stops loading.
    const q = page();
    q.go('will-frame-navigate', `${EXT}/a.html`);
    q.go('did-start-navigation', q.blank());
    q.committed(q.blank());
    q.loaded();
    q.go('did-start-navigation', `${EXT}/a.html`, { initiator: q.frame });
    q.go('did-start-navigation', `${EXT}/b.html`);
    q.setSlow(true);
    q.committed(`${EXT}/a.html`);
    q.setLoading(true);
    q.release();
    await tick();
    q.go('did-start-navigation', `${EXT}/b.html`, { initiator: q.frame });
    q.stopped(undefined, true);
    expect(kinds(q.ran)).toEqual(['hold', 'other', 'other']);
    q.committed(`${EXT}/b.html`);
    q.stopped();
    expect(kinds(q.ran)).toEqual(['hold', 'other', 'other', 'stays']);
  });

  it('told it stays once the page stops loading only if nothing has started in it since it stopped; told the document that’s there (Fable’s S1, N4 on #951)', () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.go('did-start-navigation', p.blank());
    p.committed(p.blank());
    p.loaded();
    p.go('did-start-navigation', `${EXT}/a.html`, { initiator: p.frame });
    p.committed(`${EXT}/a.html`);
    // A site sends it elsewhere just as the page stops loading: not yet.
    p.stopped(() => p.go('did-start-navigation', `${SITE}/x`, { initiator: { origin: SITE } }));
    expect(kinds(p.ran)).toEqual(['hold', 'other']);
    // Another document comes, in a frame host of its own: that's the one told.
    const theirs: string[] = [];
    frames.set('1:2', { ...p.frame, executeJavaScript: (code: string) => (theirs.push(code), Promise.resolve()) });
    p.committed(`${EXT}/b.html`);
    p.stopped();
    expect([kinds(p.ran), kinds(theirs)]).toEqual([['hold', 'other'], ['stays']]);
  });

  it('its hold’s step run, and a site’s navigation started in it just as the page stops loading: still held (Fable’s S1 on #951)', async () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    await tick();
    p.stopped(() => p.go('did-start-navigation', `${SITE}/x`, { initiator: { origin: SITE } }));
    expect([kinds(p.ran), p.holds()]).toEqual([['hold'], true]);
  });

  it('a hold given up as the page stopped loading, whose blank page starts or comes after all: held again, and sent on from there (Fable’s S2 on #951)', async () => {
    for (const starts of [true, false]) {
      const p = page();
      p.go('will-frame-navigate', `${EXT}/a.html`);
      await tick();
      p.stopped();
      expect([kinds(p.ran), p.holds()]).toEqual([['hold', 'stays'], false]);
      if (starts) p.go('did-start-navigation', p.blank());
      p.committed(p.blank());
      expect(p.holds()).toBe(true);
      p.loaded();
      // Its parent hears it's held again as its blank page starts (an embed's next load is its blank page's). Not once that page has come: its load may
      // have been heard, and the next is the document it goes on to (Opus's S1 on #955).
      expect(kinds(p.ran)).toEqual(starts ? ['hold', 'stays', 'held', 'other'] : ['hold', 'stays', 'other']);
      expect(runOnward(p.ran.at(-1)!, p.blank()).to).toBe(`${EXT}/a.html`);
    }
    // Its blank page started after all: from then on nothing in it is stopped, as with any hold.
    const r = page();
    r.go('will-frame-navigate', `${EXT}/a.html`);
    await tick();
    r.stopped();
    r.go('did-start-navigation', r.blank());
    expect(r.go('will-frame-navigate', `${EXT}/b.html`)).toBe(false);
    // Another document came first: forgotten, and that blank page (a site's, say) isn't sent on.
    const q = page();
    q.go('will-frame-navigate', `${EXT}/a.html`);
    await tick();
    q.stopped();
    q.committed(`${EXT}/c.html`);
    const blank = q.blank();
    q.committed(blank);
    q.loaded();
    expect([kinds(q.ran).filter((k) => k !== 'stays'), q.holds()]).toEqual([['hold'], false]);
  });

  it('held again as its blank page comes: a stop of the page seen before then doesn’t give it up again; given up again, told it stays again (#950)', async () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    await tick();
    vi.useFakeTimers();
    try {
      // The page stops twice, a moment apart: the first gives it up.
      p.stop();
      vi.advanceTimersByTime(50);
      p.stop();
      vi.advanceTimersByTime(60);
      expect(p.holds()).toBe(false);
      // Its blank page comes after all (its start unseen): held again, and the second stop's wait doesn't give it up.
      p.committed(p.blank());
      vi.advanceTimersByTime(1_000);
      expect(p.holds()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    // Its blank page stopped once more: given up, and told it stays again.
    p.stopped();
    expect([kinds(p.ran).filter((k) => k === 'stays').length, p.holds()]).toEqual([2, false]);
    // Held again as its blank page starts, and that stops too, nothing come: told it stays again.
    const q = page();
    q.go('will-frame-navigate', `${EXT}/a.html`);
    await tick();
    q.stopped();
    q.go('did-start-navigation', q.blank());
    expect(q.holds()).toBe(true);
    q.stopped();
    expect([kinds(q.ran).filter((k) => k === 'stays').length, q.holds()]).toEqual([2, false]);
  });

  it('a hold given up, sent elsewhere by its extension, whose blank page comes after all: on to where it was sent last (#950)', async () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    await tick();
    p.stopped();
    p.go('did-start-navigation', `${SITE}/x`);
    p.committed(p.blank());
    p.loaded();
    expect(runOnward(p.ran.at(-1)!, p.blank()).to).toBe(`${SITE}/x`);
  });

  it('held anew after a hold was given up, whose old blank page comes late: the new hold goes on; once it’s over, that old page stays (#950)', async () => {
    const p = page();
    p.setSlow(true);
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.go('did-start-navigation', p.blank());
    // Its blank page started and stopped: given up (its step hasn't come back).
    p.stopped();
    expect(p.holds()).toBe(false);
    const old = p.blank();
    expect(p.go('will-frame-navigate', `${EXT}/b.html`)).toBe(true);
    const fresh = /"(about:blank\?chord-fresh-frame#[^"]+)"/.exec(p.ran.filter(isHold).at(-1)!)![1]!;
    expect(fresh).not.toBe(old);
    p.go('did-start-navigation', fresh);
    p.committed(old);
    expect(p.holds()).toBe(true);
    p.committed(fresh);
    p.loaded();
    expect(runOnward(p.ran.at(-1)!, fresh).to).toBe(`${EXT}/b.html`);
  });

  it('held, and a site’s page whose navigation began before comes first: sent again from its parent, the extension’s, to where it was sent last', async () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.go('will-frame-navigate', `${EXT}/b.html`);
    p.frame.at = SITE;
    p.committed(`${SITE}/slow`);
    expect([p.holds(), p.parentRan]).toEqual([false, [sentAgain(1, 2, `${EXT}/b.html`)]]);
  });

  it('held anew after one was given up, and a site’s page that began between the two comes first: sent again, to the new hold’s address', async () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    await tick();
    p.stopped();
    p.go('did-start-navigation', `${SITE}/slow`, { initiator: { origin: SITE } });
    p.go('will-frame-navigate', `${EXT}/b.html`);
    p.frame.at = SITE;
    p.committed(`${SITE}/slow`);
    expect(p.parentRan).toEqual([sentAgain(1, 2, `${EXT}/b.html`)]);
  });

  it('held, and a site’s page whose navigation began before, redirected after the hold, comes first: sent again (Opus’s N2 on #957)', () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.go('will-redirect', `${SITE}/landed`, { initiator: { origin: SITE } });
    p.frame.at = SITE;
    p.committed(`${SITE}/landed`);
    expect(p.parentRan).toEqual([sentAgain(1, 2, `${EXT}/a.html`)]);
  });

  it('held, asked again while held, and a site’s page that began between the two comes first: sent again, to the second address (Fable’s N1 on #957)', () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.go('did-start-navigation', `${SITE}/slow`, { initiator: { origin: SITE } });
    expect(p.go('will-frame-navigate', `${EXT}/b.html`)).toBe(true);
    p.frame.at = SITE;
    p.committed(`${SITE}/slow`);
    expect(p.parentRan).toEqual([sentAgain(1, 2, `${EXT}/b.html`)]);
  });

  it('held, and a blank page that isn’t its own comes from another origin: not sent again (Fable’s N3 on #957)', () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.frame.at = SITE;
    p.committed('about:blank?chord-fresh-frame#00000000-0000-4000-8000-000000000000');
    expect(p.parentRan).toEqual([]);
  });

  it('sent again from its parent: not told it stays while that hasn’t run (Opus’s N3 on #957)', async () => {
    const p = page();
    p.setParentSlow(true);
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.frame.at = SITE;
    p.committed(`${SITE}/slow`);
    expect(p.parentRan).toEqual([sentAgain(1, 2, `${EXT}/a.html`)]);
    p.stopped();
    expect(kinds(p.ran)).not.toContain('stays');
    // Once it has run, and nothing came of it: told.
    p.releaseParent();
    await tick();
    p.stopped();
    expect(kinds(p.ran)).toContain('stays');
  });

  it('sent again: only the frame main counted, of another origin than its parent, among as many frames as main counted', () => {
    const code = sentAgain(1, 2, `${EXT}/b.html`);
    expect(runSentAgain(code, [{ readable: true }, { readable: false }])).toEqual([null, `${EXT}/b.html`]);
    // A frame more or less by then: nothing.
    expect(runSentAgain(code, [{ readable: true }, { readable: false }, { readable: false }])).toEqual([null, null, null]);
    expect(runSentAgain(code, [{ readable: false }])).toEqual([null]);
    // That one is its parent's origin by then (another took its place): nothing.
    expect(runSentAgain(code, [{ readable: false }, { readable: true }])).toEqual([null, null]);
  });

  it.each<[string, (p: ReturnType<typeof page>) => void]>([
    ['a site sent it there after it was held', (p) => p.go('did-start-navigation', `${SITE}/slow`, { initiator: { origin: SITE } })],
    // The newer one, still loading, comes after (Opus's N1 on #957).
    ['a site sent it elsewhere after it was held', (p) => p.go('did-start-navigation', `${SITE}/newer`, { initiator: { origin: SITE } })],
    ['its own document sent it elsewhere after it was held', (p) => p.go('did-start-navigation', `${SITE}/newer`, { initiator: p.frame })],
    // Fable's probes on #957: its own extension document (a form, say), or its extension, sends it to that site page after the hold.
    ['its own document sent it there after it was held', (p) => p.go('did-start-navigation', `${SITE}/slow`, { initiator: p.frame })],
    ['its extension sent it there after it was held', (p) => p.go('did-start-navigation', `${SITE}/slow`)],
    ['its parent isn’t its extension’s', (p) => void (p.parent.at = SITE)],
    ['it isn’t among its parent’s frames (gone)', (p) => void p.parent.frames.splice(1)],
  ])('held, and a site’s page comes first, but %s: not sent again', async (_what, happens) => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    happens(p);
    p.frame.at = SITE;
    p.committed(`${SITE}/slow`);
    expect([p.holds(), p.parentRan]).toEqual([false, []]);
  });

  it('held anew, whose old blank page comes before the new one starts: the new hold’s step won’t run there, so that page is its own, sent on as it loads (Opus’s N1 on #955)', async () => {
    const p = page();
    p.setSlow(true);
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.go('did-start-navigation', p.blank());
    p.stopped();
    const old = p.blank();
    expect(p.go('will-frame-navigate', `${EXT}/b.html`)).toBe(true);
    p.committed(old);
    expect(p.holds()).toBe(true);
    p.loaded();
    expect(runOnward(p.ran.at(-1)!, old).to).toBe(`${EXT}/b.html`);
    // On there from that page, as from its own: not held again (Fable's S1 on #955).
    const holdsSoFar = p.ran.filter(isHold).length;
    expect(p.go('will-frame-navigate', `${EXT}/b.html`)).toBe(false);
    p.go('did-start-navigation', `${EXT}/b.html`);
    expect(p.ran.filter(isHold).length).toBe(holdsSoFar);
    // Its new blank page never comes: the onward document ends the hold.
    p.committed(`${EXT}/b.html`);
    expect(p.holds()).toBe(false);
  });

  it('held anew twice, each after a hold given up: either old blank page coming late ends nothing (Fable’s N2 on #955)', async () => {
    for (const which of [0, 1]) {
      const p = page();
      p.setSlow(true);
      const olds: string[] = [];
      for (const to of ['a', 'b']) {
        p.go('will-frame-navigate', `${EXT}/${to}.html`);
        const blank = /"(about:blank\?chord-fresh-frame#[^"]+)"/.exec(p.ran.filter(isHold).at(-1)!)![1]!;
        p.go('did-start-navigation', blank);
        p.stopped();
        olds.push(blank);
      }
      p.go('will-frame-navigate', `${EXT}/c.html`);
      const fresh = /"(about:blank\?chord-fresh-frame#[^"]+)"/.exec(p.ran.filter(isHold).at(-1)!)![1]!;
      p.go('did-start-navigation', fresh);
      p.committed(olds[which]!);
      expect([which, p.holds()]).toEqual([which, true]);
      // The one given up later can still come after it (Fable's r2 N on #955).
      if (which === 0) {
        p.committed(olds[1]!);
        expect(p.holds()).toBe(true);
      }
      p.committed(fresh);
      p.loaded();
      expect(runOnward(p.ran.at(-1)!, fresh).to).toBe(`${EXT}/c.html`);
    }
  });

  it('held anew, whose old blank page comes from another origin: not its own; its new one is (Opus’s N1 on #955)', async () => {
    const p = page();
    p.setSlow(true);
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.go('did-start-navigation', p.blank());
    p.stopped();
    const old = p.blank();
    p.go('will-frame-navigate', `${EXT}/b.html`);
    const fresh = /"(about:blank\?chord-fresh-frame#[^"]+)"/.exec(p.ran.filter(isHold).at(-1)!)![1]!;
    p.frame.at = SITE;
    p.committed(old);
    p.frame.at = EXT;
    p.committed(fresh);
    p.loaded();
    expect(runOnward(p.ran.at(-1)!, fresh).to).toBe(`${EXT}/b.html`);
  });

  it('a hold given up whose blank page starts or comes only as itself: the same address, from its extension’s origin (#950)', async () => {
    for (const how of ['another blank page starts', 'its blank page comes from another origin'] as const) {
      const p = page();
      p.go('will-frame-navigate', `${EXT}/a.html`);
      await tick();
      p.stopped();
      if (how === 'another blank page starts') p.go('did-start-navigation', `${FRESH_FRAME}#another`);
      else {
        p.frame.at = SITE;
        p.committed(p.blank());
      }
      // Not held again: its parent isn't told so.
      expect([how, p.holds(), kinds(p.ran).includes('held')]).toEqual([how, false, false]);
    }
  });

  it('its started blank page stopped before its step came back: given up, and held again if that page comes after all (#950)', async () => {
    const p = page();
    p.setSlow(true);
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.go('did-start-navigation', p.blank());
    p.stopped();
    expect(p.holds()).toBe(false);
    p.committed(p.blank());
    expect(p.holds()).toBe(true);
    p.loaded();
    expect(runOnward(p.ran.at(-1)!, p.blank()).to).toBe(`${EXT}/a.html`);
  });

  it('an old hold’s step that fails once a new hold took its place: the new hold goes on (#950)', async () => {
    const p = page();
    p.setSlow(true);
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.go('did-start-navigation', p.blank());
    p.stopped();
    p.go('will-frame-navigate', `${EXT}/b.html`);
    // The old step fails; the new one hasn't come back yet.
    p.reject(1);
    await tick();
    expect(p.holds()).toBe(true);
  });

  it('a navigation main stops (refused, or held) isn’t where it went last: what comes after it still goes on to where its extension sent it', () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.go('did-start-navigation', `${EXT}/a.html`);
    p.go('will-frame-navigate', `${EXT}/b.html`);
    p.go('did-start-navigation', `${EXT}/b.html`);
    // A site asks for a.html: refused.
    expect(p.go('will-frame-navigate', `${EXT}/a.html`, { initiator: { origin: SITE } })).toBe(true);
    p.go('did-start-navigation', `${EXT}/a.html`, { initiator: { origin: SITE } });
    // A document of its extension's at a.html comes first: on to b.html.
    p.committed(`${EXT}/a.html`);
    expect(runOnward(p.ran.at(-1)!, `${EXT}/a.html`).to).toBe(`${EXT}/b.html`);
    // A site's navigation redirected there: refused, so not that either.
    const q = page();
    q.go('will-frame-navigate', `${EXT}/a.html`);
    q.go('did-start-navigation', `${SITE}/r`, { initiator: { origin: SITE } });
    expect(q.go('will-redirect', `${EXT}/b.html`, { initiator: { origin: SITE } })).toBe(true);
    q.committed(`${EXT}/b.html`);
    expect(runOnward(q.ran.at(-1)!, `${EXT}/b.html`).to).toBe(`${EXT}/a.html`);
  });

  it('held, its step run, and nothing started in it when the page stops loading (stopped first): it stays, and isn’t held; its step not run yet: still held', async () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    await tick();
    p.stopped();
    expect([kinds(p.ran), p.holds()]).toEqual([['hold', 'stays'], false]);
    const q = page();
    q.setSlow(true);
    q.go('will-frame-navigate', `${EXT}/a.html`);
    q.stopped();
    expect([kinds(q.ran), q.holds()]).toEqual([['hold'], true]);
    // Its step comes back only after the page stopped loading (that was the page's only load), and nothing starts: it stays then.
    const s = page();
    s.setSlow(true);
    s.go('will-frame-navigate', `${EXT}/a.html`);
    s.stopped();
    vi.useFakeTimers();
    try {
      s.release();
      await Promise.resolve();
      await Promise.resolve();
      vi.advanceTimersByTime(1_000);
    } finally {
      vi.useRealTimers();
    }
    expect([kinds(s.ran), s.holds()]).toEqual([['hold', 'stays'], false]);
    // Its blank page started (after the page stopped): still held, as before.
    const r = page();
    r.go('will-frame-navigate', `${EXT}/a.html`);
    await tick();
    r.stopped(() => r.go('did-start-navigation', r.blank()), true);
    expect([kinds(r.ran), r.holds()]).toEqual([['hold'], true]);
  });

  it('another document of its extension’s comes before its blank page (one it sent there before): on to where it sent it last; a site’s: not', () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.go('did-start-navigation', `${EXT}/b.html`);
    p.committed(`${EXT}/a.html`);
    expect([p.holds(), p.ran.length, runOnward(p.ran[1]!, `${EXT}/a.html`).to, runOnward(p.ran[1]!, `${EXT}/c.html`).to]).toEqual([false, 2, `${EXT}/b.html`, null]);
    const q = page();
    q.go('will-frame-navigate', `${EXT}/a.html`);
    q.go('did-start-navigation', `${EXT}/b.html`);
    q.frame.at = SITE;
    q.committed(`${SITE}/x`);
    expect([q.holds(), kinds(q.ran)]).toEqual([false, ['hold']]);
  });

  it('the page stops loading as one navigation of the frame takes another’s place: nothing’s taken as stopped', () => {
    // Its step on starts just after: where its extension sent it since still goes.
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.committed(p.blank());
    p.loaded();
    p.go('did-start-navigation', `${EXT}/b.html`);
    p.stopped(() => p.go('did-start-navigation', `${EXT}/a.html`, { initiator: p.frame }));
    p.committed(`${EXT}/a.html`);
    expect([kinds(p.ran), runOnward(p.ran[2]!, `${EXT}/a.html`).to]).toEqual([['hold', 'other', 'other'], `${EXT}/b.html`]);
    // Its step on is replaced by a reload of its blank page: held, not told it stays, sent on again.
    const q = page();
    q.go('will-frame-navigate', `${EXT}/a.html`);
    const blank = q.blank();
    q.committed(blank);
    q.loaded();
    q.go('did-start-navigation', `${EXT}/a.html`, { initiator: q.frame });
    q.stopped(() => q.go('did-start-navigation', blank, { initiator: q.frame }));
    q.committed(blank);
    q.loaded();
    expect([kinds(q.ran), runOnward(q.ran[2]!, blank).to]).toEqual([['hold', 'other', 'other'], `${EXT}/a.html`]);
    // The page loading again a moment later (another frame, say): not yet.
    const r = page();
    r.go('will-frame-navigate', `${EXT}/a.html`);
    r.go('did-start-navigation', r.blank());
    r.stopped(undefined, true);
    expect(kinds(r.ran)).toEqual(['hold']);
  });

  it('told it stays once, until its next document or hold', () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`, { initiator: { origin: SITE } });
    p.go('will-frame-navigate', `${EXT}/a.html`, { initiator: { origin: SITE } });
    expect(kinds(p.ran)).toEqual(['stays']);
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.go('did-start-navigation', p.blank());
    p.stopped();
    expect(kinds(p.ran)).toEqual(['stays', 'hold', 'stays']);
  });

  it('sent elsewhere by its extension after it was sent on: once that comes, on to there, from its own document only', () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    const blank = p.blank();
    p.committed(blank);
    p.loaded();
    p.go('did-start-navigation', `${EXT}/b.html`);
    // Its own step on, from its blank page.
    p.go('did-start-navigation', `${EXT}/a.html`, { initiator: p.frame });
    p.committed(`${EXT}/a.html`);
    expect(p.ran).toHaveLength(3);
    const then = runOnward(p.ran[2]!, `${EXT}/a.html`);
    expect([then.to, runOnward(p.ran[2]!, `${EXT}/c.html`).to]).toEqual([`${EXT}/b.html`, null]);
    // Not asked for since; a site's document; its extension asked for that address again; what it asked for since came
    // itself; the page stopped loading since: nothing.
    const cases: [string | undefined, string, (q: ReturnType<typeof page>) => void][] = [
      [undefined, EXT, () => undefined],
      [`${EXT}/b.html`, SITE, () => undefined],
      [`${EXT}/b.html`, EXT, (q) => q.go('did-start-navigation', `${EXT}/a.html`)],
      [`${EXT}/b.html`, EXT, (q) => q.stopped()],
    ];
    for (const [ask, origin, then] of cases) {
      const q = page();
      q.go('will-frame-navigate', `${EXT}/a.html`);
      q.committed(q.blank());
      q.loaded();
      if (ask) q.go('did-start-navigation', ask);
      then(q);
      q.go('did-start-navigation', `${EXT}/a.html`, { initiator: q.frame });
      q.frame.at = origin;
      q.committed(`${EXT}/a.html`);
      expect(q.ran).toHaveLength(2);
    }
    const r = page();
    r.go('will-frame-navigate', `${EXT}/a.html`);
    r.committed(r.blank());
    r.loaded();
    r.go('did-start-navigation', `${EXT}/b.html`);
    r.committed(`${EXT}/b.html`);
    expect(r.ran).toHaveLength(2);
  });

  it('what comes is where its extension sent it last (after a redirect), or one before it: nowhere else from there', () => {
    // Sent on to a.html, then sent to b.html, which a redirect takes to a.html: there, nothing more.
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.committed(p.blank());
    p.loaded();
    p.go('did-start-navigation', `${EXT}/b.html`);
    p.go('will-redirect', `${EXT}/a.html`);
    p.committed(`${EXT}/a.html`);
    expect(p.ran).toHaveLength(2);
    // Sent on to a.html, then to b.html; a document from before (one already committing) comes: b.html comes itself.
    const q = page();
    q.go('will-frame-navigate', `${EXT}/a.html`);
    q.committed(q.blank());
    q.loaded();
    q.go('did-start-navigation', `${EXT}/b.html`);
    q.committed(`${EXT}/z.html`);
    expect(q.ran).toHaveLength(2);
    // Held, its blank page on its way, sent to b.html, which a redirect takes to c.html: there, nothing more.
    const r = page();
    r.go('will-frame-navigate', `${EXT}/a.html`);
    r.go('did-start-navigation', r.blank());
    r.go('did-start-navigation', `${EXT}/b.html`);
    expect(r.go('will-redirect', `${EXT}/c.html`)).toBe(false);
    r.committed(`${EXT}/c.html`);
    expect([r.holds(), r.ran.length]).toEqual([false, 1]);
  });

  it('a site’s page at its blank page’s very address: it isn’t held any more, and stays', () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.frame.at = SITE;
    p.committed(p.blank());
    p.loaded();
    expect([p.holds(), kinds(p.ran)]).toEqual([false, ['hold', 'stays']]);
  });

  it('its blank page again after it was sent on (reloaded): sent on again once loaded, to where its extension sent it last', () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    const blank = p.blank();
    p.committed(blank);
    p.loaded();
    p.go('did-start-navigation', `${EXT}/b.html`);
    p.committed(blank);
    expect([p.holds(), kinds(p.ran)]).toEqual([true, ['hold', 'other']]);
    p.loaded();
    expect(runOnward(p.ran[2]!, blank).to).toBe(`${EXT}/b.html`);
  });

  it('where it was sent on from its blank page didn’t come, and its extension sent it elsewhere since: not told it stays', () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.committed(p.blank());
    p.loaded();
    p.go('did-start-navigation', `${EXT}/a.html`);
    p.go('did-start-navigation', `${EXT}/b.html`);
    p.failed(`${EXT}/a.html`, true);
    expect(kinds(p.ran)).toEqual(['hold', 'other']);
  });

  it('its own blank page’s address, but another origin’s by the time it has loaded: not sent on from', () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.committed(p.blank());
    p.frame.at = SITE;
    p.loaded();
    expect(kinds(p.ran)).toEqual(['hold']);
  });

  it('another document comes before its blank page (its extension sent it there): it isn’t held any more', () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    expect(p.holds()).toBe(true);
    p.committed('about:blank#other');
    expect(p.holds()).toBe(false);
  });

  it('sent elsewhere by its extension once its blank page has come, before it has loaded: on to there', () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.committed(p.blank());
    p.go('did-start-navigation', `${EXT}/b.html`);
    p.loaded();
    expect(runOnward(p.ran[1]!, p.blank()).to).toBe(`${EXT}/b.html`);
  });

  it.each<[string, boolean, boolean]>([
    ['its page stops loading once it’s on its way there, and it hasn’t come (a download, say): told it stays', true, true],
    ['its page stops loading before it has started there: not told', false, false],
  ])('%s', (_name, startedThere, told) => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.committed(p.blank());
    p.loaded();
    if (startedThere) p.go('did-start-navigation', `${EXT}/a.html`, { initiator: { origin: EXT } });
    p.stopped();
    expect(kinds(p.ran).includes('stays')).toBe(told);
    // Once said, not again.
    p.stopped();
    expect(kinds(p.ran).filter((k) => k === 'stays')).toHaveLength(told ? 1 : 0);
  });

  it('frames gone are let go of, once more than a few are followed', () => {
    const p = page();
    p.go('did-start-navigation', `${SITE}/a`);
    p.frame.detached = true;
    for (let id = 100; id < 165; id++) p.go('did-start-navigation', `${SITE}/b`, { frame: { frameTreeNodeId: id, origin: EXT, detached: false } });
    // Where it began is gone with it: a redirect there now is refused, not held.
    expect(p.go('will-redirect', `${EXT}/frame.html`)).toBe(true);
    expect(kinds(p.ran)).not.toContain('hold');
  });

  it.each<[string, Options, string, Record<string, unknown>, boolean]>([
    ['held', {}, `${EXT}/frame.html`, {}, true],
    ['its frame can’t be told (refused)', {}, `${EXT}/frame.html`, { frame: null }, true],
    ['asked for by a site (refused)', {}, `${EXT}/frame.html`, { initiator: { origin: SITE } }, true],
    ['in a background page (refused)', { type: 'backgroundPage' }, `${EXT}/frame.html`, {}, true],
    ['a frame of a web page', { origin: SITE }, `${EXT}/frame.html`, {}, false],
    ['an extension Electron doesn’t list', { listed: [] }, `${EXT}/frame.html`, {}, false],
    ['a site', {}, `${SITE}/`, {}, false],
    ['the top frame', {}, `${EXT}/frame.html`, { isMainFrame: true }, false],
    ['within its document', {}, `${EXT}/frame.html#y`, { isSameDocument: true }, false],
    ['its blank page', {}, FRESH_FRAME, {}, false],
  ])('a start stopped as it starts is marked so (webNavigation reports none): %s', (_name, options, url, more, stopped) => {
    expect(page(options).go('did-start-navigation', url, more)).toBe(stopped);
  });

  it('one that has shown a document: its start isn’t marked', () => {
    const p = page();
    p.committed(`${EXT}/a.html`);
    expect(p.go('did-start-navigation', `${EXT}/b.html`)).toBe(false);
  });

  describe('a site sending an extension’s frame places (#947)', () => {
    const war = [{ resources: ['war.html'], matches: [`${SITE}/*`] }];
    const bySite = { origin: SITE };
    const byOtherSite = { origin: 'https://other.test' };

    it('when new: a web-accessible page is held and sent on there; a non-web-accessible page is refused', () => {
      const ok = page({ webAccessible: war });
      expect(ok.go('did-start-navigation', `${EXT}/war.html`, { initiator: bySite })).toBe(true);
      expect(ok.go('will-frame-navigate', `${EXT}/war.html`, { initiator: bySite })).toBe(true);
      expect(kinds(ok.ran)).toEqual(['hold']);
      ok.committed(ok.blank());
      ok.loaded();
      expect(runOnward(ok.ran[1]!, ok.blank()).to).toBe(`${EXT}/war.html`);

      const no = page({ webAccessible: war });
      expect(no.go('did-start-navigation', `${EXT}/private.html`, { initiator: bySite })).toBe(true);
      expect(no.go('will-frame-navigate', `${EXT}/private.html`, { initiator: bySite })).toBe(true);
      expect(kinds(no.ran)).toEqual(['stays']);
    });

    it('after showing a document: a web-accessible page goes on; a non-web-accessible page is refused', () => {
      const p = page({ webAccessible: war });
      p.committed(`${EXT}/plain.html`);
      expect(p.go('did-start-navigation', `${EXT}/private.html`, { initiator: bySite })).toBe(true);
      expect(p.go('will-frame-navigate', `${EXT}/private.html`, { initiator: bySite })).toBe(true);
      expect(kinds(p.ran)).toEqual(['stays']);

      expect(p.go('did-start-navigation', `${EXT}/war.html`, { initiator: bySite })).toBe(false);
      expect(p.go('will-frame-navigate', `${EXT}/war.html`, { initiator: bySite })).toBe(false);
    });

    it('by a redirect (new and after showing): checked against both the initiator and the redirecting site', () => {
      const freshWar = page({ webAccessible: war });
      freshWar.go('did-start-navigation', `${SITE}/302`, { initiator: bySite });
      expect(freshWar.go('will-redirect', `${EXT}/war.html`, { initiator: bySite })).toBe(true);
      freshWar.committed(freshWar.blank());
      freshWar.loaded();
      expect(runOnward(freshWar.ran[1]!, freshWar.blank()).to).toBe(`${EXT}/war.html`);

      const shownCases = page({ webAccessible: war });
      shownCases.committed(`${EXT}/plain.html`);
      // Allowed site -> non-accessible page: refused.
      shownCases.go('did-start-navigation', `${SITE}/302`, { initiator: bySite });
      expect(shownCases.go('will-redirect', `${EXT}/private.html`, { initiator: bySite })).toBe(true);
      // Allowed site -> disallowed intermediate site -> accessible page: refused.
      shownCases.go('did-start-navigation', `${SITE}/302`, { initiator: bySite });
      expect(shownCases.go('will-redirect', 'https://other.test/302', { initiator: bySite })).toBe(false);
      expect(shownCases.go('will-redirect', `${EXT}/war.html`, { initiator: bySite })).toBe(true);
      // Disallowed site -> allowed site -> accessible page: refused.
      shownCases.go('did-start-navigation', `${SITE}/302`, { initiator: byOtherSite });
      expect(shownCases.go('will-redirect', `${EXT}/war.html`, { initiator: byOtherSite })).toBe(true);
      // Allowed site -> accessible page: goes on.
      shownCases.go('did-start-navigation', `${SITE}/302`, { initiator: bySite });
      expect(shownCases.go('will-redirect', `${EXT}/war.html`, { initiator: bySite })).toBe(false);
    });

    it('a non-web-accessible page started while the blank page is leaving: not stopped in will-frame-navigate, made blank if it commits', () => {
      const p = page({ webAccessible: war });
      p.go('will-frame-navigate', `${EXT}/plain.html`);
      p.go('did-start-navigation', p.blank());
      expect(p.go('did-start-navigation', `${EXT}/private.html`, { initiator: bySite })).toBe(false);
      expect(p.go('will-frame-navigate', `${EXT}/private.html`, { initiator: bySite })).toBe(false);
      p.committed(`${EXT}/private.html`);
      expect(runOnward(p.ran[1]!, `${EXT}/private.html`).to).toBe('about:blank');
      expect(runOnward(p.ran[1]!, `${EXT}/plain.html`).to).toBeNull();
    });

    it('r1 B1: site about:blank on a shown frame does not arm onwardAbout; two disallowed URLs while leaving both stay tracked; redirects always preventDefault', async () => {
      const p = page({ webAccessible: war });
      p.committed(`${EXT}/plain.html`);
      p.go('did-start-navigation', 'about:blank', { initiator: bySite });
      expect(p.go('will-frame-navigate', `${EXT}/private.html`, { initiator: bySite })).toBe(true);

      // Extension's own onward `about:blank` arms onwardAbout: while armed, redirect is marked disallowed without preventDefault; once cleared, preventDefault runs.
      const r = page({ webAccessible: war });
      r.committed(`${EXT}/plain.html`);
      r.go('did-start-navigation', 'about:blank', { initiator: { origin: EXT } });
      r.go('did-start-navigation', `${SITE}/302`, { initiator: bySite });
      expect(r.go('will-redirect', `${EXT}/private.html`, { initiator: bySite })).toBe(false);
      r.frame.url = `${EXT}/private.html`;
      expect(r.allowedSync()).toBe(false);
      r.failed('about:blank', true);
      await Promise.resolve();
      r.go('did-start-navigation', `${SITE}/302`, { initiator: bySite });
      expect(r.go('will-redirect', `${EXT}/private.html?after`, { initiator: bySite })).toBe(true);

      // Two disallowed navigations started while leaving: committing the first refuses crx-frame-allowed and blanks it.
      const two = page({ webAccessible: war });
      expect(two.allowedSync()).toBe(true);
      expect(two.allowedSync(null)).toBe(false);
      two.go('will-frame-navigate', `${EXT}/plain.html`);
      two.go('did-start-navigation', two.blank());
      two.go('did-start-navigation', `${EXT}/private.html?1`, { initiator: bySite });
      two.go('will-frame-navigate', `${EXT}/private.html?1`, { initiator: bySite });
      two.go('did-start-navigation', `${EXT}/private.html?2`, { initiator: bySite });
      two.go('will-frame-navigate', `${EXT}/private.html?2`, { initiator: bySite });
      two.frame.url = `${EXT}/private.html?1`;
      expect(two.allowedSync()).toBe(false);
      two.committed(`${EXT}/private.html?1`);
      expect(two.allowedSync()).toBe(false);
      expect(runOnward(two.ran[1]!, `${EXT}/private.html?1`).to).toBe('about:blank');
      expect(runOnward(two.ran[1]!, `${EXT}/plain.html`).to).toBeNull();
      two.committed('about:blank');
      expect(two.allowedSync()).toBe(true);
    });

    it('r1 B2 & SF1: detached initiator does not reuse stale startedBy; 3-hop and ext-started evil redirects are refused; initiator self-navigation cannot escalate; cross-extension WAR does not overwrite held.to', () => {
      // B2.1: detached initiator while held for plain.html must not overwrite held.to with private.html.
      const held = page({ webAccessible: war });
      held.go('did-start-navigation', `${EXT}/plain.html`);
      held.go('will-frame-navigate', `${EXT}/plain.html`);
      expect(held.go('did-start-navigation', `${EXT}/private.html`, { initiator: null })).toBe(true);
      expect(held.go('will-frame-navigate', `${EXT}/private.html`, { initiator: null })).toBe(true);
      held.committed(held.blank());
      held.loaded();
      expect(runOnward(held.ran[1]!, held.blank()).to).toBe(`${EXT}/plain.html`);

      // B2.2: 3-hop redirect (SITE -> other.test -> SITE -> war.html) refuses because of intermediate other.test.
      const hops = page({ webAccessible: war });
      hops.committed(`${EXT}/plain.html`);
      hops.go('did-start-navigation', `${SITE}/1`, { initiator: bySite });
      expect(hops.go('will-redirect', 'https://other.test/2', { initiator: bySite })).toBe(false);
      expect(hops.go('will-redirect', `${SITE}/3`, { initiator: bySite })).toBe(false);
      expect(hops.go('will-redirect', `${EXT}/war.html`, { initiator: bySite })).toBe(true);

      // B2.3: extension-started navigation on a shown frame redirecting through an unauthorized site to private.html is refused.
      const extBounce = page({ webAccessible: war });
      extBounce.committed(`${EXT}/plain.html`);
      extBounce.go('did-start-navigation', 'https://other.test/bounce', { initiator: { origin: EXT } });
      expect(extBounce.go('will-redirect', `${EXT}/private.html`, { initiator: { origin: EXT } })).toBe(true);

      // B2.4: disallowed site starts redirect, then navigates itself to EXT before will-redirect: still refused.
      const morph = page({ webAccessible: war });
      morph.committed(`${EXT}/plain.html`);
      const initiator = { origin: 'https://other.test' };
      morph.go('did-start-navigation', `${SITE}/slow`, { initiator });
      initiator.origin = EXT;
      expect(morph.go('will-redirect', `${EXT}/war.html`, { initiator })).toBe(true);

      // Superseded navigation's late failure does not wipe a newer navigation's initiator or hops (sim seed 549).
      const lateFail = page({ webAccessible: war });
      lateFail.committed(`${EXT}/plain.html`);
      lateFail.go('did-start-navigation', `${SITE}/old`, { initiator: byOtherSite });
      lateFail.go('did-start-navigation', 'https://other.test/bounce', { initiator: { origin: EXT } });
      lateFail.failed(`${SITE}/old`, true);
      expect(lateFail.go('will-redirect', `${EXT}/private.html`, { initiator: { origin: EXT } })).toBe(true);
    });

    it('an unshown frame whose initial about:blank commits before its held blank page, or where the page stops loading between blank commit and load, still goes on to its target', async () => {
      // 1. Initial about:blank commit arrives in main after hold() queued location.replace(blank): blank still goes on to war.html.
      const p = page({ webAccessible: war });
      p.go('did-start-navigation', `${EXT}/war.html`, { initiator: bySite });
      p.go('will-frame-navigate', `${EXT}/war.html`, { initiator: bySite });
      const blank = p.blank();
      p.committed('about:blank');
      p.go('did-start-navigation', blank);
      p.committed(blank);
      p.loaded();
      expect(runOnward(p.ran.at(-1)!, blank).to).toBe(`${EXT}/war.html`);

      // 2. Page stops loading after blank committed (leaving cleared) and before blank's did-frame-finish-load arrives: blank still goes on.
      const q = page({ webAccessible: war });
      q.go('did-start-navigation', `${EXT}/war.html`, { initiator: bySite });
      q.go('will-frame-navigate', `${EXT}/war.html`, { initiator: bySite });
      const qBlank = q.blank();
      await tick();
      q.go('did-start-navigation', qBlank);
      q.committed(qBlank);
      q.stopped();
      q.loaded();
      expect(runOnward(q.ran.at(-1)!, qBlank).to).toBe(`${EXT}/war.html`);
    });

    it('r2: quiet() clears onwardAbout after a stopped about: load; failed() clears disallowed URL; non-extension site subframes are not followed', () => {
      // 1. Neon SF1: extension starts about:blank on a shown frame, then it stops without commit/fail -> quiet() clears onwardAbout so later site navigation is prevented synchronously.
      const p = page({ webAccessible: war });
      p.committed(`${EXT}/plain.html`);
      p.go('did-start-navigation', 'about:blank', { initiator: { origin: EXT } });
      p.stopped();
      expect(p.go('did-start-navigation', `${EXT}/private.html`, { initiator: bySite })).toBe(true);
      expect(p.go('will-frame-navigate', `${EXT}/private.html`, { initiator: bySite })).toBe(true);

      // 2. Neon SF2 / Opus Nit 1: a disallowed navigation while leaving that fails provisional load is removed from disallowed immediately.
      const f = page({ webAccessible: war });
      f.go('will-frame-navigate', `${EXT}/plain.html`);
      f.go('did-start-navigation', f.blank());
      f.go('did-start-navigation', `${EXT}/private.html?fail`, { initiator: bySite });
      f.go('will-frame-navigate', `${EXT}/private.html?fail`, { initiator: bySite });
      f.frame.url = `${EXT}/private.html?fail`;
      f.failed(`${EXT}/private.html?fail`, true);
      expect(f.allowedSync()).toBe(true);

      // 3. Opus SF1: 100 ordinary website subframes navigating to website URLs do not populate `followed` or read `.detached`.
      const s = page({ origin: SITE, webAccessible: war });
      let detachedReads = 0;
      for (let id = 200; id < 300; id++) {
        const siteFrame = {
          frameTreeNodeId: id,
          origin: SITE,
          get detached() {
            detachedReads++;
            return false;
          },
        };
        s.go('did-start-navigation', `${SITE}/ad-${id}`, { frame: siteFrame, initiator: bySite });
        s.go('will-redirect', `${SITE}/ad-${id}-2`, { frame: siteFrame, initiator: bySite });
      }
      expect(detachedReads).toBe(0);
    });
  });
});
