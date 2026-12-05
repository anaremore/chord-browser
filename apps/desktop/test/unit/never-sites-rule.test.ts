/** There's one rule for which site an entry of the *Never read* list is for: core's `neverSiteKey` (#736). */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('which site a Never read entry is for', () => {
  // The diagnostics tool had one of its own, and an entry it read otherwise let a frame's errors through (Fable on #763).
  const root = resolve(import.meta.dirname, '../../../..');
  const sources = ['packages/core/src', 'packages/data/src', 'packages/ipc/src', 'apps/desktop/src'].flatMap((dir) =>
    readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f)).map((f) => [`${dir}/${f.replaceAll('\\', '/')}`, readFileSync(join(root, dir, f), 'utf8')] as const),
  );
  /** Cutting a scheme, a `www.`, a port or a path off something, or making it an address: what a rule of its own would do. */
  const READS_A_SITE = /replace\(\/\^?\(?(?:www|https|\[a-z\])|replace\(\/\[\/:\]|new URL\(`https?:|\.endsWith\(`\.\$/;

  it('whatever has to do with the list and reads a site out of something is named here, with why', () => {
    const found = sources.flatMap(([file, text]) => (/never(?:Sites|Site|Keys|Frames)|isNeverReadable|NEVER_LIST/.test(text) ? text.split('\n').filter((l) => READS_A_SITE.test(l)).map((l) => `${file}: ${l.trim()}`) : []));
    const allowed: [RegExp, why: string][] = [
      [/^packages\/core\/src\/control-tools\.ts: /, 'the rule itself, and the page’s own host'],
      [/^packages\/core\/src\/assistant-diagnostics\.ts: return raw\.split/, 'a script’s address in a stack, with no sign-in in it'],
      [/^packages\/core\/src\/model\.ts: .*actSites/i, 'sites it may act on, another list'],
      [/^apps\/desktop\/src\/renderer\/overlay\/results\.ts: return `\$\{u\.host/, 'how a page’s address is shown'],
    ];
    expect(found.filter((l) => !allowed.some(([where]) => where.test(l)))).toEqual([]);
    // Looked for where there is one, so it would be found.
    expect(found.some((l) => l.startsWith('packages/core/src/control-tools.ts: '))).toBe(true);
  });
});
