/**
 * #44, item 3: test-the-web's built site, cached between runs (test/forms/ttw.ts), is checked on every cache hit, as
 * corpus.ts checks DuckDuckGo's: a cached site whose files changed since it was built (a broken cache, or a file
 * edited in it) isn't trusted; the site is fetched and built again. No network here: the fetch is refused, so a site
 * not trusted comes back as "couldn't fetch".
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let cache: string;

beforeEach(() => {
  cache = mkdtempSync(join(process.env['CHORD_TEST_TEMP'] ?? tmpdir(), 'chord-ttw-cache-'));
  vi.stubEnv('CHORD_FORMS_CACHE', cache);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('no network in this test');
    }),
  );
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(cache, { recursive: true, force: true });
});

/** A built site in the cache, as ensureSite leaves one: its files, and built.json with what it records. */
async function builtSite(record: (siteDir: string) => Record<string, unknown>) {
  const { SITE_COMMIT } = await import('../forms/ttw');
  const siteDir = join(cache, `ttw-${SITE_COMMIT.slice(0, 12)}`, 'site');
  mkdirSync(join(siteDir, 'forms'), { recursive: true });
  writeFileSync(join(siteDir, 'index.html'), '<title>test-the-web</title>');
  writeFileSync(join(siteDir, 'forms', 'login.html'), '<form><input name=username><input type=password></form>');
  writeFileSync(join(siteDir, '..', 'built.json'), `${JSON.stringify(record(siteDir))}\n`);
  return siteDir;
}

describe('test-the-web’s cached build, checked on a hit (#44)', () => {
  it('as built: used, nothing fetched', async () => {
    const { ensureSite, siteRecord } = await import('../forms/ttw');
    const siteDir = await builtSite((dir) => siteRecord(dir));
    expect(await ensureSite()).toEqual({ ok: true, siteDir });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a file changed since it was built: not trusted, built again (here: the fetch refused)', async () => {
    const { ensureSite, siteRecord } = await import('../forms/ttw');
    const siteDir = await builtSite((dir) => siteRecord(dir));
    writeFileSync(join(siteDir, 'forms', 'login.html'), '<form><input name=username></form>');
    const result = await ensureSite();
    expect(result.ok).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('a stamp from before this check (no hash of the site): built again', async () => {
    const { ensureSite, SITE_COMMIT } = await import('../forms/ttw');
    await builtSite(() => ({ commit: SITE_COMMIT, tree: 'cfe1fd07b79554c973b99bfd1338017a6ca242ff4462829617b2fc0f9476304f' }));
    expect((await ensureSite()).ok).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
