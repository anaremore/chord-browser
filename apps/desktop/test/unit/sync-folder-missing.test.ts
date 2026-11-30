/**
 * #527: sync never makes the folder you chose (src/data/sync-folder.ts, with core's writes). A file of its own: the
 * worker-abandoned test in sync-folder.test.ts stops every later write in that module.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendRecords, setUp, SYNC_FOLDER, writeSegment, writeSnapshot, type DataRecord } from '@chord/core';
import { nodeCrypto } from '@chord/data/crypto';
import { describe, expect, it } from 'vitest';
import { NodeFolder } from '../../src/data/sync-folder';

/*
 * #527: sync never makes the folder you chose. When it's gone for a while (the sync app stopped, a drive or a share not
 * mounted yet), a write answers `missing` and the changes wait, rather than a new empty folder at its path that the
 * real one then can't take back (two folders, or a mount refused). CI saw it as `ENOTEMPTY` at sync.spec.ts:305.
 */

describe('the folder you chose, gone for a while (#527)', () => {
  const FAST = { N: 2 ** 10, r: 8, p: 1 };
  const A = '00000000000000aa';
  const chosen = () => {
    const parent = mkdtempSync(join(process.env['CHORD_TEST_TEMP'] ?? tmpdir(), 'chord-sync-527-'));
    return { parent, folder: join(parent, 'Dropbox', 'Chord things') };
  };

  it('is never made again: `Chord sync` only where it is, and folders inside only where `Chord sync` is', async () => {
    const { folder } = chosen();
    const fs = new NodeFolder(join(folder, SYNC_FOLDER));
    // Not there: nothing is made, at any level.
    await expect(fs.mkdir('')).rejects.toThrow(/isn’t there/);
    await expect(fs.mkdir('1/00000000000000aa')).rejects.toThrow(/isn’t there/);
    expect(existsSync(folder)).toBe(false);
    // There, with no `Chord sync` yet (setting up): it's made; and the folders inside it.
    mkdirSync(folder, { recursive: true });
    await fs.mkdir('');
    await fs.mkdir('1/00000000000000aa');
    expect(existsSync(join(folder, SYNC_FOLDER, '1', '00000000000000aa'))).toBe(true);
    // `Chord sync` gone (the sync app took it away for a moment): never made again by a write inside it.
    rmSync(join(folder, SYNC_FOLDER), { recursive: true });
    await expect(fs.mkdir('1/00000000000000bb')).rejects.toThrow(/isn’t there/);
    expect(existsSync(join(folder, SYNC_FOLDER))).toBe(false);
  });

  /** Sync set up in a folder, with this computer's first segment full (a write past it opens a new segment). */
  const fullSegment = async () => {
    const { parent, folder } = chosen();
    mkdirSync(folder, { recursive: true });
    const fs = new NodeFolder(join(folder, SYNC_FOLDER));
    const made = await setUp(fs, 1, 'correct horse battery staple', A, nodeCrypto, FAST);
    if (!made.ok) throw new Error('set up');
    const filler = Array.from({ length: 4 }, (_, i): DataRecord => ({ type: 'widget', id: `w${i}`, at: [1_800_000_000_000, 0, A], set: { blob: Buffer.from(nodeCrypto.random(300_000)).toString('base64') } }));
    const own = await writeSegment(fs, { generation: 1, device: A, segment: 1 }, filler, made.root, { snapshot: true, app: '0.5.0', device: [] }, nodeCrypto);
    expect(own.size).toBeGreaterThan(1024 * 1024);
    return { parent, folder, fs, root: made.root, own };
  };
  const record: DataRecord = { type: 'chord', id: 'c1', at: [1_800_000_000_001, 0, A], set: { name: 'Work' } };

  it('a write that opens a new segment, the folder gone between its check and its write: `missing`, nothing made', async () => {
    const { folder, fs, root, own } = await fullSegment();
    const away = `${folder}-away`;
    // After the check that the folder and this computer's segment are there, before the new segment's folder is made.
    const result = await appendRecords(fs, own, [record], root, { app: '0.5.0', device: [], onAppend: () => renameSync(folder, away) }, nodeCrypto);
    expect(result).toEqual({ ok: false, problem: 'missing' });
    expect(existsSync(folder)).toBe(false);
    // Back: everything as it was, nothing added while it was gone.
    renameSync(away, folder);
    expect(readdirSync(join(folder, SYNC_FOLDER, '1', A))).toEqual(['000001.chordlog']);
  });

  it('a snapshot with the folder gone: it fails as `missing`, nothing made', async () => {
    const { folder, fs, root } = await fullSegment();
    renameSync(folder, `${folder}-away`);
    await expect(writeSnapshot(fs, { generation: 1, device: A }, [[record]], root, { app: '0.5.0', device: [], after: 1 }, nodeCrypto)).rejects.toThrow(/isn’t there/);
    expect(existsSync(folder)).toBe(false);
  });
});
