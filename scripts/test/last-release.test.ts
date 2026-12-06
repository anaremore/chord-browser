/**
 * Which of this repository's releases are Chord's (#697): the Windows update test's last release
 * (scripts/ci/last-release.mjs, ci.yml), and the ones whose packages go to the Linux repositories (linux-repos.yml).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHORD_TAG, lastRelease } from '../ci/last-release.mjs';

const workflow = (name: string) => readFileSync(resolve(import.meta.dirname, '../../.github/workflows', name), 'utf8');

/** This repository's releases on 2026-12-02, as `gh release list` gives them (newest first); `*` is a draft. All are pre-releases. */
const REAL =
  'v0.16.0 v0.15.1 v0.14.1 v0.14.0 v0.13.1 v0.13.0 v0.12.0* v0.11.1* v0.11.0 v0.10.0 player-v0.3.0 v0.9.1 v0.9.0 player-v0.2.0 v0.7.0 player-v0.1.2 player-v0.1.1 v0.6.1 v0.6.0 v0.5.0 v0.4.0 v0.3.0 v0.2.1 v0.1.0'
    .split(' ')
    .map((t) => ({ tagName: t.replace('*', ''), isDraft: t.endsWith('*'), isPrerelease: true }));
const published = (tagName: string) => ({ tagName, isDraft: false, isPrerelease: true });
/** The list as it was when `tag` was the newest. */
const since = (tag: string) => REAL.slice(REAL.findIndex((r) => r.tagName === tag));

const NOT_CHORD = ['player-v0.3.0', 'speech-model-1', 'v-model', 'v1', 'v1.2', 'v1.2.3.4', 'v1.2.3-beta.1', '1.2.3', 'xv1.2.3', 'v1.2.3 ', ''];

describe('the last Chord release', () => {
  it.each<[string, ReturnType<typeof published>[], string | null]>([
    ['today', REAL, 'v0.16.0'],
    ['a Chord Player release on top', [published('player-v0.4.0'), ...REAL], 'v0.16.0'],
    ['something else on top', [published('speech-model-1'), published('v-model'), ...REAL], 'v0.16.0'],
    ['a draft on top, as a release is before it’s published', [{ ...published('v0.17.0'), isDraft: true }, ...REAL], 'v0.16.0'],
    ['with v0.12.0 and v0.11.1 newest, both drafts', since('v0.12.0'), 'v0.11.0'],
    ['with player-v0.2.0 newest (2026-11-06 to 09): what the old step got wrong', since('player-v0.2.0'), 'v0.7.0'],
    ['a patch of an older line, made last', [published('v0.15.2'), ...REAL], 'v0.15.2'],
    ['none of Chord’s', [published('player-v0.1.1')], null],
    ['none at all', [], null],
  ])('%s', (_what, releases, tag) => expect(lastRelease(releases)).toBe(tag));

  it('a Chord tag is v and three numbers', () => {
    expect(REAL.filter((r) => !r.tagName.startsWith('player-')).every((r) => CHORD_TAG.test(r.tagName))).toBe(true);
    expect(NOT_CHORD.filter((t) => CHORD_TAG.test(t))).toEqual([]);
  });

  it('ci.yml asks the script', () => {
    const ci = workflow('ci.yml');
    expect(ci).toContain('tag="$(node scripts/ci/last-release.mjs "$GITHUB_REPOSITORY")"');
    expect(ci).not.toMatch(/gh release list/);
  });

  // The step itself, with stand-ins for what it calls. Actions runs it in Git's bash on Windows.
  it.skipIf(process.platform === 'win32')('ci.yml’s step downloads that release’s setup, and fails with no tag, or when the script does', () => {
    const step = /- name: The last release's setup\n[\s\S]*?\n {8}run: \|\n((?: {10}.*\n)+)/.exec(workflow('ci.yml'))?.[1].replace(/^ {10}/gm, '') ?? '';
    expect(step).not.toBe('');
    const run = (node: string) => {
      const dir = mkdtempSync(join(tmpdir(), 'chord-last-release-'));
      try {
        const asked = join(dir, 'asked');
        const stand = (name: string, body: string) => writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
        stand('node', node);
        stand('gh', `echo "$*" > "${asked}"`);
        stand('cygpath', 'echo x');
        stand('ls', 'echo x');
        // As Actions runs `shell: bash`.
        const done = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step], { encoding: 'utf8', env: { PATH: `${dir}:${process.env['PATH']}`, GITHUB_REPOSITORY: 'o/r', RUNNER_TEMP: dir, GITHUB_ENV: join(dir, 'env') } });
        return { code: done.status, asked: existsSync(asked) ? readFileSync(asked, 'utf8').split(' --')[0] : null };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    expect(run('echo v0.16.0')).toEqual({ code: 0, asked: 'release download v0.16.0' });
    expect(run('exit 0')).toEqual({ code: 1, asked: null });
    expect(run('exit 1')).toEqual({ code: 1, asked: null });
  });
});

describe('linux-repos.yml’s gate', () => {
  const text = workflow('linux-repos.yml');
  const step = /- id: check\n[\s\S]*?\n {8}run: \|\n((?: {10}.*\n|\n)+)/.exec(text)?.[1].replace(/^ {10}/gm, '') ?? '';

  it('has the same rule', () => {
    expect(step).toContain(CHORD_TAG.source);
  });

  /** The step as Actions runs it (`bash -e`): what it put in GITHUB_OUTPUT, and its exit code. */
  const gate = (env: { TAG: string; EVENT: string; HAS_KEY: string }) => {
    const dir = mkdtempSync(join(tmpdir(), 'chord-linux-repos-'));
    try {
      const output = join(dir, 'output');
      writeFileSync(output, '');
      const run = spawnSync('bash', ['-e', '-c', step], { encoding: 'utf8', env: { PATH: process.env['PATH'], GITHUB_OUTPUT: output, ...env } });
      return { code: run.status, output: readFileSync(output, 'utf8').trim() };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  // Actions runs it on Linux; a bash on Windows can be WSL's, with other paths.
  it.skipIf(process.platform === 'win32')('on for a Chord release with the key; off for another’s release; a wrong tag by hand fails', () => {
    for (const { tagName } of REAL.filter((r) => CHORD_TAG.test(r.tagName))) expect(gate({ TAG: tagName, EVENT: 'release', HAS_KEY: 'true' }), tagName).toEqual({ code: 0, output: 'enabled=true' });
    for (const TAG of NOT_CHORD) {
      expect(gate({ TAG, EVENT: 'release', HAS_KEY: 'true' }), TAG).toEqual({ code: 0, output: 'enabled=false' });
      expect(gate({ TAG, EVENT: 'workflow_dispatch', HAS_KEY: 'true' }), TAG).toEqual({ code: 1, output: '' });
    }
    expect(gate({ TAG: 'v0.16.0', EVENT: 'workflow_dispatch', HAS_KEY: 'true' })).toEqual({ code: 0, output: 'enabled=true' });
    expect(gate({ TAG: 'v0.16.0', EVENT: 'release', HAS_KEY: 'false' })).toEqual({ code: 0, output: 'enabled=false' });
  });
});
