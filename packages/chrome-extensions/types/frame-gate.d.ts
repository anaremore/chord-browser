/** Whether content scripts' worlds in this frame get the APIs: `win` is the frame's window, `argv` the preload's `process.argv`. */
export declare function contentScriptsHere(win: {
    top: unknown;
}, argv: unknown): boolean;
