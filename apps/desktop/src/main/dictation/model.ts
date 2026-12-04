/** Which speech model dictation uses (S21). On its own, so a launch can ask without loading the lists of their files and hashes. */
import { availableParallelism, totalmem } from 'node:os';
import { join } from 'node:path';
import { DICTATION_KINDS, DICTATION_MODEL_IDS, dictationDefault, writesIn, type DictationKind } from '@chord/core';
import { app } from 'electron';
import { hasModel } from './model-files';

/** A model's own folder in `speech-models`. */
export const modelFolder = (root: string, kind: DictationKind): string => join(root, DICTATION_MODEL_IDS[kind]);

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

/** The language of the first of the system's own (`de-CH`: `de`); null when there's none to tell by (`C`). */
export const firstLanguage = ([first = '']: readonly string[]): string | null => /^([a-z]{2,3})(?:[-_.@]|$)/i.exec(first)?.[1]!.toLowerCase() ?? null;

export interface ModelsHere {
  here: readonly DictationKind[];
  /** The one for you and this computer, until you choose. */
  suits: DictationKind;
  /** Your language, when neither writes it. */
  unwritten: string | null;
}

/** What suits: the one that writes your language, and where both do, or neither, the one for this computer. */
export function suited(language: string | null, computer: Parameters<typeof dictationDefault>[0]): Pick<ModelsHere, 'suits' | 'unwritten'> {
  const writes = writesIn(language);
  return { suits: writes.length === 1 ? writes[0]! : dictationDefault(computer), unwritten: writes.length === 0 ? language : null };
}

export const modelsHere = (root: string): ModelsHere => ({
  here: DICTATION_KINDS.filter((kind) => hasModel(modelFolder(root, kind))),
  ...suited(firstLanguage(app.getPreferredSystemLanguages()), asComputer({ platform: process.platform, arch: process.arch, cores: availableParallelism(), bytes: totalmem(), translated: app.runningUnderARM64Translation })),
});

/** The one that's used now. One you chose and that isn't here yet stops nothing: till it has come, the other is used. */
export const modelInUse = (chosen: DictationKind | null, { here, suits }: Pick<ModelsHere, 'here' | 'suits'>): DictationKind | null => [chosen, suits, here[0]].find((kind) => kind && here.includes(kind)) ?? null;

/** The one you want: while you've chosen none, the one that's here will do. */
export const modelWanted = (chosen: DictationKind | null, at: Pick<ModelsHere, 'here' | 'suits'>): DictationKind => chosen ?? modelInUse(null, at) ?? at.suits;
