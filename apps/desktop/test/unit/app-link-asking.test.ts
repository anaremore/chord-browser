/** When a link to another program is asked about, step by step (app-links/asking.ts, #712). Every order of them: app-link-asking.sim.test.ts. */
import { beforeEach, describe, expect, it } from 'vitest';
import type { AppLink } from '../../src/main/app-links/address';
import type { Asker } from '../../src/main/app-links/asker';
import { Asking, DEAD_MS, GESTURE_MS, KINDS_KEPT, WAIT_MS } from '../../src/main/app-links/asking';

const A: Asker = { origin: 'https://a.example', secure: true, oneSite: true };
const B: Asker = { ...A, origin: 'https://b.example' };
const PLAIN: Asker = { origin: 'http://a.example', secure: false, oneSite: true };
const ZOOM = { kind: 'zoommtg', address: 'zoommtg:join' };
const ZOOM_TOO = { kind: 'zoomus', address: 'zoomus:join' };
const MAIL = { kind: 'mailto', address: 'mailto:a@example.com' };
const NONE = { kind: 'aa', address: 'aa:x' };
const PROGRAMS: Record<string, string> = { zoommtg: 'Zoom', zoomus: 'Zoom', mailto: 'Mail' };

let now: number;
let asking: Asking<string>;
beforeEach(() => {
  now = 1_000_000;
  asking = new Asking(() => now);
  asking.opened('t');
  asking.shown('t', true);
});
/** A page asks, its program's looked up at once. Whether there's a card for it. */
const ask = (id: string, link: AppLink = ZOOM, asker = A): boolean => {
  const pending = asking.request(id, link, asker);
  return pending !== null && asking.found(id, pending, PROGRAMS[link.kind] ?? null);
};
const enter = (id: string, link: AppLink) => {
  const pending = asking.entered(id, link);
  return pending !== null && asking.found(id, pending, PROGRAMS[link.kind] ?? null);
};
const yes = (id = 't') => ((now += DEAD_MS), asking.answer(id, asking.card(id)!.id, true));
const no = (id = 't') => ((now += DEAD_MS), asking.answer(id, asking.card(id)!.id, false));

it('a join page: asked once with no click, and opened by the person’s yes alone', () => {
  expect(ask('t')).toBe(true);
  expect(asking.card('t')).toEqual({ id: 1, kind: 'zoommtg', program: 'Zoom', asker: A });
  expect(yes()).toEqual({ link: ZOOM, program: 'Zoom', asker: A });
  expect(asking.card('t')).toBeNull();
  // Not again by itself, whatever it does; nor is anything looked up for it.
  expect(asking.request('t', MAIL, A)).toBeNull();
  expect(ask('t')).toBe(false);
  asking.committed('t');
  expect(ask('t')).toBe(false);
  // A click, or a key: one more.
  asking.pressed('t');
  expect(ask('t')).toBe(true);
});

it('a click is one ask in all, not one with it and one after', () => {
  ask('t');
  yes();
  asking.pressed('t');
  ask('t');
  yes();
  now += GESTURE_MS * 2;
  expect(ask('t')).toBe(false);
});

it('what it opens is the card’s, though the page asked for another meanwhile; a card that’s gone opens nothing', () => {
  ask('t');
  const { id } = asking.card('t')!;
  asking.pressed('t');
  expect(ask('t', MAIL)).toBe(false);
  expect(asking.card('t')!.id).toBe(id);
  now += DEAD_MS;
  expect(asking.answer('t', id + 1, true)).toBeNull();
  expect(asking.answer('t', id, true)!.link).toEqual(ZOOM);
  expect(asking.answer('t', id, true)).toBeNull();
});

it('its buttons do nothing for a moment, each time it shows, and as its window comes to the front', () => {
  ask('t');
  const { id } = asking.card('t')!;
  now += DEAD_MS - 1;
  expect(asking.answer('t', id, true)).toBeNull();
  expect(asking.card('t')!.id).toBe(id);
  asking.shown('t', false);
  now += 1000;
  expect(asking.answer('t', id, true)).toBeNull();
  asking.refocused('t');
  asking.shown('t', true);
  expect(asking.answer('t', id, true)).toBeNull();
  now += DEAD_MS;
  asking.refocused('t');
  expect(asking.answer('t', id, true)).toBeNull();
  expect(yes()!.link).toEqual(ZOOM);
});

it.each<[string, () => void]>([
  ['its document going', () => asking.committed('t')],
  ['the person going elsewhere', () => asking.left('t')],
  ['its tab closing', () => asking.closed('t')],
])('%s takes the card with it', (_, happens) => {
  ask('t');
  const { id } = asking.card('t')!;
  now += DEAD_MS;
  happens();
  expect(asking.card('t')).toBeNull();
  expect(asking.answer('t', id, true)).toBeNull();
});

