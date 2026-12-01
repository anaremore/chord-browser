import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { frameSessionsOf, holdFailed, holdFilePickers, pickersLost, pickersUnsecured, retryPickers } from '../../src/main/agents/pickers';
import { armedBorn } from '../../src/main/control/guard-world';

// Neon's review of #110: an agent's tab holds file pickers for its whole life, in its page and its frames' targets.
describe('holdFilePickers', () => {
  afterEach(() => vi.useRealTimers());
  const fake = (attachThrows = false) => {
    const events = new EventEmitter();
    const page = new EventEmitter();
    const sent: [string, unknown, string | undefined][] = [];
    const state = { attached: false, attachThrows, attaches: 0, fail: new Set<string>(), hold: null as null | Promise<void>, existing: [] as string[], noTarget: false, loading: false };
    const contents = {
      isDestroyed: () => false,
      isLoading: () => state.loading,
      // A new page: no address, no renderer yet (its service workers are bypassed once it has one: tabs.ts).
      getURL: () => '',
      on: (e: string, f: (...a: unknown[]) => void) => page.on(e, f),
      once: (e: string, f: (...a: unknown[]) => void) => page.once(e, f),
      debugger: {
        isAttached: () => state.attached,
        attach: () => {
          state.attaches++;
          if (state.attachThrows) throw new Error('Another debugger is already attached');
          state.attached = true;
        },
        on: (e: string, f: (...a: unknown[]) => void) => events.on(e, f),
        sendCommand: async (method: string, params?: unknown, sessionId?: string) => {
          // #627 r2: the page's own target (its top frame's id), answered and not listed with the hold's commands.
          if (method === 'Target.getTargetInfo') return state.noTarget ? null : { targetInfo: { targetId: 'TOP' } };
          sent.push([method, params, sessionId]);
          if (state.hold && method === 'Page.setInterceptFileChooserDialog') await state.hold;
          // Frames already there when the page's auto-attach is asked: attached before it answers, running.
          if (method === 'Target.setAutoAttach' && !sessionId) for (const id of state.existing) events.emit('message', {}, 'Target.attachedToTarget', { sessionId: id, targetInfo: { type: 'iframe' }, waitingForDebugger: false });
          if (state.fail.has(method) || state.fail.has(`${method}@${sessionId ?? ''}`)) throw new Error(`${method} failed`);
          // The typing guard's script for a frame born while an action's is up (#444): an id to take it off by.
          if (method === 'Page.addScriptToEvaluateOnNewDocument' && (params as { source?: string } | undefined)?.source === 'BORN') return { identifier: `born-${sessionId ?? ''}` };
          // A worker's read-only script: true, unless the page's own threw first.
          if (method === 'Runtime.evaluate') return state.fail.has(`throws@${sessionId ?? ''}`) ? { exceptionDetails: { text: 'x' } } : { result: { value: true } };
          return undefined;
        },
      },
    };
    return { contents: contents as unknown as WebContents, events, page, sent, state };
  };
  const names = (sent: [string, unknown, string | undefined][]) => sent.map(([m, , s]) => `${m}${s ? `@${s}` : ''}`);
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it('its frames’ sessions are the typing guard’s, and go with a detach: never asked again (#354; #368, Neon’s S8)', async () => {
    const { contents, events } = fake();
    holdFilePickers(contents, () => undefined);
    await settle();
    events.emit('message', {}, 'Target.attachedToTarget', { sessionId: 's1', targetInfo: { type: 'iframe' } });
    await settle();
    expect(frameSessionsOf(contents)).toEqual(['s1']);
    events.emit('detach', {}, 'target closed');
    expect(frameSessionsOf(contents)).toEqual([]);
  });

  it('a frame of another process attached while an action’s guard is up: told to block from its start, before it runs, and where said (#444; #524 round 1, S3)', async () => {
    const { contents, events, sent } = fake();
    holdFilePickers(contents, () => undefined);
    await settle();
    const added: [string, string][] = [];
    armedBorn.set(contents, { source: 'BORN', added: (s, id) => added.push([s, id]) });
    try {
      events.emit('message', {}, 'Target.attachedToTarget', { sessionId: 's9', targetInfo: { type: 'iframe' }, waitingForDebugger: true });
      await settle();
      const calls = sent.map(([m, p, s]) => `${m}${(p as { source?: string } | undefined)?.source === 'BORN' ? '(born)' : ''}${s ? `@${s}` : ''}`);
      const bornAt = calls.indexOf('Page.addScriptToEvaluateOnNewDocument(born)@s9');
      expect(bornAt).toBeGreaterThan(-1);
      expect(bornAt).toBeLessThan(calls.indexOf('Runtime.runIfWaitingForDebugger@s9'));
      expect(added).toEqual([['s9', 'born-s9']]);
      // None while no action's guard is up.
      armedBorn.delete(contents);
      events.emit('message', {}, 'Target.attachedToTarget', { sessionId: 's10', targetInfo: { type: 'iframe' }, waitingForDebugger: true });
      await settle();
      expect(sent.some(([m, p, s]) => m === 'Page.addScriptToEvaluateOnNewDocument' && (p as { source?: string } | undefined)?.source === 'BORN' && s === 's10')).toBe(false);
    } finally {
      armedBorn.delete(contents);
    }
  });

  it('#620: a frame removed, or navigating itself, while its POST is held in the agent’s tab: that fails first (#627 r1, Fable’s S1)', async () => {
    const { holdSends } = await import('../../src/main/control/sends');
    const { contents, events, sent } = fake();
    holdSends(contents);
    holdFilePickers(contents, () => undefined);
    await settle();
    events.emit('message', {}, 'Target.attachedToTarget', { sessionId: 's1', targetInfo: { type: 'iframe', targetId: 'F1' } });
    events.emit('message', {}, 'Target.attachedToTarget', { sessionId: 's2', targetInfo: { type: 'iframe', targetId: 'F2' } });
    await settle();
    const paused = (requestId: string, session: string) => events.emit('message', {}, 'Fetch.requestPaused', { requestId, request: { method: 'POST', url: 'https://ads.example/b' }, resourceType: 'Fetch' }, session);
    const failed = (requestId: string) => sent.some(([m, p, sid]) => m === 'Fetch.failRequest' && (p as { requestId?: string }).requestId === requestId && sid !== undefined);
    paused('r1', 's1');
    paused('r2', 's2');
    await settle();
    expect([failed('r1'), failed('r2')]).toEqual([false, false]);
    events.emit('message', {}, 'Page.frameDetached', { frameId: 'F1', reason: 'remove' });
    events.emit('message', {}, 'Page.frameStartedNavigating', { frameId: 'F2' }, 's2');
    expect([failed('r1'), failed('r2')]).toEqual([true, true]);
    // #627 r2 (Fable's B): the page's own top reloading takes every frame with it: what they hold fails, and what they
    // send until they go fails at once.
    events.emit('message', {}, 'Target.attachedToTarget', { sessionId: 's3', targetInfo: { type: 'iframe', targetId: 'F3' } });
    await settle();
    paused('r3', 's3');
    await settle();
    expect(failed('r3')).toBe(false);
    events.emit('message', {}, 'Page.frameStartedNavigating', { frameId: 'TOP', navigationType: 'reload' });
    paused('r4', 's3');
    await settle();
    expect([failed('r3'), failed('r4')]).toEqual([true, true]);
    // Its frame detached: forgotten by the tab's record (#627 r2 row 7), so a frame announced in its old session later
    // is never taken for one of its.
    const { frameSessionsOf: frameRecord } = await import('../../src/main/control/frame-sends');
    expect(frameRecord(contents).isGoing('s3')).toBe(true);
    events.emit('message', {}, 'Target.detachedFromTarget', { sessionId: 's3' });
    expect(frameRecord(contents).isGoing('s3')).toBe(false);
  });

  it('#627 r3: the tab’s frame record in the agent’s tab: the top’s id known before the hold is out, its commit and the tab’s stop dispatched, cleared by a detach and a renderer gone (Opus’s gates G16, G17, G19, the getTargetInfo race)', async () => {
    const { frameSessionsOf: record } = await import('../../src/main/control/frame-sends');
    const { contents, events, page, state, sent } = fake();
    holdFilePickers(contents, () => undefined);
    await settle();
    const attach = (s: string, id: string) => events.emit('message', {}, 'Target.attachedToTarget', { sessionId: s, targetInfo: { type: 'iframe', targetId: id } });
    attach('s1', 'F1');
    await settle();
    const going = () => record(contents).isGoing('s1');
    // The top's id (TOP, from getTargetInfo) is known: its reload takes the frame.
    events.emit('message', {}, 'Page.frameStartedNavigating', { frameId: 'TOP', navigationType: 'reload' });
    expect(going()).toBe(true);
    // P3 (#627 r4): the old document's own stop is no signal.
    events.emit('message', {}, 'Page.frameStoppedLoading', { frameId: 'TOP' });
    expect(going()).toBe(true);
    // The browser says it stopped while something still loads: not over (#627 r4: isLoading read).
    state.loading = true;
    page.emit('did-stop-loading');
    expect(going()).toBe(true);
    state.loading = false;
    // The tab stopped loading, by the browser's word: no commit came, so it's over.
    page.emit('did-stop-loading');
    expect(going()).toBe(false);
    // Its commit: the frame is the old document's, and the tab's stop doesn't end that.
    events.emit('message', {}, 'Page.frameStartedNavigating', { frameId: 'TOP', navigationType: 'reload' });
    events.emit('message', {}, 'Page.frameNavigated', { frame: { id: 'TOP' } });
    page.emit('did-stop-loading');
    expect(going()).toBe(true);
    // Opus's backstop (#627 r4): a frame's POST held, the top commits with no start seen: what it held fails.
    const { holdSends } = await import('../../src/main/control/sends');
    holdSends(contents);
    attach('s9', 'F9');
    await settle();
    events.emit('message', {}, 'Fetch.requestPaused', { requestId: 'old-post', request: { method: 'POST', url: 'https://ads.example/b' }, resourceType: 'Fetch' }, 's9');
    await settle();
    const failedNow = () => sent.some(([m, p, sid]) => m === 'Fetch.failRequest' && (p as { requestId?: string }).requestId === 'old-post' && sid === 's9');
    expect(failedNow()).toBe(false);
    events.emit('message', {}, 'Page.frameNavigated', { frame: { id: 'TOP' } });
    expect(failedNow()).toBe(true);
    // A detach: every session went with it.
    events.emit('detach', {}, 'target closed');
    expect(going()).toBe(false);
    // A renderer gone: the same.
    attach('s2', 'F2');
    events.emit('message', {}, 'Page.frameDetached', { frameId: 'F2', reason: 'remove' });
    expect(record(contents).isGoing('s2')).toBe(true);
    page.emit('render-process-gone', {}, { reason: 'crashed' });
    expect(record(contents).isGoing('s2')).toBe(false);
  });

  it('#627 r5 (Opus’s N5): armed again after a detach while the tab loads: every frame going until it stops, as a lease begun then; the first arming (the tab’s first load) isn’t', async () => {
    const { frameSessionsOf: record } = await import('../../src/main/control/frame-sends');
    const { contents, events, page, state } = fake();
    state.loading = true;
    holdFilePickers(contents, () => undefined);
    await settle();
    events.emit('message', {}, 'Target.attachedToTarget', { sessionId: 's1', targetInfo: { type: 'iframe', targetId: 'F1' } });
    await settle();
    expect(record(contents).isGoing('s1')).toBe(false);
    events.emit('detach', {}, 'target closed');
    expect(await retryPickers(contents)).toBe(true);
    events.emit('message', {}, 'Target.attachedToTarget', { sessionId: 's2', targetInfo: { type: 'iframe', targetId: 'F2' } });
    await settle();
    expect(record(contents).isGoing('s2')).toBe(true);
    state.loading = false;
    page.emit('did-stop-loading');
    expect(record(contents).isGoing('s2')).toBe(false);
  });

  it('#627 r6 (Fable’s G20): armed again after a detach while the tab is NOT loading: no epoch taken on, a frame attached after it isn’t going', async () => {
    const { holdFilePickers, retryPickers } = await import('../../src/main/agents/pickers');
    const { frameSessionsOf: record } = await import('../../src/main/control/frame-sends');
    const events = new EventEmitter();
    const page = new EventEmitter();
    const state = { attached: false, loading: false };
    const contents = {
      isDestroyed: () => false,
      isLoading: () => state.loading,
      getURL: () => '',
      on: (e: string, fn: (...a: unknown[]) => void) => page.on(e, fn),
      once: (e: string, fn: (...a: unknown[]) => void) => page.once(e, fn),
      debugger: {
        isAttached: () => state.attached,
        attach: () => void (state.attached = true),
        on: (e: string, fn: (...a: unknown[]) => void) => events.on(e, fn),
        sendCommand: async (method: string) => (method === 'Target.getTargetInfo' ? { targetInfo: { targetId: 'TOP' } } : method === 'Runtime.evaluate' ? { result: { value: true } } : undefined),
      },
    } as unknown as WebContents;
    const settle = () => new Promise((r) => setTimeout(r, 0));
    holdFilePickers(contents, () => undefined);
    await settle();
    events.emit('detach', {}, 'target closed');
    expect(await retryPickers(contents)).toBe(true);
    events.emit('message', {}, 'Target.attachedToTarget', { sessionId: 's2', targetInfo: { type: 'iframe', targetId: 'F2' } });
    await settle();
    expect(record(contents).isGoing('s2')).toBe(false);
  });

  it('#627 r3: no top id to be had: the hold isn’t handed out (tried again later), never on without it (Opus’s N)', async () => {
    const { contents, state } = fake();
    state.noTarget = true;
    holdFilePickers(contents, () => undefined);
    await settle();
    expect(pickersLost(contents)).toBe(true);
  });

  it('a renderer gone takes its frames’ sessions with it (#368 round 2, N3)', async () => {
    const { contents, events, page } = fake();
    holdFilePickers(contents, () => undefined);
    await settle();
    events.emit('message', {}, 'Target.attachedToTarget', { sessionId: 's2', targetInfo: { type: 'iframe' } });
    await settle();
    expect(frameSessionsOf(contents)).toEqual(['s2']);
    page.emit('render-process-gone', {}, { reason: 'crashed' });
    expect(frameSessionsOf(contents)).toEqual([]);
  });

  it('intercepts in the page, and in each frame before it runs; frames and dedicated workers only, service workers bypassed; says when a picker was held', async () => {
    const { contents, events, sent } = fake();
    const held: string[] = [];
    holdFilePickers(contents, (d) => void held.push(d));
    await settle();
    expect(names(sent)).toEqual(['Target.setAutoAttach', 'Fetch.enable', 'Page.enable', 'Page.setInterceptFileChooserDialog']);
    expect(sent[3]![1]).toEqual({ enabled: true });
    expect(sent[0]![1]).toEqual({ autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'iframe' }, { type: 'worker' }] });
    events.emit('message', {}, 'Target.attachedToTarget', { sessionId: 's1', targetInfo: { type: 'iframe' } });
    await settle();
    // Its interception on, and only then let go on.
    expect(names(sent.slice(4))).toEqual(['Target.setAutoAttach@s1', 'Network.enable@s1', 'Network.setBypassServiceWorker@s1', 'Page.enable@s1', 'Page.addScriptToEvaluateOnNewDocument@s1', 'Page.addScriptToEvaluateOnNewDocument@s1', 'Page.setInterceptFileChooserDialog@s1', 'Fetch.enable@s1', 'Runtime.runIfWaitingForDebugger@s1']);
    // The second: the typing guard, in its own world, before the frame's scripts (#354).
    expect(sent[9]![1]).toMatchObject({ worldName: 'chord-agent-guard', runImmediately: true });
    events.emit('message', {}, 'Page.fileChooserOpened', { mode: 'selectSingle' }, 's1');
    expect(held).toEqual(['a file picker']);
    expect(pickersLost(contents)).toBe(false);
  });

  it('a dedicated worker: its nested workers held, service workers bypassed, made to read only, then it runs (#112 review 3)', async () => {
    const { contents, events, sent, state } = fake();
    holdFilePickers(contents, () => undefined);
    await settle();
    sent.length = 0;
    events.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'w1', targetInfo: { type: 'worker' } });
    await settle();
    expect(names(sent)).toEqual(['Target.setAutoAttach@w1', 'Network.enable@w1', 'Network.setBypassServiceWorker@w1', 'Runtime.evaluate@w1', 'Runtime.runIfWaitingForDebugger@w1']);
    // One whose read-only script threw never runs.
    sent.length = 0;
    state.fail.add('throws@w0');
    events.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'w0', targetInfo: { type: 'worker' } });
    await settle();
    expect(names(sent)).not.toContain('Runtime.runIfWaitingForDebugger@w0');
    // One whose nested workers can't be held never runs.
    sent.length = 0;
    state.fail.add('Target.setAutoAttach@w2');
    events.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'w2', targetInfo: { type: 'worker' } });
    await settle();
    expect(names(sent)).not.toContain('Runtime.runIfWaitingForDebugger@w2');
    expect(pickersUnsecured(contents)).toBe(true);
    // A frame whose sends can't be held stays held too.
    sent.length = 0;
    state.fail.add('Fetch.enable@f3');
    events.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f3', targetInfo: { type: 'iframe' } });
    await settle();
    expect(names(sent)).not.toContain('Runtime.runIfWaitingForDebugger@f3');
  });

  it('the page loads only once its hold is on: its sends held from the start (#112 review 3, fail closed)', async () => {
    vi.useFakeTimers();
    const { contents, state } = fake();
    state.fail.add('Fetch.enable');
    let loaded = false;
    void holdFilePickers(contents, () => undefined).then(() => (loaded = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(loaded).toBe(false);
    expect(pickersLost(contents)).toBe(true);
    // Armed again once it can be: then it loads.
    state.fail.delete('Fetch.enable');
    await vi.advanceTimersByTimeAsync(300);
    expect(loaded).toBe(true);
    expect(pickersLost(contents)).toBe(false);
  });

  it('a hold that couldn’t be finished (its service workers not bypassed): lost and unsecured, so nothing acts and open_tab refuses (round 4 of #112)', async () => {
    const { contents } = fake();
    holdFilePickers(contents, () => undefined);
    await settle();
    expect(pickersLost(contents)).toBe(false);
    holdFailed(contents);
    expect(pickersLost(contents)).toBe(true);
    expect(pickersUnsecured(contents)).toBe(true);
  });

  it('a failed hold stays unsecured through a new document (round 2 of #282; #287): only a hold that’s on starts each document clean', async () => {
    const { contents, page } = fake();
    holdFilePickers(contents, () => undefined);
    await settle();
    holdFailed(contents);
    page.emit('did-navigate');
    expect(pickersUnsecured(contents)).toBe(true);
    expect(pickersLost(contents)).toBe(true);
  });

  it('let go of: the hold is lost (acting refused) until it’s attached and armed again', async () => {
    vi.useFakeTimers();
    const { contents, events, sent, state } = fake();
    holdFilePickers(contents, () => undefined);
    await vi.advanceTimersByTimeAsync(0);
    sent.length = 0;
    state.attached = false;
    events.emit('detach', {}, 'target closed');
    expect(pickersLost(contents)).toBe(true);
    await vi.advanceTimersByTimeAsync(300);
    expect(state.attaches).toBe(2);
    expect(names(sent)).toEqual(['Target.setAutoAttach', 'Fetch.enable', 'Page.enable', 'Page.setInterceptFileChooserDialog']);
    expect(pickersLost(contents)).toBe(false);
  });

  it('can’t be had: lost, so nothing is pressed or typed there, and tried again', async () => {
    vi.useFakeTimers();
    const { contents, sent, state } = fake(true);
    holdFilePickers(contents, () => undefined);
    expect(pickersLost(contents)).toBe(true);
    expect(sent).toEqual([]);
    state.attachThrows = false;
    await vi.advanceTimersByTimeAsync(300);
    expect(pickersLost(contents)).toBe(false);
  });

  it('a hold that answered after a detach counts for nothing: still lost, armed again on the new attachment', async () => {
    vi.useFakeTimers();
    const { contents, events, state } = fake();
    let answer = () => undefined as void;
    state.hold = new Promise<void>((r) => (answer = r));
    holdFilePickers(contents, () => undefined);
    await vi.advanceTimersByTimeAsync(0);
    // Let go of while its interception is in flight.
    state.attached = false;
    events.emit('detach', {}, 'target closed');
    state.hold = null;
    answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(pickersLost(contents)).toBe(true);
    await vi.advanceTimersByTimeAsync(300);
    expect(state.attaches).toBe(2);
    expect(pickersLost(contents)).toBe(false);
  });

  it('an interception that failed: lost; a frame whose own failed (twice) stays held, never run without it', async () => {
    vi.useFakeTimers();
    const { contents, events, sent, state } = fake();
    state.fail.add('Page.setInterceptFileChooserDialog');
    holdFilePickers(contents, () => undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(pickersLost(contents)).toBe(true);
    events.emit('message', {}, 'Target.attachedToTarget', { sessionId: 's1', targetInfo: { type: 'iframe' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(names(sent).filter((n) => n.endsWith('@s1'))).toEqual(['Target.setAutoAttach@s1', 'Network.enable@s1', 'Network.setBypassServiceWorker@s1', 'Page.enable@s1', 'Page.addScriptToEvaluateOnNewDocument@s1', 'Page.addScriptToEvaluateOnNewDocument@s1', 'Page.setInterceptFileChooserDialog@s1', 'Page.setInterceptFileChooserDialog@s1']);
    // An action tries once more, and it's on once the interception answers.
    state.fail.clear();
    await expect(retryPickers(contents)).resolves.toBe(true);
    expect(pickersLost(contents)).toBe(false);
  });

  it('a debugger that keeps letting go: tried with a growing wait, then only by an action or a load', async () => {
    vi.useFakeTimers();
    const { contents, page, state } = fake(true);
    holdFilePickers(contents, () => undefined);
    await vi.advanceTimersByTimeAsync(60_000);
    const tried = state.attaches;
    expect(tried).toBe(9);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state.attaches).toBe(tried);
    state.attachThrows = false;
    page.emit('did-finish-load');
    await vi.advanceTimersByTimeAsync(0);
    expect(pickersLost(contents)).toBe(false);
  });

  it('frames already there when it arms: on only once every one is held; one that can’t be: lost, and the page unsecured', async () => {
    vi.useFakeTimers();
    const { contents, page, state } = fake();
    state.existing = ['f1', 'f2'];
    state.fail.add('Page.setInterceptFileChooserDialog@f2');
    holdFilePickers(contents, () => undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(pickersLost(contents)).toBe(true);
    expect(pickersUnsecured(contents)).toBe(true);
    // The page's next document (its frames its own): armed again, all held.
    state.fail.clear();
    page.emit('did-navigate');
    expect(pickersUnsecured(contents)).toBe(false);
    page.emit('did-finish-load');
    await vi.advanceTimersByTimeAsync(0);
    expect(pickersLost(contents)).toBe(false);
  });

  it('an auto-attach that fails: the hold isn’t on (its frames would run unheld)', async () => {
    vi.useFakeTimers();
    const { contents, state } = fake();
    state.fail.add('Target.setAutoAttach@');
    holdFilePickers(contents, () => undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(pickersLost(contents)).toBe(true);
    state.fail.clear();
    await vi.advanceTimersByTimeAsync(300);
    expect(pickersLost(contents)).toBe(false);
  });
});
