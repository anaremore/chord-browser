#!/usr/bin/env node
// Records the Chord YouTube demo clips inside the Linux E2E container on Xvfb
// (1920x1080, no windows opened on the host) and copies the resulting .webm
// clips to the output folder.
//
//   node scripts/dev/record-demos.mjs
//   node scripts/dev/record-demos.mjs -g connect-card
//   node scripts/dev/record-demos.mjs --out Z:\Projects\anaremore-videos\chord-how-its-built
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const made = join(root, 'apps', 'desktop', 'test-results', 'video');
const defaultOut = 'Z:\\Projects\\anaremore-videos\\chord-how-its-built';
const SCREEN = '1920x1080x24';

const args = process.argv.slice(2);
let outDir = defaultOut;
const playwrightArgs = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--out') outDir = args[++i] ?? defaultOut;
  else if (args[i].startsWith('--out=')) outDir = args[i].slice('--out='.length);
  else playwrightArgs.push(args[i]);
}

const log = (message) => console.log(`[record-demos] ${message}`);
const run = (command, argv, env = process.env) =>
  spawnSync(command, argv, { cwd: root, env, stdio: 'inherit', windowsHide: true }).status ?? 1;

const status = run(
  process.execPath,
  [join(root, 'scripts', 'e2e-linux', 'run.mjs'), '--x11', '-c', 'playwright.video.config.ts', ...playwrightArgs],
  { ...process.env, CHORD_E2E_SCREEN: SCREEN },
);

if (status !== 0) {
  log(`Recording failed (exit ${status}).`);
  process.exit(status);
}

const clips = existsSync(made) ? readdirSync(made).filter((f) => f.endsWith('.webm')).sort() : [];
if (!clips.length) {
  log(`No .webm clips were written in ${made}.`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
for (const file of clips) {
  const src = join(made, file);
  const dst = join(outDir, file);
  // Remux with ffmpeg -c copy when available so MediaRecorder WebM files carry exact duration & cue metadata.
  const remux = spawnSync('ffmpeg', ['-y', '-v', 'error', '-i', src, '-c', 'copy', dst], { windowsHide: true });
  if (remux.status !== 0) copyFileSync(src, dst);
  log(`${dst} (${Math.round(statSync(dst).size / 1024)} KB)`);
}
