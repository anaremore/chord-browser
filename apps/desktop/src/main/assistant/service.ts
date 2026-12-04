/**
 * The assistant in main (ARCHITECTURE.md §11): threads per chord, provider sessions,
 * Chord's tools with their tiers, scope and approvals, and what each window's
 * panel shows. Chord's transcript (chord-data, migration 9) is the source of
 * truth; a provider's session is a cache that's resumed when it still works
 * and replaced when it doesn't, the new one given the chat's newest turns as
 * untrusted data with the next message.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CONTROL_REFUSALS, ACT_REFUSALS,
  sitesBehind,
  appOf,
  everyTurn,
  fromOf,
  isItem,
  joinFrom,
  resultMayGo,
  marks,
  marksOf,
  sameFrom,
  savedApps,
  sessionsOf,
  stayedHere,
  withoutGiven,
  withApp,
  type AssistantFrom,
  type AssistantSent,
  agentChords,
  barAddress,
  wholeAddress,
  barDoing,
  CONTROL_WAIT_MS,
  sendTitle,
  splitOf,
  shownTabs,
  stepDanger,
  stepHint, stepTitle,
  type AssistantActCard,
  children,
  nodesOfChord,
  ASSISTANT_MAX_IMAGES,
  ASSISTANT_MAX_PROCESSES,
  ASSISTANT_PROCESS_IDLE_MS,
  ASSISTANT_CLIS,
  ASSISTANT_PROVIDER_NAMES,
  ASSISTANT_PROVIDERS,
  agentActions,
  assistantTools,
  assistantInstructions,
  assistantPruneBefore,
  fieldCount,
  fillChangedNote,
  fillWrites,
  isNeverReadable,
  localPart,
  newCloudChat,
  plantedWith,
  type LocalPart,
  samePage,
  nameTabs,
  pdfPageOf,
  pdfPageUrl,
  screenshotFilename,
  TabRefs,
  attachesTabOnScreen,
  earlierTurns,
  splitCitations,
  stripCitations,
  textFragmentUrl,
  threadTitle,
  threadToShow,
  toolResult,
  userTurnText,
  uuidv7,
  nodeOf,
  nextReplyText,
  replyBlockStart,
  nodeList,
  sameBytes,
  type AssistantAttachment,
  type AssistantCli,
  type AssistantCitation,
  type AssistantImage,
  type AssistantImageMaking,
  type AssistantTabName,
  type AssistantContextUsage,
  type AssistantFillCard,
  type AssistantMessage,
  type AssistantMessageBody,
  type AssistantProvider,
  type AssistantScope,
  type AssistantThread,
  type AssistantToolSpec,
  type NodeId,
  type TabNode,
  type WindowId,
  assistantGoOutline,
  assistantFlatFind,
} from '@chord/core';
import type { AssistantAction, AssistantBehind, AssistantView, Toast } from '@chord/ipc';
import { durations, easing } from '@chord/tokens';
import { app, clipboard, ClipboardItem, nativeImage, net, type WebContents } from 'electron';
import { pathToFileURL } from 'node:url';
import type { Browser } from '../browser';
import { send } from '../ipc';
import type { Persistence } from '../persistence';
import { pageOf } from '../view-page';
import type { SessionEvents, CloudSession, LocalSession, MadeImage, ProviderError, SessionImage, ToolOutput } from './adapter';
import { ClaudeSession } from './claude';
import { CodexSession } from './codex';
import { OllamaSession } from './ollama';
import { claudeConfigDir, claudeProjectFolder, detect, detectInWsl, detectOllama, mayBeInWsl, notInstalled, ollamaBase, openSignIn, rememberedInWsl, type Detected, type Launch, type ProviderStatus } from './detect';
import { ControlAgent, type ControlCard } from '../control/gate';
import { controlPage } from '../control/page';
import type { FillOutcome } from '../control/forms';
import type { ControlScope } from '../control/scope';
import { runControlTool } from '../control/tools';
import { AssistantImages, imageInfo, newImageId } from './images';
import { requestForCloud, resultForCloud, toCloud, WITHHELD, type CloudResult } from './to-cloud';
import { asWslTarget, defaultWslDistro, removeInWsl, wslClaudeSessionPaths, type WslTarget } from './launch';
import { duetScope, USER_TAB_REFUSALS, type DuetChat, type DuetHost } from './scope';
import { siteOfUrl } from '../agents/shares';
import { shownOrigin, type SendHoldDeps } from '../control/sends';
import { buildActs } from './preview';
import { dropAgentGuard } from '../control/page';
import { reachSiteOf, type ReachConflict } from '../control/reach';
import { beginUserAction, endUserLease, userTabMemberInput, onUserLeaseEnd, userLeaseOwner, userTabActing, userTabGoing, userTabPutBack, type UserTabNote } from '../control/user-watch';
import { tabTripped } from '../control/frame-sends';
import { onNeverSite } from '../agents/scope';
import { stamp } from '../control/stamp';

type Decision = 'once' | 'thread' | 'always' | 'denied';

/** An image for the assistant, as a pasted image or a screenshot brings it: the picture for the model, and a thumbnail. */
export interface ImageInput {
  mime: AssistantImage['mime'];
  width: number;
  height: number;
  bytes: Uint8Array;
  thumb: Uint8Array;
}

/** One waiting in the composer: kept in memory until its message is sent. */
interface PendingImage {
  image: AssistantImage;
  bytes: Buffer;
  thumb: Buffer;
  /** Whose page it shows (S23). */
  from: AssistantFrom;
}

/**
 * A chat. As the control layer's agent (DuetChat), it has its refs, attached
 * tabs, gate (grants, cards, Stop) and what its tools remember (PDFs read, the
 * last form, tabs read: a badge in the sidebar while it's open).
 */
interface ThreadState extends DuetChat {
  /** This chat's own name while Chord runs, from before its first message gives it an id: no other chat has it. */
  name: string;
  messages: AssistantMessage[];
  queue: string[];
  /** Each queued message's attachments, taken when it was sent (S18 M2e-1: never what's on screen when it goes). */
  queuedWith: AssistantAttachment[][];
  /** Each queued message's tab on screen as it was sent (S18 M2e-2a): the one it may act in. */
  queuedTab: DuetChat['actTab'][];
  /** Their images, taken out of the box as each was sent (#710): never another message's, nor another chat's. */
  queuedImages: PendingImage[][];
  /** What each one's words and images came from, where Chord put them in the box (S23). */
  queuedFrom: AssistantFrom[];
  /** What its app has been told, being saved: one at a time, each before the app is given it (`tell`). */
  telling: Promise<boolean>;
  /** The message being given to an app, until it went or what it wrote down is taken back: the next one goes by what's left. */
  giving: Promise<void>;
  /**
   * What each window's message box has for this chat, beside its text: images for the next message, and tabs added to it.
   * The chat's own, as its draft is: another chat's box never has them.
   */
  box: Map<WindowId, { images: PendingImage[]; tabs: NodeId[] }>;
  /** The delivery under way of the message being answered (`deliver`): a newer one takes its place. */
  delivering: symbol | null;
  /** A message is on its way to being answered, its reply not showing yet: the next one waits its turn. */
  sending: boolean;
  /** Deleted, or cleared with the others (`end`): also when that failed, and the chat is read again as another of these. */
  over: boolean;
  /** Over a new chat: that the one before couldn't be deleted. */
  undeleted: string | null;
  /** The page Chord itself may read on in, with no card of its own for each part (a local model's long pages: S21). */
  readingOn: { nodeId: NodeId; url: string } | null;
  streaming: AssistantMessage | null;
  /** Show me on an acting card, by its message id: outlines the element in its page. */
  shows: Map<string, () => void>;
  /** Tabs this chat holds (or held, until their tail ends) a lease on: Stop and your input let them all go. */
  leased: Set<NodeId>;
  /** Each user message's tab on screen as it was sent: Retry and Make with Codex act there, never where you are now. */
  sentTabs: Map<string, DuetChat['actTab']>;
  /** *Allow for this chat* on a send card, per tab: origins its sends go to without a card until the chat ends (sends.ts' kept). */
  sendGrants: Map<NodeId, Set<string>>;
  /** Your key or click ended this message's acting before it acted: said at its first refused step (sayStopped). */
  stopUnsaid: boolean;
  /** What of yours stopped its acting (a key and its code, a click, Back…), said with *Stopped: you used the tab*. */
  stoppedBy: string | null;
  /**
   * What the lease caught in each tab since its last result there (said in the next one), each with when (#348), and
   * how many times past the cap (#371).
   */
  caught: Map<NodeId, CaughtNote[]>;
  /** #371, #398: each tab's note rows in the chat (since your last message: the ones a repeat may count on). */
  noteRows: Map<NodeId, NoteRow[]>;
  /** #398: each tab's row of how many more notes came, past NOTE_ROWS since your last message. */
  moreRows: Map<NodeId, NoteRow>;
  /** #395: when each tab's current lease began (control/stamp.ts): a repeat past the cap folds only onto one since. */
  leaseStarts: Map<NodeId, number>;
  /** Each action under way in a tab, its own end (user-watch's UserAction), oldest first. */
  actionEnds: Map<NodeId, (() => void)[]>;
  startedAt: number | null;
  /** A local model is being loaded into memory for this reply (S21): its name, and its size when it's known. */
  loading: AssistantView['loading'];
  /** Approval cards in the chat, by message id: the gate's card, answered from the panel. */
  pending: Map<string, (decision: Decision) => void>;
  /** Shown between messages after a resume fell back to a summary, or the provider changed. */
  pendingDivider: string | null;
  /** It was with a model on this computer, all of it or part (S21: core's localPart): never goes on with a cloud app. */
  local: LocalPart | null;
  /** A new chat begun by picking a cloud app in one that was local: that app, for this chat alone, and how much was local. */
  picked: { provider: AssistantProvider; model: string | null; after: LocalPart } | null;
  lastError: ProviderError | null;
  /** How full the provider's context is, as its CLI last reported (the panel's meter). */
  context: AssistantContextUsage | null;
  /** Images Codex made that are still being written: the reply is kept only once they're on disk. */
  saving: Set<Promise<void>>;
  /** Fill cards waiting for you, by message id: the read they're for (the card in the panel holds the values). */
  fills: Map<string, NonNullable<DuetChat['form']>>;
  /** The reply that showed a fill card: one card for each message you send. */
  fillTurn: string | null;
  /** Its scope in the control layer, made once. */
  scope: ControlScope | null;
}

/** A fill's Undo, by its toast's token. */
interface FillUndo {
  state: ThreadState;
  messageId: string;
  windowId: WindowId;
  nodeId: NodeId;
  url: string;
}

/** Undo tokens kept for fill toasts. */
const FILL_UNDOS = 30;

/** Why Fill wrote nothing (the page adapter's fillForm answers), as the card says it. */
const FILL_PROBLEMS: Record<Exclude<FillOutcome, { ok: true }>['why'], string> = {
  navigated: 'The page moved on since the form was read, so nothing was filled. Ask again.',
  gone: 'The form isn’t on the page any more, so nothing was filled.',
  changed: 'The form changed since it was read, so nothing was filled. Ask again.',
  'no-answer': 'The page didn’t answer in time, so Chord can’t say what went in. Check the form.',
};

const listOrNull = (from: AssistantFrom): readonly string[] | null => (from === 'unknown' ? null : from);

/** A message without its marks, which the panel has no use for, and which can be long: the same object while it hasn't changed. */
const shownAs = new WeakMap<AssistantMessageBody, AssistantMessageBody>();
function forPanel(message: AssistantMessage): AssistantMessage {
  if (message.body.role !== 'user' && message.body.role !== 'assistant') return message;
  let body = shownAs.get(message.body);
  if (!body) {
    const { by: _by, from: _from, sent: _sent, ...rest } = message.body;
    shownAs.set(message.body, (body = rest as AssistantMessageBody));
  }
  return { ...message, body };
}

/** A message as chord-data keeps it: a fill card's values stay in memory (D16). */
function saved(message: AssistantMessage): AssistantMessage {
  if (message.body.role !== 'tool' || !message.body.fill) return message;
  const { fill: _fill, ...body } = message.body;
  return { ...message, body };
}

/** Where the assistant's images go when you save one: Downloads, listed as a finished download. */
export interface AssistantFiles {
  save(filename: string, bytes: Uint8Array, mime: string): Promise<void>;
}

/** WSL installs as panel.json keeps them, so a WSL-only setup is ready at launch without starting WSL. */
type SavedWsl = Partial<Record<AssistantProvider, { status: ProviderStatus; target: WslTarget }>>;

interface Panel {
  open: boolean;
  /** The current tab chip was removed for this tab. */
  removedCurrent: NodeId | null;
}

/** What a session is answering: its events count only for that reply, never for one another session has by then. */
interface Turn {
  readonly app: AssistantProvider;
  reply: string | null;
  /** Chord let go of it (another app was picked, it made room): its saved session isn't the chat's any more. */
  dropped: boolean;
  /** Its session has the chat's turns: it goes on with a saved one, or it was given them with its first message. */
  seen: boolean;
  /** Its saved session's id, kept for the chat only once it has the turns: one that's gone on with later counts as having them. */
  sessionId: string | null;
  /** The id of the copy the app may have of it, known before the app says it (Claude Code is told which to use). */
  copy: string | null;
  /** The chat has been saved with that id. Never worked out from the chat in memory: it can be read again while its session goes on. */
  kept: boolean;
  /** Its app has ended, and writes nothing more. */
  readonly exited: Promise<void>;
  readonly exit: () => void;
}

const newTurn = (app: AssistantProvider, reply: string | null, seen: boolean, copy: string | null): Turn => {
  const { promise: exited, resolve: exit } = Promise.withResolvers<void>();
  return { app, reply, dropped: false, seen, sessionId: null, copy, kept: seen, exited, exit };
};

/** An app's copy of a chat that nothing uses any more: its chat went, or goes on with another. */
interface LeftCopy {
  provider: AssistantCli;
  id: string;
  /** The chat (or an Effects request) whose app may not have ended yet, and still write it. Not kept: by the next launch it has. */
  chat?: string;
}
/** Read from panel.json, which anything can have written: no more than this, and only what could be one. */
const LEFT_READ = 10_000;
const leftCopies = (raw: unknown): LeftCopy[] =>
  (Array.isArray(raw) ? (raw as (Partial<LeftCopy> | null)[]) : []).flatMap((c) => ((c?.provider === 'claude' || c?.provider === 'codex') && typeof c.id === 'string' && SESSION_ID.test(c.id) ? [{ provider: c.provider, id: c.id }] : [])).slice(-LEFT_READ);
/** A saved session's id, as both apps make them: what goes into a path, so nothing else does. */
const SESSION_ID = /^[A-Za-z0-9-]{8,80}$/;
/** How long an app that was let go of may take to end before its copy is deleted anyway: it's killed long before. */
const EXIT_MS = 10_000;

/** A message that's ready for its app, with what it came from and where it goes saved. */
interface Going {
  send(): void;
  /** It didn't go after all (its session was let go of as it was saved). */
  undo(): void;
}

interface Live {
  session: CloudSession | LocalSession;
  /** The chat as it was in memory when it began, which is where it answers. */
  state: ThreadState;
  turn: Turn;
  lastUsed: number;
  idle: ReturnType<typeof setTimeout> | undefined;
}

const THREADS_IN_MENU = 12;
/** What a chat's links may open: web pages, nothing else. */
const WEB_PAGE = /^https?:\/\/[^\s/]/i;
/** Development and tests: a shorter idle window, so "start fresh, offer Continue" can be seen. */
const IDLE_MS = (!app.isPackaged && Number(process.env['CHORD_ASSISTANT_IDLE_MS'])) || undefined;
const PUSH_MS = 33;
/** How often a message looks for its session again, when the chat's app changes each time it has one. */
const DELIVERIES = 5;

/** navigate's snapshot: true for this build (S18 M2g-2 slice 3a): its tools, its instructions and its scope, alike. */
const goOutline = (): boolean => assistantGoOutline({ packaged: app.isPackaged });
/** The flat find for this build (S18 M2g-2, #208): its scope's. */
const flatFind = (): boolean => assistantFlatFind({ packaged: app.isPackaged });

export class AssistantService {
  private statuses: Partial<Record<AssistantProvider, ProviderStatus>> = {};
  /** How to start each provider: never sent to a page (a launch holds the environment). */
  private launches: Partial<Record<AssistantProvider, Launch>> = {};
  /** Installs found inside WSL at the last look, used while Windows itself has none. */
  private inWsl: Partial<Record<AssistantProvider, Detected>> = {};
  private wslLookup: Promise<void> | null = null;
  /** Providers Setup is still looking for inside WSL. */
  private lookingInWsl: AssistantProvider[] = [];
  private readonly threads = new Map<string, ThreadState>();
  /** Which thread each chord's panel shows: a thread id, or a chord-keyed fresh one. */
  private readonly showing = new Map<string, string>();
  private readonly continueFrom = new Map<string, { id: string; title: string } | null>();
  private readonly panels = new Map<WindowId, Panel>();
  private readonly live = new Map<string, Live>();
  private drafts: Record<string, string> = {};
  /** What's behind the text in a message box that Chord put there itself (an earlier question, edited): saved with the draft. Null: not known. */
  private draftFrom: Record<string, readonly string[] | null> = {};
  private recent = new Map<string, { id: string; title: string; lastUsedAt: number }[]>();
  private pushTimer: ReturnType<typeof setTimeout> | undefined;
  /** Windows whose panel was just opened or closed: their next push slides it, and the page's frame glides. */
  private readonly toggled = new Set<WindowId>();
  private firstUseSeen = false;
  /** The message box's microphone (main/dictation): whether there's one, and that a window's panel may show another chat now. */
  dictation: { has(): boolean; shown(windowId: WindowId): void } = { has: () => false, shown: () => undefined };
  /** Its own, for a model on this computer: someone who has used an app for months hasn't read it. */
  private localFirstUseSeen = false;
  private readonly root: string;
  /** Images you've given the assistant, kept with their chats (images.ts). */
  private readonly images: AssistantImages;
  /** Images waiting in each window's composer for the next message. */
  /** Which thumbnails each window's panel has been sent, so a streaming reply doesn't resend them. */
  private readonly thumbsSent = new Map<WindowId, Set<string>>();
  /** Thumbnails as data URLs, by image id (a chat's few, kept once read). */
  private readonly thumbs = new Map<string, string>();
  /** Copies to delete, until they are: in panel.json, so that quitting, or an app that can't be asked now, leaves none behind. */
  private left: LeftCopy[] = [];
  /** Tried since launch: one that couldn't be deleted is tried again after the next. */
  private readonly tried = new WeakSet<LeftCopy>();
  /** They go one at a time (`clearLeft`): a list can be every chat's, and Codex is started for each of its own. */
  private clearing = false;
  private deleter: CodexSession | null = null;
  /** Something was run in WSL, or asked of it, since launch: it's up. Never started only to delete. */
  private wslUp = false;
  /**
   * Chats whose last save failed, by id, as they are in memory: that's what's true of them, until it's saved: also when
   * one is read again. Once more as Chord quits, or nothing would know the id of an app's copy, or what it was told.
   */
  private readonly unsaved = new Map<string, AssistantThread>();
  /** Chats that were deleted: what was on its way for one (its app starting, a reply's last words) doesn't save it again. */
  private readonly gone = new Set<string>();
  /** The last write of panel.json. */
  private panelSaved: Promise<void> = Promise.resolve();
  /** Chats whose app was let go of and hasn't ended yet: whether it did, or went on past EXIT_MS. */
  private readonly ending = new Map<string, Promise<boolean>>();
  /** Drafts, the first-use note, WSL installs found earlier and copies left to delete, read from panel.json. */
  private readonly opened: Promise<void>;
  /** Fills that can be undone, by their toast's token. */
  private readonly fillUndos = new Map<string, FillUndo>();
  /** Cards whose Fill is under way: a second press waits for nothing and writes nothing. */
  private readonly filling = new Set<string>();

  constructor(
    private readonly browser: Browser,
    private readonly persistence: Persistence,
    userData: string,
    private readonly files?: AssistantFiles,
  ) {
    this.root = join(userData, 'assistant');
    this.images = new AssistantImages(join(this.root, 'images'));
    browser.store.subscribe((change) => {
      if (change.patches.some((p) => p.path[0] === 'windows' || p.path[0] === 'settings' || p.path[0] === 'nodes' || p.path[0] === 'chords')) this.schedulePush();
      if (change.patches.some((p) => p.path[0] === 'chords' || p.path[0] === 'syncUndo')) this.dropChordless();
      // Codex starts with its image tool on or off: idle Codex sessions start again with the new choice.
      if (change.patches.some((p) => p.path[0] === 'settings' && p.path[1] === 'assistant' && p.path[2] === 'codexImages')) {
        for (const [threadId, live] of [...this.live]) if (live.session.provider === 'codex' && !live.session.busy) this.drop(threadId);
      }
      // Models on this computer turned off: a reply from one stops, and nothing more is asked of Ollama.
      if (!this.localOn()) for (const [threadId, live] of [...this.live]) if (live.session.provider === 'ollama') this.drop(threadId);
      // "Nothing" turned on or off: every session starts again with its tools (or none) and instructions,
      // busy ones too, so a reply already under way can't read on with the tools it started with.
      // Click and type on pages (S18 M2e-2a): turned off, acting stops at once and the sessions start again without the
      // tools; a site taken off the list asks again, in every chat, mid-task too.
      const before = change.before.settings.assistant;
      const now = change.state.settings.assistant;
      // Show the assistant turned off: acting stops everywhere (E6; Neon's B4, round 2).
      if (before.enabled !== now.enabled && !now.enabled) for (const state of this.threads.values()) this.leaveChat(state);
      if (before.acting !== now.acting) {
        for (const threadId of [...this.live.keys()]) this.drop(threadId);
        if (!now.acting) for (const state of this.threads.values()) this.endActing(state, USER_TAB_REFUSALS.off);
      }
      if (before.readsNothing !== now.readsNothing || before.offChords !== now.offChords) {
        for (const state of this.threads.values()) if (now.readsNothing || now.offChords.includes(state.chordId)) this.endActing(state, USER_TAB_REFUSALS.off);
      }
      // #348: what the lease caught, waiting for a result, isn't said once what may be read has changed (Argon's SF3).
      // Acting, or the assistant, turned off too (#374, Neon's N1).
      if (before.readsNothing !== now.readsNothing || before.offChords !== now.offChords || before.neverSites !== now.neverSites || before.acting !== now.acting || before.enabled !== now.enabled) {
        for (const state of this.threads.values()) state.caught.clear();
      }
      if (change.patches.some((p) => p.path[0] === 'windows' || p.path[0] === 'nodes')) this.screenChanged();
      if (before.actSites !== now.actSites) {
        const removed = before.actSites.filter((x) => !now.actSites.includes(x));
        for (const site of removed) for (const state of this.threads.values()) state.control.forget('site', site);
        // A site removed in Settings: every chat's *Allow for this chat* ends, whatever site it names (simpler; the worst
        // it does is ask again: the record's owner's answer 1).
        if (removed.length) for (const state of this.threads.values()) this.endGrants(state);
      }
      if (change.patches.some((p) => p.path[0] === 'settings' && p.path[1] === 'assistant' && p.path[2] === 'readsNothing')) {
        for (const threadId of [...this.live.keys()]) this.drop(threadId);
        // A fill card waiting then fills nothing: what it read was read before.
        if (this.settings.readsNothing) {
          for (const state of this.threads.values()) {
            for (const m of state.messages) if (m.body.role === 'tool' && m.body.fill?.status === 'pending') void this.endFill(state, m, 'expired', 'What it can read is set to Nothing, so nothing was filled.');
          }
        }
      }
    });
    // A lease that ended (its tail, your hands, lost): its chat forgets the tab (Claude's B1, round 2).
    this.offLeaseEnd = onUserLeaseEnd((contents, owner) => {
      for (const state of this.threads.values()) {
        if (state.control.id !== owner) continue;
        for (const nodeId of [...state.leased]) if (this.browser.tabs.get(nodeId)?.webContents === contents) state.leased.delete(nodeId);
      }
    });
    this.opened = this.init();
  }

