#!/usr/bin/env node
/**
 * Records the non-Chord YouTube clips inside a clean Linux Docker container
 * (1920x1080, 30 fps, WebM VP9, no audio — zero windows opened on host):
 *
 *   node scripts/dev/record-extra.mjs all
 *   node scripts/dev/record-extra.mjs docs
 *   node scripts/dev/record-extra.mjs github
 *   node scripts/dev/record-extra.mjs terminal
 *   node scripts/dev/record-extra.mjs docs --out Z:\Projects\anaremore-videos\chord-how-its-built
 *
 * Removes its temporary run container automatically when done (and optionally
 * cleans up the studio image with --clean-image).
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ELECTRON_VOLUME, imageTag, STORE_VOLUME, tarArchive } from '../e2e-linux/run.mjs';

const root = resolve(import.meta.dirname, '../..');
const studioDir = join(root, 'scripts', 'dev', 'video-studio');
const defaultOut = 'Z:\\Projects\\anaremore-videos\\chord-how-its-built';
const onWindows = process.platform === 'win32';
const distro = process.env['CHORD_E2E_WSL_DISTRO'];
const wsl = (args) => ['wsl.exe', [...(distro ? ['-d', distro] : []), '-e', ...args]];
const dockerCommand = (args) => (onWindows ? wsl(['docker', ...args]) : ['docker', args]);

const docker = (args, { quiet = false } = {}) => {
  const [command, argv] = dockerCommand(args);
  const res = spawnSync(command, argv, { encoding: 'utf8', maxBuffer: 64 << 20, windowsHide: true, stdio: ['ignore', 'pipe', quiet ? 'pipe' : 'inherit'] });
  return res.status === 0 ? res.stdout.trim() : null;
};

const dockerLive = (args, input = null) => {
  const [command, argv] = dockerCommand(args);
  const child = spawn(command, argv, { windowsHide: true, stdio: [input !== null ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
  child.stdout.pipe(process.stdout, { end: false });
  child.stderr.pipe(process.stderr, { end: false });
  if (input !== null) {
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  }
  return new Promise((done) => child.on('close', (status, signal) => done(signal ? 128 : (status ?? 1))));
};

const dockerPath = (p) => {
  if (!onWindows) return p;
  const [command, argv] = wsl(['wslpath', '-a', p]);
  const res = spawnSync(command, argv, { encoding: 'utf8', windowsHide: true });
  if (res.status !== 0) throw new Error(`wslpath failed for ${p}: ${res.stderr}`);
  return res.stdout.trim();
};

const args = process.argv.slice(2);
let outDir = defaultOut;
let cleanImage = false;
const modes = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--out') outDir = args[++i] ?? defaultOut;
  else if (args[i].startsWith('--out=')) outDir = args[i].slice('--out='.length);
  else if (args[i] === '--clean-image') cleanImage = true;
  else modes.push(args[i]);
}
const requested = modes.length ? modes : ['all'];
const targets = requested.includes('all') ? ['docs', 'github', 'terminal'] : requested;

const log = (m) => console.log(`[record-extra] ${m}`);

// Resolve base chord-e2e-runner image tag from scripts/e2e-linux/Dockerfile + package.json
const e2eDockerfile = readFileSync(join(root, 'scripts', 'e2e-linux', 'Dockerfile'), 'utf8');
const pnpmVersion = /^pnpm@(.+)$/.exec(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).packageManager ?? '')?.[1];
const baseImage = imageTag(e2eDockerfile, pnpmVersion);
if (docker(['image', 'inspect', '--format', '{{.Id}}', baseImage], { quiet: true }) === null) {
  throw new Error(`Base image ${baseImage} not found. Run pnpm test:e2e:linux --help or node scripts/dev/record-demos.mjs first.`);
}

const studioDockerfile = readFileSync(join(studioDir, 'Dockerfile'), 'utf8');
const studioHash = createHash('sha256').update(studioDockerfile).update(`\0${baseImage}`).digest('hex').slice(0, 12);
const studioImage = `chord-video-studio:${studioHash}`;

if (docker(['image', 'inspect', '--format', '{{.Id}}', studioImage], { quiet: true }) === null) {
  log(`Building ${studioImage} from ${baseImage} ...`);
  const code = await dockerLive(['build', '--build-arg', `BASE_IMAGE=${baseImage}`, '--tag', studioImage, '-'], studioDockerfile);
  if (code !== 0) process.exit(code);
}

// Pack the working tree (needed for docs & terminal)
function packTree() {
  const git = (gargs) => {
    const res = spawnSync('git', ['-C', root, ...gargs], { encoding: 'utf8', maxBuffer: 256 << 20, windowsHide: true });
    if (res.status !== 0) throw new Error(`git ${gargs.join(' ')} failed: ${res.stderr}`);
    return res.stdout;
  };
  const indexModes = new Map(
    git(['ls-files', '--stage', '-z'])
      .split('\0')
      .filter(Boolean)
      .map((entry) => [entry.slice(entry.indexOf('\t') + 1), entry.split(' ')[0]]),
  );
  const entries = [];
  for (const path of new Set(git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter(Boolean))) {
    const full = join(root, path);
    const stat = lstatSync(full, { throwIfNoEntry: false });
    if (!stat) continue;
    const mtime = Math.floor(stat.mtimeMs / 1000);
    const recorded = indexModes.get(path);
    if (stat.isSymbolicLink()) entries.push({ path, link: readlinkSync(full), mtime });
    else if (recorded === '120000' && stat.isFile()) entries.push({ path, link: readFileSync(full, 'utf8'), mtime });
    else if (stat.isFile()) {
      const executable = recorded ? recorded === '100755' : !onWindows && (stat.mode & 0o111) !== 0;
      entries.push({ path, body: readFileSync(full), mode: executable ? 0o755 : 0o644, mtime });
    }
  }
  return tarArchive(entries);
}

mkdirSync(outDir, { recursive: true });
const outDocker = dockerPath(resolve(outDir));
const tar = packTree();
log(`Packed working tree (${(tar.length / 1e6).toFixed(1)} MB)`);

const name = `chord-video-studio-run-${randomBytes(3).toString('hex')}`;
const cleanupContainer = () => docker(['rm', '--force', name], { quiet: true });
process.on('SIGINT', () => { cleanupContainer(); process.exit(130); });
process.on('SIGTERM', () => { cleanupContainer(); process.exit(130); });

const cmds = [];
if (targets.includes('docs')) cmds.push('node /work/scripts/dev/video-studio/record-docs.mjs');
if (targets.includes('github')) cmds.push('node /work/scripts/dev/video-studio/record-github.mjs');
if (targets.includes('terminal')) cmds.push('node /work/scripts/dev/video-studio/record-terminal.mjs');

const innerScript = [
  'set -euo pipefail',
  'tar -xf - -C /work',
  'mkdir -p /tmp/studio-out',
  'export STUDIO_OUT=/tmp/studio-out',
  'xvfb-run -a -s "-screen 0 1920x1080x24" bash -c \'',
  '  set -euo pipefail',
  '  ready="$(mktemp -u)"',
  '  openbox --startup "touch $ready" &',
  '  for i in $(seq 1 100); do [ -e "$ready" ] && break; sleep 0.1; done',
  '  [ -e "$ready" ] || { echo "openbox did not start"; exit 1; }',
  ...cmds.map((c) => `  ${c}`),
  '\'',
].join('\n');

const runArgs = [
  'run',
  '--interactive',
  '--name', name,
  '--init',
  '--shm-size', '2g',
  '--ulimit', 'core=1:1',
  '--user', 'chord',
  '--cap-drop', 'ALL',
  '--security-opt', 'no-new-privileges',
  '--security-opt', 'seccomp=unconfined',
  '--volume', `${STORE_VOLUME}:/home/chord/.cache/pnpm-store`,
  '--volume', `${ELECTRON_VOLUME}:/home/chord/.cache/electron`,
  ...(process.env['CHORD_CI_RUN_URL'] ? ['--env', `CHORD_CI_RUN_URL=${process.env['CHORD_CI_RUN_URL']}`] : []),
  studioImage,
  'bash', '-c', innerScript,
];

let code = 1;
try {
  log(`Running [${targets.join(', ')}] in ${name} ...`);
  code = await dockerLive(runArgs, tar);
  if (code === 0) {
    docker(['cp', `${name}:/tmp/studio-out/.`, outDocker]);
    for (const f of readdirSync(outDir).filter((x) => x.endsWith('.webm')).sort()) {
      const full = join(outDir, f);
      log(`${full} (${Math.round(statSync(full).size / 1024)} KB)`);
    }
  }
} finally {
  cleanupContainer();
  if (cleanImage) {
    log(`Removing studio image ${studioImage} ...`);
    docker(['rmi', '--force', studioImage], { quiet: true });
  }
}

process.exit(code);
