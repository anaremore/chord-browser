/** Into an extension's own page or service worker. The bridge is handed over, never put in its world. */
export declare const injectIntoExtension: (extensionId: string) => void;
/**
 * Into a content script's world, as it's made, before the extension's own script runs there. Nothing can be handed to a
 * world but by a name in it, which stays, so what's there works once: for this script, which says the world's own ID.
 */
export declare const injectIntoContentScripts: (worldId: number) => void;
