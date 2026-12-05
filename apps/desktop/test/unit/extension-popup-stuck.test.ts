/** The toolbar's extension popup when its extension may be stuck (#836): asked for again once it isn't, and nothing that says it came when it didn't. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakeContents, FakeView } from './fake-view';

/** Each load of the popup's, to refuse. */
const loads = vi.hoisted(() => [] as { refuse(): void }[]);
vi.mock('electron', async () => {
  const { FakeView: View } = await import('./fake-view');
  return {
    BaseWindow: { getFocusedWindow: () => null },
    webContents: { getFocusedWebContents: () => null },
    WebContentsView: class extends View {
      constructor(options?: ConstructorParameters<typeof View>[0]) {
        super(options);
        this.page.loadURL.mockImplementation(() => new Promise((_resolve, reject) => loads.push({ refuse: () => reject(new Error('ERR_FAILED')) })));
      }
    },
  };
});

const { ExtensionPopup } = await import('../../src/main/extensions/popup');

function open({ proxyReady, endedBefore = false }: { proxyReady?: () => Promise<void> | null; endedBefore?: boolean } = {}) {
  let free: (was: boolean) => void = () => undefined;
  let came: () => boolean = () => false;
  let ended = endedBefore;
  const stillStuck = vi.fn();
  const host = { shell: undefined, showFloating: vi.fn(), hideFloating: vi.fn(), releaseFloating: vi.fn(), window: { isDestroyed: () => false, isFocused: () => true }, frameBounds: { x: 0, y: 0, width: 800, height: 600 } };
  const popup = new ExtensionPopup(host as never, {
    extensionId: 'x',
    session: {} as never,
    url: 'chrome-extension://x/popup.html',
    anchor: null,
    openTab: vi.fn(),
    made: vi.fn(),
    cardHasKeys: () => false,
    onClosed: vi.fn(),
    proxyReady,
    freeIfStuck: (c) => ((came = c), new Promise((resolve) => (free = resolve))),
    wasEnded: () => ended,
    stillStuck,
  });
  const page = (popup.view as unknown as FakeView).page as FakeContents;
  return { popup, page, stillStuck, came: () => came(), free: (was: boolean) => free(was), end: () => void (ended = true) };
}
const tick = () => vi.advanceTimersByTimeAsync(1);

