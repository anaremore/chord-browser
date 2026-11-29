/**
 * Frames of another origin of the same site, read (#275, slice 1; docs/decisions/S18-m2g-timed-pages/frames-other-origin.md).
 *
 * The page's own walk (snapshot.ts, in Chord's world 4400) can't enter a frame of another origin: it marks each one it
 * would read with its place in its document (`frameAt`). Here, through the agent's tab's debugger, each such frame gets a
 * Chord world of its own (`Page.createIsolatedWorld`, as the typing guard's: guard-world.ts), is paired with its owner by
 * that same place (computed on the owner `DOM.getFrameOwner` names, in its parent's world), and is read there by the
 * same snapshot script, with no refs. It's read only when its **document's own origin** (`self.origin`, never the frame
 * tree's `securityOrigin`, which is the URL's: Fable's B1) is http or https, of the top's site but not its origin, and
 * not Never; it's checked again after the read (the frame's `loaderId`, its owner, Never), and dropped if anything moved.
 * At most OTHER_FRAMES_MAX are read, counting only those that would be; all within the snapshot's one deadline.
 */
import { cleanSnapshotRead, hostOf, isNeverReadable, siteOf, SNAPSHOT_MAX_REFS, SNAPSHOT_SCAN, type SnapshotNode, type SnapshotRead } from '@chord/core';

/** At most this many frames of another origin are read in one snapshot (Fable's call): the rest say so. */
export const OTHER_FRAMES_MAX = 8;

/** The debugger world each such frame (and the document that owns it) is read in: Chord's own, never the page's. */
export const OTHER_FRAMES_WORLD = 'chord-frames';

/**
 * A read's keys for elements inside frames of another origin (#275, slice 2): above every key the top's own read gives
 * (those are below SNAPSHOT_MAX_REFS), in a span of their own for each frame read. Core's refs table maps a ref to its
 * snapshot's token and key as for any element; the key says which frame it's in.
 */
export const FRAME_KEY_BASE = 1_000_000;
const FRAME_KEY_SPAN = 100_000;

/** Whether a read's key names an element inside a frame of another origin. */
export const isFrameKey = (key: number): boolean => key >= FRAME_KEY_BASE;

/**
 * Where a frame key's element is (#275, slice 2; Fable's SF4): the frame and its document (`loaderId`: the frame id
 * survives a swap), the Chord world it was read in (its execution context, never made again for an op: a failure there is
 * the stale signal), and its key in that world's own read.
 */
export interface FrameTarget {
  frameId: string;
  loaderId: string;
  contextId: number;
  origin: string;
  key: number;
}

interface Frame {
  id: string;
  loaderId?: string;
}
interface Tree {
  frame: Frame;
  childFrames?: Tree[];
}

export interface OtherFramesDeps {
  /** A debugger command on the tab's own session, answered within the snapshot's deadline (null otherwise). */
  send: (method: string, params?: object) => Promise<Record<string, unknown> | null>;
  /** The top's address, as the page's walk read it. */
  topUrl: string;
  /** The Never sites, as they are now (asked before each frame's read and after it). */
  never: () => readonly string[];
  /** The snapshot script for a frame whose document's origin is `origin`, `depth` frames deep, giving at most `maxRefs` refs. */
  script: (origin: string, depth: number, maxRefs: number) => string;
  /** The function the owner element's own world runs for its place (snapshot.ts' FRAME_KEY_FN). */
  keyFn: string;
  /** How long is left of the snapshot's deadline, in ms. */
  timeLeft: () => number;
  /** Worlds made so far, by frame and document (a frame's world goes with its document). */
  worlds: Map<string, number>;
  /** Filled with each frame key's target, for the read's refs (slice 2). */
  targets?: Map<number, FrameTarget>;
}

/**
 * Whether a frame whose document's origin is `origin` may be read here: http or https, the top's registrable site but
 * not the top's origin (those are #210's), and not a Never site. An opaque origin (`'null'`) never.
 */
export function otherFrameReadable(origin: string, topUrl: string, never: readonly string[]): boolean {
  // An opaque origin ('null') isn't an address: it fails here, never read.
  let u: URL;
  let top: URL;
  try {
    u = new URL(origin);
    top = new URL(topUrl);
  } catch {
    return false;
  }
  if (!/^https?:$/.test(u.protocol) || u.origin !== origin) return false;
  const topHost = hostOf(topUrl);
  if (!topHost || u.origin === top.origin) return false;
  if (siteOf(u.hostname) !== siteOf(topHost)) return false;
  return !isNeverReadable(`${origin}/`, never);
}

