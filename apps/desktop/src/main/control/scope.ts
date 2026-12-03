/**
 * What a front door gives the control layer (S18 M1a): who the agent is (its
 * gate), the tabs it can see, its refs for them, and its rules for reading.
 * The assistant's is assistant/scope.ts (a chat's scope, its attached tabs and
 * readNeedsApproval); outside agents' comes in M1's later slices (their Agent
 * chord and the tabs shared with them).
 */
import type { ApprovalKind, AssistantFillCard, AssistantFormRead, AssistantFrom, AssistantToolName, BarDoing, ElementRefs, NodeId, SendsLater, TabNode, TabRefs } from '@chord/core';
import type { ControlAgent } from './gate';

/** A tool's answer to the model. */
export interface ToolOutput {
  text?: string;
  /** Screenshots, for providers that take images through their CLI. */
  image?: { data: string; mimeType: string; width?: number; height?: number };
  isError?: boolean;
  /**
   * Every address whose text is in it (S23: what a chat's answer came from, and what a cloud app may be given): the tab's as
   * Chord knows it, the page's before and after the read, and the read's own. Chord's words alone: none. **Absent is unknown,**
   * the worst case wherever it's asked, so a tool that forgets it never passes for one that read nothing. An outline, a picture
   * and what an action says are unknown until the frames in them are listed (S23 slice 3).
   */
  from?: AssistantFrom;
}

/** A PDF read for an agent: later ranges reuse it, and the assistant's citations find their page in it. */
interface PdfRead {
  url: string;
  pages: string[];
  totalPages: number;
  text: string;
  /** Where it was downloaded from: the tab's address, and where that led. */
  from: AssistantFrom;
}

/** What an agent's tools remember between calls. */
export interface ToolMemory {
  /** PDFs read, per tab, oldest first. */
  pdfs: Map<NodeId, PdfRead>;
  /** The last form read (read_form): its fields by Chord's ids, and the page's token for that read. */
  form: { nodeId: NodeId; token: string; read: AssistantFormRead } | null;
  /** Chord's next field id: ids never repeat, so one from an earlier read is caught, not taken for another field. */
  nextField: number;
  /** Tabs it read: the assistant shows a badge on them in the sidebar. */
  read: Set<NodeId>;
  /**
   * Where those reads were, by origin (the assistant: a tab read on one site and acted on after it went to another is
   * reading elsewhere: Neon's B3 on #151). Absent for outside agents.
   */
  readFrom?: Set<string>;
  /** Tabs list_tabs named (the assistant: their titles and sites are read from elsewhere too). Absent for outside agents. */
  listed?: Set<NodeId>;
  /** Each tab's element refs (snapshot, M2b): only the latest snapshot's are good. Made with a tab's first snapshot. */
  elements?: Map<NodeId, ElementRefs>;
  /**
   * #143: tabs whose last step's sends still wait on the user's card after its call answered at its deadline
   * (callDeadlineMs): no other action there until it's answered. Absent where calls have no deadline (the assistant).
   */
  sendsWaiting?: Set<NodeId>;
  /**
   * #143: what became of those sends (HandedOver's settle), for the agent's next result: each with the token of the call
   * that handed over (callToken), so that call's own answer never carries its outcome beside its *waits*.
   */
  later?: { from: object | undefined; entry: SendsLater }[];
}

/**
 * Acting on pages (S18 M2c): what a front door that lets its agent act gives the tools. Outside agents' scope has it;
 * the assistant's gets it in M2e. Absent, the acting tools are unknown.
 */
export interface ActHost {
  /** Why this tab can't be acted on (a tab shared with it is read-only), or null. */
  mayAct(node: TabNode): string | null;
  /** The site an address is on (its registrable domain, as sharing's), or null for what isn't a web page. */
  siteOf(url: string): string | null;
  /** The user said *Always on this site* for good (the agent's allowance), so it acts there without asking. */
  siteAllowed(site: string): boolean;
  /** *Always on this site* was answered: keep it with the agent's allowance. */
  keepSite(site: string): void;
  /** What the bar says the agent is doing on the tab (core's barDoing), or null when it's done. */
  doing(nodeId: NodeId, doing: BarDoing | null): void;
  /**
   * A tab of yours (the assistant, S18 M2e-2a): the tab's debugger and send hold for the action (control/user-watch.ts),
   * begun before it (null, or why not) and ended after it. Absent: an agent's own tab, which has them for its life.
   */
  lease?: {
    /** `going`: where navigate or back is about to load (#607: counted among the tab's sites). */
    begin(node: TabNode, going?: string): Promise<string | null>;
    end(node: TabNode): void;
    /** navigate or back is going to `url` (M2e-2c): a page there sending the tab to another site asks, as leaving does. */
    going(node: TabNode, url: string): void;
  };
  /** Going from `from` to `to` leaves the site (the assistant in a tab of yours, M2e-2c, B3): asks every time, showing the address. */
  leaving?(from: string, to: string): boolean;
  /**
   * The chat read something besides this tab as it is (`url` the page's address now): what it types is shown first, and
   * every address it goes to (the assistant: M2e-2c, B3; Neon's B3 and Claude's C-B3 on #151).
   */
  typeAsks?(node: TabNode, url: string): boolean;
  /**
   * What the page did in response that was caught since the last result there (a dialog answered Cancel, a picker or a
   * window refused, unsaved changes keeping the page), taken: the next result says it (Claude's S1, round 2 of #150).
   * #348: split by `since`, when the step began (control/stamp.ts; Infinity: it never leased): its own, and earlier.
   */
  caught?(node: TabNode, since: number): CaughtNotes;
  /** #348: what the step left to settle there said first (the clipboard put back), before its notes are taken. */
  settle?(node: TabNode): Promise<void>;
}

