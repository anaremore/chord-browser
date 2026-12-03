import type { ExtensionEvent } from '../../router';
/** One native host's process, from its launch to its end. `ended` is called once, whatever ends it. */
export declare class NativeMessagingHost {
    private extensionId;
    private received;
    private ended;
    private process?;
    private pending;
    private over;
    private reader;
    constructor(extensionId: string, application: unknown, received: (message: unknown) => void, ended: (error?: string) => void);
    /** Stops it, and any launch still under way: nothing starts after. */
    end(error?: string): void;
    private launch;
    send(message: unknown): void;
    private receive;
}
/**
 * Chord: a session's native hosts. Each is its extension's, and the page's or service worker's that opened it: it ends when
 * that goes, when its extension unloads, or when it's closed.
 */
export declare class NativeMessagingHosts {
    private session;
    private hosts;
    /** Those for one message each. */
    private once;
    constructor(session: Electron.Session);
    /** All of it at once, with no `await`: the page's first message can be right behind. */
    connect(event: ExtensionEvent, connectionId: unknown, application: unknown): void;
    /** One of the extension's own: another's, or one that's gone, is none. */
    disconnect(extensionId: string, connectionId: unknown): void;
    /** One message to a host of its own, and its first answer. */
    sendOnce(event: ExtensionEvent, application: unknown, message: unknown): Promise<unknown>;
}
