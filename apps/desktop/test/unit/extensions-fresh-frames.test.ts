/** An extension's own document in a frame of its own document starts in a window of its own: held, blank, then on. */
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

const frames = vi.hoisted(() => new Map<string, unknown>());
vi.mock('electron', () => ({ webFrameMain: { fromId: (processId: number, routingId: number) => frames.get(`${processId}:${routingId}`) } }));
const { FRESH_FRAME, STOPPED_START, freshExtensionFrames } = await import('../../src/main/extensions/fresh-frames');

const ID = 'a'.repeat(32);
const EXT = `chrome-extension://${ID}`;
const SITE = 'https://site.test';
const BLANK = `location.replace(${JSON.stringify(FRESH_FRAME)})`;

type Origin = string | (() => string);

/** A page with one frame (tree node 7, process 1, routing 2) whose own origin is `origin` (as it changes: `frame.at`). */
function page(origin: Origin = EXT, sandboxPages?: string[], installed?: (session: unknown, id: string) => boolean) {
  const contents = Object.assign(new EventEmitter(), {
    session: { extensions: { getExtension: (id: string) => (id === ID ? { manifest: sandboxPages ? { sandbox: { pages: sandboxPages } } : {} } : null) } },
  });
  const ran: string[] = [];
  const frame = {
    at: origin,
    detached: false,
    frameTreeNodeId: 7,
    get origin() {
      return typeof frame.at === 'function' ? frame.at() : frame.at;
    },
    executeJavaScript: (code: string) => (ran.push(code), Promise.resolve()),
  };
  frames.clear();
  frames.set('1:2', frame);
  freshExtensionFrames(contents as never, installed as never);
  const go = (event: 'will-frame-navigate' | 'will-redirect' | 'did-start-navigation', url: string, more: { isMainFrame?: boolean; isSameDocument?: boolean; frame?: object | null } = {}) => {
    const details = { url, isMainFrame: false, isSameDocument: false, frame, prevented: false, preventDefault: () => void (details.prevented = true), ...more };
    contents.emit(event, details);
    return event === 'did-start-navigation' ? (details as Record<symbol, unknown>)[STOPPED_START] === true : details.prevented;
  };
  const committed = (url: string) => contents.emit('did-frame-navigate', {}, url, 200, 'OK', false, 1, 2);
  const failed = (provisional = false) => contents.emit(provisional ? 'did-fail-provisional-load' : 'did-fail-load', {}, -3, 'ABORTED', '', false, 1, 2);
  const loaded = () => contents.emit('did-frame-finish-load', {}, false, 1, 2);
  return { go, committed, failed, loaded, ran, frame };
}

/** The onward script, run as the blank page would: what it navigated to, if anything. */
function runOnward(code: string, href: string): string | null {
  let to: string | null = null;
  new Function('location', code)({ href, replace: (u: string) => void (to = u) });
  return to;
}