beforeEach(() => {
  loads.length = 0;
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('its first page', () => {
  it('has come once it’s there, and not before', () => {
    const t = open();
    expect(t.came()).toBe(false);
    t.page.emit('did-navigate');
    expect(t.came()).toBe(true);
  });

  it('refused by a healthy extension: closed at once, and the look is over', async () => {
    const t = open();
    loads[0]!.refuse();
    await tick();
    expect(t.popup.isClosed).toBe(true);
    expect(t.came()).toBe(true);
  });

  it('closed by you, which refuses it too: it hasn’t come, so the extension is got going all the same', async () => {
    const t = open();
    t.popup.close();
    loads[0]!.refuse();
    await tick();
    expect(t.came()).toBe(false);
    t.end();
    t.free(true);
    await tick();
    expect(loads).toHaveLength(1);
  });

  it.each([
    ['refused as its process is ended, then said not to be free', true],
    ['said not to be free, then refused', false],
  ])('%s: closed', async (_how, refusedFirst) => {
    const t = open();
    t.end();
    if (refusedFirst) loads[0]!.refuse();
    else t.free(false);
    await tick();
    expect(t.popup.isClosed).toBe(false);
    if (refusedFirst) t.free(false);
    else loads[0]!.refuse();
    await tick();
    expect(t.popup.isClosed).toBe(true);
  });
});

it('a popup that came by itself while another’s look was still going isn’t loaded again', async () => {
  const t = open();
  t.end();
  t.page.emit('did-navigate');
  t.free(true);
  await tick();
  expect(loads).toHaveLength(1);
  expect(t.popup.isClosed).toBe(false);
});

describe('its second, once the extension isn’t stuck any more', () => {
  async function again(options?: Parameters<typeof open>[0]) {
    const t = open(options);
    t.end();
    t.free(true);
    await tick();
    return t;
  }

  it('is asked for, though the first is refused only then', async () => {
    const t = await again();
    expect(loads).toHaveLength(2);
    loads[0]!.refuse();
    await tick();
    expect(t.popup.isClosed).toBe(false);
    await vi.advanceTimersByTimeAsync(10_200);
    expect(t.stillStuck).toHaveBeenCalledOnce();
    expect(t.popup.isClosed).toBe(true);
  });

  it('waits for its session as the first does', async () => {
    let ready: () => void = () => undefined;
    let wait: Promise<void> | null = null;
    const t = open({ proxyReady: () => wait });
    wait = new Promise<void>((resolve) => (ready = () => ((wait = null), resolve())));
    t.end();
    t.free(true);
    await tick();
    expect(loads).toHaveLength(1);
    ready();
    await tick();
    expect(loads).toHaveLength(2);
  });

  it('comes: no note, and nothing left to wait for', async () => {
    const t = await again();
    t.page.emit('did-navigate');
    await vi.advanceTimersByTimeAsync(200);
    expect(vi.getTimerCount()).toBe(0);
    expect(t.stillStuck).not.toHaveBeenCalled();
    expect(t.popup.isClosed).toBe(false);
  });

  it('refused: closed, with no note', async () => {
    const t = await again();
    loads[1]!.refuse();
    await tick();
    expect(t.popup.isClosed).toBe(true);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(t.stillStuck).not.toHaveBeenCalled();
  });

  it('closed by you: no note, and nothing left to wait for', async () => {
    const t = await again();
    t.popup.close();
    await vi.advanceTimersByTimeAsync(200);
    expect(vi.getTimerCount()).toBe(0);
    expect(t.stillStuck).not.toHaveBeenCalled();
  });
});

describe('one whose process was ended before', () => {
  it('and that doesn’t come is closed, with the note', async () => {
    const t = open();
    t.end();
    t.free(false);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(t.popup.isClosed).toBe(false);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(t.popup.isClosed).toBe(true);
    expect(t.stillStuck).toHaveBeenCalledOnce();
  });

  it('a healthy one, only slow, is left to come', async () => {
    const t = open();
    t.free(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.popup.isClosed).toBe(false);
    expect(t.stillStuck).not.toHaveBeenCalled();
  });

  it('on a computer that gives Chord no time: said after six starved waits all the same', async () => {
    const t = open();
    t.end();
    t.free(false);
    const now = Date.now;
    let clock = now();
    // Each step of 0.1 s takes a second.
    vi.spyOn(Date, 'now').mockImplementation(() => (clock += 1_000));
    try {
      await vi.advanceTimersByTimeAsync(20_000);
    } finally {
      vi.mocked(Date.now).mockRestore();
    }
    expect(t.popup.isClosed).toBe(true);
    expect(t.stillStuck).toHaveBeenCalledOnce();
  });

  it('after a long sleep: waits its 10 s again, and isn’t said at once', async () => {
    const t = open();
    t.end();
    t.free(false);
    await vi.advanceTimersByTimeAsync(3_000);
    const spy = vi.spyOn(Date, 'now');
    let jump = 2 * 60 * 60_000;
    spy.mockImplementation(() => Date.prototype.getTime.call(new Date()) + jump);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.popup.isClosed).toBe(false);
    spy.mockRestore();
    jump = 0;
    await vi.advanceTimersByTimeAsync(11_000);
    expect(t.stillStuck).toHaveBeenCalledOnce();
  });

  it('its process was told to end, and its page refused, with nothing after: closed with the note', async () => {
    const t = open();
    t.end();
    loads[0]!.refuse();
    await tick();
    t.free(false);
    await tick();
    expect(t.popup.isClosed).toBe(true);
    expect(t.stillStuck).toHaveBeenCalledOnce();
  });

  it.each([
    ['refused first', true],
    ['said not to be free first', false],
  ])('ended at an earlier press, and its page refused now (%s): closed, with no note either way', async (_order, refusedFirst) => {
    const next = open({ endedBefore: true });
    if (refusedFirst) loads[0]!.refuse();
    else next.free(false);
    await tick();
    if (refusedFirst) next.free(false);
    else loads[0]!.refuse();
    await tick();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(next.popup.isClosed).toBe(true);
    expect(next.stillStuck).not.toHaveBeenCalled();
  });

  it.each([
    ['refused first', true],
    ['said not to be free first', false],
  ])('ended at this press, nothing after, and its page refused (%s): closed with the note either way', async (_order, refusedFirst) => {
    const t = open();
    t.end();
    if (refusedFirst) loads[0]!.refuse();
    else t.free(false);
    await tick();
    if (refusedFirst) t.free(false);
    else loads[0]!.refuse();
    await tick();
    expect(t.popup.isClosed).toBe(true);
    expect(t.stillStuck).toHaveBeenCalledOnce();
  });
});
