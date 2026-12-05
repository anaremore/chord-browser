/**
 * #620: what a tab's frame held fails as the frame goes (sends.ts' failHeldFrom), each part of it, and the action's
 * card that's left with nothing comes down without being anyone's answer (act-steps.ts' askHeld); the tab's frame record
 * (frame-sends.ts).
 */
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({}));
const { failHeldFrom, holdSends, sendHoldDeps, takeDroppedAfter, watchSends } = await import('../../src/main/control/sends');
const { askHeld, FRAME_WENT } = await import('../../src/main/control/act-steps');
const { FrameSessions, frameSessionsOf, onTrip, yourLoadStarts, siteTripped, tabTripped, tripTab, TOP_CHAIN_MS, TOP_GRACE_MS } = await import('../../src/main/control/frame-sends');
const { HandedOver, OpenCards } = await import('../../src/main/control/handed-over');

const tick = () => new Promise((r) => setTimeout(r, 0));

/** A tab with a send hold on an attached debugger; every Fetch answer kept, by request id. */
function tab() {
  const debug = new EventEmitter();
  const answers = new Map<string, string>();
  Object.assign(debug, {
    isAttached: () => true,
    sendCommand: async (method: string, params: { requestId?: string }) => {
      if (params?.requestId) answers.set(params.requestId, method);
    },
  });
  const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false, getURL: () => 'https://game.example/', debugger: debug }) as unknown as WebContents;
  holdSends(contents);
  const asked: { sites: string[]; signal: AbortSignal }[] = [];
  let frameGone = 0;
  sendHoldDeps(contents, {
    whose: () => 'agent',
    ask: (sites, _why, signal) => {
      asked.push({ sites, signal });
      return new Promise(() => undefined);
    },
    siteOf: (u) => new URL(u).origin,
    frameGone: () => void frameGone++,
  });
  /** A POST paused in a session, to that frame's own site (each frame another: each its own card). */
  const paused = (requestId: string, session?: string, url = `https://${session ?? 'page'}.example/b`) => debug.emit('message', {}, 'Fetch.requestPaused', { requestId, request: { method: 'POST', url }, resourceType: 'Fetch' }, session);
  const how = (requestId: string) => answers.get(requestId) ?? 'held';
  return { contents, paused, how, asked, frameGone: () => frameGone };
}

describe('failHeldFrom (#620)', () => {
  it('between actions: what the frame held fails, on the card or waiting for one; a card left with nothing comes down, the next asks; counted and said', async () => {
    const t = tab();
    t.paused('f1-card', 'f1');
    await tick();
    // Up on a card now: its own; then another frame's, waiting.
    t.paused('f2-wait', 'f2');
    t.paused('f1-wait', 'f1');
    // f1's to another site: not on that card, waiting for its own.
    t.paused('f1-idle', 'f1', 'https://elsewhere.example/b');
    await tick();
    expect(t.asked).toHaveLength(1);
    failHeldFrom(t.contents, new Set(['f1']));
    expect([t.how('f1-card'), t.how('f1-wait'), t.how('f1-idle'), t.how('f2-wait')]).toEqual(['Fetch.failRequest', 'Fetch.failRequest', 'Fetch.failRequest', 'held']);
    // The card held only f1's: down, and the next (f2's) asked.
    expect(t.asked[0]!.signal.aborted).toBe(true);
    expect(t.asked).toHaveLength(2);
    // That next card names only what's still held: never the failed one's site.
    expect(t.asked[1]!.sites).toEqual(['https://f2.example']);
    expect(takeDroppedAfter(t.contents)).toBe(3);
    expect(t.frameGone()).toBe(1);
    // Nothing of that frame's: nothing changes, nothing said.
    failHeldFrom(t.contents, new Set(['f9']));
    expect(t.frameGone()).toBe(1);
  });

  it('in an action: what the frame held fails, the rest stays; when nothing’s left, the action is told (its card comes down), never denied', async () => {
    const t = tab();
    const w = watchSends(t.contents, null)!;
    t.paused('a', 'f1');
    t.paused('b', 'f2');
    await tick();
    const first = w.gone();
    failHeldFrom(t.contents, new Set(['f1']));
    expect(w.held().map((h) => h.url)).toHaveLength(1);
    expect(first.aborted).toBe(false);
    failHeldFrom(t.contents, new Set(['f2']));
    expect(w.held()).toEqual([]);
    expect(first.aborted).toBe(true);
    // A fresh signal for what comes next.
    expect(w.gone().aborted).toBe(false);
    w.end();
  });
});

