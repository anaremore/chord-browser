/**
 * What Parakeet's encoder made of a clip, to words (S21, webassembly.md). The model is a transducer that says how far to
 * jump (TDT): at each place in the sound it gives the likeliest next bit of a word, or none, and how many places to skip.
 * The likeliest is taken every time, as sherpa-onnx's greedy search does.
 */

/** The two small parts of the model that are asked for each bit of a word. `State` is theirs, and only passed back. */
export interface WordModel<State> {
  /** What it expects after `token`. Null state: nothing's been said yet. */
  expect(token: number, state: State | null): Promise<State>;
  /** Scores at one place in the sound: one for each token, the last being `blank`, then one for each jump of 0, 1, 2 …. */
  score(place: number, expected: State): Promise<ArrayLike<number>>;
}

/** The most bits of words at one place, so a model that won't move on ends. NeMo's own number. */
const MAX_HERE = 10;

/** The model's list of bits of words, `▁the 12` on a line. The last is `blank`: nothing said. */
export function readTokens(text: string): string[] {
  const tokens: string[] = [];
  for (const line of text.split('\n')) {
    const at = line.lastIndexOf(' ');
    if (at > 0) tokens[Number(line.slice(at + 1))] = line.slice(0, at);
  }
  return tokens;
}

/** The index of the highest of `scores` from `from` up to `to`, less `from`. The first, if two are the same. */
function highest(scores: ArrayLike<number>, from: number, to: number): number {
  let best = from;
  for (let i = from + 1; i < to; i++) if (scores[i]! > scores[best]!) best = i;
  return best - from;
}

/** The tokens said in a clip that's `places` long. */
export async function findTokens<State>(model: WordModel<State>, places: number, blank: number): Promise<number[]> {
  const said: number[] = [];
  let expected = await model.expect(blank, null);
  let here = 0;
  for (let place = 0; place < places; ) {
    const scores = await model.score(place, expected);
    const token = highest(scores, 0, blank + 1);
    let jump = highest(scores, blank + 1, scores.length);
    if (token !== blank) {
      said.push(token);
      here++;
      expected = await model.expect(token, expected);
    }
    if (jump === 0 && (token === blank || here >= MAX_HERE)) jump = 1;
    if (jump > 0) here = 0;
    place += jump;
  }
  return said;
}

/** Tokens as text. The model's own marks (`<unk>`, `<|en|>`) aren't words, so they're never written. */
export const toText = (said: readonly number[], tokens: readonly string[]): string =>
  said
    .map((token) => tokens[token] ?? '')
    .filter((bit) => !/^<.+>$/.test(bit))
    .join('')
    .replaceAll('▁', ' ')
    .trim();
