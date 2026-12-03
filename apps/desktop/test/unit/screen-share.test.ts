import { EventEmitter } from 'node:events';
import type { Command, TabNode } from '@chord/core';
import { emptyState, IDLE_LIVE, nodeOf, setNode } from '@chord/core';
import { SYSTEM_SHARE_SOURCE } from '@chord/ipc';
import type { DesktopCapturerSource, Session, Streams, WebContents, WebFrameMain } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({ getSources: vi.fn(), fromFrame: vi.fn() }));
vi.mock('electron', () => ({ desktopCapturer: { getSources: electron.getSources }, webContents: { fromFrame: electron.fromFrame } }));

const { ScreenShareBroker, systemPickerFor } = await import('../../src/main/screen-share');
const { grantThroughPicker } = await import('../../src/main/display-capture');

/** A tab's page as main sees it: events, its main frame, and whether it's throttled in the background. */
class FakePage extends EventEmitter {
  destroyed = false;
  throttled = true;
  readonly mainFrame: WebFrameMain;
  /** Its preload's share watch (preload/share-hook.ts), as main asks it (#510, #517): tracks told of, still live. */
  readonly preload = {
    /** A hung page: never answers. */
    silent: false,
    live: 0,
    heard: 0,
    report: () => {
      this.preload.live++;
      this.preload.heard++;
    },
    end: () => {
      this.preload.live = 0;
    },
  };
  constructor(origin: string) {
    super();
    const ipc = new EventEmitter();
    const send = vi.fn((channel: string, ask: { id: number; op: string }) => {
      if (channel !== 'chord:share' || this.preload.silent) return;
      const w = this.preload;
      const value = ask.op === 'stop' ? (w.heard === 0 ? -1 : ((w.live = 0), 1)) : { live: w.live, heard: w.heard };
      queueMicrotask(() => ipc.emit('page:share', {}, { id: ask.id, value }));
    });
    this.mainFrame = { origin, isDestroyed: () => this.destroyed, ipc, send } as unknown as WebFrameMain;
  }
  isDestroyed() {
    return this.destroyed;
  }
  setBackgroundThrottling(on: boolean) {
    this.throttled = on;
  }
  destroy() {
    this.destroyed = true;
    this.emit('destroyed');
  }
}

/** A screen or window as desktopCapturer lists it, pictured or not. */
const source = (id: string, name: string, pictured: boolean): DesktopCapturerSource =>
  ({
    id,
    name,
    display_id: id.startsWith('screen:') ? '7' : '',
    thumbnail: { isEmpty: () => !pictured, toJPEG: () => Buffer.from('jpeg') },
  }) as unknown as DesktopCapturerSource;

const tab = (id: string, url: string, title: string): TabNode => ({
  kind: 'tab',
  id,
  chordId: 'c1',
  section: 'today',
  parentId: null,
  rank: 'a0',
  url,
  title,
  pinnedUrl: null,
  customTitle: null,
  favicon: null,
  lastActiveAt: 0,
  createdAt: 0,
});

