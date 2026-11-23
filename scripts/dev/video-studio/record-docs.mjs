#!/usr/bin/env node
/**
 * Records the VS Code-style dark editor walkthrough clips in Playwright Chromium
 * inside the Linux container (1920x1080, 30 fps, WebM VP9, no audio):
 *
 *   1. docs-paper-trail.webm — ARCHITECTURE.md, DESIGN.md, ROADMAP.md,
 *      RELEASE_NOTES.md, and docs/decisions/ (scrolling S1–S19 file list).
 *   2. docs-s18-mock.webm — docs/decisions/S18-agent-mcp.md (M2 plan, tool
 *      table, snapshot outline, risky-step table) + approved M2 HTML mock
 *      (agents-s18-m2.html rendered cleanly with zero local file paths).
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('/opt/studio/node_modules/playwright-core');

const WORK = '/work';
const OUT_DIR = process.env.STUDIO_OUT || '/out';
const TMP_DIR = '/tmp/studio-docs';
mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(TMP_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function naturalDecisionSort(a, b) {
  const na = Number(/^S(\d+)/.exec(a)?.[1] ?? 999);
  const nb = Number(/^S(\d+)/.exec(b)?.[1] ?? 999);
  return na !== nb ? na - nb : a.localeCompare(b);
}

const ROOT_FILES = ['ARCHITECTURE.md', 'CONTRIBUTING.md', 'DESIGN.md', 'README.md', 'RELEASE_NOTES.md', 'ROADMAP.md', 'SECURITY.md'];
const decisionFiles = readdirSync(join(WORK, 'docs', 'decisions'))
  .filter((f) => f.endsWith('.md'))
  .sort(naturalDecisionSort);

const fileMap = {};
for (const name of ROOT_FILES) {
  const full = join(WORK, name);
  if (existsSync(full)) fileMap[name] = readFileSync(full, 'utf8');
}
for (const name of decisionFiles) {
  const key = `docs/decisions/${name}`;
  fileMap[key] = readFileSync(join(WORK, 'docs', 'decisions', name), 'utf8');
}

const mockHtmlPath = join(WORK, 'apps', 'desktop', 'test', 'video', 'assets', 'agents-s18-m2.html');
const mockHtmlRaw = readFileSync(mockHtmlPath, 'utf8');
// Force dark theme cleanly and strip external Google Fonts link so offline/container renders instantly with system/Inter font.
const mockHtml = mockHtmlRaw
  .replace(/<html lang="en">/, '<html lang="en" data-theme="dark">')
  .replace(/<link href="https:\/\/fonts\.googleapis\.com[^"]*">/, '');

const EDITOR_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Chord — Editor</title>
<style>
  :root {
    --bg: #0c0f17;
    --bar: #090c13;
    --side: #0f131f;
    --tab-bg: #0d111b;
    --tab-active: #141a29;
    --border: rgba(148, 163, 184, 0.14);
    --text: #e2e8f0;
    --muted: #64748b;
    --subtle: #94a3b8;
    --lilac: #c084fc;
    --blue: #60a5fa;
    --sky: #7dd3fc;
    --green: #34d399;
    --rose: #f472b6;
    --amber: #fbbf24;
    --highlight-bg: rgba(192, 132, 252, 0.09);
    --highlight-border: rgba(192, 132, 252, 0.55);
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1920px;
    height: 1080px;
    overflow: hidden;
    background: var(--bg);
    color: var(--text);
    font-family: "Inter", "Segoe UI", system-ui, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .ide {
    display: grid;
    grid-template-rows: 38px 1fr 28px;
    width: 1920px;
    height: 1080px;
  }
  /* Title bar */
  .titlebar {
    background: var(--bar);
    border-bottom: 1px solid var(--border);
    display: flex;
    align-items: center;
    padding: 0 16px;
    gap: 14px;
    font-size: 13px;
    color: var(--subtle);
  }
  .dots { display: flex; gap: 8px; }
  .dots span { width: 12px; height: 12px; border-radius: 50%; }
  .dots span:nth-child(1) { background: #ef4444; opacity: 0.85; }
  .dots span:nth-child(2) { background: #f59e0b; opacity: 0.85; }
  .dots span:nth-child(3) { background: #10b981; opacity: 0.85; }
  .title-pill {
    margin: 0 auto;
    background: rgba(148, 163, 184, 0.08);
    border: 1px solid var(--border);
    border-radius: 7px;
    padding: 4px 18px;
    font-size: 13px;
    color: #cbd5e1;
    letter-spacing: 0.01em;
    min-width: 420px;
    text-align: center;
  }
  .title-right {
    width: 60px;
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--lilac);
    font-weight: 600;
  }

  /* Main workbench */
  .main {
    display: grid;
    grid-template-columns: 52px 300px 1fr;
    min-height: 0;
    transition: grid-template-columns 0.45s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .main.preview-wide {
    grid-template-columns: 52px 0px 1fr;
  }

  /* Activity bar */
  .activity {
    background: var(--bar);
    border-right: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    align-items: center;
    padding-top: 12px;
    gap: 18px;
  }
  .act-icon {
    width: 36px;
    height: 36px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    color: var(--muted);
    position: relative;
  }
  .act-icon.active {
    color: var(--text);
  }
  .act-icon.active::before {
    content: "";
    position: absolute;
    left: -8px;
    top: 6px;
    bottom: 6px;
    width: 3px;
    border-radius: 0 3px 3px 0;
    background: var(--lilac);
  }

  /* Explorer */
  .sidebar {
    background: var(--side);
    border-right: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow: hidden;
  }
  .side-hdr {
    padding: 12px 16px 10px;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.1em;
    color: var(--muted);
    text-transform: uppercase;
  }
  .tree-root {
    padding: 6px 14px;
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.06em;
    color: #cbd5e1;
    display: flex;
    align-items: center;
    gap: 6px;
    border-top: 1px solid var(--border);
  }
  .tree {
    flex: 1;
    overflow-y: auto;
    padding: 4px 0 24px;
    scrollbar-width: thin;
    scrollbar-color: rgba(148,163,184,0.22) transparent;
  }
  .tree-item {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 31px;
    padding-right: 14px;
    font-size: 13.5px;
    color: #cbd5e1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    border-left: 2px solid transparent;
    transition: background 0.18s ease, color 0.18s ease;
  }
  .tree-item.folder {
    color: #e2e8f0;
    font-weight: 500;
  }
  .tree-item.active {
    background: rgba(192, 132, 252, 0.14);
    color: #ffffff;
    border-left-color: var(--lilac);
    font-weight: 600;
  }
  .tree-item.pulse {
    background: rgba(96, 165, 250, 0.18);
    color: #ffffff;
    border-left-color: var(--blue);
  }
  .badge-md {
    font-family: "JetBrains Mono", monospace;
    font-size: 10px;
    font-weight: 700;
    color: var(--sky);
    background: rgba(56, 189, 248, 0.12);
    border-radius: 4px;
    padding: 1px 4px;
    flex: none;
  }
  .badge-html {
    font-family: "JetBrains Mono", monospace;
    font-size: 10px;
    font-weight: 700;
    color: #fb923c;
    background: rgba(251, 146, 60, 0.14);
    border-radius: 4px;
    padding: 1px 4px;
    flex: none;
  }
  .chev {
    width: 14px;
    text-align: center;
    color: var(--muted);
    font-size: 11px;
    flex: none;
  }
  .decisions-box {
    overflow: hidden;
    transition: max-height 0.45s cubic-bezier(0.22, 1, 0.36, 1);
  }

  /* Editor area */
  .editor-col {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    background: var(--bg);
  }
  .tabs {
    height: 42px;
    background: var(--tab-bg);
    border-bottom: 1px solid var(--border);
    display: flex;
    align-items: stretch;
    overflow: hidden;
  }
  .tab {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 18px;
    font-size: 13.5px;
    color: var(--subtle);
    border-right: 1px solid var(--border);
    border-top: 2px solid transparent;
    white-space: nowrap;
  }
  .tab.active {
    background: var(--bg);
    color: #ffffff;
    border-top-color: var(--lilac);
    font-weight: 500;
  }
  .breadcrumbs {
    height: 32px;
    background: var(--bg);
    border-bottom: 1px solid var(--border);
    display: flex;
    align-items: center;
    padding: 0 22px;
    gap: 8px;
    font-size: 12.5px;
    color: var(--subtle);
  }
  .breadcrumbs .sep { color: var(--muted); }
  .breadcrumbs .leaf { color: #f1f5f9; font-weight: 500; }
  .breadcrumbs .pill-preview {
    margin-left: auto;
    font-size: 11.5px;
    font-weight: 600;
    color: var(--green);
    background: rgba(52, 211, 153, 0.12);
    border: 1px solid rgba(52, 211, 153, 0.3);
    padding: 2px 10px;
    border-radius: 999px;
  }

  .code-scroll {
    flex: 1;
    overflow-y: auto;
    padding: 18px 0 80px;
    font-family: "JetBrains Mono", ui-monospace, monospace;
    font-size: 16.5px;
    line-height: 1.66;
    scrollbar-width: thin;
    scrollbar-color: rgba(148,163,184,0.22) transparent;
  }
  .code-line {
    display: grid;
    grid-template-columns: 74px 1fr;
    padding: 0 36px 0 0;
    border-left: 3px solid transparent;
    min-height: 27px;
  }
  .code-line.hl {
    background: var(--highlight-bg);
    border-left-color: var(--highlight-border);
  }
  .code-line.tbl-hdr {
    background: rgba(96, 165, 250, 0.08);
  }
  .code-line.code-blk {
    background: rgba(15, 23, 42, 0.72);
  }
  .ln {
    text-align: right;
    padding-right: 22px;
    color: #475569;
    user-select: none;
    font-variant-numeric: tabular-nums;
    font-size: 14.5px;
  }
  .src {
    white-space: pre-wrap;
    word-break: break-word;
    color: #dbe4f0;
  }
  .tok-h1 { color: #d8b4fe; font-weight: 700; font-size: 19px; }
  .tok-h2 { color: #c084fc; font-weight: 700; font-size: 17.5px; }
  .tok-h3 { color: #7dd3fc; font-weight: 700; }
  .tok-bold { color: #ffffff; font-weight: 700; }
  .tok-em { color: #cbd5e1; font-style: italic; }
  .tok-code {
    color: #34d399;
    background: rgba(52, 211, 153, 0.11);
    border-radius: 4px;
    padding: 0 5px;
  }
  .tok-link-t { color: #60a5fa; text-decoration: underline; text-underline-offset: 3px; }
  .tok-link-u { color: #64748b; }
  .tok-bullet { color: #f472b6; font-weight: 700; }
  .tok-pipe { color: #475569; }
  .tok-hr { color: #334155; }
  .tok-fence { color: #94a3b8; }
  .tok-ref { color: #60a5fa; font-weight: 700; }
  .tok-warn { color: #fbbf24; font-weight: 700; }
  .tok-codeblk { color: #93c5fd; }

  .preview-frame {
    flex: 1;
    width: 100%;
    border: 0;
    background: #1b1820;
    display: none;
  }

  /* Status bar */
  .statusbar {
    background: #111827;
    border-top: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 16px;
    font-size: 12px;
    color: var(--subtle);
  }
  .sb-group { display: flex; align-items: center; gap: 16px; }
  .sb-branch {
    color: var(--lilac);
    font-weight: 600;
  }
</style>
</head>
<body>
<div class="ide">
  <header class="titlebar">
    <div class="dots"><span></span><span></span><span></span></div>
    <div class="title-pill" id="titlePill">ARCHITECTURE.md — chord-browser</div>
    <div class="title-right">Chord</div>
  </header>

  <div class="main" id="workbench">
    <aside class="activity">
      <div class="act-icon active" title="Explorer">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
      </div>
      <div class="act-icon" title="Search">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
      </div>
      <div class="act-icon" title="Source Control">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 21V9a9 9 0 0 0 9 9"/></svg>
      </div>
      <div class="act-icon" title="Extensions">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></svg>
      </div>
    </aside>

    <aside class="sidebar">
      <div class="side-hdr">Explorer</div>
      <div class="tree-root"><span>▾</span> CHORD-BROWSER</div>
      <div class="tree" id="tree"></div>
    </aside>

    <section class="editor-col">
      <div class="tabs" id="tabs"></div>
      <div class="breadcrumbs" id="breadcrumbs"></div>
      <div class="code-scroll" id="codeScroll"></div>
      <iframe class="preview-frame" id="previewFrame" src="about:blank"></iframe>
    </section>
  </div>

  <footer class="statusbar">
    <div class="sb-group">
      <span class="sb-branch">⎇ main</span>
      <span>0 errors · 0 warnings</span>
    </div>
    <div class="sb-group">
      <span id="sbPos">Ln 1, Col 1</span>
      <span>Spaces: 2</span>
      <span>UTF-8</span>
      <span>LF</span>
      <span id="sbLang">Markdown</span>
    </div>
  </footer>
</div>

<script>
const FILES = __FILES_JSON__;
const DECISIONS = __DECISIONS_JSON__;
const ROOTS = __ROOTS_JSON__;

let activePath = 'ARCHITECTURE.md';
let decisionsOpen = false;
let openTabs = ['ARCHITECTURE.md', 'DESIGN.md', 'ROADMAP.md', 'RELEASE_NOTES.md'];

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function highlightInline(raw) {
  let s = esc(raw);
  // Inline code first (protect content with placeholders)
  const codes = [];
  s = s.replace(/\`([^\`]+)\`/g, (_, c) => {
    const idx = codes.push('<span class="tok-code">\`' + c + '\`</span>') - 1;
    return '\\x00CODE' + idx + '\\x00';
  });
  // Markdown links [text](url)
  s = s.replace(/\\[([^\\]]+)\\]\\(([^)]+)\\)/g, '<span class="tok-link-t">[$1]</span><span class="tok-link-u">($2)</span>');
  // Bold
  s = s.replace(/\\*\\*([^*]+)\\*\\*/g, '<span class="tok-bold">**$1**</span>');
  // Italic (single *)
  s = s.replace(/(^|[^*])\\*([^*\\n]+)\\*/g, '$1<span class="tok-em">*$2*</span>');
  // Table pipes
  if (raw.trim().startsWith('|')) {
    s = s.replace(/\\|/g, '<span class="tok-pipe">|</span>');
  }
  s = s.replace(/\\x00CODE(\\d+)\\x00/g, (_, i) => codes[Number(i)]);
  return s;
}

function renderMarkdownLines(text) {
  const lines = text.split(/\\r?\\n/);
  let inFence = false;
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const num = i + 1;
    let cls = 'code-line';
    let html = '';
    if (/^\`\`\`/.test(raw.trim())) {
      inFence = !inFence;
      cls += ' code-blk';
      html = '<span class="tok-fence">' + esc(raw) + '</span>';
    } else if (inFence) {
      cls += ' code-blk';
      let body = esc(raw);
      body = body.replace(/(\\[ref=e\\d+\\])/g, '<span class="tok-ref">$1</span>');
      body = body.replace(/(\\[password:[^\\]]+\\])/g, '<span class="tok-warn">$1</span>');
      html = '<span class="tok-codeblk">' + body + '</span>';
    } else if (/^# /.test(raw)) {
      html = '<span class="tok-h1">' + esc(raw) + '</span>';
    } else if (/^## /.test(raw)) {
      html = '<span class="tok-h2">' + esc(raw) + '</span>';
    } else if (/^### /.test(raw)) {
      html = '<span class="tok-h3">' + esc(raw) + '</span>';
    } else if (/^---+$/.test(raw.trim())) {
      html = '<span class="tok-hr">' + esc(raw) + '</span>';
    } else if (/^\\|\\s*---/.test(raw.trim())) {
      cls += ' tbl-hdr';
      html = '<span class="tok-pipe">' + esc(raw) + '</span>';
    } else if (/^\\s*([-*]|\\d+\\.)\\s+/.test(raw)) {
      const m = /^(\\s*)([-*]|\\d+\\.)(\\s+)(.*)$/.exec(raw);
      html = esc(m[1]) + '<span class="tok-bullet">' + esc(m[2]) + '</span>' + esc(m[3]) + highlightInline(m[4]);
    } else {
      if (raw.trim().startsWith('|') && i + 1 < lines.length && /^\\|\\s*---/.test(lines[i + 1].trim())) {
        cls += ' tbl-hdr';
      }
      html = highlightInline(raw);
    }
    out.push('<div class="' + cls + '" data-line="' + num + '"><span class="ln">' + num + '</span><span class="src">' + (html || ' ') + '</span></div>');
  }
  return out.join('');
}

function renderTree() {
  const tree = document.getElementById('tree');
  const rows = [];
  rows.push('<div class="tree-item folder" style="padding-left:14px"><span class="chev">▾</span><span>docs</span></div>');
  rows.push('<div class="tree-item folder' + (decisionsOpen ? '' : '') + '" id="dir-decisions" style="padding-left:28px"><span class="chev">' + (decisionsOpen ? '▾' : '▸') + '</span><span>decisions <span style="color:#64748b;font-size:12px">(' + DECISIONS.length + ')</span></span></div>');
  if (decisionsOpen) {
    for (const f of DECISIONS) {
      const p = 'docs/decisions/' + f;
      const cls = p === activePath ? 'tree-item active' : 'tree-item';
      rows.push('<div class="' + cls + '" data-path="' + p + '" style="padding-left:44px"><span class="badge-md">MD</span><span>' + f + '</span></div>');
    }
  }
  rows.push('<div class="tree-item folder" style="padding-left:14px"><span class="chev">▾</span><span>mocks</span></div>');
  rows.push('<div class="tree-item' + (activePath === 'mocks/agents-s18-m2.html' ? ' active' : '') + '" data-path="mocks/agents-s18-m2.html" style="padding-left:32px"><span class="badge-html">HTML</span><span>agents-s18-m2.html</span></div>');
  for (const f of ROOTS) {
    const cls = f === activePath ? 'tree-item active' : 'tree-item';
    rows.push('<div class="' + cls + '" data-path="' + f + '" style="padding-left:16px"><span class="badge-md">MD</span><span>' + f + '</span></div>');
  }
  tree.innerHTML = rows.join('');
}

function renderTabs() {
  const tabs = document.getElementById('tabs');
  tabs.innerHTML = openTabs.map((p) => {
    const label = p.split('/').pop();
    const isHtml = label.endsWith('.html');
    const badge = isHtml ? '<span class="badge-html">HTML</span>' : '<span class="badge-md">MD</span>';
    return '<div class="tab' + (p === activePath ? ' active' : '') + '">' + badge + '<span>' + label + '</span></div>';
  }).join('');
}

function renderBreadcrumbs(path) {
  const parts = ['chord-browser', ...path.split('/')];
  const isMock = path.endsWith('.html');
  document.getElementById('breadcrumbs').innerHTML =
    parts.map((part, idx) => (idx === parts.length - 1 ? '<span class="leaf">' + part + '</span>' : '<span>' + part + '</span><span class="sep">›</span>')).join('') +
    (isMock ? '<span class="pill-preview">Static HTML Mock · Approved 2026-11-22</span>' : '');
  document.getElementById('titlePill').textContent = path.split('/').pop() + ' — chord-browser';
  document.getElementById('sbLang').textContent = isMock ? 'HTML Preview' : 'Markdown';
}

window.__setTabs = (list) => {
  openTabs = [...list];
  renderTabs();
};

window.__setDecisionsOpen = (open) => {
  decisionsOpen = Boolean(open);
  renderTree();
};

window.__highlightTree = (path) => {
  document.querySelectorAll('.tree-item.pulse').forEach((el) => el.classList.remove('pulse'));
  const el = document.querySelector('.tree-item[data-path="' + path + '"]');
  if (el) {
    el.classList.add('pulse');
    el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
};

window.__openFile = (path, { wide = false } = {}) => {
  activePath = path;
  if (!openTabs.includes(path)) openTabs.push(path);
  renderTree();
  renderTabs();
  renderBreadcrumbs(path);

  const wb = document.getElementById('workbench');
  const codeScroll = document.getElementById('codeScroll');
  const preview = document.getElementById('previewFrame');

  if (path === 'mocks/agents-s18-m2.html') {
    wb.classList.toggle('preview-wide', wide);
    codeScroll.style.display = 'none';
    preview.style.display = 'block';
    if (!preview.src.includes('/mock/agents-s18-m2.html')) {
      preview.src = '/mock/agents-s18-m2.html';
    }
    document.getElementById('sbPos').textContent = 'Preview';
  } else {
    wb.classList.remove('preview-wide');
    preview.style.display = 'none';
    codeScroll.style.display = 'block';
    codeScroll.innerHTML = renderMarkdownLines(FILES[path] || '');
    codeScroll.scrollTop = 0;
    document.getElementById('sbPos').textContent = 'Ln 1, Col 1';
  }
};

window.__highlightLines = (start, end) => {
  document.querySelectorAll('.code-line.hl').forEach((el) => el.classList.remove('hl'));
  for (let n = start; n <= end; n++) {
    const el = document.querySelector('.code-line[data-line="' + n + '"]');
    if (el) el.classList.add('hl');
  }
};

window.__smoothScrollToLine = (line, durationMs = 2600) =>
  new Promise((resolve) => {
    const container = document.getElementById('codeScroll');
    const targetEl = document.querySelector('.code-line[data-line="' + line + '"]');
    if (!targetEl) return resolve();
    const startY = container.scrollTop;
    const endY = Math.max(0, targetEl.offsetTop - 90);
    const t0 = performance.now();
    const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    function frame(now) {
      const p = Math.min(1, (now - t0) / durationMs);
      container.scrollTop = startY + (endY - startY) * ease(p);
      const approxLine = Math.max(1, Math.round(container.scrollTop / 27.5) + 1);
      document.getElementById('sbPos').textContent = 'Ln ' + approxLine + ', Col 1';
      if (p < 1) requestAnimationFrame(frame);
      else resolve();
    }
    requestAnimationFrame(frame);
  });

window.__smoothScrollTree = (targetTop, durationMs = 2200) =>
  new Promise((resolve) => {
    const el = document.getElementById('tree');
    const startY = el.scrollTop;
    const t0 = performance.now();
    const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    function frame(now) {
      const p = Math.min(1, (now - t0) / durationMs);
      el.scrollTop = startY + (targetTop - startY) * ease(p);
      if (p < 1) requestAnimationFrame(frame);
      else resolve();
    }
    requestAnimationFrame(frame);
  });

window.__smoothScrollMock = (targetY, durationMs = 3200) =>
  new Promise((resolve) => {
    const frame = document.getElementById('previewFrame');
    const win = frame.contentWindow;
    const doc = frame.contentDocument;
    if (!win || !doc) return resolve();
    const maxScroll = Math.max(0, doc.documentElement.scrollHeight - win.innerHeight);
    const endY = Math.min(maxScroll, targetY);
    const startY = win.scrollY;
    const t0 = performance.now();
    const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    function step(now) {
      const p = Math.min(1, (now - t0) / durationMs);
      win.scrollTo(0, startY + (endY - startY) * ease(p));
      if (p < 1) requestAnimationFrame(step);
      else resolve();
    }
    requestAnimationFrame(step);
  });

window.__openFile('ARCHITECTURE.md');
</script>
</body>
</html>`;

const renderedEditorHtml = EDITOR_HTML
  .replace('__FILES_JSON__', JSON.stringify(fileMap).replace(/<\//g, '<\\/'))
  .replace('__DECISIONS_JSON__', JSON.stringify(decisionFiles))
  .replace('__ROOTS_JSON__', JSON.stringify(ROOT_FILES));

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

function encodeVp9(rawFile, outFile) {
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-v', 'error',
      '-i', rawFile,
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

const server = createServer((req, res) => {
  if (req.url === '/mock/agents-s18-m2.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(mockHtml);
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(renderedEditorHtml);
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}`;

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
  const context = await browser.newContext({ viewport: null });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const { windowId } = await cdp.send('Browser.getWindowForTarget');
  await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'fullscreen' } });
  await page.goto(baseUrl, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  await sleep(400);
  let vp = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
  if (vp.w !== 1920 || vp.h !== 1080) {
    try { execFileSync('xdotool', ['key', 'F11']); } catch {}
    await sleep(600);
    vp = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
  }
  console.log(`[record-docs] Fullscreen viewport: ${vp.w}x${vp.h}`);
  if (vp.w !== 1920 || vp.h !== 1080) {
    throw new Error(`Expected 1920x1080 fullscreen viewport, got ${vp.w}x${vp.h}`);
  }
  try { execFileSync('xdotool', ['mousemove', '1919', '1079']); } catch {}
  // Wait for Chromium's transient "To exit full screen, press and hold Esc" toast to fade completely.
  await sleep(4500);

  // ---------- Clip 1: docs-paper-trail.webm (~42 s) ----------
  console.log('[record-docs] Recording docs-paper-trail.webm ...');
  await page.evaluate(() => {
    window.__setTabs(['ARCHITECTURE.md', 'DESIGN.md', 'ROADMAP.md', 'RELEASE_NOTES.md']);
    window.__setDecisionsOpen(false);
    window.__openFile('ARCHITECTURE.md');
  });
  await sleep(400);

  const raw1 = join(TMP_DIR, 'docs-paper-trail.mkv');
  let grab = startX11Grab(raw1);
  try {
    await sleep(1600);
    // Scroll ARCHITECTURE.md to §1 Performance budgets & 6 Performance rules (lines 42–60)
    await page.evaluate(() => window.__smoothScrollToLine(41, 2800));
    await page.evaluate(() => window.__highlightLines(52, 59));
    await sleep(4800);

    // Switch to DESIGN.md -> §1 Principles (7 testable principles table, lines 28–41)
    await page.evaluate(() => window.__openFile('DESIGN.md'));
    await sleep(1000);
    await page.evaluate(() => window.__smoothScrollToLine(27, 2200));
    await page.evaluate(() => window.__highlightLines(32, 40));
    await sleep(5200);

    // Switch to ROADMAP.md -> Definition of done & Where we are
    await page.evaluate(() => window.__openFile('ROADMAP.md'));
    await sleep(900);
    await page.evaluate(() => window.__smoothScrollToLine(46, 2600));
    await page.evaluate(() => window.__highlightLines(48, 67));
    await sleep(4200);

    // Switch to RELEASE_NOTES.md -> 0.14.0 Agents & 0.13.x
    await page.evaluate(() => window.__openFile('RELEASE_NOTES.md'));
    await sleep(1000);
    await page.evaluate(() => window.__smoothScrollToLine(5, 1400));
    await page.evaluate(() => window.__highlightLines(5, 13));
    await sleep(3600);

    // Expand docs/decisions/ in the Explorer sidebar and sweep S1 -> S19, landing on S18-agent-mcp.md
    await page.evaluate(() => window.__setDecisionsOpen(true));
    await sleep(900);
    const sweepOrder = [
      'docs/decisions/S1-sqlite.md',
      'docs/decisions/S8-keyboard-routing.md',
      'docs/decisions/S11-ad-blocking.md',
      'docs/decisions/S15-your-data.md',
      'docs/decisions/S17-passwords.md',
      'docs/decisions/S18-agent-mcp.md',
      'docs/decisions/S19-antigravity-assistant.md',
      'docs/decisions/S18-agent-mcp.md',
    ];
    for (const p of sweepOrder) {
      await page.evaluate((path) => window.__highlightTree(path), p);
      await sleep(550);
    }
    await sleep(1800);
  } finally {
    await grab.stop();
  }
  encodeVp9(raw1, join(OUT_DIR, 'docs-paper-trail.webm'));
  console.log('[record-docs] Wrote docs-paper-trail.webm');

  // ---------- Clip 2: docs-s18-mock.webm (~36 s) ----------
  console.log('[record-docs] Recording docs-s18-mock.webm ...');
  await page.evaluate(() => {
    window.__setDecisionsOpen(true);
    window.__setTabs(['docs/decisions/S18-agent-mcp.md', 'mocks/agents-s18-m2.html']);
    window.__openFile('docs/decisions/S18-agent-mcp.md');
  });
  await sleep(500);

  const raw2 = join(TMP_DIR, 'docs-s18-mock.mkv');
  grab = startX11Grab(raw2);
  try {
    await sleep(1200);
    // Scroll to M2: plan & Tools and schemas table (lines 145–165)
    await page.evaluate(() => window.__smoothScrollToLine(145, 2800));
    await page.evaluate(() => window.__highlightLines(155, 164));
    await sleep(4200);

    // Scroll to accessibility outline example (lines 174–191)
    await page.evaluate(() => window.__smoothScrollToLine(174, 2200));
    await page.evaluate(() => window.__highlightLines(178, 190));
    await sleep(3600);

    // Scroll to What counts as risky table (lines 229–256)
    await page.evaluate(() => window.__smoothScrollToLine(229, 2400));
    await page.evaluate(() => window.__highlightLines(233, 255));
    await sleep(3800);

    // Switch cleanly to the approved M2 static HTML mock (wide preview, zero local path)
    await page.evaluate(() => window.__openFile('mocks/agents-s18-m2.html', { wide: true }));
    await sleep(2600);

    // Smoothly scroll through Section 1 (first action), Section 2 (risky step), Section 2b (Send data + Allow until done), Section 3 (blue bar)
    await page.evaluate(() => window.__smoothScrollMock(520, 2800));
    await sleep(2400);
    await page.evaluate(() => window.__smoothScrollMock(1120, 2800));
    await sleep(2600);
    await page.evaluate(() => window.__smoothScrollMock(2160, 3200));
    await sleep(2800);
  } finally {
    await grab.stop();
  }
  encodeVp9(raw2, join(OUT_DIR, 'docs-s18-mock.webm'));
  console.log('[record-docs] Wrote docs-s18-mock.webm');

  await context.close();
} finally {
  await browser.close();
  server.close();
  rmSync(TMP_DIR, { recursive: true, force: true });
}
