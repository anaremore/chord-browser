// Every package that compiles this file needs it, and only core's own includes core's .d.ts files.
// oxlint-disable-next-line typescript/triple-slash-reference
/// <reference path="./tldts-trie.d.ts" />
/**
 * Whether other people's names are under a host: it's a public suffix (`com`, `github.io`), or there are some under it (`kawasaki.jp`,
 * `amazonaws.com`, which isn't one itself). tldts says the first. The second is read from its tree, which it has no call for: each node's edges
 * are its labels, written one after the other in `labelText`.
 */
import { parse } from 'tldts';
import { edgeChild, edgeLength, edgeStart, labelText, rulesRoot } from 'tldts/dist/es6/src/data/trie.js';

let offsets: Uint32Array | null = null;
/** Where each edge's label begins: found the first time one is asked for. */
function labelAt(edge: number): string {
  if (!offsets) {
    offsets = new Uint32Array(edgeLength.length);
    for (let e = 1; e < offsets.length; e++) offsets[e] = offsets[e - 1]! + edgeLength[e - 1]!;
  }
  return labelText.slice(offsets[edge]!, offsets[edge]! + edgeLength[edge]!);
}

/** Rules for names under this one, whether or not it has one itself. */
function hasRulesUnder(host: string): boolean {
  let node = rulesRoot;
  for (const label of host.split('.').reverse()) {
    let edge = edgeStart[node]!;
    const end = edgeStart[node + 1]!;
    while (edge < end && labelAt(edge) !== label) edge++;
    if (edge === end) return false;
    node = edgeChild[edge]!;
  }
  return edgeStart[node + 1]! > edgeStart[node]!;
}

export const hasOthersUnder = (host: string): boolean => parse(host, { allowPrivateDomains: true }).publicSuffix === host || hasRulesUnder(host);
