/**
 * Tabs you share with an outside agent (S18 M1e; mocks/agents-s18-m1.html §3).
 * In memory only, like the agents' chords: made with the first share, gone at
 * quit. A shared tab stays yours, in your chord: the agent can list it (`s1`…)
 * and read it (read_tab, tab_screenshot, read_form, page_diagnostics,
 * read_selection), never close or change it.
 *
 * Sharing ends when you stop it (the bar's Stop sharing, the tab menu, the
 * key), when the tab closes, when it leaves the site it was shared on (or goes
 * to one you keep private), when it stops being a tab of yours (moved to a
 * private window's chord), when it moves to other sign-ins (another chord's
 * profile, or its chord's own changing: #546), or when the agent goes.
 *
 * Each shared tab's bar says so (LiveTab.agent, state `shared`); a tab whose
 * page was made again (it slept) gets it back.
 */
import { isAgentChord, isNeverReadable, nodeOf, SHARED_ACTING_RELEASED, type Command, type NodeId, type State, type TabNode } from '@chord/core';
import { loginSite } from '@chord/core/password-sites';
import type { Change } from '../store';

export interface AgentSharesDeps {
  store: { readonly state: State; dispatch(command: Command): void; subscribe(listener: (change: Change) => void): () => void };
  neverSites(): readonly string[];
  /** A share ended: the agent's ref for the tab says so from now on. */
  ended?(nodeId: NodeId, agentId: string): void;
  /**
   * S20 (#578): the agent's right to act in the tab ended (Read only, Stop, the share ending): its lease there drains
   * (control/user-watch.ts' revokeUserLease), whose failHeld ends *Allow until done* there (gate 7).
   */
  actEnded?(nodeId: NodeId, agentId: string): void;
  /**
   * S20 (#578): acting in the tab paused (your hand there): *Allow until done* ends (gate 7), only while the agent's own
   * lease is on there (never another's, the assistant chat's). With no lease on, #218's own grant set for the share
   * must be cleared in actOff and pauseActing.
   */
  actPaused?(nodeId: NodeId, agentId: string): void;
}

/** S20 (#578): what an agent may do in a tab shared with it: read only, act, or act once you let it continue. */
export type SharedActing = 'read' | 'act' | 'paused';

/** Who a tab is shared with. */
export interface SharedWith {
  agentId: string;
  name: string;
  /** The agent's chord, if it has one (the bar's). */
  chordId: string;
}

interface Share extends SharedWith {
  /** The site it was shared on: leaving it ends the share. */
  site: string;
  /** The sign-ins it was shared with (its chord's profile): other sign-ins end the share (#546). */
  profileId: string;
  /** S20 (#578): the agent may act here (never by default, never kept past the share). */
  act: boolean;
  /**
   * S20 (#578, gate 8 and SF-C): acting paused by your hand in the tab. Acting tools are refused at once, reads go on.
   * Only continueActing lifts it: never leaving the tab, a reload, or the tab showing again.
   */
  paused: boolean;
}

/**
 * A web address's site: its registrable domain by the Public Suffix List with private suffixes on (#97), as a saved
 * sign-in's is (`example.co.uk` for www.example.co.uk; `alice.github.io` and `bob.github.io` are two sites), or an
 * address or a single-label host with its port. Null for anything but http and https.
 */
export function siteOfUrl(url: string): string | null {
  return /^https?:/i.test(url) ? loginSite(url) : null;
}

/** Whether a tab of yours can be shared now: a web page of your own chord (not a private window's), on a site you don't keep private. */
export function shareable(state: State, nodeId: NodeId, neverSites: readonly string[]): boolean {
  const node = nodeOf(state, nodeId);
  if (node?.kind !== 'tab' || isAgentChord(state, node.chordId)) return false;
  const chord = state.chords[node.chordId];
  if (!chord || chord.private) return false;
  return siteOfUrl(node.url) !== null && !isNeverReadable(node.url, neverSites);
}

export class AgentShares {
  private readonly shares = new Map<NodeId, Share>();
  private readonly unsubscribe: () => void;

  constructor(private readonly deps: AgentSharesDeps) {
    this.unsubscribe = deps.store.subscribe((change) => {
      if (this.shares.size === 0) return;
      if (!change.patches.some((p) => p.path[0] === 'nodes' || p.path[0] === 'live' || p.path[0] === 'chords' || p.path[0] === 'settings')) return;
      this.settle();
    });
  }

  /** Share it (in place of any agent it was shared with). False if it can't be. */
  share(nodeId: NodeId, agent: SharedWith): boolean {
    const state = this.deps.store.state;
    if (!shareable(state, nodeId, this.deps.neverSites())) return false;
    const node = nodeOf(state, nodeId) as TabNode;
    const site = siteOfUrl(node.url)!;
    // Another agent, or another site (#580 round 2): the share before it ends, its right to act with it.
    const before = this.shares.get(nodeId);
    if (before && (before.agentId !== agent.agentId || before.site !== site)) this.end(nodeId);
    // Shared again with the same agent on the same site: its right to act, and its pause, stay as they were.
    const kept = this.shares.get(nodeId) ?? null;
    this.shares.set(nodeId, { ...agent, site, act: kept?.act ?? false, paused: kept?.paused ?? false, profileId: state.chords[node.chordId]!.profileId });
    this.showBar(nodeId);
    return true;
  }

  unshare(nodeId: NodeId): void {
    if (this.shares.has(nodeId)) this.end(nodeId);
  }

  /** How many tabs are shared now. */
  get count(): number {
    return this.shares.size;
  }

  /** The site a tab was shared on (nothing from another site is ever read from it); null if it isn't shared. */
  siteOf(nodeId: NodeId): string | null {
    return this.shares.get(nodeId)?.site ?? null;
  }

