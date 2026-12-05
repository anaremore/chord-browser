/** When an extension's process is ended for being stuck (#836), and when never: one that's slow, or busy, or was never waited for. */
import { describe, expect, it, vi } from 'vitest';
import { COMES_MS, endIfStuck, LOOK_MS, waited, whileRunning } from '../../src/main/extensions/stuck';

/** A clock of its own: `at` runs what happens by then. */
function look({ answers = null, works = () => 0, comes = null, pid = () => 7, went = true, inUse = () => false, runs = () => true }: { went?: boolean; inUse?: (processId: number | null) => boolean; runs?: (ms: number) => boolean;  answers?: number | 'refused' | null; works?: (ms: number) => number | null; comes?: number | null; pid?: (ms: number) => number } = {}) {
  let now = 0;
  const page = { end: vi.fn(() => Promise.resolve(went)), close: vi.fn() };
  let heard: () => void = () => undefined;
  const empty = vi.fn(() => ({
    answered: answers === 'refused' ? Promise.reject(new Error('ERR_FAILED')) : new Promise<void>((resolve) => (heard = resolve)),
    pid: () => pid(now),
    processId: () => 3,
    ...page,
  }));
  const ended = endIfStuck(
    {
      empty,
      worked: () => works(now),
      inUse,
      wait: async (ms) => {
        now += ms;
        if (typeof answers === 'number' && now >= answers) heard();
        await new Promise((r) => setImmediate(r));
        return runs(now);
      },
    },
    () => comes !== null && now >= comes,
  );
  return { ended, empty, ...page };
}

describe('an extension that’s stuck (#836)', () => {
  it('its process is ended when nothing of it answers and it does nothing', async () => {
    const l = look();
    expect(await l.ended).toBe(true);
    expect(l.end).toHaveBeenCalledOnce();
    expect(l.close).toHaveBeenCalledOnce();
  });

  it('its process told to end, and not gone: it isn’t said to be', async () => {
    const l = look({ went: false });
    expect(await l.ended).toBe(false);
    expect(l.end).toHaveBeenCalledOnce();
  });

  it('work before the look doesn’t count: what starting the page took, and what the process did before', async () => {
    const l = look({ works: (ms) => Math.min(ms, COMES_MS + 500) / 100 });
    expect(await l.ended).toBe(true);
  });

  it('a page that came in time is never looked at', async () => {
    const l = look({ comes: COMES_MS });
    expect(await l.ended).toBe(false);
    expect(l.empty).not.toHaveBeenCalled();
  });

  it('Chord hardly got to run as the popup was waited for: no page is opened', async () => {
    const l = look({ runs: (ms) => ms !== COMES_MS });
    expect(await l.ended).toBe(false);
    expect(l.empty).not.toHaveBeenCalled();
  });

  it('in use already as it’s looked at: no page is opened', async () => {
    const l = look({ inUse: () => true });
    expect(await l.ended).toBe(false);
    expect(l.empty).not.toHaveBeenCalled();
  });

  it.each([
    ['its page comes while it’s looked at', { comes: COMES_MS + LOOK_MS }],
    ['an empty page of it answers', { answers: COMES_MS + LOOK_MS }],
    ['an empty page of it is refused', { answers: 'refused' as const }],
    ['something of it is there, or something else is in its process', { inUse: (processId: number | null) => processId !== null }],
    ['Chord hardly got to run as it looked', { runs: (ms: number) => ms < COMES_MS + LOOK_MS }],
    ['Chord hardly got to run as the page was asked for', { runs: (ms: number) => ms !== COMES_MS + 500 }],
    ['it’s at work', { works: (ms: number) => ms / 1000 }],
    ['it works a little: a busy computer gives it little time', { works: (ms: number) => ms / 50_000 }],
    ['what it does isn’t known', { works: () => null }],
    ['what it does isn’t a number', { works: () => Number.NaN }],
    ['what it’s said to have done falls', { works: (ms: number) => 10 - ms / 1000 }],
    ['its process became another meanwhile', { pid: (ms: number) => (ms < COMES_MS + LOOK_MS ? 7 : 8) }],
  ])('never when %s', async (_when, how) => {
    const l = look(how);
    expect(await l.ended).toBe(false);
    expect(l.end).not.toHaveBeenCalled();
    expect(l.close).toHaveBeenCalledOnce();
  });
});

describe('time that counts only while Chord runs', () => {
  /** Waits with steps that take as long as `takes` says, and what the clock said at the end. */
  async function waits(ms: number, takes: (step: number) => number, over: () => boolean = () => false) {
    let now = 0;
    let steps = 0;
    const whole = await whileRunning(ms, over, async (n) => void (now += takes(steps++) || n), () => now);
    return { whole, now, steps };
  }

  it('is the time asked for, when nothing is in the way', async () => {
    expect(await waits(500, () => 0)).toEqual({ whole: true, now: 500, steps: 5 });
  });

  it('a step that’s a little late counts as one step, not for the time it took', async () => {
    expect(await waits(500, () => 400)).toEqual({ whole: true, now: 2000, steps: 5 });
  });

  it('begins again after the computer slept', async () => {
    expect(await waits(500, (step) => (step === 3 ? 3_600_000 : 0))).toMatchObject({ whole: true, steps: 4 + 5 });
  });

  it('says so when Chord gets no time again and again', async () => {
    expect((await waits(500, () => 2_000)).whole).toBe(false);
  });

  it('ends at the next step once it’s over', async () => {
    let asked = 0;
    expect(await waits(5_000, () => 0, () => ++asked === 3)).toEqual({ whole: false, now: 300, steps: 3 });
  });
});

describe('what’s waited for', () => {
  it('is what it comes to, a refusal too, or nothing once it’s late or over', async () => {
    const never = new Promise<string>(() => undefined);
    expect(await waited(Promise.resolve('here'), 1_000, () => false)).toBe('here');
    await expect(waited(Promise.reject(new Error('no')), 1_000, () => false)).rejects.toThrow('no');
    expect(await waited(never, 100, () => false)).toBeUndefined();
    expect(await waited(never, 60_000, () => true)).toBeUndefined();
  });
});