describe('askHeld and a frame gone (#620, #627 r1’s N6)', () => {
  it('its card comes down with nothing held, and the step goes on: no deny, no refusal; said as the frame’s, never “allowed” (#627 r2, Opus’s S)', async () => {
    const t = tab();
    const w = watchSends(t.contents, null)!;
    t.paused('a', 'f1');
    await tick();
    let finish: () => void = () => undefined;
    const acting = new Promise<void>((done) => (finish = done));
    const denied = vi.spyOn(w, 'deny');
    const cards: AbortSignal[] = [];
    const answer = askHeld(
      w,
      acting,
      (_held, _sites, _why, takeDown) => {
        cards.push(takeDown);
        return new Promise((done) => takeDown.addEventListener('abort', () => done('waiting'), { once: true }));
      },
      () => null,
      'https://game.example',
    );
    await tick();
    expect(cards).toHaveLength(1);
    failHeldFrom(t.contents, new Set(['f1']));
    await tick();
    expect(cards[0]!.aborted).toBe(true);
    finish();
    expect(await answer).toBe(FRAME_WENT);
    expect(denied).not.toHaveBeenCalled();
    w.end();
  });

  it('something newly held as the card comes down gets a card of its own: never the user’s no (#627 r2, both reviewers’ N)', async () => {
    const t = tab();
    const w = watchSends(t.contents, null)!;
    t.paused('a', 'f1');
    await tick();
    let finish: () => void = () => undefined;
    const acting = new Promise<void>((done) => (finish = done));
    const denied = vi.spyOn(w, 'deny');
    const cards: AbortSignal[] = [];
    const answer = askHeld(
      w,
      acting,
      (_held, _sites, _why, takeDown) => {
        cards.push(takeDown);
        return new Promise((done) => takeDown.addEventListener('abort', () => done('waiting'), { once: true }));
      },
      () => null,
      'https://game.example',
    );
    await tick();
    // The frame goes (its card comes down), and the page's own POST is held before askHeld looks again: its card next.
    failHeldFrom(t.contents, new Set(['f1']));
    t.paused('b');
    await tick();
    expect(cards).toHaveLength(2);
    expect(denied).not.toHaveBeenCalled();
    expect(t.how('b')).toBe('held');
    finish();
    // Its second card left up (no one answers it here).
    void answer;
    w.end();
  });
});

describe('A frame on its way out (#627 r2, both reviewers’ B)', () => {
  it('what it sends after its navigation starts fails at once, in an action or between them, counted and said; another frame’s is held', async () => {
    const t = tab();
    const frames = frameSessionsOf(t.contents);
    frames.attached('f1', 'F1', undefined);
    frames.attached('f2', 'F2', undefined);
    expect(frames.going('Page.frameStartedNavigating', { frameId: 'F1', navigationType: 'differentDocument' }, 'f1')).toEqual(new Set(['f1']));
    t.paused('between', 'f1');
    t.paused('other', 'f2');
    await tick();
    expect([t.how('between'), t.how('other')]).toEqual(['Fetch.failRequest', 'held']);
    const w = watchSends(t.contents, null)!;
    t.paused('in-action', 'f1');
    await tick();
    expect(t.how('in-action')).toBe('Fetch.failRequest');
    expect(w.held()).toEqual([]);
    expect(takeDroppedAfter(t.contents)).toBe(2);
    expect(t.frameGone()).toBe(2);
    // Its navigation ended with it still there (a 204: the tab stopped loading, by the browser's word): asked again.
    frames.stopped();
    t.paused('after', 'f1');
    await tick();
    expect(t.how('after')).toBe('held');
    w.end();
  });
});

describe('#627 r4: a navigation’s own request, and the commit’s backstop', () => {
  it('a going frame’s own navigation request (a form’s POST, its Document): asked as ever, and Allow lets it go; another frame’s Document in that session is dropped (a 204: hold.drop) (Fable’s S)', async () => {
    const t = tab();
    const frames = frameSessionsOf(t.contents);
    frames.attached('f1', 'F1', undefined);
    frames.going('Page.frameStartedNavigating', { frameId: 'F1', navigationType: 'differentDocument', loaderId: 'L1' }, 'f1');
    const w = watchSends(t.contents, null)!;
    const document = (requestId: string, frameId: string) => (t.contents.debugger as unknown as EventEmitter).emit('message', {}, 'Fetch.requestPaused', { requestId, frameId, request: { method: 'POST', url: 'https://f1.example/form' }, resourceType: 'Document' }, 'f1');
    document('form', 'F1');
    document('child', 'F1-child');
    await tick();
    expect([t.how('form'), t.how('child')]).toEqual(['held', 'Fetch.fulfillRequest']);
    w.allow({ origins: new Set(['https://f1.example']) });
    expect(t.how('form')).toBe('Fetch.continueRequest');
    w.end();
  });

  it('a commit fails what the old document’s sessions still hold (Opus’s N: a backstop), even with no start seen', () => {
    const f = new FrameSessions();
    f.setTop('TOP');
    f.attached('a', 'A', undefined);
    f.attached('b', 'B', 'a');
    expect([...f.committed({ frame: { id: 'TOP' } }, undefined)].sort()).toEqual(['a', 'b']);
    // Gone already: not again.
    expect([...f.committed({ frame: { id: 'TOP' } }, undefined)]).toEqual([]);
  });
});