  /** Who the tab is shared with, if anyone. */
  sharedWith(nodeId: NodeId): SharedWith | null {
    const share = this.shares.get(nodeId);
    return share ? { agentId: share.agentId, name: share.name, chordId: share.chordId } : null;
  }

  /** Every shared tab, with the agent it's shared with (its name): what a toast compares before and after (#548 r2). */
  sharedNames(): ReadonlyMap<NodeId, string> {
    return new Map([...this.shares].map(([id, s]) => [id, s.name]));
  }

  /** S20 (#578): what the agent may do in the tab; `read` for a tab not shared, or with SHARED_ACTING_RELEASED off. */
  acting(nodeId: NodeId): SharedActing {
    const share = this.shares.get(nodeId);
    if (!SHARED_ACTING_RELEASED || !share?.act) return 'read';
    return share.paused ? 'paused' : 'act';
  }

  /**
   * S20 (#578): let the agent act in the shared tab, or not (Read only). Off ends acting in the same change: its lease
   * drains, *Allow until done* ends. False if the tab isn't shared, or SHARED_ACTING_RELEASED is off.
   */
  letAct(nodeId: NodeId, on: boolean): boolean {
    const share = this.shares.get(nodeId);
    if (!SHARED_ACTING_RELEASED || !share) return false;
    if (on) {
      // Already let in: a pause stays (only continueActing lifts it).
      if (share.act) return true;
      share.act = true;
      share.paused = false;
      return true;
    }
    if (share.act) this.actOff(nodeId, share);
    return true;
  }

  /** S20 (#578): your hand in the tab pauses acting there (gate 8). False if it wasn't acting. */
  pauseActing(nodeId: NodeId): boolean {
    const share = this.shares.get(nodeId);
    if (!SHARED_ACTING_RELEASED || !share?.act || share.paused) return false;
    share.paused = true;
    this.deps.actPaused?.(nodeId, share.agentId);
    return true;
  }

  /** S20 (#578): *Let … continue*, the tab's own bar's: the only way the pause lifts. False if it wasn't paused. */
  continueActing(nodeId: NodeId): boolean {
    const share = this.shares.get(nodeId);
    if (!SHARED_ACTING_RELEASED || !share?.act || !share.paused) return false;
    share.paused = false;
    return true;
  }

  /** The tabs shared with an agent, in the order they were shared. */
  tabsOf(agentId: string): NodeId[] {
    return [...this.shares].filter(([, s]) => s.agentId === agentId).map(([id]) => id);
  }

  /** The agent's connection ended: its shares end too. */
  agentGone(agentId: string): void {
    for (const id of this.tabsOf(agentId)) this.end(id);
  }

  /** The agent made its chord: the bar's "Let … continue" (when it's stopped) names it. */
  chordMade(agentId: string, chordId: string): void {
    for (const [id, share] of this.shares) {
      if (share.agentId !== agentId || share.chordId === chordId) continue;
      share.chordId = chordId;
      this.showBar(id);
    }
  }

  dispose(): void {
    this.unsubscribe();
    for (const id of [...this.shares.keys()]) this.end(id);
  }

  /** After a change: shares whose tab closed, left its site or its sign-ins, or stopped being yours end; a bar lost with its page comes back. */
  private settle(): void {
    const state = this.deps.store.state;
    for (const [id, share] of [...this.shares]) {
      const node = nodeOf(state, id);
      const stays =
        node?.kind === 'tab' &&
        shareable(state, id, this.deps.neverSites()) &&
        siteOfUrl(node.url) === share.site &&
        state.chords[node.chordId]?.profileId === share.profileId;
      if (!stays) this.end(id);
      // Only a bar lost with its page comes back: another's on the tab (the assistant acting there) stays until it clears it.
      else if (state.live[id] && !state.live[id]!.agent) this.showBar(id);
    }
  }

  private showBar(nodeId: NodeId): void {
    const share = this.shares.get(nodeId);
    const live = this.deps.store.state.live[nodeId];
    if (!share || !live) return;
    const agent = { name: share.name, chordId: share.chordId, state: 'shared' as const };
    const now = live.agent;
    if (now && now.state === 'shared' && now.name === agent.name && now.chordId === agent.chordId) return;
    this.deps.store.dispatch({ t: 'tab.live', nodeId, live: { agent } });
  }

  private actOff(nodeId: NodeId, share: Share): void {
    share.act = false;
    share.paused = false;
    this.deps.actEnded?.(nodeId, share.agentId);
  }

  private end(nodeId: NodeId): void {
    const share = this.shares.get(nodeId);
    if (!share) return;
    // Its right to act goes first, in the same change (#219: no step after it, the lease drains).
    if (share.act) this.actOff(nodeId, share);
    this.shares.delete(nodeId);
    if (this.deps.store.state.live[nodeId]?.agent?.state === 'shared') this.deps.store.dispatch({ t: 'tab.live', nodeId, live: { agent: null } });
    this.deps.ended?.(nodeId, share.agentId);
  }
}

/**
 * #548 r2: the agents whose shares ended between two looks (`sharedNames`), once each, in order: a sign-ins change's
 * toast says so (only when one ended).
 */
export function sharesEnded(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): string[] {
  const names: string[] = [];
  for (const [id, name] of before) if (!after.has(id) && !names.includes(name)) names.push(name);
  return names;
}

/** #548 r2: "no longer shared with Codex" (or "Codex and Claude Code"), for a toast's clause; '' when none ended. */
export function noLongerShared(names: readonly string[]): string {
  if (!names.length) return '';
  const who = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`;
  return `no longer shared with ${who}`;
}
