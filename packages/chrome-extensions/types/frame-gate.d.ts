/** The channel a frame's preload asks main on, synchronously, whether its page is an agent's tab's: one constant, here. */
export declare const AGENT_TAB_ASK = "chord:agent-tab";
/**
 * Whether this frame's page is an agent's tab's: main's answer to `ask` (ipcRenderer.sendSync), asked once per document
 * whichever preload asks first, and kept for the others. No if it can't be asked (and asked again by the next one).
 */
export declare function agentTabPage(ask: (channel: string) => unknown, world?: object): boolean;
/**
 * Whether content scripts' worlds in this frame get the APIs (and Chord's page preloads act there): `win` is the frame's
 * window, `ask` ipcRenderer.sendSync. A top frame never asks.
 */
export declare function contentScriptsHere(win: {
    top: unknown;
}, ask: (channel: string) => unknown, world?: object): boolean;
