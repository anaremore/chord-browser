import { describe, expect, it } from 'vitest';
import { apply, seedState, nodeOf, nodeIds, nodeList, restoreState, type Context, type NodeId, type PersistedState, type Repaired, type SidebarNode } from '@chord/core';
import { nodeWrites, opsFromPatches, type WriteOp } from '../src';

let n = 0;
const ctx: Context = { now: 5, newId: () => `id-${++n}` };
const state = seedState({ now: 1, newId: ctx.newId, theme: { stops: [{ l: 0.7, c: 0.1, h: 10 }], grain: 0.2, appearance: 'auto' }, homeUrl: 'https://h.test/' });
const windowId = Object.keys(state.windows)[0]!;

describe('opsFromPatches', () => {
  it('writes each touched entity once, with its latest value', () => {
    const result = apply(state, { t: 'tab.open', windowId, url: 'https://a.test/' }, ctx);
    const ops = opsFromPatches(result.patches, result.state);
    const newTab = nodeIds(result.state).find((id) => !nodeOf(state, id))!;
    // The tab it left records when it stopped being used.
    const left = state.windows[windowId]!.activeTab[state.windows[windowId]!.activeChordId]!;
    expect(ops.map((op) => `${op.k}:${op.id}`).sort()).toEqual([`node:${newTab}`, `node:${left}`, `window:${windowId}`].sort());
    expect(ops.find((op) => op.k === 'node' && op.id === newTab)!.value).toEqual(nodeOf(result.state, newTab));
  });

  it('turns removals into deletes and ignores engine-only state', () => {
    const tabId = nodeIds(state)[0]!;
    const loading = apply(state, { t: 'tab.live', nodeId: tabId, live: { loading: false } }, ctx);
    expect(opsFromPatches(loading.patches, loading.state)).toEqual([]);
    const closed = apply(state, { t: 'tab.close', windowId, nodeId: tabId }, ctx);
    expect(opsFromPatches(closed.patches, closed.state)).toContainEqual({ k: 'node', id: tabId, value: null });
  });

  it('writes a settings group as one value', () => {
    const result = apply(state, { t: 'settings.set', settings: { motion: { sidebar: false } } }, ctx);
    expect(opsFromPatches(result.patches, result.state)).toEqual([{ k: 'setting', id: 'motion', value: result.state.settings.motion }]);
  });
});

// #473 r1 (Fable's S3): restore's cut of a cycle is written, node by node as the app writes, so the next launch keeps
// it. Without the write, a later change to one member alone (its row written, the other's not) brings the cycle's
// old shape back: A, cut to the top, is inside B again.
describe('a cycle restore breaks stays broken on disk (#27)', () => {
  it('the cut is written; moving the other member out later, the next launch shows both where they were', () => {
    const seed = { now: 1, newId: ctx.newId, theme: { stops: [{ l: 0.7, c: 0.1, h: 10 }], grain: 0.2, appearance: 'auto' as const }, homeUrl: 'https://h.test/' };
    const chordId = Object.keys(state.chords)[0]!;
    const folder = (id: string, parentId: string): SidebarNode => ({ kind: 'folder', id, chordId, section: 'pinned', parentId, rank: 'a0', title: id, collapsed: false, createdAt: 0 }) as SidebarNode;
    /** chord.db's node rows, written one op at a time as Persistence does. */
    const rows = new Map<NodeId, SidebarNode>([folder('a', 'b'), folder('b', 'a')].map((node) => [node.id, node]));
    const write = (ops: readonly WriteOp[]) => {
      for (const op of ops) {
        if (op.k !== 'node') continue;
        if (op.value) rows.set(op.id, structuredClone(op.value as SidebarNode));
        else rows.delete(op.id);
      }
    };
    const launch = (repaired?: Repaired) => restoreState({ chords: Object.values(state.chords), nodes: [...rows.values()], windows: [], settings: {} } as PersistedState, seed, repaired);

    const repaired: Repaired = { nodes: [], settings: [] };
    let s = launch(repaired);
    expect(nodeOf(s, 'a')!.parentId).toBeNull();
    expect(repaired.nodes).toEqual(['a']);
    write(opsFromPatches(nodeWrites(repaired.nodes), s));
    // You drag B out to the top: B's row alone is written.
    const moved = apply(s, { t: 'node.move', nodeId: 'b', section: 'pinned', index: 0, parentId: null }, ctx);
    write(opsFromPatches(moved.patches, moved.state));
    s = launch();
    expect(nodeList(s).filter((node) => node.kind === 'folder').map((node) => [node.id, node.parentId]).sort()).toEqual([['a', null], ['b', null]]);
  });
});
