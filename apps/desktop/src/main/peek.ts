/**
 * Peek (DESIGN.md §7.9, §8.5): a link you follow from a pinned tab to
 * another site opens over the page in a card instead of replacing the
 * pinned page. It has its own back stack. Esc or a click outside closes it;
 * "Open in Today" (⌘↵ / Ctrl+Enter) keeps it as a tab, page and history intact.
 */
import { hostOf, isPrivateChord, uuidv7, nodeOf, type ChordId, type Command, type LiveTab, type NodeId, type State, type WindowId } from '@chord/core';
import { springCurve, springs } from '@chord/tokens';
import type { Session, WebContents } from 'electron';
import { firstLoadPending } from './agents/pickers';
import { uiScale } from './platform';
import { pageOf } from './view-page';
import type { TabManager } from './tabs';
import type { AppWindow } from './window';

export interface PeekDeps {
  state(): State;
  dispatch(command: Command): void;
  tabs: TabManager;
  /** The session of a chord's sign-ins: Peek's page uses its pinned tab's. */
  sessionFor(chordId: ChordId): Session;
  /** Whether Peek animates (Settings → Motion, and the OS's reduced motion). */
  animates(): boolean;
  /** Peek's page became a tab in this window: give it what tabs get once they're shown. */
  adopted(contents: WebContents, nodeId: NodeId, w: AppWindow): void;
  /** Esc in its page: it closes, unless it has unsaved changes and you stay (#144). */
  dismiss(w: AppWindow): void;
  /** Peek opened or closed: the find bar follows the page that's in front. */
  changed(): void;
}

interface OpenPeek {
  nodeId: NodeId;
  /** The pinned tab's chord: "Open in Today" puts the page there. */
  chordId: ChordId;
}

/** What a page's back/forward and loading look like, for the tab it becomes (loading too while it waits for its session). */
export function liveOf(contents: WebContents): Partial<LiveTab> {
  if (contents.isDestroyed()) return {};
  return { loading: contents.isLoading() || firstLoadPending(contents), canGoBack: contents.navigationHistory.canGoBack(), canGoForward: contents.navigationHistory.canGoForward() };
}

export class Peeks {
  private readonly open = new Map<WindowId, OpenPeek>();
  /** Pages growing into their window's frame (Open in Today), out of `open`: the window closing lets them go too (#456). */
  private readonly growing = new Map<WindowId, NodeId>();
  /**
   * A link opened in Peek while its window's last page still grows into the frame: opened once that ends, the last one
   * asked for (#460). Opened over it, the growth's end closed the new card and left it open in Peeks: a ghost.
   */
  private readonly waiting = new Map<WindowId, { openerNodeId: NodeId; url: string; point: { x: number; y: number } | null }>();

  constructor(private readonly deps: PeekDeps) {}

