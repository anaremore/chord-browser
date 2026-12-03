/**
 * What's done with a speech model's files (S21 slice 4; threat-checklist.md, D8, D9, D17): a file's hash, and the published encoder split into Chord's
 * two. Told to be gentle, it rests as long as it worked: half a processor at most, on a computer that has few. Run in a worker (model-worker.ts).
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { split } from './split';

interface Expected {
  path: string;
  size: number;
  sha256: string;
}

export type ModelJob = { op: 'check'; files: Expected[]; gentle: boolean } | { op: 'split'; from: string; graph: string; data: string; gentle: boolean };
/** `wrong`: the paths of the files that aren't what they should be, or aren't there. `failed`: it couldn't be told, or done. */
export type ModelAnswer = { wrong: string[] } | { failed: string };

async function right({ path, size, sha256 }: Expected, rest: (bytes: number) => Promise<void>): Promise<boolean> {
  try {
    // The size first, so nothing else is read whole.
    if ((await stat(path)).size !== size) return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path, { highWaterMark: 4 * 1024 * 1024 })) {
    hash.update(bytes as Buffer);
    await rest((bytes as Buffer).length);
  }
  return hash.digest('hex') === sha256;
}

/** `did`: so many more bytes have been gone through. */
export async function runModelJob(job: ModelJob, did: (bytes: number) => void = () => undefined): Promise<ModelAnswer> {
  let since = performance.now();
  const rest = async (bytes: number) => {
    did(bytes);
    if (!job.gentle) return;
    await new Promise<void>((done) => setTimeout(done, performance.now() - since));
    since = performance.now();
  };
  try {
    const wrong: string[] = [];
    if (job.op === 'split') await split(job.from, job.graph, job.data, rest);
    else for (const file of job.files) if (!(await right(file, rest))) wrong.push(file.path);
    return { wrong };
  } catch (error) {
    return { failed: (error as NodeJS.ErrnoException).code ?? (error as Error).message };
  }
}
