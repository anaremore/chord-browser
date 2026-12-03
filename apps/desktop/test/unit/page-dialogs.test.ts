/**
 * main/page-dialogs.ts' parts that need no page: who a card names, the page's words as plain text, and Chord's own alert
 * known by its token. Its queue, whatever the order of things, is page-dialogs.sim.test.ts'; the real thing is
 * page-dialogs.spec.ts.
 */
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { isReleaseAlert, releaseToken } from '../../src/main/dialog-release';
import { askerOf, LOOK_MS, MESSAGE_MAX, SUGGESTED_MAX, PageDialogs, QUIET_BURST, QUIET_MS, readable } from '../../src/main/page-dialogs';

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

/** A page of yours whose questions are Chord's, and what it heard. */
function page({ run = () => Promise.resolve() as Promise<unknown>, quiet = false, kind = 'confirm', suggested = '' } = {}) {
  const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false });
  const frames = new Set([1, 2]);
  const stuck = vi.fn();
  const card = { update: vi.fn(), show: vi.fn(), hide: vi.fn(), close: vi.fn() };
  const dialogs = new PageDialogs({ card: () => card, quiet: () => quiet, changed: () => undefined, frameHere: (_process, id) => frames.has(id), run, extensionName: () => null, stuck });
  const electrons = vi.fn();
  for (const event of ['-run-dialog', '-cancel-dialogs']) contents.on(event, electrons);
  dialogs.attach(contents as never);
  const ask = (frame = 1) => {
    const answer = vi.fn();
    contents.emit('-run-dialog', { frame: { origin: 'https://a.example', processId: 1, routingId: frame, parent: frame === 1 ? null : {} }, dialogType: kind, messageText: 'Yes?', defaultPromptText: suggested }, answer);
    return answer;
  };
  return { contents: contents as never, dialogs, frames, stuck, card, electrons, ask };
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
    // Yours does, once it's there; told by when the page last asked.
    const asked = vi.fn(() => true);
    t.dialogs.leaving(t.contents, asked);
    expect(asked).toHaveBeenCalledExactlyOnceWith(expect.any(Number));
    expect(t.ask()).toHaveBeenCalledExactlyOnceWith(false, '');
    t.dialogs.arrived(t.contents);
    const fresh = t.ask();
    expect(fresh).not.toHaveBeenCalled();
    expect(now(t).again).toBe(false);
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
