// #633: a frame's close waits on main only while the assistant's lease holds its page, after the page's own listeners.
import { describe, expect, it } from 'vitest';
import { installUnloadWait } from '../../src/preload/unload-wait';

/**
 * A window: Node's EventTarget, counting what's added to it. `unload`: whether the page's policy lets unload run (Electron
 * 45; 46's websites: not). `visibility`: the document's as it closes. The browser's own events are trusted (`go`, `fire`);
 * one the page makes and dispatches itself isn't (`forge`).
 */
function frame({ unload = true, visibility = 'visible', policy = true }: { unload?: boolean; visibility?: 'visible' | 'hidden'; policy?: boolean } = {}) {
  const target = new EventTarget();
  const added: string[] = [];
  const win = {
    addEventListener(type: string, listener: (event: { persisted?: boolean; isTrusted?: boolean }) => void, options: boolean | { capture?: boolean; once?: boolean }) {
      added.push(type);
      target.addEventListener(type, listener as (event: Event) => void, options);
    },
    document: policy ? { visibilityState: visibility, featurePolicy: { allowsFeature: (feature: string) => feature !== 'unload' || unload } } : { visibilityState: visibility },
  };
  const order: string[] = [];
  let tell: (up: boolean) => void = () => undefined;
  const page = (type: string, what: string) => target.addEventListener(type, () => void order.push(what));
  const event = (type: string, trusted: boolean, init: { persisted?: boolean } = {}) => {
    const ev = Object.assign(new Event(type, { bubbles: true }), init);
    Object.defineProperty(ev, 'isTrusted', { value: trusted });
    return ev;
  };
  const fire = (type: string, init: { persisted?: boolean } = {}) => target.dispatchEvent(event(type, true, init));
  const forge = (type: string, init: { persisted?: boolean } = {}) => target.dispatchEvent(event(type, false, init));
  installUnloadWait(
    win,
    (listener) => (tell = listener),
    () => void order.push('ask'),
    (add) => add(),
  );
  // As the page goes, Chromium's order: pagehide, visibilitychange (a visible page's), then unload (where the policy lets it).
  const go = () => {
    fire('pagehide');
    if (visibility === 'visible') fire('visibilitychange');
    if (unload) fire('unload');
  };
  return { added, order, page, go, fire, forge, target, tell: (up: boolean) => tell(up) };
}

describe('a frame’s unload, while its page is held', () => {
  it('outside a lease: nothing is added to the frame, and it never asks (no synchronous IPC)', () => {
    const f = frame();
    f.page('unload', 'page');
    f.go();
    f.go();
    expect([f.added, f.order]).toEqual([[], ['page', 'page']]);
  });

  it('held: asks once as it goes, after the page’s own pagehide and unload listeners', () => {
    const f = frame();
    f.page('pagehide', 'page pagehide');
    f.page('unload', 'page unload');
    f.tell(true);
    f.go();
    expect(f.order).toEqual(['page pagehide', 'page unload', 'ask']);
  });

  it('let go of before it goes: no ask; told again: asks; its listener is added once however often it’s told', () => {
    const f = frame();
    f.tell(true);
    f.tell(false);
    f.go();
    expect(f.order).toEqual([]);
    f.tell(true);
    f.tell(true);
    f.go();
    expect([f.order, f.added.filter((t) => t === 'pagehide').length]).toEqual([['ask'], 1]);
  });

  it('let go of between its pagehide and its unload: no ask', () => {
    const f = frame();
    f.tell(true);
    f.fire('pagehide');
    f.tell(false);
    f.fire('unload');
    expect(f.order).toEqual([]);
  });

  it('kept for the back/forward cache (pagehide persisted): no ask, nothing added for its close', () => {
    const f = frame();
    f.tell(true);
    const before = f.added.length;
    f.fire('pagehide', { persisted: true });
    f.fire('visibilitychange');
    f.fire('unload');
    expect([f.order, f.added.length - before]).toEqual([[], 0]);
  });

  // #220: Chromium 160 (Electron 46) runs no unload on websites, in the page's world or this one; visibilitychange is then
  // the last event a closing visible page gets. Where unload runs, it's the last, after the page's own unload senders.
  it.each([
    { name: 'unload runs (Electron 45, file: pages): asks once, at unload, after the page’s unload', unload: true, visibility: 'visible', order: ['page pagehide', 'page visibilitychange', 'page unload', 'ask'], added: ['pagehide', 'unload'] },
    { name: 'unload runs, the page already hidden: asks once, at unload', unload: true, visibility: 'hidden', order: ['page pagehide', 'page unload', 'ask'], added: ['pagehide', 'unload'] },
    // No unload listener where the policy forbids it: adding one would report a Permissions Policy violation on Chromium 160.
    { name: 'no unload (Electron 46’s websites), visible: asks once, at visibilitychange, after the page’s', unload: false, visibility: 'visible', order: ['page pagehide', 'page visibilitychange', 'ask'], added: ['pagehide', 'visibilitychange'] },
    { name: 'no unload, the page already hidden: no event comes after pagehide, so no ask (a stated limit)', unload: false, visibility: 'hidden', order: ['page pagehide'], added: ['pagehide'] },
  ] as const)('$name', ({ unload, visibility, order, added }) => {
    const f = frame({ unload, visibility });
    f.page('pagehide', 'page pagehide');
    f.page('visibilitychange', 'page visibilitychange');
    f.page('unload', 'page unload');
    f.tell(true);
    f.go();
    expect([f.order, f.added]).toEqual([order, added]);
  });

  // The ask's listeners run before a page's own bubble listeners for its pagehide, so a page could dispatch its own
  // visibilitychange or unload there. That's not the page going: it neither asks early nor uses up the real one's ask.
  it.each([
    { name: 'unload runs', unload: true, last: 'unload' },
    { name: 'no unload', unload: false, last: 'visibilitychange' },
  ] as const)('$name: a page’s own events (untrusted) don’t ask; the real one does, after the page’s', ({ unload, last }) => {
    const f = frame({ unload });
    f.page(last, 'page send');
    f.target.addEventListener('pagehide', () => {
      f.forge('visibilitychange');
      f.forge('unload');
    });
    f.tell(true);
    f.forge('pagehide');
    f.forge(last);
    expect(f.order).toEqual(['page send', 'page send']);
    f.order.length = 0;
    f.go();
    expect(f.order).toEqual(['page send', 'page send', 'ask']);
  });

  it('no unload: let go of between its pagehide and its visibilitychange: no ask', () => {
    const f = frame({ unload: false });
    f.tell(true);
    f.fire('pagehide');
    f.tell(false);
    f.fire('visibilitychange');
    expect(f.order).toEqual([]);
  });

  it('document without featurePolicy falls back to waiting at unload (runbook guards featurePolicy removal)', () => {
    const f = frame({ policy: false });
    f.page('unload', 'page unload');
    f.tell(true);
    f.go();
    expect([f.order, f.added]).toEqual([['page unload', 'ask'], ['pagehide', 'unload']]);
  });
});
