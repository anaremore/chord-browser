/**
 * Site permissions (ARCHITECTURE.md §9): sensitive requests prompt in the
 * window's popover and the answer is remembered per site; harmless ones are
 * allowed; everything else is denied. A prompt only shows for the tab you're
 * looking at, and a tab's pending prompts are denied if it navigates away or
 * closes. A private window asks the same way, but its answers last only
 * while it's open, and it never sees the ones you saved. In presenting mode
 * websites' notifications are refused, without asking: their permission
 * check is the only place Chord can stop them. An outside agent's tab (S18)
 * gets only the harmless ones: no prompt, no answer you saved, no screen.
 */
import type { Command, NodeId, PermissionDecision, SitePermission, SitePermissions, State } from '@chord/core';
import { noteUserTab, userTabCatching } from './control/user-watch';
import { pageGoing } from './control/leased-close';
import { grantThroughPicker, type Asker } from './display-capture';
import type { PermissionPrompt } from '@chord/ipc';
import type { Session, WebContents } from 'electron';

/**
 * Allowed without asking: they can't see or hear anything about you. Fullscreen only after your click or key (the page
 * can't take it otherwise): `automatic-fullscreen`, fullscreen with no gesture, is refused, as in Chrome, where only an
 * admin's policy grants it; a page could take the whole screen at any moment and draw a fake browser or prompt (#637).
 * Not `storage-access` either: a frame from another site would get its own cookies there (who you are on that site)
 * with no word of yours, where Chrome asks; refused, quietly, and a site that asks for it already copes with a no (#640).
 */
const HARMLESS = new Set(['fullscreen', 'pointerLock', 'clipboard-sanitized-write', 'persistent-storage']);
/**
 * Let through here because Chord asks elsewhere: sharing the screen goes on
 * to Chord's own picker (screen-share.ts), where nothing is shared until you
 * choose what. Only the picker's request: a grant it doesn't hear of (a
 * desktop source asked for another way) stops the page (display-capture.ts).
 */
const ASKED_ELSEWHERE = new Set(['display-capture']);
/** The clipboard's permissions: refused while the assistant's click sets things off in a tab of yours (S18 M2e-2b). */
const CLIPBOARD = new Set(['clipboard-sanitized-write', 'clipboard-read']);
/**
 * #624 (Fable's review): what a page asks for that the assistant's click would let it have with no word of yours, while
 * that click is setting things off in a tab of yours: refused and said. Any fullscreen (with the click's gesture or
 * none), the pointer locked, the screen shared (Chord's picker would come up for something you didn't ask for).
 */
const NOT_WHILE_ACTING: ReadonlyMap<string, string> = new Map([
  // Fullscreen the assistant's own click set off (its activation: Opus's S1 on #634), and fullscreen with none.
  ['fullscreen', 'go fullscreen'],
  ['automatic-fullscreen', 'go fullscreen'],
  ['pointerLock', 'lock the pointer'],
  ['display-capture', 'share your screen'],
  ['window-management', 'manage windows across your screens'],
]);

/** What a Chromium permission request asks Chord's user for. Null means deny without asking. */
function sitePermissionsFor(permission: string, mediaTypes: readonly string[] = []): SitePermission[] | null {
  switch (permission) {
    case 'media': {
      const wanted: SitePermission[] = [];
      if (mediaTypes.length === 0 || mediaTypes.includes('video')) wanted.push('camera');
      if (mediaTypes.length === 0 || mediaTypes.includes('audio')) wanted.push('microphone');
      return wanted;
    }
    case 'geolocation':
    case 'geolocation-approximate':
      return ['location'];
    case 'notifications':
      return ['notifications'];
    case 'clipboard-read':
      return ['clipboard-read'];
    case 'window-management':
      return ['window-management'];
    default:
      return null;
  }
}

/** The remembered answer for all of `wanted`: allow only if every one is allowed; block if any is blocked. */
function rememberedDecision(sites: SitePermissions, origin: string, wanted: readonly SitePermission[]): PermissionDecision | null {
  const site = sites[origin];
  if (!site) return null;
  if (wanted.some((p) => site[p] === 'block')) return 'block';
  return wanted.every((p) => site[p] === 'allow') ? 'allow' : null;
}

