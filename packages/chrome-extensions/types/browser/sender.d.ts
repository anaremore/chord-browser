/** A message's origin, as Electron's IPC events give it: a frame's, or a service worker's. */
export type SenderEvent = {
    type: 'frame';
    senderFrame: {
        readonly origin: string;
        readonly url: string;
        readonly detached: boolean;
    } | null;
} | {
    type: 'service-worker';
    serviceWorker: {
        readonly scope: string;
    };
};
/**
 * Who sent a message:
 * - `extension`: that extension's own page or service worker;
 * - `content`: a website's frame, where extensions' content scripts run. Whose, the browser process can't tell.
 */
export type Sender = {
    context: 'extension';
    extensionId: string;
} | {
    context: 'content';
};
/**
 * Who sent a message, from what the browser process knows of the sender, never from what the message says; null for anyone
 * else, who gets nothing. Call it as the message arrives, before any `await` and before reading anything else of the
 * sender's: a frame that has navigated since is null by then.
 *
 * An extension is its frame's own `origin`, exactly. Not its top frame's or its `webContents`': an extension's frame can be
 * in a website, or in another extension's page. The address only refuses: a sandboxed extension page has the extension's
 * address and an opaque origin, and is nobody; a website sandboxed by its own policy has an opaque origin too, and is still
 * a website.
 */
export declare function senderOf(event: SenderEvent): Sender | null;