  private get settings() {
    return this.browser.store.state.settings.assistant;
  }

  /** A chord that's gone, past bringing back: its new chat's unsent text goes with it. */
  private dropChordless(): void {
    const { chords, deletedChords, syncUndo } = this.browser.store.state;
    const kept = new Set([...Object.keys(chords), ...deletedChords.map((d) => d.chord.id), ...syncUndo.map((d) => d.chord.id)]);
    this.dropDrafts(...Object.keys({ ...this.drafts, ...this.draftFrom }).filter((key) => key.startsWith('fresh:') && !kept.has(key.slice('fresh:'.length))));
  }

  private async init(): Promise<void> {
    await mkdir(join(this.root, 'empty'), { recursive: true });
    await mkdir(join(this.root, 'instructions'), { recursive: true });
    try {
      const saved = JSON.parse(await readFile(join(this.root, 'panel.json'), 'utf8')) as { drafts?: Record<string, string>; draftFrom?: Record<string, unknown>; firstUseSeen?: boolean; localFirstUseSeen?: boolean; wsl?: SavedWsl; left?: unknown };
      this.drafts = saved.drafts ?? {};
      this.draftFrom = Object.fromEntries(Object.entries(saved.draftFrom ?? {}).map(([key, from]) => [key, listOrNull(fromOf(from))]));
      this.firstUseSeen = Boolean(saved.firstUseSeen);
      this.localFirstUseSeen = Boolean(saved.localFirstUseSeen);
      this.left = leftCopies(saved.left);
      for (const provider of ASSISTANT_CLIS) {
        const entry = saved.wsl?.[provider];
        const target = asWslTarget(entry?.target);
        if (entry?.status && target) this.inWsl[provider] = rememberedInWsl({ ...notInstalled(provider), ...entry.status, provider }, target);
      }
    } catch {
      // First run.
    }
    this.dropChordless();
  }

  /**
   * Once launch is over (after-launch.ts): chats past their date go, and the assistant
   * looks for Claude Code and Codex, which runs each one twice. Opening the
   * panel or sending before then looks for them itself.
   */
  async afterLaunch(): Promise<void> {
    await this.opened;
    // Keep chats: threads past their date go, the provider's copy with them.
    const before = assistantPruneBefore(this.settings.keep, Date.now());
    if (before !== null) {
      const { removed = [], images = [] } = await this.persistence.assistant({ op: 'prune', before }).catch(() => ({ removed: [], images: [] }));
      this.leaveChats(removed, false);
      this.dropDrafts(...removed.map((t) => t.id));
      void this.images.remove(images, !this.launches.codex?.wsl);
    }
    // Launching never starts WSL: a WSL install found earlier stands until Setup or the panel looks again, and a copy in one
    // waits until it's up.
    await this.refreshProviders('never');
    // Also what was left as Chord quit, or when an app couldn't be asked to delete it.
    await this.clearLeft();
  }

  /* ---------- Views ---------- */

  private panel(windowId: WindowId): Panel {
    let p = this.panels.get(windowId);
    if (!p) {
      p = { open: false, removedCurrent: null };
      this.panels.set(windowId, p);
    }
    return p;
  }

  forgetWindow(windowId: WindowId): void {
    for (const state of this.threads.values()) if (state.actTab?.windowId === windowId) this.endActing(state, USER_TAB_REFUSALS.switched('its window closed'));
    this.panels.delete(windowId);
    this.toggled.delete(windowId);
    for (const state of this.threads.values()) state.box.delete(windowId);
    this.thumbsSent.delete(windowId);
  }

  private chordOf(windowId: WindowId): string | null {
    return this.browser.store.state.windows[windowId]?.activeChordId ?? null;
  }

  private isPrivateChord(chordId: string): boolean {
    return Boolean(this.browser.store.state.chords[chordId]?.private);
  }

  /** The thread a chord's panel shows, loading it (or the choice of a fresh one) the first time. */
  private async stateFor(chordId: string): Promise<ThreadState> {
    const key = this.showing.get(chordId);
    if (key && this.threads.has(key)) return this.threads.get(key)!;
    const result = await this.persistence.assistant({ op: 'threads', chordId, limit: THREADS_IN_MENU }).catch(() => ({ threads: [] as AssistantThread[] }));
    // Another look at the panel got there first: that chat may have a message on its way by now.
    const since = this.shown(chordId);
    if (since) return since;
    const threads = result.threads ?? [];
    this.recent.set(chordId, threads.map((t) => ({ id: t.id, title: t.title, lastUsedAt: t.lastUsedAt })));
    const { current, continueFrom } = threadToShow(threads, Date.now(), IDLE_MS);
    this.continueFrom.set(chordId, continueFrom ? { id: continueFrom.id, title: continueFrom.title } : null);
    return current ? this.load(current.id, chordId) : this.fresh(chordId);
  }

  /**
   * What a box calls a new chat, which has no id: its chord's, and how many of that chord's new ones have got theirs. Never the same
   * twice, so one that hasn't heard yet still means its own chat, also once another new one shows (#710: that may be a cloud app's).
   */
  private newName(chordId: string): string {
    return `fresh:${chordId}:${this.named.get(chordId) ?? 0}`;
  }
  private readonly named = new Map<string, number>();
  /** Each new chat's name and the id it got with its first message, and back. */
  private readonly became = new Map<string, string>();
  private readonly was = new Map<string, string>();

  /** What drafts are kept by: the chat's id, or its chord's new chat. */
  private chatKey(state: ThreadState): string {
    return state.thread?.id ?? `fresh:${state.chordId}`;
  }

  /** The chat a box means by the name it says. */
  private chatNow(chat: string): string {
    return this.became.get(chat) ?? chat.replace(/^(fresh:.+):\d+$/, '$1');
  }

  /** These chats' drafts are over, on disk too, with what's behind them: what was sent, or went with its chat, comes back nowhere. */
  private dropDrafts(...chats: string[]): void {
    const had = chats.filter((chat) => chat in this.drafts || chat in this.draftFrom);
    for (const chat of had) {
      delete this.drafts[chat];
      delete this.draftFrom[chat];
    }
    if (had.length) void this.savePanel();
  }

  private fresh(chordId: string): ThreadState {
    const key = `fresh:${chordId}`;
    const state = this.blank(chordId, null);
    this.threads.set(key, state);
    this.showing.set(chordId, key);
    return state;
  }

  private chats = 0;

  private blank(chordId: string, thread: AssistantThread | null): ThreadState {
    const state: ThreadState = {
      name: String(++this.chats),
      chordId,
      thread,
      messages: [],
      refs: new TabRefs<NodeId>('t'),
      attached: new Set(),
      pointed: new Set(),
      actTab: null,
      actEnded: null,
      elsewhere: false,
      readFrom: new Set(),
      listed: new Set(),
      shows: new Map(),
      leased: new Set(),
      sentTabs: new Map(),
      sendGrants: new Map(),
      actionEnds: new Map(),
      caught: new Map(),
      noteRows: new Map(),
      moreRows: new Map(),
      leaseStarts: new Map(),
      stopUnsaid: false,
      stoppedBy: null,
      queuedTab: [],
      queuedImages: [],
      queuedFrom: [],
      telling: Promise.resolve(true),
      giving: Promise.resolve(),
      box: new Map(),
      delivering: null,
      sending: false,
      readingOn: null,
      // The chat is the agent; its cards are approval messages in the chat.
      control: new ControlAgent(`duet:${randomUUID()}`, (card, signal) => this.showCard(state, card, signal)),
      read: new Set(),
      queue: [],
      queuedWith: [],
      streaming: null,
      startedAt: null,
      loading: null,
      windowId: null,
      pending: new Map(),
      pendingDivider: null,
      local: null,
      picked: null,
      lastError: null,
      over: false,
      undeleted: null,
      context: null,
      pdfs: new Map(),
      saving: new Set(),
      form: null,
      fills: new Map(),
      nextField: 1,
      fillTurn: null,
      scope: null,
    };
    return state;
  }

  private async load(threadId: string, chordId: string): Promise<ThreadState> {
    const existing = this.threads.get(threadId);
    if (existing) {
      this.showing.set(chordId, threadId);
      return existing;
    }
    const result = await this.persistence.assistant({ op: 'thread', threadId });
    // Read twice at once: the first is the chat, and may have a message on its way by now (#772).
    const since = this.threads.get(threadId);
    if (since) {
      this.showing.set(chordId, threadId);
      return since;
    }
    // One that's no longer there: a new chat, not one with nothing in it and no name of its own.
    if (!result.thread) return this.fresh(chordId);
    // Deleted, and back (an import's Undo).
    this.gone.delete(threadId);
    // (One whose last save failed goes on as it was, so there are never two, with the older saved over the newer. But what isn't known
    // on the disk isn't: an import may have put turns in it since that say nothing of where they went.)
    const kept = this.unsaved.get(threadId);
    if (kept) kept.apps = kept.apps?.map((row) => ({ ...row, told: joinFrom(row.told, appOf(result.thread!, row.app).told) }));
    const state = this.blank(chordId, kept ?? result.thread);
    state.messages = result.messages ?? [];
    if (state.thread) {
      state.local = localPart(state.thread.provider, state.messages);
      state.thread.apps ??= savedApps(state.thread, [], { local: state.local !== null, unmarked: state.messages.findLast((m) => isItem(m) && marksOf(m).sent === 'unknown')?.id ?? null });
      // An older Chord's turns say nothing of where they went, so something may have left (S23).
      if (!stayedHere(state.thread, state.messages)) delete state.thread.left;
    }
    // Turns from before this session (resumed, continued, imported) may have read anything: what it types, and where it
    // goes, are shown first (failing closed: Neon's B3 on #151).
    state.elsewhere = state.messages.some((m) => m.body.role === 'user' || m.body.role === 'assistant');
    // Handles and attachments carry over, so earlier tabs stay readable and citations resolve.
    for (const m of state.messages) {
      if (m.body.role === 'user') {
        for (const a of m.body.attachments) {
          const node = this.nodeByUrl(chordId, a.url);
          // A tab that has closed since keeps its handle, which now reads as closed.
          state.refs.restore(a.ref, node);
          if (node) state.attached.add(node);
        }
      }
      // A reply cut off by quitting stays as it was, marked interrupted (with Retry).
      if (m.body.role === 'assistant' && m.body.status === 'streaming') m.body = { ...m.body, status: 'interrupted' };
    }
    this.threads.set(threadId, state);
    this.showing.set(chordId, threadId);
    return state;
  }

  private nodeByUrl(chordId: string, url: string): NodeId | null {
    for (const node of nodeList(this.browser.store.state)) if (node.kind === 'tab' && node.chordId === chordId && node.url === url) return node.id;
    return null;
  }

  /** Whether the assistant clicks and types (S18 M2e): a build with M2, Settings → Assistant's switch on, and not *Nothing*. */
  private acting(): boolean {
    return buildActs() && this.settings.enabled && this.settings.acting && !this.settings.readsNothing;
  }

  /** The tools a session is given when it reads pages: with acting as Settings has it, and this build's flags. */
  private tools(): readonly AssistantToolSpec[] {
    return assistantTools(agentActions({ packaged: app.isPackaged }), this.acting(), goOutline(), flatFind());
  }

  /** The tab on screen as a message is sent: the one it may act in (S18 M2e-2a, A1). */
  private tabOnScreen(windowId: WindowId): DuetChat['actTab'] {
    const node = this.activeTab(windowId);
    // An outside agent's tab on screen is never one to act in (Neon's N3b, round 3).
    return node && this.agentOf(node) === null ? { nodeId: node.id, windowId } : null;
  }

  /**
   * Acting ends for this message (S18 M2e-2a): you used the tab (F1), Stop, or the switch went off. Its cards come
   * down (each a no the action hears isn't yours: cancelCardsFor), what the lease held fails, the bar goes.
   */
  private endActing(state: ThreadState, why: string | null): void {
    const at = state.actTab;
    if (why && at) state.actEnded = why;
    // Every tab this chat holds a lease on (its own message's, and a tail still running after an earlier turn): let go,
    // what it held failing, its cards down (Claude's B2 on #147).
    for (const nodeId of new Set([...state.leased, ...(at ? [at.nodeId] : [])])) {
      state.control.cancelCardsFor(nodeId);
      const contents = this.browser.tabs.get(nodeId)?.webContents;
      const live = contents && !contents.isDestroyed() ? contents : null;
      const owner = live ? userLeaseOwner(live) : null;
      // Another chat's lease there now: its lease, its guard and its bar are left alone (Claude's B1, round 2).
      if (owner !== null && owner !== state.control.id) continue;
      if (live) {
        if (owner !== null) dropAgentGuard(live);
        // Its own begins under way there too.
        endUserLease(live, state.control.id);
      }
      this.barFor(nodeId, null, state.control.id);
    }
    state.leased.clear();
  }

  /**
   * You left this chat, or it ended (E6; Neon's B2 and S2, round 3 of #147): acting is over for its message, a message
   * queued behind it acts nowhere, and (`ends`: the chat itself ends, its model changes, Clear all, quit) its grants
   * end and its tool calls stop until the next message.
   */
  private leaveChat(state: ThreadState, ends = false): void {
    this.endActing(state, USER_TAB_REFUSALS.left);
    state.queuedTab = state.queuedTab.map(() => null);
    if (!ends) return;
    this.endGrants(state);
    state.control.stop();
  }

  /** What the window's box has for this chat. */
  private boxOf(state: ThreadState, windowId: WindowId): { images: PendingImage[]; tabs: NodeId[] } {
    let box = state.box.get(windowId);
    if (!box) state.box.set(windowId, (box = { images: [], tabs: [] }));
    return box;
  }

  /** The chat the panel shows for this chord (the one a message there goes to). */
  private shown(chordId: string): ThreadState | undefined {
    const key = this.showing.get(chordId);
    return key ? this.threads.get(key) : undefined;
  }

  /**
   * Your key or click in a tab (browser.ts, never input Chord sends: S18 M2e-2a, F1, F2): any lease of the assistant's
   * there ends at once, whatever the chat is doing, so nothing of yours is held or caught (Claude's and Neon's B2 on
   * #147). A chat acting there for this message stops, and says so once.
   */
  /**
   * #635 and #652's one rule: your key or click in a window of an acted tab's group (a tab, or a popup window). That
   * window's own action goes; a step under way in the acted tab stops and the chat says so; the lease and its hold stay
   * through the tail (never released). In the tail only, nothing is said.
   */
  userUsedWindow(contents: Electron.WebContents): void {
    if (contents.isDestroyed()) return;
    for (const acted of userTabMemberInput(contents)) {
      for (const state of this.threads.values()) {
        const at = state.actTab ? this.browser.tabs.get(state.actTab.nodeId)?.webContents : undefined;
        if (at !== acted || !state.streaming || state.actEnded) continue;
        state.actEnded = USER_TAB_REFUSALS.usedWindow;
        if (state.thread) void this.activity(state, 'act', 'You used another window of this page, so I stopped this step. Ask me to go on when you’re ready.', '', false);
      }
    }
  }

  userUsedTab(nodeId: NodeId, why = 'your input'): void {
    const contents = this.browser.tabs.get(nodeId)?.webContents;
    const acting = Boolean(contents && !contents.isDestroyed() && userTabActing(contents));
    // #635 and #652's one rule: a tab that's a window of another acted tab's group, even one another chat acts in
    // itself (#664 r1, S3: its member entry released, that tab's step stopped).
    if (contents && !contents.isDestroyed()) this.userUsedWindow(contents);
    if (contents && !contents.isDestroyed()) {
      // The typing guard is the assistant's to drop only while it acts there: an outside agent's (G4) is left alone
      // (Neon's B3, round 2).
      if (acting) dropAgentGuard(contents);
      endUserLease(contents);
    }
    for (const state of this.threads.values()) {
      // Whether this turn was acting there as you took it: it had acted, held a lease, or had a call under way (a card).
      const busy = this.acted.has(state) || state.leased.has(nodeId) || state.control.state(nodeId).calls > 0;
      state.leased.delete(nodeId);
      // You took the tab from it mid-action (or in its moment after): *Allow for this chat* there ends (F1). A click
      // between turns is yours, and leaves it (the record's *Allow for this chat*).
      if (acting) state.sendGrants.get(nodeId)?.clear();
      if (!state.streaming || state.actTab?.nodeId !== nodeId || state.actEnded) continue;
      // Your key or click there ends this message's acting (the owner's answer 5). The chat says so: now, if it was acting
      // there; else at the first step it refuses because of it (Claude's S1, round 3): never silent, never for nothing.
      this.endActing(state, USER_TAB_REFUSALS.tookOver);
      // What of yours it was, said with it (the owner's test of 9d1ad40: so the next preview tells which).
      state.stoppedBy = why;
      if (busy) this.sayStopped(state);
      else state.stopUnsaid = true;
    }
  }

  /** Your reload, back, forward, Stop or address for a page (browser.ts' userNavigates): as your key or click there. */
  userMovedPage(contents: WebContents, why = 'a reload'): void {
    // As userUsedTab, with the tab's node: whether it was acting is asked there before anything ends (Neon's N2).
    const nodeId = contents.isDestroyed() ? undefined : this.browser.tabs.nodeFor(contents);
    if (nodeId) return this.userUsedTab(nodeId, why);
    // A page no tab knows (one being adopted): its lease, whoever's, ends.
    if (!contents.isDestroyed()) endUserLease(contents);
  }

  /**
   * What the page still sends a moment after the assistant's last action there (control/user-watch.ts): the chat's
   * card, as the action's own (the reviews of #147). Each origin as cards show it, where the page is going, and the
   * card down when nobody answers in time (what it held fails).
   */
  private tailCard(s: ThreadState, nodeId: NodeId, contents: WebContents): SendHoldDeps['ask'] {
    return async (sites, why, signal, going, by) => {
      if (contents.isDestroyed()) return 'deny';
      const takeDown = new AbortController();
      signal.addEventListener('abort', () => takeDown.abort(), { once: true });
      const page = contents.getURL();
      const site = shownOrigin(originOf(page), page);
      const hosts = sites.map((o) => shownOrigin(o, page));
      const answer = await s.control.ask(
        {
          kind: 'step',
          tool: 'act',
          description: 'After the assistant’s last step here',
          target: [page],
          tab: nodeId,
          subject: `${nodeId}|tail|${randomBytes(4).toString('hex')}`,
          // Leaving: the whole address (Neon's B1 on #151); another step's, the bar's short one.
          step: why ? { why, site: hosts[0] ?? site, fields: [], more: 0, idle: true, ...(going ? { going: why === 'leave' ? wholeAddress(going) : barAddress(going) } : {}) } : { why: 'send', site, fields: [], more: 0, sends: hosts, idle: true, ...(by ? { by } : {}) },
          takeDown: takeDown.signal,
        },
        signal,
        CONTROL_WAIT_MS,
      );
      if (answer === 'waiting') takeDown.abort();
      // A send card's `always` is *Allow for this chat*; a risky step's answers are never kept.
      return answer === 'always' && !why ? 'until' : answer === 'once' || answer === 'always' ? 'once' : 'deny';
    };
  }

  /** The chat's *Allow for this chat* for a tab (sends.ts' kept): made on first use, the same set after. */
  private sendGrantsFor(state: ThreadState, nodeId: NodeId): Set<string> {
    let kept = state.sendGrants.get(nodeId);
    if (!kept) state.sendGrants.set(nodeId, (kept = new Set()));
    return kept;
  }

  /** The chat ends (or Settings removed a site): every *Allow for this chat* it had ends, in place (a hold may share it). */
  private endGrants(state: ThreadState): void {
    for (const kept of state.sendGrants.values()) kept.clear();
  }

  /**
   * What's on screen changed (the store, Peek, a window minimized: browser.screenChanged): the message's tab off screen
   * (another tab, Peek over it, another window, minimized, closed) ends acting for the message, with no coming back to
   * it (A1; Neon's B6 on #147, S1 of round 2). A split isn't latched: mayAct refuses it (USER_TAB_REFUSALS.split) until
   * the tab is shown alone again.
   */
  screenChanged(): void {
    for (const state of this.threads.values()) {
      const at = state.actTab;
      if (!state.streaming || !at || state.actEnded || this.actShown(at)) continue;
      if (splitOf(this.browser.store.state, at.nodeId) && shownTabs(this.browser.store.state, at.windowId).includes(at.nodeId) && this.windowShown(at.windowId)) continue;
      this.endActing(state, USER_TAB_REFUSALS.switched(this.offScreen(at) ?? 'it is in a split'));
    }
  }

  /** The window is there, not minimized, with no Peek over its page. */
  private windowShown(windowId: WindowId): boolean {
    const w = this.browser.allWindows.find((x) => x.id === windowId);
    return Boolean(w && !w.window.isMinimized() && !this.browser.peeks.isOpen(w));
  }

  /** *Stopped: you used the tab*, once for the message. */
  private sayStopped(state: ThreadState): void {
    state.stopUnsaid = false;
    if (state.thread) void this.activity(state, 'act', `Stopped: you used the tab${state.stoppedBy ? ` (${state.stoppedBy})` : ''}`, '', false);
  }

  /** Stops hearing leases end (quit). */
  private offLeaseEnd: () => void = () => undefined;

  /** Chats that acted this turn: your using the tab says it stopped them. */
  private readonly acted = new WeakSet<ThreadState>();

  /** Tabs whose bar this service put up (the assistant's), and which chat put each up: only those are cleared, never an agent's (Claude's B1), and only by their chat (Neon's N4). */
  private readonly bars = new Map<NodeId, string>();