function originOf(url: string | undefined): string | null {
  try {
    const origin = url ? new URL(url).origin : 'null';
    return origin === 'null' ? null : origin;
  } catch {
    return null;
  }
}

interface Pending extends PermissionPrompt {
  nodeId: NodeId;
  origin: string;
  /** A private window's profile: its answers are kept for the window's life only. */
  scope: string | null;
  answer(granted: boolean): void;
}

export interface PermissionDeps {
  state(): State;
  dispatch(command: Command): void;
  /** The tab a WebContents belongs to (popups and Chord's own UI have none, so they're denied). */
  nodeFor(contents: WebContents): NodeId | undefined;
  /** Something about the prompts changed: refresh every window's popover. */
  onChange(): void;
  /** The page was asked whether it may be left, which counted as a click of yours there, and you haven't been there since (#144): no fullscreen by it. */
  noFullscreen?(contents: WebContents): boolean;
  /** An outside agent's tab (S18): it never asks, and never gets what you allowed a site. */
  agentTab?(nodeId: NodeId): boolean;
  /** A page asked to open another program: refused already (app-links/broker.ts asks the person). */
  programAsked?(contents: WebContents, url: string): void;
}

const CAPTURE: readonly SitePermission[] = ['camera', 'microphone'];

export class PermissionBroker {
  private deps: PermissionDeps | null = null;
  private readonly pending: Pending[] = [];
  private nextId = 1;
  /**
   * Tabs whose page was given the camera or microphone. Electron can't say
   * whether a page is still using them, so this holds until the page goes;
   * such tabs are never slept or archived (ARCHITECTURE.md §9).
   */
  private readonly capturing = new Set<NodeId>();
  /** Private windows' answers, by their profile; forgotten when the window closes. */
  private readonly privateAnswers = new Map<string, SitePermissions>();
  /** Each attached session's private-window scope, or null for saved answers. */
  private readonly scopes = new WeakMap<Session, string | null>();

  /** Called once Browser exists; sessions can be attached before that. */
  connect(deps: PermissionDeps): void {
    this.deps = deps;
  }

