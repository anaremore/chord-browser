import { type Sender } from './sender';
export type IpcEvent = Electron.IpcMainEvent | Electron.IpcMainServiceWorkerEvent;
export type IpcInvokeEvent = Electron.IpcMainInvokeEvent | Electron.IpcMainServiceWorkerInvokeEvent;
type IpcAnyEvent = IpcEvent | IpcInvokeEvent;
interface RoutingDelegateObserver {
    session: Electron.Session;
    onExtensionMessage(event: IpcInvokeEvent, from: Sender, claimedId: unknown, handlerName: string, ...args: any[]): Promise<unknown>;
    addListener(event: IpcAnyEvent, from: Sender, claimedId: unknown, eventName: string): void;
    removeListener(event: IpcAnyEvent, from: Sender, claimedId: unknown, eventName: string): void;
}
/**
 * Handles event routing IPCs and delivers them to the observer with the
 * associated session.
 *
 * Chord: each first asks who sent it (`senderOf`), before anything else of the sender's is read and before any `await`.
 * Anyone who isn't an extension, or a website's frame, gets nothing.
 */
declare class RoutingDelegate {
    static get(): RoutingDelegate;
    private sessionMap;
    private workers;
    private constructor();
    addObserver(observer: RoutingDelegateObserver): void;
    private onRouterMessage;
    /**
     * Chord (#921 r1): `tabs.scriptable`, asked by a frame that waits for it (renderer/index.ts' `scriptableNow`). Its answer
     * is true or false, and false for anything refused or failed.
     */
    private onScriptable;
    private onAddListener;
    private onRemoveListener;
}
export type ExtensionSender = Electron.WebContents | Electron.ServiceWorkerMain;
type ExtendedExtension = Omit<Electron.Extension, 'manifest'> & {
    manifest: chrome.runtime.Manifest;
};
export type ExtensionEvent = {
    type: 'frame';
    sender: Electron.WebContents;
    frame: Electron.WebFrameMain;
    extension: ExtendedExtension;
} | {
    type: 'service-worker';
    sender: Electron.ServiceWorkerMain;
    extension: ExtendedExtension;
};
export type HandlerCallback = (event: ExtensionEvent, ...args: any[]) => any;
export type ManifestPermission = NonNullable<chrome.permissions.Permissions['permissions']>[number];
/**
 * Chord: what a handler, or an event, needs of an extension. Each says it, and one that doesn't can't be made: `none` is an
 * answer, never a default.
 */
export interface Rule {
    /** The permission its manifest needs, or one it was given since. */
    permission: ManifestPermission | 'none';
    /**
     * Whether the extension's content scripts may too. Asked each time. Without it, only its own pages and service worker.
     * Which extension a content script is of is its word alone, so this is for what an extension has opened to them.
     */
    content?: (extensionId: string) => boolean;
    /**
     * Its answer, or what it sends, has tabs in it, each as the extension may see it (`permissions.tabFor`). Said for the test
     * that runs each as an extension with no permissions (`test/tab-access.test.ts`).
     */
    tabs?: true;
}
export declare class ExtensionRouter {
    session: Electron.Session;
    private delegate;
    private internalEmitter;
    private handlers;
    /** Chord: what each event needs of an extension to hear it. */
    private events;
    private listeners;
    /** Pages whose end is watched for their listeners. */
    private observedHosts;
    /** Chord: what each extension was given. Nothing, until it's there. */
    permissions?: {
        has(extensionId: string, permission: ManifestPermission): boolean;
    };
    /** Chord (#732): extensions taken out and loaded again in one go, as they're given more or have it taken back. */
    private loadingAgain;
    /** Of those, the ones that are out now. One that went by itself is still among Electron's for a while. */
    private outNow;
    private goneCallbacks;
    /** Chord: told as an extension is gone, for what it had set to go with it. Not as it's only being loaded again. */
    onGone(callback: (extensionId: string) => void): void;
    isLoadingAgain(extensionId: string): boolean;
    /**
     * Chord (#732): `load` takes an extension out and loads it again. What it set (its menus, its button, `storage.session`, what its open pages listen
     * for) is kept through that, for this one load: if the extension isn't there at the end, all of it goes.
     */
    keepThrough<T>(extensionId: string, load: () => Promise<T>): Promise<T>;
    private gone;
    /**
     * Collection of all extension hosts in the session.
     *
     * Currently the router has no ability to wake up non-persistent background
     * scripts to deliver events. For now we just hold a reference to them to
     * prevent them from being terminated.
     */
    private extensionHosts;
    private extensionWorkers;
    constructor(session: Electron.Session, delegate?: RoutingDelegate);
    private filterListeners;
    private observeListenerHost;
    /**
     * Chord: the extension a message is for: its sender's own. A content script's is the one it says, as nothing else tells,
     * which is why so little is open to them (`Rule.content`). Null for none loaded, or a page that says another's.
     */
    private extensionFor;
    /** Chord: whether an extension, in this context, has what a rule asks. */
    private allows;
    private listenerOf;
    /**
     * Chord: one it has no right to is kept all the same if it may have it later, and asked again at each send: a content
     * script can listen for changes before its extension opens them to it. One nothing sends is ignored.
     */
    addListener(event: IpcAnyEvent, from: Sender, claimedId: unknown, eventName: string): void;
    removeListener(event: IpcAnyEvent, from: Sender, claimedId: unknown, eventName: string): void;
    private getHandler;
    onExtensionMessage(event: IpcInvokeEvent, from: Sender, claimedId: unknown, handlerName: string, ...args: any[]): Promise<any>;
    /** Returns a callback to register API handlers for the given context. Chord: each with what it needs. */
    apiHandler(): (name: string, callback: HandlerCallback, rule: Rule) => void;
    /** Chord: as `apiHandler`, for events: one that isn't declared is never sent. */
    apiEvents(): (names: string | readonly string[], rule: Rule) => void;
    /** Chord: every handler and event, with what it needs (for the test that each says it). */
    rules(): {
        handlers: Record<string, Rule>;
        events: Record<string, Rule>;
    };
    waitForListener(targetExtensionId: string | undefined, targetEventName: string | undefined, signal?: AbortSignal): Promise<void>;
    /** Chord (#564): each extension's events waiting for its listener, so they can be dropped when it unloads. */
    private waiting;
    private dropWaiting;
    /**
     * Whether the extension loaded now has a service worker (by its manifest); one that's out has none, and one whose manifest can't
     * be read counts as having one.
     */
    private hasWorker;
    queueAndSendEvent(targetExtensionId: string | undefined, eventName: string, ...args: any[]): Promise<boolean>;
    /**
     * Sends extension event to the host for the given extension ID if it
     * registered a listener for it.
     */
    sendEvent(targetExtensionId: string | undefined, eventName: string, ...args: any[]): void;
    /**
     * Chord: to each listener's own document, if it's still there, and only if its extension may hear it now. The extension's
     * ID goes first: two extensions' content scripts in one page hear on the same channel.
     */
    sendEventAsync(targetExtensionId: string | undefined, eventName: string, ...args: any[]): Promise<boolean>;
    /** Chord: to each extension that listens, what `argsFor` gives it; nothing for null. For what not every extension may see. */
    sendToEach(eventName: string, argsFor: (extensionId: string) => any[] | null): void;
    /** Broadcasts extension event to all extension hosts listening for it. */
    broadcastEvent(eventName: string, ...args: any[]): void;
}
export {};
