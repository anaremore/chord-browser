import type { ExtensionEvent } from '../../router';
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
