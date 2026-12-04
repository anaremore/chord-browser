/**
 * The asking (extensions/asking.ts; S24's checklist, A and B) under seeded interleavings: two extensions, one of them in two profiles, with
 * pages in three windows and workers, that ask over and over for what they have, what they list and what they don't, for sites that cover each other
 * and for every site, and that give some of it back; the person clicking in
 * them, answering the card that's there, an old one, or too soon; pages that are hidden, closed and replaced; windows that close; updates,
 * reloads and removals; yeses that take long, fail, or never end. Chord is told of a change late, or not at all. What's checked is worked out
 * here from what happened, never from what the module keeps:
 *
 * - **nothing is given** without the person's yes to a card for exactly that, which had been there 500 ms with nothing pressed in its window,
 *   to the extension as it was when it asked, whose page was still the one shown. The card says all that the yes gives beside what it has as you say it.
 *   Only what has no line goes without a card, and not without a click;
 * - **a yes** comes only to a page that's there, for what it has by then, whole;
 * - **never two cards** of one extension, nor in one window, nor beside another kind; and none while it's given something;
 * - **each card, and each gift without one,** has a click of its own, of the last 5 s, after its last card went;
 * - after *Not now* twice to a card, none that says the same, whatever was asked for;
 * - **everything asked is answered,** within 5 minutes and the time a yes takes.
 *
 * `SIM_SEED=<n>` replays one seed with its whole trace.
 */
import type { WindowId } from '@chord/core';
import { givenTogether, NOT_GIVEN, withGiven, type Given } from '@chord/core/extension-access';
import { expect, it, vi } from 'vitest';
import { CLICK_MS, DEAD_MS, ExtensionAsks, NO_CLICK, WAIT_MS, type Asker, type Running } from '../../src/main/extensions/asking';
import { forSeeds, invariant } from './sim-kit';

const SEEDS = Number(process.env['SIM_SEEDS']) || 600;
const OWN = { manifest_version: 3, permissions: ['storage'], optional_permissions: ['tabs', 'webNavigation', 'notifications', 'cookies', 'alarms', 'idle', 'downloads'], optional_host_permissions: ['https://*/*'] };
/** The second one can be given any site. */
const ANY_SITE = { ...OWN, optional_host_permissions: ['<all_urls>'] };
/** What's asked for, and what that would give: null for what can't be asked, and the third is the second extension's, where it's another. */
const ASKS: [object, Given | null, Given?][] = [
  [{ origins: ['https://a.example/path'] }, { sites: ['https://a.example/*'], permissions: [] }],
  [{ origins: ['https://a.example/*', 'https://b.example/*'], permissions: ['cookies'] }, { sites: ['https://a.example/*', 'https://b.example/*'], permissions: ['cookies'] }],
  [{ permissions: ['tabs'] }, { sites: [], permissions: ['tabs'] }],
  [{ permissions: ['tabs', 'storage', 'alarms'] }, { sites: [], permissions: ['alarms', 'tabs'] }],
  [{ origins: ['http://a.example/*'] }, null, { sites: ['http://a.example/*'], permissions: [] }],
  [{ permissions: ['tabs', 'downloads'] }, null],
  [{ permissions: ['alarms'] }, { sites: [], permissions: ['alarms'] }],
  [{ permissions: ['idle', 'storage'] }, { sites: [], permissions: ['idle'] }],
  // The same to whoever reads it, however it's asked.
  [{ origins: ['https://*/*'] }, { sites: ['https://*/*'], permissions: [] }],
  [{ origins: ['https://*/*', 'https://1.example/*'] }, { sites: ['https://*/*'], permissions: [] }],
  [{ origins: ['https://2.example/*', 'https://*/*'], permissions: ['idle'] }, { sites: ['https://*/*'], permissions: ['idle'] }],
  [{ origins: ['<all_urls>', 'https://a.example/*'] }, null, { sites: ['*://*/*'], permissions: [] }],
  [{ permissions: ['webNavigation'] }, { sites: [], permissions: ['webNavigation'] }],
  [{ permissions: ['webNavigation', 'notifications'] }, { sites: [], permissions: ['notifications', 'webNavigation'] }],
];
/** Whether it has that site already, by one that covers it. */
const hasSite = (given: Given, site: string) => given.sites.some((s) => s === site || s === '*://*/*' || (s === 'https://*/*' && site.startsWith('https:')));
const without = (gives: Given, given: Given): Given => ({ sites: gives.sites.filter((s) => !hasSite(given, s)), permissions: gives.permissions.filter((p) => !given.permissions.includes(p)) });
const ADDRESSES = ['tabs', 'webNavigation'];
/** What a person has to be told of `fresh`, beside what it has: each by the words that say it. */
const toSay = (fresh: Given, given: Given): string[] =>
  [
    ...fresh.sites.map((s) => (s.includes('://*/') ? 'every site' : new URL(s.replace('/*', '/')).host)),
    ...fresh.permissions.flatMap((p) => {
      if (p === 'cookies') return 'sign-ins';
      if (p === 'notifications') return 'notifications';
      return ADDRESSES.includes(p) && !ADDRESSES.some((a) => given.permissions.includes(a)) && !given.sites.includes('*://*/*') ? 'page you open' : [];
    }),
  ].sort();