  /**
   * Whether the message's tab is still on screen where it was sent: shown alone (no split, no Peek over it) in a
   * window that isn't minimized (A1; Neon's B6 on #147).
   */
  private actShown(at: NonNullable<DuetChat['actTab']>): boolean {
    return this.offScreen(at) === null && !splitOf(this.browser.store.state, at.nodeId);
  }

  /** What's on screen instead of the message's tab, in a few words (the refusal says it), or null while it's there. */
  private offScreen(at: NonNullable<DuetChat['actTab']>): string | null {
    const w = this.browser.allWindows.find((x) => x.id === at.windowId);
    if (!w) return 'its window closed';
    if (nodeOf(this.browser.store.state, at.nodeId)?.kind !== 'tab') return 'it was closed';
    if (w.window.isMinimized()) return 'its window was minimized';
    if (this.browser.peeks.isOpen(w)) return 'Peek is open over it';
    const shown = this.activeTab(at.windowId);
    if (shown?.id !== at.nodeId) return shown ? 'another tab is on screen in its window' : 'no tab is on screen in its window';
    return null;
  }

  /** The bar over a tab of yours while the assistant acts there (M2c's words: *The assistant is clicking “Raise”*). */
  /** A bar between steps, by tab: taken down after BAR_IDLE_MS with no next step. */
  private readonly barIdle = new Map<NodeId, ReturnType<typeof setTimeout>>();

  private barFor(nodeId: NodeId, text: string | null, owner?: string): void {
    // Only its own bars are cleared (never an agent's); off the list first, so a closed tab's never keeps the bars in
    // step for nothing (Claude's S2, round 2).
    if (!text && !this.bars.has(nodeId)) return;
    // Another chat's bar there now is left up (Neon's N4, round 3): only the chat that put it up takes it down.
    if (!text && owner !== undefined && this.bars.get(nodeId) !== owner) return;
    if (!text) {
      this.bars.delete(nodeId);
      clearTimeout(this.barIdle.get(nodeId));
      this.barIdle.delete(nodeId);
    }
    const node = nodeOf(this.browser.store.state, nodeId);
    if (node?.kind === 'tab' && text) this.bars.set(nodeId, owner ?? '');
    this.browser.assistantBars = this.bars.size > 0;
    if (node?.kind !== 'tab') return;
    const agent = text ? { state: 'working' as const, name: 'The assistant', chordId: node.chordId, doing: text } : null;
    this.browser.store.dispatch({ t: 'tab.live', nodeId, live: { agent } });
  }

  /** The tab on screen: an agent's tab the window shows over its chord's (S18), else the chord's own. */
  private activeTab(windowId: WindowId): TabNode | null {
    const model = this.browser.store.state.windows[windowId];
    const id = model ? (model.agentTab ?? model.activeTab[model.activeChordId]) : null;
    const node = id ? nodeOf(this.browser.store.state, id) : undefined;
    return node?.kind === 'tab' ? node : null;
  }

  /** The outside agent whose tab this is, by name (an Agent chord's), or null for a tab of yours. */
  private agentOf(node: TabNode): string | null {
    return this.browser.store.state.chords[node.chordId]?.agent?.name ?? null;
  }

  /**
   * #348: what the chat says of something the lease caught in a tab of yours, or nothing, as the agents' notes do
   * (agents/chords.ts' note; Argon's SF3): nothing while reads are off (Nothing, its chord off) or the tab, or the frame
   * it came from (a dialog's), is on a site the user keeps private; an address there it would name (a popup's, an
   * external one's; a blob: by the address inside it) is said as such.
   */
  private userTabNote(nodeId: NodeId, contents: Electron.WebContents, what: UserTabNote, detail: string, from?: string, fromPage?: Electron.WebContents): string | null {
    const node = nodeOf(this.browser.store.state, nodeId);
    // The user's own settings only: a page Chord never reads for what it is (a blob:, by its own address) is still the
    // page that printed, and said so (#346's Neon's B2).
    if (this.settings.readsNothing || node?.kind !== 'tab' || this.isPrivateChord(node.chordId) || this.settings.offChords.includes(node.chordId)) return null;
    if (this.privateAddress(node.url) || (!contents.isDestroyed() && this.privateAddress(contents.getURL()))) return null;
    // #607: what a window this tab can reach did is said whatever that window is (the model must hear its step was
    // stopped), but its address is named only when neither it nor the window asking is private (#610 r1, Fable's S2): a
    // site kept private, a page in a private or off chord, one whose address can't be read.
    if (what === 'reach' || what === 'reachOpen') {
      const asker = fromPage && !fromPage.isDestroyed() ? this.browser.tabs.nodeFor(fromPage) : undefined;
      const askerNode = asker ? nodeOf(this.browser.store.state, asker) : undefined;
      const hidden =
        (fromPage !== undefined && from === undefined) ||
        (from !== undefined && this.privateAddress(from)) ||
        (askerNode?.kind === 'tab' && (this.isPrivateChord(askerNode.chordId) || this.settings.offChords.includes(askerNode.chordId))) ||
        this.privateAddress(detail);
      return USER_TAB_NOTES[what](hidden ? 'a page Chord doesn’t name' : plainNote(detail));
    }
    if (from !== undefined && this.privateAddress(from)) return null;
    // A popup's or another program's address: a site the user keeps private never named, and Chord's or the browser's
    // pages said as such, in words the model can say on (never "private": Opus's N-B, Neon's N1 on #374); another
    // program's (mailto:, an app's link) named, as ever.
    if (what === 'popup' || what === 'external' || what === 'reachSelf') {
      const kind = this.addressKind(detail);
      if (kind === 'never') return USER_TAB_NOTES[what]('a site the user keeps private');
      if (kind === 'browser' && what === 'popup') return USER_TAB_NOTES[what]('a page Chord doesn’t name');
    }
    return USER_TAB_NOTES[what](plainNote(detail));
  }

  /**
   * #607: why the assistant won't act in a tab that can reach another window of a site it has (Opus's SF3). It names the
   * window, or the part of a page that matched and its site, unless anything there is one the user keeps private (then
   * nothing of it is named), and offers the step to the user.
   */
  private reachRefusal(reach: ReachConflict | undefined): string {
    const tail = 'which Chord can’t watch while the assistant acts here. Ask the user to do this step, or to close that window and ask again.';
    const unnamed = `This tab can reach another window of the same site, ${tail}`;
    if (!reach?.member || reach.member.isDestroyed()) return unnamed;
    // No window there is to close, and it's gone in a moment (#779).
    if (this.browser.tabs.forProgramLink(reach.member)) return 'This page is opening a link to another app, which Chord can’t watch while the assistant acts here. Try this step again in a moment.';
    const memberUrl = reach.member.getURL();
    const id = this.browser.tabs.nodeFor(reach.member);
    const node = id ? nodeOf(this.browser.store.state, id) : undefined;
    if (this.privateAddress(memberUrl) || this.privateAddress(reach.url) || (node?.kind === 'tab' && (this.isPrivateChord(node.chordId) || this.settings.offChords.includes(node.chordId)))) return unnamed;
    const title = plainNote((node?.kind === 'tab' ? node.title : '') || reach.member.getTitle() || reachSiteOf(memberUrl) || 'another window');
    const where = reach.inFrame ? `a part of “${title}”${reach.site ? ` from ${reach.site}` : ''}` : `“${title}”${reach.site ? ` (${reach.site})` : ''}`;
    // Matched by a shared renderer process only, or not told apart (#610 r1, Fable's nit): not said to be the same site.
    return `This tab can reach ${where}, ${reach.bySite ? 'a window of the same site' : 'a window Chord can’t tell apart from this tab'}, ${tail}`;
  }

  /**
   * #374: what an address is, judged by the one inside its wrappers (blob:, view-source:, filesystem:): `page`, its tab's
   * own (about:blank, about:srcdoc); `web`, a web page or a file; `never`, one on a site the user keeps private;
   * `browser`, one of Chord's or the browser's (chord:, chrome:, devtools:, an extension's, data:, javascript:);
   * `app`, another program's (mailto:, tel:, an app's link).
   */
  private addressKind(url: string): 'page' | 'web' | 'never' | 'browser' | 'app' {
    const inner = innerAddress(url);
    if (/^about:/i.test(inner)) return 'page';
    if (/^(https?|file):/i.test(inner)) return onNeverSite(inner, this.settings.neverSites) ? 'never' : 'web';
    if (/^(chrome|chord|devtools|chrome-extension|chrome-untrusted|extension|data|javascript|blob|view-source|filesystem):/i.test(inner) || !/^[a-z][a-z0-9+.-]*:/i.test(inner)) return 'browser';
    return 'app';
  }

  /**
   * #374: a tab or a frame whose notes are never said (Neon's B1, Opus's SF-3): anything but a web page, a file or its
   * tab's own about: page (Chord's or the browser's pages, another program's), or a site the user keeps private.
   */
  private privateAddress(url: string): boolean {
    const kind = this.addressKind(url);
    return kind !== 'page' && kind !== 'web';
  }

  private readable(node: TabNode): boolean {
    return !this.isPrivateChord(node.chordId) && !this.settings.offChords.includes(node.chordId) && !isNeverReadable(node.url, this.settings.neverSites);
  }

  /** What the window's panel shows: its chord's chat's scope, or a new chat's. */
  private scopeFor(windowId: WindowId): AssistantScope {
    const chordId = this.chordOf(windowId);
    const key = chordId ? this.showing.get(chordId) : undefined;
    return (key ? this.threads.get(key)?.thread?.scope : undefined) ?? this.settings.scope;
  }

  /**
   * The chips above the composer: the tab on screen (unless removed, or the
   * chat's scope attaches nothing for you), then anything added. None at all
   * when the assistant reads nothing.
   */
  private attachments(windowId: WindowId): TabNode[] {
    if (this.settings.readsNothing) return [];
    const panel = this.panel(windowId);
    const out: TabNode[] = [];
    const current = this.activeTab(windowId);
    if (current && attachesTabOnScreen(this.scopeFor(windowId)) && panel.removedCurrent !== current.id && this.readable(current)) out.push(current);
    const chordId = this.chordOf(windowId);
    for (const id of (chordId ? this.shown(chordId)?.box.get(windowId)?.tabs : undefined) ?? []) {
      const node = nodeOf(this.browser.store.state, id);
      if (node?.kind === 'tab' && !out.includes(node) && this.readable(node)) out.push(node);
    }
    return out;
  }

  async view(windowId: WindowId, full = false): Promise<AssistantView> {
    const chordId = this.chordOf(windowId);
    const settings = this.settings;
    const privateWindow = chordId ? this.isPrivateChord(chordId) : false;
    const base = {
      enabled: settings.enabled && !privateWindow,
      open: this.panel(windowId).open,
      provider: settings.provider,
      providers: ASSISTANT_PROVIDERS.map((p) => this.statuses[p] ?? notInstalled(p)),
      chordOff: chordId ? settings.offChords.includes(chordId) : false,
      readsNothing: settings.readsNothing,
      codexImages: this.codexMakesImages(),
      firstUse: this.chatIsLocal(windowId) ? !this.localFirstUseSeen : !this.firstUseSeen,
      localModels: this.localOn(),
      lookingInWsl: this.lookingInWsl,
      acting: this.acting(),
      dictation: this.dictation.has(),
    };
    if (!chordId || privateWindow)
      return { ...base, thread: null, chat: '', was: null, continueFrom: null, note: null, threads: [], messages: [], busy: false, startedAt: null, loading: null, queue: [], attachments: [], attachable: [], readTabIds: [], error: null, draft: '', draftFrom: [], context: null, pendingImages: [], imageThumbs: {}, tabNames: {} };
    const state = await this.stateFor(chordId);
    const store = this.browser.store.state;
    const attachable = settings.readsNothing
      ? []
      : children(this.browser.store.state, chordId, 'pinned', null)
      .concat(children(this.browser.store.state, chordId, 'today', null))
      .filter((n): n is TabNode => n.kind === 'tab' && this.readable(n))
      .map((n) => ({ nodeId: n.id, title: n.title || n.url, url: n.url }))
      // Agents' tabs (S18 M2e-1): attaching one is how you point the assistant at it, named with its agent.
      .concat(
        agentChords(store).flatMap((c) =>
          nodesOfChord(store, c.id)
            .filter((n): n is TabNode => n.kind === 'tab' && this.readable(n))
            .map((n) => ({ nodeId: n.id, title: `${c.agent?.name ?? 'Agent'} · ${n.title || n.url}`, url: n.url })),
        ),
      );
    const current = this.activeTab(windowId);
    return {
      ...base,
      thread: state.thread
        ? { id: state.thread.id, title: state.thread.title, scope: state.thread.scope, provider: state.thread.provider, model: state.thread.model, newer: Boolean(state.thread.newer) }
        : { id: null, title: '', scope: settings.scope, provider: state.picked?.provider ?? settings.provider ?? 'claude', model: state.picked ? state.picked.model : settings.model, newer: false },
      chat: state.thread?.id ?? this.newName(chordId),
      was: (state.thread && this.was.get(state.thread.id)) ?? null,
      continueFrom: state.thread ? null : (this.continueFrom.get(chordId) ?? null),
      note: state.thread ? null : (state.undeleted ?? this.newNote(state)),
      threads: this.recent.get(chordId) ?? [],
      messages: (state.streaming ? [...state.messages.filter((m) => m.id !== state.streaming!.id), state.streaming] : state.messages).map(forPanel),
      busy: Boolean(state.streaming),
      startedAt: state.startedAt,
      loading: state.loading,
      queue: state.queue,
      attachments: this.attachments(windowId).map((n) => ({ nodeId: n.id, title: n.title || n.url, url: n.url, current: n.id === current?.id })),
      attachable,
      readTabIds: [...state.read].filter((id) => nodeOf(store, id)),
      error: state.lastError,
      draft: this.drafts[this.chatKey(state)] ?? '',
      draftFrom: this.draftFrom[this.chatKey(state)] === undefined ? [] : this.draftFrom[this.chatKey(state)]!,
      context: state.context,
      pendingImages: this.boxOf(state, windowId).images.map((p) => ({ id: p.image.id })),
      imageThumbs: await this.thumbsFor(windowId, state, full),
      tabNames: this.tabNames(state),
    };
  }

  /** The chat's tabs by handle: open ones by their current title, closed ones as they were attached or cited. */
  private tabNames(state: ThreadState): Record<string, AssistantTabName> {
    const names: Record<string, AssistantTabName> = {};
    for (const m of state.messages) {
      if (m.body.role === 'user') for (const a of m.body.attachments) names[a.ref] = { title: a.title, url: a.url };
      else if (m.body.role === 'assistant') for (const c of m.body.citations) if (c.url) names[c.ref] = { title: c.title || c.url, url: c.url };
    }
    const current = this.browser.store.state;
    for (const [ref, id] of state.refs.entries()) {
      const node = nodeOf(current, id);
      if (node?.kind === 'tab') names[ref] = { title: node.title || node.url, url: node.url };
    }
    return names;
  }

  /** Thumbnails for the chat's images and the composer's that this window hasn't been sent (all of them for a full view). */
  private async thumbsFor(windowId: WindowId, state: ThreadState, full: boolean): Promise<Record<string, string>> {
    let sent = this.thumbsSent.get(windowId);
    if (!sent || full) this.thumbsSent.set(windowId, (sent = new Set()));
    const out: Record<string, string> = {};
    for (const p of this.boxOf(state, windowId).images) {
      if (sent.has(p.image.id)) continue;
      out[p.image.id] = `data:image/jpeg;base64,${p.thumb.toString('base64')}`;
      sent.add(p.image.id);
    }
    for (const m of state.messages) {
      if (m.body.role !== 'user') continue;
      for (const image of m.body.images ?? []) {
        if (sent.has(image.id)) continue;
        let url = this.thumbs.get(image.id);
        if (!url) {
          const thumb = await this.images.thumb(image.id);
          if (!thumb) continue;
          url = `data:image/jpeg;base64,${thumb.toString('base64')}`;
          this.thumbs.set(image.id, url);
        }
        out[image.id] = url;
        sent.add(image.id);
      }
    }
    return out;
  }

  /* ---------- Images (a pasted image, a screenshot) ---------- */

  /**
   * An image Codex made: written to the chat's images, then shown with the reply. Codex's base64 is
   * decoded here (one string per image); its size comes from the file's header, never by decoding it.
   */
  private keepMadeImage(state: ThreadState, made: MadeImage | null): void {
    const streaming = state.streaming;
    if (streaming?.body.role !== 'assistant') return;
    streaming.body = { ...streaming.body, making: Math.max(0, (streaming.body.making ?? 1) - 1) };
    const bytes = made ? Buffer.from(made.data, 'base64') : null;
    const info = bytes ? imageInfo(bytes) : null;
    if (!made || !bytes || !info) return this.schedulePush();
    const image: AssistantImage = { id: newImageId(), ...info, ...(made.prompt ? { prompt: made.prompt.slice(0, 1000) } : {}), ...(made.savedPath ? { codexCopy: made.savedPath } : {}) };
    const saving = this.images.save(image, bytes).then(() => {
      if (streaming.body.role === 'assistant') streaming.body = { ...streaming.body, images: [...(streaming.body.images ?? []), image] };
      this.schedulePush();
    });
    state.saving.add(saving);
    void saving.catch(() => undefined).finally(() => state.saving.delete(saving));
  }

