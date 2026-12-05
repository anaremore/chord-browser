import { apply, emptyState, type Command, type NodeId, type State } from '@chord/core';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ powerMonitor: { on: vi.fn(), off: vi.fn() } }));
const { powerMonitor } = await import('electron');
const { IdleKeeper } = await import('../../src/main/idle');

/** A window on one tab, with a second tab in the background, hidden since time 0. */
function setup({ onBattery = false, memoryLow = false, sleepAfterMs = 1000, fullSpeed = [] as string[], sandboxed = [] as string[], unsaved = [] as string[], archiveAfter = null as number | null } = {}) {
  let state: State = emptyState();
  const theme = { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' as const };
  state.chords['c1'] = { id: 'c1', profileId: 'default', name: 'Personal', icon: '✦', theme, rank: 'a0', createdAt: 0 };
  state.windows['w1'] = { id: 'w1', activeChordId: 'c1', activeTab: { c1: null }, sidebar: 'docked', sidebarWidth: 248, bounds: null };
  let n = 0;
  const run = (command: Command) => (state = apply(state, command, { now: 0, newId: () => `t${++n}` }).state);
  run({ t: 'tab.open', windowId: 'w1', url: 'https://slides.test/', background: true });
  run({ t: 'tab.open', windowId: 'w1', url: 'https://meet.test/' });
  const dispatched: Command[] = [];
  let answerPip: ((inPip: boolean) => void) | null = null;
  const keeper = new IdleKeeper(
    {
      state: () => state,
      dispatch: (command) => dispatched.push(command),
      tabs: {
        loaded: () => ['t1', 't2'] as NodeId[],
        isPlaying: () => false,
        // Asking a page whether it's in picture-in-picture takes a moment.
        inPictureInPicture: () => new Promise<boolean>((resolve) => (answerPip = resolve)),
        sandboxed: (nodeId: NodeId) => sandboxed.includes(nodeId),
      },
      isCapturing: () => false,
      memoryLow: () => memoryLow,
      onBattery: () => onBattery,
      agentFullSpeed: (nodeId) => fullSpeed.includes(nodeId),
      unsaved: (nodeId) => unsaved.includes(nodeId),
    },
    { checkMs: 1000, archiveAfterMs: () => archiveAfter, sleepAfterMs, batterySleepAfterMs: Math.min(sleepAfterMs, 15_000), pressureSleepAfterMs: Math.min(sleepAfterMs, 5_000), memoryCheckMs: 1000 },
  );
  /** Answer the picture-in-picture question, once the check has asked it. */
  const answer = async (inPip: boolean) => {
    await vi.waitFor(() => expect(answerPip).not.toBeNull());
    answerPip!(inPip);
  };
  return { keeper, dispatched, run, answer, asked: () => vi.waitFor(() => expect(answerPip).not.toBeNull()) };
}

describe('the idle check', () => {
  it('puts a tab hidden long enough to sleep', async () => {
    const t = setup();
    const checked = t.keeper.check(10_000);
    await t.answer(false);
    await checked;
    expect(t.dispatched).toEqual([{ t: 'tab.sleep', nodeId: 't1' }]);
  });

  it('keeps a tab awake while its page waits for your answer (#240): asleep, the question would be gone', async () => {
    const t = setup();
    t.run({ t: 'tab.live', nodeId: 't1', live: { asking: true } });
    await t.keeper.check(10_000);
    expect(t.dispatched).toEqual([]);
    // Answered, it may sleep again.
    t.run({ t: 'tab.live', nodeId: 't1', live: { asking: false } });
    const checked = t.keeper.check(10_000);
    await t.answer(false);
    await checked;
    expect(t.dispatched).toEqual([{ t: 'tab.sleep', nodeId: 't1' }]);
  });

  it.each([null, 1000])('a tab where you stayed for its unsaved changes is neither put to sleep nor (after %s ms) archived (#144): both would lose them', async (archiveAfter) => {
    for (const unsaved of [['t1'], []]) {
      const t = setup({ unsaved, archiveAfter });
      let checked = false;
      void t.keeper.check(10_000).then(() => (checked = true));
      // Asked for archiving, and again for sleep.
      while (!checked) await Promise.race([t.answer(false), new Promise((done) => setTimeout(done, 20))]);
      expect(t.dispatched).toEqual(unsaved.length > 0 ? [] : archiveAfter === null ? [{ t: 'tab.sleep', nodeId: 't1' }] : expect.arrayContaining([{ t: 'tab.archive', nodeIds: ['t1'], reason: 'auto' }]));
    }
  });

  it('leaves it be when a page starts sharing it while the check asks about picture-in-picture', async () => {
    const t = setup();
    const checked = t.keeper.check(10_000);
    // The share starts while the question is out.
    await t.asked();
    t.run({ t: 'tab.live', nodeId: 't1', live: { shared: true } });
    await t.answer(false);
    await checked;
    expect(t.dispatched).toEqual([]);
  });

  it('keeps an agent’s tab awake while its session runs it at full speed, past its bar’s 45 s (SF1 on #361)', async () => {
    const t = setup({ fullSpeed: ['t1'] });
    await t.keeper.check(10_000);
    expect(t.dispatched).toEqual([]);
  });

  it('keeps a popup’s tab awake whose sandbox a fresh page would drop (#598; #605 r1, N5)', async () => {
    const t = setup({ sandboxed: ['t1'] });
    await t.keeper.check(10_000);
    expect(t.dispatched).toEqual([]);
  });

  it.each(['docked', 'window'] as const)('keeps a tab awake while its developer tools are open (%s), as Chrome does', async (place) => {
    const t = setup();
    t.run({ t: 'tab.live', nodeId: 't1', live: { devtools: place } });
    await t.keeper.check(10_000);
    expect(t.dispatched).toEqual([]);
  });
});

describe('how long a hidden tab waits to sleep', () => {
  // The usual wait is a minute here; on battery 15 seconds, low on memory 5. The shortest that applies wins.
  it.each([
    { onBattery: false, memoryLow: false, hiddenMs: 20_000, sleeps: false },
    { onBattery: false, memoryLow: false, hiddenMs: 70_000, sleeps: true },
    { onBattery: true, memoryLow: false, hiddenMs: 10_000, sleeps: false },
    { onBattery: true, memoryLow: false, hiddenMs: 20_000, sleeps: true },
    { onBattery: false, memoryLow: true, hiddenMs: 10_000, sleeps: true },
    { onBattery: true, memoryLow: true, hiddenMs: 10_000, sleeps: true },
  ])('on battery $onBattery, low on memory $memoryLow, hidden $hiddenMs ms: sleeps $sleeps', async ({ hiddenMs, sleeps, ...power }) => {
    const t = setup({ ...power, sleepAfterMs: 60_000 });
    const checked = t.keeper.check(hiddenMs);
    if (sleeps) await t.answer(false);
    await checked;
    expect(t.dispatched).toEqual(sleeps ? [{ t: 'tab.sleep', nodeId: 't1' }] : []);
  });

  it('looks again as soon as the computer goes on battery', async () => {
    const t = setup({ onBattery: true });
    t.keeper.start();
    // powerMonitor.on's overloads type only its last event, so the calls are read as plain pairs.
    const [, unplugged] = (vi.mocked(powerMonitor.on).mock.calls as unknown as [string, () => void][]).find(([event]) => event === 'on-battery')!;
    unplugged();
    await t.answer(false);
    await vi.waitFor(() => expect(t.dispatched).toEqual([{ t: 'tab.sleep', nodeId: 't1' }]));
    t.keeper.stop();
    expect(powerMonitor.off).toHaveBeenCalledWith('on-battery', unplugged);
  });
});
