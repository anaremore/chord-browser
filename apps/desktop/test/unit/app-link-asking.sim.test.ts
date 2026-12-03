/**
 * The asking (app-links/asking.ts) under seeded interleavings: three tabs, one opened by another's page, with pages that ask over
 * and over (by several kinds, sites, programs and none, on https and http, with and without *Always*), documents that come and
 * go, the person clicking, typing addresses, switching tabs, and answering: the card that's there, an old one, too soon. What's
 * checked after every step is worked out here from what happened, never from what the module keeps:
 *
 * - **nothing is opened** but the very link on the card the person said yes to, which had been on screen long enough, in a tab on
 *   screen, with its document still there; or one the person gave *Always* for, where that may be used, its tab on screen;
 * - nothing is opened with no program for it;
 * - **no page gets more than the person gave:** cards and *Always* openings of a tab and what its page opened, never more than
 *   one and their clicks;
 * - **on http,** never without a click in that document just before;
 * - after *Not now*, that site and program never again in that document; *no app* once for a site in one;
 * - no card over a tab that isn't on screen, none from a document that's gone, none that waited too long;
 * - a typed address always has its card.
 *
 * `SIM_SEED=<n>` replays one seed with its whole trace.
 */
import { expect, it } from 'vitest';
import type { AppLink } from '../../src/main/app-links/address';
import { Asking, DEAD_MS, GESTURE_MS, WAIT_MS } from '../../src/main/app-links/asking';
import { forSeeds, invariant } from './sim-kit';

const SITES = ['https://a.example', 'https://b.example', 'http://c.example'] as const;
const PROGRAMS: Record<string, string | null> = { zoommtg: 'Zoom', zoomus: 'Zoom', mailto: 'Mail', nothing: null, nowhere: null };
const TABS = ['one', 'two', 'child'] as const;
type TabId = (typeof TABS)[number];

/** What the sim knows of a card the module made: when its tab last came on screen with it, and whose document asked. */
interface Seen {
  tab: TabId;
  link: AppLink;
  document: number;
  typed: boolean;
  shownAt: number | null;
}

