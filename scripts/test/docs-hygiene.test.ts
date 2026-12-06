/**
 * Holds Chord's Markdown corpus lean and accurate (AGENTS.md invariant 13): byte caps stop PR-by-PR diaries and copied
 * schemas from creeping back into ARCHITECTURE.md, DESIGN.md and docs/, and repo paths named in core docs must exist.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');

const ARCHITECTURE_MAX_BYTES = 200_000;
const DESIGN_MAX_BYTES = 125_000;
const DOCS_FILE_MAX_BYTES = 70_000;
/** Excludes append-only RELEASE_NOTES.md so cutting a release never trips the cap. */
const TOTAL_MARKDOWN_MAX_BYTES = 1_250_000;

const REPO_PREFIXES = ['apps/', 'packages/', 'scripts/', 'docs/', 'site/', 'flatpak/', '.github/', '.claude/', 'LICENSES/'];
const GENERATED_OR_PLANNED_PATHS = new Set(['apps/desktop/out', 'apps/desktop/release', 'docs/screenshots']);

function walkMarkdown(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', 'out', '.tmp'].includes(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkMarkdown(full, out);
    else if (entry.name.endsWith('.md')) out.push(full);
  }
  return out;
}

/** Extracts explicit repo-root paths and relative Markdown links (ignoring globs, commands with spaces, and URLs). */
function referencedRepoPaths(relDoc: string, text: string): string[] {
  const docDir = dirname(join(root, relDoc));
  const codeSpans = [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]!.trim());
  const linkTargets = [...text.matchAll(/\]\(([^)\s#]+)(?:#[^)]*)?\)/g)].map((m) => m[1]!.trim());
  const missing: string[] = [];

  for (const raw of new Set([...codeSpans, ...linkTargets])) {
    if (!raw || /\s|[<>*$]/.test(raw) || /^(?:https?|mailto|chord|file):/i.test(raw)) continue;
    let resolved: string | undefined;
    if (raw.startsWith('./') || raw.startsWith('../')) {
      resolved = resolve(docDir, raw);
    } else if (REPO_PREFIXES.some((prefix) => raw.startsWith(prefix))) {
      resolved = resolve(root, raw);
    }
    if (!resolved) continue;
    const norm = relative(root, resolved).replaceAll('\\', '/').replace(/\/$/, '');
    if (GENERATED_OR_PLANNED_PATHS.has(norm)) continue;
    if (!existsSync(resolved)) missing.push(`${relDoc} -> ${raw}`);
  }
  return missing;
}

describe('documentation hygiene and byte budgets', () => {
  const files = walkMarkdown(root).map((full) => {
    const rel = relative(root, full).replaceAll('\\', '/');
    const text = readFileSync(full, 'utf8');
    return { rel, text, bytes: Buffer.byteLength(text, 'utf8') };
  });

  it(`keeps ARCHITECTURE.md at or below ${ARCHITECTURE_MAX_BYTES.toLocaleString()} bytes`, () => {
    const arch = files.find((f) => f.rel === 'ARCHITECTURE.md')!;
    expect(arch.bytes).toBeLessThanOrEqual(ARCHITECTURE_MAX_BYTES);
  });

  it(`keeps DESIGN.md at or below ${DESIGN_MAX_BYTES.toLocaleString()} bytes`, () => {
    const design = files.find((f) => f.rel === 'DESIGN.md')!;
    expect(design.bytes).toBeLessThanOrEqual(DESIGN_MAX_BYTES);
  });

  it(`keeps each file under docs/ at or below ${DOCS_FILE_MAX_BYTES.toLocaleString()} bytes`, () => {
    const oversized = files
      .filter((f) => f.rel.startsWith('docs/') && f.bytes > DOCS_FILE_MAX_BYTES)
      .map((f) => `${f.rel} (${f.bytes} B)`);
    expect(oversized).toEqual([]);
  });

  it(`keeps total Markdown volume (excluding RELEASE_NOTES.md) at or below ${TOTAL_MARKDOWN_MAX_BYTES.toLocaleString()} bytes`, () => {
    const total = files
      .filter((f) => f.rel !== 'RELEASE_NOTES.md')
      .reduce((sum, f) => sum + f.bytes, 0);
    expect(total).toBeLessThanOrEqual(TOTAL_MARKDOWN_MAX_BYTES);
  });

  it('names only existing repo paths across core docs and docs/', () => {
    const coreDocs = new Set(['AGENTS.md', 'ARCHITECTURE.md', 'DESIGN.md', 'CONTRIBUTING.md', 'ROADMAP.md', 'README.md']);
    const broken = files
      .filter((f) => coreDocs.has(f.rel) || f.rel.startsWith('docs/'))
      .flatMap((f) => referencedRepoPaths(f.rel, f.text));
    expect(broken).toEqual([]);
  });
});
