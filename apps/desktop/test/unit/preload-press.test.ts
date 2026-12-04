/** One press, one thing asked (S21 slice 4, preload/press.ts). */
import { expect, it } from 'vitest';
import { ACTIVE_MS, OnePress, PRESS_MS } from '../../src/preload/press';

function setup() {
  const world = { now: 10_000, active: false };
  const one = new OnePress(() => world.now, () => world.active);
  const later = (ms: number) => void (world.now += ms);
  const mine = (type: string, more: { repeat?: boolean; detail?: number } = {}) => one.hear({ type, isTrusted: true, ...more });
  return { world, one, later, mine };
}
type T = ReturnType<typeof setup>;
const mouse = (t: T, held = 80) => (t.mine('pointerdown'), t.later(held), t.mine('pointerup'), t.mine('click', { detail: 1 }));
const enter = (t: T) => (t.mine('keydown'), t.mine('click'), t.later(60), t.mine('keyup'));
const space = (t: T, held = 80) => (t.mine('keydown'), t.later(held), t.mine('keyup'), t.mine('click'));

it.each<[string, (t: T) => void]>([
  ['the mouse', (t) => mouse(t)],
  ['the mouse, held down for three seconds', (t) => mouse(t, 3000)],
  ['Enter', enter],
  ['Space', (t) => space(t)],
  ['Space, held down for three seconds', (t) => space(t, 3000)],
  ['a screen reader, with a click and nothing before it', (t) => t.mine('click')],
])('%s: one press, and one thing asked', (_what, press) => {
  const t = setup();
  t.world.active = true;
  for (let i = 0; i < 3; i++) {
    press(t);
    expect([t.one.take(), t.one.take()]).toEqual([true, false]);
    t.later(300);
    expect(t.one.take()).toBe(false);
  }
  t.later(2000);
  press(t);
  t.later(PRESS_MS + 1);
  expect(t.one.take()).toBe(false);
});

it('used on its way down, it isn’t there again as it goes up; a key that’s held is one press', () => {
  const t = setup();
  t.mine('pointerdown');
  expect(t.one.take()).toBe(true);
  t.later(50);
  t.mine('pointerup');
  t.mine('click', { detail: 1 });
  expect(t.one.take()).toBe(false);
  t.mine('keydown');
  t.mine('click');
  expect(t.one.take()).toBe(true);
  for (let i = 0; i < 40; i++) {
    t.later(35);
    t.mine('keydown', { repeat: true });
    t.mine('click');
    expect(t.one.take()).toBe(false);
  }
  t.mine('keyup');
  expect(t.one.take()).toBe(false);
});

it('a script’s events are none, and neither is being active for a press we saw', () => {
  const t = setup();
  for (const type of ['pointerdown', 'keydown', 'click']) t.one.hear({ type, isTrusted: false });
  expect(t.one.take()).toBe(false);
  mouse(t);
  t.world.active = true;
  expect(t.one.take()).toBe(true);
  for (let i = 0; i < 5; i++) {
    t.later(900);
    expect(t.one.take()).toBe(false);
  }
});

it('a press that made no event at all: Chromium’s word is taken, once for as long as that lasts', () => {
  const t = setup();
  t.world.active = true;
  expect([t.one.take(), t.one.take()]).toEqual([true, false]);
  t.later(ACTIVE_MS - 1);
  expect(t.one.take()).toBe(false);
  t.later(1);
  expect(t.one.take()).toBe(true);
  t.later(ACTIVE_MS);
  t.world.active = false;
  expect(t.one.take()).toBe(false);
});
