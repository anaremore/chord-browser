/**
 * Walking up a node's parents, on trees built to be slow (#480): isWithin through a 100,000-deep chain, and through a
 * 100,000-long cycle (damaged state: counted as within). Each is held to 2 s, far over what it takes, so a walk that
 * stops being bounded fails. Budgets run alone, in `pnpm test:perf` (issue #85).
 *
 * The plain walk, on a plain state. Callers pass Immer drafts (through `apply`), where each step costs more: a
 * 100,000-deep move through `apply` took about 1.2 s (#482 r1, Fable). Not timed here at that size.
 */
import { describe, expect, it } from 'vitest';
import { emptyState, isWithin, setNode, type SidebarNode, type State } from '../src';

// Core compiles without DOM or Node types; both are globals where the tests run.
declare const performance: { now(): number };
declare const console: { log(...args: unknown[]): void };

const BUDGET_MS = 2000;
const N = 100_000;
const folder = (id: string, parentId: string | null): SidebarNode => ({ kind: 'folder', id, chordId: 'c1', section: 'pinned', parentId, rank: 'a0', title: id, collapsed: false, createdAt: 0 }) as SidebarNode;

function chain(loop: boolean): State {
  const state = emptyState();
  for (let i = 0; i < N; i++) setNode(state, folder(`d${i}`, i === 0 ? (loop ? `d${N - 1}` : null) : `d${i - 1}`));
  return state;
}

describe('isWithin on parents built to be slow (#480)', () => {
  it(`a ${N.toLocaleString('en-US')}-deep chain: in under ${BUDGET_MS} ms`, () => {
    const state = chain(false);
    const started = performance.now();
    expect(isWithin(state, `d${N - 1}`, 'd0')).toBe(true);
    expect(isWithin(state, `d${N - 1}`, 'nowhere')).toBe(false);
    const ms = performance.now() - started;
    console.log(`a deep chain: ${ms.toFixed(1)} ms`);
    expect(ms).toBeLessThan(BUDGET_MS);
  });

  it(`a ${N.toLocaleString('en-US')}-long cycle: counted as within, in under ${BUDGET_MS} ms`, () => {
    const state = chain(true);
    const started = performance.now();
    expect(isWithin(state, 'd5', 'nowhere')).toBe(true);
    const ms = performance.now() - started;
    console.log(`a long cycle: ${ms.toFixed(1)} ms`);
    expect(ms).toBeLessThan(BUDGET_MS);
  });
});
