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
  const next = withGiven(own, stillGiven(own, given));
  if (JSON.stringify(next) === JSON.stringify(file)) return null;
  const has = givenIn(file);
  return { text: JSON.stringify(next, null, 2), more: has.sites.some((site) => !given.sites.includes(site)) || has.permissions.some((name) => !given.permissions.includes(name)) };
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

async function staged(dir: string, text: string): Promise<() => Promise<void>> {
  const next = join(dir, NEXT);
  await rm(next, { force: true });
  const handle = await open(next, 'wx');
  try {
    await handle.writeFile(text);
    await handle.sync();
  } finally {
    await handle.close();
  }
  return () => replace(next, join(dir, 'manifest.json'));
}

/** The manifest with `given`, on the disk and not yet in its place: what's answered puts it there. Null: nothing to change. */
export async function stageGiven(dir: string, given: Given): Promise<(() => Promise<void>) | null> {
  const next = changed(dir, given);
  return next && staged(dir, next.text);
}

/**
 * Makes a folder say what its record does, before it's loaded; null when it does already, so a load waits for nothing. If that fails, one that has less than
 * you gave it runs as it is. One that has more fails, and isn't loaded.
 */
export function putGiven(dir: string, given: Given = NOT_GIVEN): Promise<void> | null {
  const next = changed(dir, given);
  if (!next) return null;
  return staged(dir, next.text)
    .then((put) => put())
    .catch((error: unknown) => {
      if (next.more) throw error;
      console.error(`What ${dir} was given couldn't be written there:`, error);
    });
}
