/**
 * The assistant service's side of acting (S18 M2e-2a; the reviews of #147): the message's tab only when acting is on,
 * your hands ending any lease whatever the chat is doing, Stop letting tails go, the message's tab leaving the screen,
 * every way a chat ends, and only its own bars cleared.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ACT_REFUSALS, CONTROL_REFUSALS, emptyState, nodeOf, splitOf, type State } from '@chord/core';
import type { WebContents } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false }, shell: {}, clipboard: {}, BrowserWindow: class {}, WebContentsView: class {}, net: {}, nativeImage: {}, ClipboardItem: class {} }));
/** The lease module, as the service sees it: whose lease is on where, and what was ended (by whom). */
const leases = vi.hoisted(() => ({ going: [] as [unknown, string][], ended: [] as unknown[], owners: new Map<unknown, string>(), begin: async (): Promise<string> => 'on', deps: null as null | { note(what: string, detail: string, from?: string, fromPage?: unknown): void }, putBack: [] as unknown[] }));
vi.mock('../../src/main/control/user-watch', () => ({
  // #635: your input in a window of an acted tab's group (none here).
  userTabMemberInput: (c: unknown) => {
    const l = leases as unknown as { member?: unknown[] };
    (l.member ??= []).push(c);
    return [];
  },
  userStoppedFromMember: () => false,
  beginUserAction: async (contents: unknown, owner: string, deps: { note(what: string, detail: string): void }) => {
    leases.deps = deps;
    const begun = await leases.begin();
    if (begun === 'on') leases.owners.set(contents, owner);
    return { begun, end: () => undefined };
  },
  endUserLease: (contents: unknown, owner?: string) => {
    const now = leases.owners.get(contents);
    if (owner !== undefined && now !== undefined && now !== owner) return;
    leases.ended.push(contents);
    leases.owners.delete(contents);
  },
  onUserLeaseEnd: () => () => undefined,
  userLeaseOwner: (contents: unknown) => leases.owners.get(contents) ?? null,
  userTabActing: (contents: unknown) => leases.owners.has(contents),
  userTabGoing: (contents: unknown, url: string) => void leases.going.push([contents, url]),
  userTabPutBack: async (contents: unknown) => void leases.putBack.push(contents),
}));
const guards = vi.hoisted(() => ({ dropped: [] as unknown[] }));
vi.mock('../../src/main/control/page', async (actual) => ({ ...(await actual<Record<string, unknown>>()), dropAgentGuard: (contents: unknown) => void guards.dropped.push(contents) }));
const { AssistantService } = await import('../../src/main/assistant/service');
const { USER_TAB_REFUSALS } = await import('../../src/main/assistant/scope');
const { actCard } = await import('../../src/main/assistant/service');
const { Store } = await import('../../src/main/store');
const { quitInOrder, QUIT_LIMIT_MS } = await import('../../src/main/quit');

