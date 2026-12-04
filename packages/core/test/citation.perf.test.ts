/**
 * Whether a citation stands for words of its sentence is asked once for each citation in a reply, with all that's before
 * it (#821): a reply full of citations, or of spaces, must not take longer for each than it takes to look at its end.
 */
import { describe, expect, it } from 'vitest';
import { citationIsQuoted } from '../src/assistant';

// Core compiles without DOM or Node types; both are globals where the tests run.
declare const performance: { now(): number };
declare const console: { log(...args: unknown[]): void };

const BUDGET_MS = 500;

describe('asking whether a citation is quoted', () => {
  it.each<[string, string, number]>([
    ['spaces and a word', `${' '.repeat(100_000)}x`, 2_000],
    // Spaces just before the citation are walked back over each time: far more of both than a reply holds.
    ['spaces at the end', `x${' '.repeat(100_000)}y${' '.repeat(100_000)}`, 200],
    ['citations and then a word', `${'[[t1:"a"]] '.repeat(10_000)}x`, 2_000],
  ])('asked of %s', (what, before, times) => {
    const from = performance.now();
    for (let i = 0; i < times; i++) citationIsQuoted(before, false);
    citationIsQuoted(before, true);
    const ms = performance.now() - from;
    console.log(`${what}: ${ms.toFixed(1)} ms`);
    expect(ms).toBeLessThan(BUDGET_MS);
  });
});
