/**
 * #607 (control/reach.ts): when a tab being acted in shares a site, or a renderer process, with any page of its group.
 */
import type { WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';

/** Each fake page's group, as tabs.ts' relatedGroup would give it (that's #605's record: tested in tabs-related-group.test). */
const groups = new Map<object, object[]>();
vi.mock('electron', () => ({}));
const { navigationCame, navigationStarted, navigationUnderWay, reachAddress, reachConflict, reachPending, reachReady, reachSettled, reachSites, setReachGroup } = await import('../../src/main/control/reach');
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
        expect(found.member?.id).toBe(member.id);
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
    expect(reachConflict(as(acted))?.member?.id).toBe(member.id);
    // The acted tab's own frames can't be read, with any company: a conflict too.
    const blind = page([['https://shop.test', 23]]);
    const company = page([['https://other.test', 24]], blind);
    Object.defineProperty(blind.mainFrame, 'framesInSubtree', { get: () => { throw new Error('gone'); } });
    expect(reachConflict(as(blind))?.member?.id).toBe(company.id);
  });
});

describe('Where pages are going (Fable’s B2 and B4 on #610)', () => {
  it('a member’s navigation under way into the acted tab’s site counts, till it stops loading; the acted tab’s own too', () => {
    const acted = page([['https://shop.test', 60]]);
    const member = page([['https://id.test', 61]], acted);
    expect(reachConflict(as(acted))).toBeNull();
    reachPending(as(member), 7, 'https://shop.test/callback');
    expect(reachConflict(as(acted))).toMatchObject({ url: 'https://shop.test/callback', site: 'shop.test', bySite: true });
    reachSettled(as(member));
    expect(reachConflict(as(acted))).toBeNull();
    // The acted tab's own, the other way round.
    reachPending(as(acted), 3, 'https://www.id.test/');
    expect(reachConflict(as(acted))?.member?.id).toBe(member.id);
    reachSettled(as(acted));
  });

  it('a member’s about:blank or blob: under way counts by the origin it will have; one whose origin can’t be read, as any (Fable’s S1 on #610 r2)', () => {
    // The acted page (shop.test) sends the window it opened (id.test) to about:blank before the lease: shop.test's origin.
    const acted = page([['https://shop.test', 70]]);
    const member = page([['https://id.test', 71]], acted);
    reachPending(as(member), 0, reachAddress('about:blank', { origin: 'https://shop.test' }));
    expect(reachConflict(as(acted))).toMatchObject({ site: 'shop.test', bySite: true });
    reachSettled(as(member));
    // A blob: of the acted site's.
    reachPending(as(member), 0, reachAddress('blob:https://shop.test/5d1c', null));
    expect(reachConflict(as(acted))).toMatchObject({ site: 'shop.test', bySite: true });
    reachSettled(as(member));
    // Any about: address takes the initiator's origin: a trailing slash, a fragment, srcdoc (#610 r3, Opus's (a); (d)).
    for (const url of ['about:blank/', 'about:blank/#x', 'about:srcdoc', 'ABOUT:BLANK?x']) {
      reachPending(as(member), 0, reachAddress(url, { origin: 'https://shop.test' }));
      expect(reachConflict(as(acted)), url).toMatchObject({ site: 'shop.test', bySite: true });
      reachSettled(as(member));
    }
    // Started by a frame of the member's own site, or an opaque one, or a data: address: no conflict.
    for (const [url, initiator] of [['about:blank', { origin: 'https://id.test' }], ['about:srcdoc', { origin: 'null' }], ['data:text/html,x', null], ['blob:null/5d1c', null]] as const) {
      reachPending(as(member), 0, reachAddress(url, initiator));
      expect(reachConflict(as(acted)), url).toBeNull();
      reachSettled(as(member));
    }
    // No initiator (it went first), or one that throws as it's read: unknown, a conflict, on either side.
    const gone = { get origin(): string { throw new Error('gone'); } };
    for (const initiator of [null, gone]) {
      reachPending(as(member), 0, reachAddress('about:blank', initiator));
      expect(reachConflict(as(acted))).toMatchObject({ bySite: false });
      expect(reachSites(as(member))).toBeNull();
      reachSettled(as(member));
      reachPending(as(acted), 0, reachAddress('about:blank#x', initiator));
      expect(reachConflict(as(acted))?.member?.id).toBe(member.id);
      reachSettled(as(acted));
    }
    expect(reachConflict(as(acted))).toBeNull();
  });

  it('where the step goes (back, navigate) counts as the tab’s own site', () => {
    const acted = page([['https://id.test', 62]]);
    const member = page([['https://shop.test', 63]], acted);
    expect(reachConflict(as(acted))).toBeNull();
    expect(reachConflict(as(acted), 'https://shop.test/callback')?.member?.id).toBe(member.id);
    expect(reachConflict(as(acted), 'https://elsewhere.test/')).toBeNull();
  });

  it('a match by renderer process only is told apart from one by site', () => {
    const acted = page([['https://shop.test', 64]]);
    page([['https://elsewhere.test', 64]], acted);
    expect(reachConflict(as(acted))).toMatchObject({ bySite: false });
  });
});

