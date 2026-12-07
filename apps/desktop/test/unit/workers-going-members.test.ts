/**
 * #939: a window of the group that main is closing (control/leased-close.ts) never has a new frame or worker of it let
 * run: one waiting for the debugger stays paused, as its window goes. Any other window's, and this one's once it's no
 * longer going, runs as ever.
 */
import { describe, expect, it, vi } from 'vitest';
import type { WebContents } from 'electron';
import { WorkerHold, type WorkerHoldDeps } from '../../src/main/control/workers';

/** A hold with one window of its group (its session 'root'), already held; what it sends, by method and session. */
function holdWithMember() {
  const sent: string[] = [];
  const deps = {
    key: {},
    send: vi.fn(async (method: string, _params: unknown, session?: string) => {
      sent.push(`${method} ${session}`);
      return {};
    }),
    late: () => false,
    ended: () => false,
  } as unknown as WorkerHoldDeps;
  const hold = new WorkerHold(deps);
  const page = { isDestroyed: () => false } as unknown as WebContents;
  const inner = hold as unknown as {
    members: Map<string, string>;
    memberPages: Map<WebContents, { session: string; ready: boolean }>;
    holdMemberChild(sessionId: string, root: string, type: string, waiting: boolean): Promise<void>;
  };
  inner.members.set('root', 'root');
  inner.memberPages.set(page, { session: 'root', ready: true });
  return { hold, page, sent, child: (id: string, waiting = true, type = 'worker') => inner.holdMemberChild(id, 'root', type, waiting) };
}

describe('a window of the group main is closing (#939)', () => {
  const rows: { name: string; going: ('on' | 'off')[]; waiting: boolean; runs: boolean }[] = [
    { name: 'not going: its new $type runs', going: [], waiting: true, runs: true },
    { name: 'going: its new $type stays paused', going: ['on'], waiting: true, runs: false },
    { name: 'no longer going: its new $type runs', going: ['on', 'off'], waiting: true, runs: true },
    { name: 'not waiting: nothing to run, going or not', going: ['on'], waiting: false, runs: false },
  ];
  it.each(['worker', 'iframe'].flatMap((type) => rows.map((row) => ({ ...row, type, name: row.name.replace('$type', type === 'iframe' ? 'frame' : type) }))))('$name ($type)', async ({ going, waiting, runs, type }) => {
    const { hold, page, sent, child } = holdWithMember();
    for (const step of going) hold.memberClosing(page, step === 'on');
    await child('worker-1', waiting, type);
    expect(sent.includes('Runtime.runIfWaitingForDebugger worker-1')).toBe(runs);
    // Of the group still, going or not.
    expect(hold.by('worker-1')).toBe('window');
  });

  it("another window's going leaves this one's alone", async () => {
    const { hold, sent, child } = holdWithMember();
    hold.memberClosing({ isDestroyed: () => false } as unknown as WebContents, true);
    await child('worker-2');
    expect(sent).toContain('Runtime.runIfWaitingForDebugger worker-2');
  });
});
