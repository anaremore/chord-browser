/** Which page an answer is about (main/safe-browsing/guard.ts): loads that overtake one another, redirects, and what pages write themselves. */
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { SafeBrowsingGuard } from '../../src/main/safe-browsing/guard';

const BAD = 'https://bad.test/';
const ONE = 'https://one.test/';
function setup() {
  const warn = vi.fn();
  const loading = { now: false };
  const openers = new Map<object, object>();
  /** The answer, once it's said; from then on it's there at once. */
  let known = false;
  const waiting: (() => void)[] = [];
  const unsafe = { verdict: 'unsafe', kind: 'phishing' };
  const tick = () => new Promise<void>((r) => setImmediate(r));
  const say = async () => {
    known = true;
    for (const go of waiting.splice(0)) go();
    await tick();
  };
  const guard = new SafeBrowsingGuard({
    state: () => ({ live: {} }),
    enabled: () => true,
    check: async ([url]: string[]) => {
      if (url !== BAD && url !== 'https://BAD.test') return { verdict: 'safe' };
      if (!known) await new Promise<void>((go) => waiting.push(go));
      return unsafe;
    },
    isTab: () => true,
    madeBy: (c: object) => openers.get(c),
    pageOf: (frame: { page: object }) => frame.page,
    warn,
  } as never);
  const page = (id: string, maker?: WebContents) => {
    const entries: string[] = [];
    const c = Object.assign(new EventEmitter(), {
      session: { isPersistent: () => true },
      isDestroyed: () => false,
      getURL: () => entries.at(-1) ?? '',
      stop: vi.fn(),
      isLoading: () => loading.now,
      navigationHistory: { getActiveIndex: () => entries.length - 1, getAllEntries: () => entries.map((url) => ({ url, title: '' })) },
    });
    if (maker) openers.set(c, maker);
    guard.attach(c as unknown as WebContents, id as never);
    return {
      c,
      entries,
      starts: (to: string, byPage: boolean | object = false) => void c.emit('did-start-navigation', { url: to, isMainFrame: true, isSameDocument: false, ...(byPage ? { initiator: { page: byPage === true ? c : byPage } } : {}) }),
      redirected: (to: string) => void c.emit('did-redirect-navigation', { url: to, isMainFrame: true, isSameDocument: false }),
      stops: () => void c.emit('did-stop-loading'),
      calledOff: (to: string) => void c.emit('did-fail-provisional-load', {}, -3, '', to, true),
      comes: (to: string) => (entries.push(to), void c.emit('did-navigate', {}, to)),
    };
  };
  const first = page('n1');
  return { guard, warn, loading, say, tick, another: () => page('n2', first.c as unknown as WebContents), ...first };
}

it.each(['before it came', 'after'])('it comes once another has been set out for; its answer is there %s', async (when) => {
  const t = setup();
  t.starts(BAD);
  t.starts(ONE);
  if (when === 'before it came') await t.say();
  expect(t.warn).not.toHaveBeenCalled();
  t.comes(BAD);
  if (when === 'after') await t.say();
  await t.tick();
  expect(t.warn).toHaveBeenCalledOnce();
});

it('it comes after one that two were set out for', async () => {
  const t = setup();
  for (const url of [ONE, BAD, ONE]) t.starts(url);
  await t.say();
  t.comes(ONE);
  expect(t.warn).not.toHaveBeenCalled();
  t.comes(BAD);
  await t.tick();
  expect(t.warn).toHaveBeenCalledOnce();
});

it('its address is written another way as it comes, and another has been set out for', async () => {
  const t = setup();
  t.starts(BAD);
  t.starts(ONE);
  t.comes('https://BAD.test');
  await t.say();
  expect(t.warn).toHaveBeenCalledOnce();
});

it('you asked for another that waits: it comes all the same', async () => {
  const t = setup();
  t.starts(BAD);
  t.guard.navigationQueued(t.c as never);
  await t.say();
  expect(t.warn).not.toHaveBeenCalled();
  t.comes(BAD);
  await t.tick();
  expect(t.warn).toHaveBeenCalledOnce();
});

const BLOB = 'blob:https://bad.test/1';
it.each([BLOB, 'about:blank', 'data:text/html,x'])('it goes on to %s of its own: still that page, and what was before it is', async (own) => {
  const t = setup();
  t.entries.push('https://before.test/');
  t.starts(BAD);
  t.comes(BAD);
  t.starts(own, true);
  t.comes(own);
  await t.say();
  expect(t.warn).toHaveBeenCalledOnce();
  expect((t.warn.mock.calls[0] as [string, { url: string }, { entries: { url: string }[] }]).slice(1)).toMatchObject([{ url: BAD }, { entries: [{ url: 'https://before.test/' }] }]);
});

