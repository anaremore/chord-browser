/**
 * #527 (round 2 of #539, Fable's S1): the worker itself, on a real folder: a snapshot (compaction) asked for while the
 * folder you chose is gone answers `failed: missing`, never `io` (the couldn't-write card), and nothing is made at its
 * path. chord-data then waits for a look to find it (sync-controller.test).
 */
import { scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SYNC_FOLDER } from '@chord/core';
import { nodeCrypto } from '@chord/data/crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NodeFolder } from '../../src/data/sync-folder';
import { createSyncWorker, type FromWorker, type ToWorker } from '../../src/data/sync-worker-core';

/** scrypt as cheap as it goes: the cost isn't what's tested. */
const cheap: typeof nodeCrypto = { ...nodeCrypto, scrypt: async (passphrase, salt, _params, length) => new Uint8Array(scryptSync(passphrase, salt, length, { N: 1024, r: 8, p: 1 })) };
const A = '00000000000000aa';

const parents: string[] = [];
afterEach(() => {
  for (const parent of parents.splice(0)) rmSync(parent, { recursive: true, force: true, maxRetries: 3 });
});

/** The worker, its snapshots' pages answered empty, and what it said. */
function worker() {
  const said: FromWorker[] = [];
  const core: { receive(m: ToWorker): void } = createSyncWorker({
    send: (message) => {
      said.push(message);
      if (message.t === 'pull') queueMicrotask(() => core.receive({ t: 'chunk', stream: message.stream, records: [], done: true }));
    },
    folderOf: (f) => new NodeFolder(join(f, SYNC_FOLDER)),
    abandon: () => {},
    reachable: async (f) => existsSync(join(f, SYNC_FOLDER)),
    watch: () => null,
    writeFile: async () => {},
    readFile: async () => null,
    crypto: cheap,
    watchInFront: false,
  });
  const next = <T extends FromWorker['t']>(t: T | 'failed') => vi.waitFor(() => {
    const m = said.find((s) => s.t === t || s.t === 'failed');
    if (!m) throw new Error(`no ${t} yet`);
    said.splice(said.indexOf(m), 1);
    return m;
  }, { timeout: 10_000 });
  return { core, said, next };
}

describe('the worker, the folder gone (#527)', () => {
  it('a snapshot asked for while the folder you chose is gone: `failed: missing` for the snapshot, nothing made', async () => {
    const parent = mkdtempSync(join(process.env['CHORD_TEST_TEMP'] ?? tmpdir(), 'chord-sync-worker-527-'));
    parents.push(parent);
    const folder = join(parent, 'Dropbox', 'Chord things');
    mkdirSync(folder, { recursive: true });
    const w = worker();
    w.core.receive({ t: 'setup', folder, generation: 1, passphrase: 'correct horse battery staple', device: A, app: '0.5.0', snapshot: { stream: 1, device: [] } });
    const setUp = await w.next('set-up');
    if (setUp.t !== 'set-up') throw new Error(`setup: ${JSON.stringify(setUp)}`);
    w.core.receive({ t: 'start', folder, generation: 1, device: A, key: setUp.key, own: setUp.own, cursors: [], app: '0.5.0', junk: [], appending: null, pendingFile: null, front: true });
    // The folder goes (the sync app stopped, a drive not mounted).
    renameSync(folder, `${folder}-away`);
    w.core.receive({ t: 'snapshot', snapshot: { stream: 2, device: [] } });
    expect(await w.next('snapshotted')).toEqual({ t: 'failed', problem: 'missing', for: 'snapshot' });
    expect(existsSync(folder)).toBe(false);
  });
});