const theme = { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' as const };
const dirs: string[] = [];
/** Each service's start (its folders, panel.json), waited for before its folder goes: never removed under it (#279). */
const opening: Promise<unknown>[] = [];
afterEach(async () => {
  await Promise.allSettled(opening.splice(0));
  leases.ended.length = 0;
  leases.owners.clear();
  leases.begin = async () => 'on';
  guards.dropped.length = 0;
  // A chat may still be writing a row (an activity) as the test ends: retried, never a false failure.
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
});

interface Inner {
  load(threadId: string, chordId: string): Promise<{ elsewhere: boolean }>;
  stateFor(chordId: string): Promise<{ elsewhere: boolean; streaming: unknown; actTab: { nodeId: string; windowId: string } | null; actEnded: string | null; leased: Set<string>; queue: string[]; sendGrants: Map<string, Set<string>> }>;
  send(windowId: string, state: unknown, text: string, reuse?: unknown[], reuseImages?: unknown[]): Promise<void>;
  barFor(nodeId: string, text: string | null): void;
  actingHost(s: unknown): { lease: { going(node: { id: string }, url: string): void } };
  importChanged(removed?: unknown[]): Promise<void>;
  tailCard(s: unknown, nodeId: string, contents: unknown): (sites: string[], why: string | null, signal: AbortSignal, going?: string, by?: 'worker' | 'window') => Promise<string>;
  tools(): readonly { name: string; inputSchema: { properties: Record<string, unknown> } }[];
  scopeOf(s: unknown): { outlineOnGo?: boolean };
  reachRefusal(reach: { member: unknown; url: string; inFrame: boolean; site: string | null; bySite: boolean }): string;
}

/** `more`: other chords (a private one: `private: true`). */
function setup(acting = true, more: Record<string, { private?: boolean }> = {}) {
  const state: State = emptyState();
  state.chords['c1'] = { id: 'c1', profileId: 'default', name: 'Personal', icon: '✦', theme, rank: 'a0', createdAt: 0 };
  for (const [id, chord] of Object.entries(more)) state.chords[id] = { id, profileId: 'default', name: id, icon: '✦', theme, rank: `b${id}`, createdAt: 0, ...chord } as State['chords'][string];
  state.windows['w1'] = { id: 'w1', activeChordId: 'c1', activeTab: { c1: null }, sidebar: 'docked', sidebarWidth: 248, bounds: null };
  state.settings = { ...state.settings, assistant: { ...state.settings.assistant, enabled: true, acting } };
  const store = new Store(state);
  store.dispatch({ t: 'tab.open', windowId: 'w1', url: 'https://game.example/table' });
  const mine = store.state.windows['w1']!.activeTab['c1']!;
  store.dispatch({ t: 'tab.open', windowId: 'w1', url: 'https://shop.example/', background: true });
  const other = Object.values(store.state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.id !== mine)!.id;
  const pages = new Map<string, { isDestroyed(): boolean }>();
  const page = (id: string) => {
    let p = pages.get(id);
    if (!p) pages.set(id, (p = { isDestroyed: () => false, isCrashed: () => false, getURL: () => 'https://game.example/table' } as { isDestroyed(): boolean }));
    return p;
  };
  const dir = mkdtempSync(join(tmpdir(), 'chord-assistant-'));
  dirs.push(dir);
  const browser = {
    store,
    // No shell here: the panel's pushes skip the window (isDestroyed); what acting asks (isMinimized) answers.
    allWindows: [{ id: 'w1', window: { isMinimized: () => false, isDestroyed: () => true } }],
    peeks: { isOpen: () => false },
    tabs: { get: (id: string) => ({ webContents: page(id) }), nodeFor: (contents: unknown) => [...pages].find(([, p]) => p === contents)?.[0] },
    assistantBars: false,
  };
  const service = new AssistantService(browser as never, { assistant: async () => ({ threads: [] }) } as never, dir);
  opening.push((service as unknown as { opened: Promise<void> }).opened);
  const inner = service as unknown as Inner;
  /** A turn under way for the message just sent (no provider: the state is as send left it). */
  const turn = async () => {
    const s = await inner.stateFor('c1');
    s.streaming = { id: 'reply', body: { role: 'assistant', text: '', citations: [], status: 'streaming' } };
    s.actTab = acting ? { nodeId: mine, windowId: 'w1' } : null;
    s.actEnded = null;
    return s;
  };
  return { store, service, inner, mine, other, page, turn, browser };
}

describe('The service’s side of acting (S18 M2e-2a; the reviews of #147)', () => {
  it('a page it can reach that was only made for a link to another app: no window is named, and it’s said to try again (#779)', () => {
    const t = setup();
    const member = { isDestroyed: () => false, getURL: () => '', getTitle: () => '' };
    const reach = { member, url: 'about:blank', inFrame: false, site: 'game.example', bySite: true };
    Object.assign(t.browser.tabs, { forProgramLink: (contents: unknown) => contents === member });
    expect(t.inner.reachRefusal(reach)).toBe('This page is opening a link to another app, which Chord can’t watch while the assistant acts here. Try this step again in a moment.');
    expect(t.inner.reachRefusal({ ...reach, member: { ...member } })).toContain('close that window');
  });

  it('navigate’s snapshot: true, in a development build: its tool takes it and its scope honours it (round 1 of #232, SF3)', async () => {
    const t = setup();
    const navigate = t.inner.tools().find((x) => x.name === 'navigate')!;
    expect(Object.keys(navigate.inputSchema.properties)).toContain('snapshot');
    expect(t.inner.scopeOf(await t.inner.stateFor('c1')).outlineOnGo).toBe(true);
  });

  it('acting off (Settings): no message’s tab, and your click in the tab during a reply says nothing (Claude’s B1)', async () => {
    const t = setup(false);
    const s = await t.turn();
    t.service.userUsedTab(t.mine);
    expect(s.actEnded).toBeNull();
    // An outside agent's bar on a tab is never cleared by the assistant: it only clears bars it put up.
    t.store.dispatch({ t: 'tab.live', nodeId: t.mine, live: { agent: { state: 'working', name: 'Codex', chordId: 'c1' } } });
    t.inner.barFor(t.mine, null);
    expect(t.store.state.live[t.mine]?.agent?.name).toBe('Codex');
  });

  it('#664 r1, S3 (r2 N1): your click in a tab the assistant acts in itself still reaches the one rule (it may be another chat’s window of its group)', async () => {
    const t = setup();
    const l = leases as unknown as { member?: unknown[] };
    l.member = [];
    leases.owners.set(t.page(t.mine), 'chat:other');
    t.service.userUsedTab(t.mine);
    expect(l.member).toEqual([t.page(t.mine)]);
    leases.owners.delete(t.page(t.mine));
  });

  it('your click or your page move after the turn still ends any lease of the assistant’s there (Claude’s and Neon’s B2)', async () => {
    const t = setup();
    const s = await t.inner.stateFor('c1');
    s.streaming = null;
    s.leased.add(t.mine);
    t.service.userUsedTab(t.mine);
    expect(leases.ended).toContain(t.page(t.mine));
    leases.ended.length = 0;
    t.service.userMovedPage(t.page(t.other) as never);
    expect(leases.ended).toContain(t.page(t.other));
  });

  it('Stop (Ctrl+.) lets go of a tail still running after the turn (Claude’s B2)', async () => {
    const t = setup();
    const s = await t.inner.stateFor('c1');
    s.leased.add(t.mine);
    t.service.stopAll();
    expect(leases.ended).toContain(t.page(t.mine));
    expect(s.leased.size).toBe(0);
  });

  it('the message’s tab leaving the screen ends acting for the message, with no coming back (Neon’s B6)', async () => {
    const t = setup();
    const s = await t.turn();
    t.store.dispatch({ t: 'tab.activate', windowId: 'w1', nodeId: t.other });
    expect(s.actEnded).toBe(USER_TAB_REFUSALS.switched('another tab is on screen in its window'));
    t.store.dispatch({ t: 'tab.activate', windowId: 'w1', nodeId: t.mine });
    expect(s.actEnded).toBe(USER_TAB_REFUSALS.switched('another tab is on screen in its window'));
  });

  it('every way a chat ends lets its leases go: a new chat, Settings’ Nothing, the chord turned off (E6)', async () => {
    for (const end of ['new', 'nothing', 'chordOff'] as const) {
      const t = setup();
      const s = await t.turn();
      s.leased.add(t.mine);
      if (end === 'new') await t.service.act('w1', { do: 'new' } as never);
      else if (end === 'nothing') t.store.dispatch({ t: 'settings.set', settings: { assistant: { readsNothing: true } } });
      else t.store.dispatch({ t: 'settings.set', settings: { assistant: { offChords: ['c1'] } } });
      expect(leases.ended, end).toContain(t.page(t.mine));
    }
  });

  it('a tail card: each origin as cards show it (its own site is “its site”), where the page goes, a closed tab denied, and no answer in time takes it down (the reviews of #147)', async () => {
    const t = setup();
    const s = (await t.inner.stateFor('c1')) as unknown as { control: { ask: (card: unknown, signal: AbortSignal, waitMs: number) => Promise<string> } };
    const cards: { step: { site: string; sends?: string[]; going?: string }; takeDown?: AbortSignal; description: string; kind: string }[] = [];
    let answer = 'waiting';
    s.control.ask = async (card, _signal, waitMs) => {
      expect(waitMs).toBeLessThan(Infinity);
      cards.push(card as never);
      return answer;
    };
    let gone = false;
    const contents = { isDestroyed: () => gone, isCrashed: () => false, getURL: () => 'https://game.example/table' };
    const ask = t.inner.tailCard(s, t.mine, contents);
    expect(await ask(['https://game.example'], null, new AbortController().signal)).toBe('deny');
    expect(cards[0]!.step).toMatchObject({ site: 'game.example', sends: ['game.example'] });
    expect(actCard(cards[0] as never)?.note).toContain('its site');
    expect(cards[0]!.takeDown?.aborted).toBe(true);
    answer = 'always';
    expect(await ask(['https://shop.example'], 'leave', new AbortController().signal, 'https://shop.example/checkout?secret=W-104388#done')).toBe('once');
    // Leaving: the whole address, never the bar's short one (Neon's B1 on #151).
    expect(cards[1]!.step).toMatchObject({ site: 'shop.example', going: 'https://shop.example/checkout?secret=W-104388#done' });
    expect(await ask(['https://shop.example'], null, new AbortController().signal)).toBe('until');
    // #608: sent by the site's background worker, or a window the tab can reach: the card says so.
    expect(await ask(['https://game.example'], null, new AbortController().signal, undefined, 'worker')).toBe('until');
    expect(actCard(cards[3] as never)?.note).toBe('After the assistant’s last step, the page’s background worker is sending something to its site.');
    expect(await ask(['https://code.example'], null, new AbortController().signal, undefined, 'window')).toBe('until');
    expect(actCard(cards[4] as never)?.note).toBe('After the assistant’s last step, a window this tab can reach is sending something to another site.');
    gone = true;
    expect(await ask(['https://shop.example'], null, new AbortController().signal)).toBe('deny');
    expect(cards).toHaveLength(5);
  });

  it('#608: a lease refused for a worker or window Chord can’t hold says so, in its own words', async () => {
    const t = setup();
    const s = await t.turn();
    const host = (t.service as unknown as { actingHost(s: unknown): { lease: { begin(node: unknown): Promise<string | null> } } }).actingHost(s);
    leases.begin = async () => 'workers';
    expect(await host.lease.begin({ id: t.mine })).toBe(USER_TAB_REFUSALS.workers);
  });

  it('what it types is shown first in a chat with earlier turns (resumed, continued, imported) or an image attached (Neon’s B3 on #151)', async () => {
    const t = setup();
    const thread = { id: 'th1', chordId: 'c1', title: 'Earlier', provider: 'claude', createdAt: 0, updatedAt: 0, lastUsedAt: 0 };
    const earlier = [{ id: 'm1', threadId: 'th1', createdAt: 0, body: { role: 'user', text: 'Read my mail tab', attachments: [] } }];
    (t.service as unknown as { persistence: unknown }).persistence = { assistant: async (q: { op: string; threadId?: string }) => (q.op === 'thread' ? (q.threadId === 'th1' ? { thread, messages: earlier } : { thread: { ...thread, id: q.threadId }, messages: [] }) : { threads: [] }) };
    const resumed = await t.inner.load('th1', 'c1');
    expect(resumed.elsewhere).toBe(true);
    expect((await t.inner.load('th2', 'c1')).elsewhere).toBe(false);
    // An import drops a chat that came from a file (Claude's review of #151): loaded again, it's the same.
    (thread as { importedAt?: number }).importedAt = 5;
    await t.inner.importChanged();
    const again = await t.inner.load('th1', 'c1');
    expect(again).not.toBe(resumed);
    expect(again.elsewhere).toBe(true);
    // An image with a message: what's in it came from elsewhere.
    const u = setup();
    u.store.dispatch({ t: 'settings.set', settings: { assistant: { provider: 'claude' } } } as never);
    const s = await u.inner.stateFor('c1');
    expect(s.elsewhere).toBe(false);
    // Stopped as the message is added: no provider is started here.
    (u.service as unknown as { addMessage: () => Promise<never> }).addMessage = async () => {
      throw new Error('stop here');
    };
    await u.inner.send('w1', s, 'What does this say?', [], [{ id: 'i1', mime: 'image/png', width: 10, height: 10 }]).catch(() => undefined);
    expect(s.elsewhere).toBe(true);
  });

  it('where navigate or back goes is told to the tab’s lease, so a page there sending the tab on asks (Claude’s review of #151: a gate only the E2E caught)', async () => {
    const t = setup();
    const s = await t.turn();
    t.inner.actingHost(s).lease.going({ id: t.mine }, 'https://game.example/out');
    expect(leases.going).toEqual([[t.page(t.mine), 'https://game.example/out']]);
    leases.going.length = 0;
  });

  it('Allow for this chat is the chat’s, per tab: your using the tab, the chat ending, or Settings’ Remove ends it (the reviews of #147)', async () => {
    for (const end of ['used', 'new', 'remove'] as const) {
      const t = setup();
      t.store.dispatch({ t: 'settings.set', settings: { assistant: { actSites: ['game.example'] } } });
      const s = await t.inner.stateFor('c1');
      s.sendGrants.set(t.mine, new Set(['https://game.example']));
      s.sendGrants.set(t.other, new Set(['https://shop.example']));
      // Taken from it mid-action (its lease on there): Allow for this chat ends there.
      if (end === 'used') {
        leases.owners.set(t.page(t.mine), (s as unknown as { control: { id: string } }).control.id);
        t.service.userUsedTab(t.mine);
      }
      else if (end === 'new') await t.service.act('w1', { do: 'new' } as never);
      else t.store.dispatch({ t: 'settings.set', settings: { assistant: { actSites: [] } } });
      expect(s.sendGrants.get(t.mine)?.size ?? 0, end).toBe(0);
      expect(s.sendGrants.get(t.other)?.size ?? 0, end).toBe(end === 'used' ? 1 : 0);
    }
  });

  it('a chat from a file that an import reads again: a card left after its reply is a no, its lease ends, and so does Allow for this chat (#772)', async () => {
    const t = setup();
    const thread = { id: 'th1', chordId: 'c1', title: 'From a file', provider: 'claude', createdAt: 0, updatedAt: 0, lastUsedAt: 0, importedAt: 5 };
    const kept: { body: { role: string; decision?: string } }[] = [];
    (t.service as unknown as { persistence: unknown }).persistence = {
      assistant: async (q: { op: string; message?: (typeof kept)[number] }) => {
        if (q.op === 'saveMessage') kept.push(structuredClone(q.message!));
        return q.op === 'thread' ? { thread, messages: [] } : { threads: [] };
      },
    };
    const s = (await t.inner.load('th1', 'c1')) as unknown as Awaited<ReturnType<typeof t.turn>> & { control: { id: string; ask(card: unknown, signal: AbortSignal): Promise<string> }; pending: Map<string, unknown> };
    s.leased.add(t.mine);
    leases.owners.set(t.page(t.mine), s.control.id);
    s.sendGrants.set(t.mine, new Set(['https://game.example']));
    const answer = s.control.ask({ kind: 'send', subject: 'x', tool: 'click', description: 'x', target: [], tab: t.mine }, new AbortController().signal);
    await vi.waitFor(() => expect(s.pending.size).toBe(1));
    await t.inner.importChanged();
    expect(await answer).toBe('deny');
    await vi.waitFor(() => expect(kept.at(-1)!.body).toMatchObject({ role: 'approval', decision: 'denied' }));
    expect(leases.ended).toEqual([t.page(t.mine)]);
    expect(s.sendGrants.get(t.mine)!.size).toBe(0);
  });

  it('a queued message acts where it was sent: its tab dequeued with it, and one sent with no tab on screen stays with none (Claude’s S7 on #147)', async () => {
    const t = setup();
    const s = (await t.inner.stateFor('c1')) as unknown as { streaming: unknown; windowId: string; queue: string[]; queuedWith: unknown[][]; queuedTab: unknown[] };
    const inner = t.service as unknown as { send: (...args: unknown[]) => Promise<void>; finishTurn(state: unknown, outcome: { status: 'done' }): Promise<void> };
    const sent: unknown[] = [];
    inner.send = async (...args) => void sent.push(args[5]);
    s.windowId = 'w1';
    for (const tab of [{ nodeId: t.mine, windowId: 'w1' }, null]) {
      s.streaming = { id: 'reply', body: { role: 'assistant', text: '' } };
      s.queue = ['and raise'];
      s.queuedWith = [[]];
      s.queuedTab = [tab];
      await inner.finishTurn(s, { status: 'done' });
    }
    expect(sent).toEqual([{ nodeId: t.mine, windowId: 'w1' }, null]);
  });

  it('one chat ending never ends another chat’s lease, its guard or its bar (Claude’s B1, round 2)', async () => {
    const t = setup();
    const s = await t.turn();
    s.leased.add(t.mine);
    leases.owners.set(t.page(t.mine), 'another chat');
    t.inner.barFor(t.mine, 'clicking “Raise”');
    await t.service.act('w1', { do: 'stop' } as never);
    expect(leases.ended).toEqual([]);
    expect(guards.dropped).toEqual([]);
    expect(t.store.state.live[t.mine]?.agent?.name).toBe('The assistant');
    expect(s.leased.size).toBe(0);
  });

  it('a click in a tab no lease of the assistant’s is on leaves its typing guard (an outside agent’s, G4) and Allow for this chat (Neon’s B3, Claude’s S3, round 2)', async () => {
    const t = setup();
    const s = await t.inner.stateFor('c1');
    s.sendGrants.set(t.mine, new Set(['https://game.example']));
    t.service.userUsedTab(t.mine);
    t.service.userMovedPage(t.page(t.mine) as never);
    expect(guards.dropped).toEqual([]);
    expect(s.sendGrants.get(t.mine)?.size).toBe(1);
    // Its own lease on: dropped, and the grant ends.
    leases.owners.set(t.page(t.mine), (s as unknown as { control: { id: string } }).control.id);
    t.service.userMovedPage(t.page(t.mine) as never);
    expect(guards.dropped).toEqual([t.page(t.mine)]);
    expect(s.sendGrants.get(t.mine)?.size).toBe(0);
  });

  it('acting ended (your Stop, your click) while the lease was being had: let go of at once, never tracked (Neon’s B2, round 2)', async () => {
    const t = setup();
    const s = await t.turn();
    const host = (t.service as unknown as { actingHost(s: unknown): { lease: { begin(node: unknown): Promise<string | null> } } }).actingHost(s);
    let go: (v: string) => void = () => undefined;
    leases.begin = () => new Promise((done) => (go = done));
    // Its bar is up before the lease is had (tools.ts: doing, then the lease): it has acted in this message.
    (t.service as unknown as { acted: WeakSet<object> }).acted.add(s);
    const begun = host.lease.begin({ id: t.mine });
    t.service.userUsedTab(t.mine);
    go('on');
    expect(await begun).toBe(USER_TAB_REFUSALS.tookOver);
    expect(leases.owners.has(t.page(t.mine))).toBe(false);
    expect(s.leased.has(t.mine)).toBe(false);
  });

  it('a tab of yours whose page crashed, before the lease or while it was had: said as the crash, never its developer tools (#336, Neon’s SF2)', async () => {
    const t = setup();
    const s = await t.turn();
    const host = (t.service as unknown as { actingHost(s: unknown): { lease: { begin(node: unknown): Promise<string | null> } } }).actingHost(s);
    const page = t.page(t.mine) as unknown as { isCrashed: () => boolean };
    // Already crashed: no lease asked for.
    page.isCrashed = () => true;
    let asked = 0;
    leases.begin = async () => (asked++, 'on');
    expect(await host.lease.begin({ id: t.mine })).toBe(ACT_REFUSALS.crashedYours);
    expect(asked).toBe(0);
    // Crashed while the lease was being had (the lease says no): the crash.
    page.isCrashed = () => false;
    leases.begin = async () => {
      page.isCrashed = () => true;
      return 'no';
    };
    expect(await host.lease.begin({ id: t.mine })).toBe(ACT_REFUSALS.crashedYours);
    page.isCrashed = () => false;
    leases.begin = async () => 'on';
  });

  it('Stop while the lease was being had answers Stop, as every tool does: with the page crashing at that moment too, never the crash (#344)', async () => {
    const t = setup();
    const s = await t.turn();
    const host = (t.service as unknown as { actingHost(s: unknown): { lease: { begin(node: unknown): Promise<string | null> } } }).actingHost(s);
    const control = (s as unknown as { control: { stop(): void } }).control;
    const page = t.page(t.mine) as unknown as { isCrashed: () => boolean };
    // Stop and a crash at the same moment, the lease saying no: Stop.
    leases.begin = async () => {
      page.isCrashed = () => true;
      control.stop();
      return 'no';
    };
    expect(await host.lease.begin({ id: t.mine })).toBe(CONTROL_REFUSALS.stopped);
    page.isCrashed = () => false;
    leases.begin = async () => 'on';
  });

  it('Stop while the lease was being had, the lease on: let go of, and Stop answered in its own words (#344)', async () => {
    const t = setup();
    const s = await t.turn();
    const host = (t.service as unknown as { actingHost(s: unknown): { lease: { begin(node: unknown): Promise<string | null> } } }).actingHost(s);
    const control = (s as unknown as { control: { stop(): void } }).control;
    leases.begin = async () => {
      control.stop();
      return 'on';
    };
    expect(await host.lease.begin({ id: t.mine })).toBe(CONTROL_REFUSALS.stopped);
    expect(leases.owners.has(t.page(t.mine))).toBe(false);
    leases.begin = async () => 'on';
  });

  it('every way out of a chat latches: opening another, continuing, the panel closed, the assistant hidden (E6; Neon’s B4, round 2)', async () => {
    for (const end of ['open', 'continue', 'toggle', 'hidden', 'search hit'] as const) {
      const t = setup();
      const s = (await t.turn()) as Awaited<ReturnType<typeof t.turn>> & { queuedTab: unknown[] };
      // A message queued behind the reply, with its tab: it never acts once you've left (Neon's B2, round 3).
      s.queuedTab = [{ nodeId: t.mine, windowId: 'w1' }];
      if (end === 'open') await t.service.act('w1', { do: 'open', threadId: 'nope' } as never).catch(() => undefined);
      else if (end === 'continue') await t.service.act('w1', { do: 'continue' } as never);
      else if (end === 'toggle') await t.service.act('w1', { do: 'toggle', open: false } as never);
      else if (end === 'hidden') t.store.dispatch({ t: 'settings.set', settings: { assistant: { enabled: false } } });
      else await t.service.openHit('w1', 'c1', 'another-thread').catch(() => undefined);
      expect(s.actEnded, end).toBe(USER_TAB_REFUSALS.left);
      expect(s.queuedTab, end).toEqual([null]);
    }
  });

  it('Peek over the tab, or the window minimized, ends acting at once (Neon’s S1, round 2); a split doesn’t latch (mayAct refuses it)', async () => {
    const t = setup();
    const s = await t.turn();
    let peek = false;
    (t.browser as unknown as { peeks: { isOpen: () => boolean } }).peeks.isOpen = () => peek;
    peek = true;
    t.service.screenChanged();
    expect(s.actEnded).toBe(USER_TAB_REFUSALS.switched('Peek is open over it'));
    const u = setup();
    const v = await u.turn();
    u.store.dispatch({ t: 'split.add', windowId: 'w1', withId: u.mine, nodeId: u.other });
    expect(splitOf(u.store.state, u.mine)).not.toBeNull();
    u.store.dispatch({ t: 'tab.activate', windowId: 'w1', nodeId: u.mine });
    u.service.screenChanged();
    expect(v.actEnded).toBeNull();
  });

  it('a closed tab’s bar leaves the list, so the bars aren’t kept in step for nothing (Claude’s S2, round 2)', async () => {
    const t = setup();
    t.inner.barFor(t.mine, 'clicking “Raise”');
    expect(t.browser.assistantBars).toBe(true);
    t.store.dispatch({ t: 'tab.close', nodeId: t.mine } as never);
    t.inner.barFor(t.mine, null);
    expect(t.browser.assistantBars).toBe(false);
  });

  it('a message queued while acting is off has no tab; acted is cleared for each message (Neon’s S4 and Claude’s nit, round 2)', async () => {
    const t = setup(false);
    const s = (await t.inner.stateFor('c1')) as unknown as { streaming: unknown; queuedTab: unknown[] };
    s.streaming = { id: 'reply', body: { role: 'assistant', text: '', citations: [], status: 'streaming' } };
    await t.inner.send('w1', s, 'and raise');
    expect(s.queuedTab).toEqual([null]);
  });

  it('Retry acts in the tab its message was sent from, never the one on screen now (Claude’s S8 on #147)', async () => {
    const t = setup();
    const s = (await t.inner.stateFor('c1')) as unknown as { messages: unknown[]; sentTabs: Map<string, unknown> };
    s.messages.push({ id: 'm1', threadId: 't', createdAt: 0, body: { role: 'user', text: 'raise', attachments: [] } });
    s.sentTabs.set('m1', { nodeId: t.mine, windowId: 'w1' });
    t.store.dispatch({ t: 'tab.activate', windowId: 'w1', nodeId: t.other });
    const sent: unknown[] = [];
    (t.service as unknown as { send: (...args: unknown[]) => Promise<void> }).send = async (...args) => void sent.push(args[5]);
    await t.service.act('w1', { do: 'retry' } as never);
    expect(sent).toEqual([{ nodeId: t.mine, windowId: 'w1' }]);
    // Make with Codex: the same (Claude's round 3).
    const inner = t.service as unknown as { codexMakesImages(): boolean; setModel(...args: unknown[]): Promise<void> };
    inner.codexMakesImages = () => true;
    inner.setModel = async () => undefined;
    await t.service.act('w1', { do: 'makeWithCodex' } as never);
    expect(sent).toEqual([{ nodeId: t.mine, windowId: 'w1' }, { nodeId: t.mine, windowId: 'w1' }]);
  });

  it('a read-only turn (its card answered), then an acting message in the same chat and tab with no switch: it may act there (the owner’s preview, 2026-11-24)', async () => {
    const t = setup();
    t.store.dispatch({ t: 'settings.set', settings: { assistant: { provider: 'claude' } } });
    // Sent from the panel, open, showing this chat.
    await t.service.act('w1', { do: 'toggle', open: true } as never);
    const s = (await t.inner.stateFor('c1')) as unknown as { actTab: unknown; actEnded: string | null; streaming: unknown; messages: unknown[] };
    const inner = t.service as unknown as {
      sessionFor(state: unknown): Promise<unknown>;
      finishTurn(state: unknown, outcome: { status: 'done' }): Promise<void>;
      scopeOf(state: unknown): { act?: { mayAct(node: unknown): string | null } };
    };
    inner.sessionFor = async () => ({ session: { send: () => undefined, alive: true, busy: false, provider: 'claude' }, turn: { reply: null, dropped: false, seen: true, sessionId: null } });
    const node = () => nodeOf(t.store.state, t.mine);
    // The read-only turn: the fill card up and answered, the page writing to itself, its title and icon changing.
    await t.inner.send('w1', s, 'fill this form for me');
    t.store.dispatch({ t: 'tab.updated', nodeId: t.mine, title: 'Sign up (filled)', favicon: null });
    t.store.dispatch({ t: 'tab.live', nodeId: t.mine, live: { loading: false } } as never);
    await inner.finishTurn(s, { status: 'done' });
    // Its tab, never touched since: the next message acts there.
    await t.inner.send('w1', s, 'click reset');
    t.store.dispatch({ t: 'tab.updated', nodeId: t.mine, title: 'Sign up' });
    t.service.screenChanged();
    expect(s.actEnded).toBeNull();
    expect(inner.scopeOf(s).act!.mayAct(node())).toBeNull();
  });

  it('the chat says what of yours stopped it: a key, a click, Back, a reload (the owner’s test of 9d1ad40: the next preview tells which)', async () => {
    const t = setup();
    const s = (await t.inner.stateFor('c1')) as unknown as { actEnded: string | null; streaming: unknown; actTab: unknown; thread: unknown; messages: { body: { role: string; summary?: string } }[] };
    s.thread = { id: 'th1', chordId: 'c1', title: 't', provider: 'claude', model: null, scope: 'ask', createdAt: 0, updatedAt: 0, lastUsedAt: 0, providerSessionId: null };
    s.streaming = { id: 'reply', body: { role: 'assistant', text: '', citations: [], status: 'streaming' } };
    s.actTab = { nodeId: t.mine, windowId: 'w1' };
    (t.service as unknown as { acted: WeakSet<object> }).acted.add(s);
    t.service.userUsedTab(t.mine, 'a key: KeyA');
    await vi.waitFor(() => expect(s.messages.map((m) => m.body.summary)).toContain('Stopped: you used the tab (a key: KeyA)'));
  });

  it('your key or click in the tab during a reply ends its acting there; the chat says Stopped now if it was acting there, else at the first step it refuses (the owner’s answer 5; Claude’s S1, round 3)', async () => {
    const stopped = (s: { messages: { body: { role: string; summary?: string } }[] }) => s.messages.filter((m) => m.body.role === 'tool' && /Stopped: you used the tab/.test(m.body.summary ?? '')).length;
    for (const acting of [true, false]) {
      const t = setup();
      const s = (await t.inner.stateFor('c1')) as unknown as { actEnded: string | null; streaming: unknown; actTab: unknown; thread: unknown; messages: { body: { role: string; summary?: string } }[] };
      s.thread = { id: 'th1', chordId: 'c1', title: 't', provider: 'claude', model: null, scope: 'ask', createdAt: 0, updatedAt: 0, lastUsedAt: 0, providerSessionId: null };
      s.streaming = { id: 'reply', body: { role: 'assistant', text: '', citations: [], status: 'streaming' } };
      s.actTab = { nodeId: t.mine, windowId: 'w1' };
      if (acting) (t.service as unknown as { acted: WeakSet<object> }).acted.add(s);
      t.service.userUsedTab(t.mine);
      expect(s.actEnded).toBe(USER_TAB_REFUSALS.tookOver);
      await new Promise((r) => setTimeout(r, 0));
      expect(stopped(s), `acting ${acting}`).toBe(acting ? 1 : 0);
      // Its next step is refused for it: said then, once.
      const scope = (t.service as unknown as { scopeOf(state: unknown): { act?: { mayAct(node: unknown): string | null } } }).scopeOf(s);
      expect(scope.act!.mayAct(nodeOf(t.store.state, t.mine))).toBe(USER_TAB_REFUSALS.tookOver);
      expect(scope.act!.mayAct(nodeOf(t.store.state, t.mine))).toBe(USER_TAB_REFUSALS.tookOver);
      await new Promise((r) => setTimeout(r, 0));
      expect(stopped(s), `acting ${acting}, refused`).toBe(1);
    }
  });

  it('you switch away and back between turns, then send: the new message acts in the tab on screen (the owner’s preview, 2026-11-24); a switch during a turn still ends that turn’s acting', async () => {
    const t = setup();
    t.store.dispatch({ t: 'settings.set', settings: { assistant: { provider: 'claude' } } });
    // Sent from the panel, open, showing this chat.
    await t.service.act('w1', { do: 'toggle', open: true } as never);
    const s = (await t.inner.stateFor('c1')) as unknown as { actTab: unknown; actEnded: string | null; streaming: unknown };
    const inner = t.service as unknown as {
      sessionFor(state: unknown): Promise<unknown>;
      finishTurn(state: unknown, outcome: { status: 'done' }): Promise<void>;
      scopeOf(state: unknown): { act?: { mayAct(node: unknown): string | null } };
    };
    inner.sessionFor = async () => ({ session: { send: () => undefined, alive: true, busy: false, provider: 'claude' }, turn: { reply: null, dropped: false, seen: true, sessionId: null } });
    const node = () => nodeOf(t.store.state, t.mine);
    const away = () => t.store.dispatch({ t: 'tab.activate', windowId: 'w1', nodeId: t.other });
    const back = () => t.store.dispatch({ t: 'tab.activate', windowId: 'w1', nodeId: t.mine });
    await t.inner.send('w1', s, 'fill this form for me');
    // The turn reads the page (its scope made, as a tool call makes it), then ends.
    expect(inner.scopeOf(s).act!.mayAct(node())).toBeNull();
    await inner.finishTurn(s, { status: 'done' });
    away();
    expect(inner.scopeOf(s).act!.mayAct(node())).toBe(USER_TAB_REFUSALS.noMessage);
    back();
    await t.inner.send('w1', s, 'click reset');
    expect(inner.scopeOf(s).act!.mayAct(node())).toBeNull();
    // During the turn: switching away ends it for this message, as before.
    away();
    back();
    expect(inner.scopeOf(s).act!.mayAct(node())).toBe(USER_TAB_REFUSALS.switched('another tab is on screen in its window'));
  });

  it('a message sent while the panel is closed, or the assistant hidden, gets no tab to act in (Neon’s B2, round 3)', async () => {
    const t = setup();
    t.store.dispatch({ t: 'settings.set', settings: { assistant: { provider: 'claude' } } });
    const s = (await t.inner.stateFor('c1')) as unknown as { actTab: unknown; streaming: unknown; queuedTab: unknown[] };
    (t.service as unknown as { sessionFor(state: unknown): Promise<unknown> }).sessionFor = async () => ({ session: { send: () => undefined, alive: true, busy: false, provider: 'claude' }, turn: { reply: null, dropped: false, seen: true, sessionId: null } });
    await t.service.act('w1', { do: 'toggle', open: false } as never);
    await t.inner.send('w1', s, 'click reset');
    expect(s.actTab).toBeNull();
    await t.service.act('w1', { do: 'toggle', open: true } as never);
    t.store.dispatch({ t: 'settings.set', settings: { assistant: { enabled: false } } });
    // Its turn over (else the next one queues and never recomputes its tab): sent with the assistant hidden, no tab.
    s.streaming = null;
    await t.inner.send('w1', s, 'click reset');
    expect(s.actTab).toBeNull();
    // Queued behind a reply with the assistant hidden: no tab either.
    await t.inner.send('w1', s, 'and again');
    expect(s.queuedTab).toEqual([null]);
  });

  it('a model switch, closing the chat, Clear all and quit latch acting off and stop its tool calls (Neon’s S2, round 3)', async () => {
    for (const end of ['model', 'clearAll', 'quit'] as const) {
      const t = setup();
      const s = (await t.turn()) as Awaited<ReturnType<typeof t.turn>> & { control: { isStopped: boolean } };
      if (end === 'model') await t.service.act('w1', { do: 'model', provider: 'claude', model: 'sonnet' } as never).catch(() => undefined);
      else if (end === 'clearAll') await t.service.clearAll().catch(() => undefined);
      else await t.service.quit().catch(() => undefined);
      expect(s.actEnded, end).toBe(USER_TAB_REFUSALS.left);
      expect(s.control.isStopped, end).toBe(true);
    }
  });

  it('the bar over the tab stays on while it works: between steps it says it’s working, never off; off at the turn’s end, or after a long idle (the owner, 2026-11-24)', async () => {
    vi.useFakeTimers();
    try {
      const t = setup();
      const s = (await t.turn()) as Awaited<ReturnType<typeof t.turn>> & { streaming: { body?: unknown } | null };
      const host = (t.service as unknown as { actingHost(s: unknown): { doing(nodeId: string, doing: unknown): void } }).actingHost(s);
      const bar = () => t.store.state.live[t.mine]?.agent?.doing ?? null;
      host.doing(t.mine, { tool: 'click', name: 'Raise', role: 'button' });
      expect(bar()).toContain('clicking');
      host.doing(t.mine, null);
      expect(bar()).toBe('is working in this tab');
      host.doing(t.mine, { tool: 'click', name: 'Call', role: 'button' });
      expect(bar()).toContain('Call');
      // A long idle between steps: off.
      host.doing(t.mine, null);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(bar()).toBeNull();
      // The turn's end: off.
      host.doing(t.mine, { tool: 'click', name: 'Fold', role: 'button' });
      host.doing(t.mine, null);
      s.streaming = { id: 'reply', body: { role: 'assistant', text: '', citations: [], status: 'streaming' } } as never;
      await (t.service as unknown as { finishTurn(state: unknown, outcome: { status: 'done' }): Promise<void> }).finishTurn(s, { status: 'done' });
      expect(bar()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('the bar never comes back once acting has ended (Stop, your hands, a switch, the panel closed): its step ending clears it (Neon’s S3 on #150)', async () => {
    vi.useFakeTimers();
    try {
      for (const end of ['stop', 'hands', 'switch', 'panel'] as const) {
        const t = setup();
        const s = await t.turn();
        const host = (t.service as unknown as { actingHost(s: unknown): { doing(nodeId: string, doing: unknown): void } }).actingHost(s);
        const bar = () => t.store.state.live[t.mine]?.agent?.doing ?? null;
        host.doing(t.mine, { tool: 'click', name: 'Raise', role: 'button' });
        if (end === 'stop') await t.service.act('w1', { do: 'stop' } as never);
        else if (end === 'hands') t.service.userUsedTab(t.mine);
        else if (end === 'switch') t.store.dispatch({ t: 'tab.activate', windowId: 'w1', nodeId: t.other });
        else await t.service.act('w1', { do: 'toggle', open: false } as never);
        // The step under way ends after: no "working" bar again.
        host.doing(t.mine, null);
        expect(bar(), end).toBeNull();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(bar(), end).toBeNull();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('what the lease caught there goes to the next result in that tab, once (Claude’s S1, round 2 of #150)', async () => {
    const t = setup();
    const s = await t.turn();
    const host = (t.service as unknown as { actingHost(s: unknown): { lease: { begin(node: unknown): Promise<string | null> }; caught(node: unknown, since: number): { caught: string[]; earlier: string[] } } }).actingHost(s);
    await host.lease.begin({ id: t.mine });
    leases.deps!.note('dialog', 'confirm: “Delete?”');
    leases.deps!.note('file', 'a file picker');
    expect(host.caught({ id: t.mine }, Infinity).earlier).toEqual(['The page showed a dialog (confirm: “Delete?”); it was answered Cancel', 'The page tried to open a file picker; it wasn’t shown']);
    expect(host.caught({ id: t.mine }, Infinity).earlier).toEqual([]);
  });

  /** #348: the acting host of a turn in the chat, its lease begun on your tab. */
  const hostOf = async (t: ReturnType<typeof setup>) => {
    const s = await t.turn();
    type Host = { lease: { begin(node: unknown): Promise<string | null> }; caught(node: unknown, since: number): { caught: string[]; earlier: string[] }; settle(node: unknown): Promise<void> };
    const host = (t.service as unknown as { actingHost(s: unknown): Host }).actingHost(s);
    await host.lease.begin({ id: t.mine });
    return { s, host };
  };
  const PRINT = 'The page tried to print while the assistant acted; Chord didn’t print it';
  const PICKER = 'The page tried to open a file picker; it wasn’t shown';

  it('#348: the notes waiting in a tab, split by the step that asks: from its start on, its own; before, earlier; each said once; the same millisecond still splits (SF2)', async () => {
    vi.useFakeTimers({ now: 5_000 });
    try {
      const t = setup();
      const { host } = await hostOf(t);
      const { stamp } = await import('../../src/main/control/stamp');
      leases.deps!.note('print', '');
      // No time goes by: the step's start still comes after the note before it, before the one after it.
      const since = stamp();
      leases.deps!.note('file', 'a file picker');
      expect(host.caught({ id: t.mine }, since)).toEqual({ caught: [PICKER], earlier: [PRINT] });
      expect(host.caught({ id: t.mine }, since)).toEqual({ caught: [], earlier: [] });
      // A step that never leased: all of them earlier.
      leases.deps!.note('file', 'a file picker');
      expect(host.caught({ id: t.mine }, Infinity)).toEqual({ caught: [], earlier: [PICKER] });
    } finally {
      vi.useRealTimers();
    }
  });

  it('#348: a print in each list (one late, the step’s own after it): both said, once each (B4)', async () => {
    const t = setup();
    const { host } = await hostOf(t);
    const { stamp } = await import('../../src/main/control/stamp');
    leases.deps!.note('print', '');
    leases.deps!.note('print', '');
    const since = stamp();
    leases.deps!.note('print', '');
    leases.deps!.note('print', '');
    expect(host.caught({ id: t.mine }, since)).toEqual({ caught: [PRINT], earlier: [PRINT] });
  });

  it('#348: settle puts the tab’s clipboard back first (its note then waits for this step)', async () => {
    const t = setup();
    const { host } = await hostOf(t);
    leases.putBack.length = 0;
    await host.settle({ id: t.mine });
    expect(leases.putBack).toHaveLength(1);
  });

  it('#348: nothing noted from a site the user keeps private (the tab’s, or a dialog’s frame), and an address there never named (a blob: too); Settings’ changes clear what waits (SF3)', async () => {
    const t = setup();
    const { host } = await hostOf(t);
    t.store.dispatch({ t: 'settings.set', settings: { assistant: { neverSites: ['private.test'] } } });
    // A dialog in a frame of that site.
    leases.deps!.note('dialog', 'alert: “Your balance is 12”', 'https://private.test/frame');
    // Popups to it, by its address or a blob: of it.
    leases.deps!.note('popup', 'https://private.test/account');
    leases.deps!.note('popup', 'blob:https://private.test/0b81');
    const said = host.caught({ id: t.mine }, Infinity);
    expect(said.earlier).toEqual([
      // The same words twice: said once, with how many (#371).
      'The page tried to open a site the user keeps private in a new tab or window; it wasn’t opened (2 times)',
    ]);
    expect(said.caught).toEqual([]);
    // Waiting, then reads turned off for the chord: cleared.
    leases.deps!.note('file', 'a file picker');
    t.store.dispatch({ t: 'settings.set', settings: { assistant: { readsNothing: true } } });
    expect(host.caught({ id: t.mine }, Infinity)).toEqual({ caught: [], earlier: [] });
  });

  it('#607: what a window this tab can reach did is said in its own words, its address named only when neither it nor that window is private (Fable’s S1 and S2 on #610)', async () => {
    const t = setup();
    const { host } = await hostOf(t);
    t.store.dispatch({ t: 'settings.set', settings: { assistant: { neverSites: ['private.test'] } } });
    const page = (url?: string) => ({ isDestroyed: () => false, getURL: () => url ?? '' }) as unknown as WebContents;
    const SECRET = 'https://code.example/x?secret=4242';
    // A window of a site kept private opened one: said, naming nothing.
    leases.deps!.note('reachOpen', SECRET, 'https://private.test/page', page('https://private.test/page'));
    // A window whose address can't be read: the same.
    leases.deps!.note('reachOpen', SECRET, undefined, page());
    // A window of a public site, going to a private one: that one unnamed.
    leases.deps!.note('reach', 'https://private.test/in', 'https://code.example/', page('https://code.example/'));
    // A public one, to a public one: named.
    leases.deps!.note('reachOpen', 'https://code.example/w', 'https://code.example/', page('https://code.example/'));
    // The tab's own move, in its own words.
    leases.deps!.note('reachSelf', 'https://code.example/y');
    const said = host.caught({ id: t.mine }, Infinity);
    const all = [...said.earlier, ...said.caught];
    expect(all.join('\n')).not.toContain('4242');
    expect(all.join('\n')).not.toContain('private.test');
    expect(all).toEqual(
      expect.arrayContaining([
        'A window this tab can reach tried to open a page Chord doesn’t name while the assistant acted; it wasn’t opened (2 times)',
        'A window this tab can reach tried to go to a page Chord doesn’t name while the assistant acted; Chord stopped it',
        'A window this tab can reach tried to open https://code.example/w while the assistant acted; it wasn’t opened',
        'This tab tried to go to https://code.example/y, the site of a window it can reach, which Chord can’t watch while the assistant acts here; Chord stopped it. Ask the user to do this step',
      ]),
    );
  });

  it('#607: a window in a private or off chord that opened one, and the tab’s own move into a site kept private: said, naming nothing (#610 r2)', async () => {
    const t = setup(true, { secret: { private: true }, quiet: {} });
    const { host } = await hostOf(t);
    t.store.dispatch({ t: 'settings.set', settings: { assistant: { neverSites: ['private.test'], offChords: ['quiet'] } } });
    const SECRET = 'https://code.example/x?secret=4242';
    // A private window's chord (its tabs open only there).
    t.store.dispatch({ t: 'window.create', windowId: 'w2', privateChordId: 'secret' });
    for (const [chordId, windowId] of [['secret', 'w2'], ['quiet', 'w1']] as const) {
      t.store.dispatch({ t: 'tab.open', windowId, url: 'https://code.example/', background: true, chordId });
      const id = Object.values(t.store.state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.chordId === chordId)!.id;
      // Its page, as tabs.nodeFor finds it, on a public site.
      const asker = t.page(id) as unknown as { getURL: () => string };
      asker.getURL = () => 'https://code.example/';
      leases.deps!.note('reachOpen', SECRET, 'https://code.example/', asker as unknown as WebContents);
    }
    // The tab's own frame going into a site kept private.
    leases.deps!.note('reachSelf', 'https://private.test/in?secret=4242');
    const said = host.caught({ id: t.mine }, Infinity);
    const all = [...said.earlier, ...said.caught];
    expect(all.join('\n')).not.toContain('4242');
    expect(all.join('\n')).not.toContain('private.test');
    expect(all.join('\n')).not.toContain('code.example');
    expect(all).toEqual([
      'A window this tab can reach tried to open a page Chord doesn’t name while the assistant acted; it wasn’t opened (2 times)',
      'This tab tried to go to a site the user keeps private, the site of a window it can reach, which Chord can’t watch while the assistant acts here; Chord stopped it. Ask the user to do this step',
    ]);
  });

  it('#348: a page Chord never reads for what it is (gone to a blob:) is still the page that did it: its notes said (only the user’s own settings drop them)', async () => {
    const t = setup();
    const { host } = await hostOf(t);
    t.store.dispatch({ t: 'tab.updated', nodeId: t.mine, url: 'blob:https://game.example/0b81' });
    leases.deps!.note('print', '');
    expect(host.caught({ id: t.mine }, Infinity).earlier).toEqual([PRINT]);
    // On a site the user keeps private, by the address inside the blob:: never.
    t.store.dispatch({ t: 'settings.set', settings: { assistant: { neverSites: ['game.example'] } } });
    leases.deps!.note('print', '');
    expect(host.caught({ id: t.mine }, Infinity)).toEqual({ caught: [], earlier: [] });
  });

  /** #374: pages Chord's own or the browser's, or a private site's under another scheme: never named, never noted. */
  const PRIVATE_ADDRESSES = [
    'chrome-extension://abcdefghijklmnop/popup.html',
    'blob:chrome-extension://abcdefghijklmnop/0b81',
    'chord://settings',
    'chrome://version',
    'devtools://devtools/bundled/inspector.html',
    'view-source:https://private.test/account',
    'filesystem:https://private.test/temporary/x',
  ];

  it.each(PRIVATE_ADDRESSES)('#374: a dialog from a frame at %s: never noted (Neon’s B1, Opus’s SF-3)', async (from) => {
    const t = setup();
    const { host } = await hostOf(t);
    t.store.dispatch({ t: 'settings.set', settings: { assistant: { neverSites: ['private.test'] } } });
    leases.deps!.note('dialog', 'confirm: “Fill your password?”', from);
    expect(host.caught({ id: t.mine }, Infinity)).toEqual({ caught: [], earlier: [] });
  });

  it.each(PRIVATE_ADDRESSES)('#374: the tab itself at %s: never noted', async (url) => {
    const t = setup();
    const { host } = await hostOf(t);
    t.store.dispatch({ t: 'settings.set', settings: { assistant: { neverSites: ['private.test'] } } });
    t.store.dispatch({ t: 'tab.updated', nodeId: t.mine, url });
    leases.deps!.note('file', 'a file picker');
    expect(host.caught({ id: t.mine }, Infinity)).toEqual({ caught: [], earlier: [] });
  });

  it('#374: a popup to one of those, or to a private site with a long address (never cut before it’s judged): never named', async () => {
    const t = setup();
    const { host } = await hostOf(t);
    t.store.dispatch({ t: 'settings.set', settings: { assistant: { neverSites: ['private.test'] } } });
    leases.deps!.note('popup', 'chrome-extension://abcdefghijklmnop/popup.html');
    leases.deps!.note('popup', 'data:text/html,<h1>x</h1>');
    leases.deps!.note('popup', `https://${'a'.repeat(150)}.private.test/`);
    // Another program's address (a mailto: link opened as a popup): judged by the user's sites only, so named.
    leases.deps!.note('popup', 'mailto:ada@example.com');
    // Chord's or the browser's pages: neutral words, never a private site's (the model may say it on: Opus's N-B,
    // Neon's N1 on #374).
    expect(host.caught({ id: t.mine }, Infinity).earlier).toEqual([
      'The page tried to open a page Chord doesn’t name in a new tab or window; it wasn’t opened (2 times)',
      'The page tried to open a site the user keeps private in a new tab or window; it wasn’t opened',
      'The page tried to open mailto:ada@example.com in a new tab or window; it wasn’t opened',
    ]);
  });

  it('#374: a dialog from a frame of about:blank or about:srcdoc (the page’s own) is the tab’s: noted', async () => {
    const t = setup();
    const { host } = await hostOf(t);
    leases.deps!.note('dialog', 'alert: “Saved”', 'about:srcdoc');
    leases.deps!.note('dialog', 'alert: “Saved”', 'about:blank');
    expect(host.caught({ id: t.mine }, Infinity).earlier).toEqual(['The page showed an alert (alert: “Saved”); it was closed (2 times)']);
  });

  it('#374: its chord off: never noted; a Never site added while notes wait clears them (Neon’s N2)', async () => {
    const t = setup();
    const { host } = await hostOf(t);
    leases.deps!.note('file', 'a file picker');
    t.store.dispatch({ t: 'settings.set', settings: { assistant: { neverSites: ['elsewhere.test'] } } });
    expect(host.caught({ id: t.mine }, Infinity)).toEqual({ caught: [], earlier: [] });
    t.store.dispatch({ t: 'settings.set', settings: { assistant: { offChords: ['c1'] } } });
    leases.deps!.note('file', 'a file picker');
    expect(host.caught({ id: t.mine }, Infinity)).toEqual({ caught: [], earlier: [] });
  });

  it('#374: acting turned off, or the assistant, clears what waits (Neon’s N1)', async () => {
    const t = setup();
    const { host } = await hostOf(t);
    leases.deps!.note('file', 'a file picker');
    t.store.dispatch({ t: 'settings.set', settings: { assistant: { acting: false } } });
    expect(host.caught({ id: t.mine }, Infinity)).toEqual({ caught: [], earlier: [] });
  });

  /** #371: an alert the page shows again and again (a loop, one per frame). */
  const ALERT = 'The page showed an alert (alert: “Saved”); it was closed';
  const alert = () => leases.deps!.note('dialog', 'alert: “Saved”');
  /** #371: the chat's activity rows for the lease's notes, by what they say. */
  const rows = async (t: ReturnType<typeof setup>) =>
    ((await t.inner.stateFor('c1')) as unknown as { messages: { body: { role: string; tool?: string; summary?: string; times?: number } }[] }).messages
      .filter((m) => m.body.role === 'tool' && m.body.tool === 'act')
      .map((m) => (m.body.times ? `${m.body.summary} ×${m.body.times}` : m.body.summary));

  it('#371: 25 identical alerts, then a file picker: said once with their count, the picker kept; one chat row for the alerts, its count kept up to date', async () => {
    const t = setup();
    const { s, host } = await hostOf(t);
    (s as unknown as { thread: unknown }).thread = { id: 'th1' };
    for (let i = 0; i < 25; i++) alert();
    leases.deps!.note('file', 'a file picker');
    expect(host.caught({ id: t.mine }, Infinity).earlier).toEqual([`${ALERT} (25 times)`, PICKER]);
    // The row's words stay the note's own; its count apart (times), so the row's label counts it once (#395).
    await vi.waitFor(async () => expect(await rows(t)).toEqual([`${ALERT} ×25`, PICKER]));
  });

  it('#371: an alert, a picker, then the alert again: grouped in the result; in the chat, the repeat counts on its row in the same run (#398)', async () => {
    const t = setup();
    const { s, host } = await hostOf(t);
    (s as unknown as { thread: unknown }).thread = { id: 'th1' };
    alert();
    leases.deps!.note('file', 'a file picker');
    alert();
    expect(host.caught({ id: t.mine }, Infinity).earlier).toEqual([`${ALERT} (2 times)`, PICKER]);
    // The picker's row is in the same run of activity rows: the repeat counts on the alert's (#398).
    await vi.waitFor(async () => expect(await rows(t)).toEqual([`${ALERT} ×2`, PICKER]));
  });

  it('#371: an alert, then the assistant’s own words in the chat, then the alert again: a new row, never a count on one above what came between', async () => {
    const t = setup();
    const { s } = await hostOf(t);
    (s as unknown as { thread: unknown }).thread = { id: 'th1' };
    alert();
    (s as unknown as { messages: unknown[] }).messages.push({ id: 'm-text', threadId: 'th1', createdAt: 0, body: { role: 'assistant', text: 'Saving now.' } });
    alert();
    await vi.waitFor(async () => expect(await rows(t)).toEqual([ALERT, ALERT]));
  });

  it('#395: the assistant’s words streaming after a note’s row (a new block after it): a repeat then starts a new row, never counts on the one above (Fable’s and Carbon’s B1)', async () => {
    const t = setup();
    const { s } = await hostOf(t);
    (s as unknown as { thread: unknown }).thread = { id: 'th1' };
    alert();
    const first = (s as unknown as { messages: { id: string }[] }).messages.at(-1)!;
    // onText, as it starts a block: its words go after the chat's last item (the row), on the reply still streaming.
    (s as unknown as { streaming: unknown }).streaming = { id: 'reply', body: { role: 'assistant', text: 'Saved once.', blocks: [{ at: 0, after: first.id }] } };
    alert();
    await vi.waitFor(async () => expect(await rows(t)).toEqual([ALERT, ALERT]));
  });

  it('#395: an image being made after a note’s row moves past it too: a repeat starts a new row (round 2)', async () => {
    const t = setup();
    const { s } = await hostOf(t);
    (s as unknown as { thread: unknown }).thread = { id: 'th1' };
    alert();
    (s as unknown as { streaming: unknown }).streaming = { id: 'reply', body: { role: 'assistant', text: '', making: 1 } };
    alert();
    await vi.waitFor(async () => expect(await rows(t)).toEqual([ALERT, ALERT]));
  });

  it('#395: a repeat’s count not yet saved is saved as Chord quits (round 2)', async () => {
    const t = setup();
    const { s } = await hostOf(t);
    (s as unknown as { thread: unknown }).thread = { id: 'th1' };
    const persistence = (t.service as unknown as { persistence: { assistant: (q: { op: string; message?: { body: { times?: number } } }) => Promise<unknown> } }).persistence;
    const real = persistence.assistant.bind(persistence);
    const saved: (number | undefined)[] = [];
    persistence.assistant = async (q) => {
      if (q.op === 'saveMessage') saved.push(q.message?.body.times);
      return real(q);
    };
    alert();
    alert();
    alert();
    expect(saved).toEqual([undefined]);
    // The turn over (this harness's stand-in reply has no body to save).
    (s as unknown as { streaming: unknown }).streaming = null;
    await (t.service as unknown as { quit(): Promise<void> }).quit();
    expect(saved).toContain(3);
  });

  it('#395: the page’s notes past the cap: one not kept said as one (“1 more note … wasn’t kept”), and counted within its lease only (round 2)', async () => {
    const t = setup();
    const { s, host } = await hostOf(t);
    const { stamp } = await import('../../src/main/control/stamp');
    for (let k = 1; k <= 11; k++) leases.deps!.note('dialog', `alert: “Saved ${k}”`);
    await (t.service as unknown as { actingHost(s: unknown): { lease: { begin(node: unknown): Promise<string | null> } } }).actingHost(s).lease.begin({ id: t.mine });
    const since = stamp();
    leases.deps!.note('dialog', 'alert: “Saved 12”');
    const said = host.caught({ id: t.mine }, since);
    expect(said.earlier.at(-1)).toBe('1 more note from the page wasn’t kept');
    expect(said.caught).toEqual(['1 more note from the page wasn’t kept']);
  });

  it('#395: rows are each tab’s: an alert in one tab, the same words in another, then the first again: each tab its own row, the repeat counted on its tab’s (Fable’s SF4; #398)', async () => {
    const t = setup();
    const { s } = await hostOf(t);
    (s as unknown as { thread: unknown }).thread = { id: 'th1' };
    const mine = leases.deps!;
    await (t.service as unknown as { actingHost(s: unknown): { lease: { begin(node: unknown): Promise<string | null> } } }).actingHost(s).lease.begin({ id: t.other });
    const other = leases.deps!;
    mine.note('dialog', 'alert: “Saved”');
    other.note('dialog', 'alert: “Saved”');
    mine.note('dialog', 'alert: “Saved”');
    // Each tab its own row; the first tab's repeat counts on its own, in the same run (#398).
    await vi.waitFor(async () => expect(await rows(t)).toEqual([`${ALERT} ×2`, ALERT]));
  });

  it('#395: the same words after the page went elsewhere: a new row, with its new address (both reviewers’ nit)', async () => {
    const t = setup();
    const { s } = await hostOf(t);
    (s as unknown as { thread: unknown }).thread = { id: 'th1' };
    alert();
    (t.page(t.mine) as unknown as { getURL: () => string }).getURL = () => 'https://game.example/other';
    alert();
    await vi.waitFor(async () => expect(await rows(t)).toEqual([ALERT, ALERT]));
  });

  it('#395: a repeat’s row saved once a push, not once a repeat (both reviewers’ nit)', async () => {
    const t = setup();
    const { s } = await hostOf(t);
    (s as unknown as { thread: unknown }).thread = { id: 'th1' };
    const persistence = (t.service as unknown as { persistence: { assistant: (q: { op: string }) => Promise<unknown> } }).persistence;
    const real = persistence.assistant.bind(persistence);
    let saves = 0;
    persistence.assistant = async (q) => {
      if (q.op === 'saveMessage') saves++;
      return real(q);
    };
    for (let i = 0; i < 25; i++) alert();
    // The row, made; its count saved with the next push (one more), never 24.
    expect(saves).toBe(1);
    await vi.waitFor(() => expect(saves).toBe(2));
    await new Promise((r) => setTimeout(r, 300));
    expect(saves).toBe(2);
  });

  it('#395: Chord’s own notes (a picker, a print, the clipboard) are never crowded out by the page’s; the page’s past 10 kinds said as how many more weren’t kept (Fable’s SF3)', async () => {
    const t = setup();
    const { host } = await hostOf(t);
    for (let k = 1; k <= 12; k++) leases.deps!.note('dialog', `alert: “Saved ${k}”`);
    leases.deps!.note('file', 'a file picker');
    leases.deps!.note('print', '');
    const said = host.caught({ id: t.mine }, Infinity).earlier;
    expect(said).toHaveLength(13);
    expect(said.slice(-3)).toEqual(['2 more notes from the page weren’t kept', PICKER, PRINT]);
  });

  it('#395: a new kind while 100 occurrences wait is kept (Fable’s SF4)', async () => {
    const t = setup();
    const { host } = await hostOf(t);
    for (let i = 0; i < 150; i++) alert();
    leases.deps!.note('file', 'a file picker');
    expect(host.caught({ id: t.mine }, Infinity).earlier).toEqual([`${ALERT} (150 times)`, PICKER]);
  });

  it('#395: 100 occurrences from before a step, then the step’s own alert: the step hears its own, never folded onto the earlier one (Carbon’s case)', async () => {
    const t = setup();
    const { s, host } = await hostOf(t);
    const { stamp } = await import('../../src/main/control/stamp');
    for (let i = 0; i < 120; i++) alert();
    // The next step: its lease, then its start.
    await (t.service as unknown as { actingHost(s: unknown): { lease: { begin(node: unknown): Promise<string | null> } } }).actingHost(s).lease.begin({ id: t.mine });
    const since = stamp();
    alert();
    expect(host.caught({ id: t.mine }, since)).toEqual({ caught: [ALERT], earlier: [`${ALERT} (120 times)`] });
  });

  /** #398: alert number i, its own words. */
  const alertN = (i: number, deps = leases.deps!) => deps.note('dialog', `alert: “${i}”`);
  const alertText = (i: number) => `The page showed an alert (alert: “${i}”); it was closed`;
  /** #398: the chat's state, a chat thread on it. */
  const chatOf = async (t: ReturnType<typeof setup>) => {
    const { s, host } = await hostOf(t);
    (s as unknown as { thread: unknown }).thread = { id: 'th1' };
    return { s: s as unknown as { messages: { id: string; body: Record<string, unknown> }[]; streaming: unknown }, host };
  };

  it('#398: A and B alternating 100 times each: two rows, each with its count (a repeat counts on its row anywhere in the run)', async () => {
    const t = setup();
    await chatOf(t);
    for (let i = 0; i < 100; i++) {
      leases.deps!.note('dialog', 'alert: “A”');
      leases.deps!.note('dialog', 'alert: “B”');
    }
    await vi.waitFor(async () => expect(await rows(t)).toEqual([`${'The page showed an alert (alert: “A”); it was closed'} ×100`, `${'The page showed an alert (alert: “B”); it was closed'} ×100`]));
  });

  it('#398: 500 different alerts: 20 rows, then one row with how many more (“480 more notes from this page”); the model still hears them as #395 caps them', async () => {
    const t = setup();
    const { host } = await chatOf(t);
    for (let i = 0; i < 500; i++) alertN(i);
    await vi.waitFor(async () => {
      const said = await rows(t);
      expect(said).toHaveLength(21);
      expect(said.slice(0, 20)).toEqual(Array.from({ length: 20 }, (_, i) => alertText(i)));
      expect(said[20]).toBe('480 more notes from this page');
    });
    // Only the chat's rows are folded: the model's notes, as #395 says them.
    const heard = host.caught({ id: t.mine }, Infinity).earlier;
    expect(heard.slice(0, 10)).toEqual(Array.from({ length: 10 }, (_, i) => alertText(i)));
    expect(heard[10]).toBe('490 more notes from the page weren’t kept');
  });

  it('#412: Chord’s own notes after 20 of the page’s (a picker, a print, the clipboard): rows of their own, never folded into “N more” (Carbon’s SF1)', async () => {
    const t = setup();
    await chatOf(t);
    for (let i = 0; i < 20; i++) alertN(i);
    leases.deps!.note('file', 'a file picker');
    leases.deps!.note('print', '');
    leases.deps!.note('clipboard', 'not put back');
    alertN(20);
    await vi.waitFor(async () => {
      const said = await rows(t);
      expect(said.slice(20)).toEqual([PICKER, PRINT, 'The page copied something to your clipboard while the assistant acted, and Chord couldn’t put back what you had; check it before you paste', '1 more note from this page']);
    });
  });

  it('#412: the “more” row carries its count as a flag (more), its words Chord’s', async () => {
    const t = setup();
    const { s } = await chatOf(t);
    for (let i = 0; i < 23; i++) alertN(i);
    await vi.waitFor(() => expect(s.messages.at(-1)!.body).toMatchObject({ summary: '3 more notes from this page', more: 3 }));
  });

  it('#412: a fill card between two alerts breaks the run, as the chat shows it (Carbon’s SF3)', async () => {
    const t = setup();
    const { s } = await chatOf(t);
    leases.deps!.note('dialog', 'alert: “A”');
    s.messages.push({ id: 'fill', body: { role: 'tool', tool: 'propose_fill', summary: 'Proposed 2 fields', detail: '', ok: true, fill: { formId: 'f', fields: [] } } } as never);
    leases.deps!.note('dialog', 'alert: “A”');
    await vi.waitFor(async () => expect(await rows(t)).toEqual(['The page showed an alert (alert: “A”); it was closed', 'The page showed an alert (alert: “A”); it was closed']));
    // Past the cap too (the two A rows count: 18 more fill it, 2 go in its more row): a more row after the card, its own.
    for (let i = 0; i < 20; i++) alertN(i);
    s.messages.push({ id: 'fill2', body: { role: 'tool', tool: 'propose_fill', summary: 'Proposed 2 fields', detail: '', ok: true, fill: { formId: 'f', fields: [] } } } as never);
    alertN(99);
    await vi.waitFor(async () => expect((await rows(t)).filter((r) => r?.endsWith('from this page'))).toEqual(['2 more notes from this page', '1 more note from this page']));
  });

  it('#412: past the cap, the assistant’s words, then more: the first more row keeps its count, a new one after the words (Carbon’s SF4)', async () => {
    const t = setup();
    const { s } = await chatOf(t);
    for (let i = 0; i < 25; i++) alertN(i);
    const more = s.messages.at(-1)!;
    s.streaming = { id: 'reply', body: { role: 'assistant', text: 'Many alerts.', blocks: [{ at: 0, after: more.id }] } };
    alertN(25);
    alertN(26);
    await vi.waitFor(async () => expect((await rows(t)).filter((r) => r?.endsWith('from this page'))).toEqual(['5 more notes from this page', '2 more notes from this page']));
  });

  it('#412: two tabs past 20 in one turn: each its own “more” row and count; a closed tab’s is let go of (Carbon’s SF4)', async () => {
    const t = setup();
    const { s } = await chatOf(t);
    const mine = leases.deps!;
    await (t.service as unknown as { actingHost(s: unknown): { lease: { begin(node: unknown): Promise<string | null> } } }).actingHost(s).lease.begin({ id: t.other });
    const other = leases.deps!;
    for (let i = 0; i < 25; i++) alertN(i, mine);
    for (let i = 0; i < 23; i++) alertN(i, other);
    await vi.waitFor(async () => expect((await rows(t)).filter((r) => r?.endsWith('from this page'))).toEqual(['5 more notes from this page', '3 more notes from this page']));
    t.store.dispatch({ t: 'tab.close', windowId: 'w1', nodeId: t.mine });
    alertN(50, other);
    expect((s as unknown as { moreRows: Map<string, unknown> }).moreRows.has(t.mine)).toBe(false);
  });

  it('#398: one past the cap: “1 more note from this page”', async () => {
    const t = setup();
    await chatOf(t);
    for (let i = 0; i < 21; i++) alertN(i);
    await vi.waitFor(async () => expect((await rows(t)).at(-1)).toBe('1 more note from this page'));
  });

  it('#398: a page whose own words read like the row (“37 more notes from this page”) is its own note, never the count', async () => {
    const t = setup();
    await chatOf(t);
    leases.deps!.note('dialog', 'alert: “37 more notes from this page”');
    await vi.waitFor(async () => expect(await rows(t)).toEqual(['The page showed an alert (alert: “37 more notes from this page”); it was closed']));
  });

  it('#398: the assistant’s words between: a repeat after them starts a new row, never one above them (#395’s rule)', async () => {
    const t = setup();
    const { s } = await chatOf(t);
    leases.deps!.note('dialog', 'alert: “A”');
    leases.deps!.note('dialog', 'alert: “B”');
    const b = s.messages.at(-1)!;
    s.streaming = { id: 'reply', body: { role: 'assistant', text: 'Two alerts.', blocks: [{ at: 0, after: b.id }] } };
    leases.deps!.note('dialog', 'alert: “A”');
    await vi.waitFor(async () => expect(await rows(t)).toEqual(['The page showed an alert (alert: “A”); it was closed', 'The page showed an alert (alert: “B”); it was closed', 'The page showed an alert (alert: “A”); it was closed']));
  });

  it('#398: the cap starts again at your next message, and is each tab’s', async () => {
    const t = setup();
    const { s } = await chatOf(t);
    for (let i = 0; i < 25; i++) alertN(i);
    s.messages.push({ id: 'u2', body: { role: 'user', text: 'again', attachments: [] } } as never);
    for (let i = 100; i < 105; i++) alertN(i);
    await (t.service as unknown as { actingHost(s: unknown): { lease: { begin(node: unknown): Promise<string | null> } } }).actingHost(s).lease.begin({ id: t.other });
    for (let i = 200; i < 203; i++) alertN(i);
    await vi.waitFor(async () => {
      const said = await rows(t);
      // 20 + the more row, then 5 after your message, then the other tab's 3.
      expect(said).toHaveLength(21 + 5 + 3);
      expect(said[20]).toBe('5 more notes from this page');
      expect(said.slice(21, 26)).toEqual([100, 101, 102, 103, 104].map(alertText));
    });
  });

  it('#398: the more row’s count saved with the push, and as Chord quits (as #395’s counts are), its words Chord’s own', async () => {
    const t = setup();
    const { s } = await chatOf(t);
    const persistence = (t.service as unknown as { persistence: { assistant: (q: { op: string; message?: { body: { summary?: string } } }) => Promise<unknown> } }).persistence;
    const real = persistence.assistant.bind(persistence);
    const saved: (string | undefined)[] = [];
    persistence.assistant = async (q) => {
      if (q.op === 'saveMessage') saved.push(q.message?.body.summary);
      return real(q);
    };
    for (let i = 0; i < 30; i++) alertN(i);
    // 20 rows and the more row, each saved as made; its count not yet.
    expect(saved).toHaveLength(21);
    expect(saved.at(-1)).toBe('1 more note from this page');
    s.streaming = null;
    await (t.service as unknown as { quit(): Promise<void> }).quit();
    expect(saved.at(-1)).toBe('10 more notes from this page');
  });

  it('#371: repeats on both sides of a step’s start: each list counts its own', async () => {
    const t = setup();
    const { host } = await hostOf(t);
    const { stamp } = await import('../../src/main/control/stamp');
    alert();
    alert();
    const since = stamp();
    for (let i = 0; i < 3; i++) alert();
    expect(host.caught({ id: t.mine }, since)).toEqual({ caught: [`${ALERT} (3 times)`], earlier: [`${ALERT} (2 times)`] });
  });

  it('#371: 1,000 alerts: at most 100 kept, the count still true; 12 kinds: the first 10 kept, never one lost to repeats', async () => {
    const t = setup();
    const { s, host } = await hostOf(t);
    for (let i = 0; i < 1000; i++) alert();
    expect(((s as unknown as { caught: Map<string, unknown[]> }).caught.get(t.mine) ?? []).length).toBeLessThanOrEqual(100);
    expect(host.caught({ id: t.mine }, Infinity).earlier).toEqual([`${ALERT} (1000 times)`]);
    for (let i = 0; i < 30; i++) alert();
    for (let k = 1; k <= 11; k++) leases.deps!.note('dialog', `alert: “Saved ${k}”`);
    const kinds = host.caught({ id: t.mine }, Infinity).earlier;
    // Ten kinds of the page's words, then how many more weren't kept (#395).
    expect(kinds).toHaveLength(11);
    expect(kinds[0]).toBe(`${ALERT} (30 times)`);
    expect(kinds[9]).toBe('The page showed an alert (alert: “Saved 9”); it was closed');
    expect(kinds[10]).toBe('2 more notes from the page weren’t kept');
  });

  it('#371: a page’s own words that end like a count never pass for one: Chord’s count comes after Chord’s own words, last', async () => {
    const t = setup();
    const { host } = await hostOf(t);
    const forged = 'The page showed an alert (alert: “Saved (99 times)”); it was closed';
    leases.deps!.note('dialog', 'alert: “Saved (99 times)”');
    expect(host.caught({ id: t.mine }, Infinity).earlier).toEqual([forged]);
    leases.deps!.note('dialog', 'alert: “Saved (99 times)”');
    leases.deps!.note('dialog', 'alert: “Saved (99 times)”');
    const [said] = host.caught({ id: t.mine }, Infinity).earlier;
    expect(said).toBe(`${forged} (2 times)`);
    // Every note ends in Chord's own words: the page's are always inside them.
    expect(said!.endsWith('; it was closed (2 times)')).toBe(true);
  });

  it('#371: two prints in one list are said once, never with a count (#346)', async () => {
    const t = setup();
    const { host } = await hostOf(t);
    leases.deps!.note('print', '');
    leases.deps!.note('print', '');
    expect(host.caught({ id: t.mine }, Infinity).earlier).toEqual([PRINT]);
  });

  it('#348: a closed tab’s notes don’t stay behind (N2)', async () => {
    const t = setup();
    const { s, host } = await hostOf(t);
    // A chat to put rows in (#395: their bookkeeping is pruned too).
    (s as unknown as { thread: unknown }).thread = { id: 'th1' };
    leases.deps!.note('file', 'a file picker');
    t.store.dispatch({ t: 'tab.close', windowId: 'w1', nodeId: t.mine });
    leases.deps!.note('file', 'a file picker');
    expect((s as unknown as { caught: Map<string, unknown> }).caught.has(t.mine)).toBe(false);
    // Nor its chat row's (#395, both reviewers' nit), nor its lease's start (round 2).
    expect((s as unknown as { noteRows: Map<string, unknown> }).noteRows.has(t.mine)).toBe(false);
    expect((s as unknown as { leaseStarts: Map<string, unknown> }).leaseStarts.has(t.mine)).toBe(false);
    void host;
  });

  it('#338: a print note is waiting for the tab’s next result once, however many actions printed before it was read; read, the next one is said again (Fable’s SF1 on #346)', async () => {
    const t = setup();
    const s = await t.turn();
    const host = (t.service as unknown as { actingHost(s: unknown): { lease: { begin(node: unknown): Promise<string | null> }; caught(node: unknown, since: number): { caught: string[]; earlier: string[] } } }).actingHost(s);
    await host.lease.begin({ id: t.mine });
    const print = 'The page tried to print while the assistant acted; Chord didn’t print it';
    leases.deps!.note('print', '');
    leases.deps!.note('file', 'a file picker');
    leases.deps!.note('print', '');
    expect(host.caught({ id: t.mine }, Infinity).earlier).toEqual([print, 'The page tried to open a file picker; it wasn’t shown']);
    leases.deps!.note('print', '');
    expect(host.caught({ id: t.mine }, Infinity).earlier).toEqual([print]);
  });
});

describe('Quitting with replies in flight (#684)', () => {
  /** Two chats, each with a reply in flight and a provider process; `save` answers chord-data's side of a save. */
  const replying = async (save: () => Promise<unknown>) => {
    const t = setup(true, { c2: {} });
    const order: string[] = [];
    const inner = t.service as unknown as { persistence: { assistant(op: { op: string; message?: { id: string; body: { status?: string; text: string } } }): Promise<unknown> }; live: Map<string, unknown>; finishTurn(s: unknown, o: unknown): Promise<void> };
    const states = [await t.inner.stateFor('c1'), await t.inner.stateFor('c2')] as unknown as { streaming: unknown; thread: unknown; messages: { id: string }[]; queue: string[] }[];
    inner.persistence = {
      assistant: (op) => {
        if (op.op !== 'saveMessage') return Promise.resolve({ threads: [] });
        order.push(`save ${op.message!.id} ${op.message!.body.status}`);
        return save().then((r) => (order.push(`saved ${op.message!.id}`), r));
      },
    };
    states.forEach((s, i) => {
      s.thread = { id: `th${i}`, provider: 'codex' };
      s.streaming = { id: `reply${i}`, threadId: `th${i}`, createdAt: 0, body: { role: 'assistant', text: 'Half an ans', status: 'streaming' } };
      inner.live.set(`th${i}`, {
        idle: undefined,
        turn: { reply: `reply${i}`, dropped: false },
        // A process killed says so as a failed exit, as Codex's does.
        session: { close: () => (order.push(`ended th${i}`), void inner.finishTurn(s, { status: 'error', error: { kind: 'other', message: 'exited' } })) },
      });
    });
    const quit = () => quitInOrder({ parts: { assistant: () => t.service.quit() }, close: async () => void order.push('close'), quit: () => void order.push('quit') });
    return { order, states, quit };
  };
  const asked = ['save reply0 interrupted', 'save reply1 interrupted', 'ended th0', 'ended th1'];

  it('chord-data answers: each reply is saved as interrupted, once, before it closes', async () => {
    const t = await replying(async () => ({}));
    await t.quit();
    expect(t.order).toEqual([...asked, 'saved reply0', 'saved reply1', 'close', 'quit']);
    // On screen as it was until the window goes.
    expect(t.states[0]!.messages.at(-1)!.id).toBe('reply0');
  });

  it('a provider being started as quitting begins is never run: no process outlives Chord', async () => {
    const t = setup();
    const s = (await t.inner.stateFor('c1')) as unknown as { thread: unknown };
    s.thread = { id: 'th', provider: 'codex', model: null, providerSessionId: null };
    const inner = t.service as unknown as { statuses: unknown; launches: unknown; live: Map<string, unknown>; opened: Promise<void>; sessionFor(s: unknown): Promise<unknown> };
    await inner.opened;
    inner.statuses = { codex: { installed: true } };
    inner.launches = { codex: { command: process.execPath, args: ['-e', ''], env: {} } };
    const starting = inner.sessionFor(s);
    await t.service.quit();
    expect(await starting).toBeNull();
    expect(inner.live.size).toBe(0);
  });

  /** A chat whose provider could start, and every message saved, by role and status; `hold` keeps one save unanswered until it's let go. */
  const chatting = async (hold: (body: { role: string; status?: string }) => boolean) => {
    const t = setup();
    const state = (await t.inner.stateFor('c1')) as unknown as { thread: unknown; windowId: string | null; streaming: unknown; queue: string[]; messages: { body: { role: string; status?: string; error?: string } }[] };
    state.thread = { id: 'th', provider: 'codex', model: null, providerSessionId: null };
    const inner = t.service as unknown as { persistence: unknown; statuses: unknown; launches: unknown; opened: Promise<void>; finishTurn(s: unknown, o: unknown): Promise<void> };
    await inner.opened;
    inner.statuses = { codex: { installed: true } };
    inner.launches = { codex: { command: process.execPath, prefix: [], args: [], env: {} } };
    const saves: string[] = [];
    let letGo: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (letGo = resolve));
    let holding = false;
    inner.persistence = {
      assistant: async (op: { op: string; message?: { body: { role: string; status?: string; error?: string } } }) => {
        if (op.op !== 'saveMessage') return { threads: [] };
        const { role, status, error } = op.message!.body;
        saves.push([role, status, error].filter(Boolean).join(' '));
        if (!holding && hold(op.message!.body)) {
          holding = true;
          await held;
        }
        return {};
      },
    };
    return { t, state, inner, saves, letGo, holding: () => holding };
  };

  it('a message sent as quitting begins, still being saved: its reply is interrupted, never saved as a provider that couldn’t start', async () => {
    const c = await chatting((body) => body.role === 'user');
    const sending = c.t.inner.send('w1', c.state, 'Hello');
    await vi.waitFor(() => expect(c.holding()).toBe(true));
    await c.t.service.quit();
    c.letGo();
    await sending;
    expect(c.saves).toEqual(['user', 'assistant interrupted']);
    expect(c.state.messages.at(-1)!.body).toMatchObject({ role: 'assistant', status: 'interrupted' });
  });

  it('a reply being saved as quitting begins, with a follow-up queued: the follow-up isn’t sent', async () => {
    const c = await chatting((body) => body.role === 'assistant');
    c.state.windowId = 'w1';
    c.state.queue.push('And then?');
    c.state.streaming = { id: 'reply', threadId: 'th', createdAt: 0, body: { role: 'assistant', text: 'Done.', status: 'streaming' } };
    const finishing = c.inner.finishTurn(c.state, { status: 'done' });
    await vi.waitFor(() => expect(c.holding()).toBe(true));
    await c.t.service.quit();
    c.letGo();
    await finishing;
    // A send not awaited would have saved its message by now.
    await new Promise((resolve) => setImmediate(resolve));
    expect(c.saves).toEqual(['assistant done']);
    expect(c.state.messages.map((m) => m.body.role)).toEqual(['assistant']);
  });

  it('chord-data never answers: every save is asked for and every process ended at once, and Chord still closes it and quits, at the limit', async () => {
    const t = await replying(() => new Promise(() => undefined));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      void t.quit();
      expect(t.order).toEqual(asked);
      await vi.advanceTimersByTimeAsync(QUIT_LIMIT_MS - 1);
      expect(t.order).toEqual(asked);
      await vi.advanceTimersByTimeAsync(1);
      expect(t.order).toEqual([...asked, 'close', 'quit']);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });
});
