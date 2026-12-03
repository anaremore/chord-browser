/**
 * #549: a key Chord takes for itself (a reserved shortcut, Stop's Ctrl+. / ⌘. above all) is never your input in a page.
 * A tab's two listeners, as browser.ts wires them: the reserved-key router (attachShortcuts, which runs Stop) and your
 * hands (watchYourHands, which the assistant reads as `userUsedTab`: the lease ends as yours). Here they're wired to the
 * real lease (control/user-watch.ts) the way the assistant's paths reach it: Stop ends its own lease (`endUserLease`
 * with its owner), your hands end it as yours (no owner). On main, Stop's key went down both paths: the page's copy was
 * never put back, and the chat said you used the tab.
 */
import { EventEmitter } from 'node:events';
import { findShortcut } from '@chord/core';
import type { WebContents } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => {
  const any: object = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : any), apply: () => any, construct: () => any });
  return new Proxy({} as Record<string | symbol, unknown>, { get: (_t, k) => (k === 'then' ? undefined : any), has: () => true });
});
const watch = await import('../../src/main/control/user-watch');
// #610's lease begins only with the tab's reach group known (fail closed): here no other page is in it.
const { reachReady, setReachGroup } = await import('../../src/main/control/reach');
setReachGroup(() => []);
// Its site list loaded before any lease (the service workers' hold reads it: an unread one fails closed).
await reachReady();
const { attachShortcuts, reservedShortcut, watchYourHands } = await import('../../src/main/keyboard');
const { setShortcutOverrides } = await import('../../src/main/shortcut-overrides');

afterEach(() => {
  setShortcutOverrides({});
  vi.useRealTimers();
});

const mac = process.platform === 'darwin';
/** A key as Electron's before-input-event gives it, with Mod as this platform's. */
const key = (k: string, code: string, mods: { mod?: boolean; shift?: boolean; alt?: boolean } = {}) => ({
  type: 'keyDown',
  key: k,
  code,
  control: !mac && !!mods.mod,
  meta: mac && !!mods.mod,
  shift: !!mods.shift,
  alt: !!mods.alt,
});
const STOP = key('.', 'Period', { mod: true });
const NEW_TAB = key('t', 'KeyT', { mod: true });

/** A tab of yours whose debugger answers at once (as user-watch-2b.sim.test.ts' tab). */
function tab() {
  const debug = new EventEmitter();
  // Its one frame, as #610's reach reads a page's sites.
  const frame = { origin: 'https://game.example', processId: 1, url: 'https://game.example/table' };
  const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false, getURL: () => 'https://game.example/table', debugger: debug, mainFrame: Object.assign(frame, { framesInSubtree: [frame] }) }) as unknown as WebContents;
  let attached = false;
  Object.assign(debug, {
    isAttached: () => attached,
    attach: () => void (attached = true),
    detach: () => void (attached = false),
    // As Chromium answers what the lease asks (#610/#618: the page's own target, the lease's session on it, and the
    // service workers' lists, which come after ServiceWorker.enable's answer).
    sendCommand: async (method: string) => {
      if (method === 'Target.getTargetInfo') return { targetInfo: { targetId: 'the-page', type: 'page', browserContextId: 'ctx' } };
      if (method === 'Target.attachToTarget') return { sessionId: 'p1' };
      if (method === 'ServiceWorker.enable')
        queueMicrotask(() => void (debug.emit('message', {}, 'ServiceWorker.workerRegistrationUpdated', { registrations: [] }), debug.emit('message', {}, 'ServiceWorker.workerVersionUpdated', { versions: [] })));
      return {};
    },
  });
  return contents;
}

/** The tab, a lease of chat:1's on it, the page's copy made during it, and its two listeners wired as browser.ts does. */
async function acting() {
  vi.useFakeTimers();
  const contents = tab();
  let clip = 'yours';
  const deps = {
    siteOf: (u: string) => new URL(u).origin,
    siteOfPage: (u: string) => new URL(u).hostname,
    ask: async () => 'once' as const,
    note: () => undefined,
    askDownload: async () => false,
    clipboard: { snapshot: async () => clip, same: async (s: unknown) => s === clip, restore: async (s: unknown) => ((clip = s as string), true) },
  };
  const action = await watch.beginUserAction(contents, 'chat:1', deps as never);
  expect(action.begun).toBe('on');
  clip = 'page';
  watch.userTabCopied(contents);
  await vi.advanceTimersByTimeAsync(60);
  const ran: string[] = [];
  const hands: string[] = [];
  // Order as browser.ts attaches them: the shortcuts first, then your hands.
  attachShortcuts(contents, {
    // As browser.ts' runAction: true only when the action ran (round 1 of #557, Fable's N3: a stub that always said true
    // hid B1). Here tab.moveDown's key stands in for one whose action declines (#643: since #573 every reserved key has
    // an action in Chord; the row is about a handler that says no), so its key goes on to the page.
    run: (action) => {
      ran.push(action);
      // The assistant's Stop: its own lease ends, with its owner (endActing).
      if (action === 'agents.stopAll') watch.endUserLease(contents, 'chat:1');
      return action !== 'tab.moveDown';
    },
    onControlUp: () => undefined,
  });
  // The assistant's userUsedTab: the lease ends as yours.
  watchYourHands(contents, (why) => {
    hands.push(why);
    watch.endUserLease(contents);
  });
  const press = async (input: ReturnType<typeof key>) => {
    (contents as unknown as EventEmitter).emit('before-input-event', { preventDefault: () => undefined }, input);
    await vi.advanceTimersByTimeAsync(10_000);
  };
  return { contents, ran, hands, press, clip: () => clip, end: action.end };
}

