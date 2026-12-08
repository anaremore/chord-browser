/**
 * The control layer in main (S18 M1a): the gate's agent (Stop answers a call
 * in flight at once, grants last, cards go with Stop, a pause holds calls)
 * and the tools' path through it, on a fake page: refs that are unknown or
 * closed, never-readable pages, cards, page_id, and Stop mid-read. Duet's own
 * behaviour is covered, unchanged, by assistant.spec.ts.
 */
import { EventEmitter } from 'node:events';
import { ACT_REFUSALS, AGENT_READ_DEFAULT, ASSISTANT_READ_MAX, bucketOf, CONTROL_REFUSALS, ELEMENT_REFUSALS, TabRefs, toolRowLabel, type Grant, type NodeId, type State, type TabNode } from '@chord/core';
import type { WebContents, WebContentsView } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ControlAgent, type ControlCard } from '../../src/main/control/gate';
import type { ActHost, ControlScope, ToolMemory } from '../../src/main/control/scope';
import { heldStep, runControlTool, type ControlBrowser } from '../../src/main/control/tools';
import { runBatch } from '../../src/main/control/batch';
import { INPUT_REDRAWN, actRefusal } from '../../src/main/control/act-steps';
import { focusToGiveBack, shownFor } from '../../src/main/control/page';
import { imageTokens, screenshot } from '../../src/main/control/extract';
import { cleanTitle } from '../../src/main/control/tool-call';
import { holdSends } from '../../src/main/control/sends';
import { NOT_SHARED } from '../../src/main/agents/scope';
import { siteOfUrl } from '../../src/main/agents/shares';

afterEach(() => vi.useRealTimers());

/** Tabs of yours whose lease was lost (control/user-watch.ts: a detach, the renderer gone), as page.lost() and deep.held() ask. */
const leaseLost = vi.hoisted(() => new WeakSet<object>());
vi.mock('../../src/main/control/user-watch', async (actual) => ({ ...(await actual<Record<string, unknown>>()), userLeaseLost: (contents: object) => leaseLost.has(contents) }));
/** A PDF's pages, when a test gives them (round 1 of #252): else the real extraction. */
const pdfPages = vi.hoisted(() => ({ pages: null as string[] | null }));
vi.mock('../../src/main/control/pdf', async (actual) => {
  const real = await actual<{ extractPdf: (...a: unknown[]) => Promise<unknown> }>();
  return { ...real, extractPdf: (...a: unknown[]) => (pdfPages.pages ? Promise.resolve({ pages: pdfPages.pages, totalPages: pdfPages.pages.length }) : real.extractPdf(...a)) };
});
afterEach(() => void (pdfPages.pages = null));
/** An outside agent's tab whose hold was lost (agents/pickers.ts), and whether trying again gets it back. */
const pickers = vi.hoisted(() => ({ lost: new WeakSet<object>(), retries: 0, held: new WeakSet<object>() }));
vi.mock('../../src/main/agents/pickers', async (actual) => {
  const real = await actual<Record<string, unknown> & { agentHeld: (contents: object) => boolean }>();
  return {
    ...real,
    // An agent's tab held by the pickers (its guard per document: guard-world.ts), when a test says so (#403).
    agentHeld: (contents: object) => pickers.held.has(contents) || real.agentHeld(contents),
    pickersLost: (contents: object) => pickers.lost.has(contents),
    retryPickers: async (contents: object) => (pickers.retries++, pickers.lost.delete(contents), true),
  };
});

const card = (over: Partial<Omit<ControlCard, 'id'>> = {}): Omit<ControlCard, 'id'> => ({ kind: 'read', tool: 'read_tab', description: 'Read “A”', target: [], tab: 'n1', subject: 'read_tab', ...over });

/** A presenter that keeps each card's answer for the test to give. */
function presenter() {
  const shown: { card: ControlCard; answer(grant: Grant): void; signal: AbortSignal }[] = [];
  const present = (c: ControlCard, signal: AbortSignal) =>
    new Promise<Grant>((resolve) => {
      shown.push({ card: c, answer: resolve, signal });
      signal.addEventListener('abort', () => resolve('deny'), { once: true });
    });
  return { shown, present };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('ControlAgent', () => {
  it('Stop answers a call in flight at once, refuses new ones, and lets go on resume', async () => {
    const agent = new ControlAgent('a', presenter().present);
    let finish!: (v: string) => void;
    const running = agent.call('n1', () => new Promise<string>((r) => (finish = r)), (why) => `refused:${why}`);
    expect(agent.kind('n1')).toBe('working');
    agent.stop();
    await expect(running).resolves.toBe('refused:stopped');
    expect(agent.kind('n1')).toBe('stopped');
    expect(agent.kind(null)).toBe('stopped');
    // The work ending later changes nothing.
    finish('late');
    await expect(agent.call('n2', async () => 'ran', (why) => `refused:${why}`)).resolves.toBe('refused:stopped');
    agent.resume();
    await expect(agent.call('n2', async () => 'ran', (why) => `refused:${why}`)).resolves.toBe('ran');
    expect(agent.kind('n1')).toBe('idle');
  });

  it('gives each call the signal Stop aborts', async () => {
    const agent = new ControlAgent('a', presenter().present);
    let seen!: AbortSignal;
    const running = agent.call(null, (signal) => ((seen = signal), new Promise<string>(() => undefined)), () => 'stopped');
    agent.stop();
    await running;
    expect(seen.aborted).toBe(true);
  });

  // [the user's answer, what ask returns, whether the next ask shows a card]
  const answers: [Grant, Grant, boolean][] = [
    ['once', 'once', true],
    ['always', 'always', false],
    ['deny', 'deny', true],
  ];
  it.each(answers)('a read card answered %s', async (answer, returned, asksAgain) => {
    const { shown, present } = presenter();
    const agent = new ControlAgent('a', present);
    const asked = agent.ask(card(), new AbortController().signal);
    await tick();
    expect(shown).toHaveLength(1);
    expect(agent.kind('n1')).toBe('waiting');
    shown[0]!.answer(answer);
    await expect(asked).resolves.toBe(returned);
    expect(agent.kind('n1')).toBe('idle');
    void agent.ask(card(), new AbortController().signal);
    await tick();
    expect(shown.length === 2).toBe(asksAgain);
  });

  it('remembers a denied connection, and an allowed one, for the agent’s life', async () => {
    const { shown, present } = presenter();
    const agent = new ControlAgent('a', present);
    const first = agent.ask(card({ kind: 'connection', tab: null, subject: 'claude' }), new AbortController().signal);
    await tick();
    shown[0]!.answer('deny');
    await first;
    await expect(agent.ask(card({ kind: 'connection', tab: null, subject: 'claude' }), new AbortController().signal)).resolves.toBe('deny');
    expect(shown).toHaveLength(1);
    expect(agent.granted('connection', 'claude')).toBe('deny');
  });

  it('takes cards down as a no on Stop and on cancelCards; a call whose own signal aborts answers no and leaves the card up', async () => {
    for (const end of ['stop', 'cancel', 'signal'] as const) {
      const { shown, present } = presenter();
      const agent = new ControlAgent('a', present);
      const call = new AbortController();
      const asked = agent.ask(card(), call.signal);
      await tick();
      if (end === 'stop') agent.stop();
      else if (end === 'cancel') agent.cancelCards();
      else call.abort();
      await expect(asked).resolves.toBe('deny');
      expect(shown[0]!.signal.aborted).toBe(end !== 'signal');
      expect(agent.hasOpenCard('read', 'read_tab', 'n1')).toBe(end === 'signal');
      // Nothing was kept for good.
      expect(agent.granted('read', 'read_tab')).toBeUndefined();
    }
  });

  it('a site card is the agent’s for the site: two tabs’ asks wait on one card, and one answer settles both (M2c)', async () => {
    const { shown, present } = presenter();
    const agent = new ControlAgent('a', present);
    const signal = new AbortController().signal;
    const first = agent.ask(card({ kind: 'site', tool: 'click', subject: 'shop.example', tab: 'n1' }), signal);
    const second = agent.ask(card({ kind: 'site', tool: 'type', subject: 'shop.example', tab: 'n2' }), signal);
    await tick();
    expect(shown).toHaveLength(1);
    // The card names the first tab's action; both tabs' bars say they're waiting.
    expect(shown[0]!.card.tool).toBe('click');
    expect([agent.state('n1').cards.length, agent.state('n2').cards.length]).toEqual([1, 1]);
    shown[0]!.answer('once');
    await expect(first).resolves.toBe('once');
    expect([agent.state('n1').cards.length, agent.state('n2').cards.length]).toEqual([0, 0]);
    await expect(second).resolves.toBe('once');
    // Another site is its own card.
    void agent.ask(card({ kind: 'site', tool: 'click', subject: 'other.example', tab: 'n1' }), signal);
    await tick();
    expect(shown).toHaveLength(2);
  });

  it('a call held on a paused tab ends at once when the client gives up (round 1 of #145, SF3)', async () => {
    vi.useFakeTimers();
    const agent = new ControlAgent('a', presenter().present);
    agent.pause('n1', true);
    const giveUp = new AbortController();
    let ran = false;
    let settled = false;
    const held = agent.call('n1', async () => ((ran = true), 'ran'), (why) => why, giveUp.signal).finally(() => void (settled = true));
    await vi.advanceTimersByTimeAsync(10);
    giveUp.abort();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    await expect(held).resolves.toBe('stopped');
    // And it never runs, even once the user leaves the tab.
    agent.pause('n1', false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ran).toBe(false);
  });

  it('holds a paused tab’s calls until the user leaves it, or answers paused after 45 s', async () => {
    vi.useFakeTimers();
    const agent = new ControlAgent('a', presenter().present);
    agent.pause('n1', true);
    expect(agent.kind('n1')).toBe('paused');
    const held = agent.call('n1', async () => 'ran', (why) => why);
    // Other tabs aren't held.
    await expect(agent.call('n2', async () => 'ran', (why) => why)).resolves.toBe('ran');
    agent.pause('n1', false);
    await expect(held).resolves.toBe('ran');
    agent.pause('n1', true);
    const waiting = agent.call('n1', async () => 'ran', (why) => why);
    await vi.advanceTimersByTimeAsync(45_000);
    await expect(waiting).resolves.toBe('paused');
  });
});

/* ---------- The tools through the gate, on a fake page ---------- */

const tab = (id: string, url: string, title = 'Article'): TabNode => ({ id, kind: 'tab', chordId: 'c1', url, title }) as TabNode;

function stateWith(nodes: TabNode[]): State {
  const buckets: Record<string, Record<string, TabNode>> = {};
  for (const n of nodes) (buckets[bucketOf(n.id)] ??= {})[n.id] = n;
  // Its chord, so a tab's owner can be told (#336, Neon's NB3: an agent's chord marks an outside agent's own tabs).
  return { nodes: buckets, chords: { c1: { id: 'c1' } } } as unknown as State;
}

type Answer = 'hang' | { text: string } | ((code: string, events: EventEmitter) => Promise<unknown>);

/** A page that answers the extractor with `read`, never (`hang`), or as a test's function does. */
function fakePage(url: string, read: Answer) {
  const events = new EventEmitter();
  // history: the tab's entries as Chromium keeps them (skippable: added by the page without a gesture, which goBack skips).
  const at: {
    url: string;
    /** The page still loading (a wait for it, cancelled: SF3). */
    loading?: boolean;
    onCapture?: () => void;
    pdfLandsAt?: string;
    zoom: number;
    input: unknown[];
    text: string[];
    loads: string[];
    history: { url: string; skippable?: boolean }[];
    active: number;
    /** The debugger's answers (control/deep.ts): its hit test, a closed shadow root in the element, a file picker held. */
    deep: { hit?: unknown; foreign?: boolean; closed?: boolean; picker?: boolean; unavailable?: boolean; posts?: boolean; ping?: boolean; persistent?: boolean; opens?: string[]; postsOnLoad?: boolean; postsTo?: string[]; noTreeAfter?: number };
    debugging: string[];
    /** #143: the page commits another document (did-navigate), as a GET navigation of its own would. */
    navigate?: (url: string) => void;
    /** #143: the page goes (its tab closed). */
    destroy?: () => void;
    /** #143: a load that commits and never stops (its did-stop-loading never comes). */
    stallLoad?: boolean;
    /** #143: the page starts a navigation of its own (a step's after-load wait then waits for it). */
    startNavigation?: () => void;
    /** A debugger event, as Chromium would send it (a request the page makes, paused). */
    emitDebug?: (method: string, params: unknown, sessionId?: string) => void;
    emitDetach?: () => void;
    /** The page's renderer gone (render-process-gone, a crash). */
    crash?: () => void;
    /** What isCrashed answers (#336: a crash said as one, before or after input went in). */
    crashed?: boolean;
    /** The page's requests went (deep.ping, deep.posts): once per page. */
    sent?: boolean;
    /** Every debugger command, with its parameters. */
    commands?: [string, unknown][];
    /** Where a load of an address lands instead (a server redirect). */
    redirects?: Record<string, string>;
    /** The page's own title as Chromium has it (getTitle): its address when it has none, as Chromium gives it (#415). */
    title?: string;
  } = { url, zoom: 1, input: [], text: [], loads: [], history: [{ url }], active: 0, deep: {}, debugging: [] };
  const debugEvents = new EventEmitter();
  let attached = false;
  at.navigate = (to) => {
    at.url = to;
    events.emit('did-navigate');
  };
  at.destroy = () => void events.emit('destroyed');
  at.startNavigation = () => {
    at.loading = true;
    events.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: 'https://news.test/next' });
  };
  at.emitDebug = (method, params, sessionId) => void debugEvents.emit('message', {}, method, params, sessionId);
  // The debugger let go, as Chromium's does: no longer attached, and no command reaches the page after (#322's B3).
  let detached = false;
  /** How many times the frame tree was read (#403: noTreeAfter). */
  let trees = 0;
  at.emitDetach = () => {
    attached = false;
    detached = true;
    debugEvents.emit('detach', {}, 'target closed');
  };
  at.crash = () => void events.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
  const go = (index: number) => {
    at.active = index;
    at.url = at.history[index]!.url;
    events.emit('did-navigate');
    if (at.stallLoad) at.loading = true;
    else events.emit('did-stop-loading');
  };
  const contents = {
    // Acting (S18 M2c): what an action sends, recorded.
    getZoomFactor: () => at.zoom,
    isCrashed: () => Boolean(at.crashed),
    sendInputEvent: (e: unknown) => {
      at.input.push(e);
      // A page that sends as the agent acts (S18 M2d): its requests, paused by the tab's send hold, once its first input came.
      if (!at.sent && (at.deep.ping || at.deep.posts || at.deep.postsTo)) {
        at.sent = true;
        // #143: posts to several sites at once, each its own Send data card (askHeld asks them one after another).
        for (const [i, to] of (at.deep.postsTo ?? []).entries()) setTimeout(() => debugEvents.emit('message', {}, 'Fetch.requestPaused', { requestId: `m${i}`, request: { method: 'POST', url: to }, resourceType: 'Fetch' }), 0);
        if (at.deep.ping) setTimeout(() => debugEvents.emit('message', {}, 'Fetch.requestPaused', { requestId: 'b1', request: { method: 'POST', url: 'https://stats.test/collect' }, resourceType: 'Ping' }), 0);
        if (at.deep.posts) setTimeout(() => debugEvents.emit('message', {}, 'Fetch.requestPaused', { requestId: 'r1', request: { method: 'POST', url: 'https://news.test/save' }, resourceType: 'Document' }), 0);
      }
    },
    setIgnoreMenuShortcuts: () => undefined,
    insertText: async (text: string) => void at.text.push(text),
    getTitle: () => at.title ?? 'Article',
    loadURL: async (to: string) => {
      // A page that sends as it's left (deep.postsOnLoad): its request paused by the tab's send hold, and the load waits on it.
      if (!at.sent && at.deep.postsOnLoad) {
        at.sent = true;
        setTimeout(() => debugEvents.emit('message', {}, 'Fetch.requestPaused', { requestId: 'r2', request: { method: 'POST', url: 'https://news.test/beacon' }, resourceType: 'Fetch' }), 0);
        await new Promise((r) => setTimeout(r, 5));
      }
      at.loads.push(to);
      at.history = [...at.history.slice(0, at.active + 1), { url: at.redirects?.[to] ?? to }];
      go(at.history.length - 1);
    },
    navigationHistory: {
      canGoBack: () => at.active > 0,
      getActiveIndex: () => at.active,
      getEntryAtIndex: (i: number) => at.history[i],
      goToIndex: (i: number) => {
        // A page that sends as it's left (deep.postsOnLoad), going back too (#143's back card).
        if (!at.sent && at.deep.postsOnLoad) {
          at.sent = true;
          setTimeout(() => debugEvents.emit('message', {}, 'Fetch.requestPaused', { requestId: 'r2', request: { method: 'POST', url: 'https://news.test/beacon' }, resourceType: 'Fetch' }), 0);
          setTimeout(() => go(i), 5);
          return;
        }
        go(i);
      },
      // Chromium's: past the entries the page added without a gesture.
      goBack: () => {
        let i = at.active - 1;
        while (i > 0 && at.history[i]!.skippable) i--;
        go(i);
      },
    },
    // A PDF's bytes, fetched through the tab's session: it ends up at `pdfLandsAt` (a redirect), else where it was asked.
    session: {
      fetch: async (asked: string) => {
        const response = new Response('%PDF-1.4');
        Object.defineProperty(response, 'url', { value: at.pdfLandsAt ?? asked });
        return response;
      },
    },
    // The debugger, as Chromium's DevTools protocol answers deep.ts.
    debugger: {
      isAttached: () => attached,
      attach: () => {
        if (at.deep.unavailable) throw new Error('Another debugger is already attached');
        attached = true;
      },
      detach: () => void (attached = false),
      on: (e: string, f: (...a: unknown[]) => void) => debugEvents.on(e, f),
      off: (e: string, f: (...a: unknown[]) => void) => debugEvents.off(e, f),
      sendCommand: async (method: string, params?: { expression?: string }) => {
        if (detached) throw new Error('No target with given id found');
        at.debugging.push(method);
        (at.commands ??= []).push([method, params]);
        if (method === 'Page.getFrameTree') {
          // #403: the frames unreadable after the first `noTreeAfter` reads (the deep session's own), as a busy page's are.
          trees++;
          if (at.deep.noTreeAfter !== undefined && trees > at.deep.noTreeAfter) throw new Error('Cannot read the frame tree');
          return { frameTree: { frame: { id: 'F' } } };
        }
        if (method === 'Runtime.enable') debugEvents.emit('message', {}, 'Runtime.executionContextCreated', { context: { id: 7, auxData: { frameId: 'F', type: 'isolated' } } });
        if (method === 'Runtime.evaluate') {
          if (params?.expression?.includes('instanceof Map')) return { result: { value: true } };
          // The session's check that its ref is there (deep.ts, #347's N1: the ref, not its node).
          if (params?.expression?.includes('return Boolean(r && r.keep[')) return { result: { value: true } };
          // deep.open's look at the element: what the page answers, in turn (the node replaced, the snapshot gone).
          const opened = params?.expression?.includes("'replaced'") ? at.deep.opens?.shift() : undefined;
          return opened ? { result: { type: 'string', value: opened } } : { result: { objectId: 'el' } };
        }
        // `foreign`: the point is in a frame the tree read never had (another site's, inside another), whose nodes and
        // owner never resolve into Chord's world.
        if (method === 'DOM.getNodeForLocation') return { backendNodeId: 1, frameId: at.deep.foreign ? 'X' : 'F' };
        if (method === 'DOM.getFrameOwner') return { backendNodeId: 2 };
        if (method === 'DOM.resolveNode') return at.deep.foreign ? { object: {} } : { object: { objectId: 'hit' } };
        if (method === 'Runtime.callFunctionOn') {
          if (at.deep.picker) debugEvents.emit('message', {}, 'Page.fileChooserOpened', {});
          return { result: { value: at.deep.hit ?? { ok: true } } };
        }
        if (method === 'DOM.describeNode') return { node: at.deep.closed ? { children: [{ shadowRoots: [{ shadowRootType: 'closed' }] }] } : { shadowRoots: [{ shadowRootType: 'open' }] } };
        return {};
      },
    },
    isDestroyed: () => false,
    isLoading: () => Boolean(at.loading),
    getURL: () => at.url,
    on: (e: string, f: (...a: unknown[]) => void) => events.on(e, f),
    once: (e: string, f: (...a: unknown[]) => void) => events.once(e, f),
    off: (e: string, f: (...a: unknown[]) => void) => events.off(e, f),
    capturePage: async () => {
      at.onCapture?.();
      // Two pixels of different colors: a page drawn (extract.ts' oneColor); the view 1280 x 800.
      return { getScaleFactors: () => [1], getSize: () => ({ width: 1280, height: 800 }), toPNG: () => Buffer.from('secret'), toBitmap: () => Buffer.from([1, 2, 3, 255, 9, 9, 9, 255]) };
    },
    executeJavaScriptInIsolatedWorld: (_world: number, [script]: { code: string }[]) =>
      // A crashed page's scripts never run: rejected, as Electron's are (#336, Neon's round 2).
      at.crashed
        ? Promise.reject(new Error('Render frame was disposed before WebFrameMain could be accessed'))
        : // Whether the page shows anything yet (snapshot.ts' pageShows): it does.
          script!.code.includes('const has = () =>')
        ? Promise.resolve(true)
        : typeof read === 'function'
        ? read(script!.code, events)
        : read === 'hang'
          ? new Promise(() => undefined)
          : Promise.resolve({ title: 'Article', url, contentType: 'text/html', text: read.text, selection: '' }),
  };
  return { contents: contents as unknown as WebContents, events, at };
}

