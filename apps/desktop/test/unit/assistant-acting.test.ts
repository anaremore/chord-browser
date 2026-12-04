/**
 * The assistant acting in a tab of yours (S18 M2e-2a): where it may act (the message's tab, on screen alone, never an
 * agent's), the lease on the tab's debugger and send hold, and the cards it shows in the chat.
 */
import { EventEmitter } from 'node:events';
import { assistantTools, emptyState, nodeOf, TabRefs, type NodeId, type State, type TabNode } from '@chord/core';
import type { WebContents } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DuetChat, DuetHost } from '../../src/main/assistant/scope';
import type { SendHoldDeps } from '../../src/main/control/sends';

/** #608 (S6): pages by their DevTools target id, as Electron's webContents.fromDevToolsTargetId finds them. */
const devtoolsPages = vi.hoisted(() => new Map<string, object>());
vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false }, shell: {}, clipboard: {}, BrowserWindow: class {}, WebContentsView: class {}, net: {}, nativeImage: {}, ClipboardItem: class {}, webContents: { fromDevToolsTargetId: (id: string) => devtoolsPages.get(id) } }));
const { AGENT_TAB_REFUSALS, duetScope, USER_TAB_REFUSALS } = await import('../../src/main/assistant/scope');
const { releaseToken } = await import('../../src/main/dialog-release');
const { ControlAgent } = await import('../../src/main/control/gate');
const { Store } = await import('../../src/main/store');
const watch = await import('../../src/main/control/user-watch');
const { setReachGroup } = await import('../../src/main/control/reach');
setReachGroup(() => []);
const { AFTER_MS, askUserTabDownload, closeTokenOf, COMMAND_MS, endUserLease, onUserLease, onUserLeaseEnd, printTokenOf, PRINT_HOLD_MS, userLeaseLost, userTabActing, userTabCatching, userTabGoing, userTabPutBack, TAIL_MS } = watch;
const { CLOSE_HOLD_WORLD, closeBinding, closeHold, PRINT_HOLD_WORLD, printAsks, printBinding, printHold, printUntil } = await import('../../src/main/agents/agent-scripts');
/** Each action's own end, by tab, as its begin handed it (round 3 of #147: an end belongs to its own lease). */
const actionEnds = new Map<object, (() => void)[]>();
const beginUserAction = async (...args: Parameters<typeof watch.beginUserAction>) => {
  const action = await watch.beginUserAction(...args);
  if (action.begun === 'on') actionEnds.set(args[0], [...(actionEnds.get(args[0]) ?? []), action.end]);
  return action.begun;
};
/** The oldest action still under way in the tab, ended. */
const endUserAction = (contents: object) => actionEnds.get(contents)?.shift()?.();
const { actCard, downloadShown, outlivesTurn, plainNote } = await import('../../src/main/assistant/service');

afterEach(() => vi.useRealTimers());

const theme = { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' as const };

function setup() {
  const state: State = emptyState();
  state.chords['c1'] = { id: 'c1', profileId: 'default', name: 'Personal', icon: '✦', theme, rank: 'a0', createdAt: 0 };
  state.chords['ag'] = { id: 'ag', profileId: 'default', name: 'Claude Code', icon: '✳', theme, rank: 'a1', createdAt: 1, agent: { name: 'Claude Code' } };
  state.windows['w1'] = { id: 'w1', activeChordId: 'c1', activeTab: { c1: null }, sidebar: 'docked', sidebarWidth: 248, bounds: null };
  const store = new Store(state);
  store.dispatch({ t: 'tab.open', windowId: 'w1', url: 'https://game.example/table' });
  const mine = store.state.windows['w1']!.activeTab['c1']!;
  store.dispatch({ t: 'tab.open', windowId: 'w1', url: 'https://shop.example/', background: true });
  const other = Object.values(store.state.nodes).flatMap((b) => Object.values(b)).find((n) => n.kind === 'tab' && n.id !== mine)!.id;
  store.dispatch({ t: 'agent.tab.add', chordId: 'ag', nodeId: 'a1', url: 'https://shop.example/checkout' });
  const chat: DuetChat = {
    chordId: 'c1',
    thread: null,
    refs: new TabRefs<NodeId>('t'),
    attached: new Set(),
    pointed: new Set(),
    actTab: { nodeId: mine, windowId: 'w1' },
    actEnded: null,
    elsewhere: false,
    readFrom: new Set(),
    listed: new Set(),
    windowId: 'w1',
    control: new ControlAgent('chat:1', async () => 'once'),
    pdfs: new Map(),
    form: null,
    nextField: 1,
    read: new Set(),
  };
  const looks = { on: true, alone: true };
  const lease = { begin: async () => null, end: () => undefined, going: () => undefined };
  const host = {
    browser: { store } as unknown as DuetHost['browser'],
    settings: () => ({ readsNothing: false, neverSites: [] }),
    readable: () => true,
    agentOf: (node: TabNode) => store.state.chords[node.chordId]?.agent?.name ?? null,
    activeTab: () => nodeOf(store.state, store.state.windows['w1']!.activeTab['c1']!) as TabNode,
    activity: async () => undefined,
    search: async () => [],
    fills: () => ({ refuse: () => null, show: async () => undefined }),
    acting: () => ({
      on: () => looks.on,
      offScreen: (node: TabNode) => (!looks.alone ? 'its window was minimized' : store.state.windows['w1']!.activeTab['c1'] === node.id ? null : 'another tab is on screen in its window'),
      siteOf: (url: string) => new URL(url).hostname,
      siteAllowed: () => false,
      keepSite: () => undefined,
      doing: () => undefined,
      lease,
    }),
  } satisfies DuetHost;
  const tab = (id: string) => nodeOf(store.state, id) as TabNode;
  return { store, chat, looks, scope: duetScope(chat, host, true), mine, other, tab };
}

describe('Where the assistant may act (S18 M2e-2a, A1)', () => {
  it('only the message’s tab, while it’s on screen alone; never an agent’s; switching away ends it for the message', () => {
    // [what, set up, the tab asked about, the refusal or null]
    const rows: [string, (t: ReturnType<typeof setup>) => void, (t: ReturnType<typeof setup>) => string, (t: ReturnType<typeof setup>) => string | null][] = [
      ['the message’s tab, on screen', () => undefined, (t) => t.mine, () => null],
      ['another tab of yours', () => undefined, (t) => t.other, () => USER_TAB_REFUSALS.notThatTab('https://game.example/table')],
      ['an agent’s tab', () => undefined, () => 'a1', () => AGENT_TAB_REFUSALS.act('Claude Code')],
      ['no message (between turns)', (t) => void (t.chat.actTab = null), (t) => t.mine, () => USER_TAB_REFUSALS.noMessage],
      ['acting turned off', (t) => void (t.looks.on = false), (t) => t.mine, () => USER_TAB_REFUSALS.off],
      ['the window minimized, or Peek over it: over for the message, saying which', (t) => void (t.looks.alone = false), (t) => t.mine, () => USER_TAB_REFUSALS.switched('its window was minimized')],
      ['you switched to another tab', (t) => t.store.dispatch({ t: 'tab.activate', windowId: 'w1', nodeId: t.other }), (t) => t.mine, () => USER_TAB_REFUSALS.switched('another tab is on screen in its window')],
      ['you used the tab', (t) => void (t.chat.actEnded = USER_TAB_REFUSALS.tookOver), (t) => t.mine, () => USER_TAB_REFUSALS.tookOver],
      // The M2 coverage audit: shown in a split, never acted in (said, not latched: you may close the split).
      ['the tab’s page asking you something (#240): not for good', (t) => t.store.dispatch({ t: 'tab.live', nodeId: t.mine, live: { asking: true } }), (t) => t.mine, () => USER_TAB_REFUSALS.asking],
      ['the message’s tab in a split', (t) => t.store.dispatch({ t: 'split.add', windowId: 'w1', withId: t.mine, nodeId: t.other }), (t) => t.mine, () => USER_TAB_REFUSALS.split],
    ];
    for (const [what, arrange, which, expected] of rows) {
      const t = setup();
      arrange(t);
      const node = t.tab(which(t));
      expect(t.scope.act!.mayAct(node), what).toBe(expected(t));
    }
  });

  it('never batch nor wait_for: outside agents’ alone, by the list it’s given and by its scope (M2g-1 beside M2e-2c)', () => {
    const names = assistantTools(true, true).map((t) => t.name);
    expect(names).toContain('click');
    expect(names).not.toContain('wait_for');
    expect(names).not.toContain('batch');
    expect((setup().scope as { waits?: boolean }).waits).toBeFalsy();
  });

  it('leaving the site asks, every time, with the address; the same site doesn’t (M2e-2c, B3)', () => {
    const t = setup();
    const leaving = t.scope.act!.leaving!;
    expect(leaving('https://game.example/table', 'https://game.example/rules')).toBe(false);
    expect(leaving('https://game.example/table', 'https://tracker.example/collect?q=secret')).toBe(true);
    expect(leaving('https://game.example/table', 'mailto:someone@example.test')).toBe(true);
    // From https to plain http on the same site is leaving too: what it carries goes in the clear (Neon's SF5 on #151).
    expect(leaving('https://game.example/table', 'http://game.example/collect?q=secret')).toBe(true);
    expect(leaving('http://game.example/table', 'https://game.example/rules')).toBe(false);
  });

  it('what taints is what it read, by site: the same tab read on another site, other tabs listed (Neon’s B3 on #151)', () => {
    const here = 'https://game.example/table';
    // [what, set up, whether its typing asks]
    const rows: [string, (t: ReturnType<typeof setup>) => void, boolean][] = [
      ['this tab, read here', (t) => (t.chat.read.add(t.mine), t.chat.readFrom!.add('https://game.example')), false],
      ['this tab, read when it was on another site', (t) => (t.chat.read.add(t.mine), t.chat.readFrom!.add('https://mail.example')), true],
      ['the list of tabs, with another tab in it', (t) => t.chat.listed!.add(t.other), true],
      ['the list of tabs, with only this one', (t) => t.chat.listed!.add(t.mine), false],
      ['something from elsewhere (history, an image, an earlier session)', (t) => void (t.chat.elsewhere = true), true],
    ];
    for (const [what, arrange, asks] of rows) {
      const t = setup();
      arrange(t);
      expect(t.scope.act!.typeAsks!(t.tab(t.mine), here), what).toBe(asks);
    }
  });

  it('a chat that read anything but the tab it acts on shows what it types first (M2e-2c, B3; the owner’s answer 6)', () => {
    const t = setup();
    const asks = () => t.scope.act!.typeAsks!(t.tab(t.mine), 'https://game.example/table');
    expect(asks()).toBe(false);
    // It read the tab it acts on: nothing to show.
    t.chat.read.add(t.mine);
    expect(asks()).toBe(false);
    // Another tab of yours, read in this chat (or an attached one, or an agent's you pointed at).
    t.chat.read.add(t.other);
    expect(asks()).toBe(true);
    // History or the archive, searched.
    const u = setup();
    u.chat.elsewhere = true;
    expect(u.scope.act!.typeAsks!(u.tab(u.mine), 'https://game.example/table')).toBe(true);
  });

  it('searching history or the archive marks the chat as having read elsewhere (Claude’s review of #151: a gate only the E2E caught)', async () => {
    const t = setup();
    await t.scope.search!('search_history', 'order');
    expect(t.chat.elsewhere).toBe(true);
    expect(t.scope.act!.typeAsks!(t.tab(t.mine), 'https://game.example/table')).toBe(true);
  });

  it('once off screen, not back for the rest of the message: switching back doesn’t let it act again', () => {
    const t = setup();
    t.store.dispatch({ t: 'tab.activate', windowId: 'w1', nodeId: t.other });
    const gone = USER_TAB_REFUSALS.switched('another tab is on screen in its window');
    expect(t.scope.act!.mayAct(t.tab(t.mine))).toBe(gone);
    t.store.dispatch({ t: 'tab.activate', windowId: 'w1', nodeId: t.mine });
    expect(t.scope.act!.mayAct(t.tab(t.mine))).toBe(gone);
  });
});

/** A tab of yours, with a debugger nobody has attached. */
function yourTab() {
  const debug = new EventEmitter();
  let attached = false;
  const sent: [string, string, string | undefined, unknown][] = [];
  let scripts = 0;
  let printSessions = 0;
  let serviceWorkerOn = false;
  Object.assign(debug, {
    isAttached: () => attached,
    attach: () => void (attached = true),
    detach: () => {
      attached = false;
      serviceWorkerOn = false;
      debug.emit('detach', {}, 'target closed');
    },
    sendCommand: async (method: string, params: { requestId?: string }, sessionId?: string) => {
      sent.push([method, params?.requestId ?? '', sessionId, params]);
      // #338: each print script's own name, for its removal; the page's own target, and the lease's session on it.
      if (method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: `script-${++scripts}` };
      if (method === 'Target.getTargetInfo') return { targetInfo: { targetId: 'the-page', type: 'page', browserContextId: 'ctx' } };
      if (method === 'Target.attachToTarget') return { sessionId: `print-${++printSessions}` };
      // #608: no service workers: their lists come right after the answer, as Chromium sends them, and only as the
      // domain turns on (a second enable while it's on gets none: #618 r2).
      if (method === 'ServiceWorker.disable') serviceWorkerOn = false;
      if (method === 'ServiceWorker.enable' && !serviceWorkerOn && (serviceWorkerOn = true)) queueMicrotask(() => void (debug.emit('message', {}, 'ServiceWorker.workerRegistrationUpdated', { registrations: [] }), debug.emit('message', {}, 'ServiceWorker.workerVersionUpdated', { versions: [] })));
      return undefined;
    },
  });
  /** #627 r4: whether the tab is loading, as the browser says (WebContents.isLoading). */
  let loading = false;
  /** #624: what ran in the page's isolated worlds (the gesture, the close as asked): its code, and with a gesture. */
  const inPage: { code: string; gesture: boolean }[] = [];
  let hadGesture = false;
  const executeJavaScriptInIsolatedWorld = async (_world: number, [{ code }]: [{ code: string }], gesture = false) => {
    inPage.push({ code, gesture });
    if (code.includes('hasBeenActive')) return hadGesture;
    if (gesture) hadGesture = true;
    return 0;
  };
  const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false, getURL: () => 'https://game.example/table', debugger: debug, isLoading: () => loading, executeJavaScriptInIsolatedWorld, mainFrame: (() => { const f = { origin: 'https://game.example', processId: 1, url: 'https://game.example/table' }; return Object.assign(f, { framesInSubtree: [f] }); })() }) as unknown as WebContents;
  const post = (requestId: string) => debug.emit('message', {}, 'Fetch.requestPaused', { requestId, request: { method: 'POST', url: 'https://game.example/move' }, resourceType: 'XHR' });
  const how = (requestId: string) => sent.find(([m, id]) => id === requestId && m.startsWith('Fetch.'))?.[0] ?? 'held';
  const notes: string[] = [];
  let clip = 'yours';
  /** The lease's deps with what M2e-2b's catches say (notes) and the clipboard as this tab's test sets it. */
  /** Whether what's on the clipboard can be put back (false: it held files). */
  let restorable = true;
  const tabDeps = (ask: SendHoldDeps['ask'] = async () => 'once') => ({
    ...deps(ask),
    note: (what: string, detail: string) => void notes.push(`${what}: ${detail}`),
    clipboard: { snapshot: async () => ({ text: clip }), same: async (s: unknown) => (s as { text: string }).text === clip, restore: async (s: unknown) => (restorable ? ((clip = (s as { text: string }).text), true) : false) },
  });
  /** The page copies (its copy event, from the preload): the clipboard is the page's now. */
  const pageCopies = (text: string) => {
    clip = text;
    watch.userTabCopied(contents);
  };
  const bypass = () => sent.filter(([m]) => m === 'Network.setBypassServiceWorker').at(-1)?.[3];
  return { contents, debug, sent, post, how, notes, inPage, loading: (v: boolean) => void (loading = v), deps: tabDeps, bypass, pageCopies, clip: { get: () => clip, set: (text: string) => void (clip = text), unrestorable: () => void (restorable = false) }, attached: () => attached };
}

const deps = (ask: SendHoldDeps['ask'] = async () => 'once') => ({ siteOf: (u: string) => new URL(u).origin, ask, note: () => undefined, askDownload: async () => false, siteOfPage: (u: string) => new URL(u).hostname });