  /** `chord://shell/assistant-image/<id>.<ext>`: a chat's image, from disk, for the panel. */
  async serveImage(url: string): Promise<Response> {
    const file = this.images.file(url.slice(url.lastIndexOf('/') + 1));
    const response = file ? await net.fetch(pathToFileURL(file.path).toString()).catch(() => null) : null;
    if (!file || !response?.ok) return new Response('Not found', { status: 404 });
    return new Response(response.body, { headers: { 'content-type': file.mime, 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=31536000, immutable' } });
  }

  /** Copy an image in the chat, or save it to Downloads. */
  private async imageAction(windowId: WindowId, state: ThreadState, id: string, what: 'copy' | 'save'): Promise<void> {
    const image = state.messages.flatMap((m) => (m.body.role === 'user' || m.body.role === 'assistant' ? (m.body.images ?? []) : [])).find((i) => i.id === id);
    const bytes = image ? await this.images.read(image) : null;
    if (!image || !bytes) return;
    if (what === 'save') {
      await this.files?.save(screenshotFilename(new Date(), image.prompt ? 'Generated image' : 'Image', image.mime === 'image/jpeg' ? 'jpg' : image.mime.slice(6)), bytes, image.mime);
      this.toast(windowId, { id: 'assistant-image', message: 'Image saved to Downloads' });
      return;
    }
    // The clipboard takes images as PNG: a JPEG or WebP is turned into one (on asking, not as it arrives).
    const png = image.mime === 'image/png' ? bytes : nativeImage.createFromBuffer(bytes).toPNG();
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })]);
    this.toast(windowId, { id: 'assistant-image', message: 'Image copied' });
  }

  private toast(windowId: WindowId, toast: Toast): void {
    const shell = this.browser.window(windowId)?.shell.webContents;
    if (shell) send(shell, 'toast:show', toast);
  }

  /** Codex can make images: allowed in Settings → Assistant, installed, signed in and new enough. */
  private codexMakesImages(): boolean {
    const codex = this.statuses.codex;
    return Boolean(this.settings.codexImages && codex?.installed && codex.signedIn && !codex.tooOld);
  }

  /** The chat a window's message box writes to, by the name it keeps as it gets its id (dictation, S21): null when there's no box, its panel closed, off here or not set up. */
  chatIn(windowId: WindowId): string | null {
    const chordId = this.chordOf(windowId);
    const { enabled, provider, offChords } = this.settings;
    if (!chordId || !enabled || !provider || !this.panel(windowId).open || this.isPrivateChord(chordId) || offChords.includes(chordId)) return null;
    const state = this.shown(chordId);
    // A chat of a newer Chord's is only shown.
    return state && !state.thread?.newer ? state.name : null;
  }

  /** Whether a picture of this page may go to the assistant from this window: set up, on in its chord, and a page the assistant may read. */
  canAskAbout(windowId: WindowId, url: string): boolean {
    const chordId = this.chordOf(windowId);
    return Boolean(
      this.settings.enabled &&
        !this.settings.readsNothing &&
        this.settings.provider &&
        chordId &&
        !this.isPrivateChord(chordId) &&
        !this.settings.offChords.includes(chordId) &&
        !isNeverReadable(url, this.settings.neverSites),
    );
  }

  /**
   * Effects asking the assistant (main/effects): whether the assistant may read this page from this
   * window (canAskAbout's rules) with a provider that's installed, and its name.
   */
  effectsProvider(windowId: WindowId, url: string): { provider: string } | null {
    const provider = this.settings.provider;
    // A patch is exact work in a fixed shape: not offered with a local model (S21).
    if (!provider || provider === 'ollama' || !this.canAskAbout(windowId, url)) return null;
    const status = this.statuses[provider];
    if (status && (!status.installed || status.signedIn === false)) return null;
    return { provider: provider === 'claude' ? 'Claude Code' : 'Codex' };
  }

  /**
   * One request with no chat (Effects' patches): the user's own CLI with
   * The assistant's browse-mode flags, Effects' instructions and one read-only tool, in
   * a session of its own that's closed when the answer is in. Nothing is kept:
   * not a thread, not the instructions file, and the provider's own copy of the
   * session is deleted after, as Delete does for a chat.
   */
  async oneShot(request: {
    instructions: string;
    text: string;
    tool: AssistantToolSpec;
    /** The page it's about, whose outline the tool gives. */
    url: string;
    onTool(): Promise<string>;
    signal: AbortSignal;
    timeoutMs: number;
  }): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
    const provider = this.settings.provider;
    const from = sitesBehind([request.url]);
    const going = requestForCloud(request.text, from, this.kept());
    if (!going) return { ok: false, error: 'This page can’t be read, so it can’t be restyled.' };
    if (!provider || provider === 'ollama') return { ok: false, error: 'Choose Claude Code or Codex first, in Settings → Assistant.' };
    if (this.settings.readsNothing) return { ok: false, error: 'The assistant is set to read nothing, in Settings → Assistant.' };
    const name = provider === 'claude' ? 'Claude Code' : 'Codex';
    if (!this.statuses[provider]) await this.refreshProviders('never');
    if (!this.statuses[provider]?.installed && this.wslLookup) await this.wslLookup;
    const launch = this.launches[provider];
    if (!this.statuses[provider]?.installed || !launch) return { ok: false, error: `${name} isn't installed. Settings → Assistant shows how to set it up.` };
    if (request.signal.aborted) return { ok: false, error: 'Stopped.' };
    const id = randomUUID();
    const instructionsFile = join(this.root, 'instructions', `effects-${id}.md`);
    await mkdir(join(this.root, 'instructions'), { recursive: true });
    await writeFile(instructionsFile, request.instructions, { encoding: 'utf8', mode: 0o600 });
    return new Promise((resolve) => {
      let text = '';
      let sessionId: string | null = null;
      let settled = false;
      let session: CloudSession | null = null;
      const { promise: ended, resolve: hasEnded } = Promise.withResolvers<void>();
      const finish = (outcome: { ok: true; text: string } | { ok: false; error: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        request.signal.removeEventListener('abort', stop);
        this.endingOf(id, ended);
        session?.close();
        void rm(instructionsFile, { force: true }).catch(() => undefined);
        // Claude Code is told its id, and may save before it says so.
        this.leaveCopies([{ provider, id: sessionId ?? (provider === 'claude' ? id : ''), chat: id }]);
        resolve(outcome);
      };
      const stop = () => finish({ ok: false, error: 'Stopped.' });
      const timer = setTimeout(() => finish({ ok: false, error: `${name} took too long to answer. Try again.` }), request.timeoutMs);
      timer.unref?.();
      request.signal.addEventListener('abort', stop);
      const options = {
        launch,
        cwd: join(this.root, 'empty'),
        model: this.settings.model,
        instructions: request.instructions,
        instructionsFile,
        resumeId: null,
        newSessionId: id,
        tools: [request.tool],
        images: false,
      };
      const events = {
        onSessionId: (sid: string) => {
          sessionId = sid;
        },
        onText: (delta: string) => {
          text += delta;
          if (text.length > 100_000) finish({ ok: false, error: `${name}'s answer was too long.` });
        },
        onTool: async (tool: string): Promise<CloudResult> =>
          resultForCloud(tool === request.tool.name ? { text: await request.onTool(), from } : { text: toolResult({ error: `Unknown tool ${tool}` }, false), isError: true, from: [] }, this.kept(), []),
        onTurnEnd: (outcome: { status: 'done' | 'interrupted' | 'error'; error?: ProviderError }) =>
          finish(outcome.status === 'done' ? { ok: true, text } : { ok: false, error: outcome.error?.message ?? 'Stopped.' }),
        onExit: (error: ProviderError | null) => {
          hasEnded();
          finish({ ok: false, error: error?.message ?? `${name} stopped before it answered.` });
        },
      };
      session = provider === 'claude' ? new ClaudeSession(options, events) : new CodexSession(options, events);
      session.send(going);
    });
  }

  /** Put an image in the window's composer, for the next message, and open the panel. */
  async attachImage(windowId: WindowId, image: ImageInput): Promise<boolean> {
    const w = this.browser.allWindows.find((x) => x.id === windowId);
    const chordId = this.chordOf(windowId);
    if (!w || w.isPrivate || !chordId || this.settings.readsNothing) return false;
    const list = this.boxOf(this.canGoOn(await this.stateFor(chordId)), windowId).images;
    if (list.length >= ASSISTANT_MAX_IMAGES) list.shift();
    // A picture of a page, which can show a frame of any site: unknown, until its frames are listed (S23 slice 3).
    list.push({ image: { id: newImageId(), mime: image.mime, width: image.width, height: image.height }, bytes: Buffer.from(image.bytes), thumb: Buffer.from(image.thumb), from: 'unknown' });
    const panel = this.panel(windowId);
    if (!panel.open) this.toggled.add(windowId);
    panel.open = true;
    this.schedulePush();
    return true;
  }

  /** "Ask about this image": the panel opens and the message goes, with the words you typed or a plain question. */
  async askAboutImage(windowId: WindowId, text: string, image: ImageInput): Promise<void> {
    if (!(await this.attachImage(windowId, image))) return;
    await this.act(windowId, { do: 'send', text: text.trim() || 'What is in this image?' });
  }

  private schedulePush(): void {
    if (this.pushTimer) return;
    this.pushTimer = setTimeout(() => {
      this.pushTimer = undefined;
      void this.pushAll();
    }, PUSH_MS);
  }

  private async pushAll(): Promise<void> {
    this.saveDirtyRows();
    for (const w of this.browser.allWindows) {
      if (w.window.isDestroyed()) continue;
      const view = await this.view(w.id);
      this.dictation.shown(w.id);
      // The window may have closed while its view was built.
      if (w.window.isDestroyed()) continue;
      // Opening or closing the panel slides it while the page's frame narrows or widens by its snapshot
      // (DESIGN.md §6.5); a panel restored at launch, or the assistant turned off, just changes.
      const animate = this.toggled.delete(w.id) && this.browser.animates('sidebar');
      w.setAssistant(view.enabled && view.open ? this.browser.assistantWidth : 0, () => send(w.shell.webContents, 'assistant:state', view), animate);
    }
  }

  /* ---------- Actions from the panel ---------- */

  async act(windowId: WindowId, action: AssistantAction): Promise<void> {
    const chordId = this.chordOf(windowId);
    switch (action.do) {
      case 'toggle': {
        const panel = this.panel(windowId);
        const open = action.open ?? !panel.open;
        if (open !== panel.open) this.toggled.add(windowId);
        panel.open = open;
        // The panel closed: acting from its window stops, its cards with it (E6; Neon's B4, round 2).
        if (!open) for (const state of this.threads.values()) if (state.actTab?.windowId === windowId || state.windowId === windowId) this.leaveChat(state);
        if (panel.open) void this.refreshProviders('if-needed');
        break;
      }
      case 'unattachImage': {
        const box = chordId ? this.shown(chordId)?.box.get(windowId) : undefined;
        if (box) box.images = box.images.filter((p) => p.image.id !== action.id);
        break;
      }
      case 'dismissFirstUse':
        if (this.chatIsLocal(windowId)) this.localFirstUseSeen = true;
        else this.firstUseSeen = true;
        void this.savePanel();
        break;
      case 'setup':
        // A model is one provider's own: another's starts at its default, or Ollama's newest model.
        if (action.provider !== this.settings.provider) {
          const model = action.provider === 'ollama' ? (this.statuses.ollama?.models?.[0]?.name ?? null) : null;
          this.browser.store.dispatch({ t: 'settings.set', settings: { assistant: { provider: action.provider, model, ...(action.provider === 'ollama' ? { localModels: true } : {}) } } });
        }
        break;
      case 'chordOff':
        if (chordId) {
          const off = new Set(this.settings.offChords);
          if (action.off) off.add(chordId);
          else off.delete(chordId);
          this.browser.store.dispatch({ t: 'settings.set', settings: { assistant: { offChords: [...off] } } });
        }
        break;
      case 'signIn':
        await this.signIn(action.provider);
        break;
      case 'refresh':
        await this.refreshProviders('always');
        break;
      case 'draft':
        // Of the chat it was typed in, whichever chord and chat the window shows by now (a private one, too).
        if (action.threadId) this.keepDraft(action.threadId, action.text, action.behind);
        break;
      default:
        if (!chordId || this.isPrivateChord(chordId)) {
          // Enter just as a private chord came into view: the message stays in the box of the chat it was written in.
          if (action.do === 'send' && action.threadId) this.keepDraft(action.threadId, action.text, action.behind);
          return;
        }
        await this.threadAction(windowId, chordId, action);
    }
    this.schedulePush();
  }

  private async threadAction(windowId: WindowId, chordId: string, action: AssistantAction): Promise<void> {
    const state = await this.stateFor(chordId);
    const panel = this.panel(windowId);
    switch (action.do) {
      case 'send':
        // Written in a chat the panel has left since (Enter just as another app was picked): it stays that chat's draft.
        if (action.threadId && this.chatNow(action.threadId) !== this.chatKey(state)) return this.keepDraft(action.threadId, action.text, action.behind);
        // The box's own message: its text is no draft any more, from now on and not once it's on its way. What's typed next is. What's
        // behind it comes with it (S23), from the box that has the text: another window's may have been sent or emptied meanwhile. A
        // suggestion's words are Chord's, and what's in the box stays there.
        if (action.threadId) {
          const from = this.behind(this.chatKey(state), action.behind);
          this.dropDrafts(this.chatKey(state));
          return this.send(windowId, this.canGoOn(state), action.text, undefined, undefined, undefined, undefined, from);
        }
        return this.send(windowId, this.canGoOn(state), action.text);
      case 'stop':
        state.queue = [];
        state.queuedWith = [];
        state.queuedTab = [];
        state.queuedImages = [];
        state.queuedFrom = [];
        this.endActing(state, null);
        // Through the gate: a tool call in flight answers at once, and its card goes. The next message lets it go on.
        state.control.stop();
        this.stopTurn(state);
        return;
      case 'reuse': {
        const message = state.messages.find((m) => m.id === action.messageId);
        if (message?.body.role !== 'user') return;
        const { from } = marksOf(message);
        if (!message.body.images?.length) return;
        // The same files: sending again writes the same bytes, and taking one out of the composer deletes nothing.
        const list: PendingImage[] = [];
        for (const image of message.body.images) {
          const [bytes, thumb] = await Promise.all([this.images.read(image), this.images.thumb(image.id)]);
          if (bytes && thumb) list.push({ image, bytes, thumb, from });
        }
        // Into their own chat's box, whichever is shown by now.
        this.boxOf(state, windowId).images = list;
        return;
      }
      case 'retry': {
        const lastUser = [...state.messages].reverse().find((m) => m.body.role === 'user');
        // Its own tab, as it was sent (Claude's S8 on #147): never the one on screen now.
        if (lastUser?.body.role === 'user') return this.send(windowId, state, lastUser.body.text, lastUser.body.attachments, lastUser.body.images ?? [], state.sentTabs.get(lastUser.id) ?? null, undefined, marksOf(lastUser).from);
        return;
      }
      case 'unqueue':
        state.queue.splice(action.index, 1);
        state.queuedWith.splice(action.index, 1);
        state.queuedTab.splice(action.index, 1);
        state.queuedImages.splice(action.index, 1);
        state.queuedFrom.splice(action.index, 1);
        return;
      case 'showStep':
        state.shows.get(action.messageId)?.();
        return;
      case 'approve': {
        const resolve = state.pending.get(action.messageId);
        state.pending.delete(action.messageId);
        resolve?.(action.decision);
        return;
      }
      case 'new':
        this.newChat(state);
        return;
      case 'open':
        this.leaveChat(state, true);
        await this.load(action.threadId, chordId);
        return;
      case 'continue': {
        this.leaveChat(state, true);
        const from = this.continueFrom.get(chordId);
        if (from) await this.load(from.id, chordId);
        return;
      }
      case 'delete':
        return this.deleteThread(chordId, action.threadId);
      case 'rename':
        if (state.thread && state.thread.id === action.threadId) {
          state.thread.title = action.title.trim().slice(0, 80) || state.thread.title;
          await this.saveThread(state.thread);
          await this.refreshRecent(chordId);
        }
        return;
      case 'scope':
        if (state.thread) {
          state.thread.scope = action.scope;
          await this.saveThread(state.thread);
        } else {
          this.browser.store.dispatch({ t: 'settings.set', settings: { assistant: { scope: action.scope } } });
        }
        return;
      case 'model':
        return this.setModel(state, action.provider, action.model);
      case 'attach':
        if (this.settings.readsNothing) return;
        if (!this.boxOf(state, windowId).tabs.includes(action.nodeId)) this.boxOf(state, windowId).tabs.push(action.nodeId);
        if (panel.removedCurrent === action.nodeId) panel.removedCurrent = null;
        return;
      case 'detach': {
        const box = this.boxOf(state, windowId);
        box.tabs = box.tabs.filter((id) => id !== action.nodeId);
        if (this.activeTab(windowId)?.id === action.nodeId) panel.removedCurrent = action.nodeId;
        return;
      }
      case 'citation':
        return this.openCitation(windowId, state, action.messageId, action.n);
      case 'image':
        return this.imageAction(windowId, state, action.id, action.what);
      case 'makeWithCodex': {
        // Claude said it can't make the image: the chat goes on with Codex, which is asked again.
        const lastUser = [...state.messages].reverse().find((m) => m.body.role === 'user');
        if (lastUser?.body.role !== 'user' || !this.codexMakesImages() || state.streaming) return;
        await this.setModel(state, 'codex', null);
        // Codex started a new chat (this one was local): nothing of this one is sent for it.
        if (state.local) return;
        return this.send(windowId, state, lastUser.body.text, lastUser.body.attachments, lastUser.body.images ?? [], state.sentTabs.get(lastUser.id) ?? null, undefined, marksOf(lastUser).from);
      }
      case 'showTab': {
        const node = nodeOf(this.browser.store.state, state.refs.get(action.ref) ?? '');
        if (node?.kind === 'tab') this.browser.store.dispatch({ t: 'tab.activate', windowId, nodeId: node.id });
        else {
          // Only a web page: a chat can come from a file, and a file can say anything.
          const url = this.tabNames(state)[action.ref]?.url;
          if (url && WEB_PAGE.test(url)) this.browser.store.dispatch({ t: 'tab.open', windowId, url });
        }
        return;
      }
      case 'export':
        return this.exportThread(state);
      case 'settings':
        return this.browser.openSettings('assistant');
      case 'fill':
        return this.fill(windowId, state, action.messageId, action.fields);
      case 'dismissFill': {
        const message = state.messages.find((m) => m.id === action.messageId);
        if (message?.body.role === 'tool' && message.body.fill?.status === 'pending') await this.endFill(state, message, 'dismissed');
        return;
      }
    }
  }

  /** A fresh chat in the panel; the one before can be gone back to. */
  private newChat(state: ThreadState): ThreadState {
    const { chordId } = state;
    this.leaveChat(state, true);
    this.close(state);
    this.continueFrom.set(chordId, state.thread ? { id: state.thread.id, title: state.thread.title } : (this.continueFrom.get(chordId) ?? null));
    return this.fresh(chordId);
  }

  /** The chat to write in: this one, or a new one when it's a newer Chord's (AssistantThread.newer), which is only shown. */
  private canGoOn(state: ThreadState): ThreadState {
    return state.thread?.newer ? this.newChat(state) : state;
  }

  /** Text of a chat's box: its own draft, whichever chat is shown, with what's behind it. None for a chat that's deleted. */
  private keepDraft(chat: string, text: string, behind: AssistantBehind | undefined): void {
    const key = this.chatNow(chat);
    if (this.gone.has(key)) return;
    this.drafts[key] = text.slice(0, 20_000);
    const from = this.behind(key, behind);
    if (from === 'unknown' || from.length > 0) this.draftFrom[key] = listOrNull(from);
    else delete this.draftFrom[key];
    void this.savePanel();
  }

  /** What's behind a text from a chat's box (AssistantBehind). A message that isn't there, or a box that doesn't say, is unknown. */
  private behind(key: string, said: AssistantBehind | undefined): AssistantFrom {
    if (!said) return 'unknown';
    const messages = this.threads.get(key)?.messages ?? [];
    return joinFrom(
      said.from === null ? 'unknown' : fromOf(said.from),
      ...said.reused.map((id) => {
        const message = messages.find((m) => m.id === id);
        return message ? marksOf(message).from : 'unknown';
      }),
    );
  }

  private newNote(state: ThreadState): string | null {
    return state.picked ? newCloudChat(state.picked.after, ASSISTANT_PROVIDER_NAMES[state.picked.provider]) : null;
  }

  private async setModel(state: ThreadState, provider: AssistantProvider, model: string | null): Promise<void> {
    if (state.thread?.newer) return;
    if (provider === 'ollama' && !this.localOn()) return;
    if (provider !== 'ollama' && state.local) {
      // A chat that was on this computer never goes on in the cloud (#710; #725 will ask what may go). A new one starts
      // with nothing of it: not its turns, its draft (what's unsent in the chord's new chat is that one's), its queue, its images, its tabs, or what it was let read (each is the
      // chat's own, so any new chat has none of another's).
      this.newChat(state).picked = { provider, model, after: state.local };
      return;
    }
    this.leaveChat(state, true);
    if (!state.thread && state.picked) {
      // Another pick in that new chat: still this chat's alone, not the choice for every new one.
      state.picked = provider === 'ollama' ? null : { ...state.picked, provider, model };
      if (provider !== 'ollama') return;
    }
    if (!state.thread) {
      this.browser.store.dispatch({ t: 'settings.set', settings: { assistant: { provider, model } } });
      return;
    }
    const switched = state.thread.provider !== provider;
    state.thread.provider = provider;
    state.thread.model = model;
    state.context = null;
    if (switched) {
      // Each app has its own session in the chat: this one goes on with its own, or begins one, and gets what it hasn't seen with
      // the next message. With a model here, no cloud app goes on with the chat (#710), so nothing would use their copies.
      this.close(state);
      if (provider === 'ollama') {
        this.leaveCopies(sessionsOf(state.thread).flatMap(({ app, id }) => (app === 'ollama' ? [] : [{ provider: app, id, chat: state.thread!.id }])));
        for (const app of ASSISTANT_CLIS) if (appOf(state.thread, app).sessionId) this.setSession(state.thread, app, null);
      }
      state.thread.providerSessionId = appOf(state.thread, provider).sessionId;
      state.pendingDivider = `Switched to ${ASSISTANT_PROVIDER_NAMES[provider]}`;
    } else {
      this.close(state);
    }
    await this.saveThread(state.thread);
  }

  /* ---------- Sending and sessions ---------- */

  private async send(windowId: WindowId, state: ThreadState, text: string, reuse?: AssistantAttachment[], reuseImages?: readonly AssistantImage[], tab?: DuetChat['actTab'], queued?: PendingImage[], from: AssistantFrom = []): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed || state.thread?.newer || this.gone.has(state.thread?.id ?? '') || this.settings.offChords.includes(state.chordId)) return;
    /** The box's images, taken out as the message goes, whether now or when its turn comes. */
    const takeBox = (): PendingImage[] => this.boxOf(state, windowId).images.splice(0);
    if (state.streaming || state.sending) {
      // Follow-ups wait their turn instead of being refused (they show as queued), with what was attached as they were
      // sent: a tab you look at while they wait (an agent's) is never theirs (S18 M2e-1).
      state.queue.push(trimmed);
      state.queuedWith.push(reuse ?? (this.settings.readsNothing ? [] : this.attachments(windowId).map((node) => ({ ref: state.refs.refFor(node.id), url: node.url, title: node.title || node.url }))));
      state.queuedTab.push(this.acting() ? (tab !== undefined ? tab : this.tabOnScreen(windowId)) : null);
      state.queuedImages.push(reuseImages ? [] : takeBox());
      state.queuedFrom.push(from);
      return;
    }
    // A new message lets the chat go on after Stop (the gate refused its tools until now).
    state.control.resume();
    const provider = state.thread?.provider ?? state.picked?.provider ?? this.settings.provider;
    if (!provider) return;
    // Its images: a queued one's own, or the box's, taken before anything is waited for.
    const took = queued ?? (reuseImages ? [] : takeBox());
    const pending = this.settings.readsNothing ? [] : took;
    const behind = joinFrom(from, ...pending.map((p) => p.from));
    // Before anything is waited for: another app picked meanwhile finds it so.
    if (provider === 'ollama') state.local = state.messages.some((m) => m.body.role === 'user' && !m.body.local) ? 'part' : 'all';
    state.sending = true;
    // It's off again as the reply shows (begin); here, only if it never got that far.
    await this.begin(windowId, state, provider, trimmed, pending, behind, reuse, reuseImages, tab).catch((error: unknown) => {
      if (!state.streaming) state.sending = false;
      throw error;
    });
  }

  /** Saves the message and shows its reply as under way, then delivers it. */
  private async begin(windowId: WindowId, state: ThreadState, provider: AssistantProvider, trimmed: string, pending: readonly PendingImage[], from: AssistantFrom, reuse?: AssistantAttachment[], reuseImages?: readonly AssistantImage[], tab?: DuetChat['actTab']): Promise<void> {
    const now = Date.now();
    if (!state.thread) {
      const thread: AssistantThread = {
        id: uuidv7(),
        chordId: state.chordId,
        title: threadTitle(trimmed),
        provider,
        model: state.picked ? state.picked.model : this.settings.model,
        providerSessionId: null,
        apps: [],
        left: false,
        scope: this.settings.scope,
        createdAt: now,
        updatedAt: now,
        lastUsedAt: now,
      };
      state.pendingDivider ??= this.newNote(state);
      state.picked = null;
      state.thread = thread;
      this.threads.delete(`fresh:${state.chordId}`);
      this.threads.set(thread.id, state);
      this.showing.set(state.chordId, thread.id);
      const name = this.newName(state.chordId);
      this.became.set(name, thread.id);
      this.was.set(thread.id, name);
      this.named.set(state.chordId, (this.named.get(state.chordId) ?? 0) + 1);
      // Text that wasn't the message (a suggestion was pressed, say) is still this chat's.
      const left = this.drafts[`fresh:${state.chordId}`];
      if (left) this.drafts[thread.id] = left;
      const behind = this.draftFrom[`fresh:${state.chordId}`];
      if (left && behind !== undefined) this.draftFrom[thread.id] = behind;
      this.dropDrafts(`fresh:${state.chordId}`);
      this.continueFrom.set(state.chordId, null);
      await this.saveThread(thread);
    }
    const thread = state.thread;
    state.windowId = windowId;
    state.lastError = null;
    // The message's tab (S18 M2e-2a, A1): the tab on screen as it was sent (a queued one's, when it was queued).
    // Only for the chat its window's panel shows, open (Neon's B2, round 3): a message that went on elsewhere acts nowhere.
    const here = this.panel(windowId).open && this.shown(state.chordId) === state;
    state.actTab = this.acting() && here ? (tab !== undefined ? tab : this.tabOnScreen(windowId)) : null;
    state.actEnded = null;
    state.stopUnsaid = false;
    this.acted.delete(state);

    const nothing = this.settings.readsNothing;
    const attachments: AssistantAttachment[] = nothing ? [] : (reuse ?? this.attachments(windowId).map((node) => ({ ref: state.refs.refFor(node.id), url: node.url, title: node.title || node.url })));
    // What this message points at: an agent's tab is read only while a message of yours points at it (S18 M2e-1).
    state.pointed = new Set();
    for (const a of attachments) {
      const node = state.refs.get(a.ref);
      if (node) {
        state.attached.add(node);
        state.pointed.add(node);
      }
    }

    if (state.pendingDivider) {
      await this.addMessage(state, { role: 'divider', text: state.pendingDivider });
      state.pendingDivider = null;
    }
    // The composer's images go with this message, kept with the chat; a retry sends its own again.
    for (const p of pending) await this.images.save(p.image, p.bytes, p.thumb);
    // Deleted meanwhile, or that was tried: it isn't this chat's any more.
    // One that an earlier message has is that message's too (Edit and send again): only what nobody has goes.
    if (state.over) return this.images.remove(pending.map((p) => p.image).filter(({ id }) => !state.messages.some((m) => m.body.role === 'user' && m.body.images?.some((i) => i.id === id))));
    const images = nothing ? [] : (reuseImages ?? pending.map((p) => p.image));
    // What's in an image came from elsewhere (Neon's B3 on #151).
    if (images.length > 0) state.elsewhere = true;
    const sent = await this.addMessage(state, { role: 'user', text: trimmed, attachments, ...(images.length > 0 ? { images: [...images] } : {}), ...(provider === 'ollama' ? { local: true } : {}), ...marks({ from, sent: [] }) });
    state.sentTabs.set(sent.id, state.actTab);
    thread.lastUsedAt = now;
    thread.updatedAt = now;
    await this.saveThread(thread);
    void this.refreshRecent(state.chordId);
    if (state.over) return;

    state.streaming = { id: uuidv7(), threadId: thread.id, createdAt: Date.now(), body: { role: 'assistant', text: '', citations: [], status: 'streaming' } };
    state.sending = false;
    state.startedAt = Date.now();
    this.schedulePush();
    await this.deliver(state, sent, pending);
  }

  /**
   * Gives the message being answered to its chat's session. The app or model can be changed, the chat left, local models
   * turned off or the reply stopped at any wait on the way, so each is looked at again just before it goes: it goes to the
   * app the chat has then, or it's over. `pending`: its images, when they're still in memory.
   */
  private async deliver(state: ThreadState, message: AssistantMessage, pending: readonly PendingImage[]): Promise<void> {
    const reply = state.streaming?.id;
    if (message.body.role !== 'user' || !reply) return;
    const mine = Symbol('delivery');
    state.delivering = mine;
    // Stopped, or a newer delivery has it (its saved session was gone: fallBack).
    const over = () => state.streaming?.id !== reply || state.delivering !== mine;
    // The one before has gone, or taken back what it wrote down: what this one sends goes by that.
    const before = state.giving;
    let given!: () => void;
    state.giving = new Promise<void>((done) => (given = done));
    const problem = await before.then(() => this.give(state, message, pending, reply, over)).finally(given);
    if (problem === null || over()) return;
    if (problem === 'not-started') return this.notStarted(state, "Couldn't start. Check Settings → Assistant.");
    await this.finishTurn(state, { status: 'error', error: { kind: 'other', message: problem === 'not-saved' ? 'Chord couldn’t save this chat, so nothing was sent. Try again.' : "Couldn't start. Try again." } });
  }

  /** The delivery itself: what came in its way, or null when it went or is over. */
  private async give(state: ThreadState, message: AssistantMessage, pending: readonly PendingImage[], reply: string, over: () => boolean): Promise<'not-started' | 'not-saved' | 'no-luck' | null> {
    if (message.body.role !== 'user') return null;
    const { images = [] } = message.body;
    for (let tries = 0; tries < DELIVERIES; tries++) {
      if (over()) return null;
      const got = await this.sessionFor(state);
      if (over()) return null;
      if (!got) return 'not-started';
      const { session, turn } = got;
      const toSend = await this.imagesToSend(images, pending);
      if (over()) return null;
      // Closed meanwhile: another app or model was picked, or it was turned off. Whichever the chat has now is asked for.
      if (turn.dropped || !session.alive || session.provider !== state.thread!.provider) continue;
      // A message on its way to a cloud app as a local model was picked: it's the local one's, and marked so.
      if (session.provider === 'ollama' && !message.body.local) void this.updateMessage(message, { ...message.body, local: true });
      // A session that hasn't seen this chat (the other provider's after a switch, or a chat from a file): its earlier
      // turns go first, as untrusted data, never in the instructions: a file can say anything, and the assistant's own
      // replies can carry what pages said (S15 §5). Where it goes, and what's behind it, is saved before it's given (S23).
      const going = await (session.provider === 'ollama' ? this.giveLocal(state, message, turn, session, toSend) : this.giveCloud(state, message, turn, session, toSend));
      if (over()) {
        // Stopped as it was saved: it never went, so it isn't written down as if it had.
        going?.undo();
        return null;
      }
      if (going === null) return 'not-saved';
      if (turn.dropped || !session.alive || session.provider !== state.thread!.provider) {
        going.undo();
        continue;
      }
      // Its tab may have left the screen while the message was saved and its session started (Neon's S4, round 2).
      this.screenChanged();
      turn.reply = reply;
      turn.seen = true;
      if (turn.sessionId) this.keepSessionId(state.thread!, turn);
      const app = session.provider;
      if (state.streaming?.body.role === 'assistant')
        state.streaming.body = { ...state.streaming.body, ...marks({ by: { app, model: state.thread!.model, here: app === 'ollama' }, from: appOf(state.thread!, app).told, sent: app === 'ollama' ? [] : [{ app, at: Date.now() }] }) };
      going.send();
      return null;
    }
    return 'no-luck';
  }

  /** Sites kept on this computer, which no cloud app is given anything of: none until they can be set (S23 slice 3b). */
  private kept(): readonly string[] {
    return [];
  }

  /** The message for a cloud app (to-cloud.ts), its marks saved first. Null: they couldn't be. `undo`: it didn't go after all. */
  private async giveCloud(state: ThreadState, message: AssistantMessage, turn: Turn, session: CloudSession, images: readonly SessionImage[]): Promise<Going | null> {
    const thread = state.thread!;
    const app = session.provider;
    const earlier = state.messages.filter((m) => m !== message);
    const was = { left: thread.left, row: appOf(thread, app) };
    const at = Date.now();
    /** Each message that says it went, with what it said before. */
    const said: { message: AssistantMessage; before: AssistantSent }[] = [];
    /** Takes back what this call wrote, and nothing that came meanwhile: a newer message, another app's, or a session let go of. */
    const undo = () => {
      const row = appOf(thread, app);
      if (row.asked === message.id) thread.apps = withApp(thread.apps, { ...row, held: was.row.held, asked: was.row.asked });
      for (const { message: m, before } of said) m.body = { ...m.body, ...marks({ sent: withoutGiven(marksOf(m).sent, { app, at, ...(m === message ? { request: true } : {}) }, before) }) } as AssistantMessageBody;
    };
    const going = await toCloud({
      app,
      thread,
      request: message,
      images,
      earlier,
      ticked: everyTurn(earlier, appOf(thread, app), turn.seen),
      pages: 'every',
      kept: this.kept(),
      now: at,
      save: async (given) => {
        delete thread.left;
        thread.apps = given.thread.apps!;
        for (const g of given.messages) {
          const m = state.messages.find((x) => x.id === g.id)!;
          said.push({ message: m, before: marksOf(m).sent });
          m.body = g.body;
        }
        await this.persistence.assistant({ op: 'saveGiven', thread: given.thread, messages: given.messages });
      },
    }).catch(() => null);
    if (!going) {
      undo();
      // Nothing was given: what hadn't left hasn't, unless something else has meanwhile.
      if (was.left === false && stayedHere({ left: false }, state.messages)) thread.left = false;
      return null;
    }
    return {
      send: () => session.send(going),
      undo: () => {
        undo();
        // On the disk too: after a relaunch the app would never get what it was said to have. That something has left stays.
        if (!this.gone.has(thread.id)) void this.persistence.assistant({ op: 'saveGiven', thread, messages: said.map((s) => s.message) }).catch(() => undefined);
      },
    };
  }

  /** The message for a model on this computer, which may have all of the chat: what's behind it is saved first, for its answers. */
  private async giveLocal(state: ThreadState, message: AssistantMessage, turn: Turn, session: LocalSession, images: readonly SessionImage[]): Promise<Going | null> {
    if (message.body.role !== 'user') return null;
    const earlier = turn.seen ? [] : state.messages.filter((m) => m !== message && isItem(m));
    const { text, attachments } = message.body;
    if (!(await this.tell(state, 'ollama', joinFrom(marksOf(message).from, sitesBehind(attachments.map((a) => a.url)), ...earlier.map((m) => marksOf(m).from))))) return null;
    return { send: () => session.send(earlierTurns(earlier) + userTurnText(text, attachments), images), undo: () => undefined };
  }

  /**
   * What the chat's app is about to be told came from there (S23): saved before it's given, and behind every answer of its from
   * now on, whatever that's about, since a model has one stream of text. False: it couldn't be saved, so it isn't given.
   */
  private tell(state: ThreadState, app: AssistantProvider, from: AssistantFrom): Promise<boolean> {
    return (state.telling = state.telling.then(async () => {
      const thread = state.thread!;
      const row = appOf(thread, app);
      const told = joinFrom(row.told, from);
      // Also one that's known in memory alone, since a save failed.
      if (!sameFrom(told, row.told) || this.unsaved.has(thread.id)) {
        const mine = { ...row, told };
        thread.apps = withApp(thread.apps, mine);
        if (!(await this.saveThread(thread))) {
          // Only while it's as this one wrote it: a message given meanwhile, or a session's id, has written it again, and then it stays.
          if (appOf(thread, app) === mine) thread.apps = withApp(thread.apps, row);
          return false;
        }
      }
      const body = state.streaming?.body;
      if (state.streaming && body?.role === 'assistant' && body.by?.app === app) state.streaming.body = { ...body, ...marks({ from: told }) };
      return true;
    }));
  }

  /** The question went to another computer, though its model is in Ollama's list here (#711 stopped it): nobody can say who has it. */
  private leftHere(state: ThreadState): void {
    const asked = [...state.messages].reverse().find((m) => m.body.role === 'user');
    if (!state.thread || !asked) return;
    delete state.thread.left;
    const body = { ...asked.body, ...marks({ sent: 'unknown' }) } as AssistantMessageBody;
    if (state.streaming) state.streaming.body = { ...state.streaming.body, ...marks({ by: 'unknown', sent: 'unknown' }) } as AssistantMessageBody;
    void this.updateMessage(asked, body);
    void this.saveThread(state.thread);
  }

  private setSession(thread: AssistantThread, app: AssistantProvider, id: string | null): void {
    thread.apps = withApp(thread.apps, { ...appOf(thread, app), sessionId: id });
    if (thread.provider === app) thread.providerSessionId = id;
  }

  /** Stops the reply under way, also one whose session isn't started yet: nothing of it goes then. */
  private stopTurn(state: ThreadState): void {
    const live = state.thread ? this.live.get(state.thread.id) : undefined;
    if (live?.session.busy) return live.session.stop();
    state.delivering = null;
    if (state.streaming) void this.finishTurn(state, { status: 'interrupted' });
  }

  /** The message's images for the model, base64-encoded: from the composer, or from disk for a retry. */
  private async imagesToSend(images: readonly AssistantImage[], pending: readonly PendingImage[]): Promise<SessionImage[]> {
    const out: SessionImage[] = [];
    for (const image of images) {
      const bytes = pending.find((p) => p.image.id === image.id)?.bytes ?? (await this.images.read(image));
      if (bytes) out.push({ mime: image.mime, data: bytes.toString('base64') });
    }
    return out;
  }

  /** No provider for this reply: it failed, saying why; or, as Chord quits, it's interrupted (with Retry), as any other in flight (#684). */
  private notStarted(state: ThreadState, message: string): Promise<void> {
    return this.finishTurn(state, this.quitting ? { status: 'interrupted' } : { status: 'error', error: state.lastError ?? { kind: 'other', message } });
  }

  /**
   * The chat's session. What it's for (the app, the model, what it may do) is taken
   * once; if any of it has changed after a wait, it starts again. So a session is always the app the chat is saved with.
   */
  private async sessionFor(state: ThreadState): Promise<{ session: CloudSession | LocalSession; turn: Turn } | null> {
    const thread = state.thread!;
    for (;;) {
      // Quitting began, before this or while it waited: no session that would outlive it (#684).
      if (this.quitting || state.over || this.gone.has(thread.id)) return null;
      const { provider, model } = thread;
      // A message on its way as a local model was picked goes to that one too: the chat has been local from here.
      if (provider === 'ollama') state.local ??= 'part';
      // Where every session with a cloud app starts or goes on: never one for a chat that was on this computer.
      if (provider !== 'ollama' && state.local) {
        state.lastError = { kind: 'other', message: newCloudChat(state.local, ASSISTANT_PROVIDER_NAMES[provider]).replace(/ starts a new one\.$/, ' can’t go on with it. Start a new chat.') };
        return null;
      }
      const existing = this.live.get(thread.id);
      if (existing?.session.alive && existing.session.provider === provider && existing.state === state) {
        this.touch(thread.id, existing);
        return { session: existing.session, turn: existing.turn };
      }
      // Another app's, one that ended, or one that answers into this chat as it was before it was read again: never for this one.
      this.drop(thread.id);
      // Settings' "Nothing": no tools at all, so the model has no way to ask for a page (ARCHITECTURE.md §11.3).
      const readsPages = !this.settings.readsNothing;
      if (provider === 'ollama') {
        if (!this.localOn()) {
          state.lastError = { kind: 'other', message: 'Models on this computer are off. Turn on Ollama in Settings → Assistant to go on with this chat, or pick another app in its menu.' };
          return null;
        }
        this.makeRoom();
        // Ollama is asked at each message, by its session: nothing to find or start, and whether it's running can change.
        // So nothing is waited for here. The passages its earlier answers came with go along, for the note over the next.
        const planted = plantedWith([], state.messages.flatMap((m) => (m.body.role === 'assistant' ? (m.body.planted ?? []) : [])));
        const turn = newTurn('ollama', null, false, null);
        const session = new OllamaSession({ base: ollamaBase(), model, readsPages, planted }, this.eventsFor(state, thread, turn));
        this.keepLive(state, thread, session, turn);
        return { session, turn };
      }
      const wants = () => JSON.stringify([thread.provider, thread.model, this.settings.readsNothing, this.acting(), this.settings.codexImages]);
      const wanted = wants();
      const launch = await this.launchFor(provider);
      if (wants() !== wanted) continue;
      if (!launch) {
        state.lastError = { kind: 'other', message: `${ASSISTANT_PROVIDER_NAMES[provider]} isn't installed. Settings → Assistant shows how to set it up.` };
        return null;
      }
      const images = provider === 'codex' && this.settings.codexImages;
      const making: AssistantImageMaking = provider === 'codex' ? (images ? 'codex' : 'codex-off') : 'claude';
      const instructions = assistantInstructions(making, readsPages, this.acting(), goOutline());
      const instructionsFile = join(this.root, 'instructions', `${thread.id}.md`);
      await writeFile(instructionsFile, instructions, { encoding: 'utf8', mode: 0o600 });
      // Nothing is waited for from here to the session.
      if (wants() !== wanted || state.local || this.quitting || state.over || this.gone.has(thread.id)) continue;
      if (launch.wsl) this.wslIsUp();
      // Another delivery made it meanwhile.
      if (this.live.get(thread.id)?.session.alive) continue;
      this.makeRoom();
      const resumeId = appOf(thread, provider).sessionId;
      const newSessionId = randomUUID();
      const options = { launch, cwd: join(this.root, 'empty'), model, instructions, instructionsFile, resumeId, newSessionId, tools: readsPages ? this.tools() : [], images };
      const turn = newTurn(provider, state.streaming?.id ?? null, resumeId !== null, resumeId ?? (provider === 'claude' ? newSessionId : null));
      const failed = { resume: false };
      const local = this.eventsFor(state, thread, turn, failed);
      const events = { ...local, onTool: async (...call: Parameters<typeof local.onTool>) => resultForCloud(await local.onTool(...call), this.kept(), appOf(thread, provider).held) };
      const session = provider === 'claude' ? new ClaudeSession(options, events) : new CodexSession(options, events);
      if (failed.resume) return null;
      this.keepLive(state, thread, session, turn);
      return { session, turn };
    }
  }

  private keepSessionId(thread: AssistantThread, turn: Turn): void {
    turn.kept = true;
    if (appOf(thread, turn.app).sessionId === turn.sessionId) return;
    this.setSession(thread, turn.app, turn.sessionId);
    void this.saveThread(thread);
  }

  /** At most a few sessions: the least recently used idle one makes room. */
  private makeRoom(): void {
    if (this.live.size < ASSISTANT_MAX_PROCESSES) return;
    const idle = [...this.live.entries()].filter(([, l]) => !l.session.busy).sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
    if (idle) this.drop(idle[0]);
  }

  private keepLive(state: ThreadState, thread: AssistantThread, session: CloudSession | LocalSession, turn: Turn): void {
    const live: Live = { session, state, turn, lastUsed: Date.now(), idle: undefined };
    this.live.set(thread.id, live);
    this.touch(thread.id, live);
  }

  /** What a chat hears from its session, for the reply it's answering. `failed.resume`: it found at once that the saved session is gone. */
  private eventsFor(state: ThreadState, thread: AssistantThread, turn: Turn, failed = { resume: false }): SessionEvents {
    const answering = () => state.streaming !== null && state.streaming.id === turn.reply;
    /** A tool ran since the reply's last text: its next text is a new paragraph. */
    let afterTool = false;
    return {
      onSessionId: (id: string) => {
        if (turn.dropped) return;
        turn.sessionId = turn.copy = id;
        if (turn.seen) this.keepSessionId(thread, turn);
      },
      onText: (delta: string) => {
        if (!answering() || state.streaming?.body.role !== 'assistant') return;
        // After a tool call, a new paragraph (the owner's card-game run: never "to act.Only Arthur called").
        const was = state.streaming.body.text;
        const next = nextReplyText(was, delta, afterTool);
        // Where an update starts (its first words, or the first after a step), and what in the chat came just before it,
        // so a long turn shows each update in its place (mocks/assistant-long-turns.html, approved 2026-11-25).
        const starts = replyBlockStart(was, next.text, afterTool, next.newBlock);
        afterTool = next.newBlock;
        const streamingId = state.streaming.id;
        const blocks = state.streaming.body.blocks ?? [];
        const before = starts === null ? null : ([...state.messages].reverse().find((m) => m.id !== streamingId)?.id ?? null);
        state.streaming.body = { ...state.streaming.body, text: next.text, ...(starts === null ? {} : { blocks: [...blocks, { at: starts, after: before }] }) };
        this.schedulePush();
      },
      onTool: async (name: string, args: Record<string, unknown>, goingOn?: boolean): Promise<ToolOutput> => {
        // From a reply that's over, or a session the chat has let go of: nothing is read for it.
        if (!answering()) return { text: toolResult({ error: 'That reply is over.' }, false), isError: true, from: [] };
        afterTool = true;
        const out = await this.runTool(state, name, args, goingOn);
        // Held back from this app (to-cloud.ts): it's told nothing of it, so nothing of it is written down.
        if (turn.app !== 'ollama' && !resultMayGo(out.from ?? 'unknown', this.kept(), appOf(thread, turn.app).held)) return WITHHELD;
        if (await this.tell(state, turn.app, out.from ?? 'unknown')) return out;
        return { text: toolResult({ refused: 'Chord couldn’t save this chat, so it read nothing. Tell the user that.' }, false), isError: true, from: [] };
      },
      onPlanted: (passages: readonly string[]) => {
        if (!answering() || state.streaming?.body.role !== 'assistant') return;
        state.streaming.body = { ...state.streaming.body, planted: [...passages] };
        this.schedulePush();
      },
      onNotAllowed: () => void (answering() && this.activity(state, 'list_tabs', 'Didn’t list your tabs, because it had read a page. Ask about your tabs and it can.', '', false)),
      onLoading: (on: boolean) => {
        if (!answering()) return;
        const name = thread.model ?? '';
        state.loading = on && state.streaming ? { model: name, bytes: this.statuses.ollama?.models?.find((m) => m.name === name)?.bytes ?? null } : null;
        this.schedulePush();
      },
      onUsage: (usage: AssistantContextUsage) => {
        if (turn.dropped) return;
        state.context = usage;
        this.schedulePush();
      },
      onImageStart: () => {
        if (!answering() || state.streaming?.body.role !== 'assistant') return;
        state.streaming.body = { ...state.streaming.body, making: (state.streaming.body.making ?? 0) + 1 };
        this.schedulePush();
      },
      onImage: (_callId: string, made: MadeImage | null) => void (answering() && this.keepMadeImage(state, made)),
      onTurnEnd: (outcome: { status: 'done' | 'interrupted' | 'error'; error?: ProviderError }) => {
        if (!answering()) return;
        if (outcome.error?.left) this.leftHere(state);
        void this.finishTurn(state, outcome);
      },
      onExit: (error: ProviderError | null) => {
        turn.exit();
        if (this.live.get(thread.id)?.turn === turn) this.live.delete(thread.id);
        if (!turn.dropped) this.leaveUnsaved(thread.id, thread.provider, turn);
        // One the chat has let go of ends by itself: the reply under way isn't its.
        if (!answering()) return;
        if (error?.kind === 'resume-failed') {
          failed.resume = true;
          // From here it's fallBack's to deliver.
          state.delivering = null;
          void this.fallBack(state);
          return;
        }
        if (error) void this.finishTurn(state, { status: 'error', error });
      },
    };
  }

  /** How to start a provider's CLI, looked for if it hasn't been; null when it isn't installed. */
  private async launchFor(provider: AssistantCli): Promise<Launch | null> {
    if (!this.statuses[provider]) await this.refreshProviders('never');
    // Still looking inside WSL (Setup just opened): that answer decides.
    if (!this.statuses[provider]?.installed && this.wslLookup) await this.wslLookup;
    return this.statuses[provider]?.installed ? (this.launches[provider] ?? null) : null;
  }

  /** The stored session is gone (deleted, CLI upgraded, other provider): start again, with the chat's newest turns as data. */
  private async fallBack(state: ThreadState): Promise<void> {
    const thread = state.thread!;
    // Whatever is left of it, if it's only that the app couldn't go on with it.
    this.leaveCopy(thread.id, thread.provider, appOf(thread, thread.provider).sessionId);
    this.setSession(thread, thread.provider, null);
    state.context = null;
    await this.saveThread(thread);
    const lastUser = [...state.messages].reverse().find((m) => m.body.role === 'user');
    // The divider goes before the message that's being answered again.
    if (lastUser) {
      const index = state.messages.indexOf(lastUser);
      const divider: AssistantMessage = { id: uuidv7(), threadId: thread.id, createdAt: lastUser.createdAt - 1, body: { role: 'divider', text: 'Continued with a summary' } };
      state.messages.splice(index, 0, divider);
      await this.persistence.assistant({ op: 'saveMessage', message: divider }).catch(() => undefined);
    }
    if (lastUser) await this.deliver(state, lastUser, []);
  }

  private touch(threadId: string, live: Live): void {
    live.lastUsed = Date.now();
    clearTimeout(live.idle);
    live.idle = setTimeout(() => {
      if (!live.session.busy) this.drop(threadId);
    }, ASSISTANT_PROCESS_IDLE_MS);
    live.idle.unref?.();
  }

  private drop(threadId: string): void {
    const live = this.live.get(threadId);
    if (!live) return;
    clearTimeout(live.idle);
    this.live.delete(threadId);
    const { busy } = live.session;
    live.session.close();
    // Its reply under way ends as interrupted, now; what it says after that is nobody's.
    const { state } = live;
    const reply = live.turn.reply;
    live.turn.dropped = true;
    live.turn.reply = null;
    if (live.session.provider !== 'ollama') {
      this.endingOf(threadId, live.turn.exited);
      this.leaveUnsaved(threadId, live.session.provider, live.turn);
    }
    if (busy && reply !== null && state.streaming?.id === reply) void this.finishTurn(state, { status: 'interrupted' });
  }

  private close(state: ThreadState): void {
    this.leaveChat(state, true);
    if (state.thread) this.drop(state.thread.id);
  }

  private async finishTurn(state: ThreadState, outcome: { status: 'done' | 'interrupted' | 'error'; error?: ProviderError }): Promise<void> {
    // An image Codex made a moment ago is kept with the reply once it's written.
    if (state.saving.size) await Promise.all(state.saving);
    const streaming = state.streaming;
    if (!streaming || streaming.body.role !== 'assistant') return;
    state.streaming = null;
    // The turn's over: no acting until the next message (the lease's own tail still ends what the last action sent).
    state.actTab = null;
    // Its bars come down with it (they stayed on between its steps).
    for (const [nodeId, owner] of [...this.bars]) {
      if (owner !== state.control.id) continue;
      clearTimeout(this.barIdle.get(nodeId));
      this.barIdle.delete(nodeId);
      this.barFor(nodeId, null, owner);
    }
    state.startedAt = null;
    state.loading = null;
    // Cards still waiting go with the turn, each answered no.
    // A tab of yours's lease asks on its own after the turn (what the page still sends, a download its click started:
    // M2e-2b): those cards stay until answered, or the lease ends.
    state.control.cancelCards(outlivesTurn);
    const text = streaming.body.text;
    const citations: AssistantCitation[] = [];
    for (const seg of splitCitations(text)) {
      if (seg.kind !== 'citation' || citations.some((c) => c.n === seg.n)) continue;
      const nodeId = state.refs.get(seg.ref) ?? null;
      const node = nodeId ? nodeOf(this.browser.store.state, nodeId) : undefined;
      // A PDF's page comes from the text the assistant read, not from the model.
      const pdf = nodeId ? state.pdfs.get(nodeId) : undefined;
      const page = pdf ? pdfPageOf(pdf.pages, seg.quote) : null;
      citations.push({
        n: seg.n,
        ref: seg.ref,
        quote: seg.quote,
        url: pdf?.url ?? (node?.kind === 'tab' ? node.url : ''),
        title: node?.kind === 'tab' ? node.title : '',
        tabId: node ? nodeId : null,
        ...(page ? { page } : {}),
      });
    }
    const images = streaming.body.images ?? [];
    const body: AssistantMessageBody = { role: 'assistant', text, citations, status: outcome.status, ...(outcome.error ? { error: outcome.error.message } : {}), ...(images.length ? { images } : {}), ...(streaming.body.blocks?.length ? { blocks: streaming.body.blocks } : {}), ...(streaming.body.planted?.length ? { planted: streaming.body.planted } : {}), ...marks(marksOf(streaming)) };
    if (outcome.status === 'error') state.lastError = outcome.error ?? null;
    // The model isn't on this computer (any more): what the panel says about it, and its menu, are asked for again.
    if (outcome.error?.kind === 'model' && state.thread?.provider === 'ollama') void this.refreshProviders('never');
    if (text.trim() || images.length || outcome.status !== 'done') {
      const message = { ...streaming, body };
      state.messages.push(message);
      await this.persistence.assistant({ op: 'saveMessage', message }).catch(() => undefined);
    }
    if (state.thread) {
      state.thread.updatedAt = Date.now();
      state.thread.lastUsedAt = Date.now();
      await this.saveThread(state.thread);
      const live = this.live.get(state.thread.id);
      if (live) this.touch(state.thread.id, live);
    }
    this.schedulePush();
    // Quitting: what's queued isn't sent, to a provider that's never started (#684).
    if (this.quitting) return;
    const next = state.queue.shift();
    const with_ = state.queuedWith.shift();
    const tab = state.queuedTab.shift() ?? null;
    const queuedImages = state.queuedImages.shift() ?? [];
    const from = state.queuedFrom.shift() ?? 'unknown';
    if (next && state.windowId && outcome.status !== 'error') void this.send(state.windowId, state, next, with_, undefined, tab, queuedImages, from);
  }

  private async addMessage(state: ThreadState, body: AssistantMessageBody): Promise<AssistantMessage> {
    const message: AssistantMessage = { id: uuidv7(), threadId: state.thread!.id, createdAt: Date.now(), body };
    state.messages.push(message);
    if (!this.gone.has(message.threadId)) await this.persistence.assistant({ op: 'saveMessage', message: saved(message) }).catch(() => undefined);
    this.schedulePush();
    return message;
  }

  private async updateMessage(message: AssistantMessage, body: AssistantMessageBody): Promise<void> {
    message.body = body;
    if (!this.gone.has(message.threadId)) await this.persistence.assistant({ op: 'saveMessage', message: saved(message) }).catch(() => undefined);
    this.schedulePush();
  }

  /** Whether it's on the disk now. */
  private async saveThread(thread: AssistantThread): Promise<boolean> {
    if (this.gone.has(thread.id)) return false;
    const ok = await this.persistence.assistant({ op: 'saveThread', thread }).then(() => true, () => false);
    if (ok) this.unsaved.delete(thread.id);
    else this.unsaved.set(thread.id, thread);
    return ok;
  }

  private async refreshRecent(chordId: string): Promise<void> {
    const result = await this.persistence.assistant({ op: 'threads', chordId, limit: THREADS_IN_MENU }).catch(() => ({ threads: [] as AssistantThread[] }));
    this.recent.set(chordId, (result.threads ?? []).map((t) => ({ id: t.id, title: t.title, lastUsedAt: t.lastUsedAt })));
    this.schedulePush();
  }

  /* ---------- Tools: the shared control layer (main/control/), with this chat as its agent ---------- */

  /** The acting host for a chat (S18 M2e-2a): what assistant/scope.ts asks before and during each action. */
  private actingHost(s: ThreadState): ReturnType<NonNullable<DuetHost['acting']>> {
    return {
      on: () => this.acting(),
      offScreen: (node, windowId) => this.offScreen({ nodeId: node.id, windowId }),
      latched: (why) => {
        if (why === USER_TAB_REFUSALS.tookOver && s.stopUnsaid) this.sayStopped(s);
      },
      siteOf: siteOfUrl,
      siteAllowed: (site) => this.settings.actSites.includes(site),
      keepSite: (site) => this.browser.store.dispatch({ t: 'settings.set', settings: { assistant: { actSites: [...this.settings.actSites, site] } } }),
      // The bar stays on from the first step until the turn ends, Stop, your taking the tab or a long idle; between
      // steps it says it's working (the owner, 2026-11-24: never on and off with each step).
      doing: (nodeId, doing) => {
        clearTimeout(this.barIdle.get(nodeId));
        this.barIdle.delete(nodeId);
        if (doing) {
          this.acted.add(s);
          return this.barFor(nodeId, barDoing(doing), s.control.id);
        }
        // Acting over for the message (Stop, your hands, a switch, the panel closed: Neon's S3 on #150): no bar again.
        if (s.actEnded || !s.streaming || s.control.isStopped || s.actTab?.nodeId !== nodeId) return this.barFor(nodeId, null, s.control.id);
        this.barFor(nodeId, BAR_BETWEEN, s.control.id);
        const idle = setTimeout(() => {
          this.barIdle.delete(nodeId);
          this.barFor(nodeId, null, s.control.id);
        }, BAR_IDLE_MS);
        idle.unref?.();
        this.barIdle.set(nodeId, idle);
      },
      // What the lease caught there since the last result, for the next one (Claude's S1, round 2 of #150). #348: split
      // by when the step began: its own, and those from before it; a print once in each (Argon's B4).
      caught: (node, since) => {
        const caught = s.caught.get(node.id) ?? [];
        s.caught.delete(node.id);
        return { caught: notesSaid(caught.filter((n) => n.at >= since)), earlier: notesSaid(caught.filter((n) => n.at < since)) };
      },
      // #348: the tab's clipboard put back before its notes are taken, so the step that copied hears it.
      settle: async (node) => {
        const contents = this.browser.tabs.get(node.id)?.webContents;
        if (contents && !contents.isDestroyed()) await userTabPutBack(contents);
      },
      lease: {
        begin: async (node, going) => {
          const contents = this.browser.tabs.get(node.id)?.webContents;
          if (!contents || contents.isDestroyed()) return 'That tab could not be loaded.';
          // A tab of yours whose page crashed (Chord reloads it): said so, never its developer tools (#336, Neon's NSF2).
          if (contents.isCrashed()) return ACT_REFUSALS.crashedYours;
          const action = await beginUserAction(contents, s.control.id, {
            siteOf: originOf,
            ask: this.tailCard(s, node.id, contents),
            kept: this.sendGrantsFor(s, node.id),
            // What its click set off, caught in the moment after (M2e-2b, A6): a muted row each.
            note: (what, detail, from, fromPage) => {
              // Closed tabs' notes never stay behind (#348, Argon's N2), nor their rows' (#395).
              for (const id of s.caught.keys()) if (nodeOf(this.browser.store.state, id)?.kind !== 'tab') s.caught.delete(id);
              for (const id of s.noteRows.keys()) if (nodeOf(this.browser.store.state, id)?.kind !== 'tab') s.noteRows.delete(id);
              for (const id of s.moreRows.keys()) if (nodeOf(this.browser.store.state, id)?.kind !== 'tab') s.moreRows.delete(id);
              for (const id of s.leaseStarts.keys()) if (nodeOf(this.browser.store.state, id)?.kind !== 'tab') s.leaseStarts.delete(id);
              const said = this.userTabNote(node.id, contents, what, detail, from, fromPage);
              if (said === null) return;
              // In the chat, and in the next result there, so the model never says done when the page said no. When it
              // came, so that result tells its own from earlier ones (#348); the same words grouped as it's taken (#371).
              waitFor(s.caught, node.id, said, PAGE_WORDED.has(what), s.leaseStarts.get(node.id) ?? 0);
              if (s.thread) this.noteRow(s, node.id, said, contents.isDestroyed() ? '' : contents.getURL(), PAGE_WORDED.has(what));
            },
            askDownload: async (download, signal) => {
              if (contents.isDestroyed()) return false;
              const takeDown = new AbortController();
              signal.addEventListener('abort', () => takeDown.abort(), { once: true });
              const answer = await s.control.ask(
                {
                  kind: 'step',
                  tool: 'act',
                  description: 'start a download',
                  target: [contents.getURL()],
                  tab: node.id,
                  subject: `${node.id}|download|${randomBytes(4).toString('hex')}`,
                  // Its own site, where its redirects end, never the page's (Neon's B5 on #150); its name already made safe.
                  step: { why: 'confirm', ...downloadShown(download, contents.getURL()), fields: [], more: 0 },
                  takeDown: takeDown.signal,
                },
                signal,
                CONTROL_WAIT_MS,
              );
              if (answer === 'waiting') takeDown.abort();
              return answer === 'once';
            },
            clipboard: electronClipboard,
            siteOfPage: siteOfUrl,
          }, going);
          const begun = action.begun;
          if (begun === 'busy') return 'Another chat is acting in this tab. Wait for it to finish, or ask the user.';
          // #607: the tab can reach another window of a site it has, which nothing would hold.
          if (begun === 'reach') return this.reachRefusal(action.reach);
          // #608: a background worker of the tab's site that Chord couldn't hold, which would send unasked.
          if (begun === 'workers') return USER_TAB_REFUSALS.workers;
          if (begun === 'joined') return USER_TAB_REFUSALS.joined;
          // Acting ended, or Stop, while the lease was being had: let go of at once, never tracked (Neon's B2, round 2).
          if (begun === 'on' && (s.actEnded || s.control.isStopped)) {
            endUserLease(contents, s.control.id);
            // Stop in the same words as every tool's (#344).
            return s.actEnded ?? CONTROL_REFUSALS.stopped;
          }
          // Stop (or the end of acting) wins over a crash at the same moment (#344): what the user did, said first.
          if (begun === 'no' && (s.actEnded || s.control.isStopped)) return s.actEnded ?? CONTROL_REFUSALS.stopped;
          // Its page crashed while the lease was being had: the crash, never its developer tools (#336, Neon's SF2).
          if (begun === 'no' && !contents.isDestroyed() && contents.isCrashed()) return ACT_REFUSALS.crashedYours;
          // GHSA-282j: a frame moved on unfollowed while acting: no acting until the page is loaded anew.
          if (begun === 'no' && tabTripped(contents)) return ACT_REFUSALS.frameLeft;
          if (begun === 'no') return 'Chord can’t check this page now (its developer tools may have it). Ask the user to close them, then to ask again.';
          // (Its *Allow for this chat* stays with the chat through a begin that was cancelled: only taking the tab
          // mid-action ends it.)
          s.leased.add(node.id);
          // #395: the step's notes from here on are its own: a repeat past the cap never folds onto an earlier one.
          s.leaseStarts.set(node.id, stamp());
          s.actionEnds.set(node.id, [...(s.actionEnds.get(node.id) ?? []), action.end]);
          return null;
        },
        // This action's own end: it does nothing to a lease that came after it (Neon's B3, round 3 of #147).
        end: (node) => s.actionEnds.get(node.id)?.shift()?.(),
        // Where navigate or back goes (M2e-2c): a page there sending the tab on to another site asks.
        going: (node, url) => {
          const contents = this.browser.tabs.get(node.id)?.webContents;
          if (contents && !contents.isDestroyed()) userTabGoing(contents, url);
        },
      },
    };
  }

  /** A tool call from the chat's provider: the control layer answers it, within the chat's scope. */
  /**
   * `goingOn`: Chord itself reads on in the page it was just let read (a local model's long pages): the same read, so it isn't
   * asked about again for each part. Only that tab, while it's at that address; every other rule holds for each part.
   */
  private async runTool(state: ThreadState, name: string, args: Record<string, unknown>, goingOn = false): Promise<ToolOutput> {
    if (!state.thread) return { text: toolResult({ error: `Unknown tool ${name}` }, false), isError: true };
    const node = name === 'read_tab' ? nodeOf(this.browser.store.state, state.refs.get(String(args['tab_id'])) ?? '') : undefined;
    const at = node?.kind === 'tab' ? { nodeId: node.id, url: node.url } : null;
    if (!goingOn || state.readingOn?.nodeId !== at?.nodeId || state.readingOn?.url !== at?.url) state.readingOn = null;
    const out = await runControlTool(this.scopeOf(state), this.browser, name, args);
    state.readingOn = name === 'read_tab' && !out.isError ? at : null;
    return out;
  }

  /** The chat's ControlScope (assistant/scope.ts), made the first time a tool is called. */
  private scopeOf(state: ThreadState): ControlScope {
    state.scope ??= duetScope(state, {
      browser: this.browser,
      settings: () => this.settings,
      readable: (node) => this.readable(node),
      agentOf: (node) => this.agentOf(node),
      activeTab: (windowId) => this.activeTab(windowId),
      activity: (chat, tool, summary, detail, ok) => this.activity(chat as ThreadState, tool, summary, detail, ok),
      ...(buildActs() ? { acting: (chat: DuetChat) => this.actingHost(chat as ThreadState) } : {}),
      search: (chat, tool, query) => this.searchFor(chat as ThreadState, tool, query),
      fills: (chat) => {
        const s = chat as ThreadState;
        return {
          refuse: () => (s.streaming && s.fillTurn === s.streaming.id ? 'You already showed the user values for this message. Wait for their answer.' : null),
          show: async (node, card, form) => {
            // A newer card takes the place of one still waiting.
            for (const m of s.messages) if (m.body.role === 'tool' && m.body.fill?.status === 'pending') await this.endFill(s, m, 'expired', 'Newer values are below.');
            s.fillTurn = s.streaming?.id ?? null;
            const message = await this.addMessage(s, { role: 'tool', tool: 'propose_fill', summary: `Suggested values for ${fieldCount(card.fields.length)} in “${card.title}”`, detail: card.site, ok: true, fill: card });
            s.fills.set(message.id, { nodeId: node.id, token: form.token, read: form.read });
          },
        };
      },
    }, agentActions({ packaged: app.isPackaged }), goOutline(), flatFind());
    return state.scope;
  }

  /**
   * The gate's card, as the chat shows it: an approval message, kept as a
   * record of the answer. Stop or the turn ending takes it down, as a no.
   */
  private async showCard(state: ThreadState, card: ControlCard, signal: AbortSignal): Promise<'once' | 'always' | 'deny'> {
    const act = actCard(card);
    const message = await this.addMessage(state, { role: 'approval', tool: card.tool, description: act ? act.title : card.description, target: act ? [] : card.target, decision: 'pending', ...(act ? { act } : {}) });
    // Show me (a risky step's): the element outlined in its page, the card still up.
    if (card.show) state.shows.set(message.id, card.show);
    const decision = await new Promise<Decision>((resolve) => {
      if (signal.aborted) return resolve('denied');
      state.pending.set(message.id, resolve);
      signal.addEventListener(
        'abort',
        () => {
          if (state.pending.get(message.id) !== resolve) return;
          state.pending.delete(message.id);
          resolve('denied');
        },
        { once: true },
      );
    });
    state.shows.delete(message.id);
    if (message.body.role === 'approval') await this.updateMessage(message, { ...message.body, decision });
    // An acting card's answers (S18 M2e-2a): a site card's *Allow for this chat* is the gate's once (kept for the chat),
    // its *Always on this site* the gate's always (kept in Settings); a send card's *Allow for this chat* is its
    // *Allow until done* (always: those origins, this tab, the chat's life). A read card's as before.
    if (act) {
      if (decision === 'denied') return 'deny';
      if (act.kind === 'site') return decision === 'always' ? 'always' : 'once';
      if (act.kind === 'send') return decision === 'thread' ? 'always' : 'once';
      return 'once';
    }
    return decision === 'thread' || decision === 'always' ? 'always' : decision === 'once' ? 'once' : 'deny';
  }

  /**
   * #371, #398: a note's muted row in the chat. A repeat (the same words and address) counts on its tab's row anywhere in
   * the current run of activity rows (*… (N times)*), never on one the user has moved past (anything else after it: the
   * assistant's words or image, a card, your message); else a new row. The page's own words (`pageWorded`) are at most
   * NOTE_ROWS rows a tab since your last message, then one row of how many more came; Chord's own notes (a picker, a
   * print, the clipboard) always get their row (#412).
   */
  private noteRow(state: ThreadState, nodeId: NodeId, said: string, detail: string, pageWorded: boolean): void {
    // Your last message: a tab's rows, and its cap, are counted from there (#398).
    const yours = state.messages.findLastIndex((m) => m.body.role === 'user');
    const since = (row: NoteRow) => state.messages.indexOf(row.message) > yours;
    const rows = (state.noteRows.get(nodeId) ?? []).filter(since);
    // A row a repeat may count on: in the current run of activity rows, nothing but activity rows after it in the chat,
    // and none of the assistant's reply streaming after them (a block, an image being made: Fable's and Carbon's B1 on
    // #395). Never one the user has moved past (#395's rule).
    const inRun = (message: AssistantMessage) => {
      const at = state.messages.indexOf(message);
      if (at < 0) return false;
      const after = state.messages.slice(at);
      // A fill card breaks it, as the chat shows it (#412: only plain steps are a run).
      if (!after.slice(1).every((m) => m.body.role === 'tool' && !m.body.fill)) return false;
      const body = state.streaming?.body;
      if (body?.role !== 'assistant') return true;
      return (body.making ?? 0) === 0 && !after.some((m) => body.blocks?.some((b) => b.after === m.id));
    };
    const counted = (row: NoteRow, summary?: string) => {
      row.count++;
      // Its words as they are, its count apart (#395); the more row's words are its count (Chord's own, never the
      // page's: #398). Saved with the next push, never once a repeat.
      if (row.message.body.role === 'tool') row.message.body = { ...row.message.body, ...(summary === undefined ? { times: row.count } : { summary, more: row.count }) };
      this.dirtyRows.add(row.message);
      this.schedulePush();
    };
    // The same words and address, anywhere in the run (A, B, A, B: two rows: #398); else a new row.
    const same = rows.findLast((r) => r.text === said && r.detail === detail && inRun(r.message));
    if (same) return counted(same);
    // Past NOTE_ROWS of this tab's since your last message: one row says how many more came (#398).
    // Chord's own notes never count against it, nor are folded into it (#412, Carbon's SF1: the clipboard's warning).
    if (pageWorded && rows.filter((r) => r.pageWorded).length >= NOTE_ROWS) {
      const more = state.moreRows.get(nodeId);
      if (more && since(more) && inRun(more.message)) return counted(more, moreNotes(more.count + 1));
      state.moreRows.set(nodeId, { text: '', detail, message: this.addNoteRow(state, moreNotes(1), detail, 1), count: 1, pageWorded: true });
      return;
    }
    state.noteRows.set(nodeId, [...rows, { text: said, detail, message: this.addNoteRow(state, said, detail), count: 1, pageWorded }]);
  }

  /** A note's row, added now, not after its save: the next repeat finds it. */
  private addNoteRow(state: ThreadState, summary: string, detail: string, more?: number): AssistantMessage {
    const message: AssistantMessage = { id: uuidv7(), threadId: state.thread!.id, createdAt: Date.now(), body: { role: 'tool', tool: 'act', summary, detail, ok: false, ...(more ? { more } : {}) } };
    state.messages.push(message);
    void this.persistence.assistant({ op: 'saveMessage', message: saved(message) }).catch(() => undefined);
    this.schedulePush();
    return message;
  }

  /** #395: note rows whose count changed since they were saved, saved together (each push, and as Chord quits). */
  private readonly dirtyRows = new Set<AssistantMessage>();

  private saveDirtyRows(): void {
    for (const message of this.dirtyRows) void this.persistence.assistant({ op: 'saveMessage', message: saved(message) }).catch(() => undefined);
    this.dirtyRows.clear();
  }

  private async activity(state: ThreadState, tool: string, summary: string, detail = '', ok = true): Promise<void> {
    await this.addMessage(state, { role: 'tool', tool, summary, detail, ok });
  }

  /** search_history and search_archive: sites on the Never list stay out of the results, as do chords where the assistant is off. */
  private async searchFor(state: ThreadState, tool: 'search_history' | 'search_archive', query: string): Promise<Record<string, string>[]> {
    const allowed = (url: string, chordId?: string) =>
      !isNeverReadable(url, this.settings.neverSites) && !(chordId && (this.settings.offChords.includes(chordId) || this.isPrivateChord(chordId)));
    if (tool === 'search_history') {
      const result = await this.persistence.search(query, state.chordId);
      return result.history
        .filter((h) => allowed(h.url))
        .slice(0, 20)
        .map((h) => ({ title: h.title, url: h.url, last_visit: new Date(h.lastVisitAt).toISOString() }));
    }
    const page = await this.persistence.archiveList(query, 40);
    return page.items
      .filter((a) => allowed(a.url, a.chordId))
      .slice(0, 20)
      .map((a) => ({ title: a.title, url: a.url, archived: new Date(a.archivedAt).toISOString() }));
  }

  /** The tab's page, loading it if it's asleep or wasn't opened since launch (a citation's tab). */
  private async loadedContents(nodeId: NodeId) {
    // A view whose page is gone (its renderer died) has none to wait on.
    const contents = pageOf(this.browser.tabs.ensure(nodeId));
    if (!contents) return null;
    if (contents.isLoading()) {
      await new Promise<void>((done) => {
        const timer = setTimeout(done, 15_000);
        contents.once('did-stop-loading', () => {
          clearTimeout(timer);
          done();
        });
      });
    }
    return contents.isDestroyed() ? null : contents;
  }

  /* ---------- Filling forms (D16, ARCHITECTURE.md §11.6) ---------- */

  /**
   * A card's Fill: your values, checked again here against what Chord read,
   * into the page it read them from, if that's still the tab on screen in this
   * window at the same address. Then the toast's Undo.
   */
  private async fill(windowId: WindowId, state: ThreadState, messageId: string, edits: readonly { id: string; value: string | boolean }[]): Promise<void> {
    // Pressed twice: the second would find the fields already filled and keep them as what Undo goes back to.
    if (this.filling.has(messageId)) return;
    this.filling.add(messageId);
    try {
      await this.fillOnce(windowId, state, messageId, edits);
    } finally {
      this.filling.delete(messageId);
    }
  }

  private async fillOnce(windowId: WindowId, state: ThreadState, messageId: string, edits: readonly { id: string; value: string | boolean }[]): Promise<void> {
    const message = state.messages.find((m) => m.id === messageId);
    if (message?.body.role !== 'tool' || message.body.fill?.status !== 'pending') return;
    const card = message.body.fill;
    const meta = state.fills.get(messageId);
    if (!meta) return this.endFill(state, message, 'expired', 'This suggestion has ended, so nothing was filled.');
    if (this.settings.readsNothing) return this.endFill(state, message, 'expired', 'What it can read is set to Nothing, so nothing was filled.');
    const node = nodeOf(this.browser.store.state, meta.nodeId);
    if (node?.kind !== 'tab') return this.endFill(state, message, 'expired', 'The tab is closed, so nothing was filled.');
    if (!this.readable(node)) return this.endFill(state, message, 'expired', 'This site can’t be read any more, so nothing was filled.');
    // Another tab in front: the card waits, and says how to go on.
    if (this.activeTab(windowId)?.id !== node.id) return this.noteFill(message, `Go back to “${card.title}” to fill it.`);
    const contents = pageOf(this.browser.tabs.get(node.id));
    if (!contents || contents.isDestroyed() || !samePage(meta.read.url, contents.getURL())) return this.endFill(state, message, 'expired', FILL_PROBLEMS.navigated);
    const checked = fillWrites(meta.read, card.fields, edits);
    if (!checked.ok) return this.noteFill(message, checked.problems.join(' '));
    if (checked.writes.length === 0) return this.noteFill(message, 'Choose at least one field to fill.');
    const undo = randomBytes(12).toString('hex');
    const highlight = { color: this.browser.accentOf(node.id) ?? 'Highlight', ms: durations.fillHighlight, stagger: durations.stagger, easing: easing.standard };
    const outcome = await controlPage(contents, this.browser.tabs).fillForm({ token: meta.token, writes: checked.writes, undo, highlight });
    if (!outcome.ok) return this.endFill(state, message, 'expired', FILL_PROBLEMS[outcome.why]);
    // Fields that changed as the others went in (a country's states) were left as they were: the card names them.
    const note = fillChangedNote(meta.read.fields.filter((f) => outcome.skipped.includes(f.key)).map((f) => f.label));
    await this.endFill(state, message, 'filled', note || undefined, outcome.filled);
    this.fillUndos.set(undo, { state, messageId, windowId, nodeId: node.id, url: contents.getURL() });
    while (this.fillUndos.size > FILL_UNDOS) this.fillUndos.delete(this.fillUndos.keys().next().value!);
    this.toast(windowId, { id: `assistant-fill:${messageId}`, message: `Filled ${fieldCount(outcome.filled)} on ${card.site}`, action: { label: 'Undo', command: { t: 'assistant.undoFill', token: undo } } });
  }

  /** A fill's Undo (its toast): the page puts back each field the fill changed, unless you've changed it since. */
  async undoFill(token: string): Promise<void> {
    const u = this.fillUndos.get(token);
    if (!u) return;
    this.fillUndos.delete(token);
    const contents = pageOf(this.browser.tabs.get(u.nodeId));
    const result = contents && !contents.isDestroyed() && samePage(u.url, contents.getURL()) ? await controlPage(contents, this.browser.tabs).undoFill(token) : null;
    if (!result) return this.toast(u.windowId, { id: `assistant-fill:${u.messageId}`, message: 'Couldn’t undo: the page has moved on' });
    const message = u.state.messages.find((m) => m.id === u.messageId);
    if (message) await this.endFill(u.state, message, 'undone', result.kept ? `${fieldCount(result.kept)} you changed since stayed as you left ${result.kept === 1 ? 'it' : 'them'}.` : undefined);
  }

  /** A card that waits with a note: what to do before Fill can work. */
  private async noteFill(message: AssistantMessage, note: string): Promise<void> {
    if (message.body.role !== 'tool' || !message.body.fill) return;
    await this.updateMessage(message, { ...message.body, fill: { ...message.body.fill, note } });
  }

  /** A card ends: filled, undone, not now, or nothing filled and why. Its saved line says which (*Filled 4 fields in “Sign up”*). */
  private async endFill(state: ThreadState, message: AssistantMessage, status: Exclude<AssistantFillCard['status'], 'pending'>, note?: string, filled?: number): Promise<void> {
    if (message.body.role !== 'tool' || !message.body.fill) return;
    const { note: _waiting, ...card } = message.body.fill;
    const count = filled ?? card.filled ?? 0;
    const summary =
      status === 'filled' ? `Filled ${fieldCount(count)} in “${card.title}”` : status === 'undone' ? `Filled ${fieldCount(count)} in “${card.title}”, then undid it` : `Didn’t fill “${card.title}”`;
    state.fills.delete(message.id);
    await this.updateMessage(message, {
      ...message.body,
      summary,
      ok: status === 'filled' || status === 'undone',
      fill: { ...card, status, ...(note ? { note } : {}), ...(status === 'filled' ? { filled: count } : {}) },
    });
  }

  /* ---------- Citations, export ---------- */

  private async openCitation(windowId: WindowId, state: ThreadState, messageId: string, n: number): Promise<void> {
    const message = state.messages.find((m) => m.id === messageId);
    if (message?.body.role !== 'assistant') return;
    const citation = message.body.citations.find((c) => c.n === n);
    if (!citation) return;
    const node = citation.tabId ? nodeOf(this.browser.store.state, citation.tabId) : undefined;
    if (node?.kind === 'tab') {
      this.browser.store.dispatch({ t: 'tab.activate', windowId, nodeId: node.id });
      const contents = await this.loadedContents(node.id);
      if (!contents) return;
      // Scroll to the quote and mark it, as find in page does (Chromium's PDF viewer included), in reader view if it's open.
      const matches = await findMatches(pageOf(this.browser.readers.viewFor(node.id)) ?? contents, citation.quote);
      // A PDF quote the viewer can't find as written (a word split across lines): open its page instead.
      // The viewer reads #page= only when it loads, so it reloads there.
      // Never in an agent's tab (S18 M2e-1): the assistant doesn't move an agent's page.
      if (!matches && citation.page && !contents.isDestroyed() && this.agentOf(node) === null) {
        // Through the session's gate (#326).
        this.browser.tabs.reopenAt(contents, pdfPageUrl(contents.getURL(), citation.page));
      }
      return;
    }
    // Only a web page: a chat can come from a file (S15 §5), and its links are checked again here, where they open.
    if (citation.url && WEB_PAGE.test(citation.url)) {
      this.browser.store.dispatch({ t: 'tab.open', windowId, url: citation.page ? pdfPageUrl(citation.url, citation.page) : textFragmentUrl(citation.url, citation.quote) });
    }
  }

  private async exportThread(state: ThreadState): Promise<void> {
    if (!state.thread) return;
    const lines = [`# ${state.thread.title}`, ''];
    const names = this.tabNames(state);
    for (const m of state.messages) {
      if (m.body.role === 'user') lines.push(`**You:** ${m.body.text}`, '');
      else if (m.body.role === 'assistant') {
        lines.push(`**Assistant:** ${nameTabs(stripCitations(m.body.text), names)}`, '');
        for (const c of m.body.citations) lines.push(`[${c.n}] ${c.title} — ${c.url} — “${c.quote}”`);
        if (m.body.citations.length) lines.push('');
      } else if (m.body.role === 'approval') lines.push(`*${m.body.description}: ${m.body.decision}*`, '');
    }
    const { downloadsDir } = await import('../downloads');
    const safe = state.thread.title.replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 60) || 'Chat';
    const file = join(downloadsDir(), `${safe}.md`);
    await writeFile(file, lines.join('\n'), 'utf8');
    const shell = state.windowId ? this.browser.window(state.windowId)?.shell.webContents : undefined;
    if (shell) send(shell, 'toast:show', { id: `assistant-export:${state.thread.id}`, message: `Saved “${safe}.md” to Downloads` });
  }

  /* ---------- Deleting ---------- */

  /** A chat is going: whatever it has under way ends here, also a message whose app is still starting, and what waits behind it. */
  private end(threadId: string): void {
    this.gone.add(threadId);
    const state = this.threads.get(threadId);
    if (!state) return this.drop(threadId);
    state.over = true;
    state.queue = [];
    state.queuedWith = [];
    state.queuedTab = [];
    state.queuedImages = [];
    state.queuedFrom = [];
    this.close(state);
    state.delivering = null;
    state.streaming = null;
    this.threads.delete(threadId);
  }

  private async deleteThread(chordId: string, threadId: string): Promise<void> {
    this.end(threadId);
    // A new one shows at once: asked for a view meanwhile, this would find the one that's going, or another, and show that.
    const next = this.showing.get(chordId) === threadId ? this.fresh(chordId) : null;
    const result = await this.persistence.assistant({ op: 'deleteThread', threadId }).catch(() => null);
    if (!result) {
      if (!(await this.stillThere([threadId])).length) return;
      // It says so where Delete was pressed.
      if (next) next.undeleted = 'Chord couldn’t delete that chat, so it’s still in the list. Try again.';
      return this.schedulePush();
    }
    const { removed = [], images = [] } = result;
    this.leaveChats(removed);
    // (One that never got to the disk isn't among them.)
    this.unsaved.delete(threadId);
    await this.images.remove(images, !this.launches.codex?.wsl);
    this.dropDrafts(threadId);
    await this.refreshRecent(chordId);
  }

  /**
   * Chats a Chord file brought in, or its Undo took away (S15 §5): each
   * panel's list of recent chats follows, and one from a file that's open is
   * read again, so messages that came meanwhile show. Ones taken away end their
   * sessions first, and the providers' copies go, as Delete does.
   */
  async importChanged(removed: readonly AssistantThread[] = []): Promise<void> {
    const gone = new Set(removed.map((t) => t.id));
    for (const [key, state] of [...this.threads]) {
      const removedHere = Boolean(state.thread && gone.has(state.thread.id));
      // Only a chat that came from a file can have more of it now: an import adds nothing to one that was here.
      if (!removedHere && !state.thread?.importedAt) continue;
      // One with a message under way, on its way or waiting its turn stays as it is, unless it went.
      if (!removedHere && (state.streaming || state.sending || state.queue.length > 0)) continue;
      // Its session answers into the chat as it was in memory, so it goes too (#772): the next message goes on with the saved one.
      if (removedHere) this.end(key);
      else this.close(state);
      this.threads.delete(key);
    }
    for (const id of gone) this.end(id);
    this.dropDrafts(...gone);
    this.leaveChats(removed);
    for (const [chordId, from] of [...this.continueFrom]) if (from && gone.has(from.id)) this.continueFrom.set(chordId, null);
    for (const [chordId, key] of [...this.showing]) if (gone.has(key) || !this.threads.has(key)) this.showing.delete(chordId);
    for (const chordId of [...this.recent.keys()]) await this.refreshRecent(chordId);
    this.schedulePush();
  }

  /** Deleting these failed: the ones on the disk are chats again, and one that never got there stays gone. */
  private async stillThere(ids: readonly string[]): Promise<string[]> {
    const there: string[] = [];
    for (const threadId of ids) {
      const known = !this.unsaved.has(threadId) || (await this.persistence.assistant({ op: 'thread', threadId }).then((r) => Boolean(r.thread), () => true));
      if (known) there.push(threadId);
      else {
        this.unsaved.delete(threadId);
        this.dropDrafts(threadId);
      }
    }
    for (const id of there) this.gone.delete(id);
    return there;
  }

  /** Whether they're gone. */
  async clearAll(): Promise<boolean> {
    const goneBefore = new Set(this.gone);
    for (const [key, state] of [...this.threads]) {
      if (state.thread) this.end(state.thread.id);
      else this.leaveChat(state, true);
      this.threads.delete(key);
    }
    for (const id of [...this.live.keys()]) this.end(id);
    this.showing.clear();
    const result = await this.persistence.assistant({ op: 'deleteAll' }).catch(() => null);
    if (!result) {
      // They're all still there, and the panels show them again: never as if they were gone.
      await this.stillThere([...this.gone].filter((id) => !goneBefore.has(id)));
      this.recent.clear();
      this.schedulePush();
      return false;
    }
    this.leaveChats(result.removed ?? []);
    this.unsaved.clear();
    await rm(join(this.root, 'images'), { recursive: true, force: true }).catch(() => {});
    this.thumbs.clear();
    this.recent.clear();
    this.drafts = {};
    this.draftFrom = {};
    void this.savePanel();
    this.schedulePush();
    return true;
  }

  /**
   * "Delete really deletes": the provider's own copy of a thread, by its exact
   * session id. Claude keeps it under Chord's working-directory project folder;
   * Codex deletes its rollout through its own API. Nothing else is read.
   * False when it couldn't be tried, didn't work for now, or may be written again (its app goes on past EXIT_MS).
   */
  async deleteProviderCopy(thread: Pick<AssistantThread, 'provider' | 'providerSessionId'> & { id?: string }): Promise<boolean> {
    // Ollama keeps nothing: a chat with a local model is only Chord's.
    if (thread.provider === 'ollama') return true;
    const id = thread.providerSessionId;
    if (!id || !SESSION_ID.test(id)) return true;
    // Until the chat's app has ended, it may still write it.
    const ended = (await this.ending.get(thread.id ?? '')) ?? true;
    if (this.quitting) return false;
    if (thread.provider === 'claude') {
      // Claude names the folder after its working directory as the OS reports it: on macOS and Linux
      // with symlinks resolved (macOS's temp and other folders sit under /private); on Windows as
      // given (a short 8.3 name stays short). The session id is exact, so both places are safe to try.
      const cwd = join(this.root, 'empty');
      const resolved = await realpath(cwd).catch(() => cwd);
      let gone = true;
      const failed = () => void (gone = false);
      for (const dir of new Set([cwd, resolved])) {
        const folder = join(claudeConfigDir(), 'projects', claudeProjectFolder(dir));
        await rm(join(folder, `${id}.jsonl`), { force: true }).catch(failed);
        await rm(join(folder, id), { recursive: true, force: true }).catch(failed);
      }
      // Claude Code inside WSL keeps its sessions in the distro, under the distro's path to the same folder.
      const wsl = (this.launches.claude ?? this.inWsl.claude?.launch)?.wsl;
      if (wsl && !(await removeInWsl(wsl, wslClaudeSessionPaths(wsl, cwd, id)))) gone = false;
      return gone && ended;
    }
    if (!this.statuses.codex) await this.refreshProviders('never');
    const launch = this.launches.codex;
    if (!launch || this.quitting) return false;
    // Codex answering that it can't (it has no such thread) is an answer too. One that didn't start, crashed or never
    // answered isn't: that's tried again.
    let answered = false;
    await new Promise<void>((done) => {
      const session = new CodexSession(
        { launch, cwd: join(this.root, 'empty'), model: null, instructions: '', instructionsFile: '', resumeId: '__delete_only__', newSessionId: '', tools: [] },
        { onSessionId: () => undefined, onText: () => undefined, onTool: async () => resultForCloud({ from: [] }, [], []), onTurnEnd: () => undefined, onExit: () => done() },
      );
      this.deleter = session;
      const timer = setTimeout(() => session.close(), 10_000);
      void session.deleteThread(id).finally(() => {
        clearTimeout(timer);
        answered = session.alive;
        session.close();
      });
    });
    this.deleter = null;
    return answered && ended;
  }

  /**
   * A chat no longer uses this copy of it (another app was picked, its app couldn't go on with it, or it was let go of before
   * the chat had its id): it's deleted now, since nothing would know its id later.
   */
  private leaveCopy(threadId: string, provider: AssistantProvider, id: string | null): void {
    if (provider !== 'ollama' && id) this.leaveCopies([{ provider, id, chat: threadId }]);
  }

  /** Chats that went, every copy of theirs: the list is saved as one, before the first is deleted. `now`: not waited for at launch. */
  private leaveChats(threads: readonly AssistantThread[], now = true): void {
    const copies = new Map<string, LeftCopy>();
    const add = (t: AssistantThread) => {
      for (const { app, id } of sessionsOf(t)) if (app !== 'ollama') copies.set(`${app} ${id}`, { provider: app, id, chat: t.id });
    };
    for (const t of threads) {
      add(t);
      // Also the ids that couldn't be saved: the disk doesn't have them.
      const kept = this.unsaved.get(t.id);
      if (kept) add(kept);
      this.unsaved.delete(t.id);
    }
    this.leaveCopies([...copies.values()], now);
  }

  private leaveCopies(copies: readonly LeftCopy[], now = true): void {
    const more = copies.filter((c) => SESSION_ID.test(c.id));
    if (more.length === 0) return;
    this.left = [...this.left, ...more];
    void this.savePanel();
    if (now) void this.clearLeft();
  }

  /** A session that's over with the chat not having its id: the next one starts anew, so its copy is nobody's. */
  private leaveUnsaved(threadId: string, provider: AssistantProvider, turn: Turn): void {
    if (!turn.kept) this.leaveCopy(threadId, provider, turn.copy);
  }

  /** An app was let go of: until it has ended it may still write its copy. One that goes on past EXIT_MS isn't waited for. */
  private endingOf(chat: string, exited: Promise<void>): void {
    const before = this.ending.get(chat) ?? Promise.resolve(true);
    const ended = Promise.race([Promise.all([before, exited]).then(([all]) => all), new Promise<boolean>((ok) => setTimeout(() => ok(false), EXIT_MS).unref())]);
    this.ending.set(chat, ended);
    void ended.then(() => this.ending.get(chat) === ended && this.ending.delete(chat));
  }

  /** WSL is running now, so what's to be deleted in it can be. */
  private wslIsUp(): void {
    if (this.wslUp) return;
    this.wslUp = true;
    void this.clearLeft();
  }

  /**
   * Deletes what's left, one at a time, each once since launch; more that comes meanwhile goes the same way. One whose app is still
   * ending lets the others go first, and one in WSL waits until that's up. Quitting stops it: what's left is in panel.json.
   */
  private async clearLeft(): Promise<void> {
    if (this.clearing) return;
    this.clearing = true;
    try {
      const inWsl = (c: LeftCopy) => Boolean((this.launches[c.provider] ?? this.inWsl[c.provider]?.launch)?.wsl);
      for (;;) {
        const next = this.left.filter((c) => !this.tried.has(c) && (this.wslUp || !inWsl(c)));
        const copy = next.find((c) => !this.ending.has(c.chat ?? '')) ?? next[0];
        if (!copy || this.quitting) return;
        this.tried.add(copy);
        if (!(await this.deleteProviderCopy({ ...(copy.chat ? { id: copy.chat } : {}), provider: copy.provider, providerSessionId: copy.id }).catch(() => false))) continue;
        this.left = this.left.filter((c) => c !== copy);
        await this.savePanel();
      }
    } finally {
      this.clearing = false;
    }
  }

  /* ---------- Providers, settings ---------- */

  /**
   * What's installed and signed in. Windows, macOS and Linux installs are
   * checked every time. Inside WSL (Windows only, for a provider Windows
   * doesn't have) only when asked: `always` for Check again and Settings,
   * `if-needed` when the panel opens (while Setup shows, or the provider in
   * use lives in WSL), `never` at launch. The look runs in the background,
   * with a timeout, and Setup says it's looking meanwhile.
   */
  async refreshProviders(wsl: 'never' | 'if-needed' | 'always' = 'always'): Promise<ProviderStatus[]> {
    const native = await Promise.all(ASSISTANT_CLIS.map((p) => detect(p)));
    for (const found of native) this.setDetected(found.status.installed ? found : (this.inWsl[found.status.provider] ?? found));
    // Ollama is asked what it has only while models on this computer are on, or while Setup or Settings → Assistant shows
    // what's here (`always`): for anyone else Chord never contacts it, running or not.
    if (this.localOn() || wsl === 'always' || this.setupShows()) this.statuses.ollama = await detectOllama();
    this.schedulePush();
    const missing = ASSISTANT_CLIS.filter((p, i) => !native[i]!.status.installed && mayBeInWsl(p));
    if (missing.length && this.wantsWsl(wsl)) await this.lookInWsl(missing);
    return this.providerStatuses;
  }

  /** Models on this computer are on: Settings → Assistant's Ollama, with the assistant itself on. */
  private localOn(): boolean {
    return this.settings.enabled && this.settings.localModels;
  }

  /** A panel is open on Setup, with its list of what's on this computer: nothing chosen, or it isn't ready. */
  private setupShows(): boolean {
    if (!this.settings.enabled || ![...this.panels.values()].some((p) => p.open)) return false;
    const chosen = this.settings.provider ? this.statuses[this.settings.provider] : undefined;
    return !chosen?.installed || !chosen.signedIn;
  }

  /** Whether the chat this window shows (or a new one's app) is a model on this computer. */
  private chatIsLocal(windowId: WindowId): boolean {
    const chordId = this.chordOf(windowId);
    const shown = chordId ? this.shown(chordId) : undefined;
    return (shown?.thread?.provider ?? shown?.picked?.provider ?? this.settings.provider) === 'ollama';
  }

  private wantsWsl(wsl: 'never' | 'if-needed' | 'always'): boolean {
    if (wsl !== 'if-needed') return wsl === 'always';
    if (this.settings.provider === 'ollama') return false;
    const chosen = this.settings.provider ? this.statuses[this.settings.provider] : undefined;
    return !chosen?.installed || !chosen.signedIn || chosen.wsl !== null;
  }

  private lookInWsl(providers: AssistantCli[]): Promise<void> {
    this.wslLookup ??= (async () => {
      // The registry says whether there's a distro at all: no WSL, nothing starts and nothing shows.
      const distro = await defaultWslDistro();
      if (!distro) {
        for (const p of providers) delete this.inWsl[p];
        return;
      }
      this.lookingInWsl = providers;
      this.schedulePush();
      try {
        const found = await detectInWsl(providers, distro);
        // WSL didn't answer in time: keep what was known.
        if (!found) return;
        this.wslIsUp();
        for (const provider of providers) {
          const detected = found.find((d) => d.status.provider === provider);
          if (detected) this.inWsl[provider] = detected;
          else delete this.inWsl[provider];
          if (!this.statuses[provider]?.installed || this.statuses[provider]?.wsl) this.setDetected(detected ?? { status: notInstalled(provider), launch: null });
        }
        void this.savePanel();
      } finally {
        this.lookingInWsl = [];
        this.schedulePush();
      }
    })().finally(() => (this.wslLookup = null));
    return this.wslLookup;
  }

  private setDetected({ status, launch }: Detected): void {
    this.statuses[status.provider] = status;
    if (launch) this.launches[status.provider] = launch;
    else delete this.launches[status.provider];
  }

  get providerStatuses(): ProviderStatus[] {
    return ASSISTANT_PROVIDERS.map((p) => this.statuses[p]).filter((s): s is ProviderStatus => Boolean(s));
  }

  /** Sign in: the provider's own login in a terminal (inside WSL for a WSL install). */
  async signIn(provider: AssistantProvider): Promise<void> {
    if (provider === 'ollama') return;
    if (!this.statuses[provider]) await this.refreshProviders('if-needed');
    const launch = this.launches[provider];
    if (launch) openSignIn(provider, launch);
  }

  /** One write at a time, each with what there is as it starts: an older one never lands last. */
  private savePanel(): Promise<void> {
    return (this.panelSaved = this.panelSaved.then(() => this.writePanel()));
  }

  private async writePanel(): Promise<void> {
    const wsl: SavedWsl = {};
    for (const [provider, found] of Object.entries(this.inWsl) as [AssistantProvider, Detected][]) if (found.launch?.wsl) wsl[provider] = { status: found.status, target: found.launch.wsl };
    const left = this.left.map(({ provider, id }) => ({ provider, id }));
    const file = join(this.root, 'panel.json');
    // Whole or not at all: it has the drafts, and what's still to be deleted.
    await writeFile(`${file}.tmp`, JSON.stringify({ drafts: this.drafts, draftFrom: this.draftFrom, firstUseSeen: this.firstUseSeen, localFirstUseSeen: this.localFirstUseSeen, wsl, left }), { encoding: 'utf8', mode: 0o600 })
      .then(() => rename(`${file}.tmp`, file))
      .catch(() => undefined);
  }

  /** Ctrl+. / ⌘. (S18): every reply under way stops, as its panel's Stop would. */
  stopAll(): void {
    for (const state of this.threads.values()) {
      // A tail still running after an earlier turn too (Claude's B2 on #147).
      this.endActing(state, null);
      if (!state.streaming) continue;
      state.queue = [];
      state.queuedWith = [];
      state.queuedTab = [];
      state.queuedImages = [];
      state.queuedFrom = [];
      state.control.stop();
      this.stopTurn(state);
    }
    this.schedulePush();
  }

  /** Quitting has begun: no provider is started again. */
  private quitting = false;

  /**
   * Quitting: replies in flight are kept as interrupted, and every provider process is told to end (Codex's is killed;
   * Claude Code's, and Codex's inside WSL, has its stdin closed). All of it at once, before anything is waited for (#684):
   * the saves are in chord-data's queue ahead of its close, and a chord-data that doesn't answer keeps no process going.
   */
  async quit(): Promise<void> {
    this.quitting = true;
    this.saveDirtyRows();
    for (const state of this.threads.values()) this.leaveChat(state, true);
    this.offLeaseEnd();
    const saves: Promise<unknown>[] = [];
    for (const state of this.threads.values()) {
      if (state.streaming && state.streaming.body.role === 'assistant' && state.thread) {
        const message = { ...state.streaming, body: { ...state.streaming.body, status: 'interrupted' as const } };
        saves.push(this.persistence.assistant({ op: 'saveMessage', message }).catch(() => undefined));
        state.messages.push(message);
      }
      // The turn is over here: its process ending below never saves it as failed, nor sends what's queued after it.
      state.streaming = null;
    }
    for (const thread of this.unsaved.values()) saves.push(this.saveThread(thread));
    for (const id of [...this.live.keys()]) this.drop(id);
    this.deleter?.close();
    // What's still to be deleted is in panel.json before Chord goes.
    await Promise.all([...saves, this.panelSaved]);
  }

  /** Command bar @chats. */
  async search(query: string) {
    const result = await this.persistence.assistant({ op: 'search', query, limit: 20 }).catch(() => ({ hits: [] }));
    return result.hits ?? [];
  }

  /** Open a thread found by @chats in this window, on its chord. */
  async openHit(windowId: WindowId, chordId: string, threadId: string): Promise<void> {
    if (!this.browser.store.state.chords[chordId]) return;
    // Another chat opened over the one shown: its acting ends, and its queue acts nowhere (E6; Neon's B2, round 3).
    const was = this.shown(chordId);
    if (was && was.thread?.id !== threadId) this.leaveChat(was, true);
    this.browser.store.dispatch({ t: 'chord.activate', windowId, chordId });
    await this.load(threadId, chordId);
    this.panel(windowId).open = true;
    this.schedulePush();
  }
}