it('on plain http: only with a click or key in that document, for as long as it counts', () => {
  expect(ask('t', ZOOM, PLAIN)).toBe(false);
  asking.pressed('t');
  now += GESTURE_MS + 1;
  expect(ask('t', ZOOM, PLAIN)).toBe(false);
  asking.pressed('t');
  asking.committed('t');
  expect(ask('t', ZOOM, PLAIN)).toBe(false);
  asking.pressed('t');
  now += GESTURE_MS;
  expect(ask('t', ZOOM, PLAIN)).toBe(true);
});

it('an unseen card waits no longer for its window having come to the front', () => {
  asking.shown('t', false);
  ask('t');
  now += WAIT_MS;
  asking.refocused('t');
  now += 1;
  asking.shown('t', true);
  expect(asking.card('t')).toBeNull();
});

describe('while its program is looked up', () => {
  it('nothing’s shown and no ask is taken; another request isn’t begun', () => {
    const pending = asking.request('t', ZOOM, A)!;
    expect(asking.card('t')).toBeNull();
    asking.pressed('t');
    expect(asking.request('t', MAIL, A)).toBeNull();
    expect(asking.found('t', pending, 'Zoom')).toBe(true);
    expect(asking.found('t', pending, 'Zoom')).toBe(false);
    expect(ask('t', MAIL)).toBe(false);
  });

  it.each<[string, () => void]>([
    ['another document comes', () => asking.committed('t')],
    ['the person goes elsewhere', () => asking.left('t')],
    ['the tab closes', () => asking.closed('t')],
    ['the person enters an address', () => void asking.entered('t', MAIL)],
  ])('%s: there’s no card for it, and the next is asked about', (_, happens) => {
    const pending = asking.request('t', ZOOM, A)!;
    happens();
    expect(asking.found('t', pending, 'Zoom')).toBe(false);
    expect(asking.card('t')).toBeNull();
  });

  it('two tabs with one ask between them: the first found has it', () => {
    asking.opened('child', 't');
    asking.shown('child', true);
    const [one, two] = [asking.request('t', ZOOM, A)!, asking.request('child', ZOOM, A)!];
    expect(asking.found('child', two, 'Zoom')).toBe(true);
    expect(asking.found('t', one, 'Zoom')).toBe(false);
  });
});

describe('Not now', () => {
  it('that program stays quiet for the document, by any kind of link; another program asks, and another document', () => {
    ask('t');
    expect(no()).toBeNull();
    for (const link of [ZOOM, ZOOM_TOO]) {
      asking.pressed('t');
      expect(ask('t', link)).toBe(false);
    }
    // The click is still there for a mail link: what's refused takes none.
    expect(ask('t', MAIL)).toBe(true);
    asking.committed('t');
    asking.pressed('t');
    expect(ask('t')).toBe(true);
  });

  // A page can send it through as many sites of its own as it likes (#765 r1, S2).
  it('is for every site a link in that document goes through', () => {
    ask('t');
    no();
    asking.pressed('t');
    expect(ask('t', ZOOM, B)).toBe(false);
  });

  it('each kind is looked up once between two clicks, however often it asks', () => {
    ask('t');
    no();
    asking.pressed('t');
    asking.found('t', asking.request('t', ZOOM, A)!, 'Zoom');
    expect(asking.request('t', ZOOM, A)).toBeNull();
    expect(asking.request('t', ZOOM, B)).toBeNull();
    asking.found('t', asking.request('t', ZOOM_TOO, A)!, 'Zoom');
    expect(asking.request('t', ZOOM_TOO, A)).toBeNull();
    // What opens it can be another one by the next click, or document.
    asking.pressed('t');
    expect(asking.found('t', asking.request('t', ZOOM, A)!, 'Other')).toBe(true);
    no();
    asking.pressed('t');
    asking.committed('t');
    expect(asking.found('t', asking.request('t', ZOOM, A)!, 'Zoom')).toBe(true);
  });

  it('kinds made up without end: so many are looked up, and more after the next click', () => {
    ask('t', NONE);
    yes();
    for (const _ of [1, 2]) {
      asking.pressed('t');
      let lookups = 0;
      for (let i = 0; i < 1000; i++) {
        const pending = asking.request('t', { kind: `k${i}`, address: `k${i}:x` }, A);
        if (pending) lookups++;
        if (pending) expect(asking.found('t', pending, null)).toBe(false);
      }
      expect(lookups).toBe(KINDS_KEPT);
    }
  });
});

describe('a program that couldn’t be looked up', () => {
  it('has no card and takes no ask; that kind isn’t tried again until a click', () => {
    expect(asking.unknown('t', asking.request('t', ZOOM, A)!)).toBe(true);
    expect(asking.card('t')).toBeNull();
    expect(asking.request('t', ZOOM, A)).toBeNull();
    expect(ask('t', MAIL)).toBe(true);
    no();
    asking.pressed('t');
    expect(ask('t')).toBe(true);
  });

  it('nothing’s said once it isn’t asked any more; an entered address leaves the page’s as they were', () => {
    const pending = asking.request('t', ZOOM, A)!;
    asking.committed('t');
    expect(asking.unknown('t', pending)).toBe(false);
    expect(asking.unknown('t', asking.entered('t', ZOOM)!)).toBe(true);
    expect(ask('t')).toBe(true);
  });
});

