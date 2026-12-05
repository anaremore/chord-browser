/**
 * The speech models Chord can fetch (S21 slice 4; docs/decisions/S21-dictation/plan.md: *The model download*), each with everything
 * that decides what's on the computer afterwards: where it's published, at one exact commit, with every file's size and hash, and what
 * Chord makes of them. A window names one by its id and nothing else.
 */
import { DICTATION_MODEL_IDS, type DictationKind } from './dictation';
import { SPEECH_BLANK, SPEECH_MODEL, type SpeechModelFile } from './speech-model';
import { LIVE_BLANK, LIVE_MODEL } from './speech-model-live';

/** A published file, as it's fetched. */
export interface SpeechSourceFile {
  readonly name: string;
  readonly size: number;
  readonly sha256: string;
}

export interface SpeechModel {
  /** Its folder's name: the first 16 characters of a hash of its files' hashes (DICTATION_MODEL_IDS), so another model is never taken for it. */
  readonly id: string;
  readonly name: string;
  /** It writes as you talk, in steps (`liveStep`); otherwise piece by piece, each when it's over. */
  readonly live: boolean;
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
  /** The last of its words' bits: nothing said. */
  readonly blank: number;
}

export const PARAKEET: SpeechModel = {
  id: DICTATION_MODEL_IDS.after,
  name: 'Parakeet TDT 0.6b v3',
  live: false,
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
  blank: SPEECH_BLANK,
};

/** Its steps are 1.12 s. The ones of 0.56 s got as many words right, within chance, and took more of a processor than some have (evidence.md). */
export const NEMOTRON: SpeechModel = {
  id: DICTATION_MODEL_IDS.live,
  name: 'Nemotron Speech Streaming 0.6b',
  live: true,
  credit: 'Nemotron Speech Streaming 0.6b by NVIDIA. Licensed by NVIDIA Corporation under the NVIDIA Open Model License. Chord uses a converted copy.',
  languages: 'English',
  source: {
    site: 'Hugging Face',
    repository: 'csukuangfj2/sherpa-onnx-nemotron-speech-streaming-en-0.6b-1120ms-int8-2026-04-25',
    commit: 'b0b6bae3da99ea3d81b315ba018e951501850c2c',
    files: [
      { name: 'encoder.int8.onnx', size: 652916852, sha256: '7d2246da3c077e8b57698d398e09d8ca67f50de73b3468af397b22213ce72117' },
      ...LIVE_MODEL.filter(({ name }) => ['decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt'].includes(name)).map(({ name, size, sha256 }) => ({ name, size, sha256 })),
    ],
  },
  split: { from: 'encoder.int8.onnx', graph: 'encoder.onnx', data: 'encoder.data' },
  files: LIVE_MODEL,
  blank: LIVE_BLANK,
};

export const SPEECH_MODELS: readonly SpeechModel[] = [NEMOTRON, PARAKEET];

export const speechModelFor = (kind: DictationKind): SpeechModel => (kind === 'live' ? NEMOTRON : PARAKEET);

/** How much of it is fetched. */
export const speechDownload = (model: SpeechModel): number => model.source.files.reduce((sum, { size }) => sum + size, 0);

/** What's made of the published files, beside them for a moment. */
export const speechMade = ({ split, files }: SpeechModel): readonly SpeechModelFile[] => (split ? files.filter(({ name }) => name === split.graph || name === split.data) : []);
/** Left free on the disk, whatever the model takes. */
const SPARE = 200_000_000;
/** The room on the disk it takes as it's fetched and made ready. `have`: how much of it is there already. */
export const speechRoom = (model: SpeechModel, have = 0): number => speechDownload(model) - have + speechMade(model).reduce((sum, { size }) => sum + size, SPARE);
