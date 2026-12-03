/** Which speech model dictation uses (S21). On its own, so a launch can ask without loading the lists of their files and hashes. */
import { existsSync } from 'node:fs';
import { availableParallelism, totalmem } from 'node:os';
import { join } from 'node:path';
import { DICTATION_KINDS, DICTATION_MODEL_IDS, dictationDefault, type DictationKind } from '@chord/core';
import { app } from 'electron';

/** A model's own folder in `speech-models`. */
export const modelFolder = (root: string, kind: DictationKind): string => join(root, DICTATION_MODEL_IDS[kind]);

/** Whether the model is there: the last of its files, and its list of words. What's in them is checked as they're loaded (the engine's worker). */
const hasModel = (folder: string): boolean => ['encoder.data', 'tokens.txt'].every((name) => existsSync(join(folder, name)));

/**
 * What the system says of a computer, as what decides which model suits it. `translated`: Chord's x64 build on a computer with an Arm processor.
 * How fast words come as you talk there, and on Linux with an Arm processor, nobody has measured.
 */
export const asComputer = ({ platform, arch, cores, bytes, translated }: { platform: string; arch: string; cores: number; bytes: number; translated: boolean }): Parameters<typeof dictationDefault>[0] => ({
  cores,
  memoryGB: bytes / 2 ** 30,
  mac: platform !== 'darwin' ? null : arch === 'arm64' ? 'apple' : 'intel',
  measured: !translated && !(platform === 'linux' && arch !== 'x64'),
});

/** The models that are here, and the one for this computer until you choose. */
export const modelsHere = (root: string): { here: DictationKind[]; suits: DictationKind } => ({
  here: DICTATION_KINDS.filter((kind) => hasModel(modelFolder(root, kind))),
  suits: dictationDefault(asComputer({ platform: process.platform, arch: process.arch, cores: availableParallelism(), bytes: totalmem(), translated: app.runningUnderARM64Translation })),
});

/** The one that's used now. One you chose is never changed for another: while it isn't here there's none. */
export function modelInUse(chosen: DictationKind | null, { here, suits }: { here: readonly DictationKind[]; suits: DictationKind }): DictationKind | null {
  if (chosen) return here.includes(chosen) ? chosen : null;
  return here.includes(suits) ? suits : (here[0] ?? null);
}
