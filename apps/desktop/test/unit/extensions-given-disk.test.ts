/** How a manifest takes another's place (main/extensions/given.ts): whole, on the disk first, and again if another program has it open for a moment. */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type * as FsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const disk = vi.hoisted(() => ({ log: [] as string[], refuses: [] as string[] }));
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof FsPromises>();
  return {
    ...real,
    open: async (path: string, flags: string) => {
      const handle = await real.open(path, flags);
      const name = basename(path);
      const { writeFile, sync } = { writeFile: handle.writeFile.bind(handle), sync: handle.sync.bind(handle) };
      return Object.assign(handle, { writeFile: async (text: string) => (disk.log.push(`write ${name}`), writeFile(text)), sync: async () => (disk.log.push(`on the disk ${name}`), sync()) });
    },
    rename: async (from: string, to: string) => {
      disk.log.push(`${basename(from)} to ${basename(to)}`);
      const code = disk.refuses.shift();
      if (code) throw Object.assign(new Error(code), { code });
      return real.rename(from, to);
    },
  };
});
const { putGiven, stageGiven } = await import('../../src/main/extensions/given');

const OWN = { manifest_version: 3, optional_permissions: ['tabs'] };
const TABS = { sites: [], permissions: ['tabs'] };
let dir: string;
const file = () => JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as Record<string, unknown>;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'chord-given-disk-'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(OWN));
  disk.log.length = disk.refuses.length = 0;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('both are on the disk before anything’s replaced, and neither way needs more room', async () => {
  const staged = (await stageGiven(dir, TABS))!;
  expect([disk.log.splice(0), file()]).toEqual([['write manifest.json.chord-was', 'on the disk manifest.json.chord-was', 'write manifest.json.chord-next', 'on the disk manifest.json.chord-next'], OWN]);
  await staged.put();
  expect(file()).toMatchObject({ permissions: ['tabs'] });
  await staged.undo();
  expect([disk.log, file()]).toEqual([['manifest.json.chord-next to manifest.json', 'manifest.json.chord-was to manifest.json'], OWN]);
});

it('not put after all: the manifest stays, and nothing’s left beside it (#855 r1, N1)', async () => {
  const staged = (await stageGiven(dir, TABS))!;
  await staged.drop();
  expect([readdirSync(dir), file()]).toEqual([['manifest.json'], OWN]);
});

it('before a load: the same, with nothing to undo', async () => {
  await putGiven(dir, TABS);
  expect(disk.log).toEqual(['write manifest.json.chord-next', 'on the disk manifest.json.chord-next', 'manifest.json.chord-next to manifest.json']);
});

it.each<[string, string[], boolean]>([
  ['a program has it open for a moment', ['EPERM', 'EBUSY', 'EACCES', 'EPERM'], true],
  ['it stays open', ['EPERM', 'EPERM', 'EPERM', 'EPERM', 'EPERM'], false],
  ['something else is wrong', ['EROFS'], false],
])('%s', async (_what, refuses, done) => {
  const staged = (await stageGiven(dir, TABS))!;
  disk.refuses.push(...refuses);
  expect(await staged.put().then(() => true, () => false)).toBe(done);
  expect('permissions' in file()).toBe(done);
});