describe('Failing closed (Opus’s N3, N4 and S4 on #610)', () => {
  it('a frame that throws as it’s read (gone meanwhile), the member’s or its own: a conflict', () => {
    const acted = page([['https://shop.test', 30]]);
    const member = page([['https://other.test', 31], ['https://ads.test', 32]], acted);
    Object.defineProperty(member.mainFrame.framesInSubtree[1]!, 'origin', { get: () => { throw new Error('gone'); } });
    expect(reachConflict(as(acted))?.member?.id).toBe(member.id);
    const blind = page([['https://shop.test', 33], ['https://ads.test', 34]]);
    const company = page([['https://other.test', 35]], blind);
    Object.defineProperty(blind.mainFrame.framesInSubtree[1]!, 'processId', { get: () => { throw new Error('gone'); } });
    expect(reachConflict(as(blind))?.member?.id).toBe(company.id);
  });

  it('no group handed in (tabs.ts not loaded): every tab counts as reaching one, unnamed', async () => {
    vi.resetModules();
    const fresh = await import('../../src/main/control/reach');
    await fresh.reachReady();
    expect(fresh.reachMembers(as(page([['https://shop.test', 40]])))).toBeNull();
    expect(fresh.reachConflict(as(page([['https://shop.test', 41]])))).toEqual({ member: null, url: '', inFrame: false, site: null, bySite: false });
  });

  it('no site list (it didn’t load): any company counts, and no web address’s site is known', async () => {
    vi.resetModules();
    vi.doMock('@chord/core/password-sites', () => Promise.reject(new Error('not loaded')));
    try {
      const fresh = await import('../../src/main/control/reach');
      await fresh.reachReady();
      fresh.setReachGroup((contents) => (groups.get(contents) ?? []) as WebContents[]);
      const acted = page([['https://shop.test', 50]]);
      const member = page([['https://other.test', 51]], acted);
      expect(fresh.reachConflict(as(acted))?.member?.id).toBe(member.id);
      expect(fresh.reachSiteOf('https://other.test/')).toBeNull();
      expect(fresh.reachSiteKnown('https://other.test/')).toBe(false);
      expect(fresh.reachSiteKnown('about:blank')).toBe(true);
    } finally {
      vi.doUnmock('@chord/core/password-sites');
    }
  });
});

describe('A navigation under way in a page', () => {
  it('from each start until it has come, or the page stops loading; none while only its pictures load; a page never heard of, while it loads', () => {
    const loads = { now: true };
    const p = { isLoading: () => loads.now } as unknown as WebContents;
    expect(navigationUnderWay(p), 'never heard of').toBe(true);
    reachSettled(p);
    expect(navigationUnderWay(p), 'pictures').toBe(false);
    navigationStarted(p);
    navigationStarted(p);
    navigationCame(p);
    expect(navigationUnderWay(p), 'one of two came').toBe(true);
    navigationCame(p);
    navigationCame(p);
    expect(navigationUnderWay(p)).toBe(false);
    // One more commit than starts takes nothing from the next one.
    navigationStarted(p);
    expect(navigationUnderWay(p)).toBe(true);
    loads.now = false;
    expect(navigationUnderWay(p)).toBe(false);
    loads.now = true;
    reachSettled(p);
    expect(navigationUnderWay(p)).toBe(false);
  });
});
