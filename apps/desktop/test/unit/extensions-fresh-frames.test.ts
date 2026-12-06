/** An extension's own document in a frame of its own document starts in a window of its own: held, blank, then on. */
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

const frames = vi.hoisted(() => new Map<string, unknown>());
vi.mock('electron', () => ({ webFrameMain: { fromId: (processId: number, routingId: number) => frames.get(`${processId}:${routingId}`) } }));
const { FRESH_FRAME, freshExtensionFrames } = await import('../../src/main/extensions/fresh-frames');

const ID = 'a'.repeat(32);
const EXT = `chrome-extension://${ID}`;
const SITE = 'https://site.test';

/** A page with one frame (tree node 7, process 1, routing 2) under a parent of `parentOrigin`. */
function page(parentOrigin: string | (() => string) = EXT, sandboxPages?: string[]) {
  const contents = Object.assign(new EventEmitter(), {
    session: { extensions: { getExtension: (id: string) => (id === ID ? { manifest: sandboxPages ? { sandbox: { pages: sandboxPages } } : {} } : null) } },
  });
  const ran: string[] = [];
  const frame = {
    frameTreeNodeId: 7,
    get parent() {
      return { get origin() {
        return typeof parentOrigin === 'function' ? parentOrigin() : parentOrigin;
      } };
    },
    executeJavaScript: (code: string) => (ran.push(code), Promise.resolve()),
  };
  frames.clear();
  frames.set('1:2', frame);
  freshExtensionFrames(contents as never);
  const go = (event: 'will-frame-navigate' | 'will-redirect' | 'did-start-navigation', url: string, more: { isMainFrame?: boolean; isSameDocument?: boolean } = {}) => {
    const details = { url, isMainFrame: false, isSameDocument: false, frame, prevented: false, preventDefault: () => void (details.prevented = true), ...more };
    contents.emit(event, details);
    return details.prevented;
  };
  const committed = (url: string) => contents.emit('did-frame-navigate', {}, url, 200, 'OK', false, 1, 2);
  const loaded = () => contents.emit('did-frame-finish-load', {}, false, 1, 2);
  return { go, committed, loaded, ran };
}

/** The onward script, run as the blank page would: what it navigated to, if anything. */
function runOnward(code: string, href: string, element: { localName: string; src: string } | null): string | null {
  let to: string | null = null;
  new Function('location', 'frameElement', code)({ href, replace: (u: string) => void (to = u) }, element);
  return to;
}

describe('a frame sent to an extension’s own document', () => {
  it.each<[string, Parameters<typeof page>, string, { isMainFrame?: boolean; isSameDocument?: boolean }, boolean]>([
    ['its page, from a blank frame of the same extension', [], `${EXT}/frame.html`, {}, true],
    ['with a query and a fragment', [], `${EXT}/frame.html?x#y`, {}, true],
    ['a blob: document of it', [], `blob:${EXT}/0f8c`, {}, true],
    ['a parent whose origin can’t be read', [() => { throw new Error('gone'); }], `${EXT}/frame.html`, {}, true],
    ['in a web page (another origin: no window kept)', [SITE], `${EXT}/frame.html`, {}, false],
    ['another extension’s', [`chrome-extension://${'b'.repeat(32)}`], `${EXT}/frame.html`, {}, false],
    ['its sandbox page (an origin of its own)', [EXT, ['sandboxed.html']], `${EXT}/sandboxed.html`, {}, false],
    ['a site', [], `${SITE}/`, {}, false],
    ['the top frame', [], `${EXT}/frame.html`, { isMainFrame: true }, false],
    ['within its document', [], `${EXT}/frame.html#y`, { isSameDocument: true }, false],
  ])('%s: held %#', (_name, args, url, more, held) => {
    const p = page(...args);
    expect(p.go('will-frame-navigate', url, more)).toBe(held);
    expect(p.ran).toEqual(held ? [`location.replace(${JSON.stringify(FRESH_FRAME)})`] : []);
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
    expect(runOnward(p.ran[1]!, FRESH_FRAME, { localName: 'iframe', src: to })).toBe(to);
    // Its own next document, and any after: a window of its own already.
    expect(p.go('will-frame-navigate', to)).toBe(false);
    p.loaded();
    expect(p.ran).toHaveLength(2);
  });

  it('sent elsewhere as it goes: nothing more is done', () => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/frame.html`);
    p.committed(FRESH_FRAME);
    p.go('did-start-navigation', `${EXT}/other.html`);
    p.loaded();
    expect(p.ran).toHaveLength(1);
  });

  it('a redirect there: held, and it goes on unless its element was given another address than the one it was sent to', () => {
    const p = page();
    p.go('did-start-navigation', `${SITE}/to-the-extension`);
    expect(p.go('will-frame-navigate', `${SITE}/to-the-extension`)).toBe(false);
    expect(p.go('will-redirect', `${EXT}/frame.html`)).toBe(true);
    p.committed(FRESH_FRAME);
    p.loaded();
    expect(runOnward(p.ran[1]!, FRESH_FRAME, { localName: 'iframe', src: `${SITE}/to-the-extension` })).toBe(`${EXT}/frame.html`);
    expect(runOnward(p.ran[1]!, FRESH_FRAME, { localName: 'iframe', src: `${EXT}/next.html` })).toBeNull();
  });

  it.each<[string, string, { localName: string; src: string } | null, boolean]>([
    ['still blank, its element as sent', FRESH_FRAME, { localName: 'iframe', src: `${EXT}/a.html` }, true],
    ['a <frame>', FRESH_FRAME, { localName: 'frame', src: `${EXT}/a.html` }, true],
    ['no element it can see', FRESH_FRAME, null, true],
    ['an <object>', FRESH_FRAME, { localName: 'object', src: '' }, true],
    ['its element given another address', FRESH_FRAME, { localName: 'iframe', src: `${EXT}/b.html` }, false],
    ['another document there already', `${EXT}/b.html`, { localName: 'iframe', src: `${EXT}/a.html` }, false],
  ])('the blank page goes on: %s → %s', (_name, href, element, goes) => {
    const p = page();
    p.go('will-frame-navigate', `${EXT}/a.html`);
    p.committed(FRESH_FRAME);
    p.loaded();
    expect(runOnward(p.ran[1]!, href, element)).toBe(goes ? `${EXT}/a.html` : null);
  });
});
