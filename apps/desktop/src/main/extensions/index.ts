/**
 * Chrome extensions in Chord (ARCHITECTURE.md §12): one ExtensionHost per
 * profile that has extensions, Chord's own verified Web Store installer and
 * updater, the install step Electron skips (runtime.onInstalled and manifest
 * rulesets), the toolbar buttons each window shows, and their popups.
 */
import { mayShow, NOT_HERE } from './opened-by';
import {
  activeTabId,
  extensionKey,
  isPrivateProfile,
  profileFolderName,
  tabsInOrder,
  openedTab,
  nodeOf,
  uuidv7,
  windowsShowing,
  type Command,
  type InstalledExtension,
  type NodeId,
  type State,
  type WindowId,
} from '@chord/core';
import { agreedNow, agreedTo, asWritten, canGive, extensionName, givenTogether, givenWithout, heldUpdate, isNotGiven, keepsAny, NONE, NOT_GIVEN, ownManifest, requiredAccess, scriptsMatch, stillGiven, waiting as waitingUpdate, type ExtensionAccess, type Given } from '@chord/core/extension-access';
import type { ExtensionAction, ExtensionInfo, ExtensionsBarState, InstallResult, Rect, Toast } from '@chord/ipc';
import { BaseWindow, BrowserWindow, Menu, nativeImage, type ContextMenuParams, type MenuItemConstructorOptions, type Session, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, readdir, rm } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { send } from '../ipc';
import { onlyOwnLoads } from '../own-loads';
import type { AppWindow } from '../window';
import { isAgentInput } from '../control/input';
import { AddCards } from './adding';
import { ExtensionAsks, type Asker, type Running } from './asking';
import { extensionIdFrom } from './crx';
import { manifestFile, putGiven, stageGiven } from './given';
import { HeldUpdates, type UpdateOutcome } from './held';
import { ExtensionHost, within, WORKER_WAIT_MS, type HostCallbacks } from './host';
import { openableFrom } from './links';
import { framesReaching, hasOpaqueFrame, isExtensionAddress } from './opened-by';
import { packageName } from './package-name';
import { notePageAction, shownAddress } from './page-log';
import { ExtensionPopup } from './popup';
import { ExtensionQueue } from './queue';
import { writeRulesOnly } from './rules-only';
import { putsScriptsInPages, ScriptsReady } from './scripts-ready';
import { unpackInWorker } from './unpack';
import { isNewerVersion, type UpdateInfo, type WebStore } from './webstore';
import { live, pageOf } from '../view-page';
import { devtoolsOpen } from '../devtools';

/**
 * One extension's update (download, unpack, load, the install step) fails if
 * it takes longer than this, so a step that never settles can't hold every
 * later check. Far beyond a real update: downloading and unpacking each give
 * up at five minutes on their own.
 */
const UPDATE_DEADLINE_MS = 15 * 60_000;
const TOO_LONG = 'It took too long, and was given up on.';
/** Chrome checks for extension updates about every five hours. */
const UPDATE_INTERVAL_MS = 5 * 60 * 60 * 1000;
const FIRST_UPDATE_CHECK_MS = 60 * 1000;
/** An extension that loads itself again is out for a moment. Past this, it isn't coming back by itself (its folder went, say). */
const RELOAD_MS = 3_000;
/** A stuck extension's note isn't said twice in this time. A press takes longer than it to come to nothing. */
const SAID_AGAIN_MS = 5_000;
/** The toolbar's icons are 16 px; they're rendered at 2× for sharp HiDPI. */
const ACTION_ICON_PX = 32;
const NEW_TAB_URL = 'about:blank';

export interface ExtensionsDeps {
  state(): State;
  dispatch(command: Command): void;
  /** Do this once these commands may be done in this window: a Peek you've used there may ask first (#144), and it rejects if you stay. */
  onceMayDo<T>(commands: readonly Command[], work: () => T, w: AppWindow): Promise<T>;
  profileSession(profileId: string): Session;
  /** An extension's popup's page is made, and a window of its own: what they ask is Chord's card over them (#750). */
  popupMade(contents: WebContents): void;
  ownWindowMade(window: BrowserWindow): void;
  /** Whether the card over this page has the keyboard. */
  cardHasKeys(contents: WebContents): boolean;
  /** What a page's first load waits for in its session (its proxy, its chord's ad-blocking rules; tabs.ts' whenProxied). */
  proxyReady?(session: Session): Promise<void> | null;
  /**
   * The tab manager's loads and history moves, which wait for the session, Safe Browsing told when they do (#326, round 1
   * of #333): what extensions' chrome.tabs use.
   */
  tabMoves: {
    load(contents: WebContents, url: string): void;
    reload(contents: WebContents, options?: { ignoreCache?: boolean }): void;
    go(contents: WebContents, way: 'back' | 'forward'): void;
    adoptWindowOpen?(windowId: WindowId, url: string, guest: WebContents, background?: boolean): WebContents;
  };
  /** Where Web Store extensions are unpacked: <userData>/Extensions. */
  root: string;
  /** The library's preload, as built (out/preload/extensions.cjs). */
  preloadPath: string;
  /** The worker that verifies and unpacks Web Store packages, as built (out/main/extension-unpack.js). */
  unpackWorkerPath: string;
  webStore: WebStore;
  /** SHA-256 of the key every package must also be signed with: the Web Store's, except in tests. */
  publisherKeyHash?: string;
  /** Tests only: how long one extension's update may take (UPDATE_DEADLINE_MS otherwise). */
  updateDeadlineMs?: number;
  /** Tests only: how long a session's pages may wait for its extensions' content scripts (scripts-ready.ts' LIMIT_MS otherwise). */
  scriptsLimitMs?: number | undefined;
  windows(): Iterable<AppWindow>;
  windowById(windowId: WindowId): AppWindow | undefined;
  lastWindow(): AppWindow | undefined;
  /** Chord quits: no window opens any more (quit.ts). */
  quitting?(): boolean;
  /** An extension's own window was made: Chord's reserved keys reach it, to close it and such (#840). */
  wireOwnWindow?(contents: WebContents): void;
  /** The Chord window a tab belongs to (showing it, or showing its chord). */
  windowOfNode(nodeId: NodeId): WindowId | undefined;
  nodeFor(contents: WebContents): NodeId | undefined;
  /** Tabs that have a page right now. */
  liveTabs(): Iterable<[NodeId, WebContents]>;
  /**
   * An outside agent's tab (S18): never one extensions' chrome.tabs lists or is told is shown (the owner,
   * 2026-11-23). Their content scripts still run there, those in their manifests and those they register as they run
   * (`chrome.scripting.registerContentScripts`): Electron injects them for the whole profile session, which an agent's
   * tab shares for the chord's sign-ins (a stated limit; Settings → Agents says "your extensions still run in agents'
   * tabs").
   */
  agentPage?(contents: WebContents): boolean;
  ensureTab(nodeId: NodeId): WebContents | undefined;
  /** False when nobody can see it now. With an `id`, it takes the place of the last with that one. */
  toast(windowId: WindowId, message: string, action?: Toast['action'], id?: string): boolean;
  /** The windows' cards may have changed (a held update's). */
  cardsChanged(): void;
  /** The Chord window a page or one of Chord's own views is in, if any. */
  windowOf?(contents: WebContents): WindowId | undefined;
  /** Load this tab again (a toast's *Reload*). */
  reloadTab?(nodeId: NodeId): void;
  /** This window in front, if you're in Chord. `keyboard`: and that in its cards. */
  showCard(windowId: WindowId, keyboard: boolean): void;
  openSettings(section: string): void;
  /** What's been dispatched so far is on the disk: false if it can't be written now. */
  saved(): Promise<boolean>;
  /** The installed list changed in a way state doesn't show (loaded or not): Settings refreshes. */
  changed(): void;
}

interface ManifestShape {
  manifest_version?: number;
  name?: string;
  version?: string;
  description?: string;
  icons?: Record<string, string>;
  options_page?: string;
  options_ui?: { page?: string };
  homepage_url?: string;
  background?: { service_worker?: string };
  declarative_net_request?: { rule_resources?: { id: string; enabled?: boolean }[] };
}

const hasRulesets = (m: ManifestShape | undefined): boolean => m?.manifest_version === 3 && (m.declarative_net_request?.rule_resources?.length ?? 0) > 0;

/** Why the store has nothing to give, in a sentence: there's none, or it failed at answering. */
const storeSaid = (status: string | undefined): string =>
  status === 'ok' || status === 'noupdate' || status?.includes('unknown') ? 'The Chrome Web Store doesn’t have it.' : `The Chrome Web Store said “${status ?? 'nothing'}”.`;

/** Of `all`, what isn't in `rest`. */
const givenBut = (all: Given, rest: Given): Given => ({ sites: all.sites.filter((s) => !rest.sites.includes(s)), permissions: all.permissions.filter((p) => !rest.permissions.includes(p)) });

/** A page that asked for more: its document (counted), and whether it's at the top, the extension's own. */
interface AskingPage {
  contents: WebContents;
  doc: number;
  top: boolean;
}

/** Whether the store's answer is a version newer than the one that's installed. */
const newerThan = (e: InstalledExtension, info: UpdateInfo | undefined): info is UpdateInfo & { version: string } => info?.status === 'ok' && Boolean(info.version) && isNewerVersion(info.version!, e.version);

/** What the version before an update had on, of the rulesets it had (but for those still owed: off, and nobody's choice). */
interface Before {
  on: readonly string[];
  has: readonly string[];
}

/** Update checks in a row that may put off an update for not knowing what the extension has on: then it's updated all the same. */
const UNASKED_MAX = 3;

const rulesetIds = (m: ManifestShape | undefined): string[] => (m?.declarative_net_request?.rule_resources ?? []).map((r) => r.id);

/** The rulesets its manifest has on. */
const enabledRulesets = (m: ManifestShape): string[] => (m.declarative_net_request?.rule_resources ?? []).filter((r) => r.enabled).map((r) => r.id);

/**
 * An extension's own manifest, without what Chord put in it (given.ts). Only a store one's has any: one loaded from a folder of yours is as it's written,
 * whatever keys it has (#855 r1, Fable's N5).
 */
const readManifest = (dir: string, store = true): ManifestShape & Record<string, unknown> => (store ? ownManifest(manifestFile(dir)) : manifestFile(dir));

/** Whether the extension in a folder has rulesets; not if it can't be read. */
const folderHasRulesets = (dir: string): boolean => {
  try {
    return hasRulesets(readManifest(dir));
  } catch {
    return false;
  }
};