describe('a frame sent to an extension’s own document', () => {
  it.each<[string, Parameters<typeof page>, string, { isMainFrame?: boolean; isSameDocument?: boolean }, boolean]>([
    ['its page, from a blank frame of the same extension', [], `${EXT}/frame.html`, {}, true],
    ['with a query and a fragment', [], `${EXT}/frame.html?x#y`, {}, true],
    ['a blob: document of it', [], `blob:${EXT}/0f8c`, {}, true],
    ['its origin in capitals', [EXT.toUpperCase()], `${EXT}/frame.html`, {}, true],
    ['a frame whose origin can’t be read (held, as one that would keep it)', [() => { throw new Error('gone'); }], `${EXT}/frame.html`, {}, true],
    ['a frame of a web page (another origin: no window kept)', [SITE], `${EXT}/frame.html`, {}, false],
    ['a sandboxed frame (an opaque origin)', ['null'], `${EXT}/frame.html`, {}, false],
    ['another extension’s', [`chrome-extension://${'b'.repeat(32)}`], `${EXT}/frame.html`, {}, false],
    ['its sandbox page (an origin of its own)', [EXT, ['sandboxed.html']], `${EXT}/sandboxed.html`, {}, false],
    ['a site', [], `${SITE}/`, {}, false],
    ['the top frame', [], `${EXT}/frame.html`, { isMainFrame: true }, false],
    ['within its document', [], `${EXT}/frame.html#y`, { isSameDocument: true }, false],
  ])('%s: held %#', (_name, args, url, more, stopped) => {
    const p = page(...args);
    expect(p.go('will-frame-navigate', url, more)).toBe(stopped);
    expect(p.ran).toEqual(stopped ? [BLANK] : []);
  });

  it.each<[string, Parameters<typeof page>, string, { isMainFrame?: boolean; isSameDocument?: boolean; frame?: null }, boolean]>([
    ['held', [], `${EXT}/frame.html`, {}, true],
    ['its frame can’t be told (refused)', [], `${EXT}/frame.html`, { frame: null }, true],
    ['a frame of a web page', [SITE], `${EXT}/frame.html`, {}, false],
    ['an extension the user doesn’t have', [EXT, undefined, () => false], `${EXT}/frame.html`, {}, false],
    ['a site', [], `${SITE}/`, {}, false],
    ['the top frame', [], `${EXT}/frame.html`, { isMainFrame: true }, false],
    ['within its document', [], `${EXT}/frame.html#y`, { isSameDocument: true }, false],
    ['its blank page', [], FRESH_FRAME, {}, false],
  ])('a start stopped as it starts is marked so (webNavigation reports none): %s', (_name, args, url, more, stopped) => {
    expect(page(...args).go('did-start-navigation', url, more)).toBe(stopped);
  });

  it('one that has shown a document: its start isn’t marked', () => {
    const p = page();
    p.committed(`${EXT}/a.html`);
    expect(p.go('did-start-navigation', `${EXT}/b.html`)).toBe(false);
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
    p.committed(FRESH_FRAME);
    expect(p.ran).toHaveLength(1);
    p.loaded();
    expect(p.ran).toHaveLength(2);
    expect(runOnward(p.ran[1]!, FRESH_FRAME)).toBe(to);
    // Somewhere else by then: it stays there.
    expect(runOnward(p.ran[1]!, `${EXT}/other.html`)).toBeNull();
    p.go('did-start-navigation', to);
    p.committed(to);
    // Its own next document, and any after: a window of its own already.
    expect(p.go('will-frame-navigate', `${EXT}/next.html`)).toBe(false);
    p.loaded();
    expect(p.ran).toHaveLength(2);
  });

  it('sent elsewhere as it’s held: the latest address is where it goes on to', () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.go('did-start-navigation', `${EXT}/b.html`);
    p.go('did-start-navigation', `${SITE}/c`);
    p.go('did-start-navigation', `${EXT}/d.html#x`, { isSameDocument: true });
    p.committed(FRESH_FRAME);
    p.loaded();
    expect(runOnward(p.ran[1]!, FRESH_FRAME)).toBe(`${SITE}/c`);
  });

  it('a redirect there: held, and sent again to where it was first sent', () => {
    const p = page();
    p.go('did-start-navigation', `${SITE}/to-the-extension`);
    expect(p.go('will-frame-navigate', `${SITE}/to-the-extension`)).toBe(false);
    expect(p.go('will-redirect', `${EXT}/frame.html`)).toBe(true);
    expect(p.ran).toEqual([BLANK]);
    p.committed(FRESH_FRAME);
    p.loaded();
    expect(runOnward(p.ran[1]!, FRESH_FRAME)).toBe(`${SITE}/to-the-extension`);
  });

  it('a redirect there from where it isn’t known it began: refused, left blank', () => {
    const p = page();
    expect(p.go('will-redirect', `${EXT}/frame.html`)).toBe(true);
    expect(p.ran).toEqual([]);
  });

  it('where it began is forgotten once that commits or fails', () => {
    const p = page();
    p.go('did-start-navigation', `${SITE}/a`);
    p.failed();
    expect(p.go('will-redirect', `${EXT}/frame.html`)).toBe(true);
    expect(p.ran).toEqual([]);
    p.go('did-start-navigation', `${SITE}/b`);
    // Committed as a document of no extension (an opaque one), then of the extension's again: where it began is gone.
    p.frame.at = 'null';
    p.committed(`${SITE}/b`);
    p.frame.at = EXT;
    expect(p.go('will-redirect', `${EXT}/frame.html`)).toBe(true);
    expect(p.ran).toEqual([]);
  });

  it('a frame of another origin isn’t followed', () => {
    const p = page(SITE);
    p.go('did-start-navigation', `${SITE}/a`);
    p.frame.at = EXT;
    // Its origin is the extension’s now, but where it began wasn’t kept: refused.
    expect(p.go('will-redirect', `${EXT}/frame.html`)).toBe(true);
    expect(p.ran).toEqual([]);
  });

  it('its blank page couldn’t be shown: nothing is owed', async () => {
    const p = page();
    p.frame.executeJavaScript = (code: string) => (p.ran.push(code), Promise.reject(new Error('gone')));
    p.go('will-frame-navigate', `${EXT}/a.html`);
    await Promise.resolve();
    await Promise.resolve();
    p.loaded();
    expect(p.ran).toEqual([BLANK]);
  });

  it('an extension the user doesn’t have (Chromium’s PDF viewer, one Chord loads itself): never held', () => {
    const asked: string[] = [];
    const p = page(EXT, undefined, (_session, id) => (asked.push(id), false));
    expect(p.go('will-frame-navigate', `${EXT}/frame.html`)).toBe(false);
    p.go('did-start-navigation', `${SITE}/to-the-extension`);
    expect(p.go('will-redirect', `${EXT}/frame.html`)).toBe(false);
    expect([p.ran, asked]).toEqual([[], [ID, ID]]);
  });

  it('where it began is forgotten once that fails before it commits', () => {
    const p = page();
    p.go('did-start-navigation', `${SITE}/a`);
    p.failed(true);
    expect(p.go('will-redirect', `${EXT}/frame.html`)).toBe(true);
    expect(p.ran).toEqual([]);
  });

  it('frames gone are let go of, once more than a few are followed', () => {
    const p = page();
    p.go('did-start-navigation', `${SITE}/a`);
    p.frame.detached = true;
    for (let id = 100; id < 165; id++) p.go('did-start-navigation', `${SITE}/b`, { frame: { frameTreeNodeId: id, origin: EXT, detached: false } });
    // Where it began is gone with it: a redirect there now is refused, not held.
    expect(p.go('will-redirect', `${EXT}/frame.html`)).toBe(true);
    expect(p.ran).toEqual([]);
  });
});
