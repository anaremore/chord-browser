/**
 * Chord's tabs load the session's frame preloads in every frame (#922). A content script's world gets the extension APIs
 * where it did before that: in a tab's top frame, and in every frame of an agent's tab, whose tabs always had them. An
 * extension's own frames get them wherever they are, which this doesn't decide.
 *
 * Whether a frame's page is an agent's tab's is asked of main, once per document, whichever of its preloads asks first: main
 * knows each page. A process can hold
 * frames of more than one page (a frame of yours of the same site as an agent's tab can be put in its process), so nothing
 * the process was started with can say.
 */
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
