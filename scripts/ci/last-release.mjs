// The last Chord release, for CI's Windows update test (ci.yml, *The last release's setup*; #697).
//
// This repository's releases aren't all Chord's: Chord Player has its own (`player-v0.3.0`), with no Chord installer in
// them. So the last one is the newest whose tag is a Chord version: `v` and three numbers, nothing else. Drafts don't
// count. GitHub's "pre-release" flag doesn't matter: every Chord release so far has it.
//
//   node scripts/ci/last-release.mjs <owner/repo>      # prints its tag (needs gh, with a token)
//
// Pure parts are unit-tested in scripts/test/last-release.test.ts, which also holds linux-repos.yml to the same rule.

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** A Chord release's tag. Plain enough for bash's `=~` too: linux-repos.yml has the same one. */
export const CHORD_TAG = /^v[0-9]+\.[0-9]+\.[0-9]+$/;

/** The tag of the last Chord release in `gh release list`'s reply (newest first), or null. */
export function lastRelease(releases) {
  return releases.find((r) => !r.isDraft && CHORD_TAG.test(r.tagName))?.tagName ?? null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const repo = process.argv[2];
  if (!repo) throw new Error('usage: node scripts/ci/last-release.mjs <owner/repo>');
  const list = execFileSync('gh', ['release', 'list', '--repo', repo, '--limit', '100', '--json', 'tagName,isDraft'], { encoding: 'utf8' });
  const tag = lastRelease(JSON.parse(list));
  if (!tag) throw new Error(`No published Chord release among ${repo}'s newest 100`);
  console.log(tag);
}
