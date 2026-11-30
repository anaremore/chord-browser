/**
 * #607 (control/reach.ts): when a tab being acted in shares a site, or a renderer process, with any page of its group.
 */
import type { WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';

/** Each fake page's group, as tabs.ts' relatedGroup would give it (that's #605's record: tested in tabs-related-group.test). */
const groups = new Map<object, object[]>();
vi.mock('electron', () => ({}));
const { reachConflict, reachReady, setReachGroup } = await import('../../src/main/control/reach');
await reachReady();
setReachGroup((contents) => (groups.get(contents) ?? []) as WebContents[]);

let ids = 1000;
/** A page: its frames (the first is its main frame), each by origin and renderer process; the page it came from, if any. */
function page(frames: [origin: string, process: number][], opener?: object) {
  const made = frames.map(([origin, processId]) => ({ origin, processId, url: `${origin}/` }));
  const contents = {
    id: ++ids,
    mainFrame: Object.assign(made[0]!, { framesInSubtree: made }),
    isDestroyed: () => false,
    getURL: () => made[0]!.url,
  };
  if (opener) {
    groups.set(contents, [...(groups.get(opener) ?? []), opener]);
    groups.set(opener, [...(groups.get(opener) ?? []), contents]);
  }
  return contents;
}
const as = (c: ReturnType<typeof page>) => c as unknown as WebContents;

describe('A member the acted tab conflicts with (#607, Opus’s B2)', () => {
  // [what, the acted tab's frames, the member's frames, conflict?, the matched frame in the member]
  const rows: [string, [string, number][], [string, number][], boolean, boolean?][] = [
    ['the same site, its main frame', [['https://shop.test', 1]], [['https://www.shop.test', 2]], true, false],
    ['a frame of the member of the same site (opener.frames[0])', [['https://shop.test', 1]], [['https://notes.test', 3], ['https://shop.test', 4]], true, true],
    ['a frame of the acted tab of the member’s site (a pay button’s frame and its popup)', [['https://shop.test', 1], ['https://pay.test', 5]], [['https://pay.test', 6]], true, false],
    ['another site sharing a renderer process (document.domain, or anything told apart only by it)', [['https://shop.test', 7]], [['https://elsewhere.test', 7]], true, false],
    // Controls: never refused.
    ['a tab of another site it opened (notes → a code host)', [['https://notes.test', 8]], [['https://code.test', 9]], false],
    ['a sign-in popup of another site, the opener with no frame of it', [['https://shop.test', 10], ['https://ads.test', 11]], [['https://id.test', 12]], false],
    ['an opaque frame (sandboxed) is no site', [['https://shop.test', 13], ['null', 14]], [['https://id.test', 15], ['null', 16]], false],
  ];
  for (const [what, mine, theirs, conflict, inFrame] of rows) {
    it(what, () => {
      const acted = page(mine);
      const member = page(theirs, acted);
      const found = reachConflict(as(acted));
      expect(found !== null, what).toBe(conflict);
      if (found) {
        expect(found.member.id).toBe(member.id);
        expect(found.inFrame).toBe(inFrame);
      }
      // And the other way round: the member acted in sees the same.
      expect(reachConflict(as(member)) !== null, `${what}, from the member`).toBe(conflict);
    });
  }

  it('a tab with no company: nothing; frames that can’t be read, the member’s or its own: a conflict (fail closed)', () => {
    const alone = page([['https://shop.test', 20]]);
    expect(reachConflict(as(alone))).toBeNull();
    const acted = page([['https://shop.test', 21]]);
    const member = page([['https://other.test', 22]], acted);
    Object.defineProperty(member.mainFrame, 'framesInSubtree', { get: () => { throw new Error('gone'); } });
    expect(reachConflict(as(acted))?.member.id).toBe(member.id);
    // The acted tab's own frames can't be read, with any company: a conflict too.
    const blind = page([['https://shop.test', 23]]);
    const company = page([['https://other.test', 24]], blind);
    Object.defineProperty(blind.mainFrame, 'framesInSubtree', { get: () => { throw new Error('gone'); } });
    expect(reachConflict(as(blind))?.member.id).toBe(company.id);
  });
});
