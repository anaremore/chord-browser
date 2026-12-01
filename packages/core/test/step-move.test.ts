/**
 * #562: Move tab up / down had keys (Ctrl+Shift+PageUp/PageDown, ⌘⌥⇧↑/↓) and no action, so their key went to the page.
 * The step they take: the tab on screen, one place among its siblings, as the sidebar's keyboard move; a split's tab
 * with its split; nothing at either end.
 */
import { describe, expect, it } from 'vitest';
import { apply, children, emptyState, nodeOf, splitOf, stepOf, type Command, type Context, type State } from '../src';

function setup() {
  let n = 0;
  let now = 1_000;
  const ctx: Context = {
    get now() {
      return now++;
    },
    newId: () => `id-${String(++n).padStart(3, '0')}`,
  };
  let state: State = emptyState();
  state.chords['c1'] = { id: 'c1', profileId: 'default', name: 'Personal', icon: '✦', theme: { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.35, appearance: 'auto' }, rank: 'a0', createdAt: 0 };
  state.windows['w1'] = { id: 'w1', activeChordId: 'c1', activeTab: { c1: null }, sidebar: 'docked', sidebarWidth: 248, bounds: null };
  const run = (cmd: Command) => void (state = apply(state, cmd, ctx).state);
  // Today, top first: c, b, a.
  for (const u of ['a', 'b', 'c']) run({ t: 'tab.open', windowId: 'w1', url: `https://${u}.test/` });
  const today = () => children(state, 'c1', 'today', null).map((n) => (n.kind === 'tab' ? n.url.slice('https://'.length, 'https://'.length + 1) : n.kind));
  const step = (by: 1 | -1) => {
    const s = stepOf(state, 'w1', by);
    if (s) run({ t: 'node.move', ...s });
    return s;
  };
  return { run, today, step, get state() {
    return state;
  } };
}

describe('Move tab up / down (#562)', () => {
  it('moves the tab on screen one place, and stops at either end', () => {
    const t = setup();
    expect(t.today()).toEqual(['c', 'b', 'a']);
    t.run({ t: 'tab.activate', windowId: 'w1', nodeId: 'id-002' }); // b
    t.step(1);
    expect(t.today()).toEqual(['c', 'a', 'b']);
    expect(t.step(1)).toBeNull();
    expect(t.today()).toEqual(['c', 'a', 'b']);
    t.step(-1);
    t.step(-1);
    expect(t.today()).toEqual(['b', 'c', 'a']);
    expect(t.step(-1)).toBeNull();
  });

  it('the window showing an agent’s tab over its chord: nothing moves, never your tab hidden behind it (#573 r1, Opus’s S1)', () => {
    const t = setup();
    t.run({ t: 'tab.activate', windowId: 'w1', nodeId: 'id-002' }); // b, yours
    t.run({ t: 'agent.chord.add', chordId: 'ag', name: 'Codex', profileId: 'default' });
    t.run({ t: 'agent.tab.add', chordId: 'ag', nodeId: 'a1', url: 'https://agent.test/1' });
    t.run({ t: 'tab.activate', windowId: 'w1', nodeId: 'a1' });
    expect(t.state.windows['w1']!.agentTab).toBe('a1');
    expect(t.step(1)).toBeNull();
    expect(t.step(-1)).toBeNull();
    expect(t.today()).toEqual(['c', 'b', 'a']);
  });

  it('a tab in a split moves with its split, the row it’s listed as', () => {
    const t = setup();
    t.run({ t: 'split.add', windowId: 'w1', withId: 'id-003', nodeId: 'id-002' }); // c and b in a split
    const split = splitOf(t.state, 'id-003')!;
    expect(split).toBeTruthy();
    t.run({ t: 'tab.activate', windowId: 'w1', nodeId: 'id-003' });
    const before = children(t.state, 'c1', 'today', null).map((n) => n.id);
    const s = t.step(1);
    expect(s?.nodeId).toBe(split.id);
    const after = children(t.state, 'c1', 'today', null).map((n) => n.id);
    expect(after.indexOf(split.id)).toBe(before.indexOf(split.id) + 1);
    // Its tabs are still in it.
    expect(nodeOf(t.state, 'id-003')?.parentId).toBe(split.id);
  });

  it('no tab on screen: nothing to move', () => {
    const t = setup();
    const s = { ...t.state, windows: { w1: { ...t.state.windows['w1']!, activeTab: { c1: null } } } } as State;
    expect(stepOf(s, 'w1', 1)).toBeNull();
    expect(stepOf(t.state, 'no-window', 1)).toBeNull();
  });
});