describe('#627 r5: a frame’s own navigation request is asked only when that navigation alone makes it go (Fable’s B, Opus’s S1)', () => {
  type Step = (f: InstanceType<typeof FrameSessions>) => unknown;
  const own = (loaderId: string): Step => (f) => f.going('Page.frameStartedNavigating', { frameId: 'A', navigationType: 'differentDocument', loaderId }, 'a');
  it.each<[string, Step[], boolean]>([
    ['its own single navigation', [own('L1')], true],
    ['two of its own under way (an earlier one not committed: Opus’s r5-race)', [own('L1'), own('L2')], false],
    ['two, the earlier one committed in its own session: the later alone', [own('L1'), own('L2'), (f) => f.committed({ frame: { id: 'A', loaderId: 'L1' } }, 'a')], true],
    ['two, the earlier one committed in the page’s process (said on the page’s session)', [own('L1'), own('L2'), (f) => f.committed({ frame: { id: 'A', loaderId: 'L1' } }, undefined)], false],
    ['the top on its way too (Fable’s top leaving)', [(f) => f.going('Page.frameStartedNavigating', { frameId: 'TOP', navigationType: 'differentDocument' }, undefined), own('L1')], false],
    ['going only because the top is', [(f) => f.going('Page.frameStartedNavigating', { frameId: 'TOP', navigationType: 'differentDocument' }, undefined)], false],
    ['a taken-on epoch (loadingAtBegin), its own navigation too', [(f) => f.loadingAtBegin(), own('L1')], false],
    ['removed (the old document’s), then its own start', [(f) => f.going('Page.frameDetached', { frameId: 'A', reason: 'remove' }, undefined), own('L1')], false],
    ['after the tab stopped, a new single navigation (stopped() cleared its count: Fable’s N)', [own('L1'), own('L2'), (f) => f.stopped(), own('L3')], true],
  ])('%s: %s', (_what, steps, asked) => {
    const f = new FrameSessions();
    f.setTop('TOP');
    f.attached('a', 'A', undefined);
    for (const step of steps) step(f);
    expect(f.ownNavigation('a', 'A')).toBe(asked);
  });

  it('a frame going because its parent frame navigates (Fable’s parent leaving): its own Document isn’t asked', () => {
    const f = new FrameSessions();
    f.setTop('TOP');
    f.attached('a', 'A', undefined);
    f.attached('b', 'B', 'a');
    f.going('Page.frameStartedNavigating', { frameId: 'A', navigationType: 'differentDocument' }, 'a');
    f.going('Page.frameStartedNavigating', { frameId: 'B', navigationType: 'differentDocument' }, 'b');
    expect([f.ownNavigation('a', 'A'), f.ownNavigation('b', 'B')]).toEqual([true, false]);
    // Another frame id in the session: never.
    expect(f.ownNavigation('a', 'B')).toBe(false);
  });

  it('a going frame’s own Fetch POST, with its own frame id: dropped (the exemption is a Document’s only: both reviewers’ S)', async () => {
    const t = tab();
    const frames = frameSessionsOf(t.contents);
    frames.attached('f1', 'F1', undefined);
    frames.going('Page.frameStartedNavigating', { frameId: 'F1', navigationType: 'differentDocument', loaderId: 'L1' }, 'f1');
    (t.contents.debugger as unknown as EventEmitter).emit('message', {}, 'Fetch.requestPaused', { requestId: 'xhr', frameId: 'F1', request: { method: 'POST', url: 'https://f1.example/api' }, resourceType: 'Fetch' }, 'f1');
    await tick();
    expect(t.how('xhr')).toBe('Fetch.failRequest');
  });

  it('a top taken on while loading: its first commit doesn’t end the epoch, only the tab’s stop does (Fable’s N)', () => {
    const f = new FrameSessions();
    f.setTop('TOP');
    f.attached('a', 'A', undefined);
    f.going('Page.frameStartedNavigating', { frameId: 'TOP', navigationType: 'differentDocument', loaderId: 'L1' }, undefined);
    f.loadingAtBegin();
    f.committed({ frame: { id: 'TOP', loaderId: 'L1' } }, undefined);
    f.attached('d', 'D', undefined);
    expect(f.isGoing('d')).toBe(true);
    f.stopped();
    f.attached('e', 'E', undefined);
    expect([f.isGoing('a'), f.isGoing('e')]).toEqual([true, false]);
  });

  it('gone survives the tab’s stop, after an earlier own commit (Opus’s L5) and after a taken-on epoch’s top commit (L6 and M4: their own rows above)', () => {
    const f = new FrameSessions();
    f.setTop('TOP');
    f.attached('a', 'A', undefined);
    f.attached('b', 'B', 'a');
    f.going('Page.frameStartedNavigating', { frameId: 'A', navigationType: 'differentDocument', loaderId: 'L1' }, 'a');
    f.going('Page.frameStartedNavigating', { frameId: 'A', navigationType: 'differentDocument', loaderId: 'L2' }, 'a');
    f.committed({ frame: { id: 'A', loaderId: 'L1' } }, 'a');
    f.stopped();
    expect([f.isGoing('a'), f.isGoing('b')]).toEqual([false, true]);
    const g = new FrameSessions();
    g.setTop('TOP');
    g.attached('a', 'A', undefined);
    g.loadingAtBegin();
    g.committed({ frame: { id: 'TOP' } }, undefined);
    g.stopped();
    expect(g.isGoing('a')).toBe(true);
  });
});

