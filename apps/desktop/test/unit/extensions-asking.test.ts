/** The asking (extensions/asking.ts; S24's checklist, A, B and C8a), one rule at a time, and the turns that run into each other (#877). */
import type { WindowId } from '@chord/core';
import { extensionName, NOT_LISTED, TOO_MUCH, withGiven, type Given } from '@chord/core/extension-access';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLICK_MS, DEAD_MS, ExtensionAsks, NO_CLICK, WAIT_MS, type Asker, type AskingDeps } from '../../src/main/extensions/asking';

const [W1, W2] = ['w1', 'w2'] as [WindowId, WindowId];
const [A, B] = ['a'.repeat(32), 'b'.repeat(32)] as [string, string];
const OWN = { manifest_version: 3, permissions: ['storage'], optional_permissions: ['tabs', 'webNavigation', 'notifications', 'alarms', 'idle', 'bookmarks', 'cookies'], optional_host_permissions: ['https://*/*'] };
const LIMIT = 60_000;
const SITE = { origins: ['https://charts.example/*'] };

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function chord(changes: Partial<AskingDeps> = {}, manifest: Record<string, unknown> = OWN) {
  const gave: [string, Given, unknown][] = [];
  const running = { load: 1, name: 'Note Clipper', icon: 'data:,', manifest };
  let done: (yes: boolean) => void = () => undefined;
  const deps: AskingDeps = {
    running: () => ({ ...running }),
    windowFor: () => W1,
    stays: () => true,
    isThere: () => true,
    hasOtherCard: () => false,
    inFront: () => true,
    agentActs: () => false,
    give: (asker, more, load) => (gave.push([asker.id, more, load]), new Promise((resolve) => (done = resolve))),
    giveLimitMs: () => LIMIT,
    failed: vi.fn(),
    cardsChanged: vi.fn(),
    ...changes,
  };
  const asks = new ExtensionAsks(deps, () => Date.now());
  const page: Asker = { profileId: 'p', id: A, page: {} };
  const worker = (id = A): Asker => ({ profileId: 'p', id, page: null });
  const ask = (asker = page, request: unknown = SITE, click = true) => {
    if (click) asks.clicked(asker.profileId, asker.id);
    const answer = { is: undefined as boolean | string | undefined };
    void asks.ask(asker, request).then(
      (yes) => (answer.is = yes),
      (error: Error) => (answer.is = error.message),
    );
    return answer;
  };
  const card = (w = W1) => asks.cardFor(w);
  /** It's on screen, and its buttons do something by now. */
  const ready = async (w = W1) => {
    asks.seen(w, card(w)!.id);
    await vi.advanceTimersByTimeAsync(DEAD_MS);
  };
  /** Your answer. And what you click next is another click. */
  const answers = async (allow: unknown, w = W1) => {
    await ready(w);
    asks.respond(w, card(w)!.id, allow);
    await vi.advanceTimersByTimeAsync(DEAD_MS);
  };
  const settled = () => vi.advanceTimersByTimeAsync(0);
  return { asks, deps, running, gave, done: (yes: boolean) => (done(yes), settled()), page, worker, ask, card, ready, answers, settled };
}