  /** Open `url` in Peek over `w`, which shows the pinned tab `openerNodeId`. `point` is the click, in the page. */
  show(w: AppWindow, openerNodeId: NodeId, url: string, point: { x: number; y: number } | null, guest?: WebContents): boolean {
    const state = this.deps.state();
    const opener = nodeOf(state, openerNodeId);
    if (opener?.kind !== 'tab') return false;
    // The last page still growing into the frame (about 300 ms): this one opens once that's done (#460). Never a popup's
    // page, held meanwhile (#606, B4): the caller makes it a tab behind instead.
    if (this.growing.has(w.id)) {
      if (guest) return false;
      this.waiting.set(w.id, { openerNodeId, url, point });
      return true;
    }
    this.close(w);
    const nodeId = uuidv7();
    const view = this.deps.tabs.createFloating(nodeId, {
      session: this.deps.sessionFor(opener.chordId),
      url,
      private: isPrivateChord(state, opener.chordId),
      // The popup Chromium made (#606): Peek shows it, keeping what its frame set on it, and it loads itself.
      // A pinned tab's link, not a popup: its click is Peek's page's too, as a popup's maker's is (#904, Neon's B1).
      ...(guest ? { guest } : { by: openerNodeId }),
    });
    this.open.set(w.id, { nodeId, chordId: opener.chordId });
    const contents = view.webContents;
    // Esc closes, ⌘↵ / Ctrl+Enter keeps it: before the page sees them, as DESIGN.md §7.9's header says.
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || this.open.get(w.id)?.nodeId !== nodeId) return;
      const command = process.platform === 'darwin' ? input.meta : input.control;
      if (input.key === 'Escape' && !input.meta && !input.control && !input.alt && !input.shift) {
        event.preventDefault();
        this.deps.dismiss(w);
      } else if (input.key === 'Enter' && command) {
        event.preventDefault();
        this.expand(w);
      }
    });
    const follow = () => {
      if (contents.isDestroyed() || this.open.get(w.id)?.nodeId !== nodeId) return;
      const address = contents.getURL();
      w.updatePeek({ url: address, host: hostOf(address) ?? '', title: contents.getTitle() });
    };
    contents.on('did-navigate', follow);
    contents.on('did-navigate-in-page', follow);
    contents.on('page-title-updated', follow);
    // A popup's page may close itself (window.close) or be closed by Chromium: Peek goes with it (#606, SF8).
    if (guest) {
      const gone = () => {
        if (this.open.get(w.id)?.nodeId === nodeId) this.close(w);
      };
      (contents as unknown as NodeJS.EventEmitter).once('close', gone);
      contents.once('destroyed', gone);
    }
    // The card grows from the click: the page's point, in UI units (the overlay's CSS pixels), as the card is.
    const page = this.deps.tabs.get(openerNodeId)?.getBounds();
    const s = uiScale();
    const origin = point && page ? { x: (page.x + point.x) / s, y: (page.y + point.y) / s } : null;
    const delay = this.deps.animates() ? springCurve(springs.overlay).durationMs : 0;
    // One its opener can still reach (`window.opener`) could be written into at the address asked for: about:blank till
    // its first page commits, as an adopted tab shows (#605; #606, SF8).
    const shown = guest?.opener ? 'about:blank' : url;
    w.openPeek(view, { url: shown, host: hostOf(shown) ?? '', title: '', origin }, delay);
    this.deps.changed();
    return true;
  }

  /** Peek's page in this window, while one is open. */
  contents(w: AppWindow): WebContents | null {
    return this.open.has(w.id) ? w.peekContents : null;
  }

  /**
   * Peek's page growing into this window's frame (Open in Today): its id and page, out of the open ones until it's a
   * tab. A session whose proxy begins failing keeps its address as it does an open Peek's (#461). The page is the tab
   * manager's: once it's let go (closeFloatingIn), none, though the window shows it until the growth ends (#469 r1,
   * Fable's N1: a second hold would keep it twice).
   */
  growingOf(w: AppWindow): { nodeId: NodeId; contents: WebContents } | null {
    const nodeId = this.growing.get(w.id);
    const contents = nodeId ? pageOf(this.deps.tabs.getFloating(nodeId)) : undefined;
    return nodeId && contents ? { nodeId, contents } : null;
  }

  /** The id Peek's page in this window has (as it would as a tab), while one is open. */
  nodeOf(w: AppWindow): NodeId | null {
    return this.open.get(w.id)?.nodeId ?? null;
  }

  isOpen(w: AppWindow): boolean {
    return this.open.has(w.id);
  }

  /** The window whose Peek shows this page (by the id it would have as a tab). */
  windowOf(nodeId: NodeId): WindowId | undefined {
    for (const [windowId, peek] of this.open) if (peek.nodeId === nodeId) return windowId;
    return undefined;
  }

  /** The chord of the pinned tab an open Peek's page came from (by the id it would have as a tab): its tabs go there. */
  chordOf(nodeId: NodeId): ChordId | undefined {
    for (const peek of this.open.values()) if (peek.nodeId === nodeId) return peek.chordId;
    return undefined;
  }

  /** Close Peek: its page goes. */
  close(w: AppWindow): void {
    const peek = this.open.get(w.id);
    if (!peek) return;
    this.open.delete(w.id);
    w.closePeek();
    this.deps.tabs.closeFloating(peek.nodeId);
    this.deps.changed();
  }

  /** The window closed: its Peek goes with it. */
  forget(windowId: WindowId): void {
    const peek = this.open.get(windowId);
    this.open.delete(windowId);
    if (peek) this.deps.tabs.closeFloating(peek.nodeId);
    // One growing when the window went: its growth never ends, so its page goes here (#456, Fable's should-fix).
    const grown = this.growing.get(windowId);
    this.growing.delete(windowId);
    if (grown) this.deps.tabs.closeFloating(grown);
    this.waiting.delete(windowId);
  }

  /** "Open in Today": the page grows into the frame and becomes the top tab of the pinned tab's chord. */
  expand(w: AppWindow): void {
    const peek = this.open.get(w.id);
    if (!peek) return;
    this.open.delete(w.id);
    this.growing.set(w.id, peek.nodeId);
    w.growPeekToFrame(this.deps.animates(), () => {
      this.growing.delete(w.id);
      // Taken first: a growth whose end throws never leaves it for the next one's end (#470 r1, Fable's N1).
      const next = this.waiting.get(w.id);
      this.waiting.delete(w.id);
      const kept = this.grown(w, peek);
      if (next) this.openWaiting(w, next, kept);
    });
  }

  /**
   * A link asked for while the last page grew (#460). Peek opens over the pinned tab it came from, as every opening does
   * (browser.ts' onPeek): only if that's still the window's front tab. The page just kept is the front tab now, and a
   * card over it, a moment after, would cover what the person just chose (#470 r1, Fable's S1): so then, as when the
   * pinned tab isn't in front, a tab behind.
   */
  private openWaiting(w: AppWindow, next: { openerNodeId: NodeId; url: string; point: { x: number; y: number } | null }, kept: boolean): void {
    const opener = this.deps.tabs.get(next.openerNodeId)?.webContents;
    if (!kept && opener && w.activeTabContents === opener) this.show(w, next.openerNodeId, next.url, next.point);
    else this.deps.dispatch({ t: 'tab.open', windowId: w.id, url: next.url, background: true });
  }

  /** Open in Today's growth ended: Peek closes, and its page becomes the tab (or, gone meanwhile, is let go: #455). Kept? */
  private grown(w: AppWindow, peek: OpenPeek): boolean {
    w.closePeek();
    // Before its first page came, its address is where it's going (Neon's NSF2 on #323).
    const url = this.deps.tabs.floatingAddress(peek.nodeId);
    const sandbox = this.deps.tabs.floatingSandbox(peek.nodeId);
    const view = this.deps.tabs.adopt(peek.nodeId);
    // Its page gone by the end of the growth: no tab, and its floating page is let go (#455).
    if (!view) {
      this.deps.tabs.closeFloating(peek.nodeId);
      this.deps.changed();
      return false;
    }
    const contents = view.webContents;
    // A popup's page (#606, SF1): its mark goes with it, pending included (read before adopt let it go).
    this.deps.dispatch({
      t: 'tab.adopt',
      windowId: w.id,
      nodeId: peek.nodeId,
      chordId: peek.chordId,
      url: url ?? contents.getURL(),
      title: contents.getTitle(),
      live: liveOf(contents),
      ...(sandbox ? { sandbox } : {}),
    });
    this.deps.adopted(contents, peek.nodeId, w);
    this.deps.changed();
    return true;
  }
}