/** A read with no pairing keys left (they're main's own, never the agent's). */
export function withoutFrameKeys(read: SnapshotRead): SnapshotRead {
  return read.nodes.some((n) => n.frameAt !== undefined) ? { ...read, nodes: read.nodes.map(({ frameAt: _, ...n }) => n) } : read;
}

/** The frames of another origin a read marked, read in their own worlds and put under their frames' lines. */
export async function readOtherFrames(read: SnapshotRead, deps: OtherFramesDeps): Promise<SnapshotRead> {
  // No frame the walk could have opened: not one debugger command (Fable's SF7).
  if (!read.nodes.some((n) => n.frameAt !== undefined)) return read;
  const tree = (await deps.send('Page.getFrameTree'))?.['frameTree'] as Tree | undefined;
  if (!tree?.frame?.id) return withoutFrameKeys(read);
  // The refs a snapshot gives are one budget, the top's and every frame's (SNAPSHOT_MAX_REFS).
  const state = { opened: 0, cut: { ...read.cut }, refsLeft: SNAPSHOT_MAX_REFS - read.nodes.filter((n) => n.key !== undefined).length };
  const nodes = await level(read.nodes, tree, 0, deps, state);
  const capped = nodes.length > SNAPSHOT_SCAN;
  return { ...read, nodes: capped ? nodes.slice(0, SNAPSHOT_SCAN) : nodes, cut: { ...state.cut, ...(capped ? { elements: true } : {}) } };
}

/** A frame's Chord world, made once for each of its documents. */
async function worldOf(frame: Frame, deps: OtherFramesDeps): Promise<number | null> {
  const key = `${frame.id}|${frame.loaderId ?? ''}`;
  const known = deps.worlds.get(key);
  if (known !== undefined) return known;
  const made = await deps.send('Page.createIsolatedWorld', { frameId: frame.id, worldName: OTHER_FRAMES_WORLD });
  const id = made?.['executionContextId'];
  if (typeof id !== 'number') return null;
  deps.worlds.set(key, id);
  return id;
}

async function evaluate(contextId: number, expression: string, deps: OtherFramesDeps): Promise<unknown> {
  const answer = await deps.send('Runtime.evaluate', { contextId, expression, returnByValue: true });
  if (!answer || answer['exceptionDetails']) return undefined;
  return (answer['result'] as { value?: unknown } | undefined)?.value;
}

/** A child frame's owner's place, read in its parent's world (`parent`): never the owner's attributes. */
async function ownerKey(frameId: string, parent: number, deps: OtherFramesDeps): Promise<string | null> {
  const owner = (await deps.send('DOM.getFrameOwner', { frameId }))?.['backendNodeId'];
  if (typeof owner !== 'number') return null;
  const resolved = (await deps.send('DOM.resolveNode', { backendNodeId: owner, executionContextId: parent, objectGroup: OTHER_FRAMES_WORLD }))?.['object'] as { objectId?: string } | undefined;
  if (!resolved?.objectId) return null;
  const key = (await deps.send('Runtime.callFunctionOn', { objectId: resolved.objectId, functionDeclaration: deps.keyFn, returnByValue: true }))?.['result'] as { value?: unknown } | undefined;
  return typeof key?.value === 'string' ? key.value : null;
}

/** A frame's `loaderId` now, from a fresh look at the tree (null if the frame's gone). */
function loaderIn(tree: Tree | undefined, frameId: string): string | null {
  if (!tree) return null;
  if (tree.frame.id === frameId) return tree.frame.loaderId ?? '';
  for (const c of tree.childFrames ?? []) {
    const found = loaderIn(c, frameId);
    if (found !== null) return found;
  }
  return null;
}

/** A node's states without one, its `states` gone if that leaves none. */
function withState(node: SnapshotNode, drop: string, add?: string): SnapshotNode {
  const states = [...(node.states ?? []).filter((s) => s !== drop), ...(add ? [add] : [])];
  const { states: _, ...rest } = node;
  return states.length ? { ...rest, states } : rest;
}