/** Find in page from the start, and how many matches it found (0 if it doesn't answer within a moment). */
function findMatches(contents: WebContents, text: string): Promise<number> {
  return new Promise((done) => {
    let request = -1;
    const finish = (matches: number) => {
      clearTimeout(timer);
      contents.off('found-in-page', onFound);
      done(matches);
    };
    const onFound = (_event: unknown, result: Electron.Result) => {
      if (result.requestId === request && result.finalUpdate) finish(result.matches);
    };
    const timer = setTimeout(() => finish(0), 2000);
    contents.on('found-in-page', onFound);
    request = contents.findInPage(text, { findNext: false });
  });
}

/**
 * The gate's acting card as the chat shows it (S18 M2e-2a; mocks/agents-s18-m2.html §7): the site card, a risky step,
 * or what an action sends. Chord's words only (card.description is Chord's: *click “Raise”*), never the model's.
 */
/** How long a download's name can be on its card: cut in the middle beyond this, its extension kept. */
const DOWNLOAD_NAME_MAX = 60;

/**
 * A download's card: the site it comes from (a `blob:` address's inner origin; a `data:` one, or one that can't be read,
 * the page's), never a "?" or a throw; and its name on one line, cut in the middle so its extension always shows (a long
 * name padded before `.exe` would otherwise read as its `.pdf`: Neon's SF1 and Claude's S2, round 2 of #150).
 */
