/** A speech model's folder in `speech-models` (S21 slice 4; threat-checklist.md, D10 and D12): whether it's whole, and how one is taken away. */
import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync } from 'node:fs';
import { readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DICTATION_MODEL_IDS } from '@chord/core';

/** Every model's files, by the names Chord loads them by (speech-models.ts has what's in them). */
const FILES = ['encoder.onnx', 'encoder.data', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt'];

/** Whether the model is there, all of it: for the microphone, the card and Settings alike. What's in its files is checked as they're loaded (the engine's worker). */
export const hasModel = (folder: string): boolean => FILES.every((name) => existsSync(join(folder, name)));

/** What's there itself, and nothing a link leads to. */
export function kindOf(path: string): 'folder' | 'file' | 'other' | null {
  try {
    const at = lstatSync(path);
    return at.isDirectory() ? 'folder' : at.isFile() ? 'file' : 'other';
  } catch {
    return null;
  }
}

/** Renamed: Windows may hold a file it has just been given a moment longer (a virus scanner looks at it). */
export async function moved(from: string, to: string): Promise<void> {
  for (let tries = 0; ; tries++) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (tries >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await new Promise((done) => setTimeout(done, 250));
    }
  }
}

/** On its way out: what's left of one goes with the next `tidyModels`. */
const GONE = /^[0-9a-f]{16}(\.part)?-[0-9a-f]{8}\.gone$/;

/** Windows may hold a file a moment longer. A link goes, and not what it leads to. */
export const deleted = (path: string): Promise<void> => rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

/** Takes a model's folder away, all of it or none: out of the way by one rename, and then deleted. Only a folder, as Chord makes it: never a link, nor a file of that name. Rejects if it's still there. */
export async function takeAway(root: string, name: string): Promise<void> {
  const path = join(root, name);
  if (kindOf(path) !== 'folder') return;
  const gone = `${path}-${randomBytes(4).toString('hex')}.gone`;
  await moved(path, gone);
  await deleted(gone).catch(() => undefined);
}

/** What was on its way out as Chord ended, or couldn't be deleted then; and what a finished model was made of, if that's still beside it. */
export async function tidyModels(root: string): Promise<void> {
  const names = await readdir(root).catch(() => []);
  for (const name of names) if (GONE.test(name) && kindOf(join(root, name)) === 'folder') await deleted(join(root, name)).catch(() => undefined);
  for (const id of Object.values(DICTATION_MODEL_IDS)) if (hasModel(join(root, id))) await takeAway(root, `${id}.part`).catch(() => undefined);
}
