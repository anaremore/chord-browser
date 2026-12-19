/**
 * Sharing (ARCHITECTURE.md §9). A page's `getDisplayMedia` asks Chord, which
 * shows its own picker in the window's popover: Chord's tabs first, then
 * screens and windows, named at once and pictured a moment later, with the
 * sound that goes with them (a tab's own; the computer's on Windows). Where
 * the system picks screens and windows itself (macOS 15 and later, Wayland's
 * portal), Chord's picker lists tabs and opens the system's for the rest.
 *
 * A shared tab goes out as its page alone (Electron captures the tab's whole
 * page from its main frame), with its sound still playing here. While it's
 * shared it never sleeps, isn't throttled in the background, and stays
 * attached to a window when it isn't on screen (Browser parks it), or its
 * stream would freeze.
 *
 * Electron can't end a share from outside the page, and nothing in main says
 * whether a page still captures a screen or a window, so Chord follows the
 * page's shared tracks itself (preload/share-hook.ts, #510): a hook in the
 * page's world as each document starts reports each track it gets to Chord's
 * own world there, which counts them and stops them for the sidebar's Stop.
 * The page can't make Chord say its share ended while it captures. Until a
 * page's tracks are heard of (a frame of yours, which has no preload), Chord
 * keeps showing its share and says it can't stop it; the page's own Stop
 * still works. The hook gives the page nothing it didn't have.
 */
import type { Command, NodeId, State, TabNode } from '@chord/core';
import { SYSTEM_SHARE_SOURCE, type SharePrompt, type ShareSource } from '@chord/ipc';
import { desktopCapturer, webContents, type DesktopCapturerSource, type Session, type Streams, type WebContents, type WebFrameMain } from 'electron';
import { pickerAsked } from './display-capture';
import { nodeOf } from '@chord/core';

export interface ScreenShareDeps {
  state(): State;
  dispatch(command: Command): void;
  /** The tab a page belongs to (popups and Chord's own UI can't share). */
  nodeFor(contents: WebContents): NodeId | undefined;
  /** A tab's page, while it has one. */
  contentsOf(nodeId: NodeId): WebContents | undefined;
  /** The tabs the page in this tab may share, the asking one first (core's `shareableTabs`). */
  shareableTabs(nodeId: NodeId): TabNode[];
  /** The picker changed: refresh every window's popover. */
  onChange(): void;
  /** A share started or ended: presenting mode, the tinted edges and where shared tabs wait follow it. */
  sharingChanged(): void;
  /** A shared tab that isn't on screen paints a fresh frame (`AppWindow.repaintParked`). */
  repaint(nodeId: NodeId): void;
  /** Stop couldn't reach the share (the page never used it where Chord can see): say so. */
  cantStop(nodeId: NodeId, host: string): void;
  /** An outside agent's tab (S18): it never shares anything, and no picker shows for it. */
  agentTab?(nodeId: NodeId): boolean;
}

/** Where screens and windows are picked when Chord's picker doesn't list them (`systemPickerFor`). */
export type SystemPicker = 'mac' | 'portal';

/** What a page is sharing: one of Chord's tabs, a screen (on a display, '' when the OS doesn't say), a window, or what the system's picker chose. */
export type SharedSource =
  | { kind: 'tab'; nodeId: NodeId; contents: WebContents }
  | { kind: 'screen'; displayId: string }
  | { kind: 'window'; id: string }
  | { kind: 'system' };

interface Pending {
  id: number;
  nodeId: NodeId;
  host: string;
  frame: WebFrameMain;
  /** The tabs offered, decided when the page asked (a private window's page sees only its own). */
  tabs: NodeId[];
  /** Screens and windows, with their pictures once they've arrived. */
  sources: DesktopCapturerSource[];
  /** The picker, less its tabs, which `promptFor` lists as they are now. */
  prompt: SharePrompt;
  /** Wayland's portal is open, asking which screen or window. */
  choosing: boolean;
  answer(streams: Streams | null): void;
}

