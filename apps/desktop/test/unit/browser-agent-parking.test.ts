/**
 * #358: an outside agent's tabs are parked (attached to a window off screen, so they paint) for its session, the ones
 * AgentChords says run at full speed, not only while its bar says it's working: a detached view has no compositor, so
 * its page would get no animation frames at all while the agent thinks. Without the agents' chords, the bar decides.
 * Round 1 of #361: only an agent's own tabs ever park through that set (B1); a tab of yours the built-in assistant
 * works in parks by its bar whether Agents is on or not (N1); a parked view that's closed or put to sleep lets its
 * window re-park at once (SF5).
 */
import { nodesFrom, type SidebarNode } from '@chord/core';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => {
  const any: object = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : any), apply: () => any, construct: () => any });
  return new Proxy({} as Record<string | symbol, unknown>, { get: (_t, k) => (k === 'then' ? undefined : any), has: () => true });
});

const { Browser } = await import('../../src/main/browser');

const view = (id: string) => ({ id, webContents: { isDestroyed: () => false } });
const tab = (id: string, chordId: string) => ({ kind: 'tab', id, chordId, url: `https://${id}.test/` });

/**
 * A Browser with one normal window showing a tab of yours (`mine`), an agent's chord with tabs a1 and a2, and `kept`
 * (a tab of yours that was an agent's); `live`: each one's bar.
 */
function browser(fullSpeed: string[] | null, live: Record<string, { agent: { state: string } | null }> = {}) {
  const views = { a1: view('a1'), a2: view('a2'), kept: view('kept'), mine: view('mine') };
  const park = vi.fn();
  const parked = new Set<unknown>();
  const panes = new Set<unknown>();
  const w = { id: 'w1', isPrivate: false, window: { isDestroyed: () => false }, holds: (v: unknown) => parked.has(v) || panes.has(v), parks: (v: unknown) => parked.has(v) && !panes.has(v), park };
  const state = {
    windows: { w1: { id: 'w1', activeChordId: 'c1', activeTab: { c1: 'mine' } } },
    chords: { c1: { id: 'c1' }, agent1: { id: 'agent1', agent: { name: 'Codex' } } },
    nodes: nodesFrom([tab('a1', 'agent1'), tab('a2', 'agent1'), tab('kept', 'c1'), tab('mine', 'c1')] as unknown as SidebarNode[]),
    live,
  };
  const self = Object.assign(Object.create(Browser.prototype) as object, {
    store: { state },
    windows: new Map([['w1', w]]),
    tabs: { get: (id: string) => views[id as keyof typeof views], destroy: vi.fn(), sleep: vi.fn() },
    readers: { viewFor: () => undefined },
    options: { screenShare: { sharedTabs: () => [] } },
    lastNormalWindow: () => w,
    agentFullSpeedTabs: fullSpeed ? () => fullSpeed : null,
    shareLost: vi.fn(),
    histories: { forget: vi.fn(), touch: vi.fn() },
  });
  const sync = () => (Browser.prototype as unknown as { agentSpeedChanged(): void }).agentSpeedChanged.call(self);
  sync();
  return { park, views, parked, panes, self, sync };
}

describe('an agent’s tabs parked for its session (#358)', () => {
  it('the tabs AgentChords says run at full speed are parked, whatever their bar says (past its 45 s steady frame)', () => {
    const { park, views } = browser(['a1', 'a2'], { a1: { agent: null }, a2: { agent: null } });
    expect(park).toHaveBeenCalledWith([views.a1, views.a2]);
  });

  it('none at full speed (done, stopped, paused, or past the 10 min cap): none of its tabs parked, even one its bar still shows working', () => {
    const { park } = browser([], { a1: { agent: { state: 'working' } } });
    expect(park).toHaveBeenCalledWith([]);
  });

  it('a tab that isn’t an agent’s (one it had, kept by you) is never parked through the agents’ set (B1 on #361)', () => {
    const { park, views } = browser(['a1', 'kept']);
    expect(park).toHaveBeenCalledWith([views.a1]);
  });

  it.each([
    ['with Agents on', ['a1']],
    ['without the agents’ chords', null],
  ])('a tab of yours the built-in assistant works in: parked by its bar, %s (N1 on #361)', (_, fullSpeed) => {
    const { park, views } = browser(fullSpeed, { kept: { agent: { state: 'working' } }, a1: fullSpeed ? { agent: null } : { agent: { state: 'working' } } });
    expect(park).toHaveBeenCalledWith(expect.arrayContaining([views.a1, views.kept]));
    expect(park.mock.calls.at(-1)![0]).toHaveLength(2);
  });

  it('without the agents’ chords: the agent tabs its bar shows as worked on, as before', () => {
    const { park, views } = browser(null, { a1: { agent: { state: 'working' } }, a2: { agent: null } });
    expect(park).toHaveBeenCalledWith([views.a1]);
  });

  it.each(['view.destroy', 'view.sleep'] as const)('a parked view gone (%s): its window parks again at once, never holding it (SF5 on #361)', (t) => {
    const b = browser(['a1']);
    b.parked.add(b.views.a1);
    b.park.mockClear();
    (Browser.prototype as unknown as { runEffects(effects: unknown[]): void }).runEffects.call(b.self, [{ e: t, nodeId: 'a1' }]);
    expect(b.park).toHaveBeenCalled();
  });

  it.each(['view.destroy', 'view.sleep'] as const)('a tab you see (a pane, not parked) closed or put to sleep (%s): no re-park, no extra layout (round 2 of #361)', (t) => {
    const b = browser(['a1']);
    b.panes.add(b.views.mine);
    b.park.mockClear();
    (Browser.prototype as unknown as { runEffects(effects: unknown[]): void }).runEffects.call(b.self, [{ e: t, nodeId: 'mine' }]);
    expect(b.park).not.toHaveBeenCalled();
  });
});
