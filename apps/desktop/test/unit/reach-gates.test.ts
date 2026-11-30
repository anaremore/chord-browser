/**
 * #607: the three gates that keep a lease's group apart while the assistant acts (control/user-watch.ts:
 * userTabReachOpen, userTabReachNavigation, userTabReachMember) fail closed when what they'd decide by can't be had: no
 * site list (it didn't load), no group (tabs.ts never handed one in), a page's frames that can't be read. One row per
 * branch, each beside the control it differs from (#610 r2: both reviewers' rows 4).
 */
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({}));

afterEach(() => {
  vi.doUnmock('@chord/core/password-sites');
  vi.resetModules();
});

/** A page: one frame of `origin`, in its own process. */
function page(origin: string, processId: number) {
  const frame = { origin, processId, url: `${origin}/` };
  return { isDestroyed: () => false, getURL: () => frame.url, mainFrame: Object.assign(frame, { framesInSubtree: [frame] }) };
}
const unreadable = (p: ReturnType<typeof page>) => Object.defineProperty(p.mainFrame, 'framesInSubtree', { get: () => { throw new Error('gone'); } });

/** A tab of yours on game.example with a debugger anyone can attach, answering every command. */
function yourTab() {
  const debug = new EventEmitter();
  let attached = false;
  let n = 0;
  Object.assign(debug, {
    isAttached: () => attached,
    attach: () => void (attached = true),
    detach: () => void (attached = false),
    sendCommand: async (method: string) => {
      if (method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: `s${++n}` };
      if (method === 'Target.getTargetInfo') return { targetInfo: { targetId: 'the-page', type: 'page', browserContextId: 'ctx' } };
      if (method === 'Target.attachToTarget') return { sessionId: `p${++n}` };
      if (method === 'ServiceWorker.enable') queueMicrotask(() => void (debug.emit('message', {}, 'ServiceWorker.workerRegistrationUpdated', { registrations: [] }), debug.emit('message', {}, 'ServiceWorker.workerVersionUpdated', { versions: [] })));
      return {};
    },
  });
  return Object.assign(new EventEmitter(), page('https://game.example', 1), { debugger: debug });
}

type Case = {
  /** What's missing: the site list, the group, or a page's frames. */
  missing: 'sites' | 'group' | 'acted frames' | 'member frames' | 'initiator';
  gate: 'open' | 'open (yours)' | 'navigation' | 'member';
  /** The address the gate is asked about: never a site the other side has, so only the missing piece refuses it. */
  url: string;
  /** Asked of a page in no group (a stranger), not the member. */
  stranger?: boolean;
};

/**
 * A lease on the tab, a member of another site (code.example) in its group, and the gate asked; `missing` taken away,
 * or not (the control). Fresh modules each time: reach.ts' site list and group are module state.
 */
async function ask({ missing, gate, url, stranger }: Case, take: boolean): Promise<boolean> {
  vi.resetModules();
  if (take && missing === 'sites') vi.doMock('@chord/core/password-sites', () => Promise.reject(new Error('not loaded')));
  const reach = await import('../../src/main/control/reach');
  const watch = await import('../../src/main/control/user-watch');
  const acted = yourTab();
  const member = page('https://code.example', 2);
  const a = acted as unknown as WebContents;
  const from = (stranger ? page('https://other.example', 3) : member) as unknown as WebContents;
  const m = member as unknown as WebContents;
  // The group only once the lease is on (the begin refuses with no group: its own row, reach.test).
  reach.setReachGroup(() => []);
  const deps = { siteOf: (u: string) => new URL(u).origin, ask: async () => 'deny' as const, note: () => undefined, askDownload: async () => false, siteOfPage: (u: string) => new URL(u).hostname };
  expect((await watch.beginUserAction(a, 'chat:1', deps)).begun).toBe('on');
  try {
    if (!(take && missing === 'group')) reach.setReachGroup((c) => (c === a ? [m] : c === m ? [a] : []) as WebContents[]);
    else reach.setReachGroup(null as never);
    if (take && missing === 'acted frames') unreadable(acted);
    if (take && missing === 'member frames') unreadable(member);
    // An about: address by the origin it will have (#610 r3, (e)): a third site's initiator's, or none to be read.
    const as = reach.reachAddress(url, take && missing === 'initiator' ? null : { origin: 'https://elsewhere.example' });
    if (gate === 'open') return watch.userTabReachOpen(from, url);
    if (gate === 'open (yours)') return watch.userTabReachOpen(from, url, true);
    if (gate === 'navigation') return watch.userTabReachNavigation(a, url, as);
    return watch.userTabReachMember(from, url, as);
  } finally {
    watch.endUserLease(a);
  }
}

describe('The group’s gates fail closed (#607; #610 r2)', () => {
  const cases: Case[] = [
    // userTabReachOpen: a window the member opens after your own click there opens, unless it's to the acted tab's
    // site; with no site list (its site unknown) or the acted tab unreadable, never.
    { missing: 'sites', gate: 'open (yours)', url: 'https://elsewhere.example/w' },
    { missing: 'acted frames', gate: 'open (yours)', url: 'https://elsewhere.example/w' },
    // userTabReachNavigation: the acted tab's frame going to a third site goes; with no site list, no group, or the
    // member unreadable, refused.
    { missing: 'sites', gate: 'navigation', url: 'https://elsewhere.example/n' },
    { missing: 'group', gate: 'navigation', url: 'https://elsewhere.example/n' },
    { missing: 'member frames', gate: 'navigation', url: 'https://elsewhere.example/n' },
    // userTabReachMember: the member going to a third site goes; with no site list, or the acted tab unreadable,
    // refused. With no group, it's asked against every lease on: into the acted tab's site, refused.
    { missing: 'sites', gate: 'member', url: 'https://elsewhere.example/m' },
    { missing: 'acted frames', gate: 'member', url: 'https://elsewhere.example/m' },
    // With no group, every lease on counts as the asking page's group: a page of no group opening a window, or going
    // into the acted tab's site, is refused; with a group known, it's no business of the lease's.
    { missing: 'group', gate: 'open', url: 'https://elsewhere.example/w', stranger: true },
    { missing: 'group', gate: 'member', url: 'https://www.game.example/m', stranger: true },
    // An about: address whose initiator can't be read (it went first): its origin unknown, as any site's (#610 r3).
    { missing: 'initiator', gate: 'navigation', url: 'about:blank' },
    { missing: 'initiator', gate: 'member', url: 'about:blank#x' },
  ];
  // A blob: address by the site inside it (#610 r4, Opus's N2 = Fable's S1): the member into the acted tab's site, the
  // acted tab's frame into the member's, each refused; a third site's blob: goes (nothing missing: the plain gate).
  it.each([
    ['member', 'blob:https://www.game.example/5d1c', true],
    ['member', 'blob:https://elsewhere.example/5d1c', false],
    ['navigation', 'blob:https://code.example/5d1c', true],
    ['navigation', 'blob:https://elsewhere.example/5d1c', false],
  ] as const)('the %s gate asked of %s: refused %s', async (gate, url, refused) => {
    expect(await ask({ missing: 'sites', gate, url }, false)).toBe(refused);
  });

  it.each(cases)('$gate with no $missing (a stranger asking: $stranger): refused; with it, let through', async (c) => {
    expect(await ask(c, false), 'the control').toBe(false);
    expect(await ask(c, true), `no ${c.missing}`).toBe(true);
  });
});
