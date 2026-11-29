/**
 * #275 slice 1: frames of another origin of the site, read in their own worlds and put under their frames' lines. Driven
 * by a fake debugger: its frame tree, each owner's place, each frame's document origin and read.
 */
import type { SnapshotNode, SnapshotRead } from '@chord/core';
import { describe, expect, it } from 'vitest';
import { FRAME_KEY_BASE, isFrameKey, OTHER_FRAMES_MAX, otherFrameReadable, readOtherFrames, withoutFrameKeys, type FrameTarget, type OtherFramesDeps } from '../../src/main/control/frames-other';
import { SNAPSHOT_MAX_REFS } from '@chord/core';

interface FakeFrame {
  id: string;
  loader?: string;
  /** Its owner's place, as its parent's world reads it. */
  key: string;
  /** Its document's own origin (self.origin). */
  origin: string;
  /** What the snapshot script reads there. */
  read?: unknown;
  children?: FakeFrame[];
}

const TOP = 'https://www.example.com/checkout';

function fake(frames: FakeFrame[], opts: { left?: () => number; never?: () => readonly string[]; afterRead?: (id: string) => void } = {}) {
  const sent: string[] = [];
  const scripts: [string, number][] = [];
  const budgets: number[] = [];
  const all = new Map<string, FakeFrame>();
  const index = (list: FakeFrame[]) => list.forEach((f) => (all.set(f.id, f), index(f.children ?? [])));
  index(frames);
  const ctxFrame = new Map<number, string>();
  let ctx = 100;
  const treeOf = (f: FakeFrame): object => ({ frame: { id: f.id, loaderId: f.loader ?? `L-${f.id}` }, childFrames: (f.children ?? []).map(treeOf) });
  const top: FakeFrame = { id: 'top', key: '', origin: new URL(TOP).origin, children: frames };
  const send: OtherFramesDeps['send'] = async (method, params) => {
    sent.push(method);
    const p = (params ?? {}) as Record<string, unknown>;
    if (method === 'Page.getFrameTree') return { frameTree: treeOf(top) };
    if (method === 'Page.createIsolatedWorld') {
      ctxFrame.set(++ctx, p['frameId'] as string);
      return { executionContextId: ctx };
    }
    if (method === 'DOM.getFrameOwner') return { backendNodeId: [...all.keys()].indexOf(p['frameId'] as string) + 1 };
    if (method === 'DOM.resolveNode') return { object: { objectId: `o${p['backendNodeId'] as number}` } };
    if (method === 'Runtime.callFunctionOn') return { result: { value: [...all.values()][Number(String(p['objectId']).slice(1)) - 1]!.key } };
    if (method === 'Runtime.evaluate') {
      const f = all.get(ctxFrame.get(p['contextId'] as number)!)!;
      if (p['expression'] === 'self.origin') return { result: { value: f.origin } };
      const [origin, depth] = JSON.parse(p['expression'] as string) as [string, number];
      scripts.push([origin, depth]);
      const value = f.read;
      opts.afterRead?.(f.id);
      return { result: { value } };
    }
    return null;
  };
  const deps: OtherFramesDeps = { send, topUrl: TOP, never: opts.never ?? (() => []), script: (origin, depth, maxRefs) => (budgets.push(maxRefs), JSON.stringify([origin, depth])), keyFn: 'fn', timeLeft: opts.left ?? (() => 1000), worlds: new Map() };
  return { deps, sent, scripts, budgets };
}

const frameNode = (name: string, key: string, depth = 0): SnapshotNode => ({ depth, role: 'iframe', name, states: ['other-site'], frameAt: key });
const page = (nodes: SnapshotNode[]): SnapshotRead => ({ url: TOP, title: 'Checkout', nodes, cut: {} });
const pay = (extra: object[] = []) => ({ url: 'https://pay.example.com/card', title: 'Card', nodes: [{ depth: 0, role: 'textbox', name: 'Card number', key: 0, sid: 4 }, { depth: 0, role: 'button', name: 'Pay', key: 1, sid: 5 }, ...extra], cut: {} });