  /** `scope`: a private window's profile, whose answers stay in memory and apart from your saved ones. */
  attach(ses: Session, scope: string | null = null): void {
    this.scopes.set(ses, scope);
    ses.setPermissionRequestHandler((contents, permission, callback, details) => {
      // #939: a page Chord is closing is given nothing.
      if (contents && pageGoing(contents)) return callback(false);
      // The clipboard, while the assistant's click is setting things off in a tab of yours (S18 M2e-2b, A6): no.
      if (CLIPBOARD.has(permission) && contents && userTabCatching(contents)) {
        noteUserTab(contents, 'clipboard', permission);
        return callback(false);
      }
      const notNow = NOT_WHILE_ACTING.get(permission);
      if (notNow && contents && userTabCatching(contents)) {
        noteUserTab(contents, 'asked', notNow);
        return callback(false);
      }
      // Another program (mailto:, an app's link), while the assistant's click is setting things off: never asked, and said
      // in the chat (Neon's S4 on #150).
      if (permission === 'openExternal' && contents && userTabCatching(contents)) {
        // Whole (to 4096): the note judges it by its site, then cuts it (#374, Neon's SF1).
        noteUserTab(contents, 'external', String((details as { externalURL?: string }).externalURL ?? '').slice(0, 4096));
        return callback(false);
      }
      // Always no, at once, whatever comes of it (#712): the person is asked by Chord's own card, and Chord opens the link.
      if (permission === 'openExternal') {
        callback(false);
        if (contents) this.deps?.programAsked?.(contents, String((details as { externalURL?: string }).externalURL ?? ''));
        return;
      }
      if (permission === 'fullscreen' && contents && this.deps?.noFullscreen?.(contents)) return callback(false);
      if (HARMLESS.has(permission)) return callback(true);
      if (this.isAgent(contents)) return callback(false);
      if (ASKED_ELSEWHERE.has(permission)) return grantThroughPicker(contents, callback, details as Asker);
      const mediaTypes = 'mediaTypes' in details ? (details.mediaTypes ?? []) : [];
      const wanted = sitePermissionsFor(permission, mediaTypes);
      const origin = originOf('requestingUrl' in details ? details.requestingUrl : undefined);
      const nodeId = this.deps?.nodeFor(contents);
      if (!wanted || !origin || !this.deps || this.quiet(wanted)) return callback(false);
      const remembered = rememberedDecision(this.answers(scope), origin, wanted);
      if (remembered) {
        if (remembered === 'allow' && nodeId) this.granted(nodeId, wanted);
        return callback(remembered === 'allow');
      }
      if (!nodeId) return callback(false);
      this.pending.push({ id: this.nextId++, nodeId, origin, scope, host: new URL(origin).host, permissions: wanted, answer: callback });
      this.deps.onChange();
    });
    ses.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => {
      if (contents && pageGoing(contents)) return false;
      if (CLIPBOARD.has(permission) && contents && userTabCatching(contents)) return false;
      if (NOT_WHILE_ACTING.has(permission) && contents && userTabCatching(contents)) return false;
      if (permission === 'fullscreen' && contents && this.deps?.noFullscreen?.(contents)) return false;
      if (HARMLESS.has(permission)) return true;
      // No page (a service worker's check) can't be tied to a tab, agent's or not: it gets the site's saved answer, as before.
      if (contents && this.isAgent(contents)) return false;
      if (ASKED_ELSEWHERE.has(permission)) return true;
      const mediaTypes = details.mediaType && details.mediaType !== 'unknown' ? [details.mediaType] : [];
      const wanted = sitePermissionsFor(permission, mediaTypes);
      const origin = originOf(requestingOrigin);
      return Boolean(wanted && origin && this.deps && !this.quiet(wanted) && rememberedDecision(this.answers(scope), origin, wanted) === 'allow');
    });
  }

  /** Whether the page is an outside agent's tab's. */
  private isAgent(contents: WebContents): boolean {
    const nodeId = this.deps?.nodeFor(contents);
    return Boolean(nodeId && this.deps?.agentTab?.(nodeId));
  }

  /** Presenting mode: notifications are refused (pages see "denied" while it's on), and nothing is remembered. */
  private quiet(wanted: readonly SitePermission[]): boolean {
    return wanted.includes('notifications') && Boolean(this.deps?.state().presenting);
  }

  /** The answers that apply: your saved ones, or a private window's own. */
  private answers(scope: string | null): SitePermissions {
    if (scope) return this.privateAnswers.get(scope) ?? {};
    return this.deps?.state().sitePermissions ?? {};
  }

  /** A private window closed: its answers go with it. */
  forgetScope(scope: string): void {
    this.privateAnswers.delete(scope);
  }

  /** The prompt to show for a tab, oldest first. */
  promptFor(nodeId: NodeId | null): PermissionPrompt | null {
    const next = nodeId ? this.pending.find((p) => p.nodeId === nodeId) : undefined;
    return next ? { id: next.id, host: next.host, permissions: next.permissions } : null;
  }

  /** Allow or block (remembered for the site), or dismiss (denied this time only). */
  respond(id: number, decision: PermissionDecision | 'dismiss'): void {
    const index = this.pending.findIndex((p) => p.id === id);
    if (index < 0) return;
    const [prompt] = this.pending.splice(index, 1);
    if (decision !== 'dismiss' && prompt!.scope) {
      // A private window's answer lasts while it's open, and is never saved.
      const sites = this.privateAnswers.get(prompt!.scope) ?? {};
      const site = (sites[prompt!.origin] ??= {});
      for (const permission of prompt!.permissions) site[permission] = decision;
      this.privateAnswers.set(prompt!.scope, sites);
    } else if (decision !== 'dismiss') {
      this.deps?.dispatch({ t: 'permission.set', origin: prompt!.origin, permissions: prompt!.permissions, decision });
    }
    if (decision === 'allow') this.granted(prompt!.nodeId, prompt!.permissions);
    prompt!.answer(decision === 'allow');
    // Other requests from the same site for the same things are answered too.
    for (const other of this.pending.filter((p) => p.origin === prompt!.origin && p.scope === prompt!.scope && this.deps)) {
      const remembered = rememberedDecision(this.answers(other.scope), other.origin, other.permissions);
      if (remembered) {
        this.pending.splice(this.pending.indexOf(other), 1);
        if (remembered === 'allow') this.granted(other.nodeId, other.permissions);
        other.answer(remembered === 'allow');
      }
    }
    this.deps?.onChange();
  }

  /** Whether the tab's page was given the camera or microphone. */
  isCapturing(nodeId: NodeId): boolean {
    return this.capturing.has(nodeId);
  }

  /** Whether `contents`'s current origin has a remembered 'allow' for `permission` in its session scope. */
  isAllowed(contents: WebContents, permission: SitePermission): boolean {
    if (contents.isDestroyed() || pageGoing(contents) || this.isAgent(contents) || userTabCatching(contents)) return false;
    const origin = originOf(contents.getURL());
    if (!origin || !this.deps || !this.scopes.has(contents.session)) return false;
    const scope = this.scopes.get(contents.session) ?? null;
    return rememberedDecision(this.answers(scope), origin, [permission]) === 'allow';
  }

  /** The session scope for `contents`: private profile id, null for saved answers, or undefined if not attached. */
  scopeOf(contents: WebContents): string | null | undefined {
    if (contents.isDestroyed() || !this.scopes.has(contents.session)) return undefined;
    return this.scopes.get(contents.session) ?? null;
  }

  /** Saved (or private-window) permission decisions for an http(s) URL in `scope`. */
  decisionsFor(scope: string | null, url: string): { origin: string; host: string; decisions: Partial<Record<SitePermission, PermissionDecision>> } | null {
    if (!/^https?:/i.test(url)) return null;
    const origin = originOf(url);
    if (!origin) return null;
    return { origin, host: new URL(origin).host, decisions: { ...(this.answers(scope)[origin] ?? {}) } };
  }

  /** Set or clear one permission for `origin` in `scope`, resolving any matching pending prompts. */
  setDecision(scope: string | null, origin: string, permission: SitePermission, decision: PermissionDecision | null): void {
    if (!this.deps) return;
    if (scope) {
      const sites = this.privateAnswers.get(scope) ?? {};
      const site = { ...(sites[origin] ?? {}) };
      if (decision) site[permission] = decision;
      else delete site[permission];
      if (Object.keys(site).length > 0) sites[origin] = site;
      else delete sites[origin];
      this.privateAnswers.set(scope, sites);
    } else {
      this.deps.dispatch({ t: 'permission.set', origin, permissions: [permission], decision });
    }
    if (decision) {
      for (const other of this.pending.filter((p) => p.origin === origin && p.scope === scope)) {
        const remembered = rememberedDecision(this.answers(other.scope), other.origin, other.permissions);
        if (remembered) {
          this.pending.splice(this.pending.indexOf(other), 1);
          if (remembered === 'allow') this.granted(other.nodeId, other.permissions);
          other.answer(remembered === 'allow');
        }
      }
    }
    this.deps.onChange();
  }

  private granted(nodeId: NodeId, permissions: readonly SitePermission[]): void {
    if (permissions.some((p) => CAPTURE.includes(p))) this.capturing.add(nodeId);
  }

  /** A tab navigated away or closed: whatever it asked for is denied, and whatever it was given ends. */
  forgetTab(nodeId: NodeId): void {
    this.capturing.delete(nodeId);
    let changed = false;
    for (let i = this.pending.length - 1; i >= 0; i--) {
      if (this.pending[i]!.nodeId !== nodeId) continue;
      this.pending.splice(i, 1)[0]!.answer(false);
      changed = true;
    }
    if (changed) this.deps?.onChange();
  }
}
