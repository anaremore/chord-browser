import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CAP_MS, FrameResponses, TAIL_MS, type FrameResponseDeps } from '../../src/main/control/frame-response-hold';

vi.mock('electron', () => ({}));
const { answerSend, failHeld, failHeldFrom, holding, holdSends, sendHoldDeps, sendsGoing, sendsSettled } = await import('../../src/main/control/sends');

function make(over: Partial<FrameResponseDeps> = {}) {
  const calls: string[] = [];
  let closing = false;
  const hold = new FrameResponses({
    continueResponse: (p) => void calls.push(`continue ${p.sessionId}/${p.requestId}`),
    failResponse: (p) => void calls.push(`fail ${p.sessionId}/${p.requestId}`),
    closing: () => closing,
    ...over,
  });
  return { hold, calls, close: () => void (closing = true) };
}
const frame = (requestId: string, responseStatusCode = 200, sessionId = 'S1', responseHeaders?: { name: string; value: string }[]) => ({
  requestId,
  sessionId,
  responseStatusCode,
  ...(responseHeaders ? { responseHeaders } : {}),
});
const to = [{ name: 'Content-Type', value: 'text/html' }, { name: 'Location', value: 'https://example.test/next' }];

beforeEach(() => void vi.useFakeTimers({ now: 1_800_000_000_000 }));
afterEach(() => {
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});