type F = InstanceType<typeof FrameSessions>;
const made = () => {
  const f = new FrameSessions();
  f.setTop('TOP');
  f.attached('a', 'A', undefined);
  return f;
};
const aStarts = (f: F, loaderId?: string, navigationType = 'differentDocument') => f.going('Page.frameStartedNavigating', { frameId: 'A', navigationType, ...(loaderId ? { loaderId } : {}) }, 'a');
const aCommits = (f: F, loaderId?: string, said: string | undefined = 'a') => f.committed({ frame: { id: 'A', ...(loaderId ? { loaderId } : {}) } }, said);
const topStarts = (f: F, loaderId?: string) => f.going('Page.frameStartedNavigating', { frameId: 'TOP', navigationType: 'differentDocument', ...(loaderId ? { loaderId } : {}) }, undefined);
const topCommits = (f: F, loaderId?: string) => f.committed({ frame: { id: 'TOP', ...(loaderId ? { loaderId } : {}) } }, undefined);
const asked = (f: F) => f.ownNavigation('a', 'A');

describe('#627 r6 (Fable’s rows): the gates no row held', () => {
  it('G9: the latest commit clears the count: the frame’s next single navigation is asked', () => {
    const f = made();
    aStarts(f, 'L1');
    aCommits(f, 'L1');
    expect(f.isGoing('a')).toBe(false);
    aStarts(f, 'L2');
    expect(asked(f)).toBe(true);
  });

  it('G16: the tab’s stop ends a taken-on epoch for good: an own navigation after it is asked, and the top’s next commit ends its epoch', () => {
    const f = made();
    f.loadingAtBegin();
    f.stopped();
    aStarts(f, 'L1');
    expect(asked(f)).toBe(true);
    aCommits(f, 'L1');
    topStarts(f, 'T2');
    topCommits(f, 'T2');
    f.attached('n', 'N', undefined);
    expect(f.isGoing('n')).toBe(false);
  });

  it('G17: a detach ends a taken-on epoch for good too (clear)', () => {
    const f = made();
    f.loadingAtBegin();
    f.clear();
    f.setTop('TOP');
    f.attached('a2', 'A', undefined);
    f.going('Page.frameStartedNavigating', { frameId: 'A', navigationType: 'differentDocument', loaderId: 'L1' }, 'a2');
    expect(f.ownNavigation('a2', 'A')).toBe(true);
    f.committed({ frame: { id: 'A', loaderId: 'L1' } }, 'a2');
    topStarts(f, 'T2');
    topCommits(f, 'T2');
    f.attached('n', 'N', undefined);
    expect(f.isGoing('n')).toBe(false);
  });
});

describe('#627 r6 (Fable’s rows): Opus’s L6 and M4', () => {
  it('L6: an earlier commit of the top (two under way) still makes every session the old document’s, and that survives the stop', () => {
    const f = made();
    topStarts(f, 'T1');
    topStarts(f, 'T2');
    topCommits(f, 'T1');
    f.stopped();
    expect(f.isGoing('a')).toBe(true);
  });

  it('M4: a taken-on epoch never turns a session of the old document back to pending: it stays going after the stop', () => {
    const f = made();
    f.going('Page.frameDetached', { frameId: 'A', reason: 'remove' }, undefined);
    f.loadingAtBegin();
    f.stopped();
    expect(f.isGoing('a')).toBe(true);
  });
});