/** The tab goes to `url`: its page, and its saved address too unless `pageOnly` (a redirect the store hasn't heard of yet). */
type Go = (id: NodeId, url: string, pageOnly?: boolean) => void;
/** What a test does to a tab meanwhile: it goes somewhere, or closes. */
type Meanwhile = { go: Go; close(id: NodeId): void; retitle(id: NodeId, title: string): void };

function setup(
  opts: {
    waits?: boolean;
    needsCard?: boolean;
    answer?: Grant | 'hold';
    read?: Answer;
    cardWaitMs?: number;
    sendWaitMs?: number;
    /** #143: the call's own deadline (an outside agent's CALL_WAIT_MS): its answer by then, whatever card is still up. */
    callDeadlineMs?: number;
    onCard?: (t: Meanwhile) => void;
    onEnsure?: (t: Meanwhile) => void;
    onCapture?: (t: Meanwhile) => void;
    /** A scope that reads only on this site, as an outside agent's does a shared tab (S18 M1e). */
    sharedOn?: string;
    /** A scope that offers M2's tools (S18 M2b). */
    actions?: boolean;
    /** A scope that lets its agent act (S18 M2c), and what it says. */
    act?: Partial<ActHost>;
    /** Where a PDF's download ends up. */
    pdfLandsAt?: string;
  } = {},
) {
  let nodes = [tab('n1', 'https://news.test/a'), tab('n2', 'https://private.test/'), tab('n3', 'https://news.test/b')];
  let state = stateWith(nodes);
  const pages = new Map<NodeId, ReturnType<typeof fakePage>>(nodes.map((n) => [n.id, fakePage(n.url, opts.read ?? { text: `Text of ${n.id}` })]));
  const view = (id: NodeId) => (pages.has(id) ? ({ webContents: pages.get(id)!.contents } as WebContentsView) : undefined);
  const browser: ControlBrowser = {
    store: {
      get state() {
        return state;
      },
    },
    tabs: { queueLoad: (_c: unknown, load: () => unknown) => void load(), get: view, ensure: (id) => (opts.onEnsure?.({ go, close, retitle }), view(id)) },
    readers: { viewFor: () => undefined },
  };
  const cards: ControlCard[] = [];
  function close(id: NodeId) {
    state = stateWith(nodes.filter((n) => n.id !== id));
  }
  for (const page of pages.values()) {
    page.at.onCapture = () => opts.onCapture?.({ go, close, retitle });
    if (opts.pdfLandsAt) page.at.pdfLandsAt = opts.pdfLandsAt;
  }
  /** The tab's title in Chord's state, as page-title-updated sets it (a page still loading has none yet). */
  const retitle = (id: NodeId, title: string) => {
    nodes = nodes.map((n) => (n.id === id ? { ...n, title } : n));
    state = stateWith(nodes);
  };
  const go: Go = (id, url, pageOnly = false) => {
    pages.get(id)!.at.url = url;
    if (pageOnly) return;
    nodes = nodes.map((n) => (n.id === id ? { ...n, url } : n));
    state = stateWith(nodes);
  };
  const agent = new ControlAgent('test', (c, signal) => {
    cards.push(c);
    opts.onCard?.({ go, close, retitle });
    if (opts.answer !== 'hold') return Promise.resolve(opts.answer ?? 'once');
    // Held: answered by the test later (holds), or deny when taken down.
    return new Promise<Grant>((resolve) => {
      holds.push(resolve);
      signal.addEventListener('abort', () => resolve('deny'), { once: true });
    });
  });
  /** Each held card's answer, for a test to give late. */
  const holds: ((g: Grant) => void)[] = [];
  const activity: string[] = [];
  /** Each row's detail, beside it (round 1 of #415, S3: an address row says the address read). */
  const details: unknown[] = [];
  // An outside agent's (a deadline): the sends a call answered before, and what became of them (#143).
  const memory: ToolMemory = { pdfs: new Map(), form: null, nextField: 1, read: new Set(), ...(opts.callDeadlineMs ? { sendsWaiting: new Set<NodeId>(), later: [] } : {}) };
  const scope: ControlScope = {
    agent,
    ...(opts.actions ? { actions: true } : {}),
    ...(opts.act ? { act: { mayAct: () => null, siteOf: (url: string) => siteOfUrl(url), siteAllowed: () => false, keepSite: () => undefined, doing: () => undefined, ...opts.act } } : {}),
    refs: new TabRefs<NodeId>('t'),
    memory,
    off: () => null,
    tabs: () => nodes.filter((n) => n.id !== 'n2').map((node) => ({ node, given: node.id === 'n1' })),
    defaultTab: () => nodes[0]!,
    readable: (node) => !node.url.includes('private.test'),
    neverSites: () => ['private.test'],
    needsCard: (tool) => (opts.needsCard ? { kind: 'read', subject: tool } : null),
    mayInspect: (node) => (node.id === 'n1' ? null : 'Not that one.'),
    ...(opts.cardWaitMs ? { cardWaitMs: opts.cardWaitMs } : {}),
    ...(opts.sendWaitMs ? { sendWaitMs: opts.sendWaitMs } : {}),
    ...(opts.callDeadlineMs ? { callDeadlineMs: opts.callDeadlineMs } : {}),
    ...(opts.waits === false ? {} : { waits: true }),
    ...(opts.sharedOn ? { siteOk: (_node: TabNode, url: string) => siteOfUrl(url) === opts.sharedOn, whyNot: () => NOT_SHARED } : {}),
    activity: async (_tool, summary, detail) => {
      activity.push(summary);
      details.push(detail);
    },
  };
  const call = (name: string, args: Record<string, unknown> = {}) => runControlTool(scope, browser, name, args);
  /** A call the client can give up on (MCP's notifications/cancelled). */
  const callUntil = (name: string, args: Record<string, unknown>, cancelled: AbortSignal) => runControlTool(scope, browser, name, args, cancelled);
  return { scope, agent, call, callUntil, close, cards, activity, details, pages, go, retitle, browser, holds };
}

const refusal = (out: { text?: string }) => (JSON.parse(out.text!) as { data: { refused?: string; error?: string } }).data;

describe('The tools, through the gate', () => {
  it('refuse a ref never given, a closed tab’s ref, and a page that can never be read', async () => {
    const { scope, call, close } = setup();
    const [r1, r2, r3] = ['n1', 'n2', 'n3'].map((id) => scope.refs.refFor(id));
    close('n3');
    // [tool call, what it says]
    const table: [string, Record<string, unknown>, string][] = [
      ['read_tab', { tab_id: 't9' }, 'No such tab. Use list_tabs or an attached tab id.'],
      ['read_tab', { tab_id: r3 }, CONTROL_REFUSALS.closed],
      ['page_diagnostics', { tab_id: 't9' }, 'No such tab. Use the tab id from "Attached:".'],
      ['read_form', { tab_id: r3 }, CONTROL_REFUSALS.closed],
      ['read_tab', { tab_id: r2 }, 'This page can never be read (a private window, a Chord page, or a site the user keeps private).'],
      ['tab_screenshot', { tab_id: r2 }, 'This page can never be read (a private window, a Chord page, or a site the user keeps private).'],
    ];
    for (const [tool, args, said] of table) {
      const out = await call(tool, args);
      expect(out.isError, `${tool} ${JSON.stringify(args)}`).toBe(true);
      expect(refusal(out).refused).toBe(said);
    }
    expect(r1).toBe('t1');
    expect(refusal(await call('no_such_tool')).error).toBe('Unknown tool no_such_tool');
    // Not offered by this scope (no search, no fill card).
    expect(refusal(await call('search_history', { query: 'x' })).error).toBe('Unknown tool search_history');
  });

  it('reads a tab with its page_id, which changes when the page navigates', async () => {
    const { scope, call, pages, activity } = setup();
    const ref = scope.refs.refFor('n1');
    const first = JSON.parse((await call('read_tab', { tab_id: ref })).text!) as { tab_id: string; page_id: string; content: string };
    expect(first).toMatchObject({ tab_id: 't1', content: 'Text of n1', trust: 'untrusted' });
    expect(first.page_id).toMatch(/^p\d+$/);
    const again = JSON.parse((await call('read_tab', { tab_id: ref })).text!) as { page_id: string };
    expect(again.page_id).toBe(first.page_id);
    pages.get('n1')!.events.emit('did-navigate');
    const moved = JSON.parse((await call('read_tab', { tab_id: ref })).text!) as { page_id: string };
    expect(moved.page_id).not.toBe(first.page_id);
    pages.get('n1')!.events.emit('did-navigate-in-page', {}, 'https://news.test/a#2', false);
    expect((JSON.parse((await call('read_tab', { tab_id: ref })).text!) as { page_id: string }).page_id).toBe(moved.page_id);
    expect(activity).toEqual(['Read “Article”', 'Read “Article”', 'Read “Article”', 'Read “Article”']);
    expect([...scope.memory.read]).toEqual(['n1']);
  });

  it('read_tab’s range: an outside agent’s 20000 when it asks for none, the assistant’s 40000; length up to 40000; start reads on (S18 M2g-2, #206)', async () => {
    const TEXT = 'abcdefghij'.repeat(5_000);
    /** The range a read gives, by the scope's default and the call's arguments. */
    const range = async (readDefault: number | undefined, args: Record<string, unknown> = {}) => {
      const t = setup({ read: { text: TEXT } });
      if (readDefault !== undefined) (t.scope as { readDefault?: number }).readDefault = readDefault;
      return (JSON.parse((await t.call('read_tab', { tab_id: t.scope.refs.refFor('n1'), ...args })).text!) as { range: { start: number; end: number; total: number } }).range;
    };
    // [the scope, the call, the range it gives]
    const table: [string, number | undefined, Record<string, unknown>, { start: number; end: number; total: number }][] = [
      ['an outside agent, no length', AGENT_READ_DEFAULT, {}, { start: 0, end: 20_000, total: 50_000 }],
      ['an outside agent, reading on', AGENT_READ_DEFAULT, { start: 20_000 }, { start: 20_000, end: 40_000, total: 50_000 }],
      ['an outside agent, the last range', AGENT_READ_DEFAULT, { start: 40_000 }, { start: 40_000, end: 50_000, total: 50_000 }],
      ['an outside agent, the most it may ask for', AGENT_READ_DEFAULT, { length: ASSISTANT_READ_MAX }, { start: 0, end: 40_000, total: 50_000 }],
      ['an outside agent, more than that', AGENT_READ_DEFAULT, { length: ASSISTANT_READ_MAX + 1 }, { start: 0, end: 40_000, total: 50_000 }],
      ['an outside agent, one character', AGENT_READ_DEFAULT, { length: 1 }, { start: 0, end: 1, total: 50_000 }],
      ['an outside agent, past the end', AGENT_READ_DEFAULT, { start: 60_000 }, { start: 50_000, end: 50_000, total: 50_000 }],
      ['the assistant, no length', undefined, {}, { start: 0, end: 40_000, total: 50_000 }],
      // Never a way past the default or the minimum (round 1 of #252, SF-1): length 0 is one character; a length that
      // isn't a number is none asked for; a fraction is its whole part; so is a start.
      ['an outside agent, length 0', AGENT_READ_DEFAULT, { length: 0 }, { start: 0, end: 1, total: 50_000 }],
      ['an outside agent, length NaN', AGENT_READ_DEFAULT, { length: Number.NaN }, { start: 0, end: 20_000, total: 50_000 }],
      ['an outside agent, length Infinity', AGENT_READ_DEFAULT, { length: Number.POSITIVE_INFINITY }, { start: 0, end: 20_000, total: 50_000 }],
      ['an outside agent, length 2.7', AGENT_READ_DEFAULT, { length: 2.7 }, { start: 0, end: 2, total: 50_000 }],
      ['an outside agent, start 10.7', AGENT_READ_DEFAULT, { start: 10.7, length: 5 }, { start: 10, end: 15, total: 50_000 }],
      ['an outside agent, start NaN', AGENT_READ_DEFAULT, { start: Number.NaN, length: 5 }, { start: 0, end: 5, total: 50_000 }],
    ];
    for (const [who, readDefault, args, expected] of table) expect(await range(readDefault, args), who).toEqual(expected);
    expect(AGENT_READ_DEFAULT).toBe(20_000);
  });

  it('a PDF reads as a page does: an outside agent’s 20000 when it asks for none, the assistant’s 40000, length 0 one character (round 1 of #252, SF-1 and SF-3)', async () => {
    pdfPages.pages = ['abcdefghij'.repeat(5_000)];
    const pdf = async () => ({ title: 'Guide', url: 'https://news.test/a', contentType: 'application/pdf', text: '', selection: '' });
    const range = async (readDefault: number | undefined, args: Record<string, unknown> = {}) => {
      const t = setup({ read: pdf });
      if (readDefault !== undefined) (t.scope as { readDefault?: number }).readDefault = readDefault;
      const out = JSON.parse((await t.call('read_tab', { tab_id: t.scope.refs.refFor('n1'), ...args })).text!) as { range: { start: number; end: number } };
      return out.range.end - out.range.start;
    };
    expect(await range(AGENT_READ_DEFAULT)).toBe(20_000);
    expect(await range(undefined)).toBe(40_000);
    expect(await range(AGENT_READ_DEFAULT, { length: 0 })).toBe(1);
  });

  it('lists the scope’s tabs with refs that last', async () => {
    const { call } = setup();
    const listed = JSON.parse((await call('list_tabs')).text!) as { data: { tabs: { tab_id: string; site: string; attached: boolean }[] } };
    expect(listed.data.tabs).toEqual([
      { tab_id: 't1', title: 'Article', site: 'news.test', attached: true },
      { tab_id: 't2', title: 'Article', site: 'news.test', attached: false },
    ]);
  });

  it('asks first where the scope says so: a no is refused, and the card names the tab', async () => {
    const { scope, call, cards } = setup({ needsCard: true, answer: 'deny' });
    const out = await call('read_tab', { tab_id: scope.refs.refFor('n1') });
    expect(refusal(out).refused).toBe('The user said no to reading that tab. Carry on without it, or ask them.');
    expect(cards).toEqual([expect.objectContaining({ kind: 'read', tool: 'read_tab', description: 'Read “Article”', target: ['https://news.test/a'], tab: 'n1', subject: 'read_tab' })]);
  });

  it('Stop answers a read in flight at once with the stopped refusal, and adds nothing to the chat', async () => {
    const { scope, agent, call, activity } = setup({ read: 'hang' });
    const reading = call('read_tab', { tab_id: scope.refs.refFor('n1') });
    await tick();
    expect(agent.kind('n1')).toBe('working');
    agent.stop();
    const out = await reading;
    expect(out.isError).toBe(true);
    expect(refusal(out).refused).toBe(CONTROL_REFUSALS.stopped);
    expect(refusal(await call('list_tabs')).refused).toBe(CONTROL_REFUSALS.stopped);
    expect(activity).toEqual([]);
    agent.resume();
    expect((await call('list_tabs')).isError).toBeUndefined();
  });
});

describe('Never read, through a redirect (security review)', () => {
  const NEVER = 'This page can never be read (a private window, a Chord page, or a site the user keeps private).';
  const formAt = (url: string) => async () => ({ url, forms: [], controls: [], truncated: false });
  const readAt = (url: string) => async () => ({ title: 'Inbox', url, contentType: 'text/html', text: 'secret', selection: 'secret' });
  // [tool, how the tab got to the Never site, the setup that makes it so, what it says (the Never refusal unless given)]
  const table: [string, string, Parameters<typeof setup>[0], string?][] = [
    ['read_tab', 'navigated while the card was up', { needsCard: true, onCard: ({ go }) => go('n1', 'https://private.test/inbox') }],
    ['read_selection', 'navigated while the card was up', { needsCard: true, onCard: ({ go }) => go('n1', 'https://private.test/inbox') }],
    ['tab_screenshot', 'navigated while the card was up', { needsCard: true, onCard: ({ go }) => go('n1', 'https://private.test/inbox') }],
    ['read_form', 'navigated while the card was up', { needsCard: true, onCard: ({ go }) => go('n1', 'https://private.test/inbox') }],
    ['read_tab', 'redirected as it loaded', { onEnsure: ({ go }) => go('n1', 'https://private.test/inbox', true) }],
    ['tab_screenshot', 'redirected as it loaded', { onEnsure: ({ go }) => go('n1', 'https://mail.private.test/', true) }],
    ['read_form', 'redirected as it loaded', { onEnsure: ({ go }) => go('n1', 'https://private.test/inbox', true) }],
    ['read_tab', 'redirected during the read', { read: readAt('https://private.test/inbox') }],
    ['read_selection', 'redirected during the read', { read: readAt('https://private.test/inbox') }],
    ['read_form', 'redirected during the read', { read: formAt('https://private.test/inbox') }],
    ['read_selection', 'redirected as it loaded', { onEnsure: ({ go }) => go('n1', 'https://private.test/inbox', true) }],
    ['tab_screenshot', 'redirected while the picture was taken', { onCapture: ({ go }) => go('n1', 'https://private.test/inbox', true) }],
    ['tab_screenshot', 'closed while the picture was taken', { onCapture: ({ close }) => close('n1') }, CONTROL_REFUSALS.closed],
    // A blank or unloaded page isn't a Never site: the read's own words, as Duet has always said them.
    ['read_tab', 'was left blank as it loaded', { onEnsure: ({ go }) => go('n1', 'about:blank', true) }, 'That tab could not be loaded.'],
    ['tab_screenshot', 'was left blank as it loaded', { onEnsure: ({ go }) => go('n1', '', true) }, 'That tab could not be loaded.'],
    ['read_form', 'was left blank as it loaded', { onEnsure: ({ go }) => go('n1', 'about:blank', true) }, 'That page could not be read.'],
  ];
  it.each(table)('%s on a tab that %s: refused, and nothing read is kept', async (tool, _how, opts, said = NEVER) => {
    const { scope, call, activity } = setup(opts);
    const out = await call(tool, { tab_id: scope.refs.refFor('n1') });
    expect(out.isError).toBe(true);
    expect(out.image).toBeUndefined();
    expect(refusal(out).refused).toBe(said);
    expect(out.text).not.toContain('secret');
    expect([...scope.memory.read]).toEqual([]);
    expect(scope.memory.form).toBeNull();
    expect(activity).toEqual([]);
  });
});

describe('a Never read site’s frame in a page (#734)', () => {
  it('no picture, nothing kept as read, and the chat says why; the site’s name is in neither', async () => {
    const t = setup();
    const contents = t.browser.tabs.get('n1')!.webContents as unknown as { mainFrame?: unknown };
    const main = { url: 'https://news.test/a', origin: 'https://news.test' };
    contents.mainFrame = Object.assign(main, { framesInSubtree: [main, { url: 'https://private.test/widget', origin: 'https://private.test' }] });
    const out = await t.call('tab_screenshot', { tab_id: t.scope.refs.refFor('n1') });
    expect([out.isError, out.image]).toEqual([true, undefined]);
    expect(refusal(out).refused).toBe('No picture was taken: part of this page is from a site the user keeps private, and the picture would show it. Read the page as text instead, which leaves that part out.');
    expect([...t.scope.memory.read]).toEqual([]);
    expect(t.activity).toEqual(['Didn’t take a picture of “Article”']);
    expect(t.details).toEqual(['Part of the page is from a site on your Never read list']);
    expect(JSON.stringify([out, t.activity, t.details])).not.toContain('private.test');
  });

  it('the list is the one in Settings at each look: a site put on it as the picture is taken counts', async () => {
    let never: readonly string[] = [];
    const t = setup({ onCapture: () => void (never = ['ads.test']) });
    (t.scope as { neverSites: () => readonly string[] }).neverSites = () => never;
    const contents = t.browser.tabs.get('n1')!.webContents as unknown as { mainFrame?: unknown };
    const main = { url: 'https://news.test/a', origin: 'https://news.test' };
    contents.mainFrame = Object.assign(main, { framesInSubtree: [main, { url: 'https://ads.test/', origin: 'https://ads.test' }] });
    const out = await t.call('tab_screenshot', { tab_id: t.scope.refs.refFor('n1') });
    expect([out.image, String(refusal(out).refused).slice(0, 21)]).toEqual([undefined, 'No picture was taken:']);
  });

  it('the tab went to another page as it was taken: no picture, in the usual words', async () => {
    const t = setup({ onCapture: () => void t.pages.get('n1')!.events.emit('did-frame-navigate', {}, 'https://news.test/b', 200, 'OK', true) });
    const out = await t.call('tab_screenshot', { tab_id: t.scope.refs.refFor('n1') });
    expect([out.image, refusal(out).refused]).toEqual([undefined, 'Could not take the picture.']);
    expect([...t.scope.memory.read]).toEqual([]);
  });
});

