/** A page that's dangerous is closed at once, and the warning stands in its place (safe-browsing/guard.ts). */
import { EventEmitter } from 'node:events';
import type { PageThreat } from '@chord/core';
import type { NavState } from '@chord/data';
import type { Session, WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { SafeBrowsingGuard } from '../../src/main/safe-browsing/guard';

const BEFORE = 'https://before.test/';
const BAD = 'https://bad.test/';
const NEXT = 'https://next.test/';
const normal = { isPersistent: () => true } as Session;

function setup({ session = normal, tab = true, enabled = true } = {}) {
  const live: Record<string, { threat: PageThreat | null }> = { n1: { threat: null } };
  const kept: { nav: NavState | null } = { nav: null };
  const answers: { url: string; say(unsafe: boolean): Promise<void> }[] = [];
  const deps = {
    state: () => ({ live }),
    dispatch: vi.fn(),
    enabled: () => enabled,
    check: ([url]: string[]) =>
      new Promise((done) =>
        answers.push({
          url: url!,
          say: async (unsafe) => {
            done(unsafe ? { verdict: 'unsafe', kind: 'phishing' } : { verdict: 'safe' });
            await new Promise((r) => setImmediate(r));
          },
        }),
      ),
    isTab: () => tab,
    handOver: vi.fn(),
    warn: vi.fn((_id: string, threat: PageThreat, nav: NavState | null) => {
      live['n1']!.threat = threat;
      kept.nav = nav;
    }),
    wake: vi.fn(),
    before: () => kept.nav,
    sessionOf: () => session,
    closeTab: vi.fn(),
  };
  const guard = new SafeBrowsingGuard(deps as never);
  const page = (entries: string[] = []) => {
    const contents = Object.assign(new EventEmitter(), {
      session,
      gone: false,
      getURL: () => entries.at(-1) ?? '',
      isDestroyed: (): boolean => contents.gone,
      stop: vi.fn(),
      navigationHistory: { getActiveIndex: () => entries.length - 1, getAllEntries: () => entries.map((url) => ({ url, title: `At ${url}` })) },
    });
    const starts = (url: string) => void contents.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false });
    const comes = (url: string) => {
      entries.push(url);
      contents.emit('did-navigate', {}, url);
    };
    guard.attach(contents as unknown as WebContents, 'n1' as never);
    return {
      contents,
      entries,
      starts,
      comes,
      goes: (url: string) => (starts(url), comes(url)),
      redirected: (url: string) => void contents.emit('did-redirect-navigation', { url, isMainFrame: true, isSameDocument: false }),
      frame: (url: string) => void contents.emit('did-start-navigation', { url, isMainFrame: false, isSameDocument: false }),
      frameRedirected: (url: string) => void contents.emit('did-redirect-navigation', { url, isMainFrame: false, isSameDocument: false }),
      frameFails: (url: string) => void contents.emit('did-fail-provisional-load', {}, -105, '', url, false),
      fails: (url: string, code = -105) => void contents.emit('did-fail-provisional-load', {}, code, '', url, true),
    };
  };
  const answer = (url: string, unsafe: boolean) => {
    const at = answers.findIndex((a) => a.url === url);
    expect(at, `${url} was checked`).toBeGreaterThanOrEqual(0);
    return answers.splice(at, 1)[0]!.say(unsafe);
  };
  return { guard, deps, page, answer, answers, live, kept };
}
const warnedOf = (t: ReturnType<typeof setup>) => t.deps.warn.mock.calls.map(([, threat, nav]) => [threat.url, threat.frameUrl, nav?.entries.map((e) => e.url) ?? null]);