describe('A tab’s frame record (frame-sends.ts)', () => {
  // #627 r3: one model, a navigation's epoch. Each row: what happens, then which sessions are going. Sessions: a (under
  // the page), b (under a), c (under the page). The top is TOP.
  type Step = (f: InstanceType<typeof FrameSessions>) => unknown;
  const topGoes: Step = (f) => f.going('Page.frameStartedNavigating', { frameId: 'TOP', navigationType: 'differentDocument' }, undefined);
  const aGoes: Step = (f) => f.going('Page.frameStartedNavigating', { frameId: 'A', navigationType: 'differentDocument' }, 'a');
  const topCommits: Step = (f) => f.committed({ frame: { id: 'TOP' } }, undefined);
  const aCommits: Step = (f) => f.committed({ frame: { id: 'A' } }, 'a');
  const stops: Step = (f) => f.stopped();
  it.each<[string, Step[], string[]]>([
    ['nothing under way', [], []],
    ['the top’s reload: every frame', [topGoes], ['a', 'b', 'c']],
    ['the top’s same-document move: nothing', [(f) => f.going('Page.frameStartedNavigating', { frameId: 'TOP', navigationType: 'sameDocument' }, undefined)], []],
    ['a frame’s own navigation: it and its frames', [aGoes], ['a', 'b']],
    ['a frame’s same-document move: nothing', [(f) => f.going('Page.frameStartedNavigating', { frameId: 'A', navigationType: 'historySameDocument' }, 'a')], []],
    ['its own navigation said on another session: nothing', [(f) => f.going('Page.frameStartedNavigating', { frameId: 'A', navigationType: 'differentDocument' }, undefined)], []],
    // Opus's P1 (measured, the agents' tab): a frame made by an old document's frame after the top started leaving.
    ['P1: a frame attached under a going frame after the top started', [topGoes, (f) => f.attached('d', 'D', 'a')], ['a', 'b', 'c', 'd']],
    ['a frame attached under the page while the top is on its way', [topGoes, (f) => f.attached('d', 'D', undefined)], ['a', 'b', 'c', 'd']],
    // P2: under a frame on its own way.
    ['P2: a frame attached under a frame on its own way', [aGoes, (f) => f.attached('d', 'D', 'a')], ['a', 'b', 'd']],
    // P3 (r3's S): the old document's own stop is never a navigation's end; only the commit or the tab's stop is.
    ['P3: the top’s navigation, then nothing but the old document’s own stop (not a signal)', [topGoes], ['a', 'b', 'c']],
    ['the top commits: every session there is the old document’s, until it detaches', [topGoes, topCommits, stops], ['a', 'b', 'c']],
    ['the top commits: the new document’s frames attach after it and aren’t going', [topGoes, topCommits, (f) => f.attached('d', 'D', undefined)], ['a', 'b', 'c']],
    // P5: a top 204 (or download, or cancel) started by the browser: the tab's stop ends it.
    ['P5: the top’s navigation that never commits, then the tab stops loading', [topGoes, stops], []],
    ['a frame commits in place: it goes on, its old frames are gone', [aGoes, aCommits, stops], ['b']],
    ['a frame commits in place while the top is on its way: still going', [topGoes, aGoes, aCommits], ['a', 'b', 'c']],
    // P4: a frame's own 204: the tab's stop ends it, for its frames too.
    ['P4: a frame’s own navigation that never commits, then the tab stops loading', [aGoes, stops], []],
    ['a frame removed: it and its frames, until they detach, whatever stops', [(f) => f.going('Page.frameDetached', { frameId: 'A', reason: 'remove' }, undefined), stops], ['a', 'b']],
    ['a frame removed, then the top’s navigation that never commits: the removed one stays gone', [(f) => f.going('Page.frameDetached', { frameId: 'A', reason: 'remove' }, undefined), topGoes, stops], ['a', 'b']],
    // #627 r4 (Fable's B, M1/M2): an earlier navigation's commit never ends a later one's epoch.
    ['M1: a frame’s first navigation commits after its second started: still going', [(f) => f.going('Page.frameStartedNavigating', { frameId: 'A', navigationType: 'differentDocument', loaderId: 'L1' }, 'a'), (f) => f.going('Page.frameStartedNavigating', { frameId: 'A', navigationType: 'differentDocument', loaderId: 'L2' }, 'a'), (f) => f.committed({ frame: { id: 'A', loaderId: 'L1' } }, 'a')], ['a', 'b']],
    ['M1: …and its second commits: it goes on, its old frames gone', [(f) => f.going('Page.frameStartedNavigating', { frameId: 'A', navigationType: 'differentDocument', loaderId: 'L1' }, 'a'), (f) => f.going('Page.frameStartedNavigating', { frameId: 'A', navigationType: 'differentDocument', loaderId: 'L2' }, 'a'), (f) => f.committed({ frame: { id: 'A', loaderId: 'L1' } }, 'a'), (f) => f.committed({ frame: { id: 'A', loaderId: 'L2' } }, 'a')], ['b']],
    ['M2: the top’s first navigation commits after its second started: a frame attached then is going', [(f) => f.going('Page.frameStartedNavigating', { frameId: 'TOP', navigationType: 'differentDocument', loaderId: 'L1' }, undefined), (f) => f.going('Page.frameStartedNavigating', { frameId: 'TOP', navigationType: 'differentDocument', loaderId: 'L2' }, undefined), (f) => f.committed({ frame: { id: 'TOP', loaderId: 'L1' } }, undefined), (f) => f.attached('d', 'D', undefined)], ['a', 'b', 'c', 'd']],
    ['M2: …and the second commits: a frame attached then isn’t', [(f) => f.going('Page.frameStartedNavigating', { frameId: 'TOP', navigationType: 'differentDocument', loaderId: 'L1' }, undefined), (f) => f.going('Page.frameStartedNavigating', { frameId: 'TOP', navigationType: 'differentDocument', loaderId: 'L2' }, undefined), (f) => f.committed({ frame: { id: 'TOP', loaderId: 'L2' } }, undefined), (f) => f.attached('d', 'D', undefined)], ['a', 'b', 'c']],
    // #627 r4 rows for the gates (both reviewers' N).
    ['a frame’s commit said on another session: nothing', [aGoes, (f) => f.committed({ frame: { id: 'A' } }, undefined)], ['a', 'b']],
    ['a frame under one still on its way commits its own: still going (above)', [aGoes, (f) => f.going('Page.frameStartedNavigating', { frameId: 'B', navigationType: 'differentDocument' }, 'b'), (f) => f.committed({ frame: { id: 'B' } }, 'b')], ['a', 'b']],
    ['the tab’s stop ends the top’s epoch: a frame attached after isn’t going', [topGoes, stops, (f) => f.attached('d', 'D', undefined)], []],
    ['M3: taken on while the tab is loading: every frame going until it stops', [(f) => f.loadingAtBegin(), (f) => f.attached('d', 'D', 'a')], ['a', 'b', 'c', 'd']],
    ['M3: …and the tab stops: none', [(f) => f.loadingAtBegin(), stops], []],
    ['a swap: nothing', [(f) => f.going('Page.frameDetached', { frameId: 'A', reason: 'swap' }, undefined)], []],
    ['detached: forgotten', [topGoes, (f) => f.detached('a')], ['b', 'c']],
    ['the debugger let go: nothing', [topGoes, (f) => f.clear(), (f) => f.attached('d', 'D', undefined)], []],
  ])('%s', (_what, steps, going) => {
    const f = new FrameSessions();
    f.setTop('TOP');
    f.attached('a', 'A', undefined);
    f.attached('b', 'B', 'a');
    f.attached('c', 'C', undefined);
    for (const step of steps) step(f);
    expect(['a', 'b', 'c', 'd'].filter((s) => f.isGoing(s))).toEqual(going);
  });

  it('the top’s id not known: its navigation takes nothing (the lease and pickers know it before they hand out a hold)', () => {
    const f = new FrameSessions();
    f.attached('a', 'A', undefined);
    expect(f.going('Page.frameStartedNavigating', { frameId: 'TOP', navigationType: 'reload' }, undefined)).toBeNull();
    expect(f.isGoing('a')).toBe(false);
  });

  it('removed: it and its own frames; a swap: nothing; its own navigation, on its own session only; forgotten once detached', () => {
    const f = new FrameSessions();
    f.attached('s1', 'F1', undefined);
    f.attached('s2', 'F2', 's1');
    f.attached('s3', 'F3', undefined);
    expect([...(f.going('Page.frameDetached', { frameId: 'F1', reason: 'remove' }, undefined) ?? [])].sort()).toEqual(['s1', 's2']);
    expect(f.going('Page.frameDetached', { frameId: 'F3', reason: 'swap' }, undefined)).toBeNull();
    expect(f.going('Page.frameStartedNavigating', { frameId: 'F3' }, undefined)).toBeNull();
    expect([...(f.going('Page.frameStartedNavigating', { frameId: 'F3' }, 's3') ?? [])]).toEqual(['s3']);
    f.detached('s3');
    expect(f.going('Page.frameDetached', { frameId: 'F3', reason: 'remove' }, undefined)).toBeNull();
  });
});

