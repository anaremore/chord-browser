/** Which speech model dictation uses (S21). On its own, so a launch can ask without loading the lists of their files and hashes. */
import { existsSync } from 'node:fs';
import { availableParallelism, totalmem } from 'node:os';
import { join } from 'node:path';
import { DICTATION_KINDS, DICTATION_MODEL_IDS, dictationDefault, type DictationKind } from '@chord/core';

/** A model's own folder in `speech-models`. */
export const modelFolder = (root: string, kind: DictationKind): string => join(root, DICTATION_MODEL_IDS[kind]);

/** Whether the model is there: the last of its files, and its list of words. What's in them is checked as they're loaded (the engine's worker). */
const hasModel = (folder: string): boolean => ['encoder.data', 'tokens.txt'].every((name) => existsSync(join(folder, name)));

/** The models that are here, and the one for this computer until you choose. */
export const modelsHere = (root: string): { here: DictationKind[]; suits: DictationKind } => ({
  here: DICTATION_KINDS.filter((kind) => hasModel(modelFolder(root, kind))),
  suits: dictationDefault({ cores: availableParallelism(), memoryGB: totalmem() / 2 ** 30, mac: process.platform !== 'darwin' ? null : process.arch === 'arm64' ? 'apple' : 'intel' }),
});

/** The one that's used now. One you chose is never changed for another: while it isn't here there's none. */
export function modelInUse(chosen: DictationKind | null, { here, suits }: { here: readonly DictationKind[]; suits: DictationKind }): DictationKind | null {
  if (chosen) return here.includes(chosen) ? chosen : null;
  return here.includes(suits) ? suits : (here[0] ?? null);
}
