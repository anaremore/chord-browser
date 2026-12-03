/** When a link to another program is asked about, step by step (app-links/asking.ts, #712). Every order of them: app-link-asking.sim.test.ts. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Asker } from '../../src/main/app-links/asker';
import { Asking, DEAD_MS, GESTURE_MS, WAIT_MS, type Request } from '../../src/main/app-links/asking';

const A: Asker = { origin: 'https://a.example', secure: true, mayRemember: true };
const PLAIN: Asker = { origin: 'http://a.example', secure: false, mayRemember: false };
const ZOOM = { kind: 'zoommtg', address: 'zoommtg:join' };
const ZOOM_TOO = { kind: 'zoomus', address: 'zoomus:join' };
const MAIL = { kind: 'mailto', address: 'mailto:a@example.com' };
const PROGRAMS: Record<string, string> = { zoommtg: 'Zoom', zoomus: 'Zoom', mailto: 'Mail' };
const request = (link = ZOOM, more: Partial<Request> = {}): Request => ({ link, asker: A, program: () => PROGRAMS[link.kind] ?? null, always: () => false, ...more });

let now: number;
let asking: Asking<string>;
beforeEach(() => {
  now = 1_000_000;
  asking = new Asking(() => now);
  asking.opened('t');
  asking.shown('t', true);
});
const yes = (id = 't') => ((now += DEAD_MS), asking.answer(id, asking.card(id)!.id, true));
const no = (id = 't') => ((now += DEAD_MS), asking.answer(id, asking.card(id)!.id, false));

it('a join page: asked once with no click, and opened by the person’s yes alone', () => {
  expect(asking.ask('t', request())).toBeNull();
  expect(asking.card('t')).toEqual({ id: 1, kind: 'zoommtg', program: 'Zoom', asker: A });
  expect(yes()).toEqual(ZOOM);
  expect(asking.card('t')).toBeNull();
  // Not again by itself, whatever it does.
  asking.ask('t', request());
  asking.committed('t');
  asking.ask('t', request());
  expect(asking.card('t')).toBeNull();
  // A click, or a key: one more.
  asking.pressed('t');
  asking.ask('t', request());
  expect(asking.card('t')).not.toBeNull();
});

it('a click is one ask in all, not one with it and one after', () => {
  asking.ask('t', request());
  yes();
  asking.pressed('t');
  asking.ask('t', request());
  yes();
  now += GESTURE_MS * 2;
  asking.ask('t', request());
  expect(asking.card('t')).toBeNull();
});

it('what it opens is the card’s, though the page asked for another meanwhile; a card that’s gone opens nothing', () => {
  asking.ask('t', request());
  const { id } = asking.card('t')!;
  asking.pressed('t');
  asking.ask('t', request(MAIL));
  expect(asking.card('t')!.id).toBe(id);
  now += DEAD_MS;
  expect(asking.answer('t', id + 1, true)).toBeNull();
  expect(asking.answer('t', id, true)).toEqual(ZOOM);
  expect(asking.answer('t', id, true)).toBeNull();
});

it('its buttons do nothing for a moment, each time it shows', () => {
  asking.ask('t', request());
  const { id } = asking.card('t')!;
  now += DEAD_MS - 1;
  expect(asking.answer('t', id, true)).toBeNull();
  expect(asking.card('t')!.id).toBe(id);
  asking.shown('t', false);
  now += 1000;
  expect(asking.answer('t', id, true)).toBeNull();
  asking.shown('t', true);
  expect(asking.answer('t', id, true)).toBeNull();
  now += DEAD_MS;
  expect(asking.answer('t', id, true)).toEqual(ZOOM);
});

it('its document going takes the card, the gesture and what was quiet with it', () => {
  asking.ask('t', request());
  const { id } = asking.card('t')!;
  now += DEAD_MS;
  asking.committed('t');
  expect(asking.card('t')).toBeNull();
  expect(asking.answer('t', id, true)).toBeNull();
});

describe('on plain http', () => {
  it('only with a click or key in that document, for as long as it counts', () => {
    const plain = request(ZOOM, { asker: PLAIN });
    asking.ask('t', plain);
    expect(asking.card('t')).toBeNull();
    asking.pressed('t');
    now += GESTURE_MS + 1;
    asking.ask('t', plain);
    expect(asking.card('t')).toBeNull();
    asking.pressed('t');
    asking.committed('t');
    asking.ask('t', plain);
    expect(asking.card('t')).toBeNull();
    asking.pressed('t');
    now += GESTURE_MS;
    asking.ask('t', plain);
    expect(asking.card('t')!.asker).toEqual(PLAIN);
  });
});

describe('Not now', () => {
  it('that site and that program stay quiet for the document, by any kind of link; another program asks, and another document', () => {
    asking.ask('t', request());
    expect(no()).toBeNull();
    for (const link of [ZOOM, ZOOM_TOO]) {
      asking.pressed('t');
      asking.ask('t', request(link));
      expect(asking.card('t')).toBeNull();
    }
    // The click is still there for a mail link: what's refused takes none.
    asking.ask('t', request(MAIL));
    expect(asking.card('t')!.program).toBe('Mail');
    asking.committed('t');
    asking.pressed('t');
    asking.ask('t', request());
    expect(asking.card('t')!.program).toBe('Zoom');
  });

  it('another site in the same document (a redirect’s) is asked for by itself', () => {
    asking.ask('t', request());
    no();
    asking.pressed('t');
    asking.ask('t', request(ZOOM, { asker: { ...A, origin: 'https://b.example' } }));
    expect(asking.card('t')).not.toBeNull();
  });
});

it('no program for it: said once for a site in a document, whatever the kind, and opened by nothing', () => {
  const none = (kind: string) => request({ kind, address: `${kind}:x` });
  asking.ask('t', none('aa'));
  expect(asking.card('t')).toMatchObject({ kind: 'aa', program: null });
  expect(yes()).toBeNull();
  asking.pressed('t');
  asking.ask('t', none('bb'));
  expect(asking.card('t')).toBeNull();
  asking.ask('t', request());
  expect(asking.card('t')!.program).toBe('Zoom');
});

it('no program for it: once, though the first went without an answer', () => {
  const none = request({ kind: 'aa', address: 'aa:x' });
  asking.ask('t', none);
  asking.typed('t', MAIL, 'Mail');
  yes();
  asking.pressed('t');
  asking.ask('t', none);
  expect(asking.card('t')).toBeNull();
});

it('a card on screen stays until it’s answered, however long', () => {
  asking.ask('t', request());
  now += WAIT_MS * 3;
  expect(yes()).toEqual(ZOOM);
});

describe('a tab that isn’t on screen', () => {
  beforeEach(() => void asking.shown('t', false));

  it('waits, with nothing shown, and goes after a while', () => {
    asking.ask('t', request());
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
    asking.ask('t', request());
    now += WAIT_MS + 1;
    asking.pressed('t');
    asking.ask('t', request(MAIL));
    asking.shown('t', true);
    expect(asking.card('t')!.program).toBe('Mail');
  });
});

describe('Always', () => {
  const given = request(ZOOM, { always: () => true });

  it('opens with no card, once for each click all the same', () => {
    expect(asking.ask('t', given)).toEqual(ZOOM);
    expect(asking.card('t')).toBeNull();
    expect(asking.ask('t', given)).toBeNull();
    asking.pressed('t');
    expect(asking.ask('t', given)).toEqual(ZOOM);
  });

  it('is never looked at where it may not be used, nor with no program', () => {
    const always = vi.fn(() => true);
    expect(asking.ask('t', request(ZOOM, { always, asker: { ...A, mayRemember: false } }))).toBeNull();
    expect(asking.card('t')).not.toBeNull();
    asking.committed('t');
    asking.pressed('t');
    expect(asking.ask('t', request(ZOOM, { always, program: () => null }))).toBeNull();
    expect(always).not.toHaveBeenCalled();
  });

  it('in a tab that isn’t on screen it waits for that, and shows no card', () => {
    asking.shown('t', false);
    expect(asking.ask('t', given)).toBeNull();
    expect(asking.shown('t', true)).toEqual(ZOOM);
    expect(asking.card('t')).toBeNull();
    expect(asking.shown('t', true)).toBeNull();
    // Once.
    asking.shown('t', false);
    expect(asking.shown('t', true)).toBeNull();
  });
});

describe('an address the person typed', () => {
  it('takes the place of a page’s card, stays as a document comes, and goes as they go elsewhere', () => {
    asking.ask('t', request());
    asking.typed('t', MAIL, 'Mail');
    expect(asking.card('t')).toEqual({ id: 2, kind: 'mailto', program: 'Mail', asker: null });
    asking.committed('t');
    expect(yes()).toEqual(MAIL);
    asking.typed('t', MAIL, 'Mail');
    asking.left('t');
    expect(asking.card('t')).toBeNull();
  });

  it('is never counted as the page’s, and a no to it quiets no site', () => {
    asking.typed('t', ZOOM, 'Zoom');
    no();
    asking.ask('t', request());
    expect(asking.card('t')!.asker).toEqual(A);
  });
});

it('a tab a page opened by itself shares its one ask; one the person opened has its own', () => {
  asking.opened('child', 't');
  asking.shown('child', true);
  asking.ask('child', request());
  expect(asking.card('child')).not.toBeNull();
  asking.ask('t', request());
  expect(asking.card('t')).toBeNull();
  asking.opened('own');
  asking.shown('own', true);
  asking.ask('own', request());
  expect(asking.card('own')).not.toBeNull();
});

it('whether a page may ask takes nothing', () => {
  expect(asking.mayAsk('t', A)).toBe(true);
  expect(asking.mayAsk('t', PLAIN)).toBe(false);
  expect(asking.mayAsk('never', A)).toBe(false);
  asking.ask('t', request());
  expect(asking.mayAsk('t', A)).toBe(false);
  yes();
  expect(asking.mayAsk('t', A)).toBe(false);
  asking.pressed('t');
  expect(asking.mayAsk('t', PLAIN)).toBe(true);
});

it('a program is looked up only once the page may ask', () => {
  const program = vi.fn(() => 'Zoom');
  asking.ask('t', request(ZOOM, { program }));
  expect(program).toHaveBeenCalledOnce();
  asking.ask('t', request(ZOOM, { program }));
  yes();
  asking.ask('t', request(ZOOM, { program }));
  expect(program).toHaveBeenCalledOnce();
});

it('a tab that’s gone, or never was, has nothing', () => {
  asking.ask('t', request());
  asking.closed('t');
  for (const id of ['t', 'never']) {
    expect(asking.ask(id, request())).toBeNull();
    expect(asking.card(id)).toBeNull();
    expect(asking.answer(id, 1, true)).toBeNull();
    expect(asking.shown(id, true)).toBeNull();
    asking.pressed(id);
    asking.committed(id);
    asking.left(id);
    asking.typed(id, MAIL, 'Mail');
  }
});