describe('a step handed over when a frame went (#627 r2, Opus’s S)', () => {
  /** A hand-over of one step's sends: what it records for the agent's next result, when the cards end with `refusal`. */
  const handed = (refusal: string | null) => {
    const t = tab();
    const w = watchSends(t.contents, null)!;
    const later: { entry: { went: string; why: string } }[] = [];
    const over = new HandedOver({
      nodeId: 'n1' as never,
      tab: 'n1',
      tool: 'click',
      step: 'Clicked “Send”',
      w,
      cards: { isUp: () => false } as unknown as InstanceType<typeof OpenCards>,
      allowed: () => 0,
      cardsEnd: new AbortController(),
      memory: { later } as never,
      from: undefined,
      live: () => null,
      onLeave: () => () => undefined,
    });
    over.ended(refusal);
    return later[0]!.entry;
  };

  it('the whole way: an agent’s step handed over with only a frame’s POST held, the frame removed: the next result says frame-gone, never allowed', async () => {
    const t = tab();
    const w = watchSends(t.contents, null)!;
    t.paused('frame-post', 'f1');
    await tick();
    let finish: () => void = () => undefined;
    const acting = new Promise<void>((done) => (finish = done));
    const sending = askHeld(
      w,
      acting,
      (_held, _sites, _why, takeDown) => new Promise((done) => takeDown.addEventListener('abort', () => done('waiting'), { once: true })),
      () => null,
      'https://game.example',
    );
    // Past the call's deadline with its card up: handed over, as tools-act does (handOver(..., sending)).
    const later: { entry: { went: string; why: string } }[] = [];
    const over = new HandedOver({
      nodeId: 'n1' as never,
      tab: 'a1',
      tool: 'click',
      step: 'Clicked “Send”',
      w,
      cards: { isUp: () => true } as unknown as InstanceType<typeof OpenCards>,
      allowed: () => 0,
      cardsEnd: new AbortController(),
      memory: { later } as never,
      from: undefined,
      live: () => null,
      onLeave: () => () => undefined,
    });
    void sending.then((refusal) => over.ended(refusal));
    await tick();
    // The page removes the frame: what it held fails, its card comes down; the step's input is done.
    failHeldFrom(t.contents, new Set(['f1']));
    finish();
    await sending;
    await tick();
    expect(t.how('frame-post')).toBe('Fetch.failRequest');
    expect(later).toHaveLength(1);
    expect(later[0]!.entry.went).toBe('none');
    expect(later[0]!.entry.why).toContain('a frame of the page went away or moved on first');
    expect(later[0]!.entry.why).not.toContain('allowed');
  });

  it('its frame’s going: said so, nothing went; never “the user allowed it” (null still is)', () => {
    const gone = handed(FRAME_WENT);
    expect(gone.went).toBe('none');
    expect(gone.why).toContain('a frame of the page went away or moved on first, so it wasn’t sent.');
    expect(gone.why).not.toContain('allowed');
    expect(handed(null).why).toContain('the user allowed it');
  });
});