export function downloadShown(download: { filename: string; url: string }, pageUrl: string): { site: string; download: string } {
  const siteOf = (url: string): string | null => {
    try {
      const u = new URL(url);
      if (u.protocol === 'blob:') return siteOf(u.pathname);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      return siteOfUrl(url) ?? u.host;
    } catch {
      return null;
    }
  };
  const site = siteOf(download.url) ?? siteOf(pageUrl) ?? 'this page';
  const name = download.filename.replace(/\s+/g, ' ').trim() || 'download';
  if (name.length <= DOWNLOAD_NAME_MAX) return { site, download: name };
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 && name.length - dot <= 12 ? name.slice(dot) : '';
  const keep = DOWNLOAD_NAME_MAX - ext.length - 1;
  const head = Math.ceil(keep / 2);
  return { site, download: `${name.slice(0, head)}…${name.slice(name.length - ext.length - (keep - head), name.length - ext.length)}${ext}` };
}

/**
 * A card a lease asks on its own (what the page sends in its tail, a download): it outlives the turn. Its whole subject is
 * `<tab>|tail|<8 hex>` or `<tab>|download|<8 hex>`, never a match inside another card's address (Neon's S5 on #150).
 */
export function outlivesTurn(subject: string): boolean {
  return /^[^|]+\|(tail|download)\|[0-9a-f]{8}$/.test(subject);
}

