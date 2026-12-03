/** #714: when a session's pages may load, with their extensions' content scripts in (extensions/scripts-ready.ts), Chromium's turns stood in for. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { putsScriptsInPages, ScriptsReady } from '../../src/main/extensions/scripts-ready';

const LIMIT = 100;
let warn: ReturnType<typeof vi.spyOn>;
/** A session whose turns are answered by the test, in order: as Electron does, with a rejection (there's no such folder). */
const sessionOf = () => {
  const turns: (() => void)[] = [];
  const paths: string[] = [];
  const loadExtension = (path: string) => {
    paths.push(path);
    return new Promise<never>((_resolve, reject) => void turns.push(() => reject(new Error('Extension directory not found'))));
  };
  return { session: { extensions: { loadExtension } } as never, turns, paths };
};
/** Whatever is due has run. */
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  warn.mockRestore();
});

describe('a session’s pages', () => {
  it('wait two turns behind the extensions just loaded, one after the other, and no more', async () => {
    const ready = new ScriptsReady(LIMIT);
    const { session, turns, paths } = sessionOf();
    expect(ready.pending(session)).toBeNull();
    const wait = ready.hold(session);
    expect(ready.pending(session)).toBe(wait);
    await settle();
    // The second is asked for once the first is answered: only then are the scripts themselves asked for.
    expect(turns).toHaveLength(1);
    turns[0]!();
    await settle();
    expect(turns).toHaveLength(2);
    expect(ready.pending(session)).toBe(wait);
    turns[1]!();
    await wait;
    expect(ready.pending(session)).toBeNull();
    expect(turns).toHaveLength(2);
    // Under a file: nothing anyone could put there to load.
    for (const path of paths) expect(path.startsWith(process.execPath)).toBe(true);
    await vi.advanceTimersByTimeAsync(LIMIT * 2);
    expect(warn).not.toHaveBeenCalled();
  });

  it('wait while the extensions are still being loaded again: the turns come after', async () => {
    const ready = new ScriptsReady(LIMIT);
    const { session, turns } = sessionOf();
    let loaded: () => void = () => undefined;
    void ready.hold(session, new Promise<void>((resolve) => (loaded = resolve)));
    await settle();
    expect(turns).toEqual([]);
    expect(ready.pending(session)).not.toBeNull();
    loaded();
    await settle();
    expect(turns).toHaveLength(1);
  });

  it('go when the limit is over, and it’s said once', async () => {
    const ready = new ScriptsReady(LIMIT);
    const { session, turns } = sessionOf();
    const wait = ready.hold(session);
    await vi.advanceTimersByTimeAsync(LIMIT - 1);
    expect(ready.pending(session)).toBe(wait);
    await vi.advanceTimersByTimeAsync(1);
    await wait;
    expect(ready.pending(session)).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]![0])).toMatch(/weren’t ready after \d+ ms/);
    // Answered after all: nothing more.
    turns[0]!();
    await settle();
    expect(warn).toHaveBeenCalledOnce();
  });

  it('go at once if it can’t be told, and it’s said', async () => {
    const ready = new ScriptsReady(LIMIT);
    const gone = { extensions: { loadExtension: () => { throw new Error('gone'); } } } as never; // prettier-ignore
    await ready.hold(gone);
    expect(ready.pending(gone)).toBeNull();
    expect(String(warn.mock.calls[0]![0])).toMatch(/couldn’t be told/);
  });

  it('loaded again meanwhile: those that waited for the first wait for the newer', async () => {
    const ready = new ScriptsReady(LIMIT);
    const { session, turns } = sessionOf();
    let firstOver = false;
    const first = ready.hold(session).then(() => (firstOver = true));
    const second = ready.hold(session, new Promise(() => undefined));
    await settle();
    turns[0]!();
    await settle();
    turns[1]!();
    await settle();
    expect(firstOver).toBe(false);
    expect(ready.pending(session)).toBe(second);
    await vi.advanceTimersByTimeAsync(LIMIT);
    await Promise.all([first, second]);
    expect(ready.pending(session)).toBeNull();
  });

  it('of another session wait for their own', () => {
    const ready = new ScriptsReady(LIMIT);
    void ready.hold(sessionOf().session);
    expect(ready.pending(sessionOf().session)).toBeNull();
  });
});

it.each<[unknown, boolean]>([
  [{ content_scripts: [{ matches: ['<all_urls>'], js: ['a.js'] }] }, true],
  [{ permissions: ['scripting'] }, true],
  [{ permissions: ['storage', 'userScripts'] }, true],
  [{ content_scripts: [] }, false],
  [{ permissions: ['declarativeNetRequest'] }, false],
  [{}, false],
  [undefined, false],
  [null, false],
])('%j puts scripts in pages: %s', (manifest, puts) => {
  expect(putsScriptsInPages(manifest)).toBe(puts);
});
