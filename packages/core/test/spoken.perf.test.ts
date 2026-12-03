/** A dictation tidied on Electron's main thread (#811): its time goes with its length, whatever is in it. Two regular expressions once took 5.6 s for 100,000 spaces. */
import { expect, it } from 'vitest';
import { tidySpoken } from '../src/spoken';

// Core compiles without DOM types; it's a global where the tests run.
declare const performance: { now(): number };

it.each([
  ['words of all kinds, 36,000', `${'um and the one hundred and twenty three example dot com slash '.repeat(3000)}end`],
  ['spaces inside', `the and that${' '.repeat(100_000)}a`],
  ['spaces at the end', `the and that a${' '.repeat(100_000)}`],
  ['marks', `the and that ${'.'.repeat(100_000)}a`],
  ['a number that never ends', `the and that ${'hundred and '.repeat(10_000)}five dollars`],
  ['an address that never ends', `the and that go to ${'foo dot '.repeat(10_000)}com`],
  ['amounts that are written, 20,000', 'they paid five dollars for all of that and '.repeat(20_000)],
  ['addresses that are written, 20,000', 'they go to example dot com and '.repeat(20_000)],
  ['amounts one after another', 'the and that '.concat('five dollars '.repeat(10_000))],
])('%s', (_what, text) => {
  tidySpoken('warm up: go to example dot com, um, and pay them five dollars');
  let best = Infinity;
  for (let i = 0; i < 3; i++) {
    const began = performance.now();
    tidySpoken(text);
    best = Math.min(best, performance.now() - began);
  }
  expect(best).toBeLessThan(400);
});
