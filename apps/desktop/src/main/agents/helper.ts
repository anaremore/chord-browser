/**
 * window-owner.exe, for the agents (Windows): the pipe's access, who's connected, and who started them. Its first start after a
 * while loads .NET from the disk, which took more than 10 s once on a slow computer (GitHub's Windows arm64, 2026-12-03),
 * so a run that was ended at its limit has one more: by then it's loaded.
 *
 * One at a time, whoever asks. The next starts once the last one's process has gone, the one ended at its limit too.
 */
import { execFile } from 'node:child_process';

/** How long one run may take. */
const LIMIT_MS = 10_000;

/** It was ended at its limit. (Too much output ends it too, with a code of its own: that's an ordinary failure.) */
export const timedOut = (error: unknown): boolean => {
  const { killed, code } = error as { killed?: boolean; code?: unknown };
  return killed === true && code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
};

const once = (helper: string, args: readonly string[]): Promise<string> =>
  new Promise((done, fail) =>
    // Called back once its process has gone.
    execFile(helper, [...args], { windowsHide: true, timeout: LIMIT_MS, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' }, (error, stdout) => (error ? fail(error as Error) : done(stdout))),
  );

let last: Promise<unknown> = Promise.resolve();

/** What it says. Rejects with execFile's error. `again`: once more after its limit; without it the one who asks sees to that. */
export function runHelper(helper: string, args: readonly string[], again = true): Promise<string> {
  const run = last.then(() => once(helper, args)).catch((error: unknown) => (again && timedOut(error) ? once(helper, args) : Promise.reject(error as Error)));
  last = run.catch(() => undefined);
  return run;
}