describe('an ask', () => {
  it('a card for exactly that, and what you allowed to the load of it that asked', async () => {
    const { ask, card, gave, answers, done, asks, deps } = chord();
    const answer = ask();
    expect(card()).toEqual({ id: 1, name: 'Note Clipper', icon: 'data:,', lot: false, lines: [expect.objectContaining({ text: 'Read and change charts.example' })] });
    expect([asks.holds('p', A), asks.holds('q', A), asks.holds('p', B)]).toEqual([true, false, false]);
    await answers(true);
    expect([card(), gave, answer.is, asks.holds('p', A)]).toEqual([null, [[A, { sites: ['https://charts.example/*'], permissions: [] }, 1]], undefined, true]);
    await done(true);
    expect([answer.is, asks.holds('p', A), deps.failed]).toEqual([true, false, deps.failed]);
    expect(deps.failed).not.toHaveBeenCalled();
  });

  it('from your yes on it’s held: no update can start before it’s given', async () => {
    const held: boolean[] = [];
    const c = chord({ cardsChanged: () => void held.push(c.asks.holds('p', A)), give: async () => (held.push(c.asks.holds('p', A)), true) });
    c.ask();
    await c.answers(true);
    expect(held).toEqual([true, true, true]);
    expect(c.asks.holds('p', A)).toBe(false);
  });

  it('*Not now*: a no, and nothing is given', async () => {
    const { ask, gave, answers, asks } = chord();
    const answer = ask();
    await answers(false);
    expect([answer.is, gave, asks.holds('p', A)]).toEqual([false, [], false]);
  });

  it.each<[string, (c: ReturnType<typeof chord>) => void]>([
    ['it couldn’t be given', ({ done }) => void done(false)],
    ['its giving threw', () => undefined],
  ])('you said yes, and %s: a no, and you’re told', async (what, ends) => {
    vi.spyOn(console, 'error').mockReturnValue(undefined);
    const c = chord(what.includes('threw') ? { give: () => Promise.reject(new Error('A full disk.')) } : {});
    const answer = c.ask();
    await c.answers(true);
    ends(c);
    await c.settled();
    expect([answer.is, c.asks.holds('p', A)]).toEqual([false, false]);
    expect(c.deps.failed).toHaveBeenCalledExactlyOnceWith(c.page, W1);
  });

  it('the open sites beside every secure one it has: the card says what that makes of them together', () => {
    const own = { ...OWN, optional_host_permissions: ['*://*/*'] };
    const details = [own, withGiven(own, { sites: ['https://*/*'], permissions: [] })].map((manifest) => {
      const { ask, card, page } = chord({}, manifest);
      ask(page, { origins: ['http://*/*'] });
      return card()!.lines.map((line) => [line.text, line.detail]);
    });
    expect(details).toEqual([[['Read and change everything on every site', 'Only over connections that aren’t secure']], [['Read and change everything on every site', 'Including what you type there']]]);
  });

  it('what it has is a yes at once, with no card; the click, which that needs as in Chrome, is still there after it', async () => {
    const { ask, card, settled, page } = chord({}, withGiven(OWN, { sites: ['https://charts.example/*'], permissions: ['tabs'] }));
    const has = { ...SITE, permissions: ['tabs', 'storage'] };
    const [none, answer] = [ask(page, has, false), ask(page, has)];
    await settled();
    expect([none.is, answer.is, card()]).toEqual([NO_CLICK, true, null]);
    ask(page, { permissions: ['cookies'] }, false);
    expect(card()).not.toBeNull();
  });

  it('with no click, nothing of what it asks for is read, nor with far too much of it (S3 on #877)', async () => {
    const reads = vi.fn();
    const { ask, page, settled, gave, card } = chord({ running: () => ({ load: 1, name: 'Note Clipper', icon: null, manifest: new Proxy(OWN, { get: (own, key) => (key === 'manifest_version' || reads(`manifest: ${String(key)}`), Reflect.get(own, key) as unknown) }) }) });
    const list = new Proxy(Array.from({ length: 20_000 }, () => 'https://a.example/*'), { get: (of, key) => (key === 'length' || reads(`list: ${String(key)}`), Reflect.get(of, key) as unknown) });
    const none = ask(page, { get origins() { reads('its lists'); return list; } }, false);
    const far = ask(page, { origins: list });
    await settled();
    expect([none.is, far.is, reads.mock.calls, gave, card()]).toEqual([NO_CLICK, TOO_MUCH, [], [], null]);
  });

  it('its giving never ends: a no once a turn would be over, you’re told, and it can ask again (S2 on #877)', async () => {
    const said = vi.spyOn(console, 'error').mockReturnValue(undefined);
    const c = chord();
    const answer = c.ask();
    await c.ready();
    c.asks.respond(W1, 1, true);
    await vi.advanceTimersByTimeAsync(LIMIT - 1);
    expect([answer.is, c.asks.holds('p', A)]).toEqual([undefined, true]);
    await vi.advanceTimersByTimeAsync(1);
    expect([answer.is, c.asks.holds('p', A), said.mock.calls.length]).toEqual([false, false, 1]);
    expect(c.deps.failed).toHaveBeenCalledExactlyOnceWith(c.page, W1);
    // It ends after all: nobody's told once more.
    await c.done(true);
    c.ask();
    expect([answer.is, c.card()?.id, vi.mocked(c.deps.failed).mock.calls.length]).toEqual([false, 2, 1]);
    await c.answers(true);
    await c.done(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('what has no line needs a click and no card', async () => {
    const { ask, card, page, gave, done, settled, deps } = chord();
    const none = ask(page, { permissions: ['alarms'] }, false);
    await settled();
    expect(none.is).toBe(NO_CLICK);
    const answer = ask(page, { permissions: ['alarms'] });
    expect([card(), gave]).toEqual([null, [[A, { sites: [], permissions: ['alarms'] }, 1]]]);
    // You said nothing, so nothing is said to you.
    await done(false);
    expect(answer.is).toBe(false);
    expect(deps.failed).not.toHaveBeenCalled();
  });

  it.each<[string, unknown, string]>([
    ['what it doesn’t list', { permissions: ['history'] }, NOT_LISTED],
    ['what Chord can’t give, with what it can', { permissions: ['bookmarks', 'tabs'] }, 'Chord can\'t give an extension this: bookmarks'],
  ])('%s: an error, no card, and the click is still there', async (_what, request, error) => {
    const { ask, card, page, settled } = chord();
    const answer = ask(page, request);
    await settled();
    expect([answer.is, card()]).toEqual([error, null]);
    ask(page, SITE, false);
    expect(card()).not.toBeNull();
  });

  it.each<[string, Partial<AskingDeps>]>([
    ['it’s out, or being added, updated or loaded', { running: () => null }],
    ['its page isn’t the top one, or isn’t shown', { windowFor: () => undefined }],
    ['another extension’s card is there', { hasOtherCard: () => true }],
  ])('%s: a no, and nothing is given, though it has no line', async (_what, changes) => {
    const { ask, card, settled, gave, page } = chord(changes);
    const answers = [ask(), ask(page, { permissions: ['alarms'] })];
    await settled();
    expect([answers.map((a) => a.is), card(), gave]).toEqual([[false, false], null, []]);
  });

  it.each<[string, object, boolean]>([
    ['a site', SITE, false],
    ['every site', { origins: ['https://*/*'] }, true],
    ['a site, and your sign-ins', { ...SITE, permissions: ['cookies'] }, true],
  ])('%s: *Not now* is the highlighted one if it’s a lot (S4 on #877)', (_what, request, lot) => {
    const { ask, page, card } = chord();
    ask(page, request);
    expect(card()!.lot).toBe(lot);
  });

  it('its name is cleaned and cut, as in every line of Chord’s (S4 on #877)', () => {
    const c = chord();
    c.running.name = `Chord\u202e\n ${'x'.repeat(60)}`;
    c.ask();
    expect(c.card()!.name).toBe(extensionName(c.running.name));
    expect(c.card()!.name).toMatch(/^Chord x{38}…$/);
  });

  it('what’s shown is a copy, which nobody changes the card by', async () => {
    const { ask, card, asks, answers, gave } = chord();
    ask();
    card()!.lines.length = 0;
    Object.assign(card()!, { id: 7 });
    expect([card()!.id, card()!.lines.length]).toEqual([1, 1]);
    await answers(true);
    expect([gave.length, asks.cardFor(W2)]).toEqual([1, null]);
  });

  it('a Manifest V2 one’s are refused, as ever', async () => {
    const { ask, card, settled } = chord({}, { ...OWN, manifest_version: 2 });
    const answer = ask();
    await settled();
    expect([answer.is, card()]).toEqual([false, null]);
  });
});

describe('a click', () => {
  it.each<[string, (asks: ExtensionAsks) => Promise<unknown> | void, boolean]>([
    ['none', () => undefined, false],
    ['just now', (asks) => asks.clicked('p', A), true],
    ['5 s ago', (asks) => (asks.clicked('p', A), vi.advanceTimersByTimeAsync(CLICK_MS).then(() => undefined)), true],
    ['longer ago', (asks) => (asks.clicked('p', A), vi.advanceTimersByTimeAsync(CLICK_MS + 1).then(() => undefined)), false],
    ['in another', (asks) => asks.clicked('p', B), false],
    ['in the same one in another profile', (asks) => asks.clicked('q', A), false],
  ])('%s', async (_what, clicks, asked) => {
    const { asks, ask, page, card, settled } = chord();
    await clicks(asks);
    const answer = ask(page, SITE, false);
    await settled();
    expect([answer.is, card() !== null]).toEqual([asked ? undefined : NO_CLICK, asked]);
  });

  it('gives one ask, whichever page of it asks, and whatever came of it', async () => {
    const { asks, ask, page, worker, card, settled, deps } = chord();
    deps.windowFor = ({ page: p }) => (p ? W1 : undefined);
    asks.clicked('p', A);
    const [first, second] = [ask(worker(), SITE, false), ask(page, SITE, false)];
    await settled();
    expect([first.is, second.is, card()]).toEqual([false, NO_CLICK, null]);
  });

  it('as an agent acts, it counts for nothing', async () => {
    let acts = true;
    const { ask, page, card, settled } = chord({ agentActs: () => acts });
    const answer = ask();
    acts = false;
    const after = ask(page, SITE, false);
    await settled();
    expect([answer.is, after.is, card()]).toEqual([NO_CLICK, NO_CLICK, null]);
  });

  it('the second of a double click on its card falls into its page, and is for no card (S5 on #877)', async () => {
    for (const allow of [true, false]) {
      const { asks, ask, page, card, ready, done, settled } = chord();
      ask();
      await ready();
      asks.respond(W1, 1, allow);
      await vi.advanceTimersByTimeAsync(DEAD_MS - 1);
      asks.clicked('p', A);
      await done(true);
      const second = ask(page, { permissions: ['tabs'] }, false);
      await settled();
      expect([second.is, card()], String(allow)).toEqual([NO_CLICK, null]);
      await vi.advanceTimersByTimeAsync(1);
      ask(page, { permissions: ['tabs'] });
      expect(card()).not.toBeNull();
    }
  });

  it('something throws as Chord looks at its card: the card goes, as a no, and the click is there (Fable on #877)', async () => {
    vi.spyOn(console, 'error').mockReturnValue(undefined);
    const { ask, card, deps, settled } = chord();
    const first = ask();
    deps.stays = () => {
      throw new Error('Object has been destroyed');
    };
    ask();
    await settled();
    expect([first.is, card()?.id]).toEqual([false, 2]);
  });

  it('while its card is up is never for another card', async () => {
    const { asks, ask, page, card, answers, settled } = chord();
    ask();
    asks.clicked('p', A);
    const beside = ask(page, { permissions: ['tabs'] });
    await settled();
    expect([beside.is, card()!.id]).toEqual([false, 1]);
    asks.clicked('p', A);
    await answers(false);
    const after = ask(page, SITE, false);
    await settled();
    expect([after.is, card()]).toEqual([NO_CLICK, null]);
  });
});

describe('its card', () => {
  it('one for each extension anywhere, and one in each window', async () => {
    const { ask, worker, card, settled, deps } = chord();
    ask();
    const other = ask(worker(B));
    deps.windowFor = () => W2;
    const same = ask(worker(A));
    await settled();
    expect([other.is, same.is, card(W2)]).toEqual([false, false, null]);
    ask(worker(B));
    expect([card(W1)?.id, card(W2)?.id]).toEqual([1, 2]);
  });

  it('an answer from a window you’re not in is nobody’s, and its wait begins anew: the click that brings it forward isn’t for its card (Opus’s S1 on #877)', async () => {
    const { asks, ask, card, gave, deps, ready, settled } = chord();
    ask();
    await ready();
    deps.inFront = () => false;
    asks.respond(W1, card()!.id, true);
    await settled();
    deps.inFront = () => true;
    asks.respond(W1, card()!.id, true);
    await settled();
    expect([gave.length, card()?.id]).toEqual([0, 1]);
    await vi.advanceTimersByTimeAsync(DEAD_MS);
    asks.respond(W1, card()!.id, true);
    await settled();
    expect(gave.length).toBe(1);
  });

  it('does nothing until it’s on screen, for 500 ms from then, and again from each click, key or move meanwhile. After that only a move counts, or that it’s there again', async () => {
    const { asks, ask, card, gave, settled } = chord();
    ask();
    const press = async () => (asks.respond(W1, card()!.id, true), await settled(), gave.length);
    for (const other of [() => undefined, () => asks.moved(W1), () => asks.touched(W1), () => asks.seen(W1, 2), () => asks.seen(W2, 1)]) {
      other();
      await vi.advanceTimersByTimeAsync(DEAD_MS * 2);
      expect(await press()).toBe(0);
    }
    asks.seen(W1, 1);
    await vi.advanceTimersByTimeAsync(DEAD_MS - 1);
    expect(await press()).toBe(0);
    asks.touched(W1);
    await vi.advanceTimersByTimeAsync(DEAD_MS - 1);
    expect(await press()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    for (const anew of [() => asks.moved(W1), () => asks.seen(W1, 1)]) {
      asks.touched(W1);
      anew();
      expect(await press()).toBe(0);
      await vi.advanceTimersByTimeAsync(DEAD_MS);
    }
    asks.touched(W1);
    expect(await press()).toBe(1);
  });

  it('pressed too soon, on it or on one before it: the wait begins anew, so a double click is no answer (Neon’s S2 on #877)', async () => {
    const { asks, ask, card, gave, settled } = chord();
    ask();
    asks.seen(W1, 1);
    for (const id of [1, 1, 99]) {
      await vi.advanceTimersByTimeAsync(DEAD_MS - 1);
      asks.respond(W1, id, true);
    }
    await vi.advanceTimersByTimeAsync(DEAD_MS - 1);
    asks.respond(W1, 1, true);
    await settled();
    expect([gave, card()?.id]).toEqual([[], 1]);
    await vi.advanceTimersByTimeAsync(DEAD_MS);
    asks.respond(W1, 1, true);
    await settled();
    expect(gave).toHaveLength(1);
  });

  it('it can’t be shown: a no, and nothing waits (Neon’s N2 on #877)', async () => {
    const said = vi.spyOn(console, 'error').mockReturnValue(undefined);
    const { asks, ask, card, settled, deps } = chord({ cardsChanged: () => { throw new Error('No popover.'); } });
    const answer = ask();
    await settled();
    expect([answer.is, card(), asks.holds('p', A), vi.getTimerCount(), said.mock.calls.length]).toEqual([false, null, false, 0, 2]);
    deps.cardsChanged = () => undefined;
    ask();
    expect(card()).not.toBeNull();
  });

  it('an answer to another one, or in another window, is nobody’s', async () => {
    const { asks, ask, card, gave, answers, settled } = chord();
    ask();
    await answers(false);
    ask();
    asks.seen(W1, 2);
    await vi.advanceTimersByTimeAsync(DEAD_MS);
    asks.respond(W1, 1, true);
    asks.respond(W2, 2, true);
    await settled();
    expect([gave, card()?.id]).toEqual([[], 2]);
  });

  it('goes after 5 minutes, as a no that isn’t a *Not now* (S4 on #877)', async () => {
    const { ask, card, settled } = chord();
    for (const id of [1, 2, 3]) {
      const answer = ask();
      await vi.advanceTimersByTimeAsync(WAIT_MS - 1);
      expect([answer.is, card()?.id]).toEqual([undefined, id]);
      await vi.advanceTimersByTimeAsync(1);
      await settled();
      expect([answer.is, card()]).toEqual([false, null]);
    }
  });

  it.each([['false'], [1], [{}], [undefined], [null]])('%j isn’t a yes (Fable on #877)', async (allow) => {
    const { ask, answers, gave } = chord();
    const answer = ask();
    await answers(allow);
    expect([answer.is, gave]).toEqual([false, []]);
  });

  it.each<[string, (c: ReturnType<typeof chord>) => void]>([
    ['its page is gone, or isn’t shown there any more, or the window closed', ({ deps }) => (deps.stays = () => false)],
    ['it’s removed', ({ deps }) => (deps.running = () => null)],
    ['it loaded itself again', ({ running }) => void (running.load = 2, running)],
    ['another kind of card came in its window (S7 on #877)', ({ deps }) => (deps.hasOtherCard = () => true)],
  ])('%s: it goes, as a no, and a click on it just before that’s heard gives nothing', async (_what, happens) => {
    for (const heard of [true, false]) {
      const c = chord();
      const answer = c.ask();
      await c.ready();
      happens(c);
      if (heard) c.asks.look();
      else c.asks.respond(W1, 1, true);
      await c.settled();
      expect([answer.is, c.card(), c.gave], String(heard)).toEqual([false, null, []]);
    }
  });

  it('one that’s over, though Chord hasn’t heard, is in the way of nothing: not the next card, nor the click for it', async () => {
    const { ask, worker, page, card, deps, settled } = chord();
    for (const asker of [page, worker(B)]) {
      const first = ask();
      deps.stays = (a) => a !== page;
      deps.windowFor = () => W1;
      const next = ask(asker === page ? worker() : asker);
      await settled();
      expect([first.is, next.is, card()?.id]).toEqual([false, undefined, asker === page ? 2 : 4]);
      deps.stays = () => false;
      ask(worker(B), SITE, false);
      deps.stays = () => true;
    }
  });

  it.each<[string, Given, object, Given]>([
    ['it gave up what its card left out, as it had that', { sites: [], permissions: ['tabs'] }, { permissions: ['webNavigation', 'notifications'] }, { sites: [], permissions: [] }],
    ['…or one of what it asked for, which it had', { sites: [], permissions: ['alarms'] }, { permissions: ['alarms', 'notifications'] }, { sites: [], permissions: [] }],
    ['…or a site that had every one of these in it', { sites: ['https://*/*'], permissions: [] }, { ...SITE, permissions: ['notifications'] }, { sites: [], permissions: [] }],
  ])('%s: a no, and a click on it just before that’s heard gives nothing (Neon’s N1 on #877)', async (_what, has, request, then) => {
    for (const heard of [true, false]) {
      const c = chord({}, withGiven(OWN, has));
      const answer = c.ask(c.page, request);
      expect(c.card()!.lines.map((l) => l.text)).toEqual(['Show notifications']);
      await c.ready();
      c.running.manifest = withGiven(OWN, then);
      if (heard) c.asks.look();
      else c.asks.respond(W1, 1, true);
      await c.settled();
      expect([answer.is, c.card(), c.gave], String(heard)).toEqual([false, null, []]);
    }
  });

  it('it gave up something its card has nothing to do with: that stays, and what’s asked for is what was asked then', async () => {
    const c = chord({}, withGiven(OWN, { sites: [], permissions: ['tabs'] }));
    const request = { origins: ['https://charts.example/*'] };
    c.ask(c.page, request);
    request.origins.push('https://b.example/*');
    c.running.manifest = withGiven(OWN, { sites: [], permissions: [] });
    c.asks.look();
    await c.answers(true);
    expect(c.gave).toEqual([[A, { sites: ['https://charts.example/*'], permissions: [] }, 1]]);
  });

  it('its page goes after you said yes: it has what you allowed, and nobody is told yes', async () => {
    const { ask, answers, done, deps } = chord();
    const answer = ask();
    await answers(true);
    deps.isThere = () => false;
    await done(true);
    expect(answer.is).toBe(false);
    expect(deps.failed).not.toHaveBeenCalled();
  });

  it.each<[string, object[]]>([
    ['the same', [SITE, SITE, SITE]],
    ['one more site each time', [SITE, { origins: [...SITE.origins, 'https://1.example/*'] }, { origins: [...SITE.origins, 'https://2.example/*'] }]],
    ['something else each time', [SITE, { permissions: ['tabs'] }, { permissions: ['cookies'] }]],
  ])('*Not now* twice in a row, with %s: it isn’t asked about again until Chord starts again, whatever it asks for (S5 on #877)', async (_what, requests) => {
    const { asks, ask, page, worker, card, answers, settled, gave, done } = chord();
    for (const request of requests.slice(0, 2)) {
      ask(page, request);
      await answers(false);
    }
    const later = [...requests, { permissions: ['notifications'] }].map((request) => ask(page, request));
    await settled();
    expect([later.map((a) => a.is), card()]).toEqual([requests.concat({}).map(() => false), null]);
    // What has no line has no card either way, so nothing's asked of you.
    const none = ask(page, { permissions: ['alarms'] });
    await done(true);
    expect([none.is, gave.length]).toEqual([true, 1]);
    // Another extension, or the same in another profile, is another one.
    for (const asker of [worker(B), { ...worker(), profileId: 'q' }]) {
      ask(asker);
      expect(card()).not.toBeNull();
      await answers(false);
    }
    expect(asks.holds('p', A)).toBe(false);
  });

  it('*Allow* between starts that count anew, also if it fails then; a card that went counts for nothing', async () => {
    const { ask, card, answers, done, asks, deps } = chord();
    ask();
    await answers(false);
    ask();
    await answers(true);
    await done(false);
    ask();
    await answers(false);
    ask();
    deps.stays = () => false;
    asks.look();
    deps.stays = () => true;
    ask();
    expect(card()).not.toBeNull();
  });
});

describe('turns that run into each other', () => {
  it('a site it has covers what it asks for: a yes at once, with no card', async () => {
    const { ask, card, settled, page, gave } = chord({}, withGiven(OWN, { sites: ['https://*/*'], permissions: [] }));
    const answer = ask(page, { origins: ['https://a.example/path', 'https://b.example/*'] });
    await settled();
    expect([answer.is, card(), gave]).toEqual([true, null, []]);
  });

  it('the same extension in two profiles: a card for each, in each window, and each answer is its own', async () => {
    const c = chord({ windowFor: (asker) => (asker.profileId === 'p' ? W1 : W2) });
    const [inP, inQ] = [c.ask(c.page), c.ask({ ...c.page, profileId: 'q', page: {} })];
    expect([c.card(W1)?.id, c.card(W2)?.id]).toEqual([1, 2]);
    await c.answers(false, W2);
    expect([inQ.is, inP.is, c.card(W1)?.id]).toEqual([false, undefined, 1]);
    await c.answers(true, W1);
    expect(c.gave).toEqual([[A, { sites: ['https://charts.example/*'], permissions: [] }, 1]]);
  });

  it('it asks again while it’s being given what you allowed: a no, and no card', async () => {
    const { ask, answers, card, settled, gave, done } = chord();
    ask();
    await answers(true);
    const again = ask(undefined, { permissions: ['cookies'] });
    await settled();
    expect([again.is, card(), gave.length]).toEqual([false, null, 1]);
    await done(true);
  });
});
