/**
 * A manifest with 20,000 sites, and one that has as many already (S3 on #877): each is looked up, not held against each. Measured (2026-12-04, Windows
 * x64): about half a second. With each against each, 5,000 alone took one. Nothing caps what an installed manifest lists.
 */
import { expect, it } from 'vitest';
import { accessLines, accessOf, moreThan } from '../src/extension-access';

// Core compiles without DOM or Node types; both are globals where the tests run.
declare const performance: { now(): number };
declare const console: { log(...args: unknown[]): void };

const sites = (...patterns: string[]) => accessOf({ patterns, permissions: [] });
const many = (of: string) => Array.from({ length: 20_000 }, (_, i) => `https://${of}${i}.example/*`);

it('40,000 sites, beside 20,000 it has', () => {
  const started = performance.now();
  const [had, asked] = [sites(...many('a')), sites(...many('a'), ...many('b'))];
  const { rest } = accessLines(moreThan(had, asked), had)[0]!;
  const ms = performance.now() - started;
  console.log(`[perf] extension access: ${Math.round(ms)} ms`);
  expect(rest).toHaveLength(19_997);
  expect(ms).toBeLessThan(8_000);
});
