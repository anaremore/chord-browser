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
const { askHeld } = await import('../../src/main/control/act-steps');
const { FrameSessions } = await import('../../src/main/control/frame-sends');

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
  it('its card comes down with nothing held, and the step goes on: no deny, no refusal', async () => {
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
    expect(await answer).toBeNull();
    expect(denied).not.toHaveBeenCalled();
    w.end();
  });
});

describe('A tab’s frame record (frame-sends.ts)', () => {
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
