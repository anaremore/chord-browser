/**
 * The speech models Chord can fetch (S21 slice 4; docs/decisions/S21-dictation/plan.md: *The model download*), each with everything
 * that decides what's on the computer afterwards: where it's published, at one exact commit, with every file's size and hash, and what
 * Chord makes of them. A window names one by its id and nothing else. Only main loads this list.
 */
import { SPEECH_MODEL, type SpeechModelFile } from './speech-model';

/** A published file, as it's fetched. */
export interface SpeechSourceFile {
  readonly name: string;
  readonly size: number;
  readonly sha256: string;
}

export interface SpeechModel {
  /** Its folder's name: the first half of a hash of its files' hashes (`speechModelId`), so another model is never taken for it. */
  readonly id: string;
  readonly name: string;
  /** What it's from and under which license, as its license wants it said. */
  readonly credit: string;
  /** For the one who's choosing: never a model's name. */
  readonly languages: string;
  readonly source: {
    readonly site: 'Hugging Face';
    readonly repository: string;
    readonly commit: string;
    readonly files: readonly SpeechSourceFile[];
  };
  /** The published file whose weights go in one of their own (main/dictation/split.ts), and what comes of it. The others are used as they are. */
  readonly split: { readonly from: string; readonly graph: string; readonly data: string } | null;
  /** What Chord loads. */
  readonly files: readonly SpeechModelFile[];
}

export const PARAKEET: SpeechModel = {
  id: '90cc98ac34c262c0',
  name: 'Parakeet TDT 0.6b v3',
  credit: 'Parakeet TDT 0.6b v3 by NVIDIA, CC BY 4.0. Chord uses a converted copy.',
  languages: 'English and 24 other European languages',
  source: {
    site: 'Hugging Face',
    repository: 'csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8',
    commit: 'ed5d745623472f97cfc2e6c2916ee248798fc5a8',
    files: [
      { name: 'encoder.int8.onnx', size: 652282294, sha256: '1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479' },
      ...SPEECH_MODEL.filter(({ name }) => ['decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt'].includes(name)).map(({ name, size, sha256 }) => ({ name, size, sha256 })),
    ],
  },
  split: { from: 'encoder.int8.onnx', graph: 'encoder.onnx', data: 'encoder.data' },
  files: SPEECH_MODEL,
};

/** The one dictation uses. */
export const DICTATION_MODEL = PARAKEET;

/** How much of it is fetched. */
export const speechDownload = (model: SpeechModel): number => model.source.files.reduce((sum, { size }) => sum + size, 0);