/** What's on the clipboard: each item's kinds and their bytes; null when it can't be read (what it holds can't be put back). */
type ClipboardSnapshot = { type: string; bytes: Uint8Array }[][] | null;

async function readClipboardItems(): Promise<ClipboardSnapshot> {
  try {
    const items = await clipboard.read();
    return await Promise.all(
      items.map((item) =>
        Promise.all(
          item.types.map(async (type) => {
            const part = await item.getType(type);
            // A bookmark (or anything else that isn't bytes) can't be written back as it was.
            if (!(part instanceof Blob)) throw new Error(`can't keep ${type}`);
            return { type, bytes: new Uint8Array(await part.arrayBuffer()) };
          }),
        ),
      ),
    );
  } catch {
    return null;
  }
}

/**
 * The clipboard as the assistant's lease takes and puts it back (control/user-watch.ts): all of it, every item and
 * kind, never only its text, so what can't be read back (files) is left alone and said, never cleared (Claude's B2,
 * round 2 of #150). Electron's main-process clipboard is the web's async one.
 */
const electronClipboard = {
  snapshot: (): Promise<ClipboardSnapshot> => readClipboardItems(),
  same: async (raw: unknown): Promise<boolean> => {
    const was = raw as ClipboardSnapshot;
    const now = await readClipboardItems();
    if (!was || !now || was.length !== now.length) return false;
    return was.every((item, i) => item.length === now[i]!.length && item.every((part, j) => part.type === now[i]![j]!.type && sameBytes(part.bytes, now[i]![j]!.bytes)));
  },
  restore: async (raw: unknown): Promise<boolean> => {
    const was = raw as ClipboardSnapshot;
    if (!was) return false;
    try {
      await clipboard.write(was.map((item) => new ClipboardItem(Object.fromEntries(item.map((part) => [part.type, new Blob([part.bytes], { type: part.type })])))));
      return true;
    } catch {
      return false;
    }
  },
};

