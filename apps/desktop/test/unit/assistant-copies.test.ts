/**
 * Codex asked to delete its copy of a chat (#735), with the real CodexSession and small stand-ins for Codex: only an answer counts.
 * One that can't be started, crashes or is stopped by quitting leaves the copy on the list in panel.json, for the next launch.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyState, type State } from '@chord/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false }, shell: {}, clipboard: {}, BrowserWindow: class {}, WebContentsView: class {}, net: {}, nativeImage: {}, ClipboardItem: class {} }));
const { AssistantService } = await import('../../src/main/assistant/service');
const { Store } = await import('../../src/main/store');

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
});

/** A Codex that logs each thread it's asked to delete, then does `then`. */
const CODEX = (log: string, then: string) => `
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.method === 'initialize') return say({ id: m.id, result: {} });
  if (m.method !== 'thread/delete') return;
  appendFileSync(${JSON.stringify(log)}, m.params.threadId + ' ' + process.pid + '\\n');
  ${then}
});
`;

async function service(codex: string | null, left: { provider: string; id: string }[]) {
  const dir = mkdtempSync(join(tmpdir(), 'chord-copies-'));
  dirs.push(dir);
  const log = join(dir, 'asked.txt');
  const script = join(dir, 'codex.mjs');
  if (codex !== null) writeFileSync(script, CODEX(log, codex));
  const state: State = emptyState();
  const store = new Store(state);
  const browser = { store, allWindows: [], peeks: { isOpen: () => false }, tabs: { get: () => undefined }, assistantBars: false };
  const persistence = { assistant: async () => ({ removed: [], threads: [] }) };
  const made = new AssistantService(browser as never, persistence as never, dir);
  const inner = made as unknown as { opened: Promise<void>; left: unknown[]; statuses: Record<string, unknown>; launches: Record<string, unknown>; leaveCopies(c: unknown[]): void; clearing: boolean };
  await inner.opened;
  inner.statuses['codex'] = { provider: 'codex', installed: codex !== null, signedIn: true, version: '1', models: null };
  if (codex !== null) inner.launches['codex'] = { command: codex === 'missing' ? join(dir, 'no-codex') : process.execPath, prefix: [script], env: {} };
  inner.leaveCopies(left);
  const asked = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);
  const saved = () => (JSON.parse(readFileSync(join(dir, 'assistant', 'panel.json'), 'utf8')) as { left: { id: string }[] }).left.map((c) => c.id);
  return { made, inner, asked, saved };
}
const THREE = ['cccccccc-1', 'cccccccc-2', 'cccccccc-3'].map((id) => ({ provider: 'codex', id }));

describe('Codex’s copies of chats', { timeout: 30_000 }, () => {
  it.each([
    ['it deletes each', 'say({ id: m.id, result: {} });'],
    ['it has no such thread, which is an answer too', "say({ id: m.id, error: { message: 'no such thread' } });"],
  ])('%s: asked one at a time, and off the list', async (_what, then) => {
    const t = await service(`${then}`, THREE);
    await vi.waitFor(() => expect(t.inner.clearing).toBe(false), { timeout: 20_000 });
    expect(t.asked().map((l) => l.split(' ')[0])).toEqual(THREE.map((c) => c.id));
    await vi.waitFor(() => expect(t.saved()).toEqual([]));
  });

  it.each<[string, string | null]>([
    ['it crashes when asked', 'process.exit(1);'],
    ['it can’t be started', 'missing'],
    ['it isn’t installed', null],
  ])('%s: each is kept for the next launch', async (_what, codex) => {
    const t = await service(codex, THREE);
    await vi.waitFor(() => expect(t.inner.clearing).toBe(false), { timeout: 20_000 });
    // Written while they were tried, which takes no time when there's nothing to start.
    await vi.waitFor(() => expect(t.saved()).toEqual(THREE.map((c) => c.id)));
  });

  it('quitting right after every chat was cleared: the list is in panel.json, whole, before Chord goes', async () => {
    const many = Array.from({ length: 5000 }, (_, i) => ({ provider: 'codex', id: `cccccccc-${i}` }));
    const t = await service(null, many);
    await t.made.quit();
    expect(t.saved()).toEqual(many.map((c) => c.id));
  });

  it('quitting as it’s asked: it’s stopped, no other is started, and all that weren’t done are kept', async () => {
    const t = await service(`if (m.params.threadId.endsWith('1')) say({ id: m.id, result: {} });`, THREE);
    await vi.waitFor(() => expect(t.asked()).toHaveLength(2), { timeout: 20_000 });
    const pid = Number(t.asked()[1]!.split(' ')[1]);
    // Codex never answers: quitting doesn't wait for it, or this would never end.
    await t.made.quit();
    expect(t.saved()).toEqual(['cccccccc-2', 'cccccccc-3']);
    const runs = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    await vi.waitFor(() => expect(runs()).toBe(false), { timeout: 10_000 });
    await vi.waitFor(() => expect(t.inner.clearing).toBe(false));
    expect(t.asked()).toHaveLength(2);
  });
});