/**
 * One document's nodes (the top's, or a frame's own read), its marked frames read and put in under their lines. `here`
 * is that document's frame in the tree, `depth` how many frames deep it is.
 */
async function level(nodes: readonly SnapshotNode[], here: Tree, depth: number, deps: OtherFramesDeps, state: { opened: number; cut: SnapshotRead['cut']; refsLeft: number }): Promise<SnapshotNode[]> {
  const marked = nodes.some((n) => n.frameAt !== undefined);
  const parent = marked ? await worldOf(here.frame, deps) : null;
  // Each child frame by its owner's place; a place two owners share pairs neither (never a guess).
  const byKey = new Map<string, Tree | null>();
  if (parent !== null) {
    for (const child of here.childFrames ?? []) {
      if (deps.timeLeft() <= 0) break;
      const key = await ownerKey(child.frame.id, parent, deps);
      if (key !== null) byKey.set(key, byKey.has(key) ? null : child);
    }
  }
  const out: SnapshotNode[] = [];
  for (const n of nodes) {
    const { frameAt, ...node } = n;
    if (frameAt === undefined || node.role !== 'iframe') {
      out.push(node);
      continue;
    }
    const child = byKey.get(frameAt);
    if (!child) {
      out.push(node);
      continue;
    }
    if (deps.timeLeft() <= 0) {
      out.push(withState(node, 'other-site', 'out-of-time'));
      continue;
    }
    const world = await worldOf(child.frame, deps);
    const origin = world === null ? undefined : await evaluate(world, 'self.origin', deps);
    // Its document's own origin, before the read: http(s), the top's site, not Never.
    if (typeof origin !== 'string' || !otherFrameReadable(origin, deps.topUrl, deps.never())) {
      out.push(node);
      continue;
    }
    if (state.opened >= OTHER_FRAMES_MAX) {
      out.push(withState(node, 'other-site', 'too-many'));
      continue;
    }
    const raw = await evaluate(world!, deps.script(origin, depth + 1, Math.max(0, state.refsLeft)), deps);
    if (raw && typeof raw === 'object' && (raw as { hidden?: unknown }).hidden === true) {
      out.push(withState(node, 'other-site', 'not-shown'));
      continue;
    }
    const sub = raw && typeof raw === 'object' && !(raw as { wrongOrigin?: unknown }).wrongOrigin ? cleanSnapshotRead(raw) : null;
    if (!sub) {
      out.push(deps.timeLeft() <= 0 ? withState(node, 'other-site', 'out-of-time') : node);
      continue;
    }
    // After the read: the same document in the frame, the same owner, still not Never. Anything moved: not read.
    const after = (await deps.send('Page.getFrameTree'))?.['frameTree'] as Tree | undefined;
    const still = loaderIn(after, child.frame.id) === (child.frame.loaderId ?? '') && (await ownerKey(child.frame.id, parent!, deps)) === frameAt && otherFrameReadable(origin, deps.topUrl, deps.never());
    if (!still) {
      out.push(node);
      continue;
    }
    const slot = state.opened++;
    if (sub.cut.elements) state.cut.elements = true;
    if (sub.cut.time) state.cut.time = true;
    if (sub.cut.refs) state.cut.refs = true;
    out.push({ ...withState(node, 'other-site'), from: new URL(origin).host });
    // This frame's own keys, in its span, each with where its element is (slice 2: refs, never acted on from the top's
    // world). Without the targets table (slice 1's read), no ref at all.
    const mine = new Map<number, number>();
    for (const m of sub.nodes) {
      if (m.key === undefined || !deps.targets || state.refsLeft <= 0) continue;
      const key = FRAME_KEY_BASE + slot * FRAME_KEY_SPAN + m.key;
      mine.set(m.key, key);
      deps.targets.set(key, { frameId: child.frame.id, loaderId: child.frame.loaderId ?? '', contextId: world!, origin, key: m.key });
      state.refsLeft--;
    }
    const keyed = sub.nodes.map(({ key, sid: _s, box: _b, ...m }) => (key !== undefined && mine.has(key) ? { ...m, key: mine.get(key)! } : m));
    // Its own frames of another origin, in its world; then its nodes under its line.
    const inner = await level(keyed, child, depth + 1, deps, state);
    for (const { box: _b, ...m } of inner) out.push({ ...m, depth: m.depth + node.depth + 1 });
  }
  return out;
}