it('you leave it for a blank page, or one of Chord’s: no warning', async () => {
  for (const to of ['about:blank', 'chord://archive/', 'file:///a.html']) {
    const t = setup();
    t.starts(BAD);
    t.comes(BAD);
    t.starts(to);
    t.comes(to);
    await t.say();
    expect(t.warn).not.toHaveBeenCalled();
  }
});

it('a page it opened, with what it wrote in it, goes with it; also if it left meanwhile; not one that has fetched a page since', async () => {
  for (const how of ['blank', 'blob', 'left', 'fetched', 'made first'] as const) {
    const t = setup();
    if (how !== 'made first') {
      t.starts(BAD);
      t.comes(BAD);
    }
    const made = t.another();
    await t.tick();
    if (how === 'blob') {
      made.starts(BLOB, true);
      made.comes(BLOB);
    }
    if (how === 'fetched') {
      made.starts(ONE);
      made.comes(ONE);
    }
    if (how === 'left') {
      t.starts(ONE);
      t.comes(ONE);
    }
    if (how === 'made first') {
      t.starts(BAD);
      t.comes(BAD);
    }
    await t.say();
    expect(t.warn.mock.calls.map(([id]) => id).sort(), how).toEqual({ blank: ['n1', 'n2'], blob: ['n1', 'n2'], left: ['n2'], fetched: ['n1'], 'made first': ['n1'] }[how]);
  }
});

it('a flagged frame in it: the page it opened goes too', async () => {
  const t = setup();
  t.starts(ONE);
  t.comes(ONE);
  t.another();
  t.c.emit('did-start-navigation', { url: BAD, isMainFrame: false, isSameDocument: false });
  await t.say();
  expect(t.warn.mock.calls.map(([id]) => id).sort()).toEqual(['n1', 'n2']);
});

it('a blank page with a flagged frame, written by nobody that was checked', async () => {
  const t = setup();
  t.c.emit('did-start-navigation', { url: BAD, isMainFrame: false, isSameDocument: false });
  await t.say();
  expect(t.warn).toHaveBeenCalledExactlyOnceWith('n1', { kind: 'phishing', url: BAD, frameUrl: BAD }, null);
});

const LAND = 'https://land.test/';
it('it goes on to another address once another has been set out for, or has come (Neon’s B1)', async () => {
  for (const come of [false, true]) {
    const t = setup();
    t.starts(BAD);
    t.starts(ONE);
    if (come) t.comes(ONE);
    t.redirected(LAND);
    t.comes(LAND);
    await t.say();
    expect(t.warn).toHaveBeenCalledOnce();
  }
});

it('it comes after a later one has come, or failed (Neon’s B2)', async () => {
  for (const fails of [false, true]) {
    const t = setup();
    t.starts(BAD);
    t.starts(ONE);
    if (fails) t.calledOff(ONE);
    else t.comes(ONE);
    t.comes(BAD);
    await t.say();
    expect(t.warn).toHaveBeenCalledOnce();
  }
});

it('once everything has come, what was on the way before counts for nothing', async () => {
  const t = setup();
  t.starts(BAD);
  t.starts(ONE);
  t.comes(ONE);
  t.stops();
  t.starts(LAND);
  t.redirected('https://land.test/on');
  t.comes('https://land.test/on');
  await t.say();
  expect(t.warn).not.toHaveBeenCalled();
});

it('in the middle of a chain: the one it lands on is closed, though it’s fine itself', async () => {
  const t = setup();
  t.starts(ONE);
  t.redirected(BAD);
  t.redirected(LAND);
  t.comes(LAND);
  await t.say();
  // None before it: not the page that came by it.
  expect(t.warn).toHaveBeenCalledExactlyOnceWith('n1', { kind: 'phishing', url: BAD, frameUrl: null }, null);
});

it('a chain that was called off counts for nothing once all is quiet, and not before', async () => {
  for (const quiet of [true, false]) {
    const t = setup();
    t.starts(BAD);
    t.redirected(LAND);
    t.calledOff(LAND);
    t.loading.now = !quiet;
    t.stops();
    t.starts(ONE);
    t.redirected('https://land.test/2');
    t.comes('https://land.test/2');
    await t.say();
    expect(t.warn).toHaveBeenCalledTimes(quiet ? 0 : 1);
  }
});

it('you leave it, by an address that goes on to another: that one is fine', async () => {
  const t = setup();
  t.starts(BAD);
  t.comes(BAD);
  t.starts(ONE);
  t.redirected(LAND);
  t.comes(LAND);
  await t.say();
  expect(t.warn).not.toHaveBeenCalled();
});