describe('no program for it', () => {
  it('is said once in a document, whatever the kind, and a yes opens nothing', () => {
    ask('t', NONE);
    expect(asking.card('t')).toMatchObject({ kind: 'aa', program: null });
    expect(yes()).toBeNull();
    asking.pressed('t');
    expect(ask('t', { kind: 'bb', address: 'bb:x' })).toBe(false);
    expect(ask('t')).toBe(true);
  });

  it('once, though the first went without an answer', () => {
    ask('t', NONE);
    enter('t', MAIL);
    yes();
    asking.pressed('t');
    expect(ask('t', NONE)).toBe(false);
  });

  it('is what a program with no name is, the person’s own address too', () => {
    asking.found('t', asking.request('t', ZOOM, A)!, '');
    expect(asking.card('t')!.program).toBeNull();
    asking.found('t', asking.entered('t', MAIL)!, '');
    expect(asking.card('t')!.program).toBeNull();
  });
});

describe('a tab that isn’t on screen', () => {
  beforeEach(() => void asking.shown('t', false));

  it('waits, with nothing shown, and goes after a while', () => {
    ask('t');
    expect(asking.card('t')).toBeNull();
    now += WAIT_MS;
    asking.shown('t', true);
    expect(asking.card('t')).not.toBeNull();
    asking.shown('t', false);
    now += WAIT_MS + 1;
    asking.shown('t', true);
    expect(asking.card('t')).toBeNull();
  });

  it('one that waited too long is no reason to drop the next', () => {
    ask('t');
    now += WAIT_MS + 1;
    asking.pressed('t');
    ask('t', MAIL);
    asking.shown('t', true);
    expect(asking.card('t')!.program).toBe('Mail');
  });
});

it('a card on screen stays until it’s answered, however long', () => {
  ask('t');
  now += WAIT_MS * 3;
  expect(yes()!.link).toEqual(ZOOM);
});

describe('an address the person entered', () => {
  it('takes the place of a page’s card, stays as a document comes, and goes as they go elsewhere', () => {
    ask('t');
    enter('t', MAIL);
    expect(asking.card('t')).toEqual({ id: 2, kind: 'mailto', program: 'Mail', asker: null });
    asking.committed('t');
    expect(yes()!.link).toEqual(MAIL);
    const pending = asking.entered('t', MAIL)!;
    asking.committed('t');
    expect(asking.found('t', pending, 'Mail')).toBe(true);
    asking.left('t');
    expect(asking.card('t')).toBeNull();
  });

  it('is never counted as the page’s, and a no to it quiets nothing', () => {
    enter('t', ZOOM);
    no();
    expect(ask('t')).toBe(true);
    expect(asking.card('t')!.asker).toEqual(A);
  });
});

describe('a tab a page opened', () => {
  it('has the same one ask, with a click or not: one click, one ask', () => {
    asking.pressed('t');
    for (const id of ['one', 'two']) {
      asking.opened(id, 't');
      asking.shown(id, true);
    }
    expect([ask('one'), ask('two'), ask('t')]).toEqual([true, false, false]);
  });

  it('has its own from the person’s first click in it, and gives its opener none', () => {
    asking.opened('child', 't');
    asking.shown('child', true);
    ask('t');
    no();
    asking.committed('t');
    asking.pressed('child');
    // The page that opened it asks first, before the click's own link.
    expect(ask('t')).toBe(false);
    expect(ask('child', MAIL)).toBe(true);
    asking.pressed('t');
    expect(ask('t')).toBe(true);
  });

  it.each([['closed by then', 'gone' as string | null], ['that isn’t known', null]])('by a tab %s: no ask, so a chain of popups has none', (_, by) => {
    asking.opened('child', by);
    asking.shown('child', true);
    expect(ask('child')).toBe(false);
    asking.pressed('child');
    expect(ask('child')).toBe(true);
  });
});

it('a tab told of twice (its page made again) has what it had', () => {
  ask('t');
  no();
  asking.opened('t');
  expect(ask('t')).toBe(false);
});

it('a tab that’s gone, or never was, has nothing', () => {
  ask('t');
  asking.closed('t');
  for (const id of ['t', 'never']) {
    expect(ask(id)).toBe(false);
    expect(asking.entered(id, MAIL)).toBeNull();
    expect(asking.card(id)).toBeNull();
    expect(asking.answer(id, 1, true)).toBeNull();
    expect(asking.unknown(id, { link: ZOOM, asker: A })).toBe(false);
    asking.shown(id, true);
    asking.refocused(id);
    asking.pressed(id);
    asking.committed(id);
    asking.left(id);
  }
});