describe('The lease on a tab of yours (S18 M2e-2a, C1)', () => {
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it('on for an action: the debugger, Fetch (requests only) and its catches on; what the page sends held and asked about for a moment after, then yours; off once its click can set nothing off (M2e-2b)', async () => {
    vi.useFakeTimers();
    const t = yourTab();
    const asked: string[][] = [];
    expect(await beginUserAction(t.contents, 'chat:1', t.deps(async (sites) => (asked.push(sites), 'once')))).toBe('on');
    expect(t.attached()).toBe(true);
    expect(userTabActing(t.contents)).toBe(true);
    expect(t.sent.map(([m]) => m)).toEqual(expect.arrayContaining(['Fetch.enable', 'Target.setAutoAttach', 'Page.setInterceptFileChooserDialog', 'WebAuthn.enable', 'Network.setBypassServiceWorker']));
    expect(t.sent.find(([m]) => m === 'WebAuthn.enable')?.[3]).toEqual({ enableUI: false });
    expect(t.bypass()).toEqual({ bypass: true });
    endUserAction(t.contents);
    // In the moment after the action, what the page sends is still asked about.
    t.post('r1');
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual([['https://game.example']]);
    expect(t.how('r1')).toBe('Fetch.continueRequest');
    // After it, the page's own sends are yours again (no card), but its click can still set things off.
    await vi.advanceTimersByTimeAsync(TAIL_MS + 10);
    t.post('r2');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.how('r2')).toBe('Fetch.continueRequest');
    expect(asked).toHaveLength(1);
    expect(userTabActing(t.contents)).toBe(false);
    expect(userTabCatching(t.contents)).toBe(true);
    await vi.advanceTimersByTimeAsync(AFTER_MS);
    // Let go of: the service worker back first, Chord's own attachment detached, the tab as it always was.
    expect(t.bypass()).toEqual({ bypass: false });
    expect(t.attached()).toBe(false);
    expect(userTabCatching(t.contents)).toBe(false);
  });

  it('what its click sets off is caught and said: a file picker, a dialog; FedCM left alone (Electron has no UI for it) (M2e-2b)', async () => {
    const t = yourTab();
    await beginUserAction(t.contents, 'chat:1', t.deps());
    t.debug.emit('message', {}, 'Page.fileChooserOpened', { mode: 'selectSingle' });
    t.debug.emit('message', {}, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Leave the table?' });
    // Chord's own, after a question whose frame went (#240): never said. A page's words that look like one are.
    const release = releaseToken(t.contents);
    t.debug.emit('message', {}, 'Page.javascriptDialogOpening', { type: 'alert', message: release });
    await tick();
    expect(t.notes).toHaveLength(2);
    expect(t.notes).toEqual(['file: a file picker', 'dialog: confirm: “Leave the table?”']);
    // FedCM is left alone (Electron has no UI for it, and the page's request fails by itself): never enabled, never
    // dismissed (dismissing takes the app down: Neon's B2 on #150, checked in the build's E2E).
    expect(t.sent.some(([m]) => m.startsWith('FedCm.'))).toBe(false);
    endUserLease(t.contents);
  });

  it('#374: you copy while a put-back waits for the page’s copy to settle (your key ends the lease): yours stays, never taken for the page’s and replaced (Neon’s B2a)', async () => {
    vi.useFakeTimers();
    try {
      const t = yourTab();
      await beginUserAction(t.contents, 'chat:1', t.deps());
      t.pageCopies('the page’s');
      const putBack = userTabPutBack(t.contents);
      await vi.advanceTimersByTimeAsync(20);
      // Your Ctrl+C: what you copied is on the clipboard, and your key ends the lease (no owner: your own input).
      t.clip.set('copied by you');
      endUserLease(t.contents);
      await vi.advanceTimersByTimeAsync(200);
      await putBack;
      await vi.advanceTimersByTimeAsync(AFTER_MS + 10);
      expect(t.clip.get()).toBe('copied by you');
      expect(t.notes.filter((n) => n.startsWith('clipboard:'))).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('#374: you copy right after Stop, while the lease’s put-back waits for the page’s copy to settle: yours stays (Neon’s SF-1, round 2)', async () => {
    vi.useFakeTimers();
    try {
      const t = yourTab();
      await beginUserAction(t.contents, 'chat:1', t.deps());
      t.pageCopies('the page’s');
      // Stop: the lease ends, and puts the clipboard back once the page's copy has settled.
      endUserLease(t.contents, 'chat:1');
      await vi.advanceTimersByTimeAsync(20);
      // Your Ctrl+C: the lease is already gone, but its put-back isn't.
      t.clip.set('copied by you');
      endUserLease(t.contents);
      await vi.advanceTimersByTimeAsync(AFTER_MS + 200);
      expect(t.clip.get()).toBe('copied by you');
    } finally {
      vi.useRealTimers();
    }
  });

  it('#374: a copy that can’t be put back is said once, never then also as changed (Neon’s SF-2, Opus’s N-A)', async () => {
    vi.useFakeTimers();
    try {
      const t = yourTab();
      t.clip.unrestorable();
      await beginUserAction(t.contents, 'chat:1', t.deps());
      t.pageCopies('the page’s');
      endUserAction(t.contents);
      await vi.advanceTimersByTimeAsync(100);
      endUserLease(t.contents, 'chat:1');
      await vi.advanceTimersByTimeAsync(AFTER_MS + 200);
      expect(t.notes.filter((n) => n.startsWith('clipboard:'))).toEqual(['clipboard: not put back']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('#374: two put-backs at once (the step’s, and the lease’s end by Stop): one, said once (Neon’s B2b)', async () => {
    vi.useFakeTimers();
    try {
      const t = yourTab();
      let restores = 0;
      const deps = t.deps();
      const clipboard = deps.clipboard!;
      deps.clipboard = { ...clipboard, restore: async (snap: unknown) => (restores++, clipboard.restore(snap)) };
      await beginUserAction(t.contents, 'chat:1', deps);
      t.pageCopies('the page’s');
      const putBack = userTabPutBack(t.contents);
      // Stop meanwhile: the lease ends, and puts the clipboard back too.
      endUserLease(t.contents, 'chat:1');
      await vi.advanceTimersByTimeAsync(200);
      await putBack;
      await vi.advanceTimersByTimeAsync(AFTER_MS + 10);
      expect(t.clip.get()).toBe('yours');
      expect(restores).toBe(1);
      expect(t.notes.filter((n) => n.startsWith('clipboard:'))).toEqual(['clipboard: put back']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('#348: the clipboard put back while the action is still on (its step’s result is built next), its note said then, and once: the action’s end finds nothing more to do', async () => {
    vi.useFakeTimers();
    const t = yourTab();
    await beginUserAction(t.contents, 'chat:1', t.deps());
    t.pageCopies('the page’s');
    const putBack = userTabPutBack(t.contents);
    await vi.advanceTimersByTimeAsync(100);
    await putBack;
    expect(t.clip.get()).toBe('yours');
    expect(t.notes.filter((n) => n.startsWith('clipboard:'))).toEqual(['clipboard: put back']);
    endUserAction(t.contents);
    await vi.advanceTimersByTimeAsync(AFTER_MS + 10);
    expect(t.notes.filter((n) => n.startsWith('clipboard:'))).toEqual(['clipboard: put back']);
  });

  it('the clipboard the page changed in the window is put back; one you change after your own input is yours (M2e-2b)', async () => {
    vi.useFakeTimers();
    const t = yourTab();
    await beginUserAction(t.contents, 'chat:1', t.deps());
    endUserAction(t.contents);
    t.pageCopies('the page’s');
    await vi.advanceTimersByTimeAsync(AFTER_MS + 10);
    expect(t.clip.get()).toBe('yours');
    expect(t.notes).toContain('clipboard: put back');
    const u = yourTab();
    await beginUserAction(u.contents, 'chat:1', u.deps());
    u.clip.set('copied by you');
    endUserLease(u.contents);
    await vi.advanceTimersByTimeAsync(0);
    expect(u.clip.get()).toBe('copied by you');
  });

  it('a page that rewrote itself (its copy report may be stopped): a changed clipboard is the page’s and put back, until the tab has another document (#560 round 1, B1)', async () => {
    vi.useFakeTimers();
    const t = yourTab();
    watch.userTabCopyUnheard(t.contents);
    await beginUserAction(t.contents, 'chat:1', t.deps());
    // The page copies, and stops its copy event before Chord's listener hears it: no report.
    t.clip.set('the page’s, unheard');
    endUserAction(t.contents);
    await vi.advanceTimersByTimeAsync(AFTER_MS + 10);
    expect(t.clip.get()).toBe('yours');
    expect(t.notes.filter((n) => n.startsWith('clipboard:'))).toEqual(['clipboard: put back']);
    // Unchanged: nothing said.
    const u = yourTab();
    watch.userTabCopyUnheard(u.contents);
    await beginUserAction(u.contents, 'chat:1', u.deps());
    endUserAction(u.contents);
    await vi.advanceTimersByTimeAsync(AFTER_MS + 10);
    expect(u.notes.filter((n) => n.startsWith('clipboard:'))).toEqual([]);
    // Another document at the top: heard again, so a change with no report is only said.
    watch.userTabNewDocument(t.contents);
    t.clip.set('yours');
    await beginUserAction(t.contents, 'chat:1', t.deps());
    t.clip.set('copied by you elsewhere');
    endUserAction(t.contents);
    await vi.advanceTimersByTimeAsync(AFTER_MS + 10);
    expect(t.clip.get()).toBe('copied by you elsewhere');
  });

  it('a rewritten page that goes elsewhere during the lease: its clipboard still put back (#560 round 2, NB1)', async () => {
    vi.useFakeTimers();
    const t = yourTab();
    watch.userTabCopyUnheard(t.contents);
    await beginUserAction(t.contents, 'chat:1', t.deps());
    t.clip.set('the page’s, unheard');
    // It navigates: the tab's mark goes, the lease's stays.
    watch.userTabNewDocument(t.contents);
    endUserAction(t.contents);
    await vi.advanceTimersByTimeAsync(AFTER_MS + 10);
    expect(t.clip.get()).toBe('yours');
    expect(t.notes.filter((n) => n.startsWith('clipboard:'))).toEqual(['clipboard: put back']);
    // Marked while the lease is on (rewritten during it): the same.
    const u = yourTab();
    await beginUserAction(u.contents, 'chat:1', u.deps());
    watch.userTabCopyUnheard(u.contents);
    watch.userTabNewDocument(u.contents);
    u.clip.set('the page’s, unheard');
    endUserAction(u.contents);
    await vi.advanceTimersByTimeAsync(AFTER_MS + 10);
    expect(u.clip.get()).toBe('yours');
  });

  it('a rewritten page that lets one copy be heard, then stops the next: what it copied last is put back (#560 round 2, NB2)', async () => {
    vi.useFakeTimers();
    const t = yourTab();
    watch.userTabCopyUnheard(t.contents);
    await beginUserAction(t.contents, 'chat:1', t.deps());
    t.pageCopies('first');
    await vi.advanceTimersByTimeAsync(150);
    t.clip.set('copyme, unheard');
    // Put back as the action ends (its step's result says so), not only once the lease is over.
    endUserAction(t.contents);
    await vi.advanceTimersByTimeAsync(100);
    expect(t.clip.get()).toBe('yours');
    expect(t.notes.filter((n) => n.startsWith('clipboard:'))).toEqual(['clipboard: put back']);
    await vi.advanceTimersByTimeAsync(AFTER_MS + 10);
    expect(t.notes.filter((n) => n.startsWith('clipboard:'))).toEqual(['clipboard: put back']);
  });

  it('#560 round 4 (Fable’s S): a rewritten page’s lease that began while another tab’s was on never puts that tab’s page text back as yours: said as changed', async () => {
    vi.useFakeTimers();
    try {
      // One clipboard: A's.
      const a = yourTab();
      const b = yourTab();
      const shared = a.deps().clipboard!;
      await beginUserAction(a.contents, 'chat:1', a.deps());
      // A's page copies (heard): the clipboard is A's page's text.
      a.pageCopies('A’s page text');
      await vi.advanceTimersByTimeAsync(100);
      // Within a few seconds the assistant acts in B, a page that rewrote itself: its lease starts with A's text.
      watch.userTabCopyUnheard(b.contents);
      await beginUserAction(b.contents, 'chat:2', { ...b.deps(), clipboard: shared });
      // A ends: yours is put back.
      endUserAction(a.contents);
      endUserLease(a.contents, 'chat:1');
      await vi.advanceTimersByTimeAsync(AFTER_MS + 10);
      expect(a.clip.get()).toBe('yours');
      // B ends: never A's text back over yours; said as changed.
      endUserAction(b.contents);
      endUserLease(b.contents, 'chat:2');
      await vi.advanceTimersByTimeAsync(AFTER_MS + 10);
      expect(a.clip.get()).toBe('yours');
      expect(b.notes.filter((n) => n.startsWith('clipboard:'))).toEqual(['clipboard: changed']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('#560 round 4 (N): a page that copies in a loop: its copy is taken within the 1 s cap, never put off for as long as it goes on', async () => {
    vi.useFakeTimers();
    try {
      const t = yourTab();
      await beginUserAction(t.contents, 'chat:1', t.deps());
      // A copy every 30 ms for 2 s.
      let i = 0;
      const loop = setInterval(() => t.pageCopies(`copy ${++i}`), 30);
      // Once the first copy is being taken: the put-back waits for it.
      await vi.advanceTimersByTimeAsync(40);
      let done = false;
      void userTabPutBack(t.contents).then(() => (done = true));
      await vi.advanceTimersByTimeAsync(1_200);
      // Taken by the cap (1 s from the first report), and put back, while the page still copies.
      expect(done).toBe(true);
      clearInterval(loop);
      endUserLease(t.contents, 'chat:1');
      await vi.advanceTimersByTimeAsync(AFTER_MS + 10);
    } finally {
      vi.useRealTimers();
    }
  });

  it('#560 round 4 (N): a tab marked rewritten after its lease ended, before its put-back ran: put back, as a rewritten page’s', async () => {
    vi.useFakeTimers();
    try {
      const t = yourTab();
      await beginUserAction(t.contents, 'chat:1', t.deps());
      // The page copies, its report stopped (not heard).
      t.clip.set('the page’s, unheard');
      endUserLease(t.contents, 'chat:1');
      // Marked now: the lease is over, its put-back still to run.
      watch.userTabCopyUnheard(t.contents);
      await vi.advanceTimersByTimeAsync(AFTER_MS + 10);
      expect(t.clip.get()).toBe('yours');
      expect(t.notes.filter((n) => n.startsWith('clipboard:'))).toEqual(['clipboard: put back']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('#560 round 4 (N): a rewritten page’s copy that can’t be put back (files) is said once, at the step’s end and the lease’s', async () => {
    vi.useFakeTimers();
    try {
      const t = yourTab();
      t.clip.unrestorable();
      watch.userTabCopyUnheard(t.contents);
      await beginUserAction(t.contents, 'chat:1', t.deps());
      t.clip.set('files, unheard');
      endUserAction(t.contents);
      await vi.advanceTimersByTimeAsync(100);
      endUserLease(t.contents, 'chat:1');
      await vi.advanceTimersByTimeAsync(AFTER_MS + 200);
      expect(t.notes.filter((n) => n.startsWith('clipboard:'))).toEqual(['clipboard: not put back']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('two copies 30 ms apart, the second written late: the last one is taken, and put back (#560 round 2, SF1)', async () => {
    vi.useFakeTimers();
    const t = yourTab();
    await beginUserAction(t.contents, 'chat:1', t.deps());
    t.pageCopies('first');
    await vi.advanceTimersByTimeAsync(30);
    // The second's report comes while the first is being taken; its text is written 30 ms later.
    watch.userTabCopied(t.contents);
    await vi.advanceTimersByTimeAsync(30);
    t.clip.set('second');
    endUserAction(t.contents);
    await vi.advanceTimersByTimeAsync(AFTER_MS + 10);
    expect(t.clip.get()).toBe('yours');
    expect(t.notes.filter((n) => n.startsWith('clipboard:'))).toEqual(['clipboard: put back']);
  });

  it('a copy whose page listener writes 150 ms after the event: the report after it is the one taken, and put back (#568)', async () => {
    vi.useFakeTimers();
    const t = yourTab();
    await beginUserAction(t.contents, 'chat:1', t.deps());
    // The event's report; the page's listener writes 150 ms later; the report from the task after the dispatch.
    watch.userTabCopied(t.contents);
    await vi.advanceTimersByTimeAsync(150);
    t.clip.set('the page’s, written late');
    watch.userTabCopied(t.contents);
    endUserAction(t.contents);
    await vi.advanceTimersByTimeAsync(AFTER_MS + 10);
    expect(t.clip.get()).toBe('yours');
    expect(t.notes.filter((n) => n.startsWith('clipboard:'))).toEqual(['clipboard: put back']);
  });

  it('a slow copy whose first snapshot ends after its second: the second is the page’s copy, and put back (#653)', async () => {
    vi.useFakeTimers();
    try {
      const t = yourTab();
      const d = t.deps();
      const snapshot = d.clipboard.snapshot;
      let calls = 0;
      // The lease's own snapshot, then the copy's two: the first of those is read at once, but answers 500 ms later.
      d.clipboard.snapshot = async () => {
        const slow = ++calls === 2;
        const taken = await snapshot();
        if (slow) await new Promise((done) => setTimeout(done, 500));
        return taken;
      };
      await beginUserAction(t.contents, 'chat:1', d);
      watch.userTabCopied(t.contents);
      await vi.advanceTimersByTimeAsync(150);
      t.clip.set('the page’s, written late');
      watch.userTabCopied(t.contents);
      await vi.advanceTimersByTimeAsync(600);
      expect(calls).toBe(3);
      endUserAction(t.contents);
      await vi.advanceTimersByTimeAsync(AFTER_MS + 10);
      expect(t.clip.get()).toBe('yours');
      expect(t.notes.filter((n) => n.startsWith('clipboard:'))).toEqual(['clipboard: put back']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a copy reported twice, as the preload does, the second within the moment main waits: one snapshot (#653)', async () => {
    vi.useFakeTimers();
    try {
      const t = yourTab();
      const d = t.deps();
      const snapshot = d.clipboard.snapshot;
      let calls = 0;
      d.clipboard.snapshot = async () => (calls++, snapshot());
      await beginUserAction(t.contents, 'chat:1', d);
      const before = calls;
      t.pageCopies('the page’s');
      await vi.advanceTimersByTimeAsync(5);
      watch.userTabCopied(t.contents);
      await vi.advanceTimersByTimeAsync(300);
      expect(calls - before).toBe(1);
      endUserAction(t.contents);
      await vi.advanceTimersByTimeAsync(AFTER_MS + 10);
      expect(t.clip.get()).toBe('yours');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a page that copies in a loop: one clipboard snapshot under way at a time (#560 round 1, Opus)', async () => {
    vi.useFakeTimers();
    const t = yourTab();
    const d = t.deps();
    let snapshots = 0;
    const snapshot = d.clipboard.snapshot;
    d.clipboard.snapshot = async () => (snapshots++, snapshot());
    await beginUserAction(t.contents, 'chat:1', d);
    const before = snapshots;
    for (let i = 0; i < 20; i++) t.pageCopies('the page’s');
    await vi.advanceTimersByTimeAsync(100);
    expect(snapshots - before).toBe(1);
    // Once taken, the next copy is taken again.
    t.pageCopies('the page’s again');
    await vi.advanceTimersByTimeAsync(100);
    expect(snapshots - before).toBe(2);
    endUserAction(t.contents);
    await vi.advanceTimersByTimeAsync(AFTER_MS + 10);
    expect(t.clip.get()).toBe('yours');
  });

  it('the clipboard is put back only when the page copied, only if it’s still what the page put there, and never cleared when it can’t be (Claude’s B2, round 2 of #150)', async () => {
    vi.useFakeTimers();
    // Changed with no copy from the page (you, in the chat or another app): yours, left alone.
    const t = yourTab();
    await beginUserAction(t.contents, 'chat:1', t.deps());
    t.clip.set('copied by you elsewhere');
    endUserAction(t.contents);
    await vi.advanceTimersByTimeAsync(AFTER_MS + 10);
    expect(t.clip.get()).toBe('copied by you elsewhere');
    // Never put back, but said once: a frame's copy (which the page's top frame never sees) changes it the same way
    // (the final check of #150).
    expect(t.notes.filter((n) => n.startsWith('clipboard:'))).toEqual(['clipboard: changed']);
    // The page copied, then you copied elsewhere: yours, left alone.
    const u = yourTab();
    await beginUserAction(u.contents, 'chat:1', u.deps());
    u.pageCopies('the page’s');
    await vi.advanceTimersByTimeAsync(100);
    u.clip.set('copied by you after');
    endUserAction(u.contents);
    await vi.advanceTimersByTimeAsync(AFTER_MS + 10);
    expect(u.clip.get()).toBe('copied by you after');
    // What can't be put back (it held files): never cleared, and the chat says so.
    const w = yourTab();
    w.clip.unrestorable();
    await beginUserAction(w.contents, 'chat:1', w.deps());
    w.pageCopies('the page’s');
    await vi.advanceTimersByTimeAsync(100);
    endUserAction(w.contents);
    await vi.advanceTimersByTimeAsync(0);
    expect(w.clip.get()).toBe('the page’s');
    expect(w.notes).toContain('clipboard: not put back');
  });

  it('the clipboard is put back as each action ends, and whenever the lease ends but by your own input: Stop, a tab switch, the panel closed, the debugger gone (Neon’s B6 on #150)', async () => {
    // As the action ends: not 6 s later.
    vi.useFakeTimers();
    const t = yourTab();
    await beginUserAction(t.contents, 'chat:1', t.deps());
    t.pageCopies('the page’s');
    await vi.advanceTimersByTimeAsync(100);
    endUserAction(t.contents);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.clip.get()).toBe('yours');
    vi.useRealTimers();
    // Every end that isn't your hands: the chat's Stop (and a tab switch, the panel closed: endActing), the debugger gone.
    for (const end of ['stop', 'detach', 'gone'] as const) {
      const u = yourTab();
      await beginUserAction(u.contents, 'chat:1', u.deps());
      u.pageCopies('the page’s');
      await new Promise((r) => setTimeout(r, 100));
      if (end === 'stop') endUserLease(u.contents, 'chat:1');
      else if (end === 'detach') (u.contents.debugger as unknown as { detach(): void }).detach();
      else (u.contents as unknown as EventEmitter).emit('render-process-gone', {}, { reason: 'crashed' });
      for (let i = 0; i < 4; i++) await tick();
      expect(u.clip.get(), end).toBe('yours');
    }
  });

  it('whatever ends the lease, the service worker is back: your input, a lost renderer (M2e-2b, C3)', async () => {
    const t = yourTab();
    await beginUserAction(t.contents, 'chat:1', t.deps());
    endUserLease(t.contents);
    for (let i = 0; i < 4; i++) await tick();
    expect(t.bypass()).toEqual({ bypass: false });
    const u = yourTab();
    await beginUserAction(u.contents, 'chat:1', u.deps());
    (u.contents as unknown as EventEmitter).emit('render-process-gone', {}, { reason: 'crashed' });
    for (let i = 0; i < 4; i++) await tick();
    expect(u.bypass()).toEqual({ bypass: false });
  });

  describe('S20 (#578): a revoke drains the lease, never opens its tail (plan.md’s *Revoking*: B1, SF-A, SF-B)', () => {
    it('revoked in the tail: what the page sends fails until TAIL_MS after the last input, then is yours; the catch goes on to AFTER_MS, then the lease ends', async () => {
      vi.useFakeTimers();
      const t = yourTab();
      await beginUserAction(t.contents, 'agent:1', t.deps());
      endUserAction(t.contents);
      await vi.advanceTimersByTimeAsync(500);
      watch.revokeUserLease(t.contents, 'agent:1');
      t.post('r1');
      await vi.advanceTimersByTimeAsync(0);
      expect(t.how('r1')).toBe('Fetch.failRequest');
      // Past TAIL_MS after the action's end: yours.
      await vi.advanceTimersByTimeAsync(TAIL_MS - 500 + 10);
      t.post('r2');
      await vi.advanceTimersByTimeAsync(0);
      expect(t.how('r2')).toBe('Fetch.continueRequest');
      expect(userTabCatching(t.contents)).toBe(true);
      await vi.advanceTimersByTimeAsync(AFTER_MS - TAIL_MS);
      expect(userTabCatching(t.contents)).toBe(false);
    });

    it('revoked mid-step: the step hears it lost, and it fails until TAIL_MS after the revoke and while the step still settles (SF-A; round 1, B2)', async () => {
      vi.useFakeTimers();
      const t = yourTab();
      await beginUserAction(t.contents, 'agent:1', t.deps());
      await vi.advanceTimersByTimeAsync(3000);
      watch.revokeUserLease(t.contents, 'agent:1');
      expect(userLeaseLost(t.contents)).toBe(true);
      await vi.advanceTimersByTimeAsync(TAIL_MS - 100);
      t.post('r1');
      await vi.advanceTimersByTimeAsync(0);
      expect(t.how('r1')).toBe('Fetch.failRequest');
      // Past TAIL_MS after the revoke, the step still settling: still failed, never sent.
      await vi.advanceTimersByTimeAsync(200);
      t.post('r2');
      await vi.advanceTimersByTimeAsync(0);
      expect(t.how('r2')).toBe('Fetch.failRequest');
      // The step ends 4 s after the revoke: yours from then; the catch still ends AFTER_MS after the revoke.
      await vi.advanceTimersByTimeAsync(4000 - TAIL_MS - 100);
      endUserAction(t.contents);
      t.post('r3');
      await vi.advanceTimersByTimeAsync(0);
      expect(t.how('r3')).toBe('Fetch.continueRequest');
      await vi.advanceTimersByTimeAsync(AFTER_MS - 4000 + 10);
      expect(userTabCatching(t.contents)).toBe(false);
    });

    it('a begin of the same owner’s during the drain is refused, and the drain’s end stands (round 1, B1)', async () => {
      vi.useFakeTimers();
      const t = yourTab();
      await beginUserAction(t.contents, 'agent:1', t.deps());
      endUserAction(t.contents);
      watch.revokeUserLease(t.contents, 'agent:1');
      expect(await beginUserAction(t.contents, 'agent:1', t.deps())).toBe('no');
      // Past the drain: no action of the agent's on, nothing it presses.
      await vi.advanceTimersByTimeAsync(TAIL_MS + 10);
      expect(userTabActing(t.contents)).toBe(false);
      await vi.advanceTimersByTimeAsync(AFTER_MS - TAIL_MS);
      expect(userTabCatching(t.contents)).toBe(false);
    });

    it('a begin under way at the revoke is called off (round 1, S6)', async () => {
      vi.useFakeTimers();
      const t = yourTab();
      const begun = beginUserAction(t.contents, 'agent:1', t.deps());
      watch.revokeUserLease(t.contents, 'agent:1');
      expect(await begun).toBe('no');
      expect(userTabCatching(t.contents)).toBe(false);
    });

    it('a download asked during the drain is refused, and one asked before it has its card taken down (round 1, S3)', async () => {
      vi.useFakeTimers();
      const t = yourTab();
      const d = t.deps();
      let aborted = 0;
      (d as { askDownload: (download: unknown, signal: AbortSignal) => Promise<boolean> }).askDownload = (_download, signal) => new Promise<boolean>((done) => signal.addEventListener('abort', () => (aborted++, done(false))));
      await beginUserAction(t.contents, 'agent:1', d);
      endUserAction(t.contents);
      const before = watch.askUserTabDownload(t.contents, { filename: 'a.zip', url: 'https://game.example/a.zip' });
      watch.revokeUserLease(t.contents, 'agent:1');
      expect(await before).toBe(false);
      expect(aborted).toBe(1);
      expect(await watch.askUserTabDownload(t.contents, { filename: 'b.zip', url: 'https://game.example/b.zip' })).toBe(false);
    });

    it('the owner’s own end never cuts the drain short; a second revoke never moves its end (round 1, S4, S6)', async () => {
      vi.useFakeTimers();
      const t = yourTab();
      await beginUserAction(t.contents, 'agent:1', t.deps());
      endUserAction(t.contents);
      await vi.advanceTimersByTimeAsync(500);
      watch.revokeUserLease(t.contents, 'agent:1');
      endUserLease(t.contents, 'agent:1');
      t.post('r1');
      await vi.advanceTimersByTimeAsync(0);
      expect(t.how('r1')).toBe('Fetch.failRequest');
      expect(userTabCatching(t.contents)).toBe(true);
      await vi.advanceTimersByTimeAsync(800);
      watch.revokeUserLease(t.contents, 'agent:1');
      // Past the first revoke's drain (TAIL_MS after the action's end): yours.
      await vi.advanceTimersByTimeAsync(TAIL_MS - 1300 + 10);
      t.post('r2');
      await vi.advanceTimersByTimeAsync(0);
      expect(t.how('r2')).toBe('Fetch.continueRequest');
    });

    it('a card held past AFTER_MS, then the revoke: it fails for TAIL_MS after the revoke, and the lease ends then (round 2, Fable)', async () => {
      vi.useFakeTimers();
      const t = yourTab();
      await beginUserAction(t.contents, 'agent:1', t.deps(() => new Promise(() => undefined)));
      endUserAction(t.contents);
      t.post('held');
      await vi.advanceTimersByTimeAsync(AFTER_MS + 2000);
      expect(userTabCatching(t.contents)).toBe(true);
      watch.revokeUserLease(t.contents, 'agent:1');
      await vi.advanceTimersByTimeAsync(300);
      t.post('r1');
      await vi.advanceTimersByTimeAsync(0);
      expect(t.how('r1')).toBe('Fetch.failRequest');
      await vi.advanceTimersByTimeAsync(TAIL_MS - 400);
      t.post('r2');
      await vi.advanceTimersByTimeAsync(0);
      expect(t.how('r2')).toBe('Fetch.failRequest');
      expect(userTabCatching(t.contents)).toBe(true);
      await vi.advanceTimersByTimeAsync(200);
      expect(userTabCatching(t.contents)).toBe(false);
    });

    it('another owner’s begin under way survives the revoke (round 2, Fable)', async () => {
      vi.useFakeTimers();
      const t = yourTab();
      const begun = beginUserAction(t.contents, 'chat:9', t.deps());
      watch.revokeUserLease(t.contents, 'agent:1');
      expect(await begun).toBe('on');
      expect(userTabCatching(t.contents)).toBe(true);
    });

    it('a second revoke mid-step never moves the drain’s end (round 1, S6)', async () => {
      vi.useFakeTimers();
      const t = yourTab();
      await beginUserAction(t.contents, 'agent:1', t.deps());
      watch.revokeUserLease(t.contents, 'agent:1');
      await vi.advanceTimersByTimeAsync(1000);
      watch.revokeUserLease(t.contents, 'agent:1');
      endUserAction(t.contents);
      // TAIL_MS after the first revoke, the step over: yours.
      await vi.advanceTimersByTimeAsync(TAIL_MS - 1000 + 10);
      t.post('r1');
      await vi.advanceTimersByTimeAsync(0);
      expect(t.how('r1')).toBe('Fetch.continueRequest');
      // And the catch ends AFTER_MS after the first.
      await vi.advanceTimersByTimeAsync(AFTER_MS - TAIL_MS);
      expect(userTabCatching(t.contents)).toBe(false);
    });

    it('the clipboard the page copied during the lease is put back as the drain ends (round 1, S6)', async () => {
      vi.useFakeTimers();
      const t = yourTab();
      await beginUserAction(t.contents, 'agent:1', t.deps());
      t.pageCopies('the page’s');
      endUserAction(t.contents);
      await vi.advanceTimersByTimeAsync(100);
      // The action's own put-back ran: copied again in the tail.
      t.pageCopies('the page’s again');
      await vi.advanceTimersByTimeAsync(100);
      watch.revokeUserLease(t.contents, 'agent:1');
      expect(t.clip.get()).toBe('the page’s again');
      await vi.advanceTimersByTimeAsync(AFTER_MS);
      expect(t.clip.get()).toBe('yours');
    });

    it('revoked with a send held on its card: it fails now, and the drain runs TAIL_MS from the revoke (SF-A)', async () => {
      vi.useFakeTimers();
      const t = yourTab();
      await beginUserAction(t.contents, 'agent:1', t.deps(() => new Promise(() => undefined)));
      endUserAction(t.contents);
      t.post('r1');
      await vi.advanceTimersByTimeAsync(TAIL_MS + 500);
      expect(t.how('r1')).toBe('held');
      watch.revokeUserLease(t.contents, 'agent:1');
      expect(t.how('r1')).toBe('Fetch.failRequest');
      t.post('r2');
      await vi.advanceTimersByTimeAsync(TAIL_MS - 100);
      expect(t.how('r2')).toBe('Fetch.failRequest');
      t.post('r3');
      await vi.advanceTimersByTimeAsync(200);
      expect(t.how('r3')).toBe('Fetch.failRequest');
      t.post('r4');
      await vi.advanceTimersByTimeAsync(0);
      expect(t.how('r4')).toBe('Fetch.continueRequest');
    });

    it('your own input ends the drain at once; another owner’s revoke leaves the lease as it is', async () => {
      vi.useFakeTimers();
      const t = yourTab();
      await beginUserAction(t.contents, 'agent:1', t.deps());
      endUserAction(t.contents);
      // Another owner: nothing changes (what the page sends in the tail is still the agent's: asked).
      watch.revokeUserLease(t.contents, 'agent:2');
      t.post('r0');
      await vi.advanceTimersByTimeAsync(0);
      expect(t.how('r0')).not.toBe('Fetch.failRequest');
      watch.revokeUserLease(t.contents, 'agent:1');
      t.post('r1');
      await vi.advanceTimersByTimeAsync(0);
      expect(t.how('r1')).toBe('Fetch.failRequest');
      endUserLease(t.contents);
      t.post('r2');
      await vi.advanceTimersByTimeAsync(0);
      expect(t.how('r2')).toBe('Fetch.continueRequest');
      expect(userTabCatching(t.contents)).toBe(false);
    });
  });

  it('your input ends it at once: what was held for the assistant fails, and what the page sends while it lets go is yours (Neon’s B4 on #147)', async () => {
    const t = yourTab();
    expect(await beginUserAction(t.contents, 'chat:1', deps(() => new Promise(() => undefined)))).toBe('on');
    t.post('r1');
    await tick();
    expect(t.how('r1')).toBe('held');
    endUserLease(t.contents);
    expect(t.how('r1')).toBe('Fetch.failRequest');
    // Paused before Fetch is off: yours, it goes (never left waiting, never failed).
    t.post('r2');
    expect(t.how('r2')).toBe('Fetch.continueRequest');
    await tick();
    expect(userTabActing(t.contents)).toBe(false);
    expect(t.attached()).toBe(false);
  });

  it('a page the assistant went to sending your tab on to another site is held, and asks as leaving does (M2e-2c, B3)', async () => {
    const t = yourTab();
    const asked: (string | null)[] = [];
    await beginUserAction(t.contents, 'chat:1', t.deps(async (_sites, why) => (asked.push(why), 'deny')));
    userTabGoing(t.contents, 'https://game.example/out');
    const doc = (requestId: string, url: string) => t.debug.emit('message', {}, 'Fetch.requestPaused', { requestId, request: { method: 'GET', url }, resourceType: 'Document' });
    // Where it asked to go: on its way. The same site's redirect: too. Another site's: held, and asked.
    doc('d1', 'https://game.example/out?to=https://tracker.example/');
    doc('d2', 'https://game.example/landing');
    doc('d3', 'https://tracker.example/collect?q=secret');
    await new Promise((r) => setTimeout(r, 0));
    expect([t.how('d1'), t.how('d2')]).toEqual(['Fetch.continueRequest', 'Fetch.continueRequest']);
    expect(asked).toEqual(['leave']);
    expect(t.how('d3')).toBe('Fetch.fulfillRequest');
    endUserLease(t.contents);
  });

  it('where it went is held through the tail: the page’s own redirect right after its load still asks, http on the same site asks, and the next action starts clean (Neon’s SF3, SF5 on #151)', async () => {
    const t = yourTab();
    const asked: (string | null)[] = [];
    await beginUserAction(t.contents, 'chat:1', t.deps(async (_sites, why) => (asked.push(why), 'deny')));
    userTabGoing(t.contents, 'https://game.example/out');
    const doc = (requestId: string, url: string) => t.debug.emit('message', {}, 'Fetch.requestPaused', { requestId, request: { method: 'GET', url }, resourceType: 'Document' });
    // Its load is done (the action ends); a meta refresh or a timer sends the tab on, inside the tail.
    endUserAction(t.contents);
    doc('m1', 'https://tracker.example/collect?q=secret');
    doc('h1', 'http://game.example/collect?q=secret');
    await tick();
    expect(asked).toEqual(['leave', 'leave']);
    expect([t.how('m1'), t.how('h1')]).toEqual(['Fetch.fulfillRequest', 'Fetch.fulfillRequest']);
    // The next action (a click, going nowhere it named): a link to another site is no leaving card's.
    await beginUserAction(t.contents, 'chat:1', t.deps(async (_sites, why) => (asked.push(why), 'deny')));
    doc('c1', 'https://news.example/');
    await tick();
    expect(t.how('c1')).toBe('Fetch.continueRequest');
    expect(asked).toHaveLength(2);
    endUserLease(t.contents);
  });

  it('one owner: another chat acting in the tab meanwhile is refused, even when both begin at once (Neon’s B3 on #147, E8)', async () => {
    const t = yourTab();
    const [one, two] = await Promise.all([beginUserAction(t.contents, 'chat:1', deps()), beginUserAction(t.contents, 'chat:2', deps())]);
    expect([one, two]).toEqual(['on', 'busy']);
    expect(t.sent.filter(([m]) => m === 'Fetch.enable')).toHaveLength(1);
    // Its own next action joins.
    expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('on');
    expect(t.sent.filter(([m]) => m === 'Fetch.enable')).toHaveLength(1);
    endUserLease(t.contents);
  });

  it('the debugger let go mid-lease (DevTools, a detach): lost, the action hears it, never rejoined (Neon’s B1 on #147)', async () => {
    const t = yourTab();
    const asked: string[][] = [];
    await beginUserAction(t.contents, 'chat:1', deps((sites) => (asked.push(sites), new Promise(() => undefined))));
    (t.contents.debugger as unknown as { detach(): void }).detach();
    // (What was paused when the debugger let go is Chromium's to continue: a stated limit in the record.)
    expect(userTabActing(t.contents)).toBe(false);
    // The hold is gone with it: nothing it sees from now is asked about as the assistant's.
    t.post('r2');
    await tick();
    expect(asked).toEqual([]);
    expect(userLeaseLost(t.contents)).toBe(true);
    // The next action has a lease of its own (attached again), and isn't lost.
    expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('on');
    expect(userLeaseLost(t.contents)).toBe(false);
    endUserLease(t.contents);
  });

  it('the page’s renderer gone mid-lease: lost, the same', async () => {
    const t = yourTab();
    await beginUserAction(t.contents, 'chat:1', deps());
    (t.contents as unknown as EventEmitter).emit('render-process-gone', {}, { reason: 'crashed' });
    expect(userTabActing(t.contents)).toBe(false);
    expect(userLeaseLost(t.contents)).toBe(true);
    // Chord's attachment let go of, so the reloaded tab's requests never wait on a hold no one answers (Claude's S1, round 2).
    await tick();
    await tick();
    expect(t.attached()).toBe(false);
    t.post('r9');
    expect(t.how('r9')).toBe('held');
  });

  it('a chat ending lets go of its own lease only; your hands end anyone’s; the owner hears it ended; an action under way hears it lost (Claude’s B1, round 2)', async () => {
    const t = yourTab();
    const heard: string[] = [];
    const off = onUserLeaseEnd((_c, owner) => void heard.push(owner));
    await beginUserAction(t.contents, 'chat:1', deps());
    endUserLease(t.contents, 'chat:2');
    expect(userTabActing(t.contents)).toBe(true);
    endUserLease(t.contents, 'chat:1');
    expect(userTabActing(t.contents)).toBe(false);
    // The action (begun, not ended) was under way: lost for it.
    expect(userLeaseLost(t.contents)).toBe(true);
    await tick();
    await beginUserAction(t.contents, 'chat:2', deps());
    endUserLease(t.contents);
    expect(userTabActing(t.contents)).toBe(false);
    expect(heard).toEqual(['chat:1', 'chat:2']);
    off();
  });

  it('the hold listens before Fetch is on: a request paused as it turns on is answered (yours: the input hasn’t gone) (Neon’s B1, round 2)', async () => {
    const t = yourTab();
    const sendCommand = (t.debug as unknown as { sendCommand: (m: string, p: unknown, s?: string) => Promise<unknown> }).sendCommand;
    (t.debug as unknown as { sendCommand: typeof sendCommand }).sendCommand = async (m, p, s) => {
      const answer = await sendCommand(m, p, s);
      if (m === 'Fetch.enable' && !s) t.post('early');
      return answer;
    };
    expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('on');
    expect(t.how('early')).toBe('Fetch.continueRequest');
    endUserLease(t.contents);
  });

  it('the debugger gone while the lease is set up: no lease, never one with nothing on (Neon’s B1, round 2)', async () => {
    const t = yourTab();
    const sendCommand = (t.debug as unknown as { sendCommand: (m: string, p: unknown, s?: string) => Promise<void> }).sendCommand;
    (t.debug as unknown as { sendCommand: typeof sendCommand }).sendCommand = async (m, p, s) => {
      const answer = await sendCommand(m, p, s);
      if (m === 'Target.setAutoAttach' && !s) (t.contents.debugger as unknown as { detach(): void }).detach();
      return answer;
    };
    expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('no');
    expect(userTabActing(t.contents)).toBe(false);
  });

  it('ended while it was being set up (your key, or the chat’s Stop): no lease (Neon’s B2, round 2)', async () => {
    for (const by of [undefined, 'chat:1']) {
      const t = yourTab();
      const begun = beginUserAction(t.contents, 'chat:1', deps());
      endUserLease(t.contents, by);
      expect(await begun).toBe('no');
      expect(userTabActing(t.contents)).toBe(false);
      expect(t.attached()).toBe(false);
    }
    // Another chat's end doesn't cancel it.
    const u = yourTab();
    const begun = beginUserAction(u.contents, 'chat:1', deps());
    endUserLease(u.contents, 'chat:2');
    expect(await begun).toBe('on');
    endUserLease(u.contents);
  });

  it('a command that never answers: no lease after COMMAND_MS, and the debugger queue isn’t held', async () => {
    vi.useFakeTimers();
    const t = yourTab();
    (t.debug as unknown as { sendCommand: () => Promise<void> }).sendCommand = () => new Promise(() => undefined);
    const begun = beginUserAction(t.contents, 'chat:1', deps());
    await vi.advanceTimersByTimeAsync(COMMAND_MS * 4);
    expect(await begun).toBe('no');
    expect(t.attached()).toBe(false);
  });

  it('frames: one there as it begins that can’t be held means no lease; one attaching from another is awaited too; one gone is let go of (Neon’s S3, round 2)', async () => {
    const t = yourTab();
    const sendCommand = (t.debug as unknown as { sendCommand: (m: string, p: unknown, s?: string) => Promise<unknown> }).sendCommand;
    (t.debug as unknown as { sendCommand: typeof sendCommand }).sendCommand = async (m, p, s) => {
      if (s === 'bad' && m === 'Fetch.enable') throw new Error('target closed');
      const answer = await sendCommand(m, p, s);
      if (m === 'Target.setAutoAttach' && !s) t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'bad', waitingForDebugger: true, targetInfo: { type: 'iframe' } });
      return answer;
    };
    expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('no');
    const u = yourTab();
    const send = (u.debug as unknown as { sendCommand: (m: string, p: unknown, s?: string) => Promise<unknown> }).sendCommand;
    (u.debug as unknown as { sendCommand: typeof send }).sendCommand = async (m, p, s) => {
      const answer = await send(m, p, s);
      // The outer frame's own frame comes as the outer one turns on auto-attach.
      if (m === 'Target.setAutoAttach' && !s) u.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'outer', waitingForDebugger: true, targetInfo: { type: 'iframe' } });
      if (m === 'Target.setAutoAttach' && s === 'outer') u.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'inner', waitingForDebugger: true, targetInfo: { type: 'iframe' } });
      return answer;
    };
    expect(await beginUserAction(u.contents, 'chat:1', deps())).toBe('on');
    expect(u.sent.filter(([m]) => m === 'Runtime.runIfWaitingForDebugger').map(([, , s]) => s)).toEqual(['outer', 'inner']);
    endUserLease(u.contents);
  });

  it('#620: a frame in another process removed while its POST is held: what’s held from it, and from its own frames, fails as it’s detached (its detach would send it); the page’s own stays held', async () => {
    const t = yourTab();
    expect(await beginUserAction(t.contents, 'chat:1', t.deps(() => new Promise(() => undefined)))).toBe('on');
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f1', waitingForDebugger: false, targetInfo: { type: 'iframe', targetId: 'F1' } });
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f2', waitingForDebugger: false, targetInfo: { type: 'iframe', targetId: 'F2' } }, 'f1');
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f3', waitingForDebugger: false, targetInfo: { type: 'iframe', targetId: 'F3' } });
    await tick();
    const paused = (requestId: string, session?: string) => t.debug.emit('message', {}, 'Fetch.requestPaused', { requestId, request: { method: 'POST', url: 'https://ads.example/beacon' }, resourceType: 'Fetch' }, session);
    paused('in-f1', 'f1');
    paused('in-f2', 'f2');
    paused('in-f3', 'f3');
    t.post('own');
    await tick();
    t.debug.emit('message', {}, 'Page.frameDetached', { frameId: 'F1', reason: 'remove' });
    expect([t.how('in-f1'), t.how('in-f2'), t.how('in-f3'), t.how('own')]).toEqual(['Fetch.failRequest', 'Fetch.failRequest', 'held', 'held']);
    // Said in the chat, as the frame's (#627 r2 row 7).
    expect(t.notes.filter((n) => n.startsWith('frameGone'))).toHaveLength(1);
    // A swap names the frame id its new session already has: nothing of the old one's is failed by it (#627 r1, S5).
    t.debug.emit('message', {}, 'Page.frameDetached', { frameId: 'F3', reason: 'swap' });
    expect(t.how('in-f3')).toBe('held');
    // The frame starting to navigate, on its own session (it may move into the page's process: its session then goes
    // with no frameDetached; #627 r1, B): what it holds fails. Said on another session (its parent's), it isn't.
    t.debug.emit('message', {}, 'Page.frameStartedNavigating', { frameId: 'F3' });
    expect(t.how('in-f3')).toBe('held');
    t.debug.emit('message', {}, 'Page.frameStartedNavigating', { frameId: 'F3' }, 'f3');
    expect(t.how('in-f3')).toBe('Fetch.failRequest');
    t.debug.emit('message', {}, 'Target.detachedFromTarget', { sessionId: 'f3' });
    // Its frame id forgotten with it: a frameDetached for it later fails nothing more, not even a frame announced in
    // its old session (were F3 still known, its children would go with it: #627 r2's row 7).
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f4', waitingForDebugger: false, targetInfo: { type: 'iframe', targetId: 'F4' } }, 'f3');
    await tick();
    paused('in-f4', 'f4');
    t.debug.emit('message', {}, 'Page.frameDetached', { frameId: 'F3', reason: 'remove' });
    expect(t.how('in-f4')).toBe('held');
    endUserLease(t.contents);
  });

  it('#627 r3: the lease’s side of the tab’s frame record: the top known (setTop), its navigation taking frames attached meanwhile, its commit and the tab’s stop dispatched, cleared as the debugger goes (Opus’s gates G21, G22, G23)', async () => {
    const { frameSessionsOf } = await import('../../src/main/control/frame-sends');
    const t = yourTab();
    expect(await beginUserAction(t.contents, 'chat:1', t.deps(() => new Promise(() => undefined)))).toBe('on');
    const record = frameSessionsOf(t.contents);
    const attach = (s: string, id: string, parent?: string) => t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: s, waitingForDebugger: false, targetInfo: { type: 'iframe', targetId: id } }, parent);
    const paused = (requestId: string, session: string) => t.debug.emit('message', {}, 'Fetch.requestPaused', { requestId, request: { method: 'POST', url: 'https://ads.example/b' }, resourceType: 'Fetch' }, session);
    attach('f1', 'F1');
    await tick();
    // The page's top is the lease's own target (the-page, from Target.getTargetInfo): its reload takes the frame.
    t.debug.emit('message', {}, 'Page.frameStartedNavigating', { frameId: 'the-page', navigationType: 'reload' });
    // A frame made under it meanwhile (the old document's: Opus's B) is going from its start.
    attach('f2', 'F2', 'f1');
    await tick();
    paused('late', 'f2');
    await tick();
    expect(t.how('late')).toBe('Fetch.failRequest');
    // No commit; the tab stopped loading (the browser's word): over.
    (t.contents as unknown as EventEmitter).emit('did-stop-loading');
    expect(record.isGoing('f1')).toBe(false);
    // The top's commit: the frames there are the old document's; one attached after it is the new one's.
    t.debug.emit('message', {}, 'Page.frameStartedNavigating', { frameId: 'the-page', navigationType: 'differentDocument' });
    t.debug.emit('message', {}, 'Page.frameNavigated', { frame: { id: 'the-page' } });
    attach('f3', 'F3');
    await tick();
    expect([record.isGoing('f1'), record.isGoing('f3')]).toEqual([true, false]);
    // The debugger let go: the tab's record cleared.
    t.debug.emit('detach', {}, 'target closed');
    expect(record.isGoing('f1')).toBe(false);
  });

  it('#627 r4: the lease’s side, the gates no row caught: the old document’s own stop is no signal; a stop while still loading isn’t one; the stop is read as the lease begins, never after it ends; a tab loading as it begins has every frame going (both reviewers’ N; Fable’s M3)', async () => {
    const { frameSessionsOf } = await import('../../src/main/control/frame-sends');
    const t = yourTab();
    const record = frameSessionsOf(t.contents);
    // A stale epoch from before any lease (nothing listened then): read as the lease begins, with nothing loading.
    record.setTop('the-page');
    record.attached('f0', 'F0', undefined);
    record.going('Page.frameStartedNavigating', { frameId: 'the-page', navigationType: 'reload' }, undefined);
    expect(record.isGoing('f0')).toBe(true);
    expect(await beginUserAction(t.contents, 'chat:1', t.deps(() => new Promise(() => undefined)))).toBe('on');
    expect(record.isGoing('f0')).toBe(false);
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f1', waitingForDebugger: false, targetInfo: { type: 'iframe', targetId: 'F1' } });
    await tick();
    t.debug.emit('message', {}, 'Page.frameStartedNavigating', { frameId: 'the-page', navigationType: 'reload' });
    // P3: the old document finishing its own load says nothing of the navigation.
    t.debug.emit('message', {}, 'Page.frameStoppedLoading', { frameId: 'the-page' });
    expect(record.isGoing('f1')).toBe(true);
    // The browser says it stopped, but something still loads: not over.
    t.loading(true);
    (t.contents as unknown as EventEmitter).emit('did-stop-loading');
    expect(record.isGoing('f1')).toBe(true);
    t.loading(false);
    (t.contents as unknown as EventEmitter).emit('did-stop-loading');
    expect(record.isGoing('f1')).toBe(false);
    endUserLease(t.contents);
    for (let i = 0; i < 8; i++) await tick();
    // After the lease, its listener is off: a stop then ends nothing (the next lease reads it as it begins).
    record.going('Page.frameStartedNavigating', { frameId: 'the-page', navigationType: 'reload' }, undefined);
    (t.contents as unknown as EventEmitter).emit('did-stop-loading');
    expect(record.isGoing('f1')).toBe(true);
    // Opus's backstop: a frame's POST held, then the top commits with no start seen: what it held fails.
    const v = yourTab();
    expect(await beginUserAction(v.contents, 'chat:1', v.deps(() => new Promise(() => undefined)))).toBe('on');
    v.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'h1', waitingForDebugger: false, targetInfo: { type: 'iframe', targetId: 'H1' } });
    await tick();
    v.debug.emit('message', {}, 'Fetch.requestPaused', { requestId: 'old-post', request: { method: 'POST', url: 'https://ads.example/b' }, resourceType: 'Fetch' }, 'h1');
    await tick();
    expect(v.how('old-post')).toBe('held');
    v.debug.emit('message', {}, 'Page.frameNavigated', { frame: { id: 'the-page' } });
    expect(v.how('old-post')).toBe('Fetch.failRequest');
    endUserLease(v.contents);
    for (let i = 0; i < 8; i++) await tick();
    // M3: a lease beginning while the tab loads: every frame going until it stops.
    const u = yourTab();
    u.loading(true);
    expect(await beginUserAction(u.contents, 'chat:1', u.deps(() => new Promise(() => undefined)))).toBe('on');
    u.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'g1', waitingForDebugger: false, targetInfo: { type: 'iframe', targetId: 'G1' } });
    await tick();
    expect(frameSessionsOf(u.contents).isGoing('g1')).toBe(true);
    endUserLease(u.contents);
    for (let i = 0; i < 8; i++) await tick();
  });

  it('#620: a frame an earlier lease attached (left over on someone else’s attachment) is known to the next: removed while its POST is held, that fails (#627 r1, S2)', async () => {
    vi.useFakeTimers();
    const t = yourTab();
    // Someone else's attachment, whose auto-attach Chord can't turn off: the frame stays attached for the next lease.
    (t.debug as unknown as { attach(): void }).attach();
    const send = (t.debug as unknown as { sendCommand: (m: string, p: unknown, s?: string) => Promise<unknown> }).sendCommand;
    Object.assign(t.debug, { sendCommand: (m: string, p: { autoAttach?: boolean }, s?: string) => (m === 'Target.setAutoAttach' && !s && p?.autoAttach === false ? Promise.reject(new Error('not allowed')) : send(m, p, s)) });
    expect(await beginUserAction(t.contents, 'chat:1', t.deps(() => new Promise(() => undefined)))).toBe('on');
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'old', waitingForDebugger: false, targetInfo: { type: 'iframe', targetId: 'OLD' } });
    await vi.advanceTimersByTimeAsync(0);
    endUserLease(t.contents);
    await vi.advanceTimersByTimeAsync(10);
    // The next lease takes it on from leftovers, never announced again.
    expect(await beginUserAction(t.contents, 'chat:1', t.deps(() => new Promise(() => undefined)))).toBe('on');
    t.debug.emit('message', {}, 'Fetch.requestPaused', { requestId: 'from-old', request: { method: 'POST', url: 'https://ads.example/b' }, resourceType: 'Fetch' }, 'old');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.how('from-old')).toBe('held');
    t.debug.emit('message', {}, 'Page.frameDetached', { frameId: 'OLD', reason: 'remove' });
    expect(t.how('from-old')).toBe('Fetch.failRequest');
    endUserLease(t.contents);
  });

  it('a frame that can’t be held stays paused at its start, never run unheld (Claude’s S3 on #147)', async () => {
    const t = yourTab();
    const sendCommand = (t.debug as unknown as { sendCommand: (m: string, p: unknown, s?: string) => Promise<void> }).sendCommand;
    (t.debug as unknown as { sendCommand: typeof sendCommand }).sendCommand = async (m, p, s) => {
      if (s === 'f1' && m === 'Fetch.enable') throw new Error('target closed');
      return sendCommand(m, p, s);
    };
    await beginUserAction(t.contents, 'chat:1', deps());
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f1', waitingForDebugger: true, targetInfo: { type: 'iframe' } });
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f2', waitingForDebugger: true, targetInfo: { type: 'iframe' } });
    await tick();
    await tick();
    const resumed = t.sent.filter(([m]) => m === 'Runtime.runIfWaitingForDebugger').length;
    expect(resumed).toBe(1);
    endUserLease(t.contents);
  });

  it('a second action joins the lease, and the lease lasts until the last one’s moment after', async () => {
    vi.useFakeTimers();
    const t = yourTab();
    await beginUserAction(t.contents, 'chat:1', deps());
    await beginUserAction(t.contents, 'chat:1', deps());
    expect(t.sent.filter(([m]) => m === 'Fetch.enable')).toHaveLength(1);
    endUserAction(t.contents);
    await vi.advanceTimersByTimeAsync(TAIL_MS + 100);
    expect(userTabActing(t.contents)).toBe(true);
    endUserAction(t.contents);
    await vi.advanceTimersByTimeAsync(TAIL_MS + 100);
    expect(userTabActing(t.contents)).toBe(false);
  });

  /** #607: the tab given frames (one, of its own site), and a member of the same site its group gains when `join()` is called. */
  function reaching(t: ReturnType<typeof yourTab>, memberOrigin = 'https://www.game.example') {
    const frame = (origin: string, processId: number) => {
      const f = { origin, processId, url: `${origin}/` };
      return Object.assign(f, { framesInSubtree: [f] });
    };
    Object.assign(t.contents, { mainFrame: frame('https://game.example', 1) });
    const member = { isDestroyed: () => false, getURL: () => `${memberOrigin}/`, mainFrame: frame(memberOrigin, 2) };
    // #608 (S6): the member's page target, which the lease attaches and holds as the tab's.
    devtoolsPages.set('member-page', member);
    const send = (t.debug as unknown as { sendCommand: (m: string, p?: { filter?: { type: string }[] }, ...rest: unknown[]) => Promise<unknown> }).sendCommand;
    Object.assign(t.debug, {
      sendCommand: (m: string, p?: { filter?: { type: string }[] }, ...rest: unknown[]) =>
        m === 'Target.getTargets' && p?.filter?.some((f) => f.type === 'page') ? Promise.resolve({ targetInfos: [{ targetId: 'member-page', type: 'page', url: `${memberOrigin}/` }] }) : send(m, p, ...rest),
    });
    let members: object[] = [];
    setReachGroup((c) => (c === t.contents ? members : []) as WebContents[]);
    return { member, join: () => void (members = [member]) };
  }

  it('#607: a window of the same site joining the group while the lease is set up (nothing holds it then): refused once the lease is on, which is let go of (Opus’s B2 on #610)', async () => {
    const t = yourTab();
    const { member, join } = reaching(t);
    try {
      // It opens as Fetch is being turned on: after the begin's own check, before any gate holds.
      const send = (t.debug as unknown as { sendCommand: (m: string, ...rest: unknown[]) => Promise<unknown> }).sendCommand;
      Object.assign(t.debug, { sendCommand: (m: string, ...rest: unknown[]) => (m === 'Fetch.enable' && join(), send(m, ...rest)) });
      const action = await watch.beginUserAction(t.contents, 'chat:1', deps());
      expect(action.begun).toBe('reach');
      expect(action.reach?.member).toBe(member);
      expect(userTabActing(t.contents)).toBe(false);
      expect(userTabCatching(t.contents)).toBe(false);
      await tick();
      expect(t.attached()).toBe(false);
    } finally {
      setReachGroup(() => []);
    }
  });

  it('#607: while it acts, with a member of another site: its frames don’t go into the member’s site, the member doesn’t go into its, nor opens a window; said as #607’s; frames that can’t be read fail closed (Opus’s S2, N2, N3 on #610)', async () => {
    const t = yourTab();
    const { member, join } = reaching(t, 'https://code.example');
    join();
    const notes: string[] = [];
    const m = member as unknown as WebContents;
    try {
      expect(await beginUserAction(t.contents, 'chat:1', { ...t.deps(), note: (what: string, detail: string) => void notes.push(`${what}: ${detail}`) })).toBe('on');
      expect(watch.userTabReachNavigation(t.contents, 'https://game.example/next')).toBe(false);
      expect(watch.userTabReachNavigation(t.contents, 'https://code.example/x')).toBe(true);
      // The member: within its own site, as it likes (#605's gate decides that); into the acted tab's, never (S2).
      setReachGroup((c) => (c === t.contents ? [member] : c === member ? [t.contents] : []) as WebContents[]);
      expect(watch.userTabReachMember(m, 'https://code.example/y')).toBe(false);
      expect(watch.userTabReachMember(m, 'https://www.game.example/z')).toBe(true);
      // A window it opens: in #607's words (N2).
      expect(watch.userTabReachOpen(m, 'https://elsewhere.example/w')).toBe(true);
      // One after your own click there opens (Fable's B6), but never to the acted tab's site.
      expect(watch.userTabReachOpen(m, 'https://elsewhere.example/yours', true)).toBe(false);
      expect(watch.userTabReachOpen(m, 'https://www.game.example/yours', true)).toBe(true);
      expect(watch.userTabReachOpen(m, 'data:text/html,yours', true)).toBe(true);
      // Each said by who did it (Fable's S1).
      expect(notes).toEqual([
        'reachSelf: https://code.example/x',
        'reach: https://www.game.example/z',
        'reachOpen: https://elsewhere.example/w',
        'reachOpen: https://www.game.example/yours',
        'reachOpen: data:text/html,yours',
      ]);
      // The member's frames can't be read: any web address of the acted tab's frames is refused (N3).
      Object.defineProperty(member.mainFrame, 'framesInSubtree', { get: () => { throw new Error('gone'); } });
      expect(watch.userTabReachNavigation(t.contents, 'https://anywhere.example/')).toBe(true);
    } finally {
      setReachGroup(() => []);
      endUserLease(t.contents);
    }
  });

  it('#607: where back or navigate goes counts as the tab’s own site: a member of that site refuses it (Fable’s B2 on #610)', async () => {
    const t = yourTab();
    const { join } = reaching(t, 'https://code.example');
    join();
    try {
      expect((await watch.beginUserAction(t.contents, 'chat:1', deps(), 'https://code.example/callback')).begun).toBe('reach');
      expect(userTabCatching(t.contents)).toBe(false);
      expect((await watch.beginUserAction(t.contents, 'chat:1', deps(), 'https://game.example/next')).begun).toBe('on');
      // Joined: asked with its own destination too.
      expect((await watch.beginUserAction(t.contents, 'chat:1', deps(), 'https://code.example/callback')).begun).toBe('reach');
    } finally {
      setReachGroup(() => []);
      endUserLease(t.contents);
    }
  });

  it('#607: asked at every action, a joined one too: a window of the same site there by the second action refuses it (Opus’s S4 on #610)', async () => {
    const t = yourTab();
    const { join } = reaching(t);
    try {
      expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('on');
      join();
      expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('reach');
    } finally {
      setReachGroup(() => []);
      endUserLease(t.contents);
    }
  });

  it('Allow for this chat outlives the lease: the next action’s sends to that origin go without a card; your taking the tab ends it (Claude’s S1 and Neon’s S5 on #147)', async () => {
    vi.useFakeTimers();
    const t = yourTab();
    const kept = new Set<string>();
    let asked = 0;
    const ask: SendHoldDeps['ask'] = async () => (asked++, 'until');
    await beginUserAction(t.contents, 'chat:1', { ...deps(ask), kept });
    endUserAction(t.contents);
    t.post('r1');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.how('r1')).toBe('Fetch.continueRequest');
    expect([...kept]).toEqual(['https://game.example']);
    // Past the moment after and its catches: the lease ends; the chat's grant doesn't.
    await vi.advanceTimersByTimeAsync(AFTER_MS + 100);
    expect(userTabCatching(t.contents)).toBe(false);
    await beginUserAction(t.contents, 'chat:1', { ...deps(ask), kept });
    t.post('r2');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.how('r2')).toBe('Fetch.continueRequest');
    expect(asked).toBe(1);
    endUserLease(t.contents);
  });

  /** #338: the print scripts added, by session: [script, its params]. */
  const printAdds = (t: ReturnType<typeof yourTab>) =>
    t.sent.filter(([m]) => m === 'Page.addScriptToEvaluateOnNewDocument').map(([, , session, params]) => ({ session, ...(params as { source: string; worldName?: string; runImmediately?: boolean }) }));
  /** #338: the identifiers the fake handed out, in order (script-1, script-2, …), and those taken out. */
  const removed = (t: ReturnType<typeof yourTab>) => t.sent.filter(([m]) => m === 'Page.removeScriptToEvaluateOnNewDocument').map(([, , , params]) => (params as { identifier: string }).identifier);

  it('#338: prints held in each frame while it’s on: the binding, the hold and its deadline in the hold’s world, then the page’s own stub, each after Page.enable answers, in the page and in a frame (Argon’s B3)', async () => {
    const t = yourTab();
    (t.debug as unknown as { attach(): void }).attach();
    const token = printTokenOf(t.contents);
    // Page.enable answers a moment later: nothing of the print's is sent before it has, in each session.
    const send = (t.debug as unknown as { sendCommand: (m: string, p: unknown, s?: string) => Promise<unknown> }).sendCommand;
    const enabled = new Set<string | undefined>();
    const early: string[] = [];
    (t.debug as unknown as { sendCommand: typeof send }).sendCommand = async (m, p, s) => {
      if (m === 'Page.enable') {
        await new Promise((r) => setTimeout(r, 5));
        enabled.add(s);
      }
      if ((m === 'Page.addScriptToEvaluateOnNewDocument' || (m === 'Runtime.addBinding' && s === 'f1')) && !enabled.has(s)) early.push(`${m} ${s}`);
      return send(m, p, s);
    };
    const before = Date.now();
    await beginUserAction(t.contents, 'chat:1', deps());
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f1', waitingForDebugger: false, targetInfo: { type: 'iframe' } });
    await new Promise((r) => setTimeout(r, 30));
    expect(early).toEqual([]);
    // The page's binding: in the lease's own session on it (print-1), Runtime on there, never in the page's own session,
    // which the click and page_diagnostics turn on and off (deep.ts).
    expect(t.sent.find(([m]) => m === 'Target.attachToTarget')?.[3]).toEqual({ targetId: 'the-page', flatten: true });
    expect(t.sent.filter(([m]) => m === 'Runtime.enable' || m === 'Runtime.addBinding').map(([m, , s]) => `${m} ${s}`)).toEqual(
      expect.arrayContaining(['Runtime.enable print-1', 'Runtime.addBinding print-1', 'Runtime.enable f1', 'Runtime.addBinding f1']),
    );
    expect(t.sent.some(([m, , s]) => m.startsWith('Runtime.') && m !== 'Runtime.runIfWaitingForDebugger' && s === undefined)).toBe(false);
    for (const [session, said] of [[undefined, 'print-1'], ['f1', 'f1']] as const) {
      expect(t.sent.find(([m, , s]) => m === 'Runtime.addBinding' && s === said)?.[3], String(session)).toEqual({ name: printBinding(token), executionContextName: PRINT_HOLD_WORLD });
      // #624's close hold (the page's only) has its own row.
      const adds = printAdds(t).filter((a) => a.session === session && a.worldName !== CLOSE_HOLD_WORLD);
      expect(adds.map((a) => [a.worldName ?? 'page', a.runImmediately]), String(session)).toEqual([
        [PRINT_HOLD_WORLD, true],
        [PRINT_HOLD_WORLD, true],
        ['page', true],
      ]);
      expect(adds[0]!.source).toBe(printHold(token));
      const until = Number(/= (\d+);/.exec(adds[1]!.source)![1]);
      expect(until).toBeGreaterThanOrEqual(before + PRINT_HOLD_MS);
      expect(adds[2]!.source).toBe(printAsks(token));
    }
    endUserLease(t.contents);
    for (let i = 0; i < 8; i++) await tick();
  });

  it('#338: a held print is said once an action, in fixed words (Fable’s SF1, Argon’s SF3); another binding’s call isn’t; the next action’s print is said too', async () => {
    const t = yourTab();
    const token = printTokenOf(t.contents);
    await beginUserAction(t.contents, 'chat:1', t.deps());
    const held = (name = printBinding(token)) => t.debug.emit('message', {}, 'Runtime.bindingCalled', { name, payload: 'print', executionContextId: 7 });
    held();
    held();
    held('somethingElse');
    expect(t.notes).toEqual(['print: ']);
    endUserAction(t.contents);
    await beginUserAction(t.contents, 'chat:1', t.deps());
    held();
    expect(t.notes).toEqual(['print: ', 'print: ']);
    endUserLease(t.contents);
    for (let i = 0; i < 8; i++) await tick();
    held();
    expect(t.notes).toEqual(['print: ', 'print: ']);
  });

  it.each([
    ['someone else’s attachment', true],
    ['Chord’s own', false],
  ])('#338: at its end, on %s: prints let go in every frame (the deadline over) first; on someone else’s, every script and the binding out (Fable’s B1, Argon’s SF2)', async (_, theirs) => {
    const t = yourTab();
    if (theirs) (t.debug as unknown as { attach(): void }).attach();
    await beginUserAction(t.contents, 'chat:1', deps());
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f1', waitingForDebugger: false, targetInfo: { type: 'iframe' } });
    await tick();
    const added = t.sent.length;
    endUserLease(t.contents);
    for (let i = 0; i < 10; i++) await tick();
    const after = t.sent.slice(added);
    // The deadline over, in the page and the frame, at once.
    for (const session of [undefined, 'f1']) {
      const over = after.find(([m, , s, p]) => m === 'Page.addScriptToEvaluateOnNewDocument' && s === session && (p as { source: string }).source === printUntil(printTokenOf(t.contents), 0));
      expect(over?.[3], String(session)).toMatchObject({ worldName: PRINT_HOLD_WORLD, runImmediately: true });
    }
    if (theirs) {
      // Every script the lease added, out: none runs in a new document after it.
      const ids = Array.from({ length: printAdds(t).length }, (_, i) => `script-${i + 1}`);
      expect(new Set(removed(t))).toEqual(new Set(ids));
      expect(t.sent.filter(([m]) => m === 'Runtime.removeBinding').map(([, , s]) => s)).toEqual(['f1']);
      // The lease's own session on the page, let go; the page's own session's Runtime never touched.
      expect(after.filter(([m]) => m === 'Target.detachFromTarget').map(([, , , p]) => p)).toEqual([{ sessionId: 'print-1' }]);
      expect(after.some(([m, , s]) => m === 'Runtime.disable' && s === undefined)).toBe(false);
      expect(t.attached()).toBe(true);
    } else expect(t.attached()).toBe(false);
  });

  it('#338: a lease superseded on someone else’s attachment takes its print scripts out; the next lease’s go at its own end: all of them, never one left to run (Opus’s S1a; Neon’s B4, round 3, adapted)', async () => {
    const t = yourTab();
    (t.debug as unknown as { attach(): void }).attach();
    let first = true;
    const off = onUserLease((contents) => {
      if (contents !== t.contents || !first) return;
      first = false;
      endUserLease(t.contents, 'chat:1');
    });
    const [one, two] = await Promise.all([beginUserAction(t.contents, 'chat:1', deps()), beginUserAction(t.contents, 'chat:2', deps(() => new Promise(() => undefined)))]);
    off();
    for (let i = 0; i < 8; i++) await tick();
    expect([one, two]).toEqual(['on', 'on']);
    endUserLease(t.contents);
    for (let i = 0; i < 10; i++) await tick();
    const kept = printAdds(t).map((_, i) => `script-${i + 1}`).filter((id) => !removed(t).includes(id));
    expect(printAdds(t).length).toBeGreaterThan(3);
    expect(kept).toEqual([]);
    // Each lease's own session on the page, let go too.
    const opened = t.sent.filter(([m]) => m === 'Target.attachToTarget').length;
    expect(opened).toBeGreaterThan(1);
    expect(t.sent.filter(([m]) => m === 'Target.detachFromTarget').length).toBe(opened);
  });

  it('#338: a frame that came mid-lease, its print script still being added as the lease ends: taken out as it answers, never left to run (Opus’s S1b)', async () => {
    const t = yourTab();
    (t.debug as unknown as { attach(): void }).attach();
    const send = (t.debug as unknown as { sendCommand: (m: string, p: unknown, s?: string) => Promise<unknown> }).sendCommand;
    let answer: () => void = () => undefined;
    const late = new Promise<void>((done) => (answer = done));
    (t.debug as unknown as { sendCommand: typeof send }).sendCommand = async (m, p, s) => {
      // The frame's page stub answers only once the lease's end has gone by.
      if (m === 'Page.addScriptToEvaluateOnNewDocument' && s === 'f1' && !(p as { worldName?: string }).worldName) await late;
      return send(m, p, s);
    };
    expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('on');
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f1', waitingForDebugger: false, targetInfo: { type: 'iframe' } });
    for (let i = 0; i < 6; i++) await tick();
    endUserLease(t.contents);
    for (let i = 0; i < 12; i++) await tick();
    answer();
    for (let i = 0; i < 12; i++) await tick();
    const added = printAdds(t).filter((a) => a.session === 'f1' && !a.worldName);
    expect(added).toHaveLength(1);
    const kept = printAdds(t).map((_, i) => `script-${i + 1}`).filter((id) => !removed(t).includes(id));
    expect(kept).toEqual([]);
  });

  it('#338: the lease ended while a print script was being added: taken out as it answers, never kept (Opus’s S1b)', async () => {
    const t = yourTab();
    (t.debug as unknown as { attach(): void }).attach();
    const send = (t.debug as unknown as { sendCommand: (m: string, p: unknown, s?: string) => Promise<unknown> }).sendCommand;
    let once = true;
    (t.debug as unknown as { sendCommand: typeof send }).sendCommand = async (m, p, s) => {
      // The page's stub answers only after the lease has been ended.
      if (m === 'Page.addScriptToEvaluateOnNewDocument' && once && (p as { source: string }).source.startsWith('(() => {\n  const Doc')) {
        once = false;
        endUserLease(t.contents);
      }
      return send(m, p, s);
    };
    expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('no');
    for (let i = 0; i < 10; i++) await tick();
    const kept = printAdds(t).map((_, i) => `script-${i + 1}`).filter((id) => !removed(t).includes(id));
    expect(kept).toEqual([]);
  });

  it('a frame gone is let go of: on someone else’s attachment, Fetch goes off in the frames still there, not in one gone', async () => {
    const t = yourTab();
    (t.debug as unknown as { attach(): void }).attach();
    await beginUserAction(t.contents, 'chat:1', deps());
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f1', waitingForDebugger: false, targetInfo: { type: 'iframe' } });
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f2', waitingForDebugger: false, targetInfo: { type: 'iframe' } });
    await tick();
    t.debug.emit('message', {}, 'Target.detachedFromTarget', { sessionId: 'f1' });
    endUserLease(t.contents);
    for (let i = 0; i < 6; i++) await tick();
    expect(t.sent.filter(([m]) => m === 'Fetch.disable').map(([, , s]) => s)).toEqual(['f2', undefined]);
    // Someone else's attachment stays.
    expect(t.attached()).toBe(true);
  });

  it('an action’s end belongs to its own lease: one ending late, after its lease was replaced, leaves the new lease alone (Neon’s B3, round 3)', async () => {
    vi.useFakeTimers();
    const t = yourTab();
    const first = await watch.beginUserAction(t.contents, 'chat:1', deps());
    endUserLease(t.contents);
    await vi.advanceTimersByTimeAsync(0);
    const second = await watch.beginUserAction(t.contents, 'chat:1', deps());
    expect(second.begun).toBe('on');
    // Action 1's late finally: nothing happens to lease 2 (no tail started, its action still counted).
    first.end();
    first.end();
    await vi.advanceTimersByTimeAsync(TAIL_MS * 4);
    expect(userTabActing(t.contents)).toBe(true);
    expect(t.attached()).toBe(true);
    // Its own end, once: the tail, then off.
    second.end();
    second.end();
    await vi.advanceTimersByTimeAsync(TAIL_MS + 100);
    expect(userTabActing(t.contents)).toBe(false);
  });

  it('a lease’s cleanup that runs after the next lease was set up leaves the next one alone, and hands it Chord’s attachment (Neon’s B4, round 3)', async () => {
    const t = yourTab();
    // The first lease ends the moment it's handed out, while the second's set-up is already waiting in the queue.
    let first = true;
    const off = onUserLease((contents) => {
      if (contents !== t.contents || !first) return;
      first = false;
      // Its own chat's Stop: the other chat's begin goes on.
      endUserLease(t.contents, 'chat:1');
    });
    const [one, two] = await Promise.all([beginUserAction(t.contents, 'chat:1', deps()), beginUserAction(t.contents, 'chat:2', deps(() => new Promise(() => undefined)))]);
    off();
    for (let i = 0; i < 6; i++) await tick();
    expect([one, two]).toEqual(['on', 'on']);
    // The second lease is whole: attached, its hold on (what the page sends is held for it).
    expect(userTabActing(t.contents)).toBe(true);
    expect(t.attached()).toBe(true);
    t.post('r1');
    await tick();
    expect(t.how('r1')).toBe('held');
    // Ended, it lets go of the attachment it was handed.
    endUserLease(t.contents);
    for (let i = 0; i < 6; i++) await tick();
    expect(t.attached()).toBe(false);
  });

  it('#608: a lease superseded on someone else’s attachment lets go of its workers’ share: once the next ends too, discovery and ServiceWorker are off (Fable’s S2 on #618)', async () => {
    const t = yourTab();
    (t.debug as unknown as { attach(): void }).attach();
    let first = true;
    const off = onUserLease((contents) => {
      if (contents !== t.contents || !first) return;
      first = false;
      endUserLease(t.contents, 'chat:1');
    });
    const [one, two] = await Promise.all([beginUserAction(t.contents, 'chat:1', deps()), beginUserAction(t.contents, 'chat:2', deps(() => new Promise(() => undefined)))]);
    off();
    for (let i = 0; i < 6; i++) await tick();
    expect([one, two]).toEqual(['on', 'on']);
    // The first's end left the second's on.
    expect(t.sent.some(([m, , , p]) => m === 'Target.setDiscoverTargets' && (p as { discover: boolean }).discover === false)).toBe(false);
    endUserLease(t.contents);
    for (let i = 0; i < 12; i++) await tick();
    expect(t.sent.filter(([m, , , p]) => m === 'Target.setDiscoverTargets' && (p as { discover: boolean }).discover === false)).toHaveLength(1);
    expect(t.sent.filter(([m]) => m === 'ServiceWorker.disable')).toHaveLength(1);
  });

  it('a catch that can’t be turned on fails closed: on the page, no lease; on a frame there as it begins, no lease, the frame left paused (Neon’s B3 on #150)', async () => {
    for (const method of ['Page.enable', 'Page.setInterceptFileChooserDialog', 'WebAuthn.enable', 'Network.enable', 'Network.setBypassServiceWorker', 'Page.addScriptToEvaluateOnNewDocument']) {
      const t = yourTab();
      const send = (t.debug as unknown as { sendCommand: (m: string, p: unknown, s?: string) => Promise<void> }).sendCommand;
      (t.debug as unknown as { sendCommand: typeof send }).sendCommand = async (m, p, s) => {
        if (m === method && !s) throw new Error('not supported');
        return send(m, p, s);
      };
      expect(await beginUserAction(t.contents, 'chat:1', t.deps()), method).toBe('no');
      expect(t.attached(), method).toBe(false);
    }
    for (const method of ['Page.enable', 'Page.setInterceptFileChooserDialog', 'WebAuthn.enable', 'Network.enable', 'Network.setBypassServiceWorker', 'Page.addScriptToEvaluateOnNewDocument']) {
      const t = yourTab();
      const send = (t.debug as unknown as { sendCommand: (m: string, p: unknown, s?: string) => Promise<void> }).sendCommand;
      (t.debug as unknown as { sendCommand: typeof send }).sendCommand = async (m, p, s) => {
        if (m === method && s === 'f1') throw new Error('target closed');
        await send(m, p, s);
        if (m === 'Target.setAutoAttach' && !s) t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f1', waitingForDebugger: true, targetInfo: { type: 'iframe' } });
      };
      expect(await beginUserAction(t.contents, 'chat:1', t.deps()), `frame ${method}`).toBe('no');
      expect(t.sent.some(([m, , s]) => m === 'Runtime.runIfWaitingForDebugger' && s === 'f1'), `frame ${method}`).toBe(false);
    }
  });

  it('#627 r4 (Fable’s N): the page’s own target can’t be read (Target.getTargetInfo fails): no lease, as pickers refuse (its top’s navigation couldn’t be told)', async () => {
    const t = yourTab();
    const send = (t.debug as unknown as { sendCommand: (m: string, p: unknown, s?: string) => Promise<unknown> }).sendCommand;
    (t.debug as unknown as { sendCommand: typeof send }).sendCommand = async (m, p, s) => {
      if (m === 'Target.getTargetInfo') throw new Error('not allowed');
      return send(m, p, s);
    };
    expect(await beginUserAction(t.contents, 'chat:1', t.deps())).toBe('no');
    for (let i = 0; i < 8; i++) await tick();
  });

  it.each(['Target.attachToTarget', 'Runtime.enable', 'Runtime.addBinding'])(
    '#338: the page’s binding can’t be had (%s fails): the lease is still on and prints still held in the page, only not said',
    async (method) => {
      const t = yourTab();
      const send = (t.debug as unknown as { sendCommand: (m: string, p: unknown, s?: string) => Promise<unknown> }).sendCommand;
      // The print session's own (its first getTargetInfo; the workers' read of the context, #608, answers).
      let first = true;
      (t.debug as unknown as { sendCommand: typeof send }).sendCommand = async (m, p, s) => {
        if (m === method && (s === undefined || s.startsWith('print-')) && (m !== 'Target.getTargetInfo' || first)) {
          first = false;
          throw new Error('not allowed');
        }
        return send(m, p, s);
      };
      expect(await beginUserAction(t.contents, 'chat:1', t.deps())).toBe('on');
      const token = printTokenOf(t.contents);
      expect(t.sent.filter(([m, , s]) => m === 'Page.addScriptToEvaluateOnNewDocument' && s === undefined).map(([, , , p]) => (p as { source: string }).source)).toEqual(
        expect.arrayContaining([printHold(token), printAsks(token)]),
      );
      endUserLease(t.contents);
      for (let i = 0; i < 8; i++) await tick();
    },
  );

  /** #346: a tab of yours whose page has a frame in another process (f1), announced as the first lease's auto-attach is on. */
  const withFrame = (t: ReturnType<typeof yourTab>, gate?: (m: string, p: unknown, s?: string) => Promise<void> | undefined) => {
    const send = (t.debug as unknown as { sendCommand: (m: string, p: unknown, s?: string) => Promise<unknown> }).sendCommand;
    let announced = false;
    (t.debug as unknown as { sendCommand: typeof send }).sendCommand = async (m, p, s) => {
      // Sent as it's called (a gate only when there is one), so what's sent at once is seen at once.
      const held = gate?.(m, p, s);
      if (held) await held;
      const answer = await send(m, p, s);
      if (m === 'Target.setAutoAttach' && !s && !announced) {
        announced = true;
        t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f1', waitingForDebugger: false, targetInfo: { type: 'iframe' } });
      }
      return answer;
    };
  };
  const untilZero = (t: ReturnType<typeof yourTab>, from = 0) =>
    t.sent.slice(from).filter(([m, , , p]) => m === 'Page.addScriptToEvaluateOnNewDocument' && (p as { source: string }).source === printUntil(printTokenOf(t.contents), 0)).map(([, , s]) => s);

  it.each(['Runtime.enable', 'Runtime.addBinding'])('#346: a frame’s binding that can’t be had (%s fails there): the lease is on, and that frame’s prints still held, only not said (Fable’s nit 2, round 2)', async (method) => {
    const t = yourTab();
    withFrame(t, async (m, _p, s) => {
      if (m === method && s === 'f1') throw new Error('not allowed');
    });
    expect(await beginUserAction(t.contents, 'chat:1', t.deps())).toBe('on');
    const token = printTokenOf(t.contents);
    expect(printAdds(t).filter((a) => a.session === 'f1').map((a) => a.source)).toEqual(expect.arrayContaining([printHold(token), printAsks(token)]));
    endUserLease(t.contents);
    for (let i = 0; i < 8; i++) await tick();
  });

  it('#346: a lease superseded while it held a frame in another process: the lease now on takes the frame on (held there through it), and lets it go at its own end (Neon’s B2, round 2 = Opus’s SF-A)', async () => {
    const t = yourTab();
    (t.debug as unknown as { attach(): void }).attach();
    withFrame(t);
    const token = printTokenOf(t.contents);
    let first = true;
    const off = onUserLease((contents) => {
      if (contents !== t.contents || !first) return;
      first = false;
      endUserLease(t.contents, 'chat:1');
    });
    const [one, two] = await Promise.all([beginUserAction(t.contents, 'chat:1', deps()), beginUserAction(t.contents, 'chat:2', deps(() => new Promise(() => undefined)))]);
    off();
    for (let i = 0; i < 12; i++) await tick();
    expect([one, two]).toEqual(['on', 'on']);
    // The first lease's frame, held by the second: its own hold and stub there (a second set), Fetch on again.
    const holds = printAdds(t).filter((a) => a.session === 'f1' && a.source === printHold(token));
    expect(holds).toHaveLength(2);
    expect(t.sent.filter(([m, , s]) => m === 'Fetch.enable' && s === 'f1')).toHaveLength(2);
    // Held while the second is on: in the page and in that frame, the last deadline sent is the second's, ahead (the
    // first's end let prints go before the second was set up; the second's deadline came after it).
    const mid = t.sent.length;
    const lastUntil = (session: string | undefined) =>
      Number(/= (\d+);/.exec([...printAdds(t)].reverse().find((a) => a.session === session && /UNTIL\] = \d+/.test(a.source))!.source)![1]);
    expect(lastUntil(undefined)).toBeGreaterThan(Date.now());
    expect(lastUntil('f1')).toBeGreaterThan(Date.now());
    endUserLease(t.contents);
    for (let i = 0; i < 12; i++) await tick();
    // At the second's end: the deadline over in the page and in that frame; every print script out.
    expect(untilZero(t, mid)).toEqual(expect.arrayContaining([undefined, 'f1']));
    const kept = printAdds(t).map((_, i) => `script-${i + 1}`).filter((id) => !removed(t).includes(id));
    expect(kept).toEqual([]);
  });

  it('#346: as the lease ends, the deadline over in every frame before anything is awaited (your own Print as you take the tab back: Opus’s SF-B, round 2); that script taken out as it answers', async () => {
    const t = yourTab();
    (t.debug as unknown as { attach(): void }).attach();
    withFrame(t);
    expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('on');
    const mid = t.sent.length;
    endUserLease(t.contents);
    // At once, not after a tick.
    expect(untilZero(t, mid)).toEqual([undefined, 'f1']);
    for (let i = 0; i < 12; i++) await tick();
    const kept = printAdds(t).map((_, i) => `script-${i + 1}`).filter((id) => !removed(t).includes(id));
    expect(kept).toEqual([]);
  });

  it('#346: an action’s renewal of the hold answered after the lease ended: taken out at once, never left to run in new documents (Neon’s SF1, round 2)', async () => {
    const t = yourTab();
    (t.debug as unknown as { attach(): void }).attach();
    const start = Date.now();
    let answer: () => void = () => undefined;
    const late = new Promise<void>((done) => (answer = done));
    withFrame(t, async (m, p) => {
      // The renewal's deadline (past the first's): answered only once the lease is over.
      const until = m === 'Page.addScriptToEvaluateOnNewDocument' ? Number(/= (\d+);/.exec((p as { source: string }).source)?.[1] ?? 0) : 0;
      if (until > start + PRINT_HOLD_MS + 60_000) await late;
    });
    expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('on');
    // The next action, six minutes on: the hold renewed.
    const now = vi.spyOn(Date, 'now').mockReturnValue(start + 6 * 60_000);
    try {
      expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('on');
      endUserLease(t.contents);
      for (let i = 0; i < 12; i++) await tick();
      answer();
      for (let i = 0; i < 12; i++) await tick();
    } finally {
      now.mockRestore();
    }
    const renewals = printAdds(t).filter((a) => Number(/= (\d+);/.exec(a.source)?.[1] ?? 0) > start + PRINT_HOLD_MS + 60_000);
    expect(renewals.length).toBeGreaterThan(0);
    const kept = printAdds(t).map((_, i) => `script-${i + 1}`).filter((id) => !removed(t).includes(id));
    expect(kept).toEqual([]);
  });

  it.each(['Fetch.enable', 'Page.enable'])('#346: a frame still being held as the lease ends (%s answers after): nothing of the print’s turned on there after the end (Neon’s SF2, round 2)', async (method) => {
    const t = yourTab();
    (t.debug as unknown as { attach(): void }).attach();
    let answer: () => void = () => undefined;
    const late = new Promise<void>((done) => (answer = done));
    const send = (t.debug as unknown as { sendCommand: (m: string, p: unknown, s?: string) => Promise<unknown> }).sendCommand;
    (t.debug as unknown as { sendCommand: typeof send }).sendCommand = async (m, p, s) => {
      if (m === method && s === 'f2') await late;
      return send(m, p, s);
    };
    expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('on');
    // A frame that comes mid-lease.
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f2', waitingForDebugger: false, targetInfo: { type: 'iframe' } });
    await tick();
    endUserLease(t.contents);
    for (let i = 0; i < 12; i++) await tick();
    const mid = t.sent.length;
    answer();
    for (let i = 0; i < 12; i++) await tick();
    const after = t.sent.slice(mid).filter(([m, , s]) => s === 'f2' && ['Runtime.enable', 'Runtime.addBinding', 'Page.addScriptToEvaluateOnNewDocument', ...(method === 'Fetch.enable' ? ['Page.enable', 'Target.setAutoAttach'] : [])].includes(m));
    expect(after.map(([m]) => m)).toEqual([]);
  });

  /** #359: the lease's deps, its clipboard check taking 30 ms as it ends (its cleanup waits on it, the queue doesn't). */
  const slowClipboard = () => ({
    ...deps(),
    clipboard: { snapshot: async () => ({ text: 'x' }), same: () => new Promise<boolean>((done) => setTimeout(() => done(true), 30)), restore: async () => true },
  });
  /** #359: the last deadline sent to a session (its documents' now), in ms. */
  const lastUntil = (t: ReturnType<typeof yourTab>, session: string | undefined) => {
    const last = [...printAdds(t)].reverse().find((a) => a.session === session && /UNTIL\] = \d+/.test(a.source));
    return last ? Number(/UNTIL\] = (\d+)/.exec(last.source)![1]) : null;
  };

  it('#359: the next lease begun before the last one’s cleanup has run: it holds that lease’s frame in its own set-up, before it answers, never with the frame’s deadline over (Neon’s SF-R3-1)', async () => {
    const t = yourTab();
    (t.debug as unknown as { attach(): void }).attach();
    withFrame(t);
    const token = printTokenOf(t.contents);
    expect(await beginUserAction(t.contents, 'chat:1', slowClipboard())).toBe('on');
    endUserLease(t.contents, 'chat:1');
    // The first lease's end let the frame's prints go (letPrintsGo); its cleanup waits on the clipboard.
    expect(lastUntil(t, 'f1')).toBe(0);
    expect(await beginUserAction(t.contents, 'chat:2', deps())).toBe('on');
    // As the second answers: the frame held by it (its hold there, its deadline ahead).
    expect(printAdds(t).filter((a) => a.session === 'f1' && a.source === printHold(token))).toHaveLength(2);
    expect(lastUntil(t, 'f1')).toBeGreaterThan(Date.now());
    await new Promise((r) => setTimeout(r, 60));
    for (let i = 0; i < 12; i++) await tick();
    endUserLease(t.contents);
    for (let i = 0; i < 12; i++) await tick();
    expect(lastUntil(t, 'f1')).toBe(0);
    const kept = printAdds(t).map((_, i) => `script-${i + 1}`).filter((id) => !removed(t).includes(id));
    expect(kept).toEqual([]);
  });

  it.each([
    ['announced to the first lease after its end', 'after'],
    ['the first lease still holding it as it ended', 'during'],
  ])('#359: a frame paused waiting for the debugger, %s: the next lease holds it, then runs it, never left blank (Opus’s nit 2)', async (_, when) => {
    const t = yourTab();
    (t.debug as unknown as { attach(): void }).attach();
    let answer: () => void = () => undefined;
    const late = new Promise<void>((done) => (answer = done));
    const send = (t.debug as unknown as { sendCommand: (m: string, p: unknown, s?: string) => Promise<unknown> }).sendCommand;
    (t.debug as unknown as { sendCommand: typeof send }).sendCommand = async (m, p, s) => {
      // During: the first lease's hold of the frame answers only after its end.
      if (when === 'during' && m === 'Fetch.enable' && s === 'f3' && !t.sent.some(([x, , y]) => x === 'Fetch.enable' && y === 'f3')) {
        t.sent.push([m, '', s, p]);
        await late;
        return undefined;
      }
      return send(m, p, s);
    };
    expect(await beginUserAction(t.contents, 'chat:1', slowClipboard())).toBe('on');
    if (when === 'during') {
      t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f3', waitingForDebugger: true, targetInfo: { type: 'iframe' } });
      await tick();
    }
    endUserLease(t.contents, 'chat:1');
    if (when === 'after') t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f3', waitingForDebugger: true, targetInfo: { type: 'iframe' } });
    answer();
    expect(await beginUserAction(t.contents, 'chat:2', deps())).toBe('on');
    // As the second answers, not later: held by it (Fetch on there, its hold), then run (Neon's SF-3 on #366).
    const run = t.sent.findIndex(([m, , s]) => m === 'Runtime.runIfWaitingForDebugger' && s === 'f3');
    expect(run).toBeGreaterThan(-1);
    const held = t.sent.findLastIndex(([m, , s]) => m === 'Fetch.enable' && s === 'f3');
    expect(held).toBeLessThan(run);
    expect(printAdds(t).some((a) => a.session === 'f3' && a.source === printHold(printTokenOf(t.contents)))).toBe(true);
    await new Promise((r) => setTimeout(r, 60));
    for (let i = 0; i < 12; i++) await tick();
    endUserLease(t.contents);
    for (let i = 0; i < 12; i++) await tick();
  });

  it('#366: the debugger let go while a lease ends: its frames aren’t left for the next lease, on a new attachment (they went with it), so it begins (Neon’s SF-1)', async () => {
    const t = yourTab();
    (t.debug as unknown as { attach(): void }).attach();
    let gone = false;
    withFrame(t, async (_m, _p, s) => {
      // The first attachment's frame session, dead once it let go.
      if (gone && s === 'f1') throw new Error('No session with given id');
    });
    expect(await beginUserAction(t.contents, 'chat:1', slowClipboard())).toBe('on');
    endUserLease(t.contents, 'chat:1');
    // Someone's DevTools let go and attached again while the first lease's cleanup waits on the clipboard.
    (t.debug as unknown as { detach(): void }).detach();
    gone = true;
    (t.debug as unknown as { attach(): void }).attach();
    expect(await beginUserAction(t.contents, 'chat:2', deps())).toBe('on');
    await new Promise((r) => setTimeout(r, 60));
    for (let i = 0; i < 12; i++) await tick();
    endUserLease(t.contents);
    for (let i = 0; i < 12; i++) await tick();
  });

  it.each([
    ['still there', true],
    ['gone first', false],
  ])('#366: auto-attach can’t be turned off, and a frame announced paused as the lease ends (%s), with no lease next: run at the cleanup, its catches off, and left as running (Neon’s SF-2; nit A)', async (_, there) => {
    const t = yourTab();
    (t.debug as unknown as { attach(): void }).attach();
    withFrame(t, async (m, p, s) => {
      if (m === 'Target.setAutoAttach' && !s && (p as { autoAttach: boolean }).autoAttach === false) throw new Error('not allowed');
    });
    expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('on');
    endUserLease(t.contents);
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f3', waitingForDebugger: true, targetInfo: { type: 'iframe' } });
    if (!there) t.debug.emit('message', {}, 'Target.detachedFromTarget', { sessionId: 'f3' });
    for (let i = 0; i < 16; i++) await tick();
    const runs = () => t.sent.filter(([m, , s]) => m === 'Runtime.runIfWaitingForDebugger' && s === 'f3').length;
    expect(runs()).toBe(there ? 1 : 0);
    // The next lease, later: it holds the frame (if it's there), and never runs it again.
    expect(await beginUserAction(t.contents, 'chat:2', deps())).toBe('on');
    expect(t.sent.filter(([m, , s]) => m === 'Fetch.enable' && s === 'f3')).toHaveLength(there ? 1 : 0);
    expect(runs()).toBe(there ? 1 : 0);
    endUserLease(t.contents);
    for (let i = 0; i < 12; i++) await tick();
  });

  it('#366: a paused frame that goes away while the cleanup runs it: never left for the next lease, which begins (Neon’s round 2, 1)', async () => {
    const t = yourTab();
    (t.debug as unknown as { attach(): void }).attach();
    withFrame(t, async (m, p, s) => {
      if (m === 'Target.setAutoAttach' && !s && (p as { autoAttach: boolean }).autoAttach === false) throw new Error('not allowed');
      // The frame goes as it's run: its session is dead from here.
      if (m === 'Runtime.runIfWaitingForDebugger' && s === 'f3') t.debug.emit('message', {}, 'Target.detachedFromTarget', { sessionId: 'f3' });
      if (s === 'f3' && m !== 'Runtime.runIfWaitingForDebugger') throw new Error('No session with given id');
    });
    expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('on');
    endUserLease(t.contents);
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f3', waitingForDebugger: true, targetInfo: { type: 'iframe' } });
    for (let i = 0; i < 16; i++) await tick();
    expect(t.sent.some(([m, , s]) => m === 'Runtime.runIfWaitingForDebugger' && s === 'f3')).toBe(true);
    expect(await beginUserAction(t.contents, 'chat:2', deps())).toBe('on');
    endUserLease(t.contents);
    for (let i = 0; i < 12; i++) await tick();
  });

  it.each([
    ['while the cleanup runs', 'during'],
    ['between leases, with nothing listening', 'between'],
  ])('#366: someone else’s attachment let go %s (auto-attach couldn’t be turned off): its frame sessions aren’t left for the next lease, which begins (Neon’s round 2, 2 and 3)', async (_, when) => {
    const t = yourTab();
    (t.debug as unknown as { attach(): void }).attach();
    let gone = false;
    const letGo = () => {
      // DevTools closed: its attachment, and every session on it, gone; the next lease attaches Chord's own.
      (t.debug as unknown as { detach(): void }).detach();
      gone = true;
    };
    withFrame(t, async (m, p, s) => {
      if (gone && s === 'f1') throw new Error('No session with given id');
      if (m === 'Target.setAutoAttach' && !s && (p as { autoAttach: boolean }).autoAttach === false) {
        if (when === 'during') {
          letGo();
          (t.debug as unknown as { attach(): void }).attach();
        }
        throw new Error('not allowed');
      }
    });
    expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('on');
    endUserLease(t.contents);
    for (let i = 0; i < 16; i++) await tick();
    if (when === 'between') letGo();
    expect(await beginUserAction(t.contents, 'chat:2', deps())).toBe('on');
    expect(t.sent.filter(([m, , s]) => m === 'Fetch.enable' && s === 'f1')).toHaveLength(1);
    endUserLease(t.contents);
    for (let i = 0; i < 12; i++) await tick();
  });

  it('#366: a frame gone (detached) while the lease is set up, its hold failing: not a frame that can’t be held, so the lease begins (Opus’s note)', async () => {
    const t = yourTab();
    (t.debug as unknown as { attach(): void }).attach();
    const send = (t.debug as unknown as { sendCommand: (m: string, p: unknown, s?: string) => Promise<unknown> }).sendCommand;
    (t.debug as unknown as { sendCommand: typeof send }).sendCommand = async (m, p, s) => {
      if (m === 'Fetch.enable' && s === 'f5') {
        t.debug.emit('message', {}, 'Target.detachedFromTarget', { sessionId: 'f5' });
        throw new Error('No session with given id');
      }
      const answer = await send(m, p, s);
      if (m === 'Target.setAutoAttach' && !s) t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f5', waitingForDebugger: true, targetInfo: { type: 'iframe' } });
      return answer;
    };
    expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('on');
    endUserLease(t.contents);
    for (let i = 0; i < 12; i++) await tick();
  });

  /**
   * #370: a tab of yours on someone else's attachment, with two frames in other processes; once `stall` is on, each
   * session answers after `slow` ms (Infinity: never, a hung page), and what was sent from then on is kept.
   */
  const stalling = (t: ReturnType<typeof yourTab>, slow: (session: string | undefined, method: string) => number, fails: (session: string | undefined, method: string, params: unknown) => boolean = () => false) => {
    (t.debug as unknown as { attach(): void }).attach();
    const send = (t.debug as unknown as { sendCommand: (m: string, p: unknown, s?: string) => Promise<unknown> }).sendCommand;
    const state = { stall: false, sent: [] as { m: string; s: string | undefined; at: number; p: unknown }[] };
    let announced = false;
    /** Auto-attach turned off at the top: Chromium detaches the frames, and their sessions answer no more. */
    let framesGone = false;
    (t.debug as unknown as { sendCommand: typeof send }).sendCommand = async (m, p, s) => {
      if (state.stall) state.sent.push({ m, s, at: Date.now(), p });
      // Sent, as Chord sends it; a detached frame's session answers it with an error, stalled or not.
      if (framesGone && s !== undefined) throw new Error(`No session with given id: ${s}`);
      if (state.stall) {
        if (fails(s, m, p)) throw new Error('not allowed');
        // A hung page's renderer answers nothing; what the browser process answers (Target, Fetch, WebAuthn) still
        // answers, as Chromium does (Opus's probe on #379).
        const ms = /^(Target|Fetch|WebAuthn)\./.test(m) ? 0 : slow(s, m);
        if (ms === Infinity) return new Promise(() => undefined);
        await new Promise((r) => setTimeout(r, ms));
      }
      const answer = await send(m, p, s);
      if (m === 'Target.setAutoAttach' && !s && (p as { autoAttach?: boolean } | undefined)?.autoAttach === false) framesGone = true;
      if (m === 'Target.setAutoAttach' && !s && !announced) {
        announced = true;
        for (const sessionId of ['f1', 'f2']) t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId, waitingForDebugger: false, targetInfo: { type: 'iframe' } });
      }
      return answer;
    };
    return state;
  };

  it('#370: a hung page (and its frames) let go of in a few COMMAND_MS, not one command after another: every session’s Fetch.disable tried once, within 4 × COMMAND_MS', async () => {
    vi.useFakeTimers();
    try {
      const t = yourTab();
      const state = stalling(t, () => Infinity);
      expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('on');
      state.stall = true;
      const start = Date.now();
      endUserLease(t.contents);
      await vi.advanceTimersByTimeAsync(4 * COMMAND_MS);
      const fetchOff = state.sent.filter((c) => c.m === 'Fetch.disable');
      expect(fetchOff.map((c) => c.s ?? 'page').sort()).toEqual(['f1', 'f2', 'page']);
      expect(fetchOff.every((c) => c.at - start < 4 * COMMAND_MS)).toBe(true);
      // What the page would feel left on, tried in each too: the file chooser back, WebAuthn's own UI back.
      // All at once in each, in the round after the one that timed out: never one after another.
      for (const m of ['Page.setInterceptFileChooserDialog', 'WebAuthn.disable']) {
        const sent = state.sent.filter((c) => c.m === m);
        expect(sent.map((c) => c.s ?? 'page').sort(), m).toEqual(['f1', 'f2', 'page']);
        expect(sent.every((c) => c.at - start < 2 * COMMAND_MS), m).toBe(true);
      }
      // Nothing more waits on them: the whole end is over well before the old ~30 commands' time.
      await vi.advanceTimersByTimeAsync(2 * COMMAND_MS);
      const after = state.sent.length;
      await vi.advanceTimersByTimeAsync(60 * COMMAND_MS);
      expect(state.sent.length).toBe(after);
    } finally {
      vi.useRealTimers();
    }
  });

  it('#379: a hung page: auto-attach still turned off (it answers in the browser process), and the lease’s own session on the page let go of (Opus’s and Neon’s B1, Opus’s S2)', async () => {
    vi.useFakeTimers();
    try {
      const t = yourTab();
      const state = stalling(t, () => Infinity);
      expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('on');
      state.stall = true;
      endUserLease(t.contents);
      await vi.advanceTimersByTimeAsync(10 * COMMAND_MS);
      expect(state.sent.some((c) => c.m === 'Target.setAutoAttach' && c.s === undefined && (c.p as { autoAttach: boolean }).autoAttach === false)).toBe(true);
      expect(state.sent.some((c) => c.m === 'Target.detachFromTarget' && (c.p as { sessionId?: string }).sessionId?.startsWith('print-'))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('#379: a hung session’s other commands sent anyway, all at once, in their order (they run once it answers: a page only slow ends clean), waited for once (Opus’s S1)', async () => {
    vi.useFakeTimers();
    try {
      const t = yourTab();
      const state = stalling(t, (s) => (s === 'f1' ? Infinity : 0));
      expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('on');
      state.stall = true;
      const start = Date.now();
      endUserLease(t.contents);
      await vi.advanceTimersByTimeAsync(10 * COMMAND_MS);
      const CATCHES = ['Fetch.disable', 'Network.disable', 'Runtime.removeBinding', 'Runtime.disable', 'Page.disable', 'WebAuthn.disable', 'Page.setInterceptFileChooserDialog'];
      const f1 = state.sent.filter((c) => c.s === 'f1' && CATCHES.includes(c.m));
      expect(f1.map((c) => c.m)).toEqual(CATCHES);
      // All in one round: sent together, after the one that timed out.
      expect(new Set(f1.map((c) => c.at)).size).toBe(1);
      expect(f1.every((c) => c.at - start < 2 * COMMAND_MS)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('#379: a deadline’s script that times out marks the session hung too: the rest is sent at once, not one more COMMAND_MS later (Neon’s SF1)', async () => {
    vi.useFakeTimers();
    try {
      const t = yourTab();
      const state = stalling(t, (s, m) => (s === 'f1' && (m === 'Page.addScriptToEvaluateOnNewDocument' || m === 'Network.disable') ? Infinity : 0));
      expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('on');
      state.stall = true;
      const start = Date.now();
      endUserLease(t.contents);
      await vi.advanceTimersByTimeAsync(10 * COMMAND_MS);
      const pageOff = state.sent.find((c) => c.s === 'f1' && c.m === 'Page.disable');
      expect(pageOff).toBeDefined();
      expect(pageOff!.at - start < 2 * COMMAND_MS).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('#379: a paused frame whose run times out stays paused for the next lease, which runs it (Neon’s and Opus’s B2)', async () => {
    vi.useFakeTimers();
    try {
      const t = yourTab();
      const state = stalling(
        t,
        // Every renderer command on f3 stalls (a frame that answers nothing), not only its run.
        (s) => (s === 'f3' ? Infinity : 0),
        // Auto-attach can't be turned off: the frames are left for the next lease.
        (s, m, p) => m === 'Target.setAutoAttach' && s === undefined && (p as { autoAttach: boolean }).autoAttach === false,
      );
      expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('on');
      state.stall = true;
      endUserLease(t.contents);
      t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f3', waitingForDebugger: true, targetInfo: { type: 'iframe' } });
      await vi.advanceTimersByTimeAsync(10 * COMMAND_MS);
      expect(state.sent.filter((c) => c.s === 'f3' && c.m === 'Runtime.runIfWaitingForDebugger')).toHaveLength(1);
      // The frame wakes; the next lease holds it and runs it.
      state.stall = false;
      const beforeLease2 = t.sent.length;
      const next = beginUserAction(t.contents, 'chat:2', deps());
      await vi.advanceTimersByTimeAsync(COMMAND_MS);
      expect(await next).toBe('on');
      // Run by lease 2 itself, not only by the lease before it.
      expect(t.sent.slice(beforeLease2).filter(([m, , s]) => m === 'Runtime.runIfWaitingForDebugger' && s === 'f3').length).toBeGreaterThanOrEqual(1);
      endUserLease(t.contents);
      await vi.advanceTimersByTimeAsync(10 * COMMAND_MS);
    } finally {
      vi.useRealTimers();
    }
  });

  it('#379: a frame’s Network.enable answering after the lease ended never turns the service-worker bypass back on (Neon’s SF2, C3)', async () => {
    vi.useFakeTimers();
    try {
      const t = yourTab();
      const state = stalling(t, (s, m) => (s === 'f9' && m === 'Network.enable' ? COMMAND_MS - 500 : 0));
      expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('on');
      state.stall = true;
      // A frame that comes mid-lease: its Network.enable slow.
      t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f9', waitingForDebugger: false, targetInfo: { type: 'iframe' } });
      await vi.advanceTimersByTimeAsync(100);
      endUserLease(t.contents);
      await vi.advanceTimersByTimeAsync(10 * COMMAND_MS);
      const bypass = state.sent.filter((c) => c.s === 'f9' && c.m === 'Network.setBypassServiceWorker');
      expect(bypass.at(-1)?.p).toEqual({ bypass: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it('#370: a frame that hangs partway (its Network.disable never answers): the file chooser and WebAuthn still turned back after it', async () => {
    vi.useFakeTimers();
    try {
      const t = yourTab();
      const state = stalling(t, (s, m) => (s === 'f1' && m === 'Network.disable' ? Infinity : 0));
      expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('on');
      state.stall = true;
      endUserLease(t.contents);
      await vi.advanceTimersByTimeAsync(60 * COMMAND_MS);
      const f1 = state.sent.filter((c) => c.s === 'f1').map((c) => c.m);
      for (const m of ['WebAuthn.disable', 'Page.setInterceptFileChooserDialog']) expect(f1, m).toContain(m);
      // The rest of it sent anyway, at once: it runs once the frame answers (#379, Opus's S1).
      expect(f1).toContain('Page.disable');
    } finally {
      vi.useRealTimers();
    }
  });

  it('#370: a frame slow but answering (under COMMAND_MS) is never given up on: every command there, in order, the bypass first and Fetch off before the rest', async () => {
    vi.useFakeTimers();
    try {
      const t = yourTab();
      const state = stalling(t, (s) => (s === 'f1' ? COMMAND_MS / 2 : 0));
      expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('on');
      state.stall = true;
      endUserLease(t.contents);
      await vi.advanceTimersByTimeAsync(60 * COMMAND_MS);
      // turnOff's own catches, in each frame (the prints' scripts as the lease ends come and go meanwhile).
      const CATCHES = ['Network.setBypassServiceWorker', 'Fetch.disable', 'Network.disable', 'Runtime.removeBinding', 'Runtime.disable', 'Page.disable', 'WebAuthn.disable', 'Page.setInterceptFileChooserDialog'];
      const f1 = state.sent.filter((c) => c.s === 'f1' && CATCHES.includes(c.m)).map((c) => c.m);
      const f2 = state.sent.filter((c) => c.s === 'f2' && CATCHES.includes(c.m)).map((c) => c.m);
      expect(f1).toEqual(CATCHES);
      expect(f2).toEqual(CATCHES);
      expect(f1[0]).toBe('Network.setBypassServiceWorker');
      expect(f1.indexOf('Fetch.disable')).toBeLessThan(f1.indexOf('Network.disable'));
      for (const m of ['Fetch.disable', 'Network.disable', 'Runtime.disable', 'Page.disable', 'WebAuthn.disable', 'Page.setInterceptFileChooserDialog']) expect(f1, m).toContain(m);
    } finally {
      vi.useRealTimers();
    }
  });

  it('#370: the frames’ sessions let go of at once, not one after another: a page with two slow frames ends in about one frame’s time', async () => {
    vi.useFakeTimers();
    try {
      const t = yourTab();
      const state = stalling(t, (s) => (s ? 200 : 0));
      expect(await beginUserAction(t.contents, 'chat:1', deps())).toBe('on');
      state.stall = true;
      endUserLease(t.contents);
      await vi.advanceTimersByTimeAsync(60 * COMMAND_MS);
      // In the order sent: f2's catches go off while f1's are still going, never only after them.
      const lastF1 = state.sent.findLastIndex((c) => c.s === 'f1');
      const firstF2 = state.sent.findIndex((c) => c.s === 'f2' && c.m === 'Fetch.disable');
      expect(firstF2).toBeGreaterThan(-1);
      expect(lastF1 > firstF2).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a Send data card from the tail answered after the tail: Allow and Allow for this chat still send it (Neon’s B4 on #150)', async () => {
    for (const answer of ['once', 'until'] as const) {
      vi.useFakeTimers();
      const t = yourTab();
      const kept = new Set<string>();
      const ask: SendHoldDeps['ask'] = () => new Promise((done) => setTimeout(() => done(answer), TAIL_MS + 500));
      await beginUserAction(t.contents, 'chat:1', { ...t.deps(ask), kept });
      endUserAction(t.contents);
      t.post('r1');
      await vi.advanceTimersByTimeAsync(TAIL_MS + 600);
      expect(t.how('r1'), answer).toBe('Fetch.continueRequest');
      expect([...kept], answer).toEqual(answer === 'until' ? ['https://game.example'] : []);
      endUserLease(t.contents);
      vi.useRealTimers();
    }
  });

  it('a download card up keeps the lease on past its 6 s (up to 45 s), so the card isn’t taken down under you (Neon’s S1 on #150)', async () => {
    vi.useFakeTimers();
    const t = yourTab();
    let answer: (yes: boolean) => void = () => undefined;
    const signals: AbortSignal[] = [];
    const askDownload = (_d: unknown, signal: AbortSignal) => (signals.push(signal), new Promise<boolean>((done) => (answer = done)));
    await beginUserAction(t.contents, 'chat:1', { ...t.deps(), askDownload });
    endUserAction(t.contents);
    const asked = askUserTabDownload(t.contents, { filename: 'file.zip', url: 'https://files.example/file.zip' });
    await vi.advanceTimersByTimeAsync(AFTER_MS + 5000);
    expect(userTabCatching(t.contents)).toBe(true);
    expect(signals[0]!.aborted).toBe(false);
    answer(true);
    expect(await asked).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(userTabCatching(t.contents)).toBe(false);
  });

  it('each action, the lease’s first or one that joins it, tells the vault to close its menu (Neon’s S2 on #150)', async () => {
    const t = yourTab();
    const heard: unknown[] = [];
    const off = onUserLease((contents) => void heard.push(contents));
    await beginUserAction(t.contents, 'chat:1', deps());
    await beginUserAction(t.contents, 'chat:1', deps());
    off();
    expect(heard).toEqual([t.contents, t.contents]);
    endUserLease(t.contents);
  });

  describe('#624: the page’s own close, held while the assistant acts', () => {
    const closeAdds = (t: ReturnType<typeof yourTab>) => printAdds(t).filter((a) => a.worldName === CLOSE_HOLD_WORLD);
    // The lease's own entry among the page's deadlines (#635, S2).
    const until = (source: string) => (/delete self\[UNTIL\]\['[0-9a-f]+'\]/.test(source) ? 0 : Number(/self\[UNTIL\]\['[0-9a-f]+'\] = \{ until: (\d+)/.exec(source)?.[1] ?? NaN));

    it('on in the page’s top frame only (never a frame’s session), said through the lease’s own session on it, by its own token (never the print hold’s); no gesture given (Fable’s review)', async () => {
      const t = yourTab();
      const before = Date.now();
      await beginUserAction(t.contents, 'chat:1', t.deps());
      t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'f1', waitingForDebugger: false, targetInfo: { type: 'iframe' } });
      for (let i = 0; i < 8; i++) await tick();
      const adds = closeAdds(t);
      expect(adds.every((a) => a.session === undefined)).toBe(true);
      expect(closeTokenOf(t.contents)).not.toBe(printTokenOf(t.contents));
      expect(adds[0]!.source).toBe(closeHold(closeTokenOf(t.contents)));
      expect(until(adds[1]!.source)).toBeGreaterThanOrEqual(before + PRINT_HOLD_MS);
      expect(t.sent.find(([m, , s, p]) => m === 'Runtime.addBinding' && s === 'print-1' && (p as { name: string }).name === closeBinding(closeTokenOf(t.contents)))?.[3]).toEqual({ name: closeBinding(closeTokenOf(t.contents)), executionContextName: CLOSE_HOLD_WORLD });
      expect(t.inPage).toEqual([]);
      endUserLease(t.contents);
      for (let i = 0; i < 8; i++) await tick();
    });

    it('its deadline: the action’s tail as the action ends, far again as the next begins, 0 as the lease ends', async () => {
      const t = yourTab();
      const first = await watch.beginUserAction(t.contents, 'chat:1', t.deps());
      first.end();
      for (let i = 0; i < 4; i++) await tick();
      expect(until(closeAdds(t).at(-1)!.source)).toBeLessThanOrEqual(Date.now() + TAIL_MS);
      const next = await watch.beginUserAction(t.contents, 'chat:1', t.deps());
      for (let i = 0; i < 4; i++) await tick();
      expect(until(closeAdds(t).at(-1)!.source)).toBeGreaterThan(Date.now() + TAIL_MS);
      next.end();
      endUserLease(t.contents, 'chat:1');
      for (let i = 0; i < 12; i++) await tick();
      expect(until(closeAdds(t).at(-1)!.source)).toBe(0);
    });

    it('its close held: said once, never as unsaved changes; left open whatever ends the lease (Fable’s review)', async () => {
      for (const ender of ['chat:1', undefined] as const) {
        const t = yourTab();
        await beginUserAction(t.contents, 'chat:1', t.deps());
        const held = () => t.debug.emit('message', {}, 'Runtime.bindingCalled', { name: closeBinding(closeTokenOf(t.contents)), payload: 'close' });
        (t.contents as unknown as EventEmitter).emit('will-prevent-unload', { preventDefault: () => undefined });
        held();
        held();
        await new Promise((r) => setTimeout(r, 300));
        expect(t.notes).toEqual(['close: ']);
        endUserLease(t.contents, ender);
        for (let i = 0; i < 12; i++) await tick();
        expect(t.inPage, String(ender)).toEqual([]);
      }
    });
  });

  it('a page with unsaved changes that stays put is said in the chat; after the lease, it’s yours alone (Neon’s S4 on #150)', async () => {
    const t = yourTab();
    await beginUserAction(t.contents, 'chat:1', t.deps());
    (t.contents as unknown as EventEmitter).emit('will-prevent-unload', { preventDefault: () => undefined });
    // A moment later (#624: unless the page's close was held meanwhile).
    await new Promise((r) => setTimeout(r, 300));
    expect(t.notes).toEqual(['unload: the page has unsaved changes, so it stayed']);
    endUserLease(t.contents);
    await tick();
    (t.contents as unknown as EventEmitter).emit('will-prevent-unload', { preventDefault: () => undefined });
    expect(t.notes).toHaveLength(1);
  });

  it('a worker the page starts while the lease is on runs at once, during the lease or after it, never left waiting (Claude’s B1, round 2 of #150)', async () => {
    const t = yourTab();
    await beginUserAction(t.contents, 'chat:1', t.deps());
    // Workers are attached (and so paused at their start) as frames are.
    const auto = t.sent.find(([m, , s]) => m === 'Target.setAutoAttach' && !s)?.[3] as { filter: { type: string }[] };
    expect(auto.filter.map((f) => f.type)).toEqual(expect.arrayContaining(['iframe', 'worker']));
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'w1', waitingForDebugger: true, targetInfo: { type: 'worker' } });
    await tick();
    expect(t.sent.some(([m, , s]) => m === 'Runtime.runIfWaitingForDebugger' && s === 'w1')).toBe(true);
    // One that comes as the lease lets go (ended, its listener not yet off): run too.
    endUserLease(t.contents);
    t.debug.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'w2', waitingForDebugger: true, targetInfo: { type: 'worker' } });
    await tick();
    expect(t.sent.some(([m, , s]) => m === 'Runtime.runIfWaitingForDebugger' && s === 'w2')).toBe(true);
  });

  it('a debugger it can’t have (your DevTools): no lease, nothing pressed or typed', async () => {
    const t = yourTab();
    (t.contents.debugger as unknown as { attach: () => void }).attach = () => {
      throw new Error('Another debugger is already attached');
    };
    expect(await beginUserAction(t.contents, 'chat:1', deps(async () => 'deny'))).toBe('no');
    expect(userTabActing(t.contents)).toBe(false);
  });
});

describe('The acting cards in the chat (S18 M2e-2a)', () => {
  const base = { id: 'c1', tool: 'click', target: ['https://game.example/table'], tab: 'n1' };
  it('each in Chord’s words: the site card, a risky step, what an action sends', () => {
    expect(actCard({ ...base, kind: 'site', subject: 'game.example', description: 'click “Raise”' })).toEqual({
      kind: 'site',
      title: 'Let the assistant click and type on game.example?',
      note: 'It wants to click “Raise”.',
      lines: ['It asks before anything it does sends data, and before it submits, pays, sends or deletes.'],
      danger: false,
      showable: false,
    });
    expect(actCard({ ...base, kind: 'step', subject: 's', description: 'click “Place order”', step: { why: 'pay', site: 'shop.example', fields: ['Shipping', 'Card'], more: 0 } })).toEqual({
      kind: 'step',
      title: 'Place the order on shop.example?',
      note: 'The assistant is about to click “Place order”.',
      lines: ['Goes with it: Shipping, Card'],
      danger: true,
      showable: false,
    });
    // #360: a plain click on a button whose words only suggest paying names the button, its hint the last line.
    expect(actCard({ ...base, kind: 'step', subject: 's', description: 'click “View order”', step: { why: 'pay', site: 'shop.example', fields: [], more: 0, look: { tool: 'click', name: 'View order', showsName: true, submits: false } } })).toEqual({
      kind: 'step',
      title: 'Click “View order” on shop.example?',
      note: 'The assistant is about to click “View order”.',
      lines: ['This could place an order or pay.'],
      danger: true,
      showable: false,
    });
    expect(actCard({ ...base, kind: 'step', subject: 's', description: 'click “Accept”', step: { why: 'sign-up', site: 'shop.example', fields: ['Email'], more: 0, look: { tool: 'click', name: 'Accept', showsName: true, submits: false } } })?.lines).toEqual(['Goes with it: Email', 'This could accept terms or create an account.']);
    expect(actCard({ ...base, kind: 'step', subject: 's', description: 'Clicked “Raise”', step: { why: 'send', site: 'https://game.example', fields: [], more: 0, sends: ['https://game.example'] }, show: () => undefined })).toEqual({
      kind: 'send',
      title: 'Send data to https://game.example?',
      note: 'The assistant clicked “Raise”, and the page is sending something to its site.',
      lines: ['Goes to: https://game.example'],
      danger: false,
      // Show me only where the card has something to point at (never a tail card's, nor a load's: the reviews of #147).
      showable: true,
    });
    // #608: the site's background worker sending, in the action and after it: said as the worker's.
    expect(actCard({ ...base, kind: 'step', subject: 's', description: 'Clicked “Sync”', step: { why: 'send', site: 'https://game.example', fields: [], more: 0, sends: ['https://game.example'], by: 'worker' } })?.note).toBe(
      'The assistant clicked “Sync”, and the page’s background worker is sending something to its site.',
    );
    expect(actCard({ ...base, kind: 'step', subject: 's', description: 'After the assistant’s last step here', step: { why: 'send', site: 'https://game.example', fields: [], more: 0, sends: ['https://game.example'], idle: true, by: 'worker' } })?.note).toBe(
      'After the assistant’s last step, the page’s background worker is sending something to its site.',
    );
    // A window the tab can reach (its group's), its own words (#618 r1, Opus's N1).
    expect(actCard({ ...base, kind: 'step', subject: 's', description: 'Clicked “Sync”', step: { why: 'send', site: 'https://game.example', fields: [], more: 0, sends: ['https://code.example'], by: 'window' } })?.note).toBe(
      'The assistant clicked “Sync”, and a window this tab can reach is sending something to another site.',
    );
    // A risky step the page took after the last action (a tail card): said as the page's, never as the assistant's next step (round 2 of #147).
    expect(actCard({ ...base, kind: 'step', subject: 's', description: 'After the assistant’s last step here', step: { why: 'sign-out', site: 'game.example', fields: [], more: 0, idle: true, going: 'game.example/logout' } })?.note).toBe(
      'After the assistant’s last step, the page is going to game.example/logout.',
    );
    expect(actCard({ ...base, kind: 'step', subject: 's', description: 'After the assistant’s last step here', step: { why: 'delete', site: 'game.example', fields: [], more: 0, idle: true } })?.note).toBe(
      'After the assistant’s last step, the page is doing this on its own.',
    );
    expect(actCard({ ...base, kind: 'read', subject: 'read_tab', description: 'Read “Article”' })).toBeNull();
    // M2e-2c: leaving the site, with the whole address; what it types, in a chat that read elsewhere.
    expect(actCard({ ...base, kind: 'step', subject: 's', description: 'go to tracker.example/collect', step: { why: 'leave', site: 'tracker.example', fields: [], more: 0, going: 'https://tracker.example/collect?q=secret' } })).toEqual({
      kind: 'step',
      title: 'Go to tracker.example?',
      note: 'The assistant wants to open this in your tab:',
      lines: ['https://tracker.example/collect?q=secret'],
      danger: false,
      showable: false,
    });
    expect(actCard({ ...base, kind: 'step', subject: 's', description: 'type in “Order number”', step: { why: 'confirm', site: 'shop.example', fields: [], more: 0, typed: 'W-104388', taint: true } })).toMatchObject({
      kind: 'step',
      title: 'Type this in “Order number”?',
      lines: [],
      long: '“W-104388”',
    });
  });

  it('a redirect’s leaving card says what sent the tab on, with the whole address; what it types is shown whole, however long (Neon’s B1, B2, N5 on #151)', () => {
    const away = 'https://tracker.example/collect?secret=W-104388&ref=abc#done';
    expect(actCard({ ...base, kind: 'step', subject: 's', description: 'go to shop.example/out', step: { why: 'leave', site: 'tracker.example', fields: [], more: 0, going: away, from: 'shop.example/out' } })).toMatchObject({
      title: 'Go to tracker.example?',
      note: 'shop.example/out sends your tab to:',
      lines: [away],
    });
    expect(actCard({ ...base, kind: 'step', subject: 's', description: 'After the assistant’s last step here', step: { why: 'leave', site: 'tracker.example', fields: [], more: 0, going: away, idle: true } })).toMatchObject({
      note: 'After the assistant’s last step, the page is sending your tab to:',
      lines: [away],
    });
    const text = `${'Thanks for the order. '.repeat(120)}W-104388`;
    const card = actCard({ ...base, kind: 'step', subject: 's', description: 'type in “Notes”', step: { why: 'confirm', site: 'shop.example', fields: [], more: 0, typed: text, taint: true } });
    expect(card?.long).toBe(`“${text}”`);
    expect(card?.long).toContain('W-104388');
  });
});

describe('What the clipboard note says, by what happened (the owner’s card-game run on 982ce10)', () => {
  it('each case its own words, so the model says what happened, never “probably”', async () => {
    const { USER_TAB_NOTES } = await import('../../src/main/assistant/service');
    expect(USER_TAB_NOTES.clipboard('put back')).toBe('The page copied something to your clipboard while the assistant acted; Chord put back what you had');
    expect(USER_TAB_NOTES.clipboard('not put back')).toBe('The page copied something to your clipboard while the assistant acted, and Chord couldn’t put back what you had; check it before you paste');
    expect(USER_TAB_NOTES.clipboard('changed')).toBe(
      'Your clipboard changed while the assistant acted, but not by the page itself: a frame inside the page copied something, or you copied something elsewhere. Chord left it as it is; check it before you paste',
    );
  });
});

describe('What the print note says (#338)', () => {
  it('fixed words, whatever the page did (the wording is the owner’s: kept)', async () => {
    const { USER_TAB_NOTES } = await import('../../src/main/assistant/service');
    expect(USER_TAB_NOTES.print('anything')).toBe('The page tried to print while the assistant acted; Chord didn’t print it');
  });
});

describe('What the frame note says (#620; #627 r2, Fable’s N; Opus’s gate G25)', () => {
  it('a frame that went away or moved on (a 204 leaves it there): never only “went away”', async () => {
    const { USER_TAB_NOTES } = await import('../../src/main/assistant/service');
    expect(USER_TAB_NOTES.memberLoading('')).toBe('A frame in a window of this page tried to send something while that window was still going to a page; Chord stopped it');
    expect(USER_TAB_NOTES.memberFrame('')).toBe('A frame in a window of this page went away or moved on while what it was sending was held, so it wasn’t sent');
    expect(USER_TAB_NOTES.frameGone('')).toBe('A frame of the page went away or moved on while what it was sending was held, so it wasn’t sent');
  });
});

describe('The page’s words in the chat’s notes (Neon’s N1 on #150)', () => {
  it('one plain line: no control or bidi characters, at most 120 characters', () => {
    expect(plainNote('confirm: “Pay\n now?‮”')).toBe('confirm: “Pay now? ”');
    expect(plainNote('x'.repeat(300))).toHaveLength(120);
  });
});

describe('The cards a lease asks on its own outlive the turn; no other card does (Neon’s S5 on #150)', () => {
  it('by its whole subject, never a match inside an address', () => {
    expect(outlivesTurn('n1|tail|0a1b2c3d')).toBe(true);
    expect(outlivesTurn('n1|download|0a1b2c3d')).toBe(true);
    expect(outlivesTurn('n1|p2|navigate|leave|https://x.example/a|tail|0a1b2c3d')).toBe(false);
    expect(outlivesTurn('n1|p2|click|sends|https://x.example/|download|00000000')).toBe(false);
    expect(outlivesTurn('shop.example')).toBe(false);
  });
});

describe('A download card’s site and name (Neon’s SF1 and Claude’s S2, round 2 of #150)', () => {
  it('the site it comes from (a blob’s inner origin, a data: address the page’s), never “?”; the name cut in the middle, its extension kept', () => {
    const page = 'https://shop.example/orders';
    expect(downloadShown({ filename: 'invoice.pdf', url: 'https://files.example/x/invoice.pdf' }, page).site).toBe('files.example');
    expect(downloadShown({ filename: 'a.zip', url: 'blob:https://files.example/0b1c-22' }, page).site).toBe('files.example');
    expect(downloadShown({ filename: 'a.zip', url: 'data:application/zip;base64,UEs=' }, page).site).toBe('shop.example');
    expect(downloadShown({ filename: 'a.zip', url: 'not a url' }, page).site).toBe('shop.example');
    const long = downloadShown({ filename: `report${' '.repeat(3)}final${'x'.repeat(110)}.pdf .exe`, url: 'https://files.example/r' }, page).download;
    expect(long.endsWith('.exe')).toBe(true);
    expect(long).toContain('…');
    expect(long.length).toBeLessThanOrEqual(60);
    expect(long).not.toMatch(/\s{2}/);
  });
});
