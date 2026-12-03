/**
 * Tidying up (ARCHITECTURE.md §7, §9): every few minutes, and when the
 * computer wakes, Today tabs unused for longer than Settings allows go to the
 * archive, and background tabs unused for an hour go to sleep. On battery
 * they go to sleep after 15 minutes, and when the computer runs low on memory
 * (checked every 30 seconds) after 5. Tabs that are playing, using the camera or
 * microphone, sharing the screen or being shared, in picture-in-picture, or
 * where you chose to stay for unsaved changes (#144) are left alone.
 */
import { archiveCandidates, sleepCandidates, nodeIds, type ArchiveAfter, type Command, type LiveTab, type NodeId, type State } from '@chord/core';
import { powerMonitor } from 'electron';
import type { TabManager } from './tabs';

/**
 * A tab its state keeps awake, whatever its idle time: an agent working on it or holding it (S18), sound, picture in
 * picture, sharing its screen or shared, a count (unread messages) that would go stale, its page waiting for your answer (#240), or its developer tools open (as
 * in Chrome, sleeping would close them). Anything else that closes pages (a proxy change, #525) reloads these instead.
 */
export function keptAwake(live: LiveTab | undefined): boolean {
  return !!(live?.agent || live?.audible || live?.pip || live?.sharing || live?.shared || live?.badge != null || live?.asking || live?.devtools);
}

export interface IdleTiming {
  /** How often to look. */
  checkMs: number;
  /** How long a Today tab may sit unused for each setting (null: never archive). */
  archiveAfterMs(setting: ArchiveAfter): number | null;
  sleepAfterMs: number;
  /** How long a background tab may sit hidden on battery. */
  batterySleepAfterMs: number;
  /** How long a background tab may sit hidden while memory is low. */
  pressureSleepAfterMs: number;
  /** How often to ask whether memory is low. */
  memoryCheckMs: number;
}

export interface IdleDeps {
  state(): State;
  dispatch(command: Command): void;
  /** `sandboxed`: a popup's tab whose sandbox a fresh page would lose (#598): it never sleeps. */
  tabs: Pick<TabManager, 'loaded' | 'isPlaying' | 'inPictureInPicture'> & Partial<Pick<TabManager, 'sandboxed'>>;
  /** The tab's page was given the camera or microphone. */
  isCapturing(nodeId: NodeId): boolean;
  /** The computer is low on memory (memory.ts). */
  memoryLow(): boolean;
  /** The computer is running on its battery. */
  onBattery(): boolean;
  /** You chose to stay in the tab's page for its unsaved changes (#144): known, never asked here (leave-guard.ts). */
  unsaved?(nodeId: NodeId): boolean;
  /** An agent's tab its session runs at full speed (#358): awake, though its bar went quiet at 45 s (SF1 on #361). */
  agentFullSpeed?(nodeId: NodeId): boolean;
}

export class IdleKeeper {
  private timer: ReturnType<typeof setInterval> | undefined;
  private memoryTimer: ReturnType<typeof setInterval> | undefined;
  private checking = false;
  /** Waking up, or unplugged (hidden tabs may now be past the shorter wait): look now. */
  private readonly lookNow = () => void this.check();

  constructor(
    private readonly deps: IdleDeps,
    private readonly timing: IdleTiming,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.check(), this.timing.checkMs);
    // Low on memory: look now, with the shorter wait, rather than at the next regular check.
    this.memoryTimer = setInterval(() => {
      if (this.deps.memoryLow()) void this.check();
    }, this.timing.memoryCheckMs);
    powerMonitor.on('resume', this.lookNow);
    powerMonitor.on('on-battery', this.lookNow);
  }

  stop(): void {
    clearInterval(this.timer);
    clearInterval(this.memoryTimer);
    this.timer = undefined;
    this.memoryTimer = undefined;
    powerMonitor.off('resume', this.lookNow);
    powerMonitor.off('on-battery', this.lookNow);
  }

  /** Archive and put to sleep whatever has been idle long enough. */
  async check(now = Date.now()): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      const { state, dispatch, tabs, isCapturing } = this.deps;
      // What the engine says is busy now, plus the tabs found in picture-in-picture so far.
      const busy = new Set<NodeId>();
      const busyNow = () => {
        const out = new Set(busy);
        for (const id of nodeIds(state())) {
          const live = state().live[id];
          // What keptAwake names (an agent's, a count, devtools, sound, PiP, sharing), an agent's session's full speed, a page
          // playing or capturing, and a popup's tab whose sandbox a fresh page would lose (#598).
          if (keptAwake(live) || this.deps.agentFullSpeed?.(id) || tabs.isPlaying(id) || isCapturing(id) || tabs.sandboxed?.(id) || this.deps.unsaved?.(id)) out.add(id);
        }
        return out;
      };
      // Picture-in-picture means asking the page, so only for tabs that would otherwise go.
      const settings = state().settings;
      const afterMs = this.timing.archiveAfterMs(settings.archiveAfter);
      // Busy tabs are never archived either: an adopted popup's tab whose sandbox a fresh page would drop (#598) among
      // them (tabs.sandboxed, #605 r1, N3).
      // Asking takes a moment, in which you might have opened one of them, or a page started playing or sharing
      // it: check again, busy as things are then, before acting.
      const toArchive = () => archiveCandidates(state(), now, afterMs, busyNow());
      const archive = await this.withoutPictureInPicture(toArchive(), busy);
      const stillIdle = new Set(toArchive());
      const archived = archive.filter((id) => stillIdle.has(id));
      if (archived.length > 0) dispatch({ t: 'tab.archive', nodeIds: archived, reason: 'auto' });
      if (!state().settings.sleepTabs) return;
      const sleepAfterMs = Math.min(
        this.timing.sleepAfterMs,
        this.deps.onBattery() ? this.timing.batterySleepAfterMs : Infinity,
        this.deps.memoryLow() ? this.timing.pressureSleepAfterMs : Infinity,
      );
      const toSleep = () => sleepCandidates(state(), now, sleepAfterMs, tabs.loaded(), busyNow());
      const sleep = await this.withoutPictureInPicture(toSleep(), busy);
      const stillHidden = new Set(toSleep());
      for (const nodeId of sleep) if (stillHidden.has(nodeId)) dispatch({ t: 'tab.sleep', nodeId });
    } finally {
      this.checking = false;
    }
  }

  private async withoutPictureInPicture(ids: NodeId[], busy: Set<NodeId>): Promise<NodeId[]> {
    const out: NodeId[] = [];
    for (const id of ids) {
      if (await this.deps.tabs.inPictureInPicture(id)) busy.add(id);
      else out.push(id);
    }
    return out;
  }
}