/** How often Chord checks whether a page's share is still going. */
const CHECK_MS = 2000;
const THUMBNAIL = { width: 240, height: 135 };
/** Listing screens and windows without pictures: their names, at once. */
const NO_THUMBNAIL = { width: 0, height: 0 };
/** When a shared tab paints afresh after its share starts (`repaintSoon`). */
const REPAINT_MS = [300, 1200, 3000];
/** Capturing the computer's sound works on Windows only. */
const SYSTEM_AUDIO = process.platform === 'win32';

/**
 * Where screens and windows are picked when Chord's picker can't list them
 * itself. macOS 15 and later have the system's picker: listing them through
 * `desktopCapturer` there has macOS warn, again each month, that Chord
 * bypasses it. On Wayland, listing them opens the portal's own dialog at
 * once (`ozone`: the platform Chord was told to use, `--ozone-platform`;
 * X11 on a Wayland desktop lists them as X11 does). Null: Chord lists them.
 */
export function systemPickerFor(platform: NodeJS.Platform, osVersion: string, env: Record<string, string | undefined>, ozone = ''): SystemPicker | null {
  if (platform === 'darwin') return Number(osVersion.split('.')[0]) >= 15 ? 'mac' : null;
  if (platform === 'linux' && ozone !== 'x11' && (ozone === 'wayland' || env['XDG_SESSION_TYPE'] === 'wayland' || env['WAYLAND_DISPLAY'])) return 'portal';
  return null;
}

/**
 * The source that hands a request to macOS's own picker: what Electron answers
 * with itself for `useSystemPicker` (lib/browser/api/session.ts, Electron 45),
 * a fake window that Chromium reads as "ask the native picker". Each needs an
 * id of its own.
 */
let pickerWindow = -1;
function macPickerSource(): { id: string; name: string } {
  return { id: `window:-4:${pickerWindow--}`, name: '' };
}

/** A tab as the picker lists it. */
function tabSource(tab: TabNode, askingId: NodeId): ShareSource {
  const host = hostOf(tab.url) ?? '';
  return { id: `tab:${tab.id}`, name: tab.customTitle || tab.title || host || tab.url, kind: 'tab', thumbnail: '', host, favicon: tab.favicon, self: tab.id === askingId };
}

/** A screen or window as the picker lists it: its picture, once there is one. */
function desktopSource(source: DesktopCapturerSource): ShareSource {
  return {
    id: source.id,
    name: source.name,
    kind: source.id.startsWith('screen:') ? 'screen' : 'window',
    thumbnail: source.thumbnail.isEmpty() ? '' : `data:image/jpeg;base64,${source.thumbnail.toJPEG(70).toString('base64')}`,
  };
}

/** How long a page's preload has to answer how its share goes (a hung page answers -1: keep showing it). */
const ASK_MS = 1000;
let asked = 0;

/** How a page's share goes, as its preload says: tracks still capturing, and how many it was told of in this document in all. */
type ShareCount = { live: number; heard: number };

const count = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0;

/**
 * Asks the frame's preload (preload/share-hook.ts, Chord's own world there) how its shared tracks go (`count`), or to
 * end them (`stop`: how many it ended, -1 when it hasn't heard of one). Null for `count`, and -1 for `stop`, when no
 * preload acts there (a frame of yours below a tab's top: frame-reach.ts) or it doesn't answer in time: Chord keeps
 * showing the share. Only that frame's preload can answer: the page has no way to send on it.
 */
function askFrame(frame: WebFrameMain, op: 'count'): Promise<ShareCount | null>;
function askFrame(frame: WebFrameMain, op: 'stop'): Promise<number>;
function askFrame(frame: WebFrameMain, op: 'count' | 'stop'): Promise<ShareCount | number | null> {
  const none = op === 'count' ? null : -1;
  return new Promise((resolve) => {
    const id = ++asked;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const listener = (_event: unknown, answer: unknown) => {
      const a = answer as { id?: unknown; value?: unknown } | null;
      if (a?.id !== id) return;
      const v = a.value as { live?: unknown; heard?: unknown } | number | null | undefined;
      if (op === 'stop') done(Number.isInteger(v) && (v as number) >= -1 ? (v as number) : -1);
      else done(v && typeof v === 'object' && count(v.live) && count(v.heard) ? { live: v.live, heard: v.heard } : null);
    };
    const done = (value: ShareCount | number | null) => {
      if (timer) clearTimeout(timer);
      try {
        frame.ipc.off('page:share', listener);
      } catch {
        // The frame is gone: nothing to take off.
      }
      resolve(value);
    };
    try {
      frame.ipc.on('page:share', listener);
      frame.send('chord:share', { id, op });
    } catch {
      return done(none);
    }
    timer = setTimeout(() => done(none), ASK_MS);
  });
}