describe('a page on the list', () => {
  it('its answer comes before it does: closed at once, with the page before it kept', async () => {
    const t = setup();
    const p = t.page();
    p.goes(BEFORE);
    p.starts(BAD);
    await t.answer(BAD, true);
    expect(warnedOf(t)).toEqual([[BAD, null, [BEFORE]]]);
  });

  it('it came before its answer: the same, and whatever else is said of it counts for nothing', async () => {
    const t = setup();
    const p = t.page();
    p.goes(BEFORE);
    p.goes(BAD);
    p.frame(`${BAD}frame`);
    await t.answer(BAD, true);
    await t.answer(`${BAD}frame`, true);
    p.goes(BAD);
    expect(warnedOf(t)).toEqual([[BAD, null, [BEFORE]]]);
  });

  it('a redirect to it, or from it', async () => {
    for (const [from, to] of [[NEXT, BAD], [BAD, NEXT]] as const) {
      const t = setup();
      const p = t.page([]);
      p.starts(from);
      p.redirected(to);
      p.comes(to);
      await t.answer(BAD, true);
      expect(warnedOf(t)).toEqual([[BAD, null, null]]);
    }
  });

  it('a frame of a page: the warning is about the page, which closes', async () => {
    const t = setup();
    const p = t.page();
    p.goes(BEFORE);
    p.goes(NEXT);
    p.frame(BAD);
    await t.answer(BAD, true);
    expect(warnedOf(t)).toEqual([[NEXT, BAD, [BEFORE]]]);
  });

  it('a frame that’s redirected to it; a frame that doesn’t load is no page that came', async () => {
    const t = setup();
    const p = t.page();
    p.goes(NEXT);
    p.frame(BEFORE);
    p.frameRedirected(BAD);
    p.starts(BEFORE);
    p.frameFails(BEFORE);
    await t.answer(BAD, true);
    expect(warnedOf(t)).toEqual([[NEXT, BAD, null]]);
  });

  it('one you set out for and didn’t wait for isn’t the page that came', async () => {
    const t = setup();
    const p = t.page();
    p.starts(BAD);
    p.starts(NEXT);
    p.comes(NEXT);
    await t.answer(BAD, true);
    expect(t.deps.warn).not.toHaveBeenCalled();
  });

  it('one that comes by another way of writing its address is still the one', async () => {
    const t = setup();
    const p = t.page();
    p.starts(BAD);
    p.comes('https://BAD.test');
    await t.answer(BAD, true);
    expect(t.deps.warn).toHaveBeenCalledOnce();
  });

  it('nothing is checked with Safe Browsing off, nor what isn’t from the web', () => {
    const off = setup({ enabled: false });
    off.page().starts(BAD);
    const t = setup();
    for (const url of ['about:blank', 'file:///a.html', 'chrome-extension://a/b.html']) t.page().starts(url);
    expect([...off.answers, ...t.answers]).toEqual([]);
  });

  it('a safe answer, or one about a page that’s been left, or its frame, does nothing', async () => {
    const t = setup();
    const p = t.page();
    p.goes(BAD);
    p.frame(`${BAD}frame`);
    p.goes(NEXT);
    await t.answer(BAD, true);
    await t.answer(`${BAD}frame`, true);
    await t.answer(NEXT, false);
    expect(t.deps.warn).not.toHaveBeenCalled();
    // But it isn't what Back to safety goes to.
    p.goes(`${BAD}2`);
    await t.answer(`${BAD}2`, true);
    expect(warnedOf(t)).toEqual([[`${BAD}2`, null, [BAD, NEXT]]]);
  });

  it('never gone back to, if it was the page just before', async () => {
    const t = setup();
    const p = t.page();
    p.goes(BEFORE);
    p.goes(BAD);
    p.goes(`${BAD}2`);
    await t.answer(BAD, true);
    await t.answer(`${BAD}2`, true);
    expect(warnedOf(t)).toEqual([[`${BAD}2`, null, [BEFORE]]]);
  });

  it('an error page in its place is a page that came; one that was called off isn’t', async () => {
    for (const code of [-105, -3]) {
      const t = setup();
      const p = t.page();
      p.goes(BEFORE);
      p.frame(BAD);
      p.starts(NEXT);
      p.fails(NEXT, code);
      await t.answer(BAD, true);
      expect(t.deps.warn).toHaveBeenCalledTimes(code === -3 ? 1 : 0);
    }
  });

  it('Peek’s, a mini window’s or a popup’s: handed over, to open as a tab', async () => {
    const t = setup({ tab: false });
    t.page().starts(BAD);
    await t.answer(BAD, true);
    expect(t.deps.handOver).toHaveBeenCalledWith(expect.anything(), 'n1', BAD);
    expect(t.deps.warn).not.toHaveBeenCalled();
  });
});

