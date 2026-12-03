/** window-owner.exe for the agents (main/agents/helper.ts): one at a time, and once more after its limit. Stood in for, so no live timing decides it. */
import { beforeEach, expect, it, vi } from 'vitest';

interface Run {
  args: string[];
  options: { timeout: number };
  /** Ends it: what it said, or an error as execFile gives one. */
  end(error: object | null, stdout?: string): Promise<void>;
}
const runs: Run[] = [];
let going = 0;
vi.mock('node:child_process', () => ({
  execFile: (_file: string, args: string[], options: { timeout: number }, done: (error: object | null, stdout: string) => void) => {
    going++;
    expect(going).toBe(1);
    runs.push({
      args,
      options,
      end: async (error, stdout = '') => {
        going--;
        done(error, stdout);
        await new Promise((next) => setImmediate(next));
      },
    });
  },
}));
const { runHelper, timedOut } = await import('../../src/main/agents/helper');

beforeEach(() => void (runs.length = 0));
const LATE = { killed: true, code: null, signal: 'SIGTERM' };
const next = () => new Promise((done) => setImmediate(done));
const outcome = (run: Promise<string>) => run.then((said) => `said ${said}`, (error: { code?: unknown }) => `failed ${String(error.code)}`);

it('what it says, and why it failed', async () => {
  const a = outcome(runHelper('x.exe', ['chain', '5']));
  await next();
  expect([runs[0]!.args, runs[0]!.options.timeout]).toEqual([['chain', '5'], 10_000]);
  await runs[0]!.end(null, 'yes');
  expect(await a).toBe('said yes');
  const b = outcome(runHelper('x.exe', ['chain', '5']));
  await next();
  await runs[1]!.end({ code: 3 });
  expect([await b, runs.length]).toEqual(['failed 3', 2]);
});

it('ended at its limit: once more, and only once', async () => {
  const a = outcome(runHelper('x.exe', ['pipe-clients']));
  await next();
  await runs[0]!.end(LATE);
  expect([runs.length, runs[1]!.args]).toEqual([2, ['pipe-clients']]);
  await runs[1]!.end(null, 'late');
  expect(await a).toBe('said late');
  const b = outcome(runHelper('x.exe', ['pipe-clients']));
  await next();
  await runs[2]!.end(LATE);
  await runs[3]!.end(LATE);
  expect([await b, runs.length]).toEqual(['failed null', 4]);
});

it('the one who asks sees to it: not again; too much output isn’t its limit', async () => {
  const a = outcome(runHelper('x.exe', ['restrict-pipe'], false));
  await next();
  await runs[0]!.end(LATE);
  const b = outcome(runHelper('x.exe', ['pipe-clients']));
  await next();
  await runs[1]!.end({ killed: true, code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
  expect([await a, await b, runs.length]).toEqual(['failed null', 'failed ERR_CHILD_PROCESS_STDIO_MAXBUFFER', 2]);
  expect([timedOut(LATE), timedOut({ killed: false, code: 1 })]).toEqual([true, false]);
});

it('never two at once, the second try of one that was slow included; they go in the order they were asked', async () => {
  const all = ['a', 'b', 'c'].map((name) => outcome(runHelper('x.exe', [name])));
  await next();
  expect(runs).toHaveLength(1);
  await runs[0]!.end(LATE);
  expect(runs.map(({ args }) => args[0])).toEqual(['a', 'a']);
  await runs[1]!.end(null, 'A');
  await runs[2]!.end({ code: 1 });
  await runs[3]!.end(null, 'C');
  expect([await Promise.all(all), runs.map(({ args }) => args[0])]).toEqual([['said A', 'failed 1', 'said C'], ['a', 'a', 'b', 'c']]);
});