export class ScreenShareBroker {
  private deps: ScreenShareDeps | null = null;
  private readonly pending: Pending[] = [];
  private nextId = 1;
  /** Tabs sharing now: the frame that's sharing, what it shares, and the check that notices when it ends. */
  /** `heardBefore`: how many tracks the page's preload had been told of as this share began (#517, S1). */
  private readonly sharing = new Map<NodeId, { frame: WebFrameMain; host: string; source: SharedSource; timer: ReturnType<typeof setInterval>; checking: boolean; heardBefore: number }>();
  /** Tabs being shared: their page, the tabs sharing each, and what ends those shares when the page goes. */
  private readonly shared = new Map<NodeId, { contents: WebContents; by: Set<NodeId>; gone(): void }>();

  /** `picker`: where screens and windows are picked on this computer (`systemPickerFor`). */
  constructor(private readonly picker: SystemPicker | null) {}

  connect(deps: ScreenShareDeps): void {
    this.deps = deps;
  }

  attach(ses: Session): void {
    // Chord's picker comes first everywhere, macOS 15+ too (no `useSystemPicker`): it hands screens and windows to
    // the system's picker itself (respond), so tabs can be offered there as well.
    ses.setDisplayMediaRequestHandler((request, callback) => {
      // First: the grant that let this request through is the picker's (display-capture.ts).
      pickerAsked();
      // Electron's callback throws once the asking frame is gone; by then there's no one to answer.
      const answer = (streams: Streams | null) => {
        try {
          callback(streams);
        } catch {
          // The page navigated or closed while the picker was open.
        }
      };
      void this.request(request.frame, request.audioRequested, answer);
    });
  }

  private async request(frame: WebFrameMain | null, audioRequested: boolean, answer: (streams: Streams | null) => void): Promise<void> {
    const contents = frame ? webContents.fromFrame(frame) : undefined;
    const nodeId = contents ? this.deps?.nodeFor(contents) : undefined;
    const host = frame ? hostOf(frame.origin) : null;
    if (!frame || !contents || !nodeId || !host || !this.deps) return answer(null);
    if (this.deps.agentTab?.(nodeId)) return answer(null);
    const tabs = this.deps.shareableTabs(nodeId);
    const id = this.nextId++;
    const pending: Pending = {
      id,
      nodeId,
      host,
      frame,
      tabs: tabs.map((t) => t.id),
      sources: [],
      choosing: false,
      answer,
      prompt: {
        id,
        host,
        sources: [],
        loading: this.picker === null,
        audio: audioRequested,
        systemAudio: SYSTEM_AUDIO,
        systemPicker: this.picker !== null,
      },
    };
    this.pending.push(pending);
    this.deps.onChange();
    if (this.picker) return;
    // Names first: picturing every window can take seconds on a busy Windows desktop.
    const named = await this.list(NO_THUMBNAIL);
    if (!this.pending.includes(pending)) return;
    if (named) this.showDesktop(pending, named);
    const pictured = await this.list(THUMBNAIL);
    if (!this.pending.includes(pending)) return;
    pending.prompt = { ...pending.prompt, loading: false };
    if (pictured) this.showDesktop(pending, pictured);
    else this.deps.onChange();
  }

