import type { ExtensionEvent } from '../../router';
/** One native host's process, from its launch to its end. `ended` is called once, whatever ends it. */
export declare class NativeMessagingHost {
    private extensionId;
    private received;
    private ended;
    private process?;
    /** What's waiting for it to start. */
    private pending;
    private pendingBytes;
    private over;
    private reader;
    constructor(extensionId: string, application: unknown, received: (message: unknown) => void, ended: (error?: string) => void);
    /**
     * Stops it, and any launch still under way: nothing starts after. Its input is closed, which is how a host hears that it's
     * over, after what was last said to it; one still there after that is made to stop. As Chrome does.
     */
    end(error?: string): void;
    private launch;
    send(message: unknown): void;
    private write;
    private receive;
}
/**
 * Chord: a session's native hosts. Each is its extension's, and the page's or service worker's that opened it: it ends when
 * that goes, when its extension unloads, or when it's closed. One listener watches for all of them.
 */
export declare class NativeMessagingHosts {
    private open;
    private watched;
    constructor(session: Electron.Session);
    private endWhere;
    has(extensionId: string): boolean;
    /** A page's tab, watched once for all its hosts: a new document in a host's frame or in one it's inside, or the tab's end. */
    private watch;
    private start;
    private find;
    /** All of it at once, with no `await`: the page's first message can be right behind. */
    connect(event: ExtensionEvent, connectionId: unknown, application: unknown): void;
    /** One of the extension's own: another's, or one that's gone, is none. */
    disconnect(extensionId: string, connectionId: unknown): void;
    /** One message to a host of its own, and its first answer. */
    sendOnce(event: ExtensionEvent, application: unknown, message: unknown): Promise<unknown>;
}
