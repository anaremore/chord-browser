import { EventEmitter } from 'node:events';
import type { Session, WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { acceptedFrameUrl, checkMessage, createPasswordDetector, framesAt, MESSAGE_RATE, pageOrigin, SENTINEL_ID, tokenBucket } from '../../src/main/passwords/detector';
import { LATE_ERROR_MS, LATE_NAV_CAP_MS, SETTLE_MS } from '../../src/main/passwords/saving';

interface Frame {
  origin: string;
  parent: Frame | null;
  processId: number;
  routingId: number;
}
const frame = (origin: string, routingId = 1, parent: Frame | null = null): Frame => ({ origin, parent, processId: 7, routingId });

function fakeSession() {
  const scripts = new Map<string, unknown>();
  let n = 0;
  return {
    scripts,
    registerPreloadScript: vi.fn((script: { id: string }) => {
      const id = `${script.id}#${++n}`;
      scripts.set(id, script);
      return id;
    }),
    unregisterPreloadScript: vi.fn((id: string) => void scripts.delete(id)),
  };
}

/** A tab's webContents: its own ipc, its main frame, its session. */
function fakeContents(session: ReturnType<typeof fakeSession>, origin = 'https://example.com') {
  const contents = new EventEmitter() as EventEmitter & Record<string, unknown>;
  const ipc = new EventEmitter() as EventEmitter & { handlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>; handle(channel: string, fn: (event: unknown, ...args: unknown[]) => unknown): void };
  ipc.handlers = new Map();
  ipc.handle = (channel, fn) => {
    if (ipc.handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`);
    ipc.handlers.set(channel, fn);
  };
  (ipc as unknown as { removeHandler(channel: string): void }).removeHandler = (channel) => void ipc.handlers.delete(channel);
  Object.assign(contents, { id: 1, ipc, session, mainFrame: frame(origin), isDestroyed: () => false, getZoomFactor: () => 1.25 });
  /** A message from a frame (the main frame unless given), as Electron delivers it. */
  const send = (channel: string, payload: unknown, from: Frame = contents['mainFrame'] as Frame) => ipc.emit(channel, { senderFrame: from }, payload);
  const invoke = (channel: string, from: Frame = contents['mainFrame'] as Frame) => ipc.handlers.get(channel)!({ senderFrame: from });
  return { contents: contents as unknown as WebContents, emitter: contents, send, invoke };
}

const FOCUS = { formId: 'f1', kind: 'sign-in', role: 'username', rect: { x: 10, y: 20, width: 200, height: 30 } };
const CANDIDATE = { formId: 'f1', kind: 'sign-in', signal: 'submit', username: { type: 'email', id: 'u', name: 'email' }, password: { type: 'password', id: 'p', name: 'password' }, newPassword: null, hasUsername: true, hasPassword: true };

function setup({ isPrivate = false, on = true, clock = { t: 0 } } = {}) {
  const session = fakeSession();
  const detector = createPasswordDetector({ preloadPath: '/out/preload/passwords.cjs', agentPath: '/out/main/passwords/agent.js', readAgent: async () => 'agent source', now: () => clock.t });
  detector.attachSession('p1', session as unknown as Session, isPrivate);
  if (on) detector.setEnabled(true);
  const page = fakeContents(session);
  detector.attachPage(page.contents);
  const seen: [string, Record<string, unknown>][] = [];
  for (const type of ['focus', 'blur', 'submitted', 'signedIn', 'failed', 'firstStep'] as const) detector.events.on(type, (e: unknown) => seen.push([type, e as Record<string, unknown>]));
  return { detector, session, page, seen };
}

describe('the sentinel on and off', () => {
  it('is registered only while on, on each chord named or every one, and on sessions made later', () => {
    const detector = createPasswordDetector({ preloadPath: '/p.cjs', agentPath: '/a.js' });
    const a = fakeSession();
    const b = fakeSession();
    detector.attachSession('a', a as unknown as Session, false);
    expect(a.scripts.size).toBe(0);
    detector.setEnabled(true);
    expect([...a.scripts.values()]).toEqual([{ type: 'frame', id: SENTINEL_ID, filePath: '/p.cjs' }]);
    detector.attachSession('b', b as unknown as Session, false);
    expect(b.scripts.size).toBe(1);
    // Off in one chord (its password manager's extension, say): only that one's goes.
    detector.setEnabled(false, ['b']);
    expect([a.scripts.size, b.scripts.size]).toEqual([1, 0]);
    expect(detector.isEnabled('b')).toBe(false);
    // Turning it on again doesn't register twice.
    detector.setEnabled(true, ['a']);
    expect(a.registerPreloadScript).toHaveBeenCalledTimes(1);
    detector.setEnabled(false);
    expect([a.scripts.size, b.scripts.size]).toEqual([0, 0]);
  });
});

describe('who may talk to the detector', () => {
  it.each([
    ['the main frame of an https page', frame('https://a.example'), 'https://a.example'],
    ['an http page (a router)', frame('http://192.168.1.1'), 'http://192.168.1.1'],
    ['a frame inside the page', frame('https://a.example', 2, frame('https://a.example')), null],
    ['a frame with the main frame\'s origin but another routing id', frame('https://a.example', 9), null],
    ['an opaque origin (a sandboxed document)', frame('null'), null],
    ['a file page', frame('file://'), null],
    ['no frame (it went)', null, null],
  ])('%s', (_name, from, expected) => {
    expect(pageOrigin(from as Parameters<typeof pageOrigin>[0], frame('https://a.example'))).toBe(expected);
  });

  it('answers the agent\'s script only to a tab where it\'s on, from its main frame', async () => {
    const { page } = setup();
    expect(await page.invoke('passwords:agent')).toBe('agent source');
    expect(await page.invoke('passwords:agent', frame('https://example.com', 2, frame('https://example.com')))).toBeNull();
    const off = setup({ on: false });
    expect(await off.page.invoke('passwords:agent')).toBeNull();
  });

  it('takes the origin from the sender frame, and drops a subframe\'s message', () => {
    const { page, seen } = setup();
    page.send('passwords:focus', FOCUS);
    page.send('passwords:focus', FOCUS, frame('https://ads.example', 3, frame('https://example.com')));
    expect(seen.map(([t]) => t)).toEqual(['focus']);
    expect(seen[0]![1]).toMatchObject({ ...FOCUS, origin: 'https://example.com', zoomFactor: 1.25 });
  });

  it('refuses what was typed from anything but a tab\'s main frame: a subframe, another site\'s frame, a page that isn\'t a tab\'s', () => {
    const values = { username: 'ada@example.com', password: 'hunter2' };
    const { detector, session, page, seen } = setup();
    for (const from of [frame('https://example.com', 2, frame('https://example.com')), frame('https://ads.example', 3, frame('https://example.com'))]) {
      page.send('passwords:candidate', { ...CANDIDATE, values }, from);
      page.send('passwords:gone', { formId: 'f1' }, from);
    }
    // Peek, a pop-up, an extension's page on the chord's session: it gets the sentinel's answer, and no channel.
    const other = fakeContents(session);
    detector.attachOther(other.contents);
    other.send('passwords:candidate', { ...CANDIDATE, values });
    other.send('passwords:gone', { formId: 'f1' });
    expect(seen).toEqual([]);
    // The tab's main frame still decides nothing from what those sent.
    page.send('passwords:gone', { formId: 'f1' });
    expect(seen).toEqual([]);
  });

  it('passwords turned off for the chord while a sign-in is held: what was typed goes at once', () => {
    for (const off of [(d: ReturnType<typeof setup>['detector']) => d.setEnabled(false, ['p1']), (d: ReturnType<typeof setup>['detector']) => d.setProfiles([])]) {
      const { detector, page, seen } = setup();
      page.send('passwords:candidate', { ...CANDIDATE, values: { username: 'ada@example.com', password: 'hunter2' } });
      off(detector);
      detector.setEnabled(true);
      // Back on: the form held before is forgotten, so its watch's answer is no sign-in, and no values come out.
      page.send('passwords:gone', { formId: 'f1' });
      expect(seen.map(([t]) => t)).toEqual(['submitted']);
      expect(JSON.stringify(seen)).not.toContain('hunter2');
    }
  });

  it('drops messages from a chord turned off, without a restart', () => {
    const { detector, page, seen } = setup();
    detector.setEnabled(false);
    page.send('passwords:focus', FOCUS);
    expect(seen).toEqual([]);
  });
});

describe('payloads', () => {
  it.each<[string, string, unknown]>([
    ['an origin of the page\'s choosing', 'focus', { ...FOCUS, origin: 'https://bank.example' }],
    ['a value beside a field', 'candidate', { ...CANDIDATE, value: 'hunter2' }],
    ['a password in a field signature', 'candidate', { ...CANDIDATE, password: { ...CANDIDATE.password, value: 'hunter2' } }],
    ['a form id that isn\'t the agent\'s', 'blur', { formId: '<img src=x>' }],
    ['a role there isn\'t', 'focus', { ...FOCUS, role: 'credit-card' }],
    ['a rectangle out of any page', 'focus', { ...FOCUS, rect: { ...FOCUS.rect, x: Number.POSITIVE_INFINITY } }],
    ['a signature too long', 'candidate', { ...CANDIDATE, username: { type: 'email', id: 'x'.repeat(81), name: '' } }],
    ['too many forms', 'forms', { forms: Array.from({ length: 51 }, (_, i) => ({ formId: `f${i}`, kind: 'sign-in', username: null, password: null, newPassword: null })) }],
    ['a status that isn\'t HTTP\'s', 'hint', { formId: 'f1', status: 42 }],
    ['not an object', 'gone', 'f1'],
    ['values with a blur (they come only with a submit signal)', 'candidate', { ...CANDIDATE, signal: 'blur', values: { username: 'ada', password: 'hunter2' } }],
    ['a username longer than the vault keeps', 'candidate', { ...CANDIDATE, values: { username: 'x'.repeat(501), password: 'hunter2' } }],
    ['a password longer than the vault keeps', 'candidate', { ...CANDIDATE, values: { username: 'ada', password: 'x'.repeat(1001) } }],
    ['an empty password', 'candidate', { ...CANDIDATE, values: { username: 'ada', password: '' } }],
    ['anything else beside the values', 'candidate', { ...CANDIDATE, values: { username: 'ada', password: 'hunter2', origin: 'https://bank.example' } }],
    ['a first step at a blur (only a submit sends one)', 'step', { formId: 'f1', signal: 'blur', username: 'ada' }],
    ['a first step with no username', 'step', { formId: 'f1', signal: 'enter', username: '' }],
    ['a first step with a password beside its username', 'step', { formId: 'f1', signal: 'enter', username: 'ada', password: 'hunter2' }],
    ['a first step longer than the vault keeps', 'step', { formId: 'f1', signal: 'enter', username: 'x'.repeat(501) }],
  ])('refuses %s', (_name, channel, payload) => {
    expect(checkMessage(channel as 'focus', payload)).toBeNull();
  });

  it('takes a well-formed one', () => {
    expect(checkMessage('candidate', CANDIDATE)).toEqual(CANDIDATE);
    const withValues = { ...CANDIDATE, values: { username: 'ada@example.com', password: 'hunter2' } };
    expect(checkMessage('candidate', withValues)).toEqual(withValues);
    expect(checkMessage('focus', FOCUS)).toEqual(FOCUS);
  });

  it('refuses one over the size limit', () => {
    expect(checkMessage('blur', { formId: 'f1', pad: 'x'.repeat(20_000) })).toBeNull();
  });
});

describe('events', () => {
  it('a submit, a navigation and a page without the form: submitted, then signed in', () => {
    vi.useFakeTimers();
    try {
      const { page, seen } = setup();
      page.send('passwords:candidate', CANDIDATE);
      page.emitter.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, initiator: page.contents.mainFrame });
      page.emitter.emit('did-navigate', {}, 'https://example.com/home', 200);
      page.emitter.emit('did-stop-loading');
      vi.advanceTimersByTime(SETTLE_MS);
      expect(seen.map(([t]) => t)).toEqual(['submitted', 'signedIn']);
      expect(seen[1]![1]).toMatchObject({ formId: 'f1', how: 'navigation', origin: 'https://example.com', contents: page.contents });
    } finally {
      vi.useRealTimers();
    }
  });

  it('in a private window: submitted, but never signed in or failed (fill only, S17 §7)', () => {
    const { page, seen } = setup({ isPrivate: true });
    page.send('passwords:candidate', CANDIDATE);
    page.send('passwords:gone', { formId: 'f1' });
    page.send('passwords:candidate', CANDIDATE);
    page.send('passwords:still', { formId: 'f1' });
    expect(seen.map(([t]) => t)).toEqual(['submitted', 'submitted']);
  });

  it('a sign-in that worked carries what was typed, for the save card; nothing before it does', () => {
    const { page, seen } = setup();
    const values = { username: 'ada@example.com', password: 'hunter2' };
    page.send('passwords:candidate', { ...CANDIDATE, values });
    page.send('passwords:gone', { formId: 'f1' });
    expect(seen.map(([t]) => t)).toEqual(['submitted', 'signedIn']);
    expect(JSON.stringify(seen[0]![1])).not.toContain('hunter2');
    expect(seen[1]![1]).toMatchObject({ values });
  });

  it("a first step's username: an event for the assist, never from a private window, and only from the main frame", () => {
    const step = { formId: 'f1', signal: 'button', username: 'ada@example.com' };
    const open = setup();
    open.page.send('passwords:step', step);
    open.page.send('passwords:step', step, frame('https://example.com', 2, open.page.contents.mainFrame as unknown as Frame));
    expect(open.seen).toEqual([['firstStep', { contents: open.page.contents, origin: 'https://example.com', formId: 'f1', username: 'ada@example.com' }]]);
    const priv = setup({ isPrivate: true });
    priv.page.send('passwords:step', step);
    expect(priv.seen).toEqual([]);
  });

  it('a sign-in read from its form going, then a late 401 for it: failed, so the save card goes (review round 3 of #59)', () => {
    const { page, seen } = setup();
    page.send('passwords:candidate', { ...CANDIDATE, signal: 'button', values: { username: 'ada@example.com', password: 'hunter2' } });
    page.send('passwords:gone', { formId: 'f1' });
    page.send('passwords:hint', { formId: 'f1', status: 401 });
    expect(seen.map(([t]) => t)).toEqual(['submitted', 'signedIn', 'failed']);
    expect(seen[2]![1]).toMatchObject({ formId: 'f1', why: 'error-response' });
  });

  it("a private window's values are dropped as they arrive, and nothing is signed in", () => {
    const { page, seen } = setup({ isPrivate: true });
    page.send('passwords:candidate', { ...CANDIDATE, values: { username: 'ada@example.com', password: 'hunter2' } });
    page.send('passwords:gone', { formId: 'f1' });
    expect(seen.map(([t]) => t)).toEqual(['submitted']);
    expect(JSON.stringify(seen)).not.toContain('hunter2');
  });

  it('a navigation you started yourself forgets the form', () => {
    vi.useFakeTimers();
    try {
      const { page, seen } = setup();
      page.send('passwords:candidate', { ...CANDIDATE, signal: 'blur' });
      page.emitter.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, initiator: null });
      page.emitter.emit('did-navigate', {}, 'https://other.example/', 200);
      page.emitter.emit('did-stop-loading');
      vi.advanceTimersByTime(SETTLE_MS);
      expect(seen).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a page that floods main', () => {
  it('1,000 messages at once: only the burst gets through, and the rest are dropped without parsing', () => {
    const clock = { t: 0 };
    const { page, seen } = setup({ clock });
    for (let i = 0; i < 1000; i++) page.send('passwords:focus', FOCUS);
    expect(seen.length).toBe(MESSAGE_RATE.burst);
  });

  it('then the rate a second, whatever comes', () => {
    const clock = { t: 0 };
    const { page, seen } = setup({ clock });
    for (let ms = 0; ms < 5000; ms += 1) {
      clock.t = ms;
      page.send('passwords:blur', { formId: 'f1' });
    }
    // The burst, then about 20 a second for 5 s.
    expect(seen.length).toBeLessThanOrEqual(MESSAGE_RATE.burst + 5 * MESSAGE_RATE.perSecond);
    expect(seen.length).toBeGreaterThanOrEqual(5 * MESSAGE_RATE.perSecond);
  });

  it('a page that sends a little is never held back', () => {
    let t = 0;
    const bucket = tokenBucket(() => t);
    const passed = Array.from({ length: 50 }, () => ((t += 250), bucket.take())).filter(Boolean).length;
    expect(passed).toBe(50);
  });

  it('each page has its own bucket', () => {
    const one = setup();
    for (let i = 0; i < 100; i++) one.page.send('passwords:focus', FOCUS);
    const two = setup();
    two.page.send('passwords:focus', FOCUS);
    expect(two.seen.length).toBe(1);
  });
});

describe('other pages on a chord\'s session', () => {
  it('a page that isn\'t a tab gets nothing for its ask, and a tab attached after takes over', async () => {
    const { detector, session } = setup();
    const other = fakeContents(session);
    detector.attachOther(other.contents);
    expect(await other.invoke('passwords:agent')).toBeNull();
    detector.attachPage(other.contents);
    expect(await other.invoke('passwords:agent')).toBe('agent source');
    // Attached twice over: no second handler error.
    expect(() => detector.attachOther(other.contents)).not.toThrow();
  });
});

describe('the forms message fits the channel', () => {
  it('the most forms, each with the longest signatures, stay under the size limit', async () => {
    const { PASSWORDS_MAX_FORMS } = await import('@chord/core');
    const { PASSWORDS_MESSAGE_MAX } = await import('@chord/ipc');
    const sig = { type: 't'.repeat(20), id: 'i'.repeat(80), name: 'n'.repeat(80) };
    const forms = { forms: Array.from({ length: PASSWORDS_MAX_FORMS }, (_, i) => ({ formId: `f${100000 + i}`, kind: 'username-only', username: sig, password: sig, newPassword: sig })) };
    expect(JSON.stringify(forms).length).toBeLessThan(PASSWORDS_MESSAGE_MAX);
    expect(checkMessage('forms', forms)).not.toBeNull();
  });
});

describe('focus traffic and a sign-in\'s messages', () => {
  it('a page sending focus every frame can\'t crowd out the candidate, nor the forms that decide a sign-in', () => {
    vi.useFakeTimers();
    try {
      const clock = { t: 0 };
      const { page, seen } = setup({ clock });
      // A carousel scrolling: a focus a frame, for a second.
      for (let frame = 0; frame < 60; frame++) {
        clock.t = frame * 16;
        page.send('passwords:focus', { ...FOCUS, rect: { ...FOCUS.rect, y: frame } });
      }
      page.send('passwords:candidate', CANDIDATE);
      page.emitter.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, initiator: page.contents.mainFrame });
      page.emitter.emit('did-navigate', {}, 'https://example.com/again', 200);
      // The new page shows the same form: a failed sign-in, which must not read as a success.
      page.send('passwords:forms', { forms: [{ formId: 'f1', kind: 'sign-in', username: CANDIDATE.username, password: CANDIDATE.password, newPassword: null }] });
      page.emitter.emit('did-stop-loading');
      vi.advanceTimersByTime(SETTLE_MS);
      const types = seen.map(([t]) => t);
      expect(types).toContain('submitted');
      expect(types).toContain('failed');
      expect(types).not.toContain('signedIn');
    } finally {
      vi.useRealTimers();
    }
  });

  it('the blur that ends a focus main passed always passes, so main never believes a field still has focus', () => {
    const { page, seen } = setup();
    for (let i = 0; i < 50; i++) page.send('passwords:focus', FOCUS);
    page.send('passwords:blur', { formId: 'f1' });
    expect(seen.at(-1)![0]).toBe('blur');
    // A second blur with nothing focused gets no free pass: blurs alone can't flood.
    for (let i = 0; i < 50; i++) page.send('passwords:blur', { formId: 'f1' });
    expect(seen.filter(([t]) => t === 'blur').length).toBeLessThanOrEqual(1 + MESSAGE_RATE.burst);
  });

  it('a frame\'s messages, refused, take nothing from the page\'s buckets', () => {
    const { page, seen } = setup();
    for (let i = 0; i < 100; i++) page.send('passwords:focus', FOCUS, frame('https://ads.example', 3, frame('https://example.com')));
    page.send('passwords:focus', FOCUS);
    expect(seen.map(([t]) => t)).toEqual(['focus']);
  });

  it('a new document starts with full buckets', () => {
    const { page, seen } = setup();
    for (let i = 0; i < 100; i++) page.send('passwords:focus', FOCUS);
    page.emitter.emit('did-navigate', {}, 'https://example.com/next', 200);
    for (let i = 0; i < 100; i++) page.send('passwords:focus', FOCUS);
    expect(seen.length).toBe(2 * MESSAGE_RATE.burst);
  });
});

describe('navigations that never commit', () => {
  it("an aborted navigation's late failure doesn't undo the one that replaced it", () => {
    vi.useFakeTimers();
    try {
      const { page, seen } = setup();
      page.send('passwords:candidate', CANDIDATE);
      page.emitter.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, initiator: page.contents.mainFrame });
      page.emitter.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, initiator: page.contents.mainFrame });
      // The first one's ERR_ABORTED arrives late: ignored, the second is still under way.
      page.emitter.emit('did-fail-provisional-load', {}, -3, 'ERR_ABORTED', 'https://example.com/first', true);
      page.emitter.emit('did-navigate', {}, 'https://example.com/home', 200);
      page.emitter.emit('did-stop-loading');
      vi.advanceTimersByTime(SETTLE_MS);
      expect(seen.map(([t]) => t)).toEqual(['submitted', 'signedIn']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a navigation that fails, then the agent says the form stayed: failed', () => {
    const { page, seen } = setup();
    page.send('passwords:candidate', CANDIDATE);
    page.emitter.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, initiator: page.contents.mainFrame });
    page.emitter.emit('did-fail-provisional-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://nowhere.example/', true);
    page.send('passwords:still', { formId: 'f1' });
    expect(seen.map(([t]) => t)).toEqual(['submitted', 'failed']);
  });

  it('one aborted with nothing after it ends when loading stops', () => {
    const { page, seen } = setup();
    page.send('passwords:candidate', CANDIDATE);
    page.emitter.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, initiator: page.contents.mainFrame });
    page.emitter.emit('did-fail-provisional-load', {}, -3, 'ERR_ABORTED', 'https://example.com/file.zip', true);
    page.emitter.emit('did-stop-loading');
    page.send('passwords:gone', { formId: 'f1' });
    expect(seen.map(([t]) => t)).toEqual(['submitted', 'signedIn']);
  });
});

describe('a late window’s navigation, judged by the real tracker (review round 3 of #62)', () => {
  /** A sign-in read from its form going, then a navigation the page makes in its window. */
  function lateNavigation(clock: { t: number }) {
    const t = setup({ clock });
    const late: string[] = [];
    for (const type of ['lateJudged', 'lateUnjudged'] as const) t.detector.events.on(type, () => late.push(type));
    t.page.send('passwords:candidate', CANDIDATE);
    t.page.send('passwords:gone', { formId: 'f1' });
    t.page.emitter.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, initiator: t.page.contents.mainFrame });
    return { ...t, late };
  }

  it('judging() follows the tracker: on from the navigation, off once its new page settles, with lateJudged', () => {
    vi.useFakeTimers();
    try {
      const { detector, page, late } = lateNavigation({ t: 0 });
      expect(detector.judging(page.contents)).toBe(true);
      page.emitter.emit('did-navigate', {}, 'https://example.com/home', 200);
      page.emitter.emit('did-stop-loading');
      expect(detector.judging(page.contents)).toBe(true);
      vi.advanceTimersByTime(SETTLE_MS);
      expect(detector.judging(page.contents)).toBe(false);
      expect(late).toEqual(['lateJudged']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('…a new page that never settles: lateUnjudged at the cap, from the tracker’s own timer', () => {
    vi.useFakeTimers();
    try {
      const clock = { t: 0 };
      const { detector, page, late } = lateNavigation(clock);
      page.emitter.emit('did-navigate', {}, 'https://example.com/home', 200);
      clock.t = LATE_ERROR_MS + LATE_NAV_CAP_MS + 1;
      vi.advanceTimersByTime(LATE_ERROR_MS + LATE_NAV_CAP_MS + 1);
      expect(late).toEqual(['lateUnjudged']);
      expect(detector.judging(page.contents)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a frame sign-in’s address (#68)', () => {
  it('travels only at a submit signal, within its cap', () => {
    const url = 'https://example.com/login';
    expect(checkMessage('candidate', { ...CANDIDATE, frameUrl: url })).toEqual({ ...CANDIDATE, frameUrl: url });
    expect(checkMessage('candidate', { ...CANDIDATE, signal: 'blur', frameUrl: url })).toBeNull();
    expect(checkMessage('candidate', { ...CANDIDATE, frameUrl: `${url}?${'q'.repeat(2048)}` })).toBeNull();
    expect(checkMessage('candidate', { ...CANDIDATE, frameUrl: '' })).toBeNull();
  });

  it.each<[string, string, string | null]>([
    ['the sender’s origin, http(s)', 'https://example.com/login?next=1', 'https://example.com/login?next=1'],
    ['another origin', 'https://other.example/login', null],
    ['another scheme', 'ftp://example.com/login', null],
    ['a fragment left in', 'https://example.com/login#x', null],
    ['malformed', 'not a url', null],
  ])('main accepts %s: %s', (_name, frameUrl, want) => {
    expect(acceptedFrameUrl(frameUrl, 'https://example.com')).toBe(want);
  });

  it('finds every frame at the address, fragments aside (twins too), and none elsewhere', () => {
    const frames = [
      { id: 1, url: 'https://example.com/' },
      { id: 7, url: 'https://example.com/login' },
      { id: 8, url: 'https://example.com/login#top' },
      { id: 9, url: 'https://example.com/login?x' },
    ];
    expect(framesAt(frames, 'https://example.com/login')).toEqual([7, 8]);
    expect(framesAt(frames, 'https://example.com/gone')).toEqual([]);
  });
});

describe('a frame sign-in’s commits, through the detector (#68)', () => {
  const make = (frames: { id: number; url: string }[] | 'throws' = [{ id: 7, url: 'https://example.com/login' }]) => {
    const session = fakeSession();
    const frameOf = vi.fn((_p: number, routingId: number) => (routingId === 70 ? 7 : routingId === 90 ? 9 : undefined));
    const detector = createPasswordDetector({ preloadPath: '/p.cjs', agentPath: '/a.js', readAgent: async () => '', now: () => 0, frameOf, framesOf: () => {
        if (frames === 'throws') throw new Error('Render frame was disposed before WebFrameMain could be accessed');
        return frames;
      } });
    detector.attachSession('p1', session as unknown as Session, false);
    detector.setEnabled(true);
    const page = fakeContents(session);
    detector.attachPage(page.contents);
    const seen: string[] = [];
    for (const type of ['submitted', 'signedIn', 'failed'] as const) detector.events.on(type, (e: unknown) => seen.push(`${type}${type === 'failed' ? `:${(e as { why: string }).why}` : ''}`));
    const commit = (routingId: number, code: number, main = false) => page.emitter.emit('did-frame-navigate', {}, 'https://example.com/login', code, '', main, 1, routingId);
    return { page, seen, frameOf, commit };
  };
  const values = { username: 'ada@example.com', password: 'pw' };

  it('a 401 on the sign-in’s frame after gone takes it back', () => {
    const { page, seen, commit } = make();
    page.send('passwords:candidate', { ...CANDIDATE, values, frameUrl: 'https://example.com/login' });
    page.send('passwords:gone', { formId: 'f1' });
    commit(70, 401);
    expect(seen).toEqual(['submitted', 'signedIn', 'failed:error-response']);
  });

  it('another frame’s 401, the main frame’s, and a frame it can’t name: nothing', () => {
    const { page, seen, commit } = make();
    page.send('passwords:candidate', { ...CANDIDATE, values, frameUrl: 'https://example.com/login' });
    page.send('passwords:gone', { formId: 'f1' });
    commit(90, 401);
    commit(70, 401, true);
    commit(55, 401);
    expect(seen).toEqual(['submitted', 'signedIn']);
  });

  it('no frame at the address: judged as before', () => {
    const { page, seen, commit } = make([{ id: 3, url: 'https://example.com/other' }]);
    page.send('passwords:candidate', { ...CANDIDATE, values, frameUrl: 'https://example.com/login' });
    page.send('passwords:gone', { formId: 'f1' });
    commit(70, 401);
    expect(seen).toEqual(['submitted', 'signedIn']);
  });

  it('the frames can’t be read (one going as they are): the candidate goes on, judged as before', () => {
    const { page, seen, commit } = make('throws');
    page.send('passwords:candidate', { ...CANDIDATE, values, frameUrl: 'https://example.com/login' });
    page.send('passwords:gone', { formId: 'f1' });
    commit(70, 401);
    expect(seen).toEqual(['submitted', 'signedIn']);
  });

  it('a malformed or another origin’s address refuses the candidate', () => {
    const { page, seen } = make();
    page.send('passwords:candidate', { ...CANDIDATE, values, frameUrl: 'https://other.example/login' });
    page.send('passwords:candidate', { ...CANDIDATE, values, frameUrl: 'nonsense' });
    expect(seen).toEqual([]);
  });

  it('with no frames followed, a commit returns before naming its frame', () => {
    const { page, frameOf, commit } = make();
    commit(70, 401);
    page.send('passwords:candidate', { ...CANDIDATE, values });
    commit(70, 401);
    expect(frameOf).not.toHaveBeenCalled();
  });
});
