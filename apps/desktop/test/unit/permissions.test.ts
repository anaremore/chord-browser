/**
 * Site permissions (permissions.ts) for an outside agent's tab (S18, security
 * review): only the harmless ones, with no prompt and none of the answers you
 * saved for the site; your own tab on the same site still gets them.
 */
import { emptyState, type State } from '@chord/core';
import type { Session, WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { PermissionBroker } from '../../src/main/permissions';

/** #939: pages Chord is closing now (control/leased-close.ts). */
const goingNow = new Set<unknown>();
vi.mock('../../src/main/control/leased-close', () => ({ pageGoing: (contents: unknown) => goingNow.has(contents) }));

type RequestHandler = (contents: WebContents, permission: string, callback: (granted: boolean) => void, details: Record<string, unknown>) => void;
type CheckHandler = (contents: WebContents | null, permission: string, origin: string, details: Record<string, unknown>) => boolean;

function setup() {
  const state: State = emptyState();
  // You allowed meet.test everything it asks for.
  state.sitePermissions = { 'https://meet.test': { camera: 'allow', microphone: 'allow', location: 'allow', notifications: 'allow', 'clipboard-read': 'allow' } };
  const broker = new PermissionBroker();
  const pages = { mine: { id: 'mine', isDestroyed: () => false, forcefullyCrashRenderer: vi.fn() }, agent: { id: 'agent', isDestroyed: () => false, forcefullyCrashRenderer: vi.fn() } };
  const onChange = vi.fn();
  broker.connect({ state: () => state, dispatch: vi.fn(), nodeFor: (c) => (c as unknown as { id: string }).id as never, onChange, agentTab: (nodeId) => nodeId === 'agent' });
  let request!: RequestHandler;
  let check!: CheckHandler;
  broker.attach({ setPermissionRequestHandler: (h: RequestHandler) => (request = h), setPermissionCheckHandler: (h: CheckHandler) => (check = h) } as unknown as Session);
  const ask = (page: keyof typeof pages, permission: string) => {
    let granted: boolean | 'unanswered' = 'unanswered';
    request(pages[page] as unknown as WebContents, permission, (g) => (granted = g), { requestingUrl: 'https://meet.test/room' });
    return granted;
  };
  const has = (page: keyof typeof pages, permission: string) => check(pages[page] as unknown as WebContents, permission, 'https://meet.test', {});
  return { broker, ask, has, onChange, pages };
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