describe('frames of another origin of the site, read (#275, slice 1)', () => {
  it('nothing marked: not one debugger command (Fable’s SF7)', async () => {
    const { deps, sent } = fake([]);
    const read = page([{ depth: 0, role: 'heading', name: 'Checkout' }, { depth: 0, role: 'iframe', name: 'Ads', states: ['other-site'] }]);
    expect(await readOtherFrames(read, deps)).toBe(read);
    expect(sent).toEqual([]);
  });

  it('a frame of pay.example.com: read in its own world, under its line, where it’s from, with no ref (slice 1)', async () => {
    const { deps, scripts } = fake([{ id: 'F1', key: 'k1', origin: 'https://pay.example.com', read: pay() }]);
    const out = await readOtherFrames(page([{ depth: 0, role: 'heading', name: 'Checkout' }, frameNode('Payment', 'k1')]), deps);
    expect(out.nodes).toEqual([
      { depth: 0, role: 'heading', name: 'Checkout' },
      { depth: 0, role: 'iframe', name: 'Payment', from: 'pay.example.com' },
      { depth: 1, role: 'textbox', name: 'Card number' },
      { depth: 1, role: 'button', name: 'Pay' },
    ]);
    // Read with its own origin pinned, one frame deep.
    expect(scripts).toEqual([['https://pay.example.com', 1]]);
  });

  it('closed: an opaque origin (a sandbox, a CSP sandbox), the top’s own origin, another site, a Never host, a non-web one', async () => {
    for (const origin of ['null', 'https://www.example.com', 'https://evil.test', 'https://mail.example.com', 'file://', 'ftp://pay.example.com']) {
      const { deps, scripts } = fake([{ id: 'F1', key: 'k1', origin, read: pay() }], { never: () => ['mail.example.com'] });
      const out = await readOtherFrames(page([frameNode('Frame', 'k1')]), deps);
      expect(out.nodes, origin).toEqual([{ depth: 0, role: 'iframe', name: 'Frame', states: ['other-site'] }]);
      expect(scripts, origin).toEqual([]);
    }
  });

  it('at most 8 read, counting only frames that would be: the ninth says so, a closed one doesn’t count', async () => {
    const frames: FakeFrame[] = [{ id: 'X', key: 'kx', origin: 'null' }, ...Array.from({ length: OTHER_FRAMES_MAX + 1 }, (_, i) => ({ id: `F${i}`, key: `k${i}`, origin: `https://p${i}.example.com`, read: pay() }))];
    const { deps } = fake(frames);
    const out = await readOtherFrames(page([frameNode('Sandboxed', 'kx'), ...frames.slice(1).map((f) => frameNode(f.id, f.key))]), deps);
    const lines = out.nodes.filter((n) => n.role === 'iframe');
    expect(lines.filter((n) => n.from)).toHaveLength(OTHER_FRAMES_MAX);
    expect(lines.at(-1)!.states).toEqual(['too-many']);
    expect(lines[0]!.states).toEqual(['other-site']);
  });

  it('checked again after the read: another document in the frame, another owner, or now Never, and it’s dropped', async () => {
    // Another document (its loaderId) once read.
    const frames = { F1: { id: 'F1', key: 'k1', origin: 'https://pay.example.com', read: pay() } as FakeFrame };
    const b = fake([frames.F1], { afterRead: () => void (frames.F1.loader = 'L-new') });
    expect((await readOtherFrames(page([frameNode('Payment', 'k1')]), b.deps)).nodes).toEqual([{ depth: 0, role: 'iframe', name: 'Payment', states: ['other-site'] }]);
    // Another owner (the frame moved to another iframe's place).
    const moved = { id: 'F1', key: 'k1', origin: 'https://pay.example.com', read: pay() } as FakeFrame;
    const c = fake([moved], { afterRead: () => void (moved.key = 'k2') });
    expect((await readOtherFrames(page([frameNode('Payment', 'k1')]), c.deps)).nodes[0]!.from).toBeUndefined();
    // Never since the read began.
    let never: string[] = [];
    const d = fake([{ id: 'F1', key: 'k1', origin: 'https://pay.example.com', read: pay() }], { never: () => never, afterRead: () => void (never = ['pay.example.com']) });
    expect((await readOtherFrames(page([frameNode('Payment', 'k1')]), d.deps)).nodes).toEqual([{ depth: 0, role: 'iframe', name: 'Payment', states: ['other-site'] }]);
  });

  it('two owners at one place pair neither; a root that doesn’t show, or an origin that moved under the script, isn’t read', async () => {
    const twins = fake([
      { id: 'F1', key: 'k', origin: 'https://pay.example.com', read: pay() },
      { id: 'F2', key: 'k', origin: 'https://pay.example.com', read: pay() },
    ]);
    expect((await readOtherFrames(page([frameNode('A', 'k')]), twins.deps)).nodes[0]!.from).toBeUndefined();
    const hidden = fake([{ id: 'F1', key: 'k1', origin: 'https://pay.example.com', read: { hidden: true } }]);
    expect((await readOtherFrames(page([frameNode('A', 'k1')]), hidden.deps)).nodes).toEqual([{ depth: 0, role: 'iframe', name: 'A', states: ['not-shown'] }]);
    const wrong = fake([{ id: 'F1', key: 'k1', origin: 'https://pay.example.com', read: { wrongOrigin: true } }]);
    expect((await readOtherFrames(page([frameNode('A', 'k1')]), wrong.deps)).nodes).toEqual([{ depth: 0, role: 'iframe', name: 'A', states: ['other-site'] }]);
  });

  it('past the deadline: says out of time, and asks nothing more', async () => {
    let left = 1000;
    const { deps, sent } = fake([{ id: 'F1', key: 'k1', origin: 'https://pay.example.com', read: pay() }], { left: () => left });
    const read = page([frameNode('A', 'k1')]);
    // The deadline passes once the owners are paired.
    const send = deps.send;
    deps.send = async (m, p) => {
      const answer = await send(m, p);
      if (m === 'Runtime.callFunctionOn') left = 0;
      return answer;
    };
    expect((await readOtherFrames(read, deps)).nodes).toEqual([{ depth: 0, role: 'iframe', name: 'A', states: ['out-of-time'] }]);
    expect(sent).not.toContain('Runtime.evaluate');
  });

  it('nested: a frame of another origin inside an opened one is read in that one’s world, two deep; never under a closed one', async () => {
    const inner = { id: 'F2', key: 'k2', origin: 'https://inner.example.com', read: { url: 'x', nodes: [{ depth: 0, role: 'link', name: 'Help' }], cut: {} } };
    const { deps, scripts } = fake([
      { id: 'F1', key: 'k1', origin: 'https://pay.example.com', read: pay([{ depth: 0, role: 'iframe', name: 'Inner', states: ['other-site'], frameAt: 'k2' }]), children: [inner] },
      { id: 'F3', key: 'k3', origin: 'https://evil.test', children: [{ id: 'F4', key: 'k4', origin: 'https://deep.example.com', read: pay() }] },
    ]);
    const out = await readOtherFrames(page([frameNode('Payment', 'k1'), frameNode('Ads', 'k3')]), deps);
    expect(out.nodes.map((n) => [n.depth, n.role, n.name, n.from ?? n.states?.join()])).toEqual([
      [0, 'iframe', 'Payment', 'pay.example.com'],
      [1, 'textbox', 'Card number', undefined],
      [1, 'button', 'Pay', undefined],
      [1, 'iframe', 'Inner', 'inner.example.com'],
      [2, 'link', 'Help', undefined],
      [0, 'iframe', 'Ads', 'other-site'],
    ]);
    expect(scripts).toEqual([
      ['https://pay.example.com', 1],
      ['https://inner.example.com', 2],
    ]);
  });

  it('the pairing key never leaves main; the rules for a frame’s origin, on their own', () => {
    expect(withoutFrameKeys(page([frameNode('A', 'k1')])).nodes[0]).not.toHaveProperty('frameAt');
    expect(otherFrameReadable('https://pay.example.com', TOP, [])).toBe(true);
    expect(otherFrameReadable('https://www.example.com:8443', TOP, [])).toBe(true);
    expect(otherFrameReadable('https://www.example.com:8443', TOP, ['www.example.com:8443'])).toBe(false);
    expect(otherFrameReadable('null', TOP, [])).toBe(false);
    expect(otherFrameReadable('https://pay.example.com/x', TOP, [])).toBe(false);
  });

  it('slice 2: with a targets table, a frame’s keys in a span of their own, each with its frame, document, world and own key; the snapshot’s one ref budget', async () => {
    const { deps, budgets } = fake([
      { id: 'F1', key: 'k1', origin: 'https://pay.example.com', loader: 'L1', read: pay() },
      { id: 'F2', key: 'k2', origin: 'https://help.example.com', loader: 'L2', read: pay() },
    ]);
    const targets = new Map<number, FrameTarget>();
    deps.targets = targets;
    const top = page([{ depth: 0, role: 'button', name: 'Top', key: 0 }, frameNode('Payment', 'k1'), frameNode('Help', 'k2')]);
    const out = await readOtherFrames(top, deps);
    const keys = out.nodes.filter((n) => n.key !== undefined).map((n) => [n.name, n.key]);
    expect(keys).toEqual([
      ['Top', 0],
      ['Card number', FRAME_KEY_BASE],
      ['Pay', FRAME_KEY_BASE + 1],
      ['Card number', FRAME_KEY_BASE + 100_000],
      ['Pay', FRAME_KEY_BASE + 100_001],
    ]);
    expect(isFrameKey(0)).toBe(false);
    expect(isFrameKey(FRAME_KEY_BASE + 1)).toBe(true);
    expect(targets.get(FRAME_KEY_BASE + 1)).toMatchObject({ frameId: 'F1', loaderId: 'L1', origin: 'https://pay.example.com', key: 1 });
    expect(targets.get(FRAME_KEY_BASE + 100_000)).toMatchObject({ frameId: 'F2', loaderId: 'L2', key: 0 });
    // The two frames' worlds are their own.
    expect(targets.get(FRAME_KEY_BASE)!.contextId).not.toBe(targets.get(FRAME_KEY_BASE + 100_000)!.contextId);
    // No sid from a frame's world (its ids are its own): no ref kept across snapshots by one (slice 2's limit).
    expect(out.nodes.filter((n) => n.key !== undefined && isFrameKey(n.key)).every((n) => n.sid === undefined)).toBe(true);
    // Each frame's read gets what's left of the one budget.
    expect(budgets).toEqual([SNAPSHOT_MAX_REFS - 1, SNAPSHOT_MAX_REFS - 3]);
    // Without the table (slice 1's read, a tab of yours): no key at all inside.
    const plain = fake([{ id: 'F1', key: 'k1', origin: 'https://pay.example.com', read: pay() }]);
    expect((await readOtherFrames(page([frameNode('Payment', 'k1')]), plain.deps)).nodes.some((n) => n.key !== undefined)).toBe(false);
  });
});
