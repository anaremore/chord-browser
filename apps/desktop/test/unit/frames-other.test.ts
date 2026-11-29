/**
 * #275 slice 1: frames of another origin of the site, read in their own worlds and put under their frames' lines. Driven
 * by a fake debugger: its frame tree, each owner's place, each frame's document origin and read.
 */
import type { SnapshotNode, SnapshotRead } from '@chord/core';
import { describe, expect, it } from 'vitest';
import { OTHER_FRAMES_MAX, otherFrameReadable, readOtherFrames, withoutFrameKeys, type OtherFramesDeps } from '../../src/main/control/frames-other';

interface FakeFrame {
  id: string;
  loader?: string;
  /** Its owner's place, as its parent's world reads it (null: not shown, or under a closed root). */
  key: string | null;
  /** Its address in the tree (its URL's, not its document's origin). */
  url?: string;
  /** Its world's first evaluate fails (the world gone with a document since). */
  stale?: boolean;
  /** Its document's own origin (self.origin). */
  origin: string;
  /** What the snapshot script reads there. */
  read?: unknown;
  children?: FakeFrame[];
}

const TOP = 'https://www.example.com/checkout';

function fake(frames: FakeFrame[], opts: { left?: () => number; never?: () => readonly string[]; afterRead?: (id: string) => void; top?: { url?: string; loader?: string }; noTree?: boolean; staleOwnerWorld?: boolean } = {}) {
  const sent: string[] = [];
  const scripts: [string, number][] = [];
  const all = new Map<string, FakeFrame>();
  const index = (list: FakeFrame[]) => list.forEach((f) => (all.set(f.id, f), index(f.children ?? [])));
  index(frames);
  const ctxFrame = new Map<number, string>();
  let ctx = 100;
  const topUrl = () => opts.top?.url ?? TOP;
  const treeOf = (f: FakeFrame): object => ({ frame: { id: f.id, loaderId: f.id === 'top' ? (opts.top?.loader ?? 'L-top') : (f.loader ?? `L-${f.id}`), url: f.id === 'top' ? topUrl() : (f.url ?? `${f.origin === 'null' ? 'https://pay.example.com' : f.origin}/x`) }, childFrames: (f.children ?? []).map(treeOf) });
  const top: FakeFrame = { id: 'top', key: '', origin: new URL(TOP).origin, children: frames };
  const send: OtherFramesDeps['send'] = async (method, params) => {
    sent.push(method);
    const p = (params ?? {}) as Record<string, unknown>;
    if (method === 'Page.getFrameTree') return opts.noTree ? null : { frameTree: treeOf(top) };
    if (method === 'Page.createIsolatedWorld') {
      ctxFrame.set(++ctx, p['frameId'] as string);
      return { executionContextId: ctx };
    }
    if (method === 'DOM.getFrameOwner') return { backendNodeId: [...all.keys()].indexOf(p['frameId'] as string) + 1 };
    if (method === 'DOM.resolveNode') {
      // The owner's world gone with its document once (#451 round 2's nit): its first resolve fails.
      if (opts.staleOwnerWorld) {
        opts.staleOwnerWorld = false;
        return null;
      }
      return { object: { objectId: `o${p['backendNodeId'] as number}` } };
    }
    if (method === 'Runtime.callFunctionOn') return { result: { value: [...all.values()][Number(String(p['objectId']).slice(1)) - 1]!.key } };
    if (method === 'Runtime.evaluate') {
      const f = all.get(ctxFrame.get(p['contextId'] as number)!)!;
      if (f.stale) {
        f.stale = false;
        return null;
      }
      if (p['expression'] === 'self.origin') return { result: { value: f.origin } };
      const [origin, depth] = JSON.parse(p['expression'] as string) as [string, number];
      scripts.push([origin, depth]);
      const value = f.read;
      opts.afterRead?.(f.id);
      return { result: { value } };
    }
    return null;
  };
  // The top's walk's world (4400), as the debugger names it: found again (another id) when asked fresh.
  let walk = 50;
  const deps: OtherFramesDeps = { send, topUrl: TOP, never: opts.never ?? (() => []), script: (origin, depth) => JSON.stringify([origin, depth]), keyFn: 'fn', timeLeft: opts.left ?? (() => 1000), worlds: new Map(), token: 'tok', topWorld: async (_top, fresh) => (fresh ? ++walk : walk) };
  return { deps, sent, scripts };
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
    const out = await readOtherFrames(page([frameNode('Sandboxed', 'kx'), ...frames.slice(1).map((f) => frameNode(f.id, f.key!))]), deps);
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

  describe('#451 round 1', () => {
    it('out of time before the pairing (no tree, or the deadline lost waiting for the debugger): said so, never “another site” (S2)', async () => {
      const none = fake([{ id: 'F1', key: 'k1', origin: 'https://pay.example.com', read: pay() }], { noTree: true });
      expect((await readOtherFrames(page([frameNode('A', 'k1')]), none.deps)).nodes).toEqual([{ depth: 0, role: 'iframe', name: 'A', states: ['out-of-time'] }]);
      const late = fake([{ id: 'F1', key: 'k1', origin: 'https://pay.example.com', read: pay() }], { left: () => 0 });
      expect((await readOtherFrames(page([frameNode('A', 'k1')]), late.deps)).nodes).toEqual([{ depth: 0, role: 'iframe', name: 'A', states: ['out-of-time'] }]);
    });

    it('the top pinned: a tree whose top isn’t the read’s address, or whose top document changed after the read, reads nothing (S3)', async () => {
      const elsewhere = fake([{ id: 'F1', key: 'k1', origin: 'https://pay.example.com', read: pay() }], { top: { url: 'https://www.example.com/other' } });
      const out = await readOtherFrames(page([frameNode('A', 'k1')]), elsewhere.deps);
      expect(out.nodes[0]!.from).toBeUndefined();
      expect(elsewhere.scripts).toEqual([]);
      const top = { loader: 'L-top' };
      const moved = fake([{ id: 'F1', key: 'k1', origin: 'https://pay.example.com', read: pay() }], { top, afterRead: () => void (top.loader = 'L-top-2') });
      expect((await readOtherFrames(page([frameNode('A', 'k1')]), moved.deps)).nodes[0]!.from).toBeUndefined();
    });

    it('a place two marked lines share, or one the owner’s world won’t give (not shown, a closed root), pairs nothing (B1)', async () => {
      const twins = fake([{ id: 'F1', key: 'k', origin: 'https://pay.example.com', read: pay() }]);
      const out = await readOtherFrames(page([frameNode('Ads', 'k'), frameNode('Payment', 'k')]), twins.deps);
      expect(out.nodes.map((n) => n.from)).toEqual([undefined, undefined]);
      expect(twins.scripts).toEqual([]);
      const unshown = fake([{ id: 'F1', key: null, origin: 'https://pay.example.com', read: pay() }]);
      expect((await readOtherFrames(page([frameNode('A', 'k1')]), unshown.deps)).nodes[0]!.from).toBeUndefined();
    });

    it('cheaper: no world for a document with no frames, no pairing for a frame of the top’s own origin (#210’s)', async () => {
      const bare = fake([]);
      await readOtherFrames(page([frameNode('A', 'k1')]), bare.deps);
      expect(bare.sent).toEqual(['Page.getFrameTree']);
      const own = fake([{ id: 'F1', key: 'k1', origin: 'https://www.example.com', url: 'https://www.example.com/same' }]);
      await readOtherFrames(page([frameNode('A', 'k1')]), own.deps);
      expect(own.sent).not.toContain('DOM.getFrameOwner');
    });

    it('the same scheme as the top: an http frame under an https top stays closed', () => {
      expect(otherFrameReadable('http://pay.example.com', TOP, [])).toBe(false);
    });

    it('a world gone with its document is made again once, not taken as “another site”', async () => {
      const f = fake([{ id: 'F1', key: 'k1', origin: 'https://pay.example.com', read: pay(), stale: true }]);
      expect((await readOtherFrames(page([frameNode('A', 'k1')]), f.deps)).nodes[0]!.from).toBe('pay.example.com');
    });
  });

  describe('#451 round 2', () => {
    it('the owner paired by identity in the walk’s own world (NS1): asked of the top’s world (4400) with the token, a frame’s inner ones of its own', async () => {
      const f = fake([{ id: 'F1', key: 'k1', origin: 'https://pay.example.com', read: pay() }]);
      const asked: unknown[] = [];
      const send = f.deps.send;
      f.deps.send = async (m, p) => {
        if (m === 'DOM.resolveNode' || m === 'Runtime.callFunctionOn') asked.push([m, (p as Record<string, unknown>)['executionContextId'] ?? (p as Record<string, unknown>)['arguments']]);
        return send(m, p);
      };
      expect((await readOtherFrames(page([frameNode('Payment', 'k1')]), f.deps)).nodes[0]!.from).toBe('pay.example.com');
      // Resolved into the top's walk world (50), its key asked with the snapshot's token; never a world made for it.
      expect(asked.slice(0, 2)).toEqual([['DOM.resolveNode', 50], ['Runtime.callFunctionOn', [{ value: 'tok' }]]]);
      expect(f.sent.filter((m) => m === 'Page.createIsolatedWorld')).toHaveLength(1);
    });

    it('two marked lines at one place say they couldn’t be matched, never “another site” (round 2’s nit)', async () => {
      const twins = fake([{ id: 'F1', key: 'k', origin: 'https://pay.example.com', read: pay() }]);
      const out = await readOtherFrames(page([frameNode('A', 'k'), frameNode('B', 'k')]), twins.deps);
      expect(out.nodes.map((n) => n.states)).toEqual([['unmatched'], ['unmatched']]);
    });

    it('an owner’s world gone with its document is made again once, as a frame’s is (round 2’s nit)', async () => {
      const f = fake([{ id: 'F1', key: 'k1', origin: 'https://pay.example.com', read: pay() }], { staleOwnerWorld: true });
      expect((await readOtherFrames(page([frameNode('Payment', 'k1')]), f.deps)).nodes[0]!.from).toBe('pay.example.com');
    });
  });
});
