/**
 * main/page-dialogs.ts' parts that need no page: who a card names, the page's words as plain text, and Chord's own alert
 * known by its token. Its queue, whatever the order of things, is page-dialogs.sim.test.ts'; the real thing is
 * page-dialogs.spec.ts.
 */
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { isReleaseAlert, releaseToken } from '../../src/main/dialog-release';
import { askerOf, askingSite, LOOK_MS, MESSAGE_MAX, SUGGESTED_MAX, PageDialogs, QUIET_BURST, QUIET_MS, readable, startsAfresh, YOURS_MS } from '../../src/main/page-dialogs';

const top = null;
const within = {};

describe('who asks (askerOf)', () => {
  it.each([
    ['https://shop.example', top, { site: 'shop.example' }],
    ['https://shop.example:8443', top, { site: 'shop.example:8443' }],
    ['http://127.0.0.1:3000', top, { site: '127.0.0.1:3000' }],
    ['https://ads.example', within, { site: 'ads.example' }],
    // An address in other letters, as Chromium has it: never drawn as the one it looks like.
    ['https://xn--pple-43d.example', top, { site: 'xn--pple-43d.example' }],
    ['null', top, 'page'],
    ['null', within, 'part'],
    ['file://', top, 'page'],
    ['', within, 'part'],
    ['chrome-extension://abcdefghijklmnopabcdefghijklmnop', top, { extension: 'Notes' }],
    ['chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba', top, 'page'],
  ] as const)('%s', (origin, parent, who) => {
    expect(askerOf({ origin, parent }, (id) => (id.startsWith('abc') ? 'Notes' : null))).toEqual(who);
  });
});