describe('the pages before it', () => {
  const keptWhen = async (entries: string[], own: string[] = []) => {
    const t = setup();
    const p = t.page(entries);
    p.goes(BAD);
    p.entries.push(...own);
    await t.answer(BAD, true);
    return warnedOf(t)[0]![2];
  };
  it('not its own entries, nor a blank one', async () => {
    expect(await keptWhen([BEFORE, 'about:blank'], [`${BAD}#a`, `${BAD}b`])).toEqual([BEFORE]);
    expect(await keptWhen(['about:blank'])).toBeNull();
    expect(await keptWhen([''])).toBeNull();
  });
  it('a file, by its address', async () => {
    expect(await keptWhen(['file:///a.html'])).toEqual(['file:///a.html']);
  });
  it('with as many entries as Electron keeps, none of its site', async () => {
    expect(await keptWhen([BEFORE], Array.from({ length: 48 }, (_, i) => `${BAD}${i}`))).toEqual([BEFORE]);
    expect(await keptWhen([], Array.from({ length: 49 }, (_, i) => `${BAD}${i}`))).toBeNull();
    // The first of them gone.
    const t = setup();
    const p = t.page(Array.from({ length: 10 }, (_, i) => `${BEFORE}${i}`));
    p.goes(BAD);
    p.entries.push(...Array.from({ length: 45 }, (_, i) => `${BAD}${i}`));
    p.entries.splice(0, 6);
    await t.answer(BAD, true);
    expect(warnedOf(t)[0]![2]).toEqual([6, 7, 8, 9].map((i) => `${BEFORE}${i}`));
    // One that hasn't come has none of its own.
    const u = setup();
    const q = u.page(Array.from({ length: 50 }, (_, i) => `${BEFORE}${i}`));
    q.starts(BAD);
    await u.answer(BAD, true);
    expect(warnedOf(u)[0]![2]).toHaveLength(50);
  });
});

describe('your answer', () => {
  it('Back to safety: the page before it, or the tab closes when there’s none; nothing without a warning', async () => {
    for (const before of [true, false]) {
      const t = setup();
      const p = t.page();
      t.guard.back('n1' as never);
      expect([t.deps.wake, t.deps.closeTab].map((f) => f.mock.calls.length)).toEqual([0, 0]);
      if (before) p.goes(BEFORE);
      p.starts(BAD);
      await t.answer(BAD, true);
      t.guard.back('n1' as never);
      expect([t.deps.wake, t.deps.closeTab].map((f) => f.mock.calls.length)).toEqual(before ? [1, 0] : [0, 1]);
    }
  });

  it.each([
    ['every window', normal],
    ['only its own, in a private one', { isPersistent: () => false } as Session],
  ])('Visit anyway: the address opens, and its site isn’t checked again in %s', async (_where, session) => {
    const t = setup({ session });
    t.guard.proceed('n1' as never);
    expect(t.deps.dispatch).not.toHaveBeenCalled();
    t.page().starts(BAD);
    await t.answer(BAD, true);
    t.guard.proceed('n1' as never);
    expect(t.deps.dispatch).toHaveBeenCalledWith({ t: 'tab.navigate', nodeId: 'n1', url: BAD });
    t.page().goes(`${BAD}more`);
    expect(t.answers).toEqual([]);
    const other = Object.assign(new EventEmitter(), { session: { isPersistent: () => true }, isDestroyed: () => false });
    t.guard.attach(other as never, 'n2' as never);
    other.emit('did-start-navigation', { url: BAD, isMainFrame: true, isSameDocument: false });
    expect(t.answers.length).toBe(session === normal ? 0 : 1);
  });
});

describe('Visit anyway for a page with a frame that’s on the list', () => {
  it('it’s the frame’s site that isn’t checked again', async () => {
    const t = setup();
    const p = t.page();
    p.goes(NEXT);
    p.frame(BAD);
    await t.answer(BAD, true);
    t.guard.proceed('n1' as never);
    t.answers.length = 0;
    const q = t.page();
    q.goes(NEXT);
    q.frame(BAD);
    expect(t.answers.map((a) => a.url)).toEqual([NEXT]);
  });
});

describe('a page you asked for that waits for its session (#323)', () => {
  it('the one on its way stops, and its answer doesn’t stop yours', async () => {
    const t = setup();
    const p = t.page();
    p.goes(BEFORE);
    t.guard.navigationQueued(p.contents as never);
    expect(p.contents.stop).not.toHaveBeenCalled();
    p.starts(BAD);
    t.guard.navigationQueued(p.contents as never);
    expect(p.contents.stop).toHaveBeenCalledOnce();
    await t.answer(BAD, true);
    expect(t.deps.warn).not.toHaveBeenCalled();
  });
});