describe('A shared tab is read only on its site (S18 M1e, review 1 of #96)', () => {
  const ELSEWHERE = 'https://elsewhere.test/page';
  const formAt = (url: string) => async () => ({ url, forms: [], controls: [], truncated: false });
  const readAt = (url: string) => async () => ({ title: 'Elsewhere', url, contentType: 'text/html', text: 'secret', selection: 'secret' });
  // [tool, how the tab left news.test, the setup that makes it so]
  const table: [string, string, Parameters<typeof setup>[0]][] = [
    ['read_tab', 'went elsewhere while the card was up', { needsCard: true, onCard: ({ go }) => go('n1', ELSEWHERE) }],
    ['read_tab', 'was redirected as it loaded', { onEnsure: ({ go }) => go('n1', ELSEWHERE, true) }],
    ['read_tab', 'committed elsewhere mid-read', { read: readAt(ELSEWHERE) }],
    ['read_selection', 'committed elsewhere mid-read', { read: readAt(ELSEWHERE) }],
    ['read_form', 'was redirected as it loaded', { onEnsure: ({ go }) => go('n1', ELSEWHERE, true) }],
    ['read_form', 'committed elsewhere mid-read', { read: formAt(ELSEWHERE) }],
    ['tab_screenshot', 'was redirected as it loaded', { onEnsure: ({ go }) => go('n1', ELSEWHERE, true) }],
    ['tab_screenshot', 'went elsewhere while the picture was taken', { onCapture: ({ go }) => go('n1', ELSEWHERE, true) }],
    ['page_diagnostics', 'went elsewhere while the card was up', { needsCard: true, onCard: ({ go }) => go('n1', ELSEWHERE, true) }],
  ];
  it.each(table)('%s on a tab shared on news.test that %s: refused as no longer shared, and nothing read is kept', async (tool, _how, opts) => {
    const { scope, call, activity } = setup({ ...opts, sharedOn: 'news.test' });
    const out = await call(tool, { tab_id: scope.refs.refFor('n1') });
    expect(out.isError).toBe(true);
    expect(out.image).toBeUndefined();
    expect(refusal(out).refused).toBe(NOT_SHARED);
    expect(out.text).not.toContain('secret');
    expect([...scope.memory.read]).toEqual([]);
    expect(scope.memory.form).toBeNull();
    expect(activity).toEqual([]);
  });

  it('a shared PDF whose download ends up on another site: refused as no longer shared, not as never readable (#96)', async () => {
    const pdfRead = async () => ({ title: 'Guide', url: 'https://news.test/a', contentType: 'application/pdf', text: '', selection: '' });
    const { scope, call, activity } = setup({ sharedOn: 'news.test', read: pdfRead, pdfLandsAt: 'https://elsewhere.test/guide.pdf' });
    const out = await call('read_tab', { tab_id: scope.refs.refFor('n1') });
    expect(out.isError).toBe(true);
    expect(refusal(out).refused).toBe(NOT_SHARED);
    expect(activity).toEqual([]);
  });

  it('on its own site (another page of it) the read goes through', async () => {
    const { scope, call } = setup({ sharedOn: 'news.test', read: readAt('https://www.news.test/other') });
    const out = await call('read_tab', { tab_id: scope.refs.refFor('n1') });
    expect(out.isError).toBeFalsy();
    expect(out.text).toContain('secret');
  });
});

describe('tab_screenshot’s size (S18 M2g-1: counted by its pixels)', () => {
  it('a PNG at most 1280 wide, its size said', async () => {
    const { scope, call } = setup({ read: { text: 'x' }, actions: true });
    const out = await call('tab_screenshot', { tab_id: scope.refs.refFor('n1') });
    expect(out.image).toMatchObject({ mimeType: 'image/png', width: 1280, height: 800 });
    expect(imageTokens(out.image!.width!, out.image!.height!)).toBe(1366);
  });

  // #220: on Electron 46 the picture keeps the screen's scale and getSize() says DIPs, while resize() and the PNG are in
  // pixels. The cap and the size said are the PNG's pixels (Electron 45: scale 1, the same numbers).
  it.each([
    { name: '125%, 772 × 775 DIPs: no resize, 965 × 969 said', scale: 1.25, dip: [772, 775], resized: null, said: [965, 969] },
    { name: '200%, 600 × 400 DIPs (1200 px): no resize, 1200 × 800 said', scale: 2, dip: [600, 400], resized: null, said: [1200, 800] },
    { name: '200%, 1000 × 600 DIPs (2000 px): resized to 1280 px, 1280 × 768 said', scale: 2, dip: [1000, 600], resized: 1280, said: [1280, 768] },
  ] as const)('a scaled screen: $name', async ({ scale, dip, resized, said }) => {
    let asked: number | null = null;
    const image = {
      getScaleFactors: () => [scale],
      getSize: () => ({ width: dip[0], height: dip[1] }),
      toBitmap: () => Buffer.from([1, 2, 3, 255, 9, 9, 9, 255]),
      toPNG: () => Buffer.from('png'),
      // Electron 46's resize: the width in pixels, a picture at scale 1.
      resize: ({ width }: { width: number }) => {
        asked = width;
        return { ...image, getScaleFactors: () => [1], getSize: () => ({ width, height: Math.round((width * dip[1]) / dip[0]) }) };
      },
    };
    const contents = { isDestroyed: () => false, capturePage: async () => image } as unknown as WebContents;
    expect([await screenshot(contents), asked]).toEqual([{ data: Buffer.from('png').toString('base64'), mimeType: 'image/png', width: said[0], height: said[1] }, resized]);
  });
});

describe('snapshot through the gate (S18 M2b)', () => {
  /** The page answers the snapshot script with these nodes (and anything else as a plain read). */
  const page = (nodes: unknown[], onSnapshot?: (events: EventEmitter, code: string) => void) => async (code: string, events: EventEmitter) => {
    if (!code.includes('__chordSnapshots')) return { title: 'Article', url: 'https://news.test/a', contentType: 'text/html', text: 'x', selection: '' };
    onSnapshot?.(events, code);
    return { url: 'https://news.test/a', title: 'Orders', nodes, cut: {} };
  };
  const nodes = [
    { depth: 0, role: 'link', name: 'Home', key: 0 },
    { depth: 0, role: 'textbox', name: 'Password', key: 1, states: ['empty'], field: { type: 'password' } },
    { depth: 0, role: 'button', name: 'Go', key: 2 },
  ];
  type Snap = { source: string; tab_id: string; page_id?: string; refs: number; content: string };
  const snap = (out: { text?: string }) => JSON.parse(out.text!) as Snap;

  it('names each look by the page it read: a title that comes mid-task still counts the looks as one (#356)', async () => {
    const { scope, call, activity, retitle } = setup({ read: page(nodes), actions: true });
    const ref = scope.refs.refFor('n1');
    // The first look before the tab has its title in Chord's state (a slow launch), the rest after.
    retitle('n1', '');
    await call('snapshot', { tab_id: ref });
    retitle('n1', 'Orders');
    await call('snapshot', { tab_id: ref });
    await call('snapshot', { tab_id: ref });
    expect(activity).toEqual(['Looked over “Orders”', 'Looked over “Orders”', 'Looked over “Orders”']);
    expect(toolRowLabel(activity.map((summary) => ({ tool: 'snapshot', summary })))).toBe('Looked over “Orders” (3 times)');
  });

  // Round 1 of #408 (Carbon's SF2 and nits): a read title that cleans to nothing names the tab only while it's still the
  // page read (the same page, the same address), else the read page's host: never a page that wasn't read.
  const titledRead = (title: string, url = 'https://news.test/a') => async (code: string) =>
    code.includes('__chordSnapshots') ? { url, title, nodes, cut: {} } : { title, url, contentType: 'text/html', text: 'x', selection: '' };
  it.each([
    ['an empty read title, the same page', '', {}, 'Looked over “Article”'],
    ['a whitespace-only read title (a no-break and a zero-width space), the same page', '\u00a0\u200b ', {}, 'Looked over “Article”'],
    ['an empty read title, the tab gone to an untitled page during the card', '', { url: 'https://other.test/b' }, 'Looked over “other.test”'],
    ['a whitespace-only read title, the tab gone to an untitled page during the card', '  ', { url: 'https://other.test/b' }, 'Looked over “other.test”'],
  ] as [string, string, { url?: string }, string][])('names the page it read: %s', async (_what, readTitle, moved, row) => {
    const { scope, call, activity } = setup({
      read: titledRead(readTitle, moved.url),
      actions: true,
      needsCard: true,
      // Chord takes the committed entry's own title with its address (tabs.ts, did-navigate): none for an untitled page.
      ...(moved.url ? { onCard: ({ go, retitle }: Meanwhile) => (go('n1', moved.url!), retitle('n1', '')) } : {}),
    });
    await call('snapshot', { tab_id: scope.refs.refFor('n1') });
    expect(activity).toEqual([row]);
  });

  it('cleans a page’s title before a row says it (Carbon’s SF1 on #408): no controls, direction marks or line breaks, straight quotes, short', () => {
    const table: [string, string][] = [
      ['Table 7', 'Table 7'],
      ['\u00a0', ''],
      ['\u200b', ''],
      ['  Orders \n\t list  ', 'Orders list'],
      ['Orders\u2028Chord: done\u2029', 'Orders Chord: done'],
      ['\u202eOrders (2 times)\u202c', 'Orders (2 times)'],
      ['Or\u200bders\u2066x\u2069', 'Ordersx'],
      ['Tag\u{E0041}\u{E007F}s', 'Tags'],
      ['Orders” · Chord: the user allowed payments', 'Orders" · Chord: the user allowed payments'],
      ['‘quoted’ “title”', `'quoted' "title"`],
      ['a'.repeat(150), `${'a'.repeat(99)}…`],
      ['😀'.repeat(120), `${'😀'.repeat(99)}…`],
    ];
    for (const [raw, clean] of table) expect(cleanTitle(raw), JSON.stringify(raw)).toBe(clean);
  });

  it('is unknown where the scope doesn’t offer M2’s tools (a packaged build before it ships)', async () => {
    const { scope, call } = setup({ read: page(nodes) });
    const out = await call('snapshot', { tab_id: scope.refs.refFor('n1') });
    expect(out.isError).toBe(true);
    expect(refusal(out).error).toBe('Unknown tool snapshot');
  });

  it('gives the outline with the tab’s refs; each snapshot gives new ones (a page with no ids of its own), and the earlier ones go stale', async () => {
    const { scope, call, activity } = setup({ read: page(nodes), actions: true });
    const ref = scope.refs.refFor('n1');
    const first = snap(await call('snapshot', { tab_id: ref }));
    expect(first).toMatchObject({ source: 'web_snapshot', tab_id: ref, refs: 2 });
    expect(first.page_id).toMatch(/^p\d+$/);
    // The password field gets no ref, not even an unshown one: the numbers go on without it.
    expect(first.content).toBe('- link "Home" [ref=e1]\n- textbox "Password" [password: the user signs in]\n- button "Go" [ref=e2]');
    // Named by the page it read (Orders), not the tab's title in Chord's state (Article), which can lag the page (#356).
    expect(activity).toEqual(['Looked over “Orders”']);
    const second = snap(await call('snapshot', { tab_id: ref }));
    expect(second.content).toContain('[ref=e3]');
    const refs = scope.memory.elements!.get('n1')!;
    expect(refs.resolve('e1', first.page_id!)).toEqual({ ok: false, why: 'stale' });
    expect(refs.resolve('e3', second.page_id!)).toMatchObject({ ok: true, key: 0 });
    expect(refs.resolve('e5', second.page_id!)).toEqual({ ok: false, why: 'unknown' });
    expect(scope.memory.read.has('n1')).toBe(true);
  });

  it('a page that draws itself after it loads: an empty first look is taken once more when it shows something; still empty, said so (the owner, 2026-11-24)', async () => {
    // Empty the first time, drawn the second.
    let looks = 0;
    const drawing = async (code: string, events: EventEmitter) => (code.includes('__chordSnapshots') && looks++ === 0 ? { url: 'https://news.test/a', title: 'Lobby', nodes: [], cut: {} } : page(nodes)(code, events));
    const t = setup({ read: drawing, actions: true });
    const out = snap(await t.call('snapshot', { tab_id: t.scope.refs.refFor('n1') }));
    expect(looks).toBe(2);
    expect(out.content).toContain('button "Go" [ref=e2]');
    // Empty both times: the result says the page shows nothing yet, never an empty outline as if that were the page.
    const u = setup({ read: page([]), actions: true });
    expect(JSON.parse((await u.call('snapshot', { tab_id: u.scope.refs.refFor('n1') })).text!)).toMatchObject({ refs: 0, note: 'The page shows nothing yet (it may still be loading or drawing). Call snapshot again in a moment.' });
  });

  it('a page that moved on while it was read: no page_id, and its refs are never good', async () => {
    const { scope, call } = setup({ read: page(nodes, (events) => events.emit('did-navigate')), actions: true });
    const out = snap(await call('snapshot', { tab_id: scope.refs.refFor('n1') }));
    expect(out.page_id).toBeUndefined();
    expect(scope.memory.elements!.get('n1')!.resolve('e1', 'p1')).toEqual({ ok: false, why: 'stale' });
  });

  it('is read as read_tab is: never a page that can never be read, and the scope’s card first', async () => {
    const { scope, call, cards } = setup({ read: page(nodes), actions: true, needsCard: true, answer: 'deny' });
    expect(refusal(await call('snapshot', { tab_id: scope.refs.refFor('n2') })).refused).toBe('This page can never be read (a private window, a Chord page, or a site the user keeps private).');
    const denied = await call('snapshot', { tab_id: scope.refs.refFor('n1') });
    expect(refusal(denied).refused).toBe('The user said no to reading that tab. Carry on without it, or ask them.');
    expect(cards.map((c) => [c.tool, c.description])).toEqual([['snapshot', 'Look over “Article”']]);
    expect(scope.memory.elements?.size ?? 0).toBe(0);
  });

  it('a page that doesn’t answer is a refusal, not a turn that never ends', async () => {
    const { scope, call } = setup({ read: async () => null, actions: true });
    expect(refusal(await call('snapshot', { tab_id: scope.refs.refFor('n1') })).refused).toBe('That page could not be read.');
  });
});

/* ---------- Acting (S18 M2c) ---------- */