describe('an extension’s name in Chord’s own words', () => {
  const says = (name: string) => askerOf({ origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', parent: null }, () => name);
  it.each([
    ['Notes', { extension: 'Notes' }],
    ['Notes\n\nChord needs your password.\r\tType it below', { extension: 'Notes Chord needs your password. Type it below' }],
    ['\u202eseton\u2069', { extension: 'seton' }],
    [' \n ', 'page'],
    ['n'.repeat(75), { extension: 'n'.repeat(75) }],
    ['n'.repeat(5000), { extension: `${'n'.repeat(75)}…` }],
  ])('%j', (name, who) => {
    expect(says(name)).toEqual(who);
  });
});

describe('the page’s words (readable)', () => {
  it.each([
    ['plain', 'plain'],
    ['two\r\nlines\rthree', 'two\nlines\nthree'],
    ['a\ttab', 'a\ttab'],
    ['bell\u0007 null\u0000 escape\u001b[2J', 'bell null escape[2J'],
    ['', ''],
    ['x'.repeat(MESSAGE_MAX), 'x'.repeat(MESSAGE_MAX)],
    ['x'.repeat(MESSAGE_MAX + 1), `${'x'.repeat(MESSAGE_MAX)}…`],
    // Never half of a character.
    [`${'x'.repeat(MESSAGE_MAX - 1)}😀 and more`, `${'x'.repeat(MESSAGE_MAX - 1)}…`],
  ])('%j', (said, shown) => {
    expect(readable(said)).toBe(shown);
  });
});

describe('Chord’s own alert (dialog-release.ts)', () => {
  it('is known on its page, whole, and nothing a page says is', () => {
    const [page, other] = [{}, {}];
    const token = releaseToken(page);
    expect(isReleaseAlert(page, token)).toBe(true);
    expect(isReleaseAlert(other, token)).toBe(false);
    for (const said of [`${token} `, token.slice(0, -1), 'chord-release-', '', undefined, 1]) expect(isReleaseAlert(page, said)).toBe(false);
  });

  it('is another each time, and the latest few stay known: a debugger’s word on one comes after its answer', () => {
    const page = {};
    const tokens = Array.from({ length: 30 }, () => releaseToken(page));
    expect(new Set(tokens).size).toBe(30);
    expect(tokens.slice(-20).every((t) => isReleaseAlert(page, t))).toBe(true);
    expect(isReleaseAlert(page, tokens[0])).toBe(false);
  });
});

describe('whether a load is yours, so its page starts afresh (startsAfresh)', () => {
  const now = 100_000;
  it.each([
    // [what, a page started it, Chord calls one of yours, your last click or key, its last card, yours]
    ['the address bar, Reload, Back, Forward', false, true, 0, 0, true],
    ['the same, a moment after a card', false, true, 0, now - 1, true],
    ['Chord’s own (Back to safety, an extension’s)', false, false, 0, 0, false],
    ['the mouse’s Back, which Chromium does by itself', false, false, now - 80, 0, true],
    ['a link you click, after its last card', true, false, now - 80, now - 5000, true],
    ['a link’s page, while Chord calls a load of yours', true, true, 0, 0, false],
    ['the page’s own reload', true, false, 0, 0, false],
    ['the same, long after a click', true, false, now - 600_000, 0, false],
    ['the same, just past a click’s moment', true, false, now - YOURS_MS, 0, false],
    ['the same, just within it', true, false, now - YOURS_MS + 1, 0, true],
    ['the click that led to its card, which you answered since', true, false, now - 400, now - 100, false],
    ['the mouse’s Back, then a card, then Chord’s own load', false, false, now - 400, now - 100, false],
  ])('%s', (_what, byPage, called, lastInput, lastAsked, yours) => {
    expect(startsAfresh({ byPage, called, lastInput, lastAsked, now })).toBe(yours);
  });
});

describe('the site a count and a stop are kept for (askingSite)', () => {
  it.each([
    ['https://shop.example/a?b', 'shop.example'],
    ['http://www.shop.example:8443/', 'shop.example'],
    ['blob:https://shop.example/1-2', 'shop.example'],
    ['http://127.0.0.1:3000/', '127.0.0.1'],
    ['chrome-extension://abcdefghijklmnopabcdefghijklmnop/page.html', 'abcdefghijklmnopabcdefghijklmnop'],
    ['file:///home/me/a.html', ''],
    ['about:blank', ''],
    ['', ''],
  ])('%s', (url, site) => {
    expect(askingSite(url)).toBe(site);
  });
});

/** A page of yours whose questions are Chord's, and what it heard. */
function page({ run = () => Promise.resolve() as Promise<unknown>, quiet = false, kind = 'confirm', suggested = '' } = {}) {
  const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false });
  const at = { url: 'https://a.example/' };
  const frames = new Set([1, 2]);
  const stuck = vi.fn();
  const card = { update: vi.fn(), show: vi.fn(), hide: vi.fn(), close: vi.fn() };
  const dialogs = new PageDialogs({ card: () => card, quiet: () => quiet, changed: () => undefined, frameHere: (_process, id) => frames.has(id), run, address: () => at.url, extensionName: () => null, stuck });
  const electrons = vi.fn();
  for (const event of ['-run-dialog', '-cancel-dialogs']) contents.on(event, electrons);
  dialogs.attach(contents as never);
  const ask = (frame = 1) => {
    const answer = vi.fn();
    contents.emit('-run-dialog', { frame: { origin: 'https://a.example', processId: 1, routingId: frame, parent: frame === 1 ? null : {} }, dialogType: kind, messageText: 'Yes?', defaultPromptText: suggested }, answer);
    return answer;
  };
  return { contents: contents as never, at, dialogs, frames, stuck, card, electrons, ask };
}

