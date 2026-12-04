/** The asking (extensions/asking.ts; S24's checklist, A, B and C8a), one rule at a time. In any order: extensions-asking.sim.test.ts. */
import type { WindowId } from '@chord/core';
import { NOT_LISTED, withGiven, type Given } from '@chord/core/extension-access';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLICK_MS, DEAD_MS, ExtensionAsks, NO_CLICK, WAIT_MS, type Asker, type AskingDeps } from '../../src/main/extensions/asking';

const [W1, W2] = ['w1', 'w2'] as [WindowId, WindowId];
const [A, B] = ['a'.repeat(32), 'b'.repeat(32)] as [string, string];
const OWN = { manifest_version: 3, permissions: ['storage'], optional_permissions: ['tabs', 'webNavigation', 'notifications', 'alarms', 'idle', 'bookmarks', 'cookies'], optional_host_permissions: ['https://*/*'] };
const SITE = { origins: ['https://charts.example/*'] };

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function chord(changes: Partial<AskingDeps> = {}, manifest: Record<string, unknown> = OWN) {
  const gave: [string, Given, string][] = [];
  const running = { load: 1, version: '2.0', name: 'Note Clipper', icon: 'data:,', manifest };
  let done: (yes: boolean) => void = () => undefined;
  const deps: AskingDeps = {
    running: () => running,
    windowFor: () => W1,
    stays: () => true,
    isThere: () => true,
    hasOtherCard: () => false,
    agentActs: () => false,
    give: (asker, more, version) => (gave.push([asker.id, more, version]), new Promise((resolve) => (done = resolve))),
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
  /** Once its buttons do something. */
  const answers = async (allow: boolean, w = W1) => {
    await vi.advanceTimersByTimeAsync(DEAD_MS);
    asks.respond(w, card(w)!.id, allow);
    await vi.advanceTimersByTimeAsync(0);
  };
  const settled = () => vi.advanceTimersByTimeAsync(0);
  return { asks, deps, running, gave, done: (yes: boolean) => (done(yes), settled()), page, worker, ask, card, answers, settled };
}

describe('an ask', () => {
  it('a card for exactly that, and what you allowed to the version that asked', async () => {
    const { ask, card, gave, answers, done, asks, deps } = chord();
    const answer = ask();
    expect(card()).toEqual({ id: 1, name: 'Note Clipper', icon: 'data:,', lot: false, lines: [expect.objectContaining({ text: 'Read and change charts.example' })] });
    expect([asks.holds('p', A), asks.holds('q', A), asks.holds('p', B)]).toEqual([true, false, false]);
    await answers(true);
    expect([card(), gave, answer.is, asks.holds('p', A)]).toEqual([null, [[A, { sites: ['https://charts.example/*'], permissions: [] }, '2.0']], undefined, true]);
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

  it('what it has is a yes at once, with no click and no card; a click is still there after it', async () => {
    const { ask, card, settled, asks, page } = chord({}, withGiven(OWN, { sites: ['https://charts.example/*'], permissions: ['tabs'] }));
    asks.clicked('p', A);
    const answer = ask(page, { ...SITE, permissions: ['tabs', 'storage'] }, false);
    await settled();
    expect([answer.is, card()]).toEqual([true, null]);
    ask(page, { permissions: ['cookies'] }, false);
    expect(card()).not.toBeNull();
  });

  it('what has no line needs a click and no card', async () => {
    const { ask, card, page, gave, done, settled, deps } = chord();
    const none = ask(page, { permissions: ['alarms'] }, false);
    await settled();
    expect(none.is).toBe(NO_CLICK);
    const answer = ask(page, { permissions: ['alarms'] });
    expect([card(), gave]).toEqual([null, [[A, { sites: [], permissions: ['alarms'] }, '2.0']]]);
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
  ])('%s: a no', async (_what, changes) => {
    const { ask, card, settled } = chord(changes);
    const answer = ask();
    await settled();
    expect([answer.is, card()]).toEqual([false, null]);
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

  it('does nothing for 500 ms, and again from each click, key or move meanwhile. After that only a move counts', async () => {
    const { asks, ask, card, gave, settled } = chord();
    ask();
    const press = async () => (asks.respond(W1, card()!.id, true), await settled(), gave.length);
    await vi.advanceTimersByTimeAsync(DEAD_MS - 1);
    expect(await press()).toBe(0);
    asks.touched(W1);
    await vi.advanceTimersByTimeAsync(DEAD_MS - 1);
    expect(await press()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    asks.touched(W1);
    asks.moved(W1);
    expect(await press()).toBe(0);
    await vi.advanceTimersByTimeAsync(DEAD_MS);
    asks.touched(W1);
    expect(await press()).toBe(1);
  });

  it('pressed too soon, on it or on one before it: the wait begins anew, so a double click is no answer (Neon’s S2 on #877)', async () => {
    const { asks, ask, card, gave, settled } = chord();
    ask();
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
    await vi.advanceTimersByTimeAsync(DEAD_MS);
    asks.respond(W1, 1, true);
    asks.respond(W2, 2, true);
    await settled();
    expect([gave, card()?.id]).toEqual([[], 2]);
  });

  it('goes after 5 minutes, as a no', async () => {
    const { ask, card, settled } = chord();
    const answer = ask();
    await vi.advanceTimersByTimeAsync(WAIT_MS - 1);
    expect([answer.is, card()?.id]).toEqual([undefined, 1]);
    await vi.advanceTimersByTimeAsync(1);
    await settled();
    expect([answer.is, card()]).toEqual([false, null]);
  });

  it.each<[string, (c: ReturnType<typeof chord>) => void]>([
    ['its page is gone, or isn’t shown there any more, or the window closed', ({ deps }) => (deps.stays = () => false)],
    ['it’s removed', ({ deps }) => (deps.running = () => null)],
    ['it loaded itself again', ({ running }) => void (running.load = 2, running)],
  ])('%s: it goes, as a no, and a click on it just before that’s heard gives nothing', async (_what, happens) => {
    for (const heard of [true, false]) {
      const c = chord();
      c.deps.running = () => ({ ...c.running });
      const answer = c.ask();
      await vi.advanceTimersByTimeAsync(DEAD_MS);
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
      await vi.advanceTimersByTimeAsync(DEAD_MS);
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
    expect(c.gave).toEqual([[A, { sites: ['https://charts.example/*'], permissions: [] }, '2.0']]);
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

  it('*Not now* twice to a list: no card for it until Chord starts again. Another list, or another extension, is asked about', async () => {
    const { ask, page, worker, card, answers, settled } = chord();
    const LIST = { origins: ['https://b.example/*', 'https://a.example/*'] };
    ask(page, LIST);
    await answers(false);
    ask(page, { origins: [...LIST.origins].reverse() });
    await answers(false);
    const third = ask(page, LIST);
    await settled();
    expect([third.is, card()]).toEqual([false, null]);
    for (const [asker, list] of [[worker(B), LIST], [page, SITE], [page, { ...LIST, permissions: ['tabs'] }]] as const) {
      ask(asker, list);
      expect(card()).not.toBeNull();
      await answers(false);
    }
  });

  it.each<[string, object[]]>([
    ['a site beside every site', [{ origins: ['https://*/*'] }, { origins: ['https://*/*', 'https://1.example/*'] }, { origins: ['https://2.example/*', 'https://*/*'] }]],
    ['what has no line', [{ permissions: ['tabs'] }, { permissions: ['tabs', 'alarms'] }, { permissions: ['alarms', 'tabs', 'idle'] }]],
    ['another name for the same', [{ permissions: ['tabs'] }, { permissions: ['webNavigation'] }, { permissions: ['tabs', 'webNavigation'] }]],
  ])('…however it’s asked for: with %s, it’s the same card, and there’s no third (Neon’s S1 on #877)', async (_what, asked) => {
    const { ask, page, card, answers, settled } = chord();
    const read = new Set<string>();
    for (const request of asked.slice(0, 2)) {
      ask(page, request);
      read.add(JSON.stringify(card()!.lines));
      await answers(false);
    }
    const third = ask(page, asked[2]);
    await settled();
    expect([read.size, third.is, card()]).toEqual([1, false, null]);
  });

  it('a yes between starts that count again, and a card that went counts for nothing', async () => {
    const { ask, card, answers, done, asks, deps, settled } = chord();
    ask();
    await answers(false);
    ask();
    await answers(true);
    await done(true);
    ask();
    await answers(false);
    ask();
    deps.stays = () => false;
    asks.look();
    deps.stays = () => true;
    ask();
    await settled();
    expect(card()).not.toBeNull();
  });
});
