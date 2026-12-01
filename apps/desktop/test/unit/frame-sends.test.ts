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
const { FrameSessions, frameSessionsOf } = await import('../../src/main/control/frame-sends');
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
    // Its navigation ended with it still there (a 204): what it sends is asked again.
    frames.settled('Page.frameStoppedLoading', { frameId: 'F1' }, 'f1');
    t.paused('after', 'f1');
    await tick();
    expect(t.how('after')).toBe('held');
    w.end();
  });
});

describe('A tab’s frame record (frame-sends.ts)', () => {
  it('going: from its own cross-document start until it detaches, commits in place, or stops with no commit; a same-document move isn’t', () => {
    const f = new FrameSessions();
    f.attached('s1', 'F1', undefined);
    f.attached('s2', 'F2', 's1');
    expect(f.going('Page.frameStartedNavigating', { frameId: 'F1', navigationType: 'sameDocument' }, 's1')).toBeNull();
    expect(f.going('Page.frameStartedNavigating', { frameId: 'F1', navigationType: 'historySameDocument' }, 's1')).toBeNull();
    expect(f.isGoing('s1')).toBe(false);
    f.going('Page.frameStartedNavigating', { frameId: 'F1', navigationType: 'differentDocument' }, 's1');
    expect([f.isGoing('s1'), f.isGoing('s2'), f.isGoing(undefined)]).toEqual([true, true, false]);
    // Said on another session: not its own end.
    f.settled('Page.frameNavigated', { frame: { id: 'F1' } }, undefined);
    expect(f.isGoing('s1')).toBe(true);
    // Committed in place (the same process): its new document is asked as ever.
    f.settled('Page.frameNavigated', { frame: { id: 'F1' } }, 's1');
    expect(f.isGoing('s1')).toBe(false);
    f.going('Page.frameStartedNavigating', { frameId: 'F1' }, 's1');
    f.settled('Page.frameStoppedLoading', { frameId: 'F1' }, 's1');
    expect(f.isGoing('s1')).toBe(false);
    f.going('Page.frameDetached', { frameId: 'F2', reason: 'remove' }, undefined);
    expect(f.isGoing('s2')).toBe(true);
    f.detached('s2');
    expect(f.isGoing('s2')).toBe(false);
    f.going('Page.frameStartedNavigating', { frameId: 'F1' }, 's1');
    f.clear();
    expect(f.isGoing('s1')).toBe(false);
  });

  it('the page’s top starting another document (a reload, leaving): every frame goes with it, until they detach; a 204 there lets them be (Fable’s B)', () => {
    const f = new FrameSessions();
    f.attached('s1', 'F1', undefined);
    f.attached('s2', 'F2', 's1');
    // Its id not known yet: nothing.
    expect(f.going('Page.frameStartedNavigating', { frameId: 'TOP', navigationType: 'reload' }, undefined)).toBeNull();
    f.setTop('TOP');
    expect(f.going('Page.frameStartedNavigating', { frameId: 'TOP', navigationType: 'sameDocument' }, undefined)).toBeNull();
    expect(f.going('Page.frameStartedNavigating', { frameId: 'TOP', navigationType: 'reload' }, undefined)).toEqual(new Set(['s1', 's2']));
    // Committed: they stay going until they detach (a late request of the old document's is never asked).
    f.settled('Page.frameNavigated', { frame: { id: 'TOP' } }, undefined);
    f.settled('Page.frameStoppedLoading', { frameId: 'TOP' }, undefined);
    expect([f.isGoing('s1'), f.isGoing('s2')]).toEqual([true, true]);
    f.detached('s1');
    f.detached('s2');
    // A 204: nothing committed, the frames stay: asked again once it stops.
    f.attached('s3', 'F3', undefined);
    f.going('Page.frameStartedNavigating', { frameId: 'TOP', navigationType: 'differentDocument' }, undefined);
    expect(f.isGoing('s3')).toBe(true);
    f.settled('Page.frameStoppedLoading', { frameId: 'TOP' }, undefined);
    expect(f.isGoing('s3')).toBe(false);
    // A frame's own going outlives its page's 204.
    f.going('Page.frameStartedNavigating', { frameId: 'F3' }, 's3');
    f.going('Page.frameStartedNavigating', { frameId: 'TOP' }, undefined);
    f.settled('Page.frameStoppedLoading', { frameId: 'TOP' }, undefined);
    expect(f.isGoing('s3')).toBe(true);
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
