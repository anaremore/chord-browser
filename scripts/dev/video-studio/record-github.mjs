#!/usr/bin/env node
/**
 * Records logged-out GitHub walkthrough clips in a fresh Playwright Chromium
 * context inside the Linux container (1920x1080, 30 fps, WebM VP9, no audio):
 *
 *   1. github-repo-prs.webm — github.com/anaremore/chord-browser repo home,
 *      PR #110 (conversation + checks), and PR #112 (conversation + checks).
 *   2. github-ci-release.webm — green CI Actions workflow run (full 6-platform
 *      E2E matrix) + .github/workflows/release.yml (packaging, Windows Artifact
 *      Signing, and check-fuses.mjs).
 *
 * Privacy/visual rules enforced on every page:
 *   - Fresh incognito browser context, never signed in.
 *   - Dismisses/hides cookie banners and sign-in upsell overlays.
 *   - Audits all visible avatars and logs any non-owner avatars; stops scroll
 *     above any third-party contributor section.
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('/opt/studio/node_modules/playwright-core');

const OUT_DIR = process.env.STUDIO_OUT || '/out';
const TMP_DIR = '/tmp/studio-github';
mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(TMP_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CI_RUN_URL = process.env.CHORD_CI_RUN_URL || 'https://github.com/anaremore/chord-browser/actions/runs/45253460825';

function startX11Grab(rawFile) {
  const display = process.env.DISPLAY || ':99';
  const proc = spawn(
    'ffmpeg',
    [
      '-y',
      '-v', 'error',
      '-f', 'x11grab',
      '-framerate', '30',
      '-video_size', '1920x1080',
      '-i', display,
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-crf', '14',
      '-pix_fmt', 'yuv420p',
      rawFile,
    ],
    { stdio: ['pipe', 'ignore', 'inherit'] },
  );
  return {
    async stop() {
      if (proc.exitCode !== null) return;
      proc.stdin.write('q');
      proc.stdin.end();
      await new Promise((r) => proc.once('close', r));
    },
  };
}

function getDuration(file) {
  return Number(
    execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file], {
      encoding: 'utf8',
    }).trim(),
  );
}

function concatWithFade(segmentFiles, outFile, fadeSec = 0.35) {
  if (segmentFiles.length === 1) {
    execFileSync(
      'ffmpeg',
      ['-y', '-v', 'error', '-i', segmentFiles[0], '-c:v', 'libvpx-vp9', '-crf', '22', '-b:v', '0', '-row-mt', '1', '-cpu-used', '4', '-r', '30', '-pix_fmt', 'yuv420p', '-an', outFile],
      { stdio: 'inherit' },
    );
    return;
  }
  const durations = segmentFiles.map(getDuration);
  const inputs = segmentFiles.flatMap((f) => ['-i', f]);
  const filters = [];
  for (let i = 0; i < segmentFiles.length; i++) {
    filters.push(`[${i}:v]fps=30,format=yuv420p,setpts=PTS-STARTPTS[v${i}]`);
  }
  let cur = 'v0';
  let offset = durations[0] - fadeSec;
  for (let i = 1; i < segmentFiles.length; i++) {
    const out = i === segmentFiles.length - 1 ? 'vout' : `x${i}`;
    filters.push(`[${cur}][v${i}]xfade=transition=fade:duration=${fadeSec.toFixed(2)}:offset=${Math.max(0.1, offset).toFixed(3)}[${out}]`);
    cur = out;
    offset += durations[i] - fadeSec;
  }
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-v', 'error',
      ...inputs,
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

async function prepGitHubPage(page, { zoom = 1.15, hideContributors = false } = {}) {
  await page.waitForLoadState('domcontentloaded');
  await sleep(1600);
  // Click any cookie reject/dismiss button if GitHub shows one.
  for (const label of ['Reject', 'Dismiss', 'Accept essential', 'Close']) {
    const btn = page.locator(`#wcpConsentBannerCtrl button:has-text("${label}"), [data-testid="cookie-banner"] button:has-text("${label}")`).first();
    if (await btn.isVisible().catch(() => false)) {
      await btn.click().catch(() => {});
      await sleep(300);
    }
  }
  await page.evaluate(
    ({ z, hideContrib }) => {
      document.documentElement.style.zoom = String(z);
      // Hide logged-out cookie banners, sign-up nagging banners, and popover prompts that cover content.
      const style = document.createElement('style');
      style.textContent = `
        #wcpConsentBannerCtrl,
        [data-testid="cookie-banner"],
        .js-cookie-consent-banner,
        .signup-prompt-bg,
        .js-notice,
        .flash-banner,
        .Popover-message,
        .Header-old .header-logged-out-cta,
        img[alt*="claude" i],
        img[alt*="bot" i],
        img[src*="avatars.githubusercontent.com/in/"] { display: none !important; }
        ${hideContrib ? `a[href$="/graphs/contributors"], .BorderGrid-row:has(a[href$="/graphs/contributors"]) { display: none !important; }` : ''}
      `;
      document.head.appendChild(style);
      window.scrollTo(0, 0);
    },
    { z: zoom, hideContrib: hideContributors },
  );
  await sleep(500);
  await auditAvatars(page);
}

async function auditAvatars(page) {
  const found = await page.evaluate(() => {
    const imgs = [...document.querySelectorAll('img')];
    return imgs
      .filter((img) => {
        const r = img.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && /avatar/i.test(img.src + ' ' + (img.className || ''));
      })
      .map((img) => ({ alt: img.alt || '', src: img.src }));
  });
  const foreign = found.filter((a) => !/anaremore/i.test(a.alt) && !a.src.includes('u/'));
  console.log(`[record-github] Avatars on ${page.url()}: ${found.length} total (${found.map((a) => a.alt || 'no-alt').slice(0, 8).join(', ')})`);
  if (foreign.length) {
    console.log('[record-github] Note: non-owner avatar entries detected:', foreign);
  }
}

async function smoothScroll(page, targetY, durationMs = 3000) {
  await page.evaluate(
    ({ endY, ms }) =>
      new Promise((resolve) => {
        const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        const dst = Math.min(max, endY);
        const startY = window.scrollY;
        const t0 = performance.now();
        const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
        function step(now) {
          const p = Math.min(1, (now - t0) / ms);
          window.scrollTo(0, startY + (dst - startY) * ease(p));
          if (p < 1) requestAnimationFrame(step);
          else resolve();
        }
        requestAnimationFrame(step);
      }),
    { endY: targetY, ms: durationMs },
  );
}

async function scrollToText(page, text, offset = 120, durationMs = 2600) {
  const y = await page.evaluate(
    ({ needle, off }) => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        if (node.textContent && node.textContent.includes(needle)) {
          const el = node.parentElement;
          if (el) {
            const rect = el.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
              return Math.max(0, window.scrollY + rect.top - off);
            }
          }
        }
      }
      return null;
    },
    { needle: text, off: offset },
  );
  if (y !== null) {
    await smoothScroll(page, y, durationMs);
  }
}

const browser = await chromium.launch({
  headless: false,
  args: [
    '--start-fullscreen',
    '--window-position=0,0',
    '--window-size=1920,1080',
    '--disable-infobars',
    '--no-first-run',
    '--no-default-browser-check',
  ],
});

try {
  // Fresh unauthenticated context, dark mode matching Chord.
  const context = await browser.newContext({
    viewport: null,
    colorScheme: 'dark',
    locale: 'en-US',
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const { windowId } = await cdp.send('Browser.getWindowForTarget');
  await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'fullscreen' } });
  await sleep(400);
  let vp = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
  if (vp.w !== 1920 || vp.h !== 1080) {
    try { execFileSync('xdotool', ['key', 'F11']); } catch {}
    await sleep(600);
    vp = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
  }
  console.log(`[record-github] Fullscreen viewport: ${vp.w}x${vp.h}`);
  if (vp.w !== 1920 || vp.h !== 1080) {
    throw new Error(`Expected 1920x1080 fullscreen viewport, got ${vp.w}x${vp.h}`);
  }
  try { execFileSync('xdotool', ['mousemove', '1919', '1079']); } catch {}
  // Wait for Chromium's transient fullscreen Esc toast to fade completely before recording.
  await sleep(4500);

  // ==================== CLIP 1: github-repo-prs.webm ====================
  const prsSegments = [];

  // Segment 1: Repo home
  console.log('[record-github] Segment 1: repo home ...');
  await page.goto('https://github.com/anaremore/chord-browser', { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await prepGitHubPage(page, { zoom: 1.12, hideContributors: true });
  const segRepo = join(TMP_DIR, 'seg1-repo.mkv');
  let grab = startX11Grab(segRepo);
  try {
    await sleep(2200);
    await smoothScroll(page, 620, 3200);
    await sleep(2200);
  } finally {
    await grab.stop();
  }
  prsSegments.push(segRepo);

  // Segment 2: PR #110 conversation (8 review rounds + Neon review commits)
  console.log('[record-github] Segment 2: PR #110 conversation ...');
  await page.goto('https://github.com/anaremore/chord-browser/pull/110', { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await prepGitHubPage(page, { zoom: 1.15 });
  const segPr110 = join(TMP_DIR, 'seg2-pr110.mkv');
  grab = startX11Grab(segPr110);
  try {
    await sleep(1800);
    await scrollToText(page, 'Neon review', 260, 3800);
    await sleep(3200);
    await scrollToText(page, 'review 8', 320, 2600);
    await sleep(2600);
  } finally {
    await grab.stop();
  }
  prsSegments.push(segPr110);

  async function expandChecksSidebar() {
    // Expand the "CI" workflow accordion in the PR Checks left rail so all 28 green checks show.
    const ciBtn = page.locator('summary:has-text("CI"), button:has-text("CI")').first();
    if (await ciBtn.isVisible().catch(() => false)) {
      await ciBtn.click().catch(() => {});
      await sleep(900);
    }
    const firstCheck = page.locator('a[href*="/checks?check_run_id="]').first();
    if (await firstCheck.isVisible().catch(() => false)) {
      await firstCheck.click().catch(() => {});
      await sleep(1200);
    }
  }

  // Segment 3: PR #110 checks
  console.log('[record-github] Segment 3: PR #110 checks ...');
  await page.goto('https://github.com/anaremore/chord-browser/pull/110/checks', { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await prepGitHubPage(page, { zoom: 1.08 });
  await expandChecksSidebar();
  const segPr110Checks = join(TMP_DIR, 'seg3-pr110-checks.mkv');
  grab = startX11Grab(segPr110Checks);
  try {
    await sleep(4200);
  } finally {
    await grab.stop();
  }
  prsSegments.push(segPr110Checks);

  // Segment 4: PR #112 conversation (risky steps, owner's bug 1, Allow until done)
  console.log('[record-github] Segment 4: PR #112 conversation ...');
  await page.goto('https://github.com/anaremore/chord-browser/pull/112', { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await prepGitHubPage(page, { zoom: 1.15 });
  const segPr112 = join(TMP_DIR, 'seg4-pr112.mkv');
  grab = startX11Grab(segPr112);
  try {
    await sleep(1800);
    await scrollToText(page, 'typing never lands', 280, 3600);
    await sleep(3000);
    await scrollToText(page, 'Allow until done', 340, 2200);
    await sleep(2600);
  } finally {
    await grab.stop();
  }
  prsSegments.push(segPr112);

  // Segment 5: PR #112 checks
  console.log('[record-github] Segment 5: PR #112 checks ...');
  await page.goto('https://github.com/anaremore/chord-browser/pull/112/checks', { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await prepGitHubPage(page, { zoom: 1.08 });
  await expandChecksSidebar();
  const segPr112Checks = join(TMP_DIR, 'seg5-pr112-checks.mkv');
  grab = startX11Grab(segPr112Checks);
  try {
    await sleep(4200);
  } finally {
    await grab.stop();
  }
  prsSegments.push(segPr112Checks);

  console.log('[record-github] Encoding github-repo-prs.webm ...');
  concatWithFade(prsSegments, join(OUT_DIR, 'github-repo-prs.webm'));

  // ==================== CLIP 2: github-ci-release.webm ====================
  const ciSegments = [];

  // Segment 1: Green CI Actions run (full 6-platform E2E matrix)
  console.log('[record-github] Segment 1: CI workflow run ...');
  await page.goto(CI_RUN_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await prepGitHubPage(page, { zoom: 1.05 });
  // Give the workflow graph SVG time to render cleanly.
  await sleep(1500);
  const segCi = join(TMP_DIR, 'seg1-ci.mkv');
  grab = startX11Grab(segCi);
  try {
    await sleep(3000);
    await smoothScroll(page, 540, 3600);
    await sleep(3200);
    await smoothScroll(page, 1150, 3600);
    await sleep(3000);
  } finally {
    await grab.stop();
  }
  ciSegments.push(segCi);

  // Segment 2: .github/workflows/release.yml
  console.log('[record-github] Segment 2: release.yml ...');
  await page.goto('https://github.com/anaremore/chord-browser/blob/main/.github/workflows/release.yml', { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await prepGitHubPage(page, { zoom: 1.15 });
  const relMetrics = await page.evaluate(() => {
    const codeArea = document.querySelector('#read-only-cursor-text-area, .react-code-lines, [data-testid="code-lines-container"]');
    const top = codeArea ? window.scrollY + codeArea.getBoundingClientRect().top : 240;
    const height = codeArea ? codeArea.getBoundingClientRect().height : document.documentElement.scrollHeight - 400;
    return { top, height, scrollHeight: document.documentElement.scrollHeight };
  });
  const lineY = (line) => Math.max(0, Math.round(relMetrics.top + (relMetrics.height * (line - 1)) / 469 - 140));
  const segRel = join(TMP_DIR, 'seg2-release.mkv');
  grab = startX11Grab(segRel);
  try {
    await sleep(1600);
    // Scroll smoothly to 6-platform packaging matrix (lines 25-45)
    await smoothScroll(page, lineY(26), 2400);
    await sleep(3000);
    // Scroll smoothly to Windows Artifact Signing (lines 138-158)
    await smoothScroll(page, lineY(138), 3200);
    await sleep(3200);
    // Scroll smoothly to check-fuses.mjs & signature checks (lines 280-305)
    await smoothScroll(page, lineY(282), 3200);
    await sleep(3400);
  } finally {
    await grab.stop();
  }
  ciSegments.push(segRel);

  console.log('[record-github] Encoding github-ci-release.webm ...');
  concatWithFade(ciSegments, join(OUT_DIR, 'github-ci-release.webm'));

  await context.close();
} finally {
  await browser.close();
  rmSync(TMP_DIR, { recursive: true, force: true });
}
