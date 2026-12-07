// #633: a frame's unload waits on main only while the assistant's lease holds its page, after the page's own listeners.
import { describe, expect, it } from 'vitest';
import { installUnloadWait } from '../../src/preload/unload-wait';

/** A window: Node's EventTarget, counting what's added to it. */
function frame() {
  const target = new EventTarget();
  const added: string[] = [];
  const win = {
    addEventListener(type: string, listener: () => void, options: boolean | { capture?: boolean; once?: boolean }) {
      added.push(type);
      target.addEventListener(type, listener, options);
    },
  };
  const order: string[] = [];
  let tell: (up: boolean) => void = () => undefined;
  const page = (type: string, what: string) => target.addEventListener(type, () => void order.push(what));
  installUnloadWait(
    win,
    (listener) => (tell = listener),
    () => void order.push('ask'),
    (add) => add(),
  );
  // As the page goes: pagehide, then unload.
  const go = () => {
    target.dispatchEvent(new Event('pagehide'));
    target.dispatchEvent(new Event('unload'));
  };
  const fire = (type: string) => target.dispatchEvent(new Event(type));
  return { added, order, page, go, fire, tell: (up: boolean) => tell(up) };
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
});
