/**
 * The asking (app-links/asking.ts) under seeded interleavings: tabs that open others, close and are told of twice, with pages that
 * ask over and over (by several kinds, sites and programs, some with none, on https and http), each program found after a while or
 * never, documents that come and go, and the person clicking, entering addresses, switching tabs and windows, and answering: the
 * card that's there, an old one, too soon. What's checked after every step is worked out here from what happened, never from what
 * the module keeps:
 *
 * - **nothing is opened** but the very link on the card the person said yes to, with a program for it, which had been on screen
 *   long enough, in a tab on screen, with its document still there;
 * - **no page gets more than the person gave:** each card of a page's takes one ask, and there's one to start with and one for the
 *   person's last click in a tab, shared only by the tabs its page opened and nobody clicked in since;
 * - **a card is what was asked,** by the document that's there: never of one that went, or that the person left;
 * - **on http,** never without a click in that document just before the request;
 * - after *Not now*, that site and program never again in that document; *no app* once for a site in one;
 * - no card over a tab that isn't on screen, nor of one that waited too long there;
 * - an address the person entered has its card, whatever the page does meanwhile.
 *
 * `SIM_SEED=<n>` replays one seed with its whole trace.
 */
import { expect, it } from 'vitest';
import type { AppLink } from '../../src/main/app-links/address';
import { Asking, DEAD_MS, GESTURE_MS, WAIT_MS, type Pending, type Yes } from '../../src/main/app-links/asking';
import { forSeeds, invariant } from './sim-kit';

const SITES = ['https://a.example', 'https://b.example', 'http://c.example'] as const;
const PROGRAMS: Record<string, string | null> = { zoommtg: 'Zoom', zoomus: 'Zoom', mailto: 'Mail', nothing: null, nowhere: '' };

/** An ask, as the person gave it: to a tab as it was opened by nobody, or by a click in it. */
interface Grant {
  used: boolean;
}

interface SimTab {
  grant: Grant;
  document: number;
  /** How many times the person has sent it elsewhere. */
  left: number;
  clickedAt: number;
  onScreen: boolean;
  quiet: Set<string>;
  /** The address the person entered whose card is still to come, or there. */
  entered: string | null;
}

/** A request the module let begin. */
interface Asked {
  tab: string;
  link: AppLink;
  origin: string | null;
  document: number;
  left: number;
  pending: Pending;
}

/** A card, as the sim saw it come. */
interface Seen extends Omit<Asked, 'pending'> {
  program: string | null;
  /** When it last came on screen, or its window to the front. */
  since: number;
}