describe('A key Chord takes for itself is never your input in a page (#549)', () => {
  it('your hands watched before the router (a wiring mistake): said loudly; after it, nothing said (#643, Fable’s N1)', () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      watchYourHands(new EventEmitter() as unknown as WebContents, () => undefined);
      expect(said).toHaveBeenCalledTimes(1);
      const routed = new EventEmitter() as unknown as WebContents;
      attachShortcuts(routed, { run: () => false, onControlUp: () => undefined });
      watchYourHands(routed, () => undefined);
      expect(said).toHaveBeenCalledTimes(1);
    } finally {
      said.mockRestore();
    }
  });

  it('a key held down, or Escape, is your hands there, but asks for nothing (#712: a link to another program)', () => {
    const contents = new EventEmitter() as unknown as WebContents;
    attachShortcuts(contents, { run: () => false, onControlUp: () => undefined });
    const heard: boolean[] = [];
    watchYourHands(contents, (_why, asks) => heard.push(asks));
    const event = { preventDefault: () => undefined };
    for (const input of [key('a', 'KeyA'), { ...key('a', 'KeyA'), isAutoRepeat: true }, key('Escape', 'Escape')]) (contents as unknown as EventEmitter).emit('before-input-event', event, input);
    (contents as unknown as EventEmitter).emit('before-mouse-event', event, { type: 'mouseDown', button: 'left' });
    expect(heard).toEqual([true, false, false, true]);
  });

  it('the keys are the reserved ones, your changes from Settings included', () => {
    expect(reservedShortcut(STOP)?.id).toBe('agents.stopAll');
    expect(reservedShortcut(key('a', 'KeyA'))).toBeUndefined();
    expect(findShortcut(STOP, process.platform as never, 'reserved')?.id).toBe('agents.stopAll');
  });

  it('Stop’s key while the assistant acts: Stop runs, the lease ends as Stop’s, and the page’s copy is put back; it isn’t your input', async () => {
    const t = await acting();
    await t.press(STOP);
    expect(t.ran).toEqual(['agents.stopAll']);
    expect(t.hands).toEqual([]);
    expect(watch.userLeaseOwner(t.contents)).toBeNull();
    expect(t.clip()).toBe('yours');
  });

  it('another reserved key (a new tab) while it acts: not your input, and the lease is still the chat’s', async () => {
    const t = await acting();
    await t.press({ ...NEW_TAB });
    expect(t.ran).toEqual(['tab.new']);
    expect(t.hands).toEqual([]);
    expect(watch.userLeaseOwner(t.contents)).toBe('chat:1');
    t.end();
  });

  it('a reserved key whose action declines (the handler says no, so the page gets it) is your input (round 1 of #557, B1; #643)', async () => {
    const t = await acting();
    await t.press(mac ? key('ArrowDown', 'ArrowDown', { mod: true, shift: true, alt: true }) : key('PageDown', 'PageDown', { mod: true, shift: true }));
    expect(t.ran).toEqual(['tab.moveDown']);
    expect(t.hands.length).toBe(1);
    expect(watch.userLeaseOwner(t.contents)).toBeNull();
  });

  it('a key of yours (a letter) is still your input: the lease ends as yours, and what’s on the clipboard stays yours', async () => {
    const t = await acting();
    await t.press(key('a', 'KeyA'));
    expect(t.ran).toEqual([]);
    expect(t.hands).toEqual(['a key: KeyA']);
    expect(watch.userLeaseOwner(t.contents)).toBeNull();
    expect(t.clip()).toBe('page');
  });

  it('Stop moved to another key in Settings: that key is Chord’s, and Ctrl+. (⌘.) is the page’s again, so your input', async () => {
    setShortcutOverrides({ 'agents.stopAll': ['Mod+Shift+S'] });
    const t = await acting();
    await t.press(STOP);
    expect(t.ran).toEqual([]);
    expect(t.hands.length).toBe(1);
    const u = await acting();
    await u.press(key('S', 'KeyS', { mod: true, shift: true }));
    expect(u.ran).toEqual(['agents.stopAll']);
    expect(u.hands).toEqual([]);
    expect(u.clip()).toBe('yours');
  });
});
