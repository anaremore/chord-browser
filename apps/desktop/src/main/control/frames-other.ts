/**
 * Frames of another origin of the same site, read (#275, slice 1; docs/decisions/S18-m2g-timed-pages/frames-other-origin.md).
 *
 * The page's own walk (snapshot.ts, in Chord's world 4400) can't enter a frame of another origin: it marks each one it
 * would read with its place in its document (`frameAt`). Here, through the agent's tab's debugger, each such frame gets a
 * Chord world of its own (`Page.createIsolatedWorld`, as the typing guard's: guard-world.ts), is paired with its line by
 * identity (#451 round 2): the owner `DOM.getFrameOwner` names is looked up among the elements the walk marked, in the
 * world the walk ran in. It's read there by the same snapshot script, with no refs. It's read only when its **document's own origin** (`self.origin`, never the frame
 * tree's `securityOrigin`, which is the URL's: Fable's B1) is http or https, of the top's site but not its origin, and
 * not Never; it's checked again after the read (the frame's `loaderId`, its owner, Never), and dropped if anything moved.
 * At most OTHER_FRAMES_MAX are read, counting only those that would be; all within the snapshot's one deadline.
 */
import { cleanSnapshotRead, hostOf, isNeverReadable, siteOf, SNAPSHOT_SCAN, type SnapshotNode, type SnapshotRead } from '@chord/core';

/** At most this many frames of another origin are read in one snapshot (Fable's call): the rest say so. */
export const OTHER_FRAMES_MAX = 8;

/** The debugger world each such frame (and the document that owns it) is read in: Chord's own, never the page's. */
export const OTHER_FRAMES_WORLD = 'chord-frames';

interface Frame {
  id: string;
  loaderId?: string;
  /** Its document's address (the URL's, never its document's origin: Fable's B1; for shape only). */
  url?: string;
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
  /** The snapshot script for a frame whose document's origin is `origin`, `depth` frames deep. */
  script: (origin: string, depth: number) => string;
  /**
   * The function the walk's own world runs on a frame's owner (snapshot.ts' FRAME_KEY_FN): the place the walk marked
   * that very element with, by identity in that world (#451 round 2, NS1), or null.
   */
  keyFn: string;
  /** The snapshot's token: the walk's marks in each world are kept under it. */
  token: string;
  /** The top's walk's world (Chord's 4400) as the debugger names it, found for `top`'s document; `fresh`: not the cached one. */
  topWorld: (top: Frame, fresh: boolean) => Promise<number | null>;
  /** How long is left of the snapshot's deadline, in ms. */
  timeLeft: () => number;
  /** Worlds made so far, by frame and document (a frame's world goes with its document). */
  worlds: Map<string, number>;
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
  // The protocol check is defense in depth: isNeverReadable closes every non-http(s) address too.
  if (!/^https?:$/.test(u.protocol) || u.origin !== origin || u.protocol !== top.protocol) return false;
  const topHost = hostOf(topUrl);
  if (!topHost || u.origin === top.origin) return false;
  // A frame of another site is closed already by the tree (it's another process's, never the main session's: Fable's
  // SF1); this is a second layer, never the only one (siteOf's TWO_PART_SUFFIXES aren't the public suffix list).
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
  // No tree (the deadline lost waiting for the debugger, or no answer): every marked frame says it ran out of time,
  // never "another site" (#451, S2).
  if (!tree?.frame?.id) return { ...read, nodes: read.nodes.map(({ frameAt, ...n }) => (frameAt === undefined ? n : withState(n, 'other-site', 'out-of-time'))) };
  // The top the walk read, pinned (#451, S3): the tree's top is that address, and its document is still it after.
  if (bare(tree.frame.url) !== bare(read.url)) return withoutFrameKeys(read);
  const state = { opened: 0, cut: { ...read.cut }, top: tree.frame };
  const nodes = await level(read.nodes, tree, 0, deps, state, originOf(read.url), null);
  const capped = nodes.length > SNAPSHOT_SCAN;
  return { ...read, nodes: capped ? nodes.slice(0, SNAPSHOT_SCAN) : nodes, cut: { ...state.cut, ...(capped ? { elements: true } : {}) } };
}

/** An address without its fragment (the tree's are; a read's may not be). */
function bare(url: string | undefined): string {
  return (url ?? '').split('#')[0]!;
}