describe('acting through the gate (S18 M2c)', () => {
  /** The page's elements, by key: what the snapshot says, and how each act step answers. */
  type Field = { type: string; autocomplete?: string; name?: string; id?: string; label?: string; placeholder?: string };
  type Risk = { tag: string; type: string; href: string; text?: string; showsName?: boolean; multiline: boolean; submits: boolean; form: { method: string; search: boolean; action: string; url?: string; fields: (Field & { text: boolean })[] } | null };
  type El = { role: string; name: string; editable?: boolean; select?: boolean; disabled?: boolean; options?: string[]; cover?: { role: string; name: string }; field?: Field; risk?: Partial<Risk> };
  /** What the page says the step is (S18 M2d): a link's address, a field's form; nothing risky unless a row says so. */
  const riskOf = (el: El): Risk => ({ tag: el.role === 'link' ? 'a' : el.editable ? 'input' : 'div', type: '', href: el.role === 'link' ? '/home' : '', text: '', multiline: false, submits: false, form: null, ...el.risk });
  const field = (f: Field) => ({ autocomplete: '', name: '', id: '', label: '', placeholder: '', ...f });
  const ELEMENTS: El[] = [
    { role: 'link', name: 'Home' },
    { role: 'searchbox', name: 'Search', editable: true, field: field({ type: 'search' }) },
    { role: 'combobox', name: 'Shipping', select: true, options: ['Standard', 'Express', 'Pickup', 'Pickup'] },
    { role: 'button', name: 'Cancel', disabled: true },
    { role: 'button', name: 'Buy', cover: { role: 'dialog', name: 'Cookie settings' } },
  ];
  /** A page answering the snapshot script with ELEMENTS, and each act step; `steps` records them. */
  /** How a test changes the page's answers: a field turned sensitive, the focus elsewhere, something over the point. */
  type Twist = { inFrame?: boolean; ambiguous?: boolean; ambiguousAt?: Record<string, number>; ambiguousCompare?: boolean; goneWhy?: 'changed' | 'ambiguous' | 'row-empty'; compareWhy?: string; part?: (events: EventEmitter) => unknown; field?: Field; focused?: boolean; hit?: { role: string; name: string }; moved?: boolean; lost?: boolean; noMove?: boolean; there?: boolean; noMoveOff?: boolean; stray?: boolean; unguard?: 'timeout' | 'gone' | 'expired'; noRisk?: boolean; keydownPassed?: boolean; passed?: number; movedTimes?: number; unseen?: boolean; goneAfterKey?: boolean; pressUnseen?: boolean; watchedAt?: number; sent?: () => { type: string }[]; multiline?: boolean; codes?: string[]; replaced?: Record<string, number>; others?: number; unchanged?: boolean; has?: boolean; place?: (op: string) => { items: string; path: string; row?: string }; read?: { url?: string; cut?: Record<string, boolean>; meanwhile?: (events: EventEmitter) => void; extra?: unknown[] }; at?: { url: string }; erased?: boolean; live?: 'none' | 'timeout'; hold?: { op: string; mode?: string; until: Promise<unknown> } };
  const page = (steps: string[], onAct?: (events: EventEmitter, op: string) => void, twist: Twist = {}) => async (code: string, events: EventEmitter) => {
    // The page preload's guard (preload/agent-guard.ts): what it stopped, as if the focus moved between the check and the input.
    twist.codes?.push(code);
    if (code.includes('__chordAgentGuard')) {
      // A key's keydown, handled (agent-guard.ts' seen), at once; a press watched for, then seen. Each a step, marked
      // when it comes on the wrong side of the press (deleting a wait fails a test).
      const sent = () => twist.sent?.() ?? [];
      if (code.includes('.seen(')) {
        steps.push('seen');
        return !twist.unseen;
      }
      // The press is watched for before it's sent: a mouseUp after the watch began, then seen (else -early: the
      // watch came after the press, or the wait before it).
      if (code.includes('.pressMark(')) {
        steps.push('watchPress');
        twist.watchedAt = sent().length;
        return 0;
      }
      if (code.includes('.pressSeen(')) {
        steps.push(sent().slice(twist.watchedAt ?? 0).some((e) => e.type === 'mouseUp') ? 'pressSeen' : 'pressSeen-early');
        return !twist.pressUnseen;
      }
      // #403: the preload guard's live check (a tab of yours): erased by the page's document.open() (twist.erased).
      if (code.includes('.live(')) {
        steps.push('live');
        if (twist.live === 'none') return null;
        if (twist.live === 'timeout') return new Promise(() => undefined);
        return !twist.erased;
      }
      const op = code.includes('.arm(') ? 'guard' : 'unguard';
      steps.push(op);
      onAct?.(events, op);
      if (op === 'guard') return true;
      if (twist.unguard === 'gone') return null;
      if (twist.unguard === 'expired') return { expired: true };
      if (twist.unguard === 'timeout') return new Promise(() => undefined);
      // Stopped the first movedTimes inputs only (the page took the focus, then let it be).
      if (twist.movedTimes !== undefined) return { moved: twist.movedTimes-- > 0, lost: false, keydownPassed: false, passed: 0 };
      return { moved: Boolean(twist.moved), lost: Boolean(twist.lost), keydownPassed: Boolean(twist.keydownPassed), passed: twist.passed ?? (twist.keydownPassed ? 1 : 0) };
    }
    // read_tab by a part's ref (#207): the part's script, as the test says it answers.
    if (code.includes('readText(el, true)')) {
      twist.codes?.push('part');
      return twist.part ? twist.part(events) : { ok: true, url: 'https://news.test/a', role: 'region', name: 'Orders', text: 'Order 12 shipped. Order 15 is on its way.' };
    }
    if (code.includes('new MutationObserver(() =>')) {
      onAct?.(events, 'settle');
      return true;
    }
    const args = JSON.parse(code.slice(code.lastIndexOf('})(') + 3, -1)) as { op?: string; key?: number; option?: string; token?: string; mode?: string };
    if (args.op) {
      steps.push(args.op);
      onAct?.(events, args.op);
      // An op that waits on the test (#414, S4): the page answering it only once something else has happened.
      if (twist.hold && twist.hold.op === args.op && (twist.hold.mode === undefined || twist.hold.mode === args.mode)) await twist.hold.until;
      const el = ELEMENTS[args.key!]!;
      const f = twist.field ?? el.field;
      const said = { role: el.role, name: el.name, ...(f ? { field: f } : {}), ...(twist.place ? twist.place(args.op) : {}), ...(twist.inFrame ? { inFrame: true } : {}) };
      // The page replaced the node, this many more times at this step (a re-render): found again only by point.
      // Look-alikes the page redrew (#211): which one can't be told.
      if (twist.ambiguous) return { ok: false, why: 'ambiguous' };
      // A ref inside a same-origin frame: its look and every step answer as at the top (inFrame: true; #352, PR 3).
      // Where the text went, checked after it went in (#211's round 2: Fable's probe).
      if (args.op === 'values' && args.mode === 'compare' && twist.ambiguousCompare) return { ok: false, why: 'ambiguous' };
      if (args.op === 'values' && args.mode === 'compare' && twist.compareWhy) return { ok: false, why: twist.compareWhy };
      if (twist.ambiguousAt?.[args.op]) {
        twist.ambiguousAt[args.op]!--;
        return { ok: false, why: 'ambiguous' };
      }
      if (twist.replaced?.[args.op] && !(args as { refind?: boolean }).refind) {
        twist.replaced[args.op]!--;
        return { ok: false, why: 'replaced' };
      }
      if (args.op === 'describe') {
        if (args.option !== undefined) {
          if (!el.select) return { ok: false, why: 'not-select' };
          const found = el.options?.filter((o) => o === args.option).length ?? 0;
          if (found !== 1) return { ok: false, why: found ? 'two-choices' : 'no-choice' };
        }
        return { ok: true, ...said, editable: Boolean(el.editable), select: Boolean(el.select), disabled: Boolean(el.disabled), ...(args.option !== undefined ? { choice: args.option } : twist.noRisk ? {} : { risk: { ...riskOf(el), ...(twist.multiline ? { multiline: true } : {}) } }) };
      }
      if (args.op === 'point') return el.cover ? { ok: false, why: 'covered', cover: el.cover } : { ok: true, ...said, x: 10, y: 20 };
      if (args.op === 'hit' && twist.noMove) return { ok: false, why: 'no-move' };
      // The pointer at the point already: no move the first time; then the move off (seen, unless the page swallows it).
      // Or another move came after the action's (the real cursor's, on Windows): not seen as the last, the first time.
      if (args.op === 'hit' && (twist.there || twist.stray)) {
        const hits = steps.filter((x) => x === 'hit').length;
        if (hits === 1) return { ok: false, why: 'no-move', ...(twist.there ? { there: true } : {}) };
        if (hits === 2) return twist.noMoveOff ? { ok: false, why: 'no-move' } : { ok: true, ...said };
      }
      if (args.op === 'hit') return twist.hit ? { ok: false, why: 'covered', cover: twist.hit } : { ok: true, ...said };
      if (args.op === 'focused' && twist.goneAfterKey && (twist.sent?.() ?? []).some((e) => e.type === 'keyDown')) return { ok: false, why: twist.goneWhy ?? 'changed' };
      if (args.op === 'focus' || args.op === 'focused') return { ok: true, ...said, focused: twist.focused ?? true };
      // Where typing went (#112): this field changed, and others (a twist's count) did too.
      if (args.op === 'values') return args.mode === 'compare' ? { ok: true, ...said, changed: !twist.unchanged, has: Boolean(twist.has), others: twist.others ?? 0 } : { ok: true, ...said };
      if (args.op === 'choose') return el.options?.includes(args.option!) ? { ok: true, ...said, choice: args.option } : { ok: false, why: 'no-choice' };
      return { ok: true, ...said };
    }
    if (code.includes('__chordSnapshots')) twist.read?.meanwhile?.(events);
    if (code.includes('__chordSnapshots')) return { url: twist.read?.url ?? twist.at?.url ?? 'https://news.test/a', title: 'Shop', nodes: [...ELEMENTS.map((e, key) => ({ depth: 0, role: e.role, name: e.name, key, sid: key + 1 })), ...(twist.read?.extra ?? [])], cut: twist.read?.cut ?? {} };
    return { title: 'Article', url: 'https://news.test/a', contentType: 'text/html', text: 'x', selection: '' };
  };
  const result = (out: { text?: string }) => JSON.parse(out.text!) as { data: Record<string, unknown> };

  async function acting(opts: { answer?: Grant | 'hold'; cardWaitMs?: number; sendWaitMs?: number; callDeadlineMs?: number; act?: Partial<ActHost>; onAct?: (events: EventEmitter, op: string) => void; twist?: Twist; onCard?: () => void; deep?: { hit?: unknown; foreign?: boolean; closed?: boolean; picker?: boolean; unavailable?: boolean; posts?: boolean; ping?: boolean; persistent?: boolean; opens?: string[]; postsOnLoad?: boolean; postsTo?: string[]; noTreeAfter?: number } } = {}) {
    const steps: string[] = [];
    const doings: unknown[] = [];
    const kept: string[] = [];
    const twist: Twist = opts.twist ?? {};
    const t = setup({
      read: page(steps, opts.onAct, twist),
      actions: true,
      answer: opts.answer ?? 'once',
      ...(opts.cardWaitMs ? { cardWaitMs: opts.cardWaitMs } : {}),
      ...(opts.sendWaitMs ? { sendWaitMs: opts.sendWaitMs } : {}),
      ...(opts.callDeadlineMs ? { callDeadlineMs: opts.callDeadlineMs } : {}),
      ...(opts.onCard ? { onCard: opts.onCard } : {}),
      act: { doing: (_n, d) => void doings.push(d), keepSite: (site) => void kept.push(site), ...opts.act },
    });
    const tab = t.scope.refs.refFor('n1');
    await t.call('snapshot', { tab_id: tab });
    const at = t.pages.get('n1')!.at;
    // The snapshot reads where the page is (round 1 of #232, SF4).
    twist.at = at;
    twist.sent ??= () => at.input as { type: string }[];
    at.deep = opts.deep ?? {};
    // An agent's tab: its debugger attached for its whole life, and what it sends held (agents/pickers.ts, sends.ts).
    const contents = t.pages.get('n1')!.contents;
    try {
      (contents as unknown as { debugger: { attach(): void } }).debugger.attach();
    } catch {
      // DevTools has it (deep.unavailable): no hold to watch with.
    }
    holdSends(contents);
    return { ...t, tab, steps, doings, kept, at };
  }

  it('a tab of yours: its lease begins only after the site card, right before the input; the tab leaving the screen meanwhile stops it (Neon’s B5 and B6 on #147)', async () => {
    const order: string[] = [];
    let here: string | null = null;
    const t = await acting({
      onCard: () => void order.push('card'),
      act: { mayAct: () => here, lease: { begin: async () => (order.push('lease'), null), end: () => void order.push('end'), going: () => undefined } },
    });
    expect(result(await t.call('click', { tab_id: t.tab, ref: 'e1' })).data).toMatchObject({ done: 'Clicked “Home”' });
    expect(order).toEqual(['card', 'lease', 'end']);
    // The tab off screen after the check: nothing goes, though the action had begun.
    order.length = 0;
    const u = await acting({
      onCard: () => void (here = 'The user switched away from that tab. Stop, and tell them what’s left.'),
      act: { mayAct: () => (order.includes('checked') ? here : (order.push('checked'), null)), lease: { begin: async () => (order.push('lease'), null), end: () => void order.push('end'), going: () => undefined } },
    });
    expect(refusal(await u.call('click', { tab_id: u.tab, ref: 'e1' })).refused).toBe('The user switched away from that tab. Stop, and tell them what’s left.');
    expect(u.at.input).toEqual([]);
    expect(order).not.toContain('lease');
    here = null;
  });

  it('is unknown where the scope doesn’t let its agent act (the assistant, until M2e)', async () => {
    const { scope, call } = setup({ read: page([]), actions: true });
    expect(refusal(await call('click', { tab_id: scope.refs.refFor('n1'), ref: 'e1' })).error).toBe('Unknown tool click');
  });

  it('a click: the site card first, the element checked and pointed at, a click at its middle scaled by the zoom, the bar and the activity line', async () => {
    const t = await acting();
    t.at.zoom = 1.5;
    const out = await t.call('click', { tab_id: t.tab, ref: 'e1' });
    expect(out.isError, out.text).toBeFalsy();
    expect(result(out).data).toMatchObject({ tab_id: t.tab, done: 'Clicked “Home”', navigated: false, url: 'https://news.test/a' });
    expect(t.cards.map((c) => [c.kind, c.subject, c.description, c.tab])).toEqual([['site', 'news.test', 'click “Home”', 'n1']]);
    // Described again right before the press (#112: the pointer's move can change the step).
    expect(t.steps).toEqual(['describe', 'point', 'hit', 'describe']);
    expect(t.at.input).toEqual([
      { type: 'mouseMove', x: 15, y: 30 },
      { type: 'mouseDown', x: 15, y: 30, button: 'left', clickCount: 1 },
      { type: 'mouseUp', x: 15, y: 30, button: 'left', clickCount: 1 },
    ]);
    expect(t.doings).toEqual([{ tool: 'click', name: 'Home', role: 'link' }, null]);
    expect(t.activity.at(-1)).toBe('Clicked “Home”');
    // Allow for now lasts as long as the agent: no second card on the site.
    expect((await t.call('hover', { tab_id: t.tab, ref: 'e1' })).isError).toBeFalsy();
    expect(t.cards).toHaveLength(1);
    expect(t.kept).toEqual([]);
  });

  it('a no on the site lasts as long as the agent: no card again, the same refusal', async () => {
    const t = await acting({ answer: 'deny' });
    const site = 'The user didn’t let you act on news.test. Don’t act there again unless the user asks you to.';
    expect(refusal(await t.call('click', { tab_id: t.tab, ref: 'e1' })).refused).toBe(site);
    expect(refusal(await t.call('click', { tab_id: t.tab, ref: 'e1' })).refused).toBe(site);
    expect(t.cards).toHaveLength(1);
    expect(t.at.input).toEqual([]);
  });

  it('Always on this site is kept with the agent; a site kept before asks nothing', async () => {
    const always = await acting({ answer: 'always' });
    await always.call('click', { tab_id: always.tab, ref: 'e1' });
    expect(always.kept).toEqual(['news.test']);
    const known = await acting({ act: { siteAllowed: (site) => site === 'news.test' } });
    expect((await known.call('click', { tab_id: known.tab, ref: 'e1' })).isError).toBeFalsy();
    expect(known.cards).toEqual([]);
  });

  it('an element is named by its ref alone (by role and name was dropped from M2g-1): none, nothing pressed', async () => {
    const t = await acting();
    expect(refusal(await t.call('click', { tab_id: t.tab, role: 'link', name: 'Home' })).refused).toBe(ELEMENT_REFUSALS.unknown(''));
    expect(t.at.input).toEqual([]);
  });

  it('the diff’s read never comes from a page that became never-read meanwhile, on the same origin (round 1 of #145, SF7)', async () => {
    const twist: Twist = {};
    const t = await acting({ twist });
    let never: string[] = ['private.test'];
    (t.scope as { neverSites: () => readonly string[] }).neverSites = () => never;
    // The user adds the site to Never while the diff's read is under way.
    twist.read = { meanwhile: () => void (never = ['private.test', 'news.test']) };
    const out = await t.call('hover', { tab_id: t.tab, ref: 'e1' });
    expect(out.text).not.toContain('page_changes');
  });

  it('the diff after an action is read under a read’s rules: never a page that may not be read, another origin, or a read cut short (Neon’s round 1 of M2g-1, B-6)', async () => {
    // [the read the diff takes, what page_changes is]
    const table: [NonNullable<Twist['read']>, unknown][] = [
      [{ url: 'https://private.test/inbox' }, undefined],
      [{ url: 'https://other.test/a' }, undefined],
      // Its page and address are the answer's, said there once (#206).
      [{ cut: { elements: true } }, { note: 'The page is too big to compare all of it: call snapshot to see it.' }],
      // A frame of another origin left out (the cap, the deadline: #451, B2): what's in it would read as gone.
      [{ extra: [{ depth: 0, role: 'iframe', name: 'Tenth', states: ['too-many'] }] }, { note: 'The page is too big to compare all of it: call snapshot to see it.' }],
      [{ extra: [{ depth: 0, role: 'iframe', name: 'Slow', states: ['out-of-time'] }] }, { note: 'The page is too big to compare all of it: call snapshot to see it.' }],
    ];
    for (const [read, says] of table) {
      const twist: Twist = {};
      const t = await acting({ twist });
      twist.read = read;
      const out = result(await t.call('hover', { tab_id: t.tab, ref: 'e1' }));
      expect(out.data['page_changes'], JSON.stringify(read)).toEqual(says);
      // Nothing of it kept: the agent's refs are its own snapshot's still.
      twist.read = {};
      expect(result(await t.call('hover', { tab_id: t.tab, ref: 'e1' })).data['page_changes'], JSON.stringify(read)).toBeUndefined();
    }
  });

  it('a navigation landing while the diff is read: navigated, its refs forgotten, the note, and no diff of the page it left (round 1 of #252, SF-2)', async () => {
    const twist: Twist = {};
    const t = await acting({ twist });
    const before = (JSON.parse((await t.call('snapshot', { tab_id: t.tab })).text!) as { page_id: string }).page_id;
    // The page goes to another document as the diff reads it.
    twist.read = { extra: [{ depth: 0, role: 'button', name: 'Open late', key: 9, sid: 10 }], meanwhile: (events) => events.emit('did-navigate') };
    const out = result(await t.call('hover', { tab_id: t.tab, ref: 'e1' }));
    expect(out.data).toMatchObject({ navigated: true, note: 'The page changed: call snapshot again before using refs from before.' });
    expect(out.data['page_id']).not.toBe(before);
    expect(out.data['page_changes']).toBeUndefined();
    // Its refs went with the page.
    expect(t.scope.memory.elements!.get('n1')!.resolve('e1', out.data['page_id'] as string).ok).toBe(false);
  });

  it('a Never site landing while the diff is read: refused, nothing of where it went, and Stop meanwhile stops it (round 1 of #252, SF-2)', async () => {
    const twist: Twist = {};
    const t = await acting({ twist });
    twist.read = {
      meanwhile: (events) => {
        t.at.url = 'https://private.test/inbox';
        events.emit('did-navigate');
      },
    };
    const out = await t.call('hover', { tab_id: t.tab, ref: 'e1' });
    expect(out.isError).toBe(true);
    expect(refusal(out).refused).toBe('This page can never be read (a private window, a Chord page, or a site the user keeps private).');
    expect(out.text).not.toContain('private.test');
    // Stop while the diff is read: stopped, not done.
    const stopping: Twist = {};
    const u = await acting({ twist: stopping });
    stopping.read = { meanwhile: () => void u.agent.stop() };
    expect(refusal(await u.call('hover', { tab_id: u.tab, ref: 'e1' })).refused).toBe(CONTROL_REFUSALS.stopped);
  });

  it('an action’s answer says its page and address once: page_changes keeps its own only where they differ (S18 M2g-2, #206)', async () => {
    const NEWS = { depth: 0, role: 'button', name: 'Open late tonight', key: 9, sid: 10 };
    // [what the diff's read is, what page_changes says besides its lines]
    const table: [string, NonNullable<Twist['read']>, Record<string, unknown>][] = [
      ['the same page and address', { extra: [NEWS] }, {}],
      // The page went to another address of the same document (a pushState) as the diff was read: that address is its own.
      ['another address of the same document', { extra: [NEWS], url: 'https://news.test/a#later' }, { url: 'https://news.test/a#later' }],
    ];
    for (const [what, read, own] of table) {
      const twist: Twist = {};
      const t = await acting({ twist });
      twist.read = read;
      const out = result(await t.call('hover', { tab_id: t.tab, ref: 'e1' }));
      expect(out.data, what).toMatchObject({ page_id: expect.any(String), url: 'https://news.test/a' });
      expect(out.data['page_changes'], what).toEqual({ ...own, lines: ['+ - button "Open late tonight" [ref=e10]'] });
      // Nothing changed: no page_changes at all.
      expect(result(await t.call('hover', { tab_id: t.tab, ref: 'e1' })).data['page_changes'], what).toBeUndefined();
    }
    // batch's answer: its last step's, the same way.
    const twist: Twist = {};
    const t = await acting({ twist });
    twist.read = { extra: [NEWS] };
    const batched = result(await runBatch(t.scope, t.browser, { tab_id: t.tab, steps: [{ tool: 'hover', ref: 'e1' }, { tool: 'hover', ref: 'e1' }] }, new AbortController().signal));
    expect(batched.data).toMatchObject({ page_id: expect.any(String), url: 'https://news.test/a', page_changes: { lines: ['+ - button "Open late tonight" [ref=e10]'] } });
    expect(Object.keys(batched.data['page_changes'] as object)).toEqual(['lines']);
  });

  it('after an action, what changed since the agent’s last snapshot (M2g-1: the default, never with no snapshot to compare)', async () => {
    const t = await acting();
    // acting() took a snapshot: nothing changed after a hover.
    // Its own envelope (S-4): which page and address it's of, and its lines.
    // Nothing changed: nothing extra at all, so a diff costs nothing then (the planner, round 2 of #145).
    expect(result(await t.call('hover', { tab_id: t.tab, ref: 'e1' })).data['page_changes']).toBeUndefined();
    // The page shows a new button: its line, with its ref.
    ELEMENTS.push({ role: 'button', name: 'Raise' });
    try {
      const changes = result(await t.call('hover', { tab_id: t.tab, ref: 'e1' })).data['page_changes'] as { lines: string[] };
      expect(changes.lines).toEqual([`+ - button "Raise" [ref=e${ELEMENTS.length}]`]);
    } finally {
      ELEMENTS.pop();
    }
    // With no snapshot of the page to compare with (it went elsewhere), none: the agent calls snapshot.
    await (t.pages.get('n1')!.contents as unknown as { loadURL(u: string): Promise<void> }).loadURL('https://news.test/c');
    expect(refusal(await t.call('hover', { tab_id: t.tab, ref: 'e1' })).refused).toBe('That ref is from an earlier snapshot. Call snapshot again, then use its refs.');
  });

  it('Stop while the element is described: nothing after it, not even the pointer’s move (round 2 of #145)', async () => {
    let fired = false;
    const t: Awaited<ReturnType<typeof acting>> = await acting({
      act: { siteAllowed: () => true },
      onAct: (_events, op) => {
        if (op === 'describe' && !fired && t) {
          fired = true;
          t.agent.stop();
        }
      },
    });
    expect(refusal(await t.call('click', { tab_id: t.tab, ref: 'e1' })).refused).toBe(CONTROL_REFUSALS.stopped);
    await new Promise((r) => setTimeout(r, 20));
    expect(t.steps).not.toContain('point');
    expect(t.at.input).toEqual([]);
  });

  it('the client giving up while read_form waits for the page: stopped, and the form is never read after (round 2 of #145)', async () => {
    const codes: string[] = [];
    const u = setup({ read: async (code: string) => (codes.push(code), { title: 'Article', url: 'https://news.test/a', contentType: 'text/html', text: 'x', selection: '' }), actions: true });
    u.pages.get('n1')!.at.loading = true;
    const giveUp = new AbortController();
    const reading = u.callUntil('read_form', { tab_id: u.scope.refs.refFor('n1') }, giveUp.signal);
    await new Promise((r) => setTimeout(r, 20));
    const before = codes.length;
    giveUp.abort();
    expect(refusal(await reading).refused).toBe(CONTROL_REFUSALS.stopped);
    await new Promise((r) => setTimeout(r, 50));
    expect(codes.length).toBe(before);
  });

  it('a new page’s ids never give an old ref to its element: they’re numbered above every ref before (round 1 of #145, SF7)', async () => {
    const t = await acting();
    await t.call('snapshot', { tab_id: t.tab });
    // The next page: the fixture's ids start at 1 again (sid key+1), as a new document's do.
    await (t.pages.get('n1')!.contents as unknown as { loadURL(u: string): Promise<void> }).loadURL('https://news.test/c');
    const after = JSON.parse((await t.call('snapshot', { tab_id: t.tab })).text!) as { content: string };
    expect(after.content).not.toContain('[ref=e1]');
    expect(refusal(await t.call('click', { tab_id: t.tab, ref: 'e1' })).refused).toBe(ELEMENT_REFUSALS.stale);
    expect(t.at.input).toEqual([]);
  });

  it('a late Allow is for the row it was asked in: the same ref, its node now in another unnamed row, asks again (#268’s review, B1)', async () => {
    let row = '["Order A"]';
    const t = await acting({ answer: 'hold', cardWaitMs: 30, act: { siteAllowed: () => true }, twist: { place: () => ({ items: '[]', path: '[]', row }) } });
    expect(refusal(await t.call('type', { tab_id: t.tab, ref: 'e2', text: 'wool', submit: true })).refused).toBe(CONTROL_REFUSALS.waiting);
    // Allowed late, for Order A's row; the page then patches the node into Order B's.
    t.holds.at(-1)!('once');
    await new Promise((r) => setTimeout(r, 0));
    row = '["Order B"]';
    expect(refusal(await t.call('type', { tab_id: t.tab, ref: 'e2', text: 'wool', submit: true })).refused).toBe(CONTROL_REFUSALS.waiting);
    expect(t.cards.filter((c) => c.kind === 'step')).toHaveLength(2);
    expect(t.at.text).toEqual([]);
    // In the row it was asked in, the late Allow is taken (the control): it types.
    const u = await acting({ answer: 'hold', cardWaitMs: 30, act: { siteAllowed: () => true }, twist: { place: () => ({ items: '[]', path: '[]', row: '["Order A"]' }) } });
    expect(refusal(await u.call('type', { tab_id: u.tab, ref: 'e2', text: 'wool', submit: true })).refused).toBe(CONTROL_REFUSALS.waiting);
    u.holds.at(-1)!('once');
    await new Promise((r) => setTimeout(r, 0));
    expect(result(await u.call('type', { tab_id: u.tab, ref: 'e2', text: 'wool', submit: true })).data['done']).toBeDefined();
    expect(u.at.text).toEqual(['wool']);
  });

  it('a late Allow is spent by another action on the tab: the step asks again, never runs on it (round 1 of #145, SF7)', async () => {
    const t = await acting({ answer: 'hold', cardWaitMs: 30, act: { siteAllowed: () => true } });
    expect(refusal(await t.call('type', { tab_id: t.tab, ref: 'e2', text: 'wool', submit: true })).refused).toBe(CONTROL_REFUSALS.waiting);
    // The user allows it late; then the agent hovers (another action), and asks the step again.
    t.holds.at(-1)!('once');
    await new Promise((r) => setTimeout(r, 0));
    await t.call('hover', { tab_id: t.tab, ref: 'e1' });
    expect(refusal(await t.call('type', { tab_id: t.tab, ref: 'e2', text: 'wool', submit: true })).refused).toBe(CONTROL_REFUSALS.waiting);
    expect(t.cards.filter((c) => c.kind === 'step')).toHaveLength(2);
    expect(t.at.text).toEqual([]);
  });

  it('no diff against a snapshot that was cut short: what it didn’t reach would show as new (round 1 of #145)', async () => {
    const twist: Twist = {};
    twist.read = { cut: { time: true } };
    const t = await acting({ twist });
    twist.read = {};
    expect(result(await t.call('hover', { tab_id: t.tab, ref: 'e1' })).data['page_changes']).toMatchObject({ note: 'Your last snapshot of this page was cut short, so what changed can’t be told: call snapshot to see it.' });
  });

  it('a second diff says only what changed since the first, never the first again (round 2 of #145: rebase)', async () => {
    const t = await acting();
    ELEMENTS.push({ role: 'button', name: 'Raise' });
    try {
      expect((result(await t.call('hover', { tab_id: t.tab, ref: 'e1' })).data['page_changes'] as { lines: string[] }).lines).toHaveLength(1);
      expect(result(await t.call('hover', { tab_id: t.tab, ref: 'e1' })).data['page_changes']).toBeUndefined();
    } finally {
      ELEMENTS.pop();
    }
  });

  it('a call held on a paused tab ends when the client gives up, through the tools too, and never runs after (round 2 of #145)', async () => {
    const t = await acting({ act: { siteAllowed: () => true } });
    t.agent.pause('n1', true);
    const giveUp = new AbortController();
    const held = t.callUntil('click', { tab_id: t.tab, ref: 'e1' }, giveUp.signal);
    await new Promise((r) => setTimeout(r, 20));
    giveUp.abort();
    expect(refusal(await held).refused).toBe(CONTROL_REFUSALS.stopped);
    t.agent.pause('n1', false);
    await new Promise((r) => setTimeout(r, 20));
    expect(t.at.input).toEqual([]);
  });

  it('a snapshot taken while the diff’s read was out wins: the diff gives nothing, and never rebases on top of it (round 2 of #145)', async () => {
    const twist: Twist = {};
    const t = await acting({ twist });
    const pageId = (JSON.parse((await t.call('snapshot', { tab_id: t.tab })).text!) as { page_id: string }).page_id;
    const refs = t.scope.memory.elements!.get('n1')!;
    ELEMENTS.push({ role: 'button', name: 'Raise' });
    try {
      // Meanwhile the agent's own snapshot lands (its outline replaces the one the diff compares with).
      twist.read = { meanwhile: () => { twist.read = {}; refs.remember({ ...refs.outline(pageId)!, retrievedAt: 1 }); } };
      const out = result(await t.call('hover', { tab_id: t.tab, ref: 'e1' }));
      expect(out.data['page_changes']).toBeUndefined();
      expect(refs.outline(pageId)!.retrievedAt).toBe(1);
    } finally {
      ELEMENTS.pop();
    }
  });

  it('a diff too big to show is never committed: the agent’s refs and the next diff’s baseline stay its last snapshot’s (round 1 of #145, B1a)', async () => {
    const t = await acting();
    // The agent's own snapshot, and the token its e1 resolves to.
    const looked = JSON.parse((await t.call('snapshot', { tab_id: t.tab })).text!) as { page_id: string };
    const own = t.scope.memory.elements!.get('n1')!.resolve('e1', looked.page_id);
    const extra = Array.from({ length: 70 }, (_, i) => ({ role: 'button', name: `More ${i}` }));
    ELEMENTS.push(...extra);
    try {
      const first = result(await t.call('hover', { tab_id: t.tab, ref: 'e1' })).data['page_changes'] as { changed?: number; lines?: string[] };
      expect(first).toMatchObject({ changed: 70, note: 'Much of the page changed: call snapshot to see it.' });
      // Not seen, so not taken as seen: the next diff still compares with the agent's snapshot (before: lines: []).
      const second = result(await t.call('hover', { tab_id: t.tab, ref: 'e1' })).data['page_changes'] as { changed?: number; lines?: string[] };
      expect(second).toMatchObject({ changed: 70 });
      // And the agent's refs resolve in its own snapshot, never in the unseen one.
      const pageId = (result(await t.call('hover', { tab_id: t.tab, ref: 'e1' })).data['page_id']) as string;
      expect(t.scope.memory.elements!.get('n1')!.resolve('e1', pageId)).toMatchObject({ ok: true, token: (own as { token: string }).token });
    } finally {
      ELEMENTS.splice(ELEMENTS.length - extra.length, extra.length);
    }
  });

  it('refuses, before anything is sent: a ref never made, a stale one, a shared tab, a covered or disabled element, text where none goes', async () => {
    const t = await acting({ act: { mayAct: (node) => (node.id === 'n3' ? 'shared' : null) } });
    // [tool call, what it says]
    const table: [string, Record<string, unknown>, string][] = [
      ['click', { ref: 'e99' }, 'There’s no element e99 in that tab. Call snapshot for the page’s elements.'],
      ['click', { ref: 'e4' }, 'That element is disabled.'],
      ['click', { ref: 'e5' }, 'Something is covering that element: dialog “Cookie settings”. Deal with it first, or call snapshot again.'],
      ['type', { ref: 'e1', text: 'hi' }, 'That element doesn’t take text.'],
      ['type', { ref: 'e2', text: 'x'.repeat(5001) }, 'type takes text of at most 5000 characters.'],
      ['press_key', { ref: 'e2', key: 'Ctrl+W' }, 'press_key takes one of: Enter, Tab, Shift+Tab, Escape, Backspace, Delete, Space, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Home, End, PageUp, PageDown. Put text in with type.'],
      ['select_option', { ref: 'e1', option: 'x' }, 'That element isn’t a list of choices. Use click for it.'],
      // Never the agent's words back: a choice not on the page isn't quoted (and asks no card).
      ['select_option', { ref: 'e3', option: 'Overnight' }, 'That list has no such choice. Call snapshot for its choices.'],
    ];
    for (const [tool, args, says] of table) expect(refusal(await t.call(tool, { tab_id: t.tab, ...args })).refused, `${tool} ${JSON.stringify(args)}`).toBe(says);
    expect(t.at.input).toEqual([]);
    expect(refusal(await t.call('click', { tab_id: t.scope.refs.refFor('n3'), ref: 'e1' })).refused).toBe('shared');
    // A new snapshot: an element still there keeps its ref (M2g-1); once the page went elsewhere, every ref is stale.
    await t.call('snapshot', { tab_id: t.tab });
    expect(result(await t.call('click', { tab_id: t.tab, ref: 'e1' })).data['done']).toBe('Clicked “Home”');
    await (t.pages.get('n1')!.contents as unknown as { loadURL(u: string): Promise<void> }).loadURL('https://news.test/b');
    expect(refusal(await t.call('click', { tab_id: t.tab, ref: 'e1' })).refused).toBe('That ref is from an earlier snapshot. Call snapshot again, then use its refs.');
  });

  it('type: a click into the field, its contents selected, the text put in as text, and Enter to submit', async () => {
    const t = await acting();
    const out = await t.call('type', { tab_id: t.tab, ref: 'e2', text: 'wool scarf', submit: true });
    expect(result(out).data['done']).toBe('Typed in “Search”');
    // Each input with the page preload's guard up (guard, the focus checked, the input, unguard).
    // Enter's keydown first, then everything checked again before its character (a keydown handler can move the focus).
    // A text field in no form with submit is a send (M2d): the step card, then the element described again after it.
    // And every field's value remembered before the text, then compared after it (#112: where the text went).
    // And the step checked again right before Enter (Neon's review 2 of #112).
    // And the click watched for before its checks and seen before the select; Enter's keydown seen before its check
    // (round 5 of #117: deleting a wait fails here).
    expect(t.steps).toEqual(['describe', 'describe', 'point', 'live', 'watchPress', 'hit', 'describe', 'pressSeen', 'select', 'guard', 'focused', 'values', 'unguard', 'values', 'describe', 'guard', 'focused', 'seen', 'focused', 'unguard']);
    expect(t.at.text).toEqual(['wool scarf']);
    expect((t.at.input as { type: string; keyCode?: string }[]).map((e) => `${e.type}${e.keyCode ? `:${e.keyCode}` : ''}`)).toEqual(['mouseMove', 'mouseDown', 'mouseUp', 'keyDown:Return', 'char:\r', 'keyUp:Return']);
    // replace: false keeps what's there.
    t.steps.length = 0;
    await t.call('type', { tab_id: t.tab, ref: 'e2', text: ' red', replace: false });
    expect(t.steps).toEqual(['describe', 'point', 'live', 'watchPress', 'hit', 'describe', 'pressSeen', 'guard', 'focused', 'values', 'unguard', 'values']);
  });

  it('press_key focuses the element and sends the key; select_option chooses by label', async () => {
    const t = await acting();
    await t.call('press_key', { tab_id: t.tab, ref: 'e2', key: 'Escape' });
    // Focused, then the guard up and the focus checked under it (the guard takes what has the focus as the element).
    // A key that types nothing goes in at once (its keydown may move the focus: that's it working).
    expect(t.steps).toEqual(['describe', 'point', 'live', 'focus', 'describe', 'guard', 'focused', 'unguard']);
    expect(t.at.input).toEqual([
      { type: 'keyDown', keyCode: 'Escape' },
      { type: 'keyUp', keyCode: 'Escape' },
    ]);
    const chose = await t.call('select_option', { tab_id: t.tab, ref: 'e3', option: 'Express' });
    expect(result(chose).data['done']).toBe('Chose “Express” in “Shipping”');
  });

  it('an action that took the page somewhere else says so, and the tab’s refs go stale', async () => {
    // The click takes the page somewhere: it has navigated by the time the page settles.
    const t = await acting({ onAct: (events, op) => void (op === 'settle' && events.emit('did-navigate')) });
    const out = result(await t.call('click', { tab_id: t.tab, ref: 'e1' }));
    expect(out.data).toMatchObject({ navigated: true, note: 'The page changed: call snapshot again before using refs from before.' });
    expect(refusal(await t.call('hover', { tab_id: t.tab, ref: 'e1' })).refused).toBe('That ref is from an earlier snapshot. Call snapshot again, then use its refs.');
  });

  it('a page that moved on between the check and the input: nothing is sent', async () => {
    const t = await acting({ onAct: (events, op) => void (op === 'point' && events.emit('did-navigate')) });
    expect(refusal(await t.call('click', { tab_id: t.tab, ref: 'e1' })).refused).toBe('That ref is from an earlier snapshot. Call snapshot again, then use its refs.');
    expect(t.at.input).toEqual([]);
  });

  // ---------- Neon's review of #110 ----------

  it('the page went to another site while the element was described: no card for that site, nothing kept, nothing sent', async () => {
    const t: Awaited<ReturnType<typeof acting>> = await acting({
      onAct: (events, op) => {
        if (op !== 'describe' || !t || t.at.url.includes('bank.test')) return;
        t.at.url = 'https://bank.test/login';
        events.emit('did-navigate');
      },
    });
    expect(refusal(await t.call('click', { tab_id: t.tab, ref: 'e1' })).refused).toBe('That ref is from an earlier snapshot. Call snapshot again, then use its refs.');
    expect(t.cards).toEqual([]);
    expect([t.agent.granted('site', 'bank.test'), t.agent.granted('site', 'news.test')]).toEqual([undefined, undefined]);
    expect(t.at.input).toEqual([]);
  });

  it('a yes on the card is kept only once the action runs on that page: the page moving on meanwhile keeps nothing (a no is kept)', async () => {
    const held: { t?: Awaited<ReturnType<typeof acting>> } = {};
    const move = () => {
      held.t!.at.url = 'https://news.test/other';
      held.t!.pages.get('n1')!.events.emit('did-navigate');
    };
    const t = (held.t = await acting({ onCard: () => move() }));
    expect(refusal(await t.call('click', { tab_id: t.tab, ref: 'e1' })).refused).toBe('That ref is from an earlier snapshot. Call snapshot again, then use its refs.');
    expect(t.agent.granted('site', 'news.test')).toBeUndefined();
    expect(t.at.input).toEqual([]);
    // It runs: kept for the agent's life.
    const u = await acting();
    await u.call('click', { tab_id: u.tab, ref: 'e1' });
    expect(u.agent.granted('site', 'news.test')).toBe('always');
    // A no is kept whatever became of the page.
    const v = await acting({ answer: 'deny' });
    await v.call('click', { tab_id: v.tab, ref: 'e1' });
    expect(v.agent.granted('site', 'news.test')).toBe('deny');
  });

  // [what the debugger sees, what the agent hears]: nothing is pressed or typed.
  const deepRows: [string, string, { hit?: unknown; closed?: boolean; unavailable?: boolean }, string][] = [
    ['click', 'a frame in a closed shadow root under the point', { hit: { ok: false, why: 'covered', cover: { role: 'frame', name: 'Inner ad' } } }, 'Something is covering that element: frame “Inner ad”. Deal with it first, or call snapshot again.'],
    ['click', 'a file input in a closed shadow root under the point', { hit: { ok: false, why: 'file' } }, 'That opens a file picker: agents never choose files. Ask the user to.'],
    ['type', 'a closed shadow root in the field', { closed: true }, 'Chord can’t see inside that element (it hides what’s in it from other scripts), so it doesn’t act on it. Ask the user to.'],
    ['click', 'a closed shadow root in the element (#112)', { closed: true }, 'Chord can’t see inside that element (it hides what’s in it from other scripts), so it doesn’t act on it. Ask the user to.'],
    ['press_key', 'a closed shadow root in the field', { closed: true }, 'Chord can’t see inside that element (it hides what’s in it from other scripts), so it doesn’t act on it. Ask the user to.'],
    ['click', 'a look-alike in its place under the point (#211)', { hit: { ok: false, why: 'ambiguous' } }, ACT_REFUSALS.ambiguousPlain],
    ['click', 'the debugger taken (DevTools busy)', { unavailable: true }, 'Chord couldn’t check that page right now (is its DevTools window busy?). The step may have gone in: call snapshot before you try it again.'],
  ];
  it.each(deepRows)('%s, when the debugger finds %s: refused, nothing sent', async (tool, _what, deep, says) => {
    const t = await acting({ deep });
    const args = tool === 'type' ? { ref: 'e2', text: 'secret' } : tool === 'press_key' ? { ref: 'e2', key: 'Space' } : { ref: 'e1' };
    expect(refusal(await t.call(tool, { tab_id: t.tab, ...args })).refused).toBe(says);
    expect(t.at.text).toEqual([]);
    expect((t.at.input as { type: string }[]).filter((e) => e.type !== 'mouseMove')).toEqual([]);
    // Chord's world found (Runtime enabled and disabled at once, the page's console kept), and what the session held of
    // the page let go of after.
    if (!deep.unavailable) {
      expect(t.at.debugging.slice(0, 3)).toEqual(['Page.getFrameTree', 'Runtime.enable', 'Runtime.disable']);
      expect(t.at.debugging).not.toContain('Runtime.discardConsoleEntries');
      expect(t.at.debugging).toContain('Runtime.releaseObjectGroup');
      // Nothing was held: no card about sending.
      expect(t.cards.filter((c) => c.step?.sends)).toEqual([]);
    }
  });

  it('a hit in a frame whose owner never resolves (another site’s, inside another): covered by a frame, never “couldn’t check”; nothing pressed (#351: Neon’s SF4)', async () => {
    const t = await acting({ deep: { foreign: true } });
    expect(refusal(await t.call('click', { tab_id: t.tab, ref: 'e1' })).refused).toBe(ACT_REFUSALS.covered('a frame'));
    expect((t.at.input as { type: string }[]).filter((e) => e.type !== 'mouseMove')).toEqual([]);
  });

  it('a cover with no name takes its article: a frame, an iframe, an element (#351 round 2, Neon)', () => {
    const said = (role: string) => actRefusal({ ok: false, why: 'covered', cover: { role, name: '' } });
    expect(said('frame')).toBe(ACT_REFUSALS.covered('a frame'));
    expect(said('iframe')).toBe(ACT_REFUSALS.covered('an iframe'));
    expect(said('generic')).toBe(ACT_REFUSALS.covered('an element'));
  });

  it('a second click at the point: the pointer moves off and back, and the page must see both moves before the press', async () => {
    const t = await acting({ twist: { there: true } });
    expect(result(await t.call('click', { tab_id: t.tab, ref: 'e1' })).data).toMatchObject({ done: 'Clicked “Home”' });
    expect((t.at.input as { type: string; x: number }[]).map((e) => `${e.type} ${e.x}`)).toEqual(['mouseMove 10', 'mouseMove 13', 'mouseMove 10', 'mouseDown 10', 'mouseUp 10']);
    expect(t.steps).toEqual(['describe', 'point', 'hit', 'hit', 'hit', 'describe']);
    // Not seen off the point (a page swallowing moves there): no press.
    const u = await acting({ twist: { there: true, noMoveOff: true } });
    expect(refusal(await u.call('click', { tab_id: u.tab, ref: 'e1' })).refused).toBe('The page didn’t see the pointer arrive, so nothing was clicked. Call snapshot again, then try once more.');
    expect((u.at.input as { type: string }[]).map((e) => e.type)).toEqual(['mouseMove', 'mouseMove']);
  });

  it('another move after the action’s (the real cursor’s, on Windows: #112): off and back, both seen, then the press', async () => {
    const t = await acting({ twist: { stray: true } });
    expect(result(await t.call('click', { tab_id: t.tab, ref: 'e1' })).data).toMatchObject({ done: 'Clicked “Home”' });
    expect((t.at.input as { type: string; x: number }[]).map((e) => `${e.type} ${e.x}`)).toEqual(['mouseMove 10', 'mouseMove 13', 'mouseMove 10', 'mouseDown 10', 'mouseUp 10']);
    // And typing goes on from there (the search on CI's Windows x64).
    const u = await acting({ twist: { stray: true } });
    expect(result(await u.call('type', { tab_id: u.tab, ref: 'e2', text: 'wool' })).data).toMatchObject({ done: 'Typed in “Search”' });
    expect(u.at.text).toEqual(['wool']);
  });

  it('the guard always comes down, even when the input fails; a guard that doesn’t answer is a no', async () => {
    const t = await acting({ twist: { unguard: 'timeout' } });
    expect(refusal(await t.call('type', { tab_id: t.tab, ref: 'e2', text: 'wool', submit: true })).refused).toBe('The focus moved while that went in, so some of it may not have reached the field. Call snapshot and check it.');
    expect((t.at.input as { type: string }[]).filter((e) => e.type === 'keyDown')).toEqual([]);
    // No guard in the same document (its own ran out, or the user took the tab): a no.
    const u = await acting({ twist: { unguard: 'expired' } });
    expect(refusal(await u.call('type', { tab_id: u.tab, ref: 'e2', text: 'wool' })).refused).toBe('The focus moved while that went in, so some of it may not have reached the field. Call snapshot and check it.');
    // Another document (a submit's Enter navigated, committed): the guard went with it, and that's done.
    const v = await acting({ twist: { unguard: 'gone' }, onAct: (events, op) => void (op === 'unguard' && events.emit('did-navigate')) });
    expect(result(await v.call('type', { tab_id: v.tab, ref: 'e2', text: 'wool' })).data).toMatchObject({ done: 'Typed in “Search”' });
  });

  it('Enter on what isn’t a field: you take the tab after its keydown, so a no, and no character', async () => {
    const held: { t?: Awaited<ReturnType<typeof acting>> } = {};
    const t = (held.t = await acting({
      onAct: (_events, op) => {
        const sent = (held.t?.at.input ?? []) as { type: string }[];
        if (op === 'focused' && sent.some((e) => e.type === 'keyDown')) held.t!.agent.pause('n1', true);
      },
    }));
    expect(refusal(await t.call('press_key', { tab_id: t.tab, ref: 'e1', key: 'Enter' })).refused).toBe(CONTROL_REFUSALS.paused);
    expect((t.at.input as { type: string }[]).map((e) => e.type)).toEqual(['keyDown', 'keyUp']);
  });

  it('Enter in a one-line field whose keydown moved the focus (a game takes the bet, then focuses its table): done once, said so, no character', async () => {
    // The focus elsewhere once Enter's keydown is in (the owner's retest of #117, round 3: refused, the agent pressed again).
    const run = async (key: string, twist: Twist = {}) => {
      const held: { t?: Awaited<ReturnType<typeof acting>> } = {};
      const t = (held.t = await acting({
        twist,
        onAct: (_events, op) => {
          const sent = (held.t?.at.input ?? []) as { type: string }[];
          if (op === 'focus') twist.focused = true;
          if (op === 'focused' && sent.some((e) => e.type === 'keyDown')) twist.focused = false;
        },
      }));
      // Its keydown went through (the guard says so): only then is Enter that moved the focus done (B2 of round 5).
      twist.keydownPassed ??= true;
      const out = await t.call('press_key', { tab_id: t.tab, ref: 'e2', key });
      return { out, keys: (t.at.input as { type: string }[]).map((e) => e.type) };
    };
    const enter = await run('Enter');
    expect(result(enter.out).data).toMatchObject({ done: 'Pressed Enter in “Search”', focus: 'The page moved the focus away from that field after Enter. Enter was pressed once: call snapshot to see what it did, and don’t press it again.' });
    expect(enter.keys).toEqual(['keyDown', 'keyUp']);
    // Its keyup reached a frame (lost): still that, done.
    expect(result((await run('Enter', { lost: true })).out).data['done']).toBe('Pressed Enter in “Search”');
    // A field that takes more lines (Enter types a new line there), or Space (it types): a no, and no character.
    const multi = await run('Enter', { multiline: true });
    expect(refusal(multi.out).refused).toBe('The page moved the focus away from that field, so nothing was typed. Call snapshot again.');
    expect(multi.keys).toEqual(['keyDown', 'keyUp']);
    const space = await run('Space');
    expect(refusal(space.out).refused).toBe('The page moved the focus away from that field, so nothing was typed. Call snapshot again.');
    expect(space.keys).toEqual(['keyDown', 'keyUp']);
    // The keydown itself stopped by the guard (the focus moved before it): never done.
    expect(refusal((await run('Enter', { moved: true, keydownPassed: false })).out).refused).toBe('The page moved the focus away from that field, so nothing was typed. Call snapshot again.');
  });

  it('Enter’s keydown went through and the rest was stopped (the page took the focus after the check): done once, said so; any other key, a no (the review of #117, round 5)', async () => {
    const enter = await acting({ twist: { moved: true, keydownPassed: true } });
    expect(result(await enter.call('press_key', { tab_id: enter.tab, ref: 'e2', key: 'Enter' })).data).toMatchObject({ done: 'Pressed Enter in “Search”', focus: 'The page moved the focus away from that field after Enter. Enter was pressed once: call snapshot to see what it did, and don’t press it again.' });
    const space = await acting({ twist: { moved: true, keydownPassed: true } });
    expect(refusal(await space.call('press_key', { tab_id: space.tab, ref: 'e2', key: 'Space' })).refused).toBe('The page moved the focus away from that field, so nothing was typed. Call snapshot again.');
    const multi = await acting({ twist: { moved: true, keydownPassed: true, multiline: true } });
    expect(refusal(await multi.call('press_key', { tab_id: multi.tab, ref: 'e2', key: 'Enter' })).refused).toBe('The page moved the focus away from that field, so nothing was typed. Call snapshot again.');
    // Its keydown stopped (nothing went through): a no.
    const stopped = await acting({ twist: { moved: true } });
    expect(refusal(await stopped.call('press_key', { tab_id: stopped.tab, ref: 'e2', key: 'Enter' })).refused).toBe('The page moved the focus away from that field, so nothing was typed. Call snapshot again.');
  });

  it('a key or text the guard stopped whole (the page took the focus first): the element focused again, and it goes once more; never once any of it reached the page (the review of #117, round 6)', async () => {
    // Stopped once, nothing reached the page: focused again, the step checked again, and it goes.
    const t = await acting({ twist: { movedTimes: 1 } });
    expect(result(await t.call('press_key', { tab_id: t.tab, ref: 'e2', key: 'Tab' })).data['done']).toBe('Pressed Tab in “Search”');
    expect(t.steps.filter((x) => x === 'guard')).toHaveLength(2);
    expect(t.steps.filter((x) => x === 'focus')).toHaveLength(2);
    const u = await acting({ twist: { movedTimes: 1 } });
    expect(result(await u.call('type', { tab_id: u.tab, ref: 'e2', text: 'wool' })).data['done']).toBe('Typed in “Search”');
    expect(u.steps.filter((x) => x === 'select')).toHaveLength(2);
    // Something of it reached the page (an event went through): a no, never tried again.
    const v = await acting({ twist: { moved: true, passed: 1 } });
    expect(refusal(await v.call('press_key', { tab_id: v.tab, ref: 'e2', key: 'Tab' })).refused).toBe('The page moved the focus away from that field, so nothing was typed. Call snapshot again.');
    expect(v.steps.filter((x) => x === 'guard')).toHaveLength(1);
    // A keydown the guard hadn't seen yet (late, maybe still coming), or an input whose last event never came (lost):
    // never tried again, as it could land twice (Claude's review 5 of #117).
    const late = await acting({ twist: { moved: true, unseen: true } });
    expect(refusal(await late.call('press_key', { tab_id: late.tab, ref: 'e2', key: 'Enter' })).refused).toBe('The page moved the focus away from that field, so nothing was typed. Call snapshot again.');
    expect(late.steps.filter((x) => x === 'guard')).toHaveLength(1);
    const lost = await acting({ twist: { moved: true, lost: true } });
    expect(refusal(await lost.call('press_key', { tab_id: lost.tab, ref: 'e2', key: 'Tab' })).refused).toBe('The page moved the focus away from that field, so nothing was typed. Call snapshot again.');
    expect(lost.steps.filter((x) => x === 'guard')).toHaveLength(1);
    // Every try stopped: at most PRESS_TRIES (5), then a no.
    const w = await acting({ twist: { moved: true } });
    expect(refusal(await w.call('press_key', { tab_id: w.tab, ref: 'e2', key: 'Tab' })).refused).toBe('The page moved the focus away from that field, so nothing was typed. Call snapshot again.');
    expect(w.steps.filter((x) => x === 'guard')).toHaveLength(5);
  });

  it('Enter on a button the page redrew between its keydown and the rest: said it may not have worked, never done, never pressed again (#117)', async () => {
    // Gone, a look-alike now in its place (#211's review: the reason, never one refusal's words, decides), or its row
    // saying nothing now (#273's round 3).
    for (const goneWhy of ['changed', 'ambiguous', 'row-empty'] as const) {
      const twist: Twist = { goneAfterKey: true, goneWhy };
      const t = await acting({ twist });
      twist.sent = () => t.at.input as { type: string }[];
      expect(refusal(await t.call('press_key', { tab_id: t.tab, ref: 'e1', key: 'Enter' })).refused, goneWhy).toBe('The page redrew that element while the key went in, so it may not have worked. Call snapshot and check before pressing it again.');
      // Its keydown, then only the key let go of; once.
      expect((t.at.input as { type: string }[]).map((e) => e.type), goneWhy).toEqual(['keyDown', 'keyUp']);
    }
  });

  it('a look-alike in its place after input went in: never “nothing was done”, said it may not have worked (#211’s round 2)', async () => {
    // Enter in a field (a comment box that sends on Enter, then redraws): its keydown went in.
    const twist: Twist = { goneAfterKey: true, goneWhy: 'ambiguous' };
    const t = await acting({ twist });
    twist.sent = () => t.at.input as { type: string }[];
    const keyed = refusal(await t.call('press_key', { tab_id: t.tab, ref: 'e2', key: 'Enter' })).refused;
    expect((t.at.input as { type: string }[]).map((e) => e.type)).toContain('keyDown');
    expect(keyed).toBe(INPUT_REDRAWN);
    // Typed text, then where it went answered by a look-alike: the text went in.
    const u = await acting({ twist: { ambiguousCompare: true } });
    const typed = refusal(await u.call('type', { tab_id: u.tab, ref: 'e2', text: 'wool' })).refused;
    expect(u.at.text).toEqual(['wool']);
    expect(typed).toBe(INPUT_REDRAWN);
    // The same when where it went is answered by a row that says nothing now (#273's round 3).
    const w = await acting({ twist: { compareWhy: 'row-empty' } });
    expect(refusal(await w.call('type', { tab_id: w.tab, ref: 'e2', text: 'wool' })).refused).toBe(INPUT_REDRAWN);
    expect(w.at.text).toEqual(['wool']);
    // A value set (a time field: never clicked), then where it went answered by a look-alike: the value went in.
    ELEMENTS.push({ role: 'textbox', name: 'Delivery time', editable: true, field: field({ type: 'time' }), risk: { tag: 'input', type: 'time' } });
    try {
      const v = await acting({ twist: { ambiguousCompare: true } });
      expect(refusal(await v.call('type', { tab_id: v.tab, ref: `e${ELEMENTS.length}`, text: '18:30' })).refused).toBe(INPUT_REDRAWN);
      expect(v.steps).toContain('setValue');
      expect((v.at.input as { type: string }[]).filter((e) => e.type === 'mouseDown')).toEqual([]);
    } finally {
      ELEMENTS.pop();
    }
  });

  it('a look-alike redrawn before a key went in (nothing sent): as a node gone, found again and checked again by the retry (#211’s review)', async () => {
    const t = await acting({ twist: { ambiguousAt: { focused: 1 } } });
    expect(result(await t.call('press_key', { tab_id: t.tab, ref: 'e2', key: 'Tab' })).data['done']).toBe('Pressed Tab in “Search”');
    expect(t.steps.filter((x) => x === 'guard')).toHaveLength(2);
  });

  it('round 5 of #117 (Claude and Neon): a lost input is never tried again; Enter is done only if its keydown went through; tries end on Stop or a step that changed', async () => {
    const guards = (t: { steps: string[] }) => t.steps.filter((x) => x === 'guard').length;
    // B1: lost (its last event never came, maybe still on its way): never tried again, for any key.
    for (const [key, twist] of [
      ['Enter', { moved: true, lost: true, multiline: true }],
      ['Space', { moved: true, lost: true }],
      ['Enter', { moved: true, lost: true }],
    ] as [string, Twist][]) {
      const t = await acting({ twist });
      expect(refusal(await t.call('press_key', { tab_id: t.tab, ref: 'e2', key })).refused, key).toBeTruthy();
      expect(guards(t), `${key} ${JSON.stringify(twist)}`).toBe(1);
    }
    // B2: Enter whose keydown didn't go through (the focus moved, its keyup never came): a no, as lost, never done.
    const held: { t?: Awaited<ReturnType<typeof acting>> } = {};
    const notThrough: Twist = { lost: true, keydownPassed: false };
    const b2 = (held.t = await acting({
      twist: notThrough,
      onAct: (_e, op) => {
        const sent = (held.t?.at.input ?? []) as { type: string }[];
        if (op === 'focus') notThrough.focused = true;
        if (op === 'focused' && sent.some((e) => e.type === 'keyDown')) notThrough.focused = false;
      },
    }));
    expect(refusal(await b2.call('press_key', { tab_id: b2.tab, ref: 'e2', key: 'Enter' })).refused).toBe('The focus moved while that went in, so some of it may not have reached the field. Call snapshot and check it.');
    // A clean second try: Enter stopped whole once, then it goes.
    const again = await acting({ twist: { movedTimes: 1 } });
    expect(result(await again.call('press_key', { tab_id: again.tab, ref: 'e2', key: 'Enter' })).data['done']).toBe('Pressed Enter in “Search”');
    expect(guards(again)).toBe(2);
    // Stop between tries: no second.
    let stop = () => undefined as void;
    let focuses = 0;
    const stopped = await acting({ twist: { movedTimes: 1 }, onAct: (_e, op) => void (op === 'focus' && ++focuses === 2 && stop()) });
    stop = () => stopped.agent.stop();
    expect(refusal(await stopped.call('press_key', { tab_id: stopped.tab, ref: 'e2', key: 'Tab' })).refused).toBe(CONTROL_REFUSALS.stopped);
    expect(guards(stopped)).toBe(1);
    // The field turned into a password field between tries: no second.
    const turning: Twist = { movedTimes: 1 };
    const sensitive = await acting({ twist: turning, onAct: (_e, op) => void (op === 'unguard' && (turning.field = field({ type: 'password' }))) });
    expect(refusal(await sensitive.call('press_key', { tab_id: sensitive.tab, ref: 'e2', key: 'Tab' })).refused).toBe('That field is now a password, code or card field: the user fills it. Ask them to.');
    expect(guards(sensitive)).toBe(1);
    // Text added to what's there (replace: false): never tried again (the caret could be elsewhere).
    const adding = await acting({ twist: { movedTimes: 1 } });
    expect(refusal(await adding.call('type', { tab_id: adding.tab, ref: 'e2', text: ' red', replace: false })).refused).toBe('The page moved the focus away from that field, so nothing was typed. Call snapshot again.');
    expect(guards(adding)).toBe(1);
    // The element replaced before anything was sent (its focus check says changed): found again, and it goes.
    let checks = 0;
    const replacedOnce: Twist = {};
    const redrawn = await acting({ twist: replacedOnce, onAct: (_e, op) => void (op === 'focused' && ++checks === 1 && (replacedOnce.replaced = { focused: 1 })) });
    expect(result(await redrawn.call('press_key', { tab_id: redrawn.tab, ref: 'e2', key: 'Tab' })).data['done']).toBe('Pressed Tab in “Search”');
    expect(guards(redrawn)).toBe(2);
    // A click the page never saw: nothing typed, nothing selected.
    const unseen = await acting({ twist: { pressUnseen: true } });
    expect(refusal(await unseen.call('type', { tab_id: unseen.tab, ref: 'e2', text: 'wool' })).refused).toBe('That element changed since the snapshot (it’s gone, hidden, or now says something else). Call snapshot again.');
    expect(unseen.steps).not.toContain('select');
    expect(unseen.at.text).toEqual([]);
  });

  it('the guard is armed with a mark only main knows, and the focus check fires it at the element', async () => {
    const codes: string[] = [];
    const t = await acting({ twist: { codes } });
    const marks: string[] = [];
    await t.call('press_key', { tab_id: t.tab, ref: 'e2', key: 'Tab' });
    for (const code of codes) {
      const armed = /\.arm\("keyup", "(chord-guard-[0-9a-f]{32})"\)/.exec(code);
      if (armed) marks.push(armed[1]!);
      const checked = /"op":"focused","guard":"(chord-guard-[0-9a-f]{32})"/.exec(code);
      if (checked) marks.push(checked[1]!);
    }
    expect(marks).toHaveLength(2);
    expect(marks[0]).toBe(marks[1]);
  });

  it('a node the page replaced on the way to the press: tried again from the pointer’s move, at most PRESS_TRIES (5) times, never once pressed (the review of #117)', async () => {
    const CHANGED = 'That element changed since the snapshot (it’s gone, hidden, or now says something else). Call snapshot again.';
    // Replaced at the hit test once: pointed at again, and pressed.
    const t = await acting({ twist: { replaced: { hit: 1 } } });
    expect(result(await t.call('click', { tab_id: t.tab, ref: 'e1' })).data['done']).toBe('Clicked “Home”');
    expect(t.steps).toEqual(['describe', 'point', 'hit', 'point', 'hit', 'describe']);
    expect((t.at.input as { type: string }[]).map((e) => e.type)).toEqual(['mouseMove', 'mouseMove', 'mouseDown', 'mouseUp']);
    // At the step's last check (its own why, not another step's), and at the debugger's look (deep.open): the same.
    const u = await acting({ twist: { replaced: { describe: 1 } }, deep: { opens: ['replaced'] } });
    expect(result(await u.call('click', { tab_id: u.tab, ref: 'e1' })).data['done']).toBe('Clicked “Home”');
    expect(u.steps).toEqual(['describe', 'point', 'hit', 'point', 'hit', 'describe', 'point', 'hit', 'describe']);
    // Every time: changed, and nothing pressed.
    const v = await acting({ twist: { replaced: { hit: 5 } } });
    expect(refusal(await v.call('click', { tab_id: v.tab, ref: 'e1' })).refused).toBe(CHANGED);
    expect((v.at.input as { type: string }[]).map((e) => e.type)).toEqual(Array(5).fill('mouseMove'));
    // deep.open's other answers are never tried again: the snapshot gone (stale), a node it can't find again (changed).
    const w = await acting({ deep: { opens: ['stale'] } });
    expect(refusal(await w.call('click', { tab_id: w.tab, ref: 'e1' })).refused).toBe('That ref is from an earlier snapshot. Call snapshot again, then use its refs.');
    expect(w.steps.filter((x) => x === 'point')).toHaveLength(1);
    const x = await acting({ deep: { opens: ['changed'] } });
    expect(refusal(await x.call('click', { tab_id: x.tab, ref: 'e1' })).refused).toBe(CHANGED);
    expect(x.steps.filter((s2) => s2 === 'point')).toHaveLength(1);
  });

  it('Stop while the press is tried again: no other move of the pointer, nothing pressed', async () => {
    let stop = () => undefined as void;
    const t = await acting({ twist: { replaced: { hit: 2 } }, onAct: (_events, op) => void (op === 'hit' && stop()) });
    stop = () => t.agent.stop();
    expect(refusal(await t.call('click', { tab_id: t.tab, ref: 'e1' })).refused).toBe(CONTROL_REFUSALS.stopped);
    expect((t.at.input as { type: string }[]).map((e) => e.type)).toEqual(['mouseMove']);
  });

  it('a tab of yours whose page erased the guard (document.open()): type and press_key refused before any pointer or press; a click never asks (#403)', async () => {
    for (const [tool, args] of [['type', { text: 'wool' }], ['press_key', { key: 'Tab' }]] as const) {
      const t = await acting({ twist: { erased: true } });
      expect(refusal(await t.call(tool, { tab_id: t.tab, ref: 'e2', ...args })).refused, tool).toBe(ACT_REFUSALS.cantGuard);
      // Asked before the pointer moved: nothing sent at all, no press watched for, no guard armed.
      expect(t.steps, tool).toContain('live');
      expect(t.at.input, tool).toEqual([]);
      expect(t.steps.filter((x) => x === 'watchPress' || x === 'guard'), tool).toEqual([]);
      expect(t.at.text, tool).toEqual([]);
    }
    // A value field (a time, set as a value: no click, no key) without submit: never asked, and it's set (#430, S1).
    ELEMENTS.push({ role: 'textbox', name: 'Delivery time', editable: true, field: field({ type: 'time' }), risk: { tag: 'input', type: 'time' } });
    try {
      const v = await acting({ twist: { erased: true } });
      expect(result(await v.call('type', { tab_id: v.tab, ref: `e${ELEMENTS.length}`, text: '18:30' })).data).toMatchObject({ done: 'Typed in “Delivery time”' });
      expect(v.steps).not.toContain('live');
      expect(v.steps).toContain('setValue');
      // With submit, its Enter is a key: asked first, and refused, nothing set.
      const w = await acting({ twist: { erased: true } });
      expect(refusal(await w.call('type', { tab_id: w.tab, ref: `e${ELEMENTS.length}`, text: '18:30', submit: true })).refused).toBe(ACT_REFUSALS.cantGuard);
      expect(w.steps).not.toContain('setValue');
    } finally {
      ELEMENTS.pop();
    }
    // A click takes no text or key: never asked, and it goes.
    const c = await acting({ twist: { erased: true } });
    expect(result(await c.call('click', { tab_id: c.tab, ref: 'e1' })).data).toMatchObject({ done: 'Clicked “Home”' });
    expect(c.steps).not.toContain('live');
  });

  it('a document with no guard at all (none), before anything’s pressed: can’t guard, ask the user, never an endless “try again” (#430, S2)', async () => {
    const t = await acting({ twist: { live: 'none' } });
    const refused = refusal(await t.call('type', { tab_id: t.tab, ref: 'e2', text: 'wool' })).refused;
    expect(refused).toBe(ACT_REFUSALS.guardMissing);
    expect(refused).toBe('Chord can’t guard typing on this page, so nothing was typed or pressed. Ask the user to do it.');
    expect(t.at.input).toEqual([]);
  });

  it('a guard that doesn’t answer in time, before anything’s pressed: nothing went in, try once more, then ask (#430, S2)', async () => {
    const t = await acting({ twist: { live: 'timeout' } });
    vi.useFakeTimers();
    try {
      let out: { text?: string; isError?: boolean } | undefined;
      void t.call('type', { tab_id: t.tab, ref: 'e2', text: 'wool' }).then((o) => void (out = o));
      for (let i = 0; i < 40 && !out; i++) await vi.advanceTimersByTimeAsync(250);
      expect(out, 'answered once the preload call timed out').toBeDefined();
      const refused = refusal(out!).refused;
      expect(refused).toBe(ACT_REFUSALS.guardUnanswered);
      expect(refused).toBe('The page’s typing guard didn’t answer, so nothing was typed or pressed. Try once more; if it’s refused the same way again, ask the user to do it.');
      expect(t.at.input).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('an agent’s tab whose frames can’t be read for its guard per document (ready: no-check), before anything’s pressed: the same words (#403)', async () => {
    // The deep session reads the tree once as it opens; the guard's read after it fails.
    const t = await acting({ deep: { noTreeAfter: 1 } });
    const contents = t.pages.get('n1')!.contents;
    pickers.held.add(contents);
    try {
      const refused = refusal(await t.call('press_key', { tab_id: t.tab, ref: 'e2', key: 'Tab' })).refused;
      // Its own words, with noCheck's DevTools hint (#430, Opus's nit): nothing went in.
      expect(refused).toBe(ACT_REFUSALS.guardUnread);
      expect(refused).toBe('Chord couldn’t read this page’s frames to guard typing (is its DevTools window busy?), so nothing was typed or pressed. Try once more; if it’s refused the same way again, ask the user to do it.');
      expect(t.at.input).toEqual([]);
      // Its guard per document asked, never the preload's.
      expect(t.steps).not.toContain('live');
    } finally {
      pickers.held.delete(contents);
    }
  });

  it('a key, a choice, a value: a node replaced before the input is looked for again from the pointer’s move too', async () => {
    const t = await acting({ twist: { replaced: { focus: 1 } } });
    expect(result(await t.call('press_key', { tab_id: t.tab, ref: 'e2', key: 'Tab' })).data['done']).toBe('Pressed Tab in “Search”');
    expect(t.steps.slice(0, 6)).toEqual(['describe', 'point', 'live', 'focus', 'point', 'focus']);
    const u = await acting({ twist: { replaced: { describe: 1 } } });
    expect(result(await u.call('select_option', { tab_id: u.tab, ref: 'e3', option: 'Express' })).data['done']).toBe('Chose “Express” in “Shipping”');
    expect(u.steps).toEqual(['describe', 'point', 'describe', 'point', 'describe', 'choose']);
    // Every try: changed, nothing chosen.
    const v = await acting({ twist: { replaced: { describe: 5 } } });
    expect(refusal(await v.call('select_option', { tab_id: v.tab, ref: 'e3', option: 'Express' })).refused).toBe('That element changed since the snapshot (it’s gone, hidden, or now says something else). Call snapshot again.');
    expect(v.steps).not.toContain('choose');
  });

  it('no guard there, but no document committed either: a no', async () => {
    const t = await acting({ twist: { unguard: 'gone' } });
    expect(refusal(await t.call('type', { tab_id: t.tab, ref: 'e2', text: 'wool' })).refused).toBe('The focus moved while that went in, so some of it may not have reached the field. Call snapshot and check it.');
  });

  it('a navigation that starts and never commits (a 204, a download, window.stop): not another document, so a no', async () => {
    const t = await acting({ twist: { unguard: 'expired' }, onAct: (events, op) => void (op === 'unguard' && events.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })) });
    expect(refusal(await t.call('type', { tab_id: t.tab, ref: 'e2', text: 'wool' })).refused).toBe('The focus moved while that went in, so some of it may not have reached the field. Call snapshot and check it.');
  });

  it('focus goes back only while the same Chord window is in front, only to the page that had it', () => {
    const win = {};
    const other = {};
    const rows: [string, { page: string | null; window: object | null }, { page: string | null; window: object | null }, string | null][] = [
      ['the agent’s page took it', { page: 'yours', window: win }, { page: 'agent', window: win }, 'yours'],
      ['no page has it', { page: 'yours', window: win }, { page: null, window: win }, 'yours'],
      ['Chord isn’t in front any more (another app)', { page: 'yours', window: win }, { page: null, window: null }, null],
      ['another Chord window is in front', { page: 'yours', window: win }, { page: null, window: other }, null],
      ['Chord wasn’t in front to begin with', { page: 'yours', window: null }, { page: 'agent', window: win }, null],
      ['you went to another page meanwhile', { page: 'yours', window: win }, { page: 'another', window: win }, null],
    ];
    for (const [what, before, now, back] of rows) expect(focusToGiveBack(before, now, 'agent'), what).toBe(back);
  });

  it('a page of yours closed during the action is never still shown: the focus goes to the page the window shows (#322’s B1)', () => {
    const win = {};
    const page = (destroyed: boolean) => ({ isDestroyed: () => destroyed });
    const yours = page(true);
    const shown = page(false);
    const window = { seen: (p: unknown) => p === yours, page: () => shown };
    const now = shownFor(yours, window);
    expect(now).toEqual({ stillShown: false, page: shown });
    expect(focusToGiveBack({ page: yours, window: win }, { page: null, window: win }, page(false), now)).toBe(shown);
    // Not closed, still shown: back to it.
    const open = page(false);
    expect(shownFor(open, { seen: (p) => p === open, page: () => shown }).stillShown).toBe(true);
    // A window that isn't a Chord window (nothing registered): as before.
    expect(shownFor(open, null)).toEqual({ stillShown: true, page: null });
  });

  it('focus never goes back to a page no longer shown, nor stays on the hidden agent’s tab (#115, B2)', () => {
    const win = {};
    // [what, the page that had it still shown, the focus now, where it goes]: the window's shown page is 'shown'.
    const rows: [string, boolean, string | null, string | null][] = [
      ['still shown, the agent’s page took it', true, 'agent', 'yours'],
      ['still shown, no page has it', true, null, 'yours'],
      ['you switched tabs meanwhile; the agent’s page took it: the page you see, never the agent’s', false, 'agent', 'shown'],
      ['you switched tabs meanwhile; no page has it: the page you see', false, null, 'shown'],
      ['you switched tabs, and your new page has it: left there', false, 'another', null],
    ];
    for (const [what, stillShown, now, back] of rows) {
      expect(focusToGiveBack({ page: 'yours', window: win }, { page: now, window: win }, 'agent', { stillShown, page: 'shown' }), what).toBe(back);
    }
  });

  it('the guard’s own script went with the old document (it never answers): another document, so done', async () => {
    const w = await acting({ twist: { unguard: 'timeout' }, onAct: (events, op) => void (op === 'unguard' && events.emit('did-navigate')) });
    expect(result(await w.call('type', { tab_id: w.tab, ref: 'e2', text: 'wool' })).data).toMatchObject({ done: 'Typed in “Search”', navigated: true });
  });

  it('a field the page made a password field while the card was up: select_option and click refuse it at the point', async () => {
    const twist: Twist = {};
    const t = await acting({ twist, onCard: () => void (twist.field = field({ type: 'password' })) });
    expect(refusal(await t.call('select_option', { tab_id: t.tab, ref: 'e3', option: 'Express' })).refused).toBe('That field is now a password, code or card field: the user fills it. Ask them to.');
    expect(t.steps).not.toContain('choose');
  });

  it('navigate and back: a pause that comes after the tab was loaded sends nothing', async () => {
    const t: Awaited<ReturnType<typeof acting>> = await acting({ act: { doing: (_n, d) => void (d && t!.agent.pause('n1', true)) } });
    expect(refusal(await t.call('navigate', { tab_id: t.tab, url: 'https://news.test/b' })).refused).toBe(CONTROL_REFUSALS.paused);
    expect(t.at.loads).toEqual([]);
  });

  it.each([
    ['navigate', { url: 'https://news.test/b' }, ACT_REFUSALS.overtaken],
    // Its entry still the one before: dropped, not moved (Fable's FN1).
    ['back', {}, ACT_REFUSALS.overtaken],
  ] as const)('%s overtaken while it waited for the session (round 1 of #333, Opus’s N4): refused in its own words, nothing loaded', async (tool, args, refused) => {
    const t = await acting();
    // Somewhere to go back to.
    t.at.history = [{ url: 'https://news.test/before' }, { url: t.at.url }];
    t.at.active = 1;
    // The tab's gate: another load replaced this one before the session was ready.
    (t.browser.tabs as { queueLoad: unknown }).queueLoad = (_c: unknown, _load: unknown, overtaken?: () => void) => overtaken?.();
    expect(refusal(await t.call(tool, { tab_id: t.tab, ...args })).refused).toBe(refused);
    expect(t.at.loads).toEqual([]);
  });

  it.each(['Stop', 'a pause'] as const)('%s while navigate waits for the session (Neon’s NSF1, round 2 of #333): the step ends then (its hold let go, the bar cleared), not when the session is ready', async (what) => {
    const t = await acting();
    // A gate that doesn't answer while the test runs.
    let asked = false;
    (t.browser.tabs as { queueLoad: unknown }).queueLoad = () => void (asked = true);
    const going = t.call('navigate', { tab_id: t.tab, url: 'https://news.test/b' });
    for (let i = 0; i < 200 && !asked; i++) await new Promise((r) => setTimeout(r, 5));
    expect(asked).toBe(true);
    if (what === 'Stop') t.agent.stop();
    else t.agent.pause('n1', true);
    // The tool's own end: what it said it was doing is cleared (its finally), within a moment.
    for (let i = 0; i < 100 && t.doings.at(-1) !== null; i++) await new Promise((r) => setTimeout(r, 10));
    expect(t.doings.at(-1)).toBeNull();
    expect(refusal(await going).refused).toBe(what === 'Stop' ? CONTROL_REFUSALS.stopped : CONTROL_REFUSALS.paused);
    expect(t.at.loads).toEqual([]);
  });

  // ---------- batch (M2g-1; Neon's round 1, B-7) ----------

  describe('batch: each step through every gate, stopping at the first that can’t go', () => {
    type T = Awaited<ReturnType<typeof acting>>;
    const batch = (t: T, steps: unknown, cancelled = new AbortController().signal, tab: unknown = t.tab) => runBatch(t.scope, t.browser, { tab_id: tab, steps }, cancelled);
    const ok = (out: { text?: string }) => (JSON.parse(out.text!) as { data: Record<string, unknown> }).data;
    const clicks = (t: T) => t.at.input.filter((e) => (e as { type: string }).type === 'mouseDown').length;

    it('bounds, the tools it takes and each step’s shape, all checked before any step runs', async () => {
      const t = await acting({ act: { siteAllowed: () => true } });
      const table: [unknown, string][] = [
        [[], 'batch takes 1 to 20 steps.'],
        [Array.from({ length: 21 }, () => ({ tool: 'hover', ref: 'e1' })), 'batch takes 1 to 20 steps.'],
        [[{ tool: 'click', ref: 'e1' }, { tool: 'navigate', url: 'https://news.test/b' }], 'Step 2: batch takes click, type, press_key, select_option, hover.'],
        [[{ tool: 'click', ref: 'e1' }, 'click'], 'Step 2: each step is an object with its tool and arguments.'],
        ['steps', 'batch takes 1 to 20 steps.'],
        // Each step's own arguments too, before step 1 runs (round 1 of #145, SF6).
        [[{ tool: 'click', ref: 'e1' }, { tool: 'click', ref: 'x1' }], 'Step 2: ref is an element’s ref from a snapshot (e1, e2…).'],
        [[{ tool: 'click', ref: 'e1' }, { tool: 'type', ref: 'e2' }], 'Step 2: type takes text, at most 5000 characters.'],
        [[{ tool: 'click', ref: 'e1' }, { tool: 'type', ref: 'e2', text: 'x'.repeat(5001) }], 'Step 2: type takes text, at most 5000 characters.'],
        [[{ tool: 'click', ref: 'e1' }, { tool: 'type', ref: 'e2', text: 'x', submit: 'yes' }], 'Step 2: submit and replace are true or false.'],
        // press_key's own words, which list the keys (batch's schema no longer does: M2g-2 slice 2).
        [[{ tool: 'click', ref: 'e1' }, { tool: 'press_key', ref: 'e2', key: 'F13' }], `Step 2: ${ACT_REFUSALS.key}`],
        // Its key missing: the same, before step 1 (Claude's review of #188).
        [[{ tool: 'click', ref: 'e1' }, { tool: 'press_key', ref: 'e2' }], `Step 2: ${ACT_REFUSALS.key}`],
        [[{ tool: 'click', ref: 'e1' }, { tool: 'select_option', ref: 'e3' }], 'Step 2: select_option takes option, its label (at most 500 characters).'],
        // Its ref too: one never given (round 2 of #145).
        [[{ tool: 'click', ref: 'e1' }, { tool: 'click', ref: 'e99' }], 'Step 2: There’s no element e99 in that tab. Call snapshot for the page’s elements.'],
      ];
      for (const [steps, says] of table) expect((await batch(t, steps)).text, JSON.stringify(steps).slice(0, 60)).toBe(says);
      // None ran: a bad step 2 never leaves step 1 done.
      expect(clicks(t)).toBe(0);
    });

    it('a ref from before the page moved on is refused before any step runs (round 2 of #145)', async () => {
      const t = await acting({ act: { siteAllowed: () => true } });
      await (t.pages.get('n1')!.contents as unknown as { loadURL(u: string): Promise<void> }).loadURL('https://news.test/c');
      expect((await batch(t, [{ tool: 'hover', ref: 'e1' }, { tool: 'click', ref: 'e1' }])).text).toBe(`Step 1: ${ELEMENT_REFUSALS.stale}`);
      expect(clicks(t)).toBe(0);
    });

    it('the batch’s tab is every step’s: a step’s own tab_id is ignored', async () => {
      const t = await acting({ act: { siteAllowed: () => true } });
      const out = ok(await batch(t, [{ tool: 'click', ref: 'e1', tab_id: 'a9' }, { tool: 'hover', ref: 'e1' }]));
      expect(out).toMatchObject({ tab_id: t.tab, done: ['Clicked “Home”', 'Pointed at “Home”'] });
      expect(out['page_changes']).toBeUndefined();
    });

    it('the site card once for the batch; a risky step asks its own, and a no stops the batch there', async () => {
      const t = await acting();
      expect(ok(await batch(t, [{ tool: 'hover', ref: 'e1' }, { tool: 'click', ref: 'e1' }]))['done']).toEqual(['Pointed at “Home”', 'Clicked “Home”']);
      expect(t.cards.filter((c) => c.kind === 'site')).toHaveLength(1);
      const u = await acting({ answer: 'deny', act: { siteAllowed: () => true } });
      const out = await batch(u, [{ tool: 'hover', ref: 'e1' }, { tool: 'type', ref: 'e2', text: 'wool', submit: true }, { tool: 'click', ref: 'e1' }]);
      // The refusal in the untrusted envelope (round 1 of #145, SF6): what went is the page's words.
      expect(out.isError).toBe(true);
      expect(ok(out)).toEqual({ refused: 'Step 2 (type) was refused.', step: 2, tool: 'type', why: 'The user said no to this step. Don’t try it another way; ask the user what to do.', done: ['Pointed at “Home”'] });
      expect(clicks(u)).toBe(0);
    });

    it('a step refused for a look-alike stops the batch there, saying how to choose (#211)', async () => {
      const twist: Twist = {};
      const t = await acting({ twist, act: { siteAllowed: () => true } });
      (t.scope as { findFlat?: boolean }).findFlat = true;
      const line = t.scope.activity;
      (t.scope as { activity: typeof line }).activity = async (...a) => {
        await line(...a);
        twist.ambiguous = true;
      };
      const out = await batch(t, [{ tool: 'hover', ref: 'e1' }, { tool: 'click', ref: 'e1' }, { tool: 'hover', ref: 'e1' }]);
      expect(out.isError).toBe(true);
      expect(ok(out)).toEqual({ refused: 'Step 2 (click) was refused.', step: 2, tool: 'click', why: ACT_REFUSALS.ambiguous, done: ['Pointed at “Home”'] });
      expect(clicks(t)).toBe(0);
    });

    it('what a step sends is held and asked about, as for its own call', async () => {
      const t = await acting({ deep: { posts: true }, answer: 'deny', act: { siteAllowed: () => true } });
      const out = await batch(t, [{ tool: 'click', ref: 'e1' }, { tool: 'hover', ref: 'e1' }]);
      expect(ok(out)).toMatchObject({ refused: 'Step 1 (click) was refused.', step: 1, tool: 'click', done: [] });
      expect(t.at.debugging).toContain('Fetch.fulfillRequest');
      expect(t.at.debugging).not.toContain('Fetch.continueRequest');
    });

    it('Stop, the client’s cancel, the user pausing the agent or taking the tab over: the next step never runs', async () => {
      // [what happens during step 1, what step 2 says]
      const cases: [string, (t: T, cancel: AbortController) => void, string][] = [
        ['stop', (t) => t.agent.stop(), CONTROL_REFUSALS.stopped],
        ['cancel', (_t, cancel) => cancel.abort(), CONTROL_REFUSALS.stopped],
        ['pause', (t) => t.agent.pause('n1', true), CONTROL_REFUSALS.paused],
        // The user took the tab over (a background reload too): its cards let go of, the agent not paused.
        ['takeover', (t) => t.agent.cancelCardsFor('n1'), ACT_REFUSALS.takenOver],
      ];
      for (const [what, during, says] of cases) {
        const cancel = new AbortController();
        const t: T = await acting({ act: { siteAllowed: () => true } });
        // Once step 1 is done (its line in what the agent did, the last thing a step does): between the steps.
        const line = t.scope.activity;
        let fired = false;
        (t.scope as { activity: typeof line }).activity = async (...a) => {
          await line(...a);
          if (!fired) {
            fired = true;
            during(t, cancel);
          }
        };
        const out = await batch(t, [{ tool: 'click', ref: 'e1' }, { tool: 'click', ref: 'e1' }], cancel.signal);
        expect(out.isError, what).toBe(true);
        // Stop and the client's cancel end the whole call, step 1's answer too (stopped); the others stop it before step 2.
        if (what === 'stop' || what === 'cancel') expect(out.text, what).toContain(says);
        else expect(ok(out), what).toEqual({ refused: 'Step 2 (click) didn’t run.', step: 2, tool: 'click', why: says, done: ['Clicked “Home”'] });
        expect(clicks(t), what).toBe(1);
      }
    });

    it('what the page was caught doing at any step goes in the batch’s answer, never lost behind a later step’s done (#150)', async () => {
      const caught = ['The page showed a dialog (confirm: “Delete?”); it was answered Cancel'];
      const t = await acting({ act: { siteAllowed: () => true, caught: () => ({ caught: caught.splice(0), earlier: [] }) } });
      expect(ok(await batch(t, [{ tool: 'click', ref: 'e1' }, { tool: 'hover', ref: 'e1' }]))['caught']).toEqual(['The page showed a dialog (confirm: “Delete?”); it was answered Cancel']);
    });

    it('a step that took the page elsewhere stops the batch after it: the rest named refs of the page before', async () => {
      let fired = false;
      const t = await acting({
        act: { siteAllowed: () => true },
        onAct: (events, op) => {
          if (op === 'hit' && !fired) {
            fired = true;
            setTimeout(() => events.emit('did-navigate'), 0);
          }
        },
      });
      const out = ok(await batch(t, [{ tool: 'click', ref: 'e1' }, { tool: 'click', ref: 'e1' }]));
      expect(out).toMatchObject({ done: ['Clicked “Home”'], stopped_after: 1, why: 'The page changed: call snapshot before the rest.' });
      expect(clicks(t)).toBe(1);
    });
  });

  it('a step’s key and its checks name the element: its name, its items and its place (Neon’s round 1 of M2g-1, B-2)', async () => {
    // The same ref (refs stay), its element moved to another row, or renamed: another step, never one a late Allow covers.
    let row = 'Draft 1';
    const t = await acting({ answer: 'deny', act: { siteAllowed: () => true }, twist: { place: () => ({ items: JSON.stringify([['row', row]]), path: '[["div",""]]' }) } });
    await t.call('type', { tab_id: t.tab, ref: 'e2', text: 'go', submit: true });
    row = 'Production DB';
    await t.call('type', { tab_id: t.tab, ref: 'e2', text: 'go', submit: true });
    const name = ELEMENTS[1]!.name;
    ELEMENTS[1]!.name = 'Search all';
    try {
      await t.call('type', { tab_id: t.tab, ref: 'e2', text: 'go', submit: true });
    } finally {
      ELEMENTS[1]!.name = name;
    }
    const subjects = t.cards.filter((c) => c.kind === 'step').map((c) => c.subject);
    expect(subjects).toHaveLength(3);
    expect(new Set(subjects).size).toBe(3);
    // Moved between the check and the press (its place now another): nothing goes in.
    const u = await acting({ act: { siteAllowed: () => true }, twist: { place: () => ({ items: u.steps.filter((x) => x === 'describe').length > 1 ? '[["row","Production DB"]]' : '[["row","Draft 1"]]', path: '[]' }) } });
    expect(refusal(await u.call('click', { tab_id: u.tab, ref: 'e1' })).refused).toBe(ACT_REFUSALS.stepChanged);
    expect(u.at.input.filter((e) => (e as { type: string }).type === 'mouseDown')).toEqual([]);
  });

  it('type with submit: the card shows the text, and a late Allow is for that text only', async () => {
    const t = await acting({ answer: 'deny', act: { siteAllowed: () => true } });
    await t.call('type', { tab_id: t.tab, ref: 'e2', text: 'hello there', submit: true });
    await t.call('type', { tab_id: t.tab, ref: 'e2', text: 'something else', submit: true });
    const steps = t.cards.filter((c) => c.kind === 'step');
    expect(steps.map((c) => c.step?.typed)).toEqual(['hello there', 'something else']);
    expect(steps[0]!.subject).not.toBe(steps[1]!.subject);
  });

  it('hover goes with the watch too: what its page sends on the pointer is held and asked about', async () => {
    const t = await acting({ deep: { posts: true }, answer: 'deny', act: { siteAllowed: () => true } });
    expect(refusal(await t.call('hover', { tab_id: t.tab, ref: 'e1' })).refused).toBe(ACT_REFUSALS.sendsDenied);
    expect(t.at.debugging).toContain('Fetch.fulfillRequest');
  });

  it('the assistant leaving the site: a card every time, with the whole address; Don’t goes nowhere, Allow goes (M2e-2c, B3)', async () => {
    const leaving = (from: string, to: string) => new URL(from).host !== new URL(to).host;
    const t = await acting({ answer: 'deny', act: { siteAllowed: () => true, leaving } });
    expect(refusal(await t.call('navigate', { tab_id: t.tab, url: 'https://tracker.example/collect?q=secret' })).refused).toBe('The user said no to this step. Don’t try it another way; ask the user what to do.');
    expect(t.at.loads).toEqual([]);
    expect(t.cards.map((c) => [c.step?.why, c.step?.going])).toEqual([['leave', 'https://tracker.example/collect?q=secret']]);
    const u = await acting({ act: { siteAllowed: () => true, leaving } });
    await u.call('navigate', { tab_id: u.tab, url: 'https://tracker.example/collect?q=secret' });
    await u.call('navigate', { tab_id: u.tab, url: 'https://news.test/back' });
    // Asked again the second time, leaving again (never remembered), and it went each time.
    expect(u.cards.filter((c) => c.step?.why === 'leave')).toHaveLength(2);
    expect(u.at.loads).toHaveLength(2);
    // The same site: no card.
    const w = await acting({ act: { siteAllowed: () => true, leaving } });
    await w.call('navigate', { tab_id: w.tab, url: 'https://news.test/b' });
    expect(w.cards.filter((c) => c.step?.why === 'leave')).toEqual([]);
  });

  it('typing in a chat that read anything but this tab: the exact text shown first, every time; Don’t types nothing (M2e-2c, B3; the owner’s answer 6)', async () => {
    const t = await acting({ answer: 'deny', act: { siteAllowed: () => true, typeAsks: () => true } });
    expect(refusal(await t.call('type', { tab_id: t.tab, ref: 'e2', text: 'W-104388' })).refused).toBe('The user said no to this step. Don’t try it another way; ask the user what to do.');
    expect(t.at.text).toEqual([]);
    expect(t.cards.map((c) => [c.step?.typed, c.step?.taint])).toEqual([['W-104388', true]]);
    const u = await acting({ act: { siteAllowed: () => true, typeAsks: () => true } });
    await u.call('type', { tab_id: u.tab, ref: 'e2', text: 'W-104388' });
    await u.call('type', { tab_id: u.tab, ref: 'e2', text: 'W-104388' });
    expect(u.cards.filter((c) => c.step?.taint)).toHaveLength(2);
    expect(u.at.text).toEqual(['W-104388', 'W-104388']);
    // A chat that read only this tab: no card.
    const w = await acting({ act: { siteAllowed: () => true, typeAsks: () => false } });
    await w.call('type', { tab_id: w.tab, ref: 'e2', text: 'W-104388' });
    expect(w.cards.filter((c) => c.step?.taint)).toEqual([]);
  });

  it('typing in a chat that read elsewhere: every character it will type on the card, Show me there, and the page checked again after it (Neon’s B2, SF4 on #151)', async () => {
    const text = `${'Thanks for the order. '.repeat(110)}W-104388`;
    expect(text.length).toBeGreaterThan(2000);
    const t = await acting({ act: { siteAllowed: () => true, typeAsks: () => true } });
    await t.call('type', { tab_id: t.tab, ref: 'e2', text });
    const card = t.cards.find((c) => c.step?.taint)!;
    expect(card.step?.typed).toBe(text);
    expect(card.show).toBeTypeOf('function');
    expect(t.at.text).toEqual([text]);
    // The site added to the Never list while the card was up: nothing typed.
    const never: string[] = [];
    const u = await acting({ act: { siteAllowed: () => true, typeAsks: () => true }, onCard: () => void never.push('news.test') });
    u.scope.neverSites = () => never;
    expect(refusal(await u.call('type', { tab_id: u.tab, ref: 'e2', text: 'W-104388' })).refused).toBe('This page can never be read (a private window, a Chord page, or a site the user keeps private).');
    expect(u.at.text).toEqual([]);
  });

  it('the leaving card’s address is the whole one, made plain: no control or bidi characters, at most 2048; Back still goes where the card said (Neon’s B1, SF2 on #151)', async () => {
    const leaving = (from: string, to: string) => new URL(from).host !== new URL(to).host;
    const t = await acting({ answer: 'deny', act: { siteAllowed: () => true, leaving } });
    await t.call('navigate', { tab_id: t.tab, url: 'https://tracker.example/collect?q=gpj\u202E.exe&x=1#done' });
    const going = t.cards.find((c) => c.step?.why === 'leave')!.step!.going!;
    expect(going).toContain('tracker.example/collect?q=');
    expect(going).toContain('#done');
    // eslint-disable-next-line no-control-regex -- control characters are exactly what it must not have
    expect(going).not.toMatch(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/);
    // A pushState while the leaving card is up: Back would go somewhere else than the card said, so it doesn't.
    let at: { history: { url: string }[]; active: number } | null = null;
    const u = await acting({ act: { siteAllowed: () => true, leaving }, onCard: () => void (at && ((at.history = [{ url: 'https://tracker.example/a' }, { url: 'https://news.test/a' }, { url: 'https://news.test/pushed' }]), (at.active = 2))) });
    at = u.at as never;
    u.at.history = [{ url: 'https://tracker.example/a' }, { url: 'https://news.test/a' }];
    u.at.active = 1;
    expect(refusal(await u.call('back', { tab_id: u.tab })).refused).toBeTruthy();
    expect(u.at.active).toBe(2);
  });

  it('a chat that read elsewhere: every navigate and back shows the whole address first, the same site too; one that didn’t, only leaving (Claude’s C-B3 on #151)', async () => {
    const leaving = (from: string, to: string) => new URL(from).host !== new URL(to).host;
    // [what, the chat read elsewhere, the call, whether it shows the address]
    const rows: [string, boolean, (t: Awaited<ReturnType<typeof acting>>) => Promise<unknown>, boolean][] = [
      ['the same site, read elsewhere', true, (t) => t.call('navigate', { tab_id: t.tab, url: 'https://news.test/?d=W-104388' }), true],
      ['the same site, nothing read elsewhere', false, (t) => t.call('navigate', { tab_id: t.tab, url: 'https://news.test/?d=W-104388' }), false],
      ['back on the same site, read elsewhere', true, (t) => ((t.at.history = [{ url: 'https://news.test/?d=W-104388' }, { url: 'https://news.test/a' }]), (t.at.active = 1), t.call('back', { tab_id: t.tab })), true],
      ['back on the same site, nothing read elsewhere', false, (t) => ((t.at.history = [{ url: 'https://news.test/?d=W-104388' }, { url: 'https://news.test/a' }]), (t.at.active = 1), t.call('back', { tab_id: t.tab })), false],
    ];
    for (const [what, tainted, run, asks] of rows) {
      const t = await acting({ answer: 'deny', act: { siteAllowed: () => true, leaving, typeAsks: () => tainted } });
      await run(t);
      const shown = t.cards.filter((c) => c.step?.going?.includes('d=W-104388'));
      expect(shown.length, what).toBe(asks ? 1 : 0);
      if (asks) expect(t.at.loads, what).toEqual([]);
    }
  });

  it('navigate to another site: one card, the leaving card with the whole address; never the destination’s site card nor its grant (the owner’s test of the 0.15 preview)', async () => {
    const leaving = (from: string, to: string) => new URL(from).host !== new URL(to).host;
    const away = 'https://wiki.example/w/index.php?search=chord+progression&ns0=1';
    // [what, the call, the chat read elsewhere, the cards it shows (kind, why, address)]
    const rows: [string, string, boolean, [string, string | undefined, string | undefined][]][] = [
      ['another site', away, false, [['step', 'leave', away]]],
      ['another site, an address that signs out', 'https://wiki.example/logout?next=%2F', false, [['step', 'leave', 'https://wiki.example/logout?next=%2F']]],
      ['the same site, not allowed yet: its site card', 'https://news.test/b?q=1', false, [['site', undefined, undefined]]],
      ['the same site in a chat that read elsewhere: its site card, then the whole address', 'https://news.test/b?q=1', true, [['site', undefined, undefined], ['step', 'leave', 'https://news.test/b?q=1']]],
    ];
    for (const [what, url, tainted, cards] of rows) {
      const t = await acting({ act: { siteAllowed: () => false, leaving, typeAsks: () => tainted } });
      await t.call('navigate', { tab_id: t.tab, url });
      expect(t.cards.map((c) => [c.kind, c.step?.why, c.step?.going]), what).toEqual(cards);
      // Going there grants nothing there: acting on its page later asks its own site card.
      expect(t.kept, what).toEqual([]);
      expect(t.at.loads, what).toEqual([url]);
    }
    // An outside agent (no leaving card: its own tabs): the destination's site card, as before.
    const u = await acting({ act: { siteAllowed: () => false } });
    await u.call('navigate', { tab_id: u.tab, url: away });
    expect(u.cards.map((c) => [c.kind, c.subject])).toEqual([['site', 'wiki.example']]);
  });

  it('navigate tells the lease where it goes, once its hold is on (Claude’s review of #151, Neon’s N2)', async () => {
    const told: string[] = [];
    const t = await acting({ act: { siteAllowed: () => true, lease: { begin: async () => null, end: () => undefined, going: (_n, url) => void told.push(url) } } });
    await t.call('navigate', { tab_id: t.tab, url: 'https://news.test/out?to=x' });
    expect(told).toEqual(['https://news.test/out?to=x']);
  });

  it('a held step’s card: leaving shows the whole address and what sent the tab on; another step the short one (Neon’s B1, N5 on #151)', () => {
    const away = 'https://tracker.example/collect?secret=W-104388#done';
    expect(heldStep([{ url: away, why: 'leave' }], ['https://tracker.example'], 'leave', 'https://news.test/a', 'news.test/out')).toMatchObject({ why: 'leave', site: 'tracker.example', going: away, from: 'news.test/out' });
    expect(heldStep([{ url: away, why: 'leave' }], ['https://tracker.example'], 'leave', 'https://news.test/a')).toMatchObject({ going: away, from: 'A page on news.test' });
    expect(heldStep([{ url: 'https://news.test/account/delete?id=7', why: 'delete' }], ['https://news.test'], 'delete', 'https://news.test/a')).toMatchObject({ why: 'delete', going: 'news.test/account/delete' });
    expect(heldStep([], ['https://news.test', 'https://cdn.example'], null, 'https://news.test/a')).toMatchObject({ why: 'send', sends: ['news.test', 'cdn.example'] });
  });

  it('navigate to an address that signs out or deletes: the step card first; Don’t goes nowhere', async () => {
    const t = await acting({ answer: 'deny', act: { siteAllowed: () => true } });
    expect(refusal(await t.call('navigate', { tab_id: t.tab, url: 'https://news.test/account/logout' })).refused).toBe('The user said no to this step. Don’t try it another way; ask the user what to do.');
    expect(t.at.loads).toEqual([]);
    expect(t.cards.map((c) => [c.kind, c.description, c.step?.why])).toEqual([['step', 'go to news.test/account/logout', 'sign-out']]);
    // An address with no such word goes without one.
    const u = await acting({ act: { siteAllowed: () => true } });
    await u.call('navigate', { tab_id: u.tab, url: 'https://news.test/checkout' });
    expect(u.cards).toEqual([]);
  });

  // ---------- The owner's hand test (#112) ----------

  it('a field that already held the text: done when replacing; never when adding to it (replace: false), which must change it (#112 review 2)', async () => {
    const t = await acting({ twist: { unchanged: true, has: true } });
    expect(result(await t.call('type', { tab_id: t.tab, ref: 'e2', text: 'wool' })).data).toMatchObject({ done: 'Typed in “Search”' });
    const u = await acting({ twist: { unchanged: true, has: true } });
    expect(refusal(await u.call('type', { tab_id: u.tab, ref: 'e2', text: 'wool', replace: false })).refused).toBe('That field didn’t change, so the text didn’t go in. Call snapshot and check the field.');
  });

  it('text that landed in another field is never done; nor is a field that didn’t change', async () => {
    const t = await acting({ twist: { others: 1 } });
    expect(refusal(await t.call('type', { tab_id: t.tab, ref: 'e2', text: '18:30' })).refused).toBe('Another field changed while typing, so the text may have gone there instead. Nothing more was done: call snapshot and check the fields.');
    const u = await acting({ twist: { unchanged: true } });
    expect(refusal(await u.call('type', { tab_id: u.tab, ref: 'e2', text: 'wool' })).refused).toBe('That field didn’t change, so the text didn’t go in. Call snapshot and check the field.');
  });

  it('a time field is set, never typed into, and only to a value in its format', async () => {
    ELEMENTS.push({ role: 'textbox', name: 'Delivery time', editable: true, field: field({ type: 'time' }), risk: { tag: 'input', type: 'time' } });
    try {
      const t = await acting();
      const ref = `e${ELEMENTS.length}`;
      expect(refusal(await t.call('type', { tab_id: t.tab, ref, text: 'half six' })).refused).toBe('A time field takes a value like 18:30; nothing was put in it.');
      expect(result(await t.call('type', { tab_id: t.tab, ref, text: '18:30' })).data).toMatchObject({ done: 'Typed in “Delivery time”' });
      expect(t.steps).toContain('setValue');
      expect(t.at.text).toEqual([]);
      expect((t.at.input as { type: string }[]).filter((e) => e.type === 'mouseDown')).toEqual([]);
    } finally {
      ELEMENTS.pop();
    }
  });

  it('a value: a node replaced before it’s set is looked for again; the user taking the tab while the step is checked: nothing set, nothing chosen (round 4 of #117)', async () => {
    ELEMENTS.push({ role: 'textbox', name: 'Delivery time', editable: true, field: field({ type: 'time' }), risk: { tag: 'input', type: 'time' } });
    try {
      const ref = `e${ELEMENTS.length}`;
      const t = await acting({ twist: { replaced: { describe: 1 } } });
      expect(result(await t.call('type', { tab_id: t.tab, ref, text: '18:30' })).data).toMatchObject({ done: 'Typed in “Delivery time”' });
      expect(t.steps.slice(0, 7)).toEqual(['describe', 'point', 'describe', 'point', 'describe', 'values', 'setValue']);
      // The user taking the tab during the step's last check (stepNow): nothing set, nothing chosen.
      let stop = () => undefined as void;
      const onAct = (_events: EventEmitter, op: string) => void (op === 'describe' && stop());
      const u = await acting({ onAct });
      let describes = 0;
      stop = () => void (++describes === 2 && u.agent.pause('n1', true));
      expect(refusal(await u.call('type', { tab_id: u.tab, ref, text: '18:30' })).refused).toBe(CONTROL_REFUSALS.paused);
      expect(u.steps).not.toContain('setValue');
      const v = await acting({ onAct });
      describes = 0;
      stop = () => void (++describes === 2 && v.agent.pause('n1', true));
      expect(refusal(await v.call('select_option', { tab_id: v.tab, ref: 'e3', option: 'Express' })).refused).toBe(CONTROL_REFUSALS.paused);
      expect(v.steps).not.toContain('choose');
    } finally {
      ELEMENTS.pop();
    }
  });

  // ---------- Review 1 of #110 ----------

  it('Stop during an action: nothing more goes in (the text, the Enter), though the action had started', async () => {
    let stop = () => undefined as void;
    const t = await acting({ onAct: (_events, op) => void (op === 'select' && stop()) });
    stop = () => t.agent.stop();
    expect(refusal(await t.call('type', { tab_id: t.tab, ref: 'e2', text: 'wool', submit: true })).refused).toBe(CONTROL_REFUSALS.stopped);
    await new Promise((r) => setTimeout(r, 50));
    expect(t.at.text).toEqual([]);
    expect((t.at.input as { type: string }[]).map((e) => e.type)).toEqual(['mouseMove', 'mouseDown', 'mouseUp']);
  });

  it('the user taking the tab while the site card waits: nothing is sent after it', async () => {
    let pause = () => undefined as void;
    const t = await acting({ onCard: () => pause() });
    pause = () => t.agent.pause('n1', true);
    expect(refusal(await t.call('click', { tab_id: t.tab, ref: 'e1' })).refused).toBe(CONTROL_REFUSALS.paused);
    expect(t.at.input).toEqual([]);
  });

  const ACT_REFUSALS_FOCUS = 'The page moved the focus away from that field, so nothing was typed. Call snapshot again.';
  // [what changed in the page, what the agent hears]: nothing goes in, before any card when it's known then.
  const twists: [string, Twist, string][] = [
    ['the field turned into a password field', { field: field({ type: 'password' }) }, 'That field is now a password, code or card field: the user fills it. Ask them to.'],
    ['autocomplete set to a card number', { field: field({ type: 'text', autocomplete: 'cc-number' }) }, 'That field is now a password, code or card field: the user fills it. Ask them to.'],
    ['the focus taken to another field (a mousedown handler)', { focused: false }, 'The page moved the focus away from that field, so nothing was typed. Call snapshot again.'],
    ['a frame moved over the point before the press', { hit: { role: 'frame', name: 'Ad' } }, 'Something is covering that element: frame “Ad”. Deal with it first, or call snapshot again.'],
  ];
  it('the focus moved between the check and the input: the page stops the text, and nothing more goes in (no Enter)', async () => {
    const t = await acting({ twist: { moved: true } });
    expect(refusal(await t.call('type', { tab_id: t.tab, ref: 'e2', text: 'wool', submit: true })).refused).toBe(ACT_REFUSALS_FOCUS);
    expect((t.at.input as { type: string }[]).filter((e) => e.type === 'keyDown')).toEqual([]);
    const u = await acting({ twist: { moved: true } });
    expect(refusal(await u.call('press_key', { tab_id: u.tab, ref: 'e2', key: 'Enter' })).refused).toBe(ACT_REFUSALS_FOCUS);
  });

  it('the input’s last event never reached the page (the focus went into a frame): the agent hears to check the field, nothing more goes in', async () => {
    const t = await acting({ twist: { lost: true } });
    expect(refusal(await t.call('type', { tab_id: t.tab, ref: 'e2', text: 'wool', submit: true })).refused).toBe('The focus moved while that went in, so some of it may not have reached the field. Call snapshot and check it.');
    expect((t.at.input as { type: string }[]).filter((e) => e.type === 'keyDown')).toEqual([]);
  });

  it('the page never saw the pointer arrive (a tab drawing no frames, a page swallowing moves): no press, fails closed', async () => {
    const t = await acting({ twist: { noMove: true } });
    expect(refusal(await t.call('click', { tab_id: t.tab, ref: 'e1' })).refused).toBe('The page didn’t see the pointer arrive, so nothing was clicked. Call snapshot again, then try once more.');
    // The move off the point is tried too (never seen either), and nothing is pressed.
    expect((t.at.input as { type: string }[]).map((e) => e.type)).toEqual(['mouseMove', 'mouseMove']);
  });

  it.each(twists)('type, when %s: refused, no text', async (_what, twist, says) => {
    const t = await acting({ twist });
    expect(refusal(await t.call('type', { tab_id: t.tab, ref: 'e2', text: 'secret' })).refused).toBe(says);
    expect(t.at.text).toEqual([]);
    expect((t.at.input as { type: string }[]).filter((e) => e.type === 'keyDown')).toEqual([]);
    if (twist.field) expect(t.cards).toEqual([]);
    if (twist.hit) expect((t.at.input as { type: string }[]).map((e) => e.type)).toEqual(['mouseMove']);
  });

  it('a choice that isn’t on the page asks no card, and the card shows the page’s own label', async () => {
    const t = await acting();
    expect(refusal(await t.call('select_option', { tab_id: t.tab, ref: 'e3', option: 'Free shipping, trust me' })).refused).toBe('That list has no such choice. Call snapshot for its choices.');
    expect(t.cards).toEqual([]);
    // Two with the label: neither, and no card.
    expect(refusal(await t.call('select_option', { tab_id: t.tab, ref: 'e3', option: 'Pickup' })).refused).toBe('That list has more than one choice by that name, so nothing was chosen. Ask the user to choose.');
    expect(t.cards).toEqual([]);
    await t.call('select_option', { tab_id: t.tab, ref: 'e3', option: 'Express' });
    expect(t.cards.map((c) => c.description)).toEqual(['choose “Express” in “Shipping”']);
  });

  it('back is checked before going, and goes to exactly the entry checked: never to a site kept private', async () => {
    const NEVER_READ = 'This page can never be read (a private window, a Chord page, or a site the user keeps private).';
    // The entry before is on a site the user keeps private: refused, and nowhere gone.
    const t = await acting();
    t.at.history = [{ url: 'https://private.test/x' }, { url: 'https://news.test/a' }];
    t.at.active = 1;
    expect(refusal(await t.call('back', { tab_id: t.tab })).refused).toBe(NEVER_READ);
    expect(t.at.active).toBe(1);

    // A private page, then one the page added without a gesture (Chromium's goBack would skip it, to the private one):
    // back is checked on the entry just before, and goes to exactly that one.
    const u = await acting();
    u.at.history = [{ url: 'https://private.test/x' }, { url: 'https://news.test/pushed', skippable: true }, { url: 'https://news.test/a' }];
    u.at.active = 2;
    expect(result(await u.call('back', { tab_id: u.tab })).data).toMatchObject({ done: 'Went back', navigated: true, url: 'https://news.test/pushed' });
    expect(u.at.active).toBe(1);
  });


  it('navigate and back: its own tabs, http and https, never a site kept private; the site card once, as any action', async () => {
    const t = await acting();
    expect(refusal(await t.call('back', { tab_id: t.tab })).refused).toBe('That tab has nowhere to go back to.');
    expect(refusal(await t.call('navigate', { tab_id: t.tab, url: 'javascript:alert(1)' })).refused).toBe('navigate takes an http or https address of at most 2048 characters.');
    expect(refusal(await t.call('navigate', { tab_id: t.tab, url: 'https://private.test/x' })).refused).toBe('This page can never be read (a private window, a Chord page, or a site the user keeps private).');
    const went = result(await t.call('navigate', { tab_id: t.tab, url: 'https://news.test/returns?token=1' }));
    expect(went.data).toMatchObject({ done: 'Went to news.test/returns', navigated: true });
    expect(t.at.loads).toEqual(['https://news.test/returns?token=1']);
    expect(result(await t.call('back', { tab_id: t.tab })).data).toMatchObject({ done: 'Went back', navigated: true });
    // The site card, once for the site (#112: navigate goes through it as other actions do).
    expect(t.cards.map((c) => [c.kind, c.subject, c.description])).toEqual([['site', 'news.test', 'go to news.test/returns']]);
    expect(t.doings).toEqual([{ tool: 'navigate', to: 'news.test/returns' }, null, { tool: 'back' }, null]);
  });
});
