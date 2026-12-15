/**
 * Site permissions (permissions.ts) for an outside agent's tab (S18, security
 * review): only the harmless ones, with no prompt and none of the answers you
 * saved for the site; your own tab on the same site still gets them.
 */
import { emptyState, type State } from '@chord/core';
import type { Session, WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { PermissionBroker } from '../../src/main/permissions';
import { sitePermissionMenuItems } from '../../src/main/context-menu';
import { mayOpenPopup, watchGestures, WINDOW_MANAGEMENT_POPUPS_PER_GESTURE } from '../../src/main/popup-cap';

/** #939: pages Chord is closing now (control/leased-close.ts). */
const goingNow = new Set<unknown>();
vi.mock('../../src/main/control/leased-close', () => ({ pageGoing: (contents: unknown) => goingNow.has(contents) }));
const catchingNow = new Set<unknown>();
const noted: Array<[unknown, string, string]> = [];
vi.mock('../../src/main/control/user-watch', () => ({
  userTabCatching: (contents: unknown) => catchingNow.has(contents),
  noteUserTab: (contents: unknown, kind: string, detail: string) => noted.push([contents, kind, detail]),
}));

type RequestHandler = (contents: WebContents, permission: string, callback: (granted: boolean) => void, details: Record<string, unknown>) => void;
type CheckHandler = (contents: WebContents | null, permission: string, origin: string, details: Record<string, unknown>) => boolean;

function setup() {
  const state: State = emptyState();
  // You allowed meet.test everything it asks for.
  state.sitePermissions = {
    'https://meet.test': { camera: 'allow', microphone: 'allow', location: 'allow', notifications: 'allow', 'clipboard-read': 'allow', 'window-management': 'allow' },
  };
  const broker = new PermissionBroker();
  const ses = {} as Session;
  const pages = {
    mine: { id: 'mine', session: ses, getURL: () => 'https://meet.test/room', isDestroyed: () => false, forcefullyCrashRenderer: vi.fn() },
    agent: { id: 'agent', session: ses, getURL: () => 'https://meet.test/room', isDestroyed: () => false, forcefullyCrashRenderer: vi.fn() },
    mini: { id: undefined, session: ses, getURL: () => 'https://meet.test/room', isDestroyed: () => false, forcefullyCrashRenderer: vi.fn() },
  };
  const onChange = vi.fn();
  const dispatch = vi.fn();
  broker.connect({ state: () => state, dispatch, nodeFor: (c) => (c as unknown as { id?: string }).id as never, onChange, agentTab: (nodeId) => nodeId === 'agent' });
  let request!: RequestHandler;
  let check!: CheckHandler;
  Object.assign(ses, { setPermissionRequestHandler: (h: RequestHandler) => (request = h), setPermissionCheckHandler: (h: CheckHandler) => (check = h) });
  broker.attach(ses);
  const ask = (page: keyof typeof pages, permission: string, url = 'https://meet.test/room') => {
    let granted: boolean | 'unanswered' = 'unanswered';
    request(pages[page] as unknown as WebContents, permission, (g) => (granted = g), { requestingUrl: url });
    return granted;
  };
  const has = (page: keyof typeof pages, permission: string, origin = 'https://meet.test') => check(pages[page] as unknown as WebContents, permission, origin, {});
  return { broker, ask, has, onChange, dispatch, pages, state, ses };
}

describe('an outside agent’s tab asks for a permission', () => {
  it('display-capture for your tab with no picker asked inside the grant (a desktop source another way): your page is stopped (display-capture.ts)', () => {
    const t = setup();
    expect(t.ask('mine', 'display-capture')).toBe(true);
    expect(t.pages.mine.forcefullyCrashRenderer).toHaveBeenCalledTimes(1);
    expect(t.ask('agent', 'display-capture')).toBe(false);
    expect(t.pages.agent.forcefullyCrashRenderer).not.toHaveBeenCalled();
  });

  // [permission, what the agent's tab gets, what yours gets (by your saved answer)]
  const table: [string, boolean, boolean][] = [
    ['media', false, true],
    ['geolocation', false, true],
    ['notifications', false, true],
    ['clipboard-read', false, true],
    ['window-management', false, true],
    ['display-capture', false, true],
    ['midi', false, false],
    ['fullscreen', true, true],
    // With no gesture: refused, yours too, as in Chrome (#637).
    ['automatic-fullscreen', false, false],
    ['pointerLock', true, true],
    // A frame from another site's own cookies: refused, yours too, never asked (#640).
    ['storage-access', false, false],
  ];
  it.each(table)('%s: the agent’s tab %s, yours %s, and the agent’s never prompts', (permission, agent, mine) => {
    const t = setup();
    expect(t.ask('agent', permission)).toBe(agent);
    expect(t.has('agent', permission)).toBe(agent);
    expect(t.broker.promptFor('agent' as never)).toBeNull();
    expect(t.onChange).not.toHaveBeenCalled();
    expect(t.ask('mine', permission)).toBe(mine);
    expect(t.has('mine', permission)).toBe(mine);
  });
});

describe('a page Chord is closing (#939)', () => {
  it('is given nothing it asks for, nor said to have it; the control: the same page, not going, is', () => {
    const t = setup();
    expect(t.ask('mine', 'media')).toBe(true);
    expect(t.has('mine', 'media')).toBe(true);
    goingNow.add(t.pages.mine);
    try {
      expect(t.ask('mine', 'media')).toBe(false);
      expect(t.has('mine', 'media')).toBe(false);
    } finally {
      goingNow.clear();
    }
  });
});

describe('window-management permission and mini windows', () => {
  it('honors remembered answers in mini windows and popups without prompting on unknown origins', () => {
    const t = setup();
    expect(t.ask('mini', 'window-management')).toBe(true);
    expect(t.has('mini', 'window-management')).toBe(true);
    // Unremembered origin in a mini window: denied without queuing a prompt.
    expect(t.ask('mini', 'window-management', 'https://other.test/app')).toBe(false);
    expect(t.onChange).not.toHaveBeenCalled();
    // Private window scope never inherits saved answers.
    let privReq!: RequestHandler;
    const privSes = { setPermissionRequestHandler: (h: RequestHandler) => (privReq = h), setPermissionCheckHandler: () => false } as unknown as Session;
    t.broker.attach(privSes, 'private-1');
    let granted: boolean | 'unanswered' = 'unanswered';
    const privMini = { id: undefined, session: privSes, getURL: () => 'https://meet.test/room', isDestroyed: () => false } as unknown as WebContents;
    privReq(privMini, 'window-management', (g) => (granted = g), { requestingUrl: 'https://meet.test/room' });
    expect(granted).toBe(false);
    expect(t.broker.isAllowed(privMini, 'window-management')).toBe(false);
  });

  it('refuses window-management while the assistant is acting in your tab', () => {
    const t = setup();
    catchingNow.add(t.pages.mine);
    noted.length = 0;
    try {
      expect(t.ask('mine', 'window-management')).toBe(false);
      expect(t.has('mine', 'window-management')).toBe(false);
      expect(t.broker.isAllowed(t.pages.mine as unknown as WebContents, 'window-management')).toBe(false);
      expect(noted).toEqual([[t.pages.mine, 'asked', 'manage windows across your screens']]);
    } finally {
      catchingNow.clear();
      noted.length = 0;
    }
  });

  it('reports isAllowed accurately for allowed, unknown, agent, and unattached pages', () => {
    const t = setup();
    expect(t.broker.isAllowed(t.pages.mine as unknown as WebContents, 'window-management')).toBe(true);
    expect(t.broker.isAllowed(t.pages.mini as unknown as WebContents, 'window-management')).toBe(true);
    expect(t.broker.isAllowed(t.pages.agent as unknown as WebContents, 'window-management')).toBe(false);
    const unattached = { session: {} as Session, getURL: () => 'https://meet.test/room', isDestroyed: () => false } as unknown as WebContents;
    expect(t.broker.isAllowed(unattached, 'window-management')).toBe(false);
  });

  it('lets a single click open up to WINDOW_MANAGEMENT_POPUPS_PER_GESTURE popups without raising the background cap', () => {
    const listeners: Record<string, ((...args: unknown[]) => void)[]> = {};
    const page = { on: (ev: string, fn: (...args: unknown[]) => void) => (listeners[ev] ??= []).push(fn) } as unknown as WebContents;
    watchGestures(page);
    const root = {};
    const refused = vi.fn();
    // Trigger one real click gesture.
    for (const fn of listeners['input-event'] ?? []) fn({}, { type: 'mouseDown' });
    const now = Date.now();
    for (let i = 0; i < WINDOW_MANAGEMENT_POPUPS_PER_GESTURE; i++) {
      expect(mayOpenPopup(page, root, refused, now, WINDOW_MANAGEMENT_POPUPS_PER_GESTURE)).toBe(true);
    }
    // Past the gesture allowance, only the 3-per-10s background cap remains.
    expect(mayOpenPopup(page, root, refused, now, WINDOW_MANAGEMENT_POPUPS_PER_GESTURE)).toBe(true);
    expect(mayOpenPopup(page, root, refused, now, WINDOW_MANAGEMENT_POPUPS_PER_GESTURE)).toBe(true);
    expect(mayOpenPopup(page, root, refused, now, WINDOW_MANAGEMENT_POPUPS_PER_GESTURE)).toBe(true);
    expect(mayOpenPopup(page, root, refused, now, WINDOW_MANAGEMENT_POPUPS_PER_GESTURE)).toBe(false);
    expect(refused).toHaveBeenCalledTimes(1);
  });

  it('pre-grants and clears decisions per scope via setDecision and sitePermissionMenuItems', () => {
    const t = setup();
    expect(t.broker.decisionsFor(null, 'https://meet.test/room')?.decisions['window-management']).toBe('allow');
    expect(t.broker.decisionsFor(null, 'chord://archive')).toBeNull();

    // Normal scope dispatches permission.set to the store.
    t.broker.setDecision(null, 'https://charts.test', 'window-management', 'allow');
    expect(t.dispatch).toHaveBeenCalledWith({ t: 'permission.set', origin: 'https://charts.test', permissions: ['window-management'], decision: 'allow' });

    // Private scope keeps answers in memory and never dispatches to the store.
    t.dispatch.mockClear();
    t.broker.setDecision('private-1', 'https://charts.test', 'window-management', 'allow');
    expect(t.dispatch).not.toHaveBeenCalled();
    expect(t.broker.decisionsFor('private-1', 'https://charts.test/app')?.decisions['window-management']).toBe('allow');
    t.broker.forgetScope('private-1');
    expect(t.broker.decisionsFor('private-1', 'https://charts.test/app')?.decisions['window-management']).toBeUndefined();

    // Menu items toggle allow <-> null and wire Site settings.
    const calls: Array<[string, string | null]> = [];
    const openSettings = vi.fn();
    const items = sitePermissionMenuItems('https://charts.test', { 'window-management': 'allow' }, (p, d) => calls.push([p, d]), openSettings);
    const wm = items.find((i) => i.label === 'Window management');
    const notif = items.find((i) => i.label === 'Notifications');
    const settings = items.find((i) => i.label === 'Site settings…');
    expect(wm?.checked).toBe(true);
    expect(notif?.checked).toBe(false);
    (wm?.click as (() => void) | undefined)?.();
    (notif?.click as (() => void) | undefined)?.();
    (settings?.click as (() => void) | undefined)?.();
    expect(calls).toEqual([
      ['window-management', null],
      ['notifications', 'allow'],
    ]);
    expect(openSettings).toHaveBeenCalledTimes(1);
  });
});