const SAYS = ['every site', 'a.example', 'b.example', '1.example', '2.example', 'sign-ins', 'notifications', 'page you open'];
const IDS = ['a', 'b'].map((c) => c.repeat(32));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

interface SimExtension {
  profileId: string;
  id: string;
  installed: boolean;
  /** How many times it's been removed. */
  removed: number;
  /** Being updated, loaded or given something. */
  busy: boolean;
  load: number;
  version: number;
  given: Given;
  /** How many times it gave something back. */
  gaveBack: number;
  /** The person's last click in it, until it's used or a card of its own went. */
  click: number | null;
  /** *Not now*, by what the card said. */
  refused: Map<string, number>;
}
interface SimPage {
  of: SimExtension;
  window: WindowId;
  shown: boolean;
  there: boolean;
}
interface SimCard {
  id: number;
  of: SimExtension;
  asker: Asker;
  fresh: Given;
  /** Since it can have given some back: what it'd be given now, and what that would have to say. */
  now(): { fresh: Given; says: string[] };
  /** All of it, as it's read. */
  text: string;
  says: string[];
  window: WindowId;
  load: number;
  version: number;
  since: number;
}

it('whatever the order, nothing is given without a yes to a card for exactly that, and each card has a click of its own', async () => {
  vi.spyOn(console, 'error').mockReturnValue(undefined);
  const seen = { cards: 0, given: 0, quiet: 0, yes: 0, gone: 0, soon: 0, refused: 0, changed: 0, failed: 0 };
  await forSeeds(SEEDS, async (sim) => {
    const { rng } = sim;
    const now = () => Date.now();
    const extensions: SimExtension[] = [
      [IDS[0]!, 'p'],
      [IDS[1]!, 'p'],
      [IDS[0]!, 'q'],
    ].map(([id, profileId]) => ({ profileId: profileId!, id: id!, installed: true, removed: 0, busy: false, load: 1, version: 1, given: rng.chance(0.5) ? { sites: [], permissions: ['tabs'] } : NOT_GIVEN, gaveBack: 0, click: null, refused: new Map() }));
    const of = (asker: { profileId: string; id: string }) => extensions.find((e) => e.id === asker.id && e.profileId === asker.profileId)!;
    const windows = new Map<WindowId, { open: boolean; other: boolean; touched: number }>(['w1', 'w2', 'w3'].map((id) => [id as WindowId, { open: true, other: false, touched: -Infinity }]));
    const pages: SimPage[] = [];
    const cards = new Map<WindowId, SimCard>();
    const manifest = (e: SimExtension) => withGiven(e.id === IDS[1] ? ANY_SITE : OWN, e.given);
    /** What's being asked, as `ask` is called: its card, or its gift, can only be for that. */
    let asking: { asker: Asker; gives: Given; fresh: Given; click: number | null } | null = null;
    /** Yeses on their way: what may be given now, once. */
    const given = new Set<SimExtension>();
    const yeses: { of: SimExtension; fresh: Given; version: number }[] = [];
    let agent = false;
    let open = 0;

    let broken: unknown;
    const usesClick = () => {
      const e = of(asking!.asker);
      invariant(asking!.click !== null && now() - asking!.click <= CLICK_MS, 'a click of its own, of the last 5 s');
      invariant(!agent, 'nothing while an agent acts');
      invariant(e.installed && !e.busy, 'nothing while something of it runs');
      invariant(![...cards.values()].some((c) => c.of === e), 'one card for each extension');
      invariant(!given.has(e), 'none while it’s given something');
    };
    const there = (asker: Asker) => asker.page === null || (asker.page as SimPage).there;
    const stays = (asker: Asker, window: WindowId) => windows.get(window)!.open && (asker.page === null || ((asker.page as SimPage).there && (asker.page as SimPage).shown && (asker.page as SimPage).window === window));
    /** Its extension, its page, and what it would be given are as they were as it came. */
    const standing = (card: SimCard) => card.of.installed && !card.of.busy && card.of.load === card.load && stays(card.asker, card.window) && there(card.asker) && same(card.now(), { fresh: card.fresh, says: card.says });
    const went = (card: SimCard) => {
      cards.delete(card.window);
      card.of.click = null;
      if (asking && of(asking.asker) === card.of) asking.click = null;
    };

    const asks = new ExtensionAsks(
      {
        running: (asker): Running | null => {
          const e = of(asker);
          return e.installed && !e.busy ? { load: e.load, version: String(e.version), name: 'Page Helper', icon: null, manifest: manifest(e) } : null;
        },
        windowFor: (asker) => {
          const page = asker.page as SimPage | null;
          if (page) return page.there && page.shown && windows.get(page.window)!.open ? page.window : undefined;
          return [...windows].find(([, w]) => w.open)?.[0];
        },
        stays,
        isThere: there,
        hasOtherCard: (window) => windows.get(window)!.other,
        agentActs: () => agent,
        give: async (asker, more, version) => {
          const e = of(asker);
          // What's wrong here isn't taken for a yes that failed.
          const wrong = (check: () => void) => {
            try {
              check();
            } catch (error) {
              broken ??= error;
            }
          };
          const yes = yeses.findIndex((y) => y.of === e && same(y.fresh, more) && String(y.version) === version);
          if (yes >= 0) yeses.splice(yes, 1);
          else {
            wrong(() => {
              invariant(asking !== null, 'given with a yes, or as it’s asked for');
              usesClick();
              invariant(toSay(more, e.given).length === 0 && same(more, asking!.fresh), 'given without a card: only what has no line, as it was asked');
            });
            e.click = null;
            seen.quiet++;
          }
          const how = rng.int(10);
          sim.log(`  ${name(e)} is given ${JSON.stringify(more)}${how === 0 ? ', and that fails' : how === 1 ? ', and that throws' : ''}`);
          given.add(e);
          const { removed } = e;
          // Its turn comes, after another's of its own (index.ts's queue).
          if (rng.chance(0.3)) await new Promise((resolve) => setTimeout(resolve, rng.latency()));
          while (e.busy) await new Promise((resolve) => setTimeout(resolve, 100));
          e.busy = true;
          const wait = how === 2 ? 20_000 : rng.latency(800);
          await new Promise((resolve) => setTimeout(resolve, wait));
          e.busy = false;
          given.delete(e);
          // Taken out and in again, either way.
          e.load++;
          if (how === 1) throw new Error('It can’t be written.');
          // Removed meanwhile, or that and added again (index.ts's give).
          if (how === 0 || !e.installed || e.removed !== removed || String(e.version) !== version) return false;
          e.given = givenTogether(e.given, more);
          seen.given++;
          return true;
        },
        failed: () => void seen.failed++,
        cardsChanged: () => {
          for (const window of windows.keys()) {
            const card = asks.cardFor(window);
            const had = cards.get(window);
            if (had && card?.id !== had.id) went(had);
            if (!card || card.id === had?.id) continue;
            usesClick();
            const e = of(asking!.asker);
            invariant(stays(asking!.asker, window) && !windows.get(window)!.other, 'where its page is shown, and no other card is');
            invariant(!yeses.some((y) => y.of === e), 'none while it’s to be given something');
            const text = JSON.stringify(card.lines);
            invariant((e.refused.get(text) ?? 0) < 2, 'quiet after two that said the same');
            e.click = null;
            const { gives, fresh } = asking!;
            const says = toSay(fresh, e.given);
            cards.set(window, { id: card.id, of: e, asker: asking!.asker, fresh, now: () => ({ fresh: without(gives, e.given), says: toSay(without(gives, e.given), e.given) }), text, says, window, load: e.load, version: e.version, since: now() });
            seen.cards++;
            const read = card.lines.map((l) => l.text).join('; ');
            sim.log(`  card ${card.id} in ${window}: ${read}`);
            invariant(same(SAYS.filter((word) => read.includes(word)).sort(), [...new Set(says)]), 'it says what it’s for');
          }
        },
      },
      now,
    );
    const name = (e: SimExtension) => `${e.id[0]}/${e.profileId}`;
    /** Chord hears of it: at once, a little later, or never. */
    const heard = () => {
      const how = rng.int(10);
      if (how < 7) asks.look();
      else if (how < 9) setTimeout(() => asks.look(), rng.latency());
    };
    const addPage = () => void pages.push({ of: rng.pick(extensions), window: rng.pick([...windows.keys()]), shown: rng.chance(0.8), there: true });
    for (let i = 0; i < 4; i++) addPage();

    const steps: [number, () => void | Promise<void>][] = [
      [
        9,
        () => {
          const live = pages.filter((p) => p.there);
          const page = live.length > 0 && rng.chance(0.85) ? rng.pick(live) : null;
          const e = page?.of ?? rng.pick(extensions);
          // One that has something is often asked of beside it: what it has needn't be said then.
          const [request, givesMost, givesAny] = e.given !== NOT_GIVEN && rng.chance(0.4) ? ASKS.at(-1)! : rng.pick(ASKS);
          const gives = e.id === IDS[1] ? (givesAny ?? givesMost) : givesMost;
          const asker: Asker = { profileId: e.profileId, id: e.id, page };
          const fresh = gives && without(gives, e.given);
          const { gaveBack } = e;
          const has = fresh !== null && fresh.sites.length + fresh.permissions.length === 0;
          if (rng.chance(0.6)) {
            asks.clicked(e.profileId, e.id);
            e.click = now();
          }
          const at = now();
          const runs = e.installed && !e.busy;
          sim.log(`${name(e)} ${page ? `in ${page.window}${page.shown ? '' : ', hidden,'}` : 'its worker'} asks ${JSON.stringify(request)}${e.click === null ? '' : `, clicked ${now() - e.click} ms ago`}`);
          const mine = (asking = { asker, gives: gives ?? NOT_GIVEN, fresh: fresh ?? NOT_GIVEN, click: e.click });
          open++;
          const asked = asks.ask(asker, request);
          // Whatever it decides, it does at once.
          asking = null;
          // Used, whatever came of it, once it could have been asked for.
          if (runs && gives && !has) e.click = null;
          const answered = asked.then(
            (yes) => {
              open--;
              // A card's time, its turn's, and the slowest yes'.
              invariant(now() - at <= WAIT_MS + 5_000 + 20_000, 'answered in time');
              sim.log(`  ${name(e)} is told ${yes} for ${JSON.stringify(request)}`);
              if (!yes) return;
              seen.yes++;
              invariant(there(asker), 'a yes only to a page that’s there');
              invariant(gives !== null && (same(without(gives, e.given), NOT_GIVEN) || e.gaveBack !== gaveBack), 'a yes is to all of it, which it has, unless it gave some back meanwhile');
              invariant(!runs || !has || now() === at, 'what it has is a yes at once');
            },
            (error: Error) => {
              open--;
              invariant(now() === at, 'an error comes at once');
              if (error.message === NO_CLICK) {
                invariant(gives !== null && !has, 'only what could be asked for needs a click');
                invariant(agent || mine.click === null || at - mine.click > CLICK_MS, 'a click is heard');
              } else invariant(gives === null, `nothing wrong with it: ${error.message}`);
            },
          );
          void answered.catch((error) => void (broken ??= error));
        },
      ],
      [
        6,
        async () => {
          // The person answers: the card that's there, mostly once it can be, and sometimes just after its page went, which Chord hasn't heard of.
          const [window, card] = rng.pick([...cards, ...[...windows.keys()].map((w) => [w, null] as const)].slice(0, Math.max(1, cards.size + (rng.chance(0.2) ? 3 : 0))));
          const cardId = card && rng.chance(0.9) ? card.id : rng.int(seen.cards + 1);
          const allow = rng.chance(says);
          if (card && rng.chance(0.6)) await sim.advance(DEAD_MS);
          const its = card?.asker.page as SimPage | undefined;
          if (its && rng.chance(0.1)) its[rng.pick(['shown', 'there'] as const)] = false;
          const shown = cards.get(window);
          const right = shown?.id === cardId;
          const stands = right && standing(shown);
          const ready = right && now() >= Math.max(shown.since, windows.get(window)!.touched) + DEAD_MS;
          if (right && stands && ready && allow) yeses.push({ of: shown.of, fresh: shown.fresh, version: shown.version });
          if (right && stands && ready && !allow) {
            const times = (shown.of.refused.get(shown.text) ?? 0) + 1;
            shown.of.refused.set(shown.text, times);
            if (times === 2) seen.refused++;
          }
          if (right && stands && ready && allow) shown.of.refused.delete(shown.text);
          if (right && !stands) seen.gone++;
          if (right && stands && !ready) seen.soon++;
          sim.log(`${window} answers card ${cardId} ${allow ? 'yes' : 'not now'}${right ? '' : ', which it hasn’t got'}${stands || !right ? '' : ', whose page is gone'}${ready || !right ? '' : ', too soon'}`);
          asks.respond(window, cardId, allow);
          // A press before it does anything, on whichever card: the wait begins anew, so a double click is no answer.
          const left = cards.get(window);
          if (left && now() < Math.max(left.since, windows.get(window)!.touched) + DEAD_MS) windows.get(window)!.touched = now();
          invariant(!right || (asks.cardFor(window)?.id === cardId) === (stands && !ready), 'answered once it may be, and only then');
        },
      ],
      [
        4,
        () => {
          const e = rng.pick(extensions);
          asks.clicked(e.profileId, e.id);
          e.click = now();
          sim.log(`clicked in ${name(e)}`);
        },
      ],
      [
        2,
        () => {
          const window = rng.pick([...windows.keys()]);
          const card = cards.get(window);
          const w = windows.get(window)!;
          const moved = rng.chance(0.3);
          if (moved || (card && now() < Math.max(card.since, w.touched) + DEAD_MS)) w.touched = now();
          if (moved) asks.moved(window);
          else asks.touched(window);
          sim.log(`${window}: ${moved ? 'its card moved' : 'a key or a click'}`);
        },
      ],
      [
        3,
        () => {
          const page = rng.pick(pages);
          const how = rng.int(3);
          if (how === 0) page.there = false;
          else if (how === 1) page.shown = !page.shown;
          else page.window = rng.pick([...windows.keys()]);
          sim.log(`a page of ${name(page.of)}: ${['closed, or another in its place', page.shown ? 'shown' : 'hidden', `in ${page.window}`][how]}`);
          heard();
          if (pages.filter((p) => p.there).length < 4) addPage();
        },
      ],
      [
        4,
        () => {
          // `permissions.remove`: the record and Chord's checks at once, with no load.
          const up = [...cards.values()].map((c) => c.of).filter((of) => of.given.sites.length + of.given.permissions.length > 0);
          const e = up.length > 0 ? rng.pick(up) : rng.pick(extensions);
          const all = [...e.given.sites, ...e.given.permissions];
          if (!e.installed || all.length === 0) return;
          const less = rng.pick(all);
          e.given = { sites: e.given.sites.filter((s) => s !== less), permissions: e.given.permissions.filter((p) => p !== less) };
          e.gaveBack++;
          sim.log(`${name(e)} gives back ${less}`);
          if ([...cards.values()].some((c) => c.of === e && !same(c.now(), { fresh: c.fresh, says: c.says }))) seen.changed++;
          heard();
        },
      ],
      [
        1,
        () => {
          const [id, w] = rng.pick([...windows]);
          if (rng.chance(0.6)) w.open = !w.open;
          // Its own kind of card comes over ours, or goes: only what's asked after that minds.
          else w.other = !w.other;
          sim.log(`${id} is ${w.open ? 'open' : 'closed'}${w.other ? ', with another card' : ''}`);
          heard();
        },
      ],
      [
        2,
        () => {
          const e = rng.pick(extensions);
          if (e.busy) return;
          const how = rng.int(4);
          if (how === 0) {
            e.installed = !e.installed;
            if (!e.installed) e.removed++;
            if (e.installed) Object.assign(e, { load: e.load + 1, given: NOT_GIVEN });
          } else if (how === 1) e.load++;
          else if (!asks.holds(e.profileId, e.id) || rng.chance(0.2)) {
            e.busy = true;
            const card = [...cards.values()].some((c) => c.of === e);
            setTimeout(() => {
              e.busy = false;
              e.load++;
              e.version++;
              sim.log(`${name(e)} is updated`);
              if (card) asks.look();
            }, rng.latency(2_000));
          } else return;
          sim.log(`${name(e)} is ${[e.installed ? 'added again' : 'removed', 'loaded again, by itself', 'being updated', 'being updated'][how]}`);
          heard();
        },
      ],
      [
        1,
        () => {
          agent = !agent && rng.chance(0.4);
          sim.log(`an agent ${agent ? 'acts' : 'rests'}`);
        },
      ],
      [6, () => sim.advance(rng.pick([1, 50, DEAD_MS - 1, DEAD_MS, DEAD_MS, 1_000, CLICK_MS, CLICK_MS + 1]))],
      [0.2, () => sim.advance(rng.pick([WAIT_MS - 1, WAIT_MS]))],
    ];
    /** How often this person says yes. */
    const says = rng.pick([0.1, 0.6, 0.9]);
    const total = steps.reduce((sum, [weight]) => sum + weight, 0);
    for (let step = 0; step < 150; step++) {
      let at = rng.next() * total;
      // A card that's there is answered more often than not: else most are never reached.
      const next = cards.size > 0 && rng.chance(0.25) ? steps[1]! : steps.find(([weight]) => (at -= weight) < 0)!;
      await next[1]();
      // Sometimes the next thing happens in the same turn.
      if (rng.chance(0.7)) await sim.advance(0);
      if (broken) throw broken;
      const up = [...windows.keys()].flatMap((w) => asks.cardFor(w) ?? []);
      invariant(same(up.map((c) => c.id), [...windows.keys()].flatMap((w) => cards.get(w)?.id ?? [])), 'Chord was told of every card that came and went');
      invariant(new Set([...cards.values()].map((c) => c.of)).size === cards.size, 'one card for each extension');
      invariant([...cards.values()].every((c) => asks.holds(c.of.profileId, c.of.id) && now() - c.since < WAIT_MS), 'held while its card is up, 5 minutes at most');
      if (rng.chance(0.4)) continue;
      asks.look();
      invariant([...cards.values()].every(standing), 'no card whose page, or extension, isn’t there as it was');
    }
    agent = false;
    await sim.advance(WAIT_MS + 60_000);
    if (broken) throw broken;
    invariant(yeses.length === 0, 'a yes is given');
    invariant(open === 0 && cards.size === 0, 'everything asked is answered');
    invariant(extensions.every((e) => !asks.holds(e.profileId, e.id)), 'nothing is held for good');
  });
  // The runs got somewhere.
  if (process.env['SIM_SEEDS']) console.log(seen);
  for (const [what, count] of Object.entries(seen)) expect(count, what).toBeGreaterThan(SEEDS / 10);
}, 600_000);
