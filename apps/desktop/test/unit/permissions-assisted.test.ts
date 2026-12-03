/**
 * Permissions while the assistant's click is setting things off in a tab of yours (S18 M2e-2b, A6; Neon's S4 on #150):
 * the clipboard refused (both the request and the check), and another program (`openExternal`: mailto:, an app's
 * link) never opened, each said in the chat. The same tab, with no lease, is as it always was.
 */
import { emptyState, type State } from '@chord/core';
import type { Session, WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';

const lease = vi.hoisted(() => ({ on: false, notes: [] as string[] }));
vi.mock('../../src/main/control/user-watch', () => ({
  userTabCatching: () => lease.on,
  noteUserTab: (_c: unknown, what: string, detail: string) => void lease.notes.push(`${what}: ${detail}`),
}));
const { PermissionBroker } = await import('../../src/main/permissions');

type RequestHandler = (contents: WebContents, permission: string, callback: (granted: boolean) => void, details: Record<string, unknown>) => void;
type CheckHandler = (contents: WebContents | null, permission: string, origin: string, details: Record<string, unknown>) => boolean;

function setup() {
  const state: State = emptyState();
  // You allowed the site the clipboard.
  state.sitePermissions = { 'https://shop.example': { 'clipboard-read': 'allow' } };
  const broker = new PermissionBroker();
  const programAsked = vi.fn();
  let request!: RequestHandler;
  let check!: CheckHandler;
  broker.attach({ setPermissionRequestHandler: (h: RequestHandler) => (request = h), setPermissionCheckHandler: (h: CheckHandler) => (check = h) } as unknown as Session);
  broker.connect({ state: () => state, dispatch: vi.fn(), nodeFor: () => 'n1', isAgent: () => false, onChange: vi.fn(), programAsked } as never);
  const page = {} as WebContents;
  const ask = (permission: string, details: Record<string, unknown> = {}) => {
    let granted: boolean | null = null;
    request(page, permission, (g) => (granted = g), { requestingUrl: 'https://shop.example/', ...details });
    return granted;
  };
  const has = (permission: string) => check(page, permission, 'https://shop.example', {});
  return { ask, has, page, programAsked };
}

describe('Permissions while the assistant’s click sets things off (S18 M2e-2b)', () => {
  it('the clipboard and another program: refused and said during the lease; as ever without one', () => {
    lease.on = true;
    lease.notes.length = 0;
    const t = setup();
    expect(t.ask('clipboard-sanitized-write')).toBe(false);
    expect(t.ask('clipboard-read')).toBe(false);
    expect(t.has('clipboard-read')).toBe(false);
    expect(t.ask('openExternal', { externalURL: 'mailto:ada@example.com' })).toBe(false);
    expect(lease.notes).toEqual(['clipboard: clipboard-sanitized-write', 'clipboard: clipboard-read', 'external: mailto:ada@example.com']);
    // #374: a long address, whole: judged by its site before it's cut (Neon's SF1).
    const long = `https://${'a'.repeat(150)}.private.test/`;
    lease.notes.length = 0;
    t.ask('openExternal', { externalURL: long });
    expect(lease.notes).toEqual([`external: ${long}`]);
    lease.on = false;
    const u = setup();
    expect(u.ask('clipboard-sanitized-write')).toBe(true);
    expect(u.has('clipboard-read')).toBe(true);
  });

  it('#624 (Fable’s review): fullscreen with no gesture, the pointer locked, the screen shared: refused and said during the lease, both the request and the check; as ever without one', () => {
    lease.on = true;
    lease.notes.length = 0;
    const t = setup();
    for (const permission of ['fullscreen', 'automatic-fullscreen', 'pointerLock', 'display-capture']) {
      expect(t.ask(permission), permission).toBe(false);
      expect(t.has(permission), permission).toBe(false);
    }
    // Fullscreen the assistant's own click set off (its activation) too (Opus's S1).
    expect(lease.notes).toEqual(['asked: go fullscreen', 'asked: go fullscreen', 'asked: lock the pointer', 'asked: share your screen']);
    lease.on = false;
    const u = setup();
    expect(u.ask('fullscreen')).toBe(true);
    // Fullscreen with no gesture: refused always since #637 (main), lease or not.
    expect(u.ask('automatic-fullscreen')).toBe(false);
    expect(u.ask('pointerLock')).toBe(true);
    expect(u.has('display-capture')).toBe(true);
  });

  it('another program, with no lease: always no, at once, and told to who asks the person (#712)', () => {
    lease.on = false;
    const t = setup();
    expect(t.ask('openExternal', { externalURL: 'zoommtg:x' })).toBe(false);
    expect(t.ask('openExternal')).toBe(false);
    expect(t.has('openExternal')).toBe(false);
    expect(t.programAsked.mock.calls).toEqual([[t.page, 'zoommtg:x'], [t.page, '']]);
    lease.on = true;
    t.ask('openExternal', { externalURL: 'zoommtg:x' });
    expect(t.programAsked).toHaveBeenCalledTimes(2);
  });
});