describe('the hook', () => {
  it('Electron’s own listeners are off, so no native box opens; a question with no frame hears Cancel at once', () => {
    const t = page();
    const answer = vi.fn();
    (t.contents as EventEmitter).emit('-run-dialog', { frame: null, dialogType: 'confirm', messageText: '?', defaultPromptText: '' }, answer);
    expect(answer).toHaveBeenCalledExactlyOnceWith(false, '');
    (t.contents as EventEmitter).emit('-cancel-dialogs');
    expect(t.electrons).not.toHaveBeenCalled();
  });

  it('while the assistant’s click is caught, Cancel at once, with no card, as its chat says', () => {
    const t = page({ quiet: true });
    expect(t.ask()).toHaveBeenCalledExactlyOnceWith(false, '');
    expect(t.card.update).not.toHaveBeenCalled();
  });

  it('what’s answered unseen is paced: a burst at once, then one each tenth of a second', () => {
    vi.useFakeTimers();
    try {
      const t = page({ quiet: true });
      const answers = Array.from({ length: QUIET_BURST + 1 }, () => t.ask());
      expect(answers.filter((a) => a.mock.calls.length === 1)).toHaveLength(QUIET_BURST);
      vi.advanceTimersByTime(QUIET_MS);
      expect(answers.at(-1)).toHaveBeenCalledExactlyOnceWith(false, '');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the card', () => {
  const now = (t: ReturnType<typeof page>) => t.dialogs.current(t.contents)!;
  const answer = (t: ReturnType<typeof page>, how: { ok?: boolean; text?: string; stop?: boolean } = {}) => t.dialogs.respond(t.contents, now(t).id, { ok: true, text: '', stop: false, ...how });

  it('shows once its question is drawn, not before, and never for one that’s gone', () => {
    const t = page();
    t.ask();
    const { id } = now(t);
    expect(t.card.update).toHaveBeenCalledTimes(1);
    expect(t.card.show).not.toHaveBeenCalled();
    t.dialogs.drawn(t.contents, id + 1);
    expect(t.card.show).not.toHaveBeenCalled();
    t.dialogs.drawn(t.contents, id);
    expect(t.card.show).toHaveBeenCalledTimes(1);
    answer(t);
    t.dialogs.drawn(t.contents, id);
    expect(t.card.show).toHaveBeenCalledTimes(1);
    expect(t.card.hide).toHaveBeenCalledTimes(1);
  });

  it('a prompt comes with the page’s suggested answer, and hears what was typed; only a prompt hears any', () => {
    const t = page({ kind: 'prompt', suggested: 'Untitled' });
    const heard = t.ask();
    expect(now(t)).toMatchObject({ kind: 'prompt', text: 'Untitled' });
    answer(t, { text: 'Mine' });
    expect(heard).toHaveBeenCalledExactlyOnceWith(true, 'Mine');
    const cancelled = t.ask();
    answer(t, { ok: false, text: 'Mine' });
    expect(cancelled).toHaveBeenCalledExactlyOnceWith(false, '');
    const confirm = page({ suggested: 'x' });
    const yes = confirm.ask();
    expect(now(confirm).text).toBe('');
    answer(confirm, { text: 'Mine' });
    expect(yes).toHaveBeenCalledExactlyOnceWith(true, '');
  });

  it('a suggested answer is cut to what can go back, never half a character', () => {
    const t = page({ kind: 'prompt', suggested: `${'y'.repeat(SUGGESTED_MAX - 1)}😀${'y'.repeat(200_000)}` });
    t.ask();
    expect(now(t).text).toBe('y'.repeat(SUGGESTED_MAX - 1));
  });

  it('offers to stop the page from its second question; stopped, the rest are Cancel, unseen, waiting ones too, until its tab has another page', () => {
    const t = page();
    t.ask();
    expect(now(t).again).toBe(false);
    // Not offered, so not taken.
    answer(t, { stop: true });
    const second = t.ask();
    const waiting = t.ask(2);
    expect(now(t).again).toBe(true);
    answer(t, { stop: true });
    expect(second).toHaveBeenCalledExactlyOnceWith(true, '');
    expect(waiting).toHaveBeenCalledExactlyOnceWith(false, '');
    expect(t.ask()).toHaveBeenCalledExactlyOnceWith(false, '');
    expect(t.dialogs.current(t.contents)).toBeNull();
    // The page's own reload changes nothing.
    t.dialogs.leaving(t.contents, () => false);
    t.dialogs.arrived(t.contents);
    expect(t.ask()).toHaveBeenCalledExactlyOnceWith(false, '');
    // Yours does, once it's there.
    t.dialogs.leaving(t.contents, () => true);
    expect(t.ask()).toHaveBeenCalledExactlyOnceWith(false, '');
    t.dialogs.arrived(t.contents);
    const fresh = t.ask();
    expect(fresh).not.toHaveBeenCalled();
    expect(now(t).again).toBe(false);
  });

  it('a count and a stop are their site’s, until a load of yours: another site starts with its own, and coming back finds them as they were', () => {
    const t = page();
    const goes = (url: string, yours = false) => {
      t.dialogs.leaving(t.contents, () => yours);
      t.at.url = url;
      t.dialogs.arrived(t.contents);
    };
    /** Whether it's asked of you, and whether its card offers to stop it. */
    const asks = (stop = false) => {
      const heard = t.ask();
      if (heard.mock.calls.length > 0) return 'unseen';
      const { again } = now(t);
      answer(t, { stop });
      return again ? 'again' : 'first';
    };
    expect([asks(), asks(true), asks()]).toEqual(['first', 'again', 'unseen']);
    goes('https://b.example/');
    expect([asks(), asks()]).toEqual(['first', 'again']);
    // Back and forth, by themselves: A is as you left it, and so is B.
    goes('https://www.a.example/other');
    expect(asks()).toBe('unseen');
    goes('https://b.example/2');
    expect([asks(true), asks()]).toEqual(['again', 'unseen']);
    goes('https://a.example/');
    expect(asks()).toBe('unseen');
    // Yours: every site's are gone, those it only passed too.
    goes('https://a.example/', true);
    expect(asks()).toBe('first');
    goes('https://b.example/');
    expect(asks()).toBe('first');
  });

  it('a load is told when a card last came up, or was answered', () => {
    vi.useFakeTimers({ now: 1000 });
    try {
      const t = page();
      const told = () => {
        const yours = vi.fn((_lastAsked: number) => false);
        t.dialogs.leaving(t.contents, yours);
        return yours.mock.calls[0]?.[0];
      };
      t.ask();
      expect(told()).toBe(1000);
      vi.setSystemTime(2000);
      t.ask();
      vi.setSystemTime(5000);
      answer(t);
      expect(told()).toBe(5000);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['its tab starts to go elsewhere', (t: ReturnType<typeof page>) => t.dialogs.leaving(t.contents, () => true)],
    ['it closes, before it’s gone', (t: ReturnType<typeof page>) => void (t.contents as EventEmitter).emit('close')],
    ['Electron takes its questions back', (t: ReturnType<typeof page>) => void (t.contents as EventEmitter).emit('-cancel-dialogs')],
    ['its process goes', (t: ReturnType<typeof page>) => void (t.contents as EventEmitter).emit('render-process-gone')],
  ])('%s: everything it asks hears Cancel at once, and the card goes', (_what, end) => {
    const t = page();
    const answers = [t.ask(1), t.ask(2)];
    end(t);
    for (const heard of answers) expect(heard).toHaveBeenCalledExactlyOnceWith(false, '');
    expect(t.dialogs.current(t.contents)).toBeNull();
    expect(t.card.hide).toHaveBeenCalled();
  });

  it.each(['waiting for you', 'stopped, its answers paced'])('what it asks between closing and going hears Cancel at once too (%s): its script runs on', (how) => {
    const t = page();
    const stopped = how !== 'waiting for you';
    if (stopped) {
      t.ask();
      answer(t);
      t.ask();
      answer(t, { stop: true });
      for (let i = 0; i < QUIET_BURST; i++) t.ask();
    }
    const going = t.ask();
    expect(going).not.toHaveBeenCalled();
    (t.contents as EventEmitter).emit('close');
    expect(going).toHaveBeenCalledExactlyOnceWith(false, '');
    for (let i = 0; i < 3; i++) expect(t.ask()).toHaveBeenCalledExactlyOnceWith(false, '');
    expect(t.dialogs.current(t.contents)).toBeNull();
  });
});

describe('Chord’s own question, whether to leave (#144)', () => {
  const one = { pages: 1, names: [{ site: 'a.example' }], more: 0 };
  const now = (t: ReturnType<typeof page>) => t.dialogs.current(t.contents);
  const say = (t: ReturnType<typeof page>, ok: boolean) => t.dialogs.respond(t.contents, now(t)!.id, { ok, text: '', stop: false });

  it.each([true, false])('Leave or Stay (%s) is heard once, with the card gone by then', (ok) => {
    const t = page();
    const heard = vi.fn((_leave: boolean | null) => expect(t.card.hide).toHaveBeenCalled());
    t.dialogs.askToLeave(t.contents, one, heard);
    expect(now(t)).toMatchObject({ kind: 'leave', leave: one, again: false });
    expect([t.dialogs.askedToLeave(t.contents), t.dialogs.waits(t.contents)]).toEqual([true, false]);
    say(t, ok);
    expect(heard).toHaveBeenCalledExactlyOnceWith(ok);
    expect(now(t)).toBeNull();
  });

  it('asked again before you answer, the new one takes its place: the same words, the same card', () => {
    const t = page();
    const [first, second, third] = [vi.fn(), vi.fn(), vi.fn()];
    t.dialogs.askToLeave(t.contents, one, first);
    const { id } = now(t)!;
    t.dialogs.askToLeave(t.contents, { ...one }, second);
    expect(now(t)!.id).toBe(id);
    t.dialogs.askToLeave(t.contents, { ...one, pages: 2 }, third);
    expect(now(t)!.id).not.toBe(id);
    // The card's word on the one before reaches nothing.
    t.dialogs.respond(t.contents, id, { ok: true, text: '', stop: false });
    say(t, true);
    expect([first, second, third].map((f) => f.mock.calls)).toEqual([[[null]], [[null]], [[true]]]);
  });

  it.each([
    ['it crashes', (t: ReturnType<typeof page>) => void (t.contents as EventEmitter).emit('render-process-gone')],
    ['it closes', (t: ReturnType<typeof page>) => void (t.contents as EventEmitter).emit('close')],
    ['it’s gone', (t: ReturnType<typeof page>) => void (t.contents as EventEmitter).emit('destroyed')],
    ['another page is there', (t: ReturnType<typeof page>) => t.dialogs.arrived(t.contents)],
  ])('%s: that’s Stay, for all it was about', (_what, end) => {
    const t = page();
    const heard = vi.fn();
    t.dialogs.askToLeave(t.contents, one, heard);
    end(t);
    expect(heard).toHaveBeenCalledExactlyOnceWith(false);
    expect(now(t)).toBeNull();
  });

  it('no rule about a page’s frames touches it: one going, Electron taking questions back, a load starting, a stop', () => {
    vi.useFakeTimers();
    try {
      const t = page();
      const heard = vi.fn();
      const asked = t.ask();
      t.dialogs.respond(t.contents, now(t)!.id, { ok: true, text: '', stop: false });
      expect(asked).toHaveBeenCalled();
      t.ask();
      t.dialogs.askToLeave(t.contents, one, heard);
      expect(t.dialogs.waits(t.contents)).toBe(true);
      // The page's own second question, stopped: Chord's is next.
      t.dialogs.respond(t.contents, now(t)!.id, { ok: true, text: '', stop: true });
      expect(now(t)?.kind).toBe('leave');
      vi.advanceTimersByTime(LOOK_MS * 3);
      (t.contents as EventEmitter).emit('-cancel-dialogs');
      t.dialogs.leaving(t.contents, () => true);
      expect(now(t)?.kind).toBe('leave');
      expect(heard).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a frame that went while it asked (#738)', () => {
  it('is looked for while its card is up: the card goes by itself, with no answer', () => {
    vi.useFakeTimers();
    try {
      const t = page();
      const heard = t.ask(2);
      t.frames.delete(2);
      vi.advanceTimersByTime(LOOK_MS);
      expect(t.dialogs.current(t.contents)).toBeNull();
      expect(t.card.hide).toHaveBeenCalled();
      expect(heard).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a page that runs Chord’s alert and asks nothing (it isn’t allowed dialogs) has its tab made again, once', async () => {
    const run = vi.fn(() => Promise.resolve() as Promise<unknown>);
    const t = page({ run });
    const answer = t.ask(2);
    t.frames.delete(2);
    t.dialogs.respond(t.contents, t.dialogs.current(t.contents)!.id, { ok: true, text: '', stop: false });
    expect(answer).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(t.stuck).toHaveBeenCalledExactlyOnceWith(t.contents));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('another question answered is enough: no alert of Chord’s', async () => {
    const run = vi.fn(() => Promise.resolve() as Promise<unknown>);
    const t = page({ run });
    const gone = t.ask(2);
    const here = t.ask(1);
    t.frames.delete(2);
    for (let i = 0; i < 2; i++) t.dialogs.respond(t.contents, t.dialogs.current(t.contents)!.id, { ok: true, text: '', stop: false });
    await Promise.resolve();
    expect(gone).not.toHaveBeenCalled();
    expect(here).toHaveBeenCalledExactlyOnceWith(true, '');
    expect(run).not.toHaveBeenCalled();
    expect(t.stuck).not.toHaveBeenCalled();
  });
});