describe('a frame’s Document response held through an action (#642)', () => {
  it.each([200, 204, 404, 500])('holds a %i until its input’s tail is over, not waiting for the action’s end', (status) => {
    const { hold, calls } = make();
    const action = hold.beginAction();
    action.inputSent();
    expect(hold.onResponse(frame('r1', status))).toBe('held');
    vi.advanceTimersByTime(TAIL_MS - 1);
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(1);
    // The action still waits for its load (afterActing): the frame's response went at the tail regardless.
    expect(calls).toEqual(['continue S1/r1']);
    expect(hold.heldCount()).toBe(0);
    action.end();
    expect(hold.onResponse(frame('r2', status))).toBe('pass');
  });

  it('holds from the action’s begin, before any input', () => {
    const { hold, calls } = make();
    const action = hold.beginAction();
    expect(hold.onResponse(frame('r1'))).toBe('held');
    vi.advanceTimersByTime(5000);
    expect(calls).toEqual([]);
    action.inputSent();
    vi.advanceTimersByTime(TAIL_MS);
    expect(calls).toEqual(['continue S1/r1']);
    action.end();
  });

  it('lets what’s held go at once when an action ends with no input (a refusal before any)', () => {
    const { hold, calls } = make();
    const action = hold.beginAction();
    hold.onResponse(frame('r1'));
    hold.onResponse(frame('r2', 204, 'S2'));
    action.end();
    expect(calls).toEqual(['continue S1/r1', 'continue S2/r2']);
    expect(hold.onResponse(frame('r3'))).toBe('pass');
  });

  it('keeps an ended action’s remaining tail', () => {
    const { hold, calls } = make();
    const action = hold.beginAction();
    action.inputSent();
    vi.advanceTimersByTime(500);
    action.end();
    expect(hold.onResponse(frame('r1'))).toBe('held');
    vi.advanceTimersByTime(TAIL_MS - 501);
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(calls).toEqual(['continue S1/r1']);
  });

  it.each([
    ['a 301 redirect', frame('r', 301, 'S1', to)],
    ['a 302 redirect', frame('r', 302, 'S1', to)],
    ['a 303 redirect', frame('r', 303, 'S1', to)],
    ['a 307 redirect', frame('r', 307, 'S1', to)],
    ['a 308 redirect', frame('r', 308, 'S1', [{ name: 'location', value: '/relative' }])],
    ['a 302 with an empty Location before a non-empty one', frame('r', 302, 'S1', [{ name: 'Location', value: '' }, ...to])],
    ['the top (no session)', { requestId: 'r', responseStatusCode: 200 }],
    ['the top (empty session)', frame('r', 200, '')],
    ['a request stage pause', { requestId: 'r', sessionId: 'S1' }],
  ])('passes %s straight through', (_, paused) => {
    const { hold, calls } = make();
    const action = hold.beginAction();
    action.inputSent();
    expect(hold.onResponse(paused)).toBe('pass');
    expect(hold.heldCount()).toBe(0);
    action.end();
    vi.advanceTimersByTime(TAIL_MS);
    expect(calls).toEqual([]);
  });

  it.each([
    ['a 304 (a cached document)', frame('r', 304, 'S1', to)],
    ['a 300', frame('r', 300, 'S1', to)],
    ['a 305', frame('r', 305, 'S1', to)],
    ['a 399', frame('r', 399, 'S1', to)],
    ['a 302 with no Location', frame('r', 302, 'S1', [{ name: 'Content-Type', value: 'text/html' }])],
    ['a 302 with an empty Location', frame('r', 302, 'S1', [{ name: 'Location', value: '' }])],
    ['a 303 with a blank Location', frame('r', 303, 'S1', [{ name: 'location', value: '  ' }])],
    ['a 301 with no headers heard', frame('r', 301)],
  ])('holds %s: it commits as a document, no redirect', (_, paused) => {
    const { hold, calls } = make();
    const action = hold.beginAction();
    action.inputSent();
    expect(hold.onResponse(paused)).toBe('held');
    vi.advanceTimersByTime(TAIL_MS);
    expect(calls).toEqual(['continue S1/r']);
    action.end();
  });

  it('keeps no action once its part is over, with nothing ever held', () => {
    const { hold } = make();
    for (let i = 0; i < 50; i++) {
      const refused = hold.beginAction();
      refused.end();
      refused.end();
      const acted = hold.beginAction();
      acted.inputSent();
      acted.end();
      acted.inputSent();
      vi.advanceTimersByTime(TAIL_MS);
    }
    expect(hold.actionCount()).toBe(0);
    const capped = hold.beginAction();
    vi.advanceTimersByTime(CAP_MS);
    expect(hold.actionCount()).toBe(0);
    capped.end();
  });

  it('re-arms a timer that fires early, never letting go before the window’s end', () => {
    let early = 0;
    const { hold, calls } = make({ now: () => performance.now() - early });
    const action = hold.beginAction();
    action.inputSent();
    hold.onResponse(frame('r1'));
    early = 1;
    vi.advanceTimersByTime(TAIL_MS);
    expect(calls).toEqual([]);
    expect(vi.getTimerCount()).toBe(1);
    early = 0;
    vi.advanceTimersByTime(1);
    expect(calls).toEqual(['continue S1/r1']);
    action.end();
  });

  it('keeps no process alive for its timer', () => {
    const armed = vi.spyOn(globalThis, 'setTimeout');
    const { hold } = make();
    const action = hold.beginAction();
    hold.onResponse(frame('r1'));
    const timer = armed.mock.results.at(-1)?.value as { hasRef(): boolean };
    expect(timer.hasRef()).toBe(false);
    action.end();
    armed.mockRestore();
  });

  it('asks whether each response’s own page is closing', () => {
    const asked: string[] = [];
    let going = '';
    const { hold, calls } = make({ closing: (sessionId) => (asked.push(sessionId), sessionId === going) });
    const action = hold.beginAction();
    action.inputSent();
    hold.onResponse(frame('r1', 200, 'S1'));
    hold.onResponse(frame('r2', 200, 'S2'));
    going = 'S3';
    expect(hold.onResponse(frame('r3', 200, 'S3'))).toBe('failed');
    going = 'S2';
    vi.advanceTimersByTime(TAIL_MS);
    expect(calls).toEqual(['fail S3/r3', 'continue S1/r1', 'fail S2/r2']);
    expect(asked).toEqual(expect.arrayContaining(['S1', 'S2', 'S3']));
    action.end();
  });

  it('fails what’s held as a lease is revoked, and every frame’s document response through its drain', () => {
    const { hold, calls } = make();
    const action = hold.beginAction();
    action.inputSent();
    hold.onResponse(frame('r1'));
    hold.revoke(TAIL_MS);
    expect(calls).toEqual(['fail S1/r1']);
    // Its sends are being failed meanwhile: no frame commits (and detaches) under them.
    expect(hold.onResponse(frame('r2', 200, 'S2'))).toBe('failed');
    const next = hold.beginAction();
    next.inputSent();
    vi.advanceTimersByTime(TAIL_MS - 1);
    expect(hold.onResponse(frame('r3'))).toBe('failed');
    expect(hold.onResponse(frame('r4', 302, 'S1', to))).toBe('failed');
    expect(hold.onResponse(frame('r5', 200, ''))).toBe('pass'); // the top is the caller's
    // The step under way at the revoke has ended: the drain ends with its time.
    action.end();
    vi.advanceTimersByTime(1);
    expect(hold.onResponse(frame('r6'))).toBe('pass');
    expect(calls).toEqual(['fail S1/r1', 'fail S2/r2', 'fail S1/r3', 'fail S1/r4']);
    next.end();
  });

  it('never shortens an active drain when revoked again with zero, negative or NaN time left', () => {
    const { hold } = make();
    hold.revoke(TAIL_MS);
    hold.revoke(0);
    hold.revoke(-50);
    hold.revoke(Number.NaN);
    vi.advanceTimersByTime(TAIL_MS - 1);
    expect(hold.onResponse(frame('r1'))).toBe('failed');
    vi.advanceTimersByTime(1);
    expect(hold.onResponse(frame('r2'))).toBe('pass');
  });

  it('fails closed and keeps settling remaining items when closing() throws', () => {
    const { hold, calls } = make({
      closing: (sessionId) => {
        if (sessionId === 'S1') throw new Error('gone');
        return false;
      },
    });
    const action = hold.beginAction();
    action.inputSent();
    hold.onResponse(frame('r1', 200, 'S1'));
    hold.onResponse(frame('r2', 200, 'S2'));
    vi.advanceTimersByTime(TAIL_MS);
    expect(calls).toEqual(['fail S1/r1', 'continue S2/r2']);
    action.end();
  });

  it('re-arms remaining held items when letting go opens a new action window', () => {
    const calls: string[] = [];
    let next: ReturnType<FrameResponses['beginAction']> | null = null;
    const hold: FrameResponses = new FrameResponses({
      continueResponse: (p) => {
        calls.push(`continue ${p.sessionId}/${p.requestId}`);
        if (!next) {
          next = hold.beginAction();
          next.inputSent();
        }
      },
      failResponse: (p) => void calls.push(`fail ${p.sessionId}/${p.requestId}`),
    });
    const first = hold.beginAction();
    first.inputSent();
    hold.onResponse(frame('r1', 200, 'S1'));
    hold.onResponse(frame('r2', 200, 'S2'));
    vi.advanceTimersByTime(TAIL_MS);
    expect(calls).toEqual(['continue S1/r1']);
    expect(hold.heldCount()).toBe(1);
    vi.advanceTimersByTime(TAIL_MS);
    expect(calls).toEqual(['continue S1/r1', 'continue S2/r2']);
    first.end();
    next!.end();
  });

  it.each(['releaseAll', 'clear'] as const)('ends a revoked lease’s drain at once on %s', (how) => {
    const { hold, calls } = make();
    hold.revoke(TAIL_MS);
    hold[how]();
    expect(hold.onResponse(frame('r1'))).toBe('pass');
    expect(calls).toEqual([]);
  });

  it.each([
    ['its session detaching', (hold: FrameResponses) => hold.sessionDetached('S2'), ['continue S1/r1', 'continue S3/r3']],
    ['dropAll', (hold: FrameResponses) => hold.dropAll(), ['continue S1/r1', 'fail S2/r2', 'fail S3/r3']],
    ['a revoke', (hold: FrameResponses) => hold.revoke(TAIL_MS), ['continue S1/r1', 'fail S2/r2', 'fail S3/r3']],
    ['clear', (hold: FrameResponses) => hold.clear(), ['continue S1/r1']],
    ['releaseAll', (hold: FrameResponses) => hold.releaseAll(), ['continue S1/r1', 'continue S2/r2', 'continue S3/r3']],
  ] as const)('settles the rest by what %s says, heard while it lets go', (_, reenter, said) => {
    for (const end of ['window', 'releaseAll'] as const) {
      const calls: string[] = [];
      let once = false;
      const hold: FrameResponses = new FrameResponses({
        continueResponse: (p) => {
          calls.push(`continue ${p.sessionId}/${p.requestId}`);
          if (once) return;
          once = true;
          reenter(hold);
        },
        failResponse: (p) => void calls.push(`fail ${p.sessionId}/${p.requestId}`),
      });
      const action = hold.beginAction();
      action.inputSent();
      hold.onResponse(frame('r1', 200, 'S1'));
      hold.onResponse(frame('r2', 200, 'S2'));
      hold.onResponse(frame('r3', 200, 'S3'));
      if (end === 'window') vi.advanceTimersByTime(TAIL_MS);
      else hold.releaseAll();
      expect(calls).toEqual(said);
      expect(hold.heldCount()).toBe(0);
      action.end();
      vi.clearAllTimers();
    }
  });

  it('fails the rest when their page starts closing while it lets go', () => {
    let closing = false;
    const calls: string[] = [];
    const hold = new FrameResponses({
      continueResponse: (p) => void (calls.push(`continue ${p.sessionId}/${p.requestId}`), (closing = true)),
      failResponse: (p) => void calls.push(`fail ${p.sessionId}/${p.requestId}`),
      closing: () => closing,
    });
    const action = hold.beginAction();
    action.inputSent();
    hold.onResponse(frame('r1'));
    hold.onResponse(frame('r2'));
    vi.advanceTimersByTime(TAIL_MS);
    expect(calls).toEqual(['continue S1/r1', 'fail S1/r2']);
    action.end();
  });

  it('passes what comes outside any action or tail', () => {
    const { hold, calls } = make();
    expect(hold.onResponse(frame('r1'))).toBe('pass');
    const action = hold.beginAction();
    action.inputSent();
    action.end();
    vi.advanceTimersByTime(TAIL_MS);
    expect(hold.onResponse(frame('r2'))).toBe('pass');
    expect(calls).toEqual([]);
  });

  it('holds one paused response once, however often it’s heard', () => {
    const { hold, calls } = make();
    const action = hold.beginAction();
    expect(hold.onResponse(frame('r1'))).toBe('held');
    expect(hold.onResponse(frame('r1'))).toBe('held');
    expect(hold.onResponse(frame('r1', 200, 'S2'))).toBe('held');
    expect(hold.heldCount()).toBe(2);
    action.end();
    expect(calls).toEqual(['continue S1/r1', 'continue S2/r1']);
  });

  it('never lets go early across overlapping and back-to-back actions: the latest tail wins', () => {
    const { hold, calls } = make();
    const a = hold.beginAction();
    a.inputSent();
    hold.onResponse(frame('r1'));
    vi.advanceTimersByTime(1000);
    const b = hold.beginAction();
    // a's own end and its tail passing leave b's window open (b has no input yet).
    a.end();
    vi.advanceTimersByTime(TAIL_MS);
    expect(calls).toEqual([]);
    b.inputSent();
    vi.advanceTimersByTime(TAIL_MS - 1);
    expect(calls).toEqual([]);
    b.inputSent(); // more input (typing): the tail moves on
    vi.advanceTimersByTime(TAIL_MS - 1);
    expect(calls).toEqual([]);
    b.end();
    const c = hold.beginAction(); // the next step at once: its refusal ends no one else's tail
    c.end();
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(calls).toEqual(['continue S1/r1']);
  });

  it('lets go at the cap when an action neither sends input nor ends', () => {
    const { hold, calls } = make();
    const action = hold.beginAction();
    hold.onResponse(frame('r1'));
    vi.advanceTimersByTime(CAP_MS - 1);
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(calls).toEqual(['continue S1/r1']);
    expect(hold.onResponse(frame('r2'))).toBe('pass');
    // Its input, late, still has its tail.
    action.inputSent();
    expect(hold.onResponse(frame('r3'))).toBe('held');
    action.end();
    vi.advanceTimersByTime(TAIL_MS);
    expect(calls).toEqual(['continue S1/r1', 'continue S1/r3']);
  });

  it('forgets a detached session’s responses only, with no call', () => {
    const { hold, calls } = make();
    const action = hold.beginAction();
    action.inputSent();
    hold.onResponse(frame('r1', 200, 'S1'));
    hold.onResponse(frame('r2', 200, 'S2'));
    hold.sessionDetached('S1');
    expect(hold.heldCount()).toBe(1);
    hold.sessionDetached('S2');
    expect(hold.heldCount()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    action.end();
    vi.advanceTimersByTime(TAIL_MS);
    expect(calls).toEqual([]);
  });

  it.each([
    ['releaseAll', 'continue'],
    ['dropAll', 'fail'],
    ['clear', null],
  ] as const)('%s ends the window now', (how, said) => {
    const { hold, calls } = make();
    const action = hold.beginAction();
    action.inputSent();
    hold.onResponse(frame('r1'));
    hold.onResponse(frame('r2', 500, 'S2'));
    hold[how]();
    expect(calls).toEqual(said ? [`${said} S1/r1`, `${said} S2/r2`] : []);
    expect(hold.heldCount()).toBe(0);
    // Its actions are let go of with it: what comes next passes, their input or end later changes nothing.
    expect(hold.onResponse(frame('r3'))).toBe('pass');
    action.inputSent();
    expect(hold.onResponse(frame('r4'))).toBe('pass');
    action.end();
    vi.advanceTimersByTime(CAP_MS);
    expect(calls).toHaveLength(said ? 2 : 0);
  });

  it('fails a frame’s response on a closing page, never continuing it', () => {
    const { hold, calls, close } = make();
    const action = hold.beginAction();
    hold.onResponse(frame('r1'));
    close();
    expect(hold.onResponse(frame('r2'))).toBe('failed');
    expect(hold.onResponse(frame('r3', 302))).toBe('failed');
    expect(hold.onResponse(frame('r4', 200, ''))).toBe('pass'); // the top is the caller's
    hold.dropAll();
    action.end();
    expect(calls).toEqual(['fail S1/r2', 'fail S1/r3', 'fail S1/r1']);
  });

  it.each([
    ['its window ends', (_hold: FrameResponses) => void vi.advanceTimersByTime(TAIL_MS)],
    ['releaseAll runs', (hold: FrameResponses) => hold.releaseAll()],
  ])('fails what’s held when %s on a page closing before its dropAll', (_, end) => {
    const { hold, calls, close } = make();
    const action = hold.beginAction();
    action.inputSent();
    hold.onResponse(frame('r1'));
    close();
    end(hold);
    action.end();
    expect(calls).toEqual(['fail S1/r1']);
  });

  describe('a frame navigation that failed on the network (responseErrorReason)', () => {
    const failed = (requestId: string, sessionId = 'S1') => ({ requestId, sessionId, responseErrorReason: 'NameNotResolved' });

    it('holds it through the window (its error page commits in another process too), then hands it over whole', () => {
      const got: unknown[] = [];
      const { hold } = make({ continueResponse: (p) => void got.push(p) });
      const action = hold.beginAction();
      action.inputSent();
      expect(hold.onResponse(failed('r1'))).toBe('held');
      vi.advanceTimersByTime(TAIL_MS);
      expect(got).toEqual([{ requestId: 'r1', sessionId: 'S1', responseErrorReason: 'NameNotResolved' }]);
      action.end();
    });

    it('is no redirect, whatever status or headers come with it', () => {
      const { hold } = make();
      const action = hold.beginAction();
      expect(hold.onResponse({ ...failed('r1'), responseStatusCode: 302, responseHeaders: to })).toBe('held');
      hold.releaseAll();
      action.end();
    });

    it.each([
      ['through a revoked lease’s drain', (hold: FrameResponses) => hold.revoke(TAIL_MS)],
      ['on a closing page', (_: FrameResponses, close: () => void) => close()],
    ])('fails it %s, so no error page commits', (_, start) => {
      const got: unknown[] = [];
      const { hold, close } = make({ failResponse: (p) => void got.push(p) });
      const action = hold.beginAction();
      start(hold, close);
      expect(hold.onResponse(failed('r1'))).toBe('failed');
      expect(got).toEqual([{ requestId: 'r1', sessionId: 'S1', responseErrorReason: 'NameNotResolved' }]);
      action.end();
      hold.clear();
    });

    it('fails a held one as the lease is revoked, and passes one outside any window', () => {
      const { hold, calls } = make();
      const action = hold.beginAction();
      action.inputSent();
      hold.onResponse(failed('r1'));
      action.end();
      hold.revoke(0);
      expect(calls).toEqual(['fail S1/r1']);
      expect(hold.onResponse(failed('r2'))).toBe('pass');
    });
  });

  it('hands over what was heard of each held response: its status and headers', () => {
    const got: unknown[] = [];
    const { hold } = make({ continueResponse: (p) => void got.push(p), failResponse: (p) => void got.push(p) });
    const action = hold.beginAction();
    const headers = [{ name: 'Content-Type', value: 'text/html' }];
    hold.onResponse(frame('r1', 404, 'S1', headers));
    hold.onResponse(frame('r2', 304, 'S2'));
    hold.releaseAll();
    expect(got).toEqual([
      { requestId: 'r1', sessionId: 'S1', responseStatusCode: 404, responseHeaders: headers },
      { requestId: 'r2', sessionId: 'S2', responseStatusCode: 304 },
    ]);
    action.end();
  });

  describe('a revoked lease’s steps still settling', () => {
    it('fails every frame’s document response while a step begun before the revoke is under way, past the drain', () => {
      const { hold, calls } = make();
      const step = hold.beginAction();
      step.inputSent();
      hold.revoke(TAIL_MS);
      // Its load still settling (up to its own wait): its old document's sends are still being failed.
      vi.advanceTimersByTime(TAIL_MS + 500);
      expect(hold.onResponse(frame('r1'))).toBe('failed');
      // Its input, revoked, opens no window of its own.
      step.inputSent();
      step.end();
      expect(hold.onResponse(frame('r2'))).toBe('pass');
      expect(calls).toEqual(['fail S1/r1']);
    });

    it.each([0, -50, Number.NaN])('does so with a drain of %s ms too', (drainMs) => {
      const { hold } = make();
      const step = hold.beginAction();
      hold.revoke(drainMs);
      expect(hold.onResponse(frame('r1'))).toBe('failed');
      step.end();
      expect(hold.onResponse(frame('r2'))).toBe('pass');
    });

    it('stops at the cap for a step whose end never comes', () => {
      const { hold } = make();
      const step = hold.beginAction();
      vi.advanceTimersByTime(1000);
      hold.revoke(0);
      vi.advanceTimersByTime(CAP_MS - 1001);
      expect(hold.onResponse(frame('r1'))).toBe('failed');
      vi.advanceTimersByTime(1);
      expect(hold.onResponse(frame('r2'))).toBe('pass');
      step.end();
    });

    it('counts no step that had ended, or began after the revoke', () => {
      const { hold } = make();
      const done = hold.beginAction();
      done.end();
      hold.revoke(0);
      const after = hold.beginAction();
      expect(hold.onResponse(frame('r1'))).toBe('held');
      hold.releaseAll();
      after.end();
    });

    it.each(['releaseAll', 'clear'] as const)('ends at once on %s', (how) => {
      const { hold } = make();
      const step = hold.beginAction();
      hold.revoke(TAIL_MS);
      hold[how]();
      expect(hold.onResponse(frame('r1'))).toBe('pass');
      step.end();
    });

    it('keeps the steps of an earlier revoke through a second one', () => {
      const { hold } = make();
      const first = hold.beginAction();
      hold.revoke(0);
      hold.revoke(0);
      expect(hold.onResponse(frame('r1'))).toBe('failed');
      first.end();
      expect(hold.onResponse(frame('r2'))).toBe('pass');
    });
  });

  it('continues what’s held, in order, before a response heard once the window is over passes (a timer late)', () => {
    let late = 0;
    const { hold, calls } = make({ now: () => performance.now() + late });
    const action = hold.beginAction();
    action.inputSent();
    hold.onResponse(frame('r1'));
    hold.onResponse(frame('r2', 200, 'S2'));
    late = TAIL_MS;
    const said = hold.onResponse(frame('r3'));
    calls.push(`${said} S1/r3`);
    expect(calls).toEqual(['continue S1/r1', 'continue S2/r2', 'pass S1/r3']);
    expect(hold.heldCount()).toBe(0);
    action.end();
  });

  it('counts only actions whose part isn’t over', () => {
    const { hold } = make();
    const action = hold.beginAction();
    action.inputSent();
    action.end();
    expect(hold.actionCount()).toBe(1);
    vi.advanceTimersByTime(TAIL_MS);
    expect(hold.actionCount()).toBe(0);
    hold.beginAction();
    vi.advanceTimersByTime(CAP_MS);
    expect(hold.actionCount()).toBe(0);
  });

  it.each([
    ['throws', () => { throw new Error('gone'); }],
    ['rejects', () => Promise.reject(new Error('No session with given id'))],
  ])('is safe when the debugger’s call %s', async (_, call) => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const { hold } = make({ continueResponse: call, failResponse: call });
      const a = hold.beginAction();
      hold.onResponse(frame('r1'));
      a.end();
      const b = hold.beginAction();
      hold.onResponse(frame('r2'));
      hold.dropAll();
      b.end();
      // Vitest fails the run on an unhandled rejection too; this says which call it was.
      vi.useRealTimers();
      await new Promise((done) => setTimeout(done, 0));
      vi.useFakeTimers();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

/**
 * Through a tab's send hold (sends.ts), as the assistant's lease wires it (user-watch.ts): a frame's document response on
 * a tab of yours goes through FrameResponses and keeps the page's own headers; an agent's tab's gets AGENT_POLICY.
 */
describe('a frame’s document response through sends.ts (#642)', () => {
  function tab(userTab: boolean) {
    const sent: { method: string; params: Record<string, unknown>; sessionId: string | undefined }[] = [];
    const debug = Object.assign(new EventEmitter(), {
      isAttached: () => true,
      sendCommand: async (method: string, params: Record<string, unknown>, sessionId?: string) => void sent.push({ method, params, sessionId }),
    });
    const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false, getURL: () => 'https://game.example/', debugger: debug }) as unknown as WebContents;
    holdSends(contents, userTab);
    // As user-watch.ts' lease makes it: answered on the response's own session; failed as an abort.
    const responses = new FrameResponses({
      continueResponse: (p) => answerSend(contents, p.responseErrorReason !== undefined ? 'Fetch.continueRequest' : 'Fetch.continueResponse', { requestId: p.requestId }, p.sessionId),
      failResponse: (p) => answerSend(contents, 'Fetch.failRequest', { requestId: p.requestId, errorReason: 'Aborted' }, p.sessionId),
    });
    sendHoldDeps(contents, { whose: () => 'agent', ask: () => new Promise(() => undefined), siteOf: (u) => new URL(u).origin, ...(userTab ? { frameResponses: responses } : {}) });
    const response = (requestId: string, at: { status?: number; error?: string; headers?: { name: string; value: string }[] }, sessionId: string | undefined = 'f1') =>
      debug.emit(
        'message',
        {},
        'Fetch.requestPaused',
        {
          requestId,
          request: { method: 'GET', url: 'https://frame.example/next' },
          resourceType: 'Document',
          ...(at.status !== undefined ? { responseStatusCode: at.status } : {}),
          ...(at.error !== undefined ? { responseErrorReason: at.error } : {}),
          responseHeaders: at.headers ?? [{ name: 'Permissions-Policy', value: 'camera=(self)' }],
        },
        sessionId,
      );
    const answers = (requestId: string) => sent.filter((c) => c.params['requestId'] === requestId);
    return { contents, responses, response, answers };
  }

  it.each([
    ['a 200', { status: 200 }, 'Fetch.continueResponse'],
    ['a network error', { error: 'NameNotResolved' }, 'Fetch.continueRequest'],
  ])('holds %s through the tail, then lets it go as it came: no AGENT_POLICY, never a send held for a card', (_, at, method) => {
    const t = tab(true);
    const action = t.responses.beginAction();
    action.inputSent();
    t.response('r1', at);
    expect(t.answers('r1')).toEqual([]);
    // Not a send held for a card: a lease never waits on it.
    expect(holding(t.contents)).toBe(false);
    vi.advanceTimersByTime(TAIL_MS);
    expect(t.answers('r1')).toEqual([{ method, params: { requestId: 'r1' }, sessionId: 'f1' }]);
    action.end();
  });

  it.each([
    ['a 302 with a Location, in an action', true, { status: 302, headers: [{ name: 'Location', value: 'https://frame.example/b' }] }, 'Fetch.continueResponse'],
    ['a 200 outside any action', false, { status: 200 }, 'Fetch.continueResponse'],
    ['a network error outside any action', false, { error: 'ConnectionRefused' }, 'Fetch.continueRequest'],
  ])('passes %s straight through, its headers its own', (_, acting, at, method) => {
    const t = tab(true);
    const action = acting ? t.responses.beginAction() : null;
    t.response('r1', at);
    expect(t.answers('r1')).toEqual([{ method, params: { requestId: 'r1' }, sessionId: 'f1' }]);
    action?.end();
  });

  it('fails what’s held as an abort (never BlockedByClient) when what’s held fails (Stop, a revoke, the page going)', () => {
    const t = tab(true);
    const action = t.responses.beginAction();
    t.response('r1', { status: 200 });
    failHeld(t.contents);
    expect(t.answers('r1')).toEqual([{ method: 'Fetch.failRequest', params: { requestId: 'r1', errorReason: 'Aborted' }, sessionId: 'f1' }]);
    action.end();
  });

  it('keeps AGENT_POLICY on an agent’s tab, in place of the page’s own policy', () => {
    const t = tab(false);
    t.response('r1', { status: 200 }, '');
    expect(t.answers('r1')).toEqual([
      { method: 'Fetch.continueResponse', params: { requestId: 'r1', responseCode: 200, responseHeaders: [expect.objectContaining({ name: 'Permissions-Policy', value: expect.stringContaining('deferred-fetch=()') })] }, sessionId: undefined },
    ]);
  });

  it('failHeldFrom / sendsGoing on a closing group member fails only that member’s held frame responses, tracks answers in sendsSettled, and aborts responseErrorReason pauses', async () => {
    const t = tab(true);
    const action = t.responses.beginAction();
    action.inputSent();
    t.response('r-host', { status: 200 }, 'f1');
    t.response('r-kid', { status: 200 }, 'kid-f1');
    expect(t.answers('r-host')).toEqual([]);
    expect(t.answers('r-kid')).toEqual([]);

    failHeldFrom(t.contents, new Set(['kid-f1']), false);
    expect(t.answers('r-kid')).toEqual([{ method: 'Fetch.failRequest', params: { requestId: 'r-kid', errorReason: 'Aborted' }, sessionId: 'kid-f1' }]);
    expect(t.answers('r-host')).toEqual([]);

    t.response('r-kid-2', { status: 200 }, 'kid-f2');
    sendsGoing(t.contents, (s) => s === 'kid-f2', () => new Set(['kid-f2']));
    expect(t.answers('r-kid-2')).toEqual([{ method: 'Fetch.failRequest', params: { requestId: 'r-kid-2', errorReason: 'Aborted' }, sessionId: 'kid-f2' }]);
    t.response('r-kid-err', { error: 'ConnectionRefused' }, 'kid-f2');
    expect(t.answers('r-kid-err')).toEqual([{ method: 'Fetch.failRequest', params: { requestId: 'r-kid-err', errorReason: 'Aborted' }, sessionId: 'kid-f2' }]);
    expect(await sendsSettled(t.contents, performance.now() + 1000)).toBe(true);

    vi.advanceTimersByTime(TAIL_MS);
    expect(t.answers('r-host')).toEqual([{ method: 'Fetch.continueResponse', params: { requestId: 'r-host' }, sessionId: 'f1' }]);
    action.end();
  });
});
