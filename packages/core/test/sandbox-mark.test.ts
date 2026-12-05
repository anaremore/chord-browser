/**
 * #601: a sandboxed popup's tab carries what's known of its sandbox (`sandbox`), so Chord never makes a fresh page for
 * it (main's `ensure` gate). The store's side: how it's set and cleared (main's `tab.sandbox`), and every way a tab node
 * is made again keeping it: archived and restored, closed and reopened, its chord deleted and brought back, and sync,
 * which never sends it (`localNodeFields`) and never takes it away.
 */
import { produce } from 'immer';
import { describe, expect, it } from 'vitest';
import { apply, duplicateTab, emptyApply, emptyState, looserMark, markedCopy, localNodeFields, nodeOf, tabSandboxOf, type Chord, type Command, type Context, type State, type TabNode, type TabSandbox } from '../src';

const chord = (id: string, name: string): Chord => ({ id, profileId: 'default', name, icon: '✦', theme: { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' }, rank: id, createdAt: 0 });
const MARKED: TabSandbox = { state: 'marked', opaque: true };

function setup() {
  let n = 0;
  let now = 1_000;
  const ctx: Context = {
    get now() {
      return now++;
    },
    newId: () => `id-${String(++n).padStart(3, '0')}`,
  };
  const box = { state: emptyState() };
  box.state.chords['c1'] = chord('c1', 'Personal');
  box.state.chords['c2'] = chord('c2', 'Work');
  box.state.windows['w1'] = { id: 'w1', activeChordId: 'c1', activeTab: { c1: null, c2: null }, sidebar: 'docked', sidebarWidth: 248, bounds: null };
  const run = (cmd: Command) => {
    const result = apply(box.state, cmd, ctx);
    box.state = result.state;
    return result;
  };
  const tab = (id: string) => nodeOf(box.state, id) as TabNode | undefined;
  /** The store as it was read back from somewhere (chord.db, sync), not as a command made it: for a rule's own test. */
  const put = (change: (draft: State) => void) => void (box.state = produce(box.state, change));
  return {
    get state(): State {
      return box.state;
    },
    run,
    tab,
    put,
  };
}

describe('a sandboxed popup’s tab (#601)', () => {
  it('is born with what main says, and main alone moves it: a clean answer clears only a pending one; a mark is for good', () => {
    const t = setup();
    t.run({ t: 'tab.open', windowId: 'w1', url: 'https://pop.test/', id: 'p', sandbox: { state: 'pending' } });
    expect(t.tab('p')!.sandbox).toEqual({ state: 'pending' });
    // Clean, while pending: no mark.
    t.run({ t: 'tab.sandbox', nodeId: 'p', sandbox: null });
    expect(t.tab('p')!.sandbox).toBeUndefined();
    // A tab without one is never given one by a late answer.
    t.run({ t: 'tab.sandbox', nodeId: 'p', sandbox: MARKED });
    expect(t.tab('p')!.sandbox).toBeUndefined();
    t.run({ t: 'tab.open', windowId: 'w1', url: 'https://pop.test/', id: 'q', sandbox: { state: 'pending' } });
    t.run({ t: 'tab.sandbox', nodeId: 'q', sandbox: MARKED });
    expect(t.tab('q')!.sandbox).toEqual(MARKED);
    // Marked: never cleared, never back to pending; the loosest seen replaces it.
    t.run({ t: 'tab.sandbox', nodeId: 'q', sandbox: null });
    t.run({ t: 'tab.sandbox', nodeId: 'q', sandbox: { state: 'pending' } });
    expect(t.tab('q')!.sandbox).toEqual(MARKED);
    t.run({ t: 'tab.sandbox', nodeId: 'q', sandbox: { state: 'marked', opaque: false } });
    expect(t.tab('q')!.sandbox).toEqual({ state: 'marked', opaque: false });
    // A plain tab.open, as the renderer sends it: no mark.
    t.run({ t: 'tab.open', windowId: 'w1', url: 'https://plain.test/', id: 'plain' });
    expect(t.tab('plain')!.sandbox).toBeUndefined();
  });

  it('keeps it through every making again: archived and restored, closed and reopened, its chord deleted and brought back', () => {
    const t = setup();
    t.run({ t: 'tab.open', windowId: 'w1', url: 'https://pop.test/', id: 'q', sandbox: MARKED, background: true });
    // Archived: the archive's copy has it, and so does its restore.
    const archived = t.run({ t: 'tab.archive', nodeIds: ['q'], reason: 'cleared' });
    const saved = archived.effects.find((e) => e.e === 'archive.save') as { tab: { sandbox?: TabSandbox } } | undefined;
    expect(saved?.tab.sandbox).toEqual(MARKED);
    t.run({ t: 'archive.restore', windowId: 'w1', nodeId: 'back', tab: saved!.tab } as Command);
    expect(t.tab('back')!.sandbox).toEqual(MARKED);
    // Closed and reopened (⌘⇧T): the closed list keeps the node whole.
    t.run({ t: 'tab.close', windowId: 'w1', nodeId: 'back' });
    t.run({ t: 'tab.reopenClosed', windowId: 'w1' });
    const reopened = Object.values(t.state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url === 'https://pop.test/') as TabNode;
    expect(reopened.sandbox).toEqual(MARKED);
    // Moved to another chord, which is deleted and brought back.
    t.run({ t: 'node.moveToChord', nodeId: reopened.id, chordId: 'c2' });
    t.run({ t: 'chord.delete', chordId: 'c2' });
    t.run({ t: 'chord.restore', windowId: 'w1', chordId: 'c2' });
    expect(t.tab(reopened.id)?.sandbox).toEqual(MARKED);
  });

  it('Peek’s page made a tab (tab.adopt, #606): its floating mark, pending included, is the tab’s; none, none', () => {
    const t = setup();
    t.run({ t: 'tab.adopt', windowId: 'w1', nodeId: 'pk', url: 'https://pop.test/', title: 'Pop', sandbox: { state: 'pending' } });
    expect(t.tab('pk')!.sandbox).toEqual({ state: 'pending' });
    t.run({ t: 'tab.adopt', windowId: 'w1', nodeId: 'mk', url: 'https://pop.test/', title: 'Pop', sandbox: MARKED });
    expect(t.tab('mk')!.sandbox).toEqual(MARKED);
    t.run({ t: 'tab.adopt', windowId: 'w1', nodeId: 'pl', url: 'https://plain.test/', title: 'Plain' });
    expect(t.tab('pl')!.sandbox).toBeUndefined();
  });

  it('Duplicate: a sandboxed popup’s tab’s copy is one too; a plain tab’s isn’t', () => {
    const t = setup();
    t.run({ t: 'tab.open', windowId: 'w1', url: 'https://pop.test/', id: 'q', sandbox: MARKED });
    t.run(duplicateTab(t.tab('q')!, 'w1'));
    const copies = Object.values(t.state.nodes).flatMap((b) => Object.values(b)).filter((n) => n.kind === 'tab' && n.url === 'https://pop.test/' && n.id !== 'q') as TabNode[];
    expect(copies.map((c) => c.sandbox)).toEqual([MARKED]);
    t.run({ t: 'tab.open', windowId: 'w1', url: 'https://plain.test/', id: 'p' });
    expect(duplicateTab(t.tab('p')!, 'w1')).toEqual({ t: 'tab.open', windowId: 'w1', url: 'https://plain.test/' });
    // A pending one's copy carries nothing (#609 r1, N3): its page hasn't said, and the copy has none to say.
    t.run({ t: 'tab.open', windowId: 'w1', url: 'https://pending.test/', id: 'pend', sandbox: { state: 'pending' } });
    expect(markedCopy(t.tab('pend')!)).toEqual({});
    expect(markedCopy(t.tab('q')!)).toEqual({ sandbox: MARKED });
  });

  it('an address typed in its tab while Chord’s frame shows: opens in a new tab, the frame’s tab as it was; Chord’s own pages show in it (#609 r1, N1, N2)', () => {
    const t = setup();
    t.run({ t: 'tab.open', windowId: 'w1', url: 'https://pop.test/', id: 'q', sandbox: MARKED });
    t.run({ t: 'tab.live', nodeId: 'q', live: { sandboxBlocked: true } });
    t.run({ t: 'tab.navigate', nodeId: 'q', url: 'https://typed.test/' });
    expect(t.tab('q')!.url).toBe('https://pop.test/');
    const typed = Object.values(t.state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url === 'https://typed.test/') as TabNode;
    expect(typed).toBeDefined();
    expect(typed.sandbox).toBeUndefined();
    // Chord's own page: in the tab.
    t.run({ t: 'tab.navigate', nodeId: 'q', url: 'chord://archive/' });
    expect(t.tab('q')!.url).toBe('chord://archive/');
  });

  it('an address typed over a warning (Safe Browsing) in its tab: in a new tab, without its limits; Visit anyway in its own, with them', () => {
    const t = setup();
    const threat = { kind: 'phishing' as const, url: 'https://pop.test/', frameUrl: null };
    for (const sandbox of [MARKED, { state: 'pending' as const }]) {
      const id = sandbox === MARKED ? 'q' : 'p';
      t.run({ t: 'tab.open', windowId: 'w1', url: 'https://pop.test/', id, sandbox });
      t.run({ t: 'tab.live', nodeId: id, live: { threat } });
      t.run({ t: 'tab.navigate', nodeId: id, url: `https://typed.test/${id}` });
      expect(t.state.live[id]?.threat).toEqual(threat);
      const typed = Object.values(t.state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.url === `https://typed.test/${id}`) as TabNode;
      expect(typed.sandbox).toBeUndefined();
      t.run({ t: 'tab.navigate', nodeId: id, url: threat.url });
      expect(t.state.live[id]?.threat).toBeNull();
      expect(t.tab(id)!.sandbox).toEqual(sandbox);
    }
  });

  it('sync: never sent (pending or marked), and what arrives for its id never takes it away', () => {
    const t = setup();
    t.run({ t: 'tab.open', windowId: 'w1', url: 'https://pop.test/', id: 'q', sandbox: MARKED });
    t.run({ t: 'tab.pin', nodeId: 'q' });
    const pinned = t.tab('q')!;
    expect(pinned.section).toBe('pinned');
    expect(localNodeFields(pinned, null)).toBeNull();
    expect(localNodeFields({ ...pinned, sandbox: { state: 'pending' } }, null)).toBeNull();
    // Without it, a pinned tab is sent as ever.
    const { sandbox: _sandbox, ...plain } = pinned;
    expect(localNodeFields(plain, null)).not.toBeNull();
    // Another computer's record for the same id (it was pinned there before it was marked here): applied, still marked.
    t.run({ t: 'sync.apply', ...emptyApply(), nodes: [{ ...plain, title: 'From the laptop' }] });
    expect(t.tab('q')!.title).toBe('From the laptop');
    expect(t.tab('q')!.sandbox).toEqual(MARKED);
  });

  it('a pinned split with a sandboxed pane (#601’s review, SF7): the pane never goes; the other computer gets the rest, a lone tab if one is left', () => {
    // Here: the split, its marked pane and a plain one.
    const split = { kind: 'split' as const, id: 'sp', chordId: 'c1', section: 'pinned' as const, parentId: null, rank: 'a0', direction: 'row' as const, sizes: [0.5, 0.5], createdAt: 1 };
    const pane = (id: string, rank: string, sandbox?: TabSandbox): TabNode => ({ kind: 'tab', id, chordId: 'c1', section: 'pinned', parentId: 'sp', rank, url: `https://${id}.test/`, title: id, pinnedUrl: `https://${id}.test/`, customTitle: null, favicon: null, lastActiveAt: 1, createdAt: 1, ...(sandbox ? { sandbox } : {}) });
    expect(localNodeFields(split, null)).not.toBeNull();
    expect(localNodeFields(pane('plain', 'a0'), null)).not.toBeNull();
    expect(localNodeFields(pane('popped', 'a1', MARKED), null)).toBeNull();
    // There: what arrives is the split and its plain pane: one pane, so a lone tab where the split was.
    const there = setup();
    there.run({ t: 'sync.apply', ...emptyApply(), nodes: [split, pane('plain', 'a0')] });
    expect(nodeOf(there.state, 'sp')).toBeUndefined();
    expect(there.tab('plain')).toMatchObject({ section: 'pinned', parentId: null, rank: 'a0' });
  });

  it('a split never holds one (#609 r1, SF-3): one marked in a split steps out; one marked can’t join; once clean it can', () => {
    const t = setup();
    t.run({ t: 'tab.open', windowId: 'w1', url: 'https://a.test/', id: 'a' });
    t.run({ t: 'tab.open', windowId: 'w1', url: 'https://pop.test/', id: 'pop', sandbox: { state: 'pending' } });
    // Asked in while pending (a drop on the page, Split with): refused, and said (the effect main toasts).
    const refused = t.run({ t: 'split.add', windowId: 'w1', withId: 'a', nodeId: 'pop' });
    // Pending: said so (its page hasn't said yet).
    expect(refused.effects).toEqual([{ e: 'split.refused', windowId: 'w1', pending: true }]);
    // Beside it, too.
    expect(t.run({ t: 'split.add', windowId: 'w1', withId: 'pop', nodeId: 'a' }).effects).toEqual([{ e: 'split.refused', windowId: 'w1', pending: true }]);
    // Marked: the site's limits.
    t.run({ t: 'tab.open', windowId: 'w1', url: 'https://marked.test/', id: 'mk', sandbox: { state: 'pending' } });
    t.run({ t: 'tab.sandbox', nodeId: 'mk', sandbox: MARKED });
    expect(t.run({ t: 'split.add', windowId: 'w1', withId: 'a', nodeId: 'mk' }).effects).toEqual([{ e: 'split.refused', windowId: 'w1', pending: false }]);
    // One pending beside one marked: the marked one's reason, which no load changes (#609 r3).
    expect(t.run({ t: 'split.add', windowId: 'w1', withId: 'pop', nodeId: 'mk' }).effects).toEqual([{ e: 'split.refused', windowId: 'w1', pending: false }]);
    expect(t.run({ t: 'split.add', windowId: 'w1', withId: 'mk', nodeId: 'pop' }).effects).toEqual([{ e: 'split.refused', windowId: 'w1', pending: false }]);
    expect(Object.values(t.state.nodes).flatMap((b) => Object.values(b)).some((n) => n.kind === 'split')).toBe(false);
    expect(t.tab('pop')!.parentId).toBeNull();
    // Clean: it may.
    t.run({ t: 'tab.sandbox', nodeId: 'pop', sandbox: null });
    t.run({ t: 'split.add', windowId: 'w1', withId: 'a', nodeId: 'pop' });
    const split = Object.values(t.state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'split');
    expect(split).toBeDefined();
    expect(t.tab('pop')!.parentId).toBe(split!.id);
    // A pane with a pending mark in a split (as chord.db or sync could bring it, never a command), then marked: it steps
    // out (tab.sandbox settles splits; a split holds no such tab), and the split left with one pane is a lone tab.
    t.put((draft) => {
      const pop = Object.values(draft.nodes).flatMap((b) => Object.values(b)).find((n) => n.id === 'pop') as TabNode;
      pop.sandbox = { state: 'pending' };
    });
    expect(t.tab('pop')!.parentId).toBe(split!.id);
    t.run({ t: 'tab.sandbox', nodeId: 'pop', sandbox: MARKED });
    expect(t.tab('pop')!.parentId).not.toBe(split!.id);
    expect(nodeOf(t.state, split!.id)).toBeUndefined();
    expect(t.tab('a')!.parentId).toBeNull();
  });

  it('read back from chord.db or an archive: unreadable is the strictest mark, never none', () => {
    const rows: [unknown, TabSandbox | undefined][] = [
      [null, undefined],
      [undefined, undefined],
      [{ state: 'pending' }, { state: 'pending' }],
      [{ state: 'marked', opaque: false }, { state: 'marked', opaque: false }],
      [{ state: 'marked' }, { state: 'marked', opaque: true }],
      ['junk', { state: 'marked', opaque: true }],
      [{ state: 'something else', opaque: false }, { state: 'marked', opaque: false }],
      // Scripts (#601 PR 2): kept only as a yes or no; anything else is unknown (the policy's strictest that works).
      [{ state: 'marked', opaque: false, scripts: false }, { state: 'marked', opaque: false, scripts: false }],
      [{ state: 'marked', opaque: true, scripts: true }, { state: 'marked', opaque: true, scripts: true }],
      [{ state: 'marked', opaque: true, scripts: 'yes' }, { state: 'marked', opaque: true }],
    ];
    for (const [v, want] of rows) expect(tabSandboxOf(v), JSON.stringify(v)).toEqual(want);
  });

  it('the original’s pages together: the loosest each part was seen (B2); no answer adds nothing; pending gives way', () => {
    const m = (opaque: boolean, scripts?: boolean): TabSandbox => ({ state: 'marked', opaque, ...(scripts === undefined ? {} : { scripts }) });
    const rows: [TabSandbox, TabSandbox, TabSandbox][] = [
      [{ state: 'pending' }, m(true, false), m(true, false)],
      [m(true, false), { state: 'pending' }, m(true, false)],
      [m(true, false), m(false, false), m(false, false)],
      [m(true, false), m(true, true), m(true, true)],
      [m(true, true), m(true, false), m(true, true)],
      [m(true), m(true, false), m(true, false)],
      [m(true, false), m(true), m(true, false)],
      [m(true), m(true), m(true)],
    ];
    for (const [a, b, want] of rows) expect(looserMark(a, b), `${JSON.stringify(a)} + ${JSON.stringify(b)}`).toEqual(want);
  });
});