function setup(picker: 'mac' | 'portal' | null = null, agentTab?: (nodeId: string) => boolean) {
  const meet = new FakePage('https://meet.test');
  const slides = new FakePage('https://slides.test');
  const pages: Record<string, FakePage> = { meet, slides };
  const state = emptyState();
  state.live['meet'] = { ...IDLE_LIVE };
  state.live['slides'] = { ...state.live['meet'] };
  setNode(state, tab('meet', 'https://meet.test/', 'Meeting'));
  setNode(state, tab('slides', 'https://slides.test/', 'Slides'));
  const dispatched: Command[] = [];
  const changes = { popover: 0, sharing: 0, repaints: [] as string[], cantStop: 0 };
  const broker = new ScreenShareBroker(picker);
  broker.connect({
    state: () => state,
    dispatch: (command) => dispatched.push(command),
    nodeFor: (contents) => Object.keys(pages).find((id) => (pages[id] as unknown) === contents),
    contentsOf: (nodeId) => pages[nodeId] as unknown as WebContents | undefined,
    // Only the two tabs, the asking one first: a private window's are never among them (core's shareableTabs decides).
    shareableTabs: () => [nodeOf(state, 'meet') as TabNode, nodeOf(state, 'slides') as TabNode],
    onChange: () => changes.popover++,
    sharingChanged: () => changes.sharing++,
    repaint: (nodeId) => changes.repaints.push(nodeId),
    cantStop: () => changes.cantStop++,
    ...(agentTab ? { agentTab } : {}),
  });
  let handler: ((request: { frame: WebFrameMain; audioRequested: boolean }, callback: (streams: Streams | null) => void) => void) | undefined;
  const opts: unknown[] = [];
  broker.attach({
    setDisplayMediaRequestHandler: (h: typeof handler, o?: unknown) => {
      handler = h;
      opts.push(o);
    },
  } as unknown as Session);
  electron.fromFrame.mockImplementation((frame: WebFrameMain) => Object.values(pages).find((p) => p.mainFrame === frame));
  /** The page in `meet` asks to share; resolves with what it's answered. */
  const ask = (audioRequested = true) => {
    let answered: (streams: Streams | null) => void = () => {};
    const answer = new Promise<Streams | null>((resolve) => (answered = resolve));
    handler!({ frame: meet.mainFrame, audioRequested }, answered);
    return answer;
  };
  return { broker, state, meet, slides, dispatched, changes, ask, opts };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the share picker', () => {
  beforeEach(() => electron.getSources.mockReset());
  afterEach(() => vi.useRealTimers());

  it('the share handler, called inside display-capture’s grant (as Electron calls it), tells it the picker was asked: the asker is never stopped (#517 rebase, N1)', () => {
    const t = setup();
    electron.getSources.mockResolvedValue([]);
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const asker = Object.assign(t.meet, { forcefullyCrashRenderer: vi.fn(), mainFrame: Object.assign(t.meet.mainFrame, { framesInSubtree: [{ osProcessId: 4101 }] }) });
    try {
      grantThroughPicker(asker as unknown as WebContents, () => void t.ask());
      expect(asker.forcefullyCrashRenderer).not.toHaveBeenCalled();
      expect(kill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
    }
  });

  it('lists tabs at once, then screens and windows by name, then fills in their pictures', async () => {
    let picture: (sources: DesktopCapturerSource[]) => void = () => {};
    electron.getSources
      .mockResolvedValueOnce([source('screen:1:0', 'Screen 1', false), source('window:9:0', 'Notes', false)])
      .mockReturnValueOnce(new Promise((resolve) => (picture = resolve)));
    const t = setup();
    void t.ask();
    // Before anything is listed: the tabs, the asking one first.
    let prompt = t.broker.promptFor('meet')!;
    expect(prompt.sources.map((s) => [s.kind, s.name, s.self ?? false])).toEqual([
      ['tab', 'Meeting', true],
      ['tab', 'Slides', false],
    ]);
    expect(prompt.loading).toBe(true);
    await flush();
    // Named first, with no pictures asked for…
    expect(electron.getSources.mock.calls[0]![0]).toEqual({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } });
    prompt = t.broker.promptFor('meet')!;
    expect(prompt.sources.filter((s) => s.kind !== 'tab').map((s) => [s.name, s.thumbnail])).toEqual([
      ['Screen 1', ''],
      ['Notes', ''],
    ]);
    // A tab's title that arrives while the picker is up fills in.
    setNode(t.state, { ...(nodeOf(t.state, 'slides') as TabNode), title: 'Quarterly slides' });
    expect(t.broker.promptFor('meet')!.sources[1]!.name).toBe('Quarterly slides');
    // …then pictured.
    picture([source('screen:1:0', 'Screen 1', true), source('window:9:0', 'Notes', true)]);
    await flush();
    prompt = t.broker.promptFor('meet')!;
    expect(prompt.loading).toBe(false);
    expect(prompt.sources.filter((s) => s.kind !== 'tab').every((s) => s.thumbnail.startsWith('data:image/jpeg;base64,'))).toBe(true);
    // Chord's picker comes first on every OS: Electron's own system picker is never asked for.
    expect(t.opts).toEqual([undefined]);
  });

  it('shares a tab as its whole page, with its sound still playing here; the tab is never throttled while shared', async () => {
    electron.getSources.mockResolvedValue([]);
    const t = setup();
    const answer = t.ask();
    const id = t.broker.promptFor('meet')!.id;
    await t.broker.respond(id, 'tab:slides', true);
    expect(await answer).toEqual({ video: t.slides.mainFrame, audio: t.slides.mainFrame, enableLocalEcho: true });
    expect(t.dispatched).toContainEqual({ t: 'tab.live', nodeId: 'meet', live: { sharing: true } });
    expect(t.dispatched).toContainEqual({ t: 'tab.live', nodeId: 'slides', live: { shared: true } });
    expect(t.slides.throttled).toBe(false);
    expect(t.broker.isShared('slides')).toBe(true);
    expect(t.broker.sharedTabs()).toEqual([{ nodeId: 'slides', by: ['meet'] }]);
    expect(t.broker.count).toBe(1);
    expect(t.changes.sharing).toBe(1);
    t.broker.forgetTab('meet');
    expect(t.slides.throttled).toBe(true);
    expect(t.dispatched).toContainEqual({ t: 'tab.live', nodeId: 'slides', live: { shared: false } });
    expect(t.broker.count).toBe(0);
  });

  it('a shared tab paints afresh a few times as its stream gets going, and not once the share is over', async () => {
    vi.useFakeTimers();
    electron.getSources.mockResolvedValue([]);
    const t = setup();
    void t.ask();
    await t.broker.respond(t.broker.promptFor('meet')!.id, 'tab:slides', false);
    await vi.advanceTimersByTimeAsync(1500);
    expect(t.changes.repaints).toEqual(['slides', 'slides']);
    t.broker.forgetTab('meet');
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.changes.repaints).toEqual(['slides', 'slides']);
  });

  it('without its sound when you say so, and refuses a tab it didn’t offer', async () => {
    electron.getSources.mockResolvedValue([]);
    const t = setup();
    let answer = t.ask();
    await t.broker.respond(t.broker.promptFor('meet')!.id, 'tab:slides', false);
    expect(await answer).toEqual({ video: t.slides.mainFrame });
    t.broker.forgetTab('meet');
    answer = t.ask();
    await t.broker.respond(t.broker.promptFor('meet')!.id, 'tab:somewhere-private', true);
    expect(await answer).toBeNull();
  });

  it('a shared tab’s page closing (or loading again with other sign-ins) ends the share', async () => {
    electron.getSources.mockResolvedValue([]);
    const t = setup();
    void t.ask();
    await t.broker.respond(t.broker.promptFor('meet')!.id, 'tab:slides', true);
    t.slides.destroy();
    expect(t.dispatched).toContainEqual({ t: 'tab.live', nodeId: 'meet', live: { sharing: false } });
    expect(t.broker.isShared('slides')).toBe(false);
    expect(t.broker.count).toBe(0);
    expect(t.changes.sharing).toBe(2);
  });

  it('a second share in the same document stays shown until its own track is told of, and ended once that ends (#517 round 1, S1)', async () => {
    vi.useFakeTimers();
    electron.getSources.mockResolvedValue([]);
    const t = setup();
    void t.ask();
    await t.broker.respond(t.broker.promptFor('meet')!.id, 'tab:slides', true);
    t.meet.preload.report();
    // The page ends it: over at the next check.
    t.meet.preload.end();
    await vi.advanceTimersByTimeAsync(2100);
    expect(t.broker.isSharing('meet')).toBe(false);
    // It shares again; its track isn't told of yet (the system's picker can take longer than a check): still shown.
    void t.ask();
    await t.broker.respond(t.broker.promptFor('meet')!.id, 'tab:slides', true);
    await vi.advanceTimersByTimeAsync(4100);
    expect(t.broker.isSharing('meet')).toBe(true);
    t.meet.preload.report();
    await vi.advanceTimersByTimeAsync(2100);
    expect(t.broker.isSharing('meet')).toBe(true);
    t.meet.preload.end();
    await vi.advanceTimersByTimeAsync(2100);
    expect(t.broker.isSharing('meet')).toBe(false);
  });

  it('Stop on a tainted share whose frame is already gone: ended at once, never “can’t stop” (#616, N2 of #517’s rebase review)', async () => {
    electron.getSources.mockResolvedValue([]);
    const t = setup();
    void t.ask();
    await t.broker.respond(t.broker.promptFor('meet')!.id, 'tab:slides', true);
    t.meet.preload.report();
    t.broker.otherRealm('meet');
    // Its frame gone, before the next check has seen it.
    t.meet.destroyed = true;
    await t.broker.stop('meet');
    expect(t.changes.cantStop).toBe(0);
    expect(t.broker.isSharing('meet')).toBe(false);
  });

  it('a page that made a frame or opened a window: never shown ended on a check, and Stop says it can’t be sure (#517 round 2, B5)', async () => {
    vi.useFakeTimers();
    electron.getSources.mockResolvedValue([]);
    const t = setup();
    void t.ask();
    await t.broker.respond(t.broker.promptFor('meet')!.id, 'tab:slides', true);
    t.meet.preload.report();
    t.broker.otherRealm('meet');
    t.meet.preload.end();
    await vi.advanceTimersByTimeAsync(4100);
    expect(t.broker.isSharing('meet')).toBe(true);
    await t.broker.stop('meet');
    expect(t.changes.cantStop).toBe(1);
    expect(t.broker.isSharing('meet')).toBe(true);
    // Another page replaces it: over.
    t.broker.forgetTab('meet');
    expect(t.broker.isSharing('meet')).toBe(false);
  });

  it('the next page’s share, once the frame-making page is gone: ended on a check, and Stop says nothing (#517 round 3, nit)', async () => {
    vi.useFakeTimers();
    electron.getSources.mockResolvedValue([]);
    const t = setup();
    t.broker.otherRealm('meet');
    t.broker.forgetTab('meet');
    void t.ask();
    await t.broker.respond(t.broker.promptFor('meet')!.id, 'tab:slides', true);
    t.meet.preload.report();
    await t.broker.stop('meet');
    expect(t.changes.cantStop).toBe(0);
    expect(t.broker.isSharing('meet')).toBe(false);
    void t.ask();
    await t.broker.respond(t.broker.promptFor('meet')!.id, 'tab:slides', true);
    t.meet.preload.report();
    t.meet.preload.end();
    await vi.advanceTimersByTimeAsync(2100);
    expect(t.broker.isSharing('meet')).toBe(false);
  });

  it('a popup still open after its page is gone: the next page’s share never shown ended on a check, Stop says it can’t be sure, until a page with none open (#517 round 3, B6)', async () => {
    vi.useFakeTimers();
    electron.getSources.mockResolvedValue([]);
    const t = setup();
    const closed = t.broker.popupOpened('meet');
    const closedToo = t.broker.popupOpened('meet');
    t.broker.forgetTab('meet');
    void t.ask();
    await t.broker.respond(t.broker.promptFor('meet')!.id, 'tab:slides', true);
    t.meet.preload.report();
    t.meet.preload.end();
    await vi.advanceTimersByTimeAsync(4100);
    expect(t.broker.isSharing('meet')).toBe(true);
    await t.broker.stop('meet');
    expect(t.changes.cantStop).toBe(1);
    // Both closed (one twice): the page that had them is still one with another realm (a clone made with a popup's
    // prototypes outlives it).
    closed();
    closed();
    closedToo();
    await vi.advanceTimersByTimeAsync(4100);
    expect(t.broker.isSharing('meet')).toBe(true);
    // Another page, with none open: its share ends on a check. One of two closed: the next page's doesn't.
    t.broker.forgetTab('meet');
    void t.ask();
    await t.broker.respond(t.broker.promptFor('meet')!.id, 'tab:slides', true);
    t.meet.preload.report();
    t.meet.preload.end();
    await vi.advanceTimersByTimeAsync(2100);
    expect(t.broker.isSharing('meet')).toBe(false);
    const one = t.broker.popupOpened('meet');
    t.broker.popupOpened('meet');
    one();
    t.broker.forgetTab('meet');
    void t.ask();
    await t.broker.respond(t.broker.promptFor('meet')!.id, 'tab:slides', true);
    t.meet.preload.report();
    t.meet.preload.end();
    await vi.advanceTimersByTimeAsync(4100);
    expect(t.broker.isSharing('meet')).toBe(true);
  });

  it('a popup closed twice counts once: with another still open, the next page’s share is never shown ended on a check (#517 round 4, nit)', async () => {
    vi.useFakeTimers();
    electron.getSources.mockResolvedValue([]);
    const t = setup();
    const first = t.broker.popupOpened('meet');
    const second = t.broker.popupOpened('meet');
    first();
    first();
    t.broker.forgetTab('meet');
    void t.ask();
    await t.broker.respond(t.broker.promptFor('meet')!.id, 'tab:slides', true);
    t.meet.preload.report();
    t.meet.preload.end();
    await vi.advanceTimersByTimeAsync(4100);
    expect(t.broker.isSharing('meet')).toBe(true);
    await t.broker.stop('meet');
    expect(t.changes.cantStop).toBe(1);
    second();
  });

  it('a page whose preload doesn’t answer as the share begins: never shown ended on a check (round 2’s should-fix)', async () => {
    vi.useFakeTimers();
    electron.getSources.mockResolvedValue([]);
    const t = setup();
    t.meet.preload.silent = true;
    void t.ask();
    const responding = t.broker.respond(t.broker.promptFor('meet')!.id, 'tab:slides', true);
    await vi.advanceTimersByTimeAsync(1100);
    await responding;
    // It answers from now on, told of a track that ended: still shown (what it had been told of before isn't known).
    t.meet.preload.silent = false;
    t.meet.preload.report();
    t.meet.preload.end();
    await vi.advanceTimersByTimeAsync(4100);
    expect(t.broker.isSharing('meet')).toBe(true);
  });

  it('Stop on the shared tab’s row stops the page sharing it', async () => {
    electron.getSources.mockResolvedValue([]);
    const t = setup();
    void t.ask();
    await t.broker.respond(t.broker.promptFor('meet')!.id, 'tab:slides', true);
    t.meet.preload.report();
    await t.broker.stop('slides');
    expect(t.broker.isSharing('meet')).toBe(false);
    expect(t.broker.isShared('slides')).toBe(false);
  });

  it('macOS 15+: lists tabs only, and hands screens and windows to the system’s picker', async () => {
    const t = setup('mac');
    const answer = t.ask();
    const prompt = t.broker.promptFor('meet')!;
    expect(prompt.systemPicker).toBe(true);
    expect(prompt.loading).toBe(false);
    expect(prompt.sources.every((s) => s.kind === 'tab')).toBe(true);
    expect(electron.getSources).not.toHaveBeenCalled();
    await t.broker.respond(prompt.id, SYSTEM_SHARE_SOURCE, true);
    const streams = await answer;
    // Electron's own stand-in for "ask macOS's picker" (lib/browser/api/session.ts).
    expect(streams?.video).toEqual({ id: expect.stringMatching(/^window:-4:-\d+$/), name: '' });
    expect(t.broker.sources()).toEqual([{ kind: 'system' }]);
    t.broker.forgetTab('meet');
  });

  it('Wayland: the portal picks the screen or window; cancelled there, Chord’s picker is still up', async () => {
    const t = setup('portal');
    const answer = t.ask();
    const id = t.broker.promptFor('meet')!.id;
    electron.getSources.mockResolvedValueOnce([]);
    await t.broker.respond(id, SYSTEM_SHARE_SOURCE, false);
    expect(t.broker.promptFor('meet')).not.toBeNull();
    electron.getSources.mockResolvedValueOnce([source('screen:2:0', 'Built-in display', false)]);
    await t.broker.respond(id, SYSTEM_SHARE_SOURCE, false);
    expect((await answer)?.video).toMatchObject({ id: 'screen:2:0' });
    expect(t.broker.sources()).toEqual([{ kind: 'screen', displayId: '7' }]);
    t.broker.forgetTab('meet');
  });

  it('“Wayland” that hands back every screen and window is X11 after all: they’re listed in Chord’s picker', async () => {
    const t = setup('portal');
    void t.ask();
    const id = t.broker.promptFor('meet')!.id;
    electron.getSources.mockResolvedValueOnce([source('screen:1:0', 'Screen 1', false), source('window:9:0', 'Notes', false)]);
    await t.broker.respond(id, SYSTEM_SHARE_SOURCE, false);
    const prompt = t.broker.promptFor('meet')!;
    expect(prompt.systemPicker).toBe(false);
    expect(prompt.sources.filter((s) => s.kind !== 'tab').map((s) => s.name)).toEqual(['Screen 1', 'Notes']);
    t.broker.forgetTab('meet');
  });

  it('a screen or window can’t be picked where the system picks them', async () => {
    const t = setup('mac');
    const answer = t.ask();
    await t.broker.respond(t.broker.promptFor('meet')!.id, 'screen:1:0', false);
    expect(await answer).toBeNull();
  });
});

