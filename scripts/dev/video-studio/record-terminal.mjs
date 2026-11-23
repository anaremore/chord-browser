#!/usr/bin/env node
/**
 * Records the contributor terminal walkthrough inside the Linux container using
 * Charmbracelet VHS (1920x1080, 30 fps, WebM VP9, no audio):
 *
 *   - Runs in a fresh git clone inside the container (/tmp/chord-clone).
 *   - Clean prompt (`$ ` only — no user, host, or path) and Chord dark theme.
 *   - Runs, really:
 *       1. pnpm install
 *       2. pnpm typecheck
 *       3. pnpm lint
 *       4. pnpm test
 *       5. pnpm build && pnpm --filter @chord/desktop test:e2e links.spec.ts -g "opens in Peek"
 *   - Logs exact timestamps of each phase so ffmpeg speeds up long waits (install,
 *     full unit suite, build, E2E startup) while keeping typing, typecheck, lint,
 *     and every final summary at 1x — never faking output.
 *   - Deletes the temporary clone afterwards.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT_DIR = process.env.STUDIO_OUT || '/out';
const TMP_DIR = '/tmp/studio-term';
const FRESH = '/tmp/chord-browser';
const TIMING_LOG = join(TMP_DIR, 'timings.jsonl');
const TAPE_PATH = join(TMP_DIR, 'contributor.tape');
const RAW_VIDEO = join(TMP_DIR, 'raw.mp4');

mkdirSync(OUT_DIR, { recursive: true });
rmSync(TMP_DIR, { recursive: true, force: true });
rmSync(FRESH, { recursive: true, force: true });
mkdirSync(TMP_DIR, { recursive: true });

try {
  // 1. Fresh shallow clone of the public Chord repository inside the container (zero node_modules, zero build artifacts).
  const repoUrl = process.env.CHORD_CLONE_URL || 'https://github.com/anaremore/chord-browser.git';
  console.log(`[record-terminal] Cloning fresh checkout from ${repoUrl} into ${FRESH} ...`);
  execFileSync('git', ['clone', '--depth', '1', '--quiet', repoUrl, FRESH], { stdio: 'inherit' });

  // Transparent pnpm shim ONLY to log real start/end timestamps for ffmpeg speedup
  // (prints nothing extra and invokes the real pnpm verbatim).
  const shimDir = join(TMP_DIR, 'shim');
  mkdirSync(shimDir, { recursive: true });
  const realPnpm = execFileSync('which', ['pnpm'], { encoding: 'utf8' }).trim();
  writeFileSync(
    join(shimDir, 'pnpm'),
    [
      '#!/usr/bin/env bash',
      `args_json="$(node -e 'process.stdout.write(JSON.stringify(process.argv.slice(1)))' -- "$@")"`,
      `printf '{"ev":"start","args":%s,"t":%s}\\n' "$args_json" "$(date +%s.%3N)" >> "${TIMING_LOG}"`,
      `"${realPnpm}" "$@"`,
      'rc=$?',
      `printf '{"ev":"end","args":%s,"rc":%d,"t":%s}\\n' "$args_json" "$rc" "$(date +%s.%3N)" >> "${TIMING_LOG}"`,
      'exit $rc',
    ].join('\n') + '\n',
    { mode: 0o755 },
  );
  writeFileSync(
    join(shimDir, 'mark-rec'),
    `#!/usr/bin/env bash\nprintf '{"phase":"%s","t":%s}\\n' "$1" "$(date +%s.%3N)" >> "${TIMING_LOG}"\n`,
    { mode: 0o755 },
  );

  const tape = [
    `Output "${RAW_VIDEO}"`,
    'Set Shell "bash"',
    'Set FontFamily "JetBrains Mono"',
    'Set FontSize 22',
    'Set Width 1920',
    'Set Height 1080',
    'Set Framerate 30',
    'Set Padding 42',
    'Set WindowBar Colorful',
    'Set BorderRadius 12',
    'Set TypingSpeed 48ms',
    'Set WaitTimeout 300s',
    'Set Theme {"name":"Chord Dark","black":"#141926","red":"#f472b6","green":"#34d399","yellow":"#fbbf24","blue":"#60a5fa","magenta":"#c084fc","cyan":"#38bdf8","white":"#e2e8f0","brightBlack":"#64748b","brightRed":"#fb7185","brightGreen":"#6ee7b7","brightYellow":"#fde68a","brightBlue":"#93c5fd","brightMagenta":"#d8b4fe","brightCyan":"#7dd3fc","brightWhite":"#f8fafc","background":"#0c0f17","foreground":"#f1f5f9","selection":"#1e293b","cursor":"#c084fc"}',
    '',
    'Hide',
    'Sleep 600ms',
    `Type "export PS1='$ ' PROMPT_COMMAND=''; cd ${FRESH}; mark-rec rec_start; clear"`,
    'Enter',
    'Sleep 600ms',
    'Show',
    'Sleep 800ms',
    '',
    '# 1. pnpm install (real install in fresh clone)',
    'Type "pnpm install"',
    'Enter',
    'Sleep 2000ms',
    'Wait+Line /^\\$/',
    'Sleep 1400ms',
    '',
    '# 2. pnpm typecheck (~4 s on TypeScript 7 — kept at 1x)',
    'Type "pnpm typecheck"',
    'Enter',
    'Sleep 1500ms',
    'Wait+Line /^\\$/',
    'Sleep 1300ms',
    '',
    '# 3. pnpm lint (~0.4 s on Oxlint — kept at 1x)',
    'Type "pnpm lint"',
    'Enter',
    'Sleep 1000ms',
    'Wait+Line /^\\$/',
    'Sleep 1300ms',
    '',
    '# 4. pnpm test (real Vitest unit suite)',
    'Type "pnpm test"',
    'Enter',
    'Sleep 4000ms',
    'Wait+Line /^\\$/',
    'Sleep 2200ms',
    '',
    '# 5. Build + one Peek E2E test inside the Linux container',
    'Type "pnpm build && pnpm --filter @chord/desktop test:e2e links.spec.ts -g \'opens in Peek\'"',
    'Enter',
    'Sleep 4000ms',
    'Wait+Line /^\\$/',
    'Sleep 2400ms',
  ].join('\n') + '\n';

  writeFileSync(TAPE_PATH, tape);

  // Record with VHS! Pass cache envs silently (never printed in terminal).
  console.log('[record-terminal] Running VHS tape (real commands in fresh clone) ...');
  const vhsRes = spawnSync('vhs', [TAPE_PATH], {
    stdio: 'inherit',
    env: {
      ...process.env,
      PATH: `${shimDir}:${process.env.PATH || ''}`,
      TERM: 'xterm-256color',
      FORCE_COLOR: '1',
      npm_config_store_dir: '/home/chord/.cache/pnpm-store',
      npm_config_package_import_method: 'copy',
      npm_config_prefer_offline: 'true',
      ELECTRON_CACHE: '/home/chord/.cache/electron',
      CHORD_DICTIONARY_CACHE: '/home/chord/.cache/electron/chord-dictionaries',
      CHORD_ECS_CACHE: '/home/chord/.cache/electron/chord-ecs',
    },
  });
  if (vhsRes.status !== 0) {
    throw new Error(`vhs exited with code ${vhsRes.status}`);
  }

  // Compute speed-up segments from real timings!
  const rawDur = Number(
    execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', RAW_VIDEO], {
      encoding: 'utf8',
    }).trim(),
  );
  console.log(`[record-terminal] Raw VHS duration: ${rawDur.toFixed(2)}s`);

  const events = existsSync(TIMING_LOG)
    ? readFileSync(TIMING_LOG, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];

  const t0 = events.find((e) => e.phase === 'rec_start')?.t ?? 0;
  // Build speed windows for long waits (> 5 s), keeping the first 1.0 s and last 1.4 s of each wait at 1x
  // and keeping pnpm typecheck & pnpm lint completely at 1x!
  const fastWindows = [];
  const starts = new Map();
  for (const e of events) {
    if (!e.ev) continue;
    const cmd = (e.args || []).join(' ');
    if (e.ev === 'start') {
      starts.set(cmd, e.t - t0);
    } else if (e.ev === 'end' && starts.has(cmd)) {
      const s = starts.get(cmd);
      const en = e.t - t0;
      const dur = en - s;
      console.log(`[record-terminal] Command "${cmd}": ${s.toFixed(2)}s -> ${en.toFixed(2)}s (${dur.toFixed(2)}s, rc=${e.rc})`);
      const isFastShowcase = cmd === 'typecheck' || cmd === 'lint';
      if (!isFastShowcase && dur > 5.0) {
        const ws = Math.max(0, s + 0.9);
        const we = Math.min(rawDur, en - 1.2);
        if (we - ws > 2.0) {
          // Target ~2.0–2.5s visual duration for each long wait (4x–8x speedup)
          const speed = Math.min(8, Math.max(3, (we - ws) / 2.2));
          fastWindows.push({ start: ws, end: we, speed });
        }
      }
    }
  }

  // Build piecewise ffmpeg trim + setpts filtergraph
  fastWindows.sort((a, b) => a.start - b.start);
  const pieces = [];
  let cursor = 0;
  for (const w of fastWindows) {
    const ws = Math.max(cursor, w.start);
    const we = Math.min(rawDur, w.end);
    if (ws > cursor + 0.05) pieces.push({ start: cursor, end: ws, speed: 1 });
    if (we > ws + 0.05) pieces.push({ start: ws, end: we, speed: w.speed });
    cursor = Math.max(cursor, we);
  }
  if (rawDur > cursor + 0.05) pieces.push({ start: cursor, end: rawDur, speed: 1 });

  const outFile = join(OUT_DIR, 'terminal-contributor.webm');
  if (pieces.length <= 1) {
    execFileSync(
      'ffmpeg',
      ['-y', '-v', 'error', '-i', RAW_VIDEO, '-c:v', 'libvpx-vp9', '-crf', '22', '-b:v', '0', '-row-mt', '1', '-cpu-used', '4', '-r', '30', '-pix_fmt', 'yuv420p', '-an', outFile],
      { stdio: 'inherit' },
    );
  } else {
    console.log('[record-terminal] Applying real-wait speedups:', pieces.map((p) => `${p.start.toFixed(1)}-${p.end.toFixed(1)}s@${p.speed.toFixed(1)}x`).join(', '));
    const filters = [];
    const labels = [];
    pieces.forEach((p, idx) => {
      const lbl = `v${idx}`;
      labels.push(`[${lbl}]`);
      const pts = p.speed === 1 ? 'PTS-STARTPTS' : `(PTS-STARTPTS)/${p.speed.toFixed(3)}`;
      filters.push(`[0:v]trim=start=${p.start.toFixed(3)}:end=${p.end.toFixed(3)},setpts=${pts}[${lbl}]`);
    });
    filters.push(`${labels.join('')}concat=n=${pieces.length}:v=1:a=0,fps=30,format=yuv420p[vout]`);
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-v', 'error',
        '-i', RAW_VIDEO,
        '-filter_complex', filters.join(';'),
        '-map', '[vout]',
        '-c:v', 'libvpx-vp9',
        '-crf', '22',
        '-b:v', '0',
        '-row-mt', '1',
        '-cpu-used', '4',
        '-r', '30',
        '-pix_fmt', 'yuv420p',
        '-an',
        outFile,
      ],
      { stdio: 'inherit' },
    );
  }

  const finalDur = Number(
    execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', outFile], {
      encoding: 'utf8',
    }).trim(),
  );
  console.log(`[record-terminal] Wrote terminal-contributor.webm (${finalDur.toFixed(2)}s)`);
} finally {
  rmSync(TMP_DIR, { recursive: true, force: true });
  rmSync(FRESH, { recursive: true, force: true });
}