it('whatever the order, nothing is opened without the person’s yes to it, and no page asks more than they gave', async () => {
  let opened = 0;
  let cards = 0;
  let voided = 0;
  await forSeeds(400, async (sim) => {
    const { rng } = sim;
    let now = 1_000_000;
    let asks = 0;
    let made = 0;
    const asking = new Asking<string>(() => now);
    const tabs = new Map<string, SimTab>();
    const lookups: Asked[] = [];
    const seen = new Map<number, Seen>();
    const said: { tab: string; yes: Yes; document: number; left: number; entered: boolean }[] = [];
    const fresh = (grant: Grant): SimTab => ({ grant, document: 0, left: 0, clickedAt: -Infinity, onScreen: false, quiet: new Set(), entered: null });
    const open = (by?: string | null) => {
      const id = `t${++made}`;
      asking.opened(id, by);
      tabs.set(id, fresh(by === undefined ? { used: false } : ((by !== null && tabs.get(by)?.grant) || { used: true })));
      return id;
    };
    open();
    open();

    /** A card there wasn't: what the sim knows of it, from the request it's for. */
    const comes = (id: string, from: Omit<Asked, 'pending'>, program: string | null) => {
      const tab = tabs.get(id)!;
      cards++;
      invariant(from.origin === null || (from.document === tab.document && from.left === tab.left), 'a card of the document that’s there, never one that went');
      const card = { ...from, program, since: now };
      waits.set(id, card);
    };
    /** What each tab has waiting, as the sim has it. */
    const waits = new Map<string, Seen>();
    const expire = (id: string) => {
      const wait = waits.get(id);
      if (wait && !tabs.get(id)!.onScreen && now - wait.since > WAIT_MS) {
        waits.delete(id);
        if (wait.origin === null) tabs.get(id)!.entered = null;
      }
    };

    for (let step = 0; step < 300; step++) {
      for (const id of tabs.keys()) expire(id);
      const id = rng.pick([...tabs.keys()]);
      const tab = tabs.get(id)!;
      // A card that's there is answered more often than not: else most are never reached.
      const what = asking.card(id) && rng.chance(0.4) ? 9 : rng.int(13);
      switch (what) {
        case 0:
        case 1:
        case 2: {
          const kind = rng.pick(Object.keys(PROGRAMS));
          const origin = rng.pick(SITES);
          const secure = origin.startsWith('https:');
          const link = { kind, address: `${kind}:${++asks}` };
          const pending = asking.request(id, link, { origin, secure, mayRemember: secure });
          sim.log(`${step} ${id} asks ${link.address} of ${origin}: ${pending ? 'looked up' : 'no'}`);
          if (!pending) break;
          invariant(!tab.grant.used, 'begun only with an ask there');
          invariant(secure || now - tab.clickedAt <= GESTURE_MS, 'on http only with a click just before, in that document');
          invariant(!waits.has(id), 'one at a time');
          lookups.push({ tab: id, link, origin, document: tab.document, left: tab.left, pending });
          break;
        }
        case 3:
        case 4:
        case 5: {
          // A program is found, in any order; some never are.
          if (lookups.length === 0) break;
          const [asked] = lookups.splice(rng.int(lookups.length), 1) as [Asked];
          const there = tabs.get(asked.tab);
          const program = PROGRAMS[asked.link.kind]! || null;
          const card = asking.found(asked.tab, asked.pending, PROGRAMS[asked.link.kind]!);
          sim.log(`${step} ${asked.tab}: ${asked.link.address} is ${program}: ${card ? 'a card' : 'nothing'}`);
          if (!card) {
            voided++;
            invariant(asked.origin !== null || !there || there.entered !== asked.link.address, 'an entered address has its card');
            break;
          }
          const what = `${asked.origin}|${program}`;
          if (asked.origin !== null) {
            invariant(!there!.grant.used, 'never more than the person gave');
            there!.grant.used = true;
            invariant(!there!.quiet.has(what), 'quiet stays quiet');
            if (program === null) there!.quiet.add(what);
          }
          comes(asked.tab, asked, program);
          break;
        }
        case 6:
          asking.pressed(id);
          tab.clickedAt = now;
          tab.grant = { used: false };
          sim.log(`${step} ${id} clicked`);
          break;
        case 7:
          asking.committed(id);
          tab.document++;
          tab.clickedAt = -Infinity;
          tab.quiet.clear();
          if (waits.get(id)?.origin) waits.delete(id);
          sim.log(`${step} ${id} has another document`);
          break;
        case 8: {
          // The person goes to another tab: one on screen, sometimes two (a split, another window).
          for (const [other, was] of tabs) {
            const on = other === id || (was.onScreen && rng.chance(0.3));
            asking.shown(other, on);
            if (was.onScreen === on) continue;
            was.onScreen = on;
            const wait = waits.get(other);
            if (wait) wait.since = now;
          }
          sim.log(`${step} on screen: ${[...tabs].filter(([, t]) => t.onScreen).map(([t]) => t).join(', ')}`);
          break;
        }
        case 9: {
          const current = asking.card(id);
          if (current && rng.chance(0.5)) now += DEAD_MS;
          const cardId = current && rng.chance(0.85) ? current.id : rng.int(Math.max(1, seen.size)) + 1;
          const yes = rng.chance(0.6);
          const wait = waits.get(id);
          const answer = asking.answer(id, cardId, yes);
          sim.log(`${step} ${id} answers card ${cardId} ${yes ? 'yes' : 'not now'}: ${answer ? 'opened' : 'nothing'}`);
          const answered = current !== null && current.id === cardId && now - wait!.since >= DEAD_MS;
          invariant((asking.card(id)?.id ?? null) === (answered ? null : (current?.id ?? null)), 'answered once it may be, and only then');
          if (answer) {
            opened++;
            invariant(answered && yes, 'opened only by a yes to the card that’s there, long enough to be meant');
            invariant(tab.onScreen, 'opened only from a tab on screen');
            invariant(answer.program !== '' && answer.program === PROGRAMS[answer.link.kind], 'opened only by the program on the card');
            expect(answer.link, 'the card’s own link').toEqual(wait!.link);
            said.push({ tab: id, yes: answer, document: tab.document, left: tab.left, entered: wait!.origin === null });
          }
          if (answered) {
            waits.delete(id);
            if (wait!.origin === null) tab.entered = null;
            else if (!answer) tab.quiet.add(`${wait!.origin}|${wait!.program}`);
          }
          break;
        }
        case 10: {
          if (rng.chance(0.5)) {
            const kind = rng.pick(Object.keys(PROGRAMS));
            const link = { kind, address: `${kind}:entered${step}` };
            lookups.push({ tab: id, link, origin: null, document: tab.document, left: tab.left, pending: asking.entered(id, link)! });
            tab.entered = link.address;
            sim.log(`${step} ${id} entered ${link.address}`);
          } else {
            asking.left(id);
            tab.left++;
            tab.entered = null;
            waits.delete(id);
            sim.log(`${step} ${id} left`);
          }
          break;
        }
        case 11: {
          // A page opens a tab (its own tab's known, closed by then, or nobody's), a tab closes, or is told of twice.
          const how = rng.int(5);
          if (how === 0 && tabs.size < 6) sim.log(`${step} ${open(rng.chance(0.7) ? id : rng.chance(0.5) ? null : 'gone')} opened, from ${id} or nobody`);
          else if (how === 1 && tabs.size > 2) {
            asking.closed(id);
            tabs.delete(id);
            waits.delete(id);
            sim.log(`${step} ${id} closed`);
          } else if (how === 2) asking.opened(id, rng.pick([undefined, null, ...tabs.keys()]));
          else if (how === 3) {
            asking.refocused(id);
            const wait = waits.get(id);
            if (wait && tab.onScreen) wait.since = now;
          } else if (said.length > 0) {
            // Another program has it by then: asked about again, if what asked is still there.
            const last = rng.pick(said);
            const there = tabs.get(last.tab);
            const before = waits.get(last.tab);
            asking.again(last.tab, last.yes, 'Other');
            const card = asking.card(last.tab);
            sim.log(`${step} ${last.tab} is asked again for ${last.yes.link.address}: ${card ? `card ${card.id}` : 'no'}`);
            if (!there || before) break;
            if (there.onScreen && card) {
              invariant(last.left === there.left && (last.entered || last.document === there.document), 'asked again only where it was asked');
              cards++;
              now += DEAD_MS;
              expect(asking.answer(last.tab, card.id, true)!.link).toEqual(last.yes.link);
            }
            // Off screen it can't be told whether one waits: the person goes elsewhere, and none does.
            asking.left(last.tab);
            there.left++;
            there.entered = null;
          }
          break;
        }
        default:
          now += rng.pick([1, 200, DEAD_MS - 1, DEAD_MS, GESTURE_MS, GESTURE_MS + 1, 60_000, WAIT_MS, WAIT_MS + 1]);
          sim.log(`${step} it's ${now}`);
      }
      for (const t of tabs.keys()) {
        expire(t);
        const card = asking.card(t);
        const wait = waits.get(t);
        const there = tabs.get(t)!;
        invariant(card === null || there.onScreen, 'a card only over a tab on screen');
        invariant(!there.onScreen || (card !== null) === (wait !== undefined), 'a card where there’s one to show, and only there');
        if (!card) continue;
        expect({ kind: card.kind, program: card.program, origin: card.asker?.origin ?? null }).toEqual({ kind: wait!.link.kind, program: wait!.program, origin: wait!.origin });
        const known = seen.get(card.id);
        if (known) invariant(known === wait, 'the same card');
        else seen.set(card.id, wait!);
      }
    }
  });
  // The runs got somewhere.
  expect(cards).toBeGreaterThan(1000);
  expect(opened).toBeGreaterThan(300);
  expect(voided).toBeGreaterThan(1000);
});