it('whatever the order, nothing is opened without the person’s yes to it, and no page asks more than they gave', async () => {
  let opened = 0;
  let cards = 0;
  await forSeeds(400, async (sim) => {
    const { rng } = sim;
    let now = 1_000_000;
    const asking = new Asking<TabId>(() => now);
    const tabs = new Map(TABS.map((id) => [id, { document: 1, onScreen: false, clickedAt: -Infinity, quiet: new Set<string>(), there: true }]));
    /** Asks given and used, by group: `child` was opened by one's page. */
    const groupOf = (id: TabId) => (id === 'child' ? 'one' : id);
    const given = { one: 1, two: 1 };
    const used = { one: 0, two: 0 };
    asking.opened('one');
    asking.opened('two');
    asking.opened('child', 'one');
    const seen = new Map<number, Seen>();
    let asks = 0;
    /** What waits in each tab, as the sim has it: the last that was let in. */
    const waits = new Map<TabId, { link: AppLink; since: number; typed: boolean }>();

    /** An opened link is one of the two ways there are. */
    const check = (link: AppLink | null, from: { tab: TabId; card: Seen } | { tab: TabId; always: boolean }) => {
      if (!link) return;
      opened++;
      invariant(tabs.get(from.tab)!.onScreen, 'opened only from a tab on screen');
      invariant(PROGRAMS[link.kind] !== null, 'opened only with a program for it');
      if ('always' in from) return invariant(from.always, 'opened with no card only with Always');
      const { card } = from;
      expect(link, 'the card’s own link').toEqual(card.link);
      invariant(card.shownAt !== null && now - card.shownAt >= DEAD_MS, 'the card was there long enough to be meant');
      invariant(card.typed || card.document === tabs.get(from.tab)!.document, 'its document is still there');
    };

    for (let step = 0; step < 300; step++) {
      const id = rng.pick(TABS);
      const tab = tabs.get(id)!;
      const group = groupOf(id);
      const before = new Map(TABS.map((t) => [t, asking.card(t)?.id ?? null]));
      switch (rng.int(9)) {
        case 0:
        case 1:
        case 2: {
          // A page asks, each time for an address of its own.
          const kind = rng.pick(Object.keys(PROGRAMS));
          const origin = rng.pick(SITES);
          const secure = origin.startsWith('https:');
          const mayRemember = secure && rng.chance(0.7);
          const always = rng.chance(0.3);
          const link = { kind, address: `${kind}:${++asks}` };
          const program = PROGRAMS[kind]!;
          let looked = false;
          const now_ = asking.ask(id, { link, asker: { origin, secure, mayRemember }, program: () => ((looked = true), program), always: () => always });
          const card = asking.card(id);
          const made = card && card.id !== before.get(id) ? card : null;
          sim.log(`${step} ${id} asks ${link.address} of ${origin}${always && mayRemember ? ' (always)' : ''}: ${now_ ? 'opened' : made ? `card ${made.id}` : looked ? 'looked up' : 'no'}`);
          check(now_, { tab: id, always: always && mayRemember && program !== null });
          if (now_) expect(now_).toEqual(link);
          const held = waits.get(id);
          const holding = held && (tab.onScreen || now - held.since <= WAIT_MS);
          const quiet = `${origin}|${program}`;
          if (now_ || made) {
            invariant(!holding, 'one at a time');
            invariant(secure || now - tab.clickedAt <= GESTURE_MS, 'on http only with a click just before, in that document');
            invariant(!tab.quiet.has(quiet), 'quiet stays quiet');
            used[group]++;
          } else if (looked && !tab.onScreen && !tab.quiet.has(quiet)) {
            // Let in, waiting for the tab to be on screen.
            used[group]++;
            waits.set(id, { link, since: now, typed: false });
          }
          invariant(used[group] <= given[group], `never more than the person gave (${used[group]} of ${given[group]})`);
          if (made) {
            cards++;
            seen.set(made.id, { tab: id, link, document: tab.document, typed: false, shownAt: now });
            waits.set(id, { link, since: now, typed: false });
          }
          if ((now_ || made || looked) && program === null) tab.quiet.add(quiet);
          break;
        }
        case 3:
          asking.pressed(id);
          tab.clickedAt = now;
          // One at most is kept: a second click before the first was used gives none.
          given[group] = used[group] + 1;
          sim.log(`${step} ${id} clicked`);
          break;
        case 4:
          asking.committed(id);
          tab.document++;
          tab.clickedAt = -Infinity;
          tab.quiet.clear();
          if (!waits.get(id)?.typed) waits.delete(id);
          sim.log(`${step} ${id} has another document`);
          break;
        case 5: {
          // The person goes to another tab: one on screen at a time, sometimes two (a split).
          for (const other of TABS) {
            const on = other === id || (tabs.get(other)!.onScreen && rng.chance(0.3));
            const was = tabs.get(other)!;
            if (was.onScreen === on) continue;
            const wait = waits.get(other);
            const late = wait && on && now - wait.since > WAIT_MS;
            was.onScreen = on;
            const link = asking.shown(other, on);
            if (link) {
              expect(link, 'what waited').toEqual(wait?.link);
              invariant(on && !late, 'not after too long');
              check(link, { tab: other, always: true });
              waits.delete(other);
            }
            if (late) waits.delete(other);
            if (wait && !late && !link) wait.since = now;
            const card = asking.card(other);
            if (card) {
              invariant(on, 'a card only on screen');
              invariant(Boolean(wait) && !late, 'a card of what waited, not too long');
              const known = seen.get(card.id);
              if (known) known.shownAt = now;
              else {
                cards++;
                seen.set(card.id, { tab: other, link: wait!.link, document: was.document, typed: wait!.typed, shownAt: now });
              }
            }
          }
          sim.log(`${step} on screen: ${TABS.filter((t) => tabs.get(t)!.onScreen).join(', ')}`);
          break;
        }
        case 6: {
          // An answer: to the card that's there, or to one from before.
          const current = asking.card(id);
          const cardId = current && rng.chance(0.85) ? current.id : rng.int(Math.max(1, seen.size)) + 1;
          const yes = rng.chance(0.6);
          const card = seen.get(cardId);
          const link = asking.answer(id, cardId, yes);
          sim.log(`${step} ${id} answers card ${cardId} ${yes ? 'yes' : 'not now'}: ${link ? 'opened' : 'nothing'}`);
          invariant(!link || (yes && current?.id === cardId && card?.tab === id), 'opened only by a yes to the card that’s there');
          if (link) check(link, { tab: id, card: card! });
          const answered = current?.id === cardId && now - card!.shownAt! >= DEAD_MS;
          invariant(answered === (asking.card(id)?.id !== current?.id), 'answered once it may be, and only then');
          if (answered) {
            waits.delete(id);
            if (!yes && current.asker) tab.quiet.add(`${current.asker.origin}|${current.program}`);
          }
          break;
        }
        case 7: {
          const kind = rng.pick(Object.keys(PROGRAMS));
          const link = { kind, address: `${kind}:typed${step}` };
          asking.typed(id, link, PROGRAMS[kind]!);
          waits.set(id, { link, since: now, typed: true });
          const card = asking.card(id);
          invariant(!tab.onScreen || (card !== null && card.asker === null && card.kind === kind), 'a typed address has its card');
          if (card) seen.set(card.id, { tab: id, link, document: tab.document, typed: true, shownAt: now });
          sim.log(`${step} ${id} typed ${link.address}`);
          break;
        }
        default:
          now += rng.pick([1, 200, DEAD_MS - 1, DEAD_MS, GESTURE_MS, GESTURE_MS + 1, 60_000, WAIT_MS, WAIT_MS + 1]);
          sim.log(`${step} it's ${now}`);
      }
      for (const t of TABS) {
        const card = asking.card(t);
        if (!card) continue;
        invariant(tabs.get(t)!.onScreen, 'a card only over a tab on screen');
        const known = seen.get(card.id);
        invariant(known?.tab === t, 'a card the sim saw come, in its own tab');
        invariant(known!.typed || known!.document === tabs.get(t)!.document, 'never a card of a document that’s gone');
      }
    }
  });
  // The runs got somewhere.
  expect(cards).toBeGreaterThan(1000);
  expect(opened).toBeGreaterThan(500);
});
