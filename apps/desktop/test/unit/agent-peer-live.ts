/**
 * A real lookup of who's calling (S18 M2a, agents/peer.ts) on the OS the test runs on, against clients in processes of
 * their own: Windows through window-owner.exe's pipe-clients, Linux through ss, macOS through lsof. agent-peer.test.ts
 * checks its answers; agent-peer.perf.test.ts holds its times. Every CI OS runs both.
 */
import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect } from 'vitest';
import { endpointPath } from '../../src/main/agents/endpoint';
import { peerDeps, peerOf } from '../../src/main/agents/peer';

const helper = resolve(import.meta.dirname, '../../out/window-owner/window-owner.exe');
const hasSs = process.platform === 'linux' && spawnSync('ss', ['-V']).status === 0;
export const canLookUp = process.platform === 'win32' || hasSs || process.platform === 'darwin';

/** The helper looked at every file and each answered: otherwise a client may be missing, and unknown is a right answer. */
export const completeList = (timings: Record<string, number> | undefined) => !timings || (timings['stuck'] === 0 && timings['truncated'] === 0 && timings['skipped'] === 0);

/** What's undone after the test, last first. */
type Cleanup = (() => unknown)[];

/** A server like Chord's endpoint, and the server's ends of its connections, in order. */
async function endpoint(cleanup: Cleanup): Promise<{ path: string; ends: Socket[]; server: Server }> {
  const dir = mkdtempSync(join(tmpdir(), 'chord-peer-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = process.platform === 'win32' ? endpointPath('win32', process.env) : join(dir, 's');
  const ends: Socket[] = [];
  const server = createServer((socket) => void ends.push(socket));
  await new Promise<void>((done) => server.listen(path, done));
  cleanup.push(() => new Promise((done) => server.close(done)));
  cleanup.push(() => ends.forEach((s) => s.destroy()));
  return { path, ends, server };
}

/** A client in a process of its own, connected and staying so. */
function client(path: string, cleanup: Cleanup): ChildProcess {
  const child = spawn(process.execPath, ['-e', `require('net').connect(${JSON.stringify(path)}).on('error',()=>{});setTimeout(()=>{},30000)`], { stdio: 'ignore', windowsHide: true });
  cleanup.push(() => child.kill());
  return child;
}

/**
 * The helper's first start (ms): .NET loading, on a fresh CI runner a matter of seconds, more than 10 s once on Windows
 * arm64 (#815's run, 2026-12-03: killed by peerDeps' own 10 s). With a limit of its own, on `chain`, which needs no pipe, so
 * it's over before the clients start (they stay 30 s). Its failure says a timeout from an exit code; execFile's message doesn't.
 */
function coldStart(): Promise<number> {
  const started = performance.now();
  return new Promise((done, fail) =>
    execFile(helper, ['chain', String(process.pid), '1'], { windowsHide: true, timeout: 30_000 }, (error) => {
      const ms = performance.now() - started;
      if (error) fail(new Error(`window-owner.exe's first start: ${error.killed ? 'killed at its limit' : `exit ${error.code}`}, after ${ms.toFixed(0)} ms`, { cause: error }));
      else done(ms);
    }),
  );
}

/**
 * Two clients on an endpoint, and the lookups the card waits on, timed (ms, wall clock): on Windows the helper's first
 * start first (`cold`, as restrict-pipe pays it at the first connection, M1b), then the first client's lookup
 * (`lookup`), then the second's with the first's claim held (`warm`).
 */
export async function lookUp(cleanup: Cleanup) {
  if (process.platform === 'win32') {
    if (!existsSync(helper)) spawnSync(process.execPath, [resolve(import.meta.dirname, '../../scripts/build-window-owner.mjs')], { stdio: 'inherit' });
    expect(existsSync(helper)).toBe(true);
  }
  const cold = process.platform === 'win32' ? await coldStart() : 0;
  const { path, ends } = await endpoint(cleanup);
  const a = client(path, cleanup);
  await expect.poll(() => ends.length, { timeout: 10_000 }).toBe(1);
  const b = client(path, cleanup);
  await expect.poll(() => ends.length, { timeout: 10_000 }).toBe(2);
  const deps = peerDeps(process.platform === 'win32' ? helper : null);
  const started = performance.now();
  const first = await peerOf(ends[0]!, path, a.pid!, new Set(), deps);
  const lookup = performance.now() - started;
  const warmStart = performance.now();
  const second = await peerOf(ends[1]!, path, b.pid!, new Set([a.pid!]), deps);
  const warm = performance.now() - warmStart;
  return { path, ends, a, b, deps, first, second, cold, lookup, warm };
}