/** #348: a step's notes: its own (from its start on), and those from before it (a late one, an earlier message's). */
export interface CaughtNotes {
  caught: string[];
  earlier: string[];
}

/** propose_fill's card, which only a front door with a place to show it offers. */
export interface FillProposals {
  /** Why no card can be shown now (one was this turn already), or null. */
  refuse(): string | null;
  show(node: TabNode, card: AssistantFillCard, form: NonNullable<ToolMemory['form']>): Promise<void>;
}

export interface ControlScope {
  /** The agent's gate: its states, grants, cards and Stop. */
  readonly agent: ControlAgent;
  /** M2's tools (core's ACTION_TOOLS: snapshot, then acting) are offered here: a build that has them (agentActions). */
  readonly actions?: boolean;
  readonly refs: TabRefs<NodeId>;
  readonly memory: ToolMemory;
  /** Addresses a refusal may name that aren't the tab's it's about (the assistant's: the tab it may act in). */
  names?(): readonly string[];
  /** Every tool refused, and why (the assistant reading nothing), or null. */
  off(): string | null;
  /** The tabs it can see (list_tabs), and whether each was given to it (attached, shared). */
  tabs(): { node: TabNode; given: boolean }[];
  /** read_selection's tab when none is named. */
  defaultTab(): TabNode | null;
  /** A tab may be read at all: never a private window, a Chord page or a *Never* site. */
  readable(node: TabNode): boolean;
  /**
   * Whether the tab may be read at this address too (a redirect, the page moving on while it's read); absent, any
   * address `readable` allows. An outside agent's shared tab: only on the site it was shared on.
   */
  siteOk?(node: TabNode, url: string): boolean;
  /** Why `readable` (or `siteOk`) said no, where the scope has its own words (an outside agent's: the user stopped sharing it); absent, the *never* refusal. */
  whyNot?(node: TabNode): string | null;
  /** The *Never* list, for addresses a read ends up at (a PDF's redirects, a frame inside the page). */
  neverSites(): readonly string[];
  /**
   * The card this read needs first, or null (`node` null: list_tabs and searches). The scope
   * decides its kind and its subject, what an *always* answer covers.
   */
  needsCard(tool: AssistantToolName, node: TabNode | null): { kind: ApprovalKind; subject: string } | null;
  /**
   * Whether forms and diagnostics may look at this tab now: null, or the refusal. The assistant
   * allows only the tab on screen where the message came from; outside agents their own and shared tabs.
   */
  mayInspect(node: TabNode, tool: 'read_form' | 'propose_fill' | 'page_diagnostics'): string | null;
  /** How long a call waits on a card before it answers *waiting* (outside agents: CONTROL_WAIT_MS); absent, as long as it takes. */
  readonly cardWaitMs?: number;
  /**
   * How long a Send data card waits (absent: cardWaitMs). Never cut by a call's budget for cards (#143; Neon's review
   * of M2g-1, B2): no answer drops what the page sent, so it always gets its full wait.
   */
  readonly sendWaitMs?: number;
  /**
   * #143: how long this call may take, from its start, before it answers (outside agents: what's left of
   * CALL_WAIT_MS, under every client's own timeout). A Send data card still up then stays up for its own wait
   * (sendWaitMs, unchanged for the user); the call answers that the step ran and what it sent waits (ACT_SENDS_WAITING),
   * and the card's outcome comes with the next result (memory.later). Absent: the call waits for its cards.
   */
  readonly callDeadlineMs?: number;
  /** #143: this call's own token (outside agents: one per tools/call), for memory.later. */
  readonly callToken?: object;
  /** wait_for is offered (outside agents alone: Neon's round 1 of M2g-1, B-4); absent, it's refused as no such tool. */
  readonly waits?: boolean;
  /**
   * navigate's `snapshot: true` (S18 M2g-2 slice 3a, #204): the page's outline with its answer. Outside agents always (and
   * open_tab's); the assistant behind its own flag (assistantGoOutline). Absent, the parameter does nothing.
   */
  readonly outlineOnGo?: boolean;
  /**
   * read_tab's range when no length is asked for (S18 M2g-2, #206): outside agents' AGENT_READ_DEFAULT; absent, the most
   * it may be (ASSISTANT_READ_MAX), as the assistant reads.
   */
  readonly readDefault?: number;
  /**
   * Parts of a page read by their container refs (S18 M2g-2, #207): snapshot gives regions, articles, landmarks, forms
   * and tables a `c` ref, and read_tab reads one by it. Outside agents; absent, none are given.
   */
  readonly boxes?: boolean;
  /**
   * find, flat (S18 M2g-2, #208): at most 20 matches, one line each with the item it's in; none, the nearest names; never
   * a baseline. Outside agents with M2's tools; the assistant behind its own flag (assistantFlatFind). Absent: find as it was.
   */
  readonly findFlat?: boolean;
  /** No diff after an action (batch's steps but its last: one diff for the whole batch, M2g-1). */
  readonly noDiff?: boolean;
  /** A line in what the agent did (the assistant's chat). Not called once the call was stopped. */
  activity(tool: string, summary: string, detail: string, ok: boolean): Promise<void>;
  /** search_history and search_archive, already kept to what may be read; absent, they're not offered. */
  search?(tool: 'search_history' | 'search_archive', query: string): Promise<Record<string, string>[]>;
  /** propose_fill; absent, it's not offered. */
  fills?: FillProposals;
  /** Acting on pages (M2c); absent, the acting tools aren't offered. */
  act?: ActHost;
}