function originOf(url: string | undefined): string {
  try {
    return new URL(url ?? '').origin;
  } catch {
    return 'null';
  }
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

/**
 * A child frame's owner, by identity: the place the walk marked it with, asked in the world the walk ran in (`walk`), where
 * the walk kept its marked elements. Null for none (not marked, not shown, under a closed root); undefined when that
 * world is gone.
 */
async function ownerKey(frameId: string, walk: number, deps: OtherFramesDeps): Promise<string | null | undefined> {
  const owner = (await deps.send('DOM.getFrameOwner', { frameId }))?.['backendNodeId'];
  if (typeof owner !== 'number') return null;
  const resolved = (await deps.send('DOM.resolveNode', { backendNodeId: owner, executionContextId: walk, objectGroup: OTHER_FRAMES_WORLD }))?.['object'] as { objectId?: string } | undefined;
  if (!resolved?.objectId) return undefined;
  const key = (await deps.send('Runtime.callFunctionOn', { objectId: resolved.objectId, functionDeclaration: deps.keyFn, arguments: [{ value: deps.token }], returnByValue: true }))?.['result'] as { value?: unknown } | undefined;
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
/** `walkWorld`: the world this document's walk ran in, where its marks are (null for the top: Chord's 4400, found). */
async function level(nodes: readonly SnapshotNode[], here: Tree, depth: number, deps: OtherFramesDeps, state: { opened: number; cut: SnapshotRead['cut']; top: Frame }, hereOrigin: string, walkWorld: number | null): Promise<SnapshotNode[]> {
  // A place two marked lines share pairs neither (#451, B1): the walk's side, as the tree's below.
  const marks = new Map<string, number>();
  for (const n of nodes) if (n.frameAt !== undefined) marks.set(n.frameAt, (marks.get(n.frameAt) ?? 0) + 1);
  // Only frames that could be another origin's: never one at this document's own origin (#210 reads those), and no
  // world at all for a document with no frames (#451's perf nit).
  const children = (here.childFrames ?? []).filter((c) => originOf(c.frame.url) !== hereOrigin);
  const walkIn = (fresh: boolean) => (walkWorld === null ? deps.topWorld(here.frame, fresh) : Promise.resolve(walkWorld));
  let parent = marks.size && children.length ? await walkIn(false) : null;
  // Each child frame by its owner's place; a place two owners share pairs neither (never a guess). One the owner's world
  // won't give (not shown, under a closed root: FRAME_KEY_FN) pairs nothing.
  const byKey = new Map<string, Tree | null>();
  let ranOut = false;
  const pair = async (world: number): Promise<boolean> => {
    byKey.clear();
    for (const child of children) {
      if (deps.timeLeft() <= 0) {
        ranOut = true;
        break;
      }
      const key = await ownerKey(child.frame.id, world, deps);
      // The owner's world gone (its resolve failed): made once more below (#451 round 2's nit).
      if (key === undefined) return false;
      if (key !== null) byKey.set(key, byKey.has(key) ? null : child);
    }
    return true;
  };
  // The top's world found again once if the one cached answers no more (#451 round 2's nit). A frame's walk world is
  // the one it was read in just now: never made again (its marks are in it).
  if (parent !== null && !(await pair(parent))) {
    // Never a pairing only partly made (round 3's nit b).
    byKey.clear();
    if (deps.timeLeft() > 0 && walkWorld === null) {
      parent = await walkIn(true);
      if (parent === null || !(await pair(parent))) byKey.clear();
    }
  }
  if (deps.timeLeft() <= 0) ranOut = true;
  const out: SnapshotNode[] = [];
  for (const n of nodes) {
    const { frameAt, ...node } = n;
    if (frameAt === undefined || node.role !== 'iframe') {
      out.push(node);
      continue;
    }
    const child = marks.get(frameAt) === 1 ? byKey.get(frameAt) : undefined;
    if (!child) {
      // Unpaired because time ran out (#451, S2), or two lines at one place (round 2): said so, never "another site".
      out.push(ranOut ? withState(node, 'other-site', 'out-of-time') : (marks.get(frameAt) ?? 0) > 1 || byKey.get(frameAt) === null ? withState(node, 'other-site', 'unmatched') : node);
      continue;
    }
    if (deps.timeLeft() <= 0) {
      out.push(withState(node, 'other-site', 'out-of-time'));
      continue;
    }
    let world = await worldOf(child.frame, deps);
    let origin = world === null ? undefined : await evaluate(world, 'self.origin', deps);
    // A world gone with a document since (the cache's): made once more (#451's nit), never taken for "another site".
    if (origin === undefined && world !== null && deps.timeLeft() > 0) {
      deps.worlds.delete(`${child.frame.id}|${child.frame.loaderId ?? ''}`);
      world = await worldOf(child.frame, deps);
      origin = world === null ? undefined : await evaluate(world, 'self.origin', deps);
    }
    // Its document's own origin, before the read: http(s), the top's site, not Never.
    if (typeof origin !== 'string' || !otherFrameReadable(origin, deps.topUrl, deps.never())) {
      out.push(node);
      continue;
    }
    if (state.opened >= OTHER_FRAMES_MAX) {
      out.push(withState(node, 'other-site', 'too-many'));
      continue;
    }
    const raw = await evaluate(world!, deps.script(origin, depth + 1), deps);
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
    const still = loaderIn(after, child.frame.id) === (child.frame.loaderId ?? '') && loaderIn(after, state.top.id) === (state.top.loaderId ?? '') && otherFrameReadable(origin, deps.topUrl, deps.never());
    // Its owner no longer the one the walk marked (round 3's nit c): said so, never "another site".
    if (still && (await ownerKey(child.frame.id, parent!, deps)) !== frameAt) {
      out.push(withState(node, 'other-site', 'unmatched'));
      continue;
    }
    if (!still) {
      out.push(node);
      continue;
    }
    state.opened++;
    if (sub.cut.elements) state.cut.elements = true;
    if (sub.cut.time) state.cut.time = true;
    out.push({ ...withState(node, 'other-site'), from: new URL(origin).host });
    // Its own frames of another origin, in its world; then its nodes under its line, with no refs (slice 1).
    const inner = await level(sub.nodes, child, depth + 1, deps, state, origin, world!);
    for (const { key: _k, sid: _s, box: _b, ...m } of inner) out.push({ ...m, depth: m.depth + node.depth + 1 });
  }
  return out;
}
