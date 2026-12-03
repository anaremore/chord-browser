const MAX_HERE = 10;
function readTokens(text) {
  const tokens = [];
  for (const line of text.split("\n")) {
    const at = line.lastIndexOf(" ");
    if (at > 0) tokens[Number(line.slice(at + 1))] = line.slice(0, at);
  }
  return tokens;
}
function highest(scores, from, to) {
  let best = from;
  for (let i = from + 1; i < to; i++) if (scores[i] > scores[best]) best = i;
  return best - from;
}
async function findTokens(model, places, blank) {
  const said = [];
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
const toText = (said, tokens) => said.map((token) => tokens[token] ?? "").filter((bit) => !/^<.+>$/.test(bit)).join("").replaceAll("\u2581", " ").trim();
export {
  findTokens,
  readTokens,
  toText
};
