/**
 * Web pages' preload (ARCHITECTURE.md §9, "Page compatibility"): runs in
 * every web page's frame before the page's own scripts, and gives the page
 * nothing of Chord's. It changes a few things in the page's own world, where
 * Electron differs from every Chromium browser in ways sites act on:
 *
 * - `window.chrome.app`. Chromium has it; Electron leaves `window.chrome`
 *   empty. Google's sign-in turns away a browser that says it's Chromium
 *   without it ("This browser or app may not be secure"; measured on
 *   Electron 45 by another project: admitted 5 of 5 with it, refused without).
 *   Its shape is Chromium's, for a page that isn't an installed app.
 * - Passkey autofill. Chrome shows passkeys in its autofill list under the
 *   field; Electron has no such list, so a site's autofill request
 *   (`mediation: 'conditional'`) opens the system's passkey dialog at once,
 *   every time (Windows Security, on Windows). Chord says autofill isn't
 *   available, and such a request just waits, as Chrome's does until you pick
 *   a passkey. A passkey you ask for (the site's "Use a passkey") works as before.
 * - `prompt()`, which throws in Electron's pages and their frames (page-prompt.ts).
 * - The app badge (`navigator.setAppBadge`), which Electron puts on Chord's
 *   own icon, one page's over another's. The tab's page reports it to Chord
 *   instead, which shows it on the tab and adds them up for its icon
 *   (ARCHITECTURE.md §9, counts on tabs). A frame inside a page has none.
 *
 * Changed functions keep reading as built-in, wrapped in a Proxy (or bound),
 * so a site that checks for tampered APIs sees Chromium's.
 */
import { contextBridge, ipcRenderer, webFrame } from 'electron';
import { installAgentGuard, installFrameGuard } from './agent-guard';
import { agentTabPage } from './frame-reach';
import { installCopyReport } from './copy-report';
import { holdForAgent } from './agent-hold';
import { keepListening } from './keep-listening';
import { ELECTRON_REFUSES, chromiumsPrompt, mendPrompt } from './page-prompt';
import { shareHook, watchShares } from './share-hook';
import { UNLOAD_HELD, UNLOADING, installUnloadWait } from './unload-wait';

/** The page's globals this touches (the preload's project has no DOM types; this runs in the page's own world). */
interface Signal {
  aborted: boolean;
  reason?: unknown;
  addEventListener(type: 'abort', listener: () => void, options: { once: boolean }): void;
}
interface PageGlobals {
  chrome?: Record<string, unknown>;
  PublicKeyCredential?: Record<string, unknown>;
  CredentialsContainer?: { prototype: object };
  DOMException: new (message: string, name: string) => unknown;
  Navigator?: { prototype: object };
  TypeError: new (message: string) => Error;
  top: unknown;
  setTimeout(handler: () => void, ms: number): unknown;
}

/** A page's badge, for its tab: a number, 'dot' (none given), or null (cleared). */
type Badge = number | 'dot' | null;