/** #374: the address inside its wrappers (blob:, view-source:, filesystem:), as far down as they go. */
function innerAddress(url: string): string {
  let inner = url.trim();
  for (let m = /^(?:blob|view-source|filesystem):([\s\S]*)$/i.exec(inner); m; m = /^(?:blob|view-source|filesystem):([\s\S]*)$/i.exec(inner)) inner = m[1]!.trim();
  return inner;
}

/**
 * The page's own words in a note (a dialog's text, an address): one plain line, no control or bidi characters that could
 * make it read as something else, at most 120 characters (Neon's N1 on #150).
 */
export function plainNote(text: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are exactly what this removes
  return text.replace(/[\u0000-\u001f\u007f؜‎‏‪-‮⁦-⁩]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
}

/** What the chat says of something the assistant's click set off (M2e-2b, A6), Chord's words around the page's. */
export const USER_TAB_NOTES: Record<UserTabNote, (detail: string) => string> = {
  file: () => 'The page tried to open a file picker; it wasn’t shown',
  // #338: fixed words; the renderer gives none (Argon's SF3).
  print: () => 'The page tried to print while the assistant acted; Chord didn’t print it',
  // An alert has no Cancel: it was closed (its OK); a confirm or a prompt was answered Cancel.
  dialog: (detail) => (detail.startsWith('alert') ? `The page showed an alert (${detail}); it was closed` : `The page showed a dialog (${detail}); it was answered Cancel`),
  popup: (detail) => `The page tried to open ${detail} in a new tab or window; it wasn’t opened`,
  // What happened to the clipboard (control/user-watch.ts), or a clipboard permission refused (permissions.ts).
  // Which case it was, so the model says what happened, never "probably" (the owner's card-game run on 982ce10): the page
  // copied and Chord put yours back; it couldn't; or it changed with no copy of the page's own (a frame's, or yours).
  clipboard: (detail) =>
    detail === 'put back'
      ? 'The page copied something to your clipboard while the assistant acted; Chord put back what you had'
      : detail === 'not put back'
        ? 'The page copied something to your clipboard while the assistant acted, and Chord couldn’t put back what you had; check it before you paste'
        : detail === 'changed'
          ? 'Your clipboard changed while the assistant acted, but not by the page itself: a frame inside the page copied something, or you copied something elsewhere. Chord left it as it is; check it before you paste'
          : 'The page asked to use your clipboard; Chord said no',
  unload: () => 'The page has unsaved changes, so it stayed',
  // #624: left open after the assistant is done (Fable's review: closing it would guess, and run its unload's sends).
  close: () => 'The page tried to close itself while the assistant acted; Chord kept it open, and what it sent as it went waits on your answer',
  // #635 (S4): a window of the page's group, named only as the private rule allows (its address: the note's `from`).
  memberClose: () => 'A window of this page tried to close itself while the assistant acted; Chord kept it open',
  external: (detail) => `The page tried to open ${detail} in another program; it wasn’t opened`,
  // #605 r2 (SF2): this page's own move, kept from happening while a tab related to it (its opener, or one it opened) was
  // under the assistant's click too.
  related: (detail) => `The page wasn’t moved to ${detail}: a tab related to it was still under the assistant’s last action`,
  // #607: a window the acted tab can reach going to a site of the acted tab's; opening a window; the acted tab's own move
  // into a site of a window it can reach (#610 r1, Fable's S1: who did it, in its own words).
  reach: (detail) => `A window this tab can reach tried to go to ${detail} while the assistant acted; Chord stopped it`,
  reachOpen: (detail) => `A window this tab can reach tried to open ${detail} while the assistant acted; it wasn’t opened`,
  reachSelf: (detail) =>
    `This tab tried to go to ${detail}, the site of a window it can reach, which Chord can’t watch while the assistant acts here; Chord stopped it. Ask the user to do this step`,
  // #608: fixed words, nothing of the page's.
  workerStopped: () => 'The page’s background worker tried to send data while the assistant acted; Chord stopped it',
  // Started while the assistant acted, by this page or another tab of the site's: Chord can't tell which (Fable's N4).
  workerLate: () => 'A background worker of this site started while the assistant acted; what it sent before Chord saw it wasn’t asked about',
  // #620: fixed words.
  // #627 r2 (Fable's N): a frame removed, or moving on (its navigation, or its page's: it may have stayed, a 204).
  frameGone: () => 'A frame of the page went away or moved on while what it was sending was held, so it wasn’t sent',
  // #624 (Fable's review): fixed words for each (permissions.ts' NOT_WHILE_ACTING), never the page's.
  asked: (detail) => `The page asked to ${detail} while the assistant acted; Chord said no`,
  // GHSA-282j.
  frameLeft: () => 'A frame of the page moved on in a way Chord couldn’t follow, so Chord stopped acting in this tab. Reload the page before asking it to act there again',
};

/** #608: who a Send data card says is sending. */
const SENDER = { page: 'the page', worker: 'the page’s background worker', window: 'a window this tab can reach' } as const;

export function actCard(card: ControlCard): AssistantActCard | null {
  if (card.kind === 'site') {
    return {
      kind: 'site',
      title: `Let the assistant click and type on ${card.subject}?`,
      note: `It wants to ${card.description}.`,
      lines: ['It asks before anything it does sends data, and before it submits, pays, sends or deletes.'],
      danger: false,
      showable: false,
    };
  }
  const step = card.step;
  if (card.kind !== 'step' || !step) return null;
  const did = card.description.charAt(0).toLowerCase() + card.description.slice(1);
  if (step.sends) {
    const other = step.sends.some((s) => s !== step.site);
    const where = step.sends.length > 1 ? `${step.sends.length} sites` : other ? 'another site' : 'its site';
    return {
      kind: 'send',
      title: sendTitle(step.sends),
      // #608: the site's background worker, or a window the tab can reach, when it's that and not the page.
      note: step.idle ? `After the assistant’s last step, ${SENDER[step.by ?? 'page']} is sending something to ${where}.` : `The assistant ${did}, and ${SENDER[step.by ?? 'page']} is sending something to ${where}.`,
      lines: [`Goes to: ${step.sends.join(', ')}`],
      danger: other,
      showable: Boolean(card.show),
    };
  }
  // Leaving the site (M2e-2c, B3): the whole address, which can carry data out; a redirect says what sent the tab on
  // (Neon's N5 on #151).
  if (step.why === 'leave') {
    const note = step.idle ? 'After the assistant’s last step, the page is sending your tab to:' : step.from ? `${step.from} sends your tab to:` : 'The assistant wants to open this in your tab:';
    return { kind: 'step', title: stepTitle('leave', step.site), note, lines: [step.going ?? ''], danger: false, showable: false };
  }
  // What it types, in a chat that read anything but this tab (M2e-2c, B3): shown in full first.
  if (step.taint) {
    return {
      kind: 'step',
      title: `Type this ${card.description.replace(/^type /, '')}?`,
      note: 'It read another tab, history or the archive in this chat, so it shows what it types first.',
      // All of it, in a box that scrolls (Neon's B2 and SF1 on #151).
      lines: [],
      long: `“${step.typed ?? ''}”`,
      danger: false,
      showable: Boolean(card.show),
    };
  }
  // A download its click started (M2e-2b): saved only if you say so.
  if (step.download !== undefined) {
    return { kind: 'step', title: `Save ${step.download} from ${step.site}?`, note: 'The assistant’s click started a download.', lines: [], danger: false, showable: false };
  }
  const lines: string[] = [];
  if (step.to) lines.push(`It goes to ${step.to}.`);
  if (step.shows) lines.push(`It reads “${step.shows}”.`);
  if (step.typed !== undefined) lines.push(`It types: “${step.typed}”`);
  if (step.fields.length) lines.push(`Goes with it: ${step.fields.join(', ')}${step.more ? ` and ${step.more} more` : ''}`);
  // A title that names the button (#360): what its words suggest, after the other lines.
  const hint = stepHint(step.why, step.look);
  if (hint) lines.push(hint);
  return {
    kind: 'step',
    title: stepTitle(step.why, step.site, step.look),
    // A tail card (idle): the page's own doing after the last action, never the assistant's next step (round 2 of #147).
    note: step.idle
      ? step.going
        ? `After the assistant’s last step, the page is going to ${step.going}.`
        : 'After the assistant’s last step, the page is doing this on its own.'
      : step.going
        ? `The assistant ${did}, and the page is going to ${step.going}.`
        : `The assistant is about to ${card.description}.`,
    lines,
    danger: stepDanger(step.why) || Boolean(step.to),
    showable: Boolean(card.show),
  };
}

/**
 * At most this many kinds of the page's own words (a dialog's text, an address) wait for a tab's next result; repeats
 * never crowd one out, and Chord's own notes (a picker, a print, the clipboard) aren't counted (#395, Fable's SF3).
 */
const CAUGHT_KINDS = 10;
/** #371: at most this many waiting notes kept in a tab; past it, a repeat counts on its latest kept one. */
const CAUGHT_KEPT = 100;
/** #371, #398: a note's row in the chat: its words, the address it came from, the row, and how many times. */
interface NoteRow {
  text: string;
  detail: string;
  message: AssistantMessage;
  count: number;
  /** #412: the page's own words (a dialog's text, an address), which the rows' cap counts. */
  pageWorded: boolean;
}
/** #398: at most this many note rows a tab between two of your messages; past them, one row says how many more. */
const NOTE_ROWS = 20;
/** #398: that row's words: Chord's own, a count (never the page's words). */
const moreNotes = (count: number): string => (count === 1 ? '1 more note from this page' : `${count} more notes from this page`);

/** #371: a note waiting in a tab: its words, when it came, how many times (past the cap), and whether the page worded it. */
interface CaughtNote {
  text: string;
  at: number;
  count: number;
  pageWorded?: boolean;
}

/** #395: the notes worded by the page (its dialog's text, an address), which the kinds' cap counts. */
const PAGE_WORDED = new Set<UserTabNote>(['dialog', 'popup', 'external', 'reach', 'reachOpen', 'reachSelf']);
/** #395: in place of the page's notes past the cap: how many more weren't kept, said once. */
const NOT_KEPT = '\u0000not kept';

/**
 * #371: a note waiting in a tab, for the next result there: kept with when it came. One worded by the page, unless 10
 * other such kinds wait: then counted as one more not kept (#395). Past CAUGHT_KEPT, a repeat counts on its latest kept
 * one, if that came in this lease (`leaseAt`: never folding the step's own onto an earlier one: Carbon's case on #395).
 */
function waitFor(caught: Map<NodeId, CaughtNote[]>, nodeId: NodeId, text: string, pageWorded: boolean, leaseAt: number): void {
  const waiting = caught.get(nodeId) ?? [];
  if (pageWorded) {
    const kinds = new Set(waiting.filter((n) => n.text !== NOT_KEPT && n.pageWorded).map((n) => n.text));
    if (!kinds.has(text) && kinds.size >= CAUGHT_KINDS) {
      const dropped = waiting.findLast((n) => n.text === NOT_KEPT);
      if (dropped && dropped.at >= leaseAt) return void dropped.count++;
      return void caught.set(nodeId, [...waiting, { text: NOT_KEPT, at: stamp(), count: 1 }]);
    }
  }
  if (waiting.length >= CAUGHT_KEPT) {
    const last = waiting.findLast((n) => n.text === text);
    if (last && last.at >= leaseAt) return void last.count++;
  }
  caught.set(nodeId, [...waiting, { text, at: stamp(), count: 1, pageWorded }]);
}

/** #371: a note said N times: its words, with how many (a print, never: it's said once an action, #346). */
const timesSaid = (text: string, count: number): string =>
  text === NOT_KEPT
    ? count === 1
      ? '1 more note from the page wasn’t kept'
      : `${count} more notes from the page weren’t kept`
    : count > 1 && text !== USER_TAB_NOTES.print('')
      ? `${text} (${count} times)`
      : text;

/** #371: a list's notes, the same words once, in the order they first came, with how many times. */
function notesSaid(notes: { text: string; count: number }[]): string[] {
  const counts = new Map<string, number>();
  for (const { text, count } of notes) counts.set(text, (counts.get(text) ?? 0) + count);
  return [...counts].map(([text, count]) => timesSaid(text, count));
}

/** The bar between the assistant's steps in a tab (the owner, 2026-11-24: it stays on while it works). */
const BAR_BETWEEN = 'is working in this tab';
/** How long the bar stays up with no next step before it comes down (a model thinking long, a card unanswered). */
const BAR_IDLE_MS = 45_000;

/** An address's origin (scheme, host and port), or empty when it has none. */
function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}
