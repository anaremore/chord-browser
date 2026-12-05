/**
 * What you gave an extension while using it (#732; docs/decisions/S24-extension-permissions), in its folder's manifest: among what it requires, so Chromium
 * gives it and enforces it. The record decides, never the file: before each load the file is made to say what the record does, so one left by a crash is put
 * right. Which part of it Chord added is in the file itself (core's extension-access.ts).
 */
import { givenIn, NOT_GIVEN, ownManifest, stillGiven, withGiven, type Given } from '@chord/core/extension-access';
import { readFileSync } from 'node:fs';
import { open, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

/** Beside it, in its folder: on the disk before it takes the manifest's place, so there's never half of one. */
const NEXT = 'manifest.json.chord-next';
/** And the one that was there, until it's known that the new one stays. */
const WAS = 'manifest.json.chord-was';

/** A folder's manifest, as it is. Some start with a byte-order mark, which JSON.parse rejects (\s matches it). */
export const manifestFile = (dir: string): Record<string, unknown> => JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8').replace(/^\s+/, '')) as Record<string, unknown>;

/** The manifest there has to be with `given`, if the folder has another. Null too for one that can't be read: Chord never wrote in it. */
function changed(dir: string, given: Given): { text: string; more: boolean } | null {
  let file: Record<string, unknown>;
  try {
    file = manifestFile(dir);
  } catch {
    return null;
  }
  const own = ownManifest(file);
  // An older Chord can have put in a version that doesn't list all of it any more.
  const still = stillGiven(own, given);
  const next = withGiven(own, still);
  if (JSON.stringify(next) === JSON.stringify(file)) return null;
  const has = givenIn(file);
  return { text: JSON.stringify(next, null, 2), more: has.sites.some((site) => !still.sites.includes(site)) || has.permissions.some((name) => !still.permissions.includes(name)) };
}

/** Windows lets nobody replace a file another program has open (a virus scanner, for a moment). */
async function replace(from: string, to: string): Promise<void> {
  for (let tries = 1; ; tries++) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (tries === 5 || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50 * tries));
    }
  }
}

/** A whole file, on the disk. */
async function written(path: string, text: string): Promise<void> {
  await rm(path, { force: true, maxRetries: 3 });
  const handle = await open(path, 'wx');
  try {
    await handle.writeFile(text);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** A folder's manifest to be, ready to take the place of the one that's there. Nothing of it needs room on the disk any more. */
export interface Staged {
  put(): Promise<void>;
  /** The one that was there, back in its place. */
  undo(): Promise<void>;
  /** It stays. */
  keep(): Promise<void>;
  /** Not put after all: the manifest there stays as it is, and neither is left beside it. */
  drop(): Promise<void>;
}

/** The manifest with `given`, and the one that's there now, both on the disk. Null: nothing to change. */
export async function stageGiven(dir: string, given: Given): Promise<Staged | null> {
  const next = changed(dir, given);
  if (!next) return null;
  const [file, was, staged] = ['manifest.json', WAS, NEXT].map((name) => join(dir, name)) as [string, string, string];
  await written(was, readFileSync(file, 'utf8'));
  await written(staged, next.text);
  return {
    put: () => replace(staged, file),
    undo: () => replace(was, file),
    keep: () => rm(was, { force: true }).catch(() => undefined),
    drop: () => Promise.all([was, staged].map((path) => rm(path, { force: true }).catch(() => undefined))).then(() => undefined),
  };
}

/**
 * Makes a folder say what its record does, before it's loaded; null when it does already, so a load waits for nothing. If that fails, one that has less than
 * you gave it runs as it is. One that has more fails, and isn't loaded.
 */
export function putGiven(dir: string, given: Given = NOT_GIVEN): Promise<void> | null {
  const next = changed(dir, given);
  if (!next) return null;
  const staged = join(dir, NEXT);
  return written(staged, next.text)
    .then(() => replace(staged, join(dir, 'manifest.json')))
    .catch((error: unknown) => {
      if (next.more) throw error;
      console.error(`What ${dir} was given couldn't be written there:`, error);
    });
}