  private list(thumbnailSize: { width: number; height: number }): Promise<DesktopCapturerSource[] | null> {
    return desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize }).catch(() => null);
  }

  /** The screens and windows the picker shows after its tabs, as they are now. */
  private showDesktop(pending: Pending, sources: DesktopCapturerSource[]): void {
    pending.sources = sources;
    pending.prompt = { ...pending.prompt, sources: sources.map(desktopSource) };
    this.deps?.onChange();
  }

  /**
   * The picker to show for a tab, oldest first. Its tabs are listed as they
   * are now, so a title or icon that arrives while it's up fills in (the
   * popover hears of every change), and a tab that closed leaves the list.
   */
  promptFor(nodeId: NodeId | null): SharePrompt | null {
    const pending = nodeId ? this.pending.find((p) => p.nodeId === nodeId) : undefined;
    const state = this.deps?.state();
    if (!pending || !state) return null;
    const tabs = pending.tabs.flatMap((id) => {
      const node = nodeOf(state, id);
      return node?.kind === 'tab' ? [tabSource(node, pending.nodeId)] : [];
    });
    return { ...pending.prompt, sources: [...tabs, ...pending.prompt.sources] };
  }

  /**
   * The picker's answer: a source to share (with its sound, if offered and
   * chosen), the system's picker for screens and windows, or null to refuse.
   */
  async respond(id: number, sourceId: string | null, audio: boolean): Promise<void> {
    const pending = this.pending.find((p) => p.id === id);
    if (!pending) return;
    // Wayland: the portal's dialog asks which screen or window; Chord's picker stays until it has answered.
    if (sourceId === SYSTEM_SHARE_SOURCE && this.picker === 'portal') return this.fromPortal(pending, audio);
    this.pending.splice(this.pending.indexOf(pending), 1);
    this.deps?.onChange();
    const chosen = sourceId ? this.choose(pending, sourceId, audio) : null;
    // Refusing reaches the page as AbortError (Chrome says NotAllowedError; Electron has no way to).
    if (!chosen || pending.frame.isDestroyed()) return pending.answer(null);
    // The tab picked may have closed meanwhile.
    if (chosen.source.kind === 'tab' && chosen.source.contents.isDestroyed()) return pending.answer(null);
    // What the page's preload had been told of before this share (#517 round 1, S1): the share is over only once a track
    // of its own was told of and none captures, never because an earlier share's did (the system's picker can take
    // longer than a check).
    // (Only a tab's top frame has a preload to ask: a frame's share is never seen ended before it goes.)
    const before = pending.frame.parent ? null : await askFrame(pending.frame, 'count');
    if (pending.frame.isDestroyed()) return pending.answer(null);
    pending.answer(chosen.streams);
    // Unanswered (a hung page): not known, so the share is never ended on a check (round 2's should-fix), never as if
    // the page had been told of none.
    this.started(pending.nodeId, pending.frame, pending.host, chosen.source, before ? before.heard : Infinity);
    if (chosen.source.kind === 'tab') this.repaintSoon(chosen.source.nodeId);
  }

  /**
   * A shared tab paints afresh a few times as its stream gets going: a still
   * page (slides, a document) sends nothing new by itself, and the first
   * frames can come before the page sharing it listens.
   */
  private repaintSoon(nodeId: NodeId): void {
    for (const ms of REPAINT_MS) {
      setTimeout(() => {
        if (this.shared.has(nodeId)) this.deps?.repaint(nodeId);
      }, ms);
    }
  }

  /** What the page gets for the source picked: only what was offered to it. */
  private choose(pending: Pending, sourceId: string, audio: boolean): { streams: Streams; source: SharedSource } | null {
    const sound = audio && pending.prompt.audio;
    if (sourceId.startsWith('tab:')) {
      const nodeId = sourceId.slice('tab:'.length);
      const contents = pending.tabs.includes(nodeId) ? this.deps?.contentsOf(nodeId) : undefined;
      if (!contents || contents.isDestroyed()) return null;
      // The whole page of the tab (its main frame stands for it), and its sound with local echo, or you'd stop hearing it.
      const streams: Streams = sound ? { video: contents.mainFrame, audio: contents.mainFrame, enableLocalEcho: true } : { video: contents.mainFrame };
      return { streams, source: { kind: 'tab', nodeId, contents } };
    }
    if (sourceId === SYSTEM_SHARE_SOURCE) return this.picker === 'mac' ? { streams: { video: macPickerSource() }, source: { kind: 'system' } } : null;
    const source = pending.sources.find((s) => s.id === sourceId);
    if (!source) return null;
    return {
      streams: { video: source, ...(sound && SYSTEM_AUDIO ? { audio: 'loopback' as const } : {}) },
      source: source.id.startsWith('screen:') ? { kind: 'screen', displayId: source.display_id } : { kind: 'window', id: source.id },
    };
  }

  /** Wayland's portal picks a screen or window; cancelled there, Chord's picker is still up, for a tab. */
  private async fromPortal(pending: Pending, audio: boolean): Promise<void> {
    if (pending.choosing) return;
    pending.choosing = true;
    const chosen = await this.list(NO_THUMBNAIL);
    pending.choosing = false;
    if (!chosen || !this.pending.includes(pending)) return;
    // Every screen and window came back, not the portal's one: it's X11 after all, so they're listed as there.
    if (chosen.length > 1) {
      pending.prompt = { ...pending.prompt, systemPicker: false, loading: false };
      return this.showDesktop(pending, chosen);
    }
    const source = chosen[0];
    if (!source) return;
    pending.sources = [source];
    await this.respond(pending.id, source.id, audio);
  }

  /** The sidebar's Stop: end the tab's share, or the shares of a tab being shared; or say Chord can't. */
  async stop(nodeId: NodeId): Promise<void> {
    const share = this.sharing.get(nodeId);
    if (!share) {
      for (const by of [...(this.shared.get(nodeId)?.by ?? [])]) await this.stop(by);
      return;
    }
    // Its frame gone: the share is over, as the next check would say (#616: never "can't stop" for a page that's gone).
    if (share.frame.isDestroyed()) return this.ended(nodeId);
    const stopped = await askFrame(share.frame, 'stop');
    // -1: Chord heard of no track of the page's, so it can't reach the share; otherwise it ended all it heard of.
    // A page with another realm (B5): what Chord heard of is stopped, but a track it wasn't told of may go on: said so.
    if (stopped < 0 || this.tainted(nodeId)) this.deps?.cantStop(nodeId, share.host);
    else this.ended(nodeId);
  }

  /** A tab navigated away or closed: whatever it asked for is refused, and its share is over. */
  forgetTab(nodeId: NodeId): void {
    // Another page: the frames and windows its page made are its own (#517 round 2, B5), unless a popup of the tab's is
    // still open: it and the next page reach each other (round 3, B6).
    if (!this.popups.has(nodeId)) this.realms.delete(nodeId);
    let changed = false;
    for (let i = this.pending.length - 1; i >= 0; i--) {
      if (this.pending[i]!.nodeId !== nodeId) continue;
      this.pending.splice(i, 1)[0]!.answer(null);
      changed = true;
    }
    if (this.sharing.has(nodeId)) this.ended(nodeId);
    if (changed) this.deps?.onChange();
  }

  /**
   * #517 round 2, B5: the tab's page made a frame or opened a window. Its realm's media prototypes are the page's to use
   * (a frame starts as a blank page of its own origin, before any address it loads; a popup's too), and Chord's hook
   * isn't in them: a track cloned there, or a share got there, is never told of. So from then on, until another page
   * replaces it, its share is never shown ended on a check (only when it goes, or by Stop, which then says it can't be
   * sure): shown too long, never ended while it may capture.
   */
  otherRealm(nodeId: NodeId): void {
    this.realms.add(nodeId);
  }

  /**
   * #517 round 3, B6: a popup the tab opened (or one of its popups did), open until the returned function is called. A
   * popup outlives the page that opened it: the next page of the tab reaches it by its name (`window.open('', name)`, no
   * new window) and it reaches the page through `opener`. So every page of the tab while one is open is one with another
   * realm, as B5's: its share is never shown ended on a check until another page replaces it with none open (a clone made
   * with the popup's prototypes outlives the popup).
   */
  popupOpened(nodeId: NodeId): () => void {
    this.popups.set(nodeId, (this.popups.get(nodeId) ?? 0) + 1);
    this.realms.add(nodeId);
    let open = true;
    return () => {
      if (!open) return;
      open = false;
      const left = (this.popups.get(nodeId) ?? 1) - 1;
      if (left > 0) this.popups.set(nodeId, left);
      else this.popups.delete(nodeId);
    };
  }

  /** Realms Chord's hook isn't in: the page's frames or windows, or a popup of the tab's open while it was the page. */
  private tainted(nodeId: NodeId): boolean {
    return this.realms.has(nodeId);
  }

  private readonly realms = new Set<NodeId>();
  private readonly popups = new Map<NodeId, number>();

  isSharing(nodeId: NodeId): boolean {
    return this.sharing.has(nodeId);
  }

  /** Whether a page is sharing this tab. */
  isShared(nodeId: NodeId): boolean {
    return this.shared.has(nodeId);
  }

  /** How many pages are sharing something. */
  get count(): number {
    return this.sharing.size;
  }

  /** What each page shares. */
  sources(): SharedSource[] {
    return [...this.sharing.values()].map((s) => s.source);
  }

  /** The tabs being shared, each with the tabs sharing it. */
  sharedTabs(): { nodeId: NodeId; by: NodeId[] }[] {
    return [...this.shared].map(([nodeId, tab]) => ({ nodeId, by: [...tab.by] }));
  }

  private started(nodeId: NodeId, frame: WebFrameMain, host: string, source: SharedSource, heardBefore: number): void {
    // A page sharing again replaces its share, without presenting mode blinking off between the two.
    this.ended(nodeId, true);
    const timer = setInterval(() => void this.check(nodeId), CHECK_MS);
    this.sharing.set(nodeId, { frame, host, source, timer, checking: false, heardBefore });
    this.deps?.dispatch({ t: 'tab.live', nodeId, live: { sharing: true } });
    if (source.kind === 'tab') this.share(source.nodeId, source.contents, nodeId);
    this.deps?.sharingChanged();
  }

  /** The page in `by` shares this tab. */
  private share(nodeId: NodeId, contents: WebContents, by: NodeId): void {
    let tab = this.shared.get(nodeId);
    if (tab?.contents !== contents) {
      // The tab's page closing (or loading again with other sign-ins) ends every share of it.
      const gone = () => {
        const now = this.shared.get(nodeId);
        if (now?.contents === contents) for (const capturer of [...now.by]) this.ended(capturer);
      };
      contents.once('destroyed', gone);
      // Throttled in the background, a hidden page paints less often, and the page sharing it would stutter.
      contents.setBackgroundThrottling(false);
      tab = { contents, by: new Set(), gone };
      this.shared.set(nodeId, tab);
      this.deps?.dispatch({ t: 'tab.live', nodeId, live: { shared: true } });
    }
    tab.by.add(by);
  }

  /** The page in `by` stopped sharing this tab; once none does, it's an ordinary tab again. */
  private unshare(nodeId: NodeId, by: NodeId): void {
    const tab = this.shared.get(nodeId);
    if (!tab) return;
    tab.by.delete(by);
    if (tab.by.size > 0) return;
    this.shared.delete(nodeId);
    if (!tab.contents.isDestroyed()) {
      tab.contents.off('destroyed', tab.gone);
      tab.contents.setBackgroundThrottling(true);
    }
    if (this.deps?.state().live[nodeId]) this.deps.dispatch({ t: 'tab.live', nodeId, live: { shared: false } });
  }

  /** Over once every shared track Chord saw has ended, or the frame is gone. */
  private async check(nodeId: NodeId): Promise<void> {
    const share = this.sharing.get(nodeId);
    // One check at a time: a page that's slow to answer doesn't get a pile of them.
    if (!share || share.checking) return;
    if (share.frame.isDestroyed()) return this.ended(nodeId);
    share.checking = true;
    // No answer (no preload, a hung page), or no track of this share told of yet: keep showing it.
    const now = await askFrame(share.frame, 'count');
    share.checking = false;
    if (this.sharing.get(nodeId) !== share || this.tainted(nodeId)) return;
    if (now && now.live === 0 && now.heard > share.heardBefore) this.ended(nodeId);
  }

  /** `quiet`: another share takes its place at once, so nothing else needs to hear of it. */
  private ended(nodeId: NodeId, quiet = false): void {
    const share = this.sharing.get(nodeId);
    if (!share) return;
    clearInterval(share.timer);
    this.sharing.delete(nodeId);
    if (share.source.kind === 'tab') this.unshare(share.source.nodeId, nodeId);
    if (this.deps?.state().live[nodeId]) this.deps.dispatch({ t: 'tab.live', nodeId, live: { sharing: false } });
    if (!quiet) this.deps?.sharingChanged();
  }
}

function hostOf(origin: string): string | null {
  try {
    const url = new URL(origin);
    return /^https?:$/.test(url.protocol) ? url.host : null;
  } catch {
    return null;
  }
}