it('one comes, and the next is on its way: that one is closed before it’s there', async () => {
  const t = setup();
  t.starts(ONE);
  t.starts(BAD);
  t.comes(ONE);
  await t.say();
  expect(t.warn).toHaveBeenCalledExactlyOnceWith('n1', { kind: 'phishing', url: BAD, frameUrl: null }, { entries: [{ url: ONE, title: '' }], index: 0 });
});

it('one it opens as it’s closing goes too, once it’s made', async () => {
  const t = setup();
  t.starts(BAD);
  t.comes(BAD);
  await t.say();
  expect(t.warn).toHaveBeenCalledOnce();
  t.another();
  expect(t.warn).toHaveBeenCalledOnce();
  await t.tick();
  expect(t.warn.mock.calls.map(([id]) => id)).toEqual(['n1', 'n2']);
});

it('one it opened has fetched a page, and is sent to a blank one, or one of its own, to write in', async () => {
  for (const own of [BLOB, 'about:blank'])
    for (const said of [false, true]) {
      const t = setup();
      t.starts(BAD);
      t.comes(BAD);
      const made = t.another();
      made.starts(ONE);
      made.comes(ONE);
      if (said) await t.say();
      expect(t.warn.mock.calls.map(([id]) => id)).toEqual(said ? ['n1'] : []);
      made.starts(own, t.c);
      made.comes(own);
      if (!said) await t.say();
      expect(t.warn.mock.calls.map(([id]) => id).sort()).toEqual(['n1', 'n2']);
    }
});

it('two of one address, one of them called off: the other went on from there', async () => {
  const t = setup();
  t.starts(BAD);
  t.starts(BAD);
  t.calledOff(BAD);
  t.redirected(LAND);
  t.comes(LAND);
  await t.say();
  expect(t.warn).toHaveBeenCalledOnce();
});

it('its own entries, with the list full, and it on a blank page of its own', async () => {
  const t = setup();
  t.entries.push('https://before.test/');
  t.starts(BAD);
  t.comes(BAD);
  for (let i = 0; i < 47; i++) t.entries.push(`${BAD}${i}`);
  t.starts('about:blank', true);
  t.comes('about:blank');
  await t.say();
  expect((t.warn.mock.calls[0] as [string, object, { entries: { url: string }[] }])[2].entries.map((e) => e.url)).toEqual(['https://before.test/']);
});

describe('who sent it there is whose it is', () => {
  const other = (t: ReturnType<typeof setup>) => t.another();
  const ids = (t: ReturnType<typeof setup>) => t.warn.mock.calls.map(([id]) => id as string).sort();

  it('a page it opened that it can’t reach, with content of its own', async () => {
    const t = setup();
    t.starts(BAD);
    t.comes(BAD);
    const made = other(t);
    made.starts(BLOB, t.c);
    made.comes(BLOB);
    await t.say();
    expect(ids(t)).toEqual(['n1', 'n2']);
  });

  it('a page it opened is on another site by now, and writes content itself: not its', async () => {
    for (const own of ['blob:https://one.test/1', 'about:blank']) {
      const t = setup();
      t.starts(BAD);
      t.comes(BAD);
      const made = other(t);
      made.starts(ONE);
      made.comes(ONE);
      await t.say();
      made.starts(own, true);
      made.comes(own);
      await t.tick();
      expect(ids(t)).toEqual(['n1']);
    }
  });

  it('a flagged frame in what it opened: that one goes, and not the page that opened it', async () => {
    const t = setup();
    t.starts(ONE);
    t.comes(ONE);
    const made = other(t);
    made.c.emit('did-start-navigation', { url: BAD, isMainFrame: false, isSameDocument: false });
    await t.say();
    expect(ids(t)).toEqual(['n2']);
  });

  it('it sends the page that opened it to content of its own', async () => {
    const t = setup();
    t.entries.push('https://before.test/');
    t.starts(ONE);
    t.comes(ONE);
    const made = other(t);
    made.starts(BAD);
    made.comes(BAD);
    t.starts(BLOB, made.c);
    t.comes(BLOB);
    await t.say();
    expect(ids(t)).toEqual(['n1', 'n2']);
    // It was on a page that's fine: that's what's before it.
    expect((t.warn.mock.calls.find(([id]) => id === 'n1') as [string, object, { entries: { url: string }[] }])[2].entries.map((e) => e.url)).toEqual(['https://before.test/', ONE]);
  });
});