/** The extension's own icon (not its action's), as a data URL. */
function manifestIcon(dir: string, manifest: ManifestShape, px: number): string | null {
  const icons = Object.entries(manifest.icons ?? {})
    .map(([s, path]) => [Number(s), path] as const)
    .filter((icon): icon is [number, string] => Number.isFinite(icon[0]) && typeof icon[1] === 'string')
    .sort((a, b) => a[0] - b[0]);
  const pick = icons.find(([s]) => s >= px) ?? icons.at(-1);
  if (!pick) return null;
  const file = resolve(dir, pick[1].replace(/^\//, ''));
  if (!file.startsWith(resolve(dir) + sep)) return null;
  const image = nativeImage.createFromPath(file);
  return image.isEmpty() ? null : image.resize({ width: px, height: px, quality: 'best' }).toDataURL();
}

/** Two paths to one folder, on a file system that ignores case (Windows, macOS, some Linux mounts) or not (#319). */
const samePath = (a: string, b: string): boolean => resolve(a).toLowerCase() === resolve(b).toLowerCase();

/**
 * An extension's version folder by its last three parts (profile, id and version folders, without case): the one key
 * for "the same folder" wherever a record could spell its root otherwise (User Data moved or restored elsewhere, a
 * junction, a symlink). Two records with one key are treated as one folder: only ever more cautious (#334).
 */
const folderKey = (path: string): string => resolve(path).split(/[\\/]/).slice(-3).join('/').toLowerCase();
const sameFolder = (a: string, b: string): boolean => samePath(a, b) || folderKey(a) === folderKey(b);

/**
 * Where an install of `id` at `version` unpacks: `<root>/<profile>/<id>/<version>_<n>`, the profile's folder named
 * one-to-one (core's profileFolderName: `Work` → `_work`, so `Work` and `work` never share one; Chord's own ids as
 * they always were), and `n` the first that's neither on disk nor `taken` (another extension's, a twin's or an old
 * one): an install never writes into, or on failure removes, a folder something else uses (#319).
 */
export function extensionFolder(root: string, profileId: string, id: string, version: string, taken: (path: string) => boolean): string {
  const base = join(root, profileFolderName(profileId), id);
  const clean = version.replace(/[^\d.]/g, '');
  for (let n = 0; ; n++) {
    const path = join(base, `${clean}_${n}`);
    if (!existsSync(path) && !taken(path)) return path;
  }
}

export class Extensions {
  private readonly hosts = new Map<string, ExtensionHost>();
  private readonly popups = new Map<WindowId, ExtensionPopup>();
  /** The button a popup is about to open under (set just before the library asks Chord to show it). */
  private pendingAnchor: { extensionId: string; windowId: WindowId; anchor: Rect } | null = null;
  /** A popup that just closed because its own button was pressed: the click shouldn't reopen it. */
  private lastBlurClose: { windowId: WindowId; extensionId: string; at: number } | null = null;
  /** When you were last told in a window that an extension isn't answering: at each press that comes to nothing, but once for those that fail together. */
  private readonly saidStuck = new Map<string, number>();
  private readonly barSent = new Map<WindowId, string>();
  private readonly iconCache = new Map<string, string | null>();
  private readonly installing = new Map<string, Promise<InstallResult>>();
  /** Those of them you said no to. */
  private readonly declined = new Set<string>();
  /**
   * Updates in flight (by extensionKey). Reconcile leaves these alone, and an
   * install of the same extension (removed, then added again) waits for it:
   * both would unpack into the same version's folder.
   */
  private readonly updating = new Map<string, Promise<UpdateOutcome>>();
  /** The update check running now: a second caller (the timer, Settings) gets the same one. */
  private updateCheck: Promise<number> | null = null;
  private readonly popupWindows = new Map<BrowserWindow, { profileId: string; url: string }>();
  /** Every load, unload and folder write of one extension, in turn (by extensionKey). */
  private readonly turns = new ExtensionQueue(
    () => this.deps.updateDeadlineMs ?? UPDATE_DEADLINE_MS,
    (key) => this.settle(key),
  );
  /** Extensions waiting to load again after Undo, and ones that wouldn't load (by extensionKey). */
  private readonly loading = new Set<string>();
  private readonly unloadable = new Set<string>();
  /** Extensions that went out by themselves, to come in again (by extensionKey): not loaded beside that, for RELOAD_MS. */
  private readonly comingBack = new Map<string, ReturnType<typeof setTimeout>>();
  /** Launch's removal of folders nothing uses; installs wait for it. */
  private cleanup: Promise<void> = Promise.resolve();
  private updateTimer: ReturnType<typeof setTimeout> | undefined;
  private syncQueued = false;

  /** Updates that ask for more than you agreed to (#591). */
  readonly held: HeldUpdates;
  /** Ones you're adding, until you've said yes (#591). */
  readonly adding: AddCards;
  /** What an extension asks for while you use it (#732). */
  readonly asks: ExtensionAsks;

  /** When each session's extensions have their content scripts: what its pages wait for (#714). */
  private readonly scripts: ScriptsReady;

  constructor(private readonly deps: ExtensionsDeps) {
    this.scripts = new ScriptsReady(deps.scriptsLimitMs);
    this.held = new HeldUpdates({
      installed: () => Object.values(deps.state().extensions),
      record: (extension) => deps.dispatch({ t: 'extension.record', extension }),
      has: (e) => this.requires(e),
      icon: (e) => this.infoIcon(e),
      windowFor: (profileId) => this.windowOfProfile(profileId),
      isNormal: (windowId) => deps.windowById(windowId)?.isPrivate === false,
      hasFocus: (windowId) => deps.windowById(windowId)?.window.isFocused() ?? false,
      toast: (windowId, id, message, action) => deps.toast(windowId, message, action, id),
      cardsChanged: () => deps.cardsChanged(),
      // You asked for it, so the keyboard is its to answer with.
      show: (windowId) => deps.showCard(windowId, true),
      update: (e, allowed) => this.updateHeld(e, allowed),
    });
    this.adding = new AddCards({
      windowFor: (profileId) => this.windowOfProfile(profileId),
      isNormal: (windowId) => deps.windowById(windowId)?.isPrivate === false,
      hasChord: (profileId) => this.hasChord(profileId),
      chordOf: (profileId) => {
        const chords = Object.values(deps.state().chords).filter((c) => c.profileId === profileId);
        return chords.length === 1 ? chords[0]!.name : null;
      },
      cardsChanged: () => deps.cardsChanged(),
      // It comes a while after your click, so what you're typing goes on.
      show: (windowId) => deps.showCard(windowId, false),
      openStore: (windowId, id) => deps.dispatch({ t: 'tab.open', windowId, url: `https://chromewebstore.google.com/detail/${id}` }),
    });
    this.asks = new ExtensionAsks({
      running: (asker) => this.running(asker),
      windowFor: (asker) => this.askWindow(asker),
      // A worker's card stays in its window while that's open and shows its profile, in front or not (its buttons wait for it to be: inFront). A page's, while that
      // page is still the one there, at the top: in front or not, likewise.
      stays: (asker, windowId) => {
        const w = deps.windowById(windowId);
        if (!w || w.isPrivate || w.window.isDestroyed()) return false;
        // Nor while a window of an extension's own is over that one: what it shows could cover the card's words, and leave its Allow.
        if (this.ownWindowOver(w.window)) return false;
        if (asker.page === null) return this.profileOfWindow(w) === asker.profileId;
        const page = asker.page as AskingPage;
        return this.pageThere(page) && (w.activeTabContents === page.contents || this.popupOf(page.contents)?.windowId === windowId);
      },
      isThere: (asker) => asker.page === null || this.pageThere(asker.page as AskingPage),
      hasOtherCard: (windowId) => this.adding.cardFor(windowId) !== null || this.held.cardFor(windowId) !== null,
      inFront: (windowId) => {
        const w = deps.windowById(windowId);
        return w !== undefined && !w.window.isDestroyed() && BaseWindow.getFocusedWindow() === w.window;
      },
      agentActs: (asker) => asker.page !== null && this.agentHas((asker.page as AskingPage).contents),
      give: (asker, more, load) => this.giveAsked(asker, more, load),
      giveLimitMs: () => deps.updateDeadlineMs ?? UPDATE_DEADLINE_MS,
      // What a toast would say of it waits for the owner's yes to its words (S24's mock.html): said in the log alone for now.
      failed: (asker) => console.error(`What you allowed ${asker.id} couldn’t be given.`),
      cardsChanged: () => deps.cardsChanged(),
    });
  }

  /** What a session's pages wait for, for its extensions' content scripts to be in them; null once they are, or with none. */
  scriptsPending(session: Session): Promise<void> | null {
    return this.scripts.pending(session);
  }

  /** A session's pages wait for its extensions' scripts, if any that's loaded has some (one that didn't load isn't waited for); `loaded`: once they're loaded again. */
  private holdForScripts(host: ExtensionHost, loaded?: Promise<void>): void {
    if (!Object.values(this.deps.state().extensions).some((e) => putsScriptsInPages(host.get(e.id)?.manifest))) return;
    void this.scripts.hold(host.session, loaded);
  }

  /* ---------- Asking for more (#732) ---------- */

  /** Each page's documents, counted: an ask from one, and a card for it, aren't another's that comes in its place. */
  private readonly docs = new WeakMap<WebContents, { n: number }>();
  private docOf(contents: WebContents): { n: number } {
    let doc = this.docs.get(contents);
    if (!doc) {
      const counted = { n: 0 };
      doc = counted;
      this.docs.set(contents, counted);
      contents.on('did-navigate', () => {
        counted.n++;
        this.sync();
      });
      contents.once('destroyed', () => this.sync());
    }
    return doc;
  }

  private pageThere(page: AskingPage): boolean {
    return !page.contents.isDestroyed() && this.docOf(page.contents).n === page.doc;
  }

  /** The assistant or an agent is at work in this page, or it's an agent's tab. */
  private agentHas(contents: WebContents): boolean {
    return isAgentInput(contents) || Boolean(this.deps.agentPage?.(contents));
  }

  /** It's loaded, from the store, and nothing of Chord's is under way with it: an add, an update, a load, a removal (asking.ts' `running`). */
  private running({ profileId, id }: Asker): Running | null {
    const key = extensionKey(profileId, id);
    const e = this.deps.state().extensions[key];
    const host = this.host(profileId, false);
    if (!e || e.source !== 'store' || !host || this.usedBy(e.path, key) !== null) return null;
    // A load or a removal of Chord's (Undo's load again too) is a turn. One out by itself, to come back, isn't loaded (`host.get`, below).
    if ([...this.turns.keys()].includes(key)) return null;
    const ext = host.get(id);
    const load = host.loadOf(id);
    if (!ext || !load) return null;
    return { load, name: e.name, icon: this.infoIcon(e), manifest: ext.manifest as Record<string, unknown> };
  }

  /**
   * A window any extension made (`windows.create`), in any profile, shown and over any part of `under`, wherever it has gone since: it's above Chord's
   * windows without the keyboard. Any extension's, as two of one author's could cover each other's card.
   */
  private ownWindowOver(under: BaseWindow): boolean {
    for (const win of this.popupWindows.keys()) {
      if (win.isDestroyed() || !win.isVisible() || win.isMinimized() || under.isDestroyed()) continue;
      const [b, below] = [win.getBounds(), under.getBounds()];
      if (b.x < below.x + below.width && below.x < b.x + b.width && b.y < below.y + below.height && below.y < b.y + b.height) return true;
    }
    return false;
  }

  /** A window of an extension's own is shown, moved, resized, hidden or closed: a card it now covers goes, as a no; any other's buttons wait a moment again. */
  private ownWindowChanged(): void {
    this.asks.look();
    for (const w of this.deps.windows()) this.asks.moved(w.id);
  }

  /** The window you're in, if it shows this profile and isn't private: where a worker's card goes. */
  private workerWindow(profileId: string): WindowId | undefined {
    const front = BaseWindow.getFocusedWindow();
    const w = [...this.deps.windows()].find((w) => w.window === front);
    return w && !w.isPrivate && this.profileOfWindow(w) === profileId && !this.ownWindowOver(w.window) ? w.id : undefined;
  }

  /** Where its card goes: the window whose shown tab, or whose popup, is the page that asked, at the top and still that document; or, for its worker, the window you're in. */
  private askWindow(asker: Asker): WindowId | undefined {
    if (asker.page === null) return this.workerWindow(asker.profileId);
    const page = asker.page as AskingPage;
    if (!page.top || !this.pageThere(page)) return undefined;
    // The window you're in: a card in one behind would be answered by the click that brings it forward.
    const front = BaseWindow.getFocusedWindow();
    // And no extension's own window over it (one it showed in that same click, say).
    const clear = (w: AppWindow): boolean => !w.isPrivate && w.window === front && !this.ownWindowOver(w.window);
    for (const w of this.deps.windows()) if (clear(w) && w.activeTabContents === page.contents) return w.id;
    const popup = this.popupOf(page.contents);
    const w = popup && this.deps.windowById(popup.windowId);
    return w && clear(w) ? w.id : undefined;
  }

  /** You clicked, or pressed Enter or Space, in a page of an extension's own at the top (a tab, its popup, a window of its own): it may ask for more. And any click or key in a Chord window keeps its card's buttons from answering too soon. */
  watchClicks(contents: WebContents): void {
    const yours = () => {
      if (this.agentHas(contents)) return;
      const windowId = this.deps.windowOf?.(contents) ?? this.popupOf(contents)?.windowId;
      if (windowId !== undefined) this.asks.touched(windowId);
      const id = /^chrome-extension:\/\/([a-p]{32})\//.exec(contents.getURL())?.[1];
      const host = id ? this.hostForSession(contents.session) : undefined;
      if (id && host) this.asks.clicked(host.profileId, id);
    };
    contents.on('before-input-event', (_event, input) => {
      if (isAgentInput(contents)) return;
      if (input.type === 'keyDown' && !input.isAutoRepeat && (input.key === 'Enter' || input.key === ' ')) yours();
    });
    contents.on('before-mouse-event', (_event, mouse) => {
      if (isAgentInput(contents)) return;
      if (mouse.type === 'mouseDown') yours();
    });
  }

  /** Given what you said yes to, as the load that asked: and if that loaded it again, its scripts in open tabs come back as each reloads, which a toast says. */
  private async giveAsked(asker: Asker, more: Given, load: unknown): Promise<boolean> {
    const host = this.host(asker.profileId, false);
    if (!host || host.loadOf(asker.id) !== load) return false;
    const given = await this.give(asker.profileId, asker.id, more);
    if (given && host.loadOf(asker.id) !== load) {
      // It has it whatever the toast does: a toast that can't be said is said in the log.
      try {
        this.sayReload(asker, host);
      } catch (error) {
        console.error(`Saying ${asker.id} works after a reload failed:`, error);
      }
    }
    return given;
  }

  /** Each extension's last toast's *Reload* (by extensionKey): its token, and the tab it reloads. One toast of each is shown, so one token is kept. */
  private readonly reloads = new Map<string, { token: string; nodeId: NodeId }>();

  /**
   * Its content scripts in open tabs stop at its load again, until each reloads (plan.md, *What a yes does*). With one such tab, a toast says so, with
   * *Reload*. With more, nothing is said yet: those words wait for the owner's yes (S24's mock.html).
   */
  private sayReload(asker: Asker, host: ExtensionHost): void {
    const ext = host.get(asker.id);
    const e = this.deps.state().extensions[extensionKey(asker.profileId, asker.id)];
    const scripts = ((ext?.manifest as { content_scripts?: { matches?: unknown }[] } | undefined)?.content_scripts ?? []).flatMap((s) => (Array.isArray(s.matches) ? s.matches.filter((m): m is string => typeof m === 'string') : []));
    if (!ext || !e || scripts.length === 0) return;
    const tabs = [...this.deps.liveTabs()].filter(([, contents]) => !contents.isDestroyed() && contents.session === host.session && !this.deps.agentPage?.(contents) && scripts.some((m) => scriptsMatch(m, contents.getURL())));
    if (tabs.length !== 1) return;
    const [nodeId, contents] = tabs[0]!;
    const windowId = this.askWindow(asker) ?? this.windowOfProfile(asker.profileId);
    if (windowId === undefined || this.deps.windowById(windowId)?.isPrivate !== false) return;
    let site: string;
    try {
      site = new URL(contents.getURL()).hostname;
    } catch {
      return;
    }
    const token = randomUUID();
    this.reloads.set(extensionKey(asker.profileId, asker.id), { token, nodeId });
    this.deps.toast(windowId, `${extensionName(e.name)} works on ${site} after a reload`, { label: 'Reload', extensionReload: token }, `extension-reload:${extensionKey(asker.profileId, asker.id)}`);
  }

  /** A toast's *Reload*: once. */
  reloadFromToast(token: string): void {
    const found = [...this.reloads].find(([, reload]) => reload.token === token);
    if (!found) return;
    this.reloads.delete(found[0]);
    this.deps.reloadTab?.(found[1].nodeId);
  }

  /* ---------- Hosts ---------- */

  private host(profileId: string, create: boolean): ExtensionHost | undefined {
    const existing = this.hosts.get(profileId);
    if (existing || !create) return existing;
    const host = new ExtensionHost(profileId, this.deps.profileSession(profileId), this.deps.preloadPath, this.callbacks(profileId));
    this.hosts.set(profileId, host);
    // Pages already open in this profile become tabs extensions can see.
    for (const [nodeId, contents] of this.deps.liveTabs()) {
      if (contents.session !== host.session || this.deps.agentPage?.(contents)) continue;
      const w = this.windowForNode(nodeId);
      if (w) host.addTab(contents, w.window);
    }
    for (const w of this.deps.windows()) if (w.activeTabContents?.session === host.session && !this.shownAgentTab(w)) host.selectTab(w.activeTabContents);
    return host;
  }

  private hostForSession(session: Session): ExtensionHost | undefined {
    for (const host of this.hosts.values()) if (host.session === session) return host;
    return undefined;
  }

  private windowForNode(nodeId: NodeId): AppWindow | undefined {
    const windowId = this.deps.windowOfNode(nodeId);
    return windowId ? this.deps.windowById(windowId) : undefined;
  }

  private windowForBase(base: BaseWindow): AppWindow | undefined {
    for (const w of this.deps.windows()) if (w.window === base) return w;
    return undefined;
  }

  private profileOfWindow(w: AppWindow): string {
    const state = this.deps.state();
    const chordId = state.windows[w.id]?.activeChordId;
    return (chordId ? state.chords[chordId]?.profileId : undefined) ?? 'default';
  }

  /** How Chord carries out what extensions ask of tabs and windows, for one profile. */
  private callbacks(profileId: string): HostCallbacks {
    return {
      createTab: async ({ url, active, windowId }) => {
        const base = windowId !== undefined ? BaseWindow.fromId(windowId) : null;
        // Never into a private window, even one named by its id: extensions don't run there.
        const named = base ? this.windowForBase(base) : undefined;
        const w = (named && !named.isPrivate ? named : undefined) || this.deps.lastWindow();
        if (!w) throw new Error('No window to open a tab in');
        const nodeId = uuidv7();
        const command: Command = { t: 'tab.open', windowId: w.id, url: url ?? NEW_TAB_URL, background: !active, id: nodeId };
        return this.deps.onceMayDo(
          [command],
          () => {
            const before = this.deps.state();
            this.deps.dispatch(command);
            const contents = openedTab(before, this.deps.state(), w.id, nodeId) ? this.deps.ensureTab(nodeId) : undefined;
            if (!contents) throw new Error('The tab could not be opened');
            if (contents.session !== this.host(profileId, false)?.session) throw new Error('The tab opened in another profile');
            return [contents, w.window];
          },
          w,
        );
      },
      selectTab: (contents, base) => {
        const nodeId = this.deps.nodeFor(contents);
        // The window that shows it, if one does: the library knows the one it was opened in, and would have it pulled out of yours.
        const showing = nodeId ? windowsShowing(this.deps.state(), nodeId)[0] : undefined;
        const w = (showing && this.deps.windowById(showing)) || this.windowForBase(base);
        if (!nodeId || !w || activeTabId(this.deps.state(), w.id) === nodeId) return;
        const popup = this.popups.get(w.id);
        if (popup && !this.deps.cardHasKeys(popup.view.webContents) && !this.asks.cardFor(w.id)) popup.close();
        this.deps.dispatch({ t: 'tab.activate', windowId: w.id, nodeId });
      },
      closeTab: (contents) => {
        const nodeId = this.deps.nodeFor(contents);
        const windowId = nodeId ? this.deps.windowOfNode(nodeId) : undefined;
        if (nodeId && windowId) this.deps.dispatch({ t: 'tab.close', windowId, nodeId });
      },
      // Through the tab's session gate (#326): never before its proxy is set or its rules are on, and a load already
      // waiting there (a new tab's about:blank) is dropped for it, never landing over the extension's page.
      // Never an extension's own document in a page an extension opened (#921 r5): refused, so the extension can use
      // tabs.create instead (r6, Opus's S1).
      navigateTab: (contents, url) => {
        if (!mayShow(contents, url)) throw new Error(NOT_HERE);
        this.deps.tabMoves.load(contents, url);
      },
      reloadTab: (contents, bypassCache) => this.deps.tabMoves.reload(contents, { ignoreCache: bypassCache }),
      goTab: (contents, way) => this.deps.tabMoves.go(contents, way),
      agentTab: (contents) => Boolean(this.deps.agentPage?.(contents)),
      tabFacts: (contents) => {
        const state = this.deps.state();
        const nodeId = this.deps.nodeFor(contents);
        const node = nodeId ? nodeOf(state, nodeId) : undefined;
        if (node?.kind !== 'tab') return undefined;
        return { pinned: node.section === 'pinned', index: tabsInOrder(state, node.chordId).findIndex((t) => t.id === node.id) };
      },
      createWindow: async (details) => {
        const urls = (Array.isArray(details.url) ? details.url : details.url ? [details.url] : []).filter((u) => /^(https?|chrome-extension):/i.test(u));
        if (this.deps.quitting?.()) throw new Error('Chord is quitting');
        if (details.type === 'popup' || details.type === 'panel') return this.openPopupWindow(profileId, urls[0] ?? NEW_TAB_URL, details);
        // Chord opens new windows only from its own UI for now: the pages go to tabs in the last window.
        const w = this.deps.lastWindow();
        if (!w) throw new Error('No window');
        const opens = urls.map((url): Command => ({ t: 'tab.open', windowId: w.id, url }));
        return this.deps.onceMayDo(
          opens,
          () => {
            for (const command of opens) this.deps.dispatch(command);
            return w.window;
          },
          w,
        );
      },
      closeWindow: (base) => {
        if (base instanceof BrowserWindow && this.popupWindows.has(base)) base.close();
        else this.windowForBase(base)?.window.close();
      },
      openPopup: ({ extensionId, tab, window: base, url }) => {
        const nodeId = this.deps.nodeFor(tab);
        const w = this.windowForBase(base) ?? (nodeId ? this.windowForNode(nodeId) : undefined);
        notePageAction('openPopup', extensionId, () => `${shownAddress(url)}${w ? '' : ' ignored: no window'}`);
        if (!w) return;
        const pending = this.pendingAnchor;
        this.pendingAnchor = null;
        const anchor = pending && pending.extensionId === extensionId && pending.windowId === w.id ? pending.anchor : null;
        this.popups.get(w.id)?.close();
        const popup: ExtensionPopup = new ExtensionPopup(w, {
          extensionId,
          session: tab.session,
          url,
          anchor,
          proxyReady: this.deps.proxyReady ? (session) => this.deps.proxyReady!(session) : undefined,
          freeIfStuck: async (came) => {
            const host = this.host(profileId, false);
            if (!host) return false;
            return host.freeIfStuck(extensionId, came, () => this.loadAgainAfterStuck(profileId, extensionId, host.loadOver(extensionId)));
          },
          wasEnded: () => this.host(profileId, false)?.wasEnded(extensionId) ?? false,
          stillStuck: () => {
            const key = extensionKey(profileId, extensionId);
            // In each window that waited, as a note is seen there only; once there for presses that fail together.
            const said = `${key} ${w.id}`;
            if (Date.now() - (this.saidStuck.get(said) ?? -Infinity) < SAID_AGAIN_MS) return;
            this.saidStuck.set(said, Date.now());
            this.deps.toast(w.id, `${this.deps.state().extensions[key]?.name ?? 'The extension'} isn’t answering. Quit Chord and open it again to use it.`);
          },
          openTab: (link) => this.deps.dispatch({ t: 'tab.open', windowId: w.id, url: link }),
          ...(this.deps.tabMoves?.adoptWindowOpen
            ? { adoptTab: (link: string, guest: WebContents) => this.deps.tabMoves.adoptWindowOpen!(w.id, link, guest) }
            : {}),
          made: (contents) => this.deps.popupMade(contents),
          // Or its extension's card that asks for more: the popup stays open while you answer it (#732).
          cardHasKeys: () => this.deps.cardHasKeys(popup.view.webContents) || this.asks.showsIn(w.id, profileId, extensionId),
          onClosed: (reason) => {
            if (this.popups.get(w.id) === popup) this.popups.delete(w.id);
            if (reason === 'blur') this.lastBlurClose = { windowId: w.id, extensionId, at: Date.now() };
          },
        });
        this.popups.set(w.id, popup);
      },
      actionsChanged: () => this.sync(),
      outside: (id, what) => this.loadedItself(profileId, id, what),
      loadAgainAfterStuck: (id, loadedSince) => this.loadAgainAfterStuck(profileId, id, loadedSince),
      askPermissions: (id, page, called) => {
        let asking: AskingPage | null = null;
        if (page) {
          const { contents } = page;
          // Its own page at the top of a tab, its popup or a window of its own: its frame in a site's page, or another extension's, asks from no window.
          // (By its address: Node's URL gives such an address the origin `null`.)
          const top = !contents.isDestroyed() && contents.getURL().startsWith(`chrome-extension://${id}/`);
          asking = { contents, doc: this.docOf(contents).n, top };
        }
        return this.asks.ask({ profileId, id, page: asking }, called);
      },
      clicked: (id) => this.asks.clicked(profileId, id),
    };
  }

  /**
   * Reload an extension after its stuck process was ended (#836, #958) and its worker wasn't registered yet in the new process:
   * in its own turn, holding open pages for its scripts and writing its record's given access (`loadAgain`), then syncing the UI.
   */
  private async loadAgainAfterStuck(profileId: string, extensionId: string, loadedSince: () => boolean): Promise<boolean> {
    const host = this.host(profileId, false);
    if (!host) return false;
    const key = extensionKey(profileId, extensionId);
    try {
      // In its turn: an install, an update or a load of it under way goes first, and this one looks at what's there then.
      return await this.turns.run(key, async () => {
        // Chord is quitting by now: nothing's touched.
        if (host.quitting) return false;
        // Loaded again meanwhile (an update, say): that load is in a new process already.
        if (loadedSince()) return Boolean(host.get(extensionId));
        // Pages that load meanwhile wait for its scripts, as when a session's are all loaded again (restartIn). From its own
        // turn only: the wait for one before it would use up the hold, and pages would then load as it's taken out.
        let there: () => void = () => undefined;
        this.holdForScripts(host, new Promise((resolve) => (there = resolve)));
        try {
          return await this.loadAgain(host, key, 'after it was stuck', false);
        } finally {
          there();
        }
      });
    } finally {
      this.sync();
      this.deps.changed();
    }
  }

  /** Whether this is a window an extension made for a page of its own. */
  isOwnWindow(window: unknown): boolean {
    return this.popupWindows.has(window as BrowserWindow);
  }

  /** `windows.create({type: 'popup'})`: a password manager's pop-out, say. A small window on the profile's session. */
  private openPopupWindow(profileId: string, url: string, details: { width?: number; height?: number; focused?: boolean }): BrowserWindow {
    const win = new BrowserWindow({
      width: Math.min(Math.max(details.width ?? 420, 200), 1200),
      height: Math.min(Math.max(details.height ?? 640, 200), 1000),
      autoHideMenuBar: true,
      show: details.focused !== false,
      // Its frames get the extension's APIs, and their checks, as its pages do (#922).
      webPreferences: { session: this.deps.profileSession(profileId), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, nodeIntegrationInSubFrames: true },
    });
    onlyOwnLoads(win.webContents, { on: () => !devtoolsOpen(win.webContents) });
    this.popupWindows.set(win, { profileId, url });
    // Before what listens for your input there: a key that Chord takes isn't input.
    this.deps.wireOwnWindow?.(win.webContents);
    this.deps.ownWindowMade(win);
    // As Chrome does: there, with the keyboard left where it was. One nobody sees could wait for an answer for ever.
    if (details.focused === false) win.showInactive();
    // Shown, moved or resized (by it, too: window.moveTo): over an extension's card, the card goes (#732). Gone from over one (closed, hidden,
    // minimized): what was under it is seen from then, so its buttons wait a moment again.
    const changed = (): void => this.ownWindowChanged();
    win.on('show', changed).on('restore', changed).on('move', changed).on('resize', changed).on('hide', changed).on('minimize', changed);
    win.on('closed', () => {
      this.popupWindows.delete(win);
      changed();
    });
    this.ownWindowChanged();
    win.webContents.setWindowOpenHandler(({ url: link }) => {
      const windowId = this.windowOfProfile(profileId);
      const openable = openableFrom(win.webContents, link);
      if (!windowId || !openable) return { action: 'deny' };
      const reach = isExtensionAddress(openable) ? framesReaching(win.webContents, openable) : 'all';
      if (reach === 'none') return { action: 'deny' };
      if (hasOpaqueFrame(win.webContents) || reach !== 'all') {
        if (!this.deps.tabMoves.adoptWindowOpen) return { action: 'deny' };
        return {
          action: 'allow',
          outlivesOpener: true,
          overrideBrowserWindowOptions: {
            show: false,
            webPreferences: { session: win.webContents.session, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, nodeIntegrationInSubFrames: true },
          },
          createWindow: (o) => this.deps.tabMoves.adoptWindowOpen!(windowId, openable, (o as { webContents: WebContents }).webContents),
        };
      }
      this.deps.dispatch({ t: 'tab.open', windowId, url: openable });
      return { action: 'deny' };
    });
    // Its session's pages wait until it's ready (#189); so does this one, asked again as each wait ends (#277).
    // A wait that rejects is over (#299): asked again, a source answering that same wait isn't waited on.
    const load = (failed?: Promise<void>): void => {
      if (win.isDestroyed()) return;
      const asked = this.deps.proxyReady?.(win.webContents.session) ?? null;
      const pending = asked === failed ? null : asked;
      if (pending)
        pending.then(
          () => load(),
          () => load(pending),
        );
      else void win.loadURL(url).catch(() => {});
    };
    load();
    return win;
  }

  /**
   * An extension is taken out: the windows that show its pages go with it, as in Chrome, and ask nothing (#843). There's
   * nothing left to save to. One that's on a website by now is that site's, and stays.
   */
  private closeWindowsOf(profileId: string, id: string): void {
    for (const [win, opened] of this.popupWindows) {
      // (A window or a page may be gone already, or have crashed: what's left of the removal goes on.)
      const contents = win.isDestroyed() ? null : win.webContents;
      // (Its first page may still wait for its session.)
      if (live(contents) && opened.profileId === profileId && (contents.getURL() || opened.url).startsWith(`chrome-extension://${id}/`)) contents.close();
    }
  }

  /** The popup whose page this is, and the window it's in. */
  popupOf(contents: WebContents | undefined): { popup: ExtensionPopup; windowId: WindowId } | null {
    for (const [windowId, popup] of this.popups) if (contents && pageOf(popup.view) === contents) return { popup, windowId };
    return null;
  }

  /* ---------- Tabs and menus (called by Browser) ---------- */

  /** A tab got a page: extensions in its profile see it as a tab. */
  tabCreated(contents: WebContents, nodeId: NodeId): void {
    if (this.deps.agentPage?.(contents)) return;
    const host = this.hostForSession(contents.session);
    const w = this.windowForNode(nodeId);
    if (!host || !w) return;
    host.addTab(contents, w.window);
    // Opened in front: its window may have said so before it had a page (tabShown), and the library takes no new tab for the one shown.
    if (activeTabId(this.deps.state(), w.id) === nodeId) host.selectTab(contents);
  }

  /** A window now shows this tab. */
  tabShown(w: AppWindow): void {
    const contents = w.activeTabContents;
    if (contents && !this.shownAgentTab(w)) this.hostForSession(contents.session)?.selectTab(contents);
    this.sync();
  }

  /** The window shows an agent's tab (over its chord): never one extensions are told about. */
  private shownAgentTab(w: AppWindow): boolean {
    const contents = w.activeTabContents;
    return Boolean(contents && this.deps.agentPage?.(contents));
  }

  /** Extensions' items for a right-click on a page. */
  contextMenuItems(contents: WebContents, params: ContextMenuParams): Electron.MenuItem[] {
    return this.hostForSession(contents.session)?.contextMenuItems(contents, params) ?? [];
  }

  /* ---------- Toolbar ---------- */

  /** Recompute every window's buttons soon (coalesced), and send the ones that changed. */
  sync(): void {
    if (this.syncQueued) return;
    this.syncQueued = true;
    queueMicrotask(() => {
      this.syncQueued = false;
      // A tab shown, a window, an extension in or out: a card whose page isn't there as it was goes (asking.ts).
      this.asks.look();
      for (const w of this.deps.windows()) {
        const state = this.barState(w);
        const json = JSON.stringify(state);
        if (this.barSent.get(w.id) === json) continue;
        this.barSent.set(w.id, json);
        send(w.shell.webContents, 'extensions:state', state);
      }
    });
  }

  /** A window's shell was reloaded: send its buttons again. */
  forget(windowId: WindowId): void {
    this.barSent.delete(windowId);
    this.popups.get(windowId)?.close();
    this.held.windowClosed(windowId);
    this.adding.windowClosed(windowId);
  }

  barState(w: AppWindow): ExtensionsBarState {
    const profileId = this.profileOfWindow(w);
    const host = this.host(profileId, false);
    const state = this.deps.state();
    const tab = w.activeTabContents && !w.activeTabContents.isDestroyed() ? w.activeTabContents : null;
    const actions: ExtensionAction[] = host
      ? host
          .actions(tab)
          .map((a) => {
            const key = `${profileId}/${a.extensionId}/${tab?.id ?? ''}/${a.iconVersion}`;
            if (!this.iconCache.has(key)) this.iconCache.set(key, host.icon(a.extensionId, tab, ACTION_ICON_PX));
            const pinned = state.extensions[extensionKey(profileId, a.extensionId)]?.pinned ?? true;
            return { id: a.extensionId, profileId, pinned, title: a.title, badgeText: a.badgeText, badgeColor: a.badgeColor, icon: this.iconCache.get(key) ?? null };
          })
          .sort((a, b) => a.title.localeCompare(b.title))
      : [];
    const installed = Object.values(state.extensions).filter((e) => e.profileId === profileId).length;
    const activeId = activeTabId(state, w.id);
    const url = activeId ? (nodeOf(state, activeId) as { url?: string } | undefined)?.url : undefined;
    const storeId = url ? extensionIdFrom(url) : null;
    const offer = storeId && !state.extensions[extensionKey(profileId, storeId)] ? { id: storeId } : null;
    const installing = [...this.installing.keys()].find((k) => k.startsWith(`${profileId}:`))?.slice(profileId.length + 1) ?? null;
    return { actions, installed, offer, installing };
  }

  /** A click on an extension's button in this window. */
  activate(w: AppWindow, extensionId: string, anchor: Rect): void {
    const open = this.popups.get(w.id);
    if (open && open.extensionId === extensionId) {
      notePageAction('click', extensionId, () => 'closes its open popup');
      open.close();
      return;
    }
    const recent = this.lastBlurClose;
    if (recent && recent.windowId === w.id && recent.extensionId === extensionId && Date.now() - recent.at < 400) {
      notePageAction('click', extensionId, () => 'ignored: its popup just closed');
      return;
    }
    const host = this.host(this.profileOfWindow(w), false);
    const tab = w.activeTabContents;
    if (!host || !tab || tab.session !== host.session) {
      notePageAction('click', extensionId, () => `ignored: ${!host ? 'no host' : !tab ? 'no tab' : "the tab isn't in its session"}`);
      return;
    }
    notePageAction('click', extensionId, () => `activateAction in tab #${tab.id}`);
    this.pendingAnchor = { extensionId, windowId: w.id, anchor };
    try {
      host.activate(extensionId, tab, anchor);
    } finally {
      this.pendingAnchor = null;
    }
  }

  /** Right-click on an extension's button: its own items, then Options, Unpin, Remove and Settings. */
  menu(w: AppWindow, extensionId: string, at: { x: number; y: number }): void {
    const profileId = this.profileOfWindow(w);
    const host = this.host(profileId, false);
    const ext = host?.get(extensionId);
    const record = this.deps.state().extensions[extensionKey(profileId, extensionId)];
    if (!host || !ext || !record) return;
    const manifest = ext.manifest as ManifestShape;
    const items: (MenuItemConstructorOptions | Electron.MenuItem)[] = [
      {
        label: ext.name,
        click: () => this.deps.dispatch({ t: 'tab.open', windowId: w.id, url: manifest.homepage_url ?? `https://chromewebstore.google.com/detail/${extensionId}` }),
      },
    ];
    const own = host.actionMenuItems(extensionId);
    if (own.length > 0) items.push({ type: 'separator' }, ...own);
    items.push({ type: 'separator' });
    const options = this.optionsUrl(ext);
    if (options) items.push({ label: 'Options', click: () => this.deps.dispatch({ t: 'tab.open', windowId: w.id, url: options }) });
    items.push(
      {
        label: record.pinned ? 'Unpin' : 'Pin',
        click: () => this.deps.dispatch({ t: 'extension.pin', profileId, id: extensionId, pinned: !record.pinned }),
      },
      { label: 'Remove', click: () => this.remove(profileId, extensionId, w.id) },
      { type: 'separator' },
      { label: 'Manage in Settings', click: () => this.deps.openSettings('extensions') },
    );
    w.popupMenu(Menu.buildFromTemplate(items), { x: at.x, y: at.y, width: 0, height: 0 });
  }

  private optionsUrl(ext: Electron.Extension): string | null {
    const manifest = ext.manifest as ManifestShape;
    const page = manifest.options_ui?.page ?? manifest.options_page;
    return page ? `chrome-extension://${ext.id}/${page.replace(/^\//, '')}` : null;
  }

  openOptions(profileId: string, id: string): void {
    const ext = this.host(profileId, false)?.get(id);
    const url = ext ? this.optionsUrl(ext) : null;
    const w = this.deps.lastWindow();
    if (url && w) {
      this.deps.dispatch({ t: 'tab.open', windowId: w.id, url });
      w.window.focus();
    }
  }

  private hasChord(profileId: string): boolean {
    return Object.values(this.deps.state().chords).some((c) => c.profileId === profileId);
  }

  /** A normal window that shows a chord of this profile, the last used first; else the last used one. */
  private windowOfProfile(profileId: string): WindowId | undefined {
    const { windows, chords } = this.deps.state();
    const last = this.deps.lastWindow();
    const shows = (w: AppWindow) => chords[windows[w.id]?.activeChordId ?? '']?.profileId === profileId;
    return (last && shows(last) ? last : ([...this.deps.windows()].find(shows) ?? last))?.id;
  }

  /* ---------- Installed list (Settings) ---------- */

  /** What each installed version requires, read once. Added again, one can be in the same folder. */
  private readonly required = new Map<string, ExtensionAccess>();
  private requires(e: InstalledExtension): ExtensionAccess {
    const key = `${e.path}@${e.updatedAt}`;
    let access = this.required.get(key);
    if (!access) {
      try {
        access = requiredAccess(readManifest(e.path, e.source === 'store'));
      } catch {
        return NONE; // Its folder can't be read now.
      }
      this.required.set(key, access);
    }
    return access;
  }

  /** Its icon in Settings and on a card, read once for each version. */
  private infoIcon(e: InstalledExtension, manifest?: ManifestShape): string | null {
    const key = `info/${e.profileId}/${e.id}/${e.version}`;
    if (!this.iconCache.has(key)) {
      let icon: string | null = null;
      try {
        icon = manifestIcon(e.path, manifest ?? readManifest(e.path, e.source === 'store'), ACTION_ICON_PX);
      } catch {
        // Its folder is gone.
      }
      this.iconCache.set(key, icon);
    }
    return this.iconCache.get(key) ?? null;
  }

  infos(): ExtensionInfo[] {
    return Object.values(this.deps.state().extensions)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((e) => {
        const loaded = this.host(e.profileId, false)?.get(e.id) ?? null;
        let manifest: ManifestShape = {};
        try {
          manifest = (loaded?.manifest as ManifestShape | undefined) ?? readManifest(e.path, e.source === 'store');
        } catch {
          // A missing folder lists as not loaded.
        }
        return {
          id: e.id,
          profileId: e.profileId,
          name: loaded?.name ?? e.name,
          version: e.version,
          source: e.source,
          description: typeof manifest.description === 'string' && !manifest.description.startsWith('__MSG_') ? manifest.description : '',
          icon: this.infoIcon(e, manifest),
          hasOptions: Boolean(manifest.options_ui?.page ?? manifest.options_page),
          // Out for a moment as it updates: that isn't one that didn't load.
          loaded: Boolean(loaded) || this.updating.has(extensionKey(e.profileId, e.id)),
          held: waitingUpdate(e.access) ? { since: e.access!.held!.since, already: this.held.already(e) } : null,
        };
      });
  }

  /**
   * A session whose proxy began failing (#331, Opus's SF-A), or whose route changed (a reroute, #467): its installed
   * extensions are taken out and loaded again, so a worker already running (fetching on a loop, sending around the
   * session's block, or on the old route) stops, and the one that starts again runs under the block or the new route (measured in Chord: 12 requests in 3 s before, none after). Chord's own ad-blocking
   * extension in the session isn't one of these (not installed here), and loads nothing itself.
   */
  async restartIn(ses: Session): Promise<void> {
    // Launch is loading everything itself (Neon's B1 on #334): nothing loaded twice meanwhile; this runs after it.
    if (this.starting) return void this.restartAfterStart.add(ses);
    for (const [profileId, host] of this.hosts) {
      if (host.session !== ses) continue;
      // Before anything's awaited: the pages the caller opens again next wait too (#721 r1, Opus's B2).
      let loadedAgain: () => void = () => undefined;
      this.holdForScripts(host, new Promise((resolve) => (loadedAgain = resolve)));
      // Any with a turn under way too, installed or not: being added, or removed and to be put back, it can be loading by the old route
      // now. Each turn looks at what there is.
      const keys = [...new Set([...Object.keys(this.deps.state().extensions), ...this.turns.keys()])].filter((key) => key.slice(0, key.lastIndexOf(':')) === profileId);
      // All at once, each in its own turn: the one that's being updated runs on the old route until then, and no other waits for it.
      await Promise.all(
        keys.map((key) => this.turns.run(key, () => this.loadAgain(host, key, 'after its session’s proxy failed or its route changed'))),
      );
      loadedAgain();
    }
    this.sync();
    this.deps.changed();
  }

  /**
   * A turn that takes an extension out and loads it again, so nothing of it runs from before. Whether it's there by this.
   * `forRoute`: for its session's proxy or route, which one that's out by itself now takes once it's back.
   */
  /**
   * Loaded again with what its record says now, its open pages kept going (#732). If they can't be (a load of it before this one still
   * holds them, #867 r1 N3), it's loaded again all the same: what it has must follow the record, which is written already.
   */
  private async loadAgainKeeping(host: ExtensionHost, key: string, id: string, why: string): Promise<void> {
    let loading = false;
    try {
      await host.inOneGo(
        id,
        () => {
          loading = true;
          return this.loadAgain(host, key, why);
        },
        () => this.readyAgain(host, id),
      );
    } catch (error) {
      // Its load ran (and said why it failed): only its pages weren't brought back.
      if (loading) return void console.error(`${id} was loaded again ${why}, and its pages couldn’t be brought back:`, error);
      console.error(`Loading ${id} again ${why} with its pages kept was refused; loaded again without:`, error);
      await this.loadAgain(host, key, why);
    }
  }

  private async loadAgain(host: ExtensionHost, key: string, why: string, forRoute = true): Promise<boolean> {
    // As it is when its turn comes: an install, an update or a removal may have come since (Opus's round 3 on #331).
    const e = this.deps.state().extensions[key];
    if (!e) return false;
    // Loading itself again now: that began before, and doesn't wait for the route. It's this one's turn once it's in (loadedItself).
    if (!host.get(e.id)) {
      if (forRoute) host.againOnceBack(e.id);
      return false;
    }
    host.unload(e.id);
    return this.loadTakenOut(host, e, why);
  }

  /** The rest of such a turn, once it's out. Whether it's there by this. */
  private async loadTakenOut(host: ExtensionHost, e: InstalledExtension, why: string): Promise<boolean> {
    const key = extensionKey(e.profileId, e.id);
    try {
      // As it's recorded now, not as its turn began: what was taken back meanwhile isn't put back (Fable's S1 on #855 r1). Removed meanwhile: not loaded.
      const recorded = this.deps.state().extensions[key];
      if (!recorded) return false;
      await this.loadRecorded(host, recorded);
      // Removed while it loaded again: it doesn't stay loaded.
      const now = this.deps.state().extensions[key];
      if (!now) {
        host.unload(e.id);
        return false;
      }
      // An install step its unload cut short is this load's to do (#571); one already done isn't done again.
      void this.finishInstall(now);
      return true;
    } catch (error) {
      // Not tried again by itself (reconcile skips it), as any extension that won't load.
      this.unloadable.add(key);
      console.error(`Extension ${e.name} (${e.id}) didn't load again ${why}:`, error);
      return false;
    }
  }

  /* ---------- Install, update, remove ---------- */

  /**
   * Load everything installed (and, in development, folders named in
   * CHORD_LOAD_EXTENSION), before any window opens so content scripts reach
   * restored tabs. Then finish any install step a crash interrupted, and
   * start checking for updates.
   */
  async start(devFolders: readonly string[] = []): Promise<void> {
    // Launch loads everything itself, once: a store change meanwhile (the split moving a record) never has reconcile()
    // load from a folder that's about to change, or a second time (Neon's B1 on #334).
    this.starting = true;
    this.writeDownAgreed();
    try {
      await this.startLoading(devFolders);
    } finally {
      this.starting = false;
    }
    // A session whose proxy began failing meanwhile: its extensions, all loaded now, start again under its block.
    const restarts = [...this.restartAfterStart];
    this.restartAfterStart.clear();
    for (const ses of restarts) await this.restartIn(ses);
    // Removed, or Undo, as launch loaded it: looked at now.
    for (const key of this.settleAfterStart.splice(0)) this.settle(key);
    for (const host of this.hosts.values()) if (!this.scriptsPending(host.session)) this.holdForScripts(host);
    for (const e of Object.values(this.deps.state().extensions)) void this.finishInstall(e);
    this.deps.changed();
    this.updateTimer = setTimeout(() => void this.scheduledUpdateCheck().finally(() => this.scheduleUpdates()), FIRST_UPDATE_CHECK_MS);
    this.updateTimer.unref?.();
  }

  /**
   * An extension from before #591 (the migration says which) is agreed to with what it has the first time Chord starts with this:
   * written down then, by what the names mean that day. And an update that was held, and went in all the same with an older Chord,
   * is held no more.
   */
  private writeDownAgreed(): void {
    for (const e of Object.values(this.deps.state().extensions)) {
      if (e.source !== 'store') continue;
      const held = e.access?.held;
      if (e.access?.before) {
        let manifest;
        try {
          manifest = readManifest(e.path);
        } catch {
          continue; // Its folder can't be read now: the next start. An update until then waits for you, with all it asks for.
        }
        // What you gave it meanwhile stays given, and isn't agreed to with the rest (#855 r1, Fable's N4).
        this.deps.dispatch({ t: 'extension.record', extension: { ...e, access: agreedNow(e.access, requiredAccess(manifest)) } });
      } else if (held && !isNewerVersion(held.version, e.version)) this.dropHeld(e, 'noupdate');
    }
  }

  /** Every load of one that's installed: its folder says what its record does, whatever was left there (given.ts). If it fails, nothing of it runs. */
  private loadRecorded(host: ExtensionHost, e: InstalledExtension): Promise<Electron.Extension> {
    return this.loadAsRecorded(host, e).then(
      (ext) => {
        const key = extensionKey(e.profileId, e.id);
        void this.tellOnceUp(host, key, e.id);
        return ext;
      },
      (error: unknown) => {
        host.failed(e.id);
        throw error;
      },
    );
  }
  /** Every load there is. One that wouldn't load, and does now, is as any other from here. */
  private async loadFrom(host: ExtensionHost, path: string, id?: string): Promise<Electron.Extension> {
    const ext = await host.load(path, id);
    this.unloadable.delete(extensionKey(host.profileId, ext.id));
    return ext;
  }
  private loadAsRecorded(host: ExtensionHost, e: InstalledExtension): Promise<Electron.Extension> {
    if (e.source !== 'store') return this.loadFrom(host, e.path, e.id);
    // In a folder another one uses too (#319), nothing was given to either.
    const put = putGiven(e.path, this.usedBy(e.path, extensionKey(e.profileId, e.id)) === null ? e.access?.given : NOT_GIVEN);
    return put ? put.then(() => this.loadFrom(host, e.path, e.id)) : this.loadFrom(host, e.path, e.id);
  }

  /**
   * You said yes to `more` while using it: true once it runs with that, and that's on the disk. Everything that can fail on the way is done before it's taken
   * out, and the record is last: Chord killed at any step starts with less, never with more. If it doesn't work, it's loaded again as it was.
   */
  give(profileId: string, id: string, more: Given): Promise<boolean> {
    const key = extensionKey(profileId, id);
    return this.givenTurn(key, async () => {
      const host = this.host(profileId, false);
      const e = this.deps.state().extensions[key];
      // Out, or loading itself again: it can't have asked just now.
      const runs = host?.get(id);
      if (!host || !runs || e?.source !== 'store' || this.usedBy(e.path, key) !== null) return false;
      let added: Given;
      let lacks: Given;
      let staged: Awaited<ReturnType<typeof stageGiven>>;
      try {
        const own = readManifest(e.path);
        if (!canGive(own, more)) return false;
        // What's new: neither given before, nor required. With nothing, it's a yes, and it goes on as it is. Unless it runs with less than its record: the disk
        // was full as it was loaded (given.ts). Then it's loaded again with that.
        added = givenBut(stillGiven(own, more), e.access?.given ?? NOT_GIVEN);
        lacks = stillGiven(runs.manifest as Record<string, unknown>, more);
        if (isNotGiven(added) && isNotGiven(lacks)) return true;
        const waiting = host.ready();
        if (waiting) await waiting;
        staged = await stageGiven(e.path, givenTogether(e.access?.given ?? NOT_GIVEN, added));
      } catch (error) {
        console.error(`What ${e.name} (${e.id}) was to be given couldn't be written:`, error);
        return false;
      }
      if (!this.stillCurrent(e) || !host.get(id)) {
        // Not put: nothing of it is left beside the manifest (#855 r1, N1).
        await staged?.drop();
        return false;
      }
      const load = async () => {
        host.unload(id);
        try {
          await staged?.put();
          // Removed meanwhile: nothing of it runs again.
          if (!this.stillCurrent(e)) return false;
          await this.loadFrom(host, e.path, id);
          if (!this.stillCurrent(e)) {
            host.unload(id);
            return false;
          }
          // To what it has by now: a turn that took too long isn't waited for (queue.ts).
          this.unsaved.set(key, added);
          this.recordGiven(key, (now) => givenTogether(now, added));
          if (!(await this.deps.saved())) throw new Error('It couldn’t be written down.');
          await staged?.keep();
          const now = this.deps.state().extensions[key];
          // Removed meanwhile, or that and Undo, which hasn't got this. A reload of its own from before that can have brought it in with it.
          if (this.unsaved.get(key) !== added) {
            await this.loadAgain(host, key, 'as what you allowed went with it');
            return false;
          }
          if (!now) return false;
          // An install step its unload cut short is this load's to do (#571).
          void this.finishInstall(now);
          return true;
        } catch (error) {
          console.error(`Giving ${e.name} (${e.id}) what you allowed failed:`, error);
          this.forgetUnsaved(key);
          host.unload(id);
          // The manifest that was there, which needs no room on a full disk.
          await staged?.undo().catch(() => undefined);
          const now = this.deps.state().extensions[key];
          if (now) await this.loadTakenOut(host, now, 'after what you allowed failed');
          return false;
        }
      };
      try {
        // Its open pages are brought back either way: they were cut off as it was taken out. If they can't be (a load of it before this one still
        // holds them), it's given all the same, as loadAgainKeeping takes back: what's staged is put or undone, never left beside the manifest (#867 r2, S1).
        let ran: Promise<boolean> | undefined;
        let loaded: boolean;
        try {
          loaded = await host.inOneGo(id, () => (ran = load()), () => this.readyAgain(host, id));
        } catch (error) {
          if (ran) {
            // Its load ran (and said why it failed, its own files put or undone): only its pages weren't brought back. What it answered
            // stands, and it's told and looked at again as below.
            loaded = await ran.catch((failed: unknown) => {
              console.error(`Giving ${e.name} (${e.id}) what you allowed failed:`, failed);
              return false;
            });
            console.error(`${e.name} (${e.id}) ${loaded ? 'was' : 'wasn’t'} given what you allowed, and its pages couldn’t be brought back:`, error);
          } else {
            console.error(`Giving ${e.name} (${e.id}) what you allowed with its pages kept was refused; given without:`, error);
            loaded = await load();
          }
        }
        if (!loaded) return false;
        // The same as its pages came back.
        if (this.unsaved.get(key) !== added) {
          await this.loadAgainKeeping(host, key, id, 'as what you allowed went with it');
          return false;
        }
        this.toTell(host, key, id, { onAdded: givenTogether(added, lacks) });
        return true;
      } finally {
        this.unsaved.delete(key);
      }
    });
  }

  /**
   * You took back what you'd given it: the other way round. The record first, on the disk, then its load, so Chord killed between them starts with less.
   * It hasn't got it any more by the answer, unless it's loading itself again just then: that can come in with it, and is then loaded once more.
   * False: that couldn't be written down yet, and a Chord killed now would start with it again. Or it isn't installed, and Undo brings it back as it was.
   * Or the version that's in by its turn requires some of it: an update can have come meanwhile. Or a wider one you gave it still gives some of it (every site,
   * over one site): a site isn't taken back in part. The rest goes all the same. Or one of them isn't a site (#855 r3).
   */
  takeBack(profileId: string, id: string, asked: Given): Promise<boolean> {
    const key = extensionKey(profileId, id);
    // As Chord writes them, or a no for one that isn't a site, as give says (#855 r3).
    const less = asWritten(asked);
    return this.givenTurn(key, async () => {
      const e = this.deps.state().extensions[key];
      if (!e || !less) return false;
      let own: Record<string, unknown> | null = null;
      try {
        // A folder of yours as it's written: a key Chord writes in a store one is its own there (#855 r1, Fable's N5).
        own = readManifest(e.path, e.source === 'store');
      } catch {
        // Its folder can't be read, so nothing of it loads either.
      }
      const given = e.access?.given ?? NOT_GIVEN;
      // What it requires and what stays given, together (#855 r3).
      const keeps = keepsAny(own, given, less);
      const goes = givenBut(given, givenWithout(given, less));
      // Not in its record by now, and maybe on the disk still: taken back before, when that couldn't be written down.
      if (isNotGiven(goes)) return (await this.deps.saved()) && !keeps;
      this.recordGiven(key, (now) => givenWithout(now, less));
      const saved = await this.deps.saved();
      const host = this.host(profileId, false);
      if (host) {
        await this.loadAgainKeeping(host, key, id, 'with less given');
        this.toTell(host, key, id, { onRemoved: goes });
      }
      return saved && !keeps;
    });
  }

  /** What an extension was given, or had taken back, and hasn't been told of: its worker wasn't up, or it was loading itself again and nothing of it was there to hear. */
  private readonly untold = new Map<string, { onAdded: Given; onRemoved: Given }>();
  private toTell(host: ExtensionHost, key: string, id: string, { onAdded = NOT_GIVEN, onRemoved = NOT_GIVEN }: { onAdded?: Given; onRemoved?: Given }): void {
    const { onAdded: added, onRemoved: removed } = this.untold.get(key) ?? { onAdded: NOT_GIVEN, onRemoved: NOT_GIVEN };
    this.untold.set(key, { onAdded: givenTogether(added, onAdded), onRemoved: givenTogether(removed, onRemoved) });
    void this.tellOnceUp(host, key, id);
  }
  /** Its pages and its worker hear it together, once that's up: until it is, it listens for nothing. Out by then, or removed: as it's loaded again, or never. */
  private async tellOnceUp(host: ExtensionHost, key: string, id: string): Promise<void> {
    if (!this.untold.has(key)) return;
    for (let over = () => true; over() && host.get(id); ) {
      over = host.loadOver(id);
      await host.workerRan(id);
    }
    const untold = this.untold.get(key);
    if (!untold || !host.get(id)) return;
    this.untold.delete(key);
    // As it is by now: not what's been taken back since, nor what it's been given again.
    const given = this.deps.state().extensions[key]?.access?.given ?? NOT_GIVEN;
    const told = { onAdded: givenBut(untold.onAdded, givenBut(untold.onAdded, given)), onRemoved: givenBut(untold.onRemoved, given) };
    for (const how of ['onAdded', 'onRemoved'] as const) if (!isNotGiven(told[how])) host.permissionsChanged(id, how, told[how]);
  }

  /** Its worker is up, and Chromium has read its scripts in pages (#721): then what's allowed works at once. */
  private readyAgain(host: ExtensionHost, id: string): Promise<unknown> {
    this.holdForScripts(host);
    return Promise.all([host.workerRan(id), this.scripts.pending(host.session)]);
  }

  /** What an extension is being given, in its record and not yet answered: it goes from there with a no, and before it's removed, so Undo hasn't got it either. */
  private readonly unsaved = new Map<string, Given>();
  private forgetUnsaved(key: string): void {
    const added = this.unsaved.get(key);
    if (added) this.recordGiven(key, (now) => givenBut(now, added));
    this.unsaved.delete(key);
  }

  /** A turn that changes what it's given, which Settings then shows. */
  private givenTurn(key: string, turn: () => Promise<boolean>): Promise<boolean> {
    return this.turns.run(key, turn).finally(() => {
      this.sync();
      this.deps.changed();
    });
  }

  private recordGiven(key: string, change: (now: Given) => Given): void {
    const e = this.deps.state().extensions[key];
    if (!e) return;
    const { given: now = NOT_GIVEN, ...access } = e.access ?? agreedTo(NONE);
    const given = change(now);
    this.deps.dispatch({ t: 'extension.record', extension: { ...e, access: { ...access, ...(isNotGiven(given) ? {} : { given }) } } });
  }

  /** The store has nothing newer for it by now (what it said), so nothing waits for you. An error says nothing of that. */
  private dropHeld(e: InstalledExtension, status: string | undefined): void {
    if (status !== 'ok' && status !== 'noupdate') return;
    const now = this.deps.state().extensions[extensionKey(e.profileId, e.id)];
    if (now?.access?.held) this.deps.dispatch({ t: 'extension.record', extension: { ...now, access: agreedNow(now.access, now.access.agreed) } });
  }

  /** Launch's part that nothing else may load during: the split, the cleanup's start, and every extension's load. */
  private async startLoading(devFolders: readonly string[]): Promise<void> {
    // Profiles whose ids differ only in case sharing one folder (before #319): each gets its own, before anything loads.
    await this.splitShared();
    // Off the launch path; installs and updates wait for it, so it never sees a folder they're writing.
    this.cleanup = this.removeOrphanFolders().catch((error: unknown) => console.error('Cleaning up old extension folders failed:', error));
    const installed = Object.values(this.deps.state().extensions);
    await Promise.all(
      installed.map(async (e) => {
        if (!existsSync(join(e.path, 'manifest.json'))) {
          console.error(`Extension ${e.name} (${e.id}) is missing its folder: ${e.path}`);
          return;
        }
        try {
          const key = extensionKey(e.profileId, e.id);
          await this.turns.run(key, async () => {
            const host = this.host(e.profileId, true)!;
            await this.loadRecorded(host, e);
            // Removed as it loaded.
            if (!this.deps.state().extensions[key]) host.unload(e.id);
          });
        } catch (error) {
          console.error(`Extension ${e.name} (${e.id}) didn't load:`, error);
        }
      }),
    );
    for (const folder of devFolders) {
      try {
        await this.loadUnpacked('default', folder);
      } catch (error) {
        console.error(`CHORD_LOAD_EXTENSION: ${folder} didn't load:`, error);
      }
    }
  }

  /** While launch loads everything (start): reconcile waits for it, never loading the same extension beside it. */
  private starting = false;
  /** Sessions whose proxy began failing during launch: restartIn runs for each once launch has loaded everything. */
  private readonly restartAfterStart = new Set<Session>();
  /** Extensions (by extensionKey) whose turns were over during launch: settled once launch has loaded everything. */
  private readonly settleAfterStart: string[] = [];

  private scheduleUpdates(): void {
    clearTimeout(this.updateTimer);
    this.updateTimer = setTimeout(() => void this.scheduledUpdateCheck().finally(() => this.scheduleUpdates()), UPDATE_INTERVAL_MS);
    this.updateTimer.unref?.();
  }

  /** The Web Store is Google's: Google-free mode skips the background checks (installing is still up to you). */
  private async scheduledUpdateCheck(): Promise<void> {
    if (!this.deps.state().settings.googleFree) await this.checkForUpdates();
  }

  /** Quitting: no hidden page of an extension's is left open for Electron's teardown. */
  closePages(): void {
    for (const host of this.hosts.values()) host.closePages();
  }

  stop(): void {
    clearTimeout(this.updateTimer);
    for (const key of [...this.comingBack.keys()]) this.dontWaitFor(key);
    for (const popup of this.popups.values()) popup.close();
  }

  /** A folder loaded as is, for development (Chrome's "Load unpacked"). It's never deleted by Chord. */
  async loadUnpacked(profileId: string, folder: string): Promise<InstalledExtension> {
    const path = resolve(folder);
    const host = this.host(profileId, true)!;
    const ext = await this.loadFrom(host, path);
    const key = extensionKey(profileId, ext.id);
    const previous = this.deps.state().extensions[key];
    const now = Date.now();
    const record: InstalledExtension = {
      id: ext.id,
      profileId,
      name: ext.name,
      version: ext.version,
      source: 'unpacked',
      path,
      notifiedVersion: previous?.path === path ? previous.notifiedVersion : null,
      ...(previous?.path === path && previous.rulesets ? { rulesets: previous.rulesets } : {}),
      pinned: previous?.pinned ?? true,
      installedAt: previous?.installedAt ?? now,
      updatedAt: now,
    };
    this.deps.dispatch({ t: 'extension.record', extension: record });
    return record;
  }

  /**
   * Install from the Chrome Web Store into a profile: check, download,
   * verify (CRX3 signatures, the store's hash), unpack, load, then do the
   * install step. `input` is an ID or a store page's address.
   */
  install(profileId: string, input: string, windowId?: WindowId): Promise<InstallResult> {
    // Electron can't load extensions into a private window's in-memory session, and nothing there is kept.
    if (isPrivateProfile(profileId)) return Promise.resolve({ ok: false, error: 'Extensions can’t be added in a private window.' });
    const id = extensionIdFrom(input);
    if (!id) return Promise.resolve({ ok: false, error: 'That isn’t a Chrome Web Store extension or its ID.' });
    const key = extensionKey(profileId, id);
    const existing = this.deps.state().extensions[key];
    if (existing) return Promise.resolve({ ok: true, name: existing.name });
    const running = this.installing.get(key);
    // You said no to that one, and its files are still going: asked for anew once they're gone.
    if (running && this.declined.has(key)) return running.then(() => this.install(profileId, input, windowId));
    if (running) {
      this.adding.again(profileId, id);
      return running;
    }
    const updating = this.updating.get(key);
    const task = (updating ? within(updating.catch(() => null), this.deps.updateDeadlineMs ?? UPDATE_DEADLINE_MS) : Promise.resolve())
      .then(() => this.installFromStore(profileId, id, windowId))
      .then((record): InstallResult => (record ? { ok: true, name: record.name } : { ok: false, error: '', canceled: true }))
      .catch((error: unknown): InstallResult => ({ ok: false, error: error instanceof Error ? error.message : String(error) }))
      .then((result) => {
        this.installing.delete(key);
        this.declined.delete(key);
        // Removed while it was being added, then Undo: reconcile left it to this, which is over (#686).
        this.reconcile();
        this.sync();
        this.deps.changed();
        if (windowId && (result.ok || !result.canceled)) this.deps.toast(windowId, result.ok ? `Added ${result.name}` : `Couldn’t add the extension: ${result.error}`);
        return result;
      });
    this.installing.set(key, task);
    this.sync();
    return task;
  }

  /** Null if you didn't want it, once you saw what it asks for. */
  private async installFromStore(profileId: string, id: string, windowId?: WindowId): Promise<InstalledExtension | null> {
    const [info] = await this.deps.webStore.check([{ id }]);
    if (!info || info.status !== 'ok' || !info.version || !info.codebase) {
      throw new Error(storeSaid(info?.status));
    }
    const path = await this.unpackFromStore(profileId, id, info.version, await this.deps.webStore.download(info), info.sha256);
    return this.addUnpacked(profileId, id, info.version, path, windowId);
  }

  /** You're asked, with nothing of it loaded yet. Then it's in, agreed to with what the card showed. */
  private async addUnpacked(profileId: string, id: string, version: string, path: string, windowId?: WindowId): Promise<InstalledExtension | null> {
    const key = extensionKey(profileId, id);
    const manifest = manifestFile(path);
    const asks = requiredAccess(manifest);
    let add = false;
    try {
      add = await this.adding.ask({ profileId, id, name: packageName(path, manifest), icon: manifestIcon(path, manifest, ACTION_ICON_PX), asks }, windowId);
    } finally {
      if (!add) {
        this.declined.add(key);
        await this.removeFolder(path);
      }
    }
    if (!add) return null;
    const record = await this.turns.run(key, async () => {
      const host = this.host(profileId, true)!;
      // Undo, as its card waited for you, and that one is as new, or has been updated since: it stays as it is.
      const back = this.deps.state().extensions[key];
      if (back && !isNewerVersion(version, back.version)) {
        await this.removeFolder(path);
        return back;
      }
      // An older one that's back makes way.
      if (host.get(id)) host.unload(id);
      let ext: Electron.Extension;
      let rulesets: InstalledExtension['rulesets'];
      try {
        // The card can wait for long, and another program on this computer can change files.
        if (JSON.stringify(manifestFile(path)) !== JSON.stringify(manifest)) throw new Error('Its files changed while Chord was asking you. Try again.');
        rulesets = await this.presetRulesets(host, id, version, path, null);
        ext = await this.loadFrom(host, path, id);
      } catch (error) {
        await this.removeFolder(path);
        throw error;
      }
      const now = Date.now();
      const added: InstalledExtension = { id, profileId, name: ext.name, version: ext.version, source: 'store', path, notifiedVersion: null, ...(rulesets ? { rulesets } : {}), access: agreedTo(asks), pinned: true, installedAt: now, updatedAt: now };
      this.deps.dispatch({ t: 'extension.record', extension: added });
      return added;
    });
    // Added once it's loaded and its rulesets are on: onInstalled, which some extensions never listen for, goes on (#556).
    await this.finishInstall(record, { untilRulesets: true });
    return record;
  }

  /**
   * Verify a downloaded package and unpack it to <root>/<profile>/<id>/<version>_<n> (extensionFolder), keeping the
   * store's ID.
   * All of it (signatures, inflating, writing, the manifest's key) happens in a worker thread, never on main.
   */
  private async unpackFromStore(profileId: string, id: string, version: string, crx: Buffer, sha256: string | null): Promise<string> {
    await this.cleanup;
    // Another unpack under way (a twin's install, at once) counts as taken too: never the same folder (Neon's N1 on #334).
    const path = extensionFolder(this.deps.root, profileId, id, version, (p) => this.usedBy(p) !== null || [...this.unpacking].some((u) => samePath(u, p)));
    this.unpacking.add(path);
    try {
      await unpackInWorker(this.deps.unpackWorkerPath, {
        crx,
        id,
        version,
        dest: path,
        ...(sha256 ? { sha256 } : {}),
        ...(this.deps.publisherKeyHash ? { publisherKeyHash: this.deps.publisherKeyHash } : {}),
      });
    } catch (error) {
      // The worker removes what it wrote; if it died partway, this does.
      await this.removeFolder(path);
      throw error;
    } finally {
      // From here on it's on the disk, and so taken (extensionFolder).
      this.unpacking.delete(path);
    }
    return path;
  }

  /** Folders an unpack is writing now. */
  private readonly unpacking = new Set<string>();

  /**
   * The install step Electron skips: set its rulesets (`rulesetsStep`), then
   * tell the extension it was installed or updated. Each remembered by itself,
   * so it happens once per version even across a crash; but `onInstalled` only
   * once it's done (#528): one its worker never got because it never started
   * is tried again at the next launch.
   * It waits WORKER_WAIT_MS at most; steps still waiting then are kept,
   * and if they finish later in this session the version is recorded then, so
   * a late delivery isn't sent again at the next launch (round 1 of #541, SF2).
   * `untilRulesets` (an Add, #556): resolves once its rulesets are on (or the
   * wait is over), never waiting out onInstalled for an extension that may not
   * listen; that goes on, recorded and said as above.
   *
   * A step is its load's (#571): once that's over (removed, or loaded again),
   * it sends and records nothing more, and never stops the next load's own.
   */
  private async finishInstall(record: InstalledExtension, { untilRulesets = false }: { untilRulesets?: boolean } = {}): Promise<void> {
    const host = this.host(record.profileId, false);
    const ext = host?.get(record.id);
    if (!host || !ext) return;
    const manifest = ext.manifest as ManifestShape;
    const worker = Boolean(manifest.background?.service_worker);
    const first = record.notifiedVersion === null;
    const rulesets = this.rulesetsStep(host, record, manifest);
    if (record.notifiedVersion === record.version) {
      // Told already: only rulesets never set (one from before #686), or refused before (one try a launch).
      await rulesets?.();
      return;
    }
    if (!worker && !rulesets) return this.recordFinished(record);
    // One finish per version and load at a time: one still waiting from earlier in this session is the one (SF2), unless its
    // load is over (#571: removed and added again meanwhile), when this load needs its own.
    const key = `${extensionKey(record.profileId, record.id)}@${record.version}`;
    if (this.finishing.get(key)?.() === false) return;
    const over = host.loadOver(record.id);
    const deadline = Date.now() + WORKER_WAIT_MS;
    let rulesetsWaiting = rulesets !== null;
    /** When onInstalled's wait ends (its `quiet`): the deadline, or later if the rulesets took most of it. */
    let toldBy = deadline;
    let rulesetsSettled: () => void = () => undefined;
    const rulesetsIn = new Promise<void>((resolve) => (rulesetsSettled = resolve));
    const steps = (async () => {
      // Whatever comes of them, onInstalled goes on: one refused for good never has it sent again at every launch.
      await rulesets?.(deadline);
      rulesetsWaiting = false;
      rulesetsSettled();
      // Its load over meanwhile: onInstalled would go to the next load's worker, which hears its own.
      if (over()) return { told: false, ran: false };
      // No worker to hear onInstalled: done (#686).
      if (!worker) return { told: true, ran: true };
      // Its worker is started by its load's loop (host.load). The library's send waits for a listener, which may never come.
      // Rulesets that came late: its own wait for onInstalled from then, not one already over.
      const details = first ? { reason: 'install' as const } : { reason: 'update' as const, previousVersion: record.notifiedVersion! };
      toldBy = Math.max(deadline, Date.now() + 1_000);
      const sent = host.notifyInstalled(record.id, details, toldBy);
      // At the end of that wait, a worker that ran and hasn't heard it doesn't listen for onInstalled (some don't): done,
      // not told. The send stays pending, so a listener that comes later still hears it, once (round 2 of #541, B1).
      // A worker that never ran: kept waiting, and recorded if it hears it before Chord quits.
      const quiet = new Promise<boolean>((resolve) => setTimeout(() => void host.workerRan(record.id).then(resolve, () => resolve(false)), Math.max(0, toldBy - Date.now())).unref?.());
      const told = await Promise.race([sent, quiet.then((ran) => (ran ? false : sent))]);
      return { told, ran: told || (await host.workerRan(record.id)) };
    })();
    this.finishing.set(key, over);
    /** This step is no longer under way; the next load's, if it has begun, still is. */
    const ended = () => {
      if (this.finishing.get(key) === over) this.finishing.delete(key);
    };
    const settled = steps.then(
      (done) => {
        ended();
        // Its load is over (#571): what it heard says nothing of the next one.
        if (over()) return;
        // Not done: its worker never started to hear of it. Tried again at the next launch.
        if (!done.ran) {
          console.warn(`Extension ${record.id} ${record.version}: install step not done: onInstalled (its worker never ran); tried again at the next launch`);
          return;
        }
        // Recorded once done, or once its worker ran and doesn't listen for onInstalled (some don't): one try per version then.
        this.recordFinished(record);
      },
      (error: unknown) => {
        ended();
        if (over()) return;
        console.warn(`Extension ${record.id} ${record.version}: install step failed; tried again at the next launch:`, error);
      },
    );
    // A moment past onInstalled's own wait (round 3 of #541): a worker that ran and doesn't listen is recorded then (its
    // `quiet`), and isn't said to be still waiting. Its wait is the deadline, or a little later when the rulesets went in
    // near it: then the Add waits that little longer too.
    const finished = settled.then(() => true);
    const waited = (async () => {
      let done = await within(finished, Math.max(0, deadline - Date.now()) + 100);
      if (done === undefined && toldBy > deadline) done = await within(finished, Math.max(0, toldBy - Date.now()) + 100);
      if (done === undefined && !over()) {
        // SF3: said, never silent. Its steps go on; done later in this session, the version is recorded then.
        const waiting = [...(rulesetsWaiting ? ['its rulesets'] : []), 'onInstalled'];
        console.warn(`Extension ${record.id} ${record.version}: still waiting for its worker (${waiting.join(', ')}) after ${WORKER_WAIT_MS / 1000} s; recorded if it answers before Chord quits`);
      }
    })();
    // An Add (#556): Added once its rulesets are on, or the wait is over. The rest goes on as above.
    await (untilRulesets ? Promise.race([rulesetsIn, waited]) : waited);
  }

  /**
   * A new version's rulesets, set before any of it runs (#686): exactly the ones its manifest enables are on, as Chrome does
   * and Electron doesn't. What to remember of it, or nothing if it has none. Those refused, or all if it doesn't finish, are
   * owed, and go on after the load: but for those the version before had and you'd turned off (`before`; null: not known, or
   * an Add).
   */
  private async presetRulesets(host: ExtensionHost, id: string, version: string, path: string, before: Before | null): Promise<InstalledExtension['rulesets']> {
    const folder = `${path}_rules`;
    // Set anew (added again, say): any still owed get this session's tries.
    this.rulesetsTried.delete(`${extensionKey(host.profileId, id)}@${version}`);
    let manifest: ManifestShape;
    try {
      manifest = readManifest(path);
    } catch {
      return undefined; // Its load says what's wrong with it.
    }
    if (!hasRulesets(manifest)) return undefined;
    const ids = rulesetIds(manifest);
    const enable = enabledRulesets(manifest);
    let refused: string[] | null = null;
    try {
      if (await writeRulesOnly(path, folder)) {
        refused = await host.presetRulesets(id, folder, { enable, others: ids.filter((r) => !enable.includes(r)), before: before?.on.filter((r) => ids.includes(r)) ?? [] });
      }
    } catch (error) {
      console.warn(`Extension ${id} ${version}: its rulesets couldn’t be set before it loaded:`, error);
    } finally {
      await this.removeFolder(folder);
    }
    return { version, owed: (refused ?? enable).filter((r) => !before || before.on.includes(r) || !before.has.includes(r)) };
  }

  /**
   * What's to do about a loaded extension's rulesets, or null (#686). A new version's were set before it loaded
   * (`presetRulesets`), and from then which are on is the extension's own. So only:
   * - **this version back, its update never in** (`restore`): exactly what it had on, and what it was still owed;
   * - **those still owed:** as it's added or updated, until `deadline`; then one try a launch;
   * - **an extension whose rulesets nobody remembers setting** (from before this): its manifest's go on if it has none on. An
   *   update may have turned them off, or they never went on; with any on, it has chosen.
   * Manifest V3 only (extension-page.ts).
   */
  private rulesetsStep(host: ExtensionHost, record: InstalledExtension, manifest: ManifestShape): ((deadline?: number) => Promise<boolean>) | null {
    if (!hasRulesets(manifest)) return null;
    const ids = rulesetIds(manifest);
    const set = (owed: string[]) => this.recordRulesets(record, { version: record.version, owed });
    const key = `${extensionKey(record.profileId, record.id)}@${record.version}`;
    const now = record.rulesets?.version === record.version ? record.rulesets : undefined;
    const restore = now?.restore && [...new Set([...now.restore, ...now.owed])];
    if (restore) {
      const others = ids.filter((id) => !restore.includes(id));
      return (deadline = Date.now() + WORKER_WAIT_MS) => host.setRulesets(record.id, { enable: restore.filter((id) => ids.includes(id)), others, how: 'exactly', deadline, set });
    }
    if (now) {
      // Still in its manifest: a folder loaded for development can have changed.
      const owed = now.owed.filter((id) => ids.includes(id));
      if (owed.length === 0 || this.rulesetsTried.has(key)) return null;
      this.rulesetsTried.add(key);
      return (deadline) => host.setRulesets(record.id, { enable: owed, how: 'add', ...(deadline === undefined ? {} : { deadline }), set });
    }
    const enable = enabledRulesets(manifest);
    if (enable.length === 0) return null;
    this.rulesetsTried.add(key);
    return (deadline = Date.now() + WORKER_WAIT_MS) => host.setRulesets(record.id, { enable, how: 'ifNone', deadline, set });
  }

  /** Extensions (by version) whose rulesets have been set or tried this session: what's refused waits for the next launch. */
  private readonly rulesetsTried = new Set<string>();

  /** Test-only (CHORD_E2E_HOOKS): its rulesets turned on again, as a refused one's later try does, with its worker long since up. */
  turnOnForTests(profileId: string, id: string, rulesets: readonly string[]): Promise<boolean> {
    return this.host(profileId, false)!.setRulesets(id, { enable: rulesets, how: 'add', set: () => undefined });
  }

  /** What's known of its rulesets, remembered at once, unless it's another version by now. */
  private recordRulesets(record: InstalledExtension, rulesets: InstalledExtension['rulesets']): void {
    const current = this.deps.state().extensions[extensionKey(record.profileId, record.id)];
    if (current?.version === record.version) this.deps.dispatch({ t: 'extension.record', extension: { ...current, rulesets } });
  }

  /** The version's install step done: remembered, unless it changed or went meanwhile. */
  private recordFinished(record: InstalledExtension): void {
    const current = this.deps.state().extensions[extensionKey(record.profileId, record.id)];
    if (current && current.version === record.version && current.notifiedVersion !== record.version) {
      this.deps.dispatch({ t: 'extension.record', extension: { ...current, notifiedVersion: record.version } });
    }
  }

  /**
   * Install steps still waiting, by extension and version (SF2): their late answer is recorded, and none starts twice for
   * one load. Each says whether its load is over (#571).
   */
  private readonly finishing = new Map<string, () => boolean>();

  /**
   * Ask the Web Store about every store extension and update the ones that are behind. Resolves with how many were updated.
   * One check at a time: a check asked for while one runs (the timer's, or
   * Settings' Check for updates) joins it and gets its result, rather than
   * starting another. A Settings click during a check doesn't ask the store
   * again; that's accepted, as the running check just asked.
   */
  checkForUpdates(): Promise<number> {
    this.updateCheck ??= this.runUpdateCheck().finally(() => {
      this.updateCheck = null;
    });
    return this.updateCheck;
  }

  private async runUpdateCheck(): Promise<number> {
    const store = Object.values(this.deps.state().extensions).filter((e) => e.source === 'store');
    if (store.length === 0) return 0;
    let says;
    try {
      says = await this.storeSays(store);
    } catch (error) {
      console.error('Extension update check failed:', error);
      return 0;
    }
    let updated = 0;
    for (const e of store) {
      const info = says.get(`${e.id}@${e.version}`);
      if (!newerThan(e, info)) {
        this.dropHeld(e, info?.status);
        continue;
      }
      const key = extensionKey(e.profileId, e.id);
      // It waits for you (by now: your yes to another may have got this one meanwhile): not downloaded again. Another version is, since it
      // can ask for something else, or for nothing.
      if (waitingUpdate(this.deps.state().extensions[key]?.access)?.version === info.version) continue;
      // Removed (or changed) since the check began, being installed again, or an earlier update of it still running: skip it.
      if (!this.stillCurrent(e) || this.updating.has(key)) continue;
      try {
        if ((await this.getUpdate(e, info, null)) === 'in') updated++;
      } catch (error) {
        console.error(`Updating ${e.name} failed:`, error);
      }
    }
    if (updated > 0) {
      this.sync();
      this.deps.changed();
    }
    this.held.tell();
    return updated;
  }

  /**
   * What the store says of each, by `id@version`. One extension can be in two profiles at two versions, and an answer names the extension alone:
   * so no request asks of one twice, and each answer is for the version it was asked with.
   */
  private async storeSays(store: readonly InstalledExtension[]): Promise<Map<string, UpdateInfo>> {
    const requests: Map<string, string>[] = [];
    for (const { id, version } of store) {
      if (requests.some((asks) => asks.get(id) === version)) continue;
      const free = requests.find((asks) => !asks.has(id));
      if (free) free.set(id, version);
      else requests.push(new Map([[id, version]]));
    }
    const says = new Map<string, UpdateInfo>();
    for (const asks of requests) for (const info of await this.deps.webStore.check([...asks].map(([id, version]) => ({ id, version })))) says.set(`${info.id}@${asks.get(info.id)}`, info);
    return says;
  }

  /** Download an update and put it in, if it asks for nothing beyond what was agreed to and `allowed`. */
  private async getUpdate(e: InstalledExtension, info: UpdateInfo & { version: string }, allowed: ExtensionAccess | null): Promise<UpdateOutcome> {
    const key = extensionKey(e.profileId, e.id);
    const task = this.deps.webStore.download(info).then((crx) => this.updateFromStore(e, info.version, crx, info.sha256, allowed));
    // Tracked until it really settles, even past its deadline, so nothing else unpacks into its folder meanwhile.
    this.updating.set(key, task);
    const over = () => {
      this.updating.delete(key);
      // Removed while it was being updated, then Undo: reconcile left it to this, which is over.
      this.reconcile();
    };
    void task.then(over, over);
    const done = await within(task, this.deps.updateDeadlineMs ?? UPDATE_DEADLINE_MS);
    if (done === undefined) throw new Error(TOO_LONG);
    return done;
  }

  /**
   * You said yes to a held update, and to `allowed`: what its card showed. The store's newest, which can be another by now. The yes is for the
   * version you had then: once any other is in, by a check that was getting it, it's over, whatever that one asked for.
   */
  private async updateHeld(e: InstalledExtension, allowed: ExtensionAccess): Promise<UpdateOutcome> {
    const key = extensionKey(e.profileId, e.id);
    let info: UpdateInfo | undefined;
    let problem: unknown;
    // A check may be getting another version of it, or begin to as the store is asked: what that leaves is what there is.
    do {
      const other = this.updating.get(key);
      if (other && (await within(other.catch(() => null), this.deps.updateDeadlineMs ?? UPDATE_DEADLINE_MS)) === undefined) throw new Error(TOO_LONG);
      // Another is in, or it's gone: the store has nothing to say to that.
      if (!this.stillCurrent(e)) break;
      problem = undefined;
      [info] = await this.deps.webStore.check([{ id: e.id, version: e.version }]).catch((error: unknown) => {
        problem = error;
        return [];
      });
    } while (this.updating.has(key));
    const now = this.deps.state().extensions[key];
    if (!now) return 'gone';
    if (!this.stillCurrent(e)) return 'in';
    if (problem) throw problem;
    if (!newerThan(now, info)) {
      this.dropHeld(now, info?.status);
      throw new Error(storeSaid(info?.status));
    }
    const came = await this.getUpdate(now, info, allowed);
    if (came === 'in') {
      this.sync();
      this.deps.changed();
    }
    return came;
  }

  /** Is `e` still the installed record, as it was when its update began? Removing it, or a newer version, changes that. */
  private stillCurrent(e: InstalledExtension): boolean {
    const now = this.deps.state().extensions[extensionKey(e.profileId, e.id)];
    return now !== undefined && now.version === e.version && now.path === e.path;
  }

  /** Update one extension. */
  private async updateFromStore(e: InstalledExtension, version: string, crx: Buffer, sha256: string | null, allowed: ExtensionAccess | null = null): Promise<UpdateOutcome> {
    // Its card that asks for more is up, or it's being given what you said yes to: not now (asking.ts).
    if (this.asks.holds(e.profileId, e.id)) return 'later';
    const path = await this.unpackFromStore(e.profileId, e.id, version, crx, sha256);
    const came = await this.turns.run(extensionKey(e.profileId, e.id), () => this.putUpdateIn(e, version, path, allowed));
    if (typeof came === 'string') return came;
    await this.finishInstall(came);
    return 'in';
  }

  /** An update's turn, its new version unpacked at `path`: the old one out, the new one in, and its record. Or why it isn't: `gone` is removed partway, `held` waits for you (it asks for more), and `later` waits for the next check. */
  private async putUpdateIn(e: InstalledExtension, version: string, path: string, allowed: ExtensionAccess | null = null): Promise<InstalledExtension | Exclude<UpdateOutcome, 'in'>> {
    const host = this.host(e.profileId, true)!;
    // The session's proxy first (#468), then the old version out: it isn't off for the whole wait (#471 r1, Fable's N2).
    const waiting = host.ready();
    if (waiting) await waiting;
    if (!this.stillCurrent(e)) {
      await this.removeFolder(path);
      return 'gone';
    }
    // Before anything's touched, and with no wait since: what it asks for, against what you've agreed to as it is now (#591).
    const unpacked = manifestFile(path);
    const asks = requiredAccess(unpacked);
    const asked = this.deps.state().extensions[extensionKey(e.profileId, e.id)]!;
    const access = asked.access ?? agreedTo(NONE);
    const held = heldUpdate(access, version, asks, allowed, Date.now());
    if (held) {
      this.deps.dispatch({ t: 'extension.record', extension: { ...asked, access: { ...access, held } } });
      await this.removeFolder(path);
      return 'held';
    }
    // What you gave it, as far as the new version lists it: in its folder before its stand-in is made from that. Less is put right at its next load.
    const given = stillGiven(unpacked, access.given ?? NOT_GIVEN);
    await putGiven(path, given);
    if (!this.stillCurrent(e)) {
      await this.removeFolder(path);
      return 'gone';
    }
    // Removed during the download, then Undo: not loaded, and what it has on can only be asked of it loaded (#690 r3, S2). If
    // it won't load, it's updated all the same.
    let loadedHere = false;
    if (!host.get(e.id) && folderHasRulesets(e.path)) {
      // The record as it is now, not as the update began: what was taken back meanwhile isn't put back (#855 r1, S1).
      loadedHere = await this.loadRecorded(host, this.deps.state().extensions[extensionKey(e.profileId, e.id)]!).then(
        () => true,
        () => false,
      );
      if (!this.stillCurrent(e)) {
        host.unload(e.id);
        await this.removeFolder(path);
        return 'gone';
      }
    }
    const old = host.get(e.id)?.manifest as ManifestShape | undefined;
    let before: Before | null = null;
    if (hasRulesets(old)) {
      // As the record is now, not as the update began: its own step may be turning on what's owed, or putting back what it
      // had (#690 r3, N1). If that changes while it's asked, the answer may be from before: asked again.
      const recorded = () => this.deps.state().extensions[extensionKey(e.profileId, e.id)]?.rulesets;
      let was: InstalledExtension['rulesets'];
      let on: string[] | null;
      do {
        was = recorded();
        on = await host.enabledRulesets(e.id);
        if (!this.stillCurrent(e)) {
          await this.removeFolder(path);
          return 'gone';
        }
      } while (JSON.stringify(recorded()) !== JSON.stringify(was));
      if (!on && (was?.unasked ?? 0) < UNASKED_MAX) {
        // What it has on is the person's, and can't be put back unknown: this update waits for the next check. Not for good.
        this.recordRulesets(e, { version: '', owed: [], ...was, unasked: (was?.unasked ?? 0) + 1 });
        await this.removeFolder(path);
        // Loaded here, so its install step is this load's, as after any Undo (#571).
        const now = this.deps.state().extensions[extensionKey(e.profileId, e.id)];
        if (loadedHere && now) void this.finishInstall(now);
        return 'later';
      }
      const own = was?.version === e.version ? was : undefined;
      // Still to be put back from an update cut short: that's what it had, not what's on now. None on, in one whose rulesets
      // nobody remembers setting (from before #686), isn't a choice.
      const had = own?.restore ?? (on && (on.length > 0 || own) ? on : null);
      const owed = own?.owed ?? [];
      if (had) before = { on: had, has: rulesetIds(old).filter((r) => !owed.includes(r)) };
      // Written before anything changes: the new version's are set by the extension's ID, over this one's.
      this.recordRulesets(e, had ? { version: e.version, owed, restore: had } : undefined);
    }
    host.unload(e.id);
    let rulesets: InstalledExtension['rulesets'];
    try {
      rulesets = await this.presetRulesets(host, e.id, version, path, before);
      // Removed meanwhile: its worker never starts.
      if (!this.stillCurrent(e)) {
        await this.removeFolder(path);
        return 'gone';
      }
      await this.loadFrom(host, path, e.id);
    } catch (error) {
      // Back to the version that worked, with exactly what it had on (`restore`).
      await this.removeFolder(path);
      if (this.stillCurrent(e)) {
        // As it's recorded now: a take-back during the update's waits stays taken back (#855 r1, S1).
        await this.loadRecorded(host, this.deps.state().extensions[extensionKey(e.profileId, e.id)]!).catch(() => undefined);
        const back = this.deps.state().extensions[extensionKey(e.profileId, e.id)];
        if (back) void this.finishInstall(back);
        // Removed as it came back.
        else host.unload(e.id);
      }
      throw error;
    }
    if (!this.stillCurrent(e)) {
      // Removed while the new version loaded: it doesn't stay loaded.
      host.unload(e.id);
      await this.removeFolder(path);
      return 'gone';
    }
    // From the record as it is now, not as the update began: its button may have been pinned or unpinned meanwhile, or the old
    // version heard that it was installed.
    const current = this.deps.state().extensions[extensionKey(e.profileId, e.id)]!;
    // What you gave it too: another turn can have changed that, once this one took too long to be waited for (queue.ts). Then it's loaded once more, with that.
    const givenNow = stillGiven(unpacked, current.access?.given ?? NOT_GIVEN);
    const record: InstalledExtension = { ...current, version, path, rulesets, access: agreedNow(current.access, asks, givenNow), updatedAt: Date.now() };
    this.deps.dispatch({ t: 'extension.record', extension: record });
    if (JSON.stringify(givenNow) !== JSON.stringify(given)) await this.loadAgain(host, extensionKey(e.profileId, e.id), 'with what it’s given now');
    // The old version's folder, unless another extension uses it too (a twin's, #319), and only once the new record is on the disk: Chord
    // killed before that starts with the old one. If it can't be written now, the folder goes as Chord starts, as any that nothing uses.
    if (!samePath(e.path, path) && (await this.deps.saved()) && this.usedBy(e.path, extensionKey(e.profileId, e.id)) === null) await this.removeFolder(e.path);
    return record;
  }

  /**
   * Take an extension out of a profile, with Undo (undo, not confirmation).
   * Its folder stays until the next launch, so Undo can load it again;
   * unpacked folders are never deleted.
   */
  remove(profileId: string, id: string, windowId?: WindowId): void {
    this.forgetUnsaved(extensionKey(profileId, id));
    this.untold.delete(extensionKey(profileId, id));
    // Its toast's Reload is for a tab its scripts ran in: they don't now.
    this.reloads.delete(extensionKey(profileId, id));
    const record = this.deps.state().extensions[extensionKey(profileId, id)];
    for (const [w, popup] of this.popups) {
      if (popup.extensionId === id) {
        popup.close();
        this.popups.delete(w);
      }
    }
    this.closeWindowsOf(profileId, id);
    this.host(profileId, false)?.unload(id);
    this.dontWaitFor(extensionKey(profileId, id));
    this.deps.dispatch({ t: 'extension.forget', profileId, id });
    if (record && windowId) this.deps.toast(windowId, `Removed ${record.name}`, { label: 'Undo', command: { t: 'extension.restore', profileId, id } });
    this.sync();
    this.deps.changed();
  }

  /**
   * Bring the engine in line with state after a change: an extension that's
   * installed again (Undo) loads. One that won't load isn't retried.
   */
  reconcile(): void {
    // Launch is loading everything from where it ends up: it loads each once (Neon's B1 on #334).
    if (this.starting) return;
    for (const e of Object.values(this.deps.state().extensions)) {
      const key = extensionKey(e.profileId, e.id);
      if (this.unloadable.has(key) || this.comingBack.has(key) || this.loading.has(key) || this.updating.has(key)) continue;
      if (this.host(e.profileId, true)!.get(e.id)) continue;
      this.loading.add(key);
      void this.turns.run(key, () => this.loadInstalled(key)).finally(() => {
        this.loading.delete(key);
        this.sync();
        this.deps.changed();
      });
    }
  }

  /** A turn that loads what's installed, if it's still to be loaded by then. Never fails: one that won't load isn't tried again. */
  private async loadInstalled(key: string): Promise<void> {
    const e = this.deps.state().extensions[key];
    if (!e) return;
    const host = this.host(e.profileId, true)!;
    if (host.get(e.id) && (host.loadedFrom(e.id) ?? e.path) === e.path) return;
    try {
      // Another version than the one installed: it loaded itself again from the folder before.
      if (host.get(e.id)) host.unload(e.id);
      await this.loadRecorded(host, e);
      // Removed while it waited for its session's proxy (#468; Undo, then Remove): it doesn't stay loaded (#471 r1).
      const now = this.deps.state().extensions[key];
      if (!now) return host.unload(e.id);
      // Removed before its install step was done, then Undo: this load does its own (#571).
      void this.finishInstall(now);
    } catch (error) {
      this.unloadable.add(key);
      console.error(`Extension ${e.name} (${e.id}) didn't load:`, error);
    }
  }

  /**
   * An extension's turns are all over, or it came in or stayed out by itself: what's loaded is what's installed, or it's made so.
   * Only a Remove during a turn, or the extension loading itself again, can have made it otherwise. Any turn still under way is
   * settled after in its turn.
   */
  private settle(key: string): void {
    if (this.starting) return void this.settleAfterStart.push(key);
    const e = this.deps.state().extensions[key];
    const profileId = e?.profileId ?? key.slice(0, key.lastIndexOf(':'));
    const id = e?.id ?? key.slice(key.lastIndexOf(':') + 1);
    const host = this.host(profileId, false);
    if (!host) return;
    if (!e) {
      if (host.get(id)) host.unload(id);
      return;
    }
    const from = host.loadedFrom(id);
    if (from !== null && from !== e.path)
      void this.turns.run(key, () => this.loadInstalled(key)).finally(() => {
        this.sync();
        this.deps.changed();
      });
    else this.reconcile();
  }

  /** It went out, or came in, by itself (`chrome.runtime.reload()`). */
  private loadedItself(profileId: string, id: string, what: 'loaded' | 'unloaded'): void {
    const key = extensionKey(profileId, id);
    if (what === 'unloaded') {
      // It's on its way in again. If it isn't (its folder went with an update), it's loaded from where it is now.
      this.dontWaitFor(key);
      const look = setTimeout(() => {
        this.comingBack.delete(key);
        this.settle(key);
      }, RELOAD_MS);
      look.unref?.();
      this.comingBack.set(key, look);
      return;
    }
    this.dontWaitFor(key);
    const e = this.deps.state().extensions[key];
    const host = this.host(profileId, false);
    // It went before its session's proxy failed or its route changed, or before something was taken back from it. Or Chord had loaded it meanwhile: what
    // came is from before that.
    if (e && host?.isAgain(id)) {
      void this.turns.run(key, () => this.loadAgain(host, key, 'as it came back')).finally(() => {
        this.sync();
        this.deps.changed();
      });
      return;
    }
    if (host) void this.tellOnceUp(host, key, id);
    // An install step its going cut short is this load's to do (#571).
    if (e) void this.finishInstall(e);
    this.settle(key);
    this.sync();
    this.deps.changed();
  }

  /** It's in again, it's been removed, or it went once more: what it was to come back from is over. */
  private dontWaitFor(key: string): void {
    clearTimeout(this.comingBack.get(key));
    this.comingBack.delete(key);
  }

  /** The installed extension whose folder `path` is (compared without case, #319), other than `except`'s; null if none. */
  private usedBy(path: string, except?: string): InstalledExtension | null {
    const state = this.deps.state();
    // One removed but still to Undo counts too: its folder is what Undo loads (Neon's SF3 on #334).
    for (const e of [...Object.values(state.extensions), ...(state.removedExtensions ?? [])]) if (extensionKey(e.profileId, e.id) !== except && sameFolder(e.path, path)) return e;
    return null;
  }

  /**
   * Store extensions sharing one version folder (the same extension and version in two profiles whose ids differ only
   * in case, installed before #319): the first keeps it, each other gets a copy of its own and its record moves there.
   * A copy that fails leaves it shared, as before; nothing removes a folder another extension uses, so it stays safe.
   */
  private async splitShared(): Promise<void> {
    const seen: InstalledExtension[] = [];
    for (const e of Object.values(this.deps.state().extensions).sort((a, b) => (extensionKey(a.profileId, a.id) < extensionKey(b.profileId, b.id) ? -1 : 1))) {
      // The same folder however its record spells the root (a junction, a moved User Data): Neon and Opus, round 2.
      const keeper = e.source === 'store' ? seen.find((s) => sameFolder(s.path, e.path)) : undefined;
      if (!keeper) {
        seen.push(e);
        continue;
      }
      const to = extensionFolder(this.deps.root, e.profileId, e.id, e.version, (p) => this.usedBy(p) !== null);
      try {
        // From its own folder if it's on disk (where case counts, each twin has its own), else from the keeper's (where
        // case is ignored, the same folder): Neon's SF1 on #334.
        const from = existsSync(join(e.path, 'manifest.json')) ? e.path : keeper.path;
        // Before any extension loads, once per twin and launch: how long it took, for a launch that's slow (Opus's nit).
        const started = Date.now();
        await cp(from, to, { recursive: true, errorOnExist: true, force: false });
        console.info(`Gave ${e.name} (${e.id}) in ${e.profileId} a folder of its own (#319): ${Date.now() - started} ms`);
        this.deps.dispatch({ t: 'extension.record', extension: { ...e, path: to } });
      } catch (error) {
        await this.removeFolder(to);
        console.error(`Giving ${e.name} (${e.id}) its own folder failed; it shares one this launch:`, error);
      }
    }
  }

  /** Web Store folders no installed extension uses (removed last session, or left by an update): deleted at launch. */
  private async removeOrphanFolders(): Promise<void> {
    // A folder is in use when a record names its profile, id and version folders (the last three parts of its path),
    // compared without case (#319): so a record that spells the root otherwise (User Data moved or restored elsewhere,
    // or reached through a junction or a symlink) still keeps its folder (Opus's round 1 on #334). Removed ones whose
    // Undo is open keep theirs too.
    const state = this.deps.state();
    const used = new Set([...Object.values(state.extensions), ...(state.removedExtensions ?? [])].map((e) => folderKey(e.path)));
    const dirs = async (dir: string) => {
      try {
        return (await readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => join(dir, d.name));
      } catch {
        return []; // No extensions folder yet.
      }
    };
    for (const profileDir of await dirs(this.deps.root)) {
      for (const idDir of await dirs(profileDir)) {
        for (const versionDir of await dirs(idDir)) if (!used.has(folderKey(versionDir))) await this.removeFolder(versionDir);
        if ((await readdir(idDir).catch(() => ['?'])).length === 0) await this.removeFolder(idDir);
      }
    }
  }

  /**
   * Delete a folder, but only inside Chord's own extensions folder. Never
   * throws: what can't go now (a file Windows holds open) goes at the next
   * launch, and the error that led here is the one worth reporting.
   */
  private async removeFolder(path: string): Promise<void> {
    const rel = relative(resolve(this.deps.root), resolve(path));
    // Never outside Chord's extensions folder: nor on another drive (Windows gives an absolute `relative`: Neon's N3).
    if (!rel || rel.startsWith('..') || isAbsolute(rel) || resolve(path) === resolve(this.deps.root)) return;
    await rm(path, { recursive: true, force: true, maxRetries: 3 }).catch((error: unknown) => console.error(`Removing ${path} failed:`, error));
  }
}