function compatibility(report: (badge: Badge) => void): void {
  const page = globalThis as unknown as PageGlobals;
  // The tab's own page, not a frame inside it (a sandboxed preload can't tell; the page's world can).
  const top = page.top === globalThis;
  // ----- window.chrome.app, as Chromium has it on a page that isn't an installed app -----
  const chromeObject = page.chrome;
  if (chromeObject && !('app' in chromeObject)) {
    const native = <T extends (...args: never[]) => unknown>(fn: T): T => fn.bind(null) as T;
    const InstallState = { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' };
    const RunningState = { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' };
    const app = {
      isInstalled: false,
      getDetails: native(() => null),
      getIsInstalled: native(() => false),
      installState: native((callback?: (state: string) => void) => {
        if (typeof callback === 'function') page.setTimeout(() => callback('not_installed'), 0);
      }),
      runningState: native(() => 'cannot_run'),
      InstallState,
      RunningState,
    };
    Object.defineProperty(chromeObject, 'app', { value: app, writable: true, enumerable: true, configurable: true });
  }

  // ----- Passkey autofill: not available, so no system dialog pops up by itself -----
  const PKC = page.PublicKeyCredential;
  const wrap = (owner: object, name: string, apply: (target: (...args: unknown[]) => unknown, self: unknown, args: unknown[]) => unknown) => {
    const original = (owner as Record<string, unknown>)[name];
    if (typeof original !== 'function') return;
    Object.defineProperty(owner, name, { value: new Proxy(original as (...args: unknown[]) => unknown, { apply }), writable: true, enumerable: false, configurable: true });
  };
  if (PKC) {
    wrap(PKC, 'isConditionalMediationAvailable', () => Promise.resolve(false));
    wrap(PKC, 'getClientCapabilities', (target, self, args) =>
      (Reflect.apply(target, self, args) as Promise<Record<string, boolean>>).then((caps) => ({ ...caps, conditionalGet: false, conditionalCreate: false })),
    );
  }
  // An autofill request a site makes anyway waits, as Chrome's does until you pick a passkey; aborting it ends it.
  const waiting = (options: { signal?: Signal } | undefined) =>
    new Promise((_resolve, reject) => {
      const signal = options?.signal;
      if (!signal) return;
      const abort = () => reject(signal.reason ?? new page.DOMException('The operation was aborted.', 'AbortError'));
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    });
  const container = page.CredentialsContainer?.prototype;
  if (container) {
    for (const name of ['get', 'create'] as const) {
      wrap(container, name, (target, self, args) => {
        const options = args[0] as { mediation?: string; publicKey?: unknown; signal?: Signal } | undefined;
        return options?.mediation === 'conditional' && options.publicKey ? waiting(options) : Reflect.apply(target, self, args);
      });
    }
  }

  // ----- The app badge: the tab's, not Chord's icon -----
  const navigator = page.Navigator?.prototype;
  if (navigator) {
    // As the Badging API takes it: no number is a dot, 0 clears, anything that isn't a whole number ≥ 0 is refused.
    wrap(navigator, 'setAppBadge', (_target, _self, args) => {
      const value = args[0];
      const n = value === undefined ? null : Math.trunc(Number(value));
      if (n !== null && !(Number.isSafeInteger(n) && n >= 0)) return Promise.reject(new page.TypeError(`Failed to execute 'setAppBadge' on 'Navigator': Value is outside the 'unsigned long long' value range.`));
      if (top) report(n === null ? 'dot' : n === 0 ? null : n);
      return Promise.resolve();
    });
    wrap(navigator, 'clearAppBadge', () => {
      if (top) report(null);
      return Promise.resolve();
    });
  }
}

/** Whether this frame's page is an agent's tab's: asked of main, once, as it starts (frame-gate.ts; #923 r1). */
const agentTab = agentTabPage((channel) => ipcRenderer.sendSync(channel));

// Is this the tab's top frame (in an agent's tab, the preload runs in its frames too)?
const isTop = (() => {
  try {
    const g = globalThis as unknown as { top: unknown };
    return g.top === globalThis;
  } catch {
    return false;
  }
})();
const { protocol } = (globalThis as unknown as { location: { protocol: string } }).location;
// #601 (#609 r1, SF-4): the page's sandbox, read from this world at its document's start, before the page's scripts and
// whatever its load waits on: #68's probe (Chromium's message; '' is refused either way, so nothing changes) and whether
// its origin is opaque. Main hears it only for a popup's tab it watches (tabs.ts' watchSandbox), the top frame's only.
function reportSandbox(): void {
  const page = globalThis as unknown as { document: { domain: string }; origin: string; location: { href: string } };
  let domain: string;
  try {
    page.document.domain = '';
    domain = 'no throw';
  } catch (error) {
    domain = String((error as { message?: unknown } | null)?.message);
  }
  // Only an http(s) page runs this: its own document (#609 r2, BL-1), never Chromium's error page.
  // Its address too: the page menu takes a report only for the document it's on (#606, SF3).
  // Whether its scripts run isn't read here: this world can't tell (it said they ran with JavaScript off), and a
  // <noscript> parse is a Trusted Types sink (#617 r1, B). Main's look reads it (tabs.ts' SANDBOX_LOOK).
  ipcRenderer.send('page:sandbox', { domain, opaque: page.origin === 'null', web: true, url: page.location.href });
}
// #619: a link you clicked in this top document that opens a new window (target=_blank): told to main, from this world,
// so Peek or a mini window can load it right there. A trusted, plain left click only (a script's click isn't trusted;
// a modifier asks for a tab behind); a frame's links never reach here. Heard as the click bubbles to the window, after
// the link's own handlers (#629 r1, Opus's S1): one that cancelled it (and may have a frame open that address instead)
// is never told; one cancelled later still (a window listener after this one) is taken back a task on. A page that stops
// the click before it gets here: not told, and the link opens behind as any.
function reportLinkClicks(): void {
  type Clicked = { isTrusted: boolean; button: number; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; defaultPrevented: boolean; composedPath(): unknown[] };
  type Anchor = { tagName?: unknown; href?: unknown; target?: unknown; hasAttribute?(name: string): boolean };
  const linkOf = (event: Clicked): Anchor | undefined => {
    // In a shadow root, or an image map's <area> (#629 r1, N2): the first link on the click's path.
    for (const node of event.composedPath()) {
      const n = node as Anchor;
      const tag = typeof n.tagName === 'string' ? n.tagName.toUpperCase() : '';
      if ((tag === 'A' || tag === 'AREA') && n.hasAttribute?.('href')) return n;
    }
    return undefined;
  };
  (globalThis as unknown as { addEventListener(type: string, listener: (event: Clicked) => void, capture: boolean): void }).addEventListener(
    'click',
    (event) => {
      try {
        if (!event.isTrusted || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        const a = linkOf(event);
        if (!a || String(a.target).toLowerCase() !== '_blank' || typeof a.href !== 'string') return;
        ipcRenderer.send('page:linkClick', { href: a.href });
        setTimeout(() => {
          if (event.defaultPrevented) ipcRenderer.send('page:linkClick', { href: null });
        }, 0);
      } catch {
        // Nothing said: the link opens as any new-tab link from a floating page does.
      }
    },
    false,
  );
}
// Web pages only: not an extension's pages, which share the session, nor a blank frame's.
function pageCompatibility(): void {
  // The page calls this through the bridge: only the value crosses, and main takes only the top frame's.
  const report = (badge: Badge) => ipcRenderer.send('page:badge', badge);
  contextBridge.executeInMainWorld({ func: compatibility, args: [report] });
}
// `prompt()`, which Electron takes away from a tab's top page and each frame in it, blank ones too (#240); an agent's tab
// has its own, which refuses.
function mendPagePrompt(): void {
  const chromiums = (message: string, text: string, way: string) => chromiumsPrompt(webFrame, message, text, way);
  contextBridge.executeInMainWorld({ func: mendPrompt, args: [ELECTRON_REFUSES, chromiums] });
}
// A tab of yours: the same typing guard as an agent's tab's, dormant until the assistant types or presses a key here
// (S18 M2e-2a, F4), in the top frame only (in your tabs' frames below it this preload does nothing: focus that ends in one is refused).
function guardYourTab(): void {
  installAgentGuard(globalThis as unknown as Parameters<typeof installAgentGuard>[0]);
  // The page copying: reported, so the assistant's lease puts back only what the page copied (copy-report.ts). Put back
  // after the page rewrites itself (#531: document.open() takes the listeners away), but no longer trusted: the page
  // can add its own listener first in the same task, and stop the copy event before this one hears it (#560 round 1,
  // B1). So the rewrite is said once, and main takes any change of the clipboard during a lease there as the page's,
  // until the tab's top frame has another document.
  const copied = () => ipcRenderer.send('page:copied');
  let unheardSaid = false;
  keepListening(
    globalThis as unknown as Parameters<typeof keepListening>[0],
    (globalThis as unknown as { document: unknown }).document,
    () => installCopyReport(globalThis as unknown as Parameters<typeof installCopyReport>[0], copied, (run) => void setTimeout(run, 0)),
    () => {
      if (unheardSaid) return;
      unheardSaid = true;
      ipcRenderer.send('page:copyUnheard');
    },
  );
}
// #633: while the assistant's lease holds this tab (or a window of its group), each frame's unload waits on main a
// moment, after the page's own listeners, so what they sent is held before the page goes (unload-wait.ts). Nothing is
// added to the frame until main first says so.
function waitOnUnload(): void {
  installUnloadWait(
    globalThis as unknown as Parameters<typeof installUnloadWait>[0],
    (listener) => ipcRenderer.on(UNLOAD_HELD, (_event, up: unknown) => listener(up === true)),
    () => void ipcRenderer.sendSync(UNLOADING),
    (add) => keepListening(globalThis as unknown as Parameters<typeof keepListening>[0], (globalThis as unknown as { document: unknown }).document, add),
  );
}
// Sharing's watch (#510, share-hook.ts): the page's shared tracks, followed from this world, so main can tell when its
// share is over and stop it from the sidebar. The hook goes into the page's world now, before any of its scripts; an
// agent's tab never shares.
function watchPageShares(): void {
  // An element in no document, made here and handed to the hook alone: the page never holds it, and document.open()
  // can't take its listener away (#517 round 1, B3).
  const reports = (globalThis as unknown as { document: { createElement(tag: string): Parameters<typeof watchShares>[0] } }).document.createElement('chord-share');
  contextBridge.executeInMainWorld({ func: shareHook, args: [reports] });
  const shares = watchShares(reports, (globalThis as unknown as { Event: Parameters<typeof watchShares>[1] }).Event);
  ipcRenderer.on('chord:share', (_event, ask: { id: number; op: string }) =>
    ipcRenderer.send('page:share', { id: ask.id, value: ask.op === 'stop' ? shares.stop() : shares.count() }),
  );
}
// An outside agent's tab: each frame of it these preloads load in, whatever its address, but never an extension's or
// DevTools' page.
function holdAgentTab(): void {
  const held = (kind: 'dialog' | 'file', detail: string) => ipcRenderer.send('page:agentHeld', { kind, detail: String(detail).slice(0, 500) });
  contextBridge.executeInMainWorld({ func: holdForAgent, args: [held] });
  // Print (#115 PR 2): the hold's stub (agents/agent-scripts.ts' PAGE_LACKS) refuses it and says so through a function
  // this preload put on its window as the document started (#531: never an event, whose listener document.open() takes
  // away): non-configurable, under Symbol.for('chord.printHeld'). The stub climbs to the outermost frame of its origin,
  // whose preload's it is, so a blank frame (no preload) says it there. At most one each 100 ms, for the IPC only: main
  // keeps one note per tab and way until the agent hears it (agents/chords.ts), so a page that loops on print, or 25
  // frames, say it once (#336, Fable's S3), and a second print another way a moment later is said too. (A page that calls
  // it says only that it tried to print.)
  let printedAt = -Infinity;
  const printHeld = (how: unknown) => {
    const now = performance.now();
    if (now - printedAt < 100) return;
    printedAt = now;
    ipcRenderer.send('page:agentHeld', { kind: 'print', detail: how === 'execCommand' ? 'document.execCommand("print")' : 'window.print()' });
  };
  contextBridge.executeInMainWorld({
    func: (tell: (how: unknown) => void) => {
      try {
        Object.defineProperty(globalThis, Symbol.for('chord.printHeld'), { value: (how: unknown) => tell(how === 'execCommand' ? 'execCommand' : 'print'), writable: false, enumerable: false, configurable: false });
      } catch {
        // Already there: a frame's initial blank document whose Window its first real document reuses (a popup, a
        // srcdoc frame) had its own, which stays, and still reaches this frame's preload.
      }
    },
    args: [printHeld],
  });
  const guardWindow = globalThis as unknown as Parameters<typeof installAgentGuard>[0];
  // The guard while an agent's text and keys go in: the window's first listeners (agent-guard.ts). A frame's blocks
  // every key and insertion while main has it up (an agent's input is never for a frame), and says so.
  if (isTop) installAgentGuard(guardWindow);
  else
    installFrameGuard(
      guardWindow,
      (listener) => ipcRenderer.on('chord:agentGuard', (_event, up: unknown) => listener(up === true)),
      () => ipcRenderer.send('page:agentGuardStopped'),
      // Asked once, as the frame's page starts: a frame made while the guard is up starts with it up.
      ipcRenderer.sendSync('page:agentGuardState') === true,
    );
  // A click on a file input (yours, in the agent's tab) opens no picker: it would act for the agent. On the window,
  // the first listener there, so a page's own capture listener can't stop it first (Neon's review of #110). Behind it,
  // main's interception holds any picker that still opens (agents/pickers.ts). Put back after the page rewrites itself
  // (#531: document.open() takes it away), but then no longer first: a listener the page adds in the same task can stop
  // the click before it (#560 round 1, S1), and main's interception is what holds the picker.
  const win = globalThis as unknown as { addEventListener(type: string, listener: (event: { composedPath(): unknown[]; preventDefault(): void }) => void, capture: boolean): void };
  keepListening(globalThis as unknown as Parameters<typeof keepListening>[0], (globalThis as unknown as { document: unknown }).document, () => {
    win.addEventListener(
      'click',
      (event) => {
        const target = event.composedPath()[0] as { tagName?: string; type?: string } | undefined;
        if (target?.tagName === 'INPUT' && target.type === 'file') {
          event.preventDefault();
          held('file', 'a file input');
        }
      },
      true,
    );
  });
}

// #926: what runs, and in which frames. Each part above is a function, so a frame compiles only the parts it runs: a site's
// frame in a tab of yours (most of a page's frames) runs two, `prompt()` and the unload's wait, and compiles none of the
// others. In the order they always ran in.
const web = protocol === 'https:' || protocol === 'http:';
const yourTop = !agentTab && isTop && web;
if (web && isTop) {
  reportSandbox();
  reportLinkClicks();
  pageCompatibility();
}
if (!agentTab && protocol !== 'devtools:' && protocol !== 'chrome:') mendPagePrompt();
if (yourTop) guardYourTab();
if (!agentTab && protocol !== 'devtools:' && protocol !== 'chrome:' && protocol !== 'chrome-extension:') waitOnUnload();
if (yourTop) watchPageShares();
if (agentTab && protocol !== 'chrome-extension:' && protocol !== 'devtools:') holdAgentTab();