it('two of one address, one of them called off: the other is closed before it’s there', async () => {
  const t = setup();
  t.starts(BAD);
  t.starts(BAD);
  t.calledOff(BAD);
  await t.say();
  expect(t.warn).toHaveBeenCalledOnce();
});

it('written content that nobody is named for, or that nobody heard set out, is the page’s that was there', async () => {
  for (const [own, heard] of [[BLOB, true], ['about:blank', false]] as const) {
    const t = setup();
    t.starts(BAD);
    t.comes(BAD);
    const made = t.another();
    if (heard) made.starts(own);
    made.comes(own);
    await t.say();
    expect(t.warn.mock.calls.map(([id]) => id).sort()).toEqual(['n1', 'n2']);
  }
});

it('who sent it there is gone by then: what its maker wrote is its maker’s, and nobody else’s', async () => {
  for (const how of ['blank, fresh', 'written, after a page', 'written by another site, after a page', 'blank, after a page'] as const) {
    const t = setup();
    t.starts(BAD);
    t.comes(BAD);
    const made = t.another();
    if (how !== 'blank, fresh') {
      made.starts(ONE);
      made.comes(ONE);
    }
    const url = how.startsWith('blank') ? 'about:blank' : how.includes('another') ? 'blob:https://one.test/1' : BLOB;
    made.starts(url);
    made.comes(url);
    await t.say();
    expect(t.warn.mock.calls.map(([id]) => id).sort(), how).toEqual(how === 'blank, fresh' || how === 'written, after a page' ? ['n1', 'n2'] : ['n1']);
  }
});

it('a flagged frame, and its page has left: what that page opened goes, and the page it left for doesn’t', async () => {
  const t = setup();
  t.starts(ONE);
  t.comes(ONE);
  t.another();
  t.c.emit('did-start-navigation', { url: BAD, isMainFrame: false, isSameDocument: false });
  t.starts('https://two.test/');
  t.comes('https://two.test/');
  await t.say();
  expect(t.warn.mock.calls.map(([id]) => id)).toEqual(['n2']);
});

it('it led to another address, which comes written another way', async () => {
  const t = setup();
  t.starts(BAD);
  t.redirected(LAND);
  t.comes('https://elsewhere.test/');
  await t.say();
  expect(t.warn).toHaveBeenCalledOnce();
});

it('it led to a page of the site that opened it: asked about as any, not its opener’s', async () => {
  const t = setup();
  t.starts(ONE);
  t.comes(ONE);
  const made = t.another();
  made.starts(BAD);
  made.redirected(`${ONE}2`);
  made.comes(`${ONE}2`);
  await t.say();
  expect(t.warn.mock.calls.map(([id]) => id)).toEqual(['n2']);
});

it('written content with nobody named, in a page that nobody opened: that page’s', async () => {
  const t = setup();
  t.starts(BAD);
  t.comes(BAD);
  t.starts(BLOB);
  t.comes(BLOB);
  await t.say();
  expect(t.warn).toHaveBeenCalledOnce();
});

it('a page opened by one of the same site writes itself, and is loaded again, or gone back to: still itself, not its opener’s', async () => {
  const [own, next] = ['blob:https://land.test/1', 'blob:https://land.test/2'];
  for (const again of [[own], [next, own]]) {
    const t = setup();
    t.starts(`${LAND}home`);
    t.comes(`${LAND}home`);
    const made = t.another();
    made.starts(BAD);
    made.redirected(LAND);
    made.comes(LAND);
    made.stops();
    made.starts(own, true);
    made.comes(own);
    made.stops();
    // Nobody is named for the last one: you did it, or its history.
    for (const url of again) {
      made.starts(url, url === next);
      made.comes(url);
      made.stops();
    }
    await t.say();
    expect(t.warn.mock.calls.map(([id]) => id), again.join()).toEqual(['n2']);
  }
});

describe('one address, led to and set out for as well', () => {
  it.each(['is called off', 'comes too'])('the second %s: what the first came by counts', async (second) => {
    const t = setup();
    t.starts(BAD);
    t.redirected(LAND);
    t.starts(LAND);
    if (second === 'is called off') t.calledOff(LAND);
    t.comes(LAND);
    if (second === 'comes too') t.comes(LAND);
    await t.say();
    expect(t.warn).toHaveBeenCalledOnce();
  });

  it('the one that was led to is called off before the other sets out: nothing counts but the address itself', async () => {
    const t = setup();
    t.starts(BAD);
    t.redirected(LAND);
    t.calledOff(LAND);
    t.starts(LAND);
    t.comes(LAND);
    await t.say();
    expect(t.warn).not.toHaveBeenCalled();
  });
});