describe('the tripwire (GHSA-282j)', () => {
  type Step = (f: InstanceType<typeof FrameSessions>) => unknown;
  const own: Step = (f) => f.going('Page.frameStartedNavigating', { frameId: 'A', navigationType: 'differentDocument', loaderId: 'L1' }, 'a');
  const top: Step = (f) => f.going('Page.frameStartedNavigating', { frameId: 'TOP', navigationType: 'differentDocument', loaderId: 'T1' }, undefined);
  it.each<[string, Step[], string, 'own' | 'top' | false]>([
    ['its own navigation', [own], 'a', 'own'],
    ['not on its way', [], 'a', false],
    ['the top on its way: the grace’s', [top], 'a', 'top'],
    ['the top and its own', [top, own], 'a', 'own'],
    ['taken on while the tab loaded: the grace’s', [(f) => f.loadingAtBegin()], 'a', 'top'],
    ['a frame under one on its way', [own], 'b', 'own'],
    ['committed first', [own, (f) => f.committed({ frame: { id: 'A', loaderId: 'L1' } }, 'a')], 'a', false],
    ['removed', [(f) => f.going('Page.frameDetached', { frameId: 'A', reason: 'remove' }, undefined)], 'a', false],
    ['the tab stopped first', [own, (f) => f.stopped()], 'a', false],
    ['the debugger let go', [own, (f) => f.clear(), (f) => f.attached('a', 'A', undefined)], 'a', false],
  ])('%s', (_what, steps, session, trips) => {
    const f = new FrameSessions();
    f.setTop('TOP');
    f.attached('a', 'A', undefined);
    f.attached('b', 'B', 'a');
    for (const step of steps) step(f);
    expect(f.detached(session)).toBe(trips);
    // Forgotten: a second detach never trips.
    expect(f.detached(session)).toBe(false);
  });

  it('a trip: an own one at once; a top one only if the top hasn’t committed within the grace', () => {
    vi.useFakeTimers();
    try {
      const f = new FrameSessions();
      f.setTop('TOP');
      let trips = 0;
      onTrip(f, false, () => trips++);
      onTrip(f, 'own', () => trips++);
      expect(trips).toBe(1);
      onTrip(f, 'top', () => trips++);
      vi.advanceTimersByTime(TOP_GRACE_MS - 1);
      f.committed({ frame: { id: 'TOP' } }, undefined);
      vi.advanceTimersByTime(10);
      expect(trips, 'committed in time').toBe(1);
      onTrip(f, 'top', () => trips++);
      vi.advanceTimersByTime(TOP_GRACE_MS);
      expect(trips, 'not committed').toBe(2);
      // A gate on the grace's value, 100 ms: a commit 101 ms on is late.
      f.stepBegins();
      onTrip(f, 'top', () => trips++);
      vi.advanceTimersByTime(101);
      f.committed({ frame: { id: 'TOP' } }, undefined);
      expect(trips, 'a commit 101 ms on').toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('one grace a step, counted by the step', () => {
    vi.useFakeTimers();
    try {
      const f = new FrameSessions();
      f.setTop('TOP');
      let trips = 0;
      const navigate = () => {
        onTrip(f, 'top', () => trips++);
        f.committed({ frame: { id: 'TOP' } }, undefined);
        vi.advanceTimersByTime(TOP_GRACE_MS);
      };
      navigate();
      expect(trips, 'the first passes').toBe(0);
      navigate();
      expect(trips, 'the second in the step trips').toBe(1);
      f.stepBegins();
      navigate();
      expect(trips, 'a new step: passes').toBe(1);
      vi.advanceTimersByTime(TOP_CHAIN_MS + 1);
      navigate();
      expect(trips, 'past TOP_CHAIN_MS: passes').toBe(1);
      // A second navigation inside the first grace.
      f.stepBegins();
      onTrip(f, 'top', () => trips++);
      f.committed({ frame: { id: 'TOP' } }, undefined);
      vi.advanceTimersByTime(10);
      onTrip(f, 'top', () => trips++);
      expect(trips, 'a second within the first grace').toBe(2);
      vi.advanceTimersByTime(TOP_GRACE_MS);
      expect(trips, 'its first passed').toBe(2);
      trips = 1;
      // Two frames of one navigation: both pass (neither counts against the other).
      f.stepBegins();
      onTrip(f, 'top', () => trips++);
      onTrip(f, 'top', () => trips++);
      f.committed({ frame: { id: 'TOP' } }, undefined);
      vi.advanceTimersByTime(TOP_GRACE_MS);
      expect(trips, 'one navigation’s frames').toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // Another start comes in a later task than yours (a microtask flushed in between: `tick`).
  const tick = () => Promise.resolve();
  it.each<[string, (c: EventEmitter) => unknown, boolean]>([
    ['the page’s own start', (c) => (yourLoadStarts(c as never), c.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, initiator: {} })), true],
    ['a start nobody asked for', (c) => c.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false }), true],
    ['your load', (c) => (yourLoadStarts(c as never), c.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })), false],
    ['your load that never started, then another start', async (c) => (yourLoadStarts(c as never), vi.advanceTimersByTime(1001), await tick(), c.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })), true],
    ['your load that moved a frame, then another start', async (c) => (yourLoadStarts(c as never), c.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false }), await tick(), c.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })), true],
    ['your in-page load, then another start', async (c) => (yourLoadStarts(c as never), c.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true }), await tick(), c.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })), true],
  ])('a tripped tab, then %s and a commit: still tripped %s', async (_what, start, still) => {
    vi.useFakeTimers();
    try {
      const contents = Object.assign(new EventEmitter(), { getURL: () => 'https://shop.example/cart' }) as unknown as WebContents & EventEmitter;
      tripTab(contents);
      tripTab(contents);
      await start(contents);
      contents.emit('did-navigate');
      expect(tabTripped(contents)).toBe(still);
      if (!still) expect(contents.listenerCount('did-navigate')).toBe(0);
      contents.emit('destroyed');
      expect(tabTripped(contents), 'closed').toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a trip that comes after your load was armed, before its start: that start still clears it', () => {
    vi.useFakeTimers();
    try {
      const contents = Object.assign(new EventEmitter(), { getURL: () => 'https://shop.example/cart' }) as unknown as WebContents & EventEmitter;
      // Armed first: its own listener runs before the trip's on that start, and the mark stays for the trip's to read.
      yourLoadStarts(contents);
      tripTab(contents);
      contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
      contents.emit('did-navigate');
      expect(tabTripped(contents)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('the arm is spent before any later task: a start in the next one never reads it', async () => {
    const contents = Object.assign(new EventEmitter(), { getURL: () => 'https://shop.example/cart' }) as unknown as WebContents & EventEmitter;
    tripTab(contents);
    yourLoadStarts(contents);
    // The first start spends it; the next comes a task later.
    contents.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
    await new Promise((r) => setTimeout(r, 0));
    contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    contents.emit('did-navigate');
    expect(tabTripped(contents)).toBe(true);
    contents.emit('destroyed');
  });

  it('a tripped tab’s site: refused elsewhere while it’s open', () => {
    const contents = Object.assign(new EventEmitter(), { getURL: () => 'https://shop.example/cart' }) as unknown as WebContents & EventEmitter;
    const siteOf = (u: string) => { try { return new URL(u).hostname.split('.').slice(-2).join('.'); } catch { return null; } };
    expect(siteTripped('https://www.shop.example/', siteOf)).toBe(false);
    tripTab(contents);
    expect(siteTripped('https://www.shop.example/', siteOf)).toBe(true);
    expect(siteTripped('https://other.example/', siteOf)).toBe(false);
    expect(siteTripped('nonsense', siteOf)).toBe(false);
    contents.emit('destroyed');
    expect(siteTripped('https://www.shop.example/', siteOf)).toBe(false);
  });
});