describe('where screens and windows are picked', () => {
  it('macOS 15 and later, and Wayland, have the system’s own picker; elsewhere Chord lists them', () => {
    expect(systemPickerFor('darwin', '15.1.0', {})).toBe('mac');
    expect(systemPickerFor('darwin', '26.0.1', {})).toBe('mac');
    expect(systemPickerFor('darwin', '14.7.2', {})).toBeNull();
    expect(systemPickerFor('linux', '', { XDG_SESSION_TYPE: 'wayland' })).toBe('portal');
    expect(systemPickerFor('linux', '', { WAYLAND_DISPLAY: 'wayland-0' })).toBe('portal');
    expect(systemPickerFor('linux', '', { XDG_SESSION_TYPE: 'x11' })).toBeNull();
    // Told to use X11 on a Wayland desktop, Chord lists them as on X11.
    expect(systemPickerFor('linux', '', { XDG_SESSION_TYPE: 'wayland' }, 'x11')).toBeNull();
    expect(systemPickerFor('linux', '', {}, 'wayland')).toBe('portal');
    expect(systemPickerFor('win32', '10.0.26200', {})).toBeNull();
  });
});

describe('an outside agent’s tab (security review)', () => {
  beforeEach(() => electron.getSources.mockReset());

  // [the asking tab is an agent's, what it's answered, whether a picker shows]
  const table: [boolean, 'nothing' | 'a picker', boolean][] = [
    [true, 'nothing', false],
    [false, 'a picker', true],
  ];
  it.each(table)('agent’s: %s → %s', async (agent, _what, picker) => {
    electron.getSources.mockResolvedValue([]);
    const t = setup(null, (nodeId) => agent && nodeId === 'meet');
    let answered: Streams | null | 'unanswered' = 'unanswered';
    void t.ask().then((streams) => (answered = streams));
    await flush();
    expect(t.broker.promptFor('meet') !== null).toBe(picker);
    expect(t.changes.popover > 0).toBe(picker);
    expect(electron.getSources).toHaveBeenCalledTimes(picker ? 2 : 0);
    expect(answered).toBe(picker ? 'unanswered' : null);
  });
});
